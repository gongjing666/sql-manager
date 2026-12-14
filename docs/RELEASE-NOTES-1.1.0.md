# 1.1.0 发布说明（2026-12-14）

## 一句话

从「多版本并存」改为**只管理一个 MySQL 实例**，并**接管面板标准路径**：面板「数据库」页可以直接看到、创建、删除、改密这个实例里的库。

## 为什么要改

面板的 MySQL 模块把路径写死为 `/www/server/mysql`，凭据读 `/etc/my.cnf` 的 socket/port 与面板库的 `config.mysql_root`。
1.0.0 的独立路径（`/www/server/mysql_mgr/<patch>`）虽然不冲突，但面板原生功能看不到它。1.1.0 遵循面板逻辑，把这层桥接做进插件。

## 变更

### 单实例
- 只允许一个实例；已安装时再次安装会被拒绝并提示先卸载。
- 卸载后才能换版本；版本线仍限 LTS（8.0 / 8.4 / 9.7），默认与推荐 8.4.13。

### 面板接管（本版重点）
| 项 | 值 |
|---|---|
| basedir | `/www/server/mysql` |
| datadir | `/www/server/data` |
| socket | `/tmp/mysql.sock` |
| port | `3306` |
| 配置 | `/etc/my.cnf`（首段 `[mysqld]`，面板不再覆盖） |
| 服务 | `/etc/init.d/mysqld` + systemd `mysqld.service` |
| 版本标记 | `/www/server/mysql/version.pl` |
| 面板凭据 | 面板库 `data/db/panel.db` 的 `config.mysql_root` |

### 面板集成自检
- `panel_status()`：7 项逐项检查 + 0–100 分；`panel_repair()` 一键幂等修复。
- 概览页展示集成状态，不通过时可直接修复。

### UI
- 单实例「实例页」替代多版本矩阵；安装向导只允许装一个。
- 禁用浏览器原生控件（自绘下拉/勾选/滚动条）、弹窗圆角、关闭按钮重做、间距按内容自适应、整体贴合面板视觉。

### 修复
- 卸载 / 删备份 / truncate 的 confirm 参数（前端按需传，后端两种写法都兼容）。
- 监控命中率百分数被重复 ×100 导致曲线压平。
- 备份凭据文件未加引号，密码含 `#` 时被当作注释截断。

## 升级注意

- **从 1.0.0 升级会重建实例**：1.0.0 装的是独立路径，1.1.0 要装到 `/www/server/mysql`。
  升级前请用 1.0.0 备份（备份文件在 `/www/server/sql_manager/backups`，升级不会删除），装好后用 1.1.0 恢复。
- 若面板已自带 MySQL（`/www/server/mysql` 已存在），请先确认是否需要保留；插件安装会接管该路径。

## 验证摘要

| 项 | 结果 |
|---|---|
| 面板 `db_mysql.panelMysql().set_host(...)` | True，查询返回 8.4.13 / `/www/server/data/` / `/tmp/mysql.sock` |
| 面板建库 / 删库 | 「添加成功」/「删除成功」 |
| 插件 `panel_status()` | recognized=true，score=100 |
| 面板 API | 33/33 通过 |
| 备份 + 校验 + 恢复 | gzip -t 通过、sha256 记录、恢复 500 行 |
| 无头 9 页签 | 见 docs/VERIFICATION.md |
