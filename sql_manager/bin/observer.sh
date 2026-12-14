#!/bin/bash
# 监控采集器的安装/启停（systemd 优先，nohup 兜底）。
set -u
PLUGIN="$(cd "$(dirname "$0")/.." && pwd)"
PY="/www/server/panel/pyenv/bin/python3"
[ -x "$PY" ] || PY="$(command -v python3)"
UNIT="/etc/systemd/system/sql-manager-observer.service"
WRAPPER="/usr/local/bin/sm-observer"
PIDFILE="/www/server/sql_manager/db/observer.pid"
LOGFILE="/www/server/sql_manager/logs/observer.log"

have_systemd() { [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; }

write_wrapper() {
  # 插件路径可能含空格（本地开发目录），systemd ExecStart 难以稳妥处理，
  # 因此生成一个不含空格的包装脚本，单元只引用它。
  cat > "$WRAPPER" <<EOF
#!/bin/bash
exec "$PY" "$PLUGIN/bin/sm_observer.py" "\$@"
EOF
  chmod 755 "$WRAPPER"
}

write_unit() {
  write_wrapper
  mkdir -p /etc/systemd/system
  cat > "$UNIT" <<EOF
[Unit]
Description=SQL Manager MySQL metrics observer
After=network.target

[Service]
Type=simple
ExecStart=$WRAPPER
Restart=always
RestartSec=10
StandardOutput=append:$LOGFILE
StandardError=append:$LOGFILE

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
}

case "${1:-status}" in
  install|start)
    mkdir -p "$(dirname "$PIDFILE")" "$(dirname "$LOGFILE")"
    if have_systemd; then
      write_unit
      systemctl enable sql-manager-observer.service >/dev/null 2>&1
      systemctl restart sql-manager-observer.service
      echo "采集器已启动（systemd）：$(systemctl is-active sql-manager-observer.service)"
    else
      if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
        echo "采集器已在运行（nohup）：pid=$(cat "$PIDFILE")"
      else
        nohup "$PY" "$PLUGIN/bin/sm_observer.py" >> "$LOGFILE" 2>&1 &
        echo "采集器已启动（nohup）：pid=$!"
      fi
    fi
    ;;
  stop)
    if have_systemd && [ -f "$UNIT" ]; then
      systemctl stop sql-manager-observer.service >/dev/null 2>&1
    fi
    if [ -f "$PIDFILE" ]; then
      pid="$(cat "$PIDFILE")"
      kill "$pid" 2>/dev/null
      sleep 1
      kill -9 "$pid" 2>/dev/null
      rm -f "$PIDFILE"
    fi
    echo "采集器已停止"
    ;;
  restart)
    "$0" stop; "$0" install
    ;;
  uninstall)
    "$0" stop
    if have_systemd; then
      systemctl disable sql-manager-observer.service >/dev/null 2>&1
      rm -f "$UNIT"; systemctl daemon-reload
    fi
    echo "采集器已卸载"
    ;;
  status)
    if have_systemd; then
      echo "systemd: $(systemctl is-active sql-manager-observer.service 2>/dev/null)"
    fi
    if [ -f "$PIDFILE" ]; then
      pid="$(cat "$PIDFILE")"
      if kill -0 "$pid" 2>/dev/null; then echo "pid=$pid 运行中"; else echo "pid 文件存在但进程已退出"; fi
    else
      echo "没有 pid 文件"
    fi
    tail -5 "$LOGFILE" 2>/dev/null || true
    ;;
  *)
    echo "用法：observer.sh install|start|stop|restart|uninstall|status"
    exit 2
    ;;
esac