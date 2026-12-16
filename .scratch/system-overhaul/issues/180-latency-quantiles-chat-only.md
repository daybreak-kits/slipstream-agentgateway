# 180: 延迟分位只统计 chat 类型

**What to build:** embedding 与 rerank 类模型极快、频次又高，混进延迟分位把首字延迟与请求耗时的各档分位拉得完全失真。现有口径只按「首字大于 0 且耗时大于 0」配对过滤，不看模型类型。本票让延迟分位只统计 chat 类型。

- 延迟分位的三套口径（配对样本、全样本、旧版扁平值）统一只统计 chat 类型；embedding 与 rerank 不进任何分位
- 模型类型取自上游模型表已有的类型字段（默认值是 chat）：口径是白名单，只收 model_type 明确为 chat 的样本，embedding、rerank、image_generation、audio_tts 等其它类型一律不收
- 关联不到上游模型行、无法判定类型的事件不进分位（口径是「只统计 chat」，证明不了是 chat 的样本混进来会继续失真）
- 关联方式（join 或子查询）由实施选，但三套口径必须一致，且不得破坏现有「一次排序取多口径」的结构与对账测试
- 不设首字时间阈值（维护者 2026-12-15 裁定，不采用「首字 0.1 秒以下不进统计」的提议）
- 看板分位卡与报表接口的口径文案写明「只统计 chat 类型」；**不统计也不展示被排除的样本数**（维护者 2026-12-15 裁定：其它先不统计）
- 现有对账测试与回归基线同步更新；不改分位算法本身

需求口径见 `.scratch/system-overhaul/spec-w16-field-issues-2026-12-14.md` 第 5 块与用户故事 9、10。
规范条款见 9.3、6.8、23.4（只写编号，不复述原文）。
证据（文件与行号快照）见实施交底 `docs/plans/w15-audit-remediation.md` 第 8 节附录的票 180 条。

**裁定（2026-12-15）**：分位只统计 chat 类型；不同类型混在一起统计没有意义，用得最多的也是 chat。首字 0.1 秒阈值不设。**维护者补充确认：还是只统计 chat，其它先不统计——关联不到上游模型行、无法判定类型的样本同样不进分位；卡片与接口也不统计、不展示被排除的样本数。**
**裁定（2026-12-15 第二次，白名单收窄）**：口径是白名单而不是黑名单，只收 model_type 为 chat 的样本；其它任何类型（不止 embedding 与 rerank）都不进分位。需求口径第 5 块与用户故事 10 已同步改为「只统计 chat、不展示被排除样本数」，与本票不再冲突。

**Blocked by:** 177（同改延迟分位卡组件）

**Status:** resolved

- [x] embedding 与 rerank 请求不进任何延迟分位（白名单收窄后 image_generation 等其它类型同样不进）
- [x] 卡片与接口文案写明「只统计 chat 类型」，且没有新增被排除样本数的统计或展示
- [x] 对账测试与回归基线更新且通过
- [x] 分位算法本身未改
- [x] 留一条检查
- [x] 门禁：全量档 `ops/verify.ps1 --full` 于 2026-12-16 在 `w16/review-fix`（c5531db1）跑通，28 项 PASS、1 项 SKIP（backend-pytest-postgres，测试库地址未设置）；本票留下的那条会失败的检查在修复前失败、修复后通过（回执第五项负向自证，规范 23.4 第 3 步）
- [x] 截图：375 与 1920 下的延迟分位卡现状各一张（维护者 2026-12-16 裁定：修复前状态已并入本分支，改为只补现状截图）——`.scratch/system-overhaul/evidence/w16-t180/latency-card-375.png` 与 `latency-card-1920.png`

## 回执

### 一、这一票让维护者做完哪件事

1. 确认延迟分位的 chat-only 口径按本票实施无误（三套口径都只统计 chat；判不出类型的事件也排除）。
2. 复核第六项登记的口径冲突：需求口径文档第 5 块与用户故事 10 要求「给出/展示被排除的样本数」，本票 2026-12-15 裁定「不统计也不展示」，我按票面执行（维护者已确认，见第六项第 1 条）。
3. 收尾时跑 `ops/verify.ps1`（默认档或全量，写明是哪一档）并补 375 / 1920 两张卡片截图。

### 二、做了什么（按提交）

分支 `w16/t180`，基于 `w16/integration`（8f9b2c7），已合并集成分支最新 tip（合并提交 5f32270）。

- **9357d51** `w16(api): 延迟分位只统计 chat 类型（票 180）`
  - `api/src/l05_service/aggregates.py`：口径按第二次裁定落成白名单——公开常量 `LATENCY_MODEL_TYPE` 取 chat，chat-only 谓词按上游模型行的 model_type 等值判定，join 走上游模型表；关联不到上游模型行时判定不成立（判不出类型的事件与其它类型一并排除）。`_subset_values` 增加 `joins` 参数。`overview_bundle()` 的四个样本计数（配对、duration>0、ttft>0、all 总数）加 chat 谓词、聚合扫描加 chat join，两次排名扫描共用 `latency_window`；counters 与 output_speed 不过滤。
  - `api/src/l06_api/report_schemas.py`、`api/src/l06_api/routers_reports.py`：口径文案（类/端点 docstring）写明只统计 chat 类型、被排除样本数不统计不展示。
  - `api/tests/integration/test_reports_latency_chat_only.py`（新增，3 用例）：两类快慢极端样本不进三套口径并手算 5 条 chat 样本的 p50/p75/p95/p99 与扁平值；关联不到上游模型行的事件不进；30 条 embedding 不能把 3 条 chat 撑过 min_samples 门槛。
  - 回归基线同步：`api/tests/conftest.py` 新增 `seed_chat_upstream_model`；`test_reports_latency_quantiles.py`、`test_reports_latency_all.py`、`test_reports_custom_window.py`、`test_reports_v2.py` 的分位样本事件改为带 chat 上游模型；`test_reports_sql_parity.py` 的 legacy 回放加同一 chat 过滤（output_speed 仍走全量，否则 54 vs 53），fixture 增加 embedding 型与判不出类型的两条极端噪声事件。
  - `docs/api-contract.md`：overview 与 latency 两行说明补分位口径。
- **f46f973** `w16(ui): 延迟分位卡写明只统计 chat 类型（票 180）`
  - `web/src/components/dashboard/latency-cards.tsx`：卡片说明（subtitle）与底部口径（规范 6.8 要求口径写在卡片说明里）写明「只统计 chat 类型」、embedding 与 rerank 不进任何分位；不含被排除样本数。

### 三、验证了什么（命令与结果）

工作树 `.scratch/w16-worktrees/t180`，`TEMP/TMP` 指向 `R/.scratch/tmp/t180`（Windows 路径）。

- 后端定向 pytest（api/.venv/Scripts/python.exe -m pytest，11 个报表测试文件）：**235 passed**（latency_quantiles / latency_all / v2 / custom_window / sql_parity / output_speed / 新 chat_only / reports_contract / report_cache / rbac_field_filter / overview_previous），合并集成分支后重跑仍 235 passed。
- `ruff check` 上述改动文件：All checks passed；`ruff format --check`：130 files already formatted。
- `cd web && npx tsc --noEmit`：rc=0，无输出。
- `npx vitest run src/components/dashboard`：7 文件 57 tests passed。
- `node web/scripts/check-ui-foundation.mjs`：199/199 checks passed。
- `node ops/checks/terminology_audit.mjs --strict`：PASS（error 0 · warn 0 · baseline 残留 0 · 自证 6/6）。
- `node ops/checks/spec_consistency.mjs`：196 项断言通过。
- `api/.venv/Scripts/python.exe ops/contract/gen_ts.py --check`：rc=0（出参形状未变，`web/src/generated/contract.ts` 无差异）。
- 文案证据：`web/src/components/dashboard/latency-cards.tsx` 的 subtitle 与 footer 均含「只统计 chat 类型」；`api/src/l06_api/report_schemas.py` 的 LatencyBlockOut / AllSamplesBlockOut / AllSamplesLatencyOut / LatencyReportOut 与 `api/src/l06_api/routers_reports.py` 的 latency() docstring 同口径；`docs/api-contract.md` 607 / 609 两行同步。没有新增被排除样本数的字段或展示：`grep -rn "excluded_samples\|excluded_count" api/src web/src` 无命中，唯一的「被排除的样本数」字样是 `report_schemas.py:141` 与两处文档里「不统计也不展示」的说明句。
- 未跑：`ops/verify.ps1`（默认档与全量都未跑，见第七项）、PostgreSQL 侧（用例默认内存 SQLite）。

### 四、截图路径

- `.scratch/system-overhaul/evidence/w16-t180/latency-card-375.png`
- `.scratch/system-overhaul/evidence/w16-t180/latency-card-1920.png`

两张都是现状截图（维护者 2026-12-16 裁定：修复前状态已并入本分支，改为只补现状）。

### 五、负向自证

成对证据（新用例 `test_reports_latency_chat_only.py` 3 条）：

1. 把 `aggregates._CHAT_ONLY_PREDICATE` 临时改成 `"1=1"`（即去掉过滤、保留 join），改前实现已绿：
   - `test_embedding_and_rerank_never_enter_any_calibre` FAILED
   - `test_events_without_upstream_model_row_never_enter_any_calibre` FAILED
   - `test_non_chat_samples_cannot_pad_the_min_samples_gate` FAILED
   （实现前的红也是同一现象：`assert 45 == 5`，即 40 条噪声样本全进了配对口径。）
2. 精确还原该常量（`grep -n "NEGATIVE-PROOF-TEMP" api/src/l05_service/aggregates.py` 返回 1，确认临时标记已消失），重跑 → **3 passed**；再跑第三项的 235 项 → 全绿。

### 六、与规格不同的地方、待维护者定的事、设计登记

1. **口径冲突（维护者已裁定，按票面执行）**：`.scratch/system-overhaul/spec-w16-field-issues-2026-12-14.md` 第 5 块写「看板与报表接口写明口径并给出被排除的样本数」，用户故事 10 写「我要知道分位排除了多少样本」；本票 2026-12-15 裁定「不统计也不展示被排除的样本数」，二者相反。实现与文案按票面：既不统计也不展示。若维护者改回要展示，需另行加字段（本票未预留）。
2. **口径是白名单，实现已按白名单落地**：票面第二次裁定（2026-12-15）把口径收窄成「只收 model_type 为 chat 的样本」，实现照此落地——只有模型类型明确为 chat 的样本进三套分位；embedding、rerank、image_generation、audio_tts 等其它类型，以及判不出类型的事件，同样不进。本回执早期版本写的「只排除 embedding 与 rerank、其它类型照进分位」是实现前的旧口径，已作废（对应评审 B1/B2）。
3. **判不出类型的历史数据**：关联不到上游模型行（`upstream_model_id` 为空或指向已不存在行）的事件不进任何分位，与票面裁定一致；这类事件仍计入 requests / 金额等计数（分位口径不外溢）。
4. **设计登记**：未改 `DESIGN.md` 第 13 节与 `docs/UI-DESIGN-SPEC.md`（语义色口径与卡片结构未变，只改卡片说明文字）；契约文档两行说明已同步。
5. 输出速度（`output_speed`）不是分位，口径未改（仍统计全部流式样本），回执在此写明以免误读为遗漏。
6. **接口口径文案的措辞已按白名单统一（2026-12-16 整改，对应评审 B1）**：`api/src/l06_api/report_schemas.py`、`api/src/l06_api/routers_reports.py` 与 `docs/api-contract.md` 三处原先仍写「类型不是 embedding / rerank 才进分位」，与白名单实现相反，读者会以为 image_generation 与 audio_tts 照进分位；三处已改成「只统计 chat 类型（白名单），其它类型与判不出类型的事件一律不进」。口径文案随 Pydantic schema description 发布到 `/openapi.json` 与端点 operation description，所以这处措辞是接口契约的一部分。

### 七、没验证的

1. `ops/verify.ps1`：默认档与全量都未跑（按派单约定全量门禁由 lead 收尾统一执行），因此本票「门禁通过」这一项未勾。
2. 375 / 1920 截图：已由 lead 收尾补拍（现状各一张，见第四项与收尾第 2 条）。
3. PostgreSQL 侧：`test_reports_latency_quantiles.py` 等用例支持 PG 切换，本次只在内存 SQLite 上跑，PG 未跑（CI / 全量覆盖）。
4. 真实 GateWay 端到端：未接真实上游流量验证「embedding 事件确实被排除」，只用构造数据验证规则。

## 收尾（lead，2026-12-16）

1. **门禁已补**：全量档 `ops/verify.ps1 --full` 在 `w16/review-fix`（c5531db1）跑通，28 项 PASS、1 项 SKIP（backend-pytest-postgres，测试库地址未设置）。验收清单的「门禁」一项据此勾上。
2. **截图已补（现状）**：维护者 2026-12-16 裁定改为只补现状截图。375 与 1920 各一张，存于 `.scratch/system-overhaul/evidence/w16-t180/`；两张都拍到整张卡（标题、副标题口径、分位数值、底部口径说明），卡片上有真实样本（成对样本 49 条）。截图在隔离端口 3778 的临时库上拍，未触碰 3700/3600。
3. **口径文案整改已复核**：评审 B 指出的三处旧黑名单措辞已改为白名单口径，随本波一并合入。
