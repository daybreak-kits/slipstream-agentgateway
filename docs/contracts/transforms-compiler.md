# 改写规则（A 模式）：统一动作词表 → AG transformations CEL

- 状态：定稿 v2（2026-11-17 用户二次裁定：头与体共用同一套动作词表）
- 关联：ADR-005、`docs/contracts/ir-and-rendering.md`、`docs/archive/PLAN.md` §17

## 1. 一句话

管理员在界面编辑**结构化规则行**；用户平台存 JSON；适配层编译成 agentgateway `providers[].policies.transformations` 的 CEL（按上游挂载；AG 侧挂载点确认仍待 E9）。
**请求头与请求体使用同一套动词**，不引入第二套词汇。

## 2. 统一动作词表（头与体共用）

| 动作 | 语义 | 请求头编译 | 请求体编译 |
|---|---|---|---|
| `create` | 不存在才写，已存在保持不变 | `add`（同名头已存在时以 set 兜底） | 条件表达式：字段为空才 merge |
| `update` | 存在才覆盖，不存在保持不变 | `set` | 条件表达式：字段非空才覆盖 |
| `overwrite` | 不存在则创建，存在则替换（upsert） | `add` + `set` | 无条件 merge |
| `delete` | 删除；不存在视为成功 | `remove` | `filterKeys` 过滤 |
| `copy` | 从源复制到目标 | 源头值写入目标头 | 源路径值写入目标路径 |
| `prepend` | 字符串开头插入 | 头值前缀 | 字段字符串前缀 |
| `append` | 字符串结尾追加 | 头值后缀 | 字段字符串后缀 |
| `regex_replace` | 按正则替换 | `regexReplaceAll(headers["K"], regex, replacement)` | `regexReplaceAll(字段引用, regex, replacement)` |
| `to_upper` | 转大写 | 头值大写 | 字段字符串大写 |
| `to_lower` | 转小写 | 头值小写 | 字段字符串小写 |

- **rename 不再是独立动作**：界面上「重命名」= 一行 `copy` + 一行 `delete`，编辑器提供一键生成两行的按钮。这样头与体只有一套概念。
- 四段：`request_headers` / `request_body` / `response_headers` / `response_body`，四段动作词表完全相同。
- 条件：`full`（等于）/ `regex` / `gt` / `gte` / `lt` / `lte`，同一行的多条件按「与」组合。

## 3. 编译要点

AG 的 `request.body`/`response.body` 是**字符串**；可用 `json()` 解析、`toJson()` 序列化、`with` 绑定、`merge` 合并、`filterKeys` 过滤、`mapValues` 逐值处理。

- 头：`create`→`add`、`update`→`set`、`overwrite`→`add` + `set`（missing 由 add 创建，existing 由 set 替换）、`delete`→`remove`，其余动作对 `request.headers["K"]` 做字符串运算后 `set`。
- 体：`toJson(json(request.body).with(b, ...))` 组装；嵌套路径用嵌套 `with`。
- 顺序：界面行序 = 编译后应用顺序；同段内后行可引用前行结果。
- `regex_replace` 两侧都编译成 CEL 的 `regexReplaceAll(<ref>, <regex>, <replacement>)`：`regex` 按正则解释、不做固定子串匹配，也不存在「只认预置模式」的降级分支；存储里 `regex` 与 `replacement` 是两个独立字段。
- 条件：进入 `transformations.conditional[]`，门控键是 `condition`（`predicate` 被静默忽略，条目会在每个请求上生效），**无条件兜底项必须在末位**（AG 硬要求）。
- 条件字段的纯数字段是整数下标：`messages.0.role` 编译成 `json(request.body)["messages"][0]["role"]`。动作路径不能带下标（CEL 没有下标赋值），保存时 422 拒绝，把下标放进条件字段判断。

## 4. 不变量

1. **保护头禁止改写**：`authorization`、`api-key`、`x-api-key`、`cookie`、`set-cookie`、`content-type`、`content-length`、`host`、`x-request-id`：界面即拦截，后端也拒绝。
2. 无条件条目只能在末位，否则校验失败。
3. **体上限**：AG 默认缓冲 2 MiB，超限时 body 变量取不到值；超限请求跳过改写并记录原因，不能报 500。
4. **流式互斥**：`response_body` 规则仅对非流式生效；流式跳过并记 `rewrite_skipped=stream`。
5. **幂等**：同一 IR 渲染两次字节级相同。
6. **体路径不设白名单**（W2）：`model` / `stream` 也可以改，改 `model` 会影响后续选路、动 `stream` 可能破坏 SSE 帧，风险归管理员；头路径仍受保护头约束。

## 5. 存储形态（snake_case）

```json
{
  "request_headers": [
    {"op": "update", "name": "x-trace", "value": "slipstream", "conditions": []}
  ],
  "request_body": [
    {"op": "update", "path": "temperature", "value": 0.2,
     "conditions": [{"field": "model", "mode": "full", "value": "glm-5.3"}]}
  ],
  "response_headers": [],
  "response_body": []
}
```

## 6. E9 的已验结论（原「待实验」项）

- `request.set/add/remove` 发生在**上游转发前**，实测生效。
- `json(body).with(...)` 的嵌套写法：当前用嵌套 `merge` 表达 `a.b.0.c`，未触到表达式长度上限。
- CEL **提供**字符串函数：`regexReplaceAll`、`upperAscii`、`lowerAscii`（另有 `replace` / `trim` / `split` / `substring` 等），因此 `regex_replace` / `to_upper` / `to_lower` 三类全部落地，**不需要置灰**，也不再有「不支持则置灰」的分支。
- `response_body` 规则只对非流式生效（响应体改写与流式互斥），跳过时记 `rewrite_skipped=stream`；改写响应体后用量字段以 AG `request_logs` 为准（R7）。

## 7. P0 实测后追加的硬规则（E9）

实验已证实 transformations 的头/体改写全部生效，同时暴露三个必须堵住的口子：

1. **后端不对改写内容设限制（W2）**：`model`、`stream`、`messages` 都可以改，控制权完全在管理员；`api/src/l02_domain/transforms_codec.py` 只做路径形状校验（`body op ... needs a path`），不设路径黑名单。契约要求 UI 只提示不阻断。
   - 当前实现状态（12:40 已跟随）：`transforms-editor.tsx` 已删除 `RESERVED_BODY_PATHS` 与 `isReservedBodyPath`，`ruleValid` 只拦保护头；改 `model` / `stream` 时给黄色提示（影响后续选路 / SSE 帧），**只提示不阻断**，与 W2 一致。
2. **不对响应改写加默认条件（W1）**：错误体是否一起改写由管理员决定，平台不预设。渲染不再注入 `response.code < 400`（默认动作只剩 IR 的 `default_response_header_deletes` 两条 header delete）；`test_default_actions_only_two_header_deletes` 断言渲染文本里不出现 `response.code`。
   - 当前实现状态（12:40 已跟随）：改写页只读块改为「响应改写默认条件：无（W1 整改）」，文案要求管理员自行加 `response.code < 400` 条件行。
3. **默认剔除上游指纹头**：每个上游自动追加**两条**响应头 `delete`（`server`、`x-powered-by`），位置在用户规则之后。这两条不出现在用户规则列表里，在「系统默认规则」只读区块展示。
## 8. 参数表达式（llm.models[].transformation，票 126）

四段改写改的是「HTTP 头」与「请求体内容」，表达不了「按请求给某个顶层参数求值」这件事：
AG 1.8.0 的模型条目另有 `transformation` 字段，键是**顶层请求字段**，值是按请求求值的 CEL。
产品把它做成上游详情的独立一块「参数表达式」，一条渠道的表达式扇出到该渠道每条 `llm.models[]` 条目。

```json
{
  "request_headers": [],
  "request_body": [],
  "response_headers": [],
  "response_body": [],
  "request_params": [
    {"field": "temperature", "expression": "llmRequest.messages[0].role == \"developer\" ? 0.42 : 0.9"}
  ]
}
```

- **作用域**：按渠道（上游）下达，落在每条模型条目；不同渠道互不串（渲染器把 `request_params` 编成该条目的 `transformation`）。
- **字段名只接受顶层标识符**（`^[A-Za-z_][A-Za-z0-9_]*$`）：AG 把键当字面量，`messages.0.role` 会变成请求体里多出一个同名字符串字段，不是嵌套赋值；保存期拒绝。
- **不是改写段**：不参与「无条件行必须末位」、不参与条件行/无条件行二选一，也不受保护头约束。
- **预览与样例回放不模拟求值**：编译预览展示的是 `after.params` 原样内容，运行时值只有真实请求才出现。
- **求值出错静默丢弃该字段**（不是 500）：读可选 header 要先判存在（`"x-name" in request.headers`），`has()` 在这里是无效参数。
- **与请求头改写并存**：同一条目的 `requestTransformation` 与 `transformation` 同时生效，头改头、体改体。

运行时实测（pinned AG 1.8.0 + echo 上游，三分支渠道；2026-12-10）：

| 请求 | 上游收到的正文/头 |
|---|---|
| 公共模型 → A 渠道，`messages[0].role=developer` | `temperature=0.42`、`max_tokens=777`、`presence_penalty=1.3`、头 `x-chan-a: 1` |
| 公共模型 → A 渠道，`role=user` | `temperature=0.9`，其余同上 |
| 公共模型 → B 渠道 | `top_p=1.1`，客户端 `temperature=1.5` 原样保留，无 `x-chan-a` |
| 公共模型 → C 渠道（带 `x-extra` 头 / 不带） | `frequency_penalty` 0.5 / 0.7（`"x-extra" in request.headers` 分支） |

`llmRequest.model` 在该层取的是**出站模型名**（条目 `params.model`），上表 `presence_penalty` 用 `== "real-a"` 命中。

## 9. 段级原始改写直通（票 211，ADR-067）

同一段在「结构化规则」与「原始改写直通」之间二选一；承载位是两个**顶层独立键**，值是整段变换表达式（不是规则行数组）。请求体段在模型级与全局级都可用；响应体段只在全局级开放（票 217）。

```json
{
  "request_headers": [],
  "request_body": [],
  "response_headers": [],
  "response_body": [],
  "request_body_raw": "toJson(json(request.body).with(b, b.merge({\"temperature\": 0.0})))"
}
```

- **空则不写该键**（沿用参数表达式键的约定）：老文档读写一轮后字节不变；空白文本等于未配置。
- **同段二选一**：结构化行与直通文本同时非空，后端拒绝并写清「该段只能二选一」（编解码校验层；渲染层另有兜底：每个相位只有一个请求体挂载键，两者并存无法渲染）。
- **编译原样透传**：直通文本不经 `toJson/json(...)` 包装，原样落在该相位的 body 挂载键上（模型级 `llm.models[].requestTransformation.body`、全局级 `llm.policies.transformations.request.body` / `response.body`）。
- **头两段不提供直通**：保护头拦截的判据只吃结构化头名字段，头两段不直通，拦截天然保留。
- **响应体直通只在全局级提供（票 217）**：全局改写规则接受 `response_body_raw`，上游详情页改写编辑器保存必被拒（永久文案「响应体改写只在网关策略 › 流量策略 › 全局改写规则里生效」）；上游存储列真出现该键时读回用同一文案大声拒绝。全局级的响应体直通与同相位响应头结构化规则可同块共存（`response.set/add/remove` 与 `response.body` 各占其位，见 `api/tests/real_gateway/test_transforms_response_body_raw.py`），但响应体直通只对非流式请求生效（与结构化响应体行相同，编译预览 notes 单独给一条提示）。
- **全局级混用判据沿用**：直通文本占该相位的 body 挂载键，算「无条件行」；同块有条件行仍走既有的「条件行与无条件行混用」拒绝，不另立判据。
- **平台只做 JSON 结构校验**（不写表达式解析器）：语法把关只有网关预检，语义由运行时兜底；预检通过不等于运行时不报错（已实测：坏表达式预检通过、运行时 503，见 `api/tests/real_gateway/test_transforms_raw_passthrough.py`）。
- **预览与样例回放不求值直通段**（这两处只走结构化路径），但预览产物里会原样出现这段文本；编译预览的 notes 里会带这条说明。
- **失去保护清单**：切到直通后该段不再受动作词表与条件比较的枚举校验、动作路径数组下标拦截、无条件行末位顺序校验与预览/样例回放的逐行模拟保护；界面在段卡上常驻写明（不加确认弹窗）。

## 10. 已知限制（2026-12-11 记录，未实现）

两条能力有需求但当前做不了，留档给以后重估；不是缺陷，是有意的缺口。

- **渠道 × 条件组合做不了**：条件行写在全局（`llm.policies.transformations.conditional`），而它的 CEL 上下文只有 HTTP 请求（`request` / `json(request.body)` / `llmRequest`）。1.8.0 实测没有渠道维度信号：`request.model`、`agw.ai.original_model` 都不存在，模型级写入的 `x-slipstream-model` 头条件行也读不到。所以「这个渠道 + 这个条件才改写」无法表达；要么按渠道下达（每条 `llm.models[]` 自带 unconditioned 改写），要么按条件下达（全局条件行，对所有渠道生效）。模型维度可用：`json(request.body)["model"] == "名"`。
- **渠道没有模型时规则无处下发**：四段改写与参数表达式都渲染进每条 `llm.models[]`；渠道一个模型都没登记时整份文档渲染不出内容，网关 `--validate-only` 也查不出其中的表达式错误（2026-12-11 在 zai 上实测：坏表达式保存 200）。UI 在编辑器上方给一条不阻塞保存的提示（票 132），后端不做额外校验。
- **全站恒改（网关层）没做**：`gateways.default.transformations` 实测对 LLM 流量生效（`llm: {gateways: "default"}` 形态），能承载「不分渠道都加某个头」这类恒改。产品里没有入口，因为维护者 2026-12-10 明确不希望改全站（渠道 A 处理好了特定内容，改全站可能反让渠道 B 拒绝）。需要时另立票，代价是多一层作用域与覆盖顺序（同名头 llm 层胜网关层，模型级胜渠道默认）。
