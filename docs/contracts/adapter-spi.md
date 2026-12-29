# 基座网关适配层契约（DataPlaneAdapter SPI）

位置：`api/src/l03_adapters/spi.py`。上层（`l05_service`）只认这个协议，不认任何具体网关。

## 1. 协议

```python
from typing import Protocol

class DataPlaneAdapter(Protocol):
    def describe(self) -> AdapterInfo: ...
    def validate(self, ir: GatewayIR) -> ValidationResult: ...
    def render(self, ir: GatewayIR) -> Artifact: ...
    def apply(self, artifact: Artifact) -> ApplyResult: ...
    def status(self) -> DataPlaneStatus: ...
    def usage(self, cursor: UsageCursor | None) -> UsagePage: ...
    def health(self) -> HealthSnapshot: ...
    def rollback(self, revision_id: str) -> ApplyResult: ...
```

## 2. 八个方法的语义边界

| 方法 | 纯函数 | 有副作用 | 说明 |
|---|---|---|---|
| describe | 是 | 否 | 返回版本、能力矩阵、支持的 IR 版本 |
| validate | 是 | 否 | 只校验 IR 是否合法、是否被该网关支持，**不落盘**；由上层在 apply 流程里、写任何文件之前调用（S3），失败即 `APPLY_FAILED` 并带 `details.errors` |
| render | 是 | 否 | IR → 具体配置文本，同输入必同输出（可做快照测试） |
| apply | 否 | 是 | 原子写 + 校验 + 热加载 + 确认，失败自动回滚 |
| status | 否 | 否（只读） | 读配置文件的**真实 sha256** 与最近一次 apply 落的 `<filename>.hash` marker 比对，返回 `config_hash` + 三态文案（见 §4.1）、进程版本、监听状态 |
| usage | 否 | 否（只读游标） | 增量拉取用量事件，分页、幂等、可重放 |
| health | 否 | 否（只读） | 基座网关自身健康（不是上游健康） |
| rollback | 否 | 是 | 回到指定版本 |

### 2.1 validate 与 apply 的调用次序（S3）

`validate` 由**上层**在 apply 流程里调用，不是 applier 内部的一步：

1. `l05_service/rendering.py:build_render_plan()` 先做通用 IR 自校验（`l02_domain/validation.py:validate_gateway_ir`），失败 → `APPLY_FAILED` + `details.errors`。
2. 再调驱动自己的 `adapter.validate(ir)`：驱动可以拒绝通用校验放过的 IR（例如网关不支持某个字段）。失败 → `APPLY_FAILED` + `details.errors`，**此时还没有物化凭据、没有 render、没有归档版本**。
3. 只有两步都通过，才 `adapter.materialize_credentials(credentials, prune=False)`（写阶段，凭据以中性 `CredentialFile(ref, plaintext)` 意图交接、磁盘格式归适配器）→ `adapter.render(ir)` → `adapter.apply(artifact)`；apply 成功后再跑一次全量物化（`prune=True`）清理白名单之外的陈旧凭据文件（ticket 03/16；`l05_service/rollout.py`）。

**空路由期望态（审计 R15 / ADR-074）**：没有任何可渲染公开模型时上层仍生成并下发 artifact，其中 `upstreams/models/public_models/api_keys` 全空、凭据清单为空。驱动必须让 `validate`/`render`/`apply` 表达并接受这份“清空模型路由”的期望配置（AG 驱动渲染空 `llm.providers/models/virtualModels`，`apiKey` 开启时为 `strict + keys: []`，已用 `--validate-only` 验证），不能把它当 no-op 保留上一版配置；若驱动无法表达，apply 必须失败/待处理而不是 confirmed。

顺序理由：驱动校验不通过时，任何落盘都属于「明知不可用仍写文件」，会污染密钥目录与配置版本历史。

### 2.2 遥测生命周期与 AttemptSink（ADR-028）

`observe.request_attempts` 不是用户平台请求路径上的方法，而是应用生命周期入口：

1. 系统启动时 `l03_adapters/registry.py:start_telemetry(app, sink, settings)` 按 `settings.data_plane_adapter` 惰性调用适配器的 `wire_telemetry(app, sink)`；返回的 receiver 挂在 `app.state`，shutdown 时停止。
2. 适配器启动自己的采集端（AG 1.7 是适配器模块内的 loopback OTLP/HTTP 接收器，监听默认 `127.0.0.1:4318`，可用 `SLIPSTREAM_AG_TRACE_PORT` 改；端口占用则降级为不采集，不阻塞启动）。
3. 适配器把采集到的 span 解码、按请求归一化为 `RequestAttempt(attempt_no, upstream_ref, model, status_code, error_type, error_message, started_at_ms, duration_ms, outcome)` 序列，调用 `AttemptSink(attempts) -> int`；系统实现按 `(correlation_key, attempt_no)` 幂等 upsert。
4. 系统只认 `RequestAttempt`，不知道 OTLP、span、trace 树；换 LiteLLM/自研适配器时用 callback/事件/DB 提供同一端口即可。
5. **上游接入点是系统事实**（票43）：`RequestAttempt.upstream_ref` 是接入点的适配器稳定引用，用量事件上与之对应的列是 `UsageEvent.provider`（`gateway_usage_events.upstream_name`）。系统按「请求上游模型 + 上游接入点」定位唯一上游模型；厂商名与协议名不是系统事实（ADR-030）。
6. 采集开关不进入 `/api/v1/policies`：适配器在采集端可用时自行渲染基座网关追踪配置；无该能力的适配器，`GET /api/v1/policies` 的 `capabilities.request_attempts.supported=false`，UI 隐藏路由链。

### 2.3 可选端口（票55 运行态、票57 配置文本、票74 私有状态权限、票65 地址探测）

这些端口故意**不在** `DataPlaneAdapter` 的必选方法里：没有管理接口、或没有文本配置文件的驱动不定义它们，系统层用 `getattr` 回退，测试替身不必跟着长方法。运行时靠鸭子类型，`l03_adapters/spi.py` 不为它们声明 Protocol（票 183：声明式接口没人实现，只会与文档漂移）；端口契约以本节为准。

- `probe_runtime(admin_base_url: str) -> RuntimeInfo`（可选方法）：只读问基座网关自己的运行态；管理接口基址由调用方传入（W10 地址解析模块给出），驱动在它后面拼自己声明的 `/api/runtime`。未实现时模块级 `probe_runtime(adapter, admin_base_url)` 返回「无法确认」。
- `normalize_config(content) -> str` 与 `current_config_text() -> str | None`（可选方法）：前者给出把驱动自己写回的状态行剔除后的可比文本，后者给出当前运行版本的归一化文本（AG 读磁盘配置文件，不读库）。未实现时 `normalize_config` 原样返回、`current_config_text` 返回 None。系统层用前者判断「保存的内容真的变了没有」，用后者做「某条版本与当前运行版本」的文字对比。
- `ensure_private_state() -> tuple[str, ...]`（可选方法）：把驱动自己落盘的私有状态（AG 的 `<config_dir>/keys/*.key`）收紧到仅属主可访问，返回收不紧的告警行。**POSIX**：目录 `0700`、已有密钥文件 `0600`（新建文件本来就是 `0600`）；启动自检时跑一次，收不紧只记降级告警、不阻止启动。**Windows**：没有 chmod 语义，等价物是目录 ACL（部署方用 `icacls` 决定），适配器不模拟，返回空元组。未实现该端口的驱动（fake/mock，不落私有文件）在启动报告里没有「密钥文件权限」这一项。
- `probe_address(purpose: str, base_url: str) -> AddressProbeResult`（可选方法）：对运营声明的地址做一次只读连通性探测；`purpose` 是中性键（`models.list` / `admin.runtime`），驱动拼自己声明的 `/v1/models` 或 `/api/runtime`，3 秒超时、不重试、不跟随重定向。JSON 解析成功即视为连接正常（HTTP 4xx/5xx 也算），HTML 或网络错误算失败。结果只读，不写设置、不产生配置版本、不触发下发。未实现时模块级 `address_probe(adapter, purpose, base_url)` 返回 `AddressProbeResult.unavailable(...)`。

## 3. 能力矩阵

能力是**声明式**的，UI 据此置灰功能并给出原因，而不是假装支持。

| 能力键 | 含义 | AG v1.7.0 |
|---|---|---|
| `routing.priority_failover` | 按 priority 分层故障转移 | 支持 |
| `routing.weighted` | 单层加权 | 支持（单层内生效，与分层 failover 互斥；v1 **已用**：IR `weighted` 模式按 IR 顺序下发，`weight` 为整数相对比例） |
| `routing.conditional` | CEL 条件路由 | 支持（按序求值、末位可省 `when`；v1 高级模式启用） |
| `routing.callout` | 外部服务选路 | 支持（v1 不用：不在 `ROUTING_MODES`） |
| `auth.api_key_static` | 静态密钥鉴权 | 支持 |
| `auth.ext_authz` | 外部鉴权服务 | 支持（v1 不用：会把 Python 拉进热路径） |
| `quota.budget` | token/费用预算 | 支持（v1 不用：ADR-007 改用预付余额 + `localRateLimit`） |
| `quota.rate_limit_local` | 本地限流 | 支持 |
| `guardrail.request` / `guardrail.response` | 护栏 | 支持**仅限** `binds[].listeners[].routes[].backends[].ai.policies` 层级；简化 `llm:` 没有配置面，当前驱动能力矩阵也不声明这两键，v1 不下发 |
| `transform.headers` | 请求头改写 | 支持 |
| `observe.request_log` | 请求日志落库 | 支持 |
| `observe.prometheus` | 指标 | 支持 |
| `observe.request_attempts` | 请求尝试链（ADR-028）：每次上游尝试归一化为 `RequestAttempt`，经 `AttemptSink` 交给系统落 `request_attempts`；OTLP/接收器/span 都是适配器内部实现 | 支持（AG 1.7 适配器私有 OTLP 接收器采集；`verified=true`） |
| `config.validate_only` | 配置预校验 | 支持 |
| `config.hot_reload` | 热加载 | 支持（P0-R2 待验证对在飞请求的影响） |
| `usage.read_events` | 增量读用量 | 支持（读其 SQLite） |

每个能力带 `supported: bool`、`since_version: str`、`note: str`、`verified: bool`。**未实测的能力一律 `verified=false`**，UI 上标灰。

## 4. apply 的原子性要求

1. 上层先跑 `validate`（S3，见 §2.1）；不通过就结束，不写任何文件
2. 把 artifact 写临时文件，保留上一版内容在内存里
3. `os.replace` 原子覆盖到白名单目录下的目标文件
4. **读回确认**：把读回内容与 artifact 文本去掉 AG 自己写回的 `session.*` 行后比对；不一致就立刻恢复上一版
5. 确认通过后写 `<filename>.hash` marker（内容 = 归一化后的配置内容 sha256，与读回文件同口径），供 `status` 比对
6. 失败路径返回 `ApplyResult(ok=False, rolled_back=True, message=...)`，上层归档一条 `status="failed"` 版本并抛 `APPLY_FAILED`；成功路径归档 `status="active"` 并把旧版本置 `superseded`

**官方二进制预校验（ticket 08，ADR-010 E8）**：注入 validator 时，在步骤 1 之后、写目标文件之前多一步：

0. 把候选配置写进**目标目录**（AG 按配置文件所在目录解析 `params.apiKey.file`），跑 `agentgateway --validate-only -f <candidate>`；候选文件随后删除。拒绝时**不碰**目标文件与 marker，返回 `ApplyResult(ok=False, errors=(...), validation_note="...")`，错误文本来自二进制 stderr（去掉 `Error: ` 前缀、截断到可展示长度），上层原样放进 `APPLY_FAILED.details.errors`。二进制不存在时跳过校验但把 note 记录到 apply 结果与 revision 行（`validation_note`），绝不静默当作通过；`--validate-only` 通过不代表业务不变量成立（E8：它接受 `priority=0`），所以上层 IR 自校验仍然必须先跑。

**ApplyResult 的 ticket 08 字段**：`errors: tuple[str, ...]`（可展示错误）、`file_hash: str | None`（apply 成功后盘上文件的归一化 sha256，用于 revision 的 `artifact_hash`）、`validation_note: str`（通过/跳过的说明）。版本行新增 `error_detail`（失败原因）与 `validation_note`，列表与 latest 接口都会返回。

**不写回滚之外的东西**：applier 只允许写目标配置目录（`config_dir` 白名单），不重启进程（E2：热加载不打断在飞 SSE）。

**不允许**：直接覆盖后不管结果；不允许部分字段生效。

### 4.1 status 的判据是文件，不是 marker（S5）

`status()` 必须回答「基座网关**现在**服务的是哪份配置」，所以判据是配置文件本身：

1. 读 `<config_dir>/<filename>`，剔除 AG 加载时写回的 `session:` 块与 `session.key` 行（含嵌套的 `config.session`，只删比 `session:` 缩进更深的行），再算 sha256；marker 里存的是同一口径的归一化哈希（票57 起；不归一化就永远像 drift）。
2. 读 `<filename>.hash` marker（最近一次成功 apply 落的 hash）。
3. 两者比对，`DataPlaneStatus.detail` 只有这几种文案：`config file matches last applied hash`、`config drift: file <前12位> != applied <前12位>`、`config file missing; hash from last apply marker`、`no config applied yet`、`config file present; no apply marker`。

**为什么要这样**：marker 只能证明「我们写过什么」，不能证明「盘上现在是什么」。手改、被别的工具覆盖、被运维替换都必须显示成 drift，而不是回显 marker 假装一致。

`GET /api/v1/config/status`（ticket 08）直接返回同一份 `DataPlaneStatus`（`config_hash` / `detail` / `process_version` / `listening`）并附当前 `active_revision`；detail 文案就是上面五种，前端不需要猜。

### 4.2 rollback 的语义（12:40 修复；A04/A09 按 ADR-079 修订）

`rollback(revision_id)` 的参数是**基座网关版本号**，即 artifact 下发时使用的 `Artifact.revision`（用户平台 `config_revisions.id`），**不是** artifact hash。该 SPI 方法保留给直接驱动调用；用户平台的归档版本回滚自 ADR-079 起不再用驱动历史回放：

1. 驱动的可选端口 `rebind_client_auth(artifact, *, policy, api_keys) -> Artifact` 负责仅替换归档配置的客户端认证段，保留路由与非认证策略。当前认证开启且无有效 key 时 AG 必须输出 `strict + keys: []`（fail-closed）；当前关闭时删除归档 `apiKey`；当前启用时用当前 `policy.mode` 与当前被 `is_key_entitled` 认可的 key 替换旧块。AG 只改 `llm.policies.apiKey` 子树；Fake/Mock 重写 `apiKeys`；录制适配器按实际归档格式走对应实现。
2. `Rollout.rollback` 先按既有规则补齐上游凭据文件，再用 `rendering.current_client_auth(session)` 重绑定归档 artifact（`make_artifact(repaired.content, revision=target.id)`），并通过 `adapter.apply(repaired)` 走正常原子校验/写盘/确认路径；**不再调用 `adapter.rollback(target.id)`**，也不将归档旧 `apiKey`/`keyHash` 原样重放。
3. 驱动无该端口、端口异常，或归档结构无法安全定位认证段（如 AG 缺少顶层 `llm`）：显式 `APPLY_FAILED` 并独立归档 `status="failed"` 的 rollback 行（保留审计），不更新 active，旧 active 继续服务；绝不回退到旧历史重放。
4. 成功时归档的新 `status="active"` 行保存 repaired artifact 内容，`artifact_hash` 取 `ApplyResult.file_hash`（盘上真实 hash），缺失时回退 `applied_hash` / repaired hash；旧 active 置 `superseded`。`unchanged` 以 repaired 内容与当前 active 比较，一致时重新下发但不新增版本。失败/异常的新 failed 行也保存已尝试下发的 repaired 内容与对应 hash（重绑定前失败则保留目标旧档仅作审计）。旧历史行可保留原归档，但其中的旧 `apiKeys` 永不直接重放；repaired active 可作为后续回滚目标。
5. 回滚与保存/自动 apply 共用 `_apply_queue` 串行门（路由 `apply_queue_turn` 依赖 + Rollout 内部可重入 turn），成功/失败/异常 finally 释放锁并清通知缓存；报表缓存默认随下发/回滚清理（R07 起，仅不涉及 `report_currency` 或有效汇率变化的设置保存显式保留缓存，实际币种/汇率变化由各自写路径清理并进入缓存键）。
6. 回归测试：`api/tests/integration/test_rollback_current_entitlements.py` 与 `api/tests/integration/test_config_rollback.py`（当前权益矩阵与策略开关、repaired 下发/hash/归档一致、无端口/畸形归档 fail-closed、并发不交错、失败/异常缓存与锁释放）。

## 5. 契约测试（每个 driver 必过）

- `render` 幂等：同 IR 两次渲染字节一致
- `render` 覆盖全部 IR 字段：IR 里每个字段都有对应断言
- `validate` 能拒绝非法 IR（重复公开模型名、优先级为负、目标指向禁用上游等）
- `apply` 成功后 `status` 的 config hash 与 artifact hash 一致
- `apply` 失败后配置回滚到上一版
- `usage` 幂等：同一游标拉两次不产生重复事件
- `validate` 失败时上层 apply 流程**一个文件都不写**（不写 key、不 render、不归档）：`api/tests/integration/test_apply_validation.py::test_apply_stops_before_render_when_adapter_validate_fails`
- `status` 的 `config_hash` = 配置文件真实 sha256，且与最近一次 apply 的 artifact hash 相等：`api/tests/unit/test_apply_status.py::test_status_matches_applied_file`、`api/tests/contract/test_agentgateway_adapter.py::test_apply_then_status_reports_applied_hash`
- 外部手改配置后 `status` 报 drift（不是回显 marker）：`test_apply_status.py::test_status_reports_drift_after_external_edit`、`test_agentgateway_adapter.py::test_status_detects_hand_edited_config`
- AG 写回的 `session.*` 不算 drift；文件被删时回退到 marker：`test_apply_status.py::test_status_ignores_gateway_written_session_block`、`test_status_falls_back_to_marker_when_file_gone`
- 渲染不下发 IR 里基座网关没有独立配置面的块（例如 guardrails 作为能力矩阵，不是顶层 YAML 段）：`test_apply_validation.py::test_render_never_emits_retired_mcp_or_wrongly_scoped_blocks`。MCP 已不是 IR 字段/适配器能力（ADR-107），不存在“暂不下发但保留在 IR”的旧裸 MCP 块。
- `--validate-only` 拒绝时一个文件都不写（目标文件、marker、候选文件全部不存在），错误可展示：`api/tests/unit/test_apply_validate_gate.py::test_rejected_config_writes_nothing`
- 校验失败保留上一版继续服务且 `status` 仍与上一版一致：`test_apply_validate_gate.py::test_rejected_config_keeps_previous_config_serving`
- apply 成功后 revision 的 `artifact_hash` = 盘上文件真实 sha256：`test_apply_validate_gate.py::test_apply_records_real_file_hash_and_validation_note`
- 回滚的 repaired artifact 走同一条 apply 校验门：`test_apply_validate_gate.py::test_rollback_replays_through_the_validation_gate`（驱动层校验门保持）
- 真实二进制端到端（存在则跑，缺失则 skip）：`api/tests/integration/test_apply_binary_gate_real.py`
- 旧 priority 语义迁移：`api/tests/unit/test_priority_migration.py`、`api/tests/integration/test_priority_migration_demo.py`
## 6. ClientContract（W6 ticket 04）

`client_contract()` 返回 `ClientContract`：connection、health、playground 所需的**客户端事实**全部来自这里，系统层不再硬编码基座网关端口与路径，也不拼基座网关地址。

| 成员 | 语义 |
|---|---|
| `default_port` / `scheme` | 基座网关客户端端口与协议；`0` 表示无可达端口（如 fake） |
| `base_url_hint` | 基座网关不与用户平台同机时的客户端地址；空则 `base_url()` 回退同机默认 |
| `endpoints` | 适配器声明实际服务的端点清单（`path` + `methods` + 中性 `purpose` 键），按声明顺序下发 |
| `endpoint_for(purpose)` | 按中性目的键取端点（如 `chat.completions`）；无则 None |
| `base_url()` | 客户端可调用的基座网关根地址；系统层不自行拼接 |
| `health_fields()` | 旧免登录 `/api/v1/health` 的 wire 字段（`data_plane_port`）；票 74 起由登录后的 `GET /api/v1/gateway/runtime` 输出，键与值仍归适配器边界所有，保证控制台字节稳定 |

约定：

- `purpose` 使用中性词表（OpenAI 语义操作名），基座网关具体路径只出现在适配器返回值里；
- 新增基座网关时只要实现同一契约，connection/health/playground 零改动（换基座网关检查清单第 4 条）；
- 契约测试：`api/tests/contract/test_spi_ports.py::test_client_contract_serves_connection_health_and_playground_facts`、系统侧 `api/tests/integration/test_dataplane_contract.py`（fake 驱动 HTTP seam）。
