# 93: 列表页对齐：模型管理、连接密钥

**What to build:** 模型管理的两个页签（公开模型、上游模型）与连接密钥列表按票 92 的同一套做：「新建」移到页头右侧并显示当前页签的；默认露出的列不含操作列最多 6 列、含操作列最多 7 列；标识列冻结；筛选标签与 URL 状态。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §4.1、§4.3（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 92

**Status:** resolved (2026-12-06)

- [x] 公开模型页签、上游模型页签、连接密钥三处的「新建」在页头右侧；`?new=1` 能打开新建
- [x] 三处默认露出的列不含操作列最多 6 列、含操作列最多 7 列，其余进列设置；回执里列出各自的默认列
- [x] 三处的标识列冻结在最左
- [x] 公开模型页签与上游模型页签的列设置存储键分开了（原来共用一个）
- [x] 三处的已选筛选以标签显示、可移除、有「清除全部」；筛选、排序、页码写进了 URL
- [x] `models-tabs-layout.test.ts` 按新结构更新
- [x] 截图：三个列表整页（1440×900，浅色与深色）
- [x] 改到的页面顺手做完交底 0.4 的四件事
- [x] 不加确认框（归票 97）
- [ ] 类型检查、lint、单元测试、前端静态检查、全量门禁通过（前端四项已实测通过；**全量门禁没验证**，由 lead 在集成分支统一跑）

---

## 回执（w13-t93，2026-12-06）

**分支：** `w13/93`（工作树 `C:/Users/microsoft/worksapce/webdev/w13-worktrees/t93`）
**提交：** `d698a25` 实现+测试+验收脚本；`35b496b` 合并 `w13/ui-spec-alignment`（合入时集成分支 HEAD `d64adb9`，无冲突）；本回执提交在本分支，由 lead 合入集成分支。
**证据目录：** `C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/93/`

### 改动文件（均在票面 0.3 归属表内）

| 文件 | 改动 |
| --- | --- |
| `web/src/components/models/table.tsx` | 列设置改与 DataTable 同口径（`storageKey` + 纯数组 + `defaultHidden` + `filterTags` 槽位，去掉 `tabKey`）；修「每页条数」变化时补调 `onOffsetChange(0)` 用旧档位覆盖 URL 的缺陷（与 DataTable 票 92 同一修正同口径） |
| `web/src/components/models/public-models-tab.tsx` | URL 状态 hook、FilterTags、存储键 `slipstream.cols.models.public`、标识列 sticky left、复制失败加「重试」、表头主操作移交页面 |
| `web/src/components/models/upstream-models-tab.tsx` | URL 状态 hook、FilterTags、存储键 `slipstream.cols.models.upstream`、`defaultHidden={["targets"]}`、标识列 sticky left、`newRequest` 信号打开登记抽屉、同步按钮改 `loading`、同步失败加「重试」 |
| `web/src/pages/models.tsx` | 页头唯一主操作按当前页签（公开：新建公开模型；上游：登记上游模型；价目：无）；`?new=1` 读一次后清理参数再分派；无权限不渲染按钮 |
| `web/src/pages/client_keys.tsx` | 「新建密钥」移页头、`?new=1` 打开弹窗、筛选/排序/页码/每页条数进 URL、FilterTags、标识列 sticky left、空态列当前条件 |
| `web/src/components/models/models-tabs-layout.test.ts`、`web/src/components/models/table.test.ts` | 按新结构更新，并新增票 93 契约断言/默认隐藏列行为测试 |
| `web/src/pages/client-keys-list.test.ts`（新增） | 连接密钥列表对齐契约（页头新建、?new=1、URL 状态、标签、冻结列、无重复新建入口） |
| `ops/checks/acceptance/w13_t93_list_alignment.mjs`（新增） | 浏览器验收：隔离站点（API 3915 / web 3916，临时 SQLite），12 项断言 + 6 张截图 |
| `web/scripts/check-ui-foundation.mjs` | 2 条排序断言跟随实现换接口（`useState<ServerSortState \| null>(null)` → `useListUrlState(` + `serverSortParam(sort)`，带票 93 注释，意图不变）；其余断言未动 |

### 验收项实测

1. **页头新建 + ?new=1**（验收脚本 `entry.header-new` / `new.*-param`，PASS）
   - 三页页头按钮右边 `right=1408`（视口 1440，内容区右缘），表格工具条不再有第二个新建按钮（`getByRole(button,name)` 计数=1）。
   - `/models?new=1` → `/models/public/new`，URL 无 `new=1`；再进 `/models` 不再弹。
   - `/models?tab=upstream&new=1` → 抽屉「登记上游模型」打开，URL 保留 `tab=upstream` 且去掉 `new`；Escape 关闭后刷新不再弹。
   - `/client-keys?new=1` → 弹窗「新建连接密钥」打开，URL 清理；刷新不再弹。
   - 截图：`acceptance-post-merge/entry-*.png`、`new-param-*.png`。
2. **默认露出列**（`columns.default` PASS；改前 DOM 表头数来自 `before/measurements.json`）
   - 公开模型（6，含操作列 / 5 不含）：勾选、公开模型、策略、售价（入 / 出）、成员、操作。
   - 上游模型（7，含操作列 / 6 不含）：勾选、模型 / 上游、类型 / 来源、公开状态、价格（入 / 出）、参数、操作；「被引用」默认隐藏（次要计数值，与票 92 隐藏 `keyCount` 同口径）。
   - 连接密钥（5，含操作列 / 4 不含）：名称、密钥、最后使用、创建时间、操作（改前已符合，未加列）。
   - 改前对照：公开 6、上游 8、密钥 5；上游少掉的那列即默认隐藏的「被引用」。
3. **标识列冻结**（`sticky.identifier` PASS，900×800 视口制造横向滚动）
   - 公开 / 上游 / 密钥三张表的名称列 `position=sticky`、`left=0px`；表头 `th` computed `z-index=10`（`--z-sticky`）。
   - 备注：有勾选列时勾选列在最左、名称列 sticky left=0（横向滚动时名称覆盖勾选列），与票 92 上游渠道列表一致。
4. **列设置存储键分开**（`columns.settings-keys` PASS）
   - 公开页签隐藏「成员」后 `localStorage["slipstream.cols.models.public"]="[\"members\"]"`；旧共用键 `slipstream.cols.models` 不再写入。
   - 上游页签「被引用」`aria-checked=false`（defaultHidden 生效），且不出现公开页签的「成员」列——两页签各读各的键。
5. **筛选标签 + URL 状态**（`filters.tags-url` / `filters.upstream-type` / `filters.keys-status` / `sort.page-url` PASS）
   - 公开搜索 `glm` → 标签「搜索：glm」+「清除全部」，URL `?q=glm`；单删后 URL 无 `q`。
   - 上游搜索 + 类型筛 → 两个标签（「搜索：glm」「类型：chat · 对话」），URL `?q=`+`?type=chat`；「清除全部」后两者都清。
   - 密钥状态筛 → 标签「状态：启用」，URL `?status=active`。
   - 公开模型点表头排序 → URL `?sort=name.asc` 且表头 `aria-sort=ascending`；每页条数改 50 → `?pageSize=50`。
   - 空态：密钥搜索无结果 → 「当前条件：搜索：不存在的密钥」+「清除筛选」，清除后恢复。
6. **截图**：`after/`（改后 1440×900 浅/深 6 张 + `measurements.json`），`acceptance-post-merge/`（验收 6 张整页截图 + 过程截图 + `report.md`）。
7. **测试/检查**
   - `npm run typecheck`：通过（tsc --noEmit 无输出）。
   - `npm run lint`：通过（eslint src 无输出）。
   - `npx vitest run`：`Test Files 94 passed (94)` / `Tests 741 passed (741)`。
   - `node scripts/check-ui-foundation.mjs`：`152/152 checks passed`。
   - 验收脚本：`12/12 通过`（见 `acceptance-post-merge/report.md`）。合并集成分支后重跑上述四项 + 验收脚本，同样全绿。

### 负向自证（引入违规 → 失败 → 撤销 → 通过）

| # | 检查 | 引入的违规 | 失败输出（摘要） | 撤销后 |
| --- | --- | --- | --- | --- |
| 1 | `table.test.ts` defaultHidden 行为 | `readHiddenCols(storageKey, defaultHidden)` → `EMPTY_HIDDEN` | FAIL「传 defaultHidden：默认不露出的列不进表头」`Tests 1 failed \| 5 passed` | 通过 |
| 2 | `models-tabs-layout.test.ts` 存储键分开 | 公开页签 storageKey 改回 `slipstream.cols.models` | FAIL「两个模型页签的列设置存储键分开」`1 failed \| 14 passed` | 通过 |
| 3 | 同上，标识列冻结 | 删掉上游 name 列 `sticky: "left"` | FAIL「两个模型页签的标识列冻结在最左」`1 failed \| 14 passed` | 通过 |
| 4 | `client-keys-list.test.ts` ?new=1 | 删 `next.delete("new")` | FAIL「页面认识 ?new=1：读一次后从地址去掉」`1 failed \| 4 passed` | 通过 |
| 5 | 同上，URL 状态 | `useListUrlState({` 换成 `useState({` | FAIL「筛选、排序、页码与每页条数走 URL 状态」`1 failed \| 4 passed` | 通过 |
| 6 | `check-ui-foundation.mjs` 连接密钥排序 | `serverSortParam(sort)` 换成 `undefined` | `FAIL - 连接密钥：…关闭行微灰 + 默认置尾` | 152/152 |
| 7 | **缺陷修复的检查**：验收 `sort.page-url` | 修复前 ModelsTable 在 `onPageSizeChange` 后补调 `onOffsetChange(0)`，旧 pageSize 覆盖新档位 | 首跑 FAIL「每页条数没有进 URL：…/models?sort=name.asc」 | 修正 `table.tsx` 后 PASS `pageSize=50` |

### 交底 §0.4 四件事

1. **Badge → StatusBadge**：本票文件的 `<Badge>` 共 3 处，全是分类标签（公开模型策略、上游 `model_type`、`issued-key-dialog` 模型名），不改；状态语义本来就走 `StatusIcon`（两模型表名旁）与行底色。
2. **手写「保存中…」+ disabled → `Button loading`**：唯一手写处是上游页签「同步 models.dev」（原 `isPending ? "同步中…" : …` + `disabled`），已改为 `loading={syncModelsDev.isPending} loadingLabel="同步中…"`；本票其余文件无手写加载文案。
3. **[var(--…)] 与视觉裸值 → token 类名 / 基线下调**：本票改动未新增裸值；`models/table.tsx` 表头 `z-[var(--z-sticky)]` 沿用仓库既有写法（data-table.tsx、pricing/table.tsx、ui 原语都是 `z-[var(--z-…)]`，Tailwind v4 无 `--z-index-*` 命名空间不生成 `z-sticky`；G-01 口径 [var(--…)] 不算裸值）。`ops/checks/ui_bare_values_baseline.json` 里本票 5 个文件没有条目（只有 member-chip-flow.tsx、upstream-model-drawer.tsx），无需下调。
4. **错误/警示提示带动作**：复制公开名失败 toast 加「重试」（重调复制）；「同步 models.dev 失败」toast 加「重试」（重调 `mutate`）；自动注册组加载失败本就有就地错误 + 重试按钮，不重复吐 toast；`SaveSlowHint` / `ConflictNotice` 保持就地反馈。列表错误态沿用 `error + onRetry` 的「重试」，空态给出「清除筛选/新建」。

### 偏离与待裁定

1. **分页默认档**：三页沿用 `PAGE_SIZE_OPTIONS[0]=25`（后端 contract `ALLOWED_PAGE_SIZES` 首档）；规范 6.7 写「默认 50」。票 92 的上游渠道也是 25，改成 50 属全局口径（hook 默认 + 所有列表页 + 可能的后端契约），不在本票范围 → 待裁定。
2. **上游模型默认隐藏「被引用」**：为满足「含操作列 ≤7」的取舍，理由见上（次要计数值，与票 92 隐藏 `keyCount` 同口径）。若产品认为「被引用」必须常显，需要把 7 列中的另一列（建议「参数」）移入列设置。
3. **标识列与勾选列顺序**：勾选列仍在最左、名称列 sticky left=0（与票 92 上游渠道一致）；未冻结勾选列。
4. **「新建密钥」移页头后**：表格 `toolbarEnd` 为空（只删按钮、保留 `searchGrow` 让搜索框伸展），后续若工具条再放批量动作可直接加。
5. **无权限访问 `?new=1`**：只清理地址参数、不弹窗也不提示（规范 8.2「无权限忽略」）。
6. **DESIGN.md 需要登记（归票 104）**：§1 页面主操作表补「/models 上游模型页签 → 登记上游模型（打开登记抽屉）」；本票未新增其他组件/文案约定。确认清单未新增确认框（归票 97）。
7. **`web/scripts/check-ui-foundation.mjs` 不在 0.3 归属表**：按交底「检查跟着实现走」与票 92 先例（票 92 同样改过该文件），只最小改 2 条排序向量并在注释写明票 93，其余断言未动。

### 没验证

- **全量门禁没验证**（api 测试、ruff、format、仓库级门禁脚本）：按分工由 lead 在集成分支统一跑；本票只跑前端四项 + 浏览器验收。
- 只测 Edge/Chromium；Safari、Firefox 没验证。
- 深色主题只做了截图目检，未逐项量对比度。
- 键盘 Tab 焦点顺序、屏幕阅读器播报没验证。
- 自动注册组（公开模型页签下方）与新筛选条件的联动没在验收脚本内断言（该组逻辑本票未改，只改了主表 noMatch 文案）。
- `?new=1` 在深链带其它参数（如 `?tab=upstream&q=xx&new=1`）时只验证了 `tab` 保留，其余参数组合没验证。
