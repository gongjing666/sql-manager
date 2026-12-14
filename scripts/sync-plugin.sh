#!/bin/bash
# 把插件同步到面板目录（开发用）。默认只复制，不执行 install.sh。
#
#   ./scripts/sync-plugin.sh         # 同步并检查语法
#   ./scripts/sync-plugin.sh -n      # 只看差异
#   ./scripts/sync-plugin.sh --install  # 同步后执行 install.sh（建目录/图标/采集器）
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/sql_manager"
DST="/www/server/panel/plugin/sql_manager"
DRY=0
DO_INSTALL=0
for arg in "$@"; do
  case "$arg" in
    -n|--dry-run) DRY=1 ;;
    --install) DO_INSTALL=1 ;;
    *) echo "未知参数: $arg" >&2; exit 2 ;;
  esac
done
mkdir -p "$DST"
if [ "$DRY" = "1" ]; then
  rsync -an --delete --itemize-changes --exclude '__pycache__' --exclude '*.pyc' "$SRC/" "$DST/"
  exit 0
fi
rsync -a --delete --exclude '__pycache__' --exclude '*.pyc' "$SRC/" "$DST/"
chmod 644 "$DST/info.json" 2>/dev/null || true
find "$DST" -name '__pycache__' -type d -exec rm -rf {} + 2>/dev/null || true
PY=/www/server/panel/pyenv/bin/python3
[ -x "$PY" ] || PY=python3
"$PY" -m py_compile "$DST"/sql_manager_main.py "$DST"/sm_*.py "$DST"/bin/*.py && echo "语法检查通过"
rm -rf "$DST/__pycache__" "$DST/bin/__pycache__" 2>/dev/null || true
if [ "$DO_INSTALL" = "1" ]; then
  bash "$DST/install.sh"
fi
echo "已同步到 $DST"
