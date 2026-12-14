# 架构（ARCHITECTURE）

> 目标：一个宝塔面板第三方插件管理**所有** MySQL 实例——官方二进制安装 / 源码构建、配置、服务、
> 库表、用户权限、备份恢复、监控。设计约束来自面板集成契约（见 [PANEL-FINDINGS.md](PANEL-FINDINGS.md)）。

## 1. 面板集成契约（决定架构的三条硬约束）

| 约束 | 后果 |
|---|---|
| 面板是 **gevent 单线程** WSGI 进程，所有 HTTP 请求串行 | 后端方法必须毫秒级返回；安装/编译/备份/恢复全部交给 `bin/` 下的独立进程 |
| 面板按 `plugin/<name>/<name>_main.py` 里的同名类反射调用方法 | 主类固定为 `class sql_manager_main`；方法名即前端 `s=` 参数 |
| 插件页由 `POST /plugin?action=getConfigHtml&name=sql_manager` 返回并**注入 `/software` DOM** | 前端必须自包含、根节点 `#sm-root` 作用域隔离、不得在 body 另建根 |

调用链：

```text
浏览器 #sm-root  --fetch(POST /plugin?action=a&name=sql_manager&s=<method>)-->
  panelPlugin.a() -> PluginLoader.plugin_run() -> sql_manager_main().<method>(args)
         |                                                       |
         |  长任务：create job dir + spawn bin/sm_*.py              | 读状态文件
         v                                                       v
  /www/server/sql_manager/jobs/<job_id>/{job.json,state.json,task.log}
```

## 2. 目录布局

```text
sql_manager/                     # 插件本体（zip 顶层目录，名字必须等于插件名）
├── info.json                    # 面板元信息（id/title/name/versions/shell/checks）
├── install.sh                   # 安装钩子：建目录、图标、btsm 软链、采集器
├── uninstall.sh                 # 卸载钩子：停采集器（数据一律保留）
├── index.html                   # 前端产物（由 static/ 构建，自包含）
├── sql_manager_main.py          # 主类：面板反射入口 + 基础端点 + 任务 + 日志
├── sm_core.py                   # 共享层：路径/注册表/文件锁/进程/MySQL 客户端/服务/systemd/任务
├── sm_inst.py                   # 版本矩阵、发布列表、依赖预检、安装预检、卸载
├── sm_svc.py                    # 服务管理 + my.cnf 行级解析/校验/体检/快照/运行时变量
├── sm_db.py                     # 库、表、只读 SQL 查询台
├── sm_user.py                   # 用户、权限、锁定、认证插件
├── sm_bak.py                    # 备份列表/启动/恢复/校验/计划
├── sm_mon.py                    # 监控快照/诊断/InnoDB/复制
├── bin/                         # 独立进程与 CLI（不随面板请求运行）
│   ├── sm_install.py            # 官方二进制安装 worker
│   ├── sm_build.py              # 源码构建 worker
│   ├── sm_backup.py             # 备份 worker（逻辑/物理）
│   ├── sm_restore.py            # 恢复 worker（含失败回滚）
│   ├── sm_releases.py           # 刷新版本列表（官方 .md5 + HEAD）
│   ├── sm_backup_cron.py        # /etc/cron.d 计划备份入口
│   ├── sm_observer.py           # 监控采集器（5 秒采样 -> sqlite）
│   ├── observer.sh              # 采集器安装/启停（systemd 优先，nohup 兜底）
│   └── btsm                     # 命令行（对齐参考项目的 btphp）
├── data/                        # 只读知识库（版本线/解包校验值/my.cnf 变量/预设档/依赖矩阵/权限目录）
├── static/                      # 前端源码（app.css / app.js / charts.js / index.template.html）
└── icon.png|icon.svg
```

## 2.1 v1.1.0 架构变更：单实例 + 面板接管

1.0.0 用「一补丁一目录」的多实例模型（`/www/server/mysql_mgr/<patch>`）。1.1.0 起改为**单实例**，
并接管面板硬编码的标准路径，使面板原生「数据库」功能直接可用：

| 项 | 路径 | 谁依赖 |
|---|---|---|
| basedir | `/www/server/mysql` | 面板 `panelPlugin.py`、`tools.py`、`panelTask.py`、`database_tool/mysql.py` |
| datadir | `/www/server/data` | 面板数据库页、备份 |
| socket | `/tmp/mysql.sock` | 面板 `db_mysql.py`（先读 `/etc/my.cnf` 的 socket，缺省回落到它） |
| port | `3306` | 面板 `db_mysql.py` |
| 配置文件 | `/etc/my.cnf`（首段 `[mysqld]`） | 面板 `public.CheckMyCnf()` 检测到 `[mysqld]` 后不再覆盖 |
| 服务脚本 | `/etc/init.d/mysqld` | 面板 `tools.py`（stop/start）、`script/restart_database.py`（restart） |
| 版本标记 | `/www/server/mysql/version.pl` | 面板版本识别 |
| root 凭据 | 面板库 `data/db/panel.db` 的 `config.mysql_root` | 面板 `db_mysql.py` 连接用 |

**注册表随之简化**：`versions` 最多一个条目，`ports` 只有 `3306`；
安装前 `install_check` 会把「已存在实例」列为 blocker，必须先卸载才能换版本。

**面板集成自检**：`panel_status()` 逐项检查上表 7 个条件并给 0–100 分，`panel_repair()` 幂等补齐。

## 3. 运行时布局（重装插件不丢）

```text
/www/server/mysql/                     # basedir（面板标准路径；v1.1.0 起单实例）
├── bin/mysqld                         # 面板 database_tool 用这里的客户端
└── version.pl                         # 面板识别版本
/www/server/data/                      # datadir（mysql-error.log / slow.log / mysql-bin.*）
/etc/my.cnf                            # 面板读 socket/port
/etc/init.d/mysqld                     # 面板起停服务
/tmp/mysql.sock                        # 面板连接用的 socket
/www/server/sql_manager/               # 插件运行目录（0700 root）
├── db/registry.json                   # 版本登记、端口表、root 凭据（0600）
├── db/monitor.sqlite3                 # 采集器时序库（7 天保留）
├── jobs/<job_id>/                     # 任务：job.json / state.json / task.log
├── backups/<ver>/                     # 备份文件 + .json 元信息（sha256/库/表数）
├── snapshots/<ver>/                   # my.cnf 快照 + 元信息
├── builds/<ver>/manifest.json         # 安装/构建清单（来源、校验值、cmake 参数、耗时）
├── cache/downloads/                   # 安装包缓存（重试复用）
├── logs/{audit.jsonl,observer.log}    # 审计与采集日志
└── tmp/                               # 临时凭据文件（0600，用完即删）
```

**1.1.0 起**：实例直接使用面板标准路径（basedir `/www/server/mysql`、datadir `/www/server/data`、
socket `/tmp/mysql.sock`），不再需要额外的 run 目录；socket 放在 `/tmp` 是面板 `db_mysql.py` 的约定。

## 4. 注册表（registry.json）

```json
{
  "schema": 2,
  "versions": {
    "8.4.13": {
      "v": "8.4.13", "series": "8.4",
      "root_user": "root", "root_password": "<20 位随机>",
      "origin": "binary|source|installing|failed", "installed_at": 1797227234
      // 路径不落库：一律由 core.version_record() 计算为面板标准路径
    }
  },
  "ports": {"3306": "8.4.13"},
  "default": "8.4.13",
  "observer": {"enabled": true},
  "backups": {"8.4.13": {"enabled": true, "cron": "0 3 * * *", "keep": 7}}
}
```

- 文件权限 `0600`，目录 `0700`；凭据只在本机、只被 root 与插件读取。
- 所有读写走 `core.update_registry()`（`fcntl` 文件锁 + 原子 `os.replace`），避免并发覆盖。

## 5. 安装流水线（bin/sm_install.py，v1.1.0 单实例）

```text
install_check（毫秒级，本地判断）
  ├─ 版本合法性 / 是否已装 / 端口占用 / 磁盘(≈2.2×包体) / glibc 门槛 / systemd / 依赖
  └─ 返回 blockers（阻断）与 warnings（提示）
install_start -> 注册表占位(origin=installing) + 建任务目录 + spawn worker
worker（独立进程，逐步写 state.json，前端轮询进度与日志）
  1 download      带进度下载到 cache/downloads（已存在则复用）
  2 verify        拉官方 .md5 比对 + gpg --verify 分离签名（MySQL Release 公钥）
  3 extract       tar.xz 解压到 <basedir>.extract，再原子 mv 到 basedir
  4 config        写 /etc/my.cnf（预设档 + 主机内存收敛；首段 [mysqld]，面板不会覆盖）
  5 compat         ldd 自检；Debian 13 把 libaio.so.1t64 补成 libaio.so.1（ABI 未变）
  6 initialize    mysqld --initialize-insecure（root 空密码，仅本机 socket 可达）
  7 service       写 /etc/init.d/mysqld（+ systemd mysqld.service）-> start -> 等 socket/port 就绪
  8 secure        ALTER USER root 设随机密码 + 建 root@127.0.0.1/::1/% + 新凭据回连校验
  8.5 panel       写 version.pl / init.d -> 写面板 config.mysql_root -> panel_recognized() 自检
  9 register      写 builds/<ver>/manifest.json 与 registry（origin=binary）
```

失败时：`state.status=failed` + 注册表 `origin=failed`；目录保留，便于 `resume=1` 断点重试
（复用已解包与已初始化数据目录），也便于用户排查。

源码构建（`bin/sm_build.py`）走同一后半段：装分发版依赖 -> 下载源码 -> cmake -> make -jN -> make install
-> 复用 `sm_install` 的 config/compat/initialize/service/secure。

## 6. 配置管理（sm_svc.CnfFile）

- **行级模型**：保留注释、空行、未知段落与原始顺序；改动只重写命中行或插入到目标段落末尾。
- **校验**：变量名白名单正则 + 知识库类型校验（size/num/bool/enum/range），插件托管参数（basedir/datadir/socket/pid_file）禁止手改。
- **生效分级**：静态参数（buffer pool、redo、port、log_bin…）提示需重启；其余提示重载。
- **快照**：保存前自动快照（`snapshots/<ver>/<ts>-<note>.cnf` + `.json`），回滚前再快照一次当前文件。
- **体检**：读运行时 `SHOW GLOBAL VARIABLES` 与主机内存，给出 0–100 分与逐项 `fix{key,value,reason}`，前端可一键填入。

## 7. 备份与恢复

| 类型 | 实现 | 一致性 | 恢复 |
|---|---|---|---|
| 逻辑 | `mysqldump --single-transaction --quick --routines --events --triggers --hex-blob` + gzip | 不锁表（InnoDB 一致性快照） | `mysql` 客户端流式导入；可指定目标库并剥离 `CREATE DATABASE`/`USE` |
| 物理 | `FLUSH TABLES WITH READ LOCK` + `tar czf datadir` + `UNLOCK TABLES` | 短锁 + 文件级一致 | 停服务 -> 当前 datadir 改名为 `.bak-<ts>` -> 解包 -> chown -> 启动；失败自动回滚 |

- 每个备份旁写 `<file>.json`：`sha256/size/databases/tables/created_at/verified`。
- `backup_verify` 用 `gzip -t` 做完整性校验并复核 sha256；`backup_start` 成功后按 `keep` 份数自动清理旧备份。
- 计划备份写 `/etc/cron.d/sql_manager_<ver>`，由 `bin/sm_backup_cron.py` 创建同一条任务流水线。

## 8. 监控（bin/sm_observer.py -> sqlite）

- 独立守护进程每 **5 秒** 对每个运行中的实例采样 `SHOW GLOBAL STATUS`，算出一阶速率与派生指标后写入
  `db/monitor.sqlite3` 的 `samples(ts, ver, qps, tps, conns, threads_running, bps_in, bps_out, slow,
  `selects, inserts, updates, deletes, hit_rate, tmp_disk_ratio, deadlocks, uptime)`。
- 保留 7 天（每小时清理一次）；`monitor_snapshot` 按 `range` 分桶聚合（5m 原样 / 1h 30s / 6h 2min / 24h 5min）。
- 采集器与面板完全解耦：面板重启不影响采样，采集器崩溃由 systemd 拉起；关闭开关写在注册表 `observer.enabled`。
- `monitor_diagnose` 逐项检查：采集器启用/进程/库文件/样本新鲜度/实例状态/慢日志/该版本时间序列。

## 9. 安全模型

| 面 | 措施 |
|---|---|
| 写操作 | 所有变更方法先过 `_require_admin()`（`session.uid == 1`）；CLI/任务进程无请求上下文时放行 |
| root 凭据 | 每实例安装时生成 20 位随机密码，存 `registry.json`（0600），不回显到日志；下载/备份临时凭据文件 0600 用完即删 |
| SQL 执行 | 面板内所有 SQL 走 **pymysql 参数化**；`sql_query` 仅允许 `SELECT/SHOW/EXPLAIN/DESC/WITH`，拒绝多语句与写关键字 |
| 危险操作 | 删库要 `confirm=<库名>`、删表要 `confirm=<表名>`、删 root 要 `confirm=root`、删备份/卸载要 `confirm=1` |
| 路径 | 卸载删除前校验路径必须是 `/www/server/mysql` 或 `/www/server/data`，拒绝越界删除 |
| 审计 | 所有写操作追加 `logs/audit.jsonl`（ts/uid/action/detail） |
| 网络 | 安装默认 `bind-address = 0.0.0.0`（面板需远程管理），体检页对公网暴露给出 warn 并给修复建议 |

## 10. 设计取舍与已知限制

- **接管面板 MySQL 标准路径**（1.1.0 起）：装到 `/www/server/mysql` 并写面板凭据，换来面板「数据库」「网站」「备份」原生功能直接可用；代价是**只允许一个实例**，且会接管 `/etc/my.cnf`。
- **物理备份不是 XtraBackup**：一致性靠 `FLUSH TABLES WITH READ LOCK` 的短锁窗口，TB 级实例建议外接 XtraBackup / 云快照。
- **源码构建未在 CI 全量验证**：本机实测到「依赖安装 + cmake 配置 + 编译启动」链路（见 VERIFICATION），跨发行版仍以依赖矩阵为准。
- **单实例**：同一时间只管理一个 MySQL（面板路径只有一份）；换版本必须先卸载，备份与快照历史保留。