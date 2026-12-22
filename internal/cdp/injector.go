package cdp

import (
	"context"
	"fmt"
	"net/url"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"antigravity-hans/internal/overlay"
	"antigravity-hans/resources"
)

// CheckPort 获取可注入的调试目标列表。
func CheckPort(port int) []Target {
	return checkPortContext(context.Background(), port)
}

func checkPortContext(ctx context.Context, port int) []Target {
	var targets []Target
	if err := readCDPJSONContext(ctx, port, "/json/list", &targets); err != nil {
		return nil
	}

	var result []Target
	for _, t := range targets {
		if validated, err := validateCDPWebSocket(t.WebSocketDebuggerURL, port); !ignoredTargetTypes[t.Type] && err == nil {
			ws, _ := url.Parse(validated)
			if !strings.HasPrefix(ws.Path, "/devtools/page/") || path.Base(ws.Path) != t.ID {
				continue
			}
			t.WebSocketDebuggerURL = validated
			t.DebugPort = port
			result = append(result, t)
		}
	}
	return result
}

func checkTargetInjectedOnConn(conn *websocket.Conn, fingerprint ...string) (bool, error) {
	expression := "window.__antigravityZhPatchInstalled === true && window.__observedDocument === document"
	if len(fingerprint) > 0 {
		expression += fmt.Sprintf(" && window.__antigravityZhPatchFingerprint === %q", fingerprint[0])
	}
	resp, err := cdpCallTimeout(conn, "Runtime.evaluate", map[string]interface{}{
		"expression":    expression,
		"returnByValue": true,
	}, 2*time.Second)
	if err != nil {
		return false, err
	}
	if result, ok := resp["result"].(map[string]interface{}); ok {
		if valObj, ok := result["result"].(map[string]interface{}); ok {
			if val, ok := valObj["value"].(bool); ok {
				return val, nil
			}
		}
	}
	return false, nil
}

type injectOptions struct {
	agentPort      int
	persistNewDoc  bool
	onBeforeMutate func()
}

type injectResult struct {
	injected  bool
	permanent bool
	liveURL   string
}

func readPageHrefOnConn(conn *websocket.Conn) string {
	resp, err := cdpCallTimeout(conn, "Runtime.evaluate", map[string]interface{}{
		"expression":    "typeof location !== 'undefined' && typeof location.href === 'string' ? location.href : ''",
		"returnByValue": true,
	}, 2*time.Second)
	if err != nil {
		return ""
	}
	result, ok := resp["result"].(map[string]interface{})
	if !ok {
		return ""
	}
	valObj, ok := result["result"].(map[string]interface{})
	if !ok {
		return ""
	}
	href, _ := valObj["value"].(string)
	return strings.TrimSpace(href)
}

// EnsureTargetInjected 在单条 WebSocket 连接中完成检测、脚本注入与复核。
func EnsureTargetInjected(target Target, overlaySource string) (bool, bool, error) {
	res, err := ensureTargetInjectedWithOptions(context.Background(), target, overlaySource, injectOptions{persistNewDoc: true})
	return res.injected, res.permanent, err
}

func ensureTargetInjected(target Target, overlaySource string, agentPort int) (bool, bool, error) {
	res, err := ensureTargetInjectedWithOptions(context.Background(), target, overlaySource, injectOptions{agentPort: agentPort})
	return res.injected, res.permanent, err
}

func ensureTargetInjectedWithOptions(ctx context.Context, target Target, overlaySource string, opts injectOptions) (injectResult, error) {
	var agentRoute string
	var swarmHost string
	var normalOrigin string
	agentPort := opts.agentPort
	if agentPort == swarmFrame {
		var err error
		swarmHost, err = swarmBoardHostForTarget(target)
		if err != nil {
			return injectResult{permanent: true}, err
		}
		overlaySource = resources.SwarmOverlayJS
	} else if agentPort != 0 {
		port, ok := ideAgentFramePort(target)
		if !ok || port != agentPort {
			return injectResult{permanent: true}, fmt.Errorf("IDE 内嵌页面地址校验失败")
		}
		u, _ := url.Parse(target.URL)
		agentRoute = u.Path
	} else {
		normalOrigin, _ = normalAppPageOrigin(target)
	}
	if target.WebSocketDebuggerURL == "" {
		return injectResult{permanent: true}, fmt.Errorf("webSocketDebuggerUrl 为空")
	}

	conn, resp, err := dialCDPContext(ctx, target.WebSocketDebuggerURL, target.DebugPort)
	if err != nil {
		isPermanent := (resp != nil && (resp.StatusCode == 404 || resp.StatusCode == 500)) ||
			strings.Contains(err.Error(), "refused") || strings.Contains(err.Error(), "No such target")
		return injectResult{permanent: isPermanent}, fmt.Errorf("连接 WebSocket 失败: %w", err)
	}
	defer conn.Close()
	stopClose := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stopClose()

	fingerprint := overlay.Fingerprint(overlaySource)
	if injected, err := checkTargetInjectedOnConn(conn, fingerprint); err == nil && injected {
		liveURL := ""
		if agentPort == 0 && strings.TrimSpace(target.URL) != "" {
			liveURL = readPageHrefOnConn(conn)
		}
		return injectResult{injected: true, liveURL: liveURL}, nil
	}

	if agentPort == 0 && isChromiumErrorDocument(readPageHrefOnConn(conn)) {
		return injectResult{permanent: true}, fmt.Errorf("页面处于加载失败状态（chrome-error），已跳过注入")
	}

	if isLegacy, err := rejectLegacyOverlay(conn); err != nil {
		return injectResult{permanent: isLegacy}, err
	}

	isDataPage := strings.HasPrefix(strings.ToLower(strings.TrimSpace(target.URL)), "data:")
	injectionSource := buildInjectionSource(overlaySource, fingerprint, agentPort, swarmHost, agentRoute, normalOrigin, isDataPage)
	// 仅在显式允许且非桌面回环/闪屏页的独立单次调用中注册新文档脚本；
	// 监视器长连接改为在新文档执行上下文创建时重新核验再注入，避免跨 CDP 会话遗留不可撤销的注册。
	if opts.persistNewDoc && agentPort == 0 && !isDataPage && normalOrigin == "" {
		_, _ = cdpCall(conn, "Page.enable", nil)
		if _, err := cdpCall(conn, "Page.addScriptToEvaluateOnNewDocument", map[string]interface{}{
			"source": injectionSource,
		}); err != nil {
			return injectResult{}, fmt.Errorf("监听页面刷新失败: %w", err)
		}
	}

	if opts.onBeforeMutate != nil {
		opts.onBeforeMutate()
	}
	evalResp, err := cdpCall(conn, "Runtime.evaluate", map[string]interface{}{
		"expression":   injectionSource,
		"awaitPromise": false,
	})
	if err != nil {
		return injectResult{}, fmt.Errorf("Runtime.evaluate 失败: %w", err)
	}
	if err := cdpResponseError(evalResp, "Runtime.evaluate"); err != nil {
		return injectResult{}, err
	}

	verified, _ := checkTargetInjectedOnConn(conn, fingerprint)
	if !verified {
		return injectResult{}, fmt.Errorf("注入后页面未确认汉化脚本已安装")
	}

	liveURL := ""
	if agentPort == 0 && strings.TrimSpace(target.URL) != "" {
		liveURL = readPageHrefOnConn(conn)
	}
	return injectResult{injected: true, liveURL: liveURL}, nil
}

// injectOverlayInContext 在指定的已核验顶层 executionContextId 中幂等注入汉化脚本（供长连接桥接在页面刷新后复用）。
func injectOverlayInContext(ctx context.Context, bc *bridgeConn, target Target, contextID int64, overlaySource string, onBeforeMutate func()) (bool, error) {
	if bc == nil || contextID <= 0 {
		return false, fmt.Errorf("无效的执行上下文")
	}
	fingerprint := overlay.Fingerprint(overlaySource)
	checkExpr := fmt.Sprintf("window.__antigravityZhPatchInstalled === true && window.__observedDocument === document && window.__antigravityZhPatchFingerprint === %q", fingerprint)
	checkResp, err := bc.call(ctx, "Runtime.evaluate", map[string]interface{}{
		"contextId":     contextID,
		"expression":    checkExpr,
		"returnByValue": true,
	})
	if err != nil {
		return false, err
	}
	if result, ok := checkResp["result"].(map[string]interface{}); ok {
		if valObj, ok := result["result"].(map[string]interface{}); ok {
			if val, ok := valObj["value"].(bool); ok && val {
				return true, nil
			}
		}
	}

	normalOrigin, _ := normalAppPageOrigin(target)
	injectionSource := buildInjectionSource(overlaySource, fingerprint, 0, "", "", normalOrigin, false)
	if onBeforeMutate != nil {
		onBeforeMutate()
	}
	if _, err := bc.call(ctx, "Runtime.evaluate", map[string]interface{}{
		"contextId":    contextID,
		"expression":   injectionSource,
		"awaitPromise": false,
	}); err != nil {
		return false, err
	}
	verifyResp, err := bc.call(ctx, "Runtime.evaluate", map[string]interface{}{
		"contextId":     contextID,
		"expression":    checkExpr,
		"returnByValue": true,
	})
	if err != nil {
		return false, err
	}
	if result, ok := verifyResp["result"].(map[string]interface{}); ok {
		if valObj, ok := result["result"].(map[string]interface{}); ok {
			if val, ok := valObj["value"].(bool); ok && val {
				return true, nil
			}
		}
	}
	return false, fmt.Errorf("上下文 %d 内未确认汉化脚本已安装", contextID)
}

// isChromiumErrorDocument 判断页面是否停留在 Chromium 加载失败页，此状态下注入无法确认且重试无意义。
func isChromiumErrorDocument(href string) bool {
	return strings.HasPrefix(strings.ToLower(strings.TrimSpace(href)), "chrome-error:")
}

func rejectLegacyOverlay(conn *websocket.Conn) (bool, error) {
	legacyResp, legacyErr := cdpCallTimeout(conn, "Runtime.evaluate", map[string]interface{}{
		"expression":    "window.__antigravityZhPatchInstalled === true && window.__observedDocument === document && typeof window.__antigravityZhPatchCleanup !== 'function'",
		"returnByValue": true,
	}, 2*time.Second)
	if legacyErr != nil {
		return false, legacyErr
	}
	if result, ok := legacyResp["result"].(map[string]interface{}); ok {
		if value, ok := result["result"].(map[string]interface{}); ok && value["value"] == true {
			return true, fmt.Errorf("页面仍运行没有清理入口的旧版汉化脚本，请重新加载此窗口以更新词库")
		}
	}
	return false, nil
}

func buildInjectionSource(overlaySource, fingerprint string, agentPort int, swarmHost, agentRoute, normalOrigin string, isDataPage bool) string {
	source := fmt.Sprintf("window.__antigravityZhPatchRequestedFingerprint = %q;\n%s", fingerprint, overlaySource)
	if agentPort == swarmFrame {
		return swarmBoardInjectionSource(source, swarmHost)
	}
	if agentPort != 0 {
		return ideAgentInjectionSource(source, agentPort, agentRoute)
	}
	if isDataPage {
		return dataPageInjectionSource(source)
	}
	if normalOrigin != "" {
		if isNativeI18nEnabled() {
			source = nativeI18nRedirectScript(normalOrigin) + ";\n" + source
		}
		return normalAppInjectionSource(source, normalOrigin)
	}
	return source
}

// IsTargetInjected 检测页面当前文档是否已注入指定版本的汉化补丁。
func IsTargetInjected(target Target, fingerprint ...string) bool {
	return isTargetInjectedContext(context.Background(), target, fingerprint...)
}

func isTargetInjectedContext(ctx context.Context, target Target, fingerprint ...string) bool {
	if target.WebSocketDebuggerURL == "" {
		return false
	}
	conn, _, err := dialCDPContext(ctx, target.WebSocketDebuggerURL, target.DebugPort)
	if err != nil {
		return false
	}
	defer conn.Close()
	stopClose := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stopClose()

	injected, _ := checkTargetInjectedOnConn(conn, fingerprint...)
	return injected
}

// InjectTarget 向目标页面注入脚本并记录已注入状态。
func InjectTarget(target Target, overlaySource string, injectedSet map[string]bool, mu *sync.Mutex) error {
	injected, _, err := EnsureTargetInjected(target, overlaySource)
	if injected && target.ID != "" && mu != nil {
		mu.Lock()
		injectedSet[target.ID] = true
		mu.Unlock()
	}
	return err
}

// WaitForPort 等待调试端口就绪。
func WaitForPort(port int, maxWaitMs int) bool {
	return waitForPortContext(context.Background(), port, maxWaitMs, hasCDPTargets)
}

func hasCDPTargets(ctx context.Context, port int) bool { return len(checkPortContext(ctx, port)) > 0 }

// WaitForPortContext 等待浏览器级调试接口，允许调用方取消。
func WaitForPortContext(ctx context.Context, port int, maxWaitMs int) bool {
	return waitForPortContext(ctx, port, maxWaitMs, func(ctx context.Context, port int) bool {
		_, err := getBrowserWSURLContext(ctx, port)
		return err == nil
	})
}

func waitForPortContext(parent context.Context, port int, maxWaitMs int, ready func(context.Context, int) bool) bool {
	ctx, cancel := context.WithTimeout(parent, time.Duration(maxWaitMs)*time.Millisecond)
	defer cancel()
	for ctx.Err() == nil {
		if ready(ctx, port) {
			return true
		}
		if !waitContext(ctx, 100*time.Millisecond) {
			break
		}
	}
	return false
}
