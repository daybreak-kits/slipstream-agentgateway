# 84: 看板指标顺序、右栏对齐与一屏

**What to build:** 看板四件事：

1. 趋势指标顺序改为 词元 → 请求 → 费用；页面初始指标与无权限时的回退值都取词元。
2. 图形类型页签、指标块、成员列三块落在同一条右栏轨道（260px），左边缘与宽度一致，消除落差感。
3. 成员名被截断时悬停显示完整名称。
4. 看板整体恰好一屏（用票 80 的地基）。

做法与文件归属见实施交底 §6。

**Blocked by:** 80

**Status:** resolved (2026-12-05)

- [x] 打开看板默认显示词元指标；指标顺序为 词元 → 请求 → 费用
- [x] 图形类型页签、指标块、成员列三块的左边缘与宽度实测一致（留截图证据）
- [x] 长成员名悬停显示完整名称
- [x] 看板在 1280×720 下恰好一屏，无整页滚动
- [x] 门禁绿：前端 typecheck / lint / test / build / bundle 预算

## 回执（2026-12-05）

实现：

- 词元指标排第一位：web/src/components/dashboard/report-types.ts 的 TREND_METRICS 改为 词元→请求→费用；新增 availableTrendMetrics(can, view)（按权限裁掉费用、分流图只留请求/词元）与 resolveTrendMetric（不在可选集合内回落词元）；web/src/pages/dashboard.tsx 初始 metric 改 "tokens"，trend-panel 的兜底同步回落词元。
- 右栏轨道统一 260px：web/src/components/dashboard/trend-panel.tsx 新增常量 RAIL_WIDTH="lg:w-[260px]"、RAIL_SPLIT="lg:grid-cols-[minmax(0,1fr)_260px]"，图形类型页签、指标块、成员列三处引用同一份（源码不再出现 180px）；web/src/components/dashboard/chart-card.tsx 新增可选 actionsClassName。
- 成员名悬停全名：web/src/components/dashboard/member-panel.tsx 名字 span 加 title={member.label}，并给成员列加 role="group" aria-label="成员列"。
- 看板一屏：web/src/pages/dashboard.tsx 根节点 flex h-full min-h-0 flex-col gap-4、页头 shrink-0，KPI/趋势/毛利/延迟/热力图进 min-h-0 flex-1 space-y-4 overflow-y-auto。
- 新增 web/src/components/dashboard/trend-metrics.test.ts（12 例）。

证据：

- web：vitest 全量 74 文件 / 570 用例全绿；tsc --noEmit 0；eslint 0；check-ui-foundation 145/145；check-semantic-dirty 50/50；vite build 成功。
- Playwright（vite build + preview 5174 + API 3700，admin/admin）：1280x720 main 656/656（改前 2154/656）、1600x900 836/836；图形页签、指标块、成员列三者 x/w/right 完全一致（1280: 963/260/1223；1600: 1283/260/1543）；改前三者左缘各异（页签 x=1026 w=197、指标块 x=1095 w=128、成员列 x=1043 w=180）。
- 默认指标=词元（data-state=on），芯片顺序 词元→请求→费用，分流图 词元/请求；成员名 title 为全名；内部滚动区 2028/498 可滚到底，document 无整页滚动条。截图 .scratch/shots/t84-*.png。

一处自主决定：「指标」小标签从右栏轨道内移到指标块左侧（否则芯片左缘会右移约 28px，与页签条/成员列不齐），语义保留（aria-label="指标" 不变）。
