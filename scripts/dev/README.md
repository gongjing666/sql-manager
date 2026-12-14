# sql_manager 验证工具链（scripts/dev）

面向宝塔面板第三方插件「数据库管理器」（插件名 `sql_manager`）的可复核验证工具。
全部脚本非交互、幂等、失败有明确退出码；默认从项目根目录执行：

```bash
cd "/root/DSH/BT/SQL Manager"
```

## 1. 文件与职责

| 文件 | 作用 |
|---|---|
| `panel-session.py` | 用面板自己的 Flask-Session 配置生成临时管理员会话，写出 0600 的 `/tmp/bt-panel-cookie.json`；`--check` 探测首页与插件 API |
| `api-check.mjs` | 直接 POST `/plugin?action=a&name=<plugin>&s=<method>` 批量校验，输出表格 + JSON 证据，支持 JSONPath 断言 |
| `e2e-panel.mjs` | 无头 Chromium 验收：真实面板点卡片，或 `?mock=1` 离线打开；逐个页签断言非空、截图、收集 pageerror/console error |
| `package.json` | 声明 `playwright-core` 依赖与 `api` / `e2e` / `mock` 脚本（复用本机依赖，不需要联网安装） |

> 选择 `.mjs` 实现 api-check 的原因：Node 26 自带 fetch，与 e2e 同一运行时；直接读取 cookie JSON、无需额外 Python 依赖，JSON/表格输出实现也更直接。面板侧 Python 仅用于 session 生成与 token 回读。

## 2. 三步复现

### 第一步：生成临时会话

```bash
python3 scripts/dev/panel-session.py --check
```

预期输出包含：

```
面板首页
  http://127.0.0.1:2233/ -> HTTP 200（宝塔Linux面板）
插件 API 探测（POST /plugin?action=a&name=<plugin>&s=ping）
  sql_manager    HTTP 200  status=true   data: pong,plugin,mysql_root,data,client,gevent_safe
  php_manager    HTTP 200  status=true   data: pong,panel,php_root,data,gevent_safe
[结论] --check 通过
```

未安装的插件会显示 `status=false  未安装（指定插件入口文件不存在）`，默认不算失败；加 `--strict` 可让其返回非 0。

会话文件默认 `/tmp/bt-panel-cookie.json`（权限 0600），验证结束删除：

```bash
rm -f /tmp/bt-panel-cookie.json
```

### 第二步：插件 API 校验

```bash
node scripts/dev/api-check.mjs --plugin sql_manager \
  --methods ping,get_env,get_overview \
  --json /tmp/sql-manager-api.json
```

有额外断言时：

```bash
node scripts/dev/api-check.mjs --plugin sql_manager --methods ping \
  --expect ping:data.pong=true \
  --expect get_env:data.panel.path=/www/server/panel
```

JSON 证据文件包含每个方法的 `http`、`elapsed_ms`、`status`、`data_keys`、`assertions`、`response` 与总体 `summary`。

### 第三步：无头浏览器验收

真实面板（首页 → 点「数据库管理器」卡片 → 在 frame 中定位 `#sm-root`）：

```bash
NODE_PATH=/root/dsh-browser-tools/node_modules \
  node scripts/dev/e2e-panel.mjs --tabs
```

mock 离线模式（直接打开 `sql_manager/index.html?mock=1`）：

```bash
NODE_PATH=/root/dsh-browser-tools/node_modules \
  node scripts/dev/e2e-panel.mjs --mock --tabs
```

默认截图写入 `docs/assets/`：`panel-<tab>.png`（真实面板）或 `mock-<tab>.png`（mock）；另有 `panel-home.png` / `panel-opened.png` / `mock-loaded.png`。可用 `--out` 改写（例如自检时写 `/tmp`，避免污染 `docs/assets`）。

参考插件 php_manager 的链路自检命令（本工具开发期使用）：

```bash
NODE_PATH=/root/dsh-browser-tools/node_modules \
  node scripts/dev/e2e-panel.mjs --mock \
  --mock-file "/root/DSH/BT/PHP Manager/php_manager/index.html" \
  --root "#pm-root" --tabs all --out /tmp/sm-e2e
```

## 3. 参数说明

### panel-session.py

| 参数 | 默认 | 说明 |
|---|---|---|
| `--panel` | `/www/server/panel` | 面板安装目录 |
| `--base` | `http://127.0.0.1:2233` | 面板地址，写入 cookie JSON 并用于 `--check` |
| `--out` | `/tmp/bt-panel-cookie.json` | cookie JSON 输出路径，**必须在 /tmp 下**（0600，原子写入；脚本会校验） |
| `--check` | 关 | 生成会话后探测首页 HTTP 码与插件 API，打印结果后退出 |
| `--admin-path` | 自动读 `data/admin_path.pl` | 安全入口；仅作为首页候选路径 |
| `--probe-plugin` | `sql_manager,php_manager` | `--check` 探测的插件，逗号分隔 |
| `--strict` | 关 | 插件未安装也返回非 0 |
| `--timeout` | `10` | 单个 HTTP 请求超时（秒） |
| `--ttl` | 面板 `session_timeout` | 会话有效期（秒，最小 8600） |

系统 `python3` 缺少 Flask/Flask-Session/psutil 时，脚本会自动切换到 `<panel>/pyenv/bin/python3`（stderr 有提示），因此无需手动指定解释器。

### api-check.mjs

| 参数 | 默认 | 说明 |
|---|---|---|
| `--plugin` | `sql_manager` | 插件名 |
| `--methods` | `ping` | 逗号分隔的方法名，按顺序执行 |
| `--base` | cookie JSON 的 `base`，否则 `http://127.0.0.1:2233` | 面板地址 |
| `--cookie` | `/tmp/bt-panel-cookie.json` | 会话 cookie JSON |
| `--token` | 自动探测 | 手动指定 `x-http-token`；自动来源见下 |
| `--param` | 无 | 附加表单参数 `k=v`，可重复，对所有方法生效 |
| `--params` | 无 | 附加表单参数（JSON 对象） |
| `--expect` | 无 | `<method>:<jsonpath>=<value>`，可重复；路径支持 `data.versions[0].v` |
| `--json` | 无 | 输出 JSON 证据文件 |
| `--timeout` | `30000` | 单个请求超时（毫秒） |
| `--max-response-kb` | `2048` | 证据文件里单个响应最大保留 KB |
| `--help` | - | 用法 |

`x-http-token` 自动来源优先级：`--token` → cookie JSON 的 `http_token` / `request_token` / `token` → 面板 session 文件里的 `request_token_head`（通过面板 pyenv 的 cachelib 读取）。普通登录会话没有该字段，此时面板不会校验 CSRF。

### e2e-panel.mjs

| 参数 | 默认 | 说明 |
|---|---|---|
| `--mock` | 关 | file:// 打开 mock 前端，不访问真实面板 |
| `--mock-file` | `sql_manager/index.html` | mock 入口文件 |
| `--url` | cookie JSON 的 `base`，否则 `http://127.0.0.1:2233` | 面板地址 |
| `--admin-path` | 自动读面板 `data/admin_path.pl` | 首页候选路径 |
| `--panel` | `/www/server/panel` | 面板目录（只读，用于取安全入口） |
| `--cookie` | `/tmp/bt-panel-cookie.json` | 会话 cookie JSON（真实面板模式必填） |
| `--plugin` | `sql_manager` | 插件名（用于未安装诊断） |
| `--plugin-title` | `数据库管理器` | 首页软件卡片文字 |
| `--root` | `#sm-root` | 插件根节点选择器 |
| `--tabs` | `expected` | `expected`=9 个契约页签；`all`=全部发现的页签；`N`=前 N 个 |
| `--out` | `docs/assets` | 截图目录 |
| `--json` | 无 | 输出 JSON 验收报告 |
| `--timeout` | `30000` | 单步超时（毫秒） |
| `--min-content` | `4` | 页签内容区最少字符数（“非空”语义；可调严） |
| `--chromium` | `/usr/bin/chromium` | Chromium 可执行文件（或环境变量 `CHROMIUM`） |
| `--allow-console-errors` | 关 | 仅记录 console error 不作为失败（pageerror 仍失败） |

7 页签契约（`--tabs expected`，来自 `docs/API.md` 第 11 节）：概览 / 安装 / 服务 / 用户 / 配置 / 监控 / 日志。
（1.1.3 起「数据库」「备份」交回面板原生功能，不再在插件内提供。）匹配顺序为 `data-tab` id（含别名）→ 页签文本精确匹配 → 文本包含匹配；缺失会逐条报告。

## 4. 退出码约定

| 退出码 | 含义 |
|---|---|
| `0` | 全部通过 |
| `1` | 校验失败：API `status=false` / 断言失败 / 页签缺失或内容为空 / pageerror / console error |
| `2` | 环境或前置条件错误：缺会话、面板不可达、插件未安装、前端入口不存在、缺 playwright-core 等 |

## 5. 常见失败排查

| 现象 | 原因与处理 |
|---|---|
| 首页候选全部 HTTP 404；`--check` 退出 1 | 会话未生效或面板未启动。确认 `ss -ltnp \| grep 2233`；重跑 `panel-session.py`；必要时 `--base` 指定地址 |
| `HTTP 403` / `INIT_CSRF_ERR` / `code:-8888` | 会话过期或 CSRF 被拒。重新生成会话；若面板会话确有 `request_token_head`，用 `--token` 显式传入 |
| `指定插件入口文件不存在` | 插件未安装（本次交付时 sql_manager 尚未安装）。安装后再跑；可先用 php_manager 证明链路 |
| e2e 首页没有 `.box-wrapper` | 未登录、页面未加载完或面板版本差异。看 `panel-home.png` 与页面文本；确认 cookie |
| e2e 找不到「数据库管理器」卡片 | 插件未安装、未通过面板「软件商店」安装（首页不显示）、列表缓存未刷新，或卡片标题不同。输出会列出已显示卡片并区分「插件 API 可用」；用 `--plugin-title` 覆盖，或在面板刷新软件列表后重试 |
| e2e 找不到 `#sm-root` | 前端未生成/未注入或根节点 id 不符。输出会列出所有 frame URL；mock 模式先验证前端；用 `--root` 覆盖 |
| `页签未找到：期望「X」` | 前端页签 id/label 与契约不符。输出会列出实际页签；先 `--tabs all` 查看，再修正前端或用契约别名 |
| `页签「X」内容为空` | 页签渲染失败或接口未返回。看该页截图与 console error；`--min-content` 可调整阈值 |
| `缺少 playwright-core` | 未设置 `NODE_PATH=/root/dsh-browser-tools/node_modules`，或设置 `PLAYWRIGHT_CORE_MODULE` |
| Chromium 启动失败 | 确认 `/usr/bin/chromium` 存在，或用 `--chromium` / `CHROMIUM` 指定 |
| `mock 前端入口不存在` | `sql_manager/index.html` 尚未生成（预期）；先用 `--mock-file` 指向参考前端，或等前端构建完成 |
| console error 导致失败 | 默认严格模式；确认是否前端真实报错。面板自身的 favicon/ERR_ABORTED 已过滤；必要时 `--allow-console-errors` |
| 截图目录不可写 | `--out` 指向可写目录（如 `/tmp/sm-e2e`） |

## 6. 安全与清理

- cookie 文件只写 `/tmp`（脚本强制校验，0600）；任务结束删除：`rm -f /tmp/bt-panel-cookie.json`。
- 脚本不修改面板配置、不写面板数据库；生成会话会在 `/www/server/panel/data/session/` 新增会话文件（面板自身机制），受面板 `session_timeout` 约束。
- 读取面板 `data/panel_secret_key.json` 仅用于按面板相同算法签发临时会话：等价于“以管理员身份新建会话”，没有绕过鉴权。
- 不要把 cookie 文件提交进仓库或复制到其他机器。

## 7. 技术说明与已知限制

- 面板实测版本 v13.2.0、Debian 13；本机直连 `http://127.0.0.1:2233/` 返回首页，`/bilibili/` 在本机直连下是 404（安全入口主要作用于外层代理）；脚本会尝试多个首页候选并选第一个 200。
- 插件页面由面板注入到 `/software` iframe 的 DOM（不是独立 iframe 页面），所以 e2e 在所有 frame 中查找根节点。
- 面板对 `getConfigHtml` 响应有 1 天缓存；改前端后看不到，需递增版本号（参考 php_manager 的做法）。
- 本次验证期间 sql_manager 后端已由另一路安装并通过 API 校验；其 `index.html` 前端尚未生成，mock 模式会给出明确错误。首页软件卡片在插件未走面板「软件商店」安装/列表未刷新时可能不显示，e2e 会明确提示「插件 API 可用但卡片缺失」。
- 7 页签契约逻辑已用临时前端夹具验证；sql_manager 前端落地后直接跑 `--mock --tabs` 与 `--tabs` 即可。
- 契约页签 id/name 以 `docs/API.md` 为准；前端落地后若实际 id 不同，优先补 `EXPECTED_TABS` 别名，不要放宽断言。
- `--allow-console-errors` 只影响 console error；pageerror 始终视为失败。

## 8. 本工具链自检记录（2026-12-14，php_manager）

| 检查 | 命令要点 | 结果 |
|---|---|---|
| 会话 + 首页 | `python3 scripts/dev/panel-session.py --check` | 首页 HTTP 200；sql_manager / php_manager 的 `ping` 均 status=true |
| API 批量校验 | `api-check.mjs --plugin php_manager --methods ping,get_env,versions` | 3/3 通过，JSON 证据生成 |
| sql_manager API | `api-check.mjs --plugin sql_manager --methods ping,get_env,get_overview,install_methods` | 4/4 通过（后端已安装） |
| mock 无头验收 | `e2e-panel.mjs --mock --mock-file .../php_manager/index.html --root "#pm-root" --tabs all` | 7/7 页签通过，7 张页签截图（另有 loaded 截图）+ JSON 报告 |
| 真实面板验收 | `e2e-panel.mjs --plugin php_manager --plugin-title "PHP 管理器" --root "#pm-root" --tabs 3` | 3/3 页签通过，frame `/software` 定位成功 |
| 7 页签契约 | 临时夹具 `#sm-root` 7 页签 | 7/7 通过；空页签/缺失页签/pageerror/console error 均能定位并返回非 0 |

## 9. sql_manager 落地后的最终命令

```bash
cd "/root/DSH/BT/SQL Manager"

# 1) 会话 + 连通性
python3 scripts/dev/panel-session.py --check --probe-plugin sql_manager

# 2) API 批量校验（按需追加方法/断言）
node scripts/dev/api-check.mjs --plugin sql_manager \
  --methods ping,get_env,get_overview \
  --expect ping:data.pong=true \
  --json /tmp/sql-manager-api.json

# 3) 无头验收：真实面板 7 页签（截图写 docs/assets）
NODE_PATH=/root/dsh-browser-tools/node_modules \
  node scripts/dev/e2e-panel.mjs --tabs --json /tmp/sql-manager-e2e.json

# 3b) 前端阶段：mock 7 页签（截图写 docs/assets）
NODE_PATH=/root/dsh-browser-tools/node_modules \
  node scripts/dev/e2e-panel.mjs --mock --tabs

# 4) 收尾：删除临时会话
rm -f /tmp/bt-panel-cookie.json
```