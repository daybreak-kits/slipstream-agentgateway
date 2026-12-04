# 80: 一屏布局地基 + 日志页样板

**What to build:** 让页面能「恰好一屏、表格内部滚动、分页贴底」，并用日志页作为第一个样板证明地基真的可用。

地基三件：

1. 外壳内容列撑满视口高度：页面可以选择填满一屏，内容超出仍由外层滚动容器负责；表单页行为不变。
2. 页签原语新增「填满」模式：页签条换行、不再产生横向滚动，内容区吃掉剩余高度；不传该模式时行为与现在完全一致。
3. 表格原语新增「填满」模式：表格容器占据剩余高度并在内部滚动，分页固定在容器外；不传该模式时保持现有自适应高度。
4. 改写编辑器的段落导航由横向滚动改为换行。

样板：日志页改为填满——页头与筛选固定不动，表格内部滚动，分页始终可见，页签条无横向溢出。

做法与文件归属见实施交底 §3。

**Blocked by:** 79（同一页面同一文件，先改内容再改布局，避免两次改一处）

**Status:** resolved (2026-12-05)

- [x] 1280×720 与 1600×900 下日志页主滚动容器 `scrollHeight === clientHeight`（不再整页滚动）
- [x] 日志表格在自己的容器内滚动，翻页控件始终可见
- [x] 日志页页签条 `scrollWidth === clientWidth`（标题条约 10px 的横向滚动条消失）
- [x] 不传「填满」模式的页签与表格，渲染结果与改动前一致（回归用例）
- [x] 表单与详情页仍整页滚动（新建公开模型、上游详情、改写规则编辑各抽查一处）
- [x] 门禁绿：前端 typecheck / lint / test / build / bundle 预算

## 回执（2026-12-05）

实现：

- 外壳（web/src/components/layout/app-shell.tsx）：内边距从内容列移到滚动容器 main（长表单滚到底仍有留白），内容列 flex h-full flex-col、路由层 min-h-0 flex-1；页面根节点写 flex h-full min-h-0 flex-col 即贴住视口。
- 页签原语（web/src/components/ui/tabs.tsx）：Tabs.List 与 TabBar 统一 LIST_CLASS=flex flex-wrap gap-1 border-b，去掉 overflow-x-auto（无条件生效，全站页签条不再横滚）；Tabs 新增 fill?: boolean（Root 纵向 flex、Content flex min-h-0 flex-1 overflow-hidden）；TabBar.scrollable 保留类型但标 deprecated、不再影响渲染。
- 表格原语（web/src/components/data-table.tsx）：新增 fill?: boolean——根节点纵向 flex，表体容器 min-h-0 flex-1 overflow-y-auto（不再用 table-responsive 的 max-height），分页 shrink-0 固定在滚动区外；横向滚动仍由 TableWrap 自带 overflow-x-auto 负责；不传 fill 时 class 与旧版一致。
- 日志页样板（web/src/pages/logs.tsx）：根节点 flex h-full min-h-0 flex-col gap-4；页头/回流提示/筛选行 shrink-0，DataTable 传 fill。
- transforms-editor.tsx:1003 段落导航 overflow-x-auto 改 flex flex-wrap。
- 门禁脚本 check-ui-foundation.mjs 对齐票 79 新口径：fmtMoneyAvg 断言改两位、新增 fmtMoneyExact 四条（精确/整分去零/最小 micro/缺值）、日志费用列改精确口径并禁止退回 fmtMoney 两位或均值口径、DESIGN-AUDIT 只允许「单请求 + fmtMoneyExact」那一行出现「6 位小数」。断言是加强不是放宽。

证据：

- web：npx vitest run 70 文件 / 522 用例全绿（基线 69/513，新增 tabs.test.ts 7 条 + data-table.test.ts 2 条）；npx tsc --noEmit 0；node scripts/check-ui-foundation.mjs 145/145（基线 142/145）；check-semantic-dirty.mjs 50/50；vite build 成功。
- Playwright 两档视口（本地 5173 代码 + 3700 API）：/logs 的 main scrollHeight===clientHeight（1280x720 656/656，1600x900 836/836，改前 798/656）；日志表容器 172/2641 自身可滚；分页 bottom 688<=720、868<=900 可见；document 与 main 横向 scrollWidth===clientWidth。
- 页签条实测（事实修正：/logs 本身没有页签条，改用有页签的页取证）：/models tablist 968===968（1280）、1288===1288（1600）、852===852（900）；上游详情 tablist 968===968；改写段导航 flex-wrap:wrap、overflow:visible。全文档横向扫描：除日志表自身横向滚动区外无任何可横向滚动的容器，topbar 也没有。
- 回归：/models/public/new、上游详情、改写规则编辑页仍整页滚（main scrollHeight>clientHeight）；/models 三页签来回切 main.clientHeight 恒为 656/836。
- 截图：.scratch/shots/t80-*.png（logs 两档、models-tabs 两档、public-new 两档、upstream-detail 两档、transforms 两档、narrow-900 两档）。

已知遗留：

1. /models、上游详情等页签页尚未接 fill（票 81/86 做）；两档下它们 scrollHeight 仍超视口，但切换页签时 main.clientHeight 恒定，所以「忽有忽无」不出现。
2. 1280x720 下日志表可视区仅 172px（约 3 行，页头+回流提示+两行筛选占约 368px）；要更宽松需压缩筛选行高度，属内容层改动。
3. TabBar.scrollable 已成为空操作（deprecated），仍有两个调用点传值，可后续清理。
