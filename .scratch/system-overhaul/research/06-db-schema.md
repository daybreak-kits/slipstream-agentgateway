# 06 · 数据库表结构与数据层审计

研究票：**06 · 数据库表结构与数据层审计**（wayfinder 图 `.scratch/system-overhaul/map.md`）
执行日期：2026-11-23
范围：`api/src/l04_repo/`、`api/src/l05_service/`、`api/src/l06_api/`、`api/src/l07_jobs/`、`api/scripts/`、`docs/contracts/billing.md`、`docs/DECISIONS.md`
性质：只读审计。未修改仓库任何已有文件；未执行任何 git 状态变更命令；未使用 `--apply` 跑任何迁移脚本；未向 3700/3600/8000 发请求；未执行 docker；未读写 `api/.data_store/`。

---

## 结论

1. **P0 · R06-001** 余额是「先查后改」的无锁写入，并发扣费会丢失更新：实测 5 笔并发扣款后 `users.balance_micro` 只减了 1 笔，而账本记了 5 笔，两边永久对不上。
2. **P0 · R06-002** `cost_daily` 主键是 `(day, upstream_model)`（不含 `currency`），而 `refresh_cost_daily` 按 `(model, currency)` 分桶：同一模型同一天既有失败请求（币种空串）又有成功请求（USD）时，两桶撞同一主键，SQLAlchemy 把「删+插」折叠成批量 UPDATE，后一桶直接覆盖前一桶 —— 当日该模型的金额从 49345 micro 归零（Lead 线索 L5 的实质是数据丢失，不只是告警）。
3. **P0 · R06-003** 用量事件与两本账都靠**模型名称**而不是 id 关联公开模型与上游模型：改名即失联、重名即错账；Lead 站点 A 实测 88 条 `glm-5.3` 的 charge 全部记到同名手写公开模型上，而实际服务它们的是 3 个不同上游的 4 个不同上游模型（Lead 线索 L2 的存储面根因）。
4. **P0 · R06-004** 日志关键词检索用 SQLite 专属的 `GLOB` 算子（`log_query.py:320`），而 `docker-compose.yml` 的生产部署跑 PostgreSQL 16 —— 任何裸关键词检索在生产库上是 `operator does not exist` 的 500。
5. **P1 · R06-005** SQLite 不开 `PRAGMA foreign_keys`，全库 7 条外键在 SQLite 上全是摆设；同一段删除代码在 PostgreSQL 上会因外键失败（`upstream_prices` → `upstream_models`、`api_keys` → `users`）。
6. **P1 · R06-006** `gateway_usage_events.raw_json` 无任何留存策略，实测真实流量下整表 **565 字节/行**（其中 raw_json 平均 300 字节），按 1000 req/min 约 **24 GB/月**，且日志检索要扫它。
7. **P1 · R06-007** `process_billing` 把整张 `gateway_usage_events`（连同每行的 `raw_json`）读进内存，计费 pass 是 O(全表)。
8. **P1 · R06-008** `init_db` 的退役清理顺序（先 DROP COLUMN 后 DROP TABLE）对 PostgreSQL 不成立，会在旧库启动时抛未捕获异常。
9. **P1 · R06-009** 没有任何 schema 版本标记（无 `alembic_version`、无 `schema_version`），schema 演进全靠 `init_db` 的「加列 / 删列 / 删表」三件套；这层无法表达改类型、改约束、改列名。
10. **P1 · R06-010** 日聚合按 **UTC 日**切桶，报表按**报表时区**（`app_settings.timezone`，默认 Asia/Shanghai）切桶，两者永远对不齐。

（P2 级中值得单独一提的是 **R06-011**：`app_settings.base_currency` 是**死设置** —— 运营在界面上改它没有任何代码读，计费读的是环境变量 `Settings.report_currency`；GLOSSARY §5 说「运营设置 base_currency 可改 CNY」，与实现不符。）

---

## 发现清单

| ID | 严重度 | 目标标签 | 现象 | 证据 | 根因 | 建议方向 | 置信度 |
|---|---|---|---|---|---|---|---|
| R06-001 | P0 | 稳定 / 安全 | 并发扣费丢失更新，账本与 `users.balance_micro` 永久不一致 | `evidence/06-db-schema/pg_parity.txt` §3：5 线程并发 `deduct_for_charge` 各 100000 micro → `balance_micro=900000`（应为 500000），账本 5 行 delta 合计 -500000，5 行 `balance_after_micro` 全是 900000 | `balances._apply_delta` 做「读 ORM 对象 → `user.balance_micro = user.balance_micro + delta` → 写回」，无版本列、无 `WHERE balance_micro = 旧值` 守卫、无 `SELECT ... FOR UPDATE`；全仓 `version_id_col` / `with_for_update` 命中数为 0 | 余额改用原子 SQL `UPDATE users SET balance_micro = balance_micro + :delta WHERE id = :id RETURNING balance_micro`；或加 `version` 列做乐观锁 | 高（已实测复现） |
| R06-002 | P0 | 稳定 / 整齐 | `cost_daily` 同日同模型的金额被静默抹掉 | `evidence/06-db-schema/l5_verdict.txt`、`l5_sql.txt`：刷新 `2026-11-17` 后 `('2026-11-17','umdle98d7…',1,0,'')` 取代了原来的 `(4,49345,'USD')`；SQL 日志显示 SQLAlchemy 把 delete+insert 折叠成 executemany UPDATE，同一 PK 被后写的一桶覆盖 | `CostDailyORM` 主键 `(day, upstream_model)` 不含 `currency`，但 `refresh_cost_daily`（`usage_ingest.py:646`）按 `(upstream_model_id, currency)` 分桶；失败请求 `currency=""`（`usage_ingest.py:489-494`），成功请求 `currency="USD"`（:533） | 把 `currency` 纳入 `cost_daily`/`user_daily` 主键，或分桶键去掉 `currency` 并只保留一种基准币；两者必居其一。`user_daily` 同一模式（`usage_ingest.py:686`），今天是侥幸没触发（charge 币种恒为 USD） | 高（已实测复现，机制已由 SQL 日志钉死） |
| R06-003 | P0 | 稳定 / 整齐 | 用量事件/账本按名称关联模型，公开模型改名即失联、同名即错账 | `evidence/06-db-schema/l2_attribution.txt`、`l2_wrong_model.txt`（Lead 站点 A 真实流量）：`provider` 出现协议名 `openai`(27)/`anthropic`(8)；`charge_entries.public_model_id` NULL 19 条、`cost_entries.upstream_model_id` NULL 20 条；88 条 `glm-5.3` 的 charge 全部记到手写公开模型 `glm-5.3`，而实际服务方是 3 个上游的 4 个上游模型；15 个上游模型名跨 2–3 个上游重名 | `usage_ingest.py:558`（`cache.public_model(row.public_model)` 名字查）、`usage_ingest.py:399-412`（`_resolve_cost_target` 按名字候选 + 「第一个 enabled 匹配」兜底，`select(UpstreamModelORM)` 无 ORDER BY）；`public_models.name` 有唯一约束但 `upstream_models.name` 没有，`(upstream_id, name)` 也没有 | 事件表落 `public_model_id` / `upstream_model_id` 三个可空 id 列（外键），名称只留作展示快照；给 `upstream_models` 加 `UNIQUE(upstream_id, name)`；`_resolve_cost_target` 的兜底改成确定性的 | 高（已在真实流量上量化） |
| R06-004 | P0 | 稳定 | 裸关键词日志检索在 PostgreSQL 上必然 500 | `api/src/l05_service/log_query.py:318-321`：`expression.op("GLOB")("*[^ -~]*")`；调用点 `routers_ops.py:351` → `keyword_prefilter` → `_haystack_fallback` → `_non_ascii`；生产库是 `postgresql+psycopg://…@db:5432`（`docker-compose.yml:32`） | `GLOB` 是 SQLite 文件匹配算子，PostgreSQL 无此算子；该表达式没有方言分支 | 换成方言中立写法（`~ '^[ -~]*$'` 正则，或 `translate()`/`octet_length` 比较），或按方言分支；本机无 PostgreSQL 可测，**静态分析，未在 PostgreSQL 上实测** | 高（代码路径确定；SQL 方言事实确定） |
| R06-005 | P1 | 稳定 / 整齐 | SQLite 上外键形同虚设；同样的删除代码在 PostgreSQL 上会失败 | `evidence/06-db-schema/pg_parity.txt` §1：`PRAGMA foreign_keys` 默认 `0`；打开后删 `upstream_models`（有 6 条 `upstream_prices` 指向它）→ `FOREIGN KEY constraint failed`；删带 `api_keys` 的 `users` → 同样失败。`make_engine`（`base.py:16-22`）只设 `check_same_thread=False`，从不设该 pragma | 全库只有 7 条外键且无一条 `ON DELETE CASCADE`；`delete_upstream`（`upstream_ops.py:988-1026`）删密钥/探测/模型但**不删 `upstream_prices`**；`delete_upstream_model`（`crud.py:530-552`）同样不删 | 补 `PRAGMA foreign_keys=ON`（SQLite 连接初始化事件）；给 `upstream_prices.upstream_model_id` 等加 `ON DELETE CASCADE`；把级联责任写进删除代码 | 高（SQLite 侧实测；PostgreSQL 侧静态分析） |
| R06-006 | P1 | 性能 / 稳定 | 用量事件只增不删，且每行带原始附件 | `evidence/06-db-schema/measurements.txt` §D；site-a 实测 `gateway_usage_events` 占 167936 bytes / 297 行 = **565 字节/行**，`raw_json` 平均 300.3 字节、最大 1932 字节；`l07_jobs/log_cleanup.py:93` 只清 `request_attempts`，注释明写「usage events / ledger rows are never retention」；`grep` 全仓无 `gateway_usage_events` 的删除路径 | 事件表同时承担「不可变事实」与「可搜索原始记录」两个职责，ADR-021 的 `log_retention_days` 只作用于基座网关自己的日志库 | 拆表：`gateway_usage_events` 只留归一化事实列，`raw_json` 落到独立的 `usage_event_payloads` 并挂留存；或给事件表加分区/按天归档 | 高（实测） |
| R06-007 | P1 | 性能 | 计费 pass 把整张事件表读进内存 | `usage_ingest.py:282` `events = session.scalars(select(GatewayUsageEventORM)).all()`；`_BillingCache.__init__`（:83-114）再全量拉 `upstreams`/`upstream_models`/`public_models`/`upstream_prices`；`usage_ingest.py:276-281` 把两张结果表的 `gateway_event_id` 全量读成 set | 「把每事件一次 SQL 换成每批常数次 SQL」的优化只换了方向没换量级：批大小固定为全表 | 计费改成按时间窗/游标增量处理（只处理上次计费水位之后的事件）；`_BillingCache` 的参考表加载加 TTL 或按需 | 高（代码路径确定；量级推断） |
| R06-008 | P1 | 稳定 | 旧库在 PostgreSQL 上启动会失败 | `base.py:59-64` 的顺序是 `create_all → _ensure_additive_columns → _backfill → _drop_retired_columns → _drop_retired_tables`；`_RETIRED_COLUMNS` 含 `upstreams.vendor_id` 等旧 FK 列，而 `vendors` 表在 `_drop_retired_tables` 里**之后**才删；SQLite 分支（`base.py:107-114`）显式跳过被 FK 约束的列，PostgreSQL 分支没有这个跳过 → `ALTER TABLE upstreams DROP COLUMN vendor_id` 会因 FK 依赖报 `DependentObjectsStillExist`；`base.py:120-123` 只 `except OperationalError`，而该错误在 SQLAlchemy 里不是 `OperationalError` | 退役清理是为 SQLite 写的，对 PostgreSQL 的依赖顺序没有处理 | 先删引用方表/约束再删被引用列；或按方言分支；或直接用迁移工具接管（见重设计选项） | 中高（SQLAlchemy 异常映射需在真 PostgreSQL 上确认；**静态分析，未在 PostgreSQL 上实测**） |
| R06-009 | P1 | 整齐 / 可诊断 | 没有 schema 版本标记 | `base.py:48-66` 的 `init_db` 是唯一的 schema 演进机制（加列 / 删列 / 删表）；`api/scripts/` 下 4 个脚本全是**数据**迁移（多密钥、优先级语义、角色改名、用户合并），只有 `app_settings` 里的 `multikey_semantics` / `priority_semantics` 两个数据标记；无 `alembic_version` 表 | `init_db` 只能表达「加一列」「删一列」「删一张表」，改类型 / 改约束 / 改列名都要手写 SQL | 引入 Alembic（基线怎么定见 §5）；在此之前至少加一张 `schema_migrations` 表记录已执行的 DDL 步骤 | 高 |
| R06-010 | P1 | 整齐 | 日聚合与报表的「天」口径不同 | `usage_ingest._day_of`（:250-252）与 `_day_bounds`（:255-259）用 UTC；`aggregates.report_timezone`（:147-162）读 `app_settings.timezone`（seed 写 `Asia/Shanghai`）；`aggregates._local_ms_expr`（:293-302）按报表时区做偏移后再整除出本地小时/日键 | 一张表用 UTC 日、一套接口用本地日；跨 UTC 日界线的请求在两边落到不同的桶 | 日聚合的 `day` 改成本地日 + 记录 `tz`；或统一走 UTC 并在报表侧转换 | 高 |
| R06-011 | P2 | 整齐 | `base_currency` 是死设置 | `settings_schema.py:68` 把它列为运营设置字段，`routers_meta.put_settings`（:88-124）会写进 `app_settings`；但 `grep` 全仓**没有任何代码读 `app_settings["base_currency"]`**；计费读的是 `get_settings().report_currency`（`prices.py:241`、`aggregates.py:308`、`bills.py:51`，来自环境变量） | 两套币种设置并存，界面写的那套没人看 | 要么让代码读 `app_settings`（运营可改，符合 GLOSSARY §5），要么把该字段从设置页摘掉 | 高 |
| R06-012 | P1 | 整齐 / 稳定 | 25 张表只有 7 条外键 | `evidence/06-db-schema/` 的 schema dump：`upstream_keys.upstream_id`、`upstream_models.upstream_id`、`model_targets.public_model_id`、`model_targets.upstream_model_id`、`api_keys.user_id`、`upstream_prices.upstream_model_id`、`admin_sessions.admin_id`；**没有**：`charge_entries.user_id/api_key_id/public_model_id`、`cost_entries.upstream_model_id`、`ledger_entries.user_id/ref_id`、`gateway_usage_events.api_key_id`、`request_attempts.*`、`availability_rules.scope_id`、`users.parent_user_id` | 账本与事件表全部靠 id 字符串关联却无 FK 约束，删除用户/上游/密钥后历史事实的去向无人保证 | 给两本账与事件表补 FK（配合 `ON DELETE SET NULL` 或 `RESTRICT`） | 高 |
| R06-013 | P1 | 整齐 | 关键唯一约束缺失 | 无唯一约束的：`upstream_models.name` / `(upstream_id, name)`（site-a 有 15 个模型名跨 2–3 个上游重名）、`model_targets(public_model_id, upstream_model_id)`（同一公开模型重复成员）、`api_keys(user_id, name)`、`upstream_prices(upstream_model_id, item, version)`、`availability_rules.scope_id`、`ledger_entries(ref_type, ref_id)`（一条 charge 只应有一条账）、`users.name` | 唯一性只靠应用层的 `ensure_unique_name`（`crud.py:48-55`）兜，且只覆盖 `upstreams.name` / `public_models.name` | 用数据库约束表达「同一用户下同名密钥」「同一公开模型下重复成员」「一条 charge 一条账」 | 高 |
| R06-014 | P1 | 稳定 / 可诊断 | 用量拉取游标、任务状态、策略配置、护栏、MCP、去重状态全挤在 `app_settings` 键值表 | `usage_pull.CURSOR_KEY = "usage_cursor"`（`usage_pull.py:18`）存 AG 的游标字符串；`log_cleanup.LOG_CLEANUP_LAST_RUN_KEY`、`models_dev` / `status_notice` 的 last-run 键、`priority_migration.SEMANTICS_KEY`、`policy_store` 的 `policy_config`/`guardrail_config`/`mcp_config`、`playground_identity` 的身份键 —— 全部是 `app_settings` 的一行 TEXT JSON | 键值表没有类型、没有历史、没有并发语义（`put_setting` 是「读-改-写」，`repository.py:75-82`）；游标与业务配置混在一起，无法对游标做「原子推进 + 单调性」约束 | 游标/任务状态单独建 `job_cursors` / `job_runs` 表（带 `updated_at_ms`、`last_value`、`monotonic` 约束）；策略配置保留在键值表但加 schema 版本字段 | 高 |
| R06-015 | P2 | 整齐 | 死表与死列 | 死表：`charge_prices`（ORM 类仍在，`create_all` 仍建表，但只有 `repository.py:96` 的 `CHARGE_PRICE_REPO` 引用它，全仓无第二处 —— ADR-020 已整书退役）。死列：`users.admin_user_id`（仅 `migrate_unify_users.py` 写，服务层不读不写）、`public_models.cooldown_until_ms`（ADR-025/027 禁止公开模型冷却，`availability.py:289` 直接拒绝创建该 scope 的 cooldown 规则；两个库实测该列全为 0）、`upstreams.api_key_enc`（ADR-026 已退役，但 `upstream_ops.py:159-166` 仍作为旧库回退读取路径）、`upstream_prices` 中 ADR-030 已不用的 `vendor_id`/`upstream_model` 旧列（只在 `_RETIRED_COLUMNS` 里）。死绑定：`COST_DAILY_REPO`/`USAGE_EVENT_REPO`/`FX_REPO`/`CHARGE_PRICE_REPO` 四个 `CrudRepository` 实例化后无人使用 | 退役只做了「逻辑退役」，没做「物理退役」 | 物理删表删列 + 删死绑定；`api_key_enc` 的回退读取路径在确认无旧库后一并删 | 高（逐条用读写路径证明） |
| R06-016 | P2 | 整齐 | `cost_daily` 是只写不读的表 | `grep CostDailyORM` 的全部命中：`orm.py`、`repository.py:100`（死绑定）、`usage_ingest.py`（写）、`base.py`（退役清理）、`seed_demo.py`（写）。**没有任何 API 端点读它**；`user_daily` 有读（`routers_usage.py:146` `GET /admin/usage/daily`） | ADR-022 说聚合在 SQL 层即时算，`cost_daily` 这个派生读模型被 ADR-022 取代但没删 | 要么接一个读端点（成本日聚合），要么删表 | 高 |
| R06-017 | P2 | 稳定 | seed 把演示事件写到「未来」，且演示日聚合与生产算法不一致 | `seed_demo.py:448-460`：`start_day = datetime.now(UTC).replace(hour=0,…)`，第 0 天的事件被放在当天 08:00–23:59 UTC —— 当前 UTC 时间早于 08:00 时就是未来时间。site-a 实测 23 条未来事件、seed 库 27 条（Lead 线索 L8 已复现）。**更严重**：`seed_demo.py:223-231` 的注释明写「`refresh_cost_daily` … 按 currency 分桶而表主键是 (day, upstream model)，所以 `process_billing` 会撞 UNIQUE 约束」，seed 于是把 `refresh_cost_daily`/`refresh_user_daily` 猴补丁成空函数（:595-598），改用自己的 `_rebuild_daily`（按 `(day, model)` 分桶、合并币种） | seed 知道生产代码有 bug 并绕开，于是演示数据与生产行为**永远对不上**，golden 测试也钉的是 seed 的数 | 修 R06-002 后去掉猴补丁，让 seed 走生产路径；seed 的时间生成改为「过去 7×24 小时」而非「当天 08:00 起」 | 高（已复现；生产算法差异由 seed 注释 + 本票实测双向印证） |
| R06-018 | P2 | 整齐 | `app_settings` 一张表承载异构负载 | 13 个键（seed 库）里混着：策略/护栏/MCP 三份大 JSON 配置、`usage_cursor` 游标、四个 last-run 标记、两个币种设置、时区、留存天数、限额、`active_revision` 指针、`priority_semantics` 迁移标记、`ag_access_log_llm` 开关。类型靠 `settings_schema.coerce_setting` 逐键校验，游标/标记类键完全无类型；无历史（覆盖写），无版本号 | 一个键值表被当成「配置表 + 状态表 + 游标表 + 迁移标记表」四用 | 按用途分表（配置 / 运行状态 / 游标 / 迁移标记），每张表带自己的类型与版本 | 高 |
| R06-019 | P2 | 性能 | `my_spend` 把区间明细全量载入 Python 循环 | `bills.py:190-221`：`select(ChargeEntryORM).where(created_at_ms 区间)` 全量取回，再在 Python 里按 bucket / user / model 三个维度累加 | ADR-022 明写「禁止把区间明细全量载入 Python 循环」，`my_spend` 违反了自己的 ADR | 改成 SQL GROUP BY（按 `created_at_ms` 的本地桶键 + `user_id` + `public_model_id` 三次聚合） | 高 |
| R06-020 | P2 | 整齐 | `Numeric(18,6)` 在 SQLite 上是浮点 | `pg_parity.txt` §2：`cost_input_per_1m=0.3` 的 `typeof` 是 `real`，`markup=1.2` 是 `real`；PostgreSQL 的 `NUMERIC(18,6)` 是精确十进制 | SQLite 的 NUMERIC 亲和性落到 REAL | 价格列改用整数（与「金额一律整数 micro」的口径一致，ADR-011）而不是 Decimal 列 | 高 |
| R06-021 | P2 | 性能 | `config_revisions.artifact` 每次下发存一份完整渲染产物 | site-a 实测 12 条修订、artifact 合计 300966 字节（平均 25080、最大 43198）；dbstat 里 `config_revisions` 占 311296 bytes，是全库最大的表（比 297 行的 `gateway_usage_events` 还大） | 每次 apply 存全量 YAML，无留存策略 | artifact 存压缩或存差量；或只留最近 N 版 + 归档 | 高（实测） |
| R06-022 | P2 | 性能 | 高频查询的查询计划 | `evidence/06-db-schema/measurements.txt`：全表扫描的有 A1（全时段计数 + `COUNT(DISTINCT)` 临时 B 树）、A3/A4（分位取位 `ORDER BY` 临时 B 树）、A5/A6（按天/小时分组的临时 B 树）、A7/A8（两本账的 `GROUP BY currency` 临时 B 树）、B2/B3（关键词 LIKE 扫 `raw_json`）、C2/C3/C4/C5/C6/C10/C11/C12/C13（全表扫描）。用到索引的：A2/B1/B4/B5（`ix_gateway_usage_events_started_at_ms`）、A9（`ix_cost_entries_gateway_event_id`）、C1（`sqlite_autoindex`）、C7/C8/C9（`sqlite_autoindex_cost_daily_1` / `ix_ledger_entries_user_id`） | `gateway_usage_events` 只有 `started_at_ms` 与 `api_key_id` 两个索引；报表的本地时间桶键是表达式，无法走索引；日志关键词是 `LIKE '%x%'`，无法走索引 | 按报表与日志的实际查询形状补索引（本地日/小时生成列、模型名列）；或引入物化汇总表 | 高（实测） |
| R06-023 | P2 | 整齐 | 尝试链与用量事件之间只有约定没有约束 | `request_attempts.correlation_key` 与 `gateway_usage_events.correlation_key` 都是 VARCHAR(64) 字符串，无 FK、无唯一性约束；`request_attempts` 主键 `(correlation_key, attempt_no)`，但 `usage_ingest` 的事件行不保证 `correlation_key` 非空（默认空串），空串会聚成一大组假「链」 | ADR-028 定义了「尝试链」，但存储上没有把它和事件绑住 | `correlation_key` 改 UUID 或加外键到事件表的 `event_id`；空串改 NULL | 高 |
| R06-024 | P2 | 稳定 | SQLite 没有任何 pragma 调优 | `make_engine`（`base.py:16-22`）只设 `check_same_thread=False`；全仓无 `journal_mode=WAL`、无 `busy_timeout`、无 `pool_size`/`max_overflow`；`aggregates.ensure_report_indexes`（:237-254）在**请求会话自己的连接**上跑 `CREATE INDEX IF NOT EXISTS`（DDL 会拿写锁） | 引擎构造只考虑了「能不能连上」 | 连接初始化事件里统一设 `journal_mode=WAL`、`busy_timeout`、`foreign_keys=ON`；把 DDL 移出请求路径 | 高 |
| R06-025 | P2 | 整齐 | 金额列与「基准币种」的关系没有被表结构表达 | `cost_entries.currency` / `charge_entries.currency` / `ledger_entries.currency` 都可为「空串」（失败请求、空币种），而 `fx_snapshots` 的 PK 是 `(currency, as_of_ms)`；`money.convert`（`money.py:46-48`）把空币种当作「未知」返回 `None`；`aggregates._money_case`（:344-364）却把未知币种折算成 **0** | 两套「未知币种」语义并存：一处返回 None（诚实的未知），一处返回 0（静默当零） | 统一为「未知」，在 SQL 侧用 `SUM(...) FILTER (WHERE currency = :base)` 区分「本币合计」与「未折算合计」 | 高 |
| R06-026 | P2 | 整齐 | 日聚合表的 `estimate_note` 是常量 | `orm.py:445` / `:460` 的 `estimate_note` 默认值恒为 `"cache tokens folded into input"`，`refresh_*_daily` 不写这个列（走 ORM 默认） | 常量列 | 删列或在真要标注估算时再写 | 高 |
| R06-027 | P2 | 整齐 | `users.updated_at_ms` 在余额变动时不更新 | `balances._apply_delta`（:56-72）只改 `balance_micro`；全仓 `user.updated_at_ms = ` 只有 `routers_auth.py:137/159`（改密/偏好）与 `auth.py:374` | 该列被当成「行版本」用但实际不维护 | 随 R06-001 一起：要么加 `version` 做乐观锁，要么明确 `updated_at_ms` 只记配置变更并改名 | 高 |
| R06-028 | P3 | 整齐 | 表名与列名口径混杂 | `cost_daily.upstream_model`（VARCHAR 255）实际存的是 `upstream_models.id`，不是名字；`user_daily.user_id` 存 id；`cost_entries.upstream_model_id` 存 id —— 同一件事三种写法 | 列名沿用旧版语义没跟上 | 重设计时统一「id 列叫 `<x>_id`」 | 高 |
| R06-029 | P3 | 整齐 | `estimate_note` 之外，`total_tokens` 等冗余列无一致性约束 | `gateway_usage_events.total_tokens` 与 `input_tokens + output_tokens` 没有 CHECK；`cost_entries.input_tokens` 是「input + cache_read + cache_write」而列名只叫 `input_tokens`（`usage_ingest.py:474`） | 冗余列靠应用层保证 | 加 CHECK 约束或把缓存折叠显式化（拆列 + 视图） | 高 |

---

## 专项测量

### 3.1 逐表盘点（25 张表，seed 后临时库 schema dump）

证据：`evidence/06-db-schema/site/audit.db`（seed 后的隔离临时库），schema 由 `PRAGMA table_info / index_list / foreign_key_list` 全量导出。

| # | 表 | 用途 | 主键 | 唯一约束 | 外键（on_delete） | 索引 | 可空列 | JSON 存 TEXT 的列 | 谁写 | 谁读 | 删父行时 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `upstreams` | 上游接入实体 | `id` | `name` | — | `name` | — | `transforms_json`, `api_key_enc`(死) | crud / upstream_ops | crud / upstream_ops / rendering | `delete_upstream` 删密钥/探测/模型，**不删 `upstream_prices`**（PG 上 FK 失败） |
| 2 | `upstream_keys` | 上游凭据（每把一个 AG provider） | `id` | — | `upstream_id → upstreams.id` (NO ACTION) | `upstream_id`, `created_at_ms` | — | `key_enc`, `last_test_json` | upstream_ops | upstream_ops / rendering | 随上游显式删除 |
| 3 | `upstream_probes` | 连通性/发现结果（追加） | `id` | — | **无**（`upstream_id` 只是索引列） | `upstream_id` | `models_json` | `models_json`, `message` | upstream_ops | upstream_ops | `delete_upstream` 显式删 |
| 4 | `upstream_models` | 上游模型行 = 进价与倍率的现行权威（ADR-020） | `id` | **无**（`(upstream_id,name)` 也无） | `upstream_id → upstreams.id` | `upstream_id` | `cost_input_per_1m`, `cost_output_per_1m` | `parameters_json` | crud / models_dev / auto_public | pricing / usage_ingest / rendering / availability | `delete_upstream_model` **不删 `upstream_prices`**（PG 上 FK 失败） |
| 5 | `public_models` | 对外别名层 | `id` | `name` | — | `name` | — | — | crud / auto_public | pricing / usage_ingest / rendering / availability | `delete_public_model` 显式删 `model_targets` |
| 6 | `model_targets` | 公开模型 ↔ 上游模型成员 | `id` | **无**（重复成员允许） | `public_model_id → public_models.id`, `upstream_model_id → upstream_models.id` | 两个 FK 列 | — | — | crud | rendering / availability / pricing | 随公开模型显式删除 |
| 7 | `users` | 唯一用户行（消费者 + 控制台账号） | `id` | `username` | — | `username`(uniq), `parent_user_id`, `admin_user_id`(死) | `username`, `parent_user_id`, `admin_user_id` | — | crud / auth / balances | 到处 | **无删除端点**；`api_keys` 有 FK 指向它（PG 上删用户会失败） |
| 8 | `api_keys` | 客户端密钥（密文 + sha256） | `id` | `key_hash` | `user_id → users.id` | `user_id` | — | `key_enc` | client_keys / crud | auth / usage_ingest / log_query | 随用户（PG FK 失败） |
| 9 | `availability_rules` | 可用性唯一写入权威 | `id` | **无** | **无**（`scope_id` 只是索引列） | `scope_id` | `recurrence`, `expires_at_ms`, `schedule_json` | `schedule_json` | availability | availability / rendering / job | 无级联；删模型后规则成为孤儿（`scope_id` 悬空） |
| 10 | `gateway_usage_events` | 归一化用量事实（追加） | `event_id` | — | **无**（`api_key_id` 无 FK） | `started_at_ms`, `api_key_id` | `api_key_id`, `is_stream` | **`raw_json`**（+`error`） | usage_ingest | 报表 / 日志检索 / 账单 | 无删除路径；**无留存** |
| 11 | `request_attempts` | 上游尝试（ADR-028） | `(correlation_key, attempt_no)` | — | **无** | `(correlation_key, started_at_ms)` | `status_code` | `error_message` | attempts | attempts / 日志抽屉 | 唯一有留存策略的表（`log_cleanup`） |
| 12 | `upstream_prices` | 缓存价版本书（ADR-020 唯一例外） | `id` | **无**（`(upstream_model_id,item,version)` 无） | `upstream_model_id → upstream_models.id` | `upstream_model_id`, `effective_from_ms` | — | — | prices | prices / usage_ingest | **无级联**；删模型留孤儿（PG FK 失败） |
| 13 | `charge_prices` | **已退役**（ADR-020） | `id` | — | **无** | `public_model_id`, `effective_from_ms` | — | — | 无 | 无（只有死绑定 `CHARGE_PRICE_REPO`） | — |
| 14 | `cost_entries` | 上游成本账 | `id` | `gateway_event_id` | **无** | `gateway_event_id`(uniq) | `upstream_model_id`, `amount_micro` | — | usage_ingest | 报表 / 账单 / 待补价 | 无 |
| 15 | `charge_entries` | 下游收费账 | `id` | `gateway_event_id` | **无**（`user_id`/`api_key_id`/`public_model_id` 均无 FK） | `gateway_event_id`(uniq), `user_id` | `user_id`, `api_key_id`, `public_model_id`, `amount_micro` | — | usage_ingest | bills / aggregates / 待补价 | 无 |
| 16 | `ledger_entries` | 余额变动账（ADR-011） | `id` | **无**（`(ref_type,ref_id)` 无） | **无** | `user_id`, `kind`, `ref_id` | `ref_id` | `note` | balances | 账本页 / 对账 job | 无 |
| 17 | `cost_daily` | 成本日聚合（派生读模型） | `(day, upstream_model)` | — | — | — | — | `estimate_note`(常量) | usage_ingest / seed | **无任何读方** | — |
| 18 | `user_daily` | 营收日聚合 | `(day, user_id)` | — | — | — | — | `estimate_note`(常量) | usage_ingest / seed | `GET /admin/usage/daily` | — |
| 19 | `fx_snapshots` | 手工汇率 | `(currency, as_of_ms)` | — | — | — | — | `source` | prices / routers_billing | prices / bills / aggregates | 追加不删 |
| 20 | `config_revisions` | 下发留档 | `id` | — | — | — | `previous_revision_id` | `artifact`（25KB/行）, `error_detail`, `validation_note` | rollout | routers_config / 前端 | 无 |
| 21 | `admin_roles` | 角色定义 | `id` | `key` | — | `key`(uniq) | — | `permissions_json` | roles | rbac | 内置不可删 |
| 22 | `admin_sessions` | 控制台会话 | `id` | `token_hash` | `admin_id → users.id` | `token_hash`(uniq), `expires_at_ms`, `admin_id` | `revoked_at_ms` | — | auth | auth | 随用户（PG FK 失败） |
| 23 | `model_dev_snapshots` | models.dev 本地快照 | `(provider, model)` | — | — | `fetched_at_ms` | — | `params_json`, `pricing_json` | models_dev | models_dev | 整体替换 |
| 24 | `app_settings` | 键值表（配置 + 游标 + 任务状态 + 迁移标记） | `key` | — | — | — | — | `value_json` | 到处 | 到处 | 无 |
| 25 | `audit_logs` | 审计日志（追加） | `id` | — | — | — | — | `detail_json` | crud / balances / rollout | `GET /admin/audit-logs` | **无留存**（`audit_retention_days` 设了但没人读） |

**约束总账**：25 张表、**7 条外键、全部 NO ACTION、零 CASCADE**；**4 个有效唯一约束**（`upstreams.name`、`public_models.name`、`users.username`、`api_keys.key_hash`）+ 2 个复合 PK 内建的唯一性（`cost_entries.gateway_event_id`、`charge_entries.gateway_event_id`）。**零 CHECK 约束、零 `version` 列、零 `ON UPDATE` 语义**。

### 3.2 查询计划表

证据：`evidence/06-db-schema/measurements.txt`（`EXPLAIN QUERY PLAN`，SQLite 3.53.1，seed 后 252 行事件 / 245 行 charge / 252 行 cost 的库）。

| 场景 | 查询（简化） | 查询计划 | 判定 |
|---|---|---|---|
| 报表·全时段计数 | `SELECT COUNT(*), SUM(input_tokens), COUNT(DISTINCT started_at_ms/60000) FROM gateway_usage_events` | `SCAN gateway_usage_events` + `USE TEMP B-TREE FOR count(DISTINCT)` | **全表扫描 + 临时 B 树** |
| 报表·24h 窗口计数 | `… WHERE started_at_ms >= ? AND < ?` | `SEARCH USING COVERING INDEX ix_gateway_usage_events_started_at_ms` | 走索引 |
| 报表·p95 取位 | `SELECT duration_ms … ORDER BY duration_ms LIMIT 1 OFFSET 200` | `SCAN` + `USE TEMP B-TREE FOR ORDER BY` | **全表扫描 + 排序**（ADR-022 明写的取位法，无索引可依） |
| 报表·p99 窗口内取位 | 同上加窗口 | `SEARCH USING INDEX ix_…_started_at_ms` + `USE TEMP B-TREE FOR ORDER BY` | 窗口走索引，排序仍是临时 B 树 |
| 报表·按天分组 | `GROUP BY substr(datetime(started_at_ms/1000,'unixepoch'),1,10)` | `SCAN USING COVERING INDEX` + `USE TEMP B-TREE FOR GROUP BY` | **表达式分组，无法走索引** |
| 报表·本地小时分组（Asia/Shanghai） | `GROUP BY (started_at_ms+28800000)/3600000` | `SCAN USING COVERING INDEX` + `USE TEMP B-TREE FOR GROUP BY` | 同上；生产里是 offset CASE 表达式，更不可能走索引 |
| 账单·成本汇总 | `SELECT currency, SUM(amount_micro) FROM cost_entries WHERE created_at_ms BETWEEN … GROUP BY currency` | `SCAN cost_entries` + `USE TEMP B-TREE FOR GROUP BY` | **全表扫描**（`cost_entries` 无 `created_at_ms` 索引） |
| 账单·收费汇总 | 同上（`charge_entries`） | `SCAN charge_entries` + `USE TEMP B-TREE FOR GROUP BY` | **全表扫描** |
| 账单·活跃币种 | `… FROM cost_entries c JOIN gateway_usage_events e ON e.event_id=c.gateway_event_id WHERE e.started_at_ms BETWEEN …` | `SEARCH e USING INDEX ix_…_started_at_ms` + `SEARCH c USING INDEX ix_cost_entries_gateway_event_id` + `USE TEMP B-TREE FOR DISTINCT` | 走索引 + 临时去重 |
| 日志·默认列表 | `SELECT * FROM gateway_usage_events ORDER BY started_at_ms DESC LIMIT 50` | `SCAN USING INDEX ix_…_started_at_ms` | 走索引（倒序扫描） |
| 日志·关键词预筛 | `WHERE lower(raw_json) LIKE '%glm%'` | `SCAN gateway_usage_events` | **全表扫描 + 扫 TEXT 附件** |
| 日志·模型名过滤 | `WHERE lower(public_model) LIKE … OR lower(upstream_model) LIKE …` | `SCAN gateway_usage_events` | **全表扫描**（两列无索引） |
| 日志·状态码 + 窗口 | `WHERE http_status BETWEEN … AND started_at_ms >= ?` | `SEARCH USING INDEX ix_…_started_at_ms` | 走索引 |
| 日志·按密钥 | `WHERE api_key_id = ?` | `SEARCH USING INDEX ix_gateway_usage_events_api_key_id` | 走索引 |
| 日志·尝试链 | `SELECT * FROM request_attempts WHERE correlation_key = ?` | `SEARCH USING INDEX ix_request_attempts_correlation_start` | 走索引 |
| 摄取·幂等批量查 | `WHERE event_id IN (…)` | `SEARCH USING COVERING INDEX sqlite_autoindex_gateway_usage_events_1` | 走主键索引 |
| 计费·已计价集合 | `SELECT gateway_event_id FROM cost_entries` | `SCAN USING COVERING INDEX` | **全量扫描** |
| 计费·事件主循环 | `SELECT * FROM gateway_usage_events` | `SCAN gateway_usage_events` | **全表扫描 + 全量载入内存**（见 R06-007） |
| 计费·参考表 | `SELECT * FROM upstream_models` | `SCAN upstream_models` | 全表扫描（表小，可接受） |
| 计费·日聚合区间 | `SELECT * FROM cost_entries WHERE created_at_ms BETWEEN …` | `SCAN cost_entries` | **全表扫描**（无 `created_at_ms` 索引） |
| 日聚合·删当天 | `SELECT * FROM cost_daily WHERE day = ?` | `SEARCH USING INDEX sqlite_autoindex_cost_daily_1` | 走主键索引 |
| 账本·用户账列表 | `WHERE user_id IN (…) ORDER BY created_at_ms DESC LIMIT 50` | `SEARCH USING INDEX ix_ledger_entries_user_id` + `USE TEMP B-TREE FOR ORDER BY` | 走索引 + 排序 |
| 账本·对账求和 | `SELECT user_id, SUM(delta_micro) FROM ledger_entries GROUP BY user_id` | `SCAN USING INDEX ix_ledger_entries_user_id` | 全表扫描 |
| 账单·待补价 | `SELECT * FROM cost_entries WHERE status = 'unpriced'` | `SCAN cost_entries` | **全表扫描**（`status` 无索引） |
| 账单·我的花费（R06-019） | `SELECT * FROM charge_entries WHERE created_at_ms BETWEEN … ORDER BY created_at_ms, id` | `SCAN charge_entries` + `USE TEMP B-TREE FOR ORDER BY` | **全表扫描 + 排序** |
| 聚合·user_daily 列表 | `SELECT * FROM user_daily LIMIT 50` | `SCAN user_daily` | 全表扫描（表小） |

### 3.3 留存与增长表

| 表 | 增长源 | 现有留存策略 | 实测体积 | 无留存的后果 |
|---|---|---|---|---|
| `gateway_usage_events` | 每次上游调用一行，只增 | **无**（`log_cleanup` 明写「usage events / ledger rows are never retention」） | site-a 真实流量：**565 字节/行**（`raw_json` 平均 300.3、最大 1932）；252 行 seed 库 raw_json 平均 50.4 | 1000 req/min ≈ 1.44 M 行/日 ≈ **814 MB/日、24 GB/月**；日志检索每次全表扫 |
| `cost_entries` / `charge_entries` | 每事件各一行 | 无 | site-a：charge 69632 B / 262 行 ≈ 266 B/行 | 与事件表同速增长 |
| `ledger_entries` | 每笔余额变动一行 | 无 | site-a：49152 B / 270 行 ≈ 182 B/行 | 对账 job 每次全表求和 |
| `audit_logs` | 每次写操作一行 | **无**（`audit_retention_days` 在设置页可改，但**没有任何代码读它**） | seed 库 61 行 | 无限增长 |
| `config_revisions` | 每次下发一行 | 无 | site-a：12 行 / 300966 B artifact（平均 25080、最大 43198）；dbstat 里占 311296 B，是全库最大表 | 每下一次发 +25 KB |
| `upstream_probes` | 每次探测一行 | 无 | — | 无限增长 |
| `request_attempts` | 每尝试一行 | **有**：`log_cleanup` 按 `log_retention_days`（默认 30 天）删 | — | 唯一被清理的事实表 |
| `app_settings` | 固定键集 | 覆盖写 | 13 键 | 无历史（改过什么查不到） |
| `cost_daily` / `user_daily` | 按天重建（先删后插） | 重建时覆盖当天 | seed 库 78 / 35 行 | 只增不删的天数会累积 |
| `fx_snapshots` | 每次手工汇率追加 | 无 | 1 行 | 小 |
| `model_dev_snapshots` | 每日同步时整体替换 | 替换 | 0 行 | 小 |

**表体积实测（site-a，dbstat）**：`gateway_usage_events` 167936 B / 297 行 = 565 B/行；`charge_entries` 69632 B；`ledger_entries` 49152 B；`cost_entries` 40960 B；`config_revisions` 311296 B；全库 1224704 B。

---

## 可立即执行的小修

低风险、不改对外契约、可单独派工（**注意：用户已裁定本目录数据可重置，表结构可以大胆重设计；以下小修是「先止血、不等大重构」的选项**）。

1. **R06-002 止血（半天）**：把 `refresh_cost_daily` 的分桶键从 `(upstream_model_id, currency)` 改为 `(upstream_model_id,)`，并把 `currency` 列写成基准币种；或反过来把 `currency` 加进 `cost_daily`/`user_daily` 的主键。**验证**：用 `evidence/06-db-schema/scripts/l5_verdict.py` 重跑，金额不再从 49345 归零。
2. **R06-001 止血（半天）**：`_apply_delta` 改成原子 SQL `UPDATE users SET balance_micro = balance_micro + :delta WHERE id = :id RETURNING balance_micro`（SQLite 3.35+ 与 PostgreSQL 都支持 RETURNING），`balance_after_micro` 取返回值。**验证**：`pg_parity.py` 的 5 线程用例改成 balance=500000、5 行 `balance_after_micro` 递减。
3. **R06-003 止血（1 天）**：`_resolve_cost_target` 的兜底改成确定性（按 `upstream_id` 排序取第一个），并在 `gateway_usage_events` 上加 `public_model_id` / `upstream_model_id` 两个可空 id 列，摄取时按 id 落库（可空，不加 FK 以免历史数据受限）。
4. **R06-004 止血（2 小时）**：`log_query._non_ascii` 换成方言中立写法（`~ '^[ -~]*$'` 正则，SQLite 与 PostgreSQL 都支持）。
5. **R06-005 止血（1 小时）**：`make_engine` 里给 SQLite 连接加 `PRAGMA foreign_keys=ON`（先确认不会让旧库启动失败）。
6. **R06-006 止血（半天）**：给 `gateway_usage_events.raw_json` 加一条保留期（可复用 `log_retention_days`），或先只把 `raw_json` 超过 N 字节的行清空。
7. **R06-015 清理（半天）**：物理删 `charge_prices` 表 + `ChargePriceORM` + `CHARGE_PRICE_REPO`；删 `users.admin_user_id`（先跑完 `migrate_unify_users.py`）；删 `public_models.cooldown_until_ms` 与 `COST_DAILY_REPO`/`USAGE_EVENT_REPO`/`FX_REPO` 三个死绑定。
8. **R06-011 止血（1 小时）**：把 `base_currency` 从设置页字段里去掉，或让 `prices.py`/`aggregates.py`/`bills.py` 改读 `app_settings`。
9. **R06-017 止血（1 小时）**：`seed_demo.py:448-460` 的时间生成改为「过去 7×24 小时」；去掉 `refresh_*_daily` 猴补丁（依赖 R06-002 先修）。
10. **R06-024（1 小时）**：SQLite 连接初始化统一设 `journal_mode=WAL` + `busy_timeout`；把 `ensure_report_indexes` 的 DDL 移出请求路径。

---

## 待用户裁决

> 选型留给决策票「迁移机制与表结构重设计幅度」。本节给三档方案的事实底稿与代价，**不做选择**。

### 5.1 三档重设计选项

#### 档 A · 保守（只补约束与修 bug，不动表语义）

**改哪些表**：`cost_daily`/`user_daily` 主键加 `currency`；`upstream_models` 加 `UNIQUE(upstream_id, name)`；`model_targets` 加 `UNIQUE(public_model_id, upstream_model_id)`；`api_keys` 加 `UNIQUE(user_id, name)`；`ledger_entries` 加 `UNIQUE(ref_type, ref_id)`（`ref_id` 非空时）；补 4 条缺失外键（`charge_entries.user_id/api_key_id/public_model_id`、`cost_entries.upstream_model_id`）并全部 `ON DELETE SET NULL`；`gateway_usage_events` 加 `public_model_id`/`upstream_model_id` 两个可空 id 列；`users` 加 `version` 列；删 `charge_prices` 表与 `users.admin_user_id` / `public_models.cooldown_until_ms` 列。

**影响的模块与端点**：`l05_service/usage_ingest.py`（分桶键、落 id）、`l05_service/balances.py`（乐观锁）、`l05_service/crud.py` + `upstream_ops.py`（删除顺序）、`l06_api/routers_usage.py`（`GET /admin/usage/daily` 返回结构）、`l05_service/prices.py` / `aggregates.py` / `bills.py`（币种口径）。**对外契约不变**。

**迁移代价**：低。数据可重置 → 直接改 ORM + 重建库即可，不需要数据迁移脚本。

**对 PostgreSQL 的影响**：需要 `ON DELETE SET NULL` 才能让历史事实不被删除挡住；补外键时旧库若有孤儿要手工清。

**与 ADR 的冲突**：**无**。ADR-011/020/030 的口径都不动。

#### 档 B · 中度（把「事实表」与「派生表」分开，事件落 id 而非名称）

**改哪些表**：
- `gateway_usage_events`：`raw_json` 拆到新表 `usage_event_payloads(event_id PK, payload TEXT, bytes INT)`，事件表只留归一化列；加 `public_model_id` / `upstream_model_id` / `api_key_id` 三个 id 列（带 FK），`public_model`/`upstream_model`/`provider` 降级为「当时的名称快照」列并改名 `*_name_snapshot`；加 `day_local` 生成列（按报表时区）供日聚合与报表用。
- `cost_daily` / `user_daily`：主键改为 `(day, tz, <model_or_user>)`；`cost_daily` 接一个读端点或直接删（ADR-022 说聚合在 SQL 层）。
- `app_settings` 拆成 `app_settings`（运营配置，带 `schema_version`）+ `job_cursors`（游标，带 `updated_at_ms`、`monotonic`）+ `job_runs`（last-run 标记）+ `schema_migrations`（版本标记）。
- 新增 `usage_event_retention` 策略表（按表设留存期）。
- 补齐外键与唯一约束（档 A 的全部）+ `ledger_entries` 加 `version`/`updated_at_ms`。

**影响的模块与端点**：`usage_ingest`（写路径重写）、`aggregates`（本地日桶）、`log_query`（`raw_json` 改从 payload 表读，或改全文索引）、`bills.my_spend`（改 SQL GROUP BY）、`l07_jobs/*`（游标换表）、`routers_meta`（设置读写）、`GET /admin/logs`（关键词检索的存储面变了，可能要引 SQLite FTS5 / PostgreSQL tsvector）。

**迁移代价**：中。数据可重置 → 库可直接重建；但**代码面**改动大（写路径 + 读路径 + job + 前端契约的字段名）。

**对 PostgreSQL 的影响**：收益最大 —— `raw_json` 可换成 `JSONB` + GIN 索引（比 SQLite 的 LIKE 预筛强一个量级），日桶可建表达式索引；`FOR UPDATE` / `RETURNING` 天然可用。

**与 ADR 的冲突**：
- **与 ADR-022 冲突（部分）**：ADR-022 规定报表聚合一律 SQL GROUP BY、且 `daily_aggregates` 是未落地名。若档 B 保留并强化 `cost_daily`/`user_daily` 派生表，就与 ADR-022「聚合在 SQL 层即时算」的口径相反。**建议**：ADR-022 增补一条「允许按天物化」并同步修订 GLOSSARY §5 里 `daily_aggregates` 那一行（GLOSSARY 现在写的表名 `daily_aggregates` 两边都不存在，**本身就是一处文档漂移**）。
- **与 ADR-005 冲突（轻微）**：ADR-005 假定事件表是唯一事实源；拆 payload 表不违反，但「ADR-005 链路描述中的 `daily_aggregates` 系未落地名」需要一并修订。
- **与 ADR-028 不冲突**：`request_attempts` 保持归一化事实。
- **与 ADR-011 / ADR-020 / ADR-030 不冲突**。

#### 档 C · 激进（重写数据层：id 化 + 事件溯源 + 迁移工具接管）

**改哪些表**：
- 全部事件与账目行改成 **id 关联 + 名称快照**：`gateway_usage_events` 带 `public_model_id`、`upstream_model_id`、`api_key_id`、`upstream_key_id`（ADR-026 说「按密钥归因不可得」，这里要付代价才能拿到）；`cost_entries`/`charge_entries` 的 `upstream_model_id`/`public_model_id`/`user_id` 全部加 FK + `ON DELETE RESTRICT`（历史事实不允许级联删除）。
- 金额账本改成 **append-only + 物化余额**：`ledger_entries` 是唯一事实，`users.balance_micro` 变成缓存列并由 job 重建（余额不再是权威，ledger 是）——这与 ADR-007「用户余额为权威值」冲突，**必须显式改 ADR**。
- 引入 `usage_events` 的 **按天分区/归档**（PostgreSQL declarative partitioning，或 SQLite 按天文件）；`raw_json` 走 `JSONB` + GIN；日志检索换 PostgreSQL tsvector。
- `app_settings` 全拆；引入 **Alembic** 管理 schema；`init_db` 退役为「仅开发环境 create_all」。
- 加 `outbox` / `idempotency_keys` 表支撑摄取与扣费的 exactly-once。

**影响的模块与端点**：全部数据读路径（`usage_ingest`、`aggregates`、`bills`、`prices`、`log_query`、`attempts`）+ 全部写路径（`balances`、`crud`、`upstream_ops`、`availability`、`policy_store`）+ `l07_jobs` 全部 + 前端契约（用量明细、成本/营收看板、日志检索、账本页）。

**迁移代价**：高。代码面接近一次重写；数据可重置让**数据迁移**成本为零，但**回归验证**成本很高。

**对 PostgreSQL 的影响**：收益最大也最彻底（分区、JSONB/GIN、tsvector、`FOR UPDATE`、真正的外键图）。SQLite 侧只能退而求其次（无分区、无 JSONB、GIN），**SQLite 与 PostgreSQL 的能力差距会进一步拉大** —— 如果未来 SQLite 只用于开发/演示，需要接受两套行为。

**与 ADR 的冲突（显式列出）**：
- **与 ADR-007 冲突**：ADR-007 写「用户平台：`ledger_entries` 记充值/扣减，**用户余额为权威值**」。档 C 把余额降级为缓存 → **与 ADR-007 冲突**，需要用户重新裁定「余额 vs 账本谁是权威」。这是档 C 最大的决策点。
- **与 ADR-011 冲突（轻微）**：ADR-011 强调「每条账带 `price_version_id`，改价不重算历史」——档 C 的 id 化不影响这条。
- **与 ADR-004 / ADR-027 冲突（轻微）**：档 C 若保留 `availability_rules` 唯一权威 + 投影列，需同步把 ADR-004 的「投影列不得删除」改成「投影列随迁移一并删除」，否则两处口径打架。
- **与 ADR-019 冲突（轻微）**：ADR-019 明确「`admin_users` 表与 `users.admin_user_id` 关联退役」，档 C 物理删 `admin_user_id` 是**执行** ADR-019 而非冲突。
- **与 ADR-020 冲突（可选）**：若档 C 把价格也改成「事件行内嵌价格快照」，就不再有 `upstream_prices` 缓存价书 → **与 ADR-020「缓存价是唯一例外，仍从 `upstream_prices` 读」冲突**。

### 5.2 引入 Alembic 的接入路径与基线（不替用户决定要不要用）

**接入路径（四步，每步都能独立停下）**：

1. **装依赖 + 建基线（不动现有库）**：`alembic init` 生成 `alembic.ini` + `migrations/env.py`；`env.py` 从 `l04_repo.orm.Base.metadata` 取 `target_metadata`；**基线 = 当前 HEAD 的 ORM 形状**。写一个空的 baseline revision（`op.create_table` 全量镜像，或更省事：`revision --autogenerate` 生成后人工核对），并在 `env.py` 里把 `include_object` 过滤掉 `Base.metadata` 里那些「服务层不再写」的表（`charge_prices`）。
2. **双轨期（最关键）**：保留 `init_db`，但让它在检测到 `alembic_version` 表存在时**只做只读校验**（比对 `Base.metadata` 与库的实际形状，缺列就报错而不是偷偷 ADD COLUMN）。这样老库不受影响，新库走 Alembic。
3. **切换点**：删掉 `base.py` 里的 `_ensure_additive_columns` / `_drop_retired_columns` / `_drop_retired_tables` / `_backfill_usage_correlation_key` / `_ensure_username_index` / `_ensure_model_markup_default` 六个补丁函数，改由 `alembic upgrade head` 承担。
4. **收尾**：`seed_demo.py` 不再 DROP 重建，而是 `alembic upgrade head` + 灌数据。

**基线怎么定（三个选项）**：

- **基线选项 1 · 以当前 ORM 形状为基线**：一个 revision 包含现有 25 张表。适合「库可以随时重置」的现实 —— 所有环境一起 upgrade 到 head。**代价**：历史库要一次性 jump（`alembic stamp head` + 手工比对），没有细粒度路径。
- **基线选项 2 · 以「零号基线」为起点**：从空库建起，第一个 revision 建全部表。适合纯新建环境。**代价**：与现存库无对应关系，老库只能 stamp。
- **基线选项 3 · 双基线**：保留一条「legacy stamp」路径（`alembic stamp legacy_base`）表示「这库是 Alembic 之前建的」，再用一个 `upgrade` revision 承载本次重设计（改表 / 加约束 / 拆表）。**代价**：需要写一条真实的数据迁移 revision（本票场景下因为数据可重置，可以把数据迁移写成「只迁结构、不迁数据」+ 重新 seed）。

**本票的推荐**：基线选项 3 —— 一条 `legacy_base` stamp + 一条承载重设计的 revision，配合「数据可重置」把数据迁移简化为重新 seed。理由：这样 Alembic 的第一条真迁移就是「重设计」这一件事，语义干净；也避免为历史 mock 库写无意义的逐版本路径。

**不引入 Alembic 的替代方案（若用户裁定不用）**：在 `app_settings` 里加一张 `schema_migrations(step TEXT PRIMARY KEY, applied_at_ms INT)` 表，`init_db` 改成「按有序步骤列表执行，每步一个事务，成功后记一行」。代价：仍要自己写 DDL 步骤、仍没有 downgrade、仍没有「当前库是哪个版本」的标准查询。

### 5.3 需要用户裁决的其他问题

1. **余额的权威是 `users.balance_micro` 还是 `ledger_entries`？**（档 C 要用，必须裁定；ADR-007 现在写的是余额权威。）**本票推荐**：维持 ADR-007（余额权威 + 原子 UPDATE + 对账 job 兜底），因为它改动最小，且与「实时拦截/停机」的诉求一致。
2. **`cost_daily` 是接一个读端点还是删？**（现在只写不读。）**本票推荐**：删。ADR-022 已把报表口径移到 SQL 即时聚合，留着只会让两套数字不一致 —— 而且 R06-002 就是它带来的。
3. **`public_models.cooldown_until_ms` 这类投影列要不要物理删？**（ADR-004 说「规则和列都不删」。）**本票推荐**：在重设计档里一并删，ADR-004 补一条修订注记说明是随重设计清理的。
4. **日志检索要不要引 PostgreSQL 全文索引？**（当前是 `LIKE` 全表扫 + Python JSON 精确匹配。）**本票推荐**：若目标库是 PostgreSQL，用 `tsvector` + GIN；若是 SQLite，用 FTS5。两者都要在档 B 里定，因为 SQLite 与 PostgreSQL 的方案不同。
5. **演示数据是否允许留在「未来」？**（L8 已复现。）**本票推荐**：不允许 —— 未来事件会压住真实新请求的默认排序，并让「今日」报表口径失真。

---

## 局限与未覆盖

1. **未在 PostgreSQL 上实测**：本机没有可用测试库（用户的库在 WSL/Docker 里，红线禁止触碰）。R06-004（GLOB）、R06-008（`init_db` 退役顺序与异常类型）、R06-005（删除路径的 FK 失败）三条结论均标注「**静态分析，未在 PostgreSQL 上实测**」；其中 R06-004 的 SQL 方言事实是确定的（PostgreSQL 无 `GLOB` 算子），R06-008 的异常类型需在真库上确认 SQLAlchemy 对 `DependentObjectsStillExist` 的映射。
2. **未跑全量 pytest**（按研究约定 §5.1，全量由 R08 票统一跑）。本票只做了针对具体约束的脚本级验证。
3. **未起 HTTP 服务**：本票不需要用户平台进程，结论全部来自 seed 后临时库 + Lead 站点 A 临时库的只读查询 + 代码路径分析，因此**没有占用任何端口，也没有起过任何后台进程**。
4. **`cost_daily` 的日聚合正确性只在 SQLite 上验证**：R06-002 的机制（SQLAlchemy 把 delete+insert 折叠成 executemany UPDATE）已在 SQL 日志中钉死，但「PostgreSQL 上同样的 UPDATE 折叠是否产生同样的覆盖」未实测（SQLAlchemy 的 UOW 是方言无关的，但未实测）。
5. **未评估基座网关 SQLite（AG 自己的 `ag-data.db`）的表结构**：本票只审用户平台库；基座网关请求日志表由适配层拥有，属 05/08 票范围。
6. **未测并发下的 SQLite 锁行为**：`busy_timeout` 未设时写锁冲突的实际表现未在多进程下实测（R06-024 结论基于代码事实）。
7. **`bills.my_spend` 的 Python 循环规模影响未量化**（R06-019）：给出了代码路径与 ADR-022 的冲突，未给出实际耗时的基线测量。
8. **`raw_json` 增长是外推**：565 字节/行来自 Lead 站点 A 的 297 行真实流量（含 43 个自动暴露模型的流量特征），按 1000 req/min 外推，未做长期采样。
9. **`users` 没有删除端点**：因此「删用户后历史事件/账本的去向」只从表结构与外键图推断，未找到实际调用路径。

---

## 证据索引

### 文件路径

| 路径 | 内容 |
|---|---|
| `.scratch/system-overhaul/evidence/06-db-schema/site/audit.db` | seed 后的隔离临时库（252 用量事件 / 245 charge / 252 cost / 78 cost_daily / 35 user_daily / 61 audit_logs / 13 app_settings） |
| `.scratch/system-overhaul/evidence/06-db-schema/site/ag-config/` | 隔离环境变量指向的配置目录（未使用） |
| `.scratch/system-overhaul/evidence/06-db-schema/scripts/l5_repro.py` | R06-002 复现：Identity map 告警 + 撞键分组统计 |
| `.scratch/system-overhaul/evidence/06-db-schema/scripts/l5_verdict.py` | R06-002 裁定：刷新后 `cost_daily` 实际内容对比（49345 → 0） |
| `.scratch/system-overhaul/evidence/06-db-schema/scripts/l5_sql.py` | R06-002 机制：抓取折叠成 executemany UPDATE 的原始 SQL |
| `.scratch/system-overhaul/evidence/06-db-schema/scripts/l2_attribution.py` | R06-003 归因形态：公开模型分布、provider 分布、NULL 归属统计 |
| `.scratch/system-overhaul/evidence/06-db-schema/scripts/l2_wrong_model.py` | R06-003 错账判定：charge 归属的公开模型成员是否含实际服务模型 |
| `.scratch/system-overhaul/evidence/06-db-schema/scripts/pg_parity.py` | R06-001 / R06-005 / R06-020：并发扣费、外键开关、NUMERIC 存储类型 |
| `.scratch/system-overhaul/evidence/06-db-schema/scripts/measure.py` | 查询计划表 + 体积与增长测量 |
| `.scratch/system-overhaul/evidence/06-db-schema/measurements.txt` | 上述 measure.py 的完整输出（A/B/C 三组查询计划 + D 组体积） |
| `.scratch/system-overhaul/evidence/06-db-schema/pg_parity.txt` | 上述 pg_parity.py 的完整输出 |
| `.scratch/system-overhaul/evidence/06-db-schema/l2_attribution.txt` | 上述 l2_attribution.py 的完整输出 |
| `.scratch/system-overhaul/evidence/06-db-schema/l2_wrong_model.txt` | 上述 l2_wrong_model.py 的完整输出 |
| `.scratch/system-overhaul/evidence/06-db-schema/work/` | 复现脚本的工作副本（`l5.db` / `l5b.db` / `l5sql.db` / `pgparity.db`），均为 seed 库的拷贝 |

只读参考（未修改）：`.scratch/system-overhaul/evidence/lead-sites/site-a/audit.db`（Lead 站点 A：297 条真实基座网关流量 + seed 演示数据）。

### 起止端口

**本票没有起任何进程、没有占用任何端口。** 未使用 3896 / 4396（分配给本票的端口未使用，因为本票的结论全部可由临时库只读查询得到，无需起用户平台）。未向 3700 / 3600 / 8000 / 3891 / 3892 / 3893 / 3894 / 3895 / 3897 / 3898 / 3801 / 3802 / 3805 / 3808 发任何请求。收尾时用 `netstat -ano` 确认无本票遗留的监听进程。

### 运行过的命令

```bash
# 隔离临时库（seed）
ROOT="C:/Users/microsoft/worksapce/webdev/slipstream-agentgateway"
S="$ROOT/.scratch/system-overhaul/evidence/06-db-schema/site"; mkdir -p "$S/ag-config"
PY="$ROOT/api/.venv/Scripts/python.exe"
export PYTHONPATH="$ROOT/api/src" PYTHONUTF8=1 PYTHONIOENCODING=utf-8
export SLIPSTREAM_DATABASE_URL="sqlite:///$S/audit.db"
export SLIPSTREAM_DATA_PLANE_CONFIG_DIR="$S/ag-config"
export SLIPSTREAM_AG_DB_PATH="$S/ag-config/ag-data.db"
export SLIPSTREAM_WEB_DIST_DIR="$ROOT/web/dist"
export SLIPSTREAM_JOBS_ENABLED=0
export SLIPSTREAM_ADMIN_USERNAME=admin SLIPSTREAM_ADMIN_PASSWORD=audit-admin-pass
export SLIPSTREAM_SECRET_KEY=audit-only-secret-key SLIPSTREAM_COOKIE_SECURE=0
export SLIPSTREAM_AG_BINARY="" SLIPSTREAM_AG_LLM_PORT=0 SLIPSTREAM_AG_TRACE_PORT=4396
cd "$ROOT/api" && "$PY" scripts/seed_demo.py

# 只读 schema dump / 查询计划 / 体积
api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/06-db-schema/scripts/measure.py \
  | tee .scratch/system-overhaul/evidence/06-db-schema/measurements.txt

# 复现与裁定脚本（全部只操作 evidence/06-db-schema/work/ 里的 seed 库拷贝）
api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/06-db-schema/scripts/l5_repro.py
api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/06-db-schema/scripts/l5_verdict.py
api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/06-db-schema/scripts/l5_sql.py
api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/06-db-schema/scripts/l2_attribution.py \
  | tee .scratch/system-overhaul/evidence/06-db-schema/l2_attribution.txt
api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/06-db-schema/scripts/l2_wrong_model.py \
  | tee .scratch/system-overhaul/evidence/06-db-schema/l2_wrong_model.txt
api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/06-db-schema/scripts/pg_parity.py \
  | tee .scratch/system-overhaul/evidence/06-db-schema/pg_parity.txt

# 收尾确认端口未占用
netstat -ano | grep -E "3896|4396"
```

### 关键源码位置（相对仓库根，行号以当前工作树为准）

| 事实 | 位置 |
|---|---|
| `init_db` 的六步流程与退役清单 | `api/src/l04_repo/base.py:48-66`、`:76-83`（`_RETIRED_COLUMNS`）、`:130-133`（`_RETIRED_TABLES`） |
| 引擎只设 `check_same_thread`，无 pragma | `api/src/l04_repo/base.py:16-22` |
| `cost_daily` 主键不含 currency | `api/src/l04_repo/orm.py:433-445` |
| `user_daily` 主键不含 currency | `api/src/l04_repo/orm.py:448-460` |
| 全库仅有的 7 条外键 | `api/src/l04_repo/orm.py:70,116,165,168,229,346,532` |
| 事件表按名称落库 | `api/src/l05_service/usage_ingest.py:558`（`cache.public_model(row.public_model)`） |
| 成本归因的「第一个 enabled 匹配」兜底 | `api/src/l05_service/usage_ingest.py:399-412` |
| 分桶键含 currency 的日聚合 | `api/src/l05_service/usage_ingest.py:646`、`:686` |
| 告警出处（flush） | `api/src/l05_service/usage_ingest.py:667` |
| 余额先查后改 | `api/src/l05_service/balances.py:56-72` |
| 对账 job 全表求和 | `api/src/l05_service/balances.py:190-214` |
| 计费 pass 全量载入事件 | `api/src/l05_service/usage_ingest.py:282` |
| SQLite 专属 GLOB 算子 | `api/src/l05_service/log_query.py:318-321` |
| 关键词扫描的 Python 精确匹配 | `api/src/l06_api/routers_ops.py:163-185` |
| UTC 日桶 | `api/src/l05_service/usage_ingest.py:250-259` |
| 报表时区来自 app_settings | `api/src/l05_service/aggregates.py:147-162` |
| `base_currency` 无读取方 | `api/src/l05_service/settings_schema.py:68`；写 `api/src/l06_api/routers_meta.py:89-121`；读 report_currency 的地方 `prices.py:241`、`aggregates.py:308`、`bills.py:51` |
| 游标存 app_settings | `api/src/l05_service/usage_pull.py:18`、`:22-29` |
| 事件表无留存 | `api/src/l07_jobs/log_cleanup.py:93` |
| 公开模型冷却被拒 | `api/src/l05_service/availability.py:289` |
| `delete_upstream` 不删 `upstream_prices` | `api/src/l05_service/upstream_ops.py:988-1026` |
| `delete_upstream_model` 不删 `upstream_prices` | `api/src/l05_service/crud.py:530-552` |
| seed 知道日聚合 bug 并绕开 | `api/scripts/seed_demo.py:223-231`、`:595-603` |
| seed 把事件放到未来 | `api/scripts/seed_demo.py:448-460` |
| 生产库是 PostgreSQL | `docker-compose.yml:32` |
| `my_spend` 全量载入 Python | `api/src/l05_service/bills.py:190-221` |

## 勘误（2026-11-25 核对全部材料时）

- R06-014 引的 `usage_pull.py:18`：`CURSOR_KEY` 在 `api/src/l05_service/usage_pull.py` 第 17 行（第 18 行是空行）。
