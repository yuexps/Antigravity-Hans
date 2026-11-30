//go:build !windows

package daemon

import (
	"context"

	goprocess "github.com/shirou/gopsutil/v4/process"
)

// listProcessEntries 逐个读取进程名，非 Windows 平台枚举成本可接受。
func listProcessEntries(ctx context.Context) ([]processEntry, error) {
	procs, err := goprocess.ProcessesWithContext(ctx)
	if err != nil {
		return nil, err
	}
	entries := make([]processEntry, 0, len(procs))
	for _, p := range procs {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		name, err := p.Name()
		if err != nil {
			continue
		}
		entries = append(entries, processEntry{PID: p.Pid, Name: name})
	}
	return entries, nil
}
