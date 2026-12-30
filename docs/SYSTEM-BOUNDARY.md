# 系统边界契约（System Boundary）

- 状态：现行（W6 ticket 01，基线 2287de5）
- 原则裁定：[ADR-029](DECISIONS.md#adr-029-系统与基座网关边界系统层只依赖标准接口与领域事实)
- 适用范围：`api/src/l01_core`…`l07_jobs`、`web/src`、`docs/api-contract.md` 与 `web/src/generated/contract.ts`
- 执行检查：`python api/tests/import_lint.py`（强制门禁：任何泄漏 EXIT=1；`--strict` 为等价别名，W6 ticket 06 起默认即 strict）

本文把 ADR-029 的原则写成系统层可执行的规则。**系统层只依赖标准接口与领域事实**；具体基座网关实现只允许出现在 `l03_adapters` 与适配器工厂。本文与 ADR-029 互相引用：ADR-029 负责裁定「为什么」，本文负责回答「哪里算系统层、什么能出现、怎么检查、换基座网关时核对什么」。

## 1. 一句话判据

> 如果某个字段、表、端口、路径、文件格式或用户文案，在换掉 agentgateway、改接 LiteLLM 或自研基座网关之后必须修改，它就属于适配层。

系统层只出现六类事实：**请求、模型、路由意图、金钱、权限、审计**。适配层吸收其余全部实现细节。

## 2. 系统事实白名单

系统表、API、生成契约与 UI 只允许消费下表中的中性事实。白名单之外的字段必须先由适配器归一化，或留在适配器内部。

| 事实类别 | 系统可拥有的内容 | 不得出现 |
|---|---|---|
| 请求 | `UsageEvent`：event id、started/completed、duration、TTFT、HTTP 状态、对外/上游模型、上游接入点、密钥归因、input/output/total/cache token；客户端认证失败标记与中性的来源地址/方法/路径/User-Agent | 基座网关 request_logs 列名、attributes_json、wire 属性、原始行结构、认证失败判定前缀 |
| 尝试 | `RequestAttempt`：correlation key、attempt_no、upstream_ref、model、status/error、started/duration、outcome | trace/span/parent/OTLP/接收器、span 树、agentgateway_user |
| 路由意图 | PublicModel、ModelTarget、priority/weight/when 的业务语义、可用性 excluded/projection | CEL 字符串、`llm.*` 配置文件路径、provider 渲染名展开规则 |
| 金钱 | cost/charge/margin、ledger、daily aggregate、价格快照 | 基座网关成本字段、上游账单格式 |
| 权限 | 用户、角色、会话、客户密钥元数据（label/masked/seq/status） | 明文密钥、密钥文件路径与权限位 |
| 审计/配置版本 | revision id、operator、reason、status、hash、adapter_id、validation_note、created_at | 基座网关配置内容格式、热加载细节、版本号语句 |

补充约定：

- `adapter_id` 是审计元数据，可以出现在配置版本与健康事实中；它不得进入用户可见的产品文案，也不得成为 UI 分支依据。
- **客户端认证失败是独立审计事实**：适配层把 AG 的 401/error 前缀归一化为 `is_auth_failure` 与来源字段；系统只消费这些中性字段，不解析 `attributes_json`，也不把判定规则下放给 API/UI。认证失败不计费、默认不进使用日志；读取需要独立权限。
- **上游接入点是系统事实**：`UsageEvent.provider` 存上游接入点名（W2 事件列 `upstream_name`），`RequestAttempt.upstream_ref` 是同一接入点的适配器稳定引用。系统按「请求上游模型 + 上游接入点」定位唯一上游模型；厂商名与协议名不是系统事实（ADR-030 厂商域退役）。
- `correlation_key` 是跨请求日志与尝试链的领域连接键（ticket 05 落地中性列并回填值；wire 命名的旧列 `gateway_usage_events.trace_id` 已由 ticket 06 按 `l04_repo/base.py::_RETIRED_COLUMNS` 惯例在启动时退役，旧库升级零数据丢失）。
- `raw_json` 只能在适配器已归一化的前提下作为诊断附件存在（票05 后仅用于关键词检索附件）；系统层不得在其中解析 `agw.*`、`gen_ai_*`、`agentgateway_*` 等实现字段，API 不再返回它。
- 配置版本 artifact 可以携带适配器辅助文件描述，但系统层不解释其磁盘格式。

## 3. 适配层吸收清单

| 基座网关知识 | 归属端口/位置 | 系统层只看到 |
|---|---|---|
| 基座网关配置与命名空间 | 适配器工厂/适配器配置 | `data_plane_adapter` 选择与中性运行参数 |
| 端点、端口、客户端调用契约 | `client_contract()` | `ClientContract`（endpoints、default_port、health_path） |
| 采集/遥测接收与生命周期 | `start_telemetry()` / `stop_telemetry()` + `AttemptSink` | 归一化 `RequestAttempt` |
| 日志存储与 payload 读取 | `read_log_payload(event_id)` | `LogPayload` 或 None |
| 日志保留清理 | `prune_logs(retention_days)` | 每表删除计数 |
| transform/CEL 编译与预览 | `preview_transforms(spec)` | `TransformPreview` |
| transform 样例回放（按编译语义） | `replay_transform_sample(spec, *, request, response)` | `TransformSampleResult` |
| 凭据物化、白名单清理、磁盘格式 | `materialize_credentials(files, dry_run=...)` | `MaterializationResult` |
| 能力词表、说明文案、版本限制 | `describe()` + `capability_note(key)` | 中性 capability key + 适配器提供的文案 |
| 健康/版本/漂移语义 | `status()` / `health()` | `DataPlaneStatus` / `HealthSnapshot` |
| 上游探测出口知识 | 适配器私有实现或后续 probe 端口 | 中性探测结果 |
| 地址连通性探测端点 | `probe_address()`（可选方法） | `AddressProbeResult`（中性探测结果） |

能力键使用中性词表（如 `routing.priority_failover`、`observe.request_log`、`usage.read_events`；旧 `mcp.targets`/`mcp.transport.*` 已随 ticket 02 从适配器能力矩阵移除）。基座网关配置路径（如 `llm.policies.*`、`frontendPolicies.*`）只能作为适配器内部映射，不能成为系统 API 或 UI 的键。

**配置命名空间（ticket 04）**：核心 Settings 只声明中性运行参数（`data_plane_adapter` 选择、`data_plane_config_dir` 部署目录）。基座网关专有旋钮迁入适配器命名空间（agentgateway：`l03_adapters/agentgateway/deployment.py`），环境变量名保持不变（`SLIPSTREAM_AG_CONFIG_FILENAME` / `SLIPSTREAM_AG_LLM_PORT` / `SLIPSTREAM_AG_DB_PATH` / `SLIPSTREAM_AG_BINARY`）。迁移策略（迁移而非拒绝）：`SLIPSTREAM_AG_CONFIG_DIR` 继续作为 `SLIPSTREAM_DATA_PLANE_CONFIG_DIR` 的弃用别名被读取，两者同设时中性名优先。connection、playground 的端点/端口，以及登录后 `GET /api/v1/gateway/runtime` 里的基座网关端口（原免登录 health 的 `health_fields()`，票 74 起挪到这里）只来自 `client_contract()`（含 `endpoint_for(purpose)`、`base_url()` 与字节稳定的 `health_fields()`），系统层不拼基座网关地址、不拼写基座网关 wire 字段名。

## 4. 依赖方向

```
l06_api / l07_jobs  ──►  l05_service  ──►  l04_repo / l02_domain / l01_core
        │                     │
        └──────────────┬──────┘
                       ▼
              l03_adapters.spi
              l03_adapters.registry
                       │
                       ▼
              l03_adapters.<driver>   （只有这里知道具体网关）
```

规则：

1. 依赖只能指向编号更小的层；同层 import 合法。`l04_repo`/`l05_service` 不得 import 具体 driver。
2. `l05_service` 对适配层只允许 `l03_adapters.spi`；具体构造点在组合层 `l06_api/adapter_factory.py`（ADR-006）。
3. `l02_domain` 不得 import `l03_adapters`；共享校验结果类型放在域层，由 SPI 重导出。
4. `l06_api`/`l07_jobs` 只允许 import `l03_adapters.spi` 与 `l03_adapters.registry`；注册表负责实例化与遥测生命周期，组合根不得按适配器名字硬分派。
5. 适配器不 import `l04_repo`/`l05_service`；适配器只能通过 SPI 类型与领域模型和上层交接。
6. Web 只经 API 与生成契约消费系统字段；页面与 mock 不得复制适配器能力矩阵、端口、wire 字段或基座网关配置路径。

## 5. import 规则

### 5.1 系统层允许

```python
from l03_adapters.spi import DataPlaneAdapter, LogPayload
from l03_adapters.registry import create, start_telemetry
```

### 5.2 系统层禁止

```python
# 系统 API/job 直接抓具体实现（ticket 02/03 清零）
from l03_adapters.agentgateway.usage import fetch_request_payload
from l03_adapters.agentgateway.transforms import compile_transforms
from l03_adapters.agentgateway.usage import cleanup_expired_logs

# 组合根按名字分派（ticket 04 清零）
if settings.data_plane_adapter == "agentgateway":
    ...

# 系统层硬编码客户端契约（ticket 04 清零）
settings.ag_llm_port
["/v1/chat/completions", "/v1/models", "/v1/embeddings", "/v1/rerank"]
```

### 5.3 执行基线（W6 ticket 06 收口后）

`api/tests/import_lint.py` 扫描：

- `api/src/l02_domain`、`l04_repo`、`l05_service`、`l06_api`、`l07_jobs` 的 Python import/引用；
- `web/src`（含 `web/src/generated/contract.ts`）中的具体适配器模块引用。

**默认模式即强制**：任何未登记泄漏 EXIT=1（`--strict` 为等价别名）。W6 基线（2287de5）曾记录 8 条泄漏，由 tickets 02/03/04 清零系统侧七条，ticket 06 清零最后一条（`web/src/lib/mock.ts` 的适配器能力矩阵复制：mock 改为消费票05 中性词表键的自有声明；该文件已在 W4 票04 删除，演示数据迁入 `web/src/lib/control-plane/` 内存适配器）；这仅说明 W6 当时口径下的清零历史，**不是本候选的现状基线**。

**实际基线有 1 条既有失败，不是零基线**：在受管 MCP 集成的合入基线 `d6682c4c`，按本分支新增规则之前的旧门禁运行已因未改动的 `api/src/l06_api/routers_meta.py:628` 失败（`client-contract-hardcode`：该处字符串常量 `data_plane_port` 被旧规则视为在系统响应中暴露基座网关端口）。该占位字段与该 finding 早于本分支存在且本分支未修复它；本分支其他工单虽改过 `routers_meta.py` 的其他位置，但未改动这个占位行，只在下述 legacy 白名单中精确 grandfather 既有 finding，以区别新引入的回归。因而 `mcp-final-review-fixes` 上 `python api/tests/import_lint.py --strict` 的 `findings: 0` / EXIT=0 只表示“当前规则下没有超出已登记例外/允许依赖的发现”，**不得写成旧门禁在基线上全绿、全仓零基线或所有历史泄漏已清零**。在同一进程清空 legacy 白名单会恢复这一条既有发现；再清空组合根 allowlist 会额外报告 `mcp_runtime_factory.py` 的显式允许依赖（门禁按文件/规则合并显示最先违规行）。

历史例外与组合根显式允许依赖均以脚本内白名单登记，逐条带理由；新增、修改或删除白名单条目必须同步本节。白名单只豁免精确登记的目的/位置，不得扩成目录级或类型级宽泛豁免来隐藏新泄漏。`raw_json` 历史白名单（`RAW_JSON_ALLOWLIST`）：

| 白名单文件 | 理由 |
|---|---|
| `api/src/l02_domain/models.py` | `UsageEvent` 诊断附件字段（§2 白名单事实：附件随行，永不解释） |
| `api/src/l04_repo/orm.py` | 诊断附件列定义（§2 白名单事实） |
| `api/src/l05_service/usage_ingest.py` | ingest 透传存储附件（§2 白名单事实） |
| `api/src/l06_api/routers_ops.py` | 日志关键词检索的内部干草堆（票05 Lead 验收注记）：raw_json 只在服务端内部扫描，不解析实现字段、不出 API 出参 |

白名单之外，系统层任何新出现的 `raw_json` 引用都会被门禁以 `raw-json-read` 规则拒绝。

客户端契约字面量也有一条例外（脚本内 `CLIENT_CONTRACT_LITERAL_TABLES`）：地址校验器用一组完整端点字面量**拒绝**误填的基址，从不发起拨号，因此不构成客户端契约硬编码。例外精确到**表**而不是文件：只放行目标表中的字面量，同一文件里其它位置再出现同形端点、或出现 `ag_llm_port`/`data_plane_port`，门禁照旧失败（自证见 `api/tests/unit/test_import_lint.py`）。

| 白名单文件 | 放行的模块级表 | 理由 |
|---|---|---|
| `api/src/l05_service/settings_schema.py` | `_FORBIDDEN_ENDPOINT_SUFFIXES` | 地址校验的拒绝表：仅用于拒绝以完整端点结尾的输入，不参与拨号（W10 票 01/02） |

**适配器导入规则（`mcp-final-review-fixes` 新增）**：系统层只能直接依赖中性适配器端口，或命中按 `(源文件, 适配器模块)` 精确登记的组合根依赖。扫描 `l03_adapters.*` 的 `import`、`from ... import`，并把 `from l03_adapters import x` 展开为 `l03_adapters.x` 后判断：

- 中性端口 `NEUTRAL_ADAPTER_IMPORTS` 只含精确模块 `l03_adapters.spi` 与 `l03_adapters.registry`，系统层可正常依赖，不属于白名单或例外。
- `l03_adapters.agentgateway` 及其子模块始终按 `adapter-import` 拒绝，组合根 allowlist 也不会放行该具体基座网关模块。
- 除上述中性模块外的任何 `l03_adapters.*`，只有 `(relative_path, module)` 与下表某个精确二元组完全相等才放行；其余一律按 `adapter-import` 拒绝，包括普通系统文件中的 `from l03_adapters import yaml_dumps` / `from l03_adapters.mcp_runtime import ...`，以及具名 factory 内追加的未列模块或子模块（如 `l03_adapters.yaml_dumps`、`l03_adapters.some_other_protocol`、`l03_adapters.mcp_runtime.extra`）。

| 白名单/规则 | 精确条目 | 目的与边界 |
|---|---|---|
| `ADAPTER_IMPORT_ALLOWLIST`（组合根显式允许依赖，不是历史违纪） | 只含两个精确 `(源文件, 适配器模块)` 二元组，均以 `api/src/l06_api/mcp_runtime_factory.py` 为源文件：① `l03_adapters.fake_mcp_runtime`，对应当前 `:17` `from l03_adapters.fake_mcp_runtime import FakeMcpRuntime`；② `l03_adapters.mcp_runtime`，对应当前 `:18` `from l03_adapters.mcp_runtime import UnavailableMcpRuntime, UnconfiguredMcpRuntime`。`:19` 的 `l03_adapters.spi` 属中性端口，不占白名单；具名 factory 本身不是整文件豁免。 | 该文件是唯一 MCP 运行时组合根，按 `SLIPSTREAM_MCP_RUNTIME_ADAPTER` 显式选择测试 fake 或未配置/未知降级适配器；`create_app` 每 app 构造一次，请求依赖只读 `app.state.mcp_runtime`。每个二元组只放行该文件中的该精确模块导入；同一 factory 追加 `from l03_adapters import yaml_dumps`、其他协议模块或 `l03_adapters.mcp_runtime.extra` 等未列子模块均红，其他系统文件导入同两模块也红，`agentgateway` 永远红。 |
| `LEGACY_CLIENT_CONTRACT_ALLOWLIST`（既有主仓基线 grandfather） | 只含精确三元组 `("api/src/l06_api/routers_meta.py", 628, "data_plane_port")`：该文件第 628 行 `payload.update({"adapter": "", "ir_version": "", "data_plane_port": 0})` 中的字符串常量。 | `routers_meta.py` 对无全局范围主体保留公开运行态 schema 的占位字段名，空串/0 是占位，不是读取或暴露活的基座网关端口。既有代码在 `d6682c4c` 已触发旧门禁；此处只 grandfather 精确路径、行号、字段。行号移动、同文件其他位置再出现 `data_plane_port`，或该处出现 `ag_llm_port`/客户端端点字面量，仍照常失败。不得据此声称网关全绿或零基线。 |

`ADAPTER_IMPORT_ALLOWLIST` 的作用域由 `api/tests/unit/test_import_lint.py` 锁定：`test_system_layer_cannot_import_concrete_adapter_helpers` 与 `test_only_the_named_runtime_factory_may_import_concrete_mcp_adapters` 证明普通系统文件导入非中性运行时/YAML 模块红、其他系统文件追加同类导入红；`test_runtime_factory_allowlist_is_exact_file_and_module_pairs` 断言白名单键恰为上述两个二元组，原合法运行时/中性端口导入（含重复导入）绿，同一 factory 内追加 `from l03_adapters import yaml_dumps`、`import l03_adapters.yaml_dumps`、`from l03_adapters.yaml_dumps import to_yaml`、未列协议模块及 `l03_adapters.mcp_runtime.extra` 子模块逐一红。`LEGACY_CLIENT_CONTRACT_ALLOWLIST` 只是精确 grandfather 既有主仓基线，不是允许新代码使用该字段；默认/strict 门禁单测会实际运行带该例外的扫描，但当前没有专门变异该三元组的单测，后续整改应补精确作用域测试并最终收敛该遗留占位。任何新白名单必须同时给出精确 `(文件, 模块)` 或同等精度条目、理由、移除/收敛条件并更新本节。

词表门禁（`web/tests/terminology_audit.mjs`）覆盖契约出参中性词表：扫描 `web/src` 的字符串/模板字面量与 JSX 文本（注释与 import 路径除外），基座网关列名（`trace_id`/`span_id`/`parent_span_id`/`attributes_json`）、wire 词（`gen_ai_*`/`agw.*`/`agentgateway_user`/`keyHash`/`virtualModels`/`frontendPolicies`）、基座网关存储文件（`ag-data.db`/`ag_config_dir`）、接收端口 `4318`、`OTLP` 与 `raw_json` 出现即失败；`adapter_id` 审计值与适配器经 `capability_note` 端口提供的文案不在禁用清单内。运行：`node web/tests/terminology_audit.mjs --boundary-only`（边界单跑）或全量审计（含本节，计入退出码）。

## 6. 词表规则

### 6.1 系统层使用

usage event、request attempt、correlation key、availability、config revision、capability、data plane status、upstream model、public model、model target。

### 6.2 系统层禁止（除适配器内部、注释中的历史说明与 ADR 原文）

- 基座网关专有名词：agentgateway、AG、agentgateway_user、agentgateway_group、gen_ai_*、agw.*、OTLP、trace、span、keyHash、virtualModels、llm.policies、frontendPolicies、ag-data.db、ag_config_dir、3600、4318。
- 基座网关配置路径作为 capability key、API 字段或 UI 文案。
- 「AG 1.7 不支持/拒收」之类的版本语句直接出现在系统 UI；需要时由适配器通过 `capability_note` 提供中性文案。
- 旧英文产品名。产品对外名统一「模型接口网关」。

例外：`adapter_id` 审计值、ADR/历史归档、适配器私有注释与测试 fixture。例外不得扩散到 API 契约、生成类型或用户可见文案。

### 6.3 响应字段

API 与生成契约只使用中性领域字段。新增字段前先回答：换基座网关后是否必须改？如果是，字段属于适配器端口，不属于系统契约。

执行检查：`node web/tests/terminology_audit.mjs`（全量）或 `--boundary-only`：契约出参中性词表为 error 级，违规即 EXIT=1（见 §5.3）。

## 7. 六类 SPI 端口与遥测生命周期

`l03_adapters/spi.py` 的 `DataPlaneAdapter` 在原有 describe/validate/render/apply/status/usage/health/rollback 之外声明：

| 端口 | 语义 | 返回值 |
|---|---|---|
| `read_log_payload(event_id)` | 读取适配器存储的请求/响应正文 | `LogPayload \| None` |
| `prune_logs(retention_days)` | 适配器执行保留清理，只碰日志事实 | `dict[str, int]` |
| `preview_transforms(spec)` | 在适配器内编译/预览规则，不写基座网关 | `TransformPreview` |
| `replay_transform_sample(spec, *, request, response)` | 在适配器内按编译语义回放粘贴样例，不写基座网关、不访问上游 | `TransformSampleResult` |
| `materialize_credentials(files, dry_run=False)` | 写/清理适配器管理的凭据文件 | `MaterializationResult` |
| `client_contract()` | 端点、默认端口、健康路径等客户端事实 | `ClientContract` |
| `capability_note(key)` | 中性能力键对应的适配器文案 | `str`（未知为空串） |

遥测契约：

- `AttemptSink` 是适配器到系统的归一化尝试入口，类型由域层拥有、SPI 重导出；
- `start_telemetry(app, sink)` 由适配器挂接自己的采集/接收生命周期并返回可停止句柄；`stop_telemetry(handle)` 幂等；
- 注册表只负责委托，不按适配器名字 import 具体遥测模块；
- 系统不定义 OTel/trace/span 表，只存 `RequestAttempt`（ADR-028）。

## 8. fake adapter

`l03_adapters/fake.py` 的 `FakeAdapter` 是边界可测试性的反证：不启动真实基座网关，也能走通启动、health、connection、usage 拉取/列表、日志列表/详情、渲染下发与清理。它：

- 通过 `registry.create("fake")` 可实例化，但**不进入 UI 选择**；控制台仍只显示配置的 adapter 事实；
- 实现全部 SPI 端口与遥测生命周期，使用内存事件/正文/凭据，不写入真实基座网关库；
- 默认提供确定性的 usage 事件，供系统主流程测试使用；
- 不包含任何基座网关 wire 格式、专有端口或配置路径。

真实适配器（agentgateway）与 mock 也必须满足同一结构协议；`api/tests/contract/test_spi_ports.py` 是 conformance 测试，`api/tests/integration/test_fake_adapter_main_flow.py` 是系统主流程测试。

## 9. 换基座网关检查清单

替换或新增基座网关时，逐项核对：

1. **系统层零改动**：`api/src/l02_domain`、`l04_repo`、`l05_service`、`l06_api`、`l07_jobs` 无需改 import、字段、表或路由；`web/src` 无需改字段与文案。
2. **SPI 完整**：新适配器实现 8 个基础方法 + 6 个业务端口 + `start_telemetry`/`stop_telemetry`；`isinstance(adapter, DataPlaneAdapter)` 通过。
3. **事实归一化**：usage、attempts、payload、availability、config revision、cost/charge 都落到系统中性事实；不得把基座网关行结构直接存表或下发。
4. **客户端契约**：connection、health、playground 的端点/端口只来自 `client_contract()`，系统不拼基座网关地址。
5. **凭据**：系统只保存凭据元数据；明文只经 `materialize_credentials` 边界，适配器负责路径、原子写、白名单清理。
6. **日志**：payload 读取与保留清理都经端口；系统不再打开基座网关日志库。
7. **能力与文案**：能力键在中性词表内，文案由适配器提供；UI 不出现基座网关配置路径或版本语句。
8. **遥测**：适配器自己采集并归一化为 `RequestAttempt`；系统不新增 trace/span 表或接收器。
9. **门禁**：`python api/tests/import_lint.py`（默认即 strict）为 0；词表/契约门禁（含 `node web/tests/terminology_audit.mjs` 的边界词表节）通过；fake adapter 主流程测试通过。
10. **回归**：全量 pytest、ruff、契约生成检查保持绿；用户可见行为无变化。


## 10. 受控 MCP 目录、草稿、秘密绑定、生命周期、消费授权与受限受众（ticket 03至07 / ADR-108/109/110/111/112）

- **独立边界，不属于基座网关**：`McpRuntimePort.source_catalog()` 归 `l03_adapters.spi`，领域对象在 `l02_domain/mcp.py`，默认 `UnconfiguredMcpRuntime`，仅显式 `fake` 使用纯内存 `FakeMcpRuntime`。它不继承/实现 `DataPlaneAdapter`，不进入 `GatewayIR`、`config_revisions` 或基座网关配置；保留旧 `mcp_json` 仅是不可展示墓碑，ADR-107 的 410/422/隔离仍生效。
- **只读目录 + 默认停用草稿**：`/api/v1/mcp/admin/*` 仅 `mcp:manage` 可访问；服务层只接受目录批准版本与模板声明的非敏感参数，新登记产物是默认停用的草稿与版本快照（迁移 0020）。管理员可通过独立生命周期端点显式启停/清理/删除；`desired_state` 仍不接受客户端直接写，所有持久变更推进版本并写审计。
- **只写加密绑定，无回显或解密 HTTP 面**：ticket 04 新增独立表 `mcp_secret_bindings`（迁移 0021）与唯一写路由 `PUT /api/v1/mcp/admin/services/{id}/secret-bindings`（仅 `mcp:manage`）。密文为域隔离密钥（`secret_key` 加独立标签 `mcp-secret-binding:v1`）的 AES-256-GCM，AAD 绑定不可变行上下文与来源坐标；`version_id` 是完整强度 HMAC 不可逆标签。数据库没有明文/可逆掩码/前缀列；响应、审计、日志只含脱敏元数据。ticket 05 仅在 `mcp_lifecycle.enable_service` 编排内部按目标服务调用 `mcp_secrets.resolve_service_secrets`，把值交给隔离实例的 `McpInstanceSpec.secret_values`；不是 HTTP 接口，不进入回执/观察/审计/管理响应。已启用或待删除时草稿编辑与绑定写/撤销被拒绝；删除请求先撤销全部绑定再等回收确认。
- **生命周期与观察是独立端口，不进入基座网关**：ticket 05 在 `McpRuntimePort` 上增加准备/回收/观察方法，迁移 0022 为 `mcp_services` 增补 `cleanup_state` 与 `runtime_instance_ref`。停用先持久提交再尝试回收；运行时未确认零活动实例时保持“已停用，待清理”并拒绝启用，删除同样只在实际确认后物理移除。观察是带时间戳的只读投影，只有期望启用、清理完成、来源仍可用、当前版本报告新鲜就绪且工具/指纹通过边界校验时才返回 `usable=true`、工具与指纹；不落库、不是授权、不进入 `GatewayIR`、策略、配置修订或网关渲染配置。
- **降级与来源边界**：默认未配置或未知适配器时能力关闭、目录为空、不启动本机程序；适配器异常安全降级且不回显原始错误。设置/替换要求当前批准来源模板声明目标槽位，运行时未配置或来源不可用/撤销时拒绝且不改状态；显式撤销只依赖本地绑定与版本，不依赖运行时可用。同来源坐标草稿编辑携带绑定到新快照；来源或来源版本变化不携带，并在同一草稿 PATCH 事务按服务墓碑撤销**所有快照**的全部仍有效绑定（含历史孤儿），清空密文/标签、逐行写 `reason=source_changed` 撤销审计（保留原快照/来源/槽位定位）、实际撤销时整批推进 `binding_revision` 一次；升级前存量有效孤儿由迁移 0024 在 CHECK 前一次性清密文/标签、写系统审计并按受影响服务推进栅栏一次，降级不恢复。当前及切回后的新快照都无旧绑定，必须重新输入。
- **默认开放消费目录与受控运行时实时授权（ticket 06 / ADR-111）**：`GET /api/v1/mcp/catalog` 仅当前活跃且当前持 `mcp:use` 的会话可读，只列已启用、清理完成、来源有效且运行时对当前持久版本新鲜就绪的服务与当前报告工具，最小公开投影只含名称/说明/受信来源版本/就绪/工具纯文本，不含模板参数、命令/环境、秘密/绑定/密文、内部地址、runtime ref/代际或管理态；`POST /api/v1/mcp/runtime/use-authorizations` 仅由独立的受控运行时服务凭据 `X-Slipstream-Mcp-Runtime-Token`（部署 `SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN`，≥32 可打印 ASCII 非空白，默认缺失能力禁用，摘要常量时间比较，与浏览器会话隔离）认证，并显式提交最终用户/服务/工具/调用关联标识；每次实时读取当前账号/角色权限/服务/来源/新鲜观察，失败、超时、异常、不可用或不明确一律拒绝（`runtime_unavailable`/`service_not_ready`），无允许缓存；稳定有限类别中的 `not_in_audience` 已由 ticket 07 启用（受众门先于运行时观察/就绪）。决策审计走现有 `audit_logs`（`authorize_use`/`mcp_use_decision`，仅 `audits:read` 可读），不含秘密/凭据/参数/原始异常。规则仅在 `l05_service/mcp_use.py` 与共享 `mcp_lifecycle.evaluate_service_access`，新域仍不进入 `GatewayIR`、策略、配置修订或基座网关渲染配置。
- **受限受众与即时撤权（ticket 07 / ADR-112）**：迁移 0023 为 `mcp_services` 增加 `audience_mode`（默认 `all_active_users` / `restricted`）与独立 `runtime_config_revision`，快照复制模式，新增 `mcp_audience_roles`/`mcp_audience_users` 并集允许清单表。`GET /api/v1/mcp/admin/audience-options` 与 `PUT /api/v1/mcp/admin/services/{id}/audience` 仅 `mcp:manage`：选项只返回最小角色/用户投影；保存是单服务版本化 CAS 单事务，校验未知模式/角色/用户与默认模式夹带清单（422 字段错误），整体替换清单、推进管理版本并携带绑定/new snapshot、写脱敏 `update_audience` 审计，`pending_delete` 锁定 409；不推进 `runtime_config_revision`、不调用运行时、不修改秘密/启用/来源/参数/其他服务。就绪比对改用该独立运行时修订，已就绪服务收窄受众不重启。唯一谓词 `mcp_use.audience_allows` 在共享服务门先检查主体当前活跃且持 `mcp:use`、服务启用且清理完成，再判默认或受限角色/用户并集；未知模式与空受限清单失败关闭，受限未命中在目录省略且不触发观察，实时授权返回稳定 `not_in_audience`，下一次请求立即撤权。管理 UI 仅在既有 `/mcp-services` 管理员页增加受众面板，无最终用户页面、工具调用控件或新路由；不进入基座网关/策略/配置版本。
- **ticket 03至07 阶段边界（历史记录）**：这些票合入时真实适配器/调用尚未交付，fake 仅用于测试；真实路径已于 2026-12-30 以可选 broker 形式补齐，见下方 §10.1 与 `docs/contracts/mcp-runtime-broker.md`。当时未做真实 PostgreSQL 并发/迁移实跑与真实浏览器验收，本轮也未宣称完成这些验证。原票契约见 `docs/contracts/mcp-audience.md`、`docs/contracts/mcp-use-authorization.md`、`docs/contracts/mcp-runtime-port.md`、`docs/contracts/mcp-secret-bindings.md`、`docs/contracts/mcp-service-lifecycle.md` 与 ADR-109/110/111/112。

### 10.1 真实受控运行时与外部调用（2026-12-30）

- **真实适配器只显式选择**：`make_mcp_runtime` 新增 `broker|docker_broker` → `BrokerMcpRuntime`，仍默认 `unconfigured`、fake 仅测试、未知 unavailable；没有 real→fake/local 回退。`McpToolInvocationPort`/`McpToolInvocationRequest`/`McpToolInvocationResult` 是独立副作用端口，`FakeMcpRuntime` 不实现。import-lint 精确允许 factory→broker client，以及独立 broker 应用→broker client/docker engine；其余系统文件直接依赖仍红。
- **策略 broker 是唯一持 Docker socket 的组件**：独立 FastAPI 应用 `l06_api/mcp_runtime_broker.py` 仅暴露 catalog/ensure/recycle/observe/invoke 高阶层语义，无通用 Docker 代理、无 cookie、无请求自选命令/镜像/env。除回环健康检查外均要求高强度 Bearer service token；固定来源清单由部署方只读挂载，镜像本地固定摘要、不拉取。Compose 可选 `mcp` profile 将 app↔broker 放在独立 internal 网络，app 永不挂 socket/CLI；broker 仅加入控制网络和挂独立状态卷。
- **目标隔离与只写秘密**：真实引擎只创建非 root、network none、只读根、cap-drop ALL、no-new-privileges、pids/memory/cpu/tmpfs/log 有界的独立 stdio 容器；MCP `initialize/notifications/initialized/tools/list/tools/call` 由真实 Docker 多路复用流完成。平台仍只在启用时从目标服务加密绑定解密，秘密只交目标容器 env；broker 收据/观察/结果/错误/日志不含秘密、原文异常与环境；脱敏是有意的输出边界，不把 app 后续读取当作首道防线。
- **真实调用继承实时授权与栅栏**：`/v1/mcp` 独立于 `/api`，只认 `Authorization: Bearer sk-`；复用 `hash_client_key`、`is_key_entitled`、`mcp_use` 当前主体/权限/受众/来源/新鲜观察。`tools/call` 从同一评估获取 instance/revision/fingerprint/generation 栅栏交真实 runtime 原子重验后派发；fake/unconfigured/无调用能力拒绝，无缓存允许。调用结果归一化保留合法 MCP `isError`，原始异常/目标/秘密不外露；新增安全审计只记元数据，不记参数/结果/API key。
- **计费与传输边界**：MCP 调用当前免费、不计量、不扣余额、不写模型 usage；余额线只是 key 准入门槛，非硬额度。现有模型连接 key 同时可作 MCP Bearer，尚无独立凭证受众。外部端点是无状态 HTTP JSON-RPC 2.0，不是完整 Streamable HTTP/SSE；不进入 GatewayIR、策略、配置修订或 agentgateway 渲染。真实来源兼容外部镜像/重启恢复/强沙箱和多租户仍是部署边界，详见新契约。

## 11. 与其它文档的关系

- ADR-029 是本契约的原则裁定与状态来源；本文是执行细则。
- `docs/contracts/adapter-spi.md` 描述端口/方法的详细语义；本文补充边界归属、六类端口、import/词表规则与迁移基线。
- `docs/contracts/ir-and-rendering.md` 描述 IR 与渲染；IR 中的适配器约束说明不得被误读为系统领域字段。
- `docs/api-contract.md` 与 `web/src/generated/contract.ts` 只允许系统事实；迁移期间的具体泄漏由 import-lint 记录。
