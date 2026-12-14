import { chromium } from '/root/dsh-browser-tools/node_modules/playwright-core/index.mjs';
import fs from 'node:fs';

const cookie = JSON.parse(fs.readFileSync('/tmp/bt-panel-cookie.json', 'utf8'));
const base = 'http://127.0.0.1:2233';
const sizes = (process.argv[2] || '1366x768,1390x903,1440x900,1920x1080').split(',');
const title = process.argv[3] || '数据库管理器';
const outDir = process.argv[4] || '/root/DSH/BT/SQL Manager/docs/assets';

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
    const cr = content ? content.getBoundingClientRect() : null;
    const rr = root.getBoundingClientRect();
    return {
      vp: [innerWidth, innerHeight],
      layer: [Math.round(lr.left), Math.round(lr.top), Math.round(lr.width), Math.round(lr.height)],
      content: cr ? [Math.round(cr.top), Math.round(cr.height), content.scrollHeight, content.clientHeight, getComputedStyle(content).overflowY] : null,
      root: [Math.round(rr.top), Math.round(rr.height)],
      docScroll: document.documentElement.scrollHeight,
    };
  });
  const ok = !geo.error && geo.layer[1] >= 0 && geo.layer[1] + geo.layer[3] <= geo.vp[1] + 1 && geo.layer[0] + geo.layer[2] <= geo.vp[0] + 1;
  if (!ok) fails++;
  console.log((ok ? 'PASS ' : 'FAIL ') + size + '  layer=' + JSON.stringify(geo.layer) + '  content=' + JSON.stringify(geo.content) + '  hint=' + (geo.error || '') + (errs.length ? '  pageerrors=' + errs.length : ''));
  await page.screenshot({ path: outDir + '/geometry-' + size + '.png' });
  await ctx.close();
}
await browser.close();
console.log(fails === 0 ? 'ALL PASS' : fails + ' FAILED');
process.exit(fails === 0 ? 0 : 1);