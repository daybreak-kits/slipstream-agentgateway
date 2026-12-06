# 108: 结构体检复盘：前端

**What to build:** 把 2026-12-04 结构体检里前端那一部分逐条对现状，出一张表，交维护者定清理的范围与顺序。只盘点，不改代码。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §14.3（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 104

**Status:** resolved (2026-12-06)

- [x] 手写接口类型与生成契约并存、死导出与死文件、契约检查里盯着已删功能的断言，逐条写了现在还在不在（已清、还在、部分清）
- [x] 每一条都有证据（命令与结果），并且换了一种方法复核过
- [x] 表里有「在不在用」与「建议去向与代价」两栏
- [x] 要维护者定的事单独列在表后面
- [x] 没有改代码

## 回执（2026-12-06）

### 1. 这一票让用户做完哪件事

让维护者拿到一张前端结构体检的现状表：2026-12-04 体检报的三类问题（手写接口类型与生成契约并存、死导出与死文件、契约检查盯已删功能的断言）现在各剩多少，每条能不能用、要清还是留，W13 之后按这张表定清理范围与顺序。本票只盘点，产品代码、测试、文档正文一处没改（`git status` 只看到本票文件）。

### 2. 做了什么

- 只改本票文件（回执 + 勾选）。产品代码、测试、文档正文、生成契约零改动。
- 盘点在**我的工作树** `w13/108`（从集成分支 `w13/ui-spec-alignment` 的 3927aeb 建）上做，脚本与中间产物都放在仓库外 `C:/Users/microsoft/worksapce/webdev/w13-tmp/t108/`，不入库：`scan.mjs`（TS AST 导出扫描 + 可达性）、`tsrefs.mjs`（TS LanguageService findReferences）、`wireshape.mjs`（手写 wire 类型扫描）、`staleasserts.mjs`（恒真负向断言扫描）、`diffnames.mjs`（快照/现状类型名对比）、`counts.mjs`（断言计数）。
- 「当时」的数据用**等同快照重建**：原始体检报告与盘点脚本在仓库里不存在（`.scratch`、`docs` 全文检索与 `git log -S` 都没有），改用 2026-12-04 00:00 的提交 `5fcedd9` 抽出 `web/src`+`web/scripts` 做对照，量级与交底 §14.3 对得上（契约 140 类型/50 文件、`types.ts` 57 个导出/61 个文件），据此复现「当时」。
- 提交：1 笔，`w13(108): 结构体检复盘：前端（回执与勾选）`。

### 3. 表

| # | 条目 | 当时的现象（2026-12-04 体检） | 现在（2026-12-06，`@3927aeb`） | 在不在用 | 证据（命令与结果） | 建议去向与代价 |
|---|---|---|---|---|---|---|
| 1 | 手写接口类型与生成契约并存（`web/src/types.ts` 的字段列表） | 55 个类型、61 个文件在用；`types.ts` 536 行手写 `Upstream`/`UpstreamKey`/`UpstreamProbe`/`UpstreamModel`/`PublicModel`/`ApiKey` 等字段列表；同期生成契约 140 个类型、50 个文件 | **部分清（主体已清）**：`types.ts` 120 行、39 个 `export type/interface` 行（含 2 处再导出）、56 个文件引用，全部是「别名 + 界面词表」，头注释明写「所有线缆形状一律来自 @/generated/contract……不要在这里手写字段列表」；契约 246 个类型、56 个文件 | 别名在用；原来的手写字段列表已不在 | `git diff 5fcedd9 HEAD -- web/src/types.ts`（-536/+120，整批 `interface` 改成 `export type X = XxxOut`）；`grep -cE '^export (interface\|type)' src/types.ts` 57 → 39；`git grep -l 'from "@/types"'` 61 → 56；`grep -cE '^export (type\|interface\|enum)' src/generated/contract.ts` 140 → 246 | 已清，不用动。若要防回退，可在 `types.ts` 上加一条「不得再出现 wire 字段列表」的检查（禁 `_ms:`、`_url:` 一类属性），成本 1 条断言，误伤面小 |
| 2 | 手写里留着已删表、已删接口的类型 | `types.ts` 里有 `PriceItem`/`ChargePrice`/`CostEntry`/`ChargeEntry`/`UnpricedList`/`BillMoney`/`SpendCounters`/`SpendSummary`/`SpendPoint`/`SpendDimension`（价格簿计价内核，后端已无 `price_books` 表），另有 `UpstreamProbe(Status)`/`ModelAvailabilityState`/`TransformFieldDiff`/`TransformSampleSnapshot`/`SettingItem`/`AdminAccount` 等已删接口/字段的类型 | **已清**：17 个名字在 `web/src`+`web/scripts` 全部零命中；后端 `api/src/l04_repo/orm.py` 现有 17 张表里没有 `price_books`；契约由 `gen_ts.py --check` 证明与当前 OpenAPI 同步，不会带出已删接口 | 不在用 | `node diffnames.mjs`（快照 55 个导出里 17 个已不在 `types.ts`）；`git grep -w -l "<名字>" -- web/src web/scripts` 逐个 NONE；`grep -n __tablename__ api/src/l04_repo/orm.py`；`git grep -w price_books -- api/src` 零命中；`python ops/contract/gen_ts.py --check` exit 0 | 已清，不用动 |
| 3 | 仍存的手写 wire 形状（形态已从 `types.ts` 散到各模块） | 体检的判定口径是「手写字段列表 vs 生成契约」，当时集中在 `types.ts` | **还在**：非生成文件里 snake_case 字段 ≥2 的类型 16 个。可别名化 3 个：`lib/playground-model-options.ts:16` `ModelParameters` ≈ 契约 `MyModelParameters`（`contract.ts:964`）；`components/governance/types.ts:16` `LedgerEntry` ⊂ 契约 `LedgerEntryOut`（`contract.ts:683`，后者反而零引用）；`lib/control-plane/operations/reports.ts:56` `RevisionLike` ≈ 契约 `ConfigRevisionOut`（`contract.ts:311`）。无生成来源 3 个：`lib/playground.ts` 的 `CatalogItem`/`CatalogEntry`/`RequestLog`（后端没有对应 `response_model`）。刻意手写 4 个：`lib/control-plane/operations/prices.ts:20/37` `PriceImportRow`/`PriceImportFile`、`lib/pricing/document.ts` 同一导入文件格式（后端 `schemas.py:273-281` 注释写明刻意不进 `components.schemas`）。界面派生 6 个：`report-types.ts` `TimeseriesPoint`、`model-probe.ts` `ProbeOutcome`、`chat/types.ts` `ChatUsage`、`url.ts` `ConnectionAddressFacts` 等 | 16 个全在用；3 个可别名化候选在用的同时，契约里的对应类型闲置（`LedgerEntryOut` 零引用） | `node wireshape.mjs` → 16 行（文件:类型 + 字段样本）；逐个打开落点比对字段；`git grep -w LedgerEntryOut -- web/src` 只命中 `generated/contract.ts:683` 的定义、没有使用方 | 3 个候选改别名（各 1-2 个文件，`typecheck` 兜底），顺带用上闲置的契约类型，成本小；价格导入保持不动（有后端依据）；playground 那 3 个要动须先让后端补 `response_model`（跨后端票，成本中）。不做的风险是两份字段各自漂移，现有护栏只有少数 `includes` 断言，覆盖不全 |
| 4 | 模型类型词表前端手写 7 项 vs 后端 9 项【表外补充】 | W11 重复逻辑审计 `research/w11-duplicate-logic-audit.md:65`：前端 `components/models/model-vocab.ts:24-32` 列 7 项，后端 `l02_domain/models.py:34-46` 是 9 项（多 `systemone`、`custom`）；`components/logs/format.ts` 另有第三份死词表；`modelTypeLabel`/`netInputTokens` 是死导出 | **还在**：`model-vocab.ts` 仍是 7 项（注释「旧系统 catalog 的七种模型类型」），后端仍是 9 项；第三份词表与两个死导出已清 | 在用。上游模型抽屉的 Select 用这 7 项，遇到 `systemone`/`custom` 行仍会显示空白选项、无法回选（W11 审计说的缺陷还在） | `sed -n '24,32p' web/src/components/models/model-vocab.ts`（7 项）vs `sed -n '34,46p' api/src/l02_domain/models.py`（9 项）；`git grep -w systemone -- web/src` 零命中；`git grep -w 'modelTypeLabel\|netInputTokens' -- web/src` 零命中；`grep -n image_generation web/src/generated/contract.ts` 零命中（契约没出 enum，取不到词表） | A：后端把 `model_type` 的响应类型从 `str` 收成 `ModelType`，OpenAPI 出 enum，契约生成 union，前端词表从 contract 取（治本；代价：契约变化 + 约 5 处页面/表单改用生成词表 + 重跑门禁，成本中）。B：只补 2 项再加一条「前端词表必须等于后端词表」的测试（成本小，仍是两份，治标）。建议 A，排在 W13 清理批 |
| 5 | 死导出 | 约 50 个（§14.3）。用同一脚本复现 `5fcedd9`：dead=76，其中生成物 27、非生成 **49**（与「约 50」吻合）；遗留盘点 `.scratch/deadcode/ts_zero.json` 69 条同量级 | **部分清**：dead=26 = 生成物 19 + 非生成 7。7 个里：真零引用 4 个（`components/logs/query.ts` 的 `cycleLogSort`、`hasActiveFilterValues`，`lib/control-plane/operations/system.ts` 的 `StartupCheck`，`lib/playground.ts` 的 `RequestLog`）；跨语言 fixture 1 个（`components/governance/roles.ts` 的 `ADMIN_ROLES`，后端测试按正则读）；只给门禁用 2 个（`lib/semantic-tone.ts` 的 `TONE_BORDER` → `check-semantic-dirty.mjs:89/108`；`lib/notification-store.ts:119` 的 `getNotificationsSnapshot` → `check-ui-foundation.mjs:3045`）。生成物里 19 个类型前端没引用（生成物是 OpenAPI 全量镜像，不奇怪） | 4 个不在用；1 个后端测试在用；2 个门禁在用；19 个生成类型前端不在用 | `node scan.mjs web/src out/now` → files 404 / prod 307 / exports 1688 / dead 26 / unreachable 0；同脚本对快照 → 379 / 310 / 1592 / dead 76 / unreachable 3。`node tsrefs.mjs`（TS LanguageService `findReferences`）→ 26 个逐个 refs=0，与扫描一致。`git grep -w` 七个非生成死导出 → 见「现在」列分工 | 删 4 个真死（成本：4 处删除 + `typecheck`，风险极低）；`ADMIN_ROLES` 保留并在定义处注释「api 测试按正则读」；2 个门禁专用导出二选一：定义处标注「仅供 web/scripts」，或把常量内联进脚本（成本 1 处改动 + 跑门禁）；19 个生成类型不动（手改会与 OpenAPI 不一致；要裁剪得改 `gen_ts.py`，不建议） |
| 6 | 死文件 | 2 个：`web/src/components/layout/request-chain.tsx`、`web/src/components/ui/combobox.tsx`。同脚本复现 `5fcedd9` 的 unreachable=3，多出来的是 `lib/control-plane/test-helpers.ts`（测试辅助，不算生产死文件） | **已清**：unreachable=0；三个文件在 HEAD 里都不存在；`request-chain` 全仓零命中；`combobox` 只剩在用的 `async-combobox` | 不在用 | `node scan.mjs` → unreachable 3 → 0；`git ls-tree -r --name-only HEAD web/src \| grep -E 'request-chain\|combobox'` → 只有 `async-combobox.tsx`/`.test.ts`；`git grep -n request-chain -- web/src web/scripts` 无命中；`ls web/src/lib/control-plane/test-helpers.ts` 不存在 | 已清，不用动。若要防复发，可把 `scan.mjs` 的可达性检查收成 `web/scripts/check-unreachable.mjs` 进门禁（成本：1 个脚本 + `ops/README.md`/`DESIGN.md` 第 20 节登记 + 负向自证；收益：死文件不再出现）。仓库现在没有这条门禁 |
| 7 | 契约检查里盯着已删功能的断言 | 两道检查（`web/scripts/check-ui-foundation.mjs`、`web/scripts/check-semantic-dirty.mjs`）里对源码字符串的断言 471 处；点名 `candidateGroups`、`RequestChain`、`clearNotifications` | **部分清**：点名的三项已清（含断言，`git grep` 零命中）。两道检查的 `.includes(` 断言 479 → **523**（ui-foundation 384 + semantic-dirty 139，脚本行数 3877/1831 → 4629/1867）——检查在增加不是毛病。新的问题形态是「恒真的负向断言」：标识符形态的 `!x.includes("名字")` 共 38 处，其中 **20 处的目标在 `web/src` 里已不存在**（ui-foundation 14 处：`HealthBand`:702、`wallet`:2295、`fmtMoney6`:2343/2351、`attemptDotClass`:2464、`Loader2`:2901、`MemberBoard`:2925、`RESERVED_BODY_KEYS`:3371、`MemberChipEditor`:3598、`showRecopy`:3739/3748、`parameterSummary`:4060/4061、`batchTestOpen`:4270；semantic-dirty 6 处：`Loader2`:333、`CooldownManageDialog`:844、`cooldownFor`:849、`disableTarget`:989、`MemberBoard`:1716、`PublicModelCreateDialog`:1721） | 都在跑（两个脚本 156/156、50/50 通过），但 20 处信息量趋零：只有有人重新引入同名符号时才会失败，守的是「旧名字不得再现」 | `node staleasserts.mjs` → 负向标识符断言 38 处 / 目标已不在 src 20 处并列出文件:行；`node scripts/check-ui-foundation.mjs` → 156/156 passed；`node scripts/check-semantic-dirty.mjs` → 50/50 passed；`git grep -c -w -e candidateGroups -e RequestChain -e clearNotifications -- web/src web/scripts` 零命中 | 三种去向请维护者定：①保留但加注释「目标已删，守名字不得再现」（成本最低）；②合并成每个脚本一条「已删名字清单」断言（少 19 条重复，但仍恒真）；③改成行为/结构断言（真正有价值，要知道每个缺陷的再现条件，成本最高）。按规范 0.4「能用行为或结构替代就替换」，建议 ② + ③ 改掉仍有再现价值的（组件名一类），其余按 ① |
| 8 | `web/src/lib` 反向引用界面组件【表外补充】 | 体检清理项（`docs/DECISIONS.md:1240`、`spec-w12-2026-12-06.md:201`）：13 行 `lib`→`components` 反向引用，推迟处理 | **还在，但有登记与门禁**：13 行 / 9 个文件全部在 `web/scripts/check-dependency-direction.mjs` 的 `ALLOWED`（其中 7 行纯类型），`DESIGN.md` 第 20 节 G-10 一行登记；清单外新增即失败，清单内失效项也失败 | 在用（13 条 import 都在） | `node web/scripts/check-dependency-direction.mjs` → 1/1 passed，输出「13 行已登记」；`grep -c` 脚本 `ALLOWED` 13 条；`DESIGN.md` G-10 行 | 维持现状（ADR-052 已定推迟）。若要清，先清 7 行纯类型（抽到 `lib` 侧或用生成的契约类型），成本中：跨 `lib`/`components` 边界，要重跑 `typecheck`、依赖方向门禁并同步 `DESIGN.md`；优先级低 |

### 4. 验证了什么（命令与结果）

- 死导出：`node w13-tmp/t108/scan.mjs <wt>/web/src <out>/now` → `{"files":404,"prod":307,"exports":1688,"dead":26,"unreachable":0}`；同一脚本对 `5fcedd9` 快照 → `{"files":379,"prod":310,"exports":1592,"dead":76,"unreachable":3}`（生成 27 + 非生成 49）。
- 死导出换方法：`node tsrefs.mjs` 用 TS LanguageService `findReferences` 逐个查 26 个，全部 refs=0，与 AST/词法扫描一致；再用全仓整词 `git grep -w` 复核 7 个非生成项，发现 `ADMIN_ROLES` 被后端测试 `api/tests/unit/test_role_key_audit.py:77` 按正则读（扫描看不到跨语言消费者，这条是 A 只想「web 内无引用」时的例外）。
- 契约检查：`node web/scripts/check-ui-foundation.mjs` → `156/156 checks passed`；`node web/scripts/check-semantic-dirty.mjs` → `50/50 checks passed`。
- 契约同步：`python ops/contract/gen_ts.py --check` → exit 0，打印「web contract 已是最新 / 接口契约文档已是最新」，`git status` 仍干净（该脚本 --check 不写文件）。
- 依赖方向：`node web/scripts/check-dependency-direction.mjs` → `1/1 checks passed`（13 行已登记）。
- 类型检查：`cd web && npm run typecheck` → 通过（`tsc --noEmit` 无输出）。
- 断言计数：`node counts.mjs` → 现在 `.includes(` 523 / `expect(` 864，快照 479 / 818；脚本行数 4629+1867 vs 3878+1832。
- 恒真断言：`node staleasserts.mjs` → 负向标识符断言 38 处，目标已不在 `web/src` 的 20 处（文件:行见第 7 行）。
- 已删表/接口：`api/src/l04_repo/orm.py` 17 张表无 `price_books`；`git grep -w price_books -- api/src` 零命中；`types.ts` 快照里 17 个已删名字在 `web/src`+`web/scripts` 全部零命中。

### 5. 截图路径

不适用：本票只盘点，不动界面，不产生截图。

### 6. 负向自证

不适用：本票未新增检查。替代性自证是盘点方法本身——同一脚本对 `5fcedd9` 快照跑出「非生成死导出 49 个」，与体检说的「约 50 个」吻合，说明脚本口径能复现当时的盘点；再在当前树上用第二种方法（`findReferences`、后端表清单、全仓整词 `grep`）交叉，三种方法结论一致（除 `ADMIN_ROLES` 这个跨语言引用被 `grep` 抓出来，已在表中注明）。

### 7. 与交底不同的地方、待维护者定的事

与交底不同：

- 原始体检报告与盘点脚本在仓库里不存在；「当时」用 `5fcedd9` 等同快照重建（契约 140/50、`types.ts` 57/61，与 §14.3 的 140/50、55/61 吻合；55 与 57 的差是两行 `export type { … }` 再导出算不算一个类型）。
- 结论基于 `@3927aeb`（核对时票 104 尚未合入集成分支）。收工合并时集成分支前进到 `4743c89`（票 109 的回执，只改票文件，不影响本表数字）；票 104 收尾若再动契约或 `check-*.mjs`，第 3、5、7 行的数字会变，合入后要按本文命令复跑一遍。
- 票面只列了体检的三类，表里第 4、8 行是同一批清理项的表外补充（来源：`research/w11-duplicate-logic-audit.md:65`、`docs/DECISIONS.md:1240`、`spec-w12-2026-12-06.md:201`），单列出来供维护者参考，不算票面范围扩大。
- 本票只读盘点，未走 tdd（无代码改动）。

要维护者定的事：

1. 第 3 行：3 个可别名化的手写类型（`ModelParameters`、`LedgerEntry`、`RevisionLike`）是否排进 W13 后清理批？
2. 第 3 行：`playground` 的 `CatalogItem`/`CatalogEntry`/`RequestLog` 要不要让后端补 `response_model` 进契约（要开后端票）？
3. 第 4 行：模型类型词表走 A（后端出 enum、契约生成词表）还是 B（前端补 2 项 + 一条比对测试）？
4. 第 5 行：4 个真死导出（`cycleLogSort`、`hasActiveFilterValues`、`StartupCheck`、`RequestLog`）是否直接删；2 个门禁专用导出是加注释还是内联进脚本？
5. 第 5 行：生成契约里 19 个前端未引用的类型，是否接受「生成物保持全量镜像、不做裁剪」？
6. 第 6 行：是否新增「unreachable=0」门禁（`check-unreachable.mjs` + 门禁登记）？
7. 第 7 行：20 处恒真负向断言按 ①/②/③ 哪种处置？
8. 第 8 行：`lib` 反向引用 13 行维持登记还是排票清理（建议维持，ADR-052 已定推迟）？

设计登记要改什么：无（本票不改规范、不改检查、不动 `DESIGN.md`）。

### 8. 没验证的

- 全量门禁 `bash ops/verify.sh` 没跑：本票零代码改动，按 BRIEF 全量门禁由 lead 统一跑。
- `npm test`（vitest）没跑：零代码改动，不存在受影响用例。
- 票 104 合入后的数字没复跑（核对时集成分支还是 `3927aeb`，104 还在收尾）。
- 生成契约里 19 个未引用类型「后端是否另有消费者」没验证：api 测试不消费 TS 生成物，只能确认 web 内零引用。
- 第 4 行「`systemone`/`custom` 行显示空白、无法回选」是照 W11 审计的结论记的，没有起站点实测。
