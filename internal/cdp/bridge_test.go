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
	"testing"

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

	// Watcher 自更新状态机：downloading -> verifying -> installing -> restarting 并触发 UpdateRestart（不恢复英文）
	var mu sync.Mutex
	w := newSessionWatcher(context.Background(), app.DefaultNormal(), "/* overlay */", "v0.5.5", make(map[string]bool), &mu)
	w.restartGrace = 0
	releaseVerify := make(chan struct{})
	enteredVerify := make(chan struct{})
	w.performUpdate = func(_ context.Context, opts selfupdate.Options) (selfupdate.Result, error) {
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

	wDeps := defaultBridgeDeps(w.cfg, w.version, w.beginExit, w.startSelfUpdate, w.getSelfUpdateStatus)
	_, startResp := handleBridgeAction(context.Background(), `{"id":"s1","action":"startUpdate"}`, "t1", wDeps)
	if !startResp.OK || startResp.UpdateState != "downloading" {
		t.Fatalf("unexpected startUpdate resp: %+v", startResp)
	}
	<-enteredVerify

	// 重复点击应幂等返回当前阶段，不启动第二次下载
	_, dupResp := handleBridgeAction(context.Background(), `{"id":"s2","action":"startUpdate"}`, "t1", wDeps)
	if !dupResp.OK || dupResp.UpdateState != "verifying" || dupResp.LatestVersion != "v0.5.6" {
		t.Fatalf("unexpected duplicate startUpdate resp: %+v", dupResp)
	}
	_, statusResp := handleBridgeAction(context.Background(), `{"id":"st1","action":"getUpdateStatus"}`, "t1", wDeps)
	if !statusResp.OK || statusResp.UpdateState != "verifying" {
		t.Fatalf("unexpected getUpdateStatus resp: %+v", statusResp)
	}

	close(releaseVerify)
	w.wg.Wait()

	restarting, restartExe := w.restartInfo()
	if !restarting || restartExe != writableExe || w.isExiting() {
		t.Fatalf("expected UpdateRestart=true exe=%q exiting=false, got restarting=%v exe=%q exiting=%v", writableExe, restarting, restartExe, w.isExiting())
	}
	_, finalStatus := handleBridgeAction(context.Background(), `{"id":"st2","action":"getUpdateStatus"}`, "t1", wDeps)
	if !finalStatus.OK || finalStatus.UpdateState != "restarting" || finalStatus.LatestVersion != "v0.5.6" {
		t.Fatalf("unexpected final status: %+v", finalStatus)
	}
}
