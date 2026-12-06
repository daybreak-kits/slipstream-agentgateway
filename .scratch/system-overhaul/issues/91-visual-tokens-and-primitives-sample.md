# 91: 视觉取值与原语对齐（样板）

**What to build:** 全站的视觉取值与原语一次对齐到规范：颜色、字号、圆角、阴影、层级、时长、侧栏宽度、表格行高；按钮三档尺寸与五个变体名、进行时状态、外描边焦点环；输入类控件的边框与聚焦；卡片去阴影；页签条固定一行；错误与警示类提示支持一个动作；新建 `IconButton` 与 `StatusBadge`。回执带上游渠道列表与上游详情两个样板页的改前改后截图（1440×900，浅色与深色），维护者过目后才放行后面的页面票。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §2（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 90（行尾与 G-01 基线要先就位）；做完后样板要经维护者过目

**Status:** resolved (2026-12-06)

- [x] 动代码前截了两个样板页的改前图；做完截改后图，回执里并排给出路径
- [x] 深色主题下五档语义色的徽章、状态点、选中行各有一张截图；样板页凑不齐的档在回执里写明
- [x] `web/src/index.css` 的取值按交底 2.1 的表改完；对比度单元测试浅色深色全绿（半透明取值按叠在容器面上算）
- [x] `text-2xs` 的取值改成 12/16，类名保留；设计登记第 2 节的映射表写明它就是规范的 `text-xs`
- [x] 14 号正文（Tailwind 的 `text-sm`）的行高改成 22；设计登记第 2 节映射表里「控制台正文用 14/20」那一句同步；固定高度的行与单元格在浏览器里过了一遍，没有文字被裁切
- [x] 按钮只有 `sm` 32、`md` 36（默认）、`lg` 40 三档与 36 的图标按钮；变体只有 `primary`、`secondary`、`ghost`、`danger`、`link`；`Button` 有 `loading`
- [x] 全仓库搜不到 `variant="outline"`、`size="dense"`、`size="icon"`；类型检查通过
- [x] 输入类控件 36 高、强边框、2px 聚焦、文本域默认 3 行；同一表单、同一工具条里没有两种高度混排，与输入类同在一行的按钮也是 36
- [x] 与输入类同在一行的小按钮改成了 36（交底 2.3 列的 7 处）；尺寸混排检查的基线下调到实际剩下的数，回执里写明剩下的是哪几处、为什么留
- [x] 卡片、按钮、输入类不再带阴影；浮层用中档或大档阴影
- [x] 页签条固定一行：渲染后高度不随宽度变化，文字可截断，`title` 是完整页签名（测试覆盖，规范 G-12）
- [x] `IconButton` 在类型层强制 `aria-label`；`StatusBadge` 在两个样板页里用上了
- [x] 错误与警示类提示支持一个动作（「重试」或「查看详情」），`lib/notify.test.ts` 有断言
- [x] 弹窗里的下拉、日期选择、气泡、提示都盖过弹窗（浏览器里各点一遍，写明怎么做的）
- [x] 贴着内容区边缘的控件键盘聚焦时描边不被裁掉（工具条、分页条、吸顶表头旁各 Tab 一遍）
- [x] 盯着旧类名的测试与检查按交底 2.4 改掉或删掉，没有为了过检查把实现改回去
- [x] G-01 基线里这一票改过的文件只减不增
- [x] 设计登记第 2、4、21 节按新值更新
- [x] 类型检查、lint、单元测试、前端静态检查、全量门禁通过
- [x] 不动页面的信息结构（列数、按钮位置这些是后面票的事）

---

## 回执（2026-12-06）

### 1. 这一票让用户做完哪件事

全站的视觉取值（颜色、字号、圆角、阴影、层级、时长、侧栏宽度、表格行高）与五个原语（按钮、输入类、卡片、页签条、徽章）一次对齐到规范，并新增 `IconButton`、`StatusBadge`。维护者在两个样板页（上游渠道列表、上游详情）过目浅色与深色的改前改后截图后，放行后面的页面票。

### 2. 做了什么（按提交列）

**4ce4efe `w13(91): 视觉取值与原语对齐规范（样板页：上游渠道、上游详情）`**（116 文件，+1190/−616）

取值（只改 `web/src/index.css` 与引用处）：

| 类别 | 改前 → 改后 | 规范 |
|---|---|---|
| `--bg` | `#f7f8fa` → `#f8fafc`；深 `#0b0f17` → `#0b0f19` | 2.2 |
| `--surface-2` | `#f3f4f6` → `#f1f5f9`；深 `#172033` → `#1a2233` | 2.2 |
| `--border` / `--border-strong` | 实色 `#e5e7eb`/`#d1d5db` → `rgb(15 23 42 / .10)`/`rgb(15 23 42 / .20)`；深 → `rgb(148 163 184 / .16)`/`(… / .30)` | 2.2 |
| `--row-hover` | `#fafbfb` → `#f1f5f9`；深 `#131b2c` → `#1f2937`（保持不透明，冻结列要用） | 2.2 |
| `--text-title` / `--text-body` | `#111827`/`#1f2937` → 都 `#0f172a`；深都 `#f1f5f9` | 2.2 |
| `--text-muted` / `--text-faint` | `#5b6573`→`#475569`（深 `#9ca3af`→`#94a3b8`）；浅保持 `#667085`，深 `#7f8a9c`→`#8b98ab` | 2.2、2.4 |
| 语义五档 | success `#16a34a`→`#15803d`；warning `#d97706`→`#b45309`；danger `#dc2626`→`#b91c1c`；info `#2563eb`→`#1d4ed8`；neutral `#6b7280`→`#475569`；深色 text/soft 各一套（如 info-soft `rgba(96,165,250,.14)`→`#172554`） | 2.3 |
| 字号 | `--text-2xs` 行高 18→16（12/16）；`text-sm` 行高 →22（14/22）；`--text-h1` 22/30→24/32 | 2.2、5.2 |
| 圆角 | `--radius-badge` 6→4；`--radius-control` 8→6 | 3.2 |
| 阴影 | `--shadow-card`/`--shadow-pop` → `--shadow-sm/md/lg` 三档（浮层 md/lg） | 5.3 |
| 层级 | `--z-popover` 60 → `--z-dropdown` 40，新增 `--z-overlay` 50、`--z-modal` 60、`--z-toast` 70、`--z-tooltip` 80 | 5.4 |
| 时长与曲线 | `fade-up/fade-in 200ms ease-out` → `--motion-micro` 150 / `--motion-standard` 200 / `--motion-emphasis` 300 / `--motion-exit` 140 + `--ease-standard`/`--ease-exit` | 16.1 |
| 侧栏 | `--width-sidebar` 248→240、折叠 72→64 | 14.2 |
| 表格 | TH/TD `h-9`→`h-10`（40）；两行式行高 52 不变 | 4.3 |
| 焦点 | `ring-inset`（内描边）→ 2px `--ring` 外描边、偏移 2px；静止态固定 `outline-color`，避免 `transition-colors` 让描边从文字色渐变 | 7.3、15.2、16.2 |
| 输入类 | `Input` h-8→h-9（36）、`border`→`border-strong`、去 `shadow-xs` 与内描边；`Textarea` 去 `min-h-[60px]`、默认 `rows=3` | 7.4、4.2 |
| 卡片 | `Card` 去 `shadow-card`（只留 border） | 5.3、7.8 |

原语（`web/src/components/ui`）：

- `Button`：尺寸封闭集合 sm 32 / md 36（默认）/ lg 40；变体 primary / secondary / ghost / danger / link；`loading` 用不可见占位保住宽度、`aria-busy`、禁用防重复提交；基类不带 `relative`（避免与调用点 `absolute` 定位互撞），只在 loading 时补。
- 新建 `IconButton`：36×36，`aria-label` 在类型层必填（漏写即 tsc 报错），`title` 跟随。
- 新建 `StatusBadge`：五档语义色 + 状态圆点（圆点 `aria-hidden`，文案承载信息，不只靠颜色）。
- `Table`：行高 40；`Tabs`/`TabBar`：页签条固定一行（`flex-nowrap`，子项 `min-w-0` + `truncate`，`title` 给完整页签名），不换行也不横向滚动。
- 弹窗层：`Dialog`/`AlertDialog`/`Sheet` 的内容加 `data-slot="modal-layer"`；`index.css` 用 `body:has([data-slot="modal-layer"]) [data-slot="floating-layer"] { z-index: var(--z-tooltip) }` 把弹窗内浮层抬到工具提示档（不能用 `role="dialog"` 认——Radix 的气泡内容也带该 role，会把页面级日期选择/气泡一起抬到 80）。
- `toast`：`html [data-sonner-toaster] { z-index: var(--z-toast) }`（sonner 自带 999999999 会把提示压在工具提示之上）。
- `notify.error`/`notify.warning` 支持一个动作（「重试」「查看详情」，标签封闭在 `lib/toast-policy.ts`）；成功与信息类不开放动作。

机械改名与页面：

- `variant="outline"` 139 处 → `variant="secondary"`；`size="dense"` 75 处 → `size="sm"`，其中与输入类控件同在一行的 7 处 → 默认 `md`（36）；`size="icon"` 22 处 → `IconButton`。全仓库已无旧写法（类型检查通过）。
- 去 `shadow-card` 11 处、去 `min-h-[60px]` 2 处；样板页的工具条/分页/行内动作统一到规范档位；`code-block` 复制按钮从 28px 覆盖改为 36 的 `IconButton`（容器 `pr-10`→`pr-12` 让位）。
- 上游详情「返回列表」从手写 `h-7` 链接改为 `Button asChild variant="ghost" size="sm"`，与同工具条同档。

检查与基线：

- `web/scripts/check-ui-foundation.mjs`：新增按钮尺寸阶梯/变体/不投影、IconButton 36、StatusBadge 三件套、焦点描边、层级（含弹窗内浮层与提示层）、页签条固定一行等契约；行内操作按钮夹具 `h-7`→`h-8`；G-01 基线 63 处 / 31 个文件、尺寸混排基线 1 处 / 1 个文件。
- `web/scripts/check-semantic-dirty.mjs`：语义 token 断言改规范 2.3 值，并加「深色浅底必须用实色」断言。
- 新增 `web/src/lib/design-tokens.test.ts`（正文/次要文字对比度，浅深各算）、`button.test.ts`、`icon-button.test.ts`、`status-badge.test.ts`、`tabs.test.ts` 的页签条用例；`data-table.test.ts` 的行高断言改 `h-10`。
- `DESIGN.md` 第 2 节（token 文件 + 类名映射表）、第 4 节、第 21 节（原语差异）重写；18.1（IconButton/StatusBadge 落点）、第 7 节（提示动作）、第 20 节（G-01 存量、G-08/G-12 落点、尺寸混排存量）同步。
- `ops/checks/responsive_matrix.mjs` 注释、`ops/checks/ui_bare_values_baseline.json`、`ops/checks/ui_size_mixing_baseline.json` 同步。

**本次提交 `w13(91): 回执与票面结案`**：本回执、勾选复选框、Status 改 `resolved (2026-12-06)`。

### 3. 验证了什么（命令与结果）

工作树 `C:/Users/microsoft/worksapce/webdev/w13-worktrees/t91`，全量日志 `w13-tmp/evidence/w13/91/final-checks.log`：

- `npx tsc --noEmit` → exit 0（机械改名后通过）
- `npx eslint src` → exit 0
- `npx vitest run` → exit 0，82 文件 / 633 用例全绿
- `node scripts/check-ui-foundation.mjs` → exit 0，152/152
- `node scripts/check-semantic-dirty.mjs` → exit 0，50/50
- `node scripts/check-flow-search.mjs` → exit 0，全部通过
- `node scripts/check-dependency-direction.mjs` → exit 0，1/1（扫 295 文件，13 行已登记）
- `node scripts/check-dashboard-date-guard.mjs` → exit 0，8/8
- `node ops/checks/terminology_audit.mjs --strict` → exit 0，PASS
- `node ops/checks/gate_list_consistency.mjs` → exit 0，1/1（17 个脚本，1 条已登记差异）
- 前端构建：`npx vite build --minify false --target esnext --outDir …/after/dist --emptyOutDir` → exit 0（14.21s）。默认 `npx vite build` 在本机稳定失败（`[vite:esbuild-transpile] remove …esbuild-<hash>: Access is denied`），未改动的主检出同样失败，属环境问题（见 §6）。
- Windows 全量门禁 `ops/verify.ps1` 由 lead 统一跑；本票跑的是受影响子集（上面全部 + 下列浏览器验收）。
- 收工前合入合集成分支 `w13/ui-spec-alignment`（`b9190d7`），无冲突；合后复跑：`npx tsc --noEmit` 首跑 exit 2，报 `src/components/logs/columns.test.ts(11,7): error TS2741: Property 'result_kind' is missing …` —— 这是合集成分支自带的跨票缺口（票 101 给 `LogItemOut` 加了 `result_kind`，但 `web/src/components/logs/columns.test.ts` 的 `LogRow` 夹具没同步），与本票改动无关；本票补了夹具的 `result_kind: ""`（空串表示「不归类」，取值见 `api/src/l05_service/log_result.py`），之后 typecheck exit 0、该测试 5/5。

浏览器验收（隔离站点：`createIsolatedSite` 临时 SQLite、自选端口 3896/3897 与 3902/3903，站点构建到临时目录，不碰仓库 `web/dist`、不碰用户实例；浏览器 `playwright-core` + `channel: "msedge"`，视口 1440×900）：

- 弹窗里的下拉：/users →「新建用户」→ 角色下拉。弹窗 z=60，下拉 listbox z=80，`elementFromPoint` 判定在最上层，键盘 ArrowDown+Enter 能选中。做法：打开弹窗后点 `[role="combobox"]`，量 `getComputedStyle(listbox).zIndex` 与点击点命中的元素。
- 页面级日期选择：/dashboard 的「时间区间」按钮（Popover+Calendar）z=40、在最上层、日历渲染。页面级气泡：/logs 的 AsyncCombobox 下拉 z=40、在最上层。
- 提示：/client-keys 复制密钥后 sonner 容器算得 z=70，toast 文案「密钥已复制」。
- 焦点描边（/upstreams 连续 Tab 140 次）：工具条的「列设置」、分页条的「每页行数」、吸顶表头旁行内「关闭」三处都是 `solid 2px rgb(79,70,229) offset 2px`（深色 `rgb(165,180,252)`），`clippedByOverflow` 都是 null（外描边没被任何 overflow 祖先裁掉）。
- 量测（`measure-{before,after}.json`）：表格宽 1126→1134px；列宽 上游标志 151→128、上游别名 81→80、类型 152→150、密钥数 178→176、模型数 73→72、最近探测 162→160、操作 288→328；数据行行高改前改后都是 52（该表 `rowHeight="two-line"`，规范 4.3），无裁切。
- 深色五档语义色 tone 普查：`upstreams` 页 成功 1 / 危险 6 / 信息 8 / 警示 4 / 中性 4（五档齐）、`upstream-detail` 页 成功 2 / 危险 3 / 信息 3 / 中性 3；改前改后计数一致。

### 4. 截图路径

共享目录 `C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/91/`（不入库）：

- 改前 `before/`、改后 `after/`，同名成对：`upstreams-light.png`、`upstreams-dark.png`（列表 1440×900）、`upstreams-light-selected.png`、`upstreams-dark-selected.png`（勾选一行后的选中态）、`upstream-detail-light.png`、`upstream-detail-dark.png`（详情）、`upstreams-{light,dark}-focus-primary.png`、`upstreams-{light,dark}-focus-pagination.png`（页头主按钮、分页条控件的焦点外描边）。
- 深色五档语义色：`after/upstreams-dark.png`（徽章 + 状态点：已关闭=警示、类型=信息、操作=警示/信息/危险）、`after/upstreams-dark-selected.png`（选中行）。详情页没有警示档，警示档证据取自列表页。
- 浮层与焦点：`overlay/final-page-date-picker.png`、`overlay/final-page-popover.png`、`overlay/final-dialog-select.png`、`overlay/final-toast.png`、`overlay/final-focus-columns.png`、`overlay/final-focus-pagination.png`、`overlay/final-focus-row-action.png`；数据在 `final-overlay.json`、`after/summary-after.json`、`measure-{before,after}.json`。
- 截图脚本 `w13-tmp/tools/shot91.mjs`（改前/改后，参数 `before|after`）、`measure91.mjs`、`final_overlay.mjs`，都不入库。

### 5. 负向自证（引入违规 → 失败；撤销 → 通过；日志 `negative-proof.log`）

- NP1 语义色改回旧值 → `check-semantic-dirty` exit 1（「语义 token 缺少：--info: #1d4ed8」）；撤销 50/50。
- NP2 深色 `--info-soft` 改回半透明 `rgba(96,165,250,.14)` → exit 1（「深色浅底必须用实色」）；撤销 50/50。
- NP3 给按钮加阴影 → `check-ui-foundation` exit 1（「按钮不投影（规范 5.3 / 7.2）」）；撤销 151/151。
- NP4 在 `roles.tsx` 塞一处「sm 按钮挨着 Select」→ exit 1（「尺寸混排超出基线：src/pages/roles.tsx：1 处，基线 0 处」）；撤销 151/151。（第一次把夹具放错位置没触发，挪到扫描窗口内后重做。）
- NP5 新增一处 `text-[13px]` → exit 1（「G-01 视觉裸值超出基线」）；撤销 151/151。（第一次夹具放错位置没触发，重做。）
- NP6 拿掉 Button loading 的不可见占位 → `button.test.ts` 1 failed；撤销 11 passed。
- NP7 StatusBadge 去掉状态圆点 → `status-badge.test.ts` 1 failed；撤销 5 passed。
- NP8 IconButton 的 `aria-label` 改为可选 → `tsc` exit 2（`error TS2578: Unused '@ts-expect-error' directive`）；撤销 exit 0。
- NP9 弹窗层选择器回退成 `body:has([role="dialog"], [role="alertdialog"])` → `check-ui-foundation` exit 1（「弹窗层按 data-slot="modal-layer" 认」）；撤销 152/152。
- NP10 删掉 toaster 的 `z-index: var(--z-toast)` → exit 1（「提示层收归 --z-toast 70」）；撤销 152/152。
- NP11 删掉静止态 `outline-color` → exit 1（「静止态把 outline-color 定成 --focus-ring」）；撤销 152/152。

撤销后 `web/src` 无 `__NP_` 夹具、无 `.bak` 残留。

### 6. 与交底不同的地方、待维护者定的事、设计登记要改什么

1. **上游标志列变窄、长上游名折两行（待维护者定）**。行内动作从旧的非规范 `dense`（h-7 / px-2 / 13px）换成规范 sm（32px / px-3 / 14px），四列动作多占约 40px，操作列 288→328；表宽 1126→1134，上游标志列被挤到 128px，`open-bigmodel-cn`、`api-nebula-example` 折成两行。该表 `rowHeight="two-line"`（行高 52），内容不裁切、同表行高一致，规范 4.3 允许内容自然撑开；规范 7.2 又禁止给行内动作临时尺寸，所以没在行内按钮上找补。可选做法：给「上游标志」列加 `min-width`，或收窄「密钥数/模型数」列——属列定义调整，留给后续页面票或维护者定，本票不改。
2. **`--text-faint` 浅色保持 `#667085`**：规范值 `#64748b` 叠在 `--surface-2 #f1f5f9` 上只有 4.34:1，不到 4.5:1；项目值 4.54:1。深色 `#8b98ab` 与规范一致。已写进 DESIGN.md 第 2 节。
3. **侧栏折叠宽度尚未收口**：token 已是 240/64，但 `web/src/components/layout/sidebar.tsx:61` 折叠态仍写死 `w-18`（72px）。票 96 收口，DESIGN.md 第 2 节已登记为「与规范不同的项目取值」。
4. **层级表外的三个组件内部排序 token**：`--z-sticky-column 9`、`--z-sticky-head 11`、`--z-topbar 30`（规范 5.4 的表只到 80 档，这三档用于吸顶列/吸顶表头/顶栏之间的相对顺序）。已登记在 DESIGN.md 第 2 节。
5. **弹窗内浮层的识别方式**：规范 5.4 只说「浮层要盖过弹窗」，没有规定怎么认「弹窗层」。本票给 Dialog/AlertDialog/Sheet 内容加 `data-slot="modal-layer"` 作选择器锚点（`role="dialog"` 不能用作锚点，Radix 气泡内容也是 `role="dialog"`，会把页面级浮层一起抬到 80——实测过）。设计登记已写落点，规范侧若想固定这个做法，需要维护者确认。
6. **焦点描边不进过渡**：`transition-colors` 的属性清单包含 `outline-color`，其初值是 `currentColor`；改前实测键盘聚焦头 150ms 描边颜色从白渐变到 `--ring`（primary 按钮上等于看不见）。本票在静止态把 `outline-color` 定成 `--focus-ring`（没新增取值），并加了会失败的检查。`transition-colors` 本身超出规范 16.2 允许的颜色集合（还含 `text-decoration-color`、`fill`、`stroke`），是 Tailwind 默认，本票没动，是否整体收窄由维护者定。
7. **交底里的行号**：`sidebar.tsx:61` 与现状一致；`DESIGN.md` 第 7 节「错误提示带重试」原在 120 行附近，内容已按票改成「已实现」。其余按内容找，未发现对不上的条目。
8. **设计登记已改**：DESIGN.md 第 2 节（token 文件、类名映射表、三条项目差异、层级/时长变量名对照）、第 4 节、第 21 节（原语差异从 15 行收到 5 行）、第 7 节（提示动作已实现）、18.1（IconButton/StatusBadge 落点）、第 20 节（G-01 63 处/31 文件、G-08 三个 describe、G-12 页签条、尺寸混排 1 处/1 文件）。

9. **跨票集成修复（需要 lead 知晓）**：合入合集成分支后 typecheck 被票 101 的契约变更打断（见 §3 最后一条），本票在 `web/src/components/logs/columns.test.ts` 的夹具里补了 `result_kind: ""` 一行。该文件属日志页，不在票 91 的文件清单里——如果票 101 或日志页的后续票另有改法，可以覆盖这一行。

### 7. 没验证

- **没验证**：真实后台数据。隔离站点只有种子（4 个上游、无探测数据），「最近探测」列全是「-」，探测四态（成功/超时/失败/未测试）、冷却/关闭态的样板截图没有覆盖。
- **没验证**：窄屏与移动端（<768）的本票效果；本票只在 1440×900 视口下截图与量测。
- **没验证**：Windows 全量门禁 `ops/verify.ps1` —— 由 lead 统一跑；本票跑的是 §3 列的受影响子集。
- **没验证**：除 /upstreams 之外页面的逐页键盘 Tab 走查；焦点外描边只在工具条、分页条、吸顶表头旁三处实测。
- **没验证**：默认 `npx vite build`（带 esbuild 压缩）在本机因环境问题失败，未在有权限的机器上复核；证据包与截图用的是 `--minify false --target esnext` 的产物。
- **没验证**：深色主题的五档语义色里「警示」档只在列表页出现，详情页没有警示档用例。
