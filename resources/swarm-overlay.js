(() => {
  const hostPattern = new RegExp("^swarm--swarm_board-[a-z0-9]{1,16}$", 'i');
  if (typeof window === 'undefined' || window.location?.protocol !== 'plugin:' ||
      !hostPattern.test(window.location.hostname) ||
      !['', '/'].includes(window.location.pathname)) return;

  const fingerprint = window.__antigravityZhPatchRequestedFingerprint || "swarm-20261123-r1";
  if (window.__antigravityZhPatchInstalled === true && window.__observedDocument === document &&
      window.__antigravityZhPatchFingerprint === fingerprint) return;
  if (typeof window.__antigravityZhPatchCleanup === 'function') window.__antigravityZhPatchCleanup();

  const markers = [
    "[data-testid=\"swarm-tabs\"]",
    "[data-testid=\"swarm-empty-state\"]",
  ];
  // 仅针对插件自身控件选择器翻译，排除成员名、消息正文、路径、原始文件与叙述者生成内容
  const textSelectors = [
    "[data-testid=\"swarm-loading\"]",
    "#live-label",
    "[data-testid=\"swarm-tab-overview\"]",
    "[data-testid=\"swarm-tab-feed\"]",
    "[data-testid=\"swarm-tab-members\"]",
    "[data-testid=\"swarm-tab-graph\"]",
    "[data-testid=\"swarm-tab-raw\"]",
    "#ov-label .ov-label-text",
    "#ov-mode",
    "#ov-footer .ov-hint > span",
    "#ov-open-coord",
    "#f-agent option[value=\"\"]",
    "#f-mention option[value=\"\"]",
    "#f-mention option[value=\"@none\"]",
    "#f-mention option[value=\"@all\"]",
    "#f-channel option[value=\"\"]",
    "#filters label.switch",
    "#jump-latest",
    "#replay-live",
    "#replay-timing option",
    "#tab-graph label.switch",
    "#tab-graph .legend-item",
    "#raw-copy-label",
    "#empty-title",
    "#empty-body",
    "#empty .empty-hint",
    "[data-testid=\"swarm-feed-empty\"]",
    "[data-testid=\"swarm-unread-divider\"]",
    "[data-testid=\"swarm-message-more\"]",
    "[data-testid=\"swarm-overview-badge\"]",
    "[data-testid=\"swarm-overview-stale\"]",
    "[data-testid=\"swarm-onboarding\"] .o2-onb-h",
    "[data-testid=\"swarm-onboarding\"] .o2-onb-steps",
    "[data-testid=\"swarm-onboarding\"] .o2-onb-wait",
    ".o2-msec > span",
    ".o2-mret > span:first-child",
    ".o2-mrow.working .o2-mstat.info",
    ".o2-mrow.needs_you .o2-mstat.warn",
    ".o2-team > .o2-h",
    ".o2-team .o2-lb > b",
    ".o2-br > .o2-h",
    ".o2-none",
    ".o2-team .o2-m.all",
    ".o2-more",
    ".o2-tvh > b",
    ".o2-progt",
    ".o2-pchip",
    ".o2-qhdr",
    ".o2-doneempty",
    ".o2-tprog.rev",
  ];
  const attributeSelectors = [
    "[data-testid=\"swarm-live\"]",
    "[data-testid=\"swarm-tabs\"]",
    "[data-testid=\"swarm-overview-system\"]",
    "[data-testid=\"swarm-search\"]",
    "[data-testid=\"swarm-filter-toggle\"]",
    "[data-testid=\"swarm-channel-tabs\"]",
    "#f-agent",
    "#f-mention",
    "#f-channel",
    "#agents",
    "#replay-start",
    "#replay-back",
    "#replay-play",
    "#replay-fwd",
    "#replay-slider",
    "#replay-live",
    "#replay-timing",
    "#replay-speed",
    "#g-hide-inactive",
    "#filters label.switch",
    "#tab-graph label.switch",
    "#raw-copy",
    "[data-testid=\"swarm-overview-badge\"]",
    ".o2-msin",
    ".o2-crew",
    ".o2-team .o2-m.all",
    ".o2-tvx",
    ".o2-tvnav",
    ".o2-tvstrip",
  ];
  const phrases = new Map([
    ["Active", "活跃"],
    ["All", "全部"],
    ["All channels", "所有频道"],
    ["All workers", "所有成员"],
    ["Blocked", "受阻"],
    ["Board", "消息板"],
    ["Channels", "频道"],
    ["Clear filters", "清除筛选"],
    ["Close", "关闭"],
    ["Coordinator", "协调员"],
    ["Coordinator · Working", "协调员 · 工作中"],
    ["Copied", "已复制"],
    ["Copy", "复制"],
    ["Copy failed", "复制失败"],
    ["Copy to clipboard", "复制到剪贴板"],
    ["Done", "已完成"],
    ["Each takes a task, and they run in parallel.", "每个成员负责一项任务，并行工作。"],
    ["Even pacing", "等间隔"],
    ["Filter by channel", "按频道筛选"],
    ["Filter by poster", "按发送者筛选"],
    ["Filter by recipient", "按接收者筛选"],
    ["Filter by worker", "按成员筛选"],
    ["Filters", "筛选"],
    ["Filters (active)", "筛选（已启用）"],
    ["Follow", "跟随"],
    ["Frames", "帧"],
    ["From anyone", "来自任意成员"],
    ["Goal", "目标"],
    ["Graph", "关系图"],
    ["Hide inactive", "隐藏非活跃成员"],
    ["Hide killed and inactive members from the graph", "在关系图中隐藏已退出和非活跃的成员"],
    ["In review", "审核中"],
    ["Jump to start", "跳至开头"],
    ["Keep the newest post in view", "始终显示最新消息"],
    ["Latest", "最新"],
    ["Live", "实时"],
    ["Looking for this conversation's swarm…", "正在查找此对话的智能体群组…"],
    ["Lost contact with the swarm sidecar; retrying", "与群组面板的连接已断开，正在重试"],
    ["Many workers", "多个成员"],
    ["Members", "成员"],
    ["Narrator's page", "叙述者页面"],
    ["Narrator’s page", "叙述者页面"],
    ["Needs you", "需要你"],
    ["New", "新消息"],
    ["Next", "下一项"],
    ["Next post", "下一条消息"],
    ["Next post (→)", "下一条消息（→）"],
    ["No posts match", "没有匹配的消息"],
    ["No posts yet", "暂无消息"],
    ["No swarm in this conversation", "当前对话没有智能体群组"],
    ["No tasks completed yet.", "暂无已完成的任务。"],
    ["Nothing blocked", "没有受阻事项"],
    ["Nothing planned", "没有计划中的事项"],
    ["Nothing running", "没有进行中的事项"],
    ["Now", "现在"],
    ["One board", "一个消息板"],
    ["One goal", "一个目标"],
    ["Open coordinator chat", "打开协调员对话"],
    ["Open this pane from a conversation to see its swarm. Swarms started there appear here automatically; start one with", "从对话中打开此面板即可查看智能体群组。该对话中启动的群组会自动显示在这里；使用"],
    ["Overview", "概览"],
    ["Pause replay", "暂停回放"],
    ["Planned next", "接下来计划"],
    ["Play / pause replay (space)", "播放或暂停回放（空格）"],
    ["Play replay", "播放回放"],
    ["Posts to the swarm board will appear here as members talk.", "成员交流时，发送到群组消息板的内容会显示在这里。"],
    ["Previous", "上一项"],
    ["Previous post", "上一条消息"],
    ["Previous post (←)", "上一条消息（←）"],
    ["Progress", "进度"],
    ["Raw", "原始数据"],
    ["Real-time gaps", "按真实时间间隔"],
    ["Reconnecting", "正在重新连接"],
    ["Replay pacing", "回放节奏"],
    ["Replay position", "回放位置"],
    ["Replay speed", "回放速度"],
    ["Retired", "已退出"],
    ["Retry narrator's page", "重试叙述者页面"],
    ["Running", "进行中"],
    ["Scrub through board posts", "浏览消息板记录"],
    ["Search", "搜索"],
    ["Search members", "搜索成员"],
    ["Search posts", "搜索消息"],
    ["Show everything and follow live", "显示全部内容并实时跟随"],
    ["Show less", "收起"],
    ["Show more", "展开"],
    ["Show or hide each member's posts", "显示或隐藏各成员的消息"],
    ["Show posts by one member", "显示某个成员的消息"],
    ["Show posts in one channel", "显示某个频道的消息"],
    ["Show posts that call on one member", "显示提及某个成员的消息"],
    ["Standing by", "待命"],
    ["Swarm views", "智能体群组视图"],
    ["Swarms started in this conversation appear here automatically, with their board, members and @mention graph. Start one with", "在此对话中启动的智能体群组会自动显示在这里，包括消息板、成员和 @提及关系图。使用"],
    ["System alerts", "系统提醒"],
    ["Team", "团队"],
    ["The coordinator splits it into tasks.", "协调员将目标拆分为任务。"],
    ["The narrator is updating the overview", "叙述者正在更新概览"],
    ["The narrator is waiting for new board posts", "叙述者正在等待消息板的新内容"],
    ["The narrator was killed; the overview no longer updates", "叙述者已停止，概览不再更新"],
    ["The team", "团队"],
    ["Threads", "任务线"],
    ["To @all", "发给 @all"],
    ["To anyone", "发给任意成员"],
    ["To no one", "未提及任何人"],
    ["Try a different search or member filter.", "请尝试其他搜索内容或成员筛选条件。"],
    ["Updates automatically", "自动更新"],
    ["Updates land here. You step in only when asked.", "进展会显示在这里，只有需要时才请你参与。"],
    ["Waiting for the first update", "正在等待首次更新"],
    ["Want this view different? Tell the coordinator.", "想调整此视图？请告诉协调员。"],
    ["Watching for a swarm", "正在等待智能体群组"],
    ["Working", "工作中"],
    ["Your swarm is starting", "智能体群组正在启动"],
    ["narrator's page · AI-generated", "叙述者页面 · AI 生成"],
    ["overview · from the narrator's notes", "概览 · 来自叙述者的笔记"],
    ["overview · from the narrator’s notes", "概览 · 来自叙述者的笔记"],
    ["paused: error", "已暂停：出错"],
    ["paused: quota", "已暂停：额度不足"],
    ["posted with no mention", "发帖时未提及他人"],
    ["stale", "未更新"],
    ["stopped", "已停止"],
    ["tasks done", "项任务已完成"],
    ["updating", "更新中"],
    ["watching", "等待中"],
  ]);

  const originals = new WeakMap();
  const originalAttrs = new WeakMap();
  const trackedTexts = new Set();
  const trackedAttrs = new Set();
  let observer, bootObserver, bootTimer, timer, requestTimer;
  let cancelled = false;
  let lang = 'zh';
  try { if (window.localStorage?.getItem('antigravityHansLang') === 'en') lang = 'en'; } catch (_e) { /* unavailable */ }

  function translate(value, node) {
    const text = value.trim();
    if (node?.parentElement?.id === 'empty-body' && text === '.') return value.replace('.', '。');
    let result = phrases.get(text);
    const parent = node?.parentElement;
    let match;
    if (!result && parent?.matches?.('.o2-pchip')) {
      if ((match = text.match(/^(\d+) needs? you$/))) result = `${match[1]} 项需要你参与`;
      else if ((match = text.match(/^(\d+) blocked$/))) result = `${match[1]} 项受阻`;
      else if ((match = text.match(/^(\d+) threads? open$/))) result = `${match[1]} 条任务线未结束`;
      else if ((match = text.match(/^(\d+) active$/))) result = `${match[1]} 项进行中`;
    } else if (!result && parent?.matches?.('.o2-progt > b') &&
        (match = text.match(/^(\d+) of (\d+)$/))) {
      result = `${match[1]} / ${match[2]}`;
    } else if (!result && parent?.matches?.('.o2-qhdr') && (match = text.match(/^Up next · (\d+)$/))) {
      result = `接下来 · ${match[1]}`;
    }
    const more = text.match(/^\+(\d+) more$/);
    if (!result && more) result = `还有 ${more[1]} 项`;
    return result ? value.replace(text, () => result) : value;
  }

  function processText(node, apply) {
    if (node.parentElement?.closest('code, pre, script, style, [contenteditable="true"]')) return;
    const value = node.nodeValue || '';
    const record = originals.get(node);
    if (!apply) {
      if (record && value === record.translated) node.nodeValue = record.original;
      originals.delete(node);
      trackedTexts.delete(node);
      return;
    }
    if (record && value === record.translated) return;
    const next = translate(value, node);
    if (next !== value) {
      originals.set(node, { original: value, translated: next });
      trackedTexts.add(node);
      node.nodeValue = next;
    }
  }

  function processAttributes(element, apply) {
    let records = originalAttrs.get(element);
    for (const attr of ['title', 'aria-label', 'placeholder']) {
      const value = element.getAttribute(attr);
      const record = records?.get(attr);
      if (!apply) {
        if (record && value === record.translated) element.setAttribute(attr, record.original);
        records?.delete(attr);
        continue;
      }
      if (!value || (record && value === record.translated)) continue;
      const next = translate(value);
      if (next !== value) {
        if (!records) originalAttrs.set(element, (records = new Map()));
        records.set(attr, { original: value, translated: next });
        trackedAttrs.add(element);
        element.setAttribute(attr, next);
      }
    }
    if (!apply) trackedAttrs.delete(element);
  }

  function refresh(apply = lang === 'zh') {
    if (!apply) {
      // 直接按追踪集合还原，动态状态类（如 .working/.needs_you）移除后也能彻底还原。
      for (const node of [...trackedTexts]) processText(node, false);
      for (const element of [...trackedAttrs]) processAttributes(element, false);
      return;
    }
    for (const root of document.querySelectorAll(textSelectors.join(','))) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) processText(node, true);
    }
    for (const element of document.querySelectorAll(attributeSelectors.join(','))) processAttributes(element, true);
  }

  function setLang(next) {
    if (next !== 'en' && next !== 'zh') return;
    if (next === lang) return;
    lang = next;
    refresh(next === 'zh');
  }

  function onMessage(event) {
    let topWindow;
    try { topWindow = window.top; } catch (_e) { return; }
    if (event.source !== topWindow || !event.data || event.data.type !== 'antigravity-hans-preferences-state') return;
    if (event.origin !== 'null' && event.origin !== 'vscode-file://vscode-app') {
      const m = typeof event.origin === 'string' && event.origin.match(/^https?:\/\/(?:127\.0\.0\.1|localhost):(\d{1,5})$/);
      if (!m || Number(m[1]) < 1 || Number(m[1]) > 65535) return;
    }
    setLang(event.data.lang);
  }

  function requestPreferences() {
    try { if (window.top && window.top !== window) window.top.postMessage({ type: 'antigravity-hans-preferences-request' }, '*'); }
    catch (_e) { /* parent unavailable */ }
  }

  function startObserver() {
    window.__antigravityZhPatchInstalled = true;
    window.__observedDocument = document;
    window.__antigravityZhPatchFingerprint = fingerprint;
    refresh();
    observer = new MutationObserver(() => {
      if (cancelled || lang !== 'zh' || timer !== undefined) return;
      timer = setTimeout(() => { timer = undefined; if (!cancelled) refresh(); }, 40);
    });
    observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['title', 'aria-label', 'placeholder'] });
    window.addEventListener('message', onMessage);
    requestPreferences();
    requestTimer = setInterval(requestPreferences, 3000);
  }

  function boot() {
    if (cancelled) return;
    if (markers.every((selector) => document.querySelector(selector))) {
      startObserver();
      return;
    }
    // SPA 慢挂载或热更新时短暂等待标记节点就绪，避免静默漏翻。
    if (typeof MutationObserver !== 'function' || !document.documentElement) return;
    bootObserver = new MutationObserver(() => {
      if (cancelled) { bootObserver?.disconnect(); return; }
      if (!markers.every((selector) => document.querySelector(selector))) return;
      bootObserver.disconnect();
      bootObserver = undefined;
      if (bootTimer !== undefined) { clearTimeout(bootTimer); bootTimer = undefined; }
      startObserver();
    });
    bootObserver.observe(document.documentElement, { subtree: true, childList: true });
    bootTimer = setTimeout(() => {
      bootTimer = undefined;
      bootObserver?.disconnect();
      bootObserver = undefined;
    }, 10000);
  }

  window.__antigravityZhPatchCleanup = () => {
    cancelled = true;
    observer?.disconnect();
    bootObserver?.disconnect();
    if (bootTimer !== undefined) clearTimeout(bootTimer);
    if (timer !== undefined) clearTimeout(timer);
    if (requestTimer !== undefined) clearInterval(requestTimer);
    window.removeEventListener('DOMContentLoaded', boot);
    window.removeEventListener('message', onMessage);
    refresh(false);
    window.__antigravityZhPatchInstalled = false;
    delete window.__antigravityZhPatchFingerprint;
  };
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
