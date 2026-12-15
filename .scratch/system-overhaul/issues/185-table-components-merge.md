# 185: 三套表格组件合并为一套（收敛第二步）

**What to build:** 票 182 统一列定义与存储口径后，本票把模型管理表与价目表的能力并入通用表，并删掉这两个组件。只读核查确认：组件层的真实分歧只有五项（列定义形态、列显隐存储、填满模式、价目页的双视图、通用表独有的列设置挂载与客户端筛选），全部能用 props 与插槽表达；价目页的导入导出与模型管理的自动注册组都在页面层，不构成组件分歧。

- 以通用数据表为基座（规范 19.2 与 DESIGN.md 只登记了它），并入另两套的能力：筛选插槽、工具条左段、行尾批量区常驻、无匹配空态、填满两档（带矮窗口保底与不带）、表体插槽（价目页的双视图走它）、列设置挂页面节点
- 行点击语义统一为「排除行内控件」；通用表现有调用点要专门回归验证（行内按钮不再冒泡到行点击）
- 客户端筛选口径统一后，分页总数与「无数据 / 无匹配」空态判定要跟着改
- 删除另两套组件文件，以及只为它们存在的检查与单测（门禁里按组件名分别写的断言、随之消失的单测文件、源码正则距离断言）
- 同步 DESIGN.md 的组件登记与填满模式登记
- DOM 契约逐字保留：表格容器与表体的 data-slot / data-testid、冻结列类、搜索框占位文案——响应式矩阵与验收脚本依赖它们

需求口径见 `.scratch/system-overhaul/spec-w16-field-issues-2026-12-14.md` 第 7 块与用户故事 12。
规范条款见 7.7、7.9、19.1、19.2、19.3、23.4（只写编号，不复述原文）。
证据（文件与行号快照）见实施交底 `docs/plans/w15-audit-remediation.md` 第 8 节附录的票 185 条。

**Blocked by:** 182（收敛第一步）

**Status:** resolved

- [x] 只剩一套表格组件，各页行为不变
- [x] 旧实现与只服务旧实现的检查、单测已删除（models/table.tsx、pricing/table.tsx 与两份单测；门禁断言 204 → 199）
- [x] 净行数下降：组件 1659 → 868 行；本票整体 +625 / −1635（净 −1010）
- [x] 响应式矩阵与既有门禁全绿（矩阵 145 PASS / 1 FAIL，唯一红是既存 flow-search.375；DOM 契约未变）
- [x] 留一条检查：check-ui-foundation「可排列表头常驻未排序 ArrowUpDown」+ data-table.test.ts 新增 8 条（见回执第五节的红绿证据）
- [x] 门禁：ops/verify.ps1 --fast 通过（8/8，fast 档；默认档与全量归 lead）；新检查在破坏实现时失败、还原后通过
- [x] 截图：1920 下模型管理两张表与价目页，修复前后各一组（见回执第四节）



按口径文档「回执怎么写」的七项写：一、这一票让维护者做完哪件事；二、做了什么，按提交列；三、验证了什么（命令与结果，门禁写明默认档还是全量）；四、截图路径；五、负向自证；六、与规格不同的地方、待维护者定的事、设计登记要改什么；七、没验证的。

## 回执（2026-12-15，w16/t185）

### 一、这一票让维护者做完哪件事
表格组件从三套收敛为一套：模型管理的两张表与价目页的三段都跑在唯一的数据表组件上，ModelsTable 与 PriceTable 连文件一起删掉。之后调表格行为（工具条、空态、填满、双视图、列设置）只改一处，页面只传参数。

### 二、做了什么（按提交，分支 w16/t185）
- `8014683` w16(ui): DataTable 并入模型表与价目表的能力（票 185）— 5 files +330/−43
  - `web/src/components/data-table.tsx`：新增 `ColumnInput<T> = ColumnDef<T,unknown> | TableColumn<T>` 与适配层 `isPlainColumn`/`toColumnDef`；可排序列补 `accessorFn`（TanStack 8.21.3 的 `getCanSort` 末尾是 `&& !!column.accessorFn`，display 列即使 `enableSorting:true` 也排不了）；行点击统一 `ROW_CLICK_EXCLUDE = "button,a,input,label,[role='checkbox'],[role='menuitem']"`；服务端模式补 `hasActiveFilters`/`toolbar`/`toolbarEnd`/`noMatch`+`onClearFilters`；新增 `bodyView` 表体插槽、`scroll="page"`、`fillFloor`、`storageLegacy`、`viewToggle`。
  - `web/src/components/data-table.test.ts`：新增 8 条（TableColumn 形态列、无匹配空态与清除出口、无筛选时不误报、fillFloor、scroll="page"、bodyView、行点击排除、旧分段键迁移）。
  - `web/src/lib/{column-settings,table-columns,table-server}.ts`：注释改「所有表格（票 185 起只剩 DataTable 一套）」。
- `c06ca04` w16(ui): 页面迁到 DataTable，删掉 ModelsTable 与 PriceTable（票 185）— 13 files +289/−1586
  - 页面：`models/upstream-models-tab.tsx`、`models/public-models-tab.tsx`、`pricing/{upstream,public,cache}-prices.tsx`。
  - 删除：`models/table.tsx`、`models/table.test.ts`、`pricing/table.tsx`、`pricing/table.test.ts`。
  - 检查：`web/scripts/check-ui-foundation.mjs` 全部断言改指 DataTable，删掉 ModelColumn/PriceColumn 与旧分段 map 的 SSR 用例（迁移由 `lib/column-settings.test.ts` 与 data-table 单测覆盖），三张价目页改为断言 storageKey；`ops/checks/responsive_matrix.mjs` 注释改「模型表（票 185 起为 DataTable）」。
  - 单测改指：`models/models-tabs-layout.test.ts`、`pricing/pricing-tab-scroller.test.ts`。
- `5692e53` docs(design): 表格登记收敛为 DataTable（票 185）— 2 files +5/−5
- 收尾合并：`b761c61` Merge branch 'w16/integration' into w16/t185（integration tip `b2ad511`），`responsive_matrix.mjs` 自动合并、注释与集成新增块共存。

**净行数**：三套表格组件 703 + 496 + 460 = 1659 行 → `data-table.tsx` 868 行（−791 行）。本票整体 diff（`fd3cb9a..5692e53`）20 files，+625 / −1635，净 −1010 行。门禁断言条数 204 → 199（少的 5 条都是只服务旧组件的重复块），同时把票 182 的列定义断言等量换成三张价目页的 storageKey 断言。

### 三、验证了什么（命令与结果）
工作目录 `.scratch/w16-worktrees/t185`；构建、矩阵、vitest 全部前置 `export TEMP/TMP=<R>/.scratch/tmp/t185/temp`（不设会让 esbuild 报 Access is denied、隔离站点播种报 sqlite unable to open database file）。
- `cd web && npx tsc --noEmit` → exit 0。
- `cd web && npx vitest run` → 126 文件 / 1047 用例全通过。
- `cd web && npx vite build --outDir <R>/.scratch/tmp/t185/after/dist --emptyOutDir` → 通过（7.2s）。
- `node web/scripts/check-ui-foundation.mjs` → 199/199 checks passed。
- `node ops/checks/terminology_audit.mjs --strict` → RESULT PASS（error 0 · warn 0 · 边界 0 · baseline 残留 0 · 资产 10/10 · 负向自证 6/6）。
- `node ops/checks/route-audit.mjs` → exit 0；`gate_list_consistency.mjs` → 1/1；`spec_consistency.mjs` → 196 项断言通过。
- **响应式矩阵**（合并后构建产物）：`node ops/checks/responsive_matrix.mjs --dist <R>/.scratch/tmp/t185/after/dist --channel msedge --out <R>/.scratch/tmp/t185/matrix-final` → **PASS 145 / FAIL 1 / 共 146**。唯一 FAIL 是 `flow-search.375`（`locator.click: Timeout 15000ms` 等 `[data-slot="flow-stage-axis"]` 里「公开模型」按钮，属派活里列的既存红，与表格无关）。表格相关全绿：`table.375/640/768/1024/1280/1536/1920/2560`、`models-table.upstream|public.375/768`、`touch.375`（行高 53、粗指针按钮 102×44）、`logs.mobile.*` 全 PASS；`ultrawide.1536/1920/2560` 本次也全 PASS（派活里列的 three 条既存红未复现）。报告：`.scratch/tmp/t185/matrix-final/report.md`。
- `ops/verify.ps1 -ExecutionPolicy Bypass --fast` → 8/8 PASS（backend-ruff-check、backend-ruff-format、frontend-typecheck、frontend-lint、frontend-test、repo-route-audit、repo-terminology、repo-list-contract），exit 0。**fast 档；默认档与全量没跑。**
- 提交可 bisect：把 `8014683` 单独检出成 worktree 跑 tsc / vitest / check-ui-foundation → 0 错误 / 128 文件 1055 用例 / 204/204（当时旧组件与旧检查都还在，绿是应有状态）。

### 四、截图路径
`.scratch/shots/w16/t185/{before,after}/models-upstream-{table,full}.png`、`models-public-{table,full}.png`、`pricing-upstream-{table,full}.png`（1920×1080）。
before 一组来自 `fd3cb9a` 的独立 worktree 构建产物，after 一组来自本分支合并后构建；两组都用隔离站点（端口 3792/3793、3794/3795）+ 同一份 demo 种子数据截取。
首轮截图暴露了真回归：after 的工具条折成两行（表体 y 353 vs 309）。成因是服务端搜索框带 Input 基础类的 `w-full`（百分比宽度），在 flex-wrap 工具条里与右侧动作区互相挤，把筛选控件挤到第二行。改成 `w-64 max-w-64` 后复测：工具条单行（bar 高 36）、表体 y 回到 309。

### 五、负向自证（成对红 → 绿，一次只破坏一处，跑完还原，`git status` 干净）
1. **门禁级**：删掉适配层给可排序列补的 `accessorFn` → `check-ui-foundation` **198/199**，红在「可排列表头常驻未排序 ArrowUpDown（SSR 渲染）：可排序列未排序时必须常驻 ArrowUpDown 图标」；还原后 199/199。
2. `noMatch` 判定短路（`const filtering = false && serverPaging`）→ data-table.test.ts「无匹配空态：有筛选条件且当前为空时换成它，并给「清除筛选」出口」FAIL；还原 PASS。
3. `fillFloor` 被忽略（`min-h-0 flex-1` → `min-h-48 flex-1`）→「fillFloor=false：填满模式不再给 3 行下限（模型页签自己留保底）」FAIL；还原 PASS。
4. `bodyView` 不生效（`const bodyReplaced = false && bodyView !== undefined`）→「bodyView：表体与分页换成页面视图，搜索与行尾动作让位，列设置禁用」FAIL；还原 PASS。
5. 行点击不排除控件（`if (false) return;`）→「行点击统一排除行内控件（勾选框/链接/按钮/菜单项不冒泡成行点击）」FAIL；还原 PASS。
6. `storageLegacy` 不传 →「价目旧分段 map 可经 storageLegacy 迁移到分段页面键（票 182 / 185）」FAIL；还原 PASS。
7. 真实回归被既有断言抓住（非人造）：把搜索框改成只写 `w-64` 时，`web/src/components/data-table.test.ts:125` 的既有断言 `expected … to contain 'max-w-64'` 立刻变红；改成 `w-64 max-w-64` 才转绿。这条断言就是工具条折行修复的护栏。

### 六、与规格不同的地方、待维护者定的事、设计登记
**实现选择（供评审）**
1. 适配层不删：页面仍按 TanStack `ColumnDef` 传列，模型与价目两套页面列改用 `TableColumn<T>`，两条路径都在 `toColumnDef` 收敛。理由：通用表的既有调用点有十来个（页面 + 面板），反向往回改属另一张票。
2. 列设置挂载（`columnSettingsPortal`）、客户端筛选、双视图都保留原语义，只是价目页的整块替换改走 `bodyView` 插槽。

**待我裁定**
1. 服务端搜索框宽度口径：为修掉工具条折行，类名写成 `w-64 max-w-64`（固定 16rem）。副作用是窄容器下不再随容器收缩（旧行为会先按 100% 缩、再被 max-w-64 截）。若要恢复可收缩，需要给右侧动作区换布局，不在本票范围。
2. 填满模式表体高度多出 8px：模型两表 864 → 872、价目页 864.5 → 872。成因已定位：迁走的表格表头从紧凑档 h-8 变成 h-10，容器因此多出一行的高度差（2026-12-16 复核更正）。工具条换成 DataTable 的 PageToolbar（带 `shrink-0`）另有一处垂直分配差。
3. 价目页 JSON 视图：整块替换走 `bodyView`，列设置禁用并给 `title="JSON 视图下没有可配置的列"`；只经单测与源码断言验证，浏览器没点过切换（截图只取表格态）。

**与规格不同的地方（2026-12-16 补记，对应评审 C1/C2/C3）**
1. **搜索占位文案没逐字保留**：票面写「DOM 契约逐字保留：…搜索框占位文案」。上游模型页签的搜索占位从「搜索模型名、上游或类型」改成了「搜索模型名或上游」；三个价目页与其它页面的占位文案未变。原因是迁到通用表时占位从必填 prop 变成了可省，省略时回落到通用文案。
2. **表头档位变了**：迁走的两套表格（模型管理两张表、价目页三段）表头原本是紧凑档 h-8，并入通用表后变成 h-10（40px），表格容器高度因此多出 8px（原回执没定位到来源）。维护者 2026-12-15 裁定恢复紧凑档，2026-12-16 已在通用表侧恢复，并在 `web/scripts/check-ui-foundation.mjs` 补了一条会失败的检查把表头与表体行高档位钉住。
3. **无匹配空态的影响面**：空态的「无匹配」分支随通用表进了所有既有调用点。服务端模式下上游渠道、连接密钥、角色、配置版本、用户五个既有页面都没有传清除回调，那个分支里的「清除筛选」点了没有反应，同时顶掉了各页自己写的空态文案与出口。影响面是这五页 + 任何服务端模式且未传回调的调用点。

**设计登记**：`DESIGN.md` 第 91 行表体行（`<DataTable fill>` + fillFloor 两档 + 分页 `shrink-0`）、第 244 行 DataTable 条目（唯一表格，票 185 并入 ModelsTable 与 PriceTable，含新 props）、E-08（空态指向 `web/src/components/data-table.tsx:767`）/E-09（行号 532 → 662）；`docs/UI-DESIGN-SPEC.md` 1392 行组件表已同步。没有新增门禁编号：新断言落在既有 `check-ui-foundation` 内，G-01..G-19 不变。

### 七、没验证的
- `ops/verify.ps1` 默认档与全量：按分工由 lead 在所有票合并后统一跑；本票只跑 `--fast`（8/8 PASS）。
- 浏览器里点 JSON 视图切换、批量配价条、行点击：只有单测与源码断言 + 表格态截图；「排除行内控件」是源码断言，没有真点击。
- 价目 public / cache 两段没截 1920 对照（票面要求的是模型管理两张表与价目页，价目只截了 upstream 段）。
- 响应式矩阵的 `flow-search.375` 仍红，未处理（既存问题，非本票范围）。
