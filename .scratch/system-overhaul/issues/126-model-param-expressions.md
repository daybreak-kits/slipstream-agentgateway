# 126: 参数表达式（上游按渠道定制顶层请求字段，llm.models[].transformation）

**What to build:** 用户 m32454 选 A 方案——在上游详情给「参数表达式」：一条渠道可声明若干「顶层请求字段 = CEL 表达式」，由网关在每条模型条目上按请求求值。典型用途：某渠道只接受特定 temperature / max_tokens / top_p，或要求出站 model 按条件切换。请向用户交付的是**渠道级**配置，不是全站开关。

## 依据（AG 1.8.0 实测）

- `llm.models[].transformation` 是模型条目的「顶层请求体字段 → CEL 表达式」表，配置进 `llm.models[].transformation`（`requestTransformation` 是 HTTP 层，两者并存且各自生效）。
- `llm.models[].policies` 在 1.8.0 文件 schema 里被拒（unknown field policies）；`llm.policies.transformations` 只有全局一层且只接受 `conditional`——「按渠道 + 条件」只能落到条目层 transformation。
- 该层 `llmRequest.model` 是**出站模型名**（params.model），不是客户端请求名。
- 读可选 header 必须写 `"x-name" in request.headers`；`has(request.headers["x-name"])` 触发 `invalid argument to has() macro`。
- 表达式求值出错时网关静默丢弃该字段（不报给客户端），所以预览/样例不模拟，编辑区写明。

## 落点

- 领域：`api/src/l02_domain/ir.py` 的 `ParamExpression(field, expression)`；`TransformsSpec.request_params` 与四段改写并列，不是改写段、不参与「无条件下沉」顺序规则。
- 编解码：`api/src/l02_domain/transforms_codec.py`（`request_params` 键；字段名只接受顶层标识符 `^[A-Za-z_][A-Za-z0-9_]*$`，点号/方括号会被网关当字面量，保存期 422 并给出 `messages.0.role` 式提示；空表达式、重复字段同样拒绝；空数组不写键，旧文档读写字节不变）。
- 适配层：`api/src/l03_adapters/agentgateway/transforms.py` 编译进 `after.params` 并附运行期提示；`api/src/l03_adapters/agentgateway/render.py` 的 `_model_transforms` 返回三段，非空时写 `entry["transformation"]`——渠道编辑器所以天然「按渠道扇出到该渠道每条模型条目」。
- 契约：`api/src/l06_api/responses/upstreams.py` 的 `ParamExpressionOut`、`UpstreamTransformsOut.request_params`；`ops/contract/gen_ts.py` 生成到 `web/src/generated/contract.ts`。
- 前端：`web/src/lib/transforms/document.ts` 增解析/校验/JSON 视图/空白行过滤；`web/src/components/transforms/transforms-editor.tsx` 增「参数表达式」卡片（两输入 + 删除行 + 添加表达式，36px 控件与输入同档）；`web/src/types.ts` 把 `request_params` 排除出改写段类型。
- 文档：`docs/contracts/transforms-compiler.md` 新增第 8 节。

## 实测 A：pinned AG 1.8.0 + echo 上游（三分支渠道，产品 render_config 产物）

构造：三条上游 ups_a/ups_b/ups_c → 本地 echo（127.0.0.1:18099），公共模型 pa/pb/pc → ma/mb/mc；客户端只可请求 virtualModels 的 pa/pb/pc（直接请求 ma 404）。

| 场景 | 请求 | echo 收到的 body / 头 | 判读 |
|---|---|---|---|
| A 渠道条件命中 | pa + `messages[0].role=developer` | `temperature 0.42`、`max_tokens 777`、`presence_penalty 1.3`、`x-chan-a: 1` | 条件式生效，且与 requestTransformation（头改写）并存 |
| A 渠道条件不命中 | pa + role=user | `temperature 0.9`，其余同上 | 三元分支可用 |
| B 渠道不串 A | pb | `top_p 1.1`，客户端 `temperature 1.5` 保留，无 `x-chan-a` | 按条目扇出，不跨渠道 |
| C 渠道 header 分支 | pc 无 `x-extra` / 带 `x-extra: yes` | `frequency_penalty 0.7` / `0.5` | `"x-extra" in request.headers` 可用 |
| 出站模型名 | pa | `llmRequest.model == "real-a"` 命中 | 该层 model = params.model |
| 错误写法 | `has(request.headers["x-extra"])` | `--validate-only` 报 `invalid argument to has() macro` | 提示文案改为「先判存在」 |

## 实测 B：3700 真栈（96a8456，qianxin）

- `PUT /api/v1/upstreams/ups0a212…/transforms` 带 2 条 request_params → 200，回显保留 CEL 引号。
- bootstrap 一次即 `synchronized=true / config_state=ok / last_apply_confirmed=true`。
- 容器内 `/data/ag-config/config.yaml` 的 `transformation:` 出现在 **5 个 qianxin 模型条目**（行 99/136/230/303…），即按渠道全成员扇出，AG 校验通过。
- UI 端到端（Playwright / Edge）：请求与响应页签 → 参数表达式卡片 → 添加行 → 保存全部 → 顶栏「已生效 改写规则已保存并下发，基座网关已确认」；随后删空行再保存，回到基线（request_params 0 条、9 条头规则保留），bootstrap 仍 ok、live config 无 `transformation:`。
- 截图：`.scratch/shots/params-ui-card.png`（含「字段名不是顶层字段」行内提示）、`params-ui-saved.png`、`params-ui-reverted.png`。

## 门禁

- 后端新增用例：`test_transforms_codec.py`（往返/旧文档/非顶层字段/重复/空表达式）、`test_transforms_compiler.py`（原样编译 + 提示）、`test_render_v2.py`（三渠道各写各的条目）、`test_api.py`（PUT/GET/preview/422 文案）；ruff 全绿、mypy 零新增；契约重生成幂等。
- 前端：vitest 全量 102 文件 844 通过、`tsc --noEmit` 0 错、`check-ui-foundation` 166/166。
- 顺带修票 125 回归（`7433d9e`）：表体 192px 下限改了类名但两条布局断言仍按旧类名，门禁会红。

## 状态

- [x] 领域模型 + 编解码校验（保存期拒绝非顶层字段）
- [x] 渲染进 llm.models[].transformation（按渠道扇出）
- [x] 契约（后端响应模型 + 生成 TS）
- [x] 前端编辑卡片（添加/删除/行内校验/JSON 视图）
- [x] 单元/集成/渲染用例与门禁
- [x] 三分支运行时实测（不同渠道、条件命中/不命中、header 存在性、与 HTTP 改写并存）
- [x] 3700 真栈保存→下发→回退

Status: resolved（2026-12-10）
