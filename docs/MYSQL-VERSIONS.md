# MySQL 版本线与支持周期（MYSQL-VERSIONS）

> 适用对象：宝塔面板第三方插件「数据库管理器」（`sql_manager`）。
> 核对日期：**2026-12-14**。本文只使用 Oracle 官方 MySQL 文档、发布说明、Oracle Lifetime Support Policy、Oracle 官方仓库元数据与 cdn.mysql.com 实测结果；每条版本号/日期尽量给出可点击来源。
> 说明：本机访问 `dev.mysql.com` 返回 HTTP 403（Oracle 反爬），因此正文引用 Oracle 托管的同源文档镜像 `docs.oracle.com/cd/E17952_01/...`（内容来自 MySQL 官方手册），并在文末列出对应的 `dev.mysql.com` 路径，便于外部复核。

## 1. 结论（插件内策略）

| 版本线 | 插件策略 | 理由 |
|---|---|---|
| **9.7 LTS** | **推荐（新装首选）** | 最新 LTS，EOL 2034-04；8.4 之后的下一条 LTS 线；仍在安全更新期 |
| **8.4 LTS** | **推荐（兼容优先）** | LTS 到 2032-04；大量 8.0 应用可直接迁入；生态/工具兼容面最广 |
| **8.0** | **仅维护（已 EOL）** | 最后一个补丁 8.0.46，EOL 2026-04-30；只在存量环境保留，不用于新装 |
| **26.10 Innovation** | **可用（尝鲜/测试）** | 当前日历编号版本（**26.7 才是首个**），非 LTS；只支持到下一个 Innovation 版本，不进生产默认 |
| **26.7 Innovation** | **不推荐（已 EOL）** | 2026-10-20 随 26.10 发布而 EOL |
| **9.0–9.6** | **不推荐（均已 EOL）** | 创新版，支持到下一个创新版发布 |

一句话：**新装 9.7 LTS；需要最大兼容性用 8.4 LTS；8.0 只承接迁移；26.x 仅做验证环境。**

## 2. 版本线与支持周期总表

| 系列 | 类型 | 最新补丁 | 补丁发布日期 | 系列 GA | EOL（停止支持） | Premier 支持至 | Extended 支持至 | 来源 |
|---|---|---|---|---|---|---|---|---|
| 8.0 | LTS（8.0.34 起仅缺陷修复） | 8.0.46 | 2026-04-21 | 2018-04-19 | **2026-04-30** | 2025-04 | 2026-04 | [RN-8.0.46] [RN-8.0.34] [LSP] [EOL-API] |
| 8.4 | LTS（8.4.0 为首个 LTS） | 8.4.13 | 2026-10-20 | 2024-04-30 | **2032-04-30** | 2029-04 | 2032-04 | [RN-8.4.13] [RN-8.4.0] [LSP] [EOL-API] |
| 9.7 | LTS（9.7.0） | 9.7.4 | 2026-10-20 | 2026-04-21 | **2034-04-30** | 2031-04 | 2034-04 | [RN-9.7.4] [RN-9.7.0] [LSP] [EOL-API] |
| 26.10 | Innovation（非 LTS） | 26.10.0 | 2026-10-20 | 2026-10-20 | 下一个 Innovation 发布时（未定） | — | — | [RN-26.10.0] [MODEL-26.10] [EOL-API] |
| 26.7 | Innovation（非 LTS） | 26.7.1 | 2026-08-18 | 2026-07-28 | **2026-10-20**（26.10 发布日） | — | — | [RN-26.7.0] [RN-26.7.1] [MODEL-26.10] [EOL-API] |

说明：

- Oracle Lifetime Support Policy 的表格是**月粒度**（Apr 2025 / Apr 2029 / Apr 2032 …）；表中精确到日的 EOL 取自 endoflife.date 的汇总口径（其 `eol` 字段），两者一致到月份。
- **8.0 的 EOL 是 2026-04-30**：Oracle LSP 记 Extended Support 到 Apr 2026；MySQL 8.0 发布说明也写明“As of April 2026, with version 8.0.46, MySQL 8.0 reaches End of Life”。
- **8.4 / 9.7 的“付费支持”**：LTS 系列按 Oracle Lifetime Support Policy 提供 **5 年 Premier + 3 年 Extended**；因此 8.4 的 Premier 到 2029-04、Extended 到 2032-04；9.7 对应 2031-04 / 2034-04（见 [MODEL-8.4]、[LSP]）。
- **26.10 没有 EOL 日期**：Innovation 版本“supported until the next Innovation release”，不进入 Oracle LSP 的 MySQL 版本表（LSP 表里只有 8.0、8.4、9.7，没有 26.x）。

### 2.1 创新版历史（均已 EOL）

| 版本线 | GA 日期 | EOL 日期 | 备注 |
|---|---|---|---|
| 8.1 | 2023-07-18 | 2023-10-25 | 首个 Innovation 版本 |
| 8.2 | 2023-10-25 | 2024-01-16 | |
| 8.3 | 2024-01-16 | 2024-04-30 | 8.4 LTS 发布日 EOL |
| 9.0 | 2024-07-01 | 2024-10-15 | **mysql_native_password 自 9.0.0 移除** |
| 9.1 | 2024-10-15 | 2025-01-21 | |
| 9.2 | 2025-01-21 | 2025-04-15 | |
| 9.3 | 2025-04-15 | 2025-07-22 | |
| 9.4 | 2025-07-22 | 2025-10-21 | |
| 9.5 | 2025-10-21 | 2026-01-20 | |
| 9.6 | 2026-01-20 | 2026-04-21 | 9.7 LTS 发布日 EOL |
| 26.7 | 2026-07-28 | 2026-10-20 | 首个日历版本号系列（26.7.0/26.7.1） |

上表 GA/EOL 日期来自 endoflife.date API 的 `releaseDate`/`eol` 字段（[EOL-API]）；EOL 规则（“创新版支持到下一个创新版发布”）见 [MODEL-26.10]。8.1–8.3 的 GA 日期也与 [MODEL-8.4] 所述“2023 年夏起 Innovation 轨道”一致。

## 3. 新编号体系（26.x）与 LTS 节奏

### 3.1 9.7 是最后一个顺序版本号

MySQL 9.7 手册明确：**MySQL 9.7 is the final release line using the previous sequential versioning model**；后续 Innovation/LTS 版本使用 `YY.M` 日历版本号（YY=年份后两位，M=月份），例如 26.7 表示 2026 年 7 月、27.7 表示 2027 年 7 月（[MODEL-9.7]）。

26.10 手册进一步给出 **26.10 起使用的 `YY.M.P` 形式**：

- `YY`：两位年份；
- `M`：发布月份；
- `P`：补丁/维护号，从 0 开始；
- `26.7.0` 是第一个合法的日历版本号；`26.7.1` 是 26.7 线的补丁版；
- 当某个版本被指定为 LTS 时，它的 `YY.M` 基座在整个支持周期内固定，后续维护只递增 `P`；
- 日历版本号本身不决定 LTS/Innovation，发布成熟度是每个版本独立的属性（[MODEL-26.10]）。

### 3.2 四段式“精确发布标识”（不是版本线）

从 **8.4.13**、**9.7.4**、**26.10** 起，MySQL 还引入 `MAJOR.MINOR.PATCH.UPDATE` 的四段式精确发布标识：`VERSION()`、`version`、`mysqld --version` 仍返回三段兼容版本；精确值通过 `VERSION_WITH_UPDATE()`、`version_with_update`、`mysqld --version-with-update` 获取，用于区分同一补丁线上的 CSPU/再次发布（[NUTSHELL-8.4]、[NUTSHELL-9.7]、[NUTSHELL-26.10]）。

> 插件注意：目录名、registry 键、前端展示继续用三段 `8.4.13`/`9.7.4`/`26.10.0`；`version_detail` 可以额外解析并显示四段精确值，但不要把它当版本目录名。

### 3.3 兼容性与升级“血统”（lineage）

26.10 手册定义：每个日历版本带元数据，归属于一个由 LTS 版本锚定的 **compatibility lineage**；直接的服务器升级规则为（[MODEL-26.10]）：

1. Innovation 版本可以升级到同一血统内的后续版本（包括收尾的 LTS）；
2. Innovation 不能跨血统边界升级；
3. LTS 可以在本线内升级，或升级到紧跟其后的下一个血统；
4. LTS 不能跳过一个血统；
5. 顺序版本的最后一个 LTS（9.7.x）可以升级到第一个日历版本血统，该血统由 9.7.0 锚定。

这直接决定了 8.0→8.4→9.7→26.x 的升级链（见第 6 节）。

### 3.4 LTS 节奏

- LTS 大约每两年发布一次：8.4.0（2024-04-30）→ 9.7.0（2026-04-21）；
- LTS 提供 **5 年 Premier + 3 年 Extended**（[MODEL-8.4]）；
- 两条轨道：LTS 只做必要修复、**一个 LTS 线内不做功能移除**；功能增删只发生在 LTS 的首个版本（如 8.4.0）——移除也只允许在该首个 LTS 版本发生（[MODEL-8.4]）；
- Innovation 轨道面向快速迭代，允许行为变化和移除，支持到下一个 Innovation 发布（[MODEL-26.10]）。

## 4. 各系列关键变化（升级必读）

### 4.1 8.0 → 8.4

以下均来自 MySQL 8.4 手册 [NUTSHELL-8.4] 与 8.4 升级章节 [UPGRADE-8.4]：

**认证（最高风险）**

- 从 **8.4.0** 起，`mysql_native_password` 认证插件**默认不再启用**；要启用需在 `[mysqld]` 加 `mysql_native_password=ON`，或启动参数 `--mysql-native-password=ON`。
- `default_authentication_plugin` 系统变量在 8.4.0 被**移除**，改用 `authentication_policy`。
- 8.0 中 `caching_sha2_password` 已是默认认证插件（相对 `mysql_native_password`）；8.4 客户端默认使用 caching_sha2（[NATIVE-8.4]、[CACHING-8.0]）。
- **升级前必须盘点使用 `mysql_native_password` 的账号**；8.4 默认禁用后这些账号会认证失败，9.0 起插件被彻底移除（见 4.2）。

**InnoDB 默认值变化（8.4.0）**

| 变量 | 8.4 默认 | 8.0 默认 |
|---|---|---|
| `innodb_change_buffering` | `none` | `all` |
| `innodb_adaptive_hash_index` | `OFF` | `ON` |
| `innodb_io_capacity` | `10000` | `200` |
| `innodb_io_capacity_max` | `2 * innodb_io_capacity` | `2 * innodb_io_capacity`（下限 2000） |
| `innodb_log_buffer_size` | 64 MiB | 16 MiB |
| `innodb_numa_interleave` | `ON` | `OFF` |
| `innodb_flush_method`（Linux） | 支持时 `O_DIRECT`，否则 `fsync` | `fsync` |
| `innodb_doublewrite_files` | `2` | `innodb_buffer_pool_instances * 2` |
| `innodb_use_fdatasync` | `ON` | `OFF` |
| `temptable_max_ram` | 总内存 3%，1–4 GiB 范围内 | 1 GiB |
| `temptable_max_mmap` | `0`（OFF） | 1 GiB |
| `innodb_buffer_pool_instances` | 按 buffer pool / CPU 计算（1–64） | 8（buffer pool < 1 GiB 时为 1） |

完整表见 [NUTSHELL-8.4] 的 Table 1.1；表中只是最影响容量规划/性能的一组，配置模板（`cnf_profiles`）必须按系列区分，不能把 8.0 的模板套到 8.4。

**移除项（8.4）**

- `--ssl` / `--admin-ssl`、`have_ssl` / `have_openssl` 移除，改用 `--tls-version` / `--admin-tls-version`；
- `--old` / `--new`、`--language`、`--no-dd-upgrade`；
- `default_authentication_plugin`；
- `binlog_transaction_dependency_tracking`、`group_replication_recovery_complete_at`、`avoid_temporal_upgrade`、`show_old_temporals` 等变量（完整列表见 [NUTSHELL-8.4]）。

**构建相关**

- 8.4 源码使用 C++17，Linux 最低 GCC 10 / Clang 12（[PREREQ-8.4]）；
- Boost 从 8.3 起**始终随 MySQL 源码捆绑**，8.4/9.7/26.10 不再需要外部 Boost（[PREREQ-8.4]、[PREREQ-9.7]、[PREREQ-26.10]）；8.0 仍需 Boost（见 BUILD-DEPENDENCIES.md）。

### 4.2 9.x（9.0–9.7）

- **9.0.0 移除 `mysql_native_password` 服务端插件**：8.4 手册的 Native Pluggable Authentication 页写明“deprecated in 8.0.34, disabled by default in MySQL 8.4, and **removed as of MySQL 9.0.0**”（[NATIVE-8.4]）；9.0 发布说明也记录了此移除（[RN-9.0]）。
- 因此 **8.4 → 9.7 升级前，所有 `mysql_native_password` 账号必须先改成 `caching_sha2_password`**；否则认证失败。
- 9.x 创新版逐季发布（9.0 2024-07 → 9.6 2026-01），支持到下一个创新版；**9.7.0（2026-04-21）重新回到 LTS**，EOL 2034-04（[LSP]、[MODEL-9.7]）。
- 9.7 本身的变化较小：9.7.4 起引入四段式精确发布标识；9.7 移除 `group_replication_allow_local_lower_version_join`、`replica_parallel_type` 等变量（[NUTSHELL-9.7]）。
- 9.x 创新版中引入的功能在 9.7 LTS 中固化；插件不需要逐个创新版适配，只支持 9.7 LTS 即可（任务范围如此）。

### 4.3 26.x（26.7、26.10、后续）

- 26.7 是首个日历版本号（26.7.0 2026-07-28，26.7.1 2026-08-18），26.10.0（2026-10-20）是当前最新 Innovation（[RN-26.7.0]、[RN-26.10.0]、[MODEL-26.10]）。
- **26.10 是 Innovation 而非 LTS**：源码的 `MYSQL_VERSION_MATURITY="INNOVATION"`，`MYSQL_PREVIOUS_LTS_VERSION=9.7.0`（[MYSQL-VERSION-26.10]）；不要把它标记成“推荐生产”。
- 功能变化（示例，详见 [NUTSHELL-26.10]）：JSON duality view 的 `CHECK`/`NO CHECK`、`UPDATE`/`NO UPDATE` 细粒度并发/更新控制；MySQL REST Service 作为 `component_mysql_rest_service` 组件提供 HTTPS 端点；四段式精确发布标识。
- 移除项：`group_replication_allow_local_lower_version_join`、`replica_parallel_type` 等（[NUTSHELL-26.10]）。
- 升级规则：按 compatibility lineage，不能从 9.7 之外的旧线直接跳入；26.7 与 26.10 同属 9.7.0 锚定的第一个日历血统（[MODEL-26.10]）。

## 5. 官方二进制包：命名、glibc、下载与校验

### 5.1 命名规则

通用二进制 tarball 名称（[BINARY-8.4]）：

`mysql-<VERSION>-linux-glibc<GLIBC>-<ARCH>.tar.xz`

- `<VERSION>`：三段版本，如 `8.4.13`；
- `<GLIBC>`：构建所用最低 glibc，常见 `2.17`（8.0）、`2.28`（8.4/9.7/26.10）；
- `<ARCH>`：`x86_64` 或 `aarch64`；
- minimal 变体：`...-linux-glibc<GLIBC>-<ARCH>-minimal.tar.xz`（8.0/8.4 有，体积显著小；本次未验证 9.7/26.10 是否有 minimal）。

**glibc 要求（实测）**：

- 8.4.13 `linux-glibc2.28-x86_64` 的 `mysqld` 动态符号最高要求 `GLIBC_2.28`（`objdump -T` 实测）；
- 8.0.46 同时提供 glibc2.17 与 glibc2.28 构建；glibc2.17 构建在 glibc ≥ 2.17 的系统可运行；
- 本机 Debian 13 的 glibc 为 **2.41**（`ldd --version`），满足 8.0/8.4/9.7/26.10 全部 tarball；
- 8.4/9.7/26.10 **没有 glibc2.17 构建**（对 8.4.13/9.7.4/26.10.0 的 `linux-glibc2.17-x86_64` 做 HEAD，均 `404`）；glibc < 2.28 的老系统只能：用 8.0 的 glibc2.17 包、用发行版 RPM/DEB、或源码构建（见 BUILD-DEPENDENCIES.md）。

### 5.2 下载地址模板

当前发布目录（Oracle 官方 CDN）：

```text
https://cdn.mysql.com/Downloads/MySQL-<SERIES>/mysql-<VERSION>-linux-glibc<GLIBC>-<ARCH>.tar.xz
```

归档目录（历史版本）：

```text
https://cdn.mysql.com/archives/mysql-<SERIES>/mysql-<VERSION>-linux-glibc<GLIBC>-<ARCH>.tar.xz
```

**重要实测结论（与任务卡口径不同）**：8.0.46 的 tarball 在 `archives/mysql-8.0/` 下**确实 404**（glibc2.17、2.28、2.12 变体都是 `HTTP/1.1 404`、10 字节响应体）；但 `Downloads/MySQL-8.0/` 下**仍可下载**：

| 文件（2026-12-14 HEAD 实测） | HTTP | Content-Length（字节） |
|---|---|---|
| `Downloads/MySQL-8.0/mysql-8.0.46-linux-glibc2.17-x86_64.tar.xz` | 200 | 872,083,116 |
| `Downloads/MySQL-8.0/mysql-8.0.46-linux-glibc2.28-x86_64.tar.xz` | 200 | 892,567,132 |
| `Downloads/MySQL-8.0/mysql-8.0.46-linux-glibc2.17-x86_64-minimal.tar.xz` | 200 | 61,608,108 |
| `Downloads/MySQL-8.0/mysql-8.0.46.tar.gz`（源码） | 200 | 484,839,791 |
| `archives/mysql-8.0/mysql-8.0.46-linux-glibc2.17-x86_64.tar.xz` | **404** | 10 |

因此插件下载器应：**先试 `Downloads/MySQL-<series>/`，再试 `archives/mysql-<series>/`**；8.0 已 EOL，官方随时可能下线，必须允许“已缓存文件 + 源码构建 + RPM/DEB”三条兜底，不能把 8.0 二进制下载当作唯一路径。

### 5.3 本次实测的包大小与可达性

| 版本 | 文件 | 路径 | HTTP | 字节 |
|---|---|---|---|---|
| 8.4.13 | x86_64 glibc2.28 | archives + Downloads 均 200 | 200 | 834,116,500 |
| 8.4.13 | x86_64 minimal | archives | 200 | 79,753,532 |
| 8.4.13 | aarch64 glibc2.28 | archives | 200 | 823,781,920 |
| 9.7.4 | x86_64 glibc2.28 | archives | 200 | 987,094,240 |
| 9.7.4 | aarch64 glibc2.28 | archives | 200 | 977,757,720 |
| 26.10.0 | x86_64 glibc2.28 | archives | 200 | 1,170,544,760 |
| 26.10.0 | aarch64 glibc2.28 | archives | 200 | 1,159,877,180 |

内容检查：`curl -r 0-5` 取前 6 字节为 `fd 37 7a 58 5a 00`（xz 魔数），不是 HTML 错误页；HTTP `Content-Type` 为 `text/plain`（CDN 的 tarball 常见行为），不能以 Content-Type 判断文件类型。

### 5.4 校验值：官方 MD5 sidecar、仓库 SHA256 与本地记录

**官方 tarball 的 `.md5` sidecar 可用**（实测 200，内容格式为 `<md5>  <filename>`）：

| 文件 | 官方 MD5 |
|---|---|
| `mysql-8.4.13-linux-glibc2.28-x86_64.tar.xz` | `a9df9b2879009eb0bfdb9ece3315a3b1` |
| `mysql-9.7.4-linux-glibc2.28-x86_64.tar.xz` | `dbc4f76f6bedab22a136af9ed846b2cf` |
| `mysql-26.10.0-linux-glibc2.28-x86_64.tar.xz` | `28f3047c93e0a43d471d008eb7a08851` |

- **`.sha256` sidecar 不存在**：`...tar.xz.sha256` 实测 404；Oracle 的 tarball 侧只提供 `.md5`。
- **DEB 仓库元数据提供 SHA256**：`repo.mysql.com/apt/debian/dists/trixie/mysql-8.4-lts/binary-amd64/Packages` 中 `mysql-community-server-core` 的 `SHA256` 为 `f38975e7215abcb49af49492edbb0d93c054884510f88de9e52ce590cda21e92`，`Size` 30,774,596，`Filename` 指向 pool 路径（[REPO-8.4-PACKAGES]）。
- **RPM 仓库**：`repomd.xml` 及其 `primary.xml` 记录每个 RPM 的 `sha256`（本次只验证 `repo.mysql.com/yum/mysql-8.0-community/el/9/x86_64/repodata/repomd.xml` 返回 200；未逐一解析包哈希）。
- **发布说明不提供 tarball 哈希**：本次核对范围内未在 release notes 找到校验值；不要把 release notes 当哈希来源。

**插件记录本地校验值的做法（建议实现）**：

1. 首次下载成功后计算 **SHA256**，把 `{version, url, size, sha256, md5_official, downloaded_at}` 写入 `registry`/manifest（文件权限 0600）；
2. 后续启动/重装先比对 `size` 与 `sha256`；不一致立即报错并保留旧文件，不覆盖；
3. 若官方只给 MD5，则同时校验 MD5 与本地 SHA256（TOFU：首次信任的 SHA256 记录在本地，之后不信任同名文件）；
4. 解压前检查 xz 魔数、拒绝空文件/HTML；解压后校验 `bin/mysqld --version` 输出与目标版本一致；
5. 校验值随版本目录一起放在 `/www/server/sql_manager/versions/<ver>/manifest.json`，不要只存数据库（便于离线迁移）。

## 6. 升级路径、不兼容点与升级前检查清单

### 6.1 受支持的升级链

| 起点 → 目标 | 是否支持 | 依据/说明 |
|---|---|---|
| 8.0 → 8.4 | ✅ | 8.4 手册“Upgrade Paths”列出的受支持路径（[UPGRADE-8.4]） |
| 8.4 → 9.7 | ✅ | LTS → 下一个 LTS；Oracle 升级路径（LTS→下一 LTS）[MAJOR-PATH] |
| 9.7 → 26.10 | ✅ | LTS → 紧跟其后的 Innovation 血统；26.10 手册 lineage 规则 [MODEL-26.10] |
| 8.0 → 9.7 | ❌ | 跳过 8.4 血统；LTS 不能跳过血统（[MODEL-26.10]） |
| 26.7 → 26.10 | ✅ | 同一血统内的 Innovation 升级（[MODEL-26.10]） |
| 26.10 → 下一个 LTS | ✅（待目标发布） | LTS 可升级到紧跟其后的下一个血统（[MODEL-26.10]） |
| 降级 | ❌ | 官方不支持降级；升级前必须备份（[UPGRADE-8.4]） |

补充：Yum 仓库把 Innovation（如 26.10）与 LTS（如 9.7）放在不同 track；默认启用 LTS，8.4.x 不会自动升级到 9.7.x，必须显式切换子仓库（[YUM-UPGRADE]）。

### 6.2 主要不兼容点（按升级段）

**8.0 → 8.4**

1. `mysql_native_password` 默认禁用（8.4.0）；使用该插件的账号将无法认证；
2. `default_authentication_plugin` 被移除，配置里的该变量会导致启动失败；改用 `authentication_policy`；
3. InnoDB 默认值大幅变化（change buffering、AHI、IO capacity、log buffer、flush method、temptable 等），升级后性能曲线可能与 8.0 不同；
4. `--ssl`/`--admin-ssl` 等已移除；
5. 8.4 的 `authentication_fido`/`authentication_fido_client` 在部分平台不再提供（[UPGRADE-8.4]）。

**8.4 → 9.7**

1. `mysql_native_password` 在 9.0.0 已被**移除**（不是仅禁用）；升级前必须把所有账号迁移到 `caching_sha2_password`（[NATIVE-8.4]、[RN-9.0]）；
2. 9.7 移除 `group_replication_allow_local_lower_version_join`、`replica_parallel_type` 等变量（[NUTSHELL-9.7]）；
3. 9.x 创新版引入的行为变化在 9.7 固化；应用需按 9.7 的 SQL/保留字/执行计划做回归。

**9.7 → 26.10**

1. 26.10 是 Innovation：允许行为变化和移除，不能按 LTS 的稳定性预期对待；
2. 只支持到下一个 Innovation 版本，生产环境应等下一个 LTS；
3. 26.10 移除项较小（`group_replication_allow_local_lower_version_join`、`replica_parallel_type`），但新功能（JSON duality、REST service）会引入新的权限/组件行为；
4. 升级必须遵守 lineage，不能跨血统/跳线（[MODEL-26.10]）。

### 6.3 升级前检查清单（插件 `install_check` / 升级向导应逐项执行）

| # | 检查 | 命令/方法 | 判定 |
|---|---|---|---|
| 1 | 全量备份 | 逻辑：`mysqldump --single-transaction --routines --triggers --events`；物理：xtrabackup/文件快照 | 必须有可回滚备份；无备份阻断升级 |
| 2 | 表兼容性检查 | `mysqlcheck -u root -p --all-databases --check-upgrade`（`--check-upgrade` = `CHECK TABLE ... FOR UPGRADE`，[MYSQLCHECK]） | 有错误先修复/记录 |
| 3 | 官方升级检查器 | MySQL Shell `util.checkForServerUpgrade()`（8.4 升级路径页推荐，[UPGRADE-8.4]） | 逐条处理 P1/P2 项 |
| 4 | 认证插件盘点 | `SELECT user,host,plugin FROM mysql.user WHERE plugin <> 'caching_sha2_password';` | 8.4 可出现 native（需改）；9.7 不允许 native |
| 5 | `authentication_policy` | 检查 `my.cnf` 是否仍写 `default_authentication_plugin` | 8.4 起必须移除该变量 |
| 6 | 废弃/移除特性 | 对照目标系列的 “Features Removed” 和 “Server Options/Variables Removed”（[NUTSHELL-8.4]、[NUTSHELL-9.7]、[NUTSHELL-26.10]） | 配置里不能出现已移除项 |
| 7 | 字符集 | 查 `information_schema.tables`/`SHOW CREATE TABLE` 中的 `utf8`/`utf8mb3`；建议统一 `utf8mb4`（`utf8mb3` 已弃用，`utf8` 是 `utf8mb3` 的别名；[CHARSET-8.4]） | 有 `utf8mb3` 的表先评估转换 |
| 8 | 复制拓扑 | 按 19.5.3 “Upgrading or Downgrading a Replication Topology” 滚动升级（[UPGRADE-8.4]） | 先升级副本再切主，或按官方滚动方案 |
| 9 | 回滚预案 | 备份 + 旧版本目录 + 旧配置快照；官方不支持降级 | 没有回滚预案不升级 |
| 10 | 试升级 | 在克隆实例/快照上先跑一遍完整升级与回归 | 试升级通过再动生产 |

## 7. 来源核对与勘误（相对任务卡口径）

| 项目 | 任务卡口径 | 本次一手来源核对结果 | 处理 |
|---|---|---|---|
| 8.0.46 发布日期 | 2026-04-07 | **2026-04-21**（[RN-8.0.46]） | 本文采用官方 relnotes 日期；endoflife.date 记 2026-04-07，属汇总口径差异 |
| 8.4.13 发布日期 | 2026-09-30 | **2026-10-20**（[RN-8.4.13]）；8.4.12 才是 2026-08-18 | 本文采用官方 relnotes 日期 |
| 9.7.4 / 26.10.0 日期 | 2026-10-20 | 一致（[RN-9.7.4]、[RN-26.10.0]） | — |
| 26.10 是否“新编号首个版本” | 26.10.0 是首个 | **26.7.0 才是首个合法的日历版本号**；26.10 是 26.x 当前最新版本（[MODEL-26.10]） | 插件把 26.7 标为日历编号首版，26.10 标为当前版 |
| 8.0.46 tarball | archives 多个 glibc 变体 404 | archives 确实 404；**Downloads/MySQL-8.0/ 下 glibc2.17/2.28/minimal 均 200** | 下载器改为 Downloads 优先、archives 兜底 |
| 8.4/9.7 支持期 | 2032-04-30 / 2034-04-30 | Oracle LSP 为 Apr 2032 / Apr 2034（月粒度）；endoflife 记到日 2032-04-30 / 2034-04-30 | 采用“月（LSP）+ 日（汇总）”双标注 |

## 8. 参考来源（均为可点击链接）

以下为正文引用标签的 Markdown 链接定义（reference links），正文中的 `[标签]` 会渲染为可点击链接。

[LSP]: https://www.oracle.com/us/support/library/lifetime-support-technology-069183.pdf "Oracle Lifetime Support Policy（PDF，MySQL 8.0/8.4/9.7 行）"
[EOL-API]: https://endoflife.date/api/mysql.json "endoflife.date MySQL 数据"
[RN-8.0.34]: https://docs.oracle.com/cd/E17952_01/mysql-8.0-relnotes-en/news-8-0-34.html "Changes in MySQL 8.0.34 (2023-07-18)"
[RN-8.0.46]: https://docs.oracle.com/cd/E17952_01/mysql-8.0-relnotes-en/news-8-0-46.html "Changes in MySQL 8.0.46 (2026-04-21)"
[RN-8.4.0]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-relnotes-en/news-8-4-0.html "Changes in MySQL 8.4.0 (2024-04-30)"
[RN-8.4.13]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-relnotes-en/news-8-4-13.html "Changes in MySQL 8.4.13 (2026-10-20)"
[RN-9.7.0]: https://docs.oracle.com/cd/E17952_01/mysql-9.7-relnotes-en/news-9-7-0.html "Changes in MySQL 9.7.0 (2026-04-21)"
[RN-9.7.4]: https://docs.oracle.com/cd/E17952_01/mysql-9.7-relnotes-en/news-9-7-4.html "Changes in MySQL 9.7.4 (2026-10-20)"
[RN-26.7.0]: https://docs.oracle.com/cd/E17952_01/mysql-26.7-relnotes-en/news-26-7-0.html "Changes in MySQL 26.7.0 (2026-07-28)"
[RN-26.7.1]: https://docs.oracle.com/cd/E17952_01/mysql-26.7-relnotes-en/news-26-7-1.html "Changes in MySQL 26.7.1 (2026-08-18)"
[RN-26.10.0]: https://docs.oracle.com/cd/E17952_01/mysql-26.10-relnotes-en/news-26-10-0.html "Changes in MySQL 26.10.0 (2026-10-20)"
[RN-9.0]: https://downloads.mysql.com/docs/mysql-9.0-relnotes-en.a4.pdf "MySQL 9.0 Release Notes（mysql_native_password 移除记录，PDF）"
[MODEL-8.4]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/mysql-releases.html "MySQL 8.4 Releases: Innovation and LTS"
[MODEL-9.7]: https://docs.oracle.com/cd/E17952_01/mysql-9.7-en/mysql-releases.html "MySQL 9.7 Releases: Innovation and LTS"
[MODEL-26.10]: https://docs.oracle.com/cd/E17952_01/mysql-26.10-en/mysql-releases.html "MySQL 26.10 Releases: Innovation and LTS（版本号/血统规则）"
[NUTSHELL-8.4]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/mysql-nutshell.html "What Is New in MySQL 8.4 since MySQL 8.0"
[NUTSHELL-9.7]: https://docs.oracle.com/cd/E17952_01/mysql-9.7-en/mysql-nutshell.html "What Is New in MySQL 9.7"
[NUTSHELL-26.10]: https://docs.oracle.com/cd/E17952_01/mysql-26.10-en/mysql-nutshell.html "What Is New in MySQL 26.10"
[NATIVE-8.4]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/native-pluggable-authentication.html "Native Pluggable Authentication（8.4，含“9.0.0 移除”说明）"
[CACHING-8.0]: https://docs.oracle.com/cd/E17952_01/mysql-8.0-en/caching-sha2-pluggable-authentication.html "Caching SHA-2 Pluggable Authentication（8.0 默认认证插件）"
[CHARSET-8.4]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/charset-unicode-sets.html "Unicode Character Sets（utf8mb3 弃用）"
[PREREQ-8.4]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/source-installation-prerequisites.html "Source Installation Prerequisites（8.4，Boost 自 8.3 起捆绑）"
[PREREQ-9.7]: https://docs.oracle.com/cd/E17952_01/mysql-9.7-en/source-installation-prerequisites.html "Source Installation Prerequisites（9.7）"
[PREREQ-26.10]: https://docs.oracle.com/cd/E17952_01/mysql-26.10-en/source-installation-prerequisites.html "Source Installation Prerequisites（26.10）"
[BINARY-8.4]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/binary-installation.html "Installing MySQL on Unix/Linux Using Generic Binaries（命名规则）"
[UPGRADE-8.4]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/upgrading-from-previous-series.html "Changes in MySQL 8.4 / Upgrade chapter"
[UPGRADE-PATHS-8.4]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/upgrade-paths.html "Upgrade Paths（8.4）"
[UPGRADE-BEFORE-8.4]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/upgrade-before-you-begin.html "Before You Begin（8.4）"
[MAJOR-PATH]: https://docs.oracle.com/en-us/iaas/mysql-database/doc/major-version-upgrade.html "Oracle MySQL Database Service—Major Version Upgrade（LTS→下一 LTS、LTS→Innovation 路径）"
[YUM-UPGRADE]: https://docs.oracle.com/cd/E17952_01/mysql-26.10-en/updating-yum-repo.html "Upgrading MySQL with the MySQL Yum Repository（26.10）"
[MYSQLCHECK]: https://docs.oracle.com/cd/E17952_01/mysql-8.4-en/mysqlcheck.html "mysqlcheck（--check-upgrade）"
[REPO-8.4-PACKAGES]: https://repo.mysql.com/apt/debian/dists/trixie/mysql-8.4-lts/binary-amd64/Packages "Oracle MySQL APT 仓库 Packages（Debian trixie，8.4-lts）"
[REPO-RELEASE]: https://repo.mysql.com/apt/debian/dists/trixie/Release "Oracle MySQL APT 仓库 Release（Architectures: amd64）"
[MYSQL-VERSION-26.10]: https://github.com/mysql/mysql-server/blob/mysql-26.10.0/MYSQL_VERSION "MySQL 源码 MYSQL_VERSION（26.10.0，INNOVATION）"
[SRC-GITHUB-8.4]: https://github.com/mysql/mysql-server/tree/mysql-8.4.13 "MySQL 8.4.13 源码（CMakeLists/MYSQL_VERSION/packaging）"
[CDN-8.4.13]: https://cdn.mysql.com/archives/mysql-8.4/mysql-8.4.13-linux-glibc2.28-x86_64.tar.xz
[CDN-8.4.13-MD5]: https://cdn.mysql.com/archives/mysql-8.4/mysql-8.4.13-linux-glibc2.28-x86_64.tar.xz.md5
[CDN-9.7.4]: https://cdn.mysql.com/archives/mysql-9.7/mysql-9.7.4-linux-glibc2.28-x86_64.tar.xz
[CDN-9.7.4-MD5]: https://cdn.mysql.com/archives/mysql-9.7/mysql-9.7.4-linux-glibc2.28-x86_64.tar.xz.md5
[CDN-26.10.0]: https://cdn.mysql.com/archives/mysql-26.10/mysql-26.10.0-linux-glibc2.28-x86_64.tar.xz
[CDN-26.10.0-MD5]: https://cdn.mysql.com/archives/mysql-26.10/mysql-26.10.0-linux-glibc2.28-x86_64.tar.xz.md5
[CDN-8.0.46]: https://cdn.mysql.com/Downloads/MySQL-8.0/mysql-8.0.46-linux-glibc2.17-x86_64.tar.xz
[BLOG-8.0-LTS]: https://dev.mysql.com/blog-archive/introducing-mysql-innovation-and-long-term-support-lts-versions/ "Introducing MySQL Innovation and Long-Term Support (LTS) versions（2023-07-18）"
[BLOG-8.4-LTS]: https://blogs.oracle.com/mysql/mysql-april-2024-ga-releases-now-available "MySQL April 2024 GA Releases Now Available（8.4.0 LTS，2024-04-30）"
[BLOG-26.10]: https://blogs.oracle.com/mysql/a-more-predictable-mysql-release-model-calendar-versions-lts-and-innovation "A More Predictable MySQL Release Model: Calendar Versions, LTS, and Innovation"

> dev.mysql.com 对应路径（本机 403，供外部复核）：
> [8.4.13 release notes](https://dev.mysql.com/doc/relnotes/mysql/8.4/en/news-8-4-13.html)、[8.4 手册 What's New](https://dev.mysql.com/doc/refman/8.4/en/mysql-nutshell.html)、[26.10 发布模型](https://dev.mysql.com/doc/refman/26.10/en/mysql-releases.html)。

> 未验证项：9.7/26.10 是否存在 minimal tarball；RPM repomd 内每个包的 sha256（只验证了 repomd 可达）；9.7/26.10 升级章节 Table 3.1 的正文（镜像只返回章节目录）；以上不影响本文的版本/日期结论。
