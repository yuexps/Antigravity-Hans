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
