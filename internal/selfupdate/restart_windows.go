//go:build windows

package selfupdate

import (
	"os/exec"
	"path/filepath"

	"antigravity-hans/internal/process"
)

// RestartProcess 在监视器锁释放后以独立后台进程拉起新版程序。
func RestartProcess(exePath string, args []string) error {
	cmd := exec.Command(exePath, args...)
	cmd.Dir = filepath.Dir(exePath)
	process.SetSysProcAttr(cmd)
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

// SpawnProcess 在 Windows 上等价于 RestartProcess，以独立后台进程拉起新版程序。
func SpawnProcess(exePath string, args []string) error {
	return RestartProcess(exePath, args)
}
