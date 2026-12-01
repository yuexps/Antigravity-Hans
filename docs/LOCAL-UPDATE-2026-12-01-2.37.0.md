# Antigravity 2.37.0 桌面版适配（2026-12-01）

## 适配范围

- Windows x64 实际安装 Antigravity 2.37.0；IDE 2.8.0 的适配声明不变，本机未安装 IDE。
- 设置搜索：输入框占位和无障碍标签 `Search settings`，结果列表 `Settings search results`，无匹配的动态提示，以及 polite live region 的结果数量和无匹配读屏公告。按真实 `data-testid` / live region 限定范围；搜索词、数量、NBSP 和输入值原样保留，不修改搜索算法。
- 浏览器工具栏：`Inspect element to comment`、`Exit inspect element mode (Esc)`。
- 会话时间提示：补充带日期的 `Updated <date>, <time>`（已观察到中文日期，兼顾英文短月份格式），不改变应用生成的日期和时间。
- 以上文案在 2.37.0 实机或保留的 2.36.0 前端资源中确认；未获取 2.37.0 完整前端包，不认定这些文案都是新版新增。对照资源 2.36.0 SHA-256：`8308222d320d1fc27088a886e94e10ff5866ac0ecffd3a4cef07c3c2837eeb55`。

## 验证

- Windows 2.37.0 实机：`Copy`、`Canceling` 空结果中查询原文及输入值保持不变，无结果提示和读屏公告中文；`theme` 原应用返回「主题 / 外观」，结果列表标签中文，读屏「1 项结果」。未更改搜索算法、用户会话或系统设置；未主动发送模型请求。
- 新增离线测试覆盖拆分文本节点、独立查询更新、整句、特殊字符、读屏数量与 NBSP、还原英语及保护模型原文、浏览器按钮和日期模板。浏览器检查模式退出与日期提示的修复后实机表现未单独复测。
- overlay 生成一致、lint 无错误、97 项 Node 回归、Go vet 及全部 Go 单测通过，Windows 构建成功。初次 Go 单测 CDP 握手超时（未修改上游时亦复现），同步 #58 合并后重新完整执行已通过。三平台结果以 CI 为准。

## 2.37.0 完整前端资源与 IDE 2.9.0 核对补充

- **完整资源比对**：提取官方 `2.37.0`（`execution_id: 6712985268387840`）内嵌前端 `main.js`（SHA-256：`110e74988a8684d678b77d2bdea5ac2c49da0759a1cf051761ad05000af613a6`），与 `2.36.0` 前端 `main.js`（SHA-256：`8308222d320d1fc27088a886e94e10ff5866ac0ecffd3a4cef07c3c2837eeb55`）做全量文本与模板字面量增量比对，并核对 `app.asar` 壳层变化（新增 `dist/mcpAppViews.js`、`dist/mcpAppViewPreload.js`，以及 `dist/loadingOverlay.js` 启动页窗口按钮）。
- **Antigravity 2.37.0 增量与误翻修复**：
  - 静态词库补充 31 条（`settings` +11、`common` +10、`chat-agent` +10）：涵盖模型选择器套餐与升级引导（`Starter Quota`、`Higher limits on AI Pro`、`Start paid Pro for Argon & Neon`、`Higher limits on AI Ultra`、`Upgrade to AI Ultra`、`Upgrade for highest rate limits`、`Upgrade for access`）、权限来源标签（`From settings`、`Your Remote setting`、`Project setting`、`Workspace setting`）、插件应用状态（`Add & apply`、`Enable & apply`、`Applied`、`Adding...`、`Enabling...`）、登录不可用提示（`Sign-in is currently unavailable.`）、线程链接与引用（`Copy thread link`、`Copied thread link`、`Thread link copied`、`Quoted message`）、远程自动化配置卡片（`Set up remote automation in chat`、`Set up or change a remote automation in chat`、`Set up in chat`、`Edit in chat` 等）以及成员与反应计数（`People`、`Remove your reaction`、`1 person`、`1 other`、`Later`）。
  - 动态模板与读屏规则：在 [rules.js](../resources/src/runtime/rules.js) 新增 3 条锚定数量规则（`N people`、`and N others`、`N others`）、6 条链接标题错误（含 `Google Drive link`、`GitHub link`、通用 `link` 等来源变量重构后的模板）与表情回应模板，并在通用 `Add` / `Enable` / `Remove` 前缀规则之前新增 9 条精确 `dynamicAriaLabels` 规则，修复 `Add & apply`、`Enable & apply`、`Remove your reaction` 等被误翻为 `添加：& apply`、`启用：& apply`、`移除：your reaction` 的问题。
- **Antigravity IDE 2.9.0 核对与扩展补充**：
  - 核对官方 `IDE 2.9.0`（`commit 021820754b38bd33967f549fa46e3962c493e320`，VS Code `1.107.0`）：`out/nls.messages.json`（SHA-256：`d8841e7c53cee2a8f2185f2d70fd65cd4b1b81167a282bfce3c45eb18499f466`）与 `2.7.0`/`2.8.0` 逐字节一致，[ide-nls.json](../resources/src/ide-nls.json) 的 1,111 条索引 100% 精确匹配；`workbench.html` 与 `workbench-jetski-agent.html` 无结构变化，`workbench.desktop.main.js` 无新增界面短语。
  - 针对 `extensions/agy`（`1.11.0 → 1.13.0`）增量命令、配置说明与通知，在 `ide` 分组补充 15 条静态词条（如 `Add to Antigravity Chat`、`Cancel / Stop Generation`、`Undo Inline Diff Change`、`Redo Inline Diff Change`、`Search / Pick Conversation`、CA 证书与快捷键方案设置说明、`Restart Agent Server`、自动保存与并排视图提示及登录状态提示）；同步将 [README.md](../README.md) 适配声明更新为 **Antigravity IDE `2.9.0`**。
- **指纹与验证边界**：默认指纹更新为 `app-2.37.0-20261201-r4`（主词库共 2,953 条，`VERSION` 未改）。本次已通过离线全量资源提取比对、`node tools/build-overlay.mjs --check`、`node tools/lint-overlay.mjs`（0 错误、0 新增警告）、全部 Node 回归测试及 Go 静态检查与单元测试；尚未在运行中的 `2.37.0` 与 `IDE 2.9.0` 客户端实例上执行实机点击/截图验证。
