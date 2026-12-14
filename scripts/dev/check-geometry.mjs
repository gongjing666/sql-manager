import { chromium } from '/root/dsh-browser-tools/node_modules/playwright-core/index.mjs';
import fs from 'node:fs';

const cookie = JSON.parse(fs.readFileSync('/tmp/bt-panel-cookie.json', 'utf8'));
const base = 'http://127.0.0.1:2233';
const sizes = (process.argv[2] || '1024x768,1366x768,1390x903,1440x900,1920x1080').split(',');
const title = process.argv[3] || '数据库管理器';
const outDir = process.argv[4] || '/root/DSH/BT/SQL Manager/docs/assets';
const expectWidth = Number(process.argv[5] || 1200);

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
let fails = 0;
for (const size of sizes) {
  const [w, h] = size.split('x').map(Number);
  const ctx = await browser.newContext({ viewport: { width: w, height: h } });
  await ctx.addCookies([{ name: cookie.name, value: cookie.value, domain: '127.0.0.1', path: '/', httpOnly: true }]);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('.box-wrapper', { timeout: 20000 });
  await page.waitForTimeout(1200);
  await page.locator('.box-wrapper', { hasText: title }).first().click({ timeout: 20000 });
  await page.waitForTimeout(6000);
  const sw = page.frames().find(f => f.url().endsWith('/software'));
  const geo = await sw.evaluate(() => {
    const root = document.getElementById('sm-root');
    if (!root) return { error: 'no-sm-root' };
    const layer = root.closest('.layui-layer');
    if (!layer) return { error: 'no-layer' };
    const lr = layer.getBoundingClientRect();
    const content = layer.querySelector('.layui-layer-content');
    const inner = document.getElementById('smContent') || content;
    return {
      vp: [innerWidth, innerHeight],
      layer: [Math.round(lr.left), Math.round(lr.top), Math.round(lr.width), Math.round(lr.height)],
      rootW: Math.round(root.getBoundingClientRect().width),
      inner: inner ? { scroll: inner.scrollHeight, client: inner.clientHeight } : null,
      docScroll: document.documentElement.scrollWidth,
    };
  });
  const [left, top, lw, lh] = geo.layer || [0,0,0,0];
  const wantW = Math.min(expectWidth, w - 40);
  const widthOk = Math.abs(lw - wantW) <= 2;
  const centerOk = Math.abs(left - Math.round((w - lw) / 2)) <= 2;
  const vertOk = top >= 0 && top + lh <= (geo.vp ? geo.vp[1] : h) + 1;
  const noHScroll = (geo.docScroll || 0) <= w + 1;
  const ok = !geo.error && widthOk && centerOk && vertOk && noHScroll;
  if (!ok) fails++;
  const scrollInfo = geo.inner ? ('scroll ' + geo.inner.scroll + '/' + geo.inner.client + ' (=' + (geo.inner.scroll - geo.inner.client) + 'px 溢出)') : 'n/a';
  console.log((ok ? 'PASS ' : 'FAIL ') + size +
    '  layer=' + JSON.stringify(geo.layer) + '  wantW=' + wantW + (widthOk ? '' : ' WIDTH!') + (centerOk ? '' : ' CENTER!') +
    '  ' + scrollInfo + (errs.length ? '  pageerrors=' + errs.length : ''));
  await page.screenshot({ path: outDir + '/geometry-' + size + '.png' });
  await ctx.close();
}
await browser.close();
console.log(fails === 0 ? 'ALL PASS' : fails + ' FAILED');
process.exit(fails === 0 ? 0 : 1);