import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import './swarm-overlay.test.mjs';

const source = fs.readFileSync(new URL('../resources/antigravity-hans-overlay.js', import.meta.url), 'utf8');
const context = { window: { addEventListener() {}, removeEventListener() {}, location: { pathname: '/', href: 'http://127.0.0.1/' } }, document: { readyState: 'loading' } };
vm.createContext(context);
vm.runInContext(source.replace('  function run() {', '  globalThis.translateForTest = translate; globalThis.translateElementForTest = translateElement; globalThis.translateNodeForTest = translateNode; globalThis.isInAntigravityContainerForTest = isInAntigravityContainer; globalThis.createFlushSchedulerForTest = createFlushScheduler; globalThis.restoreProtectedCustomizationNamesForTest = restoreProtectedCustomizationNames; globalThis.translateKnownSlashDescriptionForTest = translateKnownSlashDescription; globalThis.translateCoordinatorWelcomeForTest = translateCoordinatorWelcome; globalThis.shouldSkipSubtreeForTest = shouldSkipSubtree;\n  function run() {'), context);
const translate = context.translateForTest;

test('updated overlays replace their observer and use the requested fingerprint', () => {
  const fresh = { window: { addEventListener() {}, removeEventListener() {} }, document: { readyState: 'loading' } };
  vm.createContext(fresh);
  fresh.window.__antigravityZhPatchRequestedFingerprint = 'first';
  vm.runInContext(source, fresh);
  const previousCleanup = fresh.window.__antigravityZhPatchCleanup;
  fresh.window.__antigravityZhPatchRequestedFingerprint = 'second';
  vm.runInContext(source, fresh);
  assert.equal(fresh.window.__antigravityZhPatchFingerprint, 'second');
  assert.notEqual(fresh.window.__antigravityZhPatchCleanup, previousCleanup);
  const currentCleanup = fresh.window.__antigravityZhPatchCleanup;
  vm.runInContext(source, fresh);
  assert.equal(fresh.window.__antigravityZhPatchCleanup, currentCleanup, 'same version installed a duplicate observer');
});

test('permission targets survive both initial translation and observer reprocessing', () => {
  const targets = ['/workspace/10 files/30 minutes.txt', "rm -rf '/tmp/10 files'", 'https://example.test/10 files?q=30 minutes', "printf '$& $$ $` $\u0027'", "tool('10 files')\nnext command", '复制中文和10 files', 'Last 7 days', 'Last 7 天'];
  for (const target of targets) {
    const inputs = [
      `Requesting permission to running this command outside the sandbox ${target}`,
      `Requesting permission to read access to this path ${target}`,
      `Requesting permission to using this MCP tool ${target}`,
      `Requesting permission to run (unsandboxed) ${target}`,
      `Requesting permission to read ${target}`,
      `Agent needs permission to execute JavaScript on ${target}`,
      `Agent needs permission to act on ${target}`,
      `Yes, save rule for '${target}' in this conversation`,
      `Yes, save rule for '${target}' in this project`,
      `Yes, and always allow '${target}' in this conversation`,
      `Yes, and always allow '${target}' in this workspace`,
      `Conflicts with your configured Ask permission: ${target}`,
      `Requires manual confirmation: ${target}`,
      `Allow ${target}`,
    ];
    for (const input of inputs) {
      const result = translate(input);
      assert.ok(result.includes(target), `${input} -> ${result}`);
      assert.equal(translate(result), result, 'observer reprocessing changed an authorization target');
      assert.ok(!result.includes('在在'), 'scope prefix duplicated');
    }
  }
  assert.equal(translate('Requesting permission to running this command outside the sandbox echo ok'), '正在请求权限：在沙盒外运行此命令 echo ok');
  const unknown = 'Requesting permission to unknown new action /10 files';
  assert.equal(translate(unknown), unknown);
});

test('2.23.0 normal app controls and safety policies are localized', () => {
  for (const [input, expected] of [
    ['Code Search', '代码搜索'], ['Add to Chat', '添加到对话'], ['Chief of Staff', '统筹助手'],
    ['Manage Hooks', '管理 Hook'], ['Sandbox Allow Network', '允许沙盒访问网络'],
    ['Agent always asks for review.', '智能体始终请求审查。'], ['Reject Step', '拒绝步骤'],
    ['New Window', '新建窗口'], ['Select branch', '选择分支'],
    ['Vetted (Preview)', '安全审核（预览）'], ['Automatic Check for Updates', '自动检查更新'],
    ['Browser Actuation Permissions', '浏览器操作权限'], ['Terms of Service & Data Use', '服务条款与数据使用'],
    ['Allow read access to this path?', '允许读取此路径？'], ['Save rule to always allow running this command?', '保存规则以始终允许运行此命令？'],
    ['Explored, ran command', '已探索，已运行命令'], ['Explored, edited files', '已探索，已编辑文件'],
    ['Worked for 1h 20m', '已工作 1 小时 20 分钟'], ['Stopped after 45s', '工作 45 秒后停止'],
    ['Thinking for 3s', '正在思考（3 秒）'], ['3 files changed', '3 个文件已更改'],
  ]) assert.equal(translate(input), expected);
});

test('2.26.0 normal app settings and popovers are localized', () => {
  for (const [input, expected] of [
    ['Give Feedback', '提供反馈'],
    ['Open Editor Settings', '打开编辑器设置'],
    ['Inherit Global', '继承全局权限'],
    ['Strong', '增强'],
    ['Volume', '音量'],
    ['Notice', '提示'],
    ['Unavailable', '不可用'],
    ['View Usage', '查看用量'],
    ['View plans', '查看方案'],
    ['Use Global Settings', '使用全局设置'],
    ['Search Projects', '搜索项目'],
    ['Other Customizations', '其他自定义项'],
    ['tokens (', 'Token ('],
    ['Inherits your Global Permissions when working in these conversations.', '在这些对话中工作时继承您的全局权限。'],
    ['Select project, current: No Project', '选择项目，当前：无项目'],
    ['Agent permissions preset selector, current: Default', '智能体权限预设选择器，当前：默认'],
    ['Select model, current: Gemini 3.8 Flash High', '选择模型，当前：Gemini 3.8 Flash 高'],
    ['Rules: 540 tokens', '规则：540 个 Token'],
    ['Skills: 170 tokens', '技能：170 个 Token'],
    ['Delete plugin', '删除插件'],
    ['Toggle Android CLI', '切换 Android CLI'],
    ['Windows Subsystem for Linux', '适用于 Linux 的 Windows 子系统'],
    ['5mo', '5 个月前'],
    ['See 6 more', '查看其余 6 个'],
    ['Install Google Docs', '安装 Google Docs'],
    ['More actions for Android CLI', 'Android CLI 的更多操作'],
  ]) assert.equal(translate(input), expected);
});

test('WSL provisioning translates status while preserving the distro name', () => {
  const name = 'Ubuntu 10 files';
  for (const input of [`Setting up WSL: ${name}`, `Installing into ${name}…`]) {
    const output = translate(input);
    assert.ok(output.includes(name));
    assert.equal(translate(output), output);
  }
  assert.equal(translate('Downloading the Antigravity binary…'), '正在下载 Antigravity 程序…');
});

test('recent-day filters translate fully and repair partially translated labels', () => {
  for (const input of ['Last 7 days', 'Last 7 天', 'Last 1 day', 'Last 30 days', ' Last 30 天 ']) {
    const count = input.match(/\d+/)[0];
    const expected = input.replace(input.trim(), `最近 ${count} 天`);
    const output = translate(input);
    assert.equal(output, expected);
    assert.equal(translate(output), output, 'observer reprocessing changed a translated time filter');
  }
  assert.equal(translate('Last Updated'), '最近更新');
  assert.equal(translate('Last Prompt'), '最近提示词');
});

test('attribute mutations inside skipped code/user content are not translated', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  let altered = false;
  const element = { nodeType: 1, closest(selector) { return selector.includes('script, style') ? this : null; }, getAttribute() { return 'Code Search'; }, setAttribute() { altered = true; } };
  context.translateElementForTest(element);
  assert.equal(altered, false);

  const attrs = new Map([['placeholder', '(tell the agent what to do instead)'], ['aria-label', 'Edit permission target']]);
  const textarea = {
    nodeType: 1,
    parentElement: { closest() { return null; } },
    closest() { return null; },
    getAttribute(name) { return attrs.get(name); },
    setAttribute(name, val) { attrs.set(name, val); },
  };
  context.translateElementForTest(textarea);
  assert.equal(attrs.get('placeholder'), '（告诉智能体接下来该做什么）');
  assert.equal(attrs.get('aria-label'), '编辑权限目标');
});

test('split Also includes prompt is reordered while keeping links', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  const textA = { nodeType: 3, nodeValue: 'Also includes ' };
  const link = { nodeType: 1 };
  const textB = { nodeType: 3, nodeValue: ' ' };
  const textC = { nodeType: 3, nodeValue: 'when working ' };
  const textD = { nodeType: 3, nodeValue: 'in these conversations' };
  const textE = { nodeType: 3, nodeValue: '.' };
  const element = {
    nodeType: 1,
    textContent: 'Also includes Global Permissions when working in these conversations. Learn more.',
    childNodes: [textA, link, textB, textC, textD, textE],
    closest() { return null; },
    getAttribute() { return null; },
    setAttribute() {},
  };
  context.translateElementForTest(element);
  assert.equal(textA.nodeValue, '在这些对话中工作时，还包括');
  assert.equal(textC.nodeValue, '');
  assert.equal(textD.nodeValue, '');
  assert.equal(textE.nodeValue, '。');
});

test('2.5.5 IDE chrome strings are localized', () => {
  for (const [input, expected] of [
    ['AI may make mistakes. Double-check all generated code.', 'AI 可能会出错，请仔细核对生成的代码。'],
    ['Agent Conversation', '智能体对话'],
    ['AI Shortcuts', 'AI 快捷方式'],
    ['Agent', '智能体'],
    ['Start', '启动'],
    ['Antigravity - Settings', 'Antigravity - 设置'],
    ['Back to Agent', '返回智能体'],
    ['Workflows', '工作流'],
    ['Customization', '自定义项'],
    ['Rules help guide the behavior of Agent.', '规则用于指导智能体的行为。'],
    ['Customize Agent to get a better, more personalized experience.', '自定义智能体，获得更好、更个性化的体验。'],
    ['Workflows are saved prompts that Agent can follow. To trigger a workflow, type "/" in Agent.', '工作流是智能体可以遵循的已保存提示词。要触发工作流，请在智能体中输入“/”。'],
  ]) assert.equal(translate(input), expected);
});

test('2.6.0 IDE settings options and placeholders preserve commands and identifiers', () => {
  const pairs = [
    ['Bottom Panel', '底部面板'],
    ['Side Panel', '侧边面板'],
    ['Antigravity Settings', 'Antigravity 设置'],
    ['Antigravity Tab Settings', 'Antigravity 标签页设置'],
    ['Tab Settings', '标签页设置'],
    ['Settings - ', '设置 - '],
    ['Voice engine', '语音引擎'],
    ['Voice engine address', '语音引擎地址'],
    ['Default (Mendel)', '默认（Mendel）'],
    ['Whatever the voice-engine-addr flag serves you.', '使用由 voice-engine-addr 参数提供的语音引擎。'],
    ['Type a voice variant name, such as rev27.', '输入语音变体名称，例如 rev27。'],
    ['Git-on-Borg repository used when creating a new Cog workspace from your initial prompt (e.g., chromium/src or android/platform/superproject).', '用于根据你的初始提示创建 Cog 工作区的 Git-on-Borg 仓库（例如 chromium/src 或 android/platform/superproject）。'],
    ['Optional branch or ref used when creating a new Cog workspace (defaults to main if unset).', '创建新 Cog 工作区时可选的分支或引用（未设置时默认为 main）。'],
    ['e.g., chromium/src', '例如 chromium/src'],
    ['e.g., main or refs/heads/main', '例如 main 或 refs/heads/main'],
    ['example:\nsource ~/.jetski_shell_setup', '示例：\nsource ~/.jetski_shell_setup'],
    ['example:\r\nsource ~/.jetski_shell_setup', '示例：\r\nsource ~/.jetski_shell_setup'],
  ];
  for (const [input, expected] of pairs) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected, 'observer reprocessing changed the translation');
  }
  for (const name of ['Fig', 'Piper (g4)', 'Cog (GoB)', 'Google Chrome', 'chromium/src', 'refs/heads/main']) {
    assert.equal(translate(name), name);

  }
});



test('2.6.0 IDE account, quota and settings controls are localized', () => {
  const pairs = [
    ['You cannot sign out from Remote Control. Please sign out on your local application.', '您无法通过远程控制退出账号。请在本地应用中退出账号。'],
    ['You are logged in using Application Default Credentials (ADC). To log out, undo any changes to ~/.gemini/config/config.json (or unset AGY_ADC_AUTH if launched from terminal) and restart the application.', '您已使用应用默认凭据 (ADC) 登录。如要退出账号，请撤销对 ~/.gemini/config/config.json 所做的任何更改（如果从终端启动，则取消设置 AGY_ADC_AUTH），然后重启应用。'],
    ['You are logged in using environment credentials and cannot sign out from the application.', '您已使用环境凭据登录，无法在应用中退出账号。'],
    ['Enterprise Gateway', '企业网关'], ['Your Plan', '您的方案'],
    ['Authenticated via Enterprise Gateway', '已通过 Enterprise Gateway 进行身份验证'],
    ['Google One Referral', 'Google One 推荐计划'], ['Invite a Friend', '邀请好友'],
    ['Project Required', '需要选择项目'], ['License Required', '需要选择许可证'],
    ['A Google Cloud project is required to use Antigravity.', '使用 Antigravity 需要 Google Cloud 项目。'],
    ['A license or project selection is required to use Antigravity.', '使用 Antigravity 需要选择许可证或项目。'],
    ['Manage License', '管理许可证'], ['Signing Out...', '正在退出账号…'], ['Sign In', '登录'],
    ['See Activity', '查看活动记录'], ['Get More AI Credits', '获取更多 AI 点数'],
    ['For Antigravity Business consumption options, see', '有关 Antigravity Business 的用量选项，请参阅'],
    ['documentation', '文档'], ['Reset all shortcuts to defaults', '将所有快捷键重置为默认设置'],
    ['Resources', '资源'], ['No resources added yet.', '尚未添加任何资源。'],
    ['No folders added yet.', '尚未添加任何文件夹。'], ['Google3 Configuration', 'Google3 配置'],
    ['No project selected or project management not available.', '未选择项目或项目管理不可用。'],
    ['Copied to clipboard', '已复制到剪贴板'], ['Show Less', '收起'],
    ['Open settings menu', '打开设置菜单'], ['Dismiss error', '关闭错误提示'],
    ['Duplicate project name', '项目名称重复'], ['Duplicate workspace name', '工作区名称重复'],
    ['Failed to resolve folder', '无法定位文件夹'],
    ['Sign in from the Antigravity panel.', '请在 Antigravity 面板中登录。'],
    ['Sign in to use Antigravity!', '登录后即可使用 Antigravity！'],
  ];
  for (const [input, expected] of pairs) {
    assert.equal(translate(input), expected, input);
    assert.equal(translate(expected), expected, 'observer reprocessing changed the translation');
  }
  const path = "C:/Last 7 days/10 files/$& $'";
  const output = translate(`Failed to resolve folder: ${path} (permission denied)`);
  assert.equal(output, `无法定位文件夹：${path} (permission denied)`);
  assert.equal(translate(output), output, 'folder path changed on reprocessing');
});

test('ambiguous control labels use their actual interface context', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };
  assert.equal(translate('Type'), '类型');
  assert.equal(translate('View'), '查看');
  assert.equal(translate('Plan'), '方案');
  assert.equal(translate('Scheduled'), '定时运行');
  assert.equal(translate('Choose where links open by default when clicked.'), '选择点击链接时默认在何处打开。');
  const planHint = {
    nodeType: 1,
    closest(selector) { return selector === '[data-testid="plan-command-fyi-alert"]' ? this : null; },
    getAttribute() { return null; }, setAttribute() {},
  };
  const verb = { nodeType: 3, nodeValue: 'Type ', parentElement: planHint };
  context.translateNodeForTest(verb);
  assert.equal(verb.nodeValue, '输入 ');
  const code = {
    nodeType: 1,
    closest(selector) { return selector.includes('script, style, code') ? this : null; },
    getAttribute() { return null; }, setAttribute() {},
  };
  const command = { nodeType: 3, nodeValue: 'plan', parentElement: code };
  context.translateNodeForTest(command);
  assert.equal(command.nodeValue, 'plan');

  const carousel = {
    nodeType: 1,
    closest(selector) { return selector === '.carousel' ? this : null; },
    getAttribute() { return null; }, setAttribute() {},
  };
  const nextSlide = { nodeType: 3, nodeValue: 'Next', parentElement: carousel };
  const previousSlide = { nodeType: 3, nodeValue: 'Previous', parentElement: carousel };
  context.translateNodeForTest(nextSlide);
  context.translateNodeForTest(previousSlide);
  assert.equal(nextSlide.nodeValue, '下一项');
  assert.equal(previousSlide.nodeValue, '上一项');

  const nextRunLabel = {
    nodeType: 1, closest() { return null; },
    nextElementSibling: { matches(selector) { return selector === '[data-testid="automation-next-run"]'; } },
    getAttribute() { return null; }, setAttribute() {},
  };
  const nextRun = { nodeType: 3, nodeValue: 'Next', parentElement: nextRunLabel };
  context.translateNodeForTest(nextRun);
  assert.equal(nextRun.nodeValue, '下次');

  const mediaAttrs = new Map([['aria-label', 'Next (→)']]);
  const mediaButton = {
    nodeType: 1,
    closest(selector) { return selector === '[data-testid="media-modal-next"]' ? this : null; },
    getAttribute(name) { return mediaAttrs.get(name) ?? null; },
    setAttribute(name, value) { mediaAttrs.set(name, value); },
  };
  context.translateElementForTest(mediaButton);
  assert.equal(mediaAttrs.get('aria-label'), '下一项 (→)');
});

test('IDE status bar, auxiliary title and portal layers are whitelisted', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  const originalLocation = context.window.location;
  context.window.location = { pathname: '/workbench.html', href: 'vscode-file://vscode-app/workbench.html' };
  const build = (marker) => ({ nodeType: 1, closest: (selector) => (selector.includes(marker) ? {} : null) });
  try {
    assert.equal(context.isInAntigravityContainerForTest(build('.part.statusbar')), true, 'status bar rejected');
    assert.equal(context.isInAntigravityContainerForTest(build('.part.auxiliarybar .title-label')), true, 'auxiliary title rejected');
    assert.equal(context.isInAntigravityContainerForTest(build('.monaco-workbench ~ div')), true, 'portal layer rejected');
    assert.equal(context.isInAntigravityContainerForTest(build('.unrelated-part')), false, 'unrelated part accepted');
  } finally {
    context.window.location = originalLocation;
  }
});

test('IDE settings tab is whitelisted without opening ordinary file tabs', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  const originalLocation = context.window.location;
  context.window.location = { pathname: '/workbench.html', href: 'vscode-file://vscode-app/workbench.html' };
  const tab = (resource, label) => ({
    nodeType: 1,
    closest: (selector) => selector.includes(`.tabs-container .tab[data-resource-name="${resource}"][aria-label="${label}"]`) ? {} : null,
  });
  try {
    assert.equal(context.isInAntigravityContainerForTest(tab('global', 'Antigravity Settings')), true);
    assert.equal(context.isInAntigravityContainerForTest(tab('global', 'Antigravity 设置')), true);
    assert.equal(context.isInAntigravityContainerForTest(tab('project-file', 'Antigravity Settings')), false);
    assert.equal(context.isInAntigravityContainerForTest(tab('global', 'unrelated file')), false);
  } finally {
    context.window.location = originalLocation;
  }
});

test('security mode sentence with standalone number node is translated', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  const build = (numberText) => {
    const first = { nodeType: 3, nodeValue: 'Select one of the ' };
    const number = { nodeType: 3, nodeValue: numberText };
    const rest = { nodeType: 3, nodeValue: ' options. Agent settings and permissions can be further customized below.' };
    const element = {
      nodeType: 1,
      textContent: `Select one of the ${numberText} options. Agent settings and permissions can be further customized below.`,
      childNodes: [first, number, rest],
      closest() { return null; },
      getAttribute() { return null; },
      setAttribute() {},
    };
    context.translateElementForTest(element);
    return [first, number, rest].map((node) => node.nodeValue).join('');
  };
  assert.equal(build('three'), '选择以下三项之一。智能体设置和权限可在下方进一步自定义。');
  assert.equal(build('two'), '选择以下两项之一。智能体设置和权限可在下方进一步自定义。');
});

test('merged case variants still translate through the lowercase fallback', () => {
  const pairs = [
    ['Refresh Skills', 'Refresh skills', '刷新技能'],
    ['Mark as Unread', 'Mark As Unread', '标记为未读'],
    ['Stop Subagent', 'Stop subagent', '停止子智能体'],
    ['conversations', 'Conversations', '对话'],
    ['Recent Files', 'Recent files', '近期文件'],
    ['Edit comment', 'Edit Comment', '编辑评论'],
    ['conversation', 'Conversation', '对话'],
    ['Mark as Read', 'Mark As Read', '标记为已读'],
    ['Cancel Step', 'Cancel step', '取消步骤'],
    ['Allow once', 'Allow Once', '允许一次'],
    ['workspaces', 'Workspaces', '工作区'],
    ['Try Again', 'Try again', '重试'],
    ['Copy path', 'Copy Path', '复制路径'],
    ['workspace', 'Workspace', '工作区'],
    ['searches', 'Searches', '搜索'],
    ['Show all', 'Show All', '显示全部'],
    ['folders', 'Folders', '文件夹'],
    ['folder', 'Folder', '文件夹'],
    ['search', 'Search', '搜索'],
    ['Go to', 'Go To', '转到'],
    ['file', 'File', '文件'],
  ];
  for (const [first, second, expected] of pairs) {
    assert.equal(translate(first), expected);
    assert.equal(translate(second), expected);
  }
});

test('mutation batches share one timer and cancel drops pending work', () => {
  const timers = new Map();
  let nextId = 1;
  context.setTimeout = (callback) => { const id = nextId++; timers.set(id, callback); return id; };
  context.clearTimeout = (id) => timers.delete(id);
  const calls = [];
  const scheduler = context.createFlushSchedulerForTest((nodes, elements) => calls.push(`${nodes.join(',')}|${elements.join(',')}`));
  scheduler.schedule([1], [10]);
  scheduler.schedule([2], [20]);
  assert.equal(timers.size, 1, '应只创建一个定时器');
  const [id, callback] = [...timers.entries()][0];
  timers.delete(id);
  callback();
  assert.deepEqual(calls, ['1,2|10,20'], '两个批次应按顺序合并处理');
  scheduler.schedule([3], []);
  assert.equal(timers.size, 1);
  scheduler.cancel();
  assert.equal(timers.size, 0, 'cleanup 应清除待执行的定时器');
  assert.deepEqual(calls, ['1,2|10,20'], '取消后不应再处理批次');
});

test('composed sentence detection skips elements with fewer than 3 child nodes', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  const text = { nodeType: 3, nodeValue: 'Select one of the three options. Agent settings and permissions can be further customized below.' };
  const element = {
    nodeType: 1,
    textContent: text.nodeValue,
    childNodes: [text],
    closest() { return null; },
    getAttribute() { return null; },
    setAttribute() {},
  };
  context.translateElementForTest(element);
  assert.equal(text.nodeValue.includes('three'), true, '少于 3 个文本节点时不应读取并改写 textContent');
});

test('lint catches untranslated words and permission polarity reversals', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-lexicon-test-'));
  try {
    const file = path.join(dir, 'fixture.js');
    fs.writeFileSync(file, "const phrases = new Map([\n    ['Test label', 'untranslated'],\n  ]);\n");
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./lint-overlay.mjs', import.meta.url)), file], { encoding: 'utf8' });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /译文残留英文 untranslated/);
    fs.writeFileSync(file, "const phrases = new Map([\n    ['Short', '短'],\n    ['Longer label', '更长的标签'],\n  ]);\n");
    const unsorted = spawnSync(process.execPath, [fileURLToPath(new URL('./lint-overlay.mjs', import.meta.url)), file], { encoding: 'utf8' });
    assert.equal(unsorted.status, 1);
    assert.match(unsorted.stdout, /未按源文长度倒序/);
    fs.writeFileSync(file, "const phrases = new Map([\n    ['Deny', '允许'],\n  ]);\n");
    const denied = spawnSync(process.execPath, [fileURLToPath(new URL('./lint-overlay.mjs', import.meta.url)), file], { encoding: 'utf8' });
    assert.equal(denied.status, 1);
    assert.match(denied.stdout, /语义反转/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('issue 12 remaining settings labels and descriptions are localized', () => {
  for (const [input, expected] of [
    ['Manage project folders, agent settings, and permissions.', '管理项目文件夹、智能体设置和权限。'],
    ['Danger Zone', '危险操作'],
    ['Gemini 4 Argon Weekly Limit', 'Gemini 4 Argon 周额度'],
    ['Check availability, schedule events, and RSVP.', '查看空闲时间、安排活动并回复活动邀请。'],
    ['Read, draft, and edit docs.', '阅读、起草和编辑文档。'],
    ['Search, upload, download, and share files.', '搜索、上传、下载和共享文件。'],
    ['Read, write, and format spreadsheets.', '读取、写入电子表格并设置格式。'],
    ['Read, edit, and export presentations.', '阅读、编辑和导出演示文稿。'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
  for (const name of ['Google Calendar', 'Google Docs', 'Google Drive', 'Google Sheets', 'Google Slides', 'Gemini 4 Argon']) {
    assert.equal(translate(name), name);
  }
  assert.equal(translate('Gemini 99 Future Weekly Limit'), 'Gemini 99 Future Weekly Limit');
});

test('project deletion preserves arbitrary names and counts through repeated passes', () => {
  for (const name of ['明明研究中心', 'Last 7 days', '10 files', 'Inherit Global', 'Danger Zone', "a $& $$ $` $'", 'a including 2 active conversations.', 'a\nb', 'a“b”']) {
    for (const [count, noun] of [['0', 'conversations'], ['1', 'conversation'], ['3', 'conversations'], ['1000', 'conversations']]) {
      const input = ` Permanently delete ${name} including ${count} active ${noun}. `;
      const output = ` 永久删除项目“${name}”及其中的 ${count} 个活跃对话。 `;
      assert.equal(translate(input), output);
      assert.equal(translate(output), output);
    }
  }
  assert.equal(translate('Permanently delete Example including unknown active conversations.'), 'Permanently delete Example including unknown active conversations.');
});

function projectPermissionFixture(parts, label = 'Global Permissions', skipped = false) {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  const link = { nodeType: 1, textContent: label, href: '/settings/permissions', onclick() {} };
  const more = { nodeType: 1, textContent: ' Learn more.', href: '/docs/permissions' };
  const nodes = parts.map(value => value === null ? link : { nodeType: 3, nodeValue: value });
  nodes.push(more);
  return {
    nodeType: 1, childNodes: nodes, link, more,
    get textContent() { return nodes.map(n => n.nodeType === 3 ? n.nodeValue : n.textContent).join(''); },
    closest(selector) { return skipped && selector.includes('script, style') ? this : null; },
    getAttribute() { return null; }, setAttribute() {},
  };
}

test('project permissions preserve link identity, destinations and handlers', () => {
  for (const label of ['Global Permissions', '全局权限']) {
    for (const parts of [
      ['Also includes ', null, ' when working in this project.'],
      ['Also includes ', null, ' ', 'when working ', 'in this project', '.'],
    ]) {
      const el = projectPermissionFixture(parts, label);
      const originalNodes = [...el.childNodes];
      const handler = el.link.onclick;
      context.translateElementForTest(el);
      assert.equal(el.textContent, `在此项目中工作时，还包括${label}。 Learn more.`);
      assert.deepEqual(el.childNodes, originalNodes);
      assert.equal(el.link.onclick, handler);
      assert.equal(el.link.href, '/settings/permissions');
      assert.equal(el.more.href, '/docs/permissions');
      context.translateElementForTest(el);
      assert.equal(el.textContent, `在此项目中工作时，还包括${label}。 Learn more.`);
    }
  }
});

test('unknown project permission layouts and skipped content remain untouched', () => {
  for (const el of [
    projectPermissionFixture(['Also includes ', null, ' when working in this workspace.']),
    projectPermissionFixture(['Also includes ', null, ' when working in this project.'], 'Custom Permissions'),
    projectPermissionFixture(['Also includes ', null, ' when working in this project.'], 'Global Permissions', true),
  ]) {
    const original = el.textContent;
    context.translateElementForTest(el);
    assert.equal(el.textContent, original);
  }
  for (const selectorFragment of ['script, style', 'contenteditable', 'user-input-step']) {
    const text = { nodeType: 3, nodeValue: 'Danger Zone', parentElement: {
      closest(selector) { return selector.includes(selectorFragment) ? this : null; },
    } };
    context.translateNodeForTest(text);
    assert.equal(text.nodeValue, 'Danger Zone');
    assert.equal(text.__zh_patched, undefined);
  }
});

test('2.26.0 normal app model availability tooltips are localized', () => {
  for (const [input, expected] of [
    ['Sonnet 5.5 is now available on paid Pro and Ultra plans. Third-party model access will no longer be available on your current plan starting on November 2, 2026.', 'Sonnet 5.5 已面向付费 Pro 与 Ultra 方案开放。自 2026 年 11 月 2 日 起，您当前使用的方案将不再提供第三方模型访问。'],
    ['Opus 5.5 is now available on paid Pro and Ultra plans. Third-party model access will no longer be available on your current plan starting on November 2, 2026.', 'Opus 5.5 已面向付费 Pro 与 Ultra 方案开放。自 2026 年 11 月 2 日 起，您当前使用的方案将不再提供第三方模型访问。'],
    ['Gemini 4 Argon is currently available to Ultra and paid Pro plan subscribers.', 'Gemini 4 Argon 目前仅向 Ultra 及付费 Pro 方案订阅用户开放。'],
    ['GPT-OSS will be removed from Antigravity on November 2, 2026.', 'GPT-OSS 将于 2026 年 11 月 2 日 从 Antigravity 中移除。'],
  ]) {
    assert.equal(translate(input), expected);
    // 模型名原样保留、日期转为中文格式，二次翻译必须幂等
    assert.equal(translate(expected), expected);
  }
});

test('2.26.0 normal app notification and project deletion toasts are localized', () => {
  assert.equal(translate('Dismiss notification'), '关闭通知');
  assert.equal(translate('Project deleted'), '项目已删除');
  assert.equal(translate('关闭通知'), '关闭通知');
  assert.equal(translate('项目已删除'), '项目已删除');
});

test('2.29.0 observed controls and marketplace text are localized', () => {
  for (const [input, expected] of [
    ['This Computer', '此计算机'], ['Remote', '远程'],
    ['Configure what the agent can do in local and remote conversations.', '配置智能体在本地和远程对话中可以执行的操作。'],
    ['Built-in Browser', '内置浏览器'], ['Voice mode', '语音模式'], ['Microphone', '麦克风'],
    ['Conversation Steps', '对话步骤'], ['Choose how much detail is shown during a conversation.', '选择在对话期间显示的详细程度。'],
    ['Search shortcuts...', '搜索快捷键…'], ['Reopen Closed Tab', '重新打开关闭的标签页'],
    ['Uses your local files and tools. Schedules only.', '使用您的本地文件和工具。仅支持定时触发。'],
    ['Trigger', '触发器'], ['Every weekday', '每个工作日'], ['Instructions', '指令'],
    ['Design, Creative & Media', '设计、创意与媒体'], ['More Plugins', '更多插件'],
    ['Search customizations...', '搜索自定义项...'],
    ["Run a prompt on a schedule, like a morning summary of yesterday's changes. Runs show up here.", '定时运行提示词，例如每天早晨汇总昨天的更改。运行记录会显示在此处。'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
});

test('2.29.0 greeting and shortcut labels preserve dynamic values', () => {
  for (const name of ['A $& $$', 'Last 7 days', 'No Automations', '用户']) {
    const result = `你好，${name}，今天想完成什么？`;
    assert.equal(translate(`Hi ${name}, what can we get done today?`), result);
    assert.equal(translate(result), result);
  }
  for (const [input, expected] of [
    ['Shortcut ⌘[ for Go Back', '快捷键 ⌘[：后退'],
    ['Remove shortcut ⇧⌘T for Reopen Closed Tab', '移除快捷键 ⇧⌘T：重新打开关闭的标签页'],
    ['Add shortcut for Move Conversation Up', '添加快捷键：向上移动对话'],
    ['Shortcut $& for unknown action', '快捷键 $&：unknown action'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
});

test('split automation empty state retains child identity and ignores unknown layouts', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  for (const start of ['No ', '否 ']) {
    const first = {nodeType: 3, nodeValue: start};
    const middle = {nodeType: 1, textContent: '自动化'};
    const last = {nodeType: 3, nodeValue: ' yet'};
    const children = [first, middle, last];
    const el = {nodeType: 1, childNodes: children,
      get textContent() { return children.map(n => n.nodeType === 3 ? n.nodeValue : n.textContent).join(''); },
      closest() { return null; }, getAttribute() { return null; }, setAttribute() {} };
    context.translateElementForTest(el);
    assert.equal(el.textContent, '暂无自动化');
    assert.equal(el.childNodes[1], middle);
    context.translateElementForTest(el);
    assert.equal(el.textContent, '暂无自动化');
  }
});

test('2.29.0 marketplace actions preserve plugin and category names', () => {
  for (const [input, expected] of [
    ['See more in Developer Tools', '查看更多：开发工具'],
    ['See more in 效率与项目管理', '查看更多：效率与项目管理'],
    ['Details for Context7', '查看详情：Context7'],
    ['Details for $& 10 files', '查看详情：$& 10 files'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
});

test('language toggle restores English originals and re-applies Chinese', () => {
  const store = new Map();
  const parent = { nodeType: 1, closest() { return null; }, getAttribute() { return null; }, setAttribute() {} };
  const text = { nodeType: 3, nodeValue: 'Give Feedback', parentElement: parent };
  const attrs = new Map([['title', 'Settings']]);
  const button = {
    nodeType: 1, parentElement: parent, closest() { return null; },
    getAttribute: (name) => attrs.get(name) ?? null, setAttribute: (name, value) => attrs.set(name, value),
  };
  const nodes = [parent, text, button];
  const doc = {
    nodeType: 9, readyState: 'loading', documentElement: { lang: 'en' },
    querySelectorAll() { return []; },
    createTreeWalker() { let i = 0; return { nextNode: () => nodes[i++] ?? null }; },
  };
  const win = {
    addEventListener() {}, removeEventListener() {}, location: { pathname: '/', href: 'http://127.0.0.1/' },
    localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) },
  };
  const ctx = { window: win, document: doc, Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 }, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 } };
  vm.createContext(ctx);
  vm.runInContext(source.replace('  function run() {', '  globalThis.setLangForTest = setLang; globalThis.applyChineseForTest = applyChinese;\n  function run() {'), ctx);

  ctx.applyChineseForTest(false);
  assert.equal(text.nodeValue, '提供反馈');
  assert.equal(attrs.get('title'), '设置');
  assert.equal(doc.documentElement.lang, 'zh-CN');

  ctx.setLangForTest('en');
  assert.equal(text.nodeValue, 'Give Feedback', '切回英文应还原文本原文');
  assert.equal(attrs.get('title'), 'Settings', '切回英文应还原属性原文');
  assert.equal(doc.documentElement.lang, 'en');
  assert.equal(store.get('antigravityHansLang'), 'en', '语言偏好应持久化');

  // 英文模式下应用自行更新文案，切回中文时以新文案为原文
  text.nodeValue = 'Open Editor Settings';
  ctx.setLangForTest('zh');
  assert.equal(text.nodeValue, '打开编辑器设置');
  assert.equal(attrs.get('title'), '设置');
  assert.equal(store.get('antigravityHansLang'), 'zh');

  // 中文模式下应用改写了文本：还原时不得用旧原文覆盖应用的新内容
  text.nodeValue = 'Delete plugin';
  ctx.setLangForTest('en');
  assert.equal(text.nodeValue, 'Delete plugin');
});

test('toggle button itself is never translated', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  let altered = false;
  const element = {
    nodeType: 1,
    closest(selector) { return selector.includes('[data-agy-hans-ui]') ? this : null; },
    getAttribute() { return 'Switch to English (Antigravity-Hans)'; },
    setAttribute() { altered = true; },
  };
  context.translateElementForTest(element);
  assert.equal(altered, false);
});

test('2.30.0 Turbo permission, full access descriptions and long texts are localized', () => {
  for (const [input, expected] of [
    ['Turbo mode', '极速模式'],
    ['Turbo', '极速'],
    ['Disables all safety barriers for maximal iteration velocity.', '停用所有安全屏障，以实现最快的迭代速度。'],
    ['Run all commands without restrictions.', '无限制运行所有命令。'],
    ['Always Proceed', '总是直接继续'],
    ['Always Ask', '总是询问'],
    ['Full access', '完整访问权限'],
    ['When Turbo mode is on, the agent will automatically capture screenshots in the Browser without explicit user input. You can toggle this setting in Antigravity\'s settings.', '在 Turbo 模式下，智能体会自动在浏览器中截取屏幕截图，无需您主动操作。您可以在 Antigravity 设置中更改此选项。'],
    ['Context and Quota Indicator', '上下文和配额指示器'],
    ['Show how full the context window is next to the send button. Click it for a breakdown and to see your model quota.', '在发送按钮旁显示上下文窗口的占用情况。点击即可查看明细和模型配额。'],
    ['Enter to Send', '按 Enter 键发送'],
    ['Screen Reader Mode', '屏幕阅读器模式'],
    ['Link Settings', '链接设置'],
    ['Commands Outside Sandbox', '沙箱外命令'],
    ['Allow/deny agent browser file downloads from specific sites.', '允许或拒绝智能体通过浏览器从特定网站下载文件。'],
    ['Keep In Menu Bar', '保留在菜单栏中'],
    ['Enable Remote Control', '启用远程控制'],
    ['CitC Workspace Type', 'CitC 工作区类型'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
});

test('2.30.0 policy and data descriptions preserve their meaning and identifiers', () => {
  const cases = [
    [
      'A high-risk mode that disables all safety barriers. The agent operates with full system access, auto-executes all terminal commands, and reads or writes to all local files without review prompts.',
      '一种停用所有安全屏障的高风险模式。智能体以完全系统访问权限运行，自动执行所有终端命令，且无需审查提示即可读写所有本地文件。',
    ],
    [
      'Useful for tasks that require file access across your full machine. The agent has full read and write access to all local files, but all proposed terminal commands require manual review and approval before running.',
      '适用于需要访问整台机器上文件的任务。智能体对所有本地文件拥有完全读写权限，但所有提议的终端命令在运行前都需要人工审查并批准。',
    ],
    [
      'Requires manual review for all terminal commands and file accesses outside of the working folders.',
      '所有终端命令以及工作文件夹之外的文件访问均需要人工审查。',
    ],
    [
      'Enforce settings that prevent the agent from autonomously running targeted exploits and require human review for all agent actions. Visit antigravity.google/docs/strict-mode for details.',
      '强制启用安全设置，防止智能体自主执行针对性的漏洞利用，并要求所有智能体操作均经过人工审核。详情请访问 antigravity.google/docs/strict-mode。',
    ],
    [
      'Agent never asks for review. This maximizes the autonomy of the Agent, but also has the highest risk of the Agent operating over unsafe or injected Artifact content.',
      '智能体从不请求审查。这能最大限度提高自主性，但智能体处理不安全或被注入恶意内容的产物时执行操作的风险也最高。',
    ],
    [
      'View your available model quota and AI credits. Model quota refreshes periodically based on your plan. Enable AI Credit Overages to continue using models when your quota is exhausted.',
      '查看可用的模型配额和 AI 点数。模型配额会根据您的方案定期刷新。启用 AI 点数超额使用后，可在配额耗尽时继续使用模型。',
    ],
    [
      'Permanently delete your remote conversations, projects, scheduled tasks, connected plugins and settings. Data in the desktop app and your Google account are not affected.',
      '永久删除你的远程会话、项目、定时任务、已连接的插件及设置。桌面客户端本地数据及你的 Google 账号不受影响。',
    ],
    [
      'Hook will only trigger if the tool name matches run_command or view_file.',
      '仅当工具名称匹配 run_command 或 view_file 时触发钩子。',
    ],
    [
      'Sets the `workspaceUri` URL parameter and reloads, repointing the active workspace. Pick a folder from an existing project or enter a custom URI (e.g. file:///path/to/workspace).',
      '设置 `workspaceUri` URL 参数并重新加载以重定向活动工作区。请从现有项目中选择文件夹，或输入自定义 URI（例如 file:///path/to/workspace）。',
    ],
  ];
  for (const [input, expected] of cases) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
});

test('2.30.0 queued message tooltip preserves Windows and macOS shortcuts', () => {
  for (const key of ['Enter', 'Alt+Enter', '⏎', '⌥⏎']) {
    for (const [description, chinese] of [
      ['Queues after the turn', '当前轮次结束后排队发送'],
      ['Sends immediately', '立即发送'],
    ]) {
      const expected = `${key} ${chinese}`;
      assert.equal(translate(`${key} ${description}`), expected);
      assert.equal(translate(expected), expected);
    }
  }
  for (const key of ['Alt+Enter', '⌥⏎']) {
    const expected = `${key} 提示词为空时发送队列中的下一条消息`;
    assert.equal(translate(`${key} On empty prompt, sends next in queue`), expected);
    assert.equal(translate(expected), expected);
  }
  assert.equal(translate('  Enter Queues after the turn  '), '  Enter 当前轮次结束后排队发送  ');
  assert.equal(translate('Ctrl+Enter Queues after the turn'), 'Ctrl+Enter Queues after the turn');

  // 动态出现的 tooltip 文本节点也必须经过同一条翻译路径。
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };
  const tooltip = { nodeType: 1, closest() { return null; } };
  const text = { nodeType: 3, parentElement: tooltip, nodeValue: 'Alt+Enter Sends immediately' };
  context.translateNodeForTest(text);
  assert.equal(text.nodeValue, 'Alt+Enter 立即发送');
});

test('updating an existing overlay revisits previously untranslated tooltips', () => {
  const parent = { nodeType: 1, closest() { return null; }, getAttribute() { return null; }, setAttribute() {} };
  const text = { nodeType: 3, parentElement: parent, nodeValue: 'Enter Queues after the turn', __zh_patched: true };
  const nodes = [parent, text];
  const document = {
    nodeType: 9, readyState: 'loading', documentElement: { lang: 'en' },
    querySelectorAll() { return []; },
    createTreeWalker() { let i = 0; return { nextNode: () => nodes[i++] ?? null }; },
  };
  const window = {
    addEventListener() {}, removeEventListener() {}, location: { pathname: '/', href: 'http://127.0.0.1/' },
    localStorage: { getItem() { return null; }, setItem() {} },
  };
  const fresh = { window, document, Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 }, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 } };
  vm.createContext(fresh);
  vm.runInContext(source.replace('  function run() {', '  globalThis.applyChineseForTest = applyChinese; globalThis.setLangForTest = setLang;\n  function run() {'), fresh);
  fresh.applyChineseForTest(true);
  assert.equal(text.nodeValue, 'Enter 当前轮次结束后排队发送');
  fresh.setLangForTest('en');
  assert.equal(text.nodeValue, 'Enter Queues after the turn');
});

test('hot update replaces old translations without overwriting application changes', () => {
  const attrs = new Map([['title', '完全访问']]);
  const parent = { nodeType: 1, closest() { return null; }, getAttribute() { return null; }, setAttribute() {} };
  const type = { nodeType: 3, nodeValue: '输入', parentElement: parent, __zh_patched: true };
  const edited = { nodeType: 3, nodeValue: '应用已修改', parentElement: parent, __zh_patched: true };
  const button = {
    nodeType: 1, parentElement: parent, closest() { return null; },
    getAttribute(name) { return attrs.get(name) ?? null; },
    setAttribute(name, value) { attrs.set(name, value); },
  };
  const nodes = [parent, type, edited, button];
  const document = {
    nodeType: 9, readyState: 'loading', body: {}, documentElement: { lang: 'zh-CN' },
    querySelectorAll() { return []; },
    createTreeWalker() { let i = 0; return { nextNode: () => nodes[i++] ?? null }; },
  };
  let cleanupCalled = false;
  const window = {
    addEventListener() {}, removeEventListener() {}, location: { pathname: '/', href: 'http://127.0.0.1/' },
    localStorage: { getItem() { return null; }, setItem() {} },
    __antigravityZhPatchInstalled: true, __observedDocument: document, __antigravityZhPatchFingerprint: 'old',
    __antigravityZhPatchCleanup() { cleanupCalled = true; },
    __antigravityZhOriginals: { texts: new WeakMap(), attrs: new WeakMap() },
  };
  window.__antigravityZhOriginals.texts.set(type, { orig: 'Type', zh: '输入' });
  window.__antigravityZhOriginals.texts.set(edited, { orig: 'Settings', zh: '设置' });
  window.__antigravityZhOriginals.attrs.set(button, new Map([['title', { orig: 'Full access', zh: '完全访问' }]]));
  class FakeMutationObserver { observe() {} disconnect() {} }
  const fresh = { window, document, MutationObserver: FakeMutationObserver, Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 }, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 } };
  vm.createContext(fresh);
  const instrumented = source.replace('  function run() {', '  globalThis.runForTest = run;\n  function run() {').replace('    mountToggleUI();', '');
  vm.runInContext(instrumented, fresh);
  fresh.runForTest();
  assert.equal(cleanupCalled, true);
  assert.equal(type.nodeValue, '类型');
  assert.equal(attrs.get('title'), '完整访问权限');
  assert.equal(edited.nodeValue, '应用已修改');
});

test('browser rule descriptions preserve the browser link and command', () => {
  const full = 'Configure allowed and denied URLs for the browser subagent. It runs in the built-in browser, so no separate browser install is needed.';
  const fullTranslation = '为浏览器子智能体配置允许和拒绝的 URL。它在内置浏览器中运行，因此无需单独安装浏览器。';
  assert.equal(translate(full), fullTranslation);
  assert.equal(translate(fullTranslation), fullTranslation);

  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };
  const parent = { nodeType: 1, closest() { return null; } };
  const text = { nodeType: 3, parentElement: parent, nodeValue: 'Configure allowed and denied URLs for the browser subagent (invoked with /browser). Requires' };
  const link = { nodeType: 1, textContent: 'Google Chrome', href: 'https://www.google.com/chrome/' };
  const children = [text, { nodeType: 3, nodeValue: ' ' }, link, { nodeType: 3, nodeValue: '.' }];
  parent.childNodes = children;
  context.translateNodeForTest(text);
  assert.equal(text.nodeValue, '配置浏览器子智能体（通过 /browser 调用）允许和拒绝访问的网址。需要');
  assert.equal(parent.childNodes[2], link);
  assert.equal(link.href, 'https://www.google.com/chrome/');
});

test('2.30.0 customization screens and observed skill descriptions are localized', () => {
  for (const [input, expected] of [
    ['Interface Layout', '界面布局'],
    ['There are no customizations enabled.', '未启用任何自定义项。'],
    ['No customizations match your search.', '没有与搜索条件匹配的自定义项。'],
    ['Loading customizations...', '正在加载自定义项...'],
    ["Couldn't edit queued message", '无法编辑排队消息'],
    ["It was already sent or couldn't be removed from the queue.", '该消息已发送或无法从队列中移除。'],
    ['Permanently delete', '永久删除'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
  const descriptions = [
    [
      "Guidelines for interacting with GitHub and request permissions from the user when commands fail due to restrictions in the agent environment.",
      ['GitHub', '命令', '限制', '请求权限'],
    ],
    [
      "How to manage and create plugins — namespaced bundles of skills, agents, rules, MCP servers and hooks that install, enable and disable as a single unit. Use this skill when the user wants to enable, disable, install or uninstall a plugin, when they want to create a new plugin, or when a new customization should be packaged into a plugin rather than left loose. Also triggered by the /plugin slash command. Don't use for the underlying customization system itself — discovery roots, loading priority, or authoring a standalone skill, agent, rule, hook or MCP server outside a plugin; see the customizations guide skill for those.",
      ['/plugin', 'MCP', '不要', '加载优先级'],
    ],
    [
      "How to write and run a dynamic workflow script with the `run_workflow` tool: a Python script that orchestrates many agents with `agent`, `parallel`, `pipeline`, and `phase`. Use when a task splits into many independent or staged pieces of agent work (fan out over files, modules, bugs, or review angles, then aggregate), or when the user asks for a workflow. Don't use for a single delegated task (use a subagent) or for legacy workflow files (see migrate-workflows).",
      ['`run_workflow`', '`agent`', '`parallel`', '`pipeline`', '`phase`', 'migrate-workflows', '不要'],
    ],
    [
      "Discover UI plugin panels relevant to the current task and surface a one-click pill in chat to open (toggle) them in the side pane. Use when a running UI plugin's panel would help with what the user is doing, or right after the user enables a new UI plugin pane and a shortcut to open it is handy.",
      ['侧边面板', '一键按钮', '界面插件'],
    ],
  ];
  for (const [input, importantParts] of descriptions) {
    const result = translate(input);
    assert.notEqual(result, input);
    for (const part of importantParts) assert.ok(result.includes(part), `缺少 ${part}`);
    assert.equal(translate(result), result);
  }
  for (const name of ['permissioned-github', 'plugin', 'run-workflow', 'ui-plugin-navigation']) {
    assert.equal(translate(name), name, '技能标识符应保持原样');
  }
});

test('2.30.0 controls across browser, account, workspace and tasks are localized', () => {
  for (const [input, expected] of [
    ['View site information', '查看网站信息'],
    ['Your connection is not private', '您的连接不是私密连接'],
    ["This page is blocked in the built-in browser by your organization's Context-Aware Access policy.", '由于您组织的情境感知访问权限政策，内置浏览器已阻止访问此页面。'],
    ['Terminal Placement', '终端位置'],
    ['Pay As You Go', '随用随付'],
    ['Delete All Remote Agents Data?', '删除所有远程智能体数据？'],
    ['Services this plugin connects to on your behalf. Credentials stay on this machine and are only sent to the domains listed.', '此插件代表你连接的服务。凭据保留在本机，只会发送到所列域名。'],
    ['Remove resource', '移除资源'],
    ['Fork in New Workspace', '在新工作区中派生'],
    ['No files or folders found', '未找到任何文件或文件夹'],
    ['Unsandboxed commands', '沙箱外命令'],
    ['No events recorded.', '未记录任何事件。'],
    ['Where should it run?', '它应该在哪里运行？'],
    ['Grant create, update, or delete access to specific branches.', '授予对特定分支的创建、更新或删除权限。'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
});

test('project conversation counts translate without changing unknown templates', () => {
  for (const [input, expected] of [
    ['1 active conversation', '1 个活跃对话'],
    ['3 active conversations and 2 archived conversations', '3 个活跃对话和 2 个已归档对话'],
    ['1 archived conversation', '1 个已归档对话'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
  assert.equal(translate('1 archived conversation and 2 archived conversations'), '1 archived conversation and 2 archived conversations');
});

test('dynamic aria labels preserve names, paths and replacement metacharacters', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };
  const target = "Last 7 days $& $$ $` $'";
  const cases = [
    [`Open ${target} skill`, `打开技能：${target}`],
    [`${target}. View site information`, `查看网站信息：${target}`],
    [`Show ${target} in folder`, `在文件夹中显示：${target}`],
    [`Remove ${target} from list`, `从列表中移除：${target}`],
    [`More actions for ${target}`, `更多操作：${target}`],
    [`Toggle ${target}`, `切换：${target}`],
    [`Install ${target}`, `安装：${target}`],
    [`Version ${target}`, `版本：${target}`],
    [`Cost summary: ${target}`, `费用摘要：${target}`],
    [`${target}. Switch mic`, `切换麦克风：${target}`],
    [`${target} CEL values`, `CEL 值：${target}`],
    [`Shortcut Ctrl+K for ${target}`, `快捷键 Ctrl+K：${target}`],
    [`Remove shortcut Ctrl+K for ${target}`, `移除快捷键 Ctrl+K：${target}`],
    [`Add shortcut for ${target}`, `添加快捷键：${target}`],
    [`Edit comment: ${target}`, `编辑评论：${target}`],
    [`Open URL in system browser: ${target}`, `在系统浏览器中打开网址：${target}`],
    [`Authorization code for ${target}`, `授权代码：${target}`],
    [`Enable ${target} tool for Example`, `启用工具：${target}（Example）`],
    [`Disable ${target} tool for Example`, `停用工具：${target}（Example）`],
    [`Scroll to: ${target} on page 7`, `滚动到第 7 页：${target}`],
    [`Select project, current: ${target}`, `选择项目，当前：${target}`],
    ['Select project, current: No Project', '选择项目，当前：无项目'],
    [`Delete ${target}`, `删除：${target}`],
    ['Open File', '打开文件'],
    ['Playback speed 1.5x', '播放速度：1.5x'],
    ['Voice Name, voice 2 of 5', '语音：Voice Name（2 / 5）'],
    ['+3 more', '还有 3 项'],
    ['Question 2 of 5', '问题 2 / 5'],
    ['Page 3 failed to load', '第 3 页加载失败'],
    ['Go to page 12', '转到第 12 页'],
  ];
  for (const [input, expected] of cases) {
    const attrs = new Map([['aria-label', input]]);
    const element = {
      nodeType: 1, closest() { return null; },
      getAttribute(name) { return attrs.get(name) ?? null; },
      setAttribute(name, value) { attrs.set(name, value); },
    };
    context.translateElementForTest(element);
    assert.equal(attrs.get('aria-label'), expected, input);
    context.translateElementForTest(element);
    assert.equal(attrs.get('aria-label'), expected, '重复处理不得改变变量');
  }
});

test('user-supplied names in application controls are never translated', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };
  for (const testId of ['file-title-name', 'branch-pill-label', 'branch-repo-label', 'automation-name', 'webview-download-filename', 'side-question-tab-header-name', 'subagent-tab-header-title', 'resource-link']) {
    const parent = {
      nodeType: 1,
      closest(selector) { return selector.includes(`data-testid="${testId}"`) ? this : null; },
      getAttribute() { return null; }, setAttribute() {},
    };
    const text = { nodeType: 3, parentElement: parent, nodeValue: 'Owner' };
    context.translateNodeForTest(text);
    assert.equal(text.nodeValue, 'Owner', testId);
  }
  const skill = {
    nodeType: 1,
    matches(selector) { return selector === 'span[data-tooltip-id].text-sm.font-medium.truncate'; },
    closest(selector) { return selector === '[data-testid="workspace-customizations-view"]' ? this : null; },
    getAttribute() { return null; }, setAttribute() {},
  };
  const skillName = { nodeType: 3, parentElement: skill, nodeValue: 'Owner' };
  context.translateNodeForTest(skillName);
  assert.equal(skillName.nodeValue, 'Owner');

  const project = { getAttribute(name) { return name === 'data-project-label' ? 'Owner' : null; } };
  const projectLabel = {
    nodeType: 1, matches() { return false; },
    closest(selector) { return selector.includes('[data-testid="project-header"][data-project-label]') ? project : null; },
    getAttribute() { return null; }, setAttribute() {},
  };
  const projectName = { nodeType: 3, parentElement: projectLabel, nodeValue: 'Owner' };
  context.translateNodeForTest(projectName);
  assert.equal(projectName.nodeValue, 'Owner');

  const ordinary = { nodeType: 1, closest() { return null; }, getAttribute() { return null; }, setAttribute() {} };
  const uiLabel = { nodeType: 3, parentElement: ordinary, nodeValue: 'Owner' };
  context.translateNodeForTest(uiLabel);
  assert.equal(uiLabel.nodeValue, '所有者');
});

test('IDE settings customization names are restored and protected on update', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };
  context.NodeFilter = { SHOW_TEXT: 4, SHOW_ELEMENT: 1 };
  const attrs = new Map([['title', '设置']]);
  const nameElement = {
    nodeType: 1,
    closest(selector) {
      return selector.includes('[data-testid="workspace-customizations-view"]') &&
        selector.includes('.group.flex.items-start.justify-between') ? this : null;
    },
    getAttribute(name) { return attrs.get(name) ?? null; },
    setAttribute(name, value) { attrs.set(name, value); },
  };
  const name = { nodeType: 3, nodeValue: '设置', parentElement: nameElement };
  const changedByApp = { nodeType: 3, nodeValue: '应用新名称', parentElement: nameElement };
  const originals = context.window.__antigravityZhOriginals;
  originals.texts.set(name, { orig: 'Settings', zh: '设置' });
  originals.texts.set(changedByApp, { orig: 'Owner', zh: '所有者' });
  originals.attrs.set(nameElement, new Map([['title', { orig: 'Settings', zh: '设置' }]]));
  const oldQuery = context.document.querySelectorAll;
  const oldWalker = context.document.createTreeWalker;
  try {
    context.document.querySelectorAll = () => [nameElement];
    context.document.createTreeWalker = () => {
      const nodes = [name, changedByApp]; let i = 0;
      return { nextNode: () => nodes[i++] ?? null };
    };
    context.restoreProtectedCustomizationNamesForTest();
    assert.equal(name.nodeValue, 'Settings');
    assert.equal(attrs.get('title'), 'Settings');
    assert.equal(changedByApp.nodeValue, '应用新名称');
    context.translateNodeForTest(name);
    assert.equal(name.nodeValue, 'Settings');
    assert.equal(originals.texts.has(name), false);
  } finally {
    context.document.querySelectorAll = oldQuery;
    context.document.createTreeWalker = oldWalker;
  }
});

test('split project deletion description translates including and preserves names', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };
  for (const name of ['Antigravity-Hans', 'Owner', 'including', "Last 7 days $& $'", 'a including 2 active conversations']) {
    for (const prefixValue of ['Permanently delete', '永久删除']) {
      for (const [countValue, expectedCount] of [
        ['1 active conversation', '1 个活跃对话'],
        ['1 个活跃对话', '1 个活跃对话'],
        ['2 active conversations and 3 archived conversations', '2 个活跃对话和 3 个已归档对话'],
      ]) {
        const parent = { nodeType: 1, tagName: 'SPAN', closest() { return null; }, getAttribute() { return null; }, setAttribute() {} };
        const prefix = { nodeType: 3, nodeValue: prefixValue, parentElement: parent };
        const space = { nodeType: 3, nodeValue: ' ', parentElement: parent };
        const project = { nodeType: 1, tagName: 'STRONG', parentElement: parent, closest(selector) { return selector === 'strong' ? this : null; } };
        const projectText = { nodeType: 3, nodeValue: name, parentElement: project };
        const join = { nodeType: 3, nodeValue: ' including ', parentElement: parent };
        const count = { nodeType: 1, tagName: 'STRONG', parentElement: parent, closest(selector) { return selector === 'strong' ? this : null; } };
        const countText = { nodeType: 3, nodeValue: countValue, parentElement: count };
        const period = { nodeType: 3, nodeValue: '.', parentElement: parent };
        parent.childNodes = [prefix, space, project, join, count, period];
        context.translateElementForTest(parent);
        context.translateNodeForTest(prefix);
        context.translateNodeForTest(projectText);
        context.translateNodeForTest(countText);
        assert.equal(prefix.nodeValue, '永久删除');
        assert.equal(projectText.nodeValue, name);
        assert.equal(join.nodeValue, ' 包含 ');
        assert.equal(countText.nodeValue, expectedCount);
        assert.equal(period.nodeValue, '。');
        assert.equal(parent.childNodes[2], project);
        assert.equal(parent.childNodes[4], count);
        context.translateElementForTest(parent);
        assert.equal(join.nodeValue, ' 包含 ');
        // React 可能重新写回英文片段；重新扫描父节点应再次翻译。
        join.nodeValue = ' including ';
        context.translateElementForTest(parent);
        assert.equal(join.nodeValue, ' 包含 ');
      }
    }
  }

  const bare = { nodeType: 1, tagName: 'SPAN', closest() { return null; }, getAttribute() { return null; }, setAttribute() {} };
  const barePrefix = { nodeType: 3, nodeValue: 'Permanently delete', parentElement: bare };
  const bareSpace = { nodeType: 3, nodeValue: ' ', parentElement: bare };
  const bareName = { nodeType: 1, tagName: 'STRONG', parentElement: bare, closest(selector) { return selector === 'strong' ? this : null; } };
  const bareNameText = { nodeType: 3, nodeValue: 'Owner', parentElement: bareName };
  const barePeriod = { nodeType: 3, nodeValue: '.', parentElement: bare };
  bare.childNodes = [barePrefix, bareSpace, bareName, barePeriod];
  context.translateElementForTest(bare);
  context.translateNodeForTest(bareNameText);
  assert.equal(bareNameText.nodeValue, 'Owner');
  assert.equal(barePeriod.nodeValue, '。');

  const unknown = { nodeType: 1, tagName: 'SPAN', closest() { return null; }, getAttribute() { return null; }, setAttribute() {} };
  const unknownJoin = { nodeType: 3, nodeValue: ' including ', parentElement: unknown };
  unknown.childNodes = [barePrefix, bareSpace, bareName, unknownJoin, barePeriod];
  context.translateElementForTest(unknown);
  assert.equal(unknownJoin.nodeValue, ' including ', '未知结构不得改写');
});

test('automation-managed project warning keeps the automation name unchanged', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };
  for (const [kind, translatedKind] of [['project', '项目'], ['workspace', '工作区']]) {
    for (const name of ['Settings', 'Last 7 days', "Name $& $'"]) {
      const parent = { nodeType: 1, tagName: 'SPAN', closest() { return null; }, getAttribute() { return null; }, setAttribute() {} };
      const prefix = { nodeType: 3, nodeValue: 'This ', parentElement: parent };
      const type = { nodeType: 3, nodeValue: kind, parentElement: parent };
      const join = { nodeType: 3, nodeValue: ' is managed by the', parentElement: parent };
      const space = { nodeType: 3, nodeValue: ' ', parentElement: parent };
      const strong = { nodeType: 1, tagName: 'STRONG', parentElement: parent, closest(selector) { return selector === 'strong' ? this : null; } };
      const nameText = { nodeType: 3, nodeValue: name, parentElement: strong };
      const suffix = { nodeType: 3, nodeValue: ' automation and can only be deleted by deleting that automation.', parentElement: parent };
      parent.childNodes = [prefix, type, join, space, strong, suffix];
      context.translateElementForTest(parent);
      context.translateNodeForTest(nameText);
      assert.equal([prefix.nodeValue, type.nodeValue, join.nodeValue, nameText.nodeValue, suffix.nodeValue].join(''), `此${translatedKind}由自动化“${name}”管理，只能通过删除该自动化来删除此${translatedKind}。`);
      assert.equal(space.nodeValue, '');
      assert.equal(nameText.nodeValue, name);
      assert.equal(parent.childNodes[4], strong);
      context.translateElementForTest(parent);
      assert.equal(nameText.nodeValue, name);
      join.nodeValue = ' is managed by the';
      suffix.nodeValue = ' automation and can only be deleted by deleting that automation.';
      context.translateElementForTest(parent);
      assert.equal(join.nodeValue, '由自动化“');
      assert.equal(nameText.nodeValue, name);
      assert.equal(suffix.nodeValue, `”管理，只能通过删除该自动化来删除此${translatedKind}。`);
    }
  }
});

test('split settings messages preserve linked elements and product names', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };
  const node = (value) => ({ nodeType: 3, nodeValue: value });
  const parent = (tagName, children) => ({
    nodeType: 1, tagName, childNodes: children,
    get textContent() { return this.childNodes.map((child) => child.nodeType === 3 ? child.nodeValue : child.textContent).join(''); },
    closest() { return null; }, getAttribute() { return null; }, setAttribute() {},
  });
  const duplicate = parent('SPAN', [node('A '), node('project'), node(' with this name already exists.')]);
  context.translateElementForTest(duplicate);
  assert.equal(duplicate.textContent, '已存在同名项目。');

  const linkText = node('documentation');
  const link = { nodeType: 1, tagName: 'A', textContent: 'documentation', closest() { return null; } };
  linkText.parentElement = link;
  const creditMessage = parent('DIV', [node('For Antigravity Business consumption options, see'), node(' '), link, node('.')]);
  context.translateElementForTest(creditMessage);
  context.translateNodeForTest(linkText);
  assert.equal(creditMessage.childNodes[2], link);
  assert.equal(creditMessage.childNodes[0].nodeValue, '有关 Antigravity Business 的用量选项，请参阅');
  assert.equal(linkText.nodeValue, '文档');
  assert.equal(creditMessage.childNodes[3].nodeValue, '。');

  const button = parent('BUTTON', [node('Open '), node('Antigravity'), node(' panel')]);
  context.translateElementForTest(button);
  assert.equal(button.textContent, '打开 Antigravity 面板');
});

test('layout choices and remaining installed skill descriptions are localized', () => {
  for (const [input, expected] of [
    ['Knowledge Work', '知识工作'],
    ['Simplified interface for research, writing, and everyday tasks.', '精简界面，适合研究、写作和日常任务。'],
    ['Software Engineering', '软件工程'],
    ['Full interface for coding, developer tools, and managing agents.', '完整界面，适合编程、使用开发者工具和管理智能体。'],
    ['Settings for conversations outside of projects.', '项目外对话的设置。'],
    ['Interactive guide to design and create a scheduled background automation. Use this skill when the user wants to create an automated or recurring scheduled task (e.g. "summarize my emails every morning", "every Monday send me a to-do list"). Also triggered by the /automation slash command.', '设计并创建定时后台自动化任务的交互式指南。当用户希望创建自动执行或定期运行的任务时使用此技能（例如“每天早上汇总我的邮件”“每周一给我发送待办事项清单”）。/automation 斜杠命令也会触发此技能。'],
    ['How to render rich interactive HTML widgets inline in the chat or as standalone artifacts. Use this skill when you want to show the user diagrams, data visualizations, interactive controls, educational walkthroughs, or any rich visual content beyond plain text and markdown.', '介绍如何在对话中内嵌或以独立产物形式呈现丰富的交互式 HTML 组件。需要向用户展示图表、数据可视化、交互控件、教学演示，或纯文本和 Markdown 之外的其他丰富视觉内容时使用此技能。'],
    ["Migrates the user's MCP servers, skills, slash commands, subagents, and instruction files from other coding agents (Claude Code, Codex, Cursor, Gemini CLI) into one new Antigravity plugin. Use when the user wants to bring over, import, or migrate their setup or config from another agent or tool. Don't use for installing Marketplace plugins or authoring a new plugin from scratch (use the plugin skill).", '将用户在其他编码智能体（Claude Code、Codex、Cursor、Gemini CLI）中的 MCP 服务器、技能、斜杠命令、子智能体和指令文件迁移到一个新的 Antigravity 插件。当用户希望从其他智能体或工具导入或迁移其设置、配置时使用。不要用于安装插件市场中的插件或从头创建新插件（请使用 plugin 技能）。'],
    ['Automatically migrate legacy workflows to modern skills across global and workspace configurations. Scans for existing workflows, creates target SKILL.md files, and safely archives old workflow files.', '自动将全局及工作区配置中的旧工作流迁移为新版技能。会扫描已有工作流、创建目标 SKILL.md 文件，并安全归档旧工作流文件。'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
});

test('custom translations keep English or apply user wording', () => {
  const ctx = {
    window: {
      addEventListener() {}, removeEventListener() {}, location: { pathname: '/', href: 'http://127.0.0.1/' },
      __antigravityZhCustom: [['  request review ', ''], ['Turbo', '快速模式'], ['Default', 'Auto 模式'], ['', 'x'], 'bad', [42, null]],
    },
    document: { readyState: 'loading' },
  };
  vm.createContext(ctx);
  vm.runInContext(source.replace('  function run() {', '  globalThis.translateForTest = translate;\n  function run() {'), ctx);
  const t = ctx.translateForTest;
  assert.equal(t('Request Review'), 'Request Review', '译文为空：保留英文，匹配忽略大小写与首尾空白');
  assert.equal(t(' Turbo '), ' 快速模式 ', '使用自定义译文并保留首尾空白');
  assert.equal(t('快速模式'), '快速模式');
  assert.equal(t('Default'), 'Auto 模式');
  assert.equal(t('Auto 模式'), 'Auto 模式', '含英文的自定义译文不会被二次翻译');
  assert.equal(t('42'), '42');
  assert.equal(t('Every command requires approval.'), '每条命令都需要批准。', '名单外照常翻译');
  // 未注入名单时行为不变
  assert.equal(translate('Request Review'), '请求审查');
  assert.equal(translate('Turbo'), '极速');
});

test('custom outputs do not suppress independent text or attribute rules', () => {
  const parent = { nodeType: 1, closest() { return null; }, getAttribute() { return null; }, setAttribute() {} };
  const turbo = { nodeType: 3, nodeValue: 'Turbo', parentElement: parent };
  const defaults = { nodeType: 3, nodeValue: 'Default', parentElement: parent };
  const attrs = new Map([['title', 'Turbo'], ['aria-label', 'Default']]);
  const element = {
    nodeType: 1, parentElement: parent, closest() { return null; },
    getAttribute: (name) => attrs.get(name) ?? null, setAttribute: (name, value) => attrs.set(name, value),
  };
  const nodes = [parent, turbo, defaults, element];
  const document = {
    nodeType: 9, readyState: 'loading', documentElement: { lang: 'en' },
    querySelectorAll() { return []; },
    createTreeWalker() { let i = 0; return { nextNode: () => nodes[i++] ?? null }; },
  };
  const window = {
    addEventListener() {}, removeEventListener() {}, location: { pathname: '/', href: 'http://127.0.0.1/' },
    __antigravityZhCustom: [['Turbo', 'Default'], ['Default', '默认值']],
  };
  const ctx = { window, document, Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 }, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 } };
  vm.createContext(ctx);
  vm.runInContext(source.replace('  function run() {', '  globalThis.hooks = { applyChinese, translateNode, translateElement, setLang };\n  function run() {'), ctx);
  ctx.hooks.applyChinese(false);
  assert.equal(turbo.nodeValue, 'Default');
  assert.equal(defaults.nodeValue, '默认值');
  assert.equal(attrs.get('title'), 'Default');
  assert.equal(attrs.get('aria-label'), '默认值');
  turbo.__zh_patched = false;
  ctx.hooks.translateNode(turbo);
  ctx.hooks.translateElement(element);
  assert.equal(turbo.nodeValue, 'Default', 'observer must preserve this node’s custom output');
  assert.equal(attrs.get('title'), 'Default', 'observer must preserve this attribute’s custom output');
  turbo.nodeValue = 'High';
  turbo.__zh_patched = false;
  ctx.hooks.translateNode(turbo);
  assert.equal(turbo.nodeValue, '高', 'application changes must still be translated');
  ctx.hooks.setLang('en');
  assert.equal(defaults.nodeValue, 'Default');
  assert.equal(attrs.get('title'), 'Turbo');
});

test('English dates inside translated text become Chinese year/month/day', () => {
  for (const [input, expected] of [
    ['GPT-OSS will be removed from Antigravity on November 18, 2026.', 'GPT-OSS 将于 2026 年 11 月 18 日 从 Antigravity 中移除。'],
    ['GPT-OSS will be removed from Antigravity on Sept 3rd, 2027.', 'GPT-OSS 将于 2027 年 9 月 3 日 从 Antigravity 中移除。'],
    ['GPT-OSS will be removed from Antigravity on Jan. 5.', 'GPT-OSS 将于 1 月 5 日 从 Antigravity 中移除。'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
  // 纯英文（未翻译/用户数据）中的日期保持原样；非法日期与小写单词不改写
  assert.equal(translate('Released on November 18, 2026 by the team'), 'Released on November 18, 2026 by the team');
  assert.equal(translate('GPT-OSS will be removed from Antigravity on November 45.'), 'GPT-OSS 将于 November 45 从 Antigravity 中移除。');
  assert.equal(translate('Requesting permission to read /tmp/May 5, 2026.txt'), '正在请求权限：读取 /tmp/May 5, 2026.txt');
  assert.equal(translate('已选择 /workspace/May 5, 2026/report.txt'), '已选择 /workspace/May 5, 2026/report.txt');
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  const attrs = new Map([['title', '已选择 /workspace/May 5, 2026/report.txt']]);
  const element = {
    nodeType: 1, closest() { return null; },
    getAttribute: (name) => attrs.get(name) ?? null, setAttribute: (name, value) => attrs.set(name, value),
  };
  context.translateElementForTest(element);
  assert.equal(attrs.get('title'), '已选择 /workspace/May 5, 2026/report.txt');
  assert.equal(translate('GPT-OSS will be removed from Antigravity on /workspace/May 5, 2026/report.txt.'),
    'GPT-OSS 将于 /workspace/May 5, 2026/report.txt 从 Antigravity 中移除。');
});

test('2.30.0 permission and model menu tooltips are localized', () => {
  for (const [input, expected] of [
    ['Only this conversation uses this preset.', '仅此对话使用此预设。'],
    ['Your This Computer setting', '您的“本机”设置'],
    ['This Conversation', '此对话'],
    ['Limited time', '限时提供'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
});

test('Swarm skill descriptions and Carbon availability are localized', () => {
  for (const [input, expected] of [
    ["(Preview & Quota Heavy) Run a swarm: several agents working in parallel on one task, each in its own conversation, collaborating through a shared message board. Use when the work splits into pieces that can be done at the same time, or when a second pair of eyes should check the first pair's work.",
      '（预览版，配额消耗较高）启动智能体群组：多个智能体并行处理同一项任务，各自使用独立对话，并通过共享消息板协作。当工作可拆分成同时进行的部分，或需要其他智能体复核结果时使用。'],
    ['ONLY for the native-swarm worker whose brief says it is the monitor. On a timer, it checks whether the whole swarm has stalled and calls on the one member who can unstick it. Coordinators and other workers: do not load this.',
      '仅供任务说明中被指定为监控员的原生 Swarm 成员使用。它会定时检查整个群组是否停滞，并请能解除阻碍的成员介入。协调员和其他成员不要加载此技能。'],
    ['Gemini 4 Carbon is currently available to Ultra plan subscribers.', 'Gemini 4 Carbon 目前向 Ultra 方案订阅用户开放。'],
  ]) {
    assert.equal(translate(input), expected, input);
    assert.equal(translate(expected), expected, 'translations must be stable when observed again');
  }
  assert.equal(translate('Gemini 4 Carbon'), 'Gemini 4 Carbon');
});

test('updated IDE agent controls and status messages are localized', () => {
  for (const [input, expected] of [
    ['Stop Task', '停止任务'],
    ['Run (unsandboxed)', '运行（无沙盒）'],
    ['Review permissions', '检查权限'],
    ['Remote Permissions', '远程权限'],
    ['Forked conversation', 'Fork 对话'],
    ['Coordinator settings', '协调器设置'],
    ['No upcoming run.', '暂无后续运行。'],
    ['Paused. Resume it to schedule the next run.', '已暂停。恢复即可安排下次运行。'],
    ['Telemetry is turned off in settings', '已在设置中关闭遥测'],
    ['Telemetry is off for this conversation.', '此对话的遥测已关闭。'],
    ['Telemetry is off for all conversations.', '所有对话的遥测均已关闭。'],
    ['Run in a new git worktree', '在新的 Git 工作树中运行'],
    ['Your quota for this model is running low.', '您使用此模型的配额即将用完。'],
    ['Your AI credits balance is too low to continue.', '您的 AI 点数余额不足，无法继续。'],
    ['This conversation is in a different workspace.', '此对话位于不同的工作区。'],
    ['This project is associated with a different workspace.', '此项目关联了不同的工作区。'],
    ['Send a message in the main conversation first to start a side question', '请先在主对话中发送消息，再发起侧边提问'],
    ['This error is likely temporary. You can prompt the model to try again after some time.', '此错误可能是暂时的。您可以过一段时间再向模型发送提示词重试。'],
    ['You can prompt the model to try again or start a new conversation if the error persists.', '您可以向模型发送提示词重试；如果错误仍然存在，也可以发起新对话。'],
  ]) {
    assert.equal(translate(input), expected, input);
    assert.equal(translate(expected), expected, 'translations must be stable when observed again');
  }
});

test('2.31 controls, safe rewind explanations and Carbon model levels are localized', () => {
  for (const [input, expected] of [
    ['Run Now', '立即运行'],
    ['Manage Permissions', '管理权限'],
    ['Next: Review Permissions', '下一步：检查权限'],
    ['Please fill out all required values to continue.', '请填写所有必填值以继续。'],
    ['Select a model to send message', '请选择模型以发送消息'],
    ['Creating the forked conversation...', '正在创建 Fork 对话…'],
    ['Creating worktree for the forked conversation...', '正在为 Fork 对话创建工作树…'],
    ['Creating workspace for the forked conversation...', '正在为派生对话创建工作区...'],
    ['Failed to update permissions. Please try again.', '未能更新权限。请重试。'],
    ['Failed to resolve permissions. Please try again.', '未能解析权限。请重试。'],
    ['Cannot start best-of-N mode: some subagents are still running.', '无法启动 Best of N 模式：仍有子智能体运行中。'],
    ['Cannot start best-of-N mode: background tasks are still running.', '无法启动 Best of N 模式：仍有后台任务运行中。'],
    ['Cannot revert a message sent while the agent was running', '无法还原智能体运行时发送的消息'],
    ['Rewinds the conversation only. Files in this workspace stay as they are now.', '仅回退对话，此工作区内的文件保持当前状态。'],
    ['A full copy of this workspace, uncommitted changes included.', '此工作区的完整副本，包括未提交的更改。'],
    ['Keeps working in this workspace. Nothing is copied.', '继续在此工作区工作，不复制任何内容。'],
    ['Unlock the power of agent swarms.', '充分发挥智能体群组的能力。'],
    ['Open Swarm Board', '打开 Swarm 消息板'],
    ['Browser steps', '浏览器步骤'],
    ['Taking Screenshot', '正在截屏'],
    ['Clicked in Browser', '已在浏览器中点击'],
    ['Typed into Browser', '已键入到浏览器'],
    ['Semantic searching', '正在语义搜索'],
    ['Needs your approval', '需要您的批准'],
    ['Site Allowlist', '网站允许列表'],
    ['Add to allowlist', '添加到允许列表'],
    ['Added to allowlist', '已添加到允许列表'],
    ['Gemini 4 Carbon (High)', 'Gemini 4 Carbon (高)'],
    ['Select model, current: Gemini 4 Carbon (Low)', '选择模型，当前：Gemini 4 Carbon (低)'],
  ]) {
    assert.equal(translate(input), expected, input);
    assert.equal(translate(expected), expected, 'translations must be stable when observed again');
  }
  assert.equal(translate('Gemini 4 Carbon'), 'Gemini 4 Carbon', 'the model name is an identifier');
  assert.equal(translate('Unavailable'), '不可用');
});

test('2.31 activity labels preserve queries, paths, URLs and tool names', () => {
  for (const target of ['Last 7 days/10 files', "C:/中文/$& $$ $'", 'https://example.test/10 files?q=30 minutes', 'line one\nline two']) {
    for (const [prefix, translated] of [
      ['Read URL: ', '已读取 URL：'], ['Searched web: ', '已搜索网页：'],
      ['Searched for files: ', '已搜索文件：'], ['Invoked subagent: ', '已调用子智能体：'],
      ['Used MCP tool: ', '已使用 MCP 工具：'], ['Forked from ', '派生自 '],
    ]) {
      const input = ` ${prefix}${target} `;
      const expected = ` ${translated}${target} `;
      assert.equal(translate(input), expected);
      assert.equal(translate(expected), expected, 'observer processing must not alter dynamic content');
    }
    const input = `Using browser · ${target} (12s)`;
    const expected = `正在使用浏览器 · ${target}（12 秒）`;
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
  assert.equal(translate('Show 7 earlier steps'), '显示更早的 7 个步骤');
});

test('coordinator welcome preserves project names and split DOM nodes', () => {
  const originalWalker = context.document.createTreeWalker;
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  context.NodeFilter = { SHOW_TEXT: 4 };
  const suffix = ". I coordinate the work for this project. Ask me a question or hand me a task, and I'll answer directly or start workers that run in parallel.";
  const follow = "You can follow the workers in the Dashboard, and I'll post an update when something finishes or needs you.";
  try {
    for (const name of ['Last 7 days', "项目 $& $' / 10 files"]) {
      const prefix = { nodeType: 3, nodeValue: 'Welcome to ' };
      const nameNode = { nodeType: 3, nodeValue: name,
        parentElement: { closest: (selector) => selector === '[data-testid="coordinator-welcome"] strong' ? {} : null } };
      const suffixNodes = suffix.split(/(?<=\s)/).map((nodeValue) => ({ nodeType: 3, nodeValue }));
      const followNodes = follow.split(/(?<=\s)/).map((nodeValue) => ({ nodeType: 3, nodeValue }));
      const strong = { contains: (node) => node === nameNode };
      const first = { nodes: [prefix, nameNode, ...suffixNodes], querySelectorAll: () => [strong] };
      const second = { nodes: followNodes };
      const welcome = { matches: (selector) => selector === '[data-testid="coordinator-welcome"]', querySelectorAll: () => [first, second] };
      context.document.createTreeWalker = (root) => { let i = 0; return { nextNode: () => root.nodes[i++] ?? null }; };
      assert.equal(context.shouldSkipSubtreeForTest(nameNode), true);
      assert.equal(context.translateCoordinatorWelcomeForTest(welcome), true);
      assert.equal(nameNode.nodeValue, name);
      assert.equal(first.nodes.map((node) => node.nodeValue).join(''), `欢迎来到 ${name}。我是本项目的协调员。你可以向我提问或交给我任务，我会直接回答，或启动并行工作的成员。`);
      assert.equal(second.nodes.map((node) => node.nodeValue).join(''), '你可以在控制面板中查看各成员的进展；有任务完成或需要你参与时，我会发布更新。');
      assert.equal(context.translateCoordinatorWelcomeForTest(welcome), true);
      suffixNodes[1].nodeValue = 'application update ';
      context.translateCoordinatorWelcomeForTest(welcome);
      assert.equal(nameNode.nodeValue, name);
      assert.equal(suffixNodes[1].nodeValue, 'application update ', 'application changes must not be overwritten');
      assert.equal(prefix.nodeValue, 'Welcome to ', 'other translated pieces must be restored');
    }
  } finally {
    context.document.createTreeWalker = originalWalker;
  }
});

test('IDE quick settings hover descriptions preserve policy scope', () => {
  const pairs = [
    ['Show AI autocomplete suggestions in the editor', '在编辑器中显示 AI 自动补全建议'],
    ['Predict the location of your next edit and navigates you there with a tab keypress', '预测下一处编辑位置，按 Tab 键可跳转到该位置'],
    ['Enable navigation suggestions that predict your next edit', '启用预测下一处编辑位置的导航建议'],
    ['Always Proceed - Agent never asks for confirmation before executing terminal commands (except those in the Deny List)', '始终继续——智能体在执行终端命令前从不请求确认（拒绝列表中的命令除外）'],
    ['Request Review - Agent always asks for confirmation before executing terminal commands (except those in the Allow List)', '请求审查——智能体在执行终端命令前始终请求确认（允许列表中的命令除外）'],
    ['Always auto-execute commands unless they are in your deny list. This also allows Agent to auto-execute Browser controls.', '始终自动执行命令，拒绝列表中的命令除外。此设置也允许智能体自动执行浏览器操作。'],
    ['Never auto-execute commands unless they are in your allow list.', '从不自动执行命令，允许列表中的命令除外。'],
    ['Always Proceed - Trust the agent to do tasks end-to-end', '始终继续——信任智能体独立完成整个任务'],
    ['Agent Decides - Assist the agent to complete tasks', '由智能体决定——协助智能体完成任务'],
    ['Request Review - Collaborate with the agent to complete tasks', '请求审查——与智能体协作完成任务'],
    ["When enabled, Agent is given awareness of lint errors created by its edits and may fix them without explicit user prompting. Note that this may increase Agent's tool usage.", '启用后，智能体将获悉其编辑产生的 Lint 错误，并可在用户未明确要求的情况下修复这些错误。请注意，这可能增加智能体的工具使用量。'],
    ['Used to represent onboardingsteps which have not been completed', '用于表示尚未完成的入门步骤'],
    ['Used to represent onboarding steps which have been completed', '用于表示已完成的入门步骤'],
  ];
  for (const [input, expected] of pairs) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
  const multiline = pairs.slice(3, 5);
  assert.equal(translate(multiline.map(([input]) => input).join('\n')), multiline.map(([, output]) => output).join('\n'));
});

test('IDE hover portals translate dynamically while editor content is protected', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };
  const oldLocation = context.window.location;
  context.window.location = { pathname: '/workbench.html', href: 'vscode-file://vscode-app/workbench.html' };
  try {
    const attrs = new Map([['title', 'Show AI autocomplete suggestions in the editor']]);
    const hover = {
      nodeType: 1,
      closest(selector) { return selector.includes('.monaco-hover') ? this : null; },
      getAttribute(name) { return attrs.get(name) ?? null; },
      setAttribute(name, value) { attrs.set(name, value); },
    };
    const node = { nodeType: 3, nodeValue: 'Show AI autocomplete suggestions in the editor', parentElement: hover };
    context.translateNodeForTest(node);
    context.translateElementForTest(hover);
    assert.equal(node.nodeValue, '在编辑器中显示 AI 自动补全建议');
    assert.equal(attrs.get('title'), '在编辑器中显示 AI 自动补全建议');

    const editor = {
      nodeType: 1,
      closest(selector) { return selector.includes('.monaco-editor') ? this : null; },
    };
    const code = { nodeType: 3, nodeValue: 'Show AI autocomplete suggestions in the editor', parentElement: editor };
    context.translateNodeForTest(code);
    assert.equal(code.nodeValue, 'Show AI autocomplete suggestions in the editor');
  } finally {
    context.window.location = oldLocation;
  }
});

test('IDE native language supplement is version-gated, reversible, and preserves placeholders', () => {
  function setup(pathname = '/workbench.html', language = 'zh-cn') {
    const messages = new Array(16558);
    messages[3864] = 'Used to represent onboardingsteps which have not been completed';
    messages[3865] = 'Used to represent onboarding steps which have been completed';
    messages[3866] = 'Code with Agent';
    messages[147] = 'Extensions';
    messages[5685] = 'Click to focus this command in the terminal.';
    messages[5816] = 'All commands will be auto approved for this session';
    messages[13461] = 'Task not found: `{0}`';
    const window = {
      addEventListener() {}, removeEventListener() {},
      location: { pathname, href: `vscode-file://vscode-app${pathname}` },
      _VSCODE_NLS_LANGUAGE: language, _VSCODE_NLS_MESSAGES: messages,
    };
    const fresh = { window, document: { readyState: 'loading' } };
    vm.createContext(fresh);
    const instrumented = source.replace('  function run() {', '  globalThis.applyNls = applyIdeNlsMessages; globalThis.restoreNls = restoreIdeNlsMessages; globalThis.nlsEntries = ideNlsSupplement;\n  function run() {');
    vm.runInContext(instrumented, fresh);
    return { fresh, messages };
  }
  const { fresh, messages } = setup();
  fresh.applyNls();
  assert.equal(messages[147], '扩展');
  assert.equal(messages[5685], '单击聚焦终端中的此命令。');
  assert.equal(messages[5816], '此会话的所有命令将得到自动批准');
  assert.equal(messages[13461], '找不到任务：`{0}`');
  messages[147] = '应用更新后的内容';
  fresh.restoreNls();
  assert.equal(messages[147], '应用更新后的内容');
  assert.equal(messages[5685], 'Click to focus this command in the terminal.');

  for (const setupCase of [setup('/other.html'), setup('/workbench.html', 'en')]) {
    setupCase.fresh.applyNls();
    assert.equal(setupCase.messages[147], 'Extensions');
  }
  const mismatched = setup();
  mismatched.messages[3866] = 'different IDE build';
  mismatched.fresh.applyNls();
  assert.equal(mismatched.messages[147], 'Extensions');

  const indices = new Set();
  for (const [index, original, translated] of fresh.nlsEntries) {
    assert.ok(!indices.has(index), `duplicate native localization index ${index}`);
    indices.add(index);
    const sourceParameters = original.match(/\{\d+\}/g)?.sort() ?? [];
    const targetParameters = translated.match(/\{\d+\}/g)?.sort() ?? [];
    // IDE 2.6.0-2.8.0 中索引 5772 的 {1} 仅用于英文复数后缀 "s" 或 ""
    if (index === 5772) assert.deepEqual(sourceParameters, ['{0}', '{1}']);
    assert.deepEqual(index === 5772 ? ['{0}'] : sourceParameters, targetParameters);
    const protectedTokens = original.match(/\$\{[^}]+\}|\$\([^)]+\)|#[A-Za-z0-9_.-]+#|`[^`\r\n]+`|https?:\/\/[^\s)]+|--[\w-]+/g) ?? [];
    for (const token of protectedTokens) assert.ok(translated.includes(token), `native entry ${index} changed ${token}`);
    // VS Code language packs also encode a mnemonic as a single & before its letter.
    if (original.includes('&&')) assert.ok(/&&|&[A-Za-z]/.test(translated), `native entry ${index} lost its menu mnemonic`);
  }
  assert.ok(indices.size >= 700);
});

test('IDE native language supplement follows overlay language changes and cleanup', () => {
  const messages = new Array(16558);
  messages[3864] = 'Used to represent onboardingsteps which have not been completed';
  messages[3865] = 'Used to represent onboarding steps which have been completed';
  messages[3866] = 'Code with Agent';
  messages[147] = 'Extensions';
  const document = {
    nodeType: 9, readyState: 'loading', documentElement: { lang: 'zh-CN' },
    createTreeWalker() { return { nextNode() { return null; } }; },
    querySelectorAll() { return []; },
  };
  const window = {
    addEventListener() {}, removeEventListener() {},
    location: { pathname: '/workbench.html', href: 'vscode-file://vscode-app/workbench.html' },
    _VSCODE_NLS_LANGUAGE: 'zh-cn', _VSCODE_NLS_MESSAGES: messages,
  };
  class FakeMutationObserver { observe() {} disconnect() {} }
  const fresh = { window, document, MutationObserver: FakeMutationObserver,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 }, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 } };
  vm.createContext(fresh);
  const instrumented = source.replace('  function run() {', '  globalThis.runForTest = run;\n  function run() {');
  vm.runInContext(instrumented, fresh);
  fresh.runForTest();
  assert.equal(messages[147], '扩展');
  window.__antigravityZhSetLang('en');
  assert.equal(messages[147], 'Extensions');
  window.__antigravityZhSetLang('zh');
  assert.equal(messages[147], '扩展');
  window.__antigravityZhPatchCleanup();
  assert.equal(messages[147], 'Extensions');
});

test('IDE native supplement respects personal rules without changing unmatched entries', () => {
  const messages = new Array(16558);
  messages[3864] = 'Used to represent onboardingsteps which have not been completed';
  messages[3865] = 'Used to represent onboarding steps which have been completed';
  messages[3866] = 'Code with Agent';
  messages[147] = 'Extensions';
  messages[5685] = 'Click to focus this command in the terminal.';
  const window = {
    addEventListener() {}, removeEventListener() {},
    location: { pathname: '/workbench.html', href: 'vscode-file://vscode-app/workbench.html' },
    _VSCODE_NLS_LANGUAGE: 'zh-cn', _VSCODE_NLS_MESSAGES: messages,
    __antigravityZhCustom: [['extensions', ''], ['Click to focus this command in the terminal.', '聚焦命令']],
  };
  const ctx = { window, document: { readyState: 'loading' } };
  vm.createContext(ctx);
  vm.runInContext(source.replace('  function run() {', '  globalThis.hooks = { applyIdeNlsMessages, restoreIdeNlsMessages };\n  function run() {'), ctx);
  ctx.hooks.applyIdeNlsMessages();
  assert.equal(messages[147], 'Extensions');
  assert.equal(messages[5685], '聚焦命令');
  ctx.hooks.restoreIdeNlsMessages();
  assert.equal(messages[5685], 'Click to focus this command in the terminal.');
});

test('slash command descriptions are localized without changing commands', () => {
  const descriptions = [
    ['Run until the specified goal is completely finished.', '持续运行，直到指定目标完全完成。'],
    ['Compact the conversation now (summarize history to free up the context window).', '立即压缩对话（概括历史记录以释放上下文窗口空间）。'],
    ['Run an instruction on a recurring schedule or as a one-time timer.', '按周期计划或一次性定时执行一条指令。'],
    ['Invoke a browser agent for web tasks.', '调用浏览器智能体处理网页任务。'],
    ['Plan carefully before executing a task.', '执行任务前先仔细规划。'],
    ['Interview me to align on a plan.', '通过提问与我就计划达成一致。'],
    ['Invoke a team of agents to autonomously tackle large projects.', '调用智能体团队自主处理大型项目。'],
    ['Reflect on recent successes or corrections to capture reusable skills or rules.', '回顾近期的成功经验或修正，提炼可复用的技能或规则。'],
    ['Invoke the Boost multi-agent orchestrator for complex tasks.', '调用 Boost 多智能体协调器处理复杂任务。'],
  ];
  for (const [input, expected] of descriptions) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }

  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  for (const name of ['plan', 'browser', 'schedule', 'automation', 'Copy Path']) {
    const label = {
      nodeType: 1,
      closest(selector) {
        if (selector === '[data-testid="menu-option-label"]' || selector === '[data-mention-menu]') return this;
        return null;
      },
    };
    const node = { nodeType: 3, nodeValue: name, parentElement: label };
    context.translateNodeForTest(node);
    assert.equal(node.nodeValue, name, `suggestion label changed: ${name}`);
  }

  const category = {
    nodeType: 1,
    closest(selector) {
      if (selector === '[data-testid="menu-option-label"]' || selector === '[data-mention-menu]' || selector === '[data-testid="menu-category-row"]') return this;
      return null;
    },
  };
  const categoryText = { nodeType: 3, nodeValue: 'Browser', parentElement: category };
  context.translateNodeForTest(categoryText);
  assert.equal(categoryText.nodeValue, '浏览器');
});

test('fragmented slash descriptions translate without replacing highlight nodes or application updates', () => {
  const oldWalker = context.document.createTreeWalker;
  const oldNodeFilter = context.NodeFilter;
  context.NodeFilter = { SHOW_TEXT: 4 };
  context.document.createTreeWalker = (element) => {
    let index = 0;
    return { nextNode: () => element.textNodes[index++] ?? null };
  };
  try {
    const label = { textNodes: [{ nodeValue: 'plan' }] };
    const row = { querySelector: () => label };
    const description = {
      textNodes: [{ nodeValue: 'Plan ' }, { nodeValue: 'carefully' }, { nodeValue: ' before executing a task.' }],
      matches(selector) { return selector === '[data-testid="menu-option-description"]'; },
      closest(selector) {
        if (selector === '[data-mention-menu]') return this;
        if (selector === '[role="option"]') return row;
        return null;
      },
    };
    const originalNodes = [...description.textNodes];
    assert.equal(context.translateKnownSlashDescriptionForTest(description), true);
    assert.deepEqual(description.textNodes.map((node) => node.nodeValue), ['执行任务前先仔细规划。', '', '']);
    assert.equal(description.textNodes[1], originalNodes[1], 'highlight node was replaced');
    assert.equal(context.translateKnownSlashDescriptionForTest(description), true);

    description.textNodes[0].nodeValue = 'Application changed this text';
    assert.equal(context.translateKnownSlashDescriptionForTest(description), false);
    assert.equal(description.textNodes[0].nodeValue, 'Application changed this text');
    assert.equal(description.textNodes[1].nodeValue, 'carefully');
    assert.equal(description.textNodes[2].nodeValue, ' before executing a task.');

    const clippedLabel = { textNodes: [{ nodeValue: 'schedule' }] };
    const clipped = {
      textNodes: [{ nodeValue: '…schedule ' }, { nodeValue: 'or as a one-time timer.' }],
      matches(selector) { return selector === '[data-testid="menu-option-description"]'; },
      closest(selector) {
        if (selector === '[data-mention-menu]') return this;
        if (selector === '[role="option"]') return { querySelector: () => clippedLabel };
        return null;
      },
    };
    assert.equal(context.translateKnownSlashDescriptionForTest(clipped), true);
    assert.deepEqual(clipped.textNodes.map((node) => node.nodeValue), ['按周期计划或一次性定时执行一条指令。', '']);
  } finally {
    context.document.createTreeWalker = oldWalker;
    context.NodeFilter = oldNodeFilter;
  }
});

test('built-in "keep English labels" preset is off by default and toggles live', () => {
  const store = new Map();
  const parent = { nodeType: 1, closest() { return null; }, getAttribute() { return null; }, setAttribute() {} };
  const make = (value) => ({ nodeType: 3, nodeValue: value, parentElement: parent });
  const turbo = make('Turbo');
  const desc = make('Run all commands without restrictions.');
  const high = make('High');
  const title = make('This Conversation');
  const nodes = [parent, turbo, desc, high, title];
  const build = (custom) => {
    const doc = {
      nodeType: 9, readyState: 'loading', documentElement: { lang: 'en' },
      createTreeWalker() { let i = 0; return { nextNode: () => nodes[i++] ?? null }; },
      querySelectorAll() { return []; },
    };
    const win = {
      addEventListener() {}, removeEventListener() {}, location: { pathname: '/', href: 'http://127.0.0.1/' },
      localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) },
      __antigravityZhCustom: custom,
    };
    const ctx = { window: win, document: doc, Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 }, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 } };
    vm.createContext(ctx);
    vm.runInContext(source.replace('  function run() {', '  globalThis.hooks = { setEnglishLabels, applyChinese, setLang };\n  function run() {'), ctx);
    return ctx.hooks;
  };
  const snapshot = () => [turbo, desc, high, title].map((n) => n.nodeValue).join(' | ');

  let hooks = build([]);
  hooks.applyChinese(false);
  assert.equal(snapshot(), '极速 | 无限制运行所有命令。 | 高 | 此对话', '默认关闭：全部汉化');

  hooks.setEnglishLabels(true);
  assert.equal(snapshot(), 'Turbo | 无限制运行所有命令。 | High | This Conversation', '开启：选项名英文、说明中文');
  assert.equal(store.get('antigravityHansEnglishLabels'), '1');

  hooks.setLang('en');
  assert.equal(snapshot(), 'Turbo | Run all commands without restrictions. | High | This Conversation');
  hooks.setLang('zh');
  assert.equal(snapshot(), 'Turbo | 无限制运行所有命令。 | High | This Conversation');

  hooks.setEnglishLabels(false);
  assert.equal(snapshot(), '极速 | 无限制运行所有命令。 | 高 | 此对话', '关闭后恢复全部汉化');

  // 偏好持久化：新实例读取已开启的偏好；个人名单优先于预设
  store.set('antigravityHansEnglishLabels', '1');
  turbo.nodeValue = 'Turbo'; desc.nodeValue = 'Run all commands without restrictions.'; high.nodeValue = 'High'; title.nodeValue = 'This Conversation';
  hooks = build([['Turbo', '快速模式']]);
  hooks.applyChinese(true);
  assert.equal(snapshot(), '快速模式 | 无限制运行所有命令。 | High | This Conversation');
});

test('"keep English labels" preset preserves Orchestrator and model aria-label', () => {
  const store = new Map();
  const makeEl = (ariaLabel) => {
    const attrs = new Map(ariaLabel ? [['aria-label', ariaLabel]] : []);
    return {
      nodeType: 1,
      closest() { return null; },
      getAttribute: (name) => attrs.get(name) ?? null,
      setAttribute: (name, value) => attrs.set(name, String(value)),
    };
  };
  const parent = makeEl(null);
  const modelButton = makeEl('Select model, current: Orchestrator');
  const modelEffortButton = makeEl('Select model, current: Orchestrator High');
  const make = (value) => ({ nodeType: 3, nodeValue: value, parentElement: parent });
  const orchestrator = make('Orchestrator');
  const settings = make('Orchestrator Settings');
  const desc = make('Choose the models Orchestrator uses. A larger, smarter orchestrator model with a faster, cheaper executor gives high quality for fewer tokens.');
  const nodes = [parent, modelButton, modelEffortButton, orchestrator, settings, desc];
  const build = (custom) => {
    const doc = {
      nodeType: 9, readyState: 'loading', documentElement: { lang: 'en' },
      createTreeWalker() { let i = 0; return { nextNode: () => nodes[i++] ?? null }; },
      querySelectorAll() { return []; },
    };
    const win = {
      addEventListener() {}, removeEventListener() {}, location: { pathname: '/', href: 'http://127.0.0.1/' },
      localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) },
      __antigravityZhCustom: custom,
    };
    const ctx = { window: win, document: doc, Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 }, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 } };
    vm.createContext(ctx);
    vm.runInContext(source.replace('  function run() {', '  globalThis.hooks = { setEnglishLabels, applyChinese, setLang };\n  function run() {'), ctx);
    return ctx.hooks;
  };
  const descZh = '选择编排器使用的模型。将规模更大、更智能的编排器模型与速度更快、成本更低的执行器搭配使用，可用更少的 Token 获得高质量结果。';
  const snapshot = () => [
    orchestrator.nodeValue,
    settings.nodeValue,
    desc.nodeValue,
    modelButton.getAttribute('aria-label'),
    modelEffortButton.getAttribute('aria-label'),
  ].join(' | ');

  let hooks = build([]);
  hooks.applyChinese(false);
  assert.equal(
    snapshot(),
    `编排器 | 编排器设置 | ${descZh} | 选择模型，当前：编排器 | 选择模型，当前：编排器 高`,
    '默认关闭：Orchestrator 及模型无障碍标签全部汉化',
  );

  hooks.setEnglishLabels(true);
  assert.equal(
    snapshot(),
    `Orchestrator | 编排器设置 | ${descZh} | 选择模型，当前：Orchestrator | 选择模型，当前：Orchestrator High`,
    '开启：Orchestrator 与模型档位保留英文，标题与说明照常汉化',
  );

  hooks.setLang('en');
  assert.equal(
    snapshot(),
    'Orchestrator | Orchestrator Settings | Choose the models Orchestrator uses. A larger, smarter orchestrator model with a faster, cheaper executor gives high quality for fewer tokens. | Select model, current: Orchestrator | Select model, current: Orchestrator High',
  );
  hooks.setLang('zh');
  assert.equal(
    snapshot(),
    `Orchestrator | 编排器设置 | ${descZh} | 选择模型，当前：Orchestrator | 选择模型，当前：Orchestrator High`,
  );

  hooks.setEnglishLabels(false);
  assert.equal(
    snapshot(),
    `编排器 | 编排器设置 | ${descZh} | 选择模型，当前：编排器 | 选择模型，当前：编排器 高`,
    '关闭后恢复默认中文翻译',
  );

  // 个人自定义规则优先于内置「选项名保留英文」预设
  store.set('antigravityHansEnglishLabels', '1');
  orchestrator.nodeValue = 'Orchestrator';
  settings.nodeValue = 'Orchestrator Settings';
  desc.nodeValue = 'Choose the models Orchestrator uses. A larger, smarter orchestrator model with a faster, cheaper executor gives high quality for fewer tokens.';
  modelButton.setAttribute('aria-label', 'Select model, current: Orchestrator');
  modelEffortButton.setAttribute('aria-label', 'Select model, current: Orchestrator High');
  hooks = build([['Orchestrator', '调度器']]);
  hooks.applyChinese(true);
  assert.equal(
    snapshot(),
    `调度器 | 编排器设置 | ${descZh} | 选择模型，当前：Orchestrator | 选择模型，当前：Orchestrator High`,
  );
});

test('IDE workbench synchronizes language and label preferences with cross-origin agent frames', () => {
  function makePage(location, preferences = {}) {
    const listeners = new Map();
    const timers = new Map();
    const store = new Map(Object.entries(preferences));
    const parent = { nodeType: 1, closest() { return null; }, getAttribute() { return null; }, setAttribute() {} };
    const feedback = { nodeType: 3, nodeValue: 'Give Feedback', parentElement: parent };
    const turbo = { nodeType: 3, nodeValue: 'Turbo', parentElement: parent };
    const nodes = [parent, feedback, turbo];
    const document = {
      nodeType: 9, readyState: 'loading', documentElement: { lang: 'en' },
      querySelectorAll() { return []; },
      createTreeWalker() { let i = 0; return { nextNode: () => nodes[i++] ?? null }; },
    };
    const window = {
      location,
      localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) },
      addEventListener(type, handler) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(handler); },
      removeEventListener(type, handler) { listeners.get(type)?.delete(handler); },
    };
    const ctx = {
      window, document, Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 }, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
      setInterval(fn) { const id = timers.size + 1; timers.set(id, fn); return id; },
      clearInterval(id) { timers.delete(id); },
    };
    vm.createContext(ctx);
    vm.runInContext(source.replace('  function run() {', '  globalThis.hooks = { startPreferenceSync, setLang, setEnglishLabels, applyChinese };\n  function run() {'), ctx);
    return { ctx, window, feedback, turbo, timers, dispatch(type, event) { for (const handler of listeners.get(type) ?? []) handler(event); } };
  }

  const top = makePage({ pathname: '/workbench.html', href: 'vscode-file://vscode-app/workbench.html' }, { antigravityHansLang: 'en' });
  top.window.top = top.window;
  top.ctx.hooks.startPreferenceSync();
  const frame = makePage({ protocol: 'http:', hostname: '127.0.0.1', pathname: '/', href: 'http://127.0.0.1:63517/' });
  const childProxy = {
    postMessage(data, origin) {
      assert.equal(origin, 'http://127.0.0.1:63517');
      frame.dispatch('message', { data, source: topProxy, origin: 'vscode-file://vscode-app' });
    },
  };
  const topProxy = {
    postMessage(data) { top.dispatch('message', { data, source: childProxy, origin: 'http://127.0.0.1:63517' }); },
  };
  frame.window.top = topProxy;
  frame.ctx.hooks.applyChinese(false);
  assert.equal(frame.feedback.nodeValue, '提供反馈');
  frame.ctx.hooks.startPreferenceSync();
  assert.equal(frame.feedback.nodeValue, 'Give Feedback', 'frame adopts the workbench language on connection');
  top.ctx.hooks.setLang('zh');
  assert.equal(frame.feedback.nodeValue, '提供反馈');
  top.ctx.hooks.setEnglishLabels(true);
  assert.equal(frame.turbo.nodeValue, 'Turbo');
  top.ctx.hooks.setEnglishLabels(false);
  assert.equal(frame.turbo.nodeValue, '极速');

  frame.dispatch('message', { data: { type: 'antigravity-hans-preferences-state', lang: 'en', englishLabels: true }, source: {}, origin: 'http://evil.test' });
  frame.dispatch('message', { data: { type: 'antigravity-hans-preferences-state', lang: 'en', englishLabels: true }, source: topProxy, origin: 'https://example.test' });
  frame.dispatch('message', { data: { type: 'antigravity-hans-preferences-state', lang: 'invalid', englishLabels: true }, source: topProxy });
  assert.equal(frame.feedback.nodeValue, '提供反馈', 'untrusted or malformed messages cannot change the frame');
  let foreignReplies = 0;
  top.dispatch('message', { data: { type: 'antigravity-hans-preferences-request' }, source: { postMessage() { foreignReplies++; } }, origin: 'https://example.test' });
  assert.equal(foreignReplies, 0);

  frame.dispatch('storage', { key: 'antigravityHansLang', newValue: 'en' });
  assert.equal(frame.feedback.nodeValue, 'Give Feedback', 'same-origin storage events work in frames too');
  for (const tick of frame.timers.values()) tick();
  assert.equal(frame.feedback.nodeValue, '提供反馈', 'periodic requests recover after a parent reload');
  frame.window.__antigravityZhPatchCleanup();
  assert.equal(frame.timers.size, 0);
  top.ctx.hooks.setLang('en');
  assert.equal(frame.feedback.nodeValue, '提供反馈', 'cleanup unregisters preference listeners');
  top.window.__antigravityZhPatchCleanup();
});

test('IDE agent frames follow the workbench language on chat and plugin routes', () => {
  function makeAgentFrame(pathname) {
    const listeners = new Map();
    const parent = { nodeType: 1, closest() { return null; }, getAttribute() { return null; }, setAttribute() {} };
    const feedback = { nodeType: 3, nodeValue: 'Give Feedback', parentElement: parent };
    const document = {
      nodeType: 9, readyState: 'loading', documentElement: { lang: 'en' },
      querySelectorAll() { return []; },
      createTreeWalker() { let i = 0; const nodes = [parent, feedback]; return { nextNode: () => nodes[i++] ?? null }; },
    };
    const window = {
      location: { protocol: 'http:', hostname: '127.0.0.1', pathname, href: 'http://127.0.0.1:62524' + pathname },
      localStorage: { getItem: () => null, setItem() {} },
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    };
    const ctx = {
      window, document, Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 }, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
      setInterval: () => 1, clearInterval: () => {},
    };
    vm.createContext(ctx);
    vm.runInContext(source.replace('  function run() {', '  globalThis.hooks = { startPreferenceSync, setLang, applyChinese, setEnglishLabels };\n  function run() {'), ctx);
    return { ctx, window, feedback, dispatch(type, event) { for (const fn of listeners.get(type) ?? []) fn(event); } };
  }

  const topProxy = { postMessage() {} };
  const state = { type: 'antigravity-hans-preferences-state', lang: 'en', englishLabels: false };
  for (const route of ['/', '/settings-standalone', '/c/0cda9c66-37d4-4102-a2b0-1e2f351cca52', '/forked/abc/dev_1', '/customizations/plugins/test-plugin']) {
    const frame = makeAgentFrame(route);
    frame.window.top = topProxy;
    frame.ctx.hooks.applyChinese(false);
    assert.equal(frame.feedback.nodeValue, '提供反馈', route);
    frame.ctx.hooks.startPreferenceSync();
    frame.dispatch('message', { data: state, source: topProxy, origin: 'vscode-file://vscode-app' });
    assert.equal(frame.feedback.nodeValue, 'Give Feedback', `${route} 未跟随工作台语言状态`);
    frame.window.__antigravityZhPatchCleanup();
  }

  for (const route of ['/unknown-route', '/c/', '/c/../etc', '/settings-standalone/x']) {
    const frame = makeAgentFrame(route);
    frame.window.top = topProxy;
    frame.ctx.hooks.applyChinese(false);
    frame.ctx.hooks.startPreferenceSync();
    frame.dispatch('message', { data: state, source: topProxy, origin: 'vscode-file://vscode-app' });
    assert.equal(frame.feedback.nodeValue, '提供反馈', `${route} 不应接受语言状态`);
    frame.window.__antigravityZhPatchCleanup();
  }
});

test('IDE titlebar entry measures clearance against the toolbar container, not the whole right region', () => {
  const box = (left, right, top = 0, bottom = 34) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
  function makeNode(className, rect, children = []) {
    const matches = (selector) => (selector.startsWith('[class*="')
      ? className.includes(selector.slice(9, -2))
      : className.split(/\s+/).includes(selector.slice(1)));
    return {
      nodeType: 1, className, children, rect, isConnected: true,
      get firstElementChild() { return this.children[0] ?? null; },
      getAttribute() { return null; },
      setAttribute() {},
      closest() { return null; },
      getBoundingClientRect() { return this.rect; },
      querySelector(selector) {
        for (const child of this.children) {
          if (child.matches(selector)) return child;
          const found = child.querySelector(selector);
          if (found) return found;
        }
        return null;
      },
      matches,
    };
  }

  function buildAnchor({ actionLeft = 1414, winControls = true, actionContainer = true } = {}) {
    const center = makeNode('titlebar-center', box(757, 949));
    const toolbar = makeNode('action-toolbar-container', box(actionLeft, actionLeft + 155));
    const controls = makeNode('window-controls-container', box(1583, 1707));
    const rightChildren = [];
    if (actionContainer) rightChildren.push(toolbar);
    if (winControls) rightChildren.push(controls);
    const right = makeNode('titlebar-right', box(959, 1707), rightChildren);
    const titlebar = makeNode('part titlebar', box(0, 1707, 0, 35), [makeNode('titlebar-left', box(0, 747)), center, right]);
    const document = { readyState: 'loading', querySelectorAll: () => [titlebar], body: {} };
    const ctx = {
      window: {
        location: { href: 'vscode-file://vscode-app/workbench.html' }, innerWidth: 1707, top: null,
        addEventListener() {}, removeEventListener() {},
      },
      document,
    };
    ctx.window.top = ctx.window;
    vm.createContext(ctx);
    vm.runInContext(source.replace('  function run() {', '  globalThis.hook = { findTitlebarAnchor };\n  function run() {'), ctx);
    return { anchor: ctx.hook.findTitlebarAnchor(), toolbar, right };
  }

  // 命令中心与右侧工具区只差 10px，但按钮实际插入的工具容器距命令中心 465px。
  const mounted = buildAnchor();
  assert.ok(mounted.anchor, 'IDE 布局应返回标题栏锚点');
  assert.equal(mounted.anchor.mode, 'ide');
  assert.equal(mounted.anchor.container, mounted.toolbar);

  // 无工具容器时改为插入右侧区域本身，空隙不足仍应回退。
  assert.equal(buildAnchor({ actionContainer: false }).anchor, null, '右侧区域紧邻命令中心时必须回退');
  // 工具容器本身紧邻命令中心时同样回退。
  assert.equal(buildAnchor({ actionLeft: 960 }).anchor, null, '工具容器空间不足时必须回退');
});

test('desktop titlebar entry accepts Windows titlebar offset below in-window menu bar', () => {
  const box = (left, right, top, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
  function makeNode(className, rect, children = []) {
    const matches = (selector) => {
      if (selector.startsWith('[class*="')) return className.includes(selector.slice(9, -2));
      return selector.split('.').filter(Boolean).every((cls) => className.split(/\s+/).includes(cls));
    };
    return {
      nodeType: 1, className, children, rect, isConnected: true,
      get firstElementChild() { return this.children[0] ?? null; },
      get lastElementChild() { return this.children[this.children.length - 1] ?? null; },
      getAttribute() { return null; },
      closest() { return null; },
      getBoundingClientRect() { return this.rect; },
      querySelector(selector) {
        for (const child of this.children) {
          if (child.matches(selector)) return child;
          const found = child.querySelector(selector);
          if (found) return found;
        }
        return null;
      },
      matches,
    };
  }

  function runProbe({ tbTop = 30, tbBottom = 70, rightTop = 36, rightBottom = 64, btnRect = box(1470, 1528, 38, 62) } = {}) {
    const left = makeNode('flex items-center', box(257, 639, rightTop, rightBottom));
    const actionGroup = makeNode('flex items-center gap-1', box(1531, 1667, rightTop, rightBottom));
    const right = makeNode('flex items-center justify-end shrink-0', box(1531, 1707.33, rightTop, rightBottom), [actionGroup]);
    const titlebar = makeNode('flex w-full @container/titlebar', box(257, 1707.33, tbTop, tbBottom), [left, right]);
    const document = { readyState: 'loading', querySelectorAll: () => [titlebar], body: {} };
    const ctx = {
      window: {
        location: { href: 'https://127.0.0.1:22332/c/test' }, innerWidth: 1707, top: null,
        addEventListener() {}, removeEventListener() {},
      },
      document,
    };
    ctx.window.top = ctx.window;
    vm.createContext(ctx);
    vm.runInContext(
      source.replace('  function run() {', '  globalThis.hook = { findTitlebarAnchor, verifyTitlebarButtonGeometry };\n  function run() {'),
      ctx,
    );
    const anchor = ctx.hook.findTitlebarAnchor();
    const btn = { isConnected: true, getBoundingClientRect: () => btnRect };
    return { anchor, actionGroup, valid: anchor ? ctx.hook.verifyTitlebarButtonGeometry(btn, anchor) : false };
  }

  // Windows 桌面版顶部有 30px 窗内菜单栏，标题栏位于 30..70
  const winDesktop = runProbe();
  assert.ok(winDesktop.anchor, 'Windows 桌面版标题栏应被识别');
  assert.equal(winDesktop.anchor.mode, 'desktop');
  assert.equal(winDesktop.anchor.container, winDesktop.actionGroup);
  assert.equal(winDesktop.valid, true, '标题栏内按钮几何校验应通过');

  // DPI 缩放下按钮底缘略超 64px 但仍在标题栏内，也应通过
  const scaled = runProbe({ rightTop: 38, rightBottom: 68, btnRect: box(1470, 1528, 42, 66) });
  assert.ok(scaled.anchor);
  assert.equal(scaled.valid, true);

  // 按钮掉出标题栏下方应拒绝
  const overflowed = runProbe({ btnRect: box(1470, 1528, 72, 96) });
  assert.equal(overflowed.valid, false, '超出标题栏下沿的按钮应被拒绝');

  // 页面正文中的伪标题栏（top 过深）仍应忽略
  const midPage = runProbe({ tbTop: 120, tbBottom: 160, rightTop: 126, rightBottom: 154 });
  assert.equal(midPage.anchor, null, '正文区域中的非顶栏元素不得被识别为标题栏');
});

test('normal app shares preferences only with the recognized Swarm plugin frame', () => {
  const listeners = new Map();
  const window = {
    location: { protocol: 'https:', hostname: '127.0.0.1', pathname: '/', href: 'https://127.0.0.1:50648/' },
    localStorage: { getItem: (key) => key === 'antigravityHansLang' ? 'en' : key === 'antigravityHansEnglishLabels' ? '1' : null },
    addEventListener(type, handler) { listeners.set(type, handler); },
    removeEventListener(type, handler) { if (listeners.get(type) === handler) listeners.delete(type); },
  };
  window.top = window;
  const ctx = { window, document: { readyState: 'loading' } };
  vm.createContext(ctx);
  vm.runInContext(source.replace('  function run() {', '  globalThis.startSyncForTest = startPreferenceSync;\n  function run() {'), ctx);
  ctx.startSyncForTest();
  const replies = [];
  const peer = { postMessage(data, origin) { replies.push({ data, origin }); } };
  const request = { type: 'antigravity-hans-preferences-request' };
  listeners.get('message')({ data: request, source: peer, origin: 'plugin://swarm--swarm_board-ab12c' });
  assert.equal(replies.length, 1);
  assert.equal(replies[0].data.lang, 'en');
  assert.equal(replies[0].data.englishLabels, true);
  assert.equal(replies[0].origin, 'plugin://swarm--swarm_board-ab12c');
  listeners.get('message')({ data: request, source: peer, origin: 'plugin://swarm--swarm_board-7192' });
  assert.equal(replies.length, 2);
  assert.equal(replies[1].origin, 'plugin://swarm--swarm_board-7192');
  listeners.get('message')({ data: request, source: peer, origin: 'plugin://swarm--swarm_board-ab12c.example' });
  assert.equal(replies.length, 2, 'unrecognized plugin origins must not receive preferences');
  window.__antigravityZhPatchCleanup();
  assert.equal(listeners.has('message'), false);
});

test('2.34.0 normal app greetings, orchestrator settings and controls are localized', () => {
  for (const [input, expected] of [
    ['Good to see you, 张三（alice）. What\'s next?', '很高兴见到你，张三（alice）。接下来做什么？'],
    ['Hey 张三（alice）, what should we build today?', '嗨，张三（alice），今天想构建什么？'],
    ['Welcome back, 张三（alice）. Where should we pick up?', '欢迎回来，张三（alice）。我们从哪里继续？'],
    ['Branch, current: main', '分支，当前：main'],
    ['Branch, current: feat/new-ui', '分支，当前：feat/new-ui'],
    ['Orchestrator Settings', '编排器设置'],
    ['Orchestrator Model', '编排器模型'],
    ['Executor Model', '执行器模型'],
    ['Orchestrator', '编排器'],
    ['Choose the models Orchestrator uses. A larger, smarter orchestrator model with a faster, cheaper executor gives high quality for fewer tokens.', '选择编排器使用的模型。将规模更大、更智能的编排器模型与速度更快、成本更低的执行器搭配使用，可用更少的 Token 获得高质量结果。'],
    ['Plans the work, makes design decisions, and reviews the result. Pick a top-tier model. You can also pick one per conversation from the Orchestrator row in the model menu.', '规划工作、制定设计决策并审查结果。请选择顶级模型。您也可以在模型菜单的“编排器”行中为每个对话单独选择。'],
    ['Carries out the plan: searches, edits, builds, and tests. Pick a faster, cheaper model.', '执行计划：搜索、编辑、构建和测试。请选择更快速、更经济的模型。'],
    ['Input Box', '输入框'],
    ['Choose which key sends a message in the chat composer.', '选择在对话输入框中用于发送消息的按键。'],
    ['Press Enter to send, Shift+Enter for a new line.', '按 Enter 键发送，按 Shift+Enter 换行。'],
    ['Press Ctrl+Enter to send, Enter for a new line.', '按 Ctrl+Enter 发送，按 Enter 键换行。'],
    ['Font Size', '字体大小'],
    ['Code Preview', '代码预览'],
    ['Background color picker', '背景色选择器'],
    ['Foreground color picker', '前景色选择器'],
    ['Accent color picker', '强调色选择器'],
    ['Submit Prompt (Alternate to Enter)', '提交提示（替代 Enter 键）'],
    ['Enter always submits. This adds a second shortcut.', 'Enter 键始终用于提交。这会添加第二个快捷键。'],
    ['Jump to Previous Prompt', '跳转到上一个提示'],
    ['Jump to Next Prompt', '跳转到下一个提示'],
    ['Side Question Selection', '针对所选内容提出侧边问题'],
    ['Terminal: Select All', '终端：全选'],
    ['You are subscribed to the best Google AI plan.', '您已订阅最高级别的 Google AI 方案。'],
    ['Delete All Data', '删除所有数据'],
    ['Connect to Google Workspace, including Docs, Sheets, Slides, Drive, Calendar, and Gmail.', '连接到 Google Workspace，包括 Docs、Sheets、Slides、Drive、Calendar 和 Gmail。'],
    ['Search, read, draft, and send emails in Gmail.', '在 Gmail 中搜索、阅读、起草和发送邮件。'],
    ['Thinking effort', '思考力度'],
    ['Extra High', '极高'],
    ['Controls how much time and quota the model spends reasoning before responding. Higher effort improves accuracy on hard problems, at the cost of slower responses and higher quota use.', '控制模型在回答前用于推理的时间和配额。力度越高，解决难题的准确率越高，但响应速度会变慢，消耗的配额也会增加。'],
    ['Gemini 4 Neon High', 'Gemini 4 Neon 高'],
    ['Gemini 4 Neon Extra High', 'Gemini 4 Neon 极高'],
    ['5h limit', '5 小时限额'],
    ['Resets in 6d 13h', '6 天 13 小时后重置'],
    ['Resets in 56m', '56 分钟后重置'],
    ['98% left', '剩余 98%'],
    ['100% left', '剩余 100%'],
    ['4h', '4小时'],
    ['Project: Antigravity-Hans', '项目：Antigravity-Hans'],
    ['Open conversation 00000000-0000-4000-8000-000000000001', '打开对话 00000000-0000-4000-8000-000000000001'],
    ['Updated 11:20 PM', '更新于 11:20 PM'],
    ['GPT-OSS 120B (Medium)', 'GPT-OSS 120B (中)'],
    ['Leaving Soon', '即将下线'],
    ['For most deep reasoning and complex problems', '适用于大多数深度推理与复杂问题'],
    ['The original Gemini 4 model for advanced workflows. Leaving on Nov 30.', '面向高级工作流的原版 Gemini 4 模型。将于 11 月 30 日下线。'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected, `translation not idempotent: ${expected}`);
  }
  assert.equal(translate('1 agent running'), '1 个智能体正在运行');
  assert.equal(translate('3 agents running'), '3 个智能体正在运行');
  assert.equal(translate('No agents running'), '没有正在运行的智能体');

  // 模型菜单中的 New 徽章译为「新」，独立按钮仍译为「新建」
  const badgeNode = {
    nodeType: 3,
    nodeValue: 'New',
    parentElement: { closest(sel) { return sel.includes('[role="menuitem"]') ? {} : null; } },
  };
  context.translateNodeForTest(badgeNode);
  assert.equal(badgeNode.nodeValue, '新');
  assert.equal(translate('New'), '新建');
});

test('2.8.0 IDE controls, marketplace and strict mode descriptions are localized', () => {
  for (const [input, expected] of [
    ['Ask first', '先询问'],
    ['Always run', '始终运行'],
    ['Accept all', '全部接受'],
    ['Reject all', '全部拒绝'],
    ['Tool Calls', '工具调用'],
    ['Fix with Agent', '使用智能体修复'],
    ['Refresh MCP servers', '刷新 MCP 服务器'],
    ['Auto (detected)', '自动（已检测）'],
    ['Connected apps', '已连接的应用'],
    ['Execute JavaScript Policy', '执行 JavaScript 策略'],
    ['Browser allowlisted URLs', '浏览器允许列表 URL'],
    ['Searching Agent Market...', '正在搜索智能体市场...'],
    ['Show more results on Agent Market', '在智能体市场中查看更多结果'],
    ['New Editor Window', '新建编辑器窗口'],
    ['Toggle Status Bar', '切换状态栏'],
    ['Agent will always ask to review in strict mode.', '严格模式下，智能体始终会请求你审核。'],
    ['Agent cannot modify files outside of the workspace in strict mode.', '严格模式下，智能体无法修改工作区之外的文件。'],
    ['Select an Antigravity action', '选择 Antigravity 操作'],
    ['Add Selection to Chat', '将所选内容添加到对话'],
    ['Focus Panel', '聚焦面板'],
    ['Manage Data Sharing & Telemetry', '管理数据共享与遥测'],
    ['Open Changelog', '打开更新日志'],
    ['Show Third Party Notices', '显示第三方声明'],
    ['Reset Conversation State', '重置对话状态'],
    ['Toggle Inline Diff', '切换行内差异'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected, `translation not idempotent: ${expected}`);
  }

  // 主窗口下，即使工作区名含 antigravity 导致节点带有 antigravity-hans-name-dir-icon 类名，
  // 资源管理器文件树中的目录名与文件名也绝不能被误翻
  const oldPathname = context.window.location.pathname;
  const oldHref = context.window.location.href;
  context.window.location.pathname = '/workbench.html';
  context.window.location.href = 'vscode-file://vscode-app/workbench.html';
  try {
    const explorerLabel = {
      nodeType: 1,
      closest(sel) {
        if (sel.includes('.explorer-folders-view') || sel.includes('.explorer-item')) return this;
        if (sel.includes('[class*="antigravity"]')) return this;
        return null;
      },
    };
    const explorerText = { nodeType: 3, nodeValue: 'resources', parentElement: explorerLabel };
    context.translateNodeForTest(explorerText);
    assert.equal(explorerText.nodeValue, 'resources');
  } finally {
    context.window.location.pathname = oldPathname;
    context.window.location.href = oldHref;
  }

  // conversation-view 容器自身带 data-cascade-id 时，不应把内部输入框占位符误判为侧边栏历史会话标题
  const placeholderEl = {
    nodeType: 1,
    closest(sel) {
      if (sel.includes('[data-cascade-id]:not([data-testid="conversation-view"])')) return null;
      return null;
    },
  };
  const placeholderNode = { nodeType: 3, nodeValue: 'Ask anything, @ to mention, / for actions', parentElement: placeholderEl };
  context.translateNodeForTest(placeholderNode);
  assert.equal(placeholderNode.nodeValue, '随时提问，@ 可提及，/ 可执行操作');
});


test('2.34.0 model picker New badges are distinct from create actions', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };
  const badgeSelector = '[data-testid="model-selector-panel"] .bg-secondary.rounded-full';

  for (const [inModelBadge, input, expected] of [
    [true, ' New ', ' 新 '],
    [true, 'New', '新'],
    [true, 'Notice', '提示'],
    [false, 'New', '新建'],
    [false, 'New Conversation', '新建对话'],
  ]) {
    const label = {
      nodeType: 1,
      closest(selector) { return inModelBadge && selector === badgeSelector ? this : null; },
      getAttribute() { return null; },
    };
    const text = { nodeType: 3, nodeValue: input, parentElement: label };
    context.translateNodeForTest(text);
    assert.equal(text.nodeValue, expected);
    text.__zh_patched = false;
    context.translateNodeForTest(text);
    assert.equal(text.nodeValue, expected, 'reprocessing changed the translation');
  }
});


test('2.35.1 desktop environment, text direction and running-state labels are localized', () => {
  for (const [input, expected] of [
    ['SSH Host', 'SSH 主机'],
    ['Search Hosts…', '搜索主机…'],
    ['Loading Hosts…', '正在加载主机…'],
    ['No matching hosts', '无匹配的主机'],
    ['No hosts in ~/.ssh/config yet', '~/.ssh/config 中尚无主机'],
    ['Connect to SSH Host…', '连接到 SSH 主机…'],
    ["Create a project on a machine you reach over SSH. It opens in that host's own window.", '在通过 SSH 连接的计算机上创建项目。该项目会在该主机的独立窗口中打开。'],
    ['1 hidden host', '1 台隐藏的主机'],
    ['5 hidden hosts', '5 台隐藏的主机'],
    ['Switch to default text direction', '切换为默认文本方向'],
    ['Switch to RTL text direction', '切换为 RTL 文本方向'],
    ['Model cannot be changed while the agent is running', '智能体运行期间无法更换模型'],
    ['Permissions cannot be changed while the agent is running', '智能体正在运行时无法更改权限'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
  assert.equal(translate('example: 5 hidden hosts'), 'example: 5 hidden hosts');
});

test('2.35.1 only the plugin details Added badge uses the plugin translation', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };
  const badgeSelector = '[data-testid="plugin-detail-added-badge"]';
  for (const isBadge of [true, false]) {
    const label = {
      nodeType: 1,
      closest(selector) { return isBadge && selector === badgeSelector ? this : null; },
      getAttribute() { return null; },
    };
    const text = { nodeType: 3, nodeValue: 'Added', parentElement: label };
    context.translateNodeForTest(text);
    assert.equal(text.nodeValue, isBadge ? '已添加' : 'Added');
  }
});


test('2.35.2 model selection notes localize the tooltip and accessible label', () => {
  for (const [input, expected] of [
    ['Applies to /btw and messages sent after this turn', '适用于 /btw 和此轮次之后发送的消息'],
    ['Applies to messages sent after this turn', '适用于此轮次之后发送的消息'],
  ]) {
    assert.equal(translate(input), expected);
    const label = translate('Select model, current: Gemini 4 Neon Medium. ' + input);
    assert.equal(label, '选择模型，当前：Gemini 4 Neon 中. ' + expected);
    assert.equal(translate(label), label);
  }
  assert.equal(translate('Model cannot be changed while the agent is running'), '智能体运行期间无法更换模型');
  assert.equal(translate('Permissions cannot be changed while the agent is running'), '智能体正在运行时无法更改权限');
});

test('2.35.2 orchestrator routing, SSH dialog, browsing data and /btw validation are localized', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };

  // 1. 静态词条与动态模板（含二次翻译幂等与变量保护）
  for (const [input, expected] of [
    ['Model selection', '模型选择'],
    [
      'Default uses server-managed routing and Orchestrator quota. Custom pins specific models for orchestration and execution.',
      '“默认”使用服务器托管路由和编排器配额。“自定义”可为编排和执行指定特定模型。',
    ],
    ['Orchestrator model selection', '编排器模型选择'],
    ['Default (Gemini Pro)', '默认 (Gemini Pro)'],
    ["The Orchestrator's own planner", '编排器自带规划器'],
    ['Open SSH Host', '打开 SSH 主机'],
    ['Connect to SSH Host', '连接到 SSH 主机'],
    ['Stop SSH Server…', '停止 SSH 服务器…'],
    ['Switch to This Computer', '切换到此计算机'],
    ['Switch To', '切换至'],
    ['Then create the project in its window.', '然后在其窗口中创建项目。'],
    ["A host can't contain spaces.", '主机名不能包含空格。'],
    ['Connecting…', '正在连接…'],
    ['Remove from Recent', '从最近使用中移除'],
    ['Hide from this list', '从列表中隐藏'],
    ['Show in the list again', '再次在列表中显示'],
    ['SSH Config', 'SSH 配置'],
    ['SSH Config (work_ssh_config)', 'SSH 配置 (work_ssh_config)'],
    ['SSH config:', 'SSH 配置：'],
    ['SSH config: ~/.ssh/config (default)', 'SSH 配置：~/.ssh/config（默认）'],
    ['SSH config: work_ssh_config', 'SSH 配置：work_ssh_config'],
    ['~/.ssh/config (default)', '~/.ssh/config（默认）'],
    ['Choose File…', '选择文件…'],
    ['Use Default', '使用默认'],
    ['Hidden hosts', '已隐藏的主机'],
    ["Couldn't load your SSH hosts", '无法加载 SSH 主机'],
    ["Couldn't load your SSH hosts. You can still type one.", '无法加载 SSH 主机。你仍可手动输入。'],
    ['The Hub sent an unexpected response.', 'Hub 返回了意外的响应。'],
    ['Enter [user@]host[:port], or pick a host from your SSH config.', '输入 [user@]host[:port]，或从 SSH 配置中选择主机。'],
    ['Connected to prod-box', '已连接到 prod-box'],
    ['Connected to default', '已连接到 default'],
    ['Connecting to prod-box…', '正在连接到 prod-box…'],
    ["Couldn't connect to prod-box", '无法连接到 prod-box'],
    ['Removed prod-box from Recent', '已从最近使用中移除 prod-box'],
    ["Couldn't remove prod-box from Recent", '无法从最近使用中移除 prod-box'],
    ['No hosts in work_ssh_config yet. Type one above.', 'work_ssh_config 中还没有主机，你可在上方输入。'],
    ['No hosts in ~/.ssh/config yet. Type one above.', '~/.ssh/config 中还没有主机，你可在上方输入。'],
    ['Browsing data', '浏览数据'],
    [
      'Clear history, cookies and site data from the built-in browser, or manage cookies for each site.',
      '清除内置浏览器中的历史记录、Cookie 和网站数据，或管理每个网站的 Cookie。',
    ],
    ['Cleared built-in browser data', '已清除内置浏览器数据'],
    ['Cleared built-in browser history', '已清除内置浏览器历史记录'],
    ['Clear Browsing Data?', '要清除浏览数据吗？'],
    ["Choose what to clear from the built-in browser. It can't be undone.", '请选择要从内置浏览器中清除的内容。此操作无法撤销。'],
    ['Visited URLs and autocomplete suggestions.', '访问过的 URL 和自动补全建议。'],
    ['Cookies and other site data', 'Cookie 和其他网站数据'],
    [
      'Cookies, site storage and cache. Signs you out of all sites in the built-in browser and reloads its open tabs.',
      'Cookie、网站存储和缓存。这会使您退出内置浏览器中所有网站的登录状态，并重新加载其中打开的标签页。',
    ],
    [
      'An agent is using the built-in browser. Clearing its data signs the agent out of sites and may interrupt its task.',
      '有智能体正在使用内置浏览器。清除浏览器数据会使该智能体退出各网站的登录状态，并可能中断其任务。',
    ],
    ["Couldn't clear browsing data. Try again.", '无法清除浏览数据。请重试。'],
    ['Cookies by Site', '各网站的 Cookie'],
    [
      "Cookies the built-in browser stores for each site. Deleting a site's cookies usually signs you out of it. Other site data (local storage, IndexedDB, cache) is cleared only by Browsing data → Clear.",
      '内置浏览器为每个网站存储的 Cookie。删除网站的 Cookie 通常会使您退出该网站的登录状态。其他网站数据（本地存储、IndexedDB、缓存）只能通过“浏览数据 → 清除”来清除。',
    ],
    ['Loading cookies…', '正在加载 Cookie…'],
    ["Couldn't load cookies.", '无法加载 Cookie。'],
    ['No sites have cookies in the built-in browser.', '内置浏览器中没有任何网站的 Cookie。'],
    ['Search sites...', '搜索网站…'],
    ['Search sites', '搜索网站'],
    ['Sites with cookies', '存有 Cookie 的网站列表'],
    ['1 cookie', '1 个 Cookie'],
    ['12 cookies', '12 个 Cookie'],
    ['Delete cookies for example.com', '删除 example.com 的 Cookie'],
    ['Deleted cookies for example.com', '已删除 example.com 的 Cookie'],
    ["Couldn't delete cookies for example.com. Try again.", '无法删除 example.com 的 Cookie，请重试。'],
    ['No sites match “Cancel”.', '没有匹配“Cancel”的站点。'],
    ['Enter a side question after /btw', '请在 /btw 后输入侧边提问'],
  ]) {
    assert.equal(translate(input), expected, input);
    assert.equal(translate(expected), expected, `translation not idempotent: ${expected}`);
  }

  // 2. aria-label 专项模板优先于通用 Remove / Delete
  const targetHost = "prod-box $& $$ $'";
  for (const [input, expected] of [
    [`Remove ${targetHost} from Recent`, `从最近使用中移除：${targetHost}`],
    [`Hide ${targetHost} from this list`, `从此列表中隐藏：${targetHost}`],
    [`Show ${targetHost} in the list again`, `在列表中重新显示：${targetHost}`],
    [`Delete cookies for ${targetHost}`, `删除 Cookie：${targetHost}`],
  ]) {
    const attrs = new Map([['aria-label', input]]);
    const element = {
      nodeType: 1,
      closest() { return null; },
      getAttribute(name) { return attrs.get(name) ?? null; },
      setAttribute(name, value) { attrs.set(name, value); },
    };
    context.translateElementForTest(element);
    assert.equal(attrs.get('aria-label'), expected, input);
    context.translateElementForTest(element);
    assert.equal(attrs.get('aria-label'), expected, `aria-label not idempotent: ${input}`);
  }

  // 3. React 拆分纯文本兄弟节点（中间变量即使与英文词条同名也不得被翻译）
  const splitCases = [
    {
      matchTestId: 'ssh-connect-error',
      mode: 'closest',
      parts: ["Couldn't connect to ", 'default'],
      expected: ['无法连接到 ', 'default'],
    },
    {
      matchTestId: 'ssh-connect-dialog',
      mode: 'closest',
      parts: ['No hosts in ', 'default', ' yet. Type one above.'],
      expected: ['', 'default', ' 中还没有主机，你可在上方输入。'],
    },
    {
      matchTestId: 'browser-site-data-delete-error',
      mode: 'matches',
      parts: ["Couldn't delete cookies for ", 'example.com', '. Try again.'],
      expected: ['无法删除 ', 'example.com', ' 的 Cookie，请重试。'],
    },
    {
      matchTestId: 'browser-site-data-no-match',
      mode: 'matches',
      parts: ['No sites match “', 'Cancel', '”.'],
      expected: ['没有匹配“', 'Cancel', '”的站点。'],
    },
  ];
  for (const item of splitCases) {
    const childNodes = item.parts.map((value) => ({ nodeType: 3, nodeValue: value }));
    const element = {
      nodeType: 1,
      childNodes,
      matches(sel) { return item.mode === 'matches' && sel.includes(item.matchTestId); },
      closest(sel) { return item.mode === 'closest' && sel.includes(item.matchTestId) ? this : null; },
      getAttribute() { return null; },
    };
    for (const n of childNodes) n.parentElement = element;
    context.translateElementForTest(element);
    assert.deepEqual(childNodes.map((n) => n.nodeValue), item.expected);
    for (const n of childNodes) context.translateNodeForTest(n);
    assert.deepEqual(childNodes.map((n) => n.nodeValue), item.expected);
    context.translateElementForTest(element);
    assert.deepEqual(childNodes.map((n) => n.nodeValue), item.expected);
  }
});

test('code lines, diff viewers, frontmatter, file tree items, and file paths are skipped; diff expand button is localized', () => {
  // 1. 代码行、代码块、YAML frontmatter、文件树节点与文件相对路径均须跳过，防止 business/custom 等 token 被误翻
  const skippedSelectors = [
    '.code-line',
    '.code-block',
    '.line-content',
    '.markdown-frontmatter',
    '[data-testid="markdown-frontmatter"]',
    '[data-testid="tab-file-tree-sidebar"] [role="treeitem"]',
    '[data-testid="file-title-name"] + div:not([data-testid])',
  ];
  for (const matchedSelector of skippedSelectors) {
    for (const token of ['business', 'custom', 'default', 'models', 'context']) {
      const parentElement = {
        nodeType: 1,
        closest(selector) {
          return selector.includes(matchedSelector) ? this : null;
        },
      };
      const textNode = { nodeType: 3, nodeValue: token, parentElement };
      assert.equal(context.shouldSkipSubtreeForTest(textNode), true, `${matchedSelector} should skip "${token}"`);
      context.translateNodeForTest(textNode);
      assert.equal(textNode.nodeValue, token, `${matchedSelector} must not translate "${token}"`);
    }
  }

  // 2. Diff 折叠行展开按钮：["+", count, " more", " ", "line"|"lines"] -> "+<count> 行"，且二次扫描幂等
  for (const [parts, expected] of [
    [['+', '15', ' more', ' ', 'lines'], ['+', '15', ' 行', '', '']],
    [['+', '1', ' more', ' ', 'line'], ['+', '1', ' 行', '', '']],
  ]) {
    const childNodes = parts.map((value) => ({ nodeType: 3, nodeValue: value }));
    const button = {
      nodeType: 1,
      tagName: 'BUTTON',
      childNodes,
      matches() { return false; },
      closest() { return null; },
      getAttribute() { return null; },
    };
    for (const n of childNodes) n.parentElement = button;
    context.translateElementForTest(button);
    assert.deepEqual(childNodes.map((n) => n.nodeValue), expected);
    for (const n of childNodes) context.translateNodeForTest(n);
    assert.deepEqual(childNodes.map((n) => n.nodeValue), expected);
    context.translateElementForTest(button);
    assert.deepEqual(childNodes.map((n) => n.nodeValue), expected);
  }
});

test('localizes macOS send shortcut without changing key names', () => {
  const original = 'Press Cmd+Enter to send, Enter for a new line.';
  const translated = '按 Cmd+Enter 发送，按 Enter 键换行。';
  assert.equal(translate(original), translated);
  assert.equal(translate(translated), translated);
  assert.equal(translate('Press Ctrl+Enter to send, Enter for a new line.'), '按 Ctrl+Enter 发送，按 Enter 键换行。');
});

test('split quota percentages keep their suffix on live updates and language toggles (#47)', () => {
  function quotaRow(value, suffix) {
    const element = { nodeType: 1, closest() { return null; }, getAttribute() { return null; } };
    const num = { nodeType: 3, nodeValue: value, parentElement: element };
    const tail = { nodeType: 3, nodeValue: suffix, parentElement: element, previousSibling: num };
    num.nextSibling = tail;
    element.childNodes = [num, tail];
    return { element, num, tail };
  }
  const fresh = quotaRow('100', '% left');
  // 旧版已清空后缀，且 React 已更新数字；热更新必须保留新的额度。
  const refreshed = quotaRow('75', '');
  // 旧版改写后尚未刷新，热更新时还原原始数字。
  const legacy = quotaRow('剩余 100%', '');
  const unrelated = quotaRow('Other', '% left');
  const rows = [fresh, refreshed, legacy, unrelated];
  const nodes = rows.flatMap(({ element, num, tail }) => [element, num, tail]);
  const document = {
    nodeType: 9, readyState: 'loading', documentElement: { lang: 'en' }, body: {},
    querySelectorAll() { return []; },
    createTreeWalker(root) {
      const children = root === this ? nodes : root.childNodes ?? [];
      let i = 0;
      return { nextNode: () => children[i++] ?? null };
    },
  };
  const window = {
    addEventListener() {}, removeEventListener() {}, location: { pathname: '/', href: 'http://127.0.0.1/' },
    __antigravityZhPatchInstalled: true, __observedDocument: document, __antigravityZhPatchFingerprint: 'old',
    __antigravityZhOriginals: { texts: new WeakMap(), attrs: new WeakMap() },
  };
  const originals = window.__antigravityZhOriginals.texts;
  for (const row of [refreshed, legacy]) {
    originals.set(row.num, { orig: '100', zh: '剩余 100%' });
    originals.set(row.tail, { orig: '% left', zh: '' });
  }
  let mutate;
  class FakeMutationObserver {
    constructor(callback) { mutate = callback; }
    observe() {}
    disconnect() {}
  }
  const pending = [];
  const ctx = {
    window, document, MutationObserver: FakeMutationObserver,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 }, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    setTimeout(fn) { pending.push(fn); return pending.length; }, clearTimeout() {},
  };
  vm.createContext(ctx);
  vm.runInContext(source.replace('  function run() {', '  globalThis.runForTest = run;\n  function run() {').replace('    mountToggleUI();', ''), ctx);
  ctx.runForTest();
  const flush = () => { for (const fn of pending.splice(0)) fn(); };
  const verify = (row, value, suffix = '% 可用') => {
    assert.equal(row.num.nodeValue, value);
    assert.equal(row.tail.nodeValue, suffix);
    assert.equal(originals.has(row.num), false, '数字由应用更新，不应被汉化脚本记录或改写');
  };
  verify(fresh, '100');
  verify(refreshed, '75');
  verify(legacy, '100');
  assert.equal(unrelated.tail.nodeValue, '% left');
  for (const value of ['75', '69', '0', '98.5', '100']) {
    fresh.num.nodeValue = value;
    // 模拟真实 React 行为：刷新时仅数字节点产生 characterData 事件。
    mutate([{ type: 'characterData', target: fresh.num }]);
    flush();
    verify(fresh, value);
    mutate([{ type: 'characterData', target: fresh.tail }]);
    flush();
    verify(fresh, value);
  }
  fresh.tail.nodeValue = '% left';
  mutate([{ type: 'characterData', target: fresh.tail }]);
  flush();
  verify(fresh, '100');
  window.__antigravityZhSetLang('en');
  verify(fresh, '100', '% left');
  verify(refreshed, '75', '% left');
  verify(legacy, '100', '% left');
  fresh.num.nodeValue = '69';
  window.__antigravityZhSetLang('zh');
  verify(fresh, '69');
  verify(refreshed, '75');
  verify(legacy, '100');
});

test('quota credits and model-group hints keep their variables intact', () => {
  assert.equal(translate('Available AI credits: 0'), '可用 AI 点数：0');
  assert.equal(translate('Available AI credits: 1,250'), '可用 AI 点数：1,250');
  const group = 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Orchestrator (Neon), Gemini 3.8 Flash';
  const translated = '本组包含的模型：Gemini 4 Neon、Gemini 4 Carbon、Orchestrator (Neon)、Gemini 3.8 Flash';
  assert.equal(translate(group), translated);
  assert.equal(translate(translated), translated, '二次翻译必须幂等');
});

test('2.36.0 floating composer statuses and prepaid wallet notice are localized', () => {
  for (const [input, expected] of [
    ['Conversation input', '对话输入'],
    ['Unread message', '未读消息'],
    ['Canceling', '正在取消'],
    ['Question waiting', '有问题待回复'],
    ['Subagent needs approval', '子智能体需要批准'],
    ['Action required', '需要操作'],
    ['1 task running', '1 个任务正在运行'],
    ['3 tasks running', '3 个任务正在运行'],
    ['Organization prepaid wallet is empty', '组织预付余额已耗尽'],
    ['Your organization has run out of Antigravity funds. Prompt generation is paused until your administrator adds funds.',
      '你的组织已用完 Antigravity 资金。在管理员充值前，将暂停生成回复。'],
  ]) {
    assert.equal(translate(input), expected);
    assert.equal(translate(expected), expected);
  }
});

test('2.36.0 floating composer translates its placeholder without translating drafts', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };
  const triggerSelector = '[data-testid="aux-pane-floating-composer-trigger"] > span.';
  function preview(text, isDraft) {
    const node = { nodeType: 3, nodeValue: text };
    const span = {
      nodeType: 1,
      childNodes: [node],
      isDraft,
      matches(selector) { return selector === triggerSelector + (this.isDraft ? 'opacity-90' : 'opacity-60'); },
      closest(selector) { return this.matches(selector) ? this : null; },
      getAttribute() { return null; },
    };
    node.parentElement = span;
    return { span, node };
  }

  const { node, span } = preview('Ask anything', false);
  context.translateNodeForTest(node);
  assert.equal(node.nodeValue, '想问什么都可以');
  node.__zh_patched = false;
  context.translateNodeForTest(node);
  assert.equal(node.nodeValue, '想问什么都可以');

  // React 可复用同一节点：草稿恰好等于英文占位时，也必须还原原文。
  span.isDraft = true;
  context.translateElementForTest(span);
  context.translateNodeForTest(node);
  assert.equal(node.nodeValue, 'Ask anything');

  span.isDraft = false;
  context.translateNodeForTest(node);
  assert.equal(node.nodeValue, '想问什么都可以');
  span.isDraft = true;
  node.nodeValue = '3 tasks running';
  context.translateElementForTest(span);
  context.translateNodeForTest(node);
  assert.equal(node.nodeValue, '3 tasks running');

  for (const draft of ['Ask anything', 'Canceling', '3 tasks running', 'New Conversation', '想问什么都可以', 'C:\\Users\\10 files']) {
    const { node: draftNode, span: draftSpan } = preview(draft, true);
    context.translateElementForTest(draftSpan);
    context.translateNodeForTest(draftNode);
    assert.equal(draftNode.nodeValue, draft);
  }
  assert.equal(translate('Ask anything'), 'Ask anything', 'only the floating placeholder receives this translation');
});

test('2.36.0 floating composer badges preserve counts and its status buttons have localized accessible labels', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 };
  for (const [testId, number, suffix, expected] of [
    ['aux-pane-floating-composer-comment-badge', '1', ' Comment', ' 条评论'],
    ['aux-pane-floating-composer-comment-badge', '5', ' Comments', ' 条评论'],
    ['aux-pane-floating-composer-attachment-badge', '3', ' Attached', ' 个附件'],
  ]) {
    const parent = {
      nodeType: 1,
      closest(selector) { return selector === `[data-testid="${testId}"]` ? this : null; },
      getAttribute() { return null; },
    };
    const nodes = [number, suffix].map(nodeValue => ({ nodeType: 3, nodeValue, parentElement: parent }));
    for (const node of nodes) context.translateNodeForTest(node);
    assert.deepEqual(nodes.map(node => node.nodeValue), [number, expected]);
    for (const node of nodes) {
      node.__zh_patched = false;
      context.translateNodeForTest(node);
    }
    assert.deepEqual(nodes.map(node => node.nodeValue), [number, expected]);
  }

  for (const [status, expected] of [
    ['Unread message', '未读消息'],
    ['Canceling', '正在取消'],
    ['3 tasks running', '3 个任务正在运行'],
    ['Working', '正在工作'],
    ['mcp_tool.example', 'mcp_tool.example'],
  ]) {
    const attrs = new Map([['aria-label', `${status} — restore split view`], ['title', status]]);
    const button = {
      nodeType: 1,
      childNodes: [],
      closest() { return null; },
      getAttribute(name) { return attrs.get(name) ?? null; },
      setAttribute(name, value) { attrs.set(name, value); },
    };
    context.translateElementForTest(button);
    assert.equal(attrs.get('aria-label'), `恢复分屏视图：${expected}`);
    assert.equal(attrs.get('title'), expected);
    context.translateElementForTest(button);
    assert.equal(attrs.get('aria-label'), `恢复分屏视图：${expected}`);
    assert.equal(attrs.get('title'), expected);
  }
});

test('rendered replies, thinking and document previews preserve content through updates and language toggles', () => {
  // 构造对话、思考、侧边提问和文件预览中的 Markdown 渲染结构。
  const doc = { nodeType: 9, readyState: 'loading', documentElement: { lang: 'en' }, childNodes: [] };
  function element(parent, selectors = [], attrs = {}, tagName = 'DIV') {
    const node = {
      nodeType: 1, tagName, childNodes: [], parentElement: parent.nodeType === 1 ? parent : null,
      selectors: new Set(selectors), attrs: new Map(Object.entries(attrs)),
      matches(selector) {
        if (selector === '[data-print-root] [data-markdown-root]') {
          return this.attrs.has('data-markdown-root') && !!this.parentElement?.closest('[data-print-root]');
        }
        if (selector === '[data-print-root]') return this.attrs.has('data-print-root');
        return this.selectors.has(selector);
      },
      closest(selector) {
        const alternatives = selector.split(',').map(s => s.trim());
        for (let current = this; current; current = current.parentElement) {
          if (alternatives.some(s => current.matches(s))) return current;
        }
        return null;
      },
      getAttribute(name) { return this.attrs.get(name) ?? null; },
      setAttribute(name, value) { this.attrs.set(name, value); },
    };
    parent.childNodes.push(node);
    return node;
  }
  function text(parentElement, nodeValue) {
    const node = { nodeType: 3, nodeValue, parentElement };
    parentElement.childNodes.push(node);
    return node;
  }
  doc.querySelectorAll = () => [];
  doc.createTreeWalker = root => {
    const descendants = [];
    function visit(node) {
      for (const child of node.childNodes ?? []) { descendants.push(child); visit(child); }
    }
    visit(root);
    let index = 0;
    return { nextNode: () => descendants[index++] ?? null };
  };
  const response = element(doc);
  const markdown = element(response, ['[data-testid="agent-response"] [data-markdown-root]']);
  const heading = text(element(markdown, [], {}, 'H2'), '智能体');
  const paragraph = text(element(markdown, [], {}, 'P'), 'Configure AI models and view your quota.');
  const changedByApp = text(element(markdown, [], {}, 'P'), 'New Conversation');
  const link = element(markdown, ['[role="button"]'], { title: '设置', href: 'https://example.test/Settings' }, 'A');
  const linkText = text(link, 'Open File');
  const tableControl = element(markdown, ['[data-testid="markdown-table-menu"]'], { 'aria-label': 'Table options' }, 'BUTTON');
  const codeControl = element(markdown, ['[data-testid="code-block-preview-toggle"]']);
  const codePreview = text(element(codeControl), 'Preview');
  const thinking = element(response, ['[data-testid="agent-response"] .cursor-edit.group.relative.text-secondary-foreground.pl-2']);
  const thought = text(element(thinking), 'I should inspect the menu. Configure AI models and view your quota.');
  const thoughtHeader = text(element(response), 'Thought for 21s');
  const copyButton = text(element(response), 'Copy');
  const taskStatus = text(element(response), '3 tasks running');
  const remoteReply = text(element(doc, ['[data-bubble-side="agent"] [data-markdown-root]']), 'Agent');
  const sideReply = text(element(doc, ['[data-testid="side-question-answer"] [data-markdown-root]']), 'New Conversation');
  const sideUser = text(element(doc, ['[data-testid="side-question-followup-user"]']), 'Settings');
  const ordinaryUI = text(element(doc), 'Agent');
  const lateMarkdown = element(response);
  const lateText = text(lateMarkdown, 'New Conversation');
  const preview = element(doc, [], { 'data-print-root': 'file:///workspace/docs/review.md' });
  const previewBody = element(preview, [], { 'data-markdown-root': '' });
  const fileHeading = text(element(previewBody, [], {}, 'H1'), '使用');
  const fileCell = text(element(previewBody, [], {}, 'TD'), 'Read');
  const fileLink = element(previewBody, [], { title: '读取', href: '#user-content-read' }, 'A');
  const fileLinkText = text(fileLink, 'Settings');
  const fileImage = element(previewBody, [], { alt: 'Open File' }, 'IMG');
  const fileToolbar = text(element(preview, [], {}, 'BUTTON'), 'Copy');
  const fileTableControl = element(previewBody, ['[data-testid="markdown-table-menu"]'], { 'aria-label': 'Table options' }, 'BUTTON');
  const latePreview = element(doc);
  const lateFileBody = element(latePreview, [], { 'data-markdown-root': '' });
  const lateFileText = text(element(lateFileBody), 'Read');
  const notification = element(doc, ['[data-testid="toast-notification"]']);
  const notificationText = text(element(notification, [], { 'data-markdown-root': '' }), 'Settings');

  const window = {
    addEventListener() {}, removeEventListener() {}, location: { pathname: '/', href: 'http://127.0.0.1/' },
    __antigravityZhPatchInstalled: true, __observedDocument: doc, __antigravityZhPatchFingerprint: 'old',
    __antigravityZhOriginals: { texts: new WeakMap(), attrs: new WeakMap() },
  };
  const originals = window.__antigravityZhOriginals;
  originals.texts.set(heading, { orig: 'Agent', zh: '智能体' });
  originals.texts.set(changedByApp, { orig: 'Settings', zh: '设置' });
  originals.attrs.set(link, new Map([['title', { orig: 'Settings', zh: '设置' }]]));
  originals.texts.set(fileHeading, { orig: 'Use', zh: '使用' });
  originals.attrs.set(fileLink, new Map([['title', { orig: 'Read', zh: '读取' }]]));
  let observe, trigger;
  class FakeMutationObserver {
    constructor(callback) { trigger = callback; }
    observe(_target, options) { observe = options; }
    disconnect() {}
  }
  const queue = [];
  const ctx = {
    window, document: doc, MutationObserver: FakeMutationObserver,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 }, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    setTimeout(fn) { queue.push(fn); return queue.length; }, clearTimeout() {},
  };
  vm.createContext(ctx);
  const instrumented = source.replace('  function run() {', '  globalThis.runForTest = run;\n  function run() {').replace('    mountToggleUI();', '');
  vm.runInContext(instrumented, ctx);
  ctx.runForTest();
  const flush = () => { for (const fn of queue.splice(0)) fn(); };
  function assertContent() {
    assert.equal(heading.nodeValue, 'Agent');
    assert.equal(paragraph.nodeValue, 'Configure AI models and view your quota.');
    assert.equal(changedByApp.nodeValue, 'New Conversation', 'keep application updates');
    assert.equal(link.getAttribute('title'), 'Settings');
    assert.equal(link.getAttribute('href'), 'https://example.test/Settings');
    assert.equal(linkText.nodeValue, 'Open File');
    assert.equal(thought.nodeValue, 'I should inspect the menu. Configure AI models and view your quota.');
    assert.equal(remoteReply.nodeValue, 'Agent');
    assert.equal(sideReply.nodeValue, 'New Conversation');
    assert.equal(sideUser.nodeValue, 'Settings');
    assert.equal(fileHeading.nodeValue, 'Use');
    assert.equal(fileCell.nodeValue, 'Read');
    assert.equal(fileLink.getAttribute('title'), 'Read');
    assert.equal(fileLink.getAttribute('href'), '#user-content-read');
    assert.equal(fileLinkText.nodeValue, 'Settings');
    assert.equal(fileImage.getAttribute('alt'), 'Open File');
  }
  function assertLocalizedControls() {
    assert.equal(thoughtHeader.nodeValue, '已思考 21 秒');
    assert.equal(copyButton.nodeValue, '复制');
    assert.equal(taskStatus.nodeValue, '3 个任务正在运行');
    assert.equal(ordinaryUI.nodeValue, '智能体');
    assert.equal(tableControl.getAttribute('aria-label'), '表格选项');
    assert.equal(codePreview.nodeValue, '预览');
    assert.equal(fileToolbar.nodeValue, '复制');
    assert.equal(fileTableControl.getAttribute('aria-label'), '表格选项');
    assert.equal(notificationText.nodeValue, '设置');
  }
  assertContent();
  assertLocalizedControls();
  // 容器身份延迟到达时，已改写的正文也应恢复。
  assert.equal(lateText.nodeValue, '新建对话');
  assert.ok(observe.attributeFilter.includes('data-markdown-root'));
  assert.ok(observe.attributeFilter.includes('data-bubble-side'));
  lateMarkdown.selectors.add('[data-testid="agent-response"] [data-markdown-root]');
  trigger([{ type: 'attributes', target: lateMarkdown, attributeName: 'data-markdown-root' }]);
  flush();
  assert.equal(lateText.nodeValue, 'New Conversation');
  assert.equal(lateFileText.nodeValue, '读取');
  assert.ok(observe.attributeFilter.includes('data-print-root'));
  latePreview.setAttribute('data-print-root', 'file:///workspace/docs/readme.md');
  trigger([{ type: 'attributes', target: latePreview, attributeName: 'data-print-root' }]);
  flush();
  assert.equal(lateFileText.nodeValue, 'Read');

  window.__antigravityZhSetLang('en');
  assertContent();
  assert.equal(tableControl.getAttribute('aria-label'), 'Table options');
  assert.equal(thoughtHeader.nodeValue, 'Thought for 21s');
  assert.equal(fileTableControl.getAttribute('aria-label'), 'Table options');
  window.__antigravityZhSetLang('zh');
  assertContent();
  assertLocalizedControls();

  const streamed = text(markdown, 'Agent');
  trigger([{ type: 'childList', target: markdown, addedNodes: [streamed] }]);
  flush();
  assert.equal(streamed.nodeValue, 'Agent');
  streamed.nodeValue = 'Choose which key sends a message in the chat composer.';
  trigger([{ type: 'characterData', target: streamed }]);
  flush();
  assert.equal(streamed.nodeValue, 'Choose which key sends a message in the chat composer.');
  assert.equal(originals.texts.has(streamed), false);
  fileCell.nodeValue = 'New Conversation';
  trigger([{ type: 'characterData', target: fileCell }]);
  flush();
  assert.equal(fileCell.nodeValue, 'New Conversation');
  assert.equal(originals.texts.has(fileCell), false);
  assertLocalizedControls();

  // 2.42.0 实机的模型公告由运行时插入，说明用普通 Markdown 渲染，与对话正文分开处理。
  const title = 'Introducing Gemini Helium';
  const description = 'The next evolution of Gemini models for efficient, fast tasks.';
  const notice = element(doc, ['[role="status"]'], { role: 'status' });
  const headline = text(element(notice), title);
  const body = element(notice, [], { 'data-markdown-root': '' });
  const detail = text(element(body, [], {}, 'P'), description);
  const dismiss = text(element(notice, [], {}, 'BUTTON'), 'Dismiss');
  const quoted = text(element(markdown, [], {}, 'P'), description);
  trigger([
    { type: 'childList', target: doc, addedNodes: [notice] },
    { type: 'childList', target: markdown, addedNodes: [quoted.parentElement] },
  ]);
  flush();
  assert.equal(headline.nodeValue, '全新推出 Gemini Helium');
  assert.equal(detail.nodeValue, '新一代 Gemini 模型，助您快速、高效地完成任务。');
  assert.equal(dismiss.nodeValue, '忽略');
  assert.equal(quoted.nodeValue, description);
  window.__antigravityZhSetLang('en');
  assert.equal(headline.nodeValue, title);
  assert.equal(detail.nodeValue, description);
  assert.equal(dismiss.nodeValue, 'Dismiss');
  window.__antigravityZhSetLang('zh');
  assert.equal(headline.nodeValue, '全新推出 Gemini Helium');
  assert.equal(detail.nodeValue, '新一代 Gemini 模型，助您快速、高效地完成任务。');
  assert.equal(quoted.nodeValue, description);
});


test('dual entry switches between floating and titlebar, recovers from host DOM changes, and persists explicit preference', async () => {
  const store = new Map([
    ['antigravityHansLang', 'en'],
    ['antigravityHansEnglishLabels', '1'],
    ['antigravityHansTogglePos', JSON.stringify({ left: 120, top: 200 })],
  ]);

  let observerCallback;
  let observedAttributes;
  let entrySync;
  let geometryChecks = 0;
  let geometryValid = true;
  const mutations = [];
  function recordMutation(target, type, details) {
    if (observerCallback && target.isConnected &&
        (type !== 'attributes' || observedAttributes.includes(details.attributeName))) {
      mutations.push({ target, type, ...details });
    }
  }

  function makeEl(tag = 'div', rect = { left: 0, top: 0, width: 100, height: 28, right: 100, bottom: 28 }) {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      className: '',
      style: {
        setProperty(k, v) { this[k] = v; },
      },
      children: [],
      childNodes: [],
      parentElement: null,
      isConnected: false,
      _rect: rect,
      _text: '',
      get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); },
      set textContent(v) {
        this._text = String(v);
        recordMutation(this, 'childList', { addedNodes: [{ nodeType: 3 }], removedNodes: [] });
      },
      get firstElementChild() { return this.children[0] ?? null; },
      get lastElementChild() { return this.children[this.children.length - 1] ?? null; },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        recordMutation(this, 'attributes', { attributeName: k });
      },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) {
        attrs.delete(k);
        recordMutation(this, 'attributes', { attributeName: k });
      },
      append(...items) {
        const setConn = (n, v) => { n.isConnected = v; for (const c of n.children || []) setConn(c, v); };
        for (const item of items) {
          if (typeof item === 'string') continue;
          item.parentElement = this;
          setConn(item, this.isConnected);
          this.children.push(item);
          this.childNodes.push(item);
          recordMutation(this, 'childList', { addedNodes: [item], removedNodes: [] });
        }
      },
      appendChild(item) { this.append(item); return item; },
      insertBefore(item, ref) {
        if (ref && ref.parentElement !== this) throw new Error('NotFoundError');
        const setConn = (n, v) => { n.isConnected = v; for (const c of n.children || []) setConn(c, v); };
        item.parentElement = this;
        setConn(item, this.isConnected);
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, item);
        else this.children.push(item);
        recordMutation(this, 'childList', { addedNodes: [item], removedNodes: [] });
        return item;
      },
      remove() {
        if (this.parentElement) {
          recordMutation(this.parentElement, 'childList', { addedNodes: [], removedNodes: [this] });
          this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
          this.parentElement = null;
        }
        const disconnect = (node) => {
          node.isConnected = false;
          for (const child of node.children) disconnect(child);
        };
        disconnect(this);
      },
      contains(target) {
        if (target === this) return true;
        return this.children.some((c) => c.contains?.(target));
      },
      closest(sel) {
        const attrName = sel.startsWith('[') && sel.endsWith(']') ? sel.slice(1, -1) : null;
        if (attrName && attrs.has(attrName)) return this;
        if (sel.includes('[data-agy-hans-ui]') && attrs.has('data-agy-hans-ui')) return this;
        return this.parentElement?.closest?.(sel) ?? null;
      },
      querySelector(sel) {
        for (const c of this.children) {
          if (sel.includes('justify-end') && c.className.includes('justify-end')) return c;
          const classes = c.className.split(' ');
          if (sel === '.flex.items-center' && classes.includes('flex') && classes.includes('items-center')) return c;
          const found = c.querySelector?.(sel);
          if (found) return found;
        }
        return null;
      },
      querySelectorAll(sel) {
        const res = [];
        if (sel.includes('titlebar') && this.className.includes('titlebar')) res.push(this);
        for (const c of this.children) res.push(...(c.querySelectorAll?.(sel) ?? []));
        return res;
      },
      getBoundingClientRect() {
        if (this.tagName === 'BUTTON' && this.hasAttribute('data-hans-titlebar')) {
          geometryChecks++;
          if (geometryValid) return { left: 911, top: 6, width: 28, height: 28, right: 939, bottom: 34 };
          return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
        }
        return typeof this._rect === 'function' ? this._rect() : this._rect;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = listeners.get(type);
        if (arr) listeners.set(type, arr.filter((f) => f !== fn));
      },
      dispatch(type, event = {}) {
        event.target ??= this;
        event.preventDefault ??= () => {};
        event.stopPropagation ??= () => {};
        for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
      },
      focus() { doc.activeElement = this; },
    };
    return el;
  }

  let viewportWidth = 1067;
  let titlebarVisible = true;
  let hostActionsVisible = true;
  const body = makeEl('body', { left: 0, top: 0, width: 1080, height: 760, right: 1080, bottom: 760 });
  body.isConnected = true;
  const titlebar = makeEl('div', () => (titlebarVisible ? { left: 250, top: 0, width: viewportWidth - 250, height: 40, right: viewportWidth, bottom: 40 } : { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }));
  titlebar.className = 'flex w-full min-w-0 select-none items-center justify-between overflow-hidden @container/titlebar';
  const leftGroup = makeEl('div', { left: 257, top: 20, width: 8, height: 0, right: 265, bottom: 20 });
  const middle = makeEl('div', { left: 265, top: 18, width: 610, height: 4, right: 875, bottom: 22 });
  const rightGroup = makeEl('div', () => {
    if (hostActionsVisible || actionGroup.children.length) {
      return { left: viewportWidth - 192, top: 6, width: 192, height: 28, right: viewportWidth, bottom: 34 };
    }
    return { left: viewportWidth - 8, top: 20, width: 8, height: 0, right: viewportWidth, bottom: 20 };
  });
  rightGroup.className = 'flex items-center justify-end shrink-0';
  const actionGroup = makeEl('div', () => ({ left: viewportWidth - 192, top: 6, width: 184, height: 28, right: viewportWidth - 8, bottom: 34 }));
  actionGroup.className = 'flex items-center gap-1';
  rightGroup.appendChild(actionGroup);
  titlebar.append(leftGroup, middle, rightGroup);

  const docListeners = new Map();
  const doc = {
    nodeType: 9,
    readyState: 'complete',
    body,
    activeElement: null,
    documentElement: { lang: 'en' },
    createElement: (tag) => makeEl(tag),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    createTreeWalker: () => ({ nextNode: () => null }),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = docListeners.get(type);
      if (arr) docListeners.set(type, arr.filter((f) => f !== fn));
    },
    dispatch(type, event = {}) {
      event.preventDefault ??= () => {};
      event.stopPropagation ??= () => {};
      for (const fn of [...(docListeners.get(type) ?? [])]) fn(event);
    },
  };

  const winListeners = new Map();
  const bridgeCalls = [];
  const win = {
    get innerWidth() { return viewportWidth; },
    innerHeight: 760,
    location: { pathname: '/', href: 'https://127.0.0.1:58321/' },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
    getComputedStyle: () => ({ display: 'flex', visibility: 'visible', opacity: '1' }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = winListeners.get(type);
      if (arr) winListeners.set(type, arr.filter((f) => f !== fn));
    },
    dispatch(type, event = {}) {
      for (const fn of [...(winListeners.get(type) ?? [])]) fn(event);
    },
  };
  win.top = win;

  class MockMutationObserver {
    constructor(callback) { this.callback = callback; }
    observe(_document, options) {
      observerCallback = this.callback;
      observedAttributes = options.attributeFilter;
    }
    disconnect() { observerCallback = null; }
  }

  function dispatchDomChanges() {
    for (let cycles = 0; mutations.length || entrySync; cycles++) {
      assert.ok(cycles < 8, 'own DOM writes must not keep the mutation queue alive');
      if (mutations.length) observerCallback(mutations.splice(0));
      else {
        const sync = entrySync;
        entrySync = null;
        sync();
      }
    }
  }

  const ctx = {
    window: win,
    document: doc,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 },
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    MutationObserver: MockMutationObserver,
    CustomEvent: class { constructor(type) { this.type = type; } },
    setTimeout(fn, ms) {
      if (ms !== 50) return setTimeout(fn, ms);
      assert.ok(!entrySync, 'host mutations should queue at most one entry sync');
      entrySync = fn;
      return fn;
    },
    clearTimeout(timer) {
      if (timer === entrySync) entrySync = undefined;
      else clearTimeout(timer);
    },
    setInterval: () => 1,
    clearInterval: () => {},
  };
  vm.createContext(ctx);
  const instrumentedSource = source.replace(
    '  function run() {',
    '  globalThis.testHooks = { setEntryPos, getEntryState: () => ({ entryPos, activeEntryMode, fallbackActive, lang, englishLabels, toggleButton, titlebarButton }), openOptionsMenu, exitAndRestore };\n  function run() {',
  );
  vm.runInContext(instrumentedSource, ctx);

  // The first screen can precede the title bar. Overlay changes must settle by themselves.
  dispatchDomChanges();
  let state = ctx.testHooks.getEntryState();
  assert.equal(state.activeEntryMode, 'floating');
  assert.equal(state.fallbackActive, true);
  assert.equal(store.has('antigravityHansEntryPos'), false);

  // A host insertion can expose an anchor before its layout admits the button.
  geometryValid = false;
  body.appendChild(titlebar);
  dispatchDomChanges();
  assert.equal(geometryChecks, 1, 'a failed mount must not retry from its own insertion or removal');
  assert.equal(ctx.testHooks.getEntryState().activeEntryMode, 'floating');

  geometryValid = true;
  rightGroup.setAttribute('class', 'ready');
  dispatchDomChanges();
  state = ctx.testHooks.getEntryState();
  assert.equal(state.entryPos, 'titlebar');
  assert.equal(state.activeEntryMode, 'titlebar');
  assert.ok(state.titlebarButton && !state.toggleButton, '默认仅显示标题栏入口');
  assert.equal(state.titlebarButton.textContent, '');
  assert.equal(state.titlebarButton.firstElementChild?.tagName, 'SVG');
  assert.equal(state.titlebarButton.firstElementChild?.getAttribute('viewBox'), '0 -960 960 960');
  assert.equal(state.titlebarButton.style.width, '28px');
  assert.equal(state.titlebarButton.style.height, '28px');
  assert.equal(state.titlebarButton.style.border, 'none');
  assert.equal(state.titlebarButton.style.borderRadius, '8px');
  assert.equal(store.has('antigravityHansEntryPos'), false, '默认入口不写入用户偏好');
  assert.equal(state.lang, 'en');
  assert.equal(state.englishLabels, true);
  assert.equal(bridgeCalls.length, 0, '启动时不得自动查询更新');
  const firstTitlebarButton = state.titlebarButton;
  firstTitlebarButton.remove();
  dispatchDomChanges();
  assert.ok(ctx.testHooks.getEntryState().titlebarButton.isConnected);
  assert.notEqual(ctx.testHooks.getEntryState().titlebarButton, firstTitlebarButton);

  titlebar.remove();
  dispatchDomChanges();
  assert.equal(ctx.testHooks.getEntryState().activeEntryMode, 'floating');
  body.appendChild(titlebar);
  dispatchDomChanges();
  assert.equal(ctx.testHooks.getEntryState().activeEntryMode, 'titlebar');

  // 2. 主动切换圆钮后保留拖动位置，切回标题栏后只显示一个入口
  ctx.testHooks.setEntryPos('floating');
  state = ctx.testHooks.getEntryState();
  assert.equal(store.get('antigravityHansEntryPos'), 'floating');
  assert.equal(state.activeEntryMode, 'floating');
  assert.ok(state.toggleButton && !state.titlebarButton);
  assert.equal(state.toggleButton.textContent, 'EN', 'floating badge identifies the active language');
  assert.equal(state.toggleButton.style.left, '120px');
  assert.equal(state.toggleButton.style.top, '200px');

  // Plugin details can have an empty host action group until Hans adds its button.
  hostActionsVisible = false;
  ctx.testHooks.setEntryPos('titlebar');
  state = ctx.testHooks.getEntryState();
  assert.equal(state.activeEntryMode, 'titlebar', 'the empty desktop action group should accept the titlebar button');
  assert.equal(state.fallbackActive, false);
  assert.equal(state.titlebarButton.parentElement, actionGroup);
  assert.equal(state.toggleButton, null);

  ctx.testHooks.setEntryPos('floating');
  store.delete('antigravityHansEntryPos');
  win.dispatch('storage', { key: 'antigravityHansEntryPos', newValue: null });
  assert.equal(ctx.testHooks.getEntryState().activeEntryMode, 'titlebar', '清除偏好后恢复默认入口');

  ctx.testHooks.setEntryPos('titlebar');
  state = ctx.testHooks.getEntryState();
  assert.equal(store.get('antigravityHansEntryPos'), 'titlebar');
  assert.equal(state.activeEntryMode, 'titlebar');
  assert.ok(state.titlebarButton && !state.toggleButton, '任一时刻仅显示一个入口');
  assert.equal(state.titlebarButton.textContent, '');
  assert.equal(state.titlebarButton.firstElementChild?.tagName, 'SVG');
  assert.equal(store.get('antigravityHansTogglePos'), JSON.stringify({ left: 120, top: 200 }));

  // 3. 键盘激活标题栏菜单，Escape 关闭并焦点回归
  state.titlebarButton.dispatch('keydown', { key: 'Enter' });
  assert.equal(state.titlebarButton.getAttribute('aria-expanded'), 'true');
  const keyboardMenu = body.children.find((el) => el.getAttribute('role') === 'menu');
  const languageGroup = keyboardMenu.children.find((el) => el.getAttribute('aria-label') === '界面语言');
  const [chinese, english] = languageGroup.children.filter((el) => el.getAttribute('role') === 'menuitemradio');
  assert.equal(chinese.getAttribute('aria-checked'), 'false');
  assert.equal(chinese.lastElementChild.getAttribute('data-checked'), 'false');
  assert.equal(chinese.lastElementChild.style.opacity, '0');
  assert.equal(english.getAttribute('aria-checked'), 'true');
  assert.equal(english.lastElementChild.getAttribute('data-checked'), 'true');
  assert.equal(english.lastElementChild.style.opacity, '1');
  assert.equal(english.lastElementChild.firstElementChild?.tagName, 'SVG');
  const englishLabelsRow = keyboardMenu.children.find((el) => el.getAttribute('role') === 'menuitemcheckbox');
  assert.equal(englishLabelsRow?.getAttribute('aria-checked'), 'true');
  assert.equal(englishLabelsRow?.lastElementChild?.getAttribute('data-checked'), 'true');
  assert.equal(doc.activeElement, english, 'opening by keyboard focuses the active language');
  doc.dispatch('keydown', { key: 'Escape' });
  assert.equal(state.titlebarButton.getAttribute('aria-expanded'), 'false');
  assert.equal(doc.activeElement, state.titlebarButton, 'Escape 关闭后焦点应回归标题栏按钮');

  // 4. 窄窗口回退到圆钮，不改写用户偏好；恢复宽度后自动回到标题栏
  viewportWidth = 520;
  win.dispatch('resize');
  state = ctx.testHooks.getEntryState();
  assert.equal(state.activeEntryMode, 'floating', '窄窗口应自动退回圆钮');
  assert.equal(state.fallbackActive, true);
  assert.equal(store.get('antigravityHansEntryPos'), 'titlebar', '回退不得覆盖用户偏好');
  assert.ok(state.toggleButton && !state.titlebarButton);

  viewportWidth = 1067;
  win.dispatch('resize');
  state = ctx.testHooks.getEntryState();
  assert.equal(state.activeEntryMode, 'titlebar', '窗口恢复宽度后应自动回到标题栏');
  assert.equal(state.fallbackActive, false);

  // 5. 标题栏工具栏消失时回退，切回悬浮圆钮可立即持久化
  titlebarVisible = false;
  titlebar.setAttribute('class', 'hidden');
  dispatchDomChanges();
  assert.equal(ctx.testHooks.getEntryState().activeEntryMode, 'floating');
  ctx.testHooks.setEntryPos('floating');
  assert.equal(store.get('antigravityHansEntryPos'), 'floating');
  titlebarVisible = true;
  win.dispatch('resize');
  assert.equal(ctx.testHooks.getEntryState().activeEntryMode, 'floating', '用户选中的圆钮优先于可用的标题栏');

  // 6. 静态模式（无桥接）下取消卸载与退出不产生副作用
  state = ctx.testHooks.getEntryState();
  ctx.testHooks.openOptionsMenu(state.toggleButton);
  const menu = body.children.find((c) => c.getAttribute?.('role') === 'menu');
  assert.ok(menu, '应打开共用菜单');
  const aboutItem = menu.children.find((c) => c.textContent === '关于 Antigravity-Hans');
  assert.ok(aboutItem);
  aboutItem.dispatch('click');
  const dialog = body.children.find((c) => c.children?.some((x) => x.getAttribute?.('role') === 'dialog'));
  assert.ok(dialog, '应打开关于对话框');

  // A late bridge must save an earlier click, and a later click must be written last.
  win.__antigravityHansEntryPos = 'titlebar';
  win.__antigravityHansBridgeAvailable = true;
  win.__antigravityHansBridge = (request) => bridgeCalls.push(JSON.parse(request));
  win.dispatch('antigravity-hans-bridge-ready');
  assert.equal(ctx.testHooks.getEntryState().entryPos, 'floating');
  assert.equal(bridgeCalls[0].action, 'setEntryFloating');
  ctx.testHooks.setEntryPos('titlebar');
  ctx.testHooks.setEntryPos('floating');
  ctx.testHooks.setEntryPos('titlebar');
  assert.equal(bridgeCalls.length, 1);
  win.__antigravityHansBridgeResolve(bridgeCalls[0].id, { ok: true });
  await new Promise(setImmediate);
  assert.deepEqual(bridgeCalls.map(({ action }) => action), ['setEntryFloating', 'setEntryTitlebar']);
  win.__antigravityHansBridgeResolve(bridgeCalls[1].id, { ok: true });
  await new Promise(setImmediate);
  assert.equal(win.__antigravityHansEntryPos, 'titlebar');

  // 7. 点击菜单空白或窗口失焦都会收起菜单，点击条目保持打开
  const menuCount = () => body.children.filter((c) => c.getAttribute?.('role') === 'menu').length;
  const trigger = ctx.testHooks.getEntryState().titlebarButton || ctx.testHooks.getEntryState().toggleButton;
  ctx.testHooks.openOptionsMenu(trigger);
  assert.equal(menuCount(), 1);
  const blankMenu = body.children.find((c) => c.getAttribute?.('role') === 'menu');
  blankMenu.dispatch('pointerdown', { target: blankMenu });
  assert.equal(menuCount(), 0, '点击菜单空白应关闭菜单');

  ctx.testHooks.openOptionsMenu(trigger);
  const rowMenu = body.children.find((c) => c.getAttribute?.('role') === 'menu');
  const menuLanguageGroup = rowMenu.children.find((c) => c.getAttribute?.('aria-label') === '界面语言');
  assert.ok(menuLanguageGroup, '菜单应按组划分');
  const rowEl = menuLanguageGroup.children.find((c) => c.getAttribute?.('role') === 'menuitemradio');
  rowMenu.dispatch('pointerdown', { target: rowEl });
  assert.equal(menuCount(), 1, '点击条目不应关闭菜单');
  win.dispatch('blur');
  assert.equal(menuCount(), 0, '窗口失焦应关闭菜单');

  // 7.1 分组语义与选中标记，关闭后不留残余
  ctx.testHooks.openOptionsMenu(trigger);
  const menuK = body.children.find((c) => c.getAttribute?.('role') === 'menu');
  const groupLabels = menuK.children.filter((c) => c.getAttribute?.('aria-label')).map((g) => g.getAttribute('aria-label'));
  assert.deepEqual(groupLabels, ['界面语言', '入口位置']);
  const checkedRows = menuK.children
    .flatMap((c) => c.children ?? [])
    .filter((c) => c.getAttribute?.('aria-checked') === 'true');
  assert.ok(checkedRows.length >= 1, '选中项应带 aria-checked');
  menuK.dispatch('pointerdown', { target: menuK });
  assert.equal(menuCount(), 0);

  // 8. exitAndRestore 清理界面但不改变用户语言偏好
  store.set('antigravityHansLang', 'zh');
  ctx.testHooks.exitAndRestore();
  assert.equal(store.get('antigravityHansLang'), 'zh', '退出注入不得改写语言偏好');
  assert.equal(ctx.testHooks.getEntryState().toggleButton, null);
  assert.equal(ctx.testHooks.getEntryState().titlebarButton, null);

  // On a fresh renderer, the launcher preference takes precedence over the origin-local value.
  store.set('antigravityHansLang', 'en');
  store.set('antigravityHansEntryPos', 'titlebar');
  win.__antigravityHansEntryPos = 'floating';
  vm.runInContext(instrumentedSource, ctx);
  assert.equal(ctx.testHooks.getEntryState().activeEntryMode, 'floating');
  assert.equal(bridgeCalls.length, 2, 'applying a persisted choice must not write it back');
  ctx.testHooks.exitAndRestore();
});

test('2.36.0 official marketplace and installed skill descriptions are localized', () => {
  const entries = JSON.parse(fs.readFileSync(new URL('../resources/src/dict/marketplace.json', import.meta.url), 'utf8'));
  for (const [name, lead, translation] of [
    ['gcalendar', 'Read, create, and manage Google Calendar events.', '读取、创建和管理 Google 日历活动。'],
    ['gdocs', 'Read, create, edit, and manage Google Docs.', '读取、创建、编辑和管理 Google 文档。'],
    ['gdrive', 'Browse, search, and manage Google Drive files and folders.', '浏览、搜索和管理 Google 云端硬盘中的文件和文件夹。'],
    ['gsheets', 'Read, write, format, and manage Google Sheets.', '读取、写入、格式化和管理 Google 表格。'],
    ['gslides', 'Read, create, and edit Google Slides presentations.', '读取、创建和编辑 Google 幻灯片。'],
    ['conversations', 'Manage local Antigravity conversations programmatically', '通过 HTTP+JSON 管理 Antigravity 的本地对话。'],
    ['mcp-app-development', 'Build, package, and debug MCP Apps for Antigravity', '为 Antigravity 构建、打包和调试 MCP 应用。'],
  ]) {
    const description = Object.keys(entries).find((text) => text.startsWith(lead));
    assert.ok(description, name);
    assert.ok(translate(description).startsWith(translation), name);
    const parent = {
      nodeType: 1,
      closest(selector) {
        return selector.includes('[data-testid="workspace-customizations-view"] .group') ? this : null;
      },
    };
    const idNode = { nodeType: 3, parentElement: parent, nodeValue: name };
    context.translateNodeForTest(idNode);
    assert.equal(idNode.nodeValue, name);
  }
  assert.equal(translate('Antigravity for science highlights, and an overview of the main science plugins.'), '介绍 Antigravity 的科研功能和主要科研插件。');
  assert.equal(translate('Connect Antigravity to your ClickUp workspace — manage tasks, track time, and collaborate with your team without switching context.'), '将 Antigravity 连接到你的 ClickUp 工作区，无需切换界面即可管理任务、记录工时并协作。');
});

// 浮层配色应跟随宿主主题，而不是被系统偏好带偏
function loadHansThemeApi() {
  const api = { window: { addEventListener() {}, removeEventListener() {}, location: { pathname: '/', href: 'http://127.0.0.1/' } }, document: { readyState: 'loading' } };
  vm.createContext(api);
  vm.runInContext(source.replace('  function run() {', '  globalThis.applyHansThemeTokensForTest = applyHansThemeTokens; globalThis.detectHansColorSchemeForTest = detectHansColorScheme;\n  function run() {'), api);
  return api;
}

function styleProbe() {
  const style = { recorded: {}, setProperty(name, value) { style.recorded[name] = value; } };
  return { style };
}

test('hans overlay colors follow the host theme instead of the system preference', () => {
  const desktop = loadHansThemeApi();
  desktop.document.documentElement = { dataset: { vscodeThemeKind: 'vscode-light' } };
  desktop.document.body = { classList: { contains: (name) => name === 'vscode-light' } };
  desktop.document.querySelector = () => null;
  desktop.window.matchMedia = () => ({ matches: true });
  const menu = styleProbe();
  desktop.applyHansThemeTokensForTest(menu);
  assert.equal(desktop.detectHansColorSchemeForTest(), 'light');
  assert.equal(menu.style.colorScheme, 'light', '系统深色偏好不应覆盖应用浅色主题');
  assert.equal(menu.style.recorded['--hans-surface'], '#ffffff');
  assert.equal(menu.style.recorded['--hans-text'], '#17171a');

  const ide = loadHansThemeApi();
  ide.document.documentElement = { dataset: { vscodeThemeKind: 'vscode-dark' } };
  ide.document.querySelector = (selector) => (selector === '.monaco-workbench' ? { kind: 'workbench' } : null);
  ide.getComputedStyle = () => ({ getPropertyValue: (name) => (name === '--vscode-menu-background' ? ' #1f1f1f ' : '') });
  const ideMenu = styleProbe();
  ide.applyHansThemeTokensForTest(ideMenu);
  assert.equal(ideMenu.style.colorScheme, 'dark');
  assert.equal(ideMenu.style.recorded['--vscode-menu-background'], '#1f1f1f');
  assert.equal(ideMenu.style.recorded['--hans-surface'], undefined, 'IDE 已提供主题变量时不应写入内置调色板');
});

test('2.36.0 customization breadcrumb, search-highlighted marketplace cards, and remaining marketplace plugins are localized', () => {
  const makeBreadcrumb = (text, attrs = {}) => {
    const el = {
      nodeType: 1,
      textContent: text,
      matches(selector) {
        return selector.includes('[data-testid="breadcrumb-segment"]');
      },
      closest(selector) {
        return selector.includes('[data-testid="breadcrumb-segment"]') ? this : null;
      },
      getAttribute(name) {
        return attrs[name] ?? null;
      },
    };
    return { el, textNode: { nodeType: 3, parentElement: el, nodeValue: text } };
  };

  const customizationsCrumb = makeBreadcrumb('Customizations');
  context.translateNodeForTest(customizationsCrumb.textNode);
  assert.equal(customizationsCrumb.textNode.nodeValue, '自定义项');

  const bundlesCrumb = makeBreadcrumb('Bundles');
  context.translateNodeForTest(bundlesCrumb.textNode);
  assert.equal(bundlesCrumb.textNode.nodeValue, '组合包');

  const pluginCrumb = makeBreadcrumb('github');
  context.translateNodeForTest(pluginCrumb.textNode);
  assert.equal(pluginCrumb.textNode.nodeValue, 'github');

  const userProjectNamedCustomizations = makeBreadcrumb('Customizations', { 'aria-label': 'Project' });
  context.translateNodeForTest(userProjectNamedCustomizations.textNode);
  assert.equal(userProjectNamedCustomizations.textNode.nodeValue, 'Customizations');

  const linkedProjectCrumb = makeBreadcrumb('Customizations', { href: '/projects/1' });
  context.translateNodeForTest(linkedProjectCrumb.textNode);
  assert.equal(linkedProjectCrumb.textNode.nodeValue, 'Customizations');

  // Search-highlighted marketplace card description splits text across <span> nodes.
  const descEl = {
    nodeType: 1,
    matches(selector) {
      return selector === '[data-testid="customization-card"] .text-sm.text-muted-foreground.truncate';
    },
    closest() {
      return null;
    },
    getAttribute() { return null; },
  };
  const highlightSpan = {
    nodeType: 1,
    parentElement: descEl,
    matches() { return false; },
    closest() { return null; },
    getAttribute() { return null; },
  };
  const t1 = { nodeType: 3, parentElement: descEl, nodeValue: 'Access and clone ' };
  const t2 = { nodeType: 3, parentElement: highlightSpan, nodeValue: 'Git' };
  const t3 = { nodeType: 3, parentElement: descEl, nodeValue: 'Hub repositories in remote projects' };
  const tree = [descEl, t1, highlightSpan, t2, t3];

  const origCreateTreeWalker = context.document.createTreeWalker;
  const origNodeFilter = context.NodeFilter;
  context.NodeFilter = { SHOW_TEXT: 4, SHOW_ELEMENT: 1 };
  context.document.createTreeWalker = (root) => {
    const list = root === descEl ? [t1, t2, t3] : tree;
    let i = 0;
    return { nextNode: () => list[i++] ?? null };
  };
  try {
    context.translateNodeForTest(descEl);
  } finally {
    context.document.createTreeWalker = origCreateTreeWalker;
    context.NodeFilter = origNodeFilter;
  }
  assert.equal([t1.nodeValue, t2.nodeValue, t3.nodeValue].join(''), '在远程项目中访问和克隆 GitHub 代码库');

  for (const [sourceText, expectedPrefix] of [
    ['Build and debug pipelines, manage deployments, investigate security findings, and operate Harness with connected tools and reusable workflow skills.', '通过已连接的工具和可复用工作流技能构建和调试流水线'],
    ['Respond to and investigate incidents, manage on-call schedules and escalations, and write runbooks and skills. Bundles the official incident.io MCP server.', '响应和排查事件'],
    ['Search the web and read any page as clean markdown with Keenable, a search engine built for AI agents. Keyless: no signup or API key needed.', '使用专为智能体打造的搜索引擎 Keenable'],
    ['Ask a question of the live web and get a table back. Keenable SELECT runs many searches, reads the pages and extracts the fields you need in one call. Sign in with a Keenable account.', '向实时网页提问并直接返回表格结果'],
    ['Create, run and debug Leapwork Play tests and runlists, build agents, and hand work to Play\'s AI workflows, right from Antigravity.', '直接在 Antigravity 中创建、运行和调试 Leapwork Play'],
    ['Official Antigravity plugin for MongoDB Atlas (hosted MCP Server + Skills). Connect to the MongoDB-hosted Atlas MCP server, explore data, manage collections, optimize queries, generate reliable code, implement best practices, develop advanc…', 'MongoDB Atlas 官方 Antigravity 插件'],
    ['Search the live web and fetch page content with Parallel\'s hosted MCP server. Free access with no Parallel account, API key, or Parallel CLI required.', '使用 Parallel 托管的 MCP 服务器搜索实时网页'],
    ['Agent plugin for PingOne multi-tenant. Includes skills and a remote MCP server that lets AI agents configure and monitor your PingOne environments.', '面向 PingOne 多租户的智能体插件'],
    ['Equip Antigravity with specialized Postman skills for the complete API lifecycle. Discover, design, test, document, mock, monitor, and improve APIs through agent-friendly, filesystem-first workflows.', '为 Antigravity 配备覆盖完整 API 生命周期的 Postman 专业技能'],
    ['Set up Qodo, explore code and repository history, review local changes, and resolve pull-request findings directly from Antigravity.', '直接在 Antigravity 中配置 Qodo'],
    ['Skills for integrating the Scandit Data Capture SDK: product selection, docs and implementation guides for barcode scanning, ID capture and smart label capture.', '用于集成 Scandit Data Capture SDK 的技能'],
    ['Query your SentinelOne Singularity Console from Antigravity through a self-hosted, read-only Purple AI MCP server. Requires an active console deployment, your console URL, and an API token.', '通过自托管的只读 Purple AI MCP 服务器从 Antigravity 查询 SentinelOne Singularity 控制台'],
    ['Set up Sentry monitoring, investigate production errors, and configure alerts and releases with expert skills and live context from your Sentry projects.', '借助专业技能和 Sentry 项目的实时上下文配置 Sentry 监控'],
    ['SonarQube is the AI code quality and security verification platform used by millions of developers to catch bugs, vulnerabilities, and leaked secrets. This plugin enforces those standards in the agent coding loop: 7,500+ distinct issue type…', 'SonarQube 是数百万开发者用于发现缺陷、漏洞和泄露密钥的 AI 代码质量与安全验证平台'],
    ['Official Supabase plugin for Antigravity with Supabase skills and MCP access for project management, database work, auth, storage, and Postgres best practices.', 'Supabase 官方 Antigravity 插件'],
    ['Search and retrieve official documentation across Google Cloud, Gemini, Android, Firebase, Flutter, and Web. Requires Google Cloud credentials (ADC) or an API key.', '搜索并获取 Google Cloud、Gemini、Android、Firebase、Flutter 和 Web 的官方文档'],
    ['Automate workflows across 10,000+ apps. Run one-off actions or build automations for YouTube, Instagram, Gmail, Facebook Pages, LinkedIn, Slack, Pinterest.', '在超过 10,000 款应用中实现工作流自动化'],
  ]) {
    const translated = translate(sourceText);
    assert.ok(translated.startsWith(expectedPrefix), `expected "${sourceText}" -> "${translated}" to start with "${expectedPrefix}"`);
    assert.equal(translate(translated), translated, `idempotent for "${sourceText}"`);
  }
});

test('2.36.0 marketplace full and truncated descriptions retain the available information', () => {
  const mongoPrefix = 'Official Antigravity plugin for MongoDB Atlas (hosted MCP Server + Skills). Connect to the MongoDB-hosted Atlas MCP server, explore data, manage collections, optimize queries, generate reliable code, implement best practices, develop advanc';
  const sonarPrefix = 'SonarQube is the AI code quality and security verification platform used by millions of developers to catch bugs, vulnerabilities, and leaked secrets. This plugin enforces those standards in the agent coding loop: 7,500+ distinct issue type';
  const mongoZh = 'MongoDB Atlas 官方 Antigravity 插件（托管 MCP 服务器 + 技能）。连接 MongoDB 托管的 Atlas MCP 服务器，探索数据、管理集合、优化查询、生成可靠代码、落实最佳实践';
  const sonarZh = 'SonarQube 是数百万开发者用于发现缺陷、漏洞和泄露密钥的 AI 代码质量与安全验证平台。此插件在智能体编码流程中落实这些标准：涵盖 7,500 多种不同问题类型';
  const cases = [
    [mongoPrefix + '…', mongoZh + '并开发高级…'],
    [mongoPrefix + 'ed features, and more.', mongoZh + '、开发高级功能等。'],
    [sonarPrefix + '…', sonarZh + '…'],
    [sonarPrefix + 's, secrets scanning, agentic analysis, and quality gates across 40+ languages.', sonarZh + '、密钥扫描、智能体分析，以及覆盖 40 多种语言的质量门禁。'],
  ];
  for (const [english, chinese] of cases) {
    assert.equal(translate(english), chinese);
    assert.equal(translate(chinese), chinese);
  }
  // 目录文案未来更新时，不得再把未知后缀吞掉。
  for (const prefix of [mongoPrefix, sonarPrefix]) {
    const futureSuffix = 'ed sample ZYX-PRESERVE-DETAIL.';
    assert.ok(translate(prefix + futureSuffix).endsWith(futureSuffix));
  }
  for (const [english] of cases.filter(([input]) => !input.endsWith('…'))) {
    assert.ok(translate(english + ' Extra ZYX-PRESERVE-DETAIL.').endsWith(' Extra ZYX-PRESERVE-DETAIL.'));
  }
});

test('marketplace details localize official skill descriptions without changing command IDs or parameters', () => {
  const entries = JSON.parse(fs.readFileSync(new URL('../resources/src/dict/marketplace.json', import.meta.url), 'utf8'));
  const cases = [
    ['sonar-analyze', 'Analyze a file for quality and security issues', '使用 SonarQube 分析'],
    ['sonar-coverage', 'Find files with low test coverage', '查找 SonarQube 项目中测试覆盖率较低'],
    ['sonar-dependency-risks', 'Search for software composition analysis (SCA)', '在 SonarQube 项目中查找'],
    ['sonar-duplication', 'Find files with code duplications', '查找 SonarQube 项目中存在重复代码'],
    ['sonar-fix-issue', 'Fix a specific SonarQube issue', '根据规则键和位置修复'],
    ['sonar-install-cli', 'Installs sonarqube-cli when it is missing', '在缺少 sonarqube-cli 时安装', ['`sonar`', 'Homebrew', 'mise']],
    ['sonar-integrate', 'Installs sonarqube-cli if not already installed', '若尚未安装 sonarqube-cli'],
    ['sonar-list-issues', 'Search and filter SonarQube issues', '通过 sonarqube-cli 搜索', ['`-p`', 'sonar-project.properties']],
    ['sonar-list-projects', 'List SonarQube projects accessible', '列出当前用户'],
    ['sonar-login', 'Logs sonarqube-cli in to SonarQube', '使 sonarqube-cli 登录', ['`sonar auth login`', '`sonar`']],
    ['sonar-onboard', 'Connects the current repository to a SonarQube project', '通过 `sonar init`', ['`sonar init`', 'sonar-integrate']],
    ['sonar-quality-gate', 'Show SonarQube quality gate status', '显示项目的 SonarQube 质量门禁状态', ['`sonar-project.properties`']],
    ['sonar-triage-dependency-risks', 'Triage SonarQube SCA dependency risks', '按 CVE 可达性'],
    ['mongodb-atlas-stream-processing', 'Manages MongoDB Atlas Stream Processing', '管理 MongoDB Atlas Stream Processing', ['Kafka', 'S3', 'HTTPS', 'Lambda', '不适用于常规']],
    ['mongodb-connection', 'Optimize MongoDB client connection configuration', '优化任何受支持驱动语言', ['`connect()`', 'ECONNREFUSED']],
    ['mongodb-natural-language-querying', 'Generate read-only MongoDB queries', '结合集合架构上下文', ['只读', '$search', '$vectorSearch', 'search-and-ai', 'mongodb-query-optimizer', '不处理涉及写操作']],
    ['mongodb-qe-size-estimation', 'Estimates the storage and memory impact of encrypting fields', '估算在启用 Queryable Encryption', ['CSFLE', '不要用于']],
    ['mongodb-query-optimizer', 'Help with MongoDB query optimization and indexing', '帮助优化 MongoDB 查询和索引', ['仅在', '不要用于']],
    ['mongodb-schema-design', 'MongoDB schema design patterns and anti-patterns', 'MongoDB 架构设计模式与反模式', ['16MB', 'JSON Schema', 'TTL']],
    ['mongodb-search-and-ai', 'Covers everything about search in MongoDB', '涵盖 MongoDB 搜索功能', ['Atlas Search', 'Vector Search', 'Hybrid Search', 'RAG', 'contains', 'includes']],
  ];
  assert.equal(translate('Loading plugin...'), '正在加载插件…');
  for (const [id, prefix, zhPrefix, preserved = []] of cases) {
    const matches = Object.keys(entries).filter(key => key.startsWith(prefix));
    assert.equal(matches.length, 1, id);
    const english = matches[0];
    const expected = entries[english];
    assert.ok(expected.startsWith(zhPrefix), id);
    assert.equal(translate(english), expected, id);
    assert.equal(translate(expected), expected, id);
    assert.equal(translate('/' + id), '/' + id);
    for (const token of preserved) assert.ok(expected.includes(token), id + ': ' + token);
  }
  // 教程示例会作为真实提示词使用，不将其收录为可点击文本的译文。
  assert.equal(translate('List my Atlas clusters and the databases on each one'), 'List my Atlas clusters and the databases on each one');
});

test('agent location accessible label localizes fixed choices but preserves custom machine names', () => {
  for (const [name, expected] of [
    ['This Computer', '此计算机'],
    ['Remote', '远程'],
    ['My Remote Computer', 'My Remote Computer'],
    ['Build Worker (SSH)', 'Build Worker (SSH)'],
    ['Remote (custom display name)', 'Remote (custom display name)'],
  ]) {
    const attrs = new Map([['aria-label', `Where the agent runs, current: ${name}`]]);
    const button = {
      nodeType: 1, childNodes: [], closest() { return null; },
      getAttribute(key) { return attrs.get(key) ?? null; },
      setAttribute(key, value) { attrs.set(key, value); },
    };
    context.translateElementForTest(button);
    assert.equal(attrs.get('aria-label'), `智能体运行位置：${expected}`);
    context.translateElementForTest(button);
    assert.equal(attrs.get('aria-label'), `智能体运行位置：${expected}`);
  }
});

test('2.37.0 settings search preserves queries during text-node updates and language restoration', () => {
  const doc = { readyState: 'loading', nodeType: 9 };
  const fresh = {
    window: { addEventListener() {}, removeEventListener() {}, location: { pathname: '/', href: 'http://127.0.0.1/' } },
    document: doc,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 },
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
  };
  vm.createContext(fresh);
  vm.runInContext(source.replace('  function run() {',
    '  globalThis.testApi = { translateNode, translateElement, restoreOriginals };\n  function run() {'), fresh);
  const { translateNode, translateElement, restoreOriginals } = fresh.testApi;
  const make = (selector, values, attributes = {}) => {
    const attrs = new Map(Object.entries(attributes));
    const element = {
      nodeType: 1,
      matches(s) { return s === selector; },
      closest(s) { return this.matches(s) ? this : null; },
      getAttribute(name) { return attrs.get(name) ?? null; },
      setAttribute(name, val) { attrs.set(name, val); },
      get textContent() { return this.childNodes.map(n => n.nodeValue).join(''); },
    };
    element.childNodes = values.map(nodeValue => ({ nodeType: 3, nodeValue, parentElement: element }));
    return element;
  };
  const input = make('[data-testid="settings-search-input"]', [], {
    placeholder: 'Search settings', 'aria-label': 'Search settings',
  });
  const resultList = make('[data-testid="settings-search-results"]', [], { 'aria-label': 'Settings search results' });
  const empty = make('[data-testid="settings-search-empty"]', ['No settings match “', 'Copy', '”']);
  const combined = make('[data-testid="settings-search-empty"]', ['No settings match “New”']);
  const polite = make('#a11y-live-announcer-polite', ['No settings match Copy\u00a0']);
  const other = make('.unrelated-content', ['No settings match “Copy”']);
  const model = make('[data-markdown-root]', ['Search settings']);
  // 模拟真实 Markdown 容器被保护的祖先关系。
  const modelClosest = model.closest;
  model.closest = function (s) { return s.includes('[data-markdown-root]') ? this : modelClosest.call(this, s); };
  const elements = [input, resultList, empty, combined, polite, other, model];
  doc.createTreeWalker = root => {
    const list = root === doc ? elements.flatMap(el => [el, ...el.childNodes]) : root.childNodes;
    let i = 0;
    return { nextNode: () => list[i++] ?? null };
  };
  doc.querySelector = s => input.matches(s) ? input : null;

  translateElement(input);
  translateElement(resultList);
  assert.equal(input.getAttribute('placeholder'), '搜索设置');
  assert.equal(input.getAttribute('aria-label'), '搜索设置');
  assert.equal(resultList.getAttribute('aria-label'), '设置搜索结果');
  for (const el of [empty, combined, polite, other, model]) translateNode(el);
  assert.equal(empty.textContent, '未找到与“Copy”匹配的设置');
  assert.equal(combined.textContent, '未找到与“New”匹配的设置');
  assert.equal(polite.textContent, '未找到与“Copy”匹配的设置\u00a0');
  assert.equal(other.textContent, 'No settings match “Copy”');
  assert.equal(model.textContent, 'Search settings');

  const update = (node, value) => {
    node.nodeValue = value;
    node.__zh_patched = false;
    translateNode(node);
  };
  for (const query of ['New', 'Canceling', 'Search settings', '10 files', '中英文 $& “引号”', 'No settings match Copy']) {
    update(empty.childNodes[1], query);
    assert.equal(empty.childNodes[1].nodeValue, query, 'query must not be rewritten');
    assert.equal(empty.textContent, '未找到与“' + query + '”匹配的设置');
    update(combined.childNodes[0], 'No settings match “' + query + '”');
    assert.equal(combined.textContent, empty.textContent);
    update(polite.childNodes[0], 'No settings match ' + query);
    assert.equal(polite.textContent, empty.textContent);
  }
  update(empty.childNodes[0], 'No settings match “');
  update(empty.childNodes[2], '”');
  assert.equal(empty.textContent, '未找到与“No settings match Copy”匹配的设置');
  for (const [raw, zh] of [['1 result', '1 项结果'], ['12 results\u00a0', '12 项结果\u00a0']]) {
    update(polite.childNodes[0], raw);
    assert.equal(polite.textContent, zh);
    update(polite.childNodes[0], zh);
    assert.equal(polite.textContent, zh);
  }
  restoreOriginals();
  assert.equal(input.getAttribute('placeholder'), 'Search settings');
  assert.equal(resultList.getAttribute('aria-label'), 'Settings search results');
  assert.equal(empty.textContent, 'No settings match “No settings match Copy”');
  assert.equal(combined.textContent, 'No settings match “No settings match Copy”');
  assert.equal(polite.textContent, '12 results\u00a0');
  translateNode(empty);
  assert.equal(empty.textContent, '未找到与“No settings match Copy”匹配的设置');
  doc.querySelector = () => null;
  update(polite.childNodes[0], '12 results');
  assert.equal(polite.textContent, '12 results', 'other search announcements must not use the settings rule');
});

test('2.37.0 browser toolbar and conversation update timestamps are localized', () => {
  for (const [raw, zh] of [
    ['Inspect element to comment', '检查元素并添加评论'],
    ['Exit inspect element mode (Esc)', '退出检查元素模式 (Esc)'],
    ['Updated 11月27日, 16:07', '更新于 11月27日, 16:07'],
    ['Updated Dec 1, 4:07 PM', '更新于 Dec 1, 4:07 PM'],
    ['Updated 16:07', '更新于 16:07'],
  ]) {
    assert.equal(translate(raw), zh);
    assert.equal(translate(zh), zh);
  }
});

test('desktop titlebar entry prefers top-left global nav cluster across Windows, macOS, and redesigned layouts while ignoring aux-pane toggles', () => {
  const box = (left, right, top, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
  function makeDomEl(tag, { className = '', attrs = {}, rect = box(0, 0, 0, 0), children = [] } = {}) {
    const attrMap = new Map(Object.entries(attrs));
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      className,
      style: {
        setProperty(k, v) { this[k] = v; },
      },
      children: [],
      childNodes: [],
      parentElement: null,
      isConnected: true,
      _rect: rect,
      _text: '',
      get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); },
      set textContent(v) { this._text = String(v); },
      get firstElementChild() { return this.children[0] ?? null; },
      get lastElementChild() { return this.children[this.children.length - 1] ?? null; },
      setAttribute(k, v) { attrMap.set(k, String(v)); },
      getAttribute(k) { return attrMap.get(k) ?? null; },
      hasAttribute(k) { return attrMap.has(k); },
      removeAttribute(k) { attrMap.delete(k); },
      append(...items) {
        for (const item of items) {
          if (typeof item === 'string') continue;
          item.parentElement = this;
          item.isConnected = this.isConnected;
          this.children.push(item);
          this.childNodes.push(item);
        }
      },
      appendChild(item) { this.append(item); return item; },
      insertBefore(item, ref) {
        item.parentElement = this;
        item.isConnected = this.isConnected;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, item);
        else this.children.push(item);
        return item;
      },
      remove() {
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
          this.parentElement = null;
        }
        this.isConnected = false;
      },
      contains(target) {
        if (target === this) return true;
        return this.children.some((c) => c.contains?.(target));
      },
      matches(selector) {
        return selector.split(',').map((s) => s.trim()).some((part) => {
          if (part.startsWith('[data-testid="') && part.endsWith('"]')) {
            return attrMap.get('data-testid') === part.slice(14, -2);
          }
          if (part === '[data-agy-hans-ui]') return attrMap.has('data-agy-hans-ui');
          if (part === '[role="dialog"]') return attrMap.get('role') === 'dialog';
          if (part.startsWith('[class*="') && part.endsWith('"]')) {
            return this.className.includes(part.slice(9, -2));
          }
          if (part.startsWith('.')) {
            return part.split('.').filter(Boolean).every((cls) => this.className.split(/\s+/).includes(cls));
          }
          return false;
        });
      },
      closest(selector) {
        if (this.matches(selector)) return this;
        return this.parentElement?.closest?.(selector) ?? null;
      },
      querySelector(selector) {
        for (const child of this.children) {
          if (child.matches(selector)) return child;
          const found = child.querySelector?.(selector);
          if (found) return found;
        }
        return null;
      },
      querySelectorAll(selector) {
        const res = [];
        for (const child of this.children) {
          if (child.matches(selector)) res.push(child);
          res.push(...(child.querySelectorAll?.(selector) ?? []));
        }
        return res;
      },
      getBoundingClientRect() {
        if (this.tagName === 'BUTTON' && this.hasAttribute('data-hans-titlebar')) {
          const pr = this.parentElement?.getBoundingClientRect?.() ?? box(146, 174, 36, 64);
          return box(pr.right + 4, pr.right + 32, pr.top, pr.top + 28);
        }
        if (this.getAttribute('role') === 'menu') return box(0, 236, 0, 280);
        if (this.getAttribute('role') === 'tooltip') return box(0, 100, 0, 26);
        return typeof this._rect === 'function' ? this._rect() : this._rect;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = listeners.get(type);
        if (arr) listeners.set(type, arr.filter((f) => f !== fn));
      },
      dispatch(type, event = {}) {
        event.target ??= this;
        event.preventDefault ??= () => {};
        event.stopPropagation ??= () => {};
        for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
      },
      focus() {},
    };
    for (const child of children) el.appendChild(child);
    return el;
  }

  function runDesktopScenario({ name, clusterTop, clusterHeight, btnTop, navLeft, navRight, includeSearch = true, includeAuxToggle = true, includeRightTitlebar = true }) {
    const body = makeDomEl('body', { rect: box(0, 1440, 0, 900) });
    const navChildren = [
      makeDomEl('button', { attrs: { 'data-testid': 'sidebar-toggle' }, rect: box(navLeft, navLeft + 28, btnTop, btnTop + 28) }),
    ];
    if (includeSearch) {
      navChildren.push(makeDomEl('button', { attrs: { 'data-testid': 'sidebar-search-button' }, rect: box(navRight - 28, navRight, btnTop, btnTop + 28) }));
    }
    const navGroup = makeDomEl('div', { className: 'flex items-center gap-1', rect: box(navLeft, navRight, btnTop, btnTop + 28), children: navChildren });
    const cluster = makeDomEl('div', {
      className: 'absolute left-0 top-0 flex items-center shrink-0 z-50',
      rect: box(0, navRight, clusterTop, clusterTop + clusterHeight),
      children: [navGroup],
    });
    if (includeAuxToggle) {
      // Aux side panel reuses data-testid="sidebar-toggle" on the right side and must be ignored.
      const auxHeader = makeDomEl('div', {
        className: 'flex items-center justify-between',
        rect: box(960, 1440, clusterTop, clusterTop + 40),
        children: [makeDomEl('button', { attrs: { 'data-testid': 'sidebar-toggle' }, rect: box(1390, 1418, btnTop, btnTop + 28) })],
      });
      body.appendChild(auxHeader);
    }
    body.appendChild(cluster);
    if (includeRightTitlebar) {
      const rightActionGroup = makeDomEl('div', { className: 'flex items-center gap-1', rect: box(1280, 1420, btnTop, btnTop + 28) });
      const rightEl = makeDomEl('div', { className: 'flex items-center justify-end shrink-0', rect: box(1280, 1432, btnTop, btnTop + 28), children: [rightActionGroup] });
      const tb = makeDomEl('div', { className: 'flex w-full @container/titlebar', rect: box(256, 1440, clusterTop, clusterTop + clusterHeight), children: [rightEl] });
      body.appendChild(tb);
    }

    const timers = [];
    const doc = {
      nodeType: 9,
      readyState: 'complete',
      body,
      head: makeDomEl('head'),
      documentElement: { lang: 'en', className: 'theme-light', classList: { contains: (n) => n === 'theme-light' } },
      createElement: (tag) => makeDomEl(tag),
      createElementNS: (_ns, tag) => makeDomEl(tag),
      querySelector: (sel) => body.querySelector(sel),
      querySelectorAll: (sel) => body.querySelectorAll(sel),
      createTreeWalker: () => ({ nextNode: () => null }),
      addEventListener() {},
      removeEventListener() {},
    };
    const win = {
      innerWidth: 1440,
      innerHeight: 900,
      location: { pathname: '/c/demo', href: 'https://127.0.0.1:57832/c/demo' },
      localStorage: { getItem: () => null, setItem() {} },
      getComputedStyle: (el) => ({
        display: 'flex',
        visibility: 'visible',
        opacity: '1',
        borderRadius: el?.tagName === 'BUTTON' ? '9999px' : '0px',
        getPropertyValue: (prop) => (el === doc.documentElement && prop === '--background' ? '#fafafa' : ''),
      }),
      addEventListener() {},
      removeEventListener() {},
    };
    win.top = win;
    const ctx = {
      window: win,
      document: doc,
      getComputedStyle: win.getComputedStyle,
      Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 },
      NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
      MutationObserver: class { observe() {} disconnect() {} },
      setTimeout(fn, ms) {
        const entry = { fn, ms, cleared: false };
        timers.push(entry);
        return entry;
      },
      clearTimeout(entry) { if (entry) entry.cleared = true; },
      setInterval: () => 1,
      clearInterval() {},
    };
    vm.createContext(ctx);
    vm.runInContext(
      source.replace(
        '  function run() {',
        '  globalThis.testHooks = { getState: () => ({ activeEntryMode, activeAnchorMode, titlebarButton, optionsMenu, hansTooltip }) };\n  function run() {',
      ),
      ctx,
    );
    const st = ctx.testHooks.getState();
    assert.equal(st.activeEntryMode, 'titlebar', `${name}: should mount in titlebar`);
    assert.equal(st.activeAnchorMode, 'desktop-nav', `${name}: should prefer top-left global nav cluster`);
    assert.equal(st.titlebarButton.parentElement, navGroup, `${name}: should append into nav action group`);
    assert.equal(st.titlebarButton.style.borderRadius, '9999px', `${name}: should inherit sibling button border radius`);
    assert.equal(st.titlebarButton.lastElementChild?.tagName, 'SVG', `${name}: should render SVG translate icon`);
    assert.equal(st.titlebarButton.getAttribute('title'), null, `${name}: desktop button uses custom tooltip instead of native title`);

    // Hover schedules native-styled tooltip; clicking button hides tooltip and opens left-aligned menu.
    st.titlebarButton.dispatch('pointerenter');
    const tipTimer = timers.find((t) => t.ms === 300 && !t.cleared);
    assert.ok(tipTimer, `${name}: pointerenter should schedule 300ms tooltip`);
    tipTimer.fn();
    const tip = ctx.testHooks.getState().hansTooltip;
    assert.ok(tip && tip.isConnected, `${name}: tooltip should mount`);
    assert.equal(tip.textContent, '汉化选项中文');

    st.titlebarButton.dispatch('click', { detail: 1 });
    const afterClick = ctx.testHooks.getState();
    assert.equal(afterClick.hansTooltip, null, `${name}: clicking trigger should dismiss tooltip`);
    assert.ok(afterClick.optionsMenu && afterClick.optionsMenu.isConnected, `${name}: should open options menu`);
    const btnRect = st.titlebarButton.getBoundingClientRect();
    assert.equal(afterClick.optionsMenu.style.left, Math.round(btnRect.left) + 'px', `${name}: menu should left-align under left-side icon`);
  }

  // Windows / Linux current layout (30px menubar above 40px titlebar)
  runDesktopScenario({ name: 'windows-current', clusterTop: 30, clusterHeight: 40, btnTop: 36, navLeft: 50, navRight: 174 });
  // macOS layout (88px traffic light spacer at top: 0)
  runDesktopScenario({ name: 'macos', clusterTop: 0, clusterHeight: 40, btnTop: 6, navLeft: 88, navRight: 212 });
  // Windows / Linux windows-titlebar-redesign (46px header, LogoMenu, no top menubar)
  runDesktopScenario({ name: 'windows-redesign', clusterTop: 0, clusterHeight: 46, btnTop: 11, navLeft: 58, navRight: 182 });
  // Sidebar-toggle-only fallback (conversationSearchV2 disabled) still ignores right-side aux-pane toggle
  runDesktopScenario({ name: 'no-search-button', clusterTop: 30, clusterHeight: 40, btnTop: 36, navLeft: 50, navRight: 142, includeSearch: false });
});

test('desktop host CSS variables are inherited directly when :root exposes --background', () => {
  const api = loadHansThemeApi();
  api.document.documentElement = { classList: { contains: (name) => name === 'dark' } };
  api.document.body = { classList: { contains: () => false } };
  api.document.querySelector = () => null;
  api.getComputedStyle = (el) => ({
    getPropertyValue: (name) => (el === api.document.documentElement && name === '--background' ? '#131313' : ''),
  });
  const menu = styleProbe();
  menu.setAttribute = (k, v) => { menu[k] = v; };
  api.applyHansThemeTokensForTest(menu);
  assert.equal(menu.style.colorScheme, 'dark');
  assert.equal(menu['data-agy-hans-scheme'], 'dark');
  assert.equal(menu.style.recorded['--hans-surface'], undefined, '桌面宿主提供 --background 时不应写死内置表面色');
});

test('IDE titlebar entry mounts a 22px native toolbar icon button with right-aligned menu and native title tooltip', () => {
  const box = (left, right, top, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
  function makeNode(tag, { className = '', rect = box(0, 0, 0, 0), children = [] } = {}) {
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      className,
      style: { setProperty(k, v) { this[k] = v; } },
      children: [],
      childNodes: [],
      parentElement: null,
      isConnected: true,
      _rect: rect,
      _text: '',
      get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); },
      set textContent(v) { this._text = String(v); },
      get firstElementChild() { return this.children[0] ?? null; },
      get lastElementChild() { return this.children[this.children.length - 1] ?? null; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      append(...items) {
        for (const item of items) {
          if (typeof item === 'string') continue;
          item.parentElement = this;
          item.isConnected = this.isConnected;
          this.children.push(item);
          this.childNodes.push(item);
        }
      },
      appendChild(item) { this.append(item); return item; },
      insertBefore(item, ref) {
        item.parentElement = this;
        item.isConnected = this.isConnected;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, item);
        else this.children.push(item);
        return item;
      },
      remove() {
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
          this.parentElement = null;
        }
        this.isConnected = false;
      },
      contains(target) { return target === this || this.children.some((c) => c.contains?.(target)); },
      matches(selector) {
        return selector.split(',').map((s) => s.trim()).some((part) => {
          if (part === '[data-agy-hans-ui]') return attrs.has('data-agy-hans-ui');
          if (part.startsWith('[class*="') && part.endsWith('"]')) return this.className.includes(part.slice(9, -2));
          if (part.startsWith('.')) return part.split('.').filter(Boolean).every((cls) => this.className.split(/\s+/).includes(cls));
          return false;
        });
      },
      closest(selector) { return this.matches(selector) ? this : (this.parentElement?.closest?.(selector) ?? null); },
      querySelector(selector) {
        for (const c of this.children) {
          if (c.matches(selector)) return c;
          const found = c.querySelector?.(selector);
          if (found) return found;
        }
        return null;
      },
      querySelectorAll(selector) {
        const res = [];
        for (const c of this.children) {
          if (c.matches(selector)) res.push(c);
          res.push(...(c.querySelectorAll?.(selector) ?? []));
        }
        return res;
      },
      getBoundingClientRect() {
        if (this.tagName === 'BUTTON' && this.hasAttribute('data-hans-titlebar')) return box(1390, 1412, 6, 28);
        if (this.getAttribute('role') === 'menu') return box(0, 236, 0, 280);
        return this._rect;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener() {},
      dispatch(type, event = {}) {
        event.target ??= this;
        event.preventDefault ??= () => {};
        event.stopPropagation ??= () => {};
        for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
      },
      focus() {},
    };
    for (const c of children) el.appendChild(c);
    return el;
  }

  const toolbar = makeNode('div', { className: 'action-toolbar-container', rect: box(1414, 1569, 6, 28) });
  const right = makeNode('div', { className: 'titlebar-right', rect: box(959, 1707, 0, 35), children: [toolbar] });
  const titlebar = makeNode('div', {
    className: 'part titlebar',
    rect: box(0, 1707, 0, 35),
    children: [makeNode('div', { className: 'titlebar-center', rect: box(757, 949, 0, 35) }), right],
  });
  const body = makeNode('body', { rect: box(0, 1707, 0, 960), children: [titlebar] });
  const doc = {
    nodeType: 9,
    readyState: 'complete',
    body,
    head: makeNode('head'),
    documentElement: { lang: 'en', dataset: { vscodeThemeKind: 'vscode-dark' } },
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    createTreeWalker: () => ({ nextNode: () => null }),
    addEventListener() {},
    removeEventListener() {},
  };
  const win = {
    innerWidth: 1707,
    innerHeight: 960,
    location: { pathname: '/workbench.html', href: 'vscode-file://vscode-app/workbench.html' },
    localStorage: { getItem: () => null, setItem() {} },
    getComputedStyle: () => ({ display: 'flex', visibility: 'visible', opacity: '1', getPropertyValue: () => '' }),
    addEventListener() {},
    removeEventListener() {},
  };
  win.top = win;
  const ctx = {
    window: win,
    document: doc,
    getComputedStyle: win.getComputedStyle,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 },
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
  };
  vm.createContext(ctx);
  vm.runInContext(
    source.replace(
      '  function run() {',
      '  globalThis.testHooks = { getState: () => ({ activeEntryMode, activeAnchorMode, titlebarButton, optionsMenu }) };\n  function run() {',
    ),
    ctx,
  );
  const st = ctx.testHooks.getState();
  assert.equal(st.activeEntryMode, 'titlebar');
  assert.equal(st.activeAnchorMode, 'ide');
  assert.equal(st.titlebarButton.parentElement, toolbar);
  assert.equal(st.titlebarButton.style.width, '22px');
  assert.equal(st.titlebarButton.style.height, '22px');
  assert.equal(st.titlebarButton.style.border, 'none');
  assert.equal(st.titlebarButton.style.borderRadius, '5px');
  assert.equal(st.titlebarButton.firstElementChild?.getAttribute('width'), '16');
  assert.ok(st.titlebarButton.title.includes('汉化选项'), 'IDE 按钮应保留原生 title 提示');

  st.titlebarButton.dispatch('click', { detail: 1 });
  const afterClick = ctx.testHooks.getState();
  assert.ok(afterClick.optionsMenu);
  // Right-aligned under button right edge: 1412 - 236 = 1176
  assert.equal(afterClick.optionsMenu.style.left, '1176px');
});

test('desktop-nav re-evaluates anchor when a new nav cluster mounts outside mountedTitlebar while skipping chat stream mutations', () => {
  const box = (left, right, top, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top });
  let observerCallback = null;
  let scheduledSync = null;
  let scheduledCount = 0;

  function makeNode(tag, { attrs: initAttrs = {}, className = '', rect = box(0, 0, 0, 0), children = [] } = {}) {
    const attrs = new Map(Object.entries(initAttrs));
    const el = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      className,
      style: { setProperty(k, v) { this[k] = v; } },
      children: [],
      childNodes: [],
      parentElement: null,
      isConnected: true,
      _rect: rect,
      _text: '',
      _querySelectorCalls: 0,
      get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); },
      set textContent(v) { this._text = String(v); },
      get firstElementChild() { return this.children[0] ?? null; },
      get lastElementChild() { return this.children[this.children.length - 1] ?? null; },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      append(...items) {
        const setConn = (n, v) => { n.isConnected = v; for (const c of n.children || []) setConn(c, v); };
        for (const item of items) {
          if (typeof item === 'string') continue;
          item.parentElement = this;
          setConn(item, this.isConnected);
          this.children.push(item);
          this.childNodes.push(item);
        }
      },
      appendChild(item) { this.append(item); return item; },
      insertBefore(item, ref) {
        const setConn = (n, v) => { n.isConnected = v; for (const c of n.children || []) setConn(c, v); };
        item.parentElement = this;
        setConn(item, this.isConnected);
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, item);
        else this.children.push(item);
        return item;
      },
      remove() {
        if (this.parentElement) {
          this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
          this.parentElement = null;
        }
        const disconnect = (node) => {
          node.isConnected = false;
          for (const child of node.children) disconnect(child);
        };
        disconnect(this);
      },
      contains(target) { return target === this || this.children.some((c) => c.contains?.(target)); },
      matches(selector) {
        return selector.split(',').map((s) => s.trim()).some((part) => {
          const eq = part.match(/^\[([^=\]]+)="([^"]*)"\]$/);
          if (eq) return attrs.get(eq[1]) === eq[2];
          const bare = part.match(/^\[([^\]]+)\]$/);
          if (bare) return attrs.has(bare[1]);
          return false;
        });
      },
      closest(selector) { return this.matches(selector) ? this : (this.parentElement?.closest?.(selector) ?? null); },
      querySelector(selector) {
        this._querySelectorCalls++;
        for (const c of this.children) {
          if (c.matches(selector)) return c;
          const found = c.querySelector?.(selector);
          if (found) return found;
        }
        return null;
      },
      querySelectorAll(selector) {
        const res = [];
        for (const c of this.children) {
          if (c.matches(selector)) res.push(c);
          res.push(...(c.querySelectorAll?.(selector) ?? []));
        }
        return res;
      },
      getBoundingClientRect() {
        if (this.tagName === 'BUTTON' && this.hasAttribute('data-hans-titlebar')) {
          return this.parentElement === newGroup ? box(142, 170, 36, 64) : box(42, 70, 36, 64);
        }
        return this._rect;
      },
      addEventListener() {},
      removeEventListener() {},
      focus() {},
    };
    for (const c of children) el.appendChild(c);
    return el;
  }

  const oldToggle = makeNode('button', { attrs: { 'data-testid': 'sidebar-toggle' }, rect: box(10, 38, 36, 64) });
  const oldGroup = makeNode('div', { rect: box(10, 38, 36, 64), children: [oldToggle] });
  const oldCluster = makeNode('div', { rect: box(0, 48, 30, 70), children: [oldGroup] });

  const markdownRoot = makeNode('div', { attrs: { 'data-markdown-root': '' }, rect: box(260, 1200, 120, 800) });
  const conversationView = makeNode('div', { attrs: { 'data-testid': 'conversation-view' }, rect: box(260, 1200, 80, 900), children: [markdownRoot] });
  const body = makeNode('body', { rect: box(0, 1707, 0, 960), children: [oldCluster, conversationView] });

  const newSearch = makeNode('button', { attrs: { 'data-testid': 'sidebar-search-button' }, rect: box(110, 138, 36, 64) });
  const newGroup = makeNode('div', { rect: box(10, 138, 36, 64), children: [newSearch] });
  const newCluster = makeNode('div', { rect: box(0, 150, 30, 70), children: [newGroup] });

  const doc = {
    nodeType: 9,
    readyState: 'complete',
    body,
    head: makeNode('head'),
    documentElement: { lang: 'en', dataset: {} },
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    createTreeWalker: () => ({ nextNode: () => null }),
    addEventListener() {},
    removeEventListener() {},
  };
  const win = {
    innerWidth: 1707,
    innerHeight: 960,
    location: { pathname: '/app.html', href: 'vscode-file://vscode-app/app.html' },
    localStorage: { getItem: () => null, setItem() {} },
    getComputedStyle: () => ({ display: 'flex', visibility: 'visible', opacity: '1', borderRadius: '9999px', getPropertyValue: () => '' }),
    addEventListener() {},
    removeEventListener() {},
  };
  win.top = win;
  const ctx = {
    window: win,
    document: doc,
    getComputedStyle: win.getComputedStyle,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 },
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
    MutationObserver: class {
      constructor(cb) { this._cb = cb; }
      observe(_target, opts) { if (opts?.attributes) observerCallback = this._cb; }
      disconnect() {}
    },
    setTimeout(fn, delay) {
      if (delay === 50) {
        scheduledSync = fn;
        scheduledCount++;
      }
      return scheduledCount + 1;
    },
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
  };
  vm.createContext(ctx);
  vm.runInContext(
    source.replace(
      '  function run() {',
      '  globalThis.testHooks = { getState: () => ({ activeEntryMode, activeAnchorMode, titlebarButton }) };\n  function run() {',
    ),
    ctx,
  );

  const initial = ctx.testHooks.getState();
  assert.equal(initial.activeEntryMode, 'titlebar');
  assert.equal(initial.activeAnchorMode, 'desktop-nav');
  assert.equal(initial.titlebarButton.parentElement, oldGroup);
  assert.equal(typeof observerCallback, 'function');

  // 流式对话区新增节点应直接短路，不触发入口同步，也不在新增子树上调用 querySelector。
  const streamedChunk = makeNode('div', { rect: box(260, 800, 200, 240) });
  markdownRoot.appendChild(streamedChunk);
  observerCallback([{ type: 'childList', target: markdownRoot, addedNodes: [streamedChunk], removedNodes: [] }]);
  assert.equal(scheduledCount, 0);
  assert.equal(streamedChunk._querySelectorCalls, 0);

  const convChunk = makeNode('div', { rect: box(260, 800, 240, 280) });
  conversationView.appendChild(convChunk);
  observerCallback([{ type: 'childList', target: conversationView, addedNodes: [convChunk], removedNodes: [] }]);
  assert.equal(scheduledCount, 0);
  assert.equal(convChunk._querySelectorCalls, 0);

  // 旧导航簇仍留在 DOM 中时，宿主外部插入包含 sidebar-search-button 的新导航簇应触发重新锚定。
  body.appendChild(newCluster);
  observerCallback([{ type: 'childList', target: body, addedNodes: [newCluster], removedNodes: [] }]);
  assert.equal(scheduledCount, 1);
  assert.equal(typeof scheduledSync, 'function');
  scheduledSync();

  const migrated = ctx.testHooks.getState();
  assert.equal(migrated.activeEntryMode, 'titlebar');
  assert.equal(migrated.activeAnchorMode, 'desktop-nav');
  assert.equal(migrated.titlebarButton.parentElement, newGroup);
  assert.equal(oldGroup.children.includes(migrated.titlebarButton), false);
});

test('2.37.0 full bundle UI strings, dynamic templates, and aria-label fixes', () => {
  for (const [input, expected] of [
    ['Starter Quota', '起始配额'],
    ['Higher limits on AI Pro', 'AI Pro 提供更高用量限额'],
    ['Start paid Pro for Argon & Neon', '开通付费 Pro 即可使用 Argon 和 Neon'],
    ['Higher limits on AI Ultra', 'AI Ultra 提供更高用量限额'],
    ['Upgrade to AI Ultra', '升级到 AI Ultra'],
    ['Upgrade for highest rate limits', '升级即可获享最高速率限制'],
    ['Upgrade for access', '升级以获取访问权限'],
    ['From settings', '来自设置'],
    ['Your Remote setting', '您在“远程”中的设置'],
    ['Project setting', '项目设置'],
    ['Workspace setting', '工作区设置'],
    ['Add & apply', '添加并应用'],
    ['Enable & apply', '启用并应用'],
    ['Applied', '已应用'],
    ['Adding...', '正在添加…'],
    ['Enabling...', '正在启用…'],
    ['Sign-in is currently unavailable.', '目前无法登录。'],
    ['Copy thread link', '复制线程链接'],
    ['Copied thread link', '已复制线程链接'],
    ['Thread link copied', '已复制线程链接'],
    ['Later', '稍后'],
    ['Set up remote automation in chat', '在对话中设置远程自动化任务'],
    ['Set up or change a remote automation in chat', '在对话中设置或更改远程自动化任务'],
    [
      'Describe what should run and when — the agent will ask any follow-up questions and configure the schedule for you.',
      '描述要运行的内容和时间，智能体会提出后续问题并为您配置时间表。',
    ],
    ['Set up in chat', '在对话中设置'],
    ['Edit in chat', '在对话中修改'],
    ['Quoted message', '引用的消息'],
    ['Remove your reaction', '移除你的回应'],
    ['People', '人员'],
    ['1 person', '1 人'],
    ['3 people', '3 人'],
    ['1 other', '其他 1 人'],
    ['2 others', '其他 2 人'],
    ['and 2 others', '及其他 2 人'],
    ['React with 👍', '用 👍 回应'],
    ['Alice and 2 others reacted with thumbs up', '表情回应（thumbs up）：Alice 及其他 2 人'],
    ['3 people reacted with rocket', '表情回应（rocket）：3 人'],
    ["Couldn't load Google Drive link title", '无法加载 Google 云端硬盘链接标题'],
    ["Couldn't load GitHub link title", '无法加载 GitHub 链接标题'],
    ["Couldn't load link title", '无法加载链接标题'],
    ["You don't have access to this Google Drive link, so its title couldn't be added.", '您没有访问此 Google 云端硬盘链接的权限，因此无法添加其标题。'],
    ["You don't have access to this link, so its title couldn't be added.", '您无权访问此链接，因此无法添加其标题。'],
    ["Timed out fetching the GitHub link's title.", '获取 GitHub 链接标题超时。'],
    ["Couldn't fetch the link's title.", '无法获取链接标题。'],
  ]) {
    const out = translate(input);
    assert.equal(out, expected);
    assert.equal(translate(out), out, `not idempotent for ${input}`);
  }

  // 含 $& 等替换特殊符号的来源名称和提示词不得损坏或误翻。
  assert.equal(
    translate("Couldn't load Foo $& Bar link title"),
    '无法加载 Foo $& Bar 链接标题',
  );
  assert.equal(
    translate(' Help me set up a remote automation to '),
    ' Help me set up a remote automation to ',
  );

  // 通过真实元素属性路径验证 aria-label（修复 Add & apply / Enable & apply / Remove your reaction 误翻）。
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  const checkAria = (input, expected) => {
    const attrs = new Map([['aria-label', input]]);
    const el = {
      nodeType: 1,
      parentElement: { closest() { return null; } },
      closest() { return null; },
      getAttribute(name) { return attrs.get(name); },
      setAttribute(name, val) { attrs.set(name, val); },
    };
    context.translateElementForTest(el);
    assert.equal(attrs.get('aria-label'), expected);
    context.translateElementForTest(el);
    assert.equal(attrs.get('aria-label'), expected, `aria-label not idempotent for ${input}`);
  };
  for (const [input, expected] of [
    ['Add & apply', '添加并应用'],
    ['Enable & apply', '启用并应用'],
    ['Remove your reaction', '移除你的回应'],
    ['Add & apply GitHub', '添加并应用：GitHub'],
    ['Enable & apply Cloudflare', '启用并应用：Cloudflare'],
    ['Adding GitHub', '正在添加：GitHub'],
    ['Enabling Cloudflare', '正在启用：Cloudflare'],
    ['Applied GitHub', '已应用：GitHub'],
    ['Apply GitHub', '应用：GitHub'],
    ['Retry loading sign-in for Google', '重试加载登录：Google'],
    ['Edit Weekly Audit in chat', '在对话中编辑：Weekly Audit'],
    ['Alice and 2 others reacted with thumbs up', '表情回应（thumbs up）：Alice 及其他 2 人'],
  ]) checkAria(input, expected);
});

test('IDE 2.9.0 agy extension commands, settings, and notifications are localized', () => {
  for (const [input, expected] of [
    ['Add to Antigravity Chat', '添加到 Antigravity 对话'],
    ['Cancel / Stop Generation', '取消 / 停止生成'],
    ['Undo Inline Diff Change', '撤销行内差异更改'],
    ['Redo Inline Diff Change', '重做行内差异更改'],
    ['Search / Pick Conversation', '搜索 / 选择对话'],
    [
      'Keybinding scheme for Antigravity shortcuts in VS Code.',
      'VS Code 中 Antigravity 快捷键的按键绑定方案。',
    ],
    [
      'Path to a PEM-encoded CA certificate file (for example, a corporate TLS inspection root CA) trusted by the Antigravity extension and language server alongside system root certificates.',
      '由 Antigravity 扩展和语言服务器与系统根证书一并信任的 PEM 编码 CA 证书文件路径（例如企业 TLS 检测根证书）。',
    ],
    [
      'Inline diffs work best with Auto Save off. Turn off Auto Save, or switch to side-by-side diffs.',
      '行内差异在关闭自动保存时体验最佳。你可以关闭自动保存，或切换为并排差异视图。',
    ],
    ['Turn Off Auto Save', '关闭自动保存'],
    ['Use Side-by-Side', '使用并排视图'],
    ["Don't Show Again", '不再提示'],
    ['Antigravity: Sign-in successful', 'Antigravity：登录成功'],
    ['Antigravity: Signed out', 'Antigravity：已退出登录'],
    ['Restart Agent Server', '重启智能体服务器'],
    [
      'Changing proxy or CA certificate settings requires reloading the window for Antigravity to apply them.',
      '更改代理或 CA 证书设置后需要重新加载窗口，Antigravity 才会应用这些更改。',
    ],
  ]) {
    const out = translate(input);
    assert.equal(out, expected);
    assert.equal(translate(out), out, `not idempotent for ${input}`);
  }
});

test('check-update modal renders minimalist native self-update flow without progress bar and falls back cleanly on error or unwritable path', async () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));

  function createModalEnv(bridgeHandler) {
    const timers = [];
    function makeNode(tag) {
      const attrs = new Map();
      const listeners = new Map();
      const el = {
        tagName: tag.toUpperCase(),
        nodeType: 1,
        className: '',
        disabled: false,
        style: { setProperty(k, v) { this[k] = v; } },
        children: [],
        childNodes: [],
        parentElement: null,
        isConnected: true,
        _text: '',
        get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); },
        set textContent(v) {
          this._text = String(v);
          if (v === '') {
            for (const c of this.children) { c.parentElement = null; c.isConnected = false; }
            this.children = [];
            this.childNodes = [];
          }
        },
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.get(k) ?? null; },
        hasAttribute(k) { return attrs.has(k); },
        removeAttribute(k) { attrs.delete(k); },
        append(...items) {
          for (const item of items) {
            if (typeof item === 'string') { this._text += item; continue; }
            item.parentElement = this;
            const setConn = (n, val) => { n.isConnected = val; for (const c of n.children || []) setConn(c, val); };
            setConn(item, this.isConnected);
            this.children.push(item);
            this.childNodes.push(item);
          }
        },
        appendChild(item) { this.append(item); return item; },
        remove() {
          if (this.parentElement) {
            this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
            this.parentElement = null;
          }
          const disconnect = (n) => { n.isConnected = false; for (const c of n.children || []) disconnect(c); };
          disconnect(this);
        },
        matches(sel) {
          return sel.split(',').map((s) => s.trim()).some((part) => {
            const m = part.match(/^\[([^\]]+)\]$/);
            return m ? attrs.has(m[1]) : false;
          });
        },
        querySelector(sel) {
          for (const c of this.children) {
            if (c.matches(sel)) return c;
            const found = c.querySelector?.(sel);
            if (found) return found;
          }
          return null;
        },
        querySelectorAll(sel) {
          const out = [];
          for (const c of this.children) {
            if (c.matches(sel)) out.push(c);
            out.push(...(c.querySelectorAll?.(sel) ?? []));
          }
          return out;
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        removeEventListener() {},
        dispatch(type, event = {}) {
          event.target ??= this;
          event.preventDefault ??= () => {};
          event.stopPropagation ??= () => {};
          for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
        },
        focus() {},
      };
      return el;
    }

    const body = makeNode('body');
    const doc = {
      nodeType: 9,
      readyState: 'complete',
      body,
      head: makeNode('head'),
      documentElement: { lang: 'en', dataset: {} },
      createElement: (tag) => makeNode(tag),
      createElementNS: (_ns, tag) => makeNode(tag),
      querySelector: (sel) => body.querySelector(sel),
      querySelectorAll: (sel) => body.querySelectorAll(sel),
      createTreeWalker: () => ({ nextNode: () => null }),
      addEventListener() {},
      removeEventListener() {},
    };
    const winListeners = new Map();
    const win = {
      innerWidth: 1280,
      innerHeight: 800,
      location: { pathname: '/', href: 'https://127.0.0.1:64728/' },
      localStorage: { getItem: () => null, setItem() {} },
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', getPropertyValue: () => '' }),
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = winListeners.get(type);
        if (arr) winListeners.set(type, arr.filter((f) => f !== fn));
      },
      dispatchWindow(type) {
        for (const fn of [...(winListeners.get(type) ?? [])]) fn({ type });
      },
      __antigravityHansBridge(raw) {
        const req = JSON.parse(raw);
        const resp = bridgeHandler(req.action);
        queueMicrotask(() => win.__antigravityHansBridgeResolve(req.id, resp));
      },
    };
    win.top = win;
    const ctx = {
      window: win,
      document: doc,
      getComputedStyle: win.getComputedStyle,
      Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 },
      NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
      MutationObserver: class { observe() {} disconnect() {} },
      setTimeout(fn, delay) {
        const entry = { fn, delay, cleared: false };
        timers.push(entry);
        return timers.length;
      },
      clearTimeout(id) {
        if (timers[id - 1]) timers[id - 1].cleared = true;
      },
      setInterval: () => 1,
      clearInterval() {},
    };
    vm.createContext(ctx);
    vm.runInContext(
      source.replace(
        '  function run() {',
        '  globalThis.testHooks = { showCheckUpdateDialog };\n  function run() {',
      ),
      ctx,
    );
    return { ctx, body, timers, win, winListeners };
  }

  // 1. 可一键更新路径：极简按钮状态流转（无进度条），且同词库指纹热重启收到 bridge-ready 后自动收尾
  const actions = [];
  let liveVersion = 'v0.5.5';
  const stages = [
    { ok: true, updateState: 'verifying', latestVersion: 'v0.5.6' },
    { ok: true, updateState: 'installing', latestVersion: 'v0.5.6' },
    { ok: true, updateState: 'restarting', latestVersion: 'v0.5.6' },
  ];
  const env1 = createModalEnv((action) => {
    if (action === 'getStatus') return { ok: true, mode: 'dynamic', version: liveVersion };
    actions.push(action);
    if (action === 'checkUpdate') {
      return {
        ok: true,
        currentVersion: 'v0.5.5',
        latestVersion: 'v0.5.6',
        releaseUrl: 'https://github.com/yuexps/Antigravity-Hans/releases/tag/v0.5.6',
        hasUpdate: true,
        canSelfUpdate: true,
      };
    }
    if (action === 'startUpdate') return { ok: true, updateState: 'downloading' };
    if (action === 'getUpdateStatus') return stages.shift() || { ok: true, updateState: 'restarting' };
    return { ok: false, error: 'unexpected' };
  });
  env1.ctx.testHooks.showCheckUpdateDialog();
  await flush();

  const updateBtn = env1.body.querySelector('[data-hans-update-btn]');
  const statusEl = env1.body.querySelector('[data-hans-update-status]');
  assert.ok(updateBtn, 'canSelfUpdate=true 时应显示「立即更新」按钮');
  assert.equal(updateBtn.textContent, '立即更新');
  assert.equal(env1.body.querySelector('[role="progressbar"]'), null, '应保持极简原生风格，不渲染进度条');

  updateBtn.dispatch('click');
  await flush();
  assert.equal(updateBtn.disabled, true);
  assert.equal(updateBtn.textContent, '正在下载更新…');

  const runNextPoll = async () => {
    const t = env1.timers.findLast((item) => item.delay === 400 && !item.cleared);
    assert.ok(t, '应调度下一次 400ms 状态轮询');
    t.cleared = true;
    t.fn();
    await flush();
  };
  await runNextPoll();
  assert.equal(updateBtn.textContent, '正在校验文件…');
  await runNextPoll();
  assert.equal(updateBtn.textContent, '正在替换程序…');
  await runNextPoll();
  assert.equal(updateBtn.textContent, '正在热重启新版本…');
  assert.ok(statusEl.textContent.includes('不会重启 Antigravity'));
  assert.deepEqual(actions, ['checkUpdate', 'startUpdate', 'getUpdateStatus', 'getUpdateStatus', 'getUpdateStatus']);

  // 模拟新版二进制词库指纹相同、仅重建桥接并派发 bridge-ready：弹窗必须自动识别新版本并结束等待。
  liveVersion = 'v0.5.6';
  env1.win.__antigravityHansVersion = 'v0.5.6';
  env1.win.dispatchWindow('antigravity-hans-bridge-ready');
  await flush();
  assert.equal(env1.body.querySelector('[data-hans-update-btn]'), null, '热重启完成后应移除更新按钮');
  assert.ok(statusEl.textContent.includes('已更新至 v0.5.6'));
  assert.ok(env1.body.textContent.includes('当前版本：v0.5.6'));
  assert.equal(env1.timers.some((item) => !item.cleared && (item.delay === 400 || item.delay === 500)), false, '完成后不得遗留轮询定时器');

  // 2. 错过旧进程 restarting 终态、轮询到新进程空状态时，应核对新版本并直接收尾，而非退回 downloading 死循环
  const envMissed = createModalEnv((action) => {
    if (action === 'checkUpdate') {
      return { ok: true, currentVersion: 'v0.5.5', latestVersion: 'v0.5.6', releaseUrl: 'https://github.com/yuexps/Antigravity-Hans/releases/tag/v0.5.6', hasUpdate: true, canSelfUpdate: true };
    }
    if (action === 'startUpdate') return { ok: true, updateState: 'downloading' };
    if (action === 'getUpdateStatus') return { ok: true, updateState: '' };
    if (action === 'getStatus') return { ok: true, mode: 'dynamic', version: 'v0.5.6' };
    return { ok: false };
  });
  envMissed.ctx.testHooks.showCheckUpdateDialog();
  await flush();
  envMissed.body.querySelector('[data-hans-update-btn]').dispatch('click');
  await flush();
  const missedPoll = envMissed.timers.findLast((item) => item.delay === 400 && !item.cleared);
  missedPoll.cleared = true;
  missedPoll.fn();
  await flush();
  await flush();
  assert.equal(envMissed.body.querySelector('[data-hans-update-btn]'), null);
  assert.ok(envMissed.body.querySelector('[data-hans-update-status]').textContent.includes('已更新至 v0.5.6'));
  assert.equal(envMissed.timers.some((item) => !item.cleared && (item.delay === 400 || item.delay === 500)), false);

  // 3. 热重启等待超出有界上限时，必须停止轮询并展示行内错误与重试按钮
  const envTimeout = createModalEnv((action) => {
    if (action === 'checkUpdate') {
      return { ok: true, currentVersion: 'v0.5.5', latestVersion: 'v0.5.6', releaseUrl: 'https://github.com/yuexps/Antigravity-Hans/releases/tag/v0.5.6', hasUpdate: true, canSelfUpdate: true };
    }
    if (action === 'startUpdate') return { ok: true, updateState: 'restarting' };
    if (action === 'getStatus') return { ok: true, mode: 'dynamic', version: 'v0.5.5' };
    return { ok: false };
  });
  envTimeout.ctx.testHooks.showCheckUpdateDialog();
  await flush();
  const btnTimeout = envTimeout.body.querySelector('[data-hans-update-btn]');
  btnTimeout.dispatch('click');
  await flush();
  for (let i = 0; i < 30; i++) {
    const rt = envTimeout.timers.findLast((item) => item.delay === 500 && !item.cleared);
    assert.ok(rt, `第 ${i + 1} 次重连检测定时器应存在`);
    rt.cleared = true;
    rt.fn();
    await flush();
  }
  assert.equal(btnTimeout.disabled, false);
  assert.equal(btnTimeout.textContent, '重试更新');
  assert.ok(envTimeout.body.querySelector('[data-hans-update-status]').textContent.includes('超时'));
  assert.equal(envTimeout.timers.some((item) => !item.cleared && item.delay === 500), false);

  // 4. 更新失败时恢复按钮为「重试更新」并展示错误与发布页兜底
  const envErr = createModalEnv((action) => {
    if (action === 'checkUpdate') {
      return { ok: true, currentVersion: 'v0.5.5', latestVersion: 'v0.5.6', releaseUrl: 'https://github.com/yuexps/Antigravity-Hans/releases/tag/v0.5.6', hasUpdate: true, canSelfUpdate: true };
    }
    if (action === 'startUpdate') return { ok: true, updateState: 'downloading' };
    if (action === 'getUpdateStatus') return { ok: true, updateState: 'error', error: 'SHA-256 校验未通过' };
    return { ok: false };
  });
  envErr.ctx.testHooks.showCheckUpdateDialog();
  await flush();
  const btnErr = envErr.body.querySelector('[data-hans-update-btn]');
  btnErr.dispatch('click');
  await flush();
  const errTimer = envErr.timers.findLast((item) => item.delay === 400 && !item.cleared);
  errTimer.fn();
  await flush();
  assert.equal(btnErr.disabled, false);
  assert.equal(btnErr.textContent, '重试更新');
  assert.ok(envErr.body.querySelector('[data-hans-update-status]').textContent.includes('SHA-256 校验未通过'));

  // 3. 目录不可写时隐藏一键更新按钮并提示原因
  const envRO = createModalEnv(() => ({
    ok: true,
    currentVersion: 'v0.5.5',
    latestVersion: 'v0.5.6',
    releaseUrl: 'https://github.com/yuexps/Antigravity-Hans/releases/tag/v0.5.6',
    hasUpdate: true,
    canSelfUpdate: false,
    selfUpdateReason: '当前程序所在目录无写入权限，请前往发布页手动下载替换',
  }));
  envRO.ctx.testHooks.showCheckUpdateDialog();
  await flush();
  assert.equal(envRO.body.querySelector('[data-hans-update-btn]'), null);
  assert.ok(envRO.body.textContent.includes('当前程序所在目录无写入权限'));
});


test('2.38.0 desktop settings, automation, seasonal and voice controls are localized', () => {
  for (const [raw, expected] of [
    ["Hide name and email", "隐藏姓名和邮箱"],
    ["Hide your name, email, and profile photo from the greeting, settings, and feedback screens.", "在欢迎、设置和反馈界面中隐藏您的姓名、邮箱和个人资料照片。"],
    ["Send after the current tool call.", "在当前工具调用结束后发送。"],
    ["Seasonal touches", "季节性点缀"],
    ["Small holiday details through Jan 1", "截至 1 月 1 日的节日小细节"],
    ["Runs in", "运行对话"],
    ["Same conversation each run", "每次运行使用同一对话"],
    ["New conversation each run", "每次运行新建对话"],
    ["Each run continues this automation’s latest unarchived conversation, or starts one if there is none.", "每次运行都会继续此自动化任务的最新未归档对话；如果尚无此类对话，则会发起新对话。"],
    ["Change conversation", "更改对话"],
    ["Hide snow", "隐藏飘雪"],
    ["Hide Seasonal Touches", "隐藏季节性点缀"],
    ["Compacted since the last response; counts update after the next one.", "自上次回复后已压缩；计数将在下次回复后更新。"],
    ["Rate call", "评价通话"],
    ["Good voice call", "语音通话很棒"],
    ["Bad voice call", "语音通话欠佳"],
    ["Thanks for the feedback", "感谢您的反馈"],
    ["Voice dictation error", "语音听写错误"],
    ["Dismiss voice dictation error", "关闭语音听写错误提示"],
    ["Permission was denied. Allow microphone access in your browser or system settings and try again.", "权限被拒绝。请在浏览器或系统设置中允许访问麦克风，然后重试。"],
    ["No microphone was found. Connect or enable an audio input device and try again.", "未找到麦克风。请连接或启用音频输入设备，然后重试。"],
    ["Could not access your microphone. Make sure no other app is using it and try again.", "无法访问麦克风。请确保没有其他应用正在使用麦克风，然后重试。"],
    ["Your sign-in session expired. Sign in again to use voice dictation.", "您的登录会话已过期。请重新登录以使用语音听写。"],
    ["Voice dictation is temporarily busy or another session is active. Close other dictation sessions or try again in a moment.", "语音听写暂时繁忙，或已有其他会话正在进行。请关闭其他听写会话，或稍后重试。"],
    ["Voice dictation is unavailable right now. Check your permissions or try again later.", "语音听写目前不可用。请检查权限，或稍后重试。"],
    ["Voice dictation timed out. Please try again.", "语音听写已超时。请重试。"],
    ["Voice dictation lost connection. Check your network and try again.", "语音听写连接已断开。请检查网络连接，然后重试。"],
    ["Voice dictation failed. Please try again.", "语音听写失败。请重试。"],
  ]) {
    assert.equal(translate(raw), expected, raw);
    assert.equal(translate(expected), expected, raw);
  }
  assert.equal(translate('Interrupt the agent and send immediately.'), '打断智能体并立即发送。');
});

test('2.38.0 automation summary localizes its fixed parts and preserves model names', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  function translateIn(raw, testId) {
    const parentElement = { closest: selector => selector === '[data-testid="' + testId + '"]' ? parentElement : null };
    const node = { nodeType: 3, nodeValue: raw, parentElement };
    context.translateNodeForTest(node);
    node.__zh_patched = false;
    context.translateNodeForTest(node);
    return node.nodeValue;
  }
  const name = 'New Conversation · Research & Dev';
  assert.equal(translateIn(name + ' · This computer · Same conversation', 'automation-model-value'),
    name + ' · 此计算机 · 同一对话');
  assert.equal(translateIn('in the same conversation', 'automation-settings'), '在同一对话中运行');
  assert.equal(translateIn('in the same conversation', 'elsewhere'), 'in the same conversation');
});


test('legacy and tabbed file sidebars keep file tree names without skipping sidebar controls', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  const nameSelector = '[role="treeitem"] [data-testid="file-tree-node-icon"] + div';
  const tabSelector = '[data-testid="tab-file-tree-sidebar"] [role="treeitem"]';
  for (const tabbed of [false, true]) {
    for (const name of ['docs', 'Docs', 'models', 'New Conversation', 'Open File']) {
      const label = {
        nodeType: 1,
        closest: (selector) => selector === nameSelector || (tabbed && selector.includes(tabSelector)) ? label : null,
        getAttribute: (attr) => attr === 'title' ? name : null,
        setAttribute: () => assert.fail('file or folder attributes must remain intact'),
      };
      const textNode = { nodeType: 3, nodeValue: name, parentElement: label };
      context.translateElementForTest(label);
      context.translateNodeForTest(textNode);
      assert.equal(textNode.nodeValue, name);
    }
  }

  for (const [raw, expected] of [['Docs', '文档'], ['Workspace', '工作区'], ['Refresh', '刷新']]) {
    const control = { nodeType: 1, closest: () => null };
    const textNode = { nodeType: 3, nodeValue: raw, parentElement: control };
    context.translateNodeForTest(textNode);
    assert.equal(textNode.nodeValue, expected);
  }
});


test('2.39.0 desktop fork, sidebar, API key and permission UI labels are localized', () => {
  for (const [raw, expected] of [
    ["Fork in Current Folder", "在当前文件夹中 Fork"],
    ["Fork in New Git Worktree", "在新 Git 工作树中 Fork"],
    ["Rewinds the conversation only. Files in this folder stay as they are now.", "仅回溯对话。此文件夹中的文件保持不变。"],
    ["Creates a git worktree of this repository, with a working copy of its own.", "为此代码库创建 Git 工作树，并带有独立的工作副本。"],
    ["Creating git worktree for the forked conversation...", "正在为 Fork 的对话创建 Git 工作树…"],
    ["Deleted conversation", "已删除的对话"],
    ["Original conversation was deleted", "原对话已删除"],
    ["The conversation this was forked from is no longer available.", "作为此对话 Fork 来源的原对话已不再可用。"],
    ["Close split view", "关闭分屏视图"],
    ["Move to Project", "移动到项目"],
    ["Move to Workspace", "移动到工作区"],
    ["Remove from Project", "从项目中移除"],
    ["Remove from Workspace", "从工作区中移除"],
    ["API Keys", "API 密钥"],
    ["Gemini API Key", "Gemini API 密钥"],
    ["Enter API key", "请输入 API 密钥"],
    ["Saved Gemini API key", "已保存的 Gemini API 密钥"],
    ["Show API key", "显示 API 密钥"],
    ["Hide API key", "隐藏 API 密钥"],
    ["Resetting...", "正在重置…"],
    ["Delete key", "删除密钥"],
    ["Relaunch", "重新启动"],
    ["Relaunching...", "正在重新启动…"],
    ["your Google AI Studio key", "你的 Google AI Studio 密钥"],
    ["Run commands in sandbox; ask before sensitive operations.", "在沙箱中运行命令；执行敏感操作前先询问。"],
    ["Get more access", "获取更多使用权限"],
    ["Customize Sidebar", "自定义边栏"],
    ["Manual Order", "手动排序"],
    ["Filter projects", "筛选项目"],
    ["Filter workspaces", "筛选工作区"],
    ["Sort Workspaces", "排序工作区"],
    ["Sort Projects", "排序项目"],
    ["Save Image", "保存图片"],
    ["Save Video", "保存视频"],
    ["Show Plugins", "显示插件"],
  ]) {
    assert.equal(translate(raw), expected, raw);
    assert.equal(translate(expected), expected, raw);
  }
  assert.equal(translate('Every command requires approval.'), '每条命令都需要批准。');
  assert.equal(translate('Search settings...'), '搜索设置…');
  assert.equal(translate('Forked from New Conversation'), '派生自 New Conversation');
});

test('2.39.0 fork banner and API key settings preserve values and raw service errors', () => {
  context.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  function element(tagName, parentElement = null, attrs = {}, selectors = []) {
    const attributes = new Map(Object.entries(attrs));
    return {
      nodeType: 1, tagName, parentElement,
      matches: selector => selectors.includes(selector),
      closest(selector) {
        for (let current = this; current; current = current.parentElement) {
          if (selector.split(',').some(part => current.matches(part.trim()))) return current;
        }
        return null;
      },
      getAttribute: name => attributes.get(name) ?? null,
      setAttribute: (name, value) => attributes.set(name, value),
    };
  }
  function textValue(value, parentElement) {
    const node = { nodeType: 3, nodeValue: value, parentElement };
    context.translateNodeForTest(node);
    node.__zh_patched = false;
    context.translateNodeForTest(node);
    return node.nodeValue;
  }

  const banner = element('DIV', null, { title: 'Open side-by-side view' });
  const row = element('DIV', banner);
  const button = element('BUTTON', row, { title: 'Open Settings' });
  const name = element('SPAN', button, {}, ['span.truncate']);
  assert.equal(textValue('Settings', name), 'Settings');
  context.translateElementForTest(banner);
  context.translateElementForTest(button);
  assert.equal(banner.getAttribute('title'), '打开并排视图');
  assert.equal(button.getAttribute('title'), '打开：Settings');
  assert.equal(textValue('New Conversation $&', name), 'New Conversation $&');
  button.setAttribute('title', 'Open New Conversation $&');
  context.translateElementForTest(button);
  assert.equal(button.getAttribute('title'), '打开：New Conversation $&');
  banner.setAttribute('title', 'Settings');
  assert.equal(textValue('Open File', name), '打开文件');

  const panel = element('DIV', null, {}, ['[data-testid="api-keys-section"]']);
  const status = element('SPAN', panel, {}, ['[data-testid="api-keys-status-badge"]']);
  const error = element('SPAN', panel, {}, ['[data-testid="gemini-api-key-error"]']);
  const input = element('INPUT', panel, { placeholder: 'Enter API key', 'aria-label': 'Gemini API key' },
    ['[data-testid="gemini-api-key-input"]']);
  input.value = 'synthetic-value';
  assert.equal(textValue('Saved Gemini API key ending in Read', panel), '已保存的 Gemini API 密钥，末尾为 Read');
  assert.equal(textValue('Changes take effect after relaunching Antigravity.', status), '重新启动 Antigravity 后更改生效。');
  assert.equal(textValue('Active', status), '已启用');
  assert.equal(textValue('Settings', error), 'Settings');
  context.translateElementForTest(input);
  assert.equal(input.getAttribute('placeholder'), '请输入 API 密钥');
  assert.equal(input.getAttribute('aria-label'), 'Gemini API 密钥');
  input.setAttribute('placeholder', '••••Read');
  context.translateElementForTest(input);
  assert.equal(input.getAttribute('placeholder'), '••••Read');
  assert.equal(input.value, 'synthetic-value');
});

test('2.40.0 desktop & IDE 2.10.0 static entries, dynamic templates, and computer-use activities are localized and idempotent', () => {
  const staticAndTemplatePairs = [
    // 实机 CDP 捕获的桌面端漏翻项与步骤计划胶囊
    ['Collapse Plugins', '收起插件'],
    ['Expand Plugins', '展开插件'],
    ['Plugins Options', '插件选项'],
    ['Response actions', '回答操作'],
    ['Copy code', '复制代码'],
    ['Scroll to Top', '滚动到顶部'],
    ['Scroll to Bottom (3 unread)', '滚动到底部（3 条未读）'],
    ['4/5 steps', '4/5 步'],
    ['4/5 steps. Show plan', '4/5 步。显示计划'],
    ['5/5 steps. Hide plan', '5/5 步。隐藏计划'],
    ['4/5 steps · 1 failed · 2 skipped. Show plan', '4/5 步 · 1 步失败 · 2 步已跳过。显示计划'],
    // 侧边栏插件同步、消息立即发送与排队、副问题、表情与会话操作
    ['Added plugins are available on your next message and sync across your desktop and remote sessions.', "已添加的插件将在下一条消息中可用，并在桌面端和远程会话间同步。"],
    ['Installed plugins sync across your desktop and remote sessions.', "已安装的插件会在桌面端和远程会话间同步。"],
    ['Plugins are unavailable until your organization\'s policy loads.', '在您的组织政策加载完成前，插件暂不可用。'],
    ['Plugins are disabled by your organization. Built-in plugins remain active.', "您的组织已停用插件。内置插件仍可正常使用。"],
    ['The plugin marketplace is disabled by your organization.', '插件市场已被您的组织停用。'],
    ['Instead of queueing, try asking the agent to do something after the current task.', '与其排队等待，不妨试试让智能体在当前任务完成后再执行后续操作。'],
    ['Failed to reorder queued messages', "未能调整排队消息的顺序"],
    ['Failed to send queued message', '未能发送排队消息'],
    ['Queued message deleted', '排队消息已删除'],
    ['Pending message cancelled', '待发送消息已取消'],
    ['Moved queued message to position 2 of 4', '已将排队消息移至第 2 位（共 4 条）'],
    ['Ask a side question', "发起侧边提问"],
    ['Side question message', '侧边提问消息'],
    ['Image and media attachments are not supported with /btw in remote conversations', "在远程对话中使用 /btw 时不支持图片和媒体附件"],
    ['Message subagent, @ to mention, / for actions', '向子智能体发送消息，@ 可提及，/ 可执行操作'],
    ['Insert emoji', "插入表情符号"],
    ['Pick an emoji', "选择表情符号"],
    ['Resolve / Return to Inbox', "解决/移回收件箱"],
    ['just now', '刚刚'],
    ['3m ago', '3 分钟前'],
    ['34m ago', '34 分钟前'],
    ['2h ago', '2 小时前'],
    ['5d ago', '5 天前'],
    ['1w ago', '1 周前'],
    ['3mo ago', '3 个月前'],
    ['1y ago', '1 年前'],
    ['2w', '2周'],
    ['1y', '1年'],
    ['3 waiting on you', '3 项待你处理'],
    ['Unread mention', '未读提及'],
    ['Agent execution terminated due to error.', '智能体因错误终止执行。'],
    ['Agent finished', '智能体已完成'],
    ['Agent finished: Deployed staging check', '智能体已完成：Deployed staging check'],
    ['Cannot revert a message that is still being sent', '无法还原仍在发送中的消息'],
    ['Scrollable table', '可滚动表格'],
    ['Virtual File Viewer', '虚拟文件查看器'],
    ['Artifact Viewer', '产物查看器'],
    ['Browser Subagent Viewer', '浏览器子智能体查看器'],
    ['Sidecar View', 'Sidecar 视图'],
    ['MCP App', 'MCP 应用'],
    ['Conversations (Archived)', '对话（已归档）'],
    ['Projects (Archived)', '项目（已归档）'],
    ['Workspaces (Archived)', '工作区（已归档）'],
    ['Project archived', '项目已归档'],
    ['Workspace archived', '工作区已归档'],
    ['Failed to archive project', '未能归档项目'],
    ['Failed to archive workspace', '未能归档工作区'],
    ['Conversation Link', '对话链接'],
    ['Sort and filter conversations (2 active)', '排序和筛选对话（已启用 2 项）'],
    // 模式模型路由、推理强度与储备重置（Banked Resets）
    ['About thinking effort', '关于思考力度'],
    ['Max', "最大"],
    ['Low\u2013Max', '低\u2013最大'],
    ['Low\u2013Extra', '低\u2013极高'],
    ['Gemini 4 Neon · Extra', 'Gemini 4 Neon · 极高'],
    ['Gemini 4 Carbon · Max', 'Gemini 4 Carbon · 最大'],
    ['Choose model for Planning', '选择模型：规划'],
    ['Back to modes, choose model for Execution', '返回模式列表，选择模型：执行'],
    ['Models for Verification', '可用模型：验证'],
    ['Thinking effort for Gemini 4 Neon', '推理强度：Gemini 4 Neon'],
    ['Change Planning model, currently Gemini 4 Neon · Extra', '更改规划模型，当前：Gemini 4 Neon · 极高'],
    [
      'Change Planning model, currently Gemini 4 Neon · Max. Your quota for this model has been reached.',
      '更改规划模型，当前：Gemini 4 Neon · 最大。您使用此模型的配额已用完。',
    ],
    ['Resets in <1m', '不到 1 分钟后重置'],
    ['Out of quota · resets in <1m', '配额已用完 · 不到 1 分钟后重置'],
    ['Out of quota · resets in 2h 15m', '配额已用完 · 2 小时 15 分钟后重置'],
    ['Banked Resets', '储备重置'],
    ['Banked resets vault', '储备重置保险柜'],
    ['Covered by Banked Resets', "适用储备重置"],
    ['Use 1 banked reset?', '要使用 1 次储备重置吗？'],
    ['Reset Gemini usage', '重置 Gemini 用量'],
    ['Resetting Gemini usage', "正在重置 Gemini 用量"],
    ['Refill your Gemini limits to 100%. The soonest-expiring reset is used first.', '将您的 Gemini 用量限额恢复至 100%。系统会优先使用最快过期的重置。'],
    ['You still have at least 20% quota remaining. Unused quota won\'t carry over.', '您至少还剩 20% 的配额。未使用的配额不会结转。'],
    ['1 banked reset', '1 次储备重置'],
    ['3 banked resets', '3 次储备重置'],
    ['Redeemed Gemini quota reset! Gemini 5-hour and weekly limits are back to 100%.', '已兑换 Gemini 配额重置！Gemini 5 小时与每周额度已恢复至 100%。'],
    ['Gemini 5h + Weekly · Expires Dec 25 (5d left)', 'Gemini 5 小时 + 每周额度 · 12 月 25 日到期（剩余 5 天）'],
    // 项目邀请、团队智能体、浏览器场地与电脑操作子智能体
    ['1 invite', '1 个邀请'],
    ['3 invites', '3 个邀请'],
    ['1 project invitation', '1 个项目邀请'],
    ['3 project invitations', '3 个项目邀请'],
    ['Accept an invitation to add the project to your sidebar.', "接受邀请，即可将项目添加到边栏。"],
    ['Close project invitations popover', '关闭项目邀请弹窗'],
    ['Failed to accept invitation.', '未能接受邀请。'],
    ['Failed to decline invitation.', '未能拒绝邀请。'],
    ['1 new team agent available', '有 1 个新团队智能体可用'],
    ['3 new team agents available', '有 3 个新团队智能体可用'],
    ['Choose which agents to show in your sidebar.', '选择要在边栏中显示的智能体。'],
    ['Close new agents popover', '关闭新智能体弹窗'],
    ['Added 1 team agent to sidebar', '已将 1 个团队智能体添加到边栏'],
    ['Hidden 3 team agents from sidebar', '已从边栏隐藏 3 个团队智能体'],
    ['Workspace Browser', '工作区浏览器'],
    ['Local Chrome', '本地 Chrome'],
    ['Shared control', '共享控制'],
    ['Your Chrome tabs', '您的 Chrome 标签页'],
    ['Open in Workspace', '在工作区中打开'],
    ['Open in Local Chrome', '在本地 Chrome 中打开'],
    ['Blocked or slow to embed. Open it in Workspace instead.', '无法内嵌或加载缓慢，请改为在工作区中打开。'],
    ['Blocked or slow to embed. Open it in Local Chrome instead.', '无法内嵌或加载缓慢，请改为在本地 Chrome 中打开。'],
    [
      'Pages load without iframe restrictions. Take control at any time to pause the agent, or open a Local Chrome tab when a site needs your personal sign-in or security key.',
      '页面加载不受内嵌框架限制。你可随时接管以暂停智能体，或在网站需要个人登录或安全密钥时打开本地 Chrome 标签页。',
    ],
    ['Browser is working', '浏览器正在运行'],
    ['Live preview unavailable', '实时预览不可用'],
    ['Computer Use', '计算机使用'],
    ['Computer steps', '电脑步骤'],
    ['Open computer screenshot', '打开电脑屏幕截图'],
    ['Show 1 earlier step', '显示更早的 1 个步骤'],
    ['Showing latest 5 computer steps', '显示最近 5 个电脑操作步骤'],
    ['Starting Computer Use, Watch live', '正在启动电脑操作，观看实时画面'],
    ['Started Computer Use, Watch live', '已启动电脑操作，观看实时画面'],
    ['Opening localhost:3000/dashboard', '正在打开 localhost:3000/dashboard'],
    ['Pressing Space', '正在按下空格键'],
    ['Pressing Enter', '正在按 Enter'],
    ['Pressing Cmd+K', '正在按 Cmd+K'],
    ['Clicking \u2194 Typing \u00d73', '正在点击 \u2194 正在键入 \u00d73'],
    ['Opening localhost:5173 \u2194 Pressing Enter \u00d72', '正在打开 localhost:5173 \u2194 正在按 Enter \u00d72'],
    ['Scrolling down \u00d74', '正在向下滚动 \u00d74'],
    // 分支、标签页、系统权限、企业策略与 IDE 2.10.0 新增项
    ['Detached at a1b2c3d', '分离头指针位于 a1b2c3d'],
    ['Checked out in ../feature-wt', '已在 ../feature-wt 中检出'],
    ['Line 12 \u2192 28', '第 12 \u2192 28 行'],
    ['Preview tab, 3 items', '预览 标签页（3 项）'],
    ['Review tab, 2 comments', '审查 标签页（2 条评论）'],
    ['Configure what the agent can do in local and cloud conversations.', '配置智能体在本地和云端对话中可以执行的操作。'],
    ['Controls permissions for cloud conversations.', '控制云端对话的权限。'],
    ['ABFS Workspace (Beta)', 'ABFS 工作区（测试版）'],
    ['Daily voice dictation limit reached. Try again later.', '已达到每日语音听写上限。请稍后重试。'],
    ['Microphone access is blocked by your operating system.', '操作系统已阻止麦克风访问权限。'],
    ['Hosted remote agents are disabled by your organization administrator.', "托管远程智能体已被您的组织管理员停用。"],
    ['No models are enabled by your organization policy. Contact your administrator to allow models.', '您的组织政策未启用任何模型。请联系您的管理员以允许使用模型。'],
    ['Remote skill storage limit reached. 2 skills were not uploaded.', '已达到远程 Skill 存储上限。有 2 项 Skill 未上传。'],
    ['Signed in to Gemini Enterprise', '已登录到 Gemini Enterprise'],
    ['You can close this tab and return to your IDE.', '您可以关闭此标签页并返回您的 IDE。'],
    ['We couldn\'t load your available plans. Please try again.', "无法加载您的可用方案。请重试。"],
    ['Download Logs for Support', "下载支持日志"],
    [
      'Use VS Code friendly shortcuts (Cmd+L / Ctrl+L for chat, Cmd+Shift+L for new conversation, Cmd+Shift+A for search) to avoid colliding with built-in IDE shortcuts.',
      '使用兼容 VS Code 的快捷键（Cmd+L / Ctrl+L 打开对话，Cmd+Shift+L 新建对话，Cmd+Shift+A 搜索），避免与 IDE 内置快捷键冲突。',
    ],
    [
      'Additional command line arguments passed to the language server. Only honored from User (or Remote machine) settings; values in Workspace or Folder settings are ignored.',
      '传递给语言服务器的额外命令行参数。仅在用户（或远程主机）设置中生效，工作区或文件夹设置中的值将被忽略。',
    ],
    ['It looks like you do not have a git repository opened.', "当前似乎未打开任何 Git 仓库。"],
  ];

  for (const [input, expected] of staticAndTemplatePairs) {
    const out = translate(input);
    assert.equal(out, expected, input);
    assert.equal(translate(out), out, `not idempotent: ${input}`);
  }

  // 动态模板变量中含 $& / $' / 英文短词时必须原样保留且二次扫描幂等
  const tricky = "Settings $& $$ $' 10 files";
  for (const [input, expected] of [
    [`Declined invite to ${tricky}`, `已拒绝加入 ${tricky} 的邀请`],
    [`Move this conversation to "${tricky}"?`, `将此对话移到“${tricky}”？`],
    [`Rewind to before ${tricky}`, `回退到以下消息之前：${tricky}`],
    [`Microphone access for ${tricky} wasn't allowed.`, `未允许 ${tricky} 访问麦克风。`],
    [`Could not open folder: ${tricky}`, `无法打开文件夹：${tricky}`],
    [
      `Can't access "${tricky}". macOS privacy settings are blocking Antigravity from this location. Allow Antigravity in System Settings > Privacy & Security > Files and Folders (or Full Disk Access).`,
      `无法访问“${tricky}”。macOS 隐私设置阻止了 Antigravity 访问此位置。请在“系统设置 > 隐私与安全性 > 文件与文件夹”（或“完全磁盘访问权限”）中允许 Antigravity。`,
    ],
    [`Failed to add server: ${tricky}`, `添加服务器失败：${tricky}`],
    [`Failed to load MCP servers: ${tricky}`, `加载 MCP 服务器失败：${tricky}`],
    [`Failed to start sign-in to GitHub: ${tricky}`, `启动 GitHub 登录失败：${tricky}`],
    [`Failed to update agent: ${tricky}`, `更新智能体失败：${tricky}`],
    [`Failed to remove plugin: ${tricky}`, `移除插件失败：${tricky}`],
    [`Failed to remove MyPlugin: ${tricky}`, `移除 MyPlugin 失败：${tricky}`],
    [`Error generating commit message: ${tricky}`, `生成提交说明时出错：${tricky}`],
  ]) {
    const out = translate(input);
    assert.equal(out, expected, input);
    assert.equal(translate(out), out, `tricky variable altered on re-run: ${input}`);
  }
});

function desktopOverlayFixture() {
  const store = new Map();
  const nodes = [];
  function makeEl(tag, { attrs = {}, selectors = [], parent = null } = {}) {
    const attrMap = new Map(Object.entries(attrs));
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      parentElement: parent,
      childNodes: [],
      matches(sel) {
        return sel.split(',').some((part) => {
          const s = part.trim();
          if (selectors.includes(s)) return true;
          const prefixMatch = s.match(/^\[data-testid\^="([^"]+)"\]$/);
          if (prefixMatch && (attrMap.get('data-testid') || '').startsWith(prefixMatch[1])) return true;
          const containsMatch = s.match(/^\[data-testid\*="([^"]+)"\]$/);
          if (containsMatch && (attrMap.get('data-testid') || '').includes(containsMatch[1])) return true;
          const exactMatch = s.match(/^\[data-testid="([^"]+)"\]$/);
          if (exactMatch && attrMap.get('data-testid') === exactMatch[1]) return true;
          if (s === '[data-effort]' && attrMap.has('data-effort')) return true;
          if (s === '[aria-label]' && attrMap.has('aria-label')) return true;
          return false;
        });
      },
      closest(sel) {
        for (let cur = this; cur; cur = cur.parentElement) {
          if (cur.matches(sel)) return cur;
        }
        return null;
      },
      getAttribute: (k) => attrMap.get(k) ?? null,
      setAttribute: (k, v) => attrMap.set(k, String(v)),
      get textContent() {
        return this.childNodes.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
      },
    };
    if (parent) parent.childNodes.push(el);
    nodes.push(el);
    return el;
  }
  function makeText(parent, value) {
    const t = { nodeType: 3, nodeValue: value, parentElement: parent };
    parent.childNodes.push(t);
    nodes.push(t);
    return t;
  }

  const doc = {
    nodeType: 9,
    readyState: 'loading',
    documentElement: { lang: 'en' },
    childNodes: [],
    querySelector: () => null,
    querySelectorAll: () => [],
    createTreeWalker(root) {
      let list = nodes;
      if (root !== doc) {
        list = [];
        const walk = (n) => {
          for (const c of n.childNodes || []) {
            list.push(c);
            if (c.nodeType === 1) walk(c);
          }
        };
        walk(root);
      }
      let i = 0;
      return { nextNode: () => list[i++] ?? null };
    },
  };
  const win = {
    addEventListener() {},
    removeEventListener() {},
    location: { pathname: '/', href: 'http://127.0.0.1/' },
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
    },
  };
  const ctx = {
    window: win,
    document: doc,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_NODE: 9 },
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 },
  };
  vm.createContext(ctx);
  vm.runInContext(
    source.replace(
      '  function run() {',
      '  globalThis.hooks = { applyChinese, setLang, setEnglishLabels, translateNode, translateElement };\n  function run() {',
    ),
    ctx,
  );

  return { ctx, makeEl, makeText };
}

test('2.40–2.42 aria-labels, sidebar counts, englishLabels presets, user-data skips, and split JSX nodes are reversible', () => {
  const { ctx, makeEl, makeText } = desktopOverlayFixture();
  // 1. aria-label 优先级（Open in Workspace 不得误落入 Open ...）与运行位置忙碌后缀
  const tricky = "Project $& $'";
  const ariaPairs = [
    [`More options for ${tricky}`, `更多选项：${tricky}`],
    ['2 waiting on you', '2 项待你处理'],
    ['Select model, current: Claude Opus 5.5 High. Applies to /btw and messages sent after this turn', '选择模型，当前：Claude Opus 5.5 高。适用于 /btw 和此轮次之后发送的消息'],
    ['Model: Gemini 2.5 Pro Max. Applies to messages sent after this turn', '模型：Gemini 2.5 Pro 最大。适用于此轮次之后发送的消息'],
    ['Agent permissions preset: Turbo, Permissions cannot be changed while the agent is running', '智能体权限预设：极速，智能体正在运行时无法更改权限'],
    ['File Viewer header', '文件查看器标题栏'],
    ['Virtual File Viewer header', '虚拟文件查看器标题栏'],
    ['Open in Workspace', '在工作区中打开'],
    ['Open in Local Chrome', '在本地 Chrome 中打开'],
    ['Open in my-capsule.internal', '在 my-capsule.internal 中打开'],
    ['3 invites, review project invitations', '查看项目邀请（3 个邀请）'],
    [`Accept invitation to ${tricky}`, `接受项目邀请：${tricky}`],
    [`Decline invitation to ${tricky}`, `拒绝项目邀请：${tricky}`],
    [`Show ${tricky} in sidebar`, `在边栏中显示：${tricky}`],
    [`Hide ${tricky} from sidebar`, `从边栏中隐藏：${tricky}`],
    ['Starting Computer Use, Watch live', '正在启动电脑操作，观看实时画面'],
    ['Started Computer Use, Watch live', '已启动电脑操作，观看实时画面'],
    ['Mute tab', '将标签页静音'],
    ['Unmute tab', '取消标签页静音'],
    [`Mute ${tricky}`, `静音：${tricky}`],
    [`Unmute ${tricky}`, `取消静音：${tricky}`],
    [`Unpin ${tricky}`, `取消固定：${tricky}`],
    ['Where the agent runs, current: Remote (Connecting…)', '智能体运行位置：远程（正在连接…）'],
    ['Where the agent runs, current: This Computer (Starting…)', '智能体运行位置：此计算机（正在启动…）'],
    ['Where the agent runs, current: Remote (custom display name)', '智能体运行位置：Remote (custom display name)'],
    ['Open Refresh plan and quota $& automation details', '打开自动化任务详情：Refresh plan and quota $&'],
    ['Unpair Settings (device-1)', '取消设备配对：Settings (device-1)'],
    ['Show in Sidebar (2/5)', '在边栏中显示（2/5）'],
    ['Hide non-admin (4)', '隐藏非管理员（4）'],
    ['Go to turn 3 of 10', '转到第 3 轮，共 10 轮'],
    ['Turn 3 of 10', '第 3 轮（共 10 轮）'],
    ['Send now: Refresh plan and quota $&', '立即发送：Refresh plan and quota $&'],
    ['Edit: Settings', '编辑：Settings'],
    ['Delete: 10 files', '删除：10 files'],
    ['Reorder: Preferences', '调整顺序：Preferences'],
  ];
  const ariaEls = ariaPairs.map(([raw]) => makeEl('button', { attrs: { 'aria-label': raw } }));

  // 2. 用户数据节点保护（插件侧栏菜单项、邀请行显示名/账号、新团队智能体名称/标识）
  const pluginShowItem = makeText(makeEl('div', { attrs: { 'data-testid': 'plugins-nav-show-item' } }), 'Settings');
  const inviteRow = makeEl('div', { attrs: { 'data-testid': 'project-invite-row-ag1' } });
  const inviteDisplayName = makeText(
    makeEl('span', { parent: inviteRow, selectors: ['[data-testid^="project-invite-row-"] span.text-compact.font-medium.truncate'] }),
    'Admin',
  );
  const inviteBySpan = makeEl('span', { parent: inviteRow });
  const inviteByPrefix = makeText(inviteBySpan, 'Invited by @');
  const inviteByUser = makeText(inviteBySpan, 'Admin');
  const teamAgentRow = makeEl('div', { attrs: { 'data-testid': 'new-team-agent-row-t1' } });
  const teamAgentName = makeText(
    makeEl('span', { parent: teamAgentRow, selectors: ['[data-testid^="new-team-agent-row-"] span.text-compact.font-medium.truncate'] }),
    'Mode',
  );
  const teamAgentIdentity = makeText(
    makeEl('span', { parent: teamAgentRow, selectors: ['[data-testid^="new-team-agent-row-"] span.font-mono.truncate'] }),
    'default',
  );

  // 3. NOd 即时发送提示拆分节点（保留内部 settings <button> 实例与事件回调）
  const sendNotice = makeEl('span');
  makeText(sendNotice, 'Messages now send immediately. Configure in');
  makeText(sendNotice, ' ');
  const sendNoticeTail = makeEl('span', { parent: sendNotice });
  const settingsBtn = makeEl('button', { parent: sendNoticeTail });
  const onSettingsClick = () => 'clicked';
  settingsBtn.onClick = onSettingsClick;
  makeText(settingsBtn, 'settings');
  makeText(sendNoticeTail, '.');

  // 4. wzc 储备重置确认弹窗 3 段内联 <span> 描述
  const confirmContainer = makeEl('div', { attrs: { 'data-testid': 'banked-reset-confirm-description' } });
  const confirmP = makeEl('p', { parent: confirmContainer });
  makeText(confirmP, 'This will restore your');
  makeText(confirmP, ' ');
  const covSpan = makeEl('span', { parent: confirmP });
  makeText(covSpan, 'Gemini 5-hour and weekly limits');
  makeText(confirmP, ' ');
  makeText(confirmP, 'back to 100% using your');
  makeText(confirmP, ' ');
  makeText(confirmP, 'soonest-expiring banked reset');
  makeText(confirmP, ' ');
  makeText(confirmP, '(');
  const resetNameSpan = makeEl('span', { parent: confirmP });
  makeText(resetNameSpan, 'Gemini quota reset');
  makeText(confirmP, ', expires Dec 25');
  makeText(confirmP, '). You will have');
  makeText(confirmP, ' ');
  const remainSpan = makeEl('span', { parent: confirmP });
  makeText(remainSpan, 'no banked resets');
  makeText(confirmP, ' ');
  makeText(confirmP, 'remaining afterwards.');

  // 5. 其他拆分计数节点、模型档位 Extra 及 polite 读屏公告
  const newPill = makeEl('button', { attrs: { 'data-testid': 'new-team-agents-pill' } });
  const newPillSpan = makeEl('span', { parent: newPill });
  makeText(newPillSpan, '3');
  makeText(newPillSpan, ' new');
  const showAllBtn = makeEl('button', { attrs: { 'data-testid': 'new-team-agents-show-all' } });
  makeText(showAllBtn, 'Show all (');
  makeText(showAllBtn, '3');
  makeText(showAllBtn, ')');
  const bankedCount = makeEl('div', { attrs: { 'data-testid': 'banked-resets-count' } });
  makeText(makeEl('span', { parent: bankedCount }), 'available');
  const bankedRow = makeEl('div', { attrs: { 'data-testid': 'banked-reset-row-r1' } });
  makeText(makeEl('span', { parent: bankedRow }), '2 left');
  const effortPill = makeEl('button', { attrs: { 'data-testid': 'model-selector-picker-effort-pill', 'data-effort': 'xhigh' } });
  const effortExtraText = makeText(effortPill, 'Extra');
  const modePill = makeEl('button', {
    attrs: {
      'data-testid': 'model-selector-mode-pill',
      'aria-label': 'Change Planning model, currently Gemini 4 Neon · Max',
    },
  });
  const modePillText = makeText(modePill, 'Gemini 4 Neon · Extra');
  const polite = makeEl('div', { selectors: ['#a11y-live-announcer-polite'] });
  const politeText = makeText(polite, 'Joined Settings\u00a0');
  const convoRow = makeEl('div', { attrs: { 'data-testid': 'conversation-row-sidebar' } });
  const convoTitle = makeText(makeEl('span', { parent: convoRow }), 'Settings');
  const sidebarList = makeEl('div', { attrs: { 'data-testid': 'conversation-list-sidebar' } });
  const moreRows = makeText(makeEl('button', { parent: sidebarList }), 'Show 3 More');
  const sameTitle = makeText(makeEl('span', { parent: convoRow }), 'Show 3 More');
  const otherButton = makeText(makeEl('button'), 'Show 3 More');
  const refreshButton = makeEl('button', { attrs: { 'aria-label': 'Refresh plan and quota', title: 'Refresh plan and quota' } });
  const searchBox = makeEl('input', { attrs: { placeholder: 'Search conversations and commands...' } });
  const rowStatus = makeEl('div', { selectors: ['.agy-row-status'], parent: convoRow });
  const rowStatusH = makeText(makeEl('span', { parent: rowStatus }), '22h');
  const rowStatusNow = makeText(makeEl('span', { parent: rowStatus }), 'now');

  const userStep = makeEl('div', { attrs: { 'data-testid': 'user-input-step' } });
  const userBodyText = makeText(makeEl('p', { parent: userStep }), 'Copy Settings');
  const userActions = makeEl('div', { attrs: { 'data-testid': 'user-message-actions' }, parent: userStep });
  const userCopyBtn = makeEl('button', { attrs: { 'aria-label': 'Copy' }, parent: userActions });
  const userRevertBtn = makeEl('button', { attrs: { 'data-testid': 'revert-button', 'aria-label': 'Undo to this point' }, parent: userActions });

  const mdContainer = makeEl('div', {
    attrs: { 'data-testid': 'agent-response' },
    selectors: ['[data-testid="agent-response"] [data-markdown-root]'],
  });
  const scrollTable = makeEl('div', {
    attrs: { role: 'region', 'aria-label': 'Scrollable table' },
    selectors: ['.md-table-scroll[role="region"]', '[data-testid="agent-response"] [data-markdown-root]'],
    parent: mdContainer,
  });
  const tableCellEl = makeEl('td', {
    selectors: ['[data-testid="agent-response"] [data-markdown-root]'],
    parent: scrollTable,
  });
  const tableCellText = makeText(tableCellEl, 'Settings');
  const originalContent = makeText(tableCellEl, 'Refresh plan and quota');

  // 2.42 同一控件的标题、设备 ID 和用户指令是数据，仅翻译操作和状态。
  const taskOpen = makeEl('button', { parent: mdContainer, attrs: {
    'data-testid': 'chat-automation-card-open', 'aria-label': 'Open Preferences automation details',
  } });
  const taskName = makeText(makeEl('span', { parent: taskOpen }), 'Preferences');
  const taskInstructions = makeText(makeEl('div', { attrs: { 'data-testid': 'automation-instructions-markdown' } }), 'Stop & send');
  const queuedText = makeText(makeEl('div', { selectors: ['[data-queued-text-clip]'] }), 'Refresh plan and quota');
  const dragPreview = makeText(makeEl('div', { attrs: { 'data-testid': 'queued-message-drag-overlay' } }), 'Stop & send');
  const taskActions = [
    ['chat-automation-card-enable', 'Enable Preferences', '启用“Preferences”'],
    ['cloud-trigger-detail-enable-toggle', 'Pause Settings', '暂停“Settings”'],
    ['sidecar-detail-enable-toggle', 'Resume Settings', '恢复“Settings”'],
    ['cloud-trigger-detail-edit-in-chat', 'Edit 10 files in chat', '在对话中修改“10 files”'],
    ['cloud-trigger-detail-run-now', 'Run Refresh plan and quota $& now', '立即运行“Refresh plan and quota $&”'],
    ['cloud-trigger-detail-delete', 'Delete Settings', '删除“Settings”'],
  ].map(([id, en, zh]) => [makeEl('button', { attrs: { 'data-testid': id, 'aria-label': en } }), en, zh]);
  const enableButtonText = makeText(taskActions[0][0], 'Enable');
  const deviceName = makeText(makeEl('span', { selectors: ['[data-testid^="rc-device-row-"] span.truncate.text-compact.font-medium'] }), 'Settings');
  const deviceStatus = makeText(makeEl('span', { selectors: ['[data-testid^="rc-device-row-"] span.truncate.text-sm.text-muted-foreground'] }), 'Settings · Connected 5 mins ago');
  const schedule = makeEl('div', { attrs: { 'data-testid': 'automation-schedule-editor' } });
  const days = [
    ['Sunday', 'S', '日'], ['Monday', 'M', '一'], ['Tuesday', 'T', '二'], ['Wednesday', 'W', '三'],
    ['Thursday', 'T', '四'], ['Friday', 'F', '五'], ['Saturday', 'S', '六'],
  ].map(([day, en, zh]) => [makeText(makeEl('button', { parent: schedule, attrs: { 'aria-label': day } }), en), en, zh]);
  const outsideSchedule = makeText(makeEl('button', { attrs: { 'aria-label': 'Tuesday' } }), 'T');
  const required = makeText(makeEl('span', { attrs: { 'data-testid': 'schedule-editor-instructions-required' } }), 'Required');
  const permission = makeText(makeEl('span', { attrs: { 'data-testid': 'computer-permissions-badge-screen' } }), 'Required');
  const setup = makeText(makeEl('h2', { attrs: { 'data-testid': 'declared-permissions-dialog' } }), 'Set up Settings');
  const hydrogenRow = makeEl('div', { attrs: { 'data-testid': 'model-selector-effort-group-row', 'data-model-base': 'Gemini Hydrogen' } });
  const hydrogenLabel = makeText(makeEl('span', { parent: hydrogenRow, attrs: { 'data-testid': 'model-selector-effort-group' } }), 'Gemini Hydrogen');
  const description = 'The precursor to Helium for speed and efficiency';
  const infoIcon = makeEl('span', { parent: hydrogenRow, attrs: { role: 'img', 'aria-label': description, 'aria-describedby': 'hydrogen-tip' } });
  const tooltip = makeEl('div', { attrs: { role: 'tooltip', id: 'hydrogen-tip' } });
  const tooltipText = makeText(makeEl('div', { parent: tooltip }), description);

  const pluginName = "Settings $& $' 10 files";
  const updateRow = makeEl('div', { attrs: { 'data-testid': 'plugin-updates-row', 'data-plugin-name': pluginName } });
  const autoRow = makeEl('div', { attrs: { 'data-testid': 'plugin-auto-updates-row', 'data-plugin-name': pluginName } });
  const updateLabels = [
    ['plugin-updates-trigger', '1 plugin update available', '有 1 项插件更新可用'],
    ['plugin-updates-trigger', '2 auto-updated plugins need setup', '有 2 个自动更新的插件需要设置'],
    ['plugin-updates-trigger', '1 plugin auto-updated', '1 个插件已自动更新'],
    ['plugin-updates-all-button', 'Update all 2 plugins', '更新全部 2 个插件'],
    ['', 'Update ' + pluginName, '更新 ' + pluginName, updateRow],
    ['', 'Updating ' + pluginName, '正在更新 ' + pluginName, updateRow],
    ['', 'Retry updating ' + pluginName, '重试更新 ' + pluginName, updateRow],
    ['', 'Review setup for ' + pluginName, '审查 ' + pluginName + ' 的设置', autoRow],
    ['', 'Update Settings', 'Update Settings'],
  ].map(([id, en, zh, parent]) => [makeEl('button', { parent, attrs: { 'data-testid': id, 'aria-label': en } }), en, zh]);
  const toggle = makeEl('button', { attrs: { 'data-testid': 'plugin-auto-updates-toggle' } });
  const assertive = makeEl('div', { selectors: ['#a11y-live-announcer-assertive'] });
  const updateTexts = [
    [makeEl('div', { selectors: ['[role="tooltip"]'] }), '2 plugin updates available', '有 2 项插件更新可用'],
    [makeEl('div', { attrs: { 'data-testid': 'plugin-updates-popover' } }), '1 update available', '有 1 项更新可用'],
    [toggle, '1 auto-updated', '已自动更新 1 个'],
    [toggle, '5 auto-updated · 2 need setup', '已自动更新 5 个 · 2 个需要设置'],
    [polite, 'Updated 1 plugin', '已更新 1 个插件'],
    [polite, 'Updated 3 plugins; 1 paused to review changes', '已更新 3 个插件，1 个已暂停，等待审查更改'],
    [polite, 'Setup required to finish updating 2 plugins', '有 2 个插件需要设置才能完成更新'],
    [polite, 'Setup required to finish updating ' + pluginName, '需要设置才能完成对 ' + pluginName + ' 的更新'],
    [polite, 'Updated ' + pluginName + '; paused to review changes', '已更新 ' + pluginName + '，已暂停，等待审查更改'],
    [assertive, '2 updates failed: ' + pluginName, '2 项更新失败：' + pluginName],
    [assertive, 'Updated 2 of 3, 1 failed: Read\u00a0', '已更新 2/3，1 项失败：Read\u00a0'],
    [makeEl('div'), '2 updates available', '2 updates available'],
  ].map(([el, en, zh]) => [makeText(el, en), en, zh]);

  ctx.hooks.applyChinese(false);

  for (const [el, , zh] of updateLabels) assert.equal(el.getAttribute('aria-label'), zh);
  for (const [node, , zh] of updateTexts) assert.equal(node.nodeValue, zh);
  assert.equal(hydrogenLabel.nodeValue, 'Gemini Hydrogen');
  assert.equal(infoIcon.getAttribute('aria-label'), 'Helium 的前代模型，兼顾速度与效率');
  assert.equal(infoIcon.getAttribute('aria-describedby'), 'hydrogen-tip');
  assert.equal(tooltipText.nodeValue, infoIcon.getAttribute('aria-label'));
  assert.equal(taskName.nodeValue, 'Preferences');
  assert.equal(taskOpen.getAttribute('aria-label'), '打开自动化任务详情：Preferences');
  assert.equal(taskInstructions.nodeValue, 'Stop & send');
  assert.equal(queuedText.nodeValue, 'Refresh plan and quota');
  assert.equal(dragPreview.nodeValue, 'Stop & send');
  for (const [el, , zh] of taskActions) assert.equal(el.getAttribute('aria-label'), zh);
  assert.equal(enableButtonText.nodeValue, '启用');
  assert.equal(deviceName.nodeValue, 'Settings');
  assert.equal(deviceStatus.nodeValue, 'Settings · 5 分钟前连接');
  for (const [node, , zh] of days) {
    assert.equal(node.nodeValue, zh);
    assert.equal(node.parentElement.getAttribute('aria-label'), '星期' + zh);
  }
  assert.equal(outsideSchedule.nodeValue, 'T');
  assert.equal(required.nodeValue, '必填');
  assert.equal(permission.nodeValue, '必需');
  assert.equal(setup.nodeValue, '设置 Settings');
  assert.equal(moreRows.nodeValue, '再显示 3 项');
  assert.equal(sameTitle.nodeValue, 'Show 3 More');
  assert.equal(otherButton.nodeValue, 'Show 3 More');
  assert.equal(refreshButton.getAttribute('aria-label'), '刷新方案和配额');
  assert.equal(refreshButton.getAttribute('title'), '刷新方案和配额');
  assert.equal(searchBox.getAttribute('placeholder'), '搜索对话和命令…');
  assert.equal(originalContent.nodeValue, 'Refresh plan and quota');
  moreRows.nodeValue = 'Show 12 More';
  moreRows.__zh_patched = false;
  ctx.hooks.translateNode(moreRows);
  assert.equal(moreRows.nodeValue, '再显示 12 项');

  ariaPairs.forEach(([, expected], idx) => {
    assert.equal(ariaEls[idx].getAttribute('aria-label'), expected);
  });
  assert.equal(pluginShowItem.nodeValue, 'Settings');
  assert.equal(inviteDisplayName.nodeValue, 'Admin');
  assert.equal(inviteByPrefix.nodeValue, '邀请人：@');
  assert.equal(inviteByUser.nodeValue, 'Admin');
  assert.equal(teamAgentName.nodeValue, 'Mode');
  assert.equal(teamAgentIdentity.nodeValue, 'default');
  assert.equal(sendNotice.textContent, '消息现在会立即发送，可在设置中配置。');
  assert.equal(sendNoticeTail.childNodes[0], settingsBtn);
  assert.equal(settingsBtn.onClick, onSettingsClick);
  assert.equal(
    confirmP.textContent,
    '这会将你的 Gemini 5 小时与每周额度 恢复至 100%，所使用的是最快到期的储备重置（Gemini 配额重置，12 月 25 日到期）。之后你将剩余 0 次储备重置。',
  );
  assert.equal(newPillSpan.textContent, '3 个新智能体');
  assert.equal(showAllBtn.textContent, '显示全部 (3)');
  assert.equal(bankedCount.textContent, '次可用');
  assert.equal(bankedRow.textContent, '剩余 2 次');
  assert.equal(effortExtraText.nodeValue, '极高');
  assert.equal(modePillText.nodeValue, 'Gemini 4 Neon · 极高');
  assert.equal(modePill.getAttribute('aria-label'), '更改规划模型，当前：Gemini 4 Neon · 最大');
  assert.equal(politeText.nodeValue, '已加入 Settings\u00a0');
  assert.equal(convoTitle.nodeValue, 'Settings');
  assert.equal(rowStatusH.nodeValue, '22小时');
  assert.equal(rowStatusNow.nodeValue, '刚刚');
  assert.equal(userBodyText.nodeValue, 'Copy Settings');
  assert.equal(userCopyBtn.getAttribute('aria-label'), '复制');
  assert.equal(userRevertBtn.getAttribute('aria-label'), '撤销到此处');
  assert.equal(scrollTable.getAttribute('aria-label'), '可滚动表格');
  assert.equal(tableCellText.nodeValue, 'Settings');

  // 动态 characterData 更新邀请人用户名或读屏公告，不得误翻用户名称
  inviteByUser.nodeValue = 'Default';
  inviteByUser.__zh_patched = false;
  ctx.hooks.translateNode(inviteByUser);
  assert.equal(inviteByUser.nodeValue, 'Default');
  politeText.nodeValue = 'Hidden Admin from sidebar\u00a0';
  politeText.__zh_patched = false;
  ctx.hooks.translateNode(politeText);
  assert.equal(politeText.nodeValue, '已从边栏隐藏 Admin\u00a0');

  // 开启「选项名保留英文」后，Extra / Max 档位恢复英文，说明文字保持中文
  ctx.hooks.setEnglishLabels(true);
  assert.equal(effortExtraText.nodeValue, 'Extra');
  assert.equal(modePillText.nodeValue, 'Gemini 4 Neon · Extra');
  assert.equal(modePill.getAttribute('aria-label'), '更改规划模型，当前：Gemini 4 Neon · Max');
  ctx.hooks.setEnglishLabels(false);
  assert.equal(effortExtraText.nodeValue, '极高');
  assert.equal(modePillText.nodeValue, 'Gemini 4 Neon · 极高');

  // 切回英文时，所有拆分节点与属性 100% 还原原文
  ctx.hooks.setLang('en');
  assert.equal(sendNotice.textContent, 'Messages now send immediately. Configure in settings.');
  assert.equal(
    confirmP.textContent,
    'This will restore your Gemini 5-hour and weekly limits back to 100% using your soonest-expiring banked reset (Gemini quota reset, expires Dec 25). You will have no banked resets remaining afterwards.',
  );
  assert.equal(newPillSpan.textContent, '3 new');
  assert.equal(showAllBtn.textContent, 'Show all (3)');
  assert.equal(bankedCount.textContent, 'available');
  assert.equal(bankedRow.textContent, '2 left');
  assert.equal(rowStatusH.nodeValue, '22h');
  assert.equal(rowStatusNow.nodeValue, 'now');
  assert.equal(userCopyBtn.getAttribute('aria-label'), 'Copy');
  assert.equal(userRevertBtn.getAttribute('aria-label'), 'Undo to this point');
  assert.equal(scrollTable.getAttribute('aria-label'), 'Scrollable table');
  assert.equal(moreRows.nodeValue, 'Show 12 More');
  assert.equal(taskOpen.getAttribute('aria-label'), 'Open Preferences automation details');
  for (const [el, en] of updateLabels) assert.equal(el.getAttribute('aria-label'), en);
  for (const [node, en] of updateTexts) assert.equal(node.nodeValue, en);
  assert.equal(taskName.nodeValue, 'Preferences');
  assert.equal(taskInstructions.nodeValue, 'Stop & send');
  for (const [el, en] of taskActions) assert.equal(el.getAttribute('aria-label'), en);
  assert.equal(enableButtonText.nodeValue, 'Enable');
  assert.equal(deviceStatus.nodeValue, 'Settings · Connected 5 mins ago');
  for (const [node, en] of days) assert.equal(node.nodeValue, en);
  assert.equal(required.nodeValue, 'Required');
  assert.equal(permission.nodeValue, 'Required');
  assert.equal(setup.nodeValue, 'Set up Settings');
  assert.equal(hydrogenLabel.nodeValue, 'Gemini Hydrogen');
  assert.equal(infoIcon.getAttribute('aria-label'), description);
  assert.equal(tooltipText.nodeValue, description);
  assert.equal(refreshButton.getAttribute('aria-label'), 'Refresh plan and quota');
  assert.equal(searchBox.getAttribute('placeholder'), 'Search conversations and commands...');
});

test('2.41.0 / 2.41.1 desktop controls and upload limits preserve dynamic data on repeated translation', () => {
  for (const [input, expected] of [
    ["Refresh plan and quota", "刷新方案和配额"],
    ["Refresh models", "刷新模型"],
    ["Your models and quota now reflect your new plan.", "您的模型和配额现已按新方案更新。"],
    ["Floating chat input", "悬浮对话输入框"],
    ["Show a floating input bar at the bottom when the side panel is maximized.", "侧边栏最大化时，在底部显示悬浮输入栏。"],
    ["Context window indicator", "上下文窗口指示器"],
    ["Show how full the context window is next to the send button. Click it for a breakdown.", "在发送按钮旁显示上下文窗口的占用情况。点击即可查看明细。"],
    ["Too many files to upload", "要上传的文件过多"],
    ["Upload exceeds size limit", "上传内容超过大小上限"],
    ["Folder is nested too deeply", "文件夹嵌套过深"],
    ["Try attaching fewer files at once or splitting large folders into smaller uploads.", "请尝试一次附加更少的文件，或将大型文件夹拆分为多次上传。"],
    ["Use Google Drive for large uploads", "使用 Google Drive 进行大容量上传"],
    ["Set up Google Drive", "配置 Google Drive"],
    ["Sign in to Google Drive", "登录 Google Drive"],
    ["Use @drive", "使用 @drive"],
    ["Put large folders or batches of files in Google Drive, then set up the Google Drive plugin to reference them directly with @drive.", "将大型文件夹或批量文件放入 Google Drive，然后配置 Google Drive 插件，即可通过 @drive 直接引用它们。"],
    ["Put large folders or batches of files in Google Drive, then sign in to your Google Drive account to reference them directly with @drive.", "将大型文件夹或批量文件放入 Google Drive，然后登录您的 Google Drive 账号，即可通过 @drive 直接引用它们。"],
    ["Upload large folders or batches of files to Google Drive, then reference them directly in your prompt with @drive.", "将大型文件夹或批量文件上传到 Google Drive，然后在提示词中通过 @drive 直接引用它们。"],
    ["Search conversations, commands, and settings...", "搜索对话、命令和设置…"],
    ["Search conversations, commands, settings, and code...", "搜索对话、命令、设置和代码…"],
    ["Search conversations and commands...", "搜索对话和命令…"],
    ["Search conversations, commands, and code...", "搜索对话、命令和代码…"],
    ["Exit split", "退出分屏"],
    ["Exit side-by-side mode and restore layout", "退出并排模式并恢复布局"],
    ["Connection lost. Showing the last loaded version while reconnecting…", "连接已断开。正在重新连接，当前显示上次加载的版本…"],
    ["Show in File Explorer", "在文件资源管理器中显示"],
    ["Show in File Manager", "在文件管理器中显示"],
    ["Reveal in Finder", "在“访达”中显示"],
    ["You are now on Google AI Pro", "您的方案现为 Google AI Pro"],
    ["You are now on Refresh plan and quota $&", "您的方案现为 Refresh plan and quota $&"],
    ["This file exceeds the 2.5 MB upload limit.", "此文件超过了 2.5 MB 的上传限制。"],
    ["Combined attachments can't exceed 20 MB per message.", "每条消息的附件总大小不能超过 20 MB。"],
    ["The folder \"docs\" exceeds the 100 MB upload limit.", "文件夹“docs”超过了 100 MB 的上传限制。"],
    ["The folder \"Read $&\" exceeds the 1 file upload limit.", "文件夹“Read $&”超过了 1 个文件的上传限制。"],
    ["The folder \"Refresh plan and quota\" exceeds the 1,000 file upload limit.", "文件夹“Refresh plan and quota”超过了 1,000 个文件的上传限制。"],
    ["The folder \"New Conversation\" is nested deeper than 1 level.", "文件夹“New Conversation”的嵌套深度超过了 1 层。"],
    ["The folder \"Use\" is nested deeper than 10 levels.", "文件夹“Use”的嵌套深度超过了 10 层。"],
    ["You can attach up to 1 file per message.", "每条消息最多可附加 1 个文件。"],
    ["You can attach up to 10 files per message.", "每条消息最多可附加 10 个文件。"],
    ["Direct upload limits: up to 10 files and 20 MB per message, or 1,000 files per folder.", "直接上传限制：每条消息最多 10 个文件，总大小不超过 20 MB，每个文件夹最多 1,000 个文件。"],
  ]) {
    assert.equal(translate(input), expected, input);
    assert.equal(translate(expected), expected, input);
  }
});

test('2.42.0 desktop terminology, permissions, model quotas and remote controls preserve their parameters', () => {
  for (const [input, expected] of [
    ['Request Review', '请求审查'],
    ['This Conversation', '此对话'],
    ['Account', '账号'],
    ['Repository', '代码库'],
    ['Repositories', '代码库'],
    ['Model quota', '模型配额'],
    ['Side question', '侧边提问'],
    ['Max', '最大'],
    ['Plugin', '插件'],
    ['plugin', 'plugin'],
    ['Google Slides', 'Google Slides'],
    ['Preferences', '偏好设置'],
    ['Stop & send', '停止并发送'],
    ['Allow for 1 hour', '允许 1 小时'],
    ['Allow for 30 minutes', '允许 30 分钟'],
    ["  Always allow 'git diff -- Refresh plan and quota $&/10 files'  ", "  始终允许 'git diff -- Refresh plan and quota $&/10 files'  "],
    ['Your plan: Google AI Pro', '您的方案：Google AI Pro'],
    ['Available AI credits: 1,200.5', '可用 AI 点数：1,200.5'],
    ['Your quota for Gemini 4 resets at 14:35.', '您使用 Gemini 4 的配额将于 14:35 重置。'],
    ['Your quota for this model will reset on Dec 19. Switch to another available model to continue.', '您使用此模型的配额将于 Dec 19 重置。请切换到其他可用模型以继续。'],
    ['Your quota for Refresh plan and quota $& has been reached. Switch to another available model to continue.', '您使用 Refresh plan and quota $& 的配额已用完。请切换到其他可用模型以继续。'],
    ["Your plan's baseline quota will refresh on Dec 19.", '您方案的基础配额将于 Dec 19 刷新。'],
    ['Your 5-hour usage limit has been reached. It will refresh on 11:30 PM.', '您已达到 5 小时用量限额。限额将于 11:30 PM 刷新。'],
    ['You need at least 1,250 AI Credits to send messages. To continue using Gemini 4 now, purchase more AI Credits.', '您至少需要 1,250 个 AI 点数才能发送消息。如要立即继续使用 Gemini 4，请购买更多 AI 点数。'],
    ['You need at least 5 AI Credits to send messages. To continue using this model now, purchase more AI Credits.', '您至少需要 5 个 AI 点数才能发送消息。如要立即继续使用此模型，请购买更多 AI 点数。'],
    ['You need more AI Credits to send messages. To continue using 10 files $& now, purchase more AI Credits.', '您需要更多 AI 点数才能发送消息。如要立即继续使用 10 files $&，请购买更多 AI 点数。'],
    ['Pair a new device', '与新设备配对'],
    ['Pairing code expired', '配对码已过期'],
    ['Connected just now', '刚刚连接'],
    ['Connected 1 min ago', '1 分钟前连接'],
    ['Connected 12 hrs ago', '12 小时前连接'],
    ['Remote active (2)', '远程设备已连接（2）'],
    ['2 remote devices connected to this computer.', '2 台远程设备已连接到此计算机。'],
    ['Refresh plan and quota $& connected to this computer.', 'Refresh plan and quota $& 已连接到此计算机。'],
    ['Expires in 09:58', '09:58 后过期'],
    ['Unpairing…', '正在取消配对…'],
    ['Resume environment to load media', '恢复环境以加载媒体'],
    ['Resuming environment to load Settings.png', '正在恢复环境以加载 Settings.png'],
    ['Unable to load image: https://example.test/10 files?q=$&', '未能加载图片：https://example.test/10 files?q=$&'],
    ['Signed by Refresh plan and quota $&', '签名者：Refresh plan and quota $&'],
  ]) {
    assert.equal(translate(input), expected, input);
    assert.equal(translate(expected), expected, input);
  }
});

test('2.42.0 automation names, activity details and quoted prompts survive repeated translation', () => {
  for (const [input, expected] of [
    ['Open automation', '打开自动化任务'],
    ['Started "Refresh plan and quota $&".', '已启动“Refresh plan and quota $&”。'],
    ['Restarted "10 files".', '已重启“10 files”。'],
    ['Failed to start "Settings".', '未能启动“Settings”。'],
    ['Failed to update "Preferences"', '未能更新“Preferences”'],
    ['Failed to save "10 files"', '未能保存“10 files”'],
    ['Deleted "Settings".', '已删除“Settings”。'],
    ['Failed to delete "Settings"', '未能删除“Settings”'],
    ['This project was created for the Settings automation.', '此项目是为自动化任务“Settings”创建的。'],
    ['Review permissions for Settings', '检查 Settings 的权限'],
    ['10 files needs a few details from you before it can run.', '10 files 需要您先提供一些详细信息才能运行。'],
    ['Agents created by $& run in a dedicated project with its own permissions, which you can change anytime in the project settings page. On top of those defaults, $& requests the access below.', '由 $& 创建的智能体会在具有独立权限的专用项目中运行，您随时可以在项目设置页面中更改权限。除这些默认权限外，$& 还请求以下访问权限。'],
    ['Started during “10 files $&”. Show in subagent conversation', '在“10 files $&”期间发起。在子智能体对话中查看'],
    ['Started from “Refresh plan and quota”', '从“Refresh plan and quota”发起'],
    ['Turn 3', '第 3 轮'],
    ['Turn 3 of 10', '第 3 轮（共 10 轮）'],
    ['Step 2 of 5', '第 2 步，共 5 步'],
    ['Working · 2s', '正在处理 · 2 秒'],
    ['Thinking (15s)…', '正在思考（15 秒）…'],
    ['Thinking for 3.5s', '正在思考（3.5 秒）'],
    ['Using computer · Refresh plan and quota $& · Thinking (42s)…', '正在使用电脑 · Refresh plan and quota $& · 正在思考（42 秒）…'],
    ['Using browser · Thinking (10s)…', '正在使用浏览器 · 正在思考（10 秒）…'],
    ['Back 5s (←)', '后退 5 秒 (←)'],
    ['Forward 10s', '前进 10 秒'],
  ]) {
    assert.equal(translate(input), expected, input);
    assert.equal(translate(expected), expected, input);
  }
});

test('each desktop dictionary entry wins over partial matches and survives a second pass', () => {
  for (const group of ['common', 'settings', 'chat-agent', 'marketplace', 'ide']) {
    const file = new URL('../resources/src/dict/' + group + '.json', import.meta.url);
    for (const [en, zh] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) {
      assert.equal(translate(en), zh, en);
      assert.equal(translate(zh), zh, en);
    }
  }
});

test('2.42.0 Gemini Helium announcement preserves the model name and paragraph break', () => {
  const en = 'Introducing Gemini Helium\n\nThe next evolution of Gemini models for efficient, fast tasks.';
  const zh = '全新推出 Gemini Helium\n\n新一代 Gemini 模型，助您快速、高效地完成任务。';
  assert.equal(translate(en), zh);
  assert.equal(translate(zh), zh);
  assert.equal(translate('Gemini Helium'), 'Gemini Helium');
});

test('2.42.0 single-plugin announcements use the full name and preserve unrelated messages', () => {
  const { ctx, makeEl, makeText } = desktopOverlayFixture();
  const name = 'Refresh plan and quota to Read';
  const rows = ['Refresh plan and quota', name].map(label => makeEl('div', {
    attrs: { 'data-plugin-name': label }, selectors: ['[data-testid="plugin-updates-row"][data-plugin-name]'],
  }));
  ctx.document.querySelectorAll = selector => rows.filter(row => row.matches(selector));
  const polite = makeEl('div', { selectors: ['#a11y-live-announcer-polite'] });
  const simple = makeText(polite, 'Updated ' + name);
  const versioned = makeText(polite, 'Updated ' + name + ' to 2.4.1-beta\u00a0');
  const unrelated = makeText(polite, 'Updated yesterday');
  ctx.hooks.applyChinese(true);
  assert.equal(simple.nodeValue, '已更新“' + name + '”');
  assert.equal(versioned.nodeValue, '已将“' + name + '”更新至 2.4.1-beta\u00a0');
  assert.equal(unrelated.nodeValue, 'Updated yesterday');
  ctx.hooks.setLang('en');
  assert.equal(versioned.nodeValue, 'Updated ' + name + ' to 2.4.1-beta\u00a0');
  rows.length = 0;
  ctx.hooks.setLang('zh');
  assert.equal(simple.nodeValue, 'Updated ' + name);
});

test('2.42.0 MCP and voice network failures keep the server name and host intact', () => {
  const name = "Settings $& $' 10 files";
  const prefix = 'Your network blocked voice dictation. Ask your admin to ';
  const zhPrefix = '您的网络阻止了语音输入。请让管理员';
  for (const [en, zh] of [
    ['Added ' + name + ', but it failed to start', '已添加“' + name + '”，但未能启动'],
    ['An MCP server with this URL is already configured: ' + name + '.', '已配置使用此 URL 的 MCP 服务器：' + name + '。'],
    ["Your network's proxy blocked voice dictation. Ask your admin to allow connections to voice.example.org.", '您的网络代理阻止了语音输入。请让管理员允许连接到 voice.example.org。'],
    [prefix + 'allow HTTP/2 to voice.example.org.', zhPrefix + '允许通过 HTTP/2 连接到 voice.example.org。'],
    [prefix + 'allow HTTP/2 to voice.example.org and exempt it from TLS inspection.', zhPrefix + '允许通过 HTTP/2 连接到 voice.example.org，并将该主机排除在 TLS 检查之外。'],
    [prefix + 'exempt voice.example.org from TLS inspection.', zhPrefix + '将 voice.example.org 排除在 TLS 检查之外。'],
  ]) {
    assert.equal(translate(en), zh);
    assert.equal(translate(zh), zh);
  }
});

test('2.42.0 desktop model picker covers the revised Hydrogen description and existing model hints', () => {
  for (const [en, zh] of [
    ['The precursor to Helium for speed and efficiency', 'Helium 的前代模型，兼顾速度与效率'],
    ['For speed and efficiency in execution tasks', '适用于强调速度与效率的执行任务'],
    ['For most deep reasoning and complex problems', '适用于大多数深度推理与复杂问题'],
    ['For your hardest, long-horizon tasks', '适用于最艰难、长周期的任务'],
    ['Offloads routine steps to a faster executor. Same quality, fewer tokens used.', '将常规步骤交由更快的执行器处理。质量不变，消耗的 token 更少。'],
  ]) {
    assert.equal(translate(en), zh);
    assert.equal(translate(zh), zh);
  }
  assert.equal(translate('Gemini Hydrogen'), 'Gemini Hydrogen');
  assert.equal(translate('Gemini Helium'), 'Gemini Helium');
});

test('2.42.0 computer confirmation translates labels and restores late-bound receipt values', () => {
  const { ctx, makeEl, makeText } = desktopOverlayFixture();
  const card = makeEl('div', { attrs: { 'data-testid': 'computer-confirmation-card' } });
  const list = makeEl('dl', { parent: card });
  const labels = ['To', 'In', 'Window', 'Message'].map(s => makeText(makeEl('dt', { parent: list }), s));
  const selectors = [];
  const dd = makeEl('dd', { parent: list, selectors, attrs: { title: 'Settings' } });
  const data = ['Admin', 'Settings', 'Read', '10 files'];
  const values = data.map(s => makeText(makeEl('span', { parent: dd }), s));
  const action = makeText(makeEl('button', { parent: card }), 'Read');
  const unrelated = makeText(makeEl('dt'), 'In');
  ctx.hooks.applyChinese(true);
  assert.deepEqual(labels.map(n => n.nodeValue), ['收件人', '位于', '窗口', '消息']);
  assert.equal(values[2].nodeValue, '读取');
  selectors.push('[data-testid="computer-confirmation-card"] dl dd');
  ctx.hooks.translateNode(card);
  assert.equal(dd.getAttribute('title'), 'Settings');
  assert.deepEqual(values.map(n => n.nodeValue), data);
  assert.equal(action.nodeValue, '读取');
  assert.equal(unrelated.nodeValue, 'In');
  values[2].nodeValue = 'Use';
  ctx.hooks.translateNode(values[2]);
  ctx.hooks.setLang('en');
  assert.equal(labels[0].nodeValue, 'To');
  assert.equal(action.nodeValue, 'Read');
  ctx.hooks.setLang('zh');
  assert.equal(values[2].nodeValue, 'Use');
});

test('2.42.0 plugin update names and their detached tooltips stay intact beside translated controls', () => {
  const { ctx, makeEl, makeText } = desktopOverlayFixture();
  const names = [];
  for (const id of ['plugin-updates-row', 'plugin-auto-updates-row']) {
    const row = makeEl('div', { attrs: { 'data-testid': id, 'data-plugin-name': 'Settings' } });
    const name = makeEl('span', {
      parent: row, attrs: { 'data-tooltip-id': id },
      selectors: ['[data-testid="' + id + '"] span.text-compact.font-normal.text-foreground.truncate'],
    });
    names.push(name);
    makeText(name, 'Settings');
    makeText(makeEl('button', { parent: row }), 'Update');
  }
  const tips = ['shared', 'plugin-updates-row', 'late'].map(id => {
    const tip = makeEl('div', { selectors: ['[role="tooltip"][id]'] });
    tip.id = id;
    return makeText(tip, 'Settings');
  });
  ctx.document.querySelectorAll = selector => names.filter(name => name.matches(selector));
  names[0].setAttribute('aria-describedby', 'other shared last');
  ctx.hooks.applyChinese(true);
  for (const name of names) assert.equal(name.parentElement.textContent, 'Settings更新');
  assert.deepEqual(tips.map(t => t.nodeValue), ['Settings', '设置', '设置']);
  names[1].setAttribute('aria-describedby', 'late');
  ctx.hooks.translateNode(tips[2].parentElement);
  assert.equal(tips[2].nodeValue, 'Settings');
  names[1].setAttribute('aria-describedby', 'later');
  ctx.hooks.translateNode(tips[2].parentElement);
  assert.equal(tips[2].nodeValue, '设置');
  ctx.hooks.setLang('en');
  assert.equal(names[0].parentElement.textContent, 'SettingsUpdate');
  ctx.hooks.setLang('zh');
  assert.equal(names[1].parentElement.textContent, 'Settings更新');
});

