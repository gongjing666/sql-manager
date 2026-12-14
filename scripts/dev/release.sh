#!/usr/bin/env bash
# 一键发版：构建前端 -> 打包 -> 校验包 -> 面板真实导入 -> 无头验收 -> 输出校验值
# 用法：./scripts/dev/release.sh [--skip-build] [--skip-e2e]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

SKIP_BUILD=0
SKIP_E2E=0
for arg in "$@"; do
  case "$arg" in
    --skip-build) SKIP_BUILD=1 ;;
    --skip-e2e) SKIP_E2E=1 ;;
  esac
done

# 冻结校验：前端源文件必须已稳定 FREEZE_MIN 秒以上，避免把「还在写」的中间态打进包
freeze_check() {
  local min="${FREEZE_MIN:-15}"
  local newest=0 f t now age
  for f in sql_manager/static/*.js sql_manager/static/*.css sql_manager/static/*.html; do
    [ -f "$f" ] || continue
    t=$(stat -c %Y "$f" 2>/dev/null || echo 0)
    [ "$t" -gt "$newest" ] && newest="$t"
  done
  now=$(date +%s)
  age=$((now - newest))
  if [ "$age" -lt "$min" ]; then
    echo "==> 冻结校验失败：前端源文件 ${age}s 前刚被修改（要求 ≥${min}s 稳定），可能仍在写入；稍后重试或设 FREEZE_MIN=0 强制打包" >&2
    exit 3
  fi
  echo "==> 冻结校验通过（前端源文件最近修改于 ${age}s 前）"
}

VERSION=$(python3 -c "import json;print(json.load(open('sql_manager/info.json'))['versions'])")
echo "==> 版本：$VERSION"

if [ "$SKIP_BUILD" -eq 0 ]; then
  echo "==> 1/5 构建前端"
  freeze_check
  node scripts/build-frontend.mjs
else
  echo "==> 1/5 跳过构建"
fi

echo "==> 2/5 打包"
./scripts/package-release.sh --no-build

echo "==> 3/5 校验包结构"
ZIP="dist/sql_manager-${VERSION}.zip"
unzip -l "$ZIP" | grep -q "sql_manager/info.json" || { echo "包内缺少 info.json"; exit 1; }
unzip -p "$ZIP" sql_manager/info.json | python3 -c "import json,sys;d=json.load(sys.stdin);assert d['versions']=='${VERSION}', d['versions'];print('   info.json 版本 OK:', d['versions'])"
(cd dist && sha256sum -c "sql_manager-${VERSION}.zip.sha256")

echo "==> 4/5 面板真实导入"
./scripts/dev/import-plugin.sh --zip "$ZIP" 2>&1 | tail -3

if [ "$SKIP_E2E" -eq 0 ]; then
  echo "==> 5/5 无头验收"
  NODE_PATH=/root/dsh-browser-tools/node_modules node scripts/dev/e2e-panel.mjs --tabs 2>&1 | tail -16
else
  echo "==> 5/5 跳过验收"
fi

echo
echo "==> 完成：$ZIP"
echo "    sha256: $(cut -d' ' -f1 "dist/sql_manager-${VERSION}.zip.sha256")"
echo "    上传：gh release upload v${VERSION} \"$ZIP\" \"$ZIP.sha256\" --clobber --repo gongjing666/sql-manager"