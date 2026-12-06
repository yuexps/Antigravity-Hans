package process

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	goprocess "github.com/shirou/gopsutil/v4/process"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/safeio"
)

// MainProcess 描述核验过的应用主进程，用于在请求退出前比对身份。
type MainProcess struct {
	PID        int32
	Exe        string
	Cmdline    []string
	Cwd        string
	DisplayEnv []string
	StartedAt  time.Time
}

// ReadMainProcess 仅检查已经按名称粗筛过的进程。
func ReadMainProcess(p *goprocess.Process, name string, cfg app.Config) (MainProcess, bool) {
	if p.Pid <= 0 || p.Pid == int32(os.Getpid()) || !IsCurrentUserProcess(p) {
		return MainProcess{}, false
	}
	exe, err := p.Exe()
	if err != nil || !app.IsProcessMatch(name, exe, cfg) ||
		(app.IsMac && !app.IsMacMainExe(exe, cfg)) || app.IsLinuxZombie(p) {
		return MainProcess{}, false
	}
	cmdline, err := p.CmdlineSlice()
	if err != nil || len(cmdline) == 0 || hasChromiumTypeArg(cmdline[1:]) {
		return MainProcess{}, false
	}
	env, err := p.Environ()
	if err != nil || hasElectronRunAsNode(env) {
		return MainProcess{}, false
	}
	if app.IsLinux && strings.HasPrefix(exe, "/tmp/.mount_") {
		// AppImage 退出后挂载目录会消失，重拉必须使用原始 AppImage。
		for _, entry := range env {
			if path, ok := strings.CutPrefix(entry, "APPIMAGE="); ok && filepath.IsAbs(path) {
				if resolved, err := filepath.EvalSymlinks(path); err == nil && app.IsExpectedExecutable(resolved, cfg) {
					exe = resolved
					break
				}
			}
		}
		if strings.HasPrefix(exe, "/tmp/.mount_") {
			return MainProcess{}, false
		}
	}
	created, err := p.CreateTime()
	if err != nil || created <= 0 || !app.IsExpectedExecutable(exe, cfg) {
		return MainProcess{}, false
	}
	cwd, _ := p.Cwd()
	var displayEnv []string
	if app.IsLinux {
		displayEnv = extractDisplayEnv(env)
	}
	return MainProcess{
		PID:        p.Pid,
		Exe:        exe,
		Cmdline:    cmdline,
		Cwd:        cwd,
		DisplayEnv: displayEnv,
		StartedAt:  time.UnixMilli(created),
	}, true
}

// extractDisplayEnv 提取原进程桌面会话、输入法与代理环境变量，供 Linux systemd 服务接管重拉时继承。
func extractDisplayEnv(env []string) []string {
	var display []string
	for _, entry := range env {
		key, _, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		switch key {
		case "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS",
			"XDG_CURRENT_DESKTOP", "XDG_SESSION_TYPE",
			"GTK_IM_MODULE", "QT_IM_MODULE", "XMODIFIERS", "SDL_IM_MODULE",
			"ELECTRON_OZONE_PLATFORM_HINT", "GDK_SCALE", "GDK_DPI_SCALE",
			"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
			"http_proxy", "https_proxy", "all_proxy", "no_proxy":
			display = append(display, entry)
		}
	}
	return display
}

// GracefulQuitInstance 仅向身份仍一致的主进程请求正常退出；
// Windows 上若关闭窗口后仅剩无可见窗口的后台进程，则复用安全校验逻辑清理残留进程。
func GracefulQuitInstance(ctx context.Context, cfg app.Config, expected MainProcess) bool {
	if ctx.Err() != nil || expected.PID <= 0 || expected.StartedAt.IsZero() {
		return false
	}
	handle, err := os.FindProcess(int(expected.PID))
	if err != nil {
		return false
	}
	defer handle.Release()
	p, err := goprocess.NewProcess(expected.PID)
	if err != nil {
		return false
	}
	name, _ := p.Name()
	actual, ok := ReadMainProcess(p, name, cfg)
	if !ok || !actual.StartedAt.Equal(expected.StartedAt) || !safeio.SamePath(actual.Exe, expected.Exe) {
		fmt.Printf("[提示] %s 的进程身份已变化，本轮跳过接管。\n", cfg.Name)
		return false
	}

	return quitInstanceWithFallback(ctx, cfg.Name, instanceQuitOps{
		timeout:      gracefulQuitTimeout(),
		request:      func(quitCtx context.Context) error { return requestInstanceQuit(quitCtx, handle) },
		waitInstance: func(waitCtx context.Context) bool { return waitInstanceExit(waitCtx, expected) },
		waitAll:      func(waitCtx context.Context) bool { return waitAppExitContext(waitCtx, cfg) },
		autoCleanup:  func() (bool, error) { return autoTerminateBackgroundProcesses(cfg) },
	})
}

type instanceQuitOps struct {
	timeout      time.Duration
	request      func(context.Context) error
	waitInstance func(context.Context) bool
	waitAll      func(context.Context) bool
	autoCleanup  func() (bool, error)
}

func waitInstanceExit(ctx context.Context, expected MainProcess) bool {
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	for ctx.Err() == nil {
		exists, err := goprocess.PidExists(expected.PID)
		if err == nil && !exists {
			return true
		}
		if current, err := goprocess.NewProcess(expected.PID); err == nil {
			if created, err := current.CreateTime(); err == nil && created != expected.StartedAt.UnixMilli() {
				return true
			}
			if app.IsLinuxZombie(current) {
				return true
			}
		}
		select {
		case <-ctx.Done():
			return false
		case <-ticker.C:
		}
	}
	return false
}

func quitInstanceWithFallback(parentCtx context.Context, appName string, ops instanceQuitOps) bool {
	quitCtx, cancel := context.WithTimeout(parentCtx, ops.timeout)
	defer cancel()
	if quitCtx.Err() != nil {
		return false
	}
	reqErr := ops.request(quitCtx)
	if reqErr == nil && ops.waitInstance(quitCtx) && ops.waitAll(quitCtx) {
		return true
	}
	if parentCtx.Err() != nil {
		return false
	}
	if completed, cleanupErr := ops.autoCleanup(); cleanupErr != nil {
		fmt.Printf("[提示] 无法清理 %s 后台进程: %v\n", appName, cleanupErr)
		return false
	} else if completed {
		return true
	}
	if reqErr != nil {
		fmt.Printf("[提示] 无法请求 %s 正常退出: %v\n", appName, reqErr)
	}
	return false
}

func hasChromiumTypeArg(cmdline []string) bool {
	for _, arg := range cmdline {
		if arg == "--" {
			break
		}
		if arg == "--type" || strings.HasPrefix(arg, "--type=") {
			return true
		}
	}
	return false
}

func hasElectronRunAsNode(env []string) bool {
	for _, entry := range env {
		key, val, ok := strings.Cut(entry, "=")
		if ok && (key == "ELECTRON_RUN_AS_NODE" || (app.IsWindows && strings.EqualFold(key, "ELECTRON_RUN_AS_NODE"))) {
			val = strings.TrimSpace(val)
			return val != "" && val != "0"
		}
	}
	return false
}
