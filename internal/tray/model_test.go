package tray

import (
	"slices"
	"strings"
	"testing"
)

func TestBuildMenuModel(t *testing.T) {
	idle := TargetState{Name: "Antigravity", StatusLine: "等待启动"}
	watching := TargetState{Name: "Antigravity", StatusLine: "已汉化", Active: true}
	older := TargetState{Name: "Antigravity", StatusLine: "已运行（未自动重启）", CanTakeoverNow: true}
	exited := TargetState{Name: "Antigravity IDE", StatusLine: "已临时退出汉化", CanTakeoverNow: true}
	for _, tc := range []struct {
		name        string
		snap        Snapshot
		log         bool
		dimmed      bool
		tooltip     string
		wantTargets []string
	}{
		{name: "待命淡化", snap: Snapshot{AutoTakeover: true, Targets: []TargetState{idle}}, dimmed: true, tooltip: "等待启动"},
		{name: "运行高亮", snap: Snapshot{Version: "v0.5.3", AutoTakeover: true, Targets: []TargetState{watching}}, log: true, tooltip: "已汉化"},
		{name: "暂停淡化", snap: Snapshot{Targets: []TargetState{idle}}, dimmed: true, tooltip: "已暂停自动汉化"},
		{name: "暂停保留已汉化高亮", snap: Snapshot{Targets: []TargetState{watching}}, tooltip: "已汉化（已暂停自动汉化）"},
		{name: "长时间运行", snap: Snapshot{AutoTakeover: true, Targets: []TargetState{older}}, dimmed: true, tooltip: "已运行（未自动重启）", wantTargets: []string{older.Name}},
		{name: "标题栏退出", snap: Snapshot{AutoTakeover: true, Targets: []TargetState{exited}}, dimmed: true, tooltip: "已临时退出汉化", wantTargets: []string{exited.Name}},
		{name: "仅连接隐藏操作", snap: Snapshot{AutoTakeover: true, AttachOnly: true, Targets: []TargetState{older, exited}}, dimmed: true, tooltip: "仅连接模式"},
		{name: "普通版和 IDE", snap: Snapshot{AutoTakeover: true, Targets: []TargetState{watching, exited}}, tooltip: "已汉化 1/2", wantTargets: []string{exited.Name}},
		{name: "两个目标可接管", snap: Snapshot{AutoTakeover: true, Targets: []TargetState{older, exited}}, dimmed: true, tooltip: "等待启动", wantTargets: []string{older.Name, exited.Name}},
		{name: "无目标", snap: Snapshot{AutoTakeover: true}, dimmed: true, tooltip: "等待启动"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := BuildMenuModel(tc.snap, tc.log)
			if m.BarTitle != "汉" || m.Header != "Antigravity 汉化助手" || m.AppearsDisabled != tc.dimmed ||
				!strings.Contains(m.BarTooltip, tc.tooltip) || m.ShowAutoToggle == tc.snap.AttachOnly ||
				m.AutoChecked != tc.snap.AutoTakeover || m.ShowOpenLog != tc.log ||
				!slices.Equal(m.TakeoverTargets, tc.wantTargets) {
				t.Fatalf("菜单模型不符: %+v", m)
			}
			if len(m.StatusLines) != len(tc.snap.Targets) {
				t.Fatalf("状态行数量错误: %q", m.StatusLines)
			}
			for i, target := range tc.snap.Targets {
				prefix := "○ "
				if target.Active {
					prefix = "● "
				}
				if m.StatusLines[i] != prefix+target.Name+"："+target.StatusLine {
					t.Errorf("状态行错误: %q", m.StatusLines[i])
				}
			}
		})
	}
}
