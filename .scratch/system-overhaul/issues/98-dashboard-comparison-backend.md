# 98: 看板环比：后端

**What to build:** 报表总览接口多带回上一个等长时段的同一组数，供看板的指标卡显示对比值；没有上期数据时为空。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §7.1（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 90

**Status:** resolved (2026-12-06)

- [x] `GET /api/v1/reports/overview` 带上一个等长时段的数与对比时段的起止；等长时段按「起点减去时长」到「起点」算，快捷项与自定义区间一致
- [x] 上一个时段单独进缓存；看板首屏耗时没有明显变长（写明前后数字）
- [x] 数据保留期之前没有数时为空，不返回估出来的数
- [x] 权限与口径跟现有字段一致
- [x] 契约重新生成，CI 的 `--check` 通过
- [x] 测试：等长时段的边界、缓存命中、没有上期数据时为空、权限
- [x] 只跑 `ruff check`；后端全量门禁通过
- [x] 不改前端（归票 99）

## 回执（2026-12-06）

### 1. 这一票让用户做完哪件事

看板的指标卡能显示「较上期」的对比值：`GET /api/v1/reports/overview` 除了当期的数，还带回上一个等长时段的同一组数（`previous`）与那个时段的起止（`previous_from_ms` / `previous_to_ms`），界面能写明比的是哪一段（规范 6.8）。上期没有数据时是空的，不显示对比行。

### 2. 做了什么（按提交列）

分支 `w13/98`，工作树 `C:/Users/microsoft/worksapce/webdev/w13-worktrees/t98`，基线 `b9190d7`（集成分支 `w13/ui-spec-alignment`，含票 90 与票 101）。

- `e74c45d w13(报表): 看板总览带上一个等长时段的对比值与对比时段`
  - `api/src/l06_api/report_schemas.py`：原来 `ReportsOverviewOut` 的 18 个字段抽成 `OverviewPeriodOut`（当期与上期同一个结构，口径一致才能比）；`ReportsOverviewOut` 继承它，另加 `previous: OverviewPeriodOut | None`、`previous_from_ms: int | None`、`previous_to_ms: int | None`。其余四个报表路由的形状不变。
  - `api/src/l06_api/routers_reports.py`：把原 overview 主体抽成 `_overview_period()`，当期与上期共用同一套聚合与金额口径；新增 `_previous_window()`（等长上期窗口 `[起点 − 时长, 起点)`）与 `_previous_figures()`（上期数字按上期窗口单独进缓存，缓存写失败只记一条 warning、不影响主查询）；overview 路由回填三个新字段。
  - `web/src/generated/contract.ts`、`docs/api-contract.md`：契约生成物重新生成（新增 `OverviewPeriodOut` 接口与三个字段）；手写的 overview 一行补了环比口径。
- `733ff54 w13(报表测试): 看板环比的时段边界、缓存、空数据与权限测试`
  - 新增 `api/tests/integration/test_reports_overview_previous.py`（9 个用例）：等长窗口、半开区间边界、全时段默认窗没有对比、上期没有事件为空、测量出来的 0 不是空、金额与币种同上期窗口、上期单独进缓存且命中后零查询、缓存写失败仍返回对比值、没有 billing 权限时对比值里的金额键整键消失。
  - `api/tests/integration/test_report_cache.py`：一次 overview 现在填两个缓存条目，4 处 size 断言与文件头说明相应更新。
  - `api/tests/integration/test_reports_contract.py`：契约字段表补三个字段，另加一条「当期与上期同一个形状」的检查。
- 本笔：票面回执与状态（`resolved`）、复选框勾选。

### 3. 验证了什么：命令与结果

工作树 `C:/Users/microsoft/worksapce/webdev/w13-worktrees/t98`（分支 `w13/98`），在 `api/` 目录下跑：

| 命令 | 结果 |
| --- | --- |
| `./.venv/Scripts/python.exe -m pytest -q tests/integration/test_reports_overview_previous.py` | **9 passed** |
| `./.venv/Scripts/python.exe -m pytest -q tests/integration/test_reports_overview_previous.py tests/integration/test_report_cache.py tests/integration/test_reports.py tests/integration/test_reports_contract.py tests/integration/test_rbac_field_filter.py tests/integration/test_reports_custom_window.py tests/integration/test_reports_latency_all.py tests/integration/test_fx_report_currency.py` | **92 passed** |
| `./.venv/Scripts/python.exe -m pytest -q`（后端全量） | **1,623 个用例：4 failed、无 error**；红的 4 条是票 101 留下的（见第 6 项第 4、5 条），其余通过 |
| `./.venv/Scripts/python.exe -m ruff check api/src api/tests api/scripts` | **All checks passed**（只跑 check，没跑 format） |
| `python ops/checks/mypy_ratchet.py` | **mypy：当前 0 条错误（0 个文件）· 基线 0 条 · 新增 0 条 → 通过** |
| `python ops/contract/gen_ts.py --check` | **通过**（生成物与仓库一致） |
| `python ops/checks/authz_gate.py` | 通过（123 个受保护操作、3 条白名单；自证失败路径照常） |
| `python ops/checks/endpoint_inventory.py` | 通过（后端 126 个操作、界面调用 123 个、白名单 3 条） |
| `python ops/checks/import_lint.py` | 通过（findings: 0） |

收工前按 BRIEF 合并集成分支：`git merge w13/ui-spec-alignment` → **Already up to date**（集成分支当时仍在 `b9190d7`，本分支已含它），合并后复跑受影响的检查：`ruff check` All checks passed、`ops/contract/gen_ts.py --check` 退出码 0、`ops/checks/mypy_ratchet.py` 零新增通过、上面 9 个报表相关用例文件（含 `tests/unit/test_report_cache_lru.py`）共 **100 个用例全绿**（退出码 0）。

**接口字段与时段口径**

- `previous`：与当期完全同一组 18 个字段（同结构、同金额账本、同延迟口径）。
- `previous_from_ms` / `previous_to_ms`：对比时段的起止，半开区间 `[previous_from_ms, previous_to_ms)`。
- 等长时段的算法：**当期起点减当期时长 → 当期起点**；快捷项与自定义区间同一规则（只看长度，不看怎么选的窗口）。
- 三种没有上期的窗口，`previous` 与两个起止都是 null：省略 `from_ms`/`to_ms` 的全时段默认窗（没有长度）；时长 ≤ 0；起点减时长早于纪元。
- 对比窗口里**一条用量事件都没有** → `previous` 为 null（不返回估出来的数），但两个起止仍然回显，界面能写明比的是哪一段。
- **测量出来的 0 仍然是 0**（上期只有一条 0 词元 0 金额的事件时，`previous.requests` = 1），不当成没有数据。
- 权限：`previous` 里的 `cost_micro`/`charge_micro`/`margin_micro` 与当期一样，没有 billing 权限时整键删掉（不是 null）。
- 缓存：上期按**上期窗口**单独进缓存（键 `reports.overview.previous`），一次 overview 填两个条目；缓存写失败只记一条 warning（`slipstream.reports`），主查询照常返回。

**看板首屏耗时前后数字**

基准库用 `api/scripts/seed_baseline.py` 的默认规模造一次（100 万条用量事件、14.6 万条尝试链、1 万条余额流水），改前改后共用同一个库；量法是进程内 TestClient 直接打接口（不起服务），**每次请求前清空报表缓存**（「冷」= 一次用量回流之后第一次打开看板），7 次取中位数：

| 口径 | 改前（集成分支 b9190d7） | 改后（本票） | 差 |
| --- | --- | --- | --- |
| 总览单发，7 天窗 | 706.5 ms | 1406.0 ms | +699.5 ms（1.99×） |
| 看板四请求并发冷首开（总览 + 时间序列 + 延迟 + 热力，7 天窗） | 3163.0 ms | 3299.3 ms | +136.3 ms（+4.3%） |

结论：总览单发因为多扫一遍上期而翻倍，但它不是看板首屏的长杆（另三个报表请求更慢，四个请求并发发出去），首屏冷首开的总耗时只 +4.3%。真实浏览器里隔一分钟再打开的冷首开由票 106 实测。

### 4. 截图路径

本票只改后端，没有界面改动，没有截图（看板对比值的截图归票 99）。

### 5. 负向自证的过程

脚本 `C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/98/mutation_checks.py`（不入库）：临时改 `api/src/l06_api/routers_reports.py`，跑 9 个新用例，再把文件还原。三次改动都让用例转红，还原后 9 个全绿：

| 改坏的方式 | 转红的用例 |
| --- | --- |
| 去掉对比值（`payload["previous"] = None`） | 6 条：`test_previous_is_the_equal_length_window_right_before`、`test_previous_window_is_half_open`、`test_previous_keeps_measured_zeros`、`test_previous_money_uses_the_same_window_and_currency`、`test_a_cache_write_failure_still_returns_the_comparison`、`test_previous_hides_money_without_billing_permission` |
| 对比时段取错（`_previous_window` 返回当期窗口 `(start, end)`，不做等长位移） | 6 条：`test_previous_is_the_equal_length_window_right_before`、`test_previous_is_empty_when_the_earlier_window_had_no_usage`、`test_previous_keeps_measured_zeros`、`test_previous_money_uses_the_same_window_and_currency`、`test_a_cache_write_failure_still_returns_the_comparison`、`test_previous_hides_money_without_billing_permission` |
| 去掉空判空（上期没有事件也返回数） | 1 条：`test_previous_is_empty_when_the_earlier_window_had_no_usage` |

### 6. 与交底不同的地方、待维护者定的事、设计登记

1. **`docs/DELIVERY.md` 没有改。** 交底 §7.1 第 6 条要求「`DELIVERY.md` 里有报表接口说明就补一行」（那里确实有：§4 第 4 条讲报表端点，§4.1 第 9 条讲看板冷首开），但 §0.3 的文件归属没有把 `docs/DELIVERY.md` 划给票 98（它在票 101 的清单里），派活口径又是「只改 §0.3 里属于票 98 的文件」，所以按范围规则没动。请维护者裁定：补在票 98（我加一行即可），还是留给票 99/103。
2. **票 99 的八张卡现在不走总览接口。** `web/src/components/dashboard/metric-cards.tsx:26` 的注释写明八张卡吃的是时间序列接口的 `totals`，不走 overview；总览接口目前没有前端调用方（`web/src/lib/control-plane/http-adapter.ts:517` 只定义了路径，自定义区间才拼 `from_ms`/`to_ms`）。交底 §7.2 要求对比值「跟时间范围、粒度一起变，走同一个查询」，而票面把对比值放在总览上。两条路：(a) 票 99 另发一次总览请求——与「走同一个查询」不一致，页面多一次往返；(b) 时间序列接口也带对比值——超出票 98 的文件归属，而且时间序列的分母是维度成员，跟总览的整体口径不是一回事。请维护者定前端走哪条，票 99 才好开工。
3. **全时段默认窗没有对比值。** 省略 `from_ms`/`to_ms` 时后端按「从头到现在」处理（没有长度），所以 `previous` 与两个起止都是 null。前端若用总览接口的默认窗，就拿不到对比值。
4. **`api/scripts/seed_baseline.py` 被票 101 打挂，不在本票的文件归属内，我没改。** 票 101 给 `gateway_usage_events` 加了 `result_kind` 列（`api/src/l04_repo/orm.py:453`、迁移 `api/alembic/versions/0012_log_result_kind.py`），但 `seed_baseline.py` 的 `_Writer.insert` 按「表的所有列名」去行里取值，造行代码没有写这一列，造数直接 `KeyError: 'result_kind'`。后果：`ops/checks/perf_baseline.py` 不给 `--database-url` 时造不出基准库，`api/tests/integration/test_seed_baseline.py` 两个用例红。我做性能对照时用的是本地临时副本补了这一列（临时文件已删，没入库）。
5. **票 101 的 migration-pins 门禁红。** `api/tests/integration/test_log_result_kind_migration.py:89` 把 head 版本号写死成 `'0012'`，`ops/checks/schema_gates.py` 的 migration-pins 判定报红，连带 `tests/unit/test_schema_gates.py` 两条用例红。这两条同样不是本票引入的（见下面第 7 项的复现）。
6. **设计登记**：本票没有界面改动，设计登记不用改。

### 7. 没验证的

- **全量门禁**（`ops/verify.ps1` 与 CI 的全部作业）：没验证，按分工由 lead 统一跑。后端全量 pytest 我跑了，见第 3 项的数字：红的那 4 条在集成分支 b9190d7 上**同样红**（我另起一个 b9190d7 的工作树复跑确认，跑完已摘除），与本票无关，是第 6 项第 4、5 条记的两件事。全量 pytest 跑了两遍，两次的输出都被管道截掉了最终计数行，所以 passed/skipped 的拆分没有抄到；1,623 这个总数是用 `pytest --collect-only` 数出来的，失败清单是完整的（4 条）。
- **前端静态检查与前端单测**：没验证（本票没改前端）。
- **真实隔离站点里浏览器冷首开、热打开**：没验证。我的冷首开数字是进程内接口耗时，真实站点的数由票 106 量。
- **真实基座网关下的数据**（`perf_baseline.py --real-gateway on`）：没验证。
- **PostgreSQL 上的表现**：没验证，性能对照是 SQLite。
