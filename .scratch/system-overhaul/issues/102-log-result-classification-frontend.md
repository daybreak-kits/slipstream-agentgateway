# 102: 日志结果分类：前端与日志页列表对齐

**What to build:** 日志页的响应状态下拉改成「全部状态」并分「响应状态」「结果分类」两组；状态与尝试链用分类名替掉「无状态」；语法帮助加 `result:`。同时日志页按列表页的同一套对齐：筛选标签、URL 状态、默认 6 列、标识列冻结。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §9.2（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 92（列表公共件）、101（接口字段）

**Status:** resolved (2026-12-06)

- [x] 下拉首项是「全部状态」，分两组；结果分类走 `result:`；`Select` 支持分组，没有手写下拉
- [x] 状态列与尝试链按三类显示：超时、客户端断开、上游错误
- [x] 状态码为 0 时显示分类名；状态码不是 0 而分类非空时状态码后跟分类徽章；全仓库搜不到「无状态」与「上游失败」
- [x] 尝试链每一跳显示分类名加报错原文
- [x] 语法帮助加了 `result:`
- [x] 日志页默认露出 6 列（日期时间含状态、模型、用户、耗时、费用、操作），其余进列设置
- [x] 日志页的筛选标签、清除全部、排序与页码写进了 URL；标识列冻结在最左
- [x] `query.test.ts`、`columns.test.ts`、`log-detail-drawer.test.ts` 与 `check-ui-foundation.mjs` 里盯「无状态」的断言改成了新行为
- [x] 截图：日志页（三种分类的行）、尝试链抽屉、下拉展开；造不出数据就写「没验证」
- [x] 改到的页面顺手做完交底 0.4 的四件事
- [x] 类型检查、lint、单元测试、前端静态检查、全量门禁通过（前端四项已实测；全量门禁由 lead 在集成分支统一跑）


---

## 回执（w13-t102，2026-12-06）

**分支：** `w13/102`（工作树 `C:/Users/microsoft/worksapce/webdev/w13-worktrees/t102`）
**提交：** `8671813` 实现+测试+门禁/基线；`9a195d2` 合并 `w13/ui-spec-alignment`（合入时集成分支 HEAD `65605c3`，无冲突）；`4db2fca` 默认列顺序按交底 9.2 调成「日期时间、模型、用户、耗时、费用、查看详情」。本回执提交在本分支，由 lead 合入集成分支。
**证据目录：** `C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/102/`（临时构建 `webroot/dist`、隔离站点脚本 `capture.mjs`、夹具 `seed_fixtures.py`、`measurements.json`、6 张截图；脚本与构建产物不入库）

### 改动文件（均在票面 0.3 归属表内）

| 文件 | 改动 |
| --- | --- |
| `web/src/components/logs/result-kind.ts`（新增） | 三类分类的单一来源：标签、色调、`attemptResultKind` 派生规则（镜像 `api/src/l05_service/log_result.py` 的三个样例常量），以及「未归类」。 |
| `web/src/components/logs/log-status-badge.tsx`（新增） | 状态位组合：状态码 0 显示分类名；状态码非 0 且分类非空时「状态码 + 分类徽章」；空分类显示「未归类」。只用 `StatusBadge`。 |
| `web/src/components/logs/query.ts` | 状态筛选项分两组（响应状态 / 结果分类），首项「全部状态」；新增 `result:` 语法 token 与校验；日志筛选值/默认值/窗口/排序字段常量。 |
| `web/src/components/logs/format.ts` | 删除返回「无状态」的 `statusLabel`，状态文案改由 `LogStatusBadge` 出。 |
| `web/src/components/logs/error-summary.ts` | 失败摘要用分类名（`resultKind`）替代「上游失败」。 |
| `web/src/components/ui/select.tsx` | 加分组能力 `SelectOptionGroup` / `GroupedSelectContent`（不手写下拉）；顺带去掉一处裸值。 |
| `web/src/components/logs/request-attempt-chain.tsx` | 每一跳「状态码 + 分类徽章」，失败跳折叠行直接露出报错原文摘要（展开区给分类依据、错误全文与上游 ID）；链头显示请求级分类。 |
| `web/src/components/logs/log-detail-drawer.tsx` | 状态位复用 `LogStatusBadge`，新增「结果分类」字段，路由链透传分类。 |
| `web/src/components/logs/query-syntax-help.tsx` | 语法帮助补 `result:timeout` / `result:client_abort` / `result:upstream_error` 与「全部错误」口径。 |
| `web/src/pages/logs.tsx` | 列表对齐：URL 状态、筛选标签+清除全部、默认 6 列、日期时间列冻结、分组状态下拉、服务端排序映射、空态按当前条件写；列定义与状态位改造。 |
| `web/src/components/logs/query.test.ts`、`columns.test.ts`、`log-detail-drawer.test.ts`、`result-kind.test.ts`（新增）、`log-status-badge.test.ts`（新增） | 按新行为更新/新增；`log-detail-drawer.test.ts` 因 Radix Sheet 在 node SSR 初始渲染为空，改为源码守卫（见偏离 4）。 |
| `web/scripts/check-ui-foundation.mjs` | 删掉两条只为旧 `SortHeader` 存在的检查；新增「日志结果分类（ADR-053）」检查：SSR 六组合、尝试链每跳分类+原文、`result:` token、全仓库源码不得含旧称、前后端样例常量逐项相等。 |
| `ops/checks/ui_bare_values_baseline.json` | `--update-baseline` 收紧：删 `request-attempt-chain.tsx` 4 处、`ui/select.tsx` 1 处；`logs.tsx` 4→1（保留已登记的 `w-[3px]` 色条）。 |

### 验收项实测（11 项复选框全部勾选；票面共 11 项）

1. **下拉首项与分组**（截图 `02-status-dropdown-light.png`、`06-status-dropdown-dark.png`）：DOM 实测两组 `["响应状态","结果分类"]`，选项顺序 `["全部状态","全部错误","全部成功","2XX 成功","4XX 客户端错误","5XX 服务端错误","超时","客户端断开","上游错误"]`；选择「超时」后 URL 为 `?status=timeout`（前端拼 `result:timeout` 走同一 API 参数，见 `query.test.ts`）。Select 原语新增分组能力，页面无手写下拉。
2. **状态列与尝试链三类**（截图 `01-logs-light.png`、`03-result-filter-timeout-light.png`、`05-logs-dark.png`）：第一屏 5 行依次「超时」「客户端断开」「502 + 上游错误」「未归类」「200 + 超时」；`columns.test.ts` 覆盖 0/204/200/503 各组合，`log-status-badge.test.ts` 遍历状态×分类且断言不出现旧称。
3. **状态码 0 / 非 0 的组合**：同截图；`03` 中筛选「超时」只剩 2 行（`0+timeout` 与 `200+timeout`）；门禁扫描 `web/src` 非测试源码，全仓库无「无状态」「上游失败」。
4. **尝试链每一跳分类名+报错原文**（截图 `04-attempt-chain-drawer-light.png`）：抽屉实测文本含「第 1 轮：504 超时 · … deadline exceeded 0.06s」「结果分类：超时」「错误：deadline exceeded」「上游 ID：upse…」「第 2 轮：200」；`drawerHopErrors=["deadline exceeded"]`。
5. **语法帮助**：打开「查询语法」实测 `syntaxHelpHasResult=true`，摘录 `result:timeout 只看超时的请求（结果分类）`、`result:client_abort …`、`result:upstream_error …`。
6. **默认 6 列**：表头实测 `["日期时间","模型","用户","耗时","费用","查看详情"]`（与交底 9.2 顺序一致）；密钥、词元、输出速度在列设置里（`columns.test.ts` 默认隐藏列行为）。
7. **URL 与冻结**：筛选「超时」→ `/logs?status=timeout`，标签「状态：超时 × 清除全部」；排序 → `?sort=duration_ms.asc` 再点 → `?sort=duration_ms.desc`；页码 → `?sort=duration_ms.desc&page=2`；日期时间表头 computed `position=sticky, left=0px, z-index=11`。
8. **测试/门禁更新**：见上表；两条旧 `SortHeader` 检查删除，新检查接管「无状态」断言并做前后端常量比对。
9. **截图**：`C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/102/` 下 `01-logs-light.png`、`02-status-dropdown-light.png`、`03-result-filter-timeout-light.png`、`04-attempt-chain-drawer-light.png`、`05-logs-dark.png`、`06-status-dropdown-dark.png`；1440×900，Edge，隔离站点（临时 SQLite，API 3894 / web 3895）。
10. **交底 §0.4 四件事**：①分类状态位全部走 `StatusBadge`（抽屉里的「流式」「缓存」「待补价」是描述性标签，不是结果状态，保留 `Badge`）；②本票无手写「保存中…」；③裸值/基线下调见上表；④列表加载错误与首字/耗时查询错误都有「重试」，抽屉详情错误有「重试」，空态给出当前条件与「清除筛选」。
11. **检查**：`npm run typecheck` 通过；`npm run lint` 通过；`npx vitest run` 96 files / 768 tests 全过；`node scripts/check-ui-foundation.mjs` 151/151；`node ops/checks/terminology_audit.mjs --strict` RESULT PASS（error 0 · warn 0）。合并集成分支后上述四项重跑仍全绿。全量门禁（api 测试、ruff、format 等）没验证，由 lead 在集成分支统一跑。

### 负向自证（引入违规 → 失败 → 撤销 → 通过）

合并集成分支后重做，两次都改 `web/src/components/logs/result-kind.ts` 再跑门禁：

| # | 引入的违规 | 失败输出（摘要） | 撤销后 |
| --- | --- | --- | --- |
| 1 | `UNCLASSIFIED_RESULT_LABEL` 由「未归类」改成「无状态」 | `FAIL - 日志结果分类（ADR-053）：…`，`150/151 checks passed` | `151/151` |
| 2 | 删掉 `TIMEOUT_TEXT_MARKERS` 里的 `"timed out"` | 同一条 `FAIL`，`150/151 checks passed`（前后端样例常量比对命中） | `151/151` |

### 偏离与待裁定

1. **「未归类」vs 交底 §9.2 的「-」**：交底写状态码 0 且分类为空显示「-」，维护者在票上裁定显示「未归类」，按维护者做；回执与测试都按「未归类」。
2. **尝试链每跳分类是前端派生**：契约 `LogAttemptOut` 没有 per-attempt 分类字段，前端按后端同款规则从 `status_code/error_type/error_message/outcome` 派生；门禁读取 `api/src/l05_service/log_result.py` 的三个样例常量逐项比对，防前后端漂移。建议后端后续补 per-attempt 字段，前端可改成直接读。
3. **交底 §9.2 说改 `format.ts:15` 的 `statusLabel`**：实际删除了该函数，状态渲染集中到新组件 `LogStatusBadge`，避免两处各拼一套；调用点已全部迁移。
4. **`log-detail-drawer.test.ts` 原来没有「无状态」断言**（与票面描述不符）：Radix Sheet 的 Portal 在 node `renderToStaticMarkup` 初始渲染为 null，无法靠渲染断言，改为读源码守卫（含 `LogStatusBadge`、`resultKind={view.result_kind}`、`resultKindText(view.result_kind)`，且不含旧称）。
5. **默认列顺序**：交底 9.2 与票面枚举为「耗时、费用」，初版沿用旧顺序「费用、耗时」，已按交底改成「日期时间、模型、用户、耗时、费用、查看详情」并更新 `columns.test.ts`。
6. **筛选是「草稿 + 点查询才写 URL」**：沿用票 92 的列表语义，浏览器验收也按「选完点查询」操作；页码/排序/标签本身即时读写 URL。
7. **折叠行报错原文摘要**：为满足「每一跳显示分类名加报错原文」，失败跳折叠行加了一行截断原文（title 全文），展开区仍保留分类依据、错误全文与上游 ID。
8. **「全部错误」的边界**：走既有 `has_error` 口径；浏览器实测 `?status=error` 返回 7 行，除三类外还含「未归类」与请求自身 4xx（演示数据 429）——符合「包含三类」，但若产品要求「只含三类」需后端改口径，本票未改。
9. **旧称残留**：`ops/checks/responsive_matrix.mjs:374` 仍有「上游失败」，属 ops 检查范围（不在票 0.3 归属表），待裁定。

### 没验证

- **全量门禁没验证**（api 测试、ruff、format、仓库级门禁脚本）：按分工由 lead 在集成分支统一跑。
- 只测 Edge/Chromium；Safari、Firefox 没验证。
- 深色主题只做了截图目检，未逐项量对比度。
- 键盘 Tab 顺序、读屏播报没验证。
- 响应式（窄屏/超宽屏）没验证；本票按 1440×900 验收。
- 分类筛选只浏览器验了「超时」；「客户端断开」「上游错误」选项走同一 `result:` 拼装与后端参数，只做单测，未逐个浏览器点选。
- 列设置面板的交互、每页条数切换未在本票浏览器脚本里重测（默认隐藏列行为有单测；每页条数属票 92 公共件）。
