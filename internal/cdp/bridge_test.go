package cdp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/selfupdate"
)

func TestHandleBridgeActionRejectsArbitraryInput(t *testing.T) {
	calledReveal := false
	calledExit := false
	deps := bridgeDeps{
		version: "v0.5.3",
		cfg:     app.DefaultNormal(),
		executable: func() (string, error) {
			return "/tmp/hans", nil
		},
		revealFile: func(string) error {
			calledReveal = true
			return nil
		},
		onExit: func(string) (int, int, bool) {
			calledExit = true
			return 0, 0, true
		},
	}

	for _, payload := range []string{
		`{"id":"1","action":"exec","cmd":"rm -rf /"}`,
		`{"id":"2","action":"openUrl","url":"https://evil.example"}`,
		`{"id":"3","action":"revealPath","path":"/etc/passwd"}`,
		`not-json`,
	} {
		_, resp := handleBridgeAction(context.Background(), payload, "target-1", deps)
		if resp.OK {
			t.Fatalf("unexpected OK for payload %s", payload)
		}
	}
	if calledReveal || calledExit {
		t.Fatal("invalid actions must not trigger reveal or exit side effects")
	}
}

func TestHandleBridgeCheckUpdate(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("User-Agent") == "" {
			t.Error("expected User-Agent header")
		}
		_ = json.NewEncoder(w).Encode(map[string]string{
			"tag_name": "v0.5.4",
			"html_url": "https://github.com/yuexps/Antigravity-Hans/releases/tag/v0.5.4",
		})
	}))
	defer srv.Close()

	deps := bridgeDeps{
		version:       "v0.5.3",
		cfg:           app.DefaultNormal(),
		releaseAPIURL: srv.URL,
		httpClient:    srv.Client(),
	}

	id, resp := handleBridgeAction(context.Background(), `{"id":"u1","action":"checkUpdate"}`, "t1", deps)
	if id != "u1" || !resp.OK || !resp.HasUpdate || resp.LatestVersion != "v0.5.4" || resp.CurrentVersion != "v0.5.3" {
		t.Fatalf("unexpected checkUpdate response: %+v", resp)
	}
	if !strings.HasPrefix(resp.ReleaseURL, "https://github.com/yuexps/Antigravity-Hans/") {
		t.Fatalf("unexpected releaseUrl: %q", resp.ReleaseURL)
	}

	// 非法 html_url 必须回退到固定 Releases 页面
	badURLSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{
			"tag_name": "v0.5.3",
			"html_url": "https://evil.example/phish",
		})
	}))
	defer badURLSrv.Close()
	deps.releaseAPIURL = badURLSrv.URL
	_, resp2 := handleBridgeAction(context.Background(), `{"id":"u2","action":"checkUpdate"}`, "t1", deps)
	if !resp2.OK || resp2.HasUpdate || resp2.ReleaseURL != upstreamReleasesPage {
		t.Fatalf("expected safe releaseUrl fallback and no update, got: %+v", resp2)
	}

	// 查询失败要有明确错误提示
	errSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer errSrv.Close()
	deps.releaseAPIURL = errSrv.URL
	_, resp3 := handleBridgeAction(context.Background(), `{"id":"u3","action":"checkUpdate"}`, "t1", deps)
	if resp3.OK || resp3.Error == "" {
		t.Fatalf("expected error on 502 response, got: %+v", resp3)
	}
}

func TestHandleBridgeRevealUninstallUsesOwnExecutableOnly(t *testing.T) {
	var revealed string
	deps := bridgeDeps{
		version:    "v0.5.3",
		cfg:        app.DefaultNormal(),
		executable: func() (string, error) { return "/Applications/hans-bin", nil },
		revealFile: func(p string) error {
			revealed = p
			return nil
		},
	}

	_, resp := handleBridgeAction(context.Background(), `{"id":"r1","action":"revealUninstall","path":"/etc/passwd"}`, "t1", deps)
	if !resp.OK || revealed != "/Applications/hans-bin" {
		t.Fatalf("expected own executable to be revealed, got revealed=%q resp=%+v", revealed, resp)
	}

	deps.revealFile = func(string) error { return errors.New("finder failed") }
	_, errResp := handleBridgeAction(context.Background(), `{"id":"r2","action":"revealUninstall"}`, "t1", deps)
	if errResp.OK || errResp.Error == "" {
		t.Fatalf("expected failure response, got %+v", errResp)
	}
}

func TestWatcherBeginExitStopsFutureInjections(t *testing.T) {
	var mu sync.Mutex
	injected := make(map[string]bool)
	w := newSessionWatcher(context.Background(), app.DefaultNormal(), "/* overlay */", "v0.5.3", injected, &mu)
	w.knownTopTargets["t1"] = Target{ID: "t1", URL: "https://127.0.0.1:5000/"}
	w.knownTopTargets["t2"] = Target{ID: "t2", URL: "https://127.0.0.1:5001/"} // unreachable

	otherCount, restoredCount, started := w.beginExit("t1")
	if !started || otherCount != 1 || restoredCount != 0 {
		t.Fatalf("unexpected counts: other=%d restored=%d", otherCount, restoredCount)
	}
	_, duplicate := handleBridgeAction(context.Background(), `{"id":"exit","action":"exitInjection"}`, "t2", defaultBridgeDeps(w.cfg, w.version, w.beginExit, nil, nil))
	if duplicate.OK {
		t.Fatal("a duplicate exit must not finish the running exit operation")
	}
	if !w.isExiting() {
		t.Fatal("expected watcher to enter exiting state")
	}

	// 退出后不应再把新目标加入 pending 或继续注入
	w.injectIfMatch(Target{ID: "t3", Type: "page", URL: "https://127.0.0.1:5002/"}, "https://127.0.0.1:5002/", "事件驱动")
	w.mu.Lock()
	pending := w.injectionPending["t3"]
	w.mu.Unlock()
	if pending {
		t.Fatal("exiting watcher must not schedule new injections")
	}
}

func TestEntryPositionSurvivesMonitorRestart(t *testing.T) {
	dir := t.TempDir()
	deps := bridgeDeps{cfg: app.DefaultNormal(), configDir: dir}
	if p := deps.loadEntryPosition(); p != "" {
		t.Fatalf("unexpected initial position %q", p)
	}
	for _, tc := range []struct{ action, position string }{{"setEntryFloating", "floating"}, {"setEntryTitlebar", "titlebar"}} {
		_, res := handleBridgeAction(context.Background(), `{"id":"entry","action":"`+tc.action+`"}`, "page", deps)
		fresh := bridgeDeps{cfg: app.DefaultNormal(), configDir: dir}
		if !res.OK || fresh.loadEntryPosition() != tc.position {
			t.Fatalf("restore %s: %+v", tc.position, res)
		}
	}
	ide := bridgeDeps{cfg: app.DefaultIDE(), configDir: dir}
	if p := ide.loadEntryPosition(); p != "" {
		t.Fatalf("unexpected IDE position %q", p)
	}
}

func TestHandleBridgeSelfUpdateEligibilityAndLifecycle(t *testing.T) {
	assetName, ok := selfupdate.AssetName(runtime.GOOS, runtime.GOARCH)
	if !ok {
		t.Skipf("unsupported test platform %s/%s", runtime.GOOS, runtime.GOARCH)
	}
	includeAssets := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		payload := map[string]interface{}{
			"tag_name": "v0.5.6",
			"html_url": "https://github.com/yuexps/Antigravity-Hans/releases/tag/v0.5.6",
		}
		if includeAssets {
			payload["assets"] = []map[string]string{
				{"name": assetName, "browser_download_url": "https://github.com/yuexps/Antigravity-Hans/releases/download/v0.5.6/" + assetName},
				{"name": "SHA256SUMS", "browser_download_url": "https://github.com/yuexps/Antigravity-Hans/releases/download/v0.5.6/SHA256SUMS"},
			}
		}
		_ = json.NewEncoder(w).Encode(payload)
	}))
	defer srv.Close()

	writableExe := filepath.Join(t.TempDir(), "antigravity-hans")
	deps := bridgeDeps{
		version:       "v0.5.5",
		cfg:           app.DefaultNormal(),
		releaseAPIURL: srv.URL,
		httpClient:    srv.Client(),
		executable:    func() (string, error) { return writableExe, nil },
		onStartUpdate: func() bridgeResponse { return bridgeResponse{OK: true, UpdateState: "downloading"} },
	}
	_, resp := handleBridgeAction(context.Background(), `{"id":"c1","action":"checkUpdate"}`, "t1", deps)
	if !resp.OK || !resp.HasUpdate || !resp.CanSelfUpdate || resp.SelfUpdateReason != "" {
		t.Fatalf("expected canSelfUpdate=true on writable dir with official assets, got %+v", resp)
	}

	// 发布页尚未上传对应资产或 SHA256SUMS 时应禁用一键更新并给出原因
	includeAssets = false
	_, respNoAssets := handleBridgeAction(context.Background(), `{"id":"c1b","action":"checkUpdate"}`, "t1", deps)
	if !respNoAssets.OK || !respNoAssets.HasUpdate || respNoAssets.CanSelfUpdate || respNoAssets.SelfUpdateReason == "" {
		t.Fatalf("expected canSelfUpdate=false when release assets are missing, got %+v", respNoAssets)
	}
	includeAssets = true

	// macOS AppTranslocation 路径应禁用一键更新并返回原因
	deps.executable = func() (string, error) {
		return "/private/var/folders/x/AppTranslocation/abc/antigravity-hans", nil
	}
	_, respRO := handleBridgeAction(context.Background(), `{"id":"c2","action":"checkUpdate"}`, "t1", deps)
	if !respRO.OK || !respRO.HasUpdate || respRO.CanSelfUpdate || respRO.SelfUpdateReason == "" {
		t.Fatalf("expected canSelfUpdate=false with reason, got %+v", respRO)
	}

	// Watcher 自更新状态机：同一守护周期共享显式传入的 UpdateCoordinator，独立 watcher 彼此隔离。
	var mu1, mu2, mu3 sync.Mutex
	sharedCoord := NewUpdateCoordinator()
	w := newSessionWatcher(context.Background(), app.DefaultNormal(), "/* overlay */", "v0.5.5", make(map[string]bool), &mu1, sharedCoord)
	w.restartGrace = 2 * time.Second
	wIDE := newSessionWatcher(context.Background(), app.DefaultIDE(), "/* overlay */", "v0.5.5", make(map[string]bool), &mu2, sharedCoord)
	wIDE.restartGrace = 2 * time.Second
	wIsolated := newSessionWatcher(context.Background(), app.DefaultNormal(), "/* overlay */", "v0.5.5", make(map[string]bool), &mu3)
	if wIsolated.updater == sharedCoord {
		t.Fatal("independent watcher must have its own UpdateCoordinator lifecycle")
	}

	var performCalls atomic.Int32
	releaseVerify := make(chan struct{})
	enteredVerify := make(chan struct{})
	mockPerform := func(_ context.Context, opts selfupdate.Options) (selfupdate.Result, error) {
		performCalls.Add(1)
		opts.OnStage("downloading", "v0.5.6")
		opts.OnStage("verifying", "v0.5.6")
		close(enteredVerify)
		<-releaseVerify
		opts.OnStage("installing", "v0.5.6")
		return selfupdate.Result{
			LatestVersion:  "v0.5.6",
			ExecutablePath: writableExe,
		}, nil
	}
	w.performUpdate = mockPerform
	wIDE.performUpdate = mockPerform

	wDeps := defaultBridgeDeps(w.cfg, w.version, w.beginExit, w.startSelfUpdate, w.getSelfUpdateStatus)
	ideDeps := defaultBridgeDeps(wIDE.cfg, wIDE.version, wIDE.beginExit, wIDE.startSelfUpdate, wIDE.getSelfUpdateStatus)

	_, startResp := handleBridgeAction(context.Background(), `{"id":"s1","action":"startUpdate"}`, "t1", wDeps)
	if !startResp.OK || startResp.UpdateState != "downloading" {
		t.Fatalf("unexpected startUpdate resp: %+v", startResp)
	}
	<-enteredVerify

	// 同一进程内另一个 watcher（IDE）同时点击更新时必须复用进行中的任务，绝不并发执行二次替换
	_, crossWatcherResp := handleBridgeAction(context.Background(), `{"id":"s2","action":"startUpdate"}`, "t2", ideDeps)
	if !crossWatcherResp.OK || crossWatcherResp.UpdateState != "verifying" || crossWatcherResp.LatestVersion != "v0.5.6" {
		t.Fatalf("unexpected cross-watcher startUpdate resp: %+v", crossWatcherResp)
	}
	if performCalls.Load() != 1 {
		t.Fatalf("expected exactly 1 Perform call across watchers, got %d", performCalls.Load())
	}

	close(releaseVerify)

	// 等待状态进入 restarting 后通过 getUpdateStatus 确认交接，应立即结束等待而无需等满 2s
	deadline := time.Now().Add(time.Second)
	var finalStatus bridgeResponse
	for time.Now().Before(deadline) {
		_, finalStatus = handleBridgeAction(context.Background(), `{"id":"st2","action":"getUpdateStatus"}`, "t1", wDeps)
		if finalStatus.UpdateState == "restarting" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !finalStatus.OK || finalStatus.UpdateState != "restarting" || finalStatus.LatestVersion != "v0.5.6" {
		t.Fatalf("unexpected final status: %+v", finalStatus)
	}

	waitDone := make(chan struct{})
	go func() {
		w.wg.Wait()
		close(waitDone)
	}()
	select {
	case <-waitDone:
	case <-time.After(time.Second):
		t.Fatal("expected watcher to begin restart promptly after restarting status ack")
	}

	restarting, restartExe := w.restartInfo()
	if !restarting || restartExe != writableExe || w.isExiting() {
		t.Fatalf("expected UpdateRestart=true exe=%q exiting=false, got restarting=%v exe=%q exiting=%v", writableExe, restarting, restartExe, w.isExiting())
	}
	if !wIDE.isRestarting() {
		t.Fatal("expected sibling watcher sharing UpdateCoordinator to observe restarting state")
	}
}

func TestSharedCoordinatorBeginExitDuringAckUnblocksSiblingWatcher(t *testing.T) {
	var mu1, mu2 sync.Mutex
	sharedCoord := NewUpdateCoordinator()
	w1 := newSessionWatcher(context.Background(), app.DefaultNormal(), "/* overlay */", "v0.5.5", make(map[string]bool), &mu1, sharedCoord)
	w1.restartGrace = 2 * time.Second
	w2 := newSessionWatcher(context.Background(), app.DefaultIDE(), "/* overlay */", "v0.5.5", make(map[string]bool), &mu2, sharedCoord)
	w2.restartGrace = 50 * time.Millisecond

	var performCalls atomic.Int32
	committedExe := filepath.Join(t.TempDir(), "antigravity-hans-new")
	mockPerform := func(_ context.Context, opts selfupdate.Options) (selfupdate.Result, error) {
		performCalls.Add(1)
		opts.OnStage("installing", "v0.5.6")
		return selfupdate.Result{LatestVersion: "v0.5.6", ExecutablePath: committedExe}, nil
	}
	w1.performUpdate = mockPerform
	w2.performUpdate = mockPerform

	resp := w1.startSelfUpdate()
	if !resp.OK {
		t.Fatalf("startSelfUpdate failed: %+v", resp)
	}
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if exe, ok := sharedCoord.CommittedRestartExe(); ok && exe == committedExe {
			break
		}
		time.Sleep(5 * time.Millisecond)
	}
	if exe, ok := sharedCoord.CommittedRestartExe(); !ok || exe != committedExe {
		t.Fatalf("expected committed exe %q, got (%q, %v)", committedExe, exe, ok)
	}

	// 在等待前端 ACK 期间，用户从窗口 1 主动退出汉化注入。
	_, _, started := w1.beginExit("t1")
	if !started {
		t.Fatal("expected beginExit to start")
	}
	w1.finishExit()
	w1.wg.Wait()

	// 协调器必须离开 running=true/restarting，进入明确的错误终态。
	st := w2.getSelfUpdateStatus()
	if !st.OK || st.UpdateState != "error" || st.Error == "" {
		t.Fatalf("expected explicit terminal error state after beginExit, got %+v", st)
	}

	// 窗口 2 再次点击更新时，应直接复用已提交的新版路径完成热重启，不再重复执行 Perform。
	resp2 := w2.startSelfUpdate()
	if !resp2.OK || resp2.UpdateState != "restarting" {
		t.Fatalf("expected sibling startSelfUpdate to resume handoff directly, got %+v", resp2)
	}
	w2.wg.Wait()
	if performCalls.Load() != 1 {
		t.Fatalf("expected Perform not to re-run once replacement is committed, got %d calls", performCalls.Load())
	}
	restarting, exe := w2.restartInfo()
	if !restarting || exe != committedExe {
		t.Fatalf("expected sibling watcher to trigger restart with %q, got (%v, %q)", committedExe, restarting, exe)
	}
	if consumed, ok := sharedCoord.ConsumeRestartExe(); !ok || consumed != committedExe {
		t.Fatalf("expected coordinator to yield committed restart exe once, got (%q, %v)", consumed, ok)
	}
	if _, ok := sharedCoord.ConsumeRestartExe(); ok {
		t.Fatal("expected ConsumeRestartExe to be single-use")
	}
}

// handoffCheckContext 在交接线程最后一次检查父上下文时插入退出，固定两个竞争操作的次序。
type handoffCheckContext struct {
	context.Context
	beforeCheck func()
}

func (ctx handoffCheckContext) Err() error {
	ctx.beforeCheck()
	return ctx.Context.Err()
}

func TestBeginExitWinsAtRestartHandoff(t *testing.T) {
	exe := filepath.Join(t.TempDir(), "antigravity-hans-new")
	coord := &UpdateCoordinator{committedExe: exe}
	w := newSessionWatcher(t.Context(), app.DefaultNormal(), "", "", make(map[string]bool), new(sync.Mutex), coord)
	defer w.cancel()
	w.restartGrace = 0
	w.parentCtx = handoffCheckContext{w.parentCtx, func() {
		if _, _, started := w.beginExit("caller"); !started {
			t.Error("expected exit to win immediately before beginRestart")
		}
	}}
	if resp := w.startSelfUpdate(); !resp.OK {
		t.Fatalf("startSelfUpdate failed: %+v", resp)
	}
	w.wg.Wait()
	if coord.running || coord.stage != "error" || coord.restarting || coord.committedExe != exe ||
		coord.restartingAck != nil || coord.restartingAcked {
		t.Fatalf("handoff after exit: running=%v stage=%q restarting=%v exe=%q ack=%v acked=%v",
			coord.running, coord.stage, coord.restarting, coord.committedExe, coord.restartingAck, coord.restartingAcked)
	}
}

func TestRestoreMutatedTargetDuringRestartDistinguishesTrustedVsUntrusted(t *testing.T) {
	// 1. 共享协调器已标记热重启时，兄弟 watcher 的当前代次可信目标不进入恢复（不写入 pendingRestores）。
	sharedCoord := NewUpdateCoordinator()
	sharedCoord.MarkRestarting("/tmp/antigravity-hans-new")
	var mu sync.Mutex
	w := newSessionWatcher(context.Background(), app.DefaultNormal(), "/* overlay */", "v0.5.5", make(map[string]bool), &mu, sharedCoord)
	w.cancel()

	target := Target{ID: "t-trusted", URL: "https://127.0.0.1:64728/"}
	w.mu.Lock()
	w.targetSeq[target.ID] = 1
	w.dirtyTargets[target.ID] = target
	w.mu.Unlock()

	w.restoreMutatedTarget(target, 1, false)
	w.mu.Lock()
	_, dirty := w.dirtyTargets[target.ID]
	_, pending := w.pendingRestores[target.ID]
	w.mu.Unlock()
	if dirty || pending {
		t.Fatalf("trusted target interrupted by sibling restart should clear dirty without scheduling restore, dirty=%v pending=%v", dirty, pending)
	}

	// 2. 即便正在热重启，信任复核失败的目标仍必须登记待恢复并触发清理，绝不能留给新进程忽略。
	untrusted := Target{ID: "t-untrusted", URL: "http://127.0.0.1:8000/"}
	w.mu.Lock()
	w.targetSeq[untrusted.ID] = 2
	w.dirtyTargets[untrusted.ID] = untrusted
	w.mu.Unlock()

	w.restoreMutatedTarget(untrusted, 2, true)
	w.mu.Lock()
	_, untrustedPending := w.pendingRestores[untrusted.ID]
	w.mu.Unlock()
	if !untrustedPending {
		t.Fatal("untrusted target must still be scheduled for restore even during hot-restart")
	}
}
