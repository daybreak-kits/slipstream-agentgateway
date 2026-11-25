# 目标表结构（十期重设计之后）

> 这是 W2 表结构与数据层那波的规格（[`w10-w2-data-layer.md`](w10-w2-data-layer.md)）。从本机的规划稿原样复制过来，内容以本文件为准。实施完成之后，把本文件整理成 `docs/DATA-MODEL.md`，作为改表结构时的唯一入口。

- 状态：规格，2026-11-24 第二版。其中四处并入用户已于 2026-11-25 同意。第一版 23 张；用户看过后裁定「表要少、关联要全、把没在用的清掉、兼顾效率」，本版按这个方向收到 **17 张**。
- 依据：ADR-031 至 ADR-038 的裁决；用户在「写端点的并发保护范围」票两轮的答复；本稿核对的代码事实（§8）。
- 读法：**新增**、**删除**、**改动** 都是相对现行 25 张表（`api/src/l04_repo/orm.py`）说的。标 **已同意** 的是 Lead 按用户方向定的合并，用户已于 2026-11-25 同意。
- 归属：表结构归 ADR-033（「迁移机制与表结构重设计幅度」票）；并发保护归「写端点的并发保护范围」票。

## 1. 一页总览

现行 25 张，收到 17 张：并掉或删除 11 张，新增 3 张。

| 现行表 | 现在在不在用 | 去向 |
|---|---|---|
| `upstreams` | 在用 | 保留；并入上游密钥、最近一次探测结果 |
| `upstream_keys` | 在用（上游详情页的密钥面板） | **已同意**：并入上游行 |
| `upstream_probes` | 只有最近一条被读，其余只写 | **已同意**：并入上游行，只留最近一次 |
| `upstream_models` | 在用 | 保留；并入全部价目 |
| `upstream_prices` | 在用，只剩缓存读、缓存写两项 | 并入上游模型行（用户已采纳） |
| `public_models`、`model_targets` | 在用 | 保留 |
| `availability_rules` | 在用 | 保留；归属改成四个外键列 |
| `users` | 在用 | 保留；并入个人设置 |
| `api_keys`、`admin_roles`、`admin_sessions` | 在用 | 保留 |
| `gateway_usage_events` | 在用 | 保留；并入成本与收费，原始附件拆出 |
| `cost_entries`、`charge_entries` | 在用 | 并入用量事件（用户已采纳） |
| `cost_daily` | 只写不读 | 删除 |
| `user_daily` | 只有一个接口在读，界面没有调用 | 删除 |
| `charge_prices` | 没在用（ADR-020 退役后没有读写） | 删除 |
| `ledger_entries`、`request_attempts` | 在用 | 保留 |
| `app_settings` | 在用；8 个设置项里 4 个没有代码读 | 拆成「设置」与「后台任务」两张 |
| `fx_snapshots` | 后端有接口，界面没有入口 | **已同意**：并入设置行 |
| `model_dev_snapshots` | 在用；整表写入、整表读出，从不与别的表关联 | **已同意**：改存数据目录里的一个文件 |
| `config_revisions` | 在用 | 保留 |
| `audit_logs` | 在用；「保留天数」设置没有代码读 | 保留；保留天数生效 |

新增 3 张：`settings`、`jobs`、`usage_event_payloads`。

17 张分三组：

| 组 | 表 |
|---|---|
| 配置（9 张，可编辑、带版本号） | `upstreams`、`upstream_models`、`public_models`、`model_targets`、`availability_rules`、`users`、`api_keys`、`admin_roles`、`settings` |
| 运行（6 张） | `gateway_usage_events`、`usage_event_payloads`、`request_attempts`、`ledger_entries`、`admin_sessions`、`jobs` |
| 记录（2 张） | `config_revisions`、`audit_logs` |

不算业务表的两样：Alembic 自带的 `alembic_version`（记表结构是第几版），以及全文索引在 SQLite 里生成的几张索引表。

## 2. 三条设计规则

这一版收表的依据，也是以后加表、加列要守的规则：

1. **别的表要引用的东西，单独成表并声明外键。** 只跟着父行走、没有任何表引用的内容，才放进父行的 JSON 列。所以成员、连接密钥、用量事件、余额流水是表；上游密钥、探测结果、个人设置、网关策略、汇率、任务运行记录是父行里的 JSON。
2. **每张表都要有明确的读方。** 只写不读的表删掉。
3. **会增长的表都要有上限或保留期。** 清单见 §7。

## 3. 通用约定

- 主键 `id` 是文本，生成方式不变。用量事件用基座网关给的 `event_id`。
- 时间一律毫秒时间戳，列名以 `_ms` 结尾。
- 金额与单价一律整数微单位（列名以 `_micro` 结尾），倍率用整数万分比，全库不出现带小数的列。
- 外键在两种数据库上都生效，删除行为见 §5。
- 可编辑的行都带版本号与 `updated_at_ms`，范围见 §6。

## 4. 逐表字段

### 配置

#### `upstreams` 上游（有版本号）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `name` | 上游标志，由接口地址生成、可手改，唯一 |
| `alias`、`base_url`、`api_style` | 展示名、接口地址、接口风格 |
| `transforms_json` | 请求改写配置 |
| `max_buffer_bytes`、`enabled` | 缓冲上限（字节）、是否启用 |
| `keys_json` | 上游密钥列表，最多 20 把，按创建时间排序。每把有 `id`、标签、密文、末几位、创建时间、最近一次测试结果与时间。**已同意**：并入，取代 `upstream_keys` |
| `last_probe_json` | 最近一次探测的结果：连通或发现、结果、状态码、耗时、逐步明细、发现的模型清单、时间。**已同意**：并入，取代 `upstream_probes` |
| `version`、`updated_at_ms` | **新增** |
| `created_at_ms` | 创建时间 |

**删除** `api_key_enc`（ADR-026 之后不再写入的旧镜像列）。

渲染时每把密钥的编号就是它在 `keys_json` 里的序号，与现在的做法一致（`api/src/l05_service/rendering.py:111-131`）。没有任何表引用上游密钥（ADR-026 补记：按密钥归因不可得），所以放进父行不会出现悬空引用。密钥的新增、删除、测试照旧是独立的操作，只是改写上游行里的这一列。

#### `upstream_models` 上游模型（有版本号）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `upstream_id` | 所属上游，外键，删上游时级联删 |
| `name` | 模型名，同一上游下唯一（**新增约束**） |
| `model_type`、`model_type_source` | 模型类型、类型来源 |
| `parameters_json`、`params_source` | 参数、参数来源（手填或 models.dev） |
| `enabled` | 是否启用 |
| `cost_input_per_1m_micro`、`cost_output_per_1m_micro` | 进价：每百万词元多少微单位。**改动**：原来是带小数的列 |
| `markup_bp` | 倍率，万分比，12000 即 1.2 倍。**改动**：原来是带小数的列 |
| `cache_read_per_1m_micro`、`cache_write_per_1m_micro` | 缓存读、缓存写的进价。**并入**：来自 `upstream_prices` |
| `version`、`updated_at_ms` | **新增** |
| `created_at_ms` | 创建时间 |

**删除** `cooldown_until_ms`（冷却投影列，规则表是唯一来源）。

一个模型的全部价格在这一行上，共五个数。

#### `public_models` 公开模型（有版本号）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `name` | 对外模型名，唯一 |
| `routing_mode`、`enabled`、`note`、`auto_generated` | 路由模式、是否启用、备注、是否由上游模型自动暴露生成 |
| `version`、`updated_at_ms` | **新增** |
| `created_at_ms` | 创建时间 |

**删除** `cooldown_until_ms`。

#### `model_targets` 公开模型的成员（不单独加版本号，跟公开模型走）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `public_model_id`、`upstream_model_id` | 哪个公开模型的哪个上游模型，两个外键都级联删 |
| `priority`、`weight`、`when_expr`、`enabled` | 优先级、同层权重、条件表达式、是否启用 |
| `created_at_ms` | 创建时间 |

**新增约束**：同一公开模型下成员不重复。成员保存时是原地更新，编号稳定，被移除的才删（`api/src/l05_service/crud.py:387-477`），所以挂在成员上的规则不会因为保存一次就丢。它是表而不是 JSON，正因为规则表要引用它。

#### `availability_rules` 可用性规则（有版本号）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `kind` | 封禁或冷却 |
| `upstream_id`、`upstream_model_id`、`public_model_id`、`model_target_id` | 规则挂在哪个对象上，四列里恰好一列有值，都是外键、都级联删。**改动** |
| `recurrence`、`expires_at_ms`、`schedule_json` | 重复方式、到期时间、时间段 |
| `skip_until_ms`、`skip_set_at_ms` | 本次窗口跳到何时、跳过是什么时候设的 |
| `note` | 备注 |
| `version`、`updated_at_ms` | **新增** |
| `created_at_ms` | 创建时间 |

**删除** `scope`、`scope_id`。现在是「范围类型加编号」两个文本列，指向四种对象，加不了外键（`api/src/l05_service/availability.py:67-70`）。

#### `users` 用户（有版本号）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `name`、`username`、`password_hash` | 显示名、登录名（唯一）、口令哈希 |
| `balance_micro` | 余额 |
| `role` | 角色标识。**改动**：长度从 16 位改成 32 位，加外键指向 `admin_roles.key`，有用户在用的角色不能删 |
| `parent_user_id` | 上级用户，外键 |
| `status` | 状态 |
| `preferences_json` | 个人设置（主题、通知、简介）。**新增**：现在存在 `app_settings` 的 `user_pref:<用户>` 键里 |
| `version` | **新增**。余额扣减不动版本号，否则用户一有流量，管理员改这个用户就总报冲突 |
| `created_at_ms`、`updated_at_ms` | 创建、修改时间 |

**删除** `admin_user_id`（ADR-019 退役的旧列）。

#### `api_keys` 连接密钥（有版本号）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `user_id` | 所属用户，外键 |
| `name` | 密钥名，同一用户下唯一（**新增约束**） |
| `prefix`、`key_suffix`、`key_enc` | 前缀、末几位、密文 |
| `key_hash` | 哈希，唯一 |
| `status`、`last_used_at_ms` | 状态、最近使用时间 |
| `version`、`updated_at_ms` | **新增** |
| `created_at_ms` | 创建时间 |

#### `admin_roles` 角色（有版本号）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `key`、`name` | 角色标识（唯一）、角色名（**新增**唯一约束，现在只靠代码保证） |
| `description` | 说明 |
| `builtin`、`all_permissions` | 是否内置、是否拥有全部权限 |
| `permissions_json` | 权限键清单 |
| `version` | **新增** |
| `created_at_ms`、`updated_at_ms` | 创建、修改时间 |

#### `settings` 设置（新增，只有一行）

| 列 | 含义 |
|---|---|
| `id` | 固定为 1 |
| `report_currency`、`timezone` | 报表币种（默认美元）、展示时区 |
| `log_retention_days`、`audit_retention_days` | 请求日志保留天数、审计日志保留天数。后者**改动**：让它生效 |
| `payload_logging` | 请求正文记录：只记元数据，或连正文一起记 |
| `gateway_base_url` | 公网连接地址 |
| `revision_keep_full` | 配置版本保留完整内容的上限，默认 200（ADR-037） |
| `fx_mode`、`fx_api_url`、`fx_extract_mode`、`fx_rules_json` | 汇率来源：手动或接口、接口地址、按字段路径或正则取值、每个币种一条路径或正则 |
| `fx_rates_json` | 每种货币的当前汇率、时间与来源。**已同意**：并入，取代 `fx_snapshots` |
| `policy_json`、`guardrail_json`、`mcp_json` | 网关策略、护栏、MCP 三份配置，各占一列 |
| `ops_version`、`policy_version`、`guardrail_version`、`mcp_version` | 版本号，四段各记各的 |
| `updated_at_ms` | 修改时间 |

取代 `app_settings`（设置项与三份策略配置）、`fx_snapshots`，以及第一版的 `ops_settings` 与 `policy_configs`。设置页和网关策略页改的是同一行的不同列，所以版本号按段记：有人改护栏，不会让另一个正在改策略的人报冲突。汇率由每日任务更新，不动版本号。

**不保留**两个「默认限流参数」（`default_tokens_per_minute`、`default_concurrency`）：界面上能改，没有代码读，密钥表也没有限速列；限速的真身在网关策略页，基座网关 1.7.0 只能给所有用户设同一档的每分钟限速，做不到逐密钥不同的限速（`api/src/l03_adapters/agentgateway/adapter.py:235`、`render.py:438-462`）。

### 运行

#### `gateway_usage_events` 用量事件（只追加；同时是成本流水与收费明细）

| 列 | 含义 |
|---|---|
| `event_id` | 主键，基座网关给的编号 |
| `started_at_ms`、`completed_at_ms`、`duration_ms`、`time_to_first_token_ms` | 开始、结束、耗时、首字延迟 |
| `http_status` | 状态码 |
| `requested_model` | 客户端请求的模型名，也就是公开模型名 |
| `public_model_id`、`public_model` | 公开模型。**新增** id 列，外键，删公开模型时级联删；名称只作当时的快照 |
| `upstream_model_id` | 请求上游模型对应的模型行。**新增**，外键，删上游模型时级联删 |
| `request_upstream_model`、`upstream_model` | 请求上游模型（**新增**，「归因修复」票）、应答上游模型 |
| `upstream_name` | 上游接入点的名字。**改动**：原来的 `provider` 列存的是协议名 |
| `api_key_id`、`api_key_name` | 连接密钥（**改动**：加外键，删密钥时置空）、密钥名称快照（**新增**） |
| `input_tokens`、`output_tokens`、`total_tokens`、`cache_read_tokens`、`cache_write_tokens` | 词元数，只在这一行记一遍 |
| `error`、`has_payload`、`is_stream`、`correlation_key`、`ingested_at_ms` | 错误、有没有原始附件、是否流式、关联键、入库时间 |
| `billed_at_ms`、`cost_status`、`cost_amount_micro`、`cost_currency` | 成本组，**并入**自 `cost_entries`。`billed_at_ms` 为空表示还没计费 |
| `charge_status`、`charge_amount_micro`、`charge_currency`、`charge_user_id` | 收费组，**并入**自 `charge_entries`。失败的请求没有收费，这一组为空 |

共 33 列。**删除** `raw_json`（挪到 `usage_event_payloads`）与原来两本账上的「价格版本」列。

做法不变：成本按进价算，花费按成本乘倍率算，余额流水照旧单独一张、只追加。计费在请求入库之后由后台补写成本与收费两组列；补写之前这两组为空，正好用来查「有用量但还没计费」的请求。

#### `usage_event_payloads` 用量事件的原始附件（新增，只追加，按保留期清理）

| 列 | 含义 |
|---|---|
| `event_id` | 主键，同时是外键，删用量事件时级联删 |
| `payload` | 原始内容。PostgreSQL 上用 JSONB，SQLite 上存文本 |
| `bytes`、`created_at_ms` | 字节数、入库时间 |

保留期默认同日志保留天数（30 天）。不放回用量事件的原因：原始附件平均 300 字节、最大 2 KB，比事件其余列加起来还大；单独放，用量事件的行保持窄，到期时按主键整行删除，不用改写热表。

#### `request_attempts` 尝试链（只追加，按保留期清理，列不变）

| 列 | 含义 |
|---|---|
| `correlation_key`、`attempt_no` | 联合主键：关联键、第几次尝试 |
| `upstream_ref`、`model` | 这一步打到的上游接入点、请求上游模型 |
| `status_code`、`error_type`、`error_message`、`outcome` | 状态码、错误类型、错误说明、结果 |
| `started_at_ms`、`duration_ms`、`recorded_at_ms` | 开始、耗时、记录时间 |
| `adapter_id` | 适配器标识 |

不与用量事件建外键，靠 `correlation_key` 关联。到达顺序决定的：尝试链是请求发生时实时推来的（`api/src/l05_service/attempts.py:48-87`），用量事件要等日志回流，约 60 秒之后；加了外键，先到的尝试链会被数据库拒掉。删除用量事件时（删模型引起），同一步里把同一条关联键的尝试删掉。

#### `ledger_entries` 余额流水（只追加，永不删除）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `user_id` | 用户，外键 |
| `kind` | 充值、扣费、退款、调整 |
| `delta_micro`、`balance_after_micro`、`currency` | 变动多少、变动后余额、币种 |
| `ref_type`、`ref_id` | 因为哪条记录产生的。**新增约束**：同一类、同一编号只能有一条，保证一条收费只对一条流水 |
| `note`、`created_by`、`created_at_ms` | 备注、操作人、时间 |

**新增**：数据库触发器禁止修改与删除，两种数据库都加。`ref_id` 指向用量事件，但不建外键，因为删模型时事件会删、流水要留。

#### `admin_sessions` 登录会话（不变）

| 列 | 含义 |
|---|---|
| `id`、`admin_id` | 主键、用户（外键） |
| `token_hash` | 令牌哈希，唯一。每个请求都要按它查一次，所以是表，不放进用户行 |
| `created_at_ms`、`expires_at_ms`、`revoked_at_ms`、`last_seen_at_ms` | 创建、到期、吊销、最近活动时间 |
| `user_agent`、`client_ip` | 登录时的浏览器与来源地址 |

#### `jobs` 后台任务（新增，每个任务一行）

| 列 | 含义 |
|---|---|
| `job` | 主键，任务名 |
| `cursor` | 游标（用量回流用到） |
| `last_run_at_ms`、`last_status` | 上次运行的时间与成败 |
| `consecutive_failures`、`next_run_at_ms` | 连续失败次数、下次运行时间（ADR-038 的失败退避） |
| `state_json` | 少量状态，例如每日检查「哪个问题已经提醒过」 |
| `recent_runs_json` | 最近若干次运行：起止、成败、说明、结果。每个任务最多留 50 条，每条只有一两百字节 |
| `updated_at_ms` | 修改时间 |

取代 `app_settings` 里的游标与「上次运行」标记，以及第一版的 `job_states` 与 `job_runs`。运行记录只在系统状态页按任务看最近几次，不需要按条件检索，所以放在任务行里。

### 记录

#### `config_revisions` 配置版本（只追加）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `trigger` | 人工保存、自动调整、回滚。**新增**（ADR-037、ADR-038） |
| `artifact`、`artifact_hash` | 渲染后的完整配置与哈希。**改动**：超出 `revision_keep_full` 的条目清空完整内容，只留摘要 |
| `adapter_id`、`operator`、`reason` | 适配器、操作人、原因 |
| `status` | 生效、被取代、失败 |
| `previous_revision_id` | 上一版，外键，删掉后置空 |
| `error_detail`、`validation_note`、`created_at_ms` | 失败说明、校验说明、时间 |

**删除** `app_settings` 里的 `active_revision` 指针：现行版本直接取这张表里状态为「生效」的那一条。

#### `audit_logs` 审计日志（只追加）

列不变：`id`、`actor`、`action`、`entity_type`、`entity_id`、`detail_json`、`created_at_ms`。**新增** `created_at_ms` 索引；每日清理任务按 `audit_retention_days` 删超期记录。

### 不占表的

**models.dev 快照**（**已同意**）：从 models.dev 拉回来的模型元数据，用于给上游模型补参数与价格。现在的做法是每天整表删除再整表写入，采用时整表读进内存按名字匹配（`api/src/l05_service/models_dev.py:176-210`、`:370-377`），从不与别的表关联。改成数据目录里的一个文件（`models-dev.json`），同步任务整体替换，采用时整体读入。

## 5. 关联清单

除下面三处，所有以 `_id` 结尾的列都是外键：

| 表与列 | 指向 | 删对方时 |
|---|---|---|
| `upstream_models.upstream_id` | 上游 | 跟着删 |
| `model_targets.public_model_id`、`upstream_model_id` | 公开模型、上游模型 | 跟着删 |
| `availability_rules` 的四个归属列 | 上游、上游模型、公开模型、成员 | 跟着删 |
| `users.role` | 角色的标识 | 有用户在用就拒绝删 |
| `users.parent_user_id` | 用户 | 有下级就拒绝删 |
| `api_keys.user_id` | 用户 | 跟着删 |
| `gateway_usage_events.public_model_id`、`upstream_model_id` | 公开模型、上游模型 | 跟着删 |
| `gateway_usage_events.api_key_id` | 连接密钥 | 置空，用量保留 |
| `gateway_usage_events.charge_user_id` | 用户 | 有收费就拒绝删 |
| `usage_event_payloads.event_id` | 用量事件 | 跟着删 |
| `ledger_entries.user_id` | 用户 | 有流水就拒绝删 |
| `admin_sessions.admin_id` | 用户 | 跟着删 |
| `config_revisions.previous_revision_id` | 配置版本 | 置空 |

不成外键的三处，各有原因：

| 位置 | 原因 |
|---|---|
| `request_attempts.correlation_key` 对用量事件 | 尝试链先到，见上 |
| `ledger_entries.ref_id` 对用量事件 | 流水要活得比事件长 |
| `audit_logs.entity_id` | 审计记的是历史，对象删了记录也要在 |

删除连带一览：删上游，跟着删它的上游模型、规则；删上游模型或公开模型，跟着删成员、规则、用量事件（再带走原始附件与同一条链的尝试）；删成员，跟着删挂在成员上的规则；删连接密钥，用量保留、密钥列置空。余额流水任何情况下都不删。数据量大时级联删除放到后台任务里做（ADR-033 的实施约束）。

## 6. 版本号加在哪

「写端点的并发保护范围」票裁定：全部可编辑的配置都防覆盖。落到表上是 8 张表的每一行带 `version`，`settings` 一行里分四段记：保存时带上打开页面时的版本号，对不上就拒绝。

`upstreams`、`upstream_models`、`public_models`、`availability_rules`、`users`、`api_keys`、`admin_roles`、`settings`。

`model_targets` 跟公开模型的版本号走，不单独加。

## 7. 效率

表结构层面为效率做的事：

| 做法 | 效果 |
|---|---|
| 一次请求一行：用量、成本、收费在同一行 | 日志页与报表不用把三张表连起来查；词元数只存一遍；每次请求少写两行 |
| 原始附件单独放 | 用量事件的行保持窄；到期按主键整行删，不改写热表 |
| JSON 列只放整体读取的内容 | 不用 JSON 做筛选与汇总，汇总仍在列上算（ADR-022） |
| 金额与单价用整数 | 没有浮点误差，比较与求和都是整数运算 |
| 设置一行、任务一行 | 读设置、读任务状态都是按主键取一行 |

每张会增长的表的上限：

| 表 | 上限 |
|---|---|
| `usage_event_payloads` | 同请求日志保留天数，默认 30 天 |
| `request_attempts` | 同上 |
| `audit_logs` | 审计日志保留天数，默认 180 天 |
| `config_revisions` | 保留完整内容的条数上限，默认 200 |
| `jobs.recent_runs_json` | 每个任务 50 条 |
| `gateway_usage_events`、`ledger_entries` | 长期保留，不设上限 |

索引随实际查询逐个定，归「性能专项的取舍」票，以本稿的表结构为准。

## 8. 核对到的事实

| 事实 | 落点 | 影响 |
|---|---|---|
| 设置页 8 个可改项里 4 个没有代码读：基准币、审计保留天数、两个默认限流参数 | 只有 `api/src/l05_service/settings_schema.py:68,111,145,156` 定义了它们 | 审计保留天数生效；两个限速项删掉；基准币改成报表币种 |
| 个人设置（主题、通知、简介）存在设置表里，键名是 `user_pref:<用户>` | `api/src/l06_api/routers_auth.py:168`、`:179-243` | 挪到 `users.preferences_json` |
| 通知三项只是保存，不投递（界面文案自己写着「仅保存偏好」） | `web/src/pages/settings.tsx:40-42` | 本稿不动，归「整齐批次」定去留 |
| 成本条目上的「价格版本」列，有缓存价时指向缓存价目行，没有时是空的；收费条目上恒为模型行的编号 | `api/src/l05_service/usage_ingest.py:418-431`、`:591` | 这列说明不了「当时按什么价算的」。价目并入模型行后删掉，金额以条目上的数为准 |
| 自建角色的标识允许 3 至 32 位，用户表的角色列只有 16 位 | `api/src/l05_service/roles.py:25`、`api/src/l04_repo/orm.py:204`、`:510` | 自建角色标识超过 16 位时，把这个角色分给用户，在 PostgreSQL 上会被拒（按 PostgreSQL 的规则推断，未实测）；SQLite 不检查长度，所以测试里看不到 |
| 尝试链先于用量事件到达 | `api/src/l05_service/attempts.py:48-87`、`api/src/l05_service/usage_pull.py`（第 20 行起的 `pull_once`；原先写的是 `l07_jobs/` 下的接线壳，2026-11-25 核对时更正） | ADR-033 第 2 条「外键绑定」做不到，改为关联键绑定 |
| 规则表用两个文本列指向四种对象 | `api/src/l05_service/availability.py:67-70` | 改成四个外键列，规则才能跟着模型一起被删 |
| `active_revision` 指针与配置版本表上的状态重复 | `api/src/l05_service/rollout.py:226-234` | 删指针 |
| 上游密钥的增删改测都是按上游走的接口，渲染按创建顺序给密钥编号，没有别的表引用密钥行 | `api/src/l06_api/routers_upstreams.py:121-243`、`api/src/l05_service/rendering.py:111-131` | 并入上游行 |
| 探测记录只有最近一条被读；逐步明细因为表里没有对应的列，被塞进了文本列 | `api/src/l05_service/upstream_ops.py:558-567`、`:800-807`；前端只读 `last_probe`（`web/src/pages/upstreams.tsx:328`） | 并入上游行，只留最近一次，明细直接放进 JSON |
| 汇率：后端有读写接口，前端没有任何调用 | `api/src/l06_api/routers_billing.py:188,202` | 并入设置行，在设置页上填 |
| models.dev 快照整表替换、整表读出 | `api/src/l05_service/models_dev.py:176-210`、`:370-377` | 改存文件 |
| `GET /admin/usage/daily` 没有前端调用方；`cost_daily` 没有任何读方 | 全仓检索 | 两张日聚合表删除，已裁决 |
| PostgreSQL 自带的全文检索对中文不切词，连续片段匹配要用它自带的 `pg_trgm` 扩展 | 按 PostgreSQL 文档推断，未实测 | 建库时要先建扩展，归「CI 与门禁自动化」票与实施波次 |

## 9. 四处合并（用户已同意）

这四处是 Lead 按用户「表要少」的方向定的，各自放弃了一点东西：

| 合并 | 放弃了什么 | Lead 的判断 |
|---|---|---|
| 上游密钥并入上游行 | 不能用一条 SQL 按密钥筛选 | 没有这种需求；上游最多 20 把密钥，随上游整体读写 |
| 探测记录只留最近一次 | 探测历史 | 历史除了最近一条从来没人读，却在一直增长 |
| 汇率并入设置行 | 汇率的历史记录 | 报表折算只用当前汇率；历史汇率没有用途 |
| models.dev 快照改存文件 | 不在数据库备份里 | 它是从外部拉回来的缓存，重新同步就能恢复 |

另有两处可以再并但没有并：原始附件放回用量事件（少 1 张），尝试链并入用量事件（少 1 张）。前者会让热表的行宽一倍以上、到期时要改写大量行；后者有一条请求对多次尝试、到达顺序不同两个障碍。Lead 建议保持分开。

## 10. 交给后续票的事

- **「CI 与门禁自动化」票**，三道防止表结构再变乱的闸门（Lead 提议）：
  1. 外键闸：每个以 `_id` 结尾的列必须是外键，例外只有 §5 的三处，写成白名单。
  2. 死表闸：每张表的模型类必须被仓储层以外的代码引用，只被仓储层引用的判为死表（`charge_prices` 就是这样留下的）。
  3. 表清单闸：数据模型文档里的表清单与代码里的表清单逐一对得上，对不上就失败。实施时本稿改进 `docs/`，作为 agent 改表结构时的唯一入口。
- **「性能专项的取舍」票**：以本稿为准定索引与聚合；原始附件表、全文索引的保留期与对照测试。
- **「列表接口分页与详情端点的契约收口」票**：成本条目、收费条目、缓存价目、汇率、`GET /admin/usage/daily` 这几组接口随表结构变化，对外形状由该票定。
- **「整齐批次」票**：两个默认限速设置项、个人设置里只存不用的三个通知项。

## 11. Lead 定的实施细节

- 全文索引：SQLite 用 FTS5（会多出一张虚表与几张影子表），PostgreSQL 用 `pg_trgm` 加 GIN 索引。索引对象是用量事件的文本列与原始附件。两种数据库用同一组语料与查询做对照测试。
- 汇率按对美元记（1 单位某货币折合多少美元），报表币种换算时经美元中转，这样换报表币种不用重录全部汇率。
- 余额扣减用一条原子更新语句完成，不动 `users.version`。
- 「四列恰好一列有值」的检查约束在两种数据库上写法不同，迁移文件按方言分支。
- 密钥测试与汇率同步是机器写入，改的是 JSON 列，不动上游行与设置行的版本号。
