#!/bin/bash
# 通过面板 API 导入插件包（真实安装路径，等价于「软件商店 → 导入插件」）。
#
#   ./scripts/dev/import-plugin.sh                 # 打包 dist 并导入
#   ./scripts/dev/import-plugin.sh --zip <file>    # 导入指定 zip
#   ./scripts/dev/import-plugin.sh --no-build      # 直接导入最新 dist zip
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ZIP=""
BUILD=1
while [ $# -gt 0 ]; do
  case "$1" in
    --zip) ZIP="$2"; shift 2 ;;
    --no-build) BUILD=0; shift ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done
if [ -z "$ZIP" ]; then
  if [ "$BUILD" = "1" ]; then
    "$ROOT/scripts/package-release.sh" >/dev/null
  fi
  ZIP="$(ls -t "$ROOT"/dist/sql_manager-*.zip 2>/dev/null | head -1)"
fi
[ -n "$ZIP" ] && [ -f "$ZIP" ] || { echo "找不到插件包，先运行 ./scripts/package-release.sh" >&2; exit 2; }

COOKIE_FILE=/tmp/bt-panel-cookie.json
[ -f "$COOKIE_FILE" ] || { echo "缺少面板会话，先运行 scripts/dev/panel-session.py" >&2; exit 2; }
BASE="$(python3 -c "import json;print(json.load(open('$COOKIE_FILE')).get('base') or 'http://127.0.0.1:2233')")"
COOKIE="$(python3 -c "import json;d=json.load(open('$COOKIE_FILE'));print(d['name']+'='+d['value'])")"

echo "==> 导入 $ZIP 到 $BASE"
RESP="$(curl -sS -m 300 -b "$COOKIE" -F "plugin_zip=@$ZIP" "$BASE/plugin?action=update_zip")"
echo "$RESP" | head -c 800; echo
echo "$RESP" | grep -q '"status": *true' || { echo "导入失败（面板返回非 status=true）" >&2; exit 1; }

# 面板 update_zip 之后需要触发 input_zip 执行安装脚本（部分版本会自动调用）
echo "==> 已导入；插件目录：/www/server/panel/plugin/sql_manager"
ls /www/server/panel/plugin/sql_manager | head -8
