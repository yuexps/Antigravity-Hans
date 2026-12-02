package daemon

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/cdp"
	"antigravity-hans/internal/process"
)

type fakeOps struct {
	t               *testing.T
	cancel          context.CancelFunc
	snaps           []ProcSnapshot
	now             time.Time
	calls           []string
	lockDenied      bool
	quitFails       bool
	watchExit       bool
	watchRestartExe string
	watch           func(context.Context)
	sleep           func(context.Context) bool
}

func (f *fakeOps) AcquireLock(app.Config) (func(), bool) {
	f.calls = append(f.calls, "lock")
	return func() { f.calls = append(f.calls, "unlock") }, !f.lockDenied
}
func (f *fakeOps) Inspect(app.Config) ProcSnapshot {
	if len(f.snaps) == 0 {
		f.cancel()
		return ProcSnapshot{}
	}
	snap := f.snaps[0]
	f.snaps = f.snaps[1:]
	return snap
}
func (f *fakeOps) Watch(ctx context.Context, cfg app.Config, source, version string) cdp.WatchResult {
	f.calls = append(f.calls, fmt.Sprintf("watch %d", cfg.Port))
	if source != "overlay" || version != "v-test" {
		f.t.Errorf("监视参数错误: %q %q", source, version)
	}
	if f.watch != nil {
		f.watch(ctx)
	}
	return cdp.WatchResult{
		UserExited:    f.watchExit,
		UpdateRestart: f.watchRestartExe != "",
		RestartExe:    f.watchRestartExe,
	}
}
func (f *fakeOps) GracefulQuit(app.Config) bool {
	f.calls = append(f.calls, "quit")
	return !f.quitFails
}
func (f *fakeOps) SelectFreePort(preferred int) (int, bool) {
	f.calls = append(f.calls, "port")
	return preferred + 2, true
}
func (f *fakeOps) LaunchWithDebug(exe string, port int, _ process.LaunchProxy, args []string) error {
	f.calls = append(f.calls, fmt.Sprintf("launch %s %d %q", filepath.Base(exe), port, args))
	return nil
}
func (f *fakeOps) WaitForPort(port, timeoutMs int) bool {
	f.calls = append(f.calls, fmt.Sprintf("wait %d %d", port, timeoutMs))
	return true
}
func (f *fakeOps) FocusApp(app.Config) { f.calls = append(f.calls, "focus") }
func (f *fakeOps) Now() time.Time      { return f.now }
func (f *fakeOps) Sleep(ctx context.Context, d time.Duration) bool {
	f.calls = append(f.calls, "sleep "+d.String())
	f.now = f.now.Add(d)
	if f.sleep != nil {
		return f.sleep(ctx)
	}
	return ctx.Err() == nil
}

func TestSupervisorTransitions(t *testing.T) {
	now := time.Unix(10000, 0)
	cfg := app.Config{Name: "守护测试", Exe: "test-app", Port: 58000}
	exe := filepath.Join(t.TempDir(), cfg.Exe)
	if err := os.WriteFile(exe, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	first := ProcSnapshot{
		Running: true, MainPID: 42, MainExe: exe, StartedAt: now,
		Cmdline:       []string{exe, "-psn_0_1", "--remote-debugging-port", "58321", "/my project"},
		BundleModTime: now.Add(-time.Hour),
	}
	older := first
	older.StartedAt = now.Add(-time.Minute)
	ready := first
	ready.CDPPort = 58002
	newVersion := older
	newVersion.MainPID = 43
	newVersion.BundleModTime = now
	updating := older
	updating.UpdaterRunning = true
	second := first
	second.MainPID = 43
	third := first
	third.MainPID = 44
	reused := ready
	reused.StartedAt = now.Add(time.Second)
	takeover := []string{"quit", "sleep 500ms", "port", `launch test-app 58002 ["/my project"]`, "wait 58002 20000", "focus"}

	for _, tc := range []struct {
		name       string
		snaps      []ProcSnapshot
		opts       Options
		quitFails  bool
		watchExit  bool
		lockDenied bool
		proxyFails bool
		want       []string
	}{
		{
			name: "冷启动带原路径重拉", snaps: []ProcSnapshot{first, first, ready},
			want: append(slices.Concat([]string{"sleep 800ms"}, takeover), "watch 58002", "sleep 500ms"),
		},
		{
			name: "长时间运行不接管", snaps: []ProcSnapshot{older, older},
			want: []string{"sleep 1.5s", "sleep 1.5s"},
		},
		{
			name: "直接附着无需聚焦", snaps: []ProcSnapshot{ready},
			want: []string{"watch 58002", "sleep 500ms"},
		},
		{
			name:  "等更新器结束再接管新版",
			snaps: []ProcSnapshot{ready, {UpdaterRunning: true}, updating, newVersion, newVersion},
			want:  slices.Concat([]string{"watch 58002", "sleep 500ms", "sleep 500ms", "sleep 500ms", "sleep 1.5s"}, takeover),
		},
		{
			name: "更新持续时反复续期恢复窗口", opts: Options{RecoverWindow: 600 * time.Millisecond},
			snaps: []ProcSnapshot{ready, {UpdaterRunning: true}, updating, {UpdaterRunning: true}, older, older},
			want:  slices.Concat([]string{"watch 58002", "sleep 500ms", "sleep 500ms", "sleep 500ms", "sleep 500ms", "sleep 1.5s"}, takeover),
		},
		{
			name:  "恢复窗口过期后仍按安装修改时间识别新版",
			opts:  Options{RecoverWindow: time.Second, RecoverPollInterval: time.Second},
			snaps: []ProcSnapshot{ready, {}, newVersion, newVersion},
			want:  slices.Concat([]string{"watch 58002", "sleep 1s", "sleep 1.5s", "sleep 1.5s"}, takeover),
		},
		{
			name: "完全退出后守护待命", opts: Options{RecoverWindow: time.Second},
			snaps: []ProcSnapshot{ready, {}, {}, {}},
			want:  []string{"watch 58002", "sleep 500ms", "sleep 500ms", "sleep 1.5s", "sleep 1.5s"},
		},
		{
			name: "标题栏退出后跳过同一实例并识别复用的 PID", watchExit: true,
			snaps: []ProcSnapshot{ready, ready, first, reused},
			want:  []string{"watch 58002", "sleep 1.5s", "sleep 1.5s", "sleep 1.5s", "watch 58002", "sleep 1.5s"},
		},
		{
			name: "连续退出失败触发熔断", quitFails: true,
			snaps: []ProcSnapshot{first, first, second, second, third, third},
			want:  []string{"sleep 800ms", "quit", "sleep 800ms", "quit", "sleep 1.5s", "sleep 1.5s"},
		},
		{
			name: "熔断冷却结束后恢复尝试", quitFails: true,
			opts:  Options{CircuitCooldown: time.Second, TakeoverMaxUptime: time.Minute},
			snaps: []ProcSnapshot{first, first, second, second, third, third, third},
			want:  []string{"sleep 800ms", "quit", "sleep 800ms", "quit", "sleep 1.5s", "sleep 800ms", "quit"},
		},
		{
			name: "仅连接时等待下一实例", opts: Options{AttachOnly: true},
			snaps: []ProcSnapshot{first, first, reused},
			want:  []string{"sleep 1.5s", "sleep 1.5s", "watch 58002", "sleep 500ms"},
		},
		{
			name:  "稳定缓冲中实例换代后重新核验",
			snaps: []ProcSnapshot{first, second, ready}, want: []string{"sleep 800ms", "watch 58002", "sleep 500ms"},
		},
		{
			name:  "稳定缓冲中调试端口出现则直接附着",
			snaps: []ProcSnapshot{first, ready, ready}, want: []string{"sleep 800ms", "watch 58002", "sleep 500ms"},
		},
		{
			name: "代理检测失败时保留原应用", proxyFails: true, opts: Options{WithProxy: true},
			snaps: []ProcSnapshot{first, first, first},
			want:  []string{"sleep 800ms", "proxy", "sleep 1.5s"},
		},
		{name: "已有监视器占锁", lockDenied: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			var want []string
			if tc.lockDenied {
				want = []string{"lock"}
			} else {
				want = slices.Concat([]string{"lock"}, tc.want, []string{"unlock"})
			}
			ops := &fakeOps{t: t, cancel: cancel, snaps: tc.snaps, now: now, lockDenied: tc.lockDenied, quitFails: tc.quitFails, watchExit: tc.watchExit}
			s := Supervisor{Ops: ops, DetectProxy: func() (process.LaunchProxy, error) {
				ops.calls = append(ops.calls, "proxy")
				if !tc.proxyFails {
					t.Error("未请求代理检测")
				}
				return process.LaunchProxy{}, errors.New("测试代理无法连接")
			}}
			tc.opts.Version = "v-test"
			s.RunTarget(ctx, cfg, "overlay", tc.opts)
			if !slices.Equal(ops.calls, want) {
				t.Fatalf("调用顺序不符\n得到 %v\n期望 %v", ops.calls, want)
			}
		})
	}
}

func TestSupervisorCancellationReleasesLock(t *testing.T) {
	for _, watching := range []bool{false, true} {
		t.Run(fmt.Sprintf("watching=%t", watching), func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			entered := make(chan struct{})
			done := make(chan struct{})
			block := func(ctx context.Context) {
				close(entered)
				<-ctx.Done()
			}
			ops := &fakeOps{t: t, cancel: cancel, snaps: []ProcSnapshot{{}}}
			if watching {
				ops.snaps[0] = ProcSnapshot{Running: true, MainPID: 1, CDPPort: 1234}
				ops.watch = block
			} else {
				ops.sleep = func(ctx context.Context) bool { block(ctx); return false }
			}
			go func() {
				defer close(done)
				Supervisor{Ops: ops}.RunTarget(ctx, app.DefaultNormal(), "overlay", Options{Version: "v-test"})
			}()
			select {
			case <-entered:
			case <-time.After(time.Second):
				t.Fatal("守护未进入等待")
			}
			cancel()
			select {
			case <-done:
				if ops.calls[len(ops.calls)-1] != "unlock" {
					t.Fatal("取消后未释放锁")
				}
			case <-time.After(250 * time.Millisecond):
				t.Fatal("取消后未及时退出")
			}
		})
	}
}

func TestControllerPauseAndResumeWakeTarget(t *testing.T) {
	cfg, first := controllerTestTarget(t)
	ctrl := NewController([]app.Config{cfg, {Name: "Antigravity IDE"}}, "v-test")
	initial := ctrl.Snapshot()
	if initial.Version != "v-test" || !initial.AutoTakeover || len(initial.Targets) != 2 ||
		initial.Targets[0] != (TargetStatus{Name: cfg.Name, Phase: PhaseIdle}) ||
		initial.Targets[1] != (TargetStatus{Name: "Antigravity IDE", Phase: PhaseIdle}) {
		t.Fatalf("初始状态错误: %+v", initial)
	}
	initial.Targets[0].Name = "修改副本"
	if got := ctrl.ToggleAutoTakeover(); got {
		t.Fatal("切换后应暂停")
	}
	paused := make(chan TargetStatus, 1)
	ctrl.SetOnChange(func() {
		status := ctrl.Snapshot().Targets[0]
		if status.Phase == PhasePaused {
			select {
			case paused <- status:
			default:
			}
		}
	})
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	ops := &fakeOps{t: t, cancel: cancel, snaps: []ProcSnapshot{first, first, first}, now: first.StartedAt}
	done := make(chan struct{})
	go func() {
		defer close(done)
		Supervisor{Ops: ops, Controller: ctrl}.RunTarget(ctx, cfg, "overlay", Options{
			Version: "v-test", PollInterval: time.Hour, ColdSettleDelay: time.Millisecond,
		})
	}()
	select {
	case got := <-paused:
		if got != (TargetStatus{Name: cfg.Name, Phase: PhasePaused, MainPID: first.MainPID}) {
			t.Fatalf("暂停状态错误: %+v", got)
		}
	case <-ctx.Done():
		t.Fatal("未上报暂停状态")
	}
	ctrl.SetAutoTakeover(true)
	<-done
	want := []string{"lock", "quit", "sleep 500ms", "port", "launch test-app 58002 []", "wait 58002 20000", "focus", "unlock"}
	if !slices.Equal(ops.calls, want) {
		t.Fatalf("应在恢复后立即接管并释放锁，得到 %v", ops.calls)
	}
}

func TestControllerPauseKeepsWatch(t *testing.T) {
	cfg, ready := controllerTestTarget(t)
	ready.CDPPort = 58002
	ctrl := NewController([]app.Config{cfg}, "v-test")
	ctrl.SetAutoTakeover(false)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	entered, done := make(chan struct{}), make(chan struct{})
	ops := &fakeOps{t: t, cancel: cancel, snaps: []ProcSnapshot{ready}, now: ready.StartedAt, watch: func(ctx context.Context) {
		close(entered)
		<-ctx.Done()
	}}
	go func() {
		defer close(done)
		Supervisor{Ops: ops, Controller: ctrl}.RunTarget(ctx, cfg, "overlay", Options{Version: "v-test"})
	}()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("暂停时应附着已有 CDP 会话")
	}
	ctrl.SetAutoTakeover(true)
	ctrl.ToggleAutoTakeover()
	got := ctrl.Snapshot()
	if got.AutoTakeover || got.Targets[0] != (TargetStatus{Name: cfg.Name, Phase: PhaseWatching, MainPID: ready.MainPID, CDPPort: ready.CDPPort}) {
		t.Fatalf("监视状态错误: %+v", got)
	}
	cancel()
	<-done
	if want := []string{"lock", "watch 58002", "unlock"}; !slices.Equal(ops.calls, want) {
		t.Fatalf("暂停应保留当前会话，得到 %v", ops.calls)
	}
}

func TestControllerPauseDuringProxyDetection(t *testing.T) {
	cfg, first := controllerTestTarget(t)
	ctrl := NewController([]app.Config{cfg}, "v-test")
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	ctrl.SetOnChange(func() {
		if ctrl.Snapshot().Targets[0].Phase == PhasePaused {
			cancel()
		}
	})
	ops := &fakeOps{t: t, cancel: cancel, snaps: []ProcSnapshot{first, first, first}, now: first.StartedAt}
	s := Supervisor{Ops: ops, Controller: ctrl, DetectProxy: func() (process.LaunchProxy, error) {
		ctrl.SetAutoTakeover(false)
		return process.LaunchProxy{}, nil
	}}
	s.RunTarget(ctx, cfg, "overlay", Options{WithProxy: true, ColdSettleDelay: time.Millisecond})
	if got := ctrl.Snapshot().Targets[0].Phase; got != PhasePaused || !slices.Equal(ops.calls, []string{"lock", "unlock"}) {
		t.Fatalf("检测代理时暂停应保留原进程，得到状态 %s、调用 %v", got, ops.calls)
	}
}

func TestControllerManualTakeover(t *testing.T) {
	cfg, first := controllerTestTarget(t)
	older := first
	older.StartedAt = first.StartedAt.Add(-time.Hour)
	ready := older
	ready.CDPPort = 58002
	updating := older
	updating.UpdaterRunning = true
	for _, tc := range []struct {
		name         string
		snaps        []ProcSnapshot
		phase        Phase
		opts         Options
		quitCount    int
		pageExit     bool
		paused       bool
		pretrigger   bool
		manualBypass bool
	}{
		{name: "越过运行时长", snaps: []ProcSnapshot{older, older, older}, phase: PhaseSkippedLongRunning, quitCount: 1, manualBypass: true},
		{name: "越过页面退出标记", snaps: []ProcSnapshot{ready, older, older, older}, phase: PhaseSkippedUserExited, quitCount: 1, pageExit: true, manualBypass: true},
		{name: "暂停仍可手动接管", snaps: []ProcSnapshot{first, first, first}, phase: PhasePaused, quitCount: 1, paused: true, manualBypass: true},
		{name: "越过已尝试标记和熔断", snaps: []ProcSnapshot{first, first, first, first}, phase: PhaseCircuitOpen, quitCount: 2,
			opts: Options{CircuitFailureLimit: 1, ColdSettleDelay: time.Millisecond}, manualBypass: true},
		{name: "更新器运行时拒绝", snaps: []ProcSnapshot{updating}, phase: PhaseUpdating, pretrigger: true},
		{name: "更新器结束后消费保留请求", snaps: []ProcSnapshot{updating, updating, first, first, first}, phase: PhaseTakeover, quitCount: 1, pretrigger: true},
		{name: "变化的实例拒绝", snaps: []ProcSnapshot{first, older}, phase: PhaseIdle, pretrigger: true},
		{name: "已有 CDP 优先监视", snaps: []ProcSnapshot{ready}, phase: PhaseWatching, pretrigger: true},
		{name: "仅连接模式拒绝", snaps: []ProcSnapshot{older}, phase: PhaseSkippedAttachOnly, pretrigger: true, opts: Options{AttachOnly: true}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctrl := NewController([]app.Config{cfg}, "v-test")
			if tc.paused {
				ctrl.SetAutoTakeover(false)
			}
			if tc.pretrigger {
				ctrl.TriggerTakeover(cfg.Name)
			}
			triggered := false
			phases := []TargetStatus{ctrl.Snapshot().Targets[0]}
			ctrl.SetOnChange(func() {
				status := ctrl.Snapshot().Targets[0]
				phases = append(phases, status)
				if tc.manualBypass && !triggered && status.Phase == tc.phase && status.CDPPort == 0 {
					triggered = true
					ctrl.TriggerTakeover(cfg.Name)
				}
			})
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			opts := tc.opts
			opts.Version = "v-test"
			opts.PollInterval = time.Millisecond
			opts.RecoverPollInterval = time.Millisecond
			if tc.manualBypass && !tc.pageExit {
				opts.PollInterval = time.Hour
			}
			if opts.ColdSettleDelay == 0 {
				opts.ColdSettleDelay = time.Hour
			}
			ops := &fakeOps{t: t, cancel: cancel, snaps: tc.snaps, now: first.StartedAt, watchExit: tc.pageExit, quitFails: tc.quitCount == 2}
			Supervisor{Ops: ops, Controller: ctrl}.RunTarget(ctx, cfg, "overlay", opts)
			if triggered != tc.manualBypass || !slices.ContainsFunc(phases, func(status TargetStatus) bool { return status.Phase == tc.phase }) ||
				(tc.quitCount > 0 && !slices.ContainsFunc(phases, func(status TargetStatus) bool {
					return status.Phase == PhaseTakeover && status.MainPID == first.MainPID
				})) {
				t.Fatalf("状态变更不符: %v，手动请求 %t", phases, triggered)
			}
			quits := 0
			for _, call := range ops.calls {
				if call == "quit" {
					quits++
				}
			}
			if quits != tc.quitCount {
				t.Fatalf("接管次数错误，得到 %d，期望 %d，调用 %v", quits, tc.quitCount, ops.calls)
			}
		})
	}
}

// 手动接管请求在未被消费前应持续有效，清除后不再生效
func TestControllerManualRequestLifecycle(t *testing.T) {
	cfg, _ := controllerTestTarget(t)
	ctrl := NewController([]app.Config{cfg}, "v-test")
	ctrl.TriggerTakeover(cfg.Name)
	for i := 0; i < 2; i++ {
		if _, manual, _ := ctrl.controls(cfg.Name); !manual {
			t.Fatalf("第 %d 次读取丢失手动请求", i+1)
		}
	}
	ctrl.dropManual(cfg.Name)
	if _, manual, _ := ctrl.controls(cfg.Name); manual {
		t.Fatal("清除后手动请求仍然生效")
	}
}

// 记录映射超过上限时只保留当前实例，避免长期运行无限增长
func TestPrunePIDRecordsBoundsMaps(t *testing.T) {
	skipped := map[int32]skippedInstance{}
	attempted := map[int32]time.Time{}
	started := time.Unix(10000, 0)
	for pid := int32(1); pid <= pidRecordLimit+8; pid++ {
		skipped[pid] = skippedInstance{started, PhaseSkippedLongRunning}
		attempted[pid] = started
	}
	prunePIDRecords(skipped, attempted, 7)
	if len(skipped) != 1 || len(attempted) != 1 || skipped[7].phase != PhaseSkippedLongRunning {
		t.Fatalf("修剪结果不符: skipped=%d attempted=%d", len(skipped), len(attempted))
	}
	small := map[int32]skippedInstance{3: {started, PhasePaused}}
	prunePIDRecords(small, map[int32]time.Time{3: started}, 7)
	if len(small) != 1 {
		t.Fatal("未超上限时不应清理记录")
	}
}

func controllerTestTarget(t *testing.T) (app.Config, ProcSnapshot) {
	t.Helper()
	cfg := app.Config{Name: "Antigravity", Exe: "test-app", Port: 58000}
	exe := filepath.Join(t.TempDir(), cfg.Exe)
	if err := os.WriteFile(exe, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	return cfg, ProcSnapshot{Running: true, MainPID: 42, MainExe: exe, StartedAt: time.Unix(10000, 0)}
}

func TestSupervisorExitsImmediatelyOnUpdateRestart(t *testing.T) {
	cfg, ready := controllerTestTarget(t)
	ready.CDPPort = 58002
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	ops := &fakeOps{
		t:               t,
		cancel:          cancel,
		snaps:           []ProcSnapshot{ready},
		now:             ready.StartedAt,
		watchRestartExe: "/opt/hans/antigravity-hans",
	}
	var gotExe string
	Supervisor{Ops: ops}.RunTarget(ctx, cfg, "overlay", Options{
		Version: "v-test",
		OnUpdateRestart: func(exePath string) {
			gotExe = exePath
		},
	})
	if gotExe != "/opt/hans/antigravity-hans" {
		t.Fatalf("expected restart callback with new exe, got %q", gotExe)
	}
	want := []string{"lock", "watch 58002", "unlock"}
	if !slices.Equal(ops.calls, want) {
		t.Fatalf("自更新热重启应立即释放锁退出，得到 %v", ops.calls)
	}
}
