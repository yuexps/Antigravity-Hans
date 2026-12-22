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
    /* __IDE_NLS_ENTRIES__ */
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
    /* __PHRASES_ENTRIES__ */
  ]);

  // 根据长度倒序排序
  /* __RULES_MODULE__ */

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
