# W10 · W8 整体审核后的整改 交底

- 前置读物：[`w10-00-basics.md`](w10-00-basics.md)。W0 至 W7 已完成，集成分支 `w10/system-overhaul` 的代码基线 HEAD 是 `25afcfc`；交底提交是 `d3552cd`（之后只改文档，代码行号不变）。
- 依据：ADR-037 第 5 条（2026-11-28 用户裁定由服务端执行，修订注记在 ADR 末尾）；ADR-020 修订注记（2026-11-28 用户裁定：批量改价要么都成功、要么都不算）；ADR-016 修订注记（2026-11-28 用户裁定：价目导入接口补上 `billing:cost`）；ADR-027、ADR-026 修订注记（2026-11-28 用户裁定：批量删除要么都删、要么都不删，批量启停与冷却不变）；ADR-034（界面上的说法叫「基座网关」）；W6 票 10 定的「关闭行置尾」规则；2026-11-27 整体审核的结论。
- 并行：三个工位同时做（甲后端、乙前端、丙测试与门禁），丁（文档）排在其后，或者顶替先完工的那个工位进场。通用约定第 6 节规定同一时间最多 3 个工位。
- 这一波不另开实施票。工作项编号（甲-1、乙-3 这样）就是工单号，回执按编号逐条对应。
- 范围：只修审核查出来的问题，不新增功能。代码行号以 `25afcfc` 为准；交底提交 `d3552cd` 只改文档，代码行号不变。文件一改行号就会变，找不到行时按函数名或检查名找。

## 要达成的结果

1. 在主工作区跑 `ops/verify.ps1`，默认 19 道加 `--full` 追加的 3 道，全部 PASS，跑完 `git status` 干净。跑 `--full` 前先设置 `SLIPSTREAM_TEST_DATABASE_URL` 与 `AG_BINARY`；三个追加门禁出现 SKIP 按失败处理。
2. 启动对账在配置目录没了的时候能把配置恢复回来。
3. 「自动调整」的配置版本不能通过接口回滚。
4. 五张服务端分页的表，默认视图里关闭的行重新排在最后。
5. 批量改价整批要么都生效、要么都不算，不再有「部分完成」。
6. 没有 `billing:cost` 的账号调不了价目导入接口，价目页的「导入 JSON」按钮也按这个口径显示。
7. 批量删除（上游模型、公开模型、上游渠道、上游密钥）要么都删、要么都不删，不再有「部分完成」；批量启停和批量冷却照旧逐条。

审核时五道红门禁的现状，做完应当变成：

| 门禁 | 现状（`25afcfc`） | 做完应是 | 谁修 |
|---|---|---|---|
| `backend-pytest` | 1 个失败（`test_seed_refuses_the_default_data_store`），其余 1497 通过 | 0 失败 | 丙 |
| `frontend-contract-ui-foundation` | 132/146 通过 | 146/146 | 乙 |
| `frontend-contract-semantic-dirty` | 41/48 通过 | 48/48 | 乙 |
| `backend-binary-tests` | 16 个里 2 个不过 | 全过 | 丙 |
| `backend-real-gateway-contract` | 4 个通过，8 个在准备阶段出错 | 全过 | 丙 |

---

## 第 0 步 · 环境（第一个开工的工位做，做完写进回执）

1. **给主工作区的 `api/.venv` 补两个依赖。** 它现在没有 alembic 和 psycopg，`--full` 里三道门禁因此跑不了。这两样用户 2026-11-25 已同意装（通用约定红线 4 的例外），都已在 `api/pyproject.toml` 里（第 10、17 行）。这个 venv 是 uv 建的、没有 pip（`README.md` 第 65 行），要用：

   ```
   cd api
   uv pip install -e . --python .venv/Scripts/python.exe
   ```

   装完确认：`api/.venv/Scripts/python.exe -c "import alembic, psycopg; print('ok')"`。

2. **PostgreSQL 测试库。** 容器 `slw10-pgtest` 还在（票 77 清理时用户逐项点头留下的）。连接串（口令 `slw10-pgtest`；早先的计划值是 `slw10_test`，连错会报 `password authentication failed`）：

   ```
   postgresql+psycopg://postgres:slw10-pgtest@127.0.0.1:15432/postgres
   ```

   设进环境变量 `SLIPSTREAM_TEST_DATABASE_URL`。连不上就停下来报告，不要自己重起容器，更不要动别的容器。

3. **基座网关二进制。** `ops/experiments/ag-lab/bin-e14/agentgateway.exe` 在位，`ops/verify.ps1` 第 27 行自己找得到，不用设 `AG_BINARY`。单独跑相关测试时才要设（见丙-1）。

4. **两个环境上的坑。**
   - `frontend-build` 若报删除临时文件「Access is denied」：那是沙箱不让删 `%TEMP%` 里的东西，不是代码问题。把 `TEMP`、`TMP` 指到一个被忽略的目录再跑（例如先建 `web/.scratch/tmp`）。
   - 测试的临时目录落在仓库里（`api/.tmp-*`，见 `api/tests/conftest.py` 第 66 至 72 行的 `_TEST_TMP_PATTERNS`），中途打断会留下没被忽略的文件。丙-5 会把这类路径加进 `.gitignore`；提交前 `git status` 看一眼。

5. **最终验收在主工作区跑**（仓库根目录，分支 `w10/system-overhaul`），不在 worktree 里跑：`backend-pytest` 那道门禁用的是主工作区的 `api/.venv`，而且有一条测试在干净的 worktree 里是绿的、在主工作区是红的（丙-4）。在自己的 worktree 里开发时用你惯用的解释器跑单测即可。

   ```powershell
   $env:SLIPSTREAM_TEST_DATABASE_URL = "postgresql+psycopg://postgres:slw10-pgtest@127.0.0.1:15432/postgres"
   .\ops\verify.ps1
   .\ops\verify.ps1 --full
   ```

---

## 文件归属

只改自己名下的文件。要改别的文件，先停下来说明。

| 工位 | 能改的文件 |
|---|---|
| 甲 | `api/src/l06_api/list_support.py`、`routers_upstreams.py`、`routers_models.py`、`routers_apikeys.py`、`routers_policies.py`；`api/src/l05_service/rollout.py`、`availability.py`；`api/src/server.py`；`api/src/l03_adapters/registry.py`；`api/tests/integration/test_list_contract.py`、`test_revision_rules.py`、`test_startup_config_consistency.py`、`test_startup_checks.py`、`test_startup_security.py`、`test_pricing_io_api.py`；`docs/api-contract.md`；甲-6 另加 `api/src/l06_api/schemas.py`、`api/src/l05_service/pricing.py`，以及重新生成出来的 `web/src/generated/contract.ts`（只由生成器改，不手改）；甲-7 另加 `api/src/l06_api/routers_pricing_io.py`；甲-8 另加 `api/src/l05_service/auto_public.py`、`crud.py`、`upstream_ops.py`、`concurrency.py`，以及 `api/tests/integration/test_model_management_api.py`、`test_upstream_actions.py` |
| 乙 | `web/scripts/check-ui-foundation.mjs`、`check-semantic-dirty.mjs`；`web/src/pages/upstreams.tsx`、`client_keys.tsx`（只改排序初值）；`web/src/pages/models.tsx`（排序初值、批量改价弹窗、`runBatch` 里清勾选的时机）；`web/src/components/users/users-panel.tsx`（只改排序初值）；`web/src/lib/format.ts`、`web/src/components/ops-settings/fx-section.tsx`；`web/src/pages/upstream_detail.tsx`（只改一句注释）；`web/src/pages/logs.tsx` 与 `web/src/components/logs/` 下新建的文件；`web/src/lib/notification-read.ts`、`web/src/components/layout/notification-center.tsx` 及两者的测试；`web/src/lib/control-plane/http-adapter.ts` 及其测试（可选）；乙-6 另加 `web/src/components/pricing/upstream-prices.tsx`、`web/src/components/pricing/batch-price-dialog.tsx`（新建）、`web/src/lib/pricing/document.ts` 及其测试、`web/src/lib/control-plane/operations/prices.ts`（只给 `PriceExportRow` 加可选 `version`）、`web/src/lib/control-plane/memory-prices.ts`（只在类型需要时改）；乙-7 另加 `web/src/components/pricing/pricing-tab.tsx`、`web/src/components/pricing/price-io.tsx`（只改一句说明文字）；乙-8 另加 `web/src/components/models/availability.ts`（只改一句注释）、`web/src/components/upstreams/keys-panel.tsx`、`web/src/lib/control-plane/memory-adapter.ts` 及其测试、`web/src/lib/control-plane/memory-models.test.ts` |
| 丙 | `api/tests/real_gateway/test_gateway_contract.py`；`api/tests/integration/test_apply_binary_gate_real.py`、`test_seed_baseline.py`；`api/tests/unit/test_ag_binary_validate.py`；`.gitignore`；删除 `api/src/l06_api/cors.py` |
| 丁 | `docs/contracts/billing.md`；`README.md`；`docs/DECISIONS.md`（只改丁-3 列出的那几条状态行与注记）；`docs/DELIVERY.md`；`docs/api-contract.md`（只清过时手写段）；`.scratch/system-overhaul/deferred.md` |

---

## 工位甲 · 后端

每做完一项，在 `api/` 下跑 `ruff check src tests scripts`、`ruff format <改过的文件>` 和 `.venv/Scripts/python.exe -m pytest tests/integration/<相关的文件>`。

### 甲-1 启动对账前先补齐密钥文件（功能缺陷）

**现象**（审核时已复现）：数据库里有生效版本，配置目录整个没了（或只有密钥文件没了），启动对账会把归档的配置重新下发，但下发失败，报的是「配置未通过 agentgateway --validate-only 校验……read resource file ……keys\……#1.key」。结果是基座网关拿不到配置，系统状态里只留一条「自动重新下发失败」。

**原因**：`api/src/server.py` 的 `_check_config_consistency`（第 266 至 336 行）只重放配置文本（第 319 行的 `adapter.apply(...)`），不重建密钥文件。保存和回滚两条路径在下发之前都会先把密钥文件写回去，写法在 `api/src/l05_service/rollout.py` 第 684 至 687 行。

**改法**：

1. `_check_config_consistency` 里，第 315 行「没有不一致就直接返回」的判断之后、第 319 行 `adapter.apply` 之前，加一段：开一个 session，调
   `adapter.materialize_credentials(rendering.stored_credential_files(session), prune=False)`。
   `rendering` 是 `rollout.py` 第 53 行导入的 `l05_service.rendering`，`server.py` 里补同样的导入。只在确实要重新下发时才补齐，配置一致时不动密钥文件。
2. 补齐失败（抛异常）按「自动重新下发失败」处理：返回不通过的检查项，文案照第 325 至 326 行的写法，前面加一句「补齐密钥文件失败」。

**测试**：`api/tests/integration/test_startup_config_consistency.py` 加一条「配置目录被清空后能恢复」，放在现有 6 条之后。造版本的办法照同文件第一条用例（第 60 行 `test_config_file_written_without_marker_is_reapplied`），但造数时要带至少一个上游密钥，否则配置里没有密钥文件引用，测不出这个缺陷。步骤：正常下发一次；把配置目录里的文件全删掉；调 `_check_config_consistency(factory, adapter)`；断言检查项通过，配置文件和密钥文件都回来了。

### 甲-2 「自动调整」的版本不许回滚（ADR-037 第 5 条）

**现状**：回滚接口只拦「只剩摘要」的版本（`rollout.py` 第 665 至 672 行）。「自动调整」的版本（`trigger == "auto"`）只是在前端列表里默认收起（票 61），直接调接口仍能回滚过去。

**改法**：

1. `Rollout.rollback`（`rollout.py` 第 651 行起）里，「只剩摘要」那段判断之后（第 672 行之后、第 673 行 `previous = self._latest_active()` 之前）加：

   ```python
   if target.trigger == TriggerKind.AUTO:
       raise AppError(
           ErrorCode.VALIDATION_ERROR,
           "自动调整的版本不作为回滚目标；如需回到那一刻的配置，请选择相邻的人工下发版本",
           details={"revision": revision_id},
       )
   ```

   文案与前端回滚按钮上的说明是同一句（`web/src/lib/config-revisions/list.ts` 第 73 至 81 行），不要换说法。这个判断在取锁和写任何东西之前，位置不要往后挪。
2. `docs/api-contract.md` 第 684 行（回滚接口那一行）的说明末尾补：「`trigger=auto` 的版本回 422 `VALIDATION_ERROR`（ADR-037 第 5 条）」。
3. 决策记录 Lead 已补了修订注记，不用改。

**测试**：`api/tests/integration/test_revision_rules.py` 加 `test_rollback_to_an_auto_revision_is_rejected`，放在 `test_rollback_to_a_summary_only_revision_is_rejected`（第 415 行）旁边。造一条「自动调整」的版本：照 `test_manual_apply_with_identical_content_reapplies_without_archiving`（第 157 至 180 行）的写法调 `save_and_apply`，`trigger` 用默认值（就是 `TriggerKind.AUTO`，见 `rollout.py` 第 252 行），内容要先有变化才会多留一条版本。然后 `client.post(f"/api/v1/config/rollback/{auto.id}")`，断言：状态码 422、`code == "VALIDATION_ERROR"`、`message` 是上面那句；没有新增 `trigger == "rollback"` 的版本；生效版本没变。

现有的回滚用例（同文件第 216、279、320 行，以及 `test_config_rollback.py`）回滚的都是人工下发的版本，应当照旧通过。如果某个用例是回滚到自动版本的，那是用例要改，不是把拦截放宽。

### 甲-3 默认视图里关闭的行排在最后（服务端排序）

**背景**：W6 票 10（用户故事 41 至 43）定的规则是「没点列排序时，关闭的行排在最后；点了某一列，就严格按那一列排」（`web/src/lib/table-order.ts` 第 1 至 5 行、`web/src/components/data-table.tsx` 第 280 至 281 行的注释）。W10 票 53 把五张表改成服务端分页后，表格只拿得到当前一页，`data-table.tsx` 第 283 行在服务端分页模式下直接跳过置尾，这条规则就丢了。现在把它挪到服务端。

**规则**（与原来一致）：

- 请求没带 `sort`、也没带 `order`：启用的行在前，关闭的行在后；两组内部各按默认列排，再按 `id`。
- 请求带了 `sort` 或 `order`：严格按请求排序，关闭的行不置尾。

**改法**：

1. `api/src/l06_api/list_support.py` 的 `order_by_stable`（第 86 至 101 行）加一个可选参数 `closed_last`，类型是任意 SQL 布尔表达式，真表示关闭。传了就在 `order_by` 的最前面加一项 `closed_last.asc()`，其余不变。不传时行为与现在完全一样（其余六个调用处都不传）。
2. 五个接口照下表接入。写法统一：请求带了排序就照旧走 `parse_sort`；没带就用表里的默认列和方向，并把关闭表达式传给 `order_by_stable`。

| 接口 | 处理函数 | 关闭的表达式 | 不带排序时的默认 |
|---|---|---|---|
| `GET /api/v1/upstreams` | `routers_upstreams.py` 的 `list_upstreams`（第 142 行，排序在第 170 行） | `UpstreamORM.enabled` 为假 | `created_at_ms` 升序 |
| `GET /api/v1/upstream-models` | `routers_models.py` 的 `list_upstream_models`（第 285 行，排序在第 330 行） | `UpstreamModelORM.enabled` 为假，或 id 属于「因封禁规则而关闭」的集合 | `created_at_ms` 升序 |
| `GET /api/v1/public-models` | `routers_models.py` 的 `list_public_models`（第 675 行，排序在第 708 行） | `PublicModelORM.enabled` 为假，或 id 属于「因封禁规则而关闭」的集合 | `created_at_ms` 升序 |
| `GET /api/v1/api-keys` | `routers_apikeys.py` 的 `list_keys`（第 557 行，排序在第 595 行） | `ApiKeyORM.status != "active"` | `created_at_ms` **降序** |
| `GET /api/v1/users` | `routers_apikeys.py` 的 `list_users`（第 251 行，排序在第 289 行） | `UserORM.status != "active"` | `created_at_ms` **降序** |

三点说明：

- **两个模型表的「关闭」要和界面上的行色同一口径。** 前端的 `modelRowRank`（`web/src/components/models/availability.ts` 第 286 至 289 行）认的是「开关关了，或可用性状态是关闭」。后端 `_row_view`（`api/src/l05_service/availability.py` 第 779 至 805 行）给出「关闭」的第二条路是：本行或所属上游上有一条生效中的 `ban` 规则（第 792 至 797 行）。在 `availability.py` 里加一个纯函数，从 `evaluate` 的结果算出这两个 id 集合。**函数必须同时接收 `rules_by_scope` 和 `upstream_id_by_model`**：只按 `rules_by_scope` 会漏掉「所属上游的 ban」。也可以直接用 `AvailabilitySnapshot.upstream_model_view/public_model_view`，它们已经含 ancestor ban 与 cooldown 区分。注意 `evaluate` 结果里的 `excluded_*_ids` 不能直接拿来用：它把冷却规则也算进去了，冷却的行不置尾。`list_public_models` 本来就调了 `evaluate(session)`（第 717 行，在取数之后），挪到排序之前；`list_upstream_models` 里是否调了 `evaluate`，看代码，没有就加。
- **默认方向。** 五个页面现在带去请求的默认排序是：上游、上游模型、公开模型三张表 `created_at_ms.asc`，连接密钥与用户列表 `desc`（见乙-1 表第 1 至 5 行）。后两个接口不带排序时的默认方向因此从升序改成降序，页面上看到的顺序不变。若有现有测试是按「接口不带 `sort` 时连接密钥或用户按创建时间升序」写的，改测试。
- 用户的树视图走另一个接口（`GET /api/v1/users/tree`，`routers_apikeys.py` 第 299 行），不受影响。

3. `docs/api-contract.md` 第 0.3 节「分页」（第 93 行起）补一条：「上游渠道、上游模型、公开模型、连接密钥、用户五个列表不带 `sort` 时，关闭的行排在最后；带了 `sort` 则严格按请求排序。」

**测试**：`api/tests/integration/test_list_contract.py` 里，`test_upstream_list_searches_case_insensitively_and_sorts`（第 84 行起）之后加：五个接口各一条，不带排序时启用的行全在前、关闭的行全在后；带 `sort=name` 时关闭的行按名字排在它该在的位置。上游模型再加一条：开关开着、但被 `ban` 规则关掉的行也算关闭。造上游照该文件已有的 `_add_upstream`；造模型、公开模型、连接密钥、用户，用 `api/tests/integration/` 下现成的 `seed_` 函数。

前端那一半（五个页面不再预置排序）和五条契约检查归乙-1 表第 1 至 5 行。

### 甲-4 启动检查里的遥测探测改走 `registry`（低优先级）

**现状**：`api/src/server.py` 第 39 行直接 `from l03_adapters.agentgateway import telemetry`，`_check_telemetry`（第 168 至 194 行）里六处直接调 `telemetry.*`。同一文件里启动遥测接收端走的是 `l03_adapters.registry.start_telemetry`（第 40、483 行）。`api/src/l03_adapters/registry.py` 是适配层的统一入口，`server.py` 不该再伸手进具体适配器的模块。

**改法**：在 `registry.py` 加转发，`server.py` 不再导入 `l03_adapters.agentgateway`。转发的形状你定（一个返回探测结果的小对象，或者几个函数），要求三条：行为不变；实现仍留在 `api/src/l03_adapters/agentgateway/telemetry.py`；三个启动检查的测试文件照旧全过。

这一项不影响验收的其它条目。时间紧可以不做，不做就在回执里写明。

### 甲-5 给用户看的失败标题里去掉版本号

`api/src/l06_api/routers_policies.py` 第 169、273、373 行的标题是「策略配置（护栏配置、MCP 配置）未通过 AG 1.7 校验，未保存」。界面上的说法统一叫「基座网关」，不带版本号（ADR-034）。三处改成「……未通过基座网关校验，未保存」。

术语门禁的 `ag-version-copy` 规则（`ops/checks/terminology_audit.mjs` 第 325 至 333 行）不扫后端代码，所以这三处没被拦。没有测试断言这三句标题。

### 甲-6 批量改价整批成败（后端）

**背景**：界面上的两个「批量改价」弹窗现在是逐个模型各发一个保存请求，各自保存、各自下发，中途有失败的就会改了一半（弹窗那一半见乙-6）。用户 2026-11-28 裁定：批量改价要么都成功、要么都不算（ADR-020 修订注记）。

仓库里已经有整批成败的价目写入接口：`POST /api/v1/prices/import`（`api/src/l06_api/routers_pricing_io.py` 第 48 至 89 行）。它先把全部行校验一遍，有一行错就整批 422、一行不写；待补价补算和下发在同一个事务里，下发失败整体回滚。弹窗改走它。`PriceImportRow` 的注释本来就写着批量编辑器用这个形状（`api/src/l06_api/schemas.py` 第 266 至 267 行），只是两个弹窗一直没接上。后端只差一样：这个接口不查版本号，而单行改价是查的（`api/src/l06_api/routers_models.py` 第 444 行）。不补上，批量改价会覆盖别人刚改过的价格。

**改法**：

1. `api/src/l06_api/schemas.py` 的 `PriceImportRow`（第 262 至 298 行）加一个可选字段 `version: int | None = Field(default=None, ge=1)`，含义是「打开页面时这一行的版本号」。类上的注释补一句：批量改价弹窗按 id 逐行带上它，JSON 文件导入不带。
2. `api/src/l05_service/pricing.py` 的 `import_model_prices`（第 315 至 402 行）。在逐行校验的循环里（第 335 至 377 行）定位到 `target`、并且这一行没有别的错误之后，若这一行带了 `version` 且与 `current_version(target)` 不同，记进一个 `conflicts` 列表，每项带 `id`、`name`、`your_version`、`latest_version`、`updated_at_ms`（后两个取自 `api/src/l05_service/concurrency.py` 第 75 至 80 行的 `current_version`、`current_updated_at_ms`）。`patch` 为空的行这次不写，跳过不查。循环结束之后、第 379 行那段「有错就 422」之后、第 391 行开始写入之前，`conflicts` 非空就抛 409 `CONFLICT`：文案用 `concurrency.py` 第 30 行的 `CONFLICT_MESSAGE`；`details` 里放全部冲突行 `conflicts`，并带上第一行的 `entity`（「上游模型」）、`id`、`latest_version`、`updated_at_ms`、`your_version`，与单行冲突（`concurrency.py` 第 83 至 102 行的 `version_conflict`）同一个形状，前端的冲突提示才认得。没带 `version` 的行不查。
3. 重新生成契约：在仓库根目录跑 `api/.venv/Scripts/python.exe ops/contract/gen_ts.py`。它更新 `web/src/generated/contract.ts` 和 `docs/api-contract.md` 里生成的那一段，`generated-contract` 门禁会比对。注意 `prices/import` 路由收的是 `dict`，`PriceImportRow` 不在 OpenAPI schema 里，`gen_ts` **不会**生成 `version`；前端的 `version` 类型要单独改 `operations/prices.ts` 与 `document.ts`（乙-6）。
4. `docs/api-contract.md` 第 614 行那段「POST /api/v1/prices/import」的手写说明里补两点：行里可以带 `version`，带了而对不上就整批 409；「批量改价」弹窗也走这个接口，整批要么都生效、要么都不算。

**测试**：加在 `api/tests/integration/test_pricing_io_api.py`，放在 `test_import_value_bounds_and_duplicates_fail`（第 231 行）之后：

- 三行里有一行 `version` 过期：409，`details.conflicts` 只列这一行；三行都没被改；没有新增配置版本。
- `version` 全部正确：200，各行都改了。
- 下发失败：照 `api/tests/integration/test_save_and_apply.py` 第 44 行的 `_StubAdapter` 做一个拒绝下发的适配器，断言整批没写入、待补价补算没留下扣费、留了一条 `status=failed` 的配置版本。

不带 `version` 的行为不变，现有用例照旧通过。

**权限**：导入接口原来只要 `upstream_models:write`，补上 `billing:cost` 见甲-7（用户 2026-11-28 裁定）。

### 甲-7 价目导入接口补上 `billing:cost`（ADR-016 修订注记）

**背景**：新建模型和单行改价都要求 `billing:cost`（`api/src/l06_api/routers_models.py` 第 251、427 行），价目导入接口只要求 `upstream_models:write`。也就是没有 `billing:cost` 的账号改不了单个模型的价格，却能通过导入整批写入进价。十期之前就是这样。用户 2026-11-28 裁定补齐：写价格一律要 `billing:cost`。批量改价改走导入接口之后（甲-6），这一条更要补上。

**改法**：

1. `api/src/l06_api/routers_pricing_io.py` 第 51 行的 `dependencies=[Depends(apply_queue_turn)]` 改成 `[Depends(require("billing:cost")), Depends(apply_queue_turn)]`，与 `routers_models.py` 第 427 行同一个写法、同一个顺序。第 57 行的 `principal=Depends(require("upstream_models:write"))` 不动。导出接口（第 42 行）不动。
2. 同文件第 11 至 14 行的模块注释跟着改：导出要 `upstream_models:read`；导入要 `billing:cost` 和 `upstream_models:write`，与单行改价一致；没有新增权限键。
3. 重新生成契约（命令见甲-6 第 3 条）。接口表里导入那一行的权限列会变成两个键。
4. `docs/api-contract.md` 手写的两处改成「`billing:cost`、`upstream_models:write`」：第 587 行表格里的权限列，第 614 行标题后面的括号。第 614 行那段里补一句：没有 `billing:cost` 时回 403 `FORBIDDEN`。

**测试**：`api/tests/integration/test_pricing_io_api.py` 里 `test_export_filters_cost_fields_without_billing_cost_and_import_denied`（第 308 行起）验证的是「没有写权限被拒」。在它后面加一条 `test_import_requires_billing_cost`：照第 318 至 321 行建一个角色，权限只给 `upstream_models:write`；照第 322 行用它登录；POST 导入（请求体照第 334 行），断言 403、`code == "FORBIDDEN"`、`_model_row(factory)` 读到的值没变。同一个请求体换 admin 客户端发是 200。

现有的导入用例都用 admin，照旧通过。界面的那一半见乙-7。

### 甲-8 批量删除整批成败（后端；ADR-027、ADR-026 修订注记）

**背景**：用户 2026-11-28 裁定，批量启停和批量冷却照旧逐条成败（ADR-027 第 2 条不变），批量删除改成要么都删、要么都不删。涉及四处：

| 接口 | 处理函数 | 现在 |
|---|---|---|
| `PATCH /api/v1/upstream-models/batch`、`PATCH /api/v1/public-models/batch` | `api/src/l06_api/routers_models.py` 的 `_apply_batch`（第 933 至 1017 行） | 删不掉的行进 `failed[]`，不存在的 id 进 `missing[]`，其余照删 |
| `PATCH /api/v1/upstreams/batch` | `api/src/l05_service/upstream_ops.py` 的 `batch_upstreams`（第 1142 至 1175 行） | 同上 |
| `POST /api/v1/upstreams/{id}/keys/batch-delete` | 同文件的 `batch_delete_keys`（第 341 至 380 行） | 逐把回报；全选时删到只剩一把，最后一把单独报错 |

密钥的批量测试是「测」，不是写，每把密钥的结果本来就是它要回报的内容，不动。

顺带有一个现成的坑：`api/src/l05_service/crud.py` 的 `delete_upstream_model` 先删掉这个模型名下自动生成的直连公开模型（第 504 行），再查还有没有人工写的引用（第 505 至 516 行）。单行删除被拒时整个请求不提交，没有影响；批量时这个异常被 `_apply_batch` 第 1000 行接住、接着删下一行，那次删除就跟着这一批提交了。按下面的改法（先查完、再动手），这个问题一并消失。

**改法**：原则是先查完、再动手。查的时候一个字都不写；查到任何一行删不了或已不存在，整批回 409，一行都不删。

1. `api/src/l05_service/auto_public.py` 加一个只读查询 `hand_authored_references(session, upstream_model_ids) -> list[ModelTargetORM]`：返回引用了这些上游模型、而且所属公开模型不是自动生成的成员行（外连接 `PublicModelORM`，公开模型不存在或 `auto_generated` 为假都算）。同文件的 `remove_for_upstream_model`（第 170 至 199 行）删掉的恰好是「自动生成」的那一部分，所以它删完以后剩下的，就是这个查询的结果。`crud.py` 第 40 行已经导入了这个模块，`upstream_ops.py` 第 1105 行有函数内导入，照用。
2. `api/src/l05_service/concurrency.py` 加 `batch_delete_refused(kind: str, failed: list[dict], missing: list[str]) -> AppError`，放在 `unique_conflict`（第 196 行）后面。它返回 409 `CONFLICT`，`details` 是 `{"failed": failed, "missing": missing}`，`failed` 每项是 `{id, name, code, message, details}`。文案是「批量删除{kind}没有执行，整批都没有删除：」后面接原因，各原因用「；」隔开：
   - 有删不掉的行：「N 个删不掉（名称：它单独删除时那句文案；……）」，最多列 3 个，超过写「；等共 N 个」。
   - 有不存在的：「N 个已不存在」。
3. `api/src/l05_service/crud.py`：在 `delete_upstream_model`（第 497 行）上面加 `upstream_model_delete_blocker(session, upstream_model_id) -> AppError | None`，内容就是现在第 505 至 516 行那段（查引用改成 `hand_authored_references`，取第一条），查到就返回那个 409，查不到返回 `None`。`delete_upstream_model` 第 505 至 516 行换成调它，不为空就 `raise`；位置还在第 504 行之后。`delete_public_model` 没有拦截条件，不动。
4. `api/src/l05_service/upstream_ops.py`：
   - 在 `delete_upstream`（第 1095 行）上面加 `upstream_delete_blocker(session, upstream) -> AppError | None`，结构照现在第 1109 至 1124 行那段（取模型 id 列表、拼文案和 `details`），但**查引用必须用第 1 步的 `auto_public.hand_authored_references`，不能用原始 `ModelTargetORM` 查询**：`batch_upstreams` 的预检发生在 `delete_upstream` 之前，自动生成的公开模型成员还在，原始查询会把它们误当人工引用。查到返回 409，查不到返回 `None`。`delete_upstream` 第 1109 至 1124 行换成调它，位置还在那个删自动生成行的循环之后。补一条测试：上游带自动生成的直连公开模型时，批量删除成功，不被 409 误拦。
   - `batch_upstreams`（第 1142 行）：`action == "delete"` 时，在第 1150 行的循环之前先查一遍（重复的 id 只算一次，与循环里的 `seen` 一致）。每个 id 取上游，取不到的进 `missing`；`upstream_delete_blocker` 不为空的进 `failed`：`id`、`name`（上游的 `name`）、`code`（`exc.code.value`）、`message`（`exc.message` 加「（模型名、模型名）」，模型名取自 `exc.details["models"]`）、`details`（照搬）。`failed` 或 `missing` 非空就 `raise batch_delete_refused("上游渠道", failed, missing)`。都空才进原来的循环；循环里 `delete` 分支去掉 `try/except`（第 1159 至 1163 行），直接调 `delete_upstream`。`enable`、`disable` 两个分支一个字不动。第 1145 行的注释改掉。
   - `batch_delete_keys`（第 341 行）：改成先查后写。第 350、351 行取出 `rows`、`by_id` 之后，把请求里的 id 按顺序去重，逐个看：取不到的记一条 `{key_id, ok: False, error: "密钥不存在"}`；存在的那些如果与 `rows` 的把数相同（这一批会把密钥删光），它们每一条都记 `{key_id, ok: False, error: "至少保留一把密钥；如需停止调用请直接停用上游"}`。记下的条目只要有一条，就抛 409 `CONFLICT`：文案是「批量删除密钥没有执行，一把都没有删：」加原因（「N 把已不存在」「这批会把密钥删光，至少保留一把；如需停止调用请直接停用上游」，用「；」隔开），`details` 是 `{"items": 记下的条目}`。一条都没有才 `_save_keys`、`_audit`（第 370 至 379 行不动）。成功响应的形状不变，`items` 里每项的 `ok` 都是 `True`。第 349 行的注释改掉。
5. `api/src/l06_api/routers_models.py` 的 `_apply_batch`：加一个必填的关键字参数 `kind`（「上游模型」或「公开模型」），两个调用处（第 412、755 行）传进去，只用在下面的文案里。`action == "delete"` 时，在第 966 行的循环之前先查一遍：先把 ids 按顺序去重（重复 id 只保留第一次），再对去重后的 id 用 `repo.get` 取行，取不到的进 `missing`；是 `UpstreamModelORM` 的调 `crud.upstream_model_delete_blocker`，不为空的进 `failed`（照第 1002 至 1009 行的写法，多一个 `name`）；`PublicModelORM` 没有拦截条件。`failed` 或 `missing` 非空就 `raise batch_delete_refused(kind, failed, missing)`。都空才进原来的循环；循环里 `delete` 分支去掉 `try/except`，异常直接往上抛（这时还什么都没写，`save_and_apply` 也走不到）。其余动作（启用、关闭、冷却、解除）一个字不动。第 944 至 951 行的注释改成只说启停与冷却是逐条回报。
6. `api/src/l06_api/schemas.py` 第 526 行、`api/src/l06_api/routers_upstreams.py` 第 235 行两条注释改掉：批量删除密钥是整批成败，删不了回 409、一把不删。
7. 重新生成契约（路由上的注释会进接口表）。
8. `docs/api-contract.md` 手写的四处：
   - 第 426、427 行两张表末尾补：「`delete` 是整批成败：任何一行删不掉或已不存在 → 409 `CONFLICT`，一行都不删，`details.failed`、`details.missing` 列明（ADR-027 修订注记）」。
   - 第 444 行「批量语义」那一句后面补同样一句。
   - 第 428 行 `PATCH /api/v1/model-targets/batch` 整行删掉：代码里没有这个接口（`routers_models.py` 里成员只有第 877 行的 GET）。

**测试**（先改写死旧做法的三张，再补两张）：

- `api/tests/integration/test_model_management_api.py` 第 743 行 `test_batch_availability_and_delete_partial_success`：名字里的 `partial_success` 去掉；前面冷却、解除、两个 422 的断言不动；第 784 至 793 行那段改成：409、`code == "CONFLICT"`、`details.failed` 只有 `ids["upstream_model_id"]`、`details.missing == ["does_not_exist"]`、文案里有「整批都没有删除」；`free` 那个模型还在列表里。
- 同文件加一张公开模型的：`PATCH /api/v1/public-models/batch` 删两个，其中一个 id 不存在 → 409，存在的那个没被删。
- `api/tests/integration/test_upstream_actions.py` 第 385 行 `test_batch_enable_disable_delete_with_per_item_report`：前半段启停逐条回报的断言不动；第 405 至 415 行改成 409、`details.failed[0]["id"] == ids["upstream_id"]`、`second` 还在（GET 回 200）。名字改成 `test_batch_enable_disable_report_per_item_and_delete_is_all_or_nothing`。
- 同文件第 423 行的参数去掉 `"delete"`；另加一张：`delete` 带一个不存在的 id → 409。
- 同文件第 101 行 `test_batch_delete_reports_per_key_and_keeps_the_last`：改成三步。第一次请求不变（两把存在的加一个不存在的）→ 409，上游还是 3 把密钥；去掉不存在的那个再发 → 200、`deleted == 2`、`items` 都是 `ok`；把最后一把删掉 → 409、文案里有「至少保留一把」、那把还在。第 140 行空列表回 422 的断言不动。

现有的单行删除用例（两个文件里的删除保护）照旧通过。挂了先查是不是第 3、4 条改坏了，不是去放宽拦截。

**我按判断定的，可否决**：全选密钥删除时，原来是删到只剩一把，现在是整批不删。依据是「删除收紧」和「至少保留一把」两条都要满足，而「删了 19 把、剩 1 把报错」正是一种混合结果。

---

## 工位乙 · 前端

每做完一项，在 `web/` 下跑 `npm run typecheck`、`npm run lint`、`npm test`，以及 `node scripts/check-ui-foundation.mjs`、`node scripts/check-semantic-dirty.mjs`（下面称「五条命令」）。乙-6 要等甲-6 合入之后再做，它用的类型来自甲-6 重新生成的契约。乙-8 同理，要等甲-8 合入之后再做。乙-7 不依赖别人。

### 乙-1 两道契约检查的 21 项失败

**原则**：先分清是「产品退化了」还是「检查过时了」。产品退化的修产品；检查过时的改检查，并在改动的上方加一句注释写明依据的票号。不许为了让检查通过去改产品（表里写「改检查」的行），也不许整条检查删掉（只改过时的那几句断言）。

`web/scripts/check-ui-foundation.mjs` 的 14 项：

| # | 行号 | 检查 | 为什么失败 | 处理 |
|---|---|---|---|---|
| 1 | 1503 | 模型管理：两张表都接入行色与关闭置尾 | 要两张表都传 `closedLast={modelRowRank}`。票 53 之后它们是服务端分页，表格只见当前页，这个 prop 不起作用（现在 0 处） | 改产品：`web/src/pages/models.tsx` 第 274 至 277 行、第 751 至 754 行两处 `useState` 的初值改成 `null`。改检查：第 1506、1511 行那两处对 `closedLast={modelRowRank}` 的计数，换成数 `useState<ServerSortState \| null>(null)` 出现至少 2 次；其余断言不动。排序本身由甲-3 在服务端做 |
| 2 | 1653 | 连接密钥：状态列只表达启停…… | 要传 `closedLast={keyClosedLast}`，同上 | 改产品：`web/src/pages/client_keys.tsx` 第 53 至 56 行初值改成 `null`。改检查：第 1659 至 1662 行换成断言文件里有 `useState<ServerSortState \| null>(null)`；其余不动 |
| 3 | 1669 | 用户管理：状态列删除…… | 要传 `closedLast={view === "list" ? userClosedLast : undefined}`，同上（列表视图是服务端分页） | 改产品：`web/src/components/users/users-panel.tsx` 第 112 至 115 行初值改成 `null`。改检查：第 1676 至 1679 行换成两条断言，一是初值为 `null`，二是文件里仍有 `buildTreeRows`（树视图照旧在浏览器里按层级排） |
| 4 | 1689 | 上游渠道：状态列已下线…… | 要文件里有 `partitionClosedLast(`，同上 | 改产品：`web/src/pages/upstreams.tsx` 第 68 至 71 行初值改成 `null`。改检查：第 1696 行换成断言初值为 `null` |
| 5 | 1699 | 上游渠道：server 分页模式由服务端置尾 | 检查盯着的是「页面层先分区再切片」这种过渡做法，票 53 之后已不存在；但页面仍应把默认排序 `null` 交给服务端，不能在页面层自己分区 | 改检查（票 53）：检查名改成「上游渠道：server 分页模式由服务端置尾，页面不再分区」；第 1701 至 1708 行换成断言文件不含 `partitionClosedLast(`，且含 `serverSortParam(sort)`；第 1709 至 1712 行的行色断言保留。**不删整条**，总数仍是 146 |
| 6 | 1754 | PriceTable：可排序列换共享三态 SortIndicator | 第 1761 至 1764 行的正则写死了客户端排序时的写法。票 53 改成服务端排序后，是先算出 `direction` 再传（`web/src/components/pricing/table.tsx` 第 333 至 339 行、第 369 行） | 改检查（票 53）：正则换成 `/<SortIndicator direction=\{direction\} \/>/`，再加一条 `text.includes(": false")`（第 336、339 行两处未排序分支都回 `false`） |
| 7 | 1960 | 数字格式：金额表格两位、单请求均值四位、取消六位小数 | 第 1967 行 `fmt.fmtMoneyAvg(1_234_567)` 不传币种。票 68 之后不传币种取的是报表币种（`web/src/lib/format.ts` 第 166 至 169 行），检查环境里不是人民币。另外第 1972 行的 `fmt.fmtCny` 已随票 68 删除，全仓没有这个函数了 | 改检查（票 68）：第 1967 行补第二个实参 `"CNY"`；删第 1972 行的断言，在第 1968 至 1971 行那条里加上 `fmt.fmtCny === undefined` |
| 8 | 1975 | 数字格式：单价 2 位、不足 0.01 升 4 位 | 同上，第 1977、1978 行的 `fmt.fmtPricePerM(...)` 不传币种 | 改检查（票 68）：两处补第二个实参 `"CNY"` |
| 9 | 2384 | 金额：全站组件不再出现 6 位小数格式化 | **产品违规**：`web/src/components/ops-settings/fx-section.tsx` 第 62 至 65 行的 `rateText` 里写了 `.toFixed(6)` | 修产品：把这个函数挪进 `web/src/lib/format.ts`，导出 `fmtFxRateInput(micro: number): string`，实现原样搬，注释写明「汇率输入框的回填文本，要 6 位小数」。`fx-section.tsx` 第 116、191 行改调它，删掉本地的 `rateText`。检查不改 |
| 10 | 2476 | 路由与模型面板：单模型/全部测试…… | 最后一句（第 2504 行）不允许 `web/src/pages/upstream_detail.tsx` 里出现「获取上游模型」。票 64 在第 122 行的注释里提到了这个词，界面文案并没有回来 | 改产品的一句注释（票 64）：注释里的「获取上游模型」改成「拉取模型弹窗」，与界面现用词一致。检查不改 |
| 11 | 2695 | 成员编排：展示名统一「上游渠道/模型」 | 列表里要 `"搜索上游渠道或模型"`（第 2713 行）和 `data-slot="member-candidate-chip"`（第 2717 行）。票 53 把候选区改成了输入即搜索的服务端搜索框（`web/src/components/models/member-chip-flow.tsx` 第 402 至 425 行），候选 chip 没有了 | 改检查（票 53）：这两项换成 `"AsyncCombobox"`、`"输入上游渠道或模型名搜索"`、`"候选由服务端按关键词分页返回（每页 25 条）"`（`member-chip-flow.tsx` 第 403、427 行） |
| 12 | 3283 | 成员编排行内编辑：行内字段按策略收敛、候选按上游分组 chip、搜索固定滚动区外 | 第 3312 至 3323 行（候选分组 chip）、第 3324 至 3333 行（搜索框在滚动区外、`CANDIDATE_CHIP_BUDGET`、「展开全部」）都过时：现在搜索框就在滚动区里（`member-chip-flow.tsx` 第 397 至 430 行），候选分页由服务端管 | 改检查（票 53）：删第 3312 至 3333 行，换成一条断言候选区用了 `<AsyncCombobox` 且带 `load={load}`。第 3287 至 3311 行（行内输入、按策略禁用、不用一次取全量的旧 Combobox）照旧 |
| 13 | 3337 | 成员表格（W7 票05）：输入前置表头按策略收敛…… | 第 3404 至 3419 行断言候选 chip 全量原位渲染与双态。另外夹具（第 3378 行）传的 `upstreamModels` 已不是 props | 改检查（票 53）：删第 3404 至 3419 行；夹具按现行 props 改（见第 21 行的说明）；第 3397 至 3403 行、第 3420 至 3429 行照旧 |
| 14 | 3836 | 公开模型策略列：只留 Badge，长解释进 HoverInfo | 第 3843 行把 `key: "routing"` 到 `key: "members"` 之间的源码当成策略列。票 44 在这两列之间插了「售价」列（`web/src/pages/models.tsx` 第 887 行），售价单元格里本来就有 `text-faint`（第 895、899、903 行） | 改检查（票 44）：第 3843 行的结束位置改成策略列的下一列 `key: "price"` |

`web/scripts/check-semantic-dirty.mjs` 的 7 项：

| # | 行号 | 检查 | 为什么失败 | 处理 |
|---|---|---|---|---|
| 15 | 475 | 上游模型满高抽屉：右侧满高…… | 要文件里有 `"保存中"`、`"保存失败"` 两个字面量（第 511、512 行）。票 59 起保存反馈走统一的 `SaveFeedback`（`web/src/lib/save-feedback/`），抽屉里是 `SAVE_PENDING_LABEL` 与 `announceSaveFailed`（`web/src/components/models/upstream-model-drawer.tsx` 第 422、782 行） | 改检查（票 59）：这两项换成 `"SAVE_PENDING_LABEL"`、`"announceSaveFailed"` |
| 16 | 621 | 用户关闭：可逆操作不弹确认…… | 第 623 行要 `"不能关闭当前登录账号"`。票 69 起禁用原因直接显示在操作列，文案是「当前账号不可关闭」（`web/src/components/users/users-panel.tsx` 第 452 至 456 行） | 改检查（票 69）：期望字符串换成 `"当前账号不可关闭"` |
| 17 至 20 | 728、756、781、976 | `PublicModelPageView` 的四条 | 夹具 `pageProps()`（第 663 至 678 行）还是票 53、59 之前的 props：传了已删除的 `upstreamModels`、`saveError`，没传现在必填的 `loadCandidates`、`memberDiffCount`、`feedback`、`reloadingLatest`、`onReloadLatest`（`web/src/components/models/public-model-page.tsx` 第 40 至 59 行）。组件读 `feedback.phase` 时就错了 | 改检查（票 53、59）：按现行 props 重写 `pageProps()`。`feedback` 用 `web/src/lib/save-feedback/state.ts` 里的 `saveFeedbackSnapshot` 造出空闲、失败、冲突三种。第 759 行期望的「保存失败，修改已保留」换成 `SAVE_FAILED_LABEL`（「这次没有生效」），常量都在 `state.ts` 第 11 至 16 行，展示逻辑在 `save-feedback.tsx` 第 32 至 75 行。第 979 行的 `"搜索上游渠道或模型"` 换成第 11 行那三项。四条检查其余断言的意图全保留：三段顺序、整页只有一个保存按钮、保存固定在页头、只读摘要里没有可编辑控件、缺权限时点名权限键、成员校验提示、成员段的脏标记 |
| 21 | 914 | MemberChipFlow：已选成员表格化、候选全量原位灰显 | 同第 13、12 行。夹具传的 `upstreamModels` 已不是 props，成员名现在从 `fallbackNames` 取（`web/src/components/models/member-chip.ts` 第 21 至 29 行）；第 936 至 947 行候选 chip 的断言、第 937 行「不得出现 combobox」都过时（现在的搜索框就是 `role="combobox"`，`web/src/components/ui/async-combobox.tsx` 第 193 行） | 改检查（票 53）：第 916 至 918 行与第 949 至 955 行两处夹具，把 `upstreamModels: chipUpstreamModels` 换成 `fallbackNames`（id 到「上游渠道/模型」的映射，照 `chipUpstreamModels` 里的数据写），并补 `load`。删第 936 至 947 行，换成断言渲染结果里有 `role="combobox"`。其余照旧 |

`MemberChipFlow` 现行的 props 是 `members, fallbackNames, mode, onChange, load`（`member-chip-flow.tsx` 第 51 至 58 行）。`fallbackNames` 是 `Map<string, string>`，键是上游模型 id，值是「上游渠道/模型」。`load` 在静态渲染里不会被调用，给一个返回空列表的函数即可（`async () => ({ items: [], total: 0, total_capped: false, next_offset: null })`）。

第 1 至 5 行改完以后，这五条检查在乙自己这里就能过；「关闭的行真的排在最后」要等甲-3 合入，由甲-3 的后端测试证明。乙的回执里写明这一点。

### 乙-2 `check-ui-foundation.mjs` 打印完总结后要及时退出（必须计时并修复）

审核时在沙箱里跑，这个脚本打印完「146 项」的总结之后进程又拖了约 10 分钟才退出，拖着的句柄是 `PipeWrap` 两个、`Timeout` 两个。W8 核对时在本机再跑，120 秒仍未退出，说明不是审核环境偶发。`ops/README.md` 第 98 行记的耗时是约 10 秒。

先在普通终端里计时（`Measure-Command { node scripts/check-ui-foundation.mjs }`，在 `web/` 下），把实测秒数写进回执。超过 60 秒就必须修：脚本末尾（第 3859 至 3888 行是运行与收尾的部分）在打印完总结之后主动退出，写法用 `process.stdout.write("", () => process.exit(process.exitCode ?? 0))`，这样输出不会在管道里被截断。改之前先用 `process.getActiveResourcesInfo()` 打印一次，把拖着的句柄是什么写进回执；如果是某个模块在顶层起了定时器，写明是哪个模块，不要去改那个模块。

### 乙-3 日志里的「模型不一致」改成点开显示

`docs/plans/w10-w3-api-contract.md` 第 196 行定的是「点开显示两个名字和一句提示」。现在 `web/src/pages/logs.tsx` 第 685 至 698 行是一个带 `title` 的警告徽标，只有鼠标悬停能看到，触屏和键盘都看不到。

改法：徽标原样保留，外面套一层统一的悬浮详情原语 `HoverInfo`（`@/components/ui/hover-info`，用法照 `web/src/pages/models.tsx` 第 870 至 882 行），`label` 写「模型说明：请求与应答的模型不一致」，`content` 放 `MODEL_MISMATCH_HINT` 和「请求：…… 应答：……」两个名字。去掉徽标上的 `title`。不新增功能。

改完跑两道契约检查。若有断言盯着旧的 `title` 写法，按新写法改断言，并在回执里写明。

### 乙-4 未读数只数接口返回且本机未读的条目

`docs/archive/DESIGN-AUDIT.md` 第 363 行定的是「未读数 = 当前接口返回、且本机未读的条目数；不再直接使用后端 `unread_count`」。现在 `web/src/components/layout/notification-center.tsx` 第 132 行把后端的 `unread_count` 当第三个实参传了进去，已读但不在最近 200 条里的通知仍会被数进去。

改法：

1. `notification-center.tsx` 第 132 行改成 `unreadNotificationCount(all, readIds)`。
2. `web/src/lib/notification-read.ts` 第 56 至 69 行删掉 `reportedUnreadCount` 形参、第 66 行的 `readShown` 和注释里对应的说明，函数只做「`items` 里不在 `readIds` 的条数」。
3. 两个测试文件（`web/src/lib/notification-read.test.ts`、`web/src/components/layout/notification-center.test.ts`）里传三个实参的用例跟着改。

接口一次取 200 条（`notification-center.tsx` 第 126 行），未读数最多到 200，这是已知上限，不用处理。

### 乙-5 （可选）通用失败提示的标题

`web/src/lib/control-plane/http-adapter.ts` 第 156 至 162 行：写操作失败时弹出的提示标题固定是「请求失败」，后端给的中文说明被放进了描述里，前面还拼着错误码。后端返回的 `err.message` 是一句中文说明时（错误码不是 `INTERNAL_ERROR` 这类笼统的），标题直接用它，描述保留错误码与 `request_id`；否则维持现状。不改行为，只改措辞。不做就在回执里写明。

### 乙-6 批量改价整批成败（前端；在甲-6 合入之后做）

**现状**：两个弹窗是同一份代码抄了两遍，一个在 `web/src/pages/models.tsx` 第 85 行起，一个在 `web/src/components/pricing/upstream-prices.tsx` 第 808 行起。提交时对每个勾选的模型各发一个 `PATCH /api/v1/upstream-models/{id}`（`Promise.allSettled`，`models.tsx` 第 132 至 140 行、`upstream-prices.tsx` 第 855 至 863 行），各自保存、各自下发。有失败的就提示「已变更 X 个；Y 个没有生效」（`models.tsx` 第 147 至 156 行）或「批量改价部分完成」（`upstream-prices.tsx` 第 873 至 883 行），然后关掉弹窗。

**改法**：

1. 两个弹窗收成一个共用组件，放 `web/src/components/pricing/batch-price-dialog.tsx`，两处改成引用它。两个页面的挂载处（`models.tsx` 第 720 行起、`upstream-prices.tsx` 第 788 行起）传的 props 不变：`ids`、`versions`、`onDone`、`onClose`。弹窗的样子（三个输入框、留空表示不改、关掉前的草稿确认）不变。
2. 提交改成一次请求：`controlPlane.prices.importPrices(...)`（`web/src/lib/control-plane/operations/prices.ts` 第 45、46 行，价目 JSON 保存用的就是它）。请求体是 `{ schema_version: 1, upstream_models: [...] }`，每个勾选的模型一行：`{ id, version?, cost_input_per_1m?, cost_output_per_1m?, markup? }`，留空的字段不带；`version` 只在 `versions` 里有这个模型时带。**跨页勾选的行没有版本号，不带；这是 2026-11-28 用户明确接受的缺口**：批量改价只保证当前页内勾选行的版本冲突保护，跨页行仍可能覆盖别人的并发修改。两个弹窗不再调 `controlPlane.models.updateUpstreamModel`。
3. 结果反馈全部走统一的保存反馈（`web/src/lib/save-feedback/announce.ts`）。价目页那个弹窗原来直接调 `toast` 的写法一并换掉。
   - 成功：`announceSaveApplied("批量改价完成，已变更 N 个" + 补算说明)`，补算说明用 `web/src/lib/reprice.ts` 的 `repriceNote(result.reprice)`，与价目 JSON 保存同一个句式。然后关弹窗、清掉勾选、刷新列表（两页现在的做法不变）。
   - 422：弹窗不关，填的值保留；在弹窗里列出后端 `details.errors` 里的行和原因。
   - 409：弹窗不关，填的值保留；显示 `ConflictNotice`（`web/src/components/ui/conflict-notice.tsx`），`description` 写明有几个模型的价格在打开弹窗后被改过、是哪几个（`details.conflicts`）。「加载最新内容」刷新列表；弹窗的版本号是页面传进来的，列表刷新后就更新了，再提交一次即可。
   - 其它失败（包括下发失败的 502）：弹窗不关，填的值保留，按失败反馈显示原因。没生效就不出现「成功」两个字（ADR-037 第 2、3 条）。
   - 这两个弹窗不再有「部分完成」，不再调 `announceSavePartial`。别处的批量启停不动；批量删除（含密钥批量删除）见乙-8。
4. `web/src/lib/pricing/document.ts`：第 24 至 31 行的 `ROW_FIELDS` 和第 40 至 47 行的 `PriceDocumentRow` 加上可选的 `version`（后端已经允许这个字段，前端发请求前的预校验要一致）；`web/src/lib/pricing/document.test.ts` 补一条。同时给 `web/src/lib/control-plane/operations/prices.ts` 的 `PriceExportRow` 加 `version?: number`：它是手写类型，`gen_ts` 不会生成这个字段；不改这里，弹窗把 `version` 放进请求体会直接 TS 报错。
5. `web/src/lib/control-plane/memory-prices.ts` 第 30 行起的 `importPrices` 行为不用改，类型跟着重新生成的契约走，类型报错就改类型。

两道契约检查与 `npm test` 里没有盯着这两个弹窗的断言（已查）。改完把五条命令都跑一遍。

**页面验证**：前端行为没有自动化测试，要起一套真的看一眼。用隔离端口加临时数据库（通用约定红线 2），不要连 3700。三个场景，模型管理页和价目页各走一遍：

1. 勾三个模型改价，提交前在另一个会话里改掉其中一个的价格：整批未生效，弹窗还在、值还在，提示点名那个模型；点「加载最新内容」再提交，三个都生效。
2. 勾一个模型，提交前把它删掉：整批未生效，弹窗不关，指出是哪一个。
3. 正常提交：提示「已生效」，列表里价格都变了。

做不了浏览器验证就在回执里写明没做，不要写「应该可以」。

### 乙-7 价目页「导入 JSON」按钮按两个权限显示（不依赖别人）

`web/src/components/pricing/pricing-tab.tsx` 第 30 行的 `canImport={!isPending && can("upstream_models:write")}` 加上 `&& can("billing:cost")`。`web/src/components/pricing/price-io.tsx` 第 75 行的说明文字「导入需要写权限」改成「导入需要成本权限与上游模型写权限」。按钮保持禁用并写明原因的做法不变（ADR-044 通则第 1 条）。

查过、不用改的两处：模型管理页的批量工具条只在有 `upstream_models:write` 时渲染（`web/src/pages/models.tsx` 第 571 行），里面的「批量改价」又只在有 `billing:cost` 时出现（第 594 行）；价目页的 JSON 编辑和它的保存只在两个权限都有时出现（`web/src/components/pricing/upstream-prices.tsx` 第 111 行的 `canEdit`，切换按钮在第 613 行）。

这一行先于甲-7 合入也没关系，只是按钮提前按新口径显示。改完跑五条命令。

### 乙-8 批量删除的界面（在甲-8 合入之后做）

**现状**：三处界面各自把「部分完成」拼出来。模型管理页是 `web/src/components/models/availability.ts` 第 291 至 303 行的 `reportBatchResult`（有不存在的或失败的行就 `announceSavePartial`）；上游渠道页是 `web/src/pages/upstreams.tsx` 第 145 至 159 行（`toast.warning(… "部分完成")`）；上游详情的密钥表是 `web/src/components/upstreams/keys-panel.tsx` 第 536 至 551 行（`announceSavePartial`）。另外模型管理页发请求时就把勾选清掉了（`web/src/pages/models.tsx` 第 565 至 568 行、第 1040 至 1043 行）。

**改法**：后端已经把名称和原因写进 409 的文案，前端不用再拼，只要去掉走不到的分支、失败时留住勾选。

1. `availability.ts`：代码不用动。第 291 行的注释补一句：批量删除是整批成败，被拒时是 409，走 `onError`。
2. `web/src/pages/models.tsx` 第 565 至 568 行、第 1040 至 1043 行的 `runBatch`：把紧跟在 `batch.mutate(...)` 后面的 `setSelected(new Set())` 挪进 `mutate` 的第二个参数，写成 `batch.mutate({ ids: Array.from(selected), action }, { onSuccess: () => setSelected(new Set()) })`。失败时勾选留着，操作者去掉删不掉的那几行再提交。
3. `upstreams.tsx` 第 145 至 162 行：删掉 `failed` 那一段（第 149 至 155 行）和「部分完成」分支（第 157 至 159 行），留一句 `toast.success(BATCH_LABEL[vars.action] + "完成", { description })`。第 148 行 `missing` 那一句留着，启停仍然逐条。第 160 行清勾选不动，它本来就只在成功时执行。
4. `keys-panel.tsx` 第 536 至 551 行：`onSuccess` 改成 `announceSaveApplied("已删除 " + result.deleted + " 把密钥")`，后面的 `setSelected`、`refresh` 不动；加一行 `onError: (error) => announceSaveFailed(error)`，与上面单把删除（第 518 行）一致。
5. `web/src/lib/control-plane/memory-adapter.ts` 是开发用的内存版后端，三处跟着改成同样的口径：
   - `bulkUpstreamModels`（第 706 至 729 行）：`delete` 时先按现在的判断（第 717 行，成员表里有引用）把拦下的、不存在的找齐；有就 `throw new ApiError(409, "CONFLICT", 文案, "", { failed, missing })`，一条都不删；都没有才删。
   - `bulkPublicModels`（第 835 至 857 行）：`delete` 时有不存在的 id 就同样抛 409。
   - `batchDeleteKeys`（第 296 至 312 行）：先查后写，有不存在的、或会删光的，抛 409，`details` 是 `{ items }`。
   - `ApiError` 的参数顺序是 `(status, code, message, requestId, details)`（`web/src/lib/control-plane/errors.ts` 第 80 至 86 行），第四个传空字符串。
6. 测试：`web/src/lib/control-plane/memory-models.test.ts` 第 55 至 66 行（「bulk 删除被引用的进 failed，其余进 changed」）改成断言抛 409、`um_05` 没被删；`web/src/lib/control-plane/memory-adapter.test.ts` 第 126 至 131 行改成：带 `uk_missing` 时抛 409、新建的那把还在；去掉它再删，`deleted` 是 1。

`web/src/lib/control-plane/http-models.test.ts`（第 43、65 行）和 `http-adapter.test.ts`（第 153 行）测的是请求怎么拼，不动。两道契约检查和 `npm test` 里没有盯着这几处界面的断言（已查）。

**页面验证**：起一套真的看三个场景（隔离端口加临时数据库，通用约定红线 2）：

1. 模型管理页批量删三个上游模型，其中一个是某个公开模型的成员：整批没删，提示点名那一个，勾选还在。去掉它再删，两个都删了。
2. 上游渠道页批量删两个，其中一个的模型仍被引用：同上。
3. 上游详情的密钥表全选删除：一把没删，提示至少保留一把；取消勾选一把再删，其余删掉。

做不了浏览器验证就在回执里写明没做。

---

## 工位丙 · 测试、门禁、死代码

### 丙-1 真实基座网关契约测试的 7 处旧路径

`api/tests/real_gateway/test_gateway_contract.py` 第 298、362、378、388、404、415、427 行还在调 `/admin/...`。后端已经没有 `/admin` 这个前缀（ADR-039，管理接口都在 `/api/v1/` 下），所以 8 个用例在准备阶段就出错。逐处对应：

| 现在 | 改成 |
|---|---|
| `/admin/upstreams` | `/api/v1/upstreams` |
| `/admin/upstreams/{id}/import-models` | `/api/v1/upstreams/{id}/import-models` |
| `/admin/upstream-models/{id}` | `/api/v1/upstream-models/{id}` |
| `/admin/public-models` | `/api/v1/public-models` |
| `/admin/config/apply` | `/api/v1/config/apply` |
| `/admin/users` | `/api/v1/users` |
| `/admin/users/{id}/api-keys` | `/api/v1/users/{id}/api-keys` |

路径是已经确认的第一层原因。改完之后若还有失败的，对照 `docs/api-contract.md` 核对请求体和响应字段，改测试，不为了过测试去改接口；查出来接口真的有问题，停下来在回执里说明。

单独跑（在 `api/` 下）：

```powershell
$env:AG_BINARY = (Resolve-Path ..\ops\experiments\ag-lab\bin-e14\agentgateway.exe).Path
.venv\Scripts\python.exe -m pytest tests/real_gateway tests/integration/test_apply_binary_gate_real.py tests/unit/test_ag_binary_validate.py
```

目标是 `tests/real_gateway` 下 12 个用例全过。测试自己起基座网关，用的是 3800 至 3999 里的隔离端口。

### 丙-2 下发结果里的文件哈希改成与归一化哈希比

`api/tests/integration/test_apply_binary_gate_real.py` 第 65 行断言 `accepted.file_hash` 等于磁盘文件的原始 sha256。票 57 之后驱动回报的是「归一化之后的内容哈希」（`api/src/l03_adapters/agentgateway/apply.py` 第 128 行，归一化函数 `normalized_text` 在第 299 行）。把断言的右边改成对读回的文件内容先归一化再算哈希，用 `apply.py` 里现成的函数，不自己再写一份。

### 丙-3 校验测试先补上证书文件

`api/tests/unit/test_ag_binary_validate.py` 的 `test_validate_only_accepts_rendered_golden_config`（第 86 行起）失败，报「read resource file ……ca\certifi-ca.pem: 系统找不到指定的路径」。渲染出来的配置引用了 `ca/certifi-ca.pem`，真实下发时由适配器写好（`api/src/l03_adapters/agentgateway/adapter.py` 第 431、477 行调 `ensure_ca_bundle`），这个测试没有写。

改法：在调 `bv.run_validate` 之前，对配置所在的目录调一次 `ensure_ca_bundle`（`api/src/l03_adapters/agentgateway/ca_bundle.py` 第 20 行）。同目录下 `api/tests/integration/test_ag_validate.py` 第 39 行就是现成的写法。其余三个用 `run_validate` 的用例（第 95、107、116 行）顺手看一眼，同样补上。只改测试。

### 丙-4 造数脚本的守卫测试不要去看用户的数据库

`api/tests/integration/test_seed_baseline.py` 第 82 行断言 `api/.data_store/slipstream.db` 不存在。那是用户实例正在用的数据库，在主工作区里它当然存在，于是这条测试在主工作区必红、在干净的 worktree 里是绿的。

改法：测试本来要证明的是「造数脚本拒绝碰 `.data_store`，而且碰都不碰」。把第 78 行的调用加上 `cwd=tmp_path`（`_run` 有这个参数，第 44 行），让相对路径 `./.data_store` 落在临时目录里；第 82 行改成断言 `tmp_path / ".data_store" / "slipstream.db"` 不存在。第 79 至 81 行对退出码和报错文字的断言不动。

红线 1 照旧：不读、不写 `api/.data_store/`。

### 丙-5 两处收尾

1. `.gitignore` 第 65 行 `/api/pytest-of-*/` 的下面加一行 `/api/.tmp-*/`（测试留在仓库里的临时目录，见第 0 步第 4 条）。
2. 删除 `api/src/l06_api/cors.py`。它是 `api/src/l01_core/cors.py` 的旧副本，全仓没有任何地方引用它（三处导入 `cors_origins` 的地方用的都是 `l01_core`：`l05_service/policies.py` 第 11 行、`l05_service/policy_store.py` 第 19 行、`l06_api/app.py` 第 20 行），而且它里面的注释说 `*` 是安全的，与 `SECURITY.md` 第 27 行的告诫相反。删之前自己再搜一遍确认没有引用。

---

## 工位丁 · 文档

改文档不改口径。拿不准的地方以代码为准，并在回执里写明。

### 丁-1 `docs/contracts/billing.md` 第 3 至 5 节、第 7 节按现行实现改写（第 22 至 71 行，另加第 7 节）

第 3 节的数据链路图、第 4 节的表结构、第 5 节第 3 条（第 67 行）还是十期之前的：`upstream_prices`、`charge_prices`、`cost_entries`、`charge_entries`、`fx_snapshots` 五张表都已经不存在，「报表基准币（CNY）」也不是现在的做法。现行做法（ADR-033、ADR-039）：

- 价目只在上游模型行上（`api/src/l04_repo/orm.py` 第 81 行 `upstream_models`；倍率在 `upstream_models.markup_bp`，第 102 行；其余列名以 `orm.py` 为准）。**公开模型行没有价格列**（`public_models`，第 116 至 137 行）；公开模型的售价由 `pricing` 按成员实时派生、不落库。
- 成本与收费是用量事件上的列（`orm.py` 第 397 行 `gateway_usage_events`，`cost_status`、`charge_status` 在第 438、441 行）。
- 报表币种与汇率在 `settings` 行里（`orm.py` 第 365 行）：`report_currency` 默认 `USD`（第 368 行），汇率可以手工维护，也可以从接口同步（`fx_mode` 等在第 375 至 380 行）。
- 账本 `ledger_entries`（第 542 行）不变。

第 1、2 节和第 37 至 40 行那条注记不动。全文表名以 `orm.py` 里的 `__tablename__` 为准，逐个对（现在是 17 张）。

第 7 节「前端呈现」也要改：现在仍写「侧栏拆成本/营收两项、两张价目表页面独立、改价走新版本」，与 ADR-041 的 11 项导航（价目并入模型管理）、模型行原地改价矛盾。按 `docs/DECISIONS.md` 的 ADR-041 与现行 `web/src` 页面改，不要保留旧导航。

### 丁-2 `README.md` 三处

1. 第 98 行：默认数据库文件写成 `api/.data_store/slipstream.sqlite3`，实际是 `api/.data_store/slipstream.db`（同文件第 327 行和 `api/src/l01_core/settings.py` 第 89 行都是 `.db`）。
2. 第 307 行：目录树里还列着已删除的 `migrate_priority_v2`，删掉，与 `api/scripts/` 下实际的脚本对一下。
3. 第 327 至 341 行的环境变量表补一行 `SLIPSTREAM_CORS_ORIGINS`：默认只允许 `http://localhost:5173` 与 `http://127.0.0.1:5173`；逗号分隔可以追加；不要写 `*`（详见 `SECURITY.md` 第 27 行）。读它的地方是 `api/src/l01_core/cors.py` 第 17 至 24 行。

### 丁-2b 其余过时文档

1. `docs/DELIVERY.md` 第 49 行：默认数据库文件同样写成 `api/.data_store/slipstream.sqlite3`，改成 `.db`。第 236、250 行引用已删除的 `migrate_roles_w6.py`，删掉或换成现行脚本。
2. `docs/api-contract.md` 的手写段逐处清：第 583 至 584 行删 `/prices/upstream`、`/prices/charge`；第 585 行把 `/prices/public-models` 从「裸数组」改成现行列表信封；第 589 至 590 行删 `cost/entries`、`charge/entries`；第 591 行删 `GET/PUT /fx`（票 68 已删）；第 596 行删「缓存价仍走 `/prices/upstream`」（票 54 已删）；第 762 至 765 行删已删除的 `migrate_priority_v2.py`/`migrate_multikey_v2.py` 操作说明；第 371、539 行删已删除的 `migrate_multikey_v2`/`migrate_roles_w6` 引用。以现行代码与 `docs/api-contract.md` 的生成段为准，不要改生成段。

### 丁-3 `docs/DECISIONS.md` 的状态行与注记

决策原文是历史记录，不回改，只维护状态行、追加注记。行号会随注记增减而变，按 ADR 编号找。

1. ADR-045 的状态行：末尾「旧文档归档与分支/worktree 清理按票 76/77 执行，尚未合入」改成「已实施（2026-11-27）」。写之前对一下 `.scratch/system-overhaul/issues/` 里票 76、77 的状态。
2. ADR-041 的后果里，提到 `docs/AUDIT-WEB.md` 里的路由数那一条。这份文档已归档。不改这一行，在 ADR-041 后果的末尾加一行注记，写明它现在的位置（先在 `docs/archive/` 下确认文件名）。
3. ADR-037 的状态行末尾「待 W8 整改落实」：甲-2 合入之后改成「已实施（写日期）」。甲-2 没合入就不要动。
4. ADR-020 末尾的修订注记（批量改价）里写着「待 W8 整改落实」：甲-6、乙-6 都合入之后改成「已实施（写日期）」。
5. ADR-016 末尾的修订注记（价目导入的权限）里同样写着「待 W8 整改落实」：甲-7、乙-7 都合入之后改成「已实施（写日期）」。
6. ADR-027、ADR-026 末尾的修订注记（批量删除）：甲-8、乙-8 都合入之后改成「已实施（写日期）」。ADR-026 那条里「全选时整批不删」如果被用户否决了，先停下来问 Lead，不要自己改口径。

### 丁-4 `docs/DELIVERY.md` 第 91 行（已知边界第 9 条）写准

现在的写法是「报表结果缓存到下一次用量回流，缓存命中时……约 26 毫秒；缓存为空后的第一次进入（例如每次用量回流后）约 2.6 秒」。读起来像是「只有第一次慢，之后都快」。实际上用量回流约每 60 秒一次，每次回流成功都会把报表缓存清掉，不管这一轮有没有新数据（`api/src/l05_service/usage_pull.py` 第 77 行；回流间隔见 `api/src/l01_core/settings.py` 第 177 行），所以隔一分钟以上再打开看板，都是冷首开。只有基座网关离线、回流被跳过的那段时间里缓存才留得住。

改成：「报表结果缓存到下一次用量回流为止（回流约每 60 秒一次）；缓存还在时四个请求并发约 26 毫秒；回流之后的第一次进入（隔一分钟以上再打开都是这种情况）约 2.6 秒，慢在按维度拆分的趋势查询。」后半句（压到 1 秒内要另做按天预聚合表、验收口径）不动。用户 2026-11-27 裁定接受的那条边界本身没有变，这里只是把触发条件写准。

### 丁-5 `.scratch/system-overhaul/deferred.md` 收尾

等甲、乙、丙都合入之后做。

1. 第 62 行票 56 的末句「既有 `tests/real_gateway/test_gateway_contract.py` 仍用旧 `/admin` 路径，留给 W7 清」，后面注明已由 W8 丙-1 清掉。
2. 第 65 行票 57 第 2 项后面注明：2026-11-28 用户裁定服务端拦，W8 甲-2 已实施。
3. 文末加一节「W8 整体审核后的整改（2026-11-28 记录）」，列这一波修了什么（按工作项编号），以及仍然开着的事项。仍然开着的至少有下面「不属于这一波的事」里那几条，照抄过去并注明状态。
4. 第 41 行「票 49 的 PG 文档密码偏差」：通用约定第 3 节已在 2026-11-28 改成实际口令，这一条注明已了结。

---

## 验收

各工位交工时按通用约定第 8 节写回执，并各自跑一遍自己范围里的检查。全部合入 `w10/system-overhaul` 之后，由最后一个完工的工位在主工作区做总验收：

1. `git status` 干净，没有临时文件、构建产物、证据文件被提交。
2. `.\ops\verify.ps1`：19 道全 PASS。
3. `.\ops\verify.ps1 --full`：追加的 3 道（PostgreSQL 后端测试、二进制测试、真实基座网关契约）全 PASS，不是被跳过。先设置 `SLIPSTREAM_TEST_DATABASE_URL` 与 `AG_BINARY`；出现 SKIP 按失败处理。
4. 逐条点一遍结果：
   - 甲-1：新测试通过。
   - 甲-2：回滚一个「自动调整」的版本，接口回 422，说明是那一句。
   - 甲-3：五个列表不带 `sort` 时关闭的行在最后；带了 `sort` 时严格按列排。
   - 乙-1：两道契约检查 146/146、48/48。
   - 乙-3：日志页「模型不一致」徽标能点开看到两个名字和提示。
   - 乙-4：通知中心把一条通知标为已读后，未读数减一；刷新后不会再变回去。
   - 甲-6、乙-6：批量改价时有一个模型的版本号已过期，整批未生效，弹窗不关，提示点名那个模型。
   - 甲-7、乙-7：用一个没有 `billing:cost` 的自定义角色登录，价目页的「导入 JSON」是禁用的并写明原因；直接调 `POST /api/v1/prices/import` 回 403。
   - 甲-8、乙-8：批量删除三个上游模型，其中一个是某个公开模型的成员，整批回 409、一个都没删，提示点名那一个，勾选还在；去掉它再删，两个都删了。上游详情的密钥表全选删除，一把没删，提示至少保留一把。
   - 丙：`tests/real_gateway` 12 个全过。
5. 跑完再 `git status`，确认测试没有在仓库里留下没被忽略的文件。

回执里不要写「应该可以」「大概率没问题」。没验证的写没验证。

---

## 不属于这一波的事

下面这些要么只能用户做，要么要用户先定。写进回执即可，不要动手。

1. **合 `main`、重建 `web/dist`、push**：等这一波总验收全绿之后由用户安排。
2. **票 36 依赖锁文件**：要 push 之后在 GitHub Actions 上跑 `freeze-deps` 工作流产出，只能用户触发。
3. **三个列表的默认方向**（观察，请用户定）：上游渠道、上游模型、公开模型三张表现在默认按创建时间**升序**。十期之前所有行都在一页里，看不出问题；改成服务端分页之后，新建的行会落在最后一页。建议改成降序（最新在前）。用户同意的话，甲-3 表里三个「升序」改成「降序」，前端不用再动。
4. **看板冷首开**：丁-4 只把措辞改准。要不要再压，由用户定。不建预聚合表的一个省事办法是：每次回流结束时在后台顺手把看板四个报表算一遍，冷首开就基本不出现在用户眼前，代价是每分钟多约 2.6 秒的后台计算。要做的话另开一票。
5. **`.scratch/system-overhaul/evidence/`**（约 179 MB，审核时的脚本与日志）：删不删，用户定。
6. **仓库外的残留**（`w10-venv` 约 156 MB、`w10-ag` 约 102 MB、`w10-eb` 约 14 MB、`w10-build-test` 约 3 MB、`w10-worktrees` 约 3 MB）：删不删，用户定。
7. **ADR-043「已实施」的措辞**：等 CI 在 `main` 上第一次跑过之后核对。

2026-11-28 用户裁定之后，下面两件已经进了这一波，不再是开着的：价目导入接口的权限口径（甲-7、乙-7）；其它批量操作要不要收紧（批量删除进了甲-8、乙-8，批量启停和冷却按裁定保持逐条）。
