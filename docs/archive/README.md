# 归档文档索引

本目录存放已归档的历史文档（2026-11-27，票 76）。内容冻结，不再维护；现行文档见仓库根 README 的「文档」表与 `CONTRIBUTING.md`。路径列箭头左侧是归档前的位置，右侧是本目录中的文件。

| 路径（归档后） | 是什么 | 为什么归档 | 被谁取代 / 现行依据 |
|---|---|---|---|
| `docs/plans/architecture-deepening.md` → `docs/archive/architecture-deepening.md` | 五条架构深化工作流（日志查询 module、尝试链归一、报表 payload 定型、Web typed operations、Playground chat）的实施计划，303 行，20 项已勾 | 五条均已在后续波次落地（`api/src/l05_service/log_query.py`、`/api/v1/logs/query-syntax`、报表 `response_model` 均已在），文首却仍写「已确认，待实施」，状态过期；只剩实施记录价值 | 现行代码 + `docs/api-contract.md`（`/logs/query-syntax` 等）、`docs/archive/DESIGN-AUDIT.md`、`docs/GLOSSARY.md`；无单一替代文档 |
| `docs/plans/m5-a-trace-backend.md` → `docs/archive/m5-a-trace-backend.md` | M5 路由链后端设计：OTLP 接收器、`trace_spans` 存储、查询端点、tracing 渲染，50 行 | 文首自述「已被 ADR-028 取代（2026-11-20）」；系统不再有 OTLP 接收器、`trace_spans` 表、`/admin/traces/{trace_id}` 与系统级 tracing 配置，本票只保留为历史设计记录 | `docs/DECISIONS.md` ADR-028、`docs/contracts/adapter-spi.md` §2.2、`docs/api-contract.md` `/admin/logs/{event_id}/attempts` |
| `docs/plans/m5-b-trace-frontend.md` → `docs/archive/m5-b-trace-frontend.md` | M5 路由链前端：策略页链路追踪卡、日志详情路由链展示，30 行 | 同上，文首自述被 ADR-028 取代；策略页「链路追踪」卡已删除，日志详情改读适配器归一的 attempts，不再读 span 树 | 同上（ADR-028、adapter-spi §2.2、api-contract attempts）；前端落点见 `docs/archive/DESIGN-AUDIT.md` §21 |
| `docs/plans/w4-a1-table-shell.md` → `docs/archive/w4-a1-table-shell.md` | 四期表格基建壳层：分页 sr-only、DataTable 内部滚动、表头对齐、列设置 | 四期已完成；规范已并入现行设计规范，原票是实施交底 | `docs/UI-DESIGN-SPEC.md` 6.2、6.4、7.7、15.4 与 `DESIGN.md` 第 10 节、`web/src/components/ui/table.tsx` 等现行代码；`docs/DELIVERY.md` 四期注记 |
| `docs/plans/w4-a2-icons-sweep.md` → `docs/archive/w4-a2-icons-sweep.md` | 四期图标/语义色/对齐扫尾 | 四期已完成；映射与语义色规范已并入现行设计规范 | `DESIGN.md` 第 4 节、`docs/UI-DESIGN-SPEC.md` 7.11、`web/src/lib/icons.ts`、`web/src/lib/semantic-tone.ts` |
| `docs/plans/w4-b-dashboard-charts.md` → `docs/archive/w4-b-dashboard-charts.md` | 四期看板 8 卡与图表三修（含后端分钟峰值） | 四期已完成；其中 flow 前端 splice 已被 W5 票 01 的后端 `collapse` 取代（文内 :18 自注） | `docs/DELIVERY.md` 四期注记、§7；`docs/api-contract.md` `/reports/flow` `collapse`；`DESIGN.md` 第 11 节 |
| `docs/plans/w4-c-models-domain.md` → `docs/archive/w4-c-models-domain.md` | 四期模型域重构（ADR-025/026 的 UI 落地：冷却双模式、公开模型编辑） | 四期已完成；文首 :5 自注五期已把双 Tab 双栏收敛为单页三段 + 成员 chip | ADR-025/026（`docs/DECISIONS.md`）、`docs/archive/DESIGN-AUDIT.md` §18、`docs/api-contract.md` 公开模型端点 |
| `docs/plans/w4-d-multikey-upstream.md` → `docs/archive/w4-d-multikey-upstream.md` | 四期多密钥平权落地 + 编辑器修正（E18 形态） | 四期已完成；多密钥 v2 语义（`{model}#k{seq}`、空上游非法、conditional 不生效）已固化进现行交付与契约 | `docs/DELIVERY.md` 四期注记、§7；`docs/api-contract.md` 上游/密钥端点；`docs/archive/DESIGN-AUDIT.md` §18 |
| `docs/plans/w4-e-users-roles-topbar.md` → `docs/archive/w4-e-users-roles-topbar.md` | 四期用户管理合并、角色门禁、顶栏用户菜单 | 四期已完成；现行用户/角色两 Tab 与顶栏菜单已落地 | `docs/UI-DESIGN-SPEC.md` 7.10 与 `DESIGN.md` 第 15 节、`docs/api-contract.md` `/users`、`/roles` |
| `docs/plans/w4-e18-multikey-probe.md` → `docs/archive/w4-e18-multikey-probe.md` | E18 探针实验：同名模型跨多 provider 的分流与请求内切换（ADR-026 前置） | 实验票已完成，结论已固化，脚本保留在 `ops/experiments/ag-lab/` | `docs/experiments/P0-RESULTS.md` §E18、`docs/DECISIONS.md` ADR-026 |
| `docs/plans/w4-e19-telemetry-probe.md` → `docs/archive/w4-e19-telemetry-probe.md` | E19 探针实验：AG 1.7 遥测能力盘点（路由链数据最后裁决） | 实验票已完成，结论已固化 | `docs/experiments/P0-RESULTS.md` §E19、`docs/DECISIONS.md` ADR-028 |
| `docs/plans/w4-f-logs-latency.md` → `docs/archive/w4-f-logs-latency.md` | 四期日志页分位语义色耗时列 | 四期已完成；日志列规范已并入现行设计规范 | `DESIGN.md` 第 13 节、`docs/GLOSSARY.md`（P50/P95/P99 口径） |
| `docs/plans/w4-g-transforms-guards.md` → `docs/archive/w4-g-transforms-guards.md` | 四期改写编辑器主从重构、未保存守卫全站铺开、确认弹窗校准 | 四期已完成；改写契约已独立成现行契约 | `docs/contracts/transforms-compiler.md`、`docs/UI-DESIGN-SPEC.md` 10.3 与 `DESIGN.md` 第 8 节 |
| `docs/plans/w4-h-modelsdev.md` → `docs/archive/w4-h-modelsdev.md` | 四期 models.dev 拉取与模型参数暴露 | 四期已完成；接口已进现行契约，调研来源（旧仓盘点）随之归档 | `docs/api-contract.md` `/upstream-models/*modelsdev*`、`docs/DELIVERY.md` |
| `docs/plans/w4-i-deadcode.md` → `docs/archive/w4-i-deadcode.md` | 四期死代码清理与收口（最后实施波） | 四期已完成；一次性收口票，无持续规范 | 无单一替代（代码即结果） |
| `docs/plans/w5-correctness-rework.md` → `docs/archive/w5-correctness-rework.md` | 五期规划：界面纠偏、数据正确性与多密钥收尾 | 五期已完成；文内 :3 自述「本文件保留为实现记录」 | `docs/DELIVERY.md` §7、`docs/ACCEPTANCE.md` §0.1、`docs/archive/DESIGN-AUDIT.md` §18、ADR-025 至 030 |
| `docs/plans/w7-ui-refinement.md` → `docs/archive/w7-ui-refinement.md` | 七期 UI 与领域收口方案（14 票） | 七期 14 票已合入；标题仍写「待确认，未实施」、状态行「等待实施启动」，是开工前快照 | `docs/DELIVERY.md` §9、`docs/ACCEPTANCE.md` §0.2、`docs/archive/DESIGN-AUDIT.md` §21 |
| `docs/plans/w8-ui-semantics.md` → `docs/archive/w8-ui-semantics.md` | 八期 UI 语义与交互修复计划（7 票） | 八期 7 票已合入，交付文档明示与 W9 一起构成当前基线；文内「已确认，待排期」是开工前状态 | `docs/DELIVERY.md` §10（:329）、`docs/UI-DESIGN-SPEC.md` 2.3、10.4 与 `DESIGN.md` 第 13 节 |
| `docs/AUDIT-WEB.md` → `docs/archive/AUDIT-WEB.md` | t8 前端质量闸门审计（2026-11-17），正文口径是 24 条路由 | R09-022 点名归档：路由数已过时（现行 27 条 = 17 功能页 + 登录 + 404 + 8 重定向，19 个页面模块，15 个导航项），且无历史横幅 | README 文档表、`DESIGN.md` 第 1 节、`ops/checks/route-audit.mjs` 的现行口径 |
| `docs/FEATURE-PARITY.md` → `docs/archive/FEATURE-PARITY.md` | 旧前端 → 新管理台功能对齐清单（二期/三期盘点） | 文内 :3 自述历史对照、不再逐行维护；对齐结论已进现行 README 与接口契约 | `README.md`、`docs/DELIVERY.md` §1、`docs/api-contract.md` |
| `docs/FRONTEND-PLAN.md` → `docs/archive/FRONTEND-PLAN.md` | 三期重构计划（2026-11-19）：病根修复 + 全站页面重构 + 清理验收 | 文内 :5 自述已不再维护，三期已交付 | `docs/DELIVERY.md` §6（三期交付段） |
| `docs/PLAN.md` → `docs/archive/PLAN.md` | 二期方案同步稿（架构、术语、接口、验收口径） | 二期早已交付；文内自述数字过时，默认值清单已被 `settings.py` 与 README 取代 | `docs/DELIVERY.md` §3（二期验收证据）、`docs/GLOSSARY.md`、`docs/api-contract.md` |
| `docs/CHANGELOG-phase2.md` → `docs/archive/CHANGELOG-phase2.md` | 二期 01 至 22 逐票变更记录，272 行 | 历史变更日志；概览已进交付说明，无逐票替代文档，保留在归档即历史索引 | `docs/DELIVERY.md` §3/§6、`docs/DECISIONS.md`（按需查 ADR） |
| `docs/CHANGELOG-phase4.md` → `docs/archive/CHANGELOG-phase4.md` | 四期变更记录 + 五期（W5）变更记录，90 行 | 历史变更日志；四期注记与五期段已进交付说明 | `docs/DELIVERY.md` 四期交付注记、§7；`docs/DECISIONS.md` ADR-024 至 030 |
| `docs/DESIGN-AUDIT.md` → `docs/archive/DESIGN-AUDIT.md` | 设计巡检与按波次追加的界面规范记录，2026-11-18 至 2026-12-05 | W12 起规范在 `docs/UI-DESIGN-SPEC.md` 与根目录 `DESIGN.md`（ADR-052），本文件停止追加 | `docs/UI-DESIGN-SPEC.md`、根目录 `DESIGN.md` |
| `docs/research/phase2/OLD-CHANNEL-MODEL.md` → `docs/archive/OLD-CHANNEL-MODEL.md` | 旧仓 llmapi 渠道 / 模型 / 价目管理盘点，533 行（2026-11-17） | 旧系统已退役，只读调研快照；结论已用于 W4-H 与现行契约 | `docs/api-contract.md`（models.dev 端点）、`docs/archive/DESIGN-AUDIT.md` |
| `docs/research/phase2/OLD-DASHBOARD-SETTINGS.md` → `docs/archive/OLD-DASHBOARD-SETTINGS.md` | 旧仓看板 / 日志 / 设置 / 角色 / 用户层级现状调研，338 行 | 旧系统已退役，只读调研快照 | 现行页面与 `docs/UI-DESIGN-SPEC.md`、`docs/GLOSSARY.md` |
| `docs/research/phase2/OLD-PLAYGROUND.md` → `docs/archive/OLD-PLAYGROUND.md` | 旧仓「模型试验」游乐场调研，302 行 | 旧系统已退役，只读调研快照 | 现行模型试验实现、`docs/UI-DESIGN-SPEC.md`、`docs/ACCEPTANCE.md` §5.6 |
| `docs/research/phase2/OLD-UI-SPEC.md` → `docs/archive/OLD-UI-SPEC.md` | 旧系统 UI 规范与品牌勘察（v1 终态快照），938 行 | 旧系统已退役；现行视觉规范已是 `docs/UI-DESIGN-SPEC.md`（通用）与根目录 `DESIGN.md`（项目登记）。仅 `docs/ACCEPTANCE.md` 的手测卡还把它当历史对照，归档后改路径即可 | `docs/UI-DESIGN-SPEC.md` 与 `DESIGN.md`（现行视觉规范）；`docs/ACCEPTANCE.md` 手测卡保留历史对照 |
| `docs/experiments/AG-VS-SSPY-TRAFFIC.md` → `docs/archive/AG-VS-SSPY-TRAFFIC.md` | ssag（agentgateway）vs sspy（旧 Python 网关）的观察式流量实测对比，84 行（2026-11-17） | （交底候选外，经用户点头追加）：一次性观察实验，全仓 0 引用，结论已被 P0-RESULTS 的 E14 至 E20 取代 | `docs/experiments/P0-RESULTS.md` E14 至 E20 |
| `ops/checks/w6_acceptance.mjs` → `docs/archive/checks/w6_acceptance.mjs` | W6 收官浏览器验收：routes.json 全路由逐页四查 + 六条关键流程（2026-11-19），922 行（归档前 915 行 + 7 行归档说明） | 冻结在 26 条路由口径：`/pricing`、`/roles`、`/config-revisions` 等页面已并成页签，`pricing_redirect` 路由字段已不存在，直接运行会失败；现行验收由 `acceptance_browser.mjs`（33 条场景）与 `nightly_browser_audit.mjs`（responsive_matrix + interaction_audit）覆盖，其中 W6 的「价目导出 → 导入」回环当前无脚本覆盖，需按 `docs/ACCEPTANCE.md` 手测（用户 2026-12-05 同意清理） | `ops/checks/acceptance_browser.mjs`（33 条场景）、`nightly_browser_audit.mjs`；手测项见 `docs/ACCEPTANCE.md` |

统计：31 份 = 18 份 `docs/plans/` 旧计划 + 7 份 `docs/` 根历史快照 + 4 份 `docs/research/phase2/` 调研 + 1 份 `docs/experiments/` 观察实验 + 1 份 `ops/checks/` 历史验收脚本。

> 归档后 `docs/plans/` 只保留各期交底（`w10-*` 起；现含 `w11-*`、`w12-*`）；`docs/research/phase2/` 已清空移除。
