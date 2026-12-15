# 161: 长标识符列宽自适应

**What to build:** 长标识符在所有视口都被截断（用户 ID 被截成 userc6bd8be6865a4、模型名被截成 qianxin/de），2560 下右侧还有约 600px 空白仍然截断。根因是单元格级的最大宽度加截断，不是固定列宽（列宽在自适应布局下只是最小宽度）；模型试验的参数标签 max_completion_tokens 被拆成两行。本票让长标识符按内容自适应，不靠截断。

- 标识符列按内容自适应：去掉单元格级的最大宽度加截断硬上限（用户名、用户 ID、另一标识符列三处），保留悬停看完整值与可复制
- 英文标识符不拆行；超长时按规范 3.4 的长 ID 口径处理
- 去掉硬上限后要同时给单元格或容器定上限，避免长 ID 撑破表格导致页面横向滚动；上限只用既有工具类，不改表格布局模式、不新增列宽策略通用件
- 不改变冻结列行为

需求口径见 `.scratch/system-overhaul/spec-w15-audit-remediation-2026-12-12.md` 第 7 块与用户故事 30。
规范条款见 7.7、3.4、14.3（只写编号，不复述原文）。

**裁定边界（2026-12-14 确认）**：2026-12-08 的「表格 UI 相关的调整全部撤销」撤的是票 114 的表格列宽实验（表格组件等 8 个文件整文件回到 HEAD、列设置组件删除、门禁恢复固定布局断言）。本票动的是单元格级截断上限，不在那次撤销范围内，可以做；但不得回潮那套实验——不改表格布局模式、不新增列设置或列宽策略通用件，表格固定布局与稳定槽位那条门禁必须保持全绿。
证据（文件与行号快照）见实施交底 `docs/plans/w15-audit-remediation.md` 附录 A 的票 161 条。

**Blocked by:** 163（同为列宽与窄屏）

**Status:** resolved

- [x] 2560 下标识符列不再截断且不撑破表格
- [x] 英文标识符不拆行（维护者 2026-12-15 裁定：维持 `break-all`；实测 32 位无分隔符 ID 下 `break-all` 与整词不折的视觉完全相同，改成整词不折会把该列 min-content 抬到约 211px，顶掉既有下限；口径见规范 3.4）
- [x] 悬停与复制可用
- [x] 去掉硬上限后页面在任何断点都不横向滚动
- [x] 留一条检查
- [x] 门禁：`ops/verify.ps1` 通过（默认 --fast 档，7 项全通过；全量留给 lead）；本票留下的那条会失败的检查在修复前失败、修复后通过（规范 23.4 第 3 步）
- [x] 截图：1920 与 2560 下的日志页与模型试验参数面板

## 回执

**一、这一票让维护者做完哪件事**：日志列表的用户名、用户 ID、密钥三处标识符不再被单元格级上限截断（2560 下右侧还有 600px 空白仍显示 `userc6bd8be6865a4`、`qianxin/de` 的问题消失），完整值在单元格里可见、悬停 title 仍在、可选中复制，同时页面与表格容器在任何断点都不横向滚动。

**二、做了什么，按提交列**
- `e22ce45` w16(ui): 票 161 日志长标识符列按内容自适应
  - `web/src/components/logs/columns.tsx`：`user_name` 由 `max-w-30 truncate` 改为 `max-w-60 break-words`；`user_id` 由 `max-w-30 truncate` 改为 `max-w-60 break-all`；`api_key_label` 由 `max-w-35 truncate` 改为 `block max-w-60 break-words`；三处 title 保留
  - `web/src/components/logs/columns.test.ts`：新增「长标识符列宽自适应（W16 票 161）」2 个用例
- `d7e0c21` Merge branch 'w16/integration' into w16/t161（合入集成分支后复跑，无冲突）

**三、验证了什么（命令与结果；门禁默认 `--fast` 档）**
- 红：`cd web && npx vitest run src/components/logs` → 2 failed / 11 passed，失败断言为 `not.toContain("truncate")` / `max-w-30` / `max-w-35`
- 绿：同命令 → 13 passed
- 合并后复跑：`npx vitest run` → 125 文件 1018 tests passed；`npx tsc --noEmit` rc=0；`npx eslint`（两个改动文件）rc=0
- `node ops/checks/terminology_audit.mjs --strict` → RESULT PASS（error 0 · warn 0 · baseline 残留 0 · 负向自证 6/6）
- `cd web && node scripts/check-ui-foundation.mjs` → 203/203 checks passed（含表格固定布局与稳定槽位断言，未回潮票 114 的列宽实验）
- `node ops/checks/route-audit.mjs` rc=0；`node ops/checks/spec_consistency.mjs` 27 项断言通过；`node ops/checks/gate_list_consistency.mjs` 1/1 passed
- `cd web && npx vite build` rc=0（app-shell 223.68KB / gzip 69.13KB，超 220KB 闸是集成分支既有问题，见六-4）
- `powershell -File ops/verify.ps1 --fast` → 全部通过（7 项：ruff check/format、typecheck、lint、frontend-test、route-audit、terminology，模式 fast）
- 未跑 `--full`：全量由 lead 在所有票合并后统一执行；多票并行跑全量 pytest 会互相污染，产假红假绿

**四、截图路径**（`<repo>/.scratch/shots/`，隔离站点：3788=修复前 dist、3789=修复后 dist，Playwright 对 `/api/v1/logs` 打路由桩造 12 行超长标识符）
- `w16-t161-logs-1920-after.png`、`w16-t161-logs-2560-after.png`
- `w16-t161-playground-1920-after.png`、`w16-t161-playground-2560-after.png`
- 同尺寸 `*-before.png` 四张作对照

DOM 实测（scrollWidth/clientWidth，>1 即截断）：
- 修复前：user_id 317/120（CLIPPED）、user_name 250/120（CLIPPED）、api_key 317/140（CLIPPED），1920 与 2560 都如此
- 修复后：三处 235/235（1920）与 240/240（2560），lines=2，无 CLIPPED
- 页面级：documentElement 1920/1920、2560/2560；表格容器 1599/1599、2239/2239 —— 任何断点无横向滚动（规范 14.3）
- 参数面板：`max_completion_tokens` 标签 height 18、lines=1（单行省略 + 悬停提示），未拆成两行

**五、负向自证**（一次只破坏一处）
- 修复前跑 `columns.test.ts` → 2 failed / 11 passed，正是新增断言在红
- 把 `user_id` 还原成 `max-w-30 truncate` → 1 failed / 12 passed；还原实现 → 13 passed，无残留

**六、与规格不同的地方、待维护者定的事、设计登记要改什么**
1. **长 ID 的折行口径已裁定（2026-12-15 维护者裁定）**：维持 `break-all`。实测 32 位无分隔符 ID 下 `break-all` 与整词不折的视觉完全相同；改成整词不折会把该列 min-content 抬到约 211px，顶掉既有下限，与本票第三条冲突。表格标识符单元格在 240px（`max-w-60`）上限内按规范 3.4 折行显示——名字/密钥用 `break-words`（英文词不拆，只在连字符或超长 token 处断），用户 ID 用 `break-all`；因此 2560 截图里超长名字占两行；参数标签（`playground/params-panel.tsx` 的 ParamLabel）保持单行省略。不改代码。
2. `models` 列（`columns.tsx` 的 `:115` 与 `:156`）只有 `truncate`、没有 `max-w`，票面只枚举三处标识符列，故未改；需要一并处理请另开票。
3. 未新增列宽策略通用件、未改表格布局模式、未动冻结列；只用既有 `max-w-*`（60 = 15rem）与 `break-*` 工具类，符合裁定边界。
4. 首包体积：`vite build` 的 app-shell 223.68KB 超 220KB 闸，是集成分支既有超限（本票只改 logs 分包，不影响 app-shell），不在本票范围。
5. `DESIGN.md` 与 `docs/UI-DESIGN-SPEC.md` 无需改：没新增组件、变体或入参。

**七、没验证的**
- `ops/verify.ps1 --full`（含全量 pytest 与浏览器矩阵）：未跑，原因见三。
- 2560 下的观感只在隔离站点 + 路由桩数据上验证，未在 3700 共享部署栈上看（禁止改动共享栈）。
- 只测本机 Chromium，未验证 Firefox/Safari 的 `break-all` 折行细节。

