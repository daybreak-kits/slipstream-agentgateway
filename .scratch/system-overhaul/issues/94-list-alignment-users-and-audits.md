# 94: 列表页对齐：用户管理、审计日志

**What to build:** 用户管理的两个页签（用户、角色）与审计日志按票 92 的同一套做；审计日志的视图页签（审计日志、认证失败）写进 URL。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §4.1、§4.4（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 92

**Status:** resolved (2026-12-06)

- [x] 用户页签、角色页签的「新建」在页头右侧并显示当前页签的；`?new=1` 能打开新建
- [x] 审计日志的视图页签写进了 URL；操作者与动作两个筛选有标签、写进了 URL
- [x] 各列表默认露出的列不含操作列最多 6 列、含操作列最多 7 列；回执里列出默认列
- [x] 标识列冻结在最左；筛选标签、清除全部、排序与页码写进了 URL；已有的 `?tab=` 与 `?role=` 保留并并入同一套
- [x] 截图：用户、角色、审计日志、认证失败整页（1440×900，浅色与深色）
- [x] 改到的页面顺手做完交底 0.4 的四件事
- [x] 不加确认框（归票 97）
- [x] 类型检查、lint、单元测试、前端静态检查、全量门禁通过

## 回执（2026-12-06）

### 1. 这一票让用户做完哪件事

1440 宽下，用户管理的两个页签（用户 / 角色）与审计日志按票 92 的同一套对齐：页头右侧是当前页签的「新建用户 / 新建角色」（命令面板用 `?new=1` 可直达）；用户列表的搜索、状态、角色筛选与排序、页码、每页条数都写进 URL，`?role=` 并入同一套筛选键，筛选结果以标签显示在结果上方、可单删可「清除全部」，筛空时空态原样列出当前条件；角色列表（原来是客户端表，筛选/排序/页码不进 URL）改成 URL 状态驱动，标识列冻结在最左；审计日志的视图页签（审计日志 / 认证失败）写进 `?tab=auth`，操作者与动作两个筛选以标签显示并写进 URL，时间列冻结在最左。用户名称、角色标识、审计时间三列横向滚动时始终可见。

浏览器验收里发现并修掉一个真缺陷：带 `q`/`page` 的用户列表链接刷新或转发后会落回默认树视图，筛选与页码参数看起来失效。修法是把视图也写进地址（`view=list`），刷新/转发后回到列表视图并复现筛选。

### 2. 做了什么（按文件列）

工作树 `C:/Users/microsoft/worksapce/webdev/w13-worktrees/t94`，分支 `w13/94`（从集成分支 `92da3ad` 开）。

**`w13(94): 用户 / 角色 / 审计列表对齐规范`**（9 文件，+598/−272）：

- `web/src/pages/users.tsx`：「新建用户 / 新建角色」进 `PageHeader` 右侧，按当前页签只显示一个（权限不足时 `disabled` + `title` 写清缺哪个权限）；`?new=1` 等权限就绪后读一次、从地址删掉，再按当前页签打开对应对话框（无权限只清参数）；两个对话框的 `open` 状态提到页面层，切页签时一起复位，`UsersPanel` / `RolesTab` 改为受控 `createOpen` / `onCreateOpenChange`。
- `web/src/components/users/users-panel.tsx`：列表视图改用 `useListUrlState`（`q` / `status` / `role` / `page` / `pageSize` / `sort`），`?role=` 保留并入筛选键，树视图与列表视图都受它约束；筛选标签（搜索 / 状态 / 角色）用票 92 的 `FilterTags`，筛空空态「当前条件：…」+「清除筛选」；视图本身写进 URL（`view=list`，见 §1 缺陷）；「用户名称」列 `meta: { sticky: "left", width: "13rem" }`；余额不足的 `Badge` 改 `StatusBadge tone="warning"`；工具条里原「新建用户」与「角色：… 清除筛选」按钮删掉（新建进页头、角色筛选进标签）。
- `web/src/pages/roles.tsx`：客户端表改成 URL 状态驱动——全量 `fetchRoles()` 后在页内按 `q` 过滤（标识/名称/描述小写子串）、按可排序列排序（数字列数值比较、字符串 `localeCompare("zh-Hans-CN")`），再按 `offset/pageSize` 切片交给 `DataTable` 的 server 分页渲染（`total` = 过滤后总数）；标识列 `sticky: "left"`、`width: "9rem"`；刷新按钮改 `Button loading={isFetching} loadingLabel="刷新中…"`；权限注册表加载失败行加「重试」按钮（`Button size="sm" loading`）；「新建角色」进页头，抽屉受控。
- `web/src/pages/audits.tsx`：手写的 `role="tablist"` + `Button` 换成统一的 `TabBar`（规范 7.9），视图写 `?tab=auth`（默认审计日志不写参数；无权限深链等权限就绪后从地址清理并回落审计日志）；操作者/动作走 `useListUrlState`，保留票 53「回车或失焦才应用」的草稿交互，结果写 URL 并显示标签；筛选标签行 / 空态当前条件 / 清除筛选；分页 `page` / `pageSize` 进 URL，越界页码回落到最大页；「时间」列 `sticky: "left"`、`width: "12rem"`；页面自建的「清除筛选」按钮删掉（标签行的「清除全部」替代），输入框与提示保留在工具条。
- `web/src/components/audits/auth-failures-panel.tsx`：页码与每页条数改用 `useListUrlState`（默认 50），越界页码回落；补齐四态里的 loading（`loading={query.isPending}`）与错误重试（`onRetry`）；刷新按钮改 `Button loading`；两处 `max-w-[…]` 裸值换 token（`max-w-88` / `max-w-96`，G-01 基线同步下调）；「时间」列 `sticky: "left"`。
- `web/src/pages/audits-filters.ts`：**未改**。票 53 的 `auditFilterTriggers` / `runAuditFilterInteraction` / `auditFilterValues` 原样复用，只是应用结果从局部 state 换成 URL 状态；单测 4 条保持通过。
- 跟实现改的检查/测试：`web/src/pages/list-pages-layout.test.ts` 更新三条旧结构断言（roles 工具条、审计页签改断言 `TabBar` 且不再有手写 `role="tablist"`）并新增「票 94」describe 10 条（页头新建与 `?new=1`、用户/角色/审计 URL 状态、三处冻结列、认证失败四态、用户视图进 URL）；`web/src/components/audits/auth-failures-panel.layout.test.ts` 用 `MemoryRouter` 包起来（URL 状态 hook 需要 Router），SSR 断言改为「分页条照常渲染、页码夹到第 1 页」；`web/scripts/check-ui-foundation.mjs` 里用户列表「默认排序交给服务端」的断言从旧的 `useState<ServerSortState | null>(null)` 改为 `useListUrlState(` + `serverSortParam(sort)`（意图不变，接口换了）；`ops/checks/ui_bare_values_baseline.json` 删掉 auth-failures 面板的 2 处裸值（只减）。

**没有改的**：`CreateUserDialog` / `EditUserDialog` / `RoleDrawer` 等对话框本体归票 95；`web/src/components/data-table.tsx`、`filter-tags.tsx`、`list-url-state.ts`、`use-list-url-state.ts` 归票 92，直接复用，未改一行。

**本次提交 `w13(94): 回执与票面结案（resolved 2026-12-06）`**：本回执、勾选复选框、Status 改 `resolved (2026-12-06)`。

收工前合入集成分支 `w13/ui-spec-alignment` 最新 `65605c3`（merge commit `a6639fb`，无冲突），合后按 §3 全量重跑并通过（含按合并后代码重建、重跑浏览器验收 9/9）。

### 3. 验证了什么（命令与结果）

合入集成分支后全量重跑，日志 `C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/94/final-checks.log`：

| 检查 | 结果 |
|---|---|
| `cd web && npx tsc --noEmit` | exit 0 |
| `cd web && npx eslint src` | exit 0 |
| `cd web && npx vitest run` | exit 0，94 文件 / 751 用例全绿（含合入的票 93 用例） |
| `node scripts/check-ui-foundation.mjs` | exit 0，152/152 |
| `node scripts/check-semantic-dirty.mjs` | exit 0，50/50 |
| `node scripts/check-flow-search.mjs` | exit 0，全部通过 |
| `node scripts/check-dependency-direction.mjs` | exit 0，1/1 |
| `node scripts/check-dashboard-date-guard.mjs` | exit 0，8/8 |
| `node scripts/check-bundle.mjs <临时构建目录>` | PASS：首包 gzip 215.1KB、看板页 br 404.7KB、36 chunks、echarts 独立按需 184.3KB |
| `node ops/checks/terminology_audit.mjs --strict` | PASS：error 0 · warn 0 · 边界 0 · baseline 残留 0 · 资产 10/10 · 负向自证 5/5 |
| `node ops/checks/gate_list_consistency.mjs` | exit 0，1/1 |
| `node ops/checks/route-audit.mjs` | exit 0 |

浏览器验收（隔离站点 `createIsolatedSite`：临时 SQLite、临时端口 3896/3897、构建产物在证据目录，不碰仓库 `web/dist` 与用户实例；`playwright-core` + `channel: "msedge"`，视口 1440×900，浅色/深色各一轮；脚本 `w13-tmp/acceptance-t94.mjs`，**9/9 通过**，report/measurements 见 §4）：

- **默认列**（票面验收第 3 条）：用户 7 列「用户名称 / 登录帐户 / 角色 / 余额 / 密钥数 / 层级 / 操作」；角色 6 列「标识 / 名称 / 类型 / 成员数 / 权限数 / 操作」；审计日志 6 列「时间 / 操作者 / 动作 / 对象 / 详情摘要 / 操作」；认证失败 5 列「时间 / 来源 / 请求 / User-Agent / 失败原因」。都是含操作列的 7 / 6 / 6 / 5，未超上限。
- **标识列冻结**（第 4 条）：用户「用户名称」表头 `position: sticky`、`left: 0px`、`zIndex: 11`，首行单元格同位置（`zIndex: 9`，文本 `Admin`）；角色「标识」表头 / 首行（`admin`）同样是 sticky left 0；审计「时间」表头 / 首行（`2026-12-06 19:35:09`）同样；认证失败「时间」表头 sticky left 0（种子没有认证失败记录，表体只有空态文案）。
- **用户列表 URL 状态**（第 4 条）：输入 `admin` → `?q=admin`（标签「搜索：admin」）；状态下拉选「已删除」→ `?status=deleted`；标签行「清除全部」→ `q`/`status` 都从地址消失、搜索框清空；点「余额」表头 → `sort=balance_micro.asc`；每页行数改 50 → `pageSize=50`；刷新后 `pageSize=50`、`sort`、`view=list` 全部保持且表体有数据行。空态：`?q=no-such-user-xyz&status=deleted` 时显示「当前条件：搜索：no-such-user-xyz；状态：已删除。」+「清除筛选」。
- **用户视图进 URL**（§1 缺陷的修复）：点工具条「列表」→ `?view=list`；直接打开 `/users?view=list&page=2&pageSize=50&sort=balance_micro.desc` 后地址与列表状态都生效。
- **角色列表 URL 状态**（第 4 条）：搜 `cust` → `?q=cust` 且 `?tab=roles` 保留、标签「搜索：cust」；点「成员数」表头 → `sort=member_count.asc`；每页行数改 50 → `pageSize=50`；「清除全部」后 `q` 清掉、`sort=member_count.asc&pageSize=50&tab=roles` 保留（`FilterTags` 只清筛选键，排序/每页条数是视图偏好，见 §6）。
- **`?role=` 与 `?new=1`**（第 1、4 条）：`/users?role=admin` 显示标签「角色：管理用户」并只剩该角色用户；`/users?new=1` 打开「新建用户」对话框且地址里的 `new` 已删；角色页签 `/users?tab=roles` 下点页头「新建角色」打开抽屉。
- **审计视图页签**（第 2 条）：`role="tablist"` 只有 1 个（`aria-label="审计视图"`）、2 个页签；点「认证失败」→ `?tab=auth`，点回「审计日志」→ `tab` 参数删除。
- **审计筛选与分页**（第 2、4 条）：操作者输入 `admin` + 回车 → `?actor=admin`、标签「操作者：admin」，输出行总计 8 条；动作输入 `login` + 回车 → `?action=login`（这两项组合在种子里匹配 0 条，正好验证空态/标签仍在）；每页行数改 25 → `?pageSize=25`；未筛选总计 53 条，点「下一页」→ `?page=2` 且刷新后仍在第 2 页，点「首页」→ `page` 参数删除；「清除全部」→ `actor`/`action` 都从地址消失。审计日志表格没有排序入口（后端 `controlPlane.audits.list` 只收 `actor`/`action`/分页，见 §6）。
- **认证失败面板**（第 4 条）：5 列；刷新按钮可用（`loading` 态文案「刷新中…」）；每页行数改 25 → `?pageSize=25` 且 `?tab=auth` 保留。
- **列设置存储键**：三张表沿用票 92 的 `slipstream.cols.users` / `slipstream.cols.roles` / `slipstream.cols.audits` / `slipstream.cols.auth-failures`（`.v2` 由 DataTable 内部统一追加，未在本票重复实现）。
- **0.4 四件事**：状态类 Badge 已换 `StatusBadge`（用户余额不足）；刷新/提交按钮用 `Button` 的 `loading`/`loadingLabel`、禁用按钮写 `title` 原因；裸值基线只减不加（`ui_bare_values_baseline.json` 删 auth-failures 2 处，G-01 存量 58 处 / 28 文件不变）；异步区域四态：用户/角色/审计列表走 DataTable 的 loading/error/onRetry/空态，认证失败面板补齐 loading + onRetry，角色权限注册表错误行带「重试」。
- **不加确认框**（第 7 条）：本票没有新增任何确认框（删除/停用确认仍是票 97 的范围，未动）。

### 4. 截图与证据路径

共享目录 `C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/94/`（不入库；票面写的 `.scratch/system-overhaul/evidence/` 被 `.gitignore` 忽略，按 lead 指定放这里）：

- 整页 1440×900（第 5 条要求的 8 张）：`users-light.png`、`users-dark.png`、`users-roles-light.png`、`users-roles-dark.png`、`audits-light.png`、`audits-dark.png`、`audits-auth-light.png`、`audits-auth-dark.png`。
- 补充：`users-list-light-filter-tags.png`（用户列表筛选标签与 URL）、`audits-light-filter-tags.png`（操作者标签「操作者：admin」+ 清除全部）。
- 数据与日志：`report.md`、`measurements.json`、`negative-proof.log`、`final-checks.log`；脚本 `w13-tmp/acceptance-t94.mjs`（三块拼装）与 `w13-tmp/negative-t94.mjs`（不入库）。

### 5. 负向自证（引入违规 → 失败；撤销 → 通过；日志 `negative-proof.log`）

- N1 审计页把 `<TabBar` 换回 `<div role="tablist"` → `list-pages-layout.test.ts`「审计页的视图页签（统一 TabBar）」exit 1；撤销 exit 0。
- N2 用户「用户名称」列的 `meta: { sticky: "left", width: "13rem" }` 改成 `{}` → 「用户表标识列冻结在最左」exit 1；撤销 exit 0。
- N3 审计页删掉 `filterTags={…}` → 「审计筛选与页码走 URL 状态」exit 1；撤销 exit 0。
- N4 角色页 `useListUrlState({` 换成页内状态 `useLocalListState({` → 「角色列表：筛选/排序/页码写进 URL」exit 1；撤销 exit 0。
- N5 用户面板 `searchParams.get("view") === "list"` 换成 `false` → 「用户列表：… 走 URL 状态」exit 1；撤销 exit 0。
- N6 `auth-failures-panel.layout.test.ts` 去掉 `MemoryRouter`（URL 状态 hook 失去 Router）→ 该文件 exit 1（渲染抛错）；撤销 exit 0。
- N7 用户面板 `useListUrlState({` 换成 `useLocalListState({` → `check-ui-foundation.mjs` 用户列表契约失败（151/152）；撤销 152/152。

### 6. 与交底不同的地方、待裁定 / 维护者定的事、设计登记

1. **用户树视图的页内搜索仍不进 URL（待裁定）**：树视图用的是 `DataTable` 客户端 `filterPlaceholder`（组件内部 `globalFilter` 状态，没有受控 API），本票不能改 `data-table.tsx`（归票 92），所以 `q` 只属于列表视图，树视图只显示角色标签。要让树视图搜索也进 URL，需要给 `DataTable` 加受控 client 筛选接口（建议另开票，涉及票 92 公共件）。
2. **角色列表从客户端表改成「本地过滤/排序/切片 + DataTable server 分页渲染」**：原实现筛选/排序/页码都在组件内部，无法写进 URL；不动 `data-table.tsx` 的前提下，这是唯一能让三者全进 URL 的做法。排序逻辑在本页实现（数字列数值比较、字符串 `localeCompare("zh-Hans-CN")`），列宽/布局与原来一致；后续若 `DataTable` 提供受控客户端状态，可以回收这段。
3. **用户列表新加 `view=list` 参数（验收发现的缺陷修复）**：不加的话，带 `q`/`page` 的链接刷新/转发会落回默认树视图，参数看起来失效。树视图是默认，所以只在列表视图写参数。
4. **审计视图与认证失败面板共用 `page` / `pageSize` 键**：`useListUrlState` 的参数名固定，两个视图各自由页面夹取越界页码（比如认证失败 `?page=9` 会回落到最大页并删掉参数）；从审计日志切到认证失败时页码按认证失败的总数重新判定，属于预期。
5. **审计日志没有排序入口**：`controlPlane.audits.list` 只收 `actor` / `action` / 分页，后端没有排序参数，所以票面「排序与页码写进 URL」在审计表上只落到页码；排序进 URL 的是用户与角色两张表。等 API 补 `sort` 再加。
6. **「清除全部」只清筛选键**：`FilterTags` 的语义是清筛选条件，`sort` / `pageSize` / `page` 属于视图偏好，实测角色「清除全部」后保留 `sort=member_count.asc&pageSize=50`。如果维护者希望「清除全部」连排序也复位，需要在票 92 的 `clearFilters` 语义里改（影响其它已合入页面）。
7. **`?new=1` 按当前页签决定开哪个**：角色页签且 `roles:write` → 角色抽屉；否则用户页签且 `users:create` → 新建用户；都没有权限时只把 `new` 从地址删掉、不弹窗。这条是验收项「`?new=1` 能打开新建」在双页签页面上的落地口径。
8. **保留 `Badge` 的两处**：角色「内置 / 自定义」是分类、审计抽屉里的操作者是身份，不是状态，继续用 `Badge`；状态类（用户余额不足）才换 `StatusBadge`（票面 0.4）。
9. **交底行号**：按内容找，未发现与交底对不上的条目；本票把 users.tsx / users-panel.tsx 的「新建」从工具条挪到页头后，行号变化较大但结构一致。
10. **设计登记 18.2 要补的**：列表页「视图本身（树 / 列表）」也属于可分享的 URL 状态；「客户端表要 URL 状态」时的临时口径（本地过滤排序切片 + server 分页渲染）——建议登记成票 92 公共件的后续扩展点。

### 7. 没验证

- **没验证**：审计日志的排序（后端无 `sort` 参数，页面没有排序入口）；等 API 支持后补。
- **没验证**：认证失败面板的「有数据正常态」——隔离种子库没有认证失败记录，只覆盖了空态 + loading/error 接线 + URL 状态；表头冻结只在空态骨架上量到。
- **没验证**：角色页签「权限注册表加载失败」的重试按钮实点（种子库权限注册表正常），只有源码级断言与 `loading` 属性核对。
- **没验证**：`?new=1` 的无权限分支（只测了有权限打开对话框；无权限只按源码断言「只清参数不弹窗」）。
- **没验证**：窄屏（<1440）与触屏；只做了 1440×900 的浅/深两轮。
- **没验证**：真实后台数据与基座网关在线时的表现；证据站点是隔离种子库（无基座网关）。
- **没验证**：Windows 全量门禁 `ops/verify.ps1`——由 lead 统一跑；本票跑的是 §3 的前端全量 + 12 条静态/门禁命令。

