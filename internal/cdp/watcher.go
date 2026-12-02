package cdp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/overlay"
	"antigravity-hans/internal/selfupdate"
	"antigravity-hans/resources"
)

const (
	reconnectTimeout    = 30 * time.Second
	reconnectProbeDelay = 500 * time.Millisecond
	cdpPortGoneLimit    = 2
)

type targetNotification struct {
	Method string `json:"method"`
	Params struct {
		TargetID   string `json:"targetId"`
		TargetInfo struct {
			TargetID string `json:"targetId"`
			Type     string `json:"type"`
			Title    string `json:"title"`
			URL      string `json:"url"`
		} `json:"targetInfo"`
	} `json:"params"`
}

type bridgeSession struct {
	cancel context.CancelFunc
}

// UpdateCoordinator 串行化同一生命周期内多个 watcher 的自更新请求，
// 防止后台守护同时监视普通版与 IDE 时两个窗口并发下载替换同一二进制文件。
type UpdateCoordinator struct {
	mu              sync.Mutex
	running         bool
	stage           string
	version         string
	errMsg          string
	restartingAck   chan struct{}
	restartingAcked bool
}

// NewUpdateCoordinator 创建一个新的自更新协调器，由调用方按监视/守护生命周期持有并共享。
func NewUpdateCoordinator() *UpdateCoordinator {
	return &UpdateCoordinator{}
}

type sessionWatcher struct {
	cfg                 app.Config
	overlaySource       string
	version             string
	mu                  *sync.Mutex
	ctx                 context.Context
	cancel              context.CancelFunc
	wg                  sync.WaitGroup
	browserConnMu       sync.Mutex
	browserConn         *websocket.Conn
	entryPosMu          sync.Mutex
	exiting             bool
	restarting          bool
	restartExe          string
	updater             *UpdateCoordinator
	performUpdate       func(context.Context, selfupdate.Options) (selfupdate.Result, error)
	restartGrace        time.Duration
	injectedSet         map[string]bool
	injectionPending    map[string]bool
	verificationPending map[string]bool
	permanentWarnings   map[string]bool
	bridgeSessions      map[string]*bridgeSession
	knownTopTargets     map[string]Target
	knownSubTargets     map[string]Target
}

func newSessionWatcher(parentCtx context.Context, cfg app.Config, overlaySource, version string, injectedSet map[string]bool, mu *sync.Mutex, updater ...*UpdateCoordinator) *sessionWatcher {
	ctx, cancel := context.WithCancel(parentCtx)
	var coord *UpdateCoordinator
	if len(updater) > 0 && updater[0] != nil {
		coord = updater[0]
	} else {
		coord = NewUpdateCoordinator()
	}
	return &sessionWatcher{
		cfg:                 cfg,
		overlaySource:       overlaySource,
		version:             version,
		mu:                  mu,
		ctx:                 ctx,
		cancel:              cancel,
		updater:             coord,
		performUpdate:       selfupdate.Perform,
		restartGrace:        1500 * time.Millisecond,
		injectedSet:         injectedSet,
		injectionPending:    make(map[string]bool),
		verificationPending: make(map[string]bool),
		permanentWarnings:   make(map[string]bool),
		bridgeSessions:      make(map[string]*bridgeSession),
		knownTopTargets:     make(map[string]Target),
		knownSubTargets:     make(map[string]Target),
	}
}

func getBrowserWSURL(port int) (string, error) {
	return getBrowserWSURLContext(context.Background(), port)
}

func getBrowserWSURLContext(ctx context.Context, port int) (string, error) {
	var versionInfo map[string]string
	if err := readCDPJSONContext(ctx, port, "/json/version", &versionInfo); err != nil {
		return "", err
	}
	validated, err := validateCDPWebSocket(versionInfo["webSocketDebuggerUrl"], port)
	if err != nil {
		return "", err
	}
	u, _ := url.Parse(validated)
	if !strings.HasPrefix(u.Path, "/devtools/browser/") {
		return "", fmt.Errorf("不是浏览器级调试地址")
	}
	return validated, nil
}

// WatchResult 记录汉化监视的退出原因（用户主动退出或自更新热重启）。
type WatchResult struct {
	UserExited    bool
	UpdateRestart bool
	RestartExe    string
}

// WatchContext 维持汉化注入，直到应用断开、用户退出监视、自更新热重启或调用方取消。
// 可选传入共享的 *UpdateCoordinator（如后台守护跨目标串行化自更新）；未传时为本次监视创建独立实例。
func WatchContext(ctx context.Context, cfg app.Config, overlaySource, version string, injectedSet map[string]bool, mu *sync.Mutex, updater ...*UpdateCoordinator) WatchResult {
	w := newSessionWatcher(ctx, cfg, overlaySource, version, injectedSet, mu, updater...)
	done := make(chan struct{})
	go func() {
		defer close(done)
		<-w.ctx.Done()
		w.closeBrowserConn()
	}()
	defer func() {
		w.cancel()
		<-done
		w.wg.Wait()
	}()
	w.watch()
	restarting, restartExe := w.restartInfo()
	return WatchResult{UserExited: w.isExiting(), UpdateRestart: restarting, RestartExe: restartExe}
}

func (w *sessionWatcher) watch() {
	cfg := w.cfg
	fmt.Printf("启动 %s 汉化监视模式 (CDP 事件驱动型)...\n", cfg.Name)

	wsURL, err := waitForBrowserWSURLContext(w.ctx, cfg.Port)
	if w.ctx.Err() != nil {
		return
	}
	if err != nil {
		fmt.Printf("[错误] 无法连接到 %s 调试接口: %v\n", cfg.Name, err)
		return
	}

	conn, _, err := dialCDPContext(w.ctx, wsURL, cfg.Port)
	if err != nil {
		fmt.Printf("[错误] 建立 CDP 事件长连接失败: %v\n", err)
		return
	}
	w.setBrowserConn(conn)

	if err := enableTargetDiscovery(conn); err != nil {
		fmt.Printf("[错误] 发送 Target.setDiscoverTargets 失败: %v\n", err)
		return
	}

	fmt.Println("[成功] 汉化监视连接已建立，进入事件驱动注入状态。")
	fmt.Println("[提示] 请保持本控制台窗口运行以维持汉化注入；按 Ctrl+C 可随时退出。")

	w.scanInitial("主动初检")

	stopWatchdog := make(chan struct{})
	defer close(stopWatchdog)
	w.wg.Add(1)
	go func() {
		defer w.wg.Done()
		w.runWatchdog(stopWatchdog)
	}()

	for {
		_, msg, err := conn.ReadMessage()
		if err != nil {
			_ = conn.Close()
			if restarting, _ := w.restartInfo(); restarting {
				fmt.Printf("[提示] 已更新至新版 Antigravity-Hans，正在热重启 %s 汉化监视器...\n", cfg.Name)
				return
			}
			if w.isExiting() {
				fmt.Printf("[提示] %s 的汉化监视已由用户退出，当前窗口已恢复原文（未关闭应用）。\n", cfg.Name)
				return
			}
			if w.ctx.Err() != nil {
				return
			}
			fmt.Printf("与 %s 调试端口的连接断开，正在确认应用状态...\n", cfg.Name)
			newConn, ok := reconnectBrowserContext(w.ctx, cfg, reconnectProbeDelay)
			if !ok {
				if w.ctx.Err() == nil {
					fmt.Printf("[提示] %s 的汉化监视已结束，之后新开的页面将恢复英文。\n", cfg.Name)
				}
				return
			}
			conn = newConn
			w.setBrowserConn(conn)
			fmt.Println("[成功] 已重新建立汉化监视连接。")
			w.scanInitial("主动初检")
			continue
		}
		if w.isExiting() {
			return
		}
		w.handleNotification(msg)
	}
}

func waitForBrowserWSURLContext(ctx context.Context, port int) (string, error) {
	var wsURL string
	var err error
	for i := 0; i < 50; i++ {
		wsURL, err = getBrowserWSURLContext(ctx, port)
		if err == nil && wsURL != "" {
			return wsURL, nil
		}
		if !waitContext(ctx, 100*time.Millisecond) {
			return "", ctx.Err()
		}
	}
	return wsURL, err
}

func waitContext(ctx context.Context, delay time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(delay):
		return ctx.Err() == nil
	}
}

func (w *sessionWatcher) scanInitial(triggerType string) {
	for _, target := range checkPortContext(w.ctx, w.cfg.Port) {
		w.injectIfMatch(target, target.URL, triggerType)
	}
}

func (w *sessionWatcher) injectIfMatch(target Target, rawURL, triggerType string) {
	candidate, agentPort := candidateTarget(target, w.cfg)
	if target.ID == "" || !candidate {
		return
	}

	w.mu.Lock()
	if w.ctx.Err() != nil || w.exiting || w.injectedSet[target.ID] || w.injectionPending[target.ID] {
		w.mu.Unlock()
		return
	}
	w.injectionPending[target.ID] = true
	w.mu.Unlock()

	w.wg.Add(1)
	go func() {
		defer w.wg.Done()
		w.executeInjection(target, rawURL, triggerType, agentPort)
	}()
}

func (w *sessionWatcher) executeInjection(target Target, rawURL, triggerType string, agentPort int) {
	defer func() {
		w.mu.Lock()
		delete(w.injectionPending, target.ID)
		w.mu.Unlock()
	}()

	const maxAttempts = 3
	var lastErr error
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		if w.ctx.Err() != nil || w.isExiting() {
			return
		}
		if agentPort > 0 && !isTrustedIDEAgentFrameContext(w.ctx, target, w.cfg, agentPort) {
			return
		}
		injected, isPermanent, err := ensureTargetInjectedContext(w.ctx, target, w.overlaySource, agentPort)
		if injected {
			w.mu.Lock()
			if w.exiting || w.ctx.Err() != nil {
				w.mu.Unlock()
				// 退出竞态：注入在退出期间刚完成，立即恢复原文防止“复活”汉化。
				restoreCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
				restoreTargetViaCDPContext(restoreCtx, target)
				cancel()
				return
			}
			w.injectedSet[target.ID] = true
			isTopBridgePage := agentPort == 0 && !strings.HasPrefix(strings.ToLower(rawURL), "data:")
			if isTopBridgePage {
				w.knownTopTargets[target.ID] = target
			} else if agentPort != 0 {
				w.knownSubTargets[target.ID] = target
			}
			w.mu.Unlock()
			if isTopBridgePage {
				w.startBridgeSession(target)
			}
			fmt.Printf("[%s] 捕获到目标页面，成功注入汉化: %s (ID: %s)\n", triggerType, formatTargetLabel(target, rawURL, agentPort), target.ID)
			return
		}
		if isPermanent {
			w.warnOnce(target.ID, err)
			return
		}
		lastErr = err
		if attempt < maxAttempts && !waitContext(w.ctx, time.Duration(attempt)*200*time.Millisecond) {
			return
		}
	}
	if lastErr != nil && w.ctx.Err() == nil && !w.isExiting() {
		fmt.Printf("[警告] 页面注入失败（已重试 %d 次，后续页面事件或后台巡检将自动补刀）: %v (ID: %s)\n", maxAttempts, lastErr, target.ID)
	}
}

func formatTargetLabel(target Target, rawURL string, agentPort int) string {
	if agentPort == swarmFrame {
		return "Swarm 面板"
	}
	if agentPort != 0 {
		return "IDE 智能体页面"
	}
	return getTargetTitle(target.Title, rawURL)
}

func (w *sessionWatcher) warnOnce(targetID string, err error) {
	if err == nil {
		return
	}
	w.mu.Lock()
	shown := w.permanentWarnings[targetID]
	w.permanentWarnings[targetID] = true
	w.mu.Unlock()
	if !shown {
		fmt.Printf("[提示] %v (ID: %s)\n", err, targetID)
	}
}

func (w *sessionWatcher) runWatchdog(stop <-chan struct{}) {
	ticker := time.NewTicker(2000 * time.Millisecond)
	defer ticker.Stop()

	for {
		select {
		case <-stop:
			return
		case <-w.ctx.Done():
			return
		case <-ticker.C:
			if w.isExiting() {
				return
			}
			w.inspectTargets()
		}
	}
}

func (w *sessionWatcher) inspectTargets() {
	targets := checkPortContext(w.ctx, w.cfg.Port)
	if len(targets) > 0 {
		active := make(map[string]bool, len(targets))
		for _, t := range targets {
			if t.ID != "" {
				active[t.ID] = true
			}
		}
		// 清理重连或漏收事件期间已关闭的幽灵目标，避免退出时误报残留窗口。
		w.mu.Lock()
		for id := range w.knownTopTargets {
			if !active[id] {
				delete(w.knownTopTargets, id)
				delete(w.injectedSet, id)
				delete(w.permanentWarnings, id)
			}
		}
		for id := range w.knownSubTargets {
			if !active[id] {
				delete(w.knownSubTargets, id)
				delete(w.injectedSet, id)
				delete(w.permanentWarnings, id)
			}
		}
		w.mu.Unlock()
	}

	for _, t := range targets {
		candidate, agentPort := candidateTarget(t, w.cfg)
		if !candidate {
			continue
		}

		isTopBridgePage := agentPort == 0 && !strings.HasPrefix(strings.ToLower(t.URL), "data:")
		w.mu.Lock()
		alreadyInjected := w.injectedSet[t.ID]
		isPending := w.injectionPending[t.ID] || w.verificationPending[t.ID]
		needBridge := alreadyInjected && isTopBridgePage && w.bridgeSessions[t.ID] == nil
		if alreadyInjected && !isPending {
			w.verificationPending[t.ID] = true
		}
		w.mu.Unlock()

		if needBridge {
			w.startBridgeSession(t)
		}
		if !alreadyInjected && !isPending {
			w.injectIfMatch(t, t.URL, "巡检自愈")
		} else if alreadyInjected && !isPending {
			w.wg.Add(1)
			go func(target Target, port int) {
				defer w.wg.Done()
				w.verifyInjectedTarget(target, port)
			}(t, agentPort)
		}
	}
}

func (w *sessionWatcher) verifyInjectedTarget(target Target, agentPort int) {
	defer func() {
		w.mu.Lock()
		delete(w.verificationPending, target.ID)
		w.mu.Unlock()
	}()
	if w.ctx.Err() != nil || w.isExiting() {
		return
	}
	if agentPort > 0 && !isTrustedIDEAgentFrameContext(w.ctx, target, w.cfg, agentPort) {
		w.mu.Lock()
		delete(w.injectedSet, target.ID)
		delete(w.knownSubTargets, target.ID)
		w.mu.Unlock()
		return
	}
	fingerprint := overlay.Fingerprint(w.overlaySource)
	if agentPort == swarmFrame {
		fingerprint = overlay.Fingerprint(resources.SwarmOverlayJS)
	}
	if !isTargetInjectedContext(w.ctx, target, fingerprint) {
		w.mu.Lock()
		delete(w.injectedSet, target.ID)
		w.mu.Unlock()
		w.injectIfMatch(target, target.URL, "巡检自愈")
	}
}

func (w *sessionWatcher) handleNotification(msg []byte) {
	var notif targetNotification
	if err := json.Unmarshal(msg, &notif); err != nil {
		return
	}

	if notif.Method == "Target.targetDestroyed" {
		if targetID := notif.Params.TargetID; targetID != "" {
			w.mu.Lock()
			delete(w.injectedSet, targetID)
			delete(w.permanentWarnings, targetID)
			delete(w.knownTopTargets, targetID)
			delete(w.knownSubTargets, targetID)
			sess := w.bridgeSessions[targetID]
			delete(w.bridgeSessions, targetID)
			w.mu.Unlock()
			if sess != nil {
				sess.cancel()
			}
		}
		return
	}

	if notif.Method == "Target.targetCreated" || notif.Method == "Target.targetInfoChanged" {
		info := notif.Params.TargetInfo
		if info.TargetID == "" || ignoredTargetTypes[info.Type] {
			return
		}
		t := Target{
			ID:                   info.TargetID,
			Type:                 info.Type,
			Title:                info.Title,
			URL:                  info.URL,
			WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/%s", w.cfg.Port, info.TargetID),
			DebugPort:            w.cfg.Port,
		}
		w.injectIfMatch(t, info.URL, "事件驱动")
	}
}

func enableTargetDiscovery(conn *websocket.Conn) error {
	discoverCmd := map[string]interface{}{
		"id":     1,
		"method": "Target.setDiscoverTargets",
		"params": map[string]bool{
			"discover": true,
		},
	}
	discoverJSON, _ := json.Marshal(discoverCmd)
	if err := conn.SetWriteDeadline(time.Now().Add(5 * time.Second)); err != nil {
		return err
	}
	return conn.WriteMessage(websocket.TextMessage, discoverJSON)
}

func nextBackoff(d time.Duration) time.Duration {
	d *= 2
	if d > 5*time.Second {
		return 5 * time.Second
	}
	return d
}

// reconnectBrowser 在长连接断开后尝试重新建立浏览器级 CDP 连接。
func reconnectBrowser(cfg app.Config, delay time.Duration) (*websocket.Conn, bool) {
	return reconnectBrowserContext(context.Background(), cfg, delay)
}

func reconnectBrowserContext(parent context.Context, cfg app.Config, delay time.Duration) (*websocket.Conn, bool) {
	ctx, cancel := context.WithTimeout(parent, reconnectTimeout)
	defer cancel()
	backoff := delay
	portGoneCount := 0

	for attempt := 1; waitContext(ctx, backoff); attempt++ {
		if !app.Detect(cfg).Running {
			fmt.Printf("检测到 %s 已退出。\n", cfg.Name)
			return nil, false
		}
		port, found := findCDPPortContext(ctx, cfg)
		if ctx.Err() != nil {
			break
		}
		if found && port != cfg.Port {
			fmt.Printf("[提示] %s 的调试端口已从 %d 变为 %d，请重新用本工具启动以继续汉化。\n", cfg.Name, cfg.Port, port)
			return nil, false
		}
		if !found {
			portGoneCount++
			fmt.Printf("[重连] 第 %d 次尝试：未发现 %s 的调试端口（连续 %d/%d 次）\n", attempt, cfg.Name, portGoneCount, cdpPortGoneLimit)
			if portGoneCount >= cdpPortGoneLimit {
				fmt.Printf("[提示] %s 的调试接口已关闭（应用可能已退出或不再以调试模式运行），请重新用本工具启动。\n", cfg.Name)
				return nil, false
			}
			backoff = nextBackoff(backoff)
			continue
		}
		portGoneCount = 0

		wsURL, err := getBrowserWSURLContext(ctx, cfg.Port)
		if err != nil || wsURL == "" {
			fmt.Printf("[重连] 第 %d 次尝试：调试接口暂不可用（%s 后重试）\n", attempt, nextBackoff(backoff))
			backoff = nextBackoff(backoff)
			continue
		}
		conn, _, err := dialCDPContext(ctx, wsURL, cfg.Port)
		if err != nil {
			fmt.Printf("[警告] 重新连接 CDP 失败: %v（%s 后重试）\n", err, nextBackoff(backoff))
			backoff = nextBackoff(backoff)
			continue
		}
		stopClose := context.AfterFunc(ctx, func() { _ = conn.Close() })
		err = enableTargetDiscovery(conn)
		if !stopClose() {
			_ = conn.Close()
			break
		}
		if err != nil {
			_ = conn.Close()
			fmt.Printf("[警告] 重新开启 Target 发现失败: %v（%s 后重试）\n", err, nextBackoff(backoff))
			backoff = nextBackoff(backoff)
			continue
		}
		fmt.Printf("[成功] 已重新建立汉化监视连接（第 %d 次尝试）。\n", attempt)
		return conn, true
	}
	if parent.Err() == nil {
		fmt.Printf("[提示] 已重连 %s 超过 %s 仍未成功。\n", cfg.Name, reconnectTimeout)
	}
	return nil, false
}

func (w *sessionWatcher) setBrowserConn(conn *websocket.Conn) {
	w.browserConnMu.Lock()
	defer w.browserConnMu.Unlock()
	if w.ctx.Err() != nil {
		_ = conn.Close()
		return
	}
	w.browserConn = conn
}

func (w *sessionWatcher) isExiting() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.exiting
}

func (w *sessionWatcher) beginExit(callerTargetID string) (otherCount, restoredCount int, started bool) {
	w.mu.Lock()
	if w.exiting || w.restarting {
		w.mu.Unlock()
		return 0, 0, false
	}
	w.exiting = true
	var others []Target
	for id, t := range w.knownTopTargets {
		if id != callerTargetID {
			others = append(others, t)
		}
	}
	var subs []Target
	for _, t := range w.knownSubTargets {
		subs = append(subs, t)
	}
	w.mu.Unlock()

	restoreCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	restored := 0
	var restoreMu sync.Mutex
	var wg sync.WaitGroup
	for _, t := range others {
		wg.Add(1)
		go func(target Target) {
			defer wg.Done()
			if restoreTargetViaCDPContext(restoreCtx, target) {
				restoreMu.Lock()
				restored++
				restoreMu.Unlock()
			}
		}(t)
	}
	// 同步恢复所有已注入的 IDE 智能体与 Swarm 子帧，避免顶层恢复原文但侧边栏仍留中文。
	for _, t := range subs {
		wg.Add(1)
		go func(target Target) {
			defer wg.Done()
			restoreTargetViaCDPContext(restoreCtx, target)
		}(t)
	}
	wg.Wait()
	return len(others), restored, true
}

func (w *sessionWatcher) finishExit() {
	w.cancel()
	w.closeBrowserConn()
}

func (w *sessionWatcher) restartInfo() (bool, string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.restarting, w.restartExe
}

func (w *sessionWatcher) beginRestart(exePath string) {
	w.mu.Lock()
	if w.exiting || w.restarting {
		w.mu.Unlock()
		return
	}
	w.restarting = true
	w.restartExe = exePath
	w.mu.Unlock()
	w.cancel()
	w.closeBrowserConn()
}

func (w *sessionWatcher) updateCoord() *UpdateCoordinator {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.updater == nil {
		w.updater = NewUpdateCoordinator()
	}
	return w.updater
}

func (w *sessionWatcher) startSelfUpdate() bridgeResponse {
	w.mu.Lock()
	exitingOrRestarting := w.exiting || w.restarting
	w.mu.Unlock()
	if exitingOrRestarting {
		return bridgeResponse{OK: false, Error: "当前正在退出或重启汉化监视"}
	}

	coord := w.updateCoord()

	coord.mu.Lock()
	if coord.running {
		resp := bridgeResponse{
			OK:            true,
			UpdateState:   coord.stage,
			LatestVersion: coord.version,
		}
		coord.mu.Unlock()
		return resp
	}
	coord.running = true
	coord.stage = "downloading"
	coord.version = ""
	coord.errMsg = ""
	coord.restartingAck = nil
	coord.restartingAcked = false
	coord.mu.Unlock()

	perform := w.performUpdate
	if perform == nil {
		perform = selfupdate.Perform
	}
	grace := w.restartGrace

	w.wg.Add(1)
	go func() {
		defer w.wg.Done()
		updateCtx, cancel := context.WithTimeout(w.ctx, 2*time.Minute)
		defer cancel()

		res, err := perform(updateCtx, selfupdate.Options{
			CurrentVersion: w.version,
			OnStage: func(stage, ver string) {
				coord.mu.Lock()
				coord.stage = stage
				if ver != "" {
					coord.version = ver
				}
				coord.mu.Unlock()
			},
		})
		if err != nil {
			coord.mu.Lock()
			coord.running = false
			coord.stage = "error"
			coord.errMsg = err.Error()
			coord.mu.Unlock()
			return
		}
		if res.AlreadyUpToDate {
			coord.mu.Lock()
			coord.running = false
			coord.stage = "upToDate"
			coord.version = res.LatestVersion
			coord.mu.Unlock()
			return
		}

		ackCh := make(chan struct{})
		coord.mu.Lock()
		coord.stage = "restarting"
		coord.version = res.LatestVersion
		coord.restartingAck = ackCh
		coord.restartingAcked = false
		coord.mu.Unlock()

		// 等待前端下一次轮询拿到 restarting 确认后再断开旧桥接，避免轮询间隙误报更新失败；
		// 若用户已关闭弹窗，则在 grace 宽限期满后继续热重启。
		if grace > 0 {
			timer := time.NewTimer(grace)
			select {
			case <-ackCh:
				// 留出极短发送余量，确保 Runtime.evaluate 响应送达前端页面。
				waitContext(w.ctx, 80*time.Millisecond)
			case <-timer.C:
			case <-w.ctx.Done():
			}
			timer.Stop()
		}
		w.beginRestart(res.ExecutablePath)
	}()

	return bridgeResponse{OK: true, UpdateState: "downloading"}
}

func (w *sessionWatcher) getSelfUpdateStatus() bridgeResponse {
	coord := w.updateCoord()
	coord.mu.Lock()
	stage := coord.stage
	ver := coord.version
	errMsg := coord.errMsg
	if stage == "restarting" && coord.restartingAck != nil && !coord.restartingAcked {
		coord.restartingAcked = true
		close(coord.restartingAck)
	}
	coord.mu.Unlock()

	if stage == "error" {
		return bridgeResponse{
			OK:            true,
			UpdateState:   "error",
			LatestVersion: ver,
			Error:         errMsg,
		}
	}
	return bridgeResponse{
		OK:            true,
		UpdateState:   stage,
		LatestVersion: ver,
	}
}

func (w *sessionWatcher) closeBrowserConn() {
	w.browserConnMu.Lock()
	conn := w.browserConn
	w.browserConn = nil
	w.browserConnMu.Unlock()
	if conn != nil {
		_ = conn.Close()
	}
}

func marshalJSString(s string) string {
	data, err := json.Marshal(s)
	if err != nil {
		return `""`
	}
	return string(data)
}

func (w *sessionWatcher) startBridgeSession(target Target) {
	if target.ID == "" || target.WebSocketDebuggerURL == "" {
		return
	}
	w.mu.Lock()
	if w.ctx.Err() != nil || w.exiting || w.bridgeSessions[target.ID] != nil {
		w.mu.Unlock()
		return
	}
	sessCtx, sessCancel := context.WithCancel(w.ctx)
	sess := &bridgeSession{cancel: sessCancel}
	w.bridgeSessions[target.ID] = sess
	w.mu.Unlock()

	w.wg.Add(1)
	go func() {
		defer w.wg.Done()
		defer func() {
			sessCancel()
			w.mu.Lock()
			if w.bridgeSessions[target.ID] == sess {
				delete(w.bridgeSessions, target.ID)
			}
			w.mu.Unlock()
		}()

		conn, _, err := dialCDPContext(sessCtx, target.WebSocketDebuggerURL, target.DebugPort)
		if err != nil {
			return
		}
		defer conn.Close()

		done := make(chan struct{})
		defer close(done)
		go func() {
			select {
			case <-sessCtx.Done():
				_ = conn.Close()
			case <-done:
			}
		}()

		bc := newBridgeConn(conn)
		readDone := make(chan struct{})
		deps := defaultBridgeDeps(w.cfg, w.version, w.beginExit, w.startSelfUpdate, w.getSelfUpdateStatus)
		// 限制单页桥接并发并串行化入口位置落盘，避免并发洪泛与旧写覆盖新写。
		actionSem := make(chan struct{}, 4)
		var actionWG sync.WaitGroup

		go func() {
			defer close(readDone)
			bc.readLoop(func(payload string) {
				select {
				case actionSem <- struct{}{}:
				default:
					return
				}
				actionWG.Add(1)
				go func() {
					defer actionWG.Done()
					defer func() { <-actionSem }()
					// 若为入口偏好写入，串行化落盘避免乱序覆盖。
					var probe struct {
						Action string `json:"action"`
					}
					if json.Unmarshal([]byte(payload), &probe) == nil &&
						(probe.Action == "setEntryFloating" || probe.Action == "setEntryTitlebar") {
						w.entryPosMu.Lock()
						defer w.entryPosMu.Unlock()
					}
					reqID, resp := handleBridgeAction(sessCtx, payload, target.ID, deps)
					if reqID == "" {
						return
					}
					respBytes, err := json.Marshal(resp)
					if err != nil {
						return
					}
					expr := fmt.Sprintf("window.__antigravityHansBridgeResolve && window.__antigravityHansBridgeResolve(%s, %s)", marshalJSString(reqID), string(respBytes))
					_, _ = bc.call(sessCtx, "Runtime.evaluate", map[string]interface{}{
						"expression":   expr,
						"awaitPromise": false,
					})
					if resp.Action == "exitInjection" && resp.OK {
						w.finishExit()
					}
				}()
			})
		}()

		if _, err := bc.call(sessCtx, "Runtime.enable", nil); err != nil {
			return
		}
		if _, err := bc.call(sessCtx, "Runtime.addBinding", map[string]interface{}{"name": bridgeBindingName}); err != nil {
			return
		}
		initExpr := fmt.Sprintf(
			"window.__antigravityHansEntryPos = %s; window.__antigravityHansBridgeAvailable = true; window.__antigravityHansVersion = %s; window.__antigravityHansMode = 'dynamic'; window.dispatchEvent(new CustomEvent('antigravity-hans-bridge-ready'));",
			marshalJSString(deps.loadEntryPosition()), marshalJSString(w.version),
		)
		_, _ = bc.call(sessCtx, "Runtime.evaluate", map[string]interface{}{
			"expression":   initExpr,
			"awaitPromise": false,
		})

		<-readDone
		actionWG.Wait()
	}()
}
