# 宝塔面板 v13.2.0 插件集成勘察（PANEL-FINDINGS）

> 适用对象：宝塔面板第三方插件「数据库管理器」（`sql_manager`）。
> 勘察日期：**2026-12-14**，面板 **v13.2.0（企业版）**，Debian 13，监听 `0.0.0.0:2233`。
> 方法：读 `/www/server/panel` 源码 + 运行中面板实测（curl / Flask-Session 临时会话 / 无头 Chromium）。
> 说明：截至本文写作时，`sql_manager` 已安装到面板（后端 `ping` 可用），但**尚未提供 `index.html`**，因此 `#sm-root` 页面还无法在注入 DOM 中渲染；本文的浏览器方法先用 `php_manager` 的 `#pm-root` 实测通过，`sql_manager` 只需替换选择器。

## 1. 面板实例基线

| 项 | 值 | 依据 |
|---|---|---|
| 面板版本 | v13.2.0（企业版） | `class/common.py:31` `g.version = '13.2.0'`；页面右上角显示 v13.2.0 |
| 监听 | `0.0.0.0:2233`，单进程 `BT-Panel` | `data/port.pl`；`ss -lntp` 显示 BT-Panel；`ps -o nlwp` 为 1 线程 |
| Python | `/www/server/panel/pyenv/bin/python3`（3.13.14） | 实测 `-V` |
| Web 栈 | Flask 3.1.3、Werkzeug 3.1.8、gevent 26.9.0、itsdangerous 2.2.0 | `pyenv/bin/pip list` |
| 会话实现 | Flask-Session `filesystem`、`SESSION_USE_SIGNER=True`、`SESSION_KEY_PREFIX="BT_:"` | `BTPanel/__init__.py:83-106` |
| 会话时长 | 86400 秒 | `data/session_timeout.pl`；`BTPanel/__init__.py:96` |
| 安全入口 | `data/admin_path.pl` = `/bilibili`；但直连 2233 时 `/bilibili` 404、`/` 200 | 实测，见 §10 差异 #1 |
| SSL | 未启用（`data/ssl.pl` 不存在），cookie 名不追加 `_ssl` | `BTPanel/__init__.py:98-104` |

## 2. 请求处理链：从 HTTP 到插件方法

```text
HTTP
  → Flask before_request: request_check()      BTPanel/__init__.py:204
  → 路由 /plugin: plugin()                     BTPanel/__init__.py:1368-1389
      → comm.local(): 登录/会话/面板关闭检查    class/common.py:127
      → publicObject(): CSRF 前置检查          BTPanel/__init__.py:2522-2528
      → panelPlugin.a()                        class/panelPlugin.py:3807-3833
          → Plugin(name).exec_fun(get)         class/pluginAuth.py:48-68
              → PluginLoader.plugin_run(name, s, args)   class/PluginLoader.so
                  → 反射调用 plugin/<name>/<name>_main.py 中的 class <name>_main 同名方法
```

### 2.1 `/plugin` 路由允许的方法名

`BTPanel/__init__.py:1368-1389` 的 `defs` 白名单包含 `a`、`getConfigHtml`、`install_plugin`、`uninstall_plugin`、`get_soft_list` 等；只有白名单里的 `action` 会被 `publicObject` 分发到 `panelPlugin` 的同名方法。插件业务方法不在这里，而是由 `action=a` 进入 `panelPlugin.a()` 后再按 `s=<method>` 反射。

### 2.2 反射约定（实测）

- 插件主文件：`/www/server/panel/plugin/<name>/<name>_main.py`；
- 主类：`class <name>_main`（可多继承 mixin）；
- 面板按 `s` 参数找同名方法，把表单参数作为 `args` 传入；
- 已装插件例子：`php_manager_main.py` 的 `class php_manager_main`（第 419 行）、`clash_manager_main.py` 的 `class clash_manager_main`（第 1234 行）、`redis_main.py` 的 `class redis_main`（第 21 行）；`sql_manager` 为 `sql_manager_main.py:385` 的 `class sql_manager_main`。

直接调用加载器（不经过 HTTP）实测：

```text
$ cd /www/server/panel && pyenv/bin/python3 - <<'PY'
> import sys; sys.path[:0]=['/www/server/panel','/www/server/panel/class']
> import public, PluginLoader
> g=public.dict_obj(); g.s='ping'
> print(PluginLoader.plugin_run('php_manager','ping',g))
> PY
{'status': True, 'msg': '', 'data': {'pong': True, 'panel': '/www/server/panel', 'php_root': '/www/server/php', 'data': '/www/server/php_manager', 'gevent_safe': True}}
```

`sql_manager` 通过 HTTP 的真实返回（临时会话，见 §6）：

```text
$ curl -sS -b "$COOKIE" -d '' 'http://127.0.0.1:2233/plugin?action=a&name=sql_manager&s=ping'
{"status": true, "msg": "", "data": {"pong": true, "plugin": "sql_manager", "mysql_root": "/www/server/mysql_mgr", "data": "/www/server/sql_manager", "client": true, "gevent_safe": true}}
```

### 2.3 权限与管理员

- `panelPlugin.a()`：`uid != 1` 且存在插件用户权限文件时，会检查该用户是否有 `name` 插件权限；无 `s` 参数时只返回“权限正常！”探测。
- 插件自己的写操作仍应检查 `session.uid == 1`（`sql_manager` 的 `docs/API.md` 已约定“所有写操作要求面板管理员”）；面板层只保证登录/插件权限，不替插件做业务授权。

## 3. 插件页面是怎么被加载的

### 3.1 后端：`getConfigHtml`

`class/panelPlugin.py:3493-3517`：

- 读取 `/www/server/panel/plugin/<name>/index.html`；
- 不存在 → `public.returnMsg(False, 'PLUGIN_GET_HTML')`；
- `send_file(..., as_attachment=True, etag=True, conditional=True, max_age=cache_time)`；
- `cache_time = 0 if public.is_debug() else 86400`。

实测响应（php_manager）：

```text
HTTP/1.1 200 OK
Content-Disposition: attachment; filename=index.html
Content-Type: text/html; charset=utf-8
Content-Length: 222575
Cache-Control: public, max-age=86400
X-Frame-Options: SAMEORIGIN
```

GET 与 POST 都能返回同一 HTML，且都带 `Content-Disposition: attachment`；因此浏览器“直接访问 URL”会下载，而软件商店用 XHR/Fetch 读取文本再注入。

`sql_manager` 当前没有 `index.html`，实测：

```text
$ curl ... -d 'name=sql_manager' 'http://127.0.0.1:2233/plugin?action=getConfigHtml'
{"status": false, "msg": "该插件没有配置模板!"}
```

### 3.2 前端：XHR 取出 HTML，用 layer 注入 `/software` 文档

面板 `BTPanel/static/js/software.js`（压缩文件第 1 行）中的实际逻辑：

```js
async getPluginHtml(t) { return await this.ajax('/plugin?action=getConfigHtml', {name:t}) }
async renderPlugin(...) {
  const i = await this.getPluginHtml(e);
  ... this.openPluginView({title:t, name:e, rhtml:i})
}
async openPluginView({title:t, name:e, rhtml:r}) {
  const i = r.replace(...);
  window.bt.open({ type:1, ..., title: ..., content:i, ... });
}
```

即：**不是** `<iframe src="/plugin/<name>/index.html">`，而是把 `getConfigHtml` 返回的 HTML 作为 `bt.open` layer 的 `content` 放进当前文档（`/software` iframe 的 DOM）。

无头浏览器实测（php_manager）：

```text
frames: ["http://127.0.0.1:2233/home", "http://127.0.0.1:2233/software"]
top:  {"hasRoot":false,"iframes":["http://127.0.0.1:2233/software"]}
frame root: http://127.0.0.1:2233/software
  <div id="pm-root" data-pm-bound="1" class="pm-embedded" style="height: 904px;"> ...
```

结论：插件页在 **`/software` iframe** 的文档里；`#sm-root` 必须在所有 frame 中查找，不能只在顶层页面找。

### 3.3 缓存行为与版本号

`getConfigHtml` 硬编码 `Cache-Control: public, max-age=86400`（debug 模式为 0）。改前端后如果仍看到旧页面，先确认：

1. `data/debug.pl` 是否存在（存在则 max-age=0）；
2. 是否递增 `info.json` 的 `versions`（面板软件商店用它判断升级）；
3. 浏览器/代理是否缓存了 `/plugin?action=getConfigHtml` 的响应。

## 4. 插件 API 调用

### 4.1 标准形式

```text
POST /plugin?action=a&name=<plugin>&s=<method>
Content-Type: application/x-www-form-urlencoded
Cookie: <面板会话 cookie>
x-http-token: <CSRF token>   # 会话有 request_token_head 时必须
```

表单字段就是方法的 `args`；插件返回 dict 时面板按 `public.GetJson` 序列化。统一信封（`docs/API.md` 约定）：成功 `{"status": true, "msg": "", "data": {...}}`，失败 `{"status": false, "msg": "..."}`。

### 4.2 备用形式：`/<name>/<fun>`

`BTPanel/__init__.py:2213-2296` 的 `panel_other()` 也直接调用 `PluginLoader.plugin_run(name, fun, args)`：

- `/<name>/<fun>` 或 `/<name>/<fun>/<path:stype>`；
- `fun == 'static'`：走插件静态文件（见 §8），**跳过 CSRF**；
- `stype == 'html'`：用 `plugin/<name>/templates/<fun>.html` 渲染；
- 其它：进入插件反射；`stype == 'json'` 时返回 JSON；
- 非 static/html 分支在会话含 CSRF cookie token 且已登录时执行 `check_csrf()`。

常规前端仍走 `/plugin?...`；`/<name>/<fun>` 是兼容入口，插件文档里应写清楚，避免两套路由行为不一致。

## 5. CSRF 链

### 5.1 服务端

`BTPanel/__init__.py:2522-2528`：

```python
if is_csrf and public.get_csrf_sess_html_token_value() and session.get('login', None):
    if not check_csrf():
        return public.ReturnJson(False, 'INIT_CSRF_ERR'), json_header
```

`check_csrf()`（2513-2519）：

```python
http_token = request.headers.get('x-http-token')
if not http_token: return False
if http_token != public.get_csrf_sess_html_token_value(): return False
return True
```

`INIT_CSRF_ERR` 在实测中返回中文：`权限认证失败，请尝试刷新页面，若多次出现请重新登录面板`。

### 5.2 前端 token 来源

- `/software` 模板：`BTPanel/templates/default/software.html:184` 的 `<a id="request_token_head" token="{{session[g.get_csrf_html_token_key]}}">`；第 187 行 `window.vite_public_request_token = "{{...}}"`；
- 主框架：`BTPanel/templates/default/layout.html:391` 同样的 hidden 元素，第 398 行把 token 写入 `window.vite_public_request_token`；
- 插件 HTML 被注入 `/software` 文档后，与宿主共享 `window`，因此插件 JS 可直接读 `window.vite_public_request_token`；兜底再读 `#request_token_head` 的 token 属性。

### 5.3 实测

用带 `request_token_head=devtoken123` 的临时会话：

```text
# 不带 x-http-token
$ curl ... -d 'name=php_manager' 'http://127.0.0.1:2233/plugin?action=getConfigHtml'
{"status": false, "msg": "权限认证失败，请尝试刷新页面，若多次出现请重新登录面板"}

# 带 x-http-token: devtoken123
$ curl ... -H 'x-http-token: devtoken123' -d 'name=php_manager' 'http://127.0.0.1:2233/plugin?action=getConfigHtml'
http=200 bytes=222575
```

注意：参考项目文档里“无 token 的线上会话不校验”仍成立——判定条件是 **session 里存在 `request_token_head` 且 `login` 为真**；开发用临时会话如果没有写该键，就不会触发 CSRF。**不要把“临时会话能调通”误当成“生产会话不需要 token”。**

## 6. 会话机制（登录态从哪里来）

### 6.1 Flask 配置（源码）

`BTPanel/__init__.py:77-106`：

```python
app.secret_key = public.md5(str(os.uname()) + str(psutil.boot_time()) + public.get_secret_key())
app.config['SESSION_TYPE'] = 'filesystem'
app.config['SESSION_FILE_DIR'] = panel_path + '/data/session'
app.config['SESSION_FILE_MODE'] = 0o600
app.config['SESSION_PERMANENT'] = True
app.config['SESSION_USE_SIGNER'] = True
app.config['SESSION_KEY_PREFIX'] = 'BT_:'
app.config['PERMANENT_SESSION_LIFETIME'] = max(8600, public.get_session_timeout())
app.config['SESSION_COOKIE_NAME'] = public.md5(app.secret_key)  # SSL 时追加 "_ssl"
```

`public.get_secret_key()` 读 `data/panel_secret_key.json` 的 `secret_key`；`data/session_timeout.pl` 实测为 `86400`。

签名：Flask-Session 在 `SESSION_USE_SIGNER=True` 下用 **itsdangerous** 对 session id 签名，cookie 值是签名后的 session id；session 数据本体在 `data/session/` 的 Flask-Session 文件中，cookie 本身不携带业务数据。

### 6.2 实测：cookie 名公式完全一致

```text
app_secret_first8 39b938e5
cookie_name       3fbacfd0d283e51f2125020490386e0a
cookie_file_name  3fbacfd0d283e51f2125020490386e0a
```

即：`cookie 名 = md5(md5(str(os.uname()) + str(psutil.boot_time()) + panel_secret_key))`。

### 6.3 临时会话（仅本机 root 开发验证）

参考脚本：`/root/DSH/BT/PHP Manager/scripts/dev/panel-session.py`（本次实跑通过）。它在服务端用**与面板相同的 Flask/Flask-Session 配置**写一个 `login=True, uid=1, admin_auth=True` 的 session，取出 `Set-Cookie` 存到 `/tmp/bt-panel-cookie.json`（0600）。

```bash
/www/server/panel/pyenv/bin/python3 '/root/DSH/BT/PHP Manager/scripts/dev/panel-session.py'
# 输出：{"cookie_file": "/tmp/bt-panel-cookie.json", "name": "3fbacfd0...", "expires_at": ...}
```

它没有绕过鉴权：等价于“以管理员身份新建一个会话”，仍受 IP/域名、session_timeout、CSRF（若写入 token）约束。**验证结束删除 cookie 文件。**

## 7. gevent 单线程与插件方法要求

### 7.1 服务端事实

- `BT-Panel:20-21`：`from gevent import monkey; monkey.patch_all(socket=True, select=True)`；
- `BT-Panel:61`：`greenlet_pool = Pool(MAX_WORKERS)`，`MAX_WORKERS = 1000`；
- `BT-Panel:428-447`：`WSGIServer(server_socket, app, ..., spawn=100)` 后 `serve_forever()`；
- 实测进程 `NLWP = 1`（单进程单线程，靠 gevent 协程并发）。

### 7.2 实测延迟

```text
php_manager ping × 20 串行：avg=0.0068s max=0.0123s
50 并发 ping（xargs -P 50）：50/50 HTTP 200；墙钟 0.319s；单请求 avg=0.1654s、max=0.2947s
```

### 7.3 对插件方法的硬性要求

1. **毫秒级返回**：普通查询/状态读取应 < 50 ms；超过 200 ms 的请求会占用 greenlet，放大面板整体延迟。
2. **长任务必须拆子进程**：安装、源码构建、备份/恢复、mysqldump 等一律 `subprocess.Popen` 独立进程/独立 job 目录，插件方法只创建 job 并立即返回 `job_id`；`job_state`/`job_log` 只读状态文件。
3. **禁止 `time.sleep`、同步 `subprocess.run` 大命令、CPU 重计算**在请求线程里；需要等待时用轮询接口。
4. **文件锁粒度要小**：registry/job 状态用原子写（temp + rename）或短锁，不能在整个下载/构建期间持锁。
5. 面板只有一个进程：插件崩溃/段错误会带走整个面板；所有外部命令加超时、捕获异常、写日志。

## 8. 插件静态资源映射

### 8.1 规则

`BTPanel/__init__.py:2213-2296` 的 `panel_other()`：

- URL：`/<name>/static/<path>`；
- 文件：`public.get_plugin_path() + '/' + name + '/static/' + path`，即 `/www/server/panel/plugin/<name>/static/<path>`；
- 校验：拒绝 `..`、`./`、非法字符，`path_safe_check`；
- `send_file(..., conditional=True, etag=True)`；
- `fun == 'static'` 分支**不做 CSRF 校验**。

### 8.2 实测

```text
/php_manager/static/app.js          200  176106 bytes
/sql_manager/static/app.css         200
/plugin/php_manager/static/app.js   404  （错误路径）
```

所以：插件静态目录是 **`/<plugin>/static/`**，不是 `/plugin/<file>`；`/plugin?...` 只用于 API。

### 8.3 图标

`BTPanel/__init__.py:354-359` 对 `/static/img/soft_ico/ico<...>` 做特殊处理：文件不存在时回退 `icon_plug.svg`。`sql_manager/install.sh` 会把 `icon.png`/`icon.svg` 同步到 `BTPanel/static/img/soft_ico/ico-sql_manager.*` 与 `static/images/soft_ico/` 两处（面板新旧前端路径不同）。

## 9. 插件安装与元数据契约

| 项 | 约定 | 依据 |
|---|---|---|
| 安装目录 | `/www/server/panel/plugin/<name>/` | `public.get_plugin_path()`（`class/public.py:5244`） |
| 元数据 | `info.json`：`name`、`title`、`versions`、`ps`、`author`、`home`、`checks`、`not_substituted` 等 | `sql_manager/info.json` |
| 主文件 | `<name>_main.py`，主类 `<name>_main` | `pluginAuth.py:48-68` + 已装插件实例 |
| 页面 | `index.html`（`getConfigHtml` 直接读取） | `panelPlugin.py:3493-3497` |
| 安装钩子 | `install.sh`；面板安装时执行，重复执行应幂等 | `sql_manager/install.sh` |
| 版本升级判断 | `info.json.versions` | 面板软件商店/升级逻辑 |

`sql_manager` 当前安装目录只有 `info.json`、`install.sh`、`*_main.py`、`sm_*.py` 等，**没有 `index.html`**，所以 API 可用、页面不可用；这正好验证了页面加载只依赖 `plugin/<name>/index.html`。

## 10. 与参考项目 `PHP Manager/docs/PANEL-FINDINGS.md` 的差异核对

已先读参考文件（122 行，2026-12-14）。以下结论**对 sql_manager 同样成立**：

| 结论 | 状态 |
|---|---|
| 面板 v13.2.0、gevent 单进程、Flask-Session filesystem + signer、cookie 名 md5(secret) | ✅ 成立（源码 + 实测公式一致） |
| `getConfigHtml` 读 `plugin/<name>/index.html`，带 attachment + Cache-Control 86400 | ✅ 成立（php_manager 实测） |
| 插件 API 走 `/plugin?action=a&name=<plugin>&s=<method>`，反射主类同名方法 | ✅ 成立（php_manager 与 sql_manager 的 ping 均实测） |
| 插件页注入 `/software` 文档，不是 iframe 指向 index.html | ✅ 成立（无头浏览器 frames + DOM） |
| 无 token 会话不触发 CSRF；有 token 会话必须带 `x-http-token` | ✅ 成立（本次构造 token 会话实测） |
| 静态文件用 `send_file(conditional=True, etag=True)` | ✅ 成立 |

**需要更新的差异**：

| # | 参考文档说法 | 本次实测/源码 | 对 sql_manager 的影响 |
|---|---|---|---|
| 1 | 面板安全入口 `/bilibili` | 直连 `127.0.0.1:2233` 时 `/bilibili` 返回 404，`/` 返回 200 SPA | 自动化入口用 `/`；若走 nginx 反代需另测安全入口。参考 e2e 的 `--admin-path /bilibili` 在本机不适用 |
| 2 | 首页插件卡片文案「PHP 统一管理」 | 实际卡片文案是「PHP 管理器 1.0.0」 | sql_manager 卡片文案应从 `info.json.title`（数据库管理器）读取，不能写死参考项目的文案 |
| 3 | 插件页注入 `/software` DOM | 更准确：`/software` 本身是 `/home` 下的 iframe；插件 HTML 是该 iframe 文档里的 `bt.open` layer content | 无头验收要在 **frame** 里找 `#sm-root`，不是顶层 |
| 4 | 静态映射 `/plugin/<file>` | 实际 `/<plugin>/static/<file>`；`/plugin/...` 404 | 前端引用静态资源必须用 `/<plugin>/static/...` |
| 5 | GET `getConfigHtml` 会下载 | GET/POST 都 200 且都带 attachment；GET 浏览器导航才会下载 | 自动化用 XHR/Fetch（POST 或 GET 均可读文本） |
| 6 | `php_manager ping` 返回 `status:true` | 实际 data 还含 `panel/php_root/data/gevent_safe`；sql_manager 为 `plugin/mysql_root/data/client/gevent_safe` | 插件 `ping` 字段按 `docs/API.md` 实现，不要照抄参考项目 |
| 7 | 会话/CSRF 细节 | 一致；补充 `/<name>/<fun>` 路由对非 static/html 也做 CSRF | 若提供 `/<name>/<fun>.json` 兼容入口，要带 token |
| 8 | 临时会话 cookie | 公式一致；本次实测 cookie 名 `3fbacfd0d283e51f2125020490386e0a` | 每次面板重启/boot_time 变化都会变，脚本要重新生成 |

## 11. 无头浏览器验收方法（`#sm-root`）

### 11.1 前置

- `/usr/bin/chromium` 可用；`playwright-core` 位于 `/root/dsh-browser-tools/node_modules`；
- 临时会话 cookie 已生成（§6.3），文件 `/tmp/bt-panel-cookie.json`（0600）；
- 插件已安装且 `plugin/sql_manager/index.html` 存在（当前**不满足**，见文首说明）。

### 11.2 最小脚本

```js
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const cookie = JSON.parse(fs.readFileSync('/tmp/bt-panel-cookie.json','utf8'));
const browser = await chromium.launch({ executablePath:'/usr/bin/chromium', headless:true,
  args:['--no-sandbox','--disable-dev-shm-usage','--disable-gpu'] });
const ctx = await browser.newContext({ viewport:{width:1600,height:1000} });
await ctx.addCookies([{ name:cookie.name, value:cookie.value, domain:'127.0.0.1', path:'/' }]);
const page = await ctx.newPage();
await page.goto('http://127.0.0.1:2233/', { waitUntil:'domcontentloaded' });
await page.waitForTimeout(3000);
const card = page.locator('.box-wrapper', { hasText:'数据库管理器' }).first();
if (await card.count()) await card.click();
await page.waitForTimeout(6000);
let found = null;
for (const f of page.frames()) {
  try {
    const ok = await f.evaluate(() => {
      const r = document.querySelector('#sm-root');
      return !!(r && r.querySelector('[data-tab]'));
    });
    if (ok) { found = f; break; }
  } catch {}
}
if (!found) { console.error('未找到 #sm-root'); process.exit(1); }
console.log('插件 frame:', found.url());
await page.screenshot({ path:'/tmp/sm-e2e/sql-manager.png' });
await browser.close();
```

运行：

```bash
mkdir -p /tmp/sm-e2e && cd /tmp/sm-e2e
NODE_PATH=/root/dsh-browser-tools/node_modules node e2e.mjs
```

### 11.3 已实测的替身（php_manager）

在 `sql_manager` 还没有 `index.html` 的情况下，用同一脚本、把卡片文案换成「PHP 管理器」、`#sm-root` 换成 `#pm-root`，实测：

```text
title: 宝塔Linux面板
card count: 1
url: http://127.0.0.1:2233/home
frames: ["http://127.0.0.1:2233/home", "http://127.0.0.1:2233/software"]
frame root: http://127.0.0.1:2233/software <div id="pm-root" data-pm-bound="1" class="pm-embedded" ...>
errors: []
```

这证明“临时 cookie → 首页 → 点卡片 → 在 `/software` frame 中定位插件根节点”的方法成立；`sql_manager` 前端产物就绪后，只替换选择器与卡片文案即可。

### 11.4 断言建议

- `#sm-root` 存在，且 `#sm-root [data-tab]` 至少 1 个；
- `window.__SM_BUILD__` 与 `<meta name="sm-version">` 的版本一致（`docs/API.md` 约定）；
- 页面无 `pageerror`；
- 关键请求返回 `status:true`（可用 `page.on('response')` 过滤 `/plugin?action=a&name=sql_manager`）；
- 截图存档，作为验收证据（不要提交临时 cookie）。

## 12. 证据索引

| 结论 | 依据 |
|---|---|
| 版本 v13.2.0 | `/www/server/panel/class/common.py:31` |
| 会话/CSRF 配置 | `/www/server/panel/BTPanel/__init__.py:77-106`、`2513-2528` |
| `/plugin` 路由白名单 | `/www/server/panel/BTPanel/__init__.py:1368-1389` |
| `getConfigHtml` | `/www/server/panel/class/panelPlugin.py:3493-3517` |
| 插件分发/反射 | `/www/server/panel/class/panelPlugin.py:3807-3833`、`class/pluginAuth.py:48-68` |
| 插件静态/兼容路由 | `/www/server/panel/BTPanel/__init__.py:2213-2296` |
| gevent 服务 | `/www/server/panel/BT-Panel:20-21,61,428-447` |
| 前端注入 | `/www/server/panel/BTPanel/static/js/software.js`（`renderPlugin`/`openPluginView`，压缩文件第 1 行） |
| token 模板 | `/www/server/panel/BTPanel/templates/default/software.html:184-195`、`layout.html:391-398` |
| 实测 cookie/CSRF/静态/页面 | 本文件 §5.3、§6.2、§8.2、§11.3 的命令与输出 |

## 13. 未验证与限制

- `#sm-root` 的真实渲染：**未验证**（`sql_manager` 当前缺 `index.html`）；方法已在 `php_manager` 上验证。
- 安全入口 `/bilibili`：直连 2233 时 404；若面板部署在 nginx 反代后，入口行为需在反代层重新验证（未测）。
- CSRF 测试用的是手工写入 `request_token_head` 的临时会话，不是真实登录页签发的 token；真实登录的 token 生成时机未逐行追踪。
- 前端注入代码来自压缩后的 `software.js`，只能按函数名/字符串定位，未做 sourcemap 还原。
- 面板升级到新版本后，行号与行为可能变化；升级后应重跑本文的 curl 与无头脚本。
