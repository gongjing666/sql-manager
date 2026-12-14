#!/bin/bash
# 打包正式版发布包（zip 顶层必须是 sql_manager/，可直接在宝塔「导入插件」使用）。
#
#   ./scripts/package-release.sh            # 用 info.json 当前版本打包并生成 sha256
#   ./scripts/package-release.sh --no-build # 跳过前端构建（已构建过）
#
# 产物：dist/sql_manager-<version>.zip + .zip.sha256
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/sql_manager"
BUILD=1
for arg in "$@"; do
  case "$arg" in
    --no-build) BUILD=0 ;;
    *) echo "未知参数: $arg" >&2; exit 2 ;;
  esac
done

[ -f "$SRC/info.json" ] || { echo "未找到 $SRC/info.json" >&2; exit 1; }
VERSION="$(python3 - "$SRC/info.json" <<'PY'
import json, sys
print(str(json.load(open(sys.argv[1], encoding='utf-8')).get('versions') or '').strip())
PY
)"
[ -n "$VERSION" ] || { echo "info.json 缺少 versions" >&2; exit 1; }

if [ "$BUILD" = "1" ]; then
  command -v node >/dev/null 2>&1 || { echo "需要 node 构建 index.html" >&2; exit 1; }
  node "$ROOT/scripts/build-frontend.mjs"
fi
[ -f "$SRC/index.html" ] || { echo "缺少 sql_manager/index.html（先构建）" >&2; exit 1; }

if ! git -C "$ROOT" diff --quiet 2>/dev/null || ! git -C "$ROOT" diff --cached --quiet 2>/dev/null; then
  echo "提示：工作区有未提交改动，发布包将基于当前文件；正式发布建议先提交。" >&2
fi

mkdir -p "$ROOT/dist"
ZIP="$ROOT/dist/sql_manager-$VERSION.zip"
rm -f "$ZIP" "$ZIP.sha256"
cd "$ROOT"
zip -qr "$ZIP" sql_manager \
  -x '*/__pycache__/*' '*.pyc' '*/node_modules/*' '*/.DS_Store' '*.log' '*/tmp/*'
python3 - "$ZIP" > "$ZIP.sha256" <<'PY'
import hashlib, os, sys
path = sys.argv[1]
h = hashlib.sha256()
with open(path, 'rb') as f:
    for chunk in iter(lambda: f.read(1024 * 1024), b''):
        h.update(chunk)
print('%s  %s' % (h.hexdigest(), os.path.basename(path)))
PY

# 校验包结构：顶层必须是 sql_manager/，且含 info.json / index.html / sql_manager_main.py
unzip -l "$ZIP" | grep -qE "sql_manager/(info\.json|index\.html|sql_manager_main\.py)" || {
  echo "包结构异常：缺少插件必需文件" >&2; exit 1; }
echo "==> 发布包：$ZIP"
echo "==> 大小：$(du -h "$ZIP" | cut -f1)"
echo "==> sha256：$(cut -d' ' -f1 "$ZIP.sha256")"
