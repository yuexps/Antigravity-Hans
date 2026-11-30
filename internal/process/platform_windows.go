//go:build windows

package process

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"syscall"
	"time"

	goprocess "github.com/shirou/gopsutil/v4/process"
	"golang.org/x/sys/windows"

	"antigravity-hans/internal/app"
)

// IsCurrentUserProcess 核对 Windows 进程的用户 SID。
func IsCurrentUserProcess(p *goprocess.Process) bool {
	handle, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(p.Pid))
	if err != nil {
		return false
	}
	defer windows.CloseHandle(handle)
	var token windows.Token
	if err := windows.OpenProcessToken(handle, windows.TOKEN_QUERY, &token); err != nil {
		return false
	}
	defer token.Close()
	actual, err := token.GetTokenUser()
	if err != nil {
		return false
	}
	current, err := windows.GetCurrentProcessToken().GetTokenUser()
	return err == nil && actual.User.Sid.Equals(current.User.Sid)
}

func requestInstanceQuit(ctx context.Context, p *os.Process) error {
	return taskkill(ctx, "/PID", strconv.Itoa(p.Pid))
}

func stopMonitor(p *os.Process, active func() bool) error {
	if !active() {
		return nil
	}
	return p.Kill()
}

var (
	user32           = syscall.NewLazyDLL("user32.dll")
	kernel32         = syscall.NewLazyDLL("kernel32.dll")
	getConsoleWindow = kernel32.NewProc("GetConsoleWindow")
	showWindow       = user32.NewProc("ShowWindow")
)

// HideConsole 在 Windows 无交互启动时隐藏当前控制台窗口。
func HideConsole() {
	hwnd, _, _ := getConsoleWindow.Call()
	if hwnd != 0 {
		showWindow.Call(hwnd, 0) // SW_HIDE = 0
	}
}

// SetSysProcAttr 配置子进程脱离当前控制台与进程组运行。
func SetSysProcAttr(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP | 0x00000008, // DETACHED_PROCESS
	}
}

func gracefulQuitTimeout() time.Duration {
	return 5 * time.Second
}

// requestGracefulQuit 仅向经身份校验的主进程发送关闭请求，避免按映像名误杀同名进程。
func requestGracefulQuit(cfg app.Config) error {
	ctx, cancel := context.WithTimeout(context.Background(), gracefulQuitTimeout())
	defer cancel()
	pids := gracefulQuitPIDs(cfg)
	if len(pids) == 0 {
		return fmt.Errorf("未找到可关闭的 %s 主进程", cfg.Name)
	}
	for _, pid := range pids {
		if err := taskkill(ctx, "/PID", strconv.Itoa(int(pid))); err != nil && isProcessAlive(pid) {
			return err
		}
	}
	return nil
}

// gracefulQuitPIDs 优先返回身份校验通过的主进程；无法校验时回退到同用户同名进程。
func gracefulQuitPIDs(cfg app.Config) []int32 {
	procs, err := goprocess.Processes()
	if err != nil {
		return nil
	}
	var verified, candidates []int32
	for _, p := range procs {
		name, err := p.Name()
		if err != nil || !app.IsProcessMatch(name, "", cfg) {
			continue
		}
		if found, ok := ReadMainProcess(p, name, cfg); ok {
			verified = append(verified, found.PID)
			continue
		}
		if IsCurrentUserProcess(p) {
			if exe, err := p.Exe(); err == nil && app.IsProcessMatch(name, exe, cfg) {
				candidates = append(candidates, p.Pid)
			}
		}
	}
	if len(verified) > 0 {
		return verified
	}
	return candidates
}

// isProcessAlive 判断 PID 是否仍在运行，用于容忍关闭请求与进程退出之间的竞态。
func isProcessAlive(pid int32) bool {
	alive, err := goprocess.PidExists(pid)
	return err == nil && alive
}

func taskkill(ctx context.Context, selector, target string) error {
	cmd := exec.CommandContext(ctx, "taskkill.exe", selector, target)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return cmd.Run()
}

// FocusRunningNormalApp 在 Windows 平台上为空实现。
func FocusRunningNormalApp(_ app.Config) {}
