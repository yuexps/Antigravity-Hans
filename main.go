package main

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/signal"
	"runtime"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/cdp"
	"antigravity-hans/internal/cli"
	"antigravity-hans/internal/daemon"
	"antigravity-hans/internal/overlay"
	"antigravity-hans/internal/process"
	"antigravity-hans/internal/selfupdate"
	"antigravity-hans/internal/shortcut"
	"antigravity-hans/internal/tray"
)

// Version 由编译时通过 -ldflags "-X main.Version=v1.0.0" 注入。
var Version = "dev"

func main() {
	runtime.LockOSThread()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := runMain(ctx, os.Args[1:])
	stop()
	if code != 0 {
		os.Exit(code)
	}
}

func runMain(ctx context.Context, args []string) int {
	background, err := parseBackgroundCLI(args, app.IsWindows)
	if err != nil {
		fmt.Printf("[错误] %v\n", err)
		return 2
	}
	// --nogui（快捷方式 / 后台启动）时控制台不可见，禁止等待标准输入。
	interactive := !slices.Contains(args, "--nogui")
	if !interactive {
		process.HideConsole()
	}

	if background.service != "" {
		if err := daemon.ManageService(background.service, background.config); err != nil {
			fmt.Printf("[错误] %v\n", err)
			return 1
		}
		return 0
	}

	if slices.Contains(args, "--stop") {
		process.StopMonitors(process.MonitorTargets(args))
		return 0
	}

	selfupdate.CleanupStaleBackup(nil)

	trustExternal := slices.Contains(args, "--trust-external-overlay")
	overlaySource := overlay.VersionPrelude(Version) + overlay.LoadSource(trustExternal)
	trustCustom := slices.Contains(args, overlay.TrustCustomTranslationsArg)
	overlaySource = overlay.CustomTranslationsPrelude(overlay.LoadCustomTranslations(trustCustom)) + overlaySource

	if background.daemon {
		daemonCtx, daemonCancel := context.WithCancel(ctx)
		updater := cdp.NewUpdateCoordinator()
		var restartMu sync.Mutex
		var restartExe string
		opts := daemon.Options{
			Version:    Version,
			AttachOnly: background.config.AttachOnly,
			WithProxy:  background.config.WithProxy,
			Updater:    updater,
			OnUpdateRestart: func(exePath string) {
				updater.MarkRestarting(exePath)
				restartMu.Lock()
				if restartExe == "" {
					restartExe = exePath
				}
				restartMu.Unlock()
				daemonCancel()
			},
		}
		targets := daemonTargets(background.config)
		if background.config.NoTray {
			daemon.Run(daemonCtx, targets, overlaySource, opts)
		} else {
			runDaemonTray(daemonCtx, targets, overlaySource, opts)
		}
		daemonCancel()
		if restartExe != "" {
			return restartDaemonAfterUpdate(restartExe, args, background.config.NoTray)
		}
		return 0
	}

	// 仅传入信任修饰参数时仍进入交互主菜单，避免 Windows 无法在菜单中使用自定义词库。
	enterMenu := isMenuOnlyArgs(args) && interactive
	done := make(chan int, 1)
	go func() {
		if enterMenu {
			done <- cli.RunMainMenuContext(ctx, Version, overlaySource, trustExternal, trustCustom)
			return
		}
		done <- dispatchCLI(ctx, args, overlaySource, interactive, trustCustom, Version)
	}()
	select {
	case code := <-done:
		return code
	case <-ctx.Done():
		// 给予后台收尾短暂宽限期（释放监视器锁、完成原子写入），避免中断破坏状态。
		select {
		case <-done:
		case <-time.After(3 * time.Second):
		}
		fmt.Println("\n\n[提示] 汉化监视已由用户终止退出。")
		return 0
	}
}

type daemonRestartMode int

const (
	daemonRestartExec daemonRestartMode = iota
	daemonRestartLaunchd
	daemonRestartSpawn
)

// selectDaemonRestartMode 决定后台守护自更新后的重启方式。
// macOS 启用菜单栏图标时避免 syscall.Exec，防止 PID 不变但 vpid 递增触发 MenuBarAgent/FrontBoard 冲突。
func selectDaemonRestartMode(isMac, noTray bool, xpcService string) daemonRestartMode {
	if !isMac || noTray {
		return daemonRestartExec
	}
	if xpcService == daemon.LaunchAgentLabel {
		return daemonRestartLaunchd
	}
	return daemonRestartSpawn
}

func restartDaemonAfterUpdate(restartExe string, args []string, noTray bool) int {
	switch selectDaemonRestartMode(app.IsMac, noTray, os.Getenv("XPC_SERVICE_NAME")) {
	case daemonRestartLaunchd:
		fmt.Println("[提示] 后台守护已更新，正在退出交由 launchd 启动新版进程...")
		return 1
	case daemonRestartSpawn:
		if err := selfupdate.SpawnProcess(restartExe, args); err != nil {
			fmt.Printf("[警告] 后台守护启动新版本失败，请手动重启: %v\n", err)
			return 1
		}
		return 0
	default:
		if err := selfupdate.RestartProcess(restartExe, args); err != nil {
			fmt.Printf("[警告] 后台守护热重启新版本失败，请手动重启: %v\n", err)
			return 1
		}
		return 0
	}
}

func daemonTargets(cfg daemon.ServiceConfig) []app.Config {
	var targets []app.Config
	if cfg.App || !cfg.IDE {
		targets = append(targets, app.DefaultNormal())
	}
	if cfg.IDE {
		targets = append(targets, app.DefaultIDE())
	}
	return targets
}

func isMenuOnlyArgs(args []string) bool {
	for _, arg := range args {
		if arg != "--trust-external-overlay" && arg != overlay.TrustCustomTranslationsArg {
			return false
		}
	}
	return true
}

func runDaemonTray(ctx context.Context, targets []app.Config, overlaySource string, opts daemon.Options) {
	daemonCtx, daemonCancel := context.WithCancel(ctx)
	defer daemonCancel()
	ctrl := daemon.NewController(targets, opts.Version)
	notify := make(chan struct{}, 1)
	ctrl.SetOnChange(func() {
		select {
		case notify <- struct{}{}:
		default:
		}
	})
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer daemonCancel()
		ctrl.Run(daemonCtx, targets, overlaySource, opts)
	}()
	if err := tray.Run(daemonCtx, tray.Handlers{
		Snapshot:           func() tray.Snapshot { return daemonTraySnapshot(ctrl.Snapshot(), opts.AttachOnly) },
		ToggleAutoTakeover: ctrl.ToggleAutoTakeover,
		TakeoverNow:        ctrl.TriggerTakeover,
		OpenLog:            daemonLogAction(),
		Quit:               daemonCancel,
	}, notify); err != nil {
		// 托盘不可用时保持无界面守护，直到收到退出信号或守护结束。
		fmt.Printf("[提示] 无法初始化或运行托盘: %v\n", err)
		select {
		case <-daemonCtx.Done():
		case <-done:
		}
	}
	daemonCancel()
	<-done
}

func daemonTraySnapshot(snap daemon.StatusSnapshot, attachOnly bool) tray.Snapshot {
	result := tray.Snapshot{Version: snap.Version, AutoTakeover: snap.AutoTakeover, AttachOnly: attachOnly}
	for _, target := range snap.Targets {
		state := tray.TargetState{
			Name: target.Name, StatusLine: string(target.Phase), Active: target.Phase == daemon.PhaseWatching,
		}
		if !attachOnly && target.MainPID > 0 && target.CDPPort == 0 {
			switch target.Phase {
			case daemon.PhaseSkippedLongRunning, daemon.PhaseSkippedUserExited, daemon.PhasePaused, daemon.PhaseCircuitOpen, daemon.PhaseTakeoverFailed:
				state.CanTakeoverNow = true
			}
		}
		result.Targets = append(result.Targets, state)
	}
	return result
}

func daemonLogAction() func() {
	path := daemon.LogPath()
	if path == "" {
		return nil
	}
	return func() {
		if info, err := os.Stat(path); err != nil || !info.Mode().IsRegular() {
			fmt.Printf("[提示] 日志文件尚未生成: %s\n", path)
			return
		}
		if err := process.RevealInFileManager(path); err != nil {
			fmt.Printf("[提示] 无法在文件管理器中显示日志: %v\n", err)
		}
	}
}

type backgroundCLI struct {
	daemon  bool
	service daemon.ServiceAction
	config  daemon.ServiceConfig
}

func parseBackgroundCLI(args []string, isWindows bool) (backgroundCLI, error) {
	var result backgroundCLI
	var remaining []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		switch {
		case arg == "--daemon":
			result.daemon = true
		case arg == "--service" || strings.HasPrefix(arg, "--service="):
			if result.service != "" {
				return result, fmt.Errorf("--service 只能出现一次")
			}
			action, inline := strings.CutPrefix(arg, "--service=")
			if !inline && i+1 < len(args) {
				i++
				action = args[i]
			}
			switch daemon.ServiceAction(action) {
			case daemon.ServiceInstall, daemon.ServiceUninstall, daemon.ServiceStatus:
				result.service = daemon.ServiceAction(action)
			default:
				return result, fmt.Errorf("--service 需要 install、uninstall 或 status")
			}
		default:
			remaining = append(remaining, arg)
		}
	}
	if !result.daemon && result.service == "" {
		if slices.Contains(remaining, "--no-tray") {
			return result, fmt.Errorf("--no-tray 仅用于 --daemon 或 --service install")
		}
		return result, nil
	}
	if result.daemon && result.service != "" {
		return result, fmt.Errorf("--daemon 不能与 --service 同时使用")
	}
	if result.service != "" && result.service != daemon.ServiceInstall && len(remaining) != 0 {
		return result, fmt.Errorf("--service %s 无需附加参数", result.service)
	}
	for _, arg := range remaining {
		switch arg {
		case "--app", "-app":
			result.config.App = true
		case "--ide", "-ide":
			result.config.IDE = true
		case "--attach-only":
			result.config.AttachOnly = true
		case "--no-tray":
			result.config.NoTray = true
		case "--with-proxy":
			result.config.WithProxy = true
		case "--trust-external-overlay":
			result.config.TrustExternalOverlay = true
		case overlay.TrustCustomTranslationsArg:
			result.config.TrustCustomTranslations = true
		case "--nogui":
		default:
			return result, fmt.Errorf("后台守护不支持与 %q 共用", arg)
		}
	}
	if result.config.WithProxy && (!isWindows || result.config.AttachOnly) {
		return result, fmt.Errorf("--with-proxy 仅支持 Windows，且不能与 --attach-only 共用")
	}
	return result, nil
}

func dispatchCLI(ctx context.Context, args []string, overlaySource string, interactive, trustCustom bool, version string) int {
	for _, arg := range args {
		switch arg {
		case "--patch", "-patch", "--shortcut", "-shortcut", "--create-shortcut",
			"--app", "-app", "--ide", "-ide", "--attach-only", "--with-proxy",
			"--nogui", "--trust-external-overlay", overlay.TrustCustomTranslationsArg:
		default:
			fmt.Printf("[错误] 未知参数: %s\n", arg)
			printCLIUsage()
			return 1
		}
	}

	input := bufio.NewReader(os.Stdin)

	isPatch := slices.Contains(args, "--patch") || slices.Contains(args, "-patch")
	isShortcut := slices.Contains(args, "--shortcut") || slices.Contains(args, "-shortcut") || slices.Contains(args, "--create-shortcut")
	isApp := slices.Contains(args, "--app") || slices.Contains(args, "-app")
	isIDE := slices.Contains(args, "--ide") || slices.Contains(args, "-ide")
	attachOnly := slices.Contains(args, "--attach-only")
	withProxy := slices.Contains(args, "--with-proxy")

	if withProxy {
		switch {
		case !app.IsWindows:
			fmt.Println("[错误] 自动代理启动仅支持 Windows。")
			return 1
		case isPatch || attachOnly || (!isShortcut && !isApp && !isIDE):
			fmt.Println("[错误] --with-proxy 仅用于动态汉化启动或生成快捷方式，不能与 --attach-only 一起使用。")
			return 1
		}
	}
	if isPatch {
		cli.RunPatchMenu(overlaySource)
		return 0
	}

	if isShortcut {
		return runShortcutCLI(isApp, isIDE, shortcut.Options{TrustCustomTranslations: trustCustom, WithProxy: withProxy})
	}
	if isApp && isIDE {
		fmt.Println("[错误] 动态监视模式一次只能指定 --app 或 --ide；如需同时托管两者请使用 --daemon --app --ide。")
		return 1
	}
	trustExternal := slices.Contains(args, "--trust-external-overlay")
	if isIDE {
		cfg := app.DefaultIDE()
		restartFailed := false
		options := cdp.RunOptions{
			Interactive: interactive,
			AttachOnly:  attachOnly,
			WithProxy:   withProxy,
			Version:     version,
			OnUpdateRestart: func(exePath string) {
				if err := selfupdate.RestartProcess(exePath, selfupdate.StandaloneAttachArgs(cfg, trustExternal, trustCustom)); err != nil {
					restartFailed = true
					fmt.Printf("[警告] 自动热重启新版本失败，请手动重新启动: %v\n", err)
				}
			},
		}
		cdp.RunContext(ctx, cfg, overlaySource, options, input)
		if restartFailed {
			return 1
		}
		return 0
	}
	if isApp {
		cfg := app.DefaultNormal()
		restartFailed := false
		options := cdp.RunOptions{
			Interactive: interactive,
			AttachOnly:  attachOnly,
			WithProxy:   withProxy,
			Version:     version,
			OnUpdateRestart: func(exePath string) {
				if err := selfupdate.RestartProcess(exePath, selfupdate.StandaloneAttachArgs(cfg, trustExternal, trustCustom)); err != nil {
					restartFailed = true
					fmt.Printf("[警告] 自动热重启新版本失败，请手动重新启动: %v\n", err)
				}
			},
		}
		cdp.RunContext(ctx, cfg, overlaySource, options, input)
		if restartFailed {
			return 1
		}
		return 0
	}

	printCLIUsage()
	return 1
}

func runShortcutCLI(isApp, isIDE bool, options shortcut.Options) int {
	var targets []app.Config
	switch {
	case isApp && isIDE:
		targets = []app.Config{app.DefaultNormal(), app.DefaultIDE()}
	case isIDE:
		targets = []app.Config{app.DefaultIDE()}
	case isApp:
		targets = []app.Config{app.DefaultNormal()}
	default:
		targets = []app.Config{app.DefaultNormal(), app.DefaultIDE()}
	}
	exitCode := 0
	for _, cfg := range targets {
		if err := shortcut.Create(cfg, options); err != nil {
			fmt.Printf("[错误] 创建快捷方式失败: %v\n", err)
			exitCode = 1
		}
	}
	return exitCode
}

func printCLIUsage() {
	fmt.Println("未知的命令行参数。用法：")
	fmt.Println("  antigravity-hans --app             # 动态汉化 Antigravity")
	fmt.Println("  antigravity-hans --ide             # 动态汉化 Antigravity IDE")
	fmt.Println("  antigravity-hans --patch           # 静态补丁菜单")
	fmt.Println("  antigravity-hans --shortcut        # 生成两者的中文快捷方式/包装 App")
	fmt.Println("  antigravity-hans --shortcut --app  # 生成 Antigravity 中文快捷方式")
	fmt.Println("  antigravity-hans --shortcut --ide  # 生成 Antigravity IDE 中文快捷方式")
	fmt.Println("  antigravity-hans --stop            # 结束由本工具启动的汉化监视器")
	fmt.Println("  antigravity-hans --app --attach-only  # 仅连接已有调试端口，不启动或重启应用")
	fmt.Println("  antigravity-hans --daemon [--app] [--ide] [--attach-only] [--no-tray]  # 后台守护，默认只托管普通版")
	fmt.Println("  antigravity-hans --service install [--app] [--ide] [--no-tray]         # 安装守护服务，默认只托管普通版")
	fmt.Println("  antigravity-hans --service status                       # 查看服务配置和监视器状态")
	fmt.Println("  antigravity-hans --service uninstall                    # 卸载守护服务")
	fmt.Println("  --no-tray 关闭 macOS 菜单栏图标或 Windows 系统托盘")
	if app.IsWindows {
		fmt.Println("  antigravity-hans --app --with-proxy  # 使用自动检测的代理启动，可换成 --ide")
		fmt.Println("  antigravity-hans --shortcut --app --with-proxy  # 生成自动代理快捷方式，可换成 --ide")
		fmt.Println("  antigravity-hans --service install --app --with-proxy  # 托管普通版并自动检测代理")
	}
	fmt.Println("  antigravity-hans --trust-external-overlay  # 跳过校验，强制加载同目录外部汉化脚本")
	fmt.Println("  antigravity-hans --trust-custom-translations  # 显式信任同目录自定义翻译名单")
}
