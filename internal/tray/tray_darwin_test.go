//go:build darwin

package tray

import (
	"os"
	"runtime"
	"slices"
	"testing"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
)

// AppKit 自动释放池归属创建它的线程：测试协程发生线程迁移会让 drain 落到别的线程上。
func TestMain(m *testing.M) {
	runtime.LockOSThread()
	os.Exit(m.Run())
}

func loadCocoaForTest(t *testing.T) {
	t.Helper()
	if _, err := purego.Dlopen(cocoaPath, purego.RTLD_LAZY|purego.RTLD_GLOBAL); err != nil {
		t.Fatal(err)
	}
}

func TestDarwinNSStringUTF8(t *testing.T) {
	loadCocoaForTest(t)
	defer drainPool()()
	for _, original := range []string{"", "汉", "立即重启并汉化 Antigravity IDE", "运行日志 🧪"} {
		if got := objc.Send[string](nsString(original), selector("UTF8String")); got != original {
			t.Fatalf("NSString 中文往返得到 %q，期望 %q", got, original)
		}
	}
}

func TestDarwinDelegateAndMenu(t *testing.T) {
	loadCocoaForTest(t)
	defer drainPool()()
	registration := darwinDelegateClass{}
	class, err := registration.register()
	if err != nil || class == 0 {
		t.Fatalf("注册 delegate 失败: %v", err)
	}
	if again, err := registration.register(); err != nil || again != class {
		t.Fatalf("重复注册得到 %v, %v", again, err)
	}
	another := darwinDelegateClass{}
	if again, err := another.register(); err != nil || again != class {
		t.Fatalf("重复创建注册器得到 %v, %v", again, err)
	}
	var calls []string
	snap := Snapshot{Version: "v-test", AutoTakeover: true, Targets: []TargetState{
		{Name: "Antigravity", StatusLine: "已运行（未自动重启）", CanTakeoverNow: true},
		{Name: "Antigravity IDE", StatusLine: "已临时退出汉化", CanTakeoverNow: true},
	}}
	state := &darwinTray{
		handlers: Handlers{
			Snapshot:           func() Snapshot { return snap },
			ToggleAutoTakeover: func() bool { calls = append(calls, "toggle"); return false },
			TakeoverNow:        func(name string) { calls = append(calls, name) },
			OpenLog:            func() { calls = append(calls, "log") },
			Quit:               func() { calls = append(calls, "quit") },
		},
		stateIvar: class.InstanceVariable(trayStateIvarName),
		menu:      newMacMenu(),
		delegate:  objc.ID(class).Send(selector("new")),
	}
	var pin runtime.Pinner
	pin.Pin(state)
	defer pin.Unpin()
	defer state.release()
	state.stateReference = cocoaClass("NSValue").Send(selector("valueWithPointer:"), state).Send(selector("retain"))
	state.delegate.SetIvar(state.stateIvar, state.stateReference)
	state.delegate.Send(selector("refreshMenu"))
	if objc.Send[bool](state.menu, selector("autoenablesItems")) {
		t.Fatal("原生菜单应保留手动设置的禁用状态")
	}
	want := []struct {
		title, action string
		enabled       bool
	}{
		{title: "Antigravity 汉化助手"},
		{title: "○ Antigravity：已运行（未自动重启）"},
		{title: "○ Antigravity IDE：已临时退出汉化"},
		{},
		{"自动汉化", "onToggleAuto:", true},
		{"重启并汉化 Antigravity", "onTakeover:", true},
		{"重启并汉化 Antigravity IDE", "onTakeover:", true},
		{"查看日志", "onOpenLog:", true},
		{},
		{"退出汉化助手", "onQuit:", true},
	}
	if count := objc.Send[int](state.menu, selector("numberOfItems")); count != len(want) {
		t.Fatalf("菜单项数量得到 %d，期望 %d", count, len(want))
	}
	for i, row := range want {
		item := state.menu.Send(selector("itemAtIndex:"), i)
		if row.title == "" {
			if !objc.Send[bool](item, selector("isSeparatorItem")) {
				t.Errorf("第 %d 项应为分隔线", i)
			}
			continue
		}
		title := objc.Send[string](item.Send(selector("title")), selector("UTF8String"))
		if title != row.title || objc.Send[bool](item, selector("isEnabled")) != row.enabled {
			t.Errorf("第 %d 项文本或启用状态错误: %q", i, title)
		}
		if row.action != "" {
			sel := selector(row.action)
			if objc.Send[objc.SEL](item, selector("action")) != sel || item.Send(selector("target")) != state.delegate {
				t.Errorf("第 %d 项回调绑定错误", i)
			}
			state.delegate.Send(sel, item)
		}
	}
	if !slices.Equal(calls, []string{"toggle", "Antigravity", "Antigravity IDE", "log", "quit"}) {
		t.Fatalf("回调或 tag 错误: %v", calls)
	}
	if got := objc.Send[int](state.menu.Send(selector("itemAtIndex:"), 4), selector("state")); got != 1 {
		t.Fatalf("勾选态应为 1，得到 %d", got)
	}
	snap.AttachOnly = true
	state.delegate.Send(selector("refreshMenu"))
	if got := objc.Send[int](state.menu, selector("numberOfItems")); got != 7 {
		t.Fatalf("重新构建应移除两个接管项及自动开关，得到 %d 项", got)
	}
}

func TestDarwinWakeEventABI(t *testing.T) {
	loadCocoaForTest(t)
	defer drainPool()()
	want := nsPoint{X: 12.5, Y: 34.25}
	event := macWakeEvent(want)
	if got := objc.Send[uint](event, selector("type")); got != 15 {
		t.Fatalf("唤醒事件类型得到 %d，期望 15", got)
	}
	if got := objc.Send[nsPoint](event, selector("locationInWindow")); got != want {
		t.Fatalf("NSPoint 传参得到 %+v，期望 %+v", got, want)
	}
}

func TestDarwinTemplateIcon(t *testing.T) {
	loadCocoaForTest(t)
	defer drainPool()()
	icon := newMacTemplateIcon(darwinIconData)
	if icon == 0 {
		t.Fatal("无法加载嵌入的矢量模板图标")
	}
	defer icon.Send(selector("release"))
	size := objc.Send[nsSize](icon, selector("size"))
	if size != (nsSize{Width: 18, Height: 18}) {
		t.Fatalf("图标尺寸得到 %+v，期望 18x18", size)
	}
	if !objc.Send[bool](icon, selector("isTemplate")) {
		t.Fatal("菜单栏图标必须启用模板模式以自适应深浅外观")
	}
}
