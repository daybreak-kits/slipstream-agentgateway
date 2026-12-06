# 109: 结构体检复盘：测试与适配器

**What to build:** 把 2026-12-04 结构体检里测试、内存版后端与适配器那一部分逐条对现状，出一张表，交维护者定留不留、要不要提示。只盘点，不改代码。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §14.3（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 104

**Status:** resolved (2026-12-06)

- [x] 本机通知存储只写不读、测试里各写一份夹具、内存版后端还在不在与在不在用、两个假适配器能不能被选中，逐条写了现状
- [x] 每一条都有证据（命令与结果），并且换了一种方法复核过
- [x] 假适配器那一行写清了什么条件下会被选中、系统状态页看不看得到
- [x] 表里有「建议去向与代价」一栏；要维护者定的事单独列在表后面
- [x] 没有改代码

## 回执（2026-12-06）

### 1. 这一票让用户做完哪件事

维护者拿到 2026-12-04 结构体检里「测试与适配器」四条问题的现状表：每条写清「当时的现象 / 现在（已清、还在、部分清）/ 在不在用 / 证据 / 建议去向与代价」，表后单列要维护者定的事。这样维护者可以先认定还剩什么、值不值得清，再决定 W13 之后的清理范围与顺序；本票只盘点，不改代码，三张表的合并建议由主会话在验收时做（交底 §14.3）。

### 2. 做了什么（按提交列）

分支 `w13/109`，工作树 `C:/Users/microsoft/worksapce/webdev/w13-worktrees/t109`，基线 `3927aeb`（集成分支 `w13/ui-spec-alignment` 当时 HEAD，核对期间没有前进）。

- 本票只有一个提交（本笔，tracker）：`w13(tracker): 票 109 结构体检复盘回执（resolved）`。只改 `.scratch/system-overhaul/issues/109-structure-reinventory-tests-and-adapters.md`：勾选票面五项复选框、Status 改 `resolved (2026-12-06)`、追加本回执。
- 没有改 `web/`、`api/`、`ops/`、`docs/`、测试或任何产品代码；没有建 `node_modules` / `api/.venv` 联接；审计脚本都放在 `C:/Users/microsoft/worksapce/webdev/w13-tmp/t109-audit/`（仓库外）。
- 2026-12-04 原始结构体检报告在 `.scratch/system-overhaul/` 里没有找到（按「结构体检」「audit」「本机通知」「内存版后端」「假适配器」搜过，只有票 107/108/109、`spec-w13-followups-2026-12-06.md` 与交底提到）；因此「当时的现象」按票面与交底 §14.3 的原文核对，计数用提交 `8f0838d^`（2026-12-04 23:33，删除 mock 域之前）的树复算。

### 3. 验证了什么：命令与结果

#### 3.1 盘点表

| 条目 | 当时的现象 | 现在（已清 / 还在 / 部分清） | 在不在用 | 证据（命令与结果） | 建议去向与代价 |
| --- | --- | --- | --- | --- | --- |
| 本机通知存储只写不读 | 票面/交底：本机通知存储只写不读；通知中心自票 69 起只读服务端 `GET /api/v1/notifications` | **还在**：`web/src/lib/notification-store.ts` 126 行；写入路径仍被 3 处查询失败调用；`getNotificationsSnapshot`、`unreadNotificationCount`、`markAllNotificationsRead` 已无外部 import，是死导出。模块初始化仍会 `load()` 读回 localStorage 历史，但没有界面消费 | **写入在用，读取不在用**：生产调用点为 `web/src/pages/login.tsx:6`、`web/src/lib/control-plane/http-adapter.ts:14`、`web/src/components/time-range-picker/time-range-picker.tsx:11`；本机历史没有读者，用户看不到（页面内联错误、空态与 toast 仍在） | 见 3.2-A：AST 扫 404 个文件，store 6 个导出只有 `pushErrorNotificationOnce` 被外部 import（4 个文件）；三个读/标记 API 外部 import 为 0；整词 grep 的同名命中都在 `notification-read.ts` 系列；`git log -S` 最后一次是 `5f8bb63`「删除前端死导出」 | 建议（维护者定）：删除整个本机存储，去掉 126 行、3 处调用与 3 个测试 mock，用户可见行为不变；代价约 1 小时、风险低。保守做法先删三个死导出与 `read` 字段，代价更小 |
| 测试里各写一份夹具 | 当时 14 个测试文件各有一份 `_seed`（票面与交底；`8f0838d^` 实测 14/14） | **还在**：HEAD 的 `^def _seed(` 为 17 个/17 文件，全部 `_seed*` 41 个/38 文件；较当时 exact +3、全体 +4；新增三份来自 W13 票 103/101/98 的测试。共享 `api/tests/conftest.py:476 seed_channel` 仍在，import 它的测试文件从 47 增到 48；6 个 `_seed*` 内部调它 | **在用（仅测试）**：41 个中 39 个有直接调用点，共 174 处；另 2 个通过 `@pytest.mark.parametrize` 传入；收窄测试 8 passed | 见 3.2-B：旧/新计数 14→17（exact）、37→41（全体）、47→48（seed_channel importers）；AST 无完全相同函数体（0 组），difflib 11 对 ≥0.6，最高 0.94；同签名 4 份 `_seed(factory, events)`、2 份 `_seed(factory, rows)`、2 份 `_seed(db_path)` | 建议（维护者定）：无需机械合并（无逐字重复）；同签名 4 份 reports `_seed` 与 2 份 seed 脚本 `_seed` 值得抽到 `api/tests/support/seeding.py`，新增测试优先用共享 helper；抽 helper 并迁 4–6 文件约半天、风险低；只写规范约定约 10 分钟 |
| 内存版后端 | 当时约 5500 行、不进生产包；还有没有、在不在用 | **已清**：`web/src/lib/control-plane/memory-adapter.ts` 不存在；删除提交 `8f0838d`（2026-12-04 23:47，w10 batch4「删除离线 mock 域与 VITE_MOCK 装配」）；删前 1173 行；该提交删 26 个 memory/mock 文件共 6506 行（整提交 48 文件 +152/−6844） | **不在用**：`web/src/lib/control-plane/index.ts:7-10` 只装 `createHttpControlPlane()`；无 import 指向已删模块 | 见 3.2-C：`git ls-tree` 无 memory/mock 文件；`git show 8f0838d^:...` 1173 行；`git show --diff-filter=D --numstat` 26 文件/6506 行；`git grep` 只剩 `index.ts:4` 注释「页面不存在 useMock 分支」；TS import 扫描 404 文件 0 个 memory/mock 说明符、0 个未解析相对 import | 无需清理；可选改掉 `index.ts:4` 的 `useMock` 字样（1 行、可忽略代价） |
| 两个假适配器（fake、mock） | 当时：仍能被适配器的选择逻辑选中；要列什么条件下被选中、系统状态页看不看得到 | **还在**：`api/src/l03_adapters/fake.py` 351 行、`mock.py` 169 行；`api/src/l03_adapters/registry.py:20-45` 懒注册 `fake`/`mock`；`api/src/l01_core/settings.py:95` 默认 `agentgateway`，`SLIPSTREAM_DATA_PLANE_ADAPTER=fake` 或 `=mock` 即可选中；`.env.example:20` 与 `docker-compose.yml:40` 默认 `agentgateway`，没有界面选择器，启动不拦截 | **测试与本地演示在用，默认部署不用**：venv 实测直接构造与 env 两种方式都选中成功；contract 7 passed、fake 主流程 4 passed；默认 `Settings().data_plane_adapter == agentgateway` | 见 3.2-D：`registry.py:20-45`、`settings.py:95`、`adapter_factory.py:36-39`；运行时脚本输出 `FakeAdapter`/`MockAdapter`；系统状态页只显示「管理接口未启用，运行状态降级」与版本「未知」（`system-status-sections.tsx:98-105`、`:133`），无 fake/mock 字样；`gateway/runtime` payload 有 `adapter` 但页面不渲染；`guardrails-tab.tsx:605` 会显示能力矩阵 · fake/mock | 建议（维护者定）：保留但加保护（启动警告/拒绝，或只允许测试环境选中，约 1 小时）；决定是否在系统状态页显示当前 adapter（约半小时）；删除 fake/mock 代价高（大量测试依赖） |

#### 3.2 证据明细（命令与结果）

**A 本机通知存储**

- AST（`C:/Users/microsoft/worksapce/webdev/w13-tmp/t109-audit/notif_ast.cjs`，TypeScript 5.9.3 编译器 API，扫 `web/src` 404 个 `.ts/.tsx`）：`notification-store.ts` 6 个导出里只有 `pushErrorNotificationOnce` 有外部 import（`web/src/pages/login.tsx`、`web/src/lib/control-plane/http-adapter.ts`、`web/src/components/time-range-picker/time-range-picker.tsx` 三个生产文件，另加 `http-adapter.test.ts` 一个测试）；`getNotificationsSnapshot`、`unreadNotificationCount`、`markAllNotificationsRead` 的外部 import 数为 0，store 文件内部引用数也为 0。
- 整词 grep（换方法对照）：`git grep -nw getNotificationsSnapshot -- web/src` 只有 store 自身 1 处定义，外部 0；`unreadNotificationCount` 整词命中 11 处、`markAllNotificationsRead` 命中 3 处，但都在另一个模块 `web/src/lib/notification-read.ts` 和 `web/src/components/layout/notification-center.tsx`（通知中心已读状态，和本机历史不是同一份存储）。这说明不能只用整词 grep，AST 按模块解析后 store 读 API 的外部 import 是 0。
- `git log -S getNotificationsSnapshot -- web/src` 的最后一次改动是 `5f8bb63`「w10(cleanup): 契约信封收敛为泛型并删除前端死导出」；之后没有恢复。文件注释 1–6 行也写明票 69 起通知中心只读服务端、这里只保留去重、不要接回通知中心。

**B 测试夹具**

- 计数（`git grep` + `wc -l`）：`8f0838d^` 的 `^def _seed(` 为 14 个（14 个文件），与票面「当时 14 个测试文件各有一份 `_seed`」一致；HEAD 为 17 个（17 个文件）；所有 `_seed*` 从 37 个增到 41 个（38 个文件）。
- 新增的三份 exact `_seed` 来自 W13 新测试：`api/tests/integration/test_filter_counts.py`（`7b48053`，票 103）、`api/tests/integration/test_logs_result_kind.py`（`2ba3674`，票 101）、`api/tests/integration/test_reports_overview_previous.py`（`733ff54`，票 98 的报表测试）。
- 共享夹具：`api/tests/conftest.py:476` 的 `seed_channel` 仍在；AST 统计 import 它的测试文件从当时的 47 个增到 48 个；当前 41 个 `_seed*` 里有 6 个内部调用 `seed_channel`（`test_billing_incremental.py:47`、`test_data_boundary.py:58`、`test_dataplane_contract.py:502`、`test_detail_endpoints_versions.py:25`、`test_key_file_cleanup.py:40`、`test_usage_attribution_names.py:38`）。
- AST（`seed_ast.py`）无完全相同的函数体（`duplicate_groups=[]`）；`seed_similarity.py` 有 11 对源码相似度 ≥0.6，最高 0.94（`test_startup_config_consistency.py:71` 与 `test_startup_security.py:28`），另有 4 份同签名 `_seed(factory, events: list[dict])`、2 份 `_seed(factory, rows: list[dict])`、2 份 `_seed(db_path: Path)`。重复是「同模式」，不是逐字拷贝。
- 调用点（`seed_usage.py`）：41 个 `_seed*` 中 39 个有直接调用点，共 174 处；`test_startup_security.py:28` 与 `:50` 的直接调用数为 0，但它们是 `:60` 的 `@pytest.mark.parametrize` 函数引用，不是死代码。
- 测试收窄：`C:/Users/microsoft/worksapce/webdev/venvs/slipstream-api/Scripts/python.exe -m pytest -q tests/integration/test_config_revision_api.py tests/integration/test_startup_security.py` → 8 passed；说明这些本机 `_seed` 仍在跑（不是只定义不使用）。

**C 内存版后端**

- `git ls-tree -r --name-only HEAD -- web/src/lib/control-plane` 过滤 memory/mock → 空；`git show 8f0838d^:web/src/lib/control-plane/memory-adapter.ts` → 1173 行；`git show --diff-filter=D --numstat --format= 8f0838d` 过滤 memory/mock → 26 个文件、6506 行删除；整个提交 48 个文件、+152/−6844。
- 删除提交 `8f0838d`「w10(batch4): 删除离线 mock 域与 VITE_MOCK 装配」，2026-12-04 23:47:28 +0800；同一提交改 `.github/workflows/ci.yml`、`ops/verify.ps1`、`web/scripts/check-ui-foundation.mjs`、`web/src/lib/control-plane/index.ts` 等。
- 现状整词/路径 grep：`git grep -n -i "memory-adapter|VITE_MOCK|useMock|memory/fixtures" -- web api ops .github` 只剩 `web/src/lib/control-plane/index.ts:4` 的注释「只有 HTTP adapter 打真实 /api/v1 API；页面不存在 useMock 分支。」；`web/src/lib/control-plane/index.ts:7-10` 只 import `createHttpControlPlane` 并 `export const controlPlane = createHttpControlPlane()`。
- 换方法复核：TS import 扫描（`import_scan.cjs`，404 个文件）的 import 说明符里 memory/mock 命中 0 个，未解析的相对 import 0 个（若还有代码 import 已删文件，这里会报未解析）。

**D 两个假适配器**

- 选择条件：`api/src/l03_adapters/registry.py:20-45` 的 `create(name)` 按 `name` 懒注册 `mock` / `fake` / `agentgateway`；`api/src/l01_core/settings.py:95` 的 `data_plane_adapter` 默认 `agentgateway`，读环境变量 `SLIPSTREAM_DATA_PLANE_ADAPTER`（`.env` 同）；`api/src/l06_api/adapter_factory.py:36-39` 用 `settings.data_plane_adapter` 调 `create`。默认样例 `.env.example:20` 与 `docker-compose.yml:40` 都是 `agentgateway`；系统没有适配器选择界面，`server.py`、`app.py`、`settings.py` 也没有对 fake/mock 的启动拦截。
- 运行时实测（`adapter_probe.py`，venv python）：直接构造 `Settings(data_plane_adapter=fake 或 mock)` 与设置 `SLIPSTREAM_DATA_PLANE_ADAPTER` 后 `Settings()` 两种方式都得到 `FakeAdapter` / `MockAdapter`；默认 `Settings().data_plane_adapter == agentgateway`；未知名字抛 `AppError VALIDATION_ERROR`，消息「未知的基座网关适配器: bogus」。
- 测试收窄：`pytest -q tests/contract/test_adapter_deployment.py` → 7 passed（含 fake/mock 被 `make_adapter` 选中、默认仍是 agentgateway）；`pytest -q tests/integration/test_fake_adapter_main_flow.py` → 4 passed（其中断言 `/api/v1/gateway/runtime` 的 `adapter == fake`）。
- 系统状态页：fake/mock 未实现 `RuntimeProbe`，`probe_runtime` 回退 `RuntimeInfo.unavailable()`（`api/src/l03_adapters/spi.py:380-391` 与 `:467-479`），`runtime_payload` 得到 `admin_enabled=false`、`online=false`、`version=""`、`config_state=unknown`、`config_state_label=无法确认`（`api/src/l05_service/runtime_status.py:106-129`，`runtime_payload_probe.py` 实测输出如此）。前端 `web/src/components/ops-settings/system-status-sections.tsx:98-105` 只渲染警告「管理接口未启用，运行状态降级」，`:133` 的网关版本显示 `未知`；启动检查只写「管理接口未启用（off），运行态无法确认；不阻止启动」（`api/src/server.py:262-268`）。系统状态页与顶栏都没有渲染 `adapter` 字段。
- 旁证：`GET /api/v1/gateway/runtime` 的 payload 带 `adapter`（`api/src/l06_api/routers_meta.py:541-562`，字段在 `:556`），但系统状态页不请求/不显示这个字段；另一处 `web/src/components/governance/gateway-policies/guardrails-tab.tsx:605` 的标题「能力矩阵 · {data.adapter}」会显示 `fake`/`mock`（后端 `api/src/l05_service/policies.py:43-49` 的 `guardrails_spec` 取 `adapter.describe().adapter_id`）。所以「系统状态页看不到」不等于「全站任何页面都看不到」。

#### 3.3 工作区与改动范围

- 写回执前：`git status --porcelain` → 空。
- 写回执后：`git status --porcelain` → 只有本票文件；`git diff --stat` → 只有该文件。
- 本票没有跑全量门禁、全量 pytest 或前端检查（只读盘点，未改代码）；跑过的 3 个收窄文件合计 19 passed（7 + 8 + 4）。

### 4. 截图路径

无。本票只盘点、不改界面，没有截图。

### 5. 负向自证的过程

本票不改代码，没有「改坏一处让检查变红」的对象；用方法对照代替：

- 通知存储：整词 grep `unreadNotificationCount` 会给 11 处命中、`markAllNotificationsRead` 给 3 处，看起来「在读」；但 AST 按模块解析发现这些命中全部来自另一个 `notification-read.ts` 系列，`notification-store.ts` 的三个读 API 外部 import 为 0。若只看整词 grep 会误判，所以结论采用 AST + 整词对照两路。
- 测试夹具：AST 指纹（0 组完全相同）与 difflib 相似度（11 对 ≥0.6）一起用；前者防「逐字拷贝」误报，后者防「完全无关」漏报。
- 内存版后端：`git ls-tree` 证明文件不存在，`git show` 证明删除提交与旧行数，TS import 扫描证明没有遗留 import。
- 假适配器：运行时脚本直接打印选中的类与 `runtime_payload`，再用两条 pytest 收窄验证选择路径与运行态。

### 6. 与交底不同的地方、待维护者定的事、设计登记

- 2026-12-04 原始体检报告没有找到（见第 2 节），「当时」按票面与交底 §14.3 原文核对；条目编号与行号以 `3927aeb` 为准。
- 交底 §14.3 说「换一种方法复核（按名字整词搜）」；本票按票面要求用了 AST/import 图与测试收窄，整词 grep 用作对照，尤其在通知存储这里整词 grep 会因同名函数误判，已在第 5 节写明。
- 核对期间集成分支仍停在 `3927aeb`，票 104 没有前进；如果 104 之后改了本节引用的行号或把 mock 相关注释改掉，以那时的代码为准。
- 设计登记：本票无界面与设计登记改动。

**待维护者定的事**：

1. **A 本机通知存储**：删除整个模块（126 行、3 处调用、3 个测试 mock，用户可见行为不变）还是保留？若保留，是否至少删掉三个无调用的读 API 与 `read` 字段、并在注释里写明保留理由？
2. **B 测试夹具**：是否值得抽 `api/tests/support/seeding.py`（同签名 `_seed(factory, events/rows)` 与两个 `_seed(db_path)` 先迁）？还是只在测试规范里写一句「新增测试优先用 `seed_channel` / 共享 helper」，接受现在的模式相似？
3. **C 内存版后端**：已清、无需动作；是否顺手把 `web/src/lib/control-plane/index.ts:4` 注释里的 `useMock` 字样改掉（1 行，可忽略代价）？
4. **D 假适配器**：保留测试/演示能力但加保护（启动时对非 `agentgateway` 打警告或拒绝，或只允许测试环境选中），还是维持现状？是否要在系统状态页显示当前 `adapter` 名（`/api/v1/gateway/runtime` 已有该字段，前端目前不显示）？`guardrails` 页已经会显示 `fake`/`mock` 的能力矩阵标题，这个口径是否可接受？
5. **三张复盘表合并**：票 107/108/109 的范围与顺序由主会话在验收时合起来给建议（交底 §14.3 明确不另开票），本票不替维护者排序。

### 7. 没验证的

- 全量 `pytest`、`ops/verify.ps1`、CI 全部门禁、前端单测与静态检查：没验证（本票只读盘点，未改代码；只跑了第 3 节列的 19 个用例）。
- 真实浏览器里的系统状态页在 `fake`/`mock` 下如何渲染：没验证；只核对了后端 payload 与组件源码，没有起真实站点截图。
- `fake`/`mock` 在生产构建/Docker 部署中的实际选中：没验证；只验证了 venv 下的 Settings/registry 路径与单测。
- `guardrails` 页面在 `fake`/`mock` 下的实际显示：没验证；只核对了 `guardrails_spec` 与标题来源。
- 浏览器 localStorage 的实际读写与跨刷新行为：没验证；只做了 AST/源码核对。
- 2026-12-04 原始体检报告的逐条原文：没找到，没验证；表里的「当时」来自票面与交底。
- 票 104 合入后的代码变化对行号的影响：没验证；核对时集成分支仍是 `3927aeb`。
