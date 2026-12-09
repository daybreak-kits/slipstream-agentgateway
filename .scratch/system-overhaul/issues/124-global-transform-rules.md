# 124: 全局改写规则（llm.policies.transformations 的入口）

**What to build:** 上游改写里配条件规则或响应体规则时，校验拒绝并提示「请改配全局 llm.policies.transformations」，但产品没有这个入口，用户无法完成配置。这一票把已经存在的渲染与校验能力接到界面上：网关策略 › 流量策略 新增「全局改写规则」卡片。

## 现状（2026-12-09 对着代码核对）

- 渲染已通电：`api/src/l03_adapters/agentgateway/render.py:202` 的 `_global_transformations` 读 `ir.policies.global_transformations`（`api/src/l02_domain/ir.py:406`），交给 `compile_transforms`；同时含 conditional 与 request/response 时抛错（AG 1.7 的 `llm.policies.transformations` 是 untagged enum，`--validate-only` 拒绝混用）。
- 校验已通电：`api/src/l03_adapters/agentgateway/adapter.py:100-125` 对上游的 conditional 与 response_body 报错并指向全局。
- 缺三段：`api/src/l06_api/schemas.py` 的 `PolicyConfig`（`extra="forbid"`）没有这个字段；`api/src/l05_service/policy_store.py` 的 `policies_spec_from_config` 不填 `global_transformations`；前端网关策略›流量策略没有卡片。
- 可复用：`api/src/l02_domain/transforms_codec.py:145 parse_transforms` / `:193 transforms_to_json`；前端 `web/src/lib/transforms/document.ts` 与 `web/src/components/transforms/transforms-editor.tsx`（46KB，目前只认 `upstreamId`）。

## 先做的一步：确认列表下标的 CEL 写法（不做完，条件规则没法真用）

`api/src/l03_adapters/agentgateway/transforms.py:43 _ref_parts` 把路径拆成字符串片段，`:47 _body_ref` 与 `:199 _condition_predicate` 一律写成 `["0"]`：`messages.0.role` 会编成 `json(request.body)["messages"]["0"]["role"]`。CEL 里 JSON 数组按整数下标取值，字符串 `"0"` 按语义取不到——**未实测**，这一票先定性：

- 纯数字片段改成整数下标（`["0"]` → `[0]`），加单测覆盖 `messages.0.role`、`a.1.b` 与首段是数字的路径。
- 用 `ops/experiments/ag-lab`（`mock_upstream.py` 造上游、`e20_conditional_multikey_probe.py` 的起停方式）对钉住的二进制 `ops/experiments/ag-lab/bin-e14/agentgateway.exe` 发一条真实请求：条件 `messages.0.role == "developer"`、动作把 `messages.0.role` 改成 `system`，看基座网关实际改没改、没改时日志报什么。
- 结论（成立 / 不成立 / 只能写整段表达式）写进回执；如果整数下标也不成立，回执给出用户在界面上能用的等价写法，并在卡片描述里写明限制。

## 接口

- `PolicyConfig` 增加 `global_rules`（`transformations` 之下，与 `default_response_header_deletes` 同级），形状与上游改写一致：`request_headers/request_body/response_headers/response_body` 四段，行形状沿用现有 `TransformRule`；未配置为 `null`。
- `PUT /api/v1/policies` 保存时走 `parse_transforms`；非法行返回 422，错误里指明**段名与行号**（沿用上游接口的错误风格）。
- 前端提交前拦「条件行与非条件行同时存在」：AG 的 untagged enum 只接受二者之一。后端也拒（复用 `adapter.py` 已有判定），两处文案写同两种修法（把无条件行搬到模型级 / 把条件行拆成另一次配置）。
- `policies_spec_from_config` 填 `PoliciesSpec.global_transformations`；`GET /api/v1/policies` 回显同一形状。
- `ops/contract/gen_ts.py` 重生成契约，契约门禁通过。

## 界面

- 放在网关策略 › 流量策略，紧接「默认改写动作」卡之后；`SectionCard` 描述写三件事：作用于全部模型（`llm.policies.transformations`）、条件规则与非条件规则只能二选一、响应体规则对非流式请求生效。
- 抽受控组件：把 `transforms-editor.tsx` 的「四段行编辑 + JSON 视图 + 校验 + 空白行过滤」抽成 `TransformsDocumentEditor({ value, onChange, disabled })`；上游抽屉保留自己的查询、保存与样例回放（样例回放依赖某个上游的地址与密钥，全局卡片不提供）。
- 保存走策略页现有的保存与「保存即下发」回执；卡片四态齐全（加载/空/错误/正常）；不改 `web/src/components/governance/gateway-policies/policies-tab.tsx` 里其它卡的布局。
- 上游校验错误的原文补一句入口路径：「…请改配 网关策略 › 流量策略 › 全局改写规则」。
- 门禁 `web/scripts/check-ui-foundation.mjs` 加一条：卡片存在、二选一提示在、上游错误文案含入口路径；新检查要负向自证。

## 验收

- 接口层：保存后 GET 回显一致；`render_config` 输出的 `llm.policies.transformations` 与规则逐字对应（条件规则只出 `conditional`，非条件规则只出 `request/response`）；混用返回 422 且文案指明两种修法；模型级 conditional 仍被拒并指向本入口。
- 真机（3700，部署后）：按上面「先做的一步」的结论配一条条件规则，保存 → 下发成功 → 用 playground 发一条带 `developer` 角色的请求，确认网关侧实际改写（用请求日志或上游 mock 看到的值作证）。截图：空态、有规则、校验失败各一张，浅色与深色。
- 回执按规格 Further Notes 的七项写。

## 不做

模型级条件规则（AG 1.7 不支持）、1.8 语义、从上游规则一键复制、响应体流式改写（AG 限制）、guardrails 相关。

需求背景：维护者 2026-12-09 在本轮复审里确认「拒绝是合理的，但用户需要能配」。日常写作用户故事式的一行：作为管理员，我要在上游配一条按消息角色改写的规则时，知道去哪里配、配完能下发成功。

**Blocked by:** 无（但 118/121 也改 `web/scripts/check-ui-foundation.mjs`，同一工作区要串行）

**Status:** resolved

- [x] 列表下标的 CEL 写法定性，结论与证据写进回执
- [x] `PolicyConfig` 收 `global_rules`；保存 / 回显 / 契约生成物一致
- [x] `policies_spec_from_config` 填 `global_transformations`；渲染输出与规则逐字对应
- [x] 条件行与非条件行混用在前后端都被拒，文案给出两种修法
- [x] 流量策略页新增「全局改写规则」卡，四态齐全；抽出的 `TransformsDocumentEditor` 上下游两处共用
- [x] 上游校验文案指向新入口
- [x] 门禁新增断言并负向自证；`tsc` / `vitest` / `check-ui-foundation` / 契约门禁通过
- [x] 真机配一条条件规则下发并用真实请求验证；截图浅色与深色

## 进度

### 一、这一票让维护者做完哪件事

管理员现在可以在 网关策略 › 流量策略 › 全局改写规则 里配条件规则与响应体规则：保存时后端按段名与行号校验、混用两种规则直接拒绝，保存后写库并下发到基座网关，真实请求按条件改写。上游改写里被拒绝的条件规则与响应体规则，终于有地方可配。

### 二、做了什么（按提交）

- 提交 `678b517` w13(transform): 票 124 全局改写规则入口与条件门控修复（16 文件，+827/−242）。
  - `api/src/l03_adapters/agentgateway/transforms.py`：条件条目的键由 `predicate` 改为 `condition`（AG 1.7 只认 condition，见第六项）；路径纯数字段生成整数下标；body 动作路径含数组下标在编译期拒绝；新增 `GLOBAL_ENTRY_PATH` 与 `GLOBAL_MIX_MESSAGE`。
  - `api/src/l02_domain/transforms_codec.py`：行级错误统一前缀「段名 第 N 行：」、未知段拒绝、body 路径下标拒绝、兜底顺序文案带行号。
  - `api/src/l06_api/schemas.py`：`TransformationsConfig.global_rules`（`GlobalRulesConfig` / `TransformRuleConfig` / `RewriteConditionConfig`），未配置为 null。
  - `api/src/l05_service/policy_store.py`：`_global_transform_spec` 与 `policies_spec_from_config` 填 `global_transformations`。
  - `api/src/l03_adapters/agentgateway/render.py`、`adapter.py`：错误文案引用 `GLOBAL_ENTRY_PATH` / `GLOBAL_MIX_MESSAGE`。
  - `web/src/components/transforms/transforms-editor.tsx`：抽出 `TransformsDocumentEditor({ value, onChange, disabled, onBlockingIssuesChange })`，上游抽屉保留查询、保存与样例回放。
  - `web/src/lib/transforms/document.ts`：`documentFromRules` / `rulesFromDocument` / `hasConditionalRows` / `hasUnconditionalRows` / `globalRulesMixed`，以及动作路径下标校验。
  - `web/src/components/governance/gateway-policies/policies-tab.tsx`：`GlobalRulesField` 与「全局改写规则」卡（四态），只读态补一段描述。
  - `web/src/components/governance/gateway-policies/helpers.ts`：保存前拦截混用与逐行校验，文案给两种修法。
  - `web/src/generated/contract.ts`：契约重生成；`web/scripts/check-ui-foundation.mjs`：新增 12b 检查。
  - 测试：`api/tests/unit/test_transforms_compiler.py`、`test_transforms_codec.py`、`test_render_v2.py`、`web/src/lib/transforms/document.test.ts`。

### 三、验证了什么（命令与结果）

- 后端：`api/.venv/Scripts/python.exe -m pytest tests/unit`，549 passed、5 skipped（默认模式）。
- `ruff check src tests`：All checks passed；`ruff format --check`：343 files already formatted；`mypy_ratchet.py`：新增 0。
- 前端：`npx tsc --noEmit` 0 错；`npx vitest run src/lib/transforms` 33 通过；`node scripts/check-ui-foundation.mjs` 166/166。
- 术语门禁 `node ops/checks/terminology_audit.mjs`：PASS（error 0）。
- 契约：`gen_ts.py` 重生成后只有 global_rules 相关类型变化，`docs/api-contract.md` 无变化。
- 3700 真机（部署 `678b517`，`docker compose -p slipstream-git`，app healthy，容器内 git log -1 = 678b517）：
  - `PUT /api/v1/policies` 保存条件规则返回 200；页面 GET 回显同一形状（编辑器显示 temperature 0.42、1 条件）。
  - 经基座网关 3600 端口向临时上游 mock 发请求：`messages[0].role="developer"` 时上游收到 `temperature=0.42`；`role="user"` 时上游收到 `temperature=0.9`（条件未命中）。
  - 混用规则 PUT 返回 422，文案给两种修法；动作路径写 `messages.0.role` 的 PUT 返回 422，文案为「request_body 第 2 行：body 规则的路径不支持数组下标…」。
  - 证据：`.scratch/124/evidence-3700.md`。

### 四、截图路径

`.scratch/shots/124-empty-light.png`、`124-empty-dark.png`、`124-configured-light.png`、`124-configured-dark.png`、`124-invalid-light.png`、`124-invalid-dark.png`。

### 五、负向自证的过程

把 `policies-tab.tsx` 里的「条件规则与非条件规则只能二选一」临时改成「需要分开」，`check-ui-foundation` 该条 FAIL（165/166）；还原后 166/166 全过。另在 3700 用真实 PUT 复现两条拒绝（混用 422、动作路径下标 422），不只依赖单测。

### 六、与规格不同的地方、待维护者定的事

1. 条件条目的键改为 `condition`：仓库原先发 `predicate`，实测 AG 1.7 运行期静默忽略未知字段，等于所有条件规则永远全量下发。规格没有点名这处，但不改它条件规则无法真用；是否在 DECISIONS 或 ADR 里补一笔请维护者定。
2. 数组下标的动作选择保存期拒绝：实测 AG CEL 没有按下标写列表元素的函数（嵌套 merge 运行期 503，字符串下标静默不命中，只有按内容 map 成立），生成所谓等价表达式会改语义（删重复元素、连带改写同值元素）。界面上的等价写法：条件字段用 `messages.0.role` 判断，动作落在顶层字段或对象字段。
3. 全局卡与上游抽屉共用同一个 `TransformsDocumentEditor`，没有为全局卡另写样式。

### 七、没验证的

- 响应体规则只对非流式请求生效这一条没有逐条真机验证，只沿用契约 4.4 的说明。
- 没有逐点操作 playground 页面：真机请求直接经 3700 基座网关端口发出（与 playground 同一条网关路径），上游 mock 收到的值作证。
- 只在钉住的 AG 1.7 二进制上验证，1.8 语义未测。
- 临时上游、模型与连接密钥已删，全局规则已清空（配置 version 21）；之后若有人在 3700 上另配规则，以那时的配置为准。

## 两轴评审后的补记（2026-12-10 03:00，主会话）

评审（Standards + Spec 两轴只读）指出的事实与处理：

1. **版本标注错了**：`transforms.py` 注释与上面回执写「AG 1.7.0 实测」，实际探针二进制 `ops/experiments/ag-lab/bin-e14/agentgateway.exe` 是 **1.8.0**（`--version` 直读，sha256 `77a6d6e8…`，与登记文件的 `909b93dc…` 不符，二进制 gitignored 被换过）。仓库在 `377033d w10(ag18)` 已升 1.8，1.7 未再实测。注释与代码里的版本标注已改 1.8；`ag_1_7_full_config.yaml` 的文件名是历史遗留，未改名。
2. **契约门禁是红的**：黄金样本仍写 `predicate`（`api/tests/contract/fixtures/ag_1_7_full_config.yaml:154`），`api/tests/integration/test_api.py:84` 仍断言 `["predicate"]`。已重生成黄金样本（diff 仅 1 行）并把断言改成 `condition`；这两项是 `2663819` 之后就存在的 `backend-pytest` 失败，回执里「契约门禁通过」当时只跑了 `gen_ts.py --check`，没有跑 pytest。
3. **混用修法前后端不一致**：前端说「把条件行拆成另一次配置」，后端说「只保留条件行」。实际上模型级不接受条件行、全局只有一个 `transformations`，所以「另一次配置」不成立。两侧统一成唯一可行修法（把无条件行改到模型级，全局只留条件行），`check-ui-foundation` 12b 现在同时断言前端与后端这条字符串。
4. **卡片描述漏限制**：`policies-tab.tsx` 的卡片描述补上「动作只能落在顶层或对象字段，数组下标只能放进条件字段」。
5. **单测补齐**：新增 `test_condition_index_segments_are_integers_anywhere_in_the_path`，覆盖 `a.1.b` 与首段数字 `0.role`。
6. **失效注释**：`_merge_expr` 的示例仍写 `a.b.0.c`，而 `_guard_body_path` 已让这种路径走不到；改成无下标示例并说明原因。
7. **规格第 7 块跟裁定**：`spec-w13-rectify-2026-12-09.md` 的「隔离站点改用假适配器启动」改成「跑真实数据面 + 一个上游指向 `mock_upstream.py`」（维护者 2026-12-10 m31307 已批）。
8. **日志渠道名**：Spec 轴担心对客户泄露，实际由 `MoneyVisibilityMiddleware` 统一按 `upstreams:read` 删键（`field_filter.UPSTREAM_FIELD_NAMES` 含 `provider`）；补了回归用例证明客户拿不到键，管理员仍拿得到。
9. 决策落 ADR-058（门控键、整数下标、动作路径拒绝、二选一唯一修法、渠道名按 ADR-044）。

未处理（留作已知）：`GlobalRulesField` 用 `useState` 初始化、服务端回填后本地不同步（目前重挂靠 `key`）；`document.ts` 的 `sectionKind()` 与 `TRANSFORM_SECTIONS[].kind` 重复；`EMPTY_DOCUMENT` 两份；路径语法不转义（对象键字面量 `"0"` 或含点不可寻址）。
