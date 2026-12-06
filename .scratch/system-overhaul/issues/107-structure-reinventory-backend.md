# 107: 结构体检复盘：后端

**What to build:** 把 2026-12-04 结构体检里后端那一部分逐条对现状，出一张表，交维护者定清理的范围与顺序。只盘点，不改代码。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §14.3（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 104

**Status:** resolved (2026-12-06)

- [x] 计价内核、路由层里的业务逻辑、命名与归属、零引用定义与重复助手、超长函数、没接线的脚本，逐条写了现在还在不在（已清、还在、部分清）
- [x] 每一条都有证据（命令与结果），并且换了一种方法复核过
- [x] 表里有「在不在用」与「建议去向与代价」两栏
- [x] 要维护者定的事单独列在表后面
- [x] 没有改代码

## 回执（w13-t107，2026-12-06）

**提交：** ce33ba5「w13(structure): 票 107 后端结构体检复盘回执」（本回执与勾选）；其后一个提交只补记 merge 后的复核结果。已 merge w13/ui-spec-alignment（merge commit 7ba9135，当时集成分支 HEAD b5b4e63；合入集成分支由 lead 做）。
**分支 / 工作树：** w13/107 @ C:/Users/microsoft/worksapce/webdev/w13-worktrees/t107。
**盘点基线：** w13/ui-spec-alignment 3927aeb；收工时集成分支已前进到 b5b4e63（票 104 resolved）。已核 3927aeb..b5b4e63 的 diff：后端只改了 api/src/l06_api/routers_apikeys.py 的格式化（8 行）与一处集成测试，无结构变化，本表结论不变；行号若与最新集成分支有差，按函数名/符号名定位。
**一句话：** 把 2026-12-04 结构体检后端部分逐条对现状，给维护者一张可裁决的余量表；只盘点，没有改代码。

### 一、这一票让用户做完哪件事

维护者可以照表直接圈定后端结构清理的范围与顺序：已清的三类（计价内核、三处路由层业务逻辑、没接线的脚本）不用再管；还在/部分清的项目（routers_meta 大杂烩、prices 与 pricing 命名、status_notice 同名、l07_jobs 反向依赖 l06_api、22 个真死零引用、1 组真重复助手、2 处内联审计、34 个超长函数）在表后「要维护者定的事」里逐项列了选项、代价与建议顺序。按规格，清理本身要等票 106 的实测报告与票 107 至 109 的复盘都出来、维护者定了范围再做（`.scratch/system-overhaul/spec-w13-followups-2026-12-06.md` §4）。

### 二、做了什么（只读盘点，含盘点表）

#### 2.1 过程与脚本

1. 重建「当时」基线：用 git archive c4444fa（2026-12-04 09:29，cleanup 系列 12:15 开始前的最后提交）导出 api/src、api/tests、api/scripts、ops 到仓库外，用与当前完全相同的脚本复算，校准口径。
2. AST 盘点（脚本都在仓库外 C:/Users/microsoft/worksapce/webdev/w13-tmp/t107/）：
   - inventory2.py：统计 api/src 全部定义的模块/限定名/行号/长度、引用（按 AST Name、Attribute、ImportFrom、Import 在 api/src + api/tests + api/scripts + ops 四根分别计数）、模块间 import、逐字重复函数体（ast.unparse 规范化、去 docstring、长度 ≥40 字符）。
   - zero_filter.py：排除路由处理函数、框架钩子（Pydantic validator/serializer 等）、协议实现方法后列零引用候选。
   - analyze_refs.py：按引用根拆成 prod 零引用 / 全仓零引用 / 仅测试 / 仅 scripts 与 ops 四类。
   - crosscheck_zero.py：对每个零引用候选再跑 grep -rn -w 全仓（.py/.md/.ts/.tsx/.mjs/.yml/.sh/.ps1/.toml）做第二方法复核。
   - importers.py：用 AST 精确数模块 import 者（绕过多行 import 的 grep 漏检）。
   - script_wiring2.py：对 api/scripts、web/scripts、ops 下 72 个脚本/检查文件按文件名全仓搜引用（含 .scratch 票面）。
3. 人工落点：逐条打开文件读函数体与注释；用 git log、git log -S、git show --stat 找删除与搬移提交；跑 ruff、mypy 棘轮、分层检查、表结构门禁与测试收窄。
4. 2026-12-04 原始体检报告与盘点脚本不在仓库（交底 §14.3 也写明当时脚本没留），实际可用的历史材料是 `.scratch/system-overhaul/research/09-structure-docs.md`（W10 结构报告，含 status_notice 两份「不是重复」的既有裁定）。条目按票面与交底 §14.3 逐条重建，详见「六、与交底不同处」。

#### 2.2 盘点表（15 条）

| # | 条目 | 当时的现象（2026-12-04） | 现在（3927aeb） | 在不在用 | 证据（命令与结果；含换法复核） | 建议去向与代价 |
|---|---|---|---|---|---|---|
| 1 | 计价内核：money.py 的 price_books | l05_service/money.py 里有一整套价目簿计价内核；票面要求确认调用方与测试是否一起清干净 | 已清。money.py 只剩 45 行（MICRO、round_micro、convert）；api/src 里 price_books / PriceBook 无定义、无引用 | round_micro 与 convert 在用；价目簿内核已无调用 | git log -S price_books -- api 只命中删除提交 3565a94（2026-12-04 12:15）；git show --stat 3565a94：money.py -156、api/tests/unit/test_money.py -67；grep -rn 'price_books' 与 'PriceBook' 全仓只剩 docs/plans/w13-ui-spec-alignment.md:450、docs/archive/CHANGELOG-phase2.md:179 与 test_pricing_api.py:183/208 两个业务词测试名；pytest -q tests/unit/test_money.py → 6 passed。复核：git pickaxe（-S）与 grep -w 两法一致，且调用方测试与内核同一提交删除 | 无需动作。价格与成本计算现在在 l05_service/pricing.py，计价路径在 usage_ingest；别再引入价目簿 |
| 2 | 路由层业务逻辑：模型批量应用 | routers_models.py 里直接写批量应用决策，约 118 行 | 已清。路由 batch_upstream_models 在 routers_models.py:570-593（24 行），只解析 payload 后调 model_batch.apply_model_batch（api/src/l05_service/model_batch.py:37，106 行） | 在用（上游模型批量切换/应用） | AST 行长统计 24 行；git log --oneline -- api/src/l05_service/model_batch.py api/src/l06_api/routers_models.py → e8f3fbc「w10(batch4): 模型批量动作搬进 service」（2026-12-04 23:26）；读 service 确认 SQL 与决策都在 l05。复核：函数行数 + git 提交 + 读落点 | 路由层无动作。apply_model_batch 本身 106 行，列在超长函数（第 14 条）里按测试拆分 |
| 3 | 路由层业务逻辑：更新上游模型 | routers_models.py 里约 114 行 | 已清。路由 update_upstream_model 在 routers_models.py:595-641（47 行），调 upstream_model_update.update_upstream_model（api/src/l05_service/upstream_model_update.py:74，81 行）；路由只剩响应整形、target_count 查询与 save_and_apply 下发编排 | 在用 | AST 47 行；git log → 5bfc56d「w10(batch4): 上游模型 PATCH 搬进 service」（23:33）；读路由确认无业务分支。复核：行数 + 提交 + 读代码 | 路由保留编排合理；再瘦身可把响应整形挪 service，收益小（S） |
| 4 | 路由层业务逻辑：日志检索 | routers_ops.py 里直接做日志检索 | 已清。search_logs 路由在 routers_ops.py:77-131（55 行），只做参数、排序与权限入口，调 log_search.search_logs（api/src/l05_service/log_search.py:226，70 行） | 在用（日志页与验收） | AST 55 行；git log → f26e433「w10(batch4): 日志检索搬进 service，分页助手下沉」（23:30）。复核：行数 + 提交 + 读 service | 无 |
| 5 | 命名与归属：routers_meta.py 大杂烩 | 一个文件混 settings、fx、address、system、runtime、connection、audit | 还在。656 行、12 个路由：get_settings:140、get_settings_schema:150、get_settings_addresses:160、post_settings_address_test:195、put_settings:224、get_fx_settings:391、put_fx_settings:405、sync_fx_now:471、system_status:521、gateway_runtime:542、connection_info:566、list_audit_logs:598 | 全在用（系统、设置、币种、审计等页面与 bootstrap 都走这些路径） | AST 路由表 + 读文件；路由总数 12。复核：逐路由核对 URL 前缀与依赖（deps）后确认分属 5 个域，不是单一资源 | 拆成 routers_settings.py（5 个）、routers_fx.py（3 个）、routers_system.py（3 个）、routers_audit.py（1 个），URL 全不变、前端无需改；先拆 settings 与 fx（彼此独立、纯 CRUD），system/audit 后拆。成本 1-2 人日，风险是 import 搬迁与和并行票改同文件的冲突 |
| 6 | 命名与归属：prices.py 与 pricing.py 名字相近 | 两个名字相近的模块 | 还在，但职责已分化且无重复：prices.py 296 行 = 汇率、报告币种、毛利报告（margin_report:125 102 行、put_fx_snapshot:229、set_fx_rates:250、fx_payload:276）；pricing.py 431 行 = 成本与价目计算（cost_numerator:99、cost_micro:127、spend_micro:140、margin_micro:147、markup_ratio:154、public_model_price:179、public_model_price_rows:236、export_model_prices:258、import_model_prices:307 125 行） | 都在用。AST 精确 import 者：prices 8 个 src 模块（aggregates.py:57、bills.py:33、fx_sync.py:38、routers_billing.py:20、routers_bootstrap.py:29、routers_ledger.py:20、routers_meta.py:34、routers_reports.py:38）；pricing 6 个（models_dev.py:78、upstream_model_update.py:16、usage_ingest.py:37、routers_billing.py:20、routers_models.py:42、routers_pricing_io.py:34） | wc -l 296/431；AST importers.py 数 import 者；两模块互不 import、逐字重复检查未把两者配对。复核：grep 之外用 AST import 者 + 逐文件读职责，结论一致 | 不建议合并（一个管汇率与报表，一个算钱与价目）。若维护者在意命名：prices→fx_reports、pricing→pricing_engine，机械改 14 个 src 模块加 tests/scripts 的 import，成本 S-M，纯可读性收益；不改也可接受 |
| 7 | 命名与归属：status_notice.py 两层各一个 | l05_service 与 l07_jobs 各一个 status_notice.py | 还在，但职责不同、不是重复（W10 结构报告 research/09-structure-docs.md:102 已裁过）：l05_service/status_notice.py 154 行 = 通知存储与 payload（apply_check_result:72、read_status:135、CONTROL_PLANE_VERSION、STATUS_NOTICE_KEY）；l07_jobs/status_notice.py 361 行 = 每日检查任务（run_status_check:299、make_status_check_job:334、4 个 _check_*），且 l07:44 从 l05 导入常量与写入函数 | 都在用。l05 被 notifications.py:30、routers_bootstrap.py:30、routers_meta.py:34、l07_jobs/status_notice.py:44 引用；l07 被 wiring.py:49 引用 | wc -l 154/361；AST import 关系；读两文件；09 报告既有结论。复核：import 图 + 报告历史裁定 + 读职责 | 只改名消歧（l07_jobs/status_notice.py→status_check.py，文件头注明存储在同名 l05 模块），成本小（1 个 src 引用加测试）；或保留不动 |
| 8 | 命名与归属：l07_jobs 反向依赖 l06_api | l07_jobs 反向 import l06_api | 还在，6 条：cooldown_rerender.py:13（get_adapter）、log_cleanup.py:45（make_adapter）、reconcile.py:23（get_adapter）、status_notice.py:45（make_adapter）、status_notice.py:46（from l06_api.spa import resolve_web_dist）、usage_pull.py:13（make_adapter） | 在（jobs 造适配器、读 web dist） | grep -rn ^from l06_api api/src/l07_jobs → 6 条；python ops/checks/import_lint.py → findings 0、boundary clean、EXIT=0；pytest -q tests/test_import_layers.py（含在 26 passed 内）规则是 target_layer > own_layer 才算违规；api/src/l06_api/adapter_factory.py 文件头写明「Both l06_api and l07_jobs may import this module (downward: 6 < 7)」并引 ADR-029。复核：两道门禁 + 代码注释三种 | 按现有设计属允许的向下依赖，但门禁没有正向规则保护。二选一：A 维持现状，在 docs/DECISIONS.md 的 ADR-029 注记或 CONTRIBUTING 写明例外（成本 0，推荐）；B 把 adapter_factory 与 spa 解析挪到组合层，同步改 import_lint、tests/unit/test_layering_guards.py:50-54（现断言 l05 不得 import adapter_factory）与 11 个以上引用点（成本 M-L，不建议本波做） |
| 9 | 零引用定义：总量 | 57 个（交底口径：仓储单例、出入参类、别名、标了弃用的包装） | 部分清。当前 prod 零引用 49 = 全仓零引用 23 + 仅测试 21 + 仅 scripts/ops 5；同口径基线 c4444fa 是 109 = 83 + 21 + 5，即清掉 60 个（83→23），仅测试与仅脚本引用数没变 | 23 个全仓零引用里 22 个真死，1 个误报（AdminSessionMiddleware.dispatch，Starlette BaseHTTPMiddleware 框架回调）。真死分组：仓储单例 1（JOB_REPO，见下条）、l02_domain 遗留 dataclass 7（Upstream、UpstreamModel、PublicModel、ModelTarget、User、AvailabilityRule、LedgerEntry）、SPI 可选 Protocol 4（RuntimeProbe、AddressProbe、ConfigTextAccess、PrivateStateAccess，运行时走 getattr 鸭子类型）、fake 适配器 2（seed_usage、emit_attempts，归票 109）、CrudRepository.list_all 与 set_fields、usage_cleanup.queue_many、user_tree.descendants、l07 常量 3（log_cleanup.RETENTION_KEY、AUDIT_RETENTION_KEY、models_dev_sync.MODELS_DEV_LAST_FETCH_KEY） | inventory2.py 加 analyze_refs.py：49 / 23 / 21 / 5；crosscheck_zero.py 对每个候选跑 grep -rn -w 全仓（只命中定义、注释或文档才算死）；zero_filter.py 先 121 后 23。复核：AST 引用计数与 grep -w 全仓两种方法一致；基线同脚本复算用于校准口径。plan 的「当时 57」无法精确复现（原脚本未留），同口径重建值是 83 | 分两批删。第一批低风险约 12 项：3 个 l07 常量、queue_many、descendants、list_all、set_fields、fake 2 方法（随票 109）。第二批需拍板：7 个 l02 dataclass（先确认无外部脚本或文档契约依赖）、4 个 SPI Protocol（删或保留作文档契约）、JOB_REPO。删时同步 __all__ 与 docs/contracts/adapter-spi.md；合计约 1 人日，风险主要在 SPI 契约文档与门禁别名表 |
| 10 | 零引用：仓储单例 JOB_REPO | 仓储单例是零引用的一类 | 只剩 JOB_REPO 一个零引用（api/src/l04_repo/repository.py:131）；其余 8 个（UPSTREAM_REPO 至 AUDIT_REPO）都在用，l05_service/report_cache.py:96 的 REPORT_CACHE 也在用 | 业务零引用；jobs 走 get_job（repository.py:90，session.get(JobORM, ...)）、job_state、put_job_state。ops/checks/schema_gates.py:116-178 的 _repository_alias_map 会把 repository.py 顶层赋值当别名（docstring:121 举例 JOB_REPO），用于 dead-tables 可达性，所以它不是纯死代码 | AST 引用计数 0；grep -rn JOB_REPO → repository.py:131 与 schema_gates.py:121 注释；python ops/checks/schema_gates.py → foreign-keys 0、dead-tables 0、table-list 0、migration-pins 0、EXIT=0（get_job 也引用 JobORM，删后可达性应仍成立）。复核：AST + grep + 跑门禁 | 删 JOB_REPO（1 行），删后复跑 schema_gates 与 mypy；成本 S。若不想动门禁相关文件，保留也无害 |
| 11 | 零引用：仅测试引用 21 与仅脚本引用 5 | 零引用里含「标了弃用的包装、别名」 | 这些不是死代码但不进生产路径。仅测试引用 21 个：InstanceLock.locked、legacy_priority_to_v2、fake.telemetry_sink、fake.seed_payload、config_matches、_position_value、overview_stats、overview_flat_latency、reset_login_limits、raw_of、match_snapshots、adopt_model、build_policy_blocks、margin_micro、markup_ratio、ACCESS_LOG_LLM_KEY、Rollout.history、BalanceCrossings.merge、pending_scopes、_window、run_jobs_once。仅 scripts/ops 引用 5 个：reset_settings_cache、reset_deployment_cache、create_availability_rule、put_fx_snapshot、process_billing（doc 自称 backward-compatible counts shape） | 前者只被测试用，生产不调用；后者只被 seed 与验收脚本用 | analyze_refs.py 分组加逐项 grep 复核；基线同类 21 与 5，数量未变。复核：AST 分组 + grep | 以保留为主（测试缝与运维入口有价值）；要收紧可先删只为覆盖率的 5 至 6 个（margin_micro、markup_ratio 已被 public_model_price 覆盖，_window、overview_stats 等），成本 S、收益有限。不要动 process_billing（脚本与文档在用） |
| 12 | 逐字重复的助手 | 一批逐字重复的帮助函数 | 部分清。逐字重复函数体 5 组（同口径基线 9 组）：3 组在适配器（fake 与 mock 的 rollback、fake 与 mock 与 agentgateway adapter 的 replay_transform_sample、mock 与 adapter 的 capability_note，归票 109）；1 组琐碎（l01_core/settings.py:77 与 l03_adapters/agentgateway/deployment.py:35 的 __init__，两行 setdefault 加 super）；1 组后端真重复：api/src/l05_service/upstream_ops.py:86 _upstream 与 api/src/l06_api/routers_upstreams.py:124 _load 函数体逐字相同（UPSTREAM_REPO.get + NotFound 上游渠道不存在 + return） | 真重复那组两边都在用（service 内部与路由入口各调） | inventory2.py 规范化函数体 md5（ast.unparse、去 docstring、≥40 字符）→ 5 组；人工读两组确认逐字。复核：AST 去重 + 逐组打开对比 | 真重复立即合并：在 l05_service/upstream_ops.py 导出 get_upstream_or_404(session, upstream_id)，路由删 _load 改调它；改 2 文件加相关测试，成本 S。适配器 3 组随票 109；琐碎 __init__ 不值得动 |
| 13 | 多份 _audit（审计写入） | 审计写入有多份 _audit 实现 | 部分清。已收敛为 api/src/l05_service/audit.py:18 write_audit 单一入口，20 个以上调用点（routers_apikeys、balances、crud、upstream_ops 等）；仍 2 处绕过它内联写 AuditLogORM：api/src/l06_api/routers_models.py:112 的 _audit_adopt（调用点 679、714、760）与同文件 :801（clear_modelsdev_binding 内） | 三处都在用 | grep -rn 与 AST 命名扫描；定义侧只剩 4 处相关命名（含 log_cleanup._audit_retention_days 与 list_audit_logs 路由，属正常用途）；读 2 处内联实现确认未走 write_audit。复核：AST 命名扫描 + grep 调用点 + 读实现 | 把两处收回 write_audit（保留 adopt 的 action/actor 语义），删 _audit_adopt 副本；改 1 文件加审计测试，成本 S-M；收益是审计字段与时间戳只有一处真相 |
| 14 | 超长函数（超过 80 行） | 34 个 | 34 个（与当时同数，未改善）；超过 100 行的 22 个。Top：AgentgatewayAdapter.describe 228、aggregates.build_flow 205、app.create_app 198、rendering.build_render_plan 185、Rollout.rollback 168、validate_gateway_ir 167、_save_and_apply_locked 157、detect_api_style 155、usage_ingest.bill_events 145、bills.my_spend 143、build_timeseries 137、reprice_unpriced_events 136、overview_bundle 135、pricing.import_model_prices 125、ConfigApplier.apply 124、test_upstream_models 122、render_config 114、_ingest_batch 111、build_heatmap 110、apply_model_batch 106、routers_reports.flow 105、prices.margin_report 102 | 全在用（其中 6 个是路由处理函数） | inventory2.py（lineno 到 end_lineno 超过 80 行）34 个；基线 c4444fa 同脚本也是 34；ruff check src --select C901 → 41 个复杂度超过 10（top：reprice_unpriced_events 25、import_model_prices 20、apply_model_batch 20、bill_events 20、_adopt_from_snapshots 19、coerce_setting 16、create_app 16）。复核：行数阈值加复杂度阈值两法，结论一致（长函数多同时高复杂度，但不一一对应） | 按「钱与测试覆盖」排序：先 usage_ingest 3 个（bill_events、reprice_unpriced_events、_ingest_batch），再 aggregates 4 个（build_flow、build_timeseries、overview_bundle、build_heatmap），再 pricing.import_model_prices；每个先补 characterization test 再拆。成本 L（约 8 至 12 人日），不建议本波全做，选 1 至 2 个做下一波试点 |
| 15 | 没接线的脚本 | 有一批脚本没接线 | 后端没有未接线脚本。api/scripts 3 个全部有调用方：backfill_log_result_kind.py（docs/DELIVERY.md:68、api/alembic/versions/0012_log_result_kind.py:5、api/src/l05_service/log_result.py:27、usage_ingest.py:260、tests/integration/test_logs_result_kind.py:33）；seed_baseline.py（ops/checks/perf_baseline.py:62、ops/README.md:46 与 76、tests/integration/test_seed_baseline.py:25）；seed_demo.py（entrypoint.sh:20、README.md:87/174/325、ops/checks/acceptance_browser.mjs、ops/checks/smoke_api.py）。ops 验收脚本：m4_retry_flow→ops/README.md:67；w7_*→docs/ACCEPTANCE.md:65 的 for 循环动态拼 w7_$s.mjs 与 docs/DELIVERY.md；w13_t93、t95、t97、t103→票 93、95、97、103 票面。web/scripts 两个 *.test.mjs 由 web/vitest.config.ts:16 的 include 收集 | 见左；4 个 W13 验收脚本只在票面被引用，未进门禁或文档 | script_wiring2.py：72 个脚本与检查文件、按文件名全仓搜（含 .scratch）→ zero-ref-anywhere 只有 web/scripts/bundle-budget.test.mjs、web/scripts/precompress.test.mjs（由 vitest include 接线）；逐个 grep 调用点。复核：脚本名全仓搜索 + vitest 配置 + ops/README 与 ACCEPTANCE 的调用方式 | 后端无动作。4 个 W13 验收脚本是否接进票 104 的 acceptance sweep 或保留为票面证据，属前端验收域，交维护者与 104 定 |

#### 2.3 要维护者定的事（表后单列）

1. **22 个真死零引用删不删、分几批。** 建议两批：第一批 12 项低风险（3 个 l07 常量、queue_many、descendants、list_all、set_fields、fake 2 方法）；第二批 7 个 l02_domain dataclass、4 个 SPI Protocol、JOB_REPO 需逐项拍板。成本合计约 1 人日。
2. **4 个 SPI Protocol 是删还是保留作文档契约。** 它们只在 spi.py 定义与 docs/contracts/adapter-spi.md 出现，运行时靠 getattr 鸭子类型（spi.py:458、spi.py:489、server.py:210）。删要同步契约文档；保留则标注「文档契约，非运行时接口」。
3. **l07_jobs→l06_api 反向依赖是否允许。** 现状有代码注释与 ADR-029 依据、两道门禁都放行。建议明确写进 CONTRIBUTING 或 ADR 注记（成本 0）；要清则需挪组合层并改分层守卫测试（成本 M-L）。
4. **routers_meta.py 是否拆、按什么顺序。** 建议先拆 settings（5 路由）与 fx（3 路由），再 system/runtime/connection（3 路由）与 audit（1 路由）；URL 不变，前端零改动；成本 1-2 人日。
5. **prices.py 与 pricing.py 是否改名。** 不建议合并；改名 prices→fx_reports、pricing→pricing_engine，机械改 14 个 src import，成本 S-M，纯可读性。
6. **status_notice.py 同名是否改名。** 建议只改 l07_jobs 那份为 status_check.py，成本很小；不改也能靠职责区分。
7. **routers_models.py 两处内联审计是否收回 write_audit。** 建议收回，保留 adopt 语义；成本 S-M。
8. **34 个超长函数的清理顺序与预算。** 建议先 usage_ingest 3 个、aggregates 4 个、pricing.import_model_prices；每个先补 characterization test；成本 L。
9. **_upstream 与 _load 的逐字重复是否立即合并。** 建议合并为 l05_service 导出的 get_upstream_or_404；成本 S。
10. **4 个 W13 验收脚本与 web/scripts 两个测试脚本的去留。** 验收脚本只在票面被引用，是否接进 104 的 sweep 由 104 与维护者定；web 两个测试已由 vitest include 接线，无需动作。

### 三、验证了什么（命令与结果）

只读盘点加票文件回执，后端相关门禁与测试单跑如下（工作树 C:/Users/microsoft/worksapce/webdev/w13-worktrees/t107）：

- git status --short（改动后、提交前）→ 只有本票文件一项；git diff --stat → 1 file changed。见下方「五、负向自证」。
- 盘点口径校准：inventory2.py 在基线 c4444fa 上算出超过 80 行函数 34 个，与交底「当时 34 个」完全一致，说明口径可直接对比；当前同一脚本也是 34。
- 零引用：zero_filter.py → 121 个原始候选、排除后 23；analyze_refs.py 当前 49/23/21/5，基线 c4444fa 109/83/21/5；crosscheck_zero.py 对 23 个候选逐一 grep -rn -w 复核，1 个为框架回调误报。
- 重复助手：inventory2.py 规范化函数体 md5 → 当前 5 组、基线 9 组。
- 脚本接线：script_wiring2.py → 72 个脚本与检查文件，按文件名全仓搜后只有 2 个无直接文件名引用，均由 web/vitest.config.ts:16 的 include 接线。
- cd api && ruff check src → All checks passed（EXIT=0）。
- cd api && ruff format --check src：在盘点基线 3927aeb 上报 1 个文件待格式化（src/l06_api/routers_apikeys.py:340 与 387，来自票 103 的提交 7b48053、2026-12-06；本机 ruff 0.17.6、pyproject line-length=100）——这是基线提交上的存量漂移，不是本票引入（本票只改票文件）。收工 merge 时集成分支已前进到 b5b4e63，其中票 104 的提交 09ab1b2「票 103 两文件 ruff format」已修掉这处；merge 后已复跑，结果见本节末。
- cd api && python -m pytest -q → 启动后 16 分钟仍未结束，已取消（tail 缓冲，无部分结果）。本票只改票文件、未改产品代码，全量后端测试不是本票的验收依据；后端相关门禁与收窄测试已单跑通过（见上下各条）。
- merge 后复跑（HEAD 7ba9135，已含集成分支 b5b4e63 的票 104 收尾）：ruff check src → All checks passed；ruff format --check src → 144 files already formatted（基线上那处漂移已被 104 的 09ab1b2 修掉）；同 4 个测试文件 → 26 个点全过、EXIT=0（仓库 pytest addopts 已有 -q，再加 -q 成了 -qq，不打印汇总行）；ops/checks/import_lint.py → findings 0；ops/checks/schema_gates.py → 四闸门 0、clean。merge 无冲突，git status 干净。
- cd api && pytest -q tests/unit/test_money.py tests/unit/test_pricing_engine.py tests/integration/test_pricing_api.py tests/test_import_layers.py → 26 passed。
- python ops/checks/mypy_ratchet.py → 当前 0 条错误（0 个文件）、基线 0 条、新增 0 条，通过（EXIT=0）。
- python ops/checks/import_lint.py → findings 0、boundary clean（EXIT=0）。
- python ops/checks/schema_gates.py → foreign-keys 0、dead-tables 0、table-list 0、migration-pins 0，clean（EXIT=0）。
- 文件行数、函数长度、路由表、import 关系均由 inventory2.py 与 importers.py 输出复核（脚本与输出留在仓库外 C:/Users/microsoft/worksapce/webdev/w13-tmp/t107/）。

### 四、截图路径

不需要。本票只读盘点，不改界面、不产生可视化产物，没有截图。

### 五、负向自证

本票没有改代码，也没有新增检查，因此没有「新检查在旧代码上会失败」这类负向自证可写。替代的做法是方法校准与误报排除：同一盘点脚本在基线 c4444fa 上复算出与交底一致的 34 个超长函数（口径可复现）；23 个零引用候选逐个用 grep -w 全仓复核，并逐个打开定义排除路由、框架钩子与协议方法，最终剔掉 1 个 BaseHTTPMiddleware 误报，剩 22 个真死。没有改代码的 git 证据：

```
$ git status --short
 M .scratch/system-overhaul/issues/107-structure-reinventory-backend.md
$ git diff --stat
 .scratch/system-overhaul/issues/107-structure-reinventory-backend.md | ...
 1 file changed
```

（上面的第二行统计数字以实际 git diff --stat 输出为准；除本票文件外没有任何改动。）

### 六、与交底不同处、设计登记要改什么

**与交底不同处：**

1. 2026-12-04 原始结构体检报告与盘点脚本不在仓库（交底 §14.3 也写明当时脚本没留）。本表按票面与 §14.3 的后端清单逐条重建；仓库里最接近的历史材料是 `.scratch/system-overhaul/research/09-structure-docs.md`（W10 结构报告），只用来交叉核对 status_notice 的既有裁定与当时的大文件规模。
2. 交底说「当时零引用 57 个」，该数字无法精确复现（原脚本未留）。我用可复现口径在 c4444fa 复算：prod 零引用 109、全仓零引用 83、仅测试 21、仅 scripts/ops 5。回执与表里同时给出这两个口径，避免把 83 冒充成 57。
3. 交底里的行号会漂：09 报告当时 routers_models.py 895 行，现在是 1171 行；本回执以 3927aeb 核对的函数名为锚（行号供定位，函数名才是稳定标识）。
4. 超长函数「当时 34 个」精确对上（34→34），这一项口径与交底一致。
5. 交底与 BRIEF 要求先加载 tdd 技能；本票只读、不写代码，tdd 不适用，实际按 code-audit 的要求做（证据到行号、误报即失信），回执在此说明这一偏离。

**设计登记要改什么：** 本票不改设计。若维护者采纳以下裁定，需要同步文档：删 SPI Protocol 要改 docs/contracts/adapter-spi.md；把 l07→l06 定为允许要写进 docs/DECISIONS.md 的 ADR-029 注记或 CONTRIBUTING；删 JOB_REPO 要改 ops/checks/schema_gates.py 的 docstring 例子（:121）。其余条目不需要动设计登记。

### 七、没验证

- 前端三项门禁（npm typecheck、npm lint、npm test）与前端构建/包体检查：工作树没有 web/node_modules，本票只读、未安装依赖，**没验证**。前端不在本票范围。
- `bash ops/verify.sh` 全量门禁：同上缺前端依赖，没有整体跑；后端各道已单独跑（见第三节），结论以后端单跑为准。
- 2026-12-04 体检的原始报告、原始脚本与「57 个」的精确口径：不在仓库，**没验证**原始数字如何得出；只给出了同口径基线复算值。
- 票 104 完成后的集成分支状态：已验证到 b5b4e63 的 diff（后端只有 routers_apikeys.py 格式化与一处集成测试，无结构变化）；若连通后续票再动后端，行号仍可能漂，按符号名定位。
- 4 个 W13 验收脚本只核到被票面引用，未实际执行（属前端验收域），**没验证**其当前可跑性。
- 全量后端 pytest 未跑完（启动后 16 分钟未结束，已取消，无部分结果）；只跑了与盘点相关的 4 个测试文件（26 passed）。
- 仅测试引用的 21 项只按引用根分类，未逐个读测试判断「是否只是无意义覆盖率」，**没验证**其测试价值。
- ruff format --check 的存量漂移只确认为票 103 提交引入、未验证票 103 作者当时用的 ruff 版本（本机 0.17.6），也未验证 CI 上是否同样失败。
