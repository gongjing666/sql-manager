#!/bin/bash
# 通过面板 API 导入并安装插件（等价于「软件商店 → 第三方插件 → 导入插件」）。
#
# 面板的真实流程是两步：
#   1) POST /plugin?action=update_zip  上传 zip，面板解压到 temp/ 并返回 tmp_path
#   2) POST /plugin?action=input_zip   复制到 plugin/<name>，执行 install.sh，复制图标
# 本脚本按这两步真实调用，可用于发布前的端到端安装验证。
#
#   ./scripts/dev/import-plugin.sh              # 打包后导入并安装
#   ./scripts/dev/import-plugin.sh --no-build    # 直接用已有 dist zip
#   ./scripts/dev/import-plugin.sh --zip <file>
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
  [ "$BUILD" = "1" ] && "$ROOT/scripts/package-release.sh" >/dev/null
  ZIP="$(ls -t "$ROOT"/dist/sql_manager-*.zip 2>/dev/null | head -1)"
fi
[ -n "$ZIP" ] && [ -f "$ZIP" ] || { echo "找不到插件包，先运行 ./scripts/package-release.sh" >&2; exit 2; }

COOKIE_FILE=/tmp/bt-panel-cookie.json
[ -f "$COOKIE_FILE" ] || { echo "缺少面板会话，先运行 scripts/dev/panel-session.py" >&2; exit 2; }
BASE="$(python3 -c "import json;print(json.load(open('$COOKIE_FILE')).get('base') or 'http://127.0.0.1:2233')")"
COOKIE="$(python3 -c "import json;d=json.load(open('$COOKIE_FILE'));print(d['name']+'='+d['value'])")"

echo "==> 1/2 上传 $(basename "$ZIP")"
RESP="$(curl -sS -m 300 -b "$COOKIE" -F "plugin_zip=@$ZIP" "$BASE/plugin?action=update_zip")"
echo "$RESP" | head -c 300; echo
TMP_PATH="$(echo "$RESP" | python3 -c "import json,sys; print(json.load(sys.stdin).get('tmp_path') or '')" 2>/dev/null || true)"
PLUGIN_NAME="$(echo "$RESP" | python3 -c "import json,sys; print(json.load(sys.stdin).get('name') or '')" 2>/dev/null || true)"
[ -n "$TMP_PATH" ] || { echo "上传失败：响应里没有 tmp_path" >&2; exit 1; }
[ -n "$PLUGIN_NAME" ] || { echo "上传失败：响应里没有 name" >&2; exit 1; }
echo "    tmp_path=$TMP_PATH name=$PLUGIN_NAME"

echo "==> 2/2 安装（复制到 plugin/ 并执行 install.sh）"
RESP2="$(curl -sS -m 300 -b "$COOKIE" --data-urlencode "tmp_path=$TMP_PATH" \
  --data-urlencode "plugin_name=$PLUGIN_NAME" "$BASE/plugin?action=input_zip")"
echo "$RESP2" | head -c 300; echo
echo "$RESP2" | grep -q '"status": *true' || { echo "安装失败" >&2; exit 1; }

echo "==> 安装脚本输出（/tmp/panelShell.pl 末尾）"
tail -8 /tmp/panelShell.pl 2>/dev/null || true
echo "==> 插件目录 /www/server/panel/plugin/$PLUGIN_NAME"
ls /www/server/panel/plugin/$PLUGIN_NAME | head -10
echo "==> 图标"
ls -la /www/server/panel/BTPanel/static/img/soft_ico/ico-$PLUGIN_NAME.* 2>/dev/null || echo "（无图标）"
