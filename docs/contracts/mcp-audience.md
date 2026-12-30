# 受管 MCP 受限受众与即时撤权契约（ticket 07）

> 2026-12-30 后续更新：真实 broker 运行时与独立 API-key 调用已交付，见 [新契约](mcp-runtime-broker.md)；受众规则本身未变。

历史状态：已实现并验证。本契约是 `docs/contracts/mcp-use-authorization.md`（ticket 06 消费侧目录与实时授权）的管理面扩展：为每个受管 MCP 服务增加持久受众模式与角色/用户允许清单，管理员可在既有 `/mcp-services` 页面查看实际受众并显式保存；受众修改是单服务、版本化、立即生效的管理写入，不重启运行时、不重新注入秘密、不改变其他服务。删除请求首次持久转入 `pending_delete` 时，在同一事务中撤销该服务的受众允许清单。ticket 06 的目录/授权协议字段与稳定拒绝类别保持不变；真实工具调用转发、真实受控运行时与最终用户前端页面仍未交付。

## 1. 所有权与模块

| 层 | 位置 | 职责 |
|---|---|---|
| 领域词汇 | `api/src/l02_domain/mcp.py` | `McpAudienceMode`（`all_active_users` / `restricted`）与 `parse_audience_mode`（缺失/未知返回 `None`，调用方失败关闭） |
| 数据模型 | `api/src/l04_repo/orm.py`、`api/alembic/versions/0023_mcp_restricted_audience.py` | `mcp_services.audience_mode`、`runtime_config_revision`；`mcp_service_versions.audience_mode`；`mcp_audience_roles`、`mcp_audience_users` 两张关联表；角色/用户物理删除时清理关联行 |
| 受众管理服务 | `api/src/l05_service/mcp_audience.py` | 受众读取投影、实时诊断、最小可选角色/用户投影、版本化 `update_audience` 单一事务（校验、快照、绑定携带、审计） |
| 消费侧唯一谓词 | `api/src/l05_service/mcp_use.py` | `audience_mode_for` 读取持久模式；`audience_allows` 实时并集判断；`list_available_services` 与 `authorize_use` 共用，不在路由/目录/授权另复制规则 |
| 生命周期衔接 | `api/src/l05_service/mcp_revisions.py`、`mcp_lifecycle.py` | `mcp_revisions.runtime_config_revision_for` 是唯一有效修订回退规则；管理版本与运行时配置修订分离；`evaluate_service_access` / 就绪投影核对有效 `runtime_config_revision` 而非管理 `version`；删除首次持久迁移同时清除受众关联行 |
| 草稿快照 | `api/src/l05_service/mcp_services.py` | `_add_snapshot` 复制 `audience_mode`；`create_draft` 默认 `all_active_users`、`runtime_config_revision=1` |
| HTTP 管理面 | `api/src/l06_api/routers_mcp.py`、`schemas.py`、`responses/mcp.py` | `GET /api/v1/mcp/admin/audience-options`、`PUT /api/v1/mcp/admin/services/{service_id}/audience`，均仅 `mcp:manage`；响应/生成 TS 类型扩展 |
| 审计 | `api/src/l05_service/audit.py` | 新动作 `update_audience`，中文标签「修改受管服务受众」，`mcp` 分类、`mcp_service` 实体 |
| 前端 | `web/src/lib/control-plane/operations/mcp.ts`、`http-adapter.ts`、`web/src/components/mcp/audience-values.ts`、`mcp-audience-panel.tsx`、`pages/mcp-services.tsx` | typed operations `audienceOptions`/`updateAudience`；仅管理员页草稿卡片内受众面板；纯函数值模型与真实 SSR 可测展示视图 |

没有新路由、新导航项或新权限键。`GET/PUT /api/v1/mcp/admin/*` 继续由 `require_permission("mcp:manage")` 保护；消费侧 `GET /api/v1/mcp/catalog` 仍只要求 `mcp:use`，实时授权查询仍只接受受控运行时服务凭据。新域不进入 `GatewayIR`、策略文档、`config_revisions` 或基座网关配置。

## 2. 数据模型与迁移 0023

- `mcp_services.audience_mode`：`String(24)`，非空，默认 `all_active_users`。新登记草稿即默认开放。未知/空持久值不当作默认开放：读取投影如实返回原始值供管理员诊断，消费侧失败关闭拒绝。
- `mcp_services.runtime_config_revision`：`Integer`，非空，默认 0（仅作为旧夹具/ORM 未赋值时的回退哨兵：`runtime_config_revision_for(row)` 在存储值 `<=0` 时回退 `row.version`）。迁移 0023 对全部既有行执行 `runtime_config_revision = version`（`WHERE runtime_config_revision = 0`）。新登记草稿显式置 1。
- `mcp_service_versions.audience_mode`：`String(24)`，默认 `all_active_users`；每次新增快照复制当时持久模式。角色/用户清单以当前关联表为唯一事实，不在历史快照冻结成员关系（成员关系本来就是实时权威）。
- `mcp_audience_roles(service_id, role_key, created_at_ms)`：复合主键 `(service_id, role_key)`；`service_id` 外键 `mcp_services.id ON DELETE CASCADE`；`role_key` 外键 `admin_roles.key ON DELETE CASCADE`。内置与自定义角色的键都必须存在于角色表。
- `mcp_audience_users(service_id, user_id, created_at_ms)`：复合主键 `(service_id, user_id)`；`service_id` 外键 `mcp_services.id ON DELETE CASCADE`；`user_id` 外键 `users.id ON DELETE CASCADE`。
- 两张关联表只存归属与时间，不存角色权限、用户状态、名称或快照；成员/权限/账号状态变化无需刷新清单即在下一次评估生效。
- 物理删除鲁棒性：数据库外键级联是生产保证；SQLite 测试连接未必启用 `PRAGMA foreign_keys`，因此 ORM 在 `AdminRoleORM`/`UserORM` `before_delete` 映射事件中显式删除相应关联行。用户 API 的正常删除是软删除（`status='deleted'`），关联行保留供管理员看见并移除，但实时评估按「账号非活跃」拒绝；停用同理。角色删除（仅无成员时可删）清理关联角色行。
- 迁移 `0023` 下游为 `0022`；降级删除两张关联表与三列（`batch_alter_table`，兼容 SQLite），不改其它表；可重复升级。迁移集成测试验证 0022→head、存量行回填、原始插入默认值、降级只回退本迁移、再升级。

## 3. 管理版本与运行时配置修订（单一事实）

- `mcp_services.version` 仍是唯一管理乐观锁、草稿响应版本与快照指针。所有推进管理版本的管理写入（草稿 PATCH、受众修改、启用成功、停用两阶段、清理确认、删除请求/最终删除前）通过 `claim_version` 推进并追加 `mcp_service_versions` 快照；版本不匹配统一 409。
- `runtime_config_revision` 是独立的运行时配置代际，只在启用成功提交目标实例（`_claim_enable_success`）时与 `version` 一起设为新版本；其他管理/生命周期阶段只推进 `version`。有效修订统一由 `api/src/l05_service/mcp_revisions.py` 的 `runtime_config_revision_for(row)` 给出（持久正值优先，否则回退管理 `version` 且至少为 1）。就绪校验（管理端 `build_service_payload`/`evaluate_service_access`、启用已启用时的安全观察、消费侧共享就绪判定）把运行时报告的 `config_revision` 与这个有效修订比对，不再各自维护比较或回退规则。
- 受众更新`update_audience`：先读旧值、`claim_version` 推进管理版本、必要时把旧版本落地为存储的运行时修订（兼容 0 值旧夹具）、写 `audience_mode`/`updated_by`、`flush` 后**整体替换**该服务的关联行、插入新快照并携带此前快照的秘密绑定行（只改 `service_version` 指针，密文/版本标识/绑定版本均不变），最后写审计并提交；不调用 `ensure_instance`/`recycle_instance`，不修改 `runtime_config_revision`、`runtime_instance_ref`、`runtime_generation`、`binding_revision`、`desired_state`、`cleanup_state`、来源、参数或绑定内容。因此已启用且就绪的服务在受众保存后仍是 `enabled_ready`、实例与秘密交付不变，下一次目录/授权立即按新受众判断。
- 启用成功仍要求在准备/最终 CAS 期间绑定栅栏未变化；受众更新是成功的已提交管理写入并遵守相同乐观锁，不会与并发启用静默覆盖。对已启用服务修改受众是允许的正常路径；`pending_delete` 锁定（409 `reason=pending_delete`）；`pending_recycle` 已停用可改受众但不因此可启用。停用/清理照旧按生命周期推进版本，不改变受众模式或清单。
- **待删除即撤受众**：第一次成功持久进入 `pending_delete` 的删除事务先追加新版本快照，再同时清空该服务的 `mcp_audience_roles` 与 `mcp_audience_users`（与撤销秘密绑定、提交状态同一事务）。响应、后续列表/读取投影与审计前后值均不再声称旧允许清单仍然有效；历史快照保留当时的 `audience_mode` 供追责，但实时消费始终失败关闭。运行时尚未确认零实例时保留 `pending_delete`，重试删除先收敛旧数据中可能残留的受众关联行再继续清理；确认后物理删除，行不存在返回 404。

## 4. HTTP 管理接口

### 4.1 可选角色与用户：`GET /api/v1/mcp/admin/audience-options`

- 认证/授权：管理员浏览器会话 + 当前权限含 `mcp:manage`；不要求 `roles:read` 或 `users:read`。匿名 401、无权 403。
- 响应 `McpAudienceOptionsOut`：
  - `roles[]`：`key`、`name`、`builtin`、`has_use_permission`（当前角色权限集合是否含 `mcp:use`）；包含内置与自定义角色，按既有角色列表顺序。
  - `users[]`：`id`、`name`、`username`、`role`（有效角色键，空按内置 `customer`）、`status`、`has_use_permission`（按该用户有效角色当前权限判断）；按用户名/姓名/ID 稳定排序，包含停用/软删除账号供管理员识别。
- 最小投影：不返回角色完整权限矩阵、用户密码哈希、余额、上级、偏好、会话或密钥等。只读，不创建角色/用户、不修改权限。

### 4.2 保存受众：`PUT /api/v1/mcp/admin/services/{service_id}/audience`

请求体 `McpAudienceUpdateIn`（`extra=forbid`）：

```json
{
  "version": 5,
  "mode": "restricted",
  "role_keys": ["reseller", "custom_support"],
  "user_ids": ["user_…"]
}
```

- `version`：严格整数（拒绝布尔、字符串、0、负数），必须等于当前服务 `version`。
- `mode`：仅 `all_active_users` 或 `restricted`；其它值（含大小写变体、空）422，未知模式绝不写入。
- `role_keys` / `user_ids`：可选字符串数组，默认空。服务层逐项校验非空、角色键最长 32、用户 ID 最长 64；去除重复并排序；去重后角色最多 128、用户最多 1000。额外字段/类型错误由 Pydantic 以标准校验信封 `details.errors` 返回；领域校验以 `details.field_errors`（键 `mode`/`role_keys`/`user_ids`）返回，均 422 且不落库、不写审计、不推进版本。
- 角色键必须当前存在于 `admin_roles`（内置/自定义均可）；未知角色 422 `role_keys`。用户 ID 必须存在于 `users`（活跃、停用、软删除均可列入；后者不会获准且诊断可见）；未知用户 422 `user_ids`。角色/用户当前是否拥有 `mcp:use` 不妨碍列入，但诊断与界面明确提示「不会获准」；权限后续恢复则立即按清单生效。
- `all_active_users` 是默认且唯一的开放模式：请求若附带非空 `role_keys` 或 `user_ids` 返回 422（不静默丢弃）；保存时清空该服务两类受限清单。`restricted` 保存时整体替换为规范化后的并集清单；`[]`+`[]` 合法但表示无人获准，不会回退默认开放。
- 成功 200 返回完整 `McpServiceDraftOut`（含新增字段，见 §5），由当前实时数据库状态重新投影，不是请求体回显。失败语义：
  - 401 `UNAUTHORIZED`（未登录/会话失效）；
  - 403 `FORBIDDEN`（缺 `mcp:manage`，`details.permission`）；
  - 404 `NOT_FOUND`（服务不存在/已删除）；
  - 409 `CONFLICT`（标准版本冲突 `details.latest_version`/`updated_at_ms`；或 `pending_delete` 生命周期锁 `reason=pending_delete`，均不覆盖赢家、不改状态/版本/审计）；
  - 422 校验错误（领域 `details.field_errors` 或 Pydantic `details.errors`）。
- 原子性：整个更新在一个数据库事务；任何校验、CAS、关联行替换、快照、绑定携带或审计失败都回滚，不留下部分关联行或半快照；`IntegrityError` 转为 422 字段错误。
- 审计：`entity_type="mcp_service"`、`entity_id=service_id`、`action="update_audience"`（中文「修改受管服务受众」）、actor 当前管理员用户名、分类 `mcp`。`detail_json` 仅含 `result:"success"`、`changed_fields:["audience"]`、`cleanup_complete`、`version_before/after`、`audience_mode_before/after`、`role_keys_before/after`、`user_ids_before/after`；不包括秘密、绑定、参数值、请求头或原始异常。受众更新不写 `mcp_use_decision`（那是运行时授权查询的审计）。

### 4.3 草稿响应新增字段

所有返回 `McpServiceDraftOut` 的管理端点（创建/查询/列表/编辑/绑定/生命周期/受众保存）统一增加：

- `audience_mode: string`：持久化的原始值（未知值如实呈现供诊断，不伪装默认开放）。
- `audience_roles: string[]`、`audience_users: string[]`：当前关联表规范化排序去重结果。
- `audience_diagnostics`：`unknown_roles`、`roles_without_use_permission`、`missing_users`、`inactive_users`、`users_without_use_permission`，每次读取按当前角色表/权限/用户状态实时计算；未知角色、无 `mcp:use` 角色、缺失/停用/无 `mcp:use` 用户可见。诊断只是提示，不参与授权放行。
- `runtime_config_revision: number`：独立运行时配置修订（§3）。

`McpCatalogServiceOut`（消费侧）不增加受众字段：普通用户看不到服务受众模式、允许清单、诊断或他人信息；受限未命中服务直接从目录省略。

## 5. 实时受众谓词与失败关闭

唯一实现 `mcp_use.audience_allows(session, row, user)`，由共享服务门 `_service_access_reason` 调用；目录和实时授权不另写规则：

1. 主体门（两入口共用）：最终用户/当前会话账号必须真实存在且当前 `status=="active"`；其有效角色（空值按内置 `customer`）通过 `roles.permissions_for` 实时权限联集必须含 `mcp:use`。不读会话内旧权限快照。管理员不是绕过：内置管理员默认有 `mcp:use`，但受限未列入时同样被拒绝；仅 `mcp:manage` 的自定义角色缺 `mcp:use` 时即使列入允许清单也拒绝。
2. 服务存在且 `desired_state=="enabled"`、`cleanup_state=="none"`，否则 `service_disabled`（`pending_recycle`/`pending_delete` 同）。
3. 受众判断（先于运行时目录/观察与就绪）：`audience_mode_for(row) = parse_audience_mode(row.audience_mode)`。
   - `all_active_users`：通过受众门（默认明确包含内置客户、分销商与管理员等在满足主体门时的所有活跃登录账号；匿名永不通过）。
   - `restricted`：当且仅当主体 `user.id` 在 `mcp_audience_users`，或主体有效角色键在 `mcp_audience_roles` 且该角色当前存在时为真。角色与用户是并集、无拒绝项；直接列入用户不要求其角色在允许角色清单中，但仍必须通过第 1 步的当前 `mcp:use` 主体门与活跃门：无 `mcp:use` 的直接用户仍拒绝 `use_permission_missing`，角色缺少 `mcp:use` 的普通成员也不会因角色列入获准。
   - 未知/缺失模式（`parse_audience_mode` 返回 `None`）：一律失败关闭拒绝，不解释为默认开放；空受限清单拒绝所有人（含管理员）。
4. 受众未通过：消费侧目录直接省略该服务（不触发运行时观察，不泄露是否存在/是否就绪）；实时授权返回稳定 `not_in_audience`，且不因服务来源失效/未就绪/工具缺失而改为允许或泄露详情。受信运行时与审计可区分；最终用户只得到运行时映射的通用拒绝。断言对象/字段与 ticket 06 一致，无协议破坏。
5. 受众通过后才做：运行时能力/目录可用性、共享 `evaluate_service_access`（当前批准来源、新鲜且 ready 的观察、`config_revision == runtime_config_revision_for(row)`、实例引用/指纹/工具边界）、`tool_not_found`、审计写入。任何运行时失败、过期、来源撤销或审计失败仍失败关闭。

即时撤权事实：角色成员被移出允许角色、用户被移出允许用户、角色/用户被删除、用户被停用或软删除、角色的 `mcp:use` 被去掉、角色被改名不影响键、受众模式切换/清单替换提交后，**下一次**目录查询与授权查询按当前数据库实时判断；没有进程内/会话/前端允许缓存。恢复同理即时生效。每次授权查询仍重新调用运行时目录/观察并追加决策审计；受众更新本身不撤销已建立的运行时连接（无调用转发切片），也不改变秘密交付。

## 6. 管理员前端（唯一页面：`/mcp-services`）

- 不新增路由/侧栏项。页面仍只对当前持 `mcp:manage` 的账号渲染管理内容；无权限账号只看到「没有访问权限」，不渲染受众面板，也不请求 `audienceOptions`/`updateAudience`。普通用户没有受众管理页面或入口；不存在 `mcp:use` 界面、工具调用按钮或最终用户目录页面。
- 每个草稿卡片的 `McpAudiencePanel`（纯展示 `McpAudiencePanelView` 用于真实 SSR 测试）使用既有 `Alert/AlertTitle/AlertDescription`、`Badge`、`StatusBadge`、`Button`、`Checkbox`、`RadioGroup/RadioGroupItem`、`FieldSet/FieldLegend/FieldGroup/FieldDescription` 原语与语义 token（`bg-surface`/`bg-surface-muted`/`border-border`/`text-body`/`text-title`/`text-faint`/`text-warning-text`、语义徽章）。说明段落限宽 `max-w-[40em]`；长标识可换行/断行，用户长列表内部滚动，窄卡片按钮回流。无内联颜色、任意像素或新基础原语。
- 「当前实际受众（已保存）」始终单独显示，不与未保存草稿混淆：默认明确写「所有活跃登录账号（含内置客户、分销商、管理员）」并注明仍须活跃且当前有 `mcp:use`；受限显示规范化清单的名称/用户名或原始标识及并集说明；受限空清单显示警告标题「受限清单为空：当前没有人获准」并说明包括管理员在内无人获准、不会解释为全部开放；未知持久模式显示危险警告「未知受众模式：已失败关闭」。已保存诊断警告列出不存在/缺 `mcp:use`/停用对象不会获准。
- 编辑表单：两个单选项「默认开放：所有活跃登录账号」与「受限：仅允许指定角色和用户」，说明默认明确包含内置客户、分销商、管理员，匿名永远不可用；受限下分别按角色/按用户多选（并集），勾选项展示名称/用户名/角色/状态与「缺少 mcp:use（不会获准）」「账号不是活跃状态（不会获准）」徽章。切换默认不立即提交；草稿比较显示「有未保存修改」或「已与保存值一致」。受限空选择显示警告「受限清单为空：保存后无人获准」。选项请求加载中/失败有明确文案，失败保留已选原始标识可重试。
- 操作：`保存受众` 用共享 `Button` 的 `loading`/`loadingLabel` 与禁用态保持宽度并防重复提交，仅在有未保存修改、未保存中、未锁定时可提交，发送 `buildAudiencePayload`（受限规范化去重；默认强制清空两清单）与当前服务 `version`。`恢复默认（清空受限清单）` 只把本地草稿切为默认开放并清空清单，不自动保存；面板与页面导语都明确「仅改草稿，点击保存受众后才生效」，且不改变启用、来源、参数、秘密绑定或运行时。`加载最新` 重新读取当前服务并更新缓存；若本地有未保存修改先要求确认放弃，确认后加载失败仍保留草稿，待结果不确定时只有加载并核对成功才解锁。`pending_delete` 锁定并显示原因、禁用所有编辑控件；显式刷新核对除外。
- 脏状态与保存反馈：受众本地草稿有未保存修改时通过共享 `useDirtyGuard` 注册；离开页面由全局守卫确认，父级切换另一草稿编辑对象前也确认。保存状态接入共享 `useSaveFeedback`：`ApiError(0)` 的超时、连接中断或响应丢失进入「结果不确定」而不是失败，保留未保存选择，锁定重复保存与模式/角色/用户/恢复默认等冲突动作，显示原因与「刷新核对」；核对在途及失败期间保持锁定，只有显式重新加载成功取得新状态后解锁。409/422/403 等明确失败不使用不确定锁，可修正或加载最新后重试。
- 保存成功：更新列表缓存并失效相关查询；显示成功 Alert「受众已保存」含新版本与实际受众摘要，提示已立即生效、下一次目录/授权按新受众判断、未重启运行时/未重新注入秘密；toast 仅作辅助。失败：危险 Alert 标题/消息明确，422 逐项显示 `field_errors`/`errors`，403 明确无权限，409 显示最新版本并保留全部未保存输入不清空，提供「加载最新受众」供重新确认后保存；结果不确定使用共享警告与核对文案。界面不展示任何秘密原值、绑定详情、运行时令牌或原始 JSON 错误体。
- 文案使用「最终用户」「终端消费方」等既有术语；保留「已停用，待清理」等生命周期口径。

## 7. 审计、隐私与不变量

- 管理响应仅投影受众模式、允许清单标识、实时诊断与既有草稿字段；秘密绑定元数据仍仅既有脱敏响应。受众选项接口只回最简角色/用户投影，不因 `mcp:manage` 而授予 `roles:read`/`users:read` 的其他字段。
- 审计与日志绝不写入秘密、密文、参数值、原始请求/响应体或异常堆栈；受众更新审计只记录 §4.2 标签化前后值。`mcp_use_decision` 仍只记现有字段，不新增受众清单或角色成员明细；受信运行时域外不泄露。
- 已启用就绪服务保存受众后`runtime_config_revision`不变、观察仍新鲜时保持就绪；下一次目录/授权立即按新受众；不调用 `ensure_instance`/`recycle_instance`，仅响应投影可能做只读 `observe_service`，不修改秘密绑定或绑定版本、不改变其他服务受众。管理版本照常 +1 并产生新快照，旧管理快照可追责但不冻结受众成员。删除进入 `pending_delete` 与清理重试遵守上一节撤权不变量。
- 旧裸 MCP 路由仍 410；`mcp_json`/`mcp_version` 墓碑不读写。MCP 服务仍不进入网关策略/配置版本/网关渲染。

## 8. 验证锚点与未验证边界

- `api/tests/integration/test_mcp_audience_migration.py`：0023 升降级、默认/回填、两表与索引/约束、无敏感列。
- `api/tests/contract/test_mcp_audience_contract.py`：受众管理契约、选项最小投影、保存后运行时观察/目录计数（受众拒绝在观察前短路）、管理版本推进但运行时修订不变、新实例代际回收、仅 `mcp:manage`。
- `api/tests/integration/test_mcp_audience_authorization.py`：真实临时 SQLite + 真实角色/账号/会话 + `FakeMcpRuntime` 覆盖默认开放含内置三角色、受限角色/用户/并集/空清单/未知模式失败关闭、活跃与 `mcp:use` 实时门（含缺权角色、停用/软删/硬删账号、恢复）、角色删除级联/硬删用户清理、多服务隔离立即生效、版本 CAS/校验原子性/审计脱敏/旧端点与网关隔离、已启用服务修改受众不重启/不重新加密/运行时修订不变、普通用户不可枚举受限服务且不存在/受限响应同形（仅 `request_id` 不同）、运行时凭据隔离。
- 既有回归：ticket 03–06 MCP 合同/集成与前端测试全部通过（含迁移白名单允许 0023 新列、06 夹具 `runtime_config_revision` 回退兼容）；生成契约 `api/scripts/gen_ts.py --check`、`api/tests/authz_gate.py`、`api/tests/endpoint_inventory.py`、schema gates、审计分类/可读性、术语与前端门禁。
- 前端：`web/src/components/mcp/mcp-audience-panel.test.ts`（默认口径含内置客户/分销商/管理员、受限多选并集与未保存标记、空清单编辑态/已保存态警告、缺权/停用诊断、未知模式失败关闭、409 保留输入与加载最新、422/403/锁定、保存结果、选项失败保留已选、纯函数载荷/恢复默认/错误模型；final review 增加三类 ApiError(0) 结果不确定锁、冲突/校验失败不带锁、Button loading 属性与恢复默认草稿口径），`web/src/pages/mcp-services.test.ts`（管理员默认与受限/空清单真实 SSR，非管理权限不渲染不请求；final review 增加既有缓存 refetch 失败保留旧卡、首次错误空态、fake timers 观察到期、来源/草稿筛选与没有匹配项/尚无项区分），`web/src/lib/control-plane/mcp-operations.test.ts`（路径/方法/载荷/无秘密读取或调用方法）。客户端 effect 类脏守卫接线由 `web/src/components/mcp/mcp-review-wiring.test.ts` 源码契约锁定；无 DOM 环境未做真实浏览器点击，相关未验证项见最终评审修复报告。
- **未验证/不在范围**：真实浏览器点击/焦点循环/axe/响应式与四数据量实跑（仅真实 SSR、纯函数与类型/lint 证据）；真实 PostgreSQL 上的迁移/并发实跑（临时 SQLite 与 SQLite WAL 语义）；真实受控运行时/容器、真实工具调用转发与执行器、秘密再注入/轮换的实际运行时行为；真实 OIDC/多租户等外部身份变化（仅当前 users/roles 数据库权威）；大规模角色/用户清单的浏览器性能。完整实施证据见 `.scratch/mcp-admin-managed-access/reports/07.md`。
