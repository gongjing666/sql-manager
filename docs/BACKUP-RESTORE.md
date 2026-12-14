# 备份与恢复（BACKUP-RESTORE）

> 面向运维：讲清「备份文件长什么样」「出问题时怎么手工恢复」。插件内的按钮流程见 README，
> 实现细节见 [ARCHITECTURE.md](ARCHITECTURE.md) 第 7 节。

## 1. 存放位置与命名

```text
/www/server/sql_manager/backups/<ver>/
├── 8.4.13-20261214-134839-2db.sql.gz        # 逻辑备份：<ver>-<时间>-<库数>db.sql.gz
├── 8.4.13-20261214-134839-2db.sql.gz.json   # 元信息（sha256/库/表数/是否校验过）
├── 8.4.13-20261214-140043-physical.tar.gz   # 物理备份：<ver>-<时间>-physical.tar.gz
└── 8.4.13-20261214-140043-physical.tar.gz.json
```

元信息示例：

```json
{
  "ver": "8.4.13", "type": "logical", "created_at": 1797227319,
  "databases": ["app_db", "demo_db"], "tables": 3,
  "sha256": "9de5a0612f0e813fa4cdac8a3dfaafba666f5b3366f8feb4cf3ba27adbb70c39",
  "size": 12160, "note": "验收：全库逻辑备份",
  "method": "mysqldump --single-transaction", "compress": true, "verified": true
}
```

## 2. 逻辑备份（推荐日常）

生成命令（插件实际执行的等价形式）：

```bash
mysqldump --defaults-file=/www/server/sql_manager/tmp/client-8_4_13.cnf \
  --single-transaction --quick --routines --events --triggers \
  --set-gtid-purged=OFF --default-character-set=utf8mb4 --hex-blob \
  --no-tablespaces --databases app_db demo_db | gzip -6 > backup.sql.gz
```

- `--single-transaction`：InnoDB 一致性快照，**不锁表**，业务可继续写入。
- `--routines --events --triggers`：存储过程/事件/触发器一并导出。
- `--set-gtid-purged=OFF`：便于恢复到任意实例（不要求 GTID 对齐）。
- `--hex-blob`：二进制列安全。

### 手工恢复（整份，含建库语句）

```bash
# 注意：dump 里带 CREATE DATABASE / USE，会覆盖同名库的表结构
gunzip -c backup.sql.gz | mysql --socket=/www/server/mysql_mgr/run/8.4.13/mysql.sock -uroot -p
```

### 手工恢复（只恢复单个库到新库）

```bash
mysql ... -e 'CREATE DATABASE app_restore CHARACTER SET utf8mb4'
gunzip -c backup.sql.gz \
  | sed -E 's/^CREATE DATABASE.*;//I; s/^USE `[^`]+`;//I' \
  | mysql ... app_restore
```

插件内的「恢复到指定库」就是上面这个流程（流式过滤 + 目标库），失败会保留原库。

## 3. 物理备份（大数据量/整实例）

生成方式：`FLUSH TABLES WITH READ LOCK` → `tar czf datadir` → `UNLOCK TABLES`。
短锁窗口内只做文件打包，适合单实例几十 GB 以内；**TB 级请用 XtraBackup 或云盘快照**。

### 手工恢复（必须停实例）

```bash
ver=8.4.13
systemctl stop sql-manager-mysql-8_4_13.service
cd /www/server/mysql_mgr/data
mv $ver $ver.bak-$(date +%Y%m%d-%H%M%S)      # 先保留现场，回滚用
mkdir $ver
tar -xzf /www/server/sql_manager/backups/$ver/<file>-physical.tar.gz -C $ver
chown -R mysql:mysql /www/server/mysql_mgr/data/$ver
systemctl start sql-manager-mysql-8_4_13.service
```

插件内的物理恢复会做同样的事，并在启动/连通失败时自动回滚到原数据目录。

## 4. 校验与告警

```bash
# 完整性（逻辑备份）
gzip -t /www/server/sql_manager/backups/8.4.13/xxx.sql.gz && echo OK
# 与备份记录比对
sha256sum -c <(python3 -c "import json;d=json.load(open('xxx.json'));print(d['sha256']+'  xxx')")
```

`backup_verify` 做完这两步会把 `verified: true` 写回元信息，页面显示「已校验」。

## 5. 计划备份

插件写 `/etc/cron.d/sql_manager_<ver>`（示例）：

```cron
0 3 * * * root "/www/server/panel/pyenv/bin/python3" "/www/server/panel/plugin/sql_manager/bin/sm_backup_cron.py" \
  --ver 8.4.13 --type logical --databases app_db,demo_db --keep 5 >> /www/server/sql_manager/logs/backup_cron.log 2>&1
```

- 任务只负责「创建备份任务」，真正的备份在独立 worker 里跑，不会卡住 cron。
- 保留份数 `--keep N` 在 worker 完成后按时间倒序清理。
- 关闭计划：面板备份页关闭开关，或删除该 cron 文件。

## 6. 常见问题

| 现象 | 原因 | 处理 |
|---|---|---|
| `mysqldump: Got error: 1045 Access denied` | root 密码被改过但注册表没更新 | 在插件内置 root 新密码，或改 `registry.json`（0600） |
| 恢复后数据表变少 | dump 用了 `--databases`，恢复到同名库会先建库但不删表 | 先 `DROP DATABASE`，或恢复到新库再切流量 |
| 恢复报 `Unknown collation` | 目标实例版本低于源（如 8.0 → 5.7） | 用高版本或先转字符集 |
| 物理恢复后起不来 | 数据目录属主/权限不对 | `chown -R mysql:mysql <datadir>`，看 `error.log` |
| 备份文件 0 字节 | 磁盘满 / mysqldump 权限不足 | 检查 `df -h` 与任务日志 `task.log` |
| 计划备份没跑 | cron 服务未启动 / 文件权限 | `systemctl status cron`，`ls -l /etc/cron.d/` |
