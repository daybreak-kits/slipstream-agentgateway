
## 待裁定（2026-12-15）

本票未勾的「英文标识符不拆行」按维护者要求先看部署效果再定：`w16/integration` 的 tip（`9ca9d91`，含本票 `e22ce45` 的 `break-all`）已部署到 ubuntu-pre 的 3700（`http://localhost:3700`，健康检查 200）。日志页 2560 截图 `.scratch/shots/w16/deploy/deploy-logs-2560.png`。看完再定是否改成整词不折（`break-words` / `overflow-wrap: anywhere` 之外的做法要连带处理长 ID 撑破表格）。

**裁定（2026-12-15 维护者）**：维持 `break-all`，不改代码。实测 32 位无分隔符 ID 下 `break-all` 与整词不折的视觉完全相同；改成整词不折会把该列 min-content 抬到约 211px，顶掉既有下限。对应验收项已在 `161-long-identifier-column-width.md` 勾上并写清依据（规范 3.4）。
