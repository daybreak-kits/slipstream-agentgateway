# 92: 列表页公共件与上游渠道列表

**What to build:** 列表页的公共件（已选条件标签、URL 状态、标识列冻结），并在上游渠道列表上完整做一遍，作为列表页的样板：「新建」移到页头右侧；默认露出 7 列；标识列冻结在最左；筛选以标签显示、可单独移除、末尾清除全部；筛选、排序、页码写入 URL。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §4.1、§4.2（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 91（另加样板经维护者过目）

**Status:** resolved (2026-12-06)

- [x] 筛选标签与 URL 状态两个公共件有单测；要登记进设计登记 18.2 的内容写在回执里
- [x] 上游渠道的「新建上游渠道」在页头右侧；带着 `?new=1` 打开时自动进入新建
- [x] 上游渠道默认露出 7 列（规范 6.7：不含操作列最多 6 列，含操作列最多 7 列），密钥数进列设置；列设置的存储键升了一版
- [x] 标识列冻结在最左，横向滚动时与操作列一样始终可见；表头与表体同步
- [x] 已选的筛选以标签显示，能单独移除，末尾有「清除全部」；筛选后为空的空状态列出当前条件
- [x] 筛选、排序、页码、每页条数刷新后不丢（写进了 URL）
- [x] 筛选留在上方工具条（登记的项目取值）
- [x] `list-pages-layout.test.ts` 按新结构更新并加了断言
- [x] 截图：整页、筛选标签行、横向滚动时的冻结列（1440×900，浅色与深色）
- [x] 改到的页面顺手做完交底 0.4 的四件事
- [x] 类型检查、lint、单元测试、前端静态检查、全量门禁通过

## 回执（2026-12-06）

### 1. 这一票让用户做完哪件事

在 1440 宽下，上游渠道列表按规范完整可用：页头右侧是「新建上游渠道」（命令面板用 `?new=1` 可直达新建）；默认只露 7 列（密钥数收进列设置，旧列设置不再生效）；「上游标志」列冻结在最左，横向滚动时像操作列一样始终可见、表头表体同步；搜索与状态筛选以标签显示在结果上方，可单独移除、可「清除全部」，筛空时空态原样列出当前条件；筛选、排序、页码、每页条数都写进 URL，刷新或转发链接不丢。列表公共件（`FilterTags`、URL 状态 hook 与纯函数）供票 93/94 的其它列表页复用。

维护者 2026-12-06 看样板时的批注已落实（实测数字见 §3，截图见 §4）：

- **类型列：150px → 92px**。做法：不再写固定 `8rem`，改成与操作列同一套 max-content 口径（`w-[1%]` + 不换行），列表里的标签改用短名（`shared.API_STYLE_SHORT`：OpenAI / Anthropic / OpenAI Responses），表单与详情仍用全称。批注原话是「按内容宽度」——按全称内容算，min-content 仍被「Anthropic Messages」撑到约 150px，只去掉固定宽度画面不会变；所以「按内容宽度」落实为「短标签 + 内容宽度」。**待维护者裁定**：若列表也要显示全称，类型列会回到约 150px。
- **上游标志列：`width: "13rem"`（208px）min-width + `whitespace-nowrap`**。实测冻结态列宽 212px、默认视图 265px（表宽有富余时按表格分配）；`open-bigmodel-cn` 这类长名单行显示（`nameLines = 1`，行高 52 不折两行）。票 91 基线是 128px 且折两行。

### 2. 做了什么（按提交列）

工作树 `C:/Users/microsoft/worksapce/webdev/w13-worktrees/t92`，分支 `w13/92`。

**4889844 `w13(92): 列表公共件（筛选标签、URL 状态）与上游渠道列表对齐规范`**（14 文件，+988/−128）

新增公共件：

- `web/src/components/ui/filter-tags.tsx`（58 行）：吃 `{ key, label, onRemove }[]`，`role="group" aria-label="已选筛选条件"`；每条标签的移除按钮是独立可聚焦的 24×24 `button`（`aria-label="移除筛选：<label>"`），末尾「清除全部」（Button ghost sm）；空数组不渲染。单测 4 条。
- `web/src/lib/list-url-state.ts`（125 行）：`page` / `pageSize` / `sort` 与页面筛选参数的读写；默认值不写 URL、非法值回落默认、sort 用 `列id.asc|desc`、offset = (page−1)×pageSize；筛选值限定枚举、排序列限定可排序集合。单测 9 条。
- `web/src/lib/use-list-url-state.ts`（97 行）：`setFilter / setFilters / setSort / setPage / setPageSize / clearFilters`，走 `setSearchParams(..., { replace: true })`；筛选、排序、每页条数变化都回第 1 页。单测 4 条。

DataTable（`web/src/components/data-table.tsx`）：新增 `defaultHidden`（默认隐藏列；「恢复默认」也回到这组）与 `filterTags`（标签槽位，摆在工具条下、结果上方）；列设置存储键由组件统一升版为 `slipstream.cols.<page>.v2`，旧键不读，11 个列表传的 `storageKey` 不变；服务端分页切换每页条数时不再补调 `onOffsetChange(0)`（见 §3 修掉的缺陷）。

冻结列（`web/src/lib/table-columns.ts`）：新增 `sticky: "left"`，与既有 `sticky: "right"` 同一套口径（不透明 `--row-bg`、`--z-sticky-column` / `--z-sticky-head`、内侧分割阴影），表头表体同用；`models/table.tsx` 走同一 helper，列定义留给票 93。

上游渠道（`web/src/pages/upstreams.tsx`）：

- 「新建上游渠道」从工具条移到 `PageHeader` 右侧；`?new=1` 进页读一次后从地址去掉并进入新建，刷新/返回不再弹。
- 默认露出 7 列：选择、上游标志、上游别名、类型、模型数、最近探测、操作；`keyCount` 进 `defaultHidden`。
- 「上游标志」是标识列：`sticky: "left"`、`width: "13rem"`、`whitespace-nowrap`；类型列改内容宽度 + 短标签。
- 搜索与状态筛选写 URL（`q`、`status`），`FilterTags` 显示在结果上方；筛空时空态「当前条件：…」+「清除筛选」。
- 分页 `page` / `pageSize`、排序 `sort` 全部走 URL。
- 交底 0.4 四件事：表示状态的 `Badge` 已是 `StatusBadge`（关闭态、探测四态）；操作按钮用 `Button`（含 loading/禁用）；无视觉裸值、无 `[var(--…)]` 直写；错误态由 DataTable 错误态 + `onRetry` 提供「重试」。

检查跟着实现走：`web/scripts/check-ui-foundation.mjs` 里对 `upstreams.tsx` 旧筛选 state 的断言改为 `useListUrlState(` / `serverSortParam(sort)`（意图不变，实现换了接口）；`web/src/components/logs/columns.test.ts` 的列设置 stub 键随升版改 `.v2`（一行）；`web/src/pages/list-pages-layout.test.ts` 按新结构更新并加断言（新建在页头、冻结类名、筛选标签、类型列短标签、默认 7 列）。

**本次提交 `w13(92): 回执与票面结案（resolved 2026-12-06）`**：本回执、勾选复选框、Status 改 `resolved (2026-12-06)`。

收工前合入合集成分支 `w13/ui-spec-alignment` 最新 `61e6265`（merge commit `80419e7`），无冲突；合后按 §3 全量重跑并通过。

### 3. 验证了什么（命令与结果）

合入集成分支后全量重跑，日志 `C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/92/final-checks.log`：

| 检查 | 结果 |
|---|---|
| `cd web && npx tsc --noEmit` | exit 0 |
| `cd web && npx eslint src` | exit 0 |
| `cd web && npx vitest run` | exit 0，93 文件 / 728 用例全绿 |
| `node scripts/check-ui-foundation.mjs` | exit 0，152/152 |
| `node scripts/check-semantic-dirty.mjs` | exit 0，50/50 |
| `node scripts/check-flow-search.mjs` | exit 0，全部通过 |
| `node scripts/check-dependency-direction.mjs` | exit 0，1/1（298 文件、13 行已登记反向引用） |
| `node scripts/check-dashboard-date-guard.mjs` | exit 0，8/8 |
| `node ops/checks/terminology_audit.mjs --strict` | exit 0，error 0 · warn 0 · baseline 残留 0 · 资产 10/10 · 负向自证 5/5 |
| `node ops/checks/gate_list_consistency.mjs` | exit 0，1/1（17 个脚本，1 条已登记差异） |
| `node ops/checks/route-audit.mjs` | exit 0 |
| `node scripts/check-bundle.mjs …/build92` | PASS：首包 gzip 215.1KB、看板页 br 404.6KB、83 chunks、echarts 独立按需 184.3KB |

第一次全量（合入前，基于 `d74dd05`）时 `terminology_audit --strict` 报 error 2 = `docs/DELIVERY.md:71` 两处破折号（来自 w13(t101) 提交 2ba3674，不在本票文件范围）；合入 `61e6265` 后转绿，说明是上游既有问题、已由集成分支修复。

浏览器验收（隔离站点：`createIsolatedSite` 临时 SQLite、临时端口 3906/3907 与 3908/3909、构建产物拷到证据目录，不碰仓库 `web/dist`、不碰用户实例；浏览器 `playwright-core` + `channel: "msedge"`，视口 1440×900，浅色/深色各一轮；数据 `measure.json`、`empty-state.json`、`paging-sort.json`）：

- **默认视图**：表格 `clientWidth = scrollWidth = 1134px`，无横向滚动；7 列宽度 选择 51 / 上游标志 265 / 上游别名 102 / **类型 92** / 模型数 92 / 最近探测 204 / 操作 328；行高 52；`open-bigmodel-cn` 名称单行（`nameLines=1`）。类型列 92px 是内容驱动：筛到只剩 OpenAI 行时该列 78px。
- **冻结列**（另一站点插一条超长别名的真实行，`scrollWidth 1410 > clientWidth 1134`）：滚动前「上游标志」表头 x=313、宽 212；`scrollLeft` 拉到 276 后表头 x=273（贴滚动容器左缘 272），表体同一单元格 x 313→273，表头表体同步；操作列 x=1079、右缘 1407 前后完全不变；类型表头 x 1030→754（正常滚走）；浅色与深色数字一致。
- **筛选标签**：输入 open → `/upstreams?q=open`；选状态「启用」→ `/upstreams?q=open&status=enabled`；标签行文本「搜索：open / 状态：启用 / 清除全部」（`role="group" aria-label="已选筛选条件"`）；刷新后 URL、输入值、标签全部还原；点「清除全部」→ `/upstreams`。
- **筛空空态**：`?q=zzz-no-such-upstream&status=enabled` 时空态文本「当前条件：搜索：zzz-no-such-upstream；状态：启用。换个关键词，或清除筛选条件重试。」+「清除筛选」按钮；点「清除筛选」→ URL 回 `/upstreams`。
- **分页与排序**（种子扩到 34 条）：初始 25 行 / 总计 34 / 第 1 页；点「第 2 页」→ `?page=2`、9 行、页码 2，刷新不丢；每页行数改 50 → `?pageSize=50`、34 行、下拉显示 50，刷新不丢；点「上游标志」表头排序 → `?pageSize=50&sort=name.asc`、首行变 `127-0-0-1-8000`，刷新不丢。
- **列设置存储键**：在列设置里勾回「密钥数」后，`localStorage` 只有 `slipstream.cols.upstreams.v2`（旧键不再读）。
- **`?new=1`**：直接打开 `/upstreams?new=1`，最终 URL 变为 `/upstreams/new`（参数已从地址去掉）。

**浏览器验收发现并修掉一个真缺陷**：每页行数选 50 后 URL 又回默认 25（首轮 `paging-sort.json` 的 `afterPageSize50.url` 是 `/upstreams`、下拉显示 25）。根因：`DataTable` 服务端分页的 `onPageSizeChange` 先调页面的 `onPageSizeChange(size)`、又补调 `onOffsetChange(0)`；第二次写 URL 用的是旧 `pageSize`（25）的闭包值，把刚写入的 50 覆盖掉。修法：去掉补调（现有 server 分页页面——logs、config_revisions、audits、模型/定价页签、用户/密钥、台账抽屉共 11 处——都在自己的 `onPageSizeChange` 里回第 1 页），保留档位没变时直接返回，并留一条会失败的检查（`data-table.test.ts` 读源码断言该块含 `serverPaging.onPageSizeChange(size)` 且不含 `onOffsetChange`；`data-table.test.ts` 16 条通过）。

### 4. 截图路径

共享目录 `C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/92/`（不入库），合并集成分支后重跑，1440×900：

- 整页：`upstreams-light.png`、`upstreams-dark.png`（默认 7 列 + 页头「新建上游渠道」）。
- 筛选标签行：`upstreams-light-filter-tags.png`、`upstreams-dark-filter-tags.png`（工具条 + 「搜索：open / 状态：启用 / 清除全部」）。
- 横向滚动冻结列：`upstreams-{light,dark}-frozen-start.png`（滚动前）、`upstreams-{light,dark}-frozen-scroll.png`（滚到最右；上游标志列贴住左缘、操作列始终在视口内）。
- 空态：`upstreams-light-empty-state.png`；分页/排序：`upstreams-light-paging-sort.png`。
- 数据：`measure.json`（含上面全部量测与行为段）、`empty-state.json`、`paging-sort.json`、`negative-proof.log`、`final-checks.log`。
- 脚本（不入库）：`w13-tmp/tools/shot92.mjs`（两站点：干净 seed + 宽别名行）、`shot92-empty.mjs`、`shot92-paging.mjs`。

### 5. 负向自证（引入违规 → 失败；撤销 → 通过；日志 `negative-proof.log`）

- N1 删掉「上游标志」列的 `sticky: "left"` → `list-pages-layout.test.ts` 冻结断言 exit 1；撤销 exit 0。
- N2 `defaultHidden={["keyCount"]}` 改成 `[]` → 「默认露出 7 列」exit 1；撤销 exit 0。
- N3 `COLUMN_SETTINGS_VERSION` 从 2 改回 1 → `data-table.test.ts`「列设置读取升级后的键」exit 1；撤销 exit 0。
- N4 类型列退回全称标签 → 第一次断言只 `toContain("API_STYLE_SHORT")`，被注释里的同名字符串骗过（exit 0，说明检查太弱）；改为匹配实际实现 `/API_STYLE_SHORT\[row\.original\.api_style\]/` 后 exit 1；撤销 exit 0。
- N5 把 `serverPaging.onOffsetChange(0)` 加回 → 新回归断言 exit 1；撤销 exit 0。

### 6. 与交底不同的地方、待维护者定的事、设计登记要改什么

1. **类型列列表显示短名（待维护者定）**：见 §1。若维护者认为列表也得是全称，把 `upstreams.tsx` 类型列 cell 的 `API_STYLE_SHORT` 回退到 `API_STYLE_LABELS` 即可，列宽随内容回到约 150px；本票倾向短名（类型是分类标签，全称在表单/详情里看）。
2. **DataTable 服务端分页不再补调 `onOffsetChange(0)`**：这是修本票 URL 状态被覆盖的缺陷（§3）。11 处 server 分页调用点逐一核对过，都在自己的 `onPageSizeChange` 里回第 1 页，行为不变；后续新页面若依赖 DataTable 兜底回第 1 页，需要自己在 `onPageSizeChange` 里做。
3. **`web/src/components/logs/columns.test.ts` 改了一行旧键 stub**（`slipstream.cols.logs` → `slipstream.cols.logs.v2`）：列设置升版后旧键不再读，该用例的意图是「被列设置隐藏后不再渲染」，键名随之更新。文件不在票面清单，但不改会红，属升版的必然影响。
4. **`web/scripts/check-ui-foundation.mjs` 更新一处旧断言**：原来断言 `upstreams.tsx` 里有 `useState<ServerSortState | null>(null)` 与 `setServerSort`，本票把排序交给 `useListUrlState` 后改为断言 `useListUrlState(` 与 `serverSortParam(sort)`，检查意图（服务端排序状态由页面持有）不变。
5. **交底 §4.1 第 3 条说 `models/table.tsx` 也要认 `sticky: "left"`**：本票只改了共享 `web/src/lib/table-columns.ts`（helper 已支持），`models/table.tsx` 通过 `tableColumnHeaderClass/CellClass` 自动支持；模型页签的列定义与冻结落在票 93，本票不改该文件。
6. **交底行号**：`upstreams.tsx` 工具条「新建上游渠道」旧位置约 425 行与现状一致；本票把按钮搬到 `PageHeader`（约 417 行起），其余按内容找，未发现对不上的条目。
7. **设计登记 18.2 要写的内容**：
   - `components/ui/filter-tags.tsx` `FilterTags`：列表「已选筛选条件」标签行公共件；props `tags: { key, label, onRemove }[]`、`onClearAll`；每条移除按钮独立可聚焦、24×24、`aria-label="移除筛选：<label>"`；容器 `role="group" aria-label="已选筛选条件"`；空数组不渲染。
   - `lib/list-url-state.ts`：列表 URL 状态纯函数与参数名（`page` / `pageSize` / `sort=列id.asc|desc`，筛选参数由页面给 `filterDefaults` 与枚举取值）；默认值不写 URL、非法值回落默认。
   - `lib/use-list-url-state.ts` `useListUrlState`：页面侧 hook（`setFilter/setFilters/setSort/setPage/setPageSize/clearFilters`，replace 写历史，筛选/排序/每页条数变化回第 1 页）。
   - `components/data-table.tsx`：`defaultHidden`（默认隐藏列，恢复默认回到这组）、`filterTags`（标签槽位在工具条下、结果上方）、列设置存储键统一追加 `.v2` 版本后缀（旧键不读）、服务端分页每页条数由页面 `onPageSizeChange` 负责回第 1 页。
8. **公共件的复用口径**：票 93/94 的列表页若要「标识列冻结」，在列 meta 写 `sticky: "left"` 即可（DataTable 与 models/table 都已认）；类型列这类「分类短标签」口径建议登记成通用做法，避免各页写全称又把列撑宽。

### 7. 没验证

- **没验证**：筛选标签移除按钮的键盘 Tab 走查（只做了单测里的结构/aria/热区类名断言与截图，没有真人键盘走查焦点顺序）。
- **没验证**：触屏与窄屏（<1440）；触控热区不小于 44px 只在源码/规范层面核对，没有实机。
- **没验证**：其它 10 个列表页的改造（票 93/94）以及它们对本票公共件的复用。
- **没验证**：Windows 全量门禁 `ops/verify.ps1` —— 由 lead 统一跑；本票跑的是 §3 的前端全量（类型、lint、全量单测、全部前端静态检查、构建与包预算）。
- **没验证**：真实后台数据与基座网关在线时的配置下发；证据站点是隔离种子库（无基座网关），探测四态、冷却/关闭态只覆盖了关闭态与筛选状态。
- **没验证**：合并进来的其它票成果（dashboard、settings、quick-start、sidebar 等）与本票的交叉回归——除全量单测与静态检查外未逐页看截图。
