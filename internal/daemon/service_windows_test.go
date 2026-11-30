package daemon

import (
	"slices"
	"testing"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"

	"antigravity-hans/internal/app"
)

func TestWindowsServiceLifecycle(t *testing.T) {
	const exe = `C:\Program Files\我的工具\antigravity-hans.exe`
	args := BuildDaemonArgs(ServiceConfig{App: true})
	var startupValue string
	active, starts, stops := false, 0, 0
	ops := windowsServiceOps{
		writeRun:  func(value string) error { startupValue = value; return nil },
		readRun:   func() (string, error) { return startupValue, nil },
		removeRun: func() error { startupValue = ""; return registry.ErrNotExist },
		monitor:   func(app.Config) (int32, bool) { return 123, active },
		start: func(path string, flags []string) error {
			if path != exe || !slices.Equal(flags, args) {
				t.Fatalf("无效的启动命令: %q %q", path, flags)
			}
			starts++
			active = true
			return nil
		},
		stop: func() { stops++ },
	}
	for _, action := range []ServiceAction{ServiceInstall, ServiceStatus, ServiceInstall} {
		if err := manageWindowsService(action, exe, args, ops); err != nil {
			t.Fatal(err)
		}
	}
	argv, err := windows.DecomposeCommandLine(startupValue)
	if err != nil || !slices.Equal(argv, append([]string{exe}, args...)) || starts != 2 || stops != 2 {
		t.Fatalf("登录自启值或重启次数错误: %q, %v, starts=%d stops=%d", argv, err, starts, stops)
	}
	if err := manageWindowsService(ServiceUninstall, "", nil, ops); err != nil || stops != 3 || startupValue != "" {
		t.Fatalf("卸载状态错误: %v %d %q", err, stops, startupValue)
	}
}
