# 06 · 数据库表结构与数据层审计

Type: research
Status: claimed
Blocked by: 无

## Question

现行表结构、约束、索引、标识口径、留存与迁移方式里，哪些在拖累稳定、性能与整齐？如果要重新设计，有哪几档方案，各自的代价是什么？

## 范围与方法

用户已裁定：本目录数据可重置，表结构可以大胆重设计。本票只出事实与方案选项，选型留给决策票「迁移机制与表结构重设计幅度」。只读仓库，不改代码、不跑带 `--apply` 的迁移脚本。需要实测时按研究约定 §5 自起实例（端口 3896 与 4396），或在 `evidence/06-db-schema/` 里对临时库做查询。

代码范围：`api/src/l04_repo/`（`orm.py`、`base.py`、`repository.py`），`api/src/l05_service/` 里所有读写路径（重点 `usage_ingest.py`、`aggregates.py`、`log_query.py`、`bills.py`、`balances.py`、`pricing.py`、`prices.py`、`availability.py`、`policy_store.py`、`settings_schema.py`），`api/scripts/` 下的 seed 与四个迁移脚本，`docs/contracts/billing.md`。

**逐表盘点**：每张表的用途、主键、唯一约束、外键、索引、可空性、JSON 存在 TEXT 里的字段、谁写谁读、删除时的级联行为。标出已退役或疑似死掉的列与表（例如 `upstreams.api_key_enc`、`users.admin_user_id`、`upstream_probes`、`charge_prices`），用读写路径证明是否真的无人使用。

**完整性**：缺的唯一约束与外键（上游模型在同一上游下同名、同一公开模型下重复成员、同一用户下同名密钥等）；删除上游或用户后历史事件、账本、尝试链的去向；用名称而不是 id 做关联的字段在改名后的归属表现。

**金额与币种**：Decimal 列在 SQLite 上的实际存储与精度；整数微单位金额的换算与舍入；基币种切换时余额、账本、日聚合会怎样；汇率表的口径与 W9 默认 USD 之后是否还有用；日聚合表在混合币种下的正确性；余额与 `balance_after_micro` 在并发下的一致性。

**时间**：全部用毫秒时间戳整数带来的利弊；日桶字符串按哪个时区切；冷却窗口、报表、会话过期各用哪个时钟。

**性能**：拿 seed 后的临时库，对报表、日志检索、摄取、账单、余额的高频查询逐条 `EXPLAIN QUERY PLAN`，找出全表扫描与临时表排序；每条用量事件附带原始 JSON 文本的体积与增长；各表的留存策略（哪些只增不删）；连接与 pragma 设置（WAL、busy timeout、连接池）。

**SQLite 与 PostgreSQL 的差异**：类型映射、`DROP COLUMN`、大小写敏感的模糊匹配、upsert 写法、事务隔离（先查后改的余额扣减、重算账本、并发下发）在两种库上的行为；测试套件是否只在 SQLite 上跑过。

**演进方式**：`init_db` 的建表、回填、退役清理，加上四个独立迁移脚本的现状；在旧库上启动新版的各种顺序会怎样；有没有统一的版本标记；引入 Alembic 的接入路径与基线怎么定。

**配置即数据**：策略、护栏、MCP、运营设置、任务游标、去重状态都放在 `app_settings` 键值表里，带来的类型、校验、历史与并发问题。

## 产出

`research/06-db-schema.md`，按研究约定 §3 的结构。「专项测量」里给逐表盘点表、查询计划表、留存与增长表。另外给两到三档重设计选项（保守、中度、激进），每档写清改哪些表、影响哪些模块与端点、迁移代价、对 PostgreSQL 的影响；标明哪些提案与 ADR-004、007、011、020 冲突。
