//go:build !windows

package process

import (
	"bufio"
	"context"
	"os"
	"os/exec"
	"syscall"
	"time"

	goprocess "github.com/shirou/gopsutil/v4/process"

	"antigravity-hans/internal/app"
)

// IsCurrentUserProcess 核对进程实际所有者。
func IsCurrentUserProcess(p *goprocess.Process) bool {
	uids, err := p.Uids()
	return err == nil && len(uids) > 0 && uids[0] == uint32(os.Getuid())
}

func requestInstanceQuit(_ context.Context, p *os.Process) error {
	return p.Signal(syscall.SIGTERM)
}

func stopMonitor(p *os.Process, active func() bool) error {
	return stopMonitorWith(p.Signal, p.Kill, active, time.Now, time.Sleep)
}

func stopMonitorWith(signal func(os.Signal) error, kill func() error, active func() bool, now func() time.Time, pause func(time.Duration)) error {
	if !active() {
		return nil
	}
	if err := signal(syscall.SIGTERM); err != nil {
		return err
	}
	deadline := now().Add(2 * time.Second)
	for active() {
		if !now().Before(deadline) {
			return kill()
		}
		pause(50 * time.Millisecond)
	}
	return nil
}

// HideConsole 在 Unix 平台上为空实现。
func HideConsole() {}

// SetSysProcAttr 配置子进程创建新会话与父进程分离。
func SetSysProcAttr(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Setsid: true,
	}
}

func requestBackgroundCleanup(_ app.Config, _ *bufio.Reader) (bool, error) {
	return false, nil
}

func autoTerminateBackgroundProcesses(_ app.Config) (bool, error) {
	return false, nil
}
