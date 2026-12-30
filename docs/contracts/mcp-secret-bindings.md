# 受管 MCP 只写秘密绑定契约（ticket 04）

状态：2026-12-29 已实现并验证写入、加密存储、撤销与内部解析边界。本契约是 `docs/contracts/mcp-runtime-port.md` 的 ticket 04 扩展；ticket 05 的生命周期已接入内部解析边界，见 `docs/contracts/mcp-service-lifecycle.md` 与本文 §11。不改变 `source_catalog()` 的只读语义，不属于 `DataPlaneAdapter`，不进入 `GatewayIR`、策略文档、配置修订、版本差异或基座网关渲染配置。本票自身不授权 `mcp:use`、不提供工具调用。

## 1. 所有权与暴露面

| 层 | 位置 | 职责 |
|---|---|---|
| ORM | `api/src/l04_repo/orm.py` 的 `McpSecretBindingORM` | 独立加密表映射；无明文、可逆掩码、前缀提示、命令或环境变量列 |
| 迁移 | `api/alembic/versions/0021_mcp_secret_bindings.py` | `0020 -> 0021` 新增表、唯一/外键/索引；降级只删本表 |
| 存储与密码学 | `api/src/l05_service/mcp_secrets.py` | 域隔离 AES-256-GCM、上下文 AAD、完整强度不可逆版本标识、校验器、墓碑操作、元数据查询与内部解析 |
| 写编排 | `api/src/l05_service/mcp_services.py` 的 `apply_secret_binding_changes` | 请求语义校验、批准来源模板校验、草稿行锁、生命周期锁、每绑定版本检查、原子应用、审计与提交 |
| 草稿携带 | `api/src/l05_service/mcp_services.py` 的 `update_draft`、`api/src/l05_service/mcp_lifecycle.py` | 同来源坐标 PATCH 与生命周期版本推进时将绑定外键重指向新快照；换来源不携带 |
| 请求/响应模型 | `api/src/l06_api/schemas.py`、`api/src/l06_api/responses/mcp.py` | `McpSecretBindingsUpdate`/`McpSecretBindingChangeIn` 与脱敏 `McpSecretBindingOut` |
| 唯一 HTTP 路由 | `api/src/l06_api/routers_mcp.py` | `PUT /api/v1/mcp/admin/services/{service_id}/secret-bindings`，仅 `mcp:manage` |
| 管理台 | `web/src/lib/control-plane/operations/mcp.ts`、`web/src/components/mcp/mcp-secret-panel.tsx`、`secret-binding-values.ts` | 只写操作 `applySecretBindings`、脱敏槽位视图、空初值密码框、替换/撤销确认与安全错误呈现 |

**没有的接口**：不提供 `GET .../secret-bindings`、任何读取明文/密文/掩码的路由、解密/显示/复制旧值操作或删除绑定路由。`mcp_secrets.resolve_service_secrets` 不是路由，也不被任何 router 直接调用；ticket 05 仅在 `mcp_lifecycle.enable_service` 编排内部按目标服务调用它。启用/停用/清理/删除由 `mcp_lifecycle` 独立端点提供，不通过本写路由偷渡。

权限：匿名 `401`；已登录但缺 `mcp:manage`（包括仅 `mcp:use`、`audits:read`、`policies:*`、`config:*`、`settings:*`）`403`，且不返回任何绑定元数据或原值。`mcp:manage` 自身允许写绑定，不隐含 `mcp:use`。

## 2. HTTP 写接口

```http
PUT /api/v1/mcp/admin/services/{service_id}/secret-bindings
Content-Type: application/json
```

请求体：

```json
{
  "version": 3,
  "changes": [
    {
      "slot_key": "access_token",
      "action": "replace",
      "value": "<管理员本次输入的新秘密值>",
      "expected_binding_version": 2
    }
  ]
}
```

- 顶层只接受 `version` 与非空 `changes`（1 至 32 项），其它字段一律 422 `extra=forbid`。`version` 是当前草稿乐观锁版本，必须为严格整数且 `>=1`，布尔/字符串/浮点不接受。
- 每项只接受 `slot_key`（1 至 128 字符）、`action`（`set | replace | revoke`）、可选 `value`、可选 `expected_binding_version`（严格整数且 `>=1`）；其它字段（如 `mask`、`enabled`）422。
- `set`：目标槽位当前必须未设置（从未设置或已撤销），且**不得**提供非空 `expected_binding_version`；必须提供新的非空字符串 `value`。新绑定从 `binding_version=1` 起；若该槽位是撤销墓碑，则从旧下限加一。
- `replace`：目标槽位当前必须有效已设置，必须提供当前 `expected_binding_version` 与新非空字符串 `value`；只轮换该槽位，绑定版本加一，密文、nonce 与 `version_id` 都重新生成（相同明文也如此），其它槽位不变。
- `revoke`：目标槽位当前必须有效已设置，必须提供当前 `expected_binding_version`；不接受非空 `value`（省略或 `null` 视为未提供）。清除密文与版本标识，保留非敏感墓碑。
- 同一请求不得重复出现同一 `slot_key`。批量内任一校验错误或状态/版本冲突使整批不生效；合法批量在同一事务同一时间戳内逐个应用，每个成功动作一条审计。响应只按 `slot_key` 字典序返回当前有效绑定元数据。
- 写入成功返回 `200` 与完整草稿响应 `McpServiceDraftOut`；不推进草稿 `version`、不改 `updated_at_ms`/`updated_by`、不改 `desired_state`（新登记为 `disabled`；已启用或待删除时整个写请求被拒绝）、不追加草稿快照、不写配置修订或下发。绑定自己的 `updated_at_ms` 使用该批统一时间戳。

草稿响应新增字段（创建时为空数组，列表/单条/更新/绑定写响应形状相同）：

```json
{
  "id": "mcp_…",
  "version": 3,
  "desired_state": "disabled",
  "secret_bindings": [
    {
      "slot_key": "access_token",
      "binding_version": 2,
      "version_id": "v1_<64 位小写十六进制 HMAC>",
      "updated_at_ms": 1767000000000
    }
  ]
}
```

`secret_bindings[]` 只包含当前草稿快照中 `revoked_at_ms IS NULL` 的行；撤销墓碑、其它快照行与任何密文/明文均不投影。其它现有草稿字段语义见 `docs/api-contract.md` §2.6.1 与 `docs/contracts/mcp-runtime-port.md`。

## 3. 校验与错误语义

### 3.1 422 校验错误

字段校验分两层：Pydantic 结构约束（`extra=forbid`、类型、长度、动作枚举、数量、严格整数版本）与 `l05_service` 的服务层语义校验。秘密 `value` 在 Pydantic 中是无约束 `Any`，服务层错误只写安全原因，绝不拼接原值、其长度片段或内容；Pydantic 错误输出也不含输入值。

服务层统一 `422 VALIDATION_ERROR`，`details.field_errors` 为 `{字段: 原因}`，`details.errors` 为等价的「字段：原因」行。已声明槽位的值/版本错误字段为 `secret_bindings.<slot_key>.value` 或 `secret_bindings.<slot_key>.expected_binding_version`；未知/非法槽位定位用下标 `secret_bindings[<索引>].slot_key`，不把任意非法键名拼进字段名。常见原因：

| 场景 | 结果 |
|---|---|
| `value` 缺失、`null`、非字符串（对象/数组/整数/布尔/浮点） | 422 `.value` |
| 空串、纯空白（空格/制表/换行） | 422 `.value`；绝不解释为清空/撤销/跳过 |
| 长度低于模板 `min_length` | 422 `.value`，只提模板下限 |
| 长度超过模板 `max_length` 或全局上限 4096 | 422 `.value`；即使模板上限更大也受 4096 硬上限约束 |
| `format` 为 `token`/`bearer`/`api_key`/`api-key`（忽略大小写与外围空白）且含空白、换行、控制字符或非 ASCII | 422 `.value`；只允许 `0x21..0x7e` 可见 ASCII |
| 其它文本格式含 NUL、DEL 或除换行/回车/制表外的 C0 控制字符 | 422 `.value`；非 ASCII 与普通空格可作为文本内容 |
| 模板未声明的 `slot_key` 或未知动作 | 422，索引式 `.slot_key` 或 `.action`；不泄露任意键进字段名 |
| `set` 提供 `expected_binding_version` | 422 `.expected_binding_version` |
| `replace`/`revoke` 缺少 `expected_binding_version` | 422 `.expected_binding_version` |
| `revoke` 携带非空 `value` | 422 索引式 `.value` |
| 运行时未配置/不可用、来源未批准或已撤销 | 422 定位 `source_id`/`source_version`，需重新选择当前批准来源；已有绑定不被修改 |
| `changes` 为空、超过 32 项、重复槽位、非法对象 | 422，索引/顶层 `secret_bindings` 字段 |

`set`/`replace` 必须同时满足当前运行时观察目录中草稿的 `(source_id, source_version)` 是已批准来源，且目标键存在于该来源 `secret_slots[]`。仅 `revoke` 的批次不依赖运行时配置或模板可观测性；即使运行时未配置/未知适配器，仍可撤销本地有效绑定。撤销后或换来源后不重新启用该服务。

生命周期锁（ticket 05）：草稿版本检查通过后，若 `desired_state=enabled` 返回 409 reason `service_enabled`；若 `cleanup_state=pending_delete` 返回 409 reason `pending_delete`；不写绑定、不写审计、不推进版本。`pending_recycle`（已停用待清理）仍允许显式绑定写入与撤销，但不能启用。

### 3.2 409 冲突与原子性

1. 请求 `version` 与当前草稿版本不一致：`409 CONFLICT`，沿用 `{entity:"MCP 服务草稿", id, your_version, latest_version, updated_at_ms}`，不写任何绑定/审计。
2. 草稿版本通过后，服务层在事务内用带 `id` 与 `version` 条件的 UPDATE 锁住草稿行并递增 `binding_revision` 栅栏（其它列不变），然后重读该快照所有绑定行（含墓碑），逐个按最新状态与绑定版本判定。秘密写入不增加草稿版本，因此同一草稿版本上可能有多次成功绑定写入，但每次成功 mutation 都推进 `binding_revision`。
3. 绑定冲突为 `409 CONFLICT`，`details` 含 `entity:"MCP 服务秘密绑定"`、`id`（服务 id）、`slot_key`、`reason`、`your_version`、`latest_binding_version`、`updated_at_ms`。`your_version` 对 `set` 为 `null`，对替换/撤销为请求期望版本；无当前有效绑定时 `latest_binding_version=null`、`updated_at_ms=0`。

| `reason` | 触发 | 语义 |
|---|---|---|
| `already_set` | `set` 命中有效绑定 | 必须显式 `replace`，不静默覆盖 |
| `not_set` | `replace`/`revoke` 命中未设置或已撤销槽位 | 不可替换/重复撤销；重新设置用 `set` |
| `version_mismatch` | 有效绑定的 `version` 与 `expected_binding_version` 不同 | 他人已替换/撤销，或请求版本陈旧；不覆盖 |
| `stale_binding` | 锁后重读发现有效绑定来源坐标或声明与当前草稿不符 | 失败关闭，不替换；可显式撤销 |

4. 草稿保存与绑定写入在同一草稿行上串行：若草稿 PATCH 先推进版本，绑定请求的条件 UPDATE 命中 0 行并回滚，重新读取最新版本返回草稿 409；若绑定先取得锁，PATCH 的版本 CAS 等待后按新提交状态判定。任一校验或冲突均在任何绑定修改/审计前失败，整批原子。SQLite 临时库验证串行状态转换；真实 PostgreSQL 并发锁行为未在本票自动化中实跑。
5. **启用栅栏（ticket 05 修复）**：启用方在解析秘密前记录 `binding_revision` 与当前快照全部槽位密文/版本元数据摘要，在调用运行时前再核对并原子持久操作意图（含 `lifecycle_token` 与同一 `runtime_generation`）。若 replace/revoke 在准备期间先提交（包括 `pending_recycle` 期间的合法写入），它递增 `binding_revision`；启用最终单条 CAS `WHERE id, version, binding_revision, cleanup_state=pending_recycle, lifecycle_token=本方, runtime_generation=本方` 命中 0 行，事务回滚，仅本方令牌持有者以代际令牌作用域回收本次准备实例，服务保持停用且不 usable，运行时不留被撤销/旧秘密。若启用先持久成功，`version` 推进且为 `enabled`；后续绑定写的条件 UPDATE 因版本不符命中 0 行（重新读取后 `service_enabled` 拒绝），不会改动已交付秘密。最终 CAS 另核对槽位元数据摘要，防绕过 epoch 的直接槽位变化。

## 4. 数据模型与迁移

表 `mcp_secret_bindings`，SQLAlchemy `McpSecretBindingORM`，列定义详见 `docs/DATA-MODEL.md`：

- `id String(64) PK`（`mcps_` + 前缀随机 id），`service_id String(64)`，`service_version Integer`，`slot_key String(128)`，`source_id String(128)`，`source_version String(128)`，`ciphertext Text`，`crypto_version String(32)="v1"`，`version Integer=1`，`version_id String(128)`，`revoked_at_ms BigInteger NULL`，`created_by/updated_by String(128)`，`created_at_ms/updated_at_ms BigInteger`。
- 唯一约束 `uq_mcp_secret_bindings_service_version_slot(service_id, service_version, slot_key)`。
- 复合外键 `fk_mcp_secret_bindings_snapshot(service_id, service_version) -> mcp_service_versions(service_id, version) ON DELETE CASCADE`；删除服务/快照清理绑定（含墓碑）。
- 索引 `ix_mcp_secret_bindings_service_id(service_id)`。
- 无明文字段、可逆掩码、前缀/后缀提示、命令、参数或环境变量列；`source_id` 是外部批准来源坐标快照，不是本库外键行。

迁移链：`0020 -> 0021`（revision `0021`，down `0020`）。升级只新增表/索引；降级先删本表索引再删表，不触碰既有表、角色、设置或旧 MCP 墓碑。`downgrade 0021 -> upgrade 0021` 可用。表已存在时升级幂等以兼容旧版本重放测试；不修改 `0001..0020`。

## 5. 密码学与安全不变量

- **算法**：AES-256-GCM。`AesGcmBox` 以 UTF-8 `master_key + ":" + ENCRYPTION_KEY_LABEL` 的 SHA-256 为 32 字节 AES 密钥，其中 `master_key = settings.secret_key`、`ENCRYPTION_KEY_LABEL="mcp-secret-binding:v1"`。加密每次取 12 字节随机 nonce；`ciphertext` 列为 standard-base64url(nonce || 认证密文与 GCM tag)。`AesGcmBox` 的 AAD 可选参数不改变未传 AAD 的既有连接密钥/OIDC 调用行为。
- **域隔离**：MCP 绑定密钥不是 `secret_key` 裸值、不是 `oidc:v1`、不是连接密钥的 Fernet 密钥。用裸 `AesGcmBox("test-secret")`、OIDC 域、或未携带正确 AAD 的盒解密绑定密文必须失败。
- **AAD 规范 JSON**（`ensure_ascii=False`、`separators=(",",":")`、UTF-8 字节数组顺序固定）：

  `["mcp-secret-binding", "v1", binding_id, binding_version, service_id, slot_key, source_id, source_version, version_id]`

  `binding_version` 为整数；其余为字符串。AAD 绑定不可变行上下文、来源坐标与版本标识，不含明文、时间或可变的草稿快照指针 `service_version`（因此同来源草稿 PATCH 可原样携带密文）。
- **不可逆版本标识**（`version_id`）：`"v1_" + HMAC-SHA256(key, message).hexdigest()`，共 67 字符，正则 `^v1_[0-9a-f]{64}$`。HMAC 密钥为 UTF-8 `master_key + ":mcp-secret-version-id:v1"` 的 SHA-256 摘要；消息为规范 JSON：

  `["mcp-secret-version", "v1", binding_id, binding_version, service_id, slot_key, source_id, source_version, plaintext]`

  `version_id` 是完整强度的带密钥不可逆标签，不是短哈希指纹、掩码、明文的可离线验证口令。消息包含绑定版本与随机绑定 id，所以同一明文每次替换也产生不同标签；不同服务、槽位、来源或主密钥产生不同标签。它只在有效绑定的响应/审计元数据中出现，撤销后清空。
- **密封顺序**：先由上述输入计算 `version_id`，再以包含该 `version_id` 的 AAD 加密明文。**打开顺序**：检查行有效、密文/标识非空且 `crypto_version=="v1"`；构造同一域密钥/AAD 解密；用解出的明文与数据库当前不可变元数据重算完整 `version_id`；以 `hmac.compare_digest` 比较。缺少/错主密钥、篡改密文/tag/nonce、篡改 `version_id`/绑定版本/服务/槽位/来源坐标、把一个槽位或服务的密文/整行移植到另一个上下文、把标签换为另一版本/其它槽位/其它服务、尝试换回旧版本，都必须失败关闭。
- **失败形状**：解密/标签错误只抛 `AppError(ErrorCode.CRYPTO_FAILED, 通用中文消息)`，不回传明文、密文、token、底层 cryptography 异常或密钥信息；不记录秘密到日志/审计/响应。
- **墓碑不变量**：`revoke` 令 `ciphertext=""`、`version_id=""`、`revoked_at_ms=stamp`，`version` 保持最后有效值，更新 `updated_by/updated_at_ms`。之后 `set` 复用同一行，`version = old_floor + 1`，清空 `revoked_at_ms`，重写密文/标签/来源坐标与时间，`created_by/created_at_ms` 为重新设置操作者/时间。旧 `expected_binding_version` 的替换/撤销无法命中重新设置的绑定。墓碑不保留旧密文或可恢复材料。

## 6. 与草稿快照、来源切换的关系

- `mcp_secret_bindings.service_version` 指向草稿快照 `mcp_service_versions.version`，不是运行时发布版本。
- `PATCH /api/v1/mcp/admin/services/{id}` 成功且 `source_id`、`source_version` **均未变化**时（名称、说明、非敏感参数、重新保存相同来源等），在插入新快照并 flush 后用同一事务将全部绑定行（有效与墓碑）的 `service_version` 重指向新版本；绑定 `version`、`version_id`、`ciphertext`、来源坐标、时间与操作者保持不变。草稿 `version` 正常加一，响应投影新快照的脱敏元数据。
- 来源或来源版本**任一变化**时不携带，并在同一个草稿 PATCH 事务里立即报废**该服务所有快照**中的旧凭据（最终产品决定 2026-12-30 / AD-02，含复核后的存量孤儿收口）：`update_draft` 在版本 CAS 和旧快照校验之后，对该 `service_id` 所有 `revoked_at_ms IS NULL` 的绑定（不局限 `previous_version`；包括被跳过旧快照上仍有效的历史孤儿，即使当前快照为空）调用 `tombstone_service_bindings`，逐行清空 `ciphertext`/`version_id`、写 `revoked_at_ms=stamp`、`updated_by=actor` 与 `updated_at_ms=stamp`。`version` 按既有墓碑规则保持最后有效值作为下限，不另造新版本号；原 `service_version` 外键、槽位键、原来源坐标、版本下限及创建者/时间元数据保留，已撤销墓碑不重复处理，也不移动到新快照。每个被撤销的绑定行在同一事务追加一条 `revoke_secret` 审计，`detail` 含 `operation:"revoke"`、`reason:"source_changed"`、原 `binding_version` 与完整不可逆 `version_id`，并保留原快照/来源/槽位定位 `service_version`、`source_id`、`source_version`、`slot_key`（以及时间、成功结果），绝不含明文或密文。若本次 PATCH 实际撤销至少一行（不论涉及几个旧快照或槽位），`mcp_services.binding_revision` 在同一事务按 SQL 表达式只加一；没有有效绑定可撤销时不变。草稿 `version` 照常加一。任何校验失败、版本冲突、非法请求、审计/数据库异常均整笔回滚，旧密文、绑定版本、草稿版本、栅栏与审计都不半写。
- **存量迁移清理（迁移 0024 同一未合并 revision 内）**：升级在加命名 CHECK 前，对 `mcp_secret_bindings b JOIN mcp_services s` 中 `b.revoked_at_ms IS NULL AND b.service_version <> s.version` 的所有旧快照有效孤儿执行一次性数据清理；当前快照（`b.service_version = s.version`）的有效绑定和任何已撤销墓碑绝不改动。每个孤儿清空 `ciphertext`/`version_id`、写 `revoked_at_ms`/`updated_at_ms` 为迁移执行的系统毫秒时刻、`updated_by="system:migration:0024"`，保留槽位、原快照/来源坐标、`version` 下限、`created_by/created_at_ms` 与 `crypto_version`。每行写一条确定性 id 的 `revoke_secret` 系统审计：actor 同上、`entity_type="mcp_service"`、`entity_id=service_id`、`created_at_ms=stamp`，detail 含原 `service_version`/`current_service_version`/`source_id`/`source_version`/`slot_key`/`binding_version`/原 `version_id`，以及 `operation:"revoke"`、`reason:"legacy_orphan_cleanup"`、`migration:"0024_mcp_integrity_checks"`、`updated_at_ms`，不含明文/密文。每个实际清理了至少一行的服务在同一事务只将 `binding_revision` 加一（同服务多旧快照多槽仍只一次），其他字段不变。清理、审计与栅栏更新先于 CHECK；异常整笔回滚。降级 0024 只移除命名 CHECK，不恢复已擦除密文/标签、不回退栅栏或删除审计；再次升级不会重复清理/加栅栏/写审计。
- 新当前快照没有任何旧绑定；当前管理投影只列有效行，所以不显示旧槽位的墓碑元数据。旧行已经是不可解密的墓碑，当前及其他快照的解析器都永不读取它们。之后把来源坐标切回原来源仍形成全新的当前快照、无任何有效绑定：旧墓碑不会重新携带或恢复，`replace`/`revoke` 对旧绑定版本返回 `409 not_set`，必须重新 `set` 输入凭据；新设置只在当前快照创建新行/新标识并从绑定版本 1 开始，旧墓碑保持原样。显式撤销后在同一来源快照重设仍按第 5 节复用该快照墓碑并递增版本；删除确认仍物理清除全部快照与绑定（含所有历史墓碑）。
- 仅改名/参数等保存不会重置绑定版本；绑定写入也不会产生草稿快照或改变草稿版本。`binding_version` 与草稿 `version` 是两套独立乐观锁。
- ticket 05 的每次持久生命周期变更（启用成功、停用两阶段、清理确认）也推进草稿 `version` 并追加新快照，在插入新快照并 flush 后用 `carry_forward_bindings` 将全部绑定行（含墓碑）重指向新快照；因此内部解析始终读取当前快照。删除请求先撤销全部有效绑定（写 `revoked_at_ms`、清空密文/版本标识并各写 `revoke_secret` 审计），保留墓碑直至运行时确认零活动实例后显式删除全部绑定、快照与主记录。
- ticket 07 的受众修改（`PUT /api/v1/mcp/admin/services/{id}/audience` 已实现，见 `docs/contracts/mcp-audience.md`）是单服务版本化管理写入：推进草稿 `version` 并追加带审计的新快照，在 flush 后同样用 `carry_forward_bindings` 把全部绑定行（含墓碑）重指向新快照；绑定内容、`version`、`version_id`、密文、`binding_revision` 与来源坐标完全不变。它不调用 `ensure_instance`/`recycle_instance`、不触发实例准备或回收、不重新解析或注入秘密、不推进 `runtime_config_revision`；仅投影响应所需的只读 `observe_service` 观察。已启用就绪服务的实例、绑定与秘密交付保持不变。来源切换规则（任一来源坐标变化不携带绑定）仍适用于草稿 PATCH，不适用于只改受众的 PUT。

## 7. 审计、回执与日志脱敏

成功的每个动作写一条审计：`entity_type="mcp_service"`、`entity_id=service_id`、`actor=当前登录用户名`、分类 `mcp`；动作与中文显示为：

| 动作 | 存储 `action` | 中文标签 | `detail_json` |
|---|---|---|---|
| 设置 | `set_secret` | 设置服务秘密 | `{result:"success", slot_key, operation:"set", binding_version, version_id, updated_at_ms}` |
| 替换 | `replace_secret` | 替换服务秘密 | 同上，`operation:"replace"`，新版本与新标签 |
| 撤销（显式） | `revoke_secret` | 撤销服务秘密 | 同上，`operation:"revoke"`，记录被撤销的原绑定版本与原完整标签 |
| 撤销（来源切换） | `revoke_secret` | 撤销服务秘密 | 同显式撤销字段，另含 `reason:"source_changed"`、原 `service_version`/`source_id`/`source_version`；每个被报废的有效绑定行一条（跨全部快照），操作者为执行 PATCH 的管理员 |
| 撤销（存量孤儿迁移） | `revoke_secret` | 撤销服务秘密 | 同显式撤销基础字段，另含 `reason:"legacy_orphan_cleanup"`、`migration:"0024_mcp_integrity_checks"`、原 `service_version`/`current_service_version`/`source_id`/`source_version`；actor 为 `system:migration:0024` |

显式设置/替换/撤销的 detail 恰含上述基础非敏感字段；来源切换触发的撤销额外含非敏感 `reason` 与原快照/来源定位；迁移清理额外含 reason/migration/原与当前快照定位。均不含任何明文、密文、nonce、可逆掩码、前缀或请求体。原 `version_id` 是完整带密钥标签，可留在撤销审计作为“撤销了哪一版”的事实，但数据库有效列与旧密文已清空。审计沿用成功事实约定，422/409/未授权请求不新增审计。应用日志（含 httpx 请求日志、异常日志）与通知不回显请求体或值；测试以唯一合成标记扫描绑定表所有列、全部草稿/列表/写入响应、审计列表与明细、日志捕获，标记只能出现在有效密文内部而不可读，不以任何明文形式出现在这些位置。设置/替换/撤销的 UI 成功 toast 只提示动作完成，不重复显示秘密；错误仅显示安全消息与字段原因。

## 8. 给 ticket 05 的交接契约（已由 ticket 05 消费）

**唯一入口**（内部 Python 函数，不是 HTTP，不得导出到前端/OpenAPI）：

```python
from l05_service.mcp_secrets import resolve_service_secrets

values: dict[str, str] = resolve_service_secrets(
    session,
    service_id=target_service_id,
    approved_source=currently_observed_approved_source,
    # master_key 默认使用 settings.secret_key，仅测试/密钥轮换注入
)
```

调用前置条件与返回值：

1. `approved_source` 必须是受控运行时当前批准目录观察到的 `McpApprovedSource`；ticket 05 自己重新验证运行时能力/可用性、来源 `availability` 与草稿当前坐标。解析器会再次核对 `approved_source.source_id == service.source_id` 且 `approved_source.version == service.source_version`，不一致抛安全 `409 CONFLICT`；服务不存在抛安全 `404 NOT_FOUND`。
2. 解析器只读目标服务 `mcp_services.version` 所指数值对应的当前草稿快照绑定行，只考虑 `revoked_at_ms IS NULL` 且 `slot_key` 在该 `approved_source.secret_slots` 声明集合中的行；还要求绑定自身来源坐标与批准来源一致。未声明槽位（例如旧模板遗留）永不返回；墓碑永不返回；其它服务、其它快照以及来源切换后留在旧快照的已撤销行永不返回。
3. 返回 `{slot_key: plaintext}`，只含有效且声明的绑定；无任何有效绑定时返回 `{}`。可选槽位缺失不报错；**解析器不会自动验证模板 `required` 槽位是否齐全、草稿是否启用/可启用、运行时是否可用或服务是否可回收**。ticket 05 的启用/准备流程必须在调用前自行检查草稿状态机与必填槽位完整性（例如用 `binding_metadata(session, service_id, draft_version)` 的键集合与 `approved_source.secret_slots` 对照），缺少必需槽位时拒绝启用，不得把 `{}` 或缺少可选槽位误判为可运行。
4. 解密/认证/完整标签校验失败抛安全 `AppError(CRYPTO_FAILED)`；ticket 05 必须失败关闭，不启用/不注入/不回退裸跑，不捕获后输出原异常、密文或值。证据/回执/审计/日志只可包含槽位键、绑定版本/标签、布尔就绪状态或安全错误码，绝不包含返回字典的原值。
5. 返回值只可用于受控运行时执行边界所需的短期内存注入/凭据交付；不得写入配置修订、数据库明文列、基座网关 IR/渲染配置、审计、通知、错误或前端状态。传输到真实运行时的适配器与注入机制由 ticket 05 独立安全设计，本票未实现。
6. ticket 05 不得直接读取 `ciphertext` 自解密、不得绕过来源坐标校验、不得把 `resolve_service_secrets` 加到任何 router、不得给管理页增加解密/回显；若需要回收/删除绑定，新生命周期服务应显式处理墓碑/审计或依赖服务删除级联，不能恢复已撤销材料。
7. 来源切换后当前快照无绑定，该服务所有旧快照（含跳过版本的历史孤儿）的仍有效行已在同一 PATCH 事务墓碑撤销（密文/标签列清空），升级前存量孤儿由迁移 0024 同样清除，且永不解析；切回旧来源仍须重新输入；revoke-only 在运行时未配置/不可用时仍允许管理员先撤销，清空后返回字典不含该键。主密钥轮换/丢失时旧密文不可解密，生命周期须失败关闭并提示管理员显式替换或撤销，不尝试降级。

## 9. 前端只写交互契约

- `/mcp-services` 仅 `mcp:manage`；非管理员无管理查询、无秘密面板/密码输入。草稿卡片由 `McpSecretPanel` 连接容器呈现，纯展示 `McpSecretPanelView` 用于真实 SSR 自动证据。
- 槽位视图按当前批准来源 `secret_slots[]` 顺序合并草稿 `secret_bindings[]`，已保存但当前模板未声明的槽位追加显示；没有模板声明时不生成任意新槽位或环境变量输入。
- 每槽位显示「未设置」或「已设置」文字徽章；已设置仅显示绑定版本 `vN`、完整不可逆 `version_id`（等宽可断行）与格式化更新时间，不显示任何旧原值。密码输入使用 `PasswordInput`（`type=password`，可显隐本次输入）、`Field`/`FieldLabel`/`FieldDescription`/`FieldError` 原语，初值空、从不从服务端/标签回填、`autocomplete="new-password"`、关闭拼写检查；仅保留管理员本次尚未提交的临时输入。
- 空白输入（空串/纯空白）永不提交 `set`/`replace`，对应按钮禁用，不将空白当作清空或撤销。未设置槽位只提供「设置绑定」；已设置且模板已声明提供「替换绑定」与独立「撤销绑定」；替换/撤销打开 `ConfirmDialog` 破坏性确认，说明旧凭据立即失效/不可恢复，确认才发送携带当前草稿版本、当前绑定版本的单动作请求。已设置但模板暂不可观测或未声明的槽位隐藏替换与输入禁用，仍可显式撤销。
- 成功后以服务端返回的脱敏草稿更新查询缓存（并失效/重取列表），清空仅该槽位临时输入并 toast；失败时保留本次已输入的新值（不保留旧值）、显示安全标题/原因、映射到槽位的 `FieldError` 或通用告警，并提供重新加载最新目录/草稿入口。替换、撤销与错误界面都不得输出旧凭据或回填任意存储材料。
- 草稿编辑表单仍只声明模板槽位；秘密值只能在草稿保存后于服务卡片单独写入。ticket 05 在同一卡片增加生命周期面板与启停/清理/删除操作（见 `docs/contracts/mcp-service-lifecycle.md`）；服务已启用或等待删除清理时秘密面板与编辑按钮锁定并显示原因，待清理（停用后）仍可显式撤销或重设。管理页仍不提供秘密明文读取/解密/回显或工具调用/消费授权入口。

## 10. 本票验证锚点与未验证边界

- `api/tests/integration/test_mcp_secret_migration.py`：0020 到 0021 新表列/唯一/复合外键级联/索引、禁止列不存在、既有表与角色不变、降级只删新表并可重新升级。
- `api/tests/integration/test_mcp_secret_bindings.py`：HTTP 写只读、密文非明文与域隔离/AAD 篡改失败、脱敏元数据、审计/日志/设置隔离、RBAC 全矩阵、未配置运行时设/替拒绝但撤销可用、显式 set 不覆盖、替换版本保护与只改目标/同明文新标签、撤销清材料与墓碑下限/陈旧版本拒绝/重新设置延续版本、级联清理、非法值与类型/版本不回显不改状态不审计、多槽位校验与 409 原子性、同来源草稿 PATCH 携带与换来源不携带、内部解析来源/槽位范围与密文/标签/上下文/密钥失败关闭。
- 相邻回归：`test_mcp_admin_sources_drafts.py`、`test_mcp_draft_migration.py`、`test_mcp_runtime_port.py`、审计中文可读性与分类门禁、`tests/schema_gates.py`、`scripts/gen_ts.py --check`、import lint、前端类型/lint/SSR/纯函数与静态界面门禁。实际执行结果与红绿记录以 ticket 04 报告为准。
- **未验证/不在本票范围**：真实 PostgreSQL 运行与并发压测；真实受控运行时适配器、主密钥托管/轮换操作流程；启用、回收、注入与 `mcp:use` 消费面；真实浏览器点击、键盘焦点循环、axe 与四数据量验收。自动证据是临时 SQLite 的 HTTP/服务集成测试与 React SSR/纯函数测试，不把设计契约当成运行能力已交付。

## 11. ticket 05 生命周期衔接（已交付）

- 启用编排在完成版本/状态/来源/参数/必需绑定校验后，调用内部 `resolve_service_secrets` 仅解析目标服务当前快照与当前批准来源声明的有效槽位；解密/认证失败失败关闭，不调用运行时、不输出原值或底层异常。返回值仅放入 `McpInstanceSpec.secret_values`（`repr=False`）交给受控运行时；不在任何响应、回执、观察、审计或日志中出现。`McpInstanceSpec.ownership_token` 是本代际随机 256 位令牌（不是秘密）；运行时必须原子拒绝已退役/被取代代际的准备，确保撤销/轮换后迟到的旧准备也不能创建持有旧秘密的可见实例。
- 生命周期成功启用、停用阶段、清理确认均推进草稿版本并携带绑定行到新快照；因此绑定解析始终指向当前快照。删除请求先持久化 `pending_delete` 并撤销全部有效绑定（清空密文与版本标识、写 `revoke_secret` 审计），确认回收后才物理删除绑定/快照/主记录。
- 编辑与绑定写路由在已启用时返回 409 `service_enabled`，在待删除时返回 409 `pending_delete`；已停用待清理时允许绑定写/撤销但不允许启用。秘密面板视图相同步显示锁定原因并禁用输入与按钮。
- 栅栏与实例身份（ticket 05 修复）：`binding_revision` 是服务器内部非敏感列，不进入绑定响应；替换/撤销并发先提交时启用必败并清理本次实例，成功启用后的绑定写拒绝。就绪投影还要求报告的 `instance_id` 与已持久化且本轮已验证的 `runtime_instance_ref` 精确一致，实例或工具名/实例 ID/指纹含尾部换行等非全串合法字符时整份拒绝。`runtime_generation` 是服务器内部非敏感运行时代际所有权，确认回收并完成本地收尾后才清空；秘密绑定响应/草稿接口不暴露它。
- 完整状态机、API、观察/指纹边界、审计与给 ticket 06 的谓词见 `docs/contracts/mcp-service-lifecycle.md`。
