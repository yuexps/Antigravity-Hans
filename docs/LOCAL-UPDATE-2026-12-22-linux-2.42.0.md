# Linux 桌面版 2.42.0 启动探测

在本机 Docker Desktop 的 Debian 12 x86_64 容器中复现并验证了 [#92](https://github.com/yuexps/Antigravity-Hans/issues/92)。[官方压缩包](https://storage.googleapis.com/antigravity-public/antigravity-hub/2.42.0-6194469217894400/linux-x64/Antigravity.tar.gz) 的主程序是 `Antigravity-x64/antigravity-app`，`resources/app.asar` 中的应用版本为 `2.42.0`。本次下载的压缩包 SHA-256 为 `3d676365baf5620584ddd81e14f25b62d6886f8dd75305ec06d2827cbf8987b2`。

## 对照结果

| 场景 | 上游 v0.6.0（`4d728d8`） | 修复后 |
| --- | --- | --- |
| 解压到 `/opt/Antigravity` 或保留 `/opt/Antigravity-x64`，运行 `--app` | 找不到安装路径 | 自动启动并注入汉化 |
| `AGY_HANS_APP_PATH` 指向安装目录 | 找不到安装路径 | 可从自定义目录启动 |
| `AGY_HANS_APP_PATH` 直接指向新主程序 | 可以启动，运行中的实例仍被判为未运行 | 正确识别进程和安装路径 |
| 停止监视器后使用 `--app --attach-only` | 未找到可复用的调试端口 | 复用同一主进程的 58321 端口 |

普通版探测同时支持 `antigravity-app` 和 `antigravity`。在自定义目录中，分别通过这两个名字的 PATH 软链接验证，均解析到同一个真实文件。启动校验、进程识别和升级后的进程筛选共用路径匹配规则，先排除另一种应用的资源目录，再检查主程序名和显式指定的路径。本次未改动词库和版本号。

## 验证范围

- 在断网容器的 Xvfb 会话中以普通用户运行官方应用。容器无法使用 Electron 的 SUID 沙箱，仅在测试会话设置了 `ELECTRON_DISABLE_SANDBOX=1`。启动器未加入该设置。通过 CDP 确认普通版页面上的汉化脚本和原生中文重定向已启用，页面显示中文。
- 对运行中的客户端只读演练退出流程，确认仅选中一个主进程。另用临时测试进程验证内核返回的 `antigravity-app (deleted)` 可被普通版识别，IDE 不匹配，已删除文件不能用于启动。
- 使用 Go 1.27.5 完成 Linux 全量测试及竞态检查、Windows 全量测试和六个目标的交叉编译。旧版、IDE、AppImage、Flatpak 和包装脚本通过测试夹具覆盖。未在 Linux ARM64、原生图形桌面或真实 Linux IDE 上复测。
