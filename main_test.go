package main

import (
	"slices"
	"testing"

	"antigravity-hans/internal/daemon"
)

func TestParseBackgroundCLI(t *testing.T) {
	for _, tc := range []struct {
		name    string
		args    []string
		windows bool
		mode    bool
		service daemon.ServiceAction
		built   []string
		wantErr bool
	}{
		{name: "旧入口", args: []string{"--app"}},
		{name: "守护目标及信任选项", args: []string{"--daemon", "-app", "--ide", "--attach-only", "--nogui", "--trust-external-overlay", "--trust-custom-translations"}, mode: true,
			built: []string{"--daemon", "--nogui", "--app", "--ide", "--attach-only", "--trust-external-overlay", "--trust-custom-translations"}},
		{name: "安装默认普通版", args: []string{"--service", "install"}, service: daemon.ServiceInstall, built: []string{"--daemon", "--nogui", "--app"}},
		{name: "注册 IDE 代理服务", args: []string{"--service=install", "--ide", "--with-proxy"}, windows: true, service: daemon.ServiceInstall, built: []string{"--daemon", "--nogui", "--ide", "--with-proxy"}},
		{name: "查看状态", args: []string{"--service=status"}, service: daemon.ServiceStatus},
		{name: "卸载服务", args: []string{"--service", "uninstall"}, service: daemon.ServiceUninstall},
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
			if err != nil || got.daemon != tc.mode || got.service != tc.service {
				t.Fatalf("解析结果错误: %+v, %v", got, err)
			}
			if tc.built != nil && !slices.Equal(daemon.BuildDaemonArgs(got.config), tc.built) {
				t.Fatalf("服务参数错误: %+v", got.config)
			}
		})
	}
}
