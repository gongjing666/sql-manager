# 发布流程（RELEASE）

## 1. 发布前检查

- [ ] `sql_manager/info.json` 的 `versions` 与本次发布一致（正式版不带 `-beta`）。
- [ ] `CHANGELOG.md` 已写本次变更。
- [ ] `node scripts/build-frontend.mjs` 已重新生成 `sql_manager/index.html`（版本号注入正确）。
- [ ] `./scripts/sync-plugin.sh --install` 后在真实面板上跑通：
  - [ ] `scripts/dev/api-check.mjs` 全方法通过（含 `ping`、`get_overview`、`db_list`、`monitor_snapshot`）
  - [ ] `scripts/dev/e2e-panel.mjs --tabs` 9 页签断言通过、无 pageerror
- [ ] 真实安装一个版本（建议最新 LTS）并完成建库/用户/备份/恢复冒烟。
- [ ] `git status` 干净（发布包基于提交内容）。

## 2. 打发布包

```bash
./scripts/package-release.sh          # 构建 index.html 并打包
# 产物：
#   dist/sql_manager-<version>.zip         (zip 顶层为 sql_manager/)
#   dist/sql_manager-<version>.zip.sha256
```

脚本会自检：`info.json` 有版本、`index.html` 存在、zip 内包含 `sql_manager/info.json`、
`sql_manager/index.html`、`sql_manager/sql_manager_main.py`。

## 3. 提交与推送

```bash
git add -A
git commit -m "release: sql_manager <version>"
git tag -a v<version> -m "sql_manager <version>"
git push origin main --tags
# 推送到 gongjing666/sql-manager（首次需先 gh repo create 或 git remote add）
```

## 4. GitHub Release

```bash
gh release create v<version> \
  dist/sql_manager-<version>.zip \
  dist/sql_manager-<version>.zip.sha256 \
  --repo gongjing666/sql-manager \
  --title "sql_manager <version>" \
  --notes-file docs/RELEASE-NOTES-<version>.md
```

Release 说明至少包含：支持的 MySQL 版本线、主要变更、升级注意事项、验证方式。

## 5. 安装包结构（必须满足）

```text
sql_manager/
├── info.json                # 面板读取元信息，name 必须等于目录名
├── install.sh               # 面板安装时执行（Bash）
├── uninstall.sh             # 面板卸载时执行
├── index.html               # 插件页（面板注入 /software）
├── sql_manager_main.py      # 主类文件，checks 指向它
├── sm_*.py                  # 兄弟模块（随包分发）
├── bin/                     # 独立进程与 CLI（保留可执行位）
├── data/                    # 知识库 JSON（只读）
├── static/                  # 前端源码（可选，用于二次构建）
└── icon.png / icon.svg      # 插件图标
```

`package-release.sh` 会排除 `__pycache__`、`*.pyc`、`node_modules`、`*.log`、`tmp/`。

## 6. 回滚

- 面板侧：重新导入上一版 zip 即可；插件运行数据在 `/www/server/sql_manager`，
  1.1.0 起实例在面板标准路径 `/www/server/mysql` 与 `/www/server/data`，升级/回滚插件本身不会动它们。
- 已安装的 MySQL 实例与备份不受插件版本影响。