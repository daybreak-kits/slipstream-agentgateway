# W10 · W2 表结构与数据层 交底

- 前置读物：[`w10-00-basics.md`](w10-00-basics.md)。W0、W1 已完成。
- 规格：[`w10-w2-target-schema.md`](w10-w2-target-schema.md)，逐表逐列，照它做。
- 决策：ADR-031、032、033；ADR-007、011、013、020、030 的修订注记；ADR-040 第 3 条（余额不足即停用）；ADR-039 第 6 条（待补价）；ADR-036（模型试验身份）；ADR-019 的修订注记（数据边界）；ADR-044 第 4 项（客户看不到上游）。术语见 `docs/GLOSSARY.md` 第 5 节。
- 开工条件（缺了不要开工，在回执里写明）：
  1. psycopg 已经在依赖清单里；alembic 现在还不在。用户已在 2026-11-25 同意。把 alembic 加进 `api/pyproject.toml` 的运行时依赖（ADR-032），然后把两样装进 `api/.venv`。
  2. PostgreSQL 测试库（环境变量 `SLIPSTREAM_TEST_DATABASE_URL`）：由 2.0 的工位开工时按通用约定第 3 节在 WSL 的 Docker 里起（用户 2026-11-25 裁定），连接串写进回执，后面三个工位直接用。万一连不上，基线只要求 SQLite 全绿，可以先行；丁没有它做不了。
  3. W1 全部做完，包括 CI 工作流（票 32）与 Docker 实测加部署说明（票 38）。基线与 CI 工作流都要改依赖清单，后面几波都要改 README 与环境变量示例，所以不让它们与票 38 同时进行（2026-11-25 第二轮核对时定）。依赖锁文件那张票（36）除外，它什么时候做完都行。
- 顺序：先做 **2.0 基线**，一个工位，不拆。基线提交之后进第一轮，甲与乙并行，丙等乙提交后开工；丁收在最后，等甲、乙、丙都提交之后再做。（2026-11-25 核对时更正：原先写的是「第一轮甲、乙、丁并行，第二轮丙」，与丁的验收对不上——PostgreSQL 在全文检索（丙-1）做完之前不可能全绿。）
- 与实施票的对应：2.0 是票 39；甲-1 是票 40，甲-2、甲-3 与甲-7 是票 41，甲-4 与甲-5 是票 42，甲-6 是票 43；乙-1 到乙-4 是票 44，乙-5 是票 45；丙-1 是票 46，丙-2 到丙-4 是票 47；丁是票 48。

## 要达成的结果

1. 17 张表的新结构，由 Alembic 建，启动时自动迁移到最新。
2. 五条 P0 里的四条在这一波修好：归因、并发扣款、PostgreSQL 上的日志检索、客户越权。另有两个新发现也在这里修好：余额用完不会停、待补价不会补算。
3. SQLite 与 PostgreSQL 的测试都全绿。
4. 表结构的三道闸门进 CI。

---

## 2.0 基线（一个工位）

目标：新表结构立起来，Alembic 接管，现有功能在新结构上原样跑得通，SQLite 全绿。这一步只换「东西存在哪里」，不改业务口径。归因规则、余额停用、待补价这些留给后面的工位。

### 2.0-1 接上 Alembic

- 新增 `api/alembic.ini`、`api/alembic/env.py`、`api/alembic/script.py.mako`、`api/alembic/versions/0001_baseline.py`。
- `api/pyproject.toml` 的 `dependencies` 里加上 alembic（它是运行时依赖，服务启动时要迁移）。psycopg 那一行已经有了，不动。
- 加完之后锁文件会过期（2026-11-25 第三轮核对时补）：票 36 已经提交过锁文件的话，这里要重跑一次冻结任务，新锁文件由用户取回后提交；不然镜像里没有 alembic，启动时的迁移会失败。票 36 还没做的不用管，到时冻出来的自然含它。
- `env.py` 里 `target_metadata` 指向 `l04_repo.orm.Base.metadata`；数据库地址取自应用配置（`get_settings().database_url`），测试里可以传入别的地址。
- 启动时的迁移：`api/src/l04_repo/base.py` 的 `init_db` 改成「程序内执行 `alembic upgrade head`」。删掉它的六个补丁函数（`_ensure_additive_columns`、`_backfill_usage_correlation_key`、`_drop_retired_columns`、`_drop_retired_tables`、`_ensure_username_index`、`_ensure_model_markup_default`）与两个退役清单（`_RETIRED_COLUMNS`、`_RETIRED_TABLES`）。
- W1 留下的启动检查里，「表结构迁移到最新」是必要项，在这里接上。
- 以后每一次改表都新增一个带编号的迁移版本，不改旧版本。本波还会有第二个版本（丙的索引与全文索引）。

### 2.0-2 重写表结构

重写 `api/src/l04_repo/orm.py`，17 张表以规格为准。要点：

- **声明表间关系。** 有外键的地方两边都写 `relationship()`，用 `back_populates` 对应。父到子的那一侧声明级联（ORM 的 `cascade="all, delete-orphan"`，数据库的 `ondelete="CASCADE"`）。这样 SQLAlchemy 会按依赖关系排插入顺序，不再按类名字母序。
- **级联删除先同步做。** 删除上游或模型时，历史由数据库的级联删除在同一个请求里带走。ADR-033 说数据量大时要放到后台任务里做、不挡住请求；要不要改，等 W6 在基准库上量过「删一个挂着大量历史的模型」的耗时再定（超过 2 秒就挪到后台任务）。W2 不做异步删除（2026-11-25 核对时补）。
- **SQLite 的外键生效。** 打开外键检查（连接初始化时执行 `PRAGMA foreign_keys=ON`），同时打开 WAL 与 `busy_timeout`。忙等待设成 35 秒：W4 的保存流程开着事务等基座网关确认，最长 30 秒（2026-11-25 核对时补的数值）。
- **版本号。** 8 张可编辑的表每一行带 `version`（整数，从 1 起）与 `updated_at_ms`。本波只加列。「保存时带上版本号、对不上就拒绝」的接口行为在 W3 做。
- **余额流水只追加。** 两种数据库都建触发器，禁止对 `ledger_entries` 做 `UPDATE` 与 `DELETE`，在迁移里建。
- **价目改成整数。** 每百万词元的价格用整数微单位（1 美元是 1,000,000 微单位，0.3 美元就是 300000）。倍率用整数万分比（1.2 倍是 12000）。原来的带小数的列在 SQLite 上实际按浮点存，这是顺带修掉的问题。演示数据、测试数据里的价格同步换算。
- **用户表的角色列**改成 32 位，加外键指向 `admin_roles.key`；删掉有用户在用的角色时数据库会拒绝。
- **可用性规则**的归属从「范围类型加编号」两个文本列，改成四个可空的外键列（上游、上游模型、公开模型、成员），四列里恰好一列有值。检查约束的写法两种数据库不同，迁移里按方言分支。
- **用量事件**加上规格里的新列：公开模型与上游模型的 id（外键，删对方时级联删）、请求上游模型、上游接入点的名字、密钥名称快照；`api_key_id` 加外键，删密钥时置空；成本组与收费组两组列。原来的 `provider` 列改名 `upstream_name`。
- **尝试链**与用量事件之间不建外键（规格 §3 有原因）。
- **索引**先建规格里点名的：用量事件的 `started_at_ms`、`api_key_id`、`public_model_id`、`upstream_model_id`、`correlation_key`；尝试链的 `(correlation_key, started_at_ms)` 与 `recorded_at_ms`；审计日志的 `created_at_ms`；余额流水的 `(user_id, created_at_ms)`。其余等丙按实际查询补。

### 2.0-3 旧东西的去处

**删掉的表与列**：`cost_daily`、`user_daily`、`charge_prices`、`cost_entries`、`charge_entries`、`upstream_prices`、`upstream_keys`、`upstream_probes`、`fx_snapshots`、`model_dev_snapshots`、`app_settings`；冷却的两个投影列（`upstream_models.cooldown_until_ms`、`public_models.cooldown_until_ms`）；`upstreams.api_key_enc`；`users.admin_user_id`。连同它们的仓储绑定、只被它们用的函数一起删：`refresh_cost_daily`、`refresh_user_daily`、`migrate_legacy_cooldowns`、`_ensure_model_markup_default`。

**删掉的接口**：`GET /admin/usage/daily`（读的表没了，界面没有调用）；`/admin/prices/upstream` 这一组缓存价接口（价目并入模型行）；`POST /admin/unpriced/recompute`（甲会换成自动补算）。待补价的清单接口 `GET /admin/unpriced` 基线先保留，甲把它并进日志列表的筛选之后再删。

另有四个接口在票 17 的处置表里写着「随表结构重设计消失」，这里原先漏列了（2026-11-25 核对时补）：`GET /admin/cost/entries` 与 `GET /admin/charge/entries`（`api/src/l06_api/routers_billing.py` 第 109 行与第 131 行起）直接删除，成本与花费的信息改从用量事件取；`GET /admin/fx` 与 `PUT /admin/fx`（同文件第 188 行与第 202 行起）在基线里先改成读写设置行的汇率几列，不要删——在「报表币种与汇率来源」那张票（W5 的工位丁，票 68）做出界面之前，它们是唯一能设汇率的地方。

**删掉的旧迁移脚本**与它们的测试：`api/scripts/` 下的 `migrate_multikey_v2.py`、`migrate_priority_v2.py`、`migrate_roles_w6.py`、`migrate_unify_users.py`；`api/src/l05_service/priority_migration.py`；`api/tests` 里 `test_multikey_migration.py`、`test_priority_migration_demo.py`、`test_role_migration.py`、`test_unify_users_script.py`、`test_priority_migration.py`、`test_unify_users_migration.py`。先搜一遍 `priority_migration`、`migrate_` 这些词，把 `rendering.py`、`upstream_ops.py` 等处对它们的引用清干净。`test_seed_demo_multikey.py` 如果只是依赖演示数据而不依赖迁移脚本，改了保留。

**`app_settings` 里的每个键搬到哪**：

| 键 | 去处 |
|---|---|
| `timezone`、`log_retention_days`、`audit_retention_days`、`ag_access_log_llm`（改叫 `payload_logging`）、`gateway_base_url` | `settings` 行的同名或相近的列 |
| `base_currency` | `settings.report_currency`（默认美元） |
| `default_tokens_per_minute`、`default_concurrency` | 不保留。界面上能改，没有代码读 |
| `policy_config`、`guardrail_config`、`mcp_config` | `settings` 行的 `policy_json`、`guardrail_json`、`mcp_json`，四段各记各的版本号（`ops_version`、`policy_version`、`guardrail_version`、`mcp_version`） |
| `usage_cursor`、`log_cleanup_last_run`、`models_dev_last_fetch_ms`、`daily_status_check_last_run`、`daily_status_notice`、`daily_status_check_state` | `jobs` 表，每个任务一行：游标、上次运行时间、状态 |
| `active_revision` | 不保留。现行版本取 `config_revisions` 里状态为「生效」的那一条 |
| `priority_semantics` | 不保留（迁移标记交给 Alembic） |
| `playground_user_id` 与模型测试的身份键 | 不保留。隐藏账号在乙的工位里整个去掉。基线里先让 `playground_identity.py` 的这两个值临时存在 `jobs` 表里一行专门的状态里，乙来删 |
| `user_pref:<用户>` | `users.preferences_json` |

`l04_repo/repository.py` 里的 `get_setting`、`put_setting`（约第 70、75 行）删掉，调用方改用新的数据访问函数。应用启动时确保 `settings` 行存在（只有一行，编号固定为 1），没有就按默认值插入。

新增的设置项要在 `api/src/l05_service/settings_schema.py` 的 `SETTING_GROUPS`（第 61 行起）里声明成可编辑的字段（标签、说明、控件、默认值、取值范围）。运营设置页是照这份声明画的，声明了才会出现（2026-11-25 第三轮核对时补）。已知要声明的是配置版本保留完整内容的上限 `revision_keep_full`（数字，默认 200）。用量回流的间隔不在这里：它是环境配置项，W4 交代。

**搬了家的数据**：

| 东西 | 从 | 到 | 读写的代码在哪 |
|---|---|---|---|
| 上游密钥 | `upstream_keys` 表 | `upstreams.keys_json`，列表顺序就是渲染用的序号 | `l05_service/upstream_ops.py`（接口不变，只换存储）、`rendering.py` |
| 最近一次探测 | `upstream_probes` 表 | `upstreams.last_probe_json`，只留最近一次；逐步明细直接放进这个 JSON | `upstream_ops.py` 的 `latest_probe`、`probe_view`、`_detection_row`，以及删上游时删探测的那一处（约第 1021 行） |
| 价目 | `upstream_prices` 表与模型行上的三个列 | `upstream_models` 行上的五个整数列 | `l05_service/prices.py`、`pricing.py`、`usage_ingest.py`、`routers_pricing_io.py`（导入导出） |
| 汇率 | `fx_snapshots` 表 | `settings` 行的汇率几列（每种货币一条：汇率、时间、来源） | `prices.py`、`bills.py`、`aggregates.py` 里读汇率的地方 |
| models.dev 快照 | `model_dev_snapshots` 表 | 数据目录下的一个文件 `models-dev.json`。新增设置项 `SLIPSTREAM_STATE_DIR`，默认与数据库文件同在 `.data_store`；Docker 里是 `/data`。同步任务整体替换（先写临时文件再原子改名），采用时整体读入 | `l05_service/models_dev.py`、`l07_jobs/models_dev_sync.py` |
| 成本与收费 | `cost_entries`、`charge_entries` | 用量事件行上的两组列 | `usage_ingest.py` 里建条目的函数改成写事件行；读方（`bills.py`、`aggregates.py`、待补价清单）改读这两组列。`price_version_id` 不保留 |

读冷却投影列的地方（`availability.py`、`routers_models.py`、`schemas.py`、`rendering.py`）改成只看规则表。

**原始附件拆出去之后数据怎么走**（2026-11-25 核对时补。规格里有 `usage_event_payloads` 这张表，原先交底没写读写与清理）：

- 写：`api/src/l03_adapters/agentgateway/usage.py` 第 198 行把原始内容拼成 `raw_json`，`api/src/l05_service/usage_ingest.py` 第 203 行把它写进用量事件行。改成入库时另写一行附件表，用量事件行上只留「有没有附件」的标记，`raw_json` 列删除。
- 读：`api/src/l06_api/routers_ops.py` 第 177 行（日志详情取正文）与第 352 行（关键词检索把原始内容当检索列）、`api/src/l05_service/log_facts.py` 第 21 行的 `raw_of`。接口返回的形状不变，改成从附件表取。检索那一处等丙-1 的全文检索重做；基线里先保证关键词检索仍然搜得到正文（临时联表或子查询都行，丙会替换掉）。
- 清理：`api/src/l07_jobs/log_cleanup.py` 的 `cleanup_job`（第 75 行起）现在只清基座网关的请求日志与尝试链，加一段按日志保留天数删过期的附件。用量事件本身长期保留。要有测试。
- README 第 98 行附近的「旧库升级」一节改写为「重建库」（ADR-032 的后果；原先没有排进任何一张票）。这一节现在只提到四个旧迁移脚本里的前两个；整节重写之后，四个都不要再提。

### 2.0-4 测试夹具与演示数据

- `api/tests/conftest.py` 的引擎夹具改成：临时库，跑真实的迁移到最新。不再直接按模型建表。PostgreSQL 的临时库名继续用 `api/tests/dialect.py` 里那套带前缀加标记的办法清理。
- `api/tests/dialect.py`：`EXPECTED_FK_CONSTRAINTS` 改成从表结构元数据算出来。两个诊断用的开关（`SLIPSTREAM_TEST_PG_DEFER_FK`、`SLIPSTREAM_TEST_PG_DROP_FK`）连同它们的报告逻辑一起删掉，新结构下外键必须生效，不再有「先去掉外键跑一遍」的做法。只保留严格模式。
- `api/scripts/seed_demo.py`：不再把演示事件写到未来；去掉它对日聚合刷新函数的替换（那两个函数已经删了）；按新结构写数。

### 2.0-5 现行数据模型文档

把规格整理成 `docs/DATA-MODEL.md`，作为以后改表结构的唯一入口：每张表的用途、列、约束、谁写谁读、保留期或上限。其中要有一节「表清单」，列出全部表名，丁的闸门会读它。

### 2.0 的验收

1. 空库上 `alembic upgrade head` 建出 17 张表，外加 Alembic 自己的一张版本表。SQLite 与 PostgreSQL 上都试（测试库按通用约定第 3 节起）。
2. 应用启动时自动迁移到最新。
3. SQLite 上 `pytest` 全绿。
4. 搜 `cost_daily`、`user_daily`、`charge_prices`、`cost_entries`、`charge_entries`、`upstream_prices`、`upstream_keys`、`upstream_probes`、`fx_snapshots`、`model_dev_snapshots`、`app_settings`、`get_setting`、`put_setting`、`cooldown_until_ms`、`init_db` 的补丁函数名，在 `api/src` 与 `api/scripts` 里一处都不剩（注释里说明历史的可以留）。
5. 演示数据脚本在空库上跑得通。
6. 原始附件：入库后附件表里有对应的行，日志详情接口照旧返回正文；把保留天数设成 1，造一条两天前的附件，清理任务跑过后它被删掉。
7. README 的「旧库升级」一节已改写为「重建库」。

---

## 第一轮（三个工位并行）

文件归属，谁负责哪些文件就只改哪些：

| 工位 | 负责的文件 |
|---|---|
| 甲 | `l03_adapters/agentgateway/usage.py`、`telemetry.py` 里的 `decode_attempts`、`l05_service/attempts.py`、`usage_ingest.py`、`usage_pull.py`（计费结束的触发点与用量游标都在这个文件。`l07_jobs/usage_pull.py` 只是接线壳，原先这一格列的是它，2026-11-25 核对时更正）、`balances.py`、`prices.py`、`rendering.py`（只改密钥的渲染条件与删掉余额规格）、`crud.py` 里保存价目的那一段、`l05_service/status_notice.py` 与 `l07_jobs/status_notice.py`（甲-7）、`l07_jobs/reconcile.py`、新增的真实基座网关契约测试 |
| 乙 | `l05_service/user_tree.py`、`rbac.py`、`roles.py`、`playground_identity.py`（删）、`model_test.py`、`l06_api/app.py`（只删隐藏账号那两行）、`rollout.py`（只删隐藏账号那一段）、`routers_ops.py`（只改日志类接口的可见范围与模型试验接口）、`routers_billing.py`、`routers_usage.py`、`routers_bills.py`、`routers_meta.py`（审计）、`aggregates.py`（只加可见范围过滤）、`routers_apikeys.py`（揭示与授角色）、`web/src/routes.ts`（一行） |
| 丁 | `api/tests` 下已有的夹具与测试（各工位新写的测试文件不归丁）、新增 `ops/checks/schema_gates.py`、`docs/DATA-MODEL.md`、`ops/verify.*` 与 CI 配置里加闸门那一行 |

`rendering.py` 甲乙都碰不到对方的那部分；`rollout.py` 乙只动隐藏账号那一段。

### 工位甲 · 写入链路

**甲-1 归因（P0）**

现状：适配层把基座网关日志里的模型名直接当成公开模型名与上游模型名；`usage_ingest.py` 的 `_resolve_cost_target`（约第 382 行）按名字找模型行，找不到就取「第一个启用的匹配」。公开模型名与上游模型名不同时全部记错。

规则：

- 对外模型名以客户端原始模型名为准，这个值已经在 `requested_model` 列里。按它找公开模型行，找到就写 `public_model_id`，找不到时名称快照保留、归属留空。
- 上游按「请求上游模型加上游接入点」定位到唯一的一行上游模型，写 `upstream_model_id`。解析不到就留空，不再兜底。
- 事件行新增 `request_upstream_model`（请求上游模型）。现有的 `upstream_model` 列存应答上游模型；失败的请求没有应答名，存请求上游模型。`upstream_name` 存上游接入点的名字。
- 成本与花费按请求上游模型对应的模型行计价。应答上游模型只作事实记录。两个名字不一致时不做特殊处理，只把事实存对。
- 尝试链：只把真正的上游调用算作尝试。判别依据是追踪里的固定类别标记，护栏回调、路径是 `/response` 那类内部调用不算。每一步写自己的上游接入点、请求上游模型、状态码、耗时。关联键为空的不写。现在的 `decode_attempts` 在 `telemetry.py` 第 124 行起，它把所有客户端范围的记录都当成尝试，问题就在这里。

**甲-2 计费只处理新事件**

现状：`usage_ingest.py` 的 `process_billing`（约第 262 行）每次把整张用量事件表读进内存。

做法：只挑「成本组还没写」的事件（`billed_at_ms` 为空），处理完写上成本组、收费组与 `billed_at_ms`。重复跑不会重复扣钱。算完的钱写回事件行的两组列。

口径不变：成本按进价乘词元；花费按成本乘倍率；没有价格的记为待补价，金额为空，不扣钱；失败的请求成本记 0，不收费。

**甲-3 余额（P0）**

- `balances.py` 的 `_apply_delta`（第 37 行）现在是先查后改。改成一条原子更新：`UPDATE users SET balance_micro = balance_micro + :delta WHERE id = :id RETURNING balance_micro`，变动后余额取返回值。流水与余额在同一个事务里写。
- 流水只追加。表上的触发器在 2.0 已经建好，这里确认没有任何代码去改或删流水。
- `reconcile_balances`（第 182 行）是每日核对：对不上就告警，并把余额改成流水合计。告警走 W4 要做的通知，本波先打日志并在回执里标出来。裁决说的是「每日」一次，而这个任务现在每 600 秒跑一次（`api/src/l07_jobs/reconcile.py` 第 20 行的 `RECONCILE_INTERVAL_S`），改成每日一次（2026-11-25 核对时补）。
- 扣余额不动 `users.version`。

**甲-4 余额不足即停用**

- `api/src/l05_service/rendering.py` 第 212 至 222 行生成要下发的密钥清单，第 217 行的条件是「密钥状态为启用」。再加一个条件：所属用户的余额大于 0.01 美元（10000 微单位）。余额不大于这个数的用户，他的密钥不出现在下发给基座网关的内容里。用户平台里密钥的状态不变。
- 触发下发：计费结束时比对哪些用户刚从停用线以上掉到线以下、哪些刚回到线上。有，就触发一次下发；同一次计费里的多个用户合并成一次。充值本来就会下发（`routers_apikeys.py` 约第 400 行）。
- `rendering.py` 第 223 至 231 行算出来的余额规格（`UserBalanceSpec`、`balance_tokens`）没有人用，删掉。

**甲-5 待补价自动补算**

- 保存上游模型的价格并生效之后（`crud.py` 里更新模型行价目列的那条路径），自动找出这个模型「成本组状态为待补价」的事件，按新价格补算成本与花费并扣费。保存的反馈里带上补了多少条、补扣了多少。
- 价格设为 0 就是免费：这些事件记为免费，不补扣。
- 补扣之后余额掉到停用线以下的，由甲-4 停用。
- 旧的 `POST /admin/unpriced/recompute` 删掉（基线已删）。待补价的清单改由日志列表按「成本或收费状态为待补价」筛选得到。

**甲-6 真实基座网关的契约测试（防再犯）**

- 位置：新目录 `api/tests/real_gateway/`，默认的 pytest 不收集它。给一条单独的命令跑它（加进 `verify --full` 与 CI 的 `real-gateway` 任务）。
- 夹具：测试里起一个最小的模拟上游；用钉住的二进制在隔离端口起基座网关（三个管理监听设成 `off`）；用户平台用进程内的应用加临时数据库。不读 `ops/experiments/ag-lab/.env.e15`，不打真实上游。
- 走一遍：建上游、导入模型、下发、签发连接密钥，然后发成功的请求、失败的请求（上游返回 400、401、429、500、503 各一个）、流式请求。
- 断言：用量事件的归属（公开模型、上游模型、上游接入点）；成本与花费的归属；尝试链只有真实的上游调用。
- 夹具要覆盖：手建的公开模型与自动暴露的公开模型；同名模型挂在两个上游上；会回报不同名字的模型；流式。
- 拿不到二进制时这道门禁是失败，不是跳过。

**甲-7 每日状态检查加两项：「归属缺失」与「有待补价」**（2026-11-25 核对时补。「归因修复」那张票定了这一项，见票 23 的 Answer 第 53 行与 ADR-020 的修订注记，原先没有排进任何一张票；W4 的通知「归属缺失对账」读的就是它的结果。）

- `api/src/l05_service/status_notice.py` 里的每日状态检查加一项：统计有用量、但归属不到公开模型或上游模型的用量事件，按事件行上的模型名快照分组，记下条数与金额合计。数量大于零就算一项待处理。「模型不一致」不统计。
- 同一次检查再加一项「有待补价」：列出还没有价格、但已经产生过请求的模型，带各自的请求数（ADR-039 第 6 条：没有价格的模型在价目页与每日检查里列出来，不会悄悄存在。这一半原先没有排进任何一张票，2026-11-25 第二轮核对时补）。价目页那一半在 W5 的价目页签（未配价的筛选）。
- 结果照现有的做法存进任务状态（`apply_check_result`，第 72 行起；基线之后落在 `jobs` 表里每日状态检查那一行）。通知怎么推由 W4 接，本波把结果存对，并有测试。

**工位甲的验收**：上面每一条都有测试。契约测试通过，贴出运行的命令与结果。并发扣款的测试：5 笔并发各扣 100000，余额从 1000000 变成 500000，5 条流水的变动后余额依次递减。余额 10000 与 9999 的两个用户，前者的密钥在下发内容里，后者不在；充值到线以上后重新出现。价格从空改成有之后，待补价的事件被补算，反馈里的条数对得上。造一批归属不到模型的用量事件，每日状态检查的结果里有「归属缺失」这一项与它的条数；全部能归属时没有这一项。造一个没有价格但已经有请求的模型，「有待补价」一项里有它的名字与请求数。

### 工位乙 · 读侧数据边界与模型试验身份

**乙-1 客户只看自己的（P0）**

现状：只有连接密钥、用量事件、「我的花费」用上了可见范围（`user_tree.visible_ids`）。漏了五个面：日志、账本与收费、报表总览与各报表、审计日志。

做法：五个面接上同一套过滤，不另做一套「只看自己的」接口。

- 日志：`routers_ops.py` 里的日志列表、详情、正文、尝试链。
- 账本与收费：`routers_billing.py`、`routers_usage.py`。
- 报表：`aggregates.py` 的各报表函数加可见范围。
- 审计日志：`routers_meta.py` 的 `/admin/audit-logs` 只给管理用户。做法是把客户角色里的 `audits:read` 去掉。

**乙-2 分销商的边界**

- 不能揭示下级已有密钥的明文：`routers_apikeys.py` 的揭示接口只允许揭示自己的。
- 只能建客户、只能授客户角色：`user_tree.py` 的 `assert_can_grant_role`（约第 261 行）现在只拦管理用户角色。改成分销商只能授客户。新增分销商只能管理员做。
- 对下级的管理在用户管理页里做：现有的用户接口按可见子树过滤即可，不加新接口。

**乙-3 角色与权限**

- 退役 `admins:read`、`admins:write`（`rbac.py` 第 87 至 88 行）。前端角色页的导航权限改用 `roles:read`：`web/src/routes.ts` 第 229 行一处，改完重新生成路由清单。
- 客户角色的权限集收窄（`rbac.py` 第 118 至 143 行）。客户只保留：公开模型的读、账本的读、自己的花费、日志的读、报表的读、模型试验、连接密钥的读与写。售价的读取归到公开模型的读权限下，公开模型售价的接口改用它。分销商是客户的这些，加上用户的读、建、改，加上下级花费。
- 自建角色看到什么由它的权限推出，现在的做法保持。

**乙-4 客户看不到上游**

客户拿到的日志与报表里，不出现上游渠道名、成本、毛利；尝试链里不出现上游。做法沿用「没有权限的字段在序列化前删掉」。

**乙-5 模型试验与模型测试的身份（ADR-036）**

- 删掉隐藏账号：`playground_identity.py` 整个文件；`l06_api/app.py` 第 100 至 101 行；`rollout.py` 约第 78 行下发前的那一段；`user_tree.py` 第 34 至 39 行与约第 127 行的「系统用户」判断；基线里临时存放那两个状态的地方。
- 模型试验的流式接口（`routers_ops.py` 第 506 行起）与模型测试（`model_test.py`，约第 150、223 行）改用操作人自己的第一把有效连接密钥。「第一把」是最早创建的那把，它被停用就顺延到下一把有效的。
- 没有有效密钥：回一个明确的错误「必须先创建密钥才能测试」。余额不大于 0.01 美元：回「余额不足」，不发请求。
- 「模型测试结果」的查找条件改成「操作人所用的那把连接密钥加公开模型名」。

**工位乙的验收**：客户账号读别人的日志、账本、报表、审计，都只拿到自己的或被拒绝。分销商揭示下级密钥被拒，给下级授分销商角色被拒。删除 `admins:read` 后全仓搜不到它。隐藏账号不存在，启动与下发不再创建它；没有密钥的账号点测试得到「必须先创建密钥才能测试」。

### 工位丁 · 两种数据库全绿，三道闸门

- **PostgreSQL 全绿。** 设了 `SLIPSTREAM_TEST_DATABASE_URL` 之后跑全量（地址用 2.0 起的测试库，见通用约定第 3 节；开工前先确认容器还在）。失败的用例逐个修。研究记录失败来自 6 个造数据入口：父子行在同一次提交里而子行排在前面，或者根本没造父行。声明了表间关系之后多数会自己好；没好的按失败用例修。
- **只在 SQLite 上跑的 26 个用例。** 它们带着 `sqlite_only` 标记。逐个看：能在 PostgreSQL 上跑的去掉标记；确实依赖 SQLite 特有行为的，在测试里写明原因，并确认有等价的覆盖。
- **日志查询的方言错误。** `log_query.py` 第 319 至 320 行的 `GLOB`、第 201 至 226 行的 `case`、第 214 行的 `round`。丙的全文检索重做完之后这三处应该不复存在，丁负责确认。
- **三道闸门**，写成 `ops/checks/schema_gates.py`，接进 `verify` 与 CI：
  1. 外键闸：每个以 `_id` 结尾的列都必须是外键。例外只有三处，写成白名单并注明原因：余额流水的 `ref_id`、审计日志的 `entity_id`、尝试链的关联键。
  2. 死表闸：每张表的模型类必须被数据层以外的代码引用。只被数据层引用的判为死表。
  3. 表清单闸：`docs/DATA-MODEL.md` 里「表清单」一节的表名，与代码里的表名逐一对得上。
- **`docs/DATA-MODEL.md`**：2.0 整理出来的文档，丁按最终的表结构核对一遍。

**工位丁的验收**：两种数据库都是全绿。`sqlite_only` 剩几个、各是什么原因，列在回执里。三道闸门通过；故意加一个以 `_id` 结尾的非外键列，外键闸会失败。

---

## 第二轮

### 工位丙 · 查询与检索

等乙提交之后再开工，因为两边都要改 `routers_ops.py` 与 `aggregates.py`。

**丙-1 日志检索改成全文检索（P0）**

现状：`log_query.py` 里有三处写法只在 SQLite 上成立，在 PostgreSQL 上一律报错。

做法：

- SQLite 用 FTS5，PostgreSQL 用它自带的 `pg_trgm` 加 GIN 索引。两种都是按连续字符片段匹配，保证两边搜出来的是同一批事件。
- 索引对象：用量事件的文本列（请求模型名、公开模型名、上游模型名、上游接入点名、错误、密钥名）与原始附件。
- 建法写在第二个迁移版本里，按方言分支。SQLite 的虚表与同步用的触发器、PostgreSQL 的扩展与索引都在里面。PostgreSQL 建扩展需要权限，做不到时在部署说明里写清楚要先手工建。
- 查询语法保持现状。去掉 `stream:` 筛选（真实数据上筛不出东西）与 `cache>N` 里在 PostgreSQL 上报错的写法。
- 对照测试：同一组语料（含中文、英文、中英混合、符号）与同一组查询，在两种数据库上跑，断言返回同一组事件编号。

**丙-2 报表查询**

- `bills.py` 的「我的花费」把区间明细全量读进内存循环，改成在数据库里聚合。
- 按天汇总在查询时现算，按报表时区切天。
- 索引随实际查询补，写进第二个迁移版本。每加一个索引，在回执里写它服务哪个查询。

**丙-3 供 W3 用的两样**

- 一个「数到上限就停」的计数函数：使用日志、账本这类大表的总数数到 10000 就停，返回「不少于 10000」。W3 的列表接口用它。
- 确认 SQLite 连接的 WAL 与忙等待都已打开（2.0 已经做了，忙等待是 35 秒。这一条原先写成「补上 WAL 与忙等待」，与 2.0-2 矛盾，2026-11-25 核对时更正）。

**丙-4 用量游标的回归用例**

游标的读写与推进在 `api/src/l05_service/usage_pull.py` 的 `pull_once`（第 20 行起）。研究里有一条静态推断：用量游标依赖基座网关的自增编号与时间不回退，基座网关重启清库后新事件可能被跳过。写一条回归用例复现它。复现了就修（例如给游标加一个时间回退的保护），在回执里说明；复现不了也写明。

**工位丙的验收**：全文检索的对照测试通过。在 PostgreSQL 上用普通英文关键词、中文关键词检索日志都正常。按天汇总与「我的花费」在 10 万条事件的临时库上的耗时的前后对比写进回执。

---

## W2 整体的验收

1. `verify --full` 通过，含 PostgreSQL 那一轮（测试库按通用约定第 3 节；万一连不上，写明没跑）。
2. 五条 P0 里的四条各有回归用例：归因、并发扣款、PostgreSQL 上的日志检索、客户越权。
3. 真实基座网关的契约测试通过。
4. 三道闸门在 `verify` 与 CI 里生效。
5. `docs/DATA-MODEL.md` 与代码一致。

## 留给后面的波次，本波不做

- 接口层的版本号校验、列表信封、服务端翻页与搜索、路径迁到 `/api/v1/`：W3。
- 每日核对的告警怎么通知、待补算与停用的反馈怎么在界面上显示：W4 与 W5。
- 报表结果的缓存、性能基准：W6。
- 报表币种与汇率来源的接口、后台任务与界面（ADR-033 第 9 条）：W5 的工位丁，票 68。这一块原先哪一份交底都没有排，2026-11-25 核对时补上；W2 只负责把汇率与币种设置搬进设置行。
- 审计日志保留天数生效：W4 的工位甲（甲-4），票 58。

## 回执里要写的

- 各工位按通用约定第 8 节的格式。
- 第二个迁移版本里加了哪些索引、各自服务哪个查询。
- `sqlite_only` 剩下的用例与原因。
- PostgreSQL 建扩展是否需要手工操作。
- 用量游标的回归用例有没有复现问题。
- 真实基座网关契约测试的运行命令与结果。
