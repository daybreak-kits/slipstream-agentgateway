# 09 · 工程结构、仓库卫生与文档一致性审计

研究票 [`../issues/09-structure-docs.md`](../issues/09-structure-docs.md) · 只读审计 · 2026-11-23
基线：分支 `w10/system-review`（HEAD `75fc3d4`）· 工作树除 `.scratch/system-overhaul/` 外干净（该目录按工单说明排除在审计对象外）

## 结论

1. **P1 · 门禁集有两处已经腐坏，但没有任何机制会发现**：`ops/checks/dashboard_date_guard.mjs` 第 5 项断言失败（8/9，exit 1），`ops/checks/edge_fx_scope.py` 直接 ImportError 根本跑不起来（exit 1）；`terminology_audit --strict` 也是 exit 1（warn 1）。而 `docs/DELIVERY.md` §6.2/§7.4/§9.4 仍把这三处记成绿。
2. **P1 · 没有任何单一「门禁清单」**：仓库有 16 个可执行检查脚本分散在 `ops/checks/`、`ops/contract/`、`web/scripts/`、`api/pyproject.toml`，没有 manifest、没有 CI；其中 `web/scripts/check-dashboard-date-guard.mjs`（SSR 契约）与 `ops/checks/dashboard_date_guard.mjs`（浏览器探针）同名不同职责，极易误跑。
3. **P1 · `ops/checks/routes.json` 是「路由唯一清单来源」却已过期**：最后生成于 `0d96c84`（五期收口），之后 `web/src/routes.ts` 又改了 4 次；`route-audit.mjs` 只打印警告仍 exit 0（证据见 §3.5 漂移表 D-12）。
4. **P2 · 类型与格式检查完全在门外**：`mypy src` 136 errors / 25 files；`ruff format --check` 129/223 文件会被改写；`prettier --check` 228 个文件不合规——两套格式化器都配了却从未执行过，`npm run format` 一跑就是全仓重排。
5. **P2 · 后端 6 个文件超 700 行且各混 5–8 种职责**：`aggregates.py` 1355 行（时区/汇率/口径/趋势/热力/分流）、`upstream_ops.py` 1066 行（密钥 CRUD/探测/拉模型/协议探测/导入/删上游/批量）、`availability.py` 1066 行（规则/互斥/投影/迁移/校验/视图），另有 `routers_models.py` 895、`schemas.py` 865、`models_dev.py` 865。
6. **P2 · 文档漂移面广且集中在「现行文档」**：README「设计要点」仍写 `Vendor（厂商）→ Upstream`（W7 ADR-030 已退役厂商域）、仍写已废的 `Ban`；DELIVERY §10.4 留 `__PYTEST__` 占位符；ADR-001/002/003/005/006 状态仍是「建议 · 待评审」；被 ADR-023/024 推翻的 ADR-014/016/018 无任何「已被取代」标注。
7. **P2 · 仓库根与 `api/` 下有 12 个杂物目录，其中 6 个未被 gitignore**：仓库根 `%SystemDrive%/`、`tmpdvbcyxyp/`，`api/ag-cfg-*`（6 个）、`api/relay-cfg-*`、`api/pytest-tmp-*`（2 个）——一次 `git add .` 就会误提交。
8. **P2 · `.gitignore` 385 行 / 7988 B，其中约 85% 是 Python/Node 官方模板样板**（GitPython、PyInstaller、Django、Flask、Scrapy、Sphinx、Jupyter、poetry、pdm、pixi、Celery、Redis、RabbitMQ、Nuxt、Gatsby…），并且有 `.env`×3、`.cache`×3、`dist`×3、`*.tsbuildinfo`×2 等重复规则。
9. **P2 · 前端有 4 个零引用文件与 4 个无用运行时依赖**：`web/src/components/ui/time-range-picker.tsx`（301 行，0 引用）、`react-hook-form`、`@radix-ui/react-avatar`、`@radix-ui/react-progress`、`@radix-ui/react-scroll-area`（全仓 0 import）。
10. **P2 · 文档体系缺「入口」**：51 个 docs 文件里 README 的「文档」表只列 13 条且漏掉 AUDIT-WEB/FEATURE-PARITY/FRONTEND-PLAN/SYSTEM-BOUNDARY/plans/research/agents；缺 `CONTRIBUTING.md`、`SECURITY.md`（README 里留着 `TODO(human)`）、顶层 CHANGELOG、新人架构导览、排障手册。

## 发现清单

| ID | 严重度 | 目标标签 | 现象 | 证据 | 根因 | 建议方向 | 置信度 |
|---|---|---|---|---|---|---|---|
| R09-001 | P1 | 稳定 / 可诊断 | 浏览器门禁 `dashboard_date_guard.mjs` 第 5 项 `preset-7d.regression` 失败（8/9），exit 1 | `evidence/.../dashboard-date-guard.out`；`ops/checks/dashboard_date_guard.mjs:414-417` 断言触发器 `aria-label` 含「近 7 天」，而 `web/src/components/time-range-picker/window.ts:154-157` 的 `timeWindowLabel` 现在返回日期区间（`stamp(from) 至 stamp(to)`），触发器 `aria-label`（`time-range-picker.tsx:189`）永远不含预设名 | 提交 `8eea1f8`（W9）把 `timeWindowLabel` 改成日期区间文案，门禁断言（来自 W6 t16 的 `4cb93b2`）未同步 | 改断言为「请求 range=7d 且 200」或断言 `aria-label` 含日期区间；不要回退产品文案 | 高（可复现，断言与实现的字面量已对上） |
| R09-002 | P1 | 稳定 / 整齐 | `ops/checks/edge_fx_scope.py` 立刻 ImportError：`cannot import name 'AdminUserORM' from 'l04_repo.orm'` | `evidence/.../edge-fx-scope.out`；`ops/checks/edge_fx_scope.py:25`；`AdminUserORM` 在 W7（ADR-019/030）后已不存在 | 该脚本首行自述为「Throwaway edge-case check」，是一次性调查产物却放进了 `checks/` 门禁目录；W7 删表后无人修 | 从 `checks/` 移到 `ops/experiments/` 或删除；若保留则改用 `UserORM` 并把它纳入清单 | 高 |
| R09-003 | P1 | 整齐 / 可诊断 | `terminology_audit --strict` exit 1（RESULT FAIL，warn 1），而非 strict 版 exit 0（warn 1） | `evidence/.../terminology-audit-strict.out`；warn 定位 `web/src/lib/control-plane/memory-logs.test.ts:88` 的 `（token` 契约词条 | 测试文件里的查询语法示例被当成 UI 文案扫描；DELIVERY §6.2/§7.4/§9.4 记的「warn 0」已不成立 | 术语门禁扫描范围排除 `*.test.ts`，或在契约词条上加豁免；然后把 `--strict` 重新纳入基线 | 高 |
| R09-004 | P1 | 整齐 / 可诊断 | `ops/checks/routes.json` 落后于 `web/src/routes.ts`，但 `route-audit.mjs` 只打印警告仍 exit 0 | `evidence/.../route-audit.out` 警告行；`evidence/.../routes-json-stale.diff`（重新生成后与 HEAD 的差异：`/upstreams/:id` 缺 `permission: upstreams:read`，`/audits` 标题「审计」→「审计日志」） | `routes.json` 最后生成于 `0d96c84`，此后 `web/src/routes.ts` 又改了 4 次（`2d44861`/`e5ecfa2`/`ba5d8c9` 等）；门禁把「清单过期」当警告 | 把 routes.json 纳入 `gen_ts --check` 同级的「过期即失败」检查，或在 `route-audit` 里对 routes.json 新鲜度硬失败 | 高（差异已实测并留证） |
| R09-005 | P1 | 稳定 / 性能 | 类型与格式检查完全不在门禁里：`mypy src` 136 errors / 25 files；`ruff format --check` 129/223 文件会被改写；`prettier --check` 228 个文件不合规 | `evidence/.../mypy.out`（`Found 136 errors in 25 files (checked 109 source files)`）、`ruff-format.out`、`prettier-check.out` | `api/pyproject.toml` 配了 `[tool.mypy]` 但从未在 CI/脚本里跑；ruff/prettier 只配了规则没跑过全仓格式化 | 先把 mypy 提到「零新增错误」棘轮（136 条存量记基线），再单开一票做格式化（一次 228 文件重排 + 单独 PR） | 高 |
| R09-006 | P2 | 整齐 | README「设计要点」第一节仍写「**寻址**：Vendor（厂商）→ Upstream…」；同节「健康」条目仍写「用户平台只做人工 Ban / Cooldown」 | `README.md:261`、`README.md:268`；GLOSSARY §1 明写厂商域已整体退役（ADR-030）、§3 明写「封禁 Ban」已废（2026-11-19 用户裁定） | README 写于 W7 之前，W7 t14 只更新了 GLOSSARY/DELIVERY/ACCEPTANCE，没回改 README | 按 GLOSSARY §1/§3 改写 README 两行：`Upstream（上游渠道）→ …`、可用性只写「关闭 / 冷却」 | 高 |
| R09-007 | P2 | 整齐 | `docs/DELIVERY.md` §10.4 后端门禁一栏是占位符 `__PYTEST__`；同文件 §1/§9.4 记「pytest 1026 passed」「OpenAPI 98 路径 / 130 操作」 | `docs/DELIVERY.md:339`、`:13`、`:295`、`:297`；实测 `pytest --collect-only -q` 合计 **1072** 用例；用 `ops/contract/gen_ts.py` 同一 `_openapi_spec()` 实测 **101 路径 / 133 操作 / 95 schemas** | 数字随 W9 新端点（test-results、auto_generated 等）更新，但文档头部基线没回填；`__PYTEST__` 是模板残留 | 按 GLOSSARY §1.1「种子计数口径以 api-contract §6 为准」的同一原则，规定「接口面/用例数以 `gen_ts --check` + `pytest --collect-only` 为准」，并把 DELIVERY §1 的数字改成实测值或直接引用生成命令 | 高 |
| R09-008 | P2 | 整齐 | 5 条奠基 ADR 的状态仍是「建议 · 待评审」：ADR-001（基座网关选型）、ADR-002（三层命名）、ADR-003（路由）、ADR-005（用量账本）、ADR-006（分层规范） | `docs/DECISIONS.md:5,25,45,115,131`；对照 ADR-007~ADR-030 全部标「已定（日期 + 裁定来源）」 | ADR-004 当初被评审 #8 修订时顺手改成「已定」，其余 5 条没人回头改 | 统一把这 5 条改成「已定（<日期> 架构评审 #8；本票未改决议，只回填状态）」，与 ADR-004 的处理一致 | 高 |
| R09-009 | P2 | 整齐 | 被后续 ADR 推翻的条目没有任何「已被取代」标注：ADR-014（简化 llm 模式）被 ADR-024 推翻、ADR-016（41 权限键、/bills 重定向）被 ADR-019/023 推翻、ADR-018（导航表含账单/管理员/上游管理）被 ADR-023 推翻 | `docs/DECISIONS.md:277-300`（ADR-014 正文仍是「routing 四选一」简化模式矩阵）、`:339-348`（ADR-016 仍写 41 键、admin/agent/user）、`:358-370`（ADR-018 导航表）；推翻记录只写在 ADR-019/023/024 自己的状态行里 | ADR 文档只有「状态」字段，没有「取代关系」字段；ADR-004 是唯一在标题里加了「（部分被 ADR-027 修订）」的先例 | 给 DECISIONS.md 的每条 ADR 加一行「取代关系：ADR-0xx（YYYY-MM-DD）」，或在标题后追加「（已被 ADR-0xx 取代）」——沿用 ADR-004 的先例 | 高 |
| R09-010 | P2 | 整齐 | `docs/plans/` 18 份计划中 10 份 W4 票文件（`w4-a1`…`w4-i`）**没有**「历史/已归档」横幅；另 3 份的状态行与实际进度不符 | `docs/plans/w4-a1-table-shell.md` 等 10 份首行仍是「交底文件：本文件落地实现…」；`docs/plans/w7-ui-refinement.md:3`「等待实施启动」（W7 已完成，见 DELIVERY §9）、`docs/plans/w8-ui-semantics.md:3`「已确认，待排期」（W8 七票已合入，DELIVERY §10）、`docs/plans/architecture-deepening.md:3`「已确认，待实施」（同文件有 20 个 `[x]`） | 每期开工时新写一份票文件，收口时没有回头加历史标记（对比 `docs/plans/m5-a-trace-backend.md` 有「已被 ADR-028 取代」横幅） | 给 `docs/plans/` 建立约定：每份文件首行必须有「状态：现行 / 已归档（<期>）」；把 10 份 W4 票一次性加归档横幅 | 高 |
| R09-011 | P2 | 整齐 | 后端 6 个大文件各混 5–8 种职责 | `api/src/l05_service/aggregates.py` 1355 行（时区解析/汇率/口径/概览/延迟/趋势/时间序列/热力/分流投影）、`api/src/l05_service/upstream_ops.py` 1066 行（密钥 CRUD/密钥测试/模型拉取/协议自动探测/探测/导入/删上游/批量）、`api/src/l05_service/availability.py` 1066 行（规则 CRUD/互斥/投影/legacy 迁移/校验/视图）、`api/src/l06_api/routers_models.py` 895、`api/src/l06_api/schemas.py` 865（70+ 个 pydantic 模型横跨 8 个域）、`api/src/l05_service/models_dev.py` 865、`api/src/l05_service/usage_ingest.py` 708 | 按「文件 = 用例」而非「文件 = 域」组织；`schemas.py` 尤其平铺了整个系统的请求/响应模型 | 按域切分：`aggregates.py` → `aggregates/{stats,latency,trend,heatmap,flow}.py`；`upstream_ops.py` → `upstream_keys.py` / `model_discovery.py` / `api_style_detection.py`；`schemas.py` → `schemas/{upstreams,models,users,keys,billing,pricing,settings,policies,logs}.py`；`availability.py` → `availability/{rules,cooldown,projection}.py` | 中（切分点建议基于上述函数分组，未逐行验证耦合度） |
| R09-012 | P2 | 整齐 | 前端孤儿文件：`web/src/components/ui/time-range-picker.tsx` 301 行，全仓 0 引用；它用的是另一套时间原语 `web/src/lib/time-range.ts`（只被 `log-detail-drawer.tsx`、`quick-start.tsx` 各引 1 个函数） | `evidence/.../web-orphans.txt`；`grep -rn "ui/time-range-picker" web/src` 无命中；现行时间选择器是 `web/src/components/time-range-picker/`（index.ts + 306 行 + window.ts + window.test.ts） | W8 t02 重做时间选择器时新建了 `components/time-range-picker/`，旧的 `ui/time-range-picker.tsx` 没删 | 删除该文件；`lib/time-range.ts` 保留（仍被用）但把它的两个函数（`formatIntervalDateTime`、`IntervalTimezone`）并入 `components/time-range-picker/window.ts` 或改名去歧义 | 高 |
| R09-013 | P2 | 整齐 | 两套成员编排 UI 并存：`MemberChipFlow`（460 行，整页 `/models/public/:id` 用）与 `MemberEditor`（114 行，列表页 `/models` 新建弹窗用），交互模型不同（前者表格+候选 chip，后者下拉+行内输入） | `web/src/components/models/member-chip-flow.tsx` ← `public-model-page.tsx:9`；`web/src/components/models/member-editor.tsx` ← `web/src/pages/models.tsx:12`；GLOSSARY §1.1 只描述了「成员编排 = 表格」一种形态 | W5 t14 建 chip 流、W7 t05 改表格，但列表页的紧凑编辑器保留了下来，两边没有共享成员编辑原语 | 把 `MemberEditor` 收敛成 `MemberChipFlow` 的一个「紧凑模式」，或明确把两者定位为「列表页快速编辑 / 整页完整编辑」并在 GLOSSARY 补一句 | 中（两个入口是否都必要需产品判断） |
| R09-014 | P2 | 整齐 / 性能 | 4 个运行时依赖全仓 0 import：`react-hook-form`、`@radix-ui/react-avatar`、`@radix-ui/react-progress`、`@radix-ui/react-scroll-area` | 逐依赖扫描（`grep` import 形态）见 §3.4；`web/package.json:18-52` | 依赖随组件库模板一次性引入，之后组件换成自研或换用别的 radix 包但依赖没删 | 从 `dependencies` 移除这 4 项（`devDependencies` 的 `@types/*`、`eslint`、`prettier`、`playwright-core`、`tailwindcss`、`tw-animate-css` 经核对都有真实消费点：`index.css:1,3` 用 tailwind/tw-animate、`ops/checks/lib/*.mjs` 用 playwright-core） | 高 |
| R09-015 | P2 | 整齐 | 两套图表库并存：`recharts`（仅 `components/dashboard/trend-panel.tsx:12`）与 `echarts`（`components/dashboard/flow-chart.tsx:3`）；`chart-theme.ts:46` 注释明说两边都在用 | `web/package.json:44,50`；`check-bundle` 报 echarts 独立 chunk 148.2 KB | 看板重构分两批做，桑基图需要 echarts 的 Sankey，趋势图沿用 recharts | 短期：在 `chart-theme.ts` 注释与 `docs/DESIGN-AUDIT.md` 记「趋势=recharts / 桑基=echarts」为既定分工；中期：桑基图可评估用 recharts 替换，消掉 148 KB 依赖与两套主题适配 | 中 |
| R09-016 | P2 | 整齐 | 仓库根与 `api/` 下 12 个杂物目录，其中 6 个未被 gitignore | 逐项 `git check-ignore` 结果见 §3.6 杂物清单 | 遗留的 `tempfile.mkdtemp(dir=".")` 产物（`api/ag-cfg-*`、`api/relay-cfg-*`、`api/pytest-tmp-*`，均为 0 字节空目录）没人清；`%SystemDrive%/` 是 Windows 上把 cmd 风格 `%SystemDrive%` 写进非 cmd 脚本后的字面量目录（内含 `ProgramData/Microsoft/Windows/Caches`） | ① 删掉 12 个空目录；② `.gitignore` 补 `api/ag-cfg-*/`、`api/relay-cfg-*/`、`api/pytest-tmp-*/`、`%SystemDrive%/`；③ 更根本的：让测试临时目录一律落到系统 temp 而不是 cwd（`api/tests/conftest.py:230` 已为部分用例做了进程隔离） | 高 |
| R09-017 | P2 | 整齐 | `.gitignore` 385 行 / 7988 B，约 85% 是官方模板样板（GitPython/PyInstaller/Django/Flask/Scrapy/Sphinx/Jupyter/pipenv/poetry/pdm/pixi/Celery/Redis/RabbitMQ/ActiveMQ/SageMath/Cython/PyCharm/Abstra/VSCode/Streamlit/Grunt/Bower/node-waf/nyc/Microbundle/Yarn/parcel/Next.js/Nuxt/Gatsby/vuepress/Serverless/FuseBox/DynamoDB/TernJS/Marimo…），且有重复规则 | `/.gitignore:1-338` 为模板段、`:339-385` 为 slipstream 段；重复：`.env`×3（154/295/340）、`.cache`×3（46/299/331）、`dist`×3（14/306/358）、`*.tsbuildinfo`×2（271/359）、`*.log`×2（61/226） | 直接沿用 GitHub Python 模板后没裁剪 | 重写 `.gitignore` 为 ~60 行：Python（仅 `__pycache__/`、`*.py[cod]`、`.venv/`、`.pytest_cache/`、`.mypy_cache/`、`.ruff_cache/`、`*.egg-info/`）、Node（`node_modules/`、`dist/`、`*.tsbuildinfo`）、运行时（`api/.data_store/`、`.env`、`*.log`、`*.db`）、本地目录（`ops/checks/.logs/`、`*/.scratch/`、`api/ag-cfg-*/` 等）、例外白名单 | 高 |
| R09-018 | P2 | 整齐 / 性能 | `.env.example` 与实际配置项不对齐：8 个 `Settings` 字段没有对应样例，且 `SLIPSTREAM_MODELS_DEV_TIMEOUT_SECONDS` 写 30、代码默认 60 | `.env.example:44` 写 `=30`；`api/src/l01_core/settings.py` `models_dev_timeout_seconds: int = 60`；缺样例的字段：`data_plane_adapter`、`data_plane_base_url`、`web_dist_dir`、`login_rate_limit_attempts`、`login_rate_limit_window_seconds`、`client_key_prefix`、`client_key_length`、`report_currency`、`bucket_micro_per_token` | `.env.example` 从没跟 `settings.py` 同步过 | 把 `.env.example` 改成从 `Settings` 字段自动生成（一个小脚本 + `--check` 门禁），至少先修 timeout 数字与补 `SLIPSTREAM_DATA_PLANE_BASE_URL` / `SLIPSTREAM_WEB_DIST_DIR`（Docker 部署要用） | 高 |
| R09-019 | P2 | 整齐 | 三处文档的 seed 计数互不一致：`README.md:93` 写「公开模型 24（16 自动 + 8 手建）/ 目标 32 / 审计 **64**」；`docs/DELIVERY.md:45` 写「**8** 公开模型（6 failover + 2 weighted）/ **16** 目标 / 审计 61」；`docs/api-contract.md` §6 写「24 公开模型（16 自动 + 8 手建）/ 32 目标 / 61 审计」 | GLOSSARY §1.1 明确「种子计数口径以 `api-contract §6` 为准，DELIVERY 只引用不复写」——DELIVERY §2 正好违反了这条例外（自己复写了一套数）；README 的审计 64 已被 W7 t14 更正为 61（DELIVERY §9.3 明写「较 W6 口径的 64 条少 3」） | 各文档各自复写数字，README 抄了 W6 的旧值 | 以 api-contract §6 为唯一来源：README 改为引用「见 api-contract §6」，DELIVERY §2 的种子规模整段改为引用 | 高 |
| R09-020 | P2 | 整齐 / 性能 | 11.4 MB 的 `ops/experiments/ag-lab/evidence/mock.jsonl` 入库（历史里还有一版 11.3 MB，合计 22.7 MB，占整个 pack 7.05 MiB 的绝大部分） | `git ls-files -s ops/experiments/ag-lab/evidence/mock.jsonl` → blob `92a11830…`，size 11392390；`git rev-list --objects --all` 里最大 blob 前两位就是它的两个版本 | 实验原始证据未设体积上限 | 该文件已由 `ops/experiments/ag-lab/evidence/*.md` 摘要化记录；改为 `git rm --cached` + 加 ignore，或压缩后入库；`ag-lab/evidence/` 共 166 个入库文件，建议整体转 LFS/归档包 | 高 |
| R09-021 | P2 | 整齐 | 44 条 w5–w9 票分支未清理，远端只有 `main` 与 `w8/docker-deploy`；仓库外还有 4 个 worktree；`git tag` 为 0 | `git branch -a` 57 行（本地 54 + 远端 ref 3）；`git worktree list` 5 条（`w6-worktrees/integration`、`w7-worktrees/integration`、`w8-worktrees/deploy`、`w8-worktrees/integration`）；`git tag -l` 空 | 每期每票开一条分支，合入 `wN/integration` 后未删；版本号靠 `api/pyproject.toml` / `web/package.json` / `status_notice.py` 三处手改，没有 tag | ① 已合入 `main` 的票分支删掉；② 定版本策略：release 前打 `v0.x.y` tag，版本号只留 `pyproject.toml` 一处（`status_notice.py:31` 的 `CONTROL_PLANE_VERSION` 与 `web/package.json` 由 pin 测试同步，现状可接受）；③ worktree 收编到 `.worktrees/` 并登记 | 中（worktree 是否仍被其他研究票使用需 Lead 确认） |
| R09-022 | P2 | 整齐 | `docs/AUDIT-WEB.md` 没有历史横幅，正文仍描述「web/src 全部 24 条路由（18 落地页 + 5 占位页 + 404）」（现行 27 路由 / 19 页面模块 / 15 导航） | `docs/AUDIT-WEB.md:3-5`；术语门禁把它列入 `ARCHIVED_DOCS`（`ops/checks/terminology_audit.mjs:550`）但文件本身没标 | 早期审计快照未加标记（对比 `docs/PLAN.md:3`、`docs/FRONTEND-PLAN.md:6`、`docs/FEATURE-PARITY.md:3` 都有历史横幅） | 首行加「历史快照（2026-11-17，W1 波次）」；同时把 §6 的「本仓前端没有测试运行器」说法修正（见 R09-026） | 高 |
| R09-023 | P2 | 整齐 / 上手 | 缺 5 类文档：`CONTRIBUTING.md`（README §贡献 只能写「当前无 CONTRIBUTING.md，约定如下」）、`SECURITY.md`（README:307 留着 `TODO(human)`）、顶层 CHANGELOG（只有 `CHANGELOG-phase2/phase4`，W5–W9 无 changelog）、新人架构导览、排障手册（README 的「环境排错」只覆盖 4 条安装期问题） | `README.md:300-307`；`docs/` 下 51 个文件无索引页（`docs/agents/domain.md` 只讲工程技能怎么读文档） | 文档按「期」长出来后没有归口 | 见 §「目标形态」的文档体系图：新增 `CONTRIBUTING.md` / `SECURITY.md` / `docs/ARCHITECTURE.md`（新人导览）/ `docs/RUNBOOK.md`（排障）/ `CHANGELOG.md`（顶层，按期追加） | 高 |
| R09-024 | P3 | 整齐 | 术语命名残留：`MemberChipFlow` / `member-chip-flow.tsx` / `data-slot="member-chip-flow"` 描述的是已被 W7 t05 改成表格的「成员编排」；GLOSSARY §1.1 明写「不是 W5/W6 的『成员也是 chip』分层 chip 流」 | `web/src/components/models/member-chip-flow.tsx:56,237,304`；`public-model-page.tsx:9,31` 仍称「整页 chip 流」；组件内部 `data-slot="member-table"` 已是对的 | 改交互形态时没改名 | 改名 `MemberTableFlow` / `member-table-flow.tsx` / `data-slot="member-table-flow"`，同步 `public-model-page.tsx` 注释 | 高 |
| R09-025 | P3 | 整齐 | `api/src/l05_service/models_dev.py` 沿用 vendor 字样：`_vendor_basename`、`_vendor_prefix`、`_normalize_provider`（9 处命中） | `models_dev.py:260,265,271,288,349,355,363` | 这些 vendor 指的是 models.dev 目录里模型名的供应商前缀（如 `minimaxai/minimax-m3.1-flash`），与已退役的「厂商」领域实体不是一回事，但同名 | 保留实现，改名为 `_source_prefix` / `_source_basename` / `_provider_prefix` 并在模块头注明「此处 vendor 指 models.dev 目录的供应商前缀，与已退役的厂商域无关」 | 高（语义已核实，非领域违规） |
| R09-026 | P3 | 整齐 | `web/scripts/check-ui-foundation.mjs:5` 与 `:1313` 的注释仍写「本仓前端没有测试运行器（package.json 无 vitest/jest）」，但 `web/package.json:72` 有 `vitest: ^5.1.1`、`:13` 有 `"test": "vitest run"`，且 `web/src` 下有 23 个 `*.test.ts` | `web/scripts/check-ui-foundation.mjs:5,1313`；`find web/src -name '*.test.ts*'` → 23 个 | W8 引入 vitest 时没回头改这两个脚本头注释 | 改注释为「本仓前端有 vitest（仅纯 TS 模块，无 jsdom）；浏览器交互仍由 Playwright 脚本承担」 | 高 |
| R09-027 | P3 | 整齐 | `docs/DELIVERY.md` §5「范围外 / 后续」4 条里至少 2 条已完成（①「接真实基座网关」、③「趋势窗口化」） | `docs/DELIVERY.md:78-83`；① 已由 W9「模型测试走基座网关」完成（§10.1）、③ 已由三期 W2 完成（§6.1） | 交付段的历史条目只增不减 | 每期收口时清一遍 §5，或把 §5 改成「本期未做」并随期滚动 | 高 |
| R09-028 | P3 | 整齐 | `ops/README.md` 描述了不存在的 `ops/shots/` 目录，且没列 11 个现行门禁脚本（`import_lint.py`、`edge_fx_scope.py`、`dashboard_date_guard.mjs`、`check-ui-foundation.mjs`、`check-semantic-dirty.mjs`、`check-flow-mock.mjs`、`check-dashboard-date-guard.mjs`、`check-bundle.mjs`、`routes-json.mjs`、`responsive_matrix.mjs`、`w6_acceptance.mjs`、`acceptance/w7_*.mjs`×10） | `ops/README.md:12-16`（`shots/` 行）、`:22-34`（常用命令 6 条） | README 是二期写的，脚本集逐期增长没回头更新 | 重写 ops/README 为门禁清单表（脚本 / 检查什么 / 依赖 / 耗时 / 是否在 CI），并删 `shots/` 行 | 高 |

### 说明：本票未发现 P0

按研究约定 §2 的定义，P0 = 数据错误或丢失、安全漏洞、核心功能不可用、错误计费或错误下发。本票审的是结构与文档一致性，未触及运行时基座网关；唯二接近 P0 的候选（R09-001 报表时间窗断言、R09-002 汇率边界脚本）经查证均为**断言/脚本腐坏**而非产品缺陷（产品侧时间窗与汇率逻辑不在本票范围，且 R09-001 的断言字面量已与实现对不上，可判定是门禁陈旧），故定为 P1。

## 专项测量

### 3.1 后端层规模

| 层 | 文件数 | 行数 | 说明 |
|---|---|---|---|
| `api/src/l01_core` | 8 | 385 | 配置/错误/时间/ID |
| `api/src/l02_domain` | 5 | 1453 | 领域模型 + GatewayIR + 校验 |
| `api/src/l03_adapters` | 20 | 4557 | SPI + agentgateway 驱动 + mock/fake |
| `api/src/l04_repo` | 4 | 948 | ORM + base |
| `api/src/l05_service` | 32 | 11867 | 业务服务（最大层） |
| `api/src/l06_api` | 30 | 6989 | FastAPI 路由 + schemas |
| `api/src/l07_jobs` | 9 | 754 | 进程内定时任务 |
| **合计** | **109** | **27000** | `api/src` 物理行（含空行/注释） |
| `api/tests` | 114 | 26721 | unit 38 文件 / integration 65 / contract 7（另 fixtures 目录 4 项） |

测试规模：`pytest --collect-only -q` 合计 **1072 个用例**（exit 0，2833 ms）。

分层铁律：`python ops/checks/import_lint.py` → **findings 0 / boundary clean / exit 0**（540 ms）。零 import 泄漏。

后端模块图干净：`api/src` 109 个模块**零个**零引用模块（AST 扫描 `api/src` + `api/tests` + `api/scripts` + `ops/`，仅 3 个空 `__init__.py` 命中，属正常）。证据 `evidence/.../py-orphans.txt`。

### 3.2 大文件表

| 文件 | 行数 | 混入的职责数 | 主要职责 |
|---|---|---|---|
| `api/src/l05_service/aggregates.py` | 1355 | 8 | 报表时区 / 汇率快照 / 区间解析 / 概览统计 / 延迟分位 / 日趋势 / 时间序列 / 热力图 / 分流投影 |
| `api/src/l05_service/upstream_ops.py` | 1066 | 7 | 上游密钥 CRUD / 逐把密钥测试 / 模型拉取 / 接口风格自动探测 / 模型探测 / 模型导入 / 上游删除与批量 |
| `api/src/l05_service/availability.py` | 1066 | 6 | 规则 CRUD / 冷却互斥 / 投影同步 / legacy 冷却迁移 / 负载校验 / 行视图 |
| `api/src/l06_api/routers_models.py` | 895 | 4 | 上游模型 CRUD+批量 / models.dev 兑入 / 公开模型 CRUD+批量 / 目标 CRUD+批量 |
| `api/src/l06_api/schemas.py` | 865 | 9 | 9 个域的 pydantic 请求/响应模型平铺在一个文件 |
| `api/src/l05_service/models_dev.py` | 865 | 5 | 快照拉取/解析 / 匹配 / 参数合并 / 价格换算 / 兑入 |
| `api/src/l05_service/usage_ingest.py` | 708 | 5 | 用量摄取 / 成本定价 / 花费定价 / 成本日聚合 / 用户日聚合 |
| `api/src/l05_service/crud.py` | 682 | 4 | 通用 CRUD 辅助 |
| `api/src/l06_api/routers_apikeys.py` | 687 | 3 | 连接密钥签发/改密/状态/揭示/审计 |
| `api/src/l06_api/routers_ops.py` | 607 | 5 | 概览 / 模型试验 / 运行信息 / 配置版本 / 下发 |
| `api/src/l04_repo/orm.py` | 581 | 1 | ORM 声明（单职责，可接受） |

前端 >500 行文件：`web/src/lib/control-plane/memory/fixtures.ts` 1145、`web/src/pages/models.tsx` 1073、`web/src/components/transforms/transforms-editor.tsx` 1031、`web/src/components/pricing/upstream-prices.tsx` 844、`web/src/lib/control-plane/memory-adapter.ts` 810、`web/src/generated/contract.ts` 752（生成物）、`web/src/components/upstreams/keys-panel.tsx` 738、`web/src/pages/logs.tsx` 713、`web/src/lib/control-plane/http-adapter.ts` 713、`web/src/pages/playground.tsx` 708。`web/src` 合计 277 个 ts/tsx、47272 行。

前端目录规模：`pages` 19 文件 / 6979 行；`components` 147 文件 / 25280 行（其中 `ui` 41 / 4121、`models` 16 / 3430、`governance` 12 / 2318、`upstreams` 10 / 2292、`pricing` 8 / 2260、`dashboard` 11 / 2232、`users` 10 / 1526、`playground` 6 / 1809）；`lib` 106 文件 / 13247 行；`generated` 1 文件 / 752 行（生成物）。

### 3.3 重复实现与死代码表

| 类别 | 对象 | 判定 | 证据 |
|---|---|---|---|
| 疑似重复（工单点名的） | `l05_service/status_notice.py`（6352 B）与 `l07_jobs/status_notice.py`（7893 B） | **不是重复**：前者是通知存储（`apply_check_result`/`read_status`），后者是每日任务（`run_status_check`/`make_status_check_job`），后者 import 前者。分层正确 | `diff` 显示两者内容完全不同；`l07_jobs/status_notice.py:31` `from l05_service.status_notice import CONTROL_PLANE_VERSION, apply_check_result` |
| 疑似重复（工单点名的） | `l03_adapters/mock.py`（166 行）与 `fake.py`（354 行） | **确有两套内存适配器**，职责有别但重叠：mock = 契约/开发用参考驱动，fake = 系统流与边界用例驱动。两者都实现同一 SPI、都被 `registry.py` 注册（`registry.py:29,34`）、都被测试引用（mock 被 `test_mock_adapter.py`/`test_render_multikey_golden.py`，fake 被 `test_spi_ports.py`/`test_dataplane_contract.py` 等） | 二者共同使 `test_adapter_deployment.py:57,60` 需要同时断言两个类型 |
| 前端孤儿文件 | `web/src/components/ui/time-range-picker.tsx`（301 行） | **死代码**：全仓 0 引用（`web-orphans.txt`） | `evidence/.../web-orphans.txt` |
| 前端孤儿文件 | `web/src/lib/control-plane/test-helpers.ts` | 非死代码，仅被 `memory-logs.test.ts:4` 引用 | 同上 |
| 前端入口文件 | `web/src/main.tsx` | 非死代码，`web/index.html:27` 引用 | 同上 |
| 后端死模块 | — | **无**：109 个模块零引用数为 0 | `evidence/.../py-orphans.txt` |
| TODO / FIXME / HACK / XXX | 全仓（排除 node_modules/.venv/dist/.scratch） | **仅 1 处**：`README.md:307` `TODO(human)`（补 SECURITY.md 与联系渠道）；`api/src` 与 `web/src` **零处** | `grep -rnE "TODO\|FIXME\|HACK\|XXX"` 全仓扫描 |
| 被注释掉的代码 | — | 未发现成块注释代码；`web/src` 的 `console.*` 仅 1 处（`components/data-table.tsx:260` 的 `console.warn`，注释明确说明是首命中提醒），其余 5 处命中是测试里的域名 `console.example.com` | — |
| `as any` / `: any` | `web/src` | **0 处** | `grep -rn "as any" web/src` → 0 |
| 命名残留 | `MemberChipFlow` / `data-slot="member-chip-flow"` | 与 GLOSSARY §1.1 冲突 | R09-024 |
| 命名残留 | `models_dev.py` 的 `vendor` 系列函数 | 与已退役厂商域同名（但语义是 models.dev 目录前缀） | R09-025 |

### 3.4 前端依赖核对（`package.json` 逐个 import 扫描）

| 依赖 | import 次数 | 判定 |
|---|---|---|
| `react-hook-form` | 0 | **无用**，可删 |
| `@radix-ui/react-avatar` | 0 | **无用**，可删 |
| `@radix-ui/react-progress` | 0 | **无用**，可删 |
| `@radix-ui/react-scroll-area` | 0 | **无用**，可删 |
| `@types/node` / `@types/react` / `@types/react-dom` | 0 | 合理（TS 类型包，隐式消费） |
| `eslint` / `prettier` / `tailwindcss` / `tw-animate-css` | 0 | 合理（CLI / `index.css:1,3` / `vite.config.ts`） |
| `playwright-core` | 0（`web/src` 内） | 合理（`ops/checks/lib/*.mjs` 消费） |
| `recharts` | 1（`dashboard/trend-panel.tsx`） | 在用但与 `echarts` 并存，见 R09-015 |
| `echarts` | 4 | 在用（桑基图，独立 chunk 148.2 KB） |
| 其余 29 个运行时依赖 | ≥1 | 在用 |

### 3.5 文档漂移表（本票最重要产出）

| # | 文件 | 位置 | 现状 | 应以什么为准 |
|---|---|---|---|---|
| D-01 | `README.md` | :261 「设计要点」寻址 | 「**寻址**：Vendor（厂商）→ Upstream（上游，连接地址 + 协议风格 + 最多 20 把平权密钥）→ UpstreamModel…」 | GLOSSARY §1 + ADR-030：厂商域整体退役，第一层只有 Upstream；`docs/DECISIONS.md:37-38` 同口径 |
| D-02 | `README.md` | :268 「健康」 | 「用户平台只做人工 Ban / Cooldown（ADR-006）」 | GLOSSARY §3：「封禁 Ban」已废（2026-11-19 用户裁定），措施只有「关闭 / 冷却」；引用应是 ADR-025/027 |
| D-03 | `README.md` | :93 seed 输出 | 「审计 64」 | `docs/api-contract.md` §6 = 61（DELIVERY §9.3 明写「较 W6 口径的 64 条少 3」） |
| D-04 | `README.md` | :225 验证 | 「五期基线 836 passed / 18 warnings」 | 实测 1072 用例（`pytest --collect-only -q`）；现行基线应引用 DELIVERY 最新段或直接给命令 |
| D-05 | `README.md` | :286 文档表 | 「`docs/DECISIONS.md` ADR-001 至 ADR-028」 | 实际到 ADR-030（`docs/DECISIONS.md:548`）；DELIVERY §1 :21 已写对 |
| D-06 | `README.md` | :273 vs :290 | P0 实验结论写「E1 至 E17」，文档表写「E1 至 E20」 | `docs/experiments/P0-RESULTS.md` 实际到 E20（DELIVERY §1 :20 写「E1~E20」） |
| D-07 | `README.md` | :48 管理台能力 | 「成员 chip」 | GLOSSARY §1.1：W7 t05 起已选成员是**表格**，chip 只用于右栏候选 |
| D-08 | `README.md` | :283-298 文档表 | 只列 13 条，漏 `docs/AUDIT-WEB.md`、`docs/FEATURE-PARITY.md`、`docs/FRONTEND-PLAN.md`、`docs/SYSTEM-BOUNDARY.md`、`docs/plans/*`、`docs/research/phase2/*`、`docs/agents/*` | `find docs -type f` → 51 个文件；需要一张 docs 索引页 |
| D-09 | `README.md` | :307 贡献 | 「`TODO(human)`：补充 SECURITY.md 与联系渠道」 | 见 R09-023 |
| D-10 | `docs/DELIVERY.md` | :339 §10.4 | 「后端：__PYTEST__；`ruff check src tests` EXIT 0」 | 模板占位符未填；应为实测数字 |
| D-11 | `docs/DELIVERY.md` | :13 §1 表格 | 「pytest **1026 passed / 8 skipped**」「OpenAPI 实测 **98 条路径 / 130 个操作**」 | 实测 1072 用例；OpenAPI 实测 **101 路径 / 133 操作**（用 `ops/contract/gen_ts.py` 的 `_openapi_spec()` 同一路径取数） |
| D-12 | `ops/checks/routes.json` | 整文件 | 生成于 `0d96c84`，之后 `web/src/routes.ts` 改了 4 次；重新生成后有 3 行差异（`/upstreams/:id` 缺 `permission: upstreams:read`，`/audits` 标题「审计」→「审计日志」） | `web/src/routes.ts`（GLOSSARY §8 声明的唯一清单来源） |
| D-13 | `docs/DELIVERY.md` | :45 §2 演示数据规模 | 「**8 公开模型**（6 failover + 2 weighted）/ **16 目标**」 | `docs/api-contract.md` §6：「24 公开模型（16 自动 + 8 手建）/ 32 目标」——且 GLOSSARY §1.1 规定 DELIVERY「只引用不复写」 |
| D-14 | `docs/DELIVERY.md` | :5 状态段 | 「…均未 push」 | 远端实际只有 `main` 与 `w8/docker-deploy`（`git branch -a`）；该句对 W5–W7 仍成立，但缺 W8/W9 的 push 状态，且掩盖了 44 条票分支未清理的事实 |
| D-15 | `docs/DELIVERY.md` | :78-83 §5 范围外 | ①「接真实基座网关」、③「趋势窗口化」均已完成 | §6.1（W2 看板）、§10.1（W9 模型测试走基座网关） |
| D-16 | `docs/DELIVERY.md` | :340 §10.4 | 「check-dashboard-date-guard 8/8」「terminology_audit PASS（error 0）」 | 实测该脚本共 9 项、现为 8/9（exit 1）；`--strict` 亦 exit 1 |
| D-17 | `docs/DECISIONS.md` | :5,25,45,115,131 | ADR-001/002/003/005/006 状态「建议 · 待评审」 | 同文件 ADR-007~030 全部「已定（日期 + 来源）」；ADR-004 已按评审 #8 改过 |
| D-18 | `docs/DECISIONS.md` | :277(ADR-014) / :339(ADR-016) / :358(ADR-018) | 无任何「已被取代」标注；正文仍写 41 权限键、admin/agent/user 三角色、导航含账单/管理员、简化 llm 模式四选一 | ADR-019/023/024（推翻记录只写在后者自己的状态行） |
| D-19 | `docs/plans/*.md` | 10 份 W4 票首行 | 无「历史/已归档」横幅 | `docs/plans/m5-a-trace-backend.md:3` 的先例（「已被 ADR-028 取代…保留为历史设计记录」） |
| D-20 | `docs/plans/w7-ui-refinement.md` / `w8-ui-semantics.md` / `architecture-deepening.md` | 各 :3 | 「等待实施启动」/「已确认，待排期」/「已确认，待实施」（后者同文件有 20 个 `[x]`） | DELIVERY §9（W7 已收口）、§10（W8 七票已合入）、同文件勾选框 |
| D-21 | `docs/AUDIT-WEB.md` | :4-5 | 「web/src 全部 24 条路由（18 落地页 + 5 占位页 + 404）」 | route-audit 实测 27 路由 / 19 页面模块 / 15 导航 |
| D-22 | `docs/AUDIT-WEB.md` | :73 | 「console.log / `: any` / as any / TODO 全 0 ✓」 | 现状仍成立（`web/src` console 1 处为有意 warn、as any 0、TODO 0），但缺少「无测试运行器」前提的修正（见 R09-026） |
| D-23 | `docs/api-contract.md` | 标题 + :11 基线 | 标题「（六期现行稿）」，基线写「w7/t14-docs-gates … OpenAPI 98 路径 / 130 操作」 | 标题应是「七期/九期现行稿」；路径/操作实测 101/133 |
| D-24 | `docs/DELIVERY.md` | :16-17 | 「上游管理 + 上游详情」「配置（上游管理/模型管理/价目管理）」 | GLOSSARY §1/§8：UI 全站写「**上游渠道**」，简称「上游」；单独「渠道」也禁 |
| D-25 | `docs/ops/README.md` | :16 | 列出 `ops/shots/`「本地截图占位目录」 | 该目录不存在（`ls -d ops/shots` → No such file or directory） |
| D-26 | `ops/README.md` | :22-34 | 常用命令只列 6 条 | 实际可执行检查 16 个（见 §3.7），README 缺 11 个脚本说明 |
| D-27 | `.env.example` | :44 | `SLIPSTREAM_MODELS_DEV_TIMEOUT_SECONDS=30` | `api/src/l01_core/settings.py` `models_dev_timeout_seconds: int = 60` |
| D-28 | `.env.example` | 整体 | 缺 `data_plane_adapter` / `data_plane_base_url` / `web_dist_dir` / `login_rate_limit_*` / `client_key_*` / `report_currency` / `bucket_micro_per_token` | `Settings` 字段清单 |
| D-29 | `docs/GLOSSARY.md` | :28 | 「种子计数口径…以 `api-contract §6` 为准，DELIVERY 只引用不复写」 | 该规则与 D-13 冲突（DELIVERY 复写了一套旧数）——规则本身是对的，执行没跟上 |
| D-30 | `docs/agents/domain.md` | :9 | 列出 `docs/contracts/{adapter-spi,ir-and-rendering,transforms-compiler}.md` | 三个文件都存在（另有一个未列的 `docs/contracts/billing.md`，而术语门禁把 billing.md 列为现行文档） |

### 3.6 杂物清单

| 路径 | 内容 | 是不是 git 忽略 | 来源推断 | 处理建议 |
|---|---|---|---|---|
| `%SystemDrive%/`（仓库根） | 空目录树 `ProgramData/Microsoft/Windows/Caches` | **否** | Windows 上把 cmd 风格 `%SystemDrive%` 写进非 cmd 脚本/环境变量后留下的字面量目录 | 删；`.gitignore` 加 `/%SystemDrive%/` |
| `tmpdvbcyxyp/`（仓库根） | 空 | **否** | 一次性临时目录（`mkdtemp` 尾巴） | 删；`.gitignore` 加 `/tmp*/` |
| `api/ag-cfg-{6 个}` | 空 | **否** | 2026-11-23 01:41–01:54，隔离实例的 agentgateway 配置临时目录 | 删；`.gitignore` 加 `api/ag-cfg-*/` |
| `api/relay-cfg-90qz4iyq/` | 空 | **否** | 同上（relay 侧） | 删；`.gitignore` 加 `api/relay-cfg-*/` |
| `api/pytest-tmp-w4i/`、`api/pytest-tmp-w4i-new/`、`api/.pytest-tmp-w4i/` | 空 | **否**（`.gitignore:381` 只覆盖 `api/pytest-of-*/`） | 2026-11-20，W4 分支的 pytest 临时目录 | 删；`.gitignore` 加 `api/pytest-tmp-*/` |
| `api/.scratch/` | `debug_billing.py` | 是（`.gitignore:379`） | 2026-11-23 调试脚本 | 保留忽略；内容可清 |
| `api/pytest_w6main_compare.log` | 3.5 KB | 是（`*.log`） | W6 对比日志 | 可清 |
| `note.txt` | — | 是（`.gitignore:377`） | 本地便条 | 可清 |
| `.playwright-mcp/` | console 日志 + 页面快照（2026-11-21） | 是（`.gitignore:378`） | Playwright MCP 产物 | 可清 |
| `api/.data_store/` | 运行时 DB + ag-config | 是（`.gitignore:367`） | 运行时 | **不动**（研究约定红线） |
| `ops/checks/.logs/` | 门禁报告与截图 | 是（`ops/checks/.gitignore`） | 门禁运行 | 不入库，OK |
| `ops/experiments/ag-lab/.e17-tmp/`（28 个一次性 python 脚本）、`.e15/.e18/.e19/.e20-tmp/` | 一次性探针 | 是（`.gitignore:369-374`） | 实验过程 | 不入库，OK；可考虑清本地副本 |
| `web/.scratch/` | node 编译缓存 | 是（`web/.gitignore:8`） | vite | OK |
| `web/dist/` | 构建产物 | 是（`.gitignore:358`） | vite build | OK（本次未构建） |

**`git ls-files` 异常项扫描**：无 `.log` / `.db` / `.sqlite` / `.exe` / `.zip` / `.pdf` 入库；入库的图片只有 `docs/images/readme-*.png` 6 张（正常，README 引用）。最大的入库文件是 `ops/experiments/ag-lab/evidence/mock.jsonl` 11.39 MB（见 R09-020）。

**对象库**：`git count-objects -vH` → `count: 9`（19.24 KiB 松散）、`in-pack: 5328`、`packs: 5`、`size-pack: 7.05 MiB`、`garbage: 0`。历史上最大的 blob 是 `mock.jsonl` 的两个版本（11.39 MB / 11.32 MB）。

### 3.7 门禁脚本表（本次全部实跑）

| 脚本 | 检查什么 | 本次退出码 | 耗时 | 该进 CI 的哪一步 |
|---|---|---|---|---|
| `bash ops/checks/verify_web.sh` | tsc --noEmit + eslint + 路由审计 | **0**（typecheck 8218ms / eslint 8423ms） | 17044 ms | 前端静态检查步（一次跑三件） |
| `node ops/checks/route-audit.mjs` | 路由 27 / 页面 19 / 导航 15 与 `routes.json` 比对 | 0（**有「routes.json 旧了」警告**） | 180 ms | 与 gen-ts 同级 |
| `node ops/checks/terminology_audit.mjs` | web 文案术语 + 现行 docs 破折号/产品名 | 0（error 0 · **warn 1**） | 842 ms | 文案检查步 |
| `node ops/checks/terminology_audit.mjs --strict` | 同上（warn 也算失败） | **1**（RESULT FAIL，warn 1） | ~900 ms | 应替代非 strict 版进 CI |
| `node web/scripts/check-ui-foundation.mjs` | UI 基础层契约（Vite SSR 加载真实模块） | 0（146/146） | 5123 ms | 前端检查步 |
| `node web/scripts/check-semantic-dirty.mjs` | 语义色/脏标记契约 | 0（48/48） | 2941 ms | 前端检查步 |
| `node web/scripts/check-bundle.mjs` | 包体（首包 gzip 204 KB / 80 chunk / echarts 148.2 KB 独立） | 0 | 216 ms | build 之后 |
| `node web/scripts/check-flow-mock.mjs` | 分流投影/搜索的 mock 契约 | 0（全部通过） | 194 ms | 前端检查步 |
| `node ops/checks/dashboard_date_guard.mjs` | 看板 366 天上限（浏览器探针，隔离站 3778） | **1**（8/9，`preset-7d.regression` 失败） | 33625 ms | 浏览器步 |
| `python ops/checks/edge_fx_scope.py` | 汇率缺失边界（一次性脚本） | **1**（ImportError，跑不起来） | 1025 ms | **不应进 CI**（应先移出门禁目录） |
| `python ops/contract/gen_ts.py --check` | `contract.ts` 与 OpenAPI 同步 | 0 | 1886 ms | 契约步 |
| `python ops/checks/import_lint.py` | 分层边界（ADR-029） | 0（findings 0） | 540 ms | 后端检查步 |
| `api/.venv/Scripts/python.exe -m ruff check src tests` | 静态 lint | 0（All checks passed） | 208 ms | 后端检查步 |
| `… -m ruff format --check src tests` | 格式 | **1**（129/223 会被改写） | — | 暂不进（先做一次格式化） |
| `cd web && npx prettier --check "src/**/*.{ts,tsx,css}"` | 格式 | **1**（228 个文件不合规） | 4664 ms | 暂不进（同上） |
| `cd api && .venv/Scripts/python.exe -m mypy src` | 类型 | **1**（136 errors / 25 files） | 4161 ms | 以「零新增」棘轮进 CI |
| `cd api && .venv/Scripts/python.exe -m pytest --collect-only -q` | 用例收集（只统计数） | 0（**1072** 用例） | 2833 ms | 全量 pytest 由 08 票负责 |

**浏览器类（本次只列不跑）**：`ops/checks/acceptance_browser.mjs`、`ops/checks/interaction_audit.mjs`、`ops/checks/responsive_matrix.mjs`、`ops/checks/w6_acceptance.mjs`、`ops/checks/acceptance/m4_retry_flow.mjs`、`ops/checks/acceptance/w7_*.mjs`（10 个）、`ops/checks/lib/isolated-site.mjs`（被上面复用）。

**门禁配置严格度与缺口**

- ruff：`select = ["E","F","W","I","UP","B"]`，line-length 100，`src = ["src","tests"]`，`per-file-ignores` 给 `routers_*.py` 关掉 B008。缺 `ANN`（注解）、`SIM`、`C4`、`PT`（pytest 风格）等；**缺 formatter 门禁**。
- ESLint：`tseslint.configs.recommended`（**非** `recommendedTypeChecked`/`strict`），规则只有 react-hooks/react-refresh/no-unused-vars 三条覆写。缺 `no-console`、`eqeqeq`、`no-floating-promises`（需要类型信息）。
- TypeScript：`strict: true` + `noUnusedLocals` + `noUnusedParameters` + `noFallthroughCasesInSwitch` + `noUncheckedIndexedAccess` + `verbatimModuleSyntax`——**相当严格**，是全仓最严的一档。
- Prettier：配置在 `web/.prettierrc.json`（printWidth 100），**配置正确但从未执行**。
- mypy：`python_version 3.11`、`check_untyped_defs true`、`ignore_missing_imports true`，**无严格度档位**，也从未进 CI。
- 无 CI 配置目录（无 `.github/`、无 `.gitlab-ci.yml` 等）。

### 3.8 分支与 worktree 清单

- 分支总数 **57**（`git branch -a`）：**本地 54** 条 = `main`、`w10/system-review`（当前）、`w5/integration`、`w6/integration`、`w6/preview`、`w7/integration`、`w8/integration`、`w8/docker-deploy`、`w8/review-fixes`、`w9/logic-fixes` 共 10 条 + **44 条票分支**（`w6/t01…t23` 23 条、`w7/t01…t14` 14 条、`w8/t01…t07` 7 条）；**远端 ref 3** 条 = `origin/HEAD -> origin/main`、`origin/main`、`origin/w8/docker-deploy`——远端只有 `main` 与 `w8/docker-deploy` 两条真实远端分支。
- worktree **5** 个：主仓 `C:/Users/microsoft/worksapce/webdev/slipstream-agentgateway`（`w10/system-review` @ `75fc3d4`）、仓库外 `C:/Users/microsoft/worksapce/webdev/w6-worktrees/integration`（`w6/integration` @ `6d25dc7`）、`.../w7-worktrees/integration`（`w7/integration` @ `d8b5498`）、`.../w8-worktrees/deploy`（`w8/docker-deploy` @ `f53412d`）、`.../w8-worktrees/integration`（`w8/integration` @ `555ef5a`）。本次只读列出，未进入、未 prune。
- tag：**0 个**。版本号四处：`api/pyproject.toml:3` `0.1.0`、`web/package.json` `0.1.0`、`api/src/l05_service/status_notice.py:31` `CONTROL_PLANE_VERSION = "0.1.0"`、`web/vite.config.ts:15` 把 `pkg.version` 注入 `app-version` meta。后两者由 `tests/unit/test_status_notice.py` 的 pin 测试与前两者对齐（代码注释 `:29-30` 声明）。**没有发布版本策略**（无 tag、无 CHANGELOG 顶层文件）。

## 可立即执行的小修

低风险、不改契约、可单独派工：

1. **修 R09-001 的断言**：把 `ops/checks/dashboard_date_guard.mjs:414-417` 的「aria-label 含『近 7 天』」改为断言「aria-label 含日期区间且 range=7d 请求发出并 200」。只改脚本、不动产品。风险：极低。
2. **修 R09-003 的术语 warn**：把 `web/src/lib/control-plane/memory-logs.test.ts:88` 的示例字符串改成不触发门禁的写法，或在术语门禁的扫描范围排除 `*.test.ts`。风险：极低（要同时确认 `terminology_audit --strict` 回到 exit 0）。
3. **删 12 个空杂物目录 + 补 5 条 gitignore 规则**（`api/ag-cfg-*/`、`api/relay-cfg-*/`、`api/pytest-tmp-*/`、`/%SystemDrive%/`、`/tmp*/`）。风险：低（目录均为 0 字节空目录）。
4. **删前端孤儿文件 `web/src/components/ui/time-range-picker.tsx`**（301 行，0 引用）。风险：低（先用 `grep -rn "ui/time-range-picker"` 全仓确认；已确认 0 命中）。
5. **删 4 个无用 npm 依赖**（`react-hook-form`、`@radix-ui/react-avatar`、`@radix-ui/react-progress`、`@radix-ui/react-scroll-area`）并重跑 `tsc --noEmit` + `eslint`。风险：低（需跑一次 build 验证，因为 check-bundle 依赖产物；但本次不跑 build）。
6. **README 两处术语修正**（D-01、D-02：删 Vendor、删 Ban）。风险：极低；注意术语门禁会扫 README，改完必须重跑 `terminology_audit`。
7. **填 DELIVERY §10.4 的 `__PYTEST__` 占位符**（用 08 票的实测数字）。风险：极低（文档级）。
8. **把 5 条 ADR 的状态从「建议 · 待评审」改成「已定」**（D-17），并给 ADR-014/016/018 加「已被 ADR-0xx 取代」标注（D-18，沿用 ADR-004 标题里的先例）。风险：低（纯文档；需确认没有下游文档依赖旧状态串）。
9. **给 `docs/plans/` 的 10 份 W4 票加归档横幅 + 修 3 份状态行**（D-19、D-20）。风险：极低（纯文档）。
10. **给 `docs/AUDIT-WEB.md` 加历史横幅**（D-21）。风险：极低。
11. **把 `ops/experiments/ag-lab/.e17-tmp/` 等 4 个 tmp 目录从工作区清掉**（已被 gitignore，不影响仓库状态）。风险：极低。
12. **`ops/README.md` 重写为门禁清单**（D-25、D-26）。风险：极低。
13. **修 `.env.example` 的 timeout 数字并补 `SLIPSTREAM_DATA_PLANE_BASE_URL` / `SLIPSTREAM_WEB_DIST_DIR`**（D-27、D-28）。风险：低（`web_dist_dir` 有真实消费者，需确认不影响现有部署）。
14. **把 `web/scripts/check-ui-foundation.mjs:5,1313` 的「本仓前端没有测试运行器」注释改正**（R09-026）。风险：极低。
15. **重命名 `member-chip-flow.tsx` → `member-table-flow.tsx`**（含 `data-slot` 与引用点，R09-024）。风险：中（要同步 `public-model-page.tsx` 注释与可能的浏览器脚本选择器——**先 grep `member-chip-flow` 全仓含 ops/ 确认**）。

## 待用户裁决

1. **`.gitignore` 重写 vs 增量裁剪**：建议**重写**（385 → ~60 行），把 Python/Node 官方模板样板删掉。风险是可能误伤某条隐式依赖的忽略规则；需要 Lead 决定是否接受一次「删 300 行 + 全量 `git status` 复核」的操作。推荐：重写。
2. **格式化一次全仓（ruff format 129 文件 + prettier 228 文件）**：这是**单次大 churn**，会和其他研究票/开发票的 diff 撞车。推荐：**单独开一票、单独 PR、跑完全部门禁后合**，不要和其他改动混。
3. **mypy 的目标档位**：建议先做「零新增错误棘轮」（`mypy src` 输出比对基线，新增即失败），把 136 条存量按文件分批消（`aggregates.py` 29 条、`otel.py` 22 条、`playground.py` 20 条最多）。是否接受「存量分 4 票消完」请裁决。
4. **`docs/` 的归档策略**：18 份 `plans/` + 4 份 `research/phase2/` + 2 份 CHANGELOG + PLAN/FRONTEND-PLAN/AUDIT-WEB/FEATURE-PARITY。三个选项：(a) 全部留在 `docs/` 但每份首行加「状态：现行/已归档」横幅（改动最小、检索友好，**推荐**）；(b) 移入 `docs/archive/`；(c) 移出仓库只留索引。推荐 (a)。
5. **版本策略**：建议引入 `v0.x.y` tag + 顶层 `CHANGELOG.md`，版本号唯一源定为 `api/pyproject.toml`（其余两处由 pin 测试同步），Docker 镜像 tag 与之对齐。是否现在做请裁决。
6. **票分支清理**：44 条 w5–w9 票分支是否在 `main` 落定后统一删除？仓库外 4 个 worktree 是否收编到仓库内 `.worktrees/`？注意本图其他票可能还在用这些 worktree——**需 Lead 确认后再动**，本次只读列出。
7. **两套图表库**：短期保留（趋势=recharts、桑基=echarts）还是排一票把桑基换成 recharts（可省 148.2 KB 独立 chunk 与一套主题适配）？推荐短期保留 + 写进 DESIGN-AUDIT。
8. **成员编排两套 UI**：列表页 `MemberEditor` 是保留为「快速编辑」还是收敛掉？属产品交互取舍，请裁决。
9. **门禁是否进 CI（票 16 的输入）**：建议 CI 步骤顺序 = `ruff check` → `mypy`（零新增棘轮）→ `import_lint` → `pytest` → `gen_ts --check` → `tsc` → `eslint` → `route-audit` → `terminology_audit --strict` → `check-ui-foundation`/`check-semantic-dirty`/`check-flow-mock` → `build` → `check-bundle` → 浏览器步。**前置动作**：必须先修 R09-001/003/004 三处红/脏门禁，否则 CI 第一天就红。

## 局限与未覆盖

- **未跑全量 pytest**（按工单要求归 08 票）；本票只跑 `--collect-only` 统计用例数（1072）。
- **未跑 `npm run build` / `vite build`**（避免覆盖其他研究票在用的 `web/dist`）；因此 `check-bundle` 的产物体积数据来自 HEAD 现有的 `web/dist`，不是本分支重建的结果；R09-014 的「删依赖」也未做 build 级验证。
- **浏览器类门禁全部只列不跑**（`acceptance_browser.mjs`、`interaction_audit.mjs`、`responsive_matrix.mjs`、`w6_acceptance.mjs`、`acceptance/*.mjs` 11 个），故无法判断它们当前是否也腐坏——**很可能至少有部分已腐坏**（R09-001 已证明一个 W6 时代的浏览器脚本在 W9 UI 变更后失效）。
- **未起用户平台实例**，因此 OpenAPI 路径数是用 `ops/contract/gen_ts.py` 内部的 `_openapi_spec()`（同一份 app 构建）取的，与「起服务后 GET /openapi.json」等价但不是同一路径；若 Lead 要求严格实测，可用隔离端口 3899 起实例复测。
- **未审计 `web/dist` 构建产物内容**、**未审计 `api/.data_store/`**、**未读 `ops/experiments/ag-lab/.env.e15`**（红线）。
- **未进入仓库外 4 个 worktree**（只列出），因此无法判断它们与主仓的漂移程度。
- **依赖用量扫描用的是 import 字面量匹配**，能覆盖 `import X from "pkg"` / `require("pkg")` 形态；动态 `import("pkg")` 与 CSS 内 `@import` 未逐一枚举（tailwindcss/tw-animate-css 走 CSS，已单独核实）。
- **孤儿文件检测基于 import 说明符**，不覆盖字符串拼接式的动态导入与 `web/dist` 产物；后端侧 AST 扫描覆盖 `api/src` + `api/tests` + `api/scripts` + `ops/`，未覆盖 `web/` 内的 Python 脚本（本仓没有）。
- **`api/src` 的 mypy 136 条错误未逐条判读**，只按文件聚合与抽样前 20 条；其中 `routers_ops.py:508/522/530` 的「PlaygroundRequest 不是类型」已查清根因是 `api/src/l06_api/playground.py:159` 用 `create_model` 动态建模型（设计如此，20 条错误同源），**不是运行时缺陷**。
- **未审计前端 `lib/` 下 106 个文件的归类清晰度**（工单提到）：本票只统计了规模与孤儿文件，未逐个判断「`lib/` 根目录 60+ 个平铺文件是否该按域下沉」——建议并入前端工程结构票。
- **未评估 `docs/experiments/P0-RESULTS.md`（107 KB）与 `ops/experiments/ag-lab/evidence/`（166 个入库文件）的归档价值**，只量化了体积问题。
- **未做「文档漂移」的自动化检测**：本次漂移表是人工逐份核对产出的（覆盖工单点名的全部文档 + README/DELIVERY/PLAN/FRONTEND-PLAN/AUDIT-WEB/FEATURE-PARITY/ACCEPTANCE/api-contract/CHANGELOG-*/DECISIONS/GLOSSARY/plans/research/agents 共 51 份中的人工抽读）；没有做成门禁。

## 目标形态

### A. 建议的目录与文档体系

**仓库根**（目标 12 项以内，杂物与运行时产物一律不进仓库）

```
/
├── api/            用户平台（l01~l07 分层，src/ scripts/ tests/）
├── web/            管理台（src/ scripts/ public/，dist/ 不入库）
├── docs/           文档体系（见下）
├── ops/            质量门禁与实验证据（分门禁/实验两层）
├── .github/workflows/   CI（票 16 落地）
├── .env.example  .env.docker.example
├── Dockerfile  docker-compose.yml  entrypoint.sh
└── README.md  CHANGELOG.md  CONTRIBUTING.md  SECURITY.md
```

**后端分层**保持 l01–l07 不变（import-lint 已 findings 0，铁律成立），只做**层内按域切分**：把 >700 行的 7 个文件按域拆开（见 R09-011 的切分点），目标每个文件 ≤400 行、单一职责；`schemas.py` 按域下沉到 `l06_api/schemas/<domain>.py`。

**前端**保持 `pages`（19 页模块）/ `components/<domain>` / `components/ui`（原语）/ `lib` 四层，目标：

- `components/ui` 只放**无业务语义的原语**（现状 41 个文件里 `ui/time-range-picker.tsx` 是业务件，应移出或删除）；
- `lib/` 根目录 60+ 个平铺文件按域下沉到 `lib/<domain>/`（如 `lib/reports/`、`lib/transforms/`、`lib/pricing/` 已有雏形，其余散件归并进去）；
- 一套成员编排原语（列表页紧凑版 = 整页版的紧凑模式）；
- 一套图表抽象（趋势/桑基对上层暴露同一组 theme token）。

**文档体系**（现行 / 归档二分，每个文件首行必须有状态标记）

| 现行（对外承诺，必须准确） | 归档（历史，只读留证） |
|---|---|
| `README.md`（唯一入口，含文档索引表） | `docs/PLAN.md`、`docs/FRONTEND-PLAN.md` |
| `docs/GLOSSARY.md`（词义 ssot） | `docs/AUDIT-WEB.md`、`docs/FEATURE-PARITY.md` |
| `docs/DECISIONS.md`（ADR-001…030 + 取代关系字段） | `docs/CHANGELOG-phase2.md`、`docs/CHANGELOG-phase4.md` |
| `docs/api-contract.md`（HTTP 契约 + §6 种子计数 ssot） | `docs/research/phase2/OLD-*.md` |
| `docs/contracts/*`（4 份：adapter-spi / ir-and-rendering / transforms-compiler / billing） | `docs/plans/*`（18 份，加「已归档（<期>）」横幅） |
| `docs/ARCHITECTURE.md`（新人导览，**新增**） | `docs/DESIGN-AUDIT.md`（保留为历史巡检记录） |
| `docs/RUNBOOK.md`（排障手册，**新增**） | `docs/experiments/*` |
| `docs/DELIVERY.md`（当前期的交付段，历史段移到归档 CHANGELOG） | |
| `docs/ACCEPTANCE.md`、`docs/SYSTEM-BOUNDARY.md`、`docs/DEPLOY-DOCKER.md` | |
| `CHANGELOG.md`（顶层，按期追加，**新增**） | |
| `CONTRIBUTING.md`、`SECURITY.md`（**新增**） | |

**单一事实源约定**（把本票发现逐条收口）：接口面 = `ops/contract/gen_ts.py` 生成的 `contract.ts`；路由清单 = `web/src/routes.ts`（`routes.json` 降级为生成物且纳入过期即失败）；种子计数 = `docs/api-contract.md` §6；权限键 = `api/src/l05_service/rbac.py` 注册表；版本号 = `api/pyproject.toml`；术语 = `docs/GLOSSARY.md`。**其他文档一律引用，不再复写数字**（GLOSSARY §1.1 已有此规则，DELIVERY §2 违反）。

**门禁体系**：新增 `ops/checks/manifest.json`（脚本 / 检查什么 / 依赖 / 期望耗时 / 是否进 CI），`ops/README.md` 由它生成；CI 步骤按「待用户裁决 §9」的顺序串起来。

### B. 分三步的清理顺序

**第 1 步：止血（不动代码结构，只让门禁与文档说真话）— 风险最低、收益最直接**

动这些路径：
- 改 `ops/checks/dashboard_date_guard.mjs`（R09-001）、`ops/checks/terminology_audit.mjs` 扫描范围（R09-003）、`ops/checks/route-audit.mjs` 对 `routes.json` 新鲜度硬失败（R09-004）；把 `ops/checks/edge_fx_scope.py` 移出 `checks/`（R09-002）。
- 重新生成 `ops/checks/routes.json`（`cd web && npm run routes:json`）。
- 文档：README（D-01/02/03/04/05/06/07）、DELIVERY §10.4 占位符与 §1/§2/§5 数字（D-07/D-10/D-11/D-13/D-15/D-16）、DECISIONS 状态与取代标注（D-17/D-18）、`docs/plans/` 横幅与状态行（D-19/D-20）、AUDIT-WEB 横幅（D-21）、api-contract 标题与基线（D-23）、`ops/README.md`（D-25/D-26）、`.env.example`（D-27/D-28）。
- 删 12 个空杂物目录 + 补 5 条 gitignore；删 `web/src/components/ui/time-range-picker.tsx`；删 4 个无用 npm 依赖。
- 新增 `CONTRIBUTING.md`、`SECURITY.md`、`CHANGELOG.md`（骨架 + 迁入历史 changelog 内容）。

风险在哪：① 文档改动面广（51 份里改 ~15 份），**必须逐条按 §3.5 的「应以什么为准」列改，不重写**；② 术语门禁会扫 README 与 4 份现行 docs，改完必须重跑 `terminology_audit --strict`；③ 删 npm 依赖要跑一次 build 验证（本票未跑 build，需在实施票补）；④ `route-audit` 改硬失败后，任何人改了 `routes.ts` 而没重新生成 `routes.json` 都会被卡住——这正是目的，但要提前在 CONTRIBUTING 写清。

**第 2 步：结构收敛（按域切大文件 + 统一前端原语 + 文档体系落地）— 风险中等，需要回归测试护体**

动这些路径：
- 后端：`api/src/l05_service/{aggregates,upstream_ops,availability,models_dev,usage_ingest}.py`、`api/src/l06_api/{routers_models,schemas}.py` 按域拆分为子包/模块（每文件 ≤400 行）。
- 前端：`web/src/components/ui/time-range-picker.tsx`（已删）、`web/src/components/models/member-{chip-flow,editor}.tsx` 收敛、`web/src/lib/` 根目录按域下沉、`web/src/index.css` 拆为 `index.css`（token）+ `components.css`（页面特例）。
- 文档：按 §A 的表把 `docs/` 现行/归档二分，删 `docs/DELIVERY.md` 的历史段到 `CHANGELOG.md`。

风险在哪：① **拆分是最容易引入回归的一步**，必须先有 08 票的全量 pytest 基线数字，逐文件拆、每拆一次跑一次 pytest + import-lint + gen_ts --check；② `aggregates.py` 29 条 mypy 错误 + 报表口径复杂（时区/汇率/分位），拆分时最容易改错口径——建议先补报表口径的断言测试再拆；③ 前端 `lib/` 下沉会牵动 60+ 处的 import 路径，用 IDE 全量重命名 + `tsc --noEmit` 兜底；④ `index.css` 拆分要保证 Tailwind v4 的 `@import "tailwindcss"` 仍在第一个文件里（`index.css:1`），且 `tw-animate-css` 的 `@layer` 覆盖顺序不变（`index.css:527` 有专门说明）。

**第 3 步：机制固化（CI + 版本策略 + 分支/worktree 收敛 + 一次性格式化 + mypy 存量清零）— 风险最高但收益最长线**

动这些路径：
- 新增 `.github/workflows/`（票 16 落地）、`ops/checks/manifest.json`。
- 一次性格式化：`api/` 129 个文件（ruff format）、`web/src` 228 个文件（prettier），**单独 PR、跑完全部门禁后合**。
- mypy 存量 136 条分 4 票消（`aggregates.py` 29 → `otel.py` 22 → `playground.py` 20 → 其余 65），每票一个文件组。
- 版本策略：`v0.x.y` tag + 顶层 CHANGELOG + Docker 镜像 tag 对齐；`api/pyproject.toml` 为唯一版本源。
- 分支/worktree：已合入 `main` 的 44 条票分支删除；4 个仓库外 worktree 收编到 `.worktrees/` 或明确退役；`git gc --aggressive` 前评估 `mock.jsonl` 是否转 LFS/归档。

风险在哪：① 格式化 PR 会与任何并行开发的 diff 冲突，**必须排在一段无其他开发的窗口**；② mypy 消存量时若顺手「修」代码会引入行为变更——每条错误要么加 `# type: ignore[code]` 并登记原因，要么走单测；③ 删分支/动 worktree 之前必须确认没有其他研究票或开发票还在用（本图的 R01/R05/R08 可能占着 worktree），**且此步不在本票的只读授权内**；④ 转 LFS 会改变 clone 行为，需要所有协作者配好 LFS。

## 证据索引

**证据目录**：`C:/Users/microsoft/worksapce/webdev/slipstream-agentgateway/.scratch/system-overhaul/evidence/09-structure-docs/`

| 文件 | 内容 |
|---|---|
| `route-audit.out` | route-audit 输出（exit 0，含 routes.json 过期警告） |
| `terminology-audit.out` / `terminology-audit-strict.out` | 术语门禁非 strict / strict（exit 0 / **1**） |
| `check-ui-foundation.out` | 146/146 |
| `check-semantic-dirty.out` | 48/48 |
| `check-bundle.out` | 首包 gzip 204 KB / 80 chunk / echarts 148.2 KB |
| `check-flow-mock.out` | 全部通过 |
| `dashboard-date-guard.out` | 8/9，`preset-7d.regression` FAIL |
| `edge-fx-scope.out` | ImportError 栈 |
| `gen-ts-check.out` | exit 0 |
| `import-lint.out` | findings 0 / boundary clean |
| `verify_web.out` | tsc 8218ms / eslint 8423ms / route PASS |
| `ruff.out` / `ruff-format.out` | lint 通过 / 129 文件待格式化 |
| `prettier-check.out` | 228 文件不合规 |
| `mypy.out` | 136 errors / 25 files（完整输出） |
| `pytest-collect.out` | 1072 用例 |
| `web-orphans.txt` / `find-orphans.py` | 前端零引用文件扫描器与结果 |
| `py-orphans.txt` / `find-py-orphans.py` | 后端零 import 模块扫描器与结果 |
| `routes-json-stale.diff` | `routes.json` 重新生成后与 HEAD 的 3 行差异（过期证据） |

**运行过的命令**（全部只读；未执行任何改写仓库的命令）：

```bash
# 门禁
bash ops/checks/verify_web.sh
node ops/checks/route-audit.mjs
node ops/checks/terminology_audit.mjs
node ops/checks/terminology_audit.mjs --strict
node web/scripts/check-ui-foundation.mjs
node web/scripts/check-semantic-dirty.mjs
node web/scripts/check-bundle.mjs
node web/scripts/check-flow-mock.mjs
node ops/checks/dashboard_date_guard.mjs      # 自动起隔离站 3778，结束已退出
python ops/checks/edge_fx_scope.py
python ops/contract/gen_ts.py --check
python ops/checks/import_lint.py
cd api && .venv/Scripts/python.exe -m ruff check src tests
cd api && .venv/Scripts/python.exe -m ruff format --check src tests
cd api && .venv/Scripts/python.exe -m mypy src
cd api && .venv/Scripts/python.exe -m pytest --collect-only -q
cd web && npx prettier --check "src/**/*.{ts,tsx,css}"

# 只读统计
git status --porcelain / git branch -a / git worktree list / git count-objects -vH
git ls-files / git ls-files -s / git log --oneline / git check-ignore -v / git tag -l / git diff
git rev-list --objects --all | git cat-file --batch-check
python ops/contract/gen_ts.py 内 _openapi_spec()（取 OpenAPI 路径/操作数，不起服务）
```

**端口**：本次只在 `ops/checks/dashboard_date_guard.mjs` 内自动起的隔离站 **3778** 上跑过浏览器探针，脚本退出后端口已释放（复核 `netstat` 无 LISTENING）。未向 3700 / 3600 / 8000 发任何请求；未执行任何 docker 命令；未读写 `api/.data_store/`；未读 `ops/experiments/ag-lab/.env.e15`。自己起的进程已全部结束。

**一次需要披露的意外写入与立即回退**：为取证 `routes.json` 的过期程度，执行了 `node web/scripts/routes-json.mjs --check`——该脚本**不支持 `--check`**，实际把 `ops/checks/routes.json` 重新生成了（3 行差异）。随即用 `git show HEAD:ops/checks/routes.json > ops/checks/routes.json` 把内容还原，并用 `git hash-object` 校验 blob 哈希与 HEAD 一致（`5631451981094fcc8ad1c93b52e345ba53f6563b`），`git status` 回到只剩 `?? .scratch/`、`git diff --quiet` 退出 0。差异内容已存为 `routes-json-stale.diff` 供 R09-004 引用。**未产生任何提交、分支、暂存区或被跟踪文件的内容变化。**

## 勘误（2026-11-25 核对全部材料时）

- R09-028 引的 `ops/README.md:22-34`：该文件共 32 行，应为 22 至 32 行。
- R09-005 的 `ruff format --check` 129/223：2026-11-25 复核是 135/230。
- R09-004 现在的表现变了，结论不变：`routes.json` 仍然落后两个字段（`/upstreams/:id` 缺 `permission: upstreams:read`，`/audits` 的标题还是「审计」），但 2026-11-23 回退文件时更新了修改时间，`route-audit.mjs` 只比修改时间，于是连警告都不出、退出码 0。
