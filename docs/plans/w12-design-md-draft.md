# 设计登记（驭流 Slipstream 管理台）

采用《Web 界面设计与开发规范》v2.1，出处是本仓库的 `docs/UI-DESIGN-SPEC.md`。本文件只登记本项目的取值、例外和项目专有的做法；行为规则以规范为准，这里不重复。条款的三档硬度见规范 0.2。

> 这是草稿（W12 交底 `docs/plans/w12-ui-spec-landing.md` 的工作包甲）。按这一波做完以后的状态写。带【待填】【待核】与「待核」的地方由工作包甲填实核对，然后复制为仓库根目录的 `DESIGN.md`，本文件随后删除。

## 1. 站点类型与页面清单

站点类型：应用型。本项目的站点是管理台。页面族按规范 6.3。

下表按 `web/src/routes.ts` 的路由顺序排，共 18 条，与 `ops/checks/routes.json` 的 `routes` 条数一致。页面名照路由标题写。页面族是初判；滚动归属看的是各页的根节点与实现。标「待核」的主操作要对着页面的主按钮核。

| 页面 | 路径 | 页面族 | 唯一主操作 | 滚动归属 |
|---|---|---|---|---|
| 登录 | `/login` | 表单页（不带外壳，规范 20.5） | 登录 | 不套外壳，内容超出时文档滚动 |
| 快速上手 | `/` | 内容页 | 无 | 页面内容区滚动 |
| 数据看板 | `/dashboard` | 仪表盘 | 无 | 页面内容区滚动，页头固定 |
| 使用日志 | `/logs` | 列表页 | 无 | 页面不滚，表体内部滚动 |
| 上游渠道 | `/upstreams` | 列表页 | 新建上游 | 页面不滚，表体内部滚动 |
| 上游详情 | `/upstreams/:id` | 表单页 | 待核 | 页面内容区滚动 |
| 模型管理 | `/models` | 列表页 | 待核 | 页面不滚，表体内部滚动；价目页签是登记例外（第 6 节） |
| 编辑公开模型 | `/models/public/:id` | 表单页 | 待核 | 页面内容区滚动 |
| 模型试验 | `/playground` | 工作台 | 发送 | 宽屏：参数区固定，结果区内部滚动；窄屏整页滚动 |
| 连接密钥 | `/client-keys` | 列表页 | 签发密钥 | 页面不滚，表体内部滚动 |
| 用户管理 | `/users` | 列表页 | 新建用户 | 页面不滚；每个页签里的表体内部滚动 |
| 网关策略 | `/gateway-policies` | 表单页 | 保存并下发 | 页面不滚；页签内容区固定高度，页签内滚动（登记，第 6 节） |
| 审计日志 | `/audits` | 列表页 | 无 | 页面不滚，表体内部滚动 |
| 用户设置 | `/settings/:section` | 表单页 | 待核 | 页面内容区滚动 |
| 运营设置 | `/ops-settings/:section` | 表单页 | 待核 | 页面内容区滚动 |
| 用户设置旧入口 | `/settings` | 同 `/settings/:section`（同一个页面组件） | 同上 | 同上 |
| 运营设置旧入口 | `/ops-settings` | 同 `/ops-settings/:section`（同一个页面组件） | 同上 | 同上 |
| 404 | `*` | 内容页 | 无 | 页面内容区滚动 |

项目里没有详情页、门面页这两个族的页面。`web/src/pages/roles.tsx` 与 `web/src/pages/config_revisions.tsx` 不是路由页面，分别是用户管理、网关策略里的页签，归所在页面的族。页面文件共 17 个：15 个路由页面组件，加这两个页签。

## 2. token 文件

`web/src/index.css`。取值只在那一处维护，这里不抄第二份。与规范推荐值不同的项：

【待填：按交底 §1.4 比对后列出，每项写「规范值 / 本项目值 / 对应的 token」】

## 3. 技术栈

与规范 0.9 的推荐一致，没有等价替换：

- React 19、TypeScript 5、Vite 7、Tailwind CSS 4（`@tailwindcss/vite`）。
- 原语层在 `web/src/components/ui`：Radix 原语逐包引入（`@radix-ui/react-*`），加 `class-variance-authority` 与 `tailwind-merge`。没有用 shadcn 的命令行工具，组件由本项目自己维护。
- 路由 `react-router-dom` 7；数据请求 `@tanstack/react-query` 5；表格 `@tanstack/react-table` 8；提示 `sonner` 2；图标 `lucide-react`；图表 `echarts` 6。

## 4. 字体与图标

- 字体：系统字体栈，不加载网络字体。`--font-sans: Inter, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif`；`--font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Consolas, monospace`。定义在 `web/src/index.css`。
- 图标库：`lucide-react`，全站只有这一个库，没有自写 svg。
- 映射表：`web/src/lib/icons.ts`（`ACTION_ICONS` 是动词到图标，`ACTION_TONES` 是动词到语义色）；看板八卡在 `web/src/lib/metric-icons.ts`。
- 线宽：2，即规范默认值，没有偏离。全站只走库的默认值，不写显式线宽。
- 尺寸：规范的四档是 12、16、20、24。本项目登记一处偏离：图标跟着 13 至 14 号文字出现时（表格行内动作、工具条按钮）用 14；其余按规范四档。
- 品牌标识与自定义图标：没有。

## 5. 品牌方向

只登记一处：

- 登录页（`web/src/pages/login.tsx`）：全宽左右分栏，左侧是品牌色渐层加多层静态柔光，右侧是无卡片的登录表单。验收以截图取样为准，用例在 `ops/checks/acceptance/w7_login_gradient.mjs`，静态断言在 `web/scripts/check-ui-foundation.mjs` 的登录断言组。

其余页面没有登记品牌方向，按规范 2.6 执行。另有两处渐变是有意的设计，不属于品牌方向：看板分流图的连线渐变（`web/src/components/dashboard/flow-chart.tsx`，透明度 0.26）和 1px 网格背景线（`web/src/index.css`）。

## 6. 内部滚动登记

按规范 6.2 的判定顺序，本项目登记了这几处内部滚动：

| 位置 | 属于哪一类 | 做法 |
|---|---|---|
| 列表页的表格表体 | 表格表体 | `<DataTable fill>` 与 `<ModelsTable fill>`：表体 `min-h-0 flex-1 overflow-y-auto`，分页条 `shrink-0` |
| 侧栏导航树 | 固定高度的侧栏 | 侧栏自身滚动 |
| 上游模型抽屉（`web/src/components/models/upstream-model-drawer.tsx`） | 浮层 | 右侧满高，内部滚动，底栏固定 |
| 页签页的页签内容区（用户管理、网关策略） | 登记例外 | `Tabs fill`：页签内容区 `min-h-0 flex-1 overflow-hidden`，高度固定；里面的表格或表单各自滚动 |
| 模型试验的结果区、参数面板、会话列表 | 持续追加的流式内容（结果区）与固定高度的面板 | 各自 `overflow-y-auto`：`web/src/pages/playground.tsx`、`web/src/components/playground/params-panel.tsx`、`web/src/components/playground/session-list.tsx`；窄屏下改为整页滚动 |
| 模型页「价目」页签 | 登记例外 | 三张表各自带分页，滚动收进 `data-slot="pricing-sections"` 容器，每段表体上限 `min(var(--table-responsive-max-height), 30vh)`（ADR-050） |

一屏页面的配方（W11，ADR-050；「一屏」指页面不滚、`main` 的 `scrollHeight === clientHeight`）：页面根 `flex h-full min-h-0 flex-col gap-4`；页头、筛选行、工具条 `shrink-0`。列表页都套一屏；带页签的页面根节点也套一屏，滚动收在页签内容区里。其余页面不套，保持页面内容区滚动。页签条一律换行，不横向滚动（`TabBar` 没有 `scrollable` 参数）。

## 7. 反馈策略

- Toaster：右上，偏移 top 80、right 16（顶栏 64 加间距 16），同屏最多 3 条，关闭按钮常驻。取值在 `web/src/lib/toast-policy.ts`。
- 时长：成功与信息类 3 秒；错误类与警示类 8 秒（ADR-052）。撤回：不提供。
- 通知中心只收需要处理的事：数据源 `GET /api/v1/notifications`，三类筛选（配置、计费、运行），已读状态只存浏览器（`slipstream.notification-read.v1`，最多 500 条），每 60 秒拉取。登录成功、保存成功、复制成功只弹提示，不进通知中心（ADR-044）。
- 保存生效的等待提示：`SAVE_SLOW_AFTER_MS = 1000`，超过 1 秒显示「正在等基座网关确认，最长 30 秒」。

## 8. 确认清单

- 普通确认三处：删除上游渠道（列表与详情各一处，同一语义）；删除用户；回滚配置到旧版本。
- 强确认：没有。
- 其余一律无确认，包括批量删除、重置密钥与密码、保存策略、保存或导入价目。
- 不属于业务操作确认、予以保留的一项：关闭或切换会丢掉未保存的改动时，先问一句「放弃修改？」。它有五处实现：两个共享钩子（`useDialogDraftGuard`、`useDirtyGuard`），加三处页面自己写的确认（`web/src/components/models/upstream-model-drawer.tsx`、`web/src/components/roles/role-drawer.tsx`、`web/src/pages/upstream_detail.tsx` 切页签时）。文案必须写明关闭后将丢失（ADR-044）。

## 9. 反馈文案

通则见规范第 10 章。下面是本项目的落地写法（ADR-044）：

- 保存按钮标签：`保存` → `正在生效` → `已生效` 或 `这次没有生效`。与规范 10.4 的写法不同，以这里为准，登记为项目偏离。失败时按钮旁保留原因，不把错误只放在提示里。
- 失败文案以「这次没有生效」开头，后面接后端给的中文原因；后端只给了状态码时用中文兜底。
- 后台延迟写明：报表页标题旁写「数据随用量回流更新（默认 10 秒，可在运营设置调整）」；日志页写明默认约 10 秒回流一次。
- 只读字段写明由谁决定、去哪里改。例如模型试验的「思考等级（只读）」注明由模型登记决定，按钮是「去模型管理」。
- 四类反馈：版本冲突（409）说明别人已经改过，并给「加载最新内容」；重名指明字段与值，挂在字段旁；请求写错（422）逐行列出「字段：原因」；改价后的成功提示写明补算条数、补扣金额、余额不足已停用的用户数。余额不足时列表显示「余额不足，调用已停」。
- 用词（ADR-052）：**撤销**指把没保存的改动改回已保存的值；这件事不再叫「恢复」。界面上现有的「恢复」「恢复全部」（脏字段原语的文案）与回滚确认里的「可再次回滚撤销」是待统一的用词，另立一波处理。
- 回归时优先搜四样：`disabled={` 后面没有解释的按钮；`toast.success("已` 开头却不说去向的提示；直接拼 `error.message` 的英文原话；`ConfirmDialog` 的新增用法。

## 10. 表格与卡片

- 凡表必有列设置（显示与隐藏列，持久化到 localStorage，key 是 `slipstream.cols.<page>`，带「恢复默认」）。无列可隐的极简表例外，要在代码注释里写明。
- 默认排序是时间倒序；可排序列点击表头循环升、降、取消。
- 两行式行高 52（最小高度），用 `rowHeight="two-line"`。已接线的页面：使用日志、上游渠道、上游详情的模型表、模型管理两张表、价目三表、角色、上游详情的密钥裸表。单行表不强制。
- 数值列的表头与表体同时右对齐并等宽（列定义里的 `numeric`），不由页面手写。
- 有启用、关闭这类行操作的表格不设状态列：状态由行底色、操作文案和名字旁的状态图标表达；模型只在状态不是正常时显示 `StatusIcon`（词表「状态图标」）。
- 卡片内边距两档：默认 24，紧凑 16（`Card` 的 `size`）。已批准的例外：设置网格 `web/src/components/settings/tile.tsx` 用 12。
- 图表轴标签字号 12。

## 11. 看板八卡

八张卡的清单在 `web/src/components/dashboard/metric-cards.tsx`：请求量、词元、缓存、费用、成本与毛利率、P50 延迟、RPM、TPM。不新增卡片。每卡一个分类色的图形。右栏是一条 260px 的轨道，宽度常量在 `web/src/components/dashboard/rail.ts`（ADR-050）。

## 12. 数字格式

单一来源是 `web/src/lib/format.ts`，页面不得自写 `toFixed`、`toLocaleString`。括号里是对应的函数名。

| 场景 | 规则 |
|---|---|
| 计数、词元、TPM、尝试次数 | 千分位整数（`fmtInt`）；卡片与表格不缩写 |
| 图表轴 | 只有坐标轴允许 K / M / B 紧凑格式，只留整数（`fmtCount`） |
| RPM | 2 位小数（`fmtRpm`） |
| 百分比 | 1 位小数；`fmtPct` 收 0 至 1 的比例，`fmtPctPoint` 收已经是百分数的值 |
| 缓存命中率 | 缓 ÷（入 + 缓），口径见词表 §5 |
| 金额（表格、汇总、指标卡） | 2 位小数（`fmtMoney`）；未配置显示「-」，不渲染 0 |
| 单请求金额 | 最多 6 位小数，去掉末尾 0（`fmtMoneyExact`） |
| 均值与汇总 | 2 位小数（`fmtMoneyAvg`） |
| 单价 | 2 位小数；小于 0.01 时升到 4 位（`fmtPriceAmount`、`fmtPricePerM`、`fmtUnitPriceMicro`） |
| 延迟 | 秒，2 位小数 |
| 吞吐 | 1 位小数加 `t/s`（`fmtThroughputRate`）；100 及以上取整并千分位；无法计算显示「-」 |

## 13. 语义色与延迟分位色

两套机制，不混用。

- 语义色五档（成功、警示、信息、危险、中性）：token 三件套在 `web/src/index.css`，映射在 `web/src/lib/semantic-tone.ts`，页面不得自拼裸色。
- 动作语义色：`web/src/lib/icons.ts` 的 `ACTION_TONES`。启用是成功，关闭与冷却是警示，解除是成功，测试是信息，删除是危险，其余中性。行内动作统一用 `ui/action-button`，图标加文字双编码。
- 延迟分位色（只用于日志耗时的竖色条）：不锁死毫秒值，按当前时间窗的分位数动态锚定，≤P50 绿、P50 至 P95 黄、>P95 红。实现在 `web/src/components/logs/latency-tone.ts`，分位数来自报表延迟接口的 `all` 块。

## 14. 上游密钥状态

逐把「测试连接」的结果落在密钥行：失效标红（危险），成功标绿，未测为中性。每把密钥可以「替换」，旧值立即失效（ADR-047）。

## 15. 权限驱动的显隐

操作入口的显隐只看权限键（`usePermissions().can(...)`），不看角色名或实体类型（规范 7.10）。后端另行校验。

权限键目录在后端：`api/src/l05_service/rbac.py` 的 `Permission(...)` 条目；词表 §7 记的是 38 个。前端没有集中的目录，各处直接写键名，经 `web/src/components/auth/require-permission.tsx` 与 `usePermissions().can(...)` 判断。【待核：`rbac.py` 里的条目数】

## 16. 目录映射与命名

用规范 18.3 的默认命名。各层对应的目录：

| 规范里的层 | 本项目目录 |
|---|---|
| 原语层（`components/ui`） | `web/src/components/ui` |
| 复合模式与业务展示组件（`patterns`、`features`） | `web/src/components/<域>`。两者合住，按现状登记，不强制拆开 |
| 容器层与页面层 | `web/src/pages` |
| `lib` | `web/src/lib`（格式化、图标映射、提示策略、语义色等）；接口与数据在 `web/src/lib/control-plane` |
| `hooks` | 没有独立目录：跨域的放 `web/src/lib`，领域的放在各自的组件目录 |
| token | `web/src/index.css` |

## 17. 术语表位置

`docs/GLOSSARY.md`。门禁是 `ops/checks/terminology_audit.mjs`（`--strict`），破折号与区间写法的棘轮基线在 `ops/checks/terminology_baseline.json`。区间用「至」，缺值用「-」。

## 18. 公共组件

在规范 19.2 的最小集之外，本项目抽出来的公共组件：

【待填：名称与所在文件，一行一个】

## 19. 例外登记

每条例外五项齐全（规范 0.5）。负责人都是维护者。

| 位置 | 原因 | 负责人 | 日期 | 到期复查 |
|---|---|---|---|---|
| 隐藏的 `<input type="file">` | 原语没有对应件 | 维护者 | 2026-11-18 | 不设（结构性例外） |
| 表格的 `<tbody>` 与 `TR` / `TD` / `TH` | Radix 没有表格语义件，行与单元格用这几个原子 | 维护者 | 2026-11-18 | 不设（结构性例外） |
| `web/src/components/settings/tile.tsx` 的 12 内边距 | 设置页的密集网格依赖这个密度 | 维护者 | 2026-11-27 | 不设 |
| 行内图标用 14（第 4 节） | 现状 124 处，与 13 至 14 号文字同行 | 维护者 | 2026-12-06 | 不设 |

## 20. 检查映射

【工作包丙填，每个规范门禁编号一行，见交底 §3.1】

## 21. 原语差异

维护者已定：只登记，不对齐；要不要对齐、怎么对齐，另立一波规划（ADR-052）。下面是 2026-12-06 核对出来的差异，用量是当时的数字。

| 规范条款 | 规范怎么写 | 本项目现状 |
|---|---|---|
| 4.2 控件尺寸 | 高度三档：32、36（默认）、40 | 按钮有五档高度：28（`dense`，75 处）、32、36、40（默认）、44，另有一档 40 的图标按钮 |
| 7.2 按钮变体 | 五个：primary、secondary（描边）、ghost、danger、link | 七个名字：`default` 是 `primary` 的别名；`outline`（139 处）就是规范的 secondary；`secondary`（浅底）没人用 |
| 7.3 按钮状态 | 样式由组件内部的 token 决定 | 主按钮与危险按钮带 `shadow-xs`；悬停与按下用 `[var(--…)]` 写法 |
| 5.3 阴影 | 普通内容卡片不加阴影 | `Card` 带 `--shadow-card` 浅阴影（`web/src/components/ui/card.tsx`） |
| 19.2 最小集 | 含 `IconButton`、`DataState` | 没有 `IconButton`，也没有统一的四态容器；空状态与错误态在 `web/src/components/governance/panel.tsx` |
| 7.11 图标尺寸 | 四档：12、16、20、24 | 行内图标用 14（124 处），已登记为例外（第 19 节） |
| 0.4 任意值 | 禁止视觉数值的裸值 | 视觉裸值 112 处（46 个文件）。另有 87 处 `[var(--…)]`、17 处栅格模板、185 处选择器变体，按规范 0.4 不算 |
| 16.2 动效属性 | 不动画 `width`、`height` | `transition-[width]` 2 处 |
