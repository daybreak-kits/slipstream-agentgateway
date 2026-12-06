# 设计登记（驭流 Slipstream 管理台）

采用《Web 界面设计与开发规范》v2.1（2026-12-06 由 v2.0 升版，ADR-052 补充裁定第 8 条），出处是本仓库的 `docs/UI-DESIGN-SPEC.md`。本文件只登记本项目的取值、例外和项目专有的做法；行为规则以规范为准，这里不重复。条款的三档硬度见规范 0.2。


## 1. 站点类型与页面清单

站点类型：应用型。本项目的站点是管理台。页面族按规范 6.3。

下表按 `web/src/routes.ts` 的路由顺序排，共 18 条，与 `ops/checks/routes.json` 的 `routes` 条数一致。页面名照路由标题写。滚动归属看的是各页的根节点与实现；唯一主操作写的是该页的主按钮（`primary`），没有就写「无」。

| 页面 | 路径 | 页面族 | 唯一主操作 | 滚动归属 |
|---|---|---|---|---|
| 登录 | `/login` | 表单页（不带外壳，规范 20.5） | 登录 | 不套外壳，内容超出时文档滚动 |
| 快速上手 | `/` | 内容页 | 无 | 页面内容区滚动 |
| 数据看板 | `/dashboard` | 仪表盘 | 无 | 页面内容区滚动，页头固定 |
| 使用日志 | `/logs` | 列表页 | 无 | 页面不滚，表体内部滚动 |
| 上游渠道 | `/upstreams` | 列表页 | 新建上游渠道 | 页面不滚，表体内部滚动 |
| 上游详情 | `/upstreams/:id` | 表单页 | 保存 | 页面内容区滚动 |
| 模型管理 | `/models` | 列表页 | 新建公开模型 | 页面不滚，表体内部滚动；价目页签是登记例外（第 6 节） |
| 编辑公开模型 | `/models/public/:id` | 表单页 | 保存 | 页面内容区滚动 |
| 模型试验 | `/playground` | 工作台 | 发送 | 宽屏：参数区固定，结果区内部滚动；窄屏整页滚动 |
| 连接密钥 | `/client-keys` | 列表页 | 新建密钥 | 页面不滚，表体内部滚动 |
| 用户管理 | `/users` | 列表页 | 新建用户 | 页面不滚；每个页签里的表体内部滚动 |
| 网关策略 | `/gateway-policies` | 表单页 | 保存（保存后自动下发） | 页面不滚；页签内容区固定高度，页签内滚动（登记，第 6 节） |
| 审计日志 | `/audits` | 列表页 | 无 | 页面不滚，表体内部滚动 |
| 用户设置 | `/settings/:section` | 表单页 | 保存（个人资料）；主题即选即存；我的花费只读 | 页面内容区滚动 |
| 运营设置 | `/ops-settings/:section` | 表单页 | 保存（连接地址、汇率）、保存系统参数；系统状态只读 | 页面内容区滚动 |
| 用户设置旧入口 | `/settings` | 同 `/settings/:section`（同一个页面组件） | 同上 | 同上 |
| 运营设置旧入口 | `/ops-settings` | 同 `/ops-settings/:section`（同一个页面组件） | 同上 | 同上 |
| 404 | `*` | 内容页 | 无 | 页面内容区滚动 |

项目里没有详情页、门面页这两个族的页面。`web/src/pages/roles.tsx` 与 `web/src/pages/config_revisions.tsx` 不是路由页面，分别是用户管理、网关策略里的页签，归所在页面的族。页面文件共 17 个：15 个路由页面组件，加这两个页签。

## 2. token 文件

`web/src/index.css`。取值只在那一处维护，这里不抄第二份。下表只列与规范推荐值不同的项；没列出的项与规范一致（`--surface`、`--primary`、`--primary-soft`、`--focus-ring` 的取值与规范相同）。表里写的是「浅色 / 深色」两个主题的值。

| 规范条款 | 规范推荐值 | 本项目 token | 本项目取值 |
|---|---|---|---|
| 2.2 页面底 | `background` #f8fafc / #0b0f19 | `--bg` | #f7f8fa / #0b0f17 |
| 2.2 次级面 | `surface-muted` #f1f5f9 / #1a2233 | `--surface-2` | #f3f4f6 / #172033 |
| 2.2 悬停面 | `surface-hover` #f1f5f9 / #1f2937 | `--row-hover` | 表格行 #fafbfb / #131b2c；菜单项与按钮的 hover 用 `--surface-2`，没有单独的悬停面 token |
| 2.2 边框 | rgb(15 23 42 / 0.10) / rgb(148 163 184 / 0.16) | `--border` | #e5e7eb / #273244 |
| 2.2 强边框 | rgb(15 23 42 / 0.20) / rgb(148 163 184 / 0.30) | `--border-strong` | #d1d5db / #374357 |
| 2.2 正文 | `text` #0f172a / #f1f5f9 | `--text-title`（标题、主数字）、`--text-body`（正文） | #111827 / #f9fafb；#1f2937 / #e5e7eb |
| 2.2 次要文字 | `text-muted` #475569 / #94a3b8 | `--text-muted` | #5b6573 / #9ca3af |
| 2.2 弱文字 | `text-subtle` #64748b / #8b98ab | `--text-faint` | #667085 / #7f8a9c |
| 2.2 主色前景 | `primary-foreground` #ffffff / #0b0f19 | `--primary-on` | #ffffff / #0b0f17 |
| 2.3 语义色浅底 | success #dcfce7、warning #fef3c7、danger #fee2e2、info #dbeafe、neutral #f1f5f9 | `--success-soft`、`--warning-soft`、`--danger-soft`、`--info-soft`、`--neutral-soft` | success #f0fdf4、warning #fffbeb、danger #fef2f2、info #eff6ff、neutral #f3f4f6；深色主题是同色的 14% 透明 |
| 2.3 中性色文字 | #475569 | `--neutral-text` | #4b5563 / #d1d5db |
| 3.2 字号阶梯 | 见下面的映射表 | `--text-2xs`、`--text-2sm`、`--text-metric`、`--text-h1` | 12/18、13/20、20/28、22/30 |
| 4.2 控件高度 | sm 32、md 36（默认）、lg 40 | 没有单独的 token，取值写在原语类名里 | 按钮 28/32/36/40/44；输入框 32；下拉与 combobox 36。差异见第 21 节 |
| 4.3 表格行高 | dense 32、default 40、two-line 52 | `--table-row-height-two-line` | 52（两行式）；单行表用 36。差异见第 21 节 |
| 5.1 圆角（徽章） | `radius-xs` 4 | `--radius-badge` | 6 |
| 5.1 圆角（按钮、输入框、下拉、标签页） | `radius-sm` 6 | `--radius-control` | 8 |
| 5.1 圆角（菜单、气泡、popover） | `radius-md` 8 | 菜单用 `--radius-md`；popover 与 hover 详情用 `--radius-card` | 8；12 |
| 5.3 阴影 | 四档：`shadow-none`（默认）、`shadow-sm`、`shadow-md`、`shadow-lg` | `--shadow-card`、`--shadow-pop` | 卡片浅阴影；浮层阴影。没有四档命名 |
| 5.4 层级 | sticky 10、dropdown 40、overlay 50、modal 60、toast 70、tooltip 80 | `--z-sticky`、`--z-sticky-head`、`--z-sticky-column`、`--z-topbar`、`--z-modal`、`--z-popover`、`--z-toast` | 10、11、9、30、50、60、70；遮罩与弹窗同一层（50），浮层与 tooltip 同一层（60） |
| 16.1 时长 | micro 120 至 150、standard 200、emphasis 250 至 300；退场约为进场的 70% | 没有时长 token；`--animate-fade-up`、`--animate-fade-in` 固定 200ms | 进入 200ms ease-out；按钮过渡 150ms；抽屉开 500ms、关 300ms（超过 300ms 的微交互上限） |

字号阶梯的类名映射（规范 3.2 的 token 名是语义名，Tailwind 的默认类名不是一回事）：

| 规范 3.2 级别 | 规范值 | 本项目类名或 token | 说明 |
|---|---|---|---|
| `text-xs` | 12/16 | `text-xs` | 一致 |
| （规范没有这一档） | - | `--text-2xs` | 项目自有：12/18，用于说明、徽章、表头 |
| `text-sm` | 13/20 | `--text-2sm` | 名称不同，值一致 |
| `text-base` | 14/22 | `text-sm` | 控制台正文用 14/20；`body` 声明 14px、行高 1.65 |
| `text-md` | 16/24 | `text-base` | 名称不同，值一致；用于卡片标题、空状态标题、文本域的移动端 |
| `text-lg` | 18/28 | `text-lg` | 一致；弹窗标题用它 |
| `text-xl` | 20/28 | `--text-metric` | 名称不同，值一致；用于指标数字 |
| `text-2xl` | 24/32 | `--text-h1` | 页面 h1 用 22/30，与规范不同 |
| `text-3xl` 及以上 | 30/36 起 | 不用 | 应用型站点没有展示型大字 |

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

一屏页面的配方（W11，ADR-050；「一屏」指页面不滚、`main` 的 `scrollHeight === clientHeight`）：页面根 `flex h-full min-h-0 flex-col gap-4`；页头、筛选行、工具条 `shrink-0`。列表页都套一屏；带页签的页面根节点也套一屏，滚动收在页签内容区里。其余页面不套，保持页面内容区滚动。页签条目前是换行、不横向滚动（W11，ADR-050）；规范 v2.1 的 8.2 已改为固定一行，差异见第 21 节，待对齐（ADR-053）。

## 7. 反馈策略

- Toaster：右上，偏移 top 80、right 16（顶栏 64 加间距 16），同屏最多 3 条，关闭按钮常驻。取值在 `web/src/lib/toast-policy.ts`。
- 时长：成功与信息类 3 秒；错误类与警示类 8 秒（ADR-052）。撤回：不提供。
- 现状差异：规范 10.2 的「错误提示带重试/查看详情」本波未采用，只弹文字提示；登记为现状差异，下一波裁定。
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

权限键目录在后端：`api/src/l05_service/rbac.py` 的 `Permission(...)` 条目，共 38 个（2026-12-06 核对；分组是主数据 8、流量治理 4、治理 7、计费 6、用量 4、账号 8、模型试验 1），词表 §7 记的也是 38 个。前端没有集中的目录，各处直接写键名，经 `web/src/components/auth/require-permission.tsx` 与 `usePermissions().can(...)` 判断。

## 16. 目录映射与命名

用规范 18.3 的默认命名。各层对应的目录：

| 规范里的层 | 本项目目录 |
|---|---|
| 原语层（`components/ui`） | `web/src/components/ui` |
| 复合模式与业务展示组件（`patterns`、`features`） | `web/src/components/<域>`。两者合住，按现状登记，不强制拆开 |
| 容器层与页面层 | `web/src/pages` |
| 路由层（本项目登记） | `web/src/` 根目录：`routes.ts`、`page-modules.ts`（页面懒加载表）、`route-preload.ts`（路由预取）。路由层是页面层的上游、允许引用 `pages`；`lib` 不得引用 `pages`（ADR-053） |
| `lib` | `web/src/lib`（格式化、图标映射、提示策略、语义色等）；接口与数据在 `web/src/lib/control-plane` |
| `hooks` | 没有独立目录：跨域的放 `web/src/lib`，领域的放在各自的组件目录 |
| token | `web/src/index.css` |

## 17. 术语表位置

`docs/GLOSSARY.md`。门禁是 `ops/checks/terminology_audit.mjs`（`--strict`），破折号与区间写法的棘轮基线在 `ops/checks/terminology_baseline.json`。区间用「至」，缺值用「-」。

## 18. 公共组件

分两部分：先对齐规范 19.2 的最小集，再列最小集之外本项目自己抽出来的公共组件。

### 18.1 与规范 19.2 最小集的对应

| 19.2 的组件 | 本项目文件 |
|---|---|
| Button | `web/src/components/ui/button.tsx` |
| IconButton | 没有独立组件，工具条与行内的图标按钮用 `Button size="icon"`（差异见第 21 节） |
| Input、Textarea、Label | `web/src/components/ui/input.tsx`、`ui/textarea.tsx`、`ui/label.tsx` |
| Select、Combobox | `web/src/components/ui/select.tsx`、`ui/async-combobox.tsx` |
| Checkbox、Switch | `web/src/components/ui/checkbox.tsx`、`ui/switch.tsx` |
| Tabs、Dialog、Drawer | `web/src/components/ui/tabs.tsx`、`ui/dialog.tsx`、`ui/sheet.tsx`（抽屉） |
| Popover、DropdownMenu、Tooltip | `web/src/components/ui/popover.tsx`、`ui/dropdown-menu.tsx`、`ui/tooltip.tsx` |
| Badge、StatusBadge | `web/src/components/ui/badge.tsx`；状态用 `ui/status-icon.tsx`，没有 `StatusBadge`（第 21 节） |
| Card | `web/src/components/ui/card.tsx` |
| PageHeader、PageShell | `web/src/components/layout/page-header.tsx`、`components/layout/app-shell.tsx` |
| Toolbar | `web/src/components/governance/panel.tsx` 的 `PageToolbar` |
| DataTable | `web/src/components/data-table.tsx`（`fill`、`rowHeight`、列设置） |
| DataState | 没有统一的四态容器；空态与错误态在 `web/src/components/governance/panel.tsx`，加载态用 `ui/skeleton.tsx`（第 21 节） |
| EmptyState、ErrorState、Skeleton | `web/src/components/governance/panel.tsx` 的 `EmptyState`、`ErrorState`；`web/src/components/ui/empty.tsx`；`ui/skeleton.tsx` |
| ConfirmDialog | `web/src/components/ui/confirm-dialog.tsx` |
| FormField | `web/src/components/ui/field.tsx` |
| Toaster 与 notify() | `web/src/components/ui/sonner.tsx`、`web/src/lib/notify.ts` |
| MetricCard | `web/src/components/stat-card.tsx` |

### 18.2 最小集之外的公共组件

| 组件 | 所在文件 | 用途 |
|---|---|---|
| ActionButton | `web/src/components/ui/action-button.tsx` | 行内与工具条动作：动词映射图标与语义色（第 13 节） |
| StatusIcon | `web/src/components/ui/status-icon.tsx` | 模型与密钥状态：图标加悬停说明，用语义色 |
| IconBadge | `web/src/components/ui/icon-badge.tsx` | 指标卡与卡片标题的图标底座 |
| HoverInfo | `web/src/components/ui/hover-info.tsx` | 图标旁的点开与悬停说明 |
| DirtyField、DirtySummary、DirtySaveButton、DirtyFooter | `web/src/components/ui/dirty-field.tsx` | 脏字段标记、待保存计数、撤销与保存 |
| ConflictNotice | `web/src/components/ui/conflict-notice.tsx` | 409 版本冲突：说明并给「加载最新内容」 |
| Alert | `web/src/components/ui/alert.tsx` | 页内提示条（错误、警示、信息） |
| Pagination | `web/src/components/ui/pagination.tsx` | 服务端分页条，贴在表格底部 |
| SortIndicator | `web/src/components/ui/sort-indicator.tsx` | 表头排序箭头（规范 7.7） |
| Spinner | `web/src/components/ui/spinner.tsx` | 等待中的旋转图标 |
| CodeBlock | `web/src/components/ui/code-block.tsx` | 只读代码与 JSON 展示 |
| ToggleGroup、Toggle | `web/src/components/ui/toggle-group.tsx`、`ui/toggle.tsx` | 少量选项的单选与多选切换（主题、时间粒度） |
| SectionCard | `web/src/components/governance/panel.tsx` | 页内分区卡片：标题、说明、右上角动作 |
| SettingsTile、SettingsGrid | `web/src/components/settings/tile.tsx` | 设置页的磁贴与网格（12 内边距的例外见第 19 节） |
| TimeRangePicker | `web/src/components/time-range-picker/time-range-picker.tsx` | 时间范围选择，带快捷项 |
| GlobalSearch | `web/src/components/global-search.tsx` | 顶栏全局搜索（⌘K） |
| NotificationCenter | `web/src/components/layout/notification-center.tsx` | 顶栏通知中心（第 7 节） |
| ErrorBoundary | `web/src/components/error-boundary.tsx` | 渲染错误兜底，按页重置 |
| RouteFallback | `web/src/components/route-fallback.tsx` | 路由懒加载的加载态 |
| RawJsonEditor | `web/src/components/governance/raw-json-editor.tsx` | 治理面板的原始 JSON 编辑 |

## 19. 例外登记

每条例外五项齐全（规范 0.5）。负责人都是维护者。

| 位置 | 原因 | 负责人 | 日期 | 到期复查 |
|---|---|---|---|---|
| 隐藏的 `<input type="file">` | 原语没有对应件 | 维护者 | 2026-11-18 | 不设（结构性例外） |
| 表格的 `<tbody>` 与 `TR` / `TD` / `TH` | Radix 没有表格语义件，行与单元格用这几个原子 | 维护者 | 2026-11-18 | 不设（结构性例外） |
| `web/src/components/settings/tile.tsx` 的 12 内边距 | 设置页的密集网格依赖这个密度 | 维护者 | 2026-11-27 | 不设 |
| 行内图标用 14（第 4 节） | 现状 124 处，与 13 至 14 号文字同行 | 维护者 | 2026-12-06 | 不设 |

## 20. 检查映射

规范 19.4 的十九个门禁编号在本仓库的落点。编号只增不减；一个条款只登记一条检查，避免同一规则在两处各保证一遍。落点是脚本的，脚本都在默认门禁里（本地 `ops/verify.ps1`、`ops/verify.sh`，CI `.github/workflows/ci.yml`），脚本名与门禁的对应见 `ops/README.md` 的「门禁清单」。

| 编号 | 落点（脚本与用例组名） | 动作 | 存量基线与未覆盖部分 |
|---|---|---|---|
| G-01 | `web/scripts/check-ui-foundation.mjs` 第 14 节，检查「G-01 视觉裸值按文件基线只减不增（规范 0.4、19.4 的 G-01）」 | 新增 | 扫 `#色值`、`[Npx]`、`[Nrem]`、`[Nms]`、`duration-[…]`、不带 token 的 `z-[…]` 与 `shadow-[…]`；按 0.4，`[var(--…)]`、栅格模板、选择器变体三类不算；token 文件 `web/src/index.css` 与登录页的品牌配色（设计登记第 5 节）除外。存量 66 处 / 32 个文件记在 `ops/checks/ui_bare_values_baseline.json`（与第 21 节「0.4 任意值」的 112 处不是同一口径），按文件只减不增：超出基线失败，基线内残留只提示，变少只提示可收紧；`cd web && node scripts/check-ui-foundation.mjs --update-baseline` 重写基线。未覆盖：`em`、`%`、`vh` 等其它单位与不带单位的任意值（如 `tracking-[0.12em]`）不在 0.4 收窄口径里，暂不拦 |
| G-02 | `web/scripts/check-ui-foundation.mjs` 第 15 节，检查「G-02 动效属性只允许登记过的存量（规范 16.2、16.3、19.4 的 G-02）」 | 新增 | 禁 `transition-all`、过渡或动画 `width` / `height` / `top` / `left` / `margin`、`animate-bounce`、`hover:scale-*`；CSS 里的 `transition: all` 与动画布局属性的 `@keyframes` 一并算。存量 2 处是 `web/src/components/layout/sidebar.tsx` 与 `web/src/components/upstreams/model-probe-view.tsx` 的 `transition-[width]`（第 21 节「16.2 动效属性」），登记在脚本的 `G02_STOCK`，由票 96、95 清掉；清单外新增失败，登记失效（实现改掉后没删登记）也失败，免得留下死登记。未覆盖：`transition-colors` 等非动画属性的过渡不逐条校验，靠禁表兜底 |
| G-03 | `web/scripts/check-ui-foundation.mjs` 第 16 节，检查「G-03 渐变文字、发光彩色阴影与卡片玻璃拟态（规范 2.6、19.4 的 G-03）」 | 新增 | 禁 `bg-clip-text`、不带 token 的 `shadow-[…]` / `drop-shadow-[…]`、普通卡片的 `backdrop-blur`；登录页 `web/src/pages/login.tsx` 是登记了品牌方向的页面（设计登记第 5 节、规范 2.6），按文件豁免。除豁免外全仓零命中。未覆盖：CSS 里直写的 `box-shadow` 与 `filter: blur()` 不扫，只认类名 |
| G-04 | `web/scripts/check-semantic-dirty.mjs` 组「9. 公开模型成员编排 chip 流」的检查「行内编辑流不得手写 <button>」；`web/scripts/check-ui-foundation.mjs` 里各「原语复用」「不得手写」类检查（如「原语复用：脏表单底栏不透明…」） | 保留（部分覆盖） | 不是全站扫描，只钉住已知会分裂的调用点；表格的 `<tbody>`、`TR`、`TD`、`TH` 与隐藏的 `<input type="file">` 是第 19 节登记的结构性例外。全站棘轮待裁定 |
| G-05 | `web/scripts/check-ui-foundation.mjs` 里关键控件的 `aria-label` 断言（如「Sidebar：主导航带 aria-label 与折叠态可读名称」、表格搜索框、价目表编辑按钮） | 保留（部分覆盖） | 只覆盖关键控件，不做全站扫描；`outline: none` 没有替代样式检查，现状由代码评审兜。全站扫描待裁定 |
| G-06 | `web/scripts/check-semantic-dirty.mjs` 组「6b. 上游模型满高抽屉与冷却互斥」的互斥原因与只读原因；`web/scripts/check-ui-foundation.mjs` 组「十、公开模型成员编排行内编辑与分组候选」里各 `disabled` 字段的中文提示 | 保留（部分覆盖） | 只覆盖登记过的具体位置（冷却面板、受保护账号、只读原因、按策略禁用的字段），没有全站 label 关联检查。全站扫描待裁定 |
| G-07 | 无统一四态容器。各表用 `DataTable` 的 `emptyDescription`（14 个文件）与 `emptyAction`；空态与错误态用 `web/src/components/governance/panel.tsx` 的 `EmptyState`、`ErrorState`；加载态用 `web/src/components/ui/skeleton.tsx` | 等价做法 | 规范 19.2 的最小集没有 `DataState`，按 0.6 与第 21 节「19.2 最小集」登记为等价做法；不另建容器层 |
| G-08 | `web/src/lib/design-tokens.test.ts`（describe「设计令牌：浅色次要文字达到 WCAG AA」），走 `frontend-test` 门禁 | 保留 | 断言全绿，无基线文件 |
| G-09 | `web/scripts/check-ui-foundation.mjs` 组「7. 数字与格式化单一来源（ticket 08）」，以及检查「DESIGN.md 第 12 节：千分位整数 / RPM 2 位 / 百分比 1 位 / 金额与均值 2 位 / 单请求最多 6 位去尾零」 | 改写（读取路径与标签改指 DESIGN.md 第 12 节，断言内容不动） | 断言全绿，无基线文件；格式化单一来源是 `web/src/lib/format.ts`（第 12 节） |
| G-10 | `web/scripts/check-dependency-direction.mjs`（门禁 `frontend-contract-dependency-direction`） | 新增 | 存量反向引用 13 行 / 9 个文件登记在脚本的 `ALLOWED` 里：13 行 `lib` 反向引用 `components`（其中 7 行是纯类型）。懒加载路由表与路由预取按 ADR-053 移到 `web/src/` 根目录（路由层，见第 16 节），`lib` 不再反向引用 `pages`，那 15 行登记随之删除。清单外新增即失败；未覆盖：业务域之间不互引内部文件（18.4）尚未自动化。 |
| G-11 | `web/scripts/check-ui-foundation.mjs` 组「4. 表格列元数据与操作列冻结」、「4.5 表格规范」、「4.6 表格固定布局与稳定槽位」 | 保留 | 断言全绿，无基线文件 |
| G-12 | `web/src/components/ui/tabs.test.ts` 的 describe「TabBar（票 80：页签条统一换行）」与「Tabs 默认模式」的「页签条无条件换行、任何宽度都不产生横向滚动」，走 `frontend-test` 门禁 | 保留 | 断言全绿。另有现状不一致只登记：`web/src/pages/ops_settings.tsx` 的子导航是自定义 `<nav>`，用 `flex gap-1 overflow-x-auto`，没有用统一的页签原语（第 21 节「8.2 页签条」，待对齐） |
| G-13 | `web/scripts/check-ui-foundation.mjs` 第 13 节，检查「G-13 分页定位祖先：pagination 的 <nav> 带 relative」 | 新增 | 结构检查：从 `web/src/components/ui/pagination.tsx` 取出 `<nav>` 的开始标签断言含 `relative`；断言全绿 |
| G-14 | `ops/checks/responsive_matrix.mjs`（四档宽度量横向溢出），由 `ops/checks/nightly_browser_audit.mjs` 串起来，只在 CI 的 `browser-audit` 夜间任务跑 | 等价做法 | 已有的浏览器脚本，需要构建产物与浏览器，不在默认门禁；结果只出报告不阻断（report-only）。本地复现命令见 `ops/README.md` |
| G-15 | `ops/checks/interaction_audit.mjs` 的逐页截图与 `nightly_browser_audit.mjs` 的报告，人工目视对比 | 等价做法 | 不做自动像素比对（避免维护视觉基线）；产物在 `ops/checks/.logs/ci-browser/`，只出报告 |
| G-16 | 无 | 不适用 | 不为此新增 axe-core 依赖（票 89 口径）；可访问性靠 G-05 与 G-11 的局部断言加评审兜底 |
| G-17 | 无 | 不适用 | W10 起没有演示数据；按规范 19.4 不添加从未拦下过问题的检查 |
| G-18 | `ops/checks/terminology_audit.mjs --strict`（门禁 `repo-terminology`） | 保留 | 基线 `ops/checks/terminology_baseline.json` 只减不增；整份与逐行豁免写在脚本里 |
| G-19 | `web/scripts/check-ui-foundation.mjs` 第 12 节（已知图标库黑名单 + 裸包名 icon/feather/iconoir 启发式 + package.json 依赖过滤），检查「G-19 图标：只从 lucide-react 导入，web/src 不得自写 <svg>」 | 新增 | 单一图标库是 `lucide-react`（`web/package.json` 只有这一个图标依赖，`src` 无自写 `<svg>`）；第二个图标库按三层识别：已知库黑名单、裸包名（非相对、非 @/）含 icon/feather/iconoir 的启发式、`package.json` 依赖名按 /icon|feather/i 过滤，`lucide-react` 是唯一例外；57 个文件直接从库挑图标，只记数不强制走映射表；线宽全站走库默认 2（已删掉全部显式 `strokeWidth`）。未覆盖：emoji 当图标、图标映射表是否集中（规范 7.11 的映射表部分）尚未自动检查；名字不含 icon/feather/iconoir 的未知图标库也不会被黑名单或启发式命中 |

本波的门禁（`frontend-contract-ui-foundation` 的 G-01、G-02、G-03 与尺寸混排，以及 `frontend-contract-dashboard-date`）在 `ops/verify.ps1` 的 `Add-Gate` 与默认计划、`ops/verify.sh` 的 `gate_*` 与 `PLAN`、`.github/workflows/ci.yml` 的 `run:`、`ops/README.md` 的门禁清单四处都登记了；三处命令行的一致性由 `ops/checks/gate_list_consistency.mjs`（门禁 `repo-gate-list-consistency`）保证：它只比对命令行里真正执行的检查脚本文件名，注释不算，只允许一条登记差异（`nightly_browser_audit.mjs` 只在 CI 夜间任务；`check-dashboard-date-guard.mjs` 已补进 PowerShell 版与 CI，与 shell 版一致）。

G-04、G-05、G-06 目前没有全站检查；按票 89 的口径这一波只如实登记，是否另立一波补门禁由维护者裁定。G-01、G-02、G-03 已在票 90 补上全站扫描与按文件棘轮，落点见上表。

另有一条不占 G 编号的检查：**控件尺寸混排棘轮**（规范 4.2「同一区域同一档高度」）。落点是 `web/scripts/check-ui-foundation.mjs` 第 17 节，检查「控件尺寸混排按文件基线只减不增（规范 4.2）」：同一文件里最小一档的按钮（`size="sm"`）前后 10 行内出现输入类控件（组件名含 `Input`、`Textarea`、`Select`、`Combobox`、`Picker`）算一处，只盯 `sm`，`md` / `lg` 不扫。存量 6 处 / 6 个文件记在 `ops/checks/ui_size_mixing_baseline.json`（基线取加检查当天实跑的数字，只减不增），票 91 改完下调。未覆盖：靠原语默认值隐式定高的组合、跨文件同一区域的混排。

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
| 4.2 输入类控件高度 | 输入、下拉、combobox 默认 36；同一区域同档 | 输入框 32（`h-8`）、下拉与 combobox 36（`h-9`）；同一表单里两种高度混排（如 `web/src/components/users/create-user-dialog.tsx`） |
| 7.3 聚焦环 | 2px `--ring` 外描边，偏移 2px，不得被吸顶元素遮挡 | 按钮与输入类控件一律 `ring-inset`（`ring-2` 或 `ring-1`），焦点环画在控件内部，不外扩、不偏移 |
| 7.4 输入类控件 | 边框 `--border-strong`；聚焦 `--ring` 描边；文本域最小 3 行 | 边框用 `--border`；聚焦用 1px 环（`ring-1 ... ring-primary`）；文本域最小 60px（约 2 行） |
| 19.2 Button 的 loading | `Button` 含 loading（7.3：左侧 spinner、文字改进行时、宽度不变） | 原语没有 `loading` 属性；等待态由页面把标签改成「保存中…」并 `disabled` |
| 19.2 Badge 与 StatusBadge | 最小集分 `Badge` 与 `StatusBadge` | 没有 `StatusBadge`；状态用 `Badge` 加 `StatusIcon`（图标加文字）表达 |
| 8.2 页签条 | 固定一行，不换行、不横向滚动；放不下时文字截断，悬停显示全名；页签超过 7 个改下拉或分组 | 现状是换行（`TabBar` 用 `flex-wrap`，ADR-050）；运营设置、用户设置的子导航是手写的，没有用 `TabBar` |
