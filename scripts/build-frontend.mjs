#!/usr/bin/env node
/**
 * 构建 sql_manager 单文件前端。
 *
 * 事实来源：sql_manager/static/{app.css,charts.js,app.js} + static/index.template.html
 * 产物：sql_manager/index.html（自包含，面板直接加载，无外部静态资源）
 *
 * 用法：
 *   node scripts/build-frontend.mjs                  # 用 info.json 的 versions 构建
 *   node scripts/build-frontend.mjs --version 1.2.3   # 覆盖版本（一般不用）
 *
 * 注入内容：
 *   - <meta name="sm-version" content="<version>">
 *   - window.__SM_BUILD__ = { version, hash, built_at }
 *     version 取 info.json.versions；hash 为源文件内容哈希，便于排查缓存不一致。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = path.join(ROOT, 'sql_manager');
const STATIC = path.join(PLUGIN, 'static');
const PLACEHOLDERS = ['__SM_VERSION__', '__SM_STYLE__', '__SM_BOOT__', '__SM_CHARTS__', '__SM_APP__'];

function fail(msg) {
  console.error('[build-frontend] ' + msg);
  process.exit(1);
}

const argv = process.argv.slice(2);
let versionOverride = null;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--version') versionOverride = argv[++i];
}

function readInfoVersion() {
  const file = path.join(PLUGIN, 'info.json');
  if (!fs.existsSync(file)) return null;
  try {
    const info = JSON.parse(fs.readFileSync(file, 'utf8'));
    return String(info.versions || '').trim() || null;
  } catch (err) {
    fail('info.json 解析失败：' + err.message);
  }
}

const version = versionOverride || readInfoVersion();
if (!version) fail('缺少版本号：info.json 无 versions 字段，且未传 --version');

function readSource(name, required) {
  const file = path.join(STATIC, name);
  if (!fs.existsSync(file)) {
    if (required) fail('缺少源文件: ' + file);
    return '';
  }
  return fs.readFileSync(file, 'utf8').replace(/\s+$/, '');
}

const template = readSource('index.template.html', true);
const css = readSource('app.css', true);
const charts = readSource('charts.js', true);
const app = readSource('app.js', true);

if (!/<div id=\"sm-root\"/.test(template)) fail('模板缺少 #sm-root 根节点');
if (css.indexOf('#sm-root') === -1) fail('app.css 没有 #sm-root 作用域');

const hash = crypto
  .createHash('sha256')
  .update(version + '\0')
  .update(template + '\0')
  .update(css + '\0')
  .update(charts + '\0')
  .update(app)
  .digest('hex')
  .slice(0, 12);

const build = { version, hash, built_at: new Date().toISOString() };
const boot =
  '<script>\nwindow.__SM_BUILD__ = ' +
  JSON.stringify(build).replace(/</g, '\\u003c') +
  ';\n</script>';

const scriptTag = (source) => '<script>\n' + source + '\n</script>';

// 用函数形式替换，避免源码里的 $&、$' 被 String.replace 当成替换模式。
let out = template
  .replace('__SM_VERSION__', () => version)
  .replace('<!-- __SM_STYLE__ -->', () => '<style>\n' + css + '\n</style>')
  .replace('<!-- __SM_BOOT__ -->', () => boot)
  .replace('<!-- __SM_CHARTS__ -->', () => scriptTag(charts))
  .replace('<!-- __SM_APP__ -->', () => scriptTag(app));

const left = PLACEHOLDERS.filter((key) => out.includes(key));
if (left.length) fail('模板中仍有未替换的占位符: ' + left.join(','));
if (out.indexOf('window.__SM_BUILD__') === -1) fail('构建信息注入失败');

out = out.replace(/\s+$/, '') + '\n';
const target = path.join(PLUGIN, 'index.html');
fs.writeFileSync(target, out, 'utf8');

const bytes = Buffer.byteLength(out);
console.log('[build-frontend] sql_manager/index.html ' + version + ' hash=' + hash + ' bytes=' + bytes);
if (bytes < 100 * 1024) {
  console.warn('[build-frontend] 警告：产物小于 100KB，请确认 static 源文件是否完整');
}
