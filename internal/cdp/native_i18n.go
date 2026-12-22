package cdp

import (
	"context"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

const nativeI18nEnv = "AGY_HANS_NATIVE_I18N"
const hansLangPrefKey = "antigravityHansLang"

// isNativeI18nEnabled 判断是否启用普通版原生中文重定向模式。
// 默认开启；设置 AGY_HANS_NATIVE_I18N=0 可回退为纯 Overlay 模式。
func isNativeI18nEnabled() bool {
	return strings.TrimSpace(os.Getenv(nativeI18nEnv)) != "0"
}

// nativeI18nRedirectScript 生成带 origin 二次校验的幂等 fetch 重定向前置脚本。
// 仅在中文模式下将同源 /i18n/en.json 重定向至 /i18n/zh-CN.json；失败时自动回退至原始英文请求。
func nativeI18nRedirectScript(origin string) string {
	return "(() => {\n" +
		"  if (location.origin !== " + strconv.Quote(origin) + ") return;\n" +
		"  if (window.__antigravityHansNativeI18nInstalled) return;\n" +
		"  if (typeof window.fetch !== 'function') return;\n" +
		"  window.__antigravityHansNativeI18nInstalled = true;\n" +
		"  const origFetch = window.fetch.bind(window);\n" +
		"  window.fetch = function(input, init) {\n" +
		"    try {\n" +
		"      if (window.localStorage?.getItem(" + strconv.Quote(hansLangPrefKey) + ") === 'en') return origFetch(input, init);\n" +
		"      const rawUrl = typeof input === 'string' ? input : (input && input.url) || '';\n" +
		"      const parsed = new URL(rawUrl, document.baseURI);\n" +
		"      if (parsed.origin === location.origin && parsed.pathname.endsWith('/i18n/en.json')) {\n" +
		"        const zhUrl = new URL(parsed.href);\n" +
		"        zhUrl.pathname = parsed.pathname.slice(0, -'/i18n/en.json'.length) + '/i18n/zh-CN.json';\n" +
		"        const next = typeof input === 'string' ? zhUrl.pathname + zhUrl.search : new Request(zhUrl.href, input);\n" +
		"        return origFetch(next, init).then((res) => (res && res.ok ? res : origFetch(input, init)), () => origFetch(input, init));\n" +
		"      }\n" +
		"    } catch {}\n" +
		"    return origFetch(input, init);\n" +
		"  };\n" +
		"})()"
}

// registerNativeI18nOnNewDoc 在监视器长连接上注册新文档前置脚本，确保冷启动与刷新早于 /i18n/en.json 请求生效。
// 返回撤销函数，供长连接结束时清理注册，避免跨会话残留。
func registerNativeI18nOnNewDoc(ctx context.Context, bc *bridgeConn, target Target) func() {
	if bc == nil || !isNativeI18nEnabled() {
		return func() {}
	}
	normalOrigin, ok := normalAppPageOrigin(target)
	if !ok || normalOrigin == "" {
		return func() {}
	}
	resp, err := bc.call(ctx, "Page.addScriptToEvaluateOnNewDocument", map[string]interface{}{
		"source": nativeI18nRedirectScript(normalOrigin),
	})
	if err != nil {
		return func() {}
	}
	id, _ := extractNewDocScriptIdentifier(resp)
	if id == "" {
		return func() {}
	}
	fmt.Printf("[原生 i18n] 已注册 zh-CN 语言包重定向: %s (ID: %s)\n", normalOrigin, target.ID)
	return func() {
		rmCtx, cancel := context.WithTimeout(context.Background(), 1*time.Second)
		defer cancel()
		_, _ = bc.call(rmCtx, "Page.removeScriptToEvaluateOnNewDocument", map[string]interface{}{
			"identifier": id,
		})
	}
}

func extractNewDocScriptIdentifier(resp map[string]interface{}) (string, bool) {
	if resp == nil {
		return "", false
	}
	result, ok := resp["result"].(map[string]interface{})
	if !ok {
		return "", false
	}
	id, ok := result["identifier"].(string)
	return id, ok && id != ""
}
