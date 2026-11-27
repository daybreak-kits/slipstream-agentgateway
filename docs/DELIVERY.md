# 交付说明（截至九期（W9），2026-11-23）

本仓为 Slipstream：**agentgateway 当基座网关黑盒 + 自建用户平台/管理台**（B+ 架构，见 docs/PLAN.md 与 docs/DECISIONS.md）。

状态：二期 ticket 01 至 22 **全部合入** `phase2/integration`；三期（W1 至 W7）、四期（多密钥平权/路由链/看板八卡等，M1 至 M4）与五期（W5 ticket 01 至 16）已合入本地 `w5/integration`；六期（W6 ticket 01 至 21）已合入本地 `w6/integration`；七期（W7 ticket 01 至 14）已合入本地 `w7/integration`（均未 push），七期门禁与验收基线见 §9。历史逐项变更见 `docs/CHANGELOG-phase2.md`、`docs/CHANGELOG-phase4.md`；五期变更见 §7 与 `docs/CHANGELOG-phase4.md`「五期（W5）变更记录」；六期变更见 §8；七期变更见 §9（取代关系：W7 spec 收口了 W4/W5/W6 计划中与「厂商域、用户两 Tab、成员 chip 流、状态列、登录渐变低对比」相关的旧条目，历史计划文档保留原样）。

> 阅读提示：§1 已按五期现状更新（OpenAPI/pytest/路由/包体等基线数字）；§3 是二期验收证据原样保留，五期复跑证据见 §7；§6 为三期历史交付段；**§10 为九期（W9）最新交付段**，W5 至 W7 的历史条目按当时口径保留。

## 1. 交付范围

| 层 | 位置 | 内容 | 验证 |
|---|---|---|---|
| 用户平台 API | `api/`（l01~l07 分层） | OpenAPI 实测 **98 条路径 / 130 个操作**（W7 删厂商域后较 W6 基线 100/134 各减 4，ADR-030）：上游（多密钥平权、唯一标志 name + 可选 alias）、上游模型、公开模型（单事务整页保存 + 成员表格）、模型目标、模型探测、连接密钥（后端 `/admin/api-keys`；customer self-only、admin/reseller 子树代签）、用户与层级/代理（单表全登录、无 type）、管理员、角色（admin/customer/reseller）与权限矩阵（39 键）、价目（成本+倍率；缓存价挂 `upstream_model_id`）、账单（成本/营收/待补价/我的花费，无 vendor 维度）、日志（含请求尝试链；正文经适配层端口）、审计、配置版本、策略/护栏/MCP、用户设置/运营设置、概览、看板（趋势/流向/热力/成员/延迟，分流支持隐藏阶段投影与 focus/q/top_n）、模型试验（reasoning_effort 七档、stop/top_k 转发）、每日状态检查 `/admin/system-status`、真实会话登录 | `pytest` **1026 passed / 8 skipped**；`ruff check` 全过；`python ops/checks/smoke_api.py` **40/40 PASS**；`gen_ts --check` 最新 |
| 认证与权限 | `api/src/l05_service/auth.py`、`rbac.py`、`l06_api/field_filter.py` | scrypt 密码、DB 会话、httpOnly cookie、5 次/分钟限流；三角色 + 自建角色、**39 个权限键**（W7 `vendors:read/write` 退场）、字段级金额过滤（缺键非 null）；`X-Admin-Role` 不再信任 | `test_auth_api.py`、`test_rbac.py`、`test_rbac_field_filter.py`、`test_no_vendor_dimension.py` |
| 基座网关适配 | `api/src/l03_adapters/` | `DataPlaneAdapter` 八方法 SPI + `mock` + `agentgateway` 渲染/下发/回滚/用量拉取；IR 在 `l02_domain/ir.py`；AG 1.7 `--validate-only` 门禁；priority 旧→新语义迁移脚本 | 契约测试 + 渲染快照 + 真实二进制校验 + 迁移集成测试 |
| 管理台 | `web/`（Vite+React+TS+Tailwind v4） | **27 条路由 = 17 个功能页 + 登录 + 404 + 8 个旧入口重定向页**，共 **19 个页面模块**。功能页：快速上手、数据看板（柱形/面积/分流三 Tab + 分流隐藏阶段 + 热力图 7D/30D/365D + 8 KPI 卡）、使用日志（模型列两行 + 尝试链分叉图标 popover + 费用两行 + 详情抽屉；筛选安静化：查询按钮默认白底、未应用变更黄边/变色）、上游管理 + 上游详情（四 Tab：连接与模型/路由与模型/请求与响应/其他设置；列改上游标志/别名；逐模型探测/拉取模型/逐把密钥测试）、模型管理（上游模型/公开模型两 Tab；公开模型「编辑」进整页 `/models/public/:id` 单事务保存 + 成员编排左 6 右 6 已选成员表格，候选原位灰态切换；模型名旁非正常状态图标；参数列只列输入/输出，完整参数进 HoverInfo）、价目管理（成本+倍率可编辑、缓存价按上游模型、公开模型加权平均价只读）、模型试验（reasoning_effort 七档、stop/top_k 转发）、连接密钥（customer self-only、代签入口、复制三级回退）、用户（单表全登录，列「用户名称/登录帐户」）、角色管理（权限矩阵）、网关策略（流量策略/护栏/MCP 三 Tab）、审计、配置版本、用户设置、运营设置（连接地址/系统参数/运行信息）；弹框键盘统一（Enter/Esc/焦点陷阱/IME 守卫）；脏字段浅黄底 +「已修改」无左线；全站自适应（移动侧栏 off-canvas、表格冻结操作列、弹窗/抽屉视口约束、登录框三档宽度 + 可见渐变柔光层） | `tsc --noEmit` exit 0；`eslint` 0 error；`vite build` 成功 |
| 导航 IA | `web/src/components/layout/nav-items.ts`（清单唯一来源 `web/src/routes.ts` → `ops/checks/routes.json`） | 侧栏四组、**15 个一级导航项**（运营设置 3 个二级分区在页内子导航，不重复挂侧栏）：常规（快速上手/数据看板/使用日志）、配置（上游管理/模型管理/价目管理）、工具（模型试验）、系统（连接密钥/用户管理/角色管理/网关策略/审计/配置版本/用户设置/运营设置） | route-audit（27 路由 / 19 页面 / 15 导航）+ 浏览器验收 |
| 前端包体 | `web/scripts/check-bundle.mjs` | 路由级 code-split；首包 gzip **216.9 KB**，共 **79 个 JS chunk**，echarts 惰性 chunk 148.2 KB | `check:bundle` PASS（maxFirstLoad 220 / minChunks 20 / maxChunk 400） |
| 验收自动化 | `ops/checks/` | `w6_acceptance.mjs`（六期收官端到端：routes.json 全路由逐页四查 + 七条流程 + 强制 500，证据见 §8）、`acceptance/w7_*.mjs`（七期 10 个交互脚本，隔离端口，证据见 §9）、`acceptance_browser.mjs`（五期端到端，矩阵见 §7）、`responsive_matrix.mjs`（375/640/768/1024/1536 五档矩阵，W6 票09）、`interaction_audit.mjs`（全站逐控件交互审计）、`import_lint.py`（系统边界门禁，ADR-029）、`terminology_audit.mjs`（web 文案 + 现行 docs 术语门禁，含 em/en dash 棘轮）、`route-audit.mjs`、`smoke_api.py`；`docs/ACCEPTANCE.md` 为人工核对清单 | 七期矩阵 `responsive_matrix` PASS 70 / FAIL 0、`w6_acceptance` PASS 36 / FAIL 0、W7 十脚本 90 用例全 PASS（证据见 §9） |
| 实验结论 | `docs/experiments/P0-RESULTS.md` | E1~E20：重试、热加载、健康、internal/404、failover 打平、sqlite 日志表、P2C 同层选路、transformations 头体改写、预算语义、keyHash、额度桶、retry 支持面、OTel 逐次尝试、多密钥展开/conditional 首条独占（E14 至 E20 详见 P0-RESULTS 与 CHANGELOG-phase4） | 隔离实例实测，全程未碰生产 AG |
| 文档 | `docs/` | PLAN、CHANGELOG-phase2、CHANGELOG-phase4、GLOSSARY、FEATURE-PARITY、api-contract、DELIVERY、DECISIONS（ADR-001…030）、SYSTEM-BOUNDARY（系统边界契约，ADR-029 执行细则）、contracts/*、ACCEPTANCE、DESIGN-AUDIT、plans/w5-correctness-rework、plans/w7-ui-refinement | - |

## 2. 怎么跑（Windows 单机）

```powershell
# 1) 演示数据（幂等；已有数据时加 --keep 会主动拒绝覆盖）
cd api
$env:PYTHONPATH="src"; python scripts/seed_demo.py
# 旧库 priority 语义迁移：默认 dry-run，--apply 写入并记录 priority_semantics=v2；已迁移则 no-op
python scripts/migrate_priority_v2.py --database-url sqlite:///./.data_store/slipstream.db
# 旧库多密钥迁移：把退役的 upstreams.api_key_enc 镜像转成首把密钥行并清空镜像，写 multikey_semantics=v2
#（新库无需执行：init_db 建库即带 upstream_keys，seed/CRUD 只写密钥行；旧库执行一次后 no-op）
# 读取路径只认 upstream_keys：未迁移的旧库 has_api_key=false / key_count=0 / keys 空列表，前端提示运行本脚本。
python scripts/migrate_multikey_v2.py --database-url sqlite:///./.data_store/slipstream.db

# 2) 用户平台（管理台后端）
$env:PYTHONPATH="src"; python -m uvicorn l06_api.app:create_app --factory --host 127.0.0.1 --port 3700 --no-server-header

# 3) 管理台（单端口：构建产物由用户平台 3700 同源托管）
cd web
npm run build          # 产物 web/dist；用户平台启动时自动挂载（先构建再启动）
# 打开 http://localhost:3700
```

- **演示数据规模**（W7 t14 实测，详见 api-contract §6）：无厂商域（ADR-030）；4 上游（`name` 由连接地址生成：open-bigmodel-cn 一个上游 **3 把等权密钥**，api-nebula-example 与 127-0-0-1:800x 两个各 1 把，共 **6 条上游密钥**；`alias` 字段在位、seed 默认留空）/ 16 上游模型（其中 **15 个带成本 + 1.2 倍率**，1 个故意未定价）/ 8 公开模型（6 failover + 2 weighted）/ 16 目标 / **6 用户（全部有登录凭证，ADR-019）** / 5 把 `sk-` 连接密钥 / 30 条缓存价（挂 `upstream_model_id`）/ 252 条用量 / 245 条计费流水 / 2 条配置版本 / 61 条审计 / 13 条 app_settings / 2 条可用性规则（ban + cooldown，无排期窗口）；策略、护栏、MCP 各有一份样例配置。
- **登录**：真实会话（ticket 02）。默认演示账号 `admin / admin12345`（管理用户，共用同一演示密码的还有 root / lisi / wangwu / finance / loadtest：`lisi` 为分销商、`wangwu`/`finance`/`loadtest` 为客户），首次登录后请修改。除登录/健康检查外的 `/admin/*` 全部要求会话。
- **端口**：管理台与用户平台同为 **3700**（单端口：`web/dist` 由用户平台同源托管，不再单独起前端端口）；仅本地 HMR 可选 `cd web && npm run dev`（5173，vite 代理 `/admin`、`/api` 到 3700）；基座网关 **3600**；旧的 agentgateway（3691 / 19004-19006）**未做任何改动**。W10 起 3700 默认只绑本机：Docker 里 `docker-compose.yml` 只发布到 `127.0.0.1`，远程访问经反向代理（README「Docker 部署」有 nginx 与 Caddy 最小示例，含 HTTPS）；基座网关自带的管理、指标、就绪三个监听默认 `127.0.0.1:15000` / `127.0.0.1:15020` / `127.0.0.1:15021`（Docker 里 `0.0.0.0:15000` 只在容器网络内、不发布，另两个 `off`）；遥测接收端默认 `127.0.0.1:4318`，Docker 里绑 `0.0.0.0`、推送目标是用户平台容器 `http://app:4318`，共享令牌默认是占位值，上线前必须换。
- **主机名**：管理台与 API 必须同主机名（都用 `localhost`）；混用 `localhost` 与 `127.0.0.1` 会因 SameSite=Lax 不带 cookie。

## 3. 验收证据（二期当时；五期基线见 §7）

- 后端：`cd api && PYTHONPATH=src python -m pytest tests -q` → **315 passed**（二期当时；五期为 836 passed）（含单端口 SPA 托管 4 个新用例）；`ruff check src tests` → All checks passed；`python ops/checks/smoke_api.py` → **40/40 PASS**（overview 与 margin 同窗口口径、has_api_key、登录/退出/限流/未认证 401、设置往返、审计筛选、账单/看板/模型管理等）。
- 前端门禁：`npx tsc --noEmit` exit 0；`npx eslint src --max-warnings 0` exit 0；`npm run build` exit 0；`npm run check:bundle` PASS（二期当时首包 gzip **193.8 KB**、**66** 个 JS chunk；五期为 213.1 KB / 75 chunk）。
- 路由审计：`node ops/checks/route-audit.mjs` exit 0（二期当时 29 条路由；五期为 27 条路由 / 19 页面模块 / 15 导航项，含旧入口重定向与动态路由的显式放行）。
- UI 基础层：`node web/scripts/check-ui-foundation.mjs` → **37/37**（指标卡图标/间距/页面接线/术语「词元」「花费」）。
- 组件原语化：`4826e50` 把 17 个文件里的原生 `button/select/checkbox/textarea/input/table` 与手写 tabs/分页/主题卡统一到 `components/ui`（Radix Tabs、Pagination、ToggleGroup、Table、Card 等）；tsc/eslint/build 全绿，check-ui-foundation 37/37；规范与逐项清单见 `docs/DESIGN-AUDIT.md`「组件原语化整改」。
- 全站交互审计：`node ops/checks/interaction_audit.mjs --channel msedge --max-controls 400` → **37 条审计路径**（含登录页），发现控件 **2470**、已操作 **1828**、禁用 **457**、重渲染后未操作 **69**、因跳转/上限未操作 **116**（playground 单页超 400 上限）、弹层 **160**、软问题 **15**、**硬失败 0**；证据 `ops/checks/.logs/interaction/20261118-183422/report.md`。15 条软问题均为审计自身操作引起：3 条 toast 来自上游管理「删除」前的连通性测试（演示上游端口未启动，页面已提示），11 条 toast/422 + 1 条页级 422 汇总来自上游详情规则编辑器主动提交不完整表单（页面已提示）；上一轮的护栏草稿删除与 Switch 可读名称误报已不再出现。本轮发现并修掉 3 个真实缺陷：价目管理成本输入框每敲一个字符丢焦点（DataTable 把行内函数型 cell 当组件类型渲染 → React 卸载重建单元格）、/bills 等表格页切时间范围/筛选时主线程卡死（data 引用不稳定触发 TanStack Table 行模型同步死循环）、`POST /admin/config/apply` 502（`ag_config_dir` 相对路径被 agentgateway 二次解析）；另修 playground 用量 `page_size` 常量、MCP/策略/运营设置数字输入 NaN、护栏 Switch 可读名称与上一轮 5 个缺陷（健康 Tab 兜底、设置页可读名称、用户停用二次确认、Toaster 位置、page_size=25）。
- 设计巡检：`docs/DESIGN-AUDIT.md`（静态检索设计 tells + 逐页截图目视核对，无失败退出码）。
- 单端口部署（本提交）：`web/dist` 由用户平台 3700 同源托管（`api/src/l06_api/spa.py`），管理台不再单独占端口；`npm run build` 后 `/`、`/login`、`/models` 深链均 200 HTML，`/assets/*.js` 200，`/admin/health` 200，未知 `/admin/*` 保持 JSON，`/openapi.json`、`/docs` 200；浏览器验收 `--strict` PASS 25/FAIL 0（证据 `ops/checks/.logs/acceptance/20261118-202505/report.md`）。
- 浏览器端到端：`node ops/checks/acceptance_browser.mjs --channel msedge --strict` → **PASS 25 / FAIL 0 / PENDING 0 / SKIP 0**；证据在 `ops/checks/.logs/acceptance/20261118-192227/report.md`，覆盖登录品牌与错误密码、用户平台健康、管理员主导航逐页无 console error、策略/护栏/MCP 编辑入口、上游详情五 Tab、模型试验 20 参数与会话操作、设置 IA、普通用户看不到成本且直连 `/cost` 被重定向/拦截、后端无 `billing:cost` 返回 403、代理用户可管用户但无成本、命令面板（Ctrl+K）、主题三态（ToggleGroup radio）、看板三 Tab 与热力图区间、价目编辑与还原。
- 截图：浏览器验收时逐页截图保存在 `ops/checks/.logs/acceptance/<时间戳>/`（不入库）；历史批次汇总截图已清理（不入库，可用验收脚本重新生成）。
- seed / 迁移：连续两次 `seed_demo.py` 计数一致；`migrate_priority_v2.py` 的 dry-run、apply、二次 no-op 由 `tests/integration/test_priority_migration_demo.py` 覆盖（seed 产生的 v2 数据先还原为 legacy 形状再验证翻转）。ticket 20 的验收脚本、ticket 19 的 seed/迁移、ticket 21 的本文档互相引用同一组数字。多密钥迁移的旧库路径由 `tests/integration/test_multikey_migration.py` 覆盖，新库路径（建库即带 `upstream_keys`、seed/CRUD 只写密钥行、跑脚本只补 `multikey_semantics=v2` 标记）由 `tests/integration/test_seed_demo_multikey.py` 覆盖；本机 8 上游旧库已实测迁移（镜像转首把密钥行 + 清空镜像 + 打标记）。

## 4. 已知限制（如实记录）

1. **请求级重试默认关闭、可按策略开启（ADR-024/M3 取代早期「AG 1.7 零重试」结论）**：网关策略页可开「请求内重试」+「健康标记与驱逐」，`retry.codes` 含 4xx 时必须成对配置 `health.unhealthyExpression` 与 `eviction.consecutiveFailures≥1`（保存前校验 + 渲染层兜底），关闭即回默认透传。边界：流式首字节后中断不切换目标；`request_logs` 仍 1 请求 1 行（尝试链另存 `request_attempts`）。
2. **同层路由**由 AG 的 P2C 决定（健康 + 延迟 EWMA），用户平台只配 failover 的 priority 分层与 weighted 权重；不支持“轮询/最小连接”的假实现（ADR-012/014）。
3. **MCP 支持 sse/stdio**：顶层 `mcp.targets` 已实测通过 pinned AG 1.7 `--validate-only`；http 变体与 `url` 字段被二进制拒绝，后端 422、前端置灰。
4. **`/admin/reports/trend` 是遗留日桶端点**（`metric + range` 7d/30d/90d，未知值回退 30d）；v2 看板与报表走 `/admin/reports/timeseries` 等端点，支持任意区间（today/24h/7d/30d/365d）与 `from_ms/to_ms` 自定义窗口、`bucket=auto` 小时/日桶；桑基 flow 与 overview 金额已跟随时间窗。
5. **前端包体**：已做路由级 code-split，七期（W7）基线首包 gzip **216.9 KB**、**79** 个 JS chunk；最大 chunk 为 echarts（gzip 148.2 KB），后续可继续按页面细化拆包（playground/params-panel.tsx 常量外移）。二期当时的 193.8 KB/66 chunk、五期的 213.1 KB/75 chunk 与六期的 216.1 KB/77 chunk 已过时。
6. **上游密钥不回显**：`GET /admin/upstreams/{id}/keys` 只回 masked/key_suffix，明文只在创建/轮换时返回一次；上游列表用 `has_api_key` 与 `key_count`（只统计 `upstream_keys` 行，不读退役的 `api_key_enc`；旧库未迁移时为 0，前端提示运行 `migrate_multikey_v2`）。连接密钥（旧称客户端密钥，后端 `/admin/api-keys`）才有 `sk-…abcd` 掩码 + 审计化 reveal。
7. **控制台会话固定 7 天绝对过期（无滑动续期、无续期提示）**；生产必须设 `SLIPSTREAM_COOKIE_SECURE=1` 并置于 TLS 之后，开发环境默认允许 http。
8. **字段级权限是“缺键”不是 null**：无 `billing:cost` 时成本/毛利键消失，无 `billing:spend` 时花费/余额键消失；前端必须按键存在性判断，不能把 null 当无权限。
9. **策略/护栏/MCP 保存不等于下发**：保存只写 `app_settings`，还要点一次 `POST /admin/config/apply` 才会产生新配置版本。
10. **可用性并入模型管理**：没有独立“可用性”页；**措施只属上游模型**（ADR-025），公开模型只有启用/关闭。上游模型行内一个「冷却」按钮，弹窗内切单次/周期两种模式，冷却中显示「解除」；周期规则在抽屉内紧凑编辑，不做完整排期日历；后端 daily/weekly/monthly 周期冷却与 `/admin/availability-rules` 的 POST/GET/PATCH/DELETE 完整保留，seed 为 2 条可用性规则（关闭 + 一次性冷却，无排期窗口）。**单次与周期互斥**（409，ADR-027）：解除只删一次性托管规则，命中周期窗口只跳过当前窗口、周期规则保留；公开模型冷却写操作返回 422。
11. **二期裁定不做**：组合（combo）编排、审计员角色、单条日志导出、TTFA 指标、表格过度分列；公开模型价只读展示，不给成员单独改价。
12. **自带 Docker 部署里尝试链的默认断点（W10）**：基座网关默认把遥测推到 `127.0.0.1:4318`，在 Docker 里这是它自己容器的回环，用户平台收不到，使用日志的尝试链会是空的。仓库的 `docker-compose.yml` 已把 `SLIPSTREAM_AG_TRACE_HOST` 设为 `http://app:4318`、接收端绑 `0.0.0.0` 并设共享令牌，按仓库文件部署即可；独立部署、自己拼的编排或旧版 compose 没有这三项，必须显式设置。修复前后的对照实测已做（票 38，2026-11-26）：回环时 `request_attempts` 4→4，改 `http://app:4318` 后 4→5；证据在 `.scratch/system-overhaul/evidence/t38-probe/`（不入库）。

## 5. 范围外 / 后续

1. **接真实基座网关**：把 `agentgateway` 渲染产物下发到 3600 实例（`l03_adapters/agentgateway/apply.py` 原子替换 + 回滚），保持 3691 生产实例不动。
2. **旧库迁移**：旧库按新模型（upstreams/upstream_keys/upstream_models/public_models/model_targets/api_keys/users）用脚本录入；priority 语义用 `migrate_priority_v2.py` 一次性翻转。（W7 后已无厂商表；旧 mock 库由 seed 重置，ADR-030 不写迁移脚本。）
3. **趋势窗口化**：补 24h/小时桶与看板时间窗联动。
4. **（可选）** 把用户平台迁到 WSL 中的项目目录运行，Windows 侧只留基座网关。

## 6. 三期交付段（2026-11-19，重构收口）

三期 = 病根修复（W1）+ 全站页面重构（W2 至 W5）+ 清理与浏览器验收（W6），已合入本地 `main`（未 push）。路由收口为 **26 条 = 16 功能页 + 登录 + 404 + 8 旧入口重定向页**；侧栏 4 组、**15 个一级入口 + 运营设置 3 个二级分区 = 18 个导航项**（清单唯一来源 `web/src/routes.ts` → `ops/checks/routes.json`；**五期已收口为 27 条 = 17 功能页 + 登录 + 404 + 8 重定向，侧栏 15 个一级入口，见 §7**）。逐批变更见 `docs/CHANGELOG-phase2.md` 后续提交与 `docs/FRONTEND-PLAN.md` 各工位「已完成」标注。

### 6.1 功能摘要

| 批次 | 内容 |
|---|---|
| W1 病根修复 | 用量补延迟三字段 + 连接密钥 last_used_at 批量前推；报表六接口 SQL 化（分位/时区/fx）；timeseries 多指标；overview 增 error_count/active_minutes/缓存两列；延迟四分位；日志排序 + 词元 + user 双匹配 + status:4xx；api-contract 全面重对齐 |
| W2 看板 + 日志 | 看板六卡新口径（请求/词元/费用/成本毛利/延迟/RPM·TPM）、区间 7 预设 + 自定义、热力图行虚拟化（30d+ 行内滚动）；日志筛选/排序/列显隐/详情抽屉（正文需开关） |
| W3 上游 + 模型 + 价目 | 上游渠道列表 + 整页编辑器（连接与模型/路由与模型/请求与响应/其他设置四 Tab；三期时第二 Tab 名为「路由与映射」）；模型管理双 Tab 行内可用性 + 批量操作 + 列显隐；价目管理成本/倍率可编辑 + JSON 导出/导入（ADR-020） |
| W4 密钥 + 用户 + 角色 | 连接密钥（掩码常驻 + 审计化 reveal + 一次性明文弹窗 + 签发入口）；用户管理 API 用户/控制台账号两 Tab（ADR-019）；角色管理权限矩阵（41 权限键） |
| W5 策略 + 审计 + 配置 + 设置 | 网关策略三 Tab 合并页（流量策略/护栏/MCP，validate→保存→apply→版本留档）；审计；配置版本；用户设置/运营设置；登录/404 |
| W6 清理 + 验收 | 后端：conftest 临时目录进程隔离、契约补录（缓存词元/上游改名可选/可用性窗口跳读）；前端：ENDPOINTS 归并、死代码删除、mock 补桩、术语 error 档；浏览器：26 路由/32 URL 逐页四查 + 七流程端到端（三期口径；五期为 27 路由/33 URL，见 §7） |
| W7 迁移终版（M1 至 M4） | 渲染层迁移落地 ADR-024 混合形态（gateways + llm.gateways + 顶层 policies[] 的 internal/llm:request 重试）；网关策略页「请求内重试 + 健康驱逐」配置面（M3）；日志检索与摄取管线 SQL 化（P2-7/8）；终版全量回归与文档收敛 |

### 6.2 门禁结果（2026-11-19 三期当时，五期基线见 §7）

- 后端：`python -m pytest` **658 passed / 8 skipped / EXIT=0**（含 test_availability 时钟冻结修复、M2/M3 渲染迁移与策略配置面用例）；`python -m ruff check src tests` **All checks passed**；import-lint（`tests/integration/test_import_layers.py` 全量 AST 分层扫描 + `test_layering_guards.py`）随 pytest 通过。
- 前端六门禁：`tsc --noEmit` 0；`eslint src` 0；`vite build` 成功；`check:bundle` PASS（首包 gzip **202.7 KB**、**70** 个 JS chunk）；`check-ui-foundation` **37/37**；`terminology_audit --strict` **error 0 · warn 0**（旧词 封禁/对外模型/客户端密钥 已清零）；`ops/checks/verify_web.sh` **RESULT PASS（tsc/eslint/route 3/3）**。
- 浏览器验收（M4 终版复跑，3700 同源托管）：`node ops/checks/w6_acceptance.mjs`（Playwright + msedge headless）→ **PASS 39 / FAIL 0**：26 条路由展开 32 URL 逐页四查（首屏/空态/错误态/交互）+ flow1 建上游→模型→公开模型→下发、flow2 建用户→签发密钥→复制 toast、flow3 日志筛选/排序/列显隐/详情、flow4 看板连点、flow5 价目导出导入回环、flow6 危险三档 + 周期冷却窗口启用、flow7 强制 500 降级；证据 `ops/checks/.logs/acceptance/m4-20261119-193758/report.md`（不入库）。
- 流程七（ADR-024/M3 配置面，M4 固化）：`node ops/checks/acceptance/m4_retry_flow.mjs` → **PASS 11 / FAIL 0**：网关策略页开「请求内重试」→ 4xx 码未配对健康驱逐时保存禁用并提示 → 配对（consecutive_failures=1）后保存下发 → 渲染配置出现 `internal/llm:request` + `gateway-retry` + `unhealthyExpression` → 真实 AG 加载后 mock 主目标 500 重试两次切备 200（命中矩阵 primary 2 / backup 1）→ 策略页关闭 → 渲染回默认透传 → 同一请求直接 500（primary +1 / backup +0）。证据 `ops/checks/.logs/acceptance/m4-retry-20261119-193758/report.md`（不入库）。
- 验收中发现并修复的真 bug：①Dialog 内 Select/Dropdown 被遮罩拦截点击（`--z-popover` 40→60，弹层浮在 modal 之上）；②启用/解除冷却前端先删周期规则导致窗口跳过失效（删除 clearPeriodicCooldowns，语义归后端）；③连接密钥签发 body 缺 `user_id` 必填字段；④test_availability 五个窗口用例在 UTC 02:00-04:00 运行时机钟依赖偶发失败（冻结服务时钟于用例窗口内）。

### 6.3 部署注意（生产必读）

- **必须覆盖 `SLIPSTREAM_ADMIN_USERNAME` / `SLIPSTREAM_ADMIN_PASSWORD`**（ADR-019 引导）：默认 `admin / admin` 仅本地演示；生产首次启动前必须设置，否则控制台入口是公开弱口令。配置可写在系统环境变量或仓库根/启动目录的 `.env`（`.env` 已随 hotfix 提交），优先级为系统环境变量 > `.env` > 默认值。`seed_demo` 的演示账号密码另由 `SLIPSTREAM_DEMO_ADMIN_PASSWORD` 控制（默认 `admin12345`）。
- 控制台会话固定 7 天绝对过期（604800 秒，无滑动续期、无续期提示）；生产置 `SLIPSTREAM_COOKIE_SECURE=1` 并置于 TLS 之后，管理台与 API 必须同主机名。
- 单端口：先 `cd web && npm run build` 再启动用户平台 3700（spa.py 同源托管 `web/dist`，深链回退 index.html）。
- **后台任务随 app 启动**（`l07_jobs`，进程内 `JobRunner`）：增量用量拉取 / 冷却到期重渲染 / 账本对账三项共享默认间隔 `SLIPSTREAM_JOBS_INTERVAL_SECONDS=60`；请求日志留存清理（ADR-021）每日执行一次，按 `log_retention_days` 删除基座网关 `request_logs`/`request_log_payloads` 旧行（用户平台账本与用户平台数据一律不删）。每日状态检查（W6 票08）每日执行一次：比对活跃配置 revision hash 与基座网关运行 hash（拿不到运行 hash 报「未知」不误报）、后端版本与前端构建 `app-version` meta（vite 构建注入）；不一致经 `GET /admin/system-status` 推给通知中心，同一问题 24 小时内去重（去重状态与提醒持久化在 app_settings，重启不失效），恢复后再次提醒。**启动命令用组合根入口**：`cd api && uvicorn server:create_app --factory --port 3700`（ADR-010 禁止 l06 import l07，接线在 `api/src/server.py` 组合层完成；`l06_api.app:create_app --factory` 仍可用但不带任务）。置 `SLIPSTREAM_JOBS_ENABLED=0` 可整体停用（例如任务改由独立 worker 跑：在 worker 入口里调用 `l07_jobs.wiring.build_runner(session_factory).run_forever()`）。多副本部署时只应有一个进程开启任务，否则同一游标被重复拉取（幂等，但浪费）。
- **部署边界（W10 票 37 与票 38）**：用户平台的 3700 只发布到宿主回环，对外经反向代理并配 TLS（README「Docker 部署」有 nginx 与 Caddy 最小示例）；要直接暴露时去掉 compose 里的 `127.0.0.1:` 前缀，并设 `SLIPSTREAM_COOKIE_SECURE: "1"`。基座网关自带的管理（15000）、指标（15020）、就绪（15021）三个监听由 `SLIPSTREAM_AG_ADMIN_ADDR` / `SLIPSTREAM_AG_STATS_ADDR` / `SLIPSTREAM_AG_READINESS_ADDR` 决定（原生默认 `127.0.0.1`；Docker 默认 `0.0.0.0:15000`、`off`、`off`，三者都不发布）；管理接口没有鉴权，不要发布到宿主机。遥测用 `SLIPSTREAM_AG_TRACE_HOST` / `SLIPSTREAM_AG_TRACE_BIND` / `SLIPSTREAM_AG_TRACE_TOKEN`：Docker 默认 `http://app:4318` / `0.0.0.0` / 占位令牌，上线前必须把令牌换成随机值（占位值等同公开）；非回环绑定又没配令牌时用户平台拒绝启动；改令牌或推送目标后要重新下发。用户平台只支持单进程，`--workers` 或多副本会被配置目录上的单进程锁拒绝。

### 6.4 三期已知边界

1. **请求内重试默认关闭，可按策略开启**（ADR-024/M3 取代早期「AG 1.7 零重试」结论）：网关策略页可开「请求内重试」+「健康标记与驱逐」；`retry.codes` 含 4xx 时必须成对配置 `health.unhealthyExpression` 与 `eviction.consecutiveFailures>=1`（保存前校验 + 渲染层兜底），关闭即回到默认透传。边界：**流式响应首字节后中断不切换目标**；**request_logs 仍 1 请求 1 行**（无尝试级日志，重试不产生额外行）；同一层内仍是 P2C 概率选路。
2. **image 类型上游模型不记词元**：无法计费，模型管理行内提示「AG 不记词元」。
3. **请求/响应正文日志默认不落库**：日志库引导已缺省化：未配置时渲染层仍产出 `config.logging.database.url`（AG 库默认文件名 `ag-data.db`）且 `llm=metadata`，新库开箱即有用量/请求日志数据源；运营设置开 `ag_access_log_llm=full` 才记录正文（metadata 默认，仅元数据），正文随留存周期清理。
4. **日志接口类型 join 为前端实现，upstream-models 列表 200 条分页上限**：模型列表接口本身分页上限 200 条；请求日志的名称回填由前端按页内 id 自行 join。
5. **热力图 30 天以上档位行内滚动**：行虚拟化（30d+ 行内滚），非整页展开。
6. **审计时间筛选未做**：审计其余筛选（动作/操作者/对象）可用，时间范围筛选待后续。

**ADR-024 混合形态（终版落地）**：渲染层迁移最初按 AG 1.7「完整形态」（`gateways` + AI 组）设计，但 1.7 的路由只能匹配 path/method/query/header/host，**读不到请求体里的 model**，一个 route 只对应一个 AI 后端，AI 组也没有 weight：若全部公开模型走同一路径/body，无法区分模型，会塌缩到同一后端并丢失各模型的 failover 链与健康策略，因此简化的「纯完整形态」被推翻。终版采用混合形态：模型路由与 failover/weighted/conditional 仍由 `llm.models`/`llm.virtualModels` 表达；网关面迁到 `gateways` + `llm.gateways`；请求内 retry 以顶层 `policies[]` 挂到内部路由 `internal/llm:request`。强制项：每个上游必须带自己的 `apiKey.file`（否则 AG 会把客户端 Authorization 透传到上游）、baseUrl 必须是绝对 http(s)、https 上游渲染 `models[].tls.hostname`。金样 `api/tests/contract/fixtures/ag_1_7_full_config.yaml` 由真实 1.7 二进制 `--validate-only` 校验。

## 四期交付注记（2026-11-20，详见 docs/CHANGELOG-phase4.md）

1. **多密钥平权（ADR-026）**：每把上游密钥 = 一个独立 AG 上游（`{model}#k{seq}`，E18 形态）；failover/weighted 下密钥级平权分流（P2C 概率性，非均匀），**conditional 模式密钥平权不生效（E20）**：每目标仅用第一把密钥且成员编排有提示；按上游密钥分账不可得（request_logs 只记最终上游）。
2. **主密钥概念废除**：is_primary/镜像/轮换端点全部退役；空上游非法（创建 422 + 删最后一把 409）。多密钥迁移触发路径：**旧库**跑 `api/scripts/migrate_multikey_v2.py`（dry-run 默认；`--apply` 把镜像转成首把密钥行、清空镜像、写 `multikey_semantics=v2`，之后 no-op）；**新库**无需执行（`init_db` 建库即带 `upstream_keys`，seed/CRUD 只写密钥行，跑脚本仅补标记）。
3. **表格与分页规范（DESIGN-AUDIT 四期）**：大表表体内部滚动+撑满页底+最小高度、操作列冻结右侧、头身对齐一致、凡表必有列设置；分页 nav 必须 `position:relative`（sr-only 逃逸 ICB 会顶高 html scrollHeight 酿成全站窗口滚动空白，见 §4 红线）。
4. **语义色=分位数锚定**：日志首字/耗时按当前窗口 `all` 块分位动态着色（≤P50 绿/≤P95 黄/>P95 红），非固定阈值；旧后端无 all 块时降级中性灰。
5. **模型参数来源**：models.dev 每日自动+手动兑入（只填空、手改永不覆盖、USD 进价按 fx_snapshots 折 CNY、无汇率 skip）；代理用户经 `GET /admin/my/models` 查参数（零金额键）。
6. **路由链（适配器遥测，ADR-028）**：E19 证实 AG 1.7 逐次尝试上游身份只能经 OTel Traces 获得；该采集收进 AG 适配器私有实现（loopback OTLP 接收器 + AttemptSink），系统只存归一化 `request_attempts`，不再有系统级接收器/trace_spans/tracing 策略配置。accessLog upstreamCalls 在 1.7.0 静默失效。
7. **conditional × 多密钥为受限组合**（E20/D2）：渲染不展开密钥、兜底至多 1 条且必须末位（AG 硬校验）、成员编排有提示。
8. 看板 8 卡（缓存/RPM/TPM 自六卡拆出，**只拆不加**）、峰值=窗口内单分钟最大值；热力图 30D 按周/365D 按月（13 行，跨年加年份前缀）。

9. **路由链已实现（ADR-028 重构，2026-11-20）**：AG 适配器在 `l03_adapters/agentgateway/telemetry.py` 内私有实现 OTLP/HTTP 采集（默认 loopback 127.0.0.1:4318，绑定失败降级；W10 起推送目标、接收绑定与共享令牌可配，见 §6.3）→ 解码后归一化为 `RequestAttempt` → 系统表 `request_attempts`（幂等）→ `GET /admin/logs/{event_id}/attempts` → 日志详情「路由链」时间线（每轮上游/状态码语义色/耗时/错误）。边界：AG 1.7 只 push OTLP（系统仍会多一个适配器内部 loopback 端口）；历史 trace_spans 不迁移；事件在采集端宕机期间丢失。

## 7. 五期（W5）交付段（2026-11-21 收口）

五期 ticket 01 至 16 已合入本地 `w5/integration`（未 push），本票（ticket 17）做文档/契约/术语/ADR 收口；ticket 18 负责全站浏览器验收。ADR 范围扩到 **ADR-001…028**（新增 ADR-027「冷却互斥与解除语义」；ADR-028「追踪归适配层」已取代 M5 系统级 OTLP/span 方案）。

### 7.1 能力摘要（按票）

- **01 看板分流**：分流桑基图支持图例隐藏阶段，隐藏由后端 `collapse` 按完整五段路径投影重算（守恒、至少 2 段），前端删除旧 splice。
- **02 可用性**：上游模型行内单按钮「冷却」双模式（单次/周期）；单次与周期互斥 409（ADR-027）；解除只删一次性规则、周期窗口只跳过当前窗口；公开模型无冷却（写操作 422）；写后立即下发。
- **03/04 日志**：模型列两行（公开模型 / 请求模型 → 上游模型），新增「N 次尝试」popover 与尝试链（ADR-028）；费用两行（计费/成本）；日志行新增 `requested_model / attempts_count / has_attempts / last_failure_status / last_failure_error_type / last_failure_error_message`（服务层只回事实字段，错误摘要由前端唯一拼装）。
- **05 模型探测**：五期口径为上游模型逐模型主动探测（串行、单模型 20s、不落库）；W9 已改为经基座网关的模型测试（见 §10）；与「模型拉取」`discover-models` 术语分工。
- **06 表格**：操作列 `sticky right-0` 冻结、头身对齐一致、行节奏统一（`lib/table-columns.ts` 单一来源）。
- **08 数字口径**：计数/词元/TPM/尝试次数千分位整数、RPM 两位、百分比一位、金额两位（`lib/format.ts` 单一来源）。
- **09 语义色/脏标记/toast**：语义色五档 token + `ACTION_TONES`；`dirty-fields` 原语与字段级脏标记；toast 统一 3s/右上 80px/最多 3 条。
- **10 看板八卡**：请求量/词元/缓存/费用/成本·毛利率/P50 延迟/RPM/TPM，八卡八形 + 图标单一来源。
- **11 上游模型抽屉**：100vh 右侧抽屉、内部滚动、固定底栏、脏标记，760 至 860px 自适应。
- **12 公开模型单事务**：公开模型保存改单 `PATCH`（基本字段 + routing_mode + enabled + targets 一次提交），旧 `PUT .../targets` 删除、无别名；双权限（`public_models:write` + 条件 `model_targets:write`）。
- **13 公开模型单页**：列表「编辑」进入 `/models/public/:id` 单页三段（页头 + 基本信息 + 成员编排 + 底部唯一保存），失败回滚并保留输入。
- **14 成员 chip**：成员编排改分层 chip（按 priority 分层、conditional 末位兜底、候选按上游分组搜索、成员脏标记）。
- **16 多密钥收口**：`is_primary` 死列幂等 DROP；apply 成功后按本次 `key_files` 白名单清理受管 `keys/*.key`（失败仅告警）；conditional×多密钥只展开首把（E20 既定裁决）。

### 7.2 破坏性变更（无兼容别名）

1. **删除 `PUT /admin/public-models/{id}/targets`**：targets 随公开模型单页 `PATCH` 一次提交（ticket 12）。契约生成物 `web/src/generated/contract.ts` 同步删除，无残留。
2. **删除 `GET /admin/traces/{trace_id}`** 与系统级 tracing 配置面/OTel 接收器/`trace_spans` 表：路由链改 `GET /admin/logs/{event_id}/attempts` + `request_attempts`（ADR-028）。
3. **删除 `upstream_keys.is_primary` 列**与「主密钥/轮换」端点：旧库启动时幂等 `ALTER TABLE ... DROP COLUMN`（ADR-026 补记）。
4. **旧入口删除而非重定向**：`/bills` 随账单页移除（ADR-023，三期已做，此处列全）；`/cost`、`/revenue`、`/unpriced` 不存在。八条旧入口重定向保留：`/settings`、`/ops-settings`、`/upstream-prices`、`/downstream-prices`、`/admins`、`/policies`、`/guardrails`、`/mcp`。

### 7.3 新端点 / 新字段

- `POST /admin/upstreams/{id}/models/probe`：五期模型探测（权限 `upstream_models:write`；串行 20s；不落库）；W9 语义见 §10。
- `GET /admin/logs/{event_id}/attempts`：请求尝试链（升序 attempt；空记录 200 空列表）。
- `GET /admin/reports/flow?collapse=...`：分流隐藏阶段后端投影（422 未知阶段/不足 2 段）。
- 日志列表行：`requested_model`、`attempts_count`、`has_attempts`、`last_failure_status`、`last_failure_error_type`、`last_failure_error_message`（动态 dict，不进入 `contract.ts`，由 pytest 与文档字段表约束；摘要由前端 `components/logs/error-summary.ts` 拼装）。
- 公开模型 PATCH：响应顶层 `window_skip`；批量启用：`window_skipped[]`。

### 7.4 五期门禁基线（2026-11-21 实测）

- 后端：`pytest` **836 passed / 18 warnings / EXIT=0**；`ruff check src tests` All checks passed；`gen_ts.py --check` PASS（contract.ts 最新）；`smoke_api.py` **40/40 PASS**。
- 前端：`tsc --noEmit` 0；`eslint src` 0；`vite build` 成功；`check:bundle` PASS（首包 gzip **213.1 KB** / **75** chunk / echarts 148.2 KB）；`check-ui-foundation` **75/75**；`check-semantic-dirty` **41/41**；`terminology_audit --strict` **error 0 · warn 0**（范围：web 文案，不含 docs）。
- 路由审计：`route-audit` 路由 **27** / 页面模块 **19** / 导航 **15**；OpenAPI **99 路径 / 133 操作**。
- 浏览器验收：矩阵与证据见 ticket 18（`node ops/checks/acceptance_browser.mjs --channel msedge --strict`，单端口 3700 同源托管；新交互覆盖公开模型单页/chip、日志 attempts、分流隐藏轴、sticky/数字/语义色/脏标记、模型探测、冷却互斥）。

### 7.5 五期已知边界（如实记录）

1. **路由链依赖适配器 loopback OTLP**：AG 1.7 只支持 push OTLP，AG 适配器内部监听 loopback 端口并解码为 `RequestAttempt`；系统绝对零新增端口则只能放弃逐次尝试链。历史日志无链路记录；采集端宕机期间的尝试丢失；`request_attempts` 保留期与日志一致（30 天）。
2. **conditional × 多密钥为受限组合（E20）**：每目标只展开首把密钥、成员编排有提示；密钥级平权/容错只在 failover/weighted 生效。
3. **按上游密钥分账不可得**：用量归因剥去 provider 名 `#序号` 后缀，账本按最终上游计（E18）。
4. **分流隐藏至少保留 2 段**：最多隐藏 3 段，隐藏后不足 2 段返回 422；mock 不重算投影（浏览器冒烟走真实 API）。
5. **`request_logs` 仍 1 请求 1 行**：尝试链单独存 `request_attempts`，两者按 `trace_id` join；不把尝试写进日志行。
6. **公开模型无冷却**：公开模型冷却写操作 422；上游模型冷却互斥生效期间另一形状创建/改期 409，UI 以 toast + 阻塞规则提示。
7. **五期模型探测不落库（W9 已改）**：五期结果只用于本次响应，不写 `upstream_probes`/密钥测试/审计；W9 起改为经基座网关的模型测试，结果从用量日志回读（见 §10）。

## 8. 六期（W6）交付段（2026-11-21 收口）

六期主题：**系统与基座网关边界（ADR-029）+ 轻量错误治理 + 全站自适应 + 界面与文案整改**。W6 ticket 01 至 21 已全部合入本地 `w6/integration`（未 push）；本票（ticket 22）做文档/契约收口与全量验收。ADR 范围扩到 **ADR-001…029**（新增 ADR-029「系统与基座网关边界」，可执行细则在 `docs/SYSTEM-BOUNDARY.md`）。逐票 merge hash 取自 `.scratch/w6/issues/*.md` 的 Status 行。

### 8.1 W6 变更记录（22 票逐票一行：票号 → merge hash → 一句话变更）

| 票 | merge hash | 变更 |
|---|---|---|
| 01 | 74c324d | 边界契约、fake adapter 与门禁基线：新增 ADR-029、`docs/SYSTEM-BOUNDARY.md`、`ops/checks/import_lint.py`（基线 8 条）与 `l03_adapters/fake.py` |
| 02 | 89e847e | 日志读取与保留归适配层：payload 读取走 `read_log_payload` 端口、保留清理走 `prune_logs`，系统不再碰基座网关日志库 |
| 03 | 3f510ba | 配置渲染与凭据物化归适配层：transform 预览走 `preview_transforms`、密钥文件物化走 `materialize_credentials` |
| 04 | 6eb1b7a | 基座网关端点与配置归适配层：connection/health/playground 只来自 `client_contract()`，基座网关配置迁适配器命名空间（`SLIPSTREAM_DATA_PLANE_CONFIG_DIR`） |
| 05 | e17fc1e | 用量事实归一与系统表中性化：usage 事件/尝试归一化在适配器内完成，系统表与出参改中性字段（correlation_key 等） |
| 06 | 24cda90 | 边界收口与强制门禁：import 泄漏清零（含 web mock 能力矩阵）、import-lint 默认即 strict、`gateway_usage_events.trace_id` 旧列退役 |
| 07 | b826b9c | 错误形状与前端错误治理：500 返回 JSON 信封（request_id）、无基座网关 503 `DATA_PLANE_UNAVAILABLE`、4xx 不自动重试、查询失败不逐查询弹 toast |
| 08 | 2b715c9 | 每日状态通知与 24 小时去重：0 点后比对配置 artifact hash 与基座网关运行 hash、前端构建与后端版本，异常经通知中心推送（`GET /admin/system-status`） |
| 09 | 3806246 | 自适应基础与响应式矩阵：Tailwind 默认断点、移动侧栏 off-canvas + 汉堡、弹窗/抽屉视口约束、375/640/768/1024/1536 五档矩阵（`ops/checks/responsive_matrix.mjs`） |
| 10 | bd87f00 | 表格规范与模型管理落地：操作列冻结贴右、头身对齐、关闭行置尾、冷却行底色、四态排序图标 |
| 11 | 0465211 | 其余表格迁移：连接密钥/上游/用户/日志/审计/角色/价目/配置版本按同一表格规范收口（显式排序尊重排序） |
| 12 | a46bd90 | 登录页视觉与自适应：低对比浅色渐变、三态主题、密码显隐、错误区固定预留、登录框 1x/1.2x/1.5x、横屏免滚 |
| 13 | 332730a | 通知中心与密钥弹窗：通知时间入标题行、正文单行省略 hover 详情；密钥生成弹窗只留复制/关闭且同尺寸 |
| 14 | 4fb88d5 | 公开模型页紧凑布局与脏标记：桌面两栏（基本信息三列、策略三横卡）、DirtyField 绝对定位不推挤 |
| 15 | 3f97526 | 成员编排左 6 右 6 行内编辑：成员每模型一行、字段随策略收敛、候选按上游分组 chip 搜索、两栏有界滚动 |
| 16 | 052861d | 看板日期前置校验：366 天上限单一来源、超界标红走通知中心不发请求，overview/margin 同窗保护 |
| 17 | 72ee4c6 | 分流图重构与搜索：阶段轴右移、搜索高亮闭包链、删除隐藏跳动块，后端新增 `focus`/`q`/`top_n`（默认输出逐字节不变） |
| 18 | 5273b02 | 模型试验思考等级与模型能力：`reasoning_effort` 七档（default 不传）、模型可声明支持档位与默认档、仅 chat 类显示 |
| 19 | e63181e | 模型试验输出参数与转发：`stop` 单行至多 4 条、`top_k` 等参数真实转发、最大输出词元按模型配置校验 |
| 20 | 972dd48 | 产品术语与 em dash 分类替换：全站统一「模型接口网关」、缺值半角横线、区间「至」、术语门禁带 baseline 棘轮 |
| 21 | aea9da8 | 角色 customer/reseller 迁移：旧 key `user`/`agent` 不保留 alias，迁移脚本 `api/scripts/migrate_roles_w6.py`（默认 dry-run） |
| 22 | 本票 | 文档、契约与全量验收：api-contract 补 system-status/focus/q/top_n/playground 参数、GLOSSARY/DESIGN-AUDIT/DELIVERY 对齐实现，全量门禁与浏览器验收复跑 |

### 8.2 W6 新端点 / 新字段与破坏性变更

- 新端点：`GET /admin/system-status`（每日状态检查结果 + 通知中心提醒，登录即可读）。
- `GET /admin/reports/flow` 新增可选 `focus`/`q`/`top_n`（W6 ticket 17；缺省输出与 W5 五段实现逐字节一致）。
- `POST /admin/playground/stream` body 新增 `reasoning_effort`（七档枚举，`default` 不进上游 body）与
  `stop`（至多 4 条）/`top_k`/`extra_fields`（额外请求字段）；`max_tokens`/`max_completion_tokens` 超模型
  登记 `max_output_tokens` 时 422。
- 500 统一 JSON 信封（`INTERNAL_ERROR` + `request_id`），不再有纯文本 500；无基座网关时日志正文/用量
  拉取 503 `DATA_PLANE_UNAVAILABLE`。
- **角色 key 破坏性迁移（无 alias）**：`user`→`customer`（客户）、`agent`→`reseller`（分销商）；历史库的
  `owner`/`operator`/`viewer` 同次折叠为 `admin`/`reseller`/`customer`。升级必须先跑
  `cd api && ./.venv/Scripts/python.exe scripts/migrate_roles_w6.py`（默认 dry-run，确认后 `--apply`），
  未迁移库直接启动新版不做兼容。
- 系统层零基座网关 import（ADR-029）：`python ops/checks/import_lint.py` 默认即 strict，findings 0。

### 8.3 W6 门禁基线（2026-11-21 票 22 实测，worktree t22 @ 87f0a31 + 本票改动）

- 后端：`pytest` **993 passed / 8 skipped / EXIT=0**；`ruff check .` **All checks passed**；`gen_ts.py --check` EXIT=0（contract.ts 最新）；`import_lint.py` default=strict **findings 0 / EXIT=0**。
- 前端：`tsc --noEmit` 0；`eslint src` 0；`vite build` 成功；`check-bundle` PASS（首包 gzip **216.1 KB** / **77** chunk / echarts 148.2 KB）；`check-ui-foundation` **128/128**；`check-semantic-dirty` **40/40**；`check-flow-mock` 8 项全 PASS（含 focus/q/topN 投影）；`check-dashboard-date-guard` **8/8**。
- 路由与术语：`route-audit` 路由 **27** / 页面模块 **19** / 导航 **15**；`terminology_audit` RESULT PASS（**error 0 · warn 0 · 边界 0 · baseline 残留 0 · 资产 10/10**）；OpenAPI 实测 **100 路径 / 134 操作**。
- 浏览器：`responsive_matrix.mjs` 五档 **PASS 70 / FAIL 0 / EXIT=0**（375/640/768/1024/1536，证据 `ops/checks/.logs/responsive/matrix-20261121-142634/`）；`w6_acceptance.mjs`（隔离端口 3779，fresh seed 临时库，SLIPSTREAM_AG_BINARY= 无二进制下发）**PASS 36 / FAIL 0 / EXIT=0**（登录四查、27 条路由展开 28 个 URL 逐页四查、flow1 建上游→模型→公开模型→下发、flow2 建用户→签发密钥、flow3 日志筛选/排序/列显隐/详情、flow4 看板连点、flow5 价目导出/导入回环（含 W4-G 确认弹层）、flow6 危险三档 + 周期冷却窗口启用、flow7 强制 500 降级；证据 `ops/checks/.logs/acceptance/w6-20261121-144149/`，不入库）。
- fake adapter 边界回归：`test_spi_ports.py` + `test_fake_adapter_main_flow.py` + `test_errors_shape.py` + `test_status_notice.py` + `test_role_migration.py` 定向复跑 **46 passed**（并含于全量 993）。

### 8.4 W6 已知边界（如实记录）

1. **浏览器验收脚本的三处契约对齐**（票 22 修正，均非产品缺陷）：登录品牌锁副行 CSS `uppercase`（innerText 返回 SLIPSTREAM）改为不区分大小写断言；flow5 补 W4-G「确认导入」弹层（脚本早于该功能，M4 后未再全跑过 flow5）；登录页无 `<main>`，品牌断言以登录表单为挂载锚点 + 导出 toast 悬停暂停需先移开指针。
2. **响应式矩阵与 w6_acceptance 均要求隔离端口 + 临时 SQLite**：脚本显式拒绝 3700/3600；3777/3779 为脚本默认/常用隔离端口。
3. **每日状态检查依赖 job 进程**：验收隔离站点置 `SLIPSTREAM_JOBS_ENABLED=0`，system-status 在该模式下返回空 checks（属预期；生产按 §6.3 组合根入口启动 job）。
4. W6 未新增权限键（仍 41 个）；模型探测/公开模型 PATCH 权限复用 W5 口径。

## 9. 七期（W7）交付段（2026-11-22 收口）

七期主题：**UI 与领域收口**。W7 ticket 01 至 13 已全部合入本地 `w7/integration`（未 push）；本票（ticket 14）做文档/契约/ADR 收口与全量验收。ADR 范围扩到 **ADR-001…030**（新增 ADR-030「缓存价挂 upstream_model_id，厂商域整体退役」；修订注记落 ADR-002/019/023）。逐票 merge hash 取自 `w7/integration` 一线合并提交。

### 9.1 W7 变更记录（14 票逐票一行：票号 → merge hash → 一句话变更）

| 票 | merge hash | 变更 |
|---|---|---|
| 01 | 02c6c80 | 用户统一登录账户：seed 全员凭证（6 用户全部可登录）、创建落库 username/password_hash 强制非空、用户页删「类型」列 |
| 02 | 29ccd65 | 缓存价 upstream_model_id 归属键路径（expand 预重构，新键读写先通；旧 vendor 键由票 03 删除） |
| 03 | 1c040e1 | 移除厂商维度（contract）：vendors 表/路由/权限键退场、上游与成本流水去 vendor、缓存价只挂 upstream_model_id、新增 ADR-030 |
| 04 | 6af42c3 | 上游标志/别名收口：列改「上游标志/上游别名」、重名 422 就地呈现、md+ 标志/别名与地址/协议两两同排、测试密钥默认项去重、页签按钮不贴线 |
| 05 | c540c6f | 公开模型成员表格化：输入前置（优先级/权重/表达式中文标签）、chevron 展开更多配置、候选原位灰态 toggle、两栏列头对齐 |
| 06 | b4a7fc7 | 日志筛选安静化与尝试链 popover：删「筛选已修改」提示与独立尝试列、查询按钮白底/未应用变 primary、模型旁分叉图标 |
| 07 | 17bf34f | 连接密钥 B 方案：customer self-only、admin/reseller 子树代签、越界 403、剪贴板三级回退（Clipboard API → execCommand → 明确报错） |
| 08 | f182f03 | HoverInfo 原语：hover/focus/触屏三路触发 + Portal 碰撞处理 + 可访问名称，指标卡示范接入 |
| 09 | f3841be | 模型参数列只留输入/输出上限，完整参数进 HoverInfo |
| 10 | 53a8076 | 删除重复状态列（用户/上游/密钥/模型）+ StatusIcon 三态图标（normal 零占位、冷却带 yyyy-mm-dd hh:mm:ss 解除时间） |
| 11 | a6cb655 | 弹框键盘统一原语：Enter 主操作/IME 守卫、Esc 脏保护、焦点陷阱、危险默认取消、pending 防重复、焦点还原 + 隔离站点共享实现 |
| 12 | 28d0f4f | 脏字段去左侧 2px 警示线、保留浅黄底与「已修改」图标/文字，标记不推挤布局；页头说明行解耦修 e5ecfa2 回归（矩阵恢复 70/0） |
| 13 | 858a1fd | 登录渐变可见但克制：三层柔光 + 承托层、静态低饱和，截图取样视觉门禁（DESIGN-AUDIT §20） |
| 14 | 本票 | 文档、契约与全量验收：GLOSSARY/DESIGN-AUDIT/DELIVERY/ACCEPTANCE/api-contract/ADR-019 对齐实现，Conflict Review C1 至 C11 关闭核对，全量门禁与 10 个 W7 验收脚本复跑 |

### 9.2 W7 破坏性变更（无兼容别名）

- **厂商域整体退役（ADR-030）**：`vendors` 表、`/admin/vendors` 路由、`vendors:read/write` 权限键、`upstreams.vendor_id`、`upstream_prices.vendor_id+upstream_model` 旧键、`cost_entries.vendor_id` 全部删除；旧地址 GET 落 SPA 兜底 404、其他方法 405。不写迁移脚本，旧 mock 库由 seed 重置。
- **用户无「类型」**：用户列表/树不返回 `type`，页面无「API 用户/控制台账号两 Tab」；所有用户落库必有 username/password_hash。
- **有操作表格无状态列**：用户/上游/连接密钥/模型管理删除重复状态列，状态由行底色与操作文案表达；模型仅非 normal 显示 StatusIcon。
- **日志无独立尝试列**：`attempts_count > 0` 走模型旁分叉图标 + popover；数据契约（`GET /admin/logs/{event_id}/attempts`）不变。
- **成员编排无 chip 流**：已选成员表格化，chip 只用于右栏候选。
- **连接密钥角色化**：customer 无代签入口（self-only），admin/reseller 子树代签；权限键总数 41 → 39。

### 9.3 W7 新字段 / 口径变化

- `upstreams.alias`：可选展示名，不参与路由、不唯一；列表列「上游别名」、详情与标志同排（md+）。
- `upstream_prices`：一行只挂 `upstream_model_id` + item（cache_read/cache_write）+ 时间区间 + 单价；缺归属键 422、指向不存在模型行 404；成本/账单/报表口径同价迁移（黄金字面量钉在 `test_seed_billing_golden.py`）。
- 上游创建/更新：`name` 唯一（重名 422，就地呈现）；无 slug/code（ADR-023 决议维持）。
- 权限键 39 个：主数据 8 / 流量治理 4 / 治理 7 / 计费 6 / 用量 3 / 账号 10 / 模型试验 1。
- seed：61 条审计（实测；较 W6 口径的 64 条少 3）、用户显示名调整（内部平台/数据分析组/试用-临时/财务对账/压测环境）、30 条缓存价挂上游模型。

### 9.4 W7 门禁基线（2026-11-22 票 14 实测，worktree t14）

- 后端：`pytest` **1026 passed / 8 skipped / EXIT=0**；`ruff check . --no-cache` **All checks passed**；`gen_ts.py --check` EXIT=0（contract.ts 最新）；`import_lint.py` default=strict findings 0。
- 前端：`tsc --noEmit` 0；`eslint src --max-warnings 0` 0；`vite build` 成功；`check-bundle` PASS（首包 gzip **216.9 KB** / **79** chunk / echarts 148.2 KB）；`check-ui-foundation` **139/139**；`check-semantic-dirty` **46/46**；`terminology_audit` RESULT PASS（**error 0 · warn 0 · 边界 0 · baseline 残留 0 · 资产 10/10**）。
- OpenAPI：**98 路径 / 130 操作**；route-audit 口径不变（27 路由 / 19 页面 / 15 导航）。
- 浏览器（全部隔离端口 + fresh seed 临时库，不碰 3700/3600）：`responsive_matrix.mjs` 五档 **PASS 70 / FAIL 0**；W7 十脚本 **90 用例全 PASS**（w7_hover_info 7、w7_model_params 10、w7_member_table 8、w7_upstream_identity 10、w7_status_columns 12、w7_dirty_field 9、w7_logs_filters_attempts 9、w7_key_copy 5、w7_login_gradient 12、w7_dialog_keyboard 8）；六期回归 `w6_acceptance.mjs` **PASS 36 / FAIL 0**。
- 术语/文档门禁：现行 docs（api-contract/GLOSSARY/DESIGN-AUDIT/ACCEPTANCE/DELIVERY/contracts）扫描 0 新增违规。

### 9.5 W7 已知边界（如实记录）

1. **seed 的 `alias` 默认留空**：别名是可选能力（US 11），seed 只保证标志唯一；别名端到端由 `w7_upstream_identity`（详情编辑别名 → 落库 → 列表/详情一致）覆盖。
2. **`pytest` 全量跑前需要 `web/dist` 存在**（先 `cd web && npm run build`）：`test_vendors_routes_are_gone` 断言 POST `/admin/vendors` 405，该状态码来自 SPA 兜底 catch-all 路由（spa.py：无 bundle 时 API-only 模式不挂 catch-all，POST 会变 404）。这是路由策略断言对构建产物的依赖，不是产品缺陷；全新 checkout 先构建再跑 pytest。
3. **浏览器验收脚本全部要求隔离端口**：W7 十脚本各自默认 3885 至 3907（双端口），`w6_acceptance` 3779、`responsive_matrix` 3777；脚本显式拒绝 3700/3600，数据库/ag-config 落在各脚本证据目录，跑完即弃。
4. **登录渐变以截图取样为准**（DESIGN-AUDIT §20）：浅色最大 RGB 差 28、深色 38，均在「可见且克制」区间；不以 CSS 类存在为准。
5. 弹框键盘、脏字段零位移、HoverInfo 三路触发均以浏览器脚本断言为准（w7_dialog_keyboard / w7_dirty_field / w7_hover_info），静态门禁只做接线与源码契约补充。


## 10. 九期（W9）交付段（2026-11-23）

九期主题：**模型测试走基座网关、日志为结果事实源、自动公开模型、USD 默认与表格/公开模型编辑修复**。W8 的 7 张票（端口/时间选择器/表格稳定性/key 测试/transform 编辑器/模型 dirty/价目 JSON）与 W9 本轮逻辑修复一起构成当前基线。

### 10.1 W9 变更

- **自动公开模型**：创建/导入上游模型时自动生成 `<上游名>/<模型名>` 直调公开模型（`auto_generated=true`），客户不必先手建公开模型；手建同名行不被劫持（冲突 422）；上游模型删除时只清理自动行；上游模型改名时同步自动公开名。
- **模型测试走基座网关**：`POST /admin/upstreams/{id}/models/probe` 不再由管理面直连上游；改用自动公开名 + 内置“测试专用”凭据请求 agentgateway，非流式 `hi`、最多 16 输出 token、单模型 60s。请求经 AG 鉴权/路由/故障转移并写用量日志，token 可在使用日志看到。
- **日志回读**：`GET /admin/upstreams/{id}/models/test-results` 从 `gateway_usage_events` 取测试专用凭据下每个模型最近一条，返回 ok/status/latency/started_at_ms/input_tokens/output_tokens/error；无日志时省略该模型。
- **Playground 错误**：先在构造 StreamingResponse 前打开基座网关请求；上游 401/404/503 等返回用户平台 503 `DATA_PLANE_UNAVAILABLE` + `details.upstream_status`，不再伪装为 200 空 SSE。
- **USD 默认**：产品默认 `report_currency/base_currency=USD`；models.dev 价格是 USD/1M，W9 起直接写 USD 进价账本，不再经 fx 换算；`skipped-no-fx` 只保留历史契约状态。CNY 仍可由运营设置切回。
- **管理台修复**：表格默认 auto 布局 + 操作列 nowrap/sticky（不再为每表手估固定 px）；公开模型列表常显「新建公开模型」、列名「公开模型」、成员数量图标+popover；编辑页三策略卡等高且中文、成员差异 Badge 靠标题、底部保存栏；密钥「未测试」垂直居中、#N 右对齐、批量测试不跳列；时间选择器用“至”并修正弹层方向；transform 操作文案「删除字段/复制字段」。

### 10.2 契约与数据

- `public_models.auto_generated`（bool，默认 false）与 `GET /admin/public-models` 出参同名字段。
- `GET /admin/upstreams/{id}/models/test-results` 新端点；`POST .../models/probe` 出参增加 `public_model/pulled_events` 等。
- `model_test` 使用系统隐藏的“测试专用”用户/密钥；Playground 仍用独立 playground 身份。两者都不在前端/用户列表暴露明文。
- 测试结果以 `gateway_usage_events` 为唯一事实源，不建私有 probe 表；日志拉取延迟时结果可能暂时为空。

### 10.3 已知边界（如实记录）

1. 模型测试是非流式最小请求（16 token、60s），只回答“能不能调通”，不是吞吐/长上下文/流式能力测试。
2. 自动公开名依赖上游名与模型名；上游名当前 PATCH 接口不接受改名，模型改名会同步自动公开名；历史手建同名冲突会 422 而不是静默覆盖。
3. 测试结果从 AG 用量日志回读，AG 日志落库与 `pull_once` 之间有短暂延迟；刚点完测试立刻刷新可能少一行，再刷新即可。
4. 模型测试会真实消耗上游 token，操作入口需要让操作者知情；失败请求也计入使用日志（token 为 0）。

### 10.4 门禁（2026-11-23 复跑）

- 后端：__PYTEST__；`ruff check src tests` EXIT 0。
- 前端：`npm run typecheck`、`npm run lint`、`npm test`、`npm run build` 均 EXIT 0；`check:bundle` PASS 首包 gzip 约 204 KB；`check-ui-foundation` 146/146；`check-semantic-dirty` 48/48；`check-dashboard-date-guard` 8/8；`check-flow-mock` PASS；`terminology_audit` PASS（error 0）。
- 真实 E2E（本地 mock 上游 + 真实 agentgateway 1.7）：自动公开模型、模型测试 200/401、test-results 日志回读、Playground 401→503 与 200 SSE 全部通过（证据见 api/.scratch/w9-e2e，提交前清理）。
