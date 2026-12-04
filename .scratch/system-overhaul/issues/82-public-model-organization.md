# 82: 公开模型页有序化与成员可辨识

**What to build:** 公开模型页三件事，都是用户直接可见的：

1. 页签顺序改为 公开模型 → 上游模型 → 价目，默认打开公开模型；旧书签（`?tab=upstream`、`?tab=pricing`）继续可用。
2. 公开模型列表里手工模型排在前面；自动注册行收成一个默认折叠的组并显示数量；搜索时自动展开并命中；被关闭的自动行仍留在组里。
3. 已选成员显示「上游 / 模型」全名（上游名后端已返回，前端不再按名字猜测）；名字被截断时悬停看全。

不加状态徽章，不改「关闭 / 启用」的文案与语义。

做法与文件归属见实施交底 §4。

**Blocked by:** None (can start immediately)

**Status:** resolved (2026-12-05)

- [x] 打开模型页默认落在公开模型页签；`?tab=upstream` 与 `?tab=pricing` 仍能直达
- [x] 手工模型排在自动注册组之前；自动组默认折叠并显示数量；展开后可见全部自动行（含已关闭）
- [x] 搜索时自动组自动展开并命中对应行
- [x] 已选成员显示「上游 / 模型」；同名模型能区分；长名悬停显示完整名称
- [x] 界面未新增状态徽章
- [x] 门禁绿：前端 typecheck / lint / test / build / bundle 预算

## 回执（2026-12-05）

已实现：

- 页签顺序：web/src/routes.ts:185-188 改为 公开模型 → 上游模型 → 价目，默认页签由 resolvePageTab 取首个可见页签自动变成公开模型；旧书签 ?tab=upstream / ?tab=pricing 的 key 未变，page-tabs.test.ts 与 navigation-contract.test.ts 补了深链断言。
- 有序化：public-models-tab.tsx 拆两次服务端查询——主表 auto_generated=false（分页/搜索/排序照旧），自动注册行进 section[data-slot=auto-models-group]，默认折叠、标题取服务端 total、搜索时强制展开并命中、被关闭的行留在组里（行色 + StatusIcon 表达，不加徽章、不改关闭/启用文案）；两个查询共用同一份行内动作 publicModelActions(row)。纯逻辑抽在 public-models-group.ts（autoGroupTitle/autoGroupExpanded/autoGroupVisible/publicModelsListQuery），public-models-group.test.ts 5 个用例。
- 成员全名：编辑页 fallbackNames 改用 memberChipLabel(target.upstream_name, target.upstream_model_name)，member-chip.test.ts 5 个用例（拼名/缺上游/同名区分/裸名回归/id 兜底）。
- 生成物 ops/checks/routes.json 随 routes.ts 重生成（repo-route-audit 字节比对）。

证据：

- cd web && npx vitest run → 全绿；本票 4 个测试文件 24 passed 单独复跑通过；npx tsc --noEmit exit 0；改动文件 eslint 0。
- node scripts/check-semantic-dirty.mjs 50/50 passed；node ops/checks/route-audit.mjs passed；node web/scripts/check-flow-search.mjs 全过。
- 3700 端到端验收通过：`/models?tab=public` 上自动注册组默认折叠存在（组标题带服务端数量），公开模型页签默认落地；旧书签 `?tab=upstream` / `?tab=pricing` 直达正常。两档视口的布局矩阵由布局票（86）另取证。

已知遗留：

1. 搜索只命中自动行时，禁改的主表 ModelsTable 仍显示硬编码「没有匹配的模型」，与组内命中并存，文案略误导（功能正确）；该文案将在下一批修。
2. 自动组一次最多渲染 200 条，超出时组尾提示「共 N 条…用搜索缩小范围」。
3. 价目页「成员构成」列仍只显示模型名（web/src/components/pricing/public-prices.tsx:150），不在本票范围，如需全站一致可另开小票。
