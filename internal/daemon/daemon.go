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
	Updater              *cdp.UpdateCoordinator
	OnUpdateRestart      func(exePath string)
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
	Controller  *Controller
}

// Run 并行监视各目标，并等待所有监视器释放独占锁。
func Run(ctx context.Context, targets []app.Config, overlaySource string, opts Options) {
	run(ctx, targets, overlaySource, opts, nil)
}

func run(ctx context.Context, targets []app.Config, overlaySource string, opts Options, controller *Controller) {
	updater := opts.Updater
	if updater == nil {
		updater = cdp.NewUpdateCoordinator()
	}
	opts.Updater = updater
	var wg sync.WaitGroup
	for _, cfg := range targets {
		wg.Go(func() {
			s := Supervisor{Ops: &systemOps{ctx: ctx, updater: updater}, Controller: controller}
			s.RunTarget(ctx, cfg, overlaySource, opts)
		})
	}
	wg.Wait()
	if exe, ok := updater.ConsumeRestartExe(); ok && opts.OnUpdateRestart != nil {
		opts.OnUpdateRestart(exe)
	}
}

// RunTarget 使用实际系统操作监视一个目标。
func RunTarget(ctx context.Context, cfg app.Config, overlaySource string, opts Options) {
	s := Supervisor{Ops: &systemOps{ctx: ctx, updater: cdp.NewUpdateCoordinator()}}
	s.RunTarget(ctx, cfg, overlaySource, opts)
}

type takeoverCircuit struct {
	failures  []time.Time
	openUntil time.Time
	reported  bool
}

type skippedInstance struct {
	startedAt time.Time
	phase     Phase
}

// pidRecordLimit 是 PID 记录映射的上限，超出后仅保留当前实例。
const pidRecordLimit = 32

type takeoverInterrupted struct{}

func (takeoverInterrupted) Error() string { return "自动接管状态已变更" }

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
		s.Controller.report(cfg.Name, PhaseMonitoredElsewhere, ProcSnapshot{})
		return
	}
	defer release()

	// 启动时间与 PID 一起记录，复用 PID 的新实例仍可接管。
	skippedPIDs := make(map[int32]skippedInstance)
	attemptedPIDs := make(map[int32]time.Time)
	var lastBundleModTime, recoverUntil time.Time
	var circuit takeoverCircuit
	pendingTakeover := false
	report := func(phase Phase, snap ProcSnapshot) { s.Controller.report(cfg.Name, phase, snap) }

	for ctx.Err() == nil {
		snap := ops.Inspect(cfg)
		now := ops.Now()
		if ctx.Err() != nil {
			return
		}
		prunePIDRecords(skippedPIDs, attemptedPIDs, snap.MainPID)
		if snap.UpdaterRunning {
			recoverUntil = now.Add(opts.RecoverWindow)
		}
		recovering := now.Before(recoverUntil)
		poll := opts.PollInterval
		if recovering {
			poll = opts.RecoverPollInterval
		}
		auto, manual, wake := s.Controller.controls(cfg.Name)
		if !snap.Running {
			pendingTakeover = false
			phase := PhaseIdle
			if snap.UpdaterRunning {
				phase = PhaseUpdating
			}
			report(phase, snap)
			if !s.sleep(ctx, poll, wake) {
				return
			}
			continue
		}
		manual = manual && snap.CDPPort == 0 && !snap.UpdaterRunning && !opts.AttachOnly
		skipped, wasSkipped := skippedPIDs[snap.MainPID]
		if !manual && wasSkipped && skipped.startedAt.Equal(snap.StartedAt) {
			phase := skipped.phase
			switch {
			case snap.CDPPort == 0 && snap.UpdaterRunning && !opts.AttachOnly:
				phase = PhaseUpdating
			case snap.CDPPort == 0 && !opts.AttachOnly && !auto:
				phase = PhasePaused
			}
			report(phase, snap)
			if !s.sleep(ctx, opts.PollInterval, wake) {
				return
			}
			continue
		}
		if snap.CDPPort > 0 {
			pendingTakeover = false
			s.Controller.dropManual(cfg.Name)
			lastBundleModTime = snap.BundleModTime
			recoverUntil = time.Time{}
			circuit = takeoverCircuit{}
			watchCfg := cfg
			watchCfg.Port = snap.CDPPort
			report(PhaseWatching, snap)
			result := ops.Watch(ctx, watchCfg, overlaySource, opts.Version)
			if result.UpdateRestart {
				if opts.Updater != nil {
					opts.Updater.MarkRestarting(result.RestartExe)
				}
				if opts.OnUpdateRestart != nil {
					if opts.Updater == nil {
						opts.OnUpdateRestart(result.RestartExe)
					} else if exe, ok := opts.Updater.ConsumeRestartExe(); ok {
						opts.OnUpdateRestart(exe)
					}
				}
				return
			}
			if ctx.Err() != nil {
				return
			}
			if result.UserExited {
				skippedPIDs[snap.MainPID] = skippedInstance{snap.StartedAt, PhaseSkippedUserExited}
				report(PhaseSkippedUserExited, snap)
				fmt.Println("[提示] 用户已从页面主动退出当前实例汉化，本轮不再自动注入；下次启动或更新后恢复。")
				poll = opts.PollInterval
			} else {
				recoverUntil = ops.Now().Add(opts.RecoverWindow)
				poll = opts.RecoverPollInterval
			}
			if !s.sleep(ctx, poll, wake) {
				return
			}
			continue
		}
		if opts.AttachOnly {
			s.Controller.dropManual(cfg.Name)
			skippedPIDs[snap.MainPID] = skippedInstance{snap.StartedAt, PhaseSkippedAttachOnly}
			report(PhaseSkippedAttachOnly, snap)
			fmt.Printf("[提示] %s 未开启调试端口，仅连接模式会等待下次启动。\n", cfg.Name)
			if !s.sleep(ctx, opts.PollInterval, wake) {
				return
			}
			continue
		}
		if snap.UpdaterRunning {
			report(PhaseUpdating, snap)
			if !s.sleep(ctx, opts.RecoverPollInterval, wake) {
				return
			}
			continue
		}
		if !manual {
			// 上一轮接管启动后若仍未探测到新进程 CDP 端口，计入熔断并记录新 PID，避免无限重启死循环。
			if pendingTakeover {
				pendingTakeover = false
				attemptedPIDs[snap.MainPID] = snap.StartedAt
				circuit.recordFailure(now, opts)
				if now.Before(circuit.openUntil) {
					report(PhaseCircuitOpen, snap)
				} else {
					report(PhaseTakeoverFailed, snap)
				}
				if !s.sleep(ctx, opts.PollInterval, wake) {
					return
				}
				continue
			}
			phase := automaticWaitPhase(cfg, snap, now, lastBundleModTime, recovering, auto, opts, &circuit, skippedPIDs, attemptedPIDs)
			if phase != "" {
				report(phase, snap)
				if !s.sleep(ctx, opts.PollInterval, wake) {
					return
				}
				continue
			}
			settle := opts.ColdSettleDelay
			if isPostUpdate(snap, lastBundleModTime, recovering) {
				settle = opts.UpdateSettleDelay
			}
			report(PhaseTakeover, snap)
			if !s.sleep(ctx, settle, wake) {
				return
			}
			if wasWoken(wake) {
				continue
			}
		} else {
			wake = nil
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
			s.Controller.dropManual(cfg.Name)
			continue
		}
		report(PhaseTakeover, confirmed)
		err := s.takeover(ctx, cfg, confirmed, opts, wake)
		if err == (takeoverInterrupted{}) {
			continue
		}
		attemptedPIDs[confirmed.MainPID] = confirmed.StartedAt
		s.Controller.dropManual(cfg.Name)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			fmt.Printf("[提示] %s 接管失败: %v\n", cfg.Name, err)
			circuit.recordFailure(ops.Now(), opts)
			if ops.Now().Before(circuit.openUntil) {
				report(PhaseCircuitOpen, confirmed)
			} else {
				report(PhaseTakeoverFailed, confirmed)
			}
			continue
		}
		lastBundleModTime = confirmed.BundleModTime
		pendingTakeover = true
	}
}

// prunePIDRecords 在记录过多时清理当前实例之外的条目，避免 PID 复用让映射无限增长。
func prunePIDRecords(skippedPIDs map[int32]skippedInstance, attemptedPIDs map[int32]time.Time, current int32) {
	if len(skippedPIDs) <= pidRecordLimit && len(attemptedPIDs) <= pidRecordLimit {
		return
	}
	for pid := range skippedPIDs {
		if pid != current {
			delete(skippedPIDs, pid)
		}
	}
	for pid := range attemptedPIDs {
		if pid != current {
			delete(attemptedPIDs, pid)
		}
	}
}

func wasWoken(wake <-chan struct{}) bool {
	select {
	case <-wake:
		return true
	default:
		return false
	}
}

func isPostUpdate(snap ProcSnapshot, lastBundleModTime time.Time, recovering bool) bool {
	return recovering || (!lastBundleModTime.IsZero() && !snap.BundleModTime.IsZero() && !snap.BundleModTime.Equal(lastBundleModTime))
}

func automaticWaitPhase(cfg app.Config, snap ProcSnapshot, now, lastBundleModTime time.Time, recovering, auto bool,
	opts Options, circuit *takeoverCircuit, skippedPIDs map[int32]skippedInstance, attemptedPIDs map[int32]time.Time,
) Phase {
	if !auto {
		return PhasePaused
	}
	open := now.Before(circuit.openUntil)
	if attemptedAt, ok := attemptedPIDs[snap.MainPID]; ok && attemptedAt.Equal(snap.StartedAt) {
		if open {
			return PhaseCircuitOpen
		}
		return PhaseTakeoverFailed
	}
	if !isPostUpdate(snap, lastBundleModTime, recovering) && !snap.StartedAt.IsZero() && now.Sub(snap.StartedAt) > opts.TakeoverMaxUptime {
		skippedPIDs[snap.MainPID] = skippedInstance{snap.StartedAt, PhaseSkippedLongRunning}
		fmt.Printf("[提示] %s 已运行一段时间，等待下次启动或更新后自动接管。\n", cfg.Name)
		return PhaseSkippedLongRunning
	}
	if open {
		if !circuit.reported {
			fmt.Printf("[提示] %s 连续接管失败，暂停重试 %s。\n", cfg.Name, opts.CircuitCooldown)
			circuit.reported = true
		}
		return PhaseCircuitOpen
	}
	return ""
}

func (s Supervisor) sleep(ctx context.Context, d time.Duration, wake <-chan struct{}) bool {
	if wake == nil {
		return s.Ops.Sleep(ctx, d)
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-wake:
	case <-timer.C:
	}
	return ctx.Err() == nil
}

func (s Supervisor) takeover(ctx context.Context, cfg app.Config, snap ProcSnapshot, opts Options, wake <-chan struct{}) error {
	ops := s.Ops
	if !app.IsExpectedExecutable(snap.MainExe, cfg) {
		return fmt.Errorf("应用启动路径校验失败: %s", snap.MainExe)
	}
	args := process.FilterPreservedLaunchArgs(snap.Cmdline)
	var proxy process.LaunchProxy
	var proxyErr error
	if opts.WithProxy {
		if s.DetectProxy != nil {
			proxy, proxyErr = s.DetectProxy()
		} else {
			proxy, proxyErr = process.DetectLaunchProxyContext(ctx)
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	// 代理检测可能耗时，发出退出请求前再次处理期间到达的暂停或手动指令。
	if wasWoken(wake) {
		return takeoverInterrupted{}
	}
	if proxyErr != nil {
		return fmt.Errorf("代理检测失败: %w", proxyErr)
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

// 每个目标持有独立的系统操作实例，将退出请求绑定到刚核验的快照；updater 在同一守护实例的各目标间共享。
type systemOps struct {
	ctx      context.Context
	updater  *cdp.UpdateCoordinator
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
func (o *systemOps) Watch(ctx context.Context, cfg app.Config, source, version string) cdp.WatchResult {
	var mu sync.Mutex
	return cdp.WatchContext(ctx, cfg, source, version, make(map[string]bool), &mu, o.updater)
}
func (o *systemOps) GracefulQuit(cfg app.Config) bool {
	snap := o.snapshot
	return process.GracefulQuitInstance(o.ctx, cfg, process.MainProcess{PID: snap.MainPID, Exe: snap.MainExe, StartedAt: snap.StartedAt})
}
func (*systemOps) SelectFreePort(preferred int) (int, bool) { return cdp.SelectFreePort(preferred) }
func (o *systemOps) LaunchWithDebug(exe string, port int, proxy process.LaunchProxy, args []string) error {
	return process.LaunchWithDebugContext(exe, port, proxy, o.snapshot.DisplayEnv, o.snapshot.WorkDir, args)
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
