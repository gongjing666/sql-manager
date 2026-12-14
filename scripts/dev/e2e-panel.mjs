#!/usr/bin/env node
/**
 * 开发/验证用：无头浏览器验收 sql_manager 插件。
 *
 * 两种模式：
 *   真实面板：打开首页 -> 点「数据库管理器」卡片 -> 在 frame/注入 DOM 中定位 #sm-root
 *   mock    ：file:// 打开 sql_manager/index.html?mock=1（离线，自包含）
 *
 * 每个页签都会：点击 -> 断言渲染出非空内容 -> 截图 -> 收集 pageerror / console error。
 *
 * 用法：
 *   node scripts/dev/e2e-panel.mjs --tabs
 *   node scripts/dev/e2e-panel.mjs --mock --tabs
 *   node scripts/dev/e2e-panel.mjs --mock --mock-file "/path/php_manager/index.html" \
 *        --root "#pm-root" --tabs all --out /tmp/shots
 *
 * 依赖：playwright-core。复用 /root/dsh-browser-tools/node_modules，不需要 npm install：
 *   NODE_PATH=/root/dsh-browser-tools/node_modules node scripts/dev/e2e-panel.mjs --mock --tabs
 *
 * 退出码：0 全部通过；1 页签/页面错误；2 环境或前置条件错误（缺会话、缺前端、插件未安装等）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const DEFAULT_MOCK_FILE = path.join(REPO_ROOT, 'sql_manager', 'index.html');
const DEFAULT_OUT = path.join(REPO_ROOT, 'docs', 'assets');
const DEFAULT_COOKIE = '/tmp/bt-panel-cookie.json';
const DEFAULT_PANEL = '/www/server/panel';
const DEFAULT_URL = 'http://127.0.0.1:2233';
const DEFAULT_CHROMIUM = process.env.CHROMIUM || '/usr/bin/chromium';

const EXIT_OK = 0;
const EXIT_FAIL = 1;
const EXIT_ENV = 2;

// sql_manager 的 9 个页签契约。id 为主键，aliases 兼容前端实际取值，label 用于文本匹配兜底。
const EXPECTED_TABS = [
  { id: 'overview', label: '概览', aliases: ['overview', 'summary', 'dashboard', 'home'] },
  { id: 'install', label: '安装', aliases: ['install', 'installs', 'version', 'versions', 'setup'] },
  { id: 'service', label: '服务', aliases: ['service', 'services', 'runtime'] },
  { id: 'database', label: '数据库', aliases: ['database', 'databases', 'db', 'dbs'] },
  { id: 'user', label: '用户', aliases: ['user', 'users', 'account', 'accounts'] },
  { id: 'backup', label: '备份', aliases: ['backup', 'backups', 'restore'] },
  { id: 'config', label: '配置', aliases: ['config', 'configuration', 'cnf', 'settings'] },
  { id: 'monitor', label: '监控', aliases: ['monitor', 'monitoring', 'metrics'] },
  { id: 'logs', label: '日志', aliases: ['log', 'logs', 'logging'] },
];

const BENIGN_CONSOLE = [
  /favicon\.ico/i,
  /net::ERR_ABORTED/i,
  /net::ERR_BLOCKED_BY_CLIENT/i,
];

class FatalError extends Error {
  constructor(message, code = EXIT_ENV) {
    super(message);
    this.name = 'FatalError';
    this.code = code;
  }
}

class TestError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TestError';
  }
}

function usage() {
  console.log([
    'sql_manager 无头浏览器验收',
    '',
    '用法：',
    '  node scripts/dev/e2e-panel.mjs --tabs',
    '  node scripts/dev/e2e-panel.mjs --mock --tabs',
    '',
    '模式：',
    '  --mock                   file:// 打开 mock 前端（默认 sql_manager/index.html?mock=1）',
    '  （不加 --mock）          打开真实面板，点插件卡片',
    '',
    '选项：',
    '  --mock-file <file>       mock 模式入口文件（默认 ' + DEFAULT_MOCK_FILE + '）',
    '  --url <base>             面板地址（默认取会话文件 base，否则 ' + DEFAULT_URL + '）',
    '  --admin-path <path>      面板安全入口（默认读取 <panel>/data/admin_path.pl）',
    '  --panel <dir>            面板目录（默认 ' + DEFAULT_PANEL + '）',
    '  --cookie <file>          会话 cookie JSON（默认 ' + DEFAULT_COOKIE + '）',
    '  --plugin <name>          插件名（默认 sql_manager）',
    '  --plugin-title <title>   首页卡片文字（默认 数据库管理器）',
    '  --root <selector>        插件根节点选择器（默认 #sm-root）',
    '  --tabs [expected|all|N]  页签遍历方式：expected=9 个契约页签（默认）；all=全部；N=前 N 个',
    '  --out <dir>              截图目录（默认 docs/assets）',
    '  --json <file>            输出 JSON 验收报告',
    '  --timeout <ms>           单步超时（默认 30000）',
    '  --min-content <n>        页签内容区最少字符数（默认 4，即“非空”）',
    '  --chromium <path>        Chromium 可执行文件（默认 ' + DEFAULT_CHROMIUM + '）',
    '  --allow-console-errors   仅记录 console error，不作为失败（pageerror 仍失败）',
    '  -h, --help               显示本帮助',
    '',
    '退出码：',
    '  0 全部通过；1 页签/页面错误；2 环境或前置条件错误',
    '',
    '示例（用参考插件验证浏览器链路，截图放 /tmp）：',
    '  NODE_PATH=/root/dsh-browser-tools/node_modules node scripts/dev/e2e-panel.mjs \\',
    '    --mock --mock-file "/root/DSH/BT/PHP Manager/php_manager/index.html" \\',
    '    --root "#pm-root" --tabs all --out /tmp/sm-e2e',
  ].join('\n'));
}

function parseArgs(argv) {
  const opts = {
    mock: false,
    mockFile: null,
    url: null,
    adminPath: null,
    panel: DEFAULT_PANEL,
    cookie: DEFAULT_COOKIE,
    plugin: 'sql_manager',
    pluginTitle: '数据库管理器',
    root: '#sm-root',
    tabs: 'expected',
    out: DEFAULT_OUT,
    json: null,
    timeout: 30000,
    minContent: 4,
    chromium: DEFAULT_CHROMIUM,
    allowConsoleErrors: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const needValue = (name) => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new FatalError(name + ' 缺少参数值', EXIT_ENV);
      i += 1;
      return value;
    };
    switch (arg) {
      case '--mock':
        opts.mock = true;
        break;
      case '--mock-file':
        opts.mockFile = needValue(arg);
        break;
      case '--url':
        opts.url = needValue(arg);
        break;
      case '--admin-path':
        opts.adminPath = needValue(arg);
        break;
      case '--panel':
        opts.panel = needValue(arg);
        break;
      case '--cookie':
        opts.cookie = needValue(arg);
        break;
      case '--plugin':
        opts.plugin = needValue(arg);
        break;
      case '--plugin-title':
        opts.pluginTitle = needValue(arg);
        break;
      case '--root':
        opts.root = needValue(arg);
        break;
      case '--tabs': {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          opts.tabs = next;
          i += 1;
        } else {
          opts.tabs = 'expected';
        }
        break;
      }
      case '--out':
        opts.out = needValue(arg);
        break;
      case '--json':
        opts.json = needValue(arg);
        break;
      case '--timeout':
        opts.timeout = Number(needValue(arg));
        if (!Number.isFinite(opts.timeout) || opts.timeout <= 0) throw new FatalError('--timeout 必须是正数毫秒', EXIT_ENV);
        break;
      case '--min-content':
        opts.minContent = Number(needValue(arg));
        if (!Number.isFinite(opts.minContent) || opts.minContent < 0) throw new FatalError('--min-content 必须是非负数', EXIT_ENV);
        break;
      case '--chromium':
        opts.chromium = needValue(arg);
        break;
      case '--allow-console-errors':
        opts.allowConsoleErrors = true;
        break;
      case '-h':
      case '--help':
        opts.help = true;
        break;
      default:
        throw new FatalError('未知参数：' + arg + '（--help 查看用法）', EXIT_ENV);
    }
  }
  return opts;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadChromium() {
  const require = createRequire(import.meta.url);
  const candidates = [
    process.env.PLAYWRIGHT_CORE_MODULE,
    'playwright-core',
    '/root/dsh-browser-tools/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const mod = require(candidate);
      if (mod && mod.chromium) return mod.chromium;
    } catch (error) {
      // 尝试下一个候选路径
    }
  }
  throw new FatalError(
    '缺少 playwright-core。无需联网安装，复用本机依赖即可：\n' +
    '  NODE_PATH=/root/dsh-browser-tools/node_modules node scripts/dev/e2e-panel.mjs ...\n' +
    '或设置 PLAYWRIGHT_CORE_MODULE=/abs/path/to/node_modules/playwright-core',
    EXIT_ENV,
  );
}

function readCookie(file) {
  if (!fs.existsSync(file)) {
    throw new FatalError('缺少会话文件：' + file + '\n       请先运行：python3 scripts/dev/panel-session.py', EXIT_ENV);
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new FatalError('会话文件不是合法 JSON：' + file + '（' + error.message + '）', EXIT_ENV);
  }
  if (!data || !data.name || !data.value) {
    throw new FatalError('会话文件缺少 name/value：' + file + '，请重新运行 panel-session.py', EXIT_ENV);
  }
  return data;
}

function readAdminPath(panelDir) {
  try {
    const value = fs.readFileSync(path.join(panelDir, 'data', 'admin_path.pl'), 'utf8').trim();
    if (!value) return '';
    return value.startsWith('/') ? value.replace(/\/+$/, '') : '/' + value.replace(/\/+$/, '');
  } catch (error) {
    return '';
  }
}

function buildHomeCandidates(base, adminPath) {
  const candidates = [];
  const add = (url) => {
    if (url && !candidates.includes(url)) candidates.push(url);
  };
  add(base + '/');
  if (adminPath && adminPath !== '/') {
    add(base + adminPath + '/');
    add(base + adminPath);
  }
  return candidates;
}

function fileUrl(file) {
  const url = pathToFileURL(file).href;
  return url + (url.includes('?') ? '&' : '?') + 'mock=1';
}

function sanitizeName(value) {
  return String(value || '')
    .replace(/[^\w.\-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function displayWidth(text) {
  let width = 0;
  for (const char of String(text)) {
    const code = char.codePointAt(0);
    const wide = code >= 0x1100 && (
      code <= 0x115f
      || code === 0x2329 || code === 0x232a
      || (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f)
      || (code >= 0xac00 && code <= 0xd7a3)
      || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0xfe10 && code <= 0xfe19)
      || (code >= 0xfe30 && code <= 0xfe6f)
      || (code >= 0xff00 && code <= 0xff60)
      || (code >= 0xffe0 && code <= 0xffe6)
      || (code >= 0x1f300 && code <= 0x1f64f)
      || (code >= 0x20000 && code <= 0x3fffd)
    );
    width += wide ? 2 : 1;
  }
  return width;
}

function truncateDisplay(text, maxWidth) {
  const value = String(text);
  if (displayWidth(value) <= maxWidth) return value;
  let out = '';
  let width = 0;
  for (const char of value) {
    const charWidth = displayWidth(char);
    if (width + charWidth > maxWidth - 1) break;
    out += char;
    width += charWidth;
  }
  return out + '…';
}

function padDisplay(text, width) {
  const value = String(text);
  return value + ' '.repeat(Math.max(0, width - displayWidth(value)));
}

function printTable(headers, rows) {
  const limits = [16, 6, 10, 8, 30, 52];
  const table = [headers, ...rows].map((row) => row.map((cell, index) => truncateDisplay(cell, limits[index] || 40)));
  const widths = headers.map((_, index) => Math.max(...table.map((row) => displayWidth(row[index]))));
  const render = (row) => row.map((cell, index) => padDisplay(cell, widths[index])).join('  ');
  console.log(render(table[0]));
  console.log(widths.map((width) => '-'.repeat(width)).join('  '));
  for (const row of table.slice(1)) console.log(render(row));
}

function attachDiagnostics(page, diagnostics, getCurrentTab) {
  const seen = new Set();
  page.on('pageerror', (error) => {
    const message = String(error && error.message ? error.message : error);
    const key = 'pageerror|' + message;
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.pageErrors.push({ tab: getCurrentTab(), message });
  });
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (BENIGN_CONSOLE.some((pattern) => pattern.test(text))) return;
    const location = message.location();
    const url = location && location.url ? location.url : '';
    if (url && /favicon\.ico/i.test(url)) return;
    const key = 'console|' + text + '|' + url + '|' + (location ? location.lineNumber : '');
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.consoleErrors.push({
      tab: getCurrentTab(),
      text,
      url,
      line: location ? location.lineNumber : 0,
    });
  });
}

// 以下 evaluate 函数会被 Playwright 序列化进页面执行，必须自包含。
function rootProbe(selector) {
  const root = document.querySelector(selector);
  if (!root) return false;
  const rect = root.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0 || (root.innerText || '').length > 0;
}

function readBuildInPage() {
  const meta = document.querySelector('meta[name="sm-version"], meta[name="pm-version"]');
  return {
    title: document.title,
    metaVersion: meta ? meta.getAttribute('content') : '',
    build: window.__SM_BUILD__ || window.__PM_BUILD__ || null,
  };
}

function discoverTabsInPage(rootSelector) {
  const root = document.querySelector(rootSelector);
  if (!root) return { ok: false, reason: '未找到根节点 ' + rootSelector, tabs: [] };
  const visible = (el) => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  };
  const clean = (text) => (text || '').replace(/\s+/g, ' ').trim();
  const selectors = ['[data-tab]', '[role="tab"]', 'nav a', 'nav button', '.tabs a', '.tabs button', '.tab', '.tab-item'];
  let elements = [];
  let kind = 'none';
  for (const selector of selectors) {
    const found = Array.from(root.querySelectorAll(selector)).filter(visible);
    if (found.length) {
      elements = found;
      kind = selector;
      break;
    }
  }
  if (!elements.length) return { ok: true, tabs: [], kind, rootTextLen: (root.innerText || '').length };
  // 只保留最外层页签：同一 tablist 容器内的元素
  const tablistSelector = '[role="tablist"], nav, .tabs, .tab-nav, .tabs-nav';
  const firstList = elements[0].closest(tablistSelector);
  if (firstList) {
    elements = elements.filter((el) => el.closest(tablistSelector) === firstList);
  }
  const seen = new Set();
  const tabs = [];
  for (const el of elements) {
    const dataTab = el.getAttribute('data-tab');
    const role = el.getAttribute('role');
    const label = clean(el.innerText || el.textContent || '');
    const id = dataTab || (role === 'tab' && el.id ? el.id : label);
    const key = dataTab || label || id;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const tag = 't' + tabs.length;
    el.setAttribute('data-sm-e2e-tab', tag);
    tabs.push({ tag, id, label, key, index: tabs.length, selector: kind });
  }
  // 页面重渲染会丢掉注入的 data-sm-e2e-tab，把定位信息存到 window 上供后续重解析
  window.__SM_E2E_TABS__ = {};
  for (const item of tabs) {
    window.__SM_E2E_TABS__[item.tag] = { id: item.id, index: item.index, selector: item.selector };
  }
  return { ok: true, tabs, kind, rootTextLen: (root.innerText || '').length };
}

function ensureTabTag(input) {
  const rootSelector = input[0];
  const tag = input[1];
  const root = document.querySelector(rootSelector);
  if (!root) return false;
  if (root.querySelector('[data-sm-e2e-tab="' + tag + '"]')) return true;
  const meta = (window.__SM_E2E_TABS__ || {})[tag];
  if (!meta) return false;
  const vis = (el) => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const list = Array.from(root.querySelectorAll(meta.selector || '[data-tab]')).filter(vis);
  const target = list.find((el) => (el.getAttribute('data-tab') || '') === meta.id) || list[meta.index];
  if (!target) return false;
  target.setAttribute('data-sm-e2e-tab', tag);
  return true;
}

function measureContentInPage(input) {
  const rootSelector = input[0];
  const tag = input[1];
  const root = document.querySelector(rootSelector);
  if (!root) return { ok: false, reason: '未找到根节点 ' + rootSelector, contentLen: 0 };
  let tabEl = root.querySelector('[data-sm-e2e-tab="' + tag + '"]');
  if (!tabEl && typeof ensureTabTag === 'function') {
    ensureTabTag([rootSelector, tag]);
    tabEl = root.querySelector('[data-sm-e2e-tab="' + tag + '"]');
  }
  const visible = (el) => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0;
  };
  const textOf = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  const classOf = (el) => {
    if (!el) return '';
    if (typeof el.className === 'string') return el.className;
    return el.getAttribute ? (el.getAttribute('class') || '') : '';
  };
  const isActive = (el) => {
    if (!el) return false;
    if (el.getAttribute('aria-selected') === 'true') return true;
    if (el.getAttribute('data-active') === 'true') return true;
    let node = el;
    for (let depth = 0; depth < 3 && node; depth += 1) {
      if (/(^|[\s_-])(active|selected|current|is-active|on)([\s_-]|$)/i.test(classOf(node))) return true;
      node = node.parentElement;
    }
    return false;
  };
  const describe = (el) => {
    if (!el) return '';
    let text = el.tagName.toLowerCase();
    if (el.id) text += '#' + el.id;
    const firstClass = classOf(el).split(/\s+/).filter(Boolean)[0];
    if (firstClass) text += '.' + firstClass;
    return text;
  };
  // 0) 页签与内容面板的显式关联：aria-controls / href="#id" / data-panel / data-tab-panel / #panel-<id>
  if (tabEl) {
    const tabId = tabEl.getAttribute('data-tab');
    const controls = tabEl.getAttribute('aria-controls');
    const href = tabEl.getAttribute('href');
    const associated = [];
    if (controls) {
      const panel = document.getElementById(controls);
      if (panel) associated.push(panel);
    }
    if (href && href.charAt(0) === '#') {
      const panel = document.getElementById(href.slice(1));
      if (panel) associated.push(panel);
    }
    if (tabId) {
      const safe = (window.CSS && window.CSS.escape)
        ? window.CSS.escape(tabId)
        : tabId.replace(/"/g, '\\"');
      const selectors = ['[data-panel="' + safe + '"]', '[data-tab-panel="' + safe + '"]', '#panel-' + safe];
      for (const selector of selectors) {
        try {
          const panel = root.querySelector(selector);
          if (panel) associated.push(panel);
        } catch (error) {
          // 非法选择器忽略
        }
      }
    }
    if (associated.length) {
      const panel = associated[0];
      const text = visible(panel) ? textOf(panel) : '';
      return {
        ok: true,
        active: isActive(tabEl),
        contentLen: text.length,
        contentText: text.slice(0, 500),
        contentWhy: 'associated-panel',
        contentElement: describe(panel),
        rootTextLen: (root.innerText || '').length,
      };
    }
  }
  let best = null;
  const consider = (el, why) => {
    if (!el || el === root || !visible(el)) return;
    if (tabEl && (el === tabEl || el.contains(tabEl))) return;
    const text = textOf(el);
    if (!text) return;
    if (!best || text.length > best.len) best = { el, len: text.length, text, why };
  };
  // 1) 优先 ARIA/tabpanel 语义
  const panels = Array.from(root.querySelectorAll('[role="tabpanel"], [data-tab-panel], .tab-panel, .tab-pane, .tab-content')).filter(visible);
  for (const panel of panels) consider(panel, 'tabpanel');
  // 2) 通用布局：从页签导航向上找兄弟内容区（侧栏/顶栏布局都适用）
  if (!best && tabEl) {
    const nav = tabEl.closest('[role="tablist"], nav, .tabs, .tab-nav, .tabs-nav') || tabEl.parentElement;
    let node = nav;
    while (node && node !== root) {
      const parent = node.parentElement;
      if (!parent) break;
      for (const sibling of Array.from(parent.children)) {
        if (sibling === node || sibling.contains(node)) continue;
        if (sibling.matches && sibling.matches('[role="tablist"], nav, .tabs, .tab-nav, .tabs-nav')) continue;
        const text = textOf(sibling);
        if (text && visible(sibling)) consider(sibling, 'nav-sibling');
      }
      node = parent;
    }
  }
  // 3) 兜底：用已挂载 DOM 的可见文本，扣除导航文本（避免把 display:none 的隐藏面板算进来）
  if (!best) {
    const rootText = textOf(root);
    const nav = tabEl
      ? (tabEl.closest('[role="tablist"], nav, .tabs, .tab-nav, .tabs-nav') || tabEl.parentElement)
      : null;
    const navText = nav ? textOf(nav) : '';
    let rest = navText ? rootText.split(navText).join(' ') : rootText;
    rest = rest.replace(/\s+/g, ' ').trim();
    if (!rest && tabEl) {
      const tabText = textOf(tabEl);
      rest = rootText.split(tabText).join(' ').replace(/\s+/g, ' ').trim();
    }
    best = { len: rest.length, text: rest, why: 'root-visible-text' };
  }
  return {
    ok: true,
    active: isActive(tabEl),
    contentLen: best ? best.len : 0,
    contentText: best ? best.text.slice(0, 500) : '',
    contentWhy: best ? best.why : '',
    contentElement: best && best.el ? describe(best.el) : '',
    rootTextLen: (root.innerText || '').length,
  };
}

async function waitForRoot(page, rootSelector, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      try {
        const found = await frame.evaluate(rootProbe, rootSelector);
        if (found) return frame;
      } catch (error) {
        // frame 可能正在导航，忽略后重试
      }
    }
    await sleep(500);
  }
  return null;
}

async function waitForTabs(frame, rootSelector, timeout) {
  const deadline = Date.now() + timeout;
  let last = { ok: false, tabs: [], reason: '' };
  while (Date.now() < deadline) {
    try {
      last = await frame.evaluate(discoverTabsInPage, rootSelector);
    } catch (error) {
      last = { ok: false, tabs: [], reason: error.message };
    }
    if (last && last.ok && last.tabs.length) return last;
    await sleep(300);
  }
  return last;
}

async function waitForContent(context) {
  const frame = context.frame;
  const root = context.root;
  const tag = context.tag;
  const before = context.before;
  const opts = context.opts;
  const allowUnchanged = context.allowUnchanged;
  const deadline = Date.now() + Math.min(opts.timeout, 15000);
  let last = null;
  while (Date.now() < deadline) {
    last = await frame.evaluate(measureContentInPage, [root, tag]);
    const changed = !before || !before.ok || before.contentText !== last.contentText;
    if (last && last.ok && last.contentLen >= opts.minContent && (changed || last.active || allowUnchanged)) {
      await sleep(250);
      let settled = null;
      try {
        settled = await frame.evaluate(measureContentInPage, [root, tag]);
      } catch (error) {
        settled = last;
      }
      const finalResult = settled && settled.ok ? settled : last;
      finalResult.changedSinceBefore = changed;
      return finalResult;
    }
    await sleep(200);
  }
  if (last) last.changedSinceBefore = !before || !before.ok || before.contentText !== last.contentText;
  return last;
}

function normalizeId(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function resolveExpectedTargets(discoveredTabs) {
  return EXPECTED_TABS.map((spec) => {
    const aliases = [spec.id].concat(spec.aliases || []).map(normalizeId).filter(Boolean);
    let match = discoveredTabs.find((tab) => aliases.includes(normalizeId(tab.id)));
    if (!match) match = discoveredTabs.find((tab) => tab.label === spec.label);
    if (!match) {
      match = discoveredTabs.find((tab) => tab.label.indexOf(spec.label) >= 0 || spec.label.indexOf(tab.label) >= 0);
    }
    return { spec, tab: match || null };
  });
}

function buildTargets(discoveredTabs, tabsMode) {
  const mode = String(tabsMode || 'expected').trim().toLowerCase();
  if (mode === 'expected') return resolveExpectedTargets(discoveredTabs);
  if (mode === 'all') return discoveredTabs.map((tab) => ({ tab }));
  const count = Number.parseInt(mode, 10);
  if (Number.isFinite(count) && count > 0) return discoveredTabs.slice(0, count).map((tab) => ({ tab }));
  throw new FatalError('--tabs 只能是 expected / all / 正整数，收到：' + tabsMode, EXIT_ENV);
}

async function traverseTabs(context) {
  const page = context.page;
  const frame = context.frame;
  const opts = context.opts;
  const outDir = context.outDir;
  const modeLabel = context.modeLabel;
  const discoveredTabs = context.discoveredTabs;
  const targets = context.targets;
  const setCurrentTab = context.setCurrentTab;
  const records = [];
  for (let index = 0; index < targets.length; index += 1) {
    const target = targets[index];
    const spec = target.spec || null;
    const tab = target.tab || null;
    const label = spec ? spec.label : (tab ? tab.label : 'tab-' + (index + 1));
    const id = spec ? spec.id : (tab && tab.id ? tab.id : 'tab-' + (index + 1));
    setCurrentTab(id + '(' + label + ')');
    const started = Date.now();
    const record = {
      id,
      label,
      ok: false,
      contentLen: 0,
      contentText: '',
      contentWhy: '',
      contentElement: '',
      screenshot: '',
      error: '',
      ms: 0,
    };
    const selector = tab ? '[data-sm-e2e-tab="' + tab.tag + '"]' : opts.root;
    try {
      if (!tab) {
        const available = discoveredTabs.map((item) => item.label || item.id).join(' / ') || '(无)';
        throw new TestError('页签未找到：期望「' + label + '」，在 ' + opts.root +
          ' 内未匹配到 [data-tab]/[role=tab]/nav 控件；现有页签：' + available);
      }
      const isFirst = index === 0;
      await frame.evaluate(ensureTabTag, [opts.root, tab.tag]).catch(() => {});
      const before = await frame.evaluate(measureContentInPage, [opts.root, tab.tag]);
      await frame.evaluate(ensureTabTag, [opts.root, tab.tag]).catch(() => {});
      await frame.locator(selector).first().click({ force: true, timeout: Math.min(opts.timeout, 10000) });
      const after = await waitForContent({
        frame,
        root: opts.root,
        tag: tab.tag,
        before,
        opts,
        allowUnchanged: isFirst,
      });
      record.contentLen = after && after.ok ? after.contentLen : 0;
      record.contentText = after && after.ok ? after.contentText : '';
      record.contentWhy = after && after.ok ? after.contentWhy : '';
      record.contentElement = after && after.ok ? after.contentElement : '';
      if (!after || !after.ok) {
        throw new TestError('页签「' + label + '」内容测量失败：' + ((after && after.reason) || '未返回测量结果'));
      }
      if (after.contentLen < opts.minContent) {
        throw new TestError('页签「' + label + '」内容为空：内容区 ' + after.contentLen +
          ' 字符（要求 ≥ ' + opts.minContent + '），选择器 ' + (after.contentElement || opts.root) +
          '，内容定位方式 ' + (after.contentWhy || '-'));
      }
      if (!after.changedSinceBefore && !after.active && !isFirst) {
        throw new TestError('页签「' + label + '」点击后既未激活也未切换内容（选择器 ' + selector + '）');
      }
      record.ok = true;
    } catch (error) {
      record.error = error instanceof TestError
        ? error.message
        : ('页签「' + label + '」异常（选择器 ' + selector + '）：' + error.message);
    }
    await sleep(250);
    const shotName = modeLabel + '-' + (sanitizeName(id) || ('tab-' + (index + 1))) + '.png';
    const shotPath = path.join(outDir, shotName);
    try {
      await page.screenshot({ path: shotPath, fullPage: false });
      record.screenshot = shotPath;
    } catch (error) {
      record.error = (record.error ? record.error + '；' : '') + '截图失败：' + error.message;
    }
    record.ms = Date.now() - started;
    records.push(record);
    setCurrentTab('页面空闲');
  }
  return records;
}

async function probePlugin(base, cookie, plugin, timeout) {
  const url = base + '/plugin?action=a&name=' + encodeURIComponent(plugin) + '&s=ping';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Cookie: cookie.name + '=' + cookie.value,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: '',
      signal: controller.signal,
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (error) {
      json = null;
    }
    if (json && json.status === true) return { installed: true, message: '插件 API 可用' };
    const message = String((json && json.msg) || '');
    if (message.includes('入口文件不存在')) return { installed: false, message: '插件未安装（面板返回：' + message + '）' };
    return {
      installed: false,
      message: '插件 API 探测失败：HTTP ' + response.status + ' ' + (message || text.slice(0, 100)),
    };
  } catch (error) {
    return { installed: null, message: '插件 API 探测不可达：' + error.message };
  } finally {
    clearTimeout(timer);
  }
}

async function runMock(context) {
  const page = context.page;
  const opts = context.opts;
  const stats = context.stats;
  const outDir = context.outDir;
  const setCurrentTab = context.setCurrentTab;
  const file = path.resolve(opts.mockFile || DEFAULT_MOCK_FILE);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new FatalError(
      'mock 前端入口不存在：' + file + '\n' +
      '       sql_manager 前端可能尚未生成（预期：' + DEFAULT_MOCK_FILE + '）。\n' +
      '       可先用 --mock-file 指向已有前端验证链路，例如：\n' +
      '         NODE_PATH=/root/dsh-browser-tools/node_modules node scripts/dev/e2e-panel.mjs \\\n' +
      '           --mock --mock-file "/root/DSH/BT/PHP Manager/php_manager/index.html" \\\n' +
      '           --root "#pm-root" --tabs all --out /tmp/sm-e2e',
      EXIT_ENV,
    );
  }
  const url = fileUrl(file);
  stats.mode = 'mock';
  stats.target = url;
  stats.mockFile = file;
  setCurrentTab('mock 加载');
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: opts.timeout });
  } catch (error) {
    throw new FatalError('打开 mock 页面失败：' + url + '\n       ' + error.message, EXIT_ENV);
  }
  await sleep(500);
  const frame = await waitForRoot(page, opts.root, Math.min(opts.timeout, 20000));
  if (!frame) {
    throw new FatalError('mock 页面未渲染根节点 ' + opts.root + '（' + file + '）。请检查前端入口与 ?mock=1 支持。', EXIT_FAIL);
  }
  stats.frameUrl = frame.url();
  try {
    stats.build = await frame.evaluate(readBuildInPage);
  } catch (error) {
    stats.build = null;
  }
  await page.screenshot({ path: path.join(outDir, 'mock-loaded.png') });
  const discovery = await waitForTabs(frame, opts.root, Math.min(opts.timeout, 15000));
  stats.discovery = discovery;
  if (!discovery.tabs.length) {
    throw new FatalError('未发现可点击页签：根节点 ' + opts.root +
      ' 内未命中 [data-tab]/[role=tab]/nav 页签控件（frame: ' + frame.url() + '）。', EXIT_FAIL);
  }
  const targets = buildTargets(discovery.tabs, opts.tabs);
  stats.tabs = await traverseTabs({
    page,
    frame,
    opts,
    outDir,
    modeLabel: 'mock',
    discoveredTabs: discovery.tabs,
    targets,
    setCurrentTab,
  });
}

async function runPanel(context) {
  const page = context.page;
  const opts = context.opts;
  const stats = context.stats;
  const outDir = context.outDir;
  const setCurrentTab = context.setCurrentTab;
  const cookie = opts.cookieData;
  const base = opts.base;
  stats.mode = 'panel';
  stats.target = base;
  const adminPath = opts.adminPath !== null ? opts.adminPath : readAdminPath(opts.panel);
  const candidates = buildHomeCandidates(base, adminPath);
  let home = null;
  const tried = [];
  setCurrentTab('首页加载');
  for (const url of candidates) {
    try {
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: opts.timeout });
      const status = response ? response.status() : 0;
      if (status === 200) {
        home = url;
        break;
      }
      tried.push(url + ' -> HTTP ' + status);
    } catch (error) {
      tried.push(url + ' -> ' + String(error.message).split('\n')[0]);
    }
  }
  if (!home) {
    throw new FatalError(
      '面板首页不可访问（会话：' + opts.cookie + '）。\n       ' + tried.join('\n       ') +
      '\n       排查：面板是否启动、--url 是否正确、会话是否过期（重跑 panel-session.py）。',
      EXIT_ENV,
    );
  }
  stats.home = home;
  try {
    await page.waitForSelector('.box-wrapper', { timeout: Math.min(opts.timeout, 15000) });
  } catch (error) {
    const text = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
    throw new FatalError(
      '面板首页已打开但未出现软件卡片（.box-wrapper）。页面文本：' +
      String(text || '').replace(/\s+/g, ' ').slice(0, 200),
      EXIT_ENV,
    );
  }
  await page.screenshot({ path: path.join(outDir, 'panel-home.png') });
  const cards = page.locator('.box-wrapper');
  const count = await cards.count();
  const titles = (await cards.allInnerTexts()).map((item) => item.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const card = page.locator('.box-wrapper', { hasText: opts.pluginTitle }).first();
  if (!(await card.count())) {
    const probe = await probePlugin(base, cookie, opts.plugin, Math.min(opts.timeout, 10000));
    const hint = probe.installed === false
      ? '插件「' + opts.pluginTitle + '」(' + opts.plugin + ') 未安装：' + probe.message
      : '插件 API 可用，但首页软件卡片未显示。可能未通过面板「软件商店」安装，或软件列表缓存未刷新；' +
        '请在面板刷新软件列表/打开一次插件后重试，或用 --plugin-title 指定实际卡片文字。';
    throw new FatalError(
      '首页未找到「' + opts.pluginTitle + '」插件卡片。已显示 ' + count + ' 个软件卡片：' +
      (titles.join(' / ') || '(无)') + '\n       ' + hint,
      EXIT_ENV,
    );
  }
  await card.click({ timeout: opts.timeout });
  setCurrentTab('插件加载');
  const frame = await waitForRoot(page, opts.root, Math.min(opts.timeout, 30000));
  if (!frame) {
    const frames = page.frames().map((item) => item.url());
    throw new FatalError(
      '点击「' + opts.pluginTitle + '」后未找到插件根节点 ' + opts.root + '。\n' +
      '       当前 frames：' + (frames.join(' / ') || '(无)'),
      EXIT_ENV,
    );
  }
  stats.frameUrl = frame.url();
  try {
    stats.build = await frame.evaluate(readBuildInPage);
  } catch (error) {
    stats.build = null;
  }
  await page.screenshot({ path: path.join(outDir, 'panel-opened.png') });
  const discovery = await waitForTabs(frame, opts.root, Math.min(opts.timeout, 15000));
  stats.discovery = discovery;
  if (!discovery.tabs.length) {
    throw new FatalError('未发现可点击页签：根节点 ' + opts.root +
      ' 内未命中 [data-tab]/[role=tab]/nav 页签控件（frame: ' + frame.url() + '）。', EXIT_FAIL);
  }
  const targets = buildTargets(discovery.tabs, opts.tabs);
  stats.tabs = await traverseTabs({
    page,
    frame,
    opts,
    outDir,
    modeLabel: 'panel',
    discoveredTabs: discovery.tabs,
    targets,
    setCurrentTab,
  });
}

function computeExit(stats) {
  if (stats.fatal) return stats.fatalCode || EXIT_ENV;
  if (!stats.tabs.length) return EXIT_FAIL;
  if (stats.tabs.some((item) => !item.ok)) return EXIT_FAIL;
  if (stats.diagnostics.pageErrors.length) return EXIT_FAIL;
  if (stats.diagnostics.consoleErrors.length && !stats.allowConsoleErrors) return EXIT_FAIL;
  return EXIT_OK;
}

function printReport(stats, opts, outDir, exitCode) {
  console.log('');
  console.log('sql_manager 无头浏览器验收');
  console.log('  模式       : ' + (stats.mode === 'mock' ? 'mock（file:// 离线）' : '真实面板'));
  console.log('  目标       : ' + stats.target);
  if (stats.home) console.log('  首页       : ' + stats.home);
  if (stats.frameUrl) console.log('  插件 frame : ' + stats.frameUrl);
  console.log('  根节点     : ' + opts.root);
  if (stats.build) console.log('  构建信息   : ' + JSON.stringify(stats.build));
  if (stats.discovery && stats.discovery.tabs) {
    console.log('  发现页签   : ' + stats.discovery.tabs.length + ' 个（来源选择器 ' + stats.discovery.kind + '）');
  }
  console.log('  截图目录   : ' + outDir);
  if (stats.tabs.length) {
    console.log('');
    const rows = stats.tabs.map((item) => [
      item.id,
      item.ok ? 'OK' : 'FAIL',
      String(item.contentLen),
      String(item.ms),
      item.screenshot ? path.basename(item.screenshot) : '-',
      item.ok ? '-' : item.error,
    ]);
    printTable(['页签', '结果', '内容长度', '耗时ms', '截图', '错误'], rows);
  }
  if (stats.diagnostics.pageErrors.length) {
    console.log('');
    console.log('页面未捕获异常（pageerror）：');
    for (const item of stats.diagnostics.pageErrors.slice(0, 10)) {
      console.log('  [' + item.tab + '] ' + item.message);
    }
    if (stats.diagnostics.pageErrors.length > 10) {
      console.log('  … 其余 ' + (stats.diagnostics.pageErrors.length - 10) + ' 条见 JSON 报告');
    }
  }
  const failedTabs = stats.tabs.filter((item) => !item.ok);
  if (failedTabs.length) {
    console.log('');
    console.log('页签失败详情：');
    for (const item of failedTabs) {
      console.log('  [' + item.id + '(' + item.label + ')] ' + item.error);
    }
  }
  if (stats.diagnostics.consoleErrors.length) {
    console.log('');
    console.log('console error：');
    for (const item of stats.diagnostics.consoleErrors.slice(0, 10)) {
      console.log('  [' + item.tab + '] ' + item.text + (item.url ? '  @ ' + item.url : ''));
    }
    if (stats.diagnostics.consoleErrors.length > 10) {
      console.log('  … 其余 ' + (stats.diagnostics.consoleErrors.length - 10) + ' 条见 JSON 报告');
    }
  }
  if (stats.fatal) {
    console.error('');
    console.error('[失败] ' + stats.fatal);
  }
  const passed = stats.tabs.filter((item) => item.ok).length;
  console.log('');
  console.log('汇总：页签 ' + passed + '/' + stats.tabs.length + ' 通过；pageerror ' +
    stats.diagnostics.pageErrors.length + '；console error ' + stats.diagnostics.consoleErrors.length +
    '；退出码 ' + exitCode + '。');
}

function writeReport(file, stats, opts, exitCode, outDir) {
  const report = {
    tool: 'scripts/dev/e2e-panel.mjs',
    generated_at: new Date().toISOString(),
    mode: stats.mode,
    target: stats.target,
    mock_file: stats.mockFile || null,
    home_url: stats.home || null,
    frame_url: stats.frameUrl || null,
    root_selector: opts.root,
    plugin: opts.plugin,
    plugin_title: opts.pluginTitle,
    screenshot_dir: outDir,
    build: stats.build || null,
    discovered_tabs: stats.discovery && stats.discovery.tabs ? stats.discovery.tabs : [],
    tabs: stats.tabs,
    page_errors: stats.diagnostics.pageErrors,
    console_errors: stats.diagnostics.consoleErrors,
    fatal: stats.fatal || null,
    summary: {
      total: stats.tabs.length,
      passed: stats.tabs.filter((item) => item.ok).length,
      failed: stats.tabs.filter((item) => !item.ok).length,
      page_errors: stats.diagnostics.pageErrors.length,
      console_errors: stats.diagnostics.consoleErrors.length,
      exit_code: exitCode,
    },
  };
  const target = path.resolve(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = target + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(report, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, target);
  return target;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error('[失败] ' + error.message);
    return error.code || EXIT_ENV;
  }
  if (opts.help) {
    usage();
    return EXIT_OK;
  }
  const outDir = path.resolve(opts.out);
  try {
    fs.mkdirSync(outDir, { recursive: true });
  } catch (error) {
    console.error('[失败] 无法创建截图目录：' + outDir + '（' + error.message + '）');
    return EXIT_ENV;
  }

  const stats = {
    mode: opts.mock ? 'mock' : 'panel',
    target: '',
    mockFile: '',
    home: '',
    frameUrl: '',
    build: null,
    discovery: null,
    tabs: [],
    diagnostics: { pageErrors: [], consoleErrors: [] },
    fatal: null,
    fatalCode: 0,
    allowConsoleErrors: opts.allowConsoleErrors,
  };

  let browser = null;
  let page = null;
  try {
    if (!opts.mock) {
      const cookie = readCookie(opts.cookie);
      const base = (opts.url || cookie.base || DEFAULT_URL).replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(base)) throw new FatalError('--url 必须是 http(s):// 地址：' + base, EXIT_ENV);
      opts.cookieData = cookie;
      opts.base = base;
      opts.cookieHost = new URL(base).hostname;
      opts.cookieSecure = base.startsWith('https:');
    }
    const chromium = loadChromium();
    browser = await chromium.launch({
      executablePath: opts.chromium,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
    });
    const context = await browser.newContext({
      viewport: { width: 1600, height: 1000 },
      ignoreHTTPSErrors: true,
    });
    if (!opts.mock) {
      await context.addCookies([{
        name: opts.cookieData.name,
        value: opts.cookieData.value,
        domain: opts.cookieHost,
        path: '/',
        secure: opts.cookieSecure,
      }]);
    }
    page = await context.newPage();
    let currentTab = '启动';
    const setCurrentTab = (value) => {
      currentTab = value;
    };
    attachDiagnostics(page, stats.diagnostics, () => currentTab);
    if (opts.mock) {
      await runMock({ page, opts, stats, outDir, setCurrentTab });
    } else {
      await runPanel({ page, opts, stats, outDir, setCurrentTab });
    }
  } catch (error) {
    stats.fatal = error instanceof FatalError ? error.message : ('未预期错误：' + (error.stack || error.message));
    stats.fatalCode = error instanceof FatalError ? error.code : EXIT_ENV;
    if (page) {
      try {
        await page.screenshot({ path: path.join(outDir, (opts.mock ? 'mock' : 'panel') + '-failure.png') });
      } catch (screenshotError) {
        // 失败截图失败不影响主错误
      }
    }
  } finally {
    if (browser) await browser.close();
  }

  const exitCode = stats.fatal ? stats.fatalCode : computeExit(stats);
  printReport(stats, opts, outDir, exitCode);
  if (opts.json) {
    try {
      const written = writeReport(opts.json, stats, opts, exitCode, outDir);
      console.log('JSON 报告：' + written);
    } catch (error) {
      console.error('[错误] 写 JSON 报告失败：' + error.message);
    }
  }
  return exitCode;
}

const code = await main();
process.exitCode = code;