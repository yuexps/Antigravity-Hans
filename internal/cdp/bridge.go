package cdp

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/process"
	"antigravity-hans/internal/safeio"
)

const (
	bridgeBindingName    = "__antigravityHansBridge"
	upstreamReleasesPage = "https://github.com/yuexps/Antigravity-Hans/releases"
	upstreamLatestAPI    = "https://api.github.com/repos/yuexps/Antigravity-Hans/releases/latest"
	maxReleaseAPISize    = 256 << 10
)

type bridgeRequest struct {
	ID     string `json:"id"`
	Action string `json:"action"`
}

type bridgeResponse struct {
	OK                 bool   `json:"ok"`
	Action             string `json:"-"`
	Mode               string `json:"mode,omitempty"`
	Version            string `json:"version,omitempty"`
	AppName            string `json:"appName,omitempty"`
	IsIDE              bool   `json:"isIDE,omitempty"`
	EntryPosition      string `json:"entryPosition,omitempty"`
	CurrentVersion     string `json:"currentVersion,omitempty"`
	LatestVersion      string `json:"latestVersion,omitempty"`
	ReleaseURL         string `json:"releaseUrl,omitempty"`
	HasUpdate          bool   `json:"hasUpdate,omitempty"`
	OtherWindowsCount  int    `json:"otherWindowsCount,omitempty"`
	RestoredOtherCount *int   `json:"restoredOtherCount,omitempty"`
	RevealedPath       string `json:"revealedPath,omitempty"`
	Error              string `json:"error,omitempty"`
}

type bridgeDeps struct {
	configDir     string
	version       string
	cfg           app.Config
	releaseAPIURL string
	httpClient    *http.Client
	executable    func() (string, error)
	revealFile    func(string) error
	onExit        func(callerTargetID string) (otherCount, restoredCount int, started bool)
}

func defaultBridgeDeps(cfg app.Config, version string, onExit func(string) (int, int, bool)) bridgeDeps {
	if strings.TrimSpace(version) == "" {
		version = "dev"
	}
	configDir, _ := os.UserConfigDir()
	return bridgeDeps{
		configDir:     configDir,
		version:       version,
		cfg:           cfg,
		releaseAPIURL: upstreamLatestAPI,
		httpClient:    &http.Client{Timeout: 8 * time.Second},
		executable:    os.Executable,
		revealFile:    process.RevealInFileManager,
		onExit:        onExit,
	}
}

// The desktop app binds a different loopback port on each launch, so its
// localStorage alone cannot remember a manually selected entry position.
func (d bridgeDeps) entryPositionFile() string {
	name := "entry-position"
	if d.cfg.IsIDE() {
		name = "ide-entry-position"
	}
	return filepath.Join("antigravity-hans", name)
}

func (d bridgeDeps) loadEntryPosition() string {
	if d.configDir == "" {
		return ""
	}
	root, err := os.OpenRoot(d.configDir)
	if err != nil {
		return ""
	}
	defer root.Close()
	data, _, err := safeio.ReadRootRegularFile(root, d.entryPositionFile(), 16)
	if err == nil {
		switch string(data) {
		case "titlebar", "floating":
			return string(data)
		}
	}
	return ""
}

func (d bridgeDeps) saveEntryPosition(position string) bridgeResponse {
	if d.configDir == "" {
		return bridgeResponse{Error: "无法保存入口位置"}
	}
	root, err := safeio.OpenOrCreateDirectory(d.configDir)
	if err == nil {
		defer root.Close()
		err = safeio.WriteRootFileAtomic(root, d.entryPositionFile(), []byte(position), 0600)
	}
	if err != nil {
		return bridgeResponse{Error: "无法保存入口位置"}
	}
	return bridgeResponse{OK: true}
}

// handleBridgeAction 仅接受预定义白名单动作，绝不接受网页端传入的任意命令、路径或 URL。
func handleBridgeAction(ctx context.Context, rawPayload string, callerTargetID string, deps bridgeDeps) (id string, resp bridgeResponse) {
	var req bridgeRequest
	// 把已解码的动作带回调用方，避免用原始报文做字符串匹配。
	defer func() { resp.Action = req.Action }()
	if err := json.Unmarshal([]byte(rawPayload), &req); err != nil || req.ID == "" {
		return "", bridgeResponse{OK: false, Error: "无效的桥接请求"}
	}

	switch req.Action {
	case "getStatus":
		return req.ID, bridgeResponse{
			OK:            true,
			Mode:          "dynamic",
			Version:       deps.version,
			AppName:       deps.cfg.Name,
			IsIDE:         deps.cfg.IsIDE(),
			EntryPosition: deps.loadEntryPosition(),
		}
	case "setEntryFloating":
		return req.ID, deps.saveEntryPosition("floating")
	case "setEntryTitlebar":
		return req.ID, deps.saveEntryPosition("titlebar")
	case "checkUpdate":
		return req.ID, queryUpstreamRelease(ctx, deps)
	case "exitInjection":
		if deps.onExit == nil {
			return req.ID, bridgeResponse{Error: "当前没有可退出的汉化监视"}
		}
		otherCount, restoredCount, started := deps.onExit(callerTargetID)
		if !started {
			return req.ID, bridgeResponse{Error: "正在退出汉化注入"}
		}
		return req.ID, bridgeResponse{
			OK:                 true,
			OtherWindowsCount:  otherCount,
			RestoredOtherCount: &restoredCount,
		}
	case "revealUninstall":
		exePath, err := deps.executable()
		if err != nil || exePath == "" {
			return req.ID, bridgeResponse{OK: false, Error: "无法确定当前 Hans 程序路径"}
		}
		if resolved, err := filepath.EvalSymlinks(exePath); err == nil {
			exePath = resolved
		}
		if err := deps.revealFile(exePath); err != nil {
			return req.ID, bridgeResponse{OK: false, Error: fmt.Sprintf("无法在文件管理器中定位程序: %v", err)}
		}
		return req.ID, bridgeResponse{
			OK:           true,
			RevealedPath: exePath,
		}
	default:
		return req.ID, bridgeResponse{OK: false, Error: "不支持的操作"}
	}
}

func queryUpstreamRelease(ctx context.Context, deps bridgeDeps) bridgeResponse {
	apiURL := deps.releaseAPIURL
	if apiURL == "" {
		apiURL = upstreamLatestAPI
	}
	client := deps.httpClient
	if client == nil {
		client = &http.Client{Timeout: 8 * time.Second}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, apiURL, nil)
	if err != nil {
		return bridgeResponse{OK: false, CurrentVersion: deps.version, ReleaseURL: upstreamReleasesPage, Error: fmt.Sprintf("构造更新请求失败: %v", err)}
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "Antigravity-Hans/"+deps.version)

	resp, err := client.Do(req)
	if err != nil {
		return bridgeResponse{OK: false, CurrentVersion: deps.version, ReleaseURL: upstreamReleasesPage, Error: fmt.Sprintf("查询上游版本失败: %v", err)}
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return bridgeResponse{OK: false, CurrentVersion: deps.version, ReleaseURL: upstreamReleasesPage, Error: fmt.Sprintf("GitHub API 返回状态码 %d", resp.StatusCode)}
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxReleaseAPISize+1))
	if err != nil {
		return bridgeResponse{OK: false, CurrentVersion: deps.version, ReleaseURL: upstreamReleasesPage, Error: fmt.Sprintf("读取更新响应失败: %v", err)}
	}
	if len(body) > maxReleaseAPISize {
		return bridgeResponse{OK: false, CurrentVersion: deps.version, ReleaseURL: upstreamReleasesPage, Error: "更新响应体积超出限制"}
	}

	var release struct {
		TagName string `json:"tag_name"`
		HTMLURL string `json:"html_url"`
	}
	if err := json.Unmarshal(body, &release); err != nil || strings.TrimSpace(release.TagName) == "" {
		return bridgeResponse{OK: false, CurrentVersion: deps.version, ReleaseURL: upstreamReleasesPage, Error: "解析上游发布信息失败"}
	}

	releaseURL := strings.TrimSpace(release.HTMLURL)
	if !strings.HasPrefix(releaseURL, "https://github.com/yuexps/Antigravity-Hans/") {
		releaseURL = upstreamReleasesPage
	}

	latest := strings.TrimSpace(release.TagName)
	return bridgeResponse{
		OK:             true,
		CurrentVersion: deps.version,
		LatestVersion:  latest,
		ReleaseURL:     releaseURL,
		HasUpdate:      compareSemver(deps.version, latest) < 0,
	}
}

// compareSemver 比较语义化版本号（如 v0.5.3 vs v0.5.4）；非标准版本（如 dev）视为低于正式版，预发布版低于同号正式版。
func compareSemver(current, latest string) int {
	cParts, cPre, cOK := parseSemver(current)
	lParts, lPre, lOK := parseSemver(latest)
	if !cOK && !lOK {
		return 0
	}
	if !cOK {
		return -1
	}
	if !lOK {
		return 1
	}
	for i := 0; i < 3; i++ {
		if cParts[i] < lParts[i] {
			return -1
		}
		if cParts[i] > lParts[i] {
			return 1
		}
	}
	if cPre && !lPre {
		return -1
	}
	if !cPre && lPre {
		return 1
	}
	return 0
}

func parseSemver(raw string) ([3]int, bool, bool) {
	var parts [3]int
	s := strings.TrimSpace(strings.TrimPrefix(strings.ToLower(raw), "v"))
	prerelease := false
	if idx := strings.IndexAny(s, "-+"); idx >= 0 {
		if s[idx] == '-' {
			prerelease = true
		}
		s = s[:idx]
	}
	if s == "" {
		return parts, false, false
	}
	segs := strings.Split(s, ".")
	if len(segs) < 2 || len(segs) > 3 {
		return parts, false, false
	}
	for i := 0; i < len(segs); i++ {
		n, err := strconv.Atoi(segs[i])
		if err != nil || n < 0 {
			return parts, false, false
		}
		parts[i] = n
	}
	return parts, prerelease, true
}

// bridgeConn 管理单个页面目标的 CDP 长连接，支持并发命令与 Runtime.bindingCalled 事件分发。
type bridgeConn struct {
	conn    *websocket.Conn
	writeMu sync.Mutex
	waitMu  sync.Mutex
	waiters map[int64]chan map[string]interface{}
	closed  chan struct{}
}

func newBridgeConn(conn *websocket.Conn) *bridgeConn {
	return &bridgeConn{
		conn:    conn,
		waiters: make(map[int64]chan map[string]interface{}),
		closed:  make(chan struct{}),
	}
}

func (b *bridgeConn) call(ctx context.Context, method string, params map[string]interface{}) (map[string]interface{}, error) {
	id := cdpIDCounter.Add(1)
	ch := make(chan map[string]interface{}, 1)
	b.waitMu.Lock()
	b.waiters[id] = ch
	b.waitMu.Unlock()
	defer func() {
		b.waitMu.Lock()
		delete(b.waiters, id)
		b.waitMu.Unlock()
	}()

	payload, err := json.Marshal(map[string]interface{}{
		"id":     id,
		"method": method,
		"params": params,
	})
	if err != nil {
		return nil, err
	}

	b.writeMu.Lock()
	_ = b.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	err = b.conn.WriteMessage(websocket.TextMessage, payload)
	b.writeMu.Unlock()
	if err != nil {
		return nil, err
	}

	timer := time.NewTimer(5 * time.Second)
	defer timer.Stop()
	select {
	case resp := <-ch:
		if err := cdpResponseError(resp, method); err != nil {
			return nil, err
		}
		return resp, nil
	case <-b.closed:
		return nil, fmt.Errorf("等待 %s 响应期间连接已断开", method)
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-timer.C:
		return nil, fmt.Errorf("等待 %s 响应超时", method)
	}
}

type bridgeEventHandlers struct {
	onBinding          func(payload string, executionContextID int64)
	onContextCreated   func(ctxID int64, frameID string, isDefault bool, origin string)
	onContextDestroyed func(ctxID int64)
	onContextsCleared  func()
	onFrameNavigated   func(frameID string, frameURL string)
}

func parseCDPInt64(raw interface{}) (int64, bool) {
	switch v := raw.(type) {
	case float64:
		if v != float64(int64(v)) {
			return 0, false
		}
		return int64(v), true
	case int64:
		return v, true
	case int:
		return int64(v), true
	case json.Number:
		n, err := v.Int64()
		return n, err == nil
	default:
		return 0, false
	}
}

func (b *bridgeConn) readLoop(handlers bridgeEventHandlers) {
	defer close(b.closed)
	for {
		_ = b.conn.SetReadDeadline(time.Time{})
		_, msg, err := b.conn.ReadMessage()
		if err != nil {
			return
		}
		var packet map[string]interface{}
		if err := json.Unmarshal(msg, &packet); err != nil {
			continue
		}
		if rawID, ok := packet["id"]; ok {
			b.waitMu.Lock()
			for id, ch := range b.waiters {
				if matchesCDPID(rawID, id) {
					select {
					case ch <- packet:
					default:
					}
					break
				}
			}
			b.waitMu.Unlock()
			continue
		}
		method, _ := packet["method"].(string)
		params, _ := packet["params"].(map[string]interface{})
		switch method {
		case "Runtime.bindingCalled":
			if handlers.onBinding == nil || params == nil {
				continue
			}
			name, _ := params["name"].(string)
			payload, _ := params["payload"].(string)
			ctxID, ok := parseCDPInt64(params["executionContextId"])
			if name == bridgeBindingName && payload != "" && ok && ctxID > 0 {
				handlers.onBinding(payload, ctxID)
			}
		case "Runtime.executionContextCreated":
			if handlers.onContextCreated == nil || params == nil {
				continue
			}
			ctxObj, _ := params["context"].(map[string]interface{})
			if ctxObj == nil {
				continue
			}
			ctxID, ok := parseCDPInt64(ctxObj["id"])
			if !ok || ctxID <= 0 {
				continue
			}
			origin, _ := ctxObj["origin"].(string)
			auxData, _ := ctxObj["auxData"].(map[string]interface{})
			frameID, _ := auxData["frameId"].(string)
			isDefault, _ := auxData["isDefault"].(bool)
			handlers.onContextCreated(ctxID, frameID, isDefault, origin)
		case "Runtime.executionContextDestroyed":
			if handlers.onContextDestroyed == nil || params == nil {
				continue
			}
			if ctxID, ok := parseCDPInt64(params["executionContextId"]); ok && ctxID > 0 {
				handlers.onContextDestroyed(ctxID)
			}
		case "Runtime.executionContextsCleared":
			if handlers.onContextsCleared != nil {
				handlers.onContextsCleared()
			}
		case "Page.frameNavigated":
			if handlers.onFrameNavigated == nil || params == nil {
				continue
			}
			frame, _ := params["frame"].(map[string]interface{})
			if frame == nil {
				continue
			}
			frameID, _ := frame["id"].(string)
			frameURL, _ := frame["url"].(string)
			handlers.onFrameNavigated(frameID, frameURL)
		}
	}
}

const restoreTargetExpression = `(() => {
  if (typeof window.__antigravityZhExitAndRestore === 'function') {
    window.__antigravityZhExitAndRestore();
    return 'restored';
  }
  if (typeof window.__antigravityZhPatchCleanup === 'function') {
    window.__antigravityZhPatchCleanup();
    window.__antigravityZhPatchInstalled = false;
    delete window.__antigravityZhPatchFingerprint;
    return 'restored';
  }
  if (window.__antigravityZhPatchInstalled === true) {
    return 'dirty';
  }
  return 'clean';
})()`

func restoreTargetViaCDP(target Target) bool {
	return restoreTargetViaCDPContext(context.Background(), target)
}

func restoreTargetViaCDPContext(ctx context.Context, target Target) bool {
	restored, _ := restoreTargetViaCDPWithStatus(ctx, target)
	return restored
}

// restoreTargetViaCDPWithStatus 尝试恢复页面原文，并返回 (是否实际执行了恢复, 是否已确认页面干净)。
// 当连接失败、超时或页面仍存在无清理入口的旧补丁时 confirmedClean 为 false，调用方应保留待恢复记录以便重试。
func restoreTargetViaCDPWithStatus(ctx context.Context, target Target) (restored bool, confirmedClean bool) {
	if target.WebSocketDebuggerURL == "" {
		return false, false
	}
	conn, _, err := dialCDPContext(ctx, target.WebSocketDebuggerURL, target.DebugPort)
	if err != nil {
		return false, false
	}
	defer conn.Close()
	stopClose := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stopClose()

	resp, err := cdpCallTimeout(conn, "Runtime.evaluate", map[string]interface{}{
		"expression":    restoreTargetExpression,
		"returnByValue": true,
	}, 3*time.Second)
	if err != nil {
		return false, false
	}
	if err := cdpResponseError(resp, "Runtime.evaluate"); err != nil {
		return false, false
	}
	result, ok := resp["result"].(map[string]interface{})
	if !ok {
		return false, false
	}
	valObj, ok := result["result"].(map[string]interface{})
	if !ok {
		return false, false
	}
	switch v := valObj["value"].(type) {
	case string:
		switch v {
		case "restored":
			return true, true
		case "clean":
			return false, true
		default:
			return false, false
		}
	case bool:
		return v, true
	default:
		return false, false
	}
}
