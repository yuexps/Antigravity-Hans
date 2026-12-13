# Antigravity 2.40.0 桌面版与 Antigravity IDE 2.10.0 适配

## 1. 对照基线与产物哈希

- **Antigravity 桌面版 `2.40.0`**（`execution_id: 5902526466359296`，`Built at CL: 1042482837`）：
  - 对照 `2.39.0` 内嵌前端 `main.js`（`14,302,368` 字节，SHA-256 `e7d4992fa2388334a410049d29fc81c5bde46bfb22c9da3bbec53568c87b51a0`）与 `2.40.0` 内嵌前端 `main.js`（`14,326,953` 字节，SHA-256 `a6b3efbc4b393dcf85219a31d66e27cedc233cfc83312e1e9765db76b4fb37e8`）完成全量字面量、反引号模板、动态拼接与拆分 JSX 节点对比。
- **Antigravity IDE `2.10.0`**（`execution_id: 5643617398816768`，VS Code `1.107.0`，`commit: e712547946e22d9e25f4b8d2c262da5f6862ac8b`）：
  - `out/nls.messages.json`（SHA-256 `d8841e7c53cee2a8f2185f2d70fd65cd4b1b81167a282bfce3c45eb18499f466`）与 `2.7.0`–`2.9.0` 逐字节一致，`1,111` 条原生 NLS 补充索引全部吻合；`workbench.html`（`1,752` 字节）与 `workbench-jetski-agent.html`（`1,847` 字节）补丁锚点不变。
  - 内置扩展 `extensions/agy` 升至 `1.14.0`（`workbench.desktop.main.js` SHA-256 `1db227efc32867ab3a93bb657b409ff2e9c91b9f3faab69ebdda4e40fbe09791`）。

## 2. 词库与运行时规则更新

- **新增 192 条静态词条**（主词库 `3,015 -> 3,207` 条，`common` +46、`settings` +52、`chat-agent` +60、`marketplace` +7、`ide` +27）：
  - **桌面端主界面与对话流**：步骤计划进度与开关（`Collapse Plugins`、`Plugins Options`、`Response actions`、`Copy code`、`Scroll to Top`、`Resolve / Return to Inbox`）、消息栏紧凑相对时间与即时状态（`just now`、`3m ago`、侧边栏 `.agy-row-status`）、用户消息悬浮操作栏（`Undo to this point`、`Cannot revert a message that is still being sent`）、智能体异常终止提示（`Agent execution terminated due to error.`）、侧边栏插件显隐与同步提示、消息立即发送模式与排队重排提示、副问题（`/btw`）与子智能体输入框提示、代码块 `@` 引用与表情回应、辅助面板各查看器（`Virtual File Viewer`、`Artifact Viewer`、`Browser Subagent Viewer`、`Sidecar View`、`MCP App`）及项目归档状态。
  - **模式模型路由与储备重置（Banked Resets）**：按模式（规划 / 执行 / 验证）绑定模型与推理强度档位（新增 `Max` / `Extra` 档位及「选项名保留英文」预设联动）、储备重置保险库（`Banked Resets`）状态说明与确认弹窗。
  - **项目邀请、新团队智能体与电脑操作子智能体**：项目邀请弹窗（`Project invitations`）与角色徽标、新团队智能体上线提示与侧边栏显隐（含未读提及 `Unread mention` 与待办徽标）、工作区浏览器与本地 Chrome（`Workspace Browser` / `Local Chrome`）共享控制说明、电脑操作（`Computer Use`）实时画面入口与动作步骤、辅助面板标签页静音/固定菜单、语音听写限额与组织策略提示。
  - **Antigravity IDE `2.10.0`（`extensions/agy 1.14.0`）**：`Download Logs for Support` 命令、`antigravity.keybindingScheme` 兼容 VS Code 快捷键枚举说明、`antigravity.serverArgs` 语言服务器参数说明、无 Git 仓库打开提示及提交说明生成错误提示。
- **动态模板、无障碍标签与拆分节点保护**：
  - 支持步骤计划胶囊（`4/5 steps · 1 failed · 2 skipped. Show plan`）、未读滚动提示（`Scroll to Bottom (3 unread)`）、紧凑相对时间（`34m ago`、`2h ago`、`5d ago`、`1w`、`1y`）、模式模型切换与额度耗尽倒计时（`Out of quota · resets in <1m`）、电脑操作折叠重复步骤（`Clicking ↔ Typing ×3`、`Opening localhost:3000`、`Pressing Enter`）、储备重置剩余有效期与兑换横幅、分支分离头指针与检出工作树、智能体完成通知（`Agent finished: ...`）、macOS 隐私拦截及插件/MCP 错误模板。
  - 补齐 `Open in Workspace` / `Open in Local Chrome`（置于通用 `Open ...` 之前避免误拆）、模型与权限触发器运行态锁定提示（`Select model, current: ... Applies to /btw...`、`Agent permissions preset: Turbo, cannot change while agent is running`）、侧边栏更多选项（`More options for ...`）、辅助面板查看器标题栏（`File Viewer header` 等）、可滚动表格外框（`Scrollable table`，同时完整保留 Markdown 表格正文保护）、用户消息悬浮操作栏（`[data-testid="user-message-actions"]`，同时完整保留用户消息正文保护）、项目邀请审阅/接受/拒绝、团队智能体侧边栏显隐、标签页静音/取消固定及运行位置忙碌状态（`Connecting…` / `Cloning…`）等 `aria-label` 与作用域规则。
  - 原位重组 `Messages now send immediately. Configure in settings.`（保留 `<button>` 与点击回调）及储备重置确认弹窗三段内联 `<span>` 描述（`100%` 可逆还原）；保护侧边栏插件列表名称、项目邀请显示名/邀请人账号与新团队智能体名称/标识不被误翻。

## 3. 验证范围

- **macOS arm64 实机验证**：已在 macOS Apple Silicon 实机运行的 **Antigravity `2.40.0`** 上通过后台守护热更新注入、CDP 实时页面扫描与界面截图完成验证，确认实时页面中的英文漏翻项全部消除且正文/代码块/用户项目名零误伤。
- **跨平台与 IDE 验证说明**：Antigravity IDE `2.10.0` 已基于官方正式版安装包完成 `nls.messages.json`、`workbench*.html` 与 `extensions/agy 1.14.0` 静态核对与单元测试覆盖；Windows 与 Linux 平台未在本机实机运行验证，依赖跨平台前端同源构建与 CI 测试套件校验。
