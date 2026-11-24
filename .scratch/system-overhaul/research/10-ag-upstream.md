# 10 · 基座网关上游能力与修复状态复核

**工作票**：`.scratch/system-overhaul/issues/10-ag-upstream.md`
**对象**：开源项目 agentgateway，本仓钉版 **1.7.0**（Git revision `26f5aebe99a36a037fe54f8080a608aca5547e15`，二进制 `ops/experiments/ag-lab/bin-e14/agentgateway.exe`）
**上游一手来源**：`https://github.com/agentgateway/agentgateway`（源码、releases、issues、pull requests）、`https://agentgateway.dev` 官方文档站（`/docs/standalone/latest/`）
**本仓钉住 schema**：`ops/experiments/ag-lab/schema-config.json`（`RawConfig` / `ConfigStoreMode` / `ModelCatalogSource` 等）
**查阅日期**：2026-11-23
**报告产出**：本文件，证据放 `.scratch/system-overhaul/evidence/10-ag-upstream/`

---

## 结论

共 8 条（5 至 10 条要求，每条一句话 + 严重度 + 出处）。

**针对本票三问（优先放在最前，每条一句话）：**

1. **升级版本**：上游最新正式版仍是 **v1.7.0**（2026-10-27），不存在 1.7.x 补丁版，HEAD 比 v1.7.0 超前约 5 周（727 个文件、约 6.9 万行增删），但未发布正式版；**目前没有值得升级的正式版本**，若要拿上游新能力（原生 `llm.policies.retry`、`upstreamCalls` CEL、`agctl standalone logs` 等）只能追 main 并自行验证，不推荐直接生产切换。出处：GitHub releases API（`v1.7.0` 为最新非 prerelease 标签，`git diff v1.7.0 HEAD --stat` 727 文件）。置信度：高。

2. **可准备删掉的绕行代码**：在**当前钉版 1.7.0 上，暂无可删**；它们都是在 1.7.0 缺位时做的必要绕行。若追上游 main：
   - 顶层 `policies[]` route-level retry 绕行（挂 `internal/llm:request` 实现 LLM 请求内重试）可考虑改用上游 `llm.policies.retry`（`LocalLLMPolicy.retry` + `http/retry.rs`，已合并但未发布）；
   - 基于 OTel span 树排序推断尝试次序的 `decode_attempts` 可考虑由 `upstreamCalls` CEL 字段直接取尝试目标/码/错误；
   - 用户平台为拿 `agw.ai.original_model` 做归因而做的 alias/路径拼接映射，可简化为直接读 `gen_ai_request_model` 旁的 `agw.ai.original_model`。
   出处：`api/src/l03_adapters/agentgateway/render.py:26-48`（top-level retry 绕行注解）、`api/src/l03_adapters/agentgateway/telemetry.py:124-163`（`decode_attempts`）、`crates/agentgateway/src/telemetry/log.rs:1964`（`agw.ai.original_model`）。置信度：高。

3. **会松动的设计前提**：
   - **单机共置**：上游 `localRateLimit` 明确是“每实例自行限流，跨实例共享需配远程限流服务”；`statsAddr`/`readinessAddr` 默认绑全网卡（`[::]:15020/15021`），同主机多实例必须显式配 `adminAddr/statsAddr/readinessAddr` 且每次下发后重新注入。单机共置假设会松动，应按多实例端口隔离设计。出处：`schema/config.md`（`localRateLimit`、`config.statsAddr`/`config.readinessAddr`）、`crates/agentgateway/src/config.rs:391-410`（默认值）。
   - **自建账本**：上游 `modelCatalog` 已能按模型/密钥/服务层级产出 USD 成本，`budget` 已落盘并每 5s 刷新，`agctl standalone logs/analytics` 可查询用量；但预算计数仍在进程内、重启清零（源码 `budget/database.rs` 预加载但 `refresh` 按窗口重置），用户平台账本仍是权威。自建账本可退为“诊断/兜底”，但不能立即删。出处：`schema/config.md`（`modelCatalog`、`storage`）、`crates/agentgateway/src/http/budget/database.rs:27-85`、`controller/pkg/cli/standalone/logs.go`。
   - **混合渲染形态**：上游 1.7.0 已支持完整形态 `gateways/routes/backends[].ai` 并能在请求内跨组 failover（E16/E17 实测），简化 `llm` 模式不再是唯一可选；渲染层若想保持“无感重试”产品语义，未来应迁到完整形态。出处：`schema/config.md`（`backends[].ai`、`routes[].policies.retry`）、P0-RESULTS E16/E17。
   - **遥测走回环**：多 worker 下第二进程遥测端口绑定失败只警告静默降级（本仓 R08-006，已复现），上游无针对 multi-worker 的端口分配约束，遥测不可用不应降级为静默。出处：本仓 `08-runtime-stability.md` R08-006、`crates/agentgateway/src/management/`（admin/stats/readiness 各自绑定）。

**其余结论（补充发现）：**

4. `request_logs` 表结构在 1.7.0 之后**未变**（`sqlite_migrations` 仍为 2 个，`git diff v1.7.0 HEAD` 无此目录变更），`gen_ai_request_model` = AG 发给上游的模型名（可能被 `params.model` 改写），`gen_ai_response_model` = 实际应答模型，`gen_ai_provider_name` = 协议/提供方名（如 `openai`/`anthropic`）。`agw.ai.original_model` **是**稳定的客户端请求公开模型名来源（CEL `llm.originalModel`，`log.rs:1964`，`model_router.rs:1441`）。置信度：高。

5. 追踪区分“真实上游尝试”与内部处理：OTel 客户端 span (`SpanKind::Client`) 打 `agentgateway.outbound.kind=Primary` + `agentgateway.outbound.subtype=Llm`，目标地址为上游 `host:port`；`/response` 伪尝试是护栏 webhook 回调（`OutboundCallSubtype::Guardrail` / `Kind=Policy`），**不是**上游尝试，必须按 `kind=Primary && subtype=Llm` 过滤。出处：`crates/agentgateway/src/proxy/httpproxy.rs:3200-3260`、`crates/agentgateway/src/telemetry/log.rs:2734-2738`、`crates/agentgateway/src/llm/policy/webhook.rs:258`。

6. `config.sensitiveHeaders` 行为：在 `AUTHORIZATION`/`PROXY_AUTHORIZATION` 基础上再把配置的头标记 `set_sensitive`，只脱敏 trace/debug 输出，**不改变请求本身**。出处：`crates/agentgateway/src/http/mod.rs:mark_sensitive_headers`、`schema/config.md:config.sensitiveHeaders`。

7. MCP 传输：`sse`（SSE 流式）与 `mcp`（Streamable HTTP POST，`StreamableHttpPostResponse`）两种目标都受支持；带路径的 Web MCP 端点在 `mcp.endpoints`（PR #4473，open 未合并）。出处：`schema/config.md:backends[].mcp.targets[].sse/.mcp`、`crates/agentgateway/src/mcp/upstream/mod.rs:689`。

8. 配置热加载：文件热加载生效且不中断在飞流（E2 实测），`--validate-only` 可靠前置门禁但漏业务不变量（如 `priority=0`）；重载失败旧配置继续服务，`/api/runtime` 可读运行中配置一致性（`config_synchronized`）。出处：`schema/config.md`、`P0-RESULTS` E2/E8、`crates/agentgateway/src/ui.rs:get_runtime`。

---

## 发现清单

| ID | 严重度 | 目标标签 | 现象 | 证据 | 根因 | 建议方向 | 置信度 |
|---|---|---|---|---|---|---|---|
| R10-001 | P0 | 稳定 | 上游最新正式版仍为 v1.7.0，无 1.7.x 补丁；HEAD 超前但未发布 | GitHub releases API，`v1.7.0` latest 非预发布；`git diff v1.7.0 HEAD --stat` 727 文件 | 上游发布节奏 | 不升级；等待 1.7.1 或在 main 上逐功能验证 | 高 |
| R10-002 | P0 | 稳定 | E17 `outlierdetection` `SystemTime` overflow panic（OpenRouter `:free` 429 的 `x-ratelimit-reset` 纪元时间）**未修复** | `crates/agentgateway/src/http/outlierdetection.rs:60` 与 v1.7.0 字节相同（blob `a66e32a2`），HEAD 未改动 | `UNIX_EPOCH + Duration::from_secs(retry_after)` 后 `duration_since(now)` 在纪元远超当前时间时 panic | 接 429 上游前自行规避（限制 `retry_after` 范围或补丁）并追踪 upstream | 高 |
| R10-003 | P1 | 可诊断 | E19 `upstreamCalls` CEL 在 v1.7.0 不存在 | `git grep upstreamCalls v1.7.0 -- crates/` 无结果；PR #4044（merged 2026-10-29）新增 | 功能在 1.7.0 后才合并 | 追 main 使用，或继续用 span 树推断 | 高 |
| R10-004 | P1 | 可诊断 | `llm.policies.retry` 在 v1.7.0 被拒收（E13），HEAD 已原生支持 | `types/local.rs:2692` `LocalLLMPolicy.retry`（HEAD 独有）；v1.7.0 `LocalLLMPolicy` 无 retry 字段 | 1.7.0 LLM 配置面未开放 retry | 升级到 main 后可用原生 retry 替代顶层 `policies[]` 绕行；1.7.0 保留现有绕行 | 高 |
| R10-005 | P2 | 可诊断 | `gen_ai.request_model`/`gen_ai.response_model`/`gen_ai.provider_name` 语义与 `agw.ai.original_model` 归因源澄清 | `telemetry/log.rs:900-960`（`gen_ai_*` 列填充）、`log.rs:1964`（`agw.ai.original_model`）、`model_router.rs:1441`（原始模型） | 请求体/上游/原始模型三者在重写后会分叉 | 用户平台归因用 `agw.ai.original_model`（公开名），`gen_ai_request_model`（实际上游名）二者并存，不要混用 | 高 |
| R10-006 | P2 | 可诊断 | OTel span 中 `/response` 伪尝试被误当成上游尝试 | `httpproxy.rs:3203-3260`（Primary/Llm 客户端 span）、`webhook.rs:258`（Guardrail/回调 `/response`）、`log.rs:2734-2738`（`outbound.kind/subtype` 属性） | 护栏 webhook 调用也生成客户端 span | 仅按 `kind=Primary && subtype=Llm` 计入尝试，`/response` 视作内部处理 | 高 |
| R10-007 | P2 | 安全 | 管理接口 `/api/runtime`、`/api/config/raw`、`/api/config/effective` **无可配鉴权**，默认靠 `adminAddr` 回环 `127.0.0.1:15000` 隔离；文档称“管理接口默认未鉴权、靠回环安全，不要搬离回环” | `crates/agentgateway/src/ui.rs:99-105`（路由无 auth 中间件）、`config.rs:391-395`（`admin_addr` 默认 localhost:15000）、`secure-ui` 文档（admin 接口保持未鉴权、按默认回环） | 设计上把管理面当本地运维口，不做 HTTP 级鉴权 | 不要把管理端口暴露到公网；如需鉴权在入口代理/网络层做；统一实例按 05 L11 注入非冲突地址 | 高 |
| R10-008 | P2 | 稳定 | `config.storage.mode ∈ {file, hybrid, readOnly}`，默认 `file`；`file` 模式启动时会往配置文件写回 `config.session.key` | `lib.rs:546-556`（`ConfigStoreMode`）、`config.rs:463-469`（hybrid 要求 DB、readOnly 禁止写）、`config.rs:1219-1268`（`persist_session_key` 写文件） | UI 托管配置的写入目标由 storage 决定 | 若要避免写配置文件，用 `readOnly`（配合 `SESSION_KEY` 环境变量）或 `hybrid`（写 DB） | 高 |
| R10-009 | P2 | 性能/稳定 | `modelCatalog` 原生成本追踪：按模型/服务层级/密钥 USD 成本，`cost` 取 响应模型 > 请求模型 > 原始模型；budget 按 key 且落盘每 5s 刷新，但**重启清零** | `schema/config.md:modelCatalog`、`llm/catalog/mod.rs:225-265`（成本查找回退）、`http/budget/database.rs:27-85`（预加载+5s flush） | 预算计数主体在内存，DB 只做预加载/刷新，窗口过期才重置 | 自建账本保留为权威，AG budget 只做单实例兜底 | 中 |
| R10-010 | P2 | 可诊断 | 用量日志导出/查询：`/api/logs/search/get/tail`、`agctl standalone logs`（过滤状态/模型/提供方/trace-id）、OTLP 导出；无独立 UI 导出；SQLite 表结构 1.7.0 后**未变** | `ui.rs` (`/api/logs/*`)、`controller/pkg/cli/standalone/logs.go`、`sqlite_migrations` 仍 2 个且 `git diff` 无变更 | 设计上以管理 API + CLI + OTLP 为查询通道 | 用 `agctl standalone logs` 或直接查 `request_logs`（游标 `started_at + id`），无额外导出需开发 | 高 |
| R10-011 | P2 | 整齐 | `config.sensitiveHeaders` 确切行为：在 `Authorization`/`Proxy-Authorization` 外再额外脱敏列出的头，仅对 trace/debug 输出生效 | `http/mod.rs:mark_sensitive_headers`、`schema/config.md:config.sensitiveHeaders` | 头被标记 `set_sensitive` 后日志/追踪脱敏 | 把系统保护头清单渲染进 `sensitiveHeaders`，不依赖 trace 输出做审计 | 中 |
| R10-012 | P2 | 稳定 | 多实例：`statsAddr`/`readinessAddr` 默认绑全网卡 `[::]:15020/15021`，`adminAddr` 默认回环 `127.0.0.1:15000`；同主机多实例**必须**逐实例配三地址，且每次下发后重新注入 | `config.rs:391-410`（默认值）、`P0-RESULTS` L11（管理/指标/就绪地址可配但适配层未渲染）、`secure-ui` 文档 | 基座网关自身三个监听各独立默认端口 | 用户平台渲染 `config.adminAddr/statsAddr/readinessAddr`，每次下发后注入，避免端口冲突 | 高 |
| R10-013 | P3 | 整齐 | 图片类调用 `/v1/images/generations` 不记词元、不改写模型名；与 1.7.0 行为一致（E14b 结论未被 HEAD 改动推翻） | `log.rs:1449`（`DetectedOperation.Image` → `image_generation`）、模型列表路由单一行，`model_router.rs:92` | images 响应无 `usage` 字段 | 账本对图片类调用按 0 词元或按请求计费，文档说明 | 中 |
| R10-014 | P3 | 可诊断 | 路由**不能**直接按请求体里的 `model` 匹配；`llm.models[].matches` 只支持请求头匹配；虚拟模型 `routing.conditional` 用 CEL `when`（可引用 `llm.requestModel`） | `schema/config.md:llm.models[].matches[].headers`、`llm.virtualModels[].routing.conditional`、`cel.md:llm.requestModel` | 模型匹配在请求解析阶段，body 改写发生后才生效 | 混合形态仍按 public model 名 + conditional 路由，不依赖 body model 匹配 | 中 |
| R10-015 | P2 | 整齐 | schema 趋势：`PricingTier` 新增 `ultrafast/fast` + `Unknown(String)` 兜底；`modelCatalog.serviceTier` 新增两值；budget 新增 DB 迁移；`llm.models[].displayName` 新增；`deny_unknown_fields` 保持，未来字段增量为主，破坏性变更少但不可排除 | `git diff v1.7.0 HEAD -- crates/llm/catalog/mod.rs`、`schema/config.md`、`P0-RESULTS` E8（validate-only 可捕未知字段） | 正向演进，未删除旧字段 | 升级门禁保留 `--validate-only` + 契约测试 + schema 断言，可应对 | 中 |

---

## 专项测量（12 项核对清单 + 专项补充）

本节以“对照表：限制或能力 | 本仓现状 | 上游最新状态（v1.7.0 → HEAD/main） | 上游出处 | 对本项目影响”为结构，逐条填写。查不到的写「未找到」。

### 工单 12 项

| # | 事项 | 本仓现状 | 上游 v1.7.0 状态 | 上游 HEAD/main 状态 | 上游出处 | 影响 |
|---|---|---|---|---|---|---|
| 1 | 最新 release 版本；1.7.0 之后补丁 | 钉 1.7.0 | v1.7.0（2026-10-27），无补丁 | HEAD 超前 727 文件，未发版 | GitHub releases API、`git tag` | 无正式升级版 |
| 2 | E17 outlierdetection SystemTime overflow panic | 已记录并规避（OR :free 不作备源） | 存在，未修 | **未修**（字节相同） | `crates/agentgateway/src/http/outlierdetection.rs:60` | 接 429 上游前需规避，不升级指望修复 |
| 3 | E19 upstreamCalls CEL 静默失效 | 未用，归因靠 span 树 | **不存在** | 已加入（PR #4044，merged 2026-10-29） | `schema/cel.md:upstreamCalls`、`crates/agentgateway/src/cel/types.rs:2367` | 追 main 可直接用，否则保留 span 推断 |
| 4 | LLM 请求内重试原生支持 | 顶层 `policies[]` retry 绕行（挂 `internal/llm:request`） | 不接受（E13，validate 拒收） | `llm.policies.retry` 已加入（attempts/codes/backoff/precondition/condition） | `types/local.rs:2692`、`http/retry.rs` | 追 main 后可替代绕行；1.7.0 保留 |
| 5 | 按上游/按密钥用量归因 | `gen_ai_provider_name`/`gen_ai_request_model` 可用；`agw.ai.original_model` 未用于归因 | 同上 | 同上（语义已明确） | `telemetry/log.rs:900-960,1964`；`cel.md:llm.originalModel` | 归因应改用 `agw.ai.original_model` 作公开名 |
| 6 | 图片类调用不记词元（E14b） | 文档已注明 | 不记词元、不改模型名 | 未变化（单一路由行） | `log.rs:1449`、`model_router.rs:92` | 账本按 0 词元或按请求计 |
| 7 | MCP http 与 streamable、带路径 webhook | 顶层 mcp 节 | sse + mcp（Streamable HTTP）目标 | `mcp.endpoints` 带路径（PR #4473 open 未合并） | `schema/config.md:mcp.targets`、`mcp/upstream/mod.rs` | 带路径 webhook 需等合并或自行适配 |
| 8 | 路由按请求体 model 匹配 | 不支持 | `matches` 仅请求头；conditional 可用 CEL | 同上 | `schema/config.md:llm.models[].matches` | 混合形态仍按 public 名路由 |
| 9 | 配置热加载语义与确认手段；管理接口读运行中配置 | --validate-only 预校验；热加载不中断流 | 生效，旧配置失败回退 | 同；`/api/config/effective`、`/api/runtime` 可读 | `ui.rs`、`config.rs`、`P0-RESULTS` E2/E8 | 现有门禁足够，保留 |
| 10 | 动态 `/v1/models`、modelCatalog 与成本、按密钥预算 | 自建账本；AG budget 仅单实例兜底 | 已支持（/v1/models 元数据、按模型/层级 USD、per-key budget） | budget 落盘+5s flush（post-1.7.0） | `schema/config.md:modelCatalog`、`http/budget/database.rs`、`agctl standalone logs` | 自建账本可降级为诊断/兜底，暂不删 |
| 11 | 提示缓存/超时/护栏等 1.7.0 能力未渲染部分 | 渲染了 guardrails/promptCaching/timeout；未渲染 remoteRateLimit/modelAliases/maxBufferSize/体条件 response-body transform | 上述均支持 | 同上（HEAD 同） | `render.py:634-645`、`schema/config.md:llm.policies.guardrails/promptCaching` | 未渲染部分保持不渲染，或按需追加 |
| 12 | Schema 破坏性变化趋势与升级门禁足够性 | 有 --validate-only + schema 断言 + 契约测试 | deny_unknown_fields，无破坏性删除 | 同上（增量为主） | `schema/config.md`、`P0-RESULTS` E8 | 门禁足够，保留 |

### 本票专项补充（8 问）

| 专项问题 | 结论 | 上游出处 |
|---|---|---|
| 日志里模型名语义（openAI/anthropic 等） | `gen_ai_provider_name` = 协议名（如 `openai`/`anthropic`）；`gen_ai_request_model` = AG 发给上游的模型名（可能被 `params.model` 改写）；`gen_ai_response_model` = 实际应答模型；`agw.ai.original_model` **是**稳定的客户端公开模型名来源 | `telemetry/log.rs:900-960`、`log.rs:1964`、`model_router.rs:1441`、`cel.md:llm.originalModel` |
| 追踪里怎么区分“上游调用”与其他内部处理 | 按 OTel 客户端 span `SpanKind::Client` 且 `agentgateway.outbound.kind=Primary`、`agentgateway.outbound.subtype=Llm`，目标为上游 `host:port`；`/response` 伪尝试是护栏 webhook（`Kind=Policy`/`Subtype=Guardrail`），**不是**上游尝试 | `httpproxy.rs:3200-3260`、`webhook.rs:258`、`log.rs:2734-2738` |
| 本地管理接口鉴权（`/api/runtime`、`/api/config/raw`、`/api/config/effective`） | **无可配鉴权**，默认靠 `adminAddr` 回环 `127.0.0.1:15000` 隔离；官方称 admin 接口默认未鉴权、按回环安全、不宜搬离 | `ui.rs:99-105`、`config.rs:391-395`、`secure-ui` 文档 |
| 指标与就绪监听默认地址与改法 | `statsAddr` 默认 `[::]:15020`（全网卡）、`readinessAddr` 默认 `[::]:15021`；均通过 `config.statsAddr`/`config.readinessAddr` + 环境变量 `STATS_ADDR`/`READINESS_ADDR` 改 | `config.rs:396-410` |
| `config.storage` file/hybrid/readOnly 语义 | `file` = UI 配置写配置文件（含启动时写回 `config.session.key`）；`hybrid` = 写 DB overlay（需 `config.database.url`）；`readOnly` = 禁止 UI 写（配合 `SESSION_KEY`） | `lib.rs:546-556`、`config.rs:463-469`、`config.rs:1219-1268` |
| `modelCatalog` 原生成本追踪程度与自建账本分工 | 按模型/服务层级/密钥 USD 成本；`cost` 取 响应 > 请求 > 原始模型；budget 按 key 且落盘每 5s 刷新，**重启清零**；自建账本仍是权威 | `llm/catalog/mod.rs:225-265`、`http/budget/database.rs:27-85` |
| 用量日志导出/查询途径；SQLite 表结构 1.7.0 后变化 | `/api/logs/search/get/tail`、`agctl standalone logs`（过滤状态/模型/提供方/trace-id）、OTLP 导出；**表结构未变**（2 个迁移，`git diff` 无变更） | `ui.rs`、`controller/pkg/cli/standalone/logs.go`、`sqlite_migrations/` |
| 多实例：同一进程/主机多监听与管理端口能否配 | 三个监听各独立默认端口，同主机多实例**必须**逐实例配 `adminAddr/statsAddr/readinessAddr`，每次下发后重新注入；`localRateLimit` 仅单实例，跨实例共享需远程限流服务 | `config.rs:391-410`、`schema/config.md:localRateLimit` |
| `config.sensitiveHeaders` 确切行为 | 额外头加到 `Authorization`/`Proxy-Authorization` 后，标记 `set_sensitive`，**只脱敏 trace/debug 输出**，不改请求 | `http/mod.rs:mark_sensitive_headers`、`schema/config.md:config.sensitiveHeaders` |

### 专项测量索引

- `evidence/10-ag-upstream/upstream/` — 上游源码 shallow clone（`git log -1` = `888badb` main，2026-11-20；标签 `v1.7.0` = `26f5aebe`）。
- `evidence/10-ag-upstream/releases.json` — GitHub releases 列表。
- `evidence/10-ag-upstream/release-1.7.0-body.md` — v1.7.0 完整 release note。
- `evidence/10-ag-upstream/schema-config-diff.patch` — `schema/config.md` v1.7.0→HEAD diff。
- `evidence/10-ag-upstream/pr-4044.json / pr-4215.json / pr-4473.json / pr-4483.json` — 关键 PR 元数据。
- `evidence/10-ag-upstream/pages/*.html`、`txt/*.txt` — 官方文档站页面（retry、per-key budget、attribution、access log、agctl、storage、secure-ui、cost 等）。
- `evidence/10-ag-upstream/dump_prs.py`、`pr-summary.md` — PR 元数据导出脚本。
- 未运行任何实例，未向 3700/3600/8000 发请求，未执行 docker、未读 `.env.e15`、未访问真实上游。

---

## 可立即执行的小修

以下均为低风险、不改契约、可单独派工：

1. **在归因表达式中加入 `agw.ai.original_model`**：把用户平台 `public_model` 回填为 `agw.ai.original_model`（公开模型名），保留 `gen_ai_request_model` 做实际上游名，消除 anthropic 风格下 `public_model_id` 为 NULL 的归因错误（对应 05 票 R05-001/003）。证据：`telemetry/log.rs:1964`、`cel.md:llm.originalModel`、05 票 L2 矩阵。
2. **OTel 尝试识别按 `kind=Primary && subtype=Llm` 过滤**：把 `decode_attempts` 中把所有 client span 当尝试的逻辑改为只取 LLM 主出站调用，排除 `/response` 护栏回调。证据：`httpproxy.rs:3203-3260`、`webhook.rs:258`、`telemetry.py:124-163`。
3. **渲染 `config.adminAddr/statsAddr/readinessAddr`**：每次下发后在配置顶层注入三地址，避免同主机多实例端口冲突（05 票 L11）。证据：`config.rs:391-410`、`schema/config.md`。
4. **对接 429 上游前做 `retry_after` 范围守卫**：在调用 OpenRouter 等可能返回超大 `x-ratelimit-reset` 纪元时间的上游前，限制 `SystemTime` 运算范围，规避 E17 panic。证据：`outlierdetection.rs:60`（v1.7.0 与 HEAD 相同）。

---

## 待用户裁决

| 决策项 | 选项 | 推荐 | 依据 |
|---|---|---|---|
| 是否追踪上游 main（为 `llm.policies.retry` / `upstreamCalls` / `agctl standalone logs` 做准备） | A. 不追，继续钉 1.7.0 并保留所有绕行；B. 在隔离环境跑 main 验证后决定 | A（短期），B（下一版本窗口） | R10-001/R10-003/R10-004：新能力未发布，追 main 需自行承担未发布版本风险 |
| 管理接口暴露面 | A. 保持回环 + 入口代理鉴权；B. 在基座网关层给 `/api/*` 加鉴权 | A | R10-007：上游本身不提供管理 API 鉴权，官方明确依赖回环隔离 |
| 自建账本与 AG budget 分工 | A. 账本权威 + AG budget 单实例兜底（现状）；B. 逐步把额度下放到 AG modelCatalog + budget | A（现阶段） | R10-009：AG budget 重启清零，不足以做持久精确计费 |
| 混合渲染形态迁移到完整 `gateways/routes/backends[].ai` | A. 保持简化 `llm` 模式；B. 开始规划渲染层迁移 | B（长期） | R10-004/R10-012：完整形态已支持请求内跨组 failover，是“无感重试”的原生路径 |

---

## 局限与未覆盖

- 未执行任何 agentgateway 实例（红线：只读调研、不碰用户实例端口），所有结论来自源码、schema、release note、官方文档站与 P0-RESULTS 已有实测；未对 1.7.0 之外的版本做运行时验证。
- `upstreamCalls` CEL 与 `llm.policies.retry` 的**运行时行为**仅从源码与 PR 描述断定，未在实例上跑；标记为“源码/文档断定，未实测”。
- 带路径的 MCP webhook 端点（`mcp.endpoints`）对应 PR #4473 处于 open 状态，未合并到 v1.7.0，故列为“未合并、不可用”。
- 未查清：上游是否对“管理端口暴露面”有正式的安全建议文档（仅在 secure-ui 文档中以“按默认回环、不要搬离”口头表达）；`gen_ai_provider_name` 在不同 api_style 下的确切取值与 05 票 L2 矩阵基本一致，未在文档站单独页落实（源码已确认）。
- 未覆盖：Kubernetes/xDS 模式下的对应能力（本票聚焦 standalone 基座网关）、`agctl` 的全部子命令与退出码、模型目录的离线导入流程（`agctl catalog import` 仅在 controller 目录见到，未展开）。

---

## 证据索引

| 项目 | 路径 / 命令 | 端口 |
|---|---|---|
| 上游源码 | `git clone --depth 1 https://github.com/agentgateway/agentgateway.git` → `.scratch/system-overhaul/evidence/10-ag-upstream/upstream/`；`git log -1` = `888badb`；标签 `v1.7.0` = `26f5aebe` | — |
| Releases 列表 | `curl api.github.com/repos/agentgateway/agentgateway/releases` → `releases.json` | — |
| Schema doc diff | `git diff v1.7.0 HEAD -- schema/config.md` → `schema-config-diff.patch` | — |
| 关键 PR | `pr-4044.json/4215.json/4473.json/4483.json`（元数据） | — |
| 官方文档页面 | `.scratch/system-overhaul/evidence/10-ag-upstream/pages/*.html` + `txt/*.txt`（retry、per-key budget、attribution、access log、agctl、storage、secure-ui、cost） | — |
| 只读约束遵守 | 未修改任何已有文件；未执行 git 写命令、`npm install`/`build`；未向 3700/3600/8000 发请求；未执行 docker；未读写 `api/.data_store/`；未读 `.env.e15`；未向真实上游发请求；唯一可写范围为本报告与 `evidence/10-ag-upstream/` | — |

报告完毕。唯一可写产出：`.scratch/system-overhaul/research/10-ag-upstream.md`（本文）与 `.scratch/system-overhaul/evidence/10-ag-upstream/`。
