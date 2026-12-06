# 95: 表单页：保存位置、必填、密码切换

**What to build:** 整页保存的三个页面（上游详情、公开模型、网关策略）的保存移到贴底常驻的操作栏，页头不再放保存；页内分区自带独立保存的不套这个设计；表单加必填星号与顶部说明；密码与密钥值输入框有显示切换；去掉模型探测视图的宽度动画。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §5.1（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 91（原语）；93、94（要改它们文件里的对话框）

**Status:** resolved (2026-12-06)

- [x] 上游详情、公开模型页、网关策略的整页保存移到了贴底常驻的操作栏（右侧保存，左侧是次要动作或未保存摘要）；页头不再有保存
- [x] 运营设置的三个分区、价目页签的三张表、用户设置的显示名保持各存各的，没有多出页面底栏；抽屉与对话框里的保存没动
- [x] `Field` 有 `required`，标签后显示星号；有必填字段的表单顶部写「* 为必填项」；上游详情、公开模型、网关策略三个分区、新建用户、新建角色、上游模型抽屉、改密码对话框都补了
- [x] 改密码对话框的 3 个密码框、上游密钥面板的 2 个密钥值输入框有显示切换
- [x] `model-probe-view.tsx` 的 `transition-[width]` 去掉，G-02 检查里这一处存量删掉
- [x] 截图：上游详情、公开模型页、网关策略整页（看得到底栏），浅色与深色
- [x] 改到的页面顺手做完交底 0.4 的四件事
- [x] 不加确认框（归票 97）
- [x] 类型检查、lint、单元测试、前端静态检查、全量门禁通过

## 回执（w13-t95，2026-12-06）

分支 `w13/95`；提交 `2b8bbe2`（实现）、`2af384d`（合并集成分支）、`e94d0d0`（补做交底 §0.4）、本回执提交。证据目录 `C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/95/`（共享，不入库）。

### 1. 这一票让用户做完哪件事

- 上游详情、公开模型、网关策略三处整页表单的保存从页头搬到**贴底常驻操作栏**：右侧主保存，左侧是本页次要动作（上游详情「测试连接」、网关策略「试运行校验」）或未保存摘要；表单内容在操作栏上方独立滚动，操作栏始终贴在窗口底部，长表单不再把它挤出屏幕。
- 有必填字段的表单顶部写「* 为必填项」，对应字段标签后带星号；名称为空、改密三个框没填完等非法输入，在字段下方写清哪一步、为什么、怎么办；保存按钮禁用时悬停写明先填什么。
- 改密码对话框 3 个密码框、上游密钥面板 2 个密钥值输入框都能显示/隐藏明文，切换按钮不改变输入框宽度。
- 模型探测进度条不再动画宽度（G-02）。

### 2. 做了什么（按提交）

**`2b8bbe2` 三处整页保存 + 必填 + 密码切换 + 动效**

- 原语：`web/src/components/ui/field.tsx` 新增 `RequiredMark`（标签后星号）与 `RequiredFieldsNote`（表单顶部「* 为必填项」）；`web/src/components/ui/dirty-field.tsx` 新增 `SaveBar`（贴底常驻操作栏）；新增 `web/src/components/ui/password-input.tsx`（Input + 显示/隐藏 IconButton，内置 `aria-label`/`aria-pressed`，输入框 `pr-10` 预留图标位，切换不改宽度）。
- 三处整页保存：`web/src/pages/upstream_detail.tsx`、`web/src/components/models/public-model-page.tsx`、`web/src/pages/gateway-policies.tsx` 改为「填满视口 + 内容区内部滚动 + 操作栏是 flex 固定项」（与网关策略原有骨架一致，规范 6.3 表单页「内容区滚动，操作栏固定」）；页头保存移除。
- 必填：上游详情连接信息、公开模型、网关策略（流量策略分区 4 个 `Field required`）、新建用户、新建角色、上游模型抽屉、改密码对话框；`web/src/components/models/field.tsx` 的模型抽屉专用 Field 也支持 `required`。
- 密码切换：改密 3 框、密钥面板单条添加/替换 2 框走 `PasswordInput`。
- 动效：`web/src/components/upstreams/model-probe-view.tsx` 去掉 `transition-[width]`，G-02 登记同步删掉。
- 检查：`web/scripts/check-ui-foundation.mjs` 新增「表单页保存与必填」检查、公开模型检查改贴底栏语义、清空 G-02 存量；`web/scripts/check-semantic-dirty.mjs`、`ops/checks/acceptance/w7_member_table.mjs`、`ops/checks/acceptance/w7_upstream_identity.mjs`、`ops/checks/responsive_matrix.mjs` 的「页头保存」断言改成 `[data-slot="save-bar"]`；新增浏览器验收 `ops/checks/acceptance/w13_t95_form_pages.mjs`（隔离站点，照 `w13_t93_list_alignment.mjs`）。

**`2af384d` 合并 `w13/ui-spec-alignment`**：无冲突；合并后 `app-shell.tsx` 的 page padding 未变（仍 `px-4 py-6 sm:px-6 lg:px-8 lg:py-8`）。

**`e94d0d0` 交底 §0.4 四件事**

- 状态徽章：`public-model-page.tsx`、`policies-tab.tsx`、`shared.tsx`、`connection-tab.tsx`、`upstream-model-drawer.tsx`、`model-probe-view.tsx` 共 14 处状态 `Badge` 改 `StatusBadge`（分类标签如协议、来源、参数来源仍是 `Badge`）。
- 错误提示带动作：`gateway-policies.tsx` 的「配置未通过校验」「校验请求失败」、`upstream-model-drawer.tsx` 的「兑入失败」「绑定成功但回填失败」「解除绑定失败」都补了「重试」；密钥测试、逐把测试原有「重试」保留。
- 手写「保存中…」+禁用：密钥面板 4 个对话框按钮、改密按钮统一走 `Button loading/loadingLabel` 并写明禁用原因（`title`）；抽屉/对话框沿用脏表单原语的 loading 语义。
- 视觉裸值：`policies-tab.tsx` 4 处 `min-h-[72px]/[56px]` 换成尺寸刻度 `min-h-18/min-h-14`，`dirty-field.tsx` `h-[22px]` 换 `h-5.5`，G-01 基线由 50 处/26 文件收紧到 45 处/24 文件。

改动文件（24 个）：原语 5（`ui/field.tsx`、`ui/dirty-field.tsx`、`ui/password-input.tsx` 新增、`models/field.tsx`、`governance/gateway-policies/shared.tsx`）、三处页面 3（`pages/upstream_detail.tsx`、`pages/gateway-policies.tsx`、`models/public-model-page.tsx`）、表单与徽章 9（`upstreams/connection-tab.tsx`、`upstreams/keys-panel.tsx`、`upstreams/model-probe-view.tsx`、`models/upstream-model-drawer.tsx`、`users/change-password-dialog.tsx`、`users/create-user-dialog.tsx`、`users/edit-user-dialog.tsx`、`roles/role-drawer.tsx`、`governance/gateway-policies/policies-tab.tsx`）、检查与验收 7（`web/scripts/check-ui-foundation.mjs`、`web/scripts/check-semantic-dirty.mjs`、`ops/checks/acceptance/w13_t95_form_pages.mjs` 新增、`w7_member_table.mjs`、`w7_upstream_identity.mjs`、`ops/checks/responsive_matrix.mjs`、`ops/checks/ui_bare_values_baseline.json`）。

### 3. 验证了什么（命令与结果）

| 验证 | 命令 | 结果 |
|---|---|---|
| 类型检查 | `cd web && ./node_modules/.bin/tsc --noEmit` | 通过（exit 0） |
| lint | `cd web && ./node_modules/.bin/eslint src` | 通过（exit 0） |
| 单元测试 | `cd web && ./node_modules/.bin/vitest run` | 97 个文件、791 个测试全过（门禁 frontend-test） |
| 前端静态检查（原语/动效/裸值） | `cd web && node scripts/check-ui-foundation.mjs` | 152/152 通过；G-01 45 处/24 文件（基线 45）、G-02 0 处 |
| 脏表单检查 | `cd web && node scripts/check-semantic-dirty.mjs` | 50/50 通过 |
| 浏览器验收 | `node ops/checks/acceptance/w13_t95_form_pages.mjs --web-root C:/Users/microsoft/worksapce/webdev/w13-tmp/build95 --out C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/95` | 5/5 PASS（Edge，1440×900，隔离站点 3925/3926，临时 SQLite） |
| 全量门禁 | `cd C:/Users/microsoft/worksapce/webdev/w13-worktrees/t95 && powershell -NoProfile -File ops/verify.ps1` | 22 项全 PASS（首轮曾因脚本改写文件带 CRLF 在 frontend-test 失败；把 7 个文件复原为 LF 后通过，日志 `C:/Users/microsoft/worksapce/webdev/w13-tmp/verify95e.log`） |

浏览器验收实测（`report.md`）：

- 三页贴底操作栏（浅+深共 6 张）几何一致：`x=268 y=823 w=1144 h=45`，栏下方只剩外壳的 32px 页面底边距、不再露出滚动内容；全页 `[data-slot="header-save"]` 计数 0。
- 必填：上游详情「顶部说明 + 1 个星号」、公开模型「顶部说明 + 1 个星号」、网关策略「顶部说明 + 2 个星号」（打开重试开关后出现第二个必填项）。
- 改密：3 个密码框 + 3 个显示切换；切换前后密码框宽度差 <1px（脚本断言），对话框稳定宽度 398px；保存按钮禁用时文案「先填完这一页的密码输入框」。

### 4. 截图路径

- `C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/95/upstream-detail-light-1440x900.png` / `upstream-detail-dark-1440x900.png`
- `.../public-model-light-1440x900.png` / `public-model-dark-1440x900.png`
- `.../gateway-policies-light-1440x900.png` / `gateway-policies-dark-1440x900.png`
- `.../change-password-dialog-light-1440x900.png`
- 报告 `.../report.md`；负向自证 `.../negative-proof.txt`；贴底栏 32px 缝隙排查截图 `.../probe/bottom-clip.png`

### 5. 负向自证（证据 `negative-proof.txt`，脚本 `C:/Users/microsoft/worksapce/webdev/w13-tmp/proof95.sh`）

每一步都「改坏 → 跑 check-ui-foundation → 复原」，基线 152/152 通过：

| 自证 | 改坏什么 | 结果 |
|---|---|---|
| proof1 | 删掉公开模型页的 `<RequiredFieldsNote />` | exit=1：「src/components/models/public-model-page.tsx 缺表单顶部「* 为必填项」说明」 |
| proof2 | 把改密对话框 `<PasswordInput` 换回 `<Input type="password"` | exit=1：「改密对话框必须使用 PasswordInput 原语」 |
| proof3 | 给探测进度条加回 `transition-[width]` | exit=1：「G-02 出现未登记的违规动效：src/components/upstreams/model-probe-view.tsx:71 transition-[width]」 |
| proof4 | 把保存区塞回上游详情页头（插 `data-slot="header-save"`） | exit=1：「上游详情页头不得再渲染保存区（保存固定在底部操作栏）」 |
| 复原 | 全部还原 | exit=0：152/152 checks passed |

G-01 收紧由既有棘轮检查兜底（只减不增，基线已是 45 处）；G-02 存量删除后 `G02_STOCK = []`，再出现即失败。

### 6. 与交底不同、待维护者定、设计登记

1. **页面骨架多做了一步**：交底只说「保存移到贴底」，但 sticky 底栏会落在 `main` 的 content-box 底，栏下方 32px（`app-shell.tsx:78` 的 `lg:py-8`）继续露出滚动内容（证据 `probe/bottom-clip.png`）。按规范 6.3「表单页内容区滚动、操作栏固定」与 6.4「页面边距只由外壳提供」，把上游详情、公开模型改成与网关策略一致的「填满视口 + 内部滚动 + 固定操作栏」；没有用负 margin 去抵消外壳 padding。`app-shell.tsx` 属票 96 范围，未动；如果维护者希望由外壳统一提供固定操作栏槽位，需要 96 或后续票裁定。
2. **新增原语与范围外文件**（0.3 归属表未列，需确认）：`web/src/components/ui/password-input.tsx`（新增）、`web/src/components/upstreams/connection-tab.tsx`、`web/src/components/governance/gateway-policies/policies-tab.tsx`、`shared.tsx`、`web/src/components/models/field.tsx`、`web/src/components/users/create-user-dialog.tsx`（票面写「users-panel.tsx 的新建用户对话框」，93/94 后对话框已在独立文件，只改该文件，未动 users-panel 列表）。
3. **设计登记**：建议在「原语清单」补 `PasswordInput`（用途、`aria-pressed` 语义、`pr-10` 预留位）与 `SaveBar`（贴底常驻操作栏的原语归属）；本回执不直接改 DESIGN.md。
4. **网关策略三个分区的必填**：必填字段只存在于「流量策略」分区（4 个），护栏与 MCP 分区没有必填字段；「* 为必填项」按页面级一条统一说明（三个分区之上），切到无必填的分区也可见。如果要求按分区各自显示，需要改成各分区自带说明。
5. **范围外未改、留给后续票**：票 97 的确认框没加；运营设置的三个分区、价目页签三张表、用户设置显示名没有加页面底栏（这些文件本票未改）；抽屉宽度 `w-[min(820px,calc(100vw-2rem))]`（`upstream-model-drawer.tsx:598`）是响应式公式，G-01 仍计入 2 处，需要设计 token 才能清掉，本票未硬改。
6. **行号**：票与交底里的行号是 2026-12-06 核对的，实际改动按内容定位（如交底 §5.1 的保存按钮行号在本票改动后已变化）。

### 7. 没验证

- 后端只跑了 `ruff check`（门禁内 PASS）；`ruff format` 没跑（按分工由 lead 收尾统一处理）。
- 没重建 `web/dist`、没部署、没碰 3700/3600/8000 实例。
- `ops/checks/responsive_matrix.mjs` 的「页头保存→贴底保存栏」断言改动没有整套跑（该套件不在 `ops/verify.ps1` 里；只做了 `node --check` 语法检查）——没验证。
- 改密只验证了对话框 UI（3 个 `PasswordInput`、星号、切换不改宽度、禁用原因）；没有真的提交改密（避免改测试账号密码）——接口端到端没验证。
- 深色截图只覆盖三页整页；对话框/抽屉的深色没截图。
- 浏览器只验了 Edge 1440×900；其它视口与其它浏览器没验证。
