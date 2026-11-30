package daemon

import (
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestLaunchAgentLifecycle(t *testing.T) {
	base := t.TempDir()
	var calls [][]string
	stoppedLegacy := 0
	agent := launchAgent{
		file:   serviceFile{base: base, name: filepath.Join("Library", "LaunchAgents", launchAgentLabel+".plist")},
		log:    serviceFile{base: base, name: filepath.Join("Library", "Logs", "test.log")},
		domain: "gui/123",
		run: func(args ...string) (string, error) {
			calls = append(calls, args)
			if args[0] == "bootout" {
				return "No such process", errors.New("未加载")
			}
			if args[0] == "print" {
				return "state = running\n\tpid = 1234", nil
			}
			return "", nil
		},
		stopLegacy: func() { stoppedLegacy++ },
	}
	exe := filepath.Join(base, "二进制 & name")
	if err := agent.manage(ServiceInstall, exe, BuildDaemonArgs(ServiceConfig{})); err != nil {
		t.Fatal(err)
	}
	data, err := agent.file.read()
	if err != nil || !strings.Contains(string(data), "二进制 &amp; name") {
		t.Fatalf("无法回读服务配置: %v", err)
	}
	if err := agent.manage(ServiceStatus, "", nil); err != nil {
		t.Fatal(err)
	}
	if err := agent.manage(ServiceUninstall, "", nil); err != nil {
		t.Fatal(err)
	}
	target := "gui/123/" + launchAgentLabel
	want := [][]string{{"bootout", target}, {"enable", target}, {"bootstrap", "gui/123", agent.file.path()}, {"print", target}, {"bootout", target}}
	if !reflect.DeepEqual(calls, want) || stoppedLegacy != 1 {
		t.Fatalf("launchctl 调用顺序或清理旧监视器次数错误: calls=%v stoppedLegacy=%d", calls, stoppedLegacy)
	}
	if !launchAgentMissing("Boot-out failed: 113: Could not find specified service") {
		t.Fatal("launchAgentMissing 应兼容 errno 113 错误文案")
	}
}
