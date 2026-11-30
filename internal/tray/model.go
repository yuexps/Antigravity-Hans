// Package tray 提供守护程序的原生托盘和共享菜单模型。
package tray

import "fmt"

// TargetState 描述菜单中一个目标的显示内容与可用操作。
type TargetState struct {
	Name           string
	StatusLine     string
	Active         bool
	CanTakeoverNow bool
}

// Snapshot 是构建菜单所需的当前状态。
type Snapshot struct {
	Version      string
	AutoTakeover bool
	AttachOnly   bool
	Targets      []TargetState
}

// Handlers 将原生菜单事件交给调用方处理。
type Handlers struct {
	Snapshot           func() Snapshot
	ToggleAutoTakeover func() bool
	TakeoverNow        func(targetName string)
	OpenLog            func()
	Quit               func()
}

// MenuModel 是两平台菜单的共同显示模型。
type MenuModel struct {
	BarTitle        string
	BarTooltip      string
	AppearsDisabled bool
	Header          string
	StatusLines     []string
	ShowAutoToggle  bool
	AutoChecked     bool
	TakeoverTargets []string
	ShowOpenLog     bool
}

// BuildMenuModel 将守护状态转换为原生菜单所需的文本和开关。
func BuildMenuModel(snap Snapshot, hasLog bool) MenuModel {
	m := MenuModel{
		BarTitle: "汉", AppearsDisabled: true, Header: "Antigravity 汉化助手",
		ShowAutoToggle: !snap.AttachOnly, AutoChecked: snap.AutoTakeover, ShowOpenLog: hasLog,
	}
	active := 0
	for _, target := range snap.Targets {
		bullet := "○ "
		if target.Active {
			bullet = "● "
			active++
		}
		m.StatusLines = append(m.StatusLines, bullet+target.Name+"："+target.StatusLine)
		if !snap.AttachOnly && target.CanTakeoverNow {
			m.TakeoverTargets = append(m.TakeoverTargets, target.Name)
		}
	}
	m.AppearsDisabled = active == 0
	m.BarTooltip = "Antigravity 汉化助手 · "
	switch {
	case active > 0:
		if len(snap.Targets) == 1 {
			m.BarTooltip += "已汉化"
		} else {
			m.BarTooltip += fmt.Sprintf("已汉化 %d/%d", active, len(snap.Targets))
		}
		if m.ShowAutoToggle && !m.AutoChecked {
			m.BarTooltip += "（已暂停自动汉化）"
		}
	case m.ShowAutoToggle && !m.AutoChecked:
		m.BarTooltip += "已暂停自动汉化"
	case snap.AttachOnly:
		m.BarTooltip += "仅连接模式"
	case len(snap.Targets) == 1:
		m.BarTooltip += snap.Targets[0].StatusLine
	default:
		m.BarTooltip += "等待启动"
	}
	return m
}

// menuActions 在两平台以相同的顺序声明菜单项。
type menuActions struct {
	line      func(string)
	separator func()
	toggle    func(bool)
	takeover  func(int, string)
	openLog   func()
	quit      func()
}

func (m MenuModel) populate(actions menuActions) {
	actions.line(m.Header)
	for _, line := range m.StatusLines {
		actions.line(line)
	}
	actions.separator()
	if m.ShowAutoToggle {
		actions.toggle(m.AutoChecked)
	}
	for i, name := range m.TakeoverTargets {
		actions.takeover(i, "重启并汉化 "+name)
	}
	if m.ShowAutoToggle || len(m.TakeoverTargets) > 0 || m.ShowOpenLog {
		if m.ShowOpenLog {
			actions.openLog()
		}
		actions.separator()
	}
	actions.quit()
}
