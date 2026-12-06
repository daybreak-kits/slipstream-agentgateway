# 97: 反馈与确认：确认清单、用词、进行时按钮

**What to build:** 确认清单按 ADR-053 修订：批量删除、重置密钥与密码加确认并写明影响条数，回滚升为强确认；确认按钮写动词；脏字段的「恢复」改「撤销」；手写的进行时按钮改用 `Button` 的 `loading`。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §5.2（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 95；96（96 和它都会改 `web/src/pages/settings.tsx`）

**Status:** resolved (2026-12-06)

- [x] 批量删除上游渠道、批量删除公开模型与上游模型、密钥面板的批量删除（批量测试不加确认）、重置连接密钥、重置密码：先弹确认，写明影响条数
- [x] 回滚到旧版本是强确认，要输入「回滚」二字
- [x] 可逆的操作没有多出确认框
- [x] 「确认删除」改「删除」，「确认回滚」改「回滚」；`ConfirmDialog` 的确认文案是必填，不再默认「确认」
- [x] 脏字段的「恢复」「恢复全部」改成「撤销」「撤销全部」；列设置的「恢复默认」没动
- [x] 手写的「保存中…」加禁用改用 `loading`（交底 5.2 第 4 步列的六处）
- [x] 盯旧文案的检查与验收脚本改掉；只为 W7 的回执跑过、以后不再跑的脚本删掉并在回执里列出
- [x] 截图：批量删除的确认框、回滚的强确认框（1440×900，浅色与深色）
- [x] 改到的页面顺手做完交底 0.4 的四件事
- [x] 类型检查、lint、单元测试、前端静态检查、全量门禁通过

## 回执（w13-t97，2026-12-06）

分支 w13/97；提交 52e611c（实现 + 检查 + 浏览器验收）、合并 w13/ui-spec-alignment（Already up to date，集成 HEAD 仍 95bec17）、本回执提交。证据目录 C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/97/（共享，不入库）。

### 1. 这一票让用户做完哪件事

用户在删除一批上游渠道/公开模型/上游模型/密钥、重置连接密钥、重置他人密码之前，会先看到一个确认框：写明**会影响几条**、后果是什么，确认按钮只写动词（删除/重置密钥/重置密码），取消在左、默认焦点在取消；回滚配置这种影响面大的操作升为强确认，必须亲手输入「回滚」二字才能提交，未输入时确认按钮禁用并写明原因。可逆的启用/关闭/批量测试/保存不再多弹一层。脏字段的「恢复/恢复全部」改叫「撤销/撤销全部」；保存按钮的进行时统一用 Button 的 loading，不再手写「保存中…」。

### 2. 做了什么（按提交）

**52e611c 确认清单 + 用词 + 进行时按钮 + 检查**

- 原语 web/src/components/ui/confirm-dialog.tsx：confirmLabel 改必填（删掉默认「确认」）；新增 requireInput（强确认要输入的短语）：输入框带可见 label 与「这是强确认…」说明，输入不匹配前确认按钮 disabled，并用 title/aria-describedby 写禁用原因（规范 7.5）；危险确认默认落焦点仍是取消（规范 10.3）。
- 普通确认（写明影响条数与后果，confirmLabel 只写动词）：
  - 上游渠道批量删除 web/src/pages/upstreams.tsx：标题「删除选中的 N 个上游渠道？」，写明连带删除密钥/上游模型/探测记录、被引用整批拒绝、不可逆。
  - 公开模型批量删除 web/src/components/models/public-models-tab.tsx：标题「删除选中的 N 个公开模型？」，写明调用这些公开名的路由立即失效。
  - 上游模型批量删除 web/src/components/models/upstream-models-tab.tsx：标题「删除选中的 N 个上游模型？」，写明被公开模型引用时整批删不掉。
  - 密钥面板批量删除 web/src/components/upstreams/keys-panel.tsx：标题「删除选中的 N 把密钥？」，写明使用这些密钥的请求会失败、上游至少保留一把；批量测试不加确认。
  - 重置连接密钥 web/src/pages/client_keys.tsx：标题「重置「名称」的密钥？」，写明 1 把、旧材料立即失效、使用它的客户端会收到 401、新密钥只显示一次。
  - 重置他人密码 web/src/components/users/users-panel.tsx：标题「重置用户「名称」的密码？」，写明 1 个账号、旧密码立即失效、已有会话全部注销、需告知本人；确认后才打开设置新密码对话框（不嵌套 AlertDialog，沿用仓库把 ConfirmDialog 挂在弹框外的惯例）。
- 强确认：web/src/pages/config_revisions.tsx 回滚，confirmLabel 为「回滚」、requireInput 为「回滚」，描述写明覆盖当前生效配置、回滚会生成新版本留档；去掉原文「可再次回滚撤销」的误用词（规范 9.4）。
- 单把删除按钮文案：「确认删除」改成「删除」（web/src/pages/upstreams.tsx、web/src/pages/upstream_detail.tsx）；「确认回滚」改成「回滚」。
- 可逆操作不加确认：批量启用/关闭、批量测试、启用/关闭用户、保存、导入价目。
- 用词：web/src/components/ui/dirty-field.tsx 的「恢复」改成「撤销」、「恢复全部」改成「撤销全部」、resetLabel 默认「撤销该项」；web/src/lib/icons.ts 的 undo/restore 注释按规范 9.4 区分；web/src/pages/ops_settings.tsx、web/src/components/ops-settings/connection-addresses.tsx、web/src/components/users/edit-user-dialog.tsx、web/src/components/roles/role-drawer.tsx、web/src/components/models/public-model-page.tsx 共 15 处 resetLabel 改「撤销X」；upstream_detail.tsx 危险区「不可撤销」改成「删除后无法恢复」。列设置「恢复默认」、恢复连接等不是本票语义，未动。
- 进行时按钮改 Button loading：web/src/components/pricing/cache-prices.tsx、web/src/components/pricing/price-json-view.tsx、web/src/components/pricing/upstream-prices.tsx、web/src/components/ui/dirty-field.tsx 的 DirtySaveButton（删手写 Spinner 分支）；change-password-dialog.tsx、web/src/pages/settings.tsx 票 95/96 已是 loading。
- 交底 §0.4 四件事（改到的页面顺手做）：①状态徽章：config_revisions.tsx 两处状态、upstream-prices.tsx 启用状态换 StatusBadge；分类/类型/计数标签仍是 Badge。②手写进行时：本票范围内清零（grep 只剩 loadingLabel 与摘要状态行）。③裸值：未新增，G-01 仍 45 处/24 文件。④错误提示：价目两处保存失败 toast 补「重试」（规范 10.2）；price-json-view 用就地 Alert 不重复弹 toast；其余错误走 announceSaveFailed 无动作，见第 6 节。
- 检查：web/scripts/check-ui-foundation.mjs 新增 4 组票 97 检查（确认框源码契约/确认清单/回滚强确认/按钮 loading）并更新旧提示；web/scripts/check-semantic-dirty.mjs 改「撤销」断言并新增 DirtySaveButton 走 loading 的源码契约；ops/checks/acceptance_browser.mjs、ops/checks/responsive_matrix.mjs、ops/checks/acceptance/w7_member_table.mjs 的「恢复全部」改「撤销全部」。
- 新增浏览器验收 ops/checks/acceptance/w13_t97_confirms.mjs（隔离站点 + 临时 SQLite + Edge 1440×900，照 w13_t95_form_pages.mjs；浅/深各一轮，只点取消不真正执行删除/回滚/重置）。

### 3. 验证了什么（命令与结果）

| 验证 | 命令 | 结果 |
|---|---|---|
| 类型检查 | cd web && ./node_modules/.bin/tsc --noEmit | 通过（exit 0） |
| lint | cd web && ./node_modules/.bin/eslint src | 通过（exit 0） |
| 单元测试 | cd web && ./node_modules/.bin/vitest run | 97 个文件、791 个测试全过 |
| 前端静态检查 | cd web && node scripts/check-ui-foundation.mjs | 156/156 通过；G-01 45 处/24 文件（基线 45）、尺寸混排 1 处 |
| 脏表单检查 | cd web && node scripts/check-semantic-dirty.mjs | 50/50 通过 |
| 术语审计 | node ops/checks/terminology_audit.mjs | RESULT PASS（error 0 · warn 0 · 边界 0 · 负向自证 5/5） |
| 浏览器验收 | node ops/checks/acceptance/w13_t97_confirms.mjs --web-root C:/Users/microsoft/worksapce/webdev/w13-tmp/build97 --out C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/97 | 8/8 PASS（Edge，1440×900，隔离站点 API 3927/web 3928，临时 SQLite） |
| 全量门禁 | cd <工作树> && powershell -NoProfile -File ops/verify.ps1 | 22 项全 PASS（backend pytest 873s，其余均 <10s） |

浏览器验收实测（report.md）：

- 批量删除（/upstreams 勾选 2 行）：弹窗标题「删除选中的 2 个上游渠道？」，正文含「这 2 个上游渠道的全部密钥」「不可逆」，确认按钮文本就是「删除」；弹窗宽 448，截图为浅/深两张。
- 回滚强确认：点版本详情 →「回滚到此版本」→ 弹窗「回滚到版本 …」，确认按钮「回滚」初始 disabled 且 title 写「请先输入「回滚」」；输入「确认」仍 disabled；输入「回滚」后 enabled；浅/深各一张。
- 可逆对照：勾选后点「批量启用」直接执行（出现 toast「批量启用完成」），全程没有 alertdialog。
- 重置连接密钥/重置他人密码：确认框分别写明「1 把密钥」与「1 个账号」，按钮「重置密钥」「重置密码」。
- 错误提示：价目行内保存被模拟 500 后，toast 为「保存失败 / bge-m3：验收模拟保存失败 / 重试」。
- 全部确认框都断言：取消在左、危险在右、危险按钮用 danger 变体、默认焦点落在「取消」（符合规范 10.3）。

### 4. 截图路径

- C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/97/batch-delete-confirm-light-1440x900.png
- .../batch-delete-confirm-dark-1440x900.png
- .../rollback-strong-confirm-light-1440x900.png
- .../rollback-strong-confirm-dark-1440x900.png
- .../pricing-save-failed-retry-light-1440x900.png
- 报告 .../report.md；负向自证日志 .../negative-proof-a.log 到 negative-proof-d.log

### 5. 负向自证（改坏 → 检查失败 → 复原 → 通过）

每一步只改一处、跑对应检查、记录失败行，然后复原并复跑确认通过；基线 156/156、50/50：

| 自证 | 改坏什么 | 失败证据 | 复原后 |
|---|---|---|---|
| a | confirm-dialog.tsx 给 confirmLabel 加回默认「确认」并改成可选 | check-ui-foundation exit=1：FAIL - ConfirmDialog：确认文案必填、强确认要输入短语 / 确认框源码契约 缺少：confirmLabel: string（155/156） | 156/156 |
| b | dirty-field.tsx 可见按钮文案「撤销」改回「恢复」 | check-semantic-dirty exit=1：脏字段的「恢复」必须改叫「撤销」、dirty-field.tsx 不应再有「恢复」字样（48/50） | 50/50 |
| c | upstreams.tsx 批量删除按钮改回直接 batch.mutate（去掉 setBatchDeleteOpen(true)） | check-ui-foundation exit=1：上游渠道批量删除确认 缺少：setBatchDeleteOpen(true)（155/156） | 156/156 |
| d | config_revisions.tsx 去掉 requireInput 为「回滚」 | check-ui-foundation exit=1：回滚强确认 缺少：requireInput="回滚"（155/156） | 156/156 |

### 6. 与交底不同、待维护者定、设计登记

1. **设计登记要改（本票未改 DESIGN.md，0.3 不归本票）**：DESIGN.md §8「确认清单」（108–113 行）改成 ADR-053 口径——普通确认：批量删除上游渠道/公开模型/上游模型、批量删除密钥（写明把数）、重置连接密钥、重置他人密码（写明 1 个账号、旧密码失效、会话注销），并在确认框里写明影响条数；强确认：回滚配置要输入「回滚」；可逆操作照旧无确认。第 124 行用词条改为「撤销=把没保存的改动改回已保存值；回滚不再叫撤销」。§8 里五处「放弃修改？」草稿守卫（ADR-044）不受影响。
2. **单把删除没有加确认**：上游渠道/上游模型/公开模型/连接密钥的单条删除票面清单未列（ADR-053 只列批量删除与重置），按票面执行；是否也升确认请维护者定。
3. **重置密码只对「给他人重置」加确认**：自己改密要验证旧密码、属于自助改密，不加确认；确认框放在 ChangePasswordDialog 之前而不是嵌在对话框里，避免 Radix DismissableLayer 叠层。
4. **DirtySummary 的「保存中…」保留**：它是状态行不是按钮（规范 7.3 只要求按钮走 loading），所以仍是 Spinner + 文本；按钮级的 DirtySaveButton 已改 loading。
5. **announceSaveFailed 没有「重试/查看详情」动作**（web/src/lib/save-feedback/announce.ts，共享文件不在 0.3）：规范 10.2 要求错误与警示提示带动作，本票只在价目两处保存失败补了「重试」，其余错误路径的差距留给维护者统一裁定。
6. **ops/checks/interaction_audit.mjs 未改**：交底举例说注释里的「确认删除」要顺手改，但该例子仍与实际一致——playground 会话删除的行内二次确认 aria-label 就是「确认删除」，且审计靠 /^(确认|确定)/ 识别行内确认并跳过点击；改成「删除」会让审计误报「危险操作没有二次确认」并可能真的执行删除。
7. **W7 验收脚本未删**：docs/ACCEPTANCE.md §0.2 仍把 w7_* 列为验收矩阵，票 95/96 这两波还改过其中两个（w7_member_table、w7_upstream_identity），无法确认「以后不再跑」；若维护者确认可删，清单是 ops/checks/acceptance/w7_*.mjs（除被 docs 引用的 m4_retry_flow）。
8. **回滚按钮图标仍是 ACTION_ICONS.undo**：图标库没有 rollback 键，新增键要给 ACTION_TONES 补语义色，超出本票范围，待定。
9. **隔离站点没有基座网关**：任何真实保存/批量启用都会等 30 秒后 502（APPLY_FAILED「基座网关未确认新配置生效（基座网关离线）」），所以浏览器验收里「批量启用可逆无确认」用 page.route 在浏览器内返回成功，只验证 UI 行为；真实下发没验证。
10. **行号**：交底 §5.2 的行号是 2026-12-06 核对的，本票改动后已偏移，按内容定位。

### 7. 没验证

- 真实基座网关下的批量启用/关闭等成功下发：隔离站点网关离线（30 秒后 502），只验证了 UI 不发确认框；真实下发没验证。
- 真实执行删除/回滚/重置后的结果：浏览器验收一律点「取消」，避免改动隔离库；后端行为由后端单测覆盖，浏览器侧只验证确认框内容与交互；端到端没验证。
- 重置密码确认后真正进入改密对话框并保存成功：没验证（渲染路径与 ChangePasswordDialog 既有单测覆盖，未做浏览器端到端）。
- 深色主题只截了批量删除与回滚强确认两张（票面要求）；重置密钥/重置密码确认框只有浅色断言，深色没验证。
- 只验 Edge 1440×900；其它视口/浏览器没验证。
- 没重建仓库的 web/dist、没部署、没碰 3700/3600/8000 实例。
