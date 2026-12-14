#!/bin/bash
# 面板卸载钩子：停掉采集器，其余数据保留（MySQL 实例与备份不随插件卸载删除）。
set -u
PLUGIN="/www/server/panel/plugin/sql_manager"
bash "$PLUGIN/bin/observer.sh" uninstall >/dev/null 2>&1 || true
# 清理本插件的 systemd 单元模板（已安装的 MySQL 实例单元不动，交用户在插件内卸载）
rm -f /etc/systemd/system/sql-manager-observer.service 2>/dev/null || true
systemctl daemon-reload >/dev/null 2>&1 || true
echo "sql_manager 已卸载：/www/server/sql_manager 下的备份、快照与日志保留；已安装的 MySQL 实例未删除。"
exit 0
