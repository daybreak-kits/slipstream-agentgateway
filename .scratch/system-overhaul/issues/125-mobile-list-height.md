# 125: 手机窄屏列表页高度收口

**What to build:** 手机（375/412 宽、412 高的横屏）打开 /logs，筛选区 + 分页占满首屏，表体一行都看不见。目标：窄屏让表体先露出，筛选与分页收口；桌面布局不变。

## 方案（2026-12-10 落地）

1. `<lg`：日志筛选区默认收起，只留一行「筛选（已启用条数）」开关 + 「刷新」（`web/src/pages/logs.tsx`，state `filtersOpen`，开关带 `aria-expanded`/`aria-controls="logs-filters"`）。
2. `<md`：分页紧凑档（`web/src/components/ui/pagination.tsx`）：只留 总计 + 上一页/下一页 + 「第 x / y 页」；页码组、首页/末页、每页行数、跳页隐藏。
3. `<md`：页头说明收起（`web/src/components/layout/page-header.tsx`，`max-md:hidden`）。
4. 填满模式表体保底 `min-h-48`（`web/src/components/data-table.tsx`：表头 + 3 行），矮窗口放不下时由 `main` 整页滚动。

不缩控件：规范 15.3 要求触控目标 44×44；省高度靠结构收起，不靠降低点击面积。

## 实测（3700，757b54d+b997eff，Playwright 3700 /logs）

| 视口 | 收起后布局 | 表体 | 可见完整行 | 分页高 |
|---|---|---|---|---|
| 375×667 | 头 112 + 筛选行 70 | y=219，滚区 365 | 7 | 50（原 174） |
| 412×915 | 同上 | 滚区 613 | 12 | 50 |
| 731×412 | 头 120 + 筛选行 70 | 滚区 190（3 行下限生效），main 整页滚 72px | 2–3 | 58（紧凑） |
| 731×1184 | 同上 | 滚区 866 | 17 | 58 |
| 768×1024 | 说明可见，筛选收起态 | 滚区 626 | 13 | 98（≥md 完整） |
| 1024×768 | 桌面布局，开关不出现 | 滚区 262 | 6 | 98 |

截图：`.scratch/shots/mobile-logs-{375x667,412x915,731x412,731x1184,768x1024,1024x768}.png`。

## 门禁

- `web/scripts/check-ui-foundation.mjs` 166/166。
- vitest 102 文件 840 通过；`tsc --noEmit` 0 错。
- `ops/checks/responsive_matrix.mjs` 新增逐视口用例 `logs.mobile.<label>`：开关收起/展开可用、收起态不露输入区、<md 分页 ≤64px 且带「第 x / y 页」、无「首页」、表体 ≥140px、完整行 ≥2；≥1024 断言开关不出现且筛选常显。
- 提交：`757b54d w14(ui): 窄屏列表页高度收口（票 125）`、`b997eff w14(ui): 矮窗口表体留三行下限，分页在 <md 走紧凑档（票 125）`；规范 14.2 加三行（工具条筛选/分页条/页头说明）与一句「不缩控件」，DESIGN.md 21.1 加 14.2 行。

## 状态

- [x] 筛选收起（<lg）
- [x] 分页紧凑（<md）
- [x] 页头说明收起（<md）
- [x] 表体三行下限
- [x] 门禁与矩阵用例
- [x] 响应式矩阵：`ops/checks/responsive_matrix.mjs` 新增 `logs.mobile.<label>` 八档用例（375/640/768/1024/1280/1536/1920/2560，按 `--only logs.mobile.` 跑 8 PASS 0 FAIL）；用路由拦截给隔离站点注入 30 行日志（临时 SQLite 没有使用日志，否则只会命中空态分支）。
- [x] 负向自证：把收起态改成常显后重建 dist，375 用例 FAIL「收起态仍露出筛选输入区」；还原后 8/8 PASS。
- [x] 全量矩阵：其余用例的既有失败（public-edit / member-board / flow-search 等造数 30s 超时）已在票 127 修复后转绿——2026-12-11 全量矩阵 PASS 96 / FAIL 0（ops/checks/.logs/responsive/matrix-20261211-101322）。

Status: resolved（2026-12-10）
