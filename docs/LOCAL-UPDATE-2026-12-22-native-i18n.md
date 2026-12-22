# 2.42.0 普通版默认启用官方原生中文重定向

Windows x64 桌面版 `2.42.0`（与 IDE `2.10.0` / VS Code `1.107.0` 对照），对应提交 `149a62c`。

## 背景核查

- **Antigravity 普通版**：`%LOCALAPPDATA%\Programs\antigravity\resources\bin\language_server.exe` 内嵌 12.85 MB 静态资源 ZIP（579 个文件），包含 30 个官方 `i18n/*.json`。其中 `i18n/zh-CN.json` 共 7,311 条（与 `en.json` 不同的 7,066 条，含中文字符 7,003 条，约 128 条明显未翻英文）。前端受实验开关 `enable-i18n` 控制（默认关闭），本地 HTTP 服务直接返回 `/i18n/zh-CN.json`（HTTP 200）。
- **Antigravity IDE**：未打包 `language_server.exe` 及上述 `i18n/*.json`，核心 JS 中无 `chrome.i18n` / `i18n/` 调用，仍沿用 VS Code NLS 与现有补丁/Overlay 方案。

## 改动范围

- **普通版默认启用原生中文重定向**：新增 `internal/cdp/native_i18n.go` 与 `native_i18n_test.go`，默认将同源 `/i18n/en.json`（保留查询参数）重定向至 `/i18n/zh-CN.json`；设置环境变量 `AGY_HANS_NATIVE_I18N=0` 可一键回退至纯 Overlay 模式。
- **安全与生命周期**：脚本含 `location.origin` 二次校验、幂等守卫、非 `2xx`/网络失败自动回退原始英文请求；在 `internal/cdp/injector.go` 的 `buildInjectionSource` 中内联前置注入，并在 `internal/cdp/watcher.go` 长连接启动时注册 `Page.addScriptToEvaluateOnNewDocument`、退出时调用 `Page.removeScriptToEvaluateOnNewDocument` 撤销，避免跨会话残留。
- **可观测日志**：成功注册前置脚本时输出 `[原生 i18n] 已注册 zh-CN 语言包重定向: <origin> (ID: <targetID>)`。
- **中英切换衔接**：`resources/src/runtime/engine.js` 的 `setLang` 在 `window.__antigravityHansNativeI18nInstalled === true` 时自动执行 `window.location.reload()`；重定向脚本读取 `localStorage.antigravityHansLang === 'en'` 时放行原始英文包。
- **词库补漏**：从官方纯文本词条中人工审校并合入 176 条未收录条目（`common.json` +55、`settings.json` +61、`chat-agent.json` +56、`marketplace.json` +4），排除单字母、歧义短词、ICU 复数模板以及与既有上下文测试冲突的 `Google Slides`、`Added`、`Ask anything`。主词库由 5,278 条增至 5,454 条。

## 验证

- Windows 普通版 `2.42.0` 实机 CDP 验证冷启动：`/i18n/zh-CN.json?v=99440909` 实际加载，`window.__antigravityHansNativeI18nInstalled === true`，`window.__antigravityZhPatchInstalled === true`，`chrome.i18n.getMessage('1005903332683275316')` 返回 `"插件无需询问即可进行的更改。"`。
- `go test -count=1 ./internal/cdp/...` 全部通过。
- `node tools/build-overlay.mjs --check` 通过（主词条 5,454 条，IDE NLS 1,111 条，Swarm 插件 122 条）。
- `node --test tools/overlay.test.mjs tools/swarm-overlay.test.mjs tools/main-hook.test.mjs` 124/124 通过。
- `node tools/lint-overlay.mjs resources/antigravity-hans-overlay.js` 通过（0 错误）。
- `macOS`、`Linux` 尚未实机验证原生中文重定向。
