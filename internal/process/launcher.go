package process

import (
	"bufio"
	"context"
	"fmt"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"antigravity-hans/internal/app"
)

// LaunchWithDebug 以调试模式后台启动应用。
func LaunchWithDebug(appPath string, port int, proxy LaunchProxy) error {
	return LaunchWithDebugArgs(appPath, port, proxy, nil)
}

// LaunchWithDebugArgs 以调试模式后台重拉应用并保留原启动参数。
func LaunchWithDebugArgs(appPath string, port int, proxy LaunchProxy, extraArgs []string) error {
	return LaunchWithDebugContext(appPath, port, proxy, nil, "", extraArgs)
}

// LaunchWithDebugContext 以调试模式后台重拉应用，补充缺失的图形会话环境变量并保留原工作目录。
func LaunchWithDebugContext(appPath string, port int, proxy LaunchProxy, displayEnv []string, workDir string, extraArgs []string) error {
	environ := mergeMissingEnv(os.Environ(), displayEnv)
	cmd := debugCommand(appPath, port, proxy, environ, extraArgs...)
	if workDir != "" {
		if info, err := os.Stat(workDir); err == nil && info.IsDir() {
			cmd.Dir = workDir
		}
	}
	SetSysProcAttr(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	// 回收已退出的子进程，守护进程可以持续运行多轮。
	go func() { _ = cmd.Wait() }()
	return nil
}

func mergeMissingEnv(base, extra []string) []string {
	if len(extra) == 0 {
		return base
	}
	existing := make(map[string]bool, len(base))
	for _, entry := range base {
		if key, _, ok := strings.Cut(entry, "="); ok {
			existing[key] = true
		}
	}
	out := make([]string, len(base), len(base)+len(extra))
	copy(out, base)
	for _, entry := range extra {
		if key, _, ok := strings.Cut(entry, "="); ok && !existing[key] {
			out = append(out, entry)
			existing[key] = true
		}
	}
	return out
}

func debugCommand(appPath string, port int, proxy LaunchProxy, environ []string, extraArgs ...string) *exec.Cmd {
	args := []string{
		appPath,
		fmt.Sprintf("--remote-debugging-port=%d", port),
		"--remote-debugging-address=127.0.0.1",
	}

	// 默认不传入 --remote-allow-origins=*，仅在排查问题时通过环境变量临时放开。
	if os.Getenv("AGY_HANS_ALLOW_ANY_ORIGIN") == "1" {
		fmt.Println("[警告] 已启用 AGY_HANS_ALLOW_ANY_ORIGIN=1，调试端口将接受任意 Origin（存在安全风险）。")
		args = append(args, "--remote-allow-origins=*")
	}
	environ = envWithoutElectronRunAsNode(environ)
	if proxy.source != "" {
		args = append(args, "--proxy-server="+proxy.chromiumRules())
		environ = proxy.applyEnv(environ)
	}
	args = append(args, filterLaunchArgs(extraArgs)...)
	cmd := exec.Command(args[0], args[1:]...)
	cmd.Dir = filepath.Dir(appPath)
	cmd.Env = environ
	return cmd
}

// FilterPreservedLaunchArgs 从完整命令行中取出可以传给新实例的参数。
func FilterPreservedLaunchArgs(rawCmdline []string) []string {
	if len(rawCmdline) == 0 {
		return nil
	}
	return filterLaunchArgs(rawCmdline[1:])
}

func filterLaunchArgs(args []string) []string {
	var preserved []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			return append(preserved, args[i:]...)
		}
		if strings.HasPrefix(arg, "-psn_") {
			continue
		}
		flag, _, inline := strings.Cut(arg, "=")
		switch flag {
		case "--remote-debugging-port", "--remote-debugging-address", "--remote-allow-origins", "--proxy-server",
			"--inspect", "--inspect-port", "--type":
		default:
			if !strings.HasPrefix(flag, "--inspect-brk") {
				preserved = append(preserved, arg)
				continue
			}
		}
		// 只有形如该开关值的下一个参数才被丢弃，避免吞掉紧随可选开关的工作区路径。
		if !inline && i+1 < len(args) && isLaunchFlagValue(flag, args[i+1]) {
			i++
		}
	}
	return preserved
}

func isLaunchFlagValue(flag, value string) bool {
	switch flag {
	case "--remote-debugging-address":
		_, err := netip.ParseAddr(value)
		return err == nil || strings.EqualFold(value, "localhost")
	case "--remote-allow-origins":
		return value == "*" || strings.HasPrefix(value, "http://") || strings.HasPrefix(value, "https://") ||
			strings.HasPrefix(value, "devtools://") || strings.HasPrefix(value, "chrome-extension://") || value == "null"
	case "--proxy-server":
		_, err := parseManualProxy(value)
		return err == nil || value == "direct://"
	case "--type":
		switch value {
		case "renderer", "gpu-process", "utility", "zygote", "broker", "crashpad-handler", "ppapi", "ppapi-broker":
			return true
		}
		return false
	}
	if flag != "--remote-debugging-port" {
		if _, port, err := net.SplitHostPort(value); err == nil {
			value = port
		}
	}
	_, err := strconv.ParseUint(value, 10, 16)
	return err == nil
}

func envWithoutElectronRunAsNode(environ []string) []string {
	filtered := make([]string, 0, len(environ))
	for _, kv := range environ {
		if len(kv) >= len("ELECTRON_RUN_AS_NODE=") &&
			(kv[:len("ELECTRON_RUN_AS_NODE=")] == "ELECTRON_RUN_AS_NODE=" ||
				(app.IsWindows && equalFoldPrefix(kv, "ELECTRON_RUN_AS_NODE="))) {
			continue
		}
		filtered = append(filtered, kv)
	}
	return filtered
}

func equalFoldPrefix(s, prefix string) bool {
	if len(s) < len(prefix) {
		return false
	}
	for i := 0; i < len(prefix); i++ {
		a, b := s[i], prefix[i]
		if a == b {
			continue
		}
		if a >= 'a' && a <= 'z' {
			a -= 'a' - 'A'
		}
		if b >= 'a' && b <= 'z' {
			b -= 'a' - 'A'
		}
		if a != b {
			return false
		}
	}
	return true
}

// KillProcess 先请求应用正常退出；失败时清理无可见窗口的后台残留进程。
// 交互模式征求用户确认，无交互模式（--nogui）自动清理已校验的残留进程。
func KillProcess(cfg app.Config, interactive bool, input *bufio.Reader) bool {
	fmt.Printf("正在请求 %s 正常退出（保存状态）...\n", cfg.Name)
	err := quitOrOfferBackgroundCleanup(interactive, func() error {
		return quitAndWait(cfg, requestGracefulQuit, WaitForAppExit)
	}, func() (bool, error) {
		return requestBackgroundCleanup(cfg, input)
	}, func() (bool, error) {
		return autoTerminateBackgroundProcesses(cfg)
	})
	if err != nil {
		fmt.Printf("[提示] 已中止重启: %v。请保存内容并手动退出应用后重试。\n", err)
		return false
	}
	fmt.Printf("[成功] %s 已退出。\n", cfg.Name)
	return true
}

func quitOrOfferBackgroundCleanup(interactive bool, quit func() error, cleanup, autoCleanup func() (bool, error)) error {
	err := quit()
	if err == nil {
		return nil
	}
	if !interactive {
		completed, autoErr := autoCleanup()
		if autoErr != nil {
			return fmt.Errorf("%v；自动清理后台进程失败: %w", err, autoErr)
		}
		if completed {
			return nil
		}
		return err
	}
	completed, cleanupErr := cleanup()
	if cleanupErr != nil {
		return fmt.Errorf("%v；后台进程处理失败: %w", err, cleanupErr)
	}
	if completed {
		return nil
	}
	return err
}

func quitAndWait(cfg app.Config, request func(app.Config) error, wait func(app.Config, time.Duration) bool) error {
	if err := request(cfg); err != nil {
		return fmt.Errorf("正常退出请求取消、被拒绝或失败: %w", err)
	}
	timeout := gracefulQuitTimeout()
	if !wait(cfg, timeout) {
		return fmt.Errorf("应用未在 %s 内退出", timeout)
	}
	return nil
}

// WaitForAppExit 在超时时间内轮询等待应用完全退出。
func WaitForAppExit(cfg app.Config, timeout time.Duration) bool {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	return waitAppExitContext(ctx, cfg)
}

func waitAppExitContext(ctx context.Context, cfg app.Config) bool {
	for ctx.Err() == nil {
		if !app.Detect(cfg).Running {
			return true
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(200 * time.Millisecond):
		}
	}
	return false
}
