//go:build !windows

package selfupdate

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

// RestartProcess 在监视器锁释放后通过 syscall.Exec 原地切换为新版进程映像，
// 在 launchd / systemd 守护模式下保持受监管 PID 不变且无重启退避延迟。
func RestartProcess(exePath string, args []string) error {
	argv := append([]string{exePath}, args...)
	return syscall.Exec(exePath, argv, os.Environ())
}

// SpawnProcess 以独立新 PID 拉起新版进程，避免 macOS 菜单栏守护原地 execve 触发 FrontBoard vpid 冲突。
func SpawnProcess(exePath string, args []string) error {
	cmd := exec.Command(exePath, args...)
	cmd.Dir = filepath.Dir(exePath)
	cmd.Env = os.Environ()
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}
