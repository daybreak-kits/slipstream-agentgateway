# 05 · 适配层与 agentgateway 对接审计

## 结论

1. **P0** L2 已独立复现：Anthropic 风格上游的事件把 `gen_ai_request_model`（上游模型）写进 `public_model`、把协议名 `anthropic` 写进 `provider`，相应花费条目 `public_model_id=NULL`，错误归因会进入按公开模型的报表与账单；OpenAI 风格也会出现“请求模型≠公开模型”的错归因，典型证据是 Lead 站点 A 的 `public_model=glm-5.3-flash, requested_model=open-bigmodel-cn/glm-5.3-flash`。
2. **P1** L3 已独立复现：每个请求都多出一条 `/response` + `NoHealthyBackend` 的伪尝试；真实尝试的 `upstream_ref` 是 HTTP 路径而非 `{上游 id}#{密钥序号}`，多上游共用 base_url 时路径映射还会主动判歧义返回空串。
3. **P1** L1 已独立复现且定性为“从不探测”：基座网关在运行、`/api/runtime` 与 `/metrics` 有真实版本/同步状态时，`GET /admin/config/status` 仍返回 `process_version="unknown"`、`listening=false`；`status()` 只读文件 hash，SPI 默认甚至就是这两个值。
4. **P1** L11（Lead 追加线索）已复现：渲染层不输出 `config.adminAddr/statsAddr/readinessAddr`，钉住二进制默认占用 15000/15020/15021，同机第二个基座网关起不来，用户平台也没有自己可控的地址去探测运行态。
5. **P1** L10 的“请求内重试”受控实测给出了明确边界：默认 `retry=None` 时首个 500 原样回客户端（与 ADR-024 一致，但与 ADR-010/013/015 旧表述**冲突**）；打开顶层 `policies[]` retry 后同请求内确实会 500→200，且重试链把最终模型写成每一步的 model。
6. **P2** 下发主链路可用且快：5 次权威 HTTP 下发 79–95ms，其中二进制 `--validate-only` 中位数 37.5ms、归一化 SHA256 中位数 0.234ms；但密钥文件是多文件逐步 `os.replace`，崩溃时可留下半套密钥，配置 marker 在替换之后才写。
7. **P2** 归一化对 AG 写回的 `config.session.key` 只做行级删除；当 `session:` 块嵌在 `config:` 下时，现行算法会把同一 `config:` 段后续兄弟行一起吃掉，从而掩盖后续行的漂移。
8. **P2** 基座网关原生 `config.sensitiveHeaders`、`modelCatalog`、`standardAttributes`、`storage.mode` 均未渲染；请求头在本次日志属性中未见泄漏，但元数据/成本/归因能力与自建账本的关系需要用户裁决。
9. **P2** 用量游标为 `(started_at,id)`，基座网关重启清库或时钟回拨时会按代码路径跳过新事件（静态推断，未在本次实测中触发），需专门回归。
10. **P2** 本票按 Lead 增量说明把“L6”解释为 `config.session.key` 归一化线索；研究约定表格里的 L6 是 `/admin/logs` 422，归 04 票，不在此重复。

## 发现清单

归因类别限定为“基座网关限制 / 适配层债务 / 边界设计问题”。置信度“高”= 一手代码路径 + 实测复现；“中”= 一手代码路径但本票未触发运行时条件。

| ID | 严重度 | 目标标签 | 归因 | 现象 | 证据 | 根因 | 建议方向 | 置信度 |
|---|---|---|---|---|---|---|---|---|
| R05-001 | P0 | 稳定/整齐/可诊断；安全 | 边界设计问题 | Anthropic 风格上游请求 `gpt-4o`/`claude-3-7-sonnet` 的用量事件：`public_model=nebula-chat-1/2`、`provider=anthropic`、`upstream_model=nebula-chat-*`；对应 2 条花费条目 `public_model_id=NULL`。OpenAI 风格也存在请求模型与公开模型不一致：本次 `glm-flash` 的 `public_model=glm-5.3-flash`、`requested_model=glm-flash`、`public_model_id=NULL`；Lead 站点 A 同类事件更多（`requested_model=open-bigmodel-cn/glm-5.3-flash`）。这说明错归因不是非 OpenAI 风格独有。 | 本栈 `evidence/05-adapter-agentgateway/usage-summary.txt`、API GET `/admin/logs/{event_id}/attempts`；`api/src/l03_adapters/agentgateway/usage.py:183-185`；`api/src/l05_service/usage_ingest.py:558,570`；Lead 站点 `site-a/audit.db` 只读核对一致 | AG `request_logs` 的 `gen_ai_request_model` 在 Anthropic provider 下记上游模型、`gen_ai_provider_name` 记协议名；适配器把它直接当系统事实 `public_model`/`provider` 入库，没有用已有的 `agw.ai.original_model` 恢复对外名，也没有把协议名归一化为上游身份。花费条目按 `public_model` 名查 ID（`usage_ingest.py:558`），查不到即空。 | 以 `attributes_json.agw.ai.original_model` 为 `public_model` 首选事实；`provider` 不得存协议名，优先存 `{上游 id}#{seq}`（若无该 wire 事实则留空并显式标注“不可得”）；回填历史事件的 `public_model`/`provider` 并重跑受影响账期报表。 | 高 |
| R05-002 | P1 | 稳定/整齐/可诊断 | 适配层债务 | 4 个真实请求（OpenAI 与 Anthropic 各 2）全部产生第 2 条 `upstream_ref="/response"`、`error_type="NoHealthyBackend"`、`status_code=NULL`、`outcome="unknown"` 的尝试；API `/admin/logs/{event_id}/attempts` 直接把它呈现给用户。 | `evidence/05-adapter-agentgateway/attempts-summary.txt`；`api/src/l03_adapters/agentgateway/telemetry.py:124-163`；`api/src/l06_api/routers_ops.py:400-424` | `decode_attempts()` 把同一 trace 下所有 `kind=client` span 都当一次上游尝试，未按语义区分“上游调用”与改写/响应处理等内部 client span（本次 observed 为路径 `/response`）。`_outcome(None)` 固定产生 `unknown`。 | 按 span 属性白名单过滤：只接受同时具备 LLM 上游语义（`gen_ai.provider.name`/`gen_ai.request.model` 或已登记上游路径）的 client span；把 `/response` 类内部 span 丢弃或单列为非尝试事件；补充黄金 OTLP fixture。 | 高 |
| R05-003 | P1 | 稳定/整齐/可诊断 | 适配层债务 | 真尝试的 `upstream_ref` 是 `/v1/messages`（Anthropic）或 `/v1/chat/completions`（OpenAI），不能解析成上游；`/admin/logs/{event_id}/attempts` 返回的 `upstream_name` 就是路径字符串、`upstream_key_seq=null`。4 个 seed 上游全部指向同一 `http://127.0.0.1:3805/v1` 时，路径映射对 `/v1/chat/completions` 返回空串。 | `evidence/05-adapter-agentgateway/attempts-summary.txt`；`api/src/l03_adapters/agentgateway/telemetry.py:75-105,152`；`api/src/l05_service/attempts.py:193-229`；静态最小复现 `register_upstream_paths([u1,u2,u3同路径])` → `resolve_upstream('/v1/chat/completions') == ''` | 适配器用 base_url 的 path 反推 provider（ADR-028 实现选择），AG 的 client span 又没有直接给 provider id；这正是 ADR-028 所说的“AG 1.7 只支持 push OTLP，没有其它可靠逐次上游身份来源”。多上游同 path 时映射歧义被主动丢弃，fallback 到 HTTP 路径。 | 不能靠 path 猜身份：要么让 AG 在 span 属性里提供 provider 引用（需上游能力/配置证实），要么在 adapter 侧按 `(trace, 时间顺序, 渲染出的 targets)` 对齐，失败时诚实写空而不是写路径；UI 对未知引用显示“未知上游”，不要显示 path。 | 高 |
| R05-004 | P1 | 稳定/可诊断 | 适配层债务 | 基座网关进程正常服务：`netstat` 3885/3865/3866/3867 全部 LISTENING，`curl /v1/chat/completions` 返回 200，AG 本地 `/api/runtime` 返回 `build.version="True"`、`configReload.synchronized=true`；用户平台 `/admin/config/status` 仍为 `process_version="unknown"`、`listening=false`。这是“从不探测”，不是“探测方式失效”。 | `api/src/l03_adapters/agentgateway/adapter.py:383-384` → `api/src/l03_adapters/agentgateway/apply.py:187-216`（只读文件 hash）；`api/src/l03_adapters/spi.py:94-99`（默认值就是 unknown/false）；`api/src/l06_api/routers_config.py:47-64`；实测输出见证据目录 `status-before.txt`、`runtime.txt` | `status()` 只回答“文件是否等于上次 apply 的 marker”，`process_version`/`listening` 从未被赋值；fake/mock 适配器反而填了值（`fake.py:208-212`、`mock.py:94-98`），真实适配器最弱。 | 在渲染出可控的 adminAddr 后，由适配器只读探测本地 `/api/runtime`（版本、synchronized、lastError）与 `/metrics` 的 `agentgateway_config_synchronized`，并把结果填进 `DataPlaneStatus`；探测失败要明确区分“未配置/不可达/已配置但异常”，不要用默认 unknown 冒充。 | 高 |
| R05-005 | P1 | 稳定/可诊断/整齐 | 适配层债务 | 两个基座网关不能同机：第一实例默认监听 15000/15020/15021，第二实例启动日志为 `Error: readiness server starts ... (os error 10048)`；把 `config.adminAddr/statsAddr/readinessAddr` 写进证据目录 config 后才启动成功。渲染落点是 `render_config()` 只写 `gateways.default.port`（`SLIPSTREAM_AG_LLM_PORT`）与 `config.logging.database.url`，三项管理地址完全没有代码生成。 | `api/src/l03_adapters/agentgateway/render.py:575-665`；`ops/experiments/ag-lab/schema-config.json` 的 `$defs/RawConfig.properties.{adminAddr,statsAddr,readinessAddr}`；`evidence/05-adapter-agentgateway/ag.log`、重定位前后的 `netstat` 输出 | 渲染层只把“客户端端口”当部署事实，管理/指标/就绪地址漏了；默认值又是固定端口，导致单机多实例不可行，L1 探测也没有可控目标。 | 在适配器 deployment 命名空间增加三个中性运行参数（端口可配、默认可保持兼容），由 render 写入 `config:`；确保 apply 后注入不会被下次下发冲掉；安全影响交由 07 票评估。 | 高 |
| R05-006 | P1 | 稳定 | 适配层债务 | 用量游标取 `(started_at,id)`（`WHERE started_at > ? OR (started_at = ? AND id > ?)`）。基座网关重启清库后新行 id 重新计数、时间戳可能早于用户平台保存的上一个 cursor，按代码路径会跳过这些新事件；中断数小时后的 cursor 同样只按 started_at 前进。 | `api/src/l03_adapters/agentgateway/usage.py:100-112,142-167`；`api/src/l05_service/usage_pull.py:20-29`；`api/src/l07_jobs/wiring.py:38-45`（默认 `job_interval_seconds=60`） | 复合游标依赖基座网关 id 的单调性和时钟不回退，两个前提都不由适配器控制；用户平台持久化了 cursor 但基座网关没有对应的断点续传语义。 | 采用“水位线 + 回看窗口 + event_id 幂等”：cursor 保存成功后仍回看最近 N 分钟，靠 `gateway_usage_events.event_id` 去重；或要求 AG 暴露单调序号/启动实例 id；补“重启清库/时钟回拨”回归。 | 中（静态代码路径，本票未重启生产式基座网关验证） |
| R05-007 | P2 | 整齐/可诊断 | 适配层债务 | `normalized_text()` 对 `config:\n  session:\n    key: abc\n  logging: x` 的结果是 `config:`——`session:` 之后的整个 `config:` 兄弟段都被删掉；对 `config:\n  session: {key: abc}\n  logging: x` 同样如此（实测函数输出）。这会让 session 块之后的配置漂移被 hash 比较掩盖。 | `api/src/l03_adapters/agentgateway/apply.py:227-275`；实测命令见证据索引 §7；AG 启动日志 `generated a session key and wrote it to config.session.key`（Lead 站点与本次首启均出现） | `strip_session_fields()` 的“缩进即属于 session 块”启发式对嵌套 `config.session` 不成立；且只匹配字面 `session.key`，不处理 YAML 内联 map。 | 用 YAML 解析删除精确的 `config.session` 路径（保留锚点/注释需求则改为行号作用域：仅删比 `session:` 更深缩进的行，遇到同级或更浅即停止）；补 golden：嵌套 `session` + 后续兄弟字段 + 内联 map + 漂移测试。 | 高（函数级实测） |
| R05-008 | P2 | 整齐/可诊断 | 边界设计问题 | L10 现象与三份旧文档表述冲突：ADR-010 E1、ADR-013 决策 B、ADR-014 v2 落地、ADR-015 都写“默认/不实现请求内重试”；ADR-024（2026-11-19 用户裁决）又明确“主目标失败→同请求内切层”，顶层 `policies[]` retry 可配置。实测两种行为各自成立：默认 `retry=None` 首 500 原样回客户端；打开 retry 后同请求 500→200。 | `docs/DECISIONS.md:196,263,265,318,326,336,434-444`；`api/src/l05_service/policy_store.py:49-73`；`api/src/l03_adapters/agentgateway/render.py:276-300`；`evidence/05-adapter-agentgateway/attempts-summary.txt` | 是**文档口径冲突**，不是代码 bug：ADR-024 的“可配置”没有回写旧 ADR 与 GLOSSARY 的“不承诺”表述；UI/操作者无法从现行文档判断默认值。 | 请用户裁决：保留 ADR-024 并在 ADR-010/013/014/015 加“已被 ADR-024 取代”的显式注记，或收回请求内重试能力。当前代码默认与 ADR-024 一致，建议前者。 | 高 |
| R05-009 | P2 | 整齐/可诊断 | 适配层债务 | retry 开启后的尝试链每一步 `model` 都是 `llama-3.3-70b`（最终成功的上游模型），而第 1 层实际打的是 `mistral-large`；客户端请求模型 `audit-retry-on` 也未进入尝试链。 | `evidence/05-adapter-agentgateway/attempts-summary.txt` 中 correlation `f8e59295…`/`601c9881…`/`eab63385…`；`api/src/l03_adapters/agentgateway/telemetry.py:108-115,144-161` | `decode_attempts()` 用 server 根 span 的 `gen_ai.response.model`/`gen_ai.request.model` 给所有 client span 赋同一个 `model`；根 span 在重试后已经是最终模型。 | 优先从每个 client span 自己的 `gen_ai.request.model` 取逐次模型；根模型另存为“最终模型”事实（若契约允许）；与 R05-003 一起做 span→attempt 对齐。 | 高 |
| R05-010 | P2 | 整齐/上手 | 适配层债务 | `config.storage`、`config.sensitiveHeaders`、`config.modelCatalog`、`config.standardAttributes` 均未渲染。schema 显示 `storage.mode ∈ {file, hybrid, readOnly}`；`sensitiveHeaders` 是“从 trace/debug 输出脱敏的附加请求头”；`modelCatalog` 是成本目录源；`standardAttributes` 可用 CEL 填 `agentgateway.user/group/session`。本次请求日志 `attributes_json` 未出现任何 header 键（未见 Authorization 泄漏，但 trace/debug 输出未逐项验证）。 | `ops/experiments/ag-lab/schema-config.json` 对应 `$defs/RawConfig` 与 `$defs` 定义；`api/src/l03_adapters/agentgateway/render.py:611-665`；本次 raw_json 属性键清单见证据目录 `raw-attrs.txt` | 适配层只渲染业务所需最小子集；AG 的本地运行时能力没有进入能力矩阵与配置面。 | 分项评估：`storage.mode=hybrid/readOnly` 可能是 L6 写回根因的结构性解法；`sensitiveHeaders` 应把系统保护头清单（`policy_store.DEFAULT_POLICY_CONFIG.transformations.protected_request_headers`）渲染下去；`modelCatalog` 与自建账本二选一或仅用于诊断；`standardAttributes` 可改善 user/group 归因但不能替代公开模型/上游身份事实。 | 高（schema/代码）/ 中（trace 输出未逐项验证） |
| R05-011 | P2 | 稳定/整齐 | 适配层债务 | apply 的原子性是“单配置文件原子替换 + 读回确认”，但每把密钥是独立临时文件 + `os.replace`，没有跨文件提交；用户平台重启后 `ConfigApplier._history` 丢失，`rollback()` 会先失败再由 `Rollout` 用归档 artifact 重放。marker 在配置替换之后才写，崩溃窗口内 `status()` 报 `config file present; no apply marker`。 | `api/src/l03_adapters/agentgateway/apply.py:52-130,157-185`；`api/src/l03_adapters/agentgateway/credentials.py`；`api/src/l05_service/rollout.py:155-182`；契约 `docs/contracts/adapter-spi.md:79-98` | 多资源下发没有统一事务/版本目录；回滚历史只存在进程内存。 | 用版本化目录或清单文件把 config + 全部 key 文件作为一次提交（先写齐再切换指针），marker 与配置同事务；跨重启回滚继续以用户平台归档为准并显式记录“driver history lost”。 | 中（崩溃窗口未实测，代码路径明确） |

**严重度统计**：P0 = 1（R05-001）；P1 = 5（R05-002、003、004、005、006）；P2 = 5；P3 = 0。

## 专项测量

### 1. 下发链路分步耗时表

隔离栈（3895/4395/3885/3805），被测配置为 seed + 5 个 revision 后的完整 IR，包含 7 个 provider、多公开模型、顶层 retry（打开那次）与 tracing。

| 步骤 | 测量方式 | 结果 | 证据/代码落点 |
|---|---|---|---|
| `POST /admin/config/apply` 端到端（含 build_render_plan、IR 自校验、driver.validate、凭据物化、render、binary validate、写文件、marker、归档） | 连续 5 次权威 HTTP 请求，客户端计时 | 95.2 / 79.1 / 88.0 / 84.8 / 80.7 ms（中位数 84.8ms） | `evidence/05-adapter-agentgateway/timings.txt` |
| 其中 `--validate-only` 二进制预校验 | 直接调 `build_validator(...)(config_path)` 5 次 | 43.2 / 41.4 / 35.9 / 35.8 / 37.5 ms（中位数 37.5ms） | 同上；`api/src/l03_adapters/agentgateway/binary_validate.py` |
| 其中归一化 SHA256 | 直接调 `hash_normalized_text()` 5 次 | 0.334 / 0.294 / 0.234 / 0.225 / 0.187 ms（中位数 0.234ms） | 同上；`apply.py:235-237` |
| `GET /admin/config/status` | 连续 10 次 | 4.26–9.92 ms（多数 ≈4.5ms） | `timings.txt` |
| 手改配置后漂移可见性 | `printf '\n# drift probe\n' >> config.yaml` 后立刻 GET status | 第一次请求即返回 `config drift: file 85014ff9e2a9 != applied 250abcb65485` | `timings.txt`；说明漂移检测是“读时比对”，无后台周期延迟 |
| 默认拉取周期 | 代码 | `job_interval_seconds=60.0`；控制台用量最多滞后一个周期 + 拉取/入库时间，本次实测手动请求到可见为数秒内（下一次 job tick） | `api/src/l01_core/settings.py:132`、`api/src/l07_jobs/wiring.py:38-45` |

Lead 的 L9（约 1.1 秒）为单次冷测量；本次热路径中位数 84.8ms。差异来自进程/文件缓存与测量边界，未把任一单次值当定值。

### 2. 已知边界与代码落点对照表

| 已知边界 / 文档说法 | 代码落点 | 本次实测 |
|---|---|---|
| 默认不做请求内重试（ADR-010 E1 / ADR-013 / GLOSSARY §2） | `policy_store.DEFAULT_POLICY_CONFIG.retry=None`；`render._render_route_retry()` 只在 retry 非 None 时输出顶层 `policies[]` | 已复现：首层 500 直接回 500，无同请求切换（3 次） |
| 可配置重试（ADR-024）→ 顶层 `policies[]` 挂 `internal/llm:request` | `render.py:276-300`、`schemas.py:674-695`、`routers_policies.py:136-150` | 已复现：`attempts=2, codes=[400,429,500]`，500→200；4xx 需配 health 的校验门生效 |
| 首字节后不切换 | 基座网关行为；`render.py:80-92` 注释 | 未测流式切备；本次为非流式请求 |
| conditional × 多密钥首条独占（E20/ADR-026） | `rendering.py:171-199`、`render.py:375-385` 区域 | 未改 conditional 配置；静态核对一致 |
| 多密钥 provider/模型别名 `{upstream_id}#{seq}` / `{model}#k{seq}`（ADR-026） | `rendering.py:275-283`、`render.py:319-335` | 配置文件中 7 个 provider 名均带 `#1/#2/#3`；但 usage/attempts 的 wire 没有把这个身份带回来（R05-001/003） |
| `request_logs` 1 请求 1 行 | `usage.fetch_events()` 直接映射 | 已复现：多次重试仍只 1 条用量事件；重试过程只在 `request_attempts` |
| 遥测 loopback + 8MB + 端口占用降级 | `telemetry.py:35-40,226-287` | 4395 正常 LISTENING；未模拟端口占用/超包体 |
| AG 写回 `config.session.key` | `apply.py:227-275`（行级归一化） | 首启日志出现写回；归一化算法对嵌套 `config.session` 有覆盖缺陷（R05-007） |
| 管理/指标/就绪地址可配 | `ops/experiments/ag-lab/schema-config.json::$defs/RawConfig` | 适配层未渲染（R05-005）；注入 `config.adminAddr=127.0.0.1:3865` 等后同机可启动 |

### 3. 能力矩阵核对表

| 能力 / 配置面 | AG 1.7.0 是否支持 | 适配层是否使用 | 证据 |
|---|---|---|---|
| `routing.priority_failover` / weighted / conditional | 是 | 是（三种模式渲染） | `render.py:575-665`；seed 8 个公开模型含 failover/weighted |
| 顶层 `policies[]` route-level retry + health | 是 | 是，默认关闭 | `render.py:276-300`；本次受控打开/关闭 |
| `llm.policies.retry` | 否（拒收） | 否，显式 error | `adapter.py:54-129`、`ir-and-rendering.md §7` |
| `config.validate_only` / 热加载 | 是 | 是（每次下发预校验；不重启进程） | `binary_validate.py`、`apply.py:52-130`；本次 5 次下发均 `Configuration is valid!` |
| `frontendPolicies.tracing` + 私有 OTLP 接收 | 是 | 是（`observe.request_attempts` verified=true） | `render.py:536-554`、`telemetry.py`；4395 收到 span 并落 49 条 attempts |
| `request_logs` schema（26 列） | 是 | 是，frozenset 断言 | `usage.py:25-56,81-97`；实际 AG DB pragma 26 列吻合 |
| `storage.mode`（file/hybrid/readOnly） | 是（schema） | 否 | schema `RawStorageConfig` / `ConfigStoreMode`；`render.py:611-665` 无输出 |
| `sensitiveHeaders` | 是（schema） | 否 | schema 描述“从 trace/debug 脱敏”；本次日志属性未见 header 键，trace 输出未验证 |
| `modelCatalog` | 是（schema，成本目录） | 否 | schema `ModelCatalogSource`；本项目账本按 ADR-010/020 自建 |
| `standardAttributes`（user/group/session） | 是（schema） | 否 | schema 描述；`usage.py:186` 现取 `agentgateway_user`（本次为 key hash） |
| `adminAddr` / `statsAddr` / `readinessAddr` | 是（schema） | 否 | R05-005；默认 15000/15020/15021 冲突 |
| `config.session.key` 自动写回 | 是（启动行为） | 仅以行级归一化容忍 | R05-007；ADR-010 E8 要求读回比对排除 session 字段 |
| fake / mock 双适配器 | 不适用 | 并存；fake 实现全部 SPI，mock 只覆盖简化主流程 | `fake.py:208-212`、`mock.py:94-98`、`docs/SYSTEM-BOUNDARY.md §8` |

### 4. 三种接口风格的 L2 矩阵（受控复现）

所有上游 base_url 指向 `127.0.0.1:3805/v1`；客户端统一用 OpenAI 风格 `/v1/chat/completions` 访问公开模型。

| api_style | 公开模型 | AG 原始日志 `gen_ai_provider_name` | 用户平台 `provider` | 用户平台 `public_model` | `charge.public_model_id` |
|---|---|---|---|---|---|
| `openai_chat` | `glm-5.3` | `openai` | `openai` | `glm-5.3`（恰好等于上游模型） | 非空 |
| `anthropic_messages` | `gpt-4o` | `anthropic` | `anthropic` | `nebula-chat-1`（错） | NULL |
| `anthropic_messages` | `claude-3-7-sonnet` | `anthropic` | `anthropic` | `nebula-chat-2`（错） | NULL |
| `openai_responses`（临时把 `127-0-0-1-8000` 改成该风格后测） | `glm-flash` | `openai` | `openai` | `glm-5.3-flash`（错） | NULL |
| OpenAI 风格（Lead 站点 A，自动公开名） | `127-0-0-1-3801/glm-5.3` | `openai` | `openai` | `glm-5.3`（错） | 见 Lead 只读库（请求模型与公开模型不一致） |
| OpenAI 风格（本栈，临时切换 `openai_responses` 后测） | `glm-flash` | `openai` | `openai` | `glm-5.3-flash`（错） | NULL（该公开模型由 auto-public 场景产生） |

`requested_model`（来自 `agw.ai.original_model`）在每一行都正确保存了调用方使用的公开模型名——事实源已在手，只是没被用于 `public_model` 列。

### 5. L10 受控矩阵

同一公开模型两个成员：priority 0 = `mistral-large`（模拟上游恒 500），priority 1 = `llama-3.3-70b`（200）。每次调用前记录 attempt 水位，调用后等遥测落库再读链。

| retry 配置 | 客户端结果（连续 3 次） | 尝试链（真实 span） |
|---|---|---|
| 关闭（`retry=None, health=None`，默认） | 500 / 200 / 500。第 1 次 500 直接回客户端，第 2、3 次因 AG 进程内健康驱逐已在后续请求切到第 2 层 | 500 请求：`1 × mistral-large 500`；200 请求：`1 × llama-3.3-70b 200` + `/response` 伪尝试。无同请求切换 |
| 打开（`attempts=2, codes=[400,429,500,502,503]`，`health.unhealthy_expression="response.code >= 400"`、`consecutive_failures=1`） | 3 次全部 200 | 第 1 次：`500(mistral) → 500(llama) → 200(llama)`；后两次：`500(llama) → 200(llama)`。全部带 `/response` 伪尝试，且 model 列都记最终 `llama-3.3-70b` |

补充：`code-400` / `code-429` / `code-500` 三个模拟模型已创建并验证 4xx 与 health 配对校验门生效（retry.codes 含 4xx 而 health 缺失时 PUT 422）；为避免成员叠加污染矩阵，最终测试恢复为原始两成员。该组合的客户端结果与 500 一致：关闭时回原状态，打开时同请求切层。

### 6. L1 可探测性对照

| 观察面 | 地址/方式 | 结果 |
|---|---|---|
| 用户平台 `GET /admin/config/status` | 3895 | `process_version="unknown"`, `listening=false`，即使基座网关活着 |
| 用户平台 `GET /admin/health` | 3895 | `status=ok`, `data_plane_port=3885`，但这是配置存在性，不是进程探测 |
| AG 本地管理 `/api/runtime` | 3865（注入 `config.adminAddr` 后） | 200，`build.version="True"`, `gitRevision=26f5…`, `configReload.synchronized=true`, `lastError=null` |
| AG 本地 `/api/config/effective`、`/api/config/raw` | 3865 | 200，可读回生效配置；可做“运行态配置 hash”对照 |
| AG stats `/metrics` | 3866（注入 `config.statsAddr` 后） | 200，`agentgateway_config_synchronized 1`、`agentgateway_build_info{tag="True"} 1` |
| AG readiness 端口 | 3867（注入 `config.readinessAddr` 后） | LISTENING，但 `/`、`/ready`、`/readyz`、`/health*` 均 404；只能做 TCP 可达性探测，不能当 HTTP 健康语义 |
| 客户端 `/v1/models` | 3885 | 无密钥 401；带连接密钥可 200；代价是发一次真实客户端请求，不适合作为 status 探针 |

## 可立即执行的小修

以下均不改跨层契约、可单独派工：

1. **L2 快速纠偏**：`usage.py:_row_to_event()` 优先用 `attributes_json.agw.ai.original_model` 填 `public_model`；`provider` 在无法取得上游 id 时留空而不是写协议名。先加回归测试再改，避免影响 `requested_model` 现有语义（`usage.py:237-244` 已有解析函数可复用）。
2. **L3 过滤伪尝试**：在 `telemetry.decode_attempts()` 增加白名单，只保留带 LLM 上游语义的 client span；给 `/response`+`NoHealthyBackend` 加一条反例测试。同步修 `upstream_ref` 的 fallback：无身份写空串，不写 HTTP 路径。
3. **L6 归一化**: 把 `strip_session_fields()` 的删除范围限制为比 `session:` 更深的缩进行；加 `config:\n  session:\n    key: …\n  logging: …` 的 golden 测试；同时覆盖 `session: {key: …}` 内联写法。
4. **L11 渲染三项地址**：在 `deployment.py`/`render.py` 把 adminAddr/statsAddr/readinessAddr 写成可配（默认沿用 15000/15020/15021 以保持兼容），先解决同机多实例；再做 L1 的 `/api/runtime` 只读探测。
5. **文档同步**：在 ADR-010、ADR-013、ADR-014、ADR-015 与 GLOSSARY 的“不重试”条目上加“已被 ADR-024 取代；默认关闭、可配置开启”的注记；文案与 `/admin/policies` 的 `retry` 开关对齐。
6. **能力矩阵补齐**：把 `config.sensitiveHeaders` 与系统已有的 `protected_request_headers` 列表接通；在能力矩阵声明 `storage.mode` / `modelCatalog` / `standardAttributes` 的“未使用”状态与原因，避免能力表看起来像“AG 全部能力已用”。
7. **JOB 日志降噪**（与 08 票重叠，仅注记）：基座网关未启动时的 usage_pull ERROR+堆栈属预期状态，建议降级为 warning，不要在本票重复实现。

## 待用户裁决

### 1. 保存与下发的关系

- 现状：一次下发是全量 IR 渲染（seed 当前 7 个 provider、8+ 个公开模型、全部客户端 key hash）、全部密钥文件物化、一次二进制预校验、一次配置原子替换与 marker；实测 79–95ms。业务保存（如改公开模型成员）本身不自动下发，少数路径（如冷却启停 ADR-027）会主动触发 `Rollout.apply`。
- 风险边界：配置文件读回确认是原子的，但密钥文件不是跨文件事务；失败 revision 归档；成功 apply 会 supersede 全部旧 active，marker 在最后写。频繁“每次保存自动下发”会把一次配置错误放大成全量密钥重写与全局热加载。
- 选项：A. 维持显式下发，保存只改库并标脏；B. 每次保存自动全量下发；C. 保存进入 pending，由定时/人工批量一次性下发，并提供 dry-run diff。
- **推荐 C**：保留“保存 ≠ 下发”的语义，增加待下发标记与 dry-run；下发按“全量配置 + 全量密钥”一次性提交（先版本目录再切指针），把风险边界收敛到一次原子切换。

### 2. 运行态可见性

- 能探测到：AG 本地 `/api/runtime`（版本、gitRevision、`configReload.synchronized`、`lastError`）；`/metrics` 的 `agentgateway_config_synchronized` 与 build info；`/api/config/effective` 可拿生效配置；客户端端口 `/v1/models` 可达性（需鉴权）；readiness 端口 TCP 可达（但无 HTTP 健康路径）。
- 探不到：当前 `status()` 只看文件，不回答进程是否在跑；readiness 没有可读的 HTTP 语义；OTLP 接收器丢数（端口占用/413/400）没有用户可见告警；AG 进程内健康/驱逐状态不在用户平台持久化（ADR-010 E3）；trace 丢数无法从 request_attempts 反推。
- 选项：A. 保持文件 hash 单一事实，UI 不显示运行态；B. 适配器在渲染出 adminAddr 后只读探测 `/api/runtime`，把版本/同步/最后错误填进 status，失败降级；C. 再引入独立健康 worker 周期写快照。
- **推荐 B**：低成本、边界内（适配器私有端口与 wire），并把“配置一致”和“进程健康”分成两个字段，不要用一个 `listening` 布尔值混表示。

### 3. 部署拓扑与三条约束解耦代价

| 约束 | 当前绑定点 | 解耦选项与代价 |
|---|---|---|
| 配置目录共享卷 | `SLIPSTREAM_DATA_PLANE_CONFIG_DIR` + AG 按配置文件相对路径解析 `keys/*.key`；apply 必须在 AG 能看到的文件系统上写 | 改成 AG 管理 API/远端配置源：需要基座网关提供带鉴权的配置推送/读取接口（当前 pinned 1.7 只有本地文件 + 管理 UI，不支持我们要的原子多资源语义），代价高；短期先渲染三项管理地址，至少允许同机多实例，不算真正跨机解耦 |
| 日志库同机 | `SLIPSTREAM_AG_DB_PATH` 指向 AG SQLite，适配器以 `mode=ro` 打开并断言 26 列；payload 与保留清理也直接操作该库 | 改成日志导出/查询 API 或 OTLP logs：AG 当前 `accessLog.upstreamCalls` CEL 实测静默失效（ADR-024 注记），没有可靠逐字段导出；需等待/推动上游能力或自建日志 sidecar，代价高；schema 断言是升级门禁，不能简单删掉 |
| 遥测走回环 | 适配器固定 `TRACE_HOST=127.0.0.1`，AG `frontendPolicies.tracing.host` 写死该端点，8MB 上限，端口占用即降级 | 把 host/port/path 作为适配器私有部署参数并加鉴权/TLS：中代价（接收器、渲染、生命周期都要参数化）；真正的跨机 OTLP 还要处理背压与丢数可观测性，代价中高 |
- **推荐**：短期保留单机拓扑，但先把三项管理地址与遥测端点都变成适配器可配项，让“单机多实例 + 明确失败”成立；跨机解耦作为独立架构票，不要混在下发小修里。

## 局限与未覆盖

- 未测：流式首字节后切备、SSE 在热加载中的在飞影响、OTLP 端口占用/413/400 的丢数可观测性、基座网关重启清库/时钟回拨对游标的实际影响（R05-006 为代码路径推断）、多密钥 conditional 的 E20 组合、MCP 运行期行为。
- 未测：`config.sensitiveHeaders` 对 trace/debug 头的实际脱敏效果（只看了 `request_logs.attributes_json`，未见 header 键）；`modelCatalog` 与自建账本的价格一致性；`standardAttributes` 的 CEL 求值。
- 环境插曲：首启基座网关因默认 15000/15020/15021 被 Lead 站点 A 占用而失败（`os error 10048`）。按 Lead 指示只改自己证据目录里的 config.yaml，把 `config.adminAddr/statsAddr/readinessAddr` 设为 3865/3866/3867 后启动成功；这是 R05-005 的直接证据，未触碰 Lead 进程。
- 未向 3700/3600/8000、3891/3881/3801/3802 发任何请求；只读读取了 Lead 站点 A 的临时库与日志用于交叉核对；无 docker、无 git 状态变更、无仓库文件改动。
- 全量 pytest 未运行（08 票统一）；本票只跑了与目标函数直接相关的 Python 片段与真实 HTTP/DB 查询。

## 证据索引

- 报告：`/research/05-adapter-agentgateway.md`。
- 证据目录：`/evidence/05-adapter-agentgateway/`（含 `site/audit.db`、`site/ag-config/{config.yaml,config.yaml.hash,ag-data.db}`、`mock.log`、`uvicorn.log`、`ag.log`、`cookies.txt`、`usage-summary.txt`、`attempts-summary.txt`、`timings.txt`、`session-normalization.txt`、`raw-attrs.txt`、`status-before.txt`、`runtime.txt`、`run_*.sh`）。
- 起过的进程与端口（均为自己启动）：
  - mock 上游 Python：127.0.0.1:**3805**；
  - 用户平台 uvicorn（`server:create_app`）：127.0.0.1:**3895**，内置遥测接收器 127.0.0.1:**4395**；
  - agentgateway.exe：客户端 **3885**（`0.0.0.0:3885`），注入后 admin **3865**、stats **3866**、readiness **3867**。默认 15000/15020/15021 分属 Lead 站点 A，本票未使用。
- 关键命令（均在仓库根用 Git Bash，正斜杠绝对路径）：
  - 启动 mock：`api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/lead-sites/audit_mock_upstream.py --port 3805 --key sk-zai-demo-01 …`（6 把 seed 密钥）。
  - seed + 改地址：`SLIPSTREAM_DATABASE_URL=sqlite:///<evidence>/site/audit.db api/.venv/Scripts/python.exe api/scripts/seed_demo.py`，随后 `UPDATE upstreams SET base_url='http://127.0.0.1:3805/v1'`。
  - 用户平台：`api/.venv/Scripts/python.exe -m uvicorn server:create_app --factory --host 127.0.0.1 --port 3895`（`SLIPSTREAM_JOBS_ENABLED=1`、`SLIPSTREAM_AG_BINARY=.../bin-e14/agentgateway.exe`、`SLIPSTREAM_AG_LLM_PORT=3885`、`SLIPSTREAM_DATA_PLANE_BASE_URL=http://127.0.0.1:3885`、`SLIPSTREAM_AG_TRACE_PORT=4395`）。
  - 下发与调用：`curl -b cookies.txt -H 'Content-Type: application/json' -d '{"reason":"audit-r05-initial"}' http://127.0.0.1:3895/admin/config/apply`；`curl -H 'Authorization: Bearer <seed key>' -d '{"model":"gpt-4o","messages":[...]}' http://127.0.0.1:3885/v1/chat/completions`。
  - 数据核对：`sqlite3` 读 `<evidence>/site/audit.db` 的 `gateway_usage_events`、`charge_entries`、`request_attempts`；读 `<evidence>/site/ag-config/ag-data.db` 的 `request_logs` 与 `attributes_json`。
  - 收尾：`taskkill //PID <pid> //T //F` 结束本票三个进程；`netstat -ano | grep -E ':3895|:4395|:3885|:3805|:3865|:3866|:3867'` 确认释放。
