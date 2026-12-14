# SQL Manager API 契约（前后端唯一事实来源）

> 面板调用方式：`POST /plugin?action=a&name=sql_manager&s=<方法名>`，表单参数即 `args`。
> 后端 `sql_manager/sql_manager_main.py` 的 `class sql_manager_main` 中同名方法被反射调用。
> 统一返回信封：

```json
{"status": true, "msg": "", "data": { ... }}
```

失败：`{"status": false, "msg": "错误原因"}`。**前端一律先判 `status`，再读 `data`。**

## 0. v1.1.3 变更：数据库/备份页签交回面板

> `db_*` 与 `backup_*` 方法**仍然保留**（面板 API、`btsm db` / `btsm backup` 可用），
> 但插件 UI 自 1.1.3 起不再提供「数据库」「备份」两个页签——这两块由宝塔面板原生功能管理。
> 前端页签为 7 个：概览 / 安装 / 服务 / 用户 / 配置 / 监控 / 日志。

## 0.1 v1.1.0 变更：单实例 + 面板接管

> 1.1.0 起插件**只管理一个 MySQL 实例**，并接管面板标准路径，使面板原生「数据库」功能可用：

| 项 | 值 |
|---|---|
| basedir | `/www/server/mysql`（面板硬编码路径） |
| datadir | `/www/server/data` |
| socket | `/tmp/mysql.sock` |
| port | `3306` |
| 配置文件 | `/etc/my.cnf`（含 `[mysqld]`，面板 `CheckMyCnf` 检测到后不会覆盖） |
| 服务脚本 | `/etc/init.d/mysqld start|stop|restart|status`（面板服务管理调用） |
| 面板标记 | `/www/server/mysql/version.pl` |
| 面板凭据 | 面板库 `/www/server/panel/data/default.db` 表 `config` 字段 `mysql_root` |

**因此：**

- 所有接口的 `ver` 参数变为**可选**：不传即当前实例；传了必须等于当前实例版本，否则返回 `status:false`。
- `versions()` 返回 0 或 1 个实例；已安装时 `install_check` 会把「已存在实例」列为 blocker。
- 新增 `panel_status()`：面板集成状态自检（见第 1 节）。
- 前端不再展示多版本矩阵/并行安装；安装页在「已安装」时只展示实例卡片 + 卸载/换版本入口。

## 0.1 通用约定

- `ver`：版本目录名，形如 `8.0.46` / `8.4.13` / `9.7.4` / `26.10.0`（= 补丁号，一补丁一目录）。
- `series`：版本线 `8.0` / `8.4` / `9.7` / `26.10`。
- 所有写操作要求面板管理员（`session.uid == 1`），否则返回 `status:false`。
- 时间戳统一 unix 秒（`int`）。大数字节统一 `int`（前端格式化为 GB/MB）。
- 长任务（安装/构建/备份/恢复）立即返回 `job_id`，前端轮询 `job_state` / `job_log`。

## 1. 基础

| 方法 | 参数 | data 关键字段 |
|---|---|---|
| `ping` | - | `pong`, `panel`, `mysql_root`, `data`, `gevent_safe`, `version` |
| `get_env` | - | `plugin{name,version,path}`, `panel{path,python}`, `mysql{root,installed,client}`, `data{root,registry,managed}`, `observer{running,pid,last_sample}`, `host{cpu,mem,disk,distro,kernel}` |
| `get_overview` | - | `versions[]`(0或1), `instance`, `count`, `running`, `jobs[]`, `summary{running,failed,total}`, `observer`, `health{score,level,alerts[]}` |
| `panel_status` | - | `recognized`, `version_pl{path,value}`, `initd{path,executable}`, `cnf{path,exists,socket,port}`, `panel_db{path,mysql_root_set,match}`, `service_name`, `checks:[{id,title,level,detail,fix}]` |

`get_overview.health`：`{score:0-100, level:'ok'|'warn'|'risk', alerts:[{level,title,detail,fix}]}`

## 2. 版本与安装

| 方法 | 参数 | data |
|---|---|---|
| `versions` | - | `versions`(0–1 个 `{v,series,patch,status,port,socket,socket_ready,datadir,basedir,size,lts,eol,is_eol,origin,uptime,dbs,users}`), `count`, `instance`(或 null), `registry` |
| `version_detail` | `ver` | `v`,`meta{full_version,compile_os,compile_machine,compile_options,charset,datadir,basedir,tmpdir,pid_file,socket,port}` ,`service`,`registry`,`manifest`,`cnf{path,lines}` |
| `releases` | `force=1`(可选) | `series:[{series,latest,lts,eol,support_end,release_date,patches:[{patch,date,url,sha256,size}]}]`, `fetched_at`, `cached`, `source` |
| `releases_refresh` | - | 同上，强制联网刷新后返回 |
| `install_check` | `series,patch,method` | `ok`, `blockers:[str]`, `warnings:[str]`, `plan{port,datadir,basedir,socket,memory,disk_free,need_bytes,deps_ok}` |
| `install_start` | `series,patch,method,port,datadir,basedir,root_password` | `job_id` |
| `build_start` | `series,patch,port,datadir,opt_profile,extra_cmake` | `job_id` |
| `deps_probe` | `series` | `platform{id,ver,family}`, `required:[{pkg,state:'ok'\|missing'}]`, `missing:[]`, `plan:[{cmd,packages}]`, `toolchain{}` |
| `install_methods` | - | `methods:[{id:'binary'\|'source',title,desc,download,time_hint,offline_ok}]` |
| `uninstall_check` | `ver` | `ok`,`blockers`,`warnings`,`artifacts:[{path,size}]`,`protect:[{name,size}]` |
| `uninstall_version` | `ver,confirm,drop_data` | `removed:[], kept:[]` |

`status` 取值：`running` 服务在跑；`stopped` 已安装未启动；`installing` 安装中（`incomplete:true`）。

## 3. 长任务

| 方法 | 参数 | data |
|---|---|---|
| `job_state` | `job_id` | `job_id`, `state{status:'running'\|'done'\|'failed'\|'cancelled',phase,progress:0-100,message,error,pid,started_at,ended_at}`, `log_lines`, `tail:[]`(最后120行) |
| `job_list` | `ver,kind,status`(均可选) | `jobs:[{job_id,kind,ver,status,created_at,title,progress,phase}]` |
| `job_log` | `job_id,offset` | `next`, `lines:[]` |
| `job_cancel` | `job_id` | `cancelled`, `killed` |
| `jobs_summary` | - | `total`, `running`, `failed`, `running_jobs:[{job_id,title,progress,phase}]` |

`kind` ∈ `install` / `build` / `backup` / `restore` / `uninstall`。

## 4. 服务

| 方法 | 参数 | data |
|---|---|---|
| `service_status` | `ver` | `v`,`running`,`pid`,`port`,`socket`,`socket_ready`,`uptime`,`full_version`,`connections`,`threads_running`,`unit{name,enabled}`,`datadir`,`log_error` |
| `service_action` | `ver,do:'start'\|'stop'\|'restart'\|'reload'`（兼容 `act`/`action`；**不要用 `action`**，面板用它做路由校验） | `v`,`running`,`ready`,`output`,`service{...}` |
| `processlist` | `ver` | `processes:[{id,user,host,db,command,time,state,info}], count` |
| `kill_process` | `ver,id` | `id`,`killed` |

## 5. 配置（my.cnf）

| 方法 | 参数 | data |
|---|---|---|
| `cnf_get` | `ver` | `path`,`exists`,`sections:{'[mysqld]':[{key,value,line,comment}]}`,`order:[]`,`includes:[]`,`effective:{key:value}`,`mtime`,`size` |
| `cnf_save` | `ver,changes:[{section,key,value,remove}]`, `note`, `apply`（默认 `1`：保存后自动生效；`0` 只写文件） | `path`,`applied`,`errors`,`snapshot{id,file}`,`applied_action:'restart'\|'reload'\|'none'`,`ready`,`apply_error`,`duration_ms`,`runtime_applied:[vars]`,`runtime_errors:[msg]`,`restart_required`,`reload_required`,`deduped:[{section,key,value,kept_value}]` |
| `cnf_kb` | `q`(可选) | `vars:{name:{section,type:'size'\|'num'\|'enum'\|'bool'\|'str',default,range,recommend,doc,title,brief,tier:'basic'\|'adv'}}` |
| `cnf_profiles` | - | `profiles:[{id,title,desc,for_series:[],cpu,mem_gb,items:{key:value}}]` |
| `cnf_apply_profile` | `ver,profile` | 同 `cnf_save` 的返回（预设套用会自动生效/重启） |
| `cnf_diagnose` | `ver` | `score:0-100`,`checks:[{id,title,level:'ok'\|'warn'\|'risk',detail,fix{key,value,reason}}]` |
| `cnf_snapshots` | `ver` | `snapshots:[{id,file,created_at,note,size}]` |
| `cnf_restore` | `ver,id` | `restored`,`snapshot`,`applied_action`,`ready`,`apply_error`,`duration_ms`,`runtime_applied`,`runtime_errors`,`deduped`（回滚后自动生效，行为同 `cnf_save`） |
| `runtime_vars` | `ver,q,limit` | `vars:{name:value}`, `count` |
| `runtime_set` | `ver,key,value` | `key`,`old`,`value` |

## 6. 数据库

| 方法 | 参数 | data |
|---|---|---|
| `db_list` | `ver` | `databases:[{name,charset,collation,tables,rows,size,data_size,index_size,engine,system,last_updated}], total_size`, `tables` |
| `db_create` | `ver,name,charset,collation` | `name`,`charset`,`collation` |
| `db_drop` | `ver,name,confirm` | `name` |
| `db_detail` | `ver,db` | `db`,`charset`,`collation`,`tables:[{name,engine,rows,size,data_size,index_size,created,updated,collation,comment}]`,`total_size`,`engines:{}` |
| `tables_list` | `ver,db,q,page,limit` | `tables:[]`,`total`,`page`,`page_size` |
| `table_action` | `ver,db,table,action:'optimize'\|'analyze'\|'check'\|'truncate'\|'drop'` | `action`,`table`,`output` |
| `sql_query` | `ver,sql,db,limit` | `columns:[]`,`rows:[[]]`,`row_count`,`elapsed_ms`,`truncated`,`statement` |
| `db_charsets` | - | `charsets:[{name,default_collation,maxlen}]`,`collations:[{name,charset,is_default}]` |

## 7. 用户与权限

| 方法 | 参数 | data |
|---|---|---|
| `user_list` | `ver` | `users:[{user,host,plugin,locked,expired,has_password,ssl_type,is_root,db_count,global_privs:[],last_seen}]`, `count` |
| `user_create` | `ver,user,host,password,auth_plugin,grants:[{db,privs:[]}]` | `user`,`host` |
| `user_drop` | `ver,user,host,confirm` | `user`,`host` |
| `user_password` | `ver,user,host,password` | `user`,`host`,`changed` |
| `user_grants` | `ver,user,host` | `global:[]`,`databases:[{db,privs:[]}]`,`tables:[]`,`resource_limits{}` |
| `user_grant` | `ver,user,host,db,privs:[]` | `user`,`host`,`db`,`privs` |
| `user_revoke` | `ver,user,host,db,privs:[]` | `user`,`host`,`db`,`privs` |
| `user_lock` | `ver,user,host,locked` | `user`,`host`,`locked` |
| `privileges_catalog` | - | `privileges:[{name,level,title}]`,`presets:[{id,title,privs:[]}]`,`hosts:[]` |

## 8. 备份与恢复

| 方法 | 参数 | data |
|---|---|---|
| `backup_list` | `ver` | `backups:[{file,path,size,created_at,type:'logical'\|'physical',databases:[]|'all',note,sha256,verified,age_hours}], total_size`, `dir` |
| `backup_start` | `ver,type,databases:[],note,compress,lock_tables` | `job_id` |
| `backup_restore` | `ver,file,target_db,drop_first` | `job_id` |
| `backup_delete` | `ver,file` | `file` |
| `backup_verify` | `ver,file` | `ok`,`size`,`tables`,`sha256`,`elapsed_ms`,`error` |
| `backup_schedule` | `ver`(读) / `ver,enabled,cron,keep,type,databases`(写) | `schedule{enabled,cron,keep,type,databases,last_run,next_run}`,`cron_valid`,`error` |
| `backup_policy` | - | `defaults{cron,keep,type,compress,retention_days}`,`limits{}` |

## 9. 监控

| 方法 | 参数 | data |
|---|---|---|
| `monitor_status` | - | `observer{running,pid,interval,last_sample,points,db_size,retention_days}`,`enabled` |
| `monitor_toggle` | `enabled` | `enabled` |
| `monitor_snapshot` | `ver,range:'5m'\|'1h'\|'6h'\|'24h'` | `range`,`points:[{ts,qps,tps,conns,threads_running,bps_in,bps_out,slow,selects,inserts,updates,deletes,hit_rate}]`,`latest{...}`,`sources{observer,server,uptime}`,`summary{qps_avg,qps_max,conns_max,slow_total}` |
| `monitor_diagnose` | `ver` | `score`,`checks:[{id,title,level,detail,fix}]` |
| `monitor_replication` | `ver` | `configured`,`replicas:[]`,`master{file,pos}` |
| `monitor_innodb` | `ver` | `sections{buffer_pool{},io{},locks{},rows{}}`,`raw_excerpt` |
| `monitor_slowlog` | `ver,lines` | `lines:[]`,`path` |

## 10. 日志

| 方法 | 参数 | data |
|---|---|---|
| `logs_files` | `ver` | `files:[{kind:'error'\|'slow'\|'general'\|'binlog',path,size,mtime,exists}]`,`dir` |
| `logs_tail` | `ver,kind,lines` | `path`,`lines:[]`,`truncated` |
| `logs_errors` | `ver` | `error_log:[]`,`slow_log:[]`,`count` |

## 11. 方法清单核对

后端公开方法 67 个（`ping` … `jobs_summary`），与本文表格一一对应；
可用 `python3 - <<'PY'` 形式的自检脚本比对（见 `docs/VERIFICATION.md` 第 6 节）。

## 12. 前端页签 → 首屏请求

| 页签 | 首屏并行请求 |
|---|---|
| 概览 | `get_overview` |
| 安装 | `versions`, `releases`, `install_methods`, `job_list` |
| 服务 | `service_status`, `processlist`, `logs_tail(kind=error)` |
| 数据库 | `db_list`, `db_charsets` |
| 用户 | `user_list`, `privileges_catalog` |
| 备份 | `backup_list`, `backup_policy` |
| 配置 | `cnf_get`, `cnf_kb`, `cnf_profiles`, `cnf_diagnose`, `cnf_snapshots` |
| 监控 | `monitor_snapshot`, `monitor_status`, `monitor_innodb` |
| 日志 | `logs_files`, `logs_tail` |

## 13. 前端约定

- 根节点 `#sm-root`（**不是** `#pm-root`），所有 CSS 以 `#sm-root` 作用域限定，避免污染面板页面。
- 插件页面被注入面板 `/software` 文档（非 iframe），脚本可能先于 DOM 挂载执行；不得在 `body` 另建根节点。
- CSRF：`window.vite_public_request_token` → `#request_token_head` → cookie `request_token` → `window.parent.vite_public_request_token`；存在时作为 `x-http-token` 头发送。
- `?mock=1` 必须可离线演示全部页签（无后端时用内置演示数据），供截图验收。
- 版本号同时写在 `index.html` 的 `<meta name="sm-version">` 与 `window.__SM_BUILD__`。