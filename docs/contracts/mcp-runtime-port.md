# 受控 MCP 运行时端口契约（目录、绑定、生命周期、实时授权与受限受众）

> 2026-12-30 更新：真实受控路径已落地为显式 `broker` 适配器 + 独立受限 Docker broker；调用是独立 `McpToolInvocationPort`。以下 ticket 03至07 的端口/边界仍有效，完整新路径见 [受管 MCP 真实运行时、隔离 Broker 与调用入口](mcp-runtime-broker.md)。

历史状态（ticket 03至07 合入时；真实路径见上方 2026-12-30 更新）：ticket 03 交付只读来源目录；ticket 04 的秘密绑定存储/写接口/解析边界见 `docs/contracts/mcp-secret-bindings.md`，不改变 `source_catalog()` 的无副作用只读语义；ticket 05 在同一端口新增受控实例准备/回收/观察方法及管理生命周期 API，详见 `docs/contracts/mcp-service-lifecycle.md`；ticket 06 新增入站实时使用授权查询与默认开放的消费侧目录，ticket 07 在同一消费目录/实时授权上交付受限受众及版本化管理（`docs/contracts/mcp-use-authorization.md`、`docs/contracts/mcp-audience.md`）；均不新增真实调用转发/执行器、真实受控运行时或最终用户调用页面。默认部署仍只有未配置/未知适配器的安全降级与显式测试用假运行时，没有真实进程/容器/代理运行时。本契约不属于 `DataPlaneAdapter`，不进入 `GatewayIR`、策略文档、配置修订或基座网关渲染配置。

## 1. 所有权与模块位置

| 层 | 位置 | 职责 |
|---|---|---|
| 领域值对象 | `api/src/l02_domain/mcp.py` | 来源种类/可用性、非敏感参数模式、秘密槽位声明、批准来源、运行时观察、目录；纯数据，不含执行或秘密值 |
| 端口协议 | `api/src/l03_adapters/spi.py` | `@runtime_checkable McpRuntimePort`：`source_catalog`、`ensure_instance`、`recycle_instance`、`observe_service` 与安全降级原因常量；另有可选鸭子类型 `sanitize_archived_artifact(adapter, content)` 中性边界；服务层/路由只允许从 `l03_adapters.spi`（或注册表）引用适配器层 |
| 默认/降级适配器 | `api/src/l03_adapters/mcp_runtime.py` | `UnconfiguredMcpRuntime`、`UnavailableMcpRuntime`；能力关闭、目录为空、准备拒绝、观察不可用且不就绪、回收不确认零实例；不启动进程 |
| 显式测试适配器 | `api/src/l03_adapters/fake_mcp_runtime.py` | `FakeMcpRuntime` 纯内存来源目录、隔离假实例、准备/回收/观察与测试故障注入；`simulated=true`，不读网络、不启动程序 |
| 组合根 | `api/src/l06_api/mcp_runtime_factory.py`、`api/src/l06_api/app.py` | `SLIPSTREAM_MCP_RUNTIME_ADAPTER` → 端口实例；默认/空/`none` → unconfigured，`fake` → fake，其它 → unavailable。`create_app` 为每个 FastAPI app 仅构造一次并存入 `app.state.mcp_runtime`，`get_mcp_runtime(request)` 从当前 app 取用；不同 app 不共享假运行时代的实例、代际或观察，也不为每个请求重建 |
| 服务 | `api/src/l05_service/mcp_services.py`、`mcp_revisions.py` | 读目录、降级投影、批准来源/模板参数共享校验、草稿 CAS、快照与审计；新登记仍需当前批准来源。只有运行时目录整体不可用/能力未启用，或来源已未批准/撤销而无法新鲜解析时，既有已校验草稿才可原样保留已存坐标/参数仅改名称说明且保持停用不可用；目录可用时单个已批准来源即使 `availability=unavailable` 仍按其新鲜模板校验参数（可保存停用草稿但不可执行/启用）。秘密绑定写编排与同来源携带；`mcp_revisions.runtime_config_revision_for(row)` 统一有效运行时配置修订及旧夹具回退 |
| 秘密绑定存储（ticket 04） | `api/src/l05_service/mcp_secrets.py` | 独立加密表读写、域隔离 AES-256-GCM/AAD、不可逆版本标识、墓碑、脱敏元数据与内部解析边界；不改变运行时目录端口 |
| 生命周期服务（ticket 05） | `api/src/l05_service/mcp_lifecycle.py` | 启用/停用/清理/删除编排、观察边界与指纹校验、版本 CAS/快照/绑定携带、安全审计与错误 |
| 管理 API | `api/src/l06_api/routers_mcp.py` | 仅 `mcp:manage` 的全部 admin 端点：来源目录、草稿列表/详情/新建/编辑、只写秘密绑定 PUT、enable/disable/cleanup/delete，以及受众选项 GET 与受众 PUT；无解密/回显/管理侧消费授权/工具调用路由 |
| 消费授权与目录（ticket 06/07） | `api/src/l05_service/mcp_use.py`、`api/src/l06_api/routers_mcp_use.py` | 唯一领域授权/目录服务：`GET /api/v1/mcp/catalog`（仅当前活跃且持 `mcp:use` 的会话，最小公开投影）与 `POST /api/v1/mcp/runtime/use-authorizations`（仅内部受控运行时服务凭据 + 显式最终用户）；复用 `mcp_lifecycle.evaluate_service_access` 与实时受众谓词；决策审计走 `audit_logs`；不实现工具调用转发或执行器 |

## 2. 端口输入输出

来源目录切片的方法：

```python
class McpRuntimePort(Protocol):
    def source_catalog(self) -> McpSourceCatalog: ...
```

ticket 05 扩展的受控实例方法（完整对象、回执确认与状态机见 `docs/contracts/mcp-service-lifecycle.md`）：

```python
class McpRuntimePort(Protocol):
    def ensure_instance(self, spec: McpInstanceSpec) -> McpInstanceReceipt: ...
    def recycle_instance(
        self,
        service_id: str,
        *,
        ownership_token: str = "",
        expected_instance_id: str = "",
    ) -> McpRecycleReceipt: ...
    def observe_service(self, service_id: str) -> McpServiceObservation: ...
```

`ensure_instance` 幂等准备/更新单一目标服务实例，只有该服务有效声明绑定的秘密值可经 `spec.secret_values` 交付且不得进入回执/观察/日志；规格带 `ownership_token`（管理生命周期生成的 256 位随机十六进制代际令牌），接受回执必须回显它。**真实适配器必须把代际栅栏作为原子运行时能力实现**：同一 `(service_id, ownership_token)` 是唯一可提交代际；被 `recycle_instance` 退役（即使尚无实例或管理数据库行已删除）或被更新代际取代的旧令牌，`ensure_instance` 必须拒绝、不创建/更新/登记活动实例、不交付秘密、不留下可见孤儿。同一代际同修订重复准备保持幂等，不同代际实例标识必须不同。

`recycle_instance(service_id, ownership_token=T, expected_instance_id=R)` 原子退役代际 `T` 且只回收 `T` 拥有的实例（`R` 非空时要求精确实例 ID 一致），绝不删除服务下更新代际 `T2` 的实例；对已退役代际的再次调用是幂等重放，返回新鲜 `observed_at_ms`、重复同一 `reclaimed_instance_id`、`ownership_token=T`、`already_reclaimed=True` 的回执，供确认后的本地收尾重试。回执须同时满足 `confirmed_no_active_instances is True`、严格整数 `active_instances == 0`（非空代际作用域下为该代际拥有的活动实例数）、服务与代际令牌精确回显、`already_reclaimed` 为严格布尔、`observed_at_ms` 新鲜（TTL 30 秒/未来偏差 5 秒）且 `reclaimed_instance_id` 与平台已记录目标 `runtime_instance_ref` 精确一致（无记录引用时仅允许真实准备代际恢复安全非空 ID；仅栅栏令牌或已退役无实例重放时为空）；陈旧、未来、异实例、未回显代际、空/矛盾回执不得作为清理依据。空 `ownership_token` 只保留直接端口调用者的旧假运行时夹具行为，管理生命周期始终使用显式代际。`observe_service` 是无副作用、带时间戳的就绪/工具/指纹观察，报告的实例 ID 必须与已持久化验证引用精确一致，观察不是授权事实。

**观察文本的脱敏责任（运行时/适配器先行是硬义务；最终产品决定 2026-12-30 / AD-01 方案 A）**：`observe_service` 返回的 `reason`、工具 `description`/`input_schema` 与错误文本属于可展示输出，真实受控运行时/适配器必须在输出入口（直接透传上游/代理/异常文本之前）完成脱敏，确保任何绑定秘密、原始异常或秘密片段不得出现在回执、观察、日志、错误或观察文本中。这是所有读取路径（启用当次、后续管理详情/列表/变更/生命周期响应、实时授权观察、普通 `mcp:use` 消费目录）的准入门槛。**真实适配器接入的硬门槛是故意回显对抗验收**：用合成秘密/秘密片段/原始异常让适配器在全部报告与错误路径故意尝试回显，必须证明输出入口先行清洗；未通过不得接入。假运行时与测试包装器故意回显合成秘密只用于验证失败关闭/防御边界，不代表允许真实适配器回显。平台明确不承担每次读取解密/缓存的通用后置 DLP：读取目录、管理 GET、公开/mcp:use 目录与实时授权均不因秘密而为脱敏解密；平台只在启用当次已解析目标秘密后保留防御性窄脱敏（已知值去重、最长优先单遍替换；替换文本必须经核对不含任何本次已知非空秘密，优先 `[已隐藏]` 不安全时改用不含任何秘密字符的惰性标记，仍无法选取或最终结果含秘密则整段清空；1–3 字符短值命中整段屏蔽；工具 `input_schema` 先以拒绝任意层重复解码成员名（含不同转义拼写的同义键）的解析器读取 JSON，再递归脱敏对象键/字符串值与数组叶，布尔/数字/null 等非字符串标量不改；有秘密命中的 schema 只输出重新生成的安全解析树，仅唯一键且核对无秘密的良性 schema 保留原格式；序列化后同时核对解码后文本与 wire，无法解析、非对象、任意层重复成员、键冲突或异常则整字段安全屏蔽；详见 `mcp-service-lifecycle.md` 第 4 节），它是纵深防护，不覆盖后续读取，也不是对所有输出路径的保密承诺。

`McpRuntimePort` 为 `runtime_checkable`；调用方以结构类型使用，不需要继承。`source_catalog()` 是无参数只读观察：返回当前能力状态和本次已批准来源目录，**不得**修改草稿、写秘密、触发运行或依赖管理接口传入的敏感参数。同步方法是当前切片约定；未来异步/取消需求变化时另立版本化端口，不悄悄改变此方法语义。

### 2.1 `McpSourceCatalog`

- `state: McpRuntimeState`
  - `capability_enabled: bool`：受控运行时能力是否已配置并可尝试观察。
  - `available: bool`：本次观察是否成功且目录可读。仅当两项都为 true 才可读取已批准来源。
  - `runtime_id: str`：非敏感标识（`unconfigured` / `unavailable` / `fake-mcp-runtime`，未来真实适配器自定义）。
  - `simulated: bool`：是否假运行时；不得被 UI 或后续消费授权误当真实能力。
  - `reason: str`：面向管理员的安全原因；不能含原始异常、凭据、内部地址。
  - `observed_at_ms: int`：本次观察时间，不落库。
- `sources: tuple[McpApprovedSource, ...]`：仅当能力启用且可用时非空；关闭/异常必须为空。

归档配置脱敏是独立于 `McpRuntimePort` 的可选能力，不要求假/未配置等所有适配器实现：`l03_adapters.spi.sanitize_archived_artifact(adapter, content)` 以鸭子类型查找适配器方法，未提供时原样返回，返回非字符串按无效处理；`agentgateway` 适配器以中性节清理实现（从归档产物去掉顶层 `mcp` 节）。`rollout`、配置路由和服务组合只依赖该中性入口，只有 `mcp_runtime_factory.py` 允许直接引用具体运行时适配器；`api/tests/import_lint.py` 强制该边界。

### 2.2 `McpApprovedSource`

`source_id`、`version`、`kind`（`managed_package | container_image | managed_https`）、`publisher`、`digest`、`protection_level`、`param_schema`、`secret_slots`、`availability`（`available | unavailable`）、`unavailable_reason`。

- `(source_id, version)` 是草稿引用的精确坐标；同 id 不同版本是不同批准来源。
- `digest` 是声明元数据，ticket 03 只展示/校验来源版本，不拉取/不校验实际制品；真实适配器的制品验证属于后续实现。
- `availability=unavailable` 的已批准来源仍可保存停用草稿；运行时目录中完全不存在或被撤销的版本为未批准，保存同来源会被 422 拒绝并提示重新选择。
- 元数据不写入 `mcp_services` 主记录：GET 草稿时重新观察目录并投影 `source_kind/publisher/digest/protection_level/source_state/source_state_reason`；观察变化不动草稿 `version`。

### 2.3 `McpParamSpec`（非敏感参数模板）

`key, label, kind, required, description, default, choices, min_length, max_length, minimum, maximum`；`kind ∈ {string, integer, boolean, enum}`。

- 草稿 `params` 只能是模板声明键；缺省填 `default`；未知键 422 `params.<key>`。
- `string` 长度约束按字符数；`integer` 必须严格整数（不接受浮点/布尔/非数字字符串），检查数值范围；`boolean` 仅布尔；`enum` 仅 `choices` 中的字符串。
- 保存前由服务层校验并归一化存储；失败返回 422 `VALIDATION_ERROR`，`details.field_errors` 与 `details.errors` 同时给出字段定位，不写库。

### 2.4 `McpSecretSlotSpec`（仅声明）

`key, label, description, required, format, min_length, max_length`。ticket 03 只展示声明；ticket 04 允许在保存草稿后按该声明，通过独立 `mcp_secret_bindings` 表与唯一写路由设置/替换/撤销秘密绑定。目录接口本身仍只返回声明，不接收或返回秘密；草稿表单不接收秘密，管理响应、审计与日志不记录秘密原值。详细约束、错误语义与给 ticket 05 的解析边界见 `docs/contracts/mcp-secret-bindings.md`。

## 3. 默认状态、降级与配置

| `SLIPSTREAM_MCP_RUNTIME_ADAPTER` | 实际适配器 | 行为 |
|---|---|---|
| 未设置、空串、`unconfigured`、`none` | `UnconfiguredMcpRuntime` | `capability_enabled=false`, `available=false`, `runtime_id=unconfigured`, `sources=[]`；原因明确能力未启用、不会启动本机程序/本地模拟 |
| `fake` | `FakeMcpRuntime` | **仅测试/本地模拟显式开启**；`simulated=true`、内置确定假来源；不启动进程/不联网 |
| 其它未知值 | `UnavailableMcpRuntime` | `capability_enabled=false`, `available=false`, `runtime_id=unavailable`, `sources=[]` |

适配器 `source_catalog()` 抛异常时，服务层捕获并投影为安全降级（`available=false, sources=[]`，通用原因），不将原始异常信息返回给前端。

**离线保留分支的精确触发条件**是来源无法由新鲜目录解析：运行时目录整体不可用（`capability_enabled=false` 或 `available=false`，含未配置/未知降级与 `source_catalog()` 异常），或目录整体可用但 `source_id` 不存在/未批准、`source_version` 不在当前批准目录（未批准或已撤销）。此时：

- 已有草稿仍可由 `mcp:manage` 列出并显示来源不可用原因；**新登记**以及改变来源坐标/版本/参数的编辑仍须当前批准来源，否则共享字段校验拒绝。
- **既有已通过校验的草稿**可做纯元数据编辑（名称/说明），提交的来源坐标必须与已保存坐标一致、参数须与已存原始参数语义完全相同；服务端原样保留已存储来源坐标与原始参数，既不重新验证、不套用模板默认值、也不重建/持久化模板缓存。响应标记来源不可用/未验证、保持停用且 `usable=false`，不可启用，也不会调用 `ensure_instance`/`recycle_instance`。
- 若离线编辑期间来源目录恢复，已经进入保留模式的表单仍保留原来源只读，由管理员显式重新选择原批准版本（或选择其他来源）后才恢复模板参数校验，不静默把当前输入切为已验证；重新打开页面时则按当前目录的正常表单规则展示。无论前端何时恢复，启用前后端仍以恢复后的新鲜批准来源、模板参数与秘密绑定重新校验。

**单个已批准来源的 `availability=unavailable` 不走上段离线保留分支**：只要运行时目录整体可用且该 `(source_id, source_version)` 仍在批准目录中，解析仍返回该来源（带 `unavailable` 标志与原因），新登记与编辑继续用当前模板做新鲜参数校验并按模板归一化/补默认值；因此可以保存模板合法的停用草稿参数（也可按模板修改参数，不是离线原样保留），但来源不可用使服务不可执行、不可启用。`enable_service` 明确要求 `source.availability=available`，否则失败关闭为 `source_unavailable`，不能把草稿保存成功误当作可以运行。

整体目录不可用/未配置时页面禁用新登记且不显示“可启用/可用”能力状态；无论离线保留还是来源 `unavailable` 的草稿保存，都不会授予执行资格。

## 4. 草稿不变量

1. 新登记 `desired_state="disabled"`，`version=1`；任何接口都不接受客户端指定 `desired_state/enabled`。
2. PATCH 必须带 `version`；先做版本检查，再原子 CAS 更新并 `version+1`；冲突 409，不追加版本，不覆盖。
3. 每次成功创建/更新追加 `mcp_service_versions` 快照（外键随主记录级联）；快照版本号是人工保存在某一时刻的草稿版本，不是运行时发布版本或绑定版本。ticket 04 起，同来源坐标编辑将绑定行携带（重指向 `service_version`）到新快照；来源或来源版本变化不携带，并在同一 PATCH 事务按服务墓碑撤销所有快照的全部仍有效绑定（含历史孤儿；清空密文/标签、逐行 `revoke_secret` 审计 `reason=source_changed` 并保留原快照/来源/槽位定位、实际撤销时 `binding_revision` 整批只加一）；迁移 0024 对升级前存量旧快照有效孤儿做同样的一次性清密文/标签与系统审计，切回旧来源也必须重新输入。
4. `name` 唯一；重名 409 带 `entity/table/field/value` 供 UI 定位。
5. 审计只写 `result/source_id/source_version/changed_fields`，不写参数值或秘密。
6. 当前管理面已实现秘密绑定写入、启用/停用/清理/删除生命周期、受众选项与受众更新端点；秘密绑定写入不推进草稿 `version`、不改变 `desired_state=disabled`、不返回明文/密文；生命周期每次持久变更都推进 `version` 并追加快照，`desired_state` 仍不接受客户端直接写；删除首次持久进入 `pending_delete` 同时撤销受众关联行与秘密绑定。不存在工具调用/转发端点。管理响应和快照不直接进入消费侧目录：消费目录只通过 `mcp_use` 的最小投影返回当前获准且新鲜就绪的服务，管理数据不进入策略、配置版本或网关配置。

## 5. 后续票扩展边界与已交付切片

- **ticket 04（秘密绑定，已实现）**：独立加密表 `mcp_secret_bindings`（迁移 0021）、唯一写路由 `PUT /api/v1/mcp/admin/services/{id}/secret-bindings`、管理页只写面板与内部解析边界已交付；完整契约见 `docs/contracts/mcp-secret-bindings.md`。没有秘密原值读取/解密 HTTP 面，管理页永不展示原值；ticket 05 不得绕过内部边界直接解密或把值写入回执/日志。
- **ticket 05（启用/回收/生命周期，已实现）**：`l05_service/mcp_lifecycle.py` 与 4 个仅 `mcp:manage` 的端点实现启用、停用、清理与删除；见 `docs/contracts/mcp-service-lifecycle.md` 与 `docs/contracts/mcp-secret-bindings.md`。启用前校验模板参数与必需绑定齐全，仅生命周期内部按目标服务与当前批准来源调用 `mcp_secrets.resolve_service_secrets`，不把函数或明文暴露给路由/前端/审计。启用采用绑定栅栏、唯一持久操作令牌与 `runtime_generation`、最终条件 CAS 与异常补偿；`ensure_instance` 携带代际令牌，所有恢复/停用/清理/删除的 `recycle_instance` 都以持久代际令牌和记录/已验证实例 ID 为作用域，迟到旧准备被运行时原子拒绝、迟到旧补偿不能删除新赢家；确认后的本地收尾失败保留 pending 并由运行时幂等重放同一已回收事实完成重试。回收回执（含代际回显）与观察实例身份均严格校验。未确认回收保持停用待清理，删除仅在撤销绑定并确认零活动实例后物理移除；该票合入时默认无真实运行时；现已有独立 broker 真实路径实现该契约，见新契约。
- **ticket 06（默认开放目录与实时授权，已实现）**：`GET /api/v1/mcp/catalog` 只返回当前已认证活跃且当前持 `mcp:use` 的主体可用、已启用、清理完成、来源有效且运行时对当前持久版本新鲜就绪的服务与当前报告工具，投影只含名称/说明/受信来源版本/就绪/工具纯文本；`POST /api/v1/mcp/runtime/use-authorizations` 只接受受控运行时服务身份（部署配置高强度密钥，默认缺失禁用，常量时间校验，与浏览器会话隔离）并显式传入最终用户、服务、工具与调用关联标识，每次实时读取当前账号/角色权限/服务/来源/新鲜观察，失败、超时、报告不明确一律拒绝且不缓存允许；稳定有限拒绝类别已预留 `not_in_audience` 给 ticket 07，06 全部服务默认 `all_active_users`。审计记 `mcp_use_decision`/`authorize_use`，仅 `audits:read` 可查。完整契约、拒绝类别与给 07 的字段/共享点见 `docs/contracts/mcp-use-authorization.md`；ticket 06 本身不实现调用转发；真实独立调用入口已另行交付，假运行时仍只供测试/本地模拟。
- **ticket 07（受限受众与即时撤权，已实现）**：迁移 0023 增加 `mcp_services.audience_mode`、独立 `runtime_config_revision`、快照模式列与角色/用户允许清单两表；`l05_service/mcp_audience.py` 提供最小选项投影与版本化受众保存，`mcp_use.audience_allows` 在共享服务门中实时并集判断；`/mcp-services` 管理员页新增受众面板。完整契约、稳定 `not_in_audience`、管理版本与运行时配置修订分离（受众修改不重启/不改配实例/不重新注入秘密）见 `docs/contracts/mcp-audience.md`。运行时端口本身未扩展；该票范围不含真实运行时/调用/页面；后续已交付 broker 与独立调用端口，不能将 `source_catalog` 改成带副作用的执行端口，也不在运行时复制授权规则。
- **真实运行时适配器（2026-12-30 已交付，默认仍关闭）**：显式 `broker|docker_broker` 选择独立受限 Docker broker 与固定摘要受信清单；工具调用是独立 `McpToolInvocationPort`。详见 [真实运行时契约](mcp-runtime-broker.md)。默认仍未配置，fake 仅测试；真实适配器必须继续满足隔离、秘密边界、回执/观察及代际栅栏。

## 6. 验证锚点

- `api/tests/contract/test_mcp_runtime_port.py`：结构协议、默认未配置、显式假运行时、异常降级与边界。
- ticket 05：`api/tests/contract/test_mcp_runtime_lifecycle_port.py`、`api/tests/integration/test_mcp_lifecycle_migration.py`、`api/tests/integration/test_mcp_lifecycle.py` 与前端 `mcp-lifecycle-panel.test.ts`；契约见 `docs/contracts/mcp-service-lifecycle.md` §8。
- `api/tests/integration/test_mcp_admin_sources_drafts.py`：管理面 RBAC/校验/版本/观察投影/审计/隔离。
- `api/tests/integration/test_mcp_draft_migration.py`：迁移 0020 升降级与表/外键/约束。
- ticket 04 秘密绑定：`api/tests/integration/test_mcp_secret_migration.py`、`api/tests/integration/test_mcp_secret_bindings.py`、`web/src/components/mcp/mcp-secret-panel.test.ts`、`web/src/lib/control-plane/mcp-operations.test.ts`、`web/src/pages/mcp-services.test.ts`；以及 `docs/contracts/mcp-secret-bindings.md` §8。
- 前端 `web/src/lib/control-plane/mcp-operations.test.ts`、`web/src/components/mcp/mcp-draft-form.test.ts`、`web/src/pages/mcp-services.test.ts`：路径/载荷、模板字段、字段错误与冲突保留输入、SSR 页面状态与权限门。真实浏览器/axe/键盘验收不属于本票自动证据。
- ticket 06：`api/tests/integration/test_mcp_use_authorization.py`、`api/tests/contract/test_mcp_use_authorization_port.py`、`api/tests/authz_gate.py`、`api/tests/endpoint_inventory.py`、审计分类/可读性单测与 `docs/contracts/mcp-use-authorization.md` §9；无前端页面变更。
- ticket 07：`api/tests/integration/test_mcp_audience_migration.py`、`api/tests/contract/test_mcp_audience_contract.py`、`api/tests/integration/test_mcp_audience_authorization.py` 与前端 `mcp-audience-panel.test.ts`、`mcp-services.test.ts`、`mcp-operations.test.ts`；无运行时端口变更，契约见 `docs/contracts/mcp-audience.md` §8。
