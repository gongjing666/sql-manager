#!/bin/bash
# 一键验收：构建前端 -> 打包 -> 面板真实导入安装 -> 面板 API 全检 -> 无头浏览器 7 页签。
#
#   ./scripts/dev/verify-all.sh            # 全流程
#   ./scripts/dev/verify-all.sh --no-import # 跳过面板导入（插件已装好时）
#   ./scripts/dev/verify-all.sh --mock      # 只跑 mock 前端（不需要面板）
#
# 证据：docs/assets/api-check.json、docs/assets/panel-*.png、/tmp/verify-all.log
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
LOG=/tmp/verify-all.log
NODE_MODULES=/root/dsh-browser-tools/node_modules
IMPORT=1
MODE=panel
for arg in "$@"; do
  case "$arg" in
    --no-import) IMPORT=0 ;;
    --mock) MODE=mock ;;
    *) echo "未知参数: $arg" >&2; exit 2 ;;
  esac
done
mkdir -p "$ROOT/docs/assets"
exec > >(tee "$LOG") 2>&1
fail=0
step() { printf '\n===== %s =====\n' "$*"; }

step "1/5 构建前端 index.html"
node "$ROOT/scripts/build-frontend.mjs" || { echo "[FAIL] 前端构建"; exit 1; }
ls -la "$ROOT/sql_manager/index.html"

step "2/5 打包发布包"
"$ROOT/scripts/package-release.sh" --no-build || { echo "[FAIL] 打包"; exit 1; }

if [ "$MODE" = "panel" ]; then
  step "3/5 面板会话 + 真实导入安装"
  /www/server/panel/pyenv/bin/python3 "$ROOT/scripts/dev/panel-session.py" --check || { echo "[FAIL] 面板会话"; exit 1; }
  if [ "$IMPORT" = "1" ]; then
    "$ROOT/scripts/dev/import-plugin.sh" --no-build || { echo "[FAIL] 面板导入"; fail=1; }
  fi

  step "4/5 面板 API 全检（32 方法）"
  NODE_PATH=$NODE_MODULES node "$ROOT/scripts/dev/api-check.mjs" --plugin sql_manager \
    --methods ping,get_env,get_overview,versions,version_detail,releases,install_methods,deps_probe,job_list,jobs_summary,service_status,processlist,cnf_get,cnf_kb,cnf_profiles,cnf_diagnose,cnf_snapshots,runtime_vars,db_list,db_charsets,user_list,privileges_catalog,backup_list,backup_policy,monitor_status,monitor_snapshot,monitor_diagnose,monitor_innodb,monitor_replication,logs_files,logs_tail,uninstall_check \
    --param ver="${SM_VER:-8.4.13}" --json "$ROOT/docs/assets/api-check.json" || fail=1

  step "5/5 无头浏览器 7 页签"
  NODE_PATH=$NODE_MODULES node "$ROOT/scripts/dev/e2e-panel.mjs" --tabs || fail=1
else
  step "3/5 (mock) 无头浏览器 7 页签"
  NODE_PATH=$NODE_MODULES node "$ROOT/scripts/dev/e2e-panel.mjs" --mock --tabs || fail=1
fi

printf '\n===== 汇总 =====\n'
if [ "$fail" = "0" ]; then echo "全部通过"; else echo "存在失败项，见上方输出"; fi
echo "日志：$LOG"
echo "截图：$ROOT/docs/assets/"
exit "$fail"
