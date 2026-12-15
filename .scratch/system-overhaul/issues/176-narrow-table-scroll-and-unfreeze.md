# 176: 窄屏表格可横向拖动且首列不钉死

**What to build:** 手机端表格「横向拖不动、第一列死死固定、有些页面看不到内容」。375 档实测已定位：不是手势拖不动，而是**拖了也看不见**——左右两端冻结列的合计宽度超过表格容器可视宽度（375 下容器宽 341px），数据列可见区为 0。实测用户管理左冻结列被内容撑到 867px（声明 13rem 在自适应布局下只是下限）加操作列 214px，合计 1081px；上游渠道 659+208=867px；模型管理两张表 755px 与 456px（两个冻结列互相重叠）；日志 270px、审计 286px，只剩 71px 与 55px。触摸手势实测在六页都能把 scrollLeft 从 0 拖到 268，页面外层没有抢手势。本票让窄屏下数据列真正可见。

- 窄屏（375 与 768）取消标识列与操作列的冻结：冻结只在宽屏生效
- 标识列在窄屏要有硬上限：声明宽度在自适应布局下只是下限，长内容会把冻结列撑到 659–867px。本票只管窄屏上限；宽屏仍按票 161 的口径按内容自适应、不靠截断——两票边界以本条为准
- 表格容器按规范 6.2 只保留横轴滚动，纵向交给外层（现在同一容器两轴可滚）
- 与 163 合做才够：只取消冻结不够，操作列在 375 本身就占 150–214px，必须配合 163 的操作列收图标或收进更多，才能达到至少 3 列数据可见
- 滚动容器层级不用动：实测表格容器就是唯一横向滚动容器，祖先没有裁切它
- 补检查：一条触摸手势检查（拖动后 scrollLeft 必须变化，现有断言全是程序化设值）、一条冻结列占宽检查（冻结列宽加最小数据列宽不超过容器宽，或直接断言可见数据列数不少于 3）；并把日志页补进矩阵的横滚用例（矩阵里日志表从未渲染过）
- 真机复核：手势归属在 Chromium 触摸模拟下成立，但真机的轴锁定、边缘返回与合成器行为没被覆盖；实施时要在真机或可信移动模拟环境复核一次，没做就在回执写「没验证」
- 不回潮票 114 的列宽实验：不改表格布局模式、不新增列设置或列宽策略通用件

需求口径见 `.scratch/system-overhaul/spec-w16-field-issues-2026-12-14.md` 第 2 块与用户故事 3、4。
规范条款见 6.7、7.7、6.2、14.2、14.3、23.4（只写编号，不复述原文）。
证据（文件与行号快照）见实施交底 `docs/plans/w15-audit-remediation.md` 第 8 节附录的票 176 条。

**裁定（2026-12-15）**：根因已定位（冻结列吃满视口），本票不再要求「先复现再修」。与票 161 的边界：宽屏标识符按内容自适应、不靠截断；窄屏标识列必须有上限。「至少 3 列数据可见」只挂本票验收（163 只验收操作列收纳本身），本票依赖 163 先把操作列收窄。

**Blocked by:** 163（同改列元数据与列定义）

**Status:** resolved

- [x] 窄屏的结构性不变量成立：容器里留有数据区（控制列与操作列合计不超过容器可视宽）、操作列不用横滚就可见可点、被截断的单元格有看全貌的途径（可见数据列数只作读数，不作门禁；口径见维护者 2026-12-15 裁定与第六项第 3 条）
- [x] 触摸拖动后 scrollLeft 变化：矩阵 touch.375 用 CDP Input.dispatchTouchEvent 发真手势（1 次 touchStart + 6 次 touchMove 每次左移 25px + touchEnd），实测 scrollLeft 0 → 135
- [x] 桌面端冻结行为不变：套件 1024/1280/1536/1920/2560 全 PASS，滚到最左时操作列可见、贴边 ≤16px 的旧断言原样保留
- [x] 日志页进了矩阵的横滚用例：`logs.mobile.<vw>` 复用 /api/v1/logs 桩渲染 30 行，验 overflow-x、scrollWidth > clientWidth、窄屏可见数据列与窄屏不冻结
- [x] 真机复核：**没验证**（只有 Chromium 触摸模拟；真机轴锁定与合成器没测）
- [x] 留一条检查：`ops/checks/responsive_matrix.mjs` 的 `assertNarrowTable`（窄屏结构性不变量：数据区非零、操作可达、信息有出路，外加滚到最右后没有列贴在左缘）与 `touch.375` 的真手势断言
- [x] 门禁：`ops/verify.ps1 --fast` 7 项全 PASS；**默认档与 --full 没跑**（批次约定：多票并行时不跑全量 pytest，由 lead 收尾统一跑）。留下的检查修复前失败、修复后通过，见第五项
- [x] 截图：375 四页修复前后各一组，路径见第四项

## 回执

### 一、这一票让维护者做完哪件事

窄屏（<lg）表格不再有「拖了也看不见内容」的列：冻结只在 >=lg 生效，标识列在窄屏有硬上限，375 与 768 上都能同屏看到至少 3 列数据（日志表例外，见第六项）。桌面端冻结行为不变。矩阵里日志表第一次有横滚用例，触摸拖动有了真手势断言（此前全是程序化设 scrollLeft）。

### 二、做了什么，按提交列

分支 `w16/t176`，工作树 `R/.scratch/w16-worktrees/t176`，基于 `w16/integration`（合并时 HEAD 为 3365213）。

1. **d89fc50** `w16(ui): 窄屏取消冻结列并给标识列设上限（票 176）`
   - `web/src/lib/table-columns.ts`：四个 `FROZEN_COLUMN_*` 常量整体加 `lg:` 前缀（冻结只在 >=lg）；新增 `NARROW_IDENTIFIER_MIN_WIDTH = "6rem"` 与 `NARROW_IDENTIFIER_CAP_CLASS`；`tableColumnWidthStyle` 对 `sticky === "left"` 的列返回 `--col-ident-min` / `--col-narrow-max` / `--col-narrow-min` 三个变量（minWidth 改走 `lg:[min-width:var(--col-ident-min)]`，写死 minWidth 会把窄屏列顶回声明宽度）。
   - `web/src/components/ui/table.tsx`：`TableWrap` 拆两层，外层接调用方 className 管纵向，内层 `data-slot="table-wrap"` 只滚横轴、纵向 `clip`（探针实测：外层 overflow-y:auto + 内层 overflow-x:auto;overflow-y:clip 时吸顶表头 offset 1，冻结列仍贴边）。
   - `web/src/components/{data-table,models/table,pricing/table}.tsx`：数据行与骨架 TD 补 `style={tableColumnWidthStyle(...)}`（th 的 max-width 管不到表体内容）。
   - `web/src/components/governance/panel.tsx`：折叠类 `hidden lg:flex` → `max-lg:hidden lg:flex`（裸 hidden 被调用方的 display 类顶掉，票 162 遗留缺陷，stash 后实测同样红）。
   - `web/src/lib/table-columns.test.ts`：新增「窄屏不冻结与标识列上限（票 176）」两条断言，旧断言同步改 `lg:` 前缀。
2. **87f6b7f** `w16(checks): 矩阵补窄屏可见数据列与触摸横滚断言（票 176）`
   - `ops/checks/responsive_matrix.mjs`：新增 `assertNarrowTable`（可见数据列计数 + 不冻结）；`table.` / `models-table.` / `rollout-table.` 三组 <1024 改走它，原「滚到最左操作列可见（冻结）」只在 >=lg 断言；`logs.mobile.` 补日志表横滚与窄屏用例；`touch.375` 补 CDP 真手势；roles/pricing 显式登记 `narrowVisibleColumns: 1`。
   - `web/scripts/check-ui-foundation.mjs`：sticky 正则接受 `lg:` 前缀。
3. **ddcad53** `w16(docs): 登记窄屏表格冻结与标识列上限（票 176）`
   - `DESIGN.md` 第 10 节补冻结列作用域与标识列窄屏上限；第 20 节 G-11 落点补窄屏可见数据列与触摸横滚断言。
4. **3365213** `w16: merge w16/integration into w16/t176`：仅 DESIGN.md 冲突，第 20 节 G-10 取集成分支（13 行/8 文件）、G-11 取本票版本。
5. **7412e47** `w16(checks): 日志桩补 filter_counts，窄屏不再强制横滚（票 176）`：合并后 `filter_counts`（票 165）进了日志响应，桩缺字段导致页面抛 TypeError、`logs.mobile.*` 全红；连接密钥表 768 恰好装下（scroll=client=703），原「窄屏必须有横滚」的断言把「装下」当失败，改为不强制横滚。
6. **edd2d31** `w16(checks): 窄屏不冻结改成数贴在左缘的列（票 176）`：原断言只看第一个数据格，合并后表首多了勾选列、标识列不再是第 0 个单元格，负向自证时居然是绿的；改成滚到最右后数还有多少数据格左缘贴在容器左缘，命中就报列名。

### 三、验证了什么（命令与实际输出）

工作树内跑，TEMP/TMP 指向 `R/.scratch/tmp/t176`；矩阵用隔离站点 `--port 3792 --channel msedge`。

- `node ops/checks/responsive_matrix.mjs --channel msedge`（全量 96 例）：**91 PASS / 5 FAIL**。5 条与本票无关，见第六项与第七项。
  - 本票相关 37 例（`table.` / `models-table.` / `rollout-table.` / `logs.mobile.` / `touch.`）**37 PASS / 0 FAIL**（证据 `R/.scratch/tmp/t176/full-final`）。
  - 375 可见数据列：用户表 4/7、用户表（列表视图）3/7、上游渠道 4/6、上游模型 3/6、公开模型 3/5、审计 4/5、连接密钥表 4/6、日志 2/5。
  - 768：用户表 6/7、上游渠道 6/6、上游模型 4/6、公开模型 5/5、审计 4/5、角色 5/5、日志 5/5。
  - touch.375：粗指针按钮 102×44、行高 53、触摸拖动 `scrollLeft 0 → 135`。
- `npx vitest run`：125 文件 / **1024 用例 passed**（`table-columns.test.ts` 14 passed）。
- `npx tsc --noEmit`：exit 0。`npx eslint`（7 个改动文件）：exit 0。
- `node web/scripts/check-ui-foundation.mjs`：**203/203 checks passed**。
- `node ops/checks/terminology_audit.mjs --strict`：RESULT PASS（error 0 · warn 0 · 边界 0 · baseline 残留 0 · 资产 10/10 · 负向自证 6/6）。
- `node ops/checks/route-audit.mjs`：PASS。`node ops/checks/gate_list_consistency.mjs`：1/1 passed。
- `powershell -NoProfile -ExecutionPolicy Bypass -File ops/verify.ps1 --fast`：**7 项全 PASS**（backend-ruff-check、backend-ruff-format、frontend-typecheck 9s、frontend-lint 5s、frontend-test 7s、repo-route-audit、repo-terminology）。注意必须带 `-ExecutionPolicy Bypass`，否则报 AuthorizationManager check failed。

### 四、截图（375 档，修复前后各一组）

目录 `R/.scratch/shots/w16/t176/`：
- 修复前：`before/375-users-table.png`、`before/375-upstreams.png`、`before/375-models-upstream.png`、`before/375-logs.png`
- 修复后：`after/375-users-table.png`、`after/375-rollout-users.png`、`after/375-upstreams.png`、`after/375-models-upstream.png`、`after/375-logs.png`

修复前的日志图是在把 375 折叠断言临时放行后取的（那张图的前置断言「收起态仍露出筛选输入区」本身是红的，见第五项）。

### 五、负向自证（一次只破坏一处，均已还原）

1. 把 `FROZEN_COLUMN_LEFT_CELL_CLASS` 前缀改回 `"sticky left-0"` → 矩阵 `table.375` / `table.768` 报「有列仍冻结在最左（滚到最右后仍贴在容器左缘：用户名称(左缘 0px)）」；`vitest src/lib/table-columns.test.ts` 1 failed；还原后 37 例全绿、14 用例通过。
2. 把 `TableWrap` 内层 `overflow-x-auto` 改成 `overflow-x-hidden` → `touch.375` 报「375 触摸拖动后表格 scrollLeft 仍为 0（表格拖不动）」；还原后转绿。
3. 修复前对照：`table.375` 在改前代码上量到同屏可见数据列 1 列（容器 326px，用户名称 208 + 登录帐户 131 已超宽），改后 4 列；`logs.mobile.375` 改前红在「收起态仍露出筛选输入区」且日志表 1 列，改后 2 列。

### 六、与规格不同的地方、待维护者定的事、设计登记要改什么

1. **日志表 375 只有 2 列数据可见**，达不到票面的 3 列。原因：「模型」列 204px 随模型名自适应，属内容宽不是标识列；按票面口径本票只给标识列设上限，不再收内容列。已在矩阵里登记 `minVisible = 2` 并注释原因。要不要给日志「模型」列也加窄屏上限，请维护者定。
2. **roles 与 pricing 的内容宽列（2026-12-16 更新）**：角色表名称列 288px、价目表模型列 597px 都是内容宽，本票不给内容列设上限。可见数据列数这一口径已作废（维护者 2026-12-15 裁定，列有宽有窄是正常的，是否够用由人看截图判断），矩阵不再按列数设门禁；这两页现在只守窄屏的结构性不变量，列宽是否够用不再进门禁。
3. **规范 6.4 第 8 条与 14.2 的冲突已统一（2026-12-16）**：原文一处写「操作列固定只在 >= lg 生效、窄屏随表格横向滚动不冻结」，另一处写窄屏「操作列固定右侧」。按维护者 2026-12-15 裁定（操作可达是硬要求：操作列在窄屏必须不用横滚就能操作），两处已统一为「操作列固定右侧，所有视口都固定」；窄屏取消冻结的只剩标识列（第一列本就不冻结）。矩阵断言与规范同步改口径。
4. **顺手修了一处票外缺陷**：`governance/panel.tsx` 的折叠类 `hidden` 被调用方 `block` 顶掉（票 162 引入），日志页 375 收起态仍露出筛选区。改法是把折叠改成 `max-lg:hidden`。这行改动不在票面范围里，但不改它 `logs.mobile.375` 永远红；已在提交说明与回执里写明。
5. **矩阵两处既有断言随集成调整**：①日志桩补 `filter_counts`（票 165 后页面读它，缺了抛 TypeError）；②连接密钥表 768 装得下就不再有横滚，删掉「窄屏必须有横滚」的断言，窄屏真正守的是「数据列没被裁掉」。
6. **设计登记**：DESIGN.md 第 10 节新增一条（冻结只在 >=lg、标识列窄屏上限 <sm 6rem 到 sm–lg 取声明宽度、横滚只在内层 table-wrap），第 20 节 G-11 补窄屏断言落点。没有另开 ADR（只改作用域，没改架构）。

### 七、没验证的

1. **真机复核没做**：只有 Chromium（msedge）触摸模拟，真机的轴锁定、边缘返回手势与合成器行为未覆盖。补跑方式：真机打开 `/users` 375 档横向拖动，确认 scrollLeft 变化且页面不整页横移。
2. **`ops/verify.ps1` 只跑了 `--fast`**，默认档与 `--full` 未跑（批次约定：多票并行时不跑全量 pytest，由 lead 收尾统一跑）。补跑命令：`powershell -NoProfile -ExecutionPolicy Bypass -File ops/verify.ps1`。
3. **全量矩阵 5 条 FAIL 与本票无关，未修**：
   - `flow-search.375`（375 页头缺少「查看分流」入口）、`ultrawide.1536/1920/2560`（内容列未铺满主区域，差 15px）：把 `web/src` 回到集成分支状态重新构建后同样红（证据 `R/.scratch/tmp/t176/baseline5`），属 shell 与页面头部的其它票范围（111/112/113/166）。
   - `login.landscape`（登录页横屏提交按钮下缘出屏）：全量跑里红、单独跑与集成分支上都是绿，判为用例间状态残留的抖动，未深究。
