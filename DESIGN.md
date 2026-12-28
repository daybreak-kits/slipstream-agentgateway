# 设计登记（驭流 Slipstream 管理台）

采用《Web 界面设计与开发规范》通用版 v2.1，以本仓库的 `docs/UI-DESIGN-SPEC.md` 为准：这一份在 v2.1（2026-12-06 由 v2.0 升版，ADR-052 补充裁定第 8 条）之上，还含 2026-12-06 第二至第六轮、2026-12-08 第七至第九轮、2026-12-15 第十至第十三轮（第十二轮票 169 冗余收敛，第十三轮票 170 取值表）、2026-12-19 第十四轮（W16）调整。按 0.10 它属于「项目复制留档」，但在本仓库内由维护者维护、且是本项目的准绳而不是出处副本（偏离 0.10 的「以出处为准」，登记见第 19 节 E-13）。本文件只登记本项目的取值、例外和项目专有的做法；行为规则以规范为准，这里不重复。条款的三档硬度见规范 0.2。

## 1. 站点类型与页面清单

站点类型：应用型。本项目的站点是管理台。页面族按规范 6.3。

下表按 `web/src/routes.ts` 的路由顺序排，共 18 条，与 `web/scripts/routes.json` 的 `routes` 条数一致。页面名照路由标题写。滚动归属看的是各页的根节点与实现；唯一主操作写的是该页的主按钮（`primary`），没有就写「无」。

| 页面 | 路径 | 页面族 | 唯一主操作 | 滚动归属 |
|---|---|---|---|---|
| 登录 | `/login` | 表单页（不带外壳，规范 20.5；族内骨架偏离见 E-17） | 登录 | 不套外壳，内容超出时文档滚动 |
| 快速上手 | `/` | 内容页 | 无 | 页面内容区滚动（6.3 的文档滚动在此让位，见 E-18） |
| 数据看板 | `/dashboard` | 仪表盘 | 无 | 页面内容区滚动，页头固定 |
| 使用日志 | `/logs` | 列表页 | 无 | 页面不滚，表体内部滚动 |
| 上游渠道 | `/upstreams` | 列表页 | 新建上游渠道 | 页面不滚，表体内部滚动 |
| 上游详情 | `/upstreams/:id` | 表单页 | 保存 | 页面内容区滚动 |
| 模型管理 | `/models` | 列表页 | 新建公开模型（公开模型页签）；登记上游模型（上游模型页签） | 页面不滚，表体内部滚动；价目页签是登记例外（第 6 节） |
| 编辑公开模型 | `/models/public/:id` | 表单页 | 保存 | 页面内容区滚动 |
| 模型试验 | `/playground` | 工作台 | 发送 | 宽屏：参数区固定，结果区内部滚动；窄屏整页滚动 |
| 密钥管理 | `/client-keys` | 列表页 | 新建密钥 | 页面不滚，表体内部滚动 |
| 用户管理 | `/users` | 列表页 | 新建用户 | 页面不滚；每个页签里的表体内部滚动 |
| 网关策略 | `/gateway-policies` | 表单页 | 保存（保存后自动下发） | 页面不滚；页签内容区固定高度，页签内滚动（登记，第 6 节） |
| 审计日志 | `/audits` | 列表页 | 无 | 页面不滚，表体内部滚动 |
| 用户设置 | `/settings/:section` | 表单页 | 保存（个人资料）；主题即选即存；我的花费只读 | 页面内容区滚动 |
| 运营设置 | `/ops-settings/:section` | 表单页 | 保存（连接地址、汇率）、保存系统参数；系统状态只读 | 页面内容区滚动 |
| 用户设置旧入口 | `/settings` | 同 `/settings/:section`（同一个页面组件） | 同上 | 同上 |
| 运营设置旧入口 | `/ops-settings` | 同 `/ops-settings/:section`（同一个页面组件） | 同上 | 同上 |
| 404 | `*` | 内容页 | 无 | 页面内容区滚动 |

项目里没有详情页、门面页这两个族的页面。`web/src/pages/roles.tsx` 与 `web/src/pages/config_revisions.tsx` 不是路由页面，分别是用户管理、网关策略里的页签，归所在页面的族。页面文件共 17 个：15 个路由页面组件，加这两个页签。

族内骨架与滚动归属上的三处项目做法登记在第 19 节：登录页没有页头与底部操作栏（E-17）、「快速上手」作为内容页改用页面内容区滚动（E-18）、「我的花费」把时间范围写在每张卡上而不放页头工具条（E-19）。

## 2. token 文件

`web/src/index.css`。取值只在那一处维护，这里不抄第二份。下表只列与规范推荐值不同的项；没列出的项与规范一致（票 91 已把页面底、次级面、悬停面、边框、强边框、正文、次要文字、主色前景、语义五档三件套、控件高度、表格行高、圆角、阴影档位、层级六档、时长三档对齐规范；阴影三档沿用 Tailwind 的 `shadow-sm` / `shadow-md` / `shadow-lg` 类名，具体偏移与不透明度定义在本项目 `@theme` 里，规范 5.3 只规定档位用法）。表里写的是「浅色 / 深色」两个主题的值。另有两处与规范推荐值不同、也不在上表里的项，按 21.1 登记：色板 16 槽（规范 2.5 的上限是 6 色，见 21.1 的 2.5 行）、表头的 12 号字加 `text-faint`（规范 7.7 要求 13 号加 `--text-muted`，见下表的 `--text-2xs` 行与 21.1 的 7.7 行）。

| 规范条款 | 规范推荐值 | 本项目 token | 本项目取值 |
|---|---|---|---|
| 2.2 弱文字 | `text-subtle` #64748b / #8b98ab | `--text-faint` | #667085 / #8b98ab。浅色不取规范值：#64748b 在次级面 #f1f5f9 上只有 4.34:1，达不到 2.4 的 4.5:1；#667085 是 4.54:1（用例在 `web/src/lib/design-tokens.test.ts`） |
| 5.4 层级 | 六档：sticky 10、dropdown 40、overlay 50、modal 60、toast 70、tooltip 80 | `--z-sticky-column`、`--z-sticky-head`、`--z-topbar` | 9、11、30。这三档是布局内部的排序，规范没有对应档位：冻结列表头 9 排在吸顶表头（10 / 11）之下，顶栏 30 要盖住页内吸顶与冻结列、又必须低于下拉 40 与遮罩 50。10 这一档（`--z-sticky`）用于页内吸顶与同层内部内容：弹窗的页头与页脚（`web/src/components/ui/dialog.tsx`）、表内分组吸顶行（`web/src/components/data-table.tsx`）、脏表单底栏（`web/src/components/ui/dirty-field.tsx`）、日志详情抽屉页头（`web/src/components/logs/log-detail-drawer.tsx`）、日历焦点日（`web/src/components/ui/calendar.tsx`）、登录页介绍面内容层（`web/src/pages/login.tsx`）；`--z-topbar` 30 用于顶栏以及登录页顶部浮层（主题切换器与顶部提示槽位，`web/src/pages/login.tsx`）；9 与 11 只在表格内部区分冻结列与吸顶表头，命名语义不重叠。对外新增浮层仍只用规范的六档；这三档按 0.5 登记在第 19 节 E-14 |

层级与时长的变量名与规范的对应（取值一致，只是名字不同）：`--z-sticky` 10、`--z-dropdown` 40、`--z-overlay` 50、`--z-modal` 60、`--z-toast` 70、`--z-tooltip` 80；`--motion-micro` 150ms、`--motion-standard` 200ms、`--motion-emphasis` 300ms、`--motion-exit` 140ms（退场约为进场的 70%，规范 16.1），`--ease-standard` 是 `cubic-bezier(0.2, 0, 0, 1)`、`--ease-exit` 是 `ease-in`。

字号阶梯的类名映射（规范 3.2 的 token 名是语义名，Tailwind 的默认类名不是一回事）：

| 规范 3.2 级别 | 规范值 | 本项目类名或 token | 说明 |
|---|---|---|---|
| `text-xs` | 12/16 | `--text-2xs` | 名称不同，值一致；用于说明、徽章、表头。表头取 12 号加 `text-faint`（`web/src/components/ui/table.tsx:44`），偏离 7.7 的 13 号加 `--text-muted`，按 21.1 的 7.7 行登记为项目取值 |
| `text-sm` | 13/20 | `--text-2sm` | 名称不同，值一致；只用于说明与次要标签，输入类控件不用它（规范 3.2 要求输入框文字与按钮同字号，落点见 21.1 的 4.2 行） |
| `text-base` | 14/22 | `text-sm` | 值一致（`--text-sm--line-height` 改成 22px）；控制台正文、输入框文字、按钮用它 |
| `text-md` | 16/24 | `text-base` | 名称不同，值一致；用于卡片标题、空状态标题、文本域的移动端 |
| `text-lg` | 18/28 | `text-lg` | 一致；弹窗标题用它 |
| `text-xl` | 20/28 | `--text-metric` | 名称不同，值一致；用于指标数字 |
| `text-2xl` | 24/32 | `--text-h1` | 名称不同，值一致；页面标题用它 |
| `text-3xl` 及以上 | 30/36 起 | 不用 | 应用型站点没有展示型大字 |

登录介绍面的面板语义 token（W16 票 200，规范 2.1 组件层；定义在 `web/src/index.css`，浅色 / 深色各一套，随主题切换）。介绍面（登录页左栏）原来用内联硬编码渐变与白色系调色板类，票 200 起全部改走这组 token：浅色与深色各自成面，构图不变。面板底色是线性承托、两层径向柔光、蓝图网格与半透明信号盒的叠加；渐变与半透明层会改变底色（浅色压深、深色提亮），因此文字不套全站 `--text-*`，改用面板专属前景三档 `--login-aside-title` / `--login-aside-muted` / `--login-aside-faint`，两层径向的强度也按主题取 token。对比度单测在 `web/src/lib/design-tokens.test.ts`：按最坏叠加（底 + 两层径向全强度 + 两层网格 + 两层信号盒）计算，面板前景三档 ≥4.5:1、状态点（`--primary` 与 `--login-aside-accent-2`）≥3:1；只测纯 `--login-aside-bg` 会假绿，已不再作为对比度背景。右栏左缘不再用裸偏移投影，浅色/深色统一走 `lg:border-l lg:border-border` 分隔。

| token | 浅色 | 深色 | 用途 |
|---|---|---|---|
| `--login-aside-bg` | #f0f4ff | #1e1b4b | 面板底（线性承托的基端） |
| `--login-aside-glow` | #c7d2fe | #ffffff | 面内柔光（`login-aside-face` 的顶层径向柔光） |
| `--login-aside-glow-strength` | 10% | 3% | 顶层柔光的叠加强度（`login-aside-face` 读取，单测按最坏叠加计） |
| `--login-aside-primary-strength` | 18% | 8% | 主色径向柔光的叠加强度（`login-aside-face` 读取，单测按最坏叠加计） |
| `--login-aside-line` | rgb(79 70 229 / 0.16) | rgb(255 255 255 / 0.12) | 面板内边线（信号盒与分隔线） |
| `--login-aside-chip` | rgb(79 70 229 / 0.03) | rgb(255 255 255 / 0.02) | 面板内信号盒底 |
| `--login-aside-dim` | rgb(79 70 229 / 0.30) | rgb(255 255 255 / 0.25) | 面板内弱装饰点 |
| `--login-aside-grid` | rgb(79 70 229 / 0.05) | rgb(255 255 255 / 0.03) | 面板蓝图网格线（`login-aside-grid`） |
| `--login-aside-accent-2` | #0f766e | #5eead4 | 面板青色状态点（品牌靛蓝点直接用 `--primary`） |
| `--login-aside-title` | #0f172a | #f1f5f9 | 面板标题文字（面板专属前景，`text-login-aside-title`） |
| `--login-aside-muted` | #1f2937 | #e2e8f0 | 面板正文与说明文字（`text-login-aside-muted`） |
| `--login-aside-faint` | #334155 | #cbd5e1 | 面板弱文字（`text-login-aside-faint`） |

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
- 尺寸：跟同排文字同宽，取 `1em`（`text-xs` 12 → 12、`text-sm` 14 → 14、`text-lg` 18 → 18）。token 只一处：`web/src/index.css` 的 `--icon-size`；控件原语把它给到图标（`IconButton` 的 `[&_svg]:size-(--icon-size)`），页面不写图标尺寸、也不逐个改大小（票 120）。规范的四档、项目取值与存量计数只登记在 21.1 的 7.11 行一处。
- 品牌标识与自定义图标：没有。

## 5. 品牌方向

只登记一处：

- 登录页（`web/src/pages/login.tsx`）：全宽左右分栏，左侧是介绍面（面板语义 token 随主题，浅色与深色各自成面，取值见第 2 节的 `--login-aside-*`），右侧是无卡片的登录表单。票 200 起：介绍面不再有固定配色区域，不走第 19 节的固定配色例外，界面门禁对该页也没有按文件豁免（G-01 十六进制与 G-03 的按文件豁免均已移除）；页面仍允许 2.6 清单之外的做法的部分只剩根容器的多层静态柔光（`login-gradient`，随主题、克制上限见验收阈值）。验收以截图取样为准，用例在 `web/tests/acceptance/w7_login_gradient.mjs`（含票 200 的介绍面随主题取样用例），静态断言在 `web/scripts/check-ui-foundation.mjs` 的登录断言组与 G-01 固定色值扫描。

其余页面没有登记品牌方向，按规范 2.6 执行。另有两处渐变不属于品牌方向：看板分流图的连线渐变（`web/src/components/dashboard/flow-chart.tsx`，透明度 0.26）和 1px 网格背景线（`web/src/index.css`）。它们是装饰性渐变，按 23.5 由维护者裁决保留，正式例外登记在第 19 节 E-16。

## 6. 内部滚动登记

按规范 6.2 的判定顺序，本项目登记了这几处内部滚动：

| 位置 | 属于哪一类 | 做法 |
|---|---|---|
| 列表页的表格表体 | 表格表体 | `<DataTable fill>`（票 185 起所有表格只有它）：表体 `min-h-48 flex-1 overflow-y-auto`（`fillFloor={false}` 时 `min-h-0`），分页条 `shrink-0` |
| 侧栏导航树 | 固定高度的侧栏 | 侧栏自身滚动 |
| 上游模型抽屉（`web/src/components/models/upstream-model-drawer.tsx`） | 浮层 | 右侧满高；固定壳（`SheetHeader` / `SheetBody` / 固定底栏），`SheetBody` 唯一纵向滚动 |
| 页签页的页签内容区（用户管理、网关策略） | 登记例外 | `Tabs fill`：页签内容区 `min-h-0 flex-1 overflow-hidden`，高度固定；里面的表格或表单各自滚动 |
| 模型试验的结果区、参数面板、会话列表 | 持续追加的流式内容（结果区）与固定高度的面板 | 各自 `overflow-y-auto`：`web/src/pages/playground.tsx`、`web/src/components/playground/params-panel.tsx`、`web/src/components/playground/session-list.tsx`；窄屏下改为整页滚动 |
| 模型试验的模型选择弹窗候选列表（`web/src/components/playground/model-dialog.tsx`） | 浮层（规范 6.2） | 弹窗壳固定（`DialogContent` 不滚动）+ `DialogBody` 承载正文滚动；候选列表是登记的固定高度内滚例外（`data-slot="model-dialog-list"` 固定 `h-64` 内部 `overflow-y-auto` / `Command` 带 `min-h-40`）；去分页：按 200 一页沿 `next_offset` 一次拉全启用公开模型，搜索在弹窗内对已加载候选本地即时筛选，一次渲染上限按第 19 节 E-20 登记；底部思考等级固定在 `DialogFooter`；加载 / 空 / 错误 / 正常四态共用同一列表高度 |
| 用户管理余额流水抽屉（`web/src/components/users/ledger-drawer.tsx`） | 浮层（最小改动特例） | 保留各分支内部滚动（错误 / 加载 / 空 / 表格各自 `min-h-0 flex-1 overflow-y-auto`），未套 `SheetBody`；登记待统一迁移时删除 |
| 模型页「公开模型」自动分组的候选列表 | 登记例外（同一表单里可勾选的候选，条目数随自动注册行增长） | 只在这一处竖向滚动：`data-slot="auto-models-list"` 带 `max-h-72`，外层表单整页滚动 |
| 模型页「价目」页签 | 登记例外（规范 6.2 判定第 5 步的「一页多表」） | 三张表各自带分页，竖向滚动只收在 `data-slot="pricing-sections"` 容器一处；表体不自滚、不套 `table-responsive` 的视口上限，各保底 `min-h-64`，横向滚动仍留在表格内部（ADR-050，票 174 收敛） |

浮层（弹窗、抽屉、确认框）统一「固定壳 + 唯一纵向滚动槽」：`DialogContent` / `SheetContent` / `AlertDialogContent` 不滚动（`overflow-hidden` + 视口高度 token），标题栏（`DialogHeader` / `SheetHeader` / `AlertDialogHeader`）、底栏（`DialogFooter` / `SheetFooter` / `AlertDialogFooter`）与关闭按钮（`ModalCloseButton`，`z-[var(--z-sticky-head)]`）固定在壳层；正文滚动只由 `DialogBody` / `SheetBody` / `AlertDialogBody` 承担（`min-h-0 flex-1 overflow-y-auto overscroll-contain`）。除本表登记的例外（模型选择弹窗的 `model-dialog-list`、余额流水抽屉的分支滚动等）外，调用点不得再放第二个纵向滚动容器；扫描清单在 `web/scripts/check-ui-foundation.mjs` 与 `web/scripts/list_contract_gate.mjs` 的「浮层正文」surface。

一屏页面的配方（W11，ADR-050；「一屏」指页面不滚、`main` 的 `scrollHeight === clientHeight`）：页面根 `flex h-full min-h-0 flex-col gap-4`；页头、筛选行、工具条 `shrink-0`。列表页都套一屏；带页签的页面根节点也套一屏，滚动收在页签内容区里。其余页面不套，保持页面内容区滚动。页签条固定一行、不横向滚动，放不下时文字截断并在悬停或键盘聚焦时显示完整页签名（规范 8.2）；`TabBar` 统一了页签页与运营设置、用户设置的子导航（ADR-053；W13 票 96 对齐）。

## 7. 反馈策略

- Toaster：右上，偏移 top 80、right 16（顶栏 64 加间距 16），同屏最多 3 条，关闭按钮常驻。取值在 `web/src/lib/toast-policy.ts`。
- 时长：成功与信息类 3 秒；错误类与警示类 8 秒（ADR-052）。撤回：不提供。
- 错误与警示类提示带一个动作，标签封闭为「重试」「查看详情」，取值与类型在 `web/src/lib/toast-policy.ts`，入口是 `web/src/lib/notify.ts` 的 `notify.error()` 与 `notify.warning()`（规范 10.2）。成功与信息类不开放动作。
- 通知中心只收需要处理的事：数据源 `GET /api/v1/notifications`，三类筛选（配置、计费、运行），已读状态只存浏览器（`slipstream.notification-read.v1`，最多 500 条）。按需拉取：面板关闭时只每 60 秒取一次计数 `GET /api/v1/notifications/count`（只为顶栏徽章），列表在点开面板时才请求、每次 50 条；徽章与面板用同一份 id 列表算未读，两态数字一致。登录成功、保存成功、复制成功只弹提示，不进通知中心（ADR-044）。
- 保存生效的等待提示：`SAVE_SLOW_AFTER_MS = 1000`，超过 1 秒显示「正在等基座网关确认，最长 30 秒」。

## 8. 确认清单

按 ADR-053 第二轮把确认分三档（规范 10.3）。确认框按钮写动词，不写「确认删除」；说明里写明影响条数与后果。

- 普通确认（不可逆但影响面小）：
  - 删除上游渠道：列表与详情各一处，同一语义。
  - 删除用户。
  - 批量删除上游渠道、公开模型、上游模型、连接密钥：标题写「删除选中的 N 个 …？」，说明写明条数与影响。
  - 重置连接密钥：写明重置的是 1 把密钥的材料、旧材料立即失效、使用它的客户端会收到 401、新密钥只显示一次。
  - 重置用户密码：写明影响 1 个账号、旧密码立即失效、该账号已登录的会话全部注销。
  - 删除上游模型的周期冷却规则（`web/src/components/models/upstream-model-drawer.tsx`）。
  - 导入价目 JSON（`web/src/components/pricing/price-io.tsx`）：确认框写明将覆盖 N 条价目并触发补算与补扣，N 取文件里的价目条数；补扣笔数与金额以导入结果为准，确认框不写具体笔数。Enter 直达与「开始导入」按钮两条路径走同一处确认。
  - 导入改写规则 JSON（`web/src/components/transforms/transforms-io.tsx`）：确认框写明将用文件里的规则覆盖当前编辑器草稿（其中未保存的修改无法恢复）、导入只写进草稿不会直接保存或下发且还要点保存，以及原始改写直通表达式错误在导入阶段不可检出。Enter 与「导入草稿」按钮两条路径走同一处确认（票 218）。
  - 余额调整的扣减（负数）（`web/src/components/users/balance-adjust-dialog.tsx`）：确认框写明余额流水只追加、不改写，写错只能再记一条反向调整冲正。正数入账不弹确认。
- 强确认（影响面大，写明后果并要求输入对象名或动词）：
  - 回滚配置到旧版本：输入「回滚」二字才能确认（`web/src/pages/config_revisions.tsx`）。
  - 批量删除用户：说明写明条数与后果（软删除、余额与流水保留存档），输入「删除」二字才能确认；选中里只要有一个删不掉（根用户或有下级），整批都不删（`web/src/components/users/users-panel.tsx`，票 154）。
  - 保存网关策略（`web/src/pages/gateway-policies.tsx`）：确认框列出待保存的分区数与分区名（直接复用保存栏的三份计数），写明将下发到基座网关并立即影响线上流量，输入「下发」二字才能确认。2026-12-15 维护者裁定由普通确认升为强确认（票 139）。
- 可直接执行（可逆，或影响面小到不值得打断）：启用、停用、切换视图、保存草稿等可逆操作；单条删除公开模型、上游模型、连接密钥与自定义角色（`web/src/pages/roles.tsx`）直接执行、无确认（行内入口）。2026-12-13 维护者裁定：这四类不升级普通确认，误点即生效的风险保留。
- 不属于业务操作确认、予以保留的一项：关闭或切换会丢掉未保存的改动时，先问一句「放弃修改？」。它有五处实现：两个共享钩子（`useDialogDraftGuard`、`useDirtyGuard`），加三处页面自己写的确认（`web/src/components/models/upstream-model-drawer.tsx`、`web/src/components/roles/role-drawer.tsx`、`web/src/pages/upstream_detail.tsx` 切页签时）。页面注册的脏标记统一进共享通道（`web/src/lib/dirty-state.ts`），链接、刷新、浏览器后退与前进、程序化跳转与顶栏菜单由 `web/src/components/layout/dirty-navigation-guard.tsx` 拦截（票 143）。文案必须写明关闭后将丢失（ADR-044）。
- 关掉一次性密钥弹窗会丢掉没复制下来的明文（创建用户的初始密码、重置连接密钥后的新明文），同样不属于业务操作确认：没点过「复制」时，关闭按钮、Esc、遮罩三条路径都先问「关闭后将无法再次查看这个密钥，确定关闭？」，复制成功过则直接关闭。与上一条共用 `useDialogDraftGuard`（`web/src/components/users/one-time-secret-dialog.tsx`）。

## 9. 反馈文案

通则见规范第 10 章。下面是本项目的落地写法（ADR-044）：

- 保存按钮标签：`保存` → `正在生效` → `已生效` 或 `这次没有生效`。与规范 10.4 的写法不同，以这里为准；10.4 属规则档，「登记为项目偏离」这句话本身就等于例外，正式条目见第 19 节 E-15。失败时按钮旁保留原因，不把错误只放在提示里。
- 失败文案以「这次没有生效」开头，后面接后端给的中文原因；后端只给了状态码时用中文兜底。
- 写请求超时是第五种态，不算失败：文案「请求超时，服务端可能已生效；请先刷新核对再决定是否重试」，提交按钮在刷新核对前禁用并写明原因。按现有超时错误码（无 HTTP 状态且 `code = "timeout"`）判定（票 141）。
- 后台延迟写明：报表页标题旁写「数据随用量回流更新（默认 10 秒，可在运营设置调整）」。日志页不写回流周期（2026-12-09 裁定：这条信息不展示，延迟只在空态说明「刚发出的请求可能还没到」）。
- 只读字段写明由谁决定、去哪里改。例如模型试验的「思考等级（只读）」注明由模型登记决定，按钮是「去模型管理」。
- 四类反馈：版本冲突（409）说明别人已经改过，并给「加载最新内容」；重名指明字段与值，挂在字段旁；请求写错（422）逐行列出「字段：原因」；改价后的成功提示写明补算条数、补扣金额、余额不足已停用的用户数。余额不足时列表显示「余额不足，调用已停」。
- 用词（ADR-052）：**撤销**指把没保存的改动改回已保存的值；这件事不再叫「恢复」。W13 票 97 已把脏字段原语里的「恢复」「恢复全部」改成「撤销」「撤销全部」，回滚确认里的「可再次回滚撤销」也改成「回滚」，全仓搜索不再命中旧词。
- 回归时优先搜四样：`disabled={` 后面没有解释的按钮；`toast.success("已` 开头却不说去向的提示；直接拼 `error.message` 的英文原话；`ConfirmDialog` 的新增用法。

## 10. 表格与卡片

- 凡表必有列设置（显示与隐藏列，持久化到 localStorage，key 是 `slipstream.cols.<page>.v<版本>`，带「恢复默认」）。版本后缀与读写入口统一在 `web/src/lib/column-settings.ts`：升版只改那里的 `COLUMN_SETTINGS_VERSION`，旧键由迁移逻辑读一次并回写，用户设置不重置（票 182）；价目页三个视图各用一个页面键（`slipstream.cols.pricing.upstream|public|cache`）。无列可隐的极简表不另开口子：按 0.5 登记到第 19 节（2026-12-15 核对：全站没有这一类表，故暂无条目；出现时追加一条 E-编号，代码注释不算登记）。
- 有限集合的筛选项（下拉选项是固定枚举）在选项名后显示命中数量，显示口径叫「名称（N）」：数量由后端在其余筛选生效的前提下按该维度分组算出，与列表分开请求、互不等待；0 条时显示 `0` 并禁用该项（「全部」始终可选，用来清掉筛选）；数量拿不到、该表计数封顶（如日志 10000）或请求出错时不显示数字，不拿 0 冒充（规范 6.7；票 103）。原语见第 18.2 节 `FilterSelect`。
- 默认排序是时间倒序；可排序列点击表头循环升、降、取消。
- 两行式行高 52（最小高度），用 `rowHeight="two-line"`。已接线：使用日志、上游渠道、上游详情的模型表、模型管理的公开模型与上游模型两张表、价目三表、用户管理的角色表、审计日志的认证失败表（`web/src/components/audits/auth-failures-panel.tsx`）。上游详情的密钥表已改为单行裸表，不套两行式。单行表不强制。
- 数值列的表头与表体同时右对齐并等宽（列定义里的 `numeric`），不由页面手写。
- 列定义只有一种形态（维护者 2026-12-16 裁定）：页面写 `TableColumn`（`key` 是列 id，`label` 是表头与列设置菜单名，`cell` 是单元格渲染；`align` / `numeric` / `identifier` / `sticky` / `width` 摊平在列定义上），表格组件内部再折成引擎的列定义；页面不直接写引擎的列定义类型，也不另传列名映射。可排序列给 `sortable` 与 `sortValue`，排序取值必须是标量：返回整行会让该列退出全局筛选（搜索框变死控件）、字符串列首次点击变降序；缺值（未配价等）升序降序都排最后。表头是节点的列（如勾选列）写 `hideable: false`，不进列设置菜单。
- 只有操作列冻结，且只在 ≥lg 生效（票 176；规范 6.4 第 8 条、「小屏横向滚动时操作列仍可见」在窄屏让步）。**标识列（第一列）不冻结**（维护者 2026-12-15 裁定，取消 W13 票 92 的左冻结）：第一列固定死会占掉可用宽度，全部表格的第一列都随横向滚动走，列定义用 `identifier: true` 标记（只拿窄屏列宽上限与默认左对齐，不产生任何 sticky）。`<lg` 操作列也不 sticky，所有列随内容横向滚动；标识列在窄屏另有硬上限：`<sm` 收紧到 6rem，`sm` 到 `lg` 取列自己的声明宽度（`--col-narrow-min` / `--col-narrow-max`，由 `tableColumnWidthStyle` 写到 th 与 td），溢出省略；`≥lg` 仍按票 161 随内容自适应、不截断。表格的横向滚动只在内层 `data-slot="table-wrap"` 上（`overflow-x-auto` 与 `overflow-y-clip`），纵向留给外层容器：既满足「一个容器一次只允许一个轴滚动」，又保住吸顶表头与冻结列。
- 有启用、关闭这类行操作的表格不设状态列：状态由行底色、操作文案和名字旁的状态图标表达；模型只在状态不是正常时显示 `StatusIcon`（词表「状态图标」）。
- 卡片内边距两档：默认 24，紧凑 16（`Card` 的 `size`）。已批准的例外：设置网格 `web/src/components/settings/tile.tsx` 用 12。
- 图表轴标签字号 12。

## 11. 看板八卡

八张卡的清单在 `web/src/components/dashboard/metric-cards.tsx`：请求量、词元、缓存、费用、成本与毛利率、平均输出速度、RPM、TPM。不新增卡片。列数按 Tailwind 断点跳三档：<640 两列、640 起三列、1024 起四列（4+4）、1536 起六列（6+2，单卡 195px）。每卡一个分类色的图形。右栏是一条 260px 的轨道，宽度常量在 `web/src/components/dashboard/rail.ts`（ADR-050）。

「平均输出速度」的口径与日志页「输出速度」一致：只算流式请求，生成窗 = 总耗时 − 首字耗时（短于 100ms 的样本不进），区间内先求和再相除（token 加权，不是每条速率的算术平均），所以慢而长的请求权重更大；卡面说明写「词元 / 生成时长 · 样本数」，时长走 `fmtSpan`（不足 1 分用秒、不足 1 小时用分、再往上用小时）；没有可算样本时卡面写「样本不足」。数据随 `GET /api/v1/reports/latency` 的 `output_speed` 一起下发，环比走 overview `previous.latency.output_speed.tps`。


默认时间范围是近 24 小时（维护者 2026-12-09 裁定：看板看的是当天与最近一轮，7 天会把今日涨幅摊薄）。八卡与环比走 `GET /api/v1/reports/overview`，只认显式 `from_ms/to_ms`，所以 `web/src/components/time-range-picker/window.ts` 把预设换算成与后端 `resolve_range` 同口径的窗口：今天从本地 00:00 起；近 24 小时对齐整点后回退 23 小时；7/30 天覆盖含今天在内的 N 个本地日。按「当前时刻往前推」换算会让卡片数字与趋势图（按本地整日分桶）对不上，差额随当天已过时长变化。浏览器时区与报表时区不同时仍有偏差，属展示层已知近似。

每卡带一行环比（极性、变化率数学与时段文案在 `web/src/components/dashboard/comparison.ts`，文案、语义色与方向在 `web/src/lib/comparison.ts`；卡片与看板共用，卡片不反向引用看板模块，票 99）：对比时段是同一时间窗的上一等长时段，取 `GET /api/v1/reports/overview` 的 `previous`（`previous_from_ms` / `previous_to_ms`），时段写进该卡说明；上期该指标为 0 或算不出时写「上期无数据」，不写 0%，没有上期数据时整行不显示、说明里也不提对比。涨跌色：请求量、词元、RPM、TPM 用中性色；缓存命中率、毛利率与平均输出速度涨为成功、跌为警示；费用涨为警示、跌为成功。

## 12. 数字格式

单一来源有两个：数字走格式化模块 `web/src/lib/format.ts`，时间走时间模块 `web/src/lib/time.tsx`。页面不得自写 `toFixed`、`toLocaleString`，也不得自己拼日期字符串。括号里是对应的函数名。

| 场景 | 规则 |
|---|---|
| 计数、词元、TPM（表格与提示行） | 千分位整数（`fmtInt`）；表格不缩写 |
| 计数、词元、TPM（看板指标卡） | ≥1,000 进位 `fmtCompactCount`：K 起、每档到「下一档 SI 值 ×10」才升级（10,000.00K → 10.00M），档内 2 位小数千分位（1,845.75K 不升 1.85M）；金额不进位（维护者 2026-12-08 口径） |
| 图表轴 | 计数只留整数紧凑格式（`fmtCount`，K / M / B）；金额走 `compactMoney`，micro 只换算一次到主单位，不足 1 按精度保留小数（非零不归零、不挂虚假单位），1 至 999 取整、千起 K / M / B / T 等紧凑档只留整数，负数符号在币种符号之前 |
| RPM | 2 位小数（`fmtRpm`） |
| 百分比 | 1 位小数；`fmtPct` 收 0 至 1 的比例，`fmtPctPoint` 收已经是百分数的值；非零但不足 0.1% 的写 `<0.1%`，精确 0 写 `0.0%` |
| 缓存命中率 | 缓 ÷（入 + 缓），口径见词表 §5 |
| 金额（表格、汇总、指标卡） | 2 位小数并带千分位分组（`fmtMoney`），分组规则与计数同一套；未配置显示「-」，不渲染 0 |
| 账本变动 | 正负号在货币符号之前，金额同 `fmtMoney` 分组（`fmtSignedMicro`） |
| 单请求金额 | 最多 6 位小数，去掉末尾 0（`fmtMoneyExact`） |
| 均值与汇总 | 2 位小数（`fmtMoneyAvg`） |
| 单价 | 2 位小数；小于 0.01 时升到 4 位（`fmtPriceAmount`、`fmtPricePerM`、`fmtUnitPriceMicro`） |
| 延迟 | 秒，2 位小数 |
| 吞吐 | 1 位小数加 `t/s`（`fmtThroughputRate`）；100 及以上取整并千分位；不进位（日志表格与看板卡同源）；无法计算显示「-」 |
| 时间 | 唯一写法 `yyyy-mm-dd hh:mm:ss`（`formatDateTime`，规范 9.2）；区间用「至」连接，看板副标题与各列表页选择器按钮共用 `timeWindowLabel`，不得另写斜杠格式 |
| 缺失值 | 统一显示 `-`，不显示 0、空串、`NaN`、`null` |

## 13. 语义色与延迟分位色

两套机制，不混用。

- 语义色五档（成功、警示、信息、危险、中性）：token 三件套在 `web/src/index.css`，映射在 `web/src/lib/semantic-tone.ts`，页面不得自拼裸色。
- 动作语义色：`web/src/lib/icons.ts` 的 `ACTION_TONES`。启用是成功，关闭与冷却是警示，解除是成功，测试是信息，删除是危险，其余中性。行内动作统一用 `ui/action-button`，图标加文字双编码；`sm` 档（表格行内操作）在 `lg`（1024）以下只留图标，文字仍留在 DOM 里，可访问名走 `aria-label` 与 `title`（票 163，规范 7.11 与 14.2）。
- 余额增减方向（2026-12-28 维护者裁定，仅前端展示）：`web/src/lib/balance-direction.ts` 单一映射；`delta > 0` 用成功绿 `text-success-text` + `TrendingUp`，`delta < 0` 用危险红 `text-danger-text` + `TrendingDown`，0 用中性 + `Minus`。只用于账本“变动”列和通用调账弹窗的金额方向预览，保留 `+`/`−` 符号与“增加余额/扣减余额”文字，不只靠颜色区分；不改后端接口、权限或记账。
- 延迟分位色（只用于日志耗时的竖色条）：不锁死毫秒值，按当前时间窗的分位数动态锚定，≤P50 绿、P50 至 P95 黄、>P95 红。实现在 `web/src/components/logs/latency-tone.ts`，分位数来自报表延迟接口的 `all` 块。

## 14. 上游密钥状态

逐把「测试连接」的结果落在密钥行：失效标红（危险），成功标绿，未测为中性。每把密钥可以「替换」，旧值立即失效（ADR-047）。

## 15. 权限驱动的显隐

操作入口的显隐只看权限键（`usePermissions().can(...)`），不看角色名或实体类型（规范 7.10）。后端另行校验。

权限键目录在后端：`api/src/l05_service/rbac.py` 的 `Permission(...)` 条目，共 38 个（2026-12-06 核对；分组是主数据 8、流量治理 4、治理 7、计费 6、用量 4、账号 8、模型试验 1），词表 §7 记的也是 38 个。前端没有集中的目录，各处直接写键名，经 `web/src/components/auth/require-permission.tsx` 与 `usePermissions().can(...)` 判断。

一处入口可以由几个权限键共同决定：`routes.ts` 的 `PermissionSpec`（一个键，或一组键）表达「任一满足即放行」，判定只走 `permissionAllows(spec, can)` 这一个实现，路由守卫、侧栏、页签与命令面板同一口径；页面权限必须与页签权限同宽，不能出现进得了页签却进不了页面（票 155，规范 7.10）。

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

`docs/GLOSSARY.md`。门禁是 `web/tests/terminology_audit.mjs`（`--strict`），破折号与区间写法的棘轮基线在 `web/tests/terminology_baseline.json`。区间用「至」，缺值用「-」。

## 18. 公共组件

分两部分：先对齐规范 19.2 的最小集，再列最小集之外本项目自己抽出来的公共组件。

### 18.1 与规范 19.2 最小集的对应

| 19.2 的组件 | 本项目文件 |
|---|---|
| Button | `web/src/components/ui/button.tsx` |
| IconButton | `web/src/components/ui/icon-button.tsx`（类型层强制 `aria-label`，`title` 缺省跟随 `aria-label`） |
| Input、Textarea、Label | `web/src/components/ui/input.tsx`、`ui/textarea.tsx`、`ui/label.tsx` |
| Select、Combobox | `web/src/components/ui/select.tsx`、`ui/async-combobox.tsx` |
| Checkbox、Switch | `web/src/components/ui/checkbox.tsx`、`ui/switch.tsx` |
| Tabs、Dialog、Drawer | `web/src/components/ui/tabs.tsx`、`ui/dialog.tsx`、`ui/sheet.tsx`（抽屉） |
| Popover、DropdownMenu、Tooltip | `web/src/components/ui/popover.tsx`、`ui/dropdown-menu.tsx`、`ui/tooltip.tsx` |
| Badge、StatusBadge | `web/src/components/ui/badge.tsx`、`web/src/components/ui/status-badge.tsx`（状态用 `StatusBadge`：tone 映射语义色，带文字加状态圆点） |
| Card | `web/src/components/ui/card.tsx` |
| PageHeader、PageShell | `web/src/components/layout/page-header.tsx`、`components/layout/app-shell.tsx` |
| Toolbar | `web/src/components/governance/panel.tsx` 的 `PageToolbar`（入参 `filterCount`：传了才在 `<lg` 收起成一行「筛选（N）」开关，不传保持常显，见第 21 节 14.2 行，票 162） |
| DataTable | `web/src/components/data-table.tsx`（唯一表格，票 185 并入原 `ModelsTable` 与 `PriceTable`）：`fill`/`fillFloor`/`scroll`、`rowHeight`、列设置、`bodyView` 表体插槽、`noMatch` 无匹配空态、`storageLegacy` 旧键迁移 |
| DataState | 没有统一的四态容器；空态与错误态在 `web/src/components/governance/panel.tsx`，加载态用 `ui/skeleton.tsx`（第 21 节） |
| EmptyState、ErrorState、Skeleton | `web/src/components/governance/panel.tsx` 的 `EmptyState`、`ErrorState`；`web/src/components/ui/empty.tsx`；`ui/skeleton.tsx` |
| ConfirmDialog | `web/src/components/ui/confirm-dialog.tsx` |
| FormField | `web/src/components/ui/field.tsx`（`Field` 的 `required` 在标签后加星号；表单顶部写「* 为必填项」） |
| Toaster 与 notify() | `web/src/components/ui/sonner.tsx`、`web/src/lib/notify.ts` |
| MetricCard | `web/src/components/stat-card.tsx` |
| Pagination | `web/src/components/ui/pagination.tsx`（服务端与客户端分页共用，每页条数选项在 `PAGE_SIZE_OPTIONS`） |
| DateRangePicker | `web/src/components/time-range-picker/time-range-picker.tsx`（带快捷项；单日期字段暂用原生日期输入，出现第二处再按 19.1 抽离） |
| ColumnSettings | 内置在 `web/src/components/data-table.tsx` 的列设置菜单（每表一个 `storageKey`，带「恢复默认」，第 10 节） |
| CommandPalette | `web/src/lib/command-palette.ts` 的动作与对象清单 + `web/src/components/global-search.tsx` 的浮层 |
| Breadcrumb | `web/src/components/layout/topbar.tsx` 内联（仅顶栏一处使用，未抽成组件，第 19 节例外） |

### 18.2 最小集之外的公共组件

| 组件 | 所在文件 | 用途 |
|---|---|---|
| ActionButton | `web/src/components/ui/action-button.tsx` | 行内与工具条动作：动词映射图标与语义色（第 13 节） |
| StatusIcon | `web/src/components/ui/status-icon.tsx` | 模型与密钥状态：图标加悬停说明，用语义色 |
| IconBadge | `web/src/components/ui/icon-badge.tsx` | 指标卡与卡片标题的图标底座 |
| HoverInfo | `web/src/components/ui/hover-info.tsx` | 图标旁的点开与悬停说明；触屏轻点先开详情、第二下才执行底层动作（卡片是链接、表格行是跳转行时，浮层不会被同一次轻点抢先导航走） |
| DirtyField、DirtySummary、DirtySaveButton、DirtyFooter | `web/src/components/ui/dirty-field.tsx` | 脏字段标记、待保存计数、撤销与保存 |
| SaveBar | `web/src/components/ui/dirty-field.tsx` | 表单页贴底常驻操作栏：左侧放摘要或次要操作（如测试连接），右侧放主保存；不带脏计数时用它，带计数用 `DirtyFooter`（规范 6.3 表单页骨架、第 12 章；ADR-053） |
| FilterTags | `web/src/components/ui/filter-tags.tsx` | 列表结果上方的已选条件标签：每个可单独移除（移除按钮独立可聚焦、24×24、有可访问名称），末尾「清除全部」；空数组不渲染（规范 6.7 / 7.6 / 15.3） |
| FilterSelect | `web/src/components/ui/filter-select.tsx`（选项与计数渲染在 `web/src/components/ui/select.tsx` 的 `SelectOptions` / `SelectItem`） | 有限集合筛选下拉：选项名后显示命中数（右对齐、等宽数字、弱化色），计数由 `components/ui/select.tsx` 的 `count` 插槽渲染；0 条的选项禁用并显示 `0`（`alwaysEnabled` 的「全部」项除外），禁用项用 `aria-describedby` 说明「当前条件下没有匹配」；选项的可访问名含命中数（`名称（N）`，计数未知时只有名称），计数未知时 `count` 为 `undefined`、不显示数字。计数与列表分开请求，随其它筛选变化（规范 6.7 / 7.9；票 103）；日志页是例外：状态计数随列表响应一起返回，不再单独请求（票 147） |
| PasswordInput | `web/src/components/ui/password-input.tsx` | 密码与密钥值的显示切换：右侧眼睛按钮在明文与掩码之间切换，`aria-pressed` 表达当前状态（规范 7.4、15.2） |
| RequiredMark、RequiredFieldsNote | `web/src/components/ui/field.tsx` | 必填标记与必填说明：`required` 字段标签后加星号，表单顶部统一写「* 为必填项」（规范 12） |
| 列表 URL 状态 | `web/src/lib/list-url-state.ts`、`web/src/lib/use-list-url-state.ts` | 列表的页码、每页条数、排序与筛选写入 URL（`page` / `pageSize` / `sort=列id.asc`）：默认值不写、非法值回落默认；默认每页 50（规范 6.7，公共件常量 `DEFAULT_PAGE_SIZE`：值来自后端 `deps.py`，经生成契约下发，票 189）；筛选、排序、每页条数变化回第 1 页。树/列表等视图切换也写进 URL；客户端过滤排序的列表按临时口径：本地过滤排序切片 + 服务端分页渲染（规范 13） |
| 命令面板动作组 | `web/src/lib/command-palette.ts`、`web/src/components/global-search.tsx` | 命令面板最前一组「动作」，与各列表页页头的新建入口一一对应；没有权限的动作不渲染（规范 8.1、7.10） |
| 详情页标题跟随 | `web/src/lib/detail-title.ts` | 详情页载入后把对象名递给外壳，顶栏标题成为「页面名 · 对象名」；新建态、加载中与卸载后回落到页面名（票 155，规范 8.2、13） |
| 类型列短标签 | 通用做法（日志列表见 `web/src/components/logs/columns.tsx`；其余列表页同） | 类型列不写长句，用分类短标签（`Badge`）表达；完整说明放悬停或详情（规范 6.4、7.6） |
| ConflictNotice | `web/src/components/ui/conflict-notice.tsx` | 409 版本冲突：说明并给「加载最新内容」 |
| Alert | `web/src/components/ui/alert.tsx` | 页内提示条（错误、警示、信息） |
| SortIndicator | `web/src/components/ui/sort-indicator.tsx` | 表头排序箭头（规范 7.7） |
| Spinner | `web/src/components/ui/spinner.tsx` | 等待中的旋转图标 |
| CodeBlock | `web/src/components/ui/code-block.tsx` | 只读代码与 JSON 展示 |
| ToggleGroup、Toggle | `web/src/components/ui/toggle-group.tsx`、`ui/toggle.tsx` | 少量选项的单选与多选切换（主题、时间粒度） |
| SectionCard | `web/src/components/governance/panel.tsx` | 页内分区卡片：标题、说明、右上角动作 |
| SettingsTile、SettingsGrid | `web/src/components/settings/tile.tsx` | 设置页的磁贴与网格（12 内边距的例外见第 19 节） |
| NotificationCenter | `web/src/components/layout/notification-center.tsx` | 顶栏通知中心（第 7 节） |
| ConfigRevisionLink | `web/src/components/layout/config-revision-link.tsx` | 配置版本入口：顶栏徽章与运营设置「最近一次下发」共用，可点并落到网关策略的配置版本页签，读中给骨架、无版本时显示「未知」但照样可点（票 155，规范 8.2、13） |
| ErrorBoundary | `web/src/components/error-boundary.tsx` | 渲染错误兜底，按页重置 |
| RouteFallback | `web/src/components/route-fallback.tsx` | 路由懒加载的加载态 |
| RawJsonEditor | `web/src/components/governance/raw-json-editor.tsx` | 治理面板的原始 JSON 编辑 |

## 19. 例外登记

每条例外五项齐全（规范 0.5）。负责人都是维护者。例外只对规则档与默认值档生效；0.3 的八条红线不接受例外，登记了也不生效（规范 0.2、0.6）。

| 编号 | 位置 | 原因 | 负责人 | 日期 | 到期复查 |
|---|---|---|---|---|---|
| E-01 | 隐藏的 `<input type="file">` | 原语没有对应件 | 维护者 | 2026-11-18 | 不设（结构性例外） |
| E-02 | 表格的 `<tbody>` 与 `TR` / `TD` / `TH` | Radix 没有表格语义件，行与单元格用这几个原子 | 维护者 | 2026-11-18 | 不设（结构性例外） |
| E-03 | `web/src/components/settings/tile.tsx` 的 12 内边距 | 设置页的密集网格依赖这个密度 | 维护者 | 2026-11-27 | 不设 |
| E-04 | 旧文案「无状态」「上游失败」「确认删除」的残留（2026-12-06 复核） | 界面上已不渲染：前两者只留在代码注释、渲染结果里的负向断言与本词表第 9 节的词义说明里（盯源码的全仓扫描已随实现收尾删除）；「确认删除」是 `web/src/components/playground/session-list.tsx` 会话行的行内二次确认按钮文案，`web/tests/interaction_audit.mjs` 靠 `/^(确认\|确定)/` 识别这一类行内确认（票 97 裁定保留） | 维护者 | 2026-12-06 | 不设 |
| E-05 | `web/src/components/layout/notification-center.tsx` 的通知行 | 整行可点打开详情，行内没有第二个动作；Button 会压成按钮盒并改变行高 | 维护者 | 2026-12-09 | 不设 |
| E-06 | `web/src/components/models/modelsdev-bind-dialog.tsx` 的候选卡 | 整块可点的列表项语义（键盘上下选、回车确认），按钮原语会打断这套导航 | 维护者 | 2026-12-09 | 不设 |
| E-07 | `web/src/components/transforms/transforms-editor.tsx` 的规则摘要行与段落页签导航 | 整行展开折叠 + `aria-current` 的导航语义，不需要按钮盒 | 维护者 | 2026-12-09 | 不设 |
| E-08 | `web/src/components/data-table.tsx:767` 的表体空态 | 表体空态与表头、`min-h-48` 下限同处一个滚动区，补图标会把空态行推出 3 行下限、把吸顶表头挤出视口；标题、说明与操作仍在（规范 11.3 第 2 至 4 项），只省第 1 项的图标 | 维护者 | 2026-12-15 | 下一次改表体高度或空态排版时 |
| E-09 | `web/src/components/data-table.tsx:662` 的 `min-h-48 flex-1`（填满模式表体） | 一屏配方要求分页条常驻在表体之外、表体吃剩余高度；数据少时按规范 6.2 第 6 步收缩到内容高度，分页条会浮在半空，所以 1 行数据时表格盒仍占满剩余高度（6.2 第 6 步在此让位，行高不拉伸） | 维护者 | 2026-12-15 | 一屏配方改版时 |
| E-10 | `web/src/components/governance/gateway-policies/policies-tab.tsx` 的 `grid gap-3 lg:grid-cols-2` 行（CORS 开关与来源/暴露头同排） | 短的开关块与长的多行文本块并排，靠网格 `stretch` 等高，空洞落在卡片内部；规范 6.5 的取舍顺序要求先改内容、再改结构，拆开这组同源字段会让 CORS 的开关与取值分成两处 | 维护者 | 2026-12-15 | 下一波网关策略表单改版时 |
| E-11 | `web/src/components/layout/topbar.tsx:139` 的面包屑 | 只在顶栏一处使用，与顶栏的两级导航布局耦合（规范 19.1「出现 1 次留在原位置」）；抽成 19.2 的 `Breadcrumb` 会为单个调用点多一层 | 维护者 | 2026-12-15 | 第二处需要面包屑时（按 19.1 抽离） |
| E-12 | `web/src/components/dashboard/chart-theme.ts:9` 的 `seriesVar` | 槽位取模复用：第 17 个系列回到第 1 槽，与规范 2.5「不许循环复用槽位」相抵。当前 16 槽未耗尽（成员与模型最多 8 个系列），取模只作兜底；超限时按 2.5 先合并成「其他」或拆图 | 维护者 | 2026-12-15 | 首次出现超过 16 个系列的图表前 |
| E-13 | 第 3 行的规范出处与版本口径 | 项目按 0.10 复制了一份规范留档，但这一份在本仓库内被持续修改（第十、十一轮调整），与「以出处为准」不同；本项目在这一份上维护，版本口径按第 25 章的轮次记 | 维护者 | 2026-12-15 | 通用规范接住这些调整后复查 |
| E-14 | 第 2 节的层级 `--z-sticky-column` 9、`--z-sticky-head` 11、`--z-topbar` 30 | 5.4 的六档没有这三档：冻结列表头要排在吸顶表头之下，顶栏要盖住页内吸顶又必须低于下拉与遮罩；登录页没有顶栏，其顶部浮层（主题切换器、顶部提示槽位）沿用 30 档以盖住页内内容，属布局内部的排序；新增层级按 5.4 必须先登记才能进 | 维护者 | 2026-12-15 | 不设（结构性例外） |
| E-15 | 第 9 节的保存按钮文案（`保存` → `正在生效` → `已生效` / `这次没有生效`） | 10.4 属规则档；保存后要等基座网关下发确认，写「已保存」会让人以为已经生效（ADR-044） | 维护者 | 2026-12-15 | 规范 10.4 接受「生效」语义时复查 |
| E-16 | 看板分流图连线渐变（`web/src/components/dashboard/flow-chart.tsx`）与 1px 网格背景线（`web/src/index.css`） | 23.5 要求装饰性渐变的引入由人工裁决；这两处是装饰、不是品牌方向，维护者裁决保留（2026-12-15），所以不能按「不属于品牌方向」绕开 23.5 | 维护者 | 2026-12-15 | 下一波看板视觉改版时 |
| E-17 | 登录页 `web/src/pages/login.tsx` 的族内骨架 | 归表单页，但没有页头与底部操作栏：首屏只做登录一件事，底栏会与登录按钮重复；6.3 允许的族内差异只有可选区的有无，这里动了骨架，属例外 | 维护者 | 2026-12-15 | 登录页加第二步（如二次验证）时复查 |
| E-18 | 「快速上手」（`web/src/pages/quick-start.tsx`）作为内容页的滚动归属 | 6.3 的内容页只登记文档滚动；本页在应用型外壳内，外壳固定、内容区是唯一滚动区（6.2），故族内改用页面内容区滚动 | 维护者 | 2026-12-15 | 内容页出现第二例时改为族级登记 |
| E-19 | 用户设置的「我的花费」（`web/src/pages/settings.tsx`） | 6.8 要求全局筛选放工具条、始终可见；这五张卡共用「近 30 天」一个窗口，范围写在每张卡上而不是页头工具条：本页没有别的筛选，为放一个时间范围单加一行工具条等于多一行空壳。要不要改成页级时间选择器，随本条的到期复查一起定 | 维护者 | 2026-12-15 | 花费页支持自选时间范围时复查 |
| E-20 | 模型选择弹窗候选列表一次渲染上限（`web/src/components/playground/model-dialog.tsx`） | 17.5 要求一次渲染超过 200 行的列表使用虚拟化；模型候选最多约一千多条，需要不分页连续浏览与即时本地筛选，本项目不为此新增依赖：列表固定 `h-64` 内滚、每行只渲染模型名与目标数/路由徽标，浏览器验收覆盖打开与滚动 | 维护者 | 2026-12-23 | 候选上限超过约 2000 条或列表打开/滚动出现卡顿时改为虚拟化 |
| E-21 | 全站页头不渲染说明行（`web/src/components/layout/page-header.tsx`） | 8.2 的页头结构含「说明（一行）」、14.2 的页头说明按断点收起；维护者 2026-12-23 裁定系统已足够简单便捷，页头不需要说明行，只保留返回、标题、状态徽章、附加槽与操作（移除 `description` prop 与 `data-slot="page-header-desc"`，不设替代提示） | 维护者 | 2026-12-23 | 维护者要求恢复页头说明时复查 |

## 20. 检查映射

规范 19.4 的二十一个门禁编号在本仓库的落点。编号只增不减；一个具体规则只登记一条检查，章节级引用允许聚合（规范 19.4），避免同一规则在两处各保证一遍。落点是脚本的，脚本都在默认门禁里（本地 `verify.ps1`、`verify.sh`，CI `.github/workflows/ci.yml`），脚本名与门禁的对应见 `CONTRIBUTING.md` 的「门禁清单」。

| 编号 | 落点（脚本与用例组名） | 动作 | 存量基线与未覆盖部分 |
|---|---|---|---|
| G-01 | `web/scripts/check-ui-foundation.mjs` 第 14 节，检查「G-01 视觉裸值按文件基线只减不增（规范 0.4、19.4 的 G-01）」；同脚本第 14b 节，检查「G-01 固定色值：页面与业务组件源码不得出现固定配色（规范 0.3 第 1 条、0.4、2.1、2.7；19.4 的 G-01）」 | 新增 | 裸值扫描扫 `#色值`、`[Npx]`、`[Nrem]`、`[Nms]`、`duration-[…]`、不带 token 的 `z-[…]`、裸数字 `z-N`（如 `z-30`）与 `shadow-[…]`；按 0.4，`[var(--…)]`、栅格模板、选择器变体三类不算（用量见第 21 节）；token 文件 `web/src/index.css` 除外。存量 34 处 / 21 个文件记在 `web/scripts/ui_bare_values_baseline.json`（票 200 收紧：登录页 7 → 4，只剩宽度类；2026-12-23 收紧：dialog.tsx 2 → 0；票 104 收紧；票 91 初版是 63 处 / 31 个文件），按文件只减不增：超出基线失败，基线内残留只提示，变少只提示可收紧；`cd web && node scripts/check-ui-foundation.mjs --update-baseline` 重写基线。未覆盖：`em`、`%`、`vh` 等其它单位与不带单位的任意值（如 `tracking-[0.12em]`）不在 0.4 收窄口径里，暂不拦。**固定色值扫描**（票 200 补的独立扫描，覆盖现行裸值口径不含的形态）：独立十六进制色值、`rgb()`/`rgba()`（含 Tailwind 任意值里 `_rgba(` 形态）、Tailwind 固定调色板类（含白黑系与 `/透明度` 或 `/[透明度]` 任意值变体，如 `text-white`、`border-white/10`、`bg-white/[0.045]`）；项目自己的语义令牌类不算命中：`web/src/lib/semantic-tone.ts` 的 `border-neutral`、`bg-neutral` 与 Tailwind 的 neutral 家族同名，但没有色阶数字、是项目令牌类，匹配口径要求带色阶数字（`neutral-500` 算命中，`bg-neutral`、`border-neutral`、`bg-neutral-soft` 不算）；范围沿用界面门禁的界面源码清单（全部页面与组件源码，排除全部测试文件与令牌文件 `index.css`）；例外按第 19 节已登记的条目（票 200 清完为零条，登记失效同样失败）。登录页的十六进制按文件豁免已随票 200 移除（实施顺序：先色值 token 化、再去豁免、最后降基线） |
| G-02 | `web/scripts/check-ui-foundation.mjs` 第 15 节，检查「G-02 动效属性只允许登记的存量（规范 16.2、16.3、19.4 的 G-02）」 | 新增 | 禁 `transition-all`、过渡或动画 `width` / `height` / `top` / `left` / `margin`、`animate-bounce`、`hover:scale-*`；CSS 里的 `transition: all` 与动画布局属性的 `@keyframes` 一并算。存量 0：票 95、96 把最后 2 处 `transition-[width]` 清掉后，脚本的 `G02_STOCK` 已清空（第 21 节「16.2 动效属性」随之删掉）。清单外新增失败，登记失效（实现改掉后没删登记）也失败，免得留下死登记。未覆盖：`transition-colors` 等非动画属性的过渡不逐条校验，靠禁表兜底 |
| G-03 | `web/scripts/check-ui-foundation.mjs` 第 16 节，检查「G-03 渐变文字、发光彩色阴影与卡片玻璃拟态（规范 2.6、19.4 的 G-03）」 | 新增 | 禁 `bg-clip-text`、不带 token 的 `shadow-[…]` / `drop-shadow-[…]`、普通卡片的 `backdrop-blur`；登录页原按文件豁免，已随票 200 移除（介绍面跟随主题后，主题切换器的玻璃拟态删除、主按钮承托阴影收进三档，全仓零命中，不再按文件豁免）。未覆盖：CSS 里直写的 `box-shadow` 与 `filter: blur()` 不扫，只认类名 |
| G-04 | `web/scripts/check-semantic-dirty.mjs` 组「9. 公开模型成员编排 chip 流」的检查「行内编辑流不得手写 <button>」；`web/scripts/check-ui-foundation.mjs` 里各「原语复用」「不得手写」类检查（如「原语复用：脏表单底栏不透明…」） | 保留（部分覆盖） | 不是全站扫描，只钉住已知会分裂的调用点；表格的 `<tbody>`、`TR`、`TD`、`TH` 与隐藏的 `<input type="file">` 是第 19 节登记的结构性例外。全站棘轮待裁定 |
| G-05 | `web/scripts/check-ui-foundation.mjs`：关键控件的 `aria-label` 断言（如「Sidebar：主导航带 aria-label 与折叠态可读名称」、表格搜索框、价目表编辑按钮）+ 全站 `outline: none` 扫描（判定在 `web/scripts/outline-suppression.mjs`，有 vitest 用例） | 保留（`aria-label` 部分覆盖；`outline` 全站覆盖） | `aria-label` 仍只覆盖关键控件；`outline: none` 已全站扫描（Tailwind `outline-none` 与原生 `outline: none/0`，放行 `outline-hidden`），有替代焦点样式的例外只能逐条登记进 `OUTLINE_ALLOWLIST` 并写清替代样式，登记失效会被报出来（票 195：此前两处脚本头部都声称覆盖，实际没有规则） |
| G-06 | `web/scripts/check-semantic-dirty.mjs` 组「6b. 上游模型满高抽屉与冷却互斥」的互斥原因与只读原因；`web/scripts/check-ui-foundation.mjs` 组「十、公开模型成员编排行内编辑与分组候选」里各 `disabled` 字段的中文提示 | 保留（部分覆盖） | 只覆盖登记过的具体位置（冷却面板、受保护账号、只读原因、按策略禁用的字段），没有全站 label 关联检查。全站扫描待裁定 |
| G-07 | 无统一四态容器。各表用 `DataTable` 的 `emptyDescription`（15 个文件）与 `emptyAction`；空态与错误态用 `web/src/components/governance/panel.tsx` 的 `EmptyState`、`ErrorState`；加载态用 `web/src/components/ui/skeleton.tsx` | 等价做法 | 规范 19.2 的最小集没有 `DataState`，按 0.6 与第 21 节「19.2 最小集」登记为等价做法；不另建容器层 |
| G-08 | `web/src/lib/design-tokens.test.ts`（describe「设计令牌：正文与次要文字达到 WCAG AA（规范 2.2 / 2.4）」「设计令牌：语义五档三件套（规范 2.3 / 2.4）」「设计令牌：控件边界与焦点环（规范 2.4 / 7.3 / 7.4）」），走 `frontend-test` 门禁 | 改写（票 91 按新取值重算对比度） | 浅深两主题各跑一遍：正文四档文字与语义五档文字对各自浅底 ≥4.5、语义图标色 ≥3、主按钮前景 ≥4.5、焦点环 ≥3、强边框叠在容器面上 ≥1.5；断言全绿，无基线文件 |
| G-09 | `web/scripts/check-ui-foundation.mjs` 组「7. 数字与格式化单一来源（ticket 08）」，以及检查「DESIGN.md 第 12 节：千分位整数 / RPM 2 位 / 百分比 1 位 / 金额与均值 2 位 / 单请求最多 6 位去尾零」 | 改写（读取路径与标签改指 DESIGN.md 第 12 节，断言内容不动） | 断言全绿，无基线文件；格式化单一来源是 `web/src/lib/format.ts`（第 12 节） |
| G-10 | `web/scripts/check-dependency-direction.mjs`（门禁 `frontend-contract-dependency-direction`） | 新增 | 存量反向引用 11 行 / 7 个文件登记在脚本的 `ALLOWED` 里：11 行 `lib` 反向引用 `components`（其中 5 行是纯类型；票 154 给 `save-feedback.tsx` 加了 `ui/button`，票 144 让 `use-dirty-guard.tsx` 那行消失，票 196 删掉 `http-adapter.ts` 与 `operations/users.ts` 对 `governance/types` 的两行类型引用）。懒加载路由表与路由预取按 ADR-053 移到 `web/src/` 根目录（路由层，见第 16 节），`lib` 不再反向引用 `pages`，那 15 行登记随之删除。清单外新增即失败；未覆盖：业务域之间不互引内部文件（18.4）尚未自动化。 |
| G-11 | `web/scripts/check-ui-foundation.mjs` 组「4. 表格列元数据与操作列冻结」、「4.5 表格规范」、「4.6 表格固定布局与稳定槽位」；`web/tests/responsive_matrix.mjs` 的 `table.` / `models-table.` / `rollout-table.` / `logs.mobile.` 用例组窄屏断言（票 176） | 改写（票 176 补窄屏断言与触摸横滚断言；2026-12-15 补「标识列不冻结」一条，取代票 92 的左冻结；同日复核把「同屏可见数据列 ≥N」换成窄屏结构性不变量，可见列数只作读数） | check-ui-foundation 断言全绿、无基线文件；矩阵断言 `<lg` 标识列不冻结、容器里留有数据区、操作列滚到最右可达（`<lg` 不冻结，2026-12-16 裁定改回 lg 以上冻结）、被截断的单元格有看全貌的途径、触摸拖动后 `scrollLeft` 必须变；日志页复用日志桩进横滚用例 |
| G-12 | `web/src/components/ui/tabs.test.ts` 的 describe「TabBar（规范 8.2 / G-12：页签条固定一行）」与「Tabs 默认模式」的「页签条固定一行：不换行、不横向滚动」「页签文字单行截断、完整页签名走 title」，走 `frontend-test` 门禁 | 改写（票 91 把页签条从换行改成固定一行；票 96 把运营设置、用户设置的子导航也收进 `TabBar`） | 断言全绿 |
| G-13 | `web/scripts/check-ui-foundation.mjs` 第 13 节，检查「G-13 分页定位祖先：pagination 的 <nav> 带 relative」 | 新增 | 结构检查：从 `web/src/components/ui/pagination.tsx` 取出 `<nav>` 的开始标签断言含 `relative`；断言全绿 |
| G-14 | `web/tests/responsive_matrix.mjs`（八档宽度 375 / 640 / 768 / 1024 / 1280 / 1536 / 1920 / 2560 量横向溢出；1920 一档由票 104、2560 一档与「外壳流式 + 内容块限宽 + 指标卡列数」断言由 W14 票 111/113 按规范 14.4 补上），由 `web/tests/nightly_browser_audit.mjs` 串起来，只在 CI 的 `browser-audit` 夜间任务跑 | 等价做法 | 已有的浏览器脚本，需要构建产物与浏览器，不在默认门禁；结果只出报告不阻断（report-only）。本地复现命令见 `CONTRIBUTING.md` |
| G-15 | `web/tests/interaction_audit.mjs` 的逐页截图与 `nightly_browser_audit.mjs` 的报告，人工目视对比 | 等价做法 | 不做自动像素比对（避免维护视觉基线）；产物在 `web/tests/.logs/ci-browser/`，只出报告 |
| G-16 | 无 | 不适用 | 不为此新增 axe-core 依赖（票 89 口径）；可访问性靠 G-05 与 G-11 的局部断言加评审兜底 |
| G-17 | 无 | 不适用 | W10 起没有演示数据；按规范 19.4 不添加从未拦下过问题的检查 |
| G-18 | `web/tests/terminology_audit.mjs --strict`（门禁 `repo-terminology`） | 保留 | 基线 `web/tests/terminology_baseline.json` 只减不增；整份与逐行豁免写在脚本里 |
| G-19 | `web/scripts/check-ui-foundation.mjs` 第 12 节（已知图标库黑名单 + 裸包名 icon/feather/iconoir 启发式 + package.json 依赖过滤），检查「G-19 图标：只从 lucide-react 导入，web/src 不得自写 <svg>」 | 新增 | 单一图标库是 `lucide-react`（`web/package.json` 只有这一个图标依赖，`src` 无自写 `<svg>`）；第二个图标库按三层识别：已知库黑名单、裸包名（非相对、非 @/）含 icon/feather/iconoir 的启发式、`package.json` 依赖名按 /icon|feather/i 过滤，`lucide-react` 是唯一例外；56 个文件直接从库挑图标，只记数不强制走映射表；线宽全站走库默认 2（已删掉全部显式 `strokeWidth`）。未覆盖：emoji 当图标、图标映射表是否集中（规范 7.11 的映射表部分）尚未自动检查；名字不含 icon/feather/iconoir 的未知图标库也不会被黑名单或启发式命中 |
| G-20 | `web/tests/spec_consistency.mjs`（门禁 `repo-spec-consistency`） | 新增 | 结构核对规范正文的 0.2、0.6 与 0.11：两节写出同一条优先级链、同一条「0.3 的八条红线不接受例外」，0.6 的规则档与默认值档例外指向 0.2 的分档；0.11 的 20 组取值是唯一出处，原小节只指向 0.11、不复述数值。只读 `docs/UI-DESIGN-SPEC.md`，不需要构建产物；断言全绿，无基线文件。未覆盖：0.2 与 DESIGN.md 登记之间的实际取值差异（由第 21 节的登记与评审保证） |
| G-21 | `web/scripts/check-ui-foundation.mjs` 第 19 节，检查「G-21 宏观结构：分区卡片分隔线后必须有内容间距（只对 data-slot=section-card 渲染结果断言；规范 6.9、19.4 的 G-21）」「G-21 提示区：登录页提示区不得预留空位（只对登录页提示槽位断言；规范 20.5、19.4 的 G-21）」 | 新增 | 两条结构断言（SSR 渲染真实组件，只查结构存在、不量数值）：分隔线后内容间距只对分区卡片的渲染结果断言（按票 206 的 `data-slot="section-card"` 定位，不对卡片内容原语断言，原语本体保持 `pt-0`）；提示区不得预留空位只对登录页提示槽位断言（无提示不渲染槽位、无固定占位错误区，有提示时单槽位且绝对定位）。量数值的那条在票 206 自带的浏览器用例里，两处不重复锁；板块有边界与标题现状即成立、没有缺陷形态，只写进 6.9、不配门禁；具体间距数值与图标偏移归默认值档，不配门禁。断言全绿，无基线文件 |

本波的门禁（`frontend-contract-ui-foundation` 的 G-01、G-02、G-03 与尺寸混排，以及 `frontend-contract-dashboard-date`）在 `verify.ps1` 的 `Add-Gate` 与默认计划、`verify.sh` 的 `gate_*` 与 `PLAN`、`.github/workflows/ci.yml` 的 `run:`、`CONTRIBUTING.md` 的门禁清单四处都登记了；三处命令行的一致性由 `web/tests/gate_list_consistency.mjs`（门禁 `repo-gate-list-consistency`）保证：它只比对命令行里真正执行的检查脚本文件名与参数，注释不算，允许的差异登记在脚本的 `KNOWN_DIFFERENCES`（`nightly_browser_audit.mjs` 只在 CI 夜间任务；`responsive_matrix.mjs`、`ui_layout_regression.mjs` 只在本地 `--full` 门禁）与 `KNOWN_ARG_DIFFERENCES`（`check-bundle.mjs`、`perf_baseline.py`）；`check-dashboard-date-guard.mjs` 已补进 PowerShell 版与 CI，与 shell 版一致。

G-04、G-05、G-06 目前没有全站检查；按票 89 的口径这一波只如实登记，是否另立一波补门禁由维护者裁定。G-01、G-02、G-03 已在票 90 补上全站扫描与按文件棘轮，落点见上表。

另有一条不占 G 编号的检查：**控件尺寸混排棘轮**（规范 4.2「同一区域同一档高度」）。落点是 `web/scripts/check-ui-foundation.mjs` 第 17 节，检查「控件尺寸混排按文件基线只减不增（规范 4.2）」：同一文件里最小一档的按钮（`size="sm"`）前后 10 行内出现输入类控件（组件名含 `Input`、`Textarea`、`Select`、`Combobox`、`Picker`）算一处，只盯 `sm`，`md` / `lg` 不扫。存量 1 处 / 1 个文件记在 `web/scripts/ui_size_mixing_baseline.json`（基线取加检查当天实跑的数字，只减不增），票 91 改完后下调；剩下的是 `web/src/components/governance/gateway-policies/guardrails-tab.tsx`：行内操作按钮与同区的 `Select` 触发器同为 32，±10 行的粗判仍算一处。未覆盖：靠原语默认值隐式定高的组合；跨文件同一区域的混排由下面票 178 补的检查覆盖。

另有一条票 178 补的跨文件检查（不占 G 编号）：`web/scripts/check-ui-foundation.mjs` 第 18 节，检查「工具条与筛选行：控件同形（36 档 + control 圆角 + 强边框 + 14 号字；规范 4.2、5.1、5.2、3.2、7.4）」「控件原语同形：Input / SelectTrigger / Textarea / AsyncCombobox / ToggleGroupItem」「PageToolbar 窄屏折叠开关用默认档 36」「价目表视图切换用默认档 ToggleGroup」。区域取 `<PageToolbar>` 块与 `toolbar` / `toolbarStart` / `toolbarEnd` / `filters` 属性值（后四者是跨文件：同排的搜索框由 `data-table.tsx`、`models/table.tsx` 在别的文件渲染），区域内出现输入类控件时（区域来自工具条属性则视为有），控件不得再显式压到 32 档、菜单档圆角 8、12/13 号字；`ActionButton` 的原语默认是 32（行内操作档），工具条里必须显式写 `size="md"`。形状只在原语里定义一次：`Input`、`SelectTrigger`、`Textarea`、`AsyncCombobox` 触发器与 `ToggleGroupItem` 的渲染结果断言 36 高、control 圆角、强边框、14 号字。未覆盖：跨文件的视图切换节点（`pricing/table.tsx` 里的 `{viewToggle}`）区域扫描跟不过去，另在定义处补一条断言；真实像素与视觉仍靠浏览器实测（票 178 的 1920 截图）。

另有一条票 104 补的残留扫描（不占 G 编号）：`web/scripts/check-ui-foundation.mjs` 检查「阴影只有三档、焦点环只由全局外描边提供（规范 5.3、7.3、15.2；票 104 残留清理）」：`web/src/index.css` 不得再定义 `shadow-xs`，实现文件不得再写 `shadow-xs`、`focus-visible:outline-hidden` / `focus-visible:outline-none` 与 `focus-visible:ring-*`；焦点环只由 `index.css` 的全局 `:focus-visible` 外描边提供（原语不再自画 inset ring）。

另有一条票 136 补的列表契约检查（不占 G 编号）：`web/scripts/list_contract_gate.mjs`（门禁 `repo-list-contract`），三条静态结构检查，只读源码、不需要浏览器与构建产物：

- **检查一 · 列表行数与后端总数一致**（规范 7.7、13、17.6）：被覆盖的列表必须走服务端分页（`paging={{ mode: "server" }}` 或表格的 `server={{ … }}`）、总数取后端 `total`、有 `onOffsetChange` / `onPageSizeChange`、翻页参数进 `queryKey`、不对当前页做客户端切片；分页与筛选进 URL 的列表还要 `useListUrlState` 与 `pageSizeOptions: PAGE_SIZE_OPTIONS`。
- **检查二 · 单页不允许未登记的竖向滚动容器**（规范 6.2）：按页面/页签统计 `overflow-(y-)?(auto|scroll)`，每个 surface 显式声明 `allowUnregistered`（缺省 0，取消旧的「非 fill 上限 1」容忍）；主表接了 `fill` 的页面必须为 0，新增「浮层正文」surface（本轮已消除内层滚动的 9 个调用点文件：discover-dialog / modelsdev-bind-dialog / price-io / query-syntax-help / log-detail-drawer / role-drawer / audits / config_revisions / upstream-model-drawer）同样必须为 0。例外登记表与第 6 节一致（价目页签 `pricing-sections`、公开模型自动组 `auto-models-list`、模型试验三区、模型试验的模型选择弹窗候选列表 `model-dialog-list`），`expectExceptions` 精确核对数量，登记失效（实现删了、`data-slot` 改名）也会红；另钉住上游详情「路由与模型」页签的内容区不自己滚（票 135）与模型管理页根不滚。
- **检查三 · 大数据量列表有批量动作**（规范 7.7、10.3）：选择列（`aria-label="全选当前列表"`）、按选中数出现的批量条、批量删除走 `ConfirmDialog`、批量请求带上选中的 id。

覆盖 7 个列表（上游详情路由与模型、模型管理三页签与价目的三张表、用户列表；用户表随票 154 落地后纳入）与 4 个批量动作面（上游详情模型面板、上游模型、公开模型、用户列表），以及 1 个「浮层正文」surface（9 个已消除内层滚动的弹窗/抽屉调用点文件）。未覆盖：列表页剩下的 6 个页面（日志、审计、成员等）与虚拟滚动、窄屏整页滚动、未列入 surface 的抽屉与会话列表等第 6 节已登记的内部滚动不在本轮扫描范围（由 G-01、G-02、G-03 的布局门禁与票 166 的响应式矩阵兜住）；渲染行数只按取数契约判定，真实像素与滚动条外观仍靠浏览器实测。

另有一条不占 G 编号的永久浏览器几何回归：`web/tests/acceptance/ui_layout_regression.mjs`（门禁 `checks-ui-layout`，只在本地 `--full` 跑；CI 由夜间 `browser-audit` 经 `web/tests/nightly_browser_audit.mjs` 串行跑），覆盖规范 6.2、6.4、7.4、12、14.2、14.3、15.2、15.4、19.4：弹窗滚动归属与标题/底栏固定、关闭按钮命中、文本域最小行数、获取上游模型弹窗（discover 30 模型列表在 `DialogBody` 内单一滚动、固定底栏不遮列表、Enter 在过滤框不误导入）、新建用户弹窗、日志表格吸顶与操作列、抽屉/移动导航关闭、模型试验窄屏裁剪与 Tooltip 越界、短视口浮层可达、页面无横向溢出；断言只用渲染后的几何与命中（`getBoundingClientRect` / `elementsFromPoint` / `scrollHeight`），不锁 class 名，具体用例与断言以脚本头注释为准。运行入口：`node web/tests/acceptance/ui_layout_regression.mjs --web-root <含 index.html 或 dist/ 的目录>`（支持 `--channel` / `--out`；默认自起隔离站点，不碰 3700/3600）；证据在 `web/tests/.logs/acceptance/ui-layout-regression-<stamp>/`。

另有一组不占 G 编号的静态弹性层结构门禁（2026-12-23 随弹窗固定壳改造重写）：`web/scripts/check-ui-foundation.mjs` 的「index.css：z-index」检查弹窗内浮层按独立属性 `data-floating-layer="true"` 抬到 `--z-tooltip`（四个浮层原语都带），「W16 t165」检查 `DialogContent` / `SheetContent` / `AlertDialogContent` 固定壳与 `DialogBody` / `SheetBody` / `AlertDialogBody` 唯一纵向滚动、`ModalCloseButton` 关闭按钮与标题/底栏位置，以及 `scrollbar-gutter: stable` 只落在 `main` 与三个 Body 原语；三个 Body 原语基础类底部留白不少于 `pb-2`（容纳焦点描边），`DialogBody` / `AlertDialogBody` 调用点不得用 `p-0` / `pb-0` 清零（规范 6.2、15.2）；滚动容器给贴边焦点描边留出余量（async-combobox 加载下一页、通知中心列表、成员列、侧栏主导航、网关策略页签、模型页签、价目页签、改写规则页）与截断文本必须有 `title` 完整值入口（规范 6.4 第 3 条、15.2）也各有静态契约；页头不渲染说明行、`PageHeader` 无 `description` prop 且调用点不得传该 prop（规范 14.2、第 19 节 E-21）也在 W16 t165 检查内；新增调用点结构扫描（Dialog / Sheet 调用点不得自带 `overflow-y-auto` / `overflow-auto`，`global-search` 为唯一 chrome-less 弹窗特例，`model-dialog` 候选列表与 `ledger-drawer` 分支滚动为登记例外）、获取上游模型弹窗契约（`DialogBody` 单滚动、过滤框 `data-enter-ignore`、`queryOptions.live()`、`existingQ` 按 `upstream_id` 分页拉全、四态与禁用原因、权限键 `upstreams:write`）与文本域调用点不得写 `rows={1}` / `rows={2}`（规范 6.2、7.4、7.5、7.10、19.4）。

## 21. 原语差异与项目取值

维护者已定：下表的差异只登记，不对齐；要不要对齐、怎么对齐，另立一波规划（ADR-052）。W13 对齐票把已对齐的条目从表里删掉（0.4 的三类任意值、16.2 的 `transition-[width]`、8.2 的页签条、14.2 的侧栏宽度都已按规范落地）。数字与结论是 2026-12-06 票 104 复核的。

| 规范条款 | 规范怎么写 | 本项目现状 |
|---|---|---|
| 19.2 最小集 | 含 `DataState` | 没有统一的四态容器：空状态与错误状态在 `web/src/components/governance/panel.tsx`，加载态用 `ui/skeleton.tsx`，其余靠各表的 `DataTable` 的 `emptyDescription`（第 18.1 节与第 20 节 G-07） |
| 7.11 图标尺寸 | 四档：12、16、20、24 | 已改为 1em 与同排文字同宽（21.1 登记）；`IconButton` 走 `--icon-size`，不再逐个映射四档 |
| 0.4 任意值 | 禁止视觉数值的裸值 | 视觉裸值 34 处（21 个文件，票 200 收紧：登录页 7 → 4，只剩宽度类；2026-12-23 收紧：dialog.tsx 2 → 0），按文件记在 `web/scripts/ui_bare_values_baseline.json`，只减不增（门禁 G-01）。另有 85 处 `[var(--…)]`、20 处栅格模板、15 处选择器变体（2026-12-21 实测），按规范 0.4 不算；固定色值（十六进制、rgb()/rgba()、Tailwind 固定调色板类）另由 G-01 的固定色值扫描拦为全仓零命中（第 20 节 G-01 行） |

2026-12-23 弹窗固定壳改造只调整实现与检查，不新增规范条款：关闭按钮 `web/src/components/ui/modal-close.tsx`（`ModalCloseButton`）由 Dialog 与 Sheet 共用，复用 `--z-sticky-head` 层级（`z-[var(--z-sticky-head)]`、`absolute`、`h-8 w-8`，桌面热区 ≥24×24）；弹窗内浮层抬升规则改按独立属性 `data-floating-layer="true"`（`body:has([data-layer="modal"]) [data-floating-layer]`），弹窗层级标记仍为 `data-layer="modal"`；`scrollbar-gutter: stable` 选择器改为 `main` 与三个 Body 原语（`dialog-body` / `sheet-body` / `alert-dialog-body`），不再给固定壳层自身加槽位。

### 21.1 项目取值（ADR-053 第二轮）

规范允许项目在设计登记里改默认值（规范 0.2）；下面写的是这一波确认的取值与理由。

| 规范条款 | 规范写的 | 本项目取值 | 理由 |
|---|---|---|---|
| 6.7 筛选位置 | 筛选不多放列表上方的工具条；筛选多、要边看结果边调的放左侧常驻筛选栏；同一站点用一种 | 全站放列表上方的工具条，不用左侧常驻栏 | 一屏布局下表格横向空间紧，左侧常驻栏会挤掉列宽；本项目的筛选每页 3 至 5 个，选完就看结果 |
| 6.8 看板时间范围 | 放页头下方的工具条，滚动时保持可见 | 放页头右侧，与页面标题同一行 | 页头固定，位置不同但同样常驻；一屏看板没有独立的工具条行，放页头不额外占高度 |
| 6.6 列表加详情 | 按窗口宽度变栏数；两栏时列表在左、详情在右 | 上游渠道等列表不加右侧详情栏；详情是整页路由 | 上游详情是带页签的整页表单（改设置，不是只读详情），两栏会把页签表单压窄；列表到详情用路由跳转，筛选与滚动位置由 URL 状态保留 |
| 14.4 超宽屏 | 加列或加栏，不拉宽控件；不给具体数值 | 外壳始终流式（内容区不写 `max-w-`）：内容列 = 主区域减两侧 32；限宽下沉到内容块：正文与说明 ≤ 40em、表单字段行与搜索框 ≤ 48em（`max-w-3xl`），表格、图表、看板吃满；指标卡 2/3/4/6 列（640/1024/1536）：指标卡维持 6 列封顶，允许随视口变宽，1536 以上不再加列（规范 14.2 的阶梯、14.4）。「正文与说明」包括卡片里的说明，不限整页正文：卡片本身随栅格变宽，卡片内超过 40em 的说明自己限到 40em；现状未落地，网关策略卡片的说明在 1536 以上约 70em（审查实测），另立票 | 限宽是阅读体裁的约束，不是响应式的约束：WCAG 1.4.8 只管文本块；Atlassian/Carbon/Primer 也都把上限放在内容层。2560 下 1536 封顶会把搜索框拉成 2038px 长条，证明上限放错了层（票 113、ADR-055） |
| 19.2 四态容器 | 最小集含 `DataState` | 维持 W12 的等价登记，不另建 `DataState` | 表格四态已收在 `DataTable` 一处，空态与错误态在 `governance/panel.tsx`；再建容器层会两套并存 |
| 14.2 窄屏列表高度 | 只给各档行为，不给具体像素 | `<lg` 工具条筛选收起为一行「筛选（已启用条数）」开关 + 刷新；`<md` 分页只留 总计 + 上一页 / 下一页 + 「第 x / y 页」；页头只保留标题、状态与操作，不渲染说明行（第 19 节 E-21）；填满模式的表体在矮窗口保底 `min-h-48`（表头 + 3 行），不够时由 `main` 整页滚动。适用页面：上游渠道、密钥管理、用户、角色、审计日志、使用日志、公开模型、上游模型、上游进价、公开模型售价、缓存价（各自的工具条都走 `PageToolbar` 并传 `filterCount`） | 412 高的手机横屏上，筛选区 + 分页曾占满首屏，表体只剩几十像素；控件不缩小，因为 15.3 要求触控目标 44×44（票 125、票 162，规范 15.3） |
| 4.2 控件尺寸 | 默认 md 36；sm 32 只给表格行内操作、筛选芯片、旁边没有输入类控件的一组次要按钮；同一工具条内不得 32 与 36 混排 | 工具条与筛选行里的控件一律 36：调用点不传 `size="sm"`、也不写 `h-8`；批量操作条（选中行后出现的那一组）同样 36，`ActionButton` 显式写 `size="md"`；`sm` 只留给表格行内操作与筛选芯片 | 同一行里 32 与 36 混排，基线对不齐、行高会跳；模型表与价目表原先保留 32 档，但同一工具条里的搜索框是 36，留着就无法自圆（票 178 裁定统一 36） |
| 7.11 图标尺寸 | 四档 12（配 `text-xs`）、16（配 `text-sm` / `text-base`）、20（配 `text-lg` / `text-xl`）、24（配 `text-2xl` 及以上） | 图标取 `1em`，与同排文字同宽：`text-xs` 12 → 12、`text-sm` 14 → 14、`text-lg` 18 → 18；token 是 `--icon-size`，由原语给到图标。原语之外仍有 `h-3.5 w-3.5` 115 处（2026-12-10 复核）与 `size-3.5` 6 处（2026-12-09 核对），按文件只减不增 | 图标与文字同高同宽，看起来是同一行文字的一部分；按字号定尺寸省掉四档映射，换字号不用逐个改图标；调用点不再写 `h-3 w-3`（票 120） |
| 2.5 色板槽数 | 最多 6 色，超限合并成「其他」或拆图；槽数由项目定 | 16 槽：`--chart-1` 至 `--chart-16`，浅色与深色各一套（`web/src/index.css`），槽数常量 `SERIES_SLOT_COUNT = 16`（`web/src/components/dashboard/chart-theme.ts`） | 看板成员与模型最多 8 条并排、每条都要单独读数，6 槽会把两条并成「其他」，比较就得来回悬停；16 槽未耗尽，超限时按 2.5 合并或拆图（票 168；该条原为待裁定，按推荐写，维护者确认后落库） |
| 6.2 数据少时的表格高度 | 不足 10 行按内容高度，保底「表头 + 3 行」 | 行数与下限同规范：填满模式表体的 `min-h-48`（表头 40 + 3×52）就是「表头 + 3 行」；但表体仍吃满剩余高度，未按内容收缩（第 19 节例外） | 一屏配方的分页条要常驻表体之外，收缩表体高度会让分页条浮在半空（票 80、票 125、票 168） |
| 11.3 空态图标 | 卡片内小区域空态在高度 < 16rem 且非本页唯一空态时可省图标 | 阈值沿用 16rem；`Empty` 的默认 `py-12` 留白与这条对齐，图表卡、会话列表这类小区域按豁免走 | 小区域补图标会把「一行说明」的空块撑到两倍高（票 168） |

| 7.7 表头字号与颜色 | `text-sm`（13）+ `--text-muted` | 12 + `text-faint`（`web/src/components/ui/table.tsx:44` 取 `--text-2xs` 与 `text-faint`） | 表头信息量小，弱化它以突出表体；12 号与 `text-faint` 在浅色主题的次级面上仍是 4.54:1（2.4），维护者 2026-12-15 裁定登记为项目取值（票 171） |
| 14.2 窄屏顶栏状态 | 各档只给元素行为（页头操作、工具条筛选等），没有顶栏常驻状态这一行 | 顶栏的网关状态与配置状态在 `<lg` 只留图标、文字收起（`web/src/components/layout/runtime-status-links.tsx` 的 `hidden lg:inline`）；可访问名走 `HoverInfo` 的 label（0.3 红线 5 满足），悬停、键盘聚焦、触屏轻点都能读到完整状态与检查时间 | 三条文字状态并排会吃掉 1024 以下的顶栏宽度；图标加统一浮层比缩字号更能读，触屏也有轻点路径（票 171） |

规范 6.7 的列数上限（承载信息的数据列最多 6 列；序号列、勾选列与操作列是控制列，不计入）已是规范的默认值，不另登记。14.1 断点不登记项目档位：全站只用 Tailwind 默认五档，ADR-055 已撤回 ADR-054 的 `xxl`。

## 22. SPEC-REVIEW 登记缺口的归属（2026-12-12 审查）

2026-12-12 的四路规范审查在 `SPEC-REVIEW.md` 的 F、I 两节记了 20 处缺口：F1 至 F16 是 DESIGN.md 的登记缺口，I1 至 I4 是补看 768 与 2560 后新增的 4 条。下表逐条写落点，编号照审查原件、不复述问题；落点写成 §小节号，正式例外写成第 19 节的 E-编号。

| 编号 | 落点 |
|---|---|
| F1 | §19 E-13：第 3 行的出处与版本口径 |
| F2 | §19 E-14：9 / 11 / 30 三档层级 |
| F3 | §21.1 的 2.5 行（色板 16 槽），§2 指向此处 |
| F4 | §21.1 的 7.7 行（表头 12 号 + `text-faint`），§2 的字号表同步标注 |
| F5 | §12：票 158 已把金额改成带千分位分组，登记随实现更新 |
| F6 | §12：票 158 已补「时间」一行 |
| F7 | §19 E-15：保存按钮文案，§9 指向此处 |
| F8 | §8：票 137 用 2026-12-13 裁定收口，并把自定义角色补进「可直接执行」一档 |
| F9 | §10：删掉「代码注释里写明」的旁路，无列可隐的表改走第 19 节的 0.5 登记 |
| F10 | §19 E-16：两处装饰性渐变按 23.5 裁决保留 |
| F11 | §21.1 的 7.11 行一处登记；§4 与第 19 节只留指针 |
| F12 | §19 E-17：登录页没有页头与底部操作栏 |
| F13 | §19 E-18：「快速上手」的滚动归属 |
| F14 | §2：10 这一档的用途写明，与 9 / 11 各管一件事 |
| F15 | §19 E-19：「我的花费」的时间范围写在每张卡上 |
| F16 | §1：票 159 起同页页签的工具条已一致（三个策略页签都只有「原始 JSON / 编辑」各一组），缺口消失，不需要例外 |
| I1 | §21.1 的 14.4 行：指标卡维持 6 列封顶、允许随视口变宽 |
| I2 | §21.1 的 14.4 行：卡片内说明算「正文与说明」的判定口径 |
| I3 | §21.1 的 14.2 行：票 162 已补适用页面清单 |
| I4 | §21.1 的 14.2 顶栏状态行：`<lg` 只留图标 |
