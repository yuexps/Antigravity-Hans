package cdp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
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

	authMu           sync.Mutex
	mainFrameID      string
	latestMainCtxID  int64
	authorizedCtxID  int64
	authorizedOrigin string
}

func (s *bridgeSession) setMainFrameID(id string) {
	s.authMu.Lock()
	s.mainFrameID = id
	s.authMu.Unlock()
}

func (s *bridgeSession) mainFrame() string {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	return s.mainFrameID
}

func (s *bridgeSession) noteMainContextCreated(ctxID int64) {
	s.authMu.Lock()
	if s.authorizedCtxID != ctxID {
		s.authorizedCtxID = 0
	}
	s.latestMainCtxID = ctxID
	s.authMu.Unlock()
}

func (s *bridgeSession) noteContextDestroyed(ctxID int64) {
	s.authMu.Lock()
	if s.authorizedCtxID == ctxID {
		s.authorizedCtxID = 0
	}
	if s.latestMainCtxID == ctxID {
		s.latestMainCtxID = 0
	}
	s.authMu.Unlock()
}

func (s *bridgeSession) clearContexts() {
	s.authMu.Lock()
	s.authorizedCtxID = 0
	s.latestMainCtxID = 0
	s.authMu.Unlock()
}

func (s *bridgeSession) revokeAuth() {
	s.authMu.Lock()
	s.authorizedCtxID = 0
	s.authMu.Unlock()
}

func (s *bridgeSession) isLatestMain(ctxID int64) bool {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	return ctxID > 0 && s.latestMainCtxID == ctxID
}

func (s *bridgeSession) latestMain() int64 {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	return s.latestMainCtxID
}

func (s *bridgeSession) setAuthorized(ctxID int64, origin string) bool {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	if ctxID <= 0 || s.latestMainCtxID != ctxID {
		return false
	}
	s.authorizedCtxID = ctxID
	s.authorizedOrigin = origin
	return true
}

func (s *bridgeSession) isAuthorized(ctxID int64) bool {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	return ctxID > 0 && s.authorizedCtxID == ctxID
}

func (s *bridgeSession) origin() string {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	return s.authorizedOrigin
}

type pendingInjection struct {
	seq    uint64
	cancel context.CancelFunc
}

type pendingRestoreEntry struct {
	target Target
	seq    uint64
}

// UpdateCoordinator 串行化同一生命周期内多个 watcher 的自更新请求，
// 防止后台守护同时监视普通版与 IDE 时两个窗口并发下载替换同一二进制文件，
// 并在文件替换提交后统一保管热重启路径与重启态供所有共享 watcher 感知。
type UpdateCoordinator struct {
	mu              sync.Mutex
	running         bool
	stage           string
	version         string
	errMsg          string
	restartingAck   chan struct{}
	restartingAcked bool
	committedExe    string
	restarting      bool
	restartConsumed bool
}

// NewUpdateCoordinator 创建一个新的自更新协调器，由调用方按监视/守护生命周期持有并共享。
func NewUpdateCoordinator() *UpdateCoordinator {
	return &UpdateCoordinator{}
}

// MarkRestarting 标记本次进程生命周期正因自更新进入热重启交接，供同守护下所有 watcher 一致感知。
func (c *UpdateCoordinator) MarkRestarting(exePath string) {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.restarting = true
	if exePath != "" {
		c.committedExe = exePath
	}
	c.mu.Unlock()
}

// IsRestarting 返回共享协调器是否已进入自更新热重启交接阶段。
func (c *UpdateCoordinator) IsRestarting() bool {
	if c == nil {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.restarting
}

// CommittedRestartExe 返回已提交替换并等待重启的新版可执行文件路径。
func (c *UpdateCoordinator) CommittedRestartExe() (string, bool) {
	if c == nil {
		return "", false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.committedExe == "" {
		return "", false
	}
	return c.committedExe, true
}

// ConsumeRestartExe 原子消费一次已进入重启交接的新版可执行文件路径。
func (c *UpdateCoordinator) ConsumeRestartExe() (string, bool) {
	if c == nil {
		return "", false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.restarting || c.restartConsumed || c.committedExe == "" {
		return "", false
	}
	c.restartConsumed = true
	return c.committedExe, true
}

type sessionWatcher struct {
	cfg                 app.Config
	overlaySource       string
	version             string
	mu                  *sync.Mutex
	parentCtx           context.Context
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
	eventEpoch          uint64
	targetEpoch         map[string]uint64
	targetSeq           map[string]uint64
	injectedSet         map[string]bool
	injectionPending    map[string]bool
	inFlightInject      map[string]*pendingInjection
	verificationPending map[string]bool
	permanentWarnings   map[string]bool
	failedTargets       map[string]failedTargetEntry
	bridgeSessions      map[string]*bridgeSession
	knownTopTargets     map[string]Target
	knownSubTargets     map[string]Target
	knownOtherTargets   map[string]Target
	dirtyTargets        map[string]Target
	pendingRestores     map[string]pendingRestoreEntry
	latestTargets       map[string]Target
	trustNormalPage     func(context.Context, Target, app.Config) bool
	trustIDEFrame       func(context.Context, Target, app.Config, int) bool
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
		parentCtx:           parentCtx,
		ctx:                 ctx,
		cancel:              cancel,
		updater:             coord,
		performUpdate:       selfupdate.Perform,
		restartGrace:        1500 * time.Millisecond,
		targetEpoch:         make(map[string]uint64),
		targetSeq:           make(map[string]uint64),
		injectedSet:         injectedSet,
		injectionPending:    make(map[string]bool),
		inFlightInject:      make(map[string]*pendingInjection),
		verificationPending: make(map[string]bool),
		permanentWarnings:   make(map[string]bool),
		failedTargets:       make(map[string]failedTargetEntry),
		bridgeSessions:      make(map[string]*bridgeSession),
		knownTopTargets:     make(map[string]Target),
		knownSubTargets:     make(map[string]Target),
		knownOtherTargets:   make(map[string]Target),
		dirtyTargets:        make(map[string]Target),
		pendingRestores:     make(map[string]pendingRestoreEntry),
		latestTargets:       make(map[string]Target),
		trustNormalPage:     isTrustedNormalAppPageContext,
		trustIDEFrame:       isTrustedIDEAgentFrameContext,
	}
}

func isDataURL(rawURL string) bool {
	return strings.HasPrefix(strings.ToLower(strings.TrimSpace(rawURL)), "data:")
}

func isTopBridgePageURL(rawURL string) bool {
	return strings.TrimSpace(rawURL) != "" && !isDataURL(rawURL)
}

func targetOrigin(target Target) string {
	if origin, ok := normalAppPageOrigin(target); ok {
		return origin
	}
	u, err := url.Parse(strings.TrimSpace(target.URL))
	if err != nil || u.Scheme == "" {
		return ""
	}
	if strings.EqualFold(u.Scheme, "data") {
		return "data:"
	}
	if strings.EqualFold(u.Scheme, "file") {
		return "file://"
	}
	return strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host)
}

func (w *sessionWatcher) isTargetTrusted(ctx context.Context, target Target, agentPort int) bool {
	if agentPort > 0 {
		if w.trustIDEFrame != nil {
			return w.trustIDEFrame(ctx, target, w.cfg, agentPort)
		}
		return isTrustedIDEAgentFrameContext(ctx, target, w.cfg, agentPort)
	}
	if agentPort == 0 {
		if w.trustNormalPage != nil {
			return w.trustNormalPage(ctx, target, w.cfg)
		}
		return isTrustedNormalAppPageContext(ctx, target, w.cfg)
	}
	return true
}

func (w *sessionWatcher) currentEventEpoch() uint64 {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.eventEpoch
}

func (w *sessionWatcher) isSeqCurrent(targetID string, seq uint64) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.targetSeq[targetID] == seq
}

func (w *sessionWatcher) markDirtyTarget(target Target) {
	if target.ID == "" {
		return
	}
	w.mu.Lock()
	w.dirtyTargets[target.ID] = target
	w.mu.Unlock()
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
	w.watch()
	w.cancel()
	<-done
	w.wg.Wait()
	restarting, restartExe := w.restartInfo()
	userExited := w.isExiting()
	if !restarting && !userExited && w.updater != nil && w.updater.IsRestarting() {
		if exe, ok := w.updater.CommittedRestartExe(); ok {
			restarting = true
			restartExe = exe
		}
	}
	return WatchResult{UserExited: userExited, UpdateRestart: restarting, RestartExe: restartExe}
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
		if w.isStopping() {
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

func (w *sessionWatcher) pruneInactiveTargets(targets []Target, snapEpoch uint64) {
	if len(targets) == 0 {
		return
	}
	active := make(map[string]bool, len(targets))
	for _, t := range targets {
		if t.ID != "" {
			active[t.ID] = true
		}
	}
	var cancelled []*bridgeSession
	// 清理重连或漏收事件期间已关闭的幽灵目标，避免退出时误报残留窗口；
	// 跳过快照抓取期间收到过新事件的目标，避免覆盖新事件状态。
	w.mu.Lock()
	shouldPrune := func(id string) bool {
		return !active[id] && w.targetEpoch[id] <= snapEpoch
	}
	for id := range w.knownTopTargets {
		if shouldPrune(id) {
			delete(w.knownTopTargets, id)
			delete(w.injectedSet, id)
			delete(w.permanentWarnings, id)
		}
	}
	for id := range w.knownSubTargets {
		if shouldPrune(id) {
			delete(w.knownSubTargets, id)
			delete(w.injectedSet, id)
			delete(w.permanentWarnings, id)
		}
	}
	for id := range w.knownOtherTargets {
		if shouldPrune(id) {
			delete(w.knownOtherTargets, id)
			delete(w.injectedSet, id)
			delete(w.permanentWarnings, id)
		}
	}
	for id := range w.dirtyTargets {
		if shouldPrune(id) {
			delete(w.dirtyTargets, id)
		}
	}
	for id := range w.pendingRestores {
		if shouldPrune(id) {
			delete(w.pendingRestores, id)
		}
	}
	for id := range w.latestTargets {
		if shouldPrune(id) {
			delete(w.latestTargets, id)
			delete(w.targetSeq, id)
			delete(w.targetEpoch, id)
		}
	}
	for id, sess := range w.bridgeSessions {
		if shouldPrune(id) {
			delete(w.bridgeSessions, id)
			if sess != nil {
				sess.revokeAuth()
				cancelled = append(cancelled, sess)
			}
		}
	}
	w.mu.Unlock()
	for _, sess := range cancelled {
		sess.cancel()
	}
}

func (w *sessionWatcher) scanInitial(triggerType string) {
	snapEpoch := w.currentEventEpoch()
	targets := checkPortContext(w.ctx, w.cfg.Port)
	w.pruneInactiveTargets(targets, snapEpoch)
	for _, target := range targets {
		w.mu.Lock()
		if w.targetEpoch[target.ID] > snapEpoch {
			w.mu.Unlock()
			continue
		}
		if prev, ok := w.latestTargets[target.ID]; ok && prev.URL != target.URL {
			w.targetSeq[target.ID]++
		}
		w.latestTargets[target.ID] = target
		seq := w.targetSeq[target.ID]
		w.mu.Unlock()

		candidate, _ := candidateTarget(target, w.cfg)
		if !candidate {
			w.revokeTargetAsync(target, seq)
			continue
		}
		w.injectIfMatchSeq(target, target.URL, triggerType, seq)
	}
}

func (w *sessionWatcher) cancelInFlightLocked(targetID string) {
	if targetID == "" {
		return
	}
	w.targetSeq[targetID]++
	if pending := w.inFlightInject[targetID]; pending != nil {
		pending.cancel()
		delete(w.inFlightInject, targetID)
	}
}

// failedTargetEntry 记录目标页最近一次永久性注入失败的标识与时间，用于冷却期内跳过重复尝试。
type failedTargetEntry struct {
	signature string
	at        time.Time
}

// injectionFailureCooldown 是永久性注入失败后同一目标同一标识的重试冷却时间。
const injectionFailureCooldown = 2 * time.Second

func injectionFailureSignature(seq uint64, rawURL string) string {
	return fmt.Sprintf("%d|%s", seq, rawURL)
}

func (w *sessionWatcher) skipFailedInjection(targetID string, seq uint64, rawURL string) bool {
	if targetID == "" {
		return false
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	record, ok := w.failedTargets[targetID]
	return ok && record.signature == injectionFailureSignature(seq, rawURL) && time.Since(record.at) < injectionFailureCooldown
}

func (w *sessionWatcher) recordInjectionFailure(target Target, seq uint64) {
	w.mu.Lock()
	w.failedTargets[target.ID] = failedTargetEntry{signature: injectionFailureSignature(seq, target.URL), at: time.Now()}
	w.mu.Unlock()
}

func (w *sessionWatcher) injectIfMatch(target Target, rawURL, triggerType string) {
	if target.ID == "" {
		return
	}
	w.mu.Lock()
	if prev, ok := w.latestTargets[target.ID]; ok && prev.URL != target.URL {
		w.targetSeq[target.ID]++
	}
	w.latestTargets[target.ID] = target
	seq := w.targetSeq[target.ID]
	w.mu.Unlock()
	w.injectIfMatchSeq(target, rawURL, triggerType, seq)
}

func (w *sessionWatcher) injectIfMatchSeq(target Target, rawURL, triggerType string, expectedSeq uint64) {
	candidate, agentPort := candidateTarget(target, w.cfg)
	if target.ID == "" || !candidate || w.isStopping() {
		return
	}
	if w.skipFailedInjection(target.ID, expectedSeq, target.URL) {
		return
	}

	w.mu.Lock()
	if w.ctx.Err() != nil || w.exiting || w.restarting || w.targetSeq[target.ID] != expectedSeq || w.injectedSet[target.ID] || w.injectionPending[target.ID] {
		w.mu.Unlock()
		return
	}
	injCtx, injCancel := context.WithCancel(w.ctx)
	pending := &pendingInjection{seq: expectedSeq, cancel: injCancel}
	w.injectionPending[target.ID] = true
	w.inFlightInject[target.ID] = pending
	w.mu.Unlock()

	w.wg.Add(1)
	go func() {
		defer w.wg.Done()
		w.executeInjection(injCtx, pending, target, rawURL, triggerType, agentPort)
	}()
}

func (w *sessionWatcher) executeInjection(injCtx context.Context, pending *pendingInjection, target Target, rawURL, triggerType string, agentPort int) {
	defer func() {
		pending.cancel()
		w.mu.Lock()
		delete(w.injectionPending, target.ID)
		if w.inFlightInject[target.ID] == pending {
			delete(w.inFlightInject, target.ID)
		}
		w.mu.Unlock()
	}()

	seq := pending.seq
	var mutated atomic.Bool
	onBeforeMutate := func() {
		mutated.Store(true)
		w.markDirtyTarget(target)
	}

	const maxAttempts = 3
	var lastErr error
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		if injCtx.Err() != nil || w.ctx.Err() != nil || w.isStopping() || !w.isSeqCurrent(target.ID, seq) {
			if mutated.Load() {
				w.restoreMutatedTarget(target, seq, true)
			}
			return
		}
		if !w.isTargetTrusted(injCtx, target, agentPort) {
			if w.isSeqCurrent(target.ID, seq) {
				w.revokeTarget(target, seq)
			}
			return
		}
		res, err := ensureTargetInjectedWithOptions(injCtx, target, w.overlaySource, injectOptions{
			agentPort:      agentPort,
			persistNewDoc:  false,
			onBeforeMutate: onBeforeMutate,
		})
		if res.injected {
			effectiveTarget := target
			if res.liveURL != "" {
				effectiveTarget.URL = res.liveURL
			} else {
				w.mu.Lock()
				if latest, ok := w.latestTargets[target.ID]; ok && latest.ID == target.ID && latest.URL != "" {
					effectiveTarget = latest
				}
				w.mu.Unlock()
			}

			effectiveURL := effectiveTarget.URL
			if effectiveURL == "" {
				effectiveURL = rawURL
			}

			if !w.trustedAfterInjection(target, effectiveTarget, agentPort) {
				w.restoreMutatedTarget(effectiveTarget, seq, true)
				return
			}

			restartingNow := w.isRestarting()
			w.mu.Lock()
			if w.exiting || w.restarting || restartingNow || w.ctx.Err() != nil || injCtx.Err() != nil || w.targetSeq[target.ID] != seq {
				w.mu.Unlock()
				// 顶层页面的实时 URL 读取失败时，缓存的目标信息不足以确认交接时的来源。
				missingLiveURL := agentPort == 0 && res.liveURL == ""
				w.restoreMutatedTarget(effectiveTarget, seq, missingLiveURL)
				return
			}
			w.injectedSet[target.ID] = true
			delete(w.dirtyTargets, target.ID)
			delete(w.pendingRestores, target.ID)
			delete(w.failedTargets, target.ID)
			isTopBridgePage := agentPort == 0 && isTopBridgePageURL(effectiveURL)
			if isTopBridgePage {
				w.knownTopTargets[target.ID] = effectiveTarget
				delete(w.knownOtherTargets, target.ID)
			} else if agentPort != 0 {
				w.knownSubTargets[target.ID] = effectiveTarget
			} else {
				w.knownOtherTargets[target.ID] = effectiveTarget
			}
			w.mu.Unlock()

			if isTopBridgePage {
				w.startBridgeSession(effectiveTarget, seq)
			}
			fmt.Printf("[%s] 捕获到目标页面，成功注入汉化: %s (ID: %s)\n", triggerType, formatTargetLabel(effectiveTarget, effectiveURL, agentPort), target.ID)
			return
		}
		if injCtx.Err() != nil || w.isStopping() || !w.isSeqCurrent(target.ID, seq) {
			if mutated.Load() {
				w.restoreMutatedTarget(target, seq, true)
			}
			return
		}
		if res.permanent {
			if mutated.Load() {
				w.restoreMutatedTarget(target, seq, true)
			}
			w.recordInjectionFailure(target, seq)
			w.warnOnce(target.ID, err)
			return
		}
		lastErr = err
		if attempt < maxAttempts && !waitContext(injCtx, time.Duration(attempt)*200*time.Millisecond) {
			if mutated.Load() {
				w.restoreMutatedTarget(target, seq, true)
			}
			return
		}
	}
	if mutated.Load() {
		w.restoreMutatedTarget(target, seq, true)
	}
	if lastErr != nil && w.ctx.Err() == nil && injCtx.Err() == nil && !w.isStopping() {
		fmt.Printf("[警告] 页面注入失败（已重试 %d 次，后续页面事件或后台巡检将自动补刀）: %v (ID: %s)\n", maxAttempts, lastErr, target.ID)
	}
}

// trustedAfterInjection 在提交注入或向新版监视器交接前复核页面来源与端口归属。
func (w *sessionWatcher) trustedAfterInjection(original, effective Target, agentPort int) bool {
	if candidate, port := candidateTarget(effective, w.cfg); !candidate || port != agentPort {
		return false
	}
	if origin, ok := normalAppPageOrigin(original); ok {
		if liveOrigin, ok := normalAppPageOrigin(effective); !ok || liveOrigin != origin {
			return false
		}
	}
	ctx := w.ctx
	if ctx.Err() != nil && w.isRestarting() {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
	}
	return w.isTargetTrusted(ctx, effective, agentPort) && ctx.Err() == nil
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
			if w.isStopping() {
				return
			}
			w.inspectTargets()
		}
	}
}

func (w *sessionWatcher) inspectTargets() {
	snapEpoch := w.currentEventEpoch()
	targets := checkPortContext(w.ctx, w.cfg.Port)
	w.pruneInactiveTargets(targets, snapEpoch)

	for _, t := range targets {
		w.mu.Lock()
		if w.targetEpoch[t.ID] > snapEpoch {
			w.mu.Unlock()
			continue
		}
		prev, hadPrev := w.latestTargets[t.ID]
		w.latestTargets[t.ID] = t
		if hadPrev && prev.URL != t.URL {
			w.targetSeq[t.ID]++
		}
		seq := w.targetSeq[t.ID]
		_, hasPendingRestore := w.pendingRestores[t.ID]
		alreadyInjected := w.injectedSet[t.ID]
		isPending := w.injectionPending[t.ID] || w.verificationPending[t.ID]
		w.mu.Unlock()

		candidate, agentPort := candidateTarget(t, w.cfg)
		if !candidate {
			w.mu.Lock()
			if w.targetSeq[t.ID] == seq {
				w.cancelInFlightLocked(t.ID)
				revokeSeq := w.targetSeq[t.ID]
				w.mu.Unlock()
				w.revokeTargetAsync(t, revokeSeq)
			} else {
				w.mu.Unlock()
			}
			continue
		}

		// 若上次恢复失败遗留了 pendingRestore 且目标当前仍不可信，继续重试恢复直到确认页面干净。
		if hasPendingRestore && !alreadyInjected && !isPending {
			if !w.isTargetTrusted(w.ctx, t, agentPort) {
				if w.isSeqCurrent(t.ID, seq) {
					w.revokeTargetAsync(t, seq)
				}
				continue
			}
		}

		isTopBridgePage := agentPort == 0 && isTopBridgePageURL(t.URL)
		w.mu.Lock()
		if w.targetSeq[t.ID] != seq {
			w.mu.Unlock()
			continue
		}
		alreadyInjected = w.injectedSet[t.ID]
		isPending = w.injectionPending[t.ID] || w.verificationPending[t.ID]
		needBridge := alreadyInjected && isTopBridgePage && w.bridgeSessions[t.ID] == nil
		w.mu.Unlock()

		if needBridge {
			if w.isTargetTrusted(w.ctx, t, agentPort) {
				if w.isSeqCurrent(t.ID, seq) {
					w.startBridgeSession(t, seq)
				}
			} else {
				w.mu.Lock()
				if w.targetSeq[t.ID] == seq {
					w.cancelInFlightLocked(t.ID)
					revokeSeq := w.targetSeq[t.ID]
					w.mu.Unlock()
					w.revokeTargetAsync(t, revokeSeq)
				} else {
					w.mu.Unlock()
				}
				continue
			}
		}

		if !alreadyInjected && !isPending {
			w.injectIfMatchSeq(t, t.URL, "巡检自愈", seq)
		} else if alreadyInjected && !isPending {
			// 仅在真正派发 verifyInjectedTarget 时登记 verificationPending，避免提前 continue 永久泄漏该标记。
			w.mu.Lock()
			if !w.exiting && !w.restarting && w.injectedSet[t.ID] && !w.injectionPending[t.ID] && !w.verificationPending[t.ID] && w.targetSeq[t.ID] == seq {
				w.verificationPending[t.ID] = true
				w.mu.Unlock()
				w.wg.Add(1)
				go func(target Target, port int, expectedSeq uint64) {
					defer w.wg.Done()
					w.verifyInjectedTarget(target, port, expectedSeq)
				}(t, agentPort, seq)
			} else {
				w.mu.Unlock()
			}
		}
	}
}

func (w *sessionWatcher) verifyInjectedTarget(target Target, agentPort int, expectedSeq uint64) {
	defer func() {
		w.mu.Lock()
		delete(w.verificationPending, target.ID)
		w.mu.Unlock()
	}()
	if w.ctx.Err() != nil || w.isStopping() || !w.isSeqCurrent(target.ID, expectedSeq) {
		return
	}
	if !w.isTargetTrusted(w.ctx, target, agentPort) {
		w.mu.Lock()
		if w.targetSeq[target.ID] != expectedSeq {
			w.mu.Unlock()
			return
		}
		w.cancelInFlightLocked(target.ID)
		revokeSeq := w.targetSeq[target.ID]
		w.mu.Unlock()
		w.revokeTarget(target, revokeSeq)
		return
	}
	fingerprint := overlay.Fingerprint(w.overlaySource)
	if agentPort == swarmFrame {
		fingerprint = overlay.Fingerprint(resources.SwarmOverlayJS)
	}
	if !isTargetInjectedContext(w.ctx, target, fingerprint) {
		w.mu.Lock()
		if w.targetSeq[target.ID] != expectedSeq {
			w.mu.Unlock()
			return
		}
		delete(w.injectedSet, target.ID)
		w.mu.Unlock()
		w.injectIfMatchSeq(target, target.URL, "巡检自愈", expectedSeq)
	}
}

// prepareRevokeLocked 立即吊销桥接与已注入状态，并登记待恢复记录；
// 仅在后续 CDP 恢复明确返回 confirmedClean 时才清除 pendingRestores，防止单次恢复失败丢失清理任务。
func (w *sessionWatcher) prepareRevoke(target Target, expectedSeq uint64, force bool) (sess *bridgeSession, restoreSeq uint64, shouldRestore bool) {
	if target.ID == "" {
		return nil, 0, false
	}
	w.mu.Lock()
	defer w.mu.Unlock()

	curSeq := w.targetSeq[target.ID]
	if !force && curSeq != expectedSeq {
		return nil, 0, false
	}
	_, hasPendingRestore := w.pendingRestores[target.ID]
	tracked := w.injectedSet[target.ID] ||
		w.knownTopTargets[target.ID].ID != "" ||
		w.knownSubTargets[target.ID].ID != "" ||
		w.knownOtherTargets[target.ID].ID != "" ||
		w.dirtyTargets[target.ID].ID != "" ||
		w.bridgeSessions[target.ID] != nil ||
		hasPendingRestore
	if !tracked && !force {
		return nil, 0, false
	}
	delete(w.injectedSet, target.ID)
	delete(w.knownTopTargets, target.ID)
	delete(w.knownSubTargets, target.ID)
	delete(w.knownOtherTargets, target.ID)
	delete(w.dirtyTargets, target.ID)
	delete(w.permanentWarnings, target.ID)
	sess = w.bridgeSessions[target.ID]
	delete(w.bridgeSessions, target.ID)
	if sess != nil {
		sess.revokeAuth()
	}
	w.pendingRestores[target.ID] = pendingRestoreEntry{target: target, seq: curSeq}
	return sess, curSeq, true
}

func (w *sessionWatcher) completeRestoreAttempt(target Target, restoreSeq uint64) bool {
	restoreCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	restored, confirmedClean := restoreTargetViaCDPWithStatus(restoreCtx, target)
	if confirmedClean {
		w.mu.Lock()
		if entry, ok := w.pendingRestores[target.ID]; ok && entry.seq == restoreSeq {
			delete(w.pendingRestores, target.ID)
		}
		w.mu.Unlock()
	}
	return restored
}

func (w *sessionWatcher) revokeTarget(target Target, expectedSeq uint64) {
	sess, restoreSeq, shouldRestore := w.prepareRevoke(target, expectedSeq, false)
	if sess != nil {
		sess.cancel()
	}
	if !shouldRestore {
		return
	}
	w.completeRestoreAttempt(target, restoreSeq)
}

func (w *sessionWatcher) revokeBridgeContextAsync(target Target, sess *bridgeSession, ctxID int64) bool {
	if target.ID == "" || sess == nil || ctxID <= 0 || w.isStopping() {
		return false
	}
	w.mu.Lock()
	if w.exiting || w.restarting || w.bridgeSessions[target.ID] != sess {
		w.mu.Unlock()
		return false
	}
	// 严格遵循 w.mu -> sess.authMu 锁序，原子核对最新文档上下文仍为 ctxID，防止同 URL 刷新时旧检查撤销新上下文桥接。
	sess.authMu.Lock()
	if sess.latestMainCtxID != ctxID {
		sess.authMu.Unlock()
		w.mu.Unlock()
		return false
	}
	sess.authorizedCtxID = 0
	sess.authMu.Unlock()

	curSeq := w.targetSeq[target.ID]
	delete(w.injectedSet, target.ID)
	delete(w.knownTopTargets, target.ID)
	delete(w.knownSubTargets, target.ID)
	delete(w.knownOtherTargets, target.ID)
	delete(w.dirtyTargets, target.ID)
	delete(w.permanentWarnings, target.ID)
	delete(w.bridgeSessions, target.ID)
	w.pendingRestores[target.ID] = pendingRestoreEntry{target: target, seq: curSeq}
	w.mu.Unlock()

	sess.cancel()
	w.wg.Add(1)
	go func() {
		defer w.wg.Done()
		w.completeRestoreAttempt(target, curSeq)
	}()
	return true
}

func (w *sessionWatcher) revokeTargetAsync(target Target, expectedSeq uint64) {
	sess, restoreSeq, shouldRestore := w.prepareRevoke(target, expectedSeq, false)
	if sess != nil {
		sess.cancel()
	}
	if !shouldRestore {
		return
	}
	w.wg.Add(1)
	go func() {
		defer w.wg.Done()
		w.completeRestoreAttempt(target, restoreSeq)
	}()
}

// restoreMutatedTarget 用于已向页面发出修改但在途失信、取消或退出的场景：
// 若当前仍是同一代目标或正在退出，完整撤销状态并恢复 DOM；若更新一代可信目标已接管，则不干扰新目标。
// 仅在非信任校验失败且进程正进入自更新热重启交接时跳过对当前代次可信页面的还原。
func (w *sessionWatcher) restoreMutatedTarget(target Target, origSeq uint64, trustFailed bool) {
	if target.ID == "" {
		return
	}
	restarting := !trustFailed && w.isRestarting()
	w.mu.Lock()
	exiting := w.exiting || (w.ctx.Err() != nil && !restarting)
	curSeq := w.targetSeq[target.ID]
	sameGen := curSeq == origSeq
	if restarting && sameGen {
		// 自更新热重启仅交接给新版监视器，不把未失信的当前可信页面恢复成英文。
		delete(w.dirtyTargets, target.ID)
		w.mu.Unlock()
		return
	}
	newerTrustedActive := !sameGen && (w.injectedSet[target.ID] || w.bridgeSessions[target.ID] != nil)
	if newerTrustedActive && !exiting {
		delete(w.dirtyTargets, target.ID)
		w.mu.Unlock()
		return
	}
	w.mu.Unlock()

	if sameGen || exiting {
		sess, restoreSeq, shouldRestore := w.prepareRevoke(target, curSeq, true)
		if sess != nil {
			sess.cancel()
		}
		if shouldRestore {
			w.completeRestoreAttempt(target, restoreSeq)
		}
		return
	}

	// 新一代导航尚未完成且并非已激活的可信目标：登记待恢复记录并尝试清理旧文档，避免遗留汉化。
	w.mu.Lock()
	delete(w.dirtyTargets, target.ID)
	w.pendingRestores[target.ID] = pendingRestoreEntry{target: target, seq: curSeq}
	w.mu.Unlock()
	w.completeRestoreAttempt(target, curSeq)
}

func (w *sessionWatcher) handleNotification(msg []byte) {
	var notif targetNotification
	if err := json.Unmarshal(msg, &notif); err != nil {
		return
	}

	if notif.Method == "Target.targetDestroyed" {
		if targetID := notif.Params.TargetID; targetID != "" {
			w.mu.Lock()
			w.eventEpoch++
			w.targetEpoch[targetID] = w.eventEpoch
			w.cancelInFlightLocked(targetID)
			delete(w.injectedSet, targetID)
			delete(w.permanentWarnings, targetID)
			delete(w.knownTopTargets, targetID)
			delete(w.knownSubTargets, targetID)
			delete(w.knownOtherTargets, targetID)
			delete(w.dirtyTargets, targetID)
			delete(w.pendingRestores, targetID)
			delete(w.latestTargets, targetID)
			delete(w.failedTargets, targetID)
			delete(w.targetSeq, targetID)
			sess := w.bridgeSessions[targetID]
			delete(w.bridgeSessions, targetID)
			if sess != nil {
				sess.revokeAuth()
			}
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
		candidate, agentPort := candidateTarget(t, w.cfg)

		var cancelledBridge *bridgeSession
		w.mu.Lock()
		w.eventEpoch++
		w.targetEpoch[t.ID] = w.eventEpoch
		prev, hadPrev := w.latestTargets[t.ID]
		w.latestTargets[t.ID] = t
		urlChanged := !hadPrev || prev.URL != t.URL
		if notif.Method == "Target.targetInfoChanged" && urlChanged {
			w.targetSeq[t.ID]++
		}
		seq := w.targetSeq[t.ID]

		if !candidate {
			w.cancelInFlightLocked(t.ID)
			revokeSeq := w.targetSeq[t.ID]
			if sess := w.bridgeSessions[t.ID]; sess != nil {
				sess.revokeAuth()
				cancelledBridge = sess
				delete(w.bridgeSessions, t.ID)
				w.pendingRestores[t.ID] = pendingRestoreEntry{target: t, seq: revokeSeq}
			}
			w.mu.Unlock()
			if cancelledBridge != nil {
				cancelledBridge.cancel()
			}
			w.revokeTargetAsync(t, revokeSeq)
			return
		}

		// 导航切换至 data: 闪屏或不同源时，立即同步吊销旧桥接授权，禁止旧会话在异步核验期间继续响应请求。
		newOrigin := targetOrigin(t)
		originChanged := hadPrev && targetOrigin(prev) != newOrigin
		wasTracked := w.injectedSet[t.ID] ||
			w.knownTopTargets[t.ID].ID != "" ||
			w.knownOtherTargets[t.ID].ID != "" ||
			w.bridgeSessions[t.ID] != nil ||
			w.dirtyTargets[t.ID].ID != ""
		if notif.Method == "Target.targetInfoChanged" && urlChanged {
			if sess := w.bridgeSessions[t.ID]; sess != nil {
				if agentPort != 0 || !isTopBridgePageURL(t.URL) || (sess.origin() != "" && sess.origin() != newOrigin) {
					sess.revokeAuth()
					cancelledBridge = sess
					delete(w.bridgeSessions, t.ID)
				}
			}
			if originChanged {
				delete(w.knownTopTargets, t.ID)
				delete(w.knownOtherTargets, t.ID)
				delete(w.injectedSet, t.ID)
				if wasTracked {
					w.pendingRestores[t.ID] = pendingRestoreEntry{target: t, seq: seq}
				}
			}
		}

		_, hasPendingRestore := w.pendingRestores[t.ID]
		trackedOrPending := w.injectedSet[t.ID] ||
			w.bridgeSessions[t.ID] != nil ||
			cancelledBridge != nil ||
			w.injectionPending[t.ID] ||
			w.dirtyTargets[t.ID].ID != "" ||
			hasPendingRestore
		w.mu.Unlock()

		if cancelledBridge != nil {
			cancelledBridge.cancel()
		}

		if notif.Method == "Target.targetInfoChanged" && trackedOrPending {
			w.wg.Add(1)
			go func(target Target, port int, expectedSeq uint64) {
				defer w.wg.Done()
				if w.skipFailedInjection(target.ID, expectedSeq, target.URL) {
					return
				}
				if !w.isTargetTrusted(w.ctx, target, port) {
					w.mu.Lock()
					if w.targetSeq[target.ID] != expectedSeq {
						w.mu.Unlock()
						return
					}
					w.cancelInFlightLocked(target.ID)
					revokeSeq := w.targetSeq[target.ID]
					w.mu.Unlock()
					w.revokeTarget(target, revokeSeq)
					return
				}
				w.injectIfMatchSeq(target, target.URL, "事件驱动", expectedSeq)
			}(t, agentPort, seq)
			return
		}
		w.injectIfMatchSeq(t, info.URL, "事件驱动", seq)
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

func (w *sessionWatcher) isRestarting() bool {
	w.mu.Lock()
	local := w.restarting
	coord := w.updater
	w.mu.Unlock()
	return local || coord.IsRestarting()
}

func (w *sessionWatcher) isStopping() bool {
	return w.isExiting() || w.isRestarting()
}

type exitRestoreItem struct {
	target Target
	seq    uint64
}

func (w *sessionWatcher) beginExit(callerTargetID string) (otherCount, restoredCount int, started bool) {
	w.mu.Lock()
	if w.exiting || w.restarting {
		w.mu.Unlock()
		return 0, 0, false
	}
	w.exiting = true
	for id, pending := range w.inFlightInject {
		if pending != nil {
			pending.cancel()
		}
		delete(w.inFlightInject, id)
	}
	var cancelledBridges []*bridgeSession
	for id, sess := range w.bridgeSessions {
		if id == callerTargetID {
			continue
		}
		delete(w.bridgeSessions, id)
		if sess != nil {
			sess.revokeAuth()
			cancelledBridges = append(cancelledBridges, sess)
		}
	}

	handled := make(map[string]bool)
	if callerTargetID != "" {
		handled[callerTargetID] = true
		delete(w.dirtyTargets, callerTargetID)
		delete(w.pendingRestores, callerTargetID)
	}

	recordExitItem := func(t Target) exitRestoreItem {
		seq := w.targetSeq[t.ID]
		w.pendingRestores[t.ID] = pendingRestoreEntry{target: t, seq: seq}
		delete(w.dirtyTargets, t.ID)
		return exitRestoreItem{target: t, seq: seq}
	}

	var others []exitRestoreItem
	for id, t := range w.knownTopTargets {
		if handled[id] {
			continue
		}
		handled[id] = true
		others = append(others, recordExitItem(t))
	}
	var subs []exitRestoreItem
	for id, t := range w.knownSubTargets {
		if handled[id] {
			continue
		}
		handled[id] = true
		subs = append(subs, recordExitItem(t))
	}
	var extras []exitRestoreItem
	for id, t := range w.knownOtherTargets {
		if handled[id] {
			continue
		}
		handled[id] = true
		extras = append(extras, recordExitItem(t))
	}
	// 包含已发出文档修改但在途尚未确认的闪屏页与子帧，避免退出时漏恢复。
	for id, t := range w.dirtyTargets {
		if handled[id] {
			continue
		}
		handled[id] = true
		extras = append(extras, recordExitItem(t))
	}
	for id, entry := range w.pendingRestores {
		if handled[id] {
			continue
		}
		handled[id] = true
		extras = append(extras, exitRestoreItem{target: entry.target, seq: entry.seq})
	}
	w.mu.Unlock()

	for _, sess := range cancelledBridges {
		sess.cancel()
	}

	restoreCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	restored := 0
	failedExtras := 0
	var restoreMu sync.Mutex
	var wg sync.WaitGroup

	runRestore := func(item exitRestoreItem, countRestored bool) {
		defer wg.Done()
		var ok, confirmedClean bool
		for attempt := 1; attempt <= 3; attempt++ {
			ok, confirmedClean = restoreTargetViaCDPWithStatus(restoreCtx, item.target)
			if confirmedClean {
				break
			}
			if attempt < 3 && !waitContext(restoreCtx, time.Duration(attempt)*150*time.Millisecond) {
				break
			}
		}
		if confirmedClean {
			w.mu.Lock()
			if entry, exists := w.pendingRestores[item.target.ID]; exists && entry.seq == item.seq {
				delete(w.pendingRestores, item.target.ID)
			}
			w.mu.Unlock()
		}
		if countRestored {
			if ok {
				restoreMu.Lock()
				restored++
				restoreMu.Unlock()
			}
			return
		}
		if !confirmedClean {
			restoreMu.Lock()
			failedExtras++
			restoreMu.Unlock()
		}
	}

	for _, item := range others {
		wg.Add(1)
		go runRestore(item, true)
	}
	for _, item := range subs {
		wg.Add(1)
		go runRestore(item, false)
	}
	for _, item := range extras {
		wg.Add(1)
		go runRestore(item, false)
	}
	wg.Wait()
	return len(others) + failedExtras, restored, true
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

func (w *sessionWatcher) beginRestart(exePath string) bool {
	w.mu.Lock()
	if w.exiting || w.restarting {
		w.mu.Unlock()
		return false
	}
	w.restarting = true
	w.restartExe = exePath
	coord := w.updater
	for id, pending := range w.inFlightInject {
		if pending != nil {
			pending.cancel()
		}
		delete(w.inFlightInject, id)
	}
	w.mu.Unlock()
	coord.MarkRestarting(exePath)
	w.cancel()
	w.closeBrowserConn()
	return true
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
	if w.isStopping() {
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
	committedExe := coord.committedExe
	committedVer := coord.version
	initialStage := "downloading"
	coord.running = true
	if committedExe != "" {
		initialStage = "restarting"
		coord.stage = "restarting"
	} else {
		coord.stage = "downloading"
		coord.version = ""
	}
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
		var exePath, latestVer string
		if committedExe != "" {
			exePath = committedExe
			latestVer = committedVer
		} else {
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
			exePath = res.ExecutablePath
			latestVer = res.LatestVersion
		}

		ackCh := make(chan struct{})
		coord.mu.Lock()
		coord.stage = "restarting"
		if latestVer != "" {
			coord.version = latestVer
		}
		coord.committedExe = exePath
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
		// 若等待期间当前窗口被用户主动退出或外部进程已收到终止信号，则保留已提交的新版本路径并明确置为终态，
		// 避免协调器永久卡在 running=true/restarting，让其他窗口或下次启动可安全接手，也不会在 Ctrl+C 后误拉起新进程。
		var restartErr string
		switch {
		case w.parentCtx != nil && w.parentCtx.Err() != nil:
			restartErr = "新版程序文件已替换，但监视进程已中止；下次启动将自动使用新版本"
		case !w.beginRestart(exePath) && w.isExiting():
			restartErr = "新版程序文件已替换，但当前窗口已退出汉化监视；重新点击更新或重启程序即可启用新版本"
		default:
			return
		}
		coord.mu.Lock()
		coord.running = false
		coord.stage = "error"
		coord.errMsg = restartErr
		coord.restartingAck = nil
		coord.restartingAcked = false
		coord.mu.Unlock()
	}()

	return bridgeResponse{OK: true, UpdateState: initialStage, LatestVersion: committedVer}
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

func extractMainFrameID(resp map[string]interface{}) string {
	result, _ := resp["result"].(map[string]interface{})
	frameTree, _ := result["frameTree"].(map[string]interface{})
	frame, _ := frameTree["frame"].(map[string]interface{})
	id, _ := frame["id"].(string)
	return id
}

func readContextHref(ctx context.Context, bc *bridgeConn, ctxID int64) (string, error) {
	resp, err := bc.call(ctx, "Runtime.evaluate", map[string]interface{}{
		"contextId":     ctxID,
		"expression":    "typeof location !== 'undefined' && typeof location.href === 'string' ? location.href : ''",
		"returnByValue": true,
	})
	if err != nil {
		return "", err
	}
	result, _ := resp["result"].(map[string]interface{})
	valObj, _ := result["result"].(map[string]interface{})
	href, _ := valObj["value"].(string)
	return strings.TrimSpace(href), nil
}

func (w *sessionWatcher) startBridgeSession(target Target, expectedSeq uint64) {
	if target.ID == "" || target.WebSocketDebuggerURL == "" || !isTopBridgePageURL(target.URL) || w.isStopping() {
		return
	}
	w.mu.Lock()
	if w.ctx.Err() != nil || w.exiting || w.restarting || !w.injectedSet[target.ID] || w.bridgeSessions[target.ID] != nil {
		w.mu.Unlock()
		return
	}
	if w.targetSeq[target.ID] != expectedSeq {
		w.mu.Unlock()
		return
	}
	sessCtx, sessCancel := context.WithCancel(w.ctx)
	sess := &bridgeSession{
		cancel:           sessCancel,
		authorizedOrigin: targetOrigin(target),
	}
	w.bridgeSessions[target.ID] = sess
	w.mu.Unlock()

	w.wg.Add(1)
	go func() {
		defer w.wg.Done()
		defer func() {
			sess.revokeAuth()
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
		ctxReadyCh := make(chan int64, 1)
		signalMainCtx := func(ctxID int64) {
			select {
			case <-ctxReadyCh:
			default:
			}
			select {
			case ctxReadyCh <- ctxID:
			default:
			}
		}

		go func() {
			defer close(readDone)
			bc.readLoop(bridgeEventHandlers{
				onBinding: func(payload string, reqCtxID int64) {
					// 仅接受来自当前已核验顶层文档 executionContextId 的桥接调用，拦截旧文档、iframe 或未核验导航。
					if !sess.isAuthorized(reqCtxID) {
						return
					}
					select {
					case actionSem <- struct{}{}:
					default:
						return
					}
					actionWG.Add(1)
					go func() {
						defer actionWG.Done()
						defer func() { <-actionSem }()
						if !sess.isAuthorized(reqCtxID) {
							return
						}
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
						if resp.Action == "exitInjection" && resp.OK {
							// beginExit 已启动退出并停止巡检，无论调用页面期间是否刷新导致上下文失权，都必须保证结束监视器。
							defer w.finishExit()
						}
						if reqID == "" || !sess.isAuthorized(reqCtxID) {
							return
						}
						respBytes, err := json.Marshal(resp)
						if err != nil {
							return
						}
						expr := fmt.Sprintf("window.__antigravityHansBridgeResolve && window.__antigravityHansBridgeResolve(%s, %s)", marshalJSString(reqID), string(respBytes))
						_, _ = bc.call(sessCtx, "Runtime.evaluate", map[string]interface{}{
							"contextId":    reqCtxID,
							"expression":   expr,
							"awaitPromise": false,
						})
					}()
				},
				onContextCreated: func(ctxID int64, frameID string, isDefault bool, _ string) {
					mainID := sess.mainFrame()
					if !isDefault || mainID == "" || frameID != mainID {
						return
					}
					sess.noteMainContextCreated(ctxID)
					signalMainCtx(ctxID)
				},
				onContextDestroyed: func(ctxID int64) {
					sess.noteContextDestroyed(ctxID)
				},
				onContextsCleared: func() {
					sess.clearContexts()
				},
				onFrameNavigated: func(frameID string, _ string) {
					if mainID := sess.mainFrame(); mainID != "" && frameID == mainID {
						sess.revokeAuth()
					}
				},
			})
		}()
		defer func() {
			_ = conn.Close()
			<-readDone
			actionWG.Wait()
		}()

		_, _ = bc.call(sessCtx, "Page.enable", nil)
		removeNativeI18n := registerNativeI18nOnNewDoc(sessCtx, bc, target)
		defer removeNativeI18n()
		frameResp, err := bc.call(sessCtx, "Page.getFrameTree", nil)
		if err != nil {
			return
		}
		mainFrameID := extractMainFrameID(frameResp)
		if mainFrameID == "" {
			return
		}
		sess.setMainFrameID(mainFrameID)

		if _, err := bc.call(sessCtx, "Runtime.enable", nil); err != nil {
			return
		}

		revokeIfCurrent := func(ctxID int64, liveTarget Target) bool {
			if sessCtx.Err() != nil {
				return false
			}
			// 原子核对 session + latestMainCtxID；若同 URL 刷新已切入更新上下文则返回 true 保留会话以继续授权新上下文。
			if !w.revokeBridgeContextAsync(liveTarget, sess, ctxID) {
				return sessCtx.Err() == nil && !w.isStopping() && !sess.isLatestMain(ctxID)
			}
			return false
		}

		authorizeContext := func(ctxID int64) bool {
			sess.revokeAuth()
			if ctxID <= 0 || sessCtx.Err() != nil || w.isStopping() {
				return false
			}
			if !sess.isLatestMain(ctxID) {
				return true
			}
			liveURL, err := readContextHref(sessCtx, bc, ctxID)
			if err != nil {
				return !sess.isLatestMain(ctxID) && sessCtx.Err() == nil && !w.isStopping()
			}
			if !isTopBridgePageURL(liveURL) {
				return false
			}
			liveTarget := target
			liveTarget.URL = liveURL
			cand, agentPort := candidateTarget(liveTarget, w.cfg)
			if !cand || agentPort != 0 {
				return revokeIfCurrent(ctxID, liveTarget)
			}
			if !w.isTargetTrusted(sessCtx, liveTarget, 0) {
				return revokeIfCurrent(ctxID, liveTarget)
			}
			// 刷新产生新文档上下文时，在新上下文通过归属核验后再注入汉化脚本，不依赖跨会话的持久注册。
			if ok, err := injectOverlayInContext(sessCtx, bc, liveTarget, ctxID, w.overlaySource, func() {
				w.markDirtyTarget(liveTarget)
			}); err != nil || !ok {
				return !sess.isLatestMain(ctxID) && sessCtx.Err() == nil && !w.isStopping()
			}
			if !sess.isLatestMain(ctxID) {
				return sessCtx.Err() == nil && !w.isStopping()
			}
			if sessCtx.Err() != nil || w.isStopping() || !w.isTargetTrusted(sessCtx, liveTarget, 0) {
				return revokeIfCurrent(ctxID, liveTarget)
			}
			if _, err := bc.call(sessCtx, "Runtime.addBinding", map[string]interface{}{
				"name":               bridgeBindingName,
				"executionContextId": ctxID,
			}); err != nil {
				return !sess.isLatestMain(ctxID) && sessCtx.Err() == nil && !w.isStopping()
			}

			w.mu.Lock()
			if w.exiting || w.restarting || sessCtx.Err() != nil || w.bridgeSessions[target.ID] != sess {
				w.mu.Unlock()
				return false
			}
			if !sess.setAuthorized(ctxID, targetOrigin(liveTarget)) {
				w.mu.Unlock()
				return sessCtx.Err() == nil && !w.isStopping()
			}
			w.injectedSet[target.ID] = true
			w.knownTopTargets[target.ID] = liveTarget
			delete(w.dirtyTargets, target.ID)
			delete(w.pendingRestores, target.ID)
			w.mu.Unlock()

			initExpr := fmt.Sprintf(
				"window.__antigravityHansEntryPos = %s; window.__antigravityHansBridgeAvailable = true; window.__antigravityHansVersion = %s; window.__antigravityHansMode = 'dynamic'; window.dispatchEvent(new CustomEvent('antigravity-hans-bridge-ready'));",
				marshalJSString(deps.loadEntryPosition()), marshalJSString(w.version),
			)
			_, _ = bc.call(sessCtx, "Runtime.evaluate", map[string]interface{}{
				"contextId":    ctxID,
				"expression":   initExpr,
				"awaitPromise": false,
			})
			return true
		}

		// 统一消费 Runtime.enable 回放及后续刷新排入 ctxReadyCh 的顶层上下文，避免初始分支提前取走新上下文通知。
		for {
			select {
			case <-readDone:
				return
			case <-sessCtx.Done():
				return
			case ctxID := <-ctxReadyCh:
				if ctxID > 0 && !sess.isAuthorized(ctxID) {
					if !authorizeContext(ctxID) {
						return
					}
				}
			}
		}
	}()
}
