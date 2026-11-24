# 目标表结构（十期重设计之后）

- 状态：提案稿，2026-11-24。来源是用户在「写端点的并发保护范围」票第一轮的批注：「每张配置表？我们现在打算设计多少张表？这轮如果全部优化完我们的表结构如何？都有哪些字段？是否应该有些采用宽表比较好」。
- 依据：已裁决的 ADR-031 至 ADR-038、「归因修复与历史回填」票。本稿新核对出来的代码事实在 §7，都标了落点。
- 读法：**新增**、**删除**、**改动** 都是相对现行表结构（`api/src/l04_repo/orm.py`，25 张表）说的。标 **待裁定** 的两项等用户第二轮答复；答复之前本稿不算定稿。
- 归属：表结构归 ADR-033（「迁移机制与表结构重设计幅度」票）；并发保护归「写端点的并发保护范围」票。

## 1. 一页总览

现行 25 张。只做已经裁决的改动，结果是 26 张。本稿建议再并掉 3 张，结果是 **23 张**。

| 去向 | 数量 | 表 |
|---|---|---|
| 删除 | 4 | `cost_daily`、`user_daily`（日聚合）、`charge_prices`（ADR-020 退役后没人读写的空表）、`app_settings`（拆开） |
| 新增 | 5 | `usage_event_payloads`、`ops_settings`、`policy_configs`、`job_states`、`job_runs` |
| 并掉（待裁定） | 3 | `upstream_prices` 并入上游模型行；`cost_entries`、`charge_entries` 并入用量事件 |

另有两类不算业务表：Alembic 自带的 `alembic_version`（记表结构现在是第几版），以及全文索引在 SQLite 里生成的几张索引表。

23 张分五组：

| 组 | 表 |
|---|---|
| 模型接入（7） | `upstreams`、`upstream_keys`、`upstream_models`、`public_models`、`model_targets`、`availability_rules`、`upstream_probes` |
| 用户与访问（4） | `users`、`api_keys`、`admin_roles`、`admin_sessions` |
| 运行事实（4） | `gateway_usage_events`、`usage_event_payloads`、`request_attempts`、`ledger_entries` |
| 设置（2） | `ops_settings`、`policy_configs` |
| 系统记录（6） | `config_revisions`、`audit_logs`、`fx_snapshots`、`model_dev_snapshots`、`job_states`、`job_runs` |

## 2. 通用约定

- 主键 `id` 是文本，生成方式不变。用量事件用基座网关给的 `event_id`。
- 时间一律毫秒时间戳，列名以 `_ms` 结尾。
- 金额与单价一律整数微单位（列名以 `_micro` 结尾），倍率用整数万分比，全库不出现带小数的列。
- 外键在两种数据库上都生效。删上游、上游模型、公开模型时由数据库级联删除，清单见 §5。
- 可编辑的行都带 `version`（版本号）与 `updated_at_ms`，范围见 §4。

## 3. 逐表字段

### 模型接入

#### `upstreams` 上游接入点（有版本号）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `name` | 上游标志，由接口地址生成、可手改，唯一 |
| `alias` | 展示名 |
| `base_url` | 接口地址 |
| `api_style` | 接口风格 |
| `transforms_json` | 请求改写配置 |
| `max_buffer_bytes` | 缓冲上限（字节） |
| `enabled` | 是否启用 |
| `version`、`updated_at_ms` | **新增** |
| `created_at_ms` | 创建时间 |

**删除** `api_key_enc`：ADR-026 之后不再写入的旧镜像列。

#### `upstream_keys` 上游密钥（有版本号）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `upstream_id` | 所属上游，外键，删上游时级联删 |
| `label` | 标签，展示用 |
| `key_enc`、`key_suffix` | 密钥密文、末几位 |
| `last_test_json`、`last_test_at_ms` | 这把密钥最近一次测试的结果与时间 |
| `version`、`updated_at_ms` | **新增** |
| `created_at_ms` | 创建时间 |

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
| `cache_read_per_1m_micro`、`cache_write_per_1m_micro` | 缓存读、缓存写的进价。**待裁定**：从 `upstream_prices` 并进来 |
| `version`、`updated_at_ms` | **新增** |
| `created_at_ms` | 创建时间 |

**删除** `cooldown_until_ms`（冷却投影列，规则表是唯一来源）。

一个模型的全部价格在这一行上。现在分两处：模型行三个列，缓存价在 `upstream_prices` 里按「单项一行」存（`api/src/l05_service/prices.py:3-8`）。

#### `public_models` 公开模型（有版本号）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `name` | 对外模型名，唯一 |
| `routing_mode` | 路由模式 |
| `enabled` | 是否启用 |
| `note` | 备注 |
| `auto_generated` | 是否由上游模型自动暴露生成 |
| `version`、`updated_at_ms` | **新增** |
| `created_at_ms` | 创建时间 |

**删除** `cooldown_until_ms`。

#### `model_targets` 公开模型的成员（不单独加版本号，跟公开模型走）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `public_model_id`、`upstream_model_id` | 哪个公开模型的哪个上游模型，两个外键都级联删 |
| `priority`、`weight`、`when_expr` | 优先级、同层权重、条件表达式 |
| `enabled` | 是否启用 |
| `created_at_ms` | 创建时间 |

**新增约束**：同一公开模型下成员不重复。成员是整页保存的，保存时核对的是公开模型的版本号。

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

**删除** `scope`、`scope_id`。现在是「范围类型加编号」两个文本列，指向四种对象，加不了外键（`api/src/l05_service/availability.py:67-70`）。改成四个外键列之后，删模型时规则由数据库一并删掉，与 ADR-033 第 4 条一致。

#### `upstream_probes` 上游探测记录（只追加）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `upstream_id` | 所属上游。**改动**：加外键，删上游时级联删 |
| `kind`、`status` | 连通或发现、结果 |
| `http_status`、`latency_ms`、`message` | 状态码、耗时、说明 |
| `model_count`、`models_json` | 发现到的模型数与清单 |
| `tested_at_ms` | 测试时间 |

### 用户与访问

#### `users` 用户（有版本号）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `name` | 显示名 |
| `username` | 登录名，唯一 |
| `password_hash` | 口令哈希 |
| `balance_micro` | 余额 |
| `role` | 角色标识。**改动**：长度从 16 位改成 32 位，加外键指向 `admin_roles.key` |
| `parent_user_id` | 上级用户，外键 |
| `status` | 状态 |
| `preferences_json` | 个人设置（主题、通知、简介）。**新增**：现在存在 `app_settings` 的 `user_pref:<用户>` 键里（`api/src/l06_api/routers_auth.py:168`） |
| `version` | **新增**。余额扣减不动版本号，否则用户一有流量，管理员改这个用户就总报冲突 |
| `created_at_ms`、`updated_at_ms` | 创建、修改时间 |

**删除** `admin_user_id`（ADR-019 退役的旧列）。

#### `api_keys` 连接密钥（有版本号）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `user_id` | 所属用户，外键 |
| `name` | 密钥名，同一用户下唯一（**新增约束**） |
| `prefix`、`key_suffix` | 前缀、末几位，展示用 |
| `key_hash` | 哈希，唯一 |
| `key_enc` | 密文 |
| `status` | 状态 |
| `last_used_at_ms` | 最近使用时间 |
| `version`、`updated_at_ms` | **新增** |
| `created_at_ms` | 创建时间 |

#### `admin_roles` 角色（有版本号）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `key` | 角色标识，唯一 |
| `name` | 角色名，唯一（**新增约束**，现在只靠代码保证） |
| `description` | 说明 |
| `builtin`、`all_permissions` | 是否内置、是否拥有全部权限 |
| `permissions_json` | 权限键清单 |
| `version` | **新增** |
| `created_at_ms`、`updated_at_ms` | 创建、修改时间 |

#### `admin_sessions` 登录会话（不变）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `admin_id` | 用户，外键 |
| `token_hash` | 令牌哈希，唯一 |
| `created_at_ms`、`expires_at_ms`、`revoked_at_ms`、`last_seen_at_ms` | 创建、到期、吊销、最近活动时间 |
| `user_agent`、`client_ip` | 登录时的浏览器与来源地址 |

### 运行事实

#### `gateway_usage_events` 用量事件（只追加；**待裁定**合并后同时是成本流水与收费明细）

| 列 | 含义 |
|---|---|
| `event_id` | 主键，基座网关给的编号 |
| `started_at_ms`、`completed_at_ms`、`duration_ms`、`time_to_first_token_ms` | 开始、结束、耗时、首字延迟 |
| `http_status` | 状态码 |
| `requested_model` | 客户端请求的模型名，也就是公开模型名 |
| `public_model_id`、`public_model` | 公开模型。**新增** id 列，外键，删公开模型时级联删；名称只作当时的快照 |
| `upstream_model_id` | 请求上游模型对应的模型行。**新增**，外键，删上游模型时级联删 |
| `request_upstream_model` | 请求上游模型。**新增**（「归因修复」票） |
| `upstream_model` | 应答上游模型 |
| `upstream_name` | 上游接入点的名字。**改动**：原来的 `provider` 列存的是协议名 |
| `api_key_id` | 连接密钥。**改动**：加外键，删密钥时置空，用量保留 |
| `api_key_name` | 密钥名称快照。**新增**，删了密钥也还看得出是哪把 |
| `input_tokens`、`output_tokens`、`total_tokens`、`cache_read_tokens`、`cache_write_tokens` | 词元数 |
| `error`、`has_payload`、`is_stream`、`correlation_key`、`ingested_at_ms` | 错误、有没有原始附件、是否流式、关联键、入库时间 |
| `billed_at_ms`、`cost_status`、`cost_amount_micro`、`cost_currency` | 成本组。**待裁定**：从 `cost_entries` 并进来。`billed_at_ms` 为空表示还没计费 |
| `charge_status`、`charge_amount_micro`、`charge_currency`、`charge_user_id` | 收费组。**待裁定**：从 `charge_entries` 并进来。失败的请求没有收费，这一组为空 |

**删除** `raw_json`，挪到 `usage_event_payloads`。

合并之后约 33 列。成本与收费的做法不变：成本按进价算，花费按成本乘倍率算，余额流水照旧单独一张、只追加。三张表原来的「价格版本」列不保留：价目并入模型行之后没有价格版本，条目上的金额就是当时算出来的数。

如果不合并（用户不采纳），`cost_entries`、`charge_entries` 保留，按 ADR-033 第 1 条加 id 外键，词元数与时间照旧各记一遍。

#### `usage_event_payloads` 用量事件的原始附件（新增，只追加，按保留期清理）

| 列 | 含义 |
|---|---|
| `event_id` | 主键，同时是外键，删用量事件时级联删 |
| `payload` | 原始内容。PostgreSQL 上用 JSONB，SQLite 上存文本 |
| `bytes` | 字节数 |
| `created_at_ms` | 入库时间 |

保留期默认同日志保留天数（30 天），超期由每日清理任务删除。事件本身长期保留。

#### `request_attempts` 尝试链（只追加，按保留期清理，列不变）

| 列 | 含义 |
|---|---|
| `correlation_key`、`attempt_no` | 联合主键：关联键、第几次尝试 |
| `upstream_ref`、`model` | 这一步打到的上游接入点、请求上游模型 |
| `status_code`、`error_type`、`error_message`、`outcome` | 状态码、错误类型、错误说明、结果 |
| `started_at_ms`、`duration_ms`、`recorded_at_ms` | 开始、耗时、记录时间 |
| `adapter_id` | 适配器标识 |

**更正 ADR-033 第 2 条**：尝试链与用量事件之间不加外键，靠 `correlation_key` 关联。原因是到达顺序：尝试链是请求发生时实时推来的（`api/src/l05_service/attempts.py:48-87`），用量事件要等日志回流，约 60 秒之后（`api/src/l07_jobs/usage_pull.py`）。加了外键，先到的尝试链会被数据库拒掉。删除用量事件时（删模型引起），同一步里把同一条关联键的尝试删掉。

#### `ledger_entries` 余额流水（只追加，永不删除）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `user_id` | 用户，外键 |
| `kind` | 充值、扣费、退款、调整 |
| `delta_micro`、`balance_after_micro` | 变动多少、变动后余额 |
| `currency` | 币种 |
| `ref_type`、`ref_id` | 因为哪条记录产生的。**新增约束**：同一类、同一编号只能有一条，保证一条收费只对一条流水 |
| `note`、`created_by` | 备注、操作人 |
| `created_at_ms` | 时间 |

**新增**：数据库触发器禁止修改与删除，两种数据库都加。

### 设置

#### `ops_settings` 运营设置（新增，只有一行，整页保存，有版本号）

一行宽表，每个设置项一列。类型与取值范围由数据库把守，读一次取到整页。

| 列 | 含义 |
|---|---|
| `id` | 固定为 1 |
| `report_currency` | 报表币种，默认美元（取代现在没人读的「基准币」） |
| `timezone` | 展示时区 |
| `log_retention_days` | 请求日志保留天数 |
| `audit_retention_days` | 审计日志保留天数。**改动**：让它生效，现在界面上能改但没有代码读 |
| `payload_logging` | 请求正文记录：只记元数据，或连正文一起记。改它要下发 |
| `gateway_base_url` | 公网连接地址 |
| `revision_keep_full` | 配置版本保留完整内容的上限，默认 200（ADR-037） |
| `fx_mode`、`fx_api_url`、`fx_extract_mode`、`fx_rules_json` | 汇率来源：手动或接口；接口地址；按字段路径或正则取值；每个币种一条路径或正则（ADR-033 第 9 条） |
| `version`、`updated_at_ms` | 版本号、修改时间 |

**不保留**两个「默认限流参数」（`default_tokens_per_minute`、`default_concurrency`）：界面上能改，没有代码读，密钥表也没有限速列；基座网关 1.7.0 只支持全局限速，做不到逐密钥限速（`api/src/l03_adapters/agentgateway/adapter.py:235`）。

#### `policy_configs` 策略配置（新增，三行，每行有版本号）

| 列 | 含义 |
|---|---|
| `kind` | 主键：策略、护栏、MCP 三类各一行 |
| `content_json` | 配置内容 |
| `version`、`updated_at_ms` | 版本号、修改时间 |

三类配置各自保存、各自下发，所以各占一行，不合到一行。配置的历史由 `config_revisions` 负责，这里不留历史。

### 系统记录

#### `config_revisions` 配置版本（只追加）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `trigger` | 人工保存、自动调整、回滚。**新增**（ADR-037、ADR-038） |
| `artifact`、`artifact_hash` | 渲染后的完整配置与哈希。**改动**：超出 `revision_keep_full` 的条目清空完整内容，只留摘要 |
| `adapter_id`、`operator`、`reason` | 适配器、操作人、原因 |
| `status` | 生效、被取代、失败 |
| `previous_revision_id` | 上一版，外键，删掉后置空 |
| `error_detail`、`validation_note` | 失败说明、校验说明 |
| `created_at_ms` | 时间 |

**删除** `app_settings` 里的 `active_revision` 指针（`api/src/l05_service/rollout.py:229-234`）：现行版本直接取这张表里状态为「生效」的那一条。

#### `audit_logs` 审计日志（只追加）

列不变：`id`、`actor`、`action`、`entity_type`、`entity_id`、`detail_json`、`created_at_ms`。**新增** `created_at_ms` 索引；每日清理任务按 `audit_retention_days` 删超期记录。

#### `fx_snapshots` 汇率（只追加，列不变）

`currency`、`as_of_ms`（联合主键）、`rate_micro`、`source`（手动或接口）、`created_at_ms`。

#### `model_dev_snapshots` models.dev 快照（整体替换，不变）

`provider`、`model`（联合主键）、`params_json`、`pricing_json`、`fetched_at_ms`。

#### `job_states` 任务游标与状态（新增）

| 列 | 含义 |
|---|---|
| `job` | 主键，任务名 |
| `cursor` | 游标（用量回流用到） |
| `last_run_at_ms` | 上次运行时间 |
| `consecutive_failures`、`next_run_at_ms` | 连续失败次数、下次运行时间（ADR-038 的失败退避） |
| `state_json` | 少量状态，例如每日检查「哪个问题已经提醒过」 |
| `updated_at_ms` | 修改时间 |

取代 `app_settings` 里的 `usage_cursor`、四个「上次运行」标记和两个每日检查状态键。

#### `job_runs` 任务运行历史（新增，只追加）

| 列 | 含义 |
|---|---|
| `id` | 主键 |
| `job` | 任务名 |
| `started_at_ms`、`finished_at_ms` | 起止时间 |
| `status`、`message` | 成功或失败、说明 |
| `result_json` | 这次运行的结果，例如每日检查发现了什么 |

系统状态页从这里读运行历史（ADR-038）。

## 4. 版本号加在哪

「写端点的并发保护范围」票第一轮裁定：全部可编辑的配置都防覆盖。落到表上，是下面 10 张表的每一行带 `version`，保存时带上打开页面时的版本号，对不上就拒绝：

`upstreams`、`upstream_keys`、`upstream_models`、`public_models`、`availability_rules`、`users`、`api_keys`、`admin_roles`、`ops_settings`、`policy_configs`。

`model_targets` 跟公开模型的版本号走，不单独加。其余 12 张是只追加的记录或缓存，不需要。

## 5. 删除时怎么连带

| 删什么 | 数据库跟着删什么 |
|---|---|
| 上游 | 上游密钥、上游模型、探测记录、挂在上游上的规则 |
| 上游模型 | 成员、规则、它的用量事件（连带原始附件与同一条链的尝试） |
| 公开模型 | 成员、规则、它的用量事件（连带原始附件与同一条链的尝试） |
| 成员 | 挂在成员上的规则 |
| 连接密钥 | 不删任何记录，用量事件上的密钥列置空，保留密钥名称快照 |

余额流水任何情况下都不删。数据量大时级联删除放到后台任务里做（ADR-033 的实施约束）。

## 6. 宽表取舍

| 候选 | 结论 | 理由 |
|---|---|---|
| 运营设置 | **采用**，一行宽表 | 设置项十来个、类型固定、整页保存。每个设置一列，类型和范围由数据库把守；现在的键值表每读一次都要解析一遍文本，还能写出没人认识的键 |
| 价目 | **采用**，并入上游模型行 | 一个模型的价现在是「模型行三个列，加价目表里按单项一行」两处。并成一行五个数，ADR-020 说的「模型行是现行权威」也就不再有缓存价这个例外 |
| 用量事件、成本流水、收费明细 | **建议采用**（待裁定） | 三张表一条对一条，日志与报表每次都要把它们连起来查；词元数在三张表各记一遍，同一个列名意思还不一样；归属要写三处。并成一张之后这些都不存在，删模型时的连带也只剩一条路径 |
| 策略配置 | 不采用，三行 | 三类配置各自保存、各自生效，挤到一行会让改护栏和改策略互相报冲突 |
| 上游、上游密钥、上游模型 | 不采用 | 上游只有一到三个，连表查询几乎没有成本；把上游名、地址抄到模型行反而多一处会对不上的数据 |
| 日聚合 | 不采用 | 已裁决删除。「同一件事记两遍」正是把金额抹零那个问题的来源 |
| 尝试链并入用量事件 | 不采用 | 一条请求对多次尝试，形状不一样；保留期也不一样（尝试链 30 天，事件长期保留） |

## 7. 这次核对新查到的事实

| 事实 | 落点 | 影响 |
|---|---|---|
| 设置页 8 个可改项里 4 个没有代码读：基准币、审计保留天数、两个默认限流参数 | 只有 `api/src/l05_service/settings_schema.py:68,111,145,156` 定义了它们，全库没有读的地方 | 审计保留天数让它生效；两个限速项从设置页删掉；基准币已在 ADR-033 改成报表币种 |
| 个人设置（主题、通知、简介）存在设置表里，键名是 `user_pref:<用户>` | `api/src/l06_api/routers_auth.py:168`、`:179-243` | 挪到 `users.preferences_json` |
| 通知三项只是保存，不投递（界面文案自己写着「仅保存偏好」） | `web/src/pages/settings.tsx:40-42` | 本稿不动，归「整齐批次」定去留 |
| 成本条目上的「价格版本」列，有缓存价时指向缓存价目行，没有时是空的；收费条目上恒为模型行的编号 | `api/src/l05_service/usage_ingest.py:418-431`、`:591` | 这列现在说明不了「当时按什么价算的」。价目并入模型行后删掉，金额以条目上的数为准 |
| 自建角色的标识允许 3 至 32 位，用户表的角色列只有 16 位 | `api/src/l05_service/roles.py:25`、`api/src/l04_repo/orm.py:204`、`:510` | 自建角色标识超过 16 位时，把这个角色分给用户，在 PostgreSQL 上会被拒（按 PostgreSQL 的规则推断，未实测）；SQLite 不检查长度，所以测试里看不到。角色列改成 32 位 |
| 尝试链先于用量事件到达 | `api/src/l05_service/attempts.py:48-87`、`api/src/l07_jobs/usage_pull.py` | ADR-033 第 2 条「外键绑定」做不到，改为关联键绑定 |
| 规则表用两个文本列指向四种对象 | `api/src/l05_service/availability.py:67-70` | 改成四个外键列，规则才能跟着模型一起被删 |
| `active_revision` 指针与配置版本表上的状态重复 | `api/src/l05_service/rollout.py:226-234` | 删指针 |
| PostgreSQL 自带的全文检索对中文不切词，连续片段匹配要用它自带的 `pg_trgm` 扩展 | 按 PostgreSQL 文档推断，未实测 | 建库时要先建扩展，归「CI 与门禁自动化」票与实施波次 |

## 8. 待裁定

1. 用量事件、成本流水、收费明细是否合成一张宽表。与 ADR-005、ADR-011、ADR-033 第 1 条里「两本账」的说法冲突，由用户定。
2. 价目是否并入上游模型行。与 ADR-020、ADR-030 的方向一致，采纳后在两条上补修订注记。
3. 接口幂等键表不建。「写端点的并发保护范围」票第一轮已裁定不做通用的幂等键；Lead 当时说「表先留着」，重新考虑后认为留一张空表与整齐相悖，以后要用时写一个迁移版本即可。

## 9. Lead 定的实施细节

- 全文索引：SQLite 用 FTS5（会多出一张虚表与几张影子表），PostgreSQL 用 `pg_trgm` 加 GIN 索引。索引对象是用量事件的文本列与原始附件。两种数据库用同一组语料与查询做对照测试。
- 汇率按对美元记（1 单位某货币折合多少美元），报表币种换算时经美元中转，这样换报表币种不用重录全部汇率。
- 探测记录与任务运行历史都会一直增长：探测记录每个上游只留最近 50 条，任务运行历史每个任务留最近 30 天，两个数都做成可配置。
- 余额扣减用一条原子更新语句完成，不动 `users.version`。
- 「四列恰好一列有值」的检查约束在两种数据库上写法不同，迁移文件按方言分支。
