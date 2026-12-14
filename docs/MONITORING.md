# 监控（MONITORING）

> 设计目标：**不占面板请求**、**不依赖外部组件**、**指标可解释**。采集器是独立守护进程，
> 面板只读时序结果。所有指标都来自 MySQL 自己的 `SHOW GLOBAL STATUS`。

## 1. 数据链路

```text
bin/sm_observer.py（systemd: sql-manager-observer.service，Restart=always）
   每 5 秒：对每个「运行中」实例 SHOW GLOBAL STATUS
            -> 减去上一样本得到一阶速率（QPS/TPS/慢查询/BPS/各类语句速率）
            -> 计算派生比率（缓冲池命中率、磁盘临时表占比）
            -> INSERT OR REPLACE 到 /www/server/sql_manager/db/monitor.sqlite3
   每小时：DELETE 超过 retention_days（默认 7 天）的样本 + WAL checkpoint
面板 monitor_* 接口 -> 只读该 sqlite（mode=ro），按 range 分桶聚合
```

为什么不用面板进程采集：面板是 gevent 单线程，任何阻塞式采样都会让整个面板卡住；
独立进程还能做到「面板重启不影响采样、采集器崩溃自动拉起」。

## 2. 采样字段

| 字段 | 来源 | 含义 |
|---|---|---|
| `qps` | `Questions` 速率 | 每秒客户端语句数（不含复制/存储过程内部语句） |
| `tps` | `Com_commit + Com_rollback` 速率 | 每秒事务完成数 |
| `conns` | `Threads_connected` | 当前连接数 |
| `threads_running` | `Threads_running` | 正在执行的线程数（真正的并发压力） |
| `bps_in` / `bps_out` | `Bytes_received` / `Bytes_sent` 速率 | 网络吞吐 |
| `slow` | `Slow_queries` 速率 | 慢查询发生速率 |
| `selects/inserts/updates/deletes` | `Com_*` 速率 | 各类语句速率 |
| `hit_rate` | `1 - Innodb_buffer_pool_reads / Innodb_buffer_pool_read_requests` | 缓冲池命中率（%） |
| `tmp_disk_ratio` | `Created_tmp_disk_tables / Created_tmp_tables` | 磁盘临时表占比（%） |
| `deadlocks` | `Innodb_deadlocks` 累计值 | 死锁累计次数 |
| `uptime` | `Uptime` | 实例运行秒数（用于识别重启） |

原始 38 个计数器清单与派生公式见 `sql_manager/data/monitor_metrics.json`（前端与文档共用）。

## 3. 面板接口与分桶

`monitor_snapshot(ver, range)` 的 `range` 与聚合桶：

| range | 窗口 | 桶 | 典型点数 |
|---|---|---|---|
| `5m` | 300s | 5s（原样） | ≤ 60 |
| `1h` | 3600s | 30s | 120 |
| `6h` | 21600s | 120s | 180 |
| `24h` | 86400s | 300s | 288 |

返回 `points[]`（时序）、`latest`（最新点，实例在线时补一条实时值）、
`summary{qps_avg,qps_max,conns_max,slow_total}`、`sources{observer,server,uptime}`。

## 4. 健康判定

`data/monitor_metrics.json` 的 `health` 规则：

| 指标 | 正常 | 警告 | 修复建议 |
|---|---|---|---|
| 缓冲池命中率 | ≥ 99% | 97%–99% | 增大 `innodb_buffer_pool_size` |
| 连接使用率 | < 70% | 70%–85% | 调大 `max_connections` 或排查连接泄漏 |
| 磁盘临时表占比 | < 10% | 10%–25% | 增大 `tmp_table_size` / `max_heap_table_size` |
| 慢查询速率 | 0/s | < 1/s | 看慢日志与索引 |

`get_overview.health` 会把上述规则与「版本已 EOL」「实例未运行」合并成一个 0–100 分与告警列表。

## 5. 数据源完整性诊断

`monitor_diagnose` 逐项检查并给出 `fix`：

1. 采集器开关（注册表 `observer.enabled`）
2. 采集器进程（`db/observer.pid` + `/proc` 启动时间双校验，避免 pid 复用误判）
3. 时序库文件存在、可读
4. 样本新鲜度（> 120 秒未更新判为 stale）
5. 实例是否运行
6. 慢查询日志是否开启
7. 该版本最近 1 小时是否有样本

## 6. 额外诊断接口

- `monitor_innodb`：`SHOW ENGINE INNODB STATUS` 摘要（死锁段、事务段）+ 缓冲池/IO/锁/行操作四组指标。
- `monitor_replication`：`SHOW REPLICA STATUS`（8.0.22+）兼容 `SHOW SLAVE STATUS`，给出 IO/SQL 线程、延迟、GTID、最后错误。
- `monitor_slowlog`：慢查询日志尾部（与 `logs_tail(kind=slow)` 同源）。
- `processlist` / `kill_process`：实时连接与终止（服务页）。

## 7. 开销与容量

| 项 | 实测/估算 |
|---|---|
| 采集器 CPU | 单实例 < 0.2% 单核（每 5 秒一次 `SHOW GLOBAL STATUS`） |
| 采集器内存 | 约 30–40 MB（Python + sqlite） |
| 存储 | 每实例约 **17,280 行/天**，单行约 120 B → **约 2 MB/天，7 天约 15 MB** |
| 面板侧 | 每次 `monitor_snapshot` 一次只读 SQLite 聚合查询，实测 8–60 ms |

实测数据（本次验收环境，MySQL 8.4.13）：采样 5 秒一条，`qps=0.6`、`conns=1`、
`hit_rate=97.74%`，`db/monitor.sqlite3` 在 20 秒内积累 4 条样本、文件 < 20 KB。

## 8. 与「专业 APM」的边界

内置能力到**实例级/语句级统计**（QPS、延迟分位需外部工具、错误率、慢查询、InnoDB 内部）。
需要 SQL 指纹级 TopN、火焰图、调用链时，接 OpenTelemetry / Performance Schema 消费端 /
Percona PMM；本插件的 `monitor_innodb` 与 `processlist` 可作为快速入口。

## 9. 排障清单

| 现象 | 先看 | 处理 |
|---|---|---|
| 监控页无数据 | `monitor_diagnose` | 按每项 `fix` 执行；常见是采集器未启动 |
| 曲线中断 | `monitor_status.stale`、`observer.log` | 实例重启会重置计数器（速率按新基线从 0 起） |
| 命中率突然下降 | 缓冲池是否被改小 / 是否有大表全扫 | 配置页体检 + 慢日志 |
| 连接数尖峰 | `processlist` 的 `time`/`state` | 查连接泄漏或慢语句堆积 |
| sqlite 变大 | `monitor_status.db_size` | 调小 `retention_days`（注册表）或清理旧样本 |
