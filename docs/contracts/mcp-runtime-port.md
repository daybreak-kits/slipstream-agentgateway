# 受控 MCP 运行时端口契约（ticket 03 只读目录；ticket 04 绑定扩展另见独立契约）

状态：ticket 03 已实现并验证的范围仅限**来源目录读取与元数据**；ticket 04 的秘密绑定存储/写接口/解析边界见 `docs/contracts/mcp-secret-bindings.md`，不向本端口新增方法，也不改变 `source_catalog()` 的无副作用只读语义。本契约是 2026-12-29 受管 MCP 的独立边界，不属于 `DataPlaneAdapter`，不进入 `GatewayIR`、策略文档、配置修订或基座网关渲染配置。

## 1. 所有权与模块位置

| 层 | 位置 | 职责 |
|---|---|---|
| 领域值对象 | `api/src/l02_domain/mcp.py` | 来源种类/可用性、非敏感参数模式、秘密槽位声明、批准来源、运行时观察、目录；纯数据，不含执行或秘密值 |
| 端口协议 | `api/src/l03_adapters/spi.py` | `@runtime_checkable McpRuntimePort.source_catalog() -> McpSourceCatalog` 与安全降级原因常量；服务层只允许从 `l03_adapters.spi` 引用适配器层 |
| 默认/降级适配器 | `api/src/l03_adapters/mcp_runtime.py` | `UnconfiguredMcpRuntime`、`UnavailableMcpRuntime`；能力关闭、目录为空，不启动进程 |
| 显式测试适配器 | `api/src/l03_adapters/fake_mcp_runtime.py` | `FakeMcpRuntime` 纯内存来源目录/状态观察与测试故障注入；`simulated=true`，不读网络、不启动程序 |
| 组合根 | `api/src/l06_api/mcp_runtime_factory.py` | `SLIPSTREAM_MCP_RUNTIME_ADAPTER` → 端口实例；默认/空/`none` → unconfigured，`fake` → fake，其它 → unavailable |
| 服务 | `api/src/l05_service/mcp_services.py` | 读目录、降级投影、批准来源/模板参数校验、草稿 CAS、快照与审计；ticket 04 增加秘密绑定写编排与同来源携带 |
| 秘密绑定存储（ticket 04） | `api/src/l05_service/mcp_secrets.py` | 独立加密表读写、域隔离 AES-256-GCM/AAD、不可逆版本标识、墓碑、脱敏元数据与内部解析边界；不改变运行时目录端口 |
| 管理 API | `api/src/l06_api/routers_mcp.py` | 仅 `mcp:manage` 的 6 个 admin 端点（来源目录、草稿 CRUD、只写秘密绑定 PUT）；无解密/回显路由 |

## 2. 端口输入输出

端口方法只有：

```python
class McpRuntimePort(Protocol):
    def source_catalog(self) -> McpSourceCatalog: ...
```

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

适配器 `source_catalog()` 抛异常时，服务层捕获并投影为安全降级（`available=false, sources=[]`，通用原因），不将原始异常信息返回给前端。运行时未配置/不可用时：已有草稿仍可由 `mcp:manage` 列出并显示来源不可用原因，但不可保存原来源（需重新选择当前批准版本，而当前目录为空即不能保存）；页面禁用新登记，不显示任何“可启用/可用”能力状态。

## 4. 草稿不变量（ticket 03）

1. 新登记 `desired_state="disabled"`，`version=1`；任何接口都不接受客户端指定 `desired_state/enabled`。
2. PATCH 必须带 `version`；先做版本检查，再原子 CAS 更新并 `version+1`；冲突 409，不追加版本，不覆盖。
3. 每次成功创建/更新追加 `mcp_service_versions` 快照（外键随主记录级联）；快照版本号是人工保存在某一时刻的草稿版本，不是运行时发布版本或绑定版本。ticket 04 起，同来源坐标编辑将绑定行携带（重指向 `service_version`）到新快照，来源或来源版本变化不携带。
4. `name` 唯一；重名 409 带 `entity/table/field/value` 供 UI 定位。
5. 审计只写 `result/source_id/source_version/changed_fields`，不写参数值或秘密。
6. 本契约不存在启用/停用/删除/受众/调用端点；ticket 04 仅新增只写秘密绑定端点，不推进草稿 `version`，不改变 `desired_state=disabled`，不返回明文/密文。新目录与绑定均不进入普通用户目录、策略、配置版本或网关。

## 5. 后续票扩展边界与已交付切片

- **ticket 04（秘密绑定，已实现）**：独立加密表 `mcp_secret_bindings`（迁移 0021）、唯一写路由 `PUT /api/v1/mcp/admin/services/{id}/secret-bindings`、管理页只写面板与内部解析边界已交付；完整契约见 `docs/contracts/mcp-secret-bindings.md`。没有秘密原值读取/解密 HTTP 面，管理页永不展示原值；ticket 05 不得绕过内部边界直接解密或把值写入回执/日志。
- **ticket 05（启用/回收/生命周期，未实现）**：启用、准备、探活、回收、废纸篓等是新服务与状态机，不得通过放宽本票 PATCH 或 `desired_state` 字段偷渡；必须有独立权限校验、审计、幂等与回收边界，并明确 `mcp:manage` 与运行时启用权限的关系。启用前必须校验必需秘密槽位齐全，只能在生命周期内部按目标服务与当前批准来源调用 `mcp_secrets.resolve_service_secrets`，不得将该函数或明文暴露给路由/前端/审计。
- **ticket 06+（消费授权/发现/调用）**：`mcp:use` 只在后续消费面上生效；按用户/角色/受众对已启用、已批准版本授权，调用经受控运行时执行，不暴露命令/环境/秘密。工具发现与调用结果报告重新设计版本化端口；不能将 `source_catalog` 改成带副作用的执行端口。
- **真实运行时适配器**：本票的 `McpRuntimePort` 只有目录观察；实现真实适配器时必须提供来源制品真实性/版本撤销/可用性与可用性降级，且不得默认启用。

## 6. 验证锚点

- `api/tests/contract/test_mcp_runtime_port.py`：结构协议、默认未配置、显式假运行时、异常降级与边界。
- `api/tests/integration/test_mcp_admin_sources_drafts.py`：管理面 RBAC/校验/版本/观察投影/审计/隔离。
- `api/tests/integration/test_mcp_draft_migration.py`：迁移 0020 升降级与表/外键/约束。
- ticket 04 秘密绑定：`api/tests/integration/test_mcp_secret_migration.py`、`api/tests/integration/test_mcp_secret_bindings.py`、`web/src/components/mcp/mcp-secret-panel.test.ts`、`web/src/lib/control-plane/mcp-operations.test.ts`、`web/src/pages/mcp-services.test.ts`；以及 `docs/contracts/mcp-secret-bindings.md` §8。
- 前端 `web/src/lib/control-plane/mcp-operations.test.ts`、`web/src/components/mcp/mcp-draft-form.test.ts`、`web/src/pages/mcp-services.test.ts`：路径/载荷、模板字段、字段错误与冲突保留输入、SSR 页面状态与权限门。真实浏览器/axe/键盘验收不属于本票自动证据。
