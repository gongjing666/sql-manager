# 变更记录（CHANGELOG）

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