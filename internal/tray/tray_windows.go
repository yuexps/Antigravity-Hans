//go:build windows

package tray

import (
	"context"
	_ "embed"
	"fmt"
	"os"
	"runtime"
	"syscall"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

//go:embed icon_windows.png
var windowsIconData []byte

const (
	wmNull      = 0x0000
	wmClose     = 0x0010
	wmLButtonUp = 0x0202
	wmRButtonUp = 0x0205
	wmRefresh   = 0x8001
	wmTrayIcon  = 0x8002

	nimAdd     = 0
	nimModify  = 1
	nimDelete  = 2
	nifMessage = 1
	nifIcon    = 2
	nifTip     = 4

	mfGrayed    = 0x0001
	mfChecked   = 0x0008
	mfSeparator = 0x0800
	tpmFlags    = 0x0002 | 0x0080 | 0x0100 // 允许右键选择，直接返回命令编号。
)

type winPoint struct{ x, y int32 }

type winMessage struct {
	window         uintptr
	message        uint32
	wParam, lParam uintptr
	time           uint32
	point          winPoint
	private        uint32
}

type windowClass struct {
	size, style                   uint32
	proc                          uintptr
	classExtra, windowExtra       int32
	instance, icon, cursor, brush uintptr
	menuName, className           *uint16
	smallIcon                     uintptr
}

// 与 shellapi.h 中的 NOTIFYICONDATAW 保持一致。
type notifyIconData struct {
	size             uint32
	window           uintptr
	id, flags        uint32
	callbackMessage  uint32
	icon             uintptr
	tip              [128]uint16
	state, stateMask uint32
	info             [256]uint16
	timeoutOrVersion uint32
	infoTitle        [64]uint16
	infoFlags        uint32
	guid             windows.GUID
	balloonIcon      uintptr
}

func (d *notifyIconData) setTooltip(s string) {
	clear(d.tip[:])
	offset := 0
	for _, r := range s {
		size := utf16.RuneLen(r)
		if r == 0 || offset+size >= len(d.tip) {
			break
		}
		if size == 1 {
			d.tip[offset] = uint16(r)
		} else {
			first, second := utf16.EncodeRune(r)
			d.tip[offset], d.tip[offset+1] = uint16(first), uint16(second)
		}
		offset += size
	}
}

type windowsTray struct {
	user, shell    *syscall.LazyDLL
	handlers       Handlers
	data           notifyIconData
	taskbarCreated uint32
	hasIcon        bool
	menuTracking   bool
	closing        bool
}

// Run 在调用线程运行 Windows 消息循环，退出时销毁图标和窗口。
func Run(ctx context.Context, handlers Handlers, notify <-chan struct{}) error {
	if ctx.Err() != nil {
		return nil
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	t := &windowsTray{
		user:     syscall.NewLazyDLL("user32.dll"),
		shell:    syscall.NewLazyDLL("shell32.dll"),
		handlers: handlers,
	}
	defWindowProc := t.user.NewProc("DefWindowProcW")
	kernel := syscall.NewLazyDLL("kernel32.dll")
	instance, _, err := kernel.NewProc("GetModuleHandleW").Call(0)
	if instance == 0 {
		return fmt.Errorf("获取托盘模块句柄: %w", err)
	}
	className, _ := windows.UTF16PtrFromString("AntigravityHansTrayWindow")
	// Go 回调句柄随进程存活。窗口销毁后解除其对托盘状态的引用。
	state := t
	defer func() { state = nil }()
	wndProc := windows.NewCallback(func(hwnd uintptr, msg uint32, wp, lp uintptr) uintptr {
		if state == nil {
			res, _, _ := defWindowProc.Call(hwnd, uintptr(msg), wp, lp)
			return res
		}
		return state.windowProc(hwnd, msg, wp, lp)
	})
	class := windowClass{
		size: uint32(unsafe.Sizeof(windowClass{})), proc: wndProc, instance: instance, className: className,
	}
	ok, _, err := t.user.NewProc("RegisterClassExW").Call(uintptr(unsafe.Pointer(&class)))
	if ok == 0 {
		return fmt.Errorf("注册系统托盘窗口类: %w", err)
	}
	defer func() {
		t.user.NewProc("UnregisterClassW").Call(uintptr(unsafe.Pointer(className)), instance)
	}()
	window, _, err := t.user.NewProc("CreateWindowExW").Call(0, uintptr(unsafe.Pointer(className)), 0, 0, 0, 0, 0, 0, 0, 0, instance, 0)
	if window == 0 {
		return fmt.Errorf("创建系统托盘窗口: %w", err)
	}
	defer t.user.NewProc("DestroyWindow").Call(window)
	taskbarName, _ := windows.UTF16PtrFromString("TaskbarCreated")
	taskbarCreated, _, _ := t.user.NewProc("RegisterWindowMessageW").Call(uintptr(unsafe.Pointer(taskbarName)))
	t.taskbarCreated = uint32(taskbarCreated)
	icon, owned := t.loadIcon()
	if owned {
		defer t.user.NewProc("DestroyIcon").Call(icon)
	}
	t.data = notifyIconData{
		size: uint32(unsafe.Sizeof(notifyIconData{})), window: window, id: 1,
		flags: nifMessage | nifIcon | nifTip, callbackMessage: wmTrayIcon, icon: icon,
	}
	t.refreshIcon()
	// Explorer 重启会清除旧图标，隐藏的顶层窗口会收到 TaskbarCreated 以便重建。
	defer t.notifyIcon(nimDelete)

	loopDone := make(chan struct{})
	dispatchDone := make(chan struct{})
	go dispatchWindowsTray(ctx, notify, window, t.user.NewProc("PostMessageW"), loopDone, dispatchDone)
	defer func() {
		close(loopDone)
		<-dispatchDone
	}()

	var msg winMessage
	get := t.user.NewProc("GetMessageW")
	dispatch := t.user.NewProc("DispatchMessageW")
	for {
		result, _, err := get.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
		switch int32(result) {
		case -1:
			return fmt.Errorf("读取系统托盘窗口消息: %w", err)
		case 0:
			return nil
		default:
			dispatch.Call(uintptr(unsafe.Pointer(&msg)))
		}
	}
}

func dispatchWindowsTray(ctx context.Context, notify <-chan struct{}, window uintptr, post *syscall.LazyProc, loopDone <-chan struct{}, done chan<- struct{}) {
	defer close(done)
	for {
		select {
		case <-loopDone:
			return
		case <-ctx.Done():
			post.Call(window, wmClose, 0, 0)
			return
		case _, ok := <-notify:
			if !ok {
				notify = nil
				continue
			}
			post.Call(window, wmRefresh, 0, 0)
		}
	}
}

func (t *windowsTray) loadIcon() (uintptr, bool) {
	if len(windowsIconData) > 0 {
		icon, _, _ := t.user.NewProc("CreateIconFromResourceEx").Call(
			uintptr(unsafe.Pointer(&windowsIconData[0])),
			uintptr(len(windowsIconData)),
			1,
			0x00030000,
			32,
			32,
			0,
		)
		runtime.KeepAlive(windowsIconData)
		if icon != 0 {
			return icon, true
		}
	}
	if exe, err := os.Executable(); err == nil {
		if path, err := windows.UTF16PtrFromString(exe); err == nil {
			var smallIcon uintptr
			count, _, _ := t.shell.NewProc("ExtractIconExW").Call(uintptr(unsafe.Pointer(path)), 0, 0, uintptr(unsafe.Pointer(&smallIcon)), 1)
			if count == 1 && smallIcon != 0 {
				return smallIcon, true
			}
		}
	}
	icon, _, _ := t.user.NewProc("LoadIconW").Call(0, 32512) // IDI_APPLICATION 为系统共享资源。
	return icon, false
}

func (t *windowsTray) notifyIcon(op uintptr) bool {
	result, _, _ := t.shell.NewProc("Shell_NotifyIconW").Call(op, uintptr(unsafe.Pointer(&t.data)))
	return result != 0
}

func (t *windowsTray) refreshIcon() {
	t.data.setTooltip(BuildMenuModel(t.handlers.Snapshot(), t.handlers.OpenLog != nil).BarTooltip)
	if t.hasIcon && t.notifyIcon(nimModify) {
		return
	}
	t.hasIcon = t.notifyIcon(nimAdd)
}

func (t *windowsTray) windowProc(hwnd uintptr, msg uint32, wp, lp uintptr) uintptr {
	switch msg {
	case wmClose:
		t.closing = true
		if t.menuTracking {
			t.user.NewProc("EndMenu").Call()
		}
		t.user.NewProc("PostQuitMessage").Call(0)
		return 0
	case wmRefresh:
		t.refreshIcon()
		return 0
	case wmTrayIcon:
		if !t.closing && !t.menuTracking && (lp == wmLButtonUp || lp == wmRButtonUp) {
			t.popupMenu(hwnd)
		}
		return 0
	default:
		if t.taskbarCreated != 0 && msg == t.taskbarCreated {
			t.hasIcon = false
			t.refreshIcon()
			return 0
		}
		result, _, _ := t.user.NewProc("DefWindowProcW").Call(hwnd, uintptr(msg), wp, lp)
		return result
	}
}

func (t *windowsTray) popupMenu(hwnd uintptr) {
	m := BuildMenuModel(t.handlers.Snapshot(), t.handlers.OpenLog != nil)
	menu, _, _ := t.user.NewProc("CreatePopupMenu").Call()
	if menu == 0 {
		return
	}
	var commands []func()
	appendMenu := t.user.NewProc("AppendMenuW")
	appendItem := func(title string, flags uintptr, command func()) {
		var id uintptr
		if command != nil {
			commands = append(commands, command)
			id = uintptr(len(commands))
		}
		label, err := windows.UTF16PtrFromString(title)
		if err == nil {
			appendMenu.Call(menu, flags, id, uintptr(unsafe.Pointer(label)))
		}
	}
	m.populate(menuActions{
		line:      func(title string) { appendItem(title, mfGrayed, nil) },
		separator: func() { appendMenu.Call(menu, mfSeparator, 0, 0) },
		toggle: func(checked bool) {
			var flags uintptr
			if checked {
				flags = mfChecked
			}
			appendItem("自动汉化", flags, func() {
				if t.handlers.ToggleAutoTakeover != nil {
					t.handlers.ToggleAutoTakeover()
				}
			})
		},
		takeover: func(i int, title string) {
			appendItem(title, 0, func() {
				if t.handlers.TakeoverNow != nil {
					t.handlers.TakeoverNow(m.TakeoverTargets[i])
				}
			})
		},
		openLog: func() { appendItem("查看日志", 0, t.handlers.OpenLog) },
		quit:    func() { appendItem("退出汉化助手", 0, t.handlers.Quit) },
	})
	var p winPoint
	t.user.NewProc("GetCursorPos").Call(uintptr(unsafe.Pointer(&p)))
	t.user.NewProc("SetForegroundWindow").Call(hwnd)
	t.menuTracking = true
	id, _, _ := t.user.NewProc("TrackPopupMenu").Call(menu, tpmFlags, uintptr(p.x), uintptr(p.y), 0, hwnd, 0)
	t.menuTracking = false
	t.user.NewProc("PostMessageW").Call(hwnd, wmNull, 0, 0)
	t.user.NewProc("DestroyMenu").Call(menu)
	if !t.closing && id > 0 && id <= uintptr(len(commands)) {
		commands[id-1]()
	}
}
