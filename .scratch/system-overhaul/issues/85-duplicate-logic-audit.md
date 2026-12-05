# 85: 单逻辑多方实现审计（只读清单）

**What to build:** 只读审计，不改代码。按四类找「同一件事在多处各写一遍」：

1. 后端：同一业务规则 / 同一动作存在多条实现路径（例如同一判定在两处各写一遍、同一动作有多个等价端点）。
2. 前端：同一格式化、状态映射或词表在多处重复定义。
3. 同一个用户动作存在多个等价接口。
4. 前后端各写一遍同一校验。

每条给证据位置与行号、影响判断、合并建议（指明明唯一的来源），按「值得现在修 / 可排后 / 不建议动」三档分组，最后给出「只修三条先修哪三条」。

**Blocked by:** None (can start immediately)

**Status:** resolved

- [ ] 四类各有清单；某类确实没有发现时显式写「无」，不留空
- [ ] 每条都有可点开的证据位置与影响判断
- [ ] 完成三档分组，并给出只修三条的建议
- [ ] 不改代码（工作区 diff 为空）

## 回执（2026-12-05）

清单全文入库：`research/w11-duplicate-logic-audit.md`（四类：后端同一规则多路径 / 前端格式化与词表重复 / 同一动作多接口 / 前后端各写一遍校验）。

结果：**值得现在修 5 条**、**可排后 9 条**、**不建议动 7 项**（含「金额格式化已经是单点」「模型状态判定是正面样板」「契约生成物手写 union 是必要补丁」）。

只修三条的建议：①抽 `set_model_enabled` 单一服务函数（单条 PATCH / batch / 公开模型整页保存共用；现已被证实「关闭是否释放冷却」两套、batch 不 bump version、window_skip 丢失）；②前端单行启停统一走 `useAvailabilityMutation`，并让 `patchPayloadOf` 不再无条件带 `enabled`（后者会清掉 `disabled_by_upstream`，让连带关闭的自动模型永不恢复）；③时间格式化收敛到 `lib/time.tsx` 的 `formatDateTime`（审计页现在显示 UTC，差 8 小时）。

待用户裁定：⑤冷却状态色两份实现且已不一致（图标蓝、行底色琥珀），需设计先定「冷却=蓝还是琥珀」。

清单阶段本票不改代码（当时工作区 diff 为空）；本波按用户裁定落地了下面三条 + 冷却色。

## 实施回执（2026-12-05，用户裁定「审计 ①②③ 本波一起搞定」）

清单本身仍只读；以下三条是在同一波里落地的修复，提交见 w11/integration。

**① 后端启停单一路径**

- 新增 `api/src/l05_service/model_enablement.py`：`set_model_enabled(session, row, enabled) -> window_skip` 统一改 `enabled`、上游模型连带同步直连公开模型、公开模型清 `disabled_by_upstream`、启用时解除托管冷却并返回 window_skip、末尾 `bump` 一次版本。
- `api/src/l05_service/model_batch.py`（enable/disable 合并调用；cooldown/release 也补 `bump`）、`api/src/l05_service/upstream_model_update.py`（单条 PATCH，去掉结尾重复 bump）、`api/src/l06_api/routers_models.py`（公开模型整页保存，去掉内联写字段与重复 bump）三处改调同一函数。
- 裁定：**关闭不碰冷却**（closed 求值时已压过 cooling，启用必然解除）——批量关闭不再顺手删托管规则，这是本波唯一的行为变化；window_skip 提示三条路径一致。
- 测试：`test_disable_keeps_the_cooldown_rule_and_advances_the_version`（单条/批量都只 +1 版本、state=closed、规则保留，批量启用后规则删除）、`test_batch_cooldown_advances_the_row_version`、`test_full_save_that_leaves_enabled_alone_keeps_the_cascade_marker`。

**② 前端同一启停两条路径**

- `web/src/components/upstreams/models-panel.tsx` 删掉本地 toggle mutation，行内关闭/启用改走 `useAvailabilityMutation`（window_skip 提示、`availability-rules` 失效回来）。
- `web/src/components/models/public-model-form.ts` 的 `patchPayloadOf(form, baseline)`：enabled 只有真脏才带；`public-model-editor.tsx` 新建传 `null`、编辑传 baseline。后端见到 enabled 会清 `disabled_by_upstream`，原先无条件携带会让被上游连带关闭的自动公开模型在任意一次「只改备注」保存后永久恢复。
- 测试：`public-model-form.test.ts` 4 例（脏/干净/新建）。

**③ 时间格式化收敛**

- `web/src/lib/format.ts` 删除 `fmtTime`（只切 ISO 字符串、不做时区换算，审计页因此差 8 小时）；`fmtMs` 改一行转发 `formatDateTime(ms, "local")`。
- `pad2` 唯一来源移到 `web/src/lib/time.tsx`，另 4 处副本（`components/models/availability.ts`、`components/time-range-picker/window.ts`、`components/time-range-picker/time-range-picker.tsx`、`lib/time-range.ts`）改 import。
- `web/src/pages/audits.tsx` 两处改 `formatDateTime(isoMs(...), useTimezone().mode)`。
- 测试：`format.test.ts` 增加 fmtMs ≡ formatDateTime 等价、审计 UTC 口径、fmtTime 不存在三组断言。

**④ 冷却语义色（实施回执里待裁定的第 ⑤ 条）**

用户裁定按既定黄色语义色走：`web/src/components/ui/status-icon.tsx` 的 `STATUS_TONES.cooling` 由 info 改 warning（与行底色 `modelRowTone`、协作徽章 `availabilityTone` 一致），standby 仍中性灰；`web/scripts/check-ui-foundation.mjs` 断言同步改为 `text-warning-text`。

**门禁与验收（2026-12-05）**

- 定向：affected pytest 6 个文件全绿；cd web 的 typecheck / lint / vitest（77 files / 586 tests）/ check-ui-foundation 145/145 / check-semantic-dirty 50/50 全绿。
- 整批 `ops/verify.sh`（default，HEAD=5cbb62a）：**20/20 PASS**，其中 backend-pytest 935s、frontend-test 11s、frontend-build 10s。
- 部署 3700（`docker compose -p slipstream-git` 重建，health 200，配置 valid）后 Playwright 实测：
  - 上游模型表「公开状态」列实为「● 公开 + 显式隐藏按钮」；点隐藏 → 行变「● 仅内部 + 公开按钮」，公开模型页被连带关闭的自动行显示「启用」（即已关闭）；点公开 → 恢复公开、自动行回到启用。全程 0 console error。
  - 冷却图标 class 含 `text-warning-text`、悬浮「冷却中，2026-12-05 11:14:51 后解除」；单条 PATCH 冷却版本 +1、解除后 state=normal 版本再 +1。
  - 审计页第一行 API 返回 `2026-12-04T22:07:03.871Z` → 页面显示 `2026-12-05 06:07:03`（+8h，时差已修）。
  - `/dashboard`、`/models`（三个页签）、`/logs`、`/audits`、`/users`、`/upstreams`、`/settings` 九页 console 0 error。
- 证据截图：`.scratch/shots/public-toggle.png`（隐藏/公开按钮）、`.scratch/shots/cooling-tone.png`（琥珀冷却图标与行底色）、`.scratch/shots/logs-order.png`（新列顺序）。

