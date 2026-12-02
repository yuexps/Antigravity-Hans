package cdp

import (
	"bufio"
	"context"
	"fmt"
	"sync"
	"time"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/process"
)

// RunOptions 配置动态汉化的启动方式。
type RunOptions struct {
	Interactive     bool
	AttachOnly      bool
	WithProxy       bool
	Version         string
	Updater         *UpdateCoordinator
	OnUpdateRestart func(exePath string)
}

// Run 启动并监视目标应用。
func Run(cfg app.Config, overlaySource string, options RunOptions, input *bufio.Reader) {
	RunContext(context.Background(), cfg, overlaySource, options, input)
}

// RunContext 启动目标应用，并随调用方上下文结束 CDP 监视。
func RunContext(ctx context.Context, cfg app.Config, overlaySource string, options RunOptions, input *bufio.Reader) {
	if ctx.Err() != nil {
		return
	}
	release, ok := process.AcquireMonitorLock(cfg)
	if !ok {
		if options.WithProxy {
			reportProxyError(options.Interactive, "无法接管汉化监视器。若已有监视器运行，请先执行 --stop，再重试代理启动。")
		}
		process.FocusRunningNormalApp(cfg)
		return
	}
	defer release()

	injectedSet := make(map[string]bool)
	var mu sync.Mutex
	updater := options.Updater
	if updater == nil {
		updater = NewUpdateCoordinator()
	}

	var proxy process.LaunchProxy
	if options.WithProxy {
		var err error
		proxy, err = process.DetectLaunchProxyContext(ctx)
		if err != nil {
			reportProxyError(options.Interactive, err.Error())
			return
		}
		fmt.Printf("检测到代理（%s）\n", proxy)
	} else {
		if port, found := findCDPPortContext(ctx, cfg); found {
			cfg.Port = port
			fmt.Printf("检测到 %s 调试端口 %d 已开启，直接进入监视模式...\n", cfg.Name, port)
			process.FocusRunningNormalApp(cfg)
			res := WatchContext(ctx, cfg, overlaySource, options.Version, injectedSet, &mu, updater)
			if res.UpdateRestart && options.OnUpdateRestart != nil {
				release()
				options.OnUpdateRestart(res.RestartExe)
			}
			return
		}
		if options.AttachOnly {
			fmt.Printf("[提示] 未找到 %s 可复用的调试端口；仅连接模式不会启动或重启应用。\n", cfg.Name)
			return
		}
	}

	detected := app.Detect(cfg)
	if ctx.Err() != nil {
		return
	}
	// 记住关闭前探测到的运行路径，防止便携目录/非默认路径进程退出后二次 Detect 找不到可执行文件。
	runningPath := ""
	if detected.Running && detected.Path != "" {
		runningPath = detected.Path
	}
	if detected.Running {
		if options.WithProxy {
			fmt.Printf("[提示] 检测到 %s 正在运行。正在使用当前代理配置重新拉起...\n", detected.Name)
		} else {
			fmt.Printf("[提示] 检测到 %s 正在运行，但未开启调试端口。正在重新拉起...\n", detected.Name)
		}
		if !process.KillProcess(cfg, options.Interactive, input) {
			if options.WithProxy && !options.Interactive {
				process.ShowProxyLaunchError("无法完成代理启动。请保存内容并退出应用后重试。")
			}
			return
		}
		if !waitContext(ctx, 1500*time.Millisecond) {
			return
		}
	}

	port, ok := selectFreePort(cfg.Port)
	if !ok {
		fmt.Printf("[错误] 候选端口 %v 均被占用，已中止启动。\n", candidatePorts(cfg.Port))
		return
	}
	if port != cfg.Port {
		fmt.Printf("[提示] 首选端口 %d 已被占用，本次改用 %d。\n", cfg.Port, port)
	}
	cfg.Port = port

	var targetPath string
	if runningPath != "" && app.IsExpectedExecutable(runningPath, cfg) {
		detected.Port = cfg.Port
		targetPath = runningPath
	} else {
		detected = app.Detect(cfg)
		targetPath = selectLaunchTarget(detected, options.Interactive, input)
	}
	if targetPath == "" || ctx.Err() != nil {
		return
	}

	if !app.IsExpectedExecutable(targetPath, cfg) {
		fmt.Printf("[错误] 启动路径校验未通过（期望可执行文件 %s）: %s\n", cfg.Exe, targetPath)
		return
	}

	fmt.Printf("正在以调试模式启动 %s: %s (调试端口 %d) ...\n", detected.Name, targetPath, detected.Port)
	if err := process.LaunchWithDebug(targetPath, detected.Port, proxy); err != nil {
		if options.WithProxy {
			reportProxyError(options.Interactive, err.Error())
		} else {
			fmt.Printf("[错误] 启动失败: %v\n", err)
		}
		return
	}
	fmt.Printf("正在等待 %s 调试端口就绪并建立监视...\n", detected.Name)
	if waitForPortContext(ctx, detected.Port, 20000, hasCDPTargets) {
		fmt.Printf("[成功] %s 调试接口已就绪。\n", detected.Name)
	} else {
		fmt.Printf("[警告] 等待 %s 调试端口超时，尝试直接连接...\n", detected.Name)
	}

	res := WatchContext(ctx, cfg, overlaySource, options.Version, injectedSet, &mu, updater)
	if res.UpdateRestart && options.OnUpdateRestart != nil {
		release()
		options.OnUpdateRestart(res.RestartExe)
	}
}

func reportProxyError(interactive bool, message string) {
	fmt.Printf("[错误] 代理启动失败：%s\n", message)
	if !interactive {
		process.ShowProxyLaunchError(message)
	}
}

func selectLaunchTarget(detected app.Detected, interactive bool, input *bufio.Reader) string {
	if detected.Path != "" {
		return detected.Path
	}
	switch len(detected.AllPaths) {
	case 0:
		fmt.Printf("[错误] 未能在本机找到 %s 的安装路径。\n", detected.Name)
		return ""
	case 1:
		return detected.AllPaths[0]
	default:
		fmt.Printf("\n检测到本机存在多个 %s 安装实例，请选择启动哪一个：\n", detected.Name)
		for i, p := range detected.AllPaths {
			fmt.Printf(" [%d] %s\n", i+1, p)
		}
		if !interactive {
			fmt.Printf("[提示] 非交互模式，自动选择第 1 个安装实例。\n")
			return detected.AllPaths[0]
		}
		var choice int
		fmt.Printf("请选择 (1-%d, 默认 1): ", len(detected.AllPaths))
		if input != nil {
			line, _ := input.ReadString('\n')
			fmt.Sscan(line, &choice)
		}
		if choice < 1 || choice > len(detected.AllPaths) {
			choice = 1
		}
		return detected.AllPaths[choice-1]
	}
}
