package daemon

import (
	"context"
	"os"
	"strings"
	"time"

	goprocess "github.com/shirou/gopsutil/v4/process"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/cdp"
	"antigravity-hans/internal/process"
)

// ProcSnapshot 描述目标主进程的运行、调试和更新状态。
type ProcSnapshot struct {
	Running        bool
	MainPID        int32
	MainExe        string
	Cmdline        []string
	StartedAt      time.Time
	CDPPort        int
	UpdaterRunning bool
	BundleModTime  time.Time
}

// Inspect 查看当前目标状态，只有确认主进程运行时才查询 TCP 监听端口。
func Inspect(cfg app.Config) ProcSnapshot {
	return inspect(context.Background(), cfg, "")
}

func inspect(ctx context.Context, cfg app.Config, lastExe string) ProcSnapshot {
	procs, err := goprocess.ProcessesWithContext(ctx)
	if err != nil {
		return ProcSnapshot{}
	}
	var main process.MainProcess
	var updaters []*goprocess.Process
	for _, p := range procs {
		if ctx.Err() != nil {
			return ProcSnapshot{}
		}
		rawName, err := p.Name()
		if err != nil {
			continue
		}
		name := strings.ToLower(rawName)
		switch {
		case isUpdaterName(name):
			updaters = append(updaters, p)
		case isMainProcessName(name, cfg):
			if found, ok := process.ReadMainProcess(p, rawName, cfg); ok &&
				(main.PID == 0 || found.StartedAt.Before(main.StartedAt) ||
					(found.StartedAt.Equal(main.StartedAt) && found.PID < main.PID)) {
				main = found
			}
		}
	}
	snap := ProcSnapshot{
		Running: main.PID > 0, MainPID: main.PID, MainExe: main.Exe, Cmdline: main.Cmdline, StartedAt: main.StartedAt,
	}
	snap.UpdaterRunning = inspectUpdater(updaters, cfg, main.Exe, lastExe)
	if snap.Running && ctx.Err() == nil {
		snap.BundleModTime = bundleModTime(main.Exe)
		snap.CDPPort, _ = cdp.FindProcessCDPPort(ctx, cfg, main.PID)
	}
	return snap
}

func isMainProcessName(name string, cfg app.Config) bool {
	return strings.EqualFold(name, cfg.Exe) || strings.Contains(name, "antigravity") || strings.Contains(name, "electron")
}

func executableModTime(path string) time.Time {
	if info, err := os.Stat(path); err == nil && info.Mode().IsRegular() {
		return info.ModTime()
	}
	return time.Time{}
}
