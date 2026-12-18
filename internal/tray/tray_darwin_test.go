//go:build darwin

package tray

import (
	"context"
	"os"
	"runtime"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
)

var mainThreadTasks = make(chan func())

// AppKit 自动释放池与主 RunLoop 归属 OS 主线程：锁定主线程并提供调度入口供测试验证主线程投递。
func TestMain(m *testing.M) {
	runtime.LockOSThread()
	done := make(chan int, 1)
	go func() {
		done <- m.Run()
	}()
	for {
		select {
		case fn := <-mainThreadTasks:
			fn()
		case code := <-done:
			os.Exit(code)
		}
	}
}

// testing 会在独立协程中运行每个测试。把 Cocoa 操作和自动释放池的整个
// 生命周期放在 TestMain 锁定的线程上。回调中用 Error 和 return 报错，
// 不能调用只允许在测试协程中使用的 Fatal 或 FailNow。
func runCocoaTest(t *testing.T, fn func()) {
	t.Helper()
	done := make(chan struct{})
	mainThreadTasks <- func() {
		defer close(done)
		if _, err := purego.Dlopen(cocoaPath, purego.RTLD_LAZY|purego.RTLD_GLOBAL); err != nil {
			t.Error(err)
			return
		}
		if !objc.Send[bool](cocoaClass("NSThread"), selector("isMainThread")) {
			t.Error("Cocoa 测试必须在 macOS 主线程执行")
			return
		}
		defer drainPool()()
		fn()
	}
	<-done
}

func TestDarwinNSStringUTF8(t *testing.T) {
	runCocoaTest(t, func() {
		for _, original := range []string{"", "汉", "立即重启并汉化 Antigravity IDE", "运行日志 🧪"} {
			if got := objc.Send[string](nsString(original), selector("UTF8String")); got != original {
				t.Errorf("NSString 中文往返得到 %q，期望 %q", got, original)
			}
		}
	})
}

func TestDarwinDelegateAndMenu(t *testing.T) {
	runCocoaTest(t, func() { checkDarwinDelegateAndMenu(t) })
}

func checkDarwinDelegateAndMenu(t *testing.T) {
	registration := darwinDelegateClass{}
	class, err := registration.register()
	if err != nil || class == 0 {
		t.Errorf("注册 delegate 失败: %v", err)
		return
	}
	if again, err := registration.register(); err != nil || again != class {
		t.Errorf("重复注册得到 %v, %v", again, err)
		return
	}
	another := darwinDelegateClass{}
	if again, err := another.register(); err != nil || again != class {
		t.Errorf("重复创建注册器得到 %v, %v", again, err)
		return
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
		t.Error("原生菜单应保留手动设置的禁用状态")
		return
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
		t.Errorf("菜单项数量得到 %d，期望 %d", count, len(want))
		return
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
		t.Errorf("回调或 tag 错误: %v", calls)
		return
	}
	if got := objc.Send[int](state.menu.Send(selector("itemAtIndex:"), 4), selector("state")); got != 1 {
		t.Errorf("勾选态应为 1，得到 %d", got)
		return
	}
	snap.AttachOnly = true
	state.delegate.Send(selector("refreshMenu"))
	if got := objc.Send[int](state.menu, selector("numberOfItems")); got != 7 {
		t.Errorf("重新构建应移除两个接管项及自动开关，得到 %d 项", got)
	}
}

func TestDarwinWakeEventABI(t *testing.T) {
	runCocoaTest(t, func() {
		want := nsPoint{X: 12.5, Y: 34.25}
		event := macWakeEvent(want)
		if got := objc.Send[uint](event, selector("type")); got != 15 {
			t.Errorf("唤醒事件类型得到 %d，期望 15", got)
		}
		if got := objc.Send[nsPoint](event, selector("locationInWindow")); got != want {
			t.Errorf("NSPoint 传参得到 %+v，期望 %+v", got, want)
		}
	})
}

func TestDarwinTemplateIcon(t *testing.T) {
	runCocoaTest(t, func() {
		icon := newMacTemplateIcon(darwinIconData)
		if icon == 0 {
			t.Error("无法加载嵌入的矢量模板图标")
			return
		}
		defer icon.Send(selector("release"))
		size := objc.Send[nsSize](icon, selector("size"))
		if size != (nsSize{Width: 18, Height: 18}) {
			t.Errorf("图标尺寸得到 %+v，期望 18x18", size)
		}
		if !objc.Send[bool](icon, selector("isTemplate")) {
			t.Error("菜单栏图标必须启用模板模式以自适应深浅外观")
		}
	})
}

func TestDarwinDispatchMacTrayRefreshesInCommonModes(t *testing.T) {
	cf, err := purego.Dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", purego.RTLD_LAZY|purego.RTLD_GLOBAL)
	if err != nil {
		t.Fatal(err)
	}
	var cfRunLoopGetMain func() uintptr
	var cfRunLoopAddCommonMode func(rl uintptr, mode objc.ID)
	purego.RegisterLibFunc(&cfRunLoopGetMain, cf, "CFRunLoopGetMain")
	purego.RegisterLibFunc(&cfRunLoopAddCommonMode, cf, "CFRunLoopAddCommonMode")

	runCocoaTest(t, func() {
		registration := darwinDelegateClass{}
		class, err := registration.register()
		if err != nil || class == 0 {
			t.Errorf("注册 delegate 失败: %v", err)
			return
		}

		var mu sync.Mutex
		snap := Snapshot{
			Version:      "v-test",
			AutoTakeover: true,
			Targets:      []TargetState{{Name: "Antigravity", StatusLine: "等待启动", Active: false}},
		}
		var calls atomic.Int32
		state := &darwinTray{
			handlers: Handlers{
				Snapshot: func() Snapshot {
					calls.Add(1)
					mu.Lock()
					defer mu.Unlock()
					cp := snap
					cp.Targets = slices.Clone(snap.Targets)
					return cp
				},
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

		if !state.model.AppearsDisabled {
			t.Errorf("初始待命态 AppearsDisabled 应为 true")
			return
		}

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		notify := make(chan struct{}, 1)
		loopDone := make(chan struct{})
		dispatchDone := make(chan struct{})
		delegate := state.delegate.Send(selector("retain"))
		go dispatchMacTray(ctx, notify, delegate, state, loopDone, dispatchDone)
		defer func() {
			close(loopDone)
			<-dispatchDone
			delegate.Send(selector("release"))
		}()

		rl := cocoaClass("NSRunLoop").Send(selector("mainRunLoop"))
		pumpUntil := func(mode objc.ID, wantCalls int32) bool {
			deadline := time.Now().Add(2 * time.Second)
			for time.Now().Before(deadline) {
				if calls.Load() >= wantCalls {
					return true
				}
				until := cocoaClass("NSDate").Send(selector("dateWithTimeIntervalSinceNow:"), 0.02)
				rl.Send(selector("runMode:beforeDate:"), mode, until)
				if calls.Load() >= wantCalls {
					return true
				}
				time.Sleep(5 * time.Millisecond)
			}
			return calls.Load() >= wantCalls
		}

		// 1) 常规运行循环（NSDefaultRunLoopMode）：状态从“等待启动”更新为“已汉化”，图标恢复高亮。
		mu.Lock()
		snap.Targets[0] = TargetState{Name: "Antigravity", StatusLine: "已汉化", Active: true}
		mu.Unlock()
		notify <- struct{}{}
		if !pumpUntil(nsString("kCFRunLoopDefaultMode"), 2) {
			t.Errorf("默认运行循环下未收到主线程 refreshMenu 投递")
			return
		}
		if state.model.AppearsDisabled {
			t.Errorf("已汉化状态下 AppearsDisabled 应为 false")
		}
		if got := objc.Send[string](state.menu.Send(selector("itemAtIndex:"), 1).Send(selector("title")), selector("UTF8String")); got != "● Antigravity：已汉化" {
			t.Errorf("默认模式刷新后的菜单项得到 %q，期望 %q", got, "● Antigravity：已汉化")
		}

		// 2) 自定义公共模式（模拟菜单展开时的 NSEventTrackingRunLoopMode）：同样应可靠触发刷新。
		trackingMode := nsString("AntigravityHansTestTrackingMode")
		cfRunLoopAddCommonMode(cfRunLoopGetMain(), trackingMode)
		mu.Lock()
		snap.AutoTakeover = false
		snap.Targets[0] = TargetState{Name: "Antigravity", StatusLine: "已暂停自动汉化", Active: false}
		mu.Unlock()
		notify <- struct{}{}
		if !pumpUntil(trackingMode, 3) {
			t.Errorf("公共运行循环模式（菜单展开场景）下未收到主线程 refreshMenu 投递")
			return
		}
		if !state.model.AppearsDisabled {
			t.Errorf("暂停状态下 AppearsDisabled 应为 true")
		}
		if got := objc.Send[string](state.menu.Send(selector("itemAtIndex:"), 1).Send(selector("title")), selector("UTF8String")); got != "○ Antigravity：已暂停自动汉化" {
			t.Errorf("公共模式刷新后的菜单项得到 %q，期望 %q", got, "○ Antigravity：已暂停自动汉化")
		}
	})
}
