# 验证记录

> 本文件分两部分：**1.1.0（单实例 + 面板接管）** 与 **1.0.0（多版本并存）** 的历史记录。

## 1.1.0：单实例 + 融入宝塔面板

### 1.1 环境

| 项 | 值 |
|---|---|---|
| 面板 | 宝塔 13.2.0（Debian 13 trixie，Python 3.13） |
| MySQL | 8.4.13（官方二进制，basedir `/www/server/mysql`，datadir `/www/server/data`，socket `/tmp/mysql.sock`，port 3306） |
| 安装方式 | 官方 tarball 834,116,500 B，官方 MD5 一致，GPG `Good signature` |
| 服务 | `/etc/init.d/mysqld`（+ systemd `mysqld.service`） |

### 1.2 面板集成（关键验收）

插件把面板硬编码的约定逐项写到位，然后让面板**用它自己的代码**去连：

| 检查 | 方式 | 结果 |
|---|---|---|
| 面板凭据 | `public.M('config').getField('mysql_root')` | 与实例 root 密码一致（20 位） |
| 面板连接类 | `db_mysql.panelMysql().set_host('localhost', 3306, None, 'root', pw)` | **True** |
| 面板查询 | 同上 `query('SELECT VERSION(), @@datadir, @@socket')` | `8.4.13` / `/www/server/data/` / `/tmp/mysql.sock` |
| 面板列库 | `POST /database?action=GetDatabasesList&sid=0` | 返回库列表 |
| 面板建库 | `POST /database?action=AddDatabase` | `{"status":true,"msg":"添加成功"}` |
| 面板删库 | `POST /database?action=DeleteDatabase` | `{"status":true,"msg":"删除成功"}` |
| 插件自检 | `panel_status()` | `recognized=true`、`score=100`、7 项 checks 全 ok |

面板集成 7 项检查（`panel_status().checks`）：`basedir`、`mysqld`、`version_pl`、`initd`、`cnf_socket`、`cnf_port`、`mysql_root`。

**面板原生页面证据**：`docs/assets/panel-native-database-page.png` —— 面板「数据库」页显示 `panel_demo_db / panel_demo_user`，
数据库位置「本地数据库」，操作列有「管理 / 权限 / 工具 / 改密 / 删除」，即面板把这套实例当作它自己的 MySQL 管理。

### 1.3 单实例约束

| 场景 | 结果 |
|---|---|
| 已安装时 `install_check` | `ok:false`，blocker：`已存在 MySQL 实例 8.4.13（本插件只管理一个实例，请先在实例页卸载）` |
| `versions()` | `count=1`，`instance` 单对象，`single_instance=true` |
| 传错误 `ver` 调用接口 | 拒绝：`本插件只管理一个实例（当前 8.4.13），不接受 …` |
| 旧多实例清理 | 已删除 `sql-manager-mysql-8_4_13` / `9_7_4` 两个单元与 `/www/server/mysql_mgr` 全目录 |

### 1.4 面板 API（真实面板，33 方法）

```bash
./scripts/dev/api-check.mjs --plugin sql_manager --methods ping,get_env,get_overview,panel_status,versions,version_detail,\
  releases,install_methods,deps_probe,job_list,jobs_summary,service_status,processlist,cnf_get,cnf_kb,cnf_profiles,\
  cnf_diagnose,cnf_snapshots,runtime_vars,db_list,db_charsets,user_list,privileges_catalog,backup_list,backup_policy,\
  monitor_status,monitor_snapshot,monitor_diagnose,monitor_innodb,monitor_replication,logs_files,logs_tail,uninstall_check
```

**结果：33/33 通过，0 失败，退出码 0**（证据 `docs/assets/api-check.json`）。

### 1.5 危险操作确认（真实面板）

| 操作 | 无 confirm | 正确 confirm |
|---|---|---|
| `table_action` truncate | `危险操作：请把表名填入 confirm 后再提交` | `confirm=scratch` → `TRUNCATE 完成`，行数 2→0 |
| `uninstall_version` | 错误 confirm → `危险操作：需要 confirm=1 或 confirm=8.4.13 确认卸载` | 后端接受 `1` 或版本号两种写法 |
| `backup_delete` | 后端接受 `1` 或文件名两种写法 | 前端提交 `confirm=1` |

### 1.6 备份与恢复

| 项 | 结果 |
|---|---|
| 逻辑备份 | `8.4.13-20261214-145244-2db.sql.gz`，11,680 B，含 `app_db` + `demo_db` |
| 校验 | `gzip -t` 通过，`sha256=c7a73d4e…`，`tables=3` |
| 恢复 | `app_db_restored` 恢复成功，`orders` 500 行与源库一致 |
| 凭据 | 选项文件值加引号（密码含 `#` 会被当注释截断，已修复） |

### 1.7 监控

- 采集器 systemd `sql-manager-observer.service` active，sqlite 已积累 870+ 样本。
- `monitor_status()`：`observer.running=true`，`points>0`，5m/1h 分桶可用。

### 1.8 UI（v1.1.0 重构）

| 项 | 结果 |
|---|---|
| 构建 | `index.html` **417,485 字节**，build hash **65d8376cbea1**（1.1.1 版本号注入后），源构建 hash `e9177cb3a2bd` |
| 页签 | 9 个（overview / install / service / database / user / backup / config / monitor / logs） |
| 浏览器原生控件 | `<select>` **0**、`type="checkbox"` **0**、`type="file"` **0**、`type="date"` **0**（发布包内文件实测 grep） |
| 自绘控件 | 下拉/勾选/滚动条全部自绘，支持键盘、点击外部关闭；暴露 `.value/.checked/.disabled` 兼容业务代码 |
| 圆角 | `border-radius` 出现 **74** 次：根容器 10px、卡片 9px |
| 关闭按钮 | `sm-close` 34×34 热区、hover 灰底；脚本就绪后隐藏面板原生 X（`.layui-layer-setwin` 规则 2 处），自绘 X 触发面板层关闭 |
| 尺寸/间距 | spacing token 4/8/12/16/24；内容高度按内容撑开，实测面板弹层内 `maxH=948px`、内容区无二次滚动，超限才内部滚动 |
| 面板融合 | `data-sm-ready` 标记 + `sm-embedded sm-w-sm 700px` 窄档；真实面板 layer `transform=none`、`setwin=none` |
| 单实例文案 | 「单实例」×16、「更换版本」×3、「面板集成」×11、「安装向导」×2 |
| 监控命中率 | 真实数据 97.6%（采集器存百分数，前端 `v<=1` 才 ×100，不再压平） |
| 无头验收 | 真实面板 **9/9 页签通过**（1.1.0 时期；1.1.3 起为 7 页签）、pageerror 0、console error 0；截图 `docs/assets/panel-*.png` |
| mock 验收 | 9/9 通过、0 报错；截图 `docs/assets/mock-*.png`；35 项交互断言全通过 |

### 1.9 弹层几何（1.1.1 修复）

面板把插件 HTML 注入到 `/software` 文档的 `.layui-layer` 里（不是 iframe），并按「初始内容高度 163px」做垂直居中：

| 视口 | 修复前 layer（top+height） | 修复后 layer | 结果 |
|---|---|---|---|
| 1366×768 | 303 + 758 = 1061 > 768 | top 54 / h 660 / bottom 714 | ✅ |
| 1390×903 | 370 + 893 = 1263 > 903 | top 63 / h 777 / bottom 840 | ✅ |
| 1440×900 | 369 + 890 = 1259 > 900 | top 63 / h 774 / bottom 837 | ✅ |
| 1920×1080 | 459 + 1070 = 1529 > 1080 | top 76 / h 929 / bottom 1005 | ✅ |

脚本：`scripts/dev/check-geometry.mjs`（四视口断言 `top>=0` 且 `top+height<=vh`）；截图 `docs/assets/geometry-*.png`。

### 1.9.9 版本自由选择（1.1.9）

| 项 | 结果 |
|---|---|
| 版本线 | 8.4（推荐）/ 9.7（最新 LTS）/ 8.0（EOL）/ 26.10（创新版），4 条全部可选 |
| 切换 8.0 | 补丁列表切到「8.0 线 · 共 10 个补丁」，预检请求体 `series=8.0&patch=8.0.46` |
| 预检 | 8.0.46（872MB）/ 8.4.13（834MB）/ 9.7.4（987MB）/ 26.10.0（1170MB）全部 ok |
| 后端 | `allowed_series()` 由 release_series 数据动态推导 |
| 单实例 | 已安装时安装入口禁用，提示先卸载 |

### 1.9.8 安装页补「重载」按钮（1.1.8）

- 安装页实例卡片按钮顺序实测：重启（`do=restart`）/ 重载（`do=reload`）/ 停止（`do=stop`），与服务页一致。
- 点击「重载」：无「指定参数无效」、实例保持运行中、pageerror 0。

### 1.9.7 服务操作参数冲突与停止图标（1.1.7）

- 根因：前端 POST 参数名 `action` 与面板 `run_exec` 的路由参数同名，被覆盖后命中 `ARGS_ERR`（指定参数无效!）。
- 修法：前端改传 `do`，后端按 `do → act → action` 兼容。
- 实测：`action=reload` → 面板返回「指定参数无效!」；`do=reload` → 插件返回「操作完成」。
- 真实面板四按钮：重启（toast「MySQL 重启完成」）、停止（状态→已停止）、启动（→运行中，Socket 就绪）、重载（FLUSH 成功）。
- 停止图标改为实心圆角方块（`fill=currentColor`），与启动/重启/重载风格统一。

### 1.9.6 配置体检评分块（1.1.6）

| 视口 | 环 | 评分块 | 卡高 | 配置页内容高 | 环内文字 | 文字重叠 |
|---|---|---|---|---|---|---|
| 1390×903 | 96×96 | 308×96 | 352 | 1589 | `76` | 无 |
| 1024×768 | 80×80 | 308×80 | 336 | 1616 | `76` | 无 |

改前：环 76×76，环内 `76`（291..319）与 `配置分`（319..330）紧贴下弧，右侧另重复一次分数。

### 1.9.5 右列 sticky 收尾（1.1.5）

- 右列 `position: sticky; top: 12px`，并 `max-height: calc(内容区高 - 24px); overflow-y: auto`；
  页面滚动 600px 后右列 `top` 不变，三张卡均可通过右列内部滚动到达。
- 右列可见框：1390×903 = 614px、1920×1080 = 766px；内容合计 987px（内部滚动）。
- 本版同时把仓库 / 发布包 / 面板三者对齐（1.1.4 发布包为中间构建）。

### 1.9.4 配置页高度与弹层宽度（1.1.4）

| 项 | 1.1.3 | 1.1.4 |
|---|---|---|
| 配置页内容高（1390×903） | 2715px | 1597px（−41%） |
| 配置页滚动范围 | 2077px | 959px（−54%） |
| 左列 / 右列 | 1596 / 2687 | 1569 / 711（左列空白消失） |
| 右侧卡片高度 | 783 / 1073 / 642 / 140 | 236 / 200 / 243（快照+运行时合并） |
| 弹层宽度 | 1000 | 1200（1024 视口收敛 984） |
| 五视口几何 | PASS | **PASS** |

合并卡功能：快照页签显示 8 份快照、可回滚；运行时变量页签加载 200 个变量并可逐项修改；pageerror 0。

### 1.9.3 页签收敛与体检填入（1.1.3）

| 项 | 结果 |
|---|---|
| 页签 | **7 个**：概览 / 安装 / 服务 / 用户 / 配置 / 监控 / 日志（「数据库」「备份」交回面板） |
| 真实面板「填入」 | 点击后用 DOM 实测：行数 **42 → 42**（未新增），`bind-address` 行进入「待保存」，
  toast「已填入待保存（修改 bind-address）」，无 `bind_address` 下划线新参数 |
| 后端保存等价匹配 | `cnf_save` 传 `bind_address` 只改 `bind-address` 一行：行数 **48 → 48**，值正确更新 |
| 建议项契约 | `fix` = `{key:'bind-address', value:'127.0.0.1', section:'[mysqld]', exists:true, reason:…}`；
  `innodb_buffer_pool_size` 的裸字节数转 `37G` |
| 监控「网络流量」 | 容器宽 968，卡片宽 968，右边界 gap **0**（整行铺满） |
| 无头验收 | 真实面板 **7/7 页签通过**、pageerror 0、console error 0 |

### 1.10 弹层宽度与纵向滚动（1.1.2）

| 视口 | 弹层 left / width | 期望宽度 | 内容溢出（700px → 1000px） |
|---|---|---|---|
| 1024×768 | 20 / 984 | min(1000, vw-40)=984 | 1443px → 501px（−65%） |
| 1366×768 | 183 / 1000 | 1000 | 1443px → 501px（−65%） |
| 1390×903 | 195 / 1000 | 1000 | 1326px → 384px（−71%） |
| 1440×900 | 220 / 1000 | 1000 | 1326px → 387px（−71%） |
| 1920×1080 | 460 / 1000 | 1000 | 1326px → 232px（−82%） |

宽档布局：概览为「面板集成 + 健康检查」两列，面板集成卡内路径完整换行显示；
启动期 `[data-tab]` 节点替换次数 **0**（此前为 2 次，会造成点击被 detach）。

### 1.11 发布产物

| 项 | 值 |
|---|---|
| 发布包 | `dist/sql_manager-1.1.1.zip`，317,980 字节，43 个条目，顶层 `sql_manager/` |
| sha256 | `346f0770c0c805622d617f31feb2e7ae1e6e58cbe638d8dbb1fd60937f3b7efc` |
| GitHub Release | <https://github.com/gongjing666/sql-manager/releases/tag/v1.1.1>（zip + .sha256） |
| 远端一致性 | 重新下载的资产与本地 zip 字节一致，sha256 相同 |
| 面板原生页面 | `docs/assets/panel-native-database-page.png`（面板「数据库」页显示 `panel_demo_db`） |

---

# 1.0.0 历史记录（多版本并存，已被 1.1.0 取代）
（VERIFICATION）

> 环境：Debian GNU/Linux 13 (trixie) / x86_64 / 48 核 / 62GB / gcc 14.2 / cmake 3.31.6，
> 宝塔面板 **v13.2.0**，`/www/server/panel`，监听 `0.0.0.0:2233`，安全入口 `/bilibili`。
> 验证日期：2026-12-14。三条独立链路：**真实 MySQL 安装** / **面板 API** / **无头浏览器**。

## 1. 真实 MySQL 安装（官方二进制）

### 1.1 下载与校验

| 项 | 值 |
|---|---|
| 版本 | MySQL **8.4.13**（LTS，2026-10-20 发布） |
| 包 | `mysql-8.4.13-linux-glibc2.28-x86_64.tar.xz`（**834,116,500** 字节） |
| 官方 MD5（从 `<url>.md5` 拉取） | `a9df9b2879009eb0bfdb9ece3315a3b1` |
| 本地 MD5（安装器计算） | `a9df9b2879009eb0bfdb9ece3315a3b1` → **一致** |
| GPG 签名 | `Signature made Thu 01 Oct 2026 06:46:25 PM CST`，key `BCA43417C3B485DD128EC6D4B7B3B788A8D3785C`（MySQL Release Engineering），**Good signature** |

任务日志（`/www/server/sql_manager/jobs/install-8413-20261214-134709/task.log`）关键行：

```text
[13:47:08] 开始安装 MySQL 8.4.13（端口 3306，方式 binary）
[13:47:08] 复用已下载的 .../cache/downloads/mysql-8.4.13-linux-glibc2.28-x86_64.tar.xz
[13:47:09] MD5 校验：官方 a9df9b28… / 本地 a9df9b28… -> 一致
[13:47:11] GPG 签名校验：通过
[13:47:12] 动态库自检通过（ldd 无缺失）
[13:47:13] 数据目录已初始化，跳过 --initialize-insecure（断点重试路径）
[13:47:14] 服务已启动，socket=/www/server/mysql_mgr/run/8.4.13/mysql.sock
[13:47:14] 已设置 root@localhost 密码（20 位）
[13:47:14] root 新凭据回连验证通过
[13:47:14] MySQL 8.4.13 安装完成（端口 3306）
```

### 1.2 运行态

```text
$ systemctl is-active sql-manager-mysql-8_4_13.service
active
$ ss -lntp | grep 3306
LISTEN 0 500 0.0.0.0:3306 0.0.0.0:* users:(("mysqld",pid=414621,fd=19))
$ mysql --socket=/www/server/mysql_mgr/run/8.4.13/mysql.sock -uroot -p'***' -e 'SELECT VERSION(), @@max_connections, @@innodb_buffer_pool_size'
8.4.13   800   8589934592
```

### 1.3 业务冒烟（全部通过后端接口执行，非手工 SQL）

| 操作 | 接口 | 结果 |
|---|---|---|
| 建库 | `db_create` | `app_db`（utf8mb4_0900_ai_ci）、`demo_db` |
| 建表写数 | — | `orders` 500 行（含 JSON 列与两个索引）、`customers` 100 行、`events` 200 行 |
| 聚合查询 | `sql_query` | `SELECT status,COUNT(*),SUM(amount) … GROUP BY status` 2ms 返回 |
| 写入拦截 | `sql_query` | `DELETE FROM app_db.orders` 被拒（只读查询台） |
| 表操作 | `table_action` | `ANALYZE TABLE app_db.orders` 完成 |
| 建用户 | `user_create` | `app_user@%`（caching_sha2_password，按库 4 项权限）、`report_ro@localhost`（只读） |
| 授权/改密/锁定 | `user_grant` / `user_password` / `user_lock` | 均成功 |
| 逻辑备份 | `backup_start` | 2 份：全库（3 表）与单库 `app_db`（2 表） |
| 备份校验 | `backup_verify` | `gzip -t` + sha256 复核通过（sha256 `9de5a061…`、`6941fc49…`） |
| 恢复 | `backup_restore` | 单库备份恢复到新库 `app_db_restored`，`orders` 500 行 |
| 配置保存 | `cnf_save` | 3 项写入 + 自动快照 `20261214-135525-pre-save`，`innodb_buffer_pool_size` 提示需重启 |
| 重启生效 | `service_action(restart)` | `max_connections=800`、`innodb_buffer_pool_size=8G` 在 `SHOW GLOBAL VARIABLES` 生效 |
| 配置体检 | `cnf_diagnose` | 76 分；缓冲池占比偏低（62GB 主机仅给 8G）被标 risk 并给出建议值 |
| 监控 | `monitor_snapshot` | 采集器 75 条样本，5m 窗口聚合 48 点 |

### 1.4 源码构建（MySQL 9.7.4 LTS，多版本并存）

同一台机器上用插件自己的构建流水线编译第二个版本，验证「源码构建 + 多版本并存」：

```bash
/www/server/panel/pyenv/bin/python3 bin/btsm install 9.7.4 --method source --port 3307
```

| 项 | 结果 |
|---|---|
| 源码包 | `mysql-9.7.4.tar.gz` 409.6 MB（`cdn.mysql.com/Downloads/MySQL-9.7/`） |
| 依赖补全 | 自动安装缺失的 `numactl`（其余依赖已满足） |
| cmake | 16 个参数（`-DCMAKE_INSTALL_PREFIX`/`-DMYSQL_DATADIR`/`-DWITH_SSL=system`… ）配置通过 |
| 编译 | `make -j16`，4040+ 行输出，100% 完成（含 `innobase`、`sql_main` 全量目标） |
| 安装 | `make install` → `/www/server/mysql_mgr/9.7.4` |
| 初始化 | `mysqld --initialize-insecure` + systemd 单元 + 随机 root 密码 + 回连校验 |
| 耗时 | **938 秒（15.6 分钟）**，manifest 记录 `jobs=16`、`deps_installed=["numactl"]` |
| 运行态 | `SELECT VERSION()` → `9.7.4-sm`，端口 3307，PID 447928 |

两版本并存时的 `versions()` 输出：

```text
9.7.4   9.7  port=3307 status=running origin=source  uptime=51s   size=2.1GB
8.4.13  8.4  port=3306 status=running origin=binary  uptime=1554s size=2.1GB
```

## 2. 面板 API（真实面板，非 mock）

```bash
/www/server/panel/pyenv/bin/python3 scripts/dev/panel-session.py --check
#   面板首页 http://127.0.0.1:2233/ -> HTTP 200
#   sql_manager ping -> HTTP 200 status=true

NODE_PATH=/root/dsh-browser-tools/node_modules node scripts/dev/api-check.mjs \
  --plugin sql_manager --methods ping,get_env,…（共 32 个）--param ver=8.4.13 \
  --json docs/assets/api-check.json
#   汇总：32/32 方法通过，0 失败，退出码 0
```

| 指标 | 值 |
|---|---|
| 覆盖方法 | 32 个（基础/版本/安装/任务/服务/配置/库表/用户/备份/监控/日志/卸载） |
| 通过率 | 32/32 |
| 单请求耗时 | 8–96 ms（`version_detail` 96ms 最慢，仍远低于面板超时） |
| 证据文件 | [`docs/assets/api-check.json`](assets/api-check.json) |

## 3. 无头浏览器（真实面板）

```bash
/www/server/panel/pyenv/bin/python3 scripts/dev/panel-session.py --check   # 会话 + API 探测
cd /root/DSH/BT/SQL Manager && NODE_PATH=/root/dsh-browser-tools/node_modules \
  node scripts/dev/e2e-panel.mjs --tabs
```

执行链路：打开面板首页 → 软件商店点击「数据库管理器」卡片 → 面板把 `index.html` 注入 `/software` 的 DOM
（不是 iframe src）→ 在注入文档中定位 `#sm-root` → 依次点击 9 个 `[data-tab]` 页签并断言内容非空。

| 页签 | 结果 | 内容长度 | 耗时 ms | 截图 |
|---|---|---|---|---|
| overview 概览 | ✅ | 777 | 648 | `panel-overview.png` |
| install 安装 | ✅ | 1436 | 619 | `panel-install.png` |
| service 服务 | ✅ | 2579 | 629 | `panel-service.png` |
| database 数据库 | ✅ | 382 | 612 | `panel-database.png` |
| user 用户 | ✅ | 634 | 641 | `panel-user.png` |
| backup 备份 | ✅ | 238 | 610 | `panel-backup.png` |
| config 配置 | ✅ | 2586 | 630 | `panel-config.png` |
| monitor 监控 | ✅ | 977 | 653 | `panel-monitor.png` |
| logs 日志 | ✅ | 2429 | 629 | `panel-logs.png` |

**汇总：9/9 通过；pageerror 0；console error 0；退出码 0。**
终版构建信息：`{"version":"1.0.0","hash":"cee3e2a8441e","built_at":"2026-12-14T06:26:00Z"}`，`index.html` 382,415 字节（源：app.js 5,455 行 / app.css 945 行 / charts.js 526 行 / template 37 行）。

真实数据核对（概览页）：健康分 90/100，告警「缓冲池命中率偏低（96.48%）→ 考虑增大 innodb_buffer_pool_size」
与后端 `get_overview` 返回一致；实例卡显示 端口 3306、库 3、用户 9、数据目录 2.11 GB 均来自真实实例。

### 3.1 前端 mock 模式（离线演示）

`?mock=1` 用内置演示数据渲染全部 9 页签，用于无后端环境的截图与评审：

```bash
NODE_PATH=/root/dsh-browser-tools/node_modules node scripts/dev/e2e-panel.mjs --mock --tabs
```

截图见 `docs/assets/mock-*.png`。

## 3.1 备份 / 恢复补充验证

| 项 | 结果 |
|---|---|
| 逻辑备份（全库） | `8.4.13-20261214-134839-2db.sql.gz`，3 表，sha256 `9de5a061…`，`gzip -t` 通过 |
| 逻辑备份（单库） | `8.4.13-20261214-134839-1db.sql.gz`，2 表，sha256 `6941fc49…` |
| 物理备份 | `8.4.13-20261214-140043-physical.tar.gz`，1.9 MB，1.9 秒（FTWRL 短锁窗口） |
| 恢复（跨库改名） | 单库备份 → 新库 `app_db_restored`，`orders` 500 行，`mysql` 客户端流式导入 |
| 备份校验 | `backup_verify` 复核 sha256 + gzip 完整性，写入 `.json` 元信息 `verified=true` |
| 保留策略 | 按 `keep` 份数自动清理，删除记录写入任务日志 |
| 计划备份 | `backup_schedule` 写 `/etc/cron.d/sql_manager_8_4_13`，含引号路径，`next_run` 计算正确 |

## 3.2 面板「导入插件」真实链路

面板安装第三方插件是两步，脚本 `scripts/dev/import-plugin.sh` 按真实流程调用：

```text
1) POST /plugin?action=update_zip  (multipart 上传 zip)
   -> 面板解压到 /www/server/panel/temp/sql_manager，返回 {name, versions, tmp_path, size}
2) POST /plugin?action=input_zip   (tmp_path=..., plugin_name=sql_manager)
   -> cp 到 /www/server/panel/plugin/sql_manager
   -> chmod -R 600、set_pyenv、执行 bash install.sh install
   -> 复制 icon.png/icon.svg 到 BTPanel/static/img/soft_ico/ico-sql_manager.*
```

实测输出（占位前端阶段已跑通，正式包同流程）：

```text
==> 1/2 上传 sql_manager-import-test2.zip
    tmp_path=/www/server/panel/temp/sql_manager name=sql_manager
==> 2/2 安装（复制到 plugin/ 并执行 install.sh）
== 初始化 sql_manager ==
图标已同步：ico-sql_manager.png / ico-sql_manager.svg（两处静态目录）
==> 图标 ico-sql_manager.png 5528 字节 / .svg 1528 字节
```

导入后 `POST /plugin?action=getConfigHtml&name=sql_manager` 返回 HTTP 200 且内容为插件 `index.html`。
软件商店列表（`getPluginList`）第 3 页出现：

```json
{"name":"sql_manager","title":"数据库管理器","versions":[{"version":"1.0.0","status":true}],"id":0,"pid":1035}
```

## 3.3 前后端契约联调中修复的问题

真实面板渲染后逐个页签比对，发现并修复的字段/语义不一致（均已复测）：

| # | 现象 | 根因 | 修复 |
|---|---|---|---|
| 1 | 配置页 my.cnf 显示「未找到」 | 后端 `sections` 返回数组，契约与前端是「段名 → 条目数组」对象 | `cnf_get` 改为对象 + `order`/`includes`/`blocks` |
| 2 | 数据库「最近更新」全为 `--` | 后端返回 datetime 字符串，前端 `fmtTime` 按 unix 秒解析 | SQL 改 `UNIX_TIMESTAMP()`，库/表/用户时间字段统一秒 |
| 3 | 用户页「最近访问」显示「NaN 天前」 | `password_last_changed` 是字符串 | 改为 `UNIX_TIMESTAMP` 秒 |
| 4 | 监控页误报「采集器未运行」 | `monitor_status` 字段平铺，前端读 `observer.*` | 增加嵌套 `observer` 对象，保留顶层兼容 |
| 5 | 备份页显示「0 B 可用」 | 前端读 `limits.free_bytes`，后端未返回 | `backup_policy.limits` 补 `free_bytes/total_bytes/backup_dir_bytes` |
| 6 | 安装预检「可用内存」为空 | 前端读 `plan.memory.available`，后端给的是数字 | 改为 `{total, available}` |
| 7 | 概览库数/用户数恒为 0 | `_version_row` 读注册表里从未写入的字段 | 对运行中实例实时统计（60 秒缓存） |
| 8 | 8.4/9.7 显示 EOL、8.0 不显示 | 徽标按 `eol` 日期非空判断；`releases.series` 缺 `is_eol` | 新增 `is_eol` 布尔（versions 与 series 都有），前端只认 `is_eol` |

## 4. 真实环境暴露并修复的缺陷（附根因）

| # | 现象 | 根因 | 修复 |
|---|---|---|---|
| 1 | `mysqld: error while loading shared libraries: libaio.so.1` | Debian 13 的 t64 迁移只提供 `libaio.so.1t64` | 安装器 `ldd` 自检 + 自动补 `libaio.so.1` 兼容软链（ABI 未变），并写入 manifest |
| 2 | mysqld 启动即退出：`Failed to open required defaults file` | my.cnf/运行目录在 `/www/server/sql_manager`（0700 root），`mysql` 用户不可达 | 每版本运行目录改为 `/www/server/mysql_mgr/run/<ver>`（mysql:mysql 0750），my.cnf chown mysql |
| 3 | 面板中改子模块代码不生效 | 面板 `public.mod_reload()` 只重载插件主模块 | 主模块导入时主动 `importlib.reload` 全部 `sm_*` 兄弟模块 |
| 4 | `CREATE USER 'x'@'%'` 报 `not enough arguments for format string` | pymysql 在空参数时仍对 SQL 做 `%` 格式化 | 空参数统一传 `None` |
| 5 | `db_list` 返回「错误的响应」 | 查询结果含 `datetime`，面板 `jsonify` 无法序列化 | 查询层统一 `jsonable_row()` 转换 datetime/Decimal/bytes |
| 6 | information_schema 查询 1064 | `tables` / `rows` 是 MySQL 保留字当别名 | 改用 `tbl_count` / `row_est`，再在 Python 侧映射回 API 字段 |
| 7 | 配置保存后实例起不来 | `os.replace` 写 my.cnf 后属主变回 root | 保存/回滚统一 `_own_for_mysql()` 修属主 |
| 8 | 采集器 systemd 单元反复失败 | 开发目录路径含空格，systemd 拆词 | 生成无空格包装脚本 `/usr/local/bin/sm-observer`，单元只引用它 |
| 9 | 重启后立刻查询全 0 | systemd `start` 返回时 mysqld 尚未 ready | `service_action` 启动后轮询 `db_ping` 直到就绪或超时，并返回 `ready` |

## 5.1 面板真实导入安装（发布包）

用最终发布包走面板两步安装（与用户在软件商店点「导入插件」等价）：

```text
$ ./scripts/dev/import-plugin.sh --zip dist/sql_manager-1.0.0.zip
==> 1/2 上传 sql_manager-1.0.0.zip
    tmp_path=/www/server/panel/temp/sql_manager name=sql_manager
==> 2/2 安装（复制到 plugin/ 并执行 install.sh）
{"status": true, "msg": "安装成功!"}
== 初始化 sql_manager ==
图标已同步：ico-sql_manager.png / ico-sql_manager.svg（两处静态目录）
==> 图标 ico-sql_manager.png 5528 字节 / .svg 1528 字节
```

导入后 `POST /plugin?action=getConfigHtml&name=sql_manager` 返回 382,415 字节 HTML，
与仓库 `sql_manager/index.html` **md5 完全一致**，内含 `hash":"cee3e2a8441e"`。

## 5.2 发布产物

| 项 | 值 |
|---|---|
| 发布包 | `dist/sql_manager-1.0.0.zip`（296,641 字节，zip 顶层为 `sql_manager/`，43 个条目） |
| 校验值 | `sha256 5542a0d67286f79a07368c791e900817cf6d2926f2a17badfbe15a7302c34d9b`（`sha256sum -c` 通过） |
| GitHub 仓库 | <https://github.com/gongjing666/sql-manager>（4 个提交，`main` + tag `v1.0.0`） |
| GitHub Release | <https://github.com/gongjing666/sql-manager/releases/tag/v1.0.0>（zip + .sha256 两个附件，可下载） |

## 6. 文档与代码一致性自检

脚本比对 `docs/API.md` 声明的方法与后端主类实际公开方法：

```text
API.md 声明方法: 66（另 5 个是表格里的字段名，非方法）
后端公开方法 : 67
文档有但代码没有: []
代码有但文档没写: []
签名不符合面板约定（需 def m(self, args=None)）: []
```

`btsm` CLI 8 个子命令（versions / status / backup list / config diagnose / db list / monitor / logs / jobs）
在真实实例上均返回正常数据。

## 5. 复现命令

```bash
# 1) 安装（真实）
cd /www/server/panel/plugin/sql_manager
/www/server/panel/pyenv/bin/python3 bin/btsm install 8.4.13
/www/server/panel/pyenv/bin/python3 bin/btsm jobs <job_id>
/www/server/panel/pyenv/bin/python3 bin/btsm status 8.4.13

# 2) 面板 API
/www/server/panel/pyenv/bin/python3 scripts/dev/panel-session.py --check
NODE_PATH=/root/dsh-browser-tools/node_modules node scripts/dev/api-check.mjs \
  --plugin sql_manager --methods ping,get_overview,db_list --param ver=8.4.13

# 3) 无头浏览器
NODE_PATH=/root/dsh-browser-tools/node_modules node scripts/dev/e2e-panel.mjs --tabs

# 收尾：删除临时面板会话
rm -f /tmp/bt-panel-cookie.json
```