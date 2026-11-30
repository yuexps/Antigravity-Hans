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
	return MainProcess{
		PID:        p.Pid,
		Exe:        exe,
		Cmdline:    cmdline,
		Cwd:        cwd,
		DisplayEnv: extractDisplayEnv(env),
		StartedAt:  time.UnixMilli(created),
	}, true
}

// extractDisplayEnv 提取原进程图形会话环境变量，供 Linux systemd 服务接管重拉时继承。
func extractDisplayEnv(env []string) []string {
	var display []string
	for _, entry := range env {
		key, _, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		switch key {
		case "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS":
			display = append(display, entry)
		}
	}
	return display
}

// GracefulQuitInstance 仅向身份仍一致的主进程请求正常退出。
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

	ctx, cancel := context.WithTimeout(ctx, gracefulQuitTimeout())
	defer cancel()
	if ctx.Err() != nil {
		return false
	}
	if err := requestInstanceQuit(ctx, handle); err != nil {
		fmt.Printf("[提示] 无法请求 %s 正常退出: %v\n", cfg.Name, err)
		return false
	}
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
