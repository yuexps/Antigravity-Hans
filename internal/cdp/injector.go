package cdp

import (
	"context"
	"fmt"
	"net/url"
	"path"
	"strconv"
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

func readNewDocScriptIDsOnConn(conn *websocket.Conn) []string {
	resp, err := cdpCallTimeout(conn, "Runtime.evaluate", map[string]interface{}{
		"expression":    "Array.isArray(window.__antigravityZhNewDocScripts) ? window.__antigravityZhNewDocScripts.filter(function(x){ return typeof x === 'string' && x; }) : []",
		"returnByValue": true,
	}, 2*time.Second)
	if err != nil {
		return nil
	}
	result, ok := resp["result"].(map[string]interface{})
	if !ok {
		return nil
	}
	valObj, ok := result["result"].(map[string]interface{})
	if !ok {
		return nil
	}
	rawList, ok := valObj["value"].([]interface{})
	if !ok || len(rawList) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(rawList))
	ids := make([]string, 0, len(rawList))
	for _, item := range rawList {
		if id, ok := item.(string); ok && id != "" && !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	return ids
}

func mergeScriptIDs(existing []string, additions ...string) []string {
	seen := make(map[string]bool, len(existing)+len(additions))
	out := make([]string, 0, len(existing)+len(additions))
	for _, id := range existing {
		if id != "" && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	for _, id := range additions {
		if id != "" && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

// EnsureTargetInjected 在单条 WebSocket 连接中完成检测、脚本注入与复核。
func EnsureTargetInjected(target Target, overlaySource string) (bool, bool, error) {
	injected, permanent, _, err := ensureTargetInjectedContext(context.Background(), target, overlaySource, 0)
	return injected, permanent, err
}

func ensureTargetInjected(target Target, overlaySource string, agentPort int) (bool, bool, error) {
	injected, permanent, _, err := ensureTargetInjectedContext(context.Background(), target, overlaySource, agentPort)
	return injected, permanent, err
}

func ensureTargetInjectedContext(ctx context.Context, target Target, overlaySource string, agentPort int) (bool, bool, []string, error) {
	var agentRoute string
	var swarmHost string
	var normalOrigin string
	if agentPort == swarmFrame {
		var err error
		swarmHost, err = swarmBoardHostForTarget(target)
		if err != nil {
			return false, true, nil, err
		}
		overlaySource = resources.SwarmOverlayJS
	} else if agentPort != 0 {
		port, ok := ideAgentFramePort(target)
		if !ok || port != agentPort {
			return false, true, nil, fmt.Errorf("IDE 内嵌页面地址校验失败")
		}
		u, _ := url.Parse(target.URL)
		agentRoute = u.Path
	} else {
		normalOrigin, _ = normalAppPageOrigin(target)
	}
	if target.WebSocketDebuggerURL == "" {
		return false, true, nil, fmt.Errorf("webSocketDebuggerUrl 为空")
	}

	conn, resp, err := dialCDPContext(ctx, target.WebSocketDebuggerURL, target.DebugPort)
	if err != nil {
		isPermanent := (resp != nil && (resp.StatusCode == 404 || resp.StatusCode == 500)) ||
			strings.Contains(err.Error(), "refused") || strings.Contains(err.Error(), "No such target")
		return false, isPermanent, nil, fmt.Errorf("连接 WebSocket 失败: %w", err)
	}
	defer conn.Close()
	stopClose := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stopClose()

	fingerprint := overlay.Fingerprint(overlaySource)
	if injected, err := checkTargetInjectedOnConn(conn, fingerprint); err == nil && injected {
		var existingIDs []string
		if agentPort == 0 {
			existingIDs = readNewDocScriptIDsOnConn(conn)
		}
		return true, false, existingIDs, nil
	}

	if isLegacy, err := rejectLegacyOverlay(conn); err != nil {
		return false, isLegacy, nil, err
	}

	var scriptID string
	isDataPage := strings.HasPrefix(strings.ToLower(strings.TrimSpace(target.URL)), "data:")
	injectionSource := buildInjectionSource(overlaySource, fingerprint, agentPort, swarmHost, agentRoute, normalOrigin)
	if agentPort == 0 && !isDataPage {
		_, _ = cdpCall(conn, "Page.enable", nil)
		addResp, err := cdpCall(conn, "Page.addScriptToEvaluateOnNewDocument", map[string]interface{}{
			"source": injectionSource,
		})
		if err != nil {
			return false, false, nil, fmt.Errorf("监听页面刷新失败: %w", err)
		}
		if result, ok := addResp["result"].(map[string]interface{}); ok {
			if id, ok := result["identifier"].(string); ok {
				scriptID = id
			}
		}
	}

	evalSource := injectionSource
	if scriptID != "" {
		evalSource += "\n;(() => { if (window.__antigravityZhPatchInstalled === true) { const ids = Array.isArray(window.__antigravityZhNewDocScripts) ? window.__antigravityZhNewDocScripts : []; if (!ids.includes(" +
			strconv.Quote(scriptID) + ")) ids.push(" + strconv.Quote(scriptID) + "); window.__antigravityZhNewDocScripts = ids; } })();"
	}

	rollbackScript := func() []string {
		if scriptID == "" {
			return nil
		}
		if _, remErr := cdpCallTimeout(conn, "Page.removeScriptToEvaluateOnNewDocument", map[string]interface{}{
			"identifier": scriptID,
		}, 2*time.Second); remErr == nil {
			return nil
		}
		return []string{scriptID}
	}

	evalResp, err := cdpCall(conn, "Runtime.evaluate", map[string]interface{}{
		"expression":   evalSource,
		"awaitPromise": false,
	})
	if err != nil {
		return false, false, rollbackScript(), fmt.Errorf("Runtime.evaluate 失败: %w", err)
	}
	if err := cdpResponseError(evalResp, "Runtime.evaluate"); err != nil {
		return false, false, rollbackScript(), err
	}

	verified, _ := checkTargetInjectedOnConn(conn, fingerprint)
	if !verified {
		return false, false, rollbackScript(), fmt.Errorf("注入后页面未确认汉化脚本已安装")
	}

	var scriptIDs []string
	if agentPort == 0 {
		scriptIDs = mergeScriptIDs(readNewDocScriptIDsOnConn(conn), scriptID)
	}
	return true, false, scriptIDs, nil
}

// removeNewDocScriptsViaCDPContext 移除此前通过 Page.addScriptToEvaluateOnNewDocument 注册的脚本（不清理当前文档 DOM）。
func removeNewDocScriptsViaCDPContext(ctx context.Context, target Target, scriptIDs []string) bool {
	if target.WebSocketDebuggerURL == "" || len(scriptIDs) == 0 {
		return false
	}
	conn, _, err := dialCDPContext(ctx, target.WebSocketDebuggerURL, target.DebugPort)
	if err != nil {
		return false
	}
	defer conn.Close()
	stopClose := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stopClose()

	_, _ = cdpCallTimeout(conn, "Page.enable", nil, 2*time.Second)
	removedAny := false
	for _, id := range scriptIDs {
		if id == "" {
			continue
		}
		if _, err := cdpCallTimeout(conn, "Page.removeScriptToEvaluateOnNewDocument", map[string]interface{}{
			"identifier": id,
		}, 2*time.Second); err == nil {
			removedAny = true
		}
	}
	return removedAny
}

// revokeTargetViaCDPContext 移除此前通过 Page.addScriptToEvaluateOnNewDocument 注册的脚本并恢复当前文档原文。
func revokeTargetViaCDPContext(ctx context.Context, target Target, scriptIDs []string) bool {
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

	if len(scriptIDs) > 0 {
		_, _ = cdpCallTimeout(conn, "Page.enable", nil, 2*time.Second)
		for _, id := range scriptIDs {
			if id == "" {
				continue
			}
			_, _ = cdpCallTimeout(conn, "Page.removeScriptToEvaluateOnNewDocument", map[string]interface{}{
				"identifier": id,
			}, 2*time.Second)
		}
	}

	resp, err := cdpCallTimeout(conn, "Runtime.evaluate", map[string]interface{}{
		"expression":    restoreTargetExpression,
		"returnByValue": true,
	}, 3*time.Second)
	if err != nil {
		return false
	}
	if result, ok := resp["result"].(map[string]interface{}); ok {
		if valObj, ok := result["result"].(map[string]interface{}); ok {
			if val, ok := valObj["value"].(bool); ok {
				return val
			}
		}
	}
	return false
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

func buildInjectionSource(overlaySource, fingerprint string, agentPort int, swarmHost, agentRoute, normalOrigin string) string {
	source := fmt.Sprintf("window.__antigravityZhPatchRequestedFingerprint = %q;\n%s", fingerprint, overlaySource)
	if agentPort == swarmFrame {
		return swarmBoardInjectionSource(source, swarmHost)
	}
	if agentPort != 0 {
		return ideAgentInjectionSource(source, agentPort, agentRoute)
	}
	if normalOrigin != "" {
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
