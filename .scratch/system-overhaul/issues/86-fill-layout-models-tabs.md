# 86: 模型页三页签套用一屏布局

**What to build:** 等票 82（分组与默认页签）与票 83（上游模型新列）定稿后，把模型页三个页签（公开模型 / 上游模型 / 价目）改成恰好一屏：页头与页签条固定，各页签内容表格内部滚动，分页贴底，页签条换行、无横向滚动条。

做法与文件归属见实施交底 §3。

**Blocked by:** 80, 82, 83

**Status:** resolved (2026-12-05)

- [x] 三个页签在 1280×720 与 1600×900 下各自恰好一屏
- [x] 页签之间来回切换时无滚动条出现 / 消失的跳动
- [x] 表格的横向滚动仍发生在表格内部，不撑破页面
- [x] 从模型页跳转到的编辑 / 详情页不受影响（仍整页滚动）
- [x] 门禁绿：前端 typecheck / lint / test / build / bundle 预算

## 回执（2026-12-05）

实现：

- web/src/components/models/table.tsx：ModelsTable 新增 fill?: boolean（默认 false，默认路径逐字不变）——根节点 flex h-full min-h-0 flex-1 flex-col、筛选行与分页 shrink-0、表体 min-h-0 flex-1 overflow-y-auto（不用 table-responsive 的 max-height）。
- web/src/pages/models.tsx：根节点 flex h-full min-h-0 flex-col gap-4、PageHeader shrink-0、`<Tabs fill>`；/models/public/:id 编辑页仍提前 return，保持整页滚。
- public-models-tab.tsx：根 flex min-h-0 flex-1 flex-col；主表容器 flex min-h-64 flex-1 + ModelsTable fill；自动注册组 section flex min-h-0 flex-col、组头 shrink-0、组内 ul 保留 max-h-72 overflow-y-auto。
- upstream-models-tab.tsx：根 flex min-h-0 flex-1 flex-col、说明行 shrink-0、ModelsTable fill。
- web/src/components/pricing/pricing-tab.tsx：根 flex min-h-0 flex-1 flex-col；上游进价/缓存价/公开售价三段进 data-slot=pricing-sections 内部滚动区，表体压到 min(var(--table-responsive-max-height),30vh)。
- 新增 web/src/components/models/models-tabs-layout.test.ts（9 例）：ModelsTable 默认模式逐字不变 + fill 布局类 + 三页签接线契约。

证据：

- web：vitest 全量 73 文件 / 544 用例全绿（基线 70/522，新增 1 文件 9 例）；tsc --noEmit 0；eslint 0；check-ui-foundation 145/145；check-semantic-dirty 50/50；vite build 成功。
- Playwright（5175 本地代码 + 3700 API）：1280x720 三页签 main 全为 656/656，1600x900 全为 836/836；document 横向无溢出；页签条 968/968 与 1288/1288；分页可见（公开 572-630、上游 630-688、价目 604-662 等）；表体内部滚（公开 552/258、上游 1332/316、价目三段 1333/214），横向滚动只在表内。
- 页签来回切 9 次 main.clientHeight 恒 656/836 → 无滚动条忽有忽无。
- 自动注册组展开：主表体压到 552/148（720），组内列表自滚 1328/109，分页仍可见，页面不整体滚。
- 整页滚页面未受影响：/models/public/new 1264/656、上游详情 904/656。
- 截图 .scratch/shots/t86-*.png（10 张）。

两处取舍：

1. 价目页签三张表无法同时贴底 → 滚动收进页签内部（main 不滚），每段表体 30vh 上限保证第一段分页首屏可见，后两段在页签内续滚；未裁列、未隐藏分页。
2. 组展开后的高度分配：主表容器保底 min-h-64（720 高时表体约 148px），组内列表自滚；如想给组更多高度，改这一处类名即可。
