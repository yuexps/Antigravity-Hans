package main

import (
	"slices"
	"testing"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/daemon"
	"antigravity-hans/internal/tray"
)

func TestParseBackgroundCLI(t *testing.T) {
	for _, tc := range []struct {
		name    string
		args    []string
		windows bool
		mode    bool
		service daemon.ServiceAction
		built   []string
		noTray  bool
		wantErr bool
	}{
		{name: "旧入口", args: []string{"--app"}},
		{name: "守护目标及信任选项", args: []string{"--daemon", "-app", "--ide", "--attach-only", "--nogui", "--trust-external-overlay", "--trust-custom-translations"}, mode: true,
			built: []string{"--daemon", "--nogui", "--app", "--ide", "--attach-only", "--trust-external-overlay", "--trust-custom-translations"}},
		{name: "安装默认普通版", args: []string{"--service", "install"}, service: daemon.ServiceInstall, built: []string{"--daemon", "--nogui", "--app"}},
		{name: "注册 IDE 代理服务", args: []string{"--service=install", "--ide", "--with-proxy"}, windows: true, service: daemon.ServiceInstall, built: []string{"--daemon", "--nogui", "--ide", "--with-proxy"}},
		{name: "查看状态", args: []string{"--service=status"}, service: daemon.ServiceStatus},
		{name: "卸载服务", args: []string{"--service", "uninstall"}, service: daemon.ServiceUninstall},
		{name: "无头守护", args: []string{"--no-tray", "--daemon", "--app"}, mode: true, noTray: true},
		{name: "安装无头服务", args: []string{"--service=install", "--no-tray"}, service: daemon.ServiceInstall,
			built: []string{"--daemon", "--nogui", "--app", "--no-tray"}, noTray: true},
		{name: "无头参数要求守护入口", args: []string{"--app", "--no-tray"}, wantErr: true},
		{name: "查看状态拒绝无头参数", args: []string{"--service=status", "--no-tray"}, wantErr: true},
		{name: "卸载拒绝无头参数", args: []string{"--service", "uninstall", "--no-tray"}, wantErr: true},
		{name: "未知操作", args: []string{"--service=restart"}, wantErr: true},
		{name: "缺少操作", args: []string{"--service"}, wantErr: true},
		{name: "服务重复", args: []string{"--service", "install", "--service=status"}, wantErr: true},
		{name: "守护与服务互斥", args: []string{"--daemon", "--service=status"}, wantErr: true},
		{name: "守护与静态补丁互斥", args: []string{"--daemon", "--patch"}, wantErr: true},
		{name: "守护与快捷方式互斥", args: []string{"--create-shortcut", "--daemon"}, wantErr: true},
		{name: "守护与停止互斥", args: []string{"--stop", "--daemon"}, wantErr: true},
		{name: "非 Windows 代理", args: []string{"--daemon", "--with-proxy"}, wantErr: true},
		{name: "代理与仅连接互斥", args: []string{"--daemon", "--with-proxy", "--attach-only"}, windows: true, wantErr: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := parseBackgroundCLI(tc.args, tc.windows)
			if tc.wantErr {
				if err == nil {
					t.Fatal("预期拒绝此参数组合")
				}
				return
			}
			if err != nil || got.daemon != tc.mode || got.service != tc.service || got.config.NoTray != tc.noTray {
				t.Fatalf("解析结果错误: %+v, %v", got, err)
			}
			if tc.built != nil && !slices.Equal(daemon.BuildDaemonArgs(got.config), tc.built) {
				t.Fatalf("服务参数错误: %+v", got.config)
			}
		})
	}
}

func TestDaemonTraySnapshot(t *testing.T) {
	snap := daemon.StatusSnapshot{Version: "v-test", AutoTakeover: false, Targets: []daemon.TargetStatus{
		{Name: "Antigravity", Phase: daemon.PhaseWatching, MainPID: 1, CDPPort: 58321},
		{Name: "Antigravity IDE", Phase: daemon.PhaseSkippedUserExited, MainPID: 2},
		{Name: "页面退出但有 CDP", Phase: daemon.PhaseSkippedUserExited, MainPID: 3, CDPPort: 58322},
		{Name: "正在更新", Phase: daemon.PhaseUpdating, MainPID: 4},
		{Name: "已暂停", Phase: daemon.PhasePaused, MainPID: 5},
		{Name: "正在重启", Phase: daemon.PhaseTakeover, MainPID: 6},
		{Name: "已关闭", Phase: daemon.PhaseIdle},
	}}
	got := daemonTraySnapshot(snap, false)
	if got.Version != "v-test" || got.AutoTakeover || !got.Targets[0].Active || got.Targets[1].Active {
		t.Fatalf("托盘状态错误: %+v", got)
	}
	if m := tray.BuildMenuModel(got, false); !slices.Equal(m.TakeoverTargets, []string{"Antigravity IDE", "已暂停"}) {
		t.Fatalf("可接管目标错误: %v", m.TakeoverTargets)
	}
	for _, state := range daemonTraySnapshot(snap, true).Targets {
		if state.CanTakeoverNow {
			t.Fatalf("仅连接模式不能接管: %+v", state)
		}
	}
}

func TestDaemonTargets(t *testing.T) {
	for _, tc := range []struct {
		name string
		cfg  daemon.ServiceConfig
		want []app.Kind
	}{
		{"默认仅托管普通版", daemon.ServiceConfig{}, []app.Kind{app.KindNormal}},
		{"显式指定普通版", daemon.ServiceConfig{App: true}, []app.Kind{app.KindNormal}},
		{"仅指定 IDE", daemon.ServiceConfig{IDE: true}, []app.Kind{app.KindIDE}},
		{"同时指定两者", daemon.ServiceConfig{App: true, IDE: true}, []app.Kind{app.KindNormal, app.KindIDE}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			targets := daemonTargets(tc.cfg)
			var got []app.Kind
			for _, target := range targets {
				got = append(got, target.Kind)
			}
			if !slices.Equal(got, tc.want) {
				t.Fatalf("得到 %v，期望 %v", got, tc.want)
			}
		})
	}
}

func TestDaemonRestartMode(t *testing.T) {
	for _, tc := range []struct {
		name       string
		isMac      bool
		noTray     bool
		xpcService string
		want       daemonRestartMode
	}{
		{name: "非 macOS 沿用原地重启", isMac: false, noTray: false, want: daemonRestartExec},
		{name: "非 macOS 即使存在 XPC 环境变量也沿用原地重启", isMac: false, xpcService: daemon.LaunchAgentLabel, want: daemonRestartExec},
		{name: "macOS 无托盘沿用原地重启", isMac: true, noTray: true, xpcService: daemon.LaunchAgentLabel, want: daemonRestartExec},
		{name: "macOS launchd 托盘守护交由 launchd 拉起新 PID", isMac: true, noTray: false, xpcService: daemon.LaunchAgentLabel, want: daemonRestartLaunchd},
		{name: "macOS 手动托盘守护以新 PID 启动", isMac: true, noTray: false, xpcService: "", want: daemonRestartSpawn},
		{name: "macOS 非本服务 XPC 环境的托盘守护以新 PID 启动", isMac: true, noTray: false, xpcService: "com.example.other", want: daemonRestartSpawn},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := selectDaemonRestartMode(tc.isMac, tc.noTray, tc.xpcService); got != tc.want {
				t.Fatalf("selectDaemonRestartMode(%v, %v, %q) = %v，期望 %v", tc.isMac, tc.noTray, tc.xpcService, got, tc.want)
			}
		})
	}
}
