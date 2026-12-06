//go:build darwin

package tray

import (
	"context"
	_ "embed"
	"fmt"
	"reflect"
	"runtime"
	"structs"
	"sync"
	"sync/atomic"
	"unsafe"

	"github.com/ebitengine/purego"
	"github.com/ebitengine/purego/objc"
)

//go:embed icon_darwin.pdf
var darwinIconData []byte

const (
	cocoaPath         = "/System/Library/Frameworks/Cocoa.framework/Cocoa"
	trayDelegateName  = "AntigravityHansTrayDelegate"
	trayStateIvarName = "trayState"
)

type darwinDelegateClass struct {
	once  sync.Once
	class objc.Class
	err   error
}

// 类由 Objective-C 运行时保存。注册器属于调用方，回调通过各自的 delegate 找到状态。
func (d *darwinDelegateClass) register() (objc.Class, error) {
	d.once.Do(func() {
		if d.class = objc.GetClass(trayDelegateName); d.class != 0 {
			return
		}
		d.class, d.err = objc.RegisterClass(trayDelegateName, objc.GetClass("NSObject"), nil,
			[]objc.FieldDef{{Name: trayStateIvarName, Type: reflect.TypeFor[objc.ID](), Attribute: objc.ReadOnly}},
			[]objc.MethodDef{
				{Cmd: selector("refreshMenu"), Fn: refreshMenu},
				{Cmd: selector("stopApp"), Fn: stopApp},
				{Cmd: selector("applicationDidFinishLaunching:"), Fn: onDidFinishLaunching},
				{Cmd: selector("onToggleAuto:"), Fn: onToggleAuto},
				{Cmd: selector("onTakeover:"), Fn: onTakeover},
				{Cmd: selector("onOpenLog:"), Fn: onOpenLog},
				{Cmd: selector("onQuit:"), Fn: onQuit},
			})
	})
	return d.class, d.err
}

type darwinTray struct {
	ctx            context.Context
	stopped        atomic.Bool
	handlers       Handlers
	model          MenuModel
	app            objc.ID
	statusBar      objc.ID
	statusItem     objc.ID
	icon           objc.ID
	menu           objc.ID
	delegate       objc.ID
	stateReference objc.ID
	stateIvar      objc.Ivar
}

// Run 在进程主线程运行 AppKit，收到取消后移除菜单栏项目并退出事件循环。
func Run(ctx context.Context, handlers Handlers, notify <-chan struct{}) error {
	if ctx.Err() != nil {
		return nil
	}
	// 已注册的 Objective-C 类在进程内继续有效，Cocoa 也随进程保持加载。
	if _, err := purego.Dlopen(cocoaPath, purego.RTLD_LAZY|purego.RTLD_GLOBAL); err != nil {
		return fmt.Errorf("加载 Cocoa 框架失败: %w", err)
	}
	registration := darwinDelegateClass{}
	class, err := registration.register()
	if err != nil {
		return fmt.Errorf("注册菜单栏回调: %w", err)
	}
	defer drainPool()()

	t := &darwinTray{ctx: ctx, handlers: handlers, stateIvar: class.InstanceVariable(trayStateIvarName)}
	var pin runtime.Pinner
	pin.Pin(t)
	defer pin.Unpin()
	defer t.release()

	t.app = cocoaClass("NSApplication").Send(selector("sharedApplication"))
	if !objc.Send[bool](t.app, selector("setActivationPolicy:"), int(1)) {
		return fmt.Errorf("无法启用 macOS 菜单栏模式")
	}
	t.statusBar = cocoaClass("NSStatusBar").Send(selector("systemStatusBar"))
	t.statusItem = t.statusBar.Send(selector("statusItemWithLength:"), -1.0).Send(selector("retain"))
	if t.statusItem == 0 {
		return fmt.Errorf("无法创建 macOS 菜单栏图标")
	}
	t.icon = newMacTemplateIcon(darwinIconData)
	t.menu = newMacMenu()
	t.delegate = objc.ID(class).Send(selector("new"))
	// NSValue 只保存不透明地址。释放 delegate 前清除地址，最后解除 Go 对象的固定。
	t.stateReference = cocoaClass("NSValue").Send(selector("valueWithPointer:"), t).Send(selector("retain"))
	t.delegate.SetIvar(t.stateIvar, t.stateReference)
	t.app.Send(selector("setDelegate:"), t.delegate)
	t.statusItem.Send(selector("setMenu:"), t.menu)
	t.delegate.Send(selector("refreshMenu"))

	if ctx.Err() != nil {
		return nil
	}

	// 调度协程单独持有 delegate，主线程可在 stopApp 中释放托盘的所有权。
	delegate := t.delegate.Send(selector("retain"))
	loopDone := make(chan struct{})
	dispatchDone := make(chan struct{})
	go dispatchMacTray(ctx, notify, delegate, t, loopDone, dispatchDone)
	t.app.Send(selector("run"))
	close(loopDone)
	<-dispatchDone
	delegate.Send(selector("release"))
	return nil
}

func dispatchMacTray(ctx context.Context, notify <-chan struct{}, delegate objc.ID, t *darwinTray, loopDone <-chan struct{}, done chan<- struct{}) {
	// NSAutoreleasePool 绑定创建它的 OS 线程，锁定线程防止 Go 调度迁移导致 libobjc SIGABRT。
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	defer close(done)
	refresh, stop := selector("refreshMenu"), selector("stopApp")
	for {
		select {
		case <-loopDone:
			return
		case <-ctx.Done():
			t.stopped.Store(true)
			scheduleOnMainThread(delegate, stop)
			return
		case _, ok := <-notify:
			if !ok {
				notify = nil
				continue
			}
			scheduleOnMainThread(delegate, refresh)
		}
	}
}

func scheduleOnMainThread(delegate objc.ID, sel objc.SEL) {
	defer drainPool()()
	// 不传自定义 modes 时，Foundation 默认使用内置 NSRunLoopCommonModes 常量，
	// 可在常规循环与菜单展开（NSEventTrackingRunLoopMode）期间可靠投递；
	// 自行构造内容为 "kCFRunLoopCommonModes" 的 NSString 传入 modes: 不会被 CoreFoundation
	// 识别为公共模式哨兵常量，会导致刷新与退出投递静默失效。
	delegate.Send(selector("performSelectorOnMainThread:withObject:waitUntilDone:"), sel, objc.ID(0), false)
}

func (t *darwinTray) release() {
	if t.app != 0 && t.delegate != 0 {
		t.app.Send(selector("setDelegate:"), objc.ID(0))
	}
	if t.statusItem != 0 {
		t.menu.Send(selector("cancelTracking"))
		t.statusBar.Send(selector("removeStatusItem:"), t.statusItem)
		t.statusItem.Send(selector("setMenu:"), objc.ID(0))
		t.statusItem.Send(selector("release"))
		t.statusItem = 0
	}
	if t.icon != 0 {
		t.icon.Send(selector("release"))
		t.icon = 0
	}
	if t.menu != 0 {
		t.menu.Send(selector("release"))
		t.menu = 0
	}
	if t.delegate != 0 {
		t.delegate.SetIvar(t.stateIvar, 0)
		t.stateReference.Send(selector("release"))
		t.delegate.Send(selector("release"))
		t.delegate = 0
	}
}

func selector(name string) objc.SEL { return objc.RegisterName(name) }

func cocoaClass(name string) objc.ID { return objc.ID(objc.GetClass(name)) }

func drainPool() func() {
	pool := cocoaClass("NSAutoreleasePool").Send(selector("new"))
	drained := false
	return func() {
		if drained || pool == 0 {
			return
		}
		drained = true
		pool.Send(selector("drain"))
	}
}

func nsString(s string) objc.ID {
	// purego 将 Go string 转成临时 C 字符串并补齐 NUL，NSString 在调用期间复制内容。
	return cocoaClass("NSString").Send(selector("stringWithUTF8String:"), s)
}

func newMacMenu() objc.ID {
	menu := cocoaClass("NSMenu").Send(selector("new"))
	menu.Send(selector("setAutoenablesItems:"), false)
	return menu
}

func delegateTray(delegate objc.ID) *darwinTray {
	state := delegate.GetIvar(delegate.Class().InstanceVariable(trayStateIvarName))
	return objc.Send[*darwinTray](state, selector("pointerValue"))
}

func refreshMenu(delegate objc.ID, _ objc.SEL) {
	defer drainPool()()
	t := delegateTray(delegate)
	if t == nil {
		return
	}
	t.model = BuildMenuModel(t.handlers.Snapshot(), t.handlers.OpenLog != nil)
	button := t.statusItem.Send(selector("button"))
	if t.icon != 0 {
		button.Send(selector("setImage:"), t.icon)
		button.Send(selector("setImagePosition:"), int(1)) // NSImageOnly
		button.Send(selector("setTitle:"), nsString(""))
		button.Send(selector("setAccessibilityTitle:"), nsString("Antigravity 汉化助手"))
	} else {
		button.Send(selector("setTitle:"), nsString(t.model.BarTitle))
	}
	button.Send(selector("setToolTip:"), nsString(t.model.BarTooltip))
	button.Send(selector("setAppearsDisabled:"), t.model.AppearsDisabled)
	fillMacMenu(t.menu, delegate, t.model)
}

func fillMacMenu(menu, delegate objc.ID, m MenuModel) {
	menu.Send(selector("removeAllItems"))
	appendItem := func(title, action string, enabled bool) objc.ID {
		var sel objc.SEL
		if action != "" {
			sel = selector(action)
		}
		item := cocoaClass("NSMenuItem").Send(selector("alloc")).Send(
			selector("initWithTitle:action:keyEquivalent:"), nsString(title), sel, nsString(""))
		item.Send(selector("setTarget:"), delegate)
		item.Send(selector("setEnabled:"), enabled)
		menu.Send(selector("addItem:"), item)
		item.Send(selector("release"))
		return item
	}
	m.populate(menuActions{
		line: func(title string) { appendItem(title, "", false) },
		separator: func() {
			menu.Send(selector("addItem:"), cocoaClass("NSMenuItem").Send(selector("separatorItem")))
		},
		toggle: func(checked bool) {
			state := 0
			if checked {
				state = 1
			}
			appendItem("自动汉化", "onToggleAuto:", true).Send(selector("setState:"), state)
		},
		takeover: func(i int, title string) {
			appendItem(title, "onTakeover:", true).Send(selector("setTag:"), i)
		},
		openLog: func() { appendItem("查看日志", "onOpenLog:", true) },
		quit:    func() { appendItem("退出汉化助手", "onQuit:", true) },
	})
}

func onToggleAuto(delegate objc.ID, _ objc.SEL, _ objc.ID) {
	defer drainPool()()
	if t := delegateTray(delegate); t != nil && t.handlers.ToggleAutoTakeover != nil {
		t.handlers.ToggleAutoTakeover()
	}
}

func onTakeover(delegate objc.ID, _ objc.SEL, sender objc.ID) {
	defer drainPool()()
	if t := delegateTray(delegate); t != nil && t.handlers.TakeoverNow != nil {
		tag := objc.Send[int](sender, selector("tag"))
		if sender.Send(selector("menu")) == t.menu && tag >= 0 && tag < len(t.model.TakeoverTargets) {
			t.handlers.TakeoverNow(t.model.TakeoverTargets[tag])
		}
	}
}

func onOpenLog(delegate objc.ID, _ objc.SEL, _ objc.ID) {
	defer drainPool()()
	if t := delegateTray(delegate); t != nil && t.handlers.OpenLog != nil {
		t.handlers.OpenLog()
	}
}

func onQuit(delegate objc.ID, _ objc.SEL, _ objc.ID) {
	defer drainPool()()
	if t := delegateTray(delegate); t != nil && t.handlers.Quit != nil {
		t.handlers.Quit()
	}
}

type nsPoint struct {
	_ structs.HostLayout
	X float64
	Y float64
}

type nsSize struct {
	_      structs.HostLayout
	Width  float64
	Height float64
}

func newMacTemplateIcon(data []byte) objc.ID {
	if len(data) == 0 {
		return 0
	}
	nsData := cocoaClass("NSData").Send(selector("dataWithBytes:length:"), unsafe.Pointer(&data[0]), uintptr(len(data)))
	runtime.KeepAlive(data)
	if nsData == 0 {
		return 0
	}
	img := cocoaClass("NSImage").Send(selector("alloc")).Send(selector("initWithData:"), nsData)
	if img == 0 {
		return 0
	}
	img.Send(selector("setSize:"), nsSize{Width: 18, Height: 18})
	img.Send(selector("setTemplate:"), true)
	return img
}

func macWakeEvent(location nsPoint) objc.ID {
	return cocoaClass("NSEvent").Send(selector("otherEventWithType:location:modifierFlags:timestamp:windowNumber:context:subtype:data1:data2:"),
		uint(15), location, uint(0), 0.0, int(0), objc.ID(0), int16(0), int(0), int(0))
}

func onDidFinishLaunching(delegate objc.ID, _ objc.SEL, _ objc.ID) {
	defer drainPool()()
	if t := delegateTray(delegate); t != nil && (t.stopped.Load() || t.ctx.Err() != nil) {
		stopApp(delegate, 0)
	}
}

func stopApp(delegate objc.ID, _ objc.SEL) {
	defer drainPool()()
	if t := delegateTray(delegate); t != nil {
		if !objc.Send[bool](t.app, selector("isRunning")) {
			t.stopped.Store(true)
			return
		}
		t.release()
		t.app.Send(selector("stop:"), objc.ID(0))
		t.app.Send(selector("postEvent:atStart:"), macWakeEvent(nsPoint{}), true)
	}
}
