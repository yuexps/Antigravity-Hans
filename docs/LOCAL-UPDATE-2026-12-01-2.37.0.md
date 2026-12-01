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
