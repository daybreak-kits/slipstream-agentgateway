# 单逻辑多方实现普查（Slipstream 只读审计）

先核对一个事实：你说的批量接口确实是现成的，但动词是 **PATCH** 不是 POST —— `PATCH /api/v1/public-models/batch`（`api/src/l06_api/routers_models.py:744`）、`PATCH /api/v1/upstream-models/batch`（`api/src/l06_api/routers_models.py:444`），请求体 `ModelBulk{ids, action}`（`api/src/l06_api/schemas.py:131-142`），落库决策统一在 `apply_model_batch`（`api/src/l05_service/model_batch.py:37`）。所以「隐藏」如果是行级布尔，正确做法是给 `ModelBulk.action` 加一个取值 + 在同一个 `apply_model_batch` 分支里处理（单条=ids 只有一个），**不是**新字段 + 新单条路由。下面这类问题系统里不止一处，而且有两处已经漂移出可见 bug。

---

## 一、值得现在修

### 1【后端·类①】模型 enable/disable/cooldown 有两套实现，副作用已经不一致
**证据**
- 批量：`api/src/l05_service/model_batch.py:106-126`（enable 分支 106-118、**disable 分支 119-126 额外调 `_release_row_cooldown`**）
- 单条：`api/src/l05_service/upstream_model_update.py:112-123`（同样 6 条语句、同样注释，**disable 时不释放冷却**）、:124-138（cooldown/release）
- 第三份（公开模型）：`api/src/l06_api/routers_models.py:824-834`（`row.enabled`、`disabled_by_upstream=False`、`enable_model_availability`、`apply_reason` 全部内联在路由里）
- 对照：**delete 是复用的**（`model_batch.py:97-100` 直接调 `crud.delete_upstream_model/delete_public_model`），说明这套重复不是有意的分层
**影响（已漂移，4 处）**
1. 批量「关闭」删掉托管冷却规则，单条「关闭」保留 → 同一动作两种状态；且前端两条路径都能触发（见第 2 条）
2. 批量写完全**不做 `bump(row)`**（`model_batch.py` 无 bump/version 相关代码行），单条写 `upstream_model_update.py:154`、`routers_models.py:847` 都 bump → 乐观锁在批量操作后失真
3. 批量 disable 丢弃了 `release_model_cooldown` 的返回（`_release_row_cooldown` 声明 `-> None`，`model_batch.py:33-34`），周期窗口内的 skip 提示永不下发
4. 同一规则三套措辞：「公开模型不支持冷却」（`routers_models.py:801` 用 `PUBLIC_MODEL_COOLDOWN_MESSAGE`）、`availability.py:192` 的常量、`model_batch.py:47` 的默认 `cooldown_error="成员没有冷却语义；请对上游模型设置冷却"`
**合并建议**：在 l05 抽一个 `set_model_enabled(session, row, enabled, *, allow_cooldown) -> window_skip`，单条 PATCH、batch、公开模型整页保存三处都只调它；删除策略、version bump、apply_reason 一并收进去。

### 2【前端·类③】同一行「关闭/启用」在两个文件里调两个不同 operation，反馈与副作用不同
**证据**
- 模型页：`web/src/components/models/upstream-models-tab.tsx:295-323` → `availability.mutate({action:"disable"})` → `setAvailability`（`availability.ts:344-386`），会拼 `window_skip.message`、enable/release 时 invalidate `availability-rules`
- 上游详情页：`web/src/components/upstreams/models-panel.tsx:98-109` 自己写 `controlPlane.models.updateUpstreamModel(id, {enabled:!model.enabled})`，toast 写死「模型已启用/模型已关闭，移到了列表末尾」，**丢掉 window_skip、不 invalidate `availability-rules`**；同一文件 :76 明明已经引入 `useAvailabilityMutation`（只给「解除」用，:234）
**影响**：同一个开关，在模型页提示「本次启用仅跳过当前窗口」，在上游详情页什么都不提示；规则列表变旧。属真实反馈缺失，不是文案差异。
**合并建议**：删掉 `models-panel.tsx` 的 `toggle`，唯一入口是 `useAvailabilityMutation`；`setAvailability` 作为前端唯一启停适配器。

### 3【前端+后端·类③】公开模型 `enabled` 有两个写入口，"保存任意字段"会静默清掉「随上游连带关闭」标记
**证据**
- 整页保存永远带 `enabled`：`web/src/components/models/public-model-form.ts:78-93` `patchPayloadOf` 无条件输出 `enabled`；调用点 `public-model-editor.tsx:138-145`
- 后端只要 `"enabled" in provided` 就执行 `row.disabled_by_upstream = False`：`api/src/l06_api/routers_models.py:824-830`
- 恢复逻辑依赖该标记：`api/src/l05_service/auto_public.py:252-256`（`if not public.disabled_by_upstream: return None`）
**影响**：上游模型关闭 → 自动公开模型连带关闭（标记 True）→ 操作员打开该公开模型页，只改备注/名称就保存 → 标记被清成 False（页面那句「已随上游模型一起关闭…」提示同步消失）→ 之后上游重新启用，**这个公开模型永远不再自动恢复**。已可用（自动行在列表里可见、页面无 auto_generated 只读保护：`public-models-tab.tsx:147`、`public-model-editor.tsx:48` 无守卫）。
**合并建议**：`patchPayloadOf` 只在 enabled 真脏时才带 `enabled`（或后端改成「行级开关走 PATCH 单字段 + 整页保存不允许 enabled」），语义唯一来源留在 `availability`/单字段写。

### 4【前端·类②】时间格式化 5 份实现，审计页直接显示 UTC（差 8 小时）
**证据**
1. `web/src/lib/format.ts:120-123` `fmtTime(iso)` = `iso.replace("T"," ").slice(0,19)`，**不做时区换算**；后端给的是 `...Z` UTC（`api/src/l01_core/timeutil.py:22-25` `ms_to_iso`）；唯一使用者 `web/src/pages/audits.tsx:61,125`
2. `web/src/lib/format.ts:126-142` `fmtMs(ms)` 手写 getFullYear/getMonth/…（本地）；使用者 client_keys/config_revisions/settings/ops-settings 等 9 个文件
3. `web/src/lib/time.tsx:63-67` `formatDateTime(ms, mode)` 走缓存的 `Intl.DateTimeFormat`（:29-45）——输出与 `fmtMs` **完全相同**的 `YYYY-MM-DD HH:mm:ss`；使用者 logs/upstreams/upstream_detail/keys-panel/status-panel/models-panel/price-io 等 11 个文件
4. `web/src/components/models/availability.ts:50-80`（自带 `pad2`/`toLocalInput`/`fmtDeadline`）
5. `web/src/components/time-range-picker/window.ts:108-116`、`time-range-picker.tsx:41-55`、`web/src/lib/time-range.ts:3` 又各定义一份 `pad2`（全站 5 处 pad2：`format.ts:45`、`availability.ts:50`、`window.ts:108`、`time-range-picker.tsx:41`、`time-range.ts:3`）
**影响**：审计表/审计详情的「时间」列与其它页口径不同（UTC vs 本地），审计是追责页面，时间错 8 小时会直接误导排查。
**合并建议**：唯一来源 `lib/time.tsx` 的 `formatDateTime`；`fmtTime` 删除、`fmtMs` 改成一行转发或删除；`pad2` 只留 `lib/time` 内部一份。

### 5【前端·类②】「模型状态 → 语义色」两份实现，已经不一致（同一行图标蓝、行底色琥珀）
**证据**
- `web/src/components/ui/status-icon.tsx:40-44`：closed→warning、**cooling→info**、unknown→neutral
- `web/src/components/models/availability.ts:241-254` `availabilityTone`：cooling 和 closed **都返回 warning**（:250、:252）
- 同屏同时用两者：`upstream-models-tab.tsx:224-226`（StatusIcon，来自 `modelStatusKind`）+ `:443` `rowTone={modelRowTone}`（cooling→warning，`availability.ts:284-292`）；抽屉 `upstream-model-drawer.tsx:509` `<Badge tone={availabilityTone(...)}>` 冷却显示琥珀
**影响**：冷却行的图标是蓝的、行底色和徽章是琥珀的；两处注释还各自声称自己是「与既有徽标同色」，无法判断谁是准的。
**合并建议**：状态→tone 只留 `availabilityTone`（或 `status-icon` 的 STATUS_TONES 合并进 `availability.ts`），`modelRowTone`、`MissionIcon` 都从它派生；冷却色由设计裁定一次。

---

## 二、可以排后

| # | 标题 | 证据 | 影响 | 合并建议 |
|---|---|---|---|---|
| 6 | 【后端·类①】routing target 规则三份，conditional 文案两套 | 权威 `api/src/l02_domain/validation.py:120-196`（failover/weighted/conditional 全量）；镜像 `api/src/l05_service/crud.py:323-340`（`validate_target_shape`，docstring 自称 "Mirror the renderer's rules"）+ `:398-403` conditional 末位；第二套文案 `crud.py:467-471`「切换为 conditional 前，请先给除最后一名以外的成员补上 when」；「不支持的路由模式」同一句在 `crud.py:306-308/339/450` 写 3 次，而 `:303/:447` 还各自函数内 import `ROUTING_MODES` | 中：规则本身目前一致，但两边独立演进（l02 有 priority 无上界、crud 有 422 文案、前端另有 0-100 上界） | 把 l02 的逐条规则抽成 `check_target(mode, position, total, priority, weight, when) -> list[str]`，crud 只做 AppError 包装；路由模式词表只从 `l02_domain/ir.py:41` 取 |
| 7 | 【前后端·类④】成员数口径不一致：前端强制 ≥1，创建接口允许 0 | 前端 `web/src/components/models/member-drafts.ts:44-46`「至少保留 1 个成员」；后端保存路径 `crud.py:366-367` `require_members`，但**创建** `routers_models.py:630` 只在 `payload.targets` 非空时才替换（`PublicModelCreate.targets` 默认 `[]`，`schemas.py:108`）；渲染器对 0 成员公开模型**静默不渲染** `rendering.py:210-211` | 中：API 能造出「建好了但永远不下发」的公开模型，UI 造不出来，表现为「接口通了但网关没这个模型」 | 把「至少 1 个成员」下沉为 l02 领域不变量，创建/保存/导入三条路径共用；或明确创建允许空 + 渲染器给 warning |
| 8 | 【前后端·类④】priority/weight 上界只有 schema 一处，前端副本各缺一半 | `schemas.py:60-61`（priority ge=0 le=100、weight ge=0 le=1000000）；`member-drafts.ts:52-59`（priority 0-100 有、weight 只判 ≥1 无上界）；`crud.py:330-335` 只判下界 | 低-中：前端接受 weight=2000000 后端回 422，提示非字段级 | 让前端只做「格式/可读性」预校验，数值上界从生成的契约（或一个 `TARGET_LIMITS` 常量导出）取，不手抄 |
| 9 | 【后端·类③】批量与单条的审计/版本写法不一致（上游渠道族） | 单条 `routers_upstreams.py:560` → `crud.update_upstream` 写 `action="update"`（`crud.py:216-218`）；批量 `upstream_ops.py:1247-1254` 写 `action="enable"/"disable"`；批量全程无 `bump`（对比单条 `routers_upstreams.py:561`）；两处路由都**没传 actor**（`routers_upstreams.py:506/560`），而模型族都传 `principal.admin_id`（`routers_models.py:462`） | 中：审计里「谁关的渠道」为空、同一动作两种 action 名、version 在批量后失效 | 审计 action 常量 + actor 在路由层统一注入；批量也 bump（或明确 version 只保护 PATCH 并在文档写明） |
| 10 | 【前端·类②】模型类型词表 7 vs 9，另有第三份死词表 | 前端 `components/models/model-vocab.ts:24-32` 列 7 个；后端 `l02_domain/models.py:34-46` 是 9 个（多 `systemone`、`custom`）；`components/logs/format.ts:29-42` 另一套粒度（image/audio/video）且 `modelTypeLabel` **全仓无调用者**（`LogItemOut` `list_models.py:271-320` 无 model_type 字段），`netInputTokens` 同样是死导出 | 中：抽屉 `upstream-model-drawer.tsx:577` 的 Select 用这 7 项，遇到 `systemone/custom` 行会显示空白选项、无法回选 | 词表从后端枚举生成（或由 contract 生成器输出 `ModelType` union），删掉死词表与死导出 |
| 11 | 【后端·类①】schema 手写正则，没从领域词表派生（唯一例外） | 正确的是 `schemas.py:35-38` 用 `_pattern(ROUTING_MODES/RULE_KINDS/...)`；例外：`:70` `model_type_source` 手写 `^(default|upstream|manual)$`，而词表在 `l05_service/model_params.py:18 TYPE_SOURCES`；`:141` batch action、`:533` 上游 batch action、`:157/172/207` `active|disabled` 也是手写 | 低-中：加一个 type source 只改一处会漏；action 词表已和 `model_batch.py` 的 if/elif 并列 | `_pattern(TYPE_SOURCES)`；batch action/status 同样进 l02 词表后派生 |
| 12 | 【前端·类②】批量动作词表两份 | `web/src/pages/upstreams.tsx:36-42` `BATCH_LABEL`（批量启用/关闭/删除）vs `components/models/availability.ts:320-325` `AVAIL_LABEL`（已启用/已关闭/已设置冷却/已解除）；吞吐单位也两拼写：`playground/message-list.tsx:185` " tok/s" vs `logs/log-detail-drawer.tsx:115,180` " 词元/s" | 低：纯文案，但会继续分叉 | 动作标签进一个 `lib/action-vocab.ts`；`fmtThroughput` 顺带返回单位或加 `fmtThroughputLabel` |
| 13 | 【前端·类②】`semantic-tone` 与 `Badge` 的 cva 各拼一遍 tone→class，neutral 已经不同 | `lib/semantic-tone.ts:13-37`（neutral = `text-neutral-text`/`bg-neutral-soft`）vs `components/ui/badge.tsx:10-17`（neutral = `bg-surface-2 text-body`）+ 多一个 `primary`；`components/layout/runtime-status-links.tsx:24-28` 第三份 tone→class（success/warning/danger） | 低：目前只是视觉不一致，未爆 | `Badge` 的 tone 值域收敛到 `SemanticTone`（primary 单独 variant），cva 里引用 `TONE_TEXT`/`TONE_SOFT_BG` 常量而非重写类名 |
| 14 | 【后端·类①】`apply_model_batch` 的「三族泛化」是死抽象 | docstring `model_batch.py:1-5` 声称覆盖 targets；:102 `else: repo.delete(...)` 的兜底分支与 `cooldown_error` 默认值（:47）都无调用者（`rg apply_model_batch` 只有 `routers_models.py:455/755` 两个调用，均是 upstream/public） | 低：多一个不会被走的删除分支 + 一套不存在的「成员冷却」文案 | 收窄为 kind: Literal["upstream","public"]，删兜底分支 |

---

## 三、不建议动（有正当理由）

- **金额格式化**：已经真正单点。`web/src/lib/format.ts:151-169` 币种符号唯一入口、`:186 fmtMoney`/`:194 fmtMoneyAvg`/`:251 fmtPriceAmount`/`:273 fmtUnitPriceMicro`/`:282 fmtMarkup` 全部走 `moneyText`，全仓没有页面内联 `¥ + toFixed`（`rg "¥\$\{"` 零命中）。`fmtSignedMicro:205-209` 自己算符号属合理（账本正负号 + 真减号）。
- **模型状态判定**：`components/models/availability.ts:264 modelStatusKind` / `:284 modelRowTone` / `:295 modelRowRank` 是正面样板（后端投影缺位时有明确兜底、unknown 不装正常），只需按第 5 条把 tone 合并，判定逻辑别动。
- **`web/src/generated/contract.ts` 里的 `action: string` / `routing_mode: string`**：生成物受后端 `str + pattern` 限制，无法产出字面量 union；`web/src/types.ts:69/73/81/87` 手写 union 是必要补丁，不是重复实现。要根治应改后端用 `Literal`/加 `x-enum`，让契约生成 union ——那是接口改动，不该混在重复治理里。
- **`l06_api/schemas.py:35` 从 `l02_domain/ir.py:41 ROUTING_MODES` 派生 pattern**：这就是「分层而非重复」的正确写法，别反向拆掉。
- **`delete` 路径**（`model_batch.py:97-100` → `crud.delete_upstream_model/delete_public_model`）：单/批共用同一服务函数，正好反证第 1 条的重复是意外而非设计。
- **adopt-modelsdev 单/批**（`routers_models.py:545/581`）：两个路由都只是 `models_dev.adopt_all` / `adopt_model` 的薄包装，决策在服务层，属正当分层。
- **`lib/control-plane/operations/models.ts:84 setAvailability` 的 `kind` 联合**：上游/公开模型共用同一 PATCH 语义（`operations/models.ts:32-39` 明确写了两条 PATCH 共有三键），是收敛而不是重复。

---

## 如果只能修三条

1. **抽 `set_model_enabled` 单一服务函数**（第 1 条）：让单条 PATCH、`/batch`、公开模型整页保存三处共用「关闭是否释放冷却、是否 bump version、window_skip 怎么回传」的唯一实现。这是唯一已经产生**状态不一致 + 乐观锁失效 + 提示丢失**三重后果的重复，也是你那个「隐藏」需求将来一定会踩进去的地方——不修它，加 action 只是把第三份实现变成第三份半。
2. **前端单行启停统一走 `useAvailabilityMutation`，删掉 `models-panel.tsx:98-109`**（第 2 条）+ **`patchPayloadOf` 不再无条件带 `enabled`**（第 3 条）：前者是「同一动作两个客户端」，后者是「同一字段两个写入口」，两者合起来才是你举的那类反面案例的完整形状：接口面重复 → 前端各写一套 → 语义静默丢失。顺手也就把「上游模型隐藏」定成「`ModelBulk.action` 加一个值、单条=单 id」，不新增字段/路由。
3. **时间格式化收敛到 `lib/time.tsx:formatDateTime`**（第 4 条）：删 `fmtTime`、`fmtMs` 转发，修掉审计页 UTC 显示。这条改动最小、风险最低、用户当天就能看见（审计时间从差 8 小时变对），适合作为「重复治理」的第一块样板，避免团队把这类问题当成纯洁癖。

第 5 条（冷却色两套且已不一致）建议紧跟着做，工作量比第 3 条还小，但需要设计先裁定冷却到底是蓝还是琥珀——**这个得你拍，我不替你定**。
