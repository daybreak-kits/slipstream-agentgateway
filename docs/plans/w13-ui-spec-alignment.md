# W13 实施交底：按界面规范对齐管理台页面

决策见 `docs/DECISIONS.md` 的 ADR-053，需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，实施票是 `.scratch/system-overhaul/issues/` 里的 90 至 104；另有补充票 105 至 109（第 14 节）。本文件只写做法、文件归属与验收步骤。规则本身在 `docs/UI-DESIGN-SPEC.md`（下面叫「规范」）和根目录 `DESIGN.md`（下面叫「设计登记」）里，这里只引用条款编号。

行号与数量是 2026-12-06 在 `main` 的 `0854657` 上核对的，之后会漂移。对不上时按函数名、组件名、类名搜，并在回执里写明。

## 0. 每张票开工前都要读的

### 0.1 读取顺序与这一波的口径

1. 先读根目录 `AGENTS.md`，再读 `DESIGN.md`，再读规范里这一票用到的章节（规范 0.1）。开工时在回执第一行写一句「这一票让用户做完哪件事」（规范 23.1）。
2. 这一波的口径是 ADR-053 的处置原则：规范里的规则一律照做，默认值取规范的值。
3. 下面五条是维护者定了要登记的项目取值（ADR-053 第二轮 1 至 6 里的五条；原第 1 条列数已经写进规范 6.7，按规范做），照登记的做，不要顺手「对齐」掉：筛选放上方工具条；看板的时间范围留在页头右侧；上游渠道的列表与详情不改成分栏；保存按钮的文案不变；四态容器不另建。
4. 五条之外，你觉得某处不该照规范做的：停下来，在回执里按「现象、根因、建议、会影响哪些页面、用什么检查保证」写清楚（规范 23.6），等维护者定。例外登记归维护者裁定（规范 0.5、23.5），不要自己写。

### 0.2 票的顺序

| 票 | 做什么 | 等谁 |
|---|---|---|
| 90 | 地基 | 无 |
| 91 | 视觉取值与原语（样板） | 90 |
| 92 | 列表页公共件与上游渠道列表 | 91，另加样板经维护者过目 |
| 93 | 列表页：模型管理、连接密钥 | 92 |
| 94 | 列表页：用户管理、审计日志 | 92 |
| 95 | 表单页：保存位置、必填、密码切换 | 91、93、94 |
| 96 | 外壳与导航 | 91，另加样板经维护者过目；命令面板的「动作」一组要等 92、93、94 |
| 97 | 反馈与确认 | 95、96（96 和它都会改 `web/src/pages/settings.tsx`） |
| 98 | 看板环比：后端 | 90 |
| 99 | 看板环比：前端 | 91、98 |
| 100 | 模型试验输入框 | 91，另加样板经维护者过目 |
| 101 | 日志结果分类：后端 | 90 |
| 102 | 日志结果分类：前端与日志页列表对齐 | 92、101 |
| 103 | 筛选项命中数量 | 93、94、97、98、102 |
| 104 | 收尾 | 90 至 103 全部 |
| 105 | 摘掉 W12 留下的集成工作树（补充票） | 无 |
| 106 | 看板冷首开实测（补充票） | 98、99 |
| 107 | 结构体检复盘：后端（补充票） | 104 |
| 108 | 结构体检复盘：前端（补充票） | 104 |
| 109 | 结构体检复盘：测试与适配器（补充票） | 104 |

三条线可以并行，每条线内部按箭头的顺序做：

- 列表线：92 → 93 → 94 → 102
- 后端线：101 → 98（90 做完就能开始，不用等 91）
- 页面线：96 → 100 → 95 → 97 → 99 → 103（95 要等列表线的 93、94 做完；97 排在 96 之后；99 要等后端线的 98；103 要等列表线的 102 做完，并且排在 97 之后，因为它和 97 会改同一批列表页文件）

票 91 做完后是一个检查点：它的回执带两个样板页的改前改后截图，维护者过目认可后才放行 92、95、96、99、100（ADR-053 第一轮 6）。等的过程中后端线照常做。

补充票 105 至 109 不在对齐范围里，做法在第 14 节：105 随时能做；106 等 98、99；107 至 109 三张只读、可以并行，都等 104。

### 0.3 文件归属

同一时间在做的票不许改同一个文件。下表是每张票可以动的范围，范围外的要改就在回执里提，不要直接改。

| 票 | 可以动的文件 |
|---|---|
| 90 | `.gitattributes`（新建）；`ops/verify.ps1`；`web/src/page-modules.ts`、`web/src/route-preload.ts`、`web/src/route-preload.test.ts`（从 `web/src/lib/` 移过来）；`web/src/app.tsx`、`web/src/main.tsx` 的引用路径；`web/scripts/check-dependency-direction.mjs`；`web/scripts/check-ui-foundation.mjs` 里加 G-01 至 G-03 三节与一条尺寸混排的棘轮检查；G-01 的基线文件；`.github/workflows/ci.yml`；`ops/checks/gate_list_consistency.mjs`；`ops/README.md`；`docs/GLOSSARY.md` 的「运营设置」一行；`DESIGN.md` 第 16、20 节 |
| 91 | `web/src/index.css`；`web/src/components/ui/**`；`web/src/components/playground/params-panel.tsx`、`web/src/components/settings/tile.tsx`、`web/src/pages/login.tsx`、`web/src/pages/settings.tsx` 里只是去掉 `min-h-[60px]` 与 `shadow-card` 的那几行；全仓库里 `variant="outline"`、`size="dense"`、`size="icon"` 的机械改名；盯着旧类名的测试与检查（第 2 节列了清单）；`web/src/lib/design-tokens.test.ts`、`notify.ts`、`notify.test.ts`；`DESIGN.md` 第 2、4、21 节 |
| 92 | `web/src/components/data-table.tsx`；`web/src/lib/table-columns.ts`；`web/src/lib/use-page-tab.ts`；新建的列表公共件（筛选标签、URL 状态）；`web/src/pages/upstreams.tsx`；`web/src/pages/list-pages-layout.test.ts`；新建公共件的单测 |
| 93 | `web/src/pages/models.tsx`、`web/src/pages/client_keys.tsx`；`web/src/components/models/public-models-tab.tsx`、`upstream-models-tab.tsx`、`table.tsx`；`web/src/components/keys/**` 的列表部分；`web/src/components/models/models-tabs-layout.test.ts` |
| 94 | `web/src/pages/users.tsx`、`roles.tsx`、`audits.tsx`、`audits-filters.ts`；`web/src/components/users/users-panel.tsx`；`web/src/components/roles/**` 的列表部分；`web/src/components/audits/**` |
| 95 | `web/src/pages/upstream_detail.tsx`、`gateway-policies.tsx`；`web/src/components/upstreams/model-probe-view.tsx`、`keys-panel.tsx`；`web/src/components/models/public-model-page.tsx`、`upstream-model-drawer.tsx`；`web/src/components/users/change-password-dialog.tsx`、`edit-user-dialog.tsx`、`users-panel.tsx` 的新建用户对话框；`web/src/components/roles/role-drawer.tsx`；`web/src/components/ui/field.tsx`、`dirty-field.tsx` |
| 96 | `web/src/components/layout/**`；`web/src/components/global-search.tsx`；`web/src/pages/ops_settings.tsx`、`settings.tsx`、`quick-start.tsx`；外壳的测试；`ops/checks/responsive_matrix.mjs` 里写着侧栏宽的说明文字 |
| 97 | `web/src/components/ui/confirm-dialog.tsx`、`dirty-field.tsx`；`web/src/lib/icons.ts`；确认入口所在的页面与组件（第 5 节列了）；盯旧文案的检查与验收脚本 |
| 98 | `api/src/l06_api/routers_reports.py`、`report_schemas.py`；`api/src/l05_service/aggregates.py`、`report_cache.py`；报表的测试；契约生成物 |
| 99 | `web/src/components/dashboard/**`；`web/src/components/stat-card.tsx`；`web/src/pages/dashboard.tsx` |
| 100 | `web/src/components/playground/composer.tsx`、`message-list.tsx`；`web/src/pages/playground.tsx`；它们的测试 |
| 101 | `api/alembic/versions/0012_*.py`（新建）；`api/src/l04_repo/orm.py`；`api/src/l05_service/log_result.py`（新建）、`usage_ingest.py`、`log_query.py`、`log_search.py`；`api/src/l06_api/list_models.py`、`routers_ops.py`；`api/scripts/backfill_log_result_kind.py`（新建）；日志的测试；契约生成物；`docs/DELIVERY.md` |
| 102 | `web/src/pages/logs.tsx`；`web/src/components/logs/**`；`web/src/components/ui/select.tsx`（加分组）；它们的测试；`web/scripts/check-ui-foundation.mjs` 里盯「无状态」的那一条断言 |
| 103 | `api/src/**` 里各列表接口所在的路由与服务；`web/src/lib/control-plane/operations/**`；各列表页与它的筛选控件；契约生成物 |
| 104 | `DESIGN.md`；`docs/GLOSSARY.md`；`ops/README.md`；`ops/checks/responsive_matrix.mjs`；各处残留的清理；基线文件 |
| 105 | 不改仓库里的文件；只动仓库旁边的 `w12-integration` 工作树 |
| 106 | 不改仓库里的文件 |
| 107 | 不改仓库里的文件 |
| 108 | 不改仓库里的文件 |
| 109 | 不改仓库里的文件 |

三处要留意的共用文件：

- `web/scripts/check-ui-foundation.mjs`：90、91 先后改；之后同一时间只允许一张票往里加断言。97 与 102 撞上时，后合并的先等前一个合并。
- `DESIGN.md`：90 改第 16、20 节，91 改第 2、4、21 节，其余各节统一在 104 改。中间的票在回执里写「设计登记要改什么」。
- 契约生成物（`web/src/generated/contract.ts`、`docs/api-contract.md`）：同一时间只有一张票改。会改它的三张票按依赖串行：101 → 98 → 103（103 在页面线上，但要等 98 与 101 做完）。

### 0.4 每张票共同的要求

- **做法同 W12**：在单独的集成工作树与集成分支上做，每张票做完合回集成分支；`main` 不直接改。
- **并行怎么做**（主会话定的，维护者可否决）：票 90 开工时从 `main` 开集成分支 `w13/ui-spec-alignment` 和它的工作树（放在仓库旁边，照 W12 的 `w12-integration` 的样子），分支名与路径写进回执；之后的票都基于集成分支最新的提交。三条线并行时每条线各用一个工作树，做完按 0.2 的顺序合回集成分支，冲突由后合的解，解完跑一遍全量门禁。0.3 的归属表管的是「同时在做」的票，有先后依赖的票改同一个文件不算冲突。
- **行尾**：本机 `core.autocrlf=true`，票 90 做完之前不要手工统一行尾。`git status` 可能报一批其实没改的文件，看真实改动用 `git diff --numstat`。
- **检查跟着实现走**：改了实现，只为旧实现存在的测试、检查脚本、基线条目一并改掉或删掉（规范 0.3 第 7 条、19.4）。对源码字符串做断言的检查，能用渲染后的行为或结构替代的就替换掉。
- **留下会失败的检查**：修一处界面缺陷，留一条缺陷再现时会失败的检查（`AGENTS.md` 交付说明那一条）。新检查都要做负向自证：引入违规后失败、撤销后通过，过程写进回执。
- **后端**：只跑 `ruff check`，不跑 `ruff format`（仓库本身不是格式化干净的，整体重排会让差异看不清）。
- **改到的页面顺手做完四件事**，让这一波收敛：表示状态的 `<Badge>` 换成票 91 新建的 `StatusBadge`；手写的「保存中…」加禁用换成 `Button` 的 `loading`；把 `[var(--…)]` 和视觉裸值换成 token 的类名，并下调 G-01 基线里对应文件的数；错误与警示类提示带上「重试」或「查看详情」（规范 10.2），页面里已经有就地错误的去掉重复的提示，两个动作都给不了的在回执里列出来，不要硬凑。
- **不碰的东西**：3700、3600、8000 上的实例；`api/.data_store/`；`web/dist`（构建输出到临时目录）；`ops/experiments/ag-lab/.env.e15`；Windows 上不装任何东西（免安装版也算）；不新增依赖，可以移除。
- **交付说明**（`AGENTS.md` 最后一条）：写明所属页面族、用到的 token 与组件、四态证据；没验证的写「没验证」。

### 0.5 截图怎么做

1. 用隔离站点起一个自己的实例，不连用户的实例：`ops/checks/lib/isolated-site.mjs` 的 `createIsolatedSite`（临时 SQLite，自己声明 API 与网页端口，端口不要用 3700、3600、8000）。它托管的是 `webRoot/dist`，所以把站点构建到临时目录 `<临时目录>/dist`，再把 `webRoot` 指到 `<临时目录>`，这样不会覆盖仓库里的 `web/dist`。写法照 `ops/checks/acceptance/w7_key_copy.mjs`。
2. 浏览器用仓库里已有的 `playwright-core`，`channel: "msedge"`（系统自带，不用装）。
3. 视口 1440×900，浅色与深色各一张；同一页面、同一数据、同一尺寸截改前与改后。改前图在动代码之前截。
4. 截图放在 `.scratch/system-overhaul/evidence/w13/<票号>/`（这个目录不入库），回执里写相对路径。
5. 起不来隔离站点、或者造不出需要的数据：在回执里写「没验证」并说明卡在哪一步，不要改成连用户的实例。

### 0.6 回执怎么写

回执追加在票的文件末尾，标题「回执（日期）」，依次写：

1. 这一票让用户做完哪件事。
2. 做了什么（按提交列）。
3. 验证了什么：命令与结果。类型检查、lint、单元测试、前端静态检查、全量门禁都要跑并写结果。
4. 截图路径。
5. 负向自证的过程。
6. 与交底不同的地方、待维护者定的事、设计登记要改什么。
7. 没验证的，明写「没验证」。

## 1. 票 90：地基

这一票让后面的票能在干净的行尾与正确的依赖方向上开工。

1. **行尾**。新建 `.gitattributes`，两行：`* text=auto eol=lf` 与 `*.ps1 text eol=crlf`（ADR-053 第一轮「按推荐落定的做法」）。
2. **补 BOM**。`ops/verify.ps1` 开头补回 UTF-8 BOM（`EF BB BF`），文件保持 CRLF。验证：Windows PowerShell 5.1 直接跑 `ops/verify.ps1` 不再出解析错误。
3. **一次性规范化**。`git add --renormalize .` 之后看 `git diff --cached --stat`。入库内容会变的只应是入库时本身就带 CRLF 的四个文本文件：`ops/verify.ps1`、`api/alembic/versions/0004_report_window_indexes.py`、`api/src/l05_service/aggregates.py`、`api/tests/contract/fixtures/ag_1_7_full_config.yaml`。`ops/experiments/ag-lab/evidence/mock.jsonl`（11 MB）被 git 当作非文本，不该变；它变了，或者出现别的大文件差异，停下来在回执里报告。规范化后这几个文件在工作区里可能还是 CRLF，用 `git ls-files --eol` 核对，`w/crlf` 只应留在 `.ps1` 上。
4. **验收行尾**。提交以后把集成分支克隆到一个临时目录（放在 `.scratch/system-overhaul/evidence/` 下），用 `cmd /c mklink /J` 把 `web/node_modules` 与 `api/.venv` 联接到主工作区的那两份，`TEMP`、`TMP` 指到克隆目录里的 `.scratch/tmp`，跑 `npx vitest run src/pages/list-pages-layout.test.ts` 与整个前端单测。全新检出是 LF，必须全过。删克隆目录之前先对两个联接各做一次 `os.rmdir`，再删目录。
5. **路由层移出 `lib`**。`git mv web/src/lib/page-modules.ts web/src/page-modules.ts`；`web/src/lib/route-preload.ts` 和它的测试是同一层（路由预取），一并移到 `web/src/` 根目录（ADR-053 主会话更正 16）。改引用：`web/src/app.tsx:9`、`web/src/main.tsx:8`，以及移走文件自己的相对引用。
6. **依赖检查的允许清单**。`web/scripts/check-dependency-direction.mjs` 的 `ALLOWED` 里删掉 15 行 `src/lib/page-modules.ts|@/pages/…`（50 至 64 行），回到 13 行；49 行的行内注释，以及文件头里说「这一波只登记，是否移出 `lib` 由维护者定」的那两处注释，一并删掉或改成已经移出。设计登记第 16 节的目录映射加一行「路由层：`web/src/` 根目录的 `routes.ts`、`page-modules.ts`、`route-preload.ts`」，第 20 节 G-10 那一行的存量数同步。
7. **三条扫类名的检查**（ADR-053 第一轮；规范 19.4 的 G-01、G-02、G-03），加在 `web/scripts/check-ui-foundation.mjs` 里，不新增依赖：
   - G-01 视觉裸值：按规范 0.4 的口径扫 `#色值`、`[Npx]`、`[Nrem]`、`[Nms]`、`duration-[…]`、不带 token 的 `z-[…]` 与 `shadow-[…]`；`[var(--…)]`、栅格模板、选择器变体三类不算。按文件记存量基线，基线文件放 `ops/checks/` 下，照 `terminology_baseline.json` 的样子命名 `ui_bare_values_baseline.json`；只许减，不许增。`web/src/index.css` 与登录页的品牌配色除外（设计登记第 5 节登记过）。
   - G-02：`transition-all`、动画 `width`、`height`、`top`、`left`、`margin`、`animate-bounce`、`hover:scale-*`。现在有 2 处存量：`web/src/components/layout/sidebar.tsx:60` 与 `web/src/components/upstreams/model-probe-view.tsx`（约 71 行），在检查里登记并由票 96、95 清掉。
   - G-03：`bg-clip-text`、发光与彩色阴影、普通卡片的 `backdrop-blur`。现在只有 `web/src/pages/login.tsx` 一处 `backdrop-blur`，登录页是登记了品牌方向的页面（规范 2.6），按文件豁免。
   - 尺寸混排的棘轮检查（不占 G 编号，守的是规范 4.2「同一区域同一档高度」）：同一文件里，标了最小一档尺寸的按钮（`size="sm"`）前后 10 行内出现输入类控件（组件名含 `Input`、`Textarea`、`Select`、`Combobox`、`Picker` 的那些）算一处；记基线，只许减不许增。只盯 `sm`，`size="dense"` 票 91 改完就不存在了。按这个口径现在是 5 处，以加检查当天实际跑出来的数为准。
   设计登记第 20 节 G-01 至 G-03 三行改成实际落点。
8. **看板日期检查进门禁**。`web/scripts/check-dashboard-date-guard.mjs` 补进 `ops/verify.ps1` 的 `Add-Gate` 与默认计划、`.github/workflows/ci.yml` 的前端任务；`ops/checks/gate_list_consistency.mjs` 的已知差异里去掉这一条；`ops/README.md` 的门禁清单同步。门禁清单一致性检查要过。
9. **词表**。`docs/GLOSSARY.md` 里「运营设置」的分区数照代码改成四个（连接地址、系统参数、汇率、系统状态）。写着三个分区的有三处（197 行「运营设置 3 个二级分区」、205 行系统那一组的分区清单、211 行「运营设置（三分区）」），都改；只改这几处的意思，不挪动别的行（术语门禁对词表前部有按行号的豁免）。
10. **验收**：Windows 版全量门禁（`ops/verify.ps1`）全过；三条新检查与尺寸混排的棘轮检查各做一次负向自证；依赖方向检查在 `lib` 下新增一条反向引用时会失败。

## 2. 票 91：视觉取值与原语（样板）

这一票让全站的视觉取值与原语一次对齐到规范，改动是全局的；两个样板页（上游渠道列表、上游详情）用截图给维护者看效果。

### 2.1 视觉取值（只改 `web/src/index.css` 与少量引用处）

| 改什么 | 改成什么 | 规范 |
|---|---|---|
| `--bg` | `#f8fafc` / `#0b0f19` | 2.2 |
| `--surface-2` | `#f1f5f9` / `#1a2233` | 2.2 |
| `--row-hover` | `#f1f5f9` / `#1f2937`（保持不透明，冻结列要用） | 2.2 |
| `--border` | `rgb(15 23 42 / 0.10)` / `rgb(148 163 184 / 0.16)` | 2.2 |
| `--border-strong` | `rgb(15 23 42 / 0.20)` / `rgb(148 163 184 / 0.30)` | 2.2 |
| `--text-title` 与 `--text-body` | 两个都用 `#0f172a` / `#f1f5f9`（规范只有一个正文色） | 2.2 |
| `--text-muted` | `#475569` / `#94a3b8` | 2.2 |
| `--text-faint` | 浅色保持 `#667085`（规范第 25 章第六轮更正后的推荐值），深色 `#8b98ab` | 2.2、2.4 |
| `--primary-on` | `#ffffff` / `#0b0f19` | 2.2 |
| `--success-soft` 等五个浅底 | 浅色 `#dcfce7`、`#fef3c7`、`#fee2e2`、`#dbeafe`、`#f1f5f9`；深色 `#052e16`、`#451a03`、`#450a0a`、`#172554`、`#1e293b`（实色，不再用同色 14% 透明） | 2.3 |
| `--success-text` 等五个深色文字 | `#86efac`、`#fcd34d`、`#fca5a5`、`#93c5fd`、`#94a3b8`（浅色的五个文字色已经与规范一致） | 2.3 |
| `--success` 等五个图标用色 | 浅色改成与文字同值：`#15803d`、`#b45309`、`#b91c1c`、`#1d4ed8`、`#475569`；深色 `#4ade80`、`#facc15`、`#f87171`、`#60a5fa`、`#94a3b8` | 2.3 |
| `--neutral-text` | 浅色 `#475569` | 2.3 |
| `--text-h1` | 24 / 32 | 3.2 |
| `--text-2xs` | 12 / 16（类名保留；设计登记第 2 节的映射表写明它就是规范的 `text-xs`） | 3.2 |
| `body` 的行高 | 22px | 3.2 |
| Tailwind `text-sm`（14 号，控制台正文）的行高 | 22px，在 `@theme` 里补 `--text-sm--line-height`（现在是 Tailwind 默认的 20） | 3.2 |
| `--radius-badge`、`--radius-control` | 4、6 | 5.1 |
| 阴影 | 四档 token（无、小、中、大）；删掉 `--shadow-card` 与 `--shadow-pop` | 5.3 |
| 层级 | 下拉 40、遮罩 50、弹窗 60、提示 70、气泡提示 80；吸顶层内部的排序（冻结列 9、吸顶表头 11）留作组件 token 并在设计登记写明 | 5.4 |
| 时长 | 三档 token（微交互 150、标准 200、强调 300），退场取进场的约 70%，命名照规范 16.1 | 16.1 |
| `--width-sidebar` 与收起宽度 | 240 / 64 | 6.1、14.2 |

改完必须过对比度单元测试（`web/src/lib/design-tokens.test.ts`，G-08），浅色深色都算，语义色三件套也算进去（文字对自己的浅底、图标用色对相邻背景）；半透明取值按叠在容器面上算（规范 2.4）。语义色的深色取值改了以后，深色主题里徽章与状态点的底色由半透明变成实色，截图里看得出。`index.css:157` 那段关于弱文字对比度的注释按新值更新。行高改了以后固定高度的行与单元格要在浏览器里过一遍，不能有文字被裁切。侧栏宽度的 token 改了以后，到票 96 做完之前，收起宽度还是 `w-18` 的 72px，这是中间状态。

### 2.2 原语（`web/src/components/ui/`）

1. **按钮**（规范 4.2、7.2、7.3）
   - 尺寸三档：`sm` 32、`md` 36（默认）、`lg` 40；图标按钮 36×36。删掉 `dense`、`default`、44 的 `lg`。
   - 变体五个名字：`primary`、`secondary`（描边）、`ghost`、`danger`、`link`。`outline` 就是 `secondary`，没人用的浅底 `secondary` 与别名 `default` 删掉。
   - 去掉主按钮与危险按钮的 `shadow-xs`。
   - 焦点环改外描边：`index.css:427` 的全局 `:focus-visible` 把 `outline-offset` 从 `-2px` 改成 `2px`，原语里的 `ring-inset` 去掉。贴着内容区边缘的控件描边会被 `overflow-hidden` 的容器裁掉（当初改内描边就是这个原因，见 `index.css:424` 的注释）：给这些容器留出 2px，并在浏览器里把工具条、分页条、吸顶表头旁边的控件各 Tab 一遍。
   - 加 `loading` 属性：左侧转圈（`ui/spinner`）、文字换成进行时（调用方必须传 `loadingLabel`）、宽度不变、不能重复提交。
2. **输入类**（规范 7.4）：输入框 36 高；输入框、文本域、下拉、combobox 的边框用 `--border-strong`、圆角用 `rounded-control`、去掉 `shadow-xs`；聚焦是 2px 描边；文本域默认 `rows={3}`，去掉 `min-h-[60px]`（`components/playground/params-panel.tsx` 里那一处一并改）。输入框边框的颜色按规范 2.2 的推荐值走，不加深（维护者裁定；规范 2.4 已经去掉输入框边框 3:1 那一项）。
3. **卡片**（规范 7.8）：去掉阴影。`shadow-card` 还有 3 处在 `components/settings/tile.tsx`、`pages/login.tsx`、`pages/settings.tsx`，一并处理。
4. **表格行高**（规范 4.3、20.1）：`components/ui/table.tsx:44` 与 `:68` 的 `h-9` 改成 40；两行式 52 不变。
5. **页签条**（规范 8.2、G-12）：`components/ui/tabs.tsx` 的 `TabBar` 从 `flex flex-wrap` 改成固定一行（不换行、不横向滚动），页签文字 `truncate`，`title` 是完整页签名。
6. **浮层**：下拉、气泡、菜单用中档阴影，弹窗、抽屉、提示用大档阴影；抽屉开 300ms、关 200ms（`components/ui/sheet.tsx:54`），弹窗与确认框同理；`shadow-pop` 的 13 处、`shadow-xs` 的 10 处按这个归位。层级改完必须验证一件事：弹窗里的下拉、日期选择、气泡、提示要盖过弹窗（W6 实测过被遮罩拦点击）。规范 5.4 的层级是全局的，做法上把弹窗内的浮层挂进弹窗自己的容器，或者让浮层感知自己在弹窗里时用更高的层，二选一并在回执里写明。
7. **新建 `IconButton`**（`components/ui/icon-button.tsx`，规范 19.2）：类型层强制 `aria-label`，并带 `title`。把 22 处 `size="icon"` 迁过去（7 个文件）。
8. **新建 `StatusBadge`**（`components/ui/status-badge.tsx`，规范 19.2、7.6）：`tone` 走 `web/src/lib/semantic-tone.ts`，必须有文字，前面带状态圆点或图标。这一票只迁两个样板页里的用法，其余页面由各自的票按 0.4「顺手做完」迁，104 扫尾。
9. **圆角**：`rounded-card` 在气泡与悬停详情里的用法（`components/ui/popover.tsx`、`hover-info.tsx`）改成 8；`rounded-control` 的值跟着 token 变成 6。
10. **提示的动作**（规范 10.2）：`web/src/lib/notify.ts` 的错误与警示类提示支持一个动作（「重试」重新发起刚才失败的动作，「查看详情」打开能看到完整原因的地方），`lib/notify.test.ts` 加断言。调用处由各票按 0.4 迁移，104 扫尾。

### 2.3 批量改名（机械替换，改完类型检查必须过）

| 现在 | 改成 | 数量 |
|---|---|---|
| `variant="outline"` | `variant="secondary"` | 139 处 / 65 个文件 |
| 表达式里的 `"outline"`（三元、映射表） | `"secondary"` | 8 处 / 6 个文件，逐个看（`web/src/pages/quick-start.tsx` 占 3 处） |
| `size="dense"` | `size="sm"` | 75 处 / 24 个文件 |

`h-7`、`h-8` 这些写在别的元素上的高度不在机械替换的范围里，由改到那些文件的票按 0.4 处理。

`size="dense"` 的 75 处不要一刀切：29 处在表格列定义里，行高改成 40 以后放得下 32 的按钮，直接换成 `sm`；其余 46 处换完要逐处看同一行有没有输入类控件或别的尺寸的按钮，有就改成与它们相同的一档（规范 4.2：同一区域同一档高度；输入类是 `md` 36）。现在旁边 10 行内有输入类控件的一共 7 处，改完应当都是 `md`：`web/src/components/transforms/transforms-editor.tsx:245`、`:962`（现在是 `dense`）；`web/src/components/pricing/price-json-view.tsx:70`、`web/src/pages/audits.tsx:249`、`web/src/pages/client_keys.tsx:306`、`web/src/pages/dashboard.tsx:77`、`web/src/pages/settings.tsx:95`（现在是 `sm`）。这些行号是按前后 10 行初判的，以实际布局为准。`size="sm"` 一共 183 处（160 处在按钮上，15 处是 Spinner，其余在别的组件上），高度不变，不用改，只有上面 5 处要跟着看。改完把第 1 节第 7 步那条尺寸混排检查的基线下调到实际剩下的数。回执里写明逐处看的结果，以及基线剩下的是哪几处、为什么留。

### 2.4 盯着旧写法的测试与检查

实现改了，这些断言要跟着改或删，不能为了过检查把实现改回去：

- `web/src/components/ui/tabs.test.ts`（换行 3 处）、`web/src/pages/list-pages-layout.test.ts`（换行 3 处、`text-2xs` 1 处）、`web/src/components/models/models-tabs-layout.test.ts`（换行 2 处）、`web/src/components/data-table.test.ts`（`h-9` 1 处）、`web/src/lib/table-columns.test.ts`（`text-2xs` 1 处）。
- `web/scripts/check-ui-foundation.mjs`：阴影 20 处、`h-9` 11 处、`text-2xs` 6 处、`h-7` 与 `dense` 6 处、`rounded-control` 3 处、`text-h1` 2 处、`248` 3 处（274 行是断言，340、457 行是说明文字）。
- `ops/checks/responsive_matrix.mjs`：`text-2xs` 1 处、`248` 1 处。
- 新增：页签条的行为测试（渲染后量高度不随宽度变、文字可截断、`title` 是全名，规范 G-12）。

### 2.5 样板与验收

1. 动代码之前截两个样板页的改前图：上游渠道列表、上游详情（1440×900，浅色深色）。
2. 做完截改后图，回执里并排给出路径。深色主题另截一组：五档语义色（成功、警示、危险、信息、中性）的徽章、状态点、选中行各一张；样板页里凑不齐的档在回执里写明，不要为了截图往页面里加东西。
3. 验收：类型检查、lint、单元测试、前端静态检查、全量门禁全过；对比度测试全绿；G-01 基线里这一票改过的文件，数只减不增。
4. 设计登记：第 2 节的取值表按新值重写（与规范一致的项从表里删掉），第 4 节的线宽与尺寸说明不变，第 21 节「原语差异」里已经对齐的行删掉。

## 3. 样板确认之后

维护者看完票 91 的截图说可以，再放行 92、95、96、99、100。维护者提出要调的取值，回到票 91 改 token，不要在页面上各改各的。

## 4. 列表页：票 92、93、94

页面族都是列表页（规范 6.3）。三张票做的是同一套四件事，92 另外建公共件并做上游渠道这一个样板。

### 4.1 四件事

1. **「新建」移到页头右侧**（规范 6.3、8.2）。带页签的页面显示当前页签的「新建」。页面认识 `?new=1`：带着这个参数打开时自动点一次「新建」（给票 96 的命令面板用，规范 8.1）。进页时读一次，读完就从地址里去掉，刷新或返回不会再弹；没有新建权限时忽略。
2. **默认露出的列不含操作列最多 6 列，含操作列最多 7 列**（规范 6.7，维护者 2026-12-06 批注后写进通用规范；取舍原则：标识、状态、时间、关键数值各一列，次要列进列设置）。现有的列设置存储键升一版，旧键不再读，否则已经存过设置的人看不到新默认（这一条是主会话定的，维护者可否决）。做法：11 个列表传给 `DataTable` 的 `storageKey="slipstream.cols.<page>"` 不动，版本号加在 `web/src/components/data-table.tsx` 一处（它拿到 `storageKey` 以后拼出真正读写的键），因为其中两处（`web/src/pages/config_revisions.tsx:440`、`web/src/components/upstreams/models-panel.tsx:389`）不在任何列表票的归属里。另外公开模型页签与上游模型页签现在共用 `slipstream.cols.models` 这一个键（`web/src/components/models/public-models-tab.tsx:486`、`upstream-models-tab.tsx:485`），两边的列设置会互相串，票 93 把它们改成各自的键。
3. **标识列冻结在最左**（规范 6.7、6.4 第 8 条）。`web/src/lib/table-columns.ts` 的列元数据加 `sticky: "left"`，类名照现有 `sticky: "right"` 的写法（不透明底色 `--row-bg`、分割阴影、层级用 `--z-sticky-column` 与 `--z-sticky-head`）；`web/src/components/data-table.tsx` 与 `web/src/components/models/table.tsx` 都认它。一屏里放得下、不会横向滚动的表，冻结不改变观感，照加即可。
4. **筛选状态**（规范 6.7、13）
   - 已选条件以标签显示在结果上方，可单独移除，末尾「清除全部」。
   - 筛选、排序、页码、每页条数写入 URL；页签已有的 `?tab=` 不动（`web/src/lib/use-page-tab.ts`）。
   - 筛选留在上方工具条（ADR-053 第二轮 2）。
   - 筛选后为空时，空状态里原样列出当前条件，并给「清除筛选」（规范 11.3；现有的「清除筛选」文案保留）。

这一波没有页面的筛选超过 5 个（日志页是时间、公开模型、上游、用户、状态五个，搜索框按规范 13 算工具条里的页面内搜索），所以不做「更多筛选」。

### 4.2 票 92：公共件与上游渠道

1. 新建两个公共件（名称可自定，登记进设计登记 18.2）：
   - 筛选标签：吃一个 `{ key, label, onRemove }[]`，末尾「清除全部」；标签的移除按钮是独立可聚焦元素，热区不小于 24×24（规范 7.6、15.3）。
   - URL 状态：把筛选、排序、页码、每页条数读写到 URL query，和 `use-page-tab.ts` 并存。
2. 上游渠道列表（`web/src/pages/upstreams.tsx`）先做完整的一遍：
   - 「新建上游渠道」从工具条（约 425 行）移到页头。
   - 默认露出 7 列：选择、上游标志、上游别名、类型、模型数、最近探测、操作；密钥数进列设置（这一条是主会话定的，维护者可否决）。
   - 上游标志是标识列（唯一，带详情链接），冻结在数据列最左，选择列在它左边，照现在的顺序；上游别名可以为空，不当标识列（规范 6.7 的标识列是名称或编号）。
   - 搜索与状态的筛选标签、URL 状态。
3. 测试：两个公共件的单测；`web/src/pages/list-pages-layout.test.ts` 按新结构更新并加断言（新建在页头、标识列带冻结类名、筛选标签存在）。
4. 截图：上游渠道列表整页、筛选后的标签行、横向滚动时冻结列的样子。

### 4.3 票 93：模型管理、连接密钥

- 公开模型页签（`web/src/components/models/public-models-tab.tsx`）、上游模型页签（`upstream-models-tab.tsx`）：四件事各做一遍；「新建」显示当前页签的。上游模型的标识列是模型名，公开模型的标识列是名称。
- 连接密钥（`web/src/pages/client_keys.tsx`）：现在 5 列，已经符合；「新建密钥」从工具条（约 303 行）移到页头；其余三件事照做。新建是弹窗，靠 `?new=1` 打开。
- 测试与截图同 92。

### 4.4 票 94：用户管理、审计日志

- 用户页签（`web/src/components/users/users-panel.tsx`）与角色页签（`web/src/pages/roles.tsx`）：四件事各做一遍；现在已有的 `?tab=` 与 `?role=` 预筛选保留，往同一个 URL 状态里并。
- 审计日志（`web/src/pages/audits.tsx`、`web/src/pages/audits-filters.ts`、`web/src/components/audits/**`）：视图页签（审计日志、认证失败）从组件内的状态改成写 URL；操作者与动作两个筛选加标签、写 URL；列数已符合，不动。
- 测试与截图同 92。

## 5. 表单页与反馈：票 95、97

### 5.1 票 95：保存位置、必填、密码切换

1. **整页保存的改成贴底常驻的操作栏**（规范 6.3、第 12 章；ADR-053 第二轮 9）。`web/src/components/ui/dirty-field.tsx` 的 `DirtyFooter`（203 行起）已经是「左侧摘要、右侧保存」的贴底条，可以直接用，或者抽一个不带脏计数的底栏原语（名称自定并登记）。
   - 上游详情（`web/src/pages/upstream_detail.tsx`）：页头里的保存按钮（约 466 至 474 行）移到底栏右侧，「测试连接」移到底栏左侧；页头留标题、未保存的状态徽章、说明。测试连接留在页头也行，维护者可否决。
   - 公开模型页（`web/src/components/models/public-model-page.tsx`，129 至 181 行的 sticky 页头）：保存与未保存数量移到底栏，页头留标题、状态徽章、说明。
   - 网关策略（`web/src/pages/gateway-policies.tsx`，233 至 291 行的页级保存条与 `SaveFeedback`）：整条移到底栏，页签条上移贴在页头下面。
2. **分区自带独立保存的不套这个设计**，保存留在分区里，也不要给它们加页面底栏：
   - 运营设置的三个分区：系统参数（`web/src/pages/ops_settings.tsx:494`）、连接地址（`web/src/components/ops-settings/connection-addresses.tsx:273`）、汇率（`fx-section.tsx:411`）。
   - 价目页签的三张表：`web/src/components/pricing/cache-prices.tsx:381`、`upstream-prices.tsx:546`、`price-json-view.tsx:75`。
   - 用户设置的显示名（`web/src/pages/settings.tsx:107`）。
   - 抽屉与对话框里的保存本来就在浮层底栏，不动：`components/models/upstream-model-drawer.tsx:879`、`components/roles/role-drawer.tsx:288`、`components/users/edit-user-dialog.tsx:276`、`change-password-dialog.tsx:205`。
3. **必填**（规范 12）：`web/src/components/ui/field.tsx` 加 `required` 属性，标签后显示星号；有必填字段的表单在顶部写「* 为必填项」。逐个补：上游详情的连接表单、公开模型表单、网关策略三个分区的表单、新建用户、新建角色、上游模型抽屉、改密码对话框。
4. **密码显示切换**（规范 12）：`web/src/components/users/change-password-dialog.tsx` 的 3 个密码框、`web/src/components/upstreams/keys-panel.tsx` 的 2 个密钥值输入框；登录页已有，照它的做法。
5. **动效**：`web/src/components/upstreams/model-probe-view.tsx` 的 `transition-[width]` 去掉（规范 16.2），票 90 在 G-02 检查里登记的这一处存量删掉。
6. 截图：上游详情、公开模型页、网关策略的整页（看得到底栏）。

### 5.2 票 97：确认清单、用词、进行时按钮

1. **确认清单**（ADR-053 第二轮 8；规范 10.3、20.1）
   - 加普通确认，并写明影响的条数：批量删除上游渠道（`web/src/pages/upstreams.tsx` 约 411 行的 `batch.mutate`）、批量删除公开模型与上游模型（`components/models/public-models-tab.tsx`、`upstream-models-tab.tsx`）、密钥面板的批量删除（`components/upstreams/keys-panel.tsx:698`；全选时按钮本来就被禁用、整批不删，确认里写的条数就是选中的条数；批量测试不删东西，不加确认）、重置连接密钥（`web/src/pages/client_keys.tsx:194`）、重置密码（入口在 `components/users/`，开工时找）。
   - 回滚到旧版本升为强确认，要输入「回滚」二字：`web/src/pages/config_revisions.tsx:260`。给 `web/src/components/ui/confirm-dialog.tsx` 加一个要求输入的属性来实现。
   - 可逆的操作（启用、关闭、保存、导入价目这些）不加确认。
2. **按钮写动词**（规范 7.2、10.3）：「确认删除」改「删除」（`pages/upstreams.tsx:494`、`pages/upstream_detail.tsx:669`），「确认回滚」改「回滚」（`pages/config_revisions.tsx:265`）；`ConfirmDialog` 的 `confirmLabel` 去掉默认值「确认」，改成必填。
3. **用词**（ADR-052）：`web/src/components/ui/dirty-field.tsx` 里脏字段的「恢复」「恢复全部」改成「撤销」「撤销全部」，`web/src/lib/icons.ts` 里对应的文案一并改。别的「恢复」不是这件事，不动（列设置的「恢复默认」、恢复连接）。
4. **进行时按钮**：手写的「保存中…」加禁用改用 `Button` 的 `loading`。这一票范围内的：`components/pricing/cache-prices.tsx:381`、`price-json-view.tsx:75`、`upstream-prices.tsx:546`、`components/users/change-password-dialog.tsx:205`、`pages/settings.tsx:107`、`components/ui/dirty-field.tsx:128` 一带。
5. **盯旧文案的检查与验收脚本**一并处理：`ops/checks/acceptance_browser.mjs`、`ops/checks/responsive_matrix.mjs`、`ops/checks/acceptance/w7_member_table.mjs`、`ops/checks/acceptance/w7_logs_filters_attempts.mjs`、`web/scripts/check-semantic-dirty.mjs`、`web/scripts/check-ui-foundation.mjs`、`ops/checks/interaction_audit.mjs`（只有注释里举了「确认删除」的例子，顺手改）。`ops/checks/acceptance/` 里只为 W7 的回执跑过一次、以后不再跑的脚本，删掉并在回执里列出。
6. 截图：批量删除的确认框、回滚的强确认框、带「重试」的错误提示。

## 6. 外壳与导航：票 96

1. **侧栏**（规范 6.1、14.2、16.2）：宽度用票 91 改好的 token；侧栏宽度只有两处定义：`web/src/index.css:22`、`:23` 的 token，票 91 改成 240、64。展开宽度已经走 `w-sidebar`（`web/src/components/layout/sidebar.tsx:61`），收起宽度却写的是 `w-18`（Tailwind 的间距档，72px），没有跟收起宽度的 token：改成跟 token 走。`web/src/components/layout/app-shell.tsx:55` 用的是 token，不动；同文件 46 行注释里的 248、72 改成 240、64。按数字搜出来的 `w-72`、`max-h-72`、`max-w-72`、`min-h-[72px]`、`grid-cols-[72px_1fr]` 都不是侧栏宽（`*-72` 是 18rem，即 288px），不要动。`web/src/components/layout/sidebar.tsx:60` 的 `transition-[width]` 去掉，收起与展开改成内容淡入淡出；票 90 在 G-02 检查里登记的这一处存量删掉。
2. **命令面板**（规范 8.1）：`web/src/components/global-search.tsx` 现在搜 6 类对象（上游、上游模型、公开模型、连接密钥、用户、角色）并跳转。加「动作」一组：新建上游渠道、新建公开模型、新建用户、新建角色、新建连接密钥；权限判断与页面上的入口一致（`usePermissions().can(...)`，规范 7.10）；回车直接执行。跳到页面再打开新建的，用各页面认识的 `?new=1`（列表线的 92、93、94 做）。96 先于它们做完时，这一组先做好，验收等 92 至 94 合入以后再做，回执里写明。
3. **子导航改用页签原语**（规范 8.2）：`web/src/pages/ops_settings.tsx:663` 至 667 与 `web/src/pages/settings.tsx:348` 起手写的 `<nav>` 改用 `TabBar`，地址仍然是 `/ops-settings/:section` 与 `/settings/:section`。设计登记第 20 节 G-12 那一行的现状不一致就此销掉。
4. **快速上手页只留一个主按钮**（规范 7.2）：`web/src/pages/quick-start.tsx:263` 至 275 每步一个主色按钮，改成只有当前该做的那一步是主色，其余次要。
5. **侧栏分组核对**（规范 8.2）：`web/src/routes.ts:115` 的四个分组名是名词、每组不超过 7 项（`web/src/components/layout/nav-items.ts`）；不对就改，回执里写。
6. 截图：侧栏展开与收起、命令面板展开、运营设置与用户设置的页签条、快速上手页。

## 7. 看板环比：票 98、99

### 7.1 票 98：后端

1. `GET /api/v1/reports/overview`（`api/src/l06_api/routers_reports.py:147`，响应模型 `ReportsOverviewOut` 在 `report_schemas.py:78`）多带回上一个等长时段的同一组数：`previous`（结构同现有字段）与对比时段的起止（界面要写明对比的是哪个时段，规范 6.8）。等长时段是「起点减去时长」到「起点」，快捷项与自定义区间都按这个算。
2. 计算复用现有的聚合（`api/src/l05_service/aggregates.py`）；上一个时段单独进缓存（`api/src/l05_service/report_cache.py`），缓存写失败不影响主查询（照常返回，只是这一个时段不进缓存），不让看板首屏的耗时明显变长（现有基线见 `ops/checks/perf_home_ready.mjs` 与 CI 的 perf-baseline）。数据保留期之前没有数时 `previous` 为空，不返回估出来的数。
3. 权限与口径跟现有字段一致（钱的字段没有权限时照旧不出现）。
4. 契约：用 `ops/contract/gen_ts.py` 重新生成 `web/src/generated/contract.ts` 与 `docs/api-contract.md`，CI 的 `--check` 要过。
5. 测试加在 `api/tests/integration/` 的报表用例里：等长时段的边界、缓存命中、没有上期数据时为空、权限。
6. `docs/DELIVERY.md` 里有报表接口的说明就补一行，没有就不动。

### 7.2 票 99：前端

1. `web/src/components/dashboard/metric-cards.tsx` 的八张卡，每张在数字下面加一行对比值（规范 6.8、7.8）：「较上期 +3.2%」，说明里写明对比的时段。上期是 0 时不算百分比，显示「上期无数据」；`previous` 为空时整行不显示。
2. 指标卡（`web/src/components/stat-card.tsx`）加对比值的属性；涨跌用什么颜色按指标的含义定（费用涨是警示，缓存命中率涨是成功），映射集中一处。
3. 对比值跟时间范围、粒度一起变，走同一个查询。
4. 设计登记第 11 节要补的一句（对比值的口径）写进回执。
5. 截图：看板整页，浅色深色。

## 8. 模型试验：票 100

1. `web/src/components/playground/composer.tsx:87` 的 `rows={3}` 改成随内容增高（规范 20.10）：最少 3 行，最多 8 行，再长在框内滚动（8 是主会话定的，维护者可否决）。Enter 发送、Shift+Enter 换行不变，输入法组合中不触发发送（规范 15.2）。
2. 结果区已有的「回到底部」符合 20.10，不动。开场建议问题、长回答折叠这些条款不适用于测试台，这一波不做（ADR-053 清单 33 只定了输入框）。
3. 截图：输入 1 行、5 行、12 行三种高度。

## 9. 日志结果分类：票 101、102

### 9.1 票 101：后端

1. **加一列**。`gateway_usage_events`（`api/src/l04_repo/orm.py:413`）加 `result_kind`（`String(16)`，默认空串，非空才有意义，加索引）；迁移 `api/alembic/versions/0012_log_result_kind.py`，`down_revision = "0011"`。
2. **规则**（ADR-053「日志结果分类」）。新建 `api/src/l05_service/log_result.py`，一个纯函数：输入请求的 `http_status`、`error`，以及各次尝试的 `status_code`、`error_type`、`error_message`，输出空串、`timeout`、`client_abort`、`upstream_error` 之一。顺序：
   1. 有一次尝试是超时（状态码 504，或者类型、报错原文命中超时样例），就是超时。
   2. 否则有一次尝试失败（状态码不小于 400、`outcome` 是 `error`、或者有报错原文），就是上游错误。
   3. 否则请求没有最终响应（`http_status` 是 0），是客户端断开。
   4. 否则不归类（成功的请求，以及 4xx 这类调用方自己造成的错，仍按响应状态筛）。
   没有尝试记录的旧数据只看请求自己的状态码与报错原文，规则相同。
3. **入库时算好**。`api/src/l05_service/usage_ingest.py` 的 `_ingest_batch`（254 行起；`enrich_usage_attempts` 在 269 行，建行在 306 至 327 行）在建行时调用它。
4. **回填历史**。新建 `api/scripts/backfill_log_result_kind.py`：按关联键把 `request_attempts` 的事实并上请求自己的状态码与报错原文，分批更新（每批 5000 条），可以重复跑；某一批失败就停下来，以非零退出码结束，重跑时从没做完的接着做。结束时打印四类各多少条，以及「没有命中任何样例、靠第 2 步兜底归到上游错误」的报错原文分布；升级基座网关以后重跑时看这个。
5. **筛选**。`api/src/l05_service/log_query.py` 加 `result:` 前缀（`query_token_specs` 69 行、`parse_log_query` 144 行、`filter_clauses` 318 行），语法说明接口（`api/src/l06_api/routers_ops.py:177`）同步。「全部错误」的条件（`log_query.py:380` 一带，以及 `log_search.py:174` 每行的 `has_error`）扩成「结果分类非空，或者原来的条件」。
6. **接口**。`LogItemOut`（`api/src/l06_api/list_models.py:280`）加 `result_kind`；`GET /api/v1/logs` 加一个与下拉对应的筛选参数。契约重新生成。
7. **TCP 先查清**。TCP 请求没有状态码是正常的，不能算客户端断开。开工第一步查事件上能不能认出 TCP：`UsageEvent`（`api/src/l02_domain/models.py:136`）与适配层（`api/src/l03_adapters/agentgateway/usage.py`）。认得出就在规则里排除；认不出就在回执里提出来等维护者定，不要猜。
8. **样例钉在测试里**。现在能拿到的：
   - 连接超时，归超时：`upstream call failed: Connect: deadline has elapsed`（用户遇到的那条的第一 次尝试）。
   - 上游连不上，归上游错误：`upstream call failed: Connect: Connection refused (os error 111)`（`api/tests/integration/test_attempts_api.py:174`）。
   - 调用方提前断开时基座网关补上的原文，只有这一条时归客户端断开：1.8 是 `client disconnected before response`，1.7 是 `request did not complete`（用户那条的第二次尝试就是它；两次尝试都有时按规则的顺序归超时）。
   - 类型：`upstream_timeout` 归超时，`rate_limited` 归上游错误（`api/tests/integration/test_logs_attempt_chain.py`）。
   - 需要现网更多的报错原文时向维护者要，不要自己去读数据目录。
9. **到达顺序**。按现在的代码，报错原文随请求事件一起到（`event.attempt_facts`），OTLP 那条路只补时间。实现时如果发现有报错晚于事件到，在回执里写明，并说明分类会不会因此落后。
10. `docs/DELIVERY.md` 写一句：升级以后跑一次回填脚本的命令。
11. 测试加在 `api/tests/integration/` 现有的日志用例旁（`test_logs_attempt_chain.py`、`test_logs_query_syntax.py`、`test_logs_v2.py`）：三类各至少一条、兜底归上游错误、没有尝试记录的旧数据、`result:` 的筛选、`has_error` 的新口径、回填脚本跑两遍结果不变。

### 9.2 票 102：前端与日志页列表对齐

1. **下拉**。`web/src/components/logs/query.ts:34` 的 `STATUS_OPTIONS` 改成两组（规范 6.7；ADR-053）：响应状态（2xx、4xx、5xx、全部成功、全部错误）与结果分类（超时、客户端断开、上游错误），首项改成「全部状态」；结果分类走 `result:` 前缀。`Select` 原语不支持分组就先给原语加分组，不要手写下拉（规范 7.9）。
2. **状态显示**。`web/src/components/logs/format.ts:15` 的 `statusLabel` 不再返回「无状态」：状态码是 0 时显示分类名；状态码不是 0 而分类非空时（比如 503 加超时），状态码后面跟一个分类徽章；状态码是 0 而分类为空的（回填后只有 TCP 请求会这样）显示「-」。涉及的位置：`web/src/pages/logs.tsx:628` 至 650（状态徽章在日期时间列里）、`components/logs/request-attempt-chain.tsx:75`、`components/logs/log-detail-drawer.tsx`、`components/logs/error-summary.ts:16`（「上游失败」是旧叫法，改掉）。
3. **尝试链**：每一跳显示分类名加报错原文（`components/logs/request-attempt-chain.tsx`）。
4. **语法帮助**：`components/logs/query-syntax-help.tsx` 加 `result:`。
5. **日志页的列表对齐**，用票 92 建好的公共件：筛选标签与清除全部；筛选、排序、页码写入 URL；默认露出 6 列：日期时间（含状态）、模型、用户、耗时、费用、操作，密钥、词元、输出速度进列设置；标识列（日期时间）冻结在最左。
6. **日志目录里的错误提示**按 0.4 第四件事的规则处理。
7. 测试：`components/logs/query.test.ts`（「全部响应状态」两处断言）、`columns.test.ts`、`log-detail-drawer.test.ts`；`web/scripts/check-ui-foundation.mjs` 里盯「无状态」的那条断言改成新行为。
8. 截图：日志页（有超时、客户端断开、上游错误三种行；隔离站点造不出这三种数据就写「没验证」）、尝试链抽屉、下拉展开的样子。

## 10. 命中数量：票 103

1. **范围**（主会话定的，维护者可否决）：只给选项是有限集合的下拉项显示命中数。上游渠道的状态；公开模型、上游模型的状态；连接密钥的状态；用户的状态与角色；日志的响应状态与结果分类。远程搜索的下拉（公开模型名、上游、用户名）与关键词输入框不显示（规范 6.7：拿不到时不显示）。
2. **后端**。涉及的列表接口：`/api/v1/logs`（`api/src/l06_api/routers_ops.py:73`）、上游渠道（`routers_upstreams.py:160`）、`/api/v1/public-models` 与 `/api/v1/upstream-models`（`routers_models.py:795`、`323`）、`/api/v1/api-keys`（`routers_apikeys.py:582`）、`/api/v1/users` 与 `/api/v1/roles`（`routers_apikeys.py:247`、`routers_roles.py:63`）。口径：某一项显示的数，是「只选这一项、其余筛选保持不变」时列表会返回的条数，也就是用户点它之前就知道会有多少结果。所以算的时候去掉这一项自己已选的条件，其余筛选条件都生效，包括关键词、时间范围与地址里带的预筛选（`?tab=`、`?role=`）（规范 6.7：不同筛选项之间是「且」）。按目标筛选项分组计数，一次分组查询；权限跟列表接口一致。每列表一个计数接口，或者并进现有的列表响应，二选一，在回执里写理由。新增的接口要过端点清单那道门禁（前端调用了，或者登记了豁免）。日志的总数在一万条处封顶（`total_capped`），封顶时不返回计数。
3. **前端**。选项后面显示「(12)」这样的数；计数与列表分开请求，随筛选变化，不阻塞列表；拿不到、封顶、出错时不显示，不拿 0 冒充。
4. 契约重新生成；测试：各列表的计数口径、项间且、封顶不返回、权限。
5. 截图：日志页与上游渠道页展开下拉的样子。

## 11. 收尾：票 104

1. **设计登记全面更新**，把前面各票回执里「设计登记要改什么」逐条落实：
   - 第 1 节页面清单：唯一主操作一列按新位置改；上游详情的滚动归属不变。
   - 第 2 节：取值表只剩与规范不同的项；字号映射表写明 `text-2xs` 就是规范的 `text-xs`。
   - 第 6 节：页签条改成固定一行的说法。
   - 第 7 节：错误类提示带动作。
   - 第 8 节：确认清单按 ADR-053 第二轮 8 重写。
   - 第 10 节：表格行高。
   - 第 11 节：看板对比值的口径。
   - 第 16 节与第 18 节：路由层、新建的公共件（`IconButton`、`StatusBadge`、筛选标签、URL 状态、底栏原语）。
   - 第 20 节：G-01 至 G-03 的实际落点与基线、G-12 的现状不一致销掉。
   - 第 21 节「原语差异」：已经对齐的行删掉，只留真正登记的项目取值，并把 ADR-053 第二轮 1 至 6 里的五条项目取值写进来（筛选位置、看板时间范围、列表加详情、保存文案、四态容器；列数那一条已经写进规范 6.7，不登记），每条写明理由。
2. **词表**：这一波新出现的界面用词按需补进第 9 节（例如命令面板、已选条件标签）。
3. **残留清理**，全仓库搜到就处理：`variant="outline"`、`size="dense"`、`size="icon"`、`shadow-card`、`shadow-pop`、`shadow-xs`、`rounded-md` 用在输入类上的、`transition-[width]`、「恢复全部」、「确认删除」、「无状态」、「上游失败」、`ring-inset`（有理由保留的写进设计登记的例外登记）。`[var(--…)]` 能换成 token 类名的换掉，G-01 基线同步。
4. **响应式矩阵加 1920 一档**（规范 14.4）：`ops/checks/responsive_matrix.mjs` 加一档，看超宽屏有没有被拉宽的控件或空洞；1913 行说明文字里的 248、72 改成 240、64。
5. `ops/README.md` 的门禁清单按实际落点更新。
6. **整波验收**：Windows 版全量门禁全过；逐页截图（浅色深色、1440×900、1920×1080）附在回执里；维护者过目。

## 12. 不在这一波的事

- 字体自带（现在用系统字体栈，别的机器上看到的字体不一样）。
- G-04、G-05、G-06 的全站检查（ADR-053 第一轮定了只补 G-01 至 G-03）。
- 规范 20.10 里开场建议问题、长回答折叠等条款（不适用于测试台）。
- 历史文档里的旧行号与旧路径。

## 13. 决策到票的对照

| 决策 | 票 |
|---|---|
| ADR-053 第一轮 1（页签条）、2（`page-modules.ts`）、3（行尾） | 90、91、96 |
| ADR-053 第一轮「按推荐落定」的 G-01 至 G-03、看板日期检查、词表运营设置 | 90 |
| ADR-053 第二轮 1 至 6（项目取值；第 1 条列数已写进规范 6.7） | 92 至 94、99、102 按规范与登记的做；104 写进设计登记 |
| ADR-053 第二轮 7（每页条数 25、50、100、200）与提交前批注的列数 | 已在规范里；列数由 92 至 94、102 按规范做 |
| ADR-053 提交后的批注（输入框边框、列数、语义色推荐值） | 已在规范里；语义色由 91 对齐 |
| 补充规格的三件小事（规范 2.4 半透明基准、尺寸混排检查、深色语义色截图） | 90、91 |
| ADR-053 第二轮 8（确认清单） | 97 |
| ADR-053 第二轮 9（保存位置与分区自带保存） | 95 |
| ADR-053 第二轮 10（视觉取值） | 91 |
| ADR-053 第二轮 11（原语） | 91；确认按钮写动词归 97；各票按 0.4 顺手迁移 |
| ADR-053 第二轮 12（页面骨架） | 92 至 94、95、96、98、99、100、103 |
| ADR-053 第二轮 13（错误提示） | 91（提示支持动作）；各票按 0.4 迁移调用处；104 扫尾 |
| ADR-053 主会话更正 14（行高 40）、15（`text-2xs`）、16（`route-preload.ts`） | 91、90 |
| ADR-053「日志结果分类」 | 101、102 |
| ADR-052 的撤销用词 | 97 |
| 补充规格的第二类（四件旧事项，维护者批注「没问题」） | 105、106、107 至 109；推送时点写在票 36 上 |

## 14. 补充票：105 至 109

来源是补充规格 `.scratch/system-overhaul/spec-w13-followups-2026-12-06.md`，决策见 ADR-053 末尾。这五张票不改仓库里的文件，不用另开分支；回执写在票的末尾（0.6）。

### 14.1 票 105：摘掉 `w12-integration` 工作树

这一票让仓库旁边不再留着 W12 的工作树。工作树在 `C:\Users\microsoft\worksapce\webdev\w12-integration`，分支是 `w12/ui-spec-landing`。

1. **先核对四项**，任何一项不成立就停下写回执，不摘：
   - `git -C <工作树> status --short` 没有输出（2026-12-06 核过：干净）。
   - `git rev-list --count main..w12/ui-spec-landing` 是 0（核过：0）。
   - 没有进程占着那个目录：Node、Python、编辑器、打开着的资源管理器窗口都关掉。
   - `git -C <工作树> status --short --ignored` 列出来的，除了依赖目录与构建产物以外没有还要留的东西。
2. **先摘联接，再摘工作树。** 工作树里的 `web/node_modules` 与 `api/.venv` 是指向主工作区的目录联接（2026-12-06 核过）。用只删链接的办法摘：Python 的 `os.rmdir(路径)`，对联接只删链接本身、不动目标，两个各做一次。摘完确认主工作区的 `web/node_modules`（203 个条目）与 `api/.venv` 还在。不要用 `rm -rf`、`rmdir /s` 或资源管理器去删工作树目录，它们会顺着联接把主工作区的依赖删掉。
3. 在主工作区执行 `git worktree remove <工作树>`。它拒绝就把原因写进回执，不要加 `--force`。分支 `w12/ui-spec-landing` 保留，不删。
4. 维护者 2026-12-06 裁定：核对完直接摘，不用再把核对结果给他看。

### 14.2 票 106：看板冷首开实测

这一票给维护者一个数：W13 的看板环比做完以后，数据看板冷首开要多久，值不值得做后台预热。

1. 在集成分支上、票 98 与 99 合入之后做。用隔离站点（0.5 的做法），用 `api/scripts/seed_demo.py` 造演示数据，不连用户的实例。
2. 量两种打开：冷是报表缓存空着时第一次打开数据看板（起站点后的第一次，或者隔 60 秒以上不碰以后的第一次）；热是紧接着再打开一次。
3. 量法照 `ops/checks/perf_home_ready.mjs` 的口径（骨架屏消失、至少有一个可见可点的控件），对象换成数据看板；冷热各量 5 次，取中位数。
4. 报告写在回执里：机器、数据量、口径、每次的数与中位数、与旧结论「约 2.6 秒」的对比与差别的原因、要做「回流后后台预热」的话怎么做与代价。
5. 不改产品代码。量的时候看到的缺陷只写进报告。做不做预热由维护者看完报告定。

### 14.3 票 107、108、109：结构体检复盘

2026-12-04 做过一次全库结构体检，结论是无阻塞、五类主要问题加一批次要项；当时的盘点脚本没有留下来。三张票把清单逐条对现状，只盘点、不改代码、互不依赖。做法照体检当年的三步：脚本做机械盘点；换一种方法复核（按名字整词搜）；逐条打开落点。

**票 107 后端**：

- 价格簿计价内核（`api/src/l05_service/money.py` 里的 `price_books` 一类）：2026-12-06 核过已经不在了，确认是不是连同调用方与测试一起清干净的。
- 业务逻辑住在路由层：`api/src/l06_api/routers_models.py` 里的批量应用与更新上游模型（当时 118 行与 114 行）、`api/src/l06_api/routers_ops.py` 里的日志检索。
- 命名与归属：`api/src/l06_api/routers_meta.py` 是大杂烩；`prices.py` 与 `pricing.py` 名字相近；`status_notice.py` 两层各一个；`api/src/l07_jobs` 反向依赖 `api/src/l06_api`。
- 零引用定义（当时 57 个：仓储单例、出入参类、别名、标了弃用的包装）、逐字重复的助手与多份 `_audit`、超过 80 行的函数（当时 34 个）、没接线的脚本。

**票 108 前端**：

- 手写接口类型（当时 55 个类型、61 个文件在用）与生成契约（140 个类型、50 个文件）并存，手写里留着已删表、已删接口的类型。
- 死导出（当时约 50 个）与死文件（当时 2 个）。
- 两道契约检查里对源码字符串的断言（当时 471 处）有没有盯着早已删除的功能；当时点名的是 `candidateGroups`、`RequestChain`、`clearNotifications`。

**票 109 测试与适配器**：

- 本机通知存储只写不读。
- 测试里各写一份夹具（当时 14 个测试文件各有一份 `_seed`）。
- 内存版后端（当时约 5500 行，不进生产包）现在还有没有、在不在用。
- 适配层里两个假适配器（`api/src/l03_adapters` 的 fake 与 mock）仍能被适配器的选择逻辑选中：列出什么条件下会被选中、系统状态页看不看得到。

**三张票的回执**：一张表，每行是「条目｜当时的现象｜现在（已清、还在、部分清）｜在不在用｜证据（命令与结果）｜建议去向与代价」；表后面单列要维护者定的事。三张表出来以后，合起来给维护者一份建议的范围与顺序，由主会话在验收时做，不另开票。
