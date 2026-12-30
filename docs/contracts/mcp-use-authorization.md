# 受管 MCP 消费侧目录与实时使用授权契约（ticket 06）

> 2026-12-30 更新：真实工具调用入口已作为独立 API-key `/mcp/v1` 消费面交付，内部 `/api/v1/mcp/runtime/use-authorizations` 语义保持；隔离、计费边界与真实路径见 [受管 MCP 真实运行时、隔离 Broker 与调用入口](mcp-runtime-broker.md)。

历史状态（ticket 06 合入时；真实调用入口见上方 2026-12-30 更新）：已实现并验证；ticket 07 的受限受众/即时撤权已在其上交付并由 `docs/contracts/mcp-audience.md` 扩展，本契约的目录/授权请求响应字段与有限类别不变。本契约是 `docs/contracts/mcp-runtime-port.md`、`docs/contracts/mcp-service-lifecycle.md` 与 `docs/contracts/mcp-secret-bindings.md` 的 ticket 06 扩展：新增消费侧目录读取与仅受控运行时服务身份可调用的实时使用授权查询。ticket 06 本身不实现受众编辑、不新增普通用户前端页面、不实现真实工具调用转发或执行器；默认运行时仍是 `UnconfiguredMcpRuntime`，仅显式 `SLIPSTREAM_MCP_RUNTIME_ADAPTER=fake` 使用纯内存假运行时。新域不进入 `GatewayIR`、策略文档、`config_revisions` 或基座网关渲染配置，旧裸 `/api/v1/mcp-servers` 仍为 410 退场。

## 1. 所有权与模块

| 层 | 位置 | 职责 |
|---|---|---|
| 领域词汇 | `api/src/l02_domain/mcp.py` | `McpAudienceMode`（默认 `all_active_users`；ticket 07 启用 `restricted` 及 `parse_audience_mode` 失败关闭解析）、`McpUseReasonCode` 稳定有限决策类别（含已启用 `not_in_audience`） |
| 领域授权/目录服务 | `api/src/l05_service/mcp_use.py` | 唯一消费授权与目录实现：主体实时解析、共享受众谓词（ticket 07 起读取持久模式与角色/用户并集清单）、共享服务就绪判定、最小公开投影、决策审计；HTTP 路由和端口契约测试都只调用它 |
| 受众存储与管理 | `api/src/l05_service/mcp_audience.py`、迁移 0023 | ticket 07：每服务受众模式、角色/用户关联表、最小选项投影、版本化保存与诊断；见 `docs/contracts/mcp-audience.md` |
| 服务侧就绪共享点 | `api/src/l05_service/mcp_lifecycle.py` | `evaluate_service_access` 复用 `_source_observation`、`_safe_observe`、`_evaluate`，与管理端草稿投影使用同一服务侧规则；不读取秘密绑定、不落库 |
| 运行时凭据依赖 | `api/src/l06_api/deps.py` | `require_mcp_runtime_service`：`X-Slipstream-Mcp-Runtime-Token` 与部署密钥的 SHA-256 摘要做 `hmac.compare_digest`；缺失/弱密钥能力禁用 |
| 会话隔离 | `api/src/l06_api/auth_middleware.py` | `SERVICE_AUTH_PATHS` 仅含内部授权查询路径：绕过浏览器 cookie 门，但路由依赖必须验证服务凭据；不注入任何 `Principal` |
| HTTP 路由 | `api/src/l06_api/routers_mcp_use.py` | `GET /api/v1/mcp/catalog`（`mcp:use`）与 `POST /api/v1/mcp/runtime/use-authorizations`（内部服务凭据）；管理路由仍在 `routers_mcp.py` 且仅 `mcp:manage` |
| 请求/响应模型 | `api/src/l06_api/schemas.py`、`api/src/l06_api/responses/mcp.py` | `McpUseAuthorizationQueryIn`、`McpUseAuthorizationDecisionOut`、`McpCatalogOut`/`McpCatalogServiceOut`/`McpCatalogToolOut`；由 `gen_ts.py` 生成前端 wire 类型与管理契约表 |
| 设置 | `api/src/l01_core/settings.py` | `SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN` → `mcp_runtime_service_token`（`repr=False`，默认空串）；不在任何响应/审计/日志回显 |
| 审计 | `api/src/l05_service/audit.py` | 新 `entity_type="mcp_use_decision"` 归现有 `mcp` 分类，动作 `authorize_use` 中文标签「授权使用受管服务」，显示名解析服务名称；沿用 `audit_logs` 与 `audits:read` 读取边界、`audit_retention_days` 保留 |
| 假运行时（仅测试） | `api/src/l03_adapters/fake_mcp_runtime.py` | 既有纯内存观察/实例假实现；ticket 06 新增 `set_observe_behavior`（`normal｜raise｜timeout`）、`set_observe_error`、`set_catalog_behavior`（`normal｜raise`）、`set_catalog_error` 供失败关闭契约测试；不实现第二套授权规则 |

所有消费与运行时查询都不修改角色、账号、服务、快照、秘密绑定、配置版本或运行时实例；除追加一条授权决策审计外无持久副作用。

## 2. HTTP 端点与认证边界

### 2.1 消费侧目录：`GET /api/v1/mcp/catalog`

- 认证：仅浏览器登录会话（现有 `AdminSessionMiddleware`）；匿名 401。路由依赖 `require("mcp:use")`，服务层再次按当前数据库中的账号状态与当前角色权限联集校验：缺少 `mcp:use`（含仅 `mcp:manage` 的自定义角色、显式去掉 `mcp:use` 的自定义角色）返回 403 `FORBIDDEN`；停用/删除账号返回 401；不依赖登录时的旧权限快照。
- 内置 `admin`/`reseller`/`customer` 均默认拥有 `mcp:use` 且属于默认受众，因此都能看到已就绪且已启用服务；`mcp:manage` 不隐含 `mcp:use`，`mcp:use` 不能调用任何 `/api/v1/mcp/admin/*` 端点。
- 只返回当前运行时状态下同时满足：服务行存在且 `desired_state="enabled"`、`cleanup_state="none"`；当前主体通过共享受众谓词；运行时目录 `capability_enabled and available`；来源仍为当前批准且 `availability="available"`；本次新鲜 `observe_service` 报告有效 `ready`、`config_revision == runtime_config_revision_for(row)`（当前服务行的有效运行时配置修订，不是管理 `version`）、实例 ID 与持久 `runtime_instance_ref` 精确一致、定义指纹与工具通过边界校验；并且主体当前拥有 `mcp:use`。
- 运行时离线/未配置/异常/超时/报告过期或未来超限/报告无效/指纹失准/更新中/失败/待清理/停用/来源撤销时该服务不出现；若运行时整体不可用或异常，返回 200 `{items: [], total: 0}`，不泄漏原始异常或管理态。
- 响应形状（最小公开投影）：

```json
{
  "items": [
    {
      "id": "mcp_…",
      "name": "文档检索",
      "description": "搜索团队知识库",
      "source_publisher": "Slipstream 官方",
      "source_version": "1.2.0",
      "ready": true,
      "tools": [
        {"name": "search_docs", "description": "…", "input_schema": "{}"}
      ]
    }
  ],
  "total": 1
}
```

绝不返回：`params`/模板参数值、启动命令或参数、环境变量、秘密槽位键/绑定/密文/版本标签、内部地址、`source_id`/摘要/保护级别、`runtime_instance_ref`/`runtime_generation`/`lifecycle_token`、`desired_state`/`cleanup_state`/`effective_state`/`usable`/`version`/创建更新者等内部管理态。工具 `name`/`description`/`input_schema` 是经运行时边界清洗、限长、校验后的不可信纯文本数据，只用于展示/后续调用参数说明，不是指令。

### 2.2 受控运行时实时授权查询：`POST /api/v1/mcp/runtime/use-authorizations`

- **只接受受控运行时服务身份**：请求头 `X-Slipstream-Mcp-Runtime-Token: <部署配置的高强度共享密钥>`。对应的 `SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN` 必须至少 32 个可打印 ASCII 非空白字符（推荐部署侧用 CSPRNG 生成至少 32 字节随机值并以密钥管理注入；代码、配置样例、测试不写真实秘密）。配置为空/过短/含空白/非 ASCII 时能力保持禁用：带任何请求头均返回 503 `DATA_PLANE_UNAVAILABLE`，不处理、不发放允许。
- 验证顺序：缺少请求头一律 401 `UNAUTHORIZED`（即使部署密钥未配置）；部署密钥无效/弱时 503；对提供值与配置值的 SHA-256 摘要做 `hmac.compare_digest`，不匹配 401。错误体只含统一错误信封与通用消息，绝不回显提供的凭据、配置值、期望长度或底层异常。
- **与普通会话完全隔离**：该路径在 `auth_middleware.SERVICE_AUTH_PATHS` 中绕过 cookie 会话门，但只由 `require_mcp_runtime_service` 认证，从不读取/信任 cookie、`X-User-Id`、`X-Admin-Role`、`X-Forwarded-User`、`Authorization` 或请求体中的角色/权限字段。携带管理员/普通用户会话（无有效运行时凭据）调用本端点一律 401；携带有效运行时凭据但没有登录 cookie 调用管理端写/读、消费侧目录或审计列表一律 401（带普通用户 cookie 时仍只按该用户会话权限判断，运行时头不提升权限）。
- **运行时身份不能成为最终用户**：请求体必须显式提供 `final_user_id`；缺失或非法 422；不存在/等于服务身份/任意伪造标识只作为普通用户 ID 查询，结果拒绝 `unauthenticated`，绝不把运行时服务身份、管理员会话或调用方自身当作用户绕过。管理员若作为最终用户被显式断言，则按普通用户规则读取当前账号/角色：内置管理员默认有 `mcp:use`，仅 `mcp:manage` 的自定义角色仍被拒绝 `use_permission_missing`。
- 请求体（`extra=forbid`，严格拒绝未约定字段，包括任何角色、权限、工具参数、用户快照或受众字段）：

```json
{
  "final_user_id": "user_…",
  "service_id": "mcp_…",
  "tool_name": "search_docs",
  "correlation_id": "call-…"
}
```

  `final_user_id`/`service_id`/`correlation_id` 匹配 `^[A-Za-z0-9_.:-]{1,128}$`；`tool_name` 匹配 `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`。
- 有效认证且请求体合法时恒返回 200 决策信封（允许或稳定拒绝；依赖失败也以拒绝类别返回，绝不 500 泄漏）：

```json
{
  "allowed": false,
  "decision": "deny",
  "reason_code": "tool_not_found",
  "final_user_id": "user_…",
  "service_id": "mcp_…",
  "tool_name": "no_such_tool",
  "correlation_id": "call-…",
  "decided_at_ms": 1790000000000
}
```

  **唯一允许条件**是 `allowed is True`（等价 `decision == "allow"` 且 `reason_code == "allowed"`）。运行时必须把超时、网络错误、非 200、解析失败或任何其它情况都当作拒绝，禁止缓存或复用上次允许。

## 3. 稳定有限拒绝类别

`McpUseReasonCode` 同时是 Pydantic/生成 TS 契约的字面量集合；ticket 07 不改变协议字段：

| `reason_code` | 含义（内部给受信运行时/审计） |
|---|---|
| `allowed` | 全部条件满足；唯一 `allowed=true` |
| `unauthenticated` | 最终用户 ID 不存在（含已删除）或未提供有效身份（请求体结构错误为 422，不伪造用户） |
| `account_inactive` | 用户存在但当前 `status != "active"` |
| `use_permission_missing` | 用户当前角色/权限联集不含 `mcp:use`（含仅 `mcp:manage`、被移除 `mcp:use` 的自定义角色） |
| `service_not_found` | 服务行不存在 |
| `service_disabled` | 服务存在但 `desired_state != "enabled"` 或 `cleanup_state != "none"`（含待清理/待删除） |
| `not_in_audience` | **ticket 06 预留、ticket 07 启用**：主体已存在且活跃并当前持 `mcp:use`、服务存在且启用/清理完成，但服务受众为受限允许清单且主体既不在允许用户也不在允许角色内（或持久模式未知失败关闭、受限清单为空）；目录直接省略该服务，不因未就绪泄露或放行；协议字段不变 |
| `source_unavailable` | 运行时目录可用但服务引用的 `(source_id, source_version)` 当前未批准或 `availability != "available"`；不回退其它版本 |
| `runtime_unavailable` | 运行时未配置/未知/能力关闭/`available=false`、`source_catalog` 或 `observe_service` 超时/抛错、观察报告无效（相位/指纹/工具校验失败）等结果不明确情况；绝不当作允许 |
| `service_not_ready` | 运行时报告当前为有效可解析但未就绪/陈旧/未来超限/更新中/失败/离线/未准备，或配置修订/实例引用不匹配等不满足“当前版本新鲜 ready” |
| `tool_not_found` | 服务本身已通过全部授权且就绪，但请求工具名不在当前可信报告工具集合中（工具移除/改名后立即拒绝旧工具） |
| `authorization_unavailable` | 授权评估或审计写入出现未预期失败时的失败关闭兜底；不返回 500、不回显异常；若审计无法落库则即使评估为允许也降级为拒绝 |

这些类别是给受信运行时与审计的内部原因；面向最终用户的响应由运行时映射为不泄露“受限/私有服务是否存在”的通用提示，06 不新增最终用户前端页面。

## 4. 每次查询的当前权威与失败关闭

顺序（任何一步不满足即拒绝，不短路为允许）：

1. 认证运行时服务凭据（见 §2.2）；
2. 按 `final_user_id` 从当前 `users` 行读取：存在且 `status=="active"`；
3. 从当前用户 `role`（空值按内置 `customer` 规则，同 `resolve_session`）通过 `roles.permissions_for` 读取当前角色权限联集，必须含 `mcp:use`；不读会话/令牌内旧权限快照；
4. 读取当前 `mcp_services` 行；必须存在、`desired_state=="enabled"`、`cleanup_state=="none"`；
5. 共享受众谓词 `mcp_use.audience_allows`（ticket 07）：`all_active_users` 放行已过主体门的账号；`restricted` 仅允许用户 ID 在 `mcp_audience_users` 或有效角色键存在且列于 `mcp_audience_roles`（并集、无 deny、空清单无人获准）；未知/缺失模式失败关闭；此步在运行时目录与观察之前，受众不允许时不调用观察也不泄露就绪状态；
6. 本次新调用 `source_catalog()`（不缓存）：`capability_enabled and available` 且当前批准来源坐标存在、`availability=="available"`；
7. 调用共享 `mcp_lifecycle.evaluate_service_access`：本次新调用 `observe_service(service_id)`，复用管理端同一校验（TTL 30 秒/未来偏差 5 秒、`ready`、`config_revision == runtime_config_revision_for(row)`（独立运行时配置修订；受众修改只推进管理版本，不使已就绪实例失配）、实例 ID 与 `runtime_instance_ref` 精确比对、定义指纹、工具边界）；不读取秘密绑定/秘密值；
8. 当前报告工具集合包含 `tool_name`（精确匹配）；
9. 追加一条安全决策审计；若审计写入失败则失败关闭为 `authorization_unavailable`。

运行时无答复/超时/异常/不可用/报告不明确均映射到 `runtime_unavailable`（或未就绪的 `service_not_ready`），绝不返回 `allowed=true`。

## 5. 幂等、无缓存与撤权一致性

- 每次查询都重新读取数据库当前账号、角色权限、服务行，并重新调用运行时目录与观察；没有进程内/会话/前端允许缓存。重复查询同一状态返回同一决策类别与字段（`decided_at_ms` 为本次时间），不改变业务状态，不调用 `ensure_instance`/`recycle_instance`。
- 每用户撤销 `mcp:use`、停用/删除账号、停用/待清理服务、移除工具、来源撤销/不可用、运行时离线/故障/过期后，**下一次**查询立即拒绝且目录立即不再返回；恢复后下一次查询按实时状态重新允许；不存在“上次允许”沿用。
- ticket 07 受众即时撤权：管理员保存受限/默认受众或替换角色/用户清单、从允许清单移除主体或角色、物理/软删除清单对象、去掉所列角色的 `mcp:use` 后，下一次目录与授权查询按当前数据库与实时权限判断；不受信任客户端输入、不缓存允许。已启用就绪服务保存受众不重启实例、不重新注入秘密，运行时配置修订不变；受限清单与诊断见 `docs/contracts/mcp-audience.md`。
- 授权查询只追加决策审计记录（见 §6），这是可追溯事实而非目录/配置的业务副作用；不修改角色定义、服务版本、快照、绑定、配置修订或运行时实例。

## 6. 审计追溯与读取边界

- 每个有效认证的授权查询（允许或拒绝，含依赖失败）尝试追加一条 `audit_logs`：`actor` 为最终用户当前 `username`（空则显示名/用户 ID；未知用户回退请求中的安全 `final_user_id`）；`action="authorize_use"`（中文显示「授权使用受管服务」）；`entity_type="mcp_use_decision"`（归现有 `mcp` 分类、中文名词「受管服务使用授权」，列表目标名解析为当前服务名称，服务已删除时回退服务 ID）；`entity_id=service_id`；`created_at_ms` 即决策记录时间；`detail_json` 恰为：

```json
{"allowed": true, "correlation_id": "call-…", "decision": "allow", "final_user_id": "user_…", "reason_code": "allowed", "service_id": "mcp_…", "tool_name": "search_docs"}
```

- 绝不记录秘密值/密文/绑定版本标签、运行时服务凭据、请求头、原始异常消息、模板参数值、工具入参或完整第三方响应。
- 只有当前持有 `audits:read` 的账号（内置管理员默认拥有）可按现有 `/api/v1/audit-logs` 边界读取/筛选/追溯；普通 `mcp:use`、内置 customer/reseller 不获得 `audits:read`，不能读取他人活动。保留策略沿用 `settings.audit_retention_days`（默认 180 天，由现有清理任务处理全部审计行）。
- 审计写入本身失败时不向上抛 500、不回显异常，且允许决策降级为拒绝 `authorization_unavailable`（见 §3）。

## 7. 运行时端口契约扩展与假实现

- 方向：`McpRuntimePort` 仍是平台到受控运行时的出站受控实例端口（`source_catalog/ensure_instance/recycle_instance/observe_service`，见 ticket 03–05 契约）。ticket 06 增加的是**入站平台授权端口** `POST /api/v1/mcp/runtime/use-authorizations`：真实受控运行时在每次准备执行工具调用前，必须用内部服务身份按 §2.2/§4 实时查询，并把 `allowed is not True`、超时或任何错误当作拒绝；真实运行时适配器的 HTTP 客户端和调用转发/执行器不在本切片实现，默认 `UnconfiguredMcpRuntime` 下授权查询对任何目标返回 `runtime_unavailable`、消费目录为空。
- 规则真源只在平台 `l05_service/mcp_use.py`（共享 `mcp_lifecycle.evaluate_service_access`）；假运行时只提供内存状态、观察与故障注入（`set_observe_behavior`/`set_observe_error`/`set_catalog_behavior`/`set_catalog_error` 为测试控制），不在假运行时里实现第二套授权决策。
- 契约测试 `api/tests/contract/test_mcp_use_authorization_port.py` 用 `FakeMcpRuntime` 驱动真实授权服务证明：每次查询调用实时端口（计数的 `source_catalog`/`observe_service`）、无 `ensure_instance`/`recycle_instance`、重复查询不缓存允许、超时/异常/过期/篡改报告/停用/撤权/未配置适配器全部失败关闭、拒绝类别有限且预留 `not_in_audience`。
- 运行时凭据缺失/弱时能力禁用；暴露该端点的 `SERVICE_AUTH_PATHS` 由 `api/tests/authz_gate.py` 与白名单同时钉住（无凭据仍必须 401，不能成为 cookie 豁免绕过）。

## 8. ticket 07 交接契约（已交付）

ticket 07 已于 2026-12-30 按下列边界实现，完整存储、接口、UI、审计与验证见 `docs/contracts/mcp-audience.md`；保留原始交接条目如下：

1. **受众字段与存储（07 落地）**：06 不新增 migration/列/编辑接口，所有服务等价 `all_active_users`。07 在 `mcp_services` 增加 `audience_mode`（`all_active_users | restricted`，默认 `all_active_users`，未知值失败关闭）及受限允许清单存储（按角色与按用户各一关联表，对同一服务取并集；无 deny 项；删除/移除仅撤销）；受众变更通过单服务版本化 CAS 更新并写安全审计/快照，不修改角色定义。迁移接在 0022 之后，不改 06 的审计表结构。
2. **共享点（07 只改这里）**：`l05_service/mcp_use.py` 的 `audience_mode_for(row)` 已改为读取持久模式，`audience_allows(session, row, user)` 已实现受限清单并集查询；`list_available_services` 与 `authorize_use` 共用 `_service_access_reason` 调用该谓词，未在路由/目录/授权另复制条件。目录对不允许的服务直接省略；实时授权对不允许且已过主体门、服务存在/启用/清理完成的主体返回 `not_in_audience`（受众门先于运行时目录/观察/就绪评估，不因服务未就绪而泄露或放行）；对不在受众的调用不返回就绪信息。受信运行时/审计可区分 `not_in_audience`，最终用户只得到通用拒绝；响应字段名与现有类别未改。
3. **撤权一致性**：07 的受众编辑/角色与用户清单变更提交后，下一次目录与授权查询立即按当前数据库状态生效；不得引入缓存或沿用旧允许；保留 06 的失败关闭、审计与凭据隔离。07 的管理端投影/UI 仅 `mcp:manage`，不新增最终用户前端页面；真实调用转发仍不在本切片。

## 9. 验证锚点

- `api/tests/integration/test_mcp_use_authorization.py`：真实临时 SQLite + 真实角色/账号/会话 + `FakeMcpRuntime` 覆盖内置三角色、匿名/停用/删除/去权/仅管理/仅使用、目录最小投影与全响应泄密扫描、运行时凭据隔离与伪造头/请求体/会话、实时撤权与恢复、幂等统计、停用/待清理/工具移除、超时/异常/无效报告/过期/来源撤销/未配置、审计安全与读取边界、审计写入失败失败关闭。
- `api/tests/contract/test_mcp_use_authorization_port.py`：假运行时故障注入与授权端口契约（失败关闭、无缓存、有限类别）。
- `api/tests/authz_gate.py`、`api/tests/endpoint_inventory.py`、`api/tests/unit/test_audit_categories.py`、`api/tests/unit/test_audit_readability.py`、`api/scripts/gen_ts.py --check` 与相邻 MCP 回归。真实受控运行时/容器/进程、真实工具调用转发、PostgreSQL 真库并发、真实浏览器/axe 响应式与四数据量未在本票验证范围。
