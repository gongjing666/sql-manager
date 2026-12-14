#!/usr/bin/env node
/**
 * 开发/验证用：批量调用宝塔面板插件 API 并校验结果。
 *
 * 用法
 *   node scripts/dev/api-check.mjs --plugin sql_manager --methods ping,get_env,get_overview
 *   node scripts/dev/api-check.mjs --plugin php_manager --methods ping,get_env,versions \
 *        --expect ping:data.pong=true --json /tmp/api-check.json
 *
 * 特性
 *   - 自动读取 /tmp/bt-panel-cookie.json（panel-session.py 生成），带上面板会话 Cookie
 *   - 若会话里存在 CSRF token（http_token 字段或面板 session 文件里的 request_token_head），
 *     自动附带 x-http-token 头
 *   - 固定请求 POST /plugin?action=a&name=<plugin>&s=<method>
 *   - 每个方法输出 HTTP 码、耗时、data 顶层键、断言结果；有失败时退出码非 0
 *   - --json 输出完整证据文件，便于复核
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const EXIT_OK = 0;
const EXIT_FAIL = 1;
const EXIT_ENV = 2;
const DEFAULT_BASE = 'http://127.0.0.1:2233';
const DEFAULT_COOKIE = '/tmp/bt-panel-cookie.json';
const DEFAULT_PLUGIN = 'sql_manager';
const DEFAULT_TIMEOUT = 30000;
const DEFAULT_MAX_RESPONSE_KB = 2048;

function usage() {
  console.log(`宝塔插件 API 批量校验

用法：
  node scripts/dev/api-check.mjs --plugin <插件名> --methods <m1,m2,...> [选项]

必填（有默认值）：
  --plugin <name>         插件名，如 sql_manager / php_manager（默认 ${DEFAULT_PLUGIN}）
  --methods <list>        逗号分隔的方法名（默认 ping）

选项：
  --base <url>            面板地址（默认取会话文件里的 base，否则 ${DEFAULT_BASE}）
  --cookie <file>         会话 cookie JSON（默认 ${DEFAULT_COOKIE}）
  --token <token>         手动指定 x-http-token（默认自动探测）
  --param k=v             附加表单参数，可重复；对所有方法生效
  --params <json>         附加表单参数（JSON 对象）
  --expect <m>:<path>=<v> 额外断言，可重复。例：--expect ping:data.pong=true
  --json <file>           输出 JSON 证据文件
  --timeout <ms>          单个请求超时（默认 ${DEFAULT_TIMEOUT}）
  --max-response-kb <n>   证据文件里单个响应最大保留 KB（默认 ${DEFAULT_MAX_RESPONSE_KB}）
  -h, --help              显示本帮助

退出码：
  0  所有方法通过
  1  有方法失败（status=false / HTTP 非 200 / 断言失败）
  2  环境或参数错误（会话文件缺失、面板不可达、用法错误）

示例：
  node scripts/dev/api-check.mjs --plugin php_manager --methods ping,get_env,versions
  node scripts/dev/api-check.mjs --plugin sql_manager --methods ping,get_env \
       --expect ping:data.pong=true --json /tmp/sql-manager-api.json
`);
}

function die(message, code = EXIT_ENV) {
  console.error('[错误] ' + message);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = {
    plugin: DEFAULT_PLUGIN,
    methods: ['ping'],
    base: null,
    cookie: DEFAULT_COOKIE,
    token: null,
    params: {},
    expects: [],
    json: null,
    timeout: DEFAULT_TIMEOUT,
    maxResponseKb: DEFAULT_MAX_RESPONSE_KB,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const needValue = (name) => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) die(`${name} 缺少参数值`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '--plugin':
        opts.plugin = needValue(arg);
        break;
      case '--methods':
        opts.methods = needValue(arg).split(',').map((item) => item.trim()).filter(Boolean);
        break;
      case '--base':
        opts.base = needValue(arg);
        break;
      case '--cookie':
        opts.cookie = needValue(arg);
        break;
      case '--token':
        opts.token = needValue(arg);
        break;
      case '--param': {
        const raw = needValue(arg);
        const index = raw.indexOf('=');
        if (index <= 0) die(`--param 格式应为 k=v，收到：${raw}`);
        opts.params[raw.slice(0, index)] = raw.slice(index + 1);
        break;
      }
      case '--params': {
        let parsed;
        try {
          parsed = JSON.parse(needValue(arg));
        } catch (error) {
          die(`--params 不是合法 JSON：${error.message}`);
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          die('--params 必须是 JSON 对象');
        }
        Object.assign(opts.params, parsed);
        break;
      }
      case '--expect':
        opts.expects.push(needValue(arg));
        break;
      case '--json':
        opts.json = needValue(arg);
        break;
      case '--timeout':
        opts.timeout = Number(needValue(arg));
        if (!Number.isFinite(opts.timeout) || opts.timeout <= 0) die('--timeout 必须是正数毫秒');
        break;
      case '--max-response-kb':
        opts.maxResponseKb = Number(needValue(arg));
        if (!Number.isFinite(opts.maxResponseKb) || opts.maxResponseKb <= 0) die('--max-response-kb 必须是正数');
        break;
      case '-h':
      case '--help':
        opts.help = true;
        break;
      default:
        die(`未知参数：${arg}（--help 查看用法）`);
    }
  }
  if (opts.help) return opts;
  if (!opts.plugin.trim()) die('--plugin 不能为空');
  if (!opts.methods.length) die('--methods 不能为空');
  return opts;
}

function loadCookie(file) {
  if (!fs.existsSync(file)) {
    die(`未找到会话文件：${file}\n       请先运行：python3 scripts/dev/panel-session.py`);
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    die(`会话文件不是合法 JSON：${file}（${error.message}）`);
  }
  if (!data || !data.name || !data.value) {
    die(`会话文件缺少 name/value 字段：${file}，请重新运行 panel-session.py`);
  }
  return data;
}

function resolveToken(opts, cookie) {
  if (opts.token) return { token: opts.token, source: '命令行 --token' };
  for (const key of ['http_token', 'request_token', 'token', 'x_http_token']) {
    if (cookie[key]) return { token: String(cookie[key]), source: `会话文件字段 ${key}` };
  }
  const fromSession = readTokenFromPanelSession(cookie);
  if (fromSession) return { token: fromSession, source: '面板 session 文件 request_token_head' };
  return { token: null, source: '无（普通会话不启用 CSRF）' };
}

/** 从面板 Flask-Session 文件里读 request_token_head（仅本机 root 开发环境）。 */
function readTokenFromPanelSession(cookie) {
  if (!cookie.session_file || !cookie.session_id || !fs.existsSync(cookie.session_file)) return null;
  const panel = cookie.panel || '/www/server/panel';
  const panelPython = path.join(panel, 'pyenv', 'bin', 'python3');
  const python = fs.existsSync(panelPython) ? panelPython : 'python3';
  const script = [
    'import sys',
    'panel, sid = sys.argv[1], sys.argv[2]',
    'sys.path.insert(0, panel + "/class")',
    'from cachelib.file import FileSystemCache',
    'cache = FileSystemCache(panel + "/data/session", threshold=1000, mode=0o600)',
    'data = cache.get("BT_:" + sid) or {}',
    'print(data.get("request_token_head", "") if isinstance(data, dict) else "")',
  ].join('\n');
  const result = spawnSync(python, ['-c', script, panel, cookie.session_id], {
    encoding: 'utf8',
    timeout: 8000,
  });
  if (result.status !== 0) return null;
  const token = (result.stdout || '').trim();
  return token || null;
}

/** 解析 --expect <method>:<jsonpath>=<value>。 */
function parseExpectations(rawList) {
  const map = new Map();
  for (const raw of rawList) {
    const colon = raw.indexOf(':');
    if (colon <= 0) die(`--expect 格式应为 <method>:<jsonpath>=<value>，收到：${raw}`);
    const method = raw.slice(0, colon).trim();
    const rest = raw.slice(colon + 1);
    const equals = rest.indexOf('=');
    if (equals <= 0) die(`--expect 缺少 "=值"：${raw}`);
    const jsonPath = rest.slice(0, equals).trim();
    const expectedRaw = rest.slice(equals + 1);
    if (!method || !jsonPath) die(`--expect 方法名或 JSONPath 为空：${raw}`);
    if (!map.has(method)) map.set(method, []);
    map.get(method).push({ raw, path: jsonPath, expectedRaw, expected: parseExpected(expectedRaw) });
  }
  return map;
}

function parseExpected(raw) {
  const text = String(raw).trim();
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null') return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) return Number(text);
  if ((text.startsWith('{') && text.endsWith('}'))
    || (text.startsWith('[') && text.endsWith(']'))
    || (text.startsWith('"') && text.endsWith('"'))) {
    try {
      return JSON.parse(text);
    } catch {
      // 按普通字符串处理
    }
  }
  return text;
}

function formatValue(value) {
  if (value === undefined) return '<未定义>';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function valueMatches(actual, expected) {
  if (typeof expected === 'number' && typeof actual === 'string'
    && actual.trim() !== '' && !Number.isNaN(Number(actual))) {
    return Number(actual) === expected;
  }
  if (typeof actual === 'number' && typeof expected === 'string'
    && expected.trim() !== '' && !Number.isNaN(Number(expected))) {
    return actual === Number(expected);
  }
  if (actual && typeof actual === 'object' && expected && typeof expected === 'object') {
    return JSON.stringify(actual) === JSON.stringify(expected);
  }
  return actual === expected || String(actual) === String(expected);
}

/** 解析 data.versions[0].v 这类路径。 */
function splitPath(expression) {
  const tokens = [];
  let index = 0;
  while (index < expression.length) {
    const char = expression[index];
    if (char === '.') {
      index += 1;
      continue;
    }
    if (char === '[') {
      const end = expression.indexOf(']', index);
      if (end < 0) throw new Error(`JSONPath 缺少 "]"：${expression}`);
      let key = expression.slice(index + 1, end).trim();
      if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
        key = key.slice(1, -1);
      } else if (/^\d+$/.test(key)) {
        key = Number(key);
      }
      tokens.push(key);
      index = end + 1;
      continue;
    }
    let end = index;
    while (end < expression.length && expression[end] !== '.' && expression[end] !== '[') end += 1;
    const key = expression.slice(index, end).trim();
    if (key) tokens.push(key);
    index = end;
  }
  return tokens;
}

function getPath(object, expression) {
  let current = object;
  let tokens;
  try {
    tokens = splitPath(expression);
  } catch (error) {
    return { found: false, value: undefined, error: error.message };
  }
  for (const token of tokens) {
    if (current === null || current === undefined) return { found: false, value: undefined };
    if (typeof token === 'number') {
      if (!Array.isArray(current) || token < 0 || token >= current.length) {
        return { found: false, value: undefined };
      }
      current = current[token];
    } else {
      if (typeof current !== 'object' || !(token in current)) return { found: false, value: undefined };
      current = current[token];
    }
  }
  return { found: true, value: current };
}

function dataKeysOf(json) {
  if (!json || typeof json !== 'object') return '-';
  const data = json.data;
  if (Array.isArray(data)) return `[数组 ${data.length}]`;
  if (data && typeof data === 'object') {
    const keys = Object.keys(data);
    if (!keys.length) return '(空对象)';
    return keys.slice(0, 10).join(',') + (keys.length > 10 ? `…(共 ${keys.length})` : '');
  }
  if (data === undefined) return '(无 data)';
  return `(${typeof data})`;
}

function hintFor(result) {
  if (result.fetchError) return '面板不可达或请求超时：检查 --base 与面板进程';
  if (result.http === 403) return 'HTTP 403：会话权限/CSRF 被拒';
  if (result.http === 404) return 'HTTP 404：路由不存在（检查 --base、安全入口、插件名）';
  if (result.parseError) return '响应不是 JSON：可能被重定向到登录页';
  const message = String(result.message || '');
  if (result.json && result.json.status === false) {
    if (message.includes('入口文件不存在') || message.includes('插件入口') || message.includes('does not exist')) {
      return '插件未安装或入口文件缺失';
    }
    if (message.includes('INIT_CSRF_ERR')) return '需要 x-http-token：用 --token 提供，或重新生成会话';
    if (message.includes('登录') || message.includes('会话') || message.includes('login')) {
      return '会话可能已过期：重新运行 panel-session.py';
    }
    return '插件返回 status=false';
  }
  return '';
}

async function callAndCheck({ base, plugin, method, params, cookie, token, expects, timeout }) {
  const url = `${base}/plugin?action=a&name=${encodeURIComponent(plugin)}&s=${encodeURIComponent(method)}`;
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) body.append(key, String(value));
  const headers = {
    Cookie: `${cookie.name}=${cookie.value}`,
    Accept: 'application/json',
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (token) headers['x-http-token'] = token;

  const started = performance.now();
  let http = null;
  let text = '';
  let fetchError = null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { method: 'POST', headers, body: body.toString(), signal: controller.signal });
    http = response.status;
    text = await response.text();
  } catch (error) {
    if (error.name === 'AbortError') {
      fetchError = `请求超时（${timeout} ms）`;
    } else {
      const cause = error.cause && error.cause.message ? error.cause.message : error.message;
      fetchError = `请求失败：${cause}`;
    }
  } finally {
    clearTimeout(timer);
  }
  const elapsedMs = Math.round(performance.now() - started);

  let json = null;
  let parseError = null;
  if (!fetchError && text) {
    try {
      json = JSON.parse(text);
    } catch {
      parseError = `响应不是合法 JSON（HTTP ${http}，前 160 字）：${text.slice(0, 160)}`;
    }
  } else if (!fetchError && !text) {
    parseError = `响应为空（HTTP ${http}）`;
  }

  const assertions = [];
  if (expects && expects.length) {
    for (const expectation of expects) {
      const got = json ? getPath(json, expectation.path) : { found: false, value: undefined };
      const pass = got.found && valueMatches(got.value, expectation.expected);
      assertions.push({
        path: expectation.path,
        expected: expectation.expectedRaw,
        actual: got.found ? formatValue(got.value) : '<路径不存在>',
        pass,
      });
    }
  }

  const jsonOk = Boolean(json) && json.status === true;
  const ok = http === 200 && !fetchError && !parseError && jsonOk && assertions.every((item) => item.pass);
  const message = json && json.msg !== undefined ? String(json.msg) : '';
  const result = {
    method,
    url,
    http,
    elapsed_ms: elapsedMs,
    ok,
    fetchError,
    parseError,
    status: json ? json.status : null,
    message,
    data_keys: dataKeysOf(json),
    assertions,
    json,
    raw_text: text,
    hint: '',
  };
  result.hint = hintFor(result);
  return result;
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
  const gap = width - displayWidth(value);
  return value + ' '.repeat(Math.max(0, gap));
}

function printTable(headers, rows) {
  const limits = [18, 7, 11, 7, 6, 34, 12, 42];
  const table = [headers, ...rows].map((row) => row.map((cell, index) => truncateDisplay(cell, limits[index] || 40)));
  const widths = headers.map((_, index) => Math.max(...table.map((row) => displayWidth(row[index]))));
  const line = (row) => row.map((cell, index) => padDisplay(cell, widths[index])).join('  ');
  console.log(line(table[0]));
  console.log(widths.map((width) => '-'.repeat(width)).join('  '));
  for (const row of table.slice(1)) console.log(line(row));
}

function summarize(results) {
  const passed = results.filter((item) => item.ok).length;
  return { total: results.length, passed, failed: results.length - passed };
}

function printFailures(results) {
  const failures = results.filter((item) => !item.ok);
  if (!failures.length) return;
  console.log('\n失败详情：');
  for (const item of failures) {
    console.log(`  [${item.method}] HTTP ${item.http ?? '-'}  耗时 ${item.elapsed_ms} ms`);
    if (item.fetchError) console.log(`    - ${item.fetchError}`);
    if (item.parseError) console.log(`    - ${item.parseError}`);
    if (item.json && item.json.status === false) {
      console.log(`    - status=false，msg=${item.message || '(空)'}`);
    }
    for (const assertion of item.assertions.filter((entry) => !entry.pass)) {
      console.log(`    - 断言失败：${assertion.path} 期望=${assertion.expected} 实际=${assertion.actual}`);
    }
    if (item.hint) console.log(`    - 提示：${item.hint}`);
  }
}

function writeEvidence(file, evidence) {
  const target = path.resolve(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = target + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(evidence, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, target);
  return target;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    usage();
    return EXIT_OK;
  }
  const cookie = loadCookie(opts.cookie);
  const base = (opts.base || cookie.base || DEFAULT_BASE).replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) die(`--base 必须是 http(s):// 地址，收到：${base}`);
  const tokenInfo = resolveToken(opts, cookie);
  const expectations = parseExpectations(opts.expects);

  console.log('宝塔插件 API 校验');
  console.log(`  面板    : ${base}`);
  console.log(`  插件    : ${opts.plugin}`);
  console.log(`  会话    : ${path.resolve(opts.cookie)}`);
  console.log(`  CSRF    : ${tokenInfo.source}`);
  console.log(`  方法    : ${opts.methods.join(', ')}`);
  if (Object.keys(opts.params).length) {
    console.log(`  参数    : ${JSON.stringify(opts.params)}`);
  }
  console.log('');

  const results = [];
  for (const method of opts.methods) {
    results.push(await callAndCheck({
      base,
      plugin: opts.plugin,
      method,
      params: opts.params,
      cookie,
      token: tokenInfo.token,
      expects: expectations.get(method) || [],
      timeout: opts.timeout,
    }));
  }

  const rows = results.map((item) => {
    const assertionText = item.assertions.length
      ? `${item.assertions.filter((entry) => entry.pass).length}/${item.assertions.length}`
      : '-';
    return [
      item.method,
      item.http === null ? '-' : String(item.http),
      String(item.elapsed_ms),
      item.status === null ? '-' : String(item.status),
      item.ok ? 'OK' : 'FAIL',
      item.data_keys,
      assertionText,
      item.ok ? (item.hint || '-') : (item.hint || item.message || item.fetchError || item.parseError || '-'),
    ];
  });
  printTable(['方法', 'HTTP', '耗时ms', 'status', '结果', 'data 顶层键', '断言', '说明'], rows);

  const summary = summarize(results);
  const exitCode = summary.failed === 0
    ? EXIT_OK
    : (results.every((item) => item.fetchError) ? EXIT_ENV : EXIT_FAIL);

  printFailures(results);
  console.log(`\n汇总：${summary.passed}/${summary.total} 方法通过，${summary.failed} 失败，退出码 ${exitCode}。`);

  if (opts.json) {
    const maxBytes = opts.maxResponseKb * 1024;
    const evidence = {
      tool: 'scripts/dev/api-check.mjs',
      generated_at: new Date().toISOString(),
      base,
      plugin: opts.plugin,
      cookie_file: path.resolve(opts.cookie),
      token_source: tokenInfo.source,
      params: opts.params,
      summary: { ...summary, exit_code: exitCode },
      results: results.map((item) => {
        const raw = item.raw_text || '';
        let response;
        if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
          response = { __truncated: true, bytes: Buffer.byteLength(raw, 'utf8'), preview: raw.slice(0, maxBytes) };
        } else {
          response = item.json !== null ? item.json : raw;
        }
        return {
          method: item.method,
          url: item.url,
          http: item.http,
          elapsed_ms: item.elapsed_ms,
          ok: item.ok,
          status: item.status,
          message: item.message,
          data_keys: item.data_keys,
          assertions: item.assertions,
          error: item.fetchError || item.parseError || null,
          hint: item.hint || null,
          response_size_bytes: Buffer.byteLength(raw, 'utf8'),
          response,
        };
      }),
    };
    const written = writeEvidence(opts.json, evidence);
    console.log(`JSON 证据：${written}`);
  }

  return exitCode;
}

const code = await main();
process.exitCode = code;
