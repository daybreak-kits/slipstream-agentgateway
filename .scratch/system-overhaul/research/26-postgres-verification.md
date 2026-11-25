# 26 · PostgreSQL 实测：定点验证、接口实测与全量测试归因

任务票：[`../issues/26-postgres-verification.md`](../issues/26-postgres-verification.md)
执行日期：2026-11-24
起草：W10 wayfinder 子智能体 B3（定点验证与接口实测）；文末附录来自工位 B2（失败归因）；复核与更正见下一节
环境：WSL 默认发行版 `Ubuntu` 的 Docker；`slpgv26-db`（PostgreSQL 16.15）、`slpgv26-runner`（Python 3.12）；
进程内 `create_app(session_factory=...)` + `TestClient`，**没有监听任何端口**。
隔离：只碰 `/work/probe/`、`/out/probes/` 与 `probe_*` 数据库；不碰另一工位的 `/work/repo` 与 `slipstream_pytest_*`。

## Lead 复核与更正（2026-11-24）

本报告由子智能体起草，以下是 Lead 亲自复验的结果与更正。**严重度以本节为准**；正文里的定级是子智能体的原判，保留不改。

**亲验过的**（原始输出都在证据目录）：

- 四轮全量的数字从 JUnit 结果重新解析，与 `23-compare.txt`、`23b-compare.txt` 一致。夹具改动之后，Lead 在 Windows 上复跑默认全量：1064 通过、8 跳过、0 失败（`14-win-default-after.*`），逐用例与容器里的 SQLite 对照相同。
- 五个探针在容器里重跑，结果与本报告一致（`lead-rerun-01` 至 `lead-rerun-05`）；写接口扫描重跑，53 次请求的状态码逐条一致（`lead-rerun-42-writepath-sweep.*`）。
- 插入顺序机制亲自复现（`30-flush-order-repro.txt`、`31-mapper-order.txt`）。产品代码的 19 处写法抽查了三处（`CrudRepository.add`、`auto_public.py`、`client_keys.py`），确有先把父行落库的 `flush()`。
- Docker：开工前与收尾后的快照逐项相同（34 个容器、59 个镜像、12 个网络、20 个数据卷，见 `00-docker-before.txt` 与 `00-docker-after.txt`）。本票的两个容器与一个内部网络已删除，WSL 的工作目录与临时文件已清。

**更正与定级**：

| 编号 | 现象 | 子智能体 | Lead | 依据 |
|---|---|---|---|---|
| R26-001 | 普通英文关键词检索在 PostgreSQL 上 500 | P0 | **P0** | 生产库上的核心检索功能不可用，管理员与客户身份都触发。范围比研究票 06 的原文窄：只有通过预筛规则的裸词触发（匹配 `^[a-z0-9._@/+:-]+$` 且含字母），中文关键词和 `id`、`raw` 这类不触发 |
| R26-002 | 日聚合主键不含币种 | P0 | **P1** | 与 Lead 对 R06-002 的定级一致：`cost_daily` 目前没有任何读方。同构的 `user_daily` 有接口在读，一旦出现混合币种就是 P0，本票没有实测 |
| R26-003 | `stream:` 筛选 500 | P0 | **P1** | 真实数据上 `is_stream` 恒为空，这个筛选本身已经没有意义，但它是一个必现的 500 |
| R26-004 | 删除带价目行的上游或上游模型 500 | P0 | **P1** | 必现，但删除不是核心功能；事务回滚，对象原样保留，不丢数据 |
| R26-005 | 旧库退役列清理失败 | P1 | **P2** | 只有视图依赖才失败，产品自己不建视图。研究票 06 的静态结论「会因外键依赖失败」被实测否定：普通外键、索引、检查约束依赖的列，在 PostgreSQL 16.15 上可以直接删 |
| R26-006 | 并发扣款丢更新 | P1（结论里写 P0） | **P0** | 数据错误：余额与账本永久对不上。与 Lead 对 R06-001 的定级一致 |
| R26-007 | 日志查询的纯方言失败 | P1 | **P1** | 本行应拆开：`GLOB` 归 R26-001，`CASE` 归 R26-003，`round(double precision, integer)` 单独算一条。13 个用例的构成是 7、4、2 |
| R26-008 | `LIKE` 大小写一致 | P2 | 非发现 | 一致性基线，不计入发现 |
| R26-009 | 探针的主密钥不一致 | P1 | 非发现 | 探针配置问题；换了主密钥解不开库内密文是设计使然 |

**日聚合有两种表现（更正结论第 3 条）**。Lead 按真实顺序重测（`51-lead-agg-existing.py` 与同名 `.log`、`.json`）：

- 空表上第一次刷新，同一模型同一天有两种币种：两个币种的新行撞主键，抛唯一约束错误，事务回滚，表保持为空。这是本报告测到的形态。
- 已有聚合行时重新刷新**不报错**：先只有成功请求，刷新得到 `(1 笔, 49345, USD)`；之后来了一个失败请求（币种为空），再刷新，那一行变成 `(1 笔, 0, '')`，49345 被静默抹成 0，只打一条身份映射警告。

两种表现在 PostgreSQL 与 SQLite 上相同。研究票 06 的「抹零」成立，只是多了一个前提。

**作废的小修**：「可立即执行的小修」第 4 条（下发前跑一遍日志查询来止血）与下发无关，不成立，已作废。

**全量测试失败的归因**在文末附录，摘要如下：

- 严格模式下失败的 350 个全部来自 6 个测试造数入口，属于测试自身的假设。产品代码里 19 处相关写法静态排查全部安全，写接口实测也全部成功。
- 真正的方言缺陷只有日志查询里的三处：`GLOB`（7 个用例）、`CASE`（4 个）、`round`（2 个）。

**本票没有回答的**：`user_daily` 在混合币种下的表现；26 个标为 SQLite 专属而跳过的用例在 PostgreSQL 上的等价覆盖；三个迁移脚本在 PostgreSQL 上的运行；带真实基座网关二进制的下发链路。

## 结论

1. **P0** · 裸 ASCII 关键词日志检索（`GET /admin/logs?query=...`）在 PostgreSQL 上必然 500，根因是 SQLite 专属的 `GLOB`，管理员与客户身份都能触发（`40-probe-01-logkeyword.json`、`41-readpath-sweep.csv`）。
2. **P0** · `stream:true|false` 日志筛选在 PostgreSQL 上必然 500，`CASE` 的 THEN 是布尔列而 ELSE 是整数，只要参数进入该表达式就失败（`40-probe-01-logkeyword.json`；`log_query.py:197-201`）。
3. **P0** · 日聚合 `refresh_cost_daily` 在 PostgreSQL 上不是「抹零」而是直接抛 `UniqueViolation`：同一模型同一天的两种币种撞主键，生产代码没有捕获，整个刷新事务回滚（`40-probe-04-aggregation.json`）。
4. **P0** · 5 线程并发扣款在 PostgreSQL 上丢失更新：最终余额 900000，账本 5 笔合计 -500000，无任何锁或序列化错误（`40-probe-05-concurrency.json`）。
5. **P0** · 带价目行的上游模型删除、带密钥+模型+价目行的上游删除在 PostgreSQL 上 500（外键违例）；SQLite 对照返回成功并留下孤儿价目行（`40-probe-02-delete.json`）。
6. **P1** · `init_db` 旧库退役列清理「部分成立」：普通 FK / 索引 / CHECK 依赖的列在 PG 16.15 上能直接 `DROP COLUMN`；只有视图依赖会抛 `psycopg.errors.DependentObjectsStillExist`（SQLAlchemy 映射 `InternalError`，不是 `OperationalError`，启动代码的 `except` 接不住）。全新库不受影响（`40-probe-03b-migration-extra.json`）。
7. **P1** · 只读扫描 200 次调用中 4 次 500（GLOB 2、CASE 2）；写接口 53 次调用中没有方言导致的 500，失败均为 409/401/404/503 等预期或环境性结果（`41-readpath-sweep.md`、`42-writepath-sweep.md`）。
8. **P1** · `api/scripts/seed_demo.py` 能直接在 PostgreSQL 上跑通（2.88 秒、无 stderr），252 条用量事件与两本账全部落库（`40-probe-07-seed.json`）。
9. **P2** · `LIKE` 的大小写折叠在 PostgreSQL 与 SQLite 上一致：原样、全小写、全大写、混合大小写的 `model:probe-public` 都返回 5 行；中文关键词都返回 0 行（`40-probe-06-like-case.json`）。
10. **P1** · 全量测试四轮（`23b-compare.txt`）与本次定点验证一致：无外键模式下仍有 13 个纯方言失败：7 个 `GLOB`、4 个 `CASE`、2 个 `round(double precision, integer)`，没有重叠（构成由 Lead 按 JUnit 结果逐条复核）。

## 发现清单

| ID | 严重度 | 目标标签 | 现象 | 证据 | 根因 | 建议方向 | 置信度 |
|---|---|---|---|---|---|---|---|
| R26-001 | P0 | 稳定 | 裸 ASCII 关键词检索必 500；含中文关键词与无关键词正常 | `40-probe-01-logkeyword.json`；`41-readpath-sweep.csv`（admin/customer 各 1 次 500） | `api/src/l05_service/log_query.py:318-321` 的 `expression.op("GLOB")("*[^ -~]*")`，经 `_haystack_fallback`（:323-337）→ `keyword_prefilter`（:351）→ `routers_ops.py:351-353`；进入该 SQL 的条件是「所有裸 token 都匹配 `^[a-z0-9._@/+:-]+$` 且含 `[a-df-z]`」，即常见的英文字母关键词 | 换成方言中立写法（如 `~ '^[ -~]*$'` 或 `octet_length`/`translate`），或按方言分支；补一条 PostgreSQL 的词检集成测试 | 高（实测） |
| R26-002 | P0 | 稳定 | `refresh_cost_daily` 撞主键抛 `UniqueViolation`，事务回滚，`cost_daily` 空 | `40-probe-04-aggregation.json`（PG 与 SQLite 都抛错） | `usage_ingest.py:646` 按 `(model, currency)` 分桶，但 `CostDailyORM` 主键只有 `(day, upstream_model)`（`orm.py:433-444`）；SQLite 上因 UOW 折叠成 executemany UPDATE 可能静默覆盖，PG 上直接违例 | 把 `currency` 纳入主键，或分桶时合并币种；`user_daily` 同模式一并检查 | 高（实测） |
| R26-003 | P0 | 稳定 | `stream:true` 与 `stream:false` 必 500；默认日志列表不带该参数，不受影响 | `40-probe-01-logkeyword.json`；`41-readpath-sweep.csv` | `log_query.py:197-201`：`case((verdict.is_not(None), verdict), else_=case((ttft>0, 1), else_=0))`，THEN 是 `Boolean` 列，ELSE 是整数，`WHERE ... = 1` 在 PG 报 `DatatypeMismatch`；调用点 `log_query.py:292` | THEN 改成 `cast(verdict, Integer)` 或 ELSE 改成布尔；SQLite 因动态类型侥幸通过 | 高（实测） |
| R26-004 | P0 | 稳定 | 带价目行的上游模型删除、带密钥+模型+价目行的上游删除，PG 500；SQLite 留下孤儿价目行 | `40-probe-02-delete.json`（PG 两种删除 500，SQLite 200/204 且 `upstream_prices` 残留） | `upstream_prices.upstream_model_id → upstream_models.id` 外键，删除路径 `crud.py:530-552`、`upstream_ops.py:988-1026` 都不删价目行 | 删除前显式处理价目行，或加 `ON DELETE CASCADE`，并在 SQLite 连接上打开 `PRAGMA foreign_keys=ON` 让测试能发现 | 高（实测） |
| R26-005 | P1 | 稳定 | 旧库启动失败「部分成立」：视图依赖列启动失败且 `except` 接不住；普通 FK / 索引 / CHECK 依赖在 PG 16 能直接删列 | `40-probe-03b-migration-extra.json`；`40-probe-03-migration.json` | `base.py:107-114` 只对 SQLite 跳过被 FK 约束的列；PostgreSQL 走 `DROP COLUMN`，视图依赖抛 `psycopg.errors.DependentObjectsStillExist`（SQLAlchemy `InternalError`），而 `base.py:120-123` 只 `except OperationalError` | 把 `except` 扩到 `SQLAlchemyError` 并按方言记录警告；或用真正的迁移工具接管（见迁移决策票） | 高（实测；视图依赖是真实旧库可能的形状） |
| R26-006 | P1 | 稳定 | 5 线程并发扣款丢更新：余额 900000（应 500000），账本 5 行 delta 合计 -500000，`balance_after_micro` 全为 900000；无锁/序列化错误 | `40-probe-05-concurrency.json` | `balances.py:56-72` 的 `_apply_delta` 是「读 ORM → 内存加 → 写回」，无 `SELECT ... FOR UPDATE`、无版本列、无原子 UPDATE | 改成 `UPDATE users SET balance_micro = balance_micro + :d ... RETURNING`，两方言都支持 | 高（实测，PG 与 SQLite 结果一致） |
| R26-007 | P1 | 稳定 | 无外键模式下 13 个纯方言失败：7 个 GLOB、4 个 CASE、2 个 `round(double precision, integer)`（构成由 Lead 更正；本行应拆开，见文首） | `23b-compare.txt`；`evidence/26-postgres/22-pg-deferred-failures.csv` | `log_query.py:318-321`（GLOB）、`:197-201`（CASE）、`:214`（`func.round(float, 1)` 在 PG 无双参重载） | 随 R26-001/003 一并修；`round` 改为 `cast(... as numeric)` 后再 `round(numeric, int)` | 高（引用四轮对照） |
| R26-008 | P2 | 整齐 | `LIKE` 大小写折叠两方言一致，中文关键词都返回 0；未发现差异 | `40-probe-06-like-case.json` | `_like_contains`（`log_query.py:240-244`）显式 `func.lower()` 两侧，方言无关 | 无需改动；保留这条作为方言一致性基线 | 高（实测） |
| R26-009 | P1 | 可诊断 | 写接口扫描中 4 次 500 是探针 secret 不一致造成的 `CRYPTO_FAILED`，修正后消失——说明「种子脚本与进程内 app 的 secret 必须一致」是隐性前提 | `40-probe-07-seed.json` 后的 `42-writepath-sweep.py` 修正记录（最终 `42-writepath-sweep.json` 无 500） | 造数加密用 seed 进程的 `SLIPSTREAM_SECRET_KEY`，读用 app 进程的；两进程不一致即解密失败 | 文档化该前提，或让 app 启动时自检密钥与库内密文是否匹配 | 中（探针配置问题，不是产品 bug） |

## 专项测量

### 5 条（加 2 条）定点验证结果

| 编号 | 结论 | 置信度 | 原始输出与关键事实 |
|---|---|---|---|
| R06-004（GLOB） | **成立（P0）** | 高 | PG：ASCII 裸关键词 500（`psycopg.errors.SyntaxError: syntax error at or near "GLOB"`）；中文关键词 200；无关键词 200；SQLite 对照 ASCII 200（`40-probe-01-logkeyword.json`） |
| R06-005（删除 FK） | **成立（P0，升级）** | 高 | PG：删带价目行的上游模型 500、删带密钥+模型+价目行的上游 500（`ForeignKeyViolation`）；删带成员的公开模型 204（产品自己级联删成员）；SQLite：前两者 200/204 且 `upstream_prices` 留下孤儿行（`40-probe-02-delete.json`） |
| R06-008（旧库启动） | **部分成立（P1）** | 高 | 普通 FK / 索引 / CHECK 依赖的退役列在 PG 16.15 上能直接 DROP，全新库正常；视图依赖列抛 `sqlalchemy.exc.InternalError (psycopg.errors.DependentObjectsStillExist)`，`except OperationalError` 接不住（`40-probe-03*.json`） |
| R06-002（日聚合） | **部分成立且形态不同（P0）** | 高 | PG 与 SQLite 都在刷新时抛 `UniqueViolation`（PG：`cost_daily_pkey` 冲突），事务回滚后 `cost_daily` 为空；不是研究票描述的「静默覆盖成 0」（`40-probe-04-aggregation.json`）。Lead 更正：这只是空表上第一次刷新的形态，已有聚合行时重新刷新是静默归零，两种在 PostgreSQL 上都成立，见文首 |
| R06-001（并发扣款） | **成立（P0）** | 高 | PG：5 线程×100000 后余额 900000（应 500000），账本 5 行、合计 -500000、balance_after 全 900000，无锁/序列化错误；SQLite 对照完全相同（`40-probe-05-concurrency.json`） |
| CASE 类型不匹配 | **成立（P0）** | 高 | `log_query.py:197-201`；`GET /admin/logs?query=stream:true|false` 在 PG 500；默认无参请求不带该表达式（200）；带 `stream:` 参数必失败，SQLite 对照 200（`40-probe-01-logkeyword.json`） |
| LIKE 大小写 | **无差异（P2）** | 高 | 同一条数据用原样/小写/大写/混合大小写 `model:probe-public` 均返回 5 行；中文关键词两方言都 0 行；裸 ASCII 关键词在 PG 500 而 SQLite 200（`40-probe-06-like-case.json`） |

### 读接口扫描（`41-readpath-sweep.csv` / `.md`）

- 数据库 `probe_sweep`，种子由产品自带 `seed_demo.py` 写入（4 上游 / 16 上游模型 / 24 公开模型 / 32 成员 / 6 用户 / 252 用量事件）。
- 59 个 GET 路由，每个至少默认参数一次，按路由挑 2–10 组变体（分页、近 7 天与自定义时间窗、关键词、模型、状态码、按密钥等）。
- 管理员与客户各扫一遍；跳过 `/admin/prices/export`（导出，体积大且 SQL 与列表接口相同）。
- 合计 **200 次**：2xx 178、500 4、422 2、503 2、403 14。
- 4 次 500 按根因归并：GLOB 2（管理员/客户各 1）、CASE 2（管理员/客户各 1）。
- 客户身份的 403/422/503 只记状态码，未做数据边界分析（那是另一张票）。

### 写接口扫描（`42-writepath-sweep.csv` / `.md`）

- 数据库 `probe_write`（扫描后已删除），种子同样由 `seed_demo.py` 写入。
- 53 次合法写请求（先建后改再删），跳过 SSE `/admin/playground/stream`。
- 状态码：2xx 47、503 1（基座网关未启动，预期）、401 1（演示密码已被前一轮改掉）、404 1（重复删同一密钥）、409 3（删除被引用的模型/上游、删除内置角色，均为产品的业务守卫）。
- **没有任何方言导致的写接口失败**：先建父行、再建子行的标准流程全部 201；带成员的公开模型、带密钥/模型的上游在真实接口上都能创建；配置下发与回滚（`POST /admin/config/apply`、`POST /admin/config/rollback/{revision_id}`）在假适配器路径外也成功（200）；删公开模型级联成员 204。
- 重点一（父子同请求）：`POST /admin/public-models` 带 `targets` 返回 201；`POST /admin/upstreams` 成功后再 `POST /admin/upstreams/{id}/keys`、`POST /admin/upstream-models` 均 201。
- 重点二（带下游数据的删除）：只有价目行未被产品删除时会撞外键——见 `40-probe-02-delete.json`；写扫描里删的是无价目行的新建模型，故 204。
- 重点三（下发与回滚）：进程内 `POST /admin/config/apply` 与 `POST /admin/config/rollback/{revision_id}` 都 200；未使用假适配器（容器内不能用真实基座网关二进制），属于「真实适配器的写文件路径」，不是 `test_fake_adapter_main_flow.py` 的注入路径。

### 全量测试四轮（`23-compare.txt`、`23b-compare.txt`；归因见 `27-triage.md`）

| 轮次 | passed | failed | error | skipped | 合计 |
|---|---:|---:|---:|---:|---:|
| SQLite 对照（默认内存库） | 1064 | 0 | 0 | 8 | 1072 |
| PostgreSQL 严格（即时外键） | 688 | 223 | 127 | 34 | 1072 |
| PostgreSQL 外键延迟 | 975 | 63 | 0 | 34 | 1072 |
| PostgreSQL 无外键 | 1025 | 13 | 0 | 34 | 1072 |

严格轮 350 个失败中，337 个在无外键模式通过、13 个仍失败；这 13 个全是产品代码的方言缺陷（见 `23b-compare.txt` 的逐条清单）。归因见 `27-triage.md`（本工位不写它；若该文件尚未生成，以 `23b-compare.txt` 的机械归类为准）。

## 可立即执行的小修

1. **`log_query._non_ascii` 方言中立化**（R26-001）：改成 `~ '^[\x20-\x7e]*$'` 或 `translate(...)` 形式；低风险因为只改一个 SQL 表达式、原 SQLite 行为可保留；验证用 `40-probe-01-logkeyword.py`，ASCII/中文/无关键词 3 例在两方言下都 200 且结果一致。
2. **`_log_stream_expr` 类型对齐**（R26-003）：把 THEN 的布尔列 `cast(... as Integer)`，或 ELSE 改成布尔并让外层比较布尔；低风险因为只改一个 WHERE 谓词；验证用 `40-probe-01-logkeyword.py` 的 `stream:true|false` 两例 + `23b-compare.txt` 里的 3 个 CASE 失败用例。
3. **`refresh_cost_daily` 主键对齐**（R26-002）：把 `currency` 纳入 `CostDailyORM` 主键，或分桶只用模型；低风险因为 `cost_daily` 是派生读模型、ADR-022 已把报表口径移到即时 SQL 聚合；验证用 `40-probe-04-aggregation.json` 的两币种场景，刷新后不再抛异常且金额与账本一致。
4. **（Lead 已作废：与下发无关，见文首）`config/apply` 前置校验**（R26-001/003 止血）：在写配置前用同一套 SQL 跑一次 `GET /admin/logs` 的关键词与 stream 筛选探测；低风险不改契约；验证是配置页在 PG 上不再被日志查询拖成 500。
5. **给 SQLite 连接加 `PRAGMA foreign_keys=ON` 前先修删除路径**（R26-004）：当前打开会让 SQLite 测试立刻暴露孤儿价目行问题；低风险因为只影响测试/开发环境；验证用 `40-probe-02-delete.py` 的 SQLite 对照应变成与 PG 一致的失败，再修产品代码后两者都成功。
6. **并发扣款改原子 UPDATE**（R26-006）：`balances._apply_delta` 用 `UPDATE ... RETURNING`；低风险因为两方言都支持 RETURNING；验证用 `40-probe-05-concurrency.py`，最终余额 500000、5 行 balance_after 递减。

## 待用户裁决

1. **迁移机制与表结构重设计幅度**：R26-005「部分成立」说明 `init_db` 的「加列/删列/删表」三件套对 PostgreSQL 基本可用，但视图依赖等形状会失败，且没有 schema 版本标记。选项：(A) 保留 `init_db` 并补强 `except` + 方言分支；(B) 引入 Alembic 等版本化迁移；(C) 只保留全新库、旧库强制重建。推荐 **B**：用户生产库是 PostgreSQL 16，视图/触发器依赖是真实风险，继续靠三件套无法表达改类型/改约束（R06-009）。
2. **CI 与门禁自动化**：四轮对照显示仅靠 SQLite 全绿完全不能代表 PostgreSQL 行为（严格轮 350 失败）。选项：(A) CI 加一个 PostgreSQL service container + 现有方言开关跑两轮；(B) 只加针对方言的定点集成测试；(C) 维持现状。推荐 **A**：B 的覆盖面不够（本阶段的 4 个读 500 里有 2 个是参数组合触发，容易被单测漏掉）；A 可以复用本次的 `SLIPSTREAM_TEST_DATABASE_URL` 开关，改动小。
3. **`cost_daily` 的存废**：本阶段实测它在 PG 上直接抛错而非静默覆盖。选项：(A) 修主键保留；(B) 按 ADR-022 删除派生表只留即时 SQL 聚合。推荐 **B**：修主键后仍有币种口径与报表时区不一致的问题，删除可同时消掉 R06-002 与 R06-010。
4. **删除外键的级联策略**：选项：(A) 产品代码显式级联；(B) 加 `ON DELETE CASCADE`；(C) 保持 RESTRICT 并让前端阻止。推荐 **A**：价目行是历史事实，级联删除会丢账；显式策略能同时照顾 SQLite 对照。
5. **是否把 `LIKE` 一致性基线写进回归**：本阶段确认无差异。选项：(A) 加一个小的跨方言参数化测试；(B) 不额外加。推荐 **A**：成本很低，能防止将来有人去掉 `func.lower()`。

## 局限与未覆盖

1. **方言开关新增的 26 个跳过**：四轮里 PG 各 skipped 34，SQLite 只 skipped 8；多出的 26 个是 `dialect.sqlite_only(...)` 标记的 SQLite 文件/迁移类用例（旧库文件、基座网关日志库），它们的操作对象本身就是 SQLite 文件，所以**这些路径没有在 PostgreSQL 上验证**。本阶段补做了 3 个 `init_db` 旧库形状探针（40-probe-03/03b），但不是对那 26 个用例的逐条移植。
2. **三个迁移脚本与 seed 相关用例只在 SQLite 上跑**：`api/scripts/migrate_priority_v2.py`、`migrate_multikey_v2.py`、`migrate_unify_users.py` 相关用例被 `sqlite_only` 跳过；本阶段只实测了 `seed_demo.py`（在 PG 上成功）与 `init_db` 的部分旧库形状。
3. **没有 Linux 版基座网关二进制**：8 个需要真实 `agentgateway` 的用例在两方言下都跳过；本阶段的下发/回滚只覆盖用户平台写配置与写 revision，不覆盖二进制预校验、基座网关启动与回流。
4. **进程内应用没有监听端口**：所有 HTTP 请求都通过 `TestClient`，没有真实网络栈、没有 cookie/CSRF 的浏览器行为；对 CORS、TLS、代理头等中间件路径未验证。
5. **写扫描的载荷是最小合法集合**：不是全参数组合；例如 `/admin/config/apply` 只用了 `{"reason": "probe"}`，各种带 policy/guardrail 的下发没有逐一测。
6. **R06-002 的形态与研究票不同**：本探针只构造了「失败+成功两条 cost_entries」这一种触发方式；研究票里描述的那份 site-a 真实库没有复制进隔离环境（涉及 `.data_store/`，红线禁止读取）。
7. **`40-probe-01-logkeyword.py` 的 `_non_ascii` 入口枚举是静态 grep**：`keyword_prefilter` 在 `api/src/` 只有 `routers_ops.py:351` 一个调用点；若前端还有其它参数组合能拼出裸 token，本探针未穷举前端 UI。
8. **客户身份只读状态码**：权限边界与数据泄漏不在本票范围；`41-readpath-sweep.csv` 里客户的 403/422/503 未做进一步归因。

## 证据索引

| 文件 | 内容 |
|---|---|
| `.scratch/system-overhaul/evidence/26-postgres/40-probe-common.py` | 探针公共库：维护连接、`probe_*` 建删、进程内 app、身份/会话、Recorder |
| `.../40-probe-00-env.py` / `.log` / `.txt` / `40-probe-00-routes.json` | 环境事实、路由清单（133 条：GET 59、POST 38、PUT 9、PATCH 15、DELETE 12）、端口检查 |
| `.../40-probe-data.py` | 探针自备造数（父行先 flush 再插子行） |
| `.../40-probe-01-logkeyword.py` / `.json` / `.log` | R06-004 + CASE 类型不匹配 + SQLite 对照 |
| `.../40-probe-02-delete.py` / `.json` | R06-005 三种删除，PG vs SQLite |
| `.../40-probe-03-migration.py` / `.json` | R06-008 三场景 + 全新库，PG vs SQLite |
| `.../40-probe-03b-migration-extra.py` / `.json` | R06-008 补测：索引/视图/CHECK 依赖 + trace_id 回填 |
| `.../40-probe-04-aggregation.py` / `.json` / `.log` | R06-002 两币种日聚合 |
| `.../40-probe-05-concurrency.py` / `.json` / `.log` | R06-001 5 线程并发扣款 |
| `.../40-probe-06-like-case.py` / `.json` / `.log` | LIKE 大小写一致性 |
| `.../40-probe-07-seed.py` / `.json` / `.log` | `seed_demo.py` 直连 PG 实测 |
| `.../40-probe-08-list-db.py` | 收尾时服务器库清单（只剩 `probe_sweep`） |
| `.../40-probe-sync.sh` / `40-probe-fetch.sh` | 脚本进出容器的辅助脚本 |
| `.../41-readpath-sweep.py` / `.csv` / `.md` / `.json` / `.log` | 59 个 GET、200 次调用的两身份扫描 |
| `.../42-writepath-sweep.py` / `.csv` / `.md` / `.json` / `.log` | 53 次写接口调用 |
| `.../RUNBOOK-probes.md` | 本工位的复验手册、保留的 `probe_sweep` 库 |
| `.../90-commands-b3.md` | 本工位执行过的命令 |

- **起止端口**：本阶段进程内 `TestClient`，没有启动 uvicorn、没有监听任何端口。
  端口检查（`40-probe-00-env.txt` 尾段）：127.0.0.1 的 3700、3600、8000、3890、3891 均「未监听」。
- **运行过的命令**：见 `90-commands-b3.md`；所有 docker 操作经 `wsl.exe -d Ubuntu -- bash -lc '...'`。
- **Docker 对象**：只使用已有的 `slpgv26-net`、`slpgv26-db`、`slpgv26-runner`；未新建、未清理、未重启；未发布端口。
- **数据库**：所有库以 `probe_` 开头，逐一建删；结束时只剩 `probe_sweep` 供 Lead 复验。
  没有碰 `slipstream_pytest_*`（另一工位所有）。

## 附：全量测试失败的归因（第三阶段由子智能体起草，数字经 Lead 复核）

来源是证据目录里的 `27-triage.md`。证据目录不入库，所以把归因表原样收在这里，只把标题降了一级。

### 0 · 四轮计数与去向

| 结果 | SQLite 对照 | PG 严格 | PG 外键延迟 | PG 无外键 |
|---|---:|---:|---:|---:|
| passed | 1064 | 688 | 975 | 1025 |
| failed | 0 | 223 | 63 | 13 |
| error | 0 | 127 | 0 | 0 |
| skipped | 8 | 34 | 34 | 34 |
| 合计 | 1072 | 1072 | 1072 | 1072 |

- 严格轮 350 个失败/出错：无外键轮 **337 通过、13 仍失败、0 跳过/未收集**。
- 外键延迟轮 63 个失败：无外键轮 **50 通过、13 仍失败**。
- 无外键轮新出现的失败（严格和延迟轮都没失败过）：**0**。
- 无外键轮 711 个临时库全部 `dropped_fk_constraints=7`（没有 `RuntimeWarning`，
  说明外键确实按预期被删光）；跑完服务器 `slipstream_pytest_*` 残留 0。
- 无外键轮 13 个失败中，5 个产品代码失败用例（`case-19`～`case-23`）单独重跑一次
  （`/out/26-recheck-round.log`，5 failed / 51 deselected），异常签名与全量一致，
  不是超时或偶发。其余 8 个在延迟轮也失败过，同样不是新出现的偶发。

### 5.1 · 严格轮 350 个：全部归 B

机械归类见 `24-strict-clusters.txt`。按造数入口归并成 6 个根因；
「同一次提交里加了哪些行」用 `git blame` 定位到提交哈希。

| 根因 | 用例数 | 入口 `文件:行号` | 同一次提交加的行 | 撞的外键 | 机制 |
|---|---:|---|---|---|---|
| S-01 | 167 | `api/tests/conftest.py:414`～`448`（`seed_channel`，失败在 `:448` 的 `session.flush()`） | `6c9a235b`（2026-11-19 基础造数）+ `8f000c2d`（`UpstreamKeyORM`，2026-11-20） | `model_targets_public_model_id_fkey`（172 个中 167 个；同一 flush 里 `upstream_models_upstream_id_fkey`、`api_keys_user_id_fkey` 也会撞，只是先撞前者） | **父行存在但插入顺序靠后**：`UpstreamKeyORM`(:415)、`UpstreamModelORM`(:425)、`ModelTargetORM`(:435) 都在 `UserORM`(:447) 之前 add，中间无 flush；SQLAlchemy 2.1.9 在没有 `relationship()` 时按「模块名.类名」排序，`ModelTargetORM` 第 16、`PublicModelORM` 第 17、`UpstreamORM` 第 21、`UserORM` 第 25（见 `31-mapper-order.txt`） |
| S-02 | 115 | `api/tests/integration/test_reports_sql_parity.py:985`（`seeded` fixture 的 `session.commit()`；关键 add 在 `:671`～`:710`） | 该 fixture 的原始提交（同文件 2026-11-19 起的多行），`UserORM`(:671,:672) 与 `ApiKeyORM`(:695,:705) 同批 add | `api_keys_user_id_fkey`（177 个中 115 个） | **父行存在但插入顺序靠后**：`ApiKeyORM` 第 3、`UserORM` 第 25，同一次 flush 先插子行 |
| S-03 | 56 | `api/tests/integration/test_logs_sql_parity.py:204`（`_seed` 的 `session.commit()`；`UserORM` 在 `:65`、`ApiKeyORM` 在 `:74`） | `a845b4e8`（2026-11-19）造数主体 | `api_keys_user_id_fkey` | **父行存在但插入顺序靠后** |
| S-04 | 6 | `api/tests/integration/test_logs_v2.py:152`（`_seed_logs` 的 `session.commit()`；`UserORM` 在 `:34`～`:35`、`ApiKeyORM` 在 `:38`～`:55`） | 该文件原始造数提交 | `api_keys_user_id_fkey` | **父行存在但插入顺序靠后** |
| S-05 | 5 | `api/tests/unit/test_priority_migration.py:74`（`_seed` 的 `session.commit()`；`PublicModelORM` 在 `:35`～`:37`、`ModelTargetORM` 在 `:38`～`72`） | 测试原始造数提交 | 严格轮报 `model_targets_public_model_id_fkey` | **父行存在但插入顺序靠后**：`PublicModelORM` 已 add 但排第 17，晚于第 16 的 `ModelTargetORM`。外键延迟轮同一个入口翻成 `model_targets_upstream_model_id_fkey`，暴露出 `um_x/um_y/um_z` 三个上游模型**根本没造**（见 5.3 D-02） |
| S-06 | 1 | `api/tests/unit/test_unify_users_migration.py:180`（`session.commit()`；`AdminSessionORM` 在 `:169`～`:179`） | `test_live_sessions_remap_to_merged_users_row` 原始提交 | `admin_sessions_admin_id_fkey` | **父行根本没造**：会话的 `admin_id="adm_1"` 是旧 `admin_users` 行的 id，库里没有 id 为 `adm_1` 的 `users` 行；这个测试正是要验证迁移脚本把 `adm_1` 改指到 `usr_1`，但造数阶段就过不去 |

**这些测试想验证的生产代码是否也会因同样写法在 PostgreSQL 上出问题？**

- S-01～S-04：对应的是渲染、报表、日志检索等**读路径**；测试只是用 ORM 造数，
  生产代码本身（见 5.2）在写这些父子行时都有显式 `flush()` 隔开，
  因此可以判断**生产写路径没有这个 INSERT 顺序问题**。这些读路径在 PostgreSQL 上
  另有 A 类问题（见 5.4），但与外键顺序无关。
- S-05：对应 `priority_migration` 的 UPDATE 逻辑，不写新父子行；生产代码安全。
- S-06：对应 `migrate_unify_users` 的会话改指。脚本本身把新 `UserORM` 在
  `migrate_unify_users.py:229` flush 后才在 `:254` 改 `AdminSessionORM.admin_id`，
  生产脚本安全；问题只在测试用了不存在的父 id。
- 结论：除上述已判断安全的写路径外，其余「未验证」。

### 5.2 · 产品代码静态排查（只读）

规则：`api/src/` 与 `api/scripts/` 里，同一个 session 中「add 父 → add 子，中间没有
flush/commit」或「先 add 子、后 add 父」。字母序里排在父前面的子表类：
`UpstreamKeyORM`(19)/`UpstreamModelORM`(20) ← `UpstreamORM`(21)，
`ModelTargetORM`(16) ← `PublicModelORM`(17)/`UpstreamModelORM`(20)，
`ApiKeyORM`(3)/`AdminSessionORM`(2) ← `UserORM`(25)；
`UpstreamPriceORM`(22) 恰好排在父 `UpstreamModelORM`(20) 后面，属于侥幸安全，
但项目代码还有显式 flush，形成双保险。

| # | 位置 `文件:行号` | 子表 / 外键 | 调用链 | 中间 flush | 结论 |
|---:|---|---|---|---|---|
| 1 | `api/src/l05_service/crud.py:175` → `upstream_ops.py:190` | `upstream_keys.upstream_id` | `POST /admin/upstreams`；`seed_demo.py:314` | `CrudRepository.add` 在 `repository.py:52-53` 内 `session.add`+`session.flush()`，父行先落库 | 安全 |
| 2 | `api/src/l05_service/crud.py:285` | `upstream_models.upstream_id` | `POST /admin/upstream-models`（`routers_models.py:209`）、`upstream_ops.import_models:970`、`seed_demo.py:345` | `:286` `session.flush()`；调用前 `session.get(UpstreamORM)` 确认父行已存在（`:271`） | 安全 |
| 3 | `api/src/l05_service/crud.py:318` | `public_models`（无外键） | `POST /admin/public-models`、`seed_demo.py:360` | `REPO.add` 自带 flush | 安全 |
| 4 | `api/src/l05_service/crud.py:382` | `model_targets` 两条外键 | `POST /admin/model-targets` 等、`seed_demo.py:373` | `REPO.add` 自带 flush；`:368`/`:370` 已 `session.get` 两个父行 | 安全 |
| 5 | `api/src/l05_service/crud.py:460` | `model_targets` 两条外键 | `PUT /admin/public-models/{id}/targets` | `REPO.add` 自带 flush；`:408`/`:443` 已确认父行 | 安全 |
| 6 | `api/src/l05_service/crud.py:617` | `users.parent_user_id`（**无 FK**，但树关系同族） | `POST /admin/users`、`seed_demo.py:388` | `REPO.add` 自带 flush；父节点由 `user_tree.ensure_root_user:72` / `ensure_principal_node:218` 先 flush | 安全 |
| 7 | `api/src/l05_service/upstream_ops.py:169` | `upstream_keys.upstream_id` | 旧库密钥面板写路径 `_ensure_rows` | 上游是已持久化的 `upstream` 参数；`_key_rows`(:158) 先查询 | 安全 |
| 8 | `api/src/l05_service/upstream_ops.py:190` | `upstream_keys.upstream_id` | `create_initial_key`，同 #1 | 同 #1 父行已 flush | 安全 |
| 9 | `api/src/l05_service/upstream_ops.py:229` | `upstream_keys.upstream_id` | `add_key`（`POST /admin/upstreams/{id}/keys`） | `REPO.add` 自带 flush；`_ensure_rows` 也可能先 flush 父行 | 安全 |
| 10 | `api/src/l05_service/upstream_ops.py:970` | `upstream_models.upstream_id` | `import_models` | `:971` flush，父 `upstream` 已是持久对象 | 安全 |
| 11 | `api/src/l05_service/auto_public.py:73` + `:83` | `model_targets` 两条外键 | `create_upstream_model`/`import_models` 后的自动公开模型；应用启动 `ensure_all` | `public` 在 `:74` flush；`ModelTargetORM` 在 `:94` flush；上游模型由调用方先 flush | 安全 |
| 12 | `api/src/l05_service/client_keys.py:117` | `api_keys.user_id` | `POST /admin/users/{id}/api-keys`（`routers_apikeys.py:510`）、`seed_demo.py:398`、`playground_identity.py:69/:119` | `:118` flush；所有调用方都先 flush/commit 了 `UserORM` | 安全 |
| 13 | `api/src/l05_service/auth.py:145` | `admin_sessions.admin_id` | 登录 `POST /admin/auth/login`（`routers_auth.py:76`） | `:146` flush；登录用户是库中已存在的持久对象 | 安全 |
| 14 | `api/src/l05_service/prices.py:103` | `upstream_prices.upstream_model_id` | `PUT /admin/upstream-models/{id}/prices`、`seed_demo.py:429` | `:104` flush；`:86` 先 `session.get` 父行。排序上 `UpstreamPriceORM`(22) 本就晚于父(20)，侥幸安全 | 安全（双保险） |
| 15 | `api/src/l05_service/playground_identity.py:61` → `client_keys.py:117` | `api_keys.user_id` | 应用启动 `app.py:100-101`、`POST /admin/playground`（`routers_ops.py:533`）、rollout | `:62` flush 用户，再走 #12 | 安全 |
| 16 | `api/src/l05_service/user_tree.py:72` / `:218` | `users.parent_user_id`（无 FK） | 应用启动、`POST /admin/users` | 各自下一行 flush | 安全 |
| 17 | `api/scripts/migrate_multikey_v2.py:111` | `upstream_keys.upstream_id` | `python scripts/migrate_multikey_v2.py --apply` | 父 `UpstreamORM` 由 `:108` `session.get` 从旧库读出（已持久化），`:125` 统一 flush；同一循环只 add 子行 | 安全 |
| 18 | `api/scripts/migrate_unify_users.py:214` + `:254` | `admin_sessions.admin_id` | `python scripts/migrate_unify_users.py --apply` | 新 `UserORM` 在 `:229` flush（循环内），`:254` 才改现有 session 行的 `admin_id` | 安全 |
| 19 | `api/scripts/seed_demo.py:314`～`:402` | 上述所有子表 | 演示数据脚本 | 逐项调用 #1/#2/#4/#6/#12/#14，每一步都有 flush；整段只在 `:761` commit | 安全 |

### 汇总表

| 位置数 | 安全 | 有风险 | 会失败 |
|---:|---:|---:|---:|
| 19 | 19 | 0 | 0 |

**点名清单：没有「会失败」或「有风险」的 INSERT 位置。** 生产代码在这些写路径上
一律由 `CrudRepository.add`（`repository.py:51-53`）或显式 `session.flush()` 把父行
先落库，与测试夹具 `seed_channel`（`conftest.py:414-448`，19 个 add 只在 `:448` 一次
flush）的写法不同。这是本阶段最重要的结论：**已检查的 19 个产品写位置没有被
SQLAlchemy 字母序 flush 机制伤到**；严格轮的 350 个失败是测试造数假设，不是生产缺陷。

边界说明（不计入上表）：删除路径另有已知问题 `R06-005`——
`upstream_ops.py:988` 的 `delete_upstream` 与 `crud.py:530` 的 `delete_upstream_model`
不删 `upstream_prices`，PostgreSQL 上会撞 `upstream_prices_upstream_model_id_fkey`；
这是「删父行时忘记删子行」，不是本次的「同一次 flush 插入顺序」问题，且研究票 06 已编号。

### 5.3 · 外键延迟轮 63 个

| 根因 | 用例数 | 入口 `文件:行号` | 缺的父行 | 类别 |
|---|---:|---|---|---|
| D-01 | 56 | `api/tests/integration/test_logs_sql_parity.py:46`～`:48` | `UpstreamORM(id="ups_x")` 从未创建；`UpstreamModelORM` 的 `upstream_id="ups_x"` 指向空 | B |
| D-02 | 5 | `api/tests/unit/test_priority_migration.py:38`～`:72` | `UpstreamModelORM(id="um_x"/"um_y"/"um_z")` 从未创建；`ModelTargetORM.upstream_model_id` 指向空（`PublicModelORM` 已造，所以严格轮只报另一条 FK） | B |
| D-03 | 1 | `api/tests/unit/test_unify_users_migration.py:169`～`:180` | `UserORM(id="adm_1")` 从未创建；`AdminSessionORM.admin_id="adm_1"` 指向旧 `admin_users` 行 | B |
| D-04 | 1 | `api/tests/integration/test_logs_v2.py:222`（`ids("stream:true")`） | 与造数无关，产品代码的 `CASE` 类型不匹配 | A |

D-01～D-03 都因 SQLite 默认不查外键而一直无声通过，是测试造数假设，
**生产代码没问题**（依据 5.2：相应写路径都有显式 flush 或父行取自库）。

### D-04 的 `CASE` 类型不匹配（A）

- 位置：`api/src/l05_service/log_query.py:197-201`，特别是 `:201`：
  `case((verdict.is_not(None), verdict), else_=case((ttft > 0, 1), else_=0))`。
  `verdict = GatewayUsageEventORM.is_stream`，列定义 `orm.py:299` 是 `Boolean`、
  可为 NULL；else_ 分支是整数 `1/0`。
- PostgreSQL 要求一个 `CASE` 的所有分支可统一成同一类型；`THEN <boolean>`
  与 `ELSE <integer>` 无法匹配，报
  `psycopg.errors.DatatypeMismatch: CASE types integer and boolean cannot be matched`
  （日志里错误指到 `CASE WHEN gateway_usage_events.is_stream IS NOT NULL THEN gateway_usage_events.is_stream ...`）。
  SQLite 动态类型、把布尔当整数 0/1，因此同一表达式在对照轮无错。
- 调用链：`log_query.filter_clauses:291-292` 在 `parsed.stream is not None` 时挂上
  `_log_stream_expr() == (1 if parsed.stream else 0)` →
  `routers_ops.py:338` 的 `GET /admin/logs` → `log_query.parse_log_query:154-158`
  解析 `stream:true` / `stream:false`。
  **默认日志列表不带这个表达式**；只有查询串里出现 `stream:` 筛选才带。
- 数据无关：PostgreSQL 在解析/绑定阶段就做类型裁决，任何带 `stream:` 的查询都会失败，
  与表里有没有数据、`is_stream` 是 NULL 还是 True/False 无关。
  证据：无外键轮 4 个不同数据/筛选组合（`case-21`、`case-22`、`case-23`、
  `test_logs_v2::test_log_query_tokens_filter_and_report_bad_syntax`）报同一个错，
  定点重跑也一致。

### 5.4 · 无外键轮的 13 个失败：逐根因归类

三个根因全是 A，与造数无关、与数据无关；SQLite 对照轮对应用例全部通过（D=0）。
没有 C 类（夹具）失败。

| 根因 | 用例数 | 异常签名 | 涉及模块/用例 | `文件:行号` | 类别 |
|---|---:|---|---|---|---|
| N-01 | 7 | `psycopg.errors.SyntaxError: syntax error at or near "GLOB"` | `test_logs_sql_parity.py::test_sql_search_matches_v1` 的 `case-24`(`alice`)、`25`(`ALICE`)、`26`(`trace-stream`)、`33`(`sk-abcd`)、`34`(`seed`)、`35`(`alice trace`)、`36`(`user:alice bge`) | `api/src/l05_service/log_query.py:318-320`；调用链 `routers_ops.py:350-352` → `log_query.keyword_prefilter:344` → `_haystack_fallback:323` → `_non_ascii:318` | A（确认 R06-004） |
| N-02 | 4 | `psycopg.errors.DatatypeMismatch: CASE types integer and boolean cannot be matched` | `test_logs_sql_parity` 的 `case-21`(`stream:true`)、`22`(`stream:false`)、`23`(`user:alice status:200 stream:true`)，以及 `tests/integration/test_logs_v2.py::test_log_query_tokens_filter_and_report_bad_syntax` | `api/src/l05_service/log_query.py:197-201`（`:201`），调用链见 5.3 | A（新根因，R06 未编号） |
| N-03 | 2 | `psycopg.errors.UndefinedFunction: function round(double precision, integer) does not exist` | `test_logs_sql_parity` 的 `case-19`(`cache>10`)、`case-20`(`cache>0`) | `api/src/l05_service/log_query.py:209-215`（`:214`：`ratio = func.round(cached * 100.0 / func.nullif(denominator, 0), 1)`），`filter_clauses:289-290` 在 `min_cache_ratio >= 0` 时挂上 | A（新根因，R06 未编号） |

### N-01：R06-004 已实测确认

`log_query.py:320` 的 `expression.op("GLOB")("*[^ -~]*")` 被原样发给 PostgreSQL，
日志 `26-pg-nofk.log:2145` 可见完整 SQL：
`... OR (gateway_usage_events.raw_json GLOB %(raw_json_1)s::VARCHAR) OR ...`，
PostgreSQL 报 `syntax error at or near "GLOB"`。R06-004 的 P0 判断成立。

影响范围比 R06-004 原文更窄，需要修正措辞：不是「任何裸关键词检索」都会走到。
`keyword_prefilter:344` 只对通过 `_PREFILTER_TOKEN`（`log_query.py:300`）与
`_PREFILTER_LETTER`（`:301`）、且不在 `_LOG_HAYSTACK_TEMPLATE`（`:302-311`）里的
token 启用 SQL 预筛。实测 56 个 `case` 里，裸关键词 `id`/`models`/`raw`/`error`/
`0.002`/`中文` 走 Python 侧精确匹配路径，**没有触发 GLOB**；7 个 token 触发。
默认 `GET /admin/logs`（无 `query`）也不带这个表达式。

### N-02 / N-03 的共性与影响面

- 两处都在 `GET /admin/logs` 的 `filter_clauses` 里，都是**只有特定筛选参数才带**：
  `stream:` → N-02，`cache>N` → N-03；默认日志列表、字段查询（`user:`、`model:` 等）
  不带，所以本轮 56 个日志 parity 用例里大部分通过。
- 两处都是数据无关的解析/类型错误：PostgreSQL 在生成执行计划前就报
  `DatatypeMismatch`/`UndefinedFunction`，与行数和列值无关；定点重跑 5 个
  `case-19`～`case-23` 全部复现，排除了偶发。
- N-03 的机制：`cached * 100.0 / ...` 中的 `100.0` 是 float，结果是
  `double precision`；PostgreSQL 只有 `round(numeric, integer)`，没有
  `round(double precision, integer)`，而 SQLite 的 `round(x, y)` 接受浮点。
  修法方向：把分子改成 `Decimal`/`cast(... as numeric)`，或改成方言分支。

### 6 · 类别汇总

| 轮次 | A | B | C | D |
|---|---:|---:|---:|---:|
| SQLite 对照 | 0 | 0 | 0 | 0（0 个失败，`D` 核对为 0） |
| PG 严格 | 0（被测试造数墙挡住，未走到） | 350 | 0 | 0 |
| PG 外键延迟 | 1 | 62 | 0 | 0 |
| PG 无外键 | 13 | 0 | 0 | 0 |

说明：严格轮的 350 个用例**所想验证的生产读路径**里确实藏着 3 个 A 类缺陷
（N-01/N-02/N-03），但在严格轮它们被测试造数的外键违例提前挡住了，
所以严格轮观测到的失败本身仍全归 B。

## 勘误（2026-11-25 核对全部材料时）

- 文首「严格模式下失败的 350 个全部来自 6 个测试造数入口」说得过头了：350 个里 337 个是造数撞了外键，13 个是产品代码的方言缺陷。以本文 R26-007 与「严格轮 350 个：337 通过、13 仍失败」一节为准。
- R26-008 引的 `log_query.py:240-244` 不对：`_like_contains` 在 `api/src/l05_service/log_query.py` 第 218 至 221 行（240 至 244 行是 `filter_clauses` 的开头）。
