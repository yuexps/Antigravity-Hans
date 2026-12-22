(() => {
  if (typeof window === 'undefined') return;
  const fingerprint = window.__antigravityZhPatchRequestedFingerprint || 'app-2.42.0-20261220-r4';
  if (window.__antigravityZhPatchInstalled === true && window.__observedDocument === document && window.__antigravityZhPatchFingerprint === fingerprint) return;
  const updating = window.__antigravityZhPatchInstalled === true && window.__observedDocument === document;
  if (typeof window.__antigravityZhPatchCleanup === 'function') window.__antigravityZhPatchCleanup();
  window.__antigravityZhPatchInstalled = true;
  window.__observedDocument = document;
  window.__antigravityZhPatchFingerprint = fingerprint;
  let observer;
  let cancelled = false;
  let flushScheduler;
  let removeToggleUI = null;
  let removePreferenceSync = null;
  let closeHansModal = null;
  let hansThemeStyle = null;
  let ideNlsChanges = [];
  window.__antigravityZhPatchCleanup = () => {
    cancelled = true;
    observer?.disconnect();
    window.removeEventListener('DOMContentLoaded', run);
    flushScheduler?.cancel();
    for (const [id, entry] of pendingBridgeCalls) {
      clearTimeout(entry.timer);
      entry.resolve({ ok: false, cancelled: true, error: '汉化实例已清理' });
      pendingBridgeCalls.delete(id);
    }
    restoreIdeNlsMessages();
    removePreferenceSync?.();
    closeHansModal?.();
    removeToggleUI?.();
    hansThemeStyle?.remove();
    if (window.__antigravityZhSetLang === setLang) delete window.__antigravityZhSetLang;
    if (window.__antigravityZhExitAndRestore === exitAndRestore) delete window.__antigravityZhExitAndRestore;
    if (window.__antigravityHansBridgeResolve === resolveBridgeCall) delete window.__antigravityHansBridgeResolve;
  };

  // ===== 中英切换：记录每个被改写节点的原文，切回英文时按原样还原 =====
  // WeakMap 挂在 window 上，词库热更新后新实例仍能还原旧实例翻译过的节点。
  const LANG_KEY = 'antigravityHansLang';
  const POS_KEY = 'antigravityHansTogglePos';
  const ENTRY_POS_KEY = 'antigravityHansEntryPos';
  const RELEASES_URL = 'https://github.com/yuexps/Antigravity-Hans/releases';
  const originals = window.__antigravityZhOriginals ||
    (window.__antigravityZhOriginals = { texts: new WeakMap(), attrs: new WeakMap() });

  // 偏好持久化（localStorage）
  function loadPref(key) {
    try { return window.localStorage?.getItem(key) ?? null; } catch (_e) { return null; } // data: 页面无 localStorage
  }
  function savePref(key, value) {
    try { window.localStorage?.setItem(key, value); } catch (_e) { /* ignore */ }
  }

  function readEntryPos(value) {
    return value === 'floating' || value === 'titlebar' ? value : null;
  }

  let lang = loadPref(LANG_KEY) === 'en' ? 'en' : 'zh';
  let entryPos = readEntryPos(window.__antigravityHansEntryPos) ?? readEntryPos(loadPref(ENTRY_POS_KEY)) ?? 'titlebar';
  if (originals.docLang === undefined) originals.docLang = null;

  // 自定义翻译名单（由启动器从 custom-translations.txt 注入）：[[原文, 译文], ...]
  // 整段文本与原文一致（忽略大小写和首尾空白）时优先使用；译文为空表示保留英文原文。
  const customTranslations = new Map();
  for (const item of Array.isArray(window.__antigravityZhCustom) ? window.__antigravityZhCustom : []) {
    if (!Array.isArray(item)) continue;
    const key = String(item[0] ?? '').trim().toLowerCase();
    const target = String(item[1] ?? '').trim();
    if (!key) continue;
    customTranslations.set(key, target);
  }

  // 内置预设「选项名保留英文」：默认关闭，可在悬浮按钮菜单（双击或右键）中勾选。
  // 仅包含选项名 / 档位名，说明文字照常汉化；custom-translations.txt 的个人规则优先于预设。
  const ENGLISH_LABELS_KEY = 'antigravityHansEnglishLabels';
  const englishLabelsPreset = new Set([
    // 对话权限预设菜单
    'This Conversation', 'Request Review', 'Default', 'Auto', 'Turbo',
    // 模型推理强度档位
    'Max', 'Extra High', 'Extra', 'High', 'Medium', 'Low',
    // 模型选择器选项
    'Orchestrator',
  ].map((item) => item.toLowerCase()));
  let englishLabels = loadPref(ENGLISH_LABELS_KEY) === '1';

  // 写入译文并记录原文。若节点当前值不是上次写入的译文，说明应用自己更新了文本，以当前值为新原文。
  function writeText(node, value) {
    const prev = node.nodeValue;
    const record = originals.texts.get(node);
    if (record && record.zh === prev) record.zh = value;
    else originals.texts.set(node, { orig: prev, zh: value });
    node.nodeValue = value;
  }

  function writeAttr(element, name, value) {
    const prev = element.getAttribute(name);
    let map = originals.attrs.get(element);
    if (!map) originals.attrs.set(element, (map = new Map()));
    const record = map.get(name);
    if (record && record.zh === prev) record.zh = value;
    else map.set(name, { orig: prev, zh: value });
    element.setAttribute(name, value);
  }

  function restoreTrackedNode(node) {
    const text = originals.texts.get(node);
    if (text) {
      // 仅还原仍是本脚本译文的节点；已被应用改写的内容保持不动。
      if (node.nodeValue === text.zh) node.nodeValue = text.orig;
      originals.texts.delete(node);
    }
    const attrs = originals.attrs.get(node);
    if (attrs) {
      for (const [name, record] of attrs) {
        if (node.getAttribute(name) === record.zh) node.setAttribute(name, record.orig);
      }
      originals.attrs.delete(node);
    }
    node.__zh_patched = false;
  }

  function restoreOriginals() {
    const walker = document.createTreeWalker(document, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      restoreTrackedNode(node);
    }
  }

  /*
   * Visual Studio Code Localization Packs
   * Copyright (c) Microsoft Corporation. All rights reserved.
   * MIT License
   *
   * Permission is hereby granted, free of charge, to any person obtaining a copy
   * of this software and associated documentation files (the "Software"), to deal
   * in the Software without restriction, including without limitation the rights
   * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
   * copies of the Software, and to permit persons to whom the Software is
   * furnished to do so, subject to the following conditions:
   *
   * The above copyright notice and this permission notice shall be included in all
   * copies or substantial portions of the Software.
   *
   * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
   * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
   * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
   * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
   * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
   * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
   * SOFTWARE.
   */
  // VS Code localization data: microsoft/vscode-loc commit 1f1da543, MIT; additional Antigravity translations.
  // 格式：[索引, 原文, 译文]
  const ideNlsSupplement = [
    [147,"Extensions","扩展"],
    [148,"Integrated Terminal","集成终端"],
    [149,"Chat","聊天"],
    [150,"Telemetry","遥测"],
    [151,"Update","更新"],
    [366,"Hover is enabled.","悬停已启用。"],
    [367,"Hover is disabled.","悬停已禁用。"],
    [368,"Hover is shown when holding `{0}` or `Alt` (the opposite modifier of `#editor.multiCursorModifier#`)","按住 `{0}` 或 `Alt` (`#editor.multiCursorModifier#` 的相反修饰键)时显示悬停"],
    [459,"Controls whether inline suggestions are suppressed when in snippet mode.","控制在代码片段模式下是否抑制内联建议。"],
    [462,"Controls whether to send request information from the inline suggestion provider.","控制是否从内联建议提供者处发送请求信息。"],
    [467,"Controls whether long distance inline suggestions are shown.","控制是否显示长距离内联建议。"],
    [731,"Background color for the highlight of line at the cursor position when the editor is not focused.","编辑器未聚焦时，光标所在行的高亮背景色。"],
    [808,"Whether the context is a multi diff editor","上下文是否为多个差异编辑器"],
    [946,"Go to Offset...","转到偏移量..."],
    [1176,"Explain and Fix Problem","解释并修复问题"],
    [1294,"Copy","复制"],
    [1295,"Copied to clipboard","已复制到剪贴板"],
    [1305,"Explain and Fix","解释并修复"],
    [1339,"Triggers an inline suggestion in the editor.","在编辑器中触发内联建议。"],
    [1340,"Options for triggering inline suggestions.","触发内联建议的选项。"],
    [1341,"No inline suggestion is available.","无内联建议可用。"],
    [1356,"Accept Inline Suggestion Alternative Action","接受内联建议的替代操作"],
    [1361,"Whether an alternative action for the inline suggestion is visible.","内联建议的替代操作是否可见。"],
    [1370,"Whether debounce should be disabled for inline suggestions","是否禁用内联建议的防抖"],
    [1374,"Whether any custom {0} completion UI is currently shown","当前是否显示任何自定义 {0} 补全界面"],
    [1390,"Snooze","推迟"],
    [1392,"Inline Suggestion","内联建议"],
    [1393,"{0} 1 occurrence","{0}（出现 1 次）"],
    [1394,"{0} {1} occurrences","{0}（出现 {1} 次）"],
    [1395,"{0} show occurrences","按 {0} 显示出现位置"],
    [1511,"Open a text editor first to go to a line or an offset.","先打开文本编辑器然后跳转到行或偏移量。"],
    [1512,"Current position: line {0}, column {1}. {2}","当前位置: 第 {0} 行，第 {1} 列。{2}"],
    [1513,"Use Zero-Based Offset","使用从零开始的偏移量"],
    [1514,"Open a text editor first to go to a line or an offset.","先打开文本编辑器然后跳转到行或偏移量。"],
    [1515,"Type a character position to go to (from 0 to {0}).","键入要转到的字符位置(从 0 到 {0})。"],
    [1516,"Type a character position to go to (from 1 to {0}).","键入要转到的字符位置(从 1 到 {0})。"],
    [1517,"Press 'Enter' to go to line {0} at column {1}.","按 \"Enter\" 键转到第 {0} 行，第 {1} 列。"],
    [1518,"Type a line number to go to (from 1 to {0}).","键入要转到的行号(从 1 到 {0})。"],
    [1519,"Press 'Enter' to go to line {0} or enter colon : to add a column number.","按 \"Enter\" 键转到第 {0} 行，或输入冒号 : 以添加列号。"],
    [1520,"Press 'Enter' to go to line {0} or enter a column number (from 1 to {1}).","按 \"Enter\" 键跳转到第 {0} 行，或输入列号(从 1 到 {1})。"],
    [1521,"Press 'Enter' to go to line {0} at column {1}.","按 \"Enter\" 键转到第 {0} 行，第 {1} 列。"],
    [1640,"True when focus is in the debug console, false otherwise.","焦点位于调试控制台时为 true，否则为 false。"],
    [1672,"Accept suggestion","接受建议"],
    [1848,"Send Analytics","发送分析数据"],
    [1849,"Upload Error","上传错误"],
    [1850,"Log Observability Data","记录可观测性数据"],
    [1851,"Login with Redirect","使用重定向登录"],
    [1901,"&&Select folder","选择文件夹(&S)"],
    [2142,"Hold {0} key to mouse over","按住 {0} 键将鼠标悬停"],
    [2143,"Loading...","正在加载..."],
    [2144,"Agent Window","智能体窗口"],
    [2145,"When enabled, will open a special window on startup which is a special, non-code-editor window for interfacing with {0}'s agent-first experience.","启用后，启动时会打开一个专用的非代码编辑器窗口，用于使用 {0} 的智能体优先体验。"],
    [2148,"{0} Version: {1}\nVSCode OSS Version: {2}\nCommit: {3}\nDate: {4}\nElectron: {5}\nChromium: {6}\nNode.js: {7}\nV8: {8}\nOS: {9}\nLanguage Server CL: {10}","{0} 版本：{1}\nVSCode OSS 版本：{2}\n提交：{3}\n日期：{4}\nElectron：{5}\nChromium：{6}\nNode.js：{7}\nV8：{8}\n操作系统：{9}\n语言服务器 CL：{10}"],
    [2150,"Automatically show hidden windows after 10 seconds","10 秒后自动显示隐藏的窗口"],
    [2208,"&&Workspace","&&工作区"],
    [2250,"Unable to install the shell command '{0}'.","无法安装 Shell 命令 '{0}'。"],
    [2255,"Unable to uninstall the shell command '{0}'.","无法卸载 Shell 命令 '{0}'。"],
    [2256,"Unable to find shell script at '{0}'","找不到位于 '{0}' 的 Shell 脚本"],
    [2275,"Remove from Recently Used","从最近使用中移除"],
    [2329,"Controls whether system certificates should be loaded using Node.js built-in support. Reload the window after changing this setting. When during [remote development](https://aka.ms/vscode-remote) the {0} setting is disabled this setting can be configured in the local and the remote settings separately.","控制是否应使用 Node.js 内置支持加载系统证书。更改此设置后请重新加载窗口。在[远程开发](https://aka.ms/vscode-remote)期间禁用 {0} 设置时，可在本地设置和远程设置中分别配置此设置。"],
    [2332,"Controls the interval in seconds for checking network interface changes to invalidate the proxy cache. Set to -1 to disable. When during [remote development](https://aka.ms/vscode-remote) the {0} setting is disabled this setting can be configured in the local and the remote settings separately.","控制检查网络接口更改以使代理缓存失效的时间间隔(秒)。设置为 -1 可禁用。在[远程开发](https://aka.ms/vscode-remote)期间禁用 {0} 设置时，可在本地设置和远程设置中分别配置此设置。"],
    [2337,"To manage how {0} stores code snippet telemetry, visit your [IDE Account Settings]({1}).\n","要管理 {0} 存储代码片段遥测数据的方式，请访问 [IDE 账号设置]({1})。\n"],
    [2402,"The background color used in stark buttons.","醒目按钮使用的背景色。"],
    [2403,"The foreground color used in stark buttons.","醒目按钮使用的前景色。"],
    [2404,"The background color used in stark buttons when hovered.","鼠标悬停在醒目按钮上时使用的背景色。"],
    [2405,"A subtler version of list hover background.","较柔和的列表悬停背景色。"],
    [2406,"Lighter background color for text that got inserted. The color must not be opaque so as not to hide underlying decorations.","插入文本较浅的背景色。该颜色不能不透明，以免遮盖底层装饰。"],
    [2407,"Darker background color for text that got inserted. The color must not be opaque so as not to hide underlying decorations.","插入文本较深的背景色。该颜色不能不透明，以免遮盖底层装饰。"],
    [2408,"Fallback background color for text that got inserted. The color must not be opaque so as not to hide underlying decorations.","插入文本的备用背景色。该颜色不能不透明，以免遮盖底层装饰。"],
    [2409,"Lighter background color for text that got inserted. The color must not be opaque so as not to hide underlying decorations.","插入文本较浅的背景色。该颜色不能不透明，以免遮盖底层装饰。"],
    [2410,"Darker background color for text that got inserted. The color must not be opaque so as not to hide underlying decorations.","插入文本较深的背景色。该颜色不能不透明，以免遮盖底层装饰。"],
    [2411,"Fallback background color for text that got inserted. The color must not be opaque so as not to hide underlying decorations.","插入文本的备用背景色。该颜色不能不透明，以免遮盖底层装饰。"],
    [2644,"Scrollbar track background color.","滚动条轨道背景色。"],
    [2747,"A new version of Jetski is available.\n\nCurrent version: {0}\nNewest version: {1}\n\nWe recommend using go/jetski-linux-installer.\n\nNote: If you already updated but still see this message, you may have stale Jetski processes running. Kill them with: pkill jetski.","有可用的 Jetski 新版本。\n\n当前版本：{0}\n最新版本：{1}\n\n建议使用 go/jetski-linux-installer。\n\n注意：如果更新后仍看到此消息，可能有旧的 Jetski 进程正在运行。可使用以下命令结束它们：pkill jetski。"],
    [2750,"Instructions to update...","更新说明..."],
    [2751,"Update is available","有可用更新"],
    [2752,"A new version of the IDE is available ({0}).\n\nIf you originally installed the IDE via your system's package manager (eg. apt), you can get the new version through your standard system update process.\n\nIf you originally installed Antigravity with the tarball, you can manually download the new tarball from the instructions below.","有可用的 IDE 新版本（{0}）。\n\n如果最初通过系统的软件包管理器（如 apt）安装 IDE，可以通过常规系统更新获取新版本。\n\n如果最初使用 tar 包安装 Antigravity，可以按照以下说明手动下载新的 tar 包。"],
    [2828,"Override the reconnection grace time window in seconds. Defaults to 10800 (3 hours).","替代重新连接宽限期窗口(秒)。默认值为 10800 秒(3 小时)。"],
    [2846,"Copy URIs & Proceed","复制 URI 并继续"],
    [2847,"Failed to copy redirect URIs to clipboard.","未能将重定向 URI 复制到剪贴板。"],
    [2899,"Authentication session for {0} removed, stopping server","已移除 {0} 的身份验证会话，正在停止服务器"],
    [2941,"Contribute views containers to Secondary Activity Bar","将视图容器添加到辅助活动栏"],
    [2956,"The view will expanded even if the container forces it to be collapsed.","即使容器强制折叠，该视图也会展开。"],
    [2970,"Contributes views to Agent Sessions container in the Activity bar. To contribute to this container, the 'chatSessionsProvider' API proposal must be enabled.","向活动栏中的 Agent Sessions 容器提供视图。要提供给此容器，必须启用 \"chatSessionsProvider\" API 建议。"],
    [2979,"View container '{0}' requires 'enabledApiProposals: [\"chatSessionsProvider\"]'.","视图容器 \"{0}\" 需要 \"enabledApiProposals: [\"chatSessionsProvider\"]\"。"],
    [3022,"Accessibility settings","辅助功能设置"],
    [3023,"Advanced settings are hidden by default in the Settings editor unless the user chooses to show advanced settings.","高级设置在设置编辑器中默认隐藏，除非用户选择显示高级设置。"],
    [3024,"Experimental settings are subject to change and may be removed in future releases.","实验性设置可能会发生变更，且可能在未来版本中移除。"],
    [3025,"Preview settings can be used to try out new features before they are finalized.","预览设置可在新功能最终确定前用于试用这些功能。"],
    [3026,"Telemetry settings","遥测设置"],
    [3027,"Settings that use online services","使用联机服务的设置"],
    [3140,"Provide &&Feedback","提供&&反馈"],
    [3176,"Move Secondary Side Bar Left","将辅助侧边栏移至左侧"],
    [3177,"Move Secondary Side Bar Right","将辅助侧边栏移至右侧"],
    [3192,"Show Primary Side Bar","显示主侧边栏"],
    [3228,"Secondary Activity Bar","辅助活动栏"],
    [3322,"Folder Opened in a Window","已在窗口中打开文件夹"],
    [3323,"Workspace Opened in a Window","已在窗口中打开工作区"],
    [3324,"Folder Opened in Active Window","已在活动窗口中打开文件夹"],
    [3325,"Workspace Opened in Active Window","已在活动窗口中打开工作区"],
    [3404,"Hide Menu","隐藏菜单"],
    [3405,"Secondary Activity Bar Position","辅助活动栏位置"],
    [3406,"&&Default","&&默认"],
    [3408,"&&Top","&&顶部"],
    [3410,"&&Bottom","&&底部"],
    [3411,"Bottom","底部"],
    [3412,"&&Hidden","&&隐藏"],
    [3413,"Hidden","隐藏"],
    [3414,"Secondary Activity Bar Position","辅助活动栏位置"],
    [3415,"Secondary Activity Bar Position","辅助活动栏位置"],
    [3416,"Secondary Activity Bar Position","辅助活动栏位置"],
    [3417,"Move Secondary Activity Bar to Side","将辅助活动栏移至侧面"],
    [3418,"Move Secondary Activity Bar to Top","将辅助活动栏移至顶部"],
    [3419,"Move Secondary Activity Bar to Bottom","将辅助活动栏移至底部"],
    [3420,"Hide Secondary Activity Bar","隐藏辅助活动栏"],
    [3427,"Hide Secondary Side Bar","隐藏辅助侧边栏"],
    [3428,"Show Secondary Side Bar","显示辅助侧边栏"],
    [3874,"Show All Recent Folders {0}","显示所有最近的文件夹 {0}"],
    [3882,"Installing {0}...","正在安装 {0}..."],
    [3883,"{0} installed successfully!","{0} 安装成功！"],
    [3884,"Failed to install {0}: {1}","安装 {0} 失败：{1}"],
    [3989,"Add to .gitignore","添加到 .gitignore"],
    [3990,"No .gitignore file exists in the workspace","工作区中不存在 .gitignore 文件"],
    [3991,"Cannot read .gitignore","无法读取 .gitignore"],
    [3992,"File is already in .gitignore","文件已在 .gitignore 中"],
    [3993,"Failed to add file to .gitignore: {0}","无法将文件添加到 .gitignore：{0}"],
    [4020,"You are not signed in to any accounts","你尚未登录任何账号"],
    [4031,"You are not signed in to any accounts","你尚未登录任何账号"],
    [4161,"&&Workspace","&&工作区"],
    [4327,"Navigate between open files using three-finger swipe horizontally. Note that System Preferences > Trackpad > More Gestures must be set to 'Swipe with two or three fingers'.","通过使用三指水平滑动来切换打开的文件。请注意，“系统首选项”>“触控板”>“更多手势”必须设置为“用两指或三指滑动”。"],
    [4359,"Controls whether the command palette shows 'Ask in Chat' option at the bottom.","控制命令面板底部是否显示“在聊天中询问”选项。"],
    [4386,"Controls the location of the Secondary Activity Bar relative to the Secondary Side Bar.","控制辅助活动栏相对于辅助侧边栏的位置。"],
    [4387,"Show the Secondary Activity Bar on the side of the Secondary Side Bar.","在辅助侧边栏的侧面显示辅助活动栏。"],
    [4388,"Show the Secondary Activity Bar on top of the Secondary Side Bar.","在辅助侧边栏的顶部显示辅助活动栏。"],
    [4389,"Show the Secondary Activity Bar at the bottom of the Secondary Side Bar.","在辅助侧边栏的底部显示辅助活动栏。"],
    [4390,"Hide the Secondary Activity Bar in the Secondary Side Bar.","在辅助侧边栏中隐藏辅助活动栏。"],
    [4749,"Provide information about how to open the chat terminal output in the Accessible View.","介绍如何在辅助视图中打开聊天终端输出。"],
    [4956,"{0}: Explain and Fix Problem","{0}：解释并修复问题"],
    [4957,"{0}: Send Prompt to Agent Panel","{0}：将提示发送到智能体面板"],
    [4972,"{0} Plugin Page","{0} 插件页面"],
    [4973,"{0} Configure MCP Page","{0} MCP 配置页面"],
    [4974,"{0}: Manage MCP Servers","{0}：管理 MCP 服务器"],
    [4975,"MCP icon used in Antigravity MCP editor pages.","Antigravity MCP 编辑器页面中使用的 MCP 图标。"],
    [4983,"Reset Manager Onboarding","重置管理器入门设置"],
    [4985,"Reset Manager Onboarding state.","重置管理器入门设置的状态。"],
    [4987,"Welcome to {0}","欢迎使用 {0}"],
    [4988,"Extension '{0}' cannot register plugin with invalid name '{1}'.","扩展“{0}”无法注册名称无效的插件“{1}”。"],
    [4989,"Extension '{0}' cannot register plugin '{1}' without path.","扩展“{0}”无法注册缺少路径的插件“{1}”。"],
    [4990,"Extension '{0}' plugin '{1}' path resolves outside the extension.","扩展“{0}”的插件“{1}”路径解析后位于扩展目录之外。"],
    [4991,"Extension '{0}' plugin '{1}' path is not a directory.","扩展“{0}”的插件“{1}”路径不是目录。"],
    [4992,"Failed to install plugin '{0}' from extension '{1}': {2}","无法从扩展“{1}”安装插件“{0}”：{2}"],
    [4993,"Contributes plugins for Antigravity agent. Plugins are copied to ~/.gemini/<ideName>/plugins/ when the extension is installed.","为 Antigravity 智能体提供插件。安装扩展时，插件会复制到 ~/.gemini/<ideName>/plugins/。"],
    [4994,"Unique identifier for the plugin. Must be unique within this extension. Will be prefixed with extension ID when stored.","插件的唯一标识符，必须在此扩展内唯一。存储时会加上扩展 ID 前缀。"],
    [4995,"Relative path to the plugin folder within the extension.","插件文件夹在扩展内的相对路径。"],
    [4996,"(Optional) Human-readable description of what the plugin does.","（可选）供人阅读的插件功能说明。"],
    [4997,"Contributes plugins for Antigravity agent. Each plugin folder is copied to `~/.gemini/<ideName>/plugins/<extensionId>.<pluginName>/` when the extension is installed.\\n\\n**Expected plugin folder structure:**\\n\\n```\\nplugins/my-plugin/\\n  skills/             # Agent skills\\n    my-skill/\\n      SKILL.md\\n  mcp_config.json     # MCP server definitions (optional)\\n```\\n\\nWhen the extension is uninstalled, the plugin folder is automatically removed.","为 Antigravity 智能体提供插件。安装扩展时，每个插件文件夹都会复制到 `~/.gemini/<ideName>/plugins/<extensionId>.<pluginName>/`。\\n\\n**预期的插件文件夹结构：**\\n\\n```\\nplugins/my-plugin/\\n  skills/             # Agent skills\\n    my-skill/\\n      SKILL.md\\n  mcp_config.json     # MCP server definitions (optional)\\n```\\n\\n卸载扩展时，插件文件夹会自动移除。"],
    [5000,"Failed to open Antigravity settings: {0}","无法打开 Antigravity 设置：{0}"],
    [5001,"Open {0} Settings Page With Setting ID","使用设置 ID 打开 {0} 设置页面"],
    [5003,"Open {0} User Settings","打开 {0} 用户设置"],
    [5011,"Open the {0} quick settings panel.","打开 {0} 快捷设置面板。"],
    [5014,"Open the {0} quick settings panel.","打开 {0} 快捷设置面板。"],
    [5039,"Select an account to manage","选择要管理的帐户"],
    [5040,"There are no active accounts.","没有活动帐户。"],
    [5041,"Manage '{0}'","管理 \"{0}\""],
    [5042,"Select an action","选择操作"],
    [5043,"Manage Trusted Extensions","管理受信任扩展"],
    [5044,"Sign Out","退出登录"],
    [5045,"Manage Accounts","管理帐户"],
    [5046,"Accounts","帐户"],
    [5057,"View extension details","查看扩展详细信息"],
    [5174,"To remove attached contexts, focus an attachment and press Delete or Backspace.","若要移除附加的上下文，请聚焦附件并按 Delete 或 Backspace。"],
    [5177,"To return to the last chat response you focused, invoke the Focus Last Focused Chat Response command{0}.","若要返回到聚焦的上一个聊天响应，请调用“聚焦上个聚焦的聊天响应”命令 {0}。"],
    [5182,"To navigate to the next user prompt in the conversation, invoke the Next User Prompt command{0}.","若要导航到对话中的下一个用户提示，请调用“下一个用户提示”命令 {0}。"],
    [5183,"To navigate to the previous user prompt in the conversation, invoke the Previous User Prompt command{0}.","若要导航到对话中的上一个用户提示，请调用“上一个用户提示”命令 {0}。"],
    [5185,"If there are any hidden chat terminals, you can view them by invoking the View Hidden Chat Terminals command{0}.","如果有任何隐藏的聊天终端，可以通过调用“查看隐藏聊天终端”命令 {0} 来查看它们。"],
    [5186,"To focus the last chat terminal that ran a tool, invoke the Focus Most Recent Chat Terminal command{0}.","若要聚焦运行工具的上一个聊天终端，请调用“聚焦最近聊天终端”命令{0}。"],
    [5187,"To focus the output from the last chat terminal tool, invoke the Focus Most Recent Chat Terminal Output command{0}.","若要聚焦上一个聊天终端工具的输出，请调用“聚焦最近聊天终端输出”命令 {0}。"],
    [5265,"Sessions Orientation","会话排列方向"],
    [5279,"Focus Last Focused Chat List Item","聚焦上次聚焦的聊天列表项"],
    [5291,"Edit/manage the tool approval and confirmation preferences for AI chat agents.","编辑/管理 AI 聊天智能体的工具审批和确认首选项。"],
    [5292,"Show Sessions","显示会话"],
    [5293,"Show Chat Title","显示聊天标题"],
    [5295,"Stacked","上下排列"],
    [5296,"Side by Side","并排"],
    [5297,"Show Welcome","显示欢迎界面"],
    [5298,"New {0}","新建 {0}"],
    [5299,"A chat session is in progress. It will continue running in the background.","有一个聊天会话正在进行，它将继续在后台运行。"],
    [5300,"Open Agent Sessions","打开智能体会话"],
    [5319,"Terminal","终端"],
    [5329,"Continue Chat in...","继续聊天..."],
    [5332,"Continue in {0}","在 {0} 后继续"],
    [5333,"Continue In","继续于"],
    [5334,"Continue in {0}","在 {0} 后继续"],
    [5335,"Continue In","继续于"],
    [5336,"Continue in...","继续于..."],
    [5337,"Continue Chat in...","继续聊天..."],
    [5340,"Copy Math Source","复制数学源代码"],
    [5343,"Accept Request","接受请求"],
    [5352,"Send to Agent","发送给智能体"],
    [5361,"Open Picker","打开选取器"],
    [5392,"New Chat","新建聊天"],
    [5393,"New Chat","新建聊天"],
    [5394,"New Chat","新建聊天"],
    [5396,"Undo Last Request","撤消上一个请求"],
    [5397,"Redo Last Request","恢复上一个请求"],
    [5398,"Redo","恢复"],
    [5399,"Reapply discarded workspace changes and chat","重新应用放弃的工作区更改和聊天"],
    [5400,"Next User Prompt","下一个用户提示"],
    [5401,"Previous User Prompt","上一个用户提示"],
    [5421,"Combined Sessions View","合并的会话视图"],
    [5440,"Select tools for this custom agent","为此自定义智能体选择工具"],
    [5441,"The selected tools are configured by the '{0}' custom agent. Changes to the tools will be applied to the custom agent file as well.","所选工具由“{0}”自定义智能体配置。对工具的更改也将应用于自定义智能体文件。"],
    [5442,"Select tools for this custom agent","为此自定义智能体选择工具"],
    [5443,"The selected tools are configured by the '{0}' custom agent. Changes to the tools will only be used for this session and will not change the '{0}' custom agent.","所选工具由“{0}”自定义智能体配置。对工具的更改将仅应用于本会话，并且不会更改 \"{0}\" 自定义智能体。"],
    [5445,"The selected tools will be applied globally for all chat sessions that use the default agent.","所选工具将全局应用于使用默认智能体的所有聊天会话。"],
    [5448,"Skip","跳过"],
    [5481,"Filter Agent Sessions","筛选智能体会话"],
    [5482,"Filter Agent Sessions","筛选智能体会话"],
    [5483,"Local","本地"],
    [5484,"Background","背景"],
    [5485,"Cloud","云"],
    [5486,"Foreground color for the read indicator in an agent session.","智能体会话中已读指示器的前景色。"],
    [5487,"Archive chat with pending edits?","归档包含待处理编辑的聊天吗？"],
    [5488,"You have pending changes in this chat session.","此聊天会话中有待处理的更改。"],
    [5489,"Open as Editor","作为编辑器打开"],
    [5490,"Open to the Side","在侧边打开"],
    [5493,"Unarchive","取消归档"],
    [5496,"Refresh Agent Sessions","刷新智能体会话"],
    [5497,"Find Agent Session","查找智能体会话"],
    [5498,"Refresh Agent Sessions","刷新智能体会话"],
    [5499,"Find Agent Session","查找智能体会话"],
    [5500,"Show Agent Sessions Sidebar","显示智能体会话侧边栏"],
    [5501,"Hide Agent Sessions Sidebar","隐藏智能体会话侧边栏"],
    [5504,"Failed","失败"],
    [5508,"Refreshing agent sessions...","正在刷新智能体会话..."],
    [5509,"New Session","新建会话"],
    [5510,"New Session","新建会话"],
    [5511,"New Session","新建会话"],
    [5512,"New Local Session","新建本地会话"],
    [5513,"New Background Session","新建后台会话"],
    [5514,"New Cloud Session","新建云会话"],
    [5515,"New {0}","新建 {0}"],
    [5517,"{0} files","{0} 个文件"],
    [5518,"Working...","正在运行..."],
    [5519,"Failed after {0}.","{0} 后失败。"],
    [5520,"Finished in {0}.","在 {0} 后完成。"],
    [5521,"Failed","失败"],
    [5522,"Finished","已完成"],
    [5523,"Agent Sessions","智能体会话"],
    [5524,"{0} agent sessions","{0} 个智能体会话"],
    [5530,"Current file context","当前文件上下文"],
    [5562,"Controls which URLs are automatically approved when requested by chat tools. Keys are URL patterns and values can be `true` to approve both requests and responses, `false` to deny, or an object with `approveRequest` and `approveResponse` properties for granular control.\n\nExamples:\n- `\"https://example.com\": true` - Approve all requests to example.com\n- `\"https://*.example.com\": true` - Approve all requests to any subdomain of example.com\n- `\"https://example.com/api/*\": { \"approveRequest\": true, \"approveResponse\": false }` - Approve requests but not responses for example.com/api paths","控制在聊天工具请求时哪些 URL 会得到自动批准。键是 URL 模式，值可以是 `true` 以表示批准请求和响应，可以是 `false` 以表示拒绝，还可以是包含 `approveRequest` 和 `approveResponse` 属性的对象，以用于进行细粒度控制。\r\n\r\n示例:\r\n- `\"https://example.com\": true` - 批准对 example.com 的所有请求\r\n- `\"https://*.example.com\": true` - 批准对 example.com 任意子域的所有请求\r\n- `\"https://example.com/api/*\": { \"approveRequest\": true, \"approveResponse\": false }` - 批准对 example.com/api 路径的请求，但不批准响应"],
    [5563,"Controls which tools are eligible for automatic approval. Tools set to 'false' will always present a confirmation and will never offer the option to auto-approve. The default behavior (or setting a tool to 'true') may result in the tool offering auto-approval options.","控制哪些工具有资格获得自动批准。设置为 `false` 的工具将始终提出确认，且从不提供自动批准选项。默认行为(或将工具设置为 `true`)可能使工具提供自动批准选项。"],
    [5564,"Controls which tools are eligible for automatic approval. Tools set to 'false' will always present a confirmation and will never offer the option to auto-approve. The default behavior (or setting a tool to 'true') may result in the tool offering auto-approval options.","控制哪些工具有资格获得自动批准。设置为 `false` 的工具将始终提出确认，且从不提供自动批准选项。默认行为(或将工具设置为 `true`)可能使工具提供自动批准选项。"],
    [5565,"Controls whether background throttling is suspended when a chat request is in progress, allowing the chat session to continue even when the window is not in focus.","控制进行聊天请求时是否暂停后台限流，让聊天会话在窗口未聚焦时也能继续。"],
    [5571,"Show welcome banner when chat is empty.","聊天为空时显示欢迎横幅。"],
    [5572,"Show chat agent sessions when chat is empty or to the side when chat view is wide enough.","聊天为空时显示聊天智能体会话；聊天视图足够宽时在侧边显示。"],
    [5573,"Automatically determine the orientation based on available space.","根据可用空间自动确定排列方向。"],
    [5574,"Display sessions vertically stacked unless a chat session is visible.","除非有聊天会话可见，否则垂直堆叠显示会话。"],
    [5575,"Display sessions side by side if space is sufficient.","空间足够时并排显示会话。"],
    [5576,"Controls the orientation of the chat agent sessions view when it is shown alongside the chat.","控制聊天智能体会话视图与聊天并排显示时的排列方向。"],
    [5577,"Show the title of the chat above the chat in the chat view.","在聊天视图的聊天内容上方显示聊天标题。"],
    [5578,"Controls whether a chat session should present the user with an OS notification when a response is received while the window is not in focus. This includes a window badge as well as notification toast.","控制在窗口未处于焦点且接收到响应时，聊天会话是否应向用户呈现 OS 通知。这包括窗口徽章和通知横幅。"],
    [5605,"When applying edits, show a progress animation in the code block pill. If disabled, shows the progress percentage instead.","应用编辑时，在代码块药丸形状中显示进度动画。如果禁用，则改为显示进度百分比。"],
    [5606,"Show status widget for free tier users.","向免费层级用户显示状态小组件。"],
    [5607,"Show status widget for anonymous users.","向匿名用户显示状态小组件。"],
    [5608,"Controls which user type should see the status widget in new chat sessions when quota is exceeded.","控制额度超出时，哪些用户类型会在新聊天会话中看到状态小组件。"],
    [5611,"Enables the default Marketplace for Model Context Protocol (MCP) servers.","为模型上下文协议(MCP)服务器启用默认商城。"],
    [5620,"This setting is deprecated and will be removed in future releases. Chat modes are now called custom agents and are located in `.github/agents`","此设置已弃用，将在未来的版本中移除。聊天模式现称为自定义智能体，位于 `.github/agents` 中"],
    [5623,"Use nested AGENTS.MD files","使用嵌套的 AGENTS.MD 文件"],
    [5624,"Controls whether instructions from nested `AGENTS.MD` files found in the workspace are listed in all chat requests. The language model can load these skills on-demand if the `read` tool is available.","控制是否在所有聊天请求中列出在工作区中找到的嵌套 `AGENTS.MD` 文件中的指令。如果 `read` 工具可用，语言模型可以按需加载这些技能。"],
    [5625,"Use Claude skills","使用 Claude 技能"],
    [5626,"Controls whether Claude skills found in the workspace and user home directories under `.claude/skills` are listed in all chat requests. The language model can load these skills on-demand if the `read` tool is available.","控制是否在所有聊天请求中列出在 `.claude/skills` 下的工作区和用户主目录中找到的 Claude 技能。如果 `read` 工具可用，语言模型可以按需加载这些技能。"],
    [5629,"Controls whether to show the todo list widget above the chat input. When enabled, the widget displays todo items created by the agent and updates as progress is made.","控制是否在聊天输入上方显示待办事项列表小组件。启用后，小组件显示智能体创建的待办事项，并随进度更新。"],
    [5631,"When enabled, todo items include detailed descriptions for implementation context. This provides more information but uses additional tokens and may slow down responses.","启用后，待办事项包含实现上下文的详细描述。这会提供更多信息，但同时会使用额外的令牌，可能导致响应变慢。"],
    [5636,"Controls whether to use an LLM to generate summary titles for thinking sections.","控制是否使用大语言模型为思考部分生成摘要标题。"],
    [5637,"Tool calls are shown separately, not collapsed into thinking.","工具调用单独显示，不折叠到思考内容中。"],
    [5638,"Tool calls are collapsed into thinking sections when thinking is present.","有思考内容时，将工具调用折叠到思考部分。"],
    [5639,"Tool calls are always collapsed, even without thinking.","始终折叠工具调用，即使没有思考内容也是如此。"],
    [5640,"Controls how tool calls are displayed in relation to thinking sections.","启用后，可折叠的思考部分将根据所选模式添加工具调用。"],
    [5644,"Controls whether the last session is restored in panel after restart.","控制重启后是否在面板中恢复上一次会话。"],
    [5645,"Controls whether the chat panel automatically exits after delegating a request to another session.","控制将请求委派给另一个会话后，聊天面板是否自动退出。"],
    [5646,"Enables the unification of GitHub Copilot extensions. When enabled, all GitHub Copilot functionality is served from the GitHub Copilot Chat extension. When disabled, the GitHub Copilot and GitHub Copilot Chat extensions operate independently.","启用统一 GitHub Copilot 扩展。启用后，所有 GitHub Copilot 功能均通过 GitHub Copilot 聊天助手扩展提供。禁用时，GitHub Copilot 和 GitHub Copilot 聊天助手扩展独立运行。"],
    [5647,"Whether the runSubagent tool is able to use custom agents. When enabled, the tool can take the name of a custom agent, but it must be given the exact name of the agent.","runSubagent 工具是否能使用自定义智能体。启用后，工具可获取自定义智能体的名称，但必须获得智能体的准确名称。"],
    [5654,"Approve results of tool","审批工具的结果"],
    [5657,"Details: {0}","详细信息: {0}"],
    [5669,"Chat: {0}","聊天: {0}"],
    [5670,"Untitled Chat","无标题聊天"],
    [5671,"New chat response.","新建聊天响应。"],
    [5681,"Terminal command, {0}","终端命令，{0}"],
    [5682,"Command: {0}, exit code: {1}","命令: {0}，退出代码: {1}"],
    [5683,"Command","命令"],
    [5684,"Output:","输出:"],
    [5685,"Click to focus this command in the terminal.","单击聚焦终端中的此命令。"],
    [5712,"Enable more AI features","启用更多 AI 功能"],
    [5720,"Chat: {0}","聊天: {0}"],
    [5721,"Untitled Chat","无标题聊天"],
    [5725,"Applying edits","正在应用编辑"],
    [5728,"Edited","已编辑"],
    [5734,"Skip?","是否跳过?"],
    [5735,"Activating MCP extensions...","正在激活 MCP 扩展..."],
    [5736,"Starting MCP servers {0}...","正在启动 MCP 服务器 {0}..."],
    [5742,"Open Changes","打开更改"],
    [5745,"Auto approved by {0}","已由 {0} 自动审批"],
    [5746,"Auto approved for this session","已对此会话自动审批"],
    [5747,"Auto approved for this workspace","已对此工作区自动审批"],
    [5748,"Auto approved for this profile","已对此配置文件自动审批"],
    [5749,"Edit","编辑"],
    [5751,"Waiting for tool '{0}' to respond...","等待工具 \"{0}\" 响应..."],
    [5753,"Manage Paid Premium Requests","管理付费高级请求"],
    [5756,"Click to Retry","单击以重试"],
    [5764,"current mode","当前模式"],
    [5765,"Proceed from {0}","从 {0} 继续"],
    [5767,"More options for {0}","{0} 的更多选项"],
    [5768,"Continue in {0}","在 {0} 中继续"],
    [5772,"Finished thinking and invoked {0} tool{1}","已完成思考并调用 {0} 个工具"],
    [5773,"Finished Thinking","思考完成"],
    [5782,"Chat Todo List","聊天待办事项列表"],
    [5783,"Cannot clear todos while a task is in progress","任务正在进行时，无法清除待办事项"],
    [5785,"Collapse Todos","折叠待办事项"],
    [5786,"Expand Todos","展开待办事项"],
    [5787,"Todos ({0}/{1})","待办事项({0}/{1})"],
    [5790,"Todos ({0}/{1})","待办事项({0}/{1})"],
    [5796,"Failed to save {0}: {1}","未能保存 {0}: {1}"],
    [5797,"Saving resources...","正在保存资源..."],
    [5798,"Saved resources to {0}","已将资源保存到 {0}"],
    [5799,"Pick folder to save resources","选取文件夹以保存资源"],
    [5800,"Save As...","另存为..."],
    [5802,"Skip","跳过"],
    [5807,"Auto approved by {0}","已由 {0} 自动审批"],
    [5808,"Auto approved for this session","已对此会话自动审批"],
    [5809,"Auto approved for this workspace","已对此工作区自动审批"],
    [5810,"Auto approved for this profile","已对此配置文件自动审批"],
    [5811,"Edit","编辑"],
    [5816,"All commands will be auto approved for this session","此会话的所有命令将得到自动批准"],
    [5817,"Disable","禁用"],
    [5818,"Allow","允许"],
    [5819,"Skip","跳过"],
    [5826,"Terminal output for {0}","{0} 的终端输出"],
    [5827,"Command: {0}","命令: {0}"],
    [5828,"No output was produced by the command.","命令未生成任何输出。"],
    [5829,"Command output is no longer available.","命令输出不再可用。"],
    [5830,"No output was produced by the command.","命令未生成任何输出。"],
    [5831,"Output truncated.","输出已截断。"],
    [5832,"No output was produced by the command.","命令未生成任何输出。"],
    [5833,"No output was produced by the command.","命令未生成任何输出。"],
    [5834,"Terminal is no longer available.","终端不再可用。"],
    [5835,"Command information is not available.","命令信息不可用。"],
    [5836,"Show Output","显示输出"],
    [5837,"Hide Output","隐藏输出"],
    [5838,"Show Output","显示输出"],
    [5839,"Show and Focus Terminal","显示并聚焦终端"],
    [5840,"Focus Terminal","聚焦终端"],
    [5841,"Focus Terminal","聚焦终端"],
    [5842,"Allow and Review","允许和审阅"],
    [5845,"Allow and Skip Reviewing Result","允许并跳过审阅结果"],
    [5851,"Allow","允许"],
    [5852,"Skip Results","跳过结果"],
    [5853,"Approve Tool Result","审批工具结果"],
    [5854,"No results to display","没有可显示的结果"],
    [5855,"No displayable results","无可显示结果"],
    [5856,"Contributes chat context integrations to the chat widget.","向聊天小组件提供聊天上下文集成。"],
    [5857,"A unique identifier for this item.","此项的唯一标识符。"],
    [5858,"The icon associated with this chat context item.","与此聊天上下文项关联的图标。"],
    [5859,"A user-friendly name for this item which is used for display in menus.","此项的用户友好名称，用于在菜单中显示。"],
    [5880,"All Session Changes","所有会话更改"],
    [5896,"View All Changes","查看所有更改"],
    [5917,"Keep","保留"],
    [5918,"Undo","撤消"],
    [5926,"The current editor is currently being modified","当前编辑器正在被修改"],
    [5930,"The cursor is inside a change range made by chat editing.","光标位于聊天编辑所做的更改范围内。"],
    [5971,"Loading...","正在加载..."],
    [5982,"{0} line {1}","{0} 第 {1} 行"],
    [5983,"{0} lines {1} to {2}","{0} 第 {1} 至 {2} 行"],
    [6007,"1 file ready to merge","1 个文件可合并"],
    [6008,"{0} files ready to merge","{0} 个文件可合并"],
    [6010,"Worktree Changes","工作树更改"],
    [6030,"Chat Management Editor","聊天管理编辑器"],
    [6031,"Models Management Editor","模型管理编辑器"],
    [6032,"Manage Language Models","管理语言模型"],
    [6033,"Clear Models Search Results","清除模型搜索结果"],
    [6034,"The color of the Chat Management editor splitview sash border.","聊天管理编辑器拆分视图窗体边框的颜色。"],
    [6035,"Usage","使用情况"],
    [6036,"Models","模型"],
    [6037,"Sections","部分"],
    [6039,"Free","免费"],
    [6040,"Upgrade to Copilot Pro+","升级到 Copilot Pro+"],
    [6041,"Upgrade to Copilot Pro","升级到 Copilot Pro"],
    [6042,"Upgrade to Copilot Pro","升级到 Copilot Pro"],
    [6043,"Use AI Features","使用 AI 功能"],
    [6044,"Enable more AI Features","启用更多 AI 功能"],
    [6045,"Enable AI Features","启用 AI 功能"],
    [6046,"Sign in to use AI Features","登录以使用 AI 功能"],
    [6052,"Icon of the AI Management editor label.","AI 管理编辑器标签的图标。"],
    [6053,"Icon of the Models Management editor label.","模型管理编辑器标签的图标。"],
    [6054,"Manage Copilot","管理 Copilot"],
    [6055,"Language Models","语言模型"],
    [6056,"Visible","可见"],
    [6057,"Hidden","隐藏"],
    [6058,"Multiplier","乘数"],
    [6059,"Context Size","上下文大小"],
    [6060,"Input","输入"],
    [6061,"Output","输出"],
    [6062,"Capabilities","功能"],
    [6063,"Tools","工具"],
    [6064,"Vision","视觉"],
    [6065,"Agent Mode","智能体模式"],
    [6066,"Filter","筛选器"],
    [6067,"Group by {0}","按 {0} 分组"],
    [6068,"Filter by {0}","按 {0} 筛选"],
    [6069,"Filter by {0}","按 {0} 筛选"],
    [6070,"Filter by {0}","按 {0} 筛选"],
    [6071,"Visible","可见"],
    [6072,"Hidden","已隐藏"],
    [6073,"Tools","工具"],
    [6074,"Vision","视觉"],
    [6075,"Agent Mode","智能体模式"],
    [6076,"Provider","提供商"],
    [6077,"Visibility","可见性"],
    [6079,"Expand","展开"],
    [6080,"Collapse","折叠"],
    [6081,"Hide","隐藏"],
    [6082,"Show","显示"],
    [6083,"Hide in the chat model picker","在聊天模型选取器中隐藏"],
    [6084,"Show in the chat model picker","在聊天模型选取器中显示"],
    [6085,"This model is hidden in the chat model picker","此模型在聊天模型选取器中隐藏"],
    [6086,"Every chat message counts {0} towards your premium model request quota","每条聊天消息计入你的高级模型请求额度 {0}"],
    [6087,"Context Size","上下文大小"],
    [6088,"Input","输入"],
    [6089,"Output","输出"],
    [6090,"Tools","工具"],
    [6091,"Vision","视觉"],
    [6092,"Manage {0}...","管理 {0}..."],
    [6093,"Type to search...","键入以搜索..."],
    [6094,"Clear Search","清除搜索"],
    [6096,"Add Models...","添加模型..."],
    [6097,"Name","名称"],
    [6098,"Provider","提供商"],
    [6099,"Context Size","上下文大小"],
    [6100,"Capabilities","功能"],
    [6101,"Multiplier","乘数"],
    [6102,"{0} Models","{0} 提供程序"],
    [6103,"Visible Models","可见模型"],
    [6104,"Hidden Models","隐藏的模型"],
    [6105,"{0} from {1}","{0}，来自 {1}"],
    [6106,"Context size: {0} input tokens and {1} output tokens","上下文大小：{0} 个输入 Token，{1} 个输出 Token"],
    [6107,"Capabilities: {0}","功能：{0}"],
    [6108,"Every chat message counts {0} towards your premium model request quota","每条聊天消息计入你的高级模型请求额度 {0}"],
    [6109,"This model is visible in the chat model picker","此模型在聊天模型选择器中可见"],
    [6110,"This model is hidden in the chat model picker","此模型在聊天模型选择器中隐藏"],
    [6111,"Language Models","语言模型"],
    [6112,"Manage {0}...","管理 {0}..."],
    [6113,"Inline Suggestions","内联建议"],
    [6114,"Chat messages","聊天消息"],
    [6115,"Inline Suggestions","内联建议"],
    [6116,"Chat messages","聊天消息"],
    [6117,"Premium requests","高级请求"],
    [6118,"Additional paid premium requests enabled.","已启用其他付费高级请求。"],
    [6119,"Allowance resets {0}.","限额重置为 {0}。"],
    [6120,"Included","已包含"],
    [6121,"Included","已包含"],
    [6122,"Limited","受限"],
    [6165,"By continuing with {0} Copilot, you agree to {1}'s [Terms]({2}) and [Privacy Statement]({3})","继续使用 {0} Copilot 即表示你同意 {1} 的[条款]({2})和[隐私声明]({3})"],
    [6166,"Approve results of {0}? Result: ","是否批准 {0} 的结果?结果:"],
    [6173,"Icon identifier (codicon ID) for the chat session editor tab. For example, \"$(github)\" or \"$(cloud)\".","聊天会话编辑器选项卡的图标标识符(codicon ID)。例如 \"$(github)\" 或 \"$(cloud)\"。"],
    [6174,"Icon path when a light theme is used","使用浅色主题时的图标路径"],
    [6175,"Icon path when a dark theme is used","使用深色主题时的图标路径"],
    [6176,"Order in which this item should be displayed.","此项的显示顺序。"],
    [6177,"Alternative identifiers for backward compatibility.","用于向后兼容的备用标识符。"],
    [6178,"Title text to display in the chat welcome view for this session type.","要在此会话类型的聊天欢迎视图中显示的标题文本。"],
    [6179,"Message text (supports markdown) to display in the chat welcome view for this session type.","要在此会话类型的聊天欢迎视图中显示的消息文本(支持 Markdown)。"],
    [6180,"Tips text (supports markdown and theme icons) to display in the chat welcome view for this session type.","要在此会话类型的聊天欢迎视图中显示的提示文本(支持 Markdown 和主题图标)。"],
    [6181,"Placeholder text to display in the chat input box for this session type.","要在此会话类型的聊天输入框中显示的占位符文本。"],
    [6185,"Whether this chat session supports attaching MCP resources.","此聊天会话是否支持附加 MCP 资源。"],
    [6186,"Whether this chat session supports attaching images.","此聊天会话是否支持附加图像。"],
    [6187,"Whether this chat session supports attaching search results.","此聊天会话是否支持附加搜索结果。"],
    [6188,"Whether this chat session supports attaching instructions.","此聊天会话是否支持附加指令。"],
    [6189,"Whether this chat session supports attaching source control changes.","此聊天会话是否支持附加源代码管理更改。"],
    [6190,"Whether this chat session supports attaching problems.","此聊天会话是否支持附加问题。"],
    [6191,"Whether this chat session supports attaching symbols.","此聊天会话是否支持附加符号。"],
    [6192,"Commands available for this chat session, which the user can invoke with a `/`.","可用于此聊天会话的命令，用户可使用 `/` 进行调用。"],
    [6193,"A short name by which this command is referred to in the UI, e.g. `fix` or `explain` for commands that fix an issue or explain code. The name should be unique among the commands provided by this participant.","在 UI 中引用此命令时使用的短名称，例如使用 `fix` 或 `explain` 引用可修复问题或解释代码的命令。名称在此参与者提供的命令中应是唯一的。"],
    [6194,"A description of this command.","此命令的说明。"],
    [6195,"A condition which must be true to enable this command.","启用命令时必须为 true 的条件。"],
    [6196,"Whether delegation is supported. Default is false. Note that enabling this is experimental and may not be respected at all times.","是否支持委派。默认值为 true。"],
    [6197,"Create chat session","创建聊天会话"],
    [6200,"Waiting for confirmation: {0}","正在等待确认：{0}"],
    [6202,"New {0} with Prompt","新建带提示的 {0}"],
    [6204,"New {0}","新建 {0}"],
    [6205,"Pick Option","选择选项"],
    [6208,"Agent Sessions","智能体会话"],
    [6209,"Agent Sessions","智能体会话"],
    [6210,"1 session","1 个会话"],
    [6211,"{0} sessions","{0} 个会话"],
    [6212,"Last Activity: {0}","上一个活动: {0}"],
    [6214,"History","历史记录"],
    [6216,"More...","更多..."],
    [6222,"Chat setup failed. Would you like to try again?","聊天设置失败。要重试吗？"],
    [6224,"Explain","解释"],
    [6226,"Code Review","代码审查"],
    [6227,"Generate Docs","生成文档"],
    [6228,"Generate Tests","生成测试"],
    [6229,"Enabling AI features","正在启用 AI 功能"],
    [6230,"Disabling AI features","正在禁用 AI 功能"],
    [6231,"Use AI Features with Copilot for free...","通过 Copilot 免费使用 AI 功能..."],
    [6232,"Sign in to use AI features","登录以使用 AI 功能"],
    [6233,"Sign in to use AI features...","登录以使用 AI 功能..."],
    [6234,"Upgrade to GitHub Copilot Pro","升级到 GitHub Copilot Pro"],
    [6236,"Manage GitHub Copilot Overages","管理 GitHub Copilot 超额用量"],
    [6238,"Learn How to Hide AI Features","了解如何隐藏 AI 功能"],
    [6239,"Getting chat ready...","正在准备聊天..."],
    [6240,"Failed to sign in to {0}. Would you like to try again?","登录 {0} 失败。要重试吗？"],
    [6241,"You must be signed in to use AI features.","必须登录才能使用 AI 功能。"],
    [6243,"An error occurred while setting up chat. Would you like to try again?","设置聊天时发生错误。要重试吗？"],
    [6245,"What is your {0} instance?","你的 {0} 实例是什么？"],
    [6246,"i.e. \"octocat\" or \"https://octocat.ghe.com\"...","例如 \"octocat\" 或 \"https://octocat.ghe.com\"..."],
    [6247,"Will resolve to {0}","将解析为 {0}"],
    [6248,"You must enter a valid {0} instance (i.e. \"octocat\" or \"https://octocat.ghe.com\")","必须输入有效的 {0} 实例（例如 \"octocat\" 或 \"https://octocat.ghe.com\"）"],
    [6250,"Scaffold a new workspace in VS Code","在 VS Code 中搭建新工作区"],
    [6251,"You need to set up GitHub Copilot and be signed in to use Chat.","需要设置 GitHub Copilot 并登录才能使用聊天。"],
    [6252,"You need to trust this workspace to use Chat.","需要信任此工作区才能使用聊天。"],
    [6253,"Getting chat ready...","正在准备聊天..."],
    [6254,"Failed to get a response. Please try again.","获取回复失败。请重试。"],
    [6255,"Chat is almost ready...","聊天即将准备就绪..."],
    [6256,"Chat took too long to get ready. Please ensure that the extension `{0}` is installed and enabled.","准备聊天耗时过长。请确保已安装并启用扩展 `{0}`。"],
    [6257,"Chat took too long to get ready. Please ensure you are signed in to {0} and that the extension `{1}` is installed and enabled.","准备聊天耗时过长。请确保已登录 {0}，并已安装和启用扩展 `{1}`。"],
    [6258,"Signing in to {0}...","正在登录 {0}..."],
    [6259,"Getting chat ready...","正在准备聊天..."],
    [6260,"Chat setup failed.","聊天设置失败。"],
    [6261,"Generate","生成"],
    [6262,"Modify","修改"],
    [6264,"Explain","解释"],
    [6265,"Modify","修改"],
    [6266,"Generate","生成"],
    [6267,"Explain","解释"],
    [6269,"Ask questions about VS Code","询问有关 VS Code 的问题"],
    [6270,"Ask about your workspace","询问有关工作区的问题"],
    [6271,"Ask how to do something in the terminal","询问如何在终端中执行操作"],
    [6272,"AI features are currently only supported in trusted workspaces.","AI 功能目前仅在受信任的工作区中受支持。"],
    [6273,"Continue with {0}","使用 {0} 继续"],
    [6274,"Continue with {0}","使用 {0} 继续"],
    [6275,"Continue with {0}","使用 {0} 继续"],
    [6276,"Continue with {0}","使用 {0} 继续"],
    [6277,"Use AI Features","使用 AI 功能"],
    [6278,"Skip for now","暂时跳过"],
    [6279,"Start using AI Features","开始使用 AI 功能"],
    [6280,"Enable more AI features","启用更多 AI 功能"],
    [6281,"Sign in to use AI Features","登录以使用 AI 功能"],
    [6282,"Start using AI Features","开始使用 AI 功能"],
    [6283,"By continuing, you agree to {0}'s [Terms]({1}) and [Privacy Statement]({2}).","继续操作即表示你同意 {0} 的[条款]({1})和[隐私声明]({2})。"],
    [6284,"By continuing, you agree to {0}'s [Terms]({1}) and [Privacy Statement]({2}). {3} Copilot may show [public code]({4}) suggestions and use your data to improve the product. You can change these [settings]({5}) anytime.","继续操作即表示你同意 {0} 的[条款]({1})和[隐私声明]({2})。{3} Copilot 可能显示[公共代码]({4})建议，并使用你的数据改进产品。你可以随时更改这些[设置]({5})。"],
    [6285,"Gauge foreground color.","仪表前景色。"],
    [6286,"Gauge background color.","仪表背景色。"],
    [6287,"Gauge border color.","仪表边框颜色。"],
    [6288,"Gauge warning foreground color.","仪表警告前景色。"],
    [6289,"Gauge warning background color.","仪表警告背景色。"],
    [6290,"Gauge error foreground color.","仪表错误前景色。"],
    [6291,"Gauge error background color.","仪表错误背景色。"],
    [6292,"Copilot Usage","Copilot 用量"],
    [6293,"Manage Chat","管理聊天"],
    [6294,"Manage Chat","管理聊天"],
    [6295,"Inline Suggestions","内联建议"],
    [6296,"Chat messages","聊天消息"],
    [6297,"Premium requests","高级请求"],
    [6298,"Allowance resets {0}.","额度将于 {0} 重置。"],
    [6299,"Upgrade to GitHub Copilot Pro","升级到 GitHub Copilot Pro"],
    [6300,"Copilot Usage","Copilot 用量"],
    [6301,"Limited","有限"],
    [6302,"Inline Suggestions","内联建议"],
    [6303,"Limited","有限"],
    [6304,"Chat messages","聊天消息"],
    [6305,"Agent Sessions","智能体会话"],
    [6306,"View Agent Sessions","查看智能体会话"],
    [6307,"View Agent Sessions","查看智能体会话"],
    [6308,"$(loading~spin) {0} in progress","$(loading~spin) {0} 正在进行"],
    [6309,"Inline Suggestions","内联建议"],
    [6312,"Model: {0}","模型：{0}"],
    [6316,"By continuing with {0} Copilot, you agree to {1}'s [Terms]({2}) and [Privacy Statement]({3})","继续使用 {0} Copilot 即表示你同意 {1} 的[条款]({2})和[隐私声明]({3})"],
    [6317,"Set up Copilot to use AI features.","设置 Copilot 以使用 AI 功能。"],
    [6318,"Sign in to enable more Copilot AI features.","登录以启用更多 Copilot AI 功能。"],
    [6319,"Enable Copilot to use AI features.","启用 Copilot 以使用 AI 功能。"],
    [6320,"Sign in to use Copilot AI features.","登录以使用 Copilot AI 功能。"],
    [6321,"Use AI Features","使用 AI 功能"],
    [6322,"Enable more AI Features","启用更多 AI 功能"],
    [6323,"Enable AI Features","启用 AI 功能"],
    [6324,"Sign in to use AI Features","登录以使用 AI 功能"],
    [6327,"Manage paid premium requests","管理付费高级请求"],
    [6328,"Included","已包含"],
    [6329,"+{0} requests","+{0} 次请求"],
    [6331,"Additional paid premium requests enabled.","已启用额外的付费高级请求。"],
    [6332,"Additional paid premium requests disabled.","已禁用额外的付费高级请求。"],
    [6333,"All files","所有文件"],
    [6335,"Next edit suggestions","下一处编辑建议"],
    [6336,"Cancel Snooze","取消暂时隐藏"],
    [6337,"Hide suggestions for 5 min","隐藏建议 5 分钟"],
    [6338,"Hide inline suggestions for 5 min","隐藏内联建议 5 分钟"],
    [6340,"Inline suggestions are hidden for the remaining duration","在剩余时间内隐藏内联建议"],
    [6341,"+5 min","+5 分钟"],
    [6342,"Snooze additional 5 min","再暂时隐藏 5 分钟"],
    [6343,"Currently selected","当前已选择"],
    [6344,"Select a model for {0}","为 {0} 选择模型"],
    [6345,"Copilot status","Copilot 状态"],
    [6346,"Finish Setup","完成设置"],
    [6347,"Copilot disabled","Copilot 已禁用"],
    [6348,"{0} agent sessions in progress","{0} 个智能体会话正在进行"],
    [6349,"1 agent session in progress","1 个智能体会话正在进行"],
    [6350,"Signed out","已退出登录"],
    [6351,"Chat quota reached","已达到聊天额度上限"],
    [6352,"Inline suggestions quota reached","已达到内联建议额度上限"],
    [6353,"Quota reached","已达到额度上限"],
    [6354,"Inline suggestions disabled","内联建议已禁用"],
    [6355,"Inline suggestions snoozed","内联建议已暂时隐藏"],
    [6356,"Copilot Status","Copilot 状态"],
    [6357,"You've reached the limit for chat messages. Try Copilot Pro for free.","你已达到聊天消息上限。免费试用 Copilot Pro。"],
    [6360,"You've reached the limit for chat messages.","你已达到聊天消息上限。"],
    [6363,"Recent Sessions","最近的会话"],
    [6364,"All Sessions","所有会话"],
    [6365,"Show All Sessions","显示所有会话"],
    [6366,"Show Recent Sessions","显示最近的会话"],
    [6367,"Recent Sessions","最近的会话"],
    [6368,"All Sessions","所有会话"],
    [6369,"Show All Sessions","显示所有会话"],
    [6370,"Show Recent Sessions","显示最近的会话"],
    [6372,"{0} Agent Session","{0} 智能体会话"],
    [6373,"Chat: {0}","聊天：{0}"],
    [6420,"without approval","未经审批"],
    [6421,"without reviewing result","不查看结果"],
    [6422,"Allow in this Session","在此会话中允许"],
    [6423,"Allow this tool to run in this session without confirmation.","允许此工具在此会话中运行而无需确认。"],
    [6424,"Allow in this Workspace","此工作区中允许"],
    [6425,"Allow this tool to run in this workspace without confirmation.","允许此工具在此工作区中运行而无需确认。"],
    [6426,"Always Allow","始终允许"],
    [6427,"Always allow this tool to run without confirmation.","始终允许此工具运行而无需确认。"],
    [6428,"Allow Tools from {0} in this Session","允许此会话中来自 {0} 的工具"],
    [6429,"Allow all tools from this server to run in this session without confirmation.","允许此服务器中的所有工具在此会话中运行，无需确认。"],
    [6430,"Allow Tools from {0} in this Workspace","允许此工作区中来自 {0} 的工具"],
    [6431,"Allow all tools from this server to run in this workspace without confirmation.","允许此服务器中的所有工具在此工作区中运行，无需确认。"],
    [6432,"Always Allow Tools from {0}","始终允许来自 {0} 的工具"],
    [6433,"Always allow all tools from this server to run without confirmation.","始终允许此服务器中的所有工具运行，无需确认。"],
    [6434,"Allow Without Review in this Session","在此会话中允许，无需审核"],
    [6435,"Allow results from this tool to be sent without confirmation in this session.","允许在此会话中发送此工具的结果，无需确认。"],
    [6436,"Allow Without Review in this Workspace","在此工作区中允许，无需审核"],
    [6437,"Allow results from this tool to be sent without confirmation in this workspace.","允许在此工作区中发送此工具的结果，无需确认。"],
    [6438,"Always Allow Without Review","始终允许，无需审核"],
    [6439,"Always allow results from this tool to be sent without confirmation.","始终允许发送此工具的结果，无需确认。"],
    [6440,"Allow Tools from {0} Without Review in this Session","允许此会话中来自 {0} 的工具，无需审核"],
    [6441,"Allow results from all tools from this server to be sent without confirmation in this session.","允许在此会话中发送来自此服务器的所有工具的结果，无需确认。"],
    [6442,"Allow Tools from {0} Without Review in this Workspace","允许此工作区中来自 {0} 的工具，无需审核"],
    [6443,"Allow results from all tools from this server to be sent without confirmation in this workspace.","允许在此工作区中发送来自此服务器的所有工具的结果，无需确认。"],
    [6444,"Always Allow Tools from {0} Without Review","始终允许来自 {0} 的工具，无需审核"],
    [6445,"Always allow results from all tools from this server to be sent without confirmation.","始终允许发送来自此服务器的所有工具的结果，无需确认。"],
    [6446,"Continue without reviewing any tool results","继续，无需审核任何工具结果"],
    [6447,"Run any tool without approval","在未经批准的情况下运行任何工具"],
    [6448,"Configure for this workspace only","仅为此工作区配置"],
    [6449,"Configure session tool approvals","配置会话工具审批"],
    [6450,"Configure workspace tool approvals","配置工作区工具审批"],
    [6451,"Configure global tool approvals","配置全局工具审批"],
    [6452,"Use VS Code features","使用 VS Code 功能"],
    [6453,"Execute code and applications on your machine","在你的计算机上执行代码和应用程序"],
    [6454,"Read files in your workspace","读取工作区中的文件"],
    [6455,"Allow tool to execute?","允许工具执行吗?"],
    [6456,"Run the '{0}' tool?","是否运行 \"{0}\" 工具?"],
    [6457,"Auto approval for '{0}' is restricted via {1}.","“{0}”的自动审批通过“{1}”受到限制。"],
    [6458,"Auto approval for '{0}' is restricted via {1}.","“{0}”的自动审批通过“{1}”受到限制。"],
    [6468,"Add Premium Models","添加高级模型"],
    [6470,"Add Premium Models","添加高级模型"],
    [6483,"Select the custom agents to open and configure visibility in the agent picker","在智能体选取器中选择要打开并配置可见性的自定义智能体"],
    [6485,"Custom Agents","自定义智能体"],
    [6487,"Configure Custom Agents...","配置自定义智能体..."],
    [6488,"Configure Custom Agents...","配置自定义智能体..."],
    [6494,"New Custom Agent...","新建自定义智能体..."],
    [6501,"Enter the name of the agent file","输入智能体文件的名称"],
    [6504,"Enter a new name of the agent file","输入智能体文件的新名称"],
    [6509,"Select a location to create the agent file in...","选择创建智能体文件的位置..."],
    [6512,"Select a location to move the agent file to...","选择要将智能体文件移动到的位置..."],
    [6515,"Select a location to copy the agent file to...","选择要将智能体文件复制到的位置..."],
    [6518,"Learn how to configure custom agents","了解如何配置自定义智能体"],
    [6521,"No agent source folders found.","找不到智能体来源文件夹。"],
    [6522,"Show help on prompt files","显示有关提示文件的帮助"],
    [6523,"Show help on instruction files","显示有关指令文件的帮助"],
    [6524,"Show help on custom agent files","显示有关自定义智能体文件的帮助"],
    [6528,"Create new custom agent...","创建新的自定义智能体..."],
    [6533,"Hidden from chat view agent picker. Click to show.","对聊天视图的智能体选取器隐藏。单击以显示。"],
    [6534,"Hide from agent picker","在智能体选取器中隐藏"],
    [6536,"Workspace","工作区"],
    [6537,"Agent Instructions","智能体指令"],
    [6538,"Extensions","扩展"],
    [6539,"User Data","用户数据"],
    [6540,"{0} (hidden)","{0} (隐藏)"],
    [6541,"Hidden from chat view agent picker","对聊天视图的智能体选取器隐藏"],
    [6552,"An external application wants to create a custom agent with content from a URL. Do you want to continue by selecting a destination folder and name?","外部应用程序想要创建包含 URL 内容的自定义智能体。是否要通过选择目标文件夹和名称继续操作?"],
    [6562,"Save As Prompt File","另存为提示文件"],
    [6563,"Save as prompt file","另存为提示文件"],
    [6564,"Save As Agent File","另存为智能体文件"],
    [6565,"Save as agent file","另存为智能体文件"],
    [6566,"Save As Instructions File","另存为指令文件"],
    [6567,"Save as instructions file","另存为指令文件"],
    [6586,"Suggested Actions","建议的操作"],
    [6587,"Suggested prompt: {0}, {1}","建议的提示: {0}，{1}"],
    [6590,"Edit Prompt File","编辑提示文件"],
    [6622,"True when focus is in the chat terminal output region.","当焦点位于聊天终端输出区域时为 True。"],
    [6623,"The 'kind' of the current agent.","当前智能体的“类型”。"],
    [6628,"True when the chat agent supports attachments.","当聊天智能体支持附件时为 true。"],
    [6636,"True when the chat is in a contributed chat session that has available 'models' to display.","当聊天处于参与的聊天会话中且该会话有可用的“模型”显示时为 True。"],
    [6640,"True when the current chat session has no requests.","当前聊天会话没有请求时为 true。"],
    [6646,"True when a chat elicitation request is pending.","当聊天诱导请求挂起时为 true。"],
    [6648,"True when the chat has custom agents available.","如果聊天具有可用的自定义智能体，则为 True。"],
    [6649,"True when agent mode is disabled by organization policy.","组织策略禁用智能体模式时为 true。"],
    [6651,"True when the chat session viewer uses the new combined style.","聊天会话查看器使用新的合并样式时为 true。"],
    [6652,"If the agent sessions view in the chat view is limited to show recent sessions only.","聊天视图中的智能体会话视图是否仅显示最近的会话。"],
    [6653,"Orientation of the agent sessions view in the chat view.","聊天视图中智能体会话视图的排列方向。"],
    [6654,"Position of the agent sessions view in the chat view.","聊天视图中智能体会话视图的位置。"],
    [6655,"The type of the current agent session item.","当前智能体会话项的类型。"],
    [6656,"True when the current agent session item has changes.","当前智能体会话项有更改时为 true。"],
    [6657,"True when the agent session item is archived.","智能体会话项已归档时为 true。"],
    [6658,"True when the agent session item is read.","智能体会话项已读时为 true。"],
    [6659,"True when the agent session is currently active (not deletable).","智能体会话当前处于活动状态（不可删除）时为 true。"],
    [6660,"True when focusing a KaTeX math element.","聚焦 KaTeX 数学元素时为 true。"],
    [6661,"Changes to {0} files","对 {0} 个文件的更改"],
    [6676,"New Chat","新建聊天"],
    [6677,"Delete","删除"],
    [6678,"Allow requests to {0}","允许请求 {0}"],
    [6679,"Allow responses from {0}","允许来自 {0} 的响应"],
    [6680,"Allow requests to...","允许请求..."],
    [6681,"Configure URL Approvals...","配置 URL 审批..."],
    [6682,"Select URL pattern to approve","选择要批准的 URL 模式"],
    [6683,"Make requests without confirmation","无需确认即发出请求"],
    [6684,"Allow responses without confirmation","无需确认即允许响应"],
    [6685,"Approve all","全部批准"],
    [6686,"Deny all","全部拒绝"],
    [6687,"requests","请求"],
    [6688,"responses","回复"],
    [6689,"Approves {0}","批准 {0}"],
    [6690,"No approvals","无审批"],
    [6691,"More Options...","更多选项..."],
    [6692,"Open settings","打开设置"],
    [6698,"Condition which must be true to show this language model chat provider in the Manage Models list.","必须为 true 才能在“管理模型”列表中显示此语言模型聊天提供程序的条件。"],
    [6708,"{0} of {1} binary data","{0} 二进制数据(共 {1})"],
    [6710,"Contributes {0} for chat prompts.","为聊天提示提供 {0}。"],
    [6711,"Identifier for this file. Must be unique within this extension for this contribution point.","此文件的标识符。对于此贡献点，在此扩展中必须唯一。"],
    [6712,"Path to the file relative to the extension root.","文件相对于扩展根目录的路径。"],
    [6713,"(Optional) Description of the file.","(可选)文件说明。"],
    [6714,"Extension '{0}' cannot register {1} entry with invalid name '{2}'.","扩展 \"{0}\" 无法注册具有无效名称 \"{2}\" 的 {1} 项。"],
    [6715,"Extension '{0}' cannot register {1} entry '{2}' without path.","扩展 \"{0}\" 无法注册没有路径的 {1} 项 \"{2}\"。"],
    [6716,"Extension '{0}' cannot register {1} entry '{2}' without description.","扩展 \"{0}\" 无法注册没有描述的 {1} 项 \"{2}\"。"],
    [6717,"Extension '{0}' {1} entry '{2}' path resolves outside the extension.","扩展 \"{0}\" 的 {1} 项 \"{2}\" 路径解析在扩展之外。"],
    [6718,"Failed to register {0} entry '{1}': {2}","未能注册 {0} 项 \"{1}\": {2}"],
    [6723,"Instructions for the workspace","针对工作区的指令"],
    [6724,"Instructions for folder '{0}'","针对文件夹 \"{0}\" 的指令"],
    [6726,"Rename to 'agent'","重命名为 \"agent\""],
    [6727,"Migrate to custom agent file","迁移到自定义智能体文件"],
    [6728,"Update to '{0}'","更新到 \"{0}\""],
    [6729,"Expand to {0} tools","展开为 {0} 个工具"],
    [6730,"Update all tool names","更新所有工具名称"],
    [6731,"Add Prompt Header","添加提示标头"],
    [6732,"Handoff Example","转接"],
    [6733,"The name of the instruction file as shown in the UI. If not set, the name is derived from the file name.","UI 中显示的指令文件的名称。如果未设置，则名称从文件名派生。"],
    [6734,"The description of the instruction file. It can be used to provide additional context or information about the instructions and is passed to the language model as part of the prompt.","指令文件的说明。它可用于提供有关指令的其他上下文或信息，并传递到语言模型作为提示的一部分。"],
    [6735,"One or more glob pattern (separated by comma) that describe for which files the instructions apply to. Based on these patterns, the file is automatically included in the prompt, when the context contains a file that matches one or more of these patterns. Use `**` when you want this file to always be added.\nExample: `**/*.ts`, `**/*.js`, `client/**`","一个或多个 glob 模式(用逗号分隔)，用于描述指令应用于哪些文件。根据这些模式，当上下文包含与其中一个或多个模式匹配的文件时，该文件会自动包含在提示中。如果希望始终添加此文件，请使用 `**`。\r\n示例: `**/*.ts`、`**/*.js`、`client/**`"],
    [6736,"The name of the agent as shown in the UI.","智能体在 UI 中显示的名称。"],
    [6737,"The description of the custom agent, what it does and when to use it.","有关自定义智能体及其作用和使用时机的说明。"],
    [6738,"The argument-hint describes what inputs the custom agent expects or supports.","参数提示描述自定义智能体期望或支持的输入。"],
    [6739,"Specify the model that runs this custom agent.","指定运行此自定义智能体的模型。"],
    [6740,"The set of tools that the custom agent has access to.","自定义智能体可访问的工具集。"],
    [6741,"The target to which the header attributes like tools apply to. Possible values are `github-copilot` and `vscode`.","标头属性(如工具)应用的目标。可能的值为 `github-copilot` 和 `vscode`。"],
    [6742,"Whether the agent can be used as a subagent.","该智能体是否可用作子智能体。"],
    [6743,"The name of the prompt. This is also the name of the slash command that will run this prompt.","提示的名称。这也是将运行此提示的 / 命令的名称。"],
    [6744,"The description of the reusable prompt, what it does and when to use it.","有关可重用提示及其作用和使用时机的说明。"],
    [6745,"The argument-hint describes what inputs the prompt expects or supports.","参数提示描述提示期望或支持的输入。"],
    [6746,"The model to use in this prompt.","要在此提示中使用的模型。"],
    [6747,"The tools to use in this prompt.","要在此提示中使用的工具。"],
    [6748,"ToolSet: {0}\n\n","工具集: {0}\r\n\r\n"],
    [6749,"Note: This attribute is not used when target is github-copilot.","注意: 当目标是 github-copilot 时，不使用此属性。"],
    [6750,"- Name: {0}","- 名称: {0}"],
    [6751,"- Family: {0}","- 系列: {0}"],
    [6752,"- Vendor: {0}","- 供应商: {0}"],
    [6753,"Built-in agent","内置智能体"],
    [6754,"Custom agent","自定义智能体"],
    [6755,"The agent to use when running this prompt.","运行此提示时要使用的智能体。"],
    [6756,"**Built-in agents:**","**内置智能体:**"],
    [6757,"**Custom agents:**","**自定义智能体:**"],
    [6758,"Custom agent","自定义智能体"],
    [6759,"Possible handoff actions when the agent has completed its task.","智能体完成任务后可能的转接操作。"],
    [6760,"Note: This attribute is not used when target is github-copilot.","注意: 当目标是 github-copilot 时，不使用此属性。"],
    [6761,"Chat modes have been renamed to agents. Please move this file to {0}","聊天模式已重命名为智能体。请将此文件移动到 {0}"],
    [6762,"Chat modes have been renamed to agents. Please move the file to {0}","聊天模式已重命名为智能体。请将该文件移动到 {0}"],
    [6763,"Invalid file reference '{0}'.","无效的文件引用“{0}”。"],
    [6764,"File '{0}' not found at '{1}'.","在“{1}”中找不到文件“{0}”。"],
    [6765,"Tool or toolset '{0}' has been renamed, use '{1}' instead.","工具或工具集 \"{0}\" 已重命名，请改用 \"{1}\"。"],
    [6766,"Tool or toolset '{0}' has been renamed, use the following tools instead: {1}","工具或工具集 '{0}' 已重命名，请改用以下工具：{1}"],
    [6767,"Unknown tool or toolset '{0}'.","未知工具或工具集“{0}”。"],
    [6768,"Tool or toolset '{0}' also needs to be enabled in the header.","工具或工具集 \"{0}\" 也需要在标头中启用。"],
    [6769,"Attribute '{0}' is not supported in prompt files. Supported: {1}.","提示文件中不支持属性“{0}”。受支持: {1}。"],
    [6770,"Attribute '{0}' is not supported in custom GitHub Copilot agent files. Supported: {1}.","自定义 GitHub Copilot 智能体文件中不支持属性 \"{0}\"。受支持: {1}。"],
    [6771,"Attribute '{0}' is ignored when running locally in VS Code.","在 VS Code 本地运行时忽略属性 \"{0}\"。"],
    [6772,"Attribute '{0}' is not supported in VS Code agent files. Supported: {1}.","VS Code 智能体文件中不支持属性 \"{0}\"。受支持: {1}。"],
    [6773,"Attribute '{0}' is not supported in instructions files. Supported: {1}.","指令文件中不支持属性“{0}”。受支持: {1}。"],
    [6774,"The 'name' attribute must be a string.","\"name\" 属性必须是字符串。"],
    [6775,"The 'name' attribute must not be empty.","\"name\" 属性不得为空。"],
    [6776,"The 'description' attribute must be a string.","\"description\" 属性必须是字符串。"],
    [6777,"The 'description' attribute should not be empty.","\"description\" 属性不得为空。"],
    [6778,"The 'argument-hint' attribute must be a string.","\"argument-hint\" 属性必须是字符串。"],
    [6779,"The 'argument-hint' attribute should not be empty.","\"argument-hint\" 属性不得为空。"],
    [6780,"The 'model' attribute must be a string.","\"model\" 属性必须是字符串。"],
    [6781,"The 'model' attribute must be a non-empty string.","\"model\" 属性必须是非空字符串。"],
    [6782,"Unknown model '{0}'.","未知模型 \"{0}\"。"],
    [6783,"Model '{0}' is not suited for agent mode.","模型“{0}”不适用于代理模式。"],
    [6784,"The 'mode' attribute has been deprecated. The 'agent' attribute is used instead.","\"mode\" 属性已弃用。改用 \"agent\" 属性。"],
    [6785,"The 'mode' attribute has been deprecated. Please rename it to 'agent'.","\"mode\" 属性已弃用。请将其重命名为 \"agent\"。"],
    [6786,"The '{0}' attribute must be a string.","\"{0}\" 属性必须是字符串。"],
    [6787,"The '{0}' attribute must be a non-empty string.","\"{0}\" 属性必须是非空字符串。"],
    [6788,"Unknown agent '{0}'. Available agents: {1}.","未知智能体 \"{0}\"。可用智能体: {1}。"],
    [6789,"The 'tools' attribute is only supported when using agents. Attribute will be ignored.","在使用智能体时仅支持 \"tools\" 属性。将忽略属性。"],
    [6790,"The 'tools' attribute must be an array.","\"tools\" 属性必须是数组。"],
    [6791,"Each tool name in the 'tools' attribute must be a string.","\"tools\" 属性中的每个工具名称都必须是字符串。"],
    [6792,"Tool or toolset '{0}' has been renamed, use '{1}' instead.","工具或工具集 \"{0}\" 已重命名，请改用 \"{1}\"。"],
    [6793,"Tool or toolset '{0}' has been renamed, use the following tools instead: {1}","工具或工具集 '{0}' 已重命名，请改用以下工具：{1}"],
    [6794,"Unknown tool '{0}'.","未知工具 \"{0}\"。"],
    [6795,"The 'applyTo' attribute must be a string.","\"applyTo\" 属性必须是字符串。"],
    [6796,"The 'applyTo' attribute must be a valid glob pattern.","\"applyTo\" 属性必须是有效的 glob 模式。"],
    [6797,"The 'applyTo' attribute must be a valid glob pattern.","\"applyTo\" 属性必须是有效的 glob 模式。"],
    [6798,"The 'applyTo' attribute must be a valid glob pattern.","\"applyTo\" 属性必须是有效的 glob 模式。"],
    [6799,"The 'excludeAgent' attribute must be an array.","\"excludeAgent\" 属性必须是数组。"],
    [6800,"The 'handoffs' attribute must be an array.","\"handoffs\" 属性必须是数组。"],
    [6801,"Each handoff in the 'handoffs' attribute must be an object with 'label', 'agent', 'prompt' and optional 'send'.","\"handoffs\" 属性中的每个转接必须是包含 \"label\"、\"agent\"、\"prompt\" 和(可选) \"send\" 的对象。"],
    [6802,"The 'label' property in a handoff must be a non-empty string.","转接中的 \"label\" 属性必须是非空字符串。"],
    [6803,"The 'agent' property in a handoff must be a non-empty string.","转接中的 \"agent\" 属性必须是非空字符串。"],
    [6804,"The 'prompt' property in a handoff must be a string.","转接中的 \"prompt\" 属性必须是字符串。"],
    [6805,"The 'send' property in a handoff must be a boolean.","转接中的 \"send\" 属性必须是布尔值。"],
    [6806,"The 'showContinueOn' property in a handoff must be a boolean.","移交中的 'showContinueOn' 属性必须是布尔值。"],
    [6807,"Unknown property '{0}' in handoff object. Supported properties are 'label', 'agent', 'prompt' and optional 'send', 'showContinueOn'.","转接对象中的未知属性 \"{0}\"。支持的属性为 \"label\"、\"agent\"、\"prompt\" 和(可选) \"send\"。"],
    [6808,"Missing required properties {0} in handoff object.","转接对象中缺少的必需属性 {0}。"],
    [6809,"The 'infer' attribute must be a boolean.","'infer' 属性必须是布尔值。"],
    [6810,"The 'target' attribute must be a string.","\"target\" 属性必须是字符串。"],
    [6811,"The 'target' attribute must be a non-empty string.","\"target\" 属性必须是非空字符串。"],
    [6812,"The 'target' attribute must be one of: {0}.","\"target\" 属性必须是以下项之一: {0}。"],
    [6813,"User Data","用户数据"],
    [6814,"Extension: {0}","扩展: {0}"],
    [6853,"Run Subagent","运行子智能体"],
    [6854,"Run a task within an isolated subagent context to enable efficient organization of tasks and context window management.","在隔离的子智能体上下文中运行任务，以便高效组织任务并管理上下文窗口。"],
    [6855,"Delegate tasks to other agents","将任务委派给其他智能体"],
    [6942,"Write your global rules for Agent here","在此编写智能体的全局规则"],
    [6943,"[[Click]] to add this file to .gitignore","[[点击]]将此文件添加到 .gitignore"],
    [6944,"This file should contain a JSON object specifying your MCP config.","此文件应包含一个指定 MCP 配置的 JSON 对象。"],
    [6971,"Go to Offset","转到偏移"],
    [6973,"Go to Offset...","转到偏移..."],
    [7086,"Editor overview ruler decoration color for comment threads with draft comments. This color should be opaque.","编辑器概述标尺修饰颜色，用于草稿评论的评论线程。此颜色应不透明。"],
    [7089,"Editor gutter decoration color for commenting glyphs for comment threads with draft comments.","编辑器装订线修饰颜色，用于草稿评论的评论线程的评论字形。"],
    [7342,"End ({1}) should be greater than Start ({0})","结束位置 ({1}) 应大于起始位置 ({0})"],
    [7537,"Debug Session...","调试会话..."],
    [7538,"Select debug data to attach","选择要附加的调试数据"],
    [7539,"Expression Value...","表达式值..."],
    [7540,"Watch Expressions","监视表达式"],
    [7541,"All variables in {0}","{0} 中的所有变量"],
    [7542,"Type an expression to evaluate...","输入要计算的表达式..."],
    [7543,"No active debug session","没有活动的调试会话"],
    [7544,"No result","无结果"],
    [7545,"Evaluation error","求值错误"],
    [7613,"&&ToggleSource","&&切换源"],
    [7898,"To customize Run and Debug [create a launch.json file]({0}).","要自定义运行和调试，请[创建一个 launch.json 文件]({0})。"],
    [7899,"To customize Run and Debug, [open a folder]({0}) and create a launch.json file.","要自定义运行和调试，请[打开文件夹]({0})并创建一个 launch.json 文件。"],
    [8039,"Search loaded scripts by name","按名称搜索已加载的脚本"],
    [8283,"Controls the timeout in milliseconds for HTTP requests made when fetching extensions from the Marketplace","控制从商城获取扩展时发出 HTTP 请求的超时时间(毫秒)"],
    [8405,"{0} for the Web","用于 Web 的 {0}"],
    [8535,"All GitHub Copilot functionality is now being served from the GitHub Copilot Chat extension. To temporarily opt out of this extension unification, toggle the {0} setting.","所有 GitHub Copilot 功能现在均通过 GitHub Copilot 对话助手扩展提供。若要暂时选择退出统一此扩展，请切换 {0} 设置。"],
    [8722,"Some extensions are disabled because they are not allowed by your system administrator.","由于系统管理员不允许，部分扩展已被禁用。"],
    [8723,"Some extensions are disabled because they are configured not to be allowed.","由于配置不允许，部分扩展已被禁用。"],
    [8759,"This extension is not compatible with {0}.","此扩展与 {0} 不兼容。"],
    [9338,"Response was empty","响应为空"],
    [9342,"Generate code","编辑、重构和生成代码"],
    [9343,"Modify selected code","修改所选代码"],
    [9344,"Working...","正在运行..."],
    [9345,"Fix the attached problems","修复附加的问题"],
    [9346,"Fix the attached problem","修复附加的问题"],
    [9347,"Inline Chat to Panel Chat","从内联聊天到面板聊天"],
    [9348,"Do you want to continue in Chat view?","是否要在“聊天”视图中继续操作?"],
    [9349,"Do you want to continue in Chat view?","是否要在“聊天”视图中继续操作?"],
    [9350,"Inline chat is designed for making single-file code changes. Continue your request in the Chat view or rephrase it for inline chat.","内联聊天旨在进行单文件代码更改。在“聊天”视图中继续你的请求，或重新表述请求来进行内联聊天。"],
    [9351,"Continue in Chat view","在“聊天”视图中继续"],
    [9352,"Cancel","取消"],
    [9353,"Don't ask again","不再询问"],
    [9354,"Reset Choice for 'Move Inline Chat to Panel Chat'","“将内联聊天移至面板聊天”的重置选择"],
    [9355,"Thank you for your feedback!","感谢提供反馈！"],
    [9358,"By continuing with {0} Copilot, you agree to {1}'s [Terms]({2}) and [Privacy Statement]({3})","继续使用 {0} Copilot 即表示你同意 {1} 的[条款]({2})和[隐私声明]({3})"],
    [9372,"Whether an agent for notebook cells exists","是否存在适用于笔记本单元格的智能体"],
    [9373,"Whether an agent for notebook cells exists","是否存在适用于笔记本单元格的智能体"],
    [9456,"{0} handles feedback outside of Github.","{0} 在 Github 以外处理反馈。"],
    [9457,"Thanks you for helping us improve {0}! To open the issue/feedback reporter for {0}, click the button below.","感谢你帮助我们改进 {0}！要打开 {0} 的问题或反馈报告工具，请点击下方按钮。"],
    [9544,"{0} Artifacts View","{0} 产物视图"],
    [9545,"{0} Artifacts View","{0} 产物视图"],
    [9548,"&&Reload","&&重新加载"],
    [9549,"{0} Review Changes","{0} 审核更改"],
    [9550,"Clear and Disable Workbench Tracing","清除并禁用工作台跟踪"],
    [9551,"(Re)Enable Workbench Tracing","（重新）启用工作台跟踪"],
    [9631,"Language Packs","语言包"],
    [9662,"Download {0} Diagnostics","下载 {0} 诊断信息"],
    [9664,"Get {0} Diagnostics","获取 {0} 诊断信息"],
    [9666,"Open {0} Extension Logs Folder","打开 {0} 扩展日志文件夹"],
    [9683,"Foreground color for note alerts in markdown.","Markdown 中“备注”提示的前景色。"],
    [9684,"Foreground color for tip alerts in markdown.","Markdown 中“使用技巧”提示的前景色。"],
    [9685,"Foreground color for important alerts in markdown.","Markdown 中“重要信息”提示的前景色。"],
    [9686,"Foreground color for warning alerts in markdown.","Markdown 中“警告”提示的前景色。"],
    [9687,"Foreground color for caution alerts in markdown.","Markdown 中“注意”提示的前景色。"],
    [9847,"Browse MCP Servers","浏览 MCP 服务器"],
    [9858,"Skip Current Autostart","跳过当前自动启动"],
    [9899,"Select the configuration target","选择配置目标"],
    [9923,"Authorization Required","需要授权"],
    [9924,"Open this URL?","是否打开此 URL?"],
    [9926,"Open {0}","打开 {0}"],
    [9928,"This will open {0}","这将打开 {0}"],
    [9930,"Open URL","打开 URL"],
    [9988,"<Empty>","<空>"],
    [9990,"Go back ↩","返回 ↩"],
    [9994,"Install in Workspace","在工作区中安装"],
    [9996,"Workspace Folder","工作区文件夹"],
    [9997,"Workspace","工作区"],
    [9998,"Choose where to install the MCP server","选择 MCP 服务器的安装位置"],
    [9999,"Install (Remote)","安装(远程)"],
    [10000,"Install in {0}","在 {0} 中安装"],
    [10072,"Open Settings","打开“设置”"],
    [10074,"This feature is currently in preview. You can disable it anytime using the setting {0}.","此功能目前为预览版。可以随时通过设置 {0} 将其禁用。"],
    [10075,"Enable MCP Servers Marketplace","启用 MCP 服务器商城"],
    [10076,"Enable MCP Servers Marketplace","启用 MCP 服务器商城"],
    [10077,"Enable MCP Servers Marketplace?","是否启用 MCP 服务器商城?"],
    [10078,"This feature is currently in preview. You can disable it anytime using the setting {0}.","此功能目前为预览版。可以随时通过设置 {0} 将其禁用。"],
    [10079,"Enable","启用"],
    [10080,"Cancel","取消"],
    [10081,"No MCP Servers found.","找不到 MCP 服务器。"],
    [10097,"This MCP Server is disabled because MCP servers are configured to be disabled in the Editor. Please check your [settings]({0}).","此 MCP 服务器处于禁用状态，因为在编辑器中已将 MCP 服务器配置为禁用。请检查你的 [设置]({0})。"],
    [10098,"This MCP Server is disabled because it is configured to be disabled in the Editor. Please check your [settings]({0}).","此 MCP 服务器处于禁用状态，因为它在编辑器中配置为禁用。请检查你的 [设置]({0})。"],
    [10099,"This MCP Server is disabled because it is configured to be disabled in the Editor. Please check your [settings]({0}).","此 MCP 服务器处于禁用状态，因为它在编辑器中配置为禁用。请检查你的 [设置]({0})。"],
    [10103,"Expected 'when' to be a non-empty string.","\"when\" 应为非空字符串。"],
    [10110,"Antigravity configurations (`~/.codeium/antigravity/mcp_config.json`)","Antigravity 配置 (`~/.codeium/antigravity/mcp_config.json`)"],
    [10133,"Condition which must be true to enable this collection.","启用此集合时必须为 true 的条件。"],
    [10345,"Go to Next Change","转到下一个更改"],
    [10346,"Go to Previous Change","转到上一个更改"],
    [10410,"Find Next","查找下一个"],
    [10411,"Find Previous","查找上一个"],
    [10494,"Save Image","保存图像"],
    [10495,"Image Files","图像文件"],
    [10815,"Mimetypes","MIME 类型"],
    [10843,"Icon to save content to disk","用于将内容保存到磁盘的图标"],
    [11076,"General editor, workbench, and feature preferences","常规编辑器、工作台和功能首选项"],
    [11078,"Open Antigravity settings panel","打开 Antigravity 设置面板"],
    [11079,"Select Settings to Open","选择要打开的设置"],
    [11169,"{0} Settings","{0} 设置"],
    [11201,"Advanced","高级"],
    [11229,"Advanced","高级"],
    [11304,"Stable","稳定"],
    [11305,"Show stable settings","显示稳定版设置"],
    [11306,"Preview","预览"],
    [11307,"Show preview settings","显示预览设置"],
    [11308,"Experimental","实验性"],
    [11309,"Show experimental settings","显示实验版设置"],
    [11310,"Advanced","高级"],
    [11311,"Show advanced settings","显示高级设置"],
    [11380,"Advanced setting: this setting is intended for advanced scenarios and configurations. Only modify this if you know what it does.","高级设置: 此设置适用于高级场景和配置。只有在了解其作用时才修改。"],
    [11426,"Ask in Chat: {0}","在聊天中提问: {0}"],
    [11427,"Configure visibility","配置可见性"],
    [11812,"Multiple repositories can be selected at the same time.","可同时选择多个存储库。"],
    [11813,"Only one repository can be selected at a time.","一次只能选择一个存储库。"],
    [11814,"Controls the selection mode of the repositories in the Source Control Repositories view.","控制“源代码管理存储库”视图中存储库的选择模式。"],
    [11815,"Controls whether to show repository artifacts in the Source Control Repositories view. This feature is experimental and only works when {0} is set to `{1}`.","控制是否在“源代码管理存储库”视图中显示存储库工件。此功能是试验性的，仅当 {0} 设置为 `{1}` 时生效。"],
    [11828,"Controls whether to show incoming changes in the Source Control Graph view.","控制是否在“源代码管理图”视图中显示传入的更改。"],
    [11829,"Controls whether to show outgoing changes in the Source Control Graph view.","控制是否在“源代码管理图”视图中显示传出的更改。"],
    [11838,"Resolve Conflicts with AI","使用 AI 解决冲突"],
    [11880,"Incoming Changes","传入的更改"],
    [11881,"Outgoing Changes","传出的更改"],
    [11900,"Incoming Changes","传入的更改"],
    [11901,"Outgoing Changes","传出的更改"],
    [11913,"Incoming Changes","传入的更改"],
    [11914,"Outgoing Changes","传出的更改"],
    [11927,"Select Single Repository","选择单个存储库"],
    [11928,"Select Multiple Repositories","选择多个存储库"],
    [11984,"{0} ↔ {1} (Replace Preview)","{0} ↔ {1}（替换预览）"],
    [12381,"Task \"{0}\" finished in {1}.","任务 \"{0}\" 已在 {1} 中完成。"],
    [12382,"Task finished in {0}.","任务已在 {0} 中完成。"],
    [12383,"{0}m {1}s","{0} 分钟 {1} 秒"],
    [12384,"{0}m","{0} 分钟"],
    [12385,"{0}s","{0} 秒"],
    [12525,"Controls the minimum task runtime in milliseconds before showing an OS notification when the task finishes while the window is not in focus. Set to -1 to disable notifications. Set to 0 to always show notifications. This includes a window badge as well as notification toast.","控制在任务已完成且窗口未聚焦的情况下，距离显示 OS 通知的最短任务运行时间(毫秒)。设置为 -1 可禁用通知。设置为 0 则始终显示通知。这包括窗口徽章和通知横幅。"],
    [12624,"Controls whether to preserve the task name in the terminal after task completion.","控制在任务完成后是否在终端中保留任务名称。"],
    [12907,"Copy Selection (No Warning)","复制所选内容（不显示警告）"],
    [13012,"Show hidden chat terminals","显示隐藏的聊天终端"],
    [13013,"{0} Hidden Terminal","{0} 个隐藏终端"],
    [13014,"{0} Hidden Terminals","{0} 个隐藏终端"],
    [13015,"Show 1 hidden chat terminal","显示 1 个隐藏的聊天终端"],
    [13016,"Show {0} hidden chat terminals","显示 {0} 个隐藏的聊天终端"],
    [13048,"Attach To Chat","附加到聊天"],
    [13059,"Unknown","未知"],
    [13060,"Running","正在运行"],
    [13066,"Command executed {0} ","命令已执行 {0}"],
    [13075,"Defines terminal completion providers that will be registered when the extension activates.","定义扩展激活时将注册的终端补全提供程序。"],
    [13076,"A description of what the completion provider does. This will be shown in the settings UI.","对补全提供程序的作用的描述。该描述会显示在“设置”UI 中。"],
    [13091,"Highlight below the word for which a hover is shown. The color must not be opaque so as not to hide underlying decorations.","在下面突出显示悬停的字词。颜色必须透明，以免隐藏下面的修饰效果。"],
    [13246,"Configures the duration in milliseconds to wait for shell integration after launch before declaring it's not there. Set to {0} to wait the minimum time (500ms), the default value {1} means the wait time is variable based on whether shell integration injection is enabled and whether it's a remote window. Consider setting this to a small value if you intentionally disabled shell integration, or a large value if your shell starts very slowly.","配置启动后等待 shell 集成的时长(毫秒)，超过该时间则声明其不存在。设置为 {0} 以等待最短时间(500ms)，默认值 {1} 表示等待时间会根据是否启用 shell 集成注入及是否为远程窗口而变化。如果有意禁用 shell 集成，建议将其设置为较小的值；如果 shell 启动非常慢，建议将其设置为较大的值。"],
    [13247,"When shell integration is enabled, enables quick fixes for terminal commands that appear as a lightbulb or sparkle icon to the left of the prompt.","启用 shell 集成后，会为提示符左侧显示为灯泡或闪光图标的终端命令启用快速修复。"],
    [13256,"Simulated latency in milliseconds applied to all calls made to the pty host. This is useful for testing terminal behavior under high latency conditions.","对 pty 主机发出的所有调用都应用了模拟延迟(毫秒)。这有助于测试终端在高延迟情况下的行为。"],
    [13257,"Simulated startup delay in milliseconds for the pty host process. This is useful for testing terminal initialization under slow startup conditions.","pty 主机进程的模拟启动延迟(毫秒)。这有助于测试终端在缓慢启动情况下的初始化表现。"],
    [13258,"Enable developer mode for the terminal. This shows additional debug information and visualizations for shell integration sequences.","为终端启用开发人员模式。这会显示额外的调试信息和 shell 集成序列的可视化内容。"],
    [13261,"Whether a terminal in the Agent panel is focused.","智能体面板中的终端是否已聚焦。"],
    [13289,"Focus Terminal","聚焦终端"],
    [13307,"Reveal Command in Terminal","在终端中显示命令"],
    [13351,"Whether there are any chat terminals.","是否存在聊天终端。"],
    [13352,"Whether there are any hidden chat terminals.","是否存在隐藏的聊天终端。"],
    [13369,"Chat: Focus Most Recent Terminal","聊天：聚焦最近的终端"],
    [13370,"Chat: Focus Most Recent Terminal Output","聊天：聚焦最近的终端输出"],
    [13384,"View Hidden Chat Terminals","查看隐藏的聊天终端"],
    [13385,"Terminal","终端"],
    [13386,"Last: {0}","上次: {0}"],
    [13387,"Select a chat terminal to show and focus","选择要显示并聚焦的聊天终端"],
    [13388,"Chat Terminals","聊天终端"],
    [13394,"Allow All Commands in this Session","允许此会话中的所有命令"],
    [13395,"Allow this tool to run in this session without confirmation.","允许此工具在此会话中运行而无需确认。"],
    [13400,"Auto approved for this session","已对此会话自动审批"],
    [13401,"Disable","禁用"],
    [13402,"Web content may contain malicious code or attempt prompt injection attacks.","Web 内容可能包含恶意代码或尝试提示注入攻击。"],
    [13403,"View rule in settings","在设置中查看规则"],
    [13404,"Auto approved by setting {0}","已通过设置 {0} 自动审批"],
    [13405,"View settings","查看设置"],
    [13406,"Auto approved by rule {0}","已通过规则 {0} 自动审批"],
    [13407,"Auto approved by rule {0}","已通过规则 {0} 自动审批"],
    [13408,"Auto approved by rules {0}","已通过规则 {0} 自动审批"],
    [13409,"Auto approval denied by rule {0}","已通过规则 {0} 拒绝自动审批"],
    [13410,"Auto approval denied by rule {0}","已通过规则 {0} 拒绝自动审批"],
    [13411,"Auto approval denied by rules {0}","已通过规则 {0} 拒绝自动审批"],
    [13412,"File write operations detected that cannot be auto approved: {0}","检测到无法自动批准的文件写入操作: {0}"],
    [13413,"File write operations detected: {0}","检测到文件写入操作: {0}"],
    [13434,"Confirm Terminal Command","确认终端命令"],
    [13435,"Tool for confirming terminal commands","用于确认终端命令的工具"],
    [13451,"A task `{0}` with command `{1}`{2} will be created.","将创建任务 `{0}`，命令为 `{1}`{2}。"],
    [13461,"Task not found: `{0}`","找不到任务：`{0}`"],
    [13462,"The task `{0}` is already running.","任务 `{0}` 已在运行。"],
    [13463,"Task started but no terminal was found for: `{0}`","任务已启动，但未找到 `{0}` 对应的终端。"],
    [13464,"Task started but no terminal was found for: `{0}`","任务已启动，但未找到 `{0}` 对应的终端。"],
    [13465,"Task not found: `{0}`","找不到任务：`{0}`"],
    [13466,"The task is already running.","任务已在运行。"],
    [13467,"`{0}` is already running.","`{0}` 已在运行。"],
    [13468,"`{0}` was already running.","`{0}` 原本已在运行。"],
    [13469,"Running `{0}`","正在运行 `{0}`"],
    [13470,"Started `{0}`","已启动 `{0}`"],
    [13471,"Ran `{0}`","已运行 `{0}`"],
    [13472,"Allow task run?","是否允许任务运行?"],
    [13473,"Allow to run the task `{0}`?","是否允许运行任务 `{0}`?"],
    [13480,"A path to a shell executable.","shell 可执行文件的路径。"],
    [13481,"Controls whether to allow auto approval in the run in terminal tool.","控制在终端工具中的运行中是否允许自动审批。"],
    [13482,"Controls whether to allow auto approval in the run in terminal tool.","控制在终端工具中的运行中是否允许自动审批。"],
    [13487,"Note that there's a default set of rules to allow and also deny commands. Consider setting {0} to {1} to ignore all default rules to ensure there are no conflicts with your own rules. Do this at your own risk, the default denial rules are designed to protect you against running dangerous commands.","请注意，系统有一组默认规则用于允许和拒绝命令。建议将 {0} 设置为 {1} ，以忽略所有默认规则，确保不会与你自己的规则发生冲突。这样做需要自行承担风险，默认的拒绝规则旨在防止你运行危险命令。"],
    [13504,"Whether to ignore the built-in default auto-approve rules used by the run in terminal tool as defined in {0}. When this setting is enabled, the run in terminal tool will ignore any rule that comes from the default set but still follow rules defined in the user, remote and workspace settings. Use this setting at your own risk; the default auto-approve rules are designed to protect you against running dangerous commands.","是否如 {0} 中所定义，忽略终端工具中的运行使用的内置默认自动批准规则。启用此设置后，终端工具中的运行将忽略默认规则集中的所有规则，但仍会遵循用户设置、远程设置和工作区设置中定义的规则。使用此设置需要自行承担风险，默认自动批准规则旨在防止你运行危险命令。"],
    [13505,"Allow all detected file writes.","允许所有检测到的文件写入。"],
    [13506,"Block file writes detected outside the workspace. This depends on the shell integration feature working correctly to determine the current working directory of the terminal.","阻止在工作区外检测到的文件写入。这依赖于 shell 集成功能正常工作，以确定终端的当前工作目录。"],
    [13507,"Block all detected file writes.","阻止所有检测到的文件写入。"],
    [13508,"Controls whether detected file write operations are blocked in the run in terminal tool. When detected, this will require explicit approval regardless of whether the command would normally be auto approved. Note that this cannot detect all possible methods of writing files, this is what is currently detected:\n\n- File redirection (detected via the bash or PowerShell tree sitter grammar)","控制是否在终端工具的运行过程中阻止检测到的文件写入操作。此类操作在被检测到时，无论命令是否通常会自动批准，都需要获得明确批准。请注意，这无法检测所有可能的文件写入方式，目前检测到的方式包括:\r\n\r\n- 文件重定向(通过 bash 或 PowerShell 的 tree sitter 语法检测)"],
    [13510,"Use {0} instead","请改用 {0}"],
    [13511,"The terminal profile to use on Linux for chat agent's run in terminal tool.","在 Linux 上的聊天智能体在终端工具中运行所使用的终端配置文件。"],
    [13512,"The terminal profile to use on macOS for chat agent's run in terminal tool.","在 macOS 上的聊天智能体在终端工具中运行所使用的终端配置文件。"],
    [13513,"The terminal profile to use on Windows for chat agent's run in terminal tool.","在 Windows 上的聊天智能体在终端工具中运行所使用的终端配置文件。"],
    [13515,"Where to show the output from the run in terminal tool session.","在终端工具会话中显示运行输出的位置。"],
    [13516,"Reveal the terminal when running the command.","运行命令时显示终端。"],
    [13517,"Do not reveal the terminal automatically.","不自动显示终端。"],
    [13640,"Trigger Suggest","触发建议"],
    [13690,"The foreground color for a plaintext suggestion. These icons will appear in the terminal suggest widget.","纯文本建议的前景色。这些图标将显示在终端建议小组件中。"],
    [13709,"Icon for plain text suggestions in the terminal suggest widget.","终端建议小组件中纯文本建议的图标。"],
    [13737,"Controls whether a space is automatically inserted after accepting a suggestion and re-trigger suggestions. Folders and symbolic link folders will never have a trailing space added.","控制在接受建议并重新触发建议后是否自动插入空格。文件夹和符号链接文件夹从不添加尾随空格。"],
    [13739,"Show suggestions from {0}.","显示来自 {0} 的建议。"],
    [13741,"Controls which suggestions automatically show up while typing. Suggestion providers are enabled by default.","控制在键入时自动显示哪些建议。建议提供程序默认启用。"],
    [13750,"Would you like to enable the speech extension?","是否要启用语音扩展?"],
    [13751,"Enable Extension","启用扩展"],
    [13752,"Would you like to install 'VS Code Speech' extension from 'Microsoft'?","是否要从 \"Microsoft\" 安装 \"VS Code Speech\" 扩展?"],
    [13753,"Install Extension","安装扩展"],
    [13754,"Microphone support requires this extension.","麦克风支持需要此扩展。"],
    [13778,"Go to Next Uncovered Line","转到未覆盖的下一行"],
    [13779,"Go to Previous Uncovered Line","转到未覆盖的上一行"],
    [13786,"Navigate to the next line that is not covered by tests.","导航到测试未覆盖的下一行。"],
    [13787,"Navigate to the previous line that is not covered by tests.","导航到测试未覆盖的上一行。"],
    [13911,"Toggle Tree Position","切换树位置"],
    [14075,"Controls the layout of the Test Results view.","控制“测试结果”视图的布局。"],
    [14076,"Show the test run tree on the right side with details on the left.","在右侧显示测试运行树，在左侧显示详细信息。"],
    [14077,"Show the test run tree on the left side with details on the right.","在左侧显示测试运行树，在右侧显示详细信息。"],
    [14628,"Onboarding","入门"],
    [14709,"Accept an Autocomplete","接受自动补全"],
    [14710,"Tab to accept an Autocomplete","按 Tab 接受自动补全"],
    [14711,"Trigger Command","触发命令"],
    [14712,"Trigger Command","触发命令"],
    [14715,"Open Documentation","打开文档"],
    [14716,"Open Documentation","打开文档"],
    [14717,"Finish IDE Setup","完成 IDE 设置"],
    [14718,"Finish IDE Setup","完成 IDE 设置"],
    [14719,"Sign in to {0}","登录 {0}"],
    [14720,"Sign in to {0}","登录 {0}"],
    [14721,"Accept an Autocomplete","接受自动补全"],
    [14722,"Tab to accept an Autocomplete","按 Tab 接受自动补全"],
    [14723,"Trigger Command","触发命令"],
    [14724,"Trigger Command","触发命令"],
    [14749,"By continuing with {0} Copilot, you agree to {1}'s [Terms]({2}) and [Privacy Statement]({3})","继续使用 {0} Copilot 即表示你同意 {1} 的[条款]({2})和[隐私声明]({3})"],
    [14931,"If you'd like to explore an untrusted workspace with the agent, we recommend enabling strict mode via the settings window. See the [strict mode docs](https://antigravity.google/docs/strict-mode) for details.","如果想让智能体探索不受信任的工作区，建议在设置窗口中启用严格模式。详情请参阅[严格模式文档](https://antigravity.google/docs/strict-mode)。"],
    [15070,"Show Content Tracing","显示内容跟踪"],
    [15083,"Close Active Window","关闭活动窗口"],
    [15092,"Close Other Windows","关闭其他窗口"],
    [15176,"Migrate Old Settings","迁移旧设置"],
    [15177,"Migrate Old Conversations","迁移旧对话"],
    [15214,"{0} on {1} will soon stop receiving updates. Consider upgrading your macOS version.","{1} 上的 {0} 将很快停止接收更新。请考虑升级 macOS 版本。"],
    [15248,"The Source Control repository menu","源代码管理存储库菜单"],
    [15257,"The Source Control artifact group context menu","源代码管理工件组上下文菜单"],
    [15258,"The Source Control artifact context menu","源代码管理工件上下文菜单"],
    [15300,"A prominent button overlaying the multi diff editor","覆盖在多差异编辑器上的醒目按钮"],
    [15306,"The Chat Editing widget toolbar menu for session changes.","用于会话更改的聊天编辑小组件工具栏菜单。"],
    [15308,"Menu for new chat sessions.","新建聊天会话菜单。"],
    [15536,"Folder path","文件夹路径"],
    [15649,"{0} for the Web","用于 Web 的 {0}"],
    [16329,"Settings dropdown icon.","设置下拉菜单图标。"],
  ];

  // 仅在已验证的 IDE 2.6.0-2.10.0 工作台布局下补充未翻译的原生 NLS 条目
  function applyIdeNlsMessages() {
    if (!window.location?.pathname?.endsWith('workbench.html') ||
      typeof window._VSCODE_NLS_LANGUAGE !== 'string' ||
      window._VSCODE_NLS_LANGUAGE.toLowerCase() !== 'zh-cn') return;
    const messages = window._VSCODE_NLS_MESSAGES;
    if (!Array.isArray(messages) || messages.length !== 16558 ||
      messages[3864] !== 'Used to represent onboardingsteps which have not been completed' ||
      messages[3865] !== 'Used to represent onboarding steps which have been completed' ||
      messages[3866] !== 'Code with Agent') return;
    for (const [index, original, translated] of ideNlsSupplement) {
      if (messages[index] !== original) continue;
      const custom = customTranslations.get(original.trim().toLowerCase());
      const replacement = custom === undefined ? translated : (custom || original);
      if (replacement === original) continue;
      try {
        messages[index] = replacement;
        if (messages[index] === replacement) ideNlsChanges.push({ messages, index, original, translated: replacement });
      } catch (_e) { /* Some workbenches may expose read-only localization data. */ }
    }
  }

  function restoreIdeNlsMessages() {
    for (const { messages, index, original, translated } of ideNlsChanges) {
      try { if (messages[index] === translated) messages[index] = original; } catch (_e) { /* ignore */ }
    }
    ideNlsChanges = [];
  }

  const phrases = new Map([
    ["Covers everything about search in MongoDB: Atlas Search (full-text), Vector Search (semantic), and Hybrid Search. Use this skill for ANY question about MongoDB search, including open-ended and explanatory ones asked before the user has any data or use case — 'how does search work in MongoDB?', 'I'm new to MongoDB search, where do I start?', 'what's the difference between Atlas Search and Vector Search?', 'which search type should I use?', 'what is vector search?', 'how does automated embedding work?', 'can you explain hybrid search?'. Do not answer these from general knowledge; use this skill. Also use to build search features: full-text queries, autocomplete, fuzzy matching, faceted search, semantic similarity, embeddings, RAG, text containment or substring matching ('contains', 'includes'), case-insensitive or multi-field text search, and filtering across many fields. Provides workflows for choosing a search type, creating indexes, writing queries, and optimizing performance via the MongoDB MCP server.", "涵盖 MongoDB 搜索功能：Atlas Search（全文搜索）、Vector Search（语义搜索）及 Hybrid Search（混合搜索）。适用于任何 MongoDB 搜索问题，包括用户尚无数据或使用场景时提出的开放式及解释性问题，例如“MongoDB 搜索如何工作？”，“刚接触 MongoDB 搜索，应从哪里开始？”，“Atlas Search 与 Vector Search 有何不同？”，“应该选择哪种搜索类型？”，“什么是向量搜索？”，“自动嵌入如何工作？”，“能解释混合搜索吗？”。不要仅凭通用知识回答这些问题，应使用本技能。还适用于构建搜索功能：全文查询、自动补全、模糊匹配、分面搜索、语义相似度、嵌入、RAG、文本包含或子串匹配（contains、includes）、不区分大小写或多字段文本搜索，以及跨多个字段筛选。通过 MongoDB MCP 服务器提供选择搜索类型、创建索引、编写查询和优化性能的工作流。"],
    ["Generate read-only MongoDB queries (find) or aggregation pipelines using natural language, with collection schema context and sample documents. Use this skill whenever the user asks to write, create, or generate MongoDB queries, wants to filter/query/aggregate data in MongoDB, asks \"how do I query...\", needs help with query syntax, or discusses finding/filtering/grouping MongoDB documents. Also use for translating SQL-like requests to MongoDB syntax. Does NOT handle Atlas Search ($search operator), vector/semantic search ($vectorSearch operator), fuzzy matching, autocomplete indexes, or relevance scoring - use search-and-ai for those. Does NOT analyze or optimize existing queries - use mongodb-query-optimizer for that. Does NOT handle aggregation pipelines that involve write operations. Requires MongoDB MCP server.", "结合集合架构上下文和示例文档，通过自然语言生成只读 MongoDB 查询（find）或聚合管道。适用于用户要求编写、创建或生成 MongoDB 查询、筛选或查询或聚合 MongoDB 数据、询问如何查询、需要查询语法帮助，或讨论查找、筛选、分组 MongoDB 文档时。也适用于将类似 SQL 的请求转换为 MongoDB 语法。不处理 Atlas Search（$search 运算符）、向量或语义搜索（$vectorSearch 运算符）、模糊匹配、自动补全索引或相关性评分，应使用 search-and-ai。不分析或优化现有查询，应使用 mongodb-query-optimizer。不处理涉及写操作的聚合管道。需要 MongoDB MCP 服务器。"],
    ["Optimize MongoDB client connection configuration (pools, timeouts, patterns) for any supported driver language. Use this skill when working/updating/reviewing on functions that instantiate or configure a MongoDB client (eg, when calling `connect()`), configuring connection pools, troubleshooting connection errors (ECONNREFUSED, timeouts, pool exhaustion), optimizing performance issues related to connections. This includes scenarios like building serverless functions with MongoDB, creating API endpoints that use MongoDB, optimizing high-traffic MongoDB applications, creating long-running tasks and concurrency, or debugging connection-related failures.", "优化任何受支持驱动语言的 MongoDB 客户端连接配置（连接池、超时、连接模式）。适用于处理、更新或审查实例化或配置 MongoDB 客户端的函数（例如调用 `connect()`）、配置连接池、排查连接错误（ECONNREFUSED、超时、连接池耗尽）以及优化连接相关性能问题。包括构建使用 MongoDB 的无服务器函数、创建使用 MongoDB 的 API 端点、优化高流量 MongoDB 应用、创建长时间运行的任务与并发任务，以及排查连接相关故障等场景。"],
    ["Connects the current repository to a SonarQube project through `sonar init`: logs in, selects the organization, links an existing project or creates one bound to the repository, and reports its analysis results. Use when the user asks to set up SonarQube for this repository, onboard or connect it to SonarQube, find security vulnerabilities, or check this repo's code quality, when the repository is not linked to a SonarQube project yet, or to add the remaining project roots of a partly onboarded monorepo. It reuses a SonarQube project that already exists for the repository. To wire the agent itself (hooks, MCP Server), use sonar-integrate instead.", "通过 `sonar init` 将当前仓库连接到 SonarQube 项目：登录、选择组织、关联现有项目或创建绑定到仓库的项目，并报告分析结果。适用于用户要求为此仓库设置 SonarQube、接入或连接 SonarQube、查找安全漏洞或检查代码质量，且仓库尚未关联 SonarQube 项目，或需要为部分已接入的单体仓库添加剩余项目根目录时。若此仓库已有 SonarQube 项目，则复用它。若要集成智能体本身（钩子和 MCP 服务器），请改用 sonar-integrate。"],
    ["How to manage and create plugins — namespaced bundles of skills, agents, rules, MCP servers and hooks that install, enable and disable as a single unit. Use this skill when the user wants to enable, disable, install or uninstall a plugin, when they want to create a new plugin, or when a new customization should be packaged into a plugin rather than left loose. Also triggered by the /plugin slash command. Don't use for the underlying customization system itself — discovery roots, loading priority, or authoring a standalone skill, agent, rule, hook or MCP server outside a plugin; see the customizations guide skill for those.", "介绍如何管理和创建插件。插件通过命名空间将技能、智能体、规则、MCP 服务器和钩子打包为一个整体，以便安装、启用和停用。当用户需要启用、停用、安装、卸载或创建插件，或者希望把新自定义项打包为插件时使用此技能。/plugin 斜杠命令也会触发此技能。不要将其用于底层自定义系统本身，例如发现根目录、加载优先级，或在插件外独立编写技能、智能体、规则、钩子或 MCP 服务器；这些情况请参阅自定义指南技能。"],
    ["MongoDB schema design patterns and anti-patterns. Use when designing data models, reviewing schemas, migrating from SQL, or troubleshooting performance issues caused by schema problems. Triggers on \"design schema\", \"embed vs reference\", \"MongoDB data model\", \"schema review\", \"unbounded arrays\", \"one-to-many\", \"tree structure\", \"16MB limit\", \"schema validation\", \"JSON Schema\", \"time series\", \"schema migration\", \"polymorphic\", \"TTL\", \"data lifecycle\", \"archive\", \"index explosion\", \"unnecessary indexes\", \"approximation pattern\", \"document versioning\".", "MongoDB 架构设计模式与反模式。适用于设计数据模型、审查架构、从 SQL 迁移，或排查架构问题引起的性能问题。触发场景包括“设计架构”、“嵌入与引用”、“MongoDB 数据模型”、“架构审查”、“无界数组”、“一对多”、“树结构”、“16MB 限制”、“架构验证”、“JSON Schema”、“时间序列”、“架构迁移”、“多态”、“TTL”、“数据生命周期”、“归档”、“索引膨胀”、“不必要的索引”、“近似模式”和“文档版本管理”。"],
    ["Read, create, edit, and manage Google Docs. Use when the user shares a docs.google.com URL, asks to summarize or extract content from a doc, wants a doc drafted, edited, formatted, or commented on, wants tables, images, or smart chips inserted, wants markdown imported or synchronized with a doc, or wants a doc exported. Requires a known document ID — to find documents, use the gdrive skill from the Google Drive plugin; if it isn't installed, ask the user for the doc link. Don't use for Google Sheets, Slides, or Drive file management.", "读取、创建、编辑和管理 Google 文档。适用于打开 docs.google.com 链接、总结或提取内容、起草和编辑文档、设置格式、添加评论、插入表格、图片或智能条状标签、导入或同步 Markdown，以及导出文档。需要已知文档 ID。可通过 Google 云端硬盘插件的 gdrive 技能查找文档，未安装时可请用户提供文档链接。不适用于 Google 表格、幻灯片或云端硬盘文件管理。"],
    ["Read, create, and manage Google Calendar events. Use when the user shares a calendar.google.com URL, asks what is on their schedule, wants an event found, created, updated, deleted, or moved, wants to RSVP, wants free/busy or scheduling conflicts checked before proposing a time, wants focus time or an out-of-office block created, wants an event quick-added from a phrase or imported from an ICS file, or wants to know where someone is working from and which timezone they are in. Don't use for Gmail, Chat, or Tasks.", "读取、创建和管理 Google 日历活动。适用于打开 calendar.google.com 链接、查看日程、查找或调整活动、回复邀请、检查空闲时间或日程冲突、安排专注或外出时段、用简短描述快速添加活动、导入 ICS 文件，以及查询工作地点和时区。不适用于 Gmail、Chat 或 Google Tasks。"],
    ["Manage local Antigravity conversations programmatically over HTTP+JSON: create a new conversation (with an optional initial prompt), list conversations, read conversation metadata and run state, rename, archive, pin, star, tag, or group conversations, and delete conversations. Use when the user asks to list, rename, pin, star, archive, delete, or start conversations, including the current one, or when a script, plugin, or automation needs to manage conversations outside of subagent tool calls.", "通过 HTTP+JSON 管理 Antigravity 的本地对话。支持创建对话并可选填入初始提示，列出对话、读取元数据与运行状态，以及重命名、归档、置顶、加星标、加标签、分组或删除。也适用于脚本、插件或自动化任务管理对话。"],
    ["How to write and run a dynamic workflow script with the `run_workflow` tool: a Python script that orchestrates many agents with `agent`, `parallel`, `pipeline`, and `phase`. Use when a task splits into many independent or staged pieces of agent work (fan out over files, modules, bugs, or review angles, then aggregate), or when the user asks for a workflow. Don't use for a single delegated task (use a subagent) or for legacy workflow files (see migrate-workflows).", "介绍如何使用 `run_workflow` 工具编写和运行动态工作流脚本：通过 Python 脚本中的 `agent`、`parallel`、`pipeline` 和 `phase` 协调多个智能体。当任务可分成多个独立或分阶段的智能体工作（例如按文件、模块、缺陷或审查角度分发后再汇总），或者用户要求使用工作流时使用此技能。不要将其用于单个委派任务（请使用子智能体）或旧版工作流文件（请参阅 migrate-workflows）。"],
    ["Read, write, format, and manage Google Sheets. Use when the user shares a sheets.google.com or docs.google.com/spreadsheets URL, asks to read or summarize spreadsheet data, wants cells written, formatted, sorted, merged, or validated, wants rows/columns inserted or deleted, wants charts, pivot tables, or tables added, wants CSV imported, or wants a spreadsheet created, copied, shared, or exported. Don't use for Google Docs, Slides, or Drive file management.", "读取、写入、格式化和管理 Google 表格。适用于打开 sheets.google.com 或 docs.google.com/spreadsheets 链接、读取或汇总数据、写入单元格、设置格式、排序、合并或验证数据、插入或删除行列、添加图表、数据透视表或表格、导入 CSV，以及创建、复制、共享或导出电子表格。不适用于 Google 文档、幻灯片或云端硬盘文件管理。"],
    ["Browse, search, and manage Google Drive files and folders. Use when the user shares a drive.google.com URL, asks what is in a folder, wants a file found, downloaded, uploaded, updated in place, moved, copied, or renamed, wants a Google file exported to PDF, Markdown, or CSV, wants comments read or added, wants sharing and permissions checked or changed, or wants Drive activity watched. Don't use for editing the contents of a Doc, Sheet, or Slides deck.", "浏览、搜索和管理 Google 云端硬盘中的文件和文件夹。支持打开 drive.google.com 链接、查看文件夹内容、查找、下载、上传、原位更新、移动、复制或重命名文件，将 Google 文件导出为 PDF、Markdown 或 CSV，读取或添加评论，检查或调整共享权限，以及关注云端硬盘动态。不适用于编辑文档、表格或演示文稿的正文。"],
    ["Help with MongoDB query optimization and indexing. Use only when the user asks for optimization or performance: \"How do I optimize this query?\", \"How do I index this?\", \"Why is this query slow?\", \"Can you fix my slow queries?\", \"What are the slow queries on my cluster?\", etc. Do not invoke for general MongoDB query writing unless user asks for performance or index help. Prefer indexing as optimization strategy. Use MongoDB MCP when available.", "帮助优化 MongoDB 查询和索引。仅在用户要求优化或改善性能时使用，例如“如何优化此查询？”，“如何对此建立索引？”，“为什么此查询很慢？”，“能修复我的慢查询吗？”，“集群中有哪些慢查询？”等。不要用于一般 MongoDB 查询编写，除非用户要求性能或索引方面的帮助。优先考虑建立索引作为优化策略。可用时使用 MongoDB MCP。"],
    ["Teamwork Graph CLI is Atlassian's agent-first interface to your entire work context: Jira issues, Confluence pages, Bitbucket PRs, along with your connected third-party data sources. Purpose-built for coding agents like Antigravity (terminal or desktop), and powered by Atlassian's context graph. Try: \"draft a Jira issue from this PR and link it to the epic.\" Run /twg-setup after install to connect Atlassian Teamwork Graph CLI to Antigravity.", "Teamwork Graph CLI 是 Atlassian 面向智能体的工作上下文接口，可访问 Jira 问题、Confluence 页面、Bitbucket 拉取请求和已连接的第三方数据源。它基于 Atlassian 上下文图谱，专为 Antigravity 等终端或桌面编程智能体构建。试着说：“根据此拉取请求起草 Jira 问题并将其关联到史诗任务。”安装后运行 /twg-setup，将 Atlassian Teamwork Graph CLI 连接到 Antigravity。"],
    ["Manages MongoDB Atlas Stream Processing (ASP) workflows. Handles workspace provisioning, data source/sink connections, processor lifecycle operations, debugging diagnostics, and tier sizing. Supports Kafka, Atlas clusters, S3, HTTPS, and Lambda integrations for streaming data workloads and event processing. NOT for general MongoDB queries or Atlas cluster management. Requires MongoDB MCP Server with Atlas API credentials.", "管理 MongoDB Atlas Stream Processing（ASP）工作流，包括工作区配置、数据源和数据接收端连接、处理器生命周期操作、调试诊断及规格选择。支持 Kafka、Atlas 集群、S3、HTTPS 和 Lambda 集成，用于流式数据负载与事件处理。不适用于常规 MongoDB 查询或 Atlas 集群管理。需要具备 Atlas API 凭据的 MongoDB MCP 服务器。"],
    ["Provides a comprehensive guide, quick reference, and sitemap for Google Antigravity (AGY), including the Antigravity CLI (agy), Antigravity 2.0, Antigravity IDE, Python SDK, slash commands, keybindings, and customizations (skills, rules, MCP, sidecars). Activate this skill when the user asks questions about how to use, configure, or customize Antigravity, AGY, the agy CLI, the Antigravity IDE, or Antigravity 2.0.", "提供 Google Antigravity (AGY) 的全面指南、快速参考与站点地图，包括 Antigravity CLI (agy)、Antigravity 2.0、Antigravity IDE、Python SDK、斜杠命令、快捷键及自定义项（技能、规则、MCP、Sidecar）。当用户询问如何使用、配置或自定义 Antigravity、AGY、agy CLI、Antigravity IDE 或 Antigravity 2.0 时激活此技能。"],
    ["Migrates the user's MCP servers, skills, slash commands, subagents, and instruction files from other coding agents (Claude Code, Codex, Cursor, Gemini CLI) into one new Antigravity plugin. Use when the user wants to bring over, import, or migrate their setup or config from another agent or tool. Don't use for installing Marketplace plugins or authoring a new plugin from scratch (use the plugin skill).", "将用户在其他编码智能体（Claude Code、Codex、Cursor、Gemini CLI）中的 MCP 服务器、技能、斜杠命令、子智能体和指令文件迁移到一个新的 Antigravity 插件。当用户希望从其他智能体或工具导入或迁移其设置、配置时使用。不要用于安装插件市场中的插件或从头创建新插件（请使用 plugin 技能）。"],
    ["Auto-accept pending edits in background files when starting a new or queued chat turn (non-cumulative review: only the latest turn's diff is kept on re-edited files). When off, reviews accumulate across turns: all modified files stay open until you accept or reject them, later edits to the same file merge into one cumulative diff, and you are notified when reviews from earlier turns remain open.", "在开始新的或排队的对话轮次时，自动接受后台文件中待审核的编辑（非累计审核：重复编辑的文件仅保留最新一轮差异）。关闭后，审核会跨轮次累计：所有已修改文件保持打开直至你接受或拒绝，同一文件的后续编辑会合并为一份累计差异，且在较早轮次的审核仍未关闭时发出提醒。"],
    ["Within each group, models share a weekly limit and a 5-hour limit. Quota is consumed proportionally to the cost of the tokens. Thus, limits will last longer with shorter tasks or using more cost-effective models. The 5-hour limit smooths out aggregate demand to fairly distribute global capacity across all users, while your weekly limit is tied directly to your individual tier.", "在每个分组中，模型共享每周限额和 5 小时限额。配额的消耗与 Token 的成本成比例。因此，使用较短的任务或更具性价比的模型可以让限额维持更久。5 小时限额平滑了总体需求，以便在所有用户之间公平地分配全局容量，而您的每周限额则直接与您的个人套餐等级挂钩。"],
    ["Allow the agent to automatically view and edit files outside the current workspace. Use with caution: this gives the agent access to additional potentially-relevant information, but also allows the agent to access credential files, secrets, and other files outside of the workspace that could be targeted in prompt injection attacks or other exploits by malicious actors.", "允许智能体自动查看和编辑当前工作区之外的文件。请谨慎使用：此操作虽可让智能体获取更多潜在相关上下文，但也会使其能够访问工作区外的凭据、机密文件等，可能在提示词注入攻击或其他恶意漏洞利用中带来风险。"],
    ["Logs sonarqube-cli in to SonarQube Cloud or SonarQube Server: checks the current login, asks for the connection type, and builds the `sonar auth login` command for the user to run. Use when the user asks to login, login or re-authenticate to SonarQube, when a `sonar` command reports that it is not logged in, or when another skill needs a login.", "使 sonarqube-cli 登录 SonarQube Cloud 或 SonarQube Server：检查当前登录状态，询问连接类型，并构建供用户运行的 `sonar auth login` 命令。适用于用户要求登录或重新验证 SonarQube、`sonar` 命令报告尚未登录，或其他技能需要登录时。"],
    ["Build, package, and debug MCP Apps for Antigravity: MCP server tools whose results render as interactive UI in the conversation, in the side pane, or full-page from the sidebar. Use when adding a UI to an MCP tool, building or theming the app itself, packaging it as a plugin, or debugging an app that doesn't render or behave as expected.", "为 Antigravity 构建、打包和调试 MCP 应用。MCP 服务器工具的结果可以在对话、侧栏或从侧栏打开的全页界面中以交互方式展示。适用于为 MCP 工具添加界面、构建应用或设置主题、打包插件，以及排查渲染或行为异常。"],
    ["Installs sonarqube-cli when it is missing, or updates it to the latest version through the route it was installed with (install script, Homebrew or mise). Use when the user asks to install or update the SonarQube CLI, when `sonar` is not found, when a `sonar` command is too old for what is needed, or when another skill needs the CLI.", "在缺少 sonarqube-cli 时安装，或通过原安装途径（安装脚本、Homebrew 或 mise）更新至最新版。适用于用户要求安装或更新 SonarQube CLI、找不到 `sonar`、`sonar` 命令版本过旧而无法满足需求，或其他技能需要 CLI 时。"],
    ["SonarQube is the AI code quality and security verification platform used by millions of developers to catch bugs, vulnerabilities, and leaked secrets. This plugin enforces those standards in the agent coding loop: 7,500+ distinct issue types, secrets scanning, agentic analysis, and quality gates across 40+ languages.", "SonarQube 是数百万开发者用于发现缺陷、漏洞和泄露密钥的 AI 代码质量与安全验证平台。此插件在智能体编码流程中落实这些标准：涵盖 7,500 多种不同问题类型、密钥扫描、智能体分析，以及覆盖 40 多种语言的质量门禁。"],
    ["When enabled, Agent can use browser tools to open URLs, read web pages, and interact with browser content. This allows the Agent access to important (and often critical) knowledge and methods of validation, but any browser integration does increase exposure to external malicious parties for security exploits.", "启用后，智能体可以使用浏览器工具打开 URL、读取网页并与浏览器内容交互。这能让智能体获取重要知识和验证方式，但任何浏览器集成都可能增加遭受外部恶意利用的风险。"],
    ["Read, create, and edit Google Slides presentations. Use when creating presentations, when the user shares a slides.google.com URL, asks to summarize or extract content from a deck, wants slides drafted or updated, or wants a presentation exported. Don't use for Google Docs, Sheets, or Drive file management.", "读取、创建和编辑 Google 幻灯片。适用于制作演示文稿、打开 slides.google.com 链接、总结或提取演示内容、起草或更新幻灯片，以及导出演示文稿。不适用于 Google 文档、表格或云端硬盘文件管理。"],
    ["Give each Best of N fork its own clone of your Git repository instead of a copy-on-write overlay. Each fork is then a real repository, so commits it makes are kept when you choose it as the winner. Forks take longer to create, and the wait grows with the size of your repository. See go/jetski-best-of-n.", "为每个 Best of N 分支提供独立的 Git 仓库克隆，而非写时复制叠加层。每个分支都是真实仓库，因此在您将其选为优胜方案后会保留其提交记录。创建分支耗时更长，且等待时间随仓库体积增加。"],
    ["Let the agent use browser tools to open URLs, read web pages, and interact with browser content. This allows the agent access to important (and often critical) knowledge and methods of validation, but any browser integration does increase exposure to external malicious parties for security exploits.", "允许智能体使用浏览器工具打开网址、读取网页并与网页内容交互。这能让智能体获取重要（甚至关键）的信息与验证手段，但任何浏览器集成都会增加遭受外部恶意攻击与漏洞利用的风险。"],
    ["Let the agent use browser tools to open URLs, read web pages, and interact with browser content. This gives the agent access to important (and often critical) knowledge and methods of validation, but any browser integration does increase exposure to external malicious parties for security exploits.", "允许智能体使用浏览器工具打开 URL、读取网页并与浏览器内容交互。这能让智能体获取重要知识和验证方式，但任何浏览器集成都可能增加遭受外部恶意利用的风险。"],
    ["(Preview & Quota Heavy) Run a swarm: several agents working in parallel on one task, each in its own conversation, collaborating through a shared message board. Use when the work splits into pieces that can be done at the same time, or when a second pair of eyes should check the first pair's work.", "（预览版，配额消耗较高）启动智能体群组：多个智能体并行处理同一项任务，各自使用独立对话，并通过共享消息板协作。当工作可拆分成同时进行的部分，或需要其他智能体复核结果时使用。"],
    ["Discover UI plugin panels relevant to the current task and surface a one-click pill in chat to open (toggle) them in the side pane. Use when a running UI plugin's panel would help with what the user is doing, or right after the user enables a new UI plugin pane and a shortcut to open it is handy.", "查找与当前任务相关的界面插件面板，并在对话中提供一键按钮，用于打开或切换侧边面板。当正在运行的界面插件面板有助于用户完成当前工作，或用户刚启用新的界面插件面板、需要快捷打开方式时使用。"],
    ["When enabled, your UI will be slightly modified to ensure more consistent demos. This is only recommended for demo purposes. In most cases, you can run \"Antigravity: Start Demo Mode\" and \"Antigravity: Stop Demo Mode\" to control this switch and update your ~/.gemini/antigravity data directory.", "启用后，您的界面将稍作修改以确保演示的一致性。仅建议用于演示目的。在大多数情况下，您可以运行 “Antigravity: Start Demo Mode” 和 “Antigravity: Stop Demo Mode” 来控制此开关并更新您的 ~/.gemini/antigravity 数据目录。"],
    ["Google does not control the availability or functionality of third party developer tools. Your data from third party developer tools connected to your Antigravity instance may be shared with Google. Google will protect any such data in accordance with the Google Privacy Policy, found here:", "Google 无法控制第三方开发工具的可用性或功能。连接到您的 Antigravity 实例的第三方开发工具中的数据可能会与 Google 共享。Google 将按照以下 Google 隐私权政策保护此类数据："],
    ["Interactive guide to design and create a scheduled background automation. Use this skill when the user wants to create an automated or recurring scheduled task (e.g. \"summarize my emails every morning\", \"every Monday send me a to-do list\"). Also triggered by the /automation slash command.", "设计并创建定时后台自动化任务的交互式指南。当用户希望创建自动执行或定期运行的任务时使用此技能（例如“每天早上汇总我的邮件”“每周一给我发送待办事项清单”）。/automation 斜杠命令也会触发此技能。"],
    ["The agent never asks for confirmation before executing terminal commands (except those in the Deny list). This provides the agent with the maximum ability to operate over long periods without intervention, but also has the highest risk of the agent executing an unsafe terminal command.", "智能体在执行终端命令前从不请求确认（拒绝列表中的命令除外）。这能让智能体在无需干预的情况下最大程度地长时间自主运行，但也具有执行不安全终端命令的最高风险。"],
    ["Give each Best of N fork its own clone of your Git repository instead of a copy-on-write overlay. Each fork is then a real repository, so commits it makes are kept when you choose it as the winner. Forks take longer to create, and the wait grows with the size of your repository.", "为每个 Best of N Fork 提供独立的 Git 代码库克隆，而不是写时复制叠加层。这样一来，每个 Fork 都是真正的代码库，因此当您将其选为胜出方案时，其中所做的提交都会保留下来。创建 Fork 耗时更长，且等待时间会随着代码库大小的增加而延长。"],
    ["Agent auto-executes commands matched by an allow list entry. For Unix shells, an allow list entry matches a command if its space-separated tokens form a prefix of the command's tokens. For PowerShell, the entry tokens may match any contiguous subsequence of the command tokens.", "智能体将自动执行与允许列表条目匹配的命令。对于 Unix Shell，如果允许列表条目的空格分隔令牌是该命令令牌的前缀，则匹配。对于 PowerShell，条目令牌可匹配命令令牌的任意连续子序列。"],
    ["How to render rich interactive HTML widgets inline in the chat or as standalone artifacts. Use this skill when you want to show the user diagrams, data visualizations, interactive controls, educational walkthroughs, or any rich visual content beyond plain text and markdown.", "介绍如何在对话中内嵌或以独立产物形式呈现丰富的交互式 HTML 组件。需要向用户展示图表、数据可视化、交互控件、教学演示，或纯文本和 Markdown 之外的其他丰富视觉内容时使用此技能。"],
    ["Give each Best of N fork a full clone of your workspace, including its local commit history. Choosing a winner then gives your workspace that fork's state, so the commits it made are kept. Forks take longer to create than the default CitC clone. See go/jetski-best-of-n.", "为每个 Best of N 分支提供包含本地提交历史的完整工作区克隆。选出优胜方案后，工作区将采用该分支的状态并保留其提交记录。创建耗时比默认 CitC 克隆更长。"],
    ["Slightly modify your UI to ensure more consistent demos. This is only recommended for demo purposes. In most cases, you can run \"Antigravity: Start Demo Mode\" and \"Antigravity: Stop Demo Mode\" to control this switch and update your ~/.gemini/antigravity data directory.", "微调界面以确保演示效果更加一致。仅建议用于演示目的。大多数情况下，您可以运行“Antigravity: Start Demo Mode”和“Antigravity: Stop Demo Mode”来控制此开关并更新 ~/.gemini/antigravity 数据目录。"],
    ["Official Antigravity plugin for MongoDB Atlas (hosted MCP Server + Skills). Connect to the MongoDB-hosted Atlas MCP server, explore data, manage collections, optimize queries, generate reliable code, implement best practices, develop advanced features, and more.", "MongoDB Atlas 官方 Antigravity 插件（托管 MCP 服务器 + 技能）。连接 MongoDB 托管的 Atlas MCP 服务器，探索数据、管理集合、优化查询、生成可靠代码、落实最佳实践、开发高级功能等。"],
    ["Uses standalone Antigravity chords (e.g. Ctrl+I Focus Input, Ctrl+Shift+O New Conversation, Ctrl+K Picker in chat, Ctrl+, Settings, Ctrl+[/] History). Replaces Go to Symbol (Ctrl+Shift+O) and Trigger Suggest (Ctrl+I), and rebinds VS Code Settings to Ctrl+Alt+,.", "使用独立的 Antigravity 组合键（例如 Ctrl+I 聚焦输入框、Ctrl+Shift+O 新建对话、Ctrl+K 对话内选择器、Ctrl+, 设置、Ctrl+[/] 历史记录）。这会替换“转到符号”(Ctrl+Shift+O) 和“触发建议”(Ctrl+I)，并将 VS Code 设置重新绑定为 Ctrl+Alt+,。"],
    ["Use this form if you cannot connect to Remote Control. If your instance is already connected and you are experiencing issues in the browser, report directly from the Remote Control web page so that relevant logs are included. Some helpful information includes:", "如果您无法连接到远程控制，请使用此表单。如果您的实例已连接，但您在浏览器中遇到问题，请直接从远程控制网页报告问题，以便附上相关日志。有用的信息包括："],
    ["Interval in milliseconds between post-startup /healthz liveness probes (minimum 1000; 4x slower when the Antigravity view is hidden or unfocused). After 3 consecutive missed probes the backend is restarted automatically. Set to 0 to disable heartbeat probing.", "启动完成后存活探测接口的时间间隔（毫秒，最小 1000；当 Antigravity 视图隐藏或未聚焦时放慢为 4 倍）。连续 3 次探测失败后将自动重启后端；设为 0 可禁用心跳探测。"],
    ["Build applications and shell workflows with the Gemini Interactions API, Decisions API, Live API, Genie 4 interactive worlds, and Gemini API CLI, including text, image, video, speech, and music generation, managed agents, and real-time multimodal streaming.", "使用 Gemini Interactions API、Decisions API、Live API、Genie 4 交互世界和 Gemini API CLI 构建应用和命令行工作流。支持生成文本、图片、视频、语音和音乐，以及托管智能体和实时多模态流式传输。"],
    ["Installs sonarqube-cli if not already installed, authenticates, and integrates SonarQube with the current agent (installs analysis hooks & SonarQube MCP Server). Use when the user wants to set up SonarQube integration or asks to configure SonarQube.", "若尚未安装 sonarqube-cli，则安装它，完成身份验证并将 SonarQube 集成到当前智能体（安装分析钩子及 SonarQube MCP 服务器）。适用于用户希望设置 SonarQube 集成或要求配置 SonarQube 时。"],
    ["Robotics skills for any robot: 3D perception, collision-free motion planning, visual servoing, robot bring-up, sim2real, agent iteration, MuJoCo simulation, SimReady 3D asset authoring and physics auditing, and a live MuJoCo Studio 3D web sidecar.", "面向机器人的技能，涵盖三维感知、避障运动规划、视觉伺服、机器人启动调试、仿真到现实迁移、智能体迭代、MuJoCo 仿真、SimReady 三维资产制作和物理检查，并提供实时 MuJoCo Studio 三维网页侧栏。"],
    ["Show SonarQube quality gate status for a project — pass/fail and each condition (metric key, threshold, actual value), plus worst-offender breakdowns. Project key optional — resolved from `sonar-project.properties` or the MCP integration default.", "显示项目的 SonarQube 质量门禁状态——是否通过、各项条件（指标键、阈值、实际值）及最严重问题的明细。项目键可选，从 `sonar-project.properties` 或 MCP 集成默认配置中确定。"],
    ["Each rule lets the agent run the listed workflow files on the listed refs — each a comma-separated list like ci.yml, deploy.yml and main, dev (glob patterns like fix-* allowed), or * for all. Both fields must be set for a rule to grant anything.", "每条规则允许智能体在列出的引用上运行列出的工作流文件：两者均使用以逗号分隔的列表，例如 ci.yml, deploy.yml 和 main, dev（支持 fix-* 等 glob 模式），或使用 * 表示全部。两个字段均须设置，规则才会授予任何权限。"],
    ["Official Antigravity plugin for MongoDB Atlas (hosted MCP Server + Skills). Connect to the MongoDB-hosted Atlas MCP server, explore data, manage collections, optimize queries, generate reliable code, implement best practices, develop advanc…", "MongoDB Atlas 官方 Antigravity 插件（托管 MCP 服务器 + 技能）。连接 MongoDB 托管的 Atlas MCP 服务器，探索数据、管理集合、优化查询、生成可靠代码、落实最佳实践并开发高级…"],
    ["SonarQube is the AI code quality and security verification platform used by millions of developers to catch bugs, vulnerabilities, and leaked secrets. This plugin enforces those standards in the agent coding loop: 7,500+ distinct issue type…", "SonarQube 是数百万开发者用于发现缺陷、漏洞和泄露密钥的 AI 代码质量与安全验证平台。此插件在智能体编码流程中落实这些标准：涵盖 7,500 多种不同问题类型…"],
    ["Comprehensive guide and reference for the Antigravity Customization System. Use to explain how customizations work, their loading priority, discovery mechanisms, and to guide the creation of skills, rules, plugins, hooks, and MCP servers.", "Google Antigravity 自定义系统的全面指南与参考。用于解释自定义项的工作原理、加载优先级、发现机制，并指导技能、规则、插件、钩子及 MCP 服务器的创建。"],
    ["Can't import cookies from this Chrome profile while it isn't the active, most recently used profile or while a work or managed profile is open. Close any work or managed Chrome windows, switch to this profile in Chrome, then try again.", "当此 Chrome 配置文件不是当前活跃且最近使用的配置文件，或者有工作或受管理的配置文件处于打开状态时，无法从中导入 Cookie。请关闭所有工作或受管理的 Chrome 窗口，在 Chrome 中切换到此配置文件，然后重试。"],
    ["Give your AI agent 600,000+ real app screens, and the skills to use them. Includes the Mobbin MCP and a skill that redesigns your screen from patterns real apps ship, in your own design system, with the references behind every change.", "为人工智能智能体提供超过 60 万个真实应用界面及使用这些界面的技能。包含 Mobbin MCP 和一项技能，可根据真实应用采用的模式，使用您自己的设计系统重新设计界面，并提供每项更改的参考依据。"],
    ["Some sites block embedding (via X-Frame-Options or CSP) and will show a fallback message. Blocked-page detection is best-effort (based on a load timeout), so it may occasionally be wrong. Use \"Open in new tab\" if a page doesn't load.", "部分网站会阻止嵌入（通过 X-Frame-Options 或 CSP）并显示备用消息。对被阻止网页的检测仅为尽力尝试（基于加载超时），因此偶尔可能会误判。如果网页无法加载，请使用“在新标签页中打开”。"],
    ["Show a floating notification card when background conversations need your input. Answer questions, approve commands, and grant permissions without leaving your current conversation. Share feedback at go/inline-actions-feedback.", "当后台对话需要您输入时显示浮动通知卡片。无需离开当前对话即可回答问题、批准命令和授予权限。可在 go/inline-actions-feedback 分享反馈。"],
    ["ONLY for the native-swarm worker whose brief says it is the monitor. On a timer, it checks whether the whole swarm has stalled and calls on the one member who can unstick it. Coordinators and other workers: do not load this.", "仅供任务说明中被指定为监控员的原生 Swarm 成员使用。它会定时检查整个群组是否停滞，并请能解除阻碍的成员介入。协调员和其他成员不要加载此技能。"],
    ["AI coding agents are known to have certain security risks, including autonomous code execution, data exfiltration, prompt injection and supply chain risks. Ensure that you monitor and verify all actions taken by the agent.", "AI 编程智能体存在一定的安全风险，包括自主执行代码、数据外传、提示词注入和供应链风险。请确保监控并核实智能体执行的所有操作。"],
    ["This project is in Restricted Mode because it contains an untrusted folder. Customizations from this project (MCP servers, hooks, agents, plugins, environment variables) are blocked until all of its folders are trusted.", "由于此项目包含不受信任的文件夹，因此正处于受限模式。在信任其所有文件夹之前，系统会阻止此项目中的自定义项（MCP 服务器、Hook、智能体、插件、环境变量）。"],
    ["Accept payments and grow your business. Stripe's official MCP server enables AI agents to manage customers, products, prices, payment links, invoices, subscriptions, and refunds, as well as search Stripe documentation.", "接受付款并拓展业务。Stripe 官方 MCP 服务器支持人工智能智能体管理客户、产品、价格、付款链接、发票、订阅和退款，并搜索 Stripe 文档。"],
    ["Uses standalone Antigravity chords (e.g. ⌘I Focus Input, ⌘⇧O New Conversation, ⌘K Picker in chat, ⌘, Settings, ⌘[/] History). Replaces Go to Symbol (⌘⇧O) and Trigger Suggest (⌘I), and rebinds VS Code Settings to ⌘⌥,.", "使用独立的 Antigravity 组合键（例如 ⌘I 聚焦输入框、⌘⇧O 新建对话、⌘K 对话内选择器、⌘, 设置、⌘[/] 历史记录）。这会替换“转到符号”(⌘⇧O) 和“触发建议”(⌘I)，并将 VS Code 设置重新绑定为 ⌘⌥,。"],
    ["Controls whether terminal commands require your approval before running.  Note: A change to this setting will only apply to new messages sent to the agent. In-progress responses will use the previous setting value.", "控制终端命令在执行前是否需要你的审批。注意：此设置的更改仅适用于向智能体发送的新消息，进行中的响应将继续使用先前的设置。"],
    ["Useful for tasks that require file access across your full machine. The agent has full read and write access to all local files, but all proposed terminal commands require manual review and approval before running.", "适用于需要访问整台机器上文件的任务。智能体对所有本地文件拥有完全读写权限，但所有提议的终端命令在运行前都需要人工审查并批准。"],
    ["Collection of tools for tandem mass spectrometry (MS/MS) analysis, including spectrum preprocessing, GNPS and MoNA spectral library search, SIRIUS formula prediction, and MetFrag and MAGMa fragment annotation.", "用于串联质谱（MS/MS）分析的工具集，包括谱图预处理、GNPS 和 MoNA 谱库检索、SIRIUS 分子式预测，以及 MetFrag 和 MAGMa 碎片注释。"],
    ["Estimates the storage and memory impact of encrypting fields in collections with Queryable Encryption (QE) enabled. Do NOT use for collections that use Client-Side Field Level Encryption (CSFLE) instead of QE.", "估算在启用 Queryable Encryption（QE）的集合中加密字段所需的存储和内存开销。不要用于采用 Client-Side Field Level Encryption（CSFLE）而非 QE 的集合。"],
    ["The breakdown below shows token usage from customizations like rules, skills, and MCP. If a budget is exceeded, large rules are demoted to path pointers and large customizations are excluded automatically.", "下方明细显示了来自规则、技能和 MCP 等自定义项的 token 使用情况。如果超出预算，大型规则将自动降级为路径指针，大型自定义项将被自动排除。"],
    ["You are logged in using Application Default Credentials (ADC). To log out, undo any changes to ~/.gemini/config/config.json (or unset AGY_ADC_AUTH if launched from terminal) and restart the application.", "您已使用应用默认凭据 (ADC) 登录。如要退出账号，请撤销对 ~/.gemini/config/config.json 所做的任何更改（如果从终端启动，则取消设置 AGY_ADC_AUTH），然后重启应用。"],
    ["Automatically migrate legacy workflows to modern skills across global and workspace configurations. Scans for existing workflows, creates target SKILL.md files, and safely archives old workflow files.", "自动将全局及工作区配置中的旧工作流迁移为新版技能。会扫描已有工作流、创建目标 SKILL.md 文件，并安全归档旧工作流文件。"],
    ["Equip Antigravity with specialized Postman skills for the complete API lifecycle. Discover, design, test, document, mock, monitor, and improve APIs through agent-friendly, filesystem-first workflows.", "为 Antigravity 配备覆盖完整 API 生命周期的 Postman 专业技能。通过面向智能体、以文件系统优先的工作流发现、设计、测试、文档化、Mock、监控和改进 API。"],
    ["Allow, ask, or block websites the agent can visit in the browser or read directly (same list as Permissions). Browser subagent runs in the built-in browser, so no separate browser install is needed.", "设置智能体可在浏览器中访问或直接读取的网站，可选择允许、询问或阻止。此列表与“权限”中的列表相同。浏览器子智能体在内置浏览器中运行，无需另行安装浏览器。"],
    ["Cookies the built-in browser stores for each site. Deleting a site's cookies usually signs you out of it. Other site data (local storage, IndexedDB, cache) is cleared only by Browsing data → Clear.", "内置浏览器为每个网站存储的 Cookie。删除网站的 Cookie 通常会使您退出该网站的登录状态。其他网站数据（本地存储、IndexedDB、缓存）只能通过“浏览数据 → 清除”来清除。"],
    ["A high-risk mode that disables all safety barriers. The agent operates with full system access, auto-executes all terminal commands, and reads or writes to all local files without review prompts.", "一种停用所有安全屏障的高风险模式。智能体以完全系统访问权限运行，自动执行所有终端命令，且无需审查提示即可读写所有本地文件。"],
    ["When toggled on, Antigravity IDE will use your AI credits to fulfill model requests once you're out of model quota. Antigravity IDE will always use your model quota first before using AI credits.", "开启后，当模型配额用完时，Antigravity IDE 将使用 AI 点数完成模型请求。Antigravity IDE 始终会先使用模型配额，再使用 AI 点数。"],
    ["Search and filter SonarQube issues for a project, branch, or pull request via sonarqube-cli (`-p` is always required on the CLI; resolve the key from user arguments or sonar-project.properties)", "通过 sonarqube-cli 搜索并筛选项目、分支或 PR 的 SonarQube 问题（CLI 始终需要 `-p`；从用户参数或 sonar-project.properties 确定项目键）"],
    ["What the coordinator writes so the Swarm UI's Overview can show the swarm's goal, its groups of work and a screenshot timeline. Load it before you brief and add the first workers to a swarm.", "协调者写入的内容，用于在 Swarm 界面的概览中展示集群目标、工作分组与截图时间线。请在布置任务并添加首批工作智能体前加载。"],
    ["Query your SentinelOne Singularity Console from Antigravity through a self-hosted, read-only Purple AI MCP server. Requires an active console deployment, your console URL, and an API token.", "通过自托管的只读 Purple AI MCP 服务器从 Antigravity 查询 SentinelOne Singularity 控制台。需要已部署的控制台实例、控制台 URL 及 API 令牌。"],
    ["Useful for typical development with an emphasis on security. It prioritizes safety over speed by requiring manual approval for all terminal commands and files outside the project directory.", "适用于注重安全性的常规开发。此模式安全优先于速度，要求对所有终端命令以及项目目录之外的文件进行人工批准。"],
    ["Agent asks for permission before executing commands matched by a deny list entry. The deny list follows the same matching rules as the allow list and takes precedence over the allow list.", "在执行与拒绝列表条目匹配的命令前，智能体会先请求权限。拒绝列表遵循与允许列表相同的匹配规则，且优先级高于允许列表。"],
    ["When toggled on, Antigravity will use your AI credits to fulfill model requests once you're out of model quota. Antigravity will always use your model quota first before using AI credits.", "开启后，当模型配额用完时，Antigravity 将使用 AI 点数完成模型请求。Antigravity 始终会先使用模型配额，再使用 AI 点数。"],
    ["Enforce settings that prevent the agent from autonomously running targeted exploits and require human review for all agent actions. Visit antigravity.google/docs/strict-mode for details.", "强制启用安全设置，防止智能体自主执行针对性的漏洞利用，并要求所有智能体操作均经过人工审核。详情请访问 antigravity.google/docs/strict-mode。"],
    ["Only use MCP servers from developers you trust. Google does not control which tools developers make available and cannot verify that they will work as intended or that they won't change.", "请仅使用您信任的开发者提供的 MCP 服务器。Google 无法控制开发者提供哪些工具，也无法验证这些工具是否能按预期运行或不会发生变化。"],
    ["Try out early-stage features before they ship. These may be changed or removed at any time. These features are experimental, and we make no guarantees about performance or functionality.", "在正式发布前试用早期功能。这些功能随时可能更改或移除。这些功能均为实验性功能，我们不对其性能或功能作任何保证。"],
    ["Automated safeguards help to protect your conversations from insecure or unsafe content. That being said, users should be aware of potential agentic risks, including data exfiltration.", "自动安全措施有助于保护对话免受不安全内容的影响。用户仍应了解智能体可能带来的风险，包括数据外传。"],
    ["Path to a PEM-encoded CA certificate file (for example, a corporate TLS inspection root CA) trusted by the Antigravity extension and language server alongside system root certificates.", "由 Antigravity 扩展和语言服务器与系统根证书一并信任的 PEM 编码 CA 证书文件路径（例如企业 TLS 检测根证书）。"],
    ["Ask a question of the live web and get a table back. Keenable SELECT runs many searches, reads the pages and extracts the fields you need in one call. Sign in with a Keenable account.", "向实时网页提问并直接返回表格结果。Keenable SELECT 可在一次调用中执行多次搜索、读取网页并提取所需字段。需登录 Keenable 账号。"],
    ["View your available model quota and AI credits. Model quota refreshes periodically based on your plan. Enable AI Credit Overages to continue using models when your quota is exhausted.", "查看可用的模型配额和 AI 点数。模型配额会根据您的方案定期刷新。启用 AI 点数超额使用后，可在配额耗尽时继续使用模型。"],
    ["Controls how much time and quota the model spends reasoning before responding. Higher effort improves accuracy on hard problems, at the cost of slower responses and higher quota use.", "控制模型在回答前用于推理的时间和配额。力度越高，解决难题的准确率越高，但响应速度会变慢，消耗的配额也会增加。"],
    ["Agent skills for Neo4j graph database — write Cypher queries, design graph models, use drivers, run imports, build GraphRAG pipelines, run GDS algorithms, and manage Aura instances.", "用于 Neo4j 图数据库的智能体技能：编写 Cypher 查询、设计图模型、使用驱动、导入数据、构建 GraphRAG 流程、运行 GDS 算法和管理 Aura 实例。"],
    ["Databricks skills for the CLI, Apps, Lakebase, Model Serving, Lakeflow Jobs, Spark Declarative Pipelines, Declarative Automation Bundles (DABs), and classic-to-serverless migration.", "适用于 Databricks 命令行、应用、Lakebase、模型服务、Lakeflow 作业、Spark 声明式流水线、声明式自动化包以及从经典架构迁移到无服务器架构的技能。"],
    ["Sign in to an app once and your agent can use it on any device. Newly connected apps are available in new conversations. Open an app to see the account it uses or to disconnect it.", "只需登录一次应用，您的智能体即可在任意设备上使用该应用。新连接的应用将在新对话中可用。打开应用即可查看其使用的账号或断开连接。"],
    ["Sign in to an app once and your agent can use it on any device. Newly connected apps are available on your next message. Open an app to see the account it uses or to disconnect it.", "只需登录一次应用，您的智能体即可在任意设备上使用该应用。新连接的应用将在您的下一条消息中可用。打开应用即可查看其使用的账号或断开连接。"],
    ["Terminal commands automatically proceed inside the sandbox. A command that needs to leave the sandbox proceeds only if an agent judges it reversible, and otherwise requests review.", "终端命令会在沙盒内自动继续执行。需要脱离沙盒的命令仅在智能体判断其可逆时才会继续执行，否则会请求审查。"],
    ["Adds an Autonomous Mode switch to the modes dropdown below the input box. Turns sent with it on run non-interactively: the agent does not ask questions or request new permissions.", "在输入框下方的模式下拉菜单中添加“自主模式”开关。开启后发送的轮次将以非交互方式运行：智能体不会提问或请求新权限。"],
    ["Please describe the feature you'd like to see. The more detailed the requirements, the easier it will be for our team to incorporate your ideas. Some helpful information includes:", "请描述您希望看到的功能。需求越详细，我们的团队就越容易采纳您的想法。有用的信息包括："],
    ["Find files with code duplications in a SonarQube project and inspect duplication blocks for a file (project key optional when MCP integration already defines the default project)", "查找 SonarQube 项目中存在重复代码的文件，并检查文件中的重复代码块（MCP 集成已指定默认项目时，项目键可省略）"],
    ["Sets the `workspaceUri` URL parameter and reloads, repointing the active workspace. Pick a folder from an existing project or enter a custom URI (e.g. file:///path/to/workspace).", "设置 `workspaceUri` URL 参数并重新加载以重定向活动工作区。请从现有项目中选择文件夹，或输入自定义 URI（例如 file:///path/to/workspace）。"],
    ["This page is taking longer than expected to load, or it may be blocking embedded views (via X-Frame-Options or CSP). We'll keep waiting, or you can open it directly in a new tab.", "此网页的加载时间超出预期，或者可能阻止嵌入式视图（通过 X-Frame-Options 或 CSP）。我们会继续等待，或者您也可以直接在新标签页中打开。"],
    ["Your Antigravity use will be associated with provided project. Make sure you trust the project ID before proceeding. Account activity and data may be logged by your organization.", "您对 Antigravity 的使用将与所提供的项目关联。继续操作前，请务必确保您信任该项目 ID。您的组织可能会记录账号活动和数据。"],
    ["Verify that these licenses were provided by your administrator and that you trust the project ID before proceeding. Account activity and data may be logged by your organization.", "继续操作前，请先确认这些许可证由您的管理员提供，且您信任该项目 ID。您的组织可能会记录账号活动和数据。"],
    ["The files below were changed by the agent and will be reverted, but other files may also be affected if your workspace changed for other reasons (e.g. a sync) in the meantime.", "以下文件曾由智能体更改，系统将还原这些文件；但如果您的工作区在此期间因其他原因（例如同步）而发生更改，其他文件也可能会受到影响。"],
    ["Access denied: couldn't load your conversations. Check that your account has an active Gemini Enterprise license for this project, or contact your organization administrator.", "访问被拒绝，无法加载您的对话。请检查您的账号是否拥有此项目的有效 Gemini Enterprise 许可，或与您所在组织的管理员联系。"],
    ["Use the IDE's shell integration to detect and report terminal command execution. When disabled, the agent uses its own shell. Restart the application for this to take effect.", "使用 IDE 的 Shell 集成来检测并报告终端命令执行情况。禁用时，智能体将使用自带 Shell。重启应用后生效。"],
    ["Browser tools run on the SSH host this window is connected to, and Chrome there isn't accepting remote debugging. Complete these steps on the SSH host, not on this computer:", "浏览器工具在此窗口连接的 SSH 主机上运行，而该主机上的 Chrome 未接受远程调试连接。请在该 SSH 主机（而非此计算机）上完成以下步骤："],
    ["When enabled, Agent is given awareness of lint errors created by its edits and may fix them without explicit user prompting. Note that this may increase Agent's tool usage.", "启用后，智能体将获悉其编辑产生的 Lint 错误，并可在用户未明确要求的情况下修复这些错误。请注意，这可能增加智能体的工具使用量。"],
    ["Build applications with the Gemini Interactions API and Live API, including text, image, video, and speech generation, managed agents, and real-time multimodal streaming.", "使用 Gemini Interactions API 和 Live API 构建应用，支持文本、图像、视频和语音生成、托管智能体及实时多模态流。"],
    ["Permanently delete your remote conversations, projects, scheduled tasks, connected plugins and settings. Data in the desktop app and your Google account are not affected.", "永久删除你的远程会话、项目、定时任务、已连接的插件及设置。桌面客户端本地数据及你的 Google 账号不受影响。"],
    ["Plans the work, makes design decisions, and reviews the result. Pick a top-tier model. You can also pick one per conversation from the Orchestrator row in the model menu.", "规划工作、制定设计决策并审查结果。请选择顶级模型。您也可以在模型菜单的“编排器”行中为每个对话单独选择。"],
    ["When Turbo mode is on, the agent will automatically capture screenshots in the Browser without explicit user input. You can toggle this setting in Antigravity's settings.", "在 Turbo 模式下，智能体会自动在浏览器中截取屏幕截图，无需您主动操作。您可以在 Antigravity 设置中更改此选项。"],
    ["Additional command line arguments passed to the language server. Only honored from User (or Remote machine) settings; values in Workspace or Folder settings are ignored.", "传递给语言服务器的额外命令行参数。仅在用户（或远程主机）设置中生效，工作区或文件夹设置中的值将被忽略。"],
    ["The agent never asks for review. This maximizes the autonomy of the agent, but also has the highest risk of the agent operating over unsafe or injected artifact content.", "智能体从不请求审查。这能最大限度提高自主性，但智能体处理不安全或被注入恶意内容的产物时执行操作的风险也最高。"],
    ["The breakdown below shows token usage from customizations like skills, rules, and MCP. If the budget is exceeded, large customizations will be truncated automatically.", "下面的明细展示技能、规则和 MCP 等自定义内容的 Token 使用量。如果超出预算，较大的自定义内容会被自动截断。"],
    ["Search for software composition analysis (SCA) dependency risks in a SonarQube project (project key optional when MCP integration already defines the default project)", "在 SonarQube 项目中查找软件成分分析（SCA）所识别的依赖风险（MCP 集成已指定默认项目时，项目键可省略）"],
    ["Agent never asks for review. This maximizes the autonomy of the Agent, but also has the highest risk of the Agent operating over unsafe or injected Artifact content.", "智能体从不请求审查。这能最大限度提高自主性，但智能体处理不安全或被注入恶意内容的产物时执行操作的风险也最高。"],
    ["Connect Antigravity to your Notion workspace with the Notion MCP server, plus skills for research, documentation, meeting prep, specs, trackers, and project updates.", "通过 Notion MCP 服务器将 Antigravity 连接到 Notion 工作区，并使用研究、文档、会议准备、规格说明、跟踪和项目更新技能。"],
    ["Allow Tab to view and edit the files in .gitignore. Use with caution if your .gitignore lists files containing credentials, secrets, or other sensitive information.", "允许 Tab 键查看和编辑 .gitignore 中的文件。如果您的 .gitignore 列出了包含凭据、机密或其他敏感信息的文件，请谨慎使用。"],
    ["Find files with low test coverage and inspect uncovered lines in a SonarQube project (project key optional when MCP integration already defines the default project)", "查找 SonarQube 项目中测试覆盖率较低的文件，并检查未覆盖的代码行（MCP 集成已指定默认项目时，项目键可省略）"],
    ["Search and retrieve official documentation across Google Cloud, Gemini, Android, Firebase, Flutter, and Web. Requires Google Cloud credentials (ADC) or an API key.", "搜索并获取 Google Cloud、Gemini、Android、Firebase、Flutter 和 Web 的官方文档。需要 Google Cloud 凭据（ADC）或 API 密钥。"],
    ["Use VS Code friendly shortcuts (Cmd+L / Ctrl+L for chat, Cmd+Shift+L for new conversation, Cmd+Shift+A for search) to avoid colliding with built-in IDE shortcuts.", "使用兼容 VS Code 的快捷键（Cmd+L / Ctrl+L 打开对话，Cmd+Shift+L 新建对话，Cmd+Shift+A 搜索），避免与 IDE 内置快捷键冲突。"],
    ["Orchestrates Android development tasks including project creation, deployment, SDK management, and environment diagnostics using the `android` command-line tool.", "使用 android 命令行工具协调 Android 开发任务，包括项目创建、部署、SDK 管理和环境诊断。"],
    ["Configure the browser subagent. It requires Google Chrome to be installed. The browser subagent can be invoked by typing /browser in the conversation input box.", "配置浏览器子智能体。它需要安装 Google Chrome。你可以在对话输入框中输入 /browser 来调用浏览器子智能体。"],
    ["Skills for integrating the Scandit Data Capture SDK: product selection, docs and implementation guides for barcode scanning, ID capture and smart label capture.", "用于集成 Scandit Data Capture SDK 的技能：提供条码扫描、证件识别和智能标签识别的产品选型、文档与实现指南。"],
    ["Connect Antigravity to Dropbox to search, inspect, summarize, share, collect uploads, organize folders, and clean up files with confirmation for write actions.", "将 Antigravity 连接到 Dropbox，以搜索、查看、总结和共享文件，收集上传内容并整理文件夹；写入操作需要确认。"],
    ["Official Supabase plugin for Antigravity with Supabase skills and MCP access for project management, database work, auth, storage, and Postgres best practices.", "Supabase 官方 Antigravity 插件，提供 Supabase 技能和 MCP 访问能力，支持项目管理、数据库操作、身份验证、存储以及 Postgres 最佳实践。"],
    ["Deploy, configure, monitor, and troubleshoot apps, databases, and infrastructure on Railway from Antigravity with Railway's agent skill and hosted MCP server.", "通过 Railway 智能体技能和托管 MCP 服务器，在 Antigravity 中部署、配置、监控和排查 Railway 上的应用、数据库及基础设施。"],
    ["Install popular language extensions. Language extensions are required for some Agent features. Other extensions can be found on the marketplace in the editor.", "安装热门语言扩展程序。部分智能体功能需要使用语言扩展程序。您可以在编辑器的插件市场中找到其他扩展程序。"],
    ["Logs each telemetry event to the browser's DevTools console as it fires, with the click or key that caused it. Stays on across reloads until you turn it off.", "在每个遥测事件触发时将其连同触发它的点击或按键实时输出到浏览器的 DevTools 控制台。跨页面刷新保持生效，直到手动关闭。"],
    ["A permanent Chief of Staff conversation in the sidebar that manages your other conversations: delegate tasks, check status, and read results from one place.", "在侧边栏保留一个统筹助手对话，集中管理其他对话：分派任务、检查状态并查看结果。"],
    ["Add Auth0 authentication to any app: login, MFA, SSO, Organizations, RBAC, custom domains, and branding. Debug auth errors and migrate from other providers.", "为应用添加 Auth0 身份验证，包括登录、多因素认证、单点登录、组织、基于角色的访问控制、自定义域名和品牌设置；排查身份验证错误并从其他提供商迁移。"],
    ["Free users and Google AI Plus users receive the minimum base limits on Antigravity. You can upgrade to Google AI Pro or above to receive higher rate limits.", "免费用户和 Google AI Plus 用户可获得 Antigravity 的最低基础额度。升级到 Google AI Pro 或更高版本可获得更高的速率限制。"],
    ["Investigate production issues with real Dynatrace data: problems and root causes, logs, metrics, traces, and vulnerabilities, via skills and the MCP server.", "通过技能和 MCP 服务器，使用真实 Dynatrace 数据调查生产问题，包括问题及根因、日志、指标、链路追踪和漏洞。"],
    ["Automate workflows across 10,000+ apps. Run one-off actions or build automations for YouTube, Instagram, Gmail, Facebook Pages, LinkedIn, Slack, Pinterest.", "在超过 10,000 款应用中实现工作流自动化。可执行单次操作，或为 YouTube、Instagram、Gmail、Facebook 主页、LinkedIn、Slack 和 Pinterest 构建自动化流程。"],
    ["Build, publish, and manage WordPress.com and Jetpack-connected sites. Draft posts, edit blocks, check traffic stats, moderate comments, and manage plugins.", "构建、发布和管理 WordPress.com 及连接 Jetpack 的网站，起草文章、编辑区块、查看流量统计、审核评论并管理插件。"],
    ["Respond to and investigate incidents, manage on-call schedules and escalations, and write runbooks and skills. Bundles the official incident.io MCP server.", "响应和排查事件、管理值班排班和升级策略，并编写运维手册和技能。内置官方 incident.io MCP 服务器。"],
    ["Add authentication and user management with Clerk. Skills for setup, frameworks, organizations, billing, webhooks, and testing, plus the Clerk MCP server.", "用 Clerk 添加身份验证和用户管理。提供配置、框架集成、组织、计费、Webhook 和测试技能，以及 Clerk MCP 服务器。"],
    ["Build and deploy on Netlify: functions, edge functions, blobs, database, identity, forms, image CDN, caching, and AI Gateway, plus the Netlify MCP server.", "在 Netlify 上构建和部署，使用函数、边缘函数、对象存储、数据库、身份、表单、图像 CDN、缓存、AI 网关及 Netlify MCP 服务器。"],
    ["Honors standard VS Code shortcuts without collisions (e.g. Ctrl+L Focus Input, Ctrl+Shift+L New Conversation, Ctrl+Shift+A Picker, Ctrl+Shift+, Settings).", "遵循标准 VS Code 快捷键且无冲突（例如 Ctrl+L 聚焦输入框、Ctrl+Shift+L 新建对话、Ctrl+Shift+A 选择器、Ctrl+Shift+, 设置）。"],
    ["Plugins are packaged collections of skills and MCPs to help the Agent work with Google developer products. You can always change your choices in Settings.", "插件是打包整合的 Skill 和 MCP 集合，可帮助智能体配合使用 Google 开发者产品。您随时可以在“设置”中更改选择。"],
    ["Research U.S. case law, statutes, regulations, and court rules. Find authorities, check quotations against opinions, and see how later courts cite a case.", "检索美国判例、法律、法规和法院规则。查找法律依据、核对判决原文中的引述，并查看后续法院的引用方式。"],
    ["Up-to-date documentation lookup. Pull version-specific documentation and code examples directly from source repositories into your coding agent's context.", "查询最新文档。直接从源码代码库拉取对应版本的文档与代码示例到编程智能体的上下文中。"],
    ["Uploaded project files and in-chat attachments are stored on Google servers and mounted into your cloud sandbox so your agent can read and work with them.", "上传的项目文件和聊天附件存储在 Google 服务器上，并挂载到你的云端沙盒中，以便智能体读取与处理。"],
    ["Investigate incidents, check who's on call, and query logs, metrics, traces, errors and RUM in Better Stack. Build dashboards and manage uptime monitors.", "在 Better Stack 中排查事件、查看值班人员，查询日志、指标、追踪记录、错误和真实用户监控数据。支持创建仪表板和管理可用性监控。"],
    ["Please describe the issue in detail. The more actionable your feedback, the quicker our team can address your request. Some helpful information includes:", "请详细描述该问题。您的反馈越具有可操作性，我们的团队就能越快地处理您的请求。有用的信息包括："],
    ["Set up Sentry monitoring, investigate production errors, and configure alerts and releases with expert skills and live context from your Sentry projects.", "借助专业技能和 Sentry 项目的实时上下文配置 Sentry 监控、排查生产环境错误，并设置告警和版本发布。"],
    ["Automatically prompt you to restart the app when a new update is available. When disabled, you can check for updates manually from the application menu.", "有新版本可用时自动提示重启应用。禁用后，你可以通过应用程序菜单手动检查更新。"],
    ["Turn an idea into a website, dashboard, report, or small web tool you can share. Build it in chat or bring your own work, and publish it with Spacefast.", "将想法做成可分享的网站、仪表板、报告或小型网页工具。可在对话中创建或导入已有作品，再用 Spacefast 发布。"],
    ["Agents created by this automation run in a dedicated workspace with its own permissions. You can change the permissions in the workspace settings page.", "此自动化任务创建的智能体会在具有独立权限的专用工作区中运行。您可以在工作区设置页面中更改权限。"],
    ["When enabled, the agent will be able to access its knowledge base to inform its responses and automatically generate knowledge items in the background.", "启用后，智能体将能够访问其知识库以辅助生成回复，并在后台自动生成知识项。"],
    ["Allow, ask, or block websites the agent can visit in the browser or read directly (same list as Permissions). Browser subagent requires Google Chrome.", "设置智能体可在浏览器中访问或直接读取的网站，可选择允许、询问或阻止。此列表与“权限”中的列表相同。浏览器子智能体需要使用 Google Chrome。"],
    ["Search the live web and fetch page content with Parallel's hosted MCP server. Free access with no Parallel account, API key, or Parallel CLI required.", "使用 Parallel 托管的 MCP 服务器搜索实时网页并抓取页面内容。免费使用，无需 Parallel 账号、API 密钥或 Parallel CLI。"],
    ["Grant the selected actions on the listed branch names — a comma-separated list like main, dev, prod (glob patterns like fix-* allowed), or * for all.", "为列出的分支名称授予所选操作权限：使用以逗号分隔的列表，例如 main, dev, prod（支持 fix-* 等 glob 模式），或使用 * 表示全部。"],
    ["SEO workflows on live Semrush data: keyword research, site audits, backlinks, competitor, traffic and market analytics, PPC, and AI brand visibility.", "基于实时 Semrush 数据执行搜索引擎优化工作流，包括关键词研究、网站审计、反向链接、竞争对手、流量和市场分析、按点击付费广告及人工智能品牌可见度。"],
    ["Use the official CrowdStrike-hosted MCP server to work across Falcon: detections, cases, threat intel, SIEM, hosts, vulnerabilities, cloud, and more.", "使用 CrowdStrike 官方托管的 MCP 服务器处理 Falcon 中的检测、案件、威胁情报、安全信息与事件管理、主机、漏洞和云资源等。"],
    ["Build and debug pipelines, manage deployments, investigate security findings, and operate Harness with connected tools and reusable workflow skills.", "通过已连接的工具和可复用工作流技能构建和调试流水线、管理部署、排查安全问题并操作 Harness。"],
    ["Build, test, and debug Docusign integrations with developer skills for authentication, template-based signing, envelope status, and troubleshooting.", "构建、测试和调试 Docusign 集成。提供身份验证、基于模板的签署、信封状态查询和故障排查技能。"],
    ["Free tier conversations may be used to improve Google products and AI models, and may be reviewed by people. Avoid sharing confidential information.", "免费层级中的对话可能会用于改进 Google 产品和 AI 模型，且可能会由人工审核。请避免分享机密信息。"],
    ["Agent plugin for PingOne multi-tenant. Includes skills and a remote MCP server that lets AI agents configure and monitor your PingOne environments.", "面向 PingOne 多租户的智能体插件。包含技能和远程 MCP 服务器，让智能体能够配置和监控你的 PingOne 环境。"],
    ["Agents created by this automation run in a dedicated project with its own permissions. You can change the permissions in the project settings page.", "此自动化任务创建的智能体会在具有独立权限的专用项目中运行。您可以在项目设置页面中更改权限。"],
    ["Read-only marketing analytics: report spend, conversions, CPA and ROAS across ad platforms, GA4 and Search Console. It never changes your accounts.", "只读营销分析。汇总广告平台、GA4 和 Search Console 的支出、转化、单次获客成本和广告支出回报，不会改动账号。"],
    ["Build, test, and manage n8n workflows and Agents through your instance MCP server. Use official skills for node setup, credentials, and debugging.", "通过你自己的 n8n 实例 MCP 服务器构建、测试和管理工作流与智能体。支持使用官方技能配置节点、凭据和排查问题。"],
    ["Please describe your auth or billing issue. More details will help our support team resolve your issue quicker. Some helpful information includes:", "请描述您的身份验证或结算问题。详细信息有助于我们的支持团队更快地解决您的问题。有用的信息包括："],
    ["Search Intercom conversations, contacts, and companies, spot support trends, and install the Intercom Messenger with secure identity verification.", "搜索 Intercom 对话、联系人和公司，发现支持趋势，并安装具有安全身份验证的 Intercom Messenger。"],
    ["Automatically prompt you to restart the app when a new update is available. When disabled, you can check for updates manually from the app menu.", "有新更新可用时，自动提示您重启应用。停用后，您可以从应用菜单手动检查更新。"],
    ["The agent made no code changes, but other files may still be affected if your workspace changed for other reasons (e.g. a sync) in the meantime.", "智能体未做任何代码更改，但如果您的工作区在此期间因其他原因（例如同步）而发生更改，其他文件仍可能会受到影响。"],
    ["Enter a valid public https:// server URL without credentials, backslashes, or \"..\" path segments (for example, https://server.example.com/mcp).", "请输入有效的公开 https:// 服务器 URL，不要包含凭据、反斜杠或“..”路径段（例如 https://server.example.com/mcp）。"],
    ["Plan and track work in monday.com from Antigravity: create, update and assign items, write docs, and build forms that turn requests into items.", "在 Antigravity 中规划和跟踪 monday.com 工作：创建、更新及分配事项，编写文档，并创建将请求转为事项的表单。"],
    ["Up-to-date documentation lookup. Pull version-specific documentation and code examples directly from source repositories into your LLM context.", "查询最新文档，将指定版本的文档和代码示例直接从源代码库引入大语言模型上下文。"],
    ["Build and deploy Base44 full-stack apps: CLI project management, JavaScript/TypeScript SDK development, and production troubleshooting skills.", "构建和部署 Base44 全栈应用，包括命令行项目管理、JavaScript/TypeScript SDK 开发和生产环境排查技能。"],
    ["Choose the models Orchestrator uses. A larger, smarter orchestrator model with a faster, cheaper executor gives high quality for fewer tokens.", "选择编排器使用的模型。将规模更大、更智能的编排器模型与速度更快、成本更低的执行器搭配使用，可用更少的 Token 获得高质量结果。"],
    ["Specifies the agent's behavior when asking for review on artifacts, which are documents it creates to enable a richer conversation experience.", "指定智能体请求审查产物时的行为。产物是智能体创建的文档，用于提供更丰富的对话体验。"],
    ["You should not enter any sensitive information on this site (for example, passwords or credit cards), because it could be stolen by attackers.", "请勿在此网站上输入任何敏感信息（例如密码或信用卡信息），因为攻击者可能会盗取这些信息。"],
    ["Git-on-Borg repository used when creating a new Cog workspace from your initial prompt (e.g., chromium/src or android/platform/superproject).", "用于根据你的初始提示创建 Cog 工作区的 Git-on-Borg 仓库（例如 chromium/src 或 android/platform/superproject）。"],
    ["Guidelines for interacting with GitHub and request permissions from the user when commands fail due to restrictions in the agent environment.", "与 GitHub 交互的指南；当命令因智能体运行环境的限制而失败时，向用户请求权限。"],
    ["New: Gemini can listen to your voice directly. Turn this on to attach your recording so the model hears it natively, not just the transcript.", "新功能：Gemini 可以直接聆听您的语音。开启此功能即可附加您的录音，让模型原生听取音频，而不仅是读取转录文本。"],
    ["Agent will always ask for your permission before running terminal commands locally and will always request for a review when making changes.", "智能体在本地运行终端命令前始终会征求您的许可，并在进行更改时始终请求审查。"],
    ["Give your agent a real browser: navigate, click, type, screenshot, and extract data from any site, locally or on Browserbase cloud browsers.", "为智能体提供真实浏览器，在本地或 Browserbase 云浏览器中导航、点击、输入、截图并提取网站数据。"],
    ["Hooks run local commands automatically during agent lifecycle events with access to conversation context. Review commands before installing.", "Hook 会在智能体生命周期事件发生时自动运行本地命令，并可访问对话上下文。请在安装前检查命令。"],
    ["Note: A change to this setting will only apply to new messages sent to the agent. In-progress responses will use the previous setting value.", "注意：对此设置的更改仅适用于发送给智能体的新消息。正在进行的回复仍使用之前的设置值。"],
    ["RDKit cheminformatics, reaction and property tools, plus ChEMBL and PubChem, to work with molecules, their properties, and bioactivity data.", "使用 RDKit 化学信息学、反应和性质分析工具，以及 ChEMBL 和 PubChem，研究分子、分子性质和生物活性数据。"],
    ["Remove individual uploaded files or connected resources in Project Settings, or delete a project or conversation to remove its stored files.", "你可以在项目设置中移除单独上传的文件或关联的资源，也可直接删除项目或会话以清理其存储的文件。"],
    ["Rules and customization token budgets exceeded. Large rules are demoted to path pointers and large customizations are excluded from context.", "已超出规则和自定义项 token 预算。大型规则将降级为路径指针，大型自定义项将被从上下文中排除。"],
    ["Search the web and read any page as clean markdown with Keenable, a search engine built for AI agents. Keyless: no signup or API key needed.", "使用专为智能体打造的搜索引擎 Keenable 检索网页，并将任意页面读取为整洁的 Markdown。无需注册或 API 密钥。"],
    ["Build and deploy web apps and AI agents on Vercel with skills for Next.js, AI SDK, and cloud services, plus the official Vercel MCP server.", "使用 Next.js、AI SDK 和云服务技能以及官方 Vercel MCP 服务器，在 Vercel 上构建和部署网页应用与人工智能智能体。"],
    ["Changes the base URL for marketplace search results. You must restart Antigravity IDE to use the new marketplace after changing this value.", "更改插件市场搜索结果的基准 URL。更改此值后，您必须重启 Antigravity IDE 才能使用新的插件市场。"],
    ["Specifies Agent's behavior when asking for review on artifacts, which are documents it creates to enable a richer conversation experience.", "指定智能体在请求审查产物时的行为。产物是智能体创建的文档，用于提供更丰富的对话体验。"],
    ["The product development system for teams and agents. Manage issues, projects, and documents across your Linear workspace from Antigravity.", "面向团队和智能体的产品开发系统。在 Antigravity 中管理 Linear 工作区的问题、项目和文档。"],
    ["Files, folders, and repositories you connect are accessible to your agent in this project, including during background or scheduled runs.", "你关联的文件、文件夹与代码库在当前项目中均可供智能体访问，包括后台任务或定时运行期间。"],
    ["Single-use for one device; using either the code or QR link expires both. Requests without a valid code or link are automatically denied.", "仅供一台设备使用一次。使用配对码或二维码链接后，两者都会失效。没有有效配对码或链接的请求会被自动拒绝。"],
    ["Artifacts like Google Docs, PDFs, Office documents (Word, Excel, PowerPoint), etc. Everything else the agent creates is under Artifacts.", "产物包括 Google 文档、PDF 和 Office 文档（Word、Excel、PowerPoint）等。智能体创建的其他内容也位于产物中。"],
    ["Build, deploy and manage apps on Cloudflare Workers, storage and AI, with platform skills and the Cloudflare API through one MCP server.", "通过一个 MCP 服务器使用 Cloudflare 平台技能和 API，在 Workers、存储和人工智能服务上构建、部署和管理应用。"],
    ["Connect your agent to invideo's AI-native video editor. It trims, grades and mixes on a real timeline while you watch every change land.", "将智能体连接到 invideo 的人工智能视频编辑器，在真实时间线上剪辑、调色和混音，并实时查看每项更改。"],
    ["Control which apps the agent can use without asking. Terminals, code editors, password managers, and System Settings are always blocked.", "控制智能体在无需询问的情况下可使用的应用。终端、代码编辑器、密码管理器和“系统设置”始终处于阻止状态。"],
    ["Note: A change to this setting will only apply to new messages sent to Agent. In-progress responses will use the previous setting value.", "注意：对此设置的更改将仅适用于发送给智能体的新消息。正在进行的回复将使用之前的设置值。"],
    ["Put large folders or batches of files in Google Drive, then sign in to your Google Drive account to reference them directly with @drive.", "将大型文件夹或批量文件放入 Google Drive，然后登录您的 Google Drive 账号，即可通过 @drive 直接引用它们。"],
    ["Search and read your Wispr Flow meeting notes, transcripts, scratchpad notes, and calendar events. Read-only access to your own account.", "搜索和阅读 Wispr Flow 会议笔记、转录、草稿笔记和日历活动；仅对您自己的账号提供只读访问。"],
    ["Changes the base URL for marketplace search results. You must restart Antigravity to use the new marketplace after changing this value.", "更改插件市场搜索结果的基准 URL。更改此值后，您必须重启 Antigravity 才能使用新的插件市场。"],
    ["Messages now send immediately. Configure in settings. Instead of queueing, try asking the agent to do something after the current task.", "消息现在会立即发送。可在设置中进行配置。与其排队等待，不妨试试让智能体在当前任务完成后再执行后续操作。"],
    ["Build Wix apps and headless sites, and manage Wix stores, bookings, CMS and more, with Wix CLI skills and the official Wix MCP server.", "使用 Wix CLI 技能和官方 Wix MCP 服务器构建 Wix 应用与无头网站，管理商店、预约和内容管理系统等。"],
    ["Configure allowed and denied URLs for the browser subagent. It runs in the built-in browser, so no separate browser install is needed.", "为浏览器子智能体配置允许和拒绝的 URL。它在内置浏览器中运行，因此无需单独安装浏览器。"],
    ["Your network blocked voice dictation. Ask your admin to allow HTTP/2 to the voice dictation service and exempt it from TLS inspection.", "您的网络阻止了语音输入。请让管理员允许通过 HTTP/2 连接到语音输入服务，并将该服务排除在 TLS 检查之外。"],
    ["Query Arize AX projects, traces, datasets, and experiments from Antigravity, with skills for tracing, evals, and prompt optimization.", "在 Antigravity 中查询 Arize AX 的项目、追踪记录、数据集和实验，并使用追踪、评估和提示词优化技能。"],
    ["Your environment gets a fake placeholder value under this name. The proxy swaps in the real secret only on requests to allowed hosts.", "您的环境会在此名称下获得一个模拟占位值。代理仅在向允许的主机发送请求时将其替换为真实密钥。"],
    ["Create and send proposals, quotes, and contracts for e-signature. Track signing progress and identify documents that need follow-up.", "创建并发送提案、报价和合同以供电子签署，跟踪签署进度并找出需要跟进的文档。"],
    ["Enable leaving comments for the agent in editors and Git diff views (via the gutter '+' button, editor context menu, or keybinding).", "允许在编辑器和 Git 差异视图中为智能体留下评论（通过行号栏“+”按钮、编辑器右键菜单或快捷键）。"],
    ["Set up Qodo, explore code and repository history, review local changes, and resolve pull-request findings directly from Antigravity.", "直接在 Antigravity 中配置 Qodo、探索代码与仓库历史、审查本地更改并解决拉取请求中发现的问题。"],
    ["AlphaFold, 3D visualization tools, and protein databases to explore protein structures, sequences, pathways, and drug interactions.", "使用 AlphaFold、三维可视化工具和蛋白质数据库探索蛋白质结构、序列、通路以及药物相互作用。"],
    ["Changes the base URL on each extension page. You must restart Antigravity IDE to use the new marketplace after changing this value.", "更改每个插件页面的基准 URL。更改此值后，您必须重启 Antigravity IDE 才能使用新的插件市场。"],
    ["Chrome on the machine you are controlling is not accepting remote debugging. Complete these steps on that machine, not in this tab:", "您正在控制的计算机上的 Chrome 未接受远程调试连接。请在该计算机（而非此标签页）上完成以下步骤："],
    ["Connect Antigravity to your ClickUp workspace — manage tasks, track time, and collaborate with your team without switching context.", "将 Antigravity 连接到你的 ClickUp 工作区，无需切换界面即可管理任务、记录工时并协作。"],
    ["Create, run and debug Leapwork Play tests and runlists, build agents, and hand work to Play's AI workflows, right from Antigravity.", "直接在 Antigravity 中创建、运行和调试 Leapwork Play 测试与运行列表、构建智能体，并将任务交给 Play 的 AI 工作流。"],
    ["Manage your Bigin CRM from Antigravity: review pipelines, find contacts and deals, log calls, plan follow-ups, and email customers.", "在 Antigravity 中管理 Bigin 客户关系系统：查看销售流程，查找联系人和交易，记录通话，安排跟进并给客户发送邮件。"],
    ["Triage SonarQube SCA dependency risks by CVE reachability, prepare safe UI writeups, and optionally bundle confirmed package fixes.", "按 CVE 可达性对 SonarQube SCA 依赖风险进行分级，准备安全的界面说明，并可选择打包已确认的依赖包修复。"],
    ["Put large folders or batches of files in Google Drive, then set up the Google Drive plugin to reference them directly with @drive.", "将大型文件夹或批量文件放入 Google Drive，然后配置 Google Drive 插件，即可通过 @drive 直接引用它们。"],
    ["Voice dictation isn't available for this account. If your organization manages your account, ask your admin to check your license.", "此账号无法使用语音输入。如果您的账号由组织管理，请让管理员检查您的许可。"],
    ["Manage Any.do personal tasks, workspace boards and sections, subtasks, reminders, and connected calendar events from your agent.", "从智能体管理 Any.do 的个人任务、工作区看板与分区、子任务、提醒及已连接的日历活动。"],
    ["Changes the base URL on each extension page. You must restart Antigravity to use the new marketplace after changing this value.", "更改每个插件页面的基准 URL。更改此值后，您必须重启 Antigravity 才能使用新的插件市场。"],
    ["Enable fine-grained GitHub permissions and define the org, repository, and resource-level access the agent is allowed to use.", "启用精细的 GitHub 权限，并定义允许智能体使用的组织、代码库和资源级访问权限。"],
    ["A bash script run in your cloud environment after cloning repositories (or configure interactively in chat with /env-setup).", "克隆代码库后在您的云端环境中运行的 bash 脚本（或在对话中使用 /env-setup 进行交互式配置）。"],
    ["A chunk is a section of the page. Long pages are chunked so that only the sections that are relevant to your query are read.", "分块是指页面的一部分。系统会对较长的页面进行分块，以便仅读取与您的查询相关的部分。"],
    ["Salaries, jobs & career advice. Levels.fyi is your career companion to ensure you get paid fairly and find jobs you'll love.", "查看薪酬、职位和职业建议，了解自己的薪资是否合理，并寻找感兴趣的工作。"],
    ["When enabled, Agent is given awareness of lint errors created by its edits and may fix them without explicit user prompting.", "启用后，智能体将获悉其编辑产生的 Lint 错误，并可在用户未明确要求的情况下修复这些错误。"],
    ["Explicit URL for the Antigravity backend language server (e.g. http://127.0.0.1:4242). Overrides automatic port allocation.", "Antigravity 后端语言服务器的显式地址（例如 http://127.0.0.1:4242），用于覆盖自动端口分配。"],
    ["Honors standard VS Code shortcuts without collisions (e.g. ⌘L Focus Input, ⌘⇧L New Conversation, ⌘⇧A Picker, ⌘⇧, Settings).", "遵循标准 VS Code 快捷键且无冲突（例如 ⌘L 聚焦输入框、⌘⇧L 新建对话、⌘⇧A 选择器、⌘⇧, 设置）。"],
    ["Sign in to an app once and your agent can use it on any device. Open an app to see the account it uses or to disconnect it.", "登录一次应用后，智能体即可在任何设备上使用它。打开应用可以查看所用账号或断开连接。"],
    ["Hosted remote agents are temporarily unavailable because your organization policy could not be verified. Please try again.", "由于无法验证您的组织政策，托管远程智能体暂时不可用。请重试。"],
    ["Services this plugin connects to on your behalf. Credentials stay on this machine and are only sent to the domains listed.", "此插件代表你连接的服务。凭据保留在本机，只会发送到所列域名。"],
    ["Voice dictation is temporarily busy or another session is active. Close other dictation sessions or try again in a moment.", "语音听写暂时繁忙，或已有其他会话正在进行。请关闭其他听写会话，或稍后重试。"],
    ["Turn Figma designs into production code, map components with Code Connect, and create or edit Figma files in Antigravity.", "将 Figma 设计转换为生产代码，使用 Code Connect 映射组件，并在 Antigravity 中创建或编辑 Figma 文件。"],
    ["What should the agent do on each run? For example: summarize new bugs assigned to me and anything that changed overnight.", "智能体每次运行时应该做什么？例如：汇总分配给我的新 bug 以及昨晚发生的所有更改。"],
    ["Always auto-execute commands unless they are in your deny list. This also allows Agent to auto-execute Browser controls.", "始终自动执行命令，拒绝列表中的命令除外。此设置也允许智能体自动执行浏览器操作。"],
    ["Choose a predefined security preset for the agent. This controls terminal auto-execution policy, and file access policy.", "为智能体选择预设安全策略。它会控制终端自动执行策略和文件访问策略。"],
    ["Default uses server-managed routing and Orchestrator quota. Custom pins specific models for orchestration and execution.", "“默认”使用服务器托管路由和编排器配额。“自定义”可为编排和执行指定特定模型。"],
    ["This shortcut is reserved by browser tabs and may not trigger in Web mode. It works in the Desktop Hub or installed PWA.", "此快捷键由浏览器标签页保留，在 Web 模式下可能无法触发。它在桌面端 Hub 或已安装的 PWA 中可正常使用。"],
    ["AlphaGenome and major genetics databases to analyze DNA variants, gene regulation, and links between genes and disease.", "使用 AlphaGenome 和主流遗传数据库分析 DNA 变异、基因调控以及基因与疾病的关联。"],
    ["Enable inline diff decorations and CodeLenses. When disabled, falls back to opening changes in a side-by-side diff tab.", "启用行内差异装饰与 CodeLens。禁用后，将回退为在并排差异标签页中打开更改。"],
    ["Request Review - Agent always asks for confirmation before executing terminal commands (except those in the Allow List)", "请求审查——智能体在执行终端命令前始终请求确认（允许列表中的命令除外）"],
    ["Stage and amend all changes into the current commit. This commit is already pushed; amending will require a force push.", "暂存所有更改并将其修正到当前提交中。此提交已推送；修正后需要强制推送。"],
    ["Pay-as-you-go usage is not enabled for your organization. Turn on pay-as-you-go billing or ask your admin to continue.", "您的组织未启用随用随付用量。请开启随用随付结算或联系管理员以继续。"],
    ["Used as this server's ID in mcp_config.json, in lowercase with hyphens (for example, \"My Server\" becomes \"my-server\").", "在 mcp_config.json 中用作此服务器的 ID，采用带连字符的小写格式（例如，“My Server”会变为“my-server”）。"],
    ["Always Proceed - Agent never asks for confirmation before executing terminal commands (except those in the Deny List)", "始终继续——智能体在执行终端命令前从不请求确认（拒绝列表中的命令除外）"],
    ["Custom path for the browser user profile directory. Leave empty for default (~/.gemini/antigravity-browser-profile).", "浏览器用户资料目录的自定义路径。留空则使用默认路径（~/.gemini/antigravity-browser-profile）。"],
    ["Enter a URL above to open a tab here, attach an open tab from this window, or place it side-by-side with Split View.", "在上方输入 URL 即可在此打开标签页、关联此窗口中已打开的标签页，或使用分屏视图并排显示。"],
    ["Enter only the domain name without https://, a port, a path, or query parameters (for example, company.example.com).", "请仅输入域名，不要包含 https://、端口、路径或查询参数（例如 company.example.com）。"],
    ["Microphone access is blocked by your operating system. Grant microphone permission in System Settings and try again.", "操作系统已阻止访问麦克风。请在“系统设置”中授予麦克风权限，然后重试。"],
    ["No models are available for your current project or account. Please check your project settings and IAM permissions.", "您当前的项目或账号暂无可用模型。请检查项目设置和 IAM 权限。"],
    ["This page is taking longer than expected to load, or it may be blocking embedded views (via X-Frame-Options or CSP).", "此网页的加载时间超出预期，或者可能阻止嵌入式视图（通过 X-Frame-Options 或 CSP）。"],
    ["Your organization has run out of Antigravity funds. Prompt generation is paused until your administrator adds funds.", "你的组织已用完 Antigravity 资金。在管理员充值前，将暂停生成回复。"],
    ["Agent will always be able to run terminal commands locally and will never request for a review when making changes.", "智能体始终可以在本地运行终端命令，且在进行更改时绝不会请求审查。"],
    ["You currently don't have any MCP Servers installed. Add an MCP server above or add a custom one via the MCP Config.", "您当前还没有安装任何 MCP 服务器。请在上方添加 MCP 服务器，或通过 MCP 配置文件添加自定义服务器。"],
    ["An agent is using the built-in browser. Clearing its data signs the agent out of sites and may interrupt its task.", "有智能体正在使用内置浏览器。清除浏览器数据会使该智能体退出各网站的登录状态，并可能中断其任务。"],
    ["Connect to your managed Looker MCP server to explore data, run saved Looks, build dashboards, and validate LookML.", "连接到托管的 Looker MCP 服务器，以探索数据、运行已保存的 Look、构建仪表盘并验证 LookML。"],
    ["Describe what should run and when — the agent will ask any follow-up questions and configure the schedule for you.", "描述要运行的内容和时间，智能体会提出后续问题并为您配置时间表。"],
    ["Grant the selected actions on the listed pull request numbers — a comma-separated list like 1, 2, 3, or * for all.", "为列出的 Pull Request 编号授予所选操作权限：使用以逗号分隔的列表（例如 1, 2, 3），或使用 * 表示全部。"],
    ["Pick a page element. Arrow keys move the pointer, Enter adds the element under it to the chat, and Escape cancels.", "选择页面元素。使用箭头键移动指针，按 Enter 键将指针下的元素添加到对话，按 Esc 键取消。"],
    ["Recommended: 64,000–256,000 tokens. Actual compaction threshold may differ since max output tokens are subtracted.", "建议范围：64,000–256,000 个 Token。由于会减去最大输出 Token 数，实际压缩阈值可能有所不同。"],
    ["Show how full the context window is next to the send button. Click it for a breakdown and to see your model quota.", "在发送按钮旁显示上下文窗口的占用情况。点击即可查看明细和模型配额。"],
    ["The AI notepad for meetings. Connect to your meeting history and use your conversation context to get things done.", "用于会议记录的人工智能笔记工具。连接会议历史，利用对话上下文跟进工作。"],
    ["Upload large folders or batches of files to Google Drive, then reference them directly in your prompt with @drive.", "将大型文件夹或批量文件上传到 Google Drive，然后在提示词中通过 @drive 直接引用它们。"],
    ["The app will be accessible from the menu bar and will keep running in the background when all windows are closed.", "应用可从菜单栏访问，并会在所有窗口关闭后继续在后台运行。"],
    ["A nickname for identifying this application in the companion website. Changing this will restart the connection.", "用于在配套网站中标识此应用的昵称。更改此项将重新建立连接。"],
    ["Amend staged changes into the current commit. This commit is already pushed; amending will require a force push.", "将已暂存的更改修正到当前提交中。此提交已推送；修正后需要强制推送。"],
    ["By default, agents work in folders you choose and ask before sensitive changes. Adjust this anytime in Settings.", "默认情况下，智能体会在您选择的文件夹中工作，并在进行敏感更改前询问您。您随时可以在“设置”中进行调整。"],
    ["Go to the machine you are controlling and quit Antigravity. It installs pending updates the next time it starts.", "前往您正在控制的机器并退出 Antigravity。该应用会在下次启动时安装待处理的更新。"],
    ["When enabled, 'Explain and Fix' actions will continue in the current conversation instead of starting a new one.", "启用后，“解释并修复”操作将在当前对话中继续，而不是开始新对话。"],
    ["Prototype, build & run modern apps that users love with Firebase's backend, AI, and operational infrastructure.", "借助 Firebase 的后端、人工智能和运维基础设施，设计、构建和运行现代应用。"],
    ["Reliable automation, in-depth debugging, and performance analysis in Chrome using Chrome DevTools and Puppeteer", "使用 Chrome DevTools 和 Puppeteer 在 Chrome 中进行可靠的自动化、深度调试和性能分析"],
    ["The browser subagent has been disabled by your administrator. Contact your administrator to enable browser use.", "浏览器子智能体已被您的管理员禁用。请联系管理员以启用浏览器使用。"],
    ["Timeout in milliseconds to wait for the Antigravity backend language server to start up and pass health checks.", "等待 Antigravity 后端语言服务器启动并通过健康检查的超时时间（毫秒）。"],
    ["We recommend attaching logs. Attaching logs will help the Antigravity team act on and prioritize your feedback.", "建议您附加日志。附加日志有助于 Antigravity 团队跟进并优先处理您的反馈。"],
    ["Web browsers can't be controlled by Computer Use. Browser Use is disabled by your organization's administrator.", "计算机使用无法控制网页浏览器。您的组织管理员已停用浏览器使用。"],
    ["When enabled, the Changes Overview toolbar will automatically expand when Agent finishes generating a response.", "启用后，Changes Overview 工具栏将在智能体完成回复生成时自动展开。"],
    ["Workflows are changing on October 19th—stay tuned for updates. You can use the agent to migrate your workflows.", "工作流将于 10 月 19 日发生变化，敬请关注后续更新。您可以使用智能体迁移工作流。"],
    ["A shell setup script run before every command the agent executes in this project. Overrides the global script.", "智能体在此项目中执行每条命令前运行的 shell 设置脚本。此脚本会覆盖全局脚本。"],
    ["Cookies, site storage and cache. Signs you out of all sites in the built-in browser and reloads its open tabs.", "Cookie、网站存储和缓存。这会使您退出内置浏览器中所有网站的登录状态，并重新加载其中打开的标签页。"],
    ["Projects serve as your workspace where your agents work. Each project has its own file scope and permissions. ", "项目是智能体工作的工作区。每个项目都有自己的文件范围和权限。"],
    ["Terminal command automatically proceeds if the command runs inside the sandbox. Otherwise, it requests review.", "如果终端命令在沙盒内运行，则会自动继续执行；否则会请求审查。"],
    ["Find plugins - bundles of skills, agents, MCP servers, UI extensions and more, and install them in one click.", "查找插件（包含 Skill、智能体、MCP 服务器、UI 扩展程序等的组合包），并一键安装。"],
    ["Install or enable the Google Drive plugin in Customizations to search files with @drive: or paste Drive links", "在“自定义配置”中安装或启用 Google 云端硬盘插件，即可使用 @drive: 搜索文件或直接粘贴云端硬盘链接"],
    ["Web browsers can't be controlled by Computer Use. Set up Browser Use in Browser Settings to handle web pages.", "计算机使用无法控制网页浏览器。请在“浏览器设置”中设置浏览器使用，以处理网页。"],
    ["Your sign-in page was opened in a new browser tab. If your browser blocked the popup, open it directly below.", "系统已在新浏览器标签页中打开您的登录页面。如果浏览器拦截了弹窗，请在下方直接打开。"],
    ["Autonomous mode active: the agent works independently and does not ask questions or request new permissions.", "自主模式已开启：智能体将独立工作，不会提问或请求新权限。"],
    ["Web browsers can't be controlled by Computer Use. Browser Use isn't available to handle web pages right now.", "计算机使用无法控制网页浏览器。浏览器使用目前无法处理网页。"],
    ["Agents run in a secure sandbox that restricts access to external resources outside of your trusted folders.", "智能体会在安全沙盒中运行，限制其访问受信任文件夹之外的外部资源。"],
    ["Configure allowed and denied URLs for the browser subagent (invoked with /browser). Requires Google Chrome.", "为浏览器子智能体配置允许和拒绝的 URL（使用 /browser 调用）。需要使用 Google Chrome。"],
    ["Give the agent awareness of lint errors created by its edits so it can fix them without explicit prompting.", "让智能体感知编辑引入的 Lint 错误，以便无需额外提示即可修复。"],
    ["Grant the selected actions on the listed issue numbers — a comma-separated list like 1, 2, 3, or * for all.", "为列出的 Issue 编号授予所选操作权限：使用以逗号分隔的列表（例如 1, 2, 3），或使用 * 表示全部。"],
    ["The agent always asks for confirmation before executing terminal commands (except those in the Allow list).", "智能体在执行终端命令前始终请求确认（允许列表中的命令除外）。"],
    ["Automatically pin conversations when you send a message. Unpin as needed to keep your Pinned list focused.", "发送消息时自动固定对话。可按需取消固定，让“已固定”列表保持精简。"],
    ["Billing for voice dictation needs attention. Ask your admin to check your organization's billing settings.", "语音输入的结算设置存在问题，请让管理员检查您所在组织的结算设置。"],
    ["Pick up this remote conversation on your phone or in any browser. Scan the QR code or open the link below.", "在手机或任意浏览器中继续此远程对话。扫描下方二维码或打开链接。"],
    ["Prototype, build & run modern apps users love with Firebase's backend, AI, and operational infrastructure.", "利用 Firebase 的后端、AI 和运营基础设施，原型设计、构建和运行深受用户喜爱的现代应用。"],
    ["Terminal commands always require review and the agent cannot access files outside of its given workspaces.", "终端命令始终需要审核，且智能体无法访问其给定工作区之外的文件。"],
    ["Websites allowed, asked, or blocked for the agent. Clicking \"Always allow\" on a prompt adds the site here.", "设置允许、询问或禁止智能体访问的网站。在提示中点击“始终允许”即可将该网站添加到此处。"],
    ["Attackers might be able to see the images you're looking at on this site and trick you by modifying them.", "攻击者可能能够看到您正在此网站上浏览的图片，并通过编辑这些图片让您受骗。"],
    ["Hooks run local commands automatically during agent lifecycle events with access to conversation context.", "Hook 会在智能体生命周期事件发生时自动运行本地命令，并可访问对话上下文。"],
    ["Marketplace installs aren't available remotely. Open this chat on the paired computer to add this plugin.", "远程控制时无法从插件市场安装插件。请在已配对的计算机上打开此对话，以添加此插件。"],
    ["Simulate a different host (Electron, desktop or mobile Web, Extension, remote control, or installed PWA).", "模拟不同的宿主环境（Electron、桌面或移动端网页、浏览器扩展、远程控制或已安装的 PWA）。"],
    ["When enabled, the values below replace the auto-detected OS, host, and user type used for feature gating.", "启用后，下方设置将覆盖系统自动检测到的操作系统、宿主环境与用户群体类型，用于功能灰度与限制模拟。"],
    ["Your information (for example, passwords or credit card numbers) is private when it is sent to this site.", "您发送给这个网站的信息（例如密码或信用卡号）不会外泄。"],
    ["An automation with this name already exists on this computer. Run it remotely, or go back and rename it.", "此计算机上已存在使用此名称的自动化任务。请远程运行，或返回并重命名。"],
    ["Select the workspace type that will be used for new conversations started with the New Workspace option.", "选择通过“新建工作区”选项启动新会话时所使用的工作区类型。"],
    ["The browser was restarted. Pages that were open, text typed into them and sign-ins from before are gone.", "浏览器已重启。之前打开的网页、在其中输入的文本以及登录状态均已清除。"],
    ["AI Credits are used when you've exceeded your model quota. Keep track of your current AI Credits in the", "当超出模型配额时将使用 AI 点数。你可以在此处跟踪当前的 AI 点数余额："],
    ["Never exposed inside your environment. The proxy injects this secret only on requests to allowed hosts.", "绝不会在您的环境中暴露。代理仅在向允许的主机发送请求时注入此密钥。"],
    ["The agent works with autonomy-enhancing features and does not ask questions or request new permissions.", "智能体使用自主增强功能运行，不会提问或请求新权限。"],
    ["This Google Cloud project is not supported. Input a different project, or sign in with another account.", "不支持此 Google Cloud 项目。请输入其他项目，或使用其他账号登录。"],
    ["Changing proxy or CA certificate settings requires reloading the window for Antigravity to apply them.", "更改代理或 CA 证书设置后需要重新加载窗口，Antigravity 才会应用这些更改。"],
    ["Developer-only tools. These settings are stored locally in this browser and do not affect other users.", "仅限开发者工具。这些设置保存在当前浏览器本地，不会影响其他用户。"],
    ["Disk is full. Search will no longer match in conversation bodies until you clear up space and restart.", "磁盘已满。在您清理出空间并重启前，搜索将不再匹配对话内容。"],
    ["File changes before the fork point can't be reverted because they belong to the original conversation.", "无法还原 Fork 点之前的文件更改，因为它们属于原对话。"],
    ["Install or enable the Google Drive plugin in Plugins to search files with @drive: or paste Drive links", "在“插件”中安装或启用 Google Drive 插件，以便使用 @drive: 搜索文件或粘贴 Drive 链接"],
    ["Thanks for helping make Gemini better! This is a critical part of evaluating and improving our models.", "感谢您帮助改进 Gemini！这对于评估和改进我们的模型至关重要。"],
    ["You need more AI Credits to send messages. To continue using this model now, purchase more AI Credits.", "您需要更多 AI 点数才能发送消息。如要立即继续使用此模型，请购买更多 AI 点数。"],
    ["to be installed. The browser subagent can be invoked by typing /browser in the conversation input box.", "安装 Google Chrome。您可以在对话输入框中输入 /browser 来调用浏览器子智能体。"],
    ["Connect a tool that isn't in the store, like your company's own software or a server you're building.", "连接商店中没有的工具，例如您公司的自有软件或您正在构建的服务器。"],
    ["Download this site as an app to get notified when the agent needs your attention or completes a task.", "将此网站作为应用下载，以便在智能体需要您注意或完成任务时接收通知。"],
    ["Enter [user@]host[:port], or pick a host from your SSH config. Then create the project in its window.", "输入 [user@]host[:port]，或从 SSH 配置中选择主机，然后在该主机的窗口中创建项目。"],
    ["No plan found for this account. Antigravity may not be set up or available for your organization yet.", "未找到此账号的任何方案。Antigravity 可能尚未面向您的组织完成设置或开放使用。"],
    ["Speech recognition service is failing, and the current model doesn't support direct audio file input.", "语音识别服务出现故障，且当前模型不支持直接输入音频文件。"],
    ["Trusting a folder also allows customizations in its parent folders, up to the root of its repository.", "信任文件夹还会允许其父文件夹中的自定义项，直至代码库根目录。"],
    ["VCS used when creating a new workspace, including workspaces generated based off your initial prompt.", "创建新工作区（包括根据初始提示词生成的工作区）时使用的 VCS。"],
    ["When enabled, Agent will show browser notifications when user action is needed or execution finishes.", "启用后，当需要用户操作或执行完成时，智能体将显示浏览器通知。"],
    ["When enabled, Agent will use IDE's shell integration to detect and report terminal command execution.", "启用后，智能体将使用 IDE 的 Shell 集成来检测并报告终端命令的执行。"],
    ["When toggled on, Antigravity IDE collects usage data to help Google enhance performance and features.", "开启后，Antigravity IDE 将收集使用数据，以帮助 Google 提升性能和功能。"],
    ["Continue your work from another device with Remote Control. Scan the QR code or open the link below.", "通过远程控制从其他设备继续您的工作。请扫描二维码或打开下方链接。"],
    ["Each run continues this automation’s latest unarchived conversation, or starts one if there is none.", "每次运行都会继续此自动化任务的最新未归档对话；如果尚无此类对话，则会发起新对话。"],
    ["Keep the app accessible from the menu bar and running in the background when all windows are closed.", "关闭所有窗口后，让应用保持在后台运行并可通过菜单栏访问。"],
    ["One list for all websites the agent can visit or read. Accessible from both Permissions and Browser.", "智能体可访问或读取的所有网站共用一个列表，您可以从“权限”和“浏览器”中访问该列表。"],
    ["Run the app against a Linux environment. Connecting relaunches the app into the selected WSL distro.", "在 Linux 环境中运行此应用。连接后，应用将在所选的 WSL 发行版中重新启动。"],
    ["The app is currently connected to a WSL distro. Reopening locally relaunches it directly on Windows.", "应用当前已连接到 WSL 发行版。在本地重新打开后，应用将直接在 Windows 上重新启动。"],
    ["Modify scoped permissions, folders, and agent settings like Sandbox and Terminal Command Execution.", "修改作用域权限、文件夹，以及沙盒和终端命令执行等智能体设置。"],
    ["Nothing needs your attention right now. New deliverables, docs, and agent updates will appear here.", "当前没有需要您处理的事项。新的交付成果、文档和智能体动态将显示在此处。"],
    ["Added plugins are available in new conversations and sync across your desktop and remote sessions.", "已添加的插件将在新对话中可用，并在桌面端和远程会话间同步。"],
    ["Added plugins are available on your next message and sync across your desktop and remote sessions.", "已添加的插件将在下一条消息中可用，并在桌面端和远程会话间同步。"],
    ["Available directly inside your environment. Code running in the environment can read these values.", "可直接在您的环境中使用。在环境中运行的代码可以读取这些值。"],
    ["For example: every morning, summarize new bugs assigned to me and anything that changed overnight.", "例如：每天早上汇总分配给我的新 bug 以及昨晚发生的所有更改。"],
    ["Requires manual review for all terminal commands and file accesses outside of the working folders.", "所有终端命令以及工作文件夹之外的文件访问均需要人工审查。"],
    ["Starts a new sandbox, copying artifacts and uncommitted edits when the current sandbox is running.", "启动新沙箱，在当前沙箱正在运行时复制产物和未提交的编辑。"],
    ["The selected workspace can't be found. Pick another workspace from the workspace selector to send.", "找不到所选工作区。请从工作区选择器中选择其他工作区后再发送。"],
    ["Bring rules, skills, MCP servers, and recent local chats from other coding apps into Antigravity.", "将其他编程应用中的规则、Skill、MCP 服务器和近期本地对话导入 Antigravity。"],
    ["When toggled on, Antigravity collects usage data to help Google enhance performance and features.", "开启后，Antigravity 会收集使用数据，帮助 Google 改进性能和功能。"],
    ["You can view or manage plugins, skills, and servers once this machine is connected and available.", "此机器连接并可用后，您即可查看或管理插件、Skill 和服务器。"],
    ["Automatically expand the Changes Overview toolbar when the agent finishes generating a response.", "智能体完成回复生成时，自动展开更改概览工具栏。"],
    ["Clear history, cookies and site data from the built-in browser, or manage cookies for each site.", "清除内置浏览器中的历史记录、Cookie 和网站数据，或管理每个网站的 Cookie。"],
    ["DevTools port is still closed. Please make sure Chrome is running with remote debugging enabled.", "DevTools 端口仍处于关闭状态。请确保 Chrome 正在运行且已启用远程调试。"],
    ["Message queued. Sends after background work finishes. Actions available: Send Now, Edit, Delete.", "消息已排队。将在后台任务完成后发送。可用操作：立即发送、编辑、删除。"],
    ["Payments, CRM, accounting, data, identity, customer support, marketing, and workflow automation.", "支付、客户关系管理、会计、数据、身份、客户支持、营销和工作流自动化。"],
    ["Permission was denied. Allow microphone access in your browser or system settings and try again.", "权限被拒绝。请在浏览器或系统设置中允许访问麦克风，然后重试。"],
    ["Select one of the three options. Agent settings and permissions can be further customized below.", "选择以下三个选项之一。智能体设置和权限可在下方进一步自定义。"],
    ["This conversation grew too large, so the history before this point may be missing or incomplete.", "此对话内容过长，因此该节点之前的历史记录可能缺失或不完整。"],
    ["This page is blocked in the built-in browser by your organization's Context-Aware Access policy.", "由于您组织的情境感知访问权限政策，内置浏览器已阻止访问此页面。"],
    ["All active Antigravity shortcuts and user keybinding overrides are managed directly by VS Code.", "所有生效的 Antigravity 快捷键和用户按键绑定覆盖设置均由 VS Code 直接管理。"],
    ["Code in the environment can read this value directly. Use Network Secrets for API keys instead.", "环境中的代码可直接读取此值。API 密钥请改用网络密钥。"],
    ["Describe what you want. Your agent plans and builds it, and brings in other agents when needed.", "描述您的需求。您的智能体会进行规划和构建，并在需要时引入其他智能体。"],
    ["Inline diffs work best with Auto Save off. Turn off Auto Save, or switch to side-by-side diffs.", "行内差异在关闭自动保存时体验最佳。你可以关闭自动保存，或切换为并排差异视图。"],
    ["Install this plugin to see the commands it adds, along with its skills, agents and MCP servers.", "安装此插件即可查看其添加的命令，以及其中的 Skill、智能体和 MCP 服务器。"],
    ["Never exposed inside your environment. Injected by the proxy only on requests to allowed hosts.", "绝不会在您的环境中暴露。仅在向允许的主机发送请求时由代理注入。"],
    ["Choose sites to sign into using your Chrome sessions. Nothing is selected until you choose it.", "请选择要使用您的 Chrome 会话登录的网站。在您选择之前，系统不会选中任何内容。"],
    ["Constrain voice dictation to selected languages in priority order. Leave empty to auto-detect.", "按优先顺序将语音输入限制为所选语言。留空则自动检测。"],
    ["Enter a public domain name. IP addresses, localhost, and internal hostnames are not supported.", "请输入公开域名。不支持 IP 地址、localhost 和内部主机名。"],
    ["Grant read access to workflow runs and allow dispatching workflows on specific files and refs.", "授予对工作流运行的读取权限，并允许在特定文件和引用上分派工作流。"],
    ["Here's how uploaded files, attachments, and connected resources work in your cloud environment", "了解上传的文件、附件及连接的资源如何在云端环境中工作"],
    ["Message queued. Sends after agent finishes working. Actions available: Send Now, Edit, Delete.", "消息已排队。将在智能体完成工作后发送。可用操作：立即发送、编辑、删除。"],
    ["No models are enabled by your organization policy. Contact your administrator to allow models.", "您的组织政策未启用任何模型。请联系您的管理员以允许使用模型。"],
    ["These allowed domain rules are set by your organization's administrator and cannot be removed.", "这些允许的域名规则由您的组织管理员设置，无法移除。"],
    ["These settings can only be changed on the computer running the app, not from a remote session.", "这些设置只能在运行该应用的计算机上更改，无法从远程会话中更改。"],
    ["This automation is currently stopped. Events and stdout streams will appear here once started.", "此自动化任务当前已停止。启动后，事件和 stdout 流将显示在此处。"],
    ["This conversation is also open in another app. Sending messages from both may cause conflicts.", "此对话也已在其他应用中打开。同时从两个应用发送消息可能会导致冲突。"],
    ["Add your Google AI Studio key to use Gemini models at API pricing for chats on this computer.", "添加您的 Google AI Studio 密钥，即可在这台计算机上按 API 价格使用 Gemini 模型进行对话。"],
    ["All terminal commands require review. The agent can read or write to any file in the machine.", "所有终端命令都需要审查。智能体可以读取或写入机器上的任意文件。"],
    ["At least one host is required (comma-separated). Leaving this empty does not allow all hosts.", "必须提供至少一个主机（以逗号分隔）。留空并不表示允许所有主机。"],
    ["Continue \"Explain and Fix\" actions in the current conversation instead of starting a new one.", "在当前对话中继续执行“解释并修复”操作，而不是开启新对话。"],
    ["Enable the app in System Settings, or drag it in. Already enabled? Remove and re-add the app.", "在“系统设置”中启用该应用，或将其拖入列表中。已启用？请移除并重新添加该应用。"],
    ["Opens in the in-app preview pane. Some sites don't support iframe embedding and may not load.", "在应用内预览窗格中打开。部分网站不支持内嵌框架，可能无法加载。"],
    ["Run a prompt on a schedule, like a morning summary of yesterday's changes. Runs show up here.", "定时运行提示词，例如每天早晨汇总昨天的更改。运行记录会显示在此处。"],
    ["Configure allowed and denied URLs for the browser subagent (invoked with /browser). Requires", "配置浏览器子智能体（通过 /browser 调用）允许和拒绝访问的网址。需要"],
    ["Confirm the command is safe to run outside of the sandbox with full network and disk access.", "请确认该命令在沙盒外运行是安全的，且具备完整的网络与磁盘访问权限。"],
    ["Open and control tabs from your own Chrome with your sign-ins, security key, and Split View.", "打开并控制您自己的 Chrome 中的标签页，使用您的登录状态、安全密钥和分屏视图。"],
    ["The selected project can't be found. Pick another project from the project selector to send.", "找不到所选项目。请从项目选择器中选择其他项目后再发送。"],
    ["Workflows are saved prompts that Agent can follow. To trigger a workflow, type \"/\" in Agent.", "工作流是智能体可以遵循的已保存提示词。要触发工作流，请在智能体中输入“/”。"],
    ["Your agent's ability to execute commands is also controlled by enterprise security policies.", "你的智能体执行命令的权限同时受企业安全策略管控。"],
    ["Your agent’s ability to execute commands is also controlled by enterprise security policies.", "您的智能体执行命令的能力也受企业安全策略控制。"],
    ["Build on Google's developer platforms, including Android, Chrome, Gemini, and Google Cloud.", "基于 Google 开发平台构建应用，包括 Android、Chrome、Gemini 和 Google Cloud。"],
    ["Enter the configuration values this MCP server needs. Saving restarts the server with them.", "请输入此 MCP 服务器所需的配置值。保存后，系统会使用这些值重启服务器。"],
    ["Hide your name, email, and profile photo from the greeting, settings, and feedback screens.", "在欢迎、设置和反馈界面中隐藏您的姓名、邮箱和个人资料照片。"],
    ["Open a Desktop Hub window on your host machine to stream and control built-in browser tabs.", "请在您的主机上打开桌面中心窗口，以流式传输和控制内置浏览器标签页。"],
    ["Turn this on for some sick beats. The more Tab suggestions you accept in a row, the better.", "开启后可听到节奏音效；连续接受的 Tab 建议越多，效果越好。"],
    ["Your Gemini usage does not need a reset right now (all covered limits are already at 100%).", "您的 Gemini 用量目前无需重置（所有适用限额均已达到 100%）。"],
    ["Configure your interface layout, chat input, application behavior, and workspace defaults.", "配置界面布局、对话输入、应用行为和工作区默认设置。"],
    ["Microphone access for this SSH host was denied. Quit and reopen the app to be asked again.", "此 SSH 主机的麦克风访问权限已被拒绝。请退出并重新打开应用，以便系统再次向您询问。"],
    ["Optional branch or ref used when creating a new Cog workspace (defaults to main if unset).", "创建新 Cog 工作区时可选的分支或引用（未设置时默认为 main）。"],
    ["Port number for Chrome DevTools Protocol remote debugging. Leave empty for default (9222).", "Chrome DevTools Protocol 远程调试端口号。留空则使用默认值（9222）。"],
    ["Previous 10-digit code was replaced. Earlier unused QR links stay valid until they expire.", "先前的 10 位数配对码已替换。之前未使用的二维码链接在到期前仍然有效。"],
    ["This plugin is currently stopped. Events and stdout streams will appear here once started.", "此插件当前已停止。启动后，事件和 stdout 流将显示在此处。"],
    ["This plugin view runs inside a conversation. Start a new conversation, then open it again.", "此插件视图在对话中运行。请发起新对话，然后重新打开此视图。"],
    ["Try out early-stage features before they ship. These may change or be removed at any time.", "在正式发布前试用早期功能。这些功能可能随时更改或移除。"],
    ["When enabled, the agent will be able to access past conversations to inform its responses.", "启用后，智能体将能够访问历史对话以辅助其生成回复。"],
    ["Your quota for this model has been reached. Switch to another available model to continue.", "您使用此模型的配额已用完。请切换到其他可用模型以继续。"],
    ["Add the app in System Settings and enable it. Already enabled? Remove and re-add the app.", "在“系统设置”中添加并启用该应用。已启用？请移除并重新添加该应用。"],
    ["Controls whether the agent can run custom JavaScript to automate complex browser actions.", "控制智能体是否可以运行自定义 JavaScript 以自动执行复杂的浏览器操作。"],
    ["No microphone was found on this machine. Connect or enable an input device and try again.", "本机未找到麦克风。请连接或启用输入设备，然后重试。"],
    ["Use each model's recommended thinking level. Turn off to choose thinking levels manually.", "使用各模型推荐的思考级别。关闭此选项即可手动选择思考级别。"],
    ["You are logged in using environment credentials and cannot sign out from the application.", "您已使用环境凭据登录，无法在应用中退出账号。"],
    ["Connect to Google Workspace, including Docs, Sheets, Slides, Drive, Calendar, and Gmail.", "连接到 Google Workspace，包括 Docs、Sheets、Slides、Drive、Calendar 和 Gmail。"],
    ["No local Claude Code, OpenAI Codex, or Cursor configurations were found on this machine.", "本机未找到 Claude Code、OpenAI Codex 或 Cursor 的本地配置。"],
    ["You can prompt the model to try again or start a new conversation if the error persists.", "您可以向模型发送提示词重试；如果错误仍然存在，也可以发起新对话。"],
    ["Your browser blocked the sign-in page. Select Sign in on the bundle's page to try again.", "您的浏览器阻止了登录页面。请在组合包页面上选择“登录”重试。"],
    ["A label for this computer when you connect from another device. Changing it reconnects.", "您从其他设备连接时用于标识此计算机的标签。更改后会重新连接。"],
    ["Carries out the plan: searches, edits, builds, and tests. Pick a faster, cheaper model.", "执行计划：搜索、编辑、构建和测试。请选择更快速、更经济的模型。"],
    ["File attachments are not supported in this conversation. Remove attached files to send.", "此对话不支持文件附件。请移除附加的文件后再发送。"],
    ["How this server appears in your list of MCP servers. You can change the suggested name.", "此服务器在您的 MCP 服务器列表中的显示方式。您可以更改建议的名称。"],
    ["Replacing removes the currently installed plugin and installs the new one in its place.", "替换会移除当前安装的插件，并在原位置安装新插件。"],
    ["Scan the QR code or enter the one-time code on your other device to pair automatically.", "在另一台设备上扫描二维码或输入一次性配对码即可自动配对。"],
    ["Your organization is out of prepaid credits. Add credits or ask your admin to continue.", "您的组织预付点数已用完。请添加点数或联系管理员以继续。"],
    ["Agent can retrieve console logs from the browser and return it for further processing.", "智能体可以从浏览器检索控制台日志并将其返回以供进一步处理。"],
    ["Choose whether to be notified when the agent needs your attention or completes a task.", "选择是否在智能体需要您注意或完成任务时接收通知。"],
    ["Create, edit, review, resize, and brand-check Canva designs with the Canva MCP server.", "使用 Canva MCP 服务器创建、编辑、审阅和调整 Canva 设计，并检查品牌一致性。"],
    ["Enter a valid public domain name without wildcards (for example, company.example.com).", "请输入不含通配符的有效公开域名（例如 company.example.com）。"],
    ["Show how full the context window is next to the send button. Click it for a breakdown.", "在发送按钮旁显示上下文窗口的占用情况。点击即可查看明细。"],
    ["Sign in in your browser, then paste the authorization code shown on the callback page.", "请在浏览器中登录，然后粘贴回调页面上显示的授权码。"],
    ["The list of remote devices is not available right now. Devices may still be connected.", "暂时无法获取远程设备列表。设备可能仍处于连接状态。"],
    ["This error is likely temporary. You can prompt the model to try again after some time.", "此错误可能是暂时的。您可以过一段时间再向模型发送提示词重试。"],
    ["This plugin may be uninstalled, disabled, or unavailable in your current conversation.", "此插件可能已卸载、已停用或在当前对话中不可用。"],
    ["When enabled, Antigravity will play a sound when Agent finishes generating a response.", "启用后，Antigravity 会在智能体完成回复生成时播放提示音。"],
    ["When enabled, the agent will include default customizations, including default skills.", "启用后，智能体将包含默认自定义项（包括默认技能）。"],
    ["Allow or block sites from saving files to your computer through the built-in browser.", "允许或禁止网站通过内置浏览器将文件保存到您的电脑。"],
    ["Browser allowlist begins with localhost and can be updated through the settings page.", "浏览器允许列表最初包含 localhost，您可以通过设置页面进行更新。"],
    ["Comment on the plan before your agent starts, and get a walkthrough when it finishes.", "在智能体开始前对计划发表评论，并在完成后获取变更回顾。"],
    ["Create a project on a machine you reach over SSH. It opens in that host's own window.", "在通过 SSH 连接的计算机上创建项目。该项目会在该主机的独立窗口中打开。"],
    ["The agent asks for permission before executing commands matched by a deny list entry.", "智能体在执行匹配拒绝列表条目的命令前，会先请求权限。"],
    ["The browser subagent can be invoked by typing /browser in the conversation input box.", "你可以在对话输入框中输入 /browser 来调用浏览器子智能体。"],
    ["Waiting for tool permission approval — click Open in full conversation (↗) to approve", "正在等待工具权限批准：请点击“在完整对话中打开”（↗）以批准"],
    ["Allow stays disabled until the host verifies this app. You can wait, retry, or deny.", "在宿主应用验证此应用前，“允许”选项将保持停用状态。您可以等待、重试或拒绝。"],
    ["Could not determine MCP config file path. Please check your home directory settings.", "无法确定 MCP 配置文件路径。请检查您的主目录设置。"],
    ["Customization token budget exceeded. Large customizations are excluded from context.", "已超出自定义项 token 预算。大型自定义项将被从上下文中排除。"],
    ["Receive product updates, tips, and promotions from Google Antigravity IDE via email.", "通过电子邮件接收来自 Google Antigravity IDE 的产品更新、技巧和促销活动。"],
    ["Resume it to open a new terminal. Anything that was running in this one has stopped.", "恢复后即可打开新终端。此前在此终端中运行的所有内容均已停止。"],
    ["Voice dictation is unavailable right now. Check your permissions or try again later.", "语音听写目前不可用。请检查权限，或稍后重试。"],
    ["You can upgrade to a higher Google AI Ultra plan to receive the highest rate limits.", "你可以升级到更高级别的 Google AI Ultra 套餐以获得最高速率限制。"],
    ["Agent paused — interact directly with the browser tab, then click Resume when done.", "智能体已暂停：请直接与浏览器标签页交互，完成后点击“恢复”。"],
    ["Allow Gemini to notify you when the agent needs your attention or completes a task.", "允许 Gemini 在智能体需要您注意或完成任务时通知您。"],
    ["Check if there is a typo in the address, or open the page in your external browser.", "请检查网址中是否有拼写错误，或在外部浏览器中打开此页面。"],
    ["Could not access your microphone. Make sure no other app is using it and try again.", "无法访问麦克风。请确保没有其他应用正在使用麦克风，然后重试。"],
    ["Match when the issue component equals or is under the given Buganizer component ID.", "当问题组件等于指定 Buganizer 组件 ID 或位于其下时匹配。"],
    ["Predict the location of your next edit and navigates you there with a tab keypress.", "预测您下一次编辑的位置，并在按下 Tab 键时导航至该处。"],
    ["This skill came from the marketplace, so you can add it again whenever you need it.", "此 Skill 来自插件市场，因此您可以随时重新添加。"],
    ["Unpair this device? It will be disconnected and will need to pair again to connect.", "要取消与此设备的配对吗？设备将断开连接，需要重新配对才能再次连接。"],
    ["You cannot sign out from Remote Control. Please sign out on your local application.", "您无法通过远程控制退出账号。请在本地应用中退出账号。"],
    ["Predict the location of your next edit and navigate you there with a tab keypress.", "预测您下一次编辑的位置，并在按下 Tab 键时导航至该处。"],
    ["Predict the location of your next edit and navigates you there with a tab keypress", "预测下一处编辑位置，按 Tab 键可跳转到该位置"],
    ["Server URL must start with https:// (for example, https://server.example.com/mcp).", "服务器 URL 必须以 https:// 开头（例如 https://server.example.com/mcp）。"],
    ["Try attaching fewer files at once or splitting large folders into smaller uploads.", "请尝试一次附加更少的文件，或将大型文件夹拆分为多次上传。"],
    ["Are you sure you want to delete this side question? This action cannot be undone.", "确定要删除此侧边提问吗？此操作无法撤销。"],
    ["Connect to Google Workspace, including Docs, Sheets, Slides, Drive, and Calendar.", "连接 Google Workspace，包括文档、表格、演示文稿、云端硬盘和日历。"],
    ["Couldn’t verify this app with the host. Allow stays disabled — deny this request.", "无法通过宿主应用验证此应用。“允许”选项将保持停用状态，请拒绝此请求。"],
    ["Credentials expired. This automation will not run until credentials are refreshed", "凭据已过期。在刷新凭据前，此自动化任务将无法运行。"],
    ["Instead of queueing, try asking the agent to do something after the current task.", "与其排队等待，不妨试试让智能体在当前任务完成后再执行后续操作。"],
    ["Keep running conversations in a separate Working section instead of in the Inbox.", "将正在运行的对话保留在单独的“运行中”分区，而非“收件箱”中。"],
    ["Lost connection to the remote instance. Please wait a minute or refresh the page.", "与远程实例的连接已断开。请稍等片刻或刷新页面。"],
    ["This chat's environment is paused. Close this preview and click a tile to resume.", "此对话的环境已暂停。请关闭此预览，然后点击相应卡片以恢复环境。"],
    ["To modify notification settings, open your operating system's system preferences.", "如要修改通知设置，请打开操作系统的系统偏好设置。"],
    ["What functionality you expect your account tier to have available that is missing", "您的账号层级应提供但目前缺少的功能"],
    ["Antigravity for science highlights, and an overview of the main science plugins.", "介绍 Antigravity 的科研功能和主要科研插件。"],
    ["Are you sure you want to delete this conversation? This action cannot be undone.", "确定要删除此对话吗？此操作无法撤销。"],
    ["Cannot revert messages before or at the point where Best of N mode was triggered", "无法还原触发 Best of N 模式时或之前的消息"],
    ["Move idle Inbox conversations to Resolved automatically after the selected time.", "在所选时间后，自动将闲置的“收件箱”对话移至“已解决”。"],
    ["Open any web app or dev server in an isolated browser tab shared with the agent.", "在与智能体共享的隔离浏览器标签页中打开任意 Web 应用或开发服务器。"],
    ["Receive product updates, tips, and promotions from Google Antigravity via email.", "通过电子邮件接收 Google Antigravity 的产品更新、技巧和促销信息。"],
    ["Send the recorded audio clip alongside unedited dictated text for Gemini models.", "为 Gemini 模型同时发送录制的音频片段和未经编辑的听写文本。"],
    ["Added plugins are available in new conversations and sync with Antigravity app.", "已添加的插件将在新对话中可用，并与 Antigravity 应用同步。"],
    ["Added plugins are available on your next message and sync with Antigravity app.", "已添加的插件将在您的下一条消息中可用，并与 Antigravity 应用同步。"],
    ["Cannot continue as a new conversation during Battle Mode — end the battle first", "对战模式期间无法作为新对话继续，请先结束对战"],
    ["Choose between non-colliding VS Code defaults or standalone Antigravity chords.", "选择无冲突的 VS Code 默认快捷键或独立的 Antigravity 组合键。"],
    ["Compact the conversation now (summarize history to free up the context window).", "立即压缩对话（概括历史记录以释放上下文窗口空间）。"],
    ["Image and media attachments are not supported with /btw in remote conversations", "在远程对话中使用 /btw 时不支持图片和媒体附件"],
    ["No microphone was found. Connect or enable an audio input device and try again.", "未找到麦克风。请连接或启用音频输入设备，然后重试。"],
    ["Reflect on recent successes or corrections to capture reusable skills or rules.", "回顾近期的成功经验或修正，提炼可复用的技能或规则。"],
    ["When enabled, the agent will include default plugins, including default skills.", "启用后，智能体将包含默认插件，其中包括默认 Skill。"],
    ["Which workspace the New Conversation button and keyboard shortcut start you in.", "通过“新建对话”按钮和快捷键启动时所进入的工作区。"],
    ["Browser is currently being operated by this conversation in another Hub window", "此对话当前正在另一个 Hub 窗口中操作浏览器"],
    ["Configures how the agent tries to access files outside of its working folders.", "配置智能体如何尝试访问其工作文件夹外的文件。"],
    ["Couldn't unpair the device. Try again, or turn off Remote Control in Settings.", "未能取消设备配对。请重试，或在“设置”中关闭远程控制。"],
    ["Credentials expiring soon. Refresh credentials to keep this automation running", "凭据即将过期。请刷新凭据以保持此自动化任务运行。"],
    ["Everything here is handled. Switch back to All to see the rest of your stream.", "此处内容均已处理。切换回“全部”即可查看其余动态。"],
    ["Google Cloud SDK detected. Install Google Extensions to enhance your workflow.", "检测到 Google Cloud SDK。安装 Google 扩展以增强工作流程。"],
    ["No model specified for Battle Mode, falling back to use current selected model", "未为 Battle Mode 指定模型，将回退使用当前所选模型"],
    ["Your banked reset was applied. You can continue your conversation immediately.", "您的储备重置已应用。您可以立即继续对话。"],
    ["Your organization's AI spending limit was reached. Ask your admin to raise it.", "已达到您所在组织的 AI 支出限额，请让管理员提高限额。"],
    ["Background tasks and terminals agents left running, across all conversations.", "所有对话中由智能体留下并仍在运行的后台任务和终端。"],
    ["Cloud automation credentials expired — re-authorize to resume scheduled runs.", "云自动化凭据已过期，请重新授权以恢复定时运行。"],
    ["Couldn’t verify this app with the host. Allow stays disabled — retry or deny.", "无法通过宿主应用验证此应用。“允许”选项将保持停用状态，请重试或拒绝。"],
    ["Offloads routine steps to a faster executor. Same quality, fewer tokens used.", "将常规步骤交由更快的执行器处理。质量不变，消耗的 token 更少。"],
    ["Search scientific papers, clinical trials, FDA records, and historical texts.", "检索科研论文、临床试验、FDA 记录和历史文献。"],
    ["Uploaded files and connected resources are mounted in your cloud environment.", "上传的文件和连接的资源会挂载到你的云端环境中。"],
    ["Wildcard (*) sites are not supported. Enter a specific site like example.com.", "不支持通配符 (*) 网站。请输入具体网站，例如 example.com。"],
    ["You can upgrade to a Google AI Ultra plan to receive the highest rate limits.", "你可以升级到 Google AI Ultra 套餐以获得最高速率限制。"],
    ["Allow reading workflow runs (list, view, watch) across the whole repository.", "允许读取整个代码库中的工作流运行（列出、查看、监控）。"],
    ["Check that the microphone is unmuted and the right input device is selected.", "请检查麦克风是否未静音，以及是否已选择正确的输入设备。"],
    ["Ignore events triggered by the automation owner to avoid self-trigger loops.", "忽略由自动化任务所有者触发的事件，以避免自触发循环。"],
    ["Nothing is always allowed. You'll be asked before this plugin makes changes.", "暂无始终允许的权限。此插件在做出更改前，系统会先询问您。"],
    ["Refill your Gemini limits to 100%. The soonest-expiring reset is used first.", "将您的 Gemini 用量限额恢复至 100%。系统会优先使用最快过期的重置。"],
    ["Rewinds the conversation only. Files in this workspace stay as they are now.", "仅回退对话，此工作区内的文件保持当前状态。"],
    ["Show browser notifications when your action is needed or execution finishes.", "需要你操作或执行结束时，显示浏览器通知。"],
    ["These MCP allowlist rules are enforced by your organization's administrator.", "这些 MCP 允许列表规则由您的组织管理员强制执行。"],
    ["Check pending conversations in the last 3 days that require action from me.", "检查最近 3 天内需要我处理的待办对话。"],
    ["Configure built-in browser, link opening, and browser subagent preferences.", "配置内置浏览器、链接打开方式以及浏览器子智能体偏好设置。"],
    ["I prefer an immediate single response to prioritize productivity right now.", "我更倾向于立即获得单个回答，以优先保证当前的工作效率。"],
    ["Ignore events emitted by automated review or robot accounts (groupagent-*).", "忽略由自动审查或机器人账号 (groupagent-*) 发出的事件。"],
    ["Send messages with the keyboard's Enter key instead of starting a new line.", "使用键盘上的 Enter 键发送消息，而不是换行。"],
    ["Show system notifications when your action is needed or the agent finishes.", "在需要您处理或智能体完成任务时显示系统通知。"],
    ["This conversation is not on disk. Delete it to remove it from your sidebar.", "此对话不在磁盘上。请将其删除，以便从边栏中移除。"],
    ["Use Add MCP to browse the store, or add a custom server via the MCP config.", "请使用“添加 MCP”浏览商店，或通过 MCP 配置添加自定义服务器。"],
    ["Use a Gemini Enterprise license purchased on your own Google Cloud project.", "使用在您自己的 Google Cloud 项目中购买的 Gemini Enterprise 许可证。"],
    ["You still have at least 20% quota remaining. Unused quota won't carry over.", "您至少还剩 20% 的配额。未使用的配额不会结转。"],
    ["Clear visited URLs and autocomplete suggestions from the built-in browser.", "清除内置浏览器中访问过的 URL 和自动补全建议。"],
    ["Creates a git worktree of this repository, with a working copy of its own.", "为此代码库创建 Git 工作树，并带有独立的工作副本。"],
    ["No local Chrome profile available. Managed and work profiles are excluded.", "没有可用的本地 Chrome 个人资料。已排除受管理的个人资料和工作资料。"],
    ["Plugins are disabled by your organization. Built-in plugins remain active.", "您的组织已停用插件。内置插件仍可正常使用。"],
    ["Reconnect this machine to view or manage its plugins, skills, and servers.", "请重新连接此机器，以查看或管理其插件、Skill 和服务器。"],
    ["Your organization's allowlist controls which MCP servers can be installed.", "您的组织允许列表控制可安装哪些 MCP 服务器。"],
    ["AI-powered code review and review-comment autofix, powered by CodeRabbit.", "由 CodeRabbit 提供支持的人工智能代码审查和审查意见自动修复。"],
    ["Agent skills, databases, and interactive viewers for scientific research.", "面向科学研究的智能体技能、数据库与交互式查看器。"],
    ["Connect an account so the agent can run automations while you're offline.", "请连接账号，以便智能体在您离线时运行自动化任务。"],
    ["Credentials stay on this machine and are only sent to the domains listed.", "凭据保留在本机，且仅发送至所列域名。"],
    ["Google3 chats will be regrouped into their workspaces in the sidebar. See", "Google3 聊天将在侧边栏中重新按其工作区分组。请参阅"],
    ["Hook will only trigger if the tool name matches run_command or view_file.", "仅当工具名称匹配 run_command 或 view_file 时触发钩子。"],
    ["Plan work, track issues, sign documents, and manage your notes and files.", "规划工作、跟踪问题、签署文档并管理笔记和文件。"],
    ["Rewinds the conversation only. Files in this folder stay as they are now.", "仅回溯对话。此文件夹中的文件保持不变。"],
    ["Setup may take over 5 minutes. Please keep this screen open during setup.", "配置可能需要 5 分钟以上，请在此过程中保持此界面打开。"],
    ["Show a floating input bar at the bottom when the side panel is maximized.", "侧边栏最大化时，在底部显示悬浮输入栏。"],
    ["This prompt is straightforward and does not need alternative comparisons.", "此提示词简单直接，无需进行其他对比。"],
    ["Clear visited URLs and autocomplete suggestions from side panel preview.", "清除侧边栏预览中访问过的 URL 和自动补全建议。"],
    ["Configure workspace-specific permissions, resources, and customizations.", "配置工作区专属的权限、资源和自定义项。"],
    ["Controls whether terminal commands require your approval before running.", "控制终端命令在运行前是否需要您的批准。"],
    ["Enable telemetry in Settings before changing per-conversation telemetry.", "请先在“设置”中启用遥测，然后再更改单个对话的遥测设置。"],
    ["Model must be available on the Gemini API and use the gemini-api scheme.", "模型必须可在 Gemini API 中使用，并使用 gemini-api 模式。"],
    ["Plugins are packaged collections of skills and MCPs to help the Agent in", "插件是技能与 MCP 的打包集合，用于在以下方面协助智能体："],
    ["The Agent attempted to interact with some sites that are not allowlisted", "智能体尝试与未加入允许列表的网站交互"],
    ["Toggle if a confirmation is shown when using the \"Reload Window\" button.", "使用“重新加载窗口”按钮时是否显示确认提示。"],
    ["Use this if your admin gave you a WIF config. Paste it below to sign in.", "如果您的管理员向您提供了 WIF 配置，请使用此方式。请将其粘贴到下方以登录。"],
    ["You can upgrade to a Google AI Ultra plan to receive higher rate limits.", "您可以升级到 Google AI Ultra 套餐以获得更高的速率限制。"],
    ["options. Agent settings and permissions can be further customized below.", "项之一。智能体设置和权限可在下方进一步自定义。"],
    ["A bash script run in your cloud environment after cloning repositories.", "克隆代码库后在您的云端环境中运行的 bash 脚本。"],
    ["Agent settings and permissions for conversations outside of workspaces.", "工作区外对话的智能体设置和权限。"],
    ["Configuration parameters are required before this server can be started", "必须先填写配置参数，才能启动此服务器"],
    ["Contact your administrator to set up Gemini Enterprise for this project", "请联系管理员为此项目设置 Gemini Enterprise"],
    ["Path to the Chrome/Chromium executable. Leave empty for auto-detection.", "Chrome/Chromium 可执行文件路径。留空则自动检测。"],
    ["Search and discover customizations to extend your Agent's capabilities.", "搜索并发现自定义项，以扩展智能体的能力。"],
    ["Sign up for newsletters, tips and tricks, and other notifications about", "订阅简报、使用技巧及相关通知"],
    ["Started during the subagent conversation. Show in subagent conversation", "在子智能体对话期间发起。在子智能体对话中查看"],
    ["The voice dictation quota for this account is used up. Try again later.", "此账号的语音输入配额已用完，请稍后重试。"],
    ["These servers need you to sign in before the agent can use their tools.", "这些服务器需要您先登录，智能体才能使用其工具。"],
    ["This chat's environment is paused. Click to resume and load this image.", "此对话的环境已暂停。点击即可恢复环境并加载此图片。"],
    ["This plugin requires authentication before the agent can use its tools.", "此插件需要先完成身份验证，智能体才能使用其工具。"],
    ["This project uses Firebase. Do you want to download the Firebase skill?", "此项目使用 Firebase。要下载 Firebase Skill 吗？"],
    ["VCS used when generating a new workspace based off your initial prompt.", "根据您的初始提示词生成新工作区时使用的 VCS。"],
    ["Control what the agent can access and run without asking for approval.", "控制智能体无需事先征得同意即可访问的内容和执行的操作。"],
    ["Generate a one-time pairing code or QR link to connect another device.", "生成一次性配对码或二维码链接，以连接其他设备。"],
    ["Inherits from global settings. Local permissions have higher priority.", "继承全局设置。本地权限优先级更高。"],
    ["Jetski Chat configuration is not available in the current environment.", "当前环境中无法使用 Jetski Chat 配置。"],
    ["Open in current window, Continue conversation in the current workspace", "在当前窗口打开，并在当前工作区继续对话"],
    ["Rules token budget exceeded. Large rules are demoted to path pointers.", "已超出规则 token 预算。大型规则将降级为路径指针。"],
    ["Send a message in the main conversation first to start a side question", "请先在主对话中发送消息，再发起侧边提问"],
    ["When enabled, sandboxed commands are allowed to make network requests.", "启用后，允许沙盒中的命令发起网络请求。"],
    ["A snapshot was saved before running. To restore your previous output:", "运行前系统已保存快照。如需恢复之前的输出，请执行以下操作："],
    ["Agent settings and permissions for conversations outside of projects.", "项目外对话的智能体设置和权限。"],
    ["Automatically open files in the editor when the agent proposes edits.", "当智能体提出编辑建议时，自动在编辑器中打开对应文件。"],
    ["Configure a chat bot so you can use Jetski directly from Google Chat.", "配置聊天机器人，以便直接从 Google Chat 使用 Jetski。"],
    ["Failed to unarchive project: project management feature not available", "恢复已归档项目失败：项目管理功能不可用"],
    ["Get notified when the agent needs your attention or completes a task.", "在智能体需要您注意或完成任务时接收通知。"],
    ["Google3 chats will be regrouped into their workspaces in the sidebar.", "Google3 聊天将在侧边栏中重新按其工作区分组。"],
    ["Hosted remote agents are disabled by your organization administrator.", "托管远程智能体已被您的组织管理员停用。"],
    ["If you add multiple accounts, MCP servers use the one marked Default.", "如果您添加了多个账号，MCP 服务器会使用标记为“默认”的账号。"],
    ["Inherits your Global Permissions when working in these conversations.", "在这些对话中工作时继承您的全局权限。"],
    ["Keep your coding agent up to date with the latest web best practices.", "让您的编码智能体始终与最新的 Web 最佳实践保持同步。"],
    ["Match when any modified file path starts with the given depot prefix.", "当任何已修改文件的路径以指定仓库前缀开头时匹配。"],
    ["Match when push_def equals or is a child of the given PushDef prefix.", "当 push_def 等于指定 PushDef 前缀或为其子项时匹配。"],
    ["Only the conversation will be rewound; your files will be left as-is.", "仅会还原对话；您的文件将保持不变。"],
    ["Pause this agent; it keeps its place and streams. Resume to continue.", "暂停此智能体；它将保持当前位置并继续流式传输。点击恢复以继续。"],
    ["Please sign in using the Antigravity sidebar panel to view this page.", "请使用 Antigravity 边栏面板登录以查看此页面。"],
    ["Removed from the marketplace. Stays installed until you uninstall it.", "已从插件市场移除。在您卸载前会保持已安装状态。"],
    ["Started from the subagent conversation. Show in subagent conversation", "从子智能体对话发起。在子智能体对话中查看"],
    ["Sync newly created JJ worktrees to head when starting a conversation.", "开始对话时将新建的 JJ 工作树同步到最新提交。"],
    ["Work in Google3. Create conversations in new and existing workspaces.", "在 Google3 中工作。在新建和现有工作区中创建对话。"],
    ["APIs, services, and tools to build, test, secure, and run your apps.", "用于构建、测试、保护和运行应用的 API、服务与工具。"],
    ["Agent finished. Queued messages send after background work finishes.", "智能体已完成工作。排队的消息将在后台任务完成后发送。"],
    ["Cannot continue as a new conversation while side question is running", "侧边提问正在运行时无法作为新对话继续"],
    ["Cloud automation credentials expire soon — renew to keep runs going.", "云自动化凭据即将过期，请续订以保持运行。"],
    ["Compacted since the last response; counts update after the next one.", "自上次回复后已压缩；计数将在下次回复后更新。"],
    ["Configure agent execution, queued message delivery, and permissions.", "配置智能体执行、排队消息发送以及权限。"],
    ["Connection lost. Showing the last loaded version while reconnecting…", "连接已断开。正在重新连接，当前显示上次加载的版本…"],
    ["Could not reach GitHub to validate the token. Check your connection.", "无法连接到 GitHub 以验证令牌。请检查您的网络连接。"],
    ["Could not verify update status after bundle update. Retry to update.", "组合包更新后无法验证更新状态。请重试更新。"],
    ["Default the agent sidebar to no grouping until a grouping is picked.", "在选择分组方式前，智能体侧边栏默认不分组。"],
    ["Lost connection to the language server. Agent features may not work.", "与语言服务器的连接已断开。智能体功能可能无法正常工作。"],
    ["Microphone off in System Settings > Privacy & Security > Microphone.", "“系统设置 > 隐私与安全性 > 麦克风”中的麦克风权限已关闭。"],
    ["Pay only for the tokens you use, billed through Gemini platform API.", "仅为您使用的 token 付费，通过 Gemini platform API 结算。"],
    ["Pick order sets the harness for each response; the rest run control.", "选择顺序决定每个回复使用的执行框架；其余回复作为对照运行。"],
    ["Remaining plugins in this bundle are blocked by organization policy.", "此组合包中的其余插件均已被组织政策阻止。"],
    ["Rewinds the conversation in a new sandbox from the repository state.", "在新沙箱中根据代码库状态回溯对话。"],
    ["The conversation could not be loaded because its data was not found.", "无法加载对话，因为未找到其数据。"],
    ["This server needs you to sign in before the agent can use its tools.", "此服务器需要您先登录，智能体才能使用其工具。"],
    ["Allows the agent to access files outside of your current workspace.", "允许智能体访问当前工作区之外的文件。"],
    ["An error occurred while submitting your feedback. Please try again.", "提交反馈时出错。请重试。"],
    ["Choose what to clear from the built-in browser. It can't be undone.", "请选择要从内置浏览器中清除的内容。此操作无法撤销。"],
    ["Credentials for one or more automations expire in less than a week.", "一个或多个自动化任务的凭据将在不到一周内过期。"],
    ["Enter the required configuration values to install this MCP server.", "请输入安装此 MCP 服务器所需的配置值。"],
    ["External tools the agent can invoke via the Model Context Protocol.", "智能体可通过模型上下文协议 (MCP) 调用的外部工具。"],
    ["Import could not be completed. Review your selection and try again.", "无法完成导入。请检查您的选择并重试。"],
    ["Let's tailor the experience for you. What best describes your work?", "让我们为您量身定制体验。以下哪项最符合您的工作内容？"],
    ["MCP servers are unavailable until your organization's policy loads.", "在您的组织政策加载完成前，MCP 服务器暂不可用。"],
    ["Save rule to always allow a one-time administrator (UAC) elevation?", "保存规则以始终允许一次性管理员 (UAC) 提权？"],
    ["Save rule to always allow running this command outside the sandbox?", "保存规则以始终允许在沙盒外运行此命令？"],
    ["You don't have access to this link, so its title couldn't be added.", "您无权访问此链接，因此无法添加其标题。"],
    ["You don't have any projects created. Please create a project first.", "尚未创建任何项目，请先创建一个项目。"],
    ["Your sign-in session expired. Sign in again to use voice dictation.", "您的登录会话已过期。请重新登录以使用语音听写。"],
    ["Agent cannot modify files outside of the workspace in strict mode.", "严格模式下，智能体无法修改工作区之外的文件。"],
    ["Authorization code was rejected. Paste a fresh code and try again.", "授权码已被拒绝。请粘贴新的授权码并重试。"],
    ["Bring the full power of Google Data Cloud to your intelligent IDE.", "将 Google Data Cloud 的强大功能引入你的智能 IDE。"],
    ["Chief of Staff is listening — open the Chief of Staff conversation", "统筹助手正在聆听——打开统筹助手对话"],
    ["Configure what the agent can do in local and remote conversations.", "配置智能体在本地和远程对话中可以执行的操作。"],
    ["Error: Artifacts from remote conversations are not available here.", "错误：此处无法使用远程对话中的产物。"],
    ["Intended primarily for previewing local development servers (e.g.,", "主要用于预览本地开发服务器（例如："],
    ["MCP config file contains invalid JSON. Fix the file and try again.", "MCP 配置文件包含无效的 JSON。请修复该文件并重试。"],
    ["Only your Google One family plan manager can redeem banked resets.", "只有您的 Google One 家庭方案管理员才能兑换储备重置。"],
    ["Read access to code, refs, commits, and other repository contents.", "对代码、引用、提交和其他代码库内容的读取权限。"],
    ["Run an instruction on a recurring schedule or as a one-time timer.", "按周期计划或一次性定时执行一条指令。"],
    ["Scan the code to open this device in Remote Control, or copy link.", "扫描二维码以在远程控制中打开此设备，或复制链接。"],
    ["Telemetry will be disabled for this conversation; click to enable.", "将为此对话停用遥测；点击即可启用。"],
    ["Telemetry will be enabled for this conversation; click to disable.", "将为此对话启用遥测；点击即可停用。"],
    ["This chat's environment is paused. Click to resume and load media.", "此对话的环境已暂停。点击即可恢复环境并加载媒体。"],
    ["This deletes the server from your plugins and signs you out of it.", "此操作会从您的插件中删除该服务器，并使您退出该服务器的登录状态。"],
    ["This request is not well-suited for parallel Best-of-N generation.", "此请求不太适合进行并行 Best-of-N 生成。"],
    ["To modify editor settings, open Settings within the editor window.", "要修改编辑器设置，请在编辑器窗口中打开设置。"],
    ["Typing your corp password here may trigger a Password Alert reset.", "在此处输入您的企业密码可能会触发密码防护警示的密码重置。"],
    ["View archived in the sidebar (![filter](icon://filter_list) menu).", "在侧边栏的归档列表中查看（![filter](icon://filter_list) 菜单）。"],
    ["Voice dictation lost connection. Check your network and try again.", "语音听写连接已断开。请检查网络连接，然后重试。"],
    ["A shell setup script run before every command the agent executes.", "智能体执行每条命令前运行的 shell 设置脚本。"],
    ["Commands the agent can run outside the sandbox in this workspace.", "智能体在此工作区中可在沙盒外运行的命令。"],
    ["Configure what the agent can do in local and cloud conversations.", "配置智能体在本地和云端对话中可以执行的操作。"],
    ["Configure workspace-specific permissions, resources, and plugins.", "配置工作区特定的权限、资源和插件。"],
    ["Create a new project using normal folders and/or citc workspaces.", "创建使用普通文件夹和／或 CitC 工作区的新项目。"],
    ["Manage your keybinding scheme and customize shortcuts in VS Code.", "管理按键绑定方案并在 VS Code 中自定义快捷键。"],
    ["Search European procurement data and manage your tender pipeline.", "检索欧洲采购数据并管理投标进度。"],
    ["Show \"Edit\" and \"Chat\" buttons when selecting text in the editor.", "在编辑器中选择文本时显示“编辑”和“聊天”按钮。"],
    ["Voice recording is unavailable while the Chief of Staff mic is on", "统筹助手的麦克风开启时无法录音"],
    ["Wait for the current response to finish before sending a message.", "请等待当前回复完成后再发送消息。"],
    ["Your connection expired. Enter your server hostname to reconnect.", "您的连接已过期。请输入服务器主机名以重新连接。"],
    ["Ask a quick question without interrupting the main conversation.", "提出快速问题，而不打扰主对话。"],
    ["Cannot continue a subagent's side question as a new conversation", "无法将子智能体的侧边提问作为新对话继续"],
    ["Cannot start best-of-N mode: background tasks are still running.", "无法启动 Best of N 模式：仍有后台任务运行中。"],
    ["Folder where files downloaded in the built-in browser are saved.", "保存内置浏览器下载文件的文件夹。"],
    ["Full interface for coding, developer tools, and managing agents.", "完整界面，适合编程、使用开发者工具和管理智能体。"],
    ["Header names can't contain spaces or characters like : ( ) or @.", "标头名称不能包含空格或 : ( ) 或 @ 等字符。"],
    ["Let the agent access past conversations to inform its responses.", "允许智能体参考历史对话来生成回复。"],
    ["Pay only for the tokens you use, billed through Gemini platform.", "仅按实际使用的 token 付费，通过 Gemini 平台结算。"],
    ["Replace the default browser right-click menu with quick actions.", "将浏览器的默认右键菜单替换为快捷操作。"],
    ["Simulate a different user cohort (Google, External, Enterprise).", "模拟不同的用户群体类型（Google 内部、外部公开用户、企业客户）。"],
    ["The agent auto-executes commands matched by an allow list entry.", "智能体会自动执行匹配允许列表条目的命令。"],
    ["The conversation was compacted to fit within the context window.", "系统已压缩对话，以适应上下文窗口大小。"],
    ["The selected workspace can't be found. Switch locations to send.", "找不到所选工作区。请切换位置后再发送。"],
    ["This extension has no declared permissions requiring user input.", "此扩展程序没有需要用户输入的已声明权限。"],
    ["Add a remote MCP server by URL to use its tools in your agents.", "通过 URL 添加远程 MCP 服务器，即可在您的智能体中使用其工具。"],
    ["Add an MCP server above or add a custom one via the MCP Config.", "在上方添加 MCP 服务器，或通过 MCP 配置添加自定义服务器。"],
    ["Agent settings and permissions can be further customized below.", "智能体设置和权限可在下方进一步自定义。"],
    ["Agents have full access to your machine and external resources.", "智能体可完整访问你的电脑和外部资源。"],
    ["Allow/deny agent write access to specific files or directories.", "允许/拒绝智能体写入特定文件或目录。"],
    ["An embedded page on this page wants to connect to a serial port", "此页面上的嵌入式页面请求连接到串口"],
    ["Cannot revert messages from before this conversation was forked", "无法还原此对话 Fork 之前的消息"],
    ["Configure allowed and denied URLs for browser action execution.", "配置允许和拒绝浏览器执行操作的 URL。"],
    ["Configure tab completion, suggestions, and navigation behavior.", "配置 Tab 补全、建议和导航行为。"],
    ["Developer-only tools. These settings do not affect other users.", "仅限开发者使用的工具。这些设置不会影响其他用户。"],
    ["Fix a specific SonarQube issue in code by rule key and location", "根据规则键和位置修复代码中的特定 SonarQube 问题"],
    ["Highlight newly inserted text after accepting a Tab completion.", "在接受 Tab 补全后高亮显示新插入的文本。"],
    ["Installed plugins sync across your desktop and remote sessions.", "已安装的插件会在桌面端和远程会话间同步。"],
    ["Manage settings specific to Google CitC workspaces development.", "管理特定于 Google CitC 工作区开发的设置。"],
    ["Never auto-execute commands unless they are in your allow list.", "从不自动执行命令，允许列表中的命令除外。"],
    ["Open files in the background if the agent creates or edits them", "智能体创建或编辑文件时，在后台打开这些文件"],
    ["Pick one of these themes under Preset in Settings > Appearance.", "在“设置 → 外观”的“预设”下选择以下任一主题。"],
    ["Please fill out all required argument values before continuing.", "请填写所有必填参数值，然后再继续。"],
    ["Plugins are unavailable until your organization's policy loads.", "在您的组织政策加载完成前，插件暂不可用。"],
    ["Simplified interface for research, writing, and everyday tasks.", "精简界面，适合研究、写作和日常任务。"],
    ["Started during the main conversation. Show in main conversation", "在主对话期间发起。在主对话中查看"],
    ["Undo restores your entire workspace to its state at this point.", "撤销操作会将您的整个工作区恢复到此时间点的状态。"],
    ["Used to represent onboardingsteps which have not been completed", "用于表示尚未完成的入门步骤"],
    ["What you would like to see to address this gap in your workflow", "您希望看到什么功能来弥补工作流中的这一不足"],
    ["Your administrator has disabled MCP servers for this workspace.", "您的管理员已为此工作区停用 MCP 服务器。"],
    ["A license or project selection is required to use Antigravity.", "使用 Antigravity 需要选择许可证或项目。"],
    ["All plugins in this bundle are blocked by organization policy.", "此组合包中的所有插件均已被组织政策阻止。"],
    ["Allow/deny agent read access to specific files or directories.", "允许/拒绝智能体读取特定文件或目录。"],
    ["Also includes Global Permissions when working in this project.", "在此项目中工作时还包括“全局权限”。"],
    ["An embedded page on this page wants to connect to a HID device", "此页面上的嵌入式页面请求连接到 HID 设备"],
    ["An embedded page on this page wants to connect to a USB device", "此页面上的嵌入式页面请求连接到 USB 设备"],
    ["Analyze a file for quality and security issues using SonarQube", "使用 SonarQube 分析文件的质量与安全问题"],
    ["Ask a side question without interrupting the main conversation", "在不打断主对话的情况下发起侧边提问"],
    ["Cannot start best-of-N mode: some subagents are still running.", "无法启动 Best of N 模式：仍有子智能体运行中。"],
    ["Connection security information is not available for this page", "此网页的连接安全信息不可用"],
    ["Could not reset quota right now. Please try again in a moment.", "当前无法重置配额。请稍后重试。"],
    ["Customize Agent to get a better, more personalized experience.", "自定义智能体，获得更好、更个性化的体验。"],
    ["Enter [user@]host[:port], or pick a host from your SSH config.", "输入 [user@]host[:port]，或从 SSH 配置中选择主机。"],
    ["Inherits your Global Permissions when working in this project.", "在此项目中工作时继承您的全局权限。"],
    ["Invoke a team of agents to autonomously tackle large projects.", "调用智能体团队自主处理大型项目。"],
    ["MCP servers are disabled by your organization's administrator.", "MCP 服务器已被您的组织管理员停用。"],
    ["Optimize the interface and terminal output for screen readers.", "针对屏幕阅读器优化界面和终端输出。"],
    ["Play a sound when your action is needed or the agent finishes.", "在需要您处理或智能体完成任务时播放提示音。"],
    ["Search tabs, files, extensions, subagents, artifacts, tasks...", "搜索标签页、文件、扩展、子智能体、产物、任务..."],
    ["The conversation was compacted while generating this response.", "生成此回答时，系统已压缩对话。"],
    ["The next evolution of Gemini models for efficient, fast tasks.", "新一代 Gemini 模型，助您快速、高效地完成任务。"],
    ["The selected project can't be found. Switch locations to send.", "找不到所选项目。请切换位置后再发送。"],
    ["Tip: Complex tasks get better results with multiple responses.", "提示：对于复杂任务，多个回答可带来更好的效果。"],
    ["Updating will restart the server and apply the latest changes.", "更新将重启服务器并应用最新更改。"],
    ["Voice dictation is busy right now. Try again in a few minutes.", "语音输入服务正忙，请过几分钟再试。"],
    ["Your Antigravity use will be associated with provided project.", "您对 Antigravity 的使用将与所提供的项目关联。"],
    ["Accept an invitation to add the shared agent to your sidebar.", "接受邀请，即可将共享智能体添加到边栏。"],
    ["Allow opening pull requests and grant access to specific PRs.", "允许发起 Pull Request 并授予对特定 PR 的访问权限。"],
    ["Browse and enable plugins from the Build With Google catalog.", "浏览并启用 Build With Google 目录中的插件。"],
    ["Configure allowed and denied paths for file reads and writes.", "配置允许和拒绝读写文件的路径。"],
    ["Credential expires in less than 1 week. Click to refresh TDAT", "凭据将在 1 周内过期。点击刷新 TDAT"],
    ["External tools the agent can call via Model Context Protocol.", "智能体可通过模型上下文协议调用的外部工具。"],
    ["For any feedback that does not fit into the above categories.", "适用于不属于上述类别的任何反馈。"],
    ["Gemini quota restored to 100%! Your banked reset was applied.", "Gemini 配额已恢复至 100%！您的储备重置已应用。"],
    ["Hook will only trigger if the tool name starts with browser_.", "仅当工具名称以 browser_ 开头时触发钩子。"],
    ["Local agents are disabled by your organization administrator.", "本地智能体已被您的组织管理员停用。"],
    ["Microphone off in Settings > Privacy & security > Microphone.", "“设置 > 隐私和安全性 > 麦克风”中的麦克风权限已关闭。"],
    ["Request Review - Collaborate with the agent to complete tasks", "请求审查——与智能体协作完成任务"],
    ["Started from the main conversation. Show in main conversation", "从主对话发起。在主对话中查看"],
    ["The agent will wait for you to install the browser extension.", "智能体将等待您安装浏览器扩展程序。"],
    ["The conversation this was forked from is no longer available.", "作为此对话 Fork 来源的原对话已不再可用。"],
    ["There was an error with your authentication. To log in, click", "身份验证过程中发生错误。若要登录，请点击"],
    ["This migration may mess up your settings, chats, and sidebar.", "此迁移可能会影响您的设置、聊天记录和侧边栏。"],
    ["A full copy of this workspace, uncommitted changes included.", "此工作区的完整副本，包括未提交的更改。"],
    ["Allow/deny agent browser file downloads from specific sites.", "允许或拒绝智能体通过浏览器从特定网站下载文件。"],
    ["An error occurred while checking the port. Please try again.", "检查端口时出错。请重试。"],
    ["Click an element to add it to the chat. Press Esc to cancel.", "点击元素即可将其添加到对话。按 Esc 键取消。"],
    ["Confirming this undo action will make the following changes:", "确认此撤销操作将执行以下更改："],
    ["Credential valid (> 1 week remaining). Click to refresh TDAT", "凭据有效（剩余超过 1 周）。点击刷新 TDAT"],
    ["Disables all safety barriers for maximal iteration velocity.", "停用所有安全屏障，以实现最快的迭代速度。"],
    ["Grant create, update, or delete access to specific branches.", "授予对特定分支的创建、更新或删除权限。"],
    ["Hook will only trigger if the tool name matches run_command.", "仅当工具名称匹配 run_command 时触发钩子。"],
    ["Invoke the Boost multi-agent orchestrator for complex tasks.", "调用 Boost 多智能体协调器处理复杂任务。"],
    ["Manage workspace resources, agent settings, and permissions.", "管理工作区资源、智能体设置和权限。"],
    ["Prevent the computer from sleeping while the app is running.", "在应用运行期间防止计算机休眠。"],
    ["Screen locked: agents can't use this Mac until you unlock it", "屏幕已锁定：在您解锁之前，智能体无法使用此 Mac"],
    ["This service is disabled by your organization administrator.", "此服务已被您的组织管理员停用。"],
    ["This setting cannot be changed while strict mode is enabled.", "启用严格模式时无法更改此设置。"],
    ["To continue using this model now, enable AI Credit overages.", "如要立即继续使用此模型，请启用 AI 点数超额使用功能。"],
    ["Used to represent onboarding steps which have been completed", "用于表示已完成的入门步骤"],
    ["Validation failed. Please verify requirements and try again.", "验证失败。请核实要求并重试。"],
    ["Your connection expired. Enter your server URL to reconnect.", "您的连接已过期。请输入服务器 URL 以重新连接。"],
    ["Allow/deny agent browser actuation access to specific URLs.", "允许或拒绝智能体通过浏览器访问特定 URL。"],
    ["Best of N is not supported on Remote Control conversations.", "远程控制对话不支持 Best of N。"],
    ["Configure the agent's visual theme and display preferences.", "配置智能体的视觉主题和显示偏好设置。"],
    ["Control went back to the agent: the time limit was reached.", "控制权已交还给智能体：已达到时间上限。"],
    ["Invalid GitHub token. Please check the token and try again.", "GitHub 令牌无效。请检查令牌后重试。"],
    ["Manage how Best of N sets up the workspace its arms run in.", "管理 Best of N 如何配置其各分支运行所在的工作区。"],
    ["Open files in the background if Agent creates or edits them", "当智能体创建或编辑文件时，在后台打开这些文件"],
    ["Pick a suggestion below to get started, or ask me anything.", "选择下方建议开始，或直接向我提问。"],
    ["Play a sound when the agent finishes generating a response.", "智能体完成回复生成时播放提示音。"],
    ["Remote Control is still starting up. Try again in a moment.", "远程控制仍在启动，请稍后重试。"],
    ["Save rule to always allow browser downloads from this site?", "保存规则以始终允许浏览器从此站点下载文件？"],
    ["Search languages to add (e.g. English, Spanish, 中文, yue)...", "搜索要添加的语言（例如英语、西班牙语、中文、yue）…"],
    ["This site uses an unsupported TLS protocol or cipher suite.", "此网站使用不受支持的 TLS 协议或加密套件。"],
    ["We apologize for the inconvenience. Please try again later.", "由此给您带来不便，我们深表抱歉。请稍后重试。"],
    ["AI Credits are used when you've exceeded your model quota.", "当您超出模型配额时，系统会使用 AI 点数。"],
    ["Allow creating issues and grant access to specific issues.", "允许创建 Issue 并授予对特定 Issue 的访问权限。"],
    ["Authorization code sign-in is unavailable in this version.", "授权码登录在此版本中不可用。"],
    ["Click items to multi-select · Drag or ‹/› pills to reorder", "点击选项即可多选 · 拖动标签或使用 ‹/› 调整顺序"],
    ["Copy the folder elsewhere first if you might want it back.", "如果日后可能需要恢复，请先将该文件夹复制到其他位置。"],
    ["Enter credentials directly in the app, then reply in chat.", "直接在应用中输入凭据，然后在聊天中回复。"],
    ["Environment paused. Click to resume it and load the image.", "环境已暂停。点击即可恢复并加载图片。"],
    ["Environment paused. Click to resume it and load the video.", "环境已暂停。点击即可恢复并加载视频。"],
    ["It was already sent or couldn't be removed from the queue.", "该消息已发送或无法从队列中移除。"],
    ["Manage project resources, agent settings, and permissions.", "管理项目资源、智能体设置和权限。"],
    ["Manage workspace folders, agent settings, and permissions.", "管理工作区文件夹、智能体设置和权限。"],
    ["Microphone is already in use by another recording session.", "麦克风已被另一个录音会话占用。"],
    ["No MCP servers are currently allowed by your organization.", "您的组织目前未允许任何 MCP 服务器。"],
    ["Remote Control isn't active on this instance. Enable it in", "当前实例未启用远程控制。请在以下位置启用："],
    ["Restricts agent tools to a secure, isolated local sandbox.", "将智能体工具限制在安全、隔离的本地沙箱中。"],
    ["Runs even when your computer is off. Schedules and events.", "即使您的计算机已关机也能运行。支持定时和事件触发。"],
    ["Server URL must not include query parameters or fragments.", "服务器 URL 不得包含查询参数或片段。"],
    ["Terminal commands the agent can execute in this workspace.", "智能体在此工作区中可执行的终端命令。"],
    ["To use browser tools, you need to enable remote debugging:", "如需使用浏览器工具，请启用远程调试："],
    ["Using the Google Antigravity Python SDK to build AI agents", "使用 Google Antigravity Python SDK 构建人工智能智能体"],
    ["A comma-separated list like repo-a, repo-b, or * for all.", "以逗号分隔的列表，例如 repo-a, repo-b，或使用 * 表示全部。"],
    ["Agent can scroll on browser pages to access more content.", "智能体可以在浏览器页面上滚动以访问更多内容。"],
    ["Allow/deny agent read access to specific URLs or domains.", "允许/拒绝智能体读取特定 URL 或域名。"],
    ["Cannot revert to a message that was cleared to save space", "无法还原到为节省空间而清除的消息"],
    ["Configure global allowed and denied resource permissions.", "配置全局允许和拒绝的资源权限。"],
    ["Control went back to the agent: no input for two minutes.", "控制权已交还给智能体：2 分钟内无输入。"],
    ["Enable navigation suggestions that predict your next edit", "启用预测下一处编辑位置的导航建议"],
    ["Events and stdout streams will appear here as they occur.", "事件和 stdout 流将在发生时显示在此处。"],
    ["I have a Gemini Enterprise plan or a Google Cloud project", "我有 Gemini Enterprise 方案或 Google Cloud 项目"],
    ["No matching project folders. Apply to use the custom URI.", "没有匹配的项目文件夹。点击“应用”以使用自定义 URI。"],
    ["Please verify your account to continue using Antigravity.", "请验证您的账号以继续使用 Antigravity。"],
    ["Run commands in sandbox; ask before sensitive operations.", "在沙箱中运行命令；执行敏感操作前先询问。"],
    ["Thank you! Your feedback has been submitted successfully.", "谢谢！您的反馈已成功提交。"],
    ["This workspace overrides your global permission settings.", "此工作区会覆盖您的全局权限设置。"],
    ["Type / and select plan to have the agent generate a plan.", "输入 / 并选择 plan 让智能体生成计划。"],
    ["Worktrees are a git feature. This folder is shared as is.", "工作树是 Git 的一项功能。此文件夹按原样共享。"],
    ["Your session has expired. Please log back in to continue.", "您的会话已过期。请重新登录以继续。"],
    ["Your sign-in needs an update. Sign in again to use Voice.", "登录状态需要更新。请重新登录以使用语音功能。"],
    ["Accept an invitation to add the project to your sidebar.", "接受邀请，即可将项目添加到边栏。"],
    ["Attackers might be trying to steal your information from", "攻击者可能正试图从以下网站窃取你的信息："],
    ["Cannot revert a message sent while the agent was running", "无法还原智能体运行时发送的消息"],
    ["Clone current workspace into a new independent workspace", "将当前工作区克隆为新的独立工作区"],
    ["Configure allowed and denied URLs for browser actuation.", "配置允许和拒绝浏览器执行操作的 URL。"],
    ["Configure link opening and built-in browser preferences.", "配置链接打开方式和内置浏览器偏好设置。"],
    ["Core tools and knowledge required to develop for Android", "开发 Android 应用所需的核心工具与知识"],
    ["Enter your server hostname to continue to OAuth sign-in.", "请输入服务器主机名以继续进行 OAuth 登录。"],
    ["If your server requires an OAuth redirect URI, register:", "如果您的服务器需要 OAuth 重定向 URI，请注册："],
    ["Inline PDF preview is not available in this environment.", "内嵌 PDF 预览在此环境中不可用。"],
    ["Manage project folders, agent settings, and permissions.", "管理项目文件夹、智能体设置和权限。"],
    ["Microphone capture is not supported in this environment.", "当前环境不支持麦克风捕获。"],
    ["No project selected or project management not available.", "未选择项目或项目管理不可用。"],
    ["Permissions cannot be changed while the agent is running", "智能体正在运行时无法更改权限"],
    ["Plugin operations are not supported in this environment.", "此环境中不支持插件操作。"],
    ["Save rule to always allow executing actions on this URL?", "保存规则以始终允许对此 URL 执行操作？"],
    ["Scan the code to open this device in Remote Control, or ", "扫描二维码以在远程控制中打开此设备，或 "],
    ["Select a model using the model selector in the input box", "请使用输入框中的模型选择器选择模型"],
    ["The browser session restarted; earlier tabs were closed.", "浏览器会话已重启；之前的标签页已关闭。"],
    ["The main conversation's input isn't available right now.", "主对话的输入框目前不可用。"],
    ["The plugin marketplace is disabled by your organization.", "插件市场已被您的组织停用。"],
    ["This file type is not currently supported in remote mode", "远程模式下暂不支持此文件类型"],
    ["Trigger multiple response variants from the same prompt.", "使用同一提示词生成多个不同的回复。"],
    ["Type / and select plan to have the agent generate a plan", "输入 / 并选择 plan 让智能体生成计划"],
    ["We couldn't load your available plans. Please try again.", "无法加载您的可用方案。请重试。"],
    ["A comma-separated list like org-a, org-b, or * for all.", "以逗号分隔的列表，例如 org-a, org-b，或使用 * 表示全部。"],
    ["Access and clone GitHub repositories in remote projects", "在远程项目中访问和克隆 GitHub 代码库"],
    ["Added customizations are available in new conversations", "已添加的自定义项将在新对话中可用"],
    ["Added customizations are available on your next message", "已添加的自定义项将在下一条消息中可用"],
    ["Allow/deny agent command execution outside the sandbox.", "允许/拒绝智能体在沙箱外执行命令。"],
    ["Always Proceed - Trust the agent to do tasks end-to-end", "始终继续——信任智能体独立完成整个任务"],
    ["Automatically reproduce bugs, trace causes, test fixes.", "自动复现错误、追溯原因并测试修复方案。"],
    ["Could not determine the GitHub username for this token.", "无法确定此令牌对应的 GitHub 用户名。"],
    ["Curated sets of plugins for common workflows and roles.", "适用于常见工作流和角色的精选插件合集。"],
    ["Draft documents, emails, and notes that sound like you.", "起草符合您个人风格的文档、邮件和笔记。"],
    ["Include default customizations, such as default skills.", "包含默认自定义项，例如默认技能。"],
    ["Keybinding scheme for Antigravity shortcuts in VS Code.", "VS Code 中 Antigravity 快捷键的按键绑定方案。"],
    ["Manage your plan, credentials, and general preferences.", "管理您的方案、凭据和常规偏好设置。"],
    ["Scan the code to open this device in Remote Control, or", "扫描二维码以在远程控制中打开此设备，或"],
    ["The browser view is not available for this conversation", "此对话无法使用浏览器视图"],
    ["This project overrides your global permission settings.", "此项目会覆盖您的全局权限设置。"],
    ["This subagent was killed and can no longer be messaged.", "此子智能体已终止，无法再向其发送消息。"],
    ["Use Hydrogen for better quality with lower quota usage.", "改用 Hydrogen 可在更低配额消耗下获得更好质量。"],
    ["A Google Cloud project is required to use Antigravity.", "使用 Antigravity 需要 Google Cloud 项目。"],
    ["A few things to know, and a couple settings to review.", "请了解以下事项，并检查几项设置。"],
    ["AI may make mistakes. Double-check all generated code.", "AI 可能会出错，请仔细核对生成的代码。"],
    ["Allow full browser script execution without prompting.", "允许完整执行浏览器脚本，无需提示。"],
    ["Cannot start best-of-N mode while the agent is running", "智能体运行时无法启动 Best of N 模式"],
    ["Choose how much detail is shown during a conversation.", "选择在对话期间显示的详细程度。"],
    ["Choose which key sends a message in the chat composer.", "选择在对话输入框中用于发送消息的按键。"],
    ["Configure the maximum width of the conversation panel.", "配置对话面板的最大宽度。"],
    ["Configure voice mode and speech dictation preferences.", "配置语音模式和语音输入偏好设置。"],
    ["Describe your changes, or leave empty to auto-generate", "描述您的更改，或留空以自动生成"],
    ["Enter value (hidden after saving; multiline supported)", "输入值（保存后将隐藏；支持多行）"],
    ["It looks like you do not have a git repository opened.", "当前似乎未打开任何 Git 仓库。"],
    ["List SonarQube projects accessible to the current user", "列出当前用户可以访问的 SonarQube 项目"],
    ["Microphone access is blocked by your operating system.", "操作系统已阻止麦克风访问权限。"],
    ["No rate card for this model; showing comparable rates.", "暂无此模型的费率表；当前显示可比费率。"],
    ["Open Google Chrome on the machine running Antigravity.", "在运行 Antigravity 的计算机上打开 Google Chrome。"],
    ["Open to review and confirm before the agent continues.", "请打开查看并确认，以便智能体继续。"],
    ["Page was short enough to be read as a single document.", "该网页较短，已作为单个文档读取。"],
    ["Plugin configuration is missing a server URL variable.", "插件配置缺少服务器 URL 变量。"],
    ["Saved securely. Secret values are hidden after saving.", "已安全保存。保存后将隐藏密钥值。"],
    ["Sidebar after conversations are regrouped by workspace", "按工作区分组后的对话侧边栏"],
    ["Skills are instructions that extend what Agent can do.", "技能是用于扩展智能体能力的指令。"],
    ["The server is currently unable to handle this request.", "服务器目前无法处理此请求。"],
    ["There was an unexpected issue setting up your account.", "设置您的账号时出现意外问题。"],
    ["This project is associated with a different workspace.", "此项目关联了不同的工作区。"],
    ["URLs the agent can perform actions on via the browser.", "智能体可以通过浏览器执行操作的 URL。"],
    ["cumulative total for the conversation up to this point", "截至目前的对话累计总计"],
    ["for more information (this migration is experimental).", "了解更多信息（此迁移为实验性功能）。"],
    ["Add your API key or configuration to use this plugin.", "请添加您的 API 密钥或配置以使用此插件。"],
    ["Choose between the Default and Project 4K experience.", "在默认体验与 Project 4K 体验之间选择。"],
    ["Configure default behaviors, skills, and MCP servers.", "配置默认行为、Skill 和 MCP 服务器。"],
    ["Couldn't load your SSH hosts. You can still type one.", "无法加载 SSH 主机。你仍可手动输入。"],
    ["Creates a local automation that runs on this computer", "创建在此计算机上运行的本地自动化任务"],
    ["Credentials for one or more automations have expired.", "一个或多个自动化任务的凭据已过期。"],
    ["Curated collection of agent skills for science tasks.", "精选的科学任务智能体技能集。"],
    ["Daily voice dictation limit reached. Try again later.", "已达到每日语音听写上限。请稍后重试。"],
    ["Deploy and host your apps, sites, and their backends.", "部署和托管应用、网站及其后端。"],
    ["Discard changes (revert file to last committed state)", "放弃更改（将文件还原到上次提交的状态）"],
    ["Failed to load marketplace bundles. Please try again.", "未能加载插件市场组合包。请重试。"],
    ["Failed to load your customizations. Please try again.", "加载自定义项失败，请重试。"],
    ["Manage your conversations from the companion website.", "从配套网站管理您的对话。"],
    ["Modify permissions for file, terminal, and MCP tools.", "修改文件、终端和 MCP 工具的权限。"],
    ["Open the desktop app to review and allow this action.", "打开桌面应用以审阅并允许此操作。"],
    ["Search conversations, commands, settings, and code...", "搜索对话、命令、设置和代码…"],
    ["Server URL is too long. Enter a shorter https:// URL.", "服务器 URL 过长。请输入较短的 https:// URL。"],
    ["Terminal sandbox is not supported in this environment", "当前环境不支持终端沙箱"],
    ["The certificate is not issued by a trusted authority.", "此证书并非由受信任的颁发机构签发。"],
    ["The voice used in Voice mode. Powered by Gemini Live.", "语音模式中使用的语音。由 Gemini Live 提供支持。"],
    ["This option is disabled while strict mode is enabled.", "启用严格模式时此选项已禁用。"],
    ["You have a banked reset — use it now to restore 100%.", "您有储备重置，立即使用即可恢复至 100%。"],
    ["Ask about your code or any topic, get clear answers.", "围绕您的代码或任何主题提问，即可获得清晰解答。"],
    ["Configure external tools via Model Context Protocol.", "通过模型上下文协议配置外部工具。"],
    ["Connect an account so the agent can run automations.", "连接账号，让智能体能够运行自动化任务。"],
    ["Create a new workflow file in the current workspace.", "在当前工作区中创建新的工作流文件。"],
    ["Creating git worktree for the forked conversation...", "正在为 Fork 的对话创建 Git 工作树…"],
    ["Disabling or removing this bundle doesn't affect it.", "停用或移除此组合包不会影响该插件。"],
    ["Install the server first to see the available tools.", "请先安装服务器，再查看可用工具。"],
    ["Keyboard shortcuts for quick navigation and control.", "用于快速导航和控制的键盘快捷键。"],
    ["No apps connected yet. Connect one from Marketplace.", "尚未连接任何应用。请从插件市场连接应用。"],
    ["No environment variables saved for this project yet.", "尚未为此项目保存任何环境变量。"],
    ["Opens the New Conversation screen for this workspace", "打开此工作区的“新建对话”界面"],
    ["Research, writing, and everyday tasks, without code.", "适用于研究、写作与日常任务（不含代码工具）。"],
    ["Run until the specified goal is completely finished.", "持续运行，直到指定目标完全完成。"],
    ["Running processes are killed. This cannot be undone.", "系统会终止正在运行的进程。此操作无法撤销。"],
    ["Runs even when your computer is off. Schedules only.", "即使您的计算机已关机也能运行。仅支持定时触发。"],
    ["Save rule to always allow write access to this path?", "保存规则以始终允许写入此路径？"],
    ["The app needs both permissions to use your computer.", "该应用需要这两项权限才能使用您的电脑。"],
    ["The full developer experience with code and tooling.", "包含代码与开发工具的完整开发者体验。"],
    ["View archived in the sidebar (Display options menu).", "在边栏中查看已归档对话（显示选项菜单）。"],
    ["What did you like? Select any that apply (optional).", "您喜欢哪些方面？请选择所有符合项（可选）。"],
    ["readDir is not supported by the file system provider", "文件系统提供程序不支持 readDir"],
    ["Choose your preferred terminal and review policies.", "选择您偏好的终端和审查策略。"],
    ["Code search is only available for local workspaces.", "代码搜索仅适用于本地工作区。"],
    ["Configure hooks that run on agent lifecycle events.", "配置在智能体生命周期事件发生时运行的 Hook。"],
    ["Configure the websites the agent can visit or read.", "配置智能体可以访问或读取的网站。"],
    ["Custom models are only supported on Linux machines.", "自定义模型仅支持 Linux 机器。"],
    ["Enter your server URL to continue to OAuth sign-in.", "请输入服务器 URL 以继续进行 OAuth 登录。"],
    ["Exploring files, running commands, editing artifact", "正在探索文件、运行命令、编辑产物"],
    ["Image dimensions exceed the maximum transcode limit", "图片尺寸超出最大转码限制"],
    ["Keeps working in this workspace. Nothing is copied.", "继续在此工作区工作，不复制任何内容。"],
    ["Microphone access for this SSH host wasn't allowed.", "此 SSH 主机的麦克风访问权限未获允许。"],
    ["Modify permissions for 文件, terminal, and MCP tools.", "修改文件、终端和 MCP 工具的权限。"],
    ["Network error. Check your connection and try again.", "网络错误。请检查网络连接并重试。"],
    ["Prompt for approval before running browser scripts.", "运行浏览器脚本前提示进行批准。"],
    ["Quickly add and update imports with a tab keypress.", "按下 Tab 键快速添加和更新导入。"],
    ["Requesting a one-time administrator (UAC) elevation", "正在请求一次性管理员 (UAC) 提权"],
    ["Save rule to always allow read access to this path?", "保存规则以始终允许读取此路径？"],
    ["Search for MCP servers to add to your configuration", "搜索要添加到配置中的 MCP 服务器"],
    ["Stage and amend all changes into the current commit", "暂存所有更改并将其修正到当前提交中"],
    ["The original Gemini 4 model for advanced workflows.", "面向高级工作流的原版 Gemini 4 模型。"],
    ["Toggle this on to allow creating new pull requests.", "开启此开关即可允许创建新 Pull Request。"],
    ["Using the Antigravity Python SDK to build AI agents", "使用 Antigravity Python SDK 构建 AI 智能体"],
    ["Whether the agent asks you to review its documents.", "智能体是否请求您审核其生成的文档。"],
    ["Why are you opting out of auto-triggered Best-of-N?", "您为什么选择停用自动触发的 Best-of-N？"],
    ["You currently don't have any MCP Servers installed.", "您当前还没有安装任何 MCP 服务器。"],
    ["? This will remove it from your MCP configuration.", "？这将把它从您的 MCP 配置中移除。"],
    ["Aborted due to condition callback returning false.", "由于条件回调返回 false，操作已中止。"],
    ["Agent Decides - Assist the agent to complete tasks", "由智能体决定——协助智能体完成任务"],
    ["Allow sandboxed commands to make network requests.", "允许沙盒中的命令发起网络请求。"],
    ["Ask questions, report issues, and discuss features", "提问、报告问题和讨论功能"],
    ["Configure editor-specific behaviors and shortcuts.", "配置编辑器特有的行为和快捷键。"],
    ["Configure the default width of markdown artifacts.", "配置 Markdown 产物的默认宽度。"],
    ["Create a project whose conversations run remotely.", "创建对话在远程运行的项目。"],
    ["Custom agents are not available in Best of N mode.", "Best of N 模式下暂不支持自定义智能体。"],
    ["Deleted environment variables cannot be recovered.", "环境变量删除后无法恢复。"],
    ["Enter always submits. This adds a second shortcut.", "Enter 键始终用于提交。这会添加第二个快捷键。"],
    ["Error: No artifact URI provided in URL parameters.", "错误：URL 参数中未提供产物 URI。"],
    ["GitHub API rate limit exceeded. Try again shortly.", "GitHub API 请求频率超出限制。请稍后重试。"],
    ["Model cannot be changed while the agent is running", "智能体运行期间无法更换模型"],
    ["No cookies found for the selected sites in Chrome.", "在 Chrome 中未找到所选网站的 Cookie。"],
    ["No license available for this project and location", "此项目和位置没有可用的许可"],
    ["No organization-approved MCP servers are available", "暂无经组织批准的可用 MCP 服务器"],
    ["No workspaces found. Switch locations to continue.", "未找到任何工作区。请切换位置以继续。"],
    ["Opens the New Conversation screen for this project", "打开此项目的“新建对话”界面"],
    ["Paste a single KEY=VALUE line or fill fields below", "粘贴单行 KEY=VALUE，或填写下方字段"],
    ["Save rule to always allow access to this resource?", "保存规则以始终允许访问此资源？"],
    ["Service temporarily unavailable. Please try again.", "服务暂时不可用。请重试。"],
    ["This request requires approval in the desktop app.", "此请求需要在桌面应用中批准。"],
    ["URLs the agent can read or open in this workspace.", "智能体在此工作区中可读取或打开的 URL。"],
    ["What quota or feature is being incorrectly limited", "哪项配额或功能受到了错误限制"],
    ["Whether it never connects or is intermittent/flaky", "是完全无法连接，还是连接不稳定/时断时续"],
    ["You can open its conversations when it reconnects.", "待其重新连接后，您即可打开其中的对话。"],
    ["App identity check is taking longer than expected", "应用身份检查耗时超出预期"],
    ["App permissions were reset. Every app asks again.", "应用权限已被重置。每个应用将重新进行询问。"],
    ["Applies to /btw and messages sent after this turn", "适用于 /btw 和此轮次之后发送的消息"],
    ["Connect an account so the agent can use this app.", "请连接账号，以便智能体使用此应用。"],
    ["Creating workspace for the forked conversation...", "正在为派生对话创建工作区..."],
    ["Dev mode: Localhost server automatically detected", "开发模式：已自动检测到 localhost 服务器"],
    ["Disabled until you review and enable this plugin.", "此插件已停用，需经您审查并启用后才能使用。"],
    ["Disabled. Open Details to finish setup or enable.", "已停用。请打开“详情”以完成设置或启用。"],
    ["Display and preserve intermediate thinking steps.", "显示并保留中间思考步骤。"],
    ["Enable the app in System Settings, or drag it in.", "在“系统设置”中启用该应用，或将其拖入列表中。"],
    ["Enter your server hostname to connect an account.", "请输入服务器主机名以连接账号。"],
    ["Find skills, agents, and more in the Marketplace.", "在插件市场中查找 Skill、智能体等更多内容。"],
    ["For Antigravity Business consumption options, see", "有关 Antigravity Business 的用量选项，请参阅"],
    ["Hand off a feature and come back to working code.", "将功能开发交给智能体，回来即可获得可运行的代码。"],
    ["New standalone conversation, outside of projects.", "新建独立对话，不属于任何项目。"],
    ["No keyboard shortcuts found matching your filter.", "未找到符合筛选条件的键盘快捷键。"],
    ["Paths the agent can modify inside this workspace.", "智能体在此工作区中可修改的路径。"],
    ["Remove or retry failed attachments before sending", "发送前请移除上传失败的附件或重试"],
    ["Server URL must use the default HTTPS port (443).", "服务器 URL 必须使用默认 HTTPS 端口 (443)。"],
    ["Settings for conversations outside of workspaces.", "工作区外对话的设置。"],
    ["The agent was prevented from accessing some sites", "智能体被禁止访问某些网站"],
    ["The server returned no conversation to fork into.", "服务器未返回可用于 Fork 的对话。"],
    ["This conversation isn't available here right now.", "此对话目前在此处不可用。"],
    ["This removes it from your remote personal skills.", "此操作会将其从您的远程个人 Skill 中移除。"],
    ["This site’s server IP address could not be found.", "找不到此网站的服务器 IP 地址。"],
    ["Timed out waiting for the update to be installed.", "等待安装更新超时。"],
    ["Toggle this on to enable read access on contents.", "开启此开关即可启用内容的读取权限。"],
    ["Updates also apply automatically on next restart.", "更新也会在下次重启时自动应用。"],
    ["Use Antigravity through your Gemini subscription.", "通过 Gemini 订阅使用 Antigravity。"],
    ["View archived in the sidebar (Customize Sidebar).", "在边栏中查看已归档对话（自定义边栏）。"],
    ["Added plugins are available in new conversations", "已添加的插件将在新对话中可用"],
    ["Added plugins are available on your next message", "已添加的插件将在您的下一条消息中可用"],
    ["Browser tools are not available in this session.", "浏览器工具在此会话中不可用。"],
    ["Cannot revert a message that is still being sent", "无法还原仍在发送中的消息"],
    ["Choose where links open by default when clicked.", "选择点击链接时默认在何处打开。"],
    ["Couldn't generate a new pairing code. Try again.", "未能生成新的配对码，请重试。"],
    ["Creating worktree for the forked conversation...", "正在为 Fork 对话创建工作树…"],
    ["Credentials are only sent to the domains listed.", "凭据仅发送至所列域名。"],
    ["Display and preserve intermediate thinking steps", "显示并保留中间思考步骤"],
    ["Error starting sign-in: this host can't start it", "发起登录时出错：此主机无法发起登录"],
    ["Failed to resolve permissions. Please try again.", "未能解析权限。请重试。"],
    ["Files modified by the agent in this conversation", "智能体在此对话中修改的文件"],
    ["Import feature is not available in this context.", "当前上下文中无法使用导入功能。"],
    ["Include default plugins, such as default skills.", "包含默认插件，例如默认 Skill。"],
    ["Keeps working in this folder. Nothing is copied.", "继续在此文件夹中工作。不会复制任何内容。"],
    ["Manage workspace agent settings and permissions.", "管理工作区智能体设置和权限。"],
    ["No MCP servers yet. Use Add to browse the store.", "暂无 MCP 服务器。请使用“添加”浏览商店。"],
    ["No projects found. Switch locations to continue.", "未找到任何项目。请切换位置以继续。"],
    ["Please fill out all required values to continue.", "请填写所有必填值以继续。"],
    ["Plugin configuration is missing an allowed host.", "插件配置缺少允许的主机。"],
    ["Press Enter to send, Shift+Enter for a new line.", "按 Enter 键发送，按 Shift+Enter 换行。"],
    ["Queued messages updated before reorder completed", "顺序调整完成前，排队消息已更新"],
    ["Register this redirect URI on your OAuth client:", "请在您的 OAuth 客户端上注册此重定向 URI："],
    ["Require review for all browser script execution.", "所有浏览器脚本执行都需要审查。"],
    ["Run terminal commands with sandbox restrictions.", "在沙盒限制环境中运行终端命令。"],
    ["Server did not return a valid authorization URL.", "服务器未返回有效的授权 URL。"],
    ["Services this plugin connects to on your behalf.", "此插件代表您连接的服务。"],
    ["Subagent stopped with an error before finishing.", "子智能体在完成前因错误而停止。"],
    ["Suggested sending termination request to command", "已建议向命令发送终止请求"],
    ["The certificate has expired or is not yet valid.", "此证书已过期或尚未生效。"],
    ["The precursor to Helium for speed and efficiency", "Helium 的前代模型，兼顾速度与效率"],
    ["There may be agents or background tasks running.", "可能仍有智能体或后台任务正在运行。"],
    ["These come with the plugin and can't be revoked.", "这些权限随插件附带，无法撤销。"],
    ["This undo action will not make any code changes.", "此撤销操作不会进行任何代码更改。"],
    ["This will remove it from your MCP configuration.", "此操作会将其从您的 MCP 配置中移除。"],
    ["URLs the agent can actuate on in this workspace.", "智能体在此工作区中可执行操作的 URL。"],
    ["URLs the agent can actuate on using the browser.", "智能体可通过浏览器执行操作的 URL。"],
    ["Unverified signature (may be unsigned or ad-hoc)", "签名未经验证（可能未签名或使用了临时签名）"],
    ["Usage past limits draws from prepaid AI credits.", "超出限额的用量将从预付 AI 点数中扣除。"],
    ["Uses your local files and tools. Schedules only.", "使用您的本地文件和工具。仅支持定时触发。"],
    ["Your connection to this site is not fully secure", "您与此网站之间建立的连接并非完全安全"],
    ["Your models and quota now reflect your new plan.", "您的模型和配额现已按新方案更新。"],
    ["Absolute path to the Chrome/Chromium executable", "Chrome 可执行文件的绝对路径"],
    ["Agent will always ask to review in strict mode.", "严格模式下，智能体始终会请求你审核。"],
    ["Allow a one-time administrator (UAC) elevation?", "允许一次性管理员 (UAC) 提权？"],
    ["Allow running this command outside the sandbox?", "允许在沙盒外运行此命令？"],
    ["Are you sure you want to delete this hook card?", "确定要删除此 Hook 卡片吗？"],
    ["Commands the agent can run outside the sandbox.", "智能体可在沙盒外运行的命令。"],
    ["Configure allowed commands outside the sandbox.", "配置允许在沙箱外执行的命令。"],
    ["Connect GitHub: Run gh auth login in a terminal", "连接 GitHub：请在终端中运行 gh auth login"],
    ["Could not scan local configurations. Try again.", "无法扫描本地配置。请重试。"],
    ["Curated collection of agent skills for science.", "为科学领域精心挑选的智能体技能集合。"],
    ["Disabled. Open the plugin page to finish setup.", "已停用。请打开插件页面以完成设置。"],
    ["Failed to update permissions. Please try again.", "未能更新权限。请重试。"],
    ["How this feature would help you and other users", "此功能将如何为您和其他用户提供帮助"],
    ["Modify permissions for file and terminal tools.", "修改文件和终端工具的权限。"],
    ["No agent client available to start conversation", "没有可用于启动对话的智能体客户端"],
    ["Paths the agent can read inside this workspace.", "智能体在此工作区中可读取的路径。"],
    ["Press Ctrl+Enter to send, Enter for a new line.", "按 Ctrl+Enter 发送，按 Enter 键换行。"],
    ["Project 4K interface without developer tooling.", "专为非开发工具场景设计的 Project 4K 极简界面。"],
    ["Rejected sending termination request to command", "已拒绝向命令发送终止请求"],
    ["Resuming this chat's environment to load media.", "正在恢复此对话的环境以加载媒体。"],
    ["Save rule to always allow running this command?", "保存规则以始终允许运行此命令？"],
    ["Search conversations, commands, and settings...", "搜索对话、命令和设置…"],
    ["Select light, dark, or inherit system settings.", "选择浅色、深色或继承系统设置。"],
    ["Settings for conversations outside of projects.", "项目外对话的设置。"],
    ["Start fresh or import settings from another IDE", "全新开始或从其他 IDE 导入设置"],
    ["Timed out waiting for commit message generation", "等待生成提交消息时超时"],
    ["URLs the agent can read or open in the browser.", "智能体可以在浏览器中读取或打开的 URL。"],
    ["What was off? Select any that apply (optional).", "哪里出了问题？请选择所有符合项（可选）。"],
    ["Whatever the voice-engine-addr flag serves you.", "使用由 voice-engine-addr 参数提供的语音引擎。"],
    ["Your AI credits balance is too low to continue.", "您的 AI 点数余额不足，无法继续。"],
    ["(Optional) Tell us more or type your reason...", "（可选）请详细说明或输入您的原因…"],
    ["Automations do not inherit Global Permissions.", "自动化任务不继承全局权限。"],
    ["Cannot revert messages with file diff comments", "无法还原包含文件差异评论的消息"],
    ["Change VCS in General settings, under Advanced", "在“常规”设置的“高级”部分更改版本控制系统"],
    ["Check availability, schedule events, and RSVP.", "查看空闲时间、安排活动并回复活动邀请。"],
    ["Close split view and go to forked conversation", "关闭分屏视图并转到 Fork 后的对话"],
    ["Configure allowed and denied URLs for reading.", "配置允许和拒绝读取的 URL。"],
    ["Continue conversation in the current workspace", "在当前工作区继续对话"],
    ["Controls permissions for remote conversations.", "控制远程对话的权限。"],
    ["Create a project on this computer or remotely.", "在此计算机上或远程创建项目。"],
    ["Display language for the application interface", "应用界面的显示语言"],
    ["Encountered an error while running the plugin.", "运行插件时出错。"],
    ["Failed to load more plugins. Please try again.", "未能加载更多插件。请重试。"],
    ["Failed to load your plugins. Please try again.", "未能加载您的插件。请重试。"],
    ["Higher usage limits, billed through Google One", "更高用量限额，通过 Google One 结算"],
    ["Hook commands could not be loaded for preview.", "无法加载 Hook 命令以供预览。"],
    ["Inspecting documentation, config, or issues...", "正在检查文档、配置或问题…"],
    ["Manage project agent settings and permissions.", "管理项目智能体设置和权限。"],
    ["No network secrets saved for this project yet.", "尚未为此项目保存任何网络密钥。"],
    ["No sign-in required. This app is ready to use.", "无需登录。此应用已就绪，可以使用。"],
    ["No sites have cookies in the built-in browser.", "内置浏览器中没有任何网站的 Cookie。"],
    ["Press Cmd+Enter to send, Enter for a new line.", "按 Cmd+Enter 发送，按 Enter 键换行。"],
    ["Save rule to always allow using this MCP tool?", "保存规则以始终允许使用此 MCP 工具？"],
    ["Search, read, draft, and send emails in Gmail.", "在 Gmail 中搜索、阅读、起草和发送邮件。"],
    ["Show AI autocomplete suggestions in the editor", "在编辑器中显示 AI 自动补全建议"],
    ["The suggested plugin isn't in the marketplace.", "推荐的插件不在插件市场中。"],
    ["This conversation is in a different workspace.", "此对话位于不同的工作区。"],
    ["This link wants to open an app on your device.", "此链接想要打开您设备上的应用。"],
    ["This workspace isn't available here right now.", "此工作区目前在此处不可用。"],
    ["You are subscribed to the best Google AI plan.", "您已订阅最高级别的 Google AI 方案。"],
    ["You can close this tab and return to your IDE.", "您可以关闭此标签页并返回您的 IDE。"],
    ["Your changes were not saved. Please try again.", "更改未保存。请重试。"],
    ["? This removes it from your config directory.", "？这会将它从您的配置目录中移除。"],
    ["Add an optional message, ⏎ to submit comments", "添加可选消息，按 ⏎ 键提交评论"],
    ["Add the app in System Settings and enable it.", "在“系统设置”中添加并启用该应用。"],
    ["Any error messages seen when trying to log in", "尝试登录时看到的任何错误消息"],
    ["Are you sure you want to delete the workspace", "确定要删除工作区"],
    ["Are you sure you want to delete this handler?", "确定要删除此处理程序吗？"],
    ["Ask the agent to diagnose and fix this server", "让智能体诊断并修复此服务器"],
    ["Cannot revert messages with artifact comments", "无法还原包含产物评论的消息"],
    ["Choose the experience that fits how you work.", "选择适合您工作方式的体验模式。"],
    ["Controls permissions for cloud conversations.", "控制云端对话的权限。"],
    ["Describe the feature you would like to see...", "请描述您希望看到的功能…"],
    ["Image rendering blocked (strict mode enabled)", "图片渲染已阻止（已启用严格模式）"],
    ["Message subagent, @ to mention, / for actions", "向子智能体发送消息，@ 可提及，/ 可执行操作"],
    ["No sites have cookies in this Chrome profile.", "此 Chrome 配置文件中没有任何网站的 Cookie。"],
    ["Staged index changes and working tree changes", "已暂存的索引更改和工作树更改"],
    ["The models of this machine are still loading.", "此机器的模型仍在加载中。"],
    ["The page shows here once the agent opens one.", "智能体打开网页后，页面会显示在此处。"],
    ["The server could not find the requested page.", "服务器无法找到请求的网页。"],
    ["This client was started with no custom flags.", "此客户端启动时没有任何自定义标志。"],
    ["This option is disabled by your organization.", "此选项已被您所在的组织禁用。"],
    ["This setting is managed by your organization.", "此设置由您所在的组织管理。"],
    ["This site cannot provide a secure connection.", "此网站无法提供安全连接。"],
    ["Too many requests, please try again in a bit!", "请求次数过多，请稍后重试。"],
    ["What did you like about this call? (optional)", "您喜欢此通话的哪些方面？（可选）"],
    ["Workspaces are not available for this project", "工作区不适用于此项目"],
    ["to ask for content changes for legal reasons.", "申请出于法律原因的内容变更。"],
    ["Agent needs permission to execute JavaScript", "智能体需要权限才能执行 JavaScript"],
    ["Amend staged changes into the current commit", "将已暂存的更改修正到当前提交中"],
    ["Choose which agents to show in your sidebar.", "选择要在边栏中显示的智能体。"],
    ["Collaborate with the agent to complete tasks", "与智能体协作完成任务"],
    ["Conversation copied as Markdown to clipboard", "已将对话以 Markdown 格式复制到剪贴板"],
    ["Enter your server URL to connect an account.", "请输入服务器 URL 以连接账号。"],
    ["Error sending termination request to command", "向命令发送终止请求时出错"],
    ["For most deep reasoning and complex problems", "适用于大多数深度推理与复杂问题"],
    ["Here's how you and your agents work together", "以下是您与智能体的协作方式"],
    ["Its conversations appear when it reconnects.", "其对话会在重新连接后显示。"],
    ["Microphone blocked in browser site settings.", "浏览器网站设置中已阻止麦克风。"],
    ["Please list the steps to reproduce the issue", "请列出重现该问题的步骤"],
    ["Preview is not available for this file type.", "无法预览此文件类型。"],
    ["Quickly add and update imports with Tab key.", "按下 Tab 键快速添加和更新导入。"],
    ["Remove this conversation from its workspace?", "要从其工作区中移除此对话吗？"],
    ["Requesting your permission to download from:", "请求您授权从以下网站下载："],
    ["Search conversations (by name or Cascade ID)", "搜索对话（按名称或 Cascade ID）"],
    ["Select text in the artifact to add a comment", "在产物中选择文本即可添加评论"],
    ["Set up or change a remote automation in chat", "在对话中设置或更改远程自动化任务"],
    ["Some non-image binary content was truncated.", "部分非图片二进制内容已截断。"],
    ["Stored and mounted in your cloud environment", "存储并挂载到你的云端环境中"],
    ["Subagent is blocked and needs your decision.", "子智能体已被阻止，需要您做出决定。"],
    ["The agent has encountered an internal error.", "智能体遇到内部错误。"],
    ["This project isn't available here right now.", "此项目目前在此处不可用。"],
    ["This setting is turned off for your account.", "您的账号已关闭此设置。"],
    ["Toggle this on to allow creating new issues.", "开启此开关即可允许创建新 Issue。"],
    ["Trouble signing in? Enter authorization code", "登录遇到问题？输入授权码"],
    ["Voice dictation timed out. Please try again.", "语音听写已超时。请重试。"],
    ["Waiting for attachments to finish uploading…", "正在等待附件上传完成…"],
    ["Whether to use AI credits for model requests", "是否使用 AI 点数发起模型请求"],
    ["Worktrees are available for Git repositories", "工作树适用于 Git 代码库"],
    ["Worktrees are not available for this project", "工作树不适用于此项目"],
    ["% of the customization budget is available.", "% 的自定义预算可用。"],
    ["A remote device connected to this computer.", "有一台远程设备已连接到此计算机。"],
    ["Added plugins sync with Antigravity remote.", "已添加的插件会与 Antigravity 远程版同步。"],
    ["Allow the browser agent to download a file?", "允许浏览器智能体下载文件？"],
    ["Are you sure you want to reload the window?", "确定要重新加载窗口吗？"],
    ["Configure the browser subagent. It requires", "配置浏览器子智能体。它需要"],
    ["Configure when follow-up messages are sent.", "配置何时发送后续消息。"],
    ["Connected Google Drive and GitHub resources", "已关联的 Google 云端硬盘与 GitHub 资源"],
    ["Conversation is not open in this Hub window", "此对话未在当前主窗口中打开"],
    ["Couldn't prepare a pairing code. Try again.", "未能准备配对码，请重试。"],
    ["Dismiss conversation open elsewhere warning", "关闭对话已在其他应用中打开的警告"],
    ["Enter a valid URL that starts with https://", "请输入以 https:// 开头的有效 URL"],
    ["Failed to delete API key. Please try again.", "未能删除 API 密钥。请重试。"],
    ["Failed to submit comment. Please try again.", "未能提交评论。请重试。"],
    ["File name cannot contain control characters", "文件名不能包含控制字符"],
    ["For speed and efficiency in execution tasks", "适用于强调速度与效率的执行任务"],
    ["Google3 projects are deprecated. Learn more", "Google3 项目已弃用。了解详情"],
    ["Manage fine-grained permissions for GitHub.", "管理 GitHub 的精细权限。"],
    ["No active terminals. Click + to create one.", "暂无活动终端。点击 + 创建一个。"],
    ["No customizations found for this workspace.", "此工作区没有找到自定义内容。"],
    ["Paused. Resume it to schedule the next run.", "已暂停。恢复即可安排下次运行。"],
    ["Relaunch the app to apply Screen Recording.", "重新启动应用以使“屏幕录制”权限生效。"],
    ["Save rule to always allow reading this URL?", "保存规则以始终允许读取此 URL？"],
    ["Search conversations, commands, and code...", "搜索对话、命令和代码…"],
    ["The certificate is not valid for this site.", "此证书对此网站无效。"],
    ["This page wants to connect to a serial port", "此页面请求连接到串口"],
    ["This project was created for an automation.", "此项目是为自动化任务创建的。"],
    ["This removes it from your config directory.", "此操作会将其从您的配置目录中移除。"],
    ["Work with local agents from another device.", "从其他设备使用本地智能体。"],
    ["Your quota for this model has been reached.", "您使用此模型的配额已用完。"],
    ["broadcast Go Live, Click to run live server", "广播 Go Live，点击运行实时服务器"],
    ["to back up your data and run the migration.", "备份数据并运行迁移。"],
    ["A workspace with this name already exists.", "已存在使用此名称的工作区。"],
    ["Antigravity would like to use the browser.", "Antigravity 想要使用浏览器。"],
    ["App permissions are unavailable right now.", "应用权限当前不可用。"],
    ["Approximate; may start a few minutes later", "大致时间；可能会晚几分钟启动"],
    ["Confirmation required to execute this step", "需要确认才能执行此步骤"],
    ["Enable this plugin to manage its accounts.", "请启用此插件以管理其账号。"],
    ["Failed to create folder. Please try again.", "未能创建文件夹。请重试。"],
    ["Failed to delete plugin. Please try again.", "未能删除插件。请重试。"],
    ["Failed to inspect license for this project", "未能检查此项目的许可"],
    ["Failed to parse settings. Fix and restart.", "解析设置失败。请修复并重启。"],
    ["Failed to reset API key. Please try again.", "未能重置 API 密钥。请重试。"],
    ["Failed to set permissions for conversation", "未能设置对话权限"],
    ["Failed to toggle plugin. Please try again.", "未能启用或停用插件。请重试。"],
    ["Failed to validate the saved GitHub token.", "未能验证已保存的 GitHub 令牌。"],
    ["Folder no longer exists or is unavailable.", "文件夹不再存在或不可用。"],
    ["Generating workspace name took > 7 seconds", "生成工作区名称耗时超过 7 秒"],
    ["Hook will trigger if any tool is executed.", "执行任何工具时都会触发 Hook。"],
    ["Input device for voice mode and dictation.", "用于语音模式和听写的输入设备。"],
    ["MCP config file already exists. Try again.", "MCP 配置文件已存在。请重试。"],
    ["No global environment variables saved yet.", "尚未保存任何全局环境变量。"],
    ["No remote devices are currently connected.", "当前没有已连接的远程设备。"],
    ["Pay-as-you-go selection is not configured.", "未配置随用随付选择功能。"],
    ["Refreshed credentials for all automations.", "已刷新所有自动化任务的凭据。"],
    ["Remove this conversation from its project?", "要从其项目中移除此对话吗？"],
    ["Search, upload, download, and share files.", "搜索、上传、下载和共享文件。"],
    ["Show suggestions when typing in the editor", "在编辑器中输入时显示建议"],
    ["This host cannot create a workspace there.", "此主机无法在该位置创建工作区。"],
    ["This page wants to connect to a HID device", "此页面请求连接到 HID 设备"],
    ["This page wants to connect to a USB device", "此页面请求连接到 USB 设备"],
    ["Visited URLs and autocomplete suggestions.", "访问过的 URL 和自动补全建议。"],
    ["Yes, and always allow in this conversation", "是，并在此对话中始终允许"],
    ["Your connection to this site is not secure", "您与此网站之间建立的连接不安全"],
    ["Allow Tab to access .gitignore exclusions", "Tab 键访问 .gitignore 排除文件"],
    ["Already answered — nothing was performed.", "已回答，未执行任何操作。"],
    ["Ask anything, @ to mention, / for actions", "随时提问，@ 可提及，/ 可执行操作"],
    ["Cannot revert messages with file comments", "无法还原包含文件评论的消息"],
    ["Clone did not return a valid folder path.", "克隆操作未返回有效的文件夹路径。"],
    ["Could not apply the selected permissions.", "无法应用所选权限。"],
    ["Couldn't set permissions for conversation", "无法设置对话权限"],
    ["Credential expired. Click to refresh TDAT", "凭据已过期。点击刷新 TDAT"],
    ["Exit side-by-side mode and restore layout", "退出并排模式并恢复布局"],
    ["Failed to load plugins. Please try again.", "未能加载插件。请重试。"],
    ["Failed to save API key. Please try again.", "未能保存 API 密钥。请重试。"],
    ["Finish onboarding to start using the IDE.", "完成入门设置后即可开始使用 IDE。"],
    ["Fires when the execution loop terminates.", "在执行循环终止时触发。"],
    ["Generating worktree name took > 7 seconds", "生成工作树名称耗时超过 7 秒"],
    ["Interrupt the agent and send immediately.", "打断智能体并立即发送。"],
    ["Its workspaces appear when it reconnects.", "其工作区会在重新连接后显示。"],
    ["Missing a repository? Configure on GitHub", "缺少代码库？前往 GitHub 配置"],
    ["No internet. Agent features may not work.", "无网络连接。智能体功能可能无法正常使用。"],
    ["No mic audio detected. Switch microphone.", "未检测到麦克风音频。请切换麦克风。"],
    ["Organization prepaid AI credits are empty", "组织预付 AI 点数已用完"],
    ["Re-upload the folder if you want it back.", "如需恢复，请重新上传该文件夹。"],
    ["Restores workspace and chat to this point", "将工作区和聊天恢复到此时的状态"],
    ["Sign in to finish setting up this plugin.", "请登录以完成此插件的设置。"],
    ["The agent will frequently ask for review.", "智能体会频繁请求审查。"],
    ["This skill is installed in your workspace", "此技能已安装在当前工作区中"],
    ["Type a voice variant name, such as rev27.", "输入语音变体名称，例如 rev27。"],
    ["Type absolute path or navigate folders...", "输入绝对路径或浏览文件夹…"],
    ["Unarchive the main conversation to insert", "取消归档主对话即可插入"],
    ["Voice dictation failed. Please try again.", "语音听写失败。请重试。"],
    ["Waiting for response... (Esc to minimize)", "正在等待响应…（按 Esc 键最小化）"],
    ["Your 5-hour usage limit has been reached.", "您已达到 5 小时用量限额。"],
    ["Your quota for this model is running low.", "您使用此模型的配额即将用完。"],
    ["projectManagementService is not available", "项目管理服务当前不可用"],
    ["A project with this name already exists.", "已存在同名项目。"],
    ["Add Terminal Selection or Output to Chat", "将终端所选内容或输出添加到对话"],
    ["Added plugins sync with Antigravity app.", "已添加的插件会与 Antigravity 应用同步。"],
    ["Agent execution terminated due to error.", "智能体因错误终止执行。"],
    ["Applies to messages sent after this turn", "适用于此轮次之后发送的消息"],
    ["Attaching logs requires an email address", "附加日志需要提供电子邮件地址"],
    ["Changes plugins can make without asking.", "插件无需询问即可进行的更改。"],
    ["Commands and files these agents can use.", "这些智能体可使用的命令和文件。"],
    ["Configure AI models and view your quota.", "配置 AI 模型并查看配额。"],
    ["Controls the actions the agent can take.", "控制智能体可以执行的操作。"],
    ["Could not determine MCP config file path", "无法确定 MCP 配置文件路径"],
    ["Couldn't clear browsing data. Try again.", "无法清除浏览数据。请重试。"],
    ["Couldn't load older messages. Try again.", "无法加载较早的消息。请重试。"],
    ["Couldn't trust these folders. Try again.", "无法信任这些文件夹。请重试。"],
    ["Creating projects for your conversations", "正在为您的对话创建项目"],
    ["Enter a URL (e.g. http://localhost:8080)", "输入网址（例如 http://localhost:8080）"],
    ["Explore other marketplace customizations", "探索更多应用市场自定义内容"],
    ["Failed to load bundle. Please try again.", "未能加载组合包。请重试。"],
    ["File exceeds 512 KB table preview limit.", "文件大小超过 512 KB 的表格预览上限。"],
    ["Limited usage, billed through Google One", "用量有限，通过 Google One 结算"],
    ["Manage workspace resources and settings.", "管理工作区资源和设置。"],
    ["Multi-conversation view is not available", "多对话视图不可用"],
    ["No KEY=VALUE entries found in .env text.", "在 .env 文本中未找到任何 KEY=VALUE 条目。"],
    ["No plugins available in the marketplace.", "插件市场中暂无可用插件。"],
    ["Only this conversation uses this preset.", "仅此对话使用此预设。"],
    ["Organization Allowed Domains (Read-Only)", "组织允许的域名（只读）"],
    ["Requesting your permission to open site:", "请求您授权打开网站："],
    ["Scheduled run is waiting for your input.", "定时运行正在等待您的输入。"],
    ["Started during the subagent conversation", "在子智能体对话期间发起"],
    ["Take a moment to review, then try again.", "请先查看，然后再试。"],
    ["Terminal commands the agent can execute.", "智能体可执行的终端命令。"],
    ["The agent will never request for review.", "智能体绝不会请求审查。"],
    ["This page is excluded from computer view", "此页面已从电脑视图中排除"],
    ["Trusting applies from your next message.", "信任设置将从您的下一条消息起生效。"],
    ["Uncommitted changes in working directory", "工作目录中有未提交的更改"],
    ["Waiting for computer app access approval", "等待计算机应用访问审批"],
    ["A password or secure field is on screen", "屏幕上包含密码或安全字段"],
    ["Banked resets cannot be used right now.", "当前无法使用储备重置。"],
    ["Block all browser JavaScript execution.", "阻止所有浏览器 JavaScript 执行。"],
    ["Cancel Questionnaire and Stop the Agent", "取消问卷并停止智能体"],
    ["Cancel questionnaire and stop the agent", "取消问卷并停止智能体"],
    ["Could not load the app view. Try again.", "无法加载应用视图。请重试。"],
    ["Couldn't trust this project. Try again.", "无法信任此项目。请重试。"],
    ["E.g. locations/global/workforcePools...", "例如：locations/global/workforcePools..."],
    ["Each header name can be used only once.", "每个标头名称只能使用一次。"],
    ["Explain and Fix in Current Conversation", "在当前对话中解释并修复"],
    ["Failed to upload HTML artifact to Drive", "未能将 HTML 产物上传到 Drive"],
    ["Files and resources in cloud workspaces", "云工作区中的文件与资源"],
    ["GCP Project ID for enterprise features.", "适用于企业级功能的 GCP 项目 ID。"],
    ["Getting started with Google Antigravity", "开始使用 Google Antigravity"],
    ["Its projects appear when it reconnects.", "其项目会在重新连接后显示。"],
    ["Local permissions have higher priority.", "本地权限优先级更高。"],
    ["Manually customize individual settings.", "手动自定义各项设置。"],
    ["No connectors available in this project", "此项目中暂无可用的连接器"],
    ["Other credentials stay on this machine.", "其他凭据保留在本机。"],
    ["Paste the code shown after you sign in.", "请粘贴登录后显示的授权码。"],
    ["Plan carefully before executing a task.", "执行任务前先仔细规划。"],
    ["Requesting your permission in Terminal:", "请求您在终端中授权："],
    ["Requesting your permission to open URL:", "请求您授权打开 URL："],
    ["Rules help guide the behavior of Agent.", "规则用于指导智能体的行为。"],
    ["Security agent decides if commands run.", "由安全智能体决定是否运行命令。"],
    ["Telemetry is off for all conversations.", "所有对话的遥测均已关闭。"],
    ["Telemetry is off for this conversation.", "此对话的遥测已关闭。"],
    ["The remote shared a link for this push.", "远程仓库为此推送分享了一个链接。"],
    ["This app is excluded from computer view", "此应用已从电脑视图中排除"],
    ["Type a message or attach a file to send", "输入消息或附加文件即可发送"],
    ["You can always change this in Settings.", "您随时可以在“设置”中更改此设置。"],
    ["A group with this name already exists.", "已存在同名分组。"],
    ["Allow microphone access to start Voice", "允许访问麦克风即可开启语音功能"],
    ["Allow/deny specific terminal commands.", "允许/拒绝特定终端命令。"],
    ["At least one allowed host is required.", "必须提供至少一个允许的主机。"],
    ["Choose where terminal sessions appear.", "选择终端会话的显示位置。"],
    ["Couldn’t read that element. Try again.", "无法读取该元素。请重试。"],
    ["Describe your auth or billing issue...", "请描述您的身份验证或结算问题…"],
    ["Each plugin can be managed on its own.", "每个插件都可以单独管理。"],
    ["Enter a prompt for the agent to run...", "请输入供智能体运行的提示词…"],
    ["Failed to return conversation to Inbox", "未能将对话移回收件箱"],
    ["Google Drive integration not available", "Google 云端硬盘集成不可用"],
    ["Hey there, what should we build today?", "您好！今天想构建什么？"],
    ["Manage project resources and settings.", "管理项目资源和设置。"],
    ["Manage workspace folders and settings.", "管理工作区文件夹和设置。"],
    ["Microphone blocked in system settings.", "系统设置中已阻止麦克风。"],
    ["No (tell the agent what to do instead)", "否（告诉智能体改做什么）"],
    ["No content available for this resource", "此资源暂无可用内容"],
    ["Organization MCP Allowlist (Read-Only)", "组织 MCP 允许列表（只读）"],
    ["Paste secret key (hidden after saving)", "粘贴密钥（保存后将隐藏）"],
    ["Pricing is based on public API pricing", "费用基于公开 API 定价"],
    ["Run all commands without restrictions.", "无限制运行所有命令。"],
    ["Sending termination request to command", "正在向命令发送终止请求"],
    ["Start a conversation to open this view", "发起对话以打开此视图"],
    ["Started from the subagent conversation", "从子智能体对话发起"],
    ["Switched to authorization code sign-in", "已切换到授权码登录"],
    ["Then create the project in its window.", "然后在其窗口中创建项目。"],
    ["This notebook has no renderable cells.", "此 Notebook 没有可渲染的单元格。"],
    ["Too many environments created recently", "最近创建的环境过多"],
    ["Trust the agent to do tasks end-to-end", "信任智能体独立完成整个任务"],
    ["Unable to load sandboxed HTML preview.", "无法加载沙箱 HTML 预览。"],
    ["Use theme to be imported with settings", "使用随设置一起导入的主题"],
    ["Waiting for folders to finish zipping…", "正在等待文件夹压缩完成…"],
    ["Welcome back. Where should we pick up?", "欢迎回来。您想从哪里继续？"],
    ["Account connection was not completed.", "账号连接未完成。"],
    ["Add them to allow future interactions", "将其加入允许列表，以便以后进行交互"],
    ["Automatically decide if commands run.", "自动决定是否运行命令。"],
    ["Configure your editor settings below.", "请在下方配置编辑器设置。"],
    ["Couldn't delete your data. Try again.", "无法删除您的数据。请重试。"],
    ["Couldn't load Google Drive link title", "无法加载 Google 云端硬盘链接标题"],
    ["Couldn't return conversation to Inbox", "无法将对话移回收件箱"],
    ["Couldn't start signing in. Try again.", "未能启动登录流程，请重试。"],
    ["Describe your Remote Control issue...", "请描述您的远程控制问题…"],
    ["Document created and ready to review.", "已创建文档，随时可供审查。"],
    ["Drag to resize, double-click to reset", "拖动以调整大小，双击以重置"],
    ["Failed to acquire a 2D canvas context", "未能获取 2D 画布上下文"],
    ["Failed to approve browser interaction", "未能批准浏览器交互"],
    ["Failed to create CitC clone workspace", "创建 CitC 克隆工作区失败"],
    ["Failed to mark as unread conversation", "未能将对话标记为未读"],
    ["Gemini API key status is unavailable.", "Gemini API 密钥状态不可用。"],
    ["Include Jetski Default Customizations", "包含 Jetski 默认自定义项"],
    ["Invoke a browser agent for web tasks.", "调用浏览器智能体处理网页任务。"],
    ["Manage your notification preferences.", "管理您的通知偏好设置。"],
    ["Maximum number of attachments reached", "已达到附件数量上限"],
    ["New models have been enabled for you!", "已为您启用新模型！"],
    ["No skills or rules match this filter.", "没有符合此筛选条件的 Skill 或规则。"],
    ["Open the agent panel on window reload", "窗口重新加载时打开智能体面板"],
    ["Outside of folders file access policy", "文件夹外文件访问策略"],
    ["Read, edit, and export presentations.", "阅读、编辑和导出演示文稿。"],
    ["Read, write, and format spreadsheets.", "读取、写入电子表格并设置格式。"],
    ["Select where to open the conversation", "选择在哪里打开对话"],
    ["Set the rules, define the boundaries.", "制定规则，划定边界。"],
    ["Settings → Browser → Browser Subagent", "设置 → 浏览器 → 浏览器子智能体"],
    ["Share your referral link with friends", "与好友分享您的推荐链接"],
    ["Someone else is controlling this tab.", "其他人正在控制此标签页。"],
    ["Tell us anything else here (optional)", "请在此补充其他反馈（可选）"],
    ["The current trigger rate is too high.", "当前触发频率过高。"],
    ["Videos must be at least 1 second long", "视频时长必须至少为 1 秒"],
    ["Waiting for app identity verification", "正在等待应用身份验证"],
    ["Waiting for you to finish signing in…", "正在等待您完成登录…"],
    ["Waiting to confirm a sensitive action", "等待确认敏感操作"],
    ["What should the agent do on each run?", "智能体每次运行时应执行什么操作？"],
    ["You're viewing a local or shared file", "您正在查看一个本地文件或共享文件"],
    ["example: source ~/.jetski_shell_setup", "示例：source ~/.jetski_shell_setup"],
    ["• Aggregate cost across all subagents", "• 所有子智能体的汇总费用"],
    ["AI Credits Used to Generate Response", "已使用 AI 点数生成回答"],
    ["Agent encountered an internal error.", "智能体遇到内部错误。"],
    ["Allow executing actions on this URL?", "允许对此 URL 执行操作？"],
    ["Authenticated via Enterprise Gateway", "已通过 Enterprise Gateway 进行身份验证"],
    ["Automation credentials expiring soon", "自动化凭据即将过期"],
    ["Browser is disabled by administrator", "管理员已禁用浏览器"],
    ["Configure allowed terminal commands.", "配置允许的终端命令。"],
    ["Couldn't load older messages · Retry", "无法加载较早的消息 · 重试"],
    ["Couldn't load older messages — retry", "无法加载较早的消息 · 重试"],
    ["Couldn't mark as unread conversation", "无法将对话标记为未读"],
    ["Credential storage is not available.", "凭据存储不可用。"],
    ["Deleted secrets cannot be recovered.", "密钥删除后无法恢复。"],
    ["Did restarting the desktop app help?", "重启桌面应用是否有帮助？"],
    ["Failed to reject browser interaction", "未能拒绝浏览器交互"],
    ["For your hardest, long-horizon tasks", "适用于最艰难、长周期的任务"],
    ["Image exceeds the 20 MB maximum size", "图片大小超过 20 MB 上限"],
    ["Manage project folders and settings.", "管理项目文件夹和设置。"],
    ["Manage your model quota and credits.", "管理您的模型配额和 AI 点数。"],
    ["Microphone is in use or unavailable.", "麦克风正被占用或不可用。"],
    ["No customizations match your search.", "没有与搜索条件匹配的自定义项。"],
    ["No global network secrets saved yet.", "尚未保存任何全局网络密钥。"],
    ["One-time Remote Control pairing link", "一次性远程控制配对链接"],
    ["Organization prepaid wallet is empty", "组织预付余额已耗尽"],
    ["Paused: review changes to re-enable.", "已暂停：需要检查更改才能重新启用。"],
    ["Paused: setup required to re-enable.", "已暂停：需要完成设置才能重新启用。"],
    ["Removing the message from the queue…", "正在从队列中移除该消息…"],
    ["Resume it to browse workspace files.", "恢复环境即可浏览工作区文件。"],
    ["Retrieving Console Logs from Browser", "正在从浏览器检索控制台日志"],
    ["Scan the code to open this device in", "扫描二维码以在远程控制中打开此设备"],
    ["Scheduled automation is running now.", "定时自动化正在运行。"],
    ["Search conversations and commands...", "搜索对话和命令…"],
    ["Select Google Drive files or folders", "选择 Google Drive 文件或文件夹"],
    ["Select a model in the model selector", "在模型选择器中选择模型"],
    ["Signed in here · Available in Chrome", "已在此处登录 · 可在 Chrome 中使用"],
    ["Started during the main conversation", "在主对话期间发起"],
    ["The Hub sent an unexpected response.", "Hub 返回了意外的响应。"],
    ["The agent is waiting for your input.", "智能体正在等待您的输入。"],
    ["There are no customizations enabled.", "未启用任何自定义项。"],
    ["This request is no longer available.", "此请求已失效。"],
    ["Timed out fetching the link's title.", "获取链接标题超时。"],
    ["Unable to verify organization policy", "无法验证组织政策"],
    ["not available, opens in your browser", "不可用，在浏览器中打开"],
    ["(tell the agent what to do instead)", "（告诉智能体接下来该做什么）"],
    ["Are you sure you want to delete the", "确定要删除"],
    ["Browser JavaScript Execution Policy", "浏览器 JavaScript 执行策略"],
    ["Browser JavaScript execution policy", "浏览器 JavaScript 执行策略"],
    ["Browser Javascript Execution Policy", "浏览器 JavaScript 执行策略"],
    ["By using this app, you agree to its", "使用本应用即表示你同意其"],
    ["Chief of Staff voice message failed", "统筹助手语音消息发送失败"],
    ["Chief of Staff voice mode is active", "统筹助手语音模式已开启"],
    ["Copied Chrome remote debugging link", "已复制 Chrome 远程调试链接"],
    ["Could not find the MCP config file.", "无法找到 MCP 配置文件。"],
    ["Couldn't load plugin configuration.", "无法加载插件配置。"],
    ["Couldn't load the suggested plugin.", "无法加载推荐的插件。"],
    ["Couldn't mark conversations as read", "无法将对话标记为已读"],
    ["Creating the forked conversation...", "正在创建 Fork 对话…"],
    ["Describe the bug you encountered...", "请描述您遇到的错误…"],
    ["Downloading the Antigravity binary…", "正在下载 Antigravity 程序…"],
    ["Enter command (e.g., git, blaze)...", "输入命令（例如 git、blaze）..."],
    ["Importing project from AI Studio...", "正在从 AI Studio 导入项目..."],
    ["Keep All Chat Edits in this Session", "保留此会话中的所有聊天编辑"],
    ["Kept in the cloud with your account", "随您的账号保存在云端"],
    ["Loading workspace customizations...", "正在加载工作区自定义项..."],
    ["Manage and delete your data anytime", "随时管理并删除你的数据"],
    ["No custom flag matches your search.", "没有符合您搜索条件的自定义标志。"],
    ["One-time link — don't share in chat", "一次性链接，请勿在对话中分享"],
    ["Open Google Chrome on the SSH host.", "在 SSH 主机上打开 Google Chrome。"],
    ["Queue until after the current turn.", "在当前轮次结束后排队发送。"],
    ["Ready for your review and sign-off.", "已准备好供您审查并签收。"],
    ["Remote skill storage limit reached.", "已达到远程 Skill 存储上限。"],
    ["Reply to /help... (Esc to minimize)", "回复 /help…（按 Esc 键最小化）"],
    ["Retrieved Console Logs from Browser", "已从浏览器检索控制台日志"],
    ["Sent termination request to command", "已向命令发送终止请求"],
    ["Set how fast Tab suggestions appear", "设置 Tab 建议的显示速度"],
    ["Simulate running on a different OS.", "模拟在不同的操作系统上运行。"],
    ["Small holiday details through Jan 1", "截至 1 月 1 日的节日小细节"],
    ["Telemetry is turned off in settings", "已在设置中关闭遥测"],
    ["This site took too long to respond.", "此网站的响应时间过长。"],
    ["We'll tailor the experience to you.", "我们将为你定制使用体验。"],
    ["Window title matches a privacy rule", "窗口标题符合隐私规则"],
    ["Yes, save rule in this conversation", "是，在此对话中保存规则"],
    ["All changes since the branch point", "自分支点以来的所有更改"],
    ["An embedded page on this page says", "此网页上的嵌入式页面显示"],
    ["Assist the agent to complete tasks", "协助智能体完成任务"],
    ["Attachments are currently disabled", "附件功能目前已停用"],
    ["Build with Antigravity IDE Plugins", "使用 Antigravity IDE 插件构建"],
    ["Click to respond to the questions.", "点击即可回答这些问题。"],
    ["Could not connect to computer view", "无法连接到电脑视图"],
    ["Create a new global workflow file.", "创建新的全局工作流文件。"],
    ["Design, creative, and media tools.", "设计、创意和媒体工具。"],
    ["Drag to select a region to comment", "拖动即可选择要评论的区域"],
    ["Enter Google Cloud Project Details", "输入 Google Cloud 项目详情"],
    ["Failed to download Firebase skill.", "未能下载 Firebase Skill。"],
    ["Failed to load shared conversation", "未能加载共享对话"],
    ["Fetched network requests for page.", "已获取页面的网络请求。"],
    ["File Tree Component is not loaded.", "文件树组件未加载。"],
    ["File system provider not available", "文件系统提供程序不可用"],
    ["Finish signing in in your browser.", "请在浏览器中完成登录。"],
    ["Fires after a tool step completes.", "在工具步骤完成后触发。"],
    ["Fires before a tool step executes.", "在工具步骤执行前触发。"],
    ["Get access through my organization", "通过所在组织获取访问权限"],
    ["Hook with this name already exists", "此名称的 Hook 已存在"],
    ["Pay-as-you-go usage is not enabled", "未启用随用随付用量"],
    ["Remove from history (Shift+Delete)", "从历史记录中移除 (Shift+Delete)"],
    ["Resume it to load this audio file.", "恢复环境即可加载此音频文件。"],
    ["Resuming environment to load media", "正在恢复环境以加载媒体"],
    ["Search for files in the project...", "搜索项目中的文件…"],
    ["Send feedback or report a problem.", "发送反馈或报告问题。"],
    ["Sends after agent finishes working", "智能体完成工作后发送"],
    ["Started from the main conversation", "从主对话发起"],
    ["Submit Prompt (Alternate to Enter)", "提交提示（替代 Enter 键）"],
    ["Suggested sending input to command", "已建议向命令发送输入"],
    ["This project is in Restricted Mode", "此项目正处于受限模式"],
    ["Unable to resolve audio source URL", "无法解析音频源 URL"],
    ["Use Google Drive for large uploads", "使用 Google Drive 进行大容量上传"],
    ["all commands without restrictions.", "无限制运行所有命令。"],
    ["to have the agent generate a plan.", "让智能体生成计划。"],
    ["Chief of Staff voice mode stopped", "统筹助手语音模式已停止"],
    ["Click to learn more about sources", "点击即可详细了解来源"],
    ["Click to respond to the question.", "点击即可回答此问题。"],
    ["Close project invitations popover", "关闭项目邀请弹窗"],
    ["Configuration saved successfully!", "已成功保存配置！"],
    ["Configure GitHub access policies.", "配置 GitHub 访问策略。"],
    ["Copy Chrome remote debugging link", "复制 Chrome 远程调试链接"],
    ["Could not start the plugin panel.", "无法启动插件面板。"],
    ["Discover helpful skills & plugins", "发现有用的技能与插件"],
    ["Docs, Sheets, Slides, and folders", "文档、表格、幻灯片和文件夹"],
    ["Explore other marketplace plugins", "探索插件市场中的其他插件"],
    ["Failed to Generate Commit Message", "未能生成提交消息"],
    ["Failed to reorder queued messages", "未能调整排队消息的顺序"],
    ["Failed to unarchive local project", "未能取消归档本地项目"],
    ["Fetched network request for page.", "已获取页面的网络请求。"],
    ["Fires before the model is called.", "在调用模型前触发。"],
    ["Initializing virtual environments", "正在初始化虚拟环境"],
    ["No matching customizations found.", "未找到匹配的自定义项。"],
    ["No mic audio detected. Switch mic", "未检测到麦克风音频。切换麦克风"],
    ["No microphone found. Connect one.", "未找到麦克风。请连接麦克风。"],
    ["No plugin loads from this folder.", "此文件夹未加载任何插件。"],
    ["Open Agent panel on window reload", "窗口重新加载时打开智能体面板"],
    ["Original conversation was deleted", "原对话已删除"],
    ["Pairs (arm order may be shuffled)", "配对（分组顺序可能会打乱）"],
    ["Plan selection is not configured.", "未配置方案选择功能。"],
    ["Preview disabled (experiment off)", "预览已停用（实验已关闭）"],
    ["Productivity & Project Management", "效率与项目管理"],
    ["Queued message loaded into editor", "已将排队消息加载到编辑器"],
    ["Rejected sending input to command", "已拒绝向命令发送输入"],
    ["Remove attachments before sending", "发送前请移除附件"],
    ["Resume it to load this recording.", "恢复环境即可加载此录制内容。"],
    ["Resume it to see its git changes.", "请恢复环境以查看其 Git 更改。"],
    ["Resume this agent where it paused", "在暂停处恢复此智能体"],
    ["Send after the current tool call.", "在当前工具调用结束后发送。"],
    ["Show more results on Agent Market", "在智能体市场中查看更多结果"],
    ["Sidecar feature is not available.", "Sidecar 功能不可用。"],
    ["Sign-in didn't finish. Try again.", "登录未完成。请重试。"],
    ["Sign-in is currently unavailable.", "目前无法登录。"],
    ["Telemetry is disabled in Settings", "已在“设置”中停用遥测"],
    ["The agent always asks for review.", "智能体始终请求审查。"],
    ["The agent has a question for you:", "智能体有一个问题需要您回答："],
    ["The certificate has been revoked.", "此证书已被吊销。"],
    ["This chat's environment is paused", "此对话的环境已暂停"],
    ["Unlock the power of agent swarms.", "充分发挥智能体群组的能力。"],
    ["Use full Git clones for Best of N", "为 Best of N 使用完整 Git 克隆"],
    ["Use full VCS clones for Best of N", "为 Best of N 使用完整 VCS 克隆"],
    ["Why did you choose this response?", "您为什么选择此回答？"],
    ["Workforce Identity Federation URL", "员工身份联合网址"],
    ["Yes, always allow in this project", "是，在此项目中始终允许"],
    ["all commands without restrictions", "无限制运行所有命令"],
    ["hourly, daily, or weekly schedule", "每小时、每天或每周时间表"],
    ["to have the agent generate a plan", "让智能体生成计划"],
    ["扫描二维码以在此设备上打开 Remote Control, or ", "扫描二维码以在远程控制中打开此设备，或 "],
    ["Allow write access to this path?", "允许写入此路径？"],
    ["Ask before sensitive operations.", "执行敏感操作前先询问。"],
    ["Cleared built-in browser history", "已清除内置浏览器历史记录"],
    ["Connecting to language server...", "正在连接到语言服务器…"],
    ["Copied sign-in link to clipboard", "已将登录链接复制到剪贴板"],
    ["Could not check Chrome profiles.", "无法检查 Chrome 配置文件。"],
    ["Could not load the plugin panel.", "无法加载插件面板。"],
    ["Couldn't fetch the link's title.", "无法获取链接标题。"],
    ["Couldn't respond to conversation", "无法回复对话"],
    ["Cron expression e.g. 0 */6 * * *", "Cron 表达式（例如 0 */6 * * *）"],
    ["Daily conversation limit reached", "已达到每日对话上限"],
    ["Enter a side question after /btw", "请在 /btw 后输入侧边提问"],
    ["Error while searching filesystem", "搜索文件系统时出错"],
    ["Every command requires approval.", "每条命令都需要批准。"],
    ["Failed to execute notebook cells", "未能执行 Notebook 单元格"],
    ["Failed to load token from ~/.env", "未能从 ~/.env 加载令牌"],
    ["Folders these agents can access.", "这些智能体可访问的文件夹。"],
    ["For example: Morning bug summary", "例如：早间 bug 汇总"],
    ["Fork conversation in this folder", "在此文件夹中派生对话"],
    ["Hidden 1 team agent from sidebar", "已从边栏隐藏 1 个团队智能体"],
    ["How loud Antigravity's voice is.", "Antigravity 语音的音量大小。"],
    ["Importing shared conversation...", "正在导入共享对话…"],
    ["Interview me to align on a plan.", "通过提问与我就计划达成一致。"],
    ["Manage Antigravity app settings.", "管理 Antigravity 应用设置。"],
    ["Mark This Conversation as Unread", "将此对话标记为未读"],
    ["Max tokens until compaction info", "触发压缩前的最大 Token 数信息"],
    ["Open Desktop Hub window required", "需要打开桌面中心窗口"],
    ["Placeholder env var is required.", "占位符环境变量不能为空。"],
    ["Plugin removal is not available.", "插件移除功能不可用。"],
    ["Proceed with implementation plan", "继续执行实施计划"],
    ["Prompt to execute on schedule...", "按计划执行的提示词..."],
    ["Resume environment to load media", "恢复环境以加载媒体"],
    ["Resume it to browse this folder.", "恢复环境即可浏览此文件夹。"],
    ["Resume it to load this artifact.", "恢复环境即可加载此产物。"],
    ["Select one of the options below.", "请从下方选择一个选项。"],
    ["Select one of the three options.", "选择以下三个选项之一。"],
    ["Select workspace to send message", "请选择工作区以发送消息"],
    ["Set the speed of tab suggestions", "设置 Tab 建议的显示速度"],
    ["Set up remote automation in chat", "在对话中设置远程自动化任务"],
    ["Sign in with a different account", "登录其他账号"],
    ["Switch to default text direction", "切换为默认文本方向"],
    ["Taking longer than usual to load", "加载时间比平时长"],
    ["The agent has questions for you:", "智能体有多个问题需要您回答："],
    ["The branch was pushed to GitLab.", "分支已推送到 GitLab。"],
    ["The change was pushed to Gerrit.", "更改已推送到 Gerrit。"],
    ["This command ran in the sandbox.", "此命令已在沙箱中运行。"],
    ["This environment is unavailable.", "此环境不可用。"],
    ["This plan could not be selected.", "无法选择此方案。"],
    ["Toggle Between Light/Dark Themes", "切换浅色/深色主题"],
    ["Unable to resolve PDF source URL", "无法解析 PDF 源 URL"],
    ["Use Add MCP to browse the store.", "请使用“添加 MCP”浏览商店。"],
    ["Use Google Cloud project instead", "改用 Google Cloud 项目"],
    ["Using system default microphone.", "正在使用系统默认麦克风。"],
    ["What is missing in your workflow", "您的工作流中缺少哪些内容"],
    ["Workspace Trust is not available", "工作区信任不可用"],
    ["Yes, allow for this conversation", "是，在此对话中允许"],
    ["image for artifact level comment", "产物级评论的图片"],
    ["• Includes nested subagent costs", "• 包含嵌套子智能体的费用"],
    ["扫描二维码以在此设备上打开 Remote Control, or", "扫描二维码以在远程控制中打开此设备，或"],
    ["扫描二维码以此设备上打开 Remote Control, or ", "扫描二维码以在远程控制中打开此设备，或 "],
    ["? This action cannot be undone.", "？此操作无法撤销。"],
    ["Agent Non-Workspace File Access", "智能体访问工作区外文件"],
    ["Allow read access to this path?", "允许读取此路径？"],
    ["Antigravity: Sign-in successful", "Antigravity：登录成功"],
    ["Are you sure you want to delete", "确定要删除"],
    ["Best of N mode is not available", "Best of N 模式不可用"],
    ["Connecting to the live preview…", "正在连接到实时预览…"],
    ["Continue with different account", "使用其他账号继续"],
    ["Created a new branch on GitHub.", "已在 GitHub 上创建新分支。"],
    ["Created a new branch on Origin.", "已在 Origin 上创建新分支。"],
    ["Disabled by organization policy", "已被组织政策停用"],
    ["Dismiss IWA installation banner", "关闭 IWA 安装提示"],
    ["Enter file or directory path...", "输入文件或目录路径..."],
    ["Error loading Browser recording", "加载浏览器录制内容时出错"],
    ["Error while analyzing directory", "分析目录时出错"],
    ["Exit inspect element mode (Esc)", "退出检查元素模式 (Esc)"],
    ["Failed to clone project locally", "未能在本地克隆项目"],
    ["Failed to create remote project", "创建远程项目失败"],
    ["Folder has more than 1000 files", "文件夹包含超过 1000 个文件"],
    ["Get started with Remote Control", "开始使用远程控制"],
    ["Loading Remote Control QR code…", "正在加载远程控制二维码…"],
    ["Manage Data Sharing & Telemetry", "管理数据共享与遥测"],
    ["No commit message was generated", "未生成提交消息"],
    ["No quota information available.", "暂无配额信息。"],
    ["No trajectory found in response", "响应中未找到轨迹"],
    ["Open search in external browser", "在外部浏览器中打开搜索结果"],
    ["Open the page in system browser", "在系统浏览器中打开此页面"],
    ["Prompt to run when triggered...", "触发时运行的提示词…"],
    ["Reading Browser Page in Browser", "正在浏览器中读取网页"],
    ["Reply, or approve with changes…", "回复，或提出修改并批准…"],
    ["Reset all shortcuts to defaults", "将所有快捷键重置为默认设置"],
    ["Review plugin before installing", "安装前请检查插件"],
    ["Scanning for other coding apps…", "正在扫描其他编程应用…"],
    ["Search by name or Cascade ID...", "按名称或 Cascade ID 搜索..."],
    ["Select or enter a workspace URI", "选择或输入工作区 URI"],
    ["Send feedback with your account", "使用您的账号发送反馈"],
    ["Set the volume of agent sounds.", "设置智能体提示音的音量。"],
    ["Simulating Key Press in Browser", "正在浏览器中模拟按键"],
    ["Split Conversation Horizontally", "水平拆分对话"],
    ["Start paid Pro for Argon & Neon", "开通付费 Pro 即可使用 Argon 和 Neon"],
    ["Terminal Command Auto Execution", "终端命令自动执行"],
    ["Terminal command auto execution", "终端命令自动执行"],
    ["The browser has not started yet", "浏览器尚未启动"],
    ["This bundle has no plugins yet.", "此组合包中暂无插件。"],
    ["This plugin was force disabled.", "此插件已被强制停用。"],
    ["This project could not be used.", "无法使用此项目。"],
    ["Upgrade for highest rate limits", "升级即可获享最高速率限制"],
    ["User cancelled agent execution.", "用户已取消智能体执行。"],
    ["Using system default microphone", "正在使用系统默认麦克风"],
    ["Welcome to the new Antigravity!", "欢迎使用新版 Antigravity！"],
    ["Yes, allow in this conversation", "是，在此对话中允许"],
    ["扫描二维码以此设备上打开 Remote Control, or", "扫描二维码以在远程控制中打开此设备，或"],
    ["Accept Changes in Current File", "接受当前文件中的更改"],
    ["Action requires your attention", "操作需要您处理"],
    ["Add screenshot to conversation", "将屏幕截图添加到对话"],
    ["Additional voice call feedback", "语音通话补充反馈"],
    ["Allow access to this resource?", "允许访问此资源？"],
    ["Always allowed in this project", "在此项目中始终允许"],
    ["Apps connected to your account", "已连接到您账号的应用"],
    ["Are you sure you want to quit?", "确定要退出吗？"],
    ["Attach Antigravity Server Logs", "附加 Antigravity 服务器日志"],
    ["Attach Antigravity server logs", "附加 Antigravity 服务器日志"],
    ["Attach a screenshot (optional)", "附加屏幕截图（可选）"],
    ["Auto-assignment not configured", "未配置自动分配"],
    ["Auto-detect (browser defaults)", "自动检测（浏览器默认设置）"],
    ["Automation credentials expired", "自动化凭据已过期"],
    ["Available in new conversations", "将在新对话中可用"],
    ["Available on your next message", "将在您的下一条消息中可用"],
    ["Blocked by Organization Policy", "已被组织政策阻止"],
    ["Blocked by organization policy", "已被组织政策阻止"],
    ["Blocked: file type not allowed", "已阻止：不允许的文件类型"],
    ["Browser Configuration Required", "需要配置浏览器"],
    ["Build with one agent or a team", "使用单个智能体或智能体团队进行构建"],
    ["Commit message cannot be empty", "提交消息不能为空"],
    ["Connect your account to browse", "连接账号以浏览"],
    ["Continue as a New Conversation", "作为新对话继续"],
    ["Continue as a new conversation", "作为新对话继续"],
    ["Could not create Cog workspace", "无法创建 Cog 工作区"],
    ["Could not read MCP config file", "无法读取 MCP 配置文件"],
    ["Couldn't load Chrome profiles.", "无法加载 Chrome 配置文件。"],
    ["Create a Plugin with the Agent", "使用智能体创建插件"],
    ["Delete All Remote Agents Data?", "删除所有远程智能体数据？"],
    ["Device Control and Data Access", "设备控制和数据访问"],
    ["Dismiss artifact update notice", "关闭产物更新通知"],
    ["Enable Notifications for Agent", "启用智能体通知"],
    ["Enable notifications for Agent", "为智能体启用通知"],
    ["Enable notifications for agent", "启用智能体通知"],
    ["Enable tab in gitignored files", "在 Git 忽略的文件中启用 Tab"],
    ["Error sending input to command", "向命令发送输入时出错"],
    ["Error while semantic searching", "语义搜索时出错"],
    ["Expand final result screenshot", "展开最终结果屏幕截图"],
    ["Explore the plugin marketplace", "探索插件市场"],
    ["Failed to archive conversation", "未能归档对话"],
    ["Failed to create new workspace", "未能创建新工作区"],
    ["Failed to delete side question", "未能删除侧边提问"],
    ["Failed to open MCP config file", "未能打开 MCP 配置文件"],
    ["Failed to resolve conversation", "未能解决对话"],
    ["Failed to restore conversation", "未能恢复对话"],
    ["Failed to save token to ~/.env", "未能将令牌保存到 ~/.env"],
    ["Failed to start Best of N mode", "未能启动 Best of N 模式"],
    ["Feedback is not available here", "反馈功能在此处不可用"],
    ["Fires after tool calls finish.", "在工具调用结束后触发。"],
    ["Gemini quota restored to 100%!", "Gemini 配额已恢复至 100%！"],
    ["Getting started with a Project", "开始使用项目"],
    ["Grant administrator access for", "授予管理员访问权限"],
    ["Host microphone capture failed", "主机麦克风采集失败"],
    ["Include Jetski default plugins", "包含 Jetski 默认插件"],
    ["Locked while grouped by Status", "按“状态”分组时已锁定"],
    ["Mark This Conversation as Read", "将此对话标记为已读"],
    ["Message subagent, @ to mention", "向子智能体发送消息，@ 可提及"],
    ["No agent is working right now.", "当前没有正在工作的智能体。"],
    ["Print telemetry to the console", "将遥测数据输出到控制台"],
    ["Refresh quota and credits data", "刷新配额和 AI 点数数据"],
    ["Reject Changes in Current File", "拒绝当前文件中的更改"],
    ["Returned conversation to Inbox", "已将对话移回收件箱"],
    ["Review hooks before installing", "安装前请检查 Hook"],
    ["Review skill before installing", "安装前请检查 Skill"],
    ["Screenshot must be under 10 MB", "屏幕截图不得超过 10 MB"],
    ["Select a model to send message", "请选择模型以发送消息"],
    ["Sending transcribed message...", "正在发送已转录的消息…"],
    ["Setup script ran successfully.", "设置脚本运行成功。"],
    ["Show the welcome screen again.", "重新显示欢迎界面。"],
    ["Side Question Conversation Log", "侧边提问对话记录"],
    ["Signed in to Gemini Enterprise", "已登录到 Gemini Enterprise"],
    ["Simulated Key Press in Browser", "已在浏览器中模拟按键"],
    ["Stop current turn and send now", "停止当前轮次并立即发送"],
    ["Terminal & Tooling Permissions", "终端与工具权限"],
    ["The Orchestrator's own planner", "编排器自带规划器"],
    ["The environment is not running", "环境未运行"],
    ["The full developer experience.", "面向开发者的完整全功能体验。"],
    ["This skill was force disabled.", "此 Skill 已被强制停用。"],
    ["To use the agent, please login", "请登录以使用智能体"],
    ["Toggle Maximize Auxiliary Pane", "切换最大化辅助窗格"],
    ["Toggle checkerboard background", "切换棋盘格背景"],
    ["Trust folders in this project?", "要信任此项目中的文件夹吗？"],
    ["Your connection is not private", "您的连接不是私密连接"],
    ["reserved for sidebar switching", "保留用于切换边栏"],
    ["Active Tasks & Conversations:", "进行中的任务和对话："],
    ["Added 1 team agent to sidebar", "已将 1 个团队智能体添加到边栏"],
    ["Address CLs needing attention", "处理需要关注的更改列表"],
    ["Agent always asks for review.", "智能体始终请求审查。"],
    ["Agent terminated due to error", "智能体因出错而终止"],
    ["Available dictation languages", "可用听写语言"],
    ["Boolean AND, OR, and negation", "布尔与、或及取反"],
    ["Browser Actuation Permissions", "浏览器操作权限"],
    ["Cleared built-in browser data", "已清除内置浏览器数据"],
    ["Click to view or edit comment", "点击即可查看或编辑评论"],
    ["Continue in Current Workspace", "在当前工作区中继续"],
    ["Could not load plugin panels.", "无法加载插件面板列表。"],
    ["Could not verify app identity", "无法验证应用身份"],
    ["Couldn't archive conversation", "无法归档对话"],
    ["Couldn't resolve conversation", "无法解决对话"],
    ["Couldn't restore conversation", "无法恢复对话"],
    ["Couldn't untrust this folder.", "无法取消信任此文件夹。"],
    ["Create a Fig shared workspace", "创建 Fig 共享工作区"],
    ["Delete All Remote Agents Data", "删除所有远程智能体数据"],
    ["Disabled by your organization", "已被您的组织停用"],
    ["Dismiss voice dictation error", "关闭语音听写错误提示"],
    ["Enable Sandbox Mode (Preview)", "启用沙盒模式（预览）"],
    ["Enable the plugin to sign in.", "请启用该插件以登录。"],
    ["Enter a name for each header.", "请为每个标头输入名称。"],
    ["Error occurred during import.", "导入时出错。"],
    ["Error while searching the web", "搜索网页时出错"],
    ["Failed to decline invitation.", "未能拒绝邀请。"],
    ["Failed to delete conversation", "未能删除对话"],
    ["Failed to encode image as PNG", "未能将图片编码为 PNG"],
    ["Failed to load diff contents.", "未能加载差异内容。"],
    ["Failed to refresh credentials", "未能刷新凭据"],
    ["Failed to rename conversation", "未能重命名对话"],
    ["Failed to revert conversation", "未能还原对话"],
    ["Failed to save configuration.", "未能保存配置。"],
    ["Failed to send queued message", "未能发送排队消息"],
    ["Failed to snooze conversation", "未能延后对话"],
    ["Failed to start side question", "未能启动侧边提问"],
    ["File name must be valid UTF-8", "文件名必须是有效的 UTF-8"],
    ["Good to see you. What's next?", "很高兴见到您。接下来做什么？"],
    ["Insert into main conversation", "插入到主对话中"],
    ["Keeps your checkout untouched", "保持您的检出内容不变"],
    ["Managed by Enterprise Gateway", "由 Enterprise Gateway 管理"],
    ["Needs permission to continue.", "需要权限才能继续。"],
    ["New Conversation in Workspace", "在工作区中新建对话"],
    ["No hosts in ~/.ssh/config yet", "~/.ssh/config 中尚无主机"],
    ["No notebook cells were found.", "未找到任何 Notebook 单元格。"],
    ["No plugins match your search.", "没有符合您搜索条件的插件。"],
    ["Open Link in External Browser", "在外部浏览器中打开链接"],
    ["Open preview in embedded pane", "在内置面板中打开预览"],
    ["Proceed to this site (unsafe)", "继续前往此网站（不安全）"],
    ["Published site ready to view.", "发布的网站已准备就绪，可供查看。"],
    ["Required by your organization", "由您的组织设为必需"],
    ["Requires manual confirmation.", "需要手动确认。"],
    ["Resume it to load this image.", "恢复环境即可加载此图片。"],
    ["Resume it to load this media.", "恢复环境即可加载此媒体。"],
    ["Review plans and walkthroughs", "审查计划和变更回顾"],
    ["Run in your current workspace", "在当前工作区中运行"],
    ["Saved in unavailable projects", "保存在不可用项目中"],
    ["See more in Build with Google", "查看“使用 Google 构建”中的更多内容"],
    ["Sending is currently disabled", "发送功能目前已停用"],
    ["Set at least one scope filter", "至少设置一个范围筛选条件"],
    ["Sort and filter conversations", "排序和筛选对话"],
    ["Split Conversation Vertically", "垂直拆分对话"],
    ["The voice used in Voice mode.", "语音模式使用的声音。"],
    ["This action can't be allowed.", "无法允许此操作。"],
    ["This action can’t be allowed.", "无法允许此操作。"],
    ["This sidecar failed to start.", "此 Sidecar 启动失败。"],
    ["This site refused to connect.", "此网站拒绝了我们的连接请求。"],
    ["Too many environments running", "正在运行的环境过多"],
    ["Turn on a flag you don't have", "开启当前没有的标志"],
    ["Unable to load preview media.", "无法加载预览媒体内容。"],
    ["Undo changes up to this point", "撤销到此处的更改"],
    ["Use Browser Use for web pages", "使用“浏览器使用”处理网页"],
    ["Workspace URI query parameter", "工作区 URI 查询参数"],
    ["e.g. \"My Custom Gemini Model\"", "例如“我的自定义 Gemini 模型”"],
    ["e.g., main or refs/heads/main", "例如 main 或 refs/heads/main"],
    ["A host can't contain spaces.", "主机名不能包含空格。"],
    ["Allow List Terminal Commands", "终端命令允许列表"],
    ["Allowed in this conversation", "在此对话中允许"],
    ["Antigravity Interactive HTML", "Antigravity 交互式 HTML"],
    ["Auto-Expand Changes Overview", "自动展开更改概览"],
    ["Base branch for new worktree", "新工作树的基础分支"],
    ["Baseline model quota reached", "已达到基础模型配额上限"],
    ["Better instruction following", "指令遵循更准确"],
    ["Canceled removal of bookmark", "已取消移除书签："],
    ["Computer view is unavailable", "电脑视图不可用"],
    ["Continue in Shared Workspace", "在共享工作区中继续"],
    ["Could not load plugin panels", "无法加载插件面板"],
    ["Could not load the app view:", "无法加载应用视图："],
    ["Couldn't delete conversation", "无法删除对话"],
    ["Couldn't edit queued message", "无法编辑排队消息"],
    ["Couldn't load your SSH hosts", "无法加载 SSH 主机"],
    ["Couldn't rename conversation", "无法重命名对话"],
    ["Couldn't revert conversation", "无法还原对话"],
    ["Couldn't snooze conversation", "无法延后对话"],
    ["Create ABFS Workspace (Beta)", "创建 ABFS 工作区（测试版）"],
    ["Deliverable ready to review.", "产物已准备就绪，可供审查。"],
    ["Dismiss service announcement", "关闭服务公告"],
    ["Download the Antigravity IDE", "下载 Antigravity IDE"],
    ["Edits the conversation title", "编辑对话标题"],
    ["Enter tool name or server...", "输入工具或服务器名称…"],
    ["Error while editing notebook", "编辑 Notebook 时出错："],
    ["Error while reading notebook", "读取 Notebook 时出错："],
    ["Error while running MCP tool", "运行 MCP 工具时出错"],
    ["Failed to accept invitation.", "未能接受邀请。"],
    ["Failed to create automation.", "未能创建自动化任务。"],
    ["Failed to delete credential.", "未能删除凭据。"],
    ["Failed to save configuration", "未能保存配置"],
    ["Failed to send command input", "未能发送命令输入"],
    ["Failed to send side question", "未能发送侧边提问"],
    ["Failed to start conversation", "未能发起对话"],
    ["Failed to unpin conversation", "未能取消固定对话"],
    ["Feature Environment Override", "功能环境覆盖"],
    ["Generating commit message...", "正在生成提交消息…"],
    ["GitHub Personal Access Token", "GitHub 个人访问 Token"],
    ["Keep Chat Edits in this File", "保留此文件中的聊天编辑"],
    ["Loading Browser recording...", "正在加载浏览器录制内容…"],
    ["Loading available plugins...", "正在加载可用插件…"],
    ["Loading installed plugins...", "正在加载已安装的插件…"],
    ["Loading workspace plugins...", "正在加载工作区插件…"],
    ["Manage application settings.", "管理应用设置。"],
    ["Managed by your organization", "由您的组织管理"],
    ["No compatible devices found.", "未找到兼容的设备。"],
    ["No matching resources found.", "未找到匹配的资源。"],
    ["Nothing is running right now", "当前没有正在运行的内容"],
    ["Only stored on your machine.", "仅存储在您的计算机上。"],
    ["Open Conversation in New Tab", "在新标签页中打开对话"],
    ["Open extracted DOM in editor", "在编辑器中打开提取的 DOM"],
    ["Orchestrator model selection", "编排器模型选择"],
    ["Override feature environment", "覆盖功能环境"],
    ["Plugin panel is unavailable.", "插件面板不可用。"],
    ["Previous Match (Shift+Enter)", "上一个匹配项 (Shift+Enter)"],
    ["Previous match (Shift+Enter)", "上一个匹配项 (Shift+Enter)"],
    ["Process exited with an error", "进程因错误退出"],
    ["Provide Google Cloud Project", "提供 Google Cloud 项目"],
    ["Read Browser Page in Browser", "已在浏览器中读取网页"],
    ["Refresh Custom Agent Configs", "刷新自定义智能体配置"],
    ["Reset post-onboarding state.", "重置入门后的状态。"],
    ["Restart Main Language Server", "重启主语言服务"],
    ["Resume it to load this file.", "请恢复环境以加载此文件。"],
    ["Review hooks before enabling", "启用前请先检查 Hook"],
    ["Review pending conversations", "审核待处理的对话"],
    ["Runs before every agent turn", "在每个智能体轮次前运行"],
    ["Select ABFS Workspace (Beta)", "选择 ABFS 工作区（测试版）"],
    ["Select Model to Send Message", "选择模型以发送消息"],
    ["Select Previous Conversation", "选择上一个对话"],
    ["Select an Antigravity action", "选择 Antigravity 操作"],
    ["Select category to search...", "选择要搜索的类别…"],
    ["Selected dictation languages", "已选择的听写语言"],
    ["Share Conversation (Preview)", "分享对话（预览）"],
    ["Sidebar grouped by workspace", "侧边栏已按工作区分组"],
    ["Stage and commit all changes", "暂存并提交所有更改"],
    ["Steps to reproduce the issue", "重现该问题的步骤"],
    ["Switch to RTL text direction", "切换为 RTL 文本方向"],
    ["The other model hallucinated", "另一个模型出现了幻觉"],
    ["This page is going away soon", "此页面即将停用"],
    ["Toggle Google Cloud projects", "切换 Google Cloud 项目"],
    ["Type to search file contents", "输入内容即可搜索文件内容"],
    ["Undo Chat Edits in this File", "撤销此文件中的聊天编辑"],
    ["Using default workspace name", "使用默认工作区名称"],
    ["View archived in the sidebar", "在侧边栏查看已归档内容"],
    ["Welcome to Cider with Jetski", "欢迎使用 Cider with Jetski"],
    ["Workspace folder suggestions", "工作区文件夹建议"],
    ["managed by your organization", "由您的组织管理"],
    ["(opens in external browser)", "（在外部浏览器中打开）"],
    ["A new version is available.", "有新版本可用。"],
    ["Accept Changes in All Files", "接受所有文件中的更改"],
    ["Agent Market Search Results", "智能体市场搜索结果"],
    ["Agent browser tools enabled", "已启用智能体浏览器工具"],
    ["Allow running this command?", "允许运行此命令？"],
    ["Automatic Check for Updates", "自动检查更新"],
    ["Automatic check for updates", "自动检查更新"],
    ["Blocked external navigation", "已阻止外部导航"],
    ["Browser JS execution policy", "浏览器 JS 执行策略"],
    ["Browser task still running…", "浏览器任务仍在运行…"],
    ["Checking Chrome profiles...", "正在检查 Chrome 配置文件…"],
    ["Clear cookies and site data", "清除 Cookie 和网站数据"],
    ["Clearer writing & artifacts", "表述与产物更清晰"],
    ["Clicking element in Browser", "正在浏览器中点击元素"],
    ["Configure Worktree Branches", "配置工作树分支"],
    ["Configure your keybindings.", "配置按键绑定。"],
    ["Confirm Browser Interaction", "确认浏览器交互"],
    ["Context and Quota Indicator", "上下文和配额指示器"],
    ["Context and quota indicator", "上下文和配额指示器"],
    ["Cookies and other site data", "Cookie 和其他网站数据"],
    ["Couldn't load Chrome sites.", "无法加载 Chrome 网站。"],
    ["Couldn't trust this folder.", "无法信任此文件夹。"],
    ["Couldn't unpin conversation", "无法取消固定对话"],
    ["Daily environment time used", "每日环境时长已用完"],
    ["Delete Environment Variable", "删除环境变量"],
    ["Deny List Terminal Commands", "终端命令拒绝列表"],
    ["Enter authorization code...", "请输入授权码…"],
    ["Enter avatar URL (optional)", "输入头像 URL（可选）"],
    ["Enter your feedback here...", "请在此处输入您的反馈…"],
    ["Error during tool execution", "执行工具时出错"],
    ["Error while running command", "运行命令时出错"],
    ["Explore the new Antigravity", "探索新版 Antigravity"],
    ["Extension (Antigravity IDE)", "扩展 (Antigravity IDE)"],
    ["Failed to archive workspace", "未能归档工作区"],
    ["Failed to create workspace.", "创建工作区失败。"],
    ["Failed to fork conversation", "未能 Fork 对话"],
    ["Failed to move conversation", "未能移动对话"],
    ["Failed to read file content", "未能读取文件内容"],
    ["Failed to stop conversation", "未能停止对话"],
    ["Finalizing transcription...", "正在完成转录…"],
    ["Folder is nested too deeply", "文件夹嵌套过深"],
    ["Gemini 4 Argon Weekly Limit", "Gemini 4 Argon 周额度"],
    ["Generate CitC Workspace VCS", "生成 CitC 工作区 VCS"],
    ["Generate personalized rules", "生成个性化规则"],
    ["Having trouble? Let us know", "遇到问题？请告诉我们"],
    ["Image preview not available", "图片预览不可用"],
    ["JavaScript execution policy", "JavaScript 执行策略"],
    ["Manage workspace resources.", "管理工作区资源。"],
    ["Managed by application menu", "由应用菜单管理"],
    ["Max Tokens Until Compaction", "触发压缩的最大 Token 数"],
    ["Model unavailable, retrying", "模型不可用，正在重试"],
    ["New Conversation in Project", "在项目中新建对话"],
    ["No Custom Agents or Plugins", "暂无自定义智能体或插件"],
    ["No Javascript Result Output", "无 JavaScript 执行结果输出"],
    ["Open Command Center Default", "打开默认命令中心"],
    ["Paths the agent can modify.", "智能体可修改的路径。"],
    ["Previously used in this run", "本次运行中曾使用"],
    ["Read, draft, and edit docs.", "阅读、起草和编辑文档。"],
    ["Reject Changes in All Files", "拒绝所有文件中的更改"],
    ["Requesting your permission:", "请求您授权："],
    ["Reset Post-Onboarding Setup", "重置入门后的设置"],
    ["Response (incl. tool calls)", "响应（含工具调用）"],
    ["Resume it to load this PDF.", "恢复环境即可加载此 PDF。"],
    ["Review bundle before adding", "添加前请先检查组合包"],
    ["Runs after every agent turn", "在每个智能体轮次后运行"],
    ["Runs in a cloud environment", "在云端环境中运行"],
    ["Search by name or identity…", "按名称或身份搜索…"],
    ["Search for conversations...", "搜索对话…"],
    ["Search tabs, files and more", "搜索标签页、文件等内容"],
    ["Selecting Option in Browser", "正在浏览器中选择选项"],
    ["Show Remote Control QR code", "显示远程控制二维码"],
    ["Sign in directly on Google.", "直接在 Google 上登录。"],
    ["Skills Configuration Error:", "技能配置错误："],
    ["Terms of Service & Data Use", "服务条款与数据使用"],
    ["This may take a few minutes", "这可能需要几分钟"],
    ["Toggle Environment Selector", "切换环境选择器"],
    ["Use Regular Expression (.*)", "使用正则表达式 (.*)"],
    ["Using default worktree name", "使用默认工作树名称"],
    ["Voice dictation unavailable", "语音听写不可用"],
    ["Windows Subsystem for Linux", "适用于 Linux 的 Windows 子系统"],
    ["You're viewing a blank page", "您正在查看空白页"],
    ["e.g. ci.yml,deploy.yml or *", "例如 ci.yml,deploy.yml 或 *"],
    ["managed by application menu", "由应用菜单管理"],
    ["1 new team agent available", "有 1 个新团队智能体可用"],
    ["5-hour usage limit reached", "已达到 5 小时用量限额"],
    ["Add a page element to chat", "将页面元素添加到对话"],
    ["Administrator access (UAC)", "管理员权限 (UAC)"],
    ["Agent Auto-Fix Lint Errors", "智能体自动修复 Lint 错误"],
    ["Allow using this MCP tool?", "允许使用此 MCP 工具？"],
    ["Ask anything, @ to mention", "随时提问，@ 可提及"],
    ["Browser tools (browser_.*)", "浏览器工具 (browser_.*)"],
    ["CSV spreadsheet attachment", "CSV 电子表格附件"],
    ["Cannot revert this message", "无法还原此消息"],
    ["Choose Antigravity's Voice", "选择 Antigravity 的语音"],
    ["Choose plugins environment", "选择插件环境"],
    ["Clear auto-updated plugins", "清除已自动更新的插件"],
    ["Click to copy full command", "点击复制完整命令"],
    ["Clicked element in Browser", "已在浏览器中点击元素"],
    ["Cloud Hosting & Deployment", "云托管与部署"],
    ["Continue with Google Cloud", "使用 Google Cloud 账号继续"],
    ["Conversation limit reached", "已达到对话上限"],
    ["Copy Conversation Markdown", "复制对话 Markdown"],
    ["Copy conversation markdown", "复制对话 Markdown"],
    ["Copy full URL to clipboard", "将完整 URL 复制到剪贴板"],
    ["Core AI Systems is hiring!", "Core AI Systems 正在招聘！"],
    ["Couldn't move conversation", "无法移动对话"],
    ["Couldn't stop conversation", "无法停止对话"],
    ["Create New Global Workflow", "创建新的全局工作流"],
    ["Delete organization policy", "删除组织策略"],
    ["Dictation language options", "听写语言选项"],
    ["Dismiss microphone warning", "关闭麦克风警告"],
    ["Don't enter corp passwords", "请勿输入企业密码"],
    ["Don't show this for 2 days", "2 天内不再显示"],
    ["Expired · Action not taken", "已过期 · 未执行操作"],
    ["Failed to create workspace", "未能创建工作区"],
    ["Failed to delete workspace", "未能删除工作区"],
    ["Failed to execute notebook", "未能执行 Notebook："],
    ["Failed to pin conversation", "未能固定对话"],
    ["Failed to save credential.", "未能保存凭据。"],
    ["Folders cannot be attached", "无法附加文件夹"],
    ["Having trouble signing in?", "登录遇到问题？"],
    ["High-stakes browser action", "高风险浏览器操作"],
    ["Inspect element to comment", "检查元素并添加评论"],
    ["Join the Google Chat space", "加入 Google Chat 聊天室"],
    ["Make default: this account", "设为默认：此账号"],
    ["Manage workspace settings.", "管理工作区设置。"],
    ["Microphone capture failed.", "麦克风捕获失败。"],
    ["Microphone didn't respond.", "麦克风未响应。"],
    ["Model Summarization Failed", "模型摘要生成失败"],
    ["No active computer session", "暂无活跃的电脑会话"],
    ["No automations configured.", "尚未配置任何自动化。"],
    ["No computer steps recorded", "未记录任何电脑步骤"],
    ["No conversations available", "暂无可用对话"],
    ["No matching plugins found.", "未找到匹配的插件。"],
    ["Not available on your plan", "您的方案不支持"],
    ["Open Trajectory Debug View", "打开执行轨迹调试视图"],
    ["Open to review and confirm", "打开查看并确认"],
    ["Open with External Browser", "使用外部浏览器打开"],
    ["Repository access required", "需要代码库访问权限"],
    ["Reset to default shortcuts", "将快捷键恢复为默认值"],
    ["Resize side question panel", "调整侧边提问面板大小"],
    ["Run command step not found", "未找到运行命令步骤"],
    ["Runs a command, always on.", "运行命令，始终开启。"],
    ["Runs when a session starts", "在会话开始时运行"],
    ["Same conversation each run", "每次运行使用同一对话"],
    ["Search / Pick Conversation", "搜索 / 选择对话"],
    ["Search MCP servers by name", "按名称搜索 MCP 服务器"],
    ["Search by name or username", "按名称或用户名搜索"],
    ["Search for content to open", "搜索要打开的内容"],
    ["Security Notice & Data Use", "安全提示与数据使用"],
    ["Selected Option in Browser", "已在浏览器中选择选项"],
    ["Sidebar grouped by project", "侧边栏已按项目分组"],
    ["Signed in on this computer", "已在此计算机上登录"],
    ["Starting the conversation…", "正在发起对话…"],
    ["Table exceeds 100 columns.", "表格超过 100 列。"],
    ["This site can’t be reached", "无法访问此网站"],
    ["Toggle Maximize Side Panel", "切换最大化侧边面板"],
    ["Uploading to Google Drive…", "正在上传到 Google Drive…"],
    ["Using browser and computer", "正在使用浏览器和计算机"],
    ["Using computer · Thinking…", "正在使用计算机 · 正在思考…"],
    ["VCS state is not available", "版本控制状态不可用"],
    ["VS Code keyboard shortcuts", "VS Code 键盘快捷键"],
    ["Work in an ABFS workspace.", "在 ABFS 工作区中工作。"],
    ["Workspace URI to switch to", "要切换到的工作区 URI"],
    ["Workspace mismatch actions", "工作区不匹配操作"],
    ["Your This Computer setting", "您的“本机”设置"],
    ["+ Add Organization policy", "+ 添加组织策略"],
    ["+ Add pull request policy", "+ 添加 Pull Request 策略"],
    ["+ Add workflow run policy", "+ 添加工作流运行策略"],
    ["Agent Hooks Configuration", "智能体 Hook 配置"],
    ["Antigravity Starter Quota", "Antigravity 起始配额"],
    ["Archive This Conversation", "归档此对话"],
    ["Archive this conversation", "归档此对话"],
    ["Artifact updated by agent", "智能体已更新产物"],
    ["Browser User Profile Path", "浏览器用户资料路径"],
    ["Build With Google Plugins", "Build With Google 插件"],
    ["Build With Google plugins", "Build With Google 插件"],
    ["Built with Google Plugins", "使用 Google 插件构建"],
    ["Close expanded screenshot", "关闭已展开的屏幕截图"],
    ["Close invitations popover", "关闭邀请弹窗"],
    ["Connecting to terminal...", "正在连接到终端…"],
    ["Continue in New Workspace", "在新工作区中继续"],
    ["Couldn't pin conversation", "无法固定对话"],
    ["Couldn't switch accounts:", "无法切换账号："],
    ["Couldn’t send. Try again.", "未能发送。请重试。"],
    ["Download Logs for Support", "下载支持日志"],
    ["Enable AI Credit Overages", "启用 AI 点数超额使用"],
    ["Enable AI credit overages", "启用 AI 点数超额使用"],
    ["Enable Recommended Skills", "启用推荐的 Skill"],
    ["Enter bot name (optional)", "输入机器人名称（可选）"],
    ["Error fetching MCP prompt", "获取 MCP 提示词时出错"],
    ["Execute JavaScript Policy", "执行 JavaScript 策略"],
    ["Failed to archive project", "未能归档项目"],
    ["Failed to create terminal", "创建终端失败"],
    ["Failed to create worktree", "未能创建工作树"],
    ["Failed to export artifact", "未能导出产物"],
    ["Failed to get annotations", "获取批注失败"],
    ["Failed to load some diffs", "未能加载部分差异"],
    ["Fetching network requests", "正在获取网络请求"],
    ["Finalizing transcription…", "正在完成转录…"],
    ["Five Hour Limit Remaining", "剩余 5 小时限额"],
    ["Forked conversation ready", "Fork 对话已就绪"],
    ["Higher limits on AI Ultra", "AI Ultra 提供更高用量限额"],
    ["Introducing Gemini Helium", "全新推出 Gemini Helium"],
    ["Link copied to clipboard.", "链接已复制到剪贴板。"],
    ["Loading customizations...", "正在加载自定义项..."],
    ["Local Windows environment", "本地 Windows 环境"],
    ["MCP Authentication Error:", "MCP 身份验证错误："],
    ["Manage project resources.", "管理项目资源。"],
    ["Manage workspace folders.", "管理工作区文件夹。"],
    ["New conversation each run", "每次运行新建对话"],
    ["No MCP servers available.", "暂无可用的 MCP 服务器。"],
    ["No active browser session", "暂无活跃浏览器会话"],
    ["No archived conversations", "暂无已归档对话"],
    ["No browser steps recorded", "未记录浏览器步骤"],
    ["No description available.", "无可用说明"],
    ["No files or folders found", "未找到任何文件或文件夹"],
    ["No matching conversations", "未找到匹配的对话"],
    ["No saved app permissions.", "暂无保存的应用权限。"],
    ["Open Conversation History", "打开对话历史"],
    ["Open Folder (Interactive)", "打开文件夹（交互式）"],
    ["Open in full conversation", "在完整对话中打开"],
    ["Other (write your answer)", "其他（填写您的回答）"],
    ["Paths the agent can read.", "智能体可读取的路径。"],
    ["Pending message cancelled", "待发送消息已取消"],
    ["Project validation failed", "项目验证失败"],
    ["Project-Specific Settings", "项目专属设置"],
    ["Refresh gcert Credentials", "刷新 gcert 凭据"],
    ["Refreshing credentials...", "正在刷新凭据…"],
    ["Remote Debugging Required", "需要启用远程调试"],
    ["Resolve / Return to Inbox", "解决/移回收件箱"],
    ["Review-driven development", "审查驱动开发"],
    ["Run in a new git worktree", "在新的 Git 工作树中运行"],
    ["Runs on every user prompt", "在每次提交用户提示词时运行"],
    ["Scroll to view more files", "滚动即可查看更多文件"],
    ["Scrolling down in Browser", "正在浏览器中向下滚动"],
    ["Search conversations with", "点击左上角的"],
    ["Search past workspaces...", "搜索以往工作区…"],
    ["Searching Agent Market...", "正在搜索智能体市场..."],
    ["Searching older messages…", "正在搜索较早的消息…"],
    ["Secret value is required.", "密钥值不能为空。"],
    ["Select Python Interpreter", "选择 Python 解释器"],
    ["Skills and Customizations", "技能与自定义"],
    ["Skills and Rules Settings", "技能与规则设置"],
    ["Something else (optional)", "其他（可选）"],
    ["Streamed browser viewport", "流式浏览器视口"],
    ["Sync JJ Worktrees to Head", "将 JJ 工作树同步到最新提交"],
    ["Terminal execution policy", "终端执行策略"],
    ["Thanks for your feedback!", "感谢您的反馈！"],
    ["Toggle Agent (Ctrl+Alt+B)", "切换智能体 (Ctrl+Alt+B)"],
    ["Upload exceeds size limit", "上传内容超过大小上限"],
    ["Using browser · Thinking…", "正在使用浏览器 · 正在思考…"],
    ["Using your Gemini API key", "正在使用您的 Gemini API 密钥"],
    ["Waiting for your approval", "正在等待您批准"],
    ["What counts as a document", "哪些内容算作文档"],
    ["Window hidden for privacy", "为保护隐私已隐藏窗口"],
    ["Work in a CitC workspace.", "在 CitC 工作区中工作。"],
    ["e.g., https://example.com", "例如：https://example.com"],
    ["your Google AI Studio key", "你的 Google AI Studio 密钥"],
    ["Add Environment Variable", "添加环境变量"],
    ["Agent-driven development", "智能体驱动开发"],
    ["Antigravity Tab Settings", "Antigravity 标签页设置"],
    ["Any relevant information", "任何相关信息"],
    ["Appears larger on mobile", "在移动设备上显示更大"],
    ["Browser allowlisted URLs", "浏览器允许列表 URL"],
    ["Business Account Sign In", "企业账号登录"],
    ["CEL Expression Reference", "CEL 表达式参考"],
    ["Cancel / Stop Generation", "取消 / 停止生成"],
    ["Cannot parse folder URI.", "无法解析文件夹 URI。"],
    ["Certificate is not valid", "证书无效"],
    ["Checking Remote Control…", "正在检查远程控制…"],
    ["Checkpoint (Intent Only)", "检查点（仅意图）"],
    ["Client secret (optional)", "客户端密钥（可选）"],
    ["Clone from This Computer", "从此计算机克隆"],
    ["Close new agents popover", "关闭新智能体弹窗"],
    ["Collapse queued messages", "收起排队消息"],
    ["Commands Outside Sandbox", "沙箱外命令"],
    ["Commands outside sandbox", "沙箱外命令"],
    ["Complete Onboarding Step", "完成引导步骤"],
    ["Computer access granted.", "已授予电脑访问权限。"],
    ["Computer access required", "需要电脑访问权限"],
    ["Confirm sensitive action", "确认敏感操作"],
    ["Context window indicator", "上下文窗口指示器"],
    ["Conversation unavailable", "对话不可用"],
    ["Conversations (Archived)", "对话（已归档）"],
    ["Cookie name is required.", "Cookie 名称不能为空。"],
    ["Could not create project", "无法创建项目"],
    ["Couldn't load link title", "无法加载链接标题"],
    ["Covered by Banked Resets", "适用储备重置"],
    ["Current sidebar grouping", "当前侧边栏分组方式"],
    ["Default Cog Branch / Ref", "默认 Cog 分支 / 引用"],
    ["Delete repository policy", "删除代码库策略"],
    ["Design, Creative & Media", "设计、创意与媒体"],
    ["Discard unstaged changes", "放弃未暂存的更改"],
    ["Dismiss attachment error", "关闭附件错误提示"],
    ["Duplicate workspace name", "工作区名称重复"],
    ["Editor-Specific Settings", "编辑器专属设置"],
    ["Enable Shell Integration", "启用 Shell 集成"],
    ["Enable Tab Sounds (Beta)", "启用 Tab 音效（测试版）"],
    ["Enter automation name...", "请输入自动化任务名称…"],
    ["Error rendering playback", "渲染回放出错"],
    ["Executing notebook cells", "正在执行 Notebook 单元格"],
    ["Failed to delete plugin.", "未能删除插件。"],
    ["Failed to delete project", "未能删除项目"],
    ["Failed to load resources", "加载资源失败"],
    ["Failed to render diagram", "渲染图表失败"],
    ["Failed to resolve folder", "无法定位文件夹"],
    ["Failed to upload skills.", "未能上传 Skill。"],
    ["Fetched network requests", "已获取网络请求"],
    ["Fetching network request", "正在获取网络请求"],
    ["Fork in New Git Worktree", "在新 Git 工作树中 Fork"],
    ["Fork in Shared Workspace", "在共享工作区中派生"],
    ["Header prefix (optional)", "标头前缀（可选）"],
    ["Import AI Studio Project", "导入 AI Studio 项目"],
    ["Include unstaged changes", "包含未暂存的更改"],
    ["Launching the browser...", "正在启动浏览器…"],
    ["Limited usage at no cost", "用量有限，免费使用"],
    ["Link copied to clipboard", "链接已复制到剪贴板"],
    ["Listening. Ask anything.", "正在聆听。随时提问。"],
    ["Live preview unavailable", "实时预览不可用"],
    ["Loading Chrome profiles…", "正在加载 Chrome 配置文件…"],
    ["Loading Notebook View...", "正在加载 Notebook 视图…"],
    ["Loading conversations...", "正在加载对话…"],
    ["Loading custom agents...", "正在加载自定义智能体..."],
    ["MCP Configuration Error:", "MCP 配置错误："],
    ["Malformed data:image URL", "data:image URL 格式错误"],
    ["Manage project settings.", "管理项目设置。"],
    ["Managed by an automation", "由自动化任务管理"],
    ["Next: Review Permissions", "下一步：检查权限"],
    ["No MCP servers installed", "未安装 MCP 服务器"],
    ["No matching repositories", "未找到匹配的代码库"],
    ["No token data available.", "暂无 token 数据。"],
    ["Notification Preferences", "通知偏好设置"],
    ["Open Conversation Picker", "打开对话选择器"],
    ["Open computer screenshot", "打开电脑屏幕截图"],
    ["Open in Built-in Browser", "在内置浏览器中打开"],
    ["Open in External Browser", "在外部浏览器中打开"],
    ["Open in external browser", "在外部浏览器中打开"],
    ["Open linked conversation", "打开关联对话"],
    ["Open parent conversation", "打开父对话"],
    ["Paste authorization code", "粘贴授权码"],
    ["Pin / Unpin Conversation", "固定/取消固定对话"],
    ["Plugin panel is stopped.", "插件面板已停止。"],
    ["Project name. E.g. Tasks", "项目名称，例如 Tasks"],
    ["Query param is required.", "查询参数不能为空。"],
    ["Remote Control Instances", "远程控制实例"],
    ["Remote devices connected", "远程设备已连接"],
    ["Rename This Conversation", "重命名此对话"],
    ["Reset Conversation State", "重置对话状态"],
    ["Resolving permissions...", "正在解析权限…"],
    ["Retrieving Browser Pages", "正在获取浏览器页面"],
    ["Runs when a session ends", "在会话结束时运行"],
    ["Scrolled down in Browser", "已在浏览器中向下滚动"],
    ["Search Recent Workspaces", "搜索最近的工作区"],
    ["Search customizations...", "搜索自定义项..."],
    ["Search past worktrees...", "搜索以往工作树…"],
    ["Search workspace folders", "搜索工作区文件夹"],
    ["Searching older messages", "正在搜索较早的消息"],
    ["Select Next Conversation", "选择下一个对话"],
    ["Selected element preview", "所选元素预览"],
    ["Sending input to command", "正在向命令发送输入"],
    ["Show Conversation Picker", "显示对话选择器"],
    ["Show Third Party Notices", "显示第三方声明"],
    ["Sign out of this server?", "要退出登录此服务器吗？"],
    ["Too many files to upload", "要上传的文件过多"],
    ["Updated sidebar grouping", "已更新侧边栏分组方式"],
    ["Uploaded to Google Drive", "已上传到 Google Drive"],
    ["Validating setup script…", "正在验证设置脚本…"],
    ["View could not be opened", "无法打开视图"],
    ["What best describes you?", "哪项最符合你的情况？"],
    ["Work in a Cog workspace.", "在 Cog 工作区中工作。"],
    ["Workspace Command Access", "工作区命令访问"],
    ["Yes, allow for this task", "是，在此任务中允许"],
    ["Yes, allow this download", "是，允许此次下载"],
    ["Your Plan: Google AI Pro", "您的方案：Google AI Pro"],
    ["view full search results", "查看完整搜索结果"],
    ["(opens in your browser)", "（在浏览器中打开）"],
    ["+ Add Repository policy", "+ 添加代码库策略"],
    ["Accept suggestion (Tab)", "接受建议 (Tab)"],
    ["Add to Antigravity Chat", "添加到 Antigravity 对话"],
    ["Address bar suggestions", "地址栏建议"],
    ["Advanced Command Access", "高级命令访问"],
    ["Agent execution failed.", "智能体执行失败。"],
    ["Allow reading this URL?", "允许读取此 URL？"],
    ["Amend and Upload Failed", "修订并上传失败"],
    ["Antigravity (AGY) Style", "Antigravity (AGY) 风格"],
    ["Antigravity: Signed out", "Antigravity：已退出登录"],
    ["Authentication Required", "需要身份验证"],
    ["Authentication required", "需要身份验证"],
    ["Automatic update checks", "自动检查更新"],
    ["Back to Cookies by Site", "返回各网站的 Cookie"],
    ["Back to Scheduled Tasks", "返回定时任务"],
    ["Background color picker", "背景色选择器"],
    ["Browser Actuation Rules", "浏览器操作规则"],
    ["Browser Subagent Viewer", "浏览器子智能体查看器"],
    ["Browser Use unavailable", "浏览器使用不可用"],
    ["Browser actuation rules", "浏览器操作规则"],
    ["Bundle contents updated", "组合包内容已更新"],
    ["Checking command status", "正在检查命令状态"],
    ["Click again in the app.", "在应用中再次点击。"],
    ["Close Tabs to the Right", "关闭右侧标签页"],
    ["Comment for Antigravity", "为 Antigravity 添加评论"],
    ["Conversation Unarchived", "对话已取消归档"],
    ["Copy OAuth redirect URI", "复制 OAuth 重定向 URI"],
    ["Copy error to clipboard", "将错误复制到剪贴板"],
    ["Create a new rule file.", "创建新规则文件。"],
    ["Create a project first.", "请先创建项目。"],
    ["Creating environment...", "正在创建环境…"],
    ["Customizations & Skills", "自定义与技能"],
    ["Customize Global Skills", "自定义全局技能"],
    ["Deny setting up browser", "拒绝设置浏览器"],
    ["Edit Conversation Title", "编辑对话标题"],
    ["Enable Demo Mode (Beta)", "启用演示模式（测试版）"],
    ["Enable Sounds for Agent", "启用智能体提示音"],
    ["Enable Terminal Sandbox", "启用终端沙盒"],
    ["Enable sounds for agent", "启用智能体提示音"],
    ["Enter directory path...", "输入目录路径..."],
    ["Executed notebook cells", "已执行 Notebook 单元格"],
    ["Extracting DOM elements", "正在提取 DOM 元素"],
    ["Failed to delete skill.", "未能删除 Skill。"],
    ["Failed to load comments", "加载评论失败"],
    ["Failed to process image", "未能处理图片"],
    ["Failed to save changes.", "未能保存更改。"],
    ["Failed to start sign-in", "未能启动登录"],
    ["Fetched network request", "已获取网络请求"],
    ["Final result screenshot", "最终结果屏幕截图"],
    ["Foreground color picker", "前景色选择器"],
    ["Fork Environment Notice", "Fork 环境通知"],
    ["Found in This Workspace", "在此工作区中找到"],
    ["Generate Commit Message", "生成提交说明"],
    ["Generated image preview", "生成的图片预览"],
    ["Google Cloud Project ID", "Google Cloud 项目 ID"],
    ["Google Doc · Design Doc", "Google 文档 · 设计文档"],
    ["Grant repository access", "授予代码库访问权限"],
    ["Hide Whitespace Changes", "隐藏空白更改"],
    ["Higher limits on AI Pro", "AI Pro 提供更高用量限额"],
    ["Insufficient AI Credits", "AI 点数不足"],
    ["Jump to Previous Prompt", "跳转到上一个提示"],
    ["Loading computer steps…", "正在加载电脑步骤…"],
    ["Loading newer messages…", "正在加载较新的消息…"],
    ["Loading older messages…", "正在加载较早的消息…"],
    ["Log in to use the agent", "请登录以使用智能体"],
    ["Manage project folders.", "管理项目文件夹。"],
    ["Markdown Artifact Width", "Markdown 产物宽度"],
    ["Markdown artifact width", "Markdown 产物宽度"],
    ["Marketplace Gallery URL", "插件市场列表 URL"],
    ["More cloud environments", "更多云端环境"],
    ["Moved conversation down", "已将对话下移"],
    ["Moving Mouse in Browser", "正在浏览器中移动鼠标"],
    ["New Conversation Button", "“新建对话”按钮"],
    ["New conversation button", "“新建对话”按钮"],
    ["No extensions available", "没有可用扩展"],
    ["No pinned conversations", "暂无固定的对话"],
    ["No resources added yet.", "尚未添加任何资源。"],
    ["No shared path provided", "未提供共享路径"],
    ["No skills or rules yet.", "暂无 Skill 或规则。"],
    ["Open Keyboard Shortcuts", "打开键盘快捷键"],
    ["Open System Preferences", "打开系统偏好设置"],
    ["Open Workspace Selector", "打开工作区选择器"],
    ["Open browser screenshot", "打开浏览器屏幕截图"],
    ["Open in Antigravity IDE", "在 Antigravity IDE 中打开"],
    ["Optional boolean filter", "可选布尔筛选条件"],
    ["Plugin Operation Error:", "插件操作错误："],
    ["Plugin contents updated", "插件内容已更新"],
    ["Plugin view unavailable", "插件视图不可用"],
    ["Powered by Gemini Live.", "由 Gemini Live 提供支持。"],
    ["Preparing pairing code…", "正在准备配对码…"],
    ["Previous Side Panel Tab", "上一个侧边栏标签页"],
    ["Queued Message Delivery", "排队消息发送"],
    ["Redo Inline Diff Change", "重做行内差异更改"],
    ["Refresh all credentials", "刷新所有凭据"],
    ["Refreshing Browser page", "正在刷新浏览器页面"],
    ["Remote Control settings", "远程控制设置"],
    ["Remote device connected", "远程设备已连接"],
    ["Resizing Browser window", "正在调整浏览器窗口大小"],
    ["Resolve conflicts first", "请先解决冲突"],
    ["Retrieved Browser Pages", "已获取浏览器页面"],
    ["Scheduled run finished.", "定时运行已完成。"],
    ["Scrolling up in Browser", "正在浏览器中向上滚动"],
    ["Search conversations...", "搜索对话…"],
    ["Search file contents...", "搜索文件内容…"],
    ["Settings search results", "设置搜索结果"],
    ["Show Whitespace Changes", "显示空白更改"],
    ["Show or Hide Extensions", "显示或隐藏扩展"],
    ["Side Question Selection", "针对所选内容提出侧边问题"],
    ["Side question answered.", "侧边提问已回答。"],
    ["Sign in to Google Drive", "登录 Google Drive"],
    ["Standalone Conversation", "独立对话"],
    ["Starting computer view…", "正在启动电脑视图…"],
    ["Stop Recording and Send", "停止录音并发送"],
    ["Subagent needs approval", "子智能体需要批准"],
    ["Switch to This Computer", "切换到此计算机"],
    ["Thanks for the feedback", "感谢您的反馈"],
    ["This page isn’t working", "该网页无法正常运作"],
    ["Toggle Project Selector", "切换项目选择器"],
    ["Type to search settings", "输入内容以搜索设置"],
    ["UI view does not exist.", "UI 视图不存在。"],
    ["Undo Inline Diff Change", "撤销行内差异更改"],
    ["Unpin This Conversation", "取消固定此对话"],
    ["Updates to your sidebar", "侧边栏更新"],
    ["Use Advanced SSO Config", "使用高级 SSO 配置"],
    ["Workspace File Explorer", "工作区文件资源管理器"],
    ["Workspace setup warning", "工作区设置警告"],
    ["Yes, save rule globally", "是，全局保存规则"],
    ["Announcements and tips", "公告和提示"],
    ["Antigravity - Settings", "Antigravity - 设置"],
    ["Artifact Review Policy", "产物审核策略"],
    ["Attach terminal output", "附加终端输出"],
    ["Authentication expired", "身份验证已过期"],
    ["Authorization Required", "需要授权"],
    ["Auto-Open Edited Files", "自动打开已编辑文件"],
    ["Back to Customizations", "返回自定义项"],
    ["Background Task Output", "后台任务输出"],
    ["Better solution & code", "方案与代码质量更好"],
    ["Browse the Marketplace", "浏览插件市场"],
    ["Browser File Downloads", "浏览器文件下载"],
    ["Browser Use suggestion", "浏览器使用建议"],
    ["Cancel Sending Message", "取消发送消息"],
    ["Checked command status", "已检查命令状态"],
    ["Checking app identity…", "正在检查应用身份…"],
    ["Checking availability…", "正在检查可用性…"],
    ["Close Tabs to the Left", "关闭左侧标签页"],
    ["Collapse Questionnaire", "折叠问卷"],
    ["Conversation Telemetry", "对话遥测"],
    ["Copied version details", "已复制版本详情"],
    ["Copy the trajectory ID", "复制轨迹 ID"],
    ["Copy this subtree JSON", "复制此子树的 JSON"],
    ["Couldn't load branches", "无法加载分支"],
    ["Couldn't load cookies.", "无法加载 Cookie。"],
    ["Custom flag to turn on", "要启用的自定义标志"],
    ["Default Cog Repository", "默认 Cog 仓库"],
    ["Default Customizations", "默认自定义项"],
    ["Delete all recordings?", "确定要删除所有录音吗？"],
    ["Disable Text Selection", "停用文本选择"],
    ["Downloads, in progress", "下载内容，正在进行"],
    ["Duplicate project name", "项目名称重复"],
    ["Edit permission target", "编辑权限目标"],
    ["Error editing notebook", "编辑 Notebook 时出错"],
    ["Error reading notebook", "读取 Notebook 时出错"],
    ["Expand queued messages", "展开排队消息"],
    ["Extracted DOM elements", "已提取 DOM 元素"],
    ["Failed to load plugins", "未能加载插件"],
    ["Failed to load threads", "未能加载线程"],
    ["Failed to save project", "保存项目失败"],
    ["Fewer than 1,000 users", "少于 1,000 位用户"],
    ["Fork in Current Folder", "在当前文件夹中 Fork"],
    ["Full output written to", "完整输出已写入"],
    ["Guided model selection", "引导式模型选择"],
    ["Hide Thumbnail Sidebar", "隐藏缩略图边栏"],
    ["Highlight After Accept", "接受后高亮"],
    ["Instructions and tools", "指令和工具"],
    ["Invalid notebook JSON.", "Notebook JSON 无效。"],
    ["Loading MCP servers...", "正在加载 MCP 服务器…"],
    ["Loading browser steps…", "正在加载浏览器步骤…"],
    ["Loading newer messages", "正在加载较新的消息"],
    ["Loading token usage...", "正在加载 token 使用情况…"],
    ["Marketplace Search URL", "插件市场列表 URL"],
    ["Minimize side question", "最小化侧边提问"],
    ["Model Context Protocol", "模型上下文协议 (MCP)"],
    ["Model selector loading", "正在加载模型选择器"],
    ["More thorough research", "调研更全面深入"],
    ["Move Conversation Down", "向下移动对话"],
    ["Moved Mouse in Browser", "已在浏览器中移动鼠标"],
    ["My Custom Gemini Model", "我的自定义 Gemini 模型"],
    ["Native audio dictation", "原生音频听写"],
    ["No artifacts generated", "尚未生成产物"],
    ["No conversations found", "未找到任何对话"],
    ["No matching identities", "无匹配的身份"],
    ["No matching workspaces", "未找到匹配的工作区"],
    ["No more older messages", "没有更多较早的消息"],
    ["No resources available", "没有可用的资源"],
    ["Open Browser (Preview)", "打开浏览器 (预览)"],
    ["Open in Remote Control", "在远程控制中打开"],
    ["Open on another device", "在其他设备上打开"],
    ["Open side-by-side view", "打开并排视图"],
    ["Opening URL in Browser", "正在浏览器中打开 URL"],
    ["PR details unavailable", "PR 详情不可用"],
    ["Pay-as-you-go enabled.", "已启用随用随付。"],
    ["Pick at most 2 reasons", "最多选择 2 个原因"],
    ["Playback speed (< / >)", "播放速度 (< / >)"],
    ["Plugin update required", "需要更新插件"],
    ["Previous completed app", "上一个已完成的应用"],
    ["Previous side question", "上一个侧边提问"],
    ["Project already exists", "项目已存在"],
    ["Queued message deleted", "排队消息已删除"],
    ["Ready for your review.", "已就绪，请您审阅。"],
    ["Refresh customizations", "刷新自定义项"],
    ["Refresh plan and quota", "刷新方案和配额"],
    ["Refreshed Browser page", "已刷新浏览器页面"],
    ["Remote agents are busy", "远程智能体正忙"],
    ["Resetting Gemini usage", "正在重置 Gemini 用量"],
    ["Resized Browser window", "已调整浏览器窗口大小"],
    ["Resume 1 comment draft", "继续编辑 1 份评论草稿"],
    ["Runs before tool calls", "在工具调用前运行"],
    ["Scrolled up in Browser", "已在浏览器中向上滚动"],
    ["Search across files...", "跨文件搜索..."],
    ["Search for commands...", "搜索命令…"],
    ["Search workspace files", "搜索工作区文件"],
    ["Sent to Chief of Staff", "已发送给统筹助手"],
    ["Settings → Permissions", "设置 → 权限"],
    ["Show Browser Allowlist", "显示浏览器允许列表"],
    ["Show Selection Actions", "显示选择操作"],
    ["Show Thumbnail Sidebar", "显示缩略图边栏"],
    ["Show in the list again", "再次在列表中显示"],
    ["Side Pane UI Available", "侧边栏界面可用"],
    ["Sync and Upload Failed", "同步并上传失败"],
    ["This cannot be undone.", "此操作无法撤销。"],
    ["This chat is archived.", "此对话已归档。"],
    ["This field is required", "此字段为必填项"],
    ["Toggle Developer Tools", "切换开发者工具"],
    ["Toggle Virtual Machine", "切换虚拟机"],
    ["Toggle Voice Recording", "切换录音"],
    ["Type a message to send", "输入消息即可发送"],
    ["Upload to Google Drive", "上传到 Google Drive"],
    ["Use regular expression", "使用正则表达式"],
    ["Voice mode in progress", "语音模式进行中"],
    ["Waiting for user input", "正在等待用户输入"],
    ["Waiting for your input", "正在等待您的输入"],
    ["Weekly Limit Remaining", "剩余周额度"],
    ["When something happens", "发生事件时"],
    ["Work in a New Worktree", "在新工作树中工作"],
    ["Workspace URI Switcher", "工作区 URI 切换器"],
    ["available run location", "可用的运行位置"],
    ["quota and credits data", "配额和点数数据"],
    ["1 new agent available", "有 1 个新智能体可用"],
    ["10-digit pairing code", "10 位数配对码"],
    ["ABFS Workspace (Beta)", "ABFS 工作区（测试版）"],
    ["About thinking effort", "关于思考力度"],
    ["Accept Focused Change", "接受当前聚焦的更改"],
    ["Actuation Permissions", "操作权限"],
    ["Add Selection to Chat", "将所选内容添加到对话"],
    ["Add custom MCP server", "添加自定义 MCP 服务器"],
    ["Allow in Conversation", "在本次对话中允许"],
    ["Approved — continuing", "已批准，正在继续"],
    ["At Mention Code Block", "@提及代码块"],
    ["At mention code block", "@提及代码块"],
    ["Auto-Execution Policy", "自动执行策略"],
    ["Available in a moment", "即将可用"],
    ["Binary file not shown", "二进制文件未显示"],
    ["Chief of Staff canvas", "统筹助手画布"],
    ["Choose a Subscription", "选择订阅"],
    ["Claude and GPT Models", "Claude 和 GPT 模型"],
    ["Claude and GPT models", "Claude 和 GPT 模型"],
    ["Click to disable tool", "点击即可停用工具"],
    ["Commit staged changes", "提交已暂存的更改"],
    ["Complete verification", "完成验证"],
    ["Computer access ready", "电脑访问权限已就绪"],
    ["Configure Your Editor", "配置编辑器"],
    ["Confirm Window Reload", "确认重新加载窗口"],
    ["Confirmation required", "需要确认"],
    ["Conversation Archived", "对话已归档"],
    ["Conversation resolved", "对话已解决"],
    ["Cookies and site data", "Cookie 和网站数据"],
    ["Copy Config File Path", "复制配置文件路径"],
    ["Copy raw string value", "复制原始字符串值"],
    ["Couldn't load message", "无法加载消息"],
    ["Couldn't search files", "无法搜索文件"],
    ["Create CitC Workspace", "创建 CitC 工作区"],
    ["Customizations source", "自定义项来源"],
    ["Default Workspace VCS", "默认工作区 VCS"],
    ["Delete ABFS Workspace", "删除 ABFS 工作区"],
    ["Delete Network Secret", "删除网络密钥"],
    ["Describe your changes", "描述您的更改"],
    ["Discard comment draft", "舍弃评论草稿"],
    ["Embedding Limitations", "嵌入限制"],
    ["Enable Remote Control", "启用远程控制"],
    ["Enable Text Selection", "启用文本选择"],
    ["Enter project name...", "请输入项目名称…"],
    ["Environment variables", "环境变量"],
    ["Error while searching", "搜索时出错"],
    ["Experimental Features", "实验性功能"],
    ["Experimental features", "实验性功能"],
    ["Failed to attach file", "未能附加文件"],
    ["Failed to cancel task", "未能取消任务"],
    ["Failed to fetch diffs", "未能获取差异"],
    ["Failed to render math", "未能渲染数学公式"],
    ["Fallback Summary Used", "已使用备用摘要"],
    ["File name is required", "文件名不能为空"],
    ["File path breadcrumbs", "文件路径面包屑导航"],
    ["Fork in New Workspace", "在新工作区中派生"],
    ["GitHub: not signed in", "GitHub：未登录"],
    ["Global (all projects)", "全局（所有项目）"],
    ["Go to global settings", "前往全局设置"],
    ["Google Privacy Policy", "Google 隐私权政策"],
    ["Google3 Configuration", "Google3 配置"],
    ["Hide Seasonal Touches", "隐藏季节性点缀"],
    ["Import to Antigravity", "导入到 Antigravity"],
    ["Installed MCP Servers", "已安装的 MCP 服务器"],
    ["List Network Requests", "网络请求列表"],
    ["Listed in Your Config", "已列入您的配置"],
    ["Live chat in progress", "Live 对话进行中"],
    ["Loaded older messages", "已加载较早的消息"],
    ["Loading Chrome sites…", "正在加载 Chrome 网站…"],
    ["Loading Repositories…", "正在加载代码库…"],
    ["Loading trajectory...", "正在加载轨迹…"],
    ["Match Whole Word (ab)", "全字匹配 (ab)"],
    ["Model quota exhausted", "模型配额已耗尽"],
    ["More feedback options", "更多反馈选项"],
    ["Mouse button released", "已释放鼠标按钮"],
    ["Moved conversation up", "已将对话上移"],
    ["No browser pages open", "没有打开的浏览器页面"],
    ["No bundles available.", "暂无可用组合包。"],
    ["No custom agents yet.", "暂无自定义智能体。"],
    ["No environments found", "未找到环境"],
    ["No folders added yet.", "尚未添加任何文件夹。"],
    ["No mic audio detected", "未检测到麦克风音频"],
    ["No plugins available.", "暂无可用插件。"],
    ["No previous worktrees", "暂无以往工作树"],
    ["No repositories found", "未找到任何代码库"],
    ["Notification Settings", "通知设置"],
    ["Notification settings", "通知设置"],
    ["Open Browser Settings", "打开浏览器设置"],
    ["Open Image in New Tab", "在新标签页中打开图片"],
    ["Open in Notebook View", "在 Notebook 视图中打开"],
    ["Open project settings", "打开项目设置"],
    ["Opened URL in Browser", "已在浏览器中打开 URL"],
    ["Orchestrator Settings", "编排器设置"],
    ["Original conversation", "原始对话"],
    ["Other sign-in options", "其他登录选项"],
    ["Permissions & domains", "权限和域名"],
    ["Pin This Conversation", "固定此对话"],
    ["Pin this conversation", "固定此对话"],
    ["Plan upgrade required", "需要升级方案"],
    ["Previous Aux Pane Tab", "上一个辅助窗格标签页"],
    ["Prohibited Use Policy", "禁止使用政策"],
    ["Pull request creation", "创建 Pull Request"],
    ["Reason for opting out", "停用原因"],
    ["Refresh custom agents", "刷新自定义智能体"],
    ["Regroup Google3 Chats", "重新对 Google3 聊天分组"],
    ["Reject Focused Change", "拒绝当前聚焦的更改"],
    ["Remove from Workspace", "从工作区中移除"],
    ["Reset All to Defaults", "全部重置为默认设置"],
    ["Resize terminal panes", "调整终端面板大小"],
    ["Resuming environment…", "正在恢复环境…"],
    ["Run in a new worktree", "在新的 Worktree 中运行"],
    ["Runs after tool calls", "在工具调用后运行"],
    ["Runs on this computer", "在此计算机上运行"],
    ["Sandbox Allow Network", "允许沙盒访问网络"],
    ["Save audio recordings", "保存录音"],
    ["Search automations...", "搜索自动化..."],
    ["Search or enter a URL", "搜索或输入 URL"],
    ["Select Chrome profile", "选择 Chrome 配置文件"],
    ["Select CitC Workspace", "选择 CitC 工作区"],
    ["Select Default Branch", "选择默认分支"],
    ["Send Terminal to Chat", "将终端发送到聊天"],
    ["Sent input to command", "已向命令发送输入"],
    ["Set up authentication", "设置身份验证"],
    ["Set up my environment", "设置我的环境"],
    ["Show in File Explorer", "在文件资源管理器中显示"],
    ["Side question message", "侧边提问消息"],
    ["Signed in with Google", "已使用 Google 账号登录"],
    ["Something went wrong!", "出现问题！"],
    ["Something went wrong.", "出了点问题。"],
    ["Start Voice Recording", "开始录音"],
    ["Starting Computer Use", "正在启动电脑操作"],
    ["Starting the browser…", "正在启动浏览器…"],
    ["Steer while it works…", "在处理时随时引导…"],
    ["Subagent Conversation", "子智能体对话"],
    ["Suggestions in Editor", "编辑器内联建议"],
    ["Target text in PDF...", "在 PDF 中查找文本..."],
    ["Terminal: Add to Chat", "终端：添加到聊天"],
    ["Toggle Auxiliary Pane", "切换辅助面板"],
    ["Toggle Model Selector", "切换模型选择器"],
    ["Toggle Overview Panel", "显示/隐藏概览面板"],
    ["Toggle Terminal Panel", "切换终端面板"],
    ["Trajectory Debug View", "轨迹调试视图"],
    ["UI Plugin (SidePanel)", "UI 插件（侧边栏）"],
    ["Untitled Conversation", "无标题对话"],
    ["Untitled conversation", "无标题对话"],
    ["Validation timed out.", "验证超时。"],
    ["Verification required", "需要验证"],
    ["View network requests", "查看网络请求"],
    ["View site information", "查看网站信息"],
    ["Voice dictation error", "语音听写错误"],
    ["Warm and approachable", "温暖亲和"],
    ["What's in this bundle", "此组合包包含的内容"],
    ["Workspace File Access", "工作区文件访问"],
    ["Workspaces (Archived)", "工作区（已归档）"],
    ["Yes, and always allow", "是，并始终允许"],
    ["Your own OAuth client", "您自己的 OAuth 客户端"],
    ["opens in your browser", "在你的浏览器中打开"],
    ["troubleshooting guide", "故障排除指南"],
    ["(opens in a new tab)", "（在新标签页中打开）"],
    ["1 project invitation", "1 个项目邀请"],
    ["ABFS mount directory", "ABFS 挂载目录"],
    ["Active Browser pages", "活动的浏览器页面"],
    ["Add Context to Agent", "向智能体添加上下文"],
    ["Advanced File Access", "高级文件访问"],
    ["Agent Auto-Fix Lints", "智能体自动修复 Lint 错误"],
    ["Antigravity Settings", "Antigravity 设置"],
    ["Archive Conversation", "归档对话"],
    ["Archive conversation", "归档对话"],
    ["Ask for a follow-up…", "继续追问…"],
    ["Available workspaces", "可用工作区"],
    ["Blocked, needs input", "已阻止，需要输入"],
    ["Browse MCP resources", "浏览 MCP 资源"],
    ["Bundled With the App", "随应用附带"],
    ["Cancel questionnaire", "取消问卷"],
    ["Canceled bookmark of", "已取消添加书签："],
    ["Canceled creation of", "已取消创建"],
    ["Canceled deletion of", "已取消删除"],
    ["Capture Console Logs", "捕获控制台日志"],
    ["Certificate is valid", "证书有效"],
    ["Choice already saved", "选择已保存"],
    ["Clear Browsing Data?", "要清除浏览数据吗？"],
    ["Click to enable tool", "点击即可启用工具"],
    ["Collapse All Folders", "收起所有文件夹"],
    ["Command Setup Script", "命令设置脚本"],
    ["Command setup script", "命令设置脚本"],
    ["Comment on Selection", "评论所选内容"],
    ["Configuration saved.", "配置已保存。"],
    ["Configure MCP Server", "配置 MCP 服务器"],
    ["Connect to SSH Host…", "连接到 SSH 主机…"],
    ["Connection is secure", "连接是安全的"],
    ["Continue with Google", "使用 Google 账号继续"],
    ["Controlled elsewhere", "已在别处控制"],
    ["Conversation History", "对话历史记录"],
    ["Conversation snoozed", "对话已延后"],
    ["Coordinator settings", "协调器设置"],
    ["Copy Conversation ID", "复制对话 ID"],
    ["Copy section content", "复制章节内容"],
    ["Copy version details", "复制版本详情"],
    ["Create Cloud Project", "创建云端项目"],
    ["Create Cog Workspace", "创建 Cog 工作区"],
    ["Create a JJ worktree", "创建 JJ 工作树"],
    ["Creating terminal...", "正在创建终端..."],
    ["Custom Context Menus", "自定义上下文菜单"],
    ["Custom configuration", "自定义配置"],
    ["Custom context menus", "自定义上下文菜单"],
    ["Customizations views", "自定义视图"],
    ["Default (Gemini Pro)", "默认 (Gemini Pro)"],
    ["Delete Side Question", "删除侧边提问"],
    ["Delete side question", "删除侧边提问"],
    ["Deleted conversation", "已删除的对话"],
    ["Dismiss notification", "关闭通知"],
    ["Download Diagnostics", "下载诊断信息"],
    ["Drop to add to group", "拖放到此处即可添加到分组"],
    ["Embedded web preview", "嵌入式网页预览"],
    ["Enable Browser Tools", "启用浏览器工具"],
    ["Enable Notifications", "启用通知"],
    ["Encountered an error", "遇到错误"],
    ["Enter URL pattern...", "输入 URL 匹配模式..."],
    ["Enter device name...", "输入设备名称…"],
    ["Environment Variable", "环境变量"],
    ["Equalize Split Panes", "均分拆分面板"],
    ["Error Loading Models", "加载模型时出错"],
    ["Expand Questionnaire", "展开问卷"],
    ["Extension Is Loading", "扩展正在加载"],
    ["Failed to load image", "未能加载图片"],
    ["Failed to load media", "未能加载媒体"],
    ["Failed to load video", "视频加载失败"],
    ["Failed to stop agent", "未能停止智能体"],
    ["Fewer than 100 users", "少于 100 位用户"],
    ["Find in Conversation", "在对话中查找"],
    ["Folder doesn't exist", "文件夹不存在"],
    ["Go Explorer: Refresh", "Go 资源管理器: 刷新"],
    ["Harness per Response", "每个回复的执行框架"],
    ["Included with plugin", "插件附带的权限"],
    ["Installed separately", "已单独安装"],
    ["Knowledge Generation", "知识库生成"],
    ["Loading instances...", "正在加载实例…"],
    ["Loading resources...", "正在加载资源…"],
    ["Loading worktrees...", "正在加载工作树…"],
    ["MCP Servers Disabled", "MCP 服务器已禁用"],
    ["Marketplace Item URL", "插件市场单项 URL"],
    ["More toolbar actions", "更多工具栏操作"],
    ["Mouse button pressed", "已按下鼠标按钮"],
    ["Move Conversation Up", "向上移动对话"],
    ["Network Access Rules", "网络访问规则"],
    ["Network access rules", "网络访问规则"],
    ["No Plugins Available", "暂无可用插件"],
    ["No changes to review", "没有可审查的更改"],
    ["No conversations yet", "暂无对话"],
    ["No matching projects", "未找到匹配的项目"],
    ["No plugins available", "暂无可用插件"],
    ["No remote configured", "未配置远程仓库"],
    ["No updates available", "当前已是最新版本"],
    ["Notebook cell output", "笔记本单元格输出"],
    ["Nothing in this view", "此视图中暂无内容"],
    ["Open Agent on Reload", "重新加载时打开智能体"],
    ["Open Antigravity IDE", "打开 Antigravity IDE"],
    ["Open Chat with Agent", "打开与智能体的聊天"],
    ["Open Command Palette", "打开命令面板"],
    ["Open Editor Settings", "打开编辑器设置"],
    ["Open Link in New Tab", "在新标签页中打开链接"],
    ["Open a merge request", "打开合并请求"],
    ["Open in Preview Pane", "在预览窗格中打开"],
    ["Other Customizations", "其他自定义项"],
    ["Pairing code expired", "配对码已过期"],
    ["Paste a code instead", "改为粘贴授权码"],
    ["Pin Entire Workspace", "固定整个工作区"],
    ["Pinned Conversations", "已固定的对话"],
    ["Preparing tool calls", "正在准备工具调用"],
    ["Pull request actions", "Pull Request 操作"],
    ["Pull request numbers", "Pull Request 编号"],
    ["Quick Settings Panel", "快捷设置面板"],
    ["Recent Conversations", "近期对话"],
    ["Refresh skills paths", "刷新技能路径"],
    ["Remote Control Issue", "远程控制问题"],
    ["Remove your reaction", "移除你的回应"],
    ["Resize details panel", "调整详情面板大小"],
    ["Resolve conversation", "标记为已处理"],
    ["Restart Agent Server", "重启智能体服务器"],
    ["Restore Conversation", "还原对话"],
    ["Resume comment draft", "继续编辑评论草稿"],
    ["Runs on this machine", "在本机上运行"],
    ["Saved Gemini API key", "已保存的 Gemini API 密钥"],
    ["Scheduled automation", "定时自动化"],
    ["Scrolling in Browser", "正在浏览器中滚动"],
    ["Search Conversations", "搜索对话"],
    ["Search Repositories…", "搜索代码库…"],
    ["Search all convos...", "搜索全部对话..."],
    ["Search conversations", "搜索对话"],
    ["Search workspaces...", "搜索工作区…"],
    ["Select Billing Model", "选择结算模式"],
    ["Select Cog Workspace", "选择 Cog 工作区"],
    ["Select another model", "选择其他模型"],
    ["Settings Unavailable", "设置不可用"],
    ["Setup script failed.", "设置脚本运行失败。"],
    ["Show fewer resources", "显示较少资源"],
    ["Show in File Manager", "在文件管理器中显示"],
    ["Show or Hide Plugins", "显示或隐藏插件"],
    ["Show settings anyway", "仍要显示设置"],
    ["Software Engineering", "软件工程"],
    ["Something went wrong", "出了点问题"],
    ["Standalone Terminals", "独立终端"],
    ["Started Computer Use", "已启动电脑操作"],
    ["Stop Voice Recording", "停止录音"],
    ["Switch IDE Workspace", "切换 IDE 工作区"],
    ["Tab Gitignore Access", "Tab 键访问 .gitignore 排除文件"],
    ["Terminal: Select All", "终端：全选"],
    ["Toggle language list", "切换语言列表"],
    ["Type your own answer", "输入您自己的回答"],
    ["Unsandboxed commands", "沙箱外命令"],
    ["Untracked (Unstaged)", "未跟踪（未暂存）"],
    ["Updating all plugins", "正在更新所有插件"],
    ["Use Business Account", "使用企业账号"],
    ["View network request", "查看网络请求"],
    ["View or edit comment", "查看或编辑评论"],
    ["Voice engine address", "语音引擎地址"],
    ["Waiting for approval", "正在等待批准"],
    ["Waiting for subagent", "正在等待子智能体"],
    ["Where should it run?", "它应该在哪里运行？"],
    ["Workspace + Worktree", "工作区 + 工作树"],
    ["Workspace Web Access", "工作区网页访问"],
    ["Yes, allow this time", "是，仅允许这一次"],
    ["You're all caught up", "已全部处理完毕"],
    ["[Dev] GCP Project ID", "[开发] GCP 项目 ID"],
    ["e.g. App Environment", "例如：应用环境"],
    ["e.g. Service API Key", "例如：服务 API 密钥"],
    ["+ Add branch policy", "+ 添加分支策略"],
    ["ABFS workspace name", "ABFS 工作区名称"],
    ["Accent color picker", "强调色选择器"],
    ["Add Comment to Chat", "将评论添加到对话"],
    ["Advanced Web Access", "高级网页访问"],
    ["Agent security mode", "智能体安全模式"],
    ["All plugins updated", "所有插件均已更新"],
    ["App update required", "需要更新应用"],
    ["Ask a side question", "发起侧边提问"],
    ["Auto-proceeded with", "已自动继续处理"],
    ["Available in Remote", "Remote 中可用"],
    ["Back to Permissions", "返回权限设置"],
    ["Banked resets vault", "储备重置保险柜"],
    ["Certificate details", "证书详细信息"],
    ["Change conversation", "更改对话"],
    ["CitC Workspace Type", "CitC 工作区类型"],
    ["Citc workspace name", "CitC 工作区名称"],
    ["Clicking in Browser", "正在浏览器中点击"],
    ["Code Change Summary", "代码更改摘要"],
    ["Command is required", "命令为必填项"],
    ["Computer app access", "电脑应用访问权限"],
    ["Computer is working", "电脑正在运行"],
    ["Computer screenshot", "电脑屏幕截图"],
    ["Confident and clear", "自信清晰"],
    ["Connect to Cloudtop", "连接到 Cloudtop"],
    ["Connect to SSH Host", "连接到 SSH 主机"],
    ["Continue to Sign In", "继续登录"],
    ["Conversation picker", "对话选择器"],
    ["Copied to clipboard", "已复制到剪贴板"],
    ["Copy Workspace Name", "复制工作区名称"],
    ["Copy error messages", "复制错误消息"],
    ["Create New Workflow", "创建新工作流"],
    ["Creating workspace…", "正在创建工作区…"],
    ["Currently installed", "当前已安装"],
    ["Custom Agent Error:", "自定义智能体错误："],
    ["Customize Shortcuts", "自定义快捷键"],
    ["Delete Conversation", "要删除对话吗？"],
    ["Dictation languages", "语音输入语言"],
    ["Directory not shown", "目录未显示"],
    ["Document attachment", "文档附件"],
    ["Dragging in Browser", "正在浏览器中拖动"],
    ["Edit workspace name", "修改工作区名称"],
    ["Enable Sandbox Mode", "启用沙箱模式"],
    ["Enable sandbox mode", "启用沙箱模式"],
    ["Error while editing", "编辑文件时出错："],
    ["Error while viewing", "查看文件时出错："],
    ["Exit fullscreen (f)", "退出全屏 (f)"],
    ["Extension (VS Code)", "扩展 (VS Code)"],
    ["Failed precondition", "未满足前提条件"],
    ["Failed to read file", "未能读取文件"],
    ["Filter log lines...", "筛选日志行..."],
    ["Filter resources...", "筛选资源…"],
    ["Floating chat input", "悬浮对话输入框"],
    ["Follow the guide at", "请按照以下指南"],
    ["Fork in New Sandbox", "在新沙箱中 Fork"],
    ["Forked conversation", "Fork 对话"],
    ["Found references to", "已找到引用："],
    ["Get More AI Credits", "获取更多 AI 点数"],
    ["GitHub Repositories", "GitHub 代码库"],
    ["Google One Referral", "Google One 推荐计划"],
    ["Google One referral", "Google One 推荐计划"],
    ["Hide from this list", "从列表中隐藏"],
    ["Hide name and email", "隐藏姓名和邮箱"],
    ["Higher usage limits", "更高用量限额"],
    ["Jump to Next Prompt", "跳转到下一个提示"],
    ["Load older messages", "加载较早的消息"],
    ["Loading Antigravity", "正在加载 Antigravity"],
    ["Loading connectors…", "正在加载连接器…"],
    ["Loading licenses...", "正在加载许可证…"],
    ["Loading subagent...", "正在加载子智能体…"],
    ["Managed by a plugin", "由插件管理"],
    ["Markdown attachment", "Markdown 附件"],
    ["Mention suggestions", "提及建议"],
    ["Migrate your stuff?", "要迁移您的内容吗？"],
    ["Model quota reached", "已达到模型配额上限"],
    ["Modern Web Guidance", "现代 Web 开发指南"],
    ["Most relevant first", "最相关优先"],
    ["Needs your approval", "需要您的批准"],
    ["Network Permissions", "网络权限"],
    ["Next Side Panel Tab", "下一个侧边栏标签页"],
    ["No Models Available", "暂无可用模型"],
    ["No active terminals", "暂无活跃终端"],
    ["No background tasks", "暂无后台任务"],
    ["No changes to amend", "没有可修正的更改"],
    ["No events recorded.", "未记录任何事件。"],
    ["No longer available", "不再可用"],
    ["No matching results", "未找到匹配结果"],
    ["No models available", "暂无可用模型"],
    ["No project selected", "未选择项目"],
    ["No projects created", "尚未创建项目"],
    ["No recent downloads", "暂无近期下载内容"],
    ["No skills available", "暂无可用 Skill"],
    ["No workspaces found", "未找到任何工作区"],
    ["No workspaces open.", "未打开任何工作区。"],
    ["Number of responses", "回复数量"],
    ["Open Issue Reporter", "打开问题报告工具"],
    ["Open Project Picker", "打开项目选择器"],
    ["Open Remote Control", "打开远程控制"],
    ["Open System Browser", "打开系统浏览器"],
    ["Open a pull request", "打开 Pull Request"],
    ["Open in Code Search", "在代码搜索中打开"],
    ["Open in Preview Tab", "在预览标签页中打开"],
    ["Other Conversations", "其他对话"],
    ["Parent Conversation", "父对话"],
    ["Parent conversation", "父对话"],
    ["Permission Settings", "权限设置"],
    ["Permission decision", "权限决定"],
    ["Pinned Conversation", "已固定对话"],
    ["Placeholder env var", "占位符环境变量"],
    ["Plugins in Featured", "精选插件"],
    ["Preview unavailable", "预览不可用"],
    ["Projects (Archived)", "项目（已归档）"],
    ["Queued message sent", "排队消息已发送"],
    ["Refresh MCP servers", "刷新 MCP 服务器"],
    ["Reload this window.", "重新加载此窗口。"],
    ["Remote Control link", "远程控制链接"],
    ["Remove from Project", "从项目中移除"],
    ["Remove from history", "从历史记录中移除"],
    ["Rename Conversation", "重命名对话"],
    ["Reopen sign-in page", "重新打开登录页"],
    ["Retry loading media", "重试加载媒体"],
    ["Revert file changes", "还原文件更改"],
    ["Scrolled in Browser", "已在浏览器中滚动"],
    ["Search Chrome sites", "搜索 Chrome 网站"],
    ["Search Google Drive", "搜索 Google 云端硬盘"],
    ["Search shortcuts...", "搜索快捷键…"],
    ["See less in Plugins", "在“插件”中显示更少"],
    ["See more in Plugins", "在“插件”中查看更多"],
    ["Select an option...", "选择选项…"],
    ["Select your license", "选择许可证"],
    ["Send command input?", "要发送命令输入吗？"],
    ["Set up Google Drive", "配置 Google Drive"],
    ["Show 1 earlier step", "显示更早的 1 个步骤"],
    ["Show tool arguments", "显示工具参数"],
    ["Signed in in Chrome", "已在 Chrome 中登录"],
    ["Snooze conversation", "延后对话"],
    ["Snooze for 24 Hours", "延后 24 小时"],
    ["The tab was closed.", "标签页已关闭。"],
    ["Transcribing audio…", "正在转录音频…"],
    ["Trusted (inherited)", "受信任（继承）"],
    ["Typing into Browser", "正在键入到浏览器"],
    ["Unable to load PDF:", "无法加载 PDF："],
    ["Unknown Environment", "未知环境"],
    ["Upgrade to AI Ultra", "升级到 AI Ultra"],
    ["Upload Chain Failed", "上传链失败"],
    ["Upload Debug Bundle", "上传调试包"],
    ["Uploading to Drive…", "正在上传到 Drive…"],
    ["Use 1 banked reset?", "要使用 1 次储备重置吗？"],
    ["Use Global Settings", "使用全局设置"],
    ["User uploaded image", "用户上传的图片"],
    ["Username (optional)", "用户名（可选）"],
    ["Virtual File Viewer", "虚拟文件查看器"],
    ["When should it run?", "它应该何时运行？"],
    ["Write and edit docs", "撰写和编辑文档"],
    ["Your Remote setting", "您在“远程”中的设置"],
    ["e.g., /path/to/file", "例如：/path/to/file"],
    ["+ Add issue policy", "+ 添加 Issue 策略"],
    ["Account connected.", "账号已连接。"],
    ["Add Network Secret", "添加网络密钥"],
    ["Add Scheduled Task", "添加定时任务"],
    ["Add inline comment", "添加行内评论"],
    ["Added to allowlist", "已添加到允许列表"],
    ["Agent Conversation", "智能体对话"],
    ["Agent Host Address", "智能体主机地址"],
    ["Alphabetical (A-Z)", "按字母顺序 (A-Z)"],
    ["Analyzing Task Log", "正在分析任务日志"],
    ["Any error messages", "任何错误消息"],
    ["Artifact not found", "未找到产物"],
    ["Authorization code", "授权码"],
    ["Autocomplete Speed", "补全速度"],
    ["Automation backlog", "自动化积压"],
    ["Available licenses", "可用许可"],
    ["Back to all agents", "返回所有智能体"],
    ["Back to split view", "返回分屏视图"],
    ["Best of N Settings", "Best of N 设置"],
    ["Browser is working", "浏览器正在运行"],
    ["Browser screenshot", "浏览器屏幕截图"],
    ["Build new features", "构建新功能"],
    ["Capture Screenshot", "截取屏幕截图"],
    ["Chrome Binary Path", "Chrome 可执行文件路径"],
    ["Clear and friendly", "清晰亲切"],
    ["Clear search (Esc)", "清除搜索 (Esc)"],
    ["Click to Open Docs", "点击打开文档"],
    ["Click to view more", "点击查看更多"],
    ["Clicked in Browser", "已在浏览器中点击"],
    ["Close Terminal Tab", "关闭终端标签页"],
    ["Close skills panel", "关闭技能面板"],
    ["Cloud Conversation", "云端对话"],
    ["Configure Branches", "配置分支"],
    ["Configured servers", "已配置的服务器"],
    ["Connected just now", "刚刚连接"],
    ["Conversation Steps", "对话步骤"],
    ["Conversation Width", "对话宽度"],
    ["Conversation input", "对话输入"],
    ["Conversation steps", "对话步骤"],
    ["Conversation turns", "对话轮次"],
    ["Conversation width", "对话宽度"],
    ["Copied thread link", "已复制线程链接"],
    ["Copy Image Address", "复制图片地址"],
    ["Copy email address", "复制电子邮件地址"],
    ["Copy trajectory ID", "复制轨迹 ID"],
    ["Create New Project", "创建新项目"],
    ["Create with Prompt", "使用提示词创建"],
    ["Creating a Project", "正在创建项目"],
    ["Creating workspace", "正在创建工作区"],
    ["Customize Sections", "自定义分区"],
    ["Delete Permanently", "永久删除"],
    ["Disconnect account", "断开账号连接"],
    ["Dismiss suggestion", "关闭建议"],
    ["Dragged in Browser", "已在浏览器中拖动"],
    ["Enterprise Gateway", "企业网关"],
    ["Environment paused", "环境已暂停"],
    ["Error editing file", "编辑文件时出错"],
    ["Error viewing file", "查看文件时出错"],
    ["Executing notebook", "正在执行 Notebook："],
    ["Execution Identity", "执行身份"],
    ["Expand All Folders", "展开所有文件夹"],
    ["Failed to continue", "未能继续"],
    ["File Diff Comments", "文件差异评论"],
    ["Gemini quota reset", "Gemini 配额重置"],
    ["Getting scripts...", "正在获取脚本…"],
    ["GitHub Permissions", "GitHub 权限"],
    ["Global Permissions", "全局权限"],
    ["Global permissions", "全局权限"],
    ["Go Forward in Pane", "在窗格中前进"],
    ["Group By Workspace", "按工作区分组"],
    ["Hide earlier steps", "隐藏更早的步骤"],
    ["Idle Guard Warning", "空闲保护警告"],
    ["Import from Chrome", "从 Chrome 导入"],
    ["Insert in Terminal", "插入到终端"],
    ["Insert in terminal", "插入到终端"],
    ["Invalid auth token", "身份验证令牌无效"],
    ["Keyboard Shortcuts", "键盘快捷键"],
    ["Keyboard shortcuts", "键盘快捷键"],
    ["Loading bundles...", "正在加载组合包…"],
    ["Loading plugins...", "正在加载插件…"],
    ["MCP Install Error:", "MCP 安装错误："],
    ["MCP Restart Error:", "MCP 重启错误："],
    ["Manage Permissions", "管理权限"],
    ["Manage permissions", "管理权限"],
    ["Markdown view mode", "Markdown 视图模式"],
    ["Marketplace notice", "插件市场声明"],
    ["Microphone problem", "麦克风问题"],
    ["Migrate with Agent", "使用智能体迁移"],
    ["Most popular first", "最热门优先"],
    ["Moved to Resolved.", "已移至“已解决”。"],
    ["Mute Voice Speaker", "将语音扬声器静音"],
    ["New Remote Project", "新建远程项目"],
    ["New Scheduled Task", "新建定时任务"],
    ["Next Match (Enter)", "下一个匹配项 (Enter)"],
    ["Next completed app", "下一个已完成的应用"],
    ["Next match (Enter)", "下一个匹配项 (Enter)"],
    ["Next side question", "下一个侧边提问"],
    ["No answer provided", "未提供回答"],
    ["No apps available.", "暂无可用应用。"],
    ["No automations yet", "暂无自动化任务"],
    ["No commit to amend", "没有可修正的提交"],
    ["No commits to push", "没有可推送的提交"],
    ["No events recorded", "未记录任何事件"],
    ["No folder selected", "未选择文件夹"],
    ["No logs available.", "暂无可用日志。"],
    ["Open Browser Setup", "打开浏览器设置"],
    ["Open Fig Workspace", "打开 Fig 工作区"],
    ["Open image preview", "打开图片预览"],
    ["Open in New Window", "在新窗口中打开"],
    ["Open in Side Panel", "在侧边栏中打开"],
    ["Open settings menu", "打开设置菜单"],
    ["Open video preview", "打开视频预览"],
    ["Orchestrator Model", "编排器模型"],
    ["Other conversation", "其他对话"],
    ["Other plan options", "其他方案选项"],
    ["Outside of Project", "不在项目中"],
    ["Paste .env entries", "粘贴 .env 条目"],
    ["Permanently delete", "永久删除"],
    ["Permission Details", "权限详情"],
    ["Pick this back up…", "接着上次继续…"],
    ["Pin Entire Project", "固定整个项目"],
    ["Plan Review Policy", "计划审核策略"],
    ["Playback available", "回放可用"],
    ["Plugin permissions", "插件权限"],
    ["Previous Worktrees", "以往工作树"],
    ["Proceed in Sandbox", "在沙箱中继续"],
    ["Project + Worktree", "项目 + 工作树"],
    ["Remote Agents Data", "远程智能体数据"],
    ["Remote Permissions", "远程权限"],
    ["Remove from Recent", "从最近使用中移除"],
    ["Rendering playback", "正在渲染回放"],
    ["Reset Gemini usage", "重置 Gemini 用量"],
    ["Resource exhausted", "资源已耗尽"],
    ["Resume environment", "恢复环境"],
    ["Review permissions", "检查权限"],
    ["Save Configuration", "保存配置"],
    ["Saving your choice", "正在保存您的选择"],
    ["Screen Reader Mode", "屏幕阅读器模式"],
    ["Screen reader mode", "屏幕阅读器模式"],
    ["Search Workspaces…", "搜索工作区…"],
    ["Search projects...", "搜索项目…"],
    ["Search settings...", "搜索设置…"],
    ["Searched for files", "已搜索文件"],
    ["Select Environment", "选择环境"],
    ["Select Resource(s)", "选择资源"],
    ["Select environment", "选择环境"],
    ["Semantic searching", "正在语义搜索"],
    ["Show all resources", "显示所有资源"],
    ["Side Panel Preview", "侧边栏预览"],
    ["Signed-in accounts", "已登录的账号"],
    ["Sites with cookies", "存有 Cookie 的网站列表"],
    ["Skill Custom Paths", "技能自定义路径"],
    ["Sort Conversations", "排序对话"],
    ["Starting computer…", "正在启动电脑…"],
    ["Starting terminal…", "正在启动终端…"],
    ["Steps to Reproduce", "重现步骤"],
    ["Stop All Subagents", "停止全部子智能体"],
    ["Stop Side Question", "停止侧边提问"],
    ["Stop side question", "停止侧边提问"],
    ["Stop transcription", "停止转录"],
    ["Stream and control", "流式传输与控制"],
    ["System default app", "系统默认应用"],
    ["Terminal Placement", "终端位置"],
    ["Terminal placement", "终端位置"],
    ["Terms and Privacy:", "条款与隐私："],
    ["Thread link copied", "已复制线程链接"],
    ["Toggle File Viewer", "切换文件查看器"],
    ["Toggle Inline Diff", "切换行内差异"],
    ["Try Knowledge Work", "试用 Knowledge Work"],
    ["Turn Off Auto Save", "关闭自动保存"],
    ["Typed into Browser", "已键入到浏览器"],
    ["Undo to this point", "撤销到此处"],
    ["Unmute Antigravity", "取消 Antigravity 静音"],
    ["Unnamed MCP Server", "未命名 MCP 服务器"],
    ["Unpin Conversation", "取消固定对话"],
    ["Unpin conversation", "取消固定对话"],
    ["Upgrade for access", "升级以获取访问权限"],
    ["Use enterprise SSO", "使用企业 SSO"],
    ["Value is required.", "值不能为空。"],
    ["Verbose Agent Chat", "详细智能体聊天"],
    ["Verbose agent chat", "详细智能体聊天"],
    ["Waking in 3 hours.", "将在 3 小时后唤醒。"],
    ["What should it do?", "它应该做什么？"],
    ["Working Directory:", "工作目录："],
    ["Workspace Creation", "工作区创建"],
    ["Workspace Settings", "工作区设置"],
    ["Workspace archived", "工作区已归档"],
    ["Write a comment...", "输入评论..."],
    ["account connection", "账号连接"],
    ["e.g. main,dev or *", "例如 main,dev 或 *"],
    ["e.g., chromium/src", "例如 chromium/src"],
    ["global permissions", "全局权限"],
    ["2x playback speed", "2 倍播放速度"],
    ["Accept Completion", "接受补全"],
    ["Access restricted", "访问受限"],
    ["Accumulated State", "累积状态"],
    ["Add custom server", "添加自定义服务器"],
    ["Add to Chat/Quote", "添加到对话/引用"],
    ["Advanced Settings", "高级设置"],
    ["Analyzed Task Log", "已分析任务日志"],
    ["Analyzing content", "正在分析内容"],
    ["App view for tool", "工具的应用视图"],
    ["Approve & proceed", "批准并继续"],
    ["Archive / Restore", "归档 / 恢复"],
    ["Archive Workspace", "归档工作区"],
    ["Artifact Comments", "产物评论"],
    ["Authenticating...", "正在验证身份…"],
    ["Automatic Updates", "自动检查更新"],
    ["Automatic updates", "自动检查更新"],
    ["Available Locally", "本地可用"],
    ["Best-of-N Started", "Best-of-N 已开始"],
    ["Browse Connectors", "浏览连接器"],
    ["Browser downloads", "浏览器下载"],
    ["Build With Google", "使用 Google 构建"],
    ["Build with Google", "借助 Google 进行构建"],
    ["Cancel Generation", "取消生成"],
    ["Check for Updates", "检查更新"],
    ["Choose setup flow", "选择设置流程"],
    ["Clear file filter", "清除文件筛选条件"],
    ["Click to copy URL", "点击即可复制 URL"],
    ["Command execution", "命令执行"],
    ["Confirm Selection", "确认选择"],
    ["Connected account", "已连接的账号"],
    ["Console Telemetry", "控制台遥测"],
    ["Context Providers", "上下文提供程序"],
    ["Continue Response", "继续回复"],
    ["Continue with SSO", "通过 SSO 继续"],
    ["Conversation Link", "对话链接"],
    ["Conversation Name", "对话名称"],
    ["Conversation link", "对话链接"],
    ["Conversation name", "对话名称"],
    ["Copied transcript", "已复制对话记录"],
    ["Copy Link Address", "复制链接地址"],
    ["Copy Project Name", "复制项目名称"],
    ["Copy sign-in link", "复制登录链接"],
    ["Copy to clipboard", "复制到剪贴板"],
    ["Create automation", "创建自动化任务"],
    ["Creating project…", "正在创建项目…"],
    ["Creating worktree", "正在创建工作树"],
    ["Current workspace", "当前工作区"],
    ["Customize Sidebar", "自定义边栏"],
    ["Deadline exceeded", "已超时"],
    ["Delete MCP Server", "删除 MCP 服务器"],
    ["Disable Word Wrap", "停用自动换行"],
    ["Download Location", "下载位置"],
    ["Download location", "下载位置"],
    ["Edit Custom Model", "编辑自定义模型"],
    ["Edit project name", "修改项目名称"],
    ["Environment error", "环境错误"],
    ["Escape Completion", "退出补全"],
    ["Executed notebook", "已执行 Notebook："],
    ["Expected behavior", "预期行为"],
    ["Extension (Cider)", "扩展 (Cider)"],
    ["Failed to proceed", "未能继续"],
    ["File Access Rules", "文件访问规则"],
    ["File access rules", "文件访问规则"],
    ["Filter workspaces", "筛选工作区"],
    ["Foreground action", "前台操作"],
    ["Fork Conversation", "Fork 对话"],
    ["Generate new code", "生成新配对码"],
    ["Global Permission", "全局权限"],
    ["Goal Verification", "目标验证"],
    ["Google Extensions", "Google 扩展"],
    ["Hide from Sidebar", "从边栏隐藏"],
    ["Invalid tool call", "无效的工具调用"],
    ["Keybinding Scheme", "按键绑定方案"],
    ["Latest screenshot", "最新截图"],
    ["Light and precise", "轻盈精准"],
    ["Loading branches…", "正在加载分支…"],
    ["Loading bundle...", "正在加载组合包…"],
    ["Loading events...", "正在加载事件…"],
    ["Loading messages…", "正在加载消息…"],
    ["Loading models...", "正在加载模型…"],
    ["Loading plugin...", "正在加载插件…"],
    ["Loading skills...", "正在加载技能..."],
    ["Local Permissions", "本地权限"],
    ["Managed by plugin", "由插件管理"],
    ["Manually Captured", "手动捕获"],
    ["Manually Rejected", "手动拒绝"],
    ["Message this chat", "向此对话发送消息"],
    ["Microphone silent", "麦克风无音频"],
    ["Move Conversation", "移动对话"],
    ["Move to New Group", "移动到新分组"],
    ["Move to Workspace", "移动到工作区"],
    ["Name is required.", "名称不能为空。"],
    ["New Editor Window", "新建编辑器窗口"],
    ["New Fig Workspace", "新建 Fig 工作区"],
    ["New Side Question", "新建侧边提问"],
    ["Next Aux Pane Tab", "下一个辅助窗格标签页"],
    ["No Model Selected", "未选择模型"],
    ["No agents running", "没有正在运行的智能体"],
    ["No branches found", "未找到分支"],
    ["No instances yet.", "暂无实例。"],
    ["No matching files", "没有匹配的文件"],
    ["No matching flags", "无匹配的标志"],
    ["No matching hosts", "无匹配的主机"],
    ["No matching items", "未找到匹配项"],
    ["No projects found", "未找到任何项目"],
    ["No sign-in needed", "无需登录"],
    ["No skills loaded.", "未加载任何技能。"],
    ["Open Commit Graph", "打开提交历史图"],
    ["Open Conversation", "打开对话"],
    ["Open conversation", "打开对话"],
    ["Open in Side Pane", "在侧边栏中打开"],
    ["Open in side pane", "在侧边栏中打开"],
    ["Open sign-in page", "打开登录页面"],
    ["Open the Swarm UI", "打开 Swarm UI"],
    ["Pair a new device", "与新设备配对"],
    ["Permission Preset", "权限预设"],
    ["Permission denied", "权限被拒绝"],
    ["Permission preset", "权限预设"],
    ["Previous Pane Tab", "上一个面板标签页"],
    ["Previous question", "上一题"],
    ["Proceed with Plan", "继续执行计划"],
    ["Read URL rejected", "已拒绝读取 URL"],
    ["Reading terminal:", "正在读取终端："],
    ["Reconnect account", "重新连接账号"],
    ["Record voice memo", "录制语音备忘录"],
    ["Remount workspace", "重新挂载工作区"],
    ["Remove From Split", "从拆分视图中移除"],
    ["Remove from Group", "从分组中移除"],
    ["Remove from Split", "从拆分视图中移除"],
    ["Removing bookmark", "正在移除书签："],
    ["Reopen Closed Tab", "重新打开关闭的标签页"],
    ["Requested changes", "已请求更改"],
    ["Research anything", "研究任何内容"],
    ["Revoke all Always", "撤销所有“始终”"],
    ["Run (unsandboxed)", "运行（无沙盒）"],
    ["Runs in the cloud", "在云端运行"],
    ["Scroll turns down", "向下滚动轮次"],
    ["Search Extensions", "搜索扩展"],
    ["Search connectors", "搜索连接器"],
    ["Search identities", "搜索身份"],
    ["Search plugins...", "搜索插件…"],
    ["Select one of the", "选择以下"],
    ["Selection Actions", "选择操作"],
    ["Semantic searched", "已语义搜索"],
    ["Setup Jetski Chat", "配置 Jetski 聊天"],
    ["Shared team agent", "共享团队智能体"],
    ["Show full command", "显示完整命令"],
    ["Sign in required.", "需要登录"],
    ["Sort Conversation", "排序对话"],
    ["Starting browser…", "正在启动浏览器…"],
    ["Still connecting…", "仍在连接…"],
    ["Suggested plugin:", "推荐插件："],
    ["Summarizing call…", "正在总结通话…"],
    ["Table of contents", "目录"],
    ["Taking Screenshot", "正在截屏"],
    ["Terminal Commands", "终端命令"],
    ["Terminal commands", "终端命令"],
    ["This Conversation", "此对话"],
    ["This conversation", "此对话"],
    ["Toggle Fullscreen", "切换全屏"],
    ["Toggle Side Panel", "显示/隐藏侧边栏"],
    ["Toggle Status Bar", "切换状态栏"],
    ["Toggle Thumbnails", "切换缩略图"],
    ["Unfold code block", "展开代码块"],
    ["Unknown file edit", "未知文件编辑"],
    ["Unmount workspace", "卸载工作区"],
    ["Untrusted folders", "不受信任的文件夹"],
    ["Untrusted sidecar", "不受信任的 Sidecar"],
    ["Verifying action…", "正在验证操作…"],
    ["View Stacked Diff", "查看堆叠差异"],
    ["Waking in 1 hour.", "将在 1 小时后唤醒。"],
    ["Warm and engaging", "温暖生动"],
    ["Workspace Browser", "工作区浏览器"],
    ["Workspace Folders", "工作区文件夹"],
    ["Workspace General", "工作区常规"],
    ["Workspace deleted", "工作区已删除"],
    ["Workspace setting", "工作区设置"],
    ["Worktree Branches", "工作树分支"],
    ["Yes, always allow", "是，始终允许"],
    ["You’re in control", "您正在控制"],
    ["Zoom final result", "放大最终结果"],
    ["e.g., example.com", "例如：example.com"],
    ["image for comment", "评论的图片"],
    ["ABFS branch name", "ABFS 分支名称"],
    ["API key deleted.", "API 密钥已删除。"],
    ["Add Custom Model", "添加自定义模型"],
    ["Add a message...", "添加消息…"],
    ["Add extra header", "添加额外标头"],
    ["Add to allowlist", "添加到允许列表"],
    ["Admin escalation", "管理员提权"],
    ["Analyzed content", "已分析内容"],
    ["Answered in chat", "已在对话中回答"],
    ["Application Menu", "应用菜单"],
    ["Auth and Billing", "身份验证和结算"],
    ["Automation saved", "自动化任务已保存"],
    ["Background Tasks", "后台任务"],
    ["Best of N Models", "Best of N 模型"],
    ["Browser CDP Port", "浏览器 CDP 端口"],
    ["Browser Subagent", "浏览器子智能体"],
    ["Browsing History", "浏览历史记录"],
    ["Browsing history", "浏览历史记录"],
    ["Built-in Browser", "内置浏览器"],
    ["Cancel All Tasks", "取消全部任务"],
    ["Cancel recording", "取消录制"],
    ["Canceled edit to", "已取消编辑"],
    ["Clear row filter", "清除行筛选条件"],
    ["Clone Repository", "克隆仓库"],
    ["Cloning locally…", "正在本地克隆…"],
    ["Close Logs Modal", "关闭日志弹窗"],
    ["Close Other Tabs", "关闭其他标签页"],
    ["Close references", "关闭引用"],
    ["Close split view", "关闭分屏视图"],
    ["Cloud automation", "云自动化"],
    ["Collapse Plugins", "收起插件"],
    ["Collapse command", "收起命令"],
    ["Commit succeeded", "提交成功"],
    ["Computer windows", "电脑窗口"],
    ["Confirm dismiss?", "确认关闭？"],
    ["Conversation Log", "对话日志"],
    ["Copy as Markdown", "复制为 Markdown"],
    ["Copy description", "复制描述"],
    ["Copy schema JSON", "复制架构 JSON"],
    ["Copy thread link", "复制线程链接"],
    ["Could not start.", "无法启动。"],
    ["Couldn't connect", "无法连接"],
    ["Create a Project", "创建项目"],
    ["Creating Fork...", "正在创建 Fork…"],
    ["Cumulative Total", "累计总计"],
    ["Day of the month", "每月第几天"],
    ["Deep and velvety", "低沉柔和"],
    ["Default (Mendel)", "默认（Mendel）"],
    ["Delete Workspace", "删除工作区"],
    ["Delete workspace", "删除工作区"],
    ["Device unpaired.", "已取消设备配对。"],
    ["Directory Viewer", "目录查看器"],
    ["Document Answers", "文档结果"],
    ["Don't Show Again", "不再提示"],
    ["Enable Best-of-2", "启用 Best-of-2"],
    ["Enable Demo Mode", "启用演示模式"],
    ["Enable Telemetry", "启用遥测"],
    ["Enable Word Wrap", "启用自动换行"],
    ["Enable telemetry", "启用遥测"],
    ["Expand full view", "展开为全屏视图"],
    ["Expand media (i)", "展开媒体 (i)"],
    ["External Browser", "外部浏览器"],
    ["Failed to Commit", "未能提交"],
    ["File Permissions", "文件权限"],
    ["Filter topics...", "筛选主题..."],
    ["General Feedback", "一般反馈"],
    ["Generate Project", "生成项目"],
    ["Go to Definition", "转到定义"],
    ["Google Doc · PRD", "Google 文档 · PRD"],
    ["Group By Project", "按项目分组"],
    ["Host environment", "宿主环境"],
    ["Image attachment", "图片附件"],
    ["Installed Skills", "已安装技能"],
    ["Interface Layout", "界面布局"],
    ["Invalid argument", "参数无效"],
    ["Invoked subagent", "已调用子智能体"],
    ["Keep In Menu Bar", "保留在菜单栏中"],
    ["Keep in menu bar", "保留在菜单栏中"],
    ["Key is required.", "键不能为空。"],
    ["License Required", "需要选择许可证"],
    ["License required", "需要选择许可证"],
    ["Loading cookies…", "正在加载 Cookie…"],
    ["Loading hooks...", "正在加载 Hook…"],
    ["Loading media...", "正在加载媒体…"],
    ["Loading messages", "正在加载消息"],
    ["Loading plans...", "正在加载方案…"],
    ["Loading preview…", "正在加载预览…"],
    ["MCP server error", "MCP 服务器错误"],
    ["Mark All as Read", "全部标记为已读"],
    ["Marketing Emails", "营销电子邮件"],
    ["Marketing emails", "营销电子邮件"],
    ["Match whole word", "全字匹配"],
    ["Message not sent", "消息未发送"],
    ["Message subagent", "向子智能体发送消息"],
    ["Must be positive", "必须为正数"],
    ["Mute Antigravity", "将 Antigravity 静音"],
    ["Name unavailable", "名称不可用"],
    ["Navigation stack", "导航路径"],
    ["New Agent Script", "新建智能体脚本"],
    ["New CLs Uploaded", "已上传多个新的更改列表"],
    ["New Conversation", "新建对话"],
    ["New Terminal Tab", "新建终端标签页"],
    ["New Workspace...", "新建工作区..."],
    ["New conversation", "新建对话"],
    ["New secret value", "新密钥值"],
    ["No conversations", "暂无对话"],
    ["No instructions.", "暂无说明。"],
    ["No results found", "未找到结果"],
    ["No upcoming run.", "暂无后续运行。"],
    ["Nothing said yet", "暂无语音内容"],
    ["On this computer", "在此计算机上"],
    ["Only Automations", "仅限自动化"],
    ["Open File Search", "打开文件搜索"],
    ["Open Preferences", "打开偏好设置"],
    ["Open Source Code", "打开源代码"],
    ["Open Swarm Board", "打开 Swarm 消息板"],
    ["Open plugin page", "打开插件页面"],
    ["Operating system", "操作系统"],
    ["Path unavailable", "路径不可用"],
    ["Pin Conversation", "固定对话"],
    ["Pin conversation", "固定对话"],
    ["Project Detected", "检测到项目"],
    ["Project Required", "需要选择项目"],
    ["Project Settings", "项目设置"],
    ["Project archived", "项目已归档"],
    ["Project location", "项目位置"],
    ["Project required", "需要选择项目"],
    ["Provide Feedback", "提供反馈"],
    ["Purchase Credits", "购买点数"],
    ["Question waiting", "有问题待回复"],
    ["Remove from list", "从列表中移除"],
    ["Removed bookmark", "已移除书签："],
    ["Replace Variable", "替换变量"],
    ["Replace With New", "替换为新对话"],
    ["Replace with New", "替换为新对话"],
    ["Reset Onboarding", "重置入门设置"],
    ["Reset to Default", "重置为默认设置"],
    ["Response actions", "回答操作"],
    ["Reveal in Finder", "在“访达”中显示"],
    ["Rewind to before", "回溯到以下消息之前："],
    ["Screen Recording", "屏幕录制"],
    ["Screen is locked", "屏幕已锁定"],
    ["Scroll to Bottom", "滚动到底部"],
    ["Scroll to bottom", "滚动到底部"],
    ["Scrollable table", "可滚动表格"],
    ["Search Projects…", "搜索项目…"],
    ["Search shortcuts", "搜索快捷键"],
    ["Search triggers…", "搜索触发器…"],
    ["Seasonal touches", "季节性点缀"],
    ["Secondary action", "次要操作"],
    ["See more results", "查看更多结果"],
    ["Select Folder(s)", "选择文件夹"],
    ["Select Workspace", "选择工作区"],
    ["Select a folder.", "选择文件夹。"],
    ["Select an option", "选择选项"],
    ["Select workspace", "选择工作区"],
    ["Selecting option", "正在选择选项"],
    ["Send Immediately", "立即发送"],
    ["Set Project Name", "设置项目名称"],
    ["Show Automations", "显示自动化"],
    ["Show details (i)", "显示详情 (i)"],
    ["Sidecar disabled", "Sidecar 已停用"],
    ["Sign In with SSO", "通过 SSO 登录"],
    ["Sign in required", "需要登录"],
    ["Sign in with SSO", "通过 SSO 登录"],
    ["Sign-in required", "需要登录"],
    ["Start Automation", "启动自动化任务"],
    ["Start Voice mode", "开启语音模式"],
    ["Stop SSH Server…", "停止 SSH 服务器…"],
    ["Subagent cleared", "已清除子智能体"],
    ["Terms of Service", "服务条款"],
    ["Toggle Word Wrap", "切换自动换行"],
    ["Toggle file diff", "展开/收起文件差异"],
    ["Tool Permissions", "工具权限"],
    ["Tool permissions", "工具权限"],
    ["Unknown Notebook", "未知 Notebook"],
    ["Unknown Worktree", "未知工作树"],
    ["Unnamed resource", "未命名资源"],
    ["Untitled project", "无标题项目"],
    ["Update Available", "有可用的更新"],
    ["Upload to Remote", "上传到 Remote"],
    ["Use Side-by-Side", "使用并排视图"],
    ["Vetted (Preview)", "安全审核（预览）"],
    ["Video attachment", "视频附件"],
    ["View MCP servers", "查看 MCP 服务器"],
    ["Voice transcript", "语音对话记录"],
    ["Your Chrome tabs", "您的 Chrome 标签页"],
    ["Your MCP servers", "您的 MCP 服务器"],
    ["browser · paused", "浏览器 · 已暂停"],
    ["e.g. google or *", "例如 google 或 *"],
    ["in the top left.", "可搜索对话。"],
    ["to be installed.", "已安装。"],
    [", from a plugin", "，来自插件"],
    [", or copy link.", "，或复制链接。"],
    ["1 agent running", "1 个智能体正在运行"],
    ["About embedding", "关于嵌入的说明"],
    ["Action required", "需要操作"],
    ["Actual behavior", "实际行为"],
    ["Actuation Rules", "操作规则"],
    ["Add MCP Servers", "添加 MCP 服务器"],
    ["Allowed Domains", "允许的域名"],
    ["Amend succeeded", "修正成功"],
    ["Archive project", "归档项目"],
    ["Artifact Viewer", "产物查看器"],
    ["Auto (detected)", "自动（已检测）"],
    ["Autonomous Mode", "自主模式"],
    ["Available plans", "可用方案"],
    ["Back to Browser", "返回浏览器"],
    ["Background Task", "后台任务"],
    ["Best-of-N Ended", "Best-of-N 已结束"],
    ["Browser actions", "浏览器操作"],
    ["Cancel (Ctrl+D)", "取消 (Ctrl+D)"],
    ["Cancel download", "取消下载"],
    ["Change schedule", "更改时间表"],
    ["Click to resume", "点击即可恢复"],
    ["Close downloads", "关闭下载内容"],
    ["Code with Agent", "与智能体协作编码"],
    ["Command Palette", "命令面板"],
    ["Command Shift A", "Command 键加 Shift 键加 A"],
    ["Comment on plan", "评论计划"],
    ["Conversation ID", "对话 ID"],
    ["Cookies by Site", "各网站的 Cookie"],
    ["Copy debug info", "复制调试信息"],
    ["Copy transcript", "复制对话记录"],
    ["Create New Rule", "创建新规则"],
    ["Created outline", "已创建大纲"],
    ["Day of the week", "星期几"],
    ["Default Plugins", "默认插件"],
    ["Delete All Data", "删除所有数据"],
    ["Delete Terminal", "删除终端"],
    ["Developer Tools", "开发工具"],
    ["Display Options", "显示选项"],
    ["Double-clicking", "正在双击"],
    ["Edit task title", "编辑任务标题"],
    ["Editor Settings", "编辑器设置"],
    ["Empty directory", "空目录"],
    ["Enable Overages", "启用超额用量"],
    ["Enter target...", "请输入目标…"],
    ["Export Artifact", "导出产物"],
    ["Export artifact", "导出产物"],
    ["Failed to Amend", "未能修正"],
    ["Faster response", "响应速度更快"],
    ["Feature Request", "功能请求"],
    ["File attachment", "文件附件"],
    ["Filter files...", "筛选文件…"],
    ["Filter projects", "筛选项目"],
    ["Find References", "查找引用"],
    ["Find in page...", "在页面中查找..."],
    ["Five Hour Limit", "5 小时限额"],
    ["Focus this tile", "聚焦此磁贴"],
    ["Fold code block", "折叠代码块"],
    ["Folder is empty", "文件夹为空"],
    ["For help, visit", "如需帮助，请访问"],
    ["Generated media", "生成的媒体"],
    ["Get more access", "获取更多使用权限"],
    ["GitHub Policies", "GitHub 策略"],
    ["Go Back in Pane", "在窗格中后退"],
    ["Good voice call", "语音通话很棒"],
    ["Import complete", "导入完成"],
    ["Import selected", "导入所选项"],
    ["Import success:", "导入成功："],
    ["Interrupt Agent", "中断智能体"],
    ["Invite a Friend", "邀请好友"],
    ["JSON attachment", "JSON 附件"],
    ["Layout Controls", "布局控制"],
    ["Leave a comment", "输入评论"],
    ["List resources:", "列出资源："],
    ["Live transcript", "Live 对话记录"],
    ["Loading apps...", "正在加载应用…"],
    ["Loading logs...", "正在加载日志…"],
    ["Loading skills…", "正在加载 Skill…"],
    ["Match Case (Aa)", "区分大小写 (Aa)"],
    ["Message history", "消息历史"],
    ["Missing Folders", "缺失文件夹"],
    ["Model Selection", "模型选择"],
    ["Model selection", "模型选择"],
    ["Modified files:", "已修改文件："],
    ["Move to Project", "移动到项目"],
    ["Needs attention", "需要您处理"],
    ["Needs reconnect", "需要重新连接"],
    ["Network secrets", "网络密钥"],
    ["New CL Uploaded", "已上传新的更改列表"],
    ["No conversation", "未关联对话"],
    ["No file changes", "暂无文件更改"],
    ["No message text", "无消息文本"],
    ["No open threads", "暂无未关闭的线程"],
    ["Not on a branch", "当前不在任何分支上"],
    ["Notebook viewer", "Notebook 查看器"],
    ["Number of hours", "小时数"],
    ["Open Appearance", "打开外观"],
    ["Open MCP Config", "打开 MCP 配置"],
    ["Open Workspaces", "打开工作区"],
    ["Open automation", "打开自动化任务"],
    ["Open in New Tab", "在新标签页中打开"],
    ["Open in Preview", "在预览中打开"],
    ["Open in new tab", "在新标签页中打开"],
    ["Open skill page", "打开 Skill 页面"],
    ["Open the change", "打开更改"],
    ["Org recommended", "组织推荐"],
    ["Package Outline", "包大纲"],
    ["Paste auth code", "粘贴授权码"],
    ["Paste code here", "在此粘贴代码"],
    ["Plugin disabled", "插件已停用"],
    ["Plugin metadata", "插件元数据"],
    ["Plugins Options", "插件选项"],
    ["Post Invocation", "调用后"],
    ["Project Folders", "项目文件夹"],
    ["Project General", "项目常规"],
    ["Project deleted", "项目已删除"],
    ["Project options", "项目选项"],
    ["Project setting", "项目设置"],
    ["Queued Messages", "排队消息"],
    ["Queued messages", "排队消息"],
    ["Quote Selection", "引用所选内容"],
    ["Ready to review", "准备好进行审查"],
    ["Recently opened", "最近打开的文件"],
    ["Redirected from", "重定向自"],
    ["Remind me later", "稍后提醒我"],
    ["Remote Projects", "远程项目"],
    ["Remote branches", "远程分支"],
    ["Remove Shortcut", "移除快捷键"],
    ["Remove resource", "移除资源"],
    ["Reset overrides", "重置覆盖"],
    ["Reset to preset", "重置为预设"],
    ["Resolving link…", "正在解析链接…"],
    ["Restart sign-in", "重新开始登录"],
    ["Return to Inbox", "移回收件箱"],
    ["Review contents", "检查内容"],
    ["Running command", "正在运行命令"],
    ["Save & Continue", "保存并继续"],
    ["Scheduled Tasks", "定时任务"],
    ["Scroll turns up", "向上滚动轮次"],
    ["Scrolling right", "正在向右滚动"],
    ["Search Projects", "搜索项目"],
    ["Search Settings", "搜索设置项"],
    ["Search branches", "搜索分支"],
    ["Search files...", "搜索文件…"],
    ["Search settings", "搜索设置"],
    ["Search sites...", "搜索网站…"],
    ["Search tasks...", "搜索任务..."],
    ["Section header:", "章节标题："],
    ["Security Preset", "安全预设"],
    ["Security preset", "安全预设"],
    ["Select Worktree", "选择工作树"],
    ["Selected region", "所选区域"],
    ["Session Summary", "会话摘要"],
    ["Show in Sidebar", "在边栏中显示"],
    ["Sidebar Updates", "边栏更新"],
    ["Sign-in failed:", "登录失败："],
    ["Sites in Chrome", "Chrome 中的网站列表"],
    ["Skipped command", "已跳过命令"],
    ["Sort Workspaces", "排序工作区"],
    ["Start Live Chat", "开启 Live 对话"],
    ["Start it again.", "再次启动该应用。"],
    ["Stay restricted", "保持受限状态"],
    ["Stop all agents", "停止所有智能体"],
    ["Stop this agent", "停止此智能体"],
    ["Subagent worker", "子智能体工作线程"],
    ["Text attachment", "文本附件"],
    ["Thinking effort", "思考力度"],
    ["Thought Process", "思考过程"],
    ["Toggle Terminal", "切换终端"],
    ["Took Screenshot", "已截屏"],
    ["Tool Permission", "工具权限"],
    ["Unauthenticated", "未经身份验证"],
    ["Uninstalling...", "正在卸载…"],
    ["Unknown Project", "未知项目"],
    ["Unpin Workspace", "取消固定工作区"],
    ["Update required", "需要更新"],
    ["Upload to Agent", "上传给智能体"],
    ["VS Code Default", "VS Code 默认方案"],
    ["View Split Diff", "查看拆分差异"],
    ["Working Section", "“运行中”分区"],
    ["Workspace Agent", "工作区智能体"],
    ["Worktree branch", "工作树分支"],
    ["Write a message", "写消息"],
    ["Your plan (ADC)", "您的方案 (ADC)"],
    ["and select plan", "并选择 plan"],
    ["background work", "后台任务"],
    ["by Organization", "由组织提供"],
    ["global settings", "全局设置"],
    ["review comments", "审查评论"],
    ["to be installed", "已安装"],
    ["+ Add variable", "+ 添加变量"],
    [", or copy link", "，或复制链接"],
    ["1 banked reset", "1 次储备重置"],
    ["API key reset.", "API 密钥已重置。"],
    ["API key saved.", "API 密钥已保存。"],
    ["Account Error:", "账号错误："],
    ["Add MCP Server", "添加 MCP 服务器"],
    ["Add MCP server", "添加 MCP 服务器"],
    ["Add automation", "添加自动化任务"],
    ["Add env secret", "添加环境变量密钥"],
    ["Added (Staged)", "已添加（已暂存）"],
    ["Agent Behavior", "智能体行为"],
    ["Agent Settings", "智能体设置"],
    ["Agent finished", "智能体已完成"],
    ["Agent response", "智能体回复"],
    ["Agent: unnamed", "智能体：未命名"],
    ["Agents Options", "智能体选项"],
    ["All Workspaces", "所有工作区"],
    ["Allowed by you", "您已允许的权限"],
    ["Already exists", "已存在"],
    ["Always Proceed", "总是直接继续"],
    ["Always allowed", "始终允许"],
    ["Approved Sites", "已批准的网站"],
    ["Artifact image", "产物图片"],
    ["Auto (Preview)", "自动（预览）"],
    ["Auto Execution", "自动执行"],
    ["Back to safety", "返回安全连接"],
    ["Bad voice call", "语音通话欠佳"],
    ["Branch Changes", "分支更改"],
    ["Branch actions", "分支操作"],
    ["Browser agents", "浏览器智能体"],
    ["Capture screen", "截取屏幕"],
    ["Capture window", "截取窗口"],
    ["Chief of Staff", "统筹助手"],
    ["Chrome profile", "Chrome 配置文件"],
    ["Clear category", "清除类别"],
    ["Close (Escape)", "关闭 (Esc)"],
    ["Close Settings", "关闭设置"],
    ["Collapse Diffs", "收起差异"],
    ["Collapse panel", "收起面板"],
    ["Command Center", "命令中心"],
    ["Complete Setup", "完成设置"],
    ["Computer steps", "电脑步骤"],
    ["Confirm & Save", "确认并保存"],
    ["Confirm action", "确认操作"],
    ["Connect GitHub", "连接 GitHub"],
    ["Connected apps", "已连接的应用"],
    ["Context Window", "上下文窗口"],
    ["Context window", "上下文窗口"],
    ["Copy File Name", "复制文件名"],
    ["Copy File Path", "复制文件路径"],
    ["Create Project", "创建项目"],
    ["Create a token", "创建令牌"],
    ["Customizations", "自定义项"],
    ["Delete Handler", "删除处理程序"],
    ["Delete Project", "删除项目"],
    ["Delete command", "删除命令"],
    ["Delete comment", "删除评论"],
    ["Delete project", "删除项目"],
    ["Download files", "下载文件"],
    ["Download image", "下载图片"],
    ["Download video", "下载视频"],
    ["Downloading...", "正在下载…"],
    ["Drop to attach", "拖放即可附加"],
    ["Enable & apply", "启用并应用"],
    ["End Voice mode", "结束语音模式"],
    ["Enlarged media", "放大的媒体"],
    ["Error Details:", "错误详情："],
    ["Error occurred", "出现错误"],
    ["Executor Model", "执行器模型"],
    ["Expand Plugins", "展开插件"],
    ["Expand message", "展开消息"],
    ["Expanded table", "已展开的表格"],
    ["Failed to Push", "未能推送"],
    ["Failed to edit", "未能编辑"],
    ["Failed to read", "未能读取"],
    ["File not found", "未找到文件"],
    ["Files to edit:", "要编辑的文件："],
    ["Filter agents…", "筛选智能体…"],
    ["Filter rows...", "筛选行…"],
    ["Fix with Agent", "使用智能体修复"],
    ["Fullscreen (f)", "全屏 (f)"],
    ["Gemini API Key", "Gemini API 密钥"],
    ["Gemini API key", "Gemini API 密钥"],
    ["Go to Accounts", "前往“账号”"],
    ["Go to Projects", "前往项目"],
    ["GoB Repository", "GoB 仓库"],
    ["Hide breakdown", "隐藏明细"],
    ["Import failed:", "导入失败："],
    ["Inherit Global", "继承全局权限"],
    ["Inline Actions", "内联操作"],
    ["Input required", "需要输入"],
    ["Inspect window", "检查窗口"],
    ["Invalid embed:", "无效的嵌入内容："],
    ["Issue creation", "创建 Issue"],
    ["Knowledge Work", "知识工作"],
    ["Loading Hosts…", "正在加载主机…"],
    ["Loading app...", "正在加载应用…"],
    ["Loading hosts…", "正在加载主机…"],
    ["Local Checkout", "本地检出"],
    ["Made things up", "编造信息"],
    ["Manage API Key", "管理 API 密钥"],
    ["Manage License", "管理许可证"],
    ["Mark as Unread", "标记为未读"],
    ["Maximize Width", "最大化宽度"],
    ["Merge Conflict", "合并冲突"],
    ["Minimize Width", "最小化宽度"],
    ["Missing Folder", "缺失文件夹"],
    ["Model URL info", "模型 URL 信息"],
    ["Models & Usage", "模型与用量"],
    ["Modified Files", "已修改的文件"],
    ["Mute Voice Mic", "将语音麦克风静音"],
    ["Needs relaunch", "需要重新启动"],
    ["Network Secret", "网络密钥"],
    ["New Project...", "新建项目..."],
    ["New automation", "新建自动化任务"],
    ["No MCP Servers", "没有 MCP 服务器"],
    ["No commits yet", "尚无提交"],
    ["Not configured", "未配置"],
    ["Not in Project", "未关联项目"],
    ["Not responding", "无响应"],
    ["Open Changelog", "打开更新日志"],
    ["Open Launchpad", "打开启动台"],
    ["Open Workspace", "打开工作区"],
    ["Open allowlist", "打开允许列表"],
    ["Open window...", "打开窗口..."],
    ["Opened browser", "已打开浏览器"],
    ["PDF attachment", "PDF 附件"],
    ["Pinned Actions", "“已固定”操作"],
    ["Plugin details", "插件详情"],
    ["Pre Invocation", "调用前"],
    ["Pressing Space", "正在按下空格键"],
    ["Previous match", "上一个匹配项"],
    ["Previous voice", "上一个语音"],
    ["Proceed Anyway", "仍然继续"],
    ["Proceeded with", "已继续处理"],
    ["Project picker", "项目选择器"],
    ["Push succeeded", "推送成功"],
    ["Quoted message", "引用的消息"],
    ["Read resource:", "已读取资源："],
    ["Read terminal:", "已读取终端："],
    ["Refresh models", "刷新模型"],
    ["Refresh skills", "刷新技能"],
    ["Relaunching...", "正在重新启动…"],
    ["Reloading page", "正在重新加载网页"],
    ["Remote Control", "远程控制"],
    ["Remove trigger", "移除触发器"],
    ["Reopen Locally", "在本地重新打开"],
    ["Replace Secret", "替换密钥"],
    ["Reply to /help", "回复 /help"],
    ["Request Review", "请求审查"],
    ["Request access", "请求访问权限"],
    ["Request failed", "请求失败"],
    ["Require Review", "需要审查"],
    ["Reset zoom (0)", "重置缩放 (0)"],
    ["Resume to load", "恢复环境以加载"],
    ["Review Changes", "审查更改"],
    ["Review details", "查看详情"],
    ["Run visibility", "运行可见性"],
    ["Scheduled Task", "定时任务"],
    ["Scrolling down", "正在向下滚动"],
    ["Scrolling left", "正在向左滚动"],
    ["Search results", "搜索结果"],
    ["Select License", "选择许可"],
    ["Select Project", "选择项目"],
    ["Select element", "选择元素"],
    ["Set up in chat", "在对话中设置"],
    ["Setup required", "需要设置"],
    ["Shared control", "共享控制"],
    ["Show in folder", "在文件夹中显示"],
    ["Side Question:", "侧边提问："],
    ["Side Questions", "侧边提问"],
    ["Sign in needed", "需要登录"],
    ["Sign-in method", "登录方式"],
    ["Signing Out...", "正在退出账号…"],
    ["Site Allowlist", "网站允许列表"],
    ["Skills & Rules", "Skill 与规则"],
    ["Split Terminal", "拆分终端"],
    ["Staged Changes", "已暂存的更改"],
    ["Stop Recording", "停止录音"],
    ["Stop execution", "停止执行"],
    ["Stop recording", "停止录音"],
    ["Subagent ended", "子智能体已结束"],
    ["Submit comment", "提交评论"],
    ["Switching tabs", "正在切换标签页"],
    ["System Message", "系统消息"],
    ["System default", "系统默认"],
    ["Task completed", "任务已完成"],
    ["Task not found", "未找到任务"],
    ["Text Selection", "文本选择"],
    ["This page says", "此网页显示"],
    ["Toggle Sidebar", "切换侧边栏"],
    ["Toggle sidebar", "显示/隐藏边栏"],
    ["Token rejected", "Token 已被拒绝"],
    ["Tool arguments", "工具参数"],
    ["Trajectory ID:", "执行轨迹 ID："],
    ["Typeahead menu", "自动补全菜单"],
    ["Unknown Server", "未知服务器"],
    ["Unknown error.", "未知错误。"],
    ["Unread mention", "未读提及"],
    ["Unread message", "未读消息"],
    ["Unstage change", "取消暂存更改"],
    ["Using computer", "正在使用电脑"],
    ["View Changelog", "查看更新日志"],
    ["Waiting on you", "等待您操作"],
    ["What to import", "要导入的内容"],
    ["Workflow files", "工作流文件"],
    ["Workspace Name", "工作区名称"],
    ["Zip attachment", "ZIP 附件"],
    ["e.g., npm test", "例如：npm test"],
    ["inline comment", "行内批注"],
    ["valid schedule", "有效的时间表"],
    ["Access grants", "访问授权"],
    ["Accessibility", "辅助功能"],
    ["Active Skills", "活跃 Skill"],
    ["Add Hook Card", "添加 Hook 卡片"],
    ["Add Workspace", "添加工作区"],
    ["Agent Decides", "由智能体决定"],
    ["Agent options", "智能体选项"],
    ["Agent working", "智能体正在工作"],
    ["All caught up", "已全部处理完毕"],
    ["All tools (*)", "所有工具 (*)"],
    ["Allow options", "允许选项"],
    ["Allowed hosts", "允许的主机"],
    ["Approve & run", "批准并运行"],
    ["Archived Only", "仅限已归档"],
    ["Auto-Captured", "自动捕获"],
    ["Back to Agent", "返回智能体"],
    ["Banked Resets", "储备重置"],
    ["Billing model", "结算模式"],
    ["Browser steps", "浏览器步骤"],
    ["Browsing data", "浏览数据"],
    ["CEL Reference", "CEL 参考"],
    ["Chat Settings", "聊天设置"],
    ["Choose Region", "选择区域"],
    ["CitC Settings", "CitC 设置"],
    ["Clear answers", "回答清晰"],
    ["Cleared Count", "已清除数量"],
    ["Click to load", "点击加载"],
    ["Clone locally", "在本地克隆"],
    ["Close Sidebar", "关闭边栏"],
    ["Close details", "关闭详细信息"],
    ["Close message", "关闭消息"],
    ["Cloud trigger", "云触发器"],
    ["Committing...", "正在提交…"],
    ["Connecting...", "正在连接…"],
    ["Context Menus", "上下文菜单"],
    ["Context usage", "上下文用量"],
    ["Conversations", "对话"],
    ["Copy thinking", "复制思考内容"],
    ["Create Commit", "创建提交"],
    ["Create plugin", "创建插件"],
    ["Custom Agents", "自定义智能体"],
    ["Custom Header", "自定义标头"],
    ["Customization", "自定义项"],
    ["Debug and fix", "调试并修复"],
    ["Default Light", "默认浅色"],
    ["Delete plugin", "删除插件"],
    ["Delete server", "删除服务器"],
    ["Dismiss error", "关闭错误提示"],
    ["Download File", "下载文件"],
    ["Download from", "下载自"],
    ["Edit Shortcut", "修改快捷键"],
    ["Empty message", "空消息"],
    ["End Live chat", "结束 Live 对话"],
    ["Enter API key", "请输入 API 密钥"],
    ["Enter to Send", "按 Enter 键发送"],
    ["Enter to send", "按 Enter 键发送"],
    ["Every weekday", "每个工作日"],
    ["Export as PDF", "导出为 PDF"],
    ["Feedback Type", "反馈类型"],
    ["File Comments", "文件评论"],
    ["File Explorer", "文件资源管理器"],
    ["File explorer", "文件资源管理器"],
    ["Files Changed", "已更改的文件"],
    ["Filter agents", "筛选智能体"],
    ["Finalizing...", "正在完成…"],
    ["From a plugin", "来自插件"],
    ["From settings", "来自设置"],
    ["From workflow", "来自工作流"],
    ["Gemini Models", "Gemini 模型"],
    ["Gemini limits", "Gemini 限额"],
    ["Give Feedback", "提供反馈"],
    ["Going forward", "正在前进"],
    ["Good Response", "答得好"],
    ["Good response", "答得好"],
    ["Google Search", "Google 搜索"],
    ["Group Actions", "分组操作"],
    ["Hide advanced", "隐藏高级设置"],
    ["Host Endpoint", "主机端点"],
    ["Image Answers", "图片结果"],
    ["Inherits from", "继承自"],
    ["Inline Widget", "内嵌组件"],
    ["Installing...", "正在安装…"],
    ["Invalid Media", "无效媒体"],
    ["Issue actions", "Issue 操作"],
    ["Issue numbers", "Issue 编号"],
    ["I’ll enter it", "我来输入"],
    ["Kill Terminal", "终止终端"],
    ["Last Activity", "最近活动"],
    ["Light preview", "浅色主题预览"],
    ["Link Settings", "链接设置"],
    ["Loading runs…", "正在加载运行记录…"],
    ["Manage Skills", "管理技能"],
    ["Manager Error", "管理器错误"],
    ["Maximize Pane", "最大化面板"],
    ["Media actions", "媒体操作"],
    ["Media details", "媒体详情"],
    ["Message input", "消息输入框"],
    ["Model Credits", "模型点数"],
    ["Move to Group", "移至分组"],
    ["Natural voice", "语音自然"],
    ["Needs re-auth", "需要重新验证"],
    ["New Fig Share", "新建 Fig 共享"],
    ["New Workspace", "新建工作区"],
    ["New hook name", "新 Hook 名称"],
    ["New workspace", "新建工作区"],
    ["Next Pane Tab", "下一个面板标签页"],
    ["Next question", "下一题"],
    ["No arguments.", "暂无参数。"],
    ["No plan found", "未找到任何方案"],
    ["No recordings", "暂无录音"],
    ["No workspaces", "暂无工作区"],
    ["Not Signed In", "未登录"],
    ["Not available", "不可用"],
    ["Not connected", "未连接"],
    ["Not scheduled", "未设置定时"],
    ["Not signed in", "尚未登录"],
    ["Notifications", "通知"],
    ["On a schedule", "按计划"],
    ["Only Archived", "仅限已归档"],
    ["Open Links In", "链接打开方式"],
    ["Open Projects", "打开项目"],
    ["Open SSH Host", "打开 SSH 主机"],
    ["Open Settings", "打开设置"],
    ["Open Terminal", "打开终端"],
    ["Open in Cider", "在 Cider 中打开"],
    ["Open links in", "链接打开方式"],
    ["Open on phone", "在手机上打开"],
    ["Organizations", "组织"],
    ["Other License", "其他许可"],
    ["Other options", "其他选项"],
    ["Page contents", "网页内容"],
    ["Parent thread", "父级线程"],
    ["Paste new key", "粘贴新密钥"],
    ["Pay As You Go", "随用随付"],
    ["Pick an emoji", "选择表情符号"],
    ["Pin Workspace", "固定工作区"],
    ["Plugins views", "插件视图"],
    ["Post Tool Use", "工具使用后"],
    ["Press keys...", "请按键…"],
    ["Prevent Sleep", "防止休眠"],
    ["Prevent sleep", "防止休眠"],
    ["Previous Page", "上一页"],
    ["Previous card", "上一张卡片"],
    ["Process Error", "进程错误"],
    ["Processing...", "正在处理…"],
    ["Project Agent", "项目智能体"],
    ["Pull Requests", "Pull Request"],
    ["Pull requests", "Pull Request"],
    ["Queue Message", "将消息加入队列"],
    ["Recent Events", "近期事件"],
    ["Reconnecting…", "正在重新连接…"],
    ["Refresh rules", "刷新规则"],
    ["Refreshing...", "正在刷新…"],
    ["Release Notes", "版本说明"],
    ["Reload Window", "重新加载窗口"],
    ["Remote branch", "远程分支"],
    ["Remote device", "远程设备"],
    ["Remove bundle", "移除组合包"],
    ["Remove policy", "移除策略"],
    ["Render failed", "渲染失败"],
    ["Replace Skill", "替换 Skill"],
    ["Reset to auto", "重置为自动"],
    ["Resets in <1m", "不到 1 分钟后重置"],
    ["Review Policy", "审核策略"],
    ["Review policy", "审查策略"],
    ["Runs remotely", "远程运行"],
    ["Save Variable", "保存变量"],
    ["Scheduled run", "定时运行"],
    ["Scroll to Top", "滚动到顶部"],
    ["Search Hosts…", "搜索主机…"],
    ["Select branch", "选择分支"],
    ["Select option", "选择选项"],
    ["Send Feedback", "发送反馈"],
    ["Side Question", "侧边提问"],
    ["Sidecar error", "Sidecar 错误"],
    ["Sign in again", "重新登录"],
    ["Sort Projects", "排序项目"],
    ["Starter Quota", "起始配额"],
    ["Still running", "仍在运行"],
    ["Stop Subagent", "停止子智能体"],
    ["Submit Appeal", "提交申诉"],
    ["Submitting...", "正在提交…"],
    ["Switch branch", "切换分支"],
    ["Tab to Import", "按下 Tab 导入"],
    ["Table options", "表格选项"],
    ["Target Tools:", "目标工具："],
    ["This Computer", "此计算机"],
    ["This computer", "此计算机"],
    ["Toggle Editor", "切换编辑器"],
    ["UI Extensions", "界面扩展"],
    ["Understood me", "理解了我的意思"],
    ["Unimplemented", "未实现"],
    ["United States", "美国"],
    ["Unknown error", "未知错误"],
    ["Unnamed Theme", "未命名主题"],
    ["Unpin Project", "取消固定项目"],
    ["Update Anyway", "仍然更新"],
    ["Upload failed", "上传失败"],
    ["Used MCP tool", "已使用 MCP 工具"],
    ["Using browser", "正在使用浏览器"],
    ["View Branches", "查看分支"],
    ["View comments", "查看评论"],
    ["Where it runs", "运行位置"],
    ["Workflow refs", "工作流引用"],
    ["Workflow runs", "工作流运行"],
    ["Worktree Name", "工作树名称"],
    ["documentation", "文档"],
    ["empty message", "空消息"],
    ["+ Add secret", "+ 添加密钥"],
    ["AI Shortcuts", "AI 快捷方式"],
    ["Access rules", "访问规则"],
    ["Accounts tab", "账号标签页"],
    ["Add Resource", "添加资源"],
    ["Add Shortcut", "添加快捷键"],
    ["Add Terminal", "添加终端"],
    ["Add a plugin", "添加插件"],
    ["Add schedule", "添加时间表"],
    ["Agent Access", "智能体访问权限"],
    ["Agent Script", "智能体脚本"],
    ["Always Allow", "始终允许"],
    ["Any resource", "任何资源"],
    ["App Settings", "应用设置"],
    ["Audio player", "音频播放器"],
    ["Authenticate", "验证身份"],
    ["Auto-Resolve", "自动解决"],
    ["Auto-updated", "已自动更新"],
    ["Back to Home", "返回首页"],
    ["Back to chat", "返回对话"],
    ["Back to home", "返回首页"],
    ["Bad Response", "答得不好"],
    ["Bad response", "答得不好"],
    ["Before image", "修改前的图片"],
    ["Bottom Panel", "底部面板"],
    ["Branch / Ref", "分支 / 引用"],
    ["Branch names", "分支名称"],
    ["Browse rules", "浏览规则"],
    ["Browser Task", "浏览器任务"],
    ["Call dropped", "通话中断"],
    ["Change model", "更改模型"],
    ["Chime volume", "提示音音量"],
    ["Choose File…", "选择文件…"],
    ["Choose model", "选择模型"],
    ["Clear Search", "清除搜索"],
    ["Clear filter", "清除筛选条件"],
    ["Clear search", "清除搜索内容"],
    ["Close Folder", "关闭文件夹"],
    ["Code Preview", "代码预览"],
    ["Code snippet", "代码段"],
    ["Collapse All", "全部收起"],
    ["Command Line", "命令行"],
    ["Computer Use", "计算机使用"],
    ["Confirm Quit", "确认退出"],
    ["Confirm Undo", "确认撤销"],
    ["Confirmation", "确认"],
    ["Conversation", "对话"],
    ["Copy Command", "复制命令"],
    ["Copy Content", "复制内容"],
    ["Copy Message", "复制消息"],
    ["Copy command", "复制命令"],
    ["Create Group", "创建分组"],
    ["Current Page", "当前页"],
    ["Custom Flags", "自定义标志"],
    ["Custom Order", "自定义排序"],
    ["Dark preview", "深色主题预览"],
    ["Default Dark", "默认深色"],
    ["Delete Group", "删除分组"],
    ["Delete Skill", "删除 Skill"],
    ["Delete agent", "删除智能体"],
    ["Denied Sites", "拒绝访问的网站"],
    ["Didn't do it", "未完成任务"],
    ["Disable Task", "禁用任务"],
    ["Disconnected", "已断开连接"],
    ["Doc reviewed", "已审阅文档"],
    ["Double-click", "双击"],
    ["Download PDF", "下载 PDF"],
    ["Drag to move", "拖动即可移动"],
    ["Edit Comment", "编辑评论"],
    ["Edit comment", "编辑评论"],
    ["Edit in chat", "在对话中修改"],
    ["Environments", "运行环境"],
    ["Execute URLs", "执行 URL"],
    ["Expand Diffs", "展开差异"],
    ["Expand panel", "展开面板"],
    ["Expand table", "展开表格"],
    ["Experimental", "实验性"],
    ["Fast replies", "回复迅速"],
    ["Filter files", "筛选文件"],
    ["Find in Pane", "在面板中查找"],
    ["Fit to Width", "适合宽度"],
    ["Fork warning", "Fork 警告"],
    ["Full Machine", "整台机器"],
    ["Full machine", "整台机器"],
    ["Fuzzy search", "模糊搜索"],
    ["Generic Tool", "通用工具"],
    ["Google Sheet", "Google 表格"],
    ["Hidden hosts", "已隐藏的主机"],
    ["Hide API key", "隐藏 API 密钥"],
    ["Image viewer", "图片查看器"],
    ["Included in:", "包含于："],
    ["Insert emoji", "插入表情符号"],
    ["Instructions", "指令"],
    ["Last Updated", "最近更新"],
    ["Leaving Soon", "即将下线"],
    ["Legacy Light", "旧版浅色"],
    ["Limited time", "限时提供"],
    ["Live browser", "实时浏览器"],
    ["Local Chrome", "本地 Chrome"],
    ["Make default", "设为默认"],
    ["Manage Hooks", "管理 Hook"],
    ["Manage hooks", "管理 Hook"],
    ["Manual Order", "手动排序"],
    ["Mark as Read", "标记为已读"],
    ["Mention Page", "提及页面"],
    ["Middle Click", "中键点击"],
    ["More Plugins", "更多插件"],
    ["More actions", "更多操作"],
    ["More options", "更多选项"],
    ["Move pointer", "移动指针"],
    ["Multi-select", "多选"],
    ["Needs review", "需要审查"],
    ["New Terminal", "新建终端"],
    ["New Worktree", "新建工作树"],
    ["No documents", "暂无文档"],
    ["No subagents", "暂无子智能体"],
    ["OAuth client", "OAuth 客户端"],
    ["Open Plugins", "打开插件"],
    ["Open Preview", "打开预览"],
    ["Opening page", "正在打开网页"],
    ["Orchestrator", "编排器"],
    ["Org required", "组织要求"],
    ["Out of quota", "配额已用完"],
    ["Out of range", "超出范围"],
    ["Overview tab", "概览标签页"],
    ["Path copied!", "路径已复制！"],
    ["Pre Tool Use", "工具使用前"],
    ["Pressing key", "正在按下按键"],
    ["Previous (←)", "上一个 (←)"],
    ["Project Name", "项目名称"],
    ["Provisioning", "正在预配"],
    ["Quick switch", "快速切换"],
    ["Rate limited", "速率受限"],
    ["Reading page", "正在读取网页"],
    ["Recent Files", "近期文件"],
    ["Recent files", "近期文件"],
    ["Record Audio", "录制音频"],
    ["Recording...", "正在录音…"],
    ["Remove audio", "移除音频"],
    ["Rename Group", "重命名分组"],
    ["Repeat every", "重复：每"],
    ["Replace with", "替换为"],
    ["Replacing...", "正在替换…"],
    ["Repo default", "代码库默认分支"],
    ["Report Issue", "报告问题"],
    ["Repositories", "代码库"],
    ["Resetting...", "正在重置…"],
    ["Resolving...", "正在解析…"],
    ["Restart Task", "重启任务"],
    ["Restore Pane", "还原面板"],
    ["Save Comment", "保存评论"],
    ["Scroll right", "向右滚动"],
    ["Scrolling up", "正在向上滚动"],
    ["Search flags", "搜索标志"],
    ["Search sites", "搜索网站"],
    ["Searched web", "已搜索网页"],
    ["Searching...", "正在搜索…"],
    ["Secret value", "密钥值"],
    ["See Activity", "查看活动记录"],
    ["Select Agent", "选择智能体"],
    ["Select Model", "选择模型"],
    ["Select Theme", "选择主题"],
    ["Send Message", "发送消息"],
    ["Send message", "发送消息"],
    ["Sent Message", "已发送消息"],
    ["Setup script", "设置脚本"],
    ["Show API key", "显示 API 密钥"],
    ["Show Details", "显示详细信息"],
    ["Show More...", "显示更多..."],
    ["Show Plugins", "显示插件"],
    ["Show details", "显示详细信息"],
    ["Sidecar View", "Sidecar 视图"],
    ["Signing out…", "正在退出…"],
    ["Skills & MCP", "Skill 与 MCP"],
    ["Stage change", "暂存更改"],
    ["Start Plugin", "启动插件"],
    ["Stop Editing", "停止编辑"],
    ["Subscription", "订阅"],
    ["Switch Roles", "切换角色"],
    ["Tab Settings", "标签页设置"],
    ["Take control", "接管控制权"],
    ["Terminal tab", "终端标签页"],
    ["Toggle Agent", "切换智能体"],
    ["Undo To Here", "撤销到此处"],
    ["Undo to Here", "撤销到此处"],
    ["Unknown edit", "未知编辑"],
    ["Unsent draft", "未发送的草稿"],
    ["Upload Files", "上传文件"],
    ["Uploading...", "正在上传…"],
    ["Use Existing", "使用现有项目"],
    ["Use computer", "使用电脑"],
    ["User message", "用户消息"],
    ["Verification", "验证"],
    ["Video player", "视频播放器"],
    ["Viewing Diff", "正在查看差异"],
    ["Virtual File", "虚拟文件"],
    ["Voice engine", "语音引擎"],
    ["Voice volume", "语音音量"],
    ["Weekly Limit", "周额度"],
    ["Working copy", "工作副本"],
    ["Yes, install", "是，安装"],
    ["Zoom out (-)", "缩小 (-)"],
    ["new worktree", "新工作树"],
    ["or copy link", "或复制链接"],
    ["unique title", "唯一标题"],
    ["Accept Step", "接受步骤"],
    ["Add & apply", "添加并应用"],
    ["Add Comment", "添加评论"],
    ["Add Context", "添加上下文"],
    ["Add Handler", "添加处理程序"],
    ["Add a skill", "添加 Skill"],
    ["Add account", "添加账号"],
    ["Add context", "添加上下文"],
    ["Add to Chat", "添加到对话"],
    ["Add trigger", "添加触发器"],
    ["Address bar", "地址栏"],
    ["After image", "修改后的图片"],
    ["Agent Edits", "智能体编辑"],
    ["Amending...", "正在修正…"],
    ["App version", "应用版本"],
    ["Application", "应用"],
    ["Auth format", "身份验证格式"],
    ["Automations", "自动化"],
    ["Bookmarking", "正在添加书签："],
    ["Browser Use", "浏览器使用"],
    ["Cancel (⌃C)", "取消 (⌃C)"],
    ["Cancel Edit", "取消编辑"],
    ["Cancel Task", "取消任务"],
    ["Cancel step", "取消步骤"],
    ["Chat Layout", "对话布局"],
    ["Check again", "重新检查"],
    ["Checking...", "正在检查…"],
    ["Close (Esc)", "关闭 (Esc)"],
    ["Close Panel", "关闭面板"],
    ["Code Search", "代码搜索"],
    ["Connecting…", "正在连接…"],
    ["Connections", "连接"],
    ["Cookie name", "Cookie 名称"],
    ["Copy output", "复制输出"],
    ["Copy prompt", "复制提示词"],
    ["Creating...", "正在创建…"],
    ["Custom View", "自定义视图"],
    ["Danger Zone", "危险操作"],
    ["Decorations", "装饰项"],
    ["Definition:", "定义："],
    ["Delete Hook", "删除 Hook"],
    ["Delete Task", "删除任务"],
    ["Deleting...", "正在删除…"],
    ["Deliverable", "产物"],
    ["Description", "说明"],
    ["Device Name", "设备名称"],
    ["Device name", "设备名称"],
    ["Directories", "目录"],
    ["Dismiss Tip", "关闭提示"],
    ["Dismiss app", "关闭应用"],
    ["Empty table", "表格为空"],
    ["Enable Task", "启用任务"],
    ["Enabling...", "正在启用…"],
    ["Enter value", "输入值"],
    ["Environment", "环境"],
    ["File Access", "文件访问"],
    ["File Picker", "文件选择器"],
    ["File Viewer", "文件查看器"],
    ["File Writes", "文件写入"],
    ["File writes", "文件写入"],
    ["Filter feed", "筛选动态"],
    ["Filter rows", "筛选行"],
    ["Finalizing…", "正在完成…"],
    ["Fit to Page", "适合页面"],
    ["Focus Input", "聚焦输入框"],
    ["Focus Panel", "聚焦面板"],
    ["Forked from", "分支自"],
    ["Full access", "完整访问权限"],
    ["Full screen", "全屏"],
    ["Generations", "生成次数"],
    ["Get API key", "获取 API 密钥"],
    ["Get Started", "开始使用"],
    ["Get started", "开始使用"],
    ["Got it done", "完成了任务"],
    ["Grand Total", "总计"],
    ["HTML viewer", "HTML 查看器"],
    ["Header name", "标头名称"],
    ["Import more", "导入更多"],
    ["In Progress", "进行中"],
    ["In progress", "进行中"],
    ["Interrupted", "已中断"],
    ["JJ worktree", "JJ 工作树"],
    ["Jetski Chat", "Jetski 聊天"],
    ["Keybindings", "按键绑定"],
    ["Last 7 days", "最近 7 天"],
    ["Last Prompt", "最近提示词"],
    ["Legacy Dark", "旧版深色"],
    ["Light Theme", "浅色主题"],
    ["Link copied", "已复制链接"],
    ["Local chats", "本地对话"],
    ["Log back in", "重新登录"],
    ["MCP Servers", "MCP 服务器"],
    ["MCP servers", "MCP 服务器"],
    ["Mark Unread", "标记为未读"],
    ["Marked done", "已标记为完成"],
    ["Marketplace", "插件市场"],
    ["Misheard me", "听错了我的话"],
    ["Model Quota", "模型配额"],
    ["Modified in", "已在"],
    ["Needs Input", "需要输入"],
    ["New Project", "新建项目"],
    ["New project", "新建项目"],
    ["No Subtitle", "无副标题"],
    ["No branches", "无分支"],
    ["No command.", "暂无命令。"],
    ["No projects", "暂无项目"],
    ["No runs yet", "尚未运行"],
    ["No shortcut", "无快捷键"],
    ["Not running", "未运行"],
    ["Not started", "未开始"],
    ["Not trusted", "不受信任"],
    ["Only Unread", "仅限未读"],
    ["Open Folder", "打开文件夹"],
    ["Open Search", "打开搜索"],
    ["Open in Hub", "在 Hub 中打开"],
    ["Open in Tab", "在标签页中打开"],
    ["Open in tab", "在标签页中打开"],
    ["Open parent", "打开父级"],
    ["Page title:", "页面标题："],
    ["Permissions", "权限"],
    ["Pin Project", "固定项目"],
    ["Preferences", "偏好设置"],
    ["Project ID:", "项目 ID："],
    ["Query param", "查询参数"],
    ["Quick Start", "快速开始"],
    ["RECOMMENDED", "推荐"],
    ["Read access", "读取权限"],
    ["Recommended", "推荐"],
    ["Reject Step", "拒绝步骤"],
    ["Remote only", "仅远程"],
    ["Remove file", "移除文件"],
    ["Removing...", "正在移除…"],
    ["Repeat unit", "重复单位"],
    ["Right-click", "右键点击"],
    ["Run cleared", "已清除运行记录"],
    ["SSH config:", "SSH 配置："],
    ["Save Secret", "保存密钥"],
    ["Scroll down", "向下滚动"],
    ["Scroll left", "向左滚动"],
    ["Select plan", "选择方案"],
    ["Setting up…", "正在配置…"],
    ["Site Access", "网站访问权限"],
    ["Skipping...", "正在跳过..."],
    ["Split Right", "向右拆分"],
    ["Start voice", "开始语音"],
    ["Starting...", "正在启动…"],
    ["Stop & send", "停止并发送"],
    ["Stopping...", "正在停止…"],
    ["Strict Mode", "严格模式"],
    ["Submit code", "提交授权码"],
    ["Suggestions", "建议"],
    ["Tab to Jump", "按下 Tab 跳转"],
    ["Text viewer", "文本查看器"],
    ["Thinking...", "正在思考…"],
    ["Third-party", "第三方"],
    ["Token Usage", "Token 用量"],
    ["Tool Output", "工具输出"],
    ["Unavailable", "不可用"],
    ["Uncommitted", "未提交的更改"],
    ["Updating...", "正在更新…"],
    ["Use Default", "使用默认"],
    ["User Intent", "用户意图"],
    ["Valid until", "有效期至"],
    ["Voice Speed", "语速"],
    ["Voice speed", "语速"],
    ["Web Preview", "网页预览"],
    ["Write Files", "写入文件"],
    ["Write files", "写入文件"],
    ["Zoom in (+)", "放大 (+)"],
    ["breadcrumbs", "路径导航"],
    ["or join the", "或加入"],
    ["unique name", "唯一名称"],
    ["#1 Primary", "#1 首选"],
    ["(no title)", "（无标题）"],
    ["+ Add Hook", "+ 添加 Hook"],
    ["<100 users", "<100 位用户"],
    ["Accept all", "全部接受"],
    ["Access app", "访问应用"],
    ["Active now", "当前正在使用"],
    ["Add Folder", "添加文件夹"],
    ["Add anyway", "仍要添加"],
    ["Add bundle", "添加组合包"],
    ["Add secret", "添加密钥"],
    ["Agent said", "智能体说"],
    ["All agents", "所有智能体"],
    ["Allow once", "允许一次"],
    ["Always Ask", "总是询问"],
    ["Always run", "始终运行"],
    ["Appearance", "外观"],
    ["Audio File", "音频文件"],
    ["Audio clip", "音频片段"],
    ["Automation", "自动化"],
    ["Avatar URL", "头像 URL"],
    ["Background", "背景色"],
    ["Basic auth", "基本身份验证"],
    ["Bookmarked", "已添加书签："],
    ["Breadcrumb", "面包屑导航"],
    ["Bug Report", "错误报告"],
    ["Chat Input", "聊天输入"],
    ["Checkpoint", "检查点"],
    ["CitC Clone", "CitC 克隆"],
    ["Code block", "代码块"],
    ["Compacting", "正在压缩"],
    ["Conditions", "条件"],
    ["Connectors", "连接器"],
    ["Copy Image", "复制图片"],
    ["Copy image", "复制图片"],
    ["Copy value", "复制值"],
    ["Create New", "创建新项目"],
    ["Cut me off", "打断了我的话"],
    ["Dark Theme", "深色主题"],
    ["Date Added", "添加日期"],
    ["Declining…", "正在拒绝…"],
    ["Delete all", "全部删除"],
    ["Delete key", "删除密钥"],
    ["Deprecated", "已弃用"],
    ["Design Doc", "设计文档"],
    ["Disconnect", "断开连接"],
    ["Edit Model", "编辑模型"],
    ["Edit title", "编辑标题"],
    ["Enterprise", "企业"],
    ["Every hour", "每小时"],
    ["Every week", "每周"],
    ["Exit split", "退出分屏"],
    ["Expand All", "全部展开"],
    ["Extensions", "扩展"],
    ["Extra High", "极高"],
    ["File Reads", "文件读取"],
    ["File reads", "文件读取"],
    ["First page", "第一页"],
    ["Foreground", "前景色"],
    ["Full Error", "完整错误信息"],
    ["Go Forward", "前进"],
    ["Go to Home", "前往首页"],
    ["Go to Test", "转到测试"],
    ["Going back", "正在后退"],
    ["Google Doc", "Google 文档"],
    ["Group name", "分组名称"],
    ["Hey there!", "您好！"],
    ["Hide token", "隐藏令牌"],
    ["Hide tools", "隐藏工具"],
    ["Image URL:", "图片 URL："],
    ["Importing…", "正在导入…"],
    ["In 3 hours", "3 小时后"],
    ["Inbox Mode", "收件箱模式"],
    ["Installing", "正在安装"],
    ["Invite now", "立即邀请"],
    ["Learn More", "了解详情"],
    ["Learn more", "了解详情"],
    ["Legal Help", "法律帮助"],
    ["Loading...", "正在加载…"],
    ["Local only", "仅限本地"],
    ["Looks good", "看起来不错"],
    ["MCP server", "MCP 服务器"],
    ["Main Agent", "主智能体"],
    ["Match case", "区分大小写"],
    ["Microphone", "麦克风"],
    ["Models Tab", "模型标签页"],
    ["Navigation", "导航"],
    ["New Window", "新建窗口"],
    ["Next match", "下一个匹配项"],
    ["Next voice", "下一个语音"],
    ["No Project", "无项目"],
    ["No Results", "无结果"],
    ["No results", "未找到结果"],
    ["No uploads", "暂无已上传文件"],
    ["Not secure", "不安全"],
    ["PDF viewer", "PDF 查看器"],
    ["Parse .env", "解析 .env"],
    ["Paste .env", "粘贴 .env"],
    ["Paste code", "粘贴授权码"],
    ["Permission", "权限"],
    ["Pushing...", "正在推送…"],
    ["Quick Open", "快速打开"],
    ["Read Files", "读取文件"],
    ["Read files", "读取文件"],
    ["Recordings", "录音"],
    ["References", "引用"],
    ["Reject all", "全部拒绝"],
    ["Reload app", "重新加载应用"],
    ["Repository", "代码库"],
    ["Reset Zoom", "重置缩放"],
    ["Review tab", "审核标签页"],
    ["Revoke all", "全部撤销"],
    ["SSH Config", "SSH 配置"],
    ["Save Image", "保存图片"],
    ["Save Video", "保存视频"],
    ["Scan again", "重新扫描"],
    ["Screenshot", "截图"],
    ["Searching…", "正在搜索…"],
    ["Select All", "全选"],
    ["Send reply", "发送回复"],
    ["Server URL", "服务器 URL"],
    ["Setting up", "正在配置"],
    ["Settings -", "设置 -"],
    ["Show token", "显示令牌"],
    ["Side Panel", "侧边面板"],
    ["Split Down", "向下拆分"],
    ["Standalone", "独立"],
    ["Switch mic", "切换麦克风"],
    ["Tab Import", "按下 Tab 导入"],
    ["Thumbnails", "缩略图"],
    ["To update:", "如要更新："],
    ["Tool Calls", "工具调用"],
    ["Turbo mode", "极速模式"],
    ["UI Actions", "界面操作"],
    ["UI Plugins", "UI 插件"],
    ["UI plugins", "UI 插件"],
    ["Unmute (m)", "取消静音 (m)"],
    ["Unmute Tab", "取消标签页静音"],
    ["Unmute mic", "取消麦克风静音"],
    ["Unmute tab", "取消标签页静音"],
    ["Unpairing…", "正在取消配对…"],
    ["Unverified", "未验证"],
    ["Update all", "全部更新"],
    ["Use @drive", "使用 @drive"],
    ["View Debug", "查看调试信息"],
    ["View Usage", "查看用量"],
    ["View plans", "查看方案"],
    ["Voice Mode", "语音模式"],
    ["Voice mode", "语音模式"],
    ["WIF Config", "WIF 配置"],
    ["Watch live", "实时查看"],
    ["Working...", "正在工作..."],
    ["Workspaces", "工作区"],
    ["Yes, allow", "是，允许"],
    ["Your Plan:", "您的方案："],
    ["Your plans", "您的方案"],
    ["Zoom Level", "缩放级别"],
    ["and select", "并选择"],
    ["chat space", "聊天群组"],
    ["e.g., curl", "例如：curl"],
    ["forced off", "强制关闭"],
    ["(skipped)", "（已跳过）"],
    ["<1K users", "<1,000 位用户"],
    ["Actuation", "操作"],
    ["Add Model", "添加模型"],
    ["Add Skill", "添加 Skill"],
    ["Add files", "添加文件"],
    ["Add label", "添加标签"],
    ["Adding...", "正在添加…"],
    ["Agent ID:", "智能体 ID："],
    ["All Files", "所有文件"],
    ["Alt text:", "替代文本："],
    ["Always on", "始终开启"],
    ["Analyzing", "正在分析"],
    ["Arguments", "参数"],
    ["Artifacts", "产物"],
    ["Ask first", "先询问"],
    ["Automatic", "自动"],
    ["Browsing…", "正在浏览…"],
    ["Canceling", "正在取消"],
    ["Cancelled", "已取消"],
    ["Changelog", "更新日志"],
    ["Checking…", "正在检查…"],
    ["Clear all", "全部清除"],
    ["Client ID", "客户端 ID"],
    ["Close Tab", "关闭标签页"],
    ["Completed", "已完成"],
    ["Configure", "配置"],
    ["Connected", "已连接"],
    ["Copy Link", "复制链接"],
    ["Copy Path", "复制路径"],
    ["Copy code", "复制代码"],
    ["Copy link", "复制链接"],
    ["Copy path", "复制路径"],
    ["Creating…", "正在创建…"],
    ["Customize", "自定义"],
    ["Data loss", "数据丢失"],
    ["Developer", "开发者"],
    ["Dictation", "语音输入"],
    ["Directory", "目录"],
    ["Dismissed", "已关闭"],
    ["Documents", "文档"],
    ["Downloads", "下载内容"],
    ["Empty log", "日志为空"],
    ["End voice", "结束语音"],
    ["Error ID:", "错误 ID："],
    ["Every day", "每天"],
    ["Execution", "执行"],
    ["Exploring", "正在探索"],
    ["Fig share", "Fig 共享"],
    ["Focus app", "切换到应用"],
    ["Font Size", "字体大小"],
    ["Font size", "字体大小"],
    ["Full Logs", "完整日志"],
    ["Full View", "完整视图"],
    ["Hide snow", "隐藏飘雪"],
    ["How often", "重复频率"],
    ["In 1 hour", "1 小时后"],
    ["Input Box", "输入框"],
    ["Installed", "已安装"],
    ["Issued by", "颁发者"],
    ["Issued to", "颁发给"],
    ["Keep Open", "保持打开"],
    ["Knowledge", "知识库"],
    ["Last Used", "上次使用"],
    ["Last page", "最后一页"],
    ["Launchpad", "启动台"],
    ["Live chat", "Live 对话"],
    ["Location:", "位置："],
    ["MCP Tools", "MCP 工具"],
    ["MCP error", "MCP 错误"],
    ["MCP tools", "MCP 工具"],
    ["Mark Read", "标记为已读"],
    ["Mark done", "标记为已完成"],
    ["Mentioned", "被提及"],
    ["More info", "更多信息"],
    ["Move Down", "下移"],
    ["Needs you", "需要您处理"],
    ["New Group", "新建分组"],
    ["New value", "新值"],
    ["Next Page", "下一页"],
    ["Next card", "下一张卡片"],
    ["Next week", "下周"],
    ["No access", "无访问权限"],
    ["Non-admin", "非管理员"],
    ["Not Found", "未找到"],
    ["Not found", "未找到"],
    ["Open Diff", "打开差异"],
    ["Open File", "打开文件"],
    ["Open link", "打开链接"],
    ["Open with", "打开方式"],
    ["Paste key", "粘贴密钥"],
    ["Pause (k)", "暂停 (k)"],
    ["Press key", "按下按键"],
    ["Prototype", "原型"],
    ["Rate call", "评价通话"],
    ["Read URLs", "读取 URL"],
    ["Read page", "已读取网页"],
    ["Reconnect", "重新连接"],
    ["Recording", "正在录音"],
    ["Remaining", "剩余"],
    ["Resources", "资源"],
    ["Resuming…", "正在恢复…"],
    ["Run error", "运行错误"],
    ["SSH Host…", "SSH 主机…"],
    ["Sandboxed", "沙盒化"],
    ["Saving...", "正在保存…"],
    ["Scheduled", "定时运行"],
    ["Scroll up", "向上滚动"],
    ["Scrolling", "正在滚动"],
    ["Search...", "搜索…"],
    ["Searching", "正在搜索"],
    ["See Plans", "查看方案"],
    ["See plans", "查看方案"],
    ["Select...", "选择…"],
    ["Selecting", "正在选择"],
    ["Selection", "选择"],
    ["Shortcuts", "快捷键"],
    ["Show Less", "收起"],
    ["Show Menu", "显示菜单"],
    ["Show more", "显示更多"],
    ["Signed in", "已登录"],
    ["Starting…", "正在启动…"],
    ["Step Type", "步骤类型"],
    ["Stop Task", "停止任务"],
    ["Stopping…", "正在停止…"],
    ["Subagents", "子智能体"],
    ["Subtitles", "副标题"],
    ["Switch To", "切换至"],
    ["System UI", "系统 UI"],
    ["Tab Speed", "Tab 补全速度"],
    ["Task Logs", "任务日志"],
    ["Telemetry", "遥测"],
    ["Terminals", "终端"],
    ["Thinking…", "正在思考…"],
    ["Too wordy", "回答太啰嗦"],
    ["Triggered", "已触发"],
    ["Try Again", "重试"],
    ["Try again", "重试"],
    ["Type text", "输入文本"],
    ["Unarchive", "取消归档"],
    ["Unpin Tab", "取消固定标签页"],
    ["Untracked", "未跟踪"],
    ["Updating…", "正在更新…"],
    ["Use reset", "使用重置"],
    ["Used for:", "用于："],
    ["User type", "用户类型"],
    ["Valid CEL", "有效的 CEL"],
    ["View Diff", "查看差异"],
    ["View File", "查看文件"],
    ["View Logs", "查看日志"],
    ["View Page", "查看网页"],
    ["View plan", "查看计划"],
    ["Wednesday", "星期三"],
    ["Workflows", "工作流"],
    ["Workspace", "工作区"],
    ["Yesterday", "昨天"],
    ["Your Plan", "您的方案"],
    ["Your plan", "您的方案"],
    ["by Google", "由 Google 提供"],
    ["copy link", "复制链接"],
    ["e.g. work", "例如：工作"],
    ["forced on", "强制开启"],
    ["regrouped", "重新分组"],
    ["1 invite", "1 个邀请"],
    ["1 person", "1 人"],
    ["5h limit", "5 小时限额"],
    ["API Keys", "API 密钥"],
    ["Accounts", "账号"],
    ["Accurate", "准确无误"],
    ["Add site", "添加网站"],
    ["Advanced", "高级"],
    ["All runs", "全部运行记录"],
    ["Analyzed", "已分析"],
    ["Annotate", "标注"],
    ["Any time", "不限时间"],
    ["Approved", "已批准"],
    ["Archived", "已归档"],
    ["Artifact", "产物"],
    ["Auto Pin", "自动固定"],
    ["Bot Name", "机器人名称"],
    ["Built In", "内置"],
    ["Business", "商务"],
    ["Canceled", "已取消"],
    ["Category", "类别"],
    ["Clicking", "正在点击"],
    ["Command:", "命令："],
    ["Commands", "命令"],
    ["Comments", "评论"],
    ["Computer", "计算机"],
    ["Conflict", "冲突"],
    ["Contents", "内容"],
    ["Continue", "继续"],
    ["Contrast", "对比度"],
    ["Creating", "正在创建"],
    ["Deleting", "正在删除"],
    ["Details:", "详情："],
    ["Disabled", "已停用"],
    ["Document", "文档"],
    ["Domains:", "域名："],
    ["Download", "下载"],
    ["Dragging", "正在拖动"],
    ["Excluded", "已排除"],
    ["Explored", "已探索"],
    ["External", "外部"],
    ["Featured", "精选"],
    ["Feedback", "反馈"],
    ["Fit Mode", "适配模式"],
    ["For Turn", "按轮次"],
    ["Group By", "分组方式"],
    ["Hide all", "隐藏全部"],
    ["Hovering", "正在悬停"],
    ["Joining…", "正在加入…"],
    ["Just now", "刚刚"],
    ["Language", "语言"],
    ["Last run", "上次运行"],
    ["License:", "许可证："],
    ["Loading…", "正在加载…"],
    ["Location", "位置"],
    ["Matcher:", "匹配器："],
    ["Maximize", "最大化"],
    ["Mentions", "提及"],
    ["Minimize", "最小化"],
    ["Modified", "已修改"],
    ["Mute (m)", "静音 (m)"],
    ["Mute Tab", "将标签页静音"],
    ["Mute mic", "将麦克风静音"],
    ["Mute tab", "将标签页静音"],
    ["New code", "新配对码"],
    ["Next (→)", "下一个 (→)"],
    ["Next run", "下次运行"],
    ["Nickname", "昵称"],
    ["No links", "暂无链接"],
    ["Open App", "打开应用"],
    ["Open IDE", "打开 IDE"],
    ["Open URL", "打开 URL"],
    ["Open app", "打开应用"],
    ["Open doc", "打开文档"],
    ["Optional", "可选"],
    ["Overview", "概览"],
    ["Payload:", "数据："],
    ["Planning", "规划"],
    ["Play (k)", "播放 (k)"],
    ["Previous", "上一步"],
    ["Projects", "项目"],
    ["Protocol", "协议"],
    ["Purchase", "购买"],
    ["Read URL", "已读取 URL"],
    ["Rejected", "已拒绝"],
    ["Relaunch", "重新启动"],
    ["Required", "必需"],
    ["Resolved", "已解决"],
    ["SSH Host", "SSH 主机"],
    ["SSH host", "SSH 主机"],
    ["Saturday", "星期六"],
    ["Schedule", "时间表"],
    ["Scrolled", "已滚动"],
    ["Searched", "已搜索"],
    ["Sections", "分段"],
    ["Security", "安全"],
    ["See less", "收起"],
    ["See more", "查看更多"],
    ["Send Now", "立即发送"],
    ["Sending…", "正在发送…"],
    ["Settings", "设置"],
    ["Show All", "显示全部"],
    ["Show all", "显示全部"],
    ["Sign Out", "退出账号"],
    ["Sign out", "退出登录"],
    ["Starting", "正在启动"],
    ["Subagent", "子智能体"],
    ["Subtitle", "副标题"],
    ["Task Log", "任务日志"],
    ["Terminal", "终端"],
    ["Thinking", "正在思考"],
    ["Thursday", "星期四"],
    ["Timeout:", "超时："],
    ["Tomorrow", "明天"],
    ["Too slow", "响应太慢"],
    ["Untitled", "无标题"],
    ["Updating", "正在更新"],
    ["Validate", "验证"],
    ["Voice on", "语音已开启"],
    ["Waiting…", "正在等待…"],
    ["Wake now", "立即唤醒"],
    ["Workflow", "工作流"],
    ["Working…", "正在处理…"],
    ["Worktree", "工作树"],
    ["You said", "您说"],
    ["Zoom Out", "缩小"],
    ["Zoom out", "缩小"],
    ["[MODIFY]", "[修改]"],
    ["from CLI", "来自 CLI"],
    ["from IDE", "来自 IDE"],
    ["just now", "刚刚"],
    ["searches", "搜索"],
    ["tokens (", "Token ("],
    ["(empty)", "（空）"],
    ["1 Draft", "1 份草稿"],
    ["1 other", "其他 1 人"],
    ["14 days", "14 天"],
    ["21 days", "21 天"],
    ["API key", "API 密钥"],
    ["Aborted", "已中止"],
    ["Account", "账号"],
    ["Actions", "操作"],
    ["Add All", "全部添加"],
    ["Add MCP", "添加 MCP"],
    ["Applied", "已应用"],
    ["Approve", "批准"],
    ["Archive", "归档"],
    ["Backoff", "等待重试"],
    ["Blocked", "已阻止"],
    ["Browser", "浏览器"],
    ["Bundles", "组合包"],
    ["Changes", "更改"],
    ["Change…", "更改..."],
    ["Command", "命令"],
    ["Comment", "评论"],
    ["Commits", "提交"],
    ["Confirm", "确认"],
    ["Connect", "连接"],
    ["Context", "上下文"],
    ["Control", "控件"],
    ["Copied!", "已复制！"],
    ["Created", "已创建"],
    ["Custom…", "自定义…"],
    ["Decline", "拒绝"],
    ["Default", "默认"],
    ["Deleted", "已删除"],
    ["Demoted", "已降级"],
    ["Desktop", "桌面"],
    ["Details", "详情"],
    ["Disable", "停用"],
    ["Discard", "放弃"],
    ["Dismiss", "忽略"],
    ["Display", "显示"],
    ["Earlier", "更早"],
    ["Editing", "正在编辑"],
    ["Enabled", "已启用"],
    ["Env var", "环境变量"],
    ["Filters", "筛选条件"],
    ["Folders", "文件夹"],
    ["Forward", "前进"],
    ["General", "常规"],
    ["Go Back", "后退"],
    ["Granted", "已授予"],
    ["Helpers", "辅助函数"],
    ["History", "历史"],
    ["In chat", "在对话中"],
    ["Inspect", "检查"],
    ["Install", "安装"],
    ["Loading", "正在加载"],
    ["MCP App", "MCP 应用"],
    ["Machine", "机器"],
    ["Members", "成员"],
    ["Message", "消息"],
    ["Move Up", "上移"],
    ["New Tab", "新建标签页"],
    ["Not now", "暂不"],
    ["Not set", "未设置"],
    ["Offline", "离线"],
    ["Open In", "打开方式"],
    ["Options", "选项"],
    ["Paused.", "已暂停。"],
    ["Pending", "启动中"],
    ["Pin Tab", "固定标签页"],
    ["Plugin:", "插件："],
    ["Plugins", "插件"],
    ["Preview", "预览"],
    ["Proceed", "继续"],
    ["Profile", "配置文件"],
    ["Project", "项目"],
    ["QR code", "二维码"],
    ["Reading", "正在读取"],
    ["Refresh", "刷新"],
    ["Release", "松开"],
    ["Removed", "已移除"],
    ["Renamed", "已重命名"],
    ["Reorder", "调整顺序"],
    ["Replace", "替换"],
    ["Resolve", "标记为已处理"],
    ["Respond", "回复"],
    ["Restart", "重启"],
    ["Restore", "恢复"],
    ["Run Now", "立即运行"],
    ["Run now", "立即运行"],
    ["Running", "运行中"],
    ["Runs as", "运行身份"],
    ["Runs in", "运行对话"],
    ["Runs on", "运行于"],
    ["Save to", "保存到"],
    ["Saving…", "正在保存…"],
    ["Science", "科学"],
    ["Scopes:", "权限范围："],
    ["See all", "查看全部"],
    ["Sidebar", "边栏"],
    ["Sign In", "登录"],
    ["Sign in", "登录"],
    ["Skipped", "已跳过"],
    ["Snoozed", "已延后"],
    ["Sort By", "排序方式"],
    ["Source:", "来源："],
    ["Sources", "来源"],
    ["Stalled", "已卡住"],
    ["Started", "已启动"],
    ["Stopped", "已停止"],
    ["Suggest", "建议"],
    ["Trigger", "触发器"],
    ["Trusted", "受信任"],
    ["Tuesday", "星期二"],
    ["Unknown", "未知"],
    ["Untrust", "取消信任"],
    ["Updated", "已更新"],
    ["Updater", "更新程序"],
    ["Upgrade", "升级"],
    ["Uploads", "已上传的文件"],
    ["Verbose", "详细"],
    ["Version", "版本"],
    ["Waiting", "正在等待"],
    ["Website", "网站"],
    ["Working", "正在工作"],
    ["Zoom In", "放大"],
    ["Zoom in", "放大"],
    ["trigger", "触发器"],
    ["1 item", "1 项"],
    ["3 days", "3 天"],
    ["7 days", "7 天"],
    ["Accent", "强调色"],
    ["Accept", "接受"],
    ["Access", "访问"],
    ["Agents", "智能体"],
    ["Always", "始终"],
    ["Author", "作者"],
    ["Before", "修改前"],
    ["Branch", "分支"],
    ["Browse", "浏览"],
    ["Cancel", "取消"],
    ["Change", "更改"],
    ["Checks", "检查"],
    ["Chosen", "已选择"],
    ["Closed", "已关闭"],
    ["Commit", "提交"],
    ["Copied", "已复制"],
    ["Create", "创建"],
    ["Custom", "自定义"],
    ["Delete", "删除"],
    ["Edited", "已编辑"],
    ["Editor", "编辑器"],
    ["Enable", "启用"],
    ["Error:", "错误："],
    ["Errors", "错误"],
    ["Europe", "欧洲"],
    ["Event:", "事件："],
    ["Events", "事件"],
    ["Expand", "展开"],
    ["Export", "导出"],
    ["Failed", "失败"],
    ["Fields", "字段"],
    ["Filter", "筛选"],
    ["Finder", "访达"],
    ["Folder", "文件夹"],
    ["Friday", "星期五"],
    ["Global", "全局"],
    ["Got it", "知道了"],
    ["Header", "标头"],
    ["Hidden", "已隐藏"],
    ["Hourly", "每小时"],
    ["Import", "导入"],
    ["Inline", "内联"],
    ["Issues", "Issue"],
    ["Layout", "布局"],
    ["Log in", "登录"],
    ["Manage", "管理"],
    ["Medium", "中"],
    ["Member", "成员"],
    ["Merged", "已合并"],
    ["Models", "模型"],
    ["Monday", "星期一"],
    ["Narrow", "窄"],
    ["Notice", "提示"],
    ["Online", "在线"],
    ["Output", "输出"],
    ["Paused", "已暂停"],
    ["People", "人员"],
    ["Pick →", "选择 →"],
    ["Picker", "选择器"],
    ["Pinned", "已固定"],
    ["Plugin", "插件"],
    ["Preset", "预设"],
    ["Prompt", "提示词"],
    ["Queued", "排队中"],
    ["Readme", "自述文件"],
    ["Recent", "最近使用"],
    ["Reject", "拒绝"],
    ["Reload", "重新加载"],
    ["Remote", "远程"],
    ["Remove", "移除"],
    ["Rename", "重命名"],
    ["Resume", "恢复"],
    ["Review", "审查"],
    ["Rewind", "回溯"],
    ["Saved!", "已保存！"],
    ["Scroll", "滚动"],
    ["Search", "搜索"],
    ["Set up", "设置"],
    ["Skills", "Skill"],
    ["Snooze", "延后"],
    ["Source", "来源"],
    ["Staged", "已暂存"],
    ["Status", "状态"],
    ["Strict", "严格"],
    ["Strong", "增强"],
    ["Submit", "提交"],
    ["Sunday", "星期日"],
    ["System", "系统"],
    ["Target", "目标"],
    ["Themes", "主题"],
    ["Title:", "标题："],
    ["Typing", "正在键入"],
    ["Unpair", "取消配对"],
    ["Unread", "未读"],
    ["Update", "更新"],
    ["Upload", "上传"],
    ["Uptime", "运行时长"],
    ["Value:", "当前值："],
    ["Verify", "验证"],
    ["Viewer", "查看器"],
    ["Voices", "语音"],
    ["Volume", "音量"],
    ["Weekly", "每周"],
    ["Window", "窗口"],
    ["Worked", "处理完成"],
    ["on the", "的"],
    ["1 day", "1 天"],
    ["Admin", "管理员"],
    ["After", "修改后"],
    ["Agent", "智能体"],
    ["Allow", "允许"],
    ["Amend", "修正"],
    ["Apply", "应用"],
    ["Block", "阻止"],
    ["Cache", "缓存"],
    ["Clear", "清除"],
    ["Click", "点击"],
    ["Close", "关闭"],
    ["Cloud", "云端"],
    ["Daily", "每日"],
    ["Debug", "调试"],
    ["Done.", "已完成。"],
    ["Draft", "草稿"],
    ["Email", "电子邮箱"],
    ["Error", "错误"],
    ["Event", "事件"],
    ["Feeds", "动态"],
    ["Files", "文件"],
    ["Go to", "转到"],
    ["Goals", "目标"],
    ["Help:", "帮助："],
    ["Hooks", "Hook"],
    ["Image", "图片"],
    ["Inbox", "收件箱"],
    ["Input", "输入"],
    ["Later", "稍后"],
    ["Light", "浅色"],
    ["Links", "链接"],
    ["Local", "本地"],
    ["Media", "媒体"],
    ["Merge", "合并"],
    ["Model", "模型"],
    ["Muted", "已静音"],
    ["Never", "从不"],
    ["Other", "其他"],
    ["Owner", "所有者"],
    ["Paste", "粘贴"],
    ["Pause", "暂停"],
    ["Query", "查询参数"],
    ["Queue", "排队"],
    ["Quota", "配额"],
    ["Quote", "引用"],
    ["Reads", "读取"],
    ["Ready", "已就绪"],
    ["Reply", "回复"],
    ["Reset", "重置"],
    ["Retry", "重试"],
    ["Rules", "规则"],
    ["Saved", "已保存"],
    ["Scope", "范围"],
    ["Setup", "设置"],
    ["Share", "分享"],
    ["Sound", "声音"],
    ["Split", "分屏"],
    ["Start", "启动"],
    ["Steps", "步骤"],
    ["Table", "表格"],
    ["Theme", "主题"],
    ["Today", "今天"],
    ["Trust", "信任"],
    ["Turbo", "极速"],
    ["Unpin", "取消固定"],
    ["Usage", "用量"],
    ["Value", "值"],
    ["Video", "视频"],
    ["Visit", "访问"],
    ["Voice", "语音"],
    ["Where", "位置"],
    ["Write", "写入"],
    ["files", "文件"],
    ["menu)", "菜单)"],
    [", or", "，或"],
    ["Apps", "应用"],
    ["Auto", "自动"],
    ["Back", "返回"],
    ["Chat", "对话"],
    ["Copy", "复制"],
    ["Dark", "深色"],
    ["Deny", "拒绝"],
    ["Docs", "文档"],
    ["Done", "完成"],
    ["Drag", "拖动"],
    ["Edit", "编辑"],
    ["Fast", "快"],
    ["File", "文件"],
    ["Fill", "填充"],
    ["Find", "查找"],
    ["Font", "字体"],
    ["Fork", "派生"],
    ["Free", "可用"],
    ["Goal", "目标"],
    ["Grid", "网格"],
    ["Help", "帮助"],
    ["Hide", "隐藏"],
    ["High", "高"],
    ["Hold", "按住"],
    ["Host", "主机"],
    ["Idle", "空闲"],
    ["Labs", "实验室"],
    ["Last", "上次"],
    ["Link", "链接"],
    ["Live", "实时"],
    ["Logs", "日志"],
    ["Mode", "模式"],
    ["More", "更多"],
    ["Move", "移动"],
    ["Name", "名称"],
    ["Next", "下一步"],
    ["None", "无"],
    ["Open", "打开"],
    ["Pane", "窗格"],
    ["Plan", "方案"],
    ["Play", "播放"],
    ["Push", "推送"],
    ["Quit", "退出"],
    ["Read", "读取"],
    ["Repo", "代码库"],
    ["Rule", "规则"],
    ["Runs", "运行记录"],
    ["Save", "保存"],
    ["Seek", "跳转"],
    ["Send", "发送"],
    ["Show", "显示"],
    ["Site", "网站"],
    ["Skip", "跳过"],
    ["Slow", "慢"],
    ["Stop", "停止"],
    ["Task", "任务"],
    ["Text", "文本"],
    ["Time", "时间"],
    ["Tool", "工具"],
    ["Turn", "本轮"],
    ["Type", "类型"],
    ["Undo", "撤销"],
    ["View", "查看"],
    ["Wait", "等待"],
    ["When", "时间"],
    ["Wide", "宽"],
    ["Zoom", "缩放"],
    ["0 B", "0 字节"],
    ["<1m", "<1 分钟"],
    ["Add", "添加"],
    ["All", "全部"],
    ["App", "应用"],
    ["Ask", "询问"],
    ["Cut", "剪切"],
    ["End", "结束"],
    ["Fit", "自适应"],
    ["Fix", "修复"],
    ["Key", "键"],
    ["Low", "低"],
    ["Max", "最大"],
    ["New", "新建"],
    ["Now", "当前"],
    ["Off", "关闭"],
    ["Pan", "平移"],
    ["Pin", "固定"],
    ["Ran", "已运行"],
    ["Run", "运行"],
    ["Use", "使用"],
    ["Yes", "是"],
    ["You", "您"],
    ["now", "刚刚"],
    ["No", "否"],
    ["OK", "确定"],
    ["On", "开启"],
    ["at", "于"],
  ]);

  // 根据长度倒序排序
const sortedPhrases = Array.from(phrases.entries()).sort((a, b) => b[0].length - a[0].length);
// 预建长度 > 15 的可子串替换词表，避免短文本空跑千余条正则。
const longPhrases = sortedPhrases.filter(([source]) => source.length > 15 && source !== 'Permanently delete');

// 小写词汇索引，便于精准匹配大小写差异
const lowerPhrases = new Map();
for (const [k, v] of phrases.entries()) {
  // “plugin” 同时是内置技能的调用名，只有首字母大写的控件才是“插件”。
  if (k === 'Plugin') continue;
  lowerPhrases.set(k.toLowerCase(), v);
}

// 词条正则缓存
const regexCache = new Map();
function getPhraseRegex(source) {
  let cached = regexCache.get(source);
  if (!cached) {
    const escaped = source.replace(/[|\\{}()[\]^$+*?.]/g, '\\$&');
    const startsWord = /^[A-Za-z0-9]/.test(source);
    const endsWord = /[A-Za-z0-9]$/.test(source);
    cached = new RegExp((startsWord ? '(?<![A-Za-z0-9])' : '') + escaped + (endsWord ? '(?![A-Za-z0-9])' : ''), 'g');
    regexCache.set(source, cached);
  }
  return cached;
}

// 精准独立词汇匹配（支持快捷键与末尾标点），防止短词在长句中误伤
function matchExactPhrase(trimmed) {
  if (phrases.has(trimmed)) return phrases.get(trimmed);
  const low = trimmed.toLowerCase();
  if (lowerPhrases.has(low)) return lowerPhrases.get(low);

  // 快捷键: 如 Save (Ctrl+S) 或 Save (⌘S)
  const scMatch = trimmed.match(/^(.+?)\s*\((Ctrl|Cmd|Alt|Shift|⌘|⌥|⇧|⌃)\+?([^)]*)\)$/i);
  if (scMatch) {
    const prefix = scMatch[1].trim();
    if (phrases.has(prefix)) return phrases.get(prefix) + ` (${scMatch[2]}${scMatch[3] ? '+' + scMatch[3] : ''})`;
    if (lowerPhrases.has(prefix.toLowerCase())) return lowerPhrases.get(prefix.toLowerCase()) + ` (${scMatch[2]}${scMatch[3] ? '+' + scMatch[3] : ''})`;
  }
  // 常见标点：冒号、省略号、问号、感叹号
  const puncMatch = trimmed.match(/^(.+?)([:：\?？!！…]+|\.{3,})$/);
  if (puncMatch) {
    const prefix = puncMatch[1].trim();
    if (phrases.has(prefix)) return phrases.get(prefix) + puncMatch[2];
    if (lowerPhrases.has(prefix.toLowerCase())) return lowerPhrases.get(prefix.toLowerCase()) + puncMatch[2];
  }
  return null;
}

const progressVerbs = {
  exploring: '正在探索', explored: '已探索',
  editing: '正在编辑', edited: '已编辑',
  running: '正在运行', ran: '已运行',
  searching: '正在搜索', searched: '已搜索',
  reading: '正在读取', read: '已读取'
};
const progressNouns = new Map([
  ['file', ['文件', '个']], ['files', ['文件', '个']],
  ['folder', ['文件夹', '个']], ['folders', ['文件夹', '个']],
  ['command', ['命令', '个']], ['commands', ['命令', '个']],
  ['artifact', ['产物', '个']], ['artifacts', ['产物', '个']],
  ['search', ['搜索', '次']], ['searches', ['搜索', '次']],
  ['task', ['任务', '个']], ['tasks', ['任务', '个']],
  ['page', ['网页', '个']], ['pages', ['网页', '个']],
  ['image', ['图片', '张']], ['images', ['图片', '张']],
  ['action', ['操作', '项']], ['actions', ['操作', '项']],
]);
const progressPartRegex = /^(exploring|explored|editing|edited|running|ran|searching|searched|reading|read)(?:\s*(?:(\d+)\s+)?(files?|folders?|commands?|artifacts?|searches?|tasks?|pages?|images?|actions?))?$/i;

// 智能体任务动态状态栏（例如：Exploring files, running commands ⌵）
function translateAgentProgress(str) {
  if (!str) return null;
  const clean = str.trim().replace(/\s*[⌵▼▾ˇ⌄\u2304\u25be\u25bc\u25bd]\s*$/, '').trim();

  const parts = clean.split(/\s*,\s*/);
  if (parts.length === 0) return null;

  const translatedParts = [];
  for (const part of parts) {
    const m = part.trim().match(progressPartRegex);
    if (!m) return null;
    const verbKey = m[1].toLowerCase();
    const v = progressVerbs[verbKey] || m[1];
    const count = m[2];
    const nounRaw = m[3];
    if (!nounRaw) {
      if (!/^(exploring|explored|editing|edited)$/.test(verbKey)) return null;
      translatedParts.push(v);
      continue;
    }
    const nounKey = nounRaw.toLowerCase();
    const nounEntry = progressNouns.get(nounKey);
    const n = nounEntry ? nounEntry[0] : nounRaw;
    const unit = nounEntry ? nounEntry[1] : '个';
    if (count !== undefined) {
      translatedParts.push(`${v} ${count} ${unit}${n}`);
    } else {
      translatedParts.push(`${v}${n}`);
    }
  }

  const trailingSuffix = str.endsWith(clean) ? '' : str.slice(str.indexOf(clean) + clean.length);
  return translatedParts.join('，') + trailingSuffix;
}

function formatRelativeTime(str) {
  if (!str) return str;
  return str
    .replace(/(\d+)\s*years?\b/gi, (_m, n) => n + ' 年')
    .replace(/(\d+)\s*months?\b/gi, (_m, n) => n + ' 个月')
    .replace(/(\d+)\s*weeks?\b/gi, (_m, n) => n + ' 周')
    .replace(/(\d+)\s*days?\b/gi, (_m, n) => n + ' 天')
    .replace(/(\d+)\s*hours?\b/gi, (_m, n) => n + ' 小时')
    .replace(/(\d+)\s*minutes?\b/gi, (_m, n) => n + ' 分钟')
    .replace(/(\d+)\s*seconds?\b/gi, (_m, n) => n + ' 秒')
    .replace(/,\s*/g, ' ')
    .trim();
}

// 仅格式化已确认模板中完整的日期字段，不改写路径、名称等用户数据。
const englishMonths = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
const englishDateRegex = /^(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/;
function localizeEnglishDates(str) {
  return str.replace(englishDateRegex, (match, month, day, year) => {
    const m = englishMonths[month.slice(0, month.toLowerCase() === 'sept' ? 4 : 3).toLowerCase()];
    const d = Number(day);
    if (!m || d < 1 || d > 31) return match;
    return year ? `${year} 年 ${m} 月 ${d} 日` : `${m} 月 ${d} 日`;
  });
}

function formatShortDuration(str) {
  return str
    .trim()
    .replace(/(\d+)\s*d\b/gi, '$1 天')
    .replace(/(\d+)\s*h\b/gi, '$1 小时')
    .replace(/(\d+)\s*m\b/gi, '$1 分钟')
    .replace(/(\d+)\s*s\b/gi, '$1 秒')
    .replace(/\s+/g, ' ');
}

const permissionScopes = {
  'when not in a project': '不在项目中时',
  'in this conversation': '在此对话中',
  'in this project': '在此项目中',
  'in this workspace': '在此工作区',
  globally: '全局',
};
const permissionActions = {
  'read access to this path': '读取此路径',
  'write access to this path': '写入此路径',
  'reading this URL': '读取此 URL',
  'executing actions on this URL': '在此 URL 上执行操作',
  'running this command outside the sandbox': '在沙盒外运行此命令',
  'running this command': '运行此命令',
  'using this MCP tool': '使用此 MCP 工具',
  'run (unsandboxed)': '在沙盒外运行',
  'grant administrator access for': '授予管理员权限',
  run: '运行',
  read: '读取',
  write: '写入',
  use: '使用',
  access: '访问',
};

// 权限目标属于数据：只翻译模板，并立即返回，禁止后续规则改写命令/路径。
function translatePermission(value) {
  const text = value.trim();
  const duration = text.match(/^Allow for (\d+) (hour|minute)s?$/);
  if (duration) return value.replace(text, () => '允许 ' + duration[1] + (duration[2] === 'hour' ? ' 小时' : ' 分钟'));
  const always = text.match(/^Always allow '([\s\S]+)'$/);
  if (always) return value.replace(text, () => "始终允许 '" + always[1] + "'");
  if (text.startsWith("始终允许 '")) return value;
  // MutationObserver 会再次观察到翻译后的文本；二次处理也须保持目标不变。
  if (/^(正在请求权限：|智能体需要权限才能|是，并.*(?:保存|始终允许)|保存规则以始终允许\s|与您配置的询问权限冲突：|需要手动确认：|允许\s)/s.test(text)) return value;
  let m, translated;
  if ((m = text.match(/^Requesting permission to (running this command outside the sandbox|running this command|read access to this path|write access to this path|reading this URL|executing actions on this URL|using this MCP tool|run \(unsandboxed\)|grant administrator access for|run|read|write|use|access) ([\s\S]+)$/))) {
    translated = '正在请求权限：' + permissionActions[m[1]] + ' ' + m[2];
  } else if ((m = text.match(/^Agent needs permission to execute JavaScript on ([\s\S]+)$/))) {
    translated = '智能体需要权限才能在 ' + m[1] + ' 上执行 JavaScript';
  } else if ((m = text.match(/^Agent needs permission to act on ([\s\S]+)$/))) {
    translated = '智能体需要权限才能操作 ' + m[1];
  } else if ((m = text.match(/^Yes, save rule for '([\s\S]*)' (when not in a project|in this conversation|in this project|in this workspace|globally)$/))) {
    translated = `是，并${permissionScopes[m[2]]}保存 '${m[1]}' 的规则`;
  } else if ((m = text.match(/^Yes, save rule (when not in a project|in this conversation|in this project|in this workspace|globally)$/))) {
    translated = `是，并${permissionScopes[m[1]]}保存规则`;
  } else if ((m = text.match(/^Yes, and always allow '([\s\S]*)'(?: (when not in a project|in this conversation|in this project|in this workspace|globally))?$/))) {
    translated = `是，并${permissionScopes[m[2]] || ''}始终允许 '${m[1]}'`;
  } else if ((m = text.match(/^Yes, and always allow(?: (when not in a project|in this conversation|in this project|in this workspace|globally))?$/))) {
    translated = `是，并${permissionScopes[m[1]] || ''}始终允许`;
  } else if ((m = text.match(/^Conflicts with your configured Ask permission: ([\s\S]+)$/))) {
    translated = '与您配置的询问权限冲突：' + m[1];
  } else if ((m = text.match(/^Requires manual confirmation: ([\s\S]+)$/))) {
    translated = '需要手动确认：' + m[1];
  } else if (!phrases.has(text) && !lowerPhrases.has(text.toLowerCase()) && (m = text.match(/^Save rule to always allow ([\s\S]+)\?$/))) {
    translated = '保存规则以始终允许 ' + m[1] + '？';
  } else if (!phrases.has(text) && !lowerPhrases.has(text.toLowerCase()) && (m = text.match(/^Allow ([\s\S]+)$/)) && !/^(?:Non-Flow|[a-z]+ing\s|[a-z]+\s+to\s)/i.test(m[1])) {
    translated = '允许 ' + m[1];
  } else if (/^(Requesting permission to |Agent needs permission to |Yes, (?:save rule|and always allow)|Conflicts with your configured Ask permission: |Requires manual confirmation: )/.test(text)) {
    return value; // 新版未知权限模板保留原文，不能冒险翻译其中的目标。
  } else {
    return null;
  }
  return value.replace(text, () => translated); // 回调避免目标中的 $& / $' 被当作替换指令。
}

// 工具步骤中的查询、URL、文件模式和工具名是变量，整体匹配后立即返回。
const activityPrefixes = [
  ['Read URL: ', '已读取 URL：'], ['Searched web: ', '已搜索网页：'],
  ['Searched for files: ', '已搜索文件：'], ['Invoked subagent: ', '已调用子智能体：'],
  ['Used MCP tool: ', '已使用 MCP 工具：'], ['Forked from ', '派生自 '],
];
function translateSingleActivityStep(step) {
  const exact = matchExactPhrase(step);
  if (exact) return exact;
  for (const [prefix, translated] of activityPrefixes) {
    if (step.startsWith(prefix) && step.length > prefix.length) {
      return translated + step.slice(prefix.length);
    }
  }
  const browser = step.match(/^Using browser(?: · ([\s\S]+))? \((\d+)s\)$/);
  if (browser) return `正在使用浏览器${browser[1] ? ` · ${browser[1]}` : ''}（${browser[2]} 秒）`;
  const openingHost = step.match(/^Opening ((?:localhost|\d{1,3}(?:\.\d{1,3}){3}|(?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?(?:\/[^\s]*)?)$/i);
  if (openingHost) return `正在打开 ${openingHost[1]}`;
  const pressingKey = step.match(/^Pressing (Space|Enter|Return|Tab|Escape|Esc|Backspace|Delete|Insert|Home|End|Page ?Up|Page ?Down|Arrow(?:Up|Down|Left|Right)|Up|Down|Left|Right|F(?:[1-9]|1[0-2])|Caps ?Lock|Print ?Screen|(?:(?:Ctrl|Cmd|Command|Alt|Option|Shift|Meta|Super)\+)+\S+|[A-Z0-9])$/);
  if (pressingKey) return pressingKey[1] === 'Space' ? '正在按下空格键' : `正在按 ${pressingKey[1]}`;
  return null;
}
function translateActivity(value) {
  const text = value.trim();
  // 2.42 的应用名称和操作描述可包含分隔符，只处理固定前缀及末尾计时。
  if (/^正在使用(?:电脑|浏览器)(?: · |（)/.test(text)) return value;
  const activity = text.match(/^Using (computer|browser)(?: · ([\s\S]+?))?(?: \(([\d,]+(?:\.\d+)?)s\))?(…)?$/);
  if (activity) {
    const prefix = activity[1] === 'computer' ? '正在使用电脑' : '正在使用浏览器';
    const detail = (activity[2] || '').replace(/(^| · )Thinking$/, '$1正在思考');
    const elapsed = activity[3] ? '（' + activity[3] + ' 秒）' : '';
    return value.replace(text, () => prefix + (detail ? ' · ' + detail : '') + elapsed + (activity[4] || ''));
  }
  const working = text.match(/^Working · (\d+(?:\.\d+)?)s$/);
  if (working) return value.replace(text, () => '正在处理 · ' + working[1] + ' 秒');
  const thinking = text.match(/^Thinking \((\d+(?:\.\d+)?)s\)…$/);
  if (thinking) return value.replace(text, () => '正在思考（' + thinking[1] + ' 秒）…');
  if (/^(?:已读取 URL：|已搜索网页：|已搜索文件：|已调用子智能体：|已使用 MCP 工具：|派生自 |显示更早的 \d+ 个步骤$|显示最近 \d+ 个电脑操作步骤$|(?:正在启动|已启动).+，观看实时画面$|正在打开 (?:localhost|\d{1,3}\.|[a-z0-9-]+\.)|正在按 )/i.test(text) ||
    (/[\u4e00-\u9fff]/.test(text) && (text.includes(' \u2194 ') || / \u00d7\d+$/.test(text)))) return value;
  const earlier = text.match(/^Show (\d+) earlier steps?$/);
  if (earlier) return value.replace(text, () => `显示更早的 ${earlier[1]} 个步骤`);
  const latestComp = text.match(/^Showing latest (\d+) computer steps?$/);
  if (latestComp) return value.replace(text, () => `显示最近 ${latestComp[1]} 个电脑操作步骤`);
  const watchLive = text.match(/^(Starting|Started) ([^\r\n]+?), Watch live$/);
  if (watchLive) {
    const prefix = watchLive[1] === 'Starting' ? '正在启动' : '已启动';
    const target = watchLive[2] === 'Computer Use' ? '电脑操作' : ` ${watchLive[2]}`;
    return value.replace(text, () => `${prefix}${target}，观看实时画面`);
  }
  const single = translateSingleActivityStep(text);
  if (single && !phrases.has(text) && !lowerPhrases.has(text.toLowerCase())) {
    return value.replace(text, () => single);
  }
  // 2.40.0 电脑操作子智能体会将连续重复动作折叠为 "A ↔ B ×3" 或 "Clicking ×3"。
  if (text.includes(' \u2194 ') || / \u00d7\d+$/.test(text)) {
    const collapsed = text.match(/^([\s\S]+?)(?: \u00d7(\d+))?$/);
    if (collapsed) {
      const segments = collapsed[1].split(' \u2194 ');
      const translatedSegments = [];
      let changed = false;
      let allKnown = true;
      for (const seg of segments) {
        const hit = translateSingleActivityStep(seg);
        if (hit) {
          translatedSegments.push(hit);
          if (hit !== seg) changed = true;
        } else if (/[\u4e00-\u9fff]/.test(seg)) {
          translatedSegments.push(seg);
        } else {
          allKnown = false;
          break;
        }
      }
      if (allKnown && changed) {
        const suffix = collapsed[2] ? ` \u00d7${collapsed[2]}` : '';
        return value.replace(text, () => translatedSegments.join(' \u2194 ') + suffix);
      }
    }
  }
  return null;
}

// 动态变量与模板匹配（仅针对含捕获组、时间、计算等动态规则）
const dynamicPatterns = [

  // 只翻译示例前缀，保留多行占位符中的 Shell 命令。
  [/^(\s*)example:(\r?\n)source ~\/\.jetski_shell_setup(\s*)$/i, (_m, before, newline, after) => `${before}示例：${newline}source ~/.jetski_shell_setup${after}`],

  // 动态时间与耗时
  [/Worked for ((?:\d+\s*[dhms]\b\s*)+)/gi, (_m, dur) => '已工作 ' + formatShortDuration(dur)],
  [/Stopped after ((?:\d+\s*[dhms]\b\s*)+)/gi, (_m, dur) => '工作 ' + formatShortDuration(dur) + '后停止'],
  [/Thought for ((?:\d+\s*[dhms]\b\s*)+)/gi, (_m, dur) => '已思考 ' + formatShortDuration(dur)],
  [/^Thinking for (\d+(?:\.\d+)?)s$/i, (_m, n) => '正在思考（' + n + ' 秒）'],
  [/^Thinking for ((?:\d+\s*[dhms]\b\s*)+)$/i, (_m, dur) => '正在思考（' + formatShortDuration(dur) + '）'],
  [/Compacting \u00b7 ((?:\d+\s*[dhms]\b\s*)+)/gi, (_m, dur) => '正在压缩上下文 · ' + formatShortDuration(dur)],
  [/Fold lines (\d+)-(\d+)/g, '折叠第 $1-$2 行'],
  [/(\d+)\s*minutes?\s*ago\b/gi, '$1 分钟前'],
  [/(\d+)\s*hours?\s*ago\b/gi, '$1 小时前'],
  [/(\d+)\s*days?\s*ago\b/gi, '$1 天前'],
  [/(\d+)\s*weeks?\s*ago\b/gi, '$1 周前'],
  [/(\d+)\s*months?\s*ago\b/gi, '$1 个月前'],
  [/(\d+)\s*years?\s*ago\b/gi, '$1 年前'],
  [/^(\d+)\s*s\s+ago$/i, '$1 秒前'],
  [/^(\d+)\s*m\s+ago$/i, '$1 分钟前'],
  [/^(\d+)\s*h\s+ago$/i, '$1 小时前'],
  [/^(\d+)\s*d\s+ago$/i, '$1 天前'],
  [/^(\d+)\s*w\s+ago$/i, '$1 周前'],
  [/^(\d+)\s*mo\s+ago$/i, '$1 个月前'],
  [/^(\d+)\s*y(?:r)?\s+ago$/i, '$1 年前'],
  [/^about (\d+\s*(?:years?|months?|weeks?|days?|hours?|minutes?|seconds?))$/gi, (_m, dur) => '大约 ' + formatRelativeTime(dur)],
  [/^over (\d+\s*(?:years?|months?|weeks?|days?|hours?|minutes?|seconds?))$/gi, (_m, dur) => '超过 ' + formatRelativeTime(dur)],
  [/^almost (\d+\s*(?:years?|months?|weeks?|days?|hours?|minutes?|seconds?))$/gi, (_m, dur) => '将近 ' + formatRelativeTime(dur)],
  [/^Don't show this for (\d+)\s*days?$/gi, '$1 天内不再显示'],
  [/Refreshes in (.+)/gi, (_m, time) => `${formatRelativeTime(time)}后刷新`],
  [/You have used (some|all) of your (weekly|5-hour) limit, it will (?:fully )?refresh in (.+?)\.?$/gi, (_m, qty, type, time) => {
    const isAll = qty.toLowerCase() === 'all';
    const typeZh = type.toLowerCase() === 'weekly' ? '周' : ' 5 小时';
    const action = isAll ? '已用尽' : '已使用部分';
    return `您${action}${typeZh}额度，将在 ${formatRelativeTime(time)}后完全刷新。`;
  }],
  [/^(\d+\s*(?:years?|months?|weeks?|days?|hours?|minutes?|seconds?)(?:,\s*\d+\s*(?:years?|months?|weeks?|days?|hours?|minutes?|seconds?))*)$/gi, (_m, dur) => formatRelativeTime(dur)],

  // 动态用量与数量词
  [/(\d+(?:\.\d+)?)% of the customization budget is available\./g, '自定义预算还剩 $1%。'],
  [/(\d+)\s*agents running/g, '$1 个智能体正在运行'],
  [/^(\d+) tasks? running$/, '$1 个任务正在运行'],
  [/See all \((\d+)\)/g, '查看全部 ($1)'],
  [/^Send all \((\d+)\)$/g, '全部发送 ($1)'],
  [/Modified in (\d+)\s*(?:projects?|项目)/gi, '已在 $1 个项目中自定义'],
  [/^(\d+)\s*projects?$/i, '$1 个项目'],
  [/^No hosts in (~\/\.ssh\/config) yet$/, '$1 中还没有主机'],
  [/^Enter (\[user@\]host\[:port\]), or pick a host from your SSH config\.$/, '输入 $1，或从 SSH 配置中选择主机。'],
  [/^(~\/\.ssh\/config) \(default\)$/, '$1（默认）'],
  [/^(\d+) cookies?$/, '$1 个 Cookie'],
  [/^(\d+) hidden hosts?$/, '$1 台隐藏的主机'],
  [/^(\d+)\s*people$/i, '$1 人'],
  [/^and (\d+)\s*others?$/i, '及其他 $1 人'],
  [/^(\d+)\s*others$/i, '其他 $1 人'],
  [/Show (\d+)\s*breakdowns?/gi, '显示 $1 个明细'],
  [/Load older messages, showing (\d+) of (\d+)/g, '加载更早的消息，显示 $1 / $2'],
  [/No more older messages, showing (\d+) of (\d+)/g, '没有更早的消息了，显示 $1 / $2'],
  [/showing (\d+) of (\d+)/gi, '显示 $1 / $2'],
  [/^Folder has more than (\d+)\s*files?$/gi, '文件夹包含超过 $1 个文件'],
  [/^(\d+)\s*files?\s+changed$/gi, '$1 个文件已更改'],
  [/(\d+) files?, (\d+) folders?/gi, '$1 个文件, $2 个文件夹'],
  [/(\d+) files?, (\d+) searches?/gi, '$1 个文件, $2 次搜索'],
  [/^(\d+)\s*folders?$/gi, '$1 个文件夹'],
  [/^(\d+)\s*files?$/gi, '$1 个文件'],
  [/^(\d+)\s*searches?$/gi, '$1 次搜索'],
  [/^(\d+)\s*search\b$/gi, '$1 次搜索'],
  [/^(\d+)\s*tokens?$/gi, '$1 个 Token'],
  [/^(\d+)d$/g, '$1天'],
  [/^(\d+)h$/g, '$1小时'],
  [/^(\d+)m$/g, '$1分钟'],
  [/^(\d+)s$/g, '$1秒'],
  [/^(\d+)w$/g, '$1周'],
  [/^(\d+)y$/g, '$1年'],
  [/^(\d+) waiting on you$/, '$1 项待你处理'],
  [/^Resets in (<1m|(?:\d+\s*[dhms]\b\s*)+)$/gi, (_m, dur) => `${dur === '<1m' ? '不到 1 分钟' : formatShortDuration(dur)}后重置`],
  [/^Out of quota \u00b7 resets in (<1m|(?:\d+\s*[dhms]\b\s*)+)$/gi, (_m, dur) => `配额已用完 · ${dur === '<1m' ? '不到 1 分钟' : formatShortDuration(dur)}后重置`],
  [/^(\d+(?:\.\d+)?)%\s*left$/i, '剩余 $1%'],
  [/^(\d+) invites?$/, '$1 个邀请'],
  [/^(\d+) project invitations?$/, '$1 个项目邀请'],
  [/^(\d+) banked resets?$/, '$1 次储备重置'],
  [/^(\d+) items?$/, '$1 项'],
  [/^Show all \((\d+)\)$/i, '显示全部 ($1)'],
  // 额度面板的积分余额与「本组模型」提示都带变量：数字/逗号金额原样保留，
  // 模型名是产品名，只把列表分隔符换成中文顿号。
  [/^Available AI credits:\s*([\d,]+(?:\.\d+)?)$/i, '可用 AI 点数：$1'],
  [/^Models within this group: ([\s\S]+)$/i, (_m, list) => `本组包含的模型：${list.replace(/\s*,\s*/g, '、')}`],

  // 动态下拉与控件参数
  [/Toggle Agent(\s*\([^)]+\))?/g, '切换智能体$1'],
  [/^Toggle (.+)$/g, '切换 $1'],
  [/^(\d+)\s*mo$/gi, '$1 个月前'],
  [/^See (\d+) more$/g, '查看其余 $1 个'],
  [/^Install (.+)$/g, '安装 $1'],
  [/^More actions for (.+)$/g, '$1 的更多操作'],
  [/Select (Next|Previous) (Conversation|对话)/g, (_m, dir) => `选择${dir === 'Next' ? '下一个' : '上一个'}对话`],
  [/^Select model, current: (.+)$/g, (_m, name) => '选择模型，当前：' + localizeModelSummary(name)],
  [/^Select project, current: (.+)$/g, (_m, name) => '选择项目，当前：' + (matchExactPhrase(name) ?? name)],
  [/^Branch, current: (.+)$/g, (_m, branch) => '分支，当前：' + branch],
  [/^Agent permissions preset selector, current: (.+)$/g, (_m, name) => '智能体权限预设选择器，当前：' + (englishLabels && englishLabelsPreset.has(name.trim().toLowerCase()) ? name : (matchExactPhrase(name) ?? name))],
  [/^Inherits your (?:Global Permissions|全局权限) when working in these conversations\.$/g, '在这些对话中工作时继承您的全局权限。'],
  [/^(Rules|Skills): (\d+) tokens$/g, (_m, type, count) => `${type === 'Rules' ? '规则' : '技能'}：${count} 个 Token`],
  [/Autocomplete Speed:\s*(.+)/g, '补全速度: $1'],
  [/Send feedback as (.+)/g, '以 $1 发送反馈'],
  [/\b(Gemini|GPT-OSS|Claude|Sonnet|Opus|Haiku) ([^(]+?) \((Max|Extra High|Extra|High|Medium|Low)\)/g, (_match, family, model, effort) => {
    if (englishLabels) return _match;
    return `${family} ${model.trim()} (${localizeEffortToken(effort)})`;
  }],
  [/^(Gemini [\w. -]+?)\s+(Max|Extra High|Extra|High|Medium|Low)$/g, (_match, model, effort) => {
    if (englishLabels) return _match;
    return model.trim() + ' ' + localizeEffortToken(effort);
  }],
  [/^((?:Gemini|GPT-OSS|Claude|Sonnet|Opus|Haiku|Orchestrator)[\w. ()-]*?)\s*\u00b7\s*(Max|Extra High|Extra|High|Medium|Low)$/g, (_match, model, effort) => {
    return `${localizeModelSummary(model.trim())} · ${localizeEffortToken(effort)}`;
  }],
  [/^(Low|Medium|High|Extra High|Extra|Max)\u2013(Low|Medium|High|Extra High|Extra|Max)$/g, (_match, fromEffort, toEffort) => {
    if (englishLabels) return _match;
    return `${localizeEffortToken(fromEffort)}\u2013${localizeEffortToken(toEffort)}`;
  }],
  [/^(Learn more|了解更多) about\s*(.+)$/g, '了解更多关于 $2'],
];

const patternsPost = [
  // 动态选项与操作
  [/^([^\x00-\xff]+)\s+options$/gi, '$1 选项'],
  [/^(?:(\b(?:Overview|Review|Terminal|Console|Output|Problems|Debug)\b)|([^\x00-\xff]+))\s+tab$/gi, '$1$2 标签页'],
  [/(?:刷新|Refresh)\s*MCP\s*servers?/gi, '刷新 MCP 服务器'],
  [/\btokens\)/gi, 'Token)'],
  // 量词与时间单位补齐（仅在已含中文的半翻译文本中补齐单位，避免破坏未知英文长句）
  [/(\d+)\s*搜索/g, '$1 次搜索'],
  [/(?<=[\u4e00-\u9fff][^\n]*?)(\d+)\s*days?\b/gi, '$1 天'],
  [/(?<=[\u4e00-\u9fff][^\n]*?)(\d+)\s*hours?\b/gi, '$1 小时'],
  [/(?<=[\u4e00-\u9fff][^\n]*?)(\d+)\s*minutes?\b/gi, '$1 分钟'],
  [/(?<=[\u4e00-\u9fff][^\n]*?)(\d+)\s*seconds?\b/gi, '$1 秒'],
  [/(?<=[\u4e00-\u9fff][^\n]*?)(\d+)\s*weeks?\b/gi, '$1 周'],
  [/(?<=[\u4e00-\u9fff][^\n]*?)(\d+)\s*months?\b/gi, '$1 个月'],
  [/(?<=[\u4e00-\u9fff][^\n]*?)(\d+)\s*years?\b/gi, '$1 年'],

  // 模型可用性与公告提示（模型名原样保留，只格式化完整的日期字段）
  [/^([\w .-]+?) is now available on paid Pro and Ultra plans\. Third-party model access will no longer be available on your current plan starting on (.+?)\.$/gi, (_m, model, date) => `${model} 已面向付费 Pro 与 Ultra 方案开放。自 ${localizeEnglishDates(date)} 起，您当前使用的方案将不再提供第三方模型访问。`],
  [/\s*\bLeaving on ((?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?)\./gi, (_m, date) => `将于 ${localizeEnglishDates(date)}下线。`],
  [/^([\w .-]+?) is currently available to Ultra and paid Pro plan subscribers\.$/gi, (_m, model) => `${model} 目前仅向 Ultra 及付费 Pro 方案订阅用户开放。`],
  [/^([\w .-]+?) is currently available to Ultra plan subscribers\.$/gi, (_m, model) => `${model} 目前向 Ultra 方案订阅用户开放。`],
  [/^GPT-OSS will be removed from Antigravity on (.+?)\.$/gi, (_m, date) => `GPT-OSS 将于 ${localizeEnglishDates(date)} 从 Antigravity 中移除。`],
];

function replacePhrase(value, source, target) {
  const pattern = getPhraseRegex(source);
  return value.replace(pattern, () => target);
}

function applyCustomTranslation(value) {
  if (!customTranslations.size || !value) return null;
  const whole = value.trim();
  if (!whole) return null;
  const custom = customTranslations.get(whole.toLowerCase());
  if (custom === undefined) return null;
  return custom ? value.replace(whole, () => custom) : value;
}

function formatLinkTarget(target) {
  if (target === 'link') return '链接';
  if (target === 'Google Drive link') return 'Google 云端硬盘链接';
  return target.endsWith(' link') ? `${target.slice(0, -5)} 链接` : target;
}

function formatReactionActors(who) {
  const text = who.trim();
  if (text === '1 person') return '1 人';
  const people = text.match(/^(\d+) people$/);
  if (people) return `${people[1]} 人`;
  const withOther = text.match(/^([\s\S]+?),? and (\d+) others?$/);
  if (withOther) return `${withOther[1]} 及其他 ${withOther[2]} 人`;
  return text;
}

const effortTokenMap = new Map([
  ['max', '最大'],
  ['extra high', '极高'],
  ['extra', '极高'],
  ['high', '高'],
  ['medium', '中'],
  ['low', '低'],
]);

function localizeEffortToken(token) {
  if (!token || englishLabels) return token;
  const custom = applyCustomTranslation(token);
  if (custom !== null) return custom;
  return effortTokenMap.get(token.trim().toLowerCase()) ?? token;
}

function localizeModelSummary(raw) {
  if (!raw) return raw;
  return raw
    .replace(/\s*\u00b7\s*(Max|Extra High|Extra|High|Medium|Low)(?=\s*$|[.)])/g, (m, effort) => englishLabels ? m : ` · ${localizeEffortToken(effort)}`)
    .replace(/\((Max|Extra High|Extra|High|Medium|Low)\)/g, (m, effort) => englishLabels ? m : `(${localizeEffortToken(effort)})`)
    .replace(/\b(Orchestrator|Max|Extra High|High|Medium|Low)\b/g, (label) => {
      if (englishLabels && englishLabelsPreset.has(label.toLowerCase())) return label;
      return effortTokenMap.get(label.toLowerCase()) ?? phrases.get(label) ?? label;
    });
}

function localizeModeName(raw) {
  if (!raw) return raw;
  const custom = applyCustomTranslation(raw);
  if (custom !== null) return custom;
  const trimmed = raw.trim();
  if (englishLabels && englishLabelsPreset.has(trimmed.toLowerCase())) return raw;
  return matchExactPhrase(trimmed) ?? raw;
}

function formatBrowserVenueInline(raw) {
  const trimmed = raw.trim();
  if (trimmed === 'Workspace') return '工作区';
  if (trimmed === 'Local Chrome') return '本地 Chrome ';
  if (trimmed === 'Workspace Browser') return '工作区浏览器';
  const padL = /^[A-Za-z0-9]/.test(trimmed) ? ' ' : '';
  const padR = /[A-Za-z0-9]$/.test(trimmed) ? ' ' : '';
  return `${padL}${trimmed}${padR}`;
}

function formatGeminiCoverage(raw) {
  const text = raw.trim();
  if (text === 'Gemini limits' || text === 'Gemini limit') return 'Gemini 额度';
  const shortMatch = text.match(/^Gemini ((?:(?:\d+\s*[smhd]|Daily|Weekly)(?:\s*\+\s*)?)+)$/i);
  if (shortMatch) {
    const parts = shortMatch[1].split(/\s*\+\s*/).map((part) => {
      if (/^daily$/i.test(part)) return '每日';
      if (/^weekly$/i.test(part)) return '每周';
      return formatShortDuration(part);
    });
    return `Gemini ${parts.join(' + ')}额度`;
  }
  const longMatch = text.match(/^Gemini (.+?) limits?$/i);
  if (longMatch) {
    const tokens = longMatch[1].split(/,\s*|\s+and\s+/i);
    const mapped = [];
    let ok = tokens.length > 0;
    for (const token of tokens) {
      const t = token.trim();
      let m;
      if (/^daily$/i.test(t)) mapped.push('每日');
      else if (/^weekly$/i.test(t)) mapped.push('每周');
      else if ((m = t.match(/^(\d+)-(second|minute|hour|day)$/i))) {
        const unit = { second: '秒', minute: '分钟', hour: '小时', day: '天' }[m[2].toLowerCase()];
        mapped.push(`${m[1]} ${unit}`);
      } else {
        ok = false;
        break;
      }
    }
    if (ok) {
      const joined = mapped.length <= 1
        ? mapped.join('')
        : `${mapped.slice(0, -1).join('、')}与${mapped[mapped.length - 1]}`;
      return `Gemini ${joined}额度`;
    }
  }
  return raw;
}

function formatBankedResetLabel(raw) {
  const trimmed = raw.trim();
  if (trimmed === 'Gemini quota reset') return matchExactPhrase(trimmed) ?? 'Gemini 配额重置';
  return matchExactPhrase(trimmed) ?? raw;
}

function formatDaysLeftNarrow(raw) {
  const trimmed = raw.trim();
  const narrow = trimmed.match(/^(\d+)\s*(?:d|days?|天)$/i);
  if (narrow) return `${narrow[1]} 天`;
  return formatShortDuration(trimmed);
}

function formatAgentRunLocation(raw) {
  const trimmed = raw.trim();
  if (trimmed === 'This Computer') return '此计算机';
  if (trimmed === 'Remote') return '远程';
  if (trimmed === 'Cloud') return '云端';
  const busy = trimmed.match(/^([\s\S]+?) \((Connecting\u2026|Cloning\u2026|Starting\u2026|Preparing\u2026|Provisioning\u2026|Stopping\u2026|Reconnecting\u2026|Disconnecting\u2026)\)$/);
  if (busy) {
    const base = busy[1] === 'This Computer' ? '此计算机' : busy[1] === 'Remote' ? '远程' : busy[1] === 'Cloud' ? '云端' : busy[1];
    const status = matchExactPhrase(busy[2]) ?? busy[2];
    return `${base}（${status}）`;
  }
  return raw;
}

// 2.41 上传弹窗在渲染前已完成复数和数字格式化。只翻译模板，保留目录名和格式化后的限制值。
function translateUploadLimit(text) {
  const count = text.match(/^You can attach up to (\d[\d,]*) files? per message\.$/);
  if (count) return `每条消息最多可附加 ${count[1]} 个文件。`;
  const size = text.match(/^This file exceeds the (\d[\d,.]*\s*MB) upload limit\.$/);
  if (size) return `此文件超过了 ${size[1]} 的上传限制。`;
  const total = text.match(/^Combined attachments can't exceed (\d[\d,.]*\s*MB) per message\.$/);
  if (total) return `每条消息的附件总大小不能超过 ${total[1]}。`;
  const folderSize = text.match(/^The folder "([\s\S]+)" exceeds the (\d[\d,.]*\s*MB) upload limit\.$/);
  if (folderSize) return `文件夹“${folderSize[1]}”超过了 ${folderSize[2]} 的上传限制。`;
  const folderCount = text.match(/^The folder "([\s\S]+)" exceeds the (\d[\d,]*) file upload limit\.$/);
  if (folderCount) return `文件夹“${folderCount[1]}”超过了 ${folderCount[2]} 个文件的上传限制。`;
  const depth = text.match(/^The folder "([\s\S]+)" is nested deeper than (\d[\d,]*) levels?\.$/);
  if (depth) return `文件夹“${depth[1]}”的嵌套深度超过了 ${depth[2]} 层。`;
  const limits = text.match(/^Direct upload limits: up to (\d[\d,]*) files? and (\d[\d,.]*\s*MB) per message, or (\d[\d,]*) files per folder\.$/);
  if (limits) return `直接上传限制：每条消息最多 ${limits[1]} 个文件，总大小不超过 ${limits[2]}，每个文件夹最多 ${limits[3]} 个文件。`;
  return null;
}

// 核心翻译流水线：精准完全匹配优先 -> 动态进度栏 -> 长句及复合短语子串 -> 动态变量规则
// 自动化通知中的引号内是任务名，可能包含时间、其他词条或替换字符。
const automationActions = new Map([
  ['Started', '已启动'], ['Restarted', '已重启'], ['Deleted', '已删除'],
  ['Failed to start', '未能启动'], ['Failed to update', '未能更新'],
  ['Failed to save', '未能保存'], ['Failed to delete', '未能删除'],
]);

function translateAutomationNotice(text) {
  if (/^(?:已启动|已重启|已删除|未能(?:启动|更新|保存|删除))“.+”。?$/.test(text) ||
      /^(?:此项目是为自动化任务“.+”创建的。|检查 .+ 的权限|.+ 需要您先提供一些详细信息才能运行。|由 .+ 创建的智能体会在具有独立权限的专用)/.test(text)) return text;
  const action = text.match(/^(Started|Restarted|Deleted|Failed to (?:start|update|save|delete)) "(.+)"(\.?)$/);
  if (action) return automationActions.get(action[1]) + '“' + action[2] + '”' + (action[3] ? '。' : '');
  const project = text.match(/^This project was created for the (.+) automation\.$/);
  if (project) return '此项目是为自动化任务“' + project[1] + '”创建的。';
  const review = text.match(/^Review permissions for (.+)$/);
  if (review) return '检查 ' + review[1] + ' 的权限';
  const details = text.match(/^(.+) needs a few details from you before it can run\.$/);
  if (details) return details[1] + ' 需要您先提供一些详细信息才能运行。';
  const access = text.match(/^Agents created by (.+) run in a dedicated (workspace|project) with its own permissions, which you can change anytime in the \2 settings page\.( On top of those defaults, \1 requests the access below\.)?$/);
  if (access) {
    const scope = access[2] === 'workspace' ? '工作区' : '项目';
    return '由 ' + access[1] + ' 创建的智能体会在具有独立权限的专用' + scope + '中运行，您随时可以在' + scope + '设置页面中更改权限。' +
      (access[3] ? '除这些默认权限外，' + access[1] + ' 还请求以下访问权限。' : '');
  }
  return null;
}

// 在子串替换之前处理完整报错，避免对服务器名称中的词条、计数等再做翻译。
function translateServiceError(text) {
  if (/^(?:已添加“.+”，但未能启动|已配置使用此 URL 的 MCP 服务器：.+。|您的网络(?:代理)?阻止了语音输入。)/.test(text)) return text;
  const added = text.match(/^Added (.+), but it failed to start$/);
  if (added) return '已添加“' + added[1] + '”，但未能启动';
  const duplicate = text.match(/^An MCP server with this URL is already configured: (.+)\.$/);
  if (duplicate) return '已配置使用此 URL 的 MCP 服务器：' + duplicate[1] + '。';
  const proxy = text.match(/^Your network's proxy blocked voice dictation\. Ask your admin to allow connections to (\S+)\.$/);
  if (proxy) return '您的网络代理阻止了语音输入。请让管理员允许连接到 ' + proxy[1] + '。';
  const http = text.match(/^Your network blocked voice dictation\. Ask your admin to allow HTTP\/2 to (\S+)( and exempt it from TLS inspection)?\.$/);
  if (http) return '您的网络阻止了语音输入。请让管理员允许通过 HTTP/2 连接到 ' + http[1] +
    (http[2] ? '，并将该主机排除在 TLS 检查之外。' : '。');
  const tls = text.match(/^Your network blocked voice dictation\. Ask your admin to exempt (\S+) from TLS inspection\.$/);
  if (tls) return '您的网络阻止了语音输入。请让管理员将 ' + tls[1] + ' 排除在 TLS 检查之外。';
  return null;
}

function translate(value) {
  if (!value || !/[A-Za-z]/.test(value)) return value;
  const customHit = applyCustomTranslation(value);
  if (customHit !== null) return customHit;
  if (englishLabels && englishLabelsPreset.has(value.trim().toLowerCase())) return value;
  // 先匹配完整控件，避免将固定文案中的 this SSH host、there 等当成变量。
  const trimmed = value.trim();
  if (phrases.has(trimmed)) return value.replace(trimmed, () => phrases.get(trimmed));
  // 项目名称属于数据；完整删除模板须先于通用词条处理。
  // 观察器重处理译文时，也不能改写名称中的英文。
  if (/^永久删除项目“[\s\S]*”及其中的 \d+ 个活跃对话。$/.test(value.trim())) return value;
  const deletion = value.trim().match(/^Permanently delete ([\s\S]+) including (\d+) active conversations?\.$/);
  if (deletion) return value.replace(value.trim(), () => `永久删除项目“${deletion[1]}”及其中的 ${deletion[2]} 个活跃对话。`);
  const permission = translatePermission(value);
  if (permission !== null) return permission;
  const activity = translateActivity(value);
  if (activity !== null) return activity;
  // 文件夹路径、项目名、会话 ID 和产品名称是变量，先处理已确认的完整控件模板。
  if (/^(?:您的方案现为 |您的方案：|您使用.*的配额|您方案的基础配额|文件夹“[\s\S]+”(?:超过了 |的嵌套深度超过了 ))/.test(trimmed)) return value;
  const currentPlan = trimmed.match(/^You are now on (.+)$/);
  if (currentPlan) return value.replace(trimmed, () => '您的方案现为 ' + currentPlan[1]);
  const plan = trimmed.match(/^Your [Pp]lan:\s*(.+)$/);
  if (plan) return value.replace(trimmed, () => '您的方案：' + plan[1]);
  const quota = trimmed.match(/^Your quota for (.+?) (?:has been reached|(?:will reset on|resets (?:at|on)) (.+?))\.( Switch to another available model to continue\.)?$/);
  if (quota) {
    const model = quota[1] === 'this model' ? '此模型' : ' ' + quota[1] + ' ';
    const reset = quota[2] ? '将于 ' + quota[2] + ' 重置。' : '已用完。';
    return value.replace(trimmed, () => '您使用' + model + '的配额' + reset + (quota[3] ? '请切换到其他可用模型以继续。' : ''));
  }
  const baseline = trimmed.match(/^Your plan's baseline quota will refresh on (.+)\.$/);
  if (baseline) return value.replace(trimmed, () => '您方案的基础配额将于 ' + baseline[1] + ' 刷新。');
  if (/^(?:您已达到 5 小时用量限额。限额将于 |您(?:至少需要 [\d,.]+ 个|需要更多) AI 点数才能发送消息。)/.test(trimmed)) return value;
  const hourly = trimmed.match(/^Your 5-hour usage limit has been reached\. It will refresh on (.+)\.$/);
  if (hourly) return value.replace(trimmed, () => '您已达到 5 小时用量限额。限额将于 ' + hourly[1] + ' 刷新。');
  const credits = trimmed.match(/^You need (?:at least ([\d,]+(?:\.\d+)?)|more) AI Credits to send messages\. To continue using (.+) now, purchase more AI Credits\.$/);
  if (credits) {
    const amount = credits[1] ? '至少需要 ' + credits[1] + ' 个' : '需要更多';
    const model = credits[2] === 'this model' ? '此模型' : ' ' + credits[2];
    return value.replace(trimmed, () => '您' + amount + ' AI 点数才能发送消息。如要立即继续使用' + model + '，请购买更多 AI 点数。');
  }
  const serviceError = translateServiceError(trimmed);
  if (serviceError !== null) return value.replace(trimmed, () => serviceError);
  const notice = translateAutomationNotice(trimmed);
  if (notice !== null) return value.replace(trimmed, () => notice);
  const turn = trimmed.match(/^Turn (\d+)(?: of (\d+))?$/);
  if (turn) return value.replace(trimmed, () => '第 ' + turn[1] + ' 轮' + (turn[2] ? '（共 ' + turn[2] + ' 轮）' : ''));
  const seek = trimmed.match(/^(Back|Forward) (\d+(?:\.\d+)?)s( \([←→]\))?$/);
  if (seek) return value.replace(trimmed, () => (seek[1] === 'Back' ? '后退 ' : '前进 ') + seek[2] + ' 秒' + (seek[3] || ''));
  if (/^(?:在“[\s\S]+”期间|从“[\s\S]+”)发起(?:。在(?:子智能体|主)对话中查看)?$/.test(trimmed)) return value;
  const prompt = trimmed.match(/^Started (during|from) “([\s\S]+)”(?:\. Show in (subagent|main) conversation)?$/);
  if (prompt) {
    const source = prompt[1] === 'during' ? '在“' + prompt[2] + '”期间' : '从“' + prompt[2] + '”';
    const target = prompt[3] === 'main' ? '主' : '子智能体';
    return value.replace(trimmed, () => source + '发起' + (prompt[3] ? '。在' + target + '对话中查看' : ''));
  }
  const elapsed = trimmed.match(/^Connected (\d+) (min|hr)s? ago$/);
  if (elapsed) return value.replace(trimmed, () => elapsed[1] + (elapsed[2] === 'min' ? ' 分钟前连接' : ' 小时前连接'));
  const devices = trimmed.match(/^Remote active \((\d+)\)$/);
  if (devices) return value.replace(trimmed, () => '远程设备已连接（' + devices[1] + '）');
  const expires = trimmed.match(/^Expires in (\d+:[0-5]\d)$/);
  if (expires) return value.replace(trimmed, () => expires[1] + ' 后过期');
  if (/^(?:正在恢复环境以加载|恢复环境以加载|未能加载图片：|签名者：)/.test(trimmed)) return value;
  const resume = trimmed.match(/^(Resume|Resuming) environment to load (.+)$/);
  if (resume) return value.replace(trimmed, () => (resume[1] === 'Resume' ? '恢复' : '正在恢复') + '环境以加载 ' + resume[2]);
  const imageError = trimmed.match(/^Unable to load image: ([\s\S]+)$/);
  if (imageError) return value.replace(trimmed, () => '未能加载图片：' + imageError[1]);
  const signature = trimmed.match(/^Signed by (.+)$/);
  if (signature) return value.replace(trimmed, () => '签名者：' + signature[1]);
  const step = trimmed.match(/^Step (\d+) of (\d+)$/);
  if (step) return value.replace(trimmed, () => '第 ' + step[1] + ' 步，共 ' + step[2] + ' 步');
  const remoteCount = trimmed.match(/^([\d,]+) remote devices? connected to this computer\.$/);
  if (remoteCount) return value.replace(trimmed, () => remoteCount[1] + ' 台远程设备已连接到此计算机。');
  if (trimmed.endsWith(' 已连接到此计算机。')) return value;
  const device = trimmed.match(/^(.+) connected to this computer\.$/);
  if (device) return value.replace(trimmed, () => device[1] + ' 已连接到此计算机。');
  const uploadLimit = translateUploadLimit(trimmed);
  if (uploadLimit !== null) return value.replace(trimmed, () => uploadLimit);
  if (/^(?:无法定位文件夹：[\s\S]*|请在 .+ 面板中登录。|登录后即可使用 .+！|项目：[\s\S]*|打开对话 [0-9a-f-]+|更新于 \d{1,2}:\d{2}(?:\s*[AP]M)?)$/i.test(trimmed)) return value;
  const folderFailure = trimmed.match(/^Failed to resolve folder: ([\s\S]+)$/);
  if (folderFailure) return value.replace(trimmed, () => '无法定位文件夹：' + folderFailure[1]);
  const panelSignIn = trimmed.match(/^Sign in from the ([^\r\n]{1,100}) panel\.$/);
  if (panelSignIn) return value.replace(trimmed, () => `请在 ${panelSignIn[1]} 面板中登录。`);
  const productSignIn = trimmed.match(/^Sign in to use ([^\r\n]{1,100})!$/);
  if (productSignIn) return value.replace(trimmed, () => `登录后即可使用 ${productSignIn[1]}！`);
  const projectLabel = trimmed.match(/^Project: ([^\r\n]+)$/);
  if (projectLabel) return value.replace(trimmed, () => `项目：${projectLabel[1]}`);
  const openConversation = trimmed.match(/^Open conversation ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
  if (openConversation) return value.replace(trimmed, () => `打开对话 ${openConversation[1]}`);
  // 会话日期由应用按当前区域格式化，只翻译 Updated，保留日期和时间原样。
  const updatedClock = trimmed.match(/^(Updated|更新于) ((?:(?:\d{1,2}月\d{1,2}日|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}), )?\d{1,2}:\d{2}(?:\s*[AP]M)?)$/);
  if (updatedClock) return value.replace(trimmed, () => `更新于 ${updatedClock[2]}`);

  // SSH 远程连接与浏览器站点 Cookie 提示含主机名、配置路径或域名，须完整匹配并保幂等。
  if (/^(?:已连接到 |正在连接到 |无法连接到 |SSH 配置：|SSH 配置 \(|已从最近使用中移除 |无法从最近使用中移除 |已删除 .+ 的 Cookie$|删除 .+ 的 Cookie$|无法删除 .+ 的 Cookie，请重试。$|没有匹配“[\s\S]+”的站点。$|.+ 中还没有主机，你可在上方输入。$)/.test(trimmed)) return value;
  const sshConnected = trimmed.match(/^Connected to ([^\r\n]+)$/);
  if (sshConnected) return value.replace(trimmed, () => `已连接到 ${sshConnected[1]}`);
  const sshConnecting = trimmed.match(/^Connecting to ([^\r\n]+)…$/);
  if (sshConnecting) return value.replace(trimmed, () => `正在连接到 ${sshConnecting[1]}…`);
  const sshConnectFailed = trimmed.match(/^Couldn't connect to ([^\r\n]+)$/);
  if (sshConnectFailed) return value.replace(trimmed, () => `无法连接到 ${sshConnectFailed[1]}`);
  const sshConfigTitle = trimmed.match(/^SSH Config \(([^\r\n]+)\)$/);
  if (sshConfigTitle) return value.replace(trimmed, () => `SSH 配置 (${sshConfigTitle[1]})`);
  const sshConfigLine = trimmed.match(/^SSH config: ([^\r\n]+)$/);
  if (sshConfigLine) {
    const configName = sshConfigLine[1] === '~/.ssh/config (default)' ? '~/.ssh/config（默认）' : sshConfigLine[1];
    return value.replace(trimmed, () => `SSH 配置：${configName}`);
  }
  const sshRemovedRecent = trimmed.match(/^Removed ([^\r\n]+) from Recent$/);
  if (sshRemovedRecent) return value.replace(trimmed, () => `已从最近使用中移除 ${sshRemovedRecent[1]}`);
  const sshRemoveRecentFailed = trimmed.match(/^Couldn't remove ([^\r\n]+) from Recent$/);
  if (sshRemoveRecentFailed) return value.replace(trimmed, () => `无法从最近使用中移除 ${sshRemoveRecentFailed[1]}`);
  const deletedCookies = trimmed.match(/^Deleted cookies for ([^\r\n]+)$/);
  if (deletedCookies) return value.replace(trimmed, () => `已删除 ${deletedCookies[1]} 的 Cookie`);
  const deleteCookies = trimmed.match(/^Delete cookies for ([^\r\n]+)$/);
  if (deleteCookies) return value.replace(trimmed, () => `删除 ${deleteCookies[1]} 的 Cookie`);
  const sshNoHostsInConfig = trimmed.match(/^No hosts in ([^\r\n]+) yet\. Type one above\.$/);
  if (sshNoHostsInConfig) return value.replace(trimmed, () => `${sshNoHostsInConfig[1]} 中还没有主机，你可在上方输入。`);
  const deleteCookiesFailed = trimmed.match(/^Couldn't delete cookies for ([^\r\n]+)\. Try again\.$/);
  if (deleteCookiesFailed) return value.replace(trimmed, () => `无法删除 ${deleteCookiesFailed[1]} 的 Cookie，请重试。`);
  const noCookieSiteMatch = trimmed.match(/^No sites match “([^\r\n]+)”\.$/);
  if (noCookieSiteMatch) return value.replace(trimmed, () => `没有匹配“${noCookieSiteMatch[1]}”的站点。`);

  // 2.37.0 链接标题加载错误改为按来源动态拼装（含 Google Drive / GitHub / 通用 link），原样保留来源名并保幂等。
  if (/^(?:无法加载(?: .+?)?链接标题|您没有访问此(?: .+?)?链接的权限，因此无法添加其标题。|获取(?: .+?)?链接标题超时。|无法获取(?: .+?)?链接标题。|用 [^\r\n]+ 回应|表情回应（[\s\S]+）：[\s\S]+)$/.test(trimmed)) return value;
  const linkTitleLoad = trimmed.match(/^Couldn't load ((?:[^\r\n]{1,60} )?link) title$/);
  if (linkTitleLoad) {
    const label = formatLinkTarget(linkTitleLoad[1]);
    const pad = /^[A-Za-z0-9]/.test(label) ? ' ' : '';
    return value.replace(trimmed, () => `无法加载${pad}${label}标题`);
  }
  const linkNoAccess = trimmed.match(/^You don't have access to this ((?:[^\r\n]{1,60} )?link), so its title couldn't be added\.$/);
  if (linkNoAccess) {
    const label = formatLinkTarget(linkNoAccess[1]);
    const pad = /^[A-Za-z0-9]/.test(label) ? ' ' : '';
    return value.replace(trimmed, () => `您没有访问此${pad}${label}的权限，因此无法添加其标题。`);
  }
  const linkTimeout = trimmed.match(/^Timed out fetching the ((?:[^\r\n]{1,60} )?link)'s title\.$/);
  if (linkTimeout) {
    const label = formatLinkTarget(linkTimeout[1]);
    const pad = /^[A-Za-z0-9]/.test(label) ? ' ' : '';
    return value.replace(trimmed, () => `获取${pad}${label}标题超时。`);
  }
  const linkFetchFailed = trimmed.match(/^Couldn't fetch the ((?:[^\r\n]{1,60} )?link)'s title\.$/);
  if (linkFetchFailed) {
    const label = formatLinkTarget(linkFetchFailed[1]);
    const pad = /^[A-Za-z0-9]/.test(label) ? ' ' : '';
    return value.replace(trimmed, () => `无法获取${pad}${label}标题。`);
  }
  const reactWith = trimmed.match(/^React with ([^\r\n]+)$/);
  if (reactWith) return value.replace(trimmed, () => `用 ${reactWith[1]} 回应`);
  const reactedWith = trimmed.match(/^([\s\S]+) reacted with ([^\r\n]+)$/);
  if (reactedWith) return value.replace(trimmed, () => `表情回应（${reactedWith[2]}）：${formatReactionActors(reactedWith[1])}`);

  // 项目摘要中的数量由应用生成；只匹配已确认的完整模板。
  const conversationCounts = trimmed.match(/^(\d+) (active|archived) conversations?(?: and (\d+) archived conversations?)?$/);
  if (conversationCounts && !(conversationCounts[2] === 'archived' && conversationCounts[3])) {
    let result = `${conversationCounts[1]} 个${conversationCounts[2] === 'active' ? '活跃' : '已归档'}对话`;
    if (conversationCounts[3]) result += `和 ${conversationCounts[3]} 个已归档对话`;
    return value.replace(trimmed, () => result);
  }

  // 排队消息的悬浮提示由运行时快捷键和说明组成，按键本身必须保留。
  const deliveryShortcut = trimmed.match(/^(Enter|Alt\+Enter|⏎|⌥⏎) (Queues after the turn|Sends immediately)$/);
  if (deliveryShortcut) {
    const description = deliveryShortcut[2] === 'Queues after the turn' ? '当前轮次结束后排队发送' : '立即发送';
    return value.replace(trimmed, () => `${deliveryShortcut[1]} ${description}`);
  }
  const emptyPromptShortcut = trimmed.match(/^(Alt\+Enter|⌥⏎) On empty prompt, sends next in queue$/);
  if (emptyPromptShortcut) {
    return value.replace(trimmed, () => `${emptyPromptShortcut[1]} 提示词为空时发送队列中的下一条消息`);
  }

  // 市场分类与插件名称是变量，仅转换明确的控件模板。
  const marketAction = trimmed.match(/^(See more in|Details for) (.+)$/);
  if (marketAction) {
    const name = matchExactPhrase(marketAction[2]) ?? marketAction[2];
    const label = marketAction[1] === 'See more in' ? `查看更多：${name}` : `查看详情：${name}`;
    return value.replace(trimmed, () => label);
  }
  if (/^(?:查看更多|查看详情)：/.test(trimmed)) return value;

  // 快捷键说明中的按键和动作可能包含用户配置；只翻译已知动作，原样保留按键。
  const shortcut = trimmed.match(/^(Shortcut|Remove shortcut) (.+?) for (.+)$/);
  if (shortcut) {
    const action = matchExactPhrase(shortcut[3]) ?? shortcut[3];
    return value.replace(trimmed, () => `${shortcut[1] === 'Shortcut' ? '快捷键' : '移除快捷键'} ${shortcut[2]}：${action}`);
  }
  const addShortcut = trimmed.match(/^Add shortcut for (.+)$/);
  if (addShortcut) return value.replace(trimmed, () => `添加快捷键：${matchExactPhrase(addShortcut[1]) ?? addShortcut[1]}`);
  if (/^(?:快捷键|移除快捷键|添加快捷键)[： ]/.test(trimmed)) return value;

  // 首页问候语的用户名是用户数据，先整体处理并在重复扫描时保持不变。
  const greeting = trimmed.match(/^Hi ([\s\S]+?), what can we get done today\?$/);
  if (greeting) return value.replace(trimmed, () => `你好，${greeting[1]}，今天想完成什么？`);
  const greetingBuild = trimmed.match(/^Hey ([\s\S]+?), what should we build today\?$/);
  if (greetingBuild) return value.replace(trimmed, () => `嗨，${greetingBuild[1]}，今天想构建什么？`);
  const greetingNext = trimmed.match(/^Good to see you, ([\s\S]+?)\. What's next\?$/);
  if (greetingNext) return value.replace(trimmed, () => `很高兴见到你，${greetingNext[1]}。接下来做什么？`);
  const greetingBack = trimmed.match(/^Welcome back, ([\s\S]+?)\. Where should we pick up\?$/);
  if (greetingBack) return value.replace(trimmed, () => `欢迎回来，${greetingBack[1]}。我们从哪里继续？`);
  if (/^(?:你好，[\s\S]+，今天想完成什么？|嗨，[\s\S]+，今天想构建什么？|很高兴见到你，[\s\S]+。接下来做什么？|欢迎回来，[\s\S]+。我们从哪里继续？)$/.test(trimmed)) return value;

  // 启动浮窗中的发行版名称也属于变量，不能交给数量/短语规则改写。
  let wsl;
  if ((wsl = trimmed.match(/^Setting up WSL: ([\s\S]+)$/))) return value.replace(trimmed, () => '正在设置 WSL：' + wsl[1]);
  if ((wsl = trimmed.match(/^Installing into ([\s\S]+)…$/))) return value.replace(trimmed, () => '正在安装到 ' + wsl[1] + '…');
  if (/^(正在设置 WSL：|正在安装到 )/.test(trimmed)) return value;

  // 2.40.0 步骤计划胶囊、模式模型切换、储备重置、项目邀请、浏览器场地及系统错误模板（全部保护变量并保幂等）
  if (/^(?:\d+\/\d+ 步(?: · \d+ 步失败)?(?: · \d+ 步已跳过)?(?:。(?:显示计划|隐藏计划))?|滚动到底部（\d+ 条未读）|选择模型：|返回模式列表，选择模型：|可用模型：|推理强度：|更改.+模型，当前：|无法内嵌或加载缓慢，请改为在.+中打开。|页面加载不受内嵌框架限制。[\s\S]+|有 \d+ 个新(?:团队)?智能体可用|已将 \d+ 个(?:团队)?智能体添加到边栏|已从边栏隐藏 \d+ 个(?:团队)?智能体|已拒绝加入 .+ 的邀请|(?:接受|拒绝)邀请失败。|排序和筛选对话（已启用 \d+ 项）|将此对话移到“[\s\S]+”？|已将排队消息移至第 \d+ 位（共 \d+ 条）|回退到以下消息之前：[\s\S]*|分离头指针位于 [0-9a-f]+|已在 .+ 中检出|第 \d+ \u2192 \d+ 行|.+ 标签页（\d+ (?:项|条评论|条未读)）|未允许 .+ 访问麦克风。|无法打开文件夹：[\s\S]*|无法访问“[\s\S]+”。macOS 隐私设置阻止了 Antigravity 访问此位置。[\s\S]+|添加服务器失败：[\s\S]*|加载 MCP 服务器失败：[\s\S]*|启动 .+ 登录失败：[\s\S]*|(?:更新|移除)(?:智能体|插件)失败：[\s\S]*|移除 .+ 失败：[\s\S]*|生成提交说明时出错：[\s\S]*|智能体已完成：[\s\S]*|[\s\S]+有 \d+ 项 Skill 未上传。|已兑换.+！.+已恢复至 100%。|.+ · .+到期（剩余 .+）)$/.test(trimmed)) return value;
  const stepPlan = trimmed.match(/^(\d+\/\d+) steps(?: \u00b7 (\d+) failed)?(?: \u00b7 (\d+) skipped)?(?:\. (Show|Hide) plan)?$/);
  if (stepPlan) {
    const failedPart = stepPlan[2] ? ` · ${stepPlan[2]} 步失败` : '';
    const skippedPart = stepPlan[3] ? ` · ${stepPlan[3]} 步已跳过` : '';
    const planAction = stepPlan[4] ? `。${stepPlan[4] === 'Show' ? '显示计划' : '隐藏计划'}` : '';
    return value.replace(trimmed, () => `${stepPlan[1]} 步${failedPart}${skippedPart}${planAction}`);
  }
  const scrollUnread = trimmed.match(/^Scroll to Bottom \((\d+) unread\)$/);
  if (scrollUnread) return value.replace(trimmed, () => `滚动到底部（${scrollUnread[1]} 条未读）`);
  const chooseModeModel = trimmed.match(/^Choose model for ([^\r\n]+)$/);
  if (chooseModeModel) return value.replace(trimmed, () => `选择模型：${localizeModeName(chooseModeModel[1])}`);
  const backToModes = trimmed.match(/^Back to modes, choose model for ([^\r\n]+)$/);
  if (backToModes) return value.replace(trimmed, () => `返回模式列表，选择模型：${localizeModeName(backToModes[1])}`);
  const modelsForMode = trimmed.match(/^Models for ([^\r\n]+)$/);
  if (modelsForMode) return value.replace(trimmed, () => `可用模型：${localizeModeName(modelsForMode[1])}`);
  const effortForModel = trimmed.match(/^Thinking effort for ([^\r\n]+)$/);
  if (effortForModel) return value.replace(trimmed, () => `推理强度：${effortForModel[1]}`);
  const changeModeModel = trimmed.match(/^Change ([^\r\n]+?) model, currently ([^\r\n]+?)(?:\. (Your quota for this model [\s\S]+))?$/);
  if (changeModeModel) {
    const modeZh = localizeModeName(changeModeModel[1]);
    const padL = /^[A-Za-z0-9]/.test(modeZh) ? ' ' : '';
    const padR = /[A-Za-z0-9]$/.test(modeZh) ? ' ' : '';
    const modelZh = localizeModelSummary(changeModeModel[2]);
    const quotaTail = changeModeModel[3] ? `。${translate(changeModeModel[3]).replace(/^[。\s]+/, '')}` : '';
    return value.replace(trimmed, () => `更改${padL}${modeZh}${padR}模型，当前：${modelZh}${quotaTail}`);
  }
  const openInVenue = trimmed.match(/^Open in (Workspace|Local Chrome)$/);
  if (openInVenue) {
    return value.replace(trimmed, () => openInVenue[1] === 'Workspace' ? '在工作区中打开' : '在本地 Chrome 中打开');
  }
  const blockedEmbed = trimmed.match(/^Blocked or slow to embed\. Open it in ([^\r\n]+) instead\.$/);
  if (blockedEmbed) {
    const venue = formatBrowserVenueInline(blockedEmbed[1]).trimEnd();
    const padR = /[A-Za-z0-9]$/.test(venue) ? ' ' : '';
    return value.replace(trimmed, () => `无法内嵌或加载缓慢，请改为在${venue}${padR}中打开。`);
  }
  const sharedControlBody = trimmed.match(/^Pages load without iframe restrictions\. Take control at any time to pause the agent, or open a ([^\r\n]+) tab when a site needs your personal sign-in or security key\.$/);
  if (sharedControlBody) {
    const venue = formatBrowserVenueInline(sharedControlBody[1]);
    return value.replace(trimmed, () => `页面加载不受内嵌框架限制。你可随时接管以暂停智能体，或在网站需要个人登录或安全密钥时打开${venue}标签页。`);
  }
  const newTeamAgents = trimmed.match(/^(\d+) new (team )?agents? available$/);
  if (newTeamAgents) return value.replace(trimmed, () => `有 ${newTeamAgents[1]} 个新${newTeamAgents[2] ? '团队' : ''}智能体可用`);
  const addedTeamAgents = trimmed.match(/^Added (\d+) (team )?agents? to sidebar$/);
  if (addedTeamAgents) return value.replace(trimmed, () => `已将 ${addedTeamAgents[1]} 个${addedTeamAgents[2] ? '团队' : ''}智能体添加到边栏`);
  const hiddenTeamAgents = trimmed.match(/^Hidden (\d+) (team )?agents? from sidebar$/);
  if (hiddenTeamAgents) return value.replace(trimmed, () => `已从边栏隐藏 ${hiddenTeamAgents[1]} 个${hiddenTeamAgents[2] ? '团队' : ''}智能体`);
  const declinedInvite = trimmed.match(/^Declined invite to ([^\r\n]+)$/);
  if (declinedInvite) return value.replace(trimmed, () => `已拒绝加入 ${declinedInvite[1]} 的邀请`);
  const failedInvite = trimmed.match(/^Failed to (accept|decline) invitation\.$/);
  if (failedInvite) return value.replace(trimmed, () => `${failedInvite[1] === 'accept' ? '接受' : '拒绝'}邀请失败。`);
  const sortFilterActive = trimmed.match(/^Sort and filter conversations \((\d+) active\)$/);
  if (sortFilterActive) return value.replace(trimmed, () => `排序和筛选对话（已启用 ${sortFilterActive[1]} 项）`);
  const moveConvoTo = trimmed.match(/^Move this conversation to "([\s\S]+)"\?$/);
  if (moveConvoTo) return value.replace(trimmed, () => `将此对话移到“${moveConvoTo[1]}”？`);
  const movedQueued = trimmed.match(/^Moved queued message to position (\d+) of (\d+)$/);
  if (movedQueued) return value.replace(trimmed, () => '已将排队消息移至第 ' + movedQueued[1] + ' 位（共 ' + movedQueued[2] + ' 条）');
  const rewindBefore = trimmed.match(/^Rewind to before ([\s\S]+)$/);
  if (rewindBefore) return value.replace(trimmed, () => `回退到以下消息之前：${rewindBefore[1]}`);
  const detachedAt = trimmed.match(/^Detached at ([0-9a-f]{7,40})$/i);
  if (detachedAt) return value.replace(trimmed, () => `分离头指针位于 ${detachedAt[1]}`);
  const checkedOutIn = trimmed.match(/^Checked out in ([^\r\n]+)$/);
  if (checkedOutIn) return value.replace(trimmed, () => `已在 ${checkedOutIn[1]} 中检出`);
  const diffLineRange = trimmed.match(/^Line (\d+) \u2192 (\d+)$/);
  if (diffLineRange) return value.replace(trimmed, () => `第 ${diffLineRange[1]} \u2192 ${diffLineRange[2]} 行`);
  const auxTabBadge = trimmed.match(/^([^\r\n]+?) tab, (\d+) (items?|comments?|unread)$/);
  if (auxTabBadge) {
    const tabName = matchExactPhrase(auxTabBadge[1]) ?? auxTabBadge[1];
    const badgeUnit = auxTabBadge[3].startsWith('item') ? '项' : auxTabBadge[3].startsWith('comment') ? '条评论' : '条未读';
    return value.replace(trimmed, () => `${tabName} 标签页（${auxTabBadge[2]} ${badgeUnit}）`);
  }
  const surfacePerms = trimmed.match(/^Configure what the agent can do in local and (remote|cloud) conversations\.$/);
  if (surfacePerms && surfacePerms[1] === 'cloud') {
    return value.replace(trimmed, () => '配置智能体在本地和云端对话中可以执行的操作。');
  }
  const controlsPerms = trimmed.match(/^Controls permissions for (remote|cloud) conversations\.$/);
  if (controlsPerms) {
    return value.replace(trimmed, () => `控制${controlsPerms[1] === 'cloud' ? '云端' : '远程'}对话的权限。`);
  }
  const micDeniedFor = trimmed.match(/^Microphone access for ([^\r\n]+) wasn't allowed\.$/);
  if (micDeniedFor) return value.replace(trimmed, () => `未允许 ${micDeniedFor[1]} 访问麦克风。`);
  const couldNotOpenFolder = trimmed.match(/^Could not open folder: ([\s\S]+)$/);
  if (couldNotOpenFolder) return value.replace(trimmed, () => `无法打开文件夹：${couldNotOpenFolder[1]}`);
  const macPrivacyBlock = trimmed.match(/^Can't access "([\s\S]+)"\. macOS privacy settings are blocking Antigravity from this location\. Allow Antigravity in System Settings > Privacy & Security > Files and Folders \(or Full Disk Access\)\.$/);
  if (macPrivacyBlock) {
    return value.replace(trimmed, () => `无法访问“${macPrivacyBlock[1]}”。macOS 隐私设置阻止了 Antigravity 访问此位置。请在“系统设置 > 隐私与安全性 > 文件与文件夹”（或“完全磁盘访问权限”）中允许 Antigravity。`);
  }
  const failedAddServer = trimmed.match(/^Failed to add server: ([\s\S]+)$/);
  if (failedAddServer) return value.replace(trimmed, () => `添加服务器失败：${failedAddServer[1]}`);
  const failedLoadMcp = trimmed.match(/^Failed to load MCP servers: ([\s\S]+)$/);
  if (failedLoadMcp) {
    const errMsg = failedLoadMcp[1] === 'Unknown error' ? '未知错误' : failedLoadMcp[1];
    return value.replace(trimmed, () => `加载 MCP 服务器失败：${errMsg}`);
  }
  const failedSignInTo = trimmed.match(/^Failed to start sign-in to ([^\r\n:]+): ([\s\S]+)$/);
  if (failedSignInTo) {
    const reason = matchExactPhrase(failedSignInTo[2].trim()) ?? failedSignInTo[2];
    return value.replace(trimmed, () => `启动 ${failedSignInTo[1]} 登录失败：${reason}`);
  }
  const failedCustomizationOp = trimmed.match(/^Failed to (update|remove) (agent|plugin): ([\s\S]+)$/);
  if (failedCustomizationOp) {
    const verb = failedCustomizationOp[1] === 'update' ? '更新' : '移除';
    const kind = failedCustomizationOp[2] === 'agent' ? '智能体' : '插件';
    return value.replace(trimmed, () => `${verb}${kind}失败：${failedCustomizationOp[3]}`);
  }
  const failedRemoveTarget = trimmed.match(/^Failed to remove ([^\r\n:]+): ([\s\S]+)$/);
  if (failedRemoveTarget) {
    return value.replace(trimmed, () => `移除 ${failedRemoveTarget[1]} 失败：${failedRemoveTarget[2]}`);
  }
  const commitMsgErr = trimmed.match(/^Error generating commit message: ([\s\S]+)$/);
  if (commitMsgErr) return value.replace(trimmed, () => `生成提交说明时出错：${commitMsgErr[1]}`);
  const skillsNotUploaded = trimmed.match(/^([\s\S]+?[.!?。！？]) (\d+) skills? (?:was|were) not uploaded\.$/);
  if (skillsNotUploaded) {
    const reasonZh = translate(skillsNotUploaded[1]);
    const sep = /[.!?]$/.test(reasonZh) ? ' ' : '';
    return value.replace(trimmed, () => `${reasonZh}${sep}有 ${skillsNotUploaded[2]} 项 Skill 未上传。`);
  }
  const redeemedReset = trimmed.match(/^Redeemed ([^\r\n!]+)! ([^\r\n]+?) (?:is|are) back to 100%\.$/);
  if (redeemedReset) {
    const resetName = formatBankedResetLabel(redeemedReset[1]);
    const pad = /^[A-Za-z0-9]/.test(resetName) ? ' ' : '';
    const coverage = formatGeminiCoverage(redeemedReset[2]);
    return value.replace(trimmed, () => `已兑换${pad}${resetName}！${coverage}已恢复至 100%。`);
  }
  const bankedResetRowDesc = trimmed.match(/^([^\r\n\u00b7]+?) \u00b7 Expires ([^\r\n()]+?) \(([^\r\n()]+) left\)$/);
  if (bankedResetRowDesc) {
    const coverage = formatGeminiCoverage(bankedResetRowDesc[1].trim());
    const dateText = localizeEnglishDates(bankedResetRowDesc[2].trim());
    const daysLeft = formatDaysLeftNarrow(bankedResetRowDesc[3].trim());
    return value.replace(trimmed, () => `${coverage} · ${dateText}到期（剩余 ${daysLeft}）`);
  }
  const agentFinished = trimmed.match(/^Agent finished: ([\s\S]+)$/);
  if (agentFinished) return value.replace(trimmed, () => `智能体已完成：${agentFinished[1]}`);

  // 1. 精准完全匹配（独立按钮、菜单项、短词、快捷键与标点，彻底杜绝短词在未知长句中途破坏）
  const exact = matchExactPhrase(trimmed);
  if (exact) {
    return value.replace(trimmed, () => exact);
  }

  // 时间筛选完整翻译，兼容旧词库已经留下的 "Last 7 天" 等半翻译标签。
  const recentDays = trimmed.match(/^Last\s+(\d+)\s*(?:days?|天)$/i);
  if (recentDays) return value.replace(trimmed, () => `最近 ${recentDays[1]} 天`);

  // 2. 动态任务进度栏解析（例如 "Exploring files, running commands ⌵"）
  const progress = translateAgentProgress(value);
  if (progress) {
    return progress;
  }

  // 3. 长句及复合短语子串匹配（仅长度 > 15 的词条允许子串替换，先用 includes 预检避免短文本空跑千余条正则）
  let next = value;
  // 保护已经本地化的混合文本中的产品名，如“Build With Google 插件”。
  if (next.length > 15 && !/[\u3400-\u9fff]/.test(next)) {
    for (const [source, target] of longPhrases) {
      if (next.includes(source)) {
        next = replacePhrase(next, source, target);
      }
    }
  }

  // 4. 处理动态变量与模板规则
  for (const [pattern, target] of dynamicPatterns) {
    next = next.replace(pattern, target);
  }

  // 5. 后置微调与插值收尾
  for (const [pattern, target] of patternsPost) {
    next = next.replace(pattern, target);
  }

  return next;
}

// 仅用于应用生成的 aria-label 模板。名称、路径、URL 和账号均原样保留，
// 并在命中后立即返回，避免通用短语或数量规则再次改写变量。
const dynamicAriaLabels = [
  [/^Send now: ([\s\S]+)$/, (_m, message) => '立即发送：' + message, '立即发送：'],
  [/^Edit: ([\s\S]+)$/, (_m, message) => '编辑：' + message, '编辑：'],
  [/^Delete: ([\s\S]+)$/, (_m, message) => '删除：' + message, '删除：'],
  [/^Reorder: ([\s\S]+)$/, (_m, message) => '调整顺序：' + message, '调整顺序：'],
  [/^Open (.+) automation details$/, (_m, name) => '打开自动化任务详情：' + name, '打开自动化任务详情：'],
  [/^Unpair (.+) \((.+)\)$/, (_m, name, id) => '取消设备配对：' + name + ' (' + id + ')', '取消设备配对：'],
  [/^Show in Sidebar \((\d+)\/(\d+)\)$/, (_m, shown, total) => '在边栏中显示（' + shown + '/' + total + '）', '在边栏中显示（'],
  [/^Hide non-admin \((\d+)\)$/, (_m, n) => '隐藏非管理员（' + n + '）', '隐藏非管理员（'],
  [/^([\s\S]+) — restore split view$/, (_m, status) => `恢复分屏视图：${translate(status)}`, '恢复分屏视图：'],
  [/^Playback speed (\d+(?:\.\d+)?)x$/, (_m, n) => `播放速度：${n}x`, '播放速度：'],
  [/^Zoom (\d+(?:\.\d+)?)%, reset to fit$/, (_m, n) => `缩放：${n}%，重置为适应窗口`, '缩放：'],
  [/^(\d+ invites?), review project invitations$/, (_m, count) => `查看项目邀请（${translate(count)}）`, '查看项目邀请（'],
  [/^Accept invitation to ([\s\S]+)$/, (_m, name) => `接受项目邀请：${name}`, '接受项目邀请：'],
  [/^Decline invitation to ([\s\S]+)$/, (_m, name) => `拒绝项目邀请：${name}`, '拒绝项目邀请：'],
  [/^Show ([\s\S]+) in sidebar$/, (_m, name) => `在边栏中显示：${name}`, '在边栏中显示：'],
  [/^Hide ([\s\S]+) from sidebar$/, (_m, name) => `从边栏中隐藏：${name}`, '从边栏中隐藏：'],
  [/^(Starting|Started) ([^\r\n]+?), Watch live$/, (_m, state, target) => `${state === 'Starting' ? '正在启动' : '已启动'}${target === 'Computer Use' ? '电脑操作' : ` ${target}`}，观看实时画面`, '正在启动'],
  [/^Open in ([^\r\n]+)$/, (_m, venue) => venue === 'Workspace' ? '在工作区中打开' : venue === 'Local Chrome' ? '在本地 Chrome 中打开' : `在 ${venue} 中打开`, '在工作区中打开'],
  [/^Open ([\s\S]+) skill$/, (_m, name) => `打开技能：${name}`, '打开技能：'],
  [/^([\s\S]+)\. View site information$/, (_m, site) => `查看网站信息：${site}`, '查看网站信息：'],
  [/^([\s\S]+) download progress$/, (_m, name) => `下载进度：${name}`, '下载进度：'],
  [/^Show ([\s\S]+) in folder$/, (_m, name) => `在文件夹中显示：${name}`, '在文件夹中显示：'],
  [/^Remove ([\s\S]+) from list$/, (_m, name) => `从列表中移除：${name}`, '从列表中移除：'],
  [/^Remove ([\s\S]+) from Recent$/, (_m, host) => `从最近使用中移除：${host}`, '从最近使用中移除：'],
  [/^Hide ([\s\S]+) from this list$/, (_m, host) => `从此列表中隐藏：${host}`, '从此列表中隐藏：'],
  [/^Show ([\s\S]+) in the list again$/, (_m, host) => `在列表中重新显示：${host}`, '在列表中重新显示：'],
  [/^Delete cookies for ([\s\S]+)$/, (_m, site) => `删除 Cookie：${site}`, '删除 Cookie：'],
  [/^Stop (\d+) selected$/, (_m, count) => `停止所选的 ${count} 项`, '停止所选的 '],
  [/^Recording shortcut for ([\s\S]+)\. Press keys to bind, Enter to save, Escape to cancel\.$/, (_m, name) => `正在为 ${name} 录制快捷键。按下按键绑定，按 Enter 保存，按 Escape 取消。`, '正在为 '],
  [/^Remove shortcut ([\s\S]+?) for ([\s\S]+)$/, (_m, key, action) => `移除快捷键 ${key}：${matchExactPhrase(action) ?? action}`, '移除快捷键 '],
  [/^Add shortcut for ([\s\S]+)$/, (_m, action) => `添加快捷键：${matchExactPhrase(action) ?? action}`, '添加快捷键：'],
  [/^Shortcut ([\s\S]+?) for ([\s\S]+)$/, (_m, key, action) => `快捷键 ${key}：${matchExactPhrase(action) ?? action}`, '快捷键 '],
  [/^Reset ([\s\S]+) to default$/, (_m, name) => `恢复默认设置：${name}`, '恢复默认设置：'],
  [/^Toggle ([\s\S]+)$/, (_m, name) => `切换：${name}`, '切换：'],
  [/^([\s\S]+), voice (\d+) of (\d+)$/, (_m, name, n, total) => `语音：${name}（${n} / ${total}）`, '语音：'],
  [/^Auth code for ([\s\S]+)$/, (_m, name) => `授权码：${name}`, '授权码：'],
  [/^Authorization code for ([\s\S]+)$/, (_m, name) => `授权代码：${name}`, '授权代码：'],
  [/^Make ([\s\S]+) the default ([\s\S]+) account$/, (_m, name, provider) => `设为默认账号：${name}（${provider}）`, '设为默认账号：'],
  [/^Label for ([\s\S]+)$/, (_m, name) => `标签：${name}`, '标签：'],
  [/^Sign in to ([\s\S]+) on this computer$/, (_m, name) => `在此计算机上登录：${name}`, '在此计算机上登录：'],
  [/^Sign in to ([\s\S]+) remotely$/, (_m, name) => `远程登录：${name}`, '远程登录：'],
  [/^More for ([\s\S]+)$/, (_m, name) => `更多操作：${name}`, '更多操作：'],
  [/^Edit ([\s\S]+) name$/, (_m, name) => `编辑名称：${name}`, '编辑名称：'],
  [/^Version ([\s\S]+)$/, (_m, version) => `版本：${version}`, '版本：'],
  [/^(\d+) lines added, (\d+) lines removed$/, (_m, added, removed) => `新增 ${added} 行，删除 ${removed} 行`, '新增 '],
  [/^Go to slide (\d+)$/, (_m, n) => `转到幻灯片 ${n}`, '转到幻灯片 '],
  [/^Opens external link: ([\s\S]+)$/, (_m, url) => `打开外部链接：${url}`, '打开外部链接：'],
  [/^View Diff for ([\s\S]+)$/, (_m, name) => `查看差异：${name}`, '查看差异：'],
  [/^Open URL in system browser: ([\s\S]+)$/, (_m, url) => `在系统浏览器中打开网址：${url}`, '在系统浏览器中打开网址：'],
  [/^Cost summary: ([\s\S]+)$/, (_m, cost) => `费用摘要：${cost}`, '费用摘要：'],
  [/^\+(\d+) more$/, (_m, count) => `还有 ${count} 项`, '还有 '],
  [/^Edit comment: ([\s\S]+)$/, (_m, comment) => `编辑评论：${comment}`, '编辑评论：'],
  [/^Fix with Agent: ([\s\S]+)$/, (_m, name) => `使用智能体修复：${name}`, '使用智能体修复：'],
  [/^More actions for ([\s\S]+)$/, (_m, name) => `更多操作：${name}`, '更多操作：'],
  [/^Account this MCP server uses: ([\s\S]+)$/, (_m, name) => `此 MCP 服务器使用的账号：${name}`, '此 MCP 服务器使用的账号：'],
  [/^(Enable|Disable) ([\s\S]+) tool for ([\s\S]+)$/, (_m, action, tool, owner) => `${action === 'Enable' ? '启用' : '停用'}工具：${tool}（${owner}）`, '启用工具：'],
  [/^Where the agent runs, current: ([\s\S]+)$/, (_m, name) => `智能体运行位置：${formatAgentRunLocation(name)}`, '智能体运行位置：'],
  [/^Select project, current: ([\s\S]+)$/, (_m, name) => `选择项目，当前：${matchExactPhrase(name) ?? name}`, '选择项目，当前：'],
  [/^Remove context from ([\s\S]+)$/, (_m, name) => `移除上下文：${name}`, '移除上下文：'],
  [/^Question (\d+) of (\d+)$/, (_m, n, total) => `问题 ${n} / ${total}`, '问题 '],
  [/^Select harnesses, current: ([\s\S]+)$/, (_m, name) => `选择执行框架，当前：${name}`, '选择执行框架，当前：'],
  [/^Run ([\s\S]+) now$/, (_m, name) => `立即运行：${name}`, '立即运行：'],
  [/^Filter skills and rules: ([\s\S]+)$/, (_m, query) => `筛选技能和规则：${query}`, '筛选技能和规则：'],
  [/^Plugins in ([\s\S]+)$/, (_m, name) => `插件所在位置：${name}`, '插件所在位置：'],
  [/^Switch environment \(([\s\S]+)\)$/, (_m, name) => `切换环境：${name}`, '切换环境：'],
  [/^Go to turn (\d+) of (\d+)$/, (_m, n, total) => '转到第 ' + n + ' 轮，共 ' + total + ' 轮', '转到第 '],
  [/^Open Subagent: ([\s\S]+)$/, (_m, name) => `打开子智能体：${name}`, '打开子智能体：'],
  [/^([\s\S]+)\. Switch mic$/, (_m, name) => `切换麦克风：${name}`, '切换麦克风：'],
  [/^([\s\S]+)\. Show in ([\s\S]+)$/, (_m, name, location) => `显示来源：${name}（${location}）`, '显示来源：'],
  [/^([\s\S]+) CEL values$/, (_m, name) => `CEL 值：${name}`, 'CEL 值：'],
  [/^Scroll to: ([\s\S]+) on page (\d+)$/, (_m, name, n) => `滚动到第 ${n} 页：${name}`, '滚动到第 '],
  [/^Page (\d+) failed to load$/, (_m, n) => `第 ${n} 页加载失败`, '第 '],
  [/^Go to page (\d+)$/, (_m, n) => `转到第 ${n} 页`, '转到第 '],
  [/^Add & apply ([\s\S]+)$/, (_m, name) => `添加并应用：${name}`, '添加并应用：'],
  [/^Enable & apply ([\s\S]+)$/, (_m, name) => `启用并应用：${name}`, '启用并应用：'],
  [/^Adding ([\s\S]+)$/, (_m, name) => `正在添加：${name}`, '正在添加：'],
  [/^Enabling ([\s\S]+)$/, (_m, name) => `正在启用：${name}`, '正在启用：'],
  [/^Applied ([\s\S]+)$/, (_m, name) => `已应用：${name}`, '已应用：'],
  [/^Apply ([\s\S]+)$/, (_m, name) => `应用：${name}`, '应用：'],
  [/^Retry loading sign-in for ([\s\S]+)$/, (_m, name) => `重试加载登录：${name}`, '重试加载登录：'],
  [/^Edit ([\s\S]+) in chat$/, (_m, name) => `在对话中编辑：${name}`, '在对话中编辑：'],
  [/^([\s\S]+) reacted with ([^\r\n]+)$/, (_m, who, emoji) => `表情回应（${emoji}）：${formatReactionActors(who)}`, '表情回应（'],
  [/^Sign in to ([\s\S]+)$/, (_m, name) => `登录：${name}`, '登录：'],
  [/^Install ([\s\S]+)$/, (_m, name) => `安装：${name}`, '安装：'],
  [/^Reconnect ([\s\S]+)$/, (_m, name) => `重新连接：${name}`, '重新连接：'],
  [/^Disconnect ([\s\S]+)$/, (_m, name) => `断开连接：${name}`, '断开连接：'],
  [/^Connect ([\s\S]+)$/, (_m, name) => `连接：${name}`, '连接：'],
  [/^Open ([\s\S]+)$/, (_m, name) => `打开：${name}`, '打开：'],
  [/^View ([\s\S]+)$/, (_m, name) => `查看：${name}`, '查看：'],
  [/^Close ([\s\S]+)$/, (_m, name) => `关闭：${name}`, '关闭：'],
  [/^Cancel ([\s\S]+)$/, (_m, name) => `取消：${name}`, '取消：'],
  [/^Stop ([\s\S]+)$/, (_m, name) => `停止：${name}`, '停止：'],
  [/^Remove ([\s\S]+)$/, (_m, name) => `移除：${name}`, '移除：'],
  [/^Delete ([\s\S]+)$/, (_m, name) => `删除：${name}`, '删除：'],
  [/^Enable ([\s\S]+)$/, (_m, name) => `启用：${name}`, '启用：'],
  [/^More options for ([\s\S]+)$/, (_m, name) => `更多选项：${name}`, '更多选项：'],
  [/^(\d+) waiting on you$/, (_m, count) => `${count} 项待你处理`, ' 项待你处理'],
  [/^(Select model, current|Model): ([\s\S]+?)(?:\. ([A-Z\u4e00-\u9fff][\s\S]+))?$/, (_m, prefix, model, note) => `${prefix === 'Model' ? '模型' : '选择模型，当前'}：${localizeModelSummary(model)}${note ? `。${translate(note).replace(/^[。.\s]+/, '')}` : ''}`, '选择模型，当前：'],
  [/^Agent permissions preset: ([^,\r\n]+)(?:, ([\s\S]+))?$/, (_m, preset, reason) => `智能体权限预设：${localizeModeName(preset)}${reason ? `，${translate(reason)}` : ''}`, '智能体权限预设：'],
  [/^(File Viewer|Virtual File Viewer|Artifact Viewer|Review Changes|Browser Subagent Viewer|Background Task Output|Custom View|Sidecar View|MCP App|Side Panel) header$/, (_m, panel) => `${matchExactPhrase(panel) ?? panel}标题栏`, '标题栏'],
  [/^Restart ([\s\S]+)$/, (_m, name) => `重新启动：${name}`, '重新启动：'],
  [/^Mute ([\s\S]+)$/, (_m, name) => `静音：${name}`, '静音：'],
  [/^Unmute ([\s\S]+)$/, (_m, name) => `取消静音：${name}`, '取消静音：'],
  [/^Unpin ([\s\S]+)$/, (_m, name) => `取消固定：${name}`, '取消固定：'],
  [/^Add ([\s\S]+)$/, (_m, name) => `添加：${name}`, '添加：'],
];

function translateAriaLabel(value) {
  if (!value || !/[A-Za-z]/.test(value)) return null;
  const text = value.trim();
  if (text.startsWith('停用工具：') || text.startsWith('模型：') || text === '在本地 Chrome 中打开' ||
    (text.startsWith('在 ') && text.endsWith(' 中打开')) ||
    text.endsWith('，观看实时画面') || text.endsWith(' 项待你处理') ||
    text.endsWith('标题栏')) return value;
  if (dynamicAriaLabels.some(([, , prefix]) => text.startsWith(prefix))) return value;
  // 完整静态词条优先，避免把“Open File”等控件的后半段误当成变量。
  if (matchExactPhrase(text)) return null;
  for (const [pattern, render] of dynamicAriaLabels) {
    const match = text.match(pattern);
    if (match) return value.replace(text, () => render(...match));
  }
  return null;
}

// 项目删除说明由普通文本和两个 strong 节点组成；只接受已确认的结构。
function projectDeletionParts(element) {
  if (!element || element.tagName !== 'SPAN' || !element.childNodes) return null;
  const nodes = Array.from(element.childNodes);
  let index = 0;
  const prefix = nodes[index++];
  if (prefix?.nodeType !== Node.TEXT_NODE || !/^(?:Permanently delete|永久删除)$/.test((prefix.nodeValue || '').trim())) return null;
  if (nodes[index]?.nodeType === Node.TEXT_NODE && !(nodes[index].nodeValue || '').trim()) index++;
  const name = nodes[index++];
  if (name?.nodeType !== Node.ELEMENT_NODE || name.tagName !== 'STRONG') return null;
  let join = null;
  if (nodes[index]?.nodeType === Node.TEXT_NODE && /^(?:including|包含)$/.test((nodes[index].nodeValue || '').trim())) {
    join = nodes[index++];
    const count = nodes[index++];
    if (count?.nodeType !== Node.ELEMENT_NODE || count.tagName !== 'STRONG') return null;
  }
  const punctuation = nodes[index++];
  if (punctuation?.nodeType !== Node.TEXT_NODE || !/^[.。]$/.test((punctuation.nodeValue || '').trim()) || index !== nodes.length) return null;
  return { name, join, punctuation };
}

// 自动化管理说明中的 strong 是用户命名的自动化，不得翻译。
function automationManagedParts(element) {
  if (!element || element.tagName !== 'SPAN' || !element.childNodes) return null;
  const nodes = Array.from(element.childNodes).filter((node) =>
    node.nodeType !== Node.TEXT_NODE || (node.nodeValue || '').trim());
  if (nodes.length !== 5) return null;
  const [prefix, kind, join, name, suffix] = nodes;
  if (prefix?.nodeType !== Node.TEXT_NODE || !/^(?:This|此)$/.test((prefix.nodeValue || '').trim())) return null;
  if (kind?.nodeType !== Node.TEXT_NODE || !/^(?:project|workspace|项目|工作区)$/i.test((kind.nodeValue || '').trim())) return null;
  if (join?.nodeType !== Node.TEXT_NODE || !/^(?:is managed by the|由自动化“)$/.test((join.nodeValue || '').trim())) return null;
  if (name?.nodeType !== Node.ELEMENT_NODE || name.tagName !== 'STRONG') return null;
  if (suffix?.nodeType !== Node.TEXT_NODE || !/^(?:automation and can only be deleted by deleting that automation\.|”管理，只能通过删除该自动化来删除此(?:项目|工作区)。)$/.test((suffix.nodeValue || '').trim())) return null;
  return { prefix, kind, join, name, suffix };
}

function trackedOriginalText(node) {
  const record = originals.texts.get(node);
  return record && record.zh === node.nodeValue ? record.orig : (node.nodeValue || '');
}

// 2.40.0 输入区即时发送提示拆为外层 span + 内层 nowrap span（含可点击 settings 按钮 + 句号），原位改写文本保留按钮与还原能力。
function sendImmediatelyNoticeParts(element) {
  if (!element || element.tagName !== 'SPAN' || element.childNodes?.length !== 3) return null;
  const [lead, space, tailSpan] = Array.from(element.childNodes);
  if (lead?.nodeType !== Node.TEXT_NODE || space?.nodeType !== Node.TEXT_NODE) return null;
  if ((space.nodeValue || '').trim()) return null;
  if (tailSpan?.nodeType !== Node.ELEMENT_NODE || tailSpan.tagName !== 'SPAN' || tailSpan.childNodes?.length !== 2) return null;
  const leadOrig = trackedOriginalText(lead).trim();
  if (leadOrig !== 'Messages now send immediately. Configure in') return null;
  const [target, period] = Array.from(tailSpan.childNodes);
  if (period?.nodeType !== Node.TEXT_NODE || trackedOriginalText(period).trim() !== '.') return null;
  let settingsText = null;
  if (target?.nodeType === Node.TEXT_NODE) {
    settingsText = target;
  } else if (target?.nodeType === Node.ELEMENT_NODE && target.tagName === 'BUTTON' &&
    target.childNodes?.length === 1 && target.childNodes[0]?.nodeType === Node.TEXT_NODE) {
    settingsText = target.childNodes[0];
  }
  if (!settingsText || trackedOriginalText(settingsText).trim() !== 'settings') return null;
  return { lead, space, settingsText, period };
}

// 2.40.0 储备重置确认弹窗描述含 3 个内联高亮 span（覆盖额度、重置项名称、剩余次数），原位重组中文语序并保持可逆。
function bankedResetConfirmParts(element) {
  if (!element || element.tagName !== 'P' || !element.childNodes?.length) return null;
  if (!element.closest?.('[data-testid="banked-reset-confirm-description"]')) return null;
  const spans = [];
  const segments = [[]];
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      segments[segments.length - 1].push(child);
    } else if (child.nodeType === Node.ELEMENT_NODE && child.tagName === 'SPAN' &&
      child.childNodes?.length === 1 && child.childNodes[0]?.nodeType === Node.TEXT_NODE) {
      spans.push(child);
      segments.push([]);
    } else {
      return null;
    }
  }
  if (spans.length !== 3 || segments.length !== 4 || segments.some((seg) => seg.length === 0)) return null;
  const orig0 = segments[0].map(trackedOriginalText).join('');
  const orig1 = segments[1].map(trackedOriginalText).join('');
  const orig2 = segments[2].map(trackedOriginalText).join('');
  const orig3 = segments[3].map(trackedOriginalText).join('');
  if (orig0.trim() !== 'This will restore your') return null;
  const m1 = orig1.match(/^\s*back to 100% using your (soonest-expiring banked reset|banked reset)\s*\($/);
  if (!m1) return null;
  const m2 = orig2.match(/^(?:, expires ([^\r\n)]+))?\)\. You will have\s*$/);
  if (!m2) return null;
  if (orig3.trim() !== 'remaining afterwards.') return null;
  return {
    segments,
    spanTexts: spans.map((sp) => sp.childNodes[0]),
    soonest: m1[1] === 'soonest-expiring banked reset',
    expireDate: m2[1] ? m2[1].trim() : null,
  };
}

function findComposedMutationRoot(element) {
  for (let cur = element, depth = 0; cur && depth < 3; cur = cur.parentElement, depth++) {
    if (cur.nodeType !== Node.ELEMENT_NODE) continue;
    if (projectDeletionParts(cur) || automationManagedParts(cur) ||
      sendImmediatelyNoticeParts(cur) || bankedResetConfirmParts(cur)) {
      return cur;
    }
  }
  return null;
}

const protectedCustomizationNameSelector = [
  '[data-testid="workspace-customizations-view"] span[data-tooltip-id].text-sm.font-medium.truncate',
  '[data-testid="workspace-customizations-view"] .group.flex.items-start.justify-between span.font-medium.truncate',
  '[data-testid="customization-card"] .font-medium.text-foreground.truncate',
].join(', ');

function restoreProtectedCustomizationNames() {
  for (const element of document.querySelectorAll(protectedCustomizationNameSelector)) {
    restoreTrackedNode(element);
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) restoreTrackedNode(node);
  }
}

function isProtectedMentionLabel(element) {
  const label = element?.closest?.('[data-testid="menu-option-label"]');
  return !!label?.closest?.('[data-mention-menu]') &&
    !label.closest?.('[data-testid="menu-category-row"]');
}

// 折叠输入条使用同一个 span 显示占位文案或未发送草稿，用透明度 class 区分两者。
const floatingComposerDraftSelector = '[data-testid="aux-pane-floating-composer-trigger"] > span.opacity-90';

// 插件更新列表中的名称和版本说明共用截断组件，只有名称使用这一组样式。
const pluginUpdateNameSelector = [
  '[data-testid="plugin-updates-row"] span.text-compact.font-normal.text-foreground.truncate',
  '[data-testid="plugin-auto-updates-row"] span.text-compact.font-normal.text-foreground.truncate',
].join(', ');

// 只保护内容渲染区。文件和产物预览复用 Markdown 渲染器，也和通知等界面文案共用根标记。
const protectedRenderedContentSelector = [
  // 确认卡片的 dd 包含收件人、窗口标题和待发送原文。dt 和操作按钮保留汉化。
  '[data-testid="computer-confirmation-card"] dl dd',
  pluginUpdateNameSelector,
  '[data-queued-text-clip]',
  '[data-testid="queued-message-drag-overlay"]',
  '[data-testid="automation-instructions-markdown"]',
  '[data-print-root] [data-markdown-root]',
  '[data-testid="agent-response"] [data-markdown-root]',
  '[data-bubble-side="agent"] [data-markdown-root]',
  '[data-testid="side-question-answer"] [data-markdown-root]',
  '[aria-label="Agent response"] [data-markdown-root]',
  '[aria-label="智能体回复"] [data-markdown-root]',
  '[data-testid="agent-response"] .cursor-edit.group.relative.text-secondary-foreground.pl-2',
].join(', ');

// Markdown 渲染器的固定控件仍可汉化，正文内的链接和标题保留原样。
const markdownControlSelector = [
  '[data-testid="chat-automation-card-open"]',
  '[data-testid="chat-automation-card-enable"]',
  '[data-testid="markdown-table-menu"]',
  '[data-testid="markdown-table-copy-markdown"]',
  '[data-testid="markdown-table-width-toggle"]',
  '[data-testid="code-block-preview-toggle"]',
].join(', ');

function isProtectedRenderedContent(node) {
  // 自动化卡片的按钮文本是任务名，仅属性是界面模板。设备列表首行也是用户命名。
  if (node.nodeType === Node.TEXT_NODE && node.parentElement?.closest?.(
    '[data-testid="chat-automation-card-open"], [data-testid="sidecar-detail"] span.text-foreground.truncate:is(.text-xl, .text-3xl), [data-testid^="rc-device-row-"] span.truncate.text-compact.font-medium'
  )) return true;
  if (node.nodeType === Node.ELEMENT_NODE &&
      node.matches?.('.md-table-scroll[role="region"]') &&
      /^(?:Scrollable table|可滚动表格)$/.test(node.getAttribute?.('aria-label') || '')) {
    return false;
  }
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  // data-tooltip-id 只是注册键。共用提示用独立 ID，悬浮时追加到名称的 aria-describedby。
  const tip = element?.closest?.('[role="tooltip"][id]');
  if (tip?.id) {
    for (const name of document.querySelectorAll(pluginUpdateNameSelector)) {
      if (name.getAttribute('aria-describedby')?.split(/\s+/).includes(tip.id)) return true;
    }
  }
  return !!element?.closest(protectedRenderedContentSelector) && !element.closest(markdownControlSelector);
}

function shouldSkipSubtree(node) {
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  if (!element) return false;

  if (isProtectedRenderedContent(node)) return true;

  // 协调员欢迎语中的项目名由用户提供，即使与词条同名也不翻译。
  if (element.closest('[data-testid="coordinator-welcome"] strong')) return true;

  // 删除说明中的项目名称是用户数据，即使与词条同名也不能翻译。
  const strong = element.closest('strong');
  if (strong && (projectDeletionParts(strong.parentElement)?.name === strong ||
    automationManagedParts(strong.parentElement)?.name === strong)) return true;

  // 设置页和自定义项页的列表名称均为用户数据，描述和按钮仍可翻译。
  if (element.closest(protectedCustomizationNameSelector)) return true;

  // 斜杠命令、技能、文件等建议项的标签是实际名称；保留分类标题的翻译。
  if (isProtectedMentionLabel(element)) return true;

  // 跳过代码与编辑区（textarea 放到下方输入区规则中，保留自身 placeholder/aria-label 翻译）
  // Antigravity 的代码块与 Diff 行使用 .code-block/.code-line/.line-content 而非 <pre>/<code>，必须一并排除。
  if (element.closest('script, style, code, pre, .xterm, .monaco-editor, .code-block, .code-line, .line-content, .markdown-frontmatter, [data-testid="markdown-frontmatter"], [data-agy-hans-ui]')) {
    return true;
  }

  // 这些界面节点显示用户自定义名称、文件路径或资源，而不是固定控件文案。
  // 旧文件侧栏没有 tab-file-tree-sidebar，使用两种侧栏共用的图标和名称节点定位。
  if (element.closest('[role="treeitem"] [data-testid="file-tree-node-icon"] + div')) return true;
  if (element.closest('[data-testid="file-title-name"], [data-testid="file-title-name"] + div:not([data-testid]), [data-testid="tab-file-tree-sidebar"] [role="treeitem"], [data-testid="branch-pill-label"], [data-testid="branch-repo-label"], [data-testid="automation-name"], [data-testid="webview-download-filename"], [data-testid="side-question-tab-header-name"], [data-testid="subagent-tab-header-title"], [data-testid="project-selector-item"] span[title], [data-testid="branch-option"] span[title], [data-testid="project-selector-github-repo-item"], [data-testid="resource-link"], [data-testid="plugins-nav-show-item"], [data-testid^="project-invite-row-"] span.text-compact.font-medium.truncate, [data-testid^="project-invite-row-"] span.font-mono.truncate, [data-testid^="new-team-agent-row-"] span.text-compact.font-medium.truncate, [data-testid^="new-team-agent-row-"] span.font-mono.truncate')) {
    return true;
  }

  // 跳过输入框与文本域的正文/子节点，但允许元素自身属性（placeholder、aria-label）翻译
  if (node.nodeType === Node.TEXT_NODE) {
    if (element.closest(floatingComposerDraftSelector)) return true;
    if (element.closest('[contenteditable]:not([contenteditable="false"]), input, textarea')) {
      return true;
    }
  } else if (node.nodeType === Node.ELEMENT_NODE) {
    const parent = node.parentElement;
    if (parent && parent.closest('[contenteditable]:not([contenteditable="false"]), input, textarea')) {
      return true;
    }
  }

  // 跳过会话标题与面包屑（用户或模型生成的自定义会话名），仅放行无对象前缀的固定自定义导航项
  const breadcrumb = element.closest('[data-testid="breadcrumb-segment"], nav [class*="breadcrumb"]');
  if (breadcrumb) {
    const isFixedCustomizationRoot = breadcrumb.matches?.('[data-testid="breadcrumb-segment"]') &&
      !breadcrumb.getAttribute?.('aria-label') &&
      !breadcrumb.getAttribute?.('href') &&
      /^(?:Customizations|自定义项?|Bundles|插件包|组合包)$/.test((breadcrumb.textContent || '').trim());
    if (!isFixedCustomizationRoot) return true;
  }

  // 跳过用户输入（保留悬浮操作栏按钮如复制与撤销）
  if (element.closest('[data-testid="user-input-step"], [data-testid="side-question-followup-user"], [aria-label="User message"], [aria-label="用户消息"]') &&
      !element.closest('[data-testid="user-message-actions"]')) {
    return true;
  }

  return false;
}

function shouldSkip(node) {
  if (shouldSkipSubtree(node)) return true;
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  if (!element) return false;

  // 自定义项列表的名称可以恰好与常见按钮同名；描述及操作仍需翻译。
  if (element.matches?.('span[data-tooltip-id].text-sm.font-medium.truncate') &&
    element.closest('[data-testid="workspace-customizations-view"]')) return true;

  if (node.nodeType === Node.TEXT_NODE) {
    const project = element.closest('[data-testid="project-header"][data-project-label], [data-testid="project-selector-item"][data-project-name]');
    const projectName = project?.getAttribute?.('data-project-label') ?? project?.getAttribute?.('data-project-name');
    if (projectName != null && (node.nodeValue || '').trim() === projectName.trim()) return true;
  }

  // 跳过侧边栏会话历史列表中的会话名称（保留行内操作按钮与右侧状态时间）；排除承载整个对话的 conversation-view 容器
  const historyItem = element.closest('[data-testid="conversation-row-sidebar"], [data-cascade-id]:not([data-testid="conversation-view"]), .past-conversations, .conversation-list, .history-list, .conversations-list, [data-testid="history-list"], [data-testid="past-conversations"], .conversation-item, .convo-item, .history-item, [class*="history-item"], [class*="convo-item"]');
  if (historyItem) {
    const isActionBtn = element.closest('button[aria-label], button[title], [class*="delete"], [class*="pin"], [class*="archive"]');
    const isHistoryMeta = node.nodeType === Node.TEXT_NODE && element.closest('span.text-xs, .agy-row-status');
    if (!isActionBtn && !isHistoryMeta) return true;
  }

  // 跳过回复正文（保留控件、折叠步骤栏、变更概览与系统提示卡片）
  const agentResponse = element.closest('[aria-label="Agent response"], [aria-label="智能体回复"]');
  if (agentResponse) {
    if (node.nodeType === Node.ELEMENT_NODE && element === agentResponse) return false;
    const isInteractive = element.closest('button, [role="button"], [class*="action"], [class*="button-container"], [data-testid="cleared-step-notice"], .files-changed-header');
    if (!isInteractive) return true;
  }

  return false;
}

const antigravityContainerSelector = [
  '[class*="antigravity"]',
  '[id*="antigravity"]',
  '[class*="jetski"]',
  '[id*="jetski"]',
  '.client-experience-pill',
  '.diff-hunk-widget',
  '.keep-changes',
  '.discard-changes',
  '.monaco-dialog-box',
  '.dialog-box',
  '[role="dialog"]',
  '.inline-chat-widget',
  '.inline-chat-overflow',
  '.monaco-hover',
  '.monaco-hover-content',
  '.context-view',
  '.monaco-select-box',
  '.monaco-menu',
  '.quick-input-widget',
  '.notification-toast',
  '.notifications-toasts',
  // VS Code/Antigravity IDE 设置页是异步渲染的，页面本身不一定带有
  // antigravity/jetski 类名；显式纳入设置容器，避免 Settings 页面被白名单过滤。
  '.settings-editor',
  '.settings-body',
  '[class*="settings"]',
  '[id*="settings"]',
  '#workbench\\.parts\\.titlebar .titlebar-right',
  '#workbench\\.parts\\.titlebar .action-label',
  '#workbench\\.parts\\.titlebar .action-nudge-button',
  // 仅匹配 IDE 的全局 Antigravity 设置标签，避免改写普通文件标签。
  '.tabs-container .tab[data-resource-name="global"][aria-label="Antigravity Settings"]',
  '.tabs-container .tab[data-resource-name="global"][aria-label="Antigravity 设置"]',
  '.antigravity-welcome-container',
  '[class*="welcome"]',
  '[class*="agent"]',
  '[id*="agent"]',
  // 状态栏与辅助栏标题属原生外壳，不带 antigravity 类名
  '.part.statusbar',
  '.statusbar-item',
  '.part.auxiliarybar .composite.title',
  '.part.auxiliarybar .title-label',
  // 输入框补全等弹层挂在 body 下，和 .monaco-workbench 同级
  '.monaco-workbench ~ div',
  '[role="listbox"]',
  '[role="option"]'
].join(', ');

// 主窗口用户文件与符号列表不参与汉化，防止项目名（如 Antigravity-Hans）命中图标类名导致文件名误翻
const mainWindowExcludedSelector = [
  '.explorer-folders-view',
  '.explorer-item',
  '.outline-pane',
  '.timeline-tree-view',
  '.scm-view .monaco-list',
  '.search-view .results',
].join(', ');

function isInAntigravityContainer(node) {
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  if (!element) return false;

  // 主窗口白名单
  const isMainWindow = window.location.pathname.endsWith('workbench.html') ||
    window.location.href.indexOf('/workbench.html') >= 0 ||
    window.location.href.indexOf('\\workbench.html') >= 0;
  if (!isMainWindow) return true;
  if (element.closest(mainWindowExcludedSelector)) return false;

  return !!element.closest(antigravityContainerSelector);
}

// React 把部分说明文案拆成多个文本节点，按中文语序重写各节点以保留行内链接。
const composedSentences = [
  {
    // 项目类型由应用单独渲染，不包含用户填写的项目名。
    match: /^(?:A\s+|已存在同名)(?:project|workspace|项目|工作区)(?:\s+with this name already exists\.|。)$/i,
    nodes: new Map([
      ['A', '已存在同名'], ['project', '项目'], ['workspace', '工作区'],
      ['with this name already exists.', '。'],
    ]),
  },
  {
    // 链接仍由应用管理，仅改写周围文本和标点。
    match: /^(?:For Antigravity Business consumption options, see|有关 Antigravity Business 的用量选项，请参阅)\s*(?:documentation|文档)[.。]$/,
    nodes: new Map([
      ['For Antigravity Business consumption options, see', '有关 Antigravity Business 的用量选项，请参阅'],
      ['.', '。'],
    ]),
  },
  {
    match: /^Open (?:Antigravity|Antigravity IDE) panel$/,
    nodes: new Map([['Open', '打开 '], ['panel', ' 面板']]),
  },
  {
    // 空状态标题可能被 React 拆成三个节点：No / Automations / yet。
    match: /^(?:No|否)\s+(?:Automations|自动化)\s+yet$/i,
    nodes: new Map([
      ['No', '暂无'], ['否', '暂无'], ['yet', ''],
    ]),
  },
  {
    match: /^Also includes (?:Global Permissions|全局权限) when working in these conversations\./,
    nodes: new Map([
      ['Also includes', '在这些对话中工作时，还包括'],
      ['when working', ''],
      ['in these conversations', ''],
      ['.', '。'],
    ]),
  },
  {
    match: /^Also includes (?:Global Permissions|全局权限) when working in this project\.(?: (?:Learn more\.|了解更多[。.]?))?$/,
    nodes: new Map([
      ['Also includes', '在此项目中工作时，还包括'],
      ['when working', ''],
      ['in this project', ''],
      ['.', '。'],
      ['when working in this project.', '。'],
    ]),
  },
  {
    match: /^Select one of the (?:two|three) options\. Agent settings and permissions can be further customized below\./,
    nodes: new Map([
      ['Select one of the', '选择以下'],
      ['two', '两'],
      ['three', '三'],
      ['options. Agent settings and permissions can be further customized below.', '项之一。智能体设置和权限可在下方进一步自定义。'],
    ]),
  },
];

// React 将部分带变量（主机名、配置路径、域名、搜索词）的提示拆成纯文本兄弟节点，
// 仅改写固定前缀与后缀节点，并标记中间变量节点以避免被误译。
function translateSplitVariableText(element) {
  if (!element?.childNodes) return false;
  const len = element.childNodes.length;
  if (len !== 2 && len !== 3 && len !== 5) return false;
  const nodes = Array.from(element.childNodes);
  if (!nodes.every((node) => node.nodeType === Node.TEXT_NODE)) return false;

  // Diff 折叠行展开按钮：["+", count, " more", " ", "line"|"lines"]，避免把 " more" 单独翻成 "+15 更多 lines"。
  if (len === 5 && element.tagName === 'BUTTON' &&
      nodes[0].nodeValue === '+' && /^\d+$/.test((nodes[1].nodeValue || '').trim())) {
    const mid = nodes[2].nodeValue || '';
    const space = nodes[3].nodeValue || '';
    const unit = nodes[4].nodeValue || '';
    if (mid === ' more' && space === ' ' && /^lines?$/.test(unit)) {
      writeText(nodes[2], ' 行');
      writeText(nodes[3], '');
      writeText(nodes[4], '');
      for (const node of nodes) node.__zh_patched = true;
      return true;
    }
    if (mid === ' 行' && space === '' && unit === '') {
      for (const node of nodes) node.__zh_patched = true;
      return true;
    }
    return false;
  }

  if (len === 2 && element.closest?.('[data-testid="ssh-connect-error"]')) {
    const first = nodes[0].nodeValue || '';
    if (first === "Couldn't connect to ") {
      writeText(nodes[0], '无法连接到 ');
      nodes[0].__zh_patched = true;
      nodes[1].__zh_patched = true;
      return true;
    }
    if (first === '无法连接到 ') {
      nodes[0].__zh_patched = true;
      nodes[1].__zh_patched = true;
      return true;
    }
    return false;
  }

  if (len === 2 && element.closest?.('[data-testid^="project-invite-row-"]')) {
    const first = nodes[0].nodeValue || '';
    if (first === 'Invited by @') {
      writeText(nodes[0], '邀请人：@');
      nodes[0].__zh_patched = true;
      nodes[1].__zh_patched = true;
      return true;
    }
    if (first === '邀请人：@') {
      nodes[0].__zh_patched = true;
      nodes[1].__zh_patched = true;
      return true;
    }
    return false;
  }

  if (len === 2 && element.closest?.('[data-testid="new-team-agents-pill"]') &&
      /^\d+$/.test((nodes[0].nodeValue || '').trim())) {
    const second = nodes[1].nodeValue || '';
    if (second === ' new') {
      writeText(nodes[1], ' 个新智能体');
      nodes[0].__zh_patched = true;
      nodes[1].__zh_patched = true;
      return true;
    }
    if (second === ' 个新智能体') {
      nodes[0].__zh_patched = true;
      nodes[1].__zh_patched = true;
      return true;
    }
    return false;
  }

  if (len === 3) {
    const first = nodes[0].nodeValue || '';
    const last = nodes[2].nodeValue || '';
    const specs = [
      {
        match: () => element.closest?.('[data-testid="ssh-connect-dialog"]'),
        enFirst: 'No hosts in ',
        enLast: ' yet. Type one above.',
        zhFirst: '',
        zhLast: ' 中还没有主机，你可在上方输入。',
      },
      {
        match: () => element.matches?.('[data-testid="browser-site-data-delete-error"]'),
        enFirst: "Couldn't delete cookies for ",
        enLast: '. Try again.',
        zhFirst: '无法删除 ',
        zhLast: ' 的 Cookie，请重试。',
      },
      {
        match: () => element.matches?.('[data-testid="browser-site-data-no-match"]'),
        enFirst: 'No sites match “',
        enLast: '”.',
        zhFirst: '没有匹配“',
        zhLast: '”的站点。',
      },
      {
        match: () => element.matches?.('[data-testid="new-team-agents-show-all"]'),
        enFirst: 'Show all (',
        enLast: ')',
        zhFirst: '显示全部 (',
        zhLast: ')',
      },
    ];
    for (const spec of specs) {
      if (!spec.match()) continue;
      if (first === spec.enFirst && last === spec.enLast) {
        writeText(nodes[0], spec.zhFirst);
        writeText(nodes[2], spec.zhLast);
        for (const node of nodes) node.__zh_patched = true;
        return true;
      }
      if (first === spec.zhFirst && last === spec.zhLast) {
        for (const node of nodes) node.__zh_patched = true;
        return true;
      }
    }
  }
  return false;
}

function translateComposedElement(element) {
  const managed = automationManagedParts(element);
  if (managed) {
    const kind = /^(?:workspace|工作区)$/i.test((managed.kind.nodeValue || '').trim()) ? '工作区' : '项目';
    for (const node of element.childNodes) {
      if (node.nodeType === Node.TEXT_NODE && !(node.nodeValue || '').trim() && node.nodeValue) writeText(node, '');
    }
    for (const [node, text] of [[managed.prefix, '此'], [managed.kind, kind], [managed.join, '由自动化“'], [managed.suffix, `”管理，只能通过删除该自动化来删除此${kind}。`]]) {
      if (node.nodeValue !== text) writeText(node, text);
      node.__zh_patched = true;
    }
    return true;
  }
  const deletion = projectDeletionParts(element);
  if (deletion) {
    if (deletion.join && (deletion.join.nodeValue || '').trim() === 'including') {
      writeText(deletion.join, ' 包含 ');
      deletion.join.__zh_patched = true;
    }
    if ((deletion.punctuation.nodeValue || '').trim() === '.') {
      writeText(deletion.punctuation, '。');
      deletion.punctuation.__zh_patched = true;
    }
    return true;
  }
  const sendImmediately = sendImmediatelyNoticeParts(element);
  if (sendImmediately) {
    for (const [node, text] of [
      [sendImmediately.lead, '消息现在会立即发送，可在'],
      [sendImmediately.space, ''],
      [sendImmediately.settingsText, '设置'],
      [sendImmediately.period, '中配置。'],
    ]) {
      if (node.nodeValue !== text) writeText(node, text);
      node.__zh_patched = true;
    }
    return true;
  }
  const bankedConfirm = bankedResetConfirmParts(element);
  if (bankedConfirm) {
    const rewriteSegment = (nodes, text) => {
      nodes.forEach((node, idx) => {
        const nextVal = idx === 0 ? text : '';
        if (node.nodeValue !== nextVal) writeText(node, nextVal);
        node.__zh_patched = true;
      });
    };
    const [covNode, resetNode, remainNode] = bankedConfirm.spanTexts;
    const covZh = formatGeminiCoverage(trackedOriginalText(covNode));
    const resetZh = formatBankedResetLabel(trackedOriginalText(resetNode));
    const remainOrig = trackedOriginalText(remainNode).trim();
    const remainZh = remainOrig === 'no banked resets' ? '0 次储备重置' : translate(remainOrig);
    rewriteSegment(bankedConfirm.segments[0], '这会将你的 ');
    if (covNode.nodeValue !== covZh) writeText(covNode, covZh);
    covNode.__zh_patched = true;
    rewriteSegment(bankedConfirm.segments[1], ` 恢复至 100%，所使用的是${bankedConfirm.soonest ? '最快到期的储备重置' : '储备重置'}（`);
    if (resetNode.nodeValue !== resetZh) writeText(resetNode, resetZh);
    resetNode.__zh_patched = true;
    rewriteSegment(bankedConfirm.segments[2], `${bankedConfirm.expireDate ? `，${localizeEnglishDates(bankedConfirm.expireDate)}到期` : ''}）。之后你将剩余 `);
    if (remainNode.nodeValue !== remainZh) writeText(remainNode, remainZh);
    remainNode.__zh_patched = true;
    rewriteSegment(bankedConfirm.segments[3], '。');
    return true;
  }
  if (translateSplitVariableText(element)) return true;
  // 组合句均为含直接文本子节点的小型容器，过滤大型容器避免反复拼接整棵子树 textContent。
  if (!element.childNodes || element.childNodes.length < 3 || element.childNodes.length > 16) return false;
  let hasDirectText = false;
  for (const child of element.childNodes) {
    if (child.nodeType === Node.TEXT_NODE && (child.nodeValue || '').trim()) {
      hasDirectText = true;
      break;
    }
  }
  if (!hasDirectText) return false;
  const text = (element.textContent || '').replace(/\s+/g, ' ').trim();
  const rule = composedSentences.find((item) => item.match.test(text));
  if (!rule) return false;
  for (const child of element.childNodes) {
    if (child.nodeType !== Node.TEXT_NODE) continue;
    const key = (child.nodeValue || '').trim();
    if (!key) {
      // 中文句子不保留节点间空白
      if (child.nodeValue) writeText(child, '');
      child.__zh_patched = true;
      continue;
    }
    if (!rule.nodes.has(key)) continue;
    writeText(child, rule.nodes.get(key));
    child.__zh_patched = true;
  }
  return true;
}

function translateScopedNavigation(element, value) {
  const text = value.trim();
  const match = text.match(/^(Next|Previous)(\s*\([←→]\))?$/);
  if (!match) return null;
  const testId = match[1] === 'Next' ? 'media-modal-next' : 'media-modal-previous';
  if (!element.closest?.(`[data-testid="${testId}"]`) && !element.closest?.('.carousel')) return null;
  const label = (match[1] === 'Next' ? '下一项' : '上一项') + (match[2] || '');
  return value.replace(text, () => label);
}

// 菜单搜索会把匹配片段拆成多个高亮节点；只重组已核对的内置命令说明。
const slashMenuDescriptions = new Map([
  ['btw', 'Ask a quick question without interrupting the main conversation.'],
  ['goal', 'Run until the specified goal is completely finished.'],
  ['compact', 'Compact the conversation now (summarize history to free up the context window).'],
  ['schedule', 'Run an instruction on a recurring schedule or as a one-time timer.'],
  ['browser', 'Invoke a browser agent for web tasks.'],
  ['plan', 'Plan carefully before executing a task.'],
  ['grill-me', 'Interview me to align on a plan.'],
  ['teamwork', 'Invoke a team of agents to autonomously tackle large projects.'],
  ['learn', 'Reflect on recent successes or corrections to capture reusable skills or rules.'],
  ['boost', 'Invoke the Boost multi-agent orchestrator for complex tasks.'],
]);
const translatedSlashDescriptions = new WeakMap();

function originalMenuText(element) {
  const nodes = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
  const current = nodes.map((node) => node.nodeValue || '').join('');
  const source = nodes.map((node) => {
    const record = originals.texts.get(node);
    return record && record.zh === node.nodeValue ? record.orig : (node.nodeValue || '');
  }).join('');
  return { nodes, current, source };
}

// 协调员欢迎语逐词拆为 span；只改写已确认的固定文案，保留 strong 中的项目名。
const translatedCoordinatorParagraphs = new WeakMap();
const coordinatorIntro = ". I coordinate the work for this project. Ask me a question or hand me a task, and I'll answer directly or start workers that run in parallel.";
const coordinatorFollow = "You can follow the workers in the Dashboard, and I'll post an update when something finishes or needs you.";
function coordinatorOriginal(node) {
  const record = originals.texts.get(node);
  return record && record.zh === node.nodeValue ? record.orig : (node.nodeValue || '');
}
function rewriteCoordinatorNodes(nodes, value) {
  nodes.forEach((node, index) => {
    const next = index === 0 ? value : '';
    if (node.nodeValue !== next) writeText(node, next);
    node.__zh_patched = true;
  });
}
function restoreCoordinatorParagraph(paragraph) {
  const nodes = translatedCoordinatorParagraphs.get(paragraph);
  if (!nodes) return;
  for (const node of nodes) restoreTrackedNode(node);
  translatedCoordinatorParagraphs.delete(paragraph);
}
function translateCoordinatorWelcome(element) {
  if (!element.matches?.('[data-testid="coordinator-welcome"]')) return false;
  const paragraphs = element.querySelectorAll?.(':scope > p');
  if (!paragraphs || paragraphs.length !== 2) return false;
  let translated = false;
  const first = paragraphs[0];
  const names = first.querySelectorAll?.('strong');
  if (names?.length === 1) {
    const name = names[0];
    const nodes = originalMenuText(first).nodes;
    const firstName = nodes.findIndex((node) => name.contains(node));
    let lastName = firstName;
    while (lastName + 1 < nodes.length && name.contains(nodes[lastName + 1])) lastName++;
    const before = nodes.slice(0, firstName);
    const after = nodes.slice(lastName + 1);
    const matches = firstName > 0 && after.length &&
      before.map(coordinatorOriginal).join('') === 'Welcome to ' &&
      after.map(coordinatorOriginal).join('') === coordinatorIntro;
    if (matches) {
      rewriteCoordinatorNodes(before, '欢迎来到 ');
      rewriteCoordinatorNodes(after, '。我是本项目的协调员。你可以向我提问或交给我任务，我会直接回答，或启动并行工作的成员。');
      translatedCoordinatorParagraphs.set(first, [...before, ...after]);
      translated = true;
    } else restoreCoordinatorParagraph(first);
  } else restoreCoordinatorParagraph(first);
  const second = paragraphs[1];
  const nodes = originalMenuText(second).nodes;
  if (nodes.length && nodes.map(coordinatorOriginal).join('') === coordinatorFollow) {
    rewriteCoordinatorNodes(nodes, '你可以在控制面板中查看各成员的进展；有任务完成或需要你参与时，我会发布更新。');
    translatedCoordinatorParagraphs.set(second, nodes);
    translated = true;
  } else restoreCoordinatorParagraph(second);
  return translated;
}

function translateKnownSlashDescription(element) {
  if (!element.matches?.('[data-testid="menu-option-description"]') ||
    !element.closest?.('[data-mention-menu]')) return false;
  const row = element.closest?.('[role="option"]');
  const label = row?.querySelector?.('[data-testid="menu-option-label"]');
  if (!label) return false;
  const command = originalMenuText(label).source.trim();
  const expected = slashMenuDescriptions.get(command);
  if (!expected) return false;
  const { nodes, current, source } = originalMenuText(element);
  if (!nodes.length) return false;
  const previous = translatedSlashDescriptions.get(element);
  if (previous?.command === command && previous.rendered === current) {
    for (const node of nodes) node.__zh_patched = true;
    return true;
  }
  const text = source.trim();
  const matches = text === expected ||
    (text.startsWith('…') && text.length >= 20 && expected.includes(text.slice(1)));
  const translated = matches ? phrases.get(expected) : null;
  if (!translated) {
    if (previous) for (const node of nodes) restoreTrackedNode(node);
    translatedSlashDescriptions.delete(element);
    return false;
  }
  const rendered = source.replace(text, () => translated);
  nodes.forEach((node, index) => {
    const value = index === 0 ? rendered : '';
    if (node.nodeValue !== value) writeText(node, value);
    node.__zh_patched = true;
  });
  translatedSlashDescriptions.set(element, { command, rendered });
  return true;
}

// 插件市场搜索会把匹配词拆成高亮 span，重组完整描述后再翻译并保留节点结构以便还原。
function translateHighlightedCardDescription(element) {
  if (!element.matches?.('[data-testid="customization-card"] .text-sm.text-muted-foreground.truncate')) {
    return false;
  }
  const { nodes, source } = originalMenuText(element);
  if (nodes.length <= 1) return false;
  if (!source.trim()) return false;
  const translated = translate(source);
  if (translated === source) return false;
  nodes.forEach((node, index) => {
    const value = index === 0 ? translated : '';
    if (node.nodeValue !== value) writeText(node, value);
    node.__zh_patched = true;
  });
  return true;
}

// 派生横幅的父对话名称由用户提供。通过应用的外层提示定位，
// 也识别已处理过的提示，以便在标题变化后保留新名称。
function isForkSourceButton(element) {
  if (element?.tagName !== 'BUTTON') return false;
  const banner = element.parentElement?.parentElement;
  const current = banner?.getAttribute?.('title');
  const tracked = originals.attrs.get(banner)?.get('title');
  const title = tracked && tracked.zh === current ? tracked.orig : current;
  return title === 'Open side-by-side view';
}

// 更新入口与独立提示共用文案。短标题、更新动作需限定在对应的插件控件。
function translatePluginUpdate(element, value, aria = false) {
  if (!element || !/updat|setup/i.test(value)) return null;
  const id = element.getAttribute?.('data-testid');
  if ((aria && id === 'plugin-updates-trigger') || (!aria && element.closest?.('[role="tooltip"]'))) {
    const available = value.match(/^(\d+) plugin updates? available$/);
    if (available) return '有 ' + available[1] + ' 项插件更新可用';
    const setup = value.match(/^(\d+) auto-updated plugins? needs? setup$/);
    if (setup) return '有 ' + setup[1] + ' 个自动更新的插件需要设置';
    const updated = value.match(/^(\d+) plugins? auto-updated$/);
    if (updated) return updated[1] + ' 个插件已自动更新';
  }
  if (aria) {
    if (id === 'plugin-updates-all-button') {
      const all = value.match(/^Update all (\d+) plugins?$/);
      if (all) return '更新全部 ' + all[1] + ' 个插件';
    }
    const row = element.closest?.('[data-testid="plugin-updates-row"], [data-testid="plugin-auto-updates-row"]');
    const name = row?.getAttribute?.('data-plugin-name');
    if (!name) return null;
    if (value === 'Update ' + name) return '更新 ' + name;
    if (value === 'Updating ' + name) return '正在更新 ' + name;
    if (value === 'Retry updating ' + name) return '重试更新 ' + name;
    if (value === 'Review setup for ' + name) return '审查 ' + name + ' 的设置';
    return null;
  }
  const header = value.match(/^(\d+) updates? available$/);
  if (header && element.closest?.('[data-testid="plugin-updates-popover"]') &&
      !element.closest('[data-plugin-name]')) return '有 ' + header[1] + ' 项更新可用';
  if (element.closest?.('[data-testid="plugin-auto-updates-toggle"]')) {
    const total = value.match(/^(\d+) auto-updated(?: · (\d+) needs? setup)?$/);
    if (total) return '已自动更新 ' + total[1] + ' 个' + (total[2] ? ' · ' + total[2] + ' 个需要设置' : '');
  }
  return null;
}

// 仅在读屏公告中匹配更新结果。插件名与错误详情整体保留，末尾 NBSP 用于重复播报。
function translatePluginAnnouncement(element, value) {
  if (!/updat/i.test(value) || !element?.closest?.('#a11y-live-announcer-polite, #a11y-live-announcer-assertive')) return null;
  const end = value.endsWith('\u00a0') ? '\u00a0' : '';
  const text = end ? value.slice(0, -1) : value;
  const updated = text.match(/^Updated (\d+) plugins?(?:; (\d+) paused to review changes)?$/);
  if (updated) return '已更新 ' + updated[1] + ' 个插件' + (updated[2] ? '，' + updated[2] + ' 个已暂停，等待审查更改' : '') + end;
  const setup = text.match(/^Setup required to finish updating (\d+) plugins?$/);
  if (setup) return '有 ' + setup[1] + ' 个插件需要设置才能完成更新' + end;
  const setupName = text.match(/^Setup required to finish updating (.+)$/);
  if (setupName) return '需要设置才能完成对 ' + setupName[1] + ' 的更新' + end;
  const paused = text.match(/^Updated (.+); paused to review changes$/);
  if (paused) return '已更新 ' + paused[1] + '，已暂停，等待审查更改' + end;
  const failed = text.match(/^(\d+) updates? failed: ([\s\S]+)$/);
  if (failed) return failed[1] + ' 项更新失败：' + failed[2] + end;
  const partial = text.match(/^Updated (\d+) of (\d+), (\d+) failed: ([\s\S]+)$/);
  if (partial) return '已更新 ' + partial[1] + '/' + partial[2] + '，' + partial[3] + ' 项失败：' + partial[4] + end;
  // 单个插件成功更新时可能只播报名称，或附上版本。名称本身也能包含 “ to ”。
  if (text.startsWith('Updated ') && element.closest('#a11y-live-announcer-polite')) {
    const detail = text.slice('Updated '.length);
    let matched = '';
    for (const row of document.querySelectorAll('[data-testid="plugin-updates-row"][data-plugin-name]')) {
      const name = row.getAttribute('data-plugin-name');
      if (!name) continue;
      if (detail === name) return '已更新“' + name + '”' + end;
      if (name.length > matched.length && detail.startsWith(name + ' to ')) matched = name;
    }
    if (matched) return '已将“' + matched + '”更新至 ' + detail.slice(matched.length + ' to '.length) + end;
    // 公告可能晚于更新行卸载，避免将名称中的长词条单独替换。
    return value;
  }
  return null;
}

// 限于自动化卡片和详情按钮。即使名称是 “Settings”，也不能把它当普通菜单项翻译。
function translateAutomationLabel(element, value) {
  const id = element.getAttribute?.('data-testid');
  if (!id || !/^(?:chat-automation-card-enable|(?:sidecar|cloud-trigger)-detail-enable-toggle|cloud-trigger-detail-(?:edit-in-chat|run-now|delete))$/.test(id)) return null;
  if (/^(?:暂停|恢复|启用|删除|在对话中修改|立即运行)“.+”$/.test(value)) return value;
  const action = value.match(/^(Pause|Resume|Enable|Delete) (.+)$/);
  if (action) return ({ Pause: '暂停', Resume: '恢复', Enable: '启用', Delete: '删除' })[action[1]] + '“' + action[2] + '”';
  const edit = value.match(/^Edit (.+) in chat$/);
  if (edit) return '在对话中修改“' + edit[1] + '”';
  const run = value.match(/^Run (.+) now$/);
  return run ? '立即运行“' + run[1] + '”' : null;
}

function translateElement(element) {
  if (shouldSkip(element)) {
    if (isProtectedRenderedContent(element)) restoreTrackedNode(element);
    return;
  }
  if (!isInAntigravityContainer(element)) return;
  // 若应用复用占位节点来展示草稿，先撤销仍留在节点上的占位译文。
  if (element.matches?.(floatingComposerDraftSelector)) {
    for (const child of element.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) restoreTrackedNode(child);
    }
    return;
  }
  translateComposedElement(element);
  translateCoordinatorWelcome(element);
  translateKnownSlashDescription(element);
  translateHighlightedCardDescription(element);
  for (const attr of ['aria-label', 'title', 'placeholder', 'alt']) {
    const value = element.getAttribute?.(attr);
    if (!value) continue;
    const tracked = originals.attrs.get(element)?.get(attr);
    if (tracked && tracked.zh === value) continue;
    if (attr === 'placeholder' && element.matches?.('[data-testid="gemini-api-key-input"]') &&
        value !== 'Enter API key') continue;
    if (attr === 'title' && isForkSourceButton(element)) {
      if (value.startsWith('Open ')) writeAttr(element, attr, '打开：' + value.slice(5));
      continue;
    }
    const translated = applyCustomTranslation(value) ??
      (attr === 'aria-label' ? translatePluginUpdate(element, value, true) ?? translateAutomationLabel(element, value) : null) ??
      translateScopedNavigation(element, value) ??
      (attr === 'aria-label' ? translateAriaLabel(value) : null) ?? translate(value);
    if (translated !== value) writeAttr(element, attr, translated);
  }
}

// 设置搜索的空状态由 React 分为前缀、搜索词、后缀三个文本节点。
// 在每次 characterData 更新时仍需保护搜索词，而非仅在首次扫描时标记节点。
function translateSettingsSearchText(node, value, tracked) {
  const parent = node.parentElement;
  const empty = parent?.closest?.('[data-testid="settings-search-empty"]');
  if (empty) {
    const nodes = empty.childNodes;
    if (nodes?.length === 3 && Array.from(nodes).every(n => n.nodeType === Node.TEXT_NODE) &&
      ['No settings match “', '未找到与“'].includes(nodes[0].nodeValue) &&
      ['”', '”匹配的设置'].includes(nodes[2].nodeValue)) {
      if (node === nodes[0]) return '未找到与“';
      if (node === nodes[2]) return '”匹配的设置';
    }
    if (nodes?.length === 1 && node === nodes[0]) {
      const match = value.match(/^No settings match “([\s\S]*)”$/);
      if (match) return `未找到与“${match[1]}”匹配的设置`;
    }
    // 搜索词以及未知布局均不进入通用词库；还原旧版可能已误译的文本。
    if (tracked?.zh === value) {
      if (nodes?.length === 1 && /^未找到与“[\s\S]*”匹配的设置$/.test(value)) return value;
      return tracked.orig;
    }
    return value;
  }
  // 读屏公告通过共享 polite live region 发出。保留原应用交替追加的 NBSP，
  // 以及完整搜索词，仅处理设置搜索的结果模板。
  if (parent?.closest?.('#a11y-live-announcer-polite')) {
    const trailing = value.endsWith('\u00a0') ? '\u00a0' : '';
    const message = trailing ? value.slice(0, -1) : value;
    if (document.querySelector?.('[data-testid="settings-search-input"]')) {
      const noMatch = message.match(/^No settings match ([\s\S]+)$/);
      if (noMatch) return `未找到与“${noMatch[1]}”匹配的设置${trailing}`;
      const results = message.match(/^(\d+) results?$/);
      if (results) return `${results[1]} 项结果${trailing}`;
      if (/^(?:未找到与“[\s\S]*”匹配的设置|\d+ 项结果)$/.test(message)) return value;
    }
    if (/^(?:已加入 [\s\S]+|已将 [\s\S]+ 添加到边栏|已从边栏隐藏 [\s\S]+)$/.test(message)) return value;
    const joined = message.match(/^Joined ([^\r\n]+)$/);
    if (joined) return `已加入 ${joined[1]}${trailing}`;
    if (!/^Added \d+ (?:team )?agents? to sidebar$/.test(message)) {
      const addedAgent = message.match(/^Added ([^\r\n]+) to sidebar$/);
      if (addedAgent) return `已将 ${addedAgent[1]} 添加到边栏${trailing}`;
    }
    if (!/^Hidden \d+ (?:team )?agents? from sidebar$/.test(message)) {
      const hiddenAgent = message.match(/^Hidden ([^\r\n]+) from sidebar$/);
      if (hiddenAgent) return `已从边栏隐藏 ${hiddenAgent[1]}${trailing}`;
    }
  }
  return null;
}

// 星期缩写和介词只在自动化日程控件内处理。
const scheduleUnits = new Map([
  ['hours', '小时'], ['week', '周'], ['month', '月'], ['Days', '星期'], ['on', '在'],
]);

// “Type” 在筛选/详情中表示类型，在计划提示里是“输入”。
function translateTextValue(node) {
  const value = node.nodeValue || '';
  const tracked = originals.texts.get(node);
  const searchText = translateSettingsSearchText(node, value, tracked);
  if (searchText !== null) return searchText;
  if (tracked && tracked.zh === value) return value;
  const parent = node.parentElement;
  if (parent?.tagName === 'DT' && parent.closest?.('[data-testid="computer-confirmation-card"]')) {
    if (value === 'In') return '位于';
    if (value === 'To') return '收件人';
  }
  if (parent?.matches?.('span.truncate') && isForkSourceButton(parent.parentElement)) {
    return value;
  }
  if (parent?.closest?.('[data-testid="api-keys-section"]')) {
    // API 返回的错误可能含服务端细节，保留原文以便排查。
    if (parent.closest('[data-testid="gemini-api-key-error"]')) return value;
    const suffix = value.match(/^Saved Gemini API key ending in ([\s\S]+)$/);
    if (suffix) return '已保存的 Gemini API 密钥，末尾为 ' + suffix[1];
    if (parent.closest('[data-testid="api-keys-status-badge"]')) {
      const relaunch = value.match(/^Changes take effect after relaunching ([^\r\n]+)\.$/);
      if (relaunch) return '重新启动 ' + relaunch[1] + ' 后更改生效。';
      return value === 'Active' ? '已启用' : value;
    }
    if (value === ' to use Gemini models at API pricing for chats on this computer.') {
      return '，即可在本机对话中按 API 价格使用 Gemini 模型。';
    }
  }
  const customHit = applyCustomTranslation(value);
  if (customHit !== null) return customHit;
  const pluginUpdate = translatePluginUpdate(parent, value) ?? translatePluginAnnouncement(parent, value);
  if (pluginUpdate !== null) return pluginUpdate;
  // 设备 ID 与连接状态在同一文本节点。只翻译固定的时间后缀。
  if (parent?.closest?.('[data-testid^="rc-device-row-"] span.truncate.text-sm.text-muted-foreground')) {
    return value.replace(/(^| · )(Connected (?:just now|\d+ (?:mins?|hrs?) ago))$/, (_m, sep, status) => sep + translate(status));
  }
  if (value.trim() === 'Required') {
    if (parent?.closest?.('[data-testid="schedule-editor-instructions-required"], [data-testid="cloud-trigger-editor-trigger-required"]')) return value.replace('Required', '必填');
    if (parent?.closest?.('[data-testid^="computer-permissions-badge-"]')) return value.replace('Required', '必需');
  }
  if (value.startsWith('Set up ') && parent?.closest?.('[data-testid="declared-permissions-dialog"]')) {
    return '设置 ' + value.slice(7);
  }
  if (parent?.closest?.('[data-testid="automation-schedule-editor"]')) {
    const unit = scheduleUnits.get(value.trim());
    if (unit) return value.replace(value.trim(), unit);
    const day = value.trim().match(/^(\d{1,2})(?:st|nd|rd|th)$/);
    if (day && parent.closest('[data-testid="schedule-day-of-month"]')) return value.replace(day[0], day[1] + ' 日');
    if (/^[SMTWF]$/.test(value.trim())) {
      const label = parent.closest('[aria-label]')?.getAttribute?.('aria-label');
      const weekday = label ? (matchExactPhrase(label) ?? label) : '';
      if (/^星期[一二三四五六日]$/.test(weekday)) return value.replace(value.trim(), weekday.at(-1));
    }
  }
  if (value.trim() === 'in the same conversation' &&
      node.parentElement?.closest?.('[data-testid="automation-settings"]')) {
    return value.replace('in the same conversation', '在同一对话中运行');
  }
  // 流程卡片将模型名称与设备、对话模式拼在一起，只替换固定后缀。
  if (node.parentElement?.closest?.('[data-testid="automation-model-value"]')) {
    const suffix = ' · This computer · Same conversation';
    if (value.endsWith(suffix) && value.length > suffix.length) {
      return value.slice(0, -suffix.length) + ' · 此计算机 · 同一对话';
    }
  }
  // 浮动输入条的占位和计数后缀都有明确的 DOM 上下文，避免翻译草稿或其他同名控件。
  if (value.trim() === 'Ask anything' && node.parentElement?.matches?.('[data-testid="aux-pane-floating-composer-trigger"] > span.opacity-60')) {
    return value.replace('Ask anything', '想问什么都可以');
  }
  if (/^Comments?$/.test(value.trim()) && node.parentElement?.closest?.('[data-testid="aux-pane-floating-composer-comment-badge"]')) {
    return value.replace(/Comments?/, '条评论');
  }
  if (value.trim() === 'Attached' && node.parentElement?.closest?.('[data-testid="aux-pane-floating-composer-attachment-badge"]')) {
    return value.replace('Attached', '个附件');
  }
  // 额度条里的数字与固定后缀是两个文本节点。React 刷新额度时只更新数字，
  // 因此仅翻译后缀，保持数字由应用管理，避免丢失百分号和说明（#47）。
  if (value.trim() === '% left') {
    const prev = node.previousSibling;
    const num = prev && prev.nodeType === Node.TEXT_NODE ? (prev.nodeValue || '').trim() : '';
    if (/^\d+(?:\.\d+)?$/.test(num)) {
      return value.replace('% left', '% 可用');
    }
  }
  if (value.trim() === 'Type' && node.parentElement?.closest('[data-testid="plan-command-fyi-alert"]')) {
    return value.replace('Type', '输入');
  }
  if (value.trim() === 'Next' && node.parentElement?.nextElementSibling?.matches('[data-testid="automation-next-run"]')) {
    return value.replace('Next', '下次');
  }
  // 模型选择器与选项行中的 “New” 徽标表示新模型/新功能，而非“新建”操作按钮。
  if (value.trim() === 'New' &&
    (node.parentElement?.closest('[data-testid="model-selector-panel"] .bg-secondary.rounded-full') ||
      node.parentElement?.closest('[role="menuitem"], [role="option"]'))) {
    return value.replace('New', '新');
  }
  if (value.trim() === 'Added' && node.parentElement?.closest('[data-testid="plugin-detail-added-badge"]')) {
    return value.replace('Added', '已添加');
  }
  if (parent?.closest?.('[data-testid^="project-invite-row-"]') && parent.childNodes?.length === 2 &&
      parent.childNodes[0]?.nodeType === Node.TEXT_NODE) {
    if (node === parent.childNodes[0] && (value === 'Invited by @' || value === '邀请人：@')) return '邀请人：@';
    if (node === parent.childNodes[1] && ['Invited by @', '邀请人：@'].includes(parent.childNodes[0].nodeValue)) return value;
  }
  if (value === ' new' && parent?.closest?.('[data-testid="new-team-agents-pill"]')) {
    return ' 个新智能体';
  }
  if (value.trim() === 'available' && parent?.closest?.('[data-testid="banked-resets-count"]')) {
    return value.replace('available', '次可用');
  }
  const resetRowLeft = value.trim().match(/^(\d+) left$/);
  if (resetRowLeft && parent?.closest?.('[data-testid^="banked-reset-row-"]')) {
    return value.replace(value.trim(), () => `剩余 ${resetRowLeft[1]} 次`);
  }
  if (value.trim() === 'Extra' && !englishLabels &&
      parent?.closest?.('[data-testid*="model-selector"], [data-effort]')) {
    return value.replace('Extra', '极高');
  }
  if (value.trim() === 'now' && parent?.closest?.('.agy-row-status')) {
    return value.replace('now', '刚刚');
  }
  if (parent?.tagName === 'BUTTON' && /^Show \d+ More$/.test(value.trim()) &&
      parent.closest?.('[data-testid="conversation-list-sidebar"]')) {
    return value.replace(/Show (\d+) More/, '再显示 $1 项');
  }
  const navigation = node.parentElement ? translateScopedNavigation(node.parentElement, value) : null;
  if (navigation !== null) return navigation;
  return translate(value);
}

  function translateNode(root) {
    if (!root) return;
    if (shouldSkipSubtree(root)) {
      if (!isProtectedRenderedContent(root)) return;
      restoreTrackedNode(root);
      // 正文容器可能在挂载后取得身份，继续遍历并还原已有误译。
      if (root.nodeType === Node.TEXT_NODE) return;
    }
    if (root.nodeType === Node.TEXT_NODE) {
      if (shouldSkip(root)) return;
      if (!isInAntigravityContainer(root)) return;
      if (root.__zh_patched) return;
      const val = root.nodeValue || '';
      const translated = translateTextValue(root);
      if (translated !== val) writeText(root, translated);
      root.__zh_patched = true;
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE) return;
    if (root.nodeType === Node.ELEMENT_NODE) {
      if (!root.__zh_patched && !shouldSkip(root)) {
        // 节点可能先被插入、后被 React/Vue 补上容器 class。未处于目标容器时
        // 不能标记为已处理，否则后续容器就绪后不会再翻译它的子树。
        if (isInAntigravityContainer(root)) {
          translateElement(root);
          root.__zh_patched = true;
        }
      }
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (shouldSkip(node)) {
        if (isProtectedRenderedContent(node)) restoreTrackedNode(node);
        continue;
      }
      if (node.__zh_patched) continue;
      if (node.nodeType === Node.TEXT_NODE) {
        if (!isInAntigravityContainer(node)) continue;
        const val = node.nodeValue || '';
        const translated = translateTextValue(node);
        if (translated !== val) writeText(node, translated);
        node.__zh_patched = true;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        if (!isInAntigravityContainer(node)) continue;
        translateElement(node);
        node.__zh_patched = true;
      }
    }
  }

  // 把同一轮内的多个变更批次去重并累积到一个定时器，避免每个 MutationObserver 回调各建一个 timer。
  function createFlushScheduler(flush) {
    let timer = null;
    let nodes = new Set();
    let elements = new Set();
    const cancel = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      nodes = new Set();
      elements = new Set();
    };
    const schedule = (newNodes, newElements) => {
      for (const node of newNodes) nodes.add(node);
      for (const element of newElements) elements.add(element);
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        const batchNodes = [...nodes];
        const batchElements = [...elements];
        nodes = new Set();
        elements = new Set();
        flush(batchNodes, batchElements);
      }, 0);
    };
    return { schedule, cancel };
  }

  function applyChinese(resetMarks) {
    if (originals.docLang === null) originals.docLang = document.documentElement.lang || '';
    document.documentElement.lang = 'zh-CN';
    if (resetMarks) {
      // 更新规则时恢复旧版误译的名称，再跳过这些节点。
      restoreProtectedCustomizationNames();
      const stale = document.createTreeWalker(document, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      for (let node = stale.nextNode(); node; node = stale.nextNode()) node.__zh_patched = false;
    }
    translateNode(document);
  }

  function setLang(next, persist = true) {
    next = next === 'en' ? 'en' : 'zh';
    if (cancelled || next === lang) return;
    lang = next;
    if (persist) savePref(LANG_KEY, next);
    if (next === 'en') {
      flushScheduler?.cancel();
      restoreIdeNlsMessages();
      restoreOriginals();
      if (originals.docLang !== null) document.documentElement.lang = originals.docLang;
    } else {
      applyIdeNlsMessages();
      applyChinese(true);
    }
    updateToggleUI();
    broadcastPreferenceState();
    // 原生 i18n 语言包仅在页面加载时决定，切换中/英文后自动刷新以立即切换官方文案
    if (window.__antigravityHansNativeI18nInstalled === true && typeof window.location?.reload === 'function') {
      window.location.reload();
    }
  }

  // 开关「选项名保留英文」预设；中文状态下先还原再按新规则重译，英文状态下仅记录偏好
  function setEnglishLabels(next, persist = true) {
    next = !!next;
    if (cancelled || next === englishLabels) return;
    englishLabels = next;
    if (persist) savePref(ENGLISH_LABELS_KEY, next ? '1' : '0');
    if (lang === 'zh') {
      flushScheduler?.cancel();
      restoreOriginals();
      applyChinese(true);
    }
    updateToggleUI();
    broadcastPreferenceState();
  }

  // IDE 智能体面板的注入路由（与主进程、桥接注入白名单一致），用于识别需要跟随工作台语言偏好的子帧。
  const ideAgentStaticRoutes = new Set([
    '/', '/settings-standalone', '/terminal-standalone', '/history', '/multi', '/new-project', '/artifact',
  ]);
  const ideAgentDynamicRouteRe = /^(?:\/c\/[A-Za-z0-9_-]+|\/forked\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+|\/view\/[A-Za-z0-9_-]+|\/battle\/[A-Za-z0-9_-]+|\/sidecars\/(?:triggers\/)?[A-Za-z0-9._-]+|\/customizations(?:\/browse|\/(?:plugins|sidecars)\/[A-Za-z0-9._-]+|\/marketplaces\/[A-Za-z0-9._-]+\/(?:plugins|skills|bundles)\/[A-Za-z0-9._-]+)?)$/;

  function isIdeAgentRoute(pathname) {
    if (ideAgentStaticRoutes.has(pathname)) return true;
    return !pathname.includes('..') && ideAgentDynamicRouteRe.test(pathname);
  }

  // IDE 的智能体 iframe 与工作台属于不同来源，不能依赖跨来源 storage 事件。
  // 父窗口只响应本机 iframe 的状态请求；子页面只接受来自顶层窗口的状态。
  const preferencePeers = new Map();
  const preferenceRequest = 'antigravity-hans-preferences-request';
  const preferenceState = 'antigravity-hans-preferences-state';
  function sendPreferenceState(peer, origin) {
    try {
      if (peer.closed) { preferencePeers.delete(peer); return; }
      peer.postMessage({ type: preferenceState, lang, englishLabels }, origin);
    }
    catch (_e) { preferencePeers.delete(peer); }
  }
  function broadcastPreferenceState() {
    for (const [peer, origin] of preferencePeers) sendPreferenceState(peer, origin);
  }
  function startPreferenceSync() {
    let topWindow;
    try { topWindow = window.top; } catch (_e) { /* unavailable in restricted frames */ }
    const isFrame = !!topWindow && topWindow !== window;
    const isWorkbench = !isFrame && /\/(?:workbench|workbench-jetski-agent)\.html$/.test(window.location?.pathname || '');
    const isAgentFrame = isFrame && window.location?.protocol === 'http:' &&
      window.location?.hostname === '127.0.0.1' && isIdeAgentRoute(window.location?.pathname || '');
    const onStorage = (e) => {
      if (e.key === LANG_KEY) setLang(e.newValue, false);
      else if (e.key === ENGLISH_LABELS_KEY) setEnglishLabels(e.newValue === '1', false);
      else if (e.key === ENTRY_POS_KEY) setEntryPos(e.newValue, false);
    };
    const onMessage = (e) => {
      const data = e.data;
      if (!data || typeof data !== 'object') return;
      if (isAgentFrame && e.source === topWindow &&
        (e.origin === 'vscode-file://vscode-app' || e.origin === 'null') && data.type === preferenceState &&
        (data.lang === 'en' || data.lang === 'zh') && typeof data.englishLabels === 'boolean') {
        setLang(data.lang, false);
        setEnglishLabels(data.englishLabels, false);
      } else if (!isFrame && data.type === preferenceRequest && e.source &&
        ((isWorkbench && isValidLoopbackOrigin(e.origin)) ||
          /^plugin:\/\/swarm--swarm_board-[a-z0-9]{1,16}$/i.test(e.origin))) {
        for (const peer of preferencePeers.keys()) {
          try { if (peer.closed) preferencePeers.delete(peer); } catch (_e) { preferencePeers.delete(peer); }
        }
        if (preferencePeers.size < 100 || preferencePeers.has(e.source)) {
          preferencePeers.set(e.source, e.origin);
          sendPreferenceState(e.source, e.origin);
        }
      }
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('message', onMessage);
    let timer = null;
    if (isAgentFrame) {
      const requestState = () => {
        try { topWindow.postMessage({ type: preferenceRequest }, '*'); } catch (_e) { /* parent unavailable */ }
      };
      requestState();
      // 重发请求以覆盖父窗口稍后注入或重载的情况。
      timer = setInterval(requestState, 3000);
    }
    removePreferenceSync = () => {
      if (timer !== null) clearInterval(timer);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('message', onMessage);
      preferencePeers.clear();
    };
  }

  function isValidLoopbackOrigin(origin) {
    const match = typeof origin === 'string' && origin.match(/^http:\/\/127\.0\.0\.1:(\d{1,5})$/);
    if (!match) return false;
    const port = Number(match[1]);
    return port >= 1 && port <= 65535;
  }

  // ===== 受控本机桥接（仅发起预定义操作，不传任意命令/路径/URL） =====
  const pendingBridgeCalls = new Map();
  let bridgeCallSeq = 0;

  function resolveBridgeCall(id, result) {
    const entry = pendingBridgeCalls.get(id);
    if (!entry) return;
    pendingBridgeCalls.delete(id);
    clearTimeout(entry.timer);
    entry.resolve(result || { ok: false, error: '空响应' });
  }
  window.__antigravityHansBridgeResolve = resolveBridgeCall;

  function hasBridge() {
    return typeof window.__antigravityHansBridge === 'function';
  }

  // 页面重新导航后 binding 仍在，但初始化标志会丢失；用一次探测恢复模式与版本。
  let bridgeProbed = false;
  async function probeBridge() {
    if (window.__antigravityHansBridgeAvailable === true || bridgeProbed || cancelled || !hasBridge()) return;
    bridgeProbed = true;
    const res = await callBridge('getStatus', 2000);
    if (cancelled) return;
    if (res.ok) {
      window.__antigravityHansBridgeAvailable = true;
      if (res.version) window.__antigravityHansVersion = res.version;
      if (!window.__antigravityHansEntryPos && res.entryPosition) window.__antigravityHansEntryPos = res.entryPosition;
      syncBridgeEntryChoice();
      updateToggleUI();
    } else {
      bridgeProbed = false;
    }
  }

  function callBridge(action, timeoutMs = 10000) {
    if (!hasBridge()) {
      return Promise.resolve({ ok: false, staticMode: true, error: '当前处于静态补丁模式或未连接后台 Hans 进程' });
    }
    const id = 'hans_' + (++bridgeCallSeq) + '_' + Date.now();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingBridgeCalls.delete(id);
        resolve({ ok: false, error: '本机响应超时，请确认 Hans 进程仍在运行' });
      }, timeoutMs);
      pendingBridgeCalls.set(id, { resolve, timer });
      try {
        window.__antigravityHansBridge(JSON.stringify({ id, action }));
      } catch (err) {
        clearTimeout(timer);
        pendingBridgeCalls.delete(id);
        resolve({ ok: false, error: String(err?.message || err || '调用本机桥接失败') });
      }
    });
  }

  function exitAndRestore() {
    flushScheduler?.cancel();
    restoreIdeNlsMessages();
    restoreOriginals();
    if (originals.docLang !== null) document.documentElement.lang = originals.docLang;
    window.__antigravityZhPatchCleanup?.();
    window.__antigravityZhPatchInstalled = false;
    delete window.__antigravityZhPatchFingerprint;
  }

  // Material Symbols Outlined (wght=300, opsz=24, Apache-2.0)，与 Antigravity 原生图标同源同线宽。
  const HANS_SVG_NS = 'http://www.w3.org/2000/svg';
  const HANS_ICON_TRANSLATE = 'm476-100 178.15-460h62.46l178.16 460h-63.62l-45.3-122H584.92l-45.31 122H476ZM160.38-217.69l-42.15-42.16 198.92-199.3q-34.61-35-65.8-83.08Q220.15-590.31 200-640h63.61q17.31 36.31 42.12 72.62 24.81 36.3 53.58 66.07 42.61-43 80.61-104.42T493.62-720H67.69v-60H330v-64.61h60V-780h262.31v60h-97.93q-19.46 67.38-62.03 140.88-42.58 73.5-90.89 121.2l98.69 101.07-22.69 61.62-118.15-121.16-198.93 198.7Zm443.77-57.39h162.46l-81.23-218.23-81.23 218.23Z';
  const HANS_ICON_CHECK = 'M382-253.85 168.62-467.23 211.38-510 382-339.38 748.62-706l42.76 42.77L382-253.85Z';
  const HANS_ICON_CLOSE = 'M256-213.85 213.85-256l224-224-224-224L256-746.15l224 224 224-224L746.15-704l-224 224 224 224L704-213.85l-224-224-224 224Z';

  function createHansIcon(pathData, size = 18) {
    const svg = typeof document.createElementNS === 'function'
      ? document.createElementNS(HANS_SVG_NS, 'svg')
      : document.createElement('svg');
    svg.setAttribute('viewBox', '0 -960 960 960');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    Object.assign(svg.style, { display: 'block', flexShrink: '0', pointerEvents: 'none' });
    const path = typeof document.createElementNS === 'function'
      ? document.createElementNS(HANS_SVG_NS, 'path')
      : document.createElement('path');
    path.setAttribute('d', pathData);
    svg.appendChild(path);
    return svg;
  }

  const hansThemeCSS = `
    @keyframes agyHansMenuIn {
      from { opacity: 0; transform: translateY(-3px) scale(0.985); }
      to { opacity: 1; transform: none; }
    }
    @keyframes agyHansModalIn {
      from { opacity: 0; transform: translateY(4px) scale(0.985); }
      to { opacity: 1; transform: none; }
    }
    @keyframes agyHansTooltipIn {
      from { opacity: 0; transform: translateY(-2px); }
      to { opacity: 1; transform: none; }
    }
    [data-agy-hans-ui] {
      color-scheme: light dark;
      --hans-surface: var(--vscode-menu-background, var(--card, var(--background, light-dark(#fff, #202124))));
      --hans-text: var(--vscode-menu-foreground, var(--foreground, light-dark(#17171a, #e8eaed)));
      --hans-secondary-text: var(--vscode-icon-foreground, var(--secondary-foreground, var(--hans-text)));
      --hans-icon: var(--vscode-icon-foreground, var(--secondary-foreground, var(--hans-muted)));
      --hans-muted: var(--vscode-descriptionForeground, var(--muted-foreground, light-dark(#5f6368, #9aa0a6)));
      --hans-border: var(--vscode-menu-border, var(--border, light-dark(#e2e3e8, #3c4043)));
      --hans-hover: var(--vscode-list-hoverBackground, var(--secondary, light-dark(#eeeef1, #35363a)));
      --hans-primary: var(--vscode-button-background, var(--primary, light-dark(#1a73e8, #a8c7fa)));
      --hans-primary-fg: var(--vscode-button-foreground, var(--primary-foreground, light-dark(#ffffff, #17171a)));
      --hans-focus: var(--vscode-focusBorder, var(--ring, var(--link, light-dark(#1a73e8, #a8c7fa))));
      --hans-selected: var(--vscode-textLink-foreground, var(--link, light-dark(#1a73e8, #a8c7fa)));
      --hans-danger: var(--vscode-errorForeground, var(--error, light-dark(#d93025, #f28b82)));
      --hans-success: var(--success, light-dark(#188038, #81c995));
      --hans-warning: var(--warning, light-dark(#b06000, #fdd663));
      --hans-switch-off: light-dark(rgba(0, 0, 0, 0.16), rgba(255, 255, 255, 0.2));
      --hans-switch-thumb: #ffffff;
      --hans-shadow: 0 6px 20px -4px rgba(0, 0, 0, 0.14), 0 2px 6px -1px rgba(0, 0, 0, 0.06);
      --hans-modal-shadow: 0 18px 48px -8px rgba(0, 0, 0, 0.22), 0 4px 12px -2px rgba(0, 0, 0, 0.08);
      --hans-tooltip-shadow: 0 4px 12px -2px rgba(0, 0, 0, 0.12), 0 1px 3px rgba(0, 0, 0, 0.06);
    }
    [data-agy-hans-ui][data-agy-hans-scheme="dark"],
    .theme-dark [data-agy-hans-ui], .vs-dark [data-agy-hans-ui], .hc-black [data-agy-hans-ui] {
      color-scheme: dark;
      --hans-switch-off: rgba(255, 255, 255, 0.2);
      --hans-shadow: 0 10px 28px -4px rgba(0, 0, 0, 0.48), 0 2px 8px -2px rgba(0, 0, 0, 0.28);
      --hans-modal-shadow: 0 20px 52px -8px rgba(0, 0, 0, 0.62), 0 4px 14px -2px rgba(0, 0, 0, 0.36);
      --hans-tooltip-shadow: 0 6px 16px -2px rgba(0, 0, 0, 0.45), 0 2px 4px rgba(0, 0, 0, 0.25);
    }
    [data-agy-hans-ui][data-agy-hans-scheme="light"],
    .theme-light [data-agy-hans-ui], .vs [data-agy-hans-ui], .hc-light [data-agy-hans-ui] {
      color-scheme: light;
    }
    [data-hans-titlebar] {
      background: transparent;
      color: var(--agy-hans-fg, var(--hans-icon));
      transition: background-color 150ms ease, color 150ms ease;
    }
    [data-hans-titlebar]:hover,
    [data-hans-titlebar][aria-expanded="true"],
    [data-agy-hans-titlebar]:hover,
    [data-agy-hans-titlebar][aria-expanded="true"] {
      background-color: var(--agy-hans-hover-bg, var(--hans-hover)) !important;
      color: var(--agy-hans-hover-fg, var(--hans-text)) !important;
    }
    [data-agy-hans-ui][role="menu"] {
      animation: agyHansMenuIn 120ms cubic-bezier(0.16, 1, 0.3, 1);
    }
    [data-agy-hans-ui] [role="dialog"] {
      animation: agyHansModalIn 140ms cubic-bezier(0.16, 1, 0.3, 1);
    }
    [data-agy-hans-ui][role="tooltip"] {
      animation: agyHansTooltipIn 100ms ease-out;
    }
    [data-agy-hans-ui] [data-hans-menu-row] {
      color: var(--hans-secondary-text);
      transition: background-color 120ms ease, color 120ms ease;
    }
    [data-agy-hans-ui] [data-hans-menu-row]:hover,
    [data-agy-hans-ui] [data-hans-menu-row]:focus-visible {
      background: var(--hans-hover);
      color: var(--hans-text);
    }
    [data-agy-hans-ui] [data-hans-menu-row][aria-checked="true"] {
      color: var(--hans-text);
    }
    [data-agy-hans-ui] [role="menuitemradio"][aria-checked="true"] {
      font-weight: 500;
    }
    [data-agy-hans-ui] [data-hans-menu-row][data-hans-danger="true"] {
      color: var(--hans-danger);
    }
    [data-agy-hans-ui] [data-hans-menu-row][data-hans-danger="true"]:hover,
    [data-agy-hans-ui] [data-hans-menu-row][data-hans-danger="true"]:focus-visible {
      background: color-mix(in srgb, var(--hans-danger) 12%, transparent);
      color: var(--hans-danger);
    }
    [data-agy-hans-ui] [data-hans-switch] {
      width: 28px;
      height: 16px;
      border-radius: 999px;
      padding: 2px;
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      flex: 0 0 28px;
      background: var(--hans-switch-off);
      transition: background-color 150ms ease;
    }
    [data-agy-hans-ui] [data-hans-switch][data-checked="true"] {
      background: var(--hans-selected);
    }
    [data-agy-hans-ui] [data-hans-switch-thumb] {
      width: 12px;
      height: 12px;
      border-radius: 50%;
      background: var(--hans-switch-thumb);
      box-shadow: 0 1px 2px rgba(0, 0, 0, 0.24);
      transition: transform 150ms cubic-bezier(0.16, 1, 0.3, 1);
    }
    [data-agy-hans-ui] [data-hans-switch][data-checked="true"] [data-hans-switch-thumb] {
      transform: translateX(12px);
      background: var(--hans-primary-fg);
    }
    [data-agy-hans-ui] [data-hans-close] {
      transition: background-color 140ms ease, color 140ms ease;
    }
    [data-agy-hans-ui] [data-hans-close]:hover {
      background: var(--hans-hover);
      color: var(--hans-text);
    }
    [data-agy-hans-ui] [data-hans-btn] {
      transition: background-color 140ms ease, color 140ms ease, opacity 140ms ease, border-color 140ms ease;
    }
    [data-agy-hans-ui] [data-hans-btn="primary"]:hover:not(:disabled) {
      opacity: 0.88;
    }
    [data-agy-hans-ui] [data-hans-btn="secondary"]:hover:not(:disabled) {
      background: var(--hans-hover);
      color: var(--hans-text);
    }
    [data-agy-hans-ui] [data-hans-btn="danger"]:hover:not(:disabled) {
      background: color-mix(in srgb, var(--hans-danger) 18%, transparent);
    }
    [data-agy-hans-ui] [data-hans-menu-row]:focus-visible,
    button[data-agy-hans-ui]:focus-visible,
    [data-agy-hans-ui] button:focus-visible {
      outline: 1.5px solid var(--hans-focus);
      outline-offset: -1.5px;
    }
    @media (prefers-reduced-motion: reduce) {
      [data-agy-hans-ui],
      [data-agy-hans-ui] * {
        animation: none !important;
        transition: none !important;
      }
    }
  `;

  function ensureHansTheme() {
    if (hansThemeStyle?.isConnected || !document.head) return;
    hansThemeStyle = document.createElement('style');
    hansThemeStyle.setAttribute('data-agy-hans-ui', '');
    hansThemeStyle.textContent = hansThemeCSS;
    document.head.appendChild(hansThemeStyle);
  }

  // IDE 的主题变量只定义在 .monaco-workbench 作用域内，挂在 body 上的浮层取不到，这里显式复制到浮层节点。
  const hansThemeTokens = [
    '--vscode-menu-background', '--vscode-menu-foreground', '--vscode-descriptionForeground',
    '--vscode-menu-border', '--vscode-list-hoverBackground', '--vscode-focusBorder',
    '--vscode-textLink-foreground', '--vscode-errorForeground', '--vscode-icon-foreground',
    '--vscode-button-background', '--vscode-button-foreground', '--vscode-toolbar-hoverBackground',
  ];
  const hansThemePalette = {
    light: {
      surface: '#ffffff', text: '#17171a', 'secondary-text': '#4b4b55', icon: '#4b4b55', muted: '#5f6368',
      border: '#e2e3e8', hover: '#eeeef1', primary: '#1a73e8', 'primary-fg': '#ffffff',
      focus: '#1555ad', selected: '#174f9e', danger: '#a32118', success: '#176237', warning: '#794900',
    },
    dark: {
      surface: '#202124', text: '#e8eaed', 'secondary-text': '#c4c7c5', icon: '#c4c7c5', muted: '#9aa0a6',
      border: '#3c4043', hover: '#35363a', primary: '#a8c7fa', 'primary-fg': '#17171a',
      focus: '#a8c7fa', selected: '#a8c7fa', danger: '#f28b82', success: '#81c995', warning: '#fdd663',
    },
  };
  function applyHansThemeTokens(el) {
    if (!el?.style) return;
    const scheme = detectHansColorScheme();
    if (scheme) {
      el.style.colorScheme = scheme;
      el.setAttribute?.('data-agy-hans-scheme', scheme);
    }
    const root = typeof document.querySelector === 'function' ? document.querySelector('.monaco-workbench') : null;
    if (root && typeof getComputedStyle === 'function' && typeof getComputedStyle(root).getPropertyValue === 'function') {
      const computed = getComputedStyle(root);
      let hasSurface = false;
      for (const name of hansThemeTokens) {
        const value = computed.getPropertyValue(name).trim();
        if (!value) continue;
        el.style.setProperty(name, value);
        if (name === '--vscode-menu-background') hasSurface = true;
      }
      if (hasSurface) return;
    }
    // Antigravity 桌面版在 :root / body 暴露原生主题变量（--background / --card / --secondary 等），
    // 直接继承可自动跟随官方浅深色与自定义配色，无需写死内置调色板。
    if (typeof getComputedStyle === 'function') {
      for (const hostEl of [document.documentElement, document.body]) {
        if (!hostEl) continue;
        const computed = getComputedStyle(hostEl);
        const hostBg = typeof computed?.getPropertyValue === 'function'
          ? computed.getPropertyValue('--background').trim()
          : '';
        if (hostBg) return;
      }
    }
    const palette = hansThemePalette[scheme] || hansThemePalette.light;
    for (const [key, value] of Object.entries(palette)) el.style.setProperty(`--hans-${key}`, value);
  }

  // 宿主未暴露 VS Code 主题变量时用内置调色板，避免 light-dark() 按系统偏好猜错亮暗。
  function detectHansColorScheme() {
    const kind = String(document.documentElement?.dataset?.vscodeThemeKind || '');
    if (kind.includes('dark')) return 'dark';
    if (kind.includes('light')) return 'light';
    const probes = [
      typeof document.querySelector === 'function' ? document.querySelector('.monaco-workbench') : null,
      document.body,
      document.documentElement,
    ];
    for (const probe of probes) {
      const classes = probe?.classList;
      if (!classes || typeof classes.contains !== 'function') continue;
      if (['vscode-dark', 'vs-dark', 'theme-dark', 'hc-black', 'dark'].some((name) => classes.contains(name))) return 'dark';
      if (['vscode-light', 'vs', 'theme-light', 'hc-light', 'light'].some((name) => classes.contains(name))) return 'light';
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)')?.matches ? 'dark' : 'light';
    }
    return null;
  }

  function showTransientToast(message) {
    if (!document.body) return;
    ensureHansTheme();
    const toast = document.createElement('div');
    toast.setAttribute('data-agy-hans-ui', '');
    toast.setAttribute('role', 'status');
    applyHansThemeTokens(toast);
    toast.textContent = message;
    Object.assign(toast.style, {
      position: 'fixed', right: '16px', bottom: '16px', zIndex: '2147483647',
      maxWidth: '340px', padding: '10px 14px', borderRadius: '10px',
      background: 'var(--hans-surface)', color: 'var(--hans-text)',
      border: '1px solid var(--hans-border)', boxShadow: 'var(--hans-shadow)',
      fontSize: '12px', lineHeight: '1.5', fontFamily: 'inherit',
    });
    toast.style.setProperty('-webkit-app-region', 'no-drag');
    document.body.appendChild(toast);
    setTimeout(() => {
      toast.remove();
      if (cancelled && !document.querySelector('[data-agy-hans-ui][role="status"]')) hansThemeStyle?.remove();
    }, 4500);
  }

  // ===== 双入口（标题栏原生翻译图标 / 由 nokiy 在 PR #17 贡献的可拖动「中 / EN」悬浮圆钮）与共用菜单 =====
  let toggleButton = null;
  let titlebarButton = null;
  let mountedTitlebar = null;
  let titlebarResizeObserver = null;
  let entrySyncTimer = null;
  let activeEntryMode = null; // 'titlebar' | 'floating' | null
  let activeAnchorMode = null; // 'desktop-nav' | 'desktop' | 'ide' | null
  let activeMenuAlign = 'end'; // 'start' | 'end'
  let fallbackActive = false;
  let optionsMenu = null;
  let refreshMenu = null;
  let activeTriggerEl = null;
  let hansTooltip = null;
  let tooltipTimer = null;
  let tooltipTarget = null;
  let modalOverlay = null;
  let removeFloatingEntry = null;
  let removeTitlebarEntry = null;
  let pendingEntryChoice = null;
  let savingEntryChoice = false;

  function hideHansTooltip() {
    if (tooltipTimer !== null) {
      clearTimeout(tooltipTimer);
      tooltipTimer = null;
    }
    if (tooltipTarget?.getAttribute?.('aria-describedby') === 'agy-hans-tooltip') {
      tooltipTarget.removeAttribute('aria-describedby');
    }
    tooltipTarget = null;
    hansTooltip?.remove();
    hansTooltip = null;
  }

  function populateHansTooltip(tipEl) {
    tipEl.textContent = '';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = '汉化选项';
    const langSpan = document.createElement('span');
    langSpan.textContent = lang === 'zh' ? '中文' : 'English';
    Object.assign(langSpan.style, { marginLeft: '6px', opacity: '0.55' });
    tipEl.append(titleSpan, langSpan);
  }

  function showHansTooltip(btn) {
    if (cancelled || optionsMenu || !btn || !btn.isConnected || !document.body) return;
    hideHansTooltip();
    const tip = document.createElement('div');
    tip.id = 'agy-hans-tooltip';
    tip.setAttribute('data-agy-hans-ui', '');
    tip.setAttribute('role', 'tooltip');
    applyHansThemeTokens(tip);
    populateHansTooltip(tip);
    Object.assign(tip.style, {
      position: 'fixed', zIndex: '2147483647', pointerEvents: 'none', userSelect: 'none',
      whiteSpace: 'nowrap', padding: '4px 8px', borderRadius: '6px',
      background: 'var(--hans-surface)', color: 'var(--hans-secondary-text)',
      border: '1px solid var(--hans-border)', boxShadow: 'var(--hans-tooltip-shadow)',
      fontSize: '12px', fontWeight: '400', lineHeight: '1.4', fontFamily: 'inherit',
    });
    document.body.appendChild(tip);
    const b = btn.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    const left = Math.max(6, Math.min(b.left + (b.width - t.width) / 2, Math.max(6, vw - t.width - 6)));
    let top = b.bottom + 6;
    if (vh > 0 && top + t.height > vh - 6) top = Math.max(6, b.top - t.height - 6);
    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(top) + 'px';
    btn.setAttribute('aria-describedby', tip.id);
    hansTooltip = tip;
    tooltipTarget = btn;
  }

  function scheduleHansTooltip(btn, delayMs = 300) {
    hideHansTooltip();
    if (cancelled || optionsMenu || !btn || !btn.isConnected) return;
    tooltipTimer = setTimeout(() => {
      tooltipTimer = null;
      showHansTooltip(btn);
    }, delayMs);
  }

  async function saveEntryChoice() {
    if (savingEntryChoice || !hasBridge()) return;
    savingEntryChoice = true;
    try {
      while (!cancelled && hasBridge() && pendingEntryChoice) {
        const choice = pendingEntryChoice;
        const result = await callBridge(choice === 'floating' ? 'setEntryFloating' : 'setEntryTitlebar');
        if (result.ok) window.__antigravityHansEntryPos = choice;
        if (pendingEntryChoice !== choice) continue;
        if (result.ok) pendingEntryChoice = null;
        else if (!cancelled) showTransientToast('本次已切换，入口位置未保存。可重新选择以重试。');
        break;
      }
    } finally {
      savingEntryChoice = false;
    }
  }

  function syncBridgeEntryChoice() {
    if (pendingEntryChoice) {
      void saveEntryChoice();
      return;
    }
    const storedChoice = readEntryPos(window.__antigravityHansEntryPos);
    if (storedChoice) {
      if (entryPos !== storedChoice) setEntryPos(storedChoice, false);
    } else if (window.__antigravityHansEntryPos === '') {
      pendingEntryChoice = readEntryPos(loadPref(ENTRY_POS_KEY));
      void saveEntryChoice();
    }
  }

  function setEntryPos(next, persist = true) {
    if (cancelled) return;
    entryPos = readEntryPos(next) ?? 'titlebar';
    if (persist) {
      savePref(ENTRY_POS_KEY, entryPos);
      pendingEntryChoice = entryPos;
      void saveEntryChoice();
    }
    const restoreFocus = optionsMenu?.contains(document.activeElement);
    if (optionsMenu) closeOptionsMenu();
    syncEntryUI();
    if (restoreFocus) currentTriggerButton()?.focus?.({ preventScroll: true });
  }

  function currentTriggerButton() {
    return activeEntryMode === 'titlebar' ? titlebarButton : toggleButton;
  }

  function updateToggleUI() {
    refreshMenu?.();
    if (hansTooltip?.isConnected) {
      applyHansThemeTokens(hansTooltip);
      populateHansTooltip(hansTooltip);
    }
    if (toggleButton) {
      applyHansThemeTokens(toggleButton);
      // 按钮与菜单都显示当前语言，提示说明下一次单击的操作。
      const label = lang === 'zh' ? '中' : 'EN';
      if (toggleButton.textContent !== label) toggleButton.textContent = label;
      const tip = (lang === 'zh' ? '当前语言：中文，单击切换为 English' : '当前语言：English，单击切换为中文') + '；双击或右键打开选项（Antigravity-Hans）';
      if (toggleButton.title !== tip) toggleButton.title = tip;
      if (toggleButton.getAttribute('aria-label') !== tip) toggleButton.setAttribute('aria-label', tip);
    }
    if (titlebarButton) {
      applyHansThemeTokens(titlebarButton);
      const tip = '汉化选项（当前：' + (lang === 'zh' ? '中文' : 'English') + '）';
      if (activeAnchorMode === 'ide') {
        titlebarButton.title = tip;
      } else if (titlebarButton.hasAttribute?.('title')) {
        titlebarButton.removeAttribute('title');
      }
      titlebarButton.setAttribute('aria-label', tip);
      titlebarButton.setAttribute('aria-expanded', String(!!optionsMenu));
    }
  }

  function closeOptionsMenu(restoreFocus = false) {
    const trigger = activeTriggerEl || currentTriggerButton();
    optionsMenu?.remove();
    optionsMenu = null;
    refreshMenu = null;
    activeTriggerEl = null;
    trigger?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger?.focus?.({ preventScroll: true });
  }

  function openHansModal(titleText, buildBody, buildFooter, onClose) {
    hideHansTooltip();
    closeHansModal?.();
    const trigger = currentTriggerButton();
    const backdrop = document.createElement('div');
    backdrop.setAttribute('data-agy-hans-ui', '');
    Object.assign(backdrop.style, {
      position: 'fixed', inset: '0', zIndex: '2147483647',
      background: 'rgba(0,0,0,0.38)', backdropFilter: 'blur(2px)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      padding: '16px', fontSize: '13px', lineHeight: '1.5', fontFamily: 'inherit',
    });
    backdrop.style.setProperty('-webkit-app-region', 'no-drag');

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    applyHansThemeTokens(dialog);
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', titleText);
    Object.assign(dialog.style, {
      width: 'min(420px, calc(100vw - 32px))', maxHeight: 'calc(100vh - 48px)', overflowY: 'auto',
      borderRadius: '12px', background: 'var(--hans-surface)', color: 'var(--hans-text)',
      border: '1px solid var(--hans-border)', boxShadow: 'var(--hans-modal-shadow)',
      padding: '18px 20px', userSelect: 'text',
    });

    const header = document.createElement('div');
    Object.assign(header.style, { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', marginBottom: '12px' });
    const hTitle = document.createElement('div');
    hTitle.textContent = titleText;
    Object.assign(hTitle.style, { fontSize: '15px', fontWeight: '600', letterSpacing: '-0.01em' });
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.setAttribute('data-hans-close', '');
    closeBtn.setAttribute('aria-label', '关闭');
    Object.assign(closeBtn.style, {
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      width: '28px', height: '28px', padding: '0', flexShrink: '0',
      background: 'transparent', border: 'none', color: 'var(--hans-muted)', cursor: 'pointer',
      borderRadius: '8px',
    });
    closeBtn.appendChild(createHansIcon(HANS_ICON_CLOSE, 16));
    header.append(hTitle, closeBtn);

    const body = document.createElement('div');
    Object.assign(body.style, { fontSize: '13px', lineHeight: '1.6', color: 'var(--hans-text)' });
    const footer = document.createElement('div');
    Object.assign(footer.style, { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '18px', flexWrap: 'wrap' });

    const makeBtn = (label, primary = false, danger = false) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      const variant = danger ? 'danger' : primary ? 'primary' : 'secondary';
      b.setAttribute('data-hans-btn', variant);
      Object.assign(b.style, {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        height: '32px', padding: '0 14px', borderRadius: '8px',
        fontSize: '13px', fontWeight: '500', cursor: 'pointer',
        border: danger
          ? '1px solid color-mix(in srgb, var(--hans-danger) 32%, transparent)'
          : primary
            ? '1px solid transparent'
            : '1px solid var(--hans-border)',
        background: danger
          ? 'color-mix(in srgb, var(--hans-danger) 12%, transparent)'
          : primary
            ? 'var(--hans-primary)'
            : 'transparent',
        color: danger
          ? 'var(--hans-danger)'
          : primary
            ? 'var(--hans-primary-fg)'
            : 'var(--hans-secondary-text)',
      });
      return b;
    };

    const close = (restoreFocus = true) => {
      document.removeEventListener('keydown', onModalKey, true);
      backdrop.remove();
      if (modalOverlay === backdrop) {
        modalOverlay = null;
        closeHansModal = null;
      }
      onClose?.();
      if (restoreFocus) trigger?.focus?.({ preventScroll: true });
    };
    const onModalKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); }
      if (e.key !== 'Tab') return;
      const controls = [...dialog.querySelectorAll('button:not([disabled]), a[href]')];
      const first = controls[0];
      const last = controls.at(-1);
      if (e.shiftKey ? document.activeElement === first : document.activeElement === last) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    };
    closeBtn.addEventListener('click', () => close(true));
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(true); });
    document.addEventListener('keydown', onModalKey, true);

    buildBody(body, { makeBtn, close });
    buildFooter(footer, { makeBtn, close });

    dialog.append(header, body, footer);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);
    modalOverlay = backdrop;
    closeHansModal = () => close(false);
    closeBtn.focus?.({ preventScroll: true });
  }

  function showCheckUpdateDialog() {
    let footerEl = null;
    let footerApi = null;
    let pollTimer = null;
    let reconnectTimer = null;
    let onBridgeReady = null;
    let waitingReconnect = false;
    const clearPoll = () => {
      if (pollTimer !== null) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (onBridgeReady) {
        window.removeEventListener('antigravity-hans-bridge-ready', onBridgeReady);
        onBridgeReady = null;
      }
      waitingReconnect = false;
    };
    openHansModal('检查汉化更新', (body) => {
      body.textContent = '正在向 GitHub Releases 查询最新稳定版…';
      callBridge('checkUpdate', 10000).then((res) => {
        if (!body.isConnected) return;
        body.textContent = '';
        const ver = res.currentVersion || window.__antigravityHansVersion || '未知';
        const startVersion = res.currentVersion || window.__antigravityHansVersion || '';
        const targetVersion = res.latestVersion || '';
        const line1 = document.createElement('div');
        line1.textContent = '当前版本：' + ver;
        body.appendChild(line1);

        let status = null;
        if (res.staticMode) {
          const note = document.createElement('div');
          note.style.marginTop = '8px';
          note.textContent = '当前为 IDE 静态补丁模式，无后台 Hans 进程，无法自动联网查询。请前往发布页查看最新稳定版：';
          body.appendChild(note);
        } else if (!res.ok) {
          const errDiv = document.createElement('div');
          errDiv.style.marginTop = '8px';
          errDiv.style.color = 'var(--hans-danger)';
          errDiv.textContent = '查询失败：' + (res.error || '未知错误');
          body.appendChild(errDiv);
        } else {
          const line2 = document.createElement('div');
          line2.style.marginTop = '6px';
          line2.textContent = '最新稳定版：' + (res.latestVersion || '未知');
          status = document.createElement('div');
          status.setAttribute('data-hans-update-status', '');
          status.style.marginTop = '8px';
          status.style.color = res.hasUpdate ? 'var(--hans-selected)' : 'var(--hans-success)';
          status.textContent = res.hasUpdate
            ? (res.canSelfUpdate ? '发现新版本，可直接更新（无需重启 Antigravity）。' : '发现新版本，可前往发布页下载更新。')
            : '当前已是最新稳定版。';
          body.append(line2, status);
          if (res.hasUpdate && !res.canSelfUpdate && res.selfUpdateReason) {
            const reason = document.createElement('div');
            reason.style.marginTop = '4px';
            reason.style.fontSize = '12px';
            reason.style.color = 'var(--hans-muted)';
            reason.textContent = res.selfUpdateReason;
            body.appendChild(reason);
          }
        }

        const linkWrap = document.createElement('div');
        linkWrap.style.marginTop = '10px';
        const url = res.releaseUrl || RELEASES_URL;
        const link = document.createElement('a');
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = url;
        link.style.color = 'var(--hans-selected)';
        link.style.wordBreak = 'break-all';
        linkWrap.append('发布页：', link);
        body.appendChild(linkWrap);

        if (res.ok && res.hasUpdate && res.canSelfUpdate && footerEl && footerApi && status) {
          const { makeBtn, close } = footerApi;
          footerEl.textContent = '';
          const closeBtn = makeBtn('关闭');
          closeBtn.addEventListener('click', () => { clearPoll(); close(true); });
          const updateBtn = makeBtn('立即更新', true);
          updateBtn.setAttribute('data-hans-update-btn', '');

          const stageLabels = {
            downloading: { btn: '正在下载更新…', text: '正在从官方 Releases 下载新版程序…' },
            verifying: { btn: '正在校验文件…', text: '正在校验安装包 SHA-256 与程序身份…' },
            installing: { btn: '正在替换程序…', text: '正在安全替换本地启动器…' },
            restarting: { btn: '正在热重启新版本…', text: '更新完成，正在热重启汉化监视器（不会重启 Antigravity）…' },
          };
          const MAX_RECONNECT_CHECKS = 30;
          let lastStage = '';
          let reconnectChecks = 0;
          let reconnectInFlight = false;

          const isNewVersionActive = (liveVer) => {
            if (!liveVer) return false;
            if (targetVersion && liveVer === targetVersion) return true;
            return Boolean(startVersion && liveVer !== startVersion);
          };

          const applyStage = (stage) => {
            const info = stageLabels[stage] || stageLabels.downloading;
            lastStage = stage || 'downloading';
            updateBtn.disabled = true;
            updateBtn.textContent = info.btn;
            status.style.color = 'var(--hans-selected)';
            status.textContent = info.text;
          };

          const showUpdateError = (msg) => {
            clearPoll();
            updateBtn.disabled = false;
            updateBtn.textContent = '重试更新';
            status.style.color = 'var(--hans-danger)';
            status.textContent = '自动更新失败：' + (msg || '未知错误') + '，可前往下方发布页手动更新。';
          };

          const finishUpdated = (newVer) => {
            clearPoll();
            window.__antigravityHansVersion = newVer;
            line1.textContent = '当前版本：' + newVer;
            updateBtn.remove();
            status.style.color = 'var(--hans-success)';
            status.textContent = '已更新至 ' + newVer + '，汉化监视器已热重启生效。';
          };

          const checkReconnected = () => {
            if (cancelled || !body.isConnected || !waitingReconnect) { clearPoll(); return; }
            if (reconnectInFlight) return;
            reconnectInFlight = true;
            callBridge('getStatus', 3000).then((live) => {
              reconnectInFlight = false;
              if (cancelled || !body.isConnected || !waitingReconnect) { clearPoll(); return; }
              if (live.ok && isNewVersionActive(live.version)) {
                finishUpdated(live.version);
                return;
              }
              reconnectChecks++;
              if (reconnectChecks >= MAX_RECONNECT_CHECKS) {
                showUpdateError('等待新版监视器重连超时');
                return;
              }
              reconnectTimer = setTimeout(checkReconnected, 500);
            });
          };

          const beginReconnectWait = () => {
            if (pollTimer !== null) {
              clearTimeout(pollTimer);
              pollTimer = null;
            }
            applyStage('restarting');
            if (waitingReconnect) return;
            waitingReconnect = true;
            reconnectChecks = 0;
            onBridgeReady = () => {
              if (cancelled || !body.isConnected || !waitingReconnect) return;
              if (reconnectTimer !== null) {
                clearTimeout(reconnectTimer);
                reconnectTimer = null;
              }
              checkReconnected();
            };
            window.addEventListener('antigravity-hans-bridge-ready', onBridgeReady);
            reconnectTimer = setTimeout(checkReconnected, 500);
          };

          const pollStatus = () => {
            if (cancelled || !body.isConnected) { clearPoll(); return; }
            callBridge('getUpdateStatus', 10000).then((st) => {
              if (cancelled || !body.isConnected) { clearPoll(); return; }
              if (!st.ok) {
                if (lastStage === 'installing' || lastStage === 'restarting') {
                  beginReconnectWait();
                  return;
                }
                showUpdateError(st.error);
                return;
              }
              if (st.updateState === 'error') {
                showUpdateError(st.error);
                return;
              }
              if (st.updateState === 'upToDate') {
                clearPoll();
                updateBtn.remove();
                status.style.color = 'var(--hans-success)';
                status.textContent = '当前已是最新稳定版。';
                return;
              }
              if (st.updateState === 'restarting') {
                beginReconnectWait();
                return;
              }
              if (!st.updateState) {
                // 若旧进程在轮询间隙已完成重启，新协调器会返回空状态；先核对新桥接版本，避免误回退到 downloading 死循环。
                callBridge('getStatus', 3000).then((live) => {
                  if (cancelled || !body.isConnected) { clearPoll(); return; }
                  if (live.ok && isNewVersionActive(live.version)) {
                    finishUpdated(live.version);
                    return;
                  }
                  if (lastStage === 'installing' || lastStage === 'restarting') {
                    beginReconnectWait();
                    return;
                  }
                  showUpdateError('更新状态已中断');
                });
                return;
              }
              if (!stageLabels[st.updateState]) {
                showUpdateError('收到未知更新状态');
                return;
              }
              applyStage(st.updateState);
              pollTimer = setTimeout(pollStatus, 400);
            });
          };

          updateBtn.addEventListener('click', () => {
            if (updateBtn.disabled) return;
            clearPoll();
            applyStage('downloading');
            callBridge('startUpdate', 15000).then((startRes) => {
              if (cancelled || !body.isConnected) { clearPoll(); return; }
              if (!startRes.ok) {
                showUpdateError(startRes.error);
                return;
              }
              if (startRes.updateState === 'restarting') {
                beginReconnectWait();
                return;
              }
              if (!startRes.updateState || !stageLabels[startRes.updateState]) {
                showUpdateError('更新任务未正常启动');
                return;
              }
              applyStage(startRes.updateState);
              pollTimer = setTimeout(pollStatus, 400);
            });
          });
          footerEl.append(closeBtn, updateBtn);
        }
      });
    }, (footer, api) => {
      footerEl = footer;
      footerApi = api;
      const okBtn = api.makeBtn('关闭', true);
      okBtn.addEventListener('click', () => { clearPoll(); api.close(true); });
      footer.appendChild(okBtn);
    }, clearPoll);
  }

  function showExitInjectionDialog() {
    const isDynamic = hasBridge();
    openHansModal('退出汉化注入', (body) => {
      if (!isDynamic) {
        body.textContent = '当前为 IDE 静态补丁模式，没有运行中的后台 Hans 监视进程。如需还原官方英文界面，请关闭 IDE 后运行 antigravity-hans --patch 并选择「还原官方状态」。';
        return;
      }
      const p1 = document.createElement('div');
      p1.textContent = '将还原当前窗口的原文界面，并停止本次 Antigravity-Hans 后台监视（不会关闭 Antigravity）。';
      const p2 = document.createElement('div');
      p2.style.marginTop = '8px';
      p2.style.opacity = '0.85';
      p2.textContent = '注意：这与仅切换为英文不同——退出后不会再自动汉化新页面；如果还有其他已打开的窗口，可能需要重新打开后才能完全恢复原文。';
      body.append(p1, p2);
    }, (footer, { makeBtn, close }) => {
      if (!isDynamic) {
        const okBtn = makeBtn('知道了', true);
        okBtn.addEventListener('click', () => close(true));
        footer.appendChild(okBtn);
        return;
      }
      const cancelBtn = makeBtn('取消');
      cancelBtn.addEventListener('click', () => close(true));
      const confirmBtn = makeBtn('确认退出注入', false, true);
      confirmBtn.addEventListener('click', async () => {
        confirmBtn.disabled = true;
        confirmBtn.textContent = '正在退出…';
        const res = await callBridge('exitInjection', 15000);
        if (cancelled || !confirmBtn.isConnected) return;
        if (!res.ok) {
          confirmBtn.disabled = false;
          confirmBtn.textContent = '确认退出注入';
          showTransientToast('退出汉化注入失败：' + (res.error || '未知错误'));
          return;
        }
        close(false);
        exitAndRestore();
        const extra = (res.otherWindowsCount > 0 && res.restoredOtherCount < res.otherWindowsCount)
          ? '；其他已打开的窗口请重新打开以恢复原文。'
          : (res.otherWindowsCount > 0 ? '；若其他窗口仍有残留，请重新打开窗口。' : '。');
        showTransientToast('已退出汉化注入，当前窗口已恢复原文（未关闭 Antigravity）' + extra);
      });
      footer.append(cancelBtn, confirmBtn);
    });
  }

  function showAboutDialog() {
    const versionText = window.__antigravityHansVersion || '未知';
    const isDynamic = hasBridge();
    openHansModal('关于 Antigravity-Hans', (body) => {
      const ver = document.createElement('div');
      ver.textContent = '当前版本：' + versionText + (isDynamic ? '（动态注入模式）' : '（静态补丁模式）');
      ver.style.fontWeight = '600';

      const pros = document.createElement('div');
      pros.style.marginTop = '10px';
      pros.textContent = '动态注入优点：不修改 Antigravity 安装目录文件，随启动器即时生效，应用升级不易损坏，可随时切换中英文或退出恢复。';

      const cons = document.createElement('div');
      cons.style.marginTop = '6px';
      cons.textContent = '动态注入缺点：需要以调试端口启动并保持 Hans 后台监视运行；部分极早期启动画面或受限上下文可能无法覆盖。';

      const tip = document.createElement('div');
      tip.style.marginTop = '10px';
      tip.style.color = 'var(--hans-warning)';
      tip.textContent = '提示：如果将来官方推出中文支持，建议先试用官方中文，再决定是否卸载 Antigravity-Hans。';

      body.append(ver, pros, cons, tip);
    }, (footer, { makeBtn, close }) => {
      const uninstallBtn = makeBtn('卸载 Antigravity-Hans…', false, true);
      uninstallBtn.addEventListener('click', () => {
        close(false);
        showUninstallConfirmStep1();
      });
      const closeBtn = makeBtn('关闭', true);
      closeBtn.addEventListener('click', () => close(true));
      footer.append(uninstallBtn, closeBtn);
    });
  }

  function showUninstallConfirmStep1() {
    const isDynamic = hasBridge();
    openHansModal('卸载 Antigravity-Hans（第 1/2 步）', (body) => {
      if (!isDynamic) {
        body.textContent = '当前为 IDE 静态补丁模式，没有后台 Hans 进程，无法直接定位程序。请先运行 antigravity-hans --patch 选择「还原官方状态」，再手动移除 antigravity-hans 程序文件。';
        return;
      }
      const p1 = document.createElement('div');
      p1.textContent = '本操作不会自动删除任何文件，仅会在系统文件管理器中定位 Antigravity-Hans 程序位置，由您自行移除。';
      const p2 = document.createElement('div');
      p2.style.marginTop = '8px';
      p2.style.color = 'var(--hans-warning)';
      p2.textContent = '若您曾经使用过 IDE 静态补丁，请务必先运行 antigravity-hans --patch 并执行「还原官方状态」，再删除程序。';
      body.append(p1, p2);
    }, (footer, { makeBtn, close }) => {
      if (!isDynamic) {
        const okBtn = makeBtn('知道了', true);
        okBtn.addEventListener('click', () => close(true));
        footer.appendChild(okBtn);
        return;
      }
      const cancelBtn = makeBtn('取消');
      cancelBtn.addEventListener('click', () => close(true));
      const nextBtn = makeBtn('继续卸载', false, true);
      nextBtn.addEventListener('click', () => {
        close(false);
        showUninstallConfirmStep2();
      });
      footer.append(cancelBtn, nextBtn);
    });
  }

  function showUninstallConfirmStep2() {
    openHansModal('确认卸载定位（第 2/2 步）', (body) => {
      const p1 = document.createElement('div');
      p1.textContent = '确认在文件管理器中定位 Antigravity-Hans 程序位置？定位后您可自行将其移至废纸篓或删除。';
      const status = document.createElement('div');
      status.setAttribute('data-hans-uninstall-status', '');
      status.style.marginTop = '8px';
      body.append(p1, status);
    }, (footer, { makeBtn, close }) => {
      const cancelBtn = makeBtn('取消');
      cancelBtn.addEventListener('click', () => close(true));
      const revealBtn = makeBtn('在文件管理器中显示', false, true);
      revealBtn.addEventListener('click', async () => {
        revealBtn.disabled = true;
        revealBtn.textContent = '正在定位…';
        const res = await callBridge('revealUninstall', 6000);
        if (!revealBtn.isConnected) return;
        const statusEl = revealBtn.closest('[role=dialog]')?.querySelector('[data-hans-uninstall-status]');
        if (!res.ok) {
          revealBtn.disabled = false;
          revealBtn.textContent = '在文件管理器中显示';
          if (statusEl) {
            statusEl.style.color = 'var(--hans-danger)';
            statusEl.textContent = '定位失败：' + (res.error || '未知错误');
          }
          return;
        }
        close(true);
        showTransientToast('已在文件管理器中定位 Hans 程序，请自行移除。');
      });
      footer.append(cancelBtn, revealBtn);
    });
  }

  function openOptionsMenu(triggerEl, focusCurrent = false) {
    hideHansTooltip();
    const trigger = triggerEl || currentTriggerButton();
    if (!trigger) return;
    if (optionsMenu) { closeOptionsMenu(); return; }
    activeTriggerEl = trigger;
    const menu = document.createElement('div');
    menu.setAttribute('data-agy-hans-ui', '');
    menu.setAttribute('role', 'menu');
    applyHansThemeTokens(menu);
    menu.setAttribute('aria-label', '汉化选项');
    menu.tabIndex = -1;
    Object.assign(menu.style, {
      position: 'fixed', zIndex: '2147483647', maxWidth: 'min(288px, calc(100vw - 12px))', padding: '4px',
      borderRadius: '10px', background: 'var(--hans-surface)', color: 'var(--hans-text)',
      border: '1px solid var(--hans-border)', boxSizing: 'border-box',
      minWidth: 'min(232px, calc(100vw - 12px))', maxHeight: 'calc(100vh - 12px)',
      overflowX: 'hidden', overflowY: 'auto',
      boxShadow: 'var(--hans-shadow)', display: 'flex', flexDirection: 'column', gap: '1px',
      fontSize: '13px', lineHeight: '1.4', fontFamily: 'inherit', userSelect: 'none',
    });
    menu.style.setProperty('-webkit-app-region', 'no-drag');
    // 点击菜单空白（非条目）区域关闭菜单，但允许点击或拖动右侧滚动条。
    menu.addEventListener('pointerdown', (e) => {
      if (e.target === menu && menu.scrollHeight > menu.clientHeight &&
        typeof e.offsetX === 'number' && e.offsetX >= menu.clientWidth) return;
      if (!e.target?.closest?.('[data-hans-menu-row]')) closeOptionsMenu();
    }, true);
    // 鼠标悬停时退出键盘条目焦点，避免同时出现两行高亮。
    menu.addEventListener('pointermove', () => {
      if (document.activeElement && document.activeElement !== menu && menu.contains(document.activeElement)) {
        menu.focus?.({ preventScroll: true });
      }
    });

    const rows = [];
    const makeRow = (role, onSelect, opts = {}) => {
      const row = document.createElement('div');
      row.setAttribute('role', role);
      row.setAttribute('data-hans-menu-row', '');
      row.tabIndex = -1;
      Object.assign(row.style, {
        display: 'flex', alignItems: opts.multiline ? 'flex-start' : 'center', justifyContent: 'space-between',
        gap: '10px', padding: '5px 8px', borderRadius: '6px', cursor: 'pointer', outline: 'none',
      });
      const body = document.createElement('span');
      Object.assign(body.style, { flex: '1 1 auto', minWidth: '0' });
      row.appendChild(body);
      let mark = null;
      if (opts.checkIcon) {
        mark = document.createElement('span');
        mark.setAttribute('aria-hidden', 'true');
        mark.setAttribute('data-hans-check', '');
        Object.assign(mark.style, {
          width: '14px', height: '14px', flex: '0 0 14px',
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          color: 'var(--hans-text)', marginTop: opts.multiline ? '2px' : '0',
          opacity: '0', transition: 'opacity 120ms ease',
        });
        mark.appendChild(createHansIcon(HANS_ICON_CHECK, 14));
        row.appendChild(mark);
      } else if (opts.toggleSwitch) {
        mark = document.createElement('span');
        mark.setAttribute('aria-hidden', 'true');
        mark.setAttribute('data-hans-switch', '');
        mark.setAttribute('data-checked', 'false');
        if (opts.multiline) mark.style.marginTop = '2px';
        const thumb = document.createElement('span');
        thumb.setAttribute('data-hans-switch-thumb', '');
        mark.appendChild(thumb);
        row.appendChild(mark);
      }
      row.addEventListener('click', (e) => { e.stopPropagation(); onSelect(); });
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onSelect(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); const i = rows.indexOf(row); rows[(i + 1) % rows.length]?.focus?.({ preventScroll: true }); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); const i = rows.indexOf(row); rows[(i - 1 + rows.length) % rows.length]?.focus?.({ preventScroll: true }); }
        else if (e.key === 'Home') { e.preventDefault(); e.stopPropagation(); rows[0]?.focus?.({ preventScroll: true }); }
        else if (e.key === 'End') { e.preventDefault(); e.stopPropagation(); rows[rows.length - 1]?.focus?.({ preventScroll: true }); }
      });
      rows.push(row);
      return { row, mark, body };
    };
    const makeDivider = () => {
      const divider = document.createElement('div');
      Object.assign(divider.style, { height: '1px', margin: '3px -4px', background: 'var(--hans-border)', flexShrink: '0' });
      return divider;
    };
    const makeHint = (text) => {
      const el = document.createElement('div');
      el.textContent = text;
      Object.assign(el.style, { fontSize: '11px', lineHeight: '1.35', color: 'var(--hans-muted)', marginTop: '2px', fontWeight: '400' });
      return el;
    };

    const makeGroup = (label, ...items) => {
      const group = document.createElement('div');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', label);
      Object.assign(group.style, { display: 'flex', flexDirection: 'column', gap: '1px' });
      const heading = document.createElement('div');
      heading.setAttribute('aria-hidden', 'true');
      heading.textContent = label;
      Object.assign(heading.style, { padding: '5px 8px 3px', color: 'var(--hans-muted)', fontSize: '11px', fontWeight: '500' });
      group.append(heading, ...items);
      return group;
    };
    const selectLanguage = (next) => {
      closeOptionsMenu(true);
      setLang(next);
    };
    const zh = makeRow('menuitemradio', () => selectLanguage('zh'), { checkIcon: true });
    zh.body.textContent = '中文';
    const en = makeRow('menuitemradio', () => selectLanguage('en'), { checkIcon: true });
    en.body.textContent = 'English';

    const labels = makeRow('menuitemcheckbox', () => setEnglishLabels(!englishLabels), { toggleSwitch: true, multiline: true });
    const labelsTitle = document.createElement('div');
    labelsTitle.textContent = '选项名保留英文';
    labels.body.append(labelsTitle, makeHint('权限模式与模型档位保持英文'));

    const posTitlebar = makeRow('menuitemradio', () => setEntryPos('titlebar'), { checkIcon: true, multiline: true });
    const posTitlebarLabel = document.createElement('div');
    posTitlebarLabel.textContent = '标题栏图标';
    const posTitlebarHint = document.createElement('div');
    Object.assign(posTitlebarHint.style, { fontSize: '11px', lineHeight: '1.35', color: 'var(--hans-muted)', marginTop: '2px', fontWeight: '400' });
    posTitlebar.body.append(posTitlebarLabel, posTitlebarHint);

    const posFloating = makeRow('menuitemradio', () => setEntryPos('floating'), { checkIcon: true });
    posFloating.body.textContent = '悬浮圆钮（中 / EN）';

    const checkUpdateRow = makeRow('menuitem', () => { closeOptionsMenu(); showCheckUpdateDialog(); });
    const updateLabel = document.createElement('span');
    updateLabel.textContent = '检查汉化更新';
    const updateVersion = document.createElement('span');
    Object.assign(updateVersion.style, { marginLeft: 'auto', paddingLeft: '12px', fontSize: '11px', color: 'var(--hans-muted)', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' });
    Object.assign(checkUpdateRow.body.style, { display: 'flex', alignItems: 'center', flex: '1 1 auto', minWidth: '0' });
    checkUpdateRow.body.append(updateLabel, updateVersion);

    const aboutRow = makeRow('menuitem', () => { closeOptionsMenu(); showAboutDialog(); });
    aboutRow.body.textContent = '关于 Antigravity-Hans';

    const exitRow = makeRow('menuitem', () => { closeOptionsMenu(); showExitInjectionDialog(); });
    exitRow.row.setAttribute('data-hans-danger', 'true');
    exitRow.body.textContent = '退出汉化注入';

    menu.append(
      makeGroup('界面语言', zh.row, en.row),
      makeDivider(),
      labels.row,
      makeDivider(),
      makeGroup('入口位置', posTitlebar.row, posFloating.row),
      makeDivider(),
      checkUpdateRow.row,
      aboutRow.row,
      makeDivider(),
      exitRow.row,
    );

    const setRadioState = (item, checked) => {
      item.row.setAttribute('aria-checked', String(checked));
      if (item.mark) {
        item.mark.style.opacity = checked ? '1' : '0';
        item.mark.setAttribute('data-checked', String(checked));
      }
    };

    refreshMenu = () => {
      setRadioState(zh, lang === 'zh');
      setRadioState(en, lang === 'en');
      labels.row.setAttribute('aria-checked', String(englishLabels));
      labels.mark?.setAttribute('data-checked', String(englishLabels));
      setRadioState(posTitlebar, entryPos === 'titlebar');
      setRadioState(posFloating, entryPos === 'floating');
      posTitlebarHint.textContent = (entryPos === 'titlebar' && fallbackActive) ? '当前窗口较窄或无可用工具栏，已自动改用圆钮' : '';
      posTitlebarHint.hidden = !posTitlebarHint.textContent;
      updateVersion.textContent = window.__antigravityHansVersion || '';
    };
    refreshMenu();

    document.body.appendChild(menu);
    optionsMenu = menu;
    trigger.setAttribute('aria-expanded', 'true');
    positionOptionsMenu();
    const selectedLanguage = lang === 'zh' ? zh.row : en.row;
    menu.addEventListener('keydown', (e) => {
      if (e.target !== menu || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      selectedLanguage.focus?.({ preventScroll: true });
    });
    if (focusCurrent) selectedLanguage.focus?.({ preventScroll: true });
    else menu.focus?.({ preventScroll: true });
  }

  // 根据当前入口位置与所在象限自动对齐菜单，并限制在可见区域内
  function positionOptionsMenu() {
    const trigger = activeTriggerEl || currentTriggerButton();
    if (!optionsMenu || !trigger) return;
    const b = trigger.getBoundingClientRect();
    const m = optionsMenu.getBoundingClientRect();
    const vw = window.innerWidth || 0;
    const vh = window.innerHeight || 0;
    const align = activeEntryMode === 'titlebar'
      ? activeMenuAlign
      : ((b.left + b.right) / 2 < vw / 2 ? 'start' : 'end');
    let left = align === 'start' ? b.left : (b.right - m.width);
    let top = activeEntryMode === 'titlebar' ? (b.bottom + 6) : (b.top - m.height - 8);
    if (top < 6) top = b.bottom + 6;
    if (vh > 0 && top + m.height > vh - 6) top = Math.max(6, b.top - m.height - 6);
    left = Math.max(6, Math.min(left, Math.max(6, vw - m.width - 6)));
    top = Math.max(6, Math.min(top, Math.max(6, vh - m.height - 6)));
    optionsMenu.style.left = Math.round(left) + 'px';
    optionsMenu.style.top = Math.round(top) + 'px';
  }

  function isElementVisible(el, allowZeroHeight = false) {
    if (!el || !el.isConnected) return false;
    const st = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(el) : null;
    if (st && (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0)) return false;
    const r = el.getBoundingClientRect?.();
    return !!r && r.width > 0 && (r.height > 0 || (allowZeroHeight && r.height === 0));
  }

  function rectsOverlap(a, b) {
    return a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  // 探测 Antigravity 桌面版左上角全局导航工具簇（切换侧边栏 / 后退 / 前进 / 搜索对话）。
  // 该容器位于外层壳，三端与新版标题栏通用，且 Antigravity 自带 ResizeObserver 自动推进右侧标题避让。
  function findDesktopNavAnchor(vw) {
    if (typeof document.querySelectorAll !== 'function') return null;
    const navSelectors = [
      '[data-testid="sidebar-search-button"]',
      '[data-testid="sidebar-toggle"]',
    ];
    for (const selector of navSelectors) {
      const nodes = [...document.querySelectorAll(selector)];
      for (const el of nodes) {
        if (!el || el.closest?.('[data-agy-hans-ui]') || el.closest?.('[role="dialog"], [data-testid="pane-titlebar-toolbar"]')) continue;
        if (!isElementVisible(el)) continue;
        const r = el.getBoundingClientRect();
        // 仅认左上角全局导航簇（Windows 顶栏下方 top 约 36px，macOS 约 6px，新版标题栏约 11px），
        // 排除右侧辅助侧栏内同名的 sidebar-toggle 按钮。
        if (r.top < 0 || r.top > 56 || r.height < 18 || r.height > 44) continue;
        if (r.left < 0 || r.left > Math.min(360, vw * 0.5)) continue;
        const actionGroup = el.parentElement;
        if (!actionGroup || actionGroup === document.body || !isElementVisible(actionGroup)) continue;
        const groupRect = actionGroup.getBoundingClientRect();
        if (groupRect.top < 0 || groupRect.top > 56 || groupRect.height > 64) continue;
        if (groupRect.left > Math.min(360, vw * 0.5)) continue;

        const parent = actionGroup.parentElement;
        const parentRect = parent && parent !== document.body && isElementVisible(parent) ? parent.getBoundingClientRect() : null;
        const isOuterCluster = !!(parent && parentRect &&
          parentRect.top >= 0 && parentRect.top <= 48 &&
          parentRect.height >= 24 && parentRect.height <= 64 &&
          parentRect.left >= 0 && parentRect.left <= 24 &&
          parentRect.width > 0 && parentRect.width <= Math.min(420, vw * 0.6));
        const clusterEl = isOuterCluster ? parent : actionGroup;
        const clusterRect = isOuterCluster ? parentRect : groupRect;
        const mountedWidth = (titlebarButton && titlebarButton.isConnected && actionGroup.contains?.(titlebarButton))
          ? ((titlebarButton.getBoundingClientRect?.()?.width || 28) + 4)
          : 0;
        if (clusterRect.right - mountedWidth + 32 > vw - 160) continue;
        const siblingRadius = typeof window.getComputedStyle === 'function'
          ? (window.getComputedStyle(el)?.borderRadius || '').trim()
          : '';
        return {
          container: actionGroup,
          insertBefore: null,
          titlebarEl: clusterEl,
          mode: 'desktop-nav',
          menuAlign: 'start',
          buttonRadius: siblingRadius && siblingRadius !== '0px' ? siblingRadius : '8px',
        };
      }
    }
    return null;
  }

  // 探测 Antigravity 桌面版 / IDE 可靠标题栏锚点；窄窗口、全屏隐藏或工具栏不可用时返回 null 以回退圆钮。
  function findTitlebarAnchor() {
    if (!document.body) return null;
    if (/^data:/i.test(window.location?.href || '')) return null;
    try { if (window.top !== window) return null; } catch (_e) { return null; }

    const vw = window.innerWidth || 0;
    if (vw < 640) return null;

    // 优先挂入桌面版左上角全局导航栏（紧邻「切换侧边栏 / 后退 / 前进 / 搜索对话」）
    const desktopNav = findDesktopNavAnchor(vw);
    if (desktopNav) return desktopNav;

    const minClearance = 40;
    // 空隙按实际插入容器的左缘计算；若按钮已挂在当前容器内，补回按钮自身宽度消除挂载前后临界闪烁。
    const hasClearance = (container, leftPart, fallbackWidth = 28) => {
      if (!container || !leftPart || !isElementVisible(leftPart)) return true;
      const mountedWidth = (titlebarButton && titlebarButton.isConnected && container.contains?.(titlebarButton))
        ? ((titlebarButton.getBoundingClientRect?.()?.width || fallbackWidth) + 4)
        : 0;
      return (container.getBoundingClientRect().left - leftPart.getBoundingClientRect().right + mountedWidth) >= minClearance;
    };
    const candidates = typeof document.querySelectorAll === 'function'
      ? [...document.querySelectorAll('[class*="@container/titlebar"], [class*="titlebar"], .part.titlebar')]
      : [];

    for (const tb of candidates) {
      if (!tb || tb.closest?.('[data-agy-hans-ui]')) continue;
      if (!isElementVisible(tb)) continue;
      const tbRect = tb.getBoundingClientRect();
      // Windows 桌面版顶部带有约 30px 窗内菜单栏，标题栏 top 位于菜单栏下方
      if (tbRect.top < 0 || tbRect.top > 48 || tbRect.height < 24 || tbRect.height > 56 || tbRect.width < 300) continue;
      const maxBottom = Math.max(64, tbRect.bottom + 8);

      // IDE 工作台标题栏
      const ideRight = tb.querySelector?.('.titlebar-right');
      if (ideRight && isElementVisible(ideRight)) {
        const rightRect = ideRight.getBoundingClientRect();
        if (rightRect.top < 0 || rightRect.bottom > maxBottom || rightRect.right > vw + 2) continue;
        const leftPart = tb.querySelector?.('.titlebar-center') || tb.querySelector?.('.titlebar-left');
        const actionContainer = ideRight.querySelector?.('.action-toolbar-container');
        if (actionContainer && isElementVisible(actionContainer)) {
          if (!hasClearance(actionContainer, leftPart, 22)) continue;
          return { container: actionContainer, insertBefore: actionContainer.firstElementChild || null, titlebarEl: tb, leftEl: leftPart, mode: 'ide', menuAlign: 'end' };
        }
        if (!hasClearance(ideRight, leftPart, 22)) continue;
        const winControls = ideRight.querySelector?.('.window-controls-container');
        return { container: ideRight, insertBefore: (winControls?.parentElement === ideRight ? winControls : ideRight.firstElementChild) || null, titlebarEl: tb, leftEl: leftPart, winControlsEl: winControls, mode: 'ide', menuAlign: 'end' };
      }

      // 兼容无左上角导航簇的桌面视图（@container/titlebar 右侧动作区兜底）
      const rightEl = tb.querySelector?.('[class*="justify-end"]') || tb.lastElementChild;
      // 插件详情没有原生操作时，右侧容器高度为 0；插入按钮后再验证实际布局。
      if (!isElementVisible(rightEl, true)) continue;
      const rightRect = rightEl.getBoundingClientRect();
      if (rightRect.top < 0 || rightRect.bottom > maxBottom || rightRect.right > vw + 2) continue;
      const leftEl = tb.firstElementChild && tb.firstElementChild !== rightEl ? tb.firstElementChild : null;
      const actionGroup = rightEl.querySelector?.('.flex.items-center') || rightEl;
      if (!hasClearance(actionGroup, leftEl, 28)) continue;
      return { container: actionGroup, insertBefore: actionGroup.firstElementChild || null, titlebarEl: tb, leftEl, mode: 'desktop', menuAlign: 'end' };
    }
    return null;
  }

  function verifyTitlebarButtonGeometry(btn, anchor) {
    if (!btn || !btn.isConnected) return false;
    const r = btn.getBoundingClientRect?.();
    const visibility = window.getComputedStyle?.(btn)?.visibility;
    const tbRect = anchor?.titlebarEl?.getBoundingClientRect?.();
    const maxBottom = tbRect ? Math.max(64, tbRect.bottom + 8) : 64;
    const minSize = anchor?.mode === 'ide' ? 20 : 24;
    const minLeft = anchor?.mode === 'desktop-nav' ? 4 : 70;
    if (visibility === 'hidden' || !r || r.width < minSize || r.height < minSize || r.top < 0 || r.bottom > maxBottom) return false;
    if (r.left < minLeft || r.right > (window.innerWidth || 0) - 4) return false;
    if (anchor?.leftEl && isElementVisible(anchor.leftEl) && rectsOverlap(r, anchor.leftEl.getBoundingClientRect())) return false;
    if (anchor?.winControlsEl && isElementVisible(anchor.winControlsEl) && rectsOverlap(r, anchor.winControlsEl.getBoundingClientRect())) return false;
    return true;
  }

  function unmountTitlebarButton() {
    hideHansTooltip();
    removeTitlebarEntry?.();
    removeTitlebarEntry = null;
    mountedTitlebar = null;
    activeAnchorMode = null;
    titlebarResizeObserver?.disconnect();
    titlebarResizeObserver = null;
  }

  function unmountFloatingButton() {
    removeFloatingEntry?.();
    removeFloatingEntry = null;
  }

  function mountTitlebarButton(anchor) {
    if (!anchor || !anchor.container) return false;
    if (titlebarButton && titlebarButton.isConnected && titlebarButton.parentElement === anchor.container && activeAnchorMode === anchor.mode) {
      activeMenuAlign = anchor.menuAlign || 'end';
      if (verifyTitlebarButtonGeometry(titlebarButton, anchor)) return true;
      unmountTitlebarButton();
      return false;
    }
    unmountTitlebarButton();

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-hans-titlebar', '');
    btn.setAttribute('data-agy-hans-ui', '');
    btn.setAttribute('data-agy-hans-titlebar', '');
    btn.setAttribute('data-hans-anchor', anchor.mode);
    applyHansThemeTokens(btn);
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');

    // 严格对齐宿主原生图标按钮规格：
    // - 桌面版：28×28px、圆角 8px、无边框透明底、18×18 Material Symbols wght300 单色图标
    // - IDE：22×22px、圆角 5px、无边框透明底、16×16 单色图标
    const isIdeEntry = anchor.mode === 'ide';
    const sizePx = isIdeEntry ? '22px' : '28px';
    const desktopRadius = anchor.buttonRadius || '8px';
    Object.assign(btn.style, {
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      width: sizePx, height: sizePx, padding: '0',
      margin: isIdeEntry ? '0 2px 0 0' : '0',
      borderRadius: isIdeEntry ? '5px' : desktopRadius,
      border: 'none', background: 'transparent',
      alignSelf: isIdeEntry ? 'center' : 'auto',
      cursor: 'pointer', userSelect: 'none', flexShrink: '0',
    });
    btn.style.setProperty('-webkit-app-region', 'no-drag');
    if (isIdeEntry) {
      btn.style.setProperty('--agy-hans-fg', 'inherit');
      btn.style.setProperty('--agy-hans-hover-fg', 'inherit');
      btn.style.setProperty('--agy-hans-hover-bg', 'var(--vscode-toolbar-hoverBackground, rgba(90,93,94,0.31))');
    } else {
      btn.style.setProperty('--agy-hans-fg', 'var(--hans-icon)');
      btn.style.setProperty('--agy-hans-hover-fg', 'var(--hans-text)');
      btn.style.setProperty('--agy-hans-hover-bg', 'var(--hans-hover)');
    }
    btn.appendChild(createHansIcon(HANS_ICON_TRANSLATE, isIdeEntry ? 16 : 18));

    const onClick = (e) => {
      e.stopPropagation();
      hideHansTooltip();
      openOptionsMenu(btn, e.detail === 0);
    };
    const onKeyDown = (e) => {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        hideHansTooltip();
        if (!optionsMenu) openOptionsMenu(btn, true);
      }
    };
    const onPointerEnter = () => { if (!isIdeEntry) scheduleHansTooltip(btn, 300); };
    const onPointerLeave = () => { if (!isIdeEntry) hideHansTooltip(); };
    const onPointerDown = () => { if (!isIdeEntry) hideHansTooltip(); };
    const onBlur = () => { if (!isIdeEntry) hideHansTooltip(); };

    btn.addEventListener('click', onClick);
    btn.addEventListener('keydown', onKeyDown);
    if (!isIdeEntry) {
      btn.addEventListener('pointerenter', onPointerEnter);
      btn.addEventListener('pointerleave', onPointerLeave);
      btn.addEventListener('pointerdown', onPointerDown);
      btn.addEventListener('blur', onBlur);
    }

    const ref = anchor.insertBefore;
    anchor.container.insertBefore(btn, ref?.parentElement === anchor.container ? ref : null);
    titlebarButton = btn;
    activeAnchorMode = anchor.mode;
    activeMenuAlign = anchor.menuAlign || 'end';
    if (!verifyTitlebarButtonGeometry(btn, anchor)) {
      btn.remove();
      titlebarButton = null;
      activeAnchorMode = null;
      return false;
    }
    mountedTitlebar = anchor.titlebarEl;
    if (typeof ResizeObserver === 'function') {
      titlebarResizeObserver = new ResizeObserver(() => {
        if (!cancelled && mountedTitlebar === anchor.titlebarEl) syncEntryUI();
      });
      titlebarResizeObserver.observe(mountedTitlebar);
      titlebarResizeObserver.observe(btn);
    }
    removeTitlebarEntry = () => {
      hideHansTooltip();
      if (activeTriggerEl === btn) closeOptionsMenu();
      btn.remove();
      titlebarButton = null;
    };
    return true;
  }

  function mountFloatingButton() {
    if (toggleButton && toggleButton.isConnected) return true;
    unmountFloatingButton();
    if (!document.body) return false;
    if (/^data:/i.test(window.location?.href || '')) return false; // 启动闪屏页不放按钮
    try { if (window.top !== window) return false; } catch (_e) { return false; } // 仅顶层窗口

    const SIZE = 30;
    const DOUBLE_CLICK_MS = 250;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('data-agy-hans-ui', '');
    applyHansThemeTokens(btn);
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');
    Object.assign(btn.style, {
      position: 'fixed', zIndex: '2147483647', width: SIZE + 'px', height: SIZE + 'px',
      padding: '0', margin: '0', borderRadius: '50%', border: '1px solid var(--hans-border)',
      background: 'var(--hans-surface)', color: 'var(--hans-text)',
      fontSize: '12px', fontWeight: '600', lineHeight: '1', fontFamily: 'inherit',
      cursor: 'pointer', opacity: '0.92', userSelect: 'none', touchAction: 'none',
      boxShadow: 'var(--hans-shadow)', transition: 'opacity .15s', webkitAppRegion: 'no-drag',
    });
    btn.style.setProperty('-webkit-app-region', 'no-drag');

    const clamp = (v, max) => Math.max(4, Math.min(v, max - SIZE - 4));
    const placeAt = (left, top) => {
      // 窗口最小化时 innerWidth/innerHeight 为 0，忽略此次布局防止按钮永久瞬移到左上角。
      if ((window.innerWidth || 0) < SIZE + 8 || (window.innerHeight || 0) < SIZE + 8) return;
      btn.style.left = clamp(left, window.innerWidth) + 'px';
      btn.style.top = clamp(top, window.innerHeight) + 'px';
      btn.style.right = btn.style.bottom = 'auto';
    };
    let saved = null;
    try { saved = JSON.parse(loadPref(POS_KEY) || 'null'); } catch (_e) { /* ignore */ }
    if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) placeAt(saved.left, saved.top);
    else placeAt(window.innerWidth - SIZE - 16, window.innerHeight - SIZE - 72);

    // 单击延迟到确认不是双击后再切换语言；第二次点击则打开选项菜单
    let tapTimer = null;
    const toggleLang = () => setLang(lang === 'zh' ? 'en' : 'zh');
    const onTap = () => {
      if (tapTimer !== null) {
        clearTimeout(tapTimer);
        tapTimer = null;
        openOptionsMenu(btn);
        return;
      }
      tapTimer = setTimeout(() => { tapTimer = null; closeOptionsMenu(); toggleLang(); }, DOUBLE_CLICK_MS);
    };

    const onEnter = () => { btn.style.opacity = '1'; };
    const onLeave = () => { if (!drag) btn.style.opacity = '0.92'; };
    let drag = null;
    const onDown = (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const rect = btn.getBoundingClientRect();
      drag = { dx: e.clientX - rect.left, dy: e.clientY - rect.top, sx: e.clientX, sy: e.clientY, moved: false };
      try { btn.setPointerCapture(e.pointerId); } catch (_e) { /* ignore */ }
    };
    const onMove = (e) => {
      if (!drag) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 4) return;
      drag.moved = true;
      closeOptionsMenu();
      placeAt(e.clientX - drag.dx, e.clientY - drag.dy);
    };
    const onUp = (e) => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      try { btn.releasePointerCapture(e.pointerId); } catch (_e) { /* ignore */ }
      e.stopPropagation();
      if (moved) {
        savePref(POS_KEY, JSON.stringify({ left: parseFloat(btn.style.left), top: parseFloat(btn.style.top) }));
      } else {
        onTap();
      }
    };
    // 键盘（Enter / 空格）触发的 click 的 detail 为 0：立即切换；鼠标点击已在 pointerup 中处理
    const onClick = (e) => { e.stopPropagation(); if (e.detail === 0) toggleLang(); };
    // 右键或键盘菜单键：直接打开选项菜单
    const onContextMenu = (e) => { e.preventDefault(); e.stopPropagation(); openOptionsMenu(btn); };
    const onResize = () => {
      placeAt(parseFloat(btn.style.left), parseFloat(btn.style.top));
      if (activeTriggerEl === btn) positionOptionsMenu();
    };
    const onKeyDown = (e) => {
      if (e.key !== 'ArrowDown') return;
      e.preventDefault();
      e.stopPropagation();
      if (!optionsMenu) openOptionsMenu(btn, true);
    };

    btn.addEventListener('pointerenter', onEnter);
    btn.addEventListener('pointerleave', onLeave);
    btn.addEventListener('pointerdown', onDown);
    btn.addEventListener('pointermove', onMove);
    btn.addEventListener('pointerup', onUp);
    btn.addEventListener('lostpointercapture', () => { drag = null; });
    btn.addEventListener('keydown', onKeyDown);
    btn.addEventListener('click', onClick);
    btn.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('resize', onResize);

    document.body.appendChild(btn);
    toggleButton = btn;
    removeFloatingEntry = () => {
      if (tapTimer !== null) clearTimeout(tapTimer);
      window.removeEventListener('resize', onResize);
      if (activeTriggerEl === btn) closeOptionsMenu();
      btn.remove();
      toggleButton = null;
    };
    return true;
  }

  function syncEntryUI() {
    if (cancelled || !document.body) return;
    if (/^data:/i.test(window.location?.href || '')) return;
    try { if (window.top !== window) return; } catch (_e) { return; }

    if (entryPos === 'titlebar') {
      const anchor = findTitlebarAnchor();
      if (anchor && mountTitlebarButton(anchor)) {
        unmountFloatingButton();
        activeEntryMode = 'titlebar';
        fallbackActive = false;
        updateToggleUI();
        return;
      }
      unmountTitlebarButton();
      fallbackActive = true;
    } else {
      unmountTitlebarButton();
      fallbackActive = false;
    }

    if (mountFloatingButton()) {
      activeEntryMode = 'floating';
      updateToggleUI();
    }
  }

  function scheduleEntrySync(mutations) {
    if (!removeToggleUI || entrySyncTimer !== null) return;
    const entryDetached = (titlebarButton && !titlebarButton.isConnected) ||
      (toggleButton && !toggleButton.isConnected);
    if (!entryDetached) {
      if (entryPos !== 'titlebar') return;
      // 只有宿主结构变化才重试；失败的插入和圆钮自身更新会产生自己的变更通知。
      const hostChanged = mutations.some((mutation) => {
        if (mutation.target.closest?.('[data-agy-hans-ui]')) return false;
        if (mutation.type === 'attributes') {
          if (!['class', 'id', 'hidden'].includes(mutation.attributeName)) return false;
          return !mountedTitlebar || mountedTitlebar.contains(mutation.target) ||
            mutation.target.contains?.(mountedTitlebar);
        }
        if (mutation.type !== 'childList') return false;
        const isHostElement = (node) => node.nodeType === Node.ELEMENT_NODE &&
          node.getAttribute?.('data-agy-hans-ui') == null;
        if (mountedTitlebar && !mountedTitlebar.contains(mutation.target)) {
          if (activeAnchorMode !== 'desktop' && activeAnchorMode !== 'desktop-nav') return false;
          if (mutation.target.closest?.('[data-markdown-root], [data-testid="conversation-view"]')) return false;
          return Array.prototype.some.call(mutation.addedNodes, (node) =>
            isHostElement(node) && (
              node.matches?.('[data-testid="sidebar-search-button"], [data-testid="sidebar-toggle"]') ||
              !!node.querySelector?.('[data-testid="sidebar-search-button"], [data-testid="sidebar-toggle"]')
            ));
        }
        return Array.prototype.some.call(mutation.addedNodes, isHostElement) ||
          Array.prototype.some.call(mutation.removedNodes, isHostElement);
      });
      if (!hostChanged) return;
    }
    entrySyncTimer = setTimeout(() => {
      entrySyncTimer = null;
      syncEntryUI();
    }, 50);
  }

  function mountToggleUI() {
    if (removeToggleUI || !document.body) return;
    if (/^data:/i.test(window.location?.href || '')) return;
    try { if (window.top !== window) return; } catch (_e) { return; }

    ensureHansTheme();
    const onDocPointerDown = (e) => {
      const trigger = activeTriggerEl || currentTriggerButton();
      const inTrigger = trigger && (e.target === trigger || trigger.contains?.(e.target));
      if (optionsMenu && !optionsMenu.contains(e.target) && !inTrigger) closeOptionsMenu();
    };
    // 点击智能体侧栏等跨域子帧不会触发本页 pointerdown，窗口失焦时同样收起菜单与悬浮提示。
    const onWindowBlur = () => {
      hideHansTooltip();
      closeOptionsMenu();
    };
    const onKeyDown = (e) => {
      if (e.key === 'Tab' && optionsMenu) closeOptionsMenu(true);
      if (e.key === 'Escape') {
        hideHansTooltip();
        if (optionsMenu) {
          e.preventDefault();
          e.stopPropagation();
          closeOptionsMenu(true);
        }
      }
    };
    const onViewportChange = () => {
      hideHansTooltip();
      syncEntryUI();
      positionOptionsMenu();
    };
    const onBridgeReady = () => {
      syncBridgeEntryChoice();
      updateToggleUI();
    };

    window.addEventListener('resize', onViewportChange);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('fullscreenchange', onViewportChange);
    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('antigravity-hans-bridge-ready', onBridgeReady);

    syncEntryUI();

    removeToggleUI = () => {
      if (entrySyncTimer !== null) clearTimeout(entrySyncTimer);
      entrySyncTimer = null;
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('fullscreenchange', onViewportChange);
      document.removeEventListener('pointerdown', onDocPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('antigravity-hans-bridge-ready', onBridgeReady);
      hideHansTooltip();
      closeOptionsMenu();
      unmountTitlebarButton();
      unmountFloatingButton();
      hansThemeStyle?.remove();
      hansThemeStyle = null;
      activeEntryMode = null;
      activeAnchorMode = null;
      removeToggleUI = null;
    };
    if (hasBridge()) void probeBridge();
  }

  function run() {
    if (cancelled) return;
    if (updating) restoreOriginals();
    if (lang === 'zh') {
      applyIdeNlsMessages();
      applyChinese(updating);
    }
    // 控制台可用：__antigravityZhSetLang('en') / __antigravityZhSetLang('zh')
    window.__antigravityZhSetLang = setLang;
    window.__antigravityZhExitAndRestore = exitAndRestore;
    startPreferenceSync();

    flushScheduler = createFlushScheduler((batchNodes, batchElements) => {
      if (cancelled || lang !== 'zh') return;
      for (const node of batchNodes) translateNode(node);
      for (const element of batchElements) translateElement(element);
    });

    observer = new MutationObserver((mutations) => {
      scheduleEntrySync(mutations);
      if (lang !== 'zh') return;
      const nodesToTranslate = [];
      const elementsToTranslate = [];

      for (const mutation of mutations) {
        if (mutation.type === 'characterData') {
          const target = mutation.target;
          target.__zh_patched = false;
          const parent = target.parentElement;
          const welcome = parent?.closest?.('[data-testid="coordinator-welcome"]');
          if (welcome) {
            welcome.__zh_patched = false;
            nodesToTranslate.push(welcome);
            continue;
          }
          const description = parent?.closest?.('[data-testid="menu-option-description"]');
          if (description?.closest?.('[data-mention-menu]')) {
            description.__zh_patched = false;
            nodesToTranslate.push(description);
          } else {
            const cardDescription = parent?.closest?.('[data-testid="customization-card"] .text-sm.text-muted-foreground.truncate');
            const composedRoot = !cardDescription && parent ? findComposedMutationRoot(parent) : null;
            if (cardDescription) {
              cardDescription.__zh_patched = false;
              nodesToTranslate.push(cardDescription);
            } else if (composedRoot) {
              composedRoot.__zh_patched = false;
              nodesToTranslate.push(composedRoot);
            } else {
              nodesToTranslate.push(target);
            }
          }
        } else if (mutation.type === 'attributes') {
          const target = mutation.target;
          // 共用提示可能在正文挂载后才绑定名称，解绑后也要恢复普通提示的翻译。
          if (mutation.attributeName === 'aria-describedby') {
            if (target.matches(pluginUpdateNameSelector)) {
              for (const tip of document.querySelectorAll('[role="tooltip"][id]')) nodesToTranslate.push(tip);
            }
            continue;
          }
          target.__zh_patched = false;
          // 容器身份变化时要重新扫描整个子树；仅翻译属性本身会漏掉此前
          // 因未命中白名单而尚未处理的 Settings 子节点。
          if (mutation.attributeName === 'class' || mutation.attributeName === 'id' ||
            mutation.attributeName === 'role' || mutation.attributeName === 'data-testid' ||
            mutation.attributeName === 'data-markdown-root' || mutation.attributeName === 'data-print-root' ||
            mutation.attributeName === 'data-bubble-side') {
            nodesToTranslate.push(target);
          } else {
            elementsToTranslate.push(target);
          }
        } else {
          const welcome = mutation.target.nodeType === Node.ELEMENT_NODE &&
            mutation.target.closest?.('[data-testid="coordinator-welcome"]');
          if (welcome) {
            welcome.__zh_patched = false;
            nodesToTranslate.push(welcome);
            continue;
          }
          const description = mutation.target.nodeType === Node.ELEMENT_NODE &&
            mutation.target.closest?.('[data-testid="menu-option-description"]');
          if (description?.closest?.('[data-mention-menu]')) {
            description.__zh_patched = false;
            nodesToTranslate.push(description);
            continue;
          }
          const cardDescription = mutation.target.nodeType === Node.ELEMENT_NODE &&
            mutation.target.closest?.('[data-testid="customization-card"] .text-sm.text-muted-foreground.truncate');
          if (cardDescription) {
            cardDescription.__zh_patched = false;
            nodesToTranslate.push(cardDescription);
            continue;
          }
          const composedRoot = mutation.target.nodeType === Node.ELEMENT_NODE
            ? findComposedMutationRoot(mutation.target)
            : null;
          if (composedRoot) {
            composedRoot.__zh_patched = false;
            nodesToTranslate.push(composedRoot);
          }
          for (const node of mutation.addedNodes) {
            nodesToTranslate.push(node);
          }
        }
      }

      if (nodesToTranslate.length > 0 || elementsToTranslate.length > 0) {
        flushScheduler.schedule(nodesToTranslate, elementsToTranslate);
      }
    });
    observer.observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      // 监听容器身份变化。Settings 页面经常先挂载空节点，再异步补 class/id。
      attributeFilter: ['aria-label', 'aria-describedby', 'title', 'placeholder', 'alt', 'class', 'id', 'role', 'data-testid', 'data-markdown-root', 'data-print-root', 'data-bubble-side', 'hidden'],
    });
    mountToggleUI();
  }

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', run, { once: true });
  } else {
    run();
  }
})();
