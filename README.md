# SQL Manager（sql_manager）— 数据库管理器

宝塔面板第三方插件：**一个插件管理所有 MySQL 实例**——官方二进制安装 / 源码构建、版本矩阵、
my.cnf 配置与体检、服务与进程、库表与用户权限、逻辑/物理备份与恢复、实时监控。

> 当前正式版 **1.1.0**（2026-12-14）：**只管理一个 MySQL 实例，并接管面板标准路径**，
> 面板「数据库」页可直接建库/删库/改密。变更见 [CHANGELOG.md](CHANGELOG.md)，
> 发布包与下载见 <https://github.com/gongjing666/sql-manager/releases/latest>。
> 非宝塔官方插件。

## 与面板的关系（v1.1.0 重点）

插件安装的 MySQL **就是面板的 MySQL**：安装到 `/www/server/mysql`、数据在 `/www/server/data`、
配置写 `/etc/my.cnf`、服务脚本 `/etc/init.d/mysqld`、版本标记 `/www/server/mysql/version.pl`，
并把 root 密码写入面板库 `config.mysql_root`。因此面板原生功能全部直接可用：

| 面板能力 | 依赖 | 实测 |
|---|---|---|
| 「数据库」页列出库 | `db_mysql.py` 读 `/etc/my.cnf` socket + `config.mysql_root` | ✅ 列出 |
| 面板新建数据库 | `database.py AddDatabase` | ✅ 返回「添加成功」 |
| 面板删除数据库 | `database.py DeleteDatabase` | ✅ 返回「删除成功」 |
| 服务管理/重启数据库 | `/etc/init.d/mysqld` | ✅ |
| phpMyAdmin / 站点绑定 | `/www/server/mysql/bin/*` + 凭据 | ✅（同一实例） |

插件内的「面板集成」页会逐项自检并可一键修复。

## 支持的 MySQL 版本线（2026-12 事实）

| 版本线 | 类型 | 最新补丁 | 停止支持 | 插件策略 |
|---|---|---|---|---|
| **8.4** | LTS | 8.4.13（2026-10-20） | 2029 付费 / 2032 EOL | ✅ 生产首选（生态兼容性最好） |
| **9.7** | LTS | 9.7.4（2026-10-20） | 2031 付费 / 2034 EOL | ✅ 新项目首选（支持期最长） |
| 8.0 | LTS（已 EOL） | 8.0.46（2026-04-21） | 2025 付费 / 2026-04 EOL | ⚠️ 仅维护，不再推荐新装 |
| 26.10 | 创新版 | 26.10.0（2026-10-20） | 下个创新版发布即停 | 🧪 仅验证新特性 |

版本事实、移除项与升级路径见 [docs/MYSQL-VERSIONS.md](docs/MYSQL-VERSIONS.md)。

## 功能

**安装**
- 官方二进制安装：下载 → **官方 `.md5` 比对** → **GPG 分离签名校验**（MySQL Release 公钥）→ 解包 → 初始化 → 设密 → 登记。
- 源码构建：自动补全发行版构建依赖 → cmake → make -jN → install → 同一条后置流水线。
- 安装预检：版本/端口/磁盘/glibc/依赖/已装冲突，区分 `blockers`（阻断）与 `warnings`（提示）。
- 依赖矩阵按 apt / dnf / yum 三套给出包名（含 Debian 13 的 `libaio1t64` 兼容处理），见 [docs/BUILD-DEPENDENCIES.md](docs/BUILD-DEPENDENCIES.md)。
- 断点重试：失败后目录保留，`resume=1` 复用已解包与已初始化数据目录。

**版本 / 服务**
- **单实例**：固定装到面板标准路径，已安装时必须先卸载才能换版本。
- 启动/停止/重启/重载、PID 与 socket 双判定、进程列表与终止、错误日志尾部、一键卸载（数据可选保留）。

**配置**
- my.cnf **行级编辑**：保留注释与顺序，只改目标行；变量知识库 60 项（类型/范围/建议/官方文档链接）。
- 4 个预设档（轻量站 / 通用生产 / 高并发 OLTP / 分析型），按版本线自动切换 `innodb_log_file_size` ↔ `innodb_redo_log_capacity`。
- 配置体检：0–100 分 + 每项 `fix{key,value,reason}`，前端一键填入；静态参数提示需重启。
- 快照：保存前自动快照，可回滚；运行时变量搜索与 `SET GLOBAL` 临时修改。

**库 / 表 / 用户**
- 库列表（大小/表数/字符集/引擎/最后更新）、建库删库、库详情与表操作（optimize/analyze/check/truncate）。
- 只读 SQL 查询台（SELECT/SHOW/EXPLAIN/DESC/WITH），拒绝多语句与写关键字。
- 用户创建（认证插件按版本线可用性过滤）、改密、锁定、删除、按库授权/回收、权限详情；危险操作要输入名字确认。

**备份 / 恢复**
- 逻辑备份：`mysqldump --single-transaction`（不锁表）+ gzip，附 `sha256/库/表数` 元信息。
- 物理备份：`FLUSH TABLES WITH READ LOCK` + `tar datadir`，恢复失败自动回滚。
- 校验：`gzip -t` + sha256 复核；按 `keep` 份数自动清理；计划备份写 `/etc/cron.d`。

**监控**
- 独立采集器（systemd，`Restart=always`）每 5 秒采样，写 sqlite，7 天保留；面板只读，不占请求。
- QPS/TPS/连接数/活跃线程/缓冲池命中率/慢查询/网络吞吐/磁盘临时表/死锁，按 5m/1h/6h/24h 分桶。
- InnoDB 状态摘要、主从复制状态、数据源完整性诊断。详见 [docs/MONITORING.md](docs/MONITORING.md)。

## 目录结构

```text
.
├── sql_manager/                  # 插件本体（zip 顶层目录必须叫这个）
│   ├── info.json                 # 面板元信息
│   ├── install.sh / uninstall.sh  # 面板安装/卸载钩子
│   ├── index.html                # 前端产物（由 static/ 构建，自包含）
│   ├── sql_manager_main.py       # 主类（面板反射入口）
│   ├── sm_core.py                # 共享层：注册表/MySQL 客户端/服务/任务
│   ├── sm_inst.py                # 版本/安装/依赖/卸载
│   ├── sm_svc.py                 # 服务 + my.cnf 配置
│   ├── sm_db.py / sm_user.py     # 库表 / 用户权限
│   ├── sm_bak.py / sm_mon.py     # 备份 / 监控
│   ├── bin/                      # 独立进程：安装/构建/备份/恢复/采集/CLI
│   ├── data/                     # 版本线、my.cnf 知识库、预设档、依赖矩阵、权限目录
│   └── static/                   # 前端源码（app.css/app.js/charts.js/template）
├── docs/                         # 架构、API、面板勘察、监控、依赖、验证、发布
├── scripts/                      # 构建/打包/同步/版本号 + dev 验证工具
└── dist/                         # 发布包
```

架构与数据流见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，API 契约见 [docs/API.md](docs/API.md)。

## 安装 / 卸载

```bash
# 方式一：面板「软件商店 → 第三方插件 → 导入插件」，上传 dist/sql_manager-<version>.zip
# 方式二：解压到面板插件目录后由面板安装
unzip dist/sql_manager-1.1.0.zip -d /tmp && \
  cp -a /tmp/sql_manager /www/server/panel/plugin/ && bash /www/server/panel/plugin/sql_manager/install.sh
```

安装钩子只做基础设施准备（运行目录、图标、`/usr/local/bin/btsm`、采集器），**不会安装 MySQL**。
卸载插件不删除已安装的 MySQL 实例、数据与备份。

## 运行时目录

```text
/www/server/mysql/            # 实例 basedir（面板标准路径，面板硬编码）
/www/server/data/             # 实例 datadir（库文件、error.log、slow.log、binlog）
/etc/my.cnf                   # 面板读 socket/port 的配置
/etc/init.d/mysqld            # 面板起停 MySQL 的服务脚本
/www/server/sql_manager/      # 插件运行目录：注册表、任务、备份、快照、监控库、日志
```

## 命令行

```bash
btsm env | ping | versions | overview | releases [--refresh]
btsm install 8.4.13 [--method binary|source]   # 单实例，装到 /www/server/mysql
btsm status 8.4.13 | btsm start|stop|restart 8.4.13
btsm config 8.4.13 get|diagnose|profiles|apply general-8g
btsm db 8.4.13 list|create app_db|drop app_db
btsm user 8.4.13 list|grants app_user --host %
btsm backup 8.4.13 list|start --type logical|--type physical
btsm monitor 8.4.13 --range 1h | btsm monitor status
btsm logs 8.4.13 --kind error --lines 100
btsm jobs <job_id>
```

## 开发与验证

```bash
./scripts/sync-plugin.sh -n         # 看与面板目录的差异
./scripts/sync-plugin.sh --install  # 同步并执行 install.sh
python3 scripts/bump-beta.py        # 递增 beta 版本号
node scripts/build-frontend.mjs     # 由 static/ 生成 index.html
./scripts/package-release.sh        # 打包 dist/sql_manager-<version>.zip + sha256

# 面板会话 + API 校验（真实面板，需管理员）
/www/server/panel/pyenv/bin/python3 scripts/dev/panel-session.py --check
NODE_PATH=/root/dsh-browser-tools/node_modules \
  node scripts/dev/api-check.mjs --plugin sql_manager --methods ping,get_overview,db_list --param ver=8.4.13

# 无头浏览器 9 页签验收
NODE_PATH=/root/dsh-browser-tools/node_modules node scripts/dev/e2e-panel.mjs --tabs
```

## 文档

| 文档 | 内容 |
|---|---|
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | 面板契约、目录布局、注册表、安装流水线、安全模型 |
| [API.md](docs/API.md) | 全部后端方法与返回结构（前后端唯一事实来源） |
| [PANEL-FINDINGS.md](docs/PANEL-FINDINGS.md) | 面板 v13.2.0 集成勘察（会话/插件页/反射调用） |
| [MYSQL-VERSIONS.md](docs/MYSQL-VERSIONS.md) | 版本线、EOL、移除项、升级路径（一手来源） |
| [BUILD-DEPENDENCIES.md](docs/BUILD-DEPENDENCIES.md) | 源码构建与二进制运行的依赖矩阵（含实测） |
| [MONITORING.md](docs/MONITORING.md) | 指标定义、采集链路、开销、排障 |
| [VERIFICATION.md](docs/VERIFICATION.md) | 真实安装 / 面板 API / 无头浏览器 验收记录 |
| [RELEASE.md](docs/RELEASE.md) | 发布流程与检查清单 |

## 安全说明

- 所有写操作要求面板管理员（`uid=1`）；危险操作需输入库名/表名/`confirm=1` 二次确认。
- 每个实例 root 密码在安装时随机生成（20 位），存 `/www/server/sql_manager/db/registry.json`（0600），不写入日志。
- SQL 执行全部走参数化查询；查询台只读。
- 安装默认 `bind-address = 0.0.0.0` 以便面板管理，**公网机器请改成 `127.0.0.1` 或用安全组限制 3306**；配置体检会给出该告警。
- 审计日志：`/www/server/sql_manager/logs/audit.jsonl`。

## 已知限制

- 不接管面板「数据库」模块安装的 MySQL（`/www/server/mysql`），只管理本插件安装的实例。
- 物理备份基于 `FTWRL + tar`，TB 级实例建议外接 XtraBackup / 云快照。
- 源码构建的跨发行版验证以依赖矩阵为准，首台机器建议先「预检依赖」。
- 同补丁版本暂不支持多实例（一补丁一目录一端口）。

## License

仓库暂未附 LICENSE，对外分发前需确定授权方式。