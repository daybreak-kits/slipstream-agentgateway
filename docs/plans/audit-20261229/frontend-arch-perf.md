# 前端架构、性能与跨端契约只读审计报告

- 仓库：`C:/Users/microsoft/worksapce/webdev/slipstream-agentgateway`
- 基线：`main` @ `0812150d`（审计开始与结束时 `git status --short` 均为空）
- 审计日期：2026-12-29
- 范围：前端架构（app→features→shared / 分层与依赖）、公共原语与重复真源、构建/chunk/延迟加载、渲染与请求瀑布/轮询/无界列表、React 订阅/派生状态、ECharts 生命周期与大响应、CSS 响应式与触控/键盘边界、可访问性结构、前端类型契约与后端真实响应/分页/错误是否一致、测试门禁是否空转/假设错位/只锁源码。后端只读少量契约相关代码，不做后端主体审计。
- 证据口径：
  - **实测**：本机只读执行的分析（对 `web/dist` 既有产物运行 `node web/scripts/check-bundle.mjs`、`bundle-budget.mjs` 的只读导入、对产物做文本/依赖图提取）。未启动任何服务，未打开浏览器，未接触共享栈/数据库/WSL/Docker。
  - **读码**：直接阅读当前 HEAD 源码与少量后端源码。
  - **推测**：由代码路径推导、但未在真实浏览器/真实规模数据上量出阈值或像素。
- 只读约束：未修改源码、测试、配置，未 `git add/commit/push`；只写本报告文件。未重跑 Vitest/tsc/UI 门禁/响应式矩阵，相关结论均标注为读码或静态分析；`web/dist` 中无源文件比 `dist/index.html` 更新，且仍保留当前源码特征串，按当前 HEAD 的构建产物使用。
- 严重度与地基影响分开标：严重度取阻塞/主要/次要，地基影响取高/中/低。

## 1. 结论与路线

最重的问题不是视觉细节，而是三类会真实伤人或让后续继续踩坑的结构：

1. **把分页列表当完整字典用**（F1）：两个 `["upstreams"]` 读取点只请求默认第一页（后端默认 50、上限 200），随后用 `?? false` / 查不到就当未启用。上游超过 50 个后，公开状态切换会被错误置灰并显示假的“上游渠道未启用”原因，E20 多密钥告警会漏报；请求失败/尚未返回时也会把“未知”误判成“关闭”。
2. **公开模型编辑器的成员候选区是全量拉取 + 全量渲染的膨胀路径**（F2）：首屏就串行循环最多 20 页 ×200 条（上限 4000），一次性把全部候选按钮铺进 DOM；`0812150d` 又把右栏的内部滚动容器移除，页面高度随候选数线性增长。门禁却仍写着“候选 chip 不再全量渲染 / 大列表有界”，完全没拦住。
3. **看板分流图默认没有节点上限**（F3）：后端 `top_n` 默认 0 即不裁剪，前端 `TrendPanel` 从不传 `topN`；首次进入分流视图必先取全图，再由 ECharts Sankey 布局全图。高基数部署（后端注释明说“production-scale graphs (tens of thousands of keys)”）下这是下载、主线程布局与画布三重放大。

其余为真实但当前伤害半径较小的缺陷：`app-core` 兜底分包导致每条路由（含登录/404）都下载全部 `lib/`+`components/ui/` 代码，且首屏包体门禁不计这部分（F4）；个人花费卡片忽略响应自带的 `currency`、隐式读全局币种导致换币后短暂或跨标签错符号（F5）；响应式矩阵与新版成员板布局/候选实现整体失配，门禁反馈失真（F6）；时间范围校验错误缺少程序化关联/播报（F7）；粗指针下成员行“移除”列宽 32px 小于全局最小按钮 44px（F8，推测需真机复测）。

| ID | 严重度 | 地基 | 标题 | 主证据 |
|---|---|---|---|---|
| F1 | 主要 | 中 | 上游字典只取默认第一页，公开状态误禁用/E20 漏报 | 读码（含后端） |
| F2 | 主要 | 中 | 成员候选全量串行拉取+全量 DOM，且移除滚动约束后页面无界拉长 | 读码 + 构建产物 |
| F3 | 主要 | 中 | 分流图默认无 topN，高基数全图进入浏览器与 Sankey | 读码（含后端）+ 推测 |
| F4 | 次要 | 中 | `app-core` 兜底分包把路由私有代码并成每路由必载单体；首屏门禁漏计 | 实测（dist 分析）+ 读码 |
| F5 | 次要 | 低→中 | “我的花费”忽略响应 `currency`，与全局符号在换币/多标签下错配 | 读码 + 推测 |
| F6 | 次要 | 中 | 响应式矩阵仍按旧成员板/旧候选预算断言；UI 门禁源码断言反向放行 | 读码 |
| F7 | 次要 | 低 | 时间范围校验失败只有视觉提示，错误未关联且不播报 | 读码 |
| F8 | 次要 | 低 | 粗指针 ≥1024px 下移除按钮 44px 溢出 32px 列，压入成员列 | 读码 + 推测 |

**路线**：先修 F1（小改、正确性明确、补跨端分页测试）→ F2/F3（止血性能：候选回到“服务端分页/按需展示或虚拟化”，恢复有界高度或明确大列表形态；分流默认 `topN` 并在首次请求就带上）→ F4/F6（把分包规则和门禁从“源码/体积快照”改成按路由的真实预算与行为断言）→ F5/F7/F8（低风险、可单独小票）。地基项 G1–G4 是继续加功能前应收敛的方向，详见第 3 节。

## 2. 已整改项的收敛复核（针对 0812150d）

只读核对，不替代重跑测试：

- **report-currency（ARC-05）**：状态真源确实收敛。生产源码只有一个 `new QueryClient`（`web/src/lib/query-client.ts:7`），`web/src/main.tsx:11,21` 消费同一实例；`reportCurrency()` 直接 `queryClient.getQueryData(BOOTSTRAP_QUERY_KEY)`（`web/src/lib/report-currency.ts:21-25`），已无模块级币种镜像；旧的 `ReportCurrencyProvider/syncReportCurrency` 无残留。`report-currency.test.ts:63-77` 锁住“只改 bootstrap，不动其他查询”。**残余不是多份状态，而是显示一致性**：F5 说明忽略响应 `currency` 的读法仍会在换币/多标签下错符号。
- **notification-store（ARC-09）**：`web/src/lib/notification-store.ts` 已删除，生产源码 grep 无引用；`check-ui-foundation.mjs:4422` 反向断言不得回流防回归。传输层不再自行推送通知中心条目；通知列表仍只来自后端 `/notifications`。**新影响需注意**：查询失败不再有统一落点，而共享 hook `useUpstreams` / `upstream-models-tab` 的 `["upstreams"]` 查询没有暴露 error，失败被 `?? []` 吞掉并放大成 F1 的假“未启用”。
- **control-border / 视觉 token**：新单测 `control-boundary.test.ts` 实际渲染 Input/Textarea/Toggle/Checkbox/Radio 并断言控件边框类；`visual-token-contract.test.ts` 扫 `.ts/.tsx` 的裸 `duration-\d+`、任意字号、任意 `tracking-[…]`。属源码契约层，能防回流，但不做像素/真实对比度复验（DESIGN 已如实标“M 已整改，全站逐屏/axe 未复验”）；本次未发现其被空转，维持该边界。
- **UI 门禁本身**：大部分 `check-ui-foundation` 仍是字符串包含/正则断言（如 `member-chip-flow` 段只查出现 `AsyncCombobox`/`load={load}`/`swapMemberSlots` 等），对行为回归不敏感；本轮新增的功能有 Vitest 行为测试（如 `member-drafts.test.ts`、`member-chip-flow.test.ts` 的 SSR 外壳/静态结构），但 SSR 不跑 effect，恰好看不见 F2。详见 F6。
- **单 QueryClient 接线**：`query-client.ts` 把 `queryRetry` 直接作为 `defaultOptions.queries.retry`；`query-retry.ts:27-31` 4xx 不重试其余最多一次；`query-options.ts:8-10` 的注释仍说“由 main.tsx 接到 QueryClient”，是过期注释（小）。未发现旧的局部 `new QueryClient` 回流到生产源码。

## 3. 地基项

### G1 集合读取语义缺失：分页列表被当完整字典（F1、F2 同根）
- **现状**：`lib/use-upstreams.ts:7-11` 与 `upstream-models-tab.tsx:145-148` 各自以 `queryKey:["upstreams"]` 调 `controlPlane.upstreams.list()` 不传分页；后端 `routers_upstreams.py:162-206` 默认 `page_size=DEFAULT_PAGE_SIZE=50`，需跟 `next_offset` 才能取全。成员候选则走向另一个极端：在组件里手写 20×200 串行拉全并全量渲染。仓库已有正确范式（`availability.ts:132-135`、`upstream-prices.tsx:69-72` 的 next_offset 循环、AsyncCombobox 的服务端搜索+翻页、`public-models-group.ts` 的显式分页），但没有一个被命名的“完整集合/分页搜索”公共读取层，调用方各自随性写。
- **放着会怎样**：每新增一个“需要用全部上游/模型做关联判断”的页面，就会再复制一份第一页字典或全量循环；分页契约（`next_offset`、`total_capped`、page_size 档位）继续散落。
- **目标状态**：二选一明确口径并写进类型/命名：(a) 关联判断所需事实由后端随行返回（如 UpstreamModelOut 带 `upstream_enabled`/`upstream_key_count`，公开状态与 E20 不再依赖侧列表）；(b) 确有全量需求的字典用统一 “fetchAllPages(next_offset, signal, max)” hook/query，暴露 total/truncated/error，调用方不得用 `?? false` 把未知当关闭。展示型候选一律服务端分页/按需加载或虚拟化，不库存全量。
- **不要这样修**：只把 `pageSize:200` 或 `MAX_PAGE_SIZE` 塞进现有调用（只是把 50 变成 200，仍静默截断）；不要保留两套 `["upstreams"]` 手写查询再加一致性注释。
- **完成判据**：有 >50（至少 >200）条上游的测试/夹具，证明公开状态、E20 告警与真实上游一致；上游列表请求失败/加载中时公开状态不显示假的“渠道未启用”；成员候选在数百/数千模型下 DOM 节点数与请求次数有界（或虚拟化后只渲染视口），并有可在旧实现上失败、新实现通过的行为测试。

### G2 分包边界与预算：兜底合并掩盖路由私有泄漏（F4、F6）
- **现状**：`vite.config.ts:54-95` 的 `chunkStrategy` 把入口不可达的**全部** `lib/`、`components/ui/`、`generated/`、`types.ts` 归入单一 `app-core`；任何 route-private lib（如价目导入校验）都被并进去，且每条路由都至少用一个 lib，于是每条路由都静态依赖 `app-core`。与此同时 `check-bundle.mjs:95-97` 的 “首包” 只算 `index.html` 的 entry/modulepreload/stylesheet，自然看不到路由必载的 `app-core`。
- **放着会怎样**：`app-core` 会继续吸收新的业务库（报告、价目、策略、计费…），登录页首屏持续变重；任何小改都换掉整块内容哈希，回访缓存全部失效；只看 “首包 227.7KB” 会误以为仍有大量余量。
- **目标状态**：按真实依赖图/共享频次拆共享层（例如真正被多条路由使用的 api/format/ui 原语一小块，页面私有库留在页面/功能 chunk）；组件不通过 barrel 引入无关运行时。预算按“每个路由首帧实际需要的 chunk 集合”计算，至少覆盖登录、快速上手、看板，并报告每路由数字。
- **不要这样修**：把 `app-core` 阈值调大或把更多目录塞进 `UI_KIT_DIRS`；也不要退回几十个小 chunk 的旧 W10 问题而不做频次分析。
- **完成判据**：`dist` 里登录/404/看板不再共同加载价目校验或对话账本等私有模块；预算脚本输出件路由首帧集合且包含必要路由 chunk/依赖（对人为把大依赖放进共享 lib 的变异会失败）。

### G3 门禁与真实行为失配：源码字符串绿 + 浏览器矩阵红/过期（F2、F6）
- **现状**：主门禁大量用 `includes()`/正则锁实现快照；`check-ui-foundation.mjs:3276`、`3993-3995` 写着“候选不再全量渲染/由服务端按关键词分页返回”，真实组件却在 effect 中全量拉取；`check-ui-foundation.mjs:3958` 强制两栏不能有内部滚动；而 `web/tests/responsive_matrix.mjs:1862-1901,2216-2223,2298-2316` 仍按“两栏各自 60vh 内滚、`member-scroll` 存在、300 候选只渲染≤25 且页面高度<8000”断言。该矩阵是 `verify.sh --full` 条件门禁（`verify.sh:267-273,455-457`）。
- **放着会怎样**：默认/快速门禁给绿灯，`--full` 在有浏览器时却必然失败；团队会要么不信门禁，要么继续改字符串让它绿而不修行为。性能退化没有可失败的自动测试，F2/F3 这类回归会再次发生。
- **目标状态**：行为型测试优先（真实渲染/真实分页信封/组件交互或浏览器断言），源码断言只保留确实无法行为化的静态约束；任何结构性取舍（如“两栏不再各自滚动”）需同步改旧验收脚本并给替代预算断言，不能留下自相矛盾的两套期望。
- **不要这样修**：删掉过期矩阵断言而不补等价行为覆盖；或只改 `check-ui-foundation` 的字符串让它继续绿。
- **完成判据**：在旧 F2/F3 实现上新增测试会红；修复后绿；`--full` 的成员板/候选场景与主干门禁口径一致并至少有一次真实运行记录。

### G4 金额币种应随数据行显式携带（F5）
- **现状**：后端已在每个金额块返回 `currency`（如 `SpendSummaryOut.currency`，`web/src/generated/contract.ts:1785-1796`；报表同样带 `report.currency`），绝大多数组件也显式传递；但 `settings.tsx:335,343,352` 用单参 `fmtMoney()` 回落到模块缓存的“当前币种”。全站唯一隐式读点就剩这一页，却正好是最容易跨请求/跨标签时过期的地方。
- **目标状态**：展示金额一律 `fmtMoney(amount, payload.currency)`；全局 `reportCurrency()` 只服务于确实没有响应上下文的场景或干脆删除默认回落，避免缓存数据与符号错配。若要保留即时切换体验，应把币种转换绑定到数据缓存失效/更新而非只改符号。
- **完成判据**：单参 `fmtMoney/fmtSignedMicro` 调用清零（用调用点检查守住）；换币后旧缓存数据即使仍在 stale-while-revalidate 也按自身 `currency` 渲染，不发生符号错配。

## 4. 缺陷明细

### F1 [主要｜地基中] 上游字典只取默认第一页，公开状态误禁用/E20 漏报
- **证据**：读码（含后端契约）。
- **位置**：
  - `web/src/lib/use-upstreams.ts:6-11`：`controlPlane.upstreams.list()` 无分页参数，返回 `query.data ?? []`，无 error/truncated 状态。
  - `web/src/components/models/upstream-models-tab.tsx:145-161`：同 key `["upstreams"]` 同样无分页；`upstreamEnabledById.get(upstreamId) ?? false`。
  - `web/src/components/models/public-state.ts:84-93`：`!context.upstreamEnabled(row.upstream_id)` → reason=`UPSTREAM_OFF_REASON`（“上游渠道未启用，先启用所属上游渠道再切换公开状态”），`action=null`；`publicStateRowRequest`（112-120）因此不发请求，批量（132-143）计入 skipped。
  - `web/src/components/models/member-chip-flow.tsx:576,604-610`：E20 告警传给 `conditionalMultiKeyHint`（`member-chip.ts:117-150`），在 `upstreams` 里按 id/name 找不到即 `return false`。
  - 后端：`api/src/l06_api/routers_upstreams.py:162-206`（默认 `DEFAULT_PAGE_SIZE`，`fetch_page` 只返回一页）；`api/src/l06_api/deps.py:18-19`（`DEFAULT_PAGE_SIZE=50`、`ALLOWED_PAGE_SIZES=(25,50,100,200)`）；`web/src/lib/control-plane/http-adapter.ts:282-289` 忠实把无 query 请求转给后端。
- **场景与触发**：
  1. 实例有 51 个及以上上游渠道（默认排序前 50 名之外，通常包含较晚创建/被关闭置后的渠道）。
  2. 或页面刚打开列表先于上游字典返回 / 该 GET 最终失败（失败会被 `??[]` 静默吞掉；React Query 最多重试一次后仍是空数组，页面无重试入口）。
- **影响**：
  - “模型管理 › 上游模型”中，属于第 51+ 个上游、或字典请求失败时的**所有**行：即使上游已启用、行可切换，开关仍被禁用，并显示与实际相反的“上游渠道未启用”。批量设为公开/隐藏会静默跳过这些行，只报告 skipped，管理员会按错误原因去排查上游启用状态。
  - 公开模型编辑器 conditional 模式下，多密钥上游的 E20 警告漏报（真实配置风险提示消失），新选成员同样因 `upstreams.find` 找不到而不提示。
- **已有防护自检**：没有发现任何 next_offset 循环或后端随行字段；`public-state.test.ts` 只测 `upstreamEnabled` 回调语义，`member-chip-flow.test.ts:162` 与 `public-model-page.test.ts:148` 都是手塞 1 条 `["upstreams"]`，未覆盖默认分页。确属真实缺陷，不是偏好。
- **修复方向**：
  - 首选：让后端在 `UpstreamModelOut` 上随行返回 `upstream_enabled` 与 `upstream_key_count`（或专门的 E20 投影），前端不再维护侧字典；公开状态直接读行字段。
  - 过渡：统一一个 `fetchAllUpstreams`（跟随 `next_offset`，明确的截断标志，失败抛错/暴露 error），`upstreamEnabled` 对未知返回“未知/加载中”而不是 false；`["upstreams"]` 若保留必须与分页列表 key 区分语义（或改成确定的全量缓存）。
- **验证办法**：隔离栈播种 60+ 上游（前 50 之外放一个启用且有多把 key 的上游，其下建带直连别名的上游模型）；断言其公开状态开关可用、原因不是“上游渠道未启用”、批量能下发到该行；conditional 公开模型选中该上游成员时 E20 提示出现。再 mock `/api/v1/upstreams` 500/挂起，断言开关不显示假的“未启用”。

### F2 [主要｜地基中] 成员候选全量串行拉取 + 全量 DOM + 内部滚动被移除后无界拉长
- **证据**：读码 + 当前 HEAD 构建产物（`web/dist/assets/models-*.js` 属 models 页；候选逻辑源码可定位）。未做真实浏览器节点数/耗时实测。
- **位置**：
  - `web/src/components/models/member-chip-flow.tsx:377-381` 注释还写着“首屏直接展示服务端第一页（25 条）…保留票 53 的服务端分页预算”，与实现相反。
  - 同文件 `:382-439`：`MemberCandidateList` mount 时 `for pageNo < 20` 串行 `await loadRef.current({query:"", offset, pageSize: MAX_PAGE_SIZE})`；收集去重后一次性 `setItems(collected)`，任一中途失败丢弃全部已取页并只显示一行错误，无重试。
  - 同文件 `:473-547`（尤其 480-497）：`loading ? … : ul/grid.map` 把全部 items 渲染为按钮；无虚拟化、无分页“加载更多”、无高度上限。
  - `MAX_PAGE_SIZE` = `PAGE_SIZE_TIERS` 末档 200（`web/src/lib/page-size.ts:11-12`、`contract.ts:7`）。
  - `web/src/components/models/public-model-editor.tsx:82-89` 的 `loadCandidates` 固定过滤 `{enabled:true}`；后端 `routers_models.py:339-419` `list_upstream_models` 每页都做 `exact_count` + 全上游 + 全 target 计数 + availability 评估。
  - `0812150d` 删除了右栏外层 `max-h-[min(60vh,560px)] overflow-y-auto` 滚动容器（旧版行 715；现为 `:924-941` 的普通 `div`），左栏同理（现 `:761-765`）；`check-ui-foundation.mjs:3958` 还禁止它们重新带纵向滚动。
- **场景与触发**：任何有数百到数千个启用上游模型的部署，打开任意公开模型编辑页（含新建/只读用户）。即使从未点击候选区，也会在 mount 时自动触发。
- **影响**：
  - 请求瀑布：每 200 条一页串行请求，最多 20 次；300 条=2 次、1000 条=5 次、4000 条=20 次，全部返回后才显示任何候选；页内耗时叠加后端每页全表计数/评估，且失败即全空。
  - 渲染/DOM：最多 4000 个带 `Button`+状态点+事件处理的候选节点同时挂载（`xl:grid-cols-3`、小屏 2 列），首屏主线程成本、内存、后续输入/拖拽重渲染基线都显著变重。
  - 布局：右栏不再内滚，页面被候选网格无限拉长（按 3 列、每行≥36px 估算 300 条≈100 行≈3600px+，4000 条≈1300+行≈数万 px）；成员拖拽依赖页面滚动，长页面下拖到边缘自动滚动与定位都会更难用，且 `DESIGN.md:78` 仍把“公开模型自动分组候选列表”登记为内滚优化，文档与实现脱节。
- **已有防护自检**：无分页/无虚拟化/无高度上限；`AsyncCombobox` 服务端搜索确实存在，但下方同时常驻全量候选列表，属于两套并行入口。组件测试用 SSR 只渲染初始 loading 帧，不会执行 effect，因此看不到全量结果。真实。
- **修复方向**：
  - 恢复“按需、有界”：候选主路径统一走 `AsyncCombobox` 服务端搜索+“加载下一页”；若产品必须保留点选列表，则只加载一页（默认 25 或 50）并按 `next_offset` 提供显式“加载更多”，或虚拟化渲染；不要 mount 即 for 循环拉全。
  - 恢复右栏滚动约束（例如在成员板内给右栏固定最大高度并只让候选列表内滚，或把候选收进弹层/抽屉），并在 LAY 规范/门禁里同步登记该取舍。
  - 加载失败保留已得页并提供重试；对同一次 mount 的请求做去重/缓存。
- **验证办法**：组件/集成测试用 mock load 返回 3 页并记录调用参数：断言首屏只发 1 次第一页、有“加载更多”且只多取 1 页；或虚拟化后弹 DOM 的候选按钮数不随总数增长。隔离栈播种 300/1000 个启用模型，Playwright 量 `member-candidates` 内按钮数、请求次数、首屏可交互时间、`document.documentElement.scrollHeight`。旧实现上这些断言应失败。

### F3 [主要｜地基中] 分流图首次请求无节点上限，高基数全图直接进入浏览器与 Sankey
- **证据**：读码（含后端）+ 推测（未实测卡顿阈值/当前生产节点数，因为不得接触共享实例）。
- **位置**：
  - `web/src/components/dashboard/trend-panel.tsx:247-255`：`useReportsFlow({window, metric, collapse, q: serverQuery, enabled})` 未传 `topN`；`FlowParams.topN` 默认 0（`web/src/components/dashboard/use-reports.ts:143-180`）。
  - `web/src/components/dashboard/trend-panel.tsx:256-259`：只有拿回全图后才用 `flow.data.nodes.length` 设 `fullNodeCount`，`>600` 才把 `q` 交给后端；首次进入/清空搜索/换时间窗/换指标端点是 `q=""`，即取全图。
  - 前端 `flow-chart.tsx:118-222` 把全部 links 映射为 Sankey series，`[...used]` 生成全部节点；`:284-290` 每次渲染遍历全部 `node_meta`。实例只建一次是好的，但一次 `setOption` 的图规模无上界。
  - 后端 `api/src/l05_service/aggregates.py:1433` `top_n: int = 0`；`:1580-1600` `top_n>0` 才折尾，否则原样返回；`:1452-1462` 明说用于“production-scale graphs (tens of thousands of keys)”；`routers_reports.py:608,650-654` 默认 0、上限 50。即后端已提供预算工具，前端未使用。
  - 旧评估 `docs/plans/ui-spec-v3-assessment-2026-12-25.md:314` 已把“分流图未默认 topN，高基数节点上限未设”列为请求/渲染缺口；当前 HEAD 仍未关闭，且不在 DESIGN 第 22 节未关闭项中。
- **场景与触发**：时间窗内出现大量用户/密钥/公开模型/上游模型组合（多租户或大量 API Key；后端注释的目标规模是上万密钥），用户切到“分流”视图或换时间窗/指标/还原搜索。节点可能远超 600。
- **影响**：全量 flow 响应（节点+边+node_meta）传输/JSON 解析；主线程对每边构造 gradient lineStyle、Sankey 布局（多轮迭代）与 canvas 绘制；进度条未出现前页面可能长时间无响应或卡死，切走才恢复。搜索的服务端窄化只在已经付出一次全图之后才生效，救不了首次进入。
- **已有防护自检**：`enabled` 仅在隐藏阶段<2 时停查；`keepPreviousData` 不限制大小；没有默认 topN、没有节点上限、没有分阶段加载或 worker。真实风险，严重度取决于部署基数，故作主要但明确未量阈值。
- **修复方向**：后端和前端共同约定默认/显式上限：`TrendPanel` 始终传 `topN`（例如首屏+普通搜索用 20/30 或 50，取决于阶段可读性），并提供“显示更多/查看全部”降级与“已折叠 N 个”说明（后端已返回 `folded` 字段可核）；前端初次请求就到顶，避免先拉全图。同时保留搜索在 topN 之前（后端顺序已是 q→top_n），可对大图直接用服务端 q 而不必等 `fullNodeCount`。`FlowChart` 可考虑对 > 若干千节点的边降级（去 gradient/简化标签）或要求用户收窄。
- **验证办法**：隔离栈/数据库造 600、3000 个 key 的调用路径（或用只读 fixture），比较带/不带 topN 的 flow 响应字节数、前端 `performance` 到可交互时间与长任务；断言默认请求 URL 必须含 `top_n`，以及节点/边数受上限约束。单测断言 TrendPanel 发出的参数包含 topN。

### F4 [次要｜地基中] `app-core` 兜底分包 + 首屏预算漏计，实际每路由必载大块路由私有代码
- **证据**：实测（只读 dist 分析，当前源无更新文件）+ 读码。
- **位置**：`web/vite.config.ts:54-95`（`:69-90` 所有非 pages 的 `lib/`、`components/ui/`、`generated/`、`types.ts` 不在 entryReachable 就全归 `app-core`）；`web/scripts/bundle-budget.mjs:79-93`（dashboard 预加载解析）；`web/scripts/check-bundle.mjs:95-97,105-108`（firstLoad 只由 index.html 决定）。
- **实测数据**（`cd web && node scripts/check-bundle.mjs` 原样输出摘要）：
  - PASS：首包 gzip 227.7KB；看板页（含毛利块）gzip 499.7KB / br 424.7KB；chunk 38 个；`app-core-DuMwNRL6.js` raw 194.6KB / gzip 63.3KB。
  - 入口 `__vite__mapDeps` 抽出：login、not-found、quick-start、dashboard、logs、playground、models、upstreams、upstream_detail、client_keys、audits、gateway-policies、users、settings、ops_settings **全部**依赖 `app-core`；chunk 静态 import 列表也确认 login/not-found/dashboard/quick-start 直接 `from"./app-core-…js"`。
  - 内容抽查：只在价目导入组件使用的校验串（“未知上游模型 id”“模型名重名歧义”，源在 `web/src/lib/pricing/document.ts:150-164`）出现在 `app-core`，而 **不在** `models-D9Ye65gG.js`；对话发送错误文案（`web/src/lib/chat/send-turn.ts:32,132`）同样在 `app-core`，`playground` chunk 内为 0。即路由私有运行时代码被所有路由（含登录/404）下载并解析。
- **影响**：
  - 登录页真实首帧所需 JS ≈ 首包 227.7 + login 12.1KB raw/4.5KB gzip + app-core 63.3KB gzip ≈ **295.5KB gzip**，比门禁报告的 227.7KB 多约 30%；404/登录也被迫解析全部 lib。首屏门禁的 512KB 阈值对这 63KB 的继续膨胀完全没有感测。
  - `app-core` 的 content hash 覆盖全部 lib：任何页面私有库的一行改动都会让所有回访用户重新下载整块 63.3KB gzip（缓存粒度最差），而不是只失效所属路由 chunk。
  - 维护者注释把合并原因归为“避免几十个小 chunk 循环依赖”，但解法把“共享”与“仅页面用”混为一谈；后续每加一个业务 lib 都自动进入首屏，架构会继续变重。
- **已有防护自检**：首包阈值 512KB（`check-bundle.mjs:51-55`），dashboard 预算 500KB br 已包含 app-core；单 chunk ≤400KB 不会报警。dashboard 尚余 br 75KB，但 login/其他路由无预算。确为真实成本与门禁盲区，非风格偏好。
- **修复方向**：在 `chunkStrategy` 不再把全部 lib 并入 app-core：按模块被哪些入口/路由共享划分；真正 entry-reachable 的已在 app-shell。路由私有 lib 让 Rollup 归入对应 lazy chunk；共享 ui 基元可单独稳定 chunk（注意循环依赖由依赖图而非大杂烩解决）。预算脚本应计算每个首批路由（至少 login/quick-start/dashboard）的实际首帧资源集合并设阈值，文本输出同时给出“HTML 首包”和“登录/路由首帧”。
- **验证办法**：重建后断言 `login` 的依赖集合不含价目校验/对话账本等私有库；人为在 `lib/pricing/document.ts` 加一个仅该模块用的长字符串，`app-core` hash/大小不变而 models 相关 chunk 变化；预算脚本对把 100KB 未用库塞进共享 lib 的变异失败。

### F5 [次要｜地基低→中] “我的花费”忽略响应自带 `currency`，换币后 stale 数据或跨标签会显示错符号
- **证据**：读码 + 推测（依赖 React Query 陈旧数据先展示的语义与多标签场景；未做真实浏览器计时）。
- **位置**：
  - `web/src/pages/settings.tsx:282-286`：`queryKey:["bills","my-spend","30d","self"]`（不含币种），queryFn 返回 `MySpendOut`，`summary` 按契约带 `currency`（`web/src/generated/contract.ts:1785-1796`；后端 `api/src/l06_api/responses/ops.py:377-387,424-439`，实际计算按报表币种/汇率，`routers_bills.py:20-41`）。
  - `web/src/pages/settings.tsx:335,343,352`：单参 `fmtMoney(stats.charge_micro / cost_micro / margin_micro)`，币种不取 `stats.currency`，而走 `currencySymbol()` → `reportCurrency()`（`web/src/lib/format.ts:197-199,223-234`）。
  - `web/src/lib/report-currency.ts:22-25,41-45` 读/改唯一 bootstrap 缓存；`web/src/pages/ops_settings.tsx:436-441` 保存新币种后立即 `commitReportCurrency` 再 `invalidateQueries()`；单测 `report-currency.test.ts:63-77` 明确只改 bootstrap、不动其他查询缓存。
- **触发与影响**：
  1. 同标签：管理员保存新报表币种（如 USD→CNY），随后进入“用户设置 · 我的花费”。此前访问过留下的 `my-spend` 数据仍在缓存（已 invalidated 但 React Query 默认 stale-while-revalidate 会先返回旧数据再后台重取）。旧数值（USD 口径）配新符号 `¥`，直到重取完成；网络慢/失败期间错标持续，若失败则页面转错误态（`:301-318`）结束错标。
  2. 跨标签/跨会话：标签 A 改币种，标签 B 的 QueryClient/bootstrap 仍是旧 `report_currency`（无 polling、`refetchOnWindowFocus:false`；bootstrap detail staleTime 60s 仅对新挂载/失效后重取有意义）。标签 B 打开我的花费时后端按新币种返回数值与 `stats.currency`，但页面仍用旧全局符号渲染，**持久错标**直到 B 刷新/重新登录。
  - 金额本身是数字，错的是币种符号；对财务展示是真实语义错误。影响仅该卡片（全站其余 fmtMoney 调用均显式传币种，已 grep 确认）。
- **修复方向**：`fmtMoney(..., stats.currency)` 三处，并删除或限制单参回落；如需当前标签即时切换更彻底，可在 currency 变化时移除依赖旧币种的查询数据而不只是 invalidate。加单测：bootstrap USD 而 `stats.currency=CNY` 时必须显示 `¥`；换币后旧缓存存在时按行内 currency。
- **验证办法**：vitest 渲染/格式断言 + Playwright 两标签：A 保存 CNY，B 打开我的花费断言符号与 `stats.currency` 一致；或契约测试禁止金额组件的单参 fmtMoney。

### F6 [次要｜地基中] 响应式矩阵按旧成员板/旧候选预算断言，门禁期望与实际相反
- **证据**：读码（静态确认选择器/断言在当前源码不存在对应实现；未实际跑矩阵，因为需要浏览器与隔离站）。
- **位置**：
  - `web/tests/responsive_matrix.mjs:1862-1901`：成员编排断言“两栏各自内部滚动、列头固定在滚动区外”，查找 `[data-slot="member-scroll"]` 并断言 `overflowY auto/scroll`、高度≤min(60vh,560px)；当前 `member-chip-flow.tsx` 已无 `member-scroll`（grep 仅剩注释/无该 data-slot），`check-ui-foundation.mjs:3958` 反而断言禁止 `member-(list|candidates)` 带 `overflow-y-auto`。
  - `web/tests/responsive_matrix.mjs:2216-2223,2283-2288`：候选搜索入口必须存在于 `member-board-right [data-slot="member-scroll"]` 之外，必然取不到 scroll → `Boolean(trigger && scroll && …)` 为 false → 失败。
  - `web/tests/responsive_matrix.mjs:2298-2316`：大列表预算仍期望 300 个候选时“只渲染≤25 条、有加载下一页、docHeight<8000”；当前 `MemberCandidateList` 无“加载下一页”（只有 AsyncCombobox 内部），且 mount 自动取全 300 并全部渲染，页面高度预期超过旧阈值。
  - 相关：`web/src/components/models/member-chip-flow.tsx:377-380` 注释仍描述旧的“第一页 25 条”；`check-ui-foundation.mjs:3276,3993-3995` 用源码包含 AsyncCombobox 等断言称“服务端分页、候选不再全量渲染”，与 :396-425 的实际 for 循环矛盾，因此默认源码门禁给绿。
  - 执行档位：`verify.sh:267-273,455-457` 把 `checks-responsive-matrix` 放进 `--full` 条件计划；普通/--fast 不会暴露这些失败。
- **影响**：任何真跑 `--full` 且有 Edge/Chrome 的环境会失败；同时若有人为了绿而简单更新选择器，仍没有行为测试阻止 F2 的全量渲染回归。反馈信号不可信，比单个测试失败更伤地基。
- **修复方向**：随新布局重写这些段落：把“两栏各自 60vh 内滚”改为新的可验证不变量（如单页唯一滚动区、列头非 sticky 但有界；右栏候选必须自身有界或虚拟化、页面高度不随模型数线性爆炸）；保留 300 模型的大列表压力场景作为行为预算；`check-ui-foundation` 去掉与实现相反的描述性断言，或将其改为调用行为测试。`DESIGN.md:78` 关于“公开模型自动分组候选列表”的内滚登记也需同步（现状已改）。
- **验证办法**：修复 F2 后跑 `node web/tests/responsive_matrix.mjs --dist <隔离构建>` 或对应 Playwright 验收并留回执；新增行为测试在旧 F2 实现上必须失败。

### F7 [次要｜地基低] 时间范围校验错误只有视觉标记：未 `aria-describedby`、无 live 播报
- **证据**：读码。
- **位置**：`web/src/components/time-range-picker/time-range-picker.tsx:87-97`（非法时不发布且无返回值/焦点管理）；`:144-152` 计算 `draftError`；`:254-270` 两个 time Input 仅 `aria-invalid={draftError !== null}`（以及视觉 `border-danger`），无 `aria-describedby`/误 role；`:297` `<p …text-danger-text>{draftError}</p>` 无 `role="alert"`/`aria-live`，`<p>` 也没有 id。
- **触发**：键盘/读屏用户把结束时刻设到开始之前，或选超过 366 天的跨度（或“此刻/零点”在某些边界被拒绝，`pickNow/pickMidnight` 静默 return）。
- **影响**：视觉用户能看到红字；读屏通常只在再次聚焦输入时播报“无效”，听不到具体原因；查询保持旧窗口，用户难以理解为什么不生效。`0812150d` 还移除了原先进通知中心的那条反馈（门禁 `check-dashboard-date-guard.mjs` 相应删断言），现在页内唯一提示就是这条未关联的文本。
- **修复方向**：`<p id={errorId} role="status" aria-live="polite">`（或 `role="alert"` 对即时错误），两个 Input `aria-describedby={draftError ? errorId : undefined}`；如产品允许，把错误定位给触发控件；“此刻/零点”被拒时也应呈现同一错误而不是静默 return。
- **验证办法**：Testing Library/axe 或 Playwright 的 accessibility snapshot：输入非法时刻后断言 `aria-describedby` 指向含具体原因的节点且 live region 内容变化；读屏手工抽检为未验证项。

### F8 [次要｜地基低] 粗指针 ≥1024px：成员行“移除”按钮 44px 最小宽溢出 32px 列，压入成员/上游列
- **证据**：读码 + 推测（CSS 规则与列宽可直接算出 12px 溢出；未在真实粗指针设备截图像素，因为不操作桌面/共享栈）。
- **位置**：
  - `web/src/index.css:668-688`：`@media (pointer:coarse)` 下 `button,[role=button]{min-height:2.75rem}` 且 `button,[role=button]{min-width:2.75rem}`（44px）。
  - `web/src/components/models/member-chip-flow.tsx:64`：`ROW_GRID = "lg:grid-cols-[2rem_4.5rem_4.5rem_minmax(6.5rem,1fr)_minmax(0,1.15fr)_2rem]`，最后一列 2rem=32px。
  - `web/src/index.css:729-734`：粗指针且 `min-width:64rem` 时只把第一列改成 2.75rem，其余含末列 2rem 不变。
  - `web/src/components/models/member-chip-flow.tsx:268-280`：移除按钮 `Button size="sm" className="shrink-0 …"`，无宽度上限/无伪元素热区；其父 cell `flex items-center justify-end`（:268）。
- **影响**：在触屏笔记本/横屏平板等 `(pointer:coarse)` 且视口≥1024px 的设备上，移除按钮实际占 44px 宽于 32px 轨道，`justify-end` 使溢出向左 12px，DOM 顺序在后的按钮绘制在成员/上游列右侧之上，可能遮住标签尾部或“不会下发/末位兜底”徽标的一部分，并让点击热区与视觉列错位。粗指针第一列已专门让位（注释 `:729`），说明这是同一问题的遗漏面。
- **修复方向**：粗指针覆盖里把末列也扩为 `2.75rem`（并同步窄断点），或像 checkbox/switch 一样保持 32px 视觉按钮、用 `::after` 绝对定位伪元素扩到 44px 热区而不占布局；给成员列留出相应 gap。不要靠 `overflow-hidden` 裁掉按钮。
- **验证办法**：真实触屏设备或 DevTools 强制 `pointer:coarse` + 1024/1280px 截图与 getBoundingClientRect：remove 按钮矩形不得越出自身列，命中测试确认不覆盖标签/徽标可点区域；键盘/触控回归各跑一次拖拽/删除。

## 5. 结构结论（有代价的架构观察）

1. **依赖方向门禁只覆盖一半层级**：`check-dependency-direction.mjs` 仅检查 `ui`/`lib` 的反向 import，`components` 业务目录之间、页面与业务组件之间没有规则；当前 grep 未发现 pages 被非页面源码引用，`lib→components` 只剩登记在案的 8 条（ARC-01/交底），但 `lib/` 同时容纳纯数据层、HTTP 控制面、React hooks 与渲染组件（`save-feedback/*.tsx`、`use-dialog-draft-guard.tsx`），是 `chunkStrategy` 把全部 lib 当共享层的根源之一。代价：每新增一个跨域 hook 都可能扩张 `app-core` 或违反依赖门禁；建议把“纯数据/协议”与“UI hooks/渲染”分开命名目录，并让分包按功能域而不是 `lib/` 通配。
2. **类型别名把 GET 与 PATCH 响应并集化**：`web/src/types.ts:69-76` 让 `PublicModel = PublicModelPatchOut`、`UpstreamModel = UpstreamModelPatchOut`，但列表/详情实际返回的是没有 `window_skip/reprice` 的 `PublicModelOut`/`UpstreamModelOut`（对比 `generated/contract.ts:2117-2142,2162-2189` 与 routers `response_model` 行 299/337/805/853）。当前消费点（`batch-price-dialog.tsx:105`、`upstream-prices.tsx:179` 等）只对 PATCH 返回结果读这些字段，所以**当前未发现因此产生的运行时错误**；但类型系统声称列表行必有这些字段，后来人在表格行直接 `row.reprice`/`row.window_skip.…` 不会被 tsc 拦住，会得到 undefined 崩溃。代价修复成本低：拆成 `UpstreamModelRow = UpstreamModelOut` 与 `UpstreamModelSaved = UpstreamModelPatchOut`（或生成可空/可选联合），在读取处收敛。列为结构风险/后续工单，不单列为缺陷。
3. **ECharts 生命周期实现有两份**：`dashboard/echart.tsx:21-47`（EChart 封装 dispose 在 element effect cleanup）与 `dashboard/flow-chart.tsx:84-268`（自带一份 init/observer/click/dispose，另用独立 cleanup effect）。当前两处都正确解绑 ResizeObserver、click、dispose，未发现确定的泄漏/StrictMode 崩溃（读码）；但每加一种图（漏斗、仪表盘等）都要再复制一遍，且 FlowChart 注释“实例复用不 dispose”与它实际卸载时 dispose 的代码已不一致（注释误导读代码者）。建议把 EChart 扩成可注入事件/自定义 init 的公共 wrapper，FlowChart 复用之；属于结构整理，不挤进本轮缺陷。
4. **注释/文档与实现漂移面较大**：除 F2/F6 的成员注释外，`use-reports.ts:44-45` 声称分流时停掉 timeseries 但唯一调用方 `dashboard.tsx:60` 从未传 `enabled`（KPI 仍依赖 series，故不构成浪费，仅注释失真）；`query-options.ts:8-10` 说 retry 由 main.tsx 接入实际在 query-client.ts。这些单独无用户伤害，但会误导修复者，建议随改动顺手校真。

## 6. 线索、待拍板与覆盖范围

### 待拍板
- **F3 的默认 `topN` 取值与交互**：阶段可读性（每段最多显示多少节点/是否折叠为 other）是产品决策，需维护者定默认值与“查看全部”的边界；本报告只确认“首屏默认无上限”是性能缺陷。
- **F2 的候选主路径**：保留“右栏常驻点选列表”还是统一收进 AsyncCombobox 弹层？若保留，是否有界内滚（需在 LAY-20/单滚动区规则中登记例外）或虚拟化，取舍交产品/规范维护者；性能上两者都必须有界。
- **F4 是否保留 `app-core` 名称**：修复只需改分桶归属；是否借机把 `lib` 拆为 `shared/` 与功能域目录属于架构路线，影响 import 路径与依赖门禁，建议单独拍板。

### 线索（未升级为缺陷，证据不足或当前无伤害）
- settings my-spend 是唯一隐式币种读点；`fmtSignedMicro` 调用均显式。可加一个 lint/测试守住。
- 后端 `api/src/l06_api/routers_models.py:395-419` 每页 list_upstream_models 都做全表 target 计数/availability，若 F2 改成多页仍会放大后端成本；修复 F2 后如仍有多页访问，建议后端侧一并评估（属后端范围）。同文件 `list_model_targets` tiebreak 改为 position 与前端提交顺序契约已对齐，本轮未发现新的前后端 position 契约缺口。
- `notification-read.ts:81-123` 用模块级数组 + `useSyncExternalStore`，同标签多组件同步正确；未监听跨标签 `storage` 事件，若产品要求多标签已读即时同步可作为低优先级体验项（不属本轮已确认伤害）。
- `AsyncCombobox` 控制器（`lib/async-option-search.ts:59-196`）序号淘汰、abort、loadMore 失败保留已有选项的逻辑经读码检查正确；成员候选组件没有复用它，而是自写了一套更弱的加载器（F2 的成因之一）。
- `GlobalSearch` 五类搜索、命令面板、日志/审计/用户/密钥等主列表均走服务端分页与 URL state；抽查未发现新的“客户端拿一页当全量”之外的同类问题。`roles.list()` 无分页参数但后端 `routers_roles.py:63-70` 明确一次性返回全部角色，不是同一缺陷。
- 刷新首屏预取 `main.tsx:17` 对未登录直接打开受保护深链会先下载该页重 chunk（如看板 echarts）再被重定向登录；属小优化点（可等 bootstrap 结果或仅预取 login），未单列。

### 覆盖范围
| 面 | 结论 |
|---|---|
| **有发现** | 成员候选加载/渲染（F2/F6）、上游列表字典截断与公开状态/E20（F1）、看板分流 ECharts 大响应（F3）、构建分包与首屏预算（F4）、个人花费币种显示（F5）、时间范围选择器错误可访问性（F7）、粗指针成员行 CSS（F8）、响应式矩阵与 UI 源码门禁漂移（F6）。 |
| **查过没发现新伤害** | 唯一 QueryClient 与 retry 接线、report-currency 真源收敛（残余见 F5）；notification-store 删除无生产引用；EChart 封装与 FlowChart 的 dispose、ResizeObserver、事件解绑；TrendPlot/热力图/毛利块 option 构造与 tooltip HTML 转义（series-tooltip 有 escapeHtml，money 两系列不错误相加）；React Query 轮询点仅 9 处且都走 queryOptions.poll，未发现重复定时器；成员拖拽的 pointer capture/键盘/aria-live 逻辑与 swapMemberSlots 稳定排序；AsyncCombobox 竞态控制；依赖方向门禁当前无清单外违规（范围边界见第 5 节）。 |
| **未查/未实测** | 全站真实浏览器 axe、200% 缩放、屏幕阅读器、真实粗指针设备像素（F8 为推算）；RUM/真实生产节点数与耗时（F3 阈值未量，F2 未在真实数据测时长）；移动端软键盘/IME 与各浏览器差异；全量 Vitest/tsc/ESLint/生产重建重跑（仅只读既有构建与脚本）；`web/dist` 以外的发布产物/网关压缩/CDN 缓存行为；后端主体（另由后端审计负责）；所有共享 pre/数据库/Docker/WSL 实例未接触。 |

## 7. 给实施者（建议顺序与验收入口）

1. **F1（先做，改动小）**：先在 `upstream-models-tab.tsx` / `useUpstreams` 或后端响应补 `upstream_enabled`（首选）并加“>50 上游 + 第 51 个+模型可见可切换 + E20 提示”的集成测试；顺带把 `get() ?? false` 改为“未知不判关闭”。验收：旧实现上该测试失败（可把 pageSize 强制回默认验证），新实现通过；失败注入不出现假“渠道未启用”。
2. **F2 + F6 一起做**：先写会失败的测试/矩阵段落（首屏只取一页、有界 DOM/高度、候选失败可重试），再改 `MemberCandidateList` 与右栏容器；同步更新 `check-ui-foundation` 相反描述、`responsive_matrix.mjs` 旧 `member-scroll`/25 条断言、`DESIGN.md:78`。验收：旧 300/1000 候选场景测试红、修复后绿，`--full` 对应场景实跑留回执。
3. **F3**：给 `TrendPanel` 默认传 `topN`（值待拍板），在请求层/组件测试断言参数与节点上限；用隔离夹具造高基数路径，量请求大小与浏览器长任务。验收：无 `top_n` 的请求不再从默认分流视图发出。
4. **F4**：调整 `vite.config.ts` 分桶并让预算按路由首帧全量计算；用“给价目校验加独有长串只影响 models chunk”的变异测试证明边界。不要只改阈值。
5. **F5**：三处 `fmtMoney(..., stats.currency)` + 契约测试禁止单参；补换币后 stale/跨标签用例。
6. **F7/F8**：a11y 关联与 live region；粗指针末列/热区修复并用真实渲染测量。均可在隔离环境独立完成。
7. **类型/结构债**：单开票拆 `types.ts` 的 PatchOut 并集、抽出 ECharts 公共 wrapper、清理失真注释；不要与上述行为修复混成一个大改而降低可验证性。

> 自检声明：本报告对每条发现都核对了现有防护（见各条“已有防护自检”），无证据的项已降级为线索/未查；未把 DESIGN.md 已登记未关闭项（ERR-01、RED-02、ARC-01 等）重复计为新发现；DEPRECATED/历史评估只作为 F3 线索旁证，结论均以当前 HEAD 0812150d 源码为准。
