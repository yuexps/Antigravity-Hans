//go:build !windows

package selfupdate

import (
	"os"
	"syscall"
)

// RestartProcess 在监视器锁释放后通过 syscall.Exec 原地切换为新版进程映像，
// 在 launchd / systemd 守护模式下保持受监管 PID 不变且无重启退避延迟。
func RestartProcess(exePath string, args []string) error {
	argv := append([]string{exePath}, args...)
	return syscall.Exec(exePath, argv, os.Environ())
}
