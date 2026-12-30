# 受管 MCP 服务生命周期、运行时观察与安全清理契约（ticket 05）

> 2026-12-30 后续更新：真实 broker 运行时与独立 API-key 调用已交付，见 [新契约](mcp-runtime-broker.md)；下方为 ticket 05 当时范围。

历史状态：已修复独立复核阻塞项（含运行时代际栅栏与幂等收尾）并验证。本契约是 `docs/contracts/mcp-runtime-port.md` 与 `docs/contracts/mcp-secret-bindings.md` 的 ticket 05 扩展：新增管理员启停、清理、删除、受控实例准备/回收与只读观察，以及启用栅栏、实例身份绑定、可信回收回执、持久操作所有权与运行时代际所有权。默认部署仍是 `UnconfiguredMcpRuntime`；可运行路径仅显式 `SLIPSTREAM_MCP_RUNTIME_ADAPTER=fake` 的纯内存假运行时。本票不提供真实进程/容器/代理运行时、不调用工具、不授权 `mcp:use`、不提供消费侧发现目录或受众管理。ticket 06 已复用本契约的 `evaluate_service_access`/观察边界交付默认开放的消费目录与实时使用授权查询（详见 `docs/contracts/mcp-use-authorization.md`）；受限受众编辑仍留给 ticket 07，真实调用转发与执行器仍未交付。

## 1. 所有权与模块

| 层 | 位置 | 职责 |
|---|---|---|
| 领域对象 | `api/src/l02_domain/mcp.py` | `McpRuntimePhase`、`McpObservedTool`、`McpInstanceSpec`、`McpInstanceReceipt`、`McpRecycleReceipt`、`McpServiceObservation`、指纹/边界常量与 `compute_definition_fingerprint` |
| 端口协议 | `api/src/l03_adapters/spi.py` | `McpRuntimePort`：`source_catalog`、`ensure_instance`、`recycle_instance`、`observe_service` |
| 默认/降级适配器 | `api/src/l03_adapters/mcp_runtime.py` | 未配置/未知适配器：准备拒绝、观察 `unavailable` 且不就绪、带代际回收明确不确认零活动实例并回显代际令牌；不启动进程 |
| 显式测试适配器 | `api/src/l03_adapters/fake_mcp_runtime.py` | 纯内存、可注入时钟；隔离的假目标实例、工具元数据、准备/回收行为故障注入与仅测试用秘密交付观察；代际态转换加锁保持原子，保留已退役代际以拒绝迟到准备并幂等重报同一回收事实；不联网、不启动子进程 |
| 生命周期服务 | `api/src/l05_service/mcp_lifecycle.py` | 边界校验/脱敏、有效状态评估（含已验证实例 ID 比对）、带栅栏与所有权的启用/停用/清理/删除编排、可信回收回执核验、异常安全补偿、版本 CAS/快照/绑定携带与审计 |
| 草稿与秘密 | `api/src/l05_service/mcp_services.py`、`mcp_secrets.py` | 草稿投影装饰生命周期字段；已启用或待删除时锁定编辑与绑定写入；每次绑定 mutation 推进 `binding_revision` 栅栏；生命周期在内部按目标服务调用 `resolve_service_secrets` |
| ORM/迁移 | `api/src/l04_repo/orm.py`、`api/alembic/versions/0022_mcp_service_lifecycle.py` | `mcp_services` 新增 `cleanup_state`、`runtime_instance_ref`、`runtime_generation`、`binding_revision`、`lifecycle_token`、`lifecycle_started_at_ms` 六列；revision `0022` down `0021` |
| 请求/响应模型 | `api/src/l06_api/schemas.py`、`api/src/l06_api/responses/mcp.py` | `McpLifecycleActionIn`；草稿响应新增生命周期/观察字段；`McpServiceDeleteOut` |
| HTTP 路由 | `api/src/l06_api/routers_mcp.py` | enable/disable/cleanup/delete 四个路由，全部仅 `mcp:manage` |
| 管理台 | `web/src/lib/control-plane/operations/mcp.ts`、`http-adapter.ts`、`components/mcp/lifecycle-values.ts`、`mcp-lifecycle-panel.tsx`、`mcp-secret-panel.tsx`、`pages/mcp-services.tsx` | typed operations、真实状态与就绪徽章、工具/指纹只读展示、显式确认、待清理重试、错误/重载与编辑/绑定锁定 |

所有路由仍不进入 `GatewayIR`、策略文档、配置修订、`config_revisions` 或基座网关渲染配置；不改变旧裸 `/api/v1/mcp-servers` 的 410 退场、`settings.mcp_json` 惰性墓碑与旧 MCP `mcp_version`。

## 2. 运行时端口扩展

```python
class McpRuntimePort(Protocol):
    def source_catalog(self) -> McpSourceCatalog: ...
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

- `McpInstanceSpec(service_id, config_revision, source_id, source_version, params, secret_values=repr=False, ownership_token="")`：`config_revision` 是目标草稿版本（当前版本加一）；`secret_values` 只含目标服务当前快照中有效、已声明且来源坐标匹配的绑定解析值，仅供适配器交付边界使用；`repr` 不包含秘密。`ownership_token` 是由管理生命周期生成的 256 位随机十六进制实例代际令牌（64 字符）。适配器不得把秘密值写入回执、观察、日志、持久化元数据或异常。
- **运行时原子代际能力（真实适配器必须实现）**：`ensure_instance` 必须在同一运行时原子栅栏内校验 `spec.ownership_token`：已被 `recycle_instance` 退役（即使当时没有实例）、已被更新代际取代或被接管的旧代际，必须拒绝且 `action="fenced"`、`accepted=False`、`instance_id=""`，不得创建/更新/登记活动实例、交付秘密或留下可见孤儿。不同代际的实例 ID 必须不同；同一代际同修订的重复准备仍幂等。`recycle_instance(service_id, ownership_token=T, expected_instance_id=R)` 必须以 `T` 为唯一作用域原子退役该代际并只回收 `T` 拥有的实例（`R` 非空时还要求精确实例 ID 匹配）；**绝不触碰更新代际 `T2` 的实例**。已退役代际的重复回收是幂等重放：返回新鲜 `observed_at_ms` 的新回执，重复同一 `reclaimed_instance_id`，`already_reclaimed=True`；即使平台在确认后本地收尾失败，也能重放同一已回收事实。`FakeMcpRuntime` 以内存退役表与锁实现；未来真实适配器必须把代际所有权/退役状态放入其运行时自身的原子存储或执行栅栏，不能只在数据库或调用前检查令牌。空 `ownership_token` 仅保留给直接端口调用者的旧假运行时夹具行为；管理生命周期始终传非空令牌，不以 `service_id` 无条件回收。
- `McpInstanceReceipt(..., ownership_token="")`：仅非敏感准备回执。只有 `accepted is True`、`service_id` 匹配、`instance_id` 为安全标识（非空）且 `ownership_token` 与请求代际逐字节相等时才视为已接受。`ensure_instance` 必须是幂等的“创建或更新”语义；假运行时按服务隔离，不与其他服务共享实例或秘密。
- `McpRecycleReceipt(..., ownership_token="", already_reclaimed=False)`：必须同时满足 `confirmed_no_active_instances is True`、严格整数（非布尔）`active_instances == 0`（非空代际作用域下指该代际拥有的活动实例数）、`service_id` 精确匹配、`ownership_token` 与请求代际逐字节相等且非空、`already_reclaimed` 为严格布尔、`observed_at_ms` 为严格正整数且在 `-5000 <= now - observed_at_ms <= 30000` 新鲜窗口内、`reclaimed_instance_id` 为字符串且为安全标识或空。若平台已记录目标 `runtime_instance_ref`（非空），`reclaimed_instance_id` 必须与它逐字节相等（`hmac.compare_digest`）；空、未知、其他实例均不得确认。仅当目标引用为空且本次 `ownership_token` 是管理生命周期持久化的真实准备代际（可能拥有未知实例的崩溃恢复/迟到补偿）时，才允许接收安全非空的 `reclaimed_instance_id`；仅用于删除/清理从未由准备代际拥有的 `fence-…` 栅栏令牌时，仍要求空回收 ID。适配器异常、非契约对象、服务/代际不匹配、布尔值、非零计数、陈旧/未来回执、矛盾或伪造字段（含未回显代际）一律视为未确认，不清 pending、不物理删除、不显示清理完成。
- `McpServiceObservation(service_id, instance_id, config_revision, phase, ready, tools, definition_fingerprint, observed_at_ms, reason)`：只读、带时间戳的观察，不是授权事实。`McpRuntimePhase` 为 `not_provisioned | provisioning | updating | ready | failed | offline | unavailable | invalid`。
- 未配置/未知适配器：`ensure_instance` 返回拒绝或抛出受控错误（最终 409）；`observe_service` 返回 `phase=unavailable, ready=false, tools=()`；`recycle_instance` 返回 `confirmed_no_active_instances=false`，因此删除/清理不会被错误确认。

`FakeMcpRuntime` 仅测试使用：默认工具 `search_docs`、`summarize_docs`；可注入时钟、准备行为（`ready|updating|failed|rejected|raise`）、回收行为（`reclaimed|pending|raise`）、工具集合、服务阶段、观察时间与指纹覆盖；`delivered_secrets(service_id)` 仅用于断言目标实例收到的秘密与隔离，回执/观察/`repr` 永不包含秘密；回收会丢弃内存实例与其中秘密。带代际的准备/回收在同一可重入锁内原子转换：退役记录保留 `(service_id, ownership_token) -> 最后回收实例 ID`，迟到/被取代代际准备返回 `action="fenced"` 且不持密；重放退役代际回执重复最后实例 ID（含无实例时的空串）并标记 `already_reclaimed=True`，只改内存代际状态、不影响新赢家。

## 3. 持久状态、有效状态与版本

持久列（`mcp_services`）：

- `desired_state`：仅管理员期望（`disabled | enabled`）；任何创建/PATCH 请求都不接受客户端直接写该字段。
- `cleanup_state`：`none | pending_recycle | pending_delete`，默认 `none`。`pending_recycle` 表示已持久停用但运行时尚未确认清理；`pending_delete` 表示已请求删除、绑定已撤销但运行时尚未确认清理。
- `runtime_instance_ref`：最近一次由已接受回执与新鲜 ready 报告共同确认的运行时实例标识（仅安全标识，最多 128 字符）；确认清理后清空。读时 `usable/enabled_ready` 必须把它与报告 `instance_id` 精确比对；不是凭据、不是运行时授权。
- `runtime_generation`：非敏感运行时代际所有权令牌（默认空串，最多 64 字符）。启用意图在调用运行时前把它与操作令牌设为同一个 256 位随机值（`secrets.token_hex(32)`，64 位十六进制）；启用成功保留它作为活动实例所属代际；停用、准备失败待清理、删除待清理都以它调用 `recycle_instance(ownership_token=…)`。只有运行时确认回收/栅栏且本地持久化成功后才清空。对从未启用过的停用服务删除时，使用 `fence-` 前缀的 64 字符一次性栅栏令牌（`fence-` + 29 字节随机十六进制），它从不被交给 `ensure_instance`，因此不能以未知实例 ID 确认回收。
- `binding_revision`：非敏感绑定写入栅栏，默认 0；每次成功的秘密 set/replace/revoke 在同一草稿行 UPDATE 中递增，不推进草稿版本，也不进入公开响应。启用最终 CAS 必须核对它未变化，并额外核对已解析槽位的 `(slot_key, binding_version, version_id, revoked_at_ms, ciphertext摘要)` 快照未变化。
- `lifecycle_token`、`lifecycle_started_at_ms`：非敏感生命周期**在途操作**所有权与数据库协调租约（默认空/0）。启用准备在调用运行时前先持久 `pending_recycle + token + runtime_generation + started_at_ms` 意图；成功、确认回收或持久失败的恢复会清除操作令牌/租约，成功时保留 `runtime_generation`。租约常量 `MCP_LIFECYCLE_LEASE_MS=300000`（5 分钟）；未过期操作令牌拒绝清理/删除接管，过期后显式清理/删除可先持久接管并调用运行时按 `runtime_generation` 栅栏旧代际；手动异常路径立即释放，不等待租约。租约只决定何时允许管理面发起接管，**不承担运行时代际互斥**：即使租约被回拨/到期、原进程仍迟到继续，旧代际的 `ensure_instance` 也必须被运行时栅栏拒绝，旧代际的补偿 `recycle` 也只能幂等作用于自己。
- `version`：仍是唯一管理乐观锁、草稿响应版本和快照指针；每次推进管理版本的管理/生命周期变更（启用成功、停用两阶段、清理确认、删除请求/最终删除前，以及 ticket 07 的受众修改）都通过 `claim_version` 推进并追加 `mcp_service_versions` 快照，然后在同一事务把绑定行携带到新版本（受众修改不改绑定内容与绑定版本）。版本冲突 409 不写状态或审计。运行时观察本身不推进版本。
- `audience_mode`（ticket 07，迁移 0023）：`all_active_users | restricted`，默认 `all_active_users`；受限角色/用户并集清单存于 `mcp_audience_roles`/`mcp_audience_users`，每个快照复制当时模式。消费侧实时判断持久模式与当前清单；详见 `docs/contracts/mcp-audience.md`。
- `runtime_config_revision`（ticket 07，迁移 0023）：独立于管理 `version` 的运行时配置修订；启用成功提交目标实例（`_claim_enable_success`）时两者一起设为新版本，其它管理写入（含受众修改、停用/清理/删除推进管理版本）不推进它。迁移把存量行回填为当时的 `version`；ORM/旧测试夹具存储值 `<=0` 时由 `runtime_config_revision_for(row)` 回退到 `row.version`。就绪比对使用该有效修订而不是管理版本，因此已就绪服务修改受众仍保持就绪、无需重启或重新注入秘密。草稿响应同时返回 `runtime_config_revision`。

响应字段（草稿所有管理响应统一形状）：

- `desired_state`、`cleanup_state`、`cleanup_complete`（`cleanup_state == "none"`）。
- `effective_state`：
  - `pending_delete`：待删除清理；
  - `disabled_pending_cleanup`：待回收清理；
  - `disabled`：期望停用且无待清理；
  - 期望启用时按观察与来源判定：`enabled_unavailable`（`offline/unavailable/invalid`）、`enabled_source_invalid`（来源未批准或不可用）、`enabled_ready`（满足全部就绪条件）、`enabled_stale`（报告为 `ready` 但时间戳不新鲜）、`enabled_not_ready`（当前版本未就绪或实例不匹配）、`enabled_updating`（`provisioning/updating`）、`enabled_unavailable`（`failed` 或其它非就绪）。
- `usable` 与 `observation.ready` 仅当：`desired_state == "enabled"`、`cleanup_state == "none"`、来源 `available`、报告新鲜且为有效 `ready`、`config_revision == runtime_config_revision_for(row)`（ticket 07 起为独立运行时修订，不再是管理版本）、`instance_id` 为安全非空标识且与已持久化、本轮已验证的 `runtime_instance_ref` 精确相等、工具列表通过边界校验且指纹匹配。否则 `usable=false`、`observation.ready=false`，且 `observation.tools=[]`、`definition_fingerprint=""`；实例不符归为 `enabled_not_ready`，不暴露该报告的 ready、工具或指纹。`effective_state=enabled_ready` 与 `usable=true` 一一对应。

## 4. 观察边界、工具校验与定义指纹

- **新鲜度**：`observed_at_ms` 必须是整数且大于 0；仅当 `-5000 <= now - observed_at_ms <= 30000`（毫秒）时 `fresh=true`。常量 `MCP_OBSERVATION_TTL_MS=30000`、`MCP_OBSERVATION_FUTURE_SKEW_MS=5000`，不新增环境变量。`fresh` 每次读取按当前时间计算，不落库。
- **配置修订**：`config_revision` 必须为整数或空；只有等于当前服务行的有效 `runtime_config_revision_for(row)`（独立运行时配置修订，不是管理 `version`）才能就绪。受众修改等只推进管理版本、不推进运行时配置修订，已就绪报告继续匹配；启用或重新准备提交目标修订后，旧实例的旧修订报告自动不满足。
- **严格全串边界**：标识（实例 ID/`runtime_instance_ref`/`reclaimed_instance_id`）只有完整匹配 `[A-Za-z0-9_.:-]{1,128}`（`fullmatch`）才有效；工具名只有完整匹配 `[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}` 且不重复才有效；指纹只有完整匹配 `sha256:[0-9a-f]{64}` 才有效。尾部换行、回车或任意其它控制字符均拒绝，不使用 `.match` 加 `$`。工具说明与 schema 文本不得含除制表/换行/回车外的 C0 控制字符、DEL、零宽与双向控制字符。
- **工具上限**：最多 64 个；说明最长 1024 字符；`input_schema` 为最长 4096 字符的 JSON 对象字符串。HTML/脚本/提示注入样式文本若在上限内按普通数据保留，前端只当纯文本转义展示。
- **整份拒绝**：任一工具超限/非法或指纹格式错误或不匹配时，整份报告视为 `phase="invalid"`、`fresh=false`、`ready=false`、工具与指纹清空；错误原因用固定安全中文，不回显原始载荷。运行时报 `phase=invalid` 直接拒绝；其他未知类型/字段也拒绝。观察读失败或适配器异常投影为 `unavailable`，不带原始异常。
- **指纹算法**：

  ```
  encoded = UTF-8(json.dumps(
      [{"name": t.name, "description": t.description, "input_schema": t.input_schema}, ...],
      ensure_ascii=False, sort_keys=True, separators=(",", ":")
  ))
  definition_fingerprint = "sha256:" + sha256(encoded).hexdigest()
  ```

  指纹为 64 位小写十六进制前缀 `sha256:`；服务端用 `hmac.compare_digest` 比较运行时报告值与按报告工具重算的值。摘要只是定义完整性标签，不是签名、信任或调用授权；仅 `usable=true` 时对外返回完整指纹与工具。
- `reason` 为运行时文本时，边界清除控制/双向字符、折叠空白，最长 240 字符；接口错误不会输出原始异常消息。
- **脱敏范围与责任边界（防御性窄脱敏，不是全路径 DLP）**：`enable_service` 在当次启用编排中解析目标服务秘密后，会把这些已知非空值用于当次观察 `reason`、工具 `description` 与 `input_schema` 的防御性脱敏：值去重并按最长优先单遍匹配，避免较短子串先替换留下较长值后缀，替换文本不再参与二次匹配。**替换值不得引入任何本次已知非空秘密**：优先用 `[已隐藏]` 仅当它不包含任何已知值且最终校验通过；若固定标记本身/子串可能与绑定值重叠，则选不含任何秘密字符的惰性标记，替换后再次核对最终输出不包含任一已知原值（包括跨替换边界拼出的值），无安全标记或核对失败时清空整段，不输出残余。1–3 字符等短值命中时整段屏蔽而不是部分替换。工具 `input_schema` 不只匹配原始 JSON 字节：解析时对每一层对象用 `object_pairs_hook` 拒绝重复的解码后成员名（顶层/嵌套均检查；Unicode 转义或 `\uXXXX` 等不同拼写解码为同名也算重复），重复即视为歧义并整字段安全屏蔽，绝不回传含重复成员的原始 wire。对唯一键的已验证 JSON 对象，递归脱敏字符串键、字符串值与嵌套数组/对象中的字符串叶，布尔/数字/null 等非字符串标量不改；有秘密命中的 schema 只返回重新生成并安全序列化的解析树，同时核对解码后的全部字符串与 wire 不保留秘密原值或其 JSON 转义形式。仅确认唯一键、解析树无秘密命中、原串/wire 核对均通过的无秘密良性 schema 可保留原格式；无法解析/非对象/任意层重复成员/异常/键冲突或短值命中无法安全保留时，整字段安全屏蔽。平台生成的占位/兜底 `reason` 也纳入同一核对；无秘密命中的正常无关文本保持可读，长秘密及含引号、反斜杠、换行、制表、非 ASCII 的值按解码语义脱敏。该处理仅覆盖启用当次已解析值的尽力防护，是纵深防御，不构成平台对所有输出路径的保密保证。
- **运行时/适配器先行脱敏是接入硬门槛（最终产品决定 2026-12-30 / AD-01 方案 A）**：运行时/适配器负责所有后续观察、工具描述/schema、错误文本的输出脱敏，必须在进入平台端口前先行完成；任何绑定秘密、秘密片段或原始异常不得由真实适配器回显。所有后续管理读取（详情、列表、变更/生命周期响应）、实时使用授权观察与普通 `mcp:use` 消费目录都依赖此义务。真实适配器接入必须通过故意回显对抗验收：使用合成秘密和秘密片段在全部报告/错误路径尝试回显，验证输出入口先行清洗；未通过不得接入。平台明确选择不在目录读取、管理 GET、公开目录、实时授权等常驻读路径为脱敏而每次解密/缓存秘密，不承诺通用后置 DLP，也不新增对应平台实现；启用当次防御性窄脱敏仅作纵深防护。

## 5. HTTP 管理接口

全部需要有效会话与 `mcp:manage`；匿名 401，缺权限 403 且不读写业务状态。请求体统一为 `{"version": <严格正整数>}`，空体/多余字段/布尔/浮点/字符串/小于 1 均 422。目标不存在 404。全部成功/失败动作写 `mcp_service` 审计并带管理员 actor。

### 5.1 启用：`POST /api/v1/mcp/admin/services/{service_id}/enable`

响应 200 为扩展后的 `McpServiceDraftOut`。语义顺序：

1. 版本必须匹配当前服务版本，否则 409 标准版本冲突（`entity="MCP 服务草稿"`、`id`、`your_version`、`latest_version`、`updated_at_ms`）。
2. `pending_delete` 拒绝，reason `service_pending_delete`，`cleanup_complete=false`。
3. 已启用：重新观察；仅 `usable=true` 时幂等返回 200（不推进版本、不写新审计）；否则 409 reason `already_enabled_not_ready`，提示先停用并确认清理。
4. `pending_recycle`：若 `lifecycle_token` 非空且租约未过期，reason `enable_in_progress`；否则 reason `cleanup_pending`，`cleanup_complete=false`。
5. 重新读取批准目录并校验：能力未配置 `runtime_unconfigured`；不可用 `runtime_unavailable`；来源不在批准目录 `source_unapproved`；来源不可用 `source_unavailable`；模板参数不完整 `params_incomplete` 并带安全 `field_errors`；必需秘密槽位未在目标服务当前快照中有效绑定 `secrets_missing` 并带 `missing_slots`。这些失败在调用运行时前即返回 409 且不推进版本。
6. 记录当前 `binding_revision` 与当前快照全部槽位的密文元数据摘要，再仅对目标服务当前快照、当前批准来源模板声明槽位调用内部 `mcp_secrets.resolve_service_secrets`。`CRYPTO_FAILED` 映射为安全 409 或统一加密错误，不输出原值/异常；resolve 失败记 `crypto_failed` / `secret_resolution_failed`，失败关闭，不调用运行时。resolve 后重读栅栏与槽位摘要；若已被并发 replace/revoke 改变，409 `binding_changed_during_prepare`（`cleanup_complete=true`），不调用运行时。
7. **先持久意图再产生副作用**：以 `UPDATE ... WHERE id, version=expected, binding_revision=expected, desired_state=disabled, cleanup_state=none, lifecycle_token=""` 原子取得唯一操作令牌并写入 `cleanup_state=pending_recycle, lifecycle_token=随机256位, runtime_generation=同一令牌, lifecycle_started_at_ms=now, runtime_instance_ref=""`，随即提交。CAS 失败则回滚重读：版本已变按标准版本冲突；其它并发启用/清理在途报 `enable_in_progress`/`cleanup_pending`；绑定栅栏变化报 `binding_changed_during_prepare`；不调用运行时，不回收任何实例。`id` 行锁由数据库 UPDATE 天然串行化，不依赖在这些引擎上无效的 `SELECT FOR UPDATE`。
8. 在调用运行时前再次核对操作令牌、`runtime_generation`、栅栏与槽位摘要。目标版本为当前版本加一；以该目标版本、当前来源坐标、归一化非敏感参数、仅本服务秘密值与 `ownership_token=本方256位令牌` 构造 `McpInstanceSpec`，调用 `ensure_instance`。只有接受回执 `accepted=True`、服务匹配、实例 ID 安全非空且 `ownership_token` 回显本方令牌才算接受；运行时因代际已被接管而返回 `action="fenced"`、拒绝、异常、服务不匹配或无效实例标识均不启用，原因码 `runtime_prepare_failed`。运行时必须在自己的原子栅栏中拒绝已退役/被取代代际，即使对应数据库行已删除或清理已返回零。
9. 以目标修订号观察目标实例并重新读目录确认来源仍批准且可用；实例标识须与已接受回执一致；同时重读绑定栅栏/摘要与行版本。任一不满足分别归为 `binding_changed_during_prepare`、`runtime_report_invalid`、`source_revoked_during_prepare` 或 `runtime_not_ready`。只有回执已接受、令牌仍属本操作、观察 `report_ready`、实例匹配、绑定栅栏未变且来源仍有效才可提交。
10. **就绪提交**：单条最终 CAS `UPDATE ... WHERE id, version=expected, binding_revision=expected, desired_state=disabled, cleanup_state=pending_recycle, lifecycle_token=本方令牌, runtime_generation=本方令牌`，写 `version=expected+1, desired_state=enabled, cleanup_state=none, runtime_instance_ref=回执/观察实例标识, runtime_generation=本方令牌, lifecycle_token="", lifecycle_started_at_ms=0`。CAS 失败绝不回收赢家实例；重新核对已提交行只在确为本操作目标版本/实例/**代际令牌**时视为提交成功，否则仅本方仍持有操作令牌时进入补偿。成功时追加快照并携带绑定，审计 `enable_service` `result=success`、`cleanup_complete=true`，extra 含 `source_id/source_version/service_name/version_before/version_after/instance_id/tool_count/definition_fingerprint`；响应投影也在提交前构造，失败可补偿；返回 200。
11. **失败回收与异常安全**：任何准备失败或提交前异常（含审计、快照/序列化、提交前失败）先回滚业务事务，再由仍持有 `lifecycle_token` 的一方以自己的代际令牌与本次已验证回执/报告实例 ID 调用 `recycle_instance(service_id, ownership_token=本方令牌, expected_instance_id=实例ID)`；只有已确认提交成功的行才视为成功、绝不回收赢家。运行时原子退役本方代际并只回收本方实例，因此迟到的旧补偿不会误删新赢家（已退役代际的幂等重放只返回旧事实）。运行时确认零活动实例后，清除 `cleanup_state=none/lifecycle_token=""/lifecycle_started_at_ms=0/runtime_generation=""/runtime_instance_ref=""`（版本保持，失败审计 best-effort），返回 409 `cleanup_complete=true`；若回收未确认/异常，则用独立事务 CAS 推进版本加一、保持 `disabled + pending_recycle`、保留 `runtime_generation=本方令牌`、记录安全实例 ID 并清除操作令牌，失败审计独立 best-effort，状态持久不依赖审计成功；即使状态补偿本身失败，先前持久意图仍保持不可用的 `pending_recycle`（清理重试按保存的代际令牌栅栏回收），绝不谎报清理完成。异常归为 `post_prepare_failure`，其它栅栏失败为 `binding_changed_during_prepare`，CAS 竞争为 `enable_conflict`/`enable_ownership_lost`。
12. 409 `details` 至少含 `entity:"MCP 服务"`、`id`、`reason`（稳定原因码）、`cleanup_complete`、`cleanup_state`、`your_version`、`latest_version`；失败启用另含 `effective_state` 与安全 `observation`（工具/指纹为空），参数/绑定失败含对应字段/槽位列表。响应/审计/日志/错误不回显秘密或原始运行时异常。

### 5.2 停用：`POST /api/v1/mcp/admin/services/{service_id}/disable`

- 需要当前版本。已为停用（含待清理状态）时幂等返回 200，不推进版本、不写新审计。
- 已启用时两阶段：先在事务中 CAS 推进版本、设 `desired_state=disabled`、`cleanup_state=pending_recycle`、保留 `runtime_generation`（空时生成一次性准备代际并保存）、清除在途操作令牌/租约、记录操作者、追加快照并携带绑定后**立即提交**；从这一刻起服务持久停用，任何读取、编辑与启用尝试都不能把它视为启用。再调用 `recycle_instance(service_id, ownership_token=runtime_generation, expected_instance_id=目标实例引用)`。
- 确认清理：运行时回执确认该代际零活动实例且精确回收目标后，重新加载行，再次 CAS 推进版本，`cleanup_state=none`、`runtime_instance_ref=""`、`runtime_generation=""`、追加快照与携带；审计 `disable_service` `result=success`、`cleanup_complete=true`，含 `version_before/version_after/instance_id/source_id/source_version/service_name`；返回 200 的有效状态 `disabled`。两次持久变更使版本从 N 到 N+2。**确认后的本地收尾保护**：若第二次快照、审计或提交等异常，回滚未完成的第二事务，保留阶段一已提交的 `disabled + pending_recycle + runtime_generation + 目标引用`，返回待清理投影而不让异常逃逸；由于运行时已原子退役该代际并保留可重放事实，之后 `cleanup_service` 或 `delete_service` 用同一代际/引用重试会得到新鲜、重复同一实例 ID 的幂等回执并完成收尾。
- 未确认/异常（含陈旧、未来偏差、异实例、空 reclaimed、未回显代际等无效回执）：不回滚已提交的停用，不声称清理完成；审计 `disable_service` `result=pending_cleanup`、`cleanup_complete=false`、`reason_code=runtime_cleanup_unconfirmed|runtime_cleanup_error`，`instance_id` 记录停用前实际目标引用；返回 200 的 `effective_state=disabled_pending_cleanup`（版本 N+1），`observation.ready=false`、工具为空。停用成功审计同样携带该实际 `instance_id`。

### 5.3 清理：`POST /api/v1/mcp/admin/services/{service_id}/cleanup`

- 需要当前版本。已启用时 409 reason `service_enabled`（需先停用）；`pending_delete` 时 409 reason `service_pending_delete`（应重试删除）；`cleanup_state=none` 且已停用时幂等返回 200，不推进版本、不写新审计。
- `pending_recycle` 且活动租约未过期：409 reason `operation_in_progress`、不回收；租约过期后允许显式清理接管崩溃遗留意图。接管时必须先持久或已有 `runtime_generation`（缺失的旧行生成 `fence-…` 一次性栅栏令牌并提交），再以 `ownership_token=runtime_generation, expected_instance_id=记录的 runtime_instance_ref` 调用 `recycle_instance`，对目标代际做原子退役与回收；即使原进程仍慢、刚创建未知实例或稍后继续准备，退役令牌都会让迟到准备被拒，已经属于旧代际的未知实例也由同一次代际作用域回收。完整校验第 2 节回执（必须回显代际）。确认该代际零活动实例：CAS 推进版本，`cleanup_state=none`、`runtime_instance_ref=""`、`runtime_generation=""`、清除操作令牌/租约时间，追加快照与携带，审计 `cleanup_service` `result=success`、`cleanup_complete=true`，返回 200（`effective_state=disabled`）。确认后的本地快照/审计/提交异常被捕获并回滚，返回 409 `cleanup_incomplete` 且保持 `pending_recycle`，重试以同一代际/引用得到幂等重放回执后完成；未确认/异常/无效回执：版本与状态不变，审计 `cleanup_service` `result=failure`、`cleanup_complete=false`、`reason_code=runtime_cleanup_unconfirmed|runtime_cleanup_error`，返回 409 reason `cleanup_incomplete`，`details` 含 `cleanup_complete:false`、`cleanup_state:"pending_recycle"`、版本与当前完整脱敏 `service`；绝不声称已清理或删除。

### 5.4 删除：`DELETE /api/v1/mcp/admin/services/{service_id}`（JSON 体 `{version}`）

- 行已不存在：幂等返回 200 `{id, deleted:true, cleanup_complete:true, already_deleted:true, service:null}`，不写重复审计。
- 行存在先检查版本；仍为启用状态：审计 `delete_service` `result=failure`、`cleanup_complete=false`、`reason_code=must_disable_first`，409 reason `must_disable_first`，行保持启用与活动实例，不撤销绑定。必须先停用并确认清理（或至少先停用成功）。
- 活动租约未过期：409 reason `operation_in_progress` 并写失败审计，不撤销绑定、不请求回收；避免与在途启用争夺实例。
- 已停用且尚未 `pending_delete`（`none` 或 `pending_recycle`）：CAS 推进版本，`desired_state=disabled`、`cleanup_state=pending_delete`、保留已有 `runtime_generation`（缺失时生成 `fence-…` 一次性栅栏令牌并保存）、清除在途操作令牌/租约、更新操作者、追加快照并携带，然后**立即撤销所有仍有效的绑定**（清空密文与版本标识、写 `revoked_at_ms`，每个槽位写 `revoke_secret` 审计），提交持久待删除状态后再以该代际/记录引用请求运行时回收。这样即使回收未确认，旧凭据也已不可用且不能新增绑定或重新启用；旧代际的迟到准备被运行时拒绝或已存在实例被代际作用域回收，不会在物理删除后留下持密孤儿。
- 运行时按第 2 节回执确认该代际零活动实例：写 `delete_service` `result=success`、`cleanup_complete=true`，extra 含 `source_id/source_version/service_name/version_before/version_after/revoked_slots/instance_id`；显式删除该服务全部绑定行（含墓碑）、全部版本快照与主记录，提交后返回 200 `{id, deleted:true, cleanup_complete:true, already_deleted:false, service:null}`。审计记录保留用于追责。确认后的成功审计/清除/提交异常被捕获并回滚，主记录保持已提交的 `pending_delete`，返回 `deleted:false, cleanup_complete:false` 待删除投影；重试删除用同一代际/引用重放已确认事实并完成物理清除。
- 回收未确认/异常：审计 `delete_service` `result=pending_cleanup`、`cleanup_complete=false`、`reason_code=runtime_cleanup_unconfirmed|runtime_cleanup_error`，保留主记录与快照（`cleanup_state=pending_delete`）并保留 `runtime_generation`/引用，返回 200 `{id, deleted:false, cleanup_complete:false, already_deleted:false, service:<待删除脱敏投影>}`；投影中 `secret_bindings=[]`、`effective_state=pending_delete`、`usable=false`、工具为空。
- 已 `pending_delete` 再次删除（用当前版本且通过版本检查）：只重试同一代际/引用的回收。确认（包括已退役代际的幂等重放）则写成功审计并物理清除后返回 `deleted:true, already_deleted:false`；未确认保持待删除并返回 `deleted:false`，版本不再推进。删除完成后的重复调用走“行已不存在”分支返回 `already_deleted:true`。

### 5.5 编辑/绑定锁

- `PATCH /api/v1/mcp/admin/services/{id}` 与 `PUT .../secret-bindings`：版本检查通过后，若 `desired_state=enabled` 返回 409 reason `service_enabled`；若 `cleanup_state=pending_delete` 返回 409 reason `pending_delete`；均不改状态/版本/审计。`pending_recycle` 时仍允许编辑非敏感草稿与显式设置/替换/撤销绑定（因为已停用且尚未删除）；是否可启用仍由清理门阻止。
- `PUT /api/v1/mcp/admin/services/{id}/audience`（ticket 07）：受众只影响开放范围，**已启用或待回收的草稿均允许修改**（不触碰运行时实例/秘密）；仅 `pending_delete` 返回 409 reason `pending_delete`；版本过期 409。保存推进管理版本并携带绑定行到新快照，但不推进 `runtime_config_revision` 或绑定版本、不改变启用/来源/参数/绑定内容。
- 草稿更新审计 detail 增加 `cleanup_complete`（按当前 `cleanup_state == "none"`）。

## 6. 审计与中文动作

`entity_type="mcp_service"`、`entity_id=service_id`、分类 `mcp`、actor 为当前管理员用户名；只记录安全字段，绝不记录秘密、密文、参数值、请求体、原始运行时异常或原始工具载荷。动作标签：

| action | 中文标签 | 结果语义 |
|---|---|---|
| `enable_service` | 启用受管服务 | success 或 failure，带 cleanup_complete/reason_code |
| `disable_service` | 停用受管服务 | success 或 pending_cleanup，带 cleanup_complete；成功与待清理均含实际目标 `instance_id`（无则省略） |
| `cleanup_service` | 清理受管服务实例 | success 或 failure，带 cleanup_complete/reason_code |
| `delete_service` | 删除受管服务 | success、pending_cleanup 或 failure，带 cleanup_complete/reason_code/revoked_slots |
| `update_audience` | 修改受管服务受众 | ticket 07：success，带 changed_fields、cleanup_complete、version_before/after 与受众模式/角色键/用户 ID 前后值 |

既有 `create/update/set_secret/replace_secret/revoke_secret` 标签不变。失败动作也保留审计用于追责，但错误响应与审计均不包含秘密。

## 7. 给 ticket 06 的交接谓词与保证

ticket 06 的消费授权/发现/调用只能以本契约提供的数据与新鲜观察为前提，不得把管理员管理响应中的已启用徽章当作实时授权，不得读取绑定表或调用 resolve 解密来构造消费结果：

1. **只考虑已启用且清理完成**：`desired_state == "enabled"` 且 `cleanup_state == "none"`。`pending_recycle`、`pending_delete`、停用、已删除行一律排除。
2. **来源必须实时仍获批且可用**：消费侧每次需从运行时目录重新确认来源坐标 `(source_id, source_version)` 存在且 `availability == "available"`；平台记录不缓存来源批准声明为永久授权。
3. **只暴露新鲜有效就绪观察的当前版本**：重新调用 `observe_service(service_id)` 并通过本契约第 4 节边界校验，`phase==ready`、`ready is True`、`fresh`（TTL 30 秒与未来偏差 5 秒）、`config_revision == runtime_config_revision_for(row)`（ticket 07 起为独立运行时配置修订）、持久化 `runtime_instance_ref` 非空且为安全标识、报告 `instance_id` 与之精确一致、工具与指纹通过严格全串/重算校验。`observation.tools` 与 `definition_fingerprint` 只在此时非空；实例不符/空引用 fail closed，不展示该报告工具或指纹。超时即按未就绪处理，不展示旧工具或旧指纹。
4. **主体授权是另一道独立门**：`mcp:manage` 不隐含 `mcp:use`；ticket 06 已交付 `mcp_use` 的消费目录/实时授权，ticket 07 已在 `mcp_audience` 增加每服务受众模式与角色/用户并集清单（见 `docs/contracts/mcp-audience.md`）。主体门要求当前存在、活跃、当前角色权限含 `mcp:use`，再按受众谓词判断，最后才要求运行时新鲜就绪；生命周期只提供“服务侧就绪”事实，不替代主体/受众授权、工具级授权或调用审计。
5. **编辑与停用实时生效**：启用前必须通过已批准来源、模板参数完整、必需绑定齐全；启用/绑定写入锁定与停用先提交保证未确认清理不会继续启用。已确认停用或删除清理后旧实例不应再被消费侧视为目标版本就绪（配置修订推进且持久状态排除）。ticket 07 受众修改只推进管理版本、不推进运行时配置修订，不重启或改配实例，但下一次目录/授权立即按新受众判断。
6. **秘密隔离**：消费侧不得从管理 API、草稿快照、审计、观察报告或日志读取秘密。ticket 05 解析只发生在启用编排内部，且仅向目标服务的受控运行时实例交付目标声明槽位的有效值；运行时负责后续调用期注入。

## 8. 验证锚点与未验证边界

- `api/tests/contract/test_mcp_runtime_lifecycle_port.py`：端口结构、未配置/未知适配器拒绝与不确认回收、假运行时准备/更新/拒绝/失败/异常、秘密隔离与回收清空、观察/指纹/伪造检测。
- `api/tests/contract/test_mcp_runtime_fencing_port.py`：代际令牌原子栅栏、退役后迟到准备拒绝且不持密、不同代际实例 ID 隔离、只在代际作用域回收、错误期望引用不删除、退役代际幂等重放重复同一回收 ID 且新鲜时间、旧代际回收不触碰新赢家、无实例先栅栏、空令牌旧夹具兼容与默认适配器回显令牌但不确认。
- `api/tests/integration/test_mcp_lifecycle_migration.py`：0021 到 0022 六列与默认值、降级只回退本迁移、无敏感列。
- `api/tests/integration/test_mcp_lifecycle.py`：RBAC 全动作、版本/校验、成功启用与观察工具/指纹、未就绪/拒绝/失败/异常与清理未确认转待清理、清理确认、停用即时持久与幂等、编辑/绑定锁、删除先停用/撤销绑定/待删除重试/审计保留、来源变更与不可用、秘密缺失/解密失败、观测过期/伪造/超限、泄露扫描与不进入网关/配置/旧端点。
- `api/tests/integration/test_mcp_lifecycle_repairs.py`：生产 `make_engine/make_sessionmaker` 文件 SQLite WAL 双 Session 回归：准备期间并发撤销/轮换后栅栏 CAS 失败且运行时回收清空被撤/旧秘密、启用提交后绑定写拒绝；异实例新鲜自洽报告 fail closed、重复 enable 409、准备期伪造报告按已接受回执实例清理；陈旧/未来/异实例/空 reclaimed/矛盾回收回执不确认清理或删除、真回执才清 pending；嵌套双 enable 仅持有者成功且输家不回收赢家；审计/快照/投影/提交前后异常补偿与待清理重试；尾随换行/回车严格拒绝；停用成功审计实际实例引用。
- `api/tests/integration/test_mcp_lifecycle_runtime_fencing.py`：生产 `make_engine/make_sessionmaker` 文件 SQLite WAL 双 Session 对抗回归：慢准备尚未创建/已创建后租约过期，另一管理员接管 cleanup 或 delete 报完成，随后旧 ensure 返回不得留下持密活动孤儿或使已删服务复活；旧 ensure 返回值被暂停期间新赢家轮换/重新启用，旧返回值不能提交或覆盖；旧补偿 recycle 被暂停期间清理接管并轮换/重新启用 SECOND，迟到补偿不能误删新赢家且数据库仍 enabled_ready；确认后第二次快照/清除异常留下 pending_recycle/pending_delete，重试 cleanup/delete 用幂等重放回执最终收敛到无秘密、零活动实例并删除。
- 前端：`web/src/components/mcp/mcp-lifecycle-panel.test.ts`、`mcp-secret-panel.test.ts`、`web/src/pages/mcp-services.test.ts`、`web/src/lib/control-plane/mcp-operations.test.ts` 覆盖真实 SSR 状态、安全转义、显式确认与错误重载。
- 实测证据以 ticket 05 报告与 2026-12-30 修复报告（含 `.scratch/mcp-admin-managed-access/reports/05-fix2.md`）为准。**未验证/不在范围**：真实受控运行时/进程/容器/代理实现、实际注入与调用、真实 PostgreSQL 服务上的并发实跑（协议使用数据库行 UPDATE 锁/条件复核，仅以 SQLite WAL 双 Session 实测）、真实进程 SIGKILL 后到期租约接管的计时实跑、真实浏览器点击/键盘/axe/响应式实测、`mcp:use` 消费授权/受众/用户可用目录/调用面（ticket 06+）。未来真实运行时适配器必须自行实现并验证原子代际栅栏/幂等重放，Fake 的内存锁不代替真实运行时适配器实现。
- ticket 07：`api/tests/integration/test_mcp_audience_migration.py`、`api/tests/contract/test_mcp_audience_contract.py`、`api/tests/integration/test_mcp_audience_authorization.py` 与前端 `mcp-audience-panel.test.ts`、`mcp-services.test.ts`、`mcp-operations.test.ts`；契约见 `docs/contracts/mcp-audience.md`。ticket 06 已交付消费侧目录/实时授权（`docs/contracts/mcp-use-authorization.md`）；真实工具调用转发与真实运行时仍不在范围。
