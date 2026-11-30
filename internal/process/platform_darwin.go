//go:build darwin

package process

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"syscall"
	"time"

	"antigravity-hans/internal/app"

	goprocess "github.com/shirou/gopsutil/v4/process"
)

func gracefulQuitTimeout() time.Duration {
	return 8 * time.Second
}

type darwinProcInfo struct {
	PID     int32
	UID     int
	Name    string
	Exe     string
	Cmdline []string
	Env     []string
}

// requestGracefulQuit 通过 SIGTERM 请求主进程退出，后台运行时无需自动化权限。
func requestGracefulQuit(cfg app.Config) error {
	return requestDarwinGracefulQuitWith(cfg, os.Getuid(), int32(os.Getpid()), collectDarwinProcInfos, syscall.Kill)
}

func requestDarwinGracefulQuitWith(cfg app.Config, uid int, selfPID int32, collect func(app.Config, int, int32) ([]darwinProcInfo, error), signalFn func(int, syscall.Signal) error) error {
	procs, err := collect(cfg, uid, selfPID)
	if err != nil {
		return err
	}
	pids := selectDarwinMainProcessPIDs(procs, cfg, uid, selfPID)
	if len(pids) == 0 {
		return fmt.Errorf("未找到正在运行的 %s 主进程", cfg.Name)
	}
	var result error
	for _, pid := range pids {
		if err := signalFn(int(pid), syscall.SIGTERM); err != nil && !errors.Is(err, syscall.ESRCH) {
			result = errors.Join(result, fmt.Errorf("请求 %s (PID %d) 退出: %w", cfg.Name, pid, err))
		}
	}
	return result
}

func collectDarwinProcInfos(cfg app.Config, uid int, selfPID int32) ([]darwinProcInfo, error) {
	procs, err := goprocess.Processes()
	if err != nil {
		return nil, err
	}
	var infos []darwinProcInfo
	for _, p := range procs {
		if p.Pid == selfPID {
			continue
		}
		uids, err := p.Uids()
		if err != nil || len(uids) == 0 || int(uids[0]) != uid {
			continue
		}
		name, _ := p.Name()
		exe, err := p.Exe()
		if err != nil || !app.IsProcessMatch(name, exe, cfg) || !app.IsMacMainExe(exe, cfg) {
			continue
		}
		cmdline, err := p.CmdlineSlice()
		if err != nil {
			continue
		}
		env, err := p.Environ()
		if err != nil {
			continue
		}
		infos = append(infos, darwinProcInfo{PID: p.Pid, UID: uid, Name: name, Exe: exe, Cmdline: cmdline, Env: env})
	}
	return infos, nil
}

func selectDarwinMainProcessPIDs(procs []darwinProcInfo, cfg app.Config, currentUID int, selfPID int32) []int32 {
	var result []int32
	for _, p := range procs {
		if p.PID <= 0 || p.PID == selfPID || p.UID != currentUID ||
			!app.IsProcessMatch(p.Name, p.Exe, cfg) || !app.IsMacMainExe(p.Exe, cfg) || !app.IsExpectedExecutable(p.Exe, cfg) ||
			len(p.Cmdline) == 0 || hasChromiumTypeArg(p.Cmdline[1:]) || hasElectronRunAsNode(p.Env) {
			continue
		}
		result = append(result, p.PID)
	}
	sort.Slice(result, func(i, j int) bool { return result[i] < result[j] })
	return result
}

// FocusRunningNormalApp 在 macOS 上聚焦已运行的普通版窗口，避免重复启动竞态。
func FocusRunningNormalApp(cfg app.Config) {
	if cfg.IsIDE() {
		return
	}
	detected := app.Detect(cfg)
	if !detected.Running || !app.IsExpectedExecutable(detected.Path, cfg) {
		return
	}
	bundle := filepath.Dir(filepath.Dir(filepath.Dir(detected.Path)))
	_ = exec.Command("/usr/bin/open", "-a", bundle).Run()
}
