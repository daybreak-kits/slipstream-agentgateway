# 96: 外壳与导航：侧栏、命令面板、页签条、快速上手页

**What to build:** 侧栏宽度改用 token 并去掉宽度动画；全局搜索升级为命令面板，能直接执行「新建」动作；运营设置与用户设置手写的子导航改用页签原语；快速上手页只留一个主按钮。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §6（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 91（另加样板经维护者过目）；命令面板的「动作」一组另等 92、93、94

**Status:** resolved (2026-12-06)

- [x] 侧栏展开 240、收起 64，两档都跟 token 走（`sidebar.tsx` 里写死的 `w-18` 改掉）；`sidebar.tsx` 的 `transition-[width]` 去掉，G-02 检查里这一处存量删掉；`ops/checks/responsive_matrix.mjs` 说明文字里的 248、72 同步
- [x] （第二段：92/93/94 合入后补，见回执第二段）命令面板有「动作」一组：新建上游渠道、公开模型、用户、角色、连接密钥；按权限过滤；回车执行；跳到页面再打开新建的用 `?new=1`
- [x] 运营设置、用户设置的子导航用了 `TabBar`，地址不变；页签条固定一行
- [x] 快速上手页同一时刻只有一个主色按钮
- [x] 侧栏四个分组名是名词、每组不超过 7 项（核对结果写进回执）
- [x] 截图：侧栏展开与收起、命令面板展开、两个设置页的页签条、快速上手页（1440×900，浅色与深色）
- [x] 改到的页面顺手做完交底 0.4 的四件事
- [ ] 类型检查、lint、单元测试、前端静态检查、全量门禁通过（类型检查、lint、单测、前端静态检查已过；全量门禁待 lead 跑 ops/verify.sh）

---

## 回执（2026-12-06）第一段：外壳与导航（命令面板「动作」一组除外）

### 1. 这一票让用户做完哪件事

导航外壳按规范取值与结构收口：侧栏展开 240、收起 64，两档都跟 token 走，换档不再动画宽度；用户设置与运营设置的子导航统一成固定一行的页签条，地址仍是 `/settings/:section` 与 `/ops-settings/:section`；快速上手页同一时刻只有一个主色按钮。命令面板的「动作」一组按 lead 的拆分留到第二段（见第 6 条）。

### 2. 做了什么（按提交列）

**fe55e4f** `w13(96): 侧栏宽度跟 token、设置页签条、快速上手只留一个主按钮（第一段）`（12 个文件）

- 侧栏（规范 6.1、8.2、14.2、16.2）：`web/src/components/layout/sidebar.tsx:61` 折叠态 `w-18` 改成 `w-sidebar-collapsed`；去掉 `transition-[width] duration-200`；BrandLockup、导航与 footer 包进 `key={collapsed ? "collapsed" : "expanded"}` 的容器，换档用 `motion-safe:animate-fade-in`（规范 16.2、16.4）。`web/src/components/layout/app-shell.tsx:46` 注释里的 248、72 改成 240、64；移动抽屉仍由 `w-full` 填满，不影响布局。
- 检查跟着实现走：`web/scripts/check-ui-foundation.mjs:381` 折叠态断言改成显式 `w-sidebar-collapsed`（文案 64px），`:382` 新增禁止 `w-18`；`G02_STOCK` 删掉 sidebar.tsx 的 `transition-[width]` 存量（`:4140` 注释同步，只剩 `model-probe-view.tsx` 一条归票 95）。
- 设置子导航改页签原语（规范 8.2）：`web/src/pages/settings.tsx:356` 的 `SettingsTabs` 与 `web/src/pages/ops_settings.tsx:623` 的 `OpsSettingsTabs`，内部用 `TabBar`（`web/src/components/ui/tabs.tsx`），选中项 `navigate(settingsSectionPath(key))` / `navigate(opsSettingsSectionPath(key))`；路径函数在 `web/src/lib/settings-ia.ts`，地址不变。两处旧手写 `<nav>`、NavLink、图标与 hint 一并删掉（只为旧实现存在的样式不留）。
- 快速上手只留一个主按钮（规范 7.2）：`web/src/pages/quick-start.tsx:125` 的 `OnboardingStepList` 用 `web/src/lib/onboarding.ts` 的 `currentStepKey(steps)` 取第一个未完成步骤，只有 `step.key === primaryKey` 那一步的按钮是主色；页面不再每一步各自按「没完成」抢主色。
- 交底 0.4 的四件事（本票改到的页面）：
  - 状态语义换 `StatusBadge`：`ops_settings.tsx` 的「已修改」、`quick-start.tsx` 每步「已完成 / 未完成」与进度「N/M 已完成」；分类标签（角色、权限、环境 ENV）仍用 `Badge`。
  - 手写「保存中…」换 `Button` 的 `loading`：`settings.tsx` 个人资料保存按钮改成 `loading={saveProfile.isPending} loadingLabel="保存中…"`、`disabled={!dirty}`。
  - 视觉裸值与 G-01 基线：本票文件在 `ops/checks/ui_bare_values_baseline.json` 里只有 `layout/notification-center.tsx`（本票没改），没有 `[var(--…)]` 或视觉裸值需要下调；G-01 仍是 60 处 / 29 个文件，等于基线（只减不增通过）。
  - 错误与警示提示：`ops_settings.tsx` 的「部署运行参数读取失败」一行加「重试」（`settings.refetch()` 经 `onRetrySettings` 传进 `RuntimeSection`）；`settings.tsx` 两处保存失败 toast 带「重试」动作；连接地址、系统参数两节已有就地错误，去掉重复的 `announceSaveFailed`，只留就地错误。
- 命令面板：`web/src/components/global-search.tsx` 本段只加 TODO（`:119`），核对现状已符合规范 8.1 的对象搜索部分（6 组按对象类型分组、⌘K/Ctrl+K 打开、上下选择、回车跳转、Esc 关闭，见第 3 条实测），结构未改。
- 新测试（vitest node 环境，`createElement` + `renderToStaticMarkup` 断言渲染结构）：`web/src/components/layout/sidebar.test.ts`（5 个用例：两档宽度类、不用宽度过渡、含淡入、主导航 aria-label；四个分组名与每组 ≤7）、`web/src/pages/settings-tabs.test.ts`（4 个用例：两个页签条的 aria-label / tablist / 页签数 3 与 4、单行 `flex-nowrap`、恰一个 active、路径函数返回值）、`web/src/pages/quick-start.test.ts`（3 个用例：只有一个主色按钮且落在第一个未完成步骤、全部完成时 0 个、`currentStepKey` 边界）。

**514366a** `Merge branch 'w13/ui-spec-alignment' into w13/96`：合入集成分支 635fcd8，无冲突。

**bc163ee** 同上：收工前再合一次集成分支最新提交 efc8ef8（含票 99），无冲突；合并后把第 3 条的检查全部复跑。

### 3. 验证了什么（命令与结果）

- `cd web && npm run typecheck` → 退出码 0。
- `cd web && npm run lint` → 退出码 0，0 error / 0 warning。
- `cd web && npx vitest run` → 合并 efc8ef8 后 Test Files 90 passed (90)、Tests 694 passed (694)（合并前是 86 / 660，多出来的是票 99 的测试）。
- `cd web && node scripts/check-ui-foundation.mjs`（环境变量 `ESBUILD_BINARY_PATH=C:/Users/microsoft/esbuild-bin/esbuild.exe`、`TEMP=TMP=` 临时目录）→ 152/152 checks passed；G-01 存量 60 处 / 29 个文件 = 基线；G-02 通过（存量只剩 `model-probe-view.tsx` 一处，归票 95）。
- 隔离站点实测（1440×900，Edge，种子管理员 admin/admin，临时 SQLite 与临时端口，不碰 3700/3600/8000）：
  - 侧栏展开宽 240px、收起宽 64px；`aside` 的 computed `transition-duration` 是 0s（没有宽度动画），折叠态版本号文字是 `sr-only`（占位 1px）。
  - 用户设置页签 3 个、运营设置页签 4 个：都是 `role="tablist"`、单行（rows=1）、`flex-wrap: nowrap`、无横向滚动、active 恰 1 个。
  - 命令面板 Ctrl+K 打开 6 组（上游 / 上游模型 / 公开模型 / 连接密钥 / 用户 / 角色，共 58 条），Esc 关闭。
  - 快速上手：新建余额 0 的客户账号（t96-empty），改后主色按钮恰好 1 个（「去创建」）；改前构建（635fcd8）同一账号是 2 个（「去创建」「试一次」）。
- 全量门禁 `ops/verify.sh`：没验证（按分工由 lead 跑，见第 7 条）。

### 4. 截图路径

`C:/Users/microsoft/worksapce/webdev/w13-worktrees/t96/.scratch/system-overhaul/evidence/w13/96/`（在票 96 的集成工作树里，不入库）

- `after/`（w13/96 @514366a，改后）与 `before/`（635fcd8，改前）各 12 张，命名 `<场景>-<light|dark>.png`：`sidebar-expanded`、`sidebar-collapsed`、`command-palette`、`settings-tabs`、`ops-settings-tabs`、`quick-start`。
- 各另 2 张 `quick-start-incomplete-<light|dark>.png`：新建余额 0 客户账号后的快速上手页（改前 2 个主色按钮，改后 1 个）。
- 做法：用 `ops/checks/lib/isolated-site.mjs` 的 `createIsolatedSite` 起隔离站点，站点构建到临时目录再指 `webRoot`（不覆盖仓库里的 `web/dist`）；`playwright-core` `channel: "msedge"`；改前图在 `git checkout 635fcd8` 上构建后拍，拍完回到 `w13/96`。
- 改后截图构建在 514366a（本分支第一次合入集成分支后的状态）；之后又合入 efc8ef8（票 99，只动看板与指标卡）并复跑第 3 条的全部检查，外壳页面不受影响。
- 复现用脚本与实测输出也在该目录：`shoot.mjs`（改前/改后 12 张）、`quick-incomplete.mjs`（余额 0 客户账号两张）、`measure.mjs` 与 `measure.out.json`（侧栏宽度、页签条、命令面板、快速上手主按钮数的实测值）。

### 5. 负向自证（引入违规失败、撤销通过）

- 侧栏折叠态改回 `w-18` → `sidebar.test.ts` 结果「1 failed | 4 passed」；`check-ui-foundation` 输出「FAIL - Sidebar：主导航带 aria-label 与折叠态可读名称 / 折叠态宽度必须走 w-sidebar-collapsed（64px）」。撤销后 5 passed、152/152。
- `settingsSectionPath` 改成返回 `"/settings"` → `settings-tabs.test` 断言 expected `'/settings'` to be `'/settings/profile'` 失败；撤销后通过。
- `SettingsTabs` 临时换回手写 `<nav><a>` → 断言 expected … to contain `'role="tablist"'` 失败；撤销后通过。
- `OnboardingStepList` 的 primary 改成 `{!step.done}` → 断言 expected 3 to be 1 失败；撤销后通过。
- 运行期佐证：改前构建（635fcd8）用余额 0 客户账号，快速上手主色按钮 2 个；改后构建同账号 1 个（第 3 条）。

### 6. 与交底不同的地方、待维护者定的事、设计登记要改什么

- **命令面板「动作」一组未做**：按 lead 的拆分，本段只做不依赖列表线的部分，动作组等 92/93/94 合入后由 lead 通知补（`web/src/components/global-search.tsx:119` 留了 TODO，写明五个动作、权限 `usePermissions().can`、回车执行、跳页用 `?new=1`）。票里对应复选框未勾，**Status 保持 ready-for-agent**，等第二段做完再改 resolved。
- 规范 8.1 还有「跳到页面」这一类；交底 §6.2 只点名「动作」组，本段没有加「跳到页面」组，是否要加请维护者定。
- 设计登记：`DESIGN.md:275` 第 20 节 G-12 行末尾「另有现状不一致只登记：`web/src/pages/ops_settings.tsx` 的子导航是自定义 `<nav>` …没有用统一的页签原语（待对齐）」这条现状已消除，请票 104 从该行删掉这段登记（G-12 主体与断言不动）。
- `web/src/index.css:22` 的注释仍写「收起态组件在票 96 之前仍用 w-18(72)，是中间状态」；这个文件归票 91，本票没动，请维护者或 104 改掉（现在已不是中间状态）。
- `ops/checks/responsive_matrix.mjs` 的侧栏宽度说明文字核对：第 1913 行已是「桌面侧栏常驻且 240↔64 折叠正常」，全文没有 248、72，无需改（本票未改此文件；票 104 还会继续改它）。
- ENV 徽标仍是 `Badge`：它是环境分类标签，不是状态语义，按 0.4 的分工保留。
- 侧栏换档的做法：规范 16.2 禁止动画宽度，改成内容重挂 + `motion-safe:animate-fade-in`（规范 16.4 下不播）；不做 transform 位移，避免图标栏与文字同时跳位。
- 侧栏分组核对（规范 8.2）：`web/src/routes.ts:115` 四个分组名「常规 / 配置 / 工具 / 系统」都是名词，管理员视角每组项数 3 / 2 / 1 / 5（合计 11 项），每组 ≤7；没有需要改的，未改 navigation。

### 7. 没验证的

- 全量门禁 `ops/verify.sh`：没验证（lead 跑）。
- 夜间浏览器审计（`responsive_matrix.mjs`、`interaction_audit.mjs`、`acceptance_browser.mjs` 整套）：没验证；只做了隔离站点的手工实测与截图。
- 命令面板「动作」一组：没做、没验证（第二段）。
- <lg 移动抽屉与侧栏折叠态的组合：没拍截图（收起态截图只在 1440 宽桌面验证）。
- 深色主题只目视截图，没有另跑对比度断言（由 G-08 的前端静态检查兜底）。


## 回执（2026-12-06）第二段：命令面板「动作」一组

### 1. 这一票让用户做完哪件事

按 ⌘K / Ctrl+K（或点页头「搜索」）打开命令面板后，第一组就是「动作」：新建上游渠道、新建公开模型、登记上游模型、新建用户、新建角色、新建密钥。输入名字或用 ↑↓ 选中后回车，直接落到对应页面的新建入口（页面上的新建对话框/抽屉随深链自动打开），不用先找页面再点按钮。没有对应权限的角色看不到那些动作、也不会因此看到权限报错。

### 2. 做了什么（按提交列）

**2d84b65** `w13(96): 命令面板补「动作」组并按权限门控对象搜索（第二段）`（3 个文件）

- 新增 `web/src/lib/command-palette.ts`（纯函数放 lib，避开 react-refresh/only-export-components）：`PALETTE_ACTIONS` 六条动作（id、label、右侧类型标注 detail、深链 path、keywords、所需 permissions），`paletteActions(can)` 按 `usePermissions().can` 全量具备才投影，`composePaletteGroups(query, can, objectGroups)` 把「动作」组排在最前再拼六个对象组并统一过滤；`filterHits` 同时匹配 label 与 keywords（否则「新建上游渠道」整串搜不到、回车前选不中）。
- `web/src/components/global-search.tsx`：删掉第一段留的 TODO（原 `:119`）；分组改用 `composePaletteGroups`；新增并导出 `PaletteGroupList`（非空组才渲染标题，空组不出现，规范 7.10）；命令面板描述与输入框占位补「或执行动作」。
- 六个动作的深链（都走 92/93/94 已落地的页头新建入口与 `?new=1` 分派，本票不重写新建流程）：
  - 新建上游渠道 → `/upstreams?new=1` → `/upstreams/new`；权限 `upstreams:read` + `upstreams:write`。
  - 新建公开模型 → `/models?new=1` → `/models/public/new`；权限 `public_models:read` + `public_models:write` + `upstream_models:read`。
  - 登记上游模型 → `/models?tab=upstream&new=1` → 上游模型页签 + 登记抽屉；权限 `public_models:read` + `upstream_models:write`。
  - 新建用户 → `/users?new=1` → 用户页签 + 新建用户对话框；权限 `users:read` + `users:create`。
  - 新建角色 → `/users?tab=roles&new=1` → 角色页签 + 新建角色对话框；权限 `users:read` + `roles:read` + `roles:write`（角色页签本身按 roles:read 显隐）。
  - 新建密钥 → `/client-keys?new=1` → 新建密钥对话框；权限 `apikeys:read` + `apikeys:write`。票面写「新建连接密钥」，实现用与页面入口一致的「新建密钥」，见第 6 条。
- 顺带修了一个实测才暴露的权限缺陷（规范 7.10）：六个对象搜索 query 原来只有前四个不按读权限门控，分销商/客户一打开命令面板就整片「加载失败：缺少权限 upstreams:read」，动作组也一起看不到。现在六类对象 query 和对象组都按各自的读权限门控（`upstreams:read` / `upstream_models:read` / `public_models:read` / `apikeys:read` / `users:read` / `roles:read`），无权限不发请求、不渲染分组，loading/failed 只统计启用中的 query；同时保留缓存数据按权限置空，避免串台。
- 新测试 `web/src/components/global-search.test.ts`（13 个用例，node SSR）：权限齐全时六条动作及顺序、无权限时动作组为空且 HTML 不含「动作」、六个动作各自的权限过滤（含公开模型要 `upstream_models:read`、角色要 `roles:read` + `roles:write`）、六条深链全等且都以 `?new=1`/`&new=1` 结尾、`filterHits` 的整串与大小写匹配、组装后「动作」在首组、空组不渲染标题、query 同时过滤动作与对象、类型标注文案。

**合并**：开工时 `git merge w13/ui-spec-alignment` 快进到 e539900；收工前再合一次最新 b00e006（含票 102 对 `web/scripts/check-ui-foundation.mjs` 与日志页的改动），无冲突，合并后复跑第 3 条全部检查。

### 3. 验证了什么（命令与结果）

- `cd web && npm run typecheck` → 退出码 0。
- `cd web && npm run lint` → 退出码 0，0 error / 0 warning。
- `cd web && npx vitest run` → Test Files 97 passed (97)、Tests 791 passed (791)（合并 b00e006 后）。
- `cd web && npx prettier --check` 三个改动文件 → 通过。
- `cd web && node scripts/check-ui-foundation.mjs`（`ESBUILD_BINARY_PATH`、`TEMP=TMP` 临时目录）→ 151/151 checks passed（票 102 改过此脚本，基线数字随之变化；G-01 存量与尺寸混排均等于基线，G-02 通过）。
- 隔离站点实测（1440×900 Edge，种子管理员 admin/admin + 自带 lisi=分销商、wangwu=客户，临时 SQLite 与端口 39171/39172，不碰 3700/3600/8000；脚本与输出见第 4 条）：
  - 管理员 Ctrl+K：7 个分组标题 [动作, 上游, 上游模型, 公开模型, 连接密钥, 用户, 角色]，共 64 条；动作组 6 条，右侧显示类型标注；footer「共 64 条 · ↑↓ 选择 · 回车跳转 · Esc 关闭」。
  - 搜「glm」：动作组被过滤掉，只剩 [上游模型, 公开模型] 共 12 条，不出现「正在加载」「没有匹配的结果」（对上 `ops/checks/acceptance_browser.mjs` 的 `shell.command-palette` 断言）。
  - 六条动作逐条 fill 动作名后回车：新建上游渠道 → `/upstreams/new`；新建公开模型 → `/models/public/new`；登记上游模型 → `/models?tab=upstream` 且登记抽屉可见；新建用户 → `/users` 且对话框可见；新建角色 → `/users?tab=roles` 且对话框可见；新建密钥 → `/client-keys` 且对话框可见。
  - 权限过滤（真实账号）：lisi 动作组 [新建用户, 新建密钥]，分组 [动作, 公开模型, 连接密钥, 用户]；wangwu 动作组 [新建密钥]，分组 [动作, 公开模型, 连接密钥]；两者都不再出现「加载失败：缺少权限 upstreams:read」。
  - Esc 关闭对话框；命令面板深色与浅色都截图目视（动作组第一组、类型标注、footer 正常）。
- 全量门禁 `ops/verify.sh`：没验证（按分工由 lead 跑）。

### 4. 截图路径

`C:/Users/microsoft/worksapce/webdev/w13-worktrees/t96/.scratch/system-overhaul/evidence/w13/96/actions/`（不入库）

- `command-palette-actions-light.png`、`command-palette-actions-dark.png`：管理员打开命令面板，「动作」组在首组、6 条带类型标注。
- `command-palette-actions-lisi-light.png`、`command-palette-actions-wangwu-light.png`：分销商/客户视角的权限过滤结果。
- `action-新建密钥-light.png`、`action-新建用户-light.png`、`action-新建角色-light.png`、`action-登记上游模型-light.png`：回车执行后落到的页面/对话框（新建上游渠道与新建公开模型的深链在实测输出里校验，没有另拍截图）。
- `actions-check.mjs` 与 `actions-check.out.json`：复现脚本与实测输出；站点 dist 构建在 `C:/Users/microsoft/worksapce/webdev/w13-tmp/t96-shots/second/dist`。

### 5. 负向自证（引入违规失败、撤销通过）

- `paletteActions` 去掉 permissions 过滤（直接 map 全部）→ `global-search.test` 7 failed（无权限/上游/公开模型/登记上游模型/角色/密钥/无权限组装各用例）；撤销后 13 passed。
- 新建上游渠道的 path 改成 `/upstreams`（漏 `?new=1`）→ 深链用例 1 failed；撤销后通过。
- `composePaletteGroups` 去掉动作组前缀（只返回对象组）→ 3 failed（首组是动作/无权限为空/query 过滤）；撤销后通过。
- 运行期佐证：修复权限门控前，分销商 lisi 打开命令面板整片「加载失败：缺少权限 upstreams:read」（见实测脚本首次失败输出）；门控后动作组与对象组都正常渲染。

### 6. 与交底不同的地方、待维护者定的事、设计登记要改什么

- **动作条数 6 条 vs 票面 5 条**：票面与交底 §6.2 列的是五个动作（新建上游渠道、公开模型、用户、角色、连接密钥）；lead 要求「用 92/93/94 已落地的各列表页页头新建入口」而模型管理有公开模型、上游模型两个页签各一个新建入口，故多实现一条「登记上游模型」。若维护者坚持五条，删 `PALETTE_ACTIONS` 里 `action-register-upstream-model` 一条及其测试即可。
- **文案差异**：票面写「新建连接密钥」，页面入口与动作都用「新建密钥」以保持一致；是否需要统一改叫「新建连接密钥」请维护者定（改名要同时改页面按钮与检查/测试）。
- 规范 8.1 还有「跳到页面」这一类；交底 §6.2 只点名「动作」组，本段**没有加「跳到页面」组**，是否要加请维护者定。
- 设计登记：`DESIGN.md:275` 第 20 节 G-12 行末尾「另有现状不一致只登记：`web/src/pages/ops_settings.tsx` 的子导航是自定义 `<nav>` …没有用统一的页签原语（待对齐）」这条现状已在第一段消除，请票 104 从该行删掉这段登记（G-12 主体与断言不动）；本票按分工没有改 `DESIGN.md`。
- `web/src/index.css:22` 的注释仍写「收起态组件在票 96 之前仍用 w-18(72)，是中间状态」；该文件归票 91，本票没动，请维护者或票 104 改掉（现在已不是中间状态）。
- 同样过期的还有 `DESIGN.md:300` 的 8.2 行：仍写「运营设置、用户设置的子导航仍是手写 `<nav className="flex gap-1 overflow-x-auto border-b border-border">`（`web/src/pages/ops_settings.tsx`），没有用 `TabBar`」；第一段已把两处换成 `TabBar`，请票 104 一并改掉（本票按分工没改 `DESIGN.md`）。
- 对象搜索按权限门控是顺带修的权限缺陷（规范 7.10）：票面只要求动作用权限过滤，但原来对象 query 在分销商/客户下会 403 把整个面板打成加载失败、动作组也不可见，因此一并门控；行为变化是低权限角色现在能正常用命令面板搜自己有权看的对象。
- ENV 徽标、设置页分类标签仍是 `Badge`（分类语义），沿用第一段说明。

### 7. 没验证的

- 全量门禁 `ops/verify.sh`：没验证（lead 跑；本分支只跑了前端四项检查）。
- 夜间浏览器审计整套（`acceptance_browser.mjs`、`interaction_audit.mjs`、`responsive_matrix.mjs`）：没验证；只做了隔离站点的手工实测与截图。命令面板相关的既有断言（acceptance 的 `shell.command-palette`、interaction_audit 的选中结果后关闭）已按页面行为人工核对，未整包运行。
- 新建上游渠道、新建公开模型两条动作只校验了落地 URL 与页面标题，没拍截图；六条动作的前端表单本身由 92/93/94 的票验收，本票不重复验证。
- 深色主题只对命令面板截图目视，动作落地页与权限视角只有浅色截图；对比度与主题断言由前端静态检查（G-08 等）兜底，没有另跑。

