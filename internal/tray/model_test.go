package tray

import (
	"slices"
	"strings"
	"testing"
)

func TestBuildMenuModel(t *testing.T) {
	idle := TargetState{Name: "Antigravity", StatusLine: "待命中 · 等待启动"}
	watching := TargetState{Name: "Antigravity", StatusLine: "已汉化运行中", Active: true}
	older := TargetState{Name: "Antigravity", StatusLine: "已运行未汉化（防打断）", CanTakeoverNow: true}
	exited := TargetState{Name: "Antigravity IDE", StatusLine: "已从页面退出汉化", CanTakeoverNow: true}
	for _, tc := range []struct {
		name        string
		snap        Snapshot
		log         bool
		dimmed      bool
		tooltip     string
		wantTargets []string
	}{
		{name: "待命淡化", snap: Snapshot{AutoTakeover: true, Targets: []TargetState{idle}}, dimmed: true, tooltip: "待命"},
		{name: "运行高亮", snap: Snapshot{Version: "v0.5.3", AutoTakeover: true, Targets: []TargetState{watching}}, log: true, tooltip: "已汉化 1/1"},
		{name: "暂停淡化", snap: Snapshot{Targets: []TargetState{idle}}, dimmed: true, tooltip: "自动接管已暂停"},
		{name: "暂停保留已汉化高亮", snap: Snapshot{Targets: []TargetState{watching}}, tooltip: "已汉化 1/1 个目标 · 自动接管已暂停"},
		{name: "长时间运行", snap: Snapshot{AutoTakeover: true, Targets: []TargetState{older}}, dimmed: true, tooltip: "已运行未汉化", wantTargets: []string{older.Name}},
		{name: "标题栏退出", snap: Snapshot{AutoTakeover: true, Targets: []TargetState{exited}}, dimmed: true, tooltip: "已从页面退出汉化", wantTargets: []string{exited.Name}},
		{name: "仅连接隐藏操作", snap: Snapshot{AutoTakeover: true, AttachOnly: true, Targets: []TargetState{older, exited}}, dimmed: true, tooltip: "仅连接模式"},
		{name: "普通版和 IDE", snap: Snapshot{AutoTakeover: true, Targets: []TargetState{watching, exited}}, tooltip: "已汉化 1/2", wantTargets: []string{exited.Name}},
		{name: "两个目标可接管", snap: Snapshot{AutoTakeover: true, Targets: []TargetState{older, exited}}, dimmed: true, tooltip: "等待", wantTargets: []string{older.Name, exited.Name}},
		{name: "无目标", snap: Snapshot{AutoTakeover: true}, dimmed: true, tooltip: "等待"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := BuildMenuModel(tc.snap, tc.log)
			header := "Antigravity-Hans"
			if tc.snap.Version != "" {
				header += " " + tc.snap.Version
			}
			if m.BarTitle != "汉" || m.Header != header || m.AppearsDisabled != tc.dimmed ||
				!strings.Contains(m.BarTooltip, tc.tooltip) || m.ShowAutoToggle == tc.snap.AttachOnly ||
				m.AutoChecked != tc.snap.AutoTakeover || m.ShowOpenLog != tc.log ||
				!slices.Equal(m.TakeoverTargets, tc.wantTargets) {
				t.Fatalf("菜单模型不符: %+v", m)
			}
			if len(m.StatusLines) != len(tc.snap.Targets) {
				t.Fatalf("状态行数量错误: %q", m.StatusLines)
			}
			for i, target := range tc.snap.Targets {
				if m.StatusLines[i] != target.Name+"："+target.StatusLine {
					t.Errorf("状态行错误: %q", m.StatusLines[i])
				}
			}
		})
	}
}
