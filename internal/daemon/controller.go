package daemon

import (
	"context"
	"sync"
	"time"

	"antigravity-hans/internal/app"
)

// Phase 表示守护目标当前所处的阶段。
type Phase string

const (
	PhaseIdle               Phase = "等待启动"
	PhaseWatching           Phase = "已汉化"
	PhaseUpdating           Phase = "等待更新完成"
	PhaseTakeover           Phase = "正在启用汉化"
	PhaseSkippedLongRunning Phase = "已运行（未自动重启）"
	PhaseSkippedUserExited  Phase = "已临时退出汉化"
	PhaseSkippedAttachOnly  Phase = "等待汉化连接"
	PhasePaused             Phase = "已暂停自动汉化"
	PhaseCircuitOpen        Phase = "启用失败，稍后重试"
	PhaseTakeoverFailed     Phase = "启用失败，等待下次启动"
	PhaseMonitoredElsewhere Phase = "已由其他监视器接管"
)

// manualRequestTTL 是手动接管请求的有效期，避免过期请求在后续轮次误触发接管。
const manualRequestTTL = 30 * time.Second

// TargetStatus 是一个守护目标的最近观测。
type TargetStatus struct {
	Name    string
	Phase   Phase
	MainPID int32
	CDPPort int
}

// StatusSnapshot 汇总当前守护设置与各目标状态。
type StatusSnapshot struct {
	Version      string
	AutoTakeover bool
	Targets      []TargetStatus
}

type targetControl struct {
	status       TargetStatus
	wake         chan struct{}
	manual       bool
	manualExpire time.Time
}

// Controller 管理守护状态和外部接管请求。
type Controller struct {
	mu           sync.Mutex
	version      string
	autoTakeover bool
	targets      []targetControl
	onChange     func()
}

// NewController 初始化目标状态并默认启用自动接管。
func NewController(targets []app.Config, version string) *Controller {
	c := &Controller{version: version, autoTakeover: true}
	for _, cfg := range targets {
		c.targets = append(c.targets, targetControl{
			status: TargetStatus{Name: cfg.Name, Phase: PhaseIdle},
			wake:   make(chan struct{}),
		})
	}
	return c
}

// SetOnChange 注册状态变更通知。回调可在守护协程中执行，也可读取 Snapshot。
func (c *Controller) SetOnChange(fn func()) {
	c.mu.Lock()
	c.onChange = fn
	c.mu.Unlock()
}

// Snapshot 按启动时的目标顺序返回独立的状态副本。
func (c *Controller) Snapshot() StatusSnapshot {
	c.mu.Lock()
	defer c.mu.Unlock()
	snap := StatusSnapshot{Version: c.version, AutoTakeover: c.autoTakeover}
	for _, target := range c.targets {
		snap.Targets = append(snap.Targets, target.status)
	}
	return snap
}

// SetAutoTakeover 更新自动接管设置并立即唤醒各目标。
func (c *Controller) SetAutoTakeover(enabled bool) {
	c.setAutoTakeover(func(bool) bool { return enabled })
}

// ToggleAutoTakeover 原子切换自动接管，并返回切换后的状态。
func (c *Controller) ToggleAutoTakeover() bool {
	return c.setAutoTakeover(func(enabled bool) bool { return !enabled })
}

func (c *Controller) setAutoTakeover(update func(bool) bool) bool {
	c.mu.Lock()
	enabled := update(c.autoTakeover)
	if enabled == c.autoTakeover {
		c.mu.Unlock()
		return enabled
	}
	c.autoTakeover = enabled
	for i := range c.targets {
		c.targets[i].signal()
	}
	fn := c.onChange
	c.mu.Unlock()
	if fn != nil {
		fn()
	}
	return enabled
}

// TriggerTakeover 请求在下一次进程核验时接管指定目标。
func (c *Controller) TriggerTakeover(targetName string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if target := c.target(targetName); target != nil {
		target.manual = true
		target.manualExpire = time.Now().Add(manualRequestTTL)
		target.signal()
	}
}

// dropManual 清除已消费或已失效的手动接管请求。
func (c *Controller) dropManual(name string) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if target := c.target(name); target != nil {
		target.manual = false
	}
}

// Run 并行守护各目标，返回前等待它们释放监视锁。
func (c *Controller) Run(ctx context.Context, targets []app.Config, overlaySource string, opts Options) {
	if opts.Version == "" {
		opts.Version = c.version
	}
	run(ctx, targets, overlaySource, opts, c)
}

// target 只能在持有 mu 时调用。
func (c *Controller) target(name string) *targetControl {
	for i := range c.targets {
		if c.targets[i].status.Name == name {
			return &c.targets[i]
		}
	}
	return nil
}

// 每次变更关闭旧通道，既能唤醒正在等待的目标，也能让稳定等待识别期间的变更。
func (t *targetControl) signal() {
	close(t.wake)
	t.wake = make(chan struct{})
}

func (c *Controller) controls(name string) (auto, manual bool, wake <-chan struct{}) {
	if c == nil {
		return true, false, nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if target := c.target(name); target != nil {
		manual = target.manual && time.Now().Before(target.manualExpire)
		if !manual {
			target.manual = false
		}
		wake = target.wake
	}
	return c.autoTakeover, manual, wake
}

func (c *Controller) report(name string, phase Phase, snap ProcSnapshot) {
	if c == nil {
		return
	}
	next := TargetStatus{Name: name, Phase: phase, MainPID: snap.MainPID, CDPPort: snap.CDPPort}
	c.mu.Lock()
	target := c.target(name)
	if target == nil || target.status == next {
		c.mu.Unlock()
		return
	}
	target.status = next
	fn := c.onChange
	c.mu.Unlock()
	if fn != nil {
		fn()
	}
}
