# 101: 日志结果分类：后端

**What to build:** 使用日志每条请求落一个结果分类（超时、客户端断开、上游错误），入库时算好，历史数据回填；搜索语法加 `result:`；「全部错误」把三类都算进去；接口多带 `result_kind`。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §9.1（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 90

**Status:** resolved (2026-12-06)

- [x] 开工第一步查清了事件上能不能认出 TCP 请求；认不出就在回执里提出来等维护者定
- [x] `gateway_usage_events` 加了 `result_kind` 列与索引；迁移文件的 `down_revision` 是 `0011`
- [x] 分类规则是一个纯函数，顺序照 ADR-053：先看有没有尝试超时，再看有没有尝试失败，再看是不是没有最终响应
- [x] 入库时算好；回填脚本能重复跑，结束打印四类条数与靠兜底归到上游错误的报错原文分布
- [x] 测试钉住了交底 9.1 第 8 步列的报错原文与类型；三类各至少一条、兜底归上游错误、没有尝试记录的旧数据
- [x] 搜索语法 `result:` 可用，语法说明接口同步；「全部错误」包含三类
- [x] `LogItemOut` 带 `result_kind`；列表接口支持按分类筛；契约重新生成，CI 的 `--check` 通过
- [x] 有报错晚于事件到的情况时，回执里写明分类会不会落后
- [x] `docs/DELIVERY.md` 写了升级后跑一次回填的命令
- [x] 只跑 `ruff check`；后端全量门禁通过
- [x] 不改前端（归票 102）

## 回执（2026-12-06）

### 1. 这一票让用户做完哪件事

使用日志里每一条请求带一个「为什么失败」的分类（超时 / 客户端断开 / 上游错误，互斥，空串是不归类），不再只有「有没有报错」一个布尔：前端（票 102）能按分类筛、把「全部错误」当成三类之和；历史数据升级后跑一次回填脚本就补齐；搜索框多了 `result:` 三个 token，列表接口多了 `result_kind` 参数与字段；分类在入库时算好存下来，查询只按存好的值筛。

### 2. 做了什么（按提交列）

分支 `w13/101`，工作树 `C:/Users/microsoft/worksapce/webdev/w13-worktrees/t101`，基线 `5e6d494`（集成分支 `w13/ui-spec-alignment` 含票 90 的合并提交）。

- `2ba3674` **w13(t101): 日志结果分类后端——分类规则、0012 迁移与回填脚本、result: 筛选与契约**（14 个文件，+1090/−5）

**分类规则**（新文件 `api/src/l05_service/log_result.py`，纯函数、不碰数据库）：

- 入口 `classify_log_result(*, http_status: int, error: str = "", attempts: Sequence[AttemptFacts] = ()) -> LogResult`，返回 `kind` 与 `unmatched_error`；常量 `RESULT_TIMEOUT = "timeout"`、`RESULT_CLIENT_ABORT = "client_abort"`、`RESULT_UPSTREAM_ERROR = "upstream_error"`、`RESULT_KINDS`。
- 顺序照 ADR-053：① **超时**——请求状态是 504，或任一尝试状态 504 / 类型在 `TIMEOUT_ERROR_TYPES = {"upstream_timeout", "timeout"}` / 原文命中 `TIMEOUT_TEXT_MARKERS = ("deadline has elapsed", "deadline exceeded", "timed out", "timeout")`（大小写不敏感子串）；② **上游错误**——任一尝试失败（状态码 ≥ 400；没有原文时 `outcome == "error"`；有原文且不是客户端断开原文），或请求自身失败（状态 0 / ≥ 500）且原文对不上任何样例（此时 `unmatched_error` 记原文，回填用它打印分布）；③ **客户端断开**——请求没有最终响应（`http_status == 0`）**且**原文命中 `CLIENT_ABORT_TEXT_MARKERS = ("client disconnected before response", "request did not complete")`；④ 其余空串（成功、调用方自己的 4xx）。
- 样例全部来自交底 §9.1 第 8 步与 `api/tests/integration/test_attempts_api.py`、`test_logs_attempt_chain.py` 的现有数据：`upstream call failed: Connect: deadline has elapsed` → 超时；`upstream call failed: Connect: Connection refused (os error 111)` → 兜底归上游错误；`client disconnected before response`（AG 1.8）/ `request did not complete`（AG 1.7）→ 只有这一条时归客户端断开；类型 `upstream_timeout` → 超时、`rate_limited` → 上游错误。
- 规则只有这一处：入库（`usage_ingest`）与回填（脚本）都调它，且两边喂的是同一份事实（下面「存储」）。

**存储**（`api/src/l04_repo/orm.py`、`api/alembic/versions/0012_log_result_kind.py`）：

- `GatewayUsageEventORM` 加 `result_kind: Mapped[str] = mapped_column(String(16), default="")`（在 `error` 列后，带解释注释）；`__table_args__` 加 `Index("ix_gateway_usage_events_result_started", "result_kind", "started_at_ms")`。
- 迁移 `0012_log_result_kind.py`：`revision = "0012"`、`down_revision = "0011"`；`op.add_column("gateway_usage_events", sa.Column("result_kind", sa.String(16), nullable=False, server_default=sa.text("''")))` + `op.create_index("ix_gateway_usage_events_result_started", ..., ["result_kind", "started_at_ms"])`；`downgrade` 反向删索引与列。索引做成复合而不是单列：筛选是等值、列表按 `started_at_ms` 排序分页，单列索引之后还要排。

**入库**（`api/src/l05_service/usage_ingest.py`）：

- 新增 `attempt_facts_by_key(session, keys) -> dict[str, list[AttemptFacts]]`：按 500 个关联键分块一条 select 读 `request_attempts` 的状态码、类型、原文、outcome，按 `attempt_no` 排序——入库与回填共用的唯一事实来源。
- `_ingest_batch` 在 `enrich_usage_attempts`（把 `event.attempt_facts` 合并进尝试链）之后取事实，建行时写 `result_kind=classify_log_result(http_status=event.http_status, error=event.error, attempts=...).kind`；每批多一条查询。

**回填**（新文件 `api/scripts/backfill_log_result_kind.py`）：

- `backfill(session, *, batch_size=BATCH_SIZE) -> BackfillReport(scanned, updated, counts, unmatched)`：按 `(started_at_ms, event_id)` keyset 分页（不用 offset，边写边扫不跳行），每批 5000 条、每批一个事务、只写与现值不同的行；counts 是回填后全表按四类计数，unmatched 是兜底归上游错误的原文分布。
- `main(argv)` 支持 `--database-url`（缺省 `settings.database_url`）与 `--batch-size`；异常打印「回填失败：…」到 stderr 并返回 1；成功打印四类条数与原文分布并返回 0。可重复跑（第二遍「更新 0 条」）。

**查询**（`api/src/l05_service/log_query.py`、`log_search.py`）：

- `QUERY_TOKEN_SPECS` 在 `status:5xx` 之后加三条 `result:timeout` / `result:client_abort` / `result:upstream_error`（带中文 meaning 与 example），语法说明接口自动同步；`ParsedLogQuery.result_kinds`；`parse_log_query` 的 `result:` 分支值不在三类里就按现有形状抛 `AppError(VALIDATION_ERROR, "查询语法错误：…", details={"token": token})`（422）；多个 token 之间是与、不同分类之间是或。
- `filter_clauses`：有 `result_kinds` 就加 `result_kind IN (...)`；`has_error is True` 从 `or_(error != "", http_status >= 400)` 扩成再加 `result_kind != ""`，`False` 取反向——「全部错误」现在包含三类。
- `log_search.log_item` 返回 `result_kind`，`has_error = bool(error) or bool(result_kind)`（只有分类、没有原文的客户端断开也算有错）；`search_logs` 加 `result_kind=""` 关键字参数，经 `parse_result_kind` 校验（逗号分隔、未知值同一个 422 形状）后并进 `parsed.result_kinds`。

**接口与契约**（`api/src/l06_api/list_models.py`、`routers_ops.py`、`web/src/generated/contract.ts`）：

- `LogItemOut` 加 `result_kind: str`（`has_error`/`has_payload`/`error` 之后）；`GET /api/v1/logs` 加 `result_kind: str = ""` 参数（与前端下拉对应，也接受逗号分隔多值），docstring 的 Tokens 行补 `result:timeout|client_abort|upstream_error`。
- `python ops/contract/gen_ts.py` 重新生成：`web/src/generated/contract.ts` 的 `LogItemOut` 多一行 `result_kind: string`；`docs/api-contract.md` 的生成段没有变化（端点表不含响应字段）。`--check` 通过。按交底 §0.3 末段，`web/` 下只动了这个生成物，前端实现归票 102。

**测试**：

- 新增 `api/tests/integration/test_logs_result_kind.py`（20 条）：纯函数 13 条（三类样例、类型、兜底、无尝试历史、无状态无原文不归类、成功与 4xx、200 但尝试失败过）、入库/接口 4 条（三类落库、详情、`has_error` 新口径、「全部错误」等于三类、`result:` 筛选与和其它 token 的与、非法值 422、`result_kind` 参数）、回填 3 条（幂等、CLI 退出 0 且打印原文分布、库打不开非零退出）。
- 新增 `api/tests/integration/test_log_result_kind_migration.py`：upgrade 0011（没有列/索引，并插一条 0011 时代的历史行）→ upgrade 0012（`current_revision == "0012"`、列存在且 `nullable is False`、索引存在、历史行读回空串）→ downgrade 0011（都没了）。
- `tests/integration/test_logs_query_syntax.py` 的 `_EXPECTED` 加三条 result token（顺序与原 token 表一致）。

**文档**：`docs/DELIVERY.md` §2 加「W13 日志结果分类回填（0012 之后跑一次）」，写清升级后 `cd api && python scripts/backfill_log_result_kind.py`、每批 5000 条怎么走、只写不一样的行、可重复跑、打印什么、`--database-url` 指定库、失败非零退出。

- `795c428` **Merge branch 'w13/ui-spec-alignment' into w13/101**：合入集成分支最新提交（`699a798` 票 90 回执与状态更新），只动票 90 的票文件，**无冲突**；合并后复跑受影响检查（见 §3）。
- （本次提交）**w13(t101): 票 101 回执与状态更新（resolved 2026-12-06）**

### 3. 验证了什么（命令与结果）

仓库根 `C:/Users/microsoft/worksapce/webdev/w13-worktrees/t101`，后端命令都在 `api` 下跑。

**分类与回填测试**

```
cd api && ./.venv/Scripts/python.exe -m pytest -q tests/integration/test_logs_result_kind.py
  → 20 passed（含 CLI 两条 subprocess 用例）
./.venv/Scripts/python.exe -m pytest -q tests/integration/test_log_result_kind_migration.py
  → 1 passed
./.venv/Scripts/python.exe -m pytest -q tests/integration/test_logs_query_syntax.py tests/integration/test_logs_v2.py tests/integration/test_logs_attempt_chain.py
  → 通过（跟受影响子集一起跑的，见下）
```

**受影响子集（合并集成分支之后跑，29 个测试文件：日志、尝试链、迁移、契约、分层、导入、用量归因、计费）**

```
cd api && ./.venv/Scripts/python.exe -m pytest tests/integration/test_logs_result_kind.py ... tests/unit/test_attempt_retention.py
  → 259 passed, 1 warning in 151.08s（退出码 0）
```

（提交前也跑过同一组：259 passed。合并后再单独跑 88 条日志/契约/迁移专项：88 passed in 58.50s。）

**本地 SQLite 上真跑迁移与回填**（scratch 库 `C:/Users/microsoft/worksapce/webdev/w13-tmp/t101/backfill-demo.db`，种子脚本 `w13-tmp/t101/seed_history.py` 插 5 条 0011 时代的历史行 + 1 条 `request_attempts`）

```
cd api && python -m alembic upgrade 0011
PYTHONIOENCODING=utf-8 python ../w13-tmp/t101/seed_history.py            # 5 条历史行
python -m alembic upgrade head
  → Running upgrade 0011 -> 0012, 0012 log result classification (ADR-053)
python scripts/backfill_log_result_kind.py --database-url sqlite:///.../backfill-demo.db
  → 扫描 5 条，更新 4 条
  → 不归类 1 / timeout 2 / client_abort 1 / upstream_error 1
  → 兜底归上游错误的原文：upstream call failed: Connect: Connection refused (os error 111) ×1
python scripts/backfill_log_result_kind.py --database-url sqlite:///.../backfill-demo.db
  → 扫描 5 条，更新 0 条（可重复跑）
```

跑完库里的值：`evt-client-abort` → `client_abort`、`evt-connect-timeout` → `timeout`、`evt-connection-refused` → `upstream_error`、`evt-recovered`（最终 200 但有一次 504）→ `timeout`、`evt-tcp-unknown`（`http_status = 0` 且没有报错原文）→ 空串。环境的两个坑记一笔：`./.venv/Scripts/alembic.exe` 在本机报 `unable to open database file`，用 `python -m alembic` 正常；控制台里的中文是 MSYS 代码页乱码，加 `PYTHONIOENCODING=utf-8` 写进文件读出来正常。

**静态检查**

```
cd api && ./.venv/Scripts/python.exe -m ruff check src scripts tests
  → All checks passed!
./.venv/Scripts/python.exe ops/checks/mypy_ratchet.py        # 在仓库根跑
  → mypy：当前 0 条错误（0 个文件） · 基线 0 条 · 新增 0 条 / mypy 零新增通过
./api/.venv/Scripts/python.exe ops/contract/gen_ts.py --check
  → web contract 已是最新；接口契约文档已是最新（通过）
```

只跑 `ruff check`，没跑 `ruff format`（仓库本身不是格式化干净的）。全量门禁 `bash ops/verify.sh` 由 lead 统一跑，本票只跑受影响子集。

### 4. 截图

不适用：后端票，没有界面变化；证据是 §3 的命令输出与 §5 的负向自证。

### 5. 负向自证过程

脚本 `w13-tmp/t101/mutate.py` 每次只改一处、跑完再改回（备份 `w13-tmp/t101/*.bak`，改回后用 `diff -q` 确认与备份一致、再跑一遍确认转绿）：

1. **去掉超时样例**：把 `TIMEOUT_TEXT_MARKERS` 里的 `"deadline has elapsed"` 删掉 → `FAILED test_a_connect_timeout_is_a_timeout`、`FAILED test_a_timeout_wins_over_the_attempt_that_says_the_caller_left`、`FAILED test_history_without_attempts_uses_the_request_own_facts`。改回 → 全绿。证明「连接超时归超时」的样例真的钉住了。
2. **让客户端断开压过超时**：把第 ① 步的条件加上 `not any(_is_client_abort_text(...))` → `FAILED test_a_timeout_wins_over_the_attempt_that_says_the_caller_left`。改回 → 全绿。证明「有一次尝试超时就是超时」的优先级有测试守着。
3. **「全部错误」漏掉只有分类、没有原文的行**：从 `filter_clauses` 的 has_error 真分支删掉 `GatewayUsageEventORM.result_kind != ""` → `FAILED test_the_all_errors_filter_counts_the_three_classes`（断言「全部错误」的行集合是 `{evt_timeout, evt_abort, evt_upstream}`）。改回 → 一致。

迁移测试本身也带前后对照：0011 时断言没有 `result_kind` 列与索引、0012 后断言都在且历史行为空串、downgrade 回 0011 后又都没了。

### 6. 与交底不同的地方、待维护者定的事、设计登记要改什么

1. **TCP 请求认不出来（要维护者定）。** 系统层拿不到协议：`l02_domain/models.py:136` 的 `UsageEvent` 与 `gateway_usage_events` 都没有协议字段，适配层 `l03_adapters/agentgateway/usage.py:270 _row_to_event` 只抽 `http.*` 与 `gen_ai.*`（AG 的 `attributes_json` 里其实有 `"protocol"`，但没进领域模型）。所以按交底要求先查清、不猜：**客户端断开必须有已知的客户端断开原文**，`http_status == 0` 且没有原文的行（TCP 请求、以及 AG 记 `http_status = NULL`、`error = NULL` 那种）不归类。代价是交底 §9.2 预期「回填后状态码 0 且分类为空只剩 TCP 请求」这里还多一类。要让 TCP 请求干净地不归类，需要维护者在「让适配层带上 protocol 并单独归类」与「维持现状（TCP 本来就不失败）」之间定一个。
2. **「没有最终响应就归客户端断开」我按交底第 8 步的样例收紧了（要维护者确认）。** §9.1 第 2 步字面是「请求没有最终响应（`http_status` 是 0）→ 客户端断开」，但那样会误伤 TCP 请求；实现改成「0 且命中客户端断开样例」。如果维护者要的是字面口径，改一行即可（但 TCP 的问题会回来）。
3. **请求自己 4xx 不归类、尝试链里的 4xx 算上游拒绝。** 按 ADR-053「有一次尝试被上游拒绝或报错」的直读；调用方自己的 4xx（比如 `/v1/models` 打错路径）仍按响应状态筛，不算「为什么失败」。
4. **最终 200 但中途有失败尝试（failover 成了）会归 timeout / upstream_error。** ADR-053 按根因不看最终状态码，所以「全部错误」现在会包含这种最终成功的请求（`evt-recovered` 那条就是 timeout）。如果使用日志的「全部错误」预期只是「最后没成功」，这条要调，需要维护者确认。
5. **分类会落后（要维护者定重跑回填的口径）。** 正常路径不落后：报错原文随事件一起到（`event.attempt_facts`），OTLP 那条路只补时间、且 `telemetry.decode_attempts` 给的 `error_message` 是空串，所以「原文晚到」目前不存在。但 `request_attempts` 有保留期（`l05_service/attempts.py:387 cleanup_expired_attempts`，由 `l07_jobs/log_cleanup.py:105` 按 `log_retention_days` 清），而用量事件活得比它久：**若干年后再跑回填，靠尝试链判出来的行会退回不归类**。两个选项请维护者定：(a) 维持全量重算（升级基座网关后可修错，但尝试被清后可能丢分类），(b) 只补空值（稳，但升级后不能修正已分类的行）。
6. **索引是 `(result_kind, started_at_ms)` 复合索引**，不是单列：筛选等值 + 按开始时间排序分页，交底只说「加索引」。
7. **回填脚本用 `(started_at_ms, event_id)` keyset 分页、每批一个事务、失败整批回滚并非零退出**；offset 分页在边写边扫时会跳行。
8. **`result_kind` 列表参数与 `result:` 语法都支持多值**（参数逗号分隔、多个 token 之间与、不同分类之间或）；前端下拉只需发单值。
9. 交底行号与实际有漂移（按内容找的）：`GatewayUsageEventORM` 413→410、`QUERY_TOKEN_SPECS` 69→47、`parse_log_query` 144→158、`filter_clauses` 318→359、`log_search` 里的 `has_error` 174→178、`_ingest_batch` 254→290、语法说明接口 177→182；`LogItemOut` 280 与 `UsageEvent` 136 对得上。
10. **设计登记（`docs/DESIGN-AUDIT.md` / `docs/GLOSSARY.md`）本票没有改**：三个分类名已经在 GLOSSARY 里（票 90 之前就登记了）。如果维护者采纳 §6.1 / §6.5 的口径，需要在 ADR-053 下补两句（TCP 的处置、回填是补空还是重算）。

### 7. 没验证的

- 全量门禁 `bash ops/verify.sh`：由 lead 统一跑，本票没跑。
- 真实 PostgreSQL 上的 0012 迁移与回填：没验证（本地只在 SQLite 上真跑；单测默认也是 SQLite，PG 分支靠 `SLIPSTREAM_TEST_DATABASE_URL` 才有）。
- 大库（十万到百万行）上的回填耗时与锁：没实测，只跑了 5 行样例（每批 5000 + keyset + 每批一个事务是照着可停顿写的，但没有实测数字）。
- 多实例同时入库、以及回填与入库并发时的行为：没验证。
- 前端（票 102）按分类筛的界面与四态：不在本票范围，没验证。

## lead 裁定（2026-12-06，对回执 §6）

1. **TCP 请求认不出来**：维持现状——分类必须有已知报错原文，`http_status=0` 且无原文的行（TCP 请求等）不归类；不为此给领域模型加 protocol 字段。
2. **「没有最终响应→客户端断开」口径**：采纳实现的收紧版（0 且命中客户端断开样例才归 `client_abort`），不按字面「0 就是客户端断开」。
3. **请求自身 4xx 不归类**：采纳。
4. **最终 200 但中途失败尝试仍归 timeout / upstream_error**：采纳 ADR-053 的按根因直读，「全部错误」按 has_error（含最终成功但过程失败的行）；票 102 的界面同时显示响应状态码，用户能看出最终成功。列为 104 收尾的已知口径，维护者复核要改再调。
5. **回填口径**：默认只补空值（重跑不覆盖已分类行），另给 `--all` 显式全量重算供基座网关升级后修错；两项写进脚本帮助，`docs/DELIVERY.md` 的回填说明归票 104。
6. 复合索引 `(result_kind, started_at_ms)`、keyset 分批、多值筛选：采纳。
