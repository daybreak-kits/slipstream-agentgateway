# W12 交底 · UI 规范落地（规范 v2.1）

**决策依据**：`docs/DECISIONS.md` 的 ADR-052（已定，含 2026-12-06 的补充裁定）。**规范**：`docs/UI-DESIGN-SPEC.md`（v2.1，2026-12-06 由 v2.0 升版，见 ADR-052 补充裁定第 8 条）。

这一波不改页面的信息结构，做四件事：把规范落成本仓库的三层文件，归档旧的巡检记录并改掉指向它的引用，把现有检查对到规范的门禁编号并补上缺的检查，再改两处已经裁定的小地方（提示时长、图标线宽）。现状与规范不一致的其它地方**只登记、不改**；对齐现状的事另立一波规划。

## 0. 通用约定

- 先读 `docs/plans/w10-00-basics.md`（红线、开工与交工要跑的检查、回执格式），再读规范 0.1 至 0.10、19.4、第 22 章、第 23 章。
- 顺序：甲先做完；乙和丙再并行。文件归属见 §5，不要改别人的文件。
- 规范正文 `docs/UI-DESIGN-SPEC.md` 这一波一个字都不改。认为该改的，写进回执的「待裁定」。
- 遇到规范没写到的情况，按规范 23.2 做最保守的选择，写进回执，不自己立规则。
- 交底里原先「可否决」的判断项，维护者已在 §7 逐条裁定，照着做。§8 是交底作者自己定的两处，也可以否决。
- 这份交底里的行号和数字是 2026-12-06 核对的。开工时对不上，按内容去找并在回执里写明，不要停下来问。
- 跑前端构建或门禁时把 `TEMP`、`TMP` 指到仓库里的 `.scratch/tmp`（原因见 W11 交底 §0）。
- 不 push、不合并、不动 `web/dist`。

## 1. 工作包甲 · 建根目录 `DESIGN.md` 与 `AGENTS.md`

**事实**：

- 根目录现在没有 `DESIGN.md`，也没有 `AGENTS.md`。
- 规范要求项目登记的内容见其附录 A，共十四项。
- `docs/plans/w12-design-md-draft.md` 是 `DESIGN.md` 的草稿，二十一节，按这一波做完以后的状态写。已填内容的来源：巡检记录 `docs/DESIGN-AUDIT.md`、ADR-044、ADR-050、ADR-052、`web/package.json`、`web/src/index.css`、`web/src/lib/format.ts`、`web/src/lib/toast-policy.ts`、`web/src/lib/icons.ts`、`web/src/components/ui/button.tsx`。与代码不符时以代码为准，并在回执里写明；第 12 节例外（见 §1.2）。
- 草稿留给甲的：第 2 节 token 差异、第 18 节公共组件两处【待填】；第 15 节权限键条目数一处【待核】；页面表里五处标「待核」的主操作。第 20 节归丙。
- 词表 `docs/GLOSSARY.md` 已由 Lead 改过：标题改成十二期；§1.6 加了十二期的新词条；§8 的标题、表的列名、非导航路由那段和口径清单都换成了页面族的说法，登录并进表单页。§8 的页面族取值是初判。
- 路由在 `web/src/routes.ts`（路由条目在第 124 至 313 行），共 18 条；生成物 `ops/checks/routes.json` 的 `routes` 也是 18 条，其中 `/settings`、`/ops-settings` 是旧入口，渲染的是同一个页面组件。页面文件在 `web/src/pages/`，共 17 个 `.tsx`：15 个路由页面组件，加 `roles.tsx`、`config_revisions.tsx` 两个页签（分别嵌在用户管理、网关策略里）。
- 原语目录 `web/src/components/ui` 有 46 个文件，其中 4 个是测试。

**做法**：

### 1.1 `AGENTS.md`

在仓库根目录新建，内容逐字如下。八条红线与规范 0.3 一一对应，交付要求来自规范 23.3 与 23.4：

```markdown
# 界面红线

开工前先读根目录 `DESIGN.md`，再读 `docs/UI-DESIGN-SPEC.md` 里本次任务涉及的章节。规则只在那两份文件里，这里不重复。违反下面任意一条即视为未完成：

1. 颜色、字号、间距、圆角、阴影、时长、层级只从 token 取，不写裸值。
2. 页面与业务组件不直接写 `button`、`select`、`input`、`textarea`、`table`，用 `web/src/components/ui` 的原语；`DESIGN.md` 登记过的例外除外。
3. 每个依赖异步数据的区域都实现加载、空、错误、正常四态。
4. 不用 `transition-all`；不动画 `width`、`height`、`top`、`left`、`margin`。
5. 不写没有替代样式的 `outline: none`；纯图标按钮必须有 `aria-label`。
6. 禁用的按钮写明原因；错误写清哪一步、为什么、怎么办。
7. 抽离或替换了实现，旧实现与只为它存在的检查一并删除。
8. 交底、工单、评审意见只引用规范的条款编号，不复述、不另立规则。

修了界面缺陷：归到条款，并留下一条会失败的检查。交付说明写明所属页面族、用到的 token 与组件、四态证据；没验证的写“没验证”。
```

### 1.2 `DESIGN.md`

把草稿复制为仓库根目录的 `DESIGN.md`，删掉文件开头那段引用块，填掉上面事实里列的待填与待核，然后删除草稿文件。二十一个节名不要改：工作包乙要用它们改代码注释里的指向。

第 12 节的表保持草稿的措辞，不要改写、不要删行。`web/scripts/check-ui-foundation.mjs` 第 2448 行起有一条检查读这份文件，断言「千分位整数」「RPM」「2 位小数」「1 位小数」「单请求」「图表轴」「fmtMoneyExact」都在，并且「6 位小数」只出现在同时带「单请求」和「fmtMoneyExact」的那一行（丙负责把那条检查的读取路径改过来，见 §3.3）。

### 1.3 页面清单怎么核

草稿第 1 节的表已经按路由列了 18 行，滚动归属是看各页根节点与实现写的。请核两样：

- **页面族**：对着页面根节点的结构和规范 6.3 的表看。归不进任何一族的页面，写进回执的「待裁定」，不要自己新增族。
- **唯一主操作**：五处「待核」写该页主按钮的实际文案；只读页面写「无」。

另外抽查三页确认滚动归属没写反：使用日志（表体内部滚动）、数据看板（页面内容区滚动）、网关策略（页签内容区固定高度）。

核完以后，把 `docs/GLOSSARY.md` §8 改到与 `DESIGN.md` 一致（见 §1.6）。

### 1.4 token 差异怎么比对

写一个一次性脚本放在 `.scratch/system-overhaul/evidence/`（不提交）：从 `web/src/index.css` 读出浅色与深色两套变量，对照规范 2.2、2.3、3.2、4.1、4.2、4.3、5.1、5.3、5.4、16.1 这几张表，只把不同的项列进 `DESIGN.md` 第 2 节。规范里的名字是语义名（`--background`、`text-sm` 这类），本项目的变量名不同时按用途对应；对不上的写「无法对应」并留在回执里。

### 1.5 原语差异只补漏、不改

草稿第 21 节已经列了八行原语差异。请对照规范 4.2、5.3、7.2、7.3、7.4、7.11、19.2 与 `web/src/components/ui` 下的原语，把表里没有的差异加成行。**只登记，不改代码**（ADR-052 补充裁定第 1 条）。

第 18 节「公共组件」照同样的办法填：规范 19.2 最小集里每一项对应本项目的哪个文件，表里没有、本项目自己抽出来的公共组件另列。

### 1.6 词表

`docs/GLOSSARY.md` 归甲，做两件事：

- §8 的页面族取值核完后改到与 `DESIGN.md` 第 1 节一致。涉及表的「页面族」一列（第 201 至 205 行）、非导航路由那段（第 207 行）、口径清单（第 210 至 214 行）。
- 第 4 行「禁用模式见 DESIGN-AUDIT §7 与门禁脚本」改成「禁用模式见门禁脚本 `ops/checks/terminology_audit.mjs`」。

不要动 §5 的数字口径。`web/scripts/check-ui-foundation.mjs` 第 2471 行起有一条检查读词表，断言「RPM」「TPM」「千分位整数」「1 位小数」都在。

### 1.7 巡检记录逐节处置

`docs/DESIGN-AUDIT.md` 是按波次追加的记录，有三处前后矛盾，取值一律取后者：三档确认（三期 §4）对只留三处确认（§23.6）；看板两行六卡（增补 §8）对八卡四列（增补 §14）；W7 白底登录页（§20）对顶部的「登录页配色」一行。

| 巡检记录里的节 | 处置 |
|---|---|
| 顶部巡检与逐项核对表 | 历史，留在归档。「登录页配色」「toast 遮挡」「字体」三行的现行事实已写进草稿第 5、7、4 节 |
| 组件原语化整改的规则 1 至 3 | 规则已被规范 0.3 第 2 条与 7.9 覆盖；两类例外已写进草稿第 19 节 |
| 三期 §1 卡片与布局 | 规范 4.1、5、6.4、7.8 覆盖；项目取值在草稿第 10 节 |
| 三期 §2、§3 表格与可搜索下拉 | 规范 7.7、7.4 覆盖；项目取值在草稿第 10 节 |
| 三期 §4 危险操作与 toast | 已被 §23.6 与 ADR-044 取代；取值在草稿第 7、8 节 |
| 三期 §5 数字与格式化 | 项目取值，已搬进草稿第 12 节 |
| 三期 §6 动效 | 规范第 16 章覆盖 |
| 三期 §7 术语门禁 | 草稿第 17 节指向门禁脚本 |
| 四期 §1 排序、§2 对齐与冻结、§4 分页、§6 列设置与行内操作 | 规范 7.7、6.4、15.4 覆盖排序、对齐、分页；列设置是项目规则，在草稿第 10 节 |
| 四期 §3 滚动、增补 §9 表格高度 | 规范 6.2 覆盖；项目配方在草稿第 6 节 |
| 四期 §5 语义色条、增补 §11 延迟分位色 | 草稿第 13 节 |
| 增补 §8、§14 看板卡片 | 取 §14；草稿第 11 节 |
| 增补 §10 列设置强制 | 草稿第 10 节 |
| 增补 §12 图标体系 | 规范 7.11 与草稿第 4 节 |
| 增补 §13 操作显隐 | 规范 7.10 与草稿第 15 节 |
| 增补 §15 确认弹窗校准 | 已被 §23.6 取代，历史 |
| 增补 §16 上游密钥状态 | 草稿第 14 节 |
| 增补 §17 语义色、脏标记、toast | 规范 2.3、10.4 与草稿第 13 节 |
| §18、§19 实现清单，§21.3 门禁基线，§22.6 复核记录 | 历史，留在归档 |
| §20 W7 登录渐变 | 草稿第 5 节 |
| §21.1 原语的行为约定 | 规范 7.9 覆盖 |
| §21.2 W7 各页的改法 | 「有行操作的表格不设状态列」已写进草稿第 10 节；其余是当时的改法与数字，历史 |
| §22 视觉五问 | 规范 2.4、3.2、4.1、4.3 覆盖；项目取值在草稿第 10 节 |
| §23 操作反馈与防呆 | 规范第 10、11 章覆盖；项目文案在草稿第 7、8、9 节 |
| §24 W11 一屏布局 | 规范 6.2、8.2 覆盖；项目配方与例外在草稿第 6 节 |

四期增补从 §8 起数，没有 §1 至 §7。读的时候发现处置表没覆盖、而且别处没有的内容，补进 `DESIGN.md` 对应的小节，并在回执里列出。

**验收**：

- `DESIGN.md` 二十一节齐全，没有【待填】【待核】和「待核」（第 20 节除外）。
- 页面清单 18 行，等于 `ops/checks/routes.json` 里 `routes` 的条数。
- `AGENTS.md` 与 §1.1 的内容逐字一致。
- `docs/GLOSSARY.md` §8 与 `DESIGN.md` 第 1 节的页面族取值一致；第 4 行已改。
- 回执列出：token 差异清单、无法对应的项、无法归族的页面、第 18 节与第 21 节各补了什么。

## 2. 工作包乙 · 归档巡检记录并改引用

**事实**：

- `docs/DESIGN-AUDIT.md` 448 行，最后修改 2026-12-05。
- 当作现行依据引用它的地方：`README.md` 第 445 行；`docs/ACCEPTANCE.md` 第 110 行；`docs/DELIVERY.md` 第 25、75、161 行。（`docs/GLOSSARY.md` 第 4 行归甲。）
- 历史性引用（交付段、旧交底）：`docs/ACCEPTANCE.md` 第 51 行；`docs/DELIVERY.md` 第 251、304、305、338 行；`docs/plans/w10-system-overhaul.md` 第 249 行；`docs/plans/w10-w5-ui-onboarding-feedback.md` 第 14、21、158、167、211 行；`docs/plans/w10-w8-review-fixes.md` 第 312 行。
- `docs/archive/README.md` 有 18 行、19 处提到它；第 38 行的统计写「30 份 = … + 6 份 `docs/` 根历史快照 + …」；第 40 行「归档后 `docs/plans/` 只保留 `w10-*` 交底」已经过时（现在还有 `w11-*`、`w12-*`）。
- 代码注释里的引用：`web/src` 下 20 个文件 38 行，其中 `web/src/pages/logs.tsx` 的 3 行与 `web/src/lib/toast-policy.ts` 的 1 行归丙，乙改 18 个文件 34 行；`api/src` 两个文件、`api/tests` 一个文件各一行（都是延迟分位色，引的 §11）。
- `web/src/routes.ts` 第 139 行的说明字符串里还写着「页面类型「上手指引」」。
- 术语门禁的现行文档清单在 `ops/checks/terminology_audit.mjs` 第 577 至 589 行（`CURRENT_DOCS`），第 581 行是它。门禁对现行文档只查破折号，以及 W10 改名时废止的那两个旧称。
- `CONTRIBUTING.md` 的「改动约定」是第 72 至 78 行的一个列表。

**跨包的依赖**：乙移走文件以后，`web/scripts/check-ui-foundation.mjs` 第 2451 行会读不到文件，`frontend-contract-ui-foundation` 这道门禁失败。这一行归丙改（§3.3）。乙交工时如果门禁只红在这一处，是预期中的，写进回执，不要去改脚本。

**做法**：

1. 移动：`git mv docs/DESIGN-AUDIT.md docs/archive/DESIGN-AUDIT.md`。用 `git mv`，保住历史。
2. `docs/archive/README.md`：
   - 表格加一行。路径写 `docs/DESIGN-AUDIT.md` → `docs/archive/DESIGN-AUDIT.md`；「是什么」写设计巡检与按波次追加的界面规范记录，2026-11-18 至 2026-12-05；「为什么归档」写 W12 起规范在 `docs/UI-DESIGN-SPEC.md` 与根目录 `DESIGN.md`（ADR-052），本文件停止追加；「现行依据」写这两份文件。
   - 第 38 行的统计：30 份改成 31 份，「6 份 `docs/` 根历史快照」改成 7 份。
   - 那 18 行里的「现行依据」逐处改指 `DESIGN.md` 的对应节或规范条款；属于历史指向的，改成归档路径。
   - 第 40 行改成与现状一致。
3. 当作现行依据的引用，改指新位置：

   | 位置 | 改成 |
   |---|---|
   | `README.md` 第 445 行 | 换成三行：`docs/UI-DESIGN-SPEC.md`（界面规范，通用）、根目录 `DESIGN.md`（本项目的取值与例外）、根目录 `AGENTS.md`（八条红线）。巡检记录并进「历史」那几行 |
   | `docs/ACCEPTANCE.md` 第 110 行 | 「设计巡检」一行的依据改成根目录 `DESIGN.md` 与规范第 22 章；方式仍是人工核对 |
   | `docs/DELIVERY.md` 第 25 行 | 文档清单去掉 DESIGN-AUDIT，加上面三份；ADR 范围写到 ADR-052 |
   | `docs/DELIVERY.md` 第 75 行 | 「规范见…组件原语化整改」改成规范 0.3 第 2 条与 `DESIGN.md` 第 19 节 |
   | `docs/DELIVERY.md` 第 161 行 | 「表格与分页规范（DESIGN-AUDIT 四期）」改成规范 6.2、6.4、7.7、15.4 与 `DESIGN.md` 第 10 节 |

4. 历史性引用只改路径：把 `docs/DESIGN-AUDIT.md` 换成 `docs/archive/DESIGN-AUDIT.md`，别的一个字不动。裸写「DESIGN-AUDIT §20」这类叙述不改。
5. `ops/checks/terminology_audit.mjs` 的 `CURRENT_DOCS`：去掉 `docs/DESIGN-AUDIT.md`，加入 `DESIGN.md`、`AGENTS.md`、`docs/UI-DESIGN-SPEC.md`。然后跑 `node ops/checks/terminology_audit.mjs --strict`。如果规范文件让门禁失败，不要改规范，把报错写进回执。
6. 代码注释里的引用按主题改指。节号在三期、四期、增补里各从头数，所以要看注释说的是什么再对：

   | 注释说的内容 | 改指 |
   |---|---|
   | 延迟分位色（§11，含 `api/src`、`api/tests` 的三行） | `DESIGN.md` 第 13 节 |
   | 图标映射（§12） | `DESIGN.md` 第 4 节 |
   | 按权限显隐（§13） | 规范 7.10 |
   | 看板卡片（§8、§14） | `DESIGN.md` 第 11 节 |
   | 状态用哪一档语义色（`web/src/components/models/availability.ts` 第 232 行，引的是 §16 但内容说的是「已关闭」用警示色） | `DESIGN.md` 第 13 节 |
   | 上游密钥状态（§16） | `DESIGN.md` 第 14 节 |
   | 数字格式（§5） | `DESIGN.md` 第 12 节 |
   | 分页的定位红线（四期 §4） | 规范 15.4 |
   | 提示与错误文案（§4） | `DESIGN.md` 第 7 节或第 9 节 |
   | 表格的列设置、对齐、滚动、冻结分层（§2、§3、§9、§10） | 规范 6.2、6.4、7.7 与 `DESIGN.md` 第 10 节 |

   只改注释文字，不改代码。
7. `web/src/routes.ts` 第 139 行的说明字符串：「页面类型「上手指引」」改成「页面族「…」」，省略号处填甲在 `DESIGN.md` 第 1 节给 `/` 定的族（草稿的初判是内容页）。改完在 `web/` 下跑 `npm run routes:json` 重新生成 `ops/checks/routes.json`，两个文件一起交。这是维护者的裁定：「页面类型」并入「页面族」，只留一套名字（ADR-052 补充裁定第 3 条）。
8. `CONTRIBUTING.md`：在「改动约定」列表里，「路由与页面」那一条（第 76 行）后面加一条：「界面：改界面之前先读根目录 `DESIGN.md` 与 `docs/UI-DESIGN-SPEC.md`；红线在根目录 `AGENTS.md`；修了界面缺陷要归到条款，并留下一条会失败的检查。」

`docs/DECISIONS.md` 不用动：ADR-044 的注记和 ADR-052 已经写好。`docs/GLOSSARY.md` 归甲。

**验收**：

- `test ! -e docs/DESIGN-AUDIT.md && test -f docs/archive/DESIGN-AUDIT.md`
- `git log --follow --oneline -- docs/archive/DESIGN-AUDIT.md | head -3` 能看到归档前的提交。
- `git grep -n "DESIGN-AUDIT" -- README.md CONTRIBUTING.md docs ops/checks web/src web/scripts api/src api/tests` 的每一行，要么在 `docs/archive/` 里，要么写的是归档路径，要么在 `docs/DECISIONS.md` 里，要么是丙负责改的那几行（§3.3）。没有一行把 `docs/DESIGN-AUDIT.md` 当成现行文件。
- `git grep -n "页面类型" -- web/src web/scripts ops/checks` 零命中；`docs/GLOSSARY.md` 里只剩说明旧称并入的三处（第 5、98、195 行）。
- `node ops/checks/route-audit.mjs` 与 `node ops/checks/terminology_audit.mjs --strict` 都通过。
- 抽五个改过的代码注释，指向的节或条款确实存在。

## 3. 工作包丙 · 检查对应，两项改动

规范 19.4 有十九条门禁（G-01 至 G-19）。这一包把现有检查对上去，清掉只为检查而留的代码，补四条缺的检查，再改两处已裁定的行为。

**事实**：

- 门禁在四处手工维护。`ops/verify.ps1`：`Add-Gate` 登记在第 145 至 155 行，`$Plan` 在第 158 至 178 行，`$FastPlan` 在第 179 至 187 行。`ops/verify.sh`：函数 `gate_*` 在第 131 至 160 行，`PLAN` 在第 171 至 192 行，`FAST_PLAN` 在第 193 至 201 行。`.github/workflows/ci.yml`：第 138 至 143 行是三道前端检查那一步，第 207 至 211 行是路由与术语两步。`ops/README.md` 第 80 行起有一张门禁清单表。新增门禁这四处都要加。没有任何检查比对它们。
- 现状里已经有一处不一致：`web/scripts/check-dashboard-date-guard.mjs`（门禁名 `frontend-contract-dashboard-date`，W11 加的）只在 `ops/verify.sh` 里登记并进默认计划，`ops/verify.ps1`、CI、`ops/README.md` 的清单里都没有。
- 前端检查脚本在 `web/scripts/`：`check-ui-foundation.mjs`、`check-semantic-dirty.mjs`、`check-flow-search.mjs`、`check-bundle.mjs`、`check-dashboard-date-guard.mjs`。浏览器验收脚本在 `ops/checks/`（`responsive_matrix.mjs`、`interaction_audit.mjs`、`nightly_browser_audit.mjs`）与 `ops/checks/acceptance/`。
- 两处「代码只为检查而留」，上次体检查到、现在还在：
  - `candidateGroups`：定义在 `web/src/components/models/member-chip.ts` 第 114 行。`CandidateGroup`（第 106 行）与 `filterCandidateGroups`（第 132 行）也只被它和检查用到，生产代码一处没用。检查里是 `web/scripts/check-semantic-dirty.mjs` 第 1453 至 1476 行，以及第 1719、1720 行契约清单里的两个名字。
  - `clearNotifications`：定义在 `web/src/lib/notification-store.ts` 第 119 行，只有 `web/scripts/check-ui-foundation.mjs` 第 2875、2895 行两处调用（同一段去重测试的开头与结尾）。
- `web/src/lib` 下有 9 个文件、13 行反过来引用 `@/components`，其中 7 行是纯类型导入。维护者已定：只登记，不修。
- 提示：直接调用 `toast.error(` 55 行、`toast.warning(` 5 行，四类合计在 31 个文件里；直接从 `sonner` 导入的只有三处（`web/src/components/ui/sonner.tsx` 的 Toaster、`web/src/lib/notify.ts`，以及只导入类型的 `web/src/lib/toast-policy.ts`），页面都从 `@/lib/notify` 拿 `toast`。时长在 `web/src/lib/toast-policy.ts` 里强制为 3000 毫秒。断言在 `web/scripts/check-semantic-dirty.mjs`：第 324 至 344 行是策略断言（第 332、340、342 行钉住 3 秒），第 346 行起是接线断言（第 357 行要求 `web/src/components/ui/sonner.tsx` 里有 `duration: NOTIFY_DURATION_MS`）。没有别的测试碰这段。
- 图标：只有 `lucide-react` 一个库（57 个文件在用），没有自写 `<svg`，`web/src/index.css` 没有统一改 svg 线宽。没写线宽的约 108 处走库默认的 2；显式写 `strokeWidth={…}` 的 18 处：1.75 有 12 处，2 有 4 处，2.25 有 2 处。另有 `web/src/components/ui/icon-badge.tsx` 自己带默认线宽（第 45、51、62 行）。没有任何检查或测试断言线宽。
- 分页：`web/src/components/ui/pagination.tsx` 第 136 行的 `<nav>` 带 `relative`，但 `web/scripts` 与 `web/src` 里没有任何检查或测试钉住它。
- `web/scripts/check-bundle.mjs` 查的是包体与分块，不查演示数据。`web/src` 下现在没有夹具或演示数据（W10 起离线演示域已删）。

**做法**：

### 3.1 检查映射

在 `DESIGN.md` 第 20 节写一张表，每个 G 编号一行：现有落点（脚本与用例组名）、动作（保留、改写、新增、登记为等价做法或不适用）、存量基线在哪。下面是初判，对着脚本逐条核实后再写：

| 编号 | 初判 |
|---|---|
| G-01、G-02、G-03、G-05 | 应该在 `check-ui-foundation.mjs` 里，核实覆盖范围。G-01 按规范 0.4 收窄后的口径，只记存量数（视觉裸值 112 处），这一波不拦 |
| G-04 原生控件 | `check-ui-foundation.mjs` 的原语化断言，两类例外已在 `DESIGN.md` 登记。保留 |
| G-06 label 与禁用原因 | 可能只有一部分。核实 |
| G-07 四态容器 | 没有统一容器，各表用 `emptyDescription` 与 `emptyAction`，另有 `web/src/components/governance/panel.tsx` 的 `EmptyState`、`ErrorState`。登记为等价做法 |
| G-08 对比度 | `web/src/lib/design-tokens.test.ts`，走 `frontend-test` 门禁。保留 |
| G-09 数字格式 | `check-ui-foundation.mjs` 的数字格式断言。保留 |
| G-10 依赖方向 | 没有。新增，见 §3.4 |
| G-11 列对齐与冻结 | `check-ui-foundation.mjs` 的列元数据断言。保留 |
| G-12 页签条 | `check-ui-foundation.mjs`，W11 加的。保留 |
| G-13 定位祖先 | 没有。新增，见 §3.6 |
| G-14 响应式横向溢出 | `ops/checks/responsive_matrix.mjs`，浏览器脚本，不在 CI 门禁里。登记为「已有的浏览器脚本，部署后实测」 |
| G-15 截图对比 | `ops/checks/interaction_audit.mjs` 与 `nightly_browser_audit.mjs`，人工目视。登记为「已有的浏览器脚本，部署后实测」 |
| G-16 可访问性扫描 | 没有。登记为暂不适用，原因是不为此新增依赖 |
| G-17 演示数据不进构建 | 没有，也暂不新增。登记为暂不适用，原因写「W10 起没有演示数据，按规范 19.4 不添加从未拦下过问题的检查」（这一条是交底作者定的，见 §8） |
| G-18 术语与标点 | `ops/checks/terminology_audit.mjs`。保留 |
| G-19 图标 | 没有。新增，见 §3.5 |

### 3.2 清掉只为检查而留的代码

- `candidateGroups`：删掉 `member-chip.ts` 里的 `candidateGroups`、`filterCandidateGroups`、`CandidateGroup` 三个导出；删掉 `check-semantic-dirty.mjs` 第 1453 至 1476 行，以及第 1719、1720 行契约清单里的两个名字。随之不再使用的 import 一并清掉（`npm run typecheck` 与 `npm run lint` 会拦）。
- `clearNotifications`：删掉定义，删掉 `check-ui-foundation.mjs` 第 2875、2895 行的两处调用。删后如果第 2889 行的条数断言因为状态残留而失败，把断言改成按本次推送的条数比较，不要把函数加回来。
- 再用同样的方法扫一遍 `member-chip.ts` 与 `notification-store.ts` 的其它导出：`git grep -w <名字> -- web/src web/scripts`，只在检查脚本里出现的，函数与断言一起删。删之前确认生产代码确实没有用到。

### 3.3 给两道检查脚本写明对应条款，并把读巡检记录的那条改过来

- `web/scripts/check-ui-foundation.mjs` 第 2448 行那条检查：第 2451 行的读取路径改成 `../DESIGN.md`，第 2449 行的检查名与第 2455 行的标签改成指 `DESIGN.md` 第 12 节。断言的内容不动。
- 在 `web/scripts/check-ui-foundation.mjs` 与 `web/scripts/check-semantic-dirty.mjs` 的文件头各加一段注释：本脚本覆盖规范哪几个 G 编号与条款（按 §3.1 核实后的结果写）。这是规范 19.4 的要求，不改任何断言。
- 这两个脚本里指向巡检记录的标签与注释一并改指：`check-ui-foundation.mjs` 第 664、2455 行；`check-semantic-dirty.mjs` 第 312、929 行。对照表见 §2 第 6 步。`check-ui-foundation.mjs` 第 2471 行起读词表的那条不用动。

上次体检查到这两道脚本合计 471 处是对源码字符串的断言。这一波不要求改它们，只是不再新增（规范 19.4）。

### 3.4 新增 G-10 依赖方向检查

- 新建 `web/scripts/check-dependency-direction.mjs`：扫描 `web/src` 下的 `.ts`、`.tsx`（不含测试文件）的 import 语句，按 `DESIGN.md` 第 16 节登记的目录分层（原语 `components/ui`，业务组件 `components/` 的其它子目录，页面 `pages`，数据与工具 `lib`）。规则照规范 18.4：原语层不得引用业务组件与页面；`lib` 不得引用 `components` 与 `pages`，`import type` 也算。
- 现存 13 行反向引用写进脚本里的允许清单（文件加被引用模块），清单内的只提示，清单外的新增即失败。这 13 行这一波不动。
- 登记门禁 `frontend-contract-dependency-direction`：`ops/verify.ps1` 加一行 `Add-Gate` 并进 `$Plan`；`ops/verify.sh` 加一个 `gate_*` 函数并进 `PLAN`；CI 在第 138 至 143 行那一步里加一行；`ops/README.md` 的门禁清单加一行。

### 3.5 新增 G-19 图标检查

加进 `web/scripts/check-ui-foundation.mjs`，两条：全项目图标只从 `lucide-react` 导入（其它图标库的包名一个都不许出现）；`web/src` 里没有自写 `<svg`。「页面直接从库挑图标、不经映射表」这一条存量 57 个文件，只在 `DESIGN.md` 第 20 节记下存量数，这一波不强制。

### 3.6 新增 G-13 分页定位祖先检查

加进 `web/scripts/check-ui-foundation.mjs`：从 `web/src/components/ui/pagination.tsx` 里取出 `<nav` 元素，断言它的 `className` 含 `relative`。这是结构检查，不做源码整行匹配（规范 19.4）。

### 3.7 错误类与警示类提示改为 8 秒（ADR-052）

- `web/src/lib/toast-policy.ts`：新增 `NOTIFY_ERROR_DURATION_MS = 8000`；`withToastDefaults` 加一个参数区分，错误类与警示类用 8000，其余仍用 `NOTIFY_DURATION_MS`；关闭按钮不变。头注释一并改正：第 2 行「所有 toast 3 秒自动消失」改成按类型写；第 4 行「DESIGN-AUDIT 四期 §4」改指 `DESIGN.md` 第 7 节；第 5 至 6 行「需要持续可见的反馈由 lib/notification-store 的历史承担（每条 toast 都会记一条）」与 ADR-044 不符，删掉。
- `web/src/lib/notify.ts`：`toast.error` 与 `toast.warning` 走 8000；`toast.success`、`toast.info` 与不带类型的调用仍是 3000。调用点不用改。头注释第 2 行的「3s」一并改。
- `web/src/components/ui/sonner.tsx`：头注释第 12 行的「3s」一并改；`toastOptions` 里的 `duration: NOTIFY_DURATION_MS` 不动。
- `web/scripts/check-semantic-dirty.mjs`：第 324 行的检查名去掉「统一 3s」；第 332 行的文案改成常规时长；新增断言：错误类与警示类是 8000，调用方给的长一点或短一点都被覆盖，其余仍是 3000，关闭按钮常驻；再对 `notify.ts` 加一条源码断言，要求 `error` 与 `warning` 两个分支带上区分参数。第 340、342、357 行不用动。

### 3.8 图标线宽统一到 2（ADR-052）

规范 7.11 要求全站一个线宽，规范默认是 2。本项目取 2：没写线宽的约 108 处本来就是 2，只需删掉显式写法，不用登记偏离。

- 删掉散落的 `strokeWidth={…}`，连同 `web/src/components/ui/icon-badge.tsx` 里的默认值与属性定义（第 45、51、62 行），全站只走库的默认值。位置：`web/src/components/ui/icon-badge.tsx`、`ui/alert.tsx`、`ui/spinner.tsx`、`ui/async-combobox.tsx`（三处）、`components/governance/panel.tsx`（两处）、`components/layout/sidebar.tsx`、`components/layout/notification-center.tsx`、`components/stat-card.tsx`、`components/time-range-picker/time-range-picker.tsx`（两处）、`components/upstreams/status-panel.tsx`（两处，现在是 2.25）、`pages/logs.tsx`、`pages/ops_settings.tsx`、`pages/settings.tsx`（两处）。
- 原来 1.75 的地方会略变粗，`status-panel.tsx` 的 2.25 会略变细。改完在浏览器里看一眼；确实需要例外的，写进回执的「待裁定」，不要自己开例外。
- `web/src/pages/logs.tsx` 第 173、592、621 行注释里的 `DESIGN-AUDIT` 指向也归你改（对照表见 §2 第 6 步）。

### 3.9 新增门禁清单一致性检查

- 新建 `ops/checks/gate_list_consistency.mjs`：从 `ops/verify.ps1`、`ops/verify.sh`、`.github/workflows/ci.yml` 三处各自取出**命令里**引用到的检查脚本，按脚本文件名比对（三处的路径写法不同，不能按原样比），三处不一致就失败。
- 只看命令行：`Add-Gate` 的参数、`gate_*()` 的函数体、CI 的 `run:`。注释里出现的路径不算（`ops/verify.sh` 第 138 行、CI 第 26、53、157、462 至 464 行的注释都提到了不在默认门禁里的脚本）。
- 现状里本来就不一致的写进脚本里的「已知差异」清单并注明原因。2026-12-06 用脚本比过，去掉注释以后只剩两条：`ops/checks/nightly_browser_audit.mjs` 只在 CI 的夜间任务里（第 514 行）；`web/scripts/check-dashboard-date-guard.mjs` 只在 `ops/verify.sh` 里。你自己再比一遍，结果不同以你的为准并写进回执。
- 清单外的新增差异才失败。不要自己去改三处清单增删别的门禁：看板日期那道检查要不要进 CI 与 `ops/verify.ps1`，由维护者定，写进回执的「待裁定」。
- 登记门禁 `repo-gate-list-consistency`：三处与 `ops/README.md` 都加，做法同 §3.4。

`ops/README.md` 门禁清单里 `frontend-contract-ui-foundation` 那一行写着「145 条」，你加了断言以后条数会变，改成实际条数。

**验收**：

- `DESIGN.md` 第 20 节有十九行，每个 G 编号一行。
- `cd web && node scripts/check-ui-foundation.mjs && node scripts/check-semantic-dirty.mjs && node scripts/check-dependency-direction.mjs`、`node ops/checks/gate_list_consistency.mjs`、`npm run typecheck`、`npm run lint`、`npm test` 全部通过。
- `git grep -n` 两个新门禁的名字，在 `ops/verify.ps1`、`ops/verify.sh`、`.github/workflows/ci.yml`、`ops/README.md` 四个文件里都能找到。
- `git grep -w -n -e candidateGroups -e filterCandidateGroups -e CandidateGroup -e clearNotifications -- web/src web/scripts` 零命中。
- `web/src/components/ui/pagination.tsx` 里把 `relative` 临时去掉时检查失败，加回来通过。
- 提示时长：策略断言覆盖错误类与警示类 8000、其余 3000、关闭按钮常驻；浏览器里触发一次失败提示，8 秒内不消失，成功提示 3 秒消失。
- 图标：`git grep -n "strokeWidth" -- web/src` 零命中；浏览器里在 12、14、16、20、24 五个尺寸下各抽一个图标，计算样式的 `stroke-width` 都是 2。

## 4. 以后的交底怎么写，审计多久做一次

从这一波起，涉及界面的交底只描述「做什么」，规则一律引用规范条款编号（规范 23.7）。交底里要写明四样：涉及的页面族（规范 6.3）、引用的条款编号、四态证据的要求（规范 23.3）、要过的门禁编号（规范 19.4）。某一波的裁定要长期有效的，同一波里写进 `DESIGN.md`，不要只留在交底里。

审计节奏（规范 22.7，ADR-052 补充裁定第 7 条）：每一波收尾，审查者对这一波改到的页面按规范第 22 章过一遍；全站全量审计放在下一次大改版之前做一次。

`docs/DESIGN-AUDIT.md` 不再追加（ADR-052）。现状与规范对齐的工作不在这一波，另立一波规划。

## 5. 文件归属

| 归属 | 文件 |
|---|---|
| 甲 | 新建根目录 `DESIGN.md`、`AGENTS.md`；删除 `docs/plans/w12-design-md-draft.md`；`docs/GLOSSARY.md` |
| 乙 | `docs/DESIGN-AUDIT.md`（移走）；`docs/archive/README.md`；`README.md`；`CONTRIBUTING.md`；`docs/ACCEPTANCE.md`；`docs/DELIVERY.md`；`docs/plans/w10-*.md`（只改路径）；`ops/checks/terminology_audit.mjs`；`web/src/routes.ts`（只改第 139 行的说明字符串）与 `ops/checks/routes.json`（重新生成）；`web/src` 里指向巡检记录的代码注释（`web/src/pages/logs.tsx`、`web/src/lib/toast-policy.ts` 除外）；`api/src`、`api/tests` 里的三行注释 |
| 丙 | `web/scripts/check-ui-foundation.mjs`、`check-semantic-dirty.mjs`、新建 `check-dependency-direction.mjs`；新建 `ops/checks/gate_list_consistency.mjs`；`ops/verify.ps1`、`ops/verify.sh`、`.github/workflows/ci.yml`、`ops/README.md`；`web/src/lib/toast-policy.ts`、`web/src/lib/notify.ts`、`web/src/components/ui/sonner.tsx`、`web/src/components/models/member-chip.ts`、`web/src/lib/notification-store.ts`、§3.8 列出的图标文件（含 `web/src/pages/logs.tsx`）；`DESIGN.md` 第 20 节（甲做完之后，只填这一节） |

乙不碰 `web/scripts/`：那两个检查脚本里的指向由丙在 §3.3 一并改。`web/src/pages/logs.tsx` 丙要改图标线宽，它在 `web/src` 里的三处注释也归丙，免得两边同时改一个文件。

## 6. 整波验收

1. `ops/verify.ps1` 全量通过；三处门禁清单一致（由新增的一致性检查保证）。
2. 甲、乙、丙各自的验收项都过。
3. `git status` 里没有草稿文件，没有 `docs/DESIGN-AUDIT.md`。
4. 三份回执里的「待裁定」汇总成一份，交维护者。

## 7. 维护者已定的口径（2026-12-06）

这些原先是我按判断写的，维护者已逐条裁定，照着做，不再改动：

1. 这一波只登记、不对齐。现状与规范不一致的地方（卡片带浅阴影、按钮的尺寸与变体、行内图标用 14、没有统一的四态容器与 `IconButton`、视觉裸值 112 处等）登记在 `DESIGN.md`，另立一波规划对齐。
2. 图标线宽统一到 2，即规范默认值；行内图标用 14 登记为例外。
3. `toast.error` 与 `toast.warning` 都算错误类，8 秒。
4. 用词：**撤销**指把没保存的改动改回已保存的值，不再用「恢复」表达；把已经执行的操作退回去叫**撤回**，本项目不提供。界面上现有的「恢复」「恢复全部」这一波不动，是下一波要统一的用词。
5. 「页面类型」并入「页面族」，只留一套名字。
6. 规范里「禁止裸值」只管视觉数值（规范 0.4）。
7. 新词进项目词表（已由 Lead 写进 `docs/GLOSSARY.md` §1.6）。
8. 门禁清单加一致性检查。
9. `lib` 反向引用界面组件的 13 行只登记、不修；上次代码结构体检发现的清理项推迟，先把规范整理好。
10. G-07 登记等价做法；G-14、G-15 登记为已有的浏览器脚本、部署后实测；G-16 暂不做，不新增依赖。
11. 对人只要求三件事（开工前读 `DESIGN.md`、修缺陷留检查、评审引用条款编号）；说明文件只用 `AGENTS.md`，不建 `CLAUDE.md`。
12. 审计节奏见 §4。
13. 规范的出处就是本仓库的 `docs/UI-DESIGN-SPEC.md`。v2.0 已定稿，2026-12-06 升到 v2.1（ADR-052 补充裁定第 8 条）：补了页面规划与布局的细则（6.6 至 6.8、14.4、20.10），清理了几处过时的写法。设计登记写「采用 v2.1」。v2.1 新增的默认值这一波同样只登记、不对齐，也不用逐条对照本项目，差异留给对齐那一波核。
14. 四条例外的「到期复查」都写不设；历史交底里的旧引用只改路径；`DESIGN.md` 的节名照草稿。

## 8. 交底作者自己定的两处，维护者可以否决

1. **G-17（演示数据不进构建）登记为暂不适用，不新增检查。** 依据是规范 19.4「不添加从未拦下过问题的检查」，而 W10 起没有演示数据。要加的话，做法是在构建产物里搜夹具专有字面量。
2. **看板日期上限那道检查（`frontend-contract-dashboard-date`）这一波不动，列为待裁定。** 它现在只在 `ops/verify.sh` 的默认计划里，CI 与 `ops/verify.ps1` 都没有，所以 Windows 本地和 CI 都不会跑它。要不要补进另外几处，由维护者定。
