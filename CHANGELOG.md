# 变更记录（CHANGELOG）

## 1.1.3 — 2026-12-14

### 变更
- **移除「数据库」与「备份」两个页签**：这两块交回宝塔面板原生功能管理。插件页签由 9 个减为 **7 个**
  （概览 / 安装 / 服务 / 用户 / 配置 / 监控 / 日志）。后端 API 与 `btsm db` / `btsm backup` 命令保留，仅 UI 不再暴露。
- 监控页「网络流量」图表卡改为整行铺满（`.sm-net-chart { grid-column: 1 / -1 }`），不再右侧留白。

### 修复
- **体检建议「填入」改为修改已有设置项**：根因是建议项用运行时变量名（`bind_address`，下划线），
  而 my.cnf 里是 `bind-address`（连字符），字面比较匹配不到 → 被当成新增，写出重复且冲突的参数行。
  - 前端：匹配前统一 `lower + _→-`，写回沿用已有行拼写；优先用后端新字段 `fix.section` / `fix.exists`；
    `exists=true` 走「待保存（修改）」，`false` 才新增；重复点击幂等。
  - 后端：`cnf_diagnose` 的 `fix` 直接对齐 my.cnf 真实拼写，并附 `section`、`exists`，容量值转可读（`40233539174` → `37G`）；
    `CnfFile.set` 增加等价匹配（两种拼写都命中同一行）。

### 实测

| 项 | 结果 |
|---|---|
| 页签数 | 7（无「数据库」「备份」入口） |
| 真实面板「填入」 | 行数 42→42、该行变「待保存」、提示「已填入待保存（修改 bind-address）」、无 `bind_address` 新增行 |
| 后端保存 | 用 `bind_address` 提交只改 `bind-address` 一行：48 行→48 行 |
| 监控「网络流量」 | 容器 968，卡片 968，右边界 gap 0 |
| 无头验收 | 7/7 页签通过、pageerror 0、console error 0 |

## 1.1.2 — 2026-12-14

## 1.1.2 — 2026-12-14

### 变更
- **弹层宽度 700px → 1000px**（视口不足时收敛为 `视口宽 - 40`，水平居中），宽档启用两列布局：
  概览页「面板集成」与「健康检查」并排、「最近任务」与「采集器」并排，实例信息改为四列。
- 面板集成卡里的路径/配置值允许换行显示完整，不再被省略号截断。

### 修复
- 启动期几何同步不再重建 DOM（此前 `#sm-root` 出现后约 58ms、190ms 各整壳重绘一次，
  会让刚出现的页签按钮被替换，导致自动化/快速点击偶发 `element was detached from the DOM`）。

### 实测（纵向滚动幅度，`#smContent` 溢出像素）

| 视口 | 700px（1.1.1） | 1000px（1.1.2） | 降幅 |
|---|---|---|---|
| 1390×903 | 1326px | 384px | −71% |
| 1024×768 | 1443px | 501px | −65% |

四视口（1024×768 / 1366×768 / 1390×903 / 1440×900 / 1920×1080）宽度与几何全部通过；无头 9/9、pageerror 0。

## 1.1.1 — 2026-12-14

## 1.1.1 — 2026-12-14

### 修复
- **弹层尺寸与位置**：面板把插件弹层按「初始内容高度 163px」做垂直居中（`top=370`），
  之后内容撑到 893px 却没有重新定位，导致窗口偏下、底部被视口截断。
  现在插件渲染完成后主动把宿主 `.layui-layer` 的高度限制在视口内（`clamp(560, 86vh, vh-60)`）并垂直居中，
  内容区固定高度、超出只在内部滚动；`window.resize` 与页签切换都会重算。
- 实测：1366×768 / 1390×903 / 1440×900 / 1920×1080 四个视口弹层四边均完整可见（脚本 `scripts/dev/check-geometry.mjs`）。

## 1.1.0 — 2026-12-14

## 1.1.0 — 2026-12-14

**架构调整：多版本并存 → 单实例 + 融入宝塔面板。**

### 变更
- **只管理一个 MySQL 实例**：删除多版本矩阵与并行安装；已安装时再次安装会被拒绝并提示先卸载。
- **接管面板标准路径**，使面板原生功能直接可用：
  - basedir `/www/server/mysql`、datadir `/www/server/data`、socket `/tmp/mysql.sock`、port `3306`；
  - 配置写 `/etc/my.cnf`（首段 `[mysqld]`，面板 `CheckMyCnf` 检测到后不会覆盖）；
  - 服务脚本 `/etc/init.d/mysqld`（面板 `class/tools.py`、`script/restart_database.py` 调用）；
  - 版本标记 `/www/server/mysql/version.pl`；
  - root 密码写入面板库 `data/db/panel.db` 的 `config.mysql_root`（面板 `db_mysql.py` 读取）。
- **面板集成自检与修复**：新增 `panel_status()` / `panel_repair()`，逐项检查路径、服务脚本、my.cnf socket/port、面板凭据。
- 安装/构建流水线改为单实例：装到标准路径 → 初始化 → 启动 → 设密 → 写面板约定文件 → 自检。
- 前端（v1.1.0）：单实例「实例页」替代安装矩阵；禁用浏览器原生控件、弹窗圆角、关闭按钮重做、间距按内容自适应、整体贴合面板视觉；新增「面板集成」状态卡与一键修复。

### 修复
- 真实面板危险操作 confirm 参数：卸载/删备份接受 `confirm=1` 或名称，truncate 接受表名（后端两种写法都兼容）。
- 监控命中率为百分数时被前端重复 ×100 导致曲线压平。
- 面板 v13 的 `config` 表在 `data/db/panel.db`（不是 `data/default.db`），凭据写入位置已修正。

### 验证
- 面板原生「数据库」API 对本插件实例：`GetDatabasesList` 列出、`AddDatabase` 返回「添加成功」、`DeleteDatabase` 返回「删除成功」。
- 插件 `panel_status()` recognized=true、score=100；`/www/server/mysql`、`version.pl`、`/etc/init.d/mysqld`、`/etc/my.cnf`、`config.mysql_root` 全部通过。
- 真实面板无头 9 页签验收（v1.1.0 前端）见 docs/VERIFICATION.md。

## 1.0.0 — 2026-12-14

## 1.0.0 — 2026-12-14

首个正式版。功能范围与验收证据见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。

### 新增
- **安装**：MySQL 8.0 / 8.4 / 9.7 / 26.10 四个版本线的官方二进制安装（官方 MD5 + GPG 分离签名校验、
  `--initialize-insecure` 初始化、随机 root 密码、systemd 托管）与源码构建（依赖自动补全 + cmake + make）。
- **版本与服务**：多版本并存、端口自动避让、启停/重启/重载、进程列表与终止、卸载（数据可选保留）。
- **配置**：my.cnf 行级解析编辑、60 项变量知识库、4 个预设档、0–100 分配置体检、快照与回滚、运行时变量。
- **库/表**：库列表与详情、建库删库、表操作、只读 SQL 查询台。
- **用户**：创建/改密/锁定/删除、按库授权与回收、权限详情、认证插件按版本线过滤。
- **备份**：逻辑（mysqldump 单事务）与物理（FTWRL + tar）备份、gzip 与 sha256 校验、按份数清理、
  `/etc/cron.d` 计划备份；恢复到指定库、物理恢复失败自动回滚。
- **监控**：独立采集器（5 秒采样 → sqlite，7 天保留）、QPS/TPS/连接/命中率/慢查询/吞吐/死锁、
  5m/1h/6h/24h 分桶、InnoDB 与复制状态、数据源完整性诊断。
- **工程**：`btsm` CLI、任务中心（进度+增量日志+取消）、审计日志、`scripts/` 打包/同步/版本号、
  `scripts/dev/` 面板会话、API 批量校验、无头浏览器 9 页签验收。

### 已修复的真实环境问题（首次安装即暴露）
- Debian 13（trixie）只提供 `libaio.so.1t64`，MySQL 二进制链接 `libaio.so.1` → 安装器自动补兼容软链。
- my.cnf 与运行目录必须在 `mysql` 用户可读路径下（`mysql_mgr/run/<ver>`），否则 mysqld 启动即失败。
- 面板只重载插件主模块，兄弟模块会残留旧代码 → 主模块导入时主动 reload `sm_*`。
- pymysql 在空参数时仍对 SQL 做 `%` 格式化，`@'%'` 会报错 → 空参数统一传 `None`。
- 查询结果含 `datetime` 时面板 `jsonify` 失败 → 查询层统一转 JSON 安全类型。
- `tables` / `rows` 是 MySQL 保留字，information_schema 查询必须换别名。
- 并发重试同一版本时，失败的旧任务会把已成功的登记改写成 `origin=failed`（竞态）→ 失败处理增加保护：`binary/source` 记录不被降级。

### 前后端契约修复（真实面板联调）
- `cnf_get.sections` 由数组改为「段名 → 条目数组」对象（附 `order`/`includes`/`blocks`），修复配置页显示「未找到 my.cnf」。
- 库/表/用户的时间字段统一为 unix 秒（SQL 用 `UNIX_TIMESTAMP`），修复「最近更新 --」「NaN 天前」。
- `monitor_status` 增加嵌套 `observer` 对象，修复监控页误报「采集器未运行」。
- `backup_policy.limits` 补 `free_bytes/total_bytes/backup_dir_bytes`，修复备份页「0 B 可用」。
- `install_check.plan.memory` 改为 `{total, available}`。
- 概览实时统计库数/用户数（60 秒缓存）。
- 新增 `is_eol` 布尔（`versions[]` 与 `releases.series[]`），前端只按它显示 EOL 徽标。

### 验证
- **源码构建实测**：MySQL 9.7.4 LTS 从官方源码包（409.6 MB）自动补依赖 → cmake（16 参数）→ `make -j16` →
  `make install` → 初始化 → 启动，全程 938 秒（15.6 分钟），与 8.4.13（二进制）并存运行（3307/3306）。- 真实安装 MySQL 8.4.13（官方 tarball，MD5 与 GPG 双校验通过）并跑通建库/建表/写数/建用户/授权/
  改密/锁定/备份/校验/恢复/监控全链路；面板 API 32 个端点全通过；无头浏览器 9 页签截图。
  详见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。