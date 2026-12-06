# 104: 收尾：设计登记与词表落实、残留清理、整波验收

**What to build:** 把这一波的裁定落进设计登记与词表，清掉残留的旧写法，响应式矩阵加 1920 一档，整波验收。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §11（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 90 至 103 全部

**Status:** resolved (2026-12-06)

- [x] 设计登记按交底第 11 节第 1 步逐节更新；ADR-053 第二轮的五条项目取值写了进去（筛选在上方工具条、看板时间范围在页头右侧、列表加详情不分栏、保存文案、四态容器），每条带理由
- [x] 词表补了这一波新出现的界面用词
- [x] 全仓库搜不到交底第 11 节第 3 步列的旧写法（有理由保留的登记成了例外）
- [x] `ops/checks/responsive_matrix.mjs` 加了 1920 一档，看过超宽屏没有被拉宽的控件或空洞
- [x] `ops/README.md` 的门禁清单与实际一致
- [x] 设计登记第 20 节每条门禁的落点与存量数与实际一致
- [x] Windows 版全量门禁全过
- [x] 逐页截图（1440×900 与 1920×1080，浅色与深色）附在回执里

## 回执（w13-t104，2026-12-06）

**分支：** `w13/104`（工作树 `C:/Users/microsoft/worksapce/webdev/w13-worktrees/t104`，从集成分支 `w13/ui-spec-alignment` HEAD `6e071bb` 开；先提交本票改动 `7ed3fc9`，再 `git merge w13/ui-spec-alignment` 吸收票 103，得到合并提交 `5b5e990`，无冲突。合并后按 103 的真实实现补登记与固定数字，提交 `09ab1b2`，由 lead 合入集成分支）
**证据目录：** `C:/Users/microsoft/worksapce/webdev/w13-integration/.scratch/system-overhaul/evidence/w13/104/`（`pages/` 109 张逐页截图、`matrix/` 合并后矩阵报告与 60 个产物、`site/` 隔离站点日志）。

### 用户能做完什么

维护者打开 `DESIGN.md` 就能按规范条款编号查到这一波每一个项目取值、例外与门禁落点；全仓搜不到交底第 11 节第 3 步列的旧写法，保留的三处例外在同一份文件第 19 节写了理由；`docs/GLOSSARY.md` 第 9.1 节能查到这一波新出现的界面用词；`ops/README.md` 的门禁清单与 `ops/verify.ps1` 实际执行一致，并以 22/22 PASS 作为本波验收基线。

### 做了什么（按提交）

1. `7ed3fc9`（25 个文件，+141/−70）：
   - `DESIGN.md`：按交底第 11 节第 1 步逐节更新（见下方核对表）；ADR-053 第二轮的五条项目取值在 §21.1 带理由；§20 收紧 G-01 存量、删掉 G-12 的过期「ops_settings 手写 nav」现状、补 G-14 六档与残留扫描说明。
   - `docs/GLOSSARY.md`：标题改「十三期」，§9.1 新增这一波界面用词（命令面板、已选条件标签、贴底操作栏、必填标记、密码显示切换、普通确认、强确认、比较行、上期无数据、列表 URL 状态）。
   - `ops/checks/responsive_matrix.mjs`：六档视口加 1920×1080；头注释与运行时测试名五档→六档；登录框宽度期望改成登录页实际值 360/400/420；同步 `ops/checks/acceptance/w7_login_gradient.mjs`、`ops/checks/nightly_browser_audit.mjs`、`docs/ACCEPTANCE.md`、`docs/DELIVERY.md` 工具行。
   - 残留清理：`web/src/components/dashboard/heatmap.tsx:313/314/360/361/383` 五处 `rounded-[2px]` 改 `rounded-badge`（token 最小 4px）；`shadow-xs` 三处（`ui/dirty-field.tsx`、`ui/switch.tsx`、`layout/sidebar.tsx`）改 `shadow-sm`；删 12 处原语自画焦点环（`async-combobox`、`command`、`hover-info`、`switch`、`toggle`、`checkbox`、`radio-group`、`notification-center` 3 处、`runtime-status-links`、`pages/logs.tsx:745`、`sheet.tsx:118`），焦点统一由 `index.css` 的全局 `:focus-visible` 2px 外描边 + offset 2px 提供；`web/src/index.css:22` 的旧「w-18(72)」注释改成 240 / 64。
   - `web/scripts/check-ui-foundation.mjs`：新增「阴影只有三档、焦点环只由全局外描边提供（规范 5.3、7.3、15.2；票 104 残留清理）」；`ops/checks/ui_bare_values_baseline.json` 收紧到 40 处 / 23 个文件。
   - `docs/DELIVERY.md:113`：旧性能数字按票 106 实测重写（冷首开八卡 6590.3ms、热打开八卡 740.0ms；根因 `Date.now()` 当 `from_ms`/`to_ms` 导致缓存键不稳 + `margin` 未接缓存，`api/src/l06_api/routers_billing.py:42`；旧「约 2.6 秒」「四请求并发约 26 毫秒」不成立）。
2. `5b5e990`：`git merge w13/ui-spec-alignment`（含票 103），无冲突。
3. `09ab1b2`（合并后收尾）：
   - `DESIGN.md` §10 补「名称（N）」显示约定、§18.2 在 FilterTags 后登记 `FilterSelect`（`web/src/components/ui/filter-select.tsx`；计数渲染插槽在 `select.tsx` 的 `SelectOptions`/`SelectItem`）。
   - `docs/GLOSSARY.md` §9.1 补「命中数量（名称（N））」。
   - `ops/README.md` 按合并后实测更新：后端 pytest 1725 例、前端 vitest 801 例 / 99 个文件、`check-ui-foundation` 157 条。
   - `api/src/l06_api/routers_apikeys.py`、`api/tests/integration/test_filter_counts.py`：只跑 `ruff format`，无逻辑改动（lead 裁定 B：票 103 合入后全量门禁在 `backend-ruff-format` 处红，允许在本票格式化这两个文件，避免在集成分支再改造成冲突）。

### 0.6 验收逐条与证据

- [x] **①设计登记按交底第 11 节第 1 步逐节更新；ADR-053 第二轮五条项目取值带理由。** 落点：§1 页面清单（`/models` 主操作改为「新建公开模型（公开模型页签）；登记上游模型（上游模型页签）」）；§2 取值表只剩与规范不同的项、字号映射写明 `text-2xs` = 规范 `text-xs`；§6 页签条固定一行并登记内部滚动；§7 错误与警示类提示带「重试 / 查看详情」动作；§8 确认清单按 ADR-053 三档重写；§10 表格两行式清单；§11 看板比较行口径；§16 路由层（`routes.ts`、`page-modules.ts`、`route-preload.ts`）与目录映射；§18.2 公共件（含本次补的 `FilterSelect`）；§19 行内图标例外与旧文案例外；§20 门禁映射；§21 原语差异与项目取值。ADR-053 第二轮五条在 §21.1：筛选位置（全站上方工具条）、看板时间范围（页头右侧）、列表加详情（不加右侧详情栏、整页路由）、保存文案（`保存` → `正在生效` → `已生效` / `这次没有生效`）、四态容器（维持 W12 等价登记），每条写了理由。列数那一条按交底写明「已是规范默认值，不另登记」。
- [x] **②词表补这一波新出现的界面用词。** `docs/GLOSSARY.md` §9.1 现有 11 行（含合并后补的「命中数量（名称（N））」）；`repo-terminology --strict` PASS。
- [x] **③全仓库搜不到交底第 11 节第 3 步列的旧写法（有理由保留的登记成例外）。** 用 `git grep` 扫全仓（排除交底 `docs/plans/`、历史归档 `docs/archive/` 与 `.scratch`）；实现与检查脚本侧实测：`variant="outline"`、`size="dense"`、`size="icon"`、`shadow-card`、`shadow-pop`、`shadow-xs`、`transition-[width]`、`rounded-[2px]`、`ring-inset`、`恢复全部`（实现）全部 0 命中（`shadow-card` / `shadow-pop` / `shadow-xs` / `transition-[width]` 的命中只出现在 `web/scripts/check-ui-foundation.mjs` 的「已下线不得回潮」负向断言里）；`确认删除` 只剩 `web/src/components/playground/session-list.tsx:230-231`（`ops/checks/interaction_audit.mjs:603` 靠 `/^(确认|确定)/` 识别行内二次确认，票 97 保留）；`无状态` / `上游失败` 只剩注释与「不得出现」的负向断言（`web/src/components/logs/log-status-badge.tsx:13`、`logs/mismatch.ts:26`、`logs/request-attempt-chain.tsx:51`、`logs/result-kind.ts:18/25/89`、`web/scripts/check-ui-foundation.mjs`、`api/src/l05_service/log_result.py:113` 注释，以及 `ops/checks/responsive_matrix.mjs:376` 的「创建矩阵上游失败」是对象名，票 102 误报）；`恢复全部` 在实现侧 0 命中，只剩 `check-semantic-dirty.mjs:282` 的负向断言。代码侧三处例外（`确认删除`、`无状态`、`上游失败`）已在 `DESIGN.md` §19 登记。文档侧只剩词义对照与历史记录，按交底「历史文档不回写」保留：`DESIGN.md:132/276`（用词说明与例外登记）、`docs/GLOSSARY.md:231`（上游错误词义）、`docs/ACCEPTANCE.md:21`（票 13/14 的旧验收描述，下波可顺手改成「撤销全部」）、`docs/DECISIONS.md:1236`（决策历史）。`[var(--…)]` 不在旧写法清单里，按规范 0.4 不算裸值。
- [x] **④`responsive_matrix.mjs` 加了 1920 一档，看过超宽屏。** 六档 375 / 640 / 768 / 1024 / 1536 / 1920；合并后实跑 `PASS 61 · FAIL 14 · 共 75`（报告 `evidence/w13/104/matrix/report.md`），1920 的五项全部 PASS：`login.1920`（提交按钮 y=639…675，视口高 1080）、`shell.1920`（侧栏常驻且 240↔64 折叠正常）、`topbar.1920`（四项操作可见并完成一次真实点击）、`table.1920`（表格 scroll/client=2221/1614、操作列滚动前后可达）、`dialog.1920`（448×619、overflow-y=auto）。逐页截图目检：无横向溢出，表格铺满宽度。**但「没有被拉宽的控件或空洞」按字面未完全做到**：列表页工具条搜索框与上游详情双列表单随视口拉宽、设置页卡片行右侧留白；这是规范 14.4「1536+ 加结构、不靠拉宽」整波未实施，列表页归票 103、跨页布局需另票，已列「偏离与待裁定」1。
- [x] **⑤`ops/README.md` 的门禁清单与实际一致。** `repo-gate-list-consistency` 1/1 PASS（`ops/verify.ps1`、`ops/verify.sh`、`.github/workflows/ci.yml` 引用的检查脚本一致，共 17 个，已登记差异 1 条 `nightly_browser_audit.mjs` 只在 CI 夜间任务）；README 的门禁表与默认计划逐行核对，后端 pytest、前端单测、ui-foundation 三处数字按合并后实测更新。
- [x] **⑥设计登记第 20 节每条门禁的落点与存量数与实际一致。** 合并后实跑 `check-ui-foundation` 157/157：G-01 40 处 / 23 个文件（基线文件同为 40/23，103 未新增裸值）、G-02 存量 0、G-07 15 个文件、G-19 56 个文件、尺寸混排 1 处 / 1 个文件，与 §20 表逐条相同；G-12 由 `tabs.test.ts` 断言全绿；G-14 六档与矩阵 VIEWPORTS 一致。
- [x] **⑦Windows 版全量门禁全过。** 最终树合并后跑 `powershell -File ops/verify.ps1`（默认模式）：
  全部通过（22 项，模式：default），耗时表（ops/verify.ps1 结尾输出）：

  ```
  backend-ruff-check                       <1s  PASS
  backend-ruff-format                      <1s  PASS
  backend-mypy-ratchet                     <1s  PASS
  backend-import-lint                      <1s  PASS
  backend-schema-gates                      2s  PASS
  generated-contract                        3s  PASS
  repo-authz-gate                           4s  PASS
  repo-endpoint-inventory                   3s  PASS
  frontend-typecheck                        8s  PASS
  frontend-lint                             7s  PASS
  frontend-test                            12s  PASS
  frontend-contract-ui-foundation           4s  PASS
  frontend-contract-semantic-dirty          2s  PASS
  frontend-contract-flow-search            <1s  PASS
  frontend-contract-dependency-direction   <1s  PASS
  frontend-contract-dashboard-date          2s  PASS
  frontend-build                           10s  PASS
  frontend-bundle-check                     2s  PASS
  repo-route-audit                         <1s  PASS
  repo-terminology                          1s  PASS
  repo-gate-list-consistency               <1s  PASS
  backend-pytest                          897s  PASS
  ```
  合计约 16 分 30 秒（pytest 897s 占大头；前 21 道合计约 68s）。
  中途两次环境性失败与处理：①合并后首跑在 `backend-ruff-format` 红，两个文件（`api/src/l06_api/routers_apikeys.py`、`api/tests/integration/test_filter_counts.py`）来自票 103，按 lead 裁定 B 只做 `ruff format` 后转绿；②`frontend-build` 两次在 `remove C:/Users/microsoft/esp-tmp/esbuild-…: Access is denied` 失败，是 README 已登记的 agent 沙箱 + TEMP 目录 esbuild 自删临时文件问题（不是项目问题），换成干净的 `C:/Users/microsoft/esp-tmp2` 后 PASS。
- [x] **⑧逐页截图（1440×900 与 1920×1080，浅色与深色）。** `evidence/w13/104/pages/` 共 109 张：1440-light 28、1440-dark 27、1920-light 27、1920-dark 27；覆盖 18 条路由的全部页签/分区（含 4 个 404 页面、上游详情、公开模型编辑、登录页），另有 `1440-light-dialog-delete-upstream.png`；回滚强确认框（需输入「回滚」）截图 skip。合并后重截，列表页为票 103 的最终实现。

### 设计登记与规范条款对齐核对表

| 规范条款 | `DESIGN.md` 登记 | 实际落点 / 证据 |
| --- | --- | --- |
| 1 / 6.3 页面清单与唯一主操作 | §1 表 18 条 | `web/src/routes.ts` 与 `ops/checks/routes.json` 条数一致，`repo-route-audit` PASS |
| 2 / 3.2 token 差异与字号映射 | §2 表（只列不同项 + `text-2xs` = 规范 `text-xs`） | `web/src/index.css`、`web/src/lib/design-tokens.test.ts` |
| 5.3 / 7.3 阴影三档与焦点环 | §20「票 104 补的残留扫描」 | `check-ui-foundation` 新检查，157/157 |
| 6.2 页签条固定一行 | §6 配方段与 §18.2 `TabBar` 行 | `web/src/components/ui/tabs.test.ts`（G-12） |
| 6.7 筛选项后面显示命中数量 | §10「名称（N）」+ §18.2 `FilterSelect` | 票 103 实现；`filter-counts.test.ts`、`check-ui-foundation` |
| 6.7 列数上限 | §21.1 末段（规范默认值，不另登记） | 票 92 至 94、102 已按规范做 |
| 7.2 / 10.3 确认按钮写动词、确认分三档 | §8 确认清单 | `web/scripts/check-ui-foundation.mjs`、`ops/checks/interaction_audit.mjs` |
| 6.7 / 7.6 / 15.3 已选条件标签 | §18.2 `FilterTags` 行 | 票 92 至 94、103 |
| 6.8 / 11 看板比较行 | §11 环比段 | `web/src/components/dashboard/comparison.ts`、票 99 测试 |
| 8.2 页签条 | §6 / §18.2 | G-12 断言 |
| 10.4 保存文案 | §21.1 第 4 行 | 票 95 `SaveBar`；`check-ui-foundation` 保存文案断言 |
| 14.4 超宽屏加结构 | §20 G-14 六档 | 矩阵六档实跑；1920 布局现状见偏离 1 |
| 16.2 动效属性 | §20 G-02（存量 0） | `check-ui-foundation` 157/157 |
| 19.2 四态容器与最小集 | §20 G-07 等价做法 + §21.1 第 5 行 | `DataTable.emptyDescription` 15 个文件、`governance/panel.tsx` |
| 19.3 词表 | `docs/GLOSSARY.md` §9 | `repo-terminology --strict` PASS |
| 19.4 G-01 至 G-19 | §20 十九行 | 见验收 ⑥ 的实跑数字 |
| 18.3 目录映射与路由层 | §16 表 | `check-dependency-direction` 1/1 PASS（13 行 / 9 个文件） |
| 0.4 任意值与 4.2 尺寸混排 | §20 G-01、尺寸混排段 | 40/23 与 1/1，与基线文件一致 |

### 残留清理清单（改了什么、为什么、检查怎么跟着改）

| 残留 | 位置 | 处理 | 检查如何跟着改 |
| --- | --- | --- | --- |
| `rounded-[2px]`（token 最小 4px） | `web/src/components/dashboard/heatmap.tsx:313/314/360/361/383` | 改 `rounded-badge`（4px） | G-01 基线 41→40 处，`ui_bare_values_baseline.json` 同步收紧 |
| `shadow-xs`（越过三档） | `ui/dirty-field.tsx`、`ui/switch.tsx`、`layout/sidebar.tsx`、`index.css` 的 `--shadow-xs` 定义 | 改 `shadow-sm` / 删定义 | 新增检查断言 `index.css` 不再定义 `shadow-xs`、实现文件不再用 |
| 原语自画焦点环（`focus-visible:ring-*` / `outline-none`） | 12 处（async-combobox、command、hover-info、switch、toggle、checkbox、radio-group、notification-center ×3、runtime-status-links、`pages/logs.tsx:745`、`sheet.tsx:118`） | 全删，焦点由 `index.css` 全局 `:focus-visible` 2px 外描边 + offset 2px 提供 | 新检查把 `focus-visible:ring-*`、`focus-visible:outline-(hidden|none)` 列入禁写 |
| 旧侧栏宽度注释「w-18(72)」 | `web/src/index.css:22` | 注释改为 240 / 64 与折叠态 token | 无自动检查；由 §2 / §14.2 登记与评审兜 |
| 矩阵旧文案与错误期望 | `ops/checks/responsive_matrix.mjs`（五档→六档；登录宽 384/460/576→360/400/420；`acceptance/w7_login_gradient.mjs` 同步） | 按登录页实际实现改期望；`nightly_browser_audit.mjs`、`docs/ACCEPTANCE.md`、`docs/DELIVERY.md` 工具行同步 | 矩阵自身即检查；1920 档与 `login.widths` 实跑 PASS |
| 设计登记过期现状「ops_settings 子导航是手写 nav」 | `DESIGN.md` §20 G-12 与 §8.2 | 删除（票 96 已把运营设置、用户设置收进 `TabBar`） | G-12 由 `tabs.test.ts` 承担，§20 落点同步 |
| `docs/DELIVERY.md` 旧性能数字 | `docs/DELIVERY.md:113` | 按票 106 实测重写，并写清根因与结论 | 文档无自动检查；数字来源与脚本口径写进正文 |
| 旧响应式描述「五档矩阵」 | `docs/DELIVERY.md` 工具行、`docs/ACCEPTANCE.md` | 改六档；历史波次行里的五档记录保留为历史 | `docs/` 历史记录不回写（交底口径） |

### 负向自证

1. **新检查会失败**：临时加 `web/src/components/ui/zz-neg-probe.tsx`，写 `shadow-xs` 与 `focus-visible:ring-2` → `node web/scripts/check-ui-foundation.mjs` 退出码 1，输出 `FAIL - 阴影只有三档、焦点环只由全局外描边提供（规范 5.3、7.3、15.2；票 104 残留清理）: src/components/ui/zz-neg-probe.tsx（shadow-xs、focus-visible:ring-*）`；删除探针后 157/157 PASS。
2. **旧写法扫描不是空转**：上面 12 处焦点环与 3 处 `shadow-xs` 是在清理前真实命中、清理后归零；`恢复全部` 等负向断言由 `check-semantic-dirty` 50/50 看住。
3. **基线收紧有效**：`ui_bare_values_baseline.json` 从 41 处降到 40 处后，若再加一处 `rounded-[2px]` 会报「超出基线」；本次 103 未新增裸值，故无需再重算。

### 验证命令与结果（合并后的最终树）

- `npm run typecheck` → exit 0；`npm run lint` → exit 0。
- `npx vitest run` → `Test Files 99 passed (99)` / `Tests 801 passed (801)`。
- `node web/scripts/check-ui-foundation.mjs` → 157/157 PASS（G-01 40 处 / 23 文件；尺寸混排 1 处 / 1 文件）。
- `node web/scripts/check-semantic-dirty.mjs` → 50/50 PASS。
- `node ops/checks/terminology_audit.mjs --strict` → RESULT PASS（error 0 / warn 0 / 边界 0 / baseline 残留 0 / 资产 10/10 / 负向自证 5/5）。
- `node ops/checks/gate_list_consistency.mjs` → 1/1 PASS。
- `python -m pytest --collect-only` → 1725 tests collected。
- `node ops/checks/responsive_matrix.mjs` → 61 PASS / 14 FAIL / 75；FAIL 集合与合并前旧树完全相同（14 项，见偏离 2），1920 五项全 PASS。
- `powershell -NoProfile -ExecutionPolicy Bypass -File ops/verify.ps1` → 见验收 ⑦ 表格（22/22 PASS）。

### 截图与产物

- 逐页截图：`C:/Users/microsoft/worksapce/webdev/w13-integration/.scratch/system-overhaul/evidence/w13/104/pages/`（109 张，命名 `<宽>-<主题>-<页面>.png`；四个视口/主题分组数量见验收 ⑧）。
- 矩阵报告：`…/evidence/w13/104/matrix/report.md`、`report.json` 与六档截图（60 个文件）。
- 隔离站点日志：`…/evidence/w13/104/site/`。

### 偏离与待裁定

1. **1920 超宽屏的「加结构」没做**：矩阵 1920 五项全 PASS、无横向溢出，但列表页工具条搜索框、上游详情双列表单会随视口拉宽，设置页卡片行右侧留白；规范 14.4 要求 1536+ 加结构不靠拉宽，这需要改布局骨架与列表页（票 103 的文件），不属于 104 归属，需另票。**请维护者裁定是否另立布局票。**
2. **矩阵 14 项 FAIL 是既有环境问题**：合并前后 FAIL 集合完全相同，主要是离线站点造数链（`POST /api/v1/upstream-models` 等 30 秒超时，因基座网关离线时下发确认要等 `CONFIRM_DEADLINE_S=30`，`api/src/l05_service/runtime_status.py:36`）与 375 下的抽屉 / 公开模型入口检查；矩阵不在默认门禁，只在 CI 夜间 `browser-audit` report-only。非 104 引入，未修。
3. **`ruff format` 动了票 103 的两个文件**（`api/src/l06_api/routers_apikeys.py`、`api/tests/integration/test_filter_counts.py`）：只格式化、无逻辑改动，按 lead 裁定 B 执行，随本票提交；否则合入集成分支后全量门禁在 `backend-ruff-format` 红。
4. **单条删除公开模型 / 上游模型 / 连接密钥是否升为普通确认**：§8 现按 ADR-053 直接执行登记（单条、可逆），是否升档待维护者裁定；本票未改交互。
5. **票 101 的回填脚本 `--all` 口径未实现**（`api/scripts/backfill_log_result_kind.py` 不在 104 归属，票 106 回执已写明）；`docs/DELIVERY.md` 相关段落注明，待另票。
6. **票 97 的 `announceSaveFailed` 没有动作**：规范 10.2 要求错误提示带动作，但保存失败场景的可用动作只有「重试」，会与表单自身提交重复；§7 现登记「错误与警示类提示带一个动作（重试 / 查看详情）」，该调用点是否补动作待维护者裁定。
7. **票 103 按 lead 裁定 A 补的三个筛选下拉**（公开模型状态、上游模型状态、用户角色）在收尾核对表为「维护者复核」项，本票没有回退；设计登记口径已在 §10 / §18.2 覆盖。
8. **历史文档不回写**：`docs/plans/w13-ui-spec-alignment.md` 交底与 `docs/archive/*` 里的旧写法按交底口径保留，不参与全仓扫描（`DESIGN.md` §19 登记）。
9. **`docs/DELIVERY.md` 的工具说明**：回填脚本的 `--all` 口径写的是「未实现」，没在 104 里补脚本。

### 没验证

- Linux 侧 `ops/verify.sh` 没跑（本机无 Linux）；`--full`（PostgreSQL 测试库、钉住的基座网关二进制）与 `--perf` 没跑，默认模式 22 道已全过。
- 只在 Edge（Playwright `msedge`）上跑了截图与矩阵；Firefox、Safari 没验证；深色主题只目检截图，没有逐项量对比度。
- 1920 只看了截图与矩阵断言，没有做像素级布局评审；列表页筛选下拉在 1920 下的展开态没逐页截图（票 103 回执有 1440 展开态）。
- 键盘操作与屏幕阅读器朗读没验证；确认框、密码显示切换等交互细节由票 94 至 97 的回执覆盖。
- 矩阵 14 项 FAIL 的根因按日志判断，未逐个修复验证。
