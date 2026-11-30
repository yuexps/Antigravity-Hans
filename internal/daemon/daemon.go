// Package daemon 管理用户会话中的后台汉化监视和服务。
package daemon

import (
	"context"
	"fmt"
	"sync"
	"time"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/cdp"
	"antigravity-hans/internal/process"
)

// Options 配置守护轮询、接管与恢复策略。
type Options struct {
	Version              string
	AttachOnly           bool
	WithProxy            bool
	PollInterval         time.Duration
	RecoverPollInterval  time.Duration
	RecoverWindow        time.Duration
	TakeoverMaxUptime    time.Duration
	ColdSettleDelay      time.Duration
	UpdateSettleDelay    time.Duration
	CircuitFailureLimit  int
	CircuitFailureWindow time.Duration
	CircuitCooldown      time.Duration
}

func (o Options) normalize() Options {
	for _, entry := range []struct {
		value    *time.Duration
		fallback time.Duration
	}{
		{&o.PollInterval, 1500 * time.Millisecond},
		{&o.RecoverPollInterval, 500 * time.Millisecond},
		{&o.RecoverWindow, 45 * time.Second},
		{&o.TakeoverMaxUptime, 15 * time.Second},
		{&o.ColdSettleDelay, 800 * time.Millisecond},
		{&o.UpdateSettleDelay, 1500 * time.Millisecond},
		{&o.CircuitFailureWindow, 2 * time.Minute},
		{&o.CircuitCooldown, 5 * time.Minute},
	} {
		if *entry.value <= 0 {
			*entry.value = entry.fallback
		}
	}
	if o.CircuitFailureLimit <= 0 {
		o.CircuitFailureLimit = 2
	}
	return o
}

// Ops 是状态机对进程、CDP 与时间的依赖。
type Ops interface {
	AcquireLock(cfg app.Config) (func(), bool)
	Inspect(cfg app.Config) ProcSnapshot
	Watch(ctx context.Context, cfg app.Config, overlaySource, version string) cdp.WatchResult
	GracefulQuit(cfg app.Config) bool
	SelectFreePort(preferred int) (int, bool)
	LaunchWithDebug(exePath string, port int, proxy process.LaunchProxy, extraArgs []string) error
	WaitForPort(port int, timeoutMs int) bool
	FocusApp(cfg app.Config)
	Now() time.Time
	Sleep(ctx context.Context, d time.Duration) bool
}

// Supervisor 运行可注入进程操作和代理检测的接管策略。
type Supervisor struct {
	Ops         Ops
	DetectProxy func() (process.LaunchProxy, error)
}

// Run 并行监视各目标，并等待所有监视器释放独占锁。
func Run(ctx context.Context, targets []app.Config, overlaySource string, opts Options) {
	var wg sync.WaitGroup
	for _, cfg := range targets {
		wg.Go(func() { RunTarget(ctx, cfg, overlaySource, opts) })
	}
	wg.Wait()
}

// RunTarget 使用实际系统操作监视一个目标。
func RunTarget(ctx context.Context, cfg app.Config, overlaySource string, opts Options) {
	s := Supervisor{Ops: &systemOps{ctx: ctx}}
	s.RunTarget(ctx, cfg, overlaySource, opts)
}

type takeoverCircuit struct {
	failures  []time.Time
	openUntil time.Time
	reported  bool
}

func (c *takeoverCircuit) recordFailure(now time.Time, opts Options) {
	for len(c.failures) > 0 && now.Sub(c.failures[0]) > opts.CircuitFailureWindow {
		c.failures = c.failures[1:]
	}
	c.failures = append(c.failures, now)
	if len(c.failures) >= opts.CircuitFailureLimit {
		c.openUntil = now.Add(opts.CircuitCooldown)
		c.failures = nil
		c.reported = false
	}
}

// RunTarget 守护一个应用。仅接管已存在且通过身份检查的实例。
func (s Supervisor) RunTarget(ctx context.Context, cfg app.Config, overlaySource string, opts Options) {
	if ctx.Err() != nil {
		return
	}
	opts = opts.normalize()
	ops := s.Ops
	release, ok := ops.AcquireLock(cfg)
	if !ok {
		return
	}
	defer release()

	// 启动时间与 PID 一起记录，复用 PID 的新实例仍可接管。
	skippedPIDs := make(map[int32]time.Time)
	attemptedPIDs := make(map[int32]time.Time)
	var lastBundleModTime, recoverUntil time.Time
	var circuit takeoverCircuit

	for ctx.Err() == nil {
		snap := ops.Inspect(cfg)
		now := ops.Now()
		if ctx.Err() != nil {
			return
		}
		if snap.UpdaterRunning {
			recoverUntil = now.Add(opts.RecoverWindow)
		}
		recovering := now.Before(recoverUntil)
		poll := opts.PollInterval
		if recovering {
			poll = opts.RecoverPollInterval
		}
		if !snap.Running {
			if !ops.Sleep(ctx, poll) {
				return
			}
			continue
		}
		skippedAt, skipped := skippedPIDs[snap.MainPID]
		if skipped && skippedAt.Equal(snap.StartedAt) {
			if !ops.Sleep(ctx, opts.PollInterval) {
				return
			}
			continue
		}
		if snap.CDPPort > 0 {
			lastBundleModTime = snap.BundleModTime
			recoverUntil = time.Time{}
			circuit = takeoverCircuit{}
			watchCfg := cfg
			watchCfg.Port = snap.CDPPort
			result := ops.Watch(ctx, watchCfg, overlaySource, opts.Version)
			if ctx.Err() != nil {
				return
			}
			if result.UserExited {
				skippedPIDs[snap.MainPID] = snap.StartedAt
				fmt.Println("[提示] 用户已从页面主动退出当前实例汉化，本轮不再自动注入；下次启动或更新后恢复。")
				poll = opts.PollInterval
			} else {
				recoverUntil = ops.Now().Add(opts.RecoverWindow)
				poll = opts.RecoverPollInterval
			}
			if !ops.Sleep(ctx, poll) {
				return
			}
			continue
		}
		if opts.AttachOnly {
			skippedPIDs[snap.MainPID] = snap.StartedAt
			fmt.Printf("[提示] %s 未开启调试端口，仅连接模式会等待下次启动。\n", cfg.Name)
			if !ops.Sleep(ctx, opts.PollInterval) {
				return
			}
			continue
		}
		if snap.UpdaterRunning {
			if !ops.Sleep(ctx, opts.RecoverPollInterval) {
				return
			}
			continue
		}
		if attemptedAt, ok := attemptedPIDs[snap.MainPID]; ok && attemptedAt.Equal(snap.StartedAt) {
			if !ops.Sleep(ctx, opts.PollInterval) {
				return
			}
			continue
		}
		postUpdate := recovering || (!lastBundleModTime.IsZero() && !snap.BundleModTime.IsZero() && !snap.BundleModTime.Equal(lastBundleModTime))
		if !postUpdate && !snap.StartedAt.IsZero() && now.Sub(snap.StartedAt) > opts.TakeoverMaxUptime {
			skippedPIDs[snap.MainPID] = snap.StartedAt
			fmt.Printf("[提示] %s 已运行一段时间，等待下次启动或更新后自动接管。\n", cfg.Name)
			if !ops.Sleep(ctx, opts.PollInterval) {
				return
			}
			continue
		}
		if now.Before(circuit.openUntil) {
			if !circuit.reported {
				fmt.Printf("[提示] %s 连续接管失败，暂停重试 %s。\n", cfg.Name, opts.CircuitCooldown)
				circuit.reported = true
			}
			if !ops.Sleep(ctx, opts.PollInterval) {
				return
			}
			continue
		}
		settle := opts.ColdSettleDelay
		if postUpdate {
			settle = opts.UpdateSettleDelay
		}
		if !ops.Sleep(ctx, settle) {
			return
		}
		confirmed := ops.Inspect(cfg)
		if ctx.Err() != nil {
			return
		}
		if confirmed.UpdaterRunning {
			recoverUntil = ops.Now().Add(opts.RecoverWindow)
		}
		if !confirmed.Running || confirmed.MainPID != snap.MainPID || !confirmed.StartedAt.Equal(snap.StartedAt) ||
			confirmed.MainExe != snap.MainExe || confirmed.CDPPort > 0 || confirmed.UpdaterRunning {
			continue
		}
		attemptedPIDs[confirmed.MainPID] = confirmed.StartedAt
		if err := s.takeover(ctx, cfg, confirmed, opts); err != nil {
			if ctx.Err() != nil {
				return
			}
			fmt.Printf("[提示] %s 接管失败: %v\n", cfg.Name, err)
			circuit.recordFailure(ops.Now(), opts)
			continue
		}
		lastBundleModTime = confirmed.BundleModTime
		circuit = takeoverCircuit{}
	}
}

func (s Supervisor) takeover(ctx context.Context, cfg app.Config, snap ProcSnapshot, opts Options) error {
	ops := s.Ops
	if !app.IsExpectedExecutable(snap.MainExe, cfg) {
		return fmt.Errorf("应用启动路径校验失败: %s", snap.MainExe)
	}
	args := process.FilterPreservedLaunchArgs(snap.Cmdline)
	var proxy process.LaunchProxy
	if opts.WithProxy {
		var err error
		if s.DetectProxy != nil {
			proxy, err = s.DetectProxy()
		} else {
			proxy, err = process.DetectLaunchProxyContext(ctx)
		}
		if err != nil {
			return fmt.Errorf("代理检测失败: %w", err)
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if !ops.GracefulQuit(cfg) {
		return fmt.Errorf("应用未正常退出")
	}
	if !ops.Sleep(ctx, 500*time.Millisecond) {
		return ctx.Err()
	}
	port, ok := ops.SelectFreePort(cfg.Port)
	if !ok {
		return fmt.Errorf("没有可用的调试端口")
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err := ops.LaunchWithDebug(snap.MainExe, port, proxy, args); err != nil {
		return err
	}
	if !ops.WaitForPort(port, 20000) {
		return fmt.Errorf("等待调试端口 %d 就绪超时", port)
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	ops.FocusApp(cfg)
	return nil
}

// 每个目标持有独立的系统操作实例，将退出请求绑定到刚核验的快照。
type systemOps struct {
	ctx      context.Context
	snapshot ProcSnapshot
	lastExe  string
}

func (*systemOps) AcquireLock(cfg app.Config) (func(), bool) { return process.AcquireMonitorLock(cfg) }
func (o *systemOps) Inspect(cfg app.Config) ProcSnapshot {
	o.snapshot = inspect(o.ctx, cfg, o.lastExe)
	if o.snapshot.MainExe != "" {
		o.lastExe = o.snapshot.MainExe
	}
	return o.snapshot
}
func (*systemOps) Watch(ctx context.Context, cfg app.Config, source, version string) cdp.WatchResult {
	var mu sync.Mutex
	return cdp.WatchContext(ctx, cfg, source, version, make(map[string]bool), &mu)
}
func (o *systemOps) GracefulQuit(cfg app.Config) bool {
	snap := o.snapshot
	return process.GracefulQuitInstance(o.ctx, cfg, process.MainProcess{PID: snap.MainPID, Exe: snap.MainExe, StartedAt: snap.StartedAt})
}
func (*systemOps) SelectFreePort(preferred int) (int, bool) { return cdp.SelectFreePort(preferred) }
func (*systemOps) LaunchWithDebug(exe string, port int, proxy process.LaunchProxy, args []string) error {
	return process.LaunchWithDebugArgs(exe, port, proxy, args)
}
func (o *systemOps) WaitForPort(port int, timeoutMs int) bool {
	return cdp.WaitForPortContext(o.ctx, port, timeoutMs)
}
func (*systemOps) FocusApp(cfg app.Config) { process.FocusRunningNormalApp(cfg) }
func (*systemOps) Now() time.Time          { return time.Now() }
func (*systemOps) Sleep(ctx context.Context, d time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(d):
		return ctx.Err() == nil
	}
}
