package cdp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"antigravity-hans/internal/app"
	"antigravity-hans/internal/overlay"
	"antigravity-hans/internal/safeio"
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

type pendingInjection struct {
	cancel context.CancelFunc
}

type persistedNewDocScripts struct {
	Port    int                 `json:"port"`
	Scripts map[string][]string `json:"scripts"`
}

const maxPersistedScriptsSize = 64 << 10

type sessionWatcher struct {
	cfg                 app.Config
	overlaySource       string
	version             string
	configDir           string
	mu                  *sync.Mutex
	ctx                 context.Context
	cancel              context.CancelFunc
	wg                  sync.WaitGroup
	browserConnMu       sync.Mutex
	browserConn         *websocket.Conn
	entryPosMu          sync.Mutex
	scriptStoreMu       sync.Mutex
	exiting             bool
	injectedSet         map[string]bool
	injectionPending    map[string]bool
	inFlightInject      map[string]*pendingInjection
	verificationPending map[string]bool
	permanentWarnings   map[string]bool
	bridgeSessions      map[string]*bridgeSession
	newDocScripts       map[string][]string
	knownTopTargets     map[string]Target
	knownSubTargets     map[string]Target
	knownOtherTargets   map[string]Target
	latestTargets       map[string]Target
	targetSeq           map[string]uint64
	trustNormalPage     func(context.Context, Target, app.Config) bool
	trustIDEFrame       func(context.Context, Target, app.Config, int) bool
}

func newSessionWatcher(parentCtx context.Context, cfg app.Config, overlaySource, version string, injectedSet map[string]bool, mu *sync.Mutex) *sessionWatcher {
	return newSessionWatcherWithConfigDir(parentCtx, cfg, overlaySource, version, injectedSet, mu, "")
}

func newSessionWatcherWithConfigDir(parentCtx context.Context, cfg app.Config, overlaySource, version string, injectedSet map[string]bool, mu *sync.Mutex, configDir string) *sessionWatcher {
	ctx, cancel := context.WithCancel(parentCtx)
	w := &sessionWatcher{
		cfg:                 cfg,
		overlaySource:       overlaySource,
		version:             version,
		configDir:           configDir,
		mu:                  mu,
		ctx:                 ctx,
		cancel:              cancel,
		injectedSet:         injectedSet,
		injectionPending:    make(map[string]bool),
		inFlightInject:      make(map[string]*pendingInjection),
		verificationPending: make(map[string]bool),
		permanentWarnings:   make(map[string]bool),
		bridgeSessions:      make(map[string]*bridgeSession),
		newDocScripts:       make(map[string][]string),
		knownTopTargets:     make(map[string]Target),
		knownSubTargets:     make(map[string]Target),
		knownOtherTargets:   make(map[string]Target),
		latestTargets:       make(map[string]Target),
		targetSeq:           make(map[string]uint64),
		trustNormalPage:     isTrustedNormalAppPageContext,
		trustIDEFrame:       isTrustedIDEAgentFrameContext,
	}
	w.loadPersistedNewDocScripts()
	return w
}

func (w *sessionWatcher) persistedScriptsFile() string {
	name := "new-doc-scripts.json"
	if w.cfg.IsIDE() {
		name = "ide-new-doc-scripts.json"
	}
	return filepath.Join("antigravity-hans", name)
}

func (w *sessionWatcher) loadPersistedNewDocScripts() {
	if w.configDir == "" || w.cfg.Port <= 0 {
		return
	}
	root, err := os.OpenRoot(w.configDir)
	if err != nil {
		return
	}
	defer root.Close()
	data, _, err := safeio.ReadRootRegularFile(root, w.persistedScriptsFile(), maxPersistedScriptsSize)
	if err != nil || len(data) == 0 {
		return
	}
	var stored persistedNewDocScripts
	if err := json.Unmarshal(data, &stored); err != nil || stored.Port != w.cfg.Port || len(stored.Scripts) == 0 {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	for targetID, ids := range stored.Scripts {
		if targetID == "" {
			continue
		}
		if merged := mergeScriptIDs(w.newDocScripts[targetID], ids...); len(merged) > 0 {
			w.newDocScripts[targetID] = merged
		}
	}
}

func (w *sessionWatcher) syncPersistedNewDocScripts() {
	if w.configDir == "" || w.cfg.Port <= 0 {
		return
	}
	w.scriptStoreMu.Lock()
	defer w.scriptStoreMu.Unlock()

	w.mu.Lock()
	snapshot := make(map[string][]string, len(w.newDocScripts))
	for targetID, ids := range w.newDocScripts {
		if targetID != "" && len(ids) > 0 {
			snapshot[targetID] = append([]string(nil), ids...)
		}
	}
	w.mu.Unlock()

	root, err := safeio.OpenOrCreateDirectory(w.configDir)
	if err != nil {
		return
	}
	defer root.Close()
	payload, err := json.Marshal(persistedNewDocScripts{
		Port:    w.cfg.Port,
		Scripts: snapshot,
	})
	if err != nil {
		return
	}
	_ = safeio.WriteRootFileAtomic(root, w.persistedScriptsFile(), payload, 0600)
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

// WatchResult 记录汉化监视是否由页面上的退出操作结束。
type WatchResult struct {
	UserExited bool
}

// WatchContext 维持汉化注入，直到应用断开、用户退出监视或调用方取消。
func WatchContext(ctx context.Context, cfg app.Config, overlaySource, version string, injectedSet map[string]bool, mu *sync.Mutex) WatchResult {
	configDir, _ := os.UserConfigDir()
	w := newSessionWatcherWithConfigDir(ctx, cfg, overlaySource, version, injectedSet, mu, configDir)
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
	return WatchResult{UserExited: w.isExiting()}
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

func (w *sessionWatcher) pruneInactiveTargets(targets []Target) {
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
	scriptsChanged := false
	// 清理重连或漏收事件期间已关闭的幽灵目标，避免退出时误报残留窗口。
	w.mu.Lock()
	for id := range w.knownTopTargets {
		if !active[id] {
			delete(w.knownTopTargets, id)
			delete(w.injectedSet, id)
			delete(w.permanentWarnings, id)
			if len(w.newDocScripts[id]) > 0 {
				scriptsChanged = true
			}
			delete(w.newDocScripts, id)
		}
	}
	for id := range w.knownSubTargets {
		if !active[id] {
			delete(w.knownSubTargets, id)
			delete(w.injectedSet, id)
			delete(w.permanentWarnings, id)
			if len(w.newDocScripts[id]) > 0 {
				scriptsChanged = true
			}
			delete(w.newDocScripts, id)
		}
	}
	for id := range w.knownOtherTargets {
		if !active[id] {
			delete(w.knownOtherTargets, id)
			delete(w.injectedSet, id)
			delete(w.permanentWarnings, id)
			if len(w.newDocScripts[id]) > 0 {
				scriptsChanged = true
			}
			delete(w.newDocScripts, id)
		}
	}
	for id := range w.newDocScripts {
		if !active[id] {
			delete(w.newDocScripts, id)
			scriptsChanged = true
		}
	}
	for id := range w.latestTargets {
		if !active[id] {
			delete(w.latestTargets, id)
			delete(w.targetSeq, id)
		}
	}
	for id, sess := range w.bridgeSessions {
		if !active[id] {
			delete(w.bridgeSessions, id)
			if sess != nil {
				cancelled = append(cancelled, sess)
			}
		}
	}
	w.mu.Unlock()
	for _, sess := range cancelled {
		sess.cancel()
	}
	if scriptsChanged {
		w.syncPersistedNewDocScripts()
	}
}

func (w *sessionWatcher) scanInitial(triggerType string) {
	targets := checkPortContext(w.ctx, w.cfg.Port)
	w.pruneInactiveTargets(targets)
	for _, target := range targets {
		w.mu.Lock()
		w.latestTargets[target.ID] = target
		w.mu.Unlock()
		candidate, _ := candidateTarget(target, w.cfg)
		if !candidate {
			w.revokeTargetAsync(target)
			continue
		}
		w.injectIfMatch(target, target.URL, triggerType)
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

func (w *sessionWatcher) injectIfMatch(target Target, rawURL, triggerType string) {
	candidate, agentPort := candidateTarget(target, w.cfg)
	if target.ID == "" || !candidate {
		return
	}

	w.mu.Lock()
	w.latestTargets[target.ID] = target
	if w.ctx.Err() != nil || w.exiting || w.injectedSet[target.ID] || w.injectionPending[target.ID] {
		w.mu.Unlock()
		return
	}
	seq := w.targetSeq[target.ID]
	injCtx, injCancel := context.WithCancel(w.ctx)
	pending := &pendingInjection{cancel: injCancel}
	w.injectionPending[target.ID] = true
	w.inFlightInject[target.ID] = pending
	w.mu.Unlock()

	w.wg.Add(1)
	go func() {
		defer w.wg.Done()
		w.executeInjection(injCtx, pending, seq, target, rawURL, triggerType, agentPort)
	}()
}

func (w *sessionWatcher) executeInjection(injCtx context.Context, pending *pendingInjection, seq uint64, target Target, rawURL, triggerType string, agentPort int) {
	defer func() {
		pending.cancel()
		w.mu.Lock()
		delete(w.injectionPending, target.ID)
		if w.inFlightInject[target.ID] == pending {
			delete(w.inFlightInject, target.ID)
		}
		w.mu.Unlock()
	}()

	const maxAttempts = 3
	var lastErr error
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		if injCtx.Err() != nil || w.ctx.Err() != nil || w.isExiting() {
			return
		}
		if !w.isTargetTrusted(injCtx, target, agentPort) {
			w.revokeTarget(target)
			return
		}
		injected, isPermanent, scriptIDs, err := ensureTargetInjectedContext(injCtx, target, w.overlaySource, agentPort)
		if len(scriptIDs) > 0 {
			w.mu.Lock()
			changed := w.recordNewDocScriptsLocked(target.ID, scriptIDs...)
			w.mu.Unlock()
			if changed {
				w.syncPersistedNewDocScripts()
			}
		}
		if injected {
			w.mu.Lock()
			exiting := w.exiting || w.ctx.Err() != nil
			cancelled := injCtx.Err() != nil
			curSeq := w.targetSeq[target.ID]
			latest, hasLatest := w.latestTargets[target.ID]
			w.mu.Unlock()

			effectiveTarget := target
			if hasLatest && latest.ID == target.ID && latest.URL != "" {
				effectiveTarget = latest
			}
			effectiveURL := effectiveTarget.URL
			if effectiveURL == "" {
				effectiveURL = rawURL
			}

			stillValid := !exiting && !cancelled
			if stillValid {
				cand, latestAgentPort := candidateTarget(effectiveTarget, w.cfg)
				if !cand || latestAgentPort != agentPort {
					stillValid = false
				} else if curSeq != seq || effectiveTarget.URL != target.URL {
					// 注入在途期间目标发生导航，按最新目标复核源一致性与端口归属，避免向失信页挂接桥接。
					origOrigin, origHasOrigin := normalAppPageOrigin(target)
					newOrigin, newHasOrigin := normalAppPageOrigin(effectiveTarget)
					if agentPort == 0 && origHasOrigin && (!newHasOrigin || newOrigin != origOrigin) {
						stillValid = false
					} else if !w.isTargetTrusted(w.ctx, effectiveTarget, latestAgentPort) {
						stillValid = false
					}
				}
			}

			if !stillValid {
				w.revokeInjectedTarget(effectiveTarget)
				return
			}

			w.mu.Lock()
			if w.exiting || w.ctx.Err() != nil || injCtx.Err() != nil || w.targetSeq[target.ID] != curSeq {
				w.mu.Unlock()
				w.revokeInjectedTarget(effectiveTarget)
				return
			}
			w.injectedSet[target.ID] = true
			isTopBridgePage := agentPort == 0 && !strings.HasPrefix(strings.ToLower(effectiveURL), "data:")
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
				w.startBridgeSession(effectiveTarget)
			}
			fmt.Printf("[%s] 捕获到目标页面，成功注入汉化: %s (ID: %s)\n", triggerType, formatTargetLabel(effectiveTarget, effectiveURL, agentPort), target.ID)
			return
		}
		if injCtx.Err() != nil || w.isExiting() {
			if len(scriptIDs) > 0 {
				w.revokeTarget(target)
			}
			return
		}
		if isPermanent {
			w.warnOnce(target.ID, err)
			return
		}
		lastErr = err
		if attempt < maxAttempts && !waitContext(injCtx, time.Duration(attempt)*200*time.Millisecond) {
			return
		}
	}
	if lastErr != nil && w.ctx.Err() == nil && injCtx.Err() == nil && !w.isExiting() {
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
	w.pruneInactiveTargets(targets)

	for _, t := range targets {
		w.mu.Lock()
		prev, hadPrev := w.latestTargets[t.ID]
		w.latestTargets[t.ID] = t
		if hadPrev && prev.URL != t.URL {
			w.targetSeq[t.ID]++
		}
		w.mu.Unlock()

		candidate, agentPort := candidateTarget(t, w.cfg)
		if !candidate {
			w.mu.Lock()
			w.cancelInFlightLocked(t.ID)
			w.mu.Unlock()
			w.revokeTargetAsync(t)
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
			if w.isTargetTrusted(w.ctx, t, agentPort) {
				w.startBridgeSession(t)
			} else {
				w.mu.Lock()
				w.cancelInFlightLocked(t.ID)
				w.mu.Unlock()
				w.revokeTargetAsync(t)
				continue
			}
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
	if !w.isTargetTrusted(w.ctx, target, agentPort) {
		w.mu.Lock()
		w.cancelInFlightLocked(target.ID)
		w.mu.Unlock()
		w.revokeTarget(target)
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

func (w *sessionWatcher) recordNewDocScriptsLocked(targetID string, scriptIDs ...string) bool {
	if targetID == "" || len(scriptIDs) == 0 {
		return false
	}
	before := len(w.newDocScripts[targetID])
	merged := mergeScriptIDs(w.newDocScripts[targetID], scriptIDs...)
	if len(merged) == before {
		return false
	}
	w.newDocScripts[targetID] = merged
	return true
}

func (w *sessionWatcher) takeTrackedState(targetID string) (sess *bridgeSession, scriptIDs []string, tracked bool) {
	if targetID == "" {
		return nil, nil, false
	}
	w.mu.Lock()
	tracked = w.injectedSet[targetID] ||
		w.knownTopTargets[targetID].ID != "" ||
		w.knownSubTargets[targetID].ID != "" ||
		w.knownOtherTargets[targetID].ID != "" ||
		w.bridgeSessions[targetID] != nil ||
		len(w.newDocScripts[targetID]) > 0
	if !tracked {
		w.mu.Unlock()
		return nil, nil, false
	}
	delete(w.injectedSet, targetID)
	delete(w.knownTopTargets, targetID)
	delete(w.knownSubTargets, targetID)
	delete(w.knownOtherTargets, targetID)
	delete(w.permanentWarnings, targetID)
	sess = w.bridgeSessions[targetID]
	delete(w.bridgeSessions, targetID)
	scriptIDs = w.newDocScripts[targetID]
	delete(w.newDocScripts, targetID)
	w.mu.Unlock()
	if len(scriptIDs) > 0 {
		w.syncPersistedNewDocScripts()
	}
	return sess, scriptIDs, true
}

func (w *sessionWatcher) revokeTarget(target Target) {
	sess, scriptIDs, tracked := w.takeTrackedState(target.ID)
	if !tracked {
		return
	}
	if sess != nil {
		sess.cancel()
	}
	restoreCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	revokeTargetViaCDPContext(restoreCtx, target, scriptIDs)
}

// revokeInjectedTarget 用于刚完成注入但在途失信/退出的场景：无论状态是否已被并发清理，均强制移除脚本并恢复文档。
func (w *sessionWatcher) revokeInjectedTarget(target Target) {
	sess, scriptIDs, _ := w.takeTrackedState(target.ID)
	if sess != nil {
		sess.cancel()
	}
	restoreCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	revokeTargetViaCDPContext(restoreCtx, target, scriptIDs)
}

func (w *sessionWatcher) revokeTargetAsync(target Target) {
	sess, scriptIDs, tracked := w.takeTrackedState(target.ID)
	if !tracked {
		return
	}
	if sess != nil {
		sess.cancel()
	}
	w.wg.Add(1)
	go func() {
		defer w.wg.Done()
		restoreCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		revokeTargetViaCDPContext(restoreCtx, target, scriptIDs)
	}()
}

func (w *sessionWatcher) handleNotification(msg []byte) {
	var notif targetNotification
	if err := json.Unmarshal(msg, &notif); err != nil {
		return
	}

	if notif.Method == "Target.targetDestroyed" {
		if targetID := notif.Params.TargetID; targetID != "" {
			w.mu.Lock()
			w.cancelInFlightLocked(targetID)
			delete(w.injectedSet, targetID)
			delete(w.permanentWarnings, targetID)
			delete(w.knownTopTargets, targetID)
			delete(w.knownSubTargets, targetID)
			delete(w.knownOtherTargets, targetID)
			delete(w.latestTargets, targetID)
			delete(w.targetSeq, targetID)
			hadScripts := len(w.newDocScripts[targetID]) > 0
			delete(w.newDocScripts, targetID)
			sess := w.bridgeSessions[targetID]
			delete(w.bridgeSessions, targetID)
			w.mu.Unlock()
			if sess != nil {
				sess.cancel()
			}
			if hadScripts {
				w.syncPersistedNewDocScripts()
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

		w.mu.Lock()
		prev, hadPrev := w.latestTargets[t.ID]
		w.latestTargets[t.ID] = t
		urlChanged := !hadPrev || prev.URL != t.URL
		if notif.Method == "Target.targetInfoChanged" && urlChanged {
			w.targetSeq[t.ID]++
		}
		if !candidate {
			w.cancelInFlightLocked(t.ID)
			w.mu.Unlock()
			w.revokeTargetAsync(t)
			return
		}
		trackedOrPending := w.injectedSet[t.ID] ||
			w.bridgeSessions[t.ID] != nil ||
			len(w.newDocScripts[t.ID]) > 0 ||
			w.injectionPending[t.ID]
		leftSplash := hadPrev && strings.HasPrefix(strings.ToLower(prev.URL), "data:") && !strings.HasPrefix(strings.ToLower(t.URL), "data:")
		w.mu.Unlock()

		if notif.Method == "Target.targetInfoChanged" && trackedOrPending {
			w.wg.Add(1)
			go func(target Target, port int, clearOldInjected bool) {
				defer w.wg.Done()
				if !w.isTargetTrusted(w.ctx, target, port) {
					w.mu.Lock()
					w.cancelInFlightLocked(target.ID)
					w.mu.Unlock()
					w.revokeTarget(target)
					return
				}
				if clearOldInjected {
					w.mu.Lock()
					delete(w.injectedSet, target.ID)
					delete(w.knownOtherTargets, target.ID)
					w.mu.Unlock()
				}
				w.injectIfMatch(target, target.URL, "事件驱动")
			}(t, agentPort, leftSplash)
			return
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

type exitRevokeItem struct {
	target    Target
	scriptIDs []string
}

func (w *sessionWatcher) resolveTargetLocked(id string) Target {
	if t, ok := w.knownTopTargets[id]; ok && t.WebSocketDebuggerURL != "" {
		return t
	}
	if t, ok := w.knownOtherTargets[id]; ok && t.WebSocketDebuggerURL != "" {
		return t
	}
	if t, ok := w.knownSubTargets[id]; ok && t.WebSocketDebuggerURL != "" {
		return t
	}
	if t, ok := w.latestTargets[id]; ok && t.WebSocketDebuggerURL != "" {
		return t
	}
	if w.cfg.Port > 0 && id != "" {
		return Target{
			ID:                   id,
			WebSocketDebuggerURL: fmt.Sprintf("ws://127.0.0.1:%d/devtools/page/%s", w.cfg.Port, id),
			DebugPort:            w.cfg.Port,
		}
	}
	return Target{ID: id}
}

func (w *sessionWatcher) beginExit(callerTargetID string) (otherCount, restoredCount int, started bool) {
	w.mu.Lock()
	if w.exiting {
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

	popScripts := func(id string) []string {
		ids := w.newDocScripts[id]
		delete(w.newDocScripts, id)
		return ids
	}

	var callerItem *exitRevokeItem
	if callerTargetID != "" {
		if ids := popScripts(callerTargetID); len(ids) > 0 {
			callerItem = &exitRevokeItem{
				target:    w.resolveTargetLocked(callerTargetID),
				scriptIDs: ids,
			}
		}
	}

	handled := make(map[string]bool)
	if callerTargetID != "" {
		handled[callerTargetID] = true
	}

	var others []exitRevokeItem
	for id, t := range w.knownTopTargets {
		if id != callerTargetID {
			handled[id] = true
			others = append(others, exitRevokeItem{target: t, scriptIDs: popScripts(id)})
		}
	}
	var subs []exitRevokeItem
	for id, t := range w.knownSubTargets {
		handled[id] = true
		subs = append(subs, exitRevokeItem{target: t, scriptIDs: popScripts(id)})
	}
	var extras []exitRevokeItem
	for id, t := range w.knownOtherTargets {
		if handled[id] {
			continue
		}
		handled[id] = true
		extras = append(extras, exitRevokeItem{target: t, scriptIDs: popScripts(id)})
	}
	for id, ids := range w.newDocScripts {
		if handled[id] || len(ids) == 0 {
			delete(w.newDocScripts, id)
			continue
		}
		handled[id] = true
		extras = append(extras, exitRevokeItem{target: w.resolveTargetLocked(id), scriptIDs: ids})
		delete(w.newDocScripts, id)
	}
	hadPersistedScripts := callerItem != nil || len(others) > 0 || len(subs) > 0 || len(extras) > 0
	w.mu.Unlock()

	if hadPersistedScripts {
		w.syncPersistedNewDocScripts()
	}

	restoreCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	restored := 0
	var restoreMu sync.Mutex
	var wg sync.WaitGroup

	// 调用退出动作的当前窗口由前端自行还原 DOM，但仍需由后端移除其持久新文档脚本，避免刷新复活。
	if callerItem != nil {
		wg.Add(1)
		go func(item exitRevokeItem) {
			defer wg.Done()
			removeNewDocScriptsViaCDPContext(restoreCtx, item.target, item.scriptIDs)
		}(*callerItem)
	}
	for _, item := range others {
		wg.Add(1)
		go func(it exitRevokeItem) {
			defer wg.Done()
			if revokeTargetViaCDPContext(restoreCtx, it.target, it.scriptIDs) {
				restoreMu.Lock()
				restored++
				restoreMu.Unlock()
			}
		}(item)
	}
	// 同步恢复所有已注入的 IDE 智能体、Swarm 子帧以及闪屏页等其他已登记目标，避免残留中文或刷新复活。
	for _, item := range subs {
		wg.Add(1)
		go func(it exitRevokeItem) {
			defer wg.Done()
			revokeTargetViaCDPContext(restoreCtx, it.target, it.scriptIDs)
		}(item)
	}
	for _, item := range extras {
		wg.Add(1)
		go func(it exitRevokeItem) {
			defer wg.Done()
			revokeTargetViaCDPContext(restoreCtx, it.target, it.scriptIDs)
		}(item)
	}
	wg.Wait()
	return len(others), restored, true
}

func (w *sessionWatcher) finishExit() {
	w.cancel()
	w.closeBrowserConn()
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
	if w.ctx.Err() != nil || w.exiting || !w.injectedSet[target.ID] || w.bridgeSessions[target.ID] != nil {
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
		deps := defaultBridgeDeps(w.cfg, w.version, w.beginExit)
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
