# 182: 三套表格的列定义与列显隐口径统一（收敛第一步）

**What to build:** 三套列表表格的列定义形态各不相同（通用表用一套列定义、模型管理表与价目表各用自有形态），列显隐的存储格式也是三样（通用表是页面键加版本后缀直存数组、模型页是无版本后缀的裸数组、价目页是分段 map）。只读核查确认：这两项是收敛路上真正的分歧，其余差异都能用配置或插槽表达。本票只统一这两项口径，三套组件文件都保留，不动 DOM 契约——先把地基抹平，下一票（185）再合并组件。

- 三套组件的列定义收敛成同一套形态（键、标题、单元格渲染、是否可隐藏、是否可排序、排序取值、对齐、冻结、宽度）；通用表内部加一层适配把它转成自己用的列定义，不改页面调用
- 列显隐存储统一成「页面键 + 版本后缀 + 直存数组」一种格式；价目页三段拆成三个页面键
- 旧偏好做一次性迁移：读旧键转新键，不让用户的列显隐设置被重置
- 顺手清掉已经与现状不一致的门禁断言（模型表那条固定布局断言传了组件里并不存在的参数）
- 不动 DOM 契约（表格容器与表体的 data-slot / data-testid）、不动冻结列与吸顶表头、不删任何组件文件

需求口径见 `.scratch/system-overhaul/spec-w16-field-issues-2026-12-14.md` 第 7 块与用户故事 12。
规范条款见 7.7、7.9、19.1、19.3、23.4（只写编号，不复述原文）。
证据（文件与行号快照）见实施交底 `docs/plans/w15-audit-remediation.md` 第 8 节附录的票 182 条。

**裁定（2026-12-15）**：列显隐统一到「页面键 + 版本后缀 + 直存数组」，旧偏好一次性迁移，不重置用户设置。收敛分两步做，本票是第一步。

**Blocked by:** 135、161、162、163、164、176、178、179（同改表格组件与列定义）

**Status:** resolved

- [x] 三套组件的列定义形态一致，页面调用点不用改
- [x] 列显隐存储格式统一，且旧偏好有迁移、不会被重置
- [x] DOM 契约未变，既有门禁与单测全绿
- [x] 留一条检查（check-ui-foundation 的「W16 票182：三套表格的列定义与列显隐存储统一」）
- [x] 门禁：`ops/verify.ps1 --fast` 8 项全 PASS（**只跑了 fast 档**，默认档/全量由 lead 收口）；新增检查在修复前失败、修复后通过（见回执五）
- [x] 截图：不需要（无可见变化，未截图）

## 回执（2026-12-15，w16/t182）

### 一、这一票让维护者做完哪件事
三套列表表格（通用 DataTable、模型表、价目表）的列定义收敛到一套字段，列显隐存储收敛到一套格式，之后的组件合并（票 185）只需要搬 UI、不必再对齐两套语义。顺手清掉了模型表用例里 5 处组件并不存在的 `tabKey` 参数。

### 二、做了什么（按提交）
- `abee3c2` w16(ui): 三套表格的列定义与列显隐口径统一（票 182）
  - `web/src/lib/table-columns.ts`：新增 `TableColumnSpec`（key / label / hideable / sortable / sortValue / sortKey + 对齐、数值、冻结、宽度）与 `TableColumn`（+ header / cell）。
  - `web/src/lib/column-settings.ts`（新增）+ 同名测试：`columnSettingsKey(pageKey) = pageKey + ".v2"`；`readHiddenColumns(pageKey, defaultHidden, legacy?)` 走「新键 → 旧键迁移并回写 → 默认隐藏」，`writeHiddenColumns` 只写新键、直存数组；全程容忍存储不可用（隐私模式）。旧键不删（回滚可读）。
  - `web/src/components/models/table.tsx`：`export type ModelColumn<T> = TableColumn<T>`，改用统一读写。
  - `web/src/components/pricing/table.tsx`：`export type PriceColumn<T> = TableColumn<T>`；页面键改为 `slipstream.cols.pricing.<sectionKey>`（三段各一个），旧 map `slipstream.cols.pricing` 作迁移源。
  - `web/src/components/data-table.tsx`：删本地版本常量与读写函数，改用统一实现；新增 `toTableColumnSpec(def, key, columnLabels)` 把 TanStack 列定义适配成同一套字段，列设置菜单与列显隐只认这套字段。
  - 用例：`web/src/lib/column-settings.test.ts`（8 条）、`web/src/components/pricing/table.test.ts`（2 条，旧 map 分段迁移）、`models/table.test.ts` 加旧键迁移 1 条、`data-table.test.ts` 把「只有旧键时不沿用旧设置」改成迁移语义（票 92 的旧语义与本票裁定冲突）。
- `189a472` w16(gates): 票 182 的列显隐统一进 UI 门禁，清掉模型表用例里的失配参数
  - `web/scripts/check-ui-foundation.mjs`：新增 1 条检查（三套组件必须复用 `lib/table-columns` 与 `lib/column-settings`、不得自己读写 localStorage、价目页不得保留三段共用 map；SSR 断言旧 map 里隐藏的列迁移后仍隐藏并回写新键）；删 5 处 `tabKey: "t"`（ModelsTable 无此 prop），W8 t03 固定布局断言本身保留。

### 三、验证了什么（命令与结果）
工作目录 `.scratch/w16-worktrees/t182`，所有构建/门禁前置 `export TEMP/TMP=<R>/.scratch/tmp/t182`：
- `cd web && npx tsc --noEmit` → exit 0。
- `cd web && npx vitest run src/lib/column-settings.test.ts src/components/data-table.test.ts src/components/models/table.test.ts src/components/pricing/table.test.ts src/components/logs/columns.test.ts src/components/models/models-tabs-layout.test.ts` → 6 文件 / 66 用例全通过。
- `cd web && npx vite build` → 通过（built in 27.14s）。
- `cd web && node scripts/check-ui-foundation.mjs` → 204/204 checks passed（含本票新增那条）。
- `node ops/checks/terminology_audit.mjs --strict` → RESULT PASS（error 0 · warn 0 · baseline 残留 0 · 负向自证 6/6）。
- `ops/verify.ps1 --fast`（提交前快速档，非默认档、非全量）→ 8 项全 PASS：backend-ruff-check、backend-ruff-format、frontend-typecheck、frontend-lint、frontend-test、repo-route-audit、repo-terminology、repo-list-contract。
- `git merge w16/integration` → Already up to date（分支已基于 f67253c）。

### 四、截图路径
无。本票不改任何可见样式与 DOM 契约，按票面不需要截图，也没有截。

### 五、负向自证（成对红绿，一次只破坏一处，跑完即还原，`git status` 干净）
1. **修复前红 / 修复后绿**：把 `web/src/components/pricing/table.tsx` 换回 HEAD 版本再跑门禁 → `FAIL - W16 票182…：src/components/pricing/table.tsx 必须用 lib/column-settings 读写列显隐`，203/204；还原后 → `ok`，204/204。
2. **变异 1（迁移失效）**：把价目页 `readHiddenColumns(columnsPageKey, [], { key: …, section: sectionKey })` 的 legacy 参数去掉 → `FAIL …：旧 map 里隐藏的列迁移后必须仍然隐藏，不能重置成默认全显`，203/204；还原后 204/204。
3. **变异 2（不复用统一实现）**：删掉 `models/table.tsx` 的 `import { readHiddenColumns, writeHiddenColumns } from "@/lib/column-settings"` → `FAIL …：src/components/models/table.tsx 必须用 lib/column-settings 读写列显隐`，198/204（另有 5 条既有检查也依赖该文件，同样转红）；还原后 204/204。
4. 组件级迁移用例的红证据：`web/src/lib/column-settings.test.ts` 首次运行时模块不存在，报 `Cannot find module './column-settings'`（web/src/lib/column-settings.test.ts:3）；`data-table.test.ts` 的迁移用例在旧实现下会读到「旧键被忽略、列照常显示」而失败。

### 六、与规格不同的地方、待维护者定的事、设计登记
**实现选择（供评审）**
1. 统一形态取普通对象 `TableColumn<T>`；模型表与价目表直接用它（`ModelColumn`/`PriceColumn` 保留为别名，页面调用点零改动）；通用表的页面列仍按 TanStack `ColumnDef` 写，由组件内 `toTableColumnSpec` 适配。理由：通用表有 6 个页面 + 3 个面板都传 TanStack 形态，反向往回改属于票 185 的合并工作。
2. 价目页保留 `sectionKey` prop（值仍是 `upstream`/`public`/`cache`），组件内部拼 `slipstream.cols.pricing.<段名>` 作为页面键，页面调用不改。
3. 迁移在原读取路径上懒触发（该页面首次读取时新键缺失才读旧键并回写），不建启动期扫描；旧键保留不删。

**现状记录（2026-12-16 复核：本清单不裁定，只记现状）**
1. 价目页三个页面键的命名：现状是 `slipstream.cols.pricing.upstream|public|cache`（沿用 sectionKey 原值）。是否更贴近页面名（如 `-upstream-prices`），本清单不裁定；相关改动只涉及列键前缀与迁移段值。
2. 迁移触发时机与旧键去留：现状是懒迁移（该页面首次读取时新键缺失才读旧键并回写），旧键永久保留。「迁移成功后删旧键」与「启动时统一迁移」都是未定备选，本清单不裁定。
3. 通用表页面列的形态：现状是页面仍按 TanStack `ColumnDef` 传列，通用表内部用 `toTableColumnSpec` 适配层收敛成同一套字段（票面「不改页面调用」）。是否把 TanStack 形态从 9 个调用点移除，本清单不裁定。

**待我裁定**
1. 版本后缀 `.v2` 未写进 `DESIGN.md` 第 10 节登记（该处口径仍是「key 是 slipstream.cols.<page>」，三套现在都满足）。是否要把「实现上追加版本后缀」写进登记，请定；本票未改 DESIGN.md 以免与并行票冲突。
4. 版本后缀 `.v2` 未写进 `DESIGN.md` 第 10 节登记（该处口径仍是「key 是 slipstream.cols.<page>」，三套现在都满足）。是否要把「实现上追加版本后缀」写进登记，请定；本票未改 DESIGN.md 以免与并行票冲突。

**设计登记**：`DESIGN.md` 第 10 节与第 19 节现有条目无需改动——「凡表必有列设置，key 是 slipstream.cols.<page>」现在三套表格都成立。

### 七、没验证的
- `ops/verify.ps1` 默认档与全量：按分工由 lead 在所有票合并后统一跑，本票只跑 `--fast`（8 项全 PASS）。
- 响应式矩阵 `checks-responsive-matrix`：本票无可见变化，未跑（该门禁需要隔离栈，归属负责人集中执行）。
- 浏览器实测与截图：未做（无可见变化）。
- 未触碰：DOM 契约（表格容器与表体的 data-slot / data-testid）、冻结列与吸顶表头、三套组件文件本身都保留；未改任何页面调用点、未删组件文件、未动其他票的功能。

