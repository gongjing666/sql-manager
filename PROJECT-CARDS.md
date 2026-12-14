<!-- deep-ptc:project-cards v1 next=R1,F1,Q1,T9 -->
# Project cards

> Maintained by Deep PTC in DeepSeek Harness: edit in a Deep PTC conversation, view 特点卡片 / Project cards.
> User-approved settings guide this project. Features and requirements are records that can be checked and corrected.

## Completed tasks / 已完成任务
<!-- card id=tasks kind=tasks rev=8 updated=2026-12-14T09:46:10.938Z -->

- **T1** [done] 在 /root/DSH/BT/SQL Manager 建立完整项目：插件目录 sql_manager（插件名=目录名）， — SQL Manager（数据库管理器）1.0.0 完成：插件 9 类管理能力、真实两版本 MySQL 运行、面板 API 32/32、真实面板无头 9/9、GitHub 仓库与 Release 均已发布。 (12/14)
- **T2** [done] 修复前端在真实面板上的 4 处请求参数/数值缺陷：uninstall_version 与 backup_delete 的 — SQL Manager 1.1.0 完成：单实例接管 /www/server/mysql，面板原生「数据库」页可直接列出/新建/删除该实例的库；UI 重构为自绘控件 + 圆角 + 面板视觉；9/9 无头验收通过；v1.1.0 已发布。 (12/14)
- **T3** [done] 修复插件窗口尺寸不对、整体偏下且底部被截断的问题 — 弹层尺寸与定位已修复：面板内垂直居中、四边完整可见、内容区内部滚动；1.1.1 已发布，四视口几何与 9 页签无头全部通过。 (12/14)
- **T4** [done] 把插件弹层宽度从面板默认的 700px 改为 1000px，显示更多内容、减少上下滚动幅度 — 弹层宽度改为 1000px（窄视口自动收敛并居中），宽档两列布局使纵向滚动下降 65%~82%；五视口几何全通过、无头 9/9，1.1.2 已发布。 (12/14)
- **T5** [done] 移除插件里的「备份」页与「数据库」页，这两块交回宝塔面板原生功能管理 — 页签收敛为 7 个（数据库/备份交回面板），体检建议「填入」改为修改已有设置项，监控网络流量卡铺满；1.1.3 已发布并全链验证。 (12/14)
- **T6** [done] 配置页把「配置快照」与「运行时变量」合并成一张双页签卡片，两个列表都限高并在卡片内部滚动，不再强行撑高整页 — 配置页快照/运行时合并为限高双页签卡、其余卡同步收高，整页内容高降 41%、滚动降 54%；弹层宽度加宽到 1200；1.1.4 已发布并验证。 (12/14)
- **T7** [done] 用当前磁盘上的最终前端（含右列 sticky 与内部滚动）重新构建、打包并发布，使仓库、发布包、面板三者一致 — 1.1.5 已发布：仓库/发布包/面板三处 build hash 一致（f622c193936d），右列 sticky 实测生效，五视口几何与 7 页签验收全通过。 (12/14)
- **T8** [done] 修复「配置体检」卡片评分块的错位与文字重叠：分数只在环内出现一次，右侧改为说明与等级，不再重复分数 — 配置体检评分块已重排：96px 环只显示分数、右侧标题+等级徽章+说明且垂直居中，分数不再重复；1024 窄档环 80px、内容高 1616；1.1.6 已发布并三处一致。 (12/14)
