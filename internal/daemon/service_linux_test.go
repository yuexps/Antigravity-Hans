package daemon

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

func TestSystemdLifecycle(t *testing.T) {
	unit := serviceFile{base: t.TempDir(), name: filepath.Join("systemd", "user", systemdUnitName)}
	var calls [][]string
	run := func(args ...string) (string, error) {
		calls = append(calls, args)
		if args[0] == "is-active" {
			return "active", nil
		}
		return "", nil
	}
	if err := manageSystemd(ServiceInstall, unit, "/opt/My Tools/antigravity-hans", []string{"--daemon", "--app"}, run); err != nil {
		t.Fatal(err)
	}
	if _, err := unit.read(); err != nil {
		t.Fatal(err)
	}
	if err := manageSystemd(ServiceUninstall, unit, "", nil, run); err != nil {
		t.Fatal(err)
	}
	if _, err := unit.read(); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("卸载应删除用户 unit: %v", err)
	}
	want := [][]string{{"is-active", systemdUnitName}, {"daemon-reload"}, {"enable", "--now", systemdUnitName}, {"restart", systemdUnitName}, {"disable", "--now", systemdUnitName}, {"daemon-reload"}}
	if !reflect.DeepEqual(calls, want) {
		t.Fatalf("systemctl 调用顺序错误: %v", calls)
	}
}
