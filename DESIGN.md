# 设计登记（驭流 Slipstream 管理台）

## 0. 权威、版本与迁移状态

- 自 2026-12-30 起采用《前端通用规范》v4.3，唯一现行通用规范正文是 `docs/FRONTEND-SPEC-V4.3.md`（用户提供并原样纳入仓库，项目不改写其正文）。v4.2.2 已被替代，旧副本 `docs/FRONTEND-SPEC.md` 保持删除、不恢复、不再作为规则来源；v4.2.2 至 v4.3 的旧新对照见第 23 节。本文件只登记本项目的页面类型、密度、取值、例外、技术偏离与执行现状，不复制通用规范正文（GOV-03）。
- 优先级按 GOV-01：红线 > 项目例外 > 项目 `DESIGN.md` > 通用规范 > 组件库默认 > 页面自定义。红线是 RED-01 至 RED-07，不接受例外；M 级偏离只能按 GOV-02 登记真例外；D 级取值与原因登记在本文件；R 级仅作建议。
- 旧版项目复制规范及其 E-01 至 E-21 不自动续期。旧复制文件已由用户删除并废止，不恢复、不再作为规则来源；旧编号只在第 19 节保留为迁移台账，不是现行例外。
- **状态声明：这是治理层采用与务实迁移记录，不是全合规宣告。** 已关闭项、未关闭的 M 级违反、D 级偏离、未验证项分别写在第 21、22 节；交付和评审不得把存量门禁通过写成 v4.3 已全部合规。

## 1. 页面类型、密度与页面清单

- **页面类型：任务型（管理控制台）。** 内容区铺满可用宽度，任务控件密集，不是阅读型或浏览型站点；浅深两套主题都按任务型控制台使用。
- **密度：紧凑控制台。** 以现有 `control-md` 36、紧凑控件 32、两行表行高 52 和高信息密度为项目现状；尚无独立密度 token 集，不宣称已按新规范密度表逐项对齐。
- **页面清单（IA-01）**：路径、标题、路由守卫以 `web/src/routes.ts` 为唯一代码真源；下表是项目任务口径。路由未写守卫不等于无鉴权，RED-06 仍以后端校验为准。

| 页面 | 路径 | 主要任务 | 主操作 | 所需权限或入口条件 |
|---|---|---|---|---|
| 登录 | `/login` | 身份认证 | 登录 | public |
| 快速上手 | `/` | 查找常用入口、了解运行要点 | 无 | 路由无显式守卫；侧栏入口需 `reports:read` |
| 数据看板 | `/dashboard` | 看用量、成本、延迟与趋势 | 无；选择时间范围 | 路由无显式守卫；侧栏入口需 `reports:read` |
| 使用日志 | `/logs` | 查调用记录并沿尝试链排障 | 无；筛选、刷新、查看详情 | `logs:read` |
| 上游渠道 | `/upstreams` | 查找、新建和管理上游 | 新建上游渠道 | 路由无显式守卫；侧栏入口需 `upstreams:read` |
| 上游详情 | `/upstreams/:id` | 编辑连接、密钥、路由与模型 | 保存 | `upstreams:read` |
| 模型管理 | `/models` | 管理公开模型、上游模型与价目 | 新建公开模型、登记上游模型、保存价目 | `public_models:read` 或 `upstream_models:read`；页签各自再验读权限 |
| 编辑公开模型 | `/models/public/:id` | 编辑公开模型、成员与售价 | 保存 | `public_models:write` |
| 模型试验 | `/playground` | 用真实网关试验模型 | 发送 | `playground:use` |
| 密钥管理 | `/client-keys` | 管理连接密钥与额度 | 新建密钥 | `apikeys:read` |
| 用户管理 | `/users` | 管理用户、角色、余额与流水 | 新建用户、新建角色、保存角色 | `users:read`；角色页签需 `roles:read` |
| 网关策略 | `/gateway-policies` | 编辑并下发流量策略、护栏、提示词注入；查看配置版本 | 保存（保存后下发） | `policies:read`；配置版本页签需 `config:read`（旧 MCP 页签 ticket 02 已退场，`mcp:manage` 不控制本页任何页签） |
| MCP 服务 | `/mcp-services` | 查看受控运行时状态与已批准来源目录；登记、编辑 MCP 服务草稿；对模板声明的槽位设置、替换或撤销只写秘密绑定；查看真实生命周期状态、就绪观察、工具、定义指纹与观察时间，显式启用、停用、重试清理或删除；查看每个服务当前实际受众，保存默认开放或受限角色/用户并集清单（ticket 07）；按文本/状态/来源筛选本地列表（只影响展示，不改服务、不清缓存、不关编辑器）；来源暂不可验证时既有草稿只保留原来源/参数编辑名称与说明；观察到期即隐藏就绪成功色、工具与指纹，结果不确定时锁定冲突写入直至刷新核对 | 登记服务草稿 / 保存草稿 / 设置绑定 / 替换绑定 / 撤销绑定 / 启用服务 / 停用服务 / 重试清理 / 重试删除 / 删除服务（均经显式确认，清理重试无需确认） / 保存受众 / 恢复默认（仅草稿，需显式保存） / 显式刷新核对 | `mcp:manage`（仅该权限；`mcp:use`、`policies:*`、`config:*`、`settings:*` 不隐含；后端最终裁决；不提供工具调用、最终用户目录入口或秘密原值） |
| 审计日志 | `/audits` | 查看操作与认证失败审计 | 无 | `audits:read`；认证失败视图需 `auth_failures:read` |
| 用户设置 | `/settings/:section` | 管理个人资料、主题、个人花费 | 保存个人资料；主题即选即存 | 登录后可访问自己的设置 |
| 运营设置 | `/ops-settings/:section` | 管理运行参数、连接地址与汇率 | 保存 | `settings:read` |
| 用户设置旧入口 | `/settings` | 进入同一用户设置组件 | 同上 | 登录后可访问 |
| 运营设置旧入口 | `/ops-settings` | 进入同一运营设置组件 | 同上 | `settings:read` |
| 404 | `*` | 提示页面不存在并返回可用入口 | 无 | 应用外壳内可访问 |

- 页面共 19 条路由；`roles.tsx`、`config_revisions.tsx` 是页签组件，不是独立路由；ticket 03 新增的 `/mcp-services` 是独立管理页，不并入网关策略；ticket 04 只在该页草稿卡片内增加只写秘密绑定面板，ticket 05 在同一卡片内增加生命周期与运行时观察面板，ticket 07 在同一卡片内增加受众与开放范围面板，均不新增路由。
- **前 5 个高频任务（首轮登记，尚无真实使用频率埋点，待维护者确认）**：登录并查看运行状态；看用量、费用、延迟与趋势；查使用日志与请求尝试链排障；配置上游渠道、密钥并测试连接或模型；登记并定价公开模型、检查密钥与额度。不得把本清单当作已测量排序。

## 2. Token、主题与取值差异

- 视觉 token 只在 `web/src/index.css` 维护；浅深主题靠切换变量值。图表和画布颜色取同一主题 token，页面不写裸色。
- 新规范下已退役的旧偏离：弱文字 `#667085 / #8b98ab` 已是 v4.3 `--color-text-subtle` 的默认值，不再登记为偏离（原 E 记录见第 19 节）。
- D 级 token 取值必须写值与原因；下表登记现状，不把旧版“已对齐”口径沿用过来。

| 范围 | v4.3 默认或要求 | 本项目实际与原因 | 状态 |
|---|---|---|---|
| 控件边界 A11Y-02 / 2.1 | 专用 `--color-control-border`，`#7c8798 / #6b7689`；控件边界 3:1 | 已落 `--control-border` 并让 `--input`、共享 `CONTROL_BOX`、描边按钮/Toggle、日历与候选控件消费；原浅/暗 1.53/1.74 改为 3.6/3.9 以上的计算对比。Alert 描述去 90% 透明度，暗色交互高亮改 `--accent-fg`，tinted 行前景改语义色 | **M 已整改**（实现、计算与单测通过）；全站逐主题截图/axe 未复验，不称全站无障碍验收完成 |
| 弱文字 / 次要文字 | `--color-text-subtle: #667085 / #8b98ab` | `--text-faint: #667085 / #8b98ab`，仅为项目命名兼容 | 与新默认一致，旧偏离退役 |
| 圆角 radius | 4 / 6 / 8 / 12 / 9999 | 语义 token `--radius-badge: 4`、`--radius-control: 6`、`--radius-card: 12` 沿用；shadcn 别名 `--radius-sm/md/lg/xl` 仍为 6/8/12/16 | D 现状登记；别名待统一，不能称逐值一致 |
| 阴影 | 默认两档：`0 4px 12px rgb(0 0 0 / .12)`、`0 12px 32px rgb(0 0 0 / .20)` | 保留三档并带靛蓝色相：sm `0 1px 2px rgb(15 23 42 / 0.06)`；md `0 8px 24px -18px rgb(15 23 42 / 0.28), 0 2px 6px rgb(15 23 42 / 0.06)`；lg `0 18px 40px -20px rgb(15 23 42 / 0.35), 0 2px 8px rgb(15 23 42 / 0.06)` | D 已登记项目取值；原因是存量层级与轻量控制台观感 |
| 层级 z-index | sticky 10、overlay 50、modal 60、popover 65、toast 70、tooltip 80 | 保留内部排序 `--z-sticky-column: 9`、`--z-sticky-head: 11`、`--z-topbar: 30`、`--z-dropdown: 40`；旧浮层抬升实现仍用 `data-floating-layer` | 9/11/30/40 为 D 项目内部取值；popover 65 与 LAY-22 实际表现待复核 |
| 动效 | duration 150/200/300ms；ease-enter `cubic-bezier(0,0,.2,1)`；ease-exit `cubic-bezier(.4,0,1,1)` | 保留 `motion-micro/standard/emphasis/exit` 150/200/300/140ms，`ease-standard cubic-bezier(0.2,0,0,1)`，`ease-exit ease-in` | D 现有取值；如需对齐另立票，不在本次改写视觉实现 |
| 字体 TYP-01 | 首选字体自托管、中文按需分片 | `--font-sans` 为 Inter、Noto Sans SC、PingFang SC、Microsoft YaHei 与系统回退，不加载网络字体；`--font-mono` 仅代码等场景 | D 现状选择：减少部署与离线依赖；自托管迁移待维护者裁定，不称符合 |
| 语义色 | 新任务型默认浅深成对值 | 保留五档三件套命名 `icon/text/soft`，部分暗色值与新表不同，例如 warning 图标仍用旧取值 | D 未逐项重映射；A11Y-02 的 M 问题单列 |
| 文字字号/行高（v4.3 新对齐口径） | text-xs 12/16、text-sm 13/20、text-base 14/22、text-md 16/24、text-lg 18/28、text-xl 20/28、text-2xl 24/32 | 私有别名保留现状：`text-2xs` 12/16 对应 v4.3 text-xs；`text-2sm` 13/20 对应 text-sm；项目 `text-sm` 覆盖行高为 14/22 对应 text-base；`text-metric` 20/28、`text-h1` 24/32。未把全站 `text-sm` 改名或改值，以免本轮治理变成未验收的视觉重排 | D 现状登记，名称不一致，不称逐项符合；门禁允许项目别名或 v4.3 目标命名任一套，不再把旧私有值当唯一通过路径 |
| 尺寸/边框/图标（v4.3 新增显式 token） | icon-sm/md 16/20 随文字/独立展示；space 4/6/8/12/16/24/32/48/64/96；border-w/ring-w/ring-offset 1/2/2 | 沿用 Tailwind 尺度与原语固定类；图标以 `--icon-size: 1em` 随字，焦点环在 base 层写 2px/offset 2px（值一致但未命名成 ring token）；未定义 `--space-*`、`--icon-sm/md`、`--border-w` 等新变量 | D 未迁移到 v4.3 命名，原语与数值现状保留；不得称作已采用全部新 token |

## 3. 技术栈与选型偏离

- 已有栈：React 19、TypeScript 5 strict、Vite 7、Tailwind CSS 4；Radix 原语逐包引入，自维护组件与样式，不用 shadcn 命令行生成器；React Router 7、TanStack Query 5、TanStack Table 8、Sonner、lucide-react、ECharts 6。
- 按 11.1“存量项目不为对齐而迁移”保留，以下是已记录的 D 级技术偏离：包管理用 npm 而非 pnpm；客户端跨页状态无 Zustand；表单以项目组件与状态实现而非统一 React Hook Form + Zod；浏览器验收用 Playwright 驱动，未使用 axe。原因是存量依赖与测试资产稳定优先，迁移收益另评估。

## 4. 字体与图标

- 字体栈与 TYP-01 现状见第 2 节；普通数字与序号用正文字体加 `tabular-nums`，等宽仅用于代码、ID、密钥、URL、命令（TYP-02）。
- 图标仅 `lucide-react`，不手写 SVG；动作图标与语义色映射在 `web/src/lib/icons.ts`。图标尺寸默认取 `--icon-size: 1em`，由原语透传，属项目 D 取值；v4.3 新增 icon-sm/md 16/20 尚未采用，不宣称已逐值一致。

## 5. 品牌与视觉方向

- 登录页是全宽左右分栏：左侧介绍面使用 `--login-aside-*` 面板语义 token，浅深主题各自成套；右侧是简洁登录表单，不用装饰性大图。
- 看板分流图连线渐变与网格底线保留为产品视觉选择；它们不是新增业务规则。旧版对应用例已退役，不再引用旧编号（见第 19 节 E-16）。

## 6. 滚动、浮层与布局现状

- LAY-20：目标是一个方向一个主滚动区。当前列表页多用一屏配方：页面根不纵向滚动，`DataTable fill` 表体滚动；带页签页面的内容区固定高度，由页内表单或表格承接滚动；其他页面由 `main` 滚动。案例清单与静态契约在 `web/scripts/list_contract_gate.mjs`。
- LAY-21：浮层统一固定壳与唯一滚动正文槽，Dialog、Sheet、AlertDialog 的标题与底栏固定；正文滚动落在 `DialogBody`、`SheetBody`、`AlertDialogBody`。余额流水抽屉等存量特例尚未完全收敛。
- LAY-22：弹窗内浮层用 `data-floating-layer="true"` 与现有层级别名抬升；新的 popover 65 语义未统一，实际遮挡与键盘行为仍需按新规范验收。
- LAY-23：空、单条、大量、超长文本四种数据量没有全站系统验收记录，列为**未验证**，不得以局部测试代替。
- 页内滚动登记（当前实现事实，不是新规范豁免）：模型试验结果区、参数面板、会话列表；模型选择弹窗候选列表固定高度内滚；用户管理的余额流水抽屉分支滚动；公开模型自动分组候选列表；价目页签内容容器。
- 当前气泡、弹窗、固定底栏与 Toast 的遮挡只在部分页面有几何回归；LAY-10、LAY-11、LAY-12、LAY-27 未形成全站闭环，见第 22 节。

## 7. 反馈策略

- Toaster 在右上，参考顶栏高度与间距；成功与信息类约 3 秒，错误与警示类约 8 秒；错误与警示可带「重试」「查看详情」动作。项目不提供通用撤回，L1 可逆操作主要靠原动作反向执行。
- 保存采用「保存 → 正在生效 → 已生效或这次没有生效」，区分已保存与已生效，超时提示服务端可能已生效并要求先刷新核对（FB-04）。
- 通知中心只收需处理事项：计数接口与列表接口分开，面板关闭只低频取计数，列表打开面板才取；已读状态只存本地。
- 批量回执、部分失败明细、页内保留与错误三步说明已有局部实现和测试；FB-05、FB-07 未完成全站门禁，见第 22 节。

## 8. 确认清单（风险定级）

按 ERR-01，取最高风险一级；旧版“单条删除直接执行”的项目政策已废止，不再作为豁免。

### 普通确认（L2：不可撤销或批量）

- 单条或批量删除上游渠道、公开模型、上游模型、连接密钥、用户；删除周期冷却规则。确认框写对象、数量、后果，默认焦点在取消。
- 重置连接密钥、重置用户密码：写清旧材料立即失效、会话注销、新明文只显示一次。
- 导入价目或改写规则、覆盖草稿：写清影响范围、可否恢复、后续步骤。
- 启用、停用、切换视图等可撤销单项属 L1，不套 L2。

### 强确认（L3：影响线上流量、资金、权限或大范围数据）

- 保存网关策略并下发：列影响摘要与分区，写明立即影响线上流量，输入「下发」才确认。当前实现已具备，继续保留。
- 回滚配置到旧版本：写明回滚影响范围与版本，输入「回滚」才确认。
- 批量删除用户：大范围数据影响，输入「删除」才确认，并说明不可删项使整批不执行。
- 资金调整（含正负向余额调整）与角色权限变更：按新表属于资金或权限类 L3，旧版只按普通确认或无确认处理；列为**未关闭的 ERR-01 整改项**，实施时同步改确认交互与旧检查。

**未关闭现状**：单条删除公开模型、上游模型、连接密钥、自定义角色仍沿用旧版行内直执（`public-models-tab.tsx`、`upstream-models-tab.tsx`、`keys-panel.tsx`、`roles.tsx` 等）；旧 `check-ui-foundation.mjs` 仍要求这些位置不得弹确认。该断言与新 ERR-01 M 冲突，须由统一门禁整改处理，不能为了让旧测试绿而维持不合规。

## 9. 反馈文案

- 保存与生效状态按 FB-04 区分；按钮旁保留失败原因，不把错误只放在短时提示中。
- 超时单列为结果不明：提示先刷新核对，核对前禁用重复提交并说明原因。
- 写清哪一步失败、原因、怎么办；技术细节默认折叠（FB-07）；只读字段说明由谁决定、去哪里改。
- 撤销特指把未保存内容改回已保存值；回滚用于配置版本，两个词不混用。

## 10. 表格、卡片与布局取值

- 表格统一用 `DataTable`；每表列显隐设置持久化到本地，版本由 `web/src/lib/column-settings.ts` 统一。数值列右对齐并用等宽数字；默认时间倒序；两行表行高 52（最小高度）。
- 仅操作列在宽屏右侧吸附，`<lg` 所有列随内容横滚；标识列不吸附。表格横向滚动留在内层容器，纵向由表体或页面主滚动区负责。
- 表头采用 12 号加 `text-faint`；这是项目 D 取值，理由是高信息密度下突出表体，浅色对比度仍按 A11Y-02 验证。
- 卡片内边距默认 24、紧凑 16；设置网格磁贴用 12，登记为 D 项目取值。卡片不因对齐拉出大面积空洞；异构卡片顶部对齐。
- 看板八卡固定：请求量、词元、缓存、费用、成本与毛利率、平均输出速度、RPM、TPM；窄屏两列，随后按断点增至六列。默认近 24 小时，环比取上一等长时段；无上期数据不显示虚构的 0%。

## 11. 看板口径

- 八卡清单与列数在 `web/src/components/dashboard/metric-cards.tsx`；右侧轨道宽度常量在 `rail.ts`。
- 平均输出速度只取流式请求，按 token 加权汇总，无样本写「样本不足」；与使用日志输出速度同源。
- 报表时间窗按本地自然日与后端同一口径换算；跨时区仍存在展示近似，属已知边界。

## 12. 数字与时间格式

ARC-08 的单一来源：数字走 `web/src/lib/format.ts`，时间走 `web/src/lib/time.tsx`；页面不自拼格式。已发现通知行与日历组件仍在局部使用 `Intl` 或 `toLocaleString`，列为未关闭 D 偏离，不宣称已完全集中。

| 场景 | 项目统一口径 |
|---|---|
| 计数、词元、TPM（表格与提示） | 千分位整数（`fmtInt`） |
| 看板指标卡计数 | 千位进 K、再到 SI 档；档内保留 2 位小数与千分位，金额不进位（`fmtCompactCount`） |
| 图表轴 | 计数用整数紧凑格式 `fmtCount`；金额用 `compactMoney`，负数符号在币种前 |
| RPM | 2 位小数（`fmtRpm`） |
| 百分比 | 1 位小数（`fmtPct`、`fmtPctPoint`）；非零极小值写 `<0.1%` |
| 金额（表格、汇总、指标卡） | 2 位小数并千分位分组（`fmtMoney`）；缺失显示 `-` |
| 账本变动 | 正负号在币种前，分组同金额（`fmtSignedMicro`） |
| 单请求金额 | 最多 6 位小数、去末尾 0（`fmtMoneyExact`）；只有这一行使用 6 位小数精确口径 |
| 均值与汇总 | 2 位小数（`fmtMoneyAvg`） |
| 单价 | 2 位小数；小于 0.01 用 4 位（`fmtPriceAmount`、`fmtPricePerM`、`fmtUnitPriceMicro`） |
| 延迟与吞吐 | 延迟秒并 2 位小数；吞吐 1 位小数加 `t/s`（`fmtThroughputRate`），高值整数千分位 |
| 时间 | `yyyy-mm-dd hh:mm:ss`（`formatDateTime`）；区间用「至」，列表与看板共用时间窗标签 |
| 缺失值 | 统一 `-`，不显示空串、0 或英文空值 |

## 13. 语义色、图表与状态

- 状态不只靠颜色（DES-05）：图标或圆点加文字；动作与状态色映射在 `web/src/lib/icons.ts`、`semantic-tone.ts`，页面不自拼裸色。
- 图表系列色固定顺序，与成功、警示、危险等状态色分离；最多 16 个系列槽，超过 16 时的取模兜底行为未验证，登记为待复核。
- VIZ-05 的“非颜色区分、提示框或数据表可读”尚无全站可访问性门禁，列为未验证；不得仅凭语义色单测宣称通过。

## 14. 上游密钥与对象状态

- 上游密钥逐把测试结果显示在对应行，状态使用图标加文字；替换旧密钥后旧值立即失效。
- 模型、连接密钥、上游模型的状态与禁用原因统一走语义状态组件，不自造第二套文案或色彩。

## 15. 权限驱动显隐

- 前端入口显隐只按权限键，读取启动接口的用户权限，不按角色名硬编码；后端仍为最终裁决（RED-06）。
- 路由、侧栏、页签、命令面板共用同一权限判定；模型管理按页签分别要求读权限；网关策略只保留流量策略、护栏、提示词注入与配置版本（配置版本按 `config:read` 显隐），旧 MCP 管理页签已退场；ticket 03/04/05/07 起 `mcp:manage` 只控制独立的 `/mcp-services` 页面与 `/api/v1/mcp/admin/*`（含只写秘密绑定 PUT、enable/disable/cleanup/delete、受众选项/保存；无解密/读取原值/调用路由），不控制网关策略页签，`mcp:use`、治理或运营权限也不能进入该页。`mcp:use` 默认授予所有目标活跃账号，用于消费侧发现当前已开放且就绪的受管服务并由实时授权判定是否获准；真实工具调用转发与执行器尚未交付，权限矩阵与 API 说明不得写成可真实调用；具体键见第 1 节与 `web/src/routes.ts`。
- 权限键目录在后端 `api/src/l05_service/rbac.py`，前端无第二份目录；角色或权限变更按 ERR-01 的 L3 风险复核，见第 8 节。

## 16. 目录映射与架构现状

新规范目标分层是 `app → features → shared`，shared 不引业务（ARC-01）。当前存量映射如下，混层是待整改债务，不是永久架构豁免：

| 责任 | 当前落点 | 状态 |
|---|---|---|
| 入口、路由、全局 Provider、外壳 | `web/src/main.tsx`、`app.tsx`、`routes.ts`、`page-modules.ts` 等 | 基本清楚 |
| 原语 | `web/src/components/ui` | 共享再导出需治理，见下 |
| 页面与业务域 | `web/src/pages`、`web/src/components/<域>` | 页面容器、域组件、部分公共模式混在业务目录 |
| 请求与数据操作 | `web/src/lib/control-plane` | 请求统一；域操作仍在共享 lib，并行整改已改为引用生成契约或共享类型，不再直引业务组件 |
| 公共模式 | `web/src/components/data-table.tsx` 与 `web/src/components/governance/panel.tsx` 等 | 未迁入共享 patterns；DataTable 反向引用 governance |
| 格式化、权限、工具 | `web/src/lib` | 主体集中，少数局部格式化未收口 |
| 样式与主题 token | `web/src/index.css` | 单一来源 |

- **ARC-01 M 未关闭**：`data-table.tsx` 仍引用 `governance/panel`，共享数据表依赖业务域目录。并行整改已把 `lib/control-plane/http-adapter.ts` 与 `operations/logs.ts` 改为引用生成契约或共享类型，原两处请求层反向依赖已移除；旧依赖检查仍按旧映射扫描并放行存量，不能用旧绿灯否认剩余 ARC-01。
- **ARC-02 D 未关闭**：业务域直接引用彼此内部文件（如顶栏引用 governance 与 users，策略页引用 transforms，上游页引用 models，模型页引用 pricing），没有清晰公开入口。
- **ARC-04 M 基本成立**：生产源码只有 `lib/control-plane/http-adapter.ts` 与 `auth-http.ts` 两处直接 fetch，统一处理凭证、超时、取消与错误归一；尚无禁止裸 fetch 的静态规则。
- **ARC-05 M 已验证关闭**：服务端数据主要留在 TanStack Query；`lib/report-currency.ts` 已改为直接读取 `queryClient` 的 bootstrap 缓存，不再保留模块级可变副本，保存成功只更新同一缓存。`report-currency.test.ts`、TypeScript、全量 Vitest 与生产构建通过。
- **ARC-06 D**：核心接口类型由 `api/scripts/gen_ts.py` 生成到 `web/src/generated/contract.ts`，CI 有 `--check`；局部手工别名不另算生成物失效，当前本地未完成依赖环境复验。
- **ARC-07 D 基本成立**：页面、导航、权限、标题以 `routes.ts` 派生，`route-audit` 守一致性。
- **ARC-08 D 未完全成立**：通知时间格式与日历局部格式化仍绕过集中模块。
- **ARC-10 D 部分成立**：typecheck、lint、依赖方向在 CI；缺 Prettier 检查，CI 仅在 main push、定时与手动运行，不是 PR 合入门禁。
- **ARC-11 D 未达到**：页头、DataTable、PageToolbar 可复用，但没有统一四态容器与清晰共享 patterns；空、错、载入分散在 DataTable 与 governance/panel、ui 原语。

## 17. 术语表位置

`docs/GLOSSARY.md` 是项目术语表；门禁 `web/tests/terminology_audit.mjs --strict` 检查界面文案、现行文档与品牌资产。同一概念全站一个词（DES-07）。区间用「至」，缺值用 `-`。

## 18. 公共组件与 patterns

- 原语在 `web/src/components/ui`：Button、IconButton、Input、Textarea、Label、Select、AsyncCombobox、Checkbox、Switch、Tabs、Dialog、Sheet、AlertDialog、ConfirmDialog、Field、Pagination、Empty、Skeleton、Toast 等；页面使用原语，不直接写原生 form 控件（RED-02）。
- 布局公共件：`layout/page-header.tsx`、`layout/app-shell.tsx`、`governance/panel.tsx` 的 PageToolbar、`data-table.tsx`、`time-range-picker`。它们尚寄居业务或根组件目录，属于 ARC-01/11 迁移对象。
- **四态容器缺口**：DataTable 自带加载、空、错误、正常等视图，但全站无统一 DataState；空与错在 governance/panel 与 ui/empty，加载用 ui/skeleton。旧版把它登记为等价，按 v4.3 ARC-11 D 改列为未完成公共 patterns，不再自动续期。
- 其他公共件：ActionButton、StatusIcon、IconBadge、HoverInfo、DirtyField/DirtyFooter、SaveBar、FilterSelect、PasswordInput、ConflictNotice、ErrorBoundary、RouteFallback、全局命令面板。禁止在没有公共原语时用只提供样式类的封装冒充原语（RED-02）。

## 19. 例外登记与旧例迁移

**本版重新登记的有效例外：0 条。** 旧 E-01 至 E-21 全部退出有效例外集合，只保留下列迁移追溯。以后真需 M 例外按 GOV-02 写新编号、条款 ID、位置、原因、负责人、日期、复查期限并在代码旁标注；红线不可登记例外。

| 旧编号 | 旧问题或位置 | v4.3 处置 | 新依据或剩余工作 |
|---|---|---|---|
| E-01 | `web/src/components/transforms/transforms-io.tsx` 等隐藏文件 input；原语缺口 | 未关闭（红线冲突） | RED-02 无例外；建文件选择原语收口全部原生 input |
| E-02 | 表格 `tbody/tr/td/th` | 退役 | RED-02 明确允许 table 等语义结构，不再需要例外 |
| E-03 | `web/src/components/settings/tile.tsx` 的 12 内边距 | 转 D 项目取值 | 保留设置密集网格取值，见第 10 节，不再称旧例外 |
| E-04 | 旧文案残留与行内确认词表 | 退役 | 旧文案规则废止；术语与按钮动词由 DES-07、INT-04 管 |
| E-05 | `web/src/components/layout/notification-center.tsx` 整行原生 button | 已关闭（迁移原语） | 已改用 Button 的 ghost 布局覆盖并保留整行可点；通知行单测通过；RED-02 全局红线仍因 E-06/E-07 等未关闭，不宣称全站合规 |
| E-06 | `web/src/components/models/modelsdev-bind-dialog.tsx` 候选卡原生 button | 未关闭（红线冲突） | RED-02 与 RED-04 同时满足 |
| E-07 | `web/src/components/transforms/transforms-editor.tsx` 摘要行与页签原生 button | 未关闭（红线冲突） | RED-02；两处原生 button 收口 |
| E-08 | `web/src/components/data-table.tsx` 表体空态不显示图标 | 退役 | FB-11 不再强制空态图标；保留说明与下一步，待按新四态验收 |
| E-09 | `web/src/components/data-table.tsx` 填充模式 `min-h-48` | 退役 | 保留一屏配方；LAY-23 四种数据量仍需真实验收 |
| E-10 | `web/src/components/governance/gateway-policies/policies-tab.tsx` 并排网格 | 退役 | 作为布局取值；LAY-12、LAY-14 是否满足需实测，不再按旧规则豁免 |
| E-11 | `web/src/components/layout/topbar.tsx` 内联面包屑 | 退役 | ARC-03 允许首次留在原处；出现第二处再考虑抽到共享 patterns |
| E-12 | `web/src/components/dashboard/chart-theme.ts` 16 槽与取模 | 转 D 项目取值 | 保留固定顺序 16 系列色；超 16 行为未验证，VIZ-05 另列 |
| E-13 | 旧规范副本与版本口径 | 退役 | 旧副本删除；现行版本与来源由本文件第 0 节声明 |
| E-14 | 内部层级 9、11、30 等 | 转 D 项目取值 | 内部排序在 §2 登记；LAY-22 实际叠层另验 |
| E-15 | 保存按钮写正在生效、已生效、这次没有生效 | 退役 | 行为符合 FB-04 M，由偏离变为规范示例；保留实现与测试 |
| E-16 | 分流图连线渐变与网格背景线 | 退役 | 旧装饰规则不再存在；保留为 §5 产品视觉，不冒称受旧条款保护 |
| E-17 | `web/src/pages/login.tsx` 登录页无页头与底栏 | 转 D 项目取值 | 登录独立布局在 §1 登记，按任务型例外页面不套外壳 |
| E-18 | `web/src/pages/quick-start.tsx` 页面内容区滚动 | 退役 | 按 LAY-20 单一主滚动区保留；旧内容页滚动规则不再引用 |
| E-19 | `web/src/pages/settings.tsx` 我的花费时间范围写卡上 | 退役 | 旧全局工具条条款不再存在；保留为页面布局取值，是否改页级选择器另评估 |
| E-20 | `web/src/components/playground/model-dialog.tsx` 一次加载全部候选 | 转 D 项目取值 | PERF-05 允许权衡；保留约千条本地筛选、固定内滚，超约 2000 条或卡顿改虚拟化 |
| E-21 | `web/src/components/layout/page-header.tsx` 不渲染说明行 | 退役 | HDR-01 明确说明可省，项目选择省略，不再需要例外 |

## 20. 检查映射与迁移说明

- 旧 G-xx 是前版规范的编号，不是 v4.3 条款 ID，不再作为新工单的规则依据。存量脚本/源码中的旧数字条款与旧 G 注释仍有残留，列为 GOV-03 迁移债，不能视为有效规则；本文件只按现行 ID 登记状态。
- `web/tests/spec_consistency.mjs` 已改为只读 `docs/FRONTEND-SPEC-V4.3.md` 与本文件：校验 v4.3 标题、治理条款与级别、红线集合、124 条分档条款加 7 条红线共 131 个 ID 不重复、M/D/R 级别映射、ERR-01 的 L3 管理操作口径、本项目采用声明、任务型声明、21 条旧例逐条处置、全量 M 条款在台账出现、真实未关闭项与第 23 节旧新对照存在，防止文档伪装全合规。
- 术语 `terminology_audit --strict` 扫描界面文案与现行文档，现行规范路径为 `docs/FRONTEND-SPEC-V4.3.md`，缺失即失败；新规范表格内的占位破折号不归本项目改写，只对该文件豁免该破折号规则，不豁免产品名或其他规则。
- `check-ui-foundation.mjs` 与 `check-semantic-dirty.mjs` 等仍有大量按旧编号编写的静态与 SSR 断言。它们当前通过只证明存量行为，不证明 v4.3 全合规；旧门禁中「单条删除不得确认」及锁死旧 radius/阴影/字号/z-index/动效字面值的冲突断言已按 v4.3 改为行为或角色契约，但门禁变绿不会自动修好业务，其余原生按钮/旧注释/源码字符串锁仍须逐项整改，不能保留为绊脚石。
- 浏览器矩阵与几何回归能测真实尺寸和交互，但主要作为本地 `--full` 或 CI 夜间报告，不阻断合入；质量缺口按 QA-01、QA-03、QA-04 记录。

## 21. D 级取值、偏离与性能 QA 现状

| 条款或范围 | 现状与证据 | 判定 |
|---|---|---|
| GOV-05 | 已声明采用 v4.3，v4.3 正文作为用户提供文件纳入版本库；迁移表见第 23 节，旧例迁移见第 19 节 | 治理版本已升级；存量实现/门禁债务见各项，不等同全合规 |
| ARC-02、ARC-06、ARC-07、ARC-08、ARC-10、ARC-11 | 见第 16 节：域间直引内部文件、生成类型链存在、路由集中、局部格式化、缺格式检查、缺共享 patterns | D 已记录未全满足 |
| PERF-01 | 无线上 p75 数据；现有性能脚本只量接口与首页可点击，不是 LCP/CLS/INP；也未完成四验收视口冷加载 LCP/CLS 记录 | 未验证，不写达标 |
| PERF-02 | 2026-12-29 只读实测旧 `dist`：首屏 JS-only gzip 约 210.3KB，含 CSS 报告 227.7KB；该产物早于当时 HEAD 约 6 分钟，不能代表最新提交。路由分包与 ECharts 延迟加载有效；门禁默认阈值已改为与 PERF-02 一致的 300KB，但当前 HEAD 尚未重新产出可验收包体 | 历史/旧产物低于300KB不是当前达标证据；D 未关闭、当前 HEAD 包体未验证 |
| PERF-03 | 图片仅登录与侧栏三个首屏 logo，尺寸靠 CSS，未写 HTML 宽高与懒加载属性 | 无首屏外图片；声明方式轻微 D 偏离 |
| PERF-04 | 多数搜索防抖 200至300ms，AsyncCombobox 会取消旧请求；并行整改已让 models.dev 绑定搜索把 TanStack Query 的 signal 传入操作层，过期候选请求可取消 | 读码已整改；待相关单测与浏览器行为验证，不写成全量已验证 |
| PERF-05 | 模型选择弹窗一次加载全部启用模型，本地筛选，无虚拟化 | 按 D 保留取值，见 E-20 迁移；不称已虚拟化 |
| PERF-06 | 轮询统一走查询配置，最短15秒；依赖的 TanStack Query 5.107.1 默认在页面不聚焦时不执行定时取数 | 读码满足方向，隐藏标签页的真实暂停未做浏览器验证 |
| PERF-07 | 存量动效检查禁 `transition-all` 与布局属性动画；已把 Sheet 唯一裸 `transition` 收窄为 `transition-[transform,opacity]`，清理后其余存量仅颜色/transform/opacity | 已知明确点已修并有定向检查；门禁仍是黑名单，不保证未来只声明允许属性，D 覆盖缺口未全关闭 |
| PERF-08 | 对话数据按事件到达即更新状态，未做合批；停止时保留已生成内容与推理并标 stopped | 停止保留已实现，合批渲染未实现，D 未关闭 |
| PERF-09 | 未采集真实用户指标 | R 建议，不记违规 |
| QA-01、QA-03、QA-04 | 真实渲染截图、四态与禁用、刷新失败、四数据量、键盘主任务主要靠人工或非阻断浏览器审计 | M 过程证据未闭环，当前交付不得声称已满足 |
| QA-02、QA-05、QA-06、QA-07、QA-08 | 有八档宽度矩阵和局部几何回归；矩阵/夜间报告不阻断；大量阻断检查仍锁源码字符串与旧文案；刷新保持和等高、字体计算样式未全站自动验证 | D 部分覆盖，未全满足 |
| 其余 D：CLR、TYP、IA、DES、VIZ、LAY、HDR、INT、FB、ERR、RWD | 第 2 至 18 节已记可见取值与缺口；其余未逐条重新审计或未形成自动证据的 D 项不得默认写成合规 | 未验证 |

## 22. M 级执行台账（2026-12-29 建立，2026-12-30 按 v4.3 复核）

| M 条款 | 当前状态 | 事实、证据或剩余动作 |
|---|---|---|
| GOV-01 | 已采用 | 本文件与 AGENTS 现声明红线 > 项目例外 > DESIGN > v4.3；不再允许旧设计副本凌驾 |
| GOV-02 | 部分完成 | 本文件重登记有效例外为 0，旧 21 条逐条处置；业务源码仍用旧 E 注释或无编号，需整改时一并标注 |
| GOV-03 | 迁移中 | AGENTS 不再复制规则正文，DESIGN 只引用新 ID；存量源码、脚本仍有旧数字与旧 G 引用，由门禁迁移处理 |
| GOV-04 | 本文件已建迁移台账 | 旧 E 编号只作退役追溯、不复用；仓库其他旧引用尚未清完 |
| IA-01 | 本文件已补齐 | 19 条页面已写主要任务、主操作、权限（ticket 03 增补独立 MCP 服务管理页）；高频任务排序未实测 |
| IA-06 | 部分实现、未全验收 | 列表 URL 状态有实现与局部静态检查，覆盖不是全部页面；页签进 URL 的部分需逐页验证 |
| DES-01、DES-05 | 存量实现，未全面验收 | 标题层级与状态图标有组件实现及局部测试，无新 M 的系统证据 |
| DES-07 | 门禁通过 | 术语表存在，terminology --strict 实测通过 |
| VIZ-05 | 未验证 | 无全站非颜色编码与图表数据可读的门禁或验收记录 |
| LAY-10、LAY-11、LAY-12、LAY-20、LAY-21、LAY-22、LAY-27 | 部分覆盖 | 有静态/SSR 与局部浏览器几何断言；真实全站等高、焦点不被裁、浮层层级、固定栏互遮未闭环 |
| LAY-23 | 未验证 | 空、单条、大量、超长文本四种数据量无系统验收 |
| INT-01、INT-02、INT-03、INT-07、INT-10 | 部分覆盖 | 原语状态、保存锁、局部禁用原因、标签与脏守卫有实现和定点测试；无全站闭环，旧原因检查只覆盖部分位置 |
| FB-04 | 指定价格写面已整改、其余表单未全验收 | 上游价/缓存价/批量改价/价目导入接既有 `useSaveFeedback`：不确定结果保留草稿并锁定，只提供刷新核对，不称确定失败；159 项相关测试与 10 项分类测试通过。未做浏览器故障注入，其他保存表单未全量复核 |
| FB-05、FB-07 | 部分覆盖 | 批量回执与错误文案有定点实现/断言，未覆盖全部批量与错误区域 |
| FB-13 | **部分整改，仍有关闭缺口** | 共享 DataTable 对已有非空旧行、ChartCard 对调用方传入 `hasData` 的缓存态已在刷新失败时保留旧数据并标「可能过期」+重试；Dashboard KPI/趋势/延迟/热力图/毛利已接线并有单测。DataTable 各业务调用点仍传裸 error 且多用 `?? []`，未逐页传 `hasData`（旧结果为空时刷新失败仍可能显示首次错误）；logs 等静默旧页、其他异步面未全部迁移，也未做真实浏览器故障注入，不关闭 |
| ERR-01 | **违反，未关闭** | 单条删除多处仍行内直执；`check-ui-foundation.mjs` 中反向要求这些位置不得确认的旧断言已移除，改为确认与风险行为契约（门禁不再要求违规）；资金调整、角色权限变更等业务调用点仍待各域修复/重定级 |
| ERR-03 | 部分覆盖 | 资金、密钥、用户创建等关键写有幂等键或锁；其他非幂等写未全量审计 |
| ERR-04 | 本轮账本缺陷已验证关闭；全站覆盖边界另行验收 | 查询有限重试；Playground 账本对账新增 7 个 4xx 状态只查一次、5xx 后遇 4xx 立即停、无状态仍有限重试，账本 30 项测试通过；写不自动重试有既有检查，不称所有调用点已完成真实故障注入 |
| ERR-05 | 实现基本成立 | 每路由 ErrorBoundary 包住页面，局部错误不影响外壳，有单测；本次未重跑测试 |
| RWD-01 | 本次目标已实测、全站仍非阻断 | 隔离站点真实 Edge 实测策略卡 375/767/768/1024/1280/1920、成员板鼠标/键盘/触控；全站八档矩阵仍只出报告或本地可选，不把局部证据扩成全站验收 |
| QA-01、QA-03、QA-04（ticket 05 局部） | 本次有真实 SSR、纯函数与静态门禁证据；全站过程门禁未闭环 | 管理页生命周期面板覆盖真实有效状态、过期隐藏工具、纯文本转义、错误重载、待清理重试、显式确认与锁定；未做真实浏览器点击、axe、键盘焦点循环、四数据量或真实运行时注入，不写成合规；证据与剩余风险见 `.scratch/mcp-admin-managed-access/reports/05.md` |
| ARC-01 | **违反，未关闭** | 请求层反向引用已整改；共享 `data-table.tsx` 仍引用 `governance/panel`，需拆共享 patterns 与业务目录边界 |
| ARC-04 | 基本成立 | 两个请求传输模块集中处理鉴权、归一、超时、取消；缺禁止绕过静态规则 |
| ARC-05 | **已验证关闭** | report-currency 直接读唯一 QueryClient 缓存，不再镜像模块状态；对应单测、tsc、全量 202 文件/1682 测试、生产构建通过 |
| ARC-09 | 本轮确认的空转实现已关闭；旧编号迁移另记 GOV-03 | 无消费者的 notification-store 及生产调用已删除；旧门禁对其源码/布尔返回值的空转断言已移除，改查真实 QueryClient retry 接线、传输层不弹 toast 与会话失效广播。`check-ui-foundation` 233/233、日期守卫 9/9、全量 Vitest 通过 |
| QA-01、QA-03、QA-04 | 本次交互有真实渲染证据；全站过程门禁未闭环 | 本轮隔离 Edge 验收 6/6：鼠标拖动截图、键盘与边界播报、触控模拟、策略卡六档尺寸、费用图例同行、真实分流响应；价格故障注入、全站 axe/键盘、四态与四数据量仍无默认阻断证据，不写成全站合规 |

**界面退场登记（ticket 02 / ADR-107）**：`/gateway-policies` 删除旧 MCP 页签及其草稿/校验/整批回执接线，`mcp:manage` 不控制治理页任何页签；治理表单页签为流量策略与护栏，另保留提示词注入与配置版本。该删减是已裁定的功能退场，不关闭或替代上表任何未关闭的 M 项；页面静态/SSR 验证与未做真实浏览器验收的范围见 `.scratch/mcp-admin-managed-access/reports/02.md`。

**MCP 服务管理页登记（ticket 03 / ADR-108）**：`/mcp-services` 使用 `PageHeader`、`Card`、`Alert`、`StatusBadge`、`Badge`、`Button`、`Empty`、`Skeleton` 与业务组件 `McpDraftForm`（受控表单由 `Field`/`Input`/`Textarea`/`Select`/`Checkbox`/`ConflictNotice`/`ConfirmDialog` 原语组成，不直接写裸控件，RED-02）。只读运行时状态与来源目录由独立 `mcp:manage` 查询加载，四态（加载骨架、空态、错误重试、正常数据）分别呈现；来源卡展示种类/发布者/版本/摘要/保护级别/参数模板/秘密槽位声明（不渲染秘密值输入）；草稿卡固定显示「已停用」，不提供启用、删除、秘密绑定或受众/调用入口。模板非法参数用内联 `FieldError` 并保留输入；重名或版本 409 走 `ConflictNotice`，保留输入并由「加载最新内容」显式回填；取消有未保存修改时走 `ConfirmDialog`（INT-10、ERR-01/ERR-04、FB-13 的页面局部表达，不关闭全站 M 台账）。颜色仅用语义 token，说明段落限宽，长摘要 `break-all`，窄屏卡片单列/栅格回流，不宣称已做全站或本页真实浏览器、axe、键盘与四数据量验收；已验证范围与未验证项见 `.scratch/mcp-admin-managed-access/reports/03.md`。

**MCP 服务管理页只写秘密绑定登记（ticket 04 / ADR-109）**：ticket 03 的页面、路由与来源/草稿四态保持不变；ticket 04 在已保存的草稿卡片内新增业务组件 `McpSecretPanel`（纯展示视图 `McpSecretPanelView` 供真实 SSR 验证）。它由 `Field`/`FieldLabel`/`FieldDescription`/`FieldError`、`PasswordInput`、`StatusBadge`、`Button`、`Alert`、`ConfirmDialog` 原语组成，无裸输入/按钮，继续使用现有语义 token；新说明段落使用 `max-w-[40em]`（LAY-04），版本标识等宽可断行，窄屏按钮与槽位纵向回流。每槽位展示「未设置/已设置」与模板格式/长度；已设置只显示绑定版本 `vN`、完整不可逆 `version_id` 与更新时间，密码框初值空、从不回填旧值或标签，空白禁止提交设置/替换；替换与撤销都经破坏性 `ConfirmDialog` 并分别携带当前绑定版本，成功后更新草稿缓存、清空该槽位本次输入、toast 只报动作；422/409 保留本次新输入并显示安全告警、槽位 `FieldError` 或未映射校验行与「重新加载最新内容」，不展示旧值。模板暂不可观测或未声明但已保存的槽位可撤销、不可替换；模板未声明槽位时不渲染密码框且不提供任意新增。仍无启用、删除、调用、明文读取/解密/回显入口。原 ticket 03 登记中「不提供秘密绑定」的描述仅指该票范围，现由本段 ticket 04 范围取代，不关闭或重写全站未关闭 M 项。已验证为真实 SSR/纯函数/类型/lint/静态门禁，真实浏览器、axe、键盘与四数据量仍未验证；详见 `.scratch/mcp-admin-managed-access/reports/04.md`。

**MCP 服务管理页生命周期登记（ticket 05 / ADR-110）**：ticket 04 的「仍无启用、删除」仅指该票范围，现由本段 ticket 05 范围取代，不关闭或重写全站未关闭 M 项。`/mcp-services` 草稿卡片新增业务组件 `McpLifecyclePanel`（纯展示视图 `McpLifecyclePanelView` 用于真实 SSR 验证），使用 `Alert`/`AlertTitle`/`AlertDescription`、`StatusBadge`、`Button`、`ConfirmDialog` 原语与既有语义 token，说明段落限宽 `max-w-[40em]`（LAY-04），长指纹与实例标识等宽可断行，窄屏按钮与观察区回流。面板显示后端评估的真实徽章（已停用、已停用待清理、已启用·就绪、观察已过期、来源失效等）；只有 `usable=true` 且观察就绪时展示完整定义指纹、观察时间、实例、配置版本、工具名称/说明/JSON schema，全部按不可信纯文本 React 转义，不解释 HTML/提示注入文本，不提供调用控件；过期/离线/更新中/来源失效/待清理时不展示旧工具或旧指纹。启用、停用、删除走显式 `ConfirmDialog`（注明目标实例、秘密绑定交付范围、立即停用与未确认清理保持待清理、删除先撤销绑定且确认零活动实例后才移除），提交中禁用并显示进行时文案；失败显示安全标题/消息、最新版本与「重新加载」，保留服务端状态不乐观宣称成功。待回收只提供「重试清理」（及删除入口），待删除只提供「重试删除」；已启用或待删除时编辑按钮与秘密面板锁定并显示可见原因，待回收仍可显式维护绑定。页面文案改用「终端消费方」通过术语门禁，继续不提供消费侧目录、工具调用、受众或 `mcp:use` 授权。已验证真实 SSR/纯函数/类型/lint/全量 Vitest 与静态门禁；真实浏览器、axe、键盘焦点循环、四数据量、真实受控运行时/注入/PostgreSQL 仍未验证，详见 `.scratch/mcp-admin-managed-access/reports/05.md`。

**MCP 服务管理页受众编辑登记（ticket 07 / ADR-112）**：ticket 05 的「不提供…受众」仅指该票范围，现由本段 ticket 07 范围取代，不关闭或重写全站未关闭 M 项。`/mcp-services` 仍仅 `mcp:manage` 可见，草稿卡片内新增业务组件 `McpAudiencePanel`（纯展示 `McpAudiencePanelView` 用于真实 SSR 验证），仅使用既有 `Alert`/`AlertTitle`/`AlertDescription`、`Badge`、`StatusBadge`、`Button`、`Checkbox`、`RadioGroup`/`RadioGroupItem`、`FieldSet`/`FieldLegend`/`FieldGroup`/`FieldDescription` 原语与语义 token，无内联颜色、任意像素或新基础原语。说明段落限宽 `max-w-[40em]`（LAY-04），长标识可断行，用户长列表面板内滚动，窄卡片按钮/单选项回流。面板分开显示「当前实际受众（已保存）」与编辑草稿：默认明确写所有活跃登录账号（含内置客户、分销商、管理员）且仍须活跃并当前有 `mcp:use`，匿名不可用；受限按角色与用户多选（并集）显示名称/用户名/角色/状态与缺少 `mcp:use`/账号非活跃「不会获准」诊断；受限空清单在编辑态与已保存态均给出「无人获准（包括管理员）」警告，未知持久模式显示失败关闭，不冒充默认开放。仅显式「保存受众」提交当前版本，未保存时显示「有未保存修改」；「恢复默认（清空受限清单）」只改草稿且文案明确仍需保存、不改变启用/来源/参数/秘密绑定/运行时；保存成功显示新版本与实际受众并立即生效提示，422/403 安全告警，409 保留全部未保存输入不清空并提供「加载最新受众」重新确认，`pending_delete` 锁定禁用控件；无可选角色/用户加载失败时保留已选原始标识可重试。继续不提供终端消费方目录、工具调用按钮、最终用户受众页面或秘密原值。新面板为真实 SSR、纯函数、类型/lint/Vitest 与静态门禁证据；真实浏览器交互/焦点循环/axe/四数据量、真实 PostgreSQL/运行时与真实工具调用仍未验证（仅假运行时集成与临时 SQLite），详见 `.scratch/mcp-admin-managed-access/reports/07.md`。

**MCP 服务管理页最终评审修复登记（2026-12-30 / final-review-fixes）**：本段只记录受管 MCP 管理面的评审修复，不关闭或重写第 21、22 节任何全站未关闭项，也不替代独立复审。页面仍为 `/mcp-services`、仅 `mcp:manage` 可见，继续使用既有 `PageHeader`、`Card`、`Alert`、`StatusBadge`、`Badge`、`Button`、`Empty`、`Skeleton`、`Field`/`FieldLabel`/`FieldDescription`、`Input`、`Select`、`Checkbox`、`RadioGroup`、`ConfirmDialog` 与业务面板及语义 token；无新路由、基础原语、颜色或真实调用入口。草稿、阶段秘密输入与受众草稿接入共享 `useDirtyGuard`（INT-10）：父页切换来源/草稿编辑对象前确认，受众「加载最新」在脏时先确认放弃。草稿/秘密/生命周期/受众四类写入复用 `isUncertainWriteError` 与 `useSaveFeedback`（FB-04、INT-02、INT-03）：超时/断网/响应丢失保留输入、显示结果不确定、锁定各自重复及冲突写入并明确原因，只有显式刷新核对成功才解锁；409/422/明确失败不带不确定锁；受众保存改用 `Button.loading`/`loadingLabel`。来源/服务列表失败时已有成功缓存仍保留旧卡并标「可能已过期」及重试（FB-13），仅首次无数据失败显示错误空态；来源与服务列表用集中式 `queryOptions.pollOnFocus("fast")`（15 秒短轮询并窗口聚焦重取，不吃全局关闭焦点策略），前端按后端导出的 30 秒 `MCP_OBSERVATION_TTL_MS` 以观察时间在渲染时到期降级：就绪成功色、工具与指纹到点隐藏，离线/更新中报告保持不可用；后端仍实时裁决授权。新增来源文本/状态与服务文本/生命周期状态/来源引用筛选，筛选仅展示、不改缓存不丢编辑器，并区分没有匹配项与尚无数据（FB-11、IA-06 页面局部）。文案改正「恢复默认仅修改受众草稿，仍需保存受众」，权限矩阵与受众说明只承诺当前已交付的消费侧发现和实时授权，明确真实工具调用转发/执行器尚未交付；`/gateway-policies` 仅把旧数字规范注释换为 v4.2.2 条款 ID，不改交互。后端相应修复应用级运行时跨请求保持假实例、既有已校验草稿在运行时不可用/来源撤销时仅保留原来源与原始参数的元数据编辑（新登记及重验收仍须当前批准且可用来源，停用不可用不启用）、待删除首次持久迁移原子撤销受众清单、中性归档脱敏 SPI 与更广导入门禁、运行时配置修订回退单一 helper；未完成的结构性重构与门禁基线见最终报告。已验证：后端相关 MCP 合同/集成/单元与 RBAC、rollout、配置状态回归 292 项通过；前端全量 Vitest 211 文件/1771 项通过、`tsc --noEmit`、ESLint 0 error（仅两条既有无关 warning）、变更文件 Prettier、UI 静态门禁 233/233、semantic-dirty 50/50、术语严格门禁与依赖方向通过；生成契约 `--check` 与导入边界 findings 0。未验证：真实浏览器 DOM 点击/焦点循环/输入法/axe/响应式/四数据量仅由真实 SSR、fake timers 与源码接线证明；真实 PostgreSQL、真实受控运行时/秘密注入及真实工具调用未验证；生产 Vite 构建因宿主 esbuild 临时文件访问被拒未通过，不是已构建证据；全仓 Ruff/mypy/authz 仍有与本次无关的基线红项，不宣称全仓门禁全绿。受众放宽到默认开放是否须 ERR-01 L3 指定词确认当时是未关闭问题，本轮未实现确认交互、未登记例外；该问题后由下方最终评审产品决定裁定保持普通保存，不再是待决项。完整发现逐条状态、证据与提交见 `.scratch/mcp-admin-managed-access/reports/final-review-fixes.md`。

**最终评审复验收口登记（2026-12-30 / final-review-followup）**：本段追加在上条最终评审修复登记之后，不关闭或重写第 21、22 节任何全站未关闭项，也不替代独立复审；F06 受众放宽是否须 ERR-01 L3 确认当时未关闭且未登记例外，后由下方最终评审产品决定裁定保持普通保存。后续仅追加提交，未 amend。① 系统边界：`docs/SYSTEM-BOUNDARY.md` §5 已登记 `NEUTRAL_ADAPTER_IMPORTS` 精确中性端口、`ADAPTER_IMPORT_ALLOWLIST` 仅两个精确 `(源文件, 模块)` 二元组（组合根 `api/src/l06_api/mcp_runtime_factory.py` 的 `l03_adapters.fake_mcp_runtime`、`l03_adapters.mcp_runtime`）及既有 `LEGACY_CLIENT_CONTRACT_ALLOWLIST` 的 `(routers_meta.py, 628, data_plane_port)`；该遗留占位/finding 早于本分支且未修复，本分支其他工单虽改过该文件别处但未改占位行，旧门禁在 `d6682c4c` 即因它失败，当前门禁 findings 0 不是零基线。收紧后的导入门禁按二元组匹配，同一 factory 追加 `yaml_dumps`、其他协议模块或运行时候选子模块仍红，合法原运行时与中性端口依赖绿；`mcp-runtime-port.md` 继续区分整体目录不可用/撤销来源的离线元数据保留与单个已批准来源 `availability=unavailable` 的新鲜模板校验（后者可保存停用草稿但不能启用/执行）。② 草稿筛选（Spec F05、Std F01/F03）：来源筛选仍只投影来源卡；草稿筛选不再条件卸载 `DraftCard`，而是以稳定 `draft.id` 映射全部草稿并以原生 `hidden` 只控制不匹配卡片可见性，零匹配时同时显示「没有匹配的服务草稿」与仍挂载的隐藏卡。隐藏/恢复不重建实例，未提交秘密输入、受众草稿、dirty 注册、秘密/生命周期/受众的本地面板待核对锁与 `useSaveFeedback` 状态原样保留；只有用户显式「刷新核对/加载最新」才按原核对路径发 GET 并可能解锁。秘密面板新增只读 `data-mcp-secret-dirty` 标记供真实 DOM 断言，不改变秘密状态或文案。③ 新登记门槛（Spec F03/F02）：页头按钮与每张来源卡的「用此来源登记草稿」共用同一 `registrationBlockedReason`（切换编辑锁优先，其次 `registerDisabled`/`registerTitle`），`openCreate` 与 `requestEditorSwitch(kind=create)` 同守卫；运行时 TTL 到期、`available=false` 离线/不可用或能力未启用时所有入口禁用，并在页头与来源按钮旁显示同一可见原因，不再从旧来源卡打开登记表；恢复新鲜观察后两处同启。既有停用草稿的离线只读元数据编辑入口不变，后端 create 新鲜校验未削弱。④ 文本筛选（Spec F05）：来源/草稿文本输入走独立 `updateTextFilter`，仅缺省 URL 参数表示全部；显式 `all`、空格串与显式空值原样存于 URL 并作为字面子串匹配（空串匹配所有非空干草堆但仍是活动筛选），`matchesText` 不再 trim；状态/来源选择的 `all` 哨兵与显式清除按钮只删除相应参数，仍区分活动筛选计数、无匹配空态与真正尚无草稿。⑤ 父页切换确认文案改为只承诺替换上方草稿表单并丢弃其未保存内容，明确下方卡片秘密输入/受众草稿/待核对状态继续保留；仅在子面板脏而上方表单干净时仍会出现确认属非阻塞多余确认，未改变全局脏状态架构或跨面板锁合并。⑥ 前端独立生产构建上一候选 `2f266bf1` 已由 verifier 用仓库内 ignored 临时目录作 esbuild TEMP/TMP 成功完成 `tsc + vite build + precompress`，证明此前宿主共享临时目录 EPERM 是环境限制；本轮最终 followup HEAD 的生产打包未由实现者重跑。已验证于 followup：新增真实 Chromium 组件回归 `web/tests/mcp_services_final_review.mjs`（实际 `McpServicesPage`、真实各面板/Tailwind/BrowserRouter/QueryClient，仅平台 API 网络调用与启动权限桥接 fixture）4 场景全绿，覆盖秘密/受众未保存值+dirty 隐藏恢复、status 0 timeout 不确定锁跨隐藏恢复保持且零核对 GET、仅显式刷新核对发 sources+services GET 后解锁、fake clock 下页头/来源卡就绪一致→离线/不可用/TTL 到期同禁并有可见原因→新鲜证据恢复同启、输入 all/空格/显式空/清除的 URL 与字面结果；同批回归先在实际修复前代码红（隐藏卸载/锁丢失、来源卡未禁、all 被清），修复后绿。前端全量 Vitest 211 文件/1773 项通过，followup 专项 SSR 18 项通过，`tsc --noEmit`、ESLint 0 error（2 条既有无关 warning）、UI 静态门禁 233/233、semantic-dirty 50/50、术语严格门禁、依赖方向、flow-search、route-audit、规范治理 63 项通过；后端收紧后 `pytest tests/unit/test_import_lint.py` 13 项通过、`import_lint.py --strict` findings 0/exit 0、相关 Python 文件 Ruff format/check 通过、`gen_ts.py --check` 通过。未验证或未重跑：最终 followup HEAD 的独立生产打包、真实 PostgreSQL/受控运行时/秘密实际注入/工具调用、真实外部身份提供商与浏览器无障碍扫描；真实 Chromium 回归为真实组件+Vite dev+桥接 API（不替代全站登录/路由/网络集成），后端完整 292 项未在本 followup 重跑（仅变更的导入门禁及其单测，其他后端代码未改）。F09 更广分层、F10 生命周期补偿拆分、F11 秘密身份参数对象仍为既有结构性欠项，详见本轮报告。

**最终评审确认对话框复验收口登记（2026-12-30 / final-review-confirm-followup）**：本段追加于上条之后。独立前端复验在 `3a271107` 已确认 F-A/F-B/F-C 的 D1/D3、直接点击/函数 guard 的 D2，以及全量 1773、target 118、tsc/eslint、static 与生产 build（14.93s）通过；同时用真实 Chromium 发现待确认的新登记请求在对话框保持打开跨过 TTL 后仍可被确认：`requestEditorSwitch` 新鲜时把 create 放入 `pendingSwitch`，`confirmEditorSwitch` 却直接 `applyOpenCreate`，未在真正执行瞬间重验资格/锁。本段只收口这一异步窗口，不重写已通过提交、不改变非 create 的已有草稿编辑/切换路径。① 新增纯函数模块 `web/src/components/mcp/registration-evidence.ts`：`runtimeRegistrationBlockReason` 统一 loading/读取失败、TTL 到期（严格到 `nowMs >= observed_at_ms + TTL`）、能力未启用、`available=false`、无已批准来源等原因；`registrationGuardReason` 叠加当前写锁 `editorLocked`，锁优先。渲染时用 `now` 显示页头/来源按钮禁用与可见原因，执行时用实际 `Date.now()` 复算，不把渲染快照当执行资格。② `applyOpenCreate` 是打开新登记表单的唯一提交点，进入即按当前 `editorChangeLocked()` 与实时 freshness 重验，失败直接返回 false，发生在 reset mutation、替换 editor/editorKey 或清错之前，因此旧 dirty 表单节点、值、保存入口、脏状态及其余面板状态原样保留；只有成功才替换。`requestEditorSwitch` 的直接入口也调用同一实时 guard；`confirmEditorSwitch` 先清 `pendingSwitch`，仅对 `kind==='create'` 调用受保护的 `applyOpenCreate`，既不应用过期缓存来源，也不会在恢复时自动重放旧 pending；`kind==='edit'` 仍走原 `applyOpenEdit`，离线已有草稿 metadata 编辑/切换不受影响。③ 已提交真实 Chromium harness 新增 `F-B(confirm)`：fake clock 从新鲜观察开始，打开已有草稿编辑并填写未保存名称节点，点页头登记弹出「切换上方草稿编辑对象？」；保持对话框打开 fast-forward 越过 TTL，待背景页头按钮 disabled、过期原因可见后点「切换编辑对象」。修复前红：输入被新空登记表单替换（实际值 `''` 而非未保存名称）；修复后绿：对话框关闭、旧 `#mcp-service-name` 与保存按钮仍是同一 DOM 节点且未保存值/脏状态保留、仍为「编辑服务草稿」而无「登记服务草稿」标题或第二保存入口、过期原因持续可见、pending 已清且推进时钟/恢复新鲜证据均不自动激活。补充新鲜运行时观测后仅页头恢复可用，旧 dirty 编辑仍保留；再次点击页头仍先要求确认，新鲜时显式确认才正常打开空白新登记表单（节点更新、无继承脏状态）。同批 F-A(a)/F-A(b)/F-B/F-C 原四场景仍全部 PASS。④ 新增纯 guard 单测 `registration-evidence.test.ts` 4 项（缺目录 loading/read-error；TTL 前一刻新鲜、到点即过期及无效观察；not-enabled/unavailable/no-source 区分；写锁优先于新鲜/过期/读取失败），并在 `mcp-review-wiring.test.ts` 固定执行时重验接线。最终复验：真实 Chromium 5 场景全绿；全量 Vitest 212 文件/1778 项通过；新增/相关目标 3 文件 27 项通过；`tsc --noEmit` exit 0；ESLint exit 0（仍仅两条既有无关 warning）。最终新 HEAD 的独立生产 build 待 verifier 重跑；上一 HEAD 的 verifier build 成功仅证明先前候选，不失真写成新提交已打包。

**最终评审产品决定（2026-12-30 / final-review-decisions）**：用户已明确裁定原待决项，以下决定取代上文相应“未关闭/尚未裁定”口径。① **F06 保持普通显式保存**：放宽受众到默认开放不需要 ERR-01 L3 指定词或服务名强确认，不新增 L3 确认、例外登记或额外交互；普通显式保存即可，收窄权限更不需要确认。该决定是产品取舍，不宣称 ERR-01 全站合规或重写既有第 21、22 节未关闭项。② **AD-01 选方案 A（运行时/适配器负责）**：真实受控运行时/适配器是所有后续观察、工具描述/schema、错误文本的输出脱敏责任方，必须在这些文本进入平台端口前先行清洗；真实适配器接入的硬门槛是故意回显未清洗绑定秘密、原始异常或秘密片段的对抗验收，未通过不得接入。平台读取目录、管理 GET、公开/mcp:use 目录与实时授权不每次解密做 DLP；保留启用当次已解析已知值的防御性窄脱敏（含短值与重叠值边界），只作为纵深防护，明确不承诺通用后置 DLP，无需其他平台实现。③ **AD-02 换来源直接清理旧凭据**：来源坐标任一变化时，在同一草稿 PATCH 事务内按 service_id 把**所有快照**中全部仍有效绑定（不局限上一快照，包含升级前被跳过旧快照上的有效孤儿，即使当前快照为空）墓碑撤销（清空密文/version_id、保留原快照/槽位/来源/版本下限与操作者时间、逐行写 revoke_secret 审计 `reason=source_changed` 并保留原 service_version/source_id/source_version；实际撤销至少一行时整批 binding_revision 只增一）；切回旧来源不恢复旧值，必须重新输入。迁移 0024 在加 CHECK 前对已有库中所有非当前快照仍有效行执行一次性不可逆清理（`updated_by=system:migration:0024`、系统时刻、逐行 reason=`legacy_orphan_cleanup` 审计、每受影响服务栅栏只加一），当前有效绑定与已有墓碑不动，降级不恢复密文。详见 `docs/contracts/mcp-secret-bindings.md`、`docs/DATA-MODEL.md` 与 `docs/contracts/mcp-runtime-port.md`。

## 23. v4.3 升级登记与旧新对照

2026-12-30 项目由 v4.2.2 升级采用 v4.3。真源为用户提供的 `docs/FRONTEND-SPEC-V4.3.md`（原样入库，不在项目内改写）；`docs/FRONTEND-SPEC.md` 的删除是用户替代旧规范的结果，不恢复旧文件、不回退版本。v4.3 仍为 **124 条分档条款（39 M、83 D、2 R）+ 7 条红线 = 131 个唯一 ID**，没有新增/删除条款编号；变化主要是取值口径、文字澄清与门禁应如何理解。

| 范围 | v4.2.2 | v4.3 | 本项目处置与现状 |
|---|---|---|---|
| 权威与声明 | `docs/FRONTEND-SPEC.md` v4.2.2 | `docs/FRONTEND-SPEC-V4.3.md` v4.3 | AGENTS、README、CONTRIBUTING、DESIGN、术语/一致性门禁切到新路径；旧文件保持删除；历史计划/评估文档不回写成新规范（只作历史快照） |
| Token 名称/取值 | 旧表含内部简称，本项目用私有别名并锁进旧门禁 | 明确 CSS 变量名 `--`+token 名；radius sm/md/lg/xl/full=4/6/8/12/9999 按角色；shadow-md/lg 两档；z-popover=65；duration-fast/normal/slow 与 ease-enter/exit；新增 icon-sm/md、space、border-w/ring-w/ring-offset 等 | 现状仍是项目旧值/旧别名，见第 2 节新增登记；本轮只解除旧门禁的旧字面值锁定并保留现实检查，**没有**把实现大改后冒充已对齐 |
| 颜色/字体 | 语义色与字体栈 | 同方向，控件边界、语义色、TYP-01 自托管要求保持；仅窄豁免用户规范里的表格占位破折号 | 颜色 140 个 hex 均在 `web/src/index.css` token 块；未自托管仍是已登记 TYP-01 D 偏离，不称符合 |
| ERR-01 / 风险确认 | L3 文案为影响线上流量、资金、权限等；旧实现曾把单条删除当免确认 | 仍为 M；L3 表述明确为「管理操作影响线上流量、资金、权限或大范围数据」，技术上可回退但影响大的仍按 L3；普通用户自己下单/支付不按 L2/L3 | 确认清单继续按最高风险；旧检查要求单条删除不得确认已移除；业务侧未改完的删除、资金、权限调用点继续列违反，不因措辞/门禁更新关闭 |
| 版式/交互澄清 | 部分要求容易被读成所有页面、所有按钮一律适用 | HDR 针对任务型页面；DES-03 区分页面级主操作与工具条；LAY-25/29 细化操作列与行内动作上限/更多菜单/固定列；INT-04 不强制统一动词格式；v4.3 对状态/表格等的设计意图更明确 | 本项目是任务型控制台；逐页适用性与例外仍须实测。本分支不改页面域实现，未关闭/未验证项继续按第 21、22 节，不把条款 D 或旧绿灯当全站通过 |
| 门禁 | spec 锁旧路径/旧版本；check-ui 强制删除不确认并锁旧 token 字面值；术语表仍列旧文件 | 项目门禁应验证 v4.3 事实、行为与角色契约，不得用旧断言迫使实现违规 | 本分支更新 spec_consistency 到 v4.3 的 131 ID、L3 新文案与 DESIGN 新声明；术语审计扫描新文件且缺正文失败；check-ui 删除反向单条删除断言、解除旧字面值锁并保留/新增真实行为规则；旧数字条款/G 编号注释与过度源码文案锁仍是 GOV-03/QA-06 迁移债 |
| 已知未关闭总账 | DESIGN 历史台账已登记多项 M 风险 | 升级不会自动关闭任何未清项 | 独立审计确认：RED-02 仍有多处业务原生控件，FB-13 多页刷新失败处理不全，ARC-01 共享表反向依赖 governance，键盘/IME/强确认焦点等仍须按域修复；本分支只处理平台批次的明确项，最终状态以分支提交、测试证据与修复报告为准 |

**本轮不做的事**：不通过恢复旧规范、改写用户 v4.3 正文、删除仍真实的门禁检查或把历史执行台账改成全绿来获得通过；不在治理提交里批量改业务页面视觉 token、不合并/推送/部署。

**交接规则**：后续工单只引用 v4.3 的条款 ID；关闭上表任何 M 项必须给实现位置、可失败检查与验证证据（台账含第 22 节），未验证就继续标未验证。D 取值若变更，先改本文件并说明原因；红线冲突不得以续登例外处理。
