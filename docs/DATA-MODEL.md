# 数据模型

本文件是 Slipstream 用户平台数据库的现行表结构说明，**改表结构的唯一入口**。
迁移由 Alembic 管理，基线是 `api/alembic/versions/0001_baseline.py`；表结构变更只能新增版本，不改历史版本。

- 迁移测试断言 `head_revision()`，不写死当前编号；`api/tests/schema_gates.py` 的 migration-pins 闸会扫出来。
- 测试只升到旧版本时不要用 ORM 写行（ORM 行带全部当前列）：用原生 SQL / Core insert，或先升到 head。
- 新增迁移时同步更新本文件的表清单；table-list 闸会比对。

- 金额与单价：整数微单位（`_micro`，1 美元 = 1,000,000）。
- 倍率：整数万分比（`markup_bp`，12000 = 1.2 倍）。
- 时间：毫秒时间戳，列名以 `_ms` 结尾。
- 可编辑行带 `version` + `updated_at_ms`（`settings` 用四段版本号）。
- 只有 `alembic_version` 是 Alembic 自带的表，不算业务表。

## 表清单

| 组 | 表 |
|---|---|
| 配置（16） | `upstreams`、`upstream_models`、`public_models`、`model_targets`、`availability_rules`、`users`、`api_keys`、`admin_roles`、`settings`、`oidc_config`、`oidc_identities`、`mcp_services`、`mcp_service_versions`、`mcp_secret_bindings`、`mcp_audience_roles`、`mcp_audience_users` |
| 运行（8） | `gateway_usage_events`、`usage_event_payloads`、`request_attempts`、`ledger_entries`、`admin_sessions`、`jobs`、`idempotency_keys`、`oidc_flow_states` |
| 记录（2） | `config_revisions`、`audit_logs` |

## 配置

### `upstreams` 上游接入点

| 列 | 说明 |
|---|---|
| `id` | 主键 |
| `name` | 上游标志，唯一；默认由接口地址生成，可手改 |
| `alias`、`base_url`、`api_style` | 展示名、接口地址、接口风格（openai_chat / anthropic_messages 等） |
| `transforms_json` | 请求改写配置（JSON 文本） |
| `max_buffer_bytes`、`enabled` | 缓冲上限（字节）、是否启用 |
| `keys_json` | 密钥列表，最多 20 把：每把含 id、标签、密文、末几位、创建时间、最近测试结果与时间 |
| `last_probe_json` | 最近一次探测：连通/发现、状态码、耗时、逐步明细、发现的模型、时间 |
| `version`、`updated_at_ms`、`created_at_ms` | 版本号、修改时间、创建时间 |

- 约束：`name` 唯一。
- 版本号只随配置编辑（含密钥增删改）递增；密钥测试结果与探测记录是机器写入：只改 `keys_json`/`last_probe_json` 与 `updated_at_ms`，不动 `version`（spec 106）。
- 写：`l05_service/crud.py`、`l05_service/upstream_ops.py`（密钥/探测）、`l06_api/routers_upstreams.py`。
- 读：`l05_service/rendering.py`、`l05_service/usage_ingest.py`、模型管理与日志/报表。
- 删除：级联删除其 `upstream_models` 与 `availability_rules`。密钥与探测随行删除。

### `upstream_models` 上游模型

| 列 | 说明 |
|---|---|
| `id` | 主键 |
| `upstream_id` | 所属上游，外键，级联删 |
| `name`、`model_type` | 上游模型名、类型（chat/embedding/…） |
| `model_type_source`、`params_source` | 类型来源、参数来源（default/upstream/manual/models.dev） |
| `modelsdev_provider`、`modelsdev_model` | 手动绑定的 models.dev 快照条目（W11，ADR-051）；空串 = 未绑定、按模型名匹配。绑定后单条/批量/每日兑入优先用该条目，快照里找不到时返回 `binding-missing` |
| `parameters_json` | 能力与参数块 |
| `enabled` | 是否启用 |
| `cost_input_per_1m_micro`、`cost_output_per_1m_micro` | 输入/输出进价，可空；空表示未定价 |
| `cache_read_per_1m_micro`、`cache_write_per_1m_micro` | 缓存读/写进价，可空；对应缓存词元 > 0 且为 `NULL` 时成本未定价（不扣款），显式 `0` 是已定价免费 |
| `markup_bp` | 倍率（万分比），默认 12000 |
| `version`、`updated_at_ms`、`created_at_ms` | 版本号、修改时间、创建时间 |

- 约束：`(upstream_id, name)` 唯一。
- 写：`l05_service/crud.py`、`l05_service/models_dev.py`（采用）、`l06_api/routers_models.py`。
- 读：`l05_service/rendering.py`、`l05_service/usage_ingest.py`（计费）、`l05_service/pricing.py`、报表/日志。
- 删除：请求里删配置行（成员、规则），用量事件（及附件、尝试链）由后台任务分批清理（W6 票 70 / ADR-033：级联 10 万行约 10 秒，超过请求预算）。

### `public_models` 公开模型

| 列 | 说明 |
|---|---|
| `id` | 主键 |
| `name` | 对外模型名，唯一 |
| `routing_mode` | failover / weighted / conditional |
| `note`、`enabled`、`auto_generated` | 说明、是否启用、是否由上游模型自动暴露生成 |
| `auto_source_upstream_model_id` | 审计 A14 稳定归属：可空外键 → `upstream_models.id`（`ON DELETE SET NULL`，带索引），仅“仍受管的直连自动别名”非空，原上游模型改名/换前缀仍指向同一行 |
| `version`、`updated_at_ms`、`created_at_ms` | 版本号、修改时间、创建时间 |

- 自动别名归属（审计 A14 / A16 / 迁移 0016）：只有 `auto_generated=true`、`auto_source_upstream_model_id` 指向该模型、`name` 等于当前 `<上游名>/<模型名>` 且 `model_targets` 恰好一个成员指向它，才算可自动同步的直连别名。上游或上游模型改名时按归属键在同一事务迁移全部受管别名并递增各自 `version`；目标规范名被占则拒绝改名并整体回滚，不写兼容双名。手工改名、替换成员或改成多成员组合后清空归属键（`auto_generated` 保留作来源标记）成为 custom，之后改名/启停连带/删除同步均不触碰。删除上游模型/上游只清理受管直连行，custom/手建引用照旧 409。上游模型单条/批量启停连带修改受管直连 `enabled` 时同事务原子递增公开模型 `version`；无实际状态变化（如手动关闭的行不随上游开关恢复）不递增版本。
- 0016 回填保守：只对升级前 `auto_generated=true`、当前名字正好等于其上游名/模型名且恰有一个成员指向现存上游模型的旧行回填归属键；已改名、多成员、空成员、历史改名遗留的旧名行保持 `NULL`（视作 custom/人工管理），不猜测原归属，升级后不自动迁移或追加目标。降级仅删列/索引/约束，不回写或删除公开模型行。
- 写：`l05_service/crud.py`、`l05_service/auto_public.py`（自动暴露/回收）、`l06_api/routers_models.py`。
- 读：`l05_service/rendering.py`、报表、日志、`l05_service/auto_public.py`。
- 删除：请求里删配置行（成员、规则），用量事件（及附件、尝试链）由后台任务分批清理（W6 票 70 / ADR-033）。

### `model_targets` 公开模型成员

| 列 | 说明 |
|---|---|
| `id` | 主键 |
| `public_model_id`、`upstream_model_id` | 所属公开模型、目标上游模型，外键，级联删 |
| `priority`、`weight`、`when_expr`、`enabled` | 优先级、同层权重、条件表达式、是否启用 |
| `created_at_ms` | 创建时间 |

- 约束：`(public_model_id, upstream_model_id, when_expr)` 唯一，保证同一公开模型下同一目标同一条件不重复；conditional 允许同一目标不同条件。
- 版本号跟公开模型走，不单独加：成员增删改都会递增所属公开模型的 `version`。
- 写/读：同公开模型；规则表通过 `model_target_id` 引用。

### `availability_rules` 可用性规则

| 列 | 说明 |
|---|---|
| `id` | 主键 |
| `kind` | 封禁 / 冷却 |
| `upstream_id`、`upstream_model_id`、`public_model_id`、`model_target_id` | 四个可空外键，恰好一列有值；均级联删 |
| `recurrence`、`expires_at_ms`、`schedule_json` | 重复方式、到期时间、时间段 |
| `skip_until_ms`、`skip_set_at_ms` | 本窗口跳到何时、跳过设置时间 |
| `note` | 备注 |
| `version`、`updated_at_ms`、`created_at_ms` | 版本号、修改时间、创建时间 |

- 约束：`ck_availability_rules_exactly_one_owner`（四列恰一有值）。
- 求值写回 `skip_until_ms`（跳过当前窗口）属机器写入，不改 `version`；人工 PATCH 才递增。
- 写：`l05_service/availability.py`、`l06_api/routers_models.py`。
- 读：`l05_service/availability.py`（评估/渲染）、模型列表。

### `users` 用户（顾客与后台账号同一行）

| 列 | 说明 |
|---|---|
| `id` | 主键 |
| `name`、`username`、`password_hash` | 显示名、登录名（唯一，可空）、口令哈希 |
| `balance_micro` | 单一 USD 记账余额（审计 A07）：只支持 USD 预付；人工入账/直接服务仅接受精确 USD，扣费与停用线按 USD micro；历史非 USD 流水只读保留不改写 |
| `role` | 角色标识，可空，外键 `admin_roles.key`；有用户在用时禁止删角色 |
| `parent_user_id` | 上级用户，自引用外键；有下级时禁止删 |
| `status` | active / disabled / deleted（软删）等；非 active 用户的所有连接密钥不进入基座网关渲染，停用/软删同事务撤销其会话（ADR-076） |
| `preferences_json` | 个人设置（主题；票 63 起通知/简介已删除） |
| `version`、`created_at_ms`、`updated_at_ms` | 版本号、创建时间、修改时间 |

- 写：`l05_service/user_tree.py`、`l05_service/auth.py`、`l05_service/balances.py`、`l06_api/routers_auth.py`。
- 读：认证/权限、账单、报表、日志身份。
- 余额扣减不改 `version`，避免流量导致并发冲突。
- 资金写入边界（审计 A07）：`balances.record_topup`/`record_adjust`/`deduct_for_charge` 与 `_apply_delta`、`crud.create_user(currency=...)` 仅接受精确 `USD`；HTTP schema 同口径并拒绝 `usd`/空白变体，详见账务契约 §5.7-5.9。
- 基座网关权益：仅 `api_keys.status=active`、所属 `users.status=active` 且 `balance_micro` 高于停用线（>10,000 micro，含线即停用）才渲染进 `GatewayIR.api_keys`；`role`/`parent_user_id` 不参与。用户停用/软删不改写密钥行 `status`，重新启用且余额可用时恢复其 active 密钥（ADR-076）。

### `api_keys` 连接密钥

| 列 | 说明 |
|---|---|
| `id` | 主键 |
| `user_id` | 所属用户，外键，级联删 |
| `name` | 密钥名，同一用户下**非 deleted 行**唯一（部分唯一索引 `uq_api_keys_user_name`，`WHERE status != 'deleted'`；迁移 0015）；墓碑保留原名，重签可复用同名 |
| `prefix`、`key_suffix`、`key_enc` | 前缀、末几位、密文；软删时 `key_enc` 置空，仅保留展示元数据 |
| `key_hash` | 哈希，唯一；软删墓碑写成 `deleted:<id>` 占位，原凭据材料不可恢复 |
| `status`、`last_used_at_ms` | 状态取 `active`、`disabled`、`deleted`（软删墓碑）、最近使用时间 |
| `version`、`updated_at_ms`、`created_at_ms` | 版本号、修改时间、创建时间 |

- 写：`l05_service/client_keys.py`、`l06_api/routers_apikeys.py`。
- 读：认证、渲染、报表、日志身份。API 删除为软删：保留 `id`/`user_id`/`name` 墓碑供迟到用量归属与历史日志，只有非 deleted 行参与渲染、列表/筛选统计、用户 `key_count`、50 把配额与默认序号；deleted 行对单条查询及所有后续写操作按不存在 404。仅数据库层物理删除时用量事件的 `api_key_id` 才由外键置空。
- `last_used_at_ms` 由流量回填（机器写入），不改 `version`；命名/启停/重置等人工写递增。
- 基座网关权益与用户生命周期同源：渲染只收 active key 且所属用户 active、余额高于停用线；用户 disabled/deleted 后即使 key 自身仍为 active 也不下发其 `keyHash`，重新启用且余额高于线后自动恢复（ADR-076）。

### `admin_roles` 后台角色

| 列 | 说明 |
|---|---|
| `id` | 主键 |
| `key` | 角色标识，唯一 |
| `name` | 角色名，唯一 |
| `description` | 说明 |
| `builtin`、`all_permissions` | 是否内置、是否拥有全部权限 |
| `permissions_json` | 权限键清单 |
| `version`、`created_at_ms`、`updated_at_ms` | 版本号、创建时间、修改时间 |

- 写：`l05_service/roles.py`、`l06_api/routers_roles.py`。
- 读：认证/权限解析。

### `settings` 设置（只有一行，`id=1`）

| 列 | 说明 |
|---|---|
| `id` | 固定 1 |
| `report_currency`、`timezone` | 报表币种（默认 USD）、展示时区 |
| `log_retention_days`、`audit_retention_days` | 请求日志保留天数、审计保留天数 |
| `payload_logging` | `metadata` 或 `full`：是否记录原始正文 |
| `gateway_base_url` | 公网连接地址；空表示用浏览器地址 + 3600 |
| `gateway_internal_url` | 平台内部调用（模型测试/模型试验/上游模型测试）拨的网关内网接入基址；空 = 公开地址 → 部署 `SLIPSTREAM_DATA_PLANE_BASE_URL` → 本机适配器端口 |
| `gateway_admin_url` | 平台探活与下发确认拨的网关管理接口基址；空 = 部署 `SLIPSTREAM_AG_ADMIN_URL` → 具体可拨号绑定地址 → 本机 `127.0.0.1:15000`；永不回退公开接入地址 |
| `revision_keep_full` | 配置版本保留完整内容的上限，默认 200 |
| `fx_mode`、`fx_api_url`、`fx_extract_mode`、`fx_rules_json` | 汇率来源（`manual` 手动填写 / `api` 接口自动获取）、接口地址、取值方式（`field` 字段路径 / `regex` 正则）、每币种一条取值规则（最长 200 字符，正则不接受嵌套量词） |
| `fx_rates_json` | 各币种当前汇率、时间、来源。汇率一律按**对美元（记账基准）**记：`rate_micro` = 1 单位该币种折合多少 micro-USD，美元本身恒为 1000000；折算到报表币种时经美元中转（`rate_usd(X) * 1000000 / rate_usd(报表币种)`），切报表币种不改变已存汇率 |
| `policy_json`、`guardrail_json` | 现行两份可编辑配置：流量策略（含提示词注入）与护栏 |
| `mcp_json`、`mcp_version` | **legacy 惰性墓碑列（ticket 02 / ADR-107）**：migration 0019 将旧裸 MCP 定义替换为不含任何命令/环境/地址的 `{legacy_present, port:null, retired:true, servers:[]}`；运行时/API 不读不写不展示、不进入 IR 或下发，列保留给迁移与回退，downgrade 只重置为空文档而非恢复旧值 |
| `ops_version`、`policy_version`、`guardrail_version` | 现行三段独立版本号；`mcp_version` 仅随旧列保留、不推进也不对外（GET settings versions 只有 ops/policy/guardrail） |
| `updated_at_ms` | 修改时间 |

- 写：`l06_api/routers_meta.py`（运营设置与汇率分区）、`l05_service/policy_store.py`（现行两份配置；不读写 mcp 墓碑列）、`l05_service/prices.py`（汇率）、`l05_service/fx_sync.py` + `l07_jobs/fx_sync.py`（接口同步写入 `fx_rates_json`，运行记录写 `jobs.state_json` 的 `last_result`）。
- 读：几乎所有服务；汇率与保留期由后台任务读取。
- 汇率更新不改版本号（spec §106：机器写入不动配置行版本）；人工设置（含在汇率分区手填汇率）保存递增 `ops_version`。

### `oidc_config` OIDC 单点登录配置（只有一行，`id=1`，ADR-073）

| 列 | 说明 |
|---|---|
| `id` | 固定 1 |
| `enabled` | 是否启用；启用前要求当前配置与上次成功测试的指纹一致 |
| `issuer`、`client_id`、`scopes` | 规范化的 Issuer URL（无尾斜杠）、身份提供方的 Client ID、空格分隔且含 `openid` 的 Scopes |
| `client_secret_enc` | 客户端密钥的 AES-GCM 密文（域隔离密钥）；接口只回 `has_client_secret`，明文/密文均不回显 |
| `metadata_json` | 最近一次成功 Discovery 的精简端点与能力（issuer、四类端点、令牌认证方法、支持的签名算法）；失败或失效时为 `{}` |
| `tested_at_ms`、`test_ok`、`test_fingerprint`、`test_error` | 最近测试时间/结果/失败原因；指纹覆盖生效的 issuer、client_id、secret、scopes，用于启用门禁 |
| `updated_at_ms` | 最近保存时间 |

- 写：`l05_service/oidc.py`（`save_config` / `test_config`），由 `l06_api/routers_oidc.py` 的运营设置接口调用并写审计（`entity_type=oidc_config`，不含密钥）。
- 读：OIDC 登录起点、回调、绑定起点与登录页启用状态；更新审计分类归 `config`。

### `oidc_identities` 外部身份绑定（ADR-073）

| 列 | 说明 |
|---|---|
| `id` | 主键（`oid_` 前缀） |
| `issuer`、`subject` | 外部身份提供方 Issuer 与 ID Token `sub`；两者联合唯一 |
| `user_id` | 绑定的既有 `users.id`，外键级联删除；一个驭流用户可绑定多个外部身份 |
| `created_at_ms`、`last_login_at_ms` | 绑定时间、最近一次通过该身份成功登录时间（刚绑定为空） |

- 写：`l05_service/oidc.py` 的 `bind_identity`（仅本人登录后的授权码回调，已绑他人则拒绝），OIDC 登录成功更新 `last_login_at_ms`。
- 读：OIDC 登录仅按 `(issuer, subject)` 查既有绑定，再加载 `users` 并检查 `status=active`；不按用户名/邮箱认领、不自动建号、不改角色。

### `mcp_services` 受管 MCP 服务主记录（ticket 03）

独立于 `settings.mcp_json` 墓碑、策略文档与基座网关配置；新登记记录默认停用，不进普通用户可用目录、配置版本或差异输出。

| 列 | 说明 |
|---|---|
| `id` | 稳定主键（`mcp_` 前缀） |
| `name` | 服务名称，唯一；重复名称返回 409 并定位 `name` |
| `description` | 说明 |
| `source_id`、`source_version` | 受控运行时批准来源的引用；保存时必须与当前批准目录精确匹配，来源种类/发布者/摘要/保护级别只在读取时观察，不落库 |
| `params_json` | 仅通过来源模板校验后的非敏感参数对象（字符串/整数/布尔/枚举，含默认值） |
| `desired_state` | 管理员期望启停状态：`disabled` 或 `enabled`；新登记固定 `disabled`，客户端不能直接写；仅生命周期成功启用或停用提交会改变（ticket 05）；迁移 0024 起由命名 CHECK `ck_mcp_services_desired_state_valid` 限制为这两个值 |
| `cleanup_state` | 运行时清理状态：`none`（默认）、`pending_recycle`（已停用但运行时未确认回收）、`pending_delete`（待确认删除，绑定已撤销）；迁移 0022 新增；只有核验回收回执确认零活动实例后才回到 `none`；迁移 0024 起由命名 CHECK `ck_mcp_services_cleanup_state_valid` 限制为这三个值 |
| `runtime_instance_ref` | 最近一次由已接受回执与新鲜 ready 报告共同确认的受控实例标识（安全字符串，默认空串）；读时须与报告 `instance_id` 精确一致才可用；确认清理后清空；不是凭据、不是授权事实，不进入网关配置 |
| `runtime_generation` | 非敏感运行时代际所有权令牌（默认空串，最多 64 字符）：启用意图以 256 位随机十六进制令牌持久，活动/待清理/待删除期间用于 `recycle_instance(ownership_token=…)` 原子栅栏与回收该代际实例，迟到旧代际准备被运行时拒绝且旧补偿不触碰新赢家；确认回收并本地收尾后清空；从未启用过的删除使用 `fence-…` 一次性栅栏令牌；不是凭据、不是授权事实，不进入网关配置；迁移 0022 新增 |
| `binding_revision` | 非敏感绑定写入栅栏，整数默认 0；每次成功的秘密 set/replace/revoke 在同一行 UPDATE 递增；来源切换的草稿 PATCH 若实际墓碑撤销至少一个该服务仍有效绑定（遍历全部快照，不限上一版本；包括历史孤儿），也在同一事务将该栅栏加一（同批多快照/多槽位只加一；无有效旧绑定时不变）。迁移 0024 的存量孤儿清理对每个实际清理了至少一行的受影响服务同样只加一。均不因秘密写入/撤销/迁移清理而推进管理 `version`；启用最终 CAS 核对未变化，且另核对槽位元数据摘要；迁移 0022 新增，迁移 0024 起 CHECK `ck_mcp_services_binding_revision_nonnegative` 要求 `>= 0` |
| `lifecycle_token`、`lifecycle_started_at_ms` | 非敏感在途生命周期操作令牌（默认空串）与数据库协调租约取得时间（毫秒，默认 0）；启用准备在调用运行时前持久 `pending_recycle + token + runtime_generation + started` 意图，成功/确认回收/失败恢复清除；未过期令牌阻止清理或删除接管，`MCP_LIFECYCLE_LEASE_MS=300000` 过期后显式清理/删除可接管崩溃遗留；租约只控制管理面何时接管，迟到运行时副作用的隔离由 `runtime_generation` + 运行时原子栅栏保证；迁移 0022 新增，迁移 0024 起 CHECK `ck_mcp_services_lifecycle_started_at_ms_nonnegative` 要求 `lifecycle_started_at_ms >= 0` |
| `audience_mode` | ticket 07（迁移 0023）：`all_active_users`（默认，所有活跃且当前有 `mcp:use` 的登录账号，含内置客户/分销商/管理员）或 `restricted`（仅角色/用户并集允许清单，空清单无人获准）；未知值读取如实投影、实时授权失败关闭；新登记默认 `all_active_users`；迁移 0024 起 CHECK `ck_mcp_services_audience_mode_valid` 把新写限制为这两个值，未知值 fail-closed 逻辑继续防御旧库/被绕过的数据 |
| `runtime_config_revision` | ticket 07（迁移 0023）：独立运行时配置修订，整数；新登记为 1，仅启用成功提交目标实例时与管理版本一起推进；迁移把存量行回填为当时 `version`；存储值 `0` 仍仅供旧夹具回退 `version`（负数被迁移 0024 的 CHECK `ck_mcp_services_runtime_config_revision_nonnegative` 拒绝）；就绪比对用它而非管理版本，受众修改不推进它、不重启实例 |
| `version` | 唯一管理乐观锁、草稿响应版本与快照指针；人工登记/编辑、受众修改（ticket 07）与生命周期持久变更（启用成功、停用两阶段、清理确认、删除请求）推进；运行时观察与秘密绑定写入不推进；迁移 0024 起 CHECK `ck_mcp_services_version_positive` 要求 `>= 1` |
| `created_by`、`updated_by` | 操作者（登录用户名） |
| `created_at_ms`、`updated_at_ms` | 创建/最近一次管理员保存时间 |

- 写：`l05_service/mcp_services.py`（草稿/绑定）、`l05_service/mcp_audience.py`（受众，ticket 07）、`l05_service/mcp_lifecycle.py`（启停/清理/删除）、`l06_api/routers_mcp.py`（仅 `mcp:manage`）。迁移 0022 新增生命周期六列；最后一项 `0023_mcp_restricted_audience.py` 新增 `audience_mode`（默认 `all_active_users`）、`runtime_config_revision`（默认 0 后对存量行回填为 `version`）及两张受众关联表/快照模式列，降级只回退本迁移；无秘密列。
- 读：管理员 MCP 服务页（`GET /api/v1/mcp/admin/services` 与 `GET /api/v1/mcp/admin/audience-options`）；没有密钥/自由命令/参数/环境变量列，也不保存任何明文秘密。ticket 04 的凭据只保存在独立加密表 `mcp_secret_bindings`，不写入本表或版本快照。草稿响应附带按当前时间重新计算的观察投影（`effective_state`、`usable`、`observation`）及受众投影（`audience_mode`、`audience_roles`、`audience_users`、实时 `audience_diagnostics`、`runtime_config_revision`），观察不落库；过期、失效或未启用时工具与指纹为空。ticket 06 消费侧目录与实时授权只读本表与受众表（`l05_service/mcp_use.py`），复用 `mcp_lifecycle.evaluate_service_access` 的当前运行时修订新鲜就绪判定；ticket 07 只新增本表两列、快照模式列与两张关联表，不修改角色定义或 06 审计表结构。受众变更单服务版本化 CAS、携带绑定行但不改密文/绑定版本、不推进 `runtime_config_revision`、不调用运行时；详见 `docs/contracts/mcp-audience.md`。

### `mcp_service_versions` 受管 MCP 草稿版本快照（只追加，ticket 03）

每次管理员成功登记/编辑、受众修改（ticket 07）或成功生命周期持久变更（启用成功、停用两阶段、清理确认、删除请求）追加一行，保留当时名称、说明、来源引用、参数、期望状态与受众模式（ticket 07 的 `audience_mode`）；受众成员关系以当前关联表为实时权威，不在快照冻结。生命周期与受众事务在同一提交中把绑定行携带到新版本（不改绑定内容/版本）。版本冲突或校验失败不追加。删除确认后本表该服务的全部快照连同主记录、绑定行、受众关联行一起显式清理；审计保留。

| 列 | 说明 |
|---|---|
| `id` | 快照主键（`mcpv_` 前缀） |
| `service_id`、`version` | 所属服务与外键；`(service_id, version)` 唯一，随服务删除级联清理；迁移 0024 起 CHECK `ck_mcp_service_versions_version_positive` 要求快照 `version >= 1` |
| `name`、`description`、`source_id`、`source_version`、`params_json`、`desired_state` | 保存当时的草稿快照 |
| `audience_mode` | ticket 07（迁移 0023）：保存当时的受众模式，默认 `all_active_users`；受限角色/用户清单不在快照，读当前关联表；迁移 0024 起 CHECK `ck_mcp_service_versions_audience_mode_valid` 限制为 `all_active_users | restricted`，`desired_state` 同理由 `ck_mcp_service_versions_desired_state_valid` 限制为 `disabled | enabled` |
| `changed_by`、`created_at_ms` | 操作者与快照时间 |

迁移 0024 做两部分且表数量不变：① **存量孤儿秘密清理（先于 CHECK）**：对 `mcp_secret_bindings b JOIN mcp_services s` 中 `b.revoked_at_ms IS NULL AND b.service_version <> s.version` 的旧快照仍有效行，在同一迁移事务清空 `ciphertext`/`version_id`，写 `revoked_at_ms` 与 `updated_at_ms` 为系统迁移执行毫秒时刻、`updated_by="system:migration:0024"`，保留槽位、原快照/来源坐标、`version` 下限、`created_by`/`created_at_ms`/`crypto_version`。逐行插入 `audit_logs`：确定性 `aud_mig0024_<摘要>` id、actor `system:migration:0024`、action `revoke_secret`、entity `mcp_service`、原服务 id、`created_at_ms=stamp`，detail 含 `result:"success"`、`operation:"revoke"`、`reason:"legacy_orphan_cleanup"`、`migration:"0024_mcp_integrity_checks"`、原 `service_version`、`current_service_version`、`source_id`、`source_version`、`slot_key`、`binding_version`、原 `version_id`、`updated_at_ms`，无明文/密文。每个受影响服务只将 `binding_revision` 加一（同服务多旧快照/多槽仍只一次）。当前快照（`service_version=s.version`）有效行、已撤销墓碑及其他服务字段不改；异常整笔回滚。降级只撤 CHECK，**不恢复**已擦除密文/标签、不回退栅栏、不删审计；重升级不重复加栅栏/审计。② 给 `mcp_services` 与 `mcp_service_versions` 增加上述单列命名 CHECK（正版本、非负修订/租约、闭合的期望/清理/受众枚举）；不加跨列状态组合，不改合法/过渡态语义、不新增表或列。命名条件与 ORM `CheckConstraint` 共用 `l04_repo.mcp_constraints`；SQLite 用 `batch_alter_table` 保留 FK/数据，PostgreSQL 可按名称升降级约束，非法 raw 写入由数据库直接拒绝。迁移数据清理用标准 SQL 在合成 SQLite 实跑，真实 PostgreSQL 升级未验证。

### `mcp_secret_bindings` 写只读加密秘密绑定（ticket 04，迁移 0021）

独立于 `mcp_services`、草稿快照、settings、策略与配置版本。每个服务的每个草稿快照与模板秘密槽位最多一行；只保存认证密文与不可逆版本元数据，没有明文、可逆掩码、前缀提示、命令或环境变量列。没有 GET、读取明文或解密 HTTP 接口。

| 列 | 说明 |
|---|---|
| `id` | 绑定主键（`mcps_` 前缀）；参与 AAD 与版本标识派生，不可变 |
| `service_id`、`service_version` | 所属服务与草稿快照版本；复合外键 `(service_id, service_version)` 指向 `mcp_service_versions(service_id, version)`，`ON DELETE CASCADE`；与 `slot_key` 联合唯一 `uq_mcp_secret_bindings_service_version_slot` |
| `slot_key` | 来源模板 `secret_slots[].key` 或历史已存槽位键；不存秘密值 |
| `source_id`、`source_version` | 密封时对应的批准来源坐标；外部目录标识快照，不是本库外键行。用于解析时校验目标服务当前来源 |
| `ciphertext` | AES-256-GCM 认证密文 token（含 nonce/tag）；撤销后为空串，不保留旧密文 |
| `crypto_version` | 加密与版本标识算法版本，当前为 `v1` |
| `version` | 绑定自己的乐观锁版本，每个槽位单调递增；撤销保留最后有效版本作为墓碑下限，重新设置从该下限加一，绝不复用旧版本 |
| `version_id` | 完整强度不可逆版本标识（`v1_` + 64 位十六进制 HMAC-SHA256），不是外键；每次设置或替换（即使相同明文）都变化，撤销后清空。仅作为非敏感元数据返回与审计 |
| `revoked_at_ms` | 空表示有效；非空为撤销墓碑时间。墓碑清除密文与 `version_id`，保留版本下限与操作者/时间 |
| `created_by`、`updated_by` | 常规操作者为登录用户名；重新设置后 `created_by` 为当前操作者。迁移 0024 清理存量孤儿时只把 `updated_by` 写为 `system:migration:0024`，保留 `created_by` 与原创建时间 |
| `created_at_ms`、`updated_at_ms` | 最近一次设置或替换/撤销时间；同来源草稿编辑携带绑定到新快照时不改这些时间 |

- 写：`l05_service/mcp_secrets.py` 负责密封/解密/标签/墓碑与元数据，`l05_service/mcp_services.py` 的 `apply_secret_binding_changes` 负责校验、草稿行条件 UPDATE 锁（同时递增 `mcp_services.binding_revision`）、每绑定版本检查、审计与提交；HTTP 仅 `PUT /api/v1/mcp/admin/services/{id}/secret-bindings`（`mcp:manage`）。已启用或 `pending_delete` 时该写路由返回 409；`pending_recycle` 仍可写/撤销，但若与启用准备并发，写入先推进栅栏，启用最终 CAS 必败并回收本次实例；启用先提交则该条件 UPDATE 命中 0 行回滚冲突。`mcp_services.update_draft` 在来源坐标变化的同一 PATCH 事务调用 `mcp_secrets.tombstone_service_bindings`，按 `service_id` 把全部快照中所有仍有效行（包括被跳过旧快照上的历史孤儿，即使当前快照为空）立即墓碑撤销（清空密文/`version_id`、保留原快照/槽位/来源/版本下限元数据；每行写 `revoke_secret` 审计，`reason=source_changed` 并保留原 `service_version`/`source_id`/`source_version`；实际撤销至少一行时 `binding_revision` 只加一）。`l05_service/mcp_lifecycle.py` 在启用/停用/清理版本推进时携带绑定，并在删除请求时经 `tombstone_snapshot_bindings` 撤销当前快照全部有效绑定（写 `revoke_secret` 审计）、确认可信回执后显式删除全部行。迁移 0024 对升级前已形成的旧快照有效孤儿执行上述一次性清理与系统审计，见上。
- 读：草稿响应只投影有效行的 `{slot_key, version_id, binding_version, updated_at_ms}` 脱敏元数据；撤销/其它快照行不出现。内部 `resolve_service_secrets` 仅供 ticket 05 生命周期 `enable_service` 按目标服务当前快照与批准来源解析，不暴露到路由，值只进入受控运行时的 `McpInstanceSpec.secret_values`，不进入草稿/列表/审计/日志/错误。
- 同来源坐标的草稿 PATCH 通过 `service_version` 外键重指向携带全部绑定行（含墓碑），不改变绑定版本、标识、密文或时间；来源或来源版本变化不携带，并在同一 PATCH 事务按 `service_id` 撤销**所有快照**的全部仍有效绑定（无密文/标签、`revoked_at_ms` 非空、`version` 保留下限），包含跳过版本的历史孤儿；逐行写 `reason=source_changed` 撤销审计并保留原快照/来源/槽位元数据，实际撤销时 `binding_revision` 整批只加一。仅保留非敏感旧快照/槽位/墓碑元数据，当前新快照无绑定；切回旧来源也形成无绑定的新快照，旧墓碑不恢复、不复用，必须重新输入。升级前已经存在的旧快照有效孤儿由迁移 0024 在加 CHECK 前一次性墓碑撤销、写系统审计并按受影响服务推进栅栏；当前快照有效绑定与既有墓碑不动；降级不回密文。删除确认仍清理全部历史行。迁移 0021 降级只删本表。

### `mcp_audience_roles` 受管服务受限受众的允许角色（ticket 07，迁移 0023）

受限模式下按角色允许的并集清单；无拒绝项、无权限快照。只有服务 `audience_mode=restricted` 时参与授权。角色当前是否存在、是否仍有 `mcp:use` 在每次读取/评估时实时判断；诊断中的 `unknown_roles`/`roles_without_use_permission` 只是提示。

| 列 | 说明 |
|---|---|
| `service_id`、`role_key` | 复合主键 `(service_id, role_key)`；`service_id` 外键 `mcp_services.id ON DELETE CASCADE`；`role_key` 外键 `admin_roles.key ON DELETE CASCADE` |
| `created_at_ms` | 关联行写入时间（毫秒）；列表按 `role_key` 规范化排序对外投影 |

- 写：仅 `l05_service/mcp_audience.update_audience` 在单事务内整体替换；保存前角色必须存在于 `admin_roles`，去重后最多 128 个、键长 1–32；默认开放不带清单。删除角色时数据库级联与 ORM `before_delete` 事件均清理关联行。
- 读：管理员草稿投影与 `audience_allows`；不存角色名称、权限集合或成员关系。

### `mcp_audience_users` 受管服务受限受众的允许用户（ticket 07，迁移 0023）

受限模式下直接按最终用户允许的并集清单；与角色清单取并集，无拒绝项。被直接列入仍要求账号当前活跃且当前拥有 `mcp:use`，两者在每次评估实时判断。

| 列 | 说明 |
|---|---|
| `service_id`、`user_id` | 复合主键 `(service_id, user_id)`；`service_id` 外键 `mcp_services.id ON DELETE CASCADE`；`user_id` 外键 `users.id ON DELETE CASCADE` |
| `created_at_ms` | 关联行写入时间（毫秒）；列表按 `user_id` 规范化排序对外投影 |

- 写：仅 `l05_service/mcp_audience.update_audience` 在单事务内整体替换；保存前用户行必须存在（活跃/停用/软删除均可列入），去重后最多 1000 个、ID 长 1–64；默认开放不带清单。物理删除用户时数据库级联与 ORM `before_delete` 事件清理关联行；正常 API 软删除保留关联行供管理员诊断/移除，但实时授权按非活跃拒绝。
- 读：管理员草稿投影（外键最小字段诊断）与 `audience_allows`；不存账号状态、密码、余额或角色成员快照。

## 运行

### `gateway_usage_events` 用量事件（只追加；同时是成本与收费明细）

| 列 | 说明 |
|---|---|
| `event_id` | 主键，基座网关编号 |
| `started_at_ms`、`completed_at_ms`、`duration_ms`、`time_to_first_token_ms` | 开始、结束、耗时、首字延迟 |
| `http_status` | 状态码 |
| `requested_model` | 客户端请求的模型名 |
| `public_model_id`、`public_model` | 公开模型 id（**逻辑引用**，无外键）与名称快照 |
| `upstream_model_id` | 请求上游模型行 id（**逻辑引用**，无外键） |
| `request_upstream_model`、`upstream_model` | 请求上游模型名、应答上游模型名 |
| `upstream_name` | 上游接入点名 |
| `api_key_id`、`api_key_name` | 连接密钥（外键；API 软删保留墓碑与归属，仅数据库物理删除时置空）、密钥名快照 |
| `input_tokens`、`output_tokens`、`total_tokens`、`cache_read_tokens`、`cache_write_tokens` | 词元数 |
| `error`、`has_payload`、`is_stream`、`correlation_key`、`ingested_at_ms` | 错误、附件标记、流式、关联键、入库时间 |
| `is_auth_failure` | AG 客户端密钥认证失败（401 且无 `agentgateway_user`）；认证审计事实，不是使用/计费事实 |
| `source_addr`、`http_path`、`http_method`、`user_agent_name` | 认证失败来源；仅从 AG `attributes_json` 归一化，不存请求体 |
| `billed_at_ms`、`cost_status`、`cost_amount_micro`、`cost_currency` | 成本组；`billed_at_ms` 空表示未计费 |
| `charge_status`、`charge_amount_micro`、`charge_currency`、`charge_user_id` | 收费组；失败请求无收费；`charge_user_id` 外键，有收费时禁止删用户 |

- 索引：`started_at_ms`、`public_model_id`、`upstream_model_id`、`api_key_id`、`correlation_key`、复合 `(charge_user_id, started_at_ms)`（「我的花费」区间 seek）、复合 `(is_auth_failure, started_at_ms)`（认证失败审计流）等。
- 写：`l05_service/usage_ingest.py`（计费由同一行更新）。
- 读：日志、报表、账单、用量归因、不完整定价列表；`is_auth_failure` 行由 `GET /api/v1/auth-failures` 读取，默认使用日志排除。
- 认证失败：AG 在客户端认证阶段拒绝，无模型/密钥/词元，因此不进入路由、不计费、不计入使用日志；历史 401 行由迁移 0006 回填。它能区分“认证失败”，但**不能区分密钥写错与密钥被停用/余额挂起**，文案不得断言“密钥无效”。
- 保留：长期保留，不设上限；删配置行时由后台任务（`usage_cleanup`）分批清掉对应历史与同链尝试（W6 票 70 / ADR-033）。
- 为什么两列不是外键：级联删除一个挂约 10 万事件的模型在 SQLite 上要 10 秒量级，不能挡在删除请求里；事件里另有名称快照，清理期间报表/日志照常显示（兜底文案是「已删除的模型」），`ledger_entries.ref_id` 不跟着删。

### `usage_event_payloads` 原始附件（只追加，按保留期清理）

| 列 | 说明 |
|---|---|
| `event_id` | 主键，外键 `gateway_usage_events.event_id`，级联删 |
| `payload` | 原始内容；PostgreSQL JSONB，SQLite JSON 文本 |
| `bytes`、`created_at_ms` | 字节数、入库时间 |

- 写：`l05_service/usage_ingest.py`。
- 读：日志关键词检索、日志详情/诊断；清理任务按 `settings.log_retention_days` 删除。
- 上限：默认 30 天（跟随日志保留天数）。

### `request_attempts` 尝试链（只追加，按保留期清理）

| 列 | 说明 |
|---|---|
| `correlation_key`、`attempt_no` | 联合主键：关联键、第几次尝试 |
| `upstream_ref`、`model` | 本次打到的上游接入点、请求上游模型 |
| `status_code`、`error_type`、`error_message`、`outcome` | 状态码、错误类型、错误说明、结果 |
| `started_at_ms`、`duration_ms`、`recorded_at_ms` | 开始、耗时、记录时间 |
| `adapter_id` | 适配器标识 |

- 不与用量事件建外键（尝试先到）；靠 `correlation_key` 关联。
- 写：`l05_service/attempts.py`；读：日志尝试链、清理任务。
- 上限：默认 30 天（跟随日志保留天数）。

### `ledger_entries` 余额流水（只追加，永不删除）

| 列 | 说明 |
|---|---|
| `id` | 主键 |
| `user_id` | 用户，外键；有流水时禁止删用户 |
| `kind` | 充值（topup）、扣费（charge）、调整（adjust）；历史 `refund` 行只读保留、不再新建 |
| `delta_micro`、`balance_after_micro`、`currency` | 变动额、变动后余额、原始币种标签；新写入仅 `USD`（A07），历史 CNY 等行只读保留并按原逻辑展示/换算 |
| `ref_type`、`ref_id` | 关联类型与编号；`(ref_type, ref_id)` 唯一 |
| `note`、`created_by`、`created_at_ms` | 备注、操作人、时间 |

- 触发器：PostgreSQL 函数 + 两个 BEFORE 触发器，SQLite 两个触发器，禁止 UPDATE/DELETE。
- `ref_id` 指向用量事件但不建外键（流水要活得比事件长）。
- 写：`l05_service/balances.py`；读：余额、账单、报表。
- 审计 A07：只追加新流水，不删除、不改写也不迁移历史非 USD 流水；校验失败的非 USD 人工/服务调用不写余额、流水、审计、幂等或配置。
- 保留：长期保留。

### `admin_sessions` 登录会话

| 列 | 说明 |
|---|---|
| `id`、`admin_id` | 主键、用户（外键，级联删） |
| `token_hash` | 令牌哈希，唯一 |
| `created_at_ms`、`expires_at_ms`、`revoked_at_ms`、`last_seen_at_ms` | 创建、到期、吊销、最近活动 |
| `user_agent`、`client_ip` | 登录环境 |

- 写：`l05_service/auth.py`；读：请求认证依赖。
- 过期会话由登录/清理路径删除。
- 用户由 active 变为 disabled（单条 PATCH 或批量 disable）或 deleted（单条 DELETE 或批量 batch-delete）时，同一事务调用 `auth.revoke_sessions_for_admin` 写 `revoked_at_ms`；已是目标状态重复调用幂等；重新启用不撤销历史吊销，旧 cookie 不复活；正常改 name/role/parent 不撤会话（ADR-076）。

### `jobs` 后台任务（每个任务一行）

| 列 | 说明 |
|---|---|
| `job` | 主键，任务名 |
| `cursor` | 游标（用量回流） |
| `last_run_at_ms`、`last_status` | 上次运行时间与成败 |
| `consecutive_failures`、`next_run_at_ms` | 连续失败次数、下次运行时间 |
| `state_json` | 少量状态（如每日提醒去重；`usage_pull` 另存 `pending_balance_crossings: {suspended: [user_id], resumed: [user_id]}` 表示失败/未确认仍待重试的余额越线自动停用/恢复集合，确认后删除；`cooldown_rerender` 另存 `last_applied_signature`（上次 confirmed 且非 unavailable 或 AUTO no-op 后推进的 `evaluate` 有效封禁/排除集合摘要）、`pending_signature`（未确认待 `force=True` 重试；确认/no-op 后清除）、`last_reconciled_at_ms`、`last_attempt_at_ms`、`last_reconciled_revision_id`、`last_reconcile_outcome`） |
| `recent_runs_json` | 最近运行摘要，每个任务最多 50 条 |
| `updated_at_ms` | 修改时间 |

- 任务名：`usage_pull`、`log_cleanup`、`models_dev_sync`、`daily_status_check`。
- 写/读：`l04_repo/repository.py` 与各 `l05_service`/`l07_jobs` 模块；系统状态页读取。
- 上限：`recent_runs_json` 每任务 50 条。

### `idempotency_keys` 幂等键（重要写的存根，保留 24 小时）

| 列 | 说明 |
|---|---|
| `id` | 主键 |
| `actor_id` | 发起写的人（`users.id`，外键，级联删） |
| `key`、`operation` | 请求头 `Idempotency-Key` 的值、操作名（现行 `balance.topup` / `balance.adjust` / `api-key.rotate` / `user.create` / `users.batch.topup` 等；历史 `balance.refund` 行只读保留、不迁移） |
| `fingerprint` | 目标与请求体的 sha256：同一个键配不同请求体判 409 |
| `response_json` | 第一次成功写入的响应；重复提交原样重放它 |
| `created_at_ms`、`expires_at_ms` | 写入时间、过期时间（24 小时） |

- 唯一：`(actor_id, key)`，键按操作者隔离。
- 写：`l05_service/idempotency.py`；会动账或换密钥的非幂等写（`l06_api/routers_apikeys.py`：充值、调账、重置密钥，以及带初始余额建号、批量充值）在记账或换密钥之前认领，行与业务写入同一事务提交，写入失败时一起回滚。重置密钥与带初始余额建号的响应含明文凭据，存根整份用 `AesGcmBox` 加密（`enc:v1:` 前缀）后落库，重放时解密。
- 保留期 24 小时：写入时顺手删掉过期行，规模由 24 小时内的写量封顶（ADR-033 第 12 条）。

### `oidc_flow_states` OIDC 一次性授权流程状态（短时，10 分钟过期）

| 列 | 说明 |
|---|---|
| `id` | 主键（`ofl_` 前缀） |
| `state_hash` | 浏览器 state 的 SHA-256（唯一；原始 state 只在重定向 URL 与 httpOnly 事务 cookie 中） |
| `mode`、`user_id` | `login`（无发起用户）或 `bind`（`user_id` 记录发起的已登录驭流用户，外键级联删除）；回调绑定必须与当前会话同一用户 |
| `nonce`、`code_verifier` | 本次 ID Token 必须带回的 nonce、授权码 + PKCE S256 的 verifier；不对外返回 |
| `redirect_uri`、`issuer` | 本次流程固定的回调地址与规范化 Issuer；回调比对当前配置，变更即拒绝 |
| `metadata_json` | 发起流程时保存的 Discovery 精简结果（规范 issuer 与四类端点等），回调只信这一份 |
| `created_at_ms`、`expires_at_ms`、`consumed_at_ms` | 创建/过期/消费时间；消费用条件 UPDATE 原子标记，重放与过期均拒绝 |

- 写：`begin_flow` 创建并在每次发起时清理已过期行；`consume_flow` 在交换令牌前一次性提交消费。
- 读：仅 OIDC 回调与绑定起点；不存放授权码、令牌或客户端密钥。

## 记录

### `config_revisions` 配置版本（只追加）

| 列 | 说明 |
|---|---|
| `id` | 主键 |
| `trigger` | 触发来源：`manual` 操作者保存/显式 apply（可回滚）、`auto` 后台自动调整（不可作回滚目标）、`rollback` 回滚重放（可回滚）；语义见 ADR-037/ADR-074 |
| `artifact`、`artifact_hash` | 渲染后的配置与哈希；超出 `revision_keep_full` 的条目清空完整内容，只留摘要 |
| `adapter_id`、`operator`、`reason` | 适配器、操作人、原因 |
| `status` | active / superseded / failed |
| `previous_revision_id` | 上一版，外键，删后置空 |
| `error_detail`、`validation_note`、`created_at_ms` | 失败说明、校验说明、时间 |

- 现行版本 = `status='active'` 的唯一一行；不再有 `app_settings.active_revision` 指针。
- 写：`l05_service/rollout.py`；读：配置版本历史与回滚。
- 上限：完整内容默认保留最近 200 条（`settings.revision_keep_full`）。
- 操作者发起的用户启停/删除、调账、充值触发的保存即生效同样归档 `trigger=manual`，`reason` 分别取 `user-disable`/`user-enable`/`user-delete`/`user-disable-batch`/`user-enable-batch`/`user-delete-batch`/`balance-adjust`/`balance-topup`/`balance-topup-batch`（专用退款已移除，不再产生 `balance-refund`）；已是目标状态/空变更跳过 apply，内容与 active 一致时手动重试复用当前版本不新增行；apply 失败回滚业务事务（含账务、幂等存根、状态与会话撤销）并按既有语义归档 `failed`（ADR-076）。

### `audit_logs` 审计日志（只追加）

| 列 | 说明 |
|---|---|
| `id` | 主键 |
| `actor`、`action` | 操作人、动作 |
| `entity_type`、`entity_id` | 对象类型与编号（不建外键） |
| `detail_json` | 细节 |
| `created_at_ms` | 时间，带索引 |

- 写：`l05_service/audit.py` 及各写路由；读：审计页、清理任务。ticket 06 授权决策追加 `action="authorize_use"`、`entity_type="mcp_use_decision"`（归现有 `mcp` 分类、按服务 ID 显示当前服务名）、`actor` 为最终用户当前用户名（未知回退安全用户 ID）、`entity_id=service_id`、`created_at_ms` 为决策时间；`detail_json` 恰含 `allowed/correlation_id/decision/final_user_id/reason_code/service_id/tool_name`，不含秘密/密文/凭据/请求头/参数值/工具入参/原始异常。该类别按现有 `audits:read` 边界读取（`mcp:use` 不授予审计读取）。
- 上限：默认 180 天（`settings.audit_retention_days`）；ticket 06 的授权决策行与其它审计行统一按该保留期清理。

## 不占表的

- **models.dev 快照**：`<state_dir>/models-dev.json`，同步任务整体替换，采用时整体读入；不在数据库备份里，可重新同步恢复。
- **全局表清单**：Alembic `alembic_version` 记录当前版本，不属于业务表。
