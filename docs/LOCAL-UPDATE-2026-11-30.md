# Antigravity 2.36.0 自定义页与汉化入口

基于包含 #49 的上游提交 `11957ebb3f321a6c210658abbcd3d1821bc015a4`。

## 新增汉化

- 「自定义 → 插件市场」新增 22 条卡片说明。覆盖 Gemini API、Robotics、Science Overview、Genomics、Structural Biology、Scientific Literature、Chemistry、Mass Spectrometry、ClickUp、Docusign、Granola、Cloudflare、Spacefast、Arize AX、Better Stack、Clerk、Levels.fyi、n8n、Adspirer Marketing Analytics、Any.do、cobrief 和 Descrybe Legal Engine。
- 设置的技能清单新增 Google 日历、文档、云端硬盘、表格和幻灯片的技能说明，以及 `conversations` 和 `mcp-app-development` 两项内置技能说明。
- 插件显示名、技能 ID 和可复制的引用继续使用原文。

## 入口改动

- 语言和入口位置分别用勾标记当前选项，悬停和键盘焦点各有独立样式。圆钮显示当前语言，点击提示说明切换目标。
- 入口、菜单、弹窗和通知使用宿主主题颜色。标题栏隐藏时暂用圆钮，恢复后回到标题栏。
- 修复 IDE 嵌套工具栏的插入点、浮动菜单缩窗定位、旧弹窗的异步响应错误更新新弹窗，以及重复退出请求提前关闭桥接。入口偏好保存失败时给出提示。

## 验证

- macOS ARM64、Antigravity 2.36.0：冷启动进入中文界面。验证中英切换、勾选、宿主浅深色设置的即时变化、标题栏隐藏与恢复，以及 22 张新增卡片说明和 7 条技能说明。
- 构建产物同步、词库 lint（零错误）、89 项 JavaScript 测试、Go 测试与 go vet 通过。IDE 未做实机验证。
