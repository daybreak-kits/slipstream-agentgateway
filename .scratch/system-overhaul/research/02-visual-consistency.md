# 02 · 全站视觉体系与元素层次一致性审计

研究票：`../issues/02-visual-consistency.md`。站点：Lead 预起的隔离实例 `http://127.0.0.1:3892`（无基座网关，账号 admin/admin12345）。取样时间 2026-11-23。主体为 17 个功能页 + 上游详情 + 公开模型编辑 + 5 个用户设置分区 + 3 个运营设置分区 + 登录/404；截图 84 张（详见 §3）。所有结论以截图、DOM 计算样式、计算色对比度与源码为依据；术语按 `docs/GLOSSARY.md`，设计规范按 `docs/DESIGN-AUDIT.md`（三期 §1 至 §7、四期 §1 至 §17、W7 §21）。

## 结论

1. 全站没有出现「核心功能不可用 / 数据错乱」级的视觉事故，P0 = 0；最重的是浅色主题 `--text-faint` 在 12–14px 正文上系统性低于 WCAG AA，影响几乎所有列表与说明文案（P1，token 层）。
2. 视觉主干是整齐的：圆角 12px、1px `--border`、`--shadow-card` 在 24 个受测页面的面板中一致，主按钮单一（每页 0–2 个主按钮），无渐变文字/发光/emoji（P3，token+原语层）。
3. 表格的「头身同列对齐」由 `lib/table-columns.ts` 统一给出，实测 11 张表全部头身同侧；但数值列的 `tabular-nums`（`.tnum`）没有统一走列元数据，日志、上游、价目、审计等页由单元格内容各自手写，出现列内数字不对齐（P1，原语层/页面层）。
4. 卡片 padding 存在三套口径：`ui/card` 默认 24px（`p-6`）、`governance/panel.tsx` 改成 16px、`components/settings/tile.tsx` 改成 12px；同一页的 KPI 卡与图表卡因此留白不同（P1，原语层）。
5. 数据看板是「最挤」的一页：7 档字号（含 ECharts 图表轴 11px）、12 处 11px 文本、40 处图表内联样式、`gap-x-5`=20px 不在 4px 网格上（P1，页面层）。
6. 表格行高全站分成 37 / 47 / 49 / 53px 四档，规范只规定「表头 h-9 36px + 行内按钮 28px」，不能解释日志 53 与用户 37 的差异（P2，原语层+页面层）。
7. 任意值类（Tailwind `[...]` 语法）共 137 处：原语层 42 处、页面/业务层 95 处；`components/ui` 中 `time-range-picker.tsx` 零引用，`users/pricing/playground` 三个页面文件直接写页头而不是引用 `PageHeader`（P2，原语层/页面层）。
8. 浅色主题下 `--text-faint` = `#7b8494`，对 `--bg` 3.55:1、对 `--surface` 3.77:1、对 `--surface-2` 3.43:1，低于 4.5:1；主体文字 `--text-body` 13.81:1、标题 16.69:1，深色主题 `--text-faint` 对三种底色 5.5 / 5.08 / 4.66，全部达标（P1，token 层）。
9. 窄视口没有横向溢出：375/768/1024 三档下 375 宽的登录、模型列表、日志列表 `scrollWidth = clientWidth`，off-canvas 导航、448/343px 弹窗、820px 上游模型抽屉、146×146 HoverInfo 均正常（P3，原语层）。
10. 基座网关不可用的空态表达成体系（快速上手页的「未启用（外部基座网关）」用 muted 文案 + 不生成示例地址），不属于缺陷；但同一状态在多个位置重复解释，信息密度偏高（P3，页面层）。

## 发现清单

| ID | 严重度 | 目标标签 | 现象 | 证据 | 根因 | 建议方向 | 置信度 |
|---|---|---|---|---|---|---|---|
| R02-001 | P1 | 整齐 / 上手 | 浅色主题次要文字对比度不达 AA：12–14px 的 `--text-faint` 在 `--bg` / `--surface` / `--surface-2` 上分别 3.55 / 3.77 / 3.43:1（要求 4.5:1），浅色 4 页共 329/883 个文本节点不合格（models 93/245、logs 204/527、settings-profile 9/64、quick-start 23/47）；深色单独复跑同 4 页 0 不合格。深色同位置 5.5/5.08/4.66 全过。 | `evidence/02-visual-consistency/contrast.json`、`contrast.out`；`web/src/index.css:155`（`#7b8494`）、`:291`（深色 `#7f8a9c`）；截图 `models-light-1440.png:280,130`（页面副标题）、`logs-light-1440.png:281,353`（表头「日期时间」） | token 层 | 把浅色 `--text-faint` 调到对 `--surface-2` ≥4.5:1（约 `#667085`），或把 12/13px 的 faint 文案统一改 `--text-muted`（5.56:1）；保留 faint 只用于 ≥18px 或非文本装饰 | 高（计算色 + 独立 WCAG 复算） |
| R02-002 | P1 | 整齐 | 数值列等宽右对齐没有统一入口：日志 4 个数值列、上游 2 个计数列、价目 3 张表多列、审计时间列的 `font-variant-numeric` 是 `normal`，而同类列在用户/角色/密钥页是 `tabular-nums`；`lib/table-columns.ts` 只有 align/sticky，没有 numeric 元数据。 | `geometry.json` 的 `tableCells[].cells[].numeric`；截图 `logs-light-1440.png` 日期时间列右端数字宽度跳动、`upstreams-light-1440.png` 密钥数/模型数；源码 `web/src/pages/logs.tsx:616,640,669`（只 `text-right`）、`web/src/pages/upstreams.tsx:295,318`（只 `text-right`）、`web/src/components/users/users-panel.tsx:285,291`、`web/src/pages/roles.tsx:125,145`、`web/src/pages/client_keys.tsx:178,187`（带 `tnum`）、`web/src/lib/table-columns.ts:7-31` | 原语层（缺元数据）+ 页面层（手写） | 在 `TableColumnLayoutMeta` 增 `numeric?: boolean`，`tableColumnHeaderClass/CellClass` 同时加 `.tnum`；把日志/上游/价目/审计的列声明改为统一入口，取消单元格内手写 | 高（计算样式 + 源码） |
| R02-003 | P1 | 整齐 / 美观 | 卡片 padding 三套口径：原语 `ui/card.tsx` 是 `p-6`（24px），`governance/panel.tsx:27` 覆盖为 `p-4`（16px），`settings/tile.tsx:32` 覆盖为 `p-3`（12px）；1440 的公开模型编辑页同一视口内 9 个面板出现 `0px / 10px 8px / 8px / 0px 8px 0px oklab(...)` 多种内边距。规范要求卡片 padding 20–24。 | `geometry.json` 中 `public-model-edit` 的 `panels[].pad`；`web/src/components/ui/card.tsx:28,60,67`、`web/src/components/governance/panel.tsx:27`、`web/src/components/settings/tile.tsx:32`；截图 `public-model-edit-light-1440.png`、`settings-profile-light-1440.png` | 原语层（原语被覆盖）+ 页面层 | 把 `SectionCard` / `SettingsTile` 的局部 padding 提到 `Card` 的 size 变体（如 `Card size="compact"|"default"`），同层卡片强制同档；设置页小卡如确需 12px，单独说明为例外 token | 高 |
| R02-004 | P1 | 整齐 / 美观 | 数据看板视觉密度显著高于其他页：字号 7 档（22/20/16/14/13/12/11px），`texts` 中 12 处 11px 图表轴文本；热力图 `FRAME_HEIGHT=352`、`GRID_TEMPLATE` 由内联 style 写死；延迟卡 `gap-x-5`（20px）落在 4px 网格之外；KPI 卡网格 4 列但图表区 882+180，主次层级靠「字小」而非留白区分。 | `probe-light-1440.json` dashboard：`fontSizes` 7 档、`inlineStyles` 40；`geometry.json` dashboard：`11px` 12 项、`grids[2].gap="normal 20px"`；`web/src/components/dashboard/heatmap.tsx:18,33,277,316,320`、`latency-cards.tsx:26,53,65`、`flow-chart.tsx:188,211`、`trend-panel.tsx:176,184`；截图 `dashboard-light-1440.png`（KPI 两行 8 卡 + 下接热力图，行距明显紧于设置页） | 页面层 | 图轴文本统一 ≥12px（`--text-2xs`），`gap-x-5`→`gap-x-4`，把 `FRAME_HEIGHT`/`GRID_TEMPLATE` 提成 `chart-frame` token 的变体，降低同时可见的小字数量 | 高 |
| R02-005 | P2 | 整齐 | 表格行高四档不统一：实测 users/audits/config-revisions/客户端密钥 37px、pricing 47px、models 49px、logs/upstreams/审计详情 53px；规范只给表头 36px、按钮 28px，缺少两行式单元格的行高 token。 | `probe-light-1440.json` / `geometry.json` 各页 `tables[].rowHeights`；`web/src/components/ui/table.tsx:27,56`（`TH h-9` / `TD h-9 py-1` 被两行内容撑开）；截图 `logs-light-1440.png` 与 `users-light-1440.png` 同视口下行高明显不同 | 原语层（缺两行单元格行高契约）+ 页面层 | 给两行式单元格定 `min-h-[52px]` 与单行 `h-9` 两档，由 `Table` 统一提供 `<TwoLineCell>`，页面不再靠 `py-1`/`mt-0.5` 自然撑高 | 高 |
| R02-006 | P2 | 整齐 | 原语层与页面层边界在退步：`components/ui` 40 个原语中 `time-range-picker.tsx` 零引用；`pages/users.tsx`、`pages/pricing.tsx` 不 import 任何 `components/ui`，`pages/playground.tsx` 只 import 了 `Button`，三个页面的页头都自行实现；`policies-tab.tsx:432`、`transforms-editor.tsx:241,861`、`connection-tab.tsx:176`、`logs.tsx:527`、`login.tsx:46,188` 仍在业务代码写原生 `<button>`（规范 §原语化整改要求一律用 `Button`）。 | 静态命令：见 §3「静态核对」；截图 `users-light-1440.png`、`pricing-light-1440.png`、`gateway-policies-light-1440.png` | 原语层（有件无人用）+ 页面层（绕过） | 删除零引用重复件或接到 `ui/time-range-picker`；业务原生 `<button>` 换 `Button variant="ghost"`；页头抽成 `PageHeader` 原语供 users/pricing 复用 | 高（静态清单 + 截图） |
| R02-007 | P2 | 整齐 | 随意值未收敛：共 137 处 Tailwind `[...]` 任意值类，原语 42、页面/业务 95；最集中在 `lib/table-columns.ts`（8，多为冻结列 `w-[1%]`/`shadow-[inset_...]`）、`components/ui/calendar.tsx`（8）、`icon-badge.tsx`（6）、`sonner.tsx`（5）、`pages/logs.tsx`（4）、`governance/gateway-policies/policies-tab.tsx`（4）、`dashboard/trend-panel.tsx`（4）。裸十六进制色 0 处（好现象）。 | 静态命令与数字见 §3；源码 `web/src/index.css:8-68`（token 表）、`web/src/lib/table-columns.ts:41-49` | token 层（宽度/高度 token 不够）+ 页面层（需求超出 token） | 把重复出现的 `w-[1%]`、`h-[72px]`、`rounded-[2px]` 等收成语义 utility/token；原语内部允许保留 Radix 所需的视口任意值，页面层不应再新增 | 高 |
| R02-008 | P2 | 整齐 | 图标尺寸与线宽有两套：按钮内 SVG 实测 14px（312 次）、16px（69）、12px（25）、8px（1）；`ui/action-button.tsx:21` 是 `h-3.5 w-3.5`（14），`ui/icon-badge.tsx:42-44` 有 14/16/20，少数组件显式 `strokeWidth={1.75}`（panel 空态）而其余用 lucide 默认 2。 | `probe-light-1440.json` 各页 `buttons[].svg` 汇总；`geometry.json` 的按钮 SVG 计算宽度；源码 `web/src/components/ui/action-button.tsx:21`、`web/src/components/ui/icon-badge.tsx:36-44,58-69`、`web/src/components/governance/panel.tsx:59,83` | 原语层 | 把 `size` 三档与 `strokeWidth` 写进 `IconBadge`/`ActionButton` 单一来源，表格行内统一 14px/2；空态大图标统一 20px/1.75 | 中（尺寸统计确定，线宽影响需视觉复核） |
| R02-009 | P2 | 整齐 | 表头与操作列头身语义一致，但 `upstream-detail` 的「操作」表头 `text-align: right`、表体首行 `start`，是唯一一处真不一致（内容由 `flex justify-end` 贴右，视觉上齐边，但计算样式不同）；规范要求「列定义的 align 同时作用于 th 与 td」。 | `geometry.json` upstream-detail `tableCells[0]`：headers[6].align=`right`、cells[6].align=`start`；截图 `upstream-detail-light-1440.png` | 页面层 | 用 `tableColumnCellClass(meta)` 替代手写 `td className`，或给该列 `meta.align="right"` | 高 |
| R02-010 | P3 | 美观 | 客户/分销商角色的列表页主按钮与管理员页同屏密度接近，但权限裁剪后工具栏出现空档（例如客户 `client-keys` 只有「新建密钥 / 列设置」，无批量条时筛选行右侧空白）；登录页 375/768 与深色渐变表现稳定，无横向溢出。 | `interactions.json` 中 `dialog-create-key-customer-light-375`（弹窗 343×362）；截图 `login-{light,dark}-{375,768,1024}.png`、`dialog-create-key-customer-light-375.png`、`models-{light,dark}-375.png`；`index.css:470-477` 的渐变 token | 页面层 | 工具栏按可见动作数折叠间距，或把空位交给搜索框伸展 | 中（仅截图目视，未做角色矩阵全量对比） |

**严重度统计**：P0 = 0，P1 = 4（R02-001/002/003/004），P2 = 5（R02-005/006/007/008/009），P3 = 1（R02-010）。「最重的 5 条」= R02-001、002、003、004、005。

## 专项测量

### 截图索引（84 张）

- 1440×900 双主题整页（48 张）：17 功能页（`quick-start`、`dashboard`、`logs`、`upstreams`、`models`、`pricing`、`playground`、`client-keys`、`users`、`roles`、`gateway-policies`、`audits`、`config-revisions`、`settings-{profile,theme,tokens,spend,notifications}`、`ops-{connection,system,runtime}`）+ 404 + `upstream-detail` + `public-model-edit`，各 light/dark。文件命名如 `models-light-1440.png` / `models-dark-1440.png`。
- 窄视口抽查（24 张）：`{models,logs}` × `{light,dark}` × `{1024,768,375}`；`login` × 同 6 组合。
- 交互态（12 张）：`dropdown-{columns,theme}-{light,dark}-1440.png`（4）、`hoverinfo-params-{light,dark}-1440.png`（2）、`drawer-upstream-model-{light,dark}-1440.png`（2）、`dialog-create-user-{light,dark}-{1440,375}.png`（4）。
- 其他（4 张）：`nav-offcanvas-{light,dark}-{375,768}.png`、`dialog-create-key-customer-light-375.png`；`smoke` 与失效的 dark 重拍已删除。

完整清单与逐张的体积/尺寸见 `evidence/02-visual-consistency/`；记录见 `probe-light-1440.json`、`probe-dark-1440.json`、`interactions.json`、`geometry.json`、`contrast.json`。主题通过 `PUT /admin/auth/preferences` 切换（隔离实例内允许的范围），未提交任何业务表单。

### 逐页问题表（节选，完整 48 条 DOM 记录见 `geometry.json`）

| 页面 | 主题 | 视口 | 问题类型 | 严重度 | 截图 |
|---|---|---|---|---|---|
| models | light/dark | 1440 | 浅色 faint 文字 3.43–3.77:1；两行式价格列右对齐但无 `tnum` | P1 | `models-light-1440.png` / `models-dark-1440.png` |
| dashboard | light/dark | 1440 | 7 档字号、12 处 11px、40 处内联样式、20px gap | P1 | `dashboard-light-1440.png` |
| logs | light/dark | 1440 / 1024 / 768 / 375 | 表头 faint 3.43:1；数值列 `normal` 等宽；行高 53px；375 无溢出 | P1/P2 | `logs-light-1440.png`、`logs-dark-375.png` |
| upstreams | light/dark | 1440 | 密钥数/模型数列 `text-right` 但无 `tnum`；行高 53 | P2 | `upstreams-light-1440.png` |
| users | light/dark | 1440 | 页面零 UI 原语 import；行高 37；新建弹窗 448×478（375 下 343×526） | P2 | `users-light-1440.png`、`dialog-create-user-light-375.png` |
| pricing | light/dark | 1440 | 3 张表多列 `normal` 等宽；页面零 UI 原语 import | P2 | `pricing-light-1440.png` |
| settings-profile | light/dark | 1440 | faint 说明 3.55–3.77:1；卡片 padding 12 与 24 混用 | P1/P2 | `settings-profile-light-1440.png` |
| public-model-edit | light/dark | 1440 | 9 个面板 4 种内边距；列宽 32/72/169/195 等非 4px 节奏 | P2 | `public-model-edit-light-1440.png` |
| upstream-detail | light/dark | 1440 | 「操作」列 th/td align 不一致；其余 6 列一致 | P2 | `upstream-detail-light-1440.png` |
| quick-start | light/dark | 1440 | 副标题 faint 3.55:1；「未启用（外部基座网关）」重复 3 次（正常状态，不报缺陷） | P1/P3 | `quick-start-light-1440.png` |
| playground | light/dark | 1440 | 3 处任意值；页面只 import `Button`；375 无溢出 | P2/P3 | `playground-light-1440.png` |
| 其余 8 页 | light/dark | 1440 | 结构整齐，未见新 P1；沿用上述对齐/行高/token 结论 | P2/P3 | 对应 `*-{theme}-1440.png` |

### 静态核对（可复跑命令与数字）

```bash
ROOT="C:/Users/microsoft/worksapce/webdev/slipstream-agentgateway"
cd "$ROOT"

# 任意值类：总数 137
grep -rEoh 'text-\[[^]]+\]|bg-\[[^]]+\]|p[a-z]*-\[[^]]+\]|gap-\[[^]]+\]|w-\[[^]]+\]|h-\[[^]]+\]|border-\[[^]]+\]|rounded-\[[^]]+\]|shadow-\[[^]]+\]|space-[xy]-\[[^]]+\]' web/src --include='*.tsx' --include='*.ts' | wc -l     # 137

# 按出现行所在文件（grep -rn 输出，含文件名）统计：原语 42、页面/业务 95
grep -rnE 'text-\[|bg-\[|p-\[|px-\[|py-\[|gap-\[|w-\[|h-\[|border-\[|rounded-\[|shadow-\[' web/src/components/ui --include='*.tsx' --include='*.ts' | wc -l   # 42
grep -rnE 'text-\[|bg-\[|p-\[|px-\[|py-\[|gap-\[|w-\[|h-\[|border-\[|rounded-\[|shadow-\[' web/src --include='*.tsx' --include='*.ts' | grep -v 'components.ui' | wc -l  # 95

# 裸十六进制色 0
grep -rEo '#[0-9A-Fa-f]{3,8}\b' web/src --include='*.tsx' --include='*.ts' | wc -l  # 0

# UI 原语绕过：业务代码里的原生 button
grep -rnF '<button' web/src --include='*.tsx' | grep -v 'components.ui' | cut -d: -f1 | sort -u
# components/governance/gateway-policies/policies-tab.tsx:432
# components/transforms/transforms-editor.tsx:241,861
# components/upstreams/connection-tab.tsx:176
# pages/login.tsx:46,188
# pages/logs.tsx:527
```

文件集中 top：`lib/table-columns.ts` 8、`components/ui/calendar.tsx` 8、`components/ui/icon-badge.tsx` 6、`components/ui/sonner.tsx` 5、`pages/logs.tsx` 4、`components/governance/gateway-policies/policies-tab.tsx` 4、`components/dashboard/trend-panel.tsx` 4、`pages/playground.tsx` 3、`components/dashboard/heatmap.tsx` 3。

`components/ui` 里被页面绕开或零引用的原语：

| 原语 | 引用数（除自身） | 判定 |
|---|---|---|
| `time-range-picker.tsx` | 0 | 零引用，与页面自己实现的时间选择器重复 |
| `field.tsx` / `separator.tsx` / `sonner.tsx` / `toggle.tsx` | 1 | 仅基础设施/单页引用，接近零 |
| `combobox.tsx` / `hover-info.tsx` / `pagination.tsx` | 3 / 4 / 4 | 规范要求的通用件，仅少数页接入 |
| 原生 `<button>` 绕过 | 6 文件 / 8 处（另 `login.tsx`、`ui/combobox.tsx`、`ui/time-range-picker.tsx` 也有原生 button，属允许/内部实现，未计入） | `pages/users.tsx`、`pages/pricing.tsx` 连 `Button` 都没 import；`playground.tsx` 只 import 了 `Button` |

### 对比度测量（WCAG 2.1，脚本 `contrast.mjs`）

| 组合 | 计算色 | 比值 | AA 4.5:1 |
|---|---|---|---|
| 浅 `--text-faint` / `--bg` | `#7b8494` / `#f7f8fa` | 3.55 | ✗ |
| 浅 `--text-faint` / `--surface` | `#7b8494` / `#ffffff` | 3.77 | ✗ |
| 浅 `--text-faint` / `--surface-2` | `#7b8494` / `#f3f4f6` | 3.43 | ✗ |
| 浅 `--text-muted` / `--bg` | `#5b6573` / `#f7f8fa` | 5.56 | ✓ |
| 浅 `--text-body` / `--bg` | `#1f2937` / `#f7f8fa` | 13.81 | ✓ |
| 浅 `--text-title` / `--bg` | `#111827` / `#f7f8fa` | 16.69 | ✓ |
| 深 `--text-faint` / `--bg` | `#7f8a9c` / `#0b0f17` | 5.50 | ✓ |
| 深 `--text-faint` / `--surface` | `#7f8a9c` / `#111827` | 5.08 | ✓ |
| 深 `--text-faint` / `--surface-2` | `#7f8a9c` / `#172033` | 4.66 | ✓ |

脚本取文本节点前景与向上合成的底色，按 WCAG 2.1 相对亮度公式计算；独立 Python 复算同值。注意：`contrast.json` 是浅色偏好下采集的；深色曾单独跑过一次（`set-theme.mjs dark` 后），4 页 0 失败，日志留在运行记录中。

### 整齐度排序（辅助裁决，非用户目标排序）

- 最整齐 3 页：`config-revisions`、`audits`、`client-keys`（单表、无卡片嵌套、字号 4 档、任意值 0–1、行高一致）。
- 最不整齐 3 页：`dashboard`（7 档字号 + 40 内联）、`public-model-edit`（4 种面板内边距 + 非 4px 列宽）、`quick-start`（faint 副标题 + 同状态重复叙述；按钮分散在 3 张卡内）。

## 可立即执行的小修

1. 把浅色 `--text-faint` 从 `#7b8494` 调到 `#667085`（`web/src/index.css:155`），单次 token 改动即可让 R02-001 的浅色 4 页 329 处文本过 AA；不改契约、不影响深色。
2. 在 `TableColumnLayoutMeta` 增 `numeric?: boolean`，`tableColumnHeaderClass/CellClass` 同时加 `.tnum`，把 `logs.tsx:616,640,669`、`upstreams.tsx:295,318` 等改为声明式；不影响 DOM 契约。
3. `web/src/components/ui/table.tsx` 给两行式单元格加一个 `TwoLineCell` 包装（固定 `min-h`），页面把 `mt-0.5` 交给它；先只替换日志与上游两页验证。
4. `upstream-detail` 的「操作」列补 `meta.align="right"`（`tableColumnCellClass` 已支持），消除唯一头身 align 不一致。
5. 把 `dashboard/latency-cards.tsx:53,65` 的 `gap-x-5` 改 `gap-x-4`，图轴 `fontSize: 11` 改 12（`flow-chart.tsx:188,211`、`trend-panel.tsx:176,184`），都是局部 class/常量改动。
6. `pages/{users,pricing,playground}.tsx` 的页头改走已有 `PageHeader`（`components/layout/page-header.tsx`），消除同屏 `h1` 写法不一致；不改数据接口。

## 待用户裁决

1. **faint 的语义**：推荐把浅色 faint 提到 AA（小修 1），还是保留现有灰度、把 12/13px faint 文案统一升级为 muted？前者一次改 token、全局变深一点；后者要改 497 处 `text-2xs` 的使用点，工作量大但可按页推进。推荐前者。
2. **卡片 padding 档位**：设置页小卡 12px 是刻意的紧凑设计还是应回到 20px？推荐定两档（`Card default=24`、`Card compact=16`），12px 仅用于设置网格并写入 DESIGN-AUDIT 例外。
3. **行高契约**：两行式单元格定 52px 还是 56px？52 接近当前日志 53，改动最小；56 更宽松但会压缩可见行数。推荐 52。
4. **零引用原语**：`ui/time-range-picker.tsx` 是删除还是接线替换页面自写版本？需要先确认页面自写版本是否承载了原语没有的能力（推断：自定义快捷区间），验证办法是对照 `components/time-range-picker/` 与 `components/ui/time-range-picker.tsx` 的 props 差集。推荐先补差集再接线。
5. **图轴字号**：11px 图轴是否为了在 1440 下塞下 24 小时标签？推荐先试 12px + 旋转/隔行显示，若可读性反而下降则在 DESIGN-AUDIT 登记 11px 图轴为例外。

## 局限与未覆盖

- VLM 图像理解工具在本会话耗尽配额，无法对 84 张 PNG 逐张用模型描述；改为 Read 工具逐张打开截图 + Pillow 像素取样 + DOM 几何/计算样式探针（`geometry.json`、`probe-*.json`）提供精确坐标与颜色。「截图必须亲自看」以人工打开 + 数值化复核完成，未用视觉模型做主观打分。
- 未覆盖三态主题的「跟随系统」第三态（只测显式 light/dark）；未覆盖打印样式、高对比度模式、键盘焦点顺序的视觉呈现；未覆盖全部 33 条浏览器验收 URL 中的旧入口重定向页（8 条，均为瞬时跳转）。
- 375 宽只抽查登录与 models/logs 列表；未覆盖 375 下的看板、表单长页、抽屉内滚动。
- 弹窗/抽屉只截「打开未提交」态，未测校验错误、提交中、成功反馈的视觉；基座网关不可用的错误态只在快速上手页与模型试验空会话里看到，未提交会触发 503 的请求（符合「只看不改」约束）。
- 主题切换会写隔离实例里的用户偏好（`PUT /admin/auth/preferences`），属于工单允许范围；截图抓取期间未修改任何业务数据。

## 证据索引

- 报告：`research/02-visual-consistency.md`（本文件）。
- 证据目录：`.scratch/system-overhaul/evidence/02-visual-consistency/`
  - 截图 84 张 PNG（命名 `页面-主题-视口.png`，`login-*`、`*-375/768/1024` 为窄视口）。
  - `lib.mjs` / `capture.mjs` / `interactions.mjs` / `geometry.mjs` / `contrast.mjs` / `set-theme.mjs`：Playwright 驱动（Edge 通道 `chromium.launch({channel:"msedge",headless:true})`），写本地证据，不改业务数据。
  - `probe-light-1440.json` / `probe-dark-1440.json` / `probe-latest.json`：页面级 fontSizes、align、cardPad、inlineStyles、table rowHeights、overflow 等。
  - `geometry.json`：48 条（24 页 × light/dark）完整 DOM 矩形、面板 padding、网格模板、单元格对齐。
  - `interactions.json`：35 条交互态截图索引与 dialog/hoverPanel 尺寸、滚动宽度。
  - `contrast.json` / `contrast.out`：4 页 × 双主题文本对比度样本与不合格清单。
- 端口：只用 `127.0.0.1:3892`（Lead 预起的隔离站点），未请求 3700/3600/8000；未执行任何 `docker` 命令；未读 `api/.data_store/`、`ops/experiments/ag-lab/.env.e15`；未改任何仓库既有文件。
- 运行过的命令（均在证据目录或仓库根执行）：
  - `node capture.mjs --theme light --viewport 1440`、`node capture.mjs --theme dark --viewport 1440`（主题经 `set-theme.mjs` 写入服务端偏好）。
  - `node interactions.mjs`（交互态 + 窄视口，35 条记录）。
  - `node geometry.mjs`（48 条 DOM 几何记录）。
  - `node contrast.mjs`（WCAG 计算）。
  - 静态 `grep -rEoh ... | wc -l`、`grep -rnF '<button' web/src ...`（数字见 §3）。
  - 收尾：本票启动的 Edge 浏览器实例由各脚本 `finally { await browser.close() }` 关闭；收尾时又检查并清掉了因脚本异常退出遗留的 `playwright_chromiumdev_profile` Edge 进程，最终 `playwright-msedge=0`。站点 3892 未重启/关闭。
- 工作树备注：`git status` 显示 `00-conventions.md` 有未提交修改（R05/R08 端口与 L11 线索的增补），这是开工前就存在的外来改动，本票只读未改；本票新增仅有本报告与 `evidence/02-visual-consistency/`。
