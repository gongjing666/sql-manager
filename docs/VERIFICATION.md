# 验证记录（VERIFICATION）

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

## 3. 无头浏览器

（待前端 `index.html` 生成后补：真实面板 9 页签 + mock 9 页签截图与断言结果）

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
