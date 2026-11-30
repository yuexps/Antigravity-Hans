//go:build windows

package daemon

import (
	"context"
	"unsafe"

	"golang.org/x/sys/windows"
)

// listProcessEntries 通过 Toolhelp 快照一次性读取进程名，避免逐个 OpenProcess 的枚举开销。
// 实测 363 个进程时快照枚举约 13ms，逐个读取进程名约 17ms。
func listProcessEntries(ctx context.Context) ([]processEntry, error) {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(snapshot)

	raw := windows.ProcessEntry32{Size: uint32(unsafe.Sizeof(windows.ProcessEntry32{}))}
	if err := windows.Process32First(snapshot, &raw); err != nil {
		return nil, err
	}
	var entries []processEntry
	for {
		entries = append(entries, processEntry{PID: int32(raw.ProcessID), Name: windows.UTF16ToString(raw.ExeFile[:])})
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if err := windows.Process32Next(snapshot, &raw); err != nil {
			return entries, nil
		}
	}
}
