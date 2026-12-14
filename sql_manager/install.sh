#!/bin/bash
# 面板安装钩子：只准备运行目录、权限、图标、CLI 与采集服务，不在这里安装 MySQL。
set -u

ROOT="/www/server/sql_manager"
PLUGIN="/www/server/panel/plugin/sql_manager"

echo "== 初始化 sql_manager =="
mkdir -p "$ROOT"/{jobs,snapshots,builds,cache/downloads,logs,backups,db,run,tmp}
chmod 700 "$ROOT" "$ROOT/jobs" "$ROOT/snapshots" "$ROOT/backups" "$ROOT/db" 2>/dev/null || true

chmod +x "$PLUGIN"/bin/* 2>/dev/null || true

# 图标：面板安装插件时只复制到 static/img/soft_ico；新版 Vue 前端读 static/images/soft_ico，
# 这里两处都同步，面板升级后重装也能自动恢复。旧文件先备份，重复执行结果一致。
sync_sql_manager_icon() {
  local dir ext src dst
  local name="sql_manager"
  for dir in "/www/server/panel/BTPanel/static/img/soft_ico"              "/www/server/panel/BTPanel/static/images/soft_ico"; do
    [ -d "$dir" ] || continue
    for ext in png svg; do
      src="$PLUGIN/icon.$ext"
      [ -f "$src" ] || continue
      dst="$dir/ico-$name.$ext"
      if [ -f "$dst" ] && ! cmp -s "$src" "$dst"; then
        cp -f "$dst" "$dst.bak"
      fi
      cp -f "$src" "$dst" && chmod 644 "$dst"
    done
  done
  echo "图标已同步：ico-$name.png / ico-$name.svg（两处静态目录）"
}
sync_sql_manager_icon

if [ ! -e /usr/local/bin/btsm ]; then
  ln -sf "$PLUGIN/bin/btsm" /usr/local/bin/btsm
  echo "已创建 /usr/local/bin/btsm"
fi

if [ -f "$ROOT/db/registry.json" ]; then
  echo "已存在 registry.json，保留现有登记"
else
  echo '{"schema": 1, "versions": {}, "ports": {}, "default": ""}' > "$ROOT/db/registry.json"
  chmod 600 "$ROOT/db/registry.json"
fi

# 采集器：监控页依赖它持续采样（systemd 优先，其次 nohup 守护）
if command -v systemctl >/dev/null 2>&1; then
  bash "$PLUGIN/bin/observer.sh" install >/dev/null 2>&1 || echo "采集器安装失败，稍后可手动执行 bin/observer.sh install"
fi

echo "== 完成：打开 软件商店 -> 数据库管理器 =="
exit 0
