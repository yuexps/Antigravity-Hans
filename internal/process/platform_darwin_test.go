//go:build darwin

package process

import (
	"os"
	"path/filepath"
	"slices"
	"syscall"
	"testing"

	"antigravity-hans/internal/app"
)

func TestSelectDarwinMainProcessPIDs(t *testing.T) {
	cfg := app.DefaultNormal()
	bundle := filepath.Join(t.TempDir(), "Antigravity.app")
	exe := filepath.Join(bundle, "Contents", "MacOS", cfg.Exe)
	if err := os.MkdirAll(filepath.Dir(exe), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exe, nil, 0o700); err != nil {
		t.Fatal(err)
	}
	procs := []darwinProcInfo{
		{PID: 101, UID: 501, Name: "Antigravity", Exe: exe, Cmdline: []string{exe}},
		{PID: 102, UID: 501, Name: "Antigravity Helper", Exe: filepath.Join(bundle, "Contents", "Frameworks", "Helper"), Cmdline: []string{"Helper"}},
		{PID: 103, UID: 501, Name: "Antigravity", Exe: exe, Cmdline: []string{exe, "--type=renderer"}},
		{PID: 104, UID: 501, Name: "Antigravity", Exe: exe, Cmdline: []string{exe}, Env: []string{"ELECTRON_RUN_AS_NODE=1"}},
		{PID: 105, UID: 502, Name: "Antigravity", Exe: exe, Cmdline: []string{exe}},
		{PID: 106, UID: 501, Name: "Antigravity", Exe: exe, Cmdline: []string{exe}},
		{PID: 107, UID: 501, Name: "Antigravity", Exe: exe},
	}
	if got := selectDarwinMainProcessPIDs(procs, cfg, 501, 106); !slices.Equal(got, []int32{101}) {
		t.Fatalf("主进程选择错误: %v", got)
	}
	var signaled []int
	err := requestDarwinGracefulQuitWith(cfg, 501, 106, func(app.Config, int, int32) ([]darwinProcInfo, error) {
		return procs, nil
	}, func(pid int, sig syscall.Signal) error {
		if sig != syscall.SIGTERM {
			t.Fatalf("错误的退出信号: %v", sig)
		}
		signaled = append(signaled, pid)
		return nil
	})
	if err != nil || !slices.Equal(signaled, []int{101}) {
		t.Fatalf("退出请求错误: %v, %v", signaled, err)
	}
}
