# 决策记录（现行，ADR-001…ADR-107 连续编号）

## ADR-001 数据面用 agentgateway，控制面自研

- 状态：已定，沿用至今（原「建议 · 待评审」）

**背景**：Python 数据面每请求固定开销约 29ms，过载时吞吐塌陷；agentgateway 是 Rust 实现，原生带 failover、预算、限流、guarded 等 LLM 策略。

**决策**：agentgateway 以官方二进制形式作为数据面，**不 fork、不改源码、不改其内置 UI**；控制面用 Python 自研，只承担配置、账本、看板。

**理由**：

1. 热路径性能与稳定性交给原生实现，避免我们自己维护一个高并发转发器。
2. 不 fork 才能跟上游升级；fork 之后每次升级都是合并地狱。
3. 控制面是业务差异所在（定价、账本、权限、审计），自研才有价值。

**后果**：

- 放弃对热路径细节的控制；AG 的行为即契约，必须用测试钉住。
- 新增一个适配层（`l03_adapters`），它是唯一知道 AG 存在的地方。
- 升级门禁：二进制版本钉 + SQLite schema 断言 + 配置渲染回归 + 契约测试，四关全过才允许升级。

## ADR-002 三层命名，不留旧名别名

- 状态：已定，沿用至今（原「建议 · 待评审」）

**决策**：`Vendor` / `Upstream` / `UpstreamModel` 三层；对外模型叫 `PublicModel`；绑定关系叫 `ModelTarget`。旧名一律作废，不保留别名与兼容层。

**理由**：

- 「渠道 Channel」在业界指传输通道，我们实际指的是上游接入点，长期与「厂商」混淆。
- 「调用模型 / 调用名 / 调用串」三个词指同一件事，且在前后端含义还不一致。
- 新仓从零建立，改名成本最低；留别名等于两套词并存，半年后要再审计一次。

**修订注记（2026-11-21，W7 t03 / ADR-030）**：

- Vendor 层整体退役：「厂商」不再是领域实体，命名三层收缩为 `Upstream` / `UpstreamModel` /
  `PublicModel`；`vendors` 表、`vendors:*` 权限键与 `/admin/vendors` 路由删除。
- 本 ADR「不留别名与兼容层」的删除方向同样成立：旧厂商字段不做兼容查询，mock 库重置即新形态。

**后果**：旧文档里的 Channel / CallModel / 组合 等词全部失效；代码评审时出现旧名直接打回。

## ADR-003 路由：priority 分层 + 数据面同层选路

- 状态：已定，沿用至今（原「建议 · 待评审」）

**决策**：

1. `ModelTarget.priority` 为整数，**升序，越小越先**（与 AG 一致，字段名就叫 `priority`，不改叫 order）。
2. 同一 priority 的目标构成一层；**层内选路由数据面按健康分 + 延迟综合分决定**，控制面不参与。
3. 当前层全部降级，才进入下一层。
4. v1 不做：组合嵌套、轮次、同层权重。

**依据**（AG 原文，`src/schema/config.md:5933-5936`）：

> failover enables priority-based selection of the target model. Within a priority level, the best provider is selected by a composite score factoring in health and latency. If all models within a priority level are degraded, requests will move o[n]...  targets are grouped by priority. Lower priority values are tried first.

这正是「跨层顺序故障转移 + 同层负载均衡」，**不需要我们实现路由器**：

- 跨层顺序 = priority 分组
- 同层负载均衡 = AG 的健康/延迟综合分
- 层全降级才下移 = AG 原生行为

**后果**：

- 控制面没有路由热路径，也没有「策略排序」需要同步。
- 代价：同层权重无法表达（failover 不支持 weight；weighted 是单层，会丢掉分层）。v1 接受。
- 代价：成本优先（cost）策略 v1 不支持；若将来要，走 conditional + callout，属二期。

## ADR-004 可用性只有两种措施：封禁与冷却（部分被 ADR-027 修订）

- 状态：已定（2026-11-18 架构评审 #8 裁定；原「建议 · 待评审」）

**修订注记（2026-11-20/21，W5 ticket 02/17）**：

- 术语：API/DB 枚举保留 `ban`，但 UI 与文档统一称「关闭」，不再使用「封禁」（ADR-018/术语表）。
- 公开模型冷却已取消：可用性措施只属上游模型，公开模型只有启停（ADR-025）。
- 本文「同一 scope 的托管规则与管理员规则可叠加、取最晚截止时间」的口径已被 **ADR-027 取代**：单次冷却与周期冷却互斥（409），解除只删一次性规则、周期规则保留。规则表单表唯一写入权威、投影列只作兼容观测的结论不变。

**修订注记（2026-11-24，十期「迁移机制与表结构重设计幅度」裁决；2026-11-27 已实施）**：投影列 `upstream_models.cooldown_until_ms` 与 `public_models.cooldown_until_ms` 随数据层重设计一并删除，规则表成为唯一来源。上条「投影列只作兼容观测的结论不变」与下文「规则和列都不删」自此时起作废；接口上的 `cooldown_until_ms` 参数仍然保留，只作为生成托管规则的输入，不再落到列上。

**决策**：用户可见与可操作的措施只有两种：

| 措施 | 语义 | 到期 | 是否出现在 /v1/models |
|---|---|---|---|
| 封禁 Ban | 永久不可用，直到人工启用 | 无 | 否 |
| 冷却 Cooldown | 临时不可用，自动恢复 | 有 | 是 |

冷却有两种形状，**不是第三种措施**：

- 一次性冷却：`expires_at` 一个时刻。
- 周期冷却（Schedule）：按日/周/月复发的时间窗。**保留，不因 UI 不做完整排期日历而取消。**

**唯一写入权威**：单表 `availability_rules(kind, scope, recurrence, expires_at, schedule_json, note)`。`api/src/l05_service/availability.py` 是深模块：`evaluate`/状态词表、规则增删改、投影同步都在这里；router 只做薄路由，渲染只读评估结果。

`upstream_models.cooldown_until_ms` / `public_models.cooldown_until_ms` 是规则表的**投影/缓存**，不是第二事实源：

- 模型页的冷却/解除（`PATCH /admin/upstream-models/{id}`、`PATCH /admin/public-models/{id}` 及批量 PATCH 的 `cooldown_until_ms`）写入一条确定性的托管规则（`rule_row_<hash>`，kind=cooldown, recurrence=once）；写路径统一调用投影同步函数。
- API 与渲染的读取只走评估器，不各自解释 `cooldown_until_ms`。同一 scope 的托管规则与管理员规则叠加，取仍生效的最晚截止时间（**W5 起作废：单次与周期互斥，见修订注记/ADR-027**）；存在托管规则时不再把投影列当作独立冷却来源（防止过期缓存延长冷却）。解除只删托管规则，不误删周期规则。
- 旧库只有未来 deadline、没有规则：启动时 `migrate_legacy_cooldowns` 幂等把 deadline 采纳为托管规则，过期列清零；不做破坏性 schema 迁移，规则和列都不删。

**状态词表**：`normal`（无措施）、`cooling`（冷却中，带当前窗口截止时刻）、`closed`（行被关闭，或封禁生效）；`closed` 优先。API 与渲染共用这组值，避免 UI 再自行推导「关闭优先于冷却」。

**生效方式**：渲染时把当前不可用的目标排除在下发配置之外。API 读路径即时评估，不依赖调度器；数据面仍由 `l07_jobs` 在边界重渲染。job 用 `rules_changed_since` 发现状态变化，覆盖一次性冷却到期**和周期窗口开启/关闭**，同步投影后下发新版本。

**理由**：AG 没有「人工让某个目标停一段时间」的原语，只能靠配置表达；而两套写入模型（规则表 + 行内列）会让控制台、API 与渲染对同一行给出不同答案。

**后果**：

- 封禁/冷却生效有秒级延迟（重渲染 + 热加载耗时）。
- 数据面因失败自动触发的熔断/降级**不落控制面库**，只在看板只读展示；不要试图把运行时状态同步回控制面。
- 投影列可能滞后一个调度周期，仅作兼容/观测；任何判定不得直接读它。
- 同一 scope 的托管规则与管理员的周期/一次性规则可叠加（**W5 起作废：互斥，见 ADR-027**）；周期规则是一等能力，不随 UI 是否提供完整排期日历而删除。

## ADR-005 用量与账本：不做影子对账

- 状态：已定，沿用至今（原「建议 · 待评审」）

**修订注记（2026-11-24，十期「迁移机制与表结构重设计幅度」裁决；2026-11-27 已实施）**：链路末尾的 `daily_aggregates` 是从未落地的名字。数据层重设计确定不再有预聚合的日表，按天汇总改为查询时现算，链路止于 `ledger_entries`。同日第二轮：`cost_entries` 并入 `gateway_usage_events`（成本组列），链路是「用量事件（含成本与收费）→ `ledger_entries`」。「每条账带 `price_version`」一句作废：金额在条目上冻结，不另存价格版本，见 ADR-011 的修订注记。

**决策**：新系统独立运行，没有与旧系统并行的过渡期，因此**不做影子对账/双写**。

链路：AG 请求日志（它自己的 SQLite）→ 控制面按游标增量拉取（幂等）→ `gateway_usage_events` → 按价格快照算钱 → `ledger_entries` → `daily_aggregates`。

**为什么这样也能保证账准**：

1. 事件只追加，`event_id` 幂等，重复拉取不会重复记账。
2. 每条账带 `price_version`，价格调整不重算历史。
3. 拉取游标 + 每次拉取的条目数落 `audit_logs`，可核对。

**后果**：AG 的 SQLite 成为用量单点，必须做备份与 schema 契约测试；AG 升级前先验证表结构。

## ADR-006 分层与编码规范

- 状态：已定，沿用至今（原「建议 · 待评审」）

**依赖方向**：只能指向编号更小的层（同层 import 合法）。`l03_adapters` 只允许 import `l01_core` / `l02_domain`，**禁止 import `l04_repo` / `l05_service`**；`l05_service` 只依赖 SPI 抽象，不 import 任何 driver。

**适配器由上层注入（S2 整改后）**：

- 唯一的构造点是组合层 `api/src/l06_api/adapter_factory.py` 的 `make_adapter(settings)`；`l06_api` 的 router 与 `l07_jobs` 调用它，再把实例传进 `build_render_plan(session, revision=..., adapter=...)`，下发与回滚分别走 `Rollout(session, adapter).apply(...)` / `.rollback(revision_id, ...)`。
- `l05_service` 只 import `l03_adapters.spi`（`DataPlaneAdapter` 协议与 `ValidationResult` 等数据类型），`from l03_adapters.registry import create` 只出现在 factory 里，`l05_service` 出现 `adapter_factory` 字样即视为越层。
- `ValidationResult` / `validate_gateway_ir` 从 `l03_adapters` **下沉**到 `api/src/l02_domain/validation.py`：`l02_domain` 不能反向 import `l03_adapters`，而校验结果类型必须与驱动共享，因此放在域层，`l03_adapters/spi.py` 重导出以保持同一类型身份。
- 用量拉取 `pull_once` 下沉到 `api/src/l05_service/usage_pull.py`：`l06_api` 不能 import `l07_jobs`，但运维要能手动触发拉取，所以实现放服务层、`l07_jobs` 只负责定时器接线。

**为什么**：适配层要被替换、要被测试替身替换；一旦它反向依赖业务层，就永远换不掉。

**编码**：

- 后端 Google Python Style；模块/函数/变量/数据库列全部 snake_case；公共 API 必须有类型注解；用 `X | None`。
- 前端与后端同一套依赖方向规则：页面组件不直接调适配层，只经 API。
- import-lint 已可执行，不是待办：`api/tests/test_import_layers.py` 用 AST 扫描 `src/` 全量文件，向上越层 import 即失败，并禁止 `l04_repo` / `l05_service` 的标识符出现 AG 名词（`agentgateway` / `cel` / `keyhash` / `virtualmodel`）；`api/tests/unit/test_layering_guards.py` 单独钉住 S2 的三条（`l05_service` 只能 import `l03_adapters.spi`、`l02_domain` 无适配层 import、`make_adapter` 只存在于 `l06_api`，且 `rendering.py` 不出现 `adapter_factory`）。跑 `pytest` 即执行，无需额外 CI 脚本。

## ADR-007 额度：预付余额 + 按用户令牌桶（推翻周期制）

- 状态：已定（2026-11-17 用户裁定）

**修订注记（2026-11-24，十期「迁移机制与表结构重设计幅度」裁决；2026-11-27 已实施）**：余额与账本流水是同一笔事实的两份记录，不再区分谁是「权威值」。每次变动在同一步里写流水（追加）和余额（原子加减），要么都成功，要么都不算；每日核对每个用户的余额与流水合计，对不上就告警，并按流水合计修正余额；流水只追加，不修改、不删除。删除上游或模型时历史跟着删，唯独余额流水保留。下文「用户余额为权威值」一句以本注记为准。

**修订注记（2026-11-24，十期「首装到第一次调通的最短路径」裁决；2026-11-27 已实施）**：「扣到 0 拒绝」一直没有实现。用户平台虽然把余额折算好放进了下发内容，适配层从不读它，基座网关里没有按余额的拦截，余额为负的用户可以一直调用。现改为：余额降到 0.01（记账币种，含）时，用户平台自动下发一次，把这个用户的连接密钥从下发内容里去掉，充值后恢复，最多滞后约一分钟。下文「数据面」一段的令牌桶做法以本注记为准。见 ADR-040。

**决策**：不做日/周/月/年周期。额度是**预付余额**：管理员分配或用户充值，用多少扣多少，扣到 0 拒绝。

**数据面**：`localRateLimit`，`key: apiKey.user_id`（metadata 拍平进 CEL）、`type: tokens`、`tokensPerFill: 0`、`maxTokens: 剩余余额`。多把 key 的 metadata 写同一个 user_id → 共享一个桶。

**控制面**：`ledger_entries` 记充值/扣减，用户余额为权威值；充值或对账时重渲染 `maxTokens`。

**为什么不是纯数据面**：桶是**令牌桶不是账本**，原文明确 buckets are local to one proxy instance 且按最少使用淘汰；进程重启或桶淘汰会让已用额度失效，无法单独承担钱。

**为什么不是纯控制面**：控制面不在请求热路径，做不到逐请求拦截。

**残余风险（UI 必须如实说明）**：桶淘汰/重启可能短暂恢复额度，最坏多花一个对账周期；USD 金额不做强制（`type` 只有 requests/tokens）。

## ADR-008 客户端密钥：加密存储、可反复复制、前端不可查看

- 状态：已定（2026-11-17 用户裁定）

**决策**：

1. 密钥明文**加密落库**（AES-GCM，密钥来自本机配置），可反复复制，不设「只显示一次」。
2. 列表/详情**永不返回明文**，只返回掩码（如 `sk-…7f3a`）与创建时间、最近使用时间。
3. 单独接口 `POST /admin/api-keys/{id}/reveal` 返回明文：仅 owner/admin 可调，写审计日志，前端点「复制」才触发。
4. 下发给 AG 的配置里**只放 sha256 哈希**（`keyHash`），明文不进数据面配置。

**理由**：用户可反复复制；同时避免明文出现在列表、日志、配置、备份里。

## ADR-009 改写动作词表统一为 create/update/delete

- 状态：已定（2026-11-17 用户裁定）

**决策**：请求头、请求体、响应头、响应体**共用同一套动词**：`create` / `update` / `overwrite` / `delete` / `copy` / `prepend` / `append` / `regex_replace` / `to_upper` / `to_lower`。`overwrite` 是不存在则创建、存在则替换的 upsert，补充 create/update 无法表达的覆盖语义。

- 取消 `set` / `add` / `remove` / `rename` 这套独立词汇；`rename` 由「copy + delete」两行表达，编辑器提供一键生成。
- 编译时映射到 AG 的 `add` / `set` / `remove` 与 CEL 字符串运算（见 `docs/contracts/transforms-compiler.md`）。

**理由**：用户不该为「改头」和「改体」学两套说法；`create/update` 也比 `set/add` 更直白（不存在/已存在语义不同）。

## ADR-010 P0 实验定下的硬约束（v1 不可违背）

- 状态：已定（依据 docs/experiments/P0-RESULTS.md，隔离实例实测）

| 结论 | 对 v1 的约束 |
|---|---|
| E1：默认**不做请求内跨 target 重试**，首个 500 原样回客户端；失败只改变后续请求选路 | 文案与产品承诺不得写「自动 failover 重试」；首个请求可能失败是已知行为 |
| E1b：连续失败后整层降级，后续请求才切走 | 熔断是数据面进程内行为，控制面不持久化 |
| E2：配置热加载生效，且不打断在飞 SSE | apply 用文件原子替换 + 热加载即可，无需重启 |
| E3：健康状态**仅进程内**，重启即清零 | Ban/Cooldown 必须控制面持久化，渲染时把目标剔除 |
| E4：internal 模型直连返回 404 `model_not_found`；认证失败是**纯文本 401** | 上游模型必须渲染为 internal，杜绝绕过路由；错误体解析要兼容纯文本；认证失败另进审计视图（ADR-046），响应体不变 |
| E5：`failover.targets[].model` **不能**指向 virtualModel，否则 validate 报错 | IR 必须把 public model 打平成多个 `llm.models[]` 条目 |
| E6：AG SQLite 4 表，`request_logs` 26 列（tokens/cost/gen_ai 模型/ttft/tpot/status/error） | 增量游标用 `started_at + id`；金额需控制面自建价格表 |
| E7：同层选择**非均匀**（实测约 2:1，偏置方向还会变）；跨层严格低值优先 | UI 只能写「按健康/延迟评分选择」，**不得**写「随机/轮询/均匀」 |
| E8：`--validate-only` 能抓语法/未知字段，但 **priority=0 被接受** | apply 前必须自校验 IR 不变量（priority ≥ 1 等） |
| E8：坏配置 reload 失败时旧配置继续服务 | apply 必须「校验 → 替换 → 读回确认」，失败自动回滚上一版 |
| E9：transforms 头/体全部生效；改 body 的 `model` 会改变后续选路，响应改写也会覆盖错误体 | **不改写语义做任何限制**：模型可改、错误体可改，由管理员自行负责；平台只在 UI 给出提示 |
| E10：Tokens 额度**先计费后拦截**（最多超一个请求）；无 modelCatalog 时 USD 完全不生效；reload 保留已用额度；重启清零 | 额度以控制面账本为准，AG 预算只当单实例兜底 |
| E11：`keyHash` 可用、hex 大小写不敏感、可与明文共存 | 下发只放 sha256，控制面自校验格式 |

**默认动作（W1 整改后只剩两条 header delete）**（不依赖用户配置，由 IR 的 `default_response_header_deletes` 在渲染时生效）：

1. 每个上游在用户规则**之后**追加两条响应头 `delete`：`server`、`x-powered-by`（避免泄露上游实现）。放在用户规则之后，是为了让管理员自己写的无条件兜底行仍然排在前面。
2. 响应改写**不再注入**任何默认条件：历史上注入过的 `response.code < 400` 守卫已删除，管理员的行原样生效，错误体是否一起改写由管理员自己决定。
3. 体改写**不禁止**任何路径（W2）：`model` / `stream` 也可以改；改 `model` 会改变后续选路、动 `stream` 可能破坏 SSE 帧，**这部分风险归管理员**，控制面只提示不拦截。`api/src/l02_domain/transforms_codec.py` 已删除这两个路径的黑名单（只保留路径形状校验）。

## ADR-011 上游成本与下游收费分账

- 状态：已定（2026-11-17 用户裁定）

**修订注记（2026-11-24，十期「迁移机制与表结构重设计幅度」裁决；2026-11-27 已实施）**：下表「结果」一列里的 `cost_daily` 与 `user_daily` 两张日聚合表随数据层重设计删除，按天汇总改为查询时即时计算（与 ADR-022 一致），链路止于 `cost_entries` 与 `ledger_entries`。`charge_prices` 退役、`upstream_prices` 只留缓存价，见 ADR-020。

**修订注记（2026-11-24，同日第二轮；2026-11-27 已实施）**：`cost_entries` 与 `charge_entries` 并入 `gateway_usage_events`，成为用量事件上的成本、收费两组列。「成本与收费是两个独立的金额流」的规则不变，任何页面仍不得把两者合并成一列，只是不再各占一张表。`upstream_prices` 并入 `upstream_models`（缓存读、缓存写两个单价），`charge_prices` 空表删除。「每条账带 `price_version_id`」作废：现行实现里这一列或为空、或指向缓存价目行、或只是模型行的编号，说明不了当时按什么价算；金额以条目上的数为准。汇率不再用 `fx_snapshots` 表，当前汇率存在设置行上。

**决策**：成本与收费是两个独立的金额流，各有价目表、结果表与报表，任何页面不得把两者合并成一列。

| 维度 | 成本 Cost | 收费 Charge |
|---|---|---|
| 方向 | 我们付给厂商 | 用户付给我们 |
| 价目 | `upstream_prices`（按 vendor+模型+计费项版本化） | `charge_prices`（按 public_model，markup 或 fixed） |
| 结果 | `cost_entries` → `cost_daily` | `charge_entries` → `ledger_entries` → `user_daily` |
| 用途 | 运营成本、毛利 | 扣余额、停机 |

**规则**：金额一律整数微单位；每条账带 `price_version_id`，改价不重算历史；未定价记 `unpriced` 而不是 0；跨币种折算用人工维护的 `fx_snapshots`。

**理由**：合并会让改价污染历史毛利、无法回答单用户盈亏、也无法解释「扣了用户 3 毛而我们花了 2 毛」。

详见 `docs/contracts/billing.md`。

## ADR-012 同层选路是 P2C，不是随机

- 状态：已定（2026-11-17 用户质疑后查证 AG 官方文档）

**事实**：AG 的同层负载均衡是 **Power of Two Choices（P2C）**：随机采两个目标，选当前更优的那个（结合健康与延迟）。所以实测约 2:1 是 P2C 的正常表现，不是「没做负载均衡」，也不是均匀随机。

**另外**：`llm.virtualModels[].routing.weighted.targets[].weight` 支持显式权重（默认 1），路由级 `backends[].weight` 也支持权重——如果将来要让管理员配权重，有原生原语可用。

**对 v1**：默认统一走 failover（同 priority 内 P2C），不暴露权重配置；UI 文案写「同层由 P2C 选择更优目标，不保证精确比例」。

## ADR-013 E12/E13/E9：额度充值、重试与 CEL 字符串能力的定论

- 状态：已定（隔离实例实测，证据 evidence/E12-*.md、E13）

### 额度（E12）

| 事实 | 结论 |
|---|---|
| `key: apiKey.metadata.user_id` 生效，同 user_id 的多把 key 共享同一个桶 | 按用户共享额度 **可做**（推翻我最早的说法） |
| `type: tokens` 按 prompt + completion 总量扣；响应头有 `x-ratelimit-limit/remaining/reset`，429 带 `retry-after` | 可观测，但「本次扣减量」需用相邻 remaining 差或 request_logs 推算 |
| `tokensPerFill: 0` 不补充、不报错、不退化为不限流 | 适合「一次性总量封顶」 |
| **热加载把 `maxTokens` 调大 = 桶容量重置为新 max**（已耗尽时等效满额） | **充值可行**：改 maxTokens + 热加载即可 |
| 已用额度重启清零；改无关字段不会重置桶；30k 个桶内未观察到 LRU 淘汰 | 持久性靠控制面账本 |

**决策 A（确认）**：**控制面账本为权威余额**（精确、持久、可审计），AG `localRateLimit` 只做单实例快速拦截；充值先记控制面账本，再把 `maxTokens` 同步为该用户剩余余额。只改 maxTokens、其余字段保持不变，接受「容量重置」语义。

**修订注记（2026-11-24，十期「首装到第一次调通的最短路径」裁决；2026-11-27 已实施）**：决策 A 里「基座网关按用户做快速拦截、把 maxTokens 同步为该用户剩余余额」没有落地。后来的实现不再给每个用户渲染余额桶，现行的限速是网关策略页上所有用户同一档的每分钟上限。按余额停用改由用户平台经下发实现，见 ADR-007 的修订注记与 ADR-040。基座网关原生的按密钥预算留作以后的实时兜底，它的限制见 ADR-040。

### 重试（E13）

**AG v1.7.0 的 LLM 配置面根本不接受 `retry`**：`llm.policies.retry` 与 `llm.models[].retry` 均 validate 失败（unknown field）。`RetryPolicy` 只出现在通用 HTTP 路由/后端策略里，不在 `LocalLLMPolicy` 属性中。

**决策 B（确认）**：ADR-010 的「非请求内重试」表述成立并写死；v1 不实现、不承诺请求级重试。若将来要做，只能控制面自建（需处理幂等与流式缓冲）。

### CEL 字符串能力（E9 追加）

实测在 `transformations.request.set` 里全部可用：`regexReplace`、`regexReplaceAll`、`upperAscii`、`lowerAscii`、`replace`、`trim`，另有 `charAt/indexOf/lastIndexOf/join/split/substring/stripPrefix/stripSuffix`。

**结论**：改写规则的 `regex_replace` / `to_upper` / `to_lower` 全部可实现，**不需要置灰**。

- `regex_replace` 编译为 CEL 的 `regexReplaceAll(ref, regex, replacement)`：头规则作用在 `request.headers["K"]` / `response.headers["K"]`，体规则作用在字段引用上；`regex` 是正则表达式，替换的是**正则匹配结果**，不是固定文本。
- ADR-013 的旧结论（`regex_replace` 只有退化支持）已作废：`l03_adapters/agentgateway/transforms.py` 对头/体都生成 `regexReplaceAll(...)`，也不再附带任何「部分支持」提示；`api/tests/unit/test_transforms_compiler.py` 断言两侧都出现 `regexReplaceAll(`，并有独立用例断言旧提示文案不再产出。
- 注意 CEL 求值失败会静默跳过该字段，控制面只能做语法与变量静态校验。

## ADR-014 同层路由能力矩阵（简化 LLM 模式）

- 状态：已定（2026-11-17 用户提示后用 schema 逐条核对；依据 config.md:5929-5940、834-840）；已被 ADR-024 取代（渲染层迁移混合形态，ADR-024 明确推翻 ADR-014/015 的简化 llm 模式选型）

### 五种业界常见策略在 AG 简化模式下的落位

| 策略 | AG 是否支持 | 怎么落 |
|---|---|---|
| 优先级路由（主备/分层降级） | ✅ | `routing.failover.targets[].priority`，低值先；整层不可用才下移 |
| 权重路由 / 灰度 A-B | ✅ | `routing.weighted.targets[].weight`（相对比例、正整数）；`TargetSpec.weight` 默认 0 只是非 weighted 模式的占位，weighted 模式下必须显式给正整数 |
| 延迟路由 | ✅（内置，不可单独配） | P2C 评分已包含延迟与成功率的 EWMA，不暴露开关 |
| 轮询 / 最小连接数 | ❌ | 简化模式没有 round-robin / least-connections 选项，只有 P2C |
| 复杂度 / 任务类型匹配 | ✅ | `routing.conditional.targets[].when`（CEL，按序求值，末位可省 when） |
| 外部回调决策 | ✅ | `routing.callout`（调外部 HTTP 服务），v1 不做 |

### 两条硬约束

1. **routing 四选一，互斥**：`failover` / `weighted` / `conditional` / `callout` 只能选一种（v1 IR 只保留前三，`callout` 不纳入）。因此「跨层优先级兜底」与「同层静态权重」**不能同时存在**——engine 层没有嵌套虚拟模型的能力（E5：failover target 只能指向 `llm.models[]`，指向 virtualModel 会 validate 失败）。
2. **健康驱逐参数在简化模式不可配**：`health.unhealthyExpression` / `eviction.{duration,consecutiveFailures,healthThreshold,restoreHealth}` 只出现在 `binds[].listeners[].routes[].backends[].ai.policies` 层级；简化 `llm:` 模式只能用默认行为（实测约连续 2 次失败后驱逐）。要精细控制健康策略，未来必须切到完整 binds/routes 形态。

### v1 决策

- `PublicModel.routing.mode ∈ {failover, weighted, conditional}`（`api/src/l02_domain/ir.py:ROUTING_MODES` 只有这三个，`callout` 不纳入 IR），默认 `failover`。
- 选 `weighted` 或 `conditional` 时，UI 必须提示：**该模式没有跨层兜底**，且同层只按权重/条件选，不再有 P2C 健康降级保护。
- **weighted 的目标顺序由 IR 决定，不按权重排序（W4）**：`build_render_plan` 只在 failover 模式按 `priority` 升序，weighted 保留 builder 顺序；`render_config` 按 `public.targets` 原序输出 `routing.weighted.targets[]`。改 weight 不改变目标顺序，只改变权重值。
- **weight 是整数相对比例**（如 1 与 3 表示 1:3），必须 ≥ 1，不要求总和 100，不做归一化，渲染时原样下发。`validate_gateway_ir` 对 weighted 的 `weight <= 0` 报错、对 `priority ∉ {0,1}` 给 warning；对 failover 的 `weight != 0` 给 warning（该模式忽略 weight）。
- conditional 入口 v1 只在高级模式开放（要求写 CEL），不默认暴露。
- 轮询 / 最小连接：明确不支持，不做假实现。

### v2 渲染落地（ticket 07，2026-11-17 用 1.7 二进制验证）

- `llm.providers[]` / `llm.models[]` 是**数组**；v1 的 map 形状被二进制拒绝
  （`invalid type: map, expected a sequence`）。上游模型直接渲染为
  `llm.models[]`、默认 `visibility: internal`，不再按 target 打平成
  `mt_<id>` 键。
- priority 采用官方**数值小优先**：0 合法，控制面校验 `int >= 0`；同值成组，
  failover 稳定升序。旧系统「大值优先」迁移为 `maxPriority - N`。
- ADR-010 的两条默认响应头 delete 改挂在**每个 model** 的
  `responseHeaders`：`llm.policies.transformations` 是 untagged enum，普通
  request/response 与 conditional 不能同时出现；挂 model 后全局块可只放
  conditional。
- 1.7 没有 `retry`（`unknown field`）、`modelAliases`、`displayName`、
  `maxBufferSize` 配置面，适配器显式报错/warning，不静默丢。guardrails、
  promptCaching、cors、timeout、顶层 `mcp.targets[]/policies` 已渲染并通过
  `--validate-only`；MCP 运行期未验证。逐用户预付余额不能表达成每键
  maxTokens（E12），账本仍为权威。详见 `docs/contracts/ir-and-rendering.md`。

### 流式中断（与用户认知一致，已被 E1/E13 证实）

流式一旦吐出首个 chunk，网关不会也不能切到别的模型续传：响应头已提交、tokenizer/KV 状态不可拼接。切换只可能发生在「连接建立 / 首字节之前」。429/5xx 在首字节前会把该次请求记为失败，仅影响后续请求选路（E1），且 LLM 面没有 retry 原语（E13）。

## ADR-015 二期渲染契约与 priority 语义迁移

- 状态：已定（ticket 07/08/19 落地；AG 1.7.0 `--validate-only` 实测）

- `llm.providers[]` / `llm.models[]` 为数组形状；上游模型直接渲染为 `llm.models[]`，不再按 target 打平成 `mt_<id>`。
- priority 采用官方**数值小优先**，`int >= 0`（0 合法），同值成组、failover 稳定升序；旧库「大值优先」一次性翻转为 `maxPriority - N`。
- 迁移由 `api/scripts/migrate_priority_v2.py` 执行：dry-run 默认、`--apply` 写入并在 `app_settings` 打 `priority_semantics=v2` 标记；脚本幂等（已 v2 则 no-op）。seed 直接按 v2 写入并打标记，故新库再跑迁移无变化。
- `llm.policies.transformations` 是 untagged enum，普通请求/响应规则与 conditional 不能混写；默认响应头 delete 挂到每个 model 的 `responseHeaders`。
- MCP 仅支持顶层 `mcp.targets[]`（sse/stdio）与 validate 级校验，运行期未验证；AG 1.7 无 `retry` 原语，v1 不承诺请求级重试。
- 渲染前做能力矩阵自检：目标 IR 含 adapter 不支持的能力时**拒绝下发**而不是静默丢弃（如未声明 MCP 支持却含 targets/policies）。

## ADR-016 字段级权限与金额可见性

- 状态：已定（ticket 03 落地，验收见 docs/ACCEPTANCE.md）

**修订注记（2026-11-24，十期「操作反馈与防呆规范」裁决；2026-11-27 已实施）**：客户在日志与看板里不显示上游渠道名、成本、毛利，尝试链里也不显示上游，只显示公开模型名、词元、状态码、耗时、自己的花费。「没有权限的字段在序列化前删掉」的做法不变，上游渠道名与尝试链里的上游信息也按同一做法处理。见 ADR-044。

**修订注记（2026-11-28 用户裁定；已实施 2026-11-28，见 `docs/plans/w10-w8-review-fixes.md` 甲-7、乙-7）**：写价格一律要 `billing:cost`。新建模型和单行改价本来就要；价目导入接口（`POST /api/v1/prices/import`，价目 JSON 导入和批量改价弹窗都走它）原来只要 `upstream_models:write`，补上 `billing:cost`。导出不变，仍只要 `upstream_models:read`，成本字段照旧由中央过滤裁掉。没有新增权限键。

- 权限矩阵 41 个键，`billing:cost` 控制成本/售价可见性、`billing:spend` 控制花费账单；内置 admin/agent/user 三角色，另有角色 CRUD；`owner/operator/viewer` 仅作 admin/agent/user 的输入别名。
- **后端在序列化前删键**：无权限字段直接缺键，不回 null。这样「无权限」与「未采集」不可混淆，也避免用 null 探测字段存在性。
- 前端用 `can()` 同源判断做展示兜底，未授权入口与列不渲染；`/cost`、`/revenue`、`/unpriced` 旧入口统一重定向到 `/bills` 对应分段。
- 普通用户直连旧路由只看到自己的账单与花费，看不到成本/毛利；后端对越权字段返回缺失而非 403 整体拒绝，保证页面可用。
- 不做审计员角色（二期裁定范围外）。

## ADR-017 计费口径：成本 × 倍率 = 花费；公开模型只读加权平均价

- 状态：已定（ticket 05/06/17 落地）

- 上游模型存 `cost_input_per_1m` / `cost_output_per_1m` 与 `markup`（默认 1.2），**花费 = 成本 × markup**；两本账（成本/花费）均按请求用量结算。
- 公开模型价只读展示：成员有效单价（各自成本 × 各自 markup）按 `weight` 加权平均；weighted 用 weight，failover/conditional 等权。它仅作参考，结算始终按实际命中成员的单价，不由公开模型价反推。
- 成本+花费合并为一列上下展示（`MoneyStack`），token 一律称「词元」；无 TTFA、无单条导出（二期裁定）。
- 改上游成本不自动改下游收费：markup 独立可调，价目页与模型页同源。

## ADR-018 导航按页面类型分组、术语与可用性收口

- 状态：已定（ticket 06/10/16/17 落地）；已被 ADR-023 取代（导航表与 /bills 重定向条目）；导航口径现由 ADR-041（侧栏 11 项）收口

- 导航四组（页面类型）：**常规** 全局概览/数据看板/使用日志/账单；**配置** 上游管理/模型管理/价目管理；**工具** 模型试验；**系统** 连接密钥/用户/管理员/策略/护栏/MCP/审计/配置版本/用户设置/运营设置。
- 术语：词元（token）、花费（spend）、连接密钥（原客户端密钥）、公开模型（原对外模型）、模型试验（原游乐场）；价目管理归「系统」组。
- 表格少分列：成本与花费合列、公开模型只读价合列，避免横向溢出。
- 可用性并入模型管理行内操作（关闭/启用/一次性冷却/解除）；**UI 提供紧凑的周期冷却编辑（重复方式+时间窗），不做完整排期日历；后端周期冷却（daily/weekly/monthly）完整保留**。旧 `/admin/availability-rules` 提供 POST/GET/PATCH/DELETE，周期规则由 API/规则层与模型页「周期」按钮管理，以 ADR-004 为准（2026-11-18 评审 #8 修正）。
- 登录默认 `admin / admin`（`.env` 的 `SLIPSTREAM_ADMIN_USERNAME` / `SLIPSTREAM_ADMIN_PASSWORD` 引导，ADR-019；2026-11-20 起加 `SLIPSTREAM_` 前缀）；演示数据使用中性厂商名（青岚云/nebula）。
- 看板三标签（柱形/面积/分流）+ 右侧成员详情 + 底部 7D/30D/365D 热力图。

## ADR-019 统一用户表：admin_users 并入 users

- 状态：已定（2026-11-19 用户裁定，推翻「控制台账号与 API 消费者分表」的既有实现）

**背景**：现行 `users`（API 消费者：余额/密钥/层级树）与 `admin_users`（控制台登录：username/密码/角色）两张表，靠 `users.admin_user_id` 关联。用户裁定：管理用户、代理用户、普通用户都是用户，只是赋予的权限不同才有角色之分。

**决策**：只保留一张 `users` 表——username（唯一、**不可修改**）、密码哈希、role、余额、层级、状态同在一行；角色沿用内置 admin/agent/user + 自定义角色；控制台访问 = 有角色且有密码。系统初始化只建一个全权限管理员，账号密码取 `.env` 的 `SLIPSTREAM_ADMIN_USERNAME` / `SLIPSTREAM_ADMIN_PASSWORD`，此后在界面修改即持久化，env 默认值不再生效。`admin_users` 表与 `users.admin_user_id` 关联退役。密码**必填**：本期不做注册/邀请页，用户统一在用户管理页创建，创建时生成 12 位随机默认密码（大小写+数字+符号），弹窗明文展示一次可复制；改密权限——管理员改所有人、代理用户改子树内用户、所有人可自助改自己（验旧密码），接口按 RBAC 权限键 + 用户层级双重校验。

**修订（2026-11-22，W7 t01/t07 收口）**：①内置角色 key 已随 W6 ticket 21 迁移为 `admin` / `customer`（客户）/ `reseller`（分销商），旧 key `user`/`agent` 不保留 alias；②落库硬约束收紧：任何路径（表单创建/导入/seed）落库后 `username` 与 `password_hash` 必非空——创建时仍按本 ADR 自动生成用户名与 12 位一次性密码，也可显式提供；③用户列表/树不再返回「类型」，前端删除「按 username 是否为空推导类型」分支（W7 spec C3/C4/C9：一张表、全员登录）；④连接密钥自助：customer 严格 self-only，admin/reseller 在可见子树内代签（B 方案，`apikeys:read/write` 配到两角色）。

**修订注记（2026-11-24，十期「客户与分销商的数据边界」裁决；2026-11-27 已实施）**：

1. **客户只看自己的。** 用量、日志、花费、账本、报表一律只含本人。上游渠道、网关策略、护栏与 MCP、审计日志、配置版本、运营设置、价目表不再对客户开放，内置 `customer` 角色相应去掉这些只读权限。此前「只读主数据/治理/价目」的客户定义以本注记为准。以「只保留」的清单为准：公开模型的读、账本的读、自己的花费、日志的读、报表的读、模型试验、连接密钥的读与写；可用性规则与流量变换的读权限也一并去掉。（2026-11-25 核对时补这一句，因为决策票里的「去掉」清单与这里的措辞不完全一样。）
2. **模型页对客户只列出已启用的公开模型与其售价**，被管理员关闭的不显示。
3. **分销商只能创建和维护客户。** 新增分销商或授予自建角色，只有管理用户可以做。
4. **分销商不能揭示子树客户已有连接密钥的明文。** 揭示仍然只有密钥属主与管理用户可调，与 ADR-008 一致；替客户新签密钥的能力不变。
5. **审计日志只有管理用户可看。**
6. **自建角色的数据范围由权限推出，不单独配置。** 含管理下级权限（查看用户或查看下级花费）的角色看自己与下级，其余只看自己；只有内置管理用户是全平台。
7. **界面不为客户或分销商单独设计入口。** 复用现有页面，没有权限的入口与列不显示（ADR-016 的 `can()` 口径），数据由后端按可见范围过滤；分销商对下级的管理也在现有的用户管理页里完成。
8. **`admins:read` 与 `admins:write` 两个从未被使用的权限键退役。**

**修订（2026-12-03，W10 UI 密码语义）**：改密权限收紧为两条明确路径：①本人改自己必须验证旧密码（`POST /api/v1/auth/change-password`）；②持有 `users:update` 的用户只能设置**严格后代**（不含自己）的新密码（`PUT /api/v1/users/{id}/password`），管理员的全域可见范围不再等于全域可改密。设置页不再提供独立自助改密，入口统一到用户管理（自己的行 + 顶部用户菜单）；随机密码重置与一次性随机密码展示退役，仅创建用户时保留 `initial_password`。根用户显示名由 `D` 改为 `Admin`，登录名仍由 `.env` 引导决定（默认 `admin`）；迁移 0009 只改根行显示名。

**理由**：一个用户不该因为「权限多」就变成两种实体；分表导致登录、充值、密钥、审计处处做两表 join。

**后果**：登录/会话/审计 actor 改指 `users`；41 权限键与字段级删键（ADR-016）机制不变；迁移脚本合并两表（username 冲突以 admin_users 为准）；ADR-018 的「登录默认」改为 .env 引导（`SLIPSTREAM_ADMIN_USERNAME` / `SLIPSTREAM_ADMIN_PASSWORD`，系统环境变量优先于 `.env`）。

## ADR-020 价格单源：模型行是现行权威

- 状态：已定（2026-11-19 用户裁定「对外价不独立维护，只有比例」，重申并落地 ADR-017）

**背景**：价格数据现存三处——`upstream_models` 行内 cost/markup 列（现行计费读这里）、`upstream_prices`/`charge_prices` 版本化表（ADR-011 设计）、`charge_prices` 的 markup 行（seed 写入）。三处并存导致展示与计费口径分裂。

**决策**：进价与倍率的**现行权威 = 模型行字段**（`cost_input_per_1m` / `cost_output_per_1m` / `markup`）；花费 = 成本 × 倍率；公开模型售价 = 成员加权只读派生，**不存在独立维护的对外价**。`charge_prices` 整书退役（读写在计费链路上全部删除）；`upstream_prices` 降级为历史快照与 JSON 导入导出载体，不再被计费读取——**唯一例外是缓存价**：cache_read / cache_write 不是模型行的列，仍从 `upstream_prices` 读当前价（item=cache_read / cache_write），取不到按 unpriced-cache 处理（缓存词元不计价，入/出仍照计）。账本 `price_version` 快照在结算时从模型行取值留档，改价不重算历史。

**理由**：三处一真二假不如一处真；ADR-017 已定 成本×倍率=花费，本次把存储口径收敛到同一处。缓存价留在书上是因为它没有可收敛的落点——模型行加两列会把「价格单源」变成两处。

**后果**：价目页 = 进价 + 倍率编辑 + 只读派生售价；JSON 导入导出覆盖进价与倍率，导入即改模型行；seed 只写缓存价两行（不再写 markup 行）；缓存价仍走 `/admin/prices/upstream`，但该端点只收 cache_read / cache_write。

**修订注记（2026-11-23，十期「归因修复与历史回填」裁决；2026-11-27 已实施）**：成本与花费按**请求上游模型**对应的模型行计价，连同服务该请求的上游渠道一起定位到唯一一行；上游在响应里报告的**应答上游模型**只作为事实记录，不参与计价、不作为报表维度，两者不一致时在使用日志里标「模型不一致」（词义见 GLOSSARY §1.4）。用量事件的公开模型归属以客户端请求的公开模型名为准。背景：现行实现把应答名当上游模型名去查找模型行，真实上游回报带日期的版本名时会找不到模型行；公开模型名与上游模型名不同时花费条目挂不到公开模型上。

**修订注记（2026-11-24，「写端点的并发保护范围」票第二轮；2026-11-27 已实施）**：缓存价并入模型行（缓存读、缓存写两个进价列），`upstream_prices` 表删除，「唯一例外」消失；`/admin/prices/upstream` 端点随之下线，缓存价在模型行上改。进价与倍率的列改成整数微单位与整数万分比，原来带小数的列在 SQLite 上实际按浮点存。上文「模型行加两列会把价格单源变成两处」的顾虑不成立：五个价格数都在模型行上，仍是一处。「账本 `price_version` 快照在结算时从模型行取值留档」作废，见 ADR-011 的修订注记。

**修订注记（2026-11-28 用户裁定；已实施 2026-11-28，见 `docs/plans/w10-w8-review-fixes.md` 甲-6、乙-6）**：批量改价要么都成功、要么都不算。一次批量改价是一个请求：任何一行校验不过、任何一行的版本号对不上（有人改过）、或者下发失败，整批都不算，界面写明是哪几行、为什么，已填的内容保留。只改一半、提示「部分完成」的做法取消。这一条只针对批量改价；ADR-027 里批量冷却、批量启停「不整体失败」的做法不变。

**修订注记（2026-12-04 用户裁定；已实施 2026-12-04）**：「模型不一致」的判定只看模型名最后一段（最后一个 `/` 之后）且不区分大小写。请求上游模型常带渠道前缀（`cbai/hy4-flash`、`9router/cbcn/hy4-flash`），上游应答回的却是裸模型名（`hy4-flash`）；有的上游还会改大小写（`MiniMax-M3.1-Flash`）。这两种都不是上游改写模型，标成不一致只会刷出假告警。计价口径不变：仍按请求上游模型归属。

## ADR-021 请求/响应正文日志：全局开关、默认关

- 状态：已定（2026-11-19 用户裁定）

**决策**：渲染器新增产出 `frontendPolicies.accessLog.database.llm`（`metadata` | `full`）；运营设置提供全局开关，**默认 metadata**（不存正文）。开启后日志详情可经新 API 读 `request_log_payloads`（`request_prompt_json` / `response_completion_json`）；正文随 `log_retention_days` 一并清理；开启时 UI 提示存储与敏感信息风险。

**理由**：AG 的开关是全局粒度（无按上游开关）；正文含用户 prompt，默认关是隐私与磁盘的保守默认。

**后果**：新增 payload 查询 API 与详情抽屉正文展示；渲染器与 SQLite schema 断言扩展；磁盘占用随流量线性增长，依赖 retention 清理兜底。

## ADR-022 报表聚合在 SQL 层，派生计算归前端

- 状态：已定（2026-11-19 用户裁定：后端只做数据对接与网关控制，计算交给浏览器）

**决策**：报表接口（overview/trend/timeseries/heatmap/flow/latency 及本轮新增的错误次数与比例、活跃分钟 RPM/TPM、P75）一律 SQL GROUP BY 聚合，百分位用 ORDER BY + OFFSET 取位；**禁止把区间明细全量载入 Python 循环**（现状 `aggregates.py` 的 build_timeseries 等正是如此，为看板卡顿的服务端根因）。比值/占比/格式化/环比等派生值在前端计算。

**理由**：数据库做分组是数据对接本职；Python 全量循环是把计算丢给后端；前端算展示派生值减少往返。

**后果**：`gateway_usage_events` 需按 `started_at_ms` 建索引；分位为多次轻量取位查询；ADR-005 链路描述中的 `daily_aggregates` 系未落地名。

**修订注记（2026-11-24，十期「迁移机制与表结构重设计幅度」裁决；2026-11-27 已实施）**：上句末尾「聚合以既有 `cost_daily`/`user_daily` 与 SQL 即时聚合为准」作废。两张日聚合表随数据层重设计删除，聚合只以 SQL 即时计算为准，按天汇总在查询时现算。

## ADR-023 三期信息架构重构

- 状态：已定（2026-11-19 用户裁定；相应推翻 ADR-018 导航表与 ADR-016 的 /bills 重定向条目）

**修订注记（2026-11-24，十期「信息架构与导航重排」裁决；2026-11-27 已实施）**：导航表以 ADR-041 为准。侧栏由四组 15 项收到四组 11 项：角色管理并入用户管理，配置版本并入网关策略，价目管理并入模型管理，用户设置挪到头像菜单并去掉其中的连接密钥分区。下文决策清单的第 1、3、4、5 条里关于页面归属的说法以 ADR-041 为准。

**决策清单**：

1. 全局概览 → **快速上手**（三步上手 + 网关连接信息 + 系统健康带；删今日概况与独立最近变更块）。
2. **账单页移除**：花费 → 用户设置·花费；充值/余额/流水 → 用户管理；待补价 → 价目管理「未配价」筛选；`/bills` 与 `/cost` `/revenue` `/unpriced` 重定向全删。
3. 策略 + 护栏 + MCP 合并为**「网关策略」单页三 Tab**（流量策略/护栏/MCP），共用 validate→保存→apply→版本留档；审计、配置版本保持独立页套统一列表规范。
4. 管理员页 → **角色管理**（角色 + 权限矩阵；控制台账号作为用户管理的一个 Tab，见 ADR-019）。
5. 价目管理保留重做（紧凑行高、批量编辑、JSON 导入导出，见 ADR-020）。
6. 上游（渠道）编辑器整页四 Tab：连接与模型 / 路由与映射 / 请求与响应 / 其他设置；协议自动探测（openai_chat → openai_responses → anthropic_messages → gemini）；无 slug 概念，名称默认由连接地址生成（如 `www-abc-com-8080`）可手改；优先级在路由与映射 Tab 的成员行。
   **修订（2026-11-21，W7 t03 / ADR-030）**：「厂商可选」作废——厂商域整体退役，上游名称只由连接地址生成（可手改，重名 422）；新增仅展示的 `alias` 字段（t04），不参与路由与数据面。
7. 术语：UI 全站「上游渠道」；「关闭/启用」替代封禁；周期冷却窗口期内启用 = 仅跳过当前窗口；密钥一用户多把（上限 50）；日志费用列三行「花费 / 本(成本) / 利(毛利率)」。
8. **每用户路由策略本期不做**（2026-11-19 用户裁定 R3-4）：AG 无 per-user 路由原语（策略挂模型/路由层，不挂用户），自建等于策略引擎，远期再议；用户设置本期只收偏好/习惯类配置。
9. 接口两维正交（R3-5）：协议风格（openai_chat / openai_responses / anthropic_messages / gemini + 自动探测依次试）× 接口类型（chat / embedding / rerank / image / video / audio / **systemone（AG 内置协议，E14b 实测）** / custom 自填路径透传）；常见接口面以 OpenRouter 为参考。

**后果**：导航收敛后的页数与路由数在 FRONTEND-PLAN 收口时更新；连接密钥表需加 name / last_used_at 列与删除端点。

## ADR-024 渲染层迁移混合形态（gateway 面 + 内部路由 retry）

- 状态：已定（2026-11-19 用户裁决；推翻 ADR-014/015 的简化 llm 模式选型；M2 落地修订为混合形态）

**背景**：简化模式无法表达请求内重试（E13：llm 面 retry 字段 validate 拒收）与 4xx 驱逐策略；用户裁定产品语义要求「主目标失败（400-599 可配置）→ 同请求内切同层 → 再切下一层 → 全败才报错」。E16 实证完整形态下 route 层 retry 真实作用于 LLM 流量（主 5xx+codes → 同请求切组，4/4 客户端 200）；E17 钉死三未测区（鉴权/流式+retry/token 列形状）。

**决策（M2 落地修订：混合形态）**：纯完整形态不可行——AG 1.7 路由仅匹配 path/method/query/header/host，读不到请求体里的 model；一个 route 只对应一个 AI 后端；AI 组无 weight。全走完整形态会让所有公开模型共用同一路径、body 不可区分，被塌缩成同一个后端（各模型的 failover 链/健康策略全部丢失）。故落地为**混合形态**：保留 `llm.models/virtualModels` 做模型路由与 failover/weighted/conditional 语义（组=同 priority 层沿用），网关面迁移 `gateways`+`llm.gateways`，请求内 retry 以顶层 `policies[]` 挂内部路由 `internal/llm:request`（E17-T3 真实上游 3/3 切备实证）。强制项（validate 拒绝违反）：每上游 key_file 必填（堵客户端 Authorization 透传上游）；baseUrl 必须绝对 http(s)；https 上游渲染 models[].tls.hostname；retry.codes 含 4xx 必须成对 health.unhealthyExpression+eviction.consecutiveFailures≥1（渲染层再兜底）。已知边界不变：首字节后不切备；request_logs 1 请求 1 行（路由链可视化不回归）；同层组内 P2C 概率性不能当保证。

**理由**：三重证据（E13 拒收 / E14 简化模式零重试 / E16 完整形态可实现）+ E17 三未测区全绿；适配层架构（ADR-001）使改动封在 l02 IR 加字段 + l03 重写，上层无感。

**后果**：M3 开放 /admin/policies 的 retry/health 配置面与 UI → M4 回归；usage.py 列映射不变（E17-T2-c 实测）；AG panic（outlierdetection SystemTime overflow，OR :free 429 触发）上报上游跟踪；ADR-014 简化模式选型相关条目由本 ADR 取代。

**后果修正（2026-11-20，E19 实测裁决）**：「路由链可视化不回归」修正为**可经 OTel Traces 实现、列为独立后续工单（M5，待立项）**：pinned 1.7.0 渲染 `frontendPolicies.tracing`（顶层 tracing 键属 xds 根、standalone 拒收）后，1 请求产生 1 server 根 span + 每次上游尝试 1 个 client span（含上游身份/逐次状态码/错误类型），根 span 带 retry.attempt，且 request_logs.trace_id/span_id 同步填充可与 span 树 join（9c5ad71）。1.7.0 的 accessLog upstreamCalls CEL 字段实测静默失效（文档宣称支持）——访问日志路线不可用；metrics 仅宏观无 endpoint 标签；agctl 不存在。M5 范围草案：AG 渲染 tracing（randomSampling 策略）→ 控制面常驻轻量 OTLP/HTTP 接收器 → 按 trace_id join 复原 attempts[] → 日志详情路由链展示；量产需采样/过滤。本批四期不含 M5。

**注记（2026-12-04，AG 1.8 升级）**：ADR-028 的访问日志路线在 1.8 已可用——逐次模型/状态/目标/错误写入 `attributes_json`，由用量回流补齐 `request_attempts`；1.7.0 的静默失效成为历史事实。详见 ADR-028 同日修订。

**注记（2026-11-21，W5 ticket 17）**：上条修正已由 ADR-028 落地——路由链改由适配器 loopback OTLP 归一化为 `RequestAttempt`，落 `request_attempts`，经 `GET /admin/logs/{event_id}/attempts` 暴露；系统级 OTLP 接收器、`trace_spans` 表与 `GET /admin/traces/{trace_id}` 均已删除。`request_logs` 1 请求 1 行不变，路由链可视化不再依赖 trace/span 存储（ADR-028）。

**修订注记（2026-12-04 用户裁定；实现见 `api/src/l02_domain/retry_codes.py`）**：`retry.codes` 从逐码枚举改为管理员原文 token 列表（`list[str]`，元素 `"429"` 或 `"500-504"`；限 400-599、start<=end）。保存/GET 往返保留 token 原文，渲染前由 `expand_retry_codes` 展开成排序去重的 u16 列表——E21 实测 AG 只收 u16：区间字符串、`"5xx"`、字符串单值均被 validate 拒绝，展开 `400-599`（200 个）则通过。校验仍在域层（语法 + 含 4xx 必须成对 health），前端改为逗号/空格分隔的自由输入，开关默认值 `["429","500-504"]` + `response.code == 429 || response.code >= 500`（consecutive_failures=1）。

## ADR-025 可用性措施归属上游模型，公开模型只有启停

- 状态：已定（2026-11-19 用户裁决；收窄 ADR-004「可用性并入模型管理」的适用面）

**背景**：模型管理页上游模型与公开模型两张表都放了 冷却/周期 按钮。用户指出业务动机只存在于上游模型：上游模型存在时段性贵价（有意避开某些时段）、临时屏蔽某个上游模型不参与路由等运营动作；公开模型只是对外别名，无冷却诉求。且「一次性冷却」与「周期冷却」本质都是冷却，分列两个按钮徒增噪音。

**决策**：① 可用性措施（一次性冷却、周期冷却、解除冷却）**只出现在上游模型**；公开模型行内只有 关闭/启用（+编辑、删除），编辑器合并「编辑+成员」为一个整页入口。② 冷却入口合并为单个「冷却」按钮，弹窗内以标签页切换「单次冷却 / 周期冷却」两种模式；单次冷却给 1/3/6/12/24/72 小时预设；周期冷却沿用现有紧凑编辑（重复方式+时间窗）。③ 上游模型行内操作配图标。

**理由**：归属错位会让运营在公开模型上误设冷却（实际生效的是成员引用的上游模型），语义混乱；合并入口减少认知负担；AG 数据面健康/驱逐本来就作用在上游后端一侧，语义自洽。

**后果**：models.tsx 公开模型表移除冷却/周期按钮及其弹窗；上游模型冷却 UI 重做为双模式弹窗；后端 availability API 不变（仍按 upstream_model_id 挂规则）；GLOSSARY §3 已同步。

**注记（2026-11-21，W5 ticket 02/17）**：冷却入口进一步收敛为行内单个「冷却」按钮（弹窗内切「单次/周期」），冷却中行内显示「解除」；周期规则在抽屉内紧凑编辑。单次与周期互斥、解除只删一次性规则、409 details 三键见 ADR-027；公开模型冷却写操作返回 422「公开模型不支持冷却：冷却只属于上游模型（ADR-025）」。

## ADR-026 多密钥平权：每把上游密钥展开为一个独立 AG 上游

- 状态：已定（2026-11-19 用户裁决；废除「主密钥」概念，推翻 upstream_keys.is_primary + upstreams.api_key_enc 镜像机制）

**背景**：控制面此前把「一个上游=一把生效密钥」焊死（provider 名=upstream.id、数据面只吃镜像主密钥、备用密钥是死库存）。用户裁定：用户给一个上游添加 ABC 3 把密钥，适配层就应展开成 3 个 AG 上游（每把一个 key_file），用户视角仍是一个上游。审计确认：AG/validate/渲染层对「同 baseUrl 多 provider、各挂不同 key_file」已支持且在生产配置跑通（zai-01/02/03 同 baseUrl 3 provider）；焊死点仅在 provider 命名、llm.models 引用与镜像逻辑三处。

**决策**：⑥（2026-11-20 补）空上游非法重申——创建必须至少一把密钥（后端 UpstreamCreate.api_key min_length=1 早已强制、前端 canSave 同门），密钥组至少保留一把（删空 409）；据此「匿名尝试」探测分支为死路径，随本 ADR 一并移除。① 密钥平权——每把密钥渲染为独立 provider（名 `{upstream_id}#{key_seq}`），路由参与为**同层平权分流**（AG P2C，坏密钥由健康驱逐淘汰；Q2a）。② 删除 is_primary 与镜像：`upstreams.api_key_enc` 退役（迁移清空）、`set_primary`/`rotate` 端点与「主密钥」UI 全部移除。③ 测试连接改**逐把测**，结果落在密钥行（失效标红）；获取上游模型用任一成功密钥。④ 冷却/关闭仍挂逻辑上游整体（作用于全部密钥 provider）。⑤ 展开语义（同名模型跨 provider 的 failover/分流）以 E18 实验钉死后合入；渲染/validate/契约/golden 同步更新。

**理由**：多账号密钥的价值就是分流与互备，锁死一把让其余 19 把成为摆设；AG 原生多 provider 使改动封在适配层（ADR-001），上层无感。

**后果**：upstream_ops.py 重写密钥 CRUD（去 mirror/rotate/set_primary）；rendering/render.py 加密钥维度展开；contract.ts 重生成（UpstreamKey 形状变化）；keys-panel UI 重做（失效标红+批量删除+去主密钥标记）；迁移脚本清空 api_key_enc；E18 实验先行。

**补记（ticket 16，2026-11-20）**：① is_primary 死列收口——ORM 字段已删，init_db 对旧库执行幂等的 `ALTER TABLE upstream_keys DROP COLUMN is_primary`（列不存在则跳过），不再「保留一版」；② 每轮成功下发后按当前 key_files 白名单清理受管 keys/ 目录内陈旧密钥文件（dry-run 可审计；目录外、非 .key、子目录不碰；失败只告警不阻断应用），历史遗留文件与「主密钥时代」文件名随之收口；③ E20 裁决（P0-RESULTS §E20）：AG 对 conditional targets 按 first-match 首条独占，多密钥若展开只有第一把有流量，故 conditional 每目标只展开首把密钥并打 warning（渲染日志 + 成员编辑器提示 + DELIVERY 已注明）——这是既定裁决而非遗漏，密钥平权/容错仅在 failover/weighted 生效；④ provider/上游模型 id 进入 provider 名与 keys/{id}#{seq}.key，validate 拒绝路径分隔符、Windows 保留字符、控制字符与非密钥序号形态的 #，保证跨平台文件名安全；⑤ 按密钥归因不可得——用量归因比较前剥去 provider 名 `#序号` 后缀，系统不按单把密钥分账（E18/E20 边界，DELIVERY「已知边界」同步）。

**修订注记（2026-11-24，「写端点的并发保护范围」票第二轮；2026-11-27 已实施）**：上游密钥不再单独成表，存为上游行里的一个列表（`upstreams.keys_json`，每把密钥一个元素，按创建时间排序，它在列表里的序号就是渲染用的 `#序号`）。密钥平权、逐把测试、至少保留一把这些规则都不变，只是密钥的新增、删除、测试改为改写上游行。并入的理由：没有任何表引用上游密钥，它只跟着上游走（见 ADR-033 第 12 条）。

**修订注记（2026-11-28 用户裁定；已实施 2026-11-28，见 `docs/plans/w10-w8-review-fixes.md` 甲-8）**：密钥批量删除改为整批成败。请求里有不存在的密钥，或者会把上游的密钥删光，整批回 409，一把都不删。第 ⑥ 条「至少保留一把」不变；原来全选时删到只剩一把、最后一把单独报错的做法取消。其中「全选时整批不删」是 Lead 按「删除收紧」套用到密钥上的，不是用户逐项点过的，交底里已标明可否决。

## ADR-027 冷却互斥与解除语义（取代 ADR-004 的叠加口径）

- 状态：已定（2026-11-20 ticket 02 落地；W5 规格 §2；取代 ADR-004「同一 scope 的托管规则与管理员的周期/一次性规则可叠加，取仍生效的最晚截止时间」）

**背景**：ADR-004 允许同一 scope 的托管一次性冷却与管理员的周期/一次性规则叠加取最晚。W4 把「单次冷却 / 周期冷却」做成两个入口后，叠加语义在 UI 上无法自解释：行内一个「冷却中」状态可能同时来自两套规则，「解除」「启用」该作用于哪一条没有唯一答案。W5 规格裁定两种形状互斥，并重定义「解除」。

**决策**：

1. **互斥**：同一 scope 的冷却两种形状互斥，写路径统一走 `availability.assert_cooldown_mode_available`。
   - 单次冷却生效期间：拒绝创建/改期周期冷却 → 409 `CONFLICT`「单次冷却生效期间不能创建或改期周期冷却；请先解除单次冷却」。
   - 周期冷却窗口生效期间（窗口尚未被 skip）：拒绝创建/改期单次冷却 → 409 `CONFLICT`「周期冷却窗口生效期间不能设置单次冷却；请等窗口结束或先跳过本窗口」。
   - 窗口外、窗口已被启用/解除跳过、或没有活跃周期窗口时，单次冷却可写。
2. **409 details 固定三键、两种形状**：恒为 `{blocking_rule_ids, cooldown_until_ms, window_end_ms}`。
   - 挡周期规则时（存在生效中的单次规则）：`cooldown_until_ms > 0`（阻塞单次规则的截止），`window_end_ms = 0`。
   - 挡单次规则时（存在活跃周期窗口）：`cooldown_until_ms = 0`，`window_end_ms = max(当前窗口结束)`。
   - 批量冷却/启停不整体失败：命中互斥的行进入 `failed[]`（`{id, code, message, details}`），其余行照常提交；启用时跳过的窗口汇总在 `window_skipped[]`。
3. **note-only 放行**：可用性规则 PATCH 只有在结构字段（`kind / scope / scope_id / recurrence / expires_at_ms / schedule_json`）实际变化时才重跑互斥校验；仅改 `note`、或重发相同值不算变化，照常通过。结构变更同时清除该规则的窗口例外（`skip_until_ms = 0`）。
4. **关闭不参与互斥**：`closed`（行 `enabled=false`，或历史 `ban` 规则）是独立措施；互斥只在 cooldown 之间生效，ban 规则不影响冷却写入。
5. **公开模型无冷却**：对公开模型写冷却（行 PATCH 携带 `cooldown_until_ms`，或 availability 规则 `scope=public_model, kind=cooldown`）→ 422 `VALIDATION_ERROR`「公开模型不支持冷却：冷却只属于上游模型（ADR-025）」。
6. **解除** = 删除当前生效的单次托管规则；若命中本 scope 的周期窗口，只写一次性例外 `skip_until_ms = 窗口结束`，**不删除周期规则**，下一窗口照常冷却——单条 PATCH/POST 在行体顶层返回 `window_skip: {rule_ids, skip_until_ms, message}`（无跳过为 null），批量启用返回 `window_skipped[]`。窗口内「启用」同样只跳过当前窗口。删除周期规则仍需显式确认。
7. **投影不是判定来源**：行 `cooldown_until_ms` 仍是规则表的投影/兼容观测值；规则表是唯一写入权威与判定来源，任何读取不得直接解释投影列（ADR-004 该结论不变）。
8. **写后立即下发**：模型行冷却/解除/启停写操作提交后主动 `Rollout.apply`（reason `model-cooldown` / `model-release` / `model-enable` / `model-disable`，`on_failure=keep-booked`），不等 job/人工 apply，修复「新建/删除规则不触发 `rules_changed_since`」。

**理由**：两种形状若可叠加，同一个「冷却中」状态就有两个互相独立的到期来源，解除与启用必须同时解释两条规则，「单按钮双模式」的 UI 也无法映射到唯一写路径。互斥把状态收敛为一个活跃冷却；details 三键让前端能定位阻塞规则并给出可操作提示（列阻塞规则 id 与截止时刻），而不是只显示一句文案。

**后果**：ADR-004 的叠加口径作废（规则表唯一写入权威、投影列语义不变）；UI 行内一个「冷却」按钮双模式、冷却中显示「解除」、周期规则只在抽屉内编辑（ADR-025 注记）；一次性冷却仍以确定性托管规则（`rule_row_<hash>`）落库，不新增第二事实源；「解除」不再清除规则表中的周期规则与已锚定的窗口例外。

**修订注记（2026-11-28 用户裁定；已实施 2026-11-28，见 `docs/plans/w10-w8-review-fixes.md` 甲-8、乙-8）**：第 2 条「批量冷却/启停不整体失败」照旧，只管启用、关闭、冷却、解除。批量删除不归这一条：批量删除上游模型、公开模型、上游渠道，改为要么都删、要么都不删。请求里有任何一行删不了（仍被引用）或已不存在，整批回 409 `CONFLICT`，一行都不删，文案里点名是哪几行、为什么。原来「删不掉的行进 `failed[]`，其余照删」的做法取消。单个删除不变。

## ADR-028 追踪归适配层：系统只存归一化请求尝试，不定义 OTel/接收器/span 表

- 状态：已定（2026-11-20 用户裁决；取代 M5-a 的系统级 OTLP 接收器与 trace_spans 设计）

**背景**：M5-a 把 OTLP/HTTP 接收器、wire-format 解码与 trace_spans 表做在系统层（l06/l05），日志详情直接读 span 树。用户指出这是架构错位：追踪是数据面适配层的职责，系统多一个 server、多一张 OTel 形状的表，会让「换掉 agentgateway、换 LiteLLM 或自研数据面」时上层与数据库都不变这个目标落空；数据库表应按系统自身需求设计。

**决策**：① 系统只定义领域对象「请求尝试链」：一次客户端请求的逐次上游尝试（attempt_no、upstream_ref、model、status_code、error_type、error_message、started_at_ms、duration_ms、outcome），落系统自有表 request_attempts（correlation_key + attempt_no 复合主键，按 correlation_key/started_at 索引），保留期与日志一致（30 天）。② 适配器 SPI 新增能力 observe.request_attempts 与 AttemptSink 端口（适配器把归一化尝试记录交给系统，批量 upsert 幂等）。③ AG 适配器在 l03_adapters/agentgateway/telemetry.py 内私有实现 OTLP/HTTP 接收、解码与映射：loopback 绑定、8MB 上限、白名单解码、端口占用降级、生命周期跟随应用；对外只暴露 attempts。上层不出现 OTLP/trace/span/attributes 概念。④ 删除系统级 trace_receiver.py、routers_traces.py、traces.py、trace_spans 表与系统设置页/网关策略页的 tracing host/port/randomSampling 配置；frontendPolicies.tracing 由 AG 适配器在接收器可用时自行渲染（随机采样固定 "true"），不再由系统策略配置。⑤ API：删除 GET /admin/traces/{trace_id}；新增 GET /admin/logs/{event_id}/attempts（返回归一化尝试，upstream_name 由系统解析）；日志列表增 attempts_count/has_attempts。前端路由链改读该端点。

**理由**：这样系统数据库与 API 只依赖「请求尝试」这一业务事实；AG 的 OTel 采集是适配器实现细节，未来其它适配器可用 callback/事件/DB 提供同一端口。历史 span 树本就不是业务需求，UI 要的是「第几轮、打到哪个上游、什么结果」。

**后果**：request_attempts 取代 trace_spans（旧表不迁移，历史路由链丢失）；l05/l06 不再 import OTel 接收器；AG 适配器仍会监听一个 loopback 端口（AG 1.7 只支持 push OTLP，E19 已证没有其它可靠的逐次尝试上游身份来源），这是适配器边界内的代价；若要求系统绝对零新增监听端口，只能放弃逐次尝试链。AG 能力矩阵以 observe.request_attempts 暴露，其它适配器无该能力时 UI 隐藏路由链。

**修订注记（2026-12-04，AG 1.8 逐轮事实）**：1.8 的 `accessLog.add` 能读 `upstreamCalls`，渲染层给每个模型注入 `X-Slipstream-Model`（当前上游模型名，CEL 字符串字面量），并追加 `attempt_models`/`attempt_status`/`attempt_targets`/`attempt_errors` 四个数组。适配器把数组归一化成 `UsageEvent.attempt_facts`，用量入库时按 correlation key 补 `request_attempts` 的模型/状态/访问点/错误；OTLP 仍负责时序，先到后到都不互相覆盖非空事实。1.8 的 `request_logs.error` 同时开始写连接失败详情（1.7 为 NULL），日志详情直接显示。关闭访问日志时不注入该头、不渲染这四个数组。

**修订注记（2026-12-04）**：`correlation_key` 由裸 `trace_id` 改为 `trace_id:根 span_id`。W3C trace context 允许客户端整会话复用同一 trace id（实测 opencode 连续多次独立请求共用 trace、span 各异），只按 trace 归并会把独立请求误算成同一次请求的多次重试（日志页「尝试 3 次」但每轮都 200）。适配器改为按 server 根 span 分组，`request_logs` 侧用同一根 span_id（AG 的 `request_logs.span_id`）拼键；无 span 的旧行退回裸 trace id。历史 attempts 行仍是裸 trace 键，不会与新日志 join，保留期后自然过期。

## ADR-029 系统与数据面边界：系统层只依赖标准接口与领域事实

- 状态：已定（2026-11-21，W6 ticket 01；把历史 PLAN 与 ADR-001/006 的口头原则升级为可执行契约）。ticket 06 收口复核（2026-11-21）：基线 8 条泄漏全部清零，import-lint 默认即强制（`--strict` 为等价别名），词表门禁扩展覆盖契约出参中性词表，legacy `gateway_usage_events.trace_id` 列退役。
- 关联：`docs/SYSTEM-BOUNDARY.md`（本 ADR 的可执行细则）、ADR-001（数据面用 agentgateway）、ADR-006（分层与依赖方向）、ADR-028（追踪归适配层）。

**背景**：W5 完成后，适配层是「唯一知道 agentgateway 的地方」这句话只存在于历史快照与未评审 ADR 中。系统 API 直接 import 适配器实现读取日志库、编译 transform；系统 job 直接清理数据面日志；系统服务持有并物化数据面密钥文件；核心 settings、健康与连接接口按某个网关的形状设计；系统表与对外契约出现数据面专有字段和文案。换 LiteLLM 或自研数据面时必须改系统层代码、表和契约，违背「系统独立于网关核心」的产品原则。W6 依据 `.scratch/w6/recon/architecture.md` 的 8 条红线立项，本 ADR 先把边界写成规范，再由后续票据逐条迁移实现。

**决策**：

1. **核心原则**：系统层只依赖标准接口（`l03_adapters.spi` + 注册表）与领域事实。系统层不得 import、拼写或推断具体数据面实现；具体 agentgateway 实现只出现在 `l03_adapters` 内及适配器工厂的构造点。
2. **判据**：如果某个字段、表、端口、路径、文案或磁盘格式在「换掉 agentgateway、改接 LiteLLM 或自研数据面」后必须修改，它就属于适配层；系统层只允许出现请求、模型、路由意图、金钱、权限与审计六类事实。
3. **系统事实白名单**：
   - 请求事实 `UsageEvent`：事件 id、起止/耗时、状态码、对外/上游模型、归因密钥、token 计数；
   - 尝试事实 `RequestAttempt`：correlation key、attempt_no、上游引用、模型、状态/错误、起止/耗时、outcome；
   - 路由意图：PublicModel、ModelTarget、priority/weight/when 的业务语义与可用性；
   - 金钱：cost/charge/margin、ledger、daily aggregate；
   - 权限与账号：用户、角色、会话、客户密钥元数据；
   - 审计与配置版本：revision id/operator/reason/status/hash/adapter_id/validation_note。
   系统表与对外字段使用中性词：usage event、request attempt、correlation key、availability、config revision。数据面列名、SQLite 文件名/路径、版本号、wire 属性名不得作为系统契约。
4. **适配层吸收清单**：数据面配置与命名空间、协议/端点/端口、客户端调用契约、采集与遥测生命周期、日志存储与 payload 读取、日志保留清理、transform/CEL 编译与预览、凭据物化/清理/磁盘格式、能力词表与用户文案、健康与版本语义。系统只持有凭据元数据与意图。
5. **标准端口**（`DataPlaneAdapter`）：`read_log_payload`、`prune_logs`、`preview_transforms`、`materialize_credentials`、`client_contract`、`capability_note`；`AttemptSink` 与 `start_telemetry`/`stop_telemetry` 生命周期同属 SPI 契约。上层只调用端口，不复制适配器知识。W8 复审补充：transform 样例回放与编译预览同属适配层语义，以 `replay_transform_sample` 端口暴露。
6. **依赖方向与 import**：`l06_api`/`l07_jobs` 可依赖 `l05_service`、`l04_repo`、`l02_domain`、`l01_core` 与 `l03_adapters.spi`/`registry`；`l05_service` 只可 import `l03_adapters.spi`；`l02_domain` 不得 import `l03_adapters`。注册表负责适配器实例化与遥测生命周期，系统组合根不得按适配器名字分支。Web 只消费生成契约与系统字段，不得复制适配器能力矩阵。具体规则与检查清单见 `docs/SYSTEM-BOUNDARY.md`。
7. **词表规则**：系统 API/UI/生成契约只出现产品语言与领域词；适配器名只允许作为 `adapter_id` 审计元数据，不进入用户可见文案；数据面配置路径、wire 字段、`trace/span/OTLP/attributes`、`keyHash`、`agentgateway_user` 等实现词必须由适配器归一化后再进入系统。
8. **执行与基线**：新增 `api/tests/import_lint.py`，默认只报告系统层具体数据面引用（W6 基线 8 条，EXIT=0），`--strict` 有引用即 EXIT=1；本票不把 `--strict` 接入门禁，ticket 06 在四侧迁移完成后转强制。新增 fake adapter，使系统在无真实数据面时可跑通启动、health、connection、usage、日志、渲染下发与清理主流程；真实适配器回归保持绿。
9. **迁移顺序**：本 ADR 只声明契约与基线，用户可见行为不变。日志 payload/保留（ticket 02）、transform 预览/凭据物化（ticket 03）、端点/配置命名空间/遥测（ticket 04）、用量事实（ticket 05）逐侧迁移，ticket 06 清零 import 泄漏并打开严格门禁。

**理由**：如果系统层能直接看见数据面，那么「换数据面不改系统」只能靠自觉；把端口、词表与 import 规则写进规范并配可执行基线，才能让每次局部重构不重新长回数据面形状。fake adapter 是这条原则的反证：系统若真的只依赖 SPI 与领域事实，就应当能在没有 agentgateway 的进程里跑通主流程。

**后果**：系统层短期仍保留 W6 基线的 8 条已知泄漏（由 import-lint 明确列出），不阻塞本票；后续票据必须逐条清零，最终 `--strict` 才能进门禁。适配器需要实现更多端口，但获得完整的替换能力；系统数据库与 API 不再依赖某个数据面的列名、磁盘格式或端点。ADR-001/006 的依赖原则继续有效，本 ADR 是其边界语义的正式裁定与执行化。


## ADR-030 缓存价挂 upstream_model_id，厂商域整体退役

- 状态：已定（2026-11-21 用户裁定；W7 t03，Conflict Review C1/C2）

**背景**：`upstream_prices` 的缓存价在 W7 t02 起支持双键（新键 `upstream_model_id` 与旧键
`vendor_id + upstream_model` 并存，同价读写）。厂商域在控制台只是展示分组，却要求
vendors 表、`vendors:*` 权限键、`/admin/vendors` 路由与上游/价目/成本流水的 `vendor_id`
列贯穿全链路；厂商维度还让缓存价归属产生「厂商+模型名」的歧义键。系统未上线，数据全部
是 mock。

**决策**：

1. **厂商域整体退役**：删除 `Vendor` 领域对象与 `vendors` 表、`upstreams.vendor_id`、
   `upstream_prices.vendor_id/upstream_model`、`cost_entries.vendor_id`、`cost_daily.vendor_id`，
   `vendors:read/write` 权限键退场，`/admin/vendors` 路由删除（旧地址 GET 落 SPA 兜底 404、
   其他方法 405）。上游即接入实体；名称沿用 ADR-023 #6 由连接地址生成、可手改、重名 422；
   新增仅展示的 `alias` 字段（不参与路由与数据面，UI 归 t04）。
2. **缓存价归属键只留 `upstream_model_id`**：`upstream_prices` 一行只挂一个上游模型行；
   计费读键同步从「厂商+模型名」切换为 `(upstream_model_id, item)`（缓存价是 ADR-020 的
   唯一例外，本次只换例外的归属键，**不是价格单源回退**——进价/倍率的现行权威仍在模型行）。
   缺归属键 422；`upstream_model_id` 指向不存在的模型行 404。
3. **账单金额不因换键变化**：seed（seed=42，同一 mock 数据）的成本/收费/日聚合在删除前后
   逐一对齐（黄金字面量钉在 `test_seed_billing_golden.py`）。
4. **不写迁移脚本**（用户裁定）：旧 mock 库由 seed 重置；`init_db` 的退役清理
   （`_RETIRED_COLUMNS` / `_RETIRED_TABLES`）只为未重置的旧文件保持诚实——厂商列删除、
   `vendors` 与旧键 `cost_daily` 整表删除后按新形态重建（cost_daily 是派生读模型，
   `refresh_cost_daily` 重算，无权威事实丢失）。

**理由**：厂商维度是纯展示分组，却要求五处 schema 与一条独立路由/权限面跟随；它还让缓存价
出现「同厂商下同名模型」的歧义键。删除域比维护双键便宜，且系统未上线、无真实迁移负担。
换读键与删列必须同票同批：只删列不翻读键会让缓存价静默不计费（账单变少）。

**后果**：`/admin/prices/upstream` 只收 `upstream_model_id`；成本流水与日聚合只认模型行；
前端上游/价目/账单页面不再有厂商筛选、列与文案；旧厂商痕迹由 seed 重置与退役清理兜底；
mock 演示数据（W4 票04 后为 `web/src/lib/control-plane/memory-*`）同步到无厂商形态。

**修订注记（2026-11-24，「写端点的并发保护范围」票第二轮；2026-11-27 已实施）**：`upstream_prices` 表随缓存价并入上游模型行而删除（见 ADR-020）。「缓存价挂 `upstream_model_id`」的归属结论不变，现在缓存价就在模型行自己身上。`/admin/prices/upstream` 端点下线。

## ADR-031 SQLite 与 PostgreSQL 都是正式支持的数据库

- 状态：已定（2026-11-24 用户裁定，十期「迁移机制与表结构重设计幅度」票）；已实施（2026-11-27）

**背景**：Docker 部署用 PostgreSQL 16，本机开发、测试与演示全在 SQLite 上，测试夹具此前写死内存 SQLite。十期实测（任务票 26）：全量测试在 SQLite 上全绿，在 PostgreSQL 上 350 个失败；其中 13 个是产品代码的方言缺陷，集中在日志查询（`GLOB` 算子、`CASE` 分支类型、`round` 的双参形式）。PostgreSQL 上用普通英文词检索日志会直接返回 500。

**决策**：

1. SQLite 与 PostgreSQL 都是正式支持的数据库。表结构与查询在两种数据库上都必须正确，测试两种都跑。
2. 基础做法两种通用。只有 PostgreSQL 才有的能力（如 JSONB 索引、全文检索）只作增强，放在数据层内部按数据库切换；SQLite 用它自己的对应能力（如全文检索用 FTS5）。

**理由**：只保 PostgreSQL，会让不用 Docker 的单机部署失去正式地位；只保 SQLite，又与已交付的 Docker 部署相悖。两者都保的代价是数据库相关功能要验证两遍；用「同一套基础做法，加少量按方言切换的增强」把这个代价压到最小。

**后果**：数据库专属写法只能出现在数据层内部按方言分支的地方；业务代码里出现某一种数据库专属的 SQL 或函数（如 `GLOB`）视为缺陷。CI 必须在两种数据库上各跑一遍（「CI 与门禁自动化」票）。增强只许改变实现，不许改变结果，这是 Lead 定下的实施约束。

## ADR-032 表结构变更走 Alembic，基线为重设计后的表结构

- 状态：已定（2026-11-24 用户裁定，十期「迁移机制与表结构重设计幅度」票）；已实施（2026-11-27）

**背景**：此前没有迁移工具，表结构靠 `init_db` 在启动时建缺失的表、补缺失的列、删退役的列和表。它只能表达「加列」，改类型、改约束、改主键都做不到，也没有任何版本标记（研究票 06 的 R06-009）。本轮表结构重设计要改主键、加带级联的外键，现有机制表达不了。

**决策**：

1. 引入 Alembic 作为表结构变更的通道。此后每次改表都写一个带编号的版本；服务启动时自动升级到最新。
2. 第一个版本直接建出重设计之后的全部表。系统没有上过生产，旧库一律重新部署，不写任何旧库升级路径。
3. alembic 作为运行时依赖写进依赖清单。项目依赖清单里的正式成员可以按标准步骤装进开发机；临时工具不在 Windows 上装。

**理由**：ADR-030 那次「不写迁移脚本，旧库重建」针对的是一次数据全是演示数据的变更。从这次起表结构会持续演进，需要版本标记，需要能表达约束与主键的变更，也需要让 CI 能自动检查模型与迁移是否一致。系统没有上过生产，不必为旧库付出数据迁移的代价。

**后果**：`init_db` 的加列、回填、删列、删表补丁退役。四个旧库数据迁移脚本（`migrate_priority_v2`、`migrate_multikey_v2`、`migrate_unify_users`、`migrate_roles_w6`）随之成为死代码，去留在同票收尾时定。README 的「旧库升级」一节改写为「重建库」。

## ADR-033 数据层重设计：按 id 关联、流水只追加、删除带历史

- 状态：已定（2026-11-24 用户裁定，十期「迁移机制与表结构重设计幅度」票，四轮；同日按「写端点的并发保护范围」票两轮的裁定修订，见下方修订注记）；已实施（2026-11-27）

**修订注记（2026-11-24，「写端点的并发保护范围」票两轮裁决；2026-11-27 已实施）**：用户看过目标表结构第一版后裁定：表要少、关联要全、把没在用的清掉、兼顾效率，上线前完成。原话的理由是表太多会导致数据关联不足，影响以后开发的可维护性与扩展性，agent 改代码时漏掉一张表就可能出事故。表结构由第一版的 23 张收到 **17 张**，逐表逐列在十期设计稿（`.scratch/system-overhaul/design/target-schema.md`），定稿后并入总纲的数据层附录。相对本条最初的裁决改了六处：两本账并入用量事件；尝试链与用量事件改为关联键绑定；设置表拆成两张而不是四张；不建接口幂等键表；上游密钥、探测结果、缓存价、汇率各自并入父行，models.dev 快照改存文件；新增第 12 条设计规则。下面的决策正文已按修订后的口径改写。

**改判（2026-12-14，W15/W16 审计整改「不可逆操作与结果不确定」，票 172）**：上面六处里的「不建接口幂等键表」已改判。充值、退款、调账、重置密钥四类非幂等写改为必须在请求头带幂等键（`Idempotency-Key`），同一个键重复提交返回第一次的结果，不再重复记账；为此新增 `idempotency_keys` 表（迁移 `0013`：按操作者与键唯一，保留 24 小时，写入时清理过期行），表结构由 17 张变为 18 张。裁定理由：写请求超时后前端拿不到服务端的结论，仅靠唯一约束拦不住「同一笔充值提交两次」，而重复记账是不可逆的。其余五处改动不变。

**背景**：研究票 06 查出表结构层的系统性问题，任务票 26 在 PostgreSQL 上实测确认了其中一部分。用量事件与两本账靠模型名称关联，改名即失联，重名即错账。25 张表只有 7 条外键，且在 SQLite 上全部不生效。关系映射里没有声明任何表间关系，SQLAlchemy 只能按类名字母序排插入，产品写路径靠逐处手工先把父行落库才没出事。余额先查后改，并发扣款丢更新。日聚合表的主键不含币种，已有行时重新刷新会把金额抹成 0。设置表混着配置、游标、任务状态与迁移标记。用量事件的原始附件只增不删。日志检索有三处写法只在 SQLite 上成立。用户裁定系统没有上过生产、数据可以重置，本轮做激进档。

**决策**：

1. **按 id 关联，一次请求一行。** 用量事件用 id 关联公开模型、上游模型与连接密钥，名称只作当时的快照；关系映射里声明表间关系，由 SQLAlchemy 据此排插入顺序。成本流水与收费明细并入用量事件，成为它上面的成本、收费两组列，`cost_entries` 与 `charge_entries` 不再是独立的表。做法不变：成本按进价算，花费按成本乘倍率算。
2. **补齐约束。** 上游模型在同一上游下不重名；同一公开模型下成员不重复；同一用户下密钥不同名；一条收费只对应一条余额流水。尝试链与用量事件靠关联键绑定，不建外键，因为尝试链先于用量事件到达；删除用量事件时同一步删掉同一条链的尝试。
3. **余额与账本流水。** 三条做法见 ADR-007 的修订注记：同一步写入，每日核对并按流水合计修正，流水只追加。
4. **删除带历史。** 删除上游、上游模型或公开模型时，它的配置数据（成员、规则）、使用日志（连同成本与收费）、原始附件、同一条链的尝试一起删除；唯独余额流水保留。两种数据库都靠数据库自己的级联删除实现。
5. **去掉派生状态。** `cost_daily` 与 `user_daily` 两张日聚合表删除，按天汇总在查询时现算；冷却的两个投影列删除，规则表是唯一来源。
6. **设置表拆分。** 现在的键值表拆成两张：`settings`（运营设置、网关策略、护栏、MCP 与汇率，只有一行；设置页、策略、护栏、MCP 四段各记各的版本号，汇率由机器写入、不记版本号）与 `jobs`（每个后台任务一行，含游标、状态与运行历史）；个人设置挪到用户行上；迁移标记交给 Alembic。
7. **并发保护的基础。** 可编辑的配置表都加版本列。接口幂等键表：2026-12-14 改判为要建（见上方改判段），`idempotency_keys` 收下四类非幂等写的幂等键与第一次的结果，重复提交重放那份结果；其它写仍靠版本列与唯一约束拦。
8. **原始附件与检索。** 用量事件的原始附件拆到单独的表，按保留期清理，默认沿用日志保留天数；事件本身长期保留。日志检索改全文检索：PostgreSQL 用自带的，SQLite 用 FTS5，按连续字符片段匹配保证两边结果一致（ADR-031）。
9. **报表币种与汇率。** 报表币种默认美元，运营可在设置页修改；流水与余额按原货币记录，不随它变化。汇率有两种来源：运营手动填写，或配置一个汇率接口自动获取，从响应里按字段路径或正则取值；取不到时沿用上一次。切换报表币种时，新币种必须有汇率。
10. **SQLite 连接。** 打开外键检查、WAL 与忙等待。
11. **测试与收尾。** 测试走真实的迁移过程，两种数据库都这样；四个旧库数据迁移脚本连同测试删除；演示数据不再写到未来。
12. **表要少、关联要全。** 三条设计规则，以后加表、加列都要守：
    - 别的表要引用的内容单独成表并声明外键；只跟着父行走、没有任何表引用的内容才放进父行的 JSON 列。
    - 每张表都要有明确的读方，只写不读的表删掉。
    - 会增长的表都要有上限或保留期。

    据此并入父行的四样：上游密钥（存为上游行里的列表，最多 20 把）与最近一次探测结果（只留最近一次，历史从来没人读）；缓存价（并入上游模型行，`upstream_prices` 删除，一个模型的五个价格数在同一行）；汇率（并入设置行，`fx_snapshots` 删除，只留当前汇率）。`model_dev_snapshots` 不占表：它是整表替换、整表读出的外部缓存，改存数据目录里的一个文件。成员、连接密钥、用量事件、余额流水保持为独立的表，因为规则表或用量事件要引用它们。逐表的并入理由与放弃的东西见十期设计稿。

**理由**：名称关联、不生效的外键、派生的日表，都是「同一件事记了两遍、又没有人保证一致」的来源，实测已经造成错账与丢更新。系统没有上过生产，这时候改表结构不需要写数据迁移，是代价最低的时点。删除带历史是用户的明确取舍：没有人在用，报表里少一段历史成本和收入可以接受；余额流水除外，因为它是余额的依据。

**后果**：

- 数据库层会拒绝一批现在被静默放行的写入（重名的上游模型、重复的成员、没有父行的子行），对应的服务代码与测试造数都要改。任务票 26 查出的 6 个测试造数入口是第一批。
- 日志关键词检索的三处方言错误修好之前，PostgreSQL 上仍会报错；用户裁定不单独止血，并入本轮一起做。
- 与既有决策的关系：ADR-004、ADR-005、ADR-007、ADR-011、ADR-022 各有一条修订注记；按同日第二轮的裁决，ADR-005、ADR-011、ADR-020、ADR-026、ADR-030 各补了一条注记（两本账并入用量事件、缓存价并入模型行、上游密钥并入上游行）。
- Lead 定下的实施约束：汇率接口的正则要有长度与复杂度上限，并设匹配超时；两种数据库的全文检索要用同一组语料与查询做对照测试；级联删除的数据量大时放到后台任务里做，不挡住请求（做法：W2 先由数据库同步级联，W6 在基准库上量删除的耗时，超过 2 秒的再挪到后台任务；2026-11-25 核对时定）。PostgreSQL 的全文检索对中文不切词，连续片段匹配要用自带的 `pg_trgm` 扩展，建库时先建（按文档推断，未在 PostgreSQL 上实测）。
- 并发保护（「写端点的并发保护范围」票，2026-11-24，两轮）：全部可编辑的配置都防覆盖。8 张可编辑的表（`upstreams`、`upstream_models`、`public_models`、`availability_rules`、`users`、`api_keys`、`admin_roles`、`settings`）每一行带版本号，`settings` 一行里按设置页、策略、护栏、MCP 四段各记各的；成员表跟公开模型的版本号走。保存时带上打开页面时的版本号，对不上就拒绝；界面提示「别人已经改过，这次没有生效」，保留表单内容并提供「加载最新内容」，不提供强制覆盖。机器写入（余额扣减、密钥测试结果、汇率同步）不动版本号。冲突时接口返回的格式由「列表接口分页与详情端点的契约收口」票定。
- 逐表复核时顺手定下的：设置页两个「默认限流参数」删掉（界面上能改，没有代码读，基座网关 1.7.0 也做不到逐密钥限速）；「审计日志保留天数」让它生效；用户表的角色列从 16 位改成 32 位并加外键指向角色，自建角色的标识允许 32 位，原来的长度在 PostgreSQL 上会拒；可用性规则的归属从两个文本列改成四个外键列，规则才能跟着模型一起被删；`app_settings` 里的 `active_revision` 指针删除，现行版本直接取配置版本表里状态为「生效」的那一条。
- 防止表结构再变乱的三道闸门归「CI 与门禁自动化」票（Lead 提议）：以 `_id` 结尾的列必须是外键，例外写进白名单；只被仓储层引用的表判为死表；数据模型文档里的表清单与代码里的逐一对得上。
- 2026-11-27 修订注记（W6 票 70）：上面那条「级联删除的数据量大时放到后台任务」在基准库上兑现。实测删一个挂 99748 条事件的上游模型：纯级联 10.32 秒、批量删 9.59 秒、把两列置空 4.72 秒，全部超过 2 秒预算（SQLite，含 FTS5 索引），因此`gateway_usage_events.upstream_model_id` / `public_model_id` 从外键级联改为**逻辑引用**（迁移 0003，`api/tests/schema_gates.py` 白名单有理由），删除请求只删配置行并把待清范围（列、值、时间上限）写进 `jobs.state_json`，由每分钟一次的后台任务 `usage_cleanup` 分批删事件、附件与同链尝试；账本 `ledger_entries.ref_id` 不跟着删。展示仍用事件里的名称快照，兜底文案「已删除的模型」。

## ADR-034 v1 部署边界：一台机器、单进程、地址走部署配置

- 状态：已定（2026-11-24 用户裁定，十期「部署拓扑边界」票，两轮）；已实施（2026-11-27）

**背景**：用户平台与基座网关靠三样东西绑在同一台机器上：配置目录共享，基座网关的日志库由用户平台直接读本地文件，遥测走回环端口。十期复核时发现三处与这条边界不符，或从未写明。其一，遥测接收地址的主机在代码里写死为回环地址（`telemetry.TRACE_HOST`），而自带的 Docker 部署把两者放在两个独立容器里，基座网关于是把遥测推回自己容器内部，尝试链到不了用户平台（按代码与部署文件推断，待实测）。其二，基座网关自己的管理、指标、就绪三个监听地址适配层不渲染，端口固定，其中两个默认绑在所有网卡上。其三，用户平台按单进程设计，后台任务与遥测接收都在进程内，用多个 worker 启动时会重复跑任务、静默丢遥测，而这一点从未作为边界写明。

**决策**：

1. **只承诺一台机器。** 用户平台、基座网关、数据库装在同一台主机上。两种正式形态：Docker 三个容器；原生两个进程，数据库用 SQLite 或 PostgreSQL 均可（ADR-031）。不承诺用户平台与基座网关分在两台机器。
2. **遥测地址做成用户平台的部署配置**，并加共享令牌，只接收带令牌的推送。Docker 里指向用户平台容器，原生部署保持回环地址。它属于适配器私有的部署参数，不进 IR，不进界面（ADR-029）。令牌的默认值与保管方式（2026-11-25 核对时补记；规则出自实施交底 W1 的丙-2，用户过目交底时已同意）：令牌默认为空；为空时只接受来自回环地址的推送；绑定在非回环地址上而令牌为空时，启动报错；Docker 部署在环境变量里设，示例文件写明上线前必须改成随机值。
3. **基座网关的三个监听地址渲染为可配置**，默认值不变。只能在环境变量或配置文件里改，界面上不提供入口；拓扑的其它方面不动。**修订（2026-11-24）**：三个监听的默认值与开关，以 ADR-035 第 3 条及其修订为准；其中管理接口被用户平台用于探测状态与确认下发，见 ADR-038。
4. **用户平台只支持单进程。** 以多个 worker 启动时直接报错、拒绝启动。
5. **部署形态保持现状**：Docker 三个容器，原生两个进程。不做把三者打在一起的单容器。
6. **启动检查分两类。** 必要项不过就拒绝启动，例如数据库连不上或迁移不到最新、配置目录不可写。非必要项可以降级，但必须显眼，例如遥测端口被占。具体清单与呈现方式由「基座网关运行态可见性」票定。
7. **叫法。** 给人看的文字一律叫「用户平台」和「基座网关」，不再叫「控制面」「数据面」。代码里的英文名与环境变量名（如 `data_plane_config_dir`、`SLIPSTREAM_DATA_PLANE_CONFIG_DIR`）不改。

**理由**：首要画像是单人或小团队管理员，自己部署，一台机器足够。分机需要新增配置推送、日志与遥测的跨机通道，是一大块没有需求支撑的工作。遥测主机写死回环在原生部署下成立，在自带的 Docker 部署下不成立，所以地址必须可配；加了令牌，接收端口就不怕别的程序塞数据。英文名不改，是因为要动几百处，还会让现有部署配置失效，收益只是整齐。

**后果**：

- 实施的第一步是在 Docker 上实测确认「尝试链到不了用户平台」，再改遥测地址。
- 默认绑在所有网卡上的两个基座网关监听地址怎么收，归「上线前安全基线」票。
- `docker-compose.yml` 与 `.env.docker.example` 要增加遥测地址与令牌两项配置；README 的「已知限制」补上这一条。
- 全站改名落在界面、README 与 `docs/` 下的规范里，并由术语门禁加禁用规则；既有决策记录原文里的旧名不回改。
- 跨机部署列为 v1 范围之外；将来要做，按一条新决策重新评估。

## ADR-035 上线前安全基线：零配置的默认值加必要修补，不过度防御

- 状态：已定（2026-11-24 用户裁定，十期「上线前安全基线」票，两轮）；已实施（2026-11-27）

**背景**：安全审计查出，默认部署不安全：主密钥默认是写死的值，管理员初始口令默认是 `admin`，启动时既不强制改也不告警；部署文件默认把端口发布在宿主机所有网卡上，没有加密，登录 cookie 默认不带 `Secure`。另有登录限流可被伪造的来源地址绕过、基座网关二进制下载不校验、没有安全响应头、接口文档页免登录可见、没有请求体大小上限等一批问题。审计给了一份「必须做、应该做、可以缓」的清单。用户裁定时的总体要求是「不要过度防御」，并说明系统还没有人使用。

**决策**：

1. **默认口令与默认主密钥保持不变。** 启动时告警一次，不做首登强制改密。残余风险备案：默认主密钥是公开的，用它加密落库的密钥，在拿到数据库文件的人眼里等于明文。
2. **用户平台的 3700 默认只绑 `127.0.0.1`。** 对外经反向代理提供加密访问，README 给一份示例；想直接暴露可以在配置里改。基座网关的 3600 是客户端调用的入口，照旧对外开放。
3. **基座网关自带的另外三个监听不做加固。** 管理接口、指标、就绪三个监听是 agentgateway 启动时默认开的，平台都没有使用。不加鉴权，不做特别的功能；只把指标与就绪的默认值改成绑本机，管理接口保持它原本的回环地址。三者都可以在部署配置里改地址，或设为 `off` 关闭。ADR-034 第 3 条的「默认值不变」以本条为准。**修订（2026-11-24，见 ADR-038）**：管理接口有用途，用户平台靠它探测基座网关的状态、确认下发是否生效，所以默认不关；它的默认地址改为以「用户平台访问得到」为准，原生部署保持回环，Docker 部署在容器网络内可达、不对外发布。指标与就绪两个监听仍按本条。
4. **基座网关二进制的下载保持现状。** GitHub 不通时回退第三方镜像，不加哈希校验。用户说明有的使用者会自己修改二进制。
5. **两处必须修，没有可选方案。** 登录限流不再依赖可伪造的来源地址，加按用户名的全局计数；主密钥与库内数据对不上时，启动就报错并说明原因，不再无声地解不开。
6. **审计清单里「应该做」的项并入本轮一起做**：请求体大小上限；安全响应头；生产环境关闭接口文档页，用配置开关；跨域配置不允许通配符携带凭据；重新登录让旧会话失效；提交 Python 依赖锁文件并按锁文件安装；`X-Request-Id` 限长；错误信息不回显服务器路径；审计过滤下推到查询。两处不照审计清单做：不禁止访问内网地址，只限制协议为 http 与 https；不做跨进程共享的限流存储（ADR-034 已定单进程）。
7. **查看密钥明文保持不限次**（ADR-008），审计记录里补上是哪个用户的那把密钥。
8. **审计清单里「可以缓」的 6 项不阻塞上线**，随整洁批次处理。

**理由**：首要画像是自己部署的单人或小团队管理员，要的是够用而不是周全。把安全的默认值做成「不配置也更安全」（端口绑本机），再修掉两个真会被利用的洞（限流绕过、密钥对不上没有提示），其余按最低成本处理。自动生成密钥、强制改密、拒绝启动、给没人用的监听加鉴权，都给使用者添麻烦而收益有限。

**后果**：

- README 的部署说明按新默认值改写：怎么经反向代理访问、怎么放开端口、怎么关闭基座网关的监听。
- 审计清单里的 M1、M9、M10、S6、S7 已由 ADR-019 的修订注记覆盖，不在此重复。
- 基座网关管理接口默认的回环地址在 Docker 的两个容器之间访问不到。（这一条已由「基座网关运行态可见性」票定下，见上文第 3 条的修订与 ADR-038；原句写于修订之前，2026-11-25 核对时更正。）
- 默认口令与默认主密钥带来的残余风险长期存在，由使用者自行承担；本文第 1 条即备案。
- **密钥派生升级与旧数据兼容期不做（2026-11-27，W7 票 74 甲-3）。** 第 1 条维持现状是用户的裁定：`SLIPSTREAM_SECRET_KEY` 继续按现状派生（当前实现是 `sha256(secret_key)` 的字节作为 Fernet / AES-GCM 的密钥材料），不升级成带随机 salt 的 KDF，也不做审计 D6 说的「旧 hash / 旧密文兼容期」与兼容代码——没有新格式，就没有需要兼容的旧格式。这条是裁定，不是遗漏；将来真要升级，按新 ADR 设计迁移与兼容窗口。

## ADR-036 模型试验与模型测试：谁测的谁出钱，用操作人自己的第一把连接密钥

- 状态：已定（2026-11-24 用户裁定，十期「模型试验的身份与计费归属」票）；已实施（2026-11-27）

**背景**：模型试验与模型测试原先通过一个隐藏账号发请求。这个账号没有登录名，不出现在用户列表里，没有余额也没有人充值，每次使用都在账本里记一笔扣费，余额越扣越负。基座网关 1.7.0 做不到按用户限制额度，所以不会被拦。界面上模型试验的「调用密钥」输入框是摆设，后端从不读取。结果是真实的上游费用挂在一个看不见的账号上，使用日志里的操作人也不是实际点击的人。

**决策**：

1. **谁测的谁出钱。** 管理员、分销商、客户用模型试验，都扣自己账户的余额、记自己的账，没有例外。模型测试同样用操作人自己的连接密钥，花操作人的钱。
2. **自动用操作人自己的第一把有效连接密钥。** 「第一把」指最早创建的那把；它被停用就顺延到下一把有效的。界面上不再有「调用密钥」输入框。
3. **没有密钥就不能测试。** 当前用户没有有效连接密钥时，提示「必须先创建密钥才能测试」，并给出直达创建页的入口。
4. **隐藏账号整个去掉。** 启动时和每次下发前「先确保隐藏账号存在」的逻辑一并去掉。
5. **余额不足就不发请求。** 发之前先检查，不足就明确提示。
6. **用量自然归位，不做特殊标记。** 请求以操作人自己的密钥发出，用量、花费、账本就记在他和那把密钥名下；使用日志不区分模型试验与普通调用。

**理由**：用户的原话是「首先肯定是谁测的谁出钱」。请求以操作人自己的密钥发出，归属就不需要任何特殊机制，隐藏账号和它的负余额也随之消失。新账号默认没有密钥，所以要先提示创建。

**后果**：

- 管理员想用模型试验或模型测试，自己的账户得先有余额和一把有效密钥。
- 「模型测试结果」的查找条件从「测试专用凭据加公开模型名」改成「操作人所用的那把连接密钥加公开模型名」。
- 术语表里「测试专用凭据」退役，「模型探测」「模型测试」「模型测试结果」三个词条按新做法改写。

## ADR-037 保存即生效，生效才算保存成功；配置版本只在运行配置真的变了时留档

- 状态：已定（2026-11-24 用户裁定，十期「保存与下发的心智模型」票，两轮）；已实施（2026-11-27）；第 5 条的服务端拦截 2026-11-28 裁定并已实施（2026-11-28）

**背景**：保存只写数据库，要点一次下发才生效。界面上只有网关策略页能触发下发，上游、模型、价目保存之后没有入口，系统也看不出「有改动还没下发」。实测「接入一个新上游到可用」要 15 次点击、跨三个页面。与此同时，连接密钥、可用性规则、充值、冷却到期这些路径早已自动下发。下发不分内容变没变，每次都新记一条配置版本并保存完整配置内容，没有上限，人工的回滚记录被自动触发的版本淹没。回滚不重建目标版本需要的密钥文件。

**决策**：

1. **保存即生效。** 凡是影响基座网关运行的配置，保存的同时自动下发，走原有的下发安全链，只改触发方式。手动下发保留，用于失败后的重试。
2. **生效才算保存成功。** 一次保存算不算成功，以有没有生效为准。下发失败按失败反馈：红色、写明原因，不出现「成功」字样。
3. **下发失败时整体不算，但表单内容不清空。** 服务端撤销这次改动，系统回到改动之前，数据库与实际运行的配置始终一致。前端配置页面上用户填的内容保留、不刷新，改对了直接再保存。用户自己刷新页面或离开配置页，视为主动放弃改动，照常清理。
4. **配置版本只在基座网关拿到的内容真的变了时留档。** 改名、改备注、改价目这类不影响基座网关运行的保存不产生版本；下发后内容与上一版相同也不产生版本。
5. **系统自动触发的下发记为「自动调整」。** 不进默认的回滚列表，可展开查看；不作为回滚目标。
6. **保留完整内容的版本有上限，上限是运营可配置项，默认 200 条。** 超出的只留摘要（操作人、时间、原因、结果），不再保留完整内容，也不能回滚到它。
7. **回滚支持文字对比。** 任意两条保留完整内容的版本之间，以及某条版本与当前运行版本之间，按行对比渲染后的配置文本。只做文字对比，不做语义解释。不做下发前的差异预览。
8. **回滚前先补齐目标版本需要的密钥文件。** 回滚本身也以生效为准。
9. **同时到来的下发排队执行**，不交错。

**理由**：首要画像是自己部署的管理员，一次下发约 80 毫秒，每次保存都下发没有负担；系统里已有多处自动下发，全站统一成一种心智。用户要求下发失败时不能反馈成功，否则匆忙中的管理员看一眼「成功」就走，实际运行的配置与他的认知不一致。整体不算让两边永远一致；保留表单内容是为了不让用户丢掉已做的一长串修改。版本上限做成可配置，是因为配置内容可能有 10 MB，留多少应由使用者决定。

**后果**：

- 「接入新上游到可用」不再需要去另一个页面点下发，具体路径由「首装到第一次调通的最短路径」票定。
- `docs/DELIVERY.md` 里「保存不等于下发」这条已知限制删除；术语表「Dry-run」「配置版本」两个词条已按本条改写。
- 保存即生效要求每一次下发都能确认结果：下发后的确认与失败留档由「基座网关运行态可见性」票定，下发的排队串行由「写端点的并发保护范围」票落实。
- 版本留档改为按内容判断后，重复保存不再新增版本。

**修订（2026-11-28 用户裁定）**：第 5 条的「不作为回滚目标」由服务端执行，不只是前端不展示。对「自动调整」的版本调用回滚接口一律拒绝，并说明「自动调整的版本不作为回滚目标；如需回到那一刻的配置，请选择相邻的人工下发版本」。理由：对账任务只在余额对不上时才重新下发，不会把回滚到「自动调整」版本的配置改回去，拦在服务端没有副作用；只靠前端收起的话，接口仍能被直接调用。实施在十期 W8 整改（`docs/plans/w10-w8-review-fixes.md` 甲-2）。

## ADR-038 基座网关运行态可见性：问它自己，右上角常驻两个状态，下发的确认最长等 30 秒

- 状态：已定（2026-11-24 用户裁定，十期「基座网关运行态可见性」票，一轮加四条批注）；已实施（2026-11-27）

**背景**：用户平台看不出基座网关是活着还是死了。实测杀掉基座网关前后，健康检查、配置状态、系统状态三个接口的输出逐字相同，每日状态检查在它已死时仍报配置哈希正常。原因是适配层只比对磁盘上的配置文件，从不问基座网关本身。下发以文件写成功为准，不问基座网关有没有加载，所以「生效才算保存成功」（ADR-037）没有依据。失败的下发与回滚不留记录；后台任务失败时没有退避、没有历史；使用日志回流约 60 秒而界面不提示。

**决策**：

1. **用户平台定期问基座网关自己。** 每隔十几秒只读地问一次基座网关自带的管理接口，拿三样：版本、配置是否已同步、最后一次报错。问不到就算「离线」。结果放在内存里，页面打开时直接读。它只用于观察，不落库当事实源，与 ADR-004 的口径一致。
2. **管理接口因此默认不关。** 它的默认地址以「用户平台访问得到」为准：原生部署保持回环地址；Docker 部署在容器网络内可达，不对外发布。基座网关的 3600 是客户端调用的入口，照旧对外开放。
3. **右上角导航栏常驻两个状态**：「网关在线 / 离线」与「配置正常 / 异常」，一打开界面就能看到大概情况。详细信息放在系统状态页，不另做页面。两件事必须分开，因为「在线但配置没生效」是最要紧的情况。
4. **下发与回滚以基座网关的回答为准。** 写完文件后，等基座网关报告已同步才算成功；最长等 30 秒，超时按失败反馈。
5. **管理接口被显式关掉时**（有人在配置里设了 `off`）：下发退回以文件写成功为准，右上角的「配置」一项显示「无法确认」。
6. **失败的下发与回滚用独立会话留档。**
7. **后台任务**：失败时退避；运行历史放在系统状态页；失败时通知。
8. **使用日志回流**：接受约 60 秒，界面写明；刷新按钮接上已有的手动拉取接口。
9. **启动检查的清单**：必要项是数据库连得上且迁移到最新、配置目录可写，不过就拒绝启动；非必要项是遥测端口能绑定、基座网关暂时不在线，降级但必须显眼。基座网关暂时不在线不能算必要项，因为 Docker 里它要等第一份配置文件才启动。

**修订注记（2026-11-25；2026-11-27 已实施）**：「部署拓扑边界」票交来的「加了令牌之后，有没有收到遥测要可见」由本条落实：系统状态分区显示「上次收到尝试链的时间」，数据是接收端每收到一次推送在内存里记的。用户已于 2026-11-25 同意。

**理由**：只比对文件，等于把「文件写对了」当成「系统在正常跑」，而出问题时最需要知道的恰恰是后者。基座网关自带的管理接口本来就能回答这些问题，问它自己是最便宜也最准的办法。确认的超时定 30 秒而不是 5 秒，是用户的判断：基座网关高负荷时，管理员正是想调配置减负，时间太紧会同步不进去。

**后果**：

- ADR-034 与 ADR-035 里关于基座网关管理接口「平台没有使用、默认只绑本机、可以关掉」的说法已同步修订。
- Docker 的编排文件要把管理接口的默认地址设成容器网络内可达；它仍然不对外发布，也不加鉴权。
- 「系统状态页」落实为运营设置的「系统状态」分区，由原来的「运行信息」分区改名而来（ADR-041）。
- 每次保存之后界面会有最长 30 秒的等待期，等待中要有反馈，具体写法归「操作反馈与防呆规范」票。
- 交付文档里「比对活跃配置与数据面运行 hash」的说法更正为「配置文件哈希」（原文用的是 hash 这个词，在每日状态检查那一段与变更记录里各一处）。

**修订注记（2026-11-29，W10 review-7）**：第 8 条「约 60 秒」已被后续实现取代：日志回流默认 10 秒，可在运营设置按 5 至 300 秒调整；报表/看板缓存仍保持到下一次成功回流，界面文案随实际间隔写。`w10-system-overhaul` 与 `w10-w4-save-apply-runtime` 计划里的 60 秒为当时基线，保留历史原样。

## ADR-039 管理接口的统一约定：`/api/v1/`、服务端翻页与搜索、一种错误返回

- 状态：已定（2026-11-24 用户裁定，十期「列表接口分页与详情端点的契约收口」票，两轮）；已实施（2026-11-27）

**背景**：管理接口 133 个操作都在 `/admin/` 下，调用方只有自带界面、测试与验收脚本。17 个列表接口里只有使用日志与审计日志带总数，其余回裸数组，默认 50 行，截断了界面也不知道。前端把列表当成一次取回，在界面里翻页和筛选；成员编辑器等几处写死取 200 条当「全部」。公开模型、上游模型、连接密钥、可用性规则没有按 id 取单条的接口，详情页只能拉整个列表在内存里找。错误返回有三种形状：请求写错的 422 在界面上显示成 `[object Object]`，找不到路由的 404 缺 `request_id`。报表时间窗只给一半时有三种行为。28 个操作没有界面调用，待补价的补算接口是其中之一，待补价的条目因此永远不会补算。

**决策**：

1. **路径带版本。** 管理接口统一放到 `/api/v1/` 下，不再保留 `admin` 这一段，因为客户也用同一套接口看自己的数据。登录检查改为「`/api/` 下一律要登录，白名单除外」，白名单只有登录、登出与健康检查。基座网关给客户端的 `/v1` 不动。以后有不兼容的改动时开 `/api/v2/`，`/api/v1/` 保留到界面切换完。
2. **列表的翻页、搜索、筛选、排序都在服务端做。** 每个列表接口都接受 `page_size`（25、50、100、200，默认 50）、`offset`、关键词 `q`，以及这个资源自己的筛选与排序参数；都返回 `{items, total, next_offset}`，另带布尔值 `total_capped`（总数封顶时为真，界面显示「1 万条以上」）。界面不再假设自己手里是全量：下拉选择改成输入即搜索，批量操作只作用于勾选过的行，每一行上的统计数由服务端算。使用日志、账本这类大表的总数封顶，数到上限就停并注明「不少于 N 条」，上限由「性能专项的取舍」票定。用户树不是列表，不走分页。
3. **补详情端点。** 公开模型、上游模型、连接密钥、可用性规则各补一个按 id 取单条的接口。列表与详情的每一行都带版本号，保存时回传（ADR-033 的并发保护）。
4. **错误返回只有一种形状。** `{code, message, details, request_id}`。请求写错的 422 把字段错误写成「字段：原因」的文字行。没有匹配上的 `/api/` 路径回带 `request_id` 的 JSON 404。版本号对不上与撞上唯一约束都回 409 并写明原因，版本冲突时带上最新的版本号与修改时间。报表时间窗只给一半回 422，两个现在忽略时间窗的报表接口开始支持它。
5. **没有界面入口的接口要么接上要么删掉。** CI 加两道闸门：接口清单闸，每个操作要么有界面调用，要么在白名单里并写明原因；鉴权闸，除白名单外，每个操作不带会话都必须回 401。
6. **待补价的条目要有归宿。** 模型没有价格时进来的请求记成待补价，金额为空，不扣用户的钱。补上价格并生效后，自动把这个模型的待补价条目按新价格补算并扣费，保存的反馈里写明补了多少条。价格设为 0 就是免费，此前的待补价条目一并记为免费。没有价格的模型在价目页与每日检查里列出来，带它已经产生的请求数，不会悄悄存在。

**理由**：用户裁定列表应当由服务端翻页与搜索，「本来就应该是这样」，并要求档位保持不变，避免一次拉大量数据引起卡顿。接口路径带版本是用户提出的，为的是以后版本更替好调整；系统没有上线，这一轮列表接口本来就要改形状，两件一起做只破坏一次。登录检查现在是按「路径以 `/admin` 开头」判断的，改成按 `/api/` 判断并加鉴权闸之后比现在严：现在不在 `/admin` 下的路径完全不检查。待补价一条，用户的原话是「视为免费总得搞点活动啊」；Lead 的理解是免费只能是有意的活动，不能是漏了价格的结果，所以既不让它悄悄免费，也留一条有意的免费之路，就是把价格设为 0。

**后果**：

- Lead 按第 2 条补的五项做法（下拉选择改成输入即搜索；批量操作只作用于勾选过的行；每一行上的统计数由服务端算；总数封顶时界面显示「N 条以上」；用户树不走分页），以及第 4 条里「版本冲突时带上最新的版本号与修改时间」，不在最初的七处对齐里。用户已于 2026-11-25 过目并同意。
- 这是一次对外形状的变化。`GET /admin/usage/daily` 下线；缓存价目与汇率两组接口随表结构消失（ADR-033）；成本条目与收费条目的信息改从用量事件取；余额退款接进用户的账本抽屉；手动拉取用量接日志页的刷新按钮（ADR-038）；旧的整上游「测试连接」接口删除，界面用的是逐把密钥的测试接口。
- 路径写死的地方约 1900 处、186 个文件，都是机械替换，作为接口波次的第一步单独完成。
- `docs/api-contract.md` 按新路径与新形状重写，它的权威性由「CI 与门禁自动化」票定。
- 冲突、重名、补算这几种反馈的具体写法由「操作反馈与防呆规范」票定。

## ADR-040 首装到第一次调通：按真实状态算的清单，余额不足即停用

- 状态：已定（2026-11-24 用户裁定，十期「首装到第一次调通的最短路径」票，一轮加两条批注）；已实施（2026-11-27）

**背景**：实测接入一个上游到可用要 15 次点击、跨三个页面，其中去网关策略页下发的一段已随 ADR-037 取消，按现在的页面重数是 5 次点击。快速上手页是三张静态卡片，完成条件只是文字，不按数据算。销这张票时查到余额用完不会停：用户平台把每个用户的余额折算好放进了下发内容，但适配层从不读它，基座网关里没有按余额的拦截，账本又不在请求路径上，余额为负的用户可以一直调用。ADR-007 写的「扣到 0 拒绝」一直没有实现。

**决策**：

1. **快速上手页改成按真实状态算的清单。** 每一步显示未完成或已完成，按钮跳到现有页面去做，不在页面里另做一套表单。管理员的步骤：接入上游、给自己充值、创建连接密钥、发第一条请求。客户的步骤按他自己的状态算。还在用默认口令时，页面顶部提醒一行，改了就消失，不强制。
2. **点击目标。** 「接入一个上游到可用」不超过 4 次点击（不算输入）：新建、保存、导入，保存后自动弹出拉取到的模型。「登录到第一次调通」不超过 8 次点击、3 个页面。
3. **余额不足即停用。** 用户的余额降到 0.01（记账币种，含）时，用户平台自动下发一次，把这个用户的连接密钥从下发给基座网关的内容里去掉；充值到超过 0.01 再加回来。用户平台里密钥的状态不变，不需要手动恢复。停用后客户端收到的回应与密钥不存在时一样，是 401。用量默认每 10 秒回流一次（可在运营设置调整），所以余额降到停用线到真正停下会有一个回流周期的滞后。
4. **签发连接密钥成功的弹窗里直接给出可运行的调用示例**，带这把密钥和第一个可用的公开模型名。
5. **README 的首装步骤按新路径重写**，写明 3700 默认只绑本机时怎么访问。

**基座网关这边核实过的事实（1.7.0，钉住的二进制，隔离端口实测）**：

- 没有逐把密钥的启用、停用开关，管理接口里也没有。
- 让一把密钥停下来有两种原生做法。从配置里去掉它，客户端收到 401「authentication failed」。保留它但把「允许访问的模型」设成空，客户端收到 403，带结构化的错误「该密钥不允许访问此模型」。本条取前一种，是用户的裁定，原话「用完删除网关基座的密钥」。
- 原生还有按密钥的「预算」，超出可以拦截，用量会存进它自己的数据库，重启不丢。但它要求另外配置基座网关的数据库，不配时配置校验直接拒绝；它按密钥记而不是按用户；美元额度用的是它自带的模型价目，对不上用户平台的账。所以不用它当余额，只留作以后的实时兜底。
- 想给停用的用户一句「余额不足」的自定义提示，做不到。按条件直接回应、路由上的授权规则、LLM 策略里的授权规则三种写法，配置校验都通过，实际运行时都读不到密钥上的附加信息：前一种不触发，后两种把所有请求都拒掉。

**理由**：首要画像是自己部署的管理员，首次接入是他遇到的第一个任务，清单要按真实状态算才有用。停用线定在 0.01 而不是等到负数，是用户的裁定，原话「对，0.01直接停」，不让用户欠费。Lead 对这句话的理解是余额降到 0.01（含）就停，用户已于 2026-11-25 过目并同意。停用的办法用现成的下发机制，只差渲染时的一个判断；充值本来就会自动下发一次。

**后果**：

- ADR-007 的「扣到 0 拒绝」与 ADR-013 的决策 A 都没有实现，以本条为准，两条各补修订注记。
- 用户的余额不超过 0.01 时，他的连接密钥不会下发给基座网关，调用一律 401，价格设为 0 的免费模型也一样。新建用户的界面要写明这一点；这个 401 的原因要在界面与文档里讲清楚，因为基座网关给不出「余额不足」的字样。
- 模型试验与模型测试本来就在发请求前查余额（ADR-036），口径一致。
- 只在有用户刚越过停用线或刚回到线上时才下发，同一轮计费里的多个用户合并成一次。
- 「信息架构与导航重排」票定各页面的合并与入口。

## ADR-041 信息架构与导航重排：侧栏收到 11 项，按权限显隐

- 状态：已定（2026-11-24 用户裁定，十期「信息架构与导航重排」票，一轮）；已实施（2026-11-27）

**背景**：三期（ADR-023）定下的侧栏是四组 15 项。连接密钥有两个入口，「连接密钥」页与「用户设置·连接密钥」分区。用户设置在侧栏和右上角头像菜单里各有一个入口。角色管理、配置版本、价目管理各占一页，内容很少，或者和别的页看的是同一批数据。角色管理页挂的权限键已随「客户与分销商的数据边界」票退役。客户角色带着上游、价目、网关策略、运营设置、审计、配置版本的读权限，登录后侧栏有 13 项。成员编排有两套界面并存。ADR-038 说的系统状态页还不存在。后端的毛利报表与趋势报表没有界面。

**决策**：

1. **侧栏四组 11 项。**

   | 组 | 项 |
   |---|---|
   | 常规 | 快速上手、数据看板、使用日志 |
   | 配置 | 上游渠道、模型管理（页签：上游模型、公开模型、价目） |
   | 工具 | 模型试验 |
   | 系统 | 连接密钥、用户管理（页签：用户、角色）、网关策略（页签：策略、护栏、MCP、配置版本）、运营设置（分区：连接地址、系统参数、系统状态）、审计日志 |

2. **并掉四处。** 角色管理并进用户管理；配置版本并进网关策略，回滚上一版从策略页一步可达；价目管理并进模型管理；用户设置里的「连接密钥」分区去掉，只留「连接密钥」页，用户设置从侧栏挪到右上角头像菜单，里面是个人资料、主题、我的花费（票 63 删去通知偏好与简介）。
3. **入口按权限显隐。** 客户 6 项：快速上手、数据看板、使用日志、模型管理（只读，只有已启用的公开模型与售价）、模型试验、连接密钥。分销商是客户的 6 项加用户管理，范围是自己与下级。管理用户全部 11 项。自建角色按它的权限推出。
4. **其余。** 6 个旧入口重定向删除，保留 `/settings`、`/ops-settings` 两个跳到默认分区的。成员编排收敛到整页编辑那一套，列表页「新建」打开同一个编辑页。系统状态放进运营设置，「运行信息」分区改名为「系统状态」。毛利报表并进数据看板，只有带 `billing:cost` 权限的人看得到；趋势接口删除。

**理由**：首要画像是自己部署的管理员，侧栏里每一项都要是一个他会去的任务。四个并掉的页面，要么几个月才动一次，要么和别的页看同一批行。入口仍然由权限决定，这样自建角色不用另写一套导航规则；三个内置角色的权限集定下来，各自看到的项数就定了。

**后果**：

- 路由从 27 条收到 18 条，页签进地址，便于深链。
- 客户角色的权限集要收窄：只保留看自己的用量、日志、花费、账本、报表，看已启用的公开模型与售价，用自己的连接密钥，用模型试验。售价的读取归到公开模型的读权限下，不再要求价目的读权限。
- 角色页的导航权限改用注册表里已有的 `roles:read` 与 `roles:write`。
- ADR-023 的导航表与 `docs/GLOSSARY.md` §8 以本条为准，实施时改写。
- ADR-038 说的「系统状态页」落实为运营设置的「系统状态」分区。
- 路由清单 `web/tests/routes.json`、路由审计、`docs/AUDIT-WEB.md` 里的路由数随实施更新。
- 注记（2026-11-28）：`docs/AUDIT-WEB.md` 已归档到 `docs/archive/AUDIT-WEB.md`，现行路由清单以 `web/tests/routes.json` 为准。
- 注记（2026-12-05，W11 票 82 / ADR-050）：模型管理的页签顺序改为 公开模型 → 上游模型 → 价目，默认页签取首个可见页签（即公开模型）；上表「配置」行的页签顺序以 ADR-050 为准。

## ADR-042 性能专项：应用内压缩、图表库收敛到 echarts、一个启动接口、可验收的性能目标

- 状态：已定（2026-11-24 用户裁定，十期「性能专项的取舍」票，一轮）；已实施（2026-11-27）

**背景**：实测页面渲染不慢，各页主内容 380 至 445 毫秒出来；慢的感觉来自下载量。用户平台不压缩静态资源与接口响应，每页冷加载 713 至 1,692 KB；数据看板同时下载两套图表库，而默认视图只用到一套。壳层接口返回之后到页面模块加载完之间有约 300 毫秒空窗，模型页一次发 53 个请求。计费每次把整张用量事件表读进内存再算。模型试验的流式接口在事件循环里同步查库，并发时把别的请求卡到 4.2 秒。

**决策**：

1. **压缩放在用户平台里。** 静态资源在构建时预先压缩好，用户平台直接发压好的文件；接口响应边发边压。带哈希的静态资源保持一年缓存。压缩这件事不交给前置代理。
2. **图表库收敛到 echarts。** 趋势图迁过去，recharts 移除。图表库只在打开数据看板时加载，只加载用到的那部分。
3. **一个启动接口。** 现在的四个壳层接口（当前用户与权限、个人偏好、最新配置版本、系统状态）合并成一个。页面模块在启动接口发出时就开始加载，不等它返回。脚本分片合并到每页十来个。
4. **性能目标。** 单机、局域网、冷缓存；基准数据量是 100 万条用量事件、10 万条尝试链、1 万条余额流水。

   | 项目 | 目标 |
   |---|---|
   | 列表翻页 | 不超过 300 毫秒 |
   | 数据看板 | 不超过 1 秒 |
   | 保存到生效 | 不超过 2 秒 |
   | 首页可操作 | 不超过 1 秒 |
   | 数据看板一页压缩后的下载量 | 不超过 500 KB |

5. **查询与后台。**
   - 计费只处理上次之后的新事件。
   - 使用日志、账本这类大表的总数数到 1 万就停，回「不少于 1 万条」，界面显示「1 万条以上」。
   - 搜索与排序的索引随实际查询逐个定。
   - 流式接口不再在事件循环里同步查库，同步的数据库操作放到线程里做。
   - 日志回流间隔保持约 60 秒，可配置。
   - 报表与看板的结果缓存到下一次回流为止：新数据本来就约 60 秒才到一次，60 秒内重复打开同一个时间窗直接给上一次的结果。这一条是 Lead 补的，用户已于 2026-11-25 过目并同意。

**理由**：首要画像是自己部署的管理员，原生部署只有一个用户平台进程，压缩放在它自己里面最省事，不用多维护一个部件。两套图表库里 echarts 功能覆盖全，桑基图与趋势图都能画。目标数字定得比现状略宽：现状首页约 445 毫秒可操作，压缩后看板一页估计 400 KB 上下。总数封顶是因为每翻一页都数一遍全表会随数据量变慢，而「1 万条以上」足够管理员判断。

**后果**：

- 实施分两批。第一批不等表结构：压缩、图表库收敛、启动接口与页面模块提前加载、脚本分片合并、流式接口。第二批等表结构落地：计费增量、索引、总数封顶、全文检索。
- 性能目标与下载量预算由「CI 与门禁自动化」票做成门槛，在基准数据量上跑。门槛在本地 `verify --perf`；CI 里只出报告、不让 main 变红（ADR-043 第 4 条）。
- 与 ADR-022 不冲突：聚合仍在 SQL 层算，缓存的是算好的结果。
- 研究票 03 与结构票在图表库方向上的相反建议，以本条为准：收敛到 echarts。

## ADR-043 CI 与门禁自动化：合入 main 时跑，本地一条命令把关

- 状态：已定（2026-11-24 用户裁定，十期「CI 与门禁自动化」票，一轮）；已实施（2026-11-27）

**背景**：仓库在 GitHub 上，没有任何 CI，门禁全靠手工脚本。门禁脚本分散在 `web/tests/`、`api/scripts/`、`web/scripts/` 三处，没有清单，也没有一条命令能全部跑。有几处门禁是红的而交付文档记成绿：看板日期的浏览器探针有一项断言过期，术语门禁的严格模式失败，路由清单落后于代码但只给警告，一个一次性脚本放在门禁目录里已经跑不起来。类型与格式检查从来不在门禁里，`mypy` 有 136 条存量错误。依赖真实基座网关二进制的测试，拿不到二进制时是跳过。既往多轮「全绿」之后仍由评审查出真缺陷。

**决策**：

1. **CI 用 GitHub Actions，在 main 有新提交时跑，另加每晚一次。** 不在每次推送分支时跑。
2. **合入 main 之前靠本地一条命令把关。** `verify` 跑本机能跑的全部，合入 main 之前必须全绿。CI 等代码进了 main 再独立跑一遍，红了立即修。不设分支保护。
3. **main 有新提交时跑的，决定 main 是红是绿：**
   - 后端：规范检查、类型检查（零新增）、分层检查、测试在 SQLite 与 PostgreSQL 各跑一遍、模型与迁移对不对得上。
   - 这一路积累的闸门：表结构三道（外键、死表、表清单）；接口清单与鉴权两道；余额不超过 0.01 的用户的密钥不下发；全文检索两库对照；路由清单 18 条；术语门禁的严格模式并加禁用旧名的规则。
   - 生成物是否最新：`contract.ts`、`routes.json`、契约文档里的端点表与基线数字。
   - 前端：类型检查、代码规范、单测、构建、下载量预算（数据看板一页压缩后不超过 500 KB）、各项前端契约检查。
   - 真实基座网关的契约测试：单独一个任务，按钉住的版本下载二进制并缓存，拿不到就失败，不跳过；不做哈希校验（与 ADR-035 一致）。
4. **只出报告、不卡 main 的：** 性能基准，在 main 有新提交时和每晚都量一次；重型浏览器审计（截图矩阵、响应式），每晚一次。
5. **只手动跑的：** 浏览器冒烟（登录、打开全部页面不报错、走一遍首装清单的前两步）。自动的 CI 里不放浏览器。
6. **本地一条命令。** `verify` 跑本机能跑的全部，用 SQLite，不含 PostgreSQL、基座网关二进制与浏览器。`verify --full` 再加上有条件才跑的几样：给了测试库地址就跑 PostgreSQL，装了二进制就跑真实基座网关的契约测试，给了开关就跑性能基准。提交前钩子可选开启，只跑快的几项。
7. **小项。**
   - 类型检查先做到「零新增」：136 条存量记成基线，新增才失败；存量归整齐批次分批清。
   - 契约文档的端点表与基线数字不再手写，由脚本从代码生成，CI 检查生成物是否最新；文档只留人读的说明。
   - 先修红门禁，再接 CI；一次性脚本移出门禁目录。CI 的步骤顺序按研究票 09 的建议。

**理由**：用户裁定 CI 只在合入 main 时跑，浏览器冒烟只手动跑，其余按推荐。CI 在事后跑，所以「合入之前先过一遍」由本地 `verify` 承担，这也正是 agent 改代码时最该有的一道独立检查。类型检查取「零新增」是因为一次清完 136 条会淹没真正的改动。契约文档改成生成，是因为研究票 04 查出它已经落后于代码，手写的数字没有人回填。

**后果**：

- Lead 的两处对齐，用户已于 2026-11-25 过目并同意。其一，用户选了「只在合入 main 时跑」，又按推荐选了「分支先过了再合入」；两条放在一起就是本条第 2 项的做法，分支保护因此不设。其二，浏览器冒烟定成只手动跑之后，重型浏览器审计从「每晚和 main 有新提交时」收成「只每晚」，免得轻的手动、重的反而跟着每次合入跑。
- 修红门禁是接入 CI 的前提，排在实施最前面（地图「裁决顺序不等于实施顺序」）。在它修好之前接上 CI，main 一开始就是红的。
- 交付文档里「门禁全绿」的说法，以后以 CI 的结果为准，文档不再手写这一项。

## ADR-044 操作反馈与防呆规范：八条通则，通知只收要处理的事，会话默认 7 天

- 状态：已定（2026-11-24 用户裁定，十期「操作反馈与防呆规范」票，一轮加三条批注）；已实施（2026-11-27）

**背景**：会话固定 12 小时，到期后前端直接跳登录页，未保存的修改全部丢失。通知中心什么都收，「登录成功」与需要处理的事混在一起。充值框输入不合法时确认按钮静默禁用；关闭的模型被移到列表末尾而提示只说「已关闭」；重名错误是英文；日志回流约 60 秒而空状态只说没有匹配。全站只有一个错误边界，一个页面出错，整个外壳一起被替换。前面各票引入了一批新的反馈（保存即生效的等待与失败、冲突、重名、自动补算、余额不足即停），需要一份全站规范把它们收在一起。

**决策**：

1. **八条通则。**
   - 按钮不能静默禁用，禁用时写明原因。
   - 错误用中文，写明「什么、为什么、怎么办」，不出现 `[object Object]` 和英文原话。
   - 成功提示说清结果与去向，例如「已关闭，移到了列表末尾」。
   - 等待超过 1 秒要有等待反馈；保存即生效最长等 30 秒，等待中说明在等基座网关确认。
   - 后台有的延迟在界面上写明，例如日志默认每 10 秒回流（可配置）。
   - 只读字段解释为什么只读，并给出去处。
   - 每个页面有自己的错误边界，出错只坏当前页。
   - 空状态说明为什么是空、下一步做什么。
2. **通知中心只收需要处理的事，未读数只算这些。** 「登录成功」「已保存」这类只弹一下提示，不进通知中心。收进来的分三类，在通知中心里按类型筛选，默认展示全部：

   | 类型 | 收哪些 |
   |---|---|
   | 配置 | 下发失败、回滚失败、配置未生效 |
   | 计费 | 余额不足已停用、有待补价、余额与流水对不上 |
   | 运行 | 基座网关离线、后台任务失败、归属缺失对账、汇率取不到 |

   两条边界由 Lead 定，用户已于 2026-11-25 过目并同意：「别人已经改过」的冲突就地提示、当场处理，不进通知中心；基座网关离线同一段时间内只记一条。
3. **会话默认 7 天过期，固定不动。** 沿用现有的会话时长设置项，默认值从 12 小时改成 7 天。不做续期提示，也不保留表单内容；到期后直接跳登录页。
4. **客户在日志与看板里**不显示上游渠道名、成本、毛利，尝试链里也不显示上游；只显示公开模型名、词元、状态码、耗时、自己的花费。
5. **防呆的力度。** 只对不可逆的操作二次确认：删除上游、删除用户、回滚到旧版本。其余直接执行，用提示说明结果和去向。不做「撤销」。
6. **已有定论的反馈照原裁定**，由规范统一收录：保存即生效的等待与失败反馈（ADR-037）；右上角两个状态（ADR-038）；冲突、重名、请求写错、自动补算待补价四种反馈（ADR-033、ADR-039）；没有价格的模型在价目页显眼列出（ADR-039）；「必须先创建密钥才能测试」与「余额不足」（ADR-036）；余额不足即停用的显示与 401 的解释（ADR-040）；「1 万条以上」（ADR-042）。

**理由**：用户的批注定了三处。会话「默认 7 天过期，固定就好」「不用保留表单内容」，所以不做续期与草稿保留，只把时长放宽到一周。通知中心「只收需要处理的事」「整理一下分类，方便用户按类型筛选，筛选功能就在通知中心里面，默认全部展示」。客户能看到什么，按推荐。防呆取最轻的一档，与安全上「不要过度防御」是同一个取舍：确认只留给收不回来的操作。

**后果**：

- 规范正文在实施时写进 `docs/DESIGN-AUDIT.md` 新的一章。
- 注记（2026-12-06，ADR-052）：上面第一条自 W12 起作废。界面规范正文写进 `docs/UI-DESIGN-SPEC.md`（通用）与仓库根目录 `DESIGN.md`（项目登记），巡检记录归档，不再往里追加新的一章。
- ADR-016 补一条修订注记：上游渠道名与尝试链里的上游信息对客户也按「缺键」处理。
- 会话变长之后，「重新登录让旧会话失效」（ADR-035）照旧。
- 注记（2026-12-06，ADR-053）：决策 5 修订。不可逆的操作都要确认：批量删除、重置密钥与密码加普通确认并写明影响的条数；回滚到旧版本升为强确认，要输入「回滚」二字。可逆的操作照旧直接执行。

## ADR-045 整齐批次：打包成四段，格式化排第一步，旧分支全清，旧文档归档

- 状态：已定（2026-11-24 用户裁定，十期「整齐批次：范围、打包与顺序」票，一轮）；部分实施（2026-11-27）：改名、决策状态回填、隐藏账号与旧迁移脚本删除、README 部署与首装改写、反馈规范、路由数、安全六项已完成；旧文档归档与分支/worktree 清理按票 76/77 执行，已实施（2026-11-27）

**背景**：研究票 09 查出仓库卫生与文档一致性的一批问题，并列了 9 个有真实取舍的待裁决项。一次性格式化会动 135 个后端文件与 228 个前端文件，必须挑没有并行开发的窗口。本地有 54 条分支，远端只有 main 与 `w8/docker-deploy`；仓库外还有 4 个 worktree。仓库根与 `api/` 下有 11 个没被忽略的杂物目录。用户的两条长期指令覆盖了大部分条目：垃圾代码该清就清；规范更新写进现有文档体系，不新建文档。

**决策**：

1. **整齐批次打包成四段。**
   - **清场**：一次性格式化；`.gitignore` 重写，384 行收到约 60 行；零引用的文件与依赖删除；重复的手写类型改成从生成契约导出。
   - **接 CI 的前提**：修红门禁；类型检查零新增的基线；契约文档改成生成；本地 `verify`；接上 GitHub Actions（ADR-043）。
   - **随功能走**：全局改名（界面、README、文档，加术语门禁的规则）；决策记录的状态回填与「已被取代」标注；隐藏账号与旧迁移脚本的删除；README 的部署与首装说明改写；反馈规范的新章节；文档里的路由数；安全上「可以缓」的 6 项。
   - **收尾**：类型检查的存量分批清；杂物目录与分支的清理；旧文档归档。
2. **一次性格式化放在实施的第一步，单独一个提交**，做完跑完全部门禁再往下。
3. **分支与 worktree 全清。** 只留 main 与当时在用的那条分支。旧票分支、远端的 `w8/docker-deploy`、仓库外的 4 个 worktree 都删。执行前列清单留档。
4. **旧文档移入 `docs/archive/`**，不原地加标记。留一份索引，写明每份是什么、为什么归档。
5. **版本号与 tag。** 版本号继续以 `api/pyproject.toml` 为唯一来源；tag 与顶层 CHANGELOG 等第一次预发布时再做。
6. **小项。**
   - 视觉五问按各自报告的推荐：浅色主题的次要文字色一次改到位；卡片分 24 与 16 像素两档，12 像素只用于设置网格并登记为例外；两行式表格行高定 52 像素；零引用的时间选择器原语删除；图轴先试 12 像素，可读性变差就登记 11 像素为例外。
   - 后端 6 个大文件不单独拆，改到哪个域就顺手按域拆开。
   - 个人设置里的三个通知项与个人简介是只存不用的摆设，删除。
   - 杂物目录先列清单，用户逐项确认后再删，因为其中可能有在用的配置目录。

**理由**：格式化排第一步，是因为后面的每一波都要改这些文件，先格式化才能让后面的差异只含真正的改动。分支全清与文档归档是用户的裁定，原话是「w8/docker-deploy 不用留了吧」「旧文档 移入 docs/archive/」。其余各项用户的原话是「其他都按推荐，先看看效果」。

**后果**：

- 研究票 09 待裁决的 9 项至此全部有了归宿：`.gitignore` 重写；格式化排第一步；mypy 零新增加存量分批清（ADR-043）；文档归档移入 `docs/archive/`；版本 tag 等预发布；票分支与 worktree 全清；图表库收敛到 echarts（ADR-042）；成员编排收敛到整页编辑（ADR-041）；门禁进 CI（ADR-043）。
- 删分支、摘 worktree、删杂物目录、移文档都是不可逆的操作，动手前把清单交给用户过目。
- 各波的先后与依赖见十期总纲的「实施波次」一节。

## ADR-046 客户端认证失败单独留痕：复用用量事件、独立审计视图

- 状态：已定（2026-11-29 用户要求「AG 客户端认证失败要单独留痕」）；已实施（2026-11-29，review-12）

**背景**：AG 在客户端密钥认证阶段直接返回 401，请求没有模型、用户、词元或金额；AG 的 request_logs 仍会写一行。原实现把这行当普通 usage 摄入，导致使用日志出现空模型、空密钥的行，既不能解释，也无法和上游 401 区分。停用/余额挂起的密钥同样返回 401，AG 不区分原因。

**决策**：

1. **复用 `gateway_usage_events`，不建第二张源表。** 该行本来就是 AG 的只追加事实，已有幂等 event_id 和摄入链；另建表会重复拉取、重复回填、双写不一致。增加 `is_auth_failure` 与 `source_addr/http_path/http_method/user_agent_name`，历史 401 行由迁移 0006 回填。
2. **认证失败不是使用事实。** 默认 `GET /api/v1/logs` 排除；不参与报表、计费、用量归因、费用列表。它们由 `GET /api/v1/auth-failures` 读取，按时间倒序，返回来源/方法/路径/UA/错误，不返回请求体。
3. **权限独立。** 新增 `auth_failures:read`（admin-only；客户/分销商默认没有）。认证失败没有可用的用户子树，不能复用 `logs:read` 的客户范围。
4. **识别规则在适配层。** 只有 HTTP 401、`agentgateway_user` 为空、error 以 `api key authentication failure` 开头，才标记为客户端认证失败；上游 401 通常有 agentgateway_user 和模型，仍按普通失败使用事件记录。
5. **措辞中性。** 页面和文档写「客户端认证失败」，不能写「密钥无效」：停用、余额挂起和密钥写错在 AG 侧同形。响应体保持纯文本 401，不增加信息泄漏面。
6. **保留期跟随 usage 事件**（正文附件仍按 30 天），本期不单独延长。若以后需要更长的安全审计期，另立 ADR。

**理由**：用户要的是可查的独立审计，不是把空行藏掉；复用已摄入事实能保证历史可回填、计数不漂移。独立权限避免把全局来源 IP 暴露给客户；独立列表避免空模型行污染使用统计。

**后果**：

- 权限矩阵 37→38；DELIVERY/README 同步。
- 审计日志页新增「认证失败」Tab；没有权限的角色看不到。
- 认证失败仍可从 AG 原始 request_logs 追溯；本系统的视图不是唯一副本。

## ADR-047 上游密钥值替换采用原子替换

- 状态：已定（2026-11-29 用户要求「就在已有密钥的按钮加一个替换」）；已实施（2026-11-29，review-12）

**背景**：上游密钥原先只有新增、改名、删除；要换掉一把已泄露的密钥，只能先删后加，最后一把还会被「至少保留一把」阻止，存在无密钥窗口。用户要求在现有密钥行上提供替换入口。

**决策**：

1. **同位置替换，不产生无密钥窗口。** `POST /api/v1/upstreams/{id}/keys/{key_id}/replace` 用新密文替换旧行，保留列表位置、ordinal 与备注（备注可覆盖）；一次 `save_and_apply` 下发，旧密钥立即失效。
2. **值校验。** 新值与当前值相同返回 409「新密钥与当前密钥相同，未替换」；与其他行重复返回 409「该密钥已存在，未重复添加」；未知 key_id 返回 404。
3. **审计。** 写 `replace_key`，detail 记录旧/新 key_id，不记录明文。
4. **UI。** 在每把已保存密钥的「重命名/删除」旁增加「替换」按钮与确认弹窗；弹窗只收新值和可选备注，关闭时走草稿守卫。

**后果**：密钥轮换不再需要先删后加；旧值不可恢复，操作前必须确认新值已在上游开通。

## ADR-048 网关三类地址与管理接口绑定分离

- 状态：已定（2026-12-02，W10 票 04 三地址改造）；已实施（2026-12-02）

**背景**：原先只有 `gateway_base_url` 一个地址，同时承担客户端连接信息、平台模型测试/试验和网关管理探活。部署形态一变，同一个地址就无法同时正确：客户端要走公网域名或宿主端口，平台内部要走容器服务名或内网地址，管理接口则只在容器/内网监听。Docker 默认把管理接口绑在 `0.0.0.0:15000` 且不发布，平台必须拨 `http://gateway:15000`，绑定地址本身不可拨。

**决策**：

1. **拆成三项运营设置，语义按受众分开。** `gateway_base_url` 保留为公开接入地址，只用于客户端 `/v1`、连接信息、连接密钥与快速上手；`gateway_internal_url` 是平台做模型测试、模型试验、上游模型测试时拨的 `/v1` 基址；`gateway_admin_url` 是平台探活与下发确认时拨的 `/api` 基址。公开地址不参与平台内部请求。
2. **各自有明确回退链。** 公开地址留空时由浏览器当前 host + 合适端口推导，服务端不猜 host；内网地址回退顺序为 本设置 → 公开地址 → 部署参数 `SLIPSTREAM_DATA_PLANE_BASE_URL` → 本机适配器端口；管理地址回退顺序为 本设置 → 部署参数 `SLIPSTREAM_AG_ADMIN_URL` → 具体可拨号的绑定地址 → 本机 `127.0.0.1:15000`。
3. **管理地址永不回退公开地址。** 管理接口无鉴权，公开地址是给客户端的入口；把管理探活/下发确认发到公开入口既不正确也会扩大暴露面。管理绑定为 `off` 且没有显式地址时视为未启用，不发请求；部署参数 `SLIPSTREAM_AG_ADMIN_URL=off` 同样表示显式关闭管理探测（来源 `disabled`、不发起请求），而设置值本身不接受 `off` 字面量。
4. **绑定地址是部署事实，不是用户设置。** `SLIPSTREAM_AG_ADMIN_ADDR` 只描述监听；不出现在设置页、客户接口或地址快照。Docker 的 `0.0.0.0:15000` 绑定与 `http://gateway:15000` 拨号是两件事。
5. **地址不产生配置版本。** 三项地址只存运营设置，不渲染进基座网关配置，不触发下发；保存只校验 URL 语法，不做 DNS/TLS/连通性预检。只有改上游、模型、策略等配置才产生版本。
6. **URL 规则统一。** 绝对 `http(s)`、带主机名、端口 1–65535，拒绝账号密码/查询/锚点；去尾斜杠、保留路径前缀；末尾不能是 `/v1`、`/api` 或已知完整端点，避免系统自动拼接后出现 `/v1/v1`、`/api/api`。

**理由**：三项地址的受众和网络位置不同，合成一个必然有一边错。把绑定地址从设置面移走，既减少误配，也避免把管理面监听暴露给客户或写进地址快照。管理地址单独回退、永不回退公开，是在没有新增管理接口鉴权的前提下，用解析顺序守住边界。

**后果**：

- 迁移 `0007` 增加 `gateway_admin_url`，`0008` 增加 `gateway_internal_url`；旧库升级到 head 时原 `gateway_base_url` 保留，新列为空并按回退链解析。
- 新增只读快照 `GET /api/v1/settings/addresses`，返回三项的 `value/effective/source`，不返回绑定地址；来源枚举为 setting/browser/public/deployment/bind/local/disabled/unavailable。
- Docker 默认零配置可用：网关管理监听 `0.0.0.0:15000` 但不发布，平台拨 `http://gateway:15000`；内网兜底保持 `http://gateway:3600`。不新增 TLS、认证、DNS/反代或保存前拨测；这些仍由部署边界负责。

## ADR-049 响应契约单一来源：后端 response_model 生成前端 wire 类型

- 状态：已定（2026-12-04 用户「A 彻底点；为了系统未来的可持续性、可扩展性、结构语义清晰」）；已实施（2026-12-04，批次 3）

**背景**：接口响应原先靠路由 `return dict`，前端在 `web/src/types.ts` 手抄一份 wire 类型；两边各写各的，字段漂移只能靠人肉发现（`ConnectionInfo` 少了后端一直返回的 `endpoints`、`PermissionEntry` 多了后端没有的 `group`、花费区间的 `range` 被写成 `string` 而实际是枚举）。生成契约只覆盖了一部分模型，缺口正好在「没有 response_model」的那些路由上。

**决策**：

1. **每个返回 JSON 的路由必须声明 `response_model`**，响应模型集中在 `api/src/l06_api/responses/<域>.py`；只有 204 删除与 SSE 流（`/playground/stream`）例外。新增/改动接口先改响应模型，再跑 `api/scripts/gen_ts.py`。
2. **响应模型按后端真实形状声明。** 受权限过滤的键（`cost_*`、`markup`、`charge_micro`）在模型里是必填可空，由 `money_filter` 在序列化之后删键；不为了「可能没有」把字段声明成可选，否则前端又被逼着到处兜底。
3. **`*Out` 一律必填，请求模型保留可选。** Pydantic 响应总会序列化默认值（`Field(default_factory=list)` 也会输出 `[]`），所以 `gen_ts` 对 `*Out` 接口不再输出 `?`；请求模型（`…In`/`…Create`/`…Patch`）保持可选，因为客户端可以省略。
4. **存储文档的响应模型对未知键宽松（`extra="ignore"`）。** 旧库可能残留已退役的键（如 `tracing`），读路径不能因此 500；写路径仍是 `extra="forbid"`，未知键是客户端错误。为此 `responses/ops.py` 为 `PolicyConfig`/`GuardrailConfig`/`McpConfig`/`McpServerIn` 各派生一个 `…Out` 副本。
5. **前端不再手写 wire 形状。** `web/src/types.ts` 只保留界面词表（如 `RoutingMode`、`ModelStatusKind`）与派生视图，线缆形状一律 alias 到 `web/src/generated/contract.ts`；要加字段先改后端模型并重生成契约。

**理由**：契约是两端唯一的交汇点，让它由代码生成、只有一处定义，字段漂移就变成编译期错误而不是线上惊喜。必填性的规则按「谁保证这个键」划分：响应由后端保证，请求由调用方决定。

**后果**：

- `api/scripts/gen_ts.py` 增加两条规则（`*Out` 必填、`const` 输出字面量），生成的 `contract.ts` 组件数从 90 增到 190+。
- 前端迁移时暴露并修掉一批历史漂移：`UpstreamModel.parameters` 实际是 `Record<string, unknown>`（后端 `parameters_json`）、列表里的 `last_probe` 只是摘要（`ProbeSummaryOut`，没有 `models/probe_steps`）、`UserTreeNode` 就是 `UserOut`、审计列表是分页信封。
- 旧库残留键、权限过滤键、`null` 与缺键的差别都在契约里显式化；前端再出现「字段可能有也可能没有」的兜底，应视为后端响应模型没有声明清楚。

## ADR-050 W11 反馈批次的口径裁定

- 状态：已定（2026-12-05，W11 用户反馈批次票 78–86）；已实施（2026-12-05）

**背景**：W11 是用户在 3700 环境用完一轮后一次性提回来的反馈（票 78–86），涉及列表布局、公开模型组织、上游模型的公开状态、看板与日志金额显示。这批反馈里有几条与实现期写下的默认口径直接冲突：页签原语原本约定「不传填满模式时行为与现在完全一致」，但用户把「标题/页签条上不要再有那条约 10px 的横向滚动条」列成红线；「公开状态」第一版想过新增字段与单条接口，但用户同时提出「能复用批量接口就不要新增字段与单条接口」；「一屏布局」原本的口径是「表格内部滚动、页面不滚」，而价目页签的三张表各自带分页，根本贴不到同一个底。这些冲突需要一个统一口径，不能各页各判、各文档各写。

**决策**：

1. **页签条一律换行，绝不横向滚动。** 页签原语统一用 `flex-wrap`，不再提供 `scrollable` 参数（已废弃移除）。因此原语「不传 `fill` 时行为与现在完全一致」的口径**被本裁定覆盖**：不传 `fill` 时只有内容区保持旧渲染，页签条换行是全局无例外的红线（回应用户「标题/页签条约 10px 横向滚动条」）。（2026-12-06 修订注记：用户明确页签条也不换行，放不下时截断并悬停显示全名，见 ADR-053。）
2. **模型页三个页签（公开模型 / 上游模型 / 价目）套用「一屏」布局。** `main` 不滚，表格在自己的容器里滚，分页固定可见。价目页签是**规范例外**：三张表各自带分页、无法同时贴底，滚动收进页签内部（`data-slot="pricing-sections"`），每段表体上限 `30vh`；该页的例外口径明确为「表格内部滚动、页面不滚」。（2026-12-15 修订注记：票 174 按规范 6.2 判定第 5 步收敛为单滚动区，竖向滚动只收在 `data-slot="pricing-sections"` 一处，表体不再各压 `30vh` 自滚、改为保底 `min-h-64`；同步 DESIGN.md 第 6 节。）
3. **上游模型的「公开状态」不新增数据库列、不做迁移、不加新接口。** 公开状态由「是否存在一条**启用**的**直连别名**」派生，判定只在后端 `api/src/l05_service/auto_public.py` 一处；切换复用 `PATCH /api/v1/public-models/batch`（单条切换也走批量，`ids` 只带一条），保存即自动下发。
4. **看板右栏是一条轨道，不是一堆巧合的宽度。** 指标顺序改为 词元 → 请求 → 费用；图形类型页签、指标块、成员列三块共用同一条 260px 右栏轨道，宽度常量单一来源（`web/src/components/dashboard/rail.ts`）。
5. **日志金额显示分两档精度。** 单请求金额最多 6 位小数并去掉末尾 0（`fmtMoneyExact`），均价与汇总保持 2 位（`fmtMoneyAvg`）；页面内不再内联 `toFixed`。

**理由**：用户点名的红线优先于实现期写下的默认行为约定；冲突时以红线为准、原语约定让位，并在文档里显式写明让位了哪一句。派生状态比新字段更省事也更可靠：状态本来就是「有没有启用别名」的投影，落库就要同时维护两份真相并处理迁移。复用批量接口保证前后端只有一个心智模型，也省掉一条单条接口的鉴权与测试面。价目页贴不了底不是新规则，而是「一屏」在三张分页表上的具体落法；例外必须写明，否则会被当成违规去「修」。金额两档精度对应两类用途：单笔要看得见真实成本，均价与汇总要稳定可比。

**后果**：

- 页签原语的 `scrollable` 参数删除，调用点已清理；「不传 `fill` 行为不变」只对内容区成立，页签条不再有不变承诺。
- 模型页价目页签内部滚动，`data-slot="pricing-sections"` 是例外口径的落点（票 174 起表体不再各压 `30vh` 自滚，见第 2 条的修订注记）；同页的公开模型、上游模型两个页签按普通一屏规则走。
- 上游模型行新增两个派生字段 `direct_public_model_id` 与 `public_state`（`public` / `internal` / `custom`），前端契约随之重生成；无迁移、无新接口、无新动作。
- 公开状态切换需要 `public_models:write`；上游渠道详情里的勾选列与批量条按同一权限显形，不再按上游模型写权限显形。
- 看板右栏宽度常量落在 `web/src/components/dashboard/rail.ts`，页面与组件都从那里取，避免同一宽度在两处各写一份。
- 日志页单笔金额走 `fmtMoneyExact`（最多 6 位、去尾零），均价与汇总走 `fmtMoneyAvg`（2 位）。
- 本批的词条与票的最终口径同步进 `docs/GLOSSARY.md`（§1.5、§8）与 `.scratch/system-overhaul/` 下的 spec 与票。

## ADR-051 上游模型可手动绑定 models.dev 条目

- 状态：已定（2026-12-05，W11 用户反馈）；已实施（2026-12-05）

**背景**：models.dev 快照里的模型名与厂商实际模型名并不总一致：厂商会在标准名上加前缀/后缀，快照叫别的名字。W4-H 兑入口径是「不做模糊猜测」——只走精确名、唯一大小写不敏感、去 vendor 前缀三阶段，未命中就返回 no-match 让用户手填。用户 2026-12-05 反馈（截图红字）：未命中时应该弹窗让用户自己搜 models.dev、自己映射绑定到哪个模型，选中后直接兑入，减少大量手填交互（如 `nvidia/nemotron-3.5-embed-8b` 快照里没有同名条目）。手填几十个能力/价格字段既慢又容易错，而「该上游模型对应快照哪个条目」是一次人工判定，值得记下来复用。

**决策**：

1. **绑定落库，不做临时映射。** `upstream_models` 增加 `modelsdev_provider`、`modelsdev_model` 两列（迁移 0011，空串 = 未绑定）。非空时它就是该模型兑入的**唯一**匹配来源，优先于名称猜测；不是请求级参数，也不是前端本地状态。
2. **绑定与兑入一体。** `PUT /api/v1/upstream-models/{id}/modelsdev-binding` 只接受快照里实际存在的 `(provider, model)`（否则 404，不猜近似条目）；写入绑定后立即按该条目兑入空键，并沿用写后即下发的既有语义（reason `modelsdev-bind`）。`DELETE` 只清两列、不回滚已写参数，之后回到名称匹配。
3. **搜索只读本地快照、不联网。** `GET /api/v1/upstream-models/modelsdev-candidates?q=` 搜 `model_dev_snapshots`，按空白分词全部命中；排序「model 全等 > 前缀 > 子串 > 其它，短名优先」。前端在「未命中」时直接弹窗（预填去 vendor 前缀的短名），同时保留常驻「手动指定条目」入口；选中即绑定兑入并回填表单。真正拉取 models.dev 的仍只有「同步 models.dev」与每日 job。
4. **绑定失效显式化，不静默回落。** 快照更新后绑定条目可能消失：兑入返回 `status=binding-missing`，不改参数、不回退名称匹配，前端提示重新选择。
5. **不引入模糊匹配。** 搜索是人工显式选择；系统仍不做相似度猜测，避免把错误成本和能力写进配置。

**理由**：名称对不上时继续猜只会写错成本和能力；人工选一次、系统记住，才能让绑定被单条/批量/每日 job/新建模型自动继承。只读快照搜索把一次按钮点击保持在本地，符合「控制台不隐式联网」的既有口径；绑定放数据库而不是前端，才能让后台任务也拿到同一事实。

**后果**：

- 迁移 0011 两列；`UpstreamModelOut`/`UpstreamModelPatchOut` 出参加 `modelsdev_provider`/`modelsdev_model`，`contract.ts` 与生成段重生成。
- 新增两条端点（搜索 read、绑定/解绑 write）与 `ModelsDevCandidateOut`/`ModelsDevCandidatesOut`/`ModelsDevBindingIn` 契约；endpoint inventory / authz gate 的清单随之更新。
- 单条/批量/每日兑入统一「绑定优先」；绑定指向的条目消失时返回 `binding-missing`，由用户重新绑定。
- 前端上游模型抽屉：未命中不再只 toast 警告，而是打开搜索弹窗；能力区显示当前绑定并可解除。
- 测试覆盖：搜索排序与分词、绑定后按显式条目兑入（provider 优先定价）、绑定失效不改参数、未知条目 404 不写绑定、解绑回退名称匹配，以及端点 RBAC/401/403。

**修订注记（2026-12-28，models.dev 未绑定自动定价改为市场中间价与同族名称匹配；用户再次明确并纠正旧实现）**：用户指出 models.dev 自动兑入的首要依据是**模型名称**，同前缀后缀变体应归为同族；公司自用/不在 models.dev 的上游（如 qianxin）应参考同模型全部市场报价的**中间价（median）**，绝不能挑单一供应商、按 provider clue/已有价格锚定，或逐桶取 max。上一版 2750120e 的 provider clue 优先、已有价格反查锚定、legacy 逐桶 max 均为错误实现，现由本节覆盖（绑定与搜索语义不变）。
- 匹配：快照 row.model 与上游 row.name 统一规范化——trim、去前导 `~`、casefold、取最后一个 `/` 后的 v-id basename（`deepseek/deepseek-flash`/`~DeepSeek/DeepSeek-Flash`→`deepseek-flash`）。优先级：①规范名精确全组（所有大小写/namespace 镜像一并纳入，不要求唯一）；②否则正向边界前缀家族：`norm.startswith(query+分隔符)` 的全部行，分隔符为 `- _ . : @` 或空格；③否则反向取**最长**较短规范名前缀对应的精确行集合（如 `muse-ember-1.1:free` 只取 `muse-ember-1.1` 各行，不并入 `muse-ember` 旧代）。精确存在不扩张（`glm-5.3` 精确存在时不并入 `glm-5.3-flash`）；无分隔符边界的子串不匹配。
- 定价：仅显式绑定 `(provider, model)` 保持精确整行报价，缺桶/0 报价自动兑入不写、保持 NULL/`skipped-manual`，绑定消失仍 `binding-missing`。用户 2026-12-28 再次裁定（覆盖先前“含 0 标准”）：“用户要标就自己标 0，没填就默认用 models 数据填充，如果 models 也没有，就留空”。因此绑定后的自动兑入也属 auto：models.dev 0 报价不写 0；未绑定行以全组全部同族 provider 行作市场样本，四桶各桶独立计算正报价 Decimal median（仅非布尔、有限、严格 >0 参与；显式 0 不参与且不自动写；奇数取中位，偶数取中间两值算术平均；结果交 `validate_cost` ROUND_HALF_UP 转 micro）。缺失/仅 0 桶不参与其他桶，无正报价保持 NULL/`skipped-manual`；用户已有非空（含手填显式 0）永不覆盖，只补 NULL；用户 2026-12-28 已确认：没填才自动填、已有非空保留，不自动重算/刷新已有值。手填 0 只保留该桶，不影响其他空桶样本，所有匹配行正报价仍参与。`skipped-ambiguous` 仅保留常量与前端兼容，不再由未绑定定价产生。provider clue、已有价格锚定、逐桶 max 均退出价格路径；`_order_group` 仅保留给参数合并顺序（参数语义不变）。返回的 provider/model 元数据取确定性首行（最丰富→provider→model），不是价格来源选择。
- 数据核对（pre 快照只读副本）：`qianxin/deepseek-flash` 规范化后反向最长基名 `deepseek-flash`，匹配 13 条；input/output/cache_read 严格正报价各 9 条（3 个显式 0 与空 cost 行不参与 auto），median 仍分别 0.15/0.6/0.003 USD/1M（150000/600000/3000 micro）；cache_write 仅两条显式 0，无正报价，不自动写，保持 NULL/`skipped-manual`（不再补 0）。现有非空 input/output 不被覆盖，空 cache_read/cache_write 若执行只补 cache_read=3000 micro，cache_write 保持 NULL/`skipped-manual`。边界核对：`glm-5.3` 精确 142 行不扩张；`sensenova-6.8-flash` 无精确，正向仅取 `sensenova-6.8-flash-lite`；`muse-ember-1.1:free` 无精确无正向，反向取最长 `muse-ember-1.1`（17 行），不并入 `muse-ember`。
- 测试证据：第一版单测先红后绿（旧实现 20 failed/22 passed → 42 passed），覆盖精确聚合/大小写与 namespace、正反向边界与最长基名、精确不扩张、奇偶 Decimal median 与 HALF_UP、缺失桶、outlier 不影响、绑定精确、provider hint 不挑单家及无匹配不写。positive-only 裁定后再次先红后绿：旧实现定位 8 failed/2 passed（仅 0 样本自动写 0、含 0 样本 median 偏移、绑定自动写 0 等）→ 修订后单测 45 passed（新增仅 0 保持 NULL、正报价排除 0 改变 median、手填 0 不影响其他桶正报价样本、绑定自动忽略 0/不借别家正向断言）；相关 API/权限/审计/定时任务集成 66 passed，新增 cache_write=0 在未绑定/绑定自动兑入均保持 `skipped-manual` 断言，未放宽任何权限/安全断言。

**修订注记（2026-12-28，单模型抽屉统一改为手动保存才落库：新增只读 draft 预览 + PATCH 保存扩展；覆盖本 ADR “绑定落库/即时兑入”在单模型抽屉中的旧交互）**：用户明确要求编辑抽屉里带保存按钮的所有修改（含 models.dev 兑入、手动绑定、能力参数、四桶成本）都先留在本地草稿，**只有点击「保存」才提交服务端**，禁止点击兑入/绑定即落库或推进基线；放弃草稿时服务端数据必须完全不变。原先单模型抽屉调用旧单条即时兑入/绑定端点的行为被否定，旧端点仅保留兼容与后台/批量用途。
- 新增纯预览 `POST /api/v1/upstream-models/{id}/modelsdev-draft`（权限同单条兑入：`billing:cost` + `upstream_models:write`；**不加** `apply_queue_turn`）：请求 `ModelsDevDraftIn {provider?: string="", model?: string=""}`（extra forbid，长度 ≤64/255）。两字段同时空 = 按模型名自动匹配并以本地草稿绑定状态（空）覆盖 server row 的持久绑定；同时非空 = 用该显式绑定预览且精确条目必须存在于库内 stored snapshot 否则 404（不联网）；只给其一 = 422。服务 `models_dev.preview_adopt` 只读 stored snapshot、只对临时克隆 ORM 行调用 `_adopt_item`，不修改真实 row/不写 session、不产生 audit/版本/updated_at/apply/revision、不刷新或改写快照、不联网；沿用只填空、手填非空（含 0）永不覆盖、正报价 median、显式绑定整行报价且 0/缺桶留 NULL。返回 `ModelsDevDraftOut` 继承既有 `AdoptModelsDevResult`（`id,name,matched,status,provider,model,refreshed=false,results,filled,params_source`）并新增 `parameters`、四桶成本 API 字符串（`pricing.micro_text`，可为 null）与草稿拟用绑定 `modelsdev_provider/modelsdev_model`；未匹配仍返回当前行 parameters/costs/binding 稳定形状（`no-match`/`binding-missing`）。
- `PATCH /api/v1/upstream-models/{id}` 扩展：`UpstreamModelPatch`/`UpstreamModelEdit` 新增可选 `params_source`（仅 `manual`/`models.dev`，且需与 `parameters` 同现；改 parameters 时以 payload 为准保留 models.dev 来源，未带沿用旧 manual 语义，显式 manual 手改保存 manual）、`modelsdev_provider`/`modelsdev_model`。绑定字段任一出现即按绑定对处理，None 归一为空串：成对非空须精确存在于库内 stored snapshot 否则 `NOT_FOUND`(404)，只一个非空 → `VALIDATION_ERROR`(422)，都空 = 显式解绑；所有新字段在任何 mutation/版本占用前校验，参数/来源/四桶成本/绑定/版本在同一乐观并发事务保存，冲突 409 或校验失败不得部分持久化。只有手动保存 PATCH 才修改真实绑定/参数/成本；启停/冷却等原有字段立即生效语义与测试不变。
- 兼容边界：保留旧 `POST /api/v1/upstream-models/{id}/adopt-modelsdev`（即时兑入并保存）、`PUT/DELETE /api/v1/upstream-models/{id}/modelsdev-binding`（立即绑定/解绑）与批量 `POST /api/v1/upstream-models/adopt-modelsdev` job 行为；它们不属于抽屉保存流程。`api-contract.md`（手动说明 + gen_ts 生成段）与 `web/src/generated/contract.ts` 同步重新生成（112 路径/144 操作 → 113 路径/145 操作）。
- 测试：先红后绿新增集成测试 `api/tests/integration/test_upstream_model_draft_save.py`（旧实现 8 failed：预览 404/PATCH 422 → 实现后 9 passed，含追加的 pending unpriced reprice 隔离回归），覆盖自动/显式预览与正确参数价格、全列+version+updated_at+snapshot 字节/mtime+audit/revision 零变化、空草稿绑定覆盖 server row 绑定、显式预览不写绑定、只读校验 422/404/未匹配稳定形状、PATCH 一次保存 preview 参数来源绑定价格并可重取、空/None 显式解绑、非法单绑定/不存在条目/非法来源/版本冲突拒绝且真实行全列零部分变化、预览与保存的 billing:cost/upstream_models:write/401/403 边界、手填 0 在预览保留且不写回，以及预览补缓存价不触发 reprice（pending 事件 cost/charge/balance/ledger/billed_at 不变）而保存 PATCH 仅 reprice 一次、重复保存 reprice 为空。旧单条兑入与 PUT/DELETE 绑定端点保留兼容并向 endpoint_whitelist 登记 3 条“抽屉不再调用”原因，endpoint_inventory 闸通过（145 操作/131 调用/14 白名单）。

## ADR-052 采用统一界面规范：通用规范加项目登记，巡检记录归档

- 状态：已定（2026-12-06，用户逐条批注）；已实施（W12，票 87 至 89，2026-12-06 合入 main；交底 `docs/plans/w12-ui-spec-landing.md`）

**背景**：W7 修过的界面问题在后面的波次又原样出现。用户判断缺一份界面设计规范，请两位老师各写了一份建议，要求整合成一份通用规范，以后统一按它开发和审计，并要覆盖信息门户、电子商务、社区论坛、在线工具这些还没做的站点类型。整理时找到三个原因：界面裁定按波次追加在 `docs/DESIGN-AUDIT.md` 这本流水账里（W7 的细则还进了归档目录），新一波的实施者只读自己的交底；修复只改代码不留检查；现有检查多数对源码字符串做断言，过时后还盯着已删的功能。

**决策**：

1. **采用 `docs/UI-DESIGN-SPEC.md` 作为界面规范的唯一通用出处。** 定稿时是 v2.0，2026-12-06 升到 v2.1（补充裁定第 8 条）。以老师给的《Web 界面设计与开发规范（通用版 v1.0）》为底，吸收《前端 UI 通用规范（Agent 交付版）》。在用户另定位置之前，本仓库这份就是出处。
2. **规范按类型写，不逐个罗列页面。** 三种站点类型（应用型、内容型、营销型），七个页面族（列表页、详情页、表单页、工作台、仪表盘、内容页、门面页）。新页面先归族；具体页面属于哪个族写在项目登记里，不写进规范。
3. **规则分三层存放。** 通用规范；仓库根目录 `DESIGN.md` 登记本项目的取值与例外；仓库根目录 `AGENTS.md` 只放八条红线并指向前两份。工单、交底、评审意见只引用条款编号，不复述、不另立规则。
4. **`docs/DESIGN-AUDIT.md` 停止追加。** 仍然有效的项目取值搬进 `DESIGN.md` 之后，整份文件归档到 `docs/archive/`。ADR-044 里「规范正文写进巡检记录新的一章」的做法到此为止。
5. **检查按规范的编号对应（G-01 至 G-19）。** 修界面缺陷必须归到条款，并留下一条修复前会失败的检查。新写的检查优先断言渲染后的行为与结构，不再新增对源码字符串的断言。
6. **两项项目取值。** 不提供撤回（把已经执行的操作退回去），维持 ADR-044 的三处确认，可逆操作直接执行并用提示说明结果与去向；错误类与警示类提示改为至少 8 秒，成功与信息类仍是 3 秒。
7. **通用规范里的四条口径。** 技术栈（React、Tailwind、shadcn 方式的原语层、lucide）是推荐，不强制，换栈的项目自己做等价替换；图标库默认 `lucide-react`，一个项目只用一个；目录只锁依赖方向，不锁目录名与命名惯例；不建统一的脚手架，新项目先搭脚手架，由项目自己设计、自己组装。

**补充裁定**（2026-12-06，落地前问询）：

1. **这一波只登记、不对齐。** 现状与规范不一致的地方（卡片带浅阴影、按钮的尺寸与变体、行内图标尺寸、没有统一的四态容器与 `IconButton` 原语等）全部登记在 `DESIGN.md`。要不要对齐、怎么对齐，下一波单独规划。
2. **用词。** 「撤销」指把没保存的改动改回已保存的值，不再用「恢复」表达这个意思；把已经执行的操作退回去叫「撤回」，本项目不提供。界面上现有的「恢复」「恢复全部」是下一波要改的用词。
3. **「页面类型」并入「页面族」。** 词表与路由注释只留页面族这一套名字。
4. **规范的出处**定为本仓库的 `docs/UI-DESIGN-SPEC.md`，提交后算 v2.0 定稿；别的项目复制一份并写明采用的版本。智能体的说明文件只用 `AGENTS.md`，不建 `CLAUDE.md`。
5. **规范里的「禁止裸值」（0.4 与门禁 G-01）**只管视觉数值；用 `[var(--…)]` 引用 token、栅格模板、选择器变体这三类写法不算。
6. **上次代码结构体检发现的清理项推迟**（含 `web/src/lib` 反向引用界面组件的 13 行），先把规范整理好。
7. **审计节奏。** 每一波收尾，审查者对这一波改到的页面按规范第 22 章过一遍；全站全量审计放在下一次大改版之前做一次。
8. **规范升到 v2.1**（2026-12-06）。维护者看过页面规划与布局的补充建议后同意写入，并要求清理过时的写法；明细见规范第 25 章「第五轮调整」。本项目采用 v2.1。v2.1 新增的默认值（6.6 至 6.8、14.4、20.10）这一波同样只登记、不对齐，差异留给对齐那一波核。门禁仍是 G-01 至 G-19。

**理由**：复现的根因是规则找不到、修复留不下检查，不是缺规则。按类型写是为了规范不随页面变多而膨胀。技术栈、目录、脚手架这三处留自由，是因为同事各有习惯，强行统一只会让人绕开规范；而依赖方向对应真实出过的缺陷（`web/src/lib` 有 9 个文件反过来引用界面组件），一条规则检查就能保证，所以保留为硬性。

**后果**：

- W12 交底 `docs/plans/w12-ui-spec-landing.md`：建 `DESIGN.md` 与 `AGENTS.md`、归档巡检记录并改引用、检查对应到规范编号并补四条缺的检查（依赖方向、图标、分页定位祖先、门禁清单一致性）、错误类与警示类提示时长和图标线宽两项改动。
- 术语门禁的现行文档清单加入 `DESIGN.md`、`AGENTS.md`、`docs/UI-DESIGN-SPEC.md`，去掉巡检记录。
- `docs/DESIGN-AUDIT.md` 里仍然有效的项目取值（确认清单、提示与通知策略、保存生效的文案、数字格式、延迟分位色、动作语义色、表格与看板细则、一屏布局配方与例外）以 `DESIGN.md` 为准。
- 行内图标尺寸与规范默认值不同，登记在 `DESIGN.md`（规范 7.11 允许项目取值）；图标线宽统一到规范默认的 2。

## ADR-053 对齐那一波：按界面规范调整管理台页面

- 状态：已定（2026-12-06，两轮问询加提交前的三条批注，用户逐条批注；原先开着的小项都已定）；已实施（交底 `docs/plans/w13-ui-spec-alignment.md`，实施票 90 至 104 在 `.scratch/system-overhaul/issues/`，2026-12-07 随 `359a19f` 合入）；2026-12-09 实施审计后开了一轮整改（规格与票 115 至 123，见本条末尾）

**背景**：W12 把规范落成了三层文件，现状与规范的差异只登记在 `DESIGN.md` 里、没有改（ADR-052 补充裁定第 1 条）。规范升到 v2.1 后又多了页面规划与布局的默认值（6.6 至 6.8、14.4、20.10），还没有对照过本项目。这一波就是把这些差异逐条处置。2026-12-06 用户看完 W12 的审查报告后批注了四条，并要求边问边记地规划这一波。

**处置原则**（用户的立场，2026-12-06）：不因为个人喜好偏离通用规范，规范是为了可持续、可扩展、品牌一致。所以规范里的规则一律照做，默认值取规范的值；确有必要不同的，在 `DESIGN.md` 登记为项目取值并写明理由。主会话原先推荐的「页面布局默认保留现状、只改明显不好的」撤回。用户同时说明：不必为代价畏手畏脚，把事情办好最重要；实施仍由用户安排 agent 推进。

**第一轮问询已定**（2026-12-06）：

1. **页签条固定一行，写进通用规范。** 不换行，也不出现横向滚动条；放不下时页签文字截断显示省略号，悬停或键盘聚焦时显示完整页签名；页签超过 7 个时改为下拉或分组。理由是用户说的：窗口宽度变化时，换行的页签条高度会来回变，下面的内容跟着跳。落点是规范 8.2 与门禁 G-12（规范 v2.1）。这条修订 ADR-050 决策 1：用户当时要的是去掉页签条上那条约 10px 的横向滚动条，W11 把它做成了换行。运营设置页手写的子导航是同一类东西，一并改用统一的页签原语。
2. **`web/src/lib/page-modules.ts` 移出 `lib`。** 它是懒加载路由表，反过来引用 15 个页面。
3. **行尾用 `.gitattributes` 管。** 解决在 Windows 上全新克隆时行尾变成 CRLF、按整段原文断言的测试失败的问题。
4. **这一波的范围三类都纳入。** 设计登记里已登记的差异；规范 v2.1 新增的默认值还没有对照过本项目的部分；W11、W12 回执里登记的现状不一致。
5. **开工顺序。** 先把规范改动提交到 `main`（不 push）；再由主会话合 W12 的集成分支、解冲突、把设计登记与 README 的版本指向改成 v2.1；然后是 `.gitattributes` 等第 0 张票；对齐的票由用户安排别的 agent 实施。前两步已完成（`b7563d1`、`e42caac`、`0854657`），都没有 push；合并后的 `main` 门禁 21 项全过。
6. **先做样板。** 原语这一层的改动先在两个页面做样板（一个列表页、一个表单页），用户认可后再铺到全站。
7. **验收方式。** 有看得见变化的票，回执附同一页面、同一窗口尺寸的改动前后截图，由用户过目；不引入新的视觉比对工具。
8. **日志结果分类（用户新提出）。** 使用日志里没有 HTTP 状态码的请求现在统一显示「无状态」，信息量太低。用户的方向是给日志落一个结果分类字段，列表可以筛，筛选项放进现有的响应状态下拉。做法见下面「日志结果分类」。
9. **其余待裁定项按推荐的做。** 推荐由主会话给出，用户可以否决。

**第一轮按推荐落定的做法**（每条都可以否决）：

- `.gitattributes` 写两行：`* text=auto eol=lf` 与 `*.ps1 text eol=crlf`。`verify.ps1` 另外补回 UTF-8 BOM（属性文件管不了 BOM；丢了 BOM 时 Windows PowerShell 5.1 按 GBK 读，脚本解析报错，是 W11 提交 `729bf18` 带进来的）。加完做一次全仓行尾规范化，入库内容会变的只应是入库时本身就带 CRLF 的那几个文本文件，以规范化后的实际差异为准；出现意料之外的大文件差异就停下来查原因。验收是模拟一次全新检出跑前端单测。
- `page-modules.ts` 放到 `web/src/` 根目录，与 `routes.ts` 并排，这一层登记为路由层；依赖方向检查的允许清单回到 13 行。
- G-01 至 G-06 只补三条扫类名、不新增依赖的检查：G-01 视觉裸值（先记存量基线，只拦新增）、G-02（`transition-all` 与动画布局属性）、G-03（渐变文字、发光、彩色阴影）。G-04、G-05、G-06 维持现在的局部覆盖。
- 看板日期上限那道检查补进 CI 与 Windows 版门禁脚本，并从门禁清单的已知差异里去掉。
- 词表里「运营设置三分区」照代码改成四个分区（连接地址、系统参数、汇率、系统状态）。
- 只读页面（数据看板、快速上手）的唯一主操作保持写「无」。
- 图标 24px 那一档不专门造数据验证，做浏览器验收时遇到了顺带量。
- 归档索引与旧交底里的历史路径不动。

**第二轮问询的裁定**（2026-12-06；主会话逐条列了「全部按规范调整会怎么改」，用户答「其他都按推荐」并批注三处）：

登记为项目取值的五条，写进 `DESIGN.md`，理由在括号里（原为六条；第 1 条后来写进了通用规范，编号不重排）：

1. 列表默认露出的列数含操作列在内不超过 7（规范 6.7 的默认原来是 5 至 6 列；用户批注「还有个操作列呢」）。**这一条后来不再登记为项目取值**：同日用户批注定了写进通用规范 6.7，不含操作列默认最多 6 列、次要列收进列设置，含操作列最多 7 列；本项目照规范执行。编号保留只为引用方便。
2. 筛选放上方工具条，全站统一（规范 6.7 允许上方工具条与左侧常驻栏二选一；一屏布局下表格横向空间紧）。
3. 看板的时间范围选择留在页头右侧（规范 6.8 写的是页头下方的工具条；页头固定，效果相同）。
4. 上游渠道的列表与详情不改成左右分栏（规范 6.6 第 1 条；上游详情是带页签的表单页，按 6.6 属于改设置，不是只读详情）。
5. 保存按钮的文案不变（规范 10.4 写「保存中…、已保存」；保存后要等基座网关下发，「已保存」会让人以为已经生效，见 ADR-044）。
6. 四态容器维持 W12 的等价登记，不另建 `DataState`（规范 19.2；表格的四态已经收在 `DataTable` 一处）。

写进通用规范的条款：

7. 每页条数的档位是 25、50、100、200，默认 50。用户要求把通用规范也改过来：规范 6.7 与 17.5 已改，第 25 章第六轮有记录。列表默认列数（上面第 1 条）也按用户同一天的批注写进了规范 6.7。

牵涉以前裁定的两条：

8. **确认清单**（修订 ADR-044 决策 5）。批量删除、重置密钥与密码加普通确认，并写明影响的条数；回滚到旧版本升为强确认，要输入「回滚」二字；可逆的操作照旧直接执行（规范 10.3、20.1）。
9. **表单页的保存位置。** 整页保存的（上游详情的连接表单、公开模型、网关策略）改成贴底常驻的操作栏，页头不再放保存（规范 6.3、第 12 章）。页内分区自带独立保存的不套这个设计，保存留在分区里：运营设置的三个分区（连接地址、汇率、系统参数）、价目页签的三张表、用户设置的显示名。抽屉与对话框里的保存本来就在浮层底栏，不动。

其余按清单对齐（清单是主会话发的 37 行，用户看过并同意）：

10. 视觉取值（清单 1 至 8）：颜色、字号、圆角、阴影、层级、时长、侧栏宽 240 与 64、表格行高。
11. 原语（清单 9 至 16）：控件三档 32、36、40；`outline` 改名 `secondary`；`Button` 加 `loading`；新建 `IconButton` 与 `StatusBadge`；焦点环改外描边；输入类的边框与聚焦；确认按钮写动词。
12. 页面骨架（清单 18、21 至 25、28 至 30、33、34）：「新建」移到页头；标识列冻结；已选条件标签与清除全部；筛选项命中数量（要后端）；筛选、排序、分页写入 URL；命令面板；快速上手页只留一个主按钮；看板每张卡带上一等长时段的环比（要后端）；模型试验的输入框随内容增高；必填星号与密码显示切换。清单 24 的「更多筛选」核对后不做：这一波没有页面的筛选超过 5 个（日志页是五个，搜索框算工具条里的页面内搜索）。
13. 反馈（清单 35）：错误类提示带「重试」或「查看详情」。

主会话的两处更正（都在清单里写过，这里改口）：

14. 表格单行行高统一用规范的默认档 40。原先推荐日志与审计用密集档 32，核对后发现 32 的行里放不下最小一档 32 的行内按钮：上下没有留白，相邻两行的按钮贴在一起，不符合规范 15.3 的 8px 间距，所以不用 32。
15. 规范字号最小一档是 12/16，本项目多一档 12/18。取值改成 12/16，类名 `text-2xs` 保留（597 处，94 个文件），在 `DESIGN.md` 的映射表里写明它就是规范的 `text-xs`。
16. `web/src/lib/route-preload.ts`（路由预取）跟 `page-modules.ts` 是同一层，一并移到 `web/src/` 根目录；它和它的测试是第一轮漏数的。
17. 规范 2.2 弱文字的浅色推荐值 `#64748b` 叠在次级面上只有 4.34:1，达不到规范 2.4 自己要求的 4.5:1。通用规范的推荐值已改成 `#667085`（第 25 章第六轮）；本项目用的本来就是 `#667085`，所以弱文字这一项不用改。

**日志结果分类**（第二轮问询，2026-12-06）：

- 三类：超时（字段值 `timeout`）、客户端断开（`client_abort`）、上游错误（`upstream_error`）。用户原话是「客户断联」，按推荐改成「客户端断开」，与词表里「客户端认证失败」同一叫法。
- 按根因分类，三类互斥。顺序是：有一次尝试超时就是超时；有一次尝试被上游拒绝或报错就是上游错误；只是调用方提前断开（请求没有最终响应）才是客户端断开。用户举的那条（第一次连接超时 11 秒，第二次进行到 7 秒时客户端断开）归超时。
- 超时只设一类，不分连接超时与响应超时（分开要靠报错文字，基座网关升级改了措辞就会分错）；尝试链里保留报错原文。
- 存储：日志事件表加一列，入库时算好，历史数据一次性回填。不在查询时现算，因为尝试记录有保留期、过期就删，而且筛选要排在分页之前。
- 规则放在一处，配基座网关两个版本的报错样例做测试；对不上已知文字的失败归上游错误；升级基座网关后重跑一次回填。
- 筛选：下拉首项改成「全部状态」，分「响应状态」与「结果分类」两组；搜索框语法加 `result:`；「全部错误」把三类都算进去。
- 展示：状态与尝试链用分类名替掉「无状态」。
- TCP 请求没有状态码是正常的，不算客户端断开。
- 顺序：后端单独一张票，可以先做；前端跟在日志页的列表对齐之后，由同一个 agent 接着做。

**后果**：

- 交底 `docs/plans/w13-ui-spec-alignment.md`；需求规格 `.scratch/system-overhaul/spec-w13-2026-12-06.md`；实施票 90 至 104；补充需求规格 `spec-w13-followups-2026-12-06.md`（三件小事与四件开着的旧事项）。
- 词表第 9 节新增「结果分类」「超时」「客户端断开」「上游错误」。
- ADR-044 决策 5 加修订注记。
- 规范 2.3、2.4、6.7、15.1、17.5、22.4 与第 25 章第六轮、「内部一致性核对」。
- `DESIGN.md` 由实施票更新：第 2 节的取值表、第 21 节的原语差异、第 8 节的确认清单、第 20 节的检查映射，以及上面登记的五条项目取值。
- 规范 2.2 弱文字的浅色推荐值更正为 `#667085`（第 25 章第六轮）。

**提交前的三条批注**（2026-12-06，用户看完规划汇报后）：

- 输入框边框按规范 2.2 走，不加深。用户要求通用规范内部有分歧的地方要更新：规范 2.4 去掉了「输入框边框 3:1」这一项，15.1 与 22.4 同步。这是知情的选择，输入框的边界因此达不到 WCAG 1.4.11 对控件边界的 3:1（2.2 推荐的强边框叠在白底上是 1.53:1）。
- 列数写进通用规范 6.7：不含操作列默认最多 6 列，含操作列最多 7 列，次要列收进列设置。本项目不再登记这一条；上面第 1 条的编号保留只为引用方便。
- 提交前先安排别的 agent 检查一遍冲突、偏差、错误，再提交到 `main`（不 push）。检查做了四路（规范前后两半、交底前后两半），查到的问题逐条对着原文核实后改掉，规范里的改动记在规范第 25 章的「内部一致性核对」。
- 提交以后（`608e874`）维护者又定了三处：规范版本不升，仍是 v2.1；第二至第四轮调整属于 v2.1，版本表已对应；规范 2.3 补齐深色主题的语义色与两套主题的图标用色推荐值（色值由主会话选，可否决）。本项目按处置原则跟着对齐，归票 91：深色主题的语义色文字、图标用色与浅底取规范的推荐值（浅底由同色 14% 透明改成实色），浅色的图标用色改成与文字同值。
- 再往后维护者确认了三件小事的落点（需求规格 `.scratch/system-overhaul/spec-w13-followups-2026-12-06.md`）：规范 2.4 写明半透明取值按叠在容器面上算；前端静态检查加一条「小尺寸按钮挨着输入类控件」的棘轮检查，票 90 加、票 91 下调基线；票 91 的样板截图加一组深色主题下五档语义色的复核。另有四件以前几波留下的决策仍开着：推送与重建构建产物的顺序及票 36、看板冷首开预热、仓库外残留的去留、结构体检的余下清理；现状与建议记在那份规格的 Further Notes 里。
- 四件旧事项维护者批注「没问题」，都按建议定了，拆成票 105 至 109（做法在交底第 14 节）：推送放在票 91 样板过目之后，推完由用户手动触发 CI 的 freeze-deps 并取回产物，票 36 再开工（时点写在票 36 上）；看板冷首开等票 98、99 做完后实测一次再定做不做预热（票 106，只出报告）；`w12-integration` 工作树摘掉、分支保留，维护者裁定核对完直接摘，不用再给他看核对结果（票 105；工作树里的依赖目录是指向主工作区的联接，先摘联接）；结构体检的余下清理排在 W13 之后，先分后端、前端、测试与适配器三张只读复盘票认定还剩什么（票 107 至 109），范围与顺序等复盘出来再定。

同一次核对里按处置原则补进对齐范围的一件事：14 号正文（Tailwind 的 `text-sm`）的行高从 20 改成 22（规范 3.2 的阶梯），清单里原来漏写，归票 91，用户可以否决。

**实施审计后的三条裁定**（2026-12-09，主会话审计 W13 的实施后列出待定项，报告在 `.scratch/system-overhaul/w13-implementation-audit-2026-12-09.md`）：

- 单条删除公开模型、上游模型、连接密钥不加确认框，维持点一下直接执行。用户：现在用起来没有用户反馈有问题。
- 日志的「全部错误」维持现状，仍包含「最终成功、但中途有过失败尝试」的请求。用户：担心越改越臃肿，而且不影响显示效果。已知差别记在这里备查：看板上的错误次数按最终状态码算，不含这类请求。
- 看板八张指标卡的比较行统一对比卡面的大数字：缓存卡比缓存词元数，成本卡比成本金额，不再比较命中率与毛利率。没有上期数据时比较行不隐藏，写「无上期数据对比」。用户批注原话：「我觉得都按大数字来对比吧，而且如果没上期的情况下，这个信息也保留吧，就显示无上期数据对比」。规范 6.8 只要求每个指标带上期对比并写明对比的时段，没有规定无数据时隐藏，所以不改通用规范；`DESIGN.md` 第 11 节与词表里「上期无数据」词条随实施更新。配套的做法由主会话定，用户可以否决：
  - 上期有用量但该指标为 0 或算不出（比如上期没有流式请求）时，比较行写同一句，不再分两种说法。
  - 卡面说明里照样写对比的是哪一段（接口已经把这段起止带回来），看的人知道是哪一段没有数据。
  - 当期算不出这个数的卡（比如卡面已经写「样本不足」）不显示比较行，维持现状。
  - 涨跌色跟着大数字走：缓存词元数是量类，用中性色；成本金额与费用一致，涨是警示色、跌是成功色。

**审计后的整改与排期**（2026-12-09，拆票时用户批注）：

- 审计查出的六类问题开一轮整改：规格 `.scratch/system-overhaul/spec-w13-rectify-2026-12-09.md`，实施票 115 至 123。拆法用户批注「就按推荐」：响应式矩阵排最后，等看板比较行、图标按钮、裸按钮三块做完再跑最后一轮；红线 2 的检查排在图标按钮尺寸之后；看板两块、按钮两块不合并成一张。
- 整改和 W14 的后续并行，不互相等。用户原话：「直接开不就好了？我觉得放w14里做没事毛病吧，记得记录好adr、spec和票」。两边会改到同一批文件（指标卡与比较行、列表页与表格组件、矩阵脚本、设计登记、前端静态检查脚本），合并时后到的一方按改动逐处落，不整文件覆盖。后半句主会话的理解是：做过的照常记 ADR、规格和票。这一轮因此只有规格和票，没有另写交底：开发 agent 从提交 `2663819` 起照规格直接做，提交挂在 w14 名下，回执落在票上。
- 开发 agent 的做法和规格不一样的地方记在对应的票上（「进度」一节），等用户定：看板时间窗（ADR-057 定了不改后端）、图标按钮的档位、改写编辑器的段落导航。

**2026-12-15 补记（票 147）：日志的筛选项命中数量改随列表返回，独立计数端点删除。**

本轮把「每改一次筛选要跑两趟 10,001 行封顶计数」并成一趟，日志页的响应状态与结果分类命中数改由 `GET /api/v1/logs` 的 `filter_counts` 随列表返回，`GET /api/v1/logs/filter-counts` 删除。删除前做过消费者检索：`web/src`（前端只有 `pages/logs.tsx` 读计数，已改为读列表响应）、`ops/`（门禁、响应式矩阵、验收脚本）、`api/tests` 与契约生成物、`docs/api-contract.md` 均无该路径的调用或声明；仓库外的调用方无从核实，契约面以 `docs/api-contract.md` 为准。

其余列表的独立计数端点（`/api/v1/audit-logs/filter-counts`、`/upstreams`、`/public-models`、`/upstream-models`、`/users`、`/api-keys`）保持原样；「计数与列表分开请求」这条口径因此多了一个例外，已同步到 `docs/GLOSSARY.md` 的「命中数量」词条与 `DESIGN.md` 第 18 节 FilterSelect 行。契约重生成后接口面 102 条路径 / 133 个操作，`docs/api-contract.md` 里 `has_error` 那段已写明「票 147 起随列表返回，独立计数端点已删」。

## ADR-054 登记超宽屏档位 xxl(1920)：宽屏放弃内容限宽

**背景**：W14 票 110 把内容区封顶从 120rem(1920) 收到 Tailwind 默认断点 `2xl`(96rem=1536)，票 111 在矩阵里加了 2560 档。维护者看完 2560 的效果后认为不该一刀切封顶：表格与图表在 2560 窗口下还有一半宽度没用上。但封顶只在视口 >1840 才起作用，默认五档最大 1536 够不到这个开关，而规范 14.1 只允许 Tailwind 默认断点。

**决策**：

1. **登记一档 `xxl`（`--breakpoint-xxl: 120rem` = 1920）**，写进通用规范 14.1 的断点表（前五档仍是 Tailwind 默认值），项目取值与用途登记在 `DESIGN.md` 21.1。这是全站唯一允许的自定义断点 token。
2. **只用在壳层一处**：`max-w-(--breakpoint-2xl) xxl:max-w-none`。`<xxl` 维持 1536 封顶，`≥xxl` 铺满侧栏与内边距之外的全部宽度。门禁 `static.breakpoints` 断言：除 `--breakpoint-xxl` 外不得有自定义断点 token，`xxl:` 变体只允许出现在 `app-shell.tsx`。
3. **指标卡不跟着加列**：两档都是 4 列 2 行，满宽后 2560 下 555/张。维护者知情选择——表格与图表吃满宽度的收益优先于卡片的留白观感。
4. **遗留**：满宽后表单页（设置、公开模型编辑、上游详情）没有页面级上限，字段会跟着变宽，与规范 4.4「单个表单字段限宽」不一致；需要时另立「页面级限宽」票，不在本 ADR 范围内。

> 状态：决策 1–3 已被 ADR-055 取代（2026-12-08）；遗留第 4 条同时作废（2026-12-11 核对）。`xxl` 档已撤回、外壳始终流式，不存在「满宽后表单页失去上限」这一状态；表单字段行与正文说明的上限由规范 4.4 规定，2026-12-15 由票 164 落到内容块（表单字段行与搜索框 ≤48em、正文与说明 ≤40em，表格、图表、看板吃满）。本条只留作背景。

## ADR-055 外壳纯流式，限宽下沉到内容块（取代 ADR-054 决策 1–3）

**背景**：维护者问「都是响应式布局，一种控制内容容器宽度、一种吃满剩余宽度，有没有这种说法？控制台为了响应式做固定限宽有点奇怪」。调研（`.scratch/system-overhaul/research-2026-12-08-fluid-vs-capped.md`，只用一手来源）确认：

- 术语分两套：CSS 框架层 `container` / `container-fluid`；设计系统层 `fixed / fluid grid`（Atlassian）、`fixed / stretch / hybrid`（Fluent 2）。
- 限宽的硬依据只针对文本块：WCAG 1.4.8 要求行宽 ≤80 字符（CJK 40 字），措辞是「提供机制」；WCAG 1.4.10 只要求 320px 下无二维滚动，表格是明文例外。没有条款要求整页封顶。
- 控制台业界分裂但有共性：Ant Design Pro 默认 `Fluid`；Carbon 栅格封顶 1584 但给 `--full-width`；Atlassian 默认 `fixed-wide` 1296；Primer 1280；M3 与 Fluent 2 不规定页面宽度。限宽都作用在内容层，表格与看板满宽。
- 本项目 1536 封顶在 2560 下把上游列表搜索框拉成 2038px（`searchGrow` 的 `flex-1` 没有上限），说明上限放错了层。

**决策**：

1. **外壳始终流式**：`app-shell.tsx` 内容列 `flex h-full w-full flex-col`，删掉 `max-w-(--breakpoint-2xl) xxl:max-w-none`；外壳不写任何 `max-w-` 或断点变体（check-ui-foundation 断言）。
2. **撤回 `xxl` 档**：删掉 `--breakpoint-xxl`、规范 14.1 的 xxl 行与 4.2 段尾的开关说法、DESIGN.md 21.1 的 14.1 行；矩阵 `static.breakpoints` 改为「任何自定义断点 token 都禁止，`xxl:` 变体已删除」。
3. **限宽下沉到内容块**：正文与说明 ≤40em；表单字段行与搜索框 ≤48em。本轮只落了 `data-table.tsx` 里 `searchGrow` 的伸展搜索框（加 `max-w-3xl`）；当时判断「其余页面已经按列自适应」在超宽屏下不成立：2560 档上游连接与详情设置页签、公开模型编辑、快速上手的字段行仍被拉到约 730 至 940px、说明约 1000px 才换行。2026-12-15 由票 164 补到内容块，并在 `check-ui-foundation` 5b 立静态断言。表格、图表、看板吃满。
4. **指标卡维持 4 列 2 行**（沿用 ADR-054 决策 3 的知情选择），2560 下 555/张；观感不佳时另立「看板加列」票。
5. **门禁**：矩阵 1920/2560 两档断言内容列铺满主区域（左右各 32）、内容块限宽；1536 起指标卡列数按 ADR-056 验。

**后果**：以后要限宽只能加在内容块上，壳层没有任何开关；新页面若把表单一栏拉满整屏，矩阵的搜索框断言不会拦住它。票 164 起 `check-ui-foundation` 5b 只对已登记的四页（上游连接、上游详情设置、公开模型编辑、快速上手）做静态断言，未登记的页面仍靠评审与规范 4.4 兜。

## ADR-056 指标卡按 Tailwind 断点加列（2/3/4/6），测试档位改用 Tailwind 默认断点（取代 ADR-055 决策 4）

**背景**：维护者 2026-12-08 问「数据面板的信息块会根据屏幕自动变换列数，怎么没反应」。实测（5173，真实数据）：1024/1280/1440/1536/1920/2560 六档都是 4 列，单卡 171→555px，只有 2→3→4 的上行降档，从没加过列。ADR-055 决策 4 把加列留给「另立看板加列票」，票从未立；文件头注释却还写着「xl 起 6 列」（`3a06210` 加过 `xl:grid-cols-6`，`e5ecfa2` 删掉时漏改注释），所以看起来像「本该自动变却没变」。维护者同时裁定：测试档位按 Tailwind 4 的默认断点设计，不再用 1440。

**决策**：

1. **指标卡四档**：<640 两列、≥640 三列、≥1024 四列（4+4）、≥1536（`2xl`）六列（6+2）。只改 `metric-cards.tsx` 一处 `grid` 类，统一走 Tailwind 默认断点，不引入自定义 token。
2. **测试档位改用 Tailwind 默认断点**：规范 14.3 的必测档从「375、768、1024、1440」改成「375（手机下限）+ 640、768、1024、1280、1536 五档（Tailwind 默认）」，应用型站点再追加 1920、2560 两档超宽屏；1440 不是断点，删除。矩阵补上此前缺失的 1280 档，八档全跑。
3. **规范 14.2 写明指标卡阶梯**：六档行为表里固定 `2 / 3 / 3 / 4 / 4 / 6` 列（分桶边界 = Tailwind 五断点）。
4. **门禁同步**：`check-ui-foundation` 断言四个 grid 类；矩阵 `assertUltrawide` 按视口算列数（<1536 四列 4+4、≥1536 六列 6+2）与单卡宽 `(内容宽 − (列数−1)×12) / 列数`。

**已知代价（未解决）**：1536 下六列只有 195px/卡，13 位数字（实测 `2,182,545,920`，需 138px、可用 113px）会被 `truncate` 截成省略号；1024 四列（171px/卡）本来就有同样的截断。规范 14.3「1024 下指标卡内容不得截断到不可读」与 DESIGN.md 12「卡片数字不缩写」在这一档位冲突，三条出路（减列 / 6 列时卡片改排法让数值独占整行 / 数值加悬浮全值）未拍。

> 状态：决策 1–4 已实施（未提交），待维护者验收后部署。1536 截断的出路待定：维护者已提「数值单位自适应」方案（十分位才升级单位、保留 2 位小数），边界确认后实施。
> 2026-12-11 复核（3700，真实数据）：「数值单位自适应」已随 `5e2168d` 落地，13 位原始计数变成 9 字符以内。1536 档实测：卡 193px、数值可用 113px、字号 20px 等宽，`2,296.10M`(101px)、`12,345.67K`(109px)、`2,296.10M` 均不溢出；只有未缩写的 `999,999,999`(119px) 会溢出，而格式化器不再产出这种形态。**三条出路不需要实施，截断问题按「单位自适应」关闭。**
> auto-fit 评估：按 16rem 最小宽推演，1536 给 4 列、1920 给 6 列、2560 给 8 列（一行 8 张），但中间宽度会出现 5 列（5+3 参差行）。固定阶梯保证 4+4 / 6+2 的均衡行、矩阵能按视口断言列数，故**维持固定阶梯**；表单类网格继续用 auto-fit（`web/src/components/settings/tile.tsx` 的 `repeat(auto-fit,minmax(16rem,1fr))`）。

## ADR-057 看板默认近 24 小时，八卡窗口与趋势同口径

**背景**：维护者 2026-12-09 要求「数据看板默认使用近 24 小时选项」，并同意按推荐处理审计项「看板『较上期』窗口定义前后端不一致」。此前默认 7 天，且八卡走 `overview` 的显式毫秒窗（当前时刻往前推 7×24h），趋势图走后端 `range=7d`（覆盖含今天在内的 7 个本地日）；两侧窗口不同，量类指标差 −14.3%…0，越接近零点差越大。

**决策**：

1. **默认值改近 24 小时**：`web/src/pages/dashboard.tsx` 的初值改为 `{ kind: "range", value: "24h" }`。
2. **前端预设与后端 `resolve_range` 同口径**：`timeWindowBounds` 的 24h = 对齐整点 −23h；7d/30d = 今天 00:00 −(N−1) 天；today 不变。这样八卡、环比与趋势图落在同一批桶上。
3. **不改后端口径**：`overview` 仍只收显式毫秒窗、`previous` 仍是同长上期窗；缓存键的分钟量化（票 106）不动。
4. **门禁**：`check-dashboard-date-guard.mjs` 断言默认 24h 与三个预设的边界；`check-ui-foundation.mjs` 断言页签 manual 激活、IconButton 三档与裸 button 例外清单。

**后果**：浏览器时区 ≠ 报表时区时，卡片与趋势仍可能有跨时区偏差，属于已知的展示层近似，需要时改为前端把 `range` 直接交给 overview 解析。

## ADR-058 全局改写规则：门控键是 condition，动作路径不接受数组下标

- 状态：已实施（2026-12-10，票 124）

**背景**：票 124 补「全局改写规则」入口（决策见 ADR-053 的整改排期）。落地时实测钉住的基座网关二进制（`--version` = 1.8.0）与 `ops/experiments/ag-lab/schema-config.json`（`condition` 出现 9 次、`predicate` 0 次）：`llm.policies.transformations.conditional[]` 的门控键是 `condition`，写成 `predicate` 会被静默忽略，条目退化成对每个请求都生效。另外两个坑：条件里的 `messages.0.role` 若编译成 `["messages"]["0"]["role"]` 永不命中（CEL 数组要整数下标）；动作路径写 `messages.0.role` 运行期 503（CEL 没有下标赋值），只有对整段列表 `map` 才编得过，且会连带改同值元素。

**决策**：

1. **门控键固定 `condition`**：仓库不再生成 `predicate`；黄金样本 `api/tests/contract/fixtures/ag_1_7_full_config.yaml` 同步（文件名是 1.7 时代遗留，内容随当前渲染，未改名以免动契约路径）。
2. **条件字段的纯数字段编译成整数下标**：`messages.0.role` → `json(request.body)["messages"][0]["role"]`，出现位置不限（`a.1.b`、首段 `0.role` 同样处理）。
3. **动作路径含下标保存期拒绝**（`BODY_INDEX_UNSUPPORTED`，422）：文案指路「把下标放进条件字段判断，动作落在顶层或对象字段」，不再等到运行期 503。
4. **全局配置只能二选一**：`llm.policies.transformations` 是 untagged enum，无条件行与条件行不能同时保存。唯一可行修法是把无条件行改到模型级改写动作（上游渠道 › 改写规则），全局只保留条件行；卡片描述、前端拦截文案、后端 422 用同一句话，门禁同时断言两侧字符串。
5. **渠道名仍按 ADR-044 决策 4 / ADR-016 修订**：日志行的 `provider` 对没有 `upstreams:read` 的调用方由响应过滤器删键（缺键，不是 null），列表与详情一致；新增回归用例 `test_log_provider_is_absent_without_upstreams_read`。

**后果**：AG 1.7 没有再实测（仓库在 `377033d` 已升级到 1.8；磁盘上 `bin-e14/agentgateway.exe` 的 sha256 与登记文件里的 `909b93dc…` 不符，是被换过的 1.8.0 二进制）。若将来回退 1.7，`condition` 键必须重新验证。条件行只能写进全局配置，模型级仍拒绝条件。

## ADR-059 校验拒绝按「保存被拒」处理：422、不归档版本、状态保持正常

- 状态：已实施（2026-12-11，维护者拍板方案 A）

**背景**：`agentgateway --validate-only` 是保存前的一道既有校验（ADR-037 / 票 56）。它拒绝时什么都没写、旧配置继续服务，但系统把它记成一次失败下发：归档一条 failed 版本，`last_apply_confirmed` 变 false，配置状态从「正常」掉到「异常」；而按 ADR-037 第 4 条，内容没变的下发不产生新版本，所以点「重试下发」也修不回来，只能再做一次内容变化的成功保存。用户写错一个 CEL 表达式就要走这套恢复流程（2026-12-10 在 3700 复现）。

**决策**：

1. **`ApplyResult` 增加 `rejected` 标记**：二进制门在写盘前拒绝候选时置 true；写盘失败、确认超时等其它失败保持 false。判别不再靠 message 前缀。
2. **拒绝 = 保存被拒**：`rollout.apply` 与 `save_and_apply` 两条路径遇到 `rejected` 都不归档版本、不更新「最近一次下发」，改抛 `VALIDATION_ERROR`（422），details 带 `errors`（网关原文）、`validation`、`reason`。`on_failure="keep-booked"` 的调用方拿到的仍是「没有新版本」的结果。
3. **前端把原文摊开**：改写规则页保存失败时读 `ApiError.errorLines()`，在编辑器上方逐行显示网关返回的错误（含行列与回指），不再只靠一句 toast。
4. **其它失败语义不变**：写盘失败（`WRITE_FAILED_MESSAGE`）与确认超时仍按失败下发处理、归档失败版本。

**后果**：一次写错表达式不再污染配置状态，也不需要「成功保存一次才能恢复」。代价是「最近一次下发」只反映真正写下去的尝试，被拒的保存不进入版本历史与审计的失败列表；需要审计「谁试过写一份非法配置」时，看接口日志。PostgreSQL 与 SQLite 上的行为一致（只换了错误码与归档路径）。

## ADR-060 审计记录按实体分类，被拒保存单开一条 `config_rejected`

- 状态：已实施（2026-12-11，用户拍板：分类 + 可筛选）

**背景**：审计页此前只有操作者/动作两个筛选，动作词表是一堆没有统一前缀的动词（create/delete/set_transforms/import_models…），用户在噪音里定位「谁动了某个渠道的密钥」只能翻页。校验拒绝此前完全不进审计，只在接口日志里能看到 502/422；ADR-059 把它改成 422 之后，这条轨迹更没有落点。

**决策**：

1. **分类不改表结构，按现有 `entity_type` 聚合**：`CATEGORIES`（上游渠道/模型/密钥/用户/可用性/配置下发）只做映射，未知实体归「其他」。分类是读时派生，行上不存新列，旧数据自动获得分类；新增实体类型必须同时登记，否则 `test_audit_categories.py` 失败。
2. **分类进契约与筛选**：`AuditLogOut.category` 随列表返回；`GET /api/v1/audit-logs?category=` 过滤，未知值 422；`GET /api/v1/audit-logs/filter-counts` 按分类给命中数（零也返回），口径与其它列表一致（ADR-053 / 规范 6.7）。
3. **被拒保存单开一条审计**：`action="config_rejected"`、`entity_type="config"`、`entity_id` 是候选版本号，detail 存网关原文 `errors` 与触发入口。写用独立会话，写失败只记日志、不影响对用户的 422（与 `_record_failure` 同一模式）。

## ADR-061 后端测试并行跑，三条靠仓库扫描/实时调度的用例串行补跑

- 状态：已实施（2026-12-11，用户要求全量门禁 ≤15 分钟）

**背景**：`verify.sh --full` 从约 29 分钟涨到 34 分钟，其中 `backend-pytest` 串行 24.5 分钟是绝对大头（其余门禁合计不到 10 分钟）。机器 16 核，并发是唯一不牺牲覆盖的提速手段。

**决策**：

1. **默认 `-n 8`**（`PYTEST_WORKERS` 可调），全套约 7 分钟。不用 `-n auto`：worker 越多，仓库内临时目录与端口竞争越频繁，8 是实测没有新增假红的档位。
2. **只把三条真正依赖「独占仓库/实时调度」的用例挪出并行**：契约生成物扫描、边界词表扫描（两者扫全仓，且 `api/tests/conftest.py` 的临时目录建在仓库内）、playground 首字节不阻塞事件循环（依赖调度时序）。其余失败一律当真的修，不靠 deselect 消失。
3. **串行补跑是独立门禁** `backend-pytest-serial`，失败即失败；PostgreSQL 那遍也带 `-n 8`。
   *（票 195 订正，2026-12-17）* 「独立门禁」这一条已撤：两个 verify 脚本当时就是一个有、一个没有这个门禁，
   同一条规则写在两个地方本来就分叉。现在并行与串行补跑是**同一个门禁的两个阶段**（并行 → 串行，失败即失败），
   参数只来自 `api/tests/pytest-plan.json`；`backend-pytest-serial` 这个名字不再出现在门禁表里，
   worker 数、deselect 清单、串行补跑清单也都只在该数据文件维护。
4. **响应式矩阵撤出 CI，只留本地 `--full`**：它需要本机 Edge/Chrome 和约 5 分钟，CI 夜间任务另有 `nightly_browser_audit.mjs` 做逐页截图与交互审计。差异登记在 `web/tests/gate_list_consistency.mjs` 的 `KNOWN_DIFFERENCES`。
   *（2026-12-22 注记）* 本地运行器层面并行（非 `--fast` 时后端 pytest 一串在后台按顺序串行、响应式矩阵等 `frontend-build` 成功后后台、其余前台串行、`backend-perf-baseline` 最后独占）；CI 本来就按 job 并行，不动。

## ADR-062 手动重试确认同一份内容后，「最近一次下发」回到已确认

- 状态：已实施（2026-12-11，用户选 A：重试成功后状态能回到正常）

**背景**：非内容性失败（写盘异常、确认超时、网关离线）会归档一条 `failed` 版本；状态派生 `last_apply_confirmed` 只看最新一条版本是不是 `active`。内容没变时重新下发不产生新版本（ADR-037 第 4 条），于是「重试下发」即使成功、网关确实在跑 active 那份，最新一条仍是那次失败 —— 配置状态永久钉在「异常」，只有再改一点内容保存一次才会恢复。

**决策**：

1. **手动重试确认后退役失败行**：`POST /api/v1/config/apply` 走 `save_and_apply(trigger=MANUAL)`，网关确认同步之后把 active 之上的失败行改成 `superseded`，并在 `validation_note` 追加「重试后已确认同一份内容（<网关答复>）」；失败原因 `error_detail` 留在历史里不改。
2. **状态派生只看非 superseded 的行**：`last_apply_confirmed` 取最新一条不是 `superseded` 的版本；superseded 是历史，由 active 那一行回答「最近一次下发是否已确认」。
3. **自动保存不退役**：AUTO 且内容未变的「跳过下发」分支不向网关确认，不能拿旧结论替它作答；要恢复状态就点「重试下发」。
4. **不动表结构、不产生新版本**：回答「重试是否恢复」的是行状态与 note，不是多出来的版本行。

**后果**：确认超时造成的异常有了明确的自愈动作；失败历史仍可查（版本页显示 superseded + 失败原因 + 重试确认说明）。代价是版本页会多出「已取代」行，需要用户理解它不是一次新的下发。

## ADR-063 布局栅格维持固定阶梯，不引入 auto-fit

- 状态：已生效（2026-12-11，用户裁定「维持不动 auto-fit」）

**背景**：指标卡截断的复核（ADR-056 注记）之后，提出过一个更激进的做法：把页面级字段行、统计卡网格统一换成 `repeat(auto-fit,minmax(16rem,1fr))`，让列数随宽度自动变化。为此盘点了 `web/src` 全部 67 处 `grid-cols-*`（票 133 的盘点，票已撤销）。

**决策**：

1. **保持现状的固定阶梯**：页面字段行继续按 Tailwind 断点写列数（`sm:grid-cols-2/3` 等），统计卡与看板继续按 2/3/4/6 阶梯。
2. **唯一的 auto-fit 例外**是设置页的字段栅格（`web/src/components/settings/tile.tsx` 的 `SettingsFieldGrid`）：那里的字段数量确实随配置项变化，且卡片内没有对齐要求。
3. **判据（以后要换的话先过这一条）**：同类项、数量不确定、参差行无害 → 才考虑 auto-fit；固定构图、有语义的列、等宽卡片组、行内有 `col-span` → 固定阶梯。

**后果**：列数在每档断点上是可预测的，截图与矩阵断言（按视口断列数）继续成立；代价是「字段多的行在中等宽度略挤」，接受。抽屉与弹窗内本来就只用 1–2 列，auto-fit 在其中会退化成 1 列，不适用。

## ADR-064 延迟分位只统计 chat 类型

- 状态：四条均为维护者裁定（2026-12-15），已生效

**背景**：embedding 与 rerank 类模型极快、频次又高，混进延迟分位后，首字延迟与请求耗时的各档分位被拉得完全失真，看板上的数字不能用来判断对话模型的质量。现有口径只按「首字大于 0 且耗时大于 0」配对过滤，不看模型类型。维护者提议过再加一条「首字 0.1 秒以下不进统计」的阈值。

**决策**：

1. 【维护者裁定】延迟分位的三套口径（配对样本、全样本、旧版扁平值）统一只统计 chat 类型；embedding 与 rerank 不进任何分位。
2. 【维护者裁定】不设首字时间阈值：阈值会误伤极快的正常对话请求，而不同类型混在一起统计本身没有意义。
3. 【维护者裁定】模型类型取自上游模型表已有的类型字段；只统计 chat，关联不到上游模型行、无法判定类型的样本同样不进分位（票 180 已按此写死）。
4. 【维护者裁定】看板与报表接口写明「只统计 chat 类型」；不统计也不展示被排除的样本数。

**后果**：分位数字恢复可解释；代价是少统计一部分请求、样本数会变，对账测试与回归基线要同步更新。

## ADR-065 DESIGN TOKEN 取值写进通用规范正文（取代票 170 原方案）

- 状态：第 1 条为维护者裁定（2026-12-15 原话），已生效；第 2、3 条为规划补充，待维护者追认

**背景**：票 170 的原方案是把通用规范正文里的 20 组写死取值（字号、圆角、间距档、层级、时长区间等）搬出正文、放进独立的参考主题文件，由规范 0.1 的读取顺序引用，好处是换品牌或换密度时只改主题文件。维护者反馈：拆出去之后在通用规范里查不到取值。

**决策**：

1. 【维护者裁定】取值直接写进通用规范正文，整理成取值表（命名、取值、适用处）；正文其余部分只留结构、规则与命名。
2. 【规划补充】不新建参考主题文件；规范 0.1 的读取顺序要改成与实际一致（通用规范加项目登记）。
3. 【规划补充】9.2 与 14.1 仍不下沉、不改动。

**后果**：取值在规范里查得到；代价是换品牌或换密度要改正文、不能整套替换——这一取舍由维护者明确选择。票 170 已按本条改写。

## ADR-066 代码精简的力度与「用更简洁实现替换」的授权

- 状态：第 2 条为维护者裁定（2026-12-15 原话），已生效；第 1、3、4 条为规划补充，待维护者追认

**背景**：项目发展到现在，代码已经臃肿复杂，存在死代码、重复实现与工作区残留，影响可读性、可持续性与可扩展性，也影响 agent 对项目的掌控。票 107 的只读盘点给出了后端 15 条结构清单。

**决策**：

1. 【规划补充】本波精简范围：死代码与零引用清理、工作区残留清理与防回流、重复实现收敛（含三套表格组件合一、后端重复函数与内联审计收回单一入口）、命名消歧。
2. 【维护者裁定】授权：能用更好、更简洁的实现就用更简洁的实现方式或方法——不限于删除，替换实现也在范围内；替换后旧实现与只服务旧实现的检查一并删除。
3. 【规划补充】本波不做：34 个超长函数的重构、路由大杂烩文件拆分、后端分层重构（含反向依赖治理）。这些成本高、性质不同，留作后续波次。
4. 【规划补充】精简票落地前先复核票 107 的清单在当前代码上是否仍成立。

**后果**：本波以低风险清理与收敛为主，结构性问题留到后续；重复实现收敛会动到多张票共用的文件，必须串行。

## ADR-067 改写请求体与响应体两段可切到原始 transformations 直通

- 状态：维护者裁定（2026-12-18）；范围经 2026-12-19 补充裁定收窄；待实施（票 211、217、212、218）

**背景**：四段改写只能写结构化规则（10 个动作、6 种条件比较），组合条件与跨字段判断表达不了；维护者要求「用户写啥就是啥，只要校验通过」。平台现有的保护头、数组下标、无条件行顺序等校验在直通下会失效，而网关预检只校验语法：实测下标写这种运行时才报错的配置，预检照样通过。

**决策**：

1. 请求体段与响应体段各自可选「结构化规则」或「原始 transformations」，同一段二选一；请求头段与响应头段保持结构化、不提供直通（2026-12-19 补充裁定）；默认仍是结构化，老配置零迁移。
2. 直通段由用户直接写网关的变换文本；平台只做 JSON 结构与语法校验，下发前由网关预检与读回比对兜底。
3. 保护头硬拦截保留（少数几个头不能删改）；其余平台校验在直通段放开。头两段不直通，拦截判据天然成立，不需要为自由文本另造一套判据（2026-12-19 补充裁定）。
4. 保存时列出该段将不再受哪些平台校验保护，并写明预检通过不等于运行时不报错。
5. 不做整份文档级切换，也不做动作级半直通。

**理由**：条件与动作的表达力缺口是真实的；但保护头是防误删鉴权头导致全站 401 的最后一道闸，与「用户写啥就是啥」不冲突。

**后果**：直通段把语义正确性交给用户；票 213 的实验已实测「预检通过但运行时失败」的写法存在（变换表达式在运行时才求值），保存提示必须覆盖这一点。预览与样例回放只走结构化路径，直通段在这两处不反映，界面要写明。

**2026-12-19 口径修订**（上文原文保留不改，本注记补充落地口径）：

- 承载位用顶层独立键，值是整段表达式，空则不写该键（保证老文档读写一轮后字节不变）；IR 必须带这两个字段，否则保存成功但文本被静默丢弃（存储经 IR 往返）。
- 响应体直通只在全局级提供：模型级渲染不出响应体，上游级保存必被拒；上游级隐藏直通开关，并写明生效位置（「响应体改写只在网关策略 › 流量策略 › 全局改写规则里生效」）。
- 响应体改写只对非流式请求生效，界面要为直通段单独给这条提示。
- 失去保护清单是段卡常驻静态文字，不加确认弹窗、不登记确认清单。
- 界面用词统一「原始改写直通」（上文「原始 transformations」只作技术名，只出现在帮助文案里）。
- JSON 视图标签改「JSON 规则」，与直通段共用同一份文档模型；JSON 视图里的直通段就是那两个顶层键（请求体段与响应体段各自独立、互不排斥），互斥指同一段的直通键与该段的结构化行数组：两个都填按非法处理（JSON 视图只报错不覆盖草稿，保存时后端拒「该段只能二选一」）。
- 平台只做 JSON 结构校验（不写表达式解析器）；表达式语义由网关预检与运行时兜底。
- 响应体直通键在票 211 里两层都拒绝（上游详情页改写编辑器与全局改写规则各一次），票 217 接上全局级时放开全局那条。
- 导入读进编辑器草稿、由用户再点保存；导出不新增后端端点；导出形状用包装式（版本号与导出时间在外层、规则文档在内层）。

## ADR-068 提示词注入走模型级请求变换，标记幂等，只覆盖 chat 协议

（2026-12-19 修订：注入范围按入站端点定，不按上游协议定；见本条修订段）

- 状态：维护者裁定（2026-12-18）；可行性实验已完成（票 213）；已实施并合入 main（票 214、219、215；合入提交 `7417c408`、`ad5226df`、`ae9eb58f`，2026-12-28 回填）。**固定档位、固定标记与“注入↔请求体改写互斥”已被 ADR-106 取代；以下原文保留作历史依据。**

**背景**：维护者希望能把 ponytail 这类提示词注入到发给上游的请求里，并检测是否已注入、内容变更时更新。网关的策略级 prompts（PromptEnrichment）不支持条件，也不区分协议；CEL 变换可以按内容匹配改写列表。

**决策**：

1. 注入走模型级请求变换（按内容匹配的列表改写），不用策略级 prompts。
2. 只覆盖 chat 协议的上游模型（openai_chat / anthropic_messages / gemini）；openai_responses 不注入；auto 按探测结果归类。
3. 注入位置是 system 消息（没有则新建）。
4. 注入内容首行带固定标记与内容摘要：标记存在且内容一致则跳过，内容不一致则替换该条消息。
5. 挡位 off / lite / full / ultra，预设文本随仓库发布、界面可编辑覆盖；本轮不做版本更新与联网拉取。
6. 先在钉住的网关上验证写法能否通过预检，不通过不实现（票 213）。

**理由**：策略级 prompts 无法做幂等与协议区分；标记判定不受用户改写注入文本影响；挡位比命令合集更贴近「按需注入」。

**后果**：注入能力受网关 CEL 表达力约束，实验结论可能推翻部分写法；注入会增加输入 token，账本与日志口径不变（仍是真实上游调用）。

**2026-12-19 实验回填**（票 213 已跑完）：注入表达式必须按请求路径限定到 chat 端点，不限定会让 responses 请求整体 503；变换阶段只能读原始 HTTP 请求，提示词变量在变换阶段不可用；标记判定必须先判内容是字符串，多模态数组形态的包含判断恒假；只对 system 消息合并字段，整条替换消息对象会丢工具调用结构；「已有 system 但标记不同」这一支必须单独实现并补运行时用例。

**2026-12-19 口径修订**（上文标题与第 2 条、第 4 条的原文保留不改，由本修订取代）：

- 注入范围按入站端点定（只 chat 端点），不按上游协议定：responses 端点不注入，原生 messages、原生 generateContent 本轮不注入，界面要写明这一点。
- 注入独立成条 system，不合并进客户已有的那条（合并会连带覆盖客户写在那条里的业务指令，属于数据丢失）。
- 注入挂不挂不按上游风格筛（模型级请求变换的渲染不看上游风格），所有上游风格在 chat 端点上都会注入；协议维度只实测 openai 一家。客户已有 system 时上游会收到两条 system，两条的形态由票 219 用回显夹具钉住；只接受单条 system 的供应商要不要保留属人工实测风险。
- 标记只留固定标记、去掉内容摘要；幂等靠「标记命中即整条替换为当前注入内容」成立（内容没变时替换结果相同，内容变了就替换）。
- 注入与上游自有请求体改写同槽互斥：同一上游既配了请求体改写规则又开注入时，保存期拒绝并写明原因；不做静默覆盖，也不做串联。
- 挡位用下拉（策略保存后下发）；存储字段是挡位枚举（默认 off）；预设文本后端单份、由票 214 出初稿并由策略有效态接口下发，四档各自可编辑，页面显示生效档与所有被自定义的档。
- 三段预设文本是中性默认文本（lite 一句最短约束、full 完整骨架、ultra 在 full 上加强，不写第三方品牌名或维护者私用词），开关放在网关策略页的「流量策略」页签；互斥两个保存入口都拒（先有请求体改写后开注入、先开注入后保存改写规则，文案相同）。
- 协议维度只实测 openai 一家，anthropic 与 gemini 未实测。

## ADR-069 两处改名：上游页签叫「连接与密钥」，客户端凭据页面叫「密钥管理」

- 状态：维护者裁定（2026-12-18），待实施（票 203）

**背景**：上游详情的第一个页签叫「连接与模型」，但页签里只有连接表单、连接状态与密钥，没有模型配置；客户端凭据页面的名字「连接密钥」与改后的页签名并排出现容易混。

**决策**：

1. 上游详情第一个页签改名「连接与密钥」；页签标识与路由参数不变。
2. 客户端凭据页面改名「密钥管理」（导航项、页面标题、命令面板分组标题）；领域词「连接密钥」（指凭据本身）保留，弹窗标题、说明文案、看板维度名、审计动作名与术语表词条不改。
3. 路由、权限键、接口路径与数据表名不动，不需要数据迁移。
4. 上游详情里已存在的一句「密钥管理需要 upstreams:write 权限」指管上游密钥的能力，与新页面名不在一个层次，保留原文案不动。
5. 归档文档（决策记录原文与归档目录）不回写；docs/plans 下的历史交底也不回写，改为把该目录整份补进术语门禁的归档清单。

**理由**：页签名与内容对齐；页面名与领域词分层后，「连接密钥」在凭据语境里仍然成立，而导航层只有一个「密钥管理」。

**后果**：旧 ADR-023 里的四页签旧名属历史记录，不再回写，以本条为准；实施时要同步界面门禁、浏览器验收、导航契约测试、路由清单生成物与现行文档。

**2026-12-19 修订注记**（上文第 5 条的原文保留不改，由本注记取代）：

- 「补进术语门禁的归档清单」按实际机制改为「补进术语门禁的整份豁免表（功能性豁免）」，并连带删掉只服务 docs/plans 的两条逐行豁免（否则门禁会报逐行豁免失效）；归档清单只是报告里打印的清单、不是扫描开关，不采用那张。
- 现行文档里的历史记录行（交付文档与验收文档的各期变更记录、术语表的历史重排说明）不改，与归档不回写一致。

## ADR-070 余额写入单列授信权限 `billing:credit`（审计 A01 口径）

- 状态：已实施（2026-12-28，权限键与全部余额入口门禁已落地；退款保留与否待维护者确认）

**背景**：审计 v4.5 对账 A01（承旧账 R01、R04）：充值、调账、退款、带初始余额建号、批量充值这些会改动用户余额的入口，只挂 `users:create` / `users:update`；内置 reseller 默认拥有 `users:update`，可以给自己无限充值、给自己调账、对不存在原扣费的金额退款，并给新建下级带任意初始余额。资金动作成了通用用户编辑权的子集。

**决策**：

1. 新增显式计费权限键 `billing:credit`，统一覆盖所有会改变用户余额的操作：充值、调账、退款、带初始余额建号、批量充值。资金入口不再以 `users:create` / `users:update` 代替。
2. 内置 admin 持有；内置 reseller、customer 默认没有；自定义角色只有显式勾选才持有，授予方本身须持有 `billing:credit`。
3. 无此权限的请求返回 403；带初始余额建号或批量充值时缺权限则整个请求拒绝，不静默忽略余额字段；前端对应入口隐藏或禁用并写明原因。
4. `api-contract`、权限矩阵、`docs/GLOSSARY.md` 的权限口径与测试 oracle 同步更新（权限键 38 → 39）。

**理由**：发行余额是独立领域动作，不是通用用户编辑权的子集；用一个显式财务权限统一收口，比在每条路由上辨别调用者可靠。

**后果**：reseller 不再能给自己或下级充值、调账、退款或带初始余额建号；退款入口同样只认 `billing:credit`。退款是否保留待维护者确认：若保留，必须锚定原扣费与可退上限，按 A01 同一主题以测试红证落地；若移除，只保留历史 `refund` 流水只读展示，余额修正统一走调账。

## ADR-071 `roles:write` 是超级管理员级权限（审计 A08 口径）

- 状态：维护者裁定（2026-12-28）；待实施

**背景**：审计 v4.5 A08（首次动态证实）：自建角色只要带 `roles:write`，即可把自己从 2 个权限改成全部 38 个权限。产品必须回答这算越权漏洞，还是 `roles:write` 本意就等于超级管理员。

**决策**：

1. 走“超管等价”口径：`roles:write` 的持有者可以维护任意角色并授出任意已注册权限；不采用“只能授出自己已有权限”的有限委派。
2. A08 因此不作为越权漏洞修，不限制持有者的授权范围；按契约与界面告知问题处理：权限登记表的说明、权限矩阵、角色编辑界面在展示或勾选 `roles:write` 时明确写“等同超级管理员，可授予任意权限”。
3. 内置角色不可改、不可删的现行规则不变；A08 以“口径已写明并有不含该权限的回归断言”结案，契约测试锁定“持 `roles:write` 者授予任意权限是预期成功、无 `roles:write` 者不能改角色”。

**理由**：维护者选择把角色维护权定为超管级，而不是拆成受限委派；那么风险在授予那一刻产生，必须在授予处让操作者看得见。

**后果**：管理员把 `roles:write` 勾给任何自定义角色或用户，等同授予超管；以后若增加角色模板、邀请或委派清单，不得把 `roles:write` 当作普通权限下发。

## ADR-072 通知与系统运行态按当前用户子树过滤（审计 A13 口径）

- 状态：已实施（2026-12-28；通知按子树分域并分键缓存，成员运行态中性占位、全局运维仅内置管理员可见；详见 api-contract §2.8/§2.9）

**背景**：审计 v4.5 A13（承旧账 R18）：通知中心与系统运行态只要求登录，客户角色能看到别的分支客户名、别人的待补价条目与任务故障、部署级运维细节。这是否缺陷取决于产品对客户可见范围的约定。

**决策**：

1. 按子树隔离：客户只收到与自己资源相关的通知与运行态；分销商只看自己及下级子树；内置 admin 看全局。
2. 部署级故障、跨租户运行态、他人待补价与任务错误不向客户或分销商返回，即使接口只要求登录也不放行。
3. 确需全员周知的运营内容另设“公告”类型，不混进资源通知或运维状态。

**理由**：客户、分销商只看自己的资源与下级，通知和运行态不应成为绕过数据范围的旁路。

**后果**：通知中心、系统状态接口与前端入口按同一子树口径裁剪；验收以不同角色登录断言看不到他子树内容。

## ADR-073 控制台人员登录接入 OIDC（标准 OpenID Connect）

- 状态：已实施核心链路（2026-12-28，后端配置/Discovery/授权码 + PKCE/绑定/会话与前端入口已落地；角色映射、JIT 与无本地密码账号的供给暂缓，见“后果”）
- 文案中性化（2026-12-28）：产品界面与文案已统一为提供方中立的「单点登录（OIDC）」/「身份提供方」表述；本文中出现的 Casdoor 仅指首次验收所用的具体实例与历史背景，不代表产品只支持 Casdoor。

**背景**：维护者要求对接统一认证，首个验收对象是“我们的 Casdoor”实例，并强调验收必须按其正常配置方式、在驭流页面填写信息后真实浏览器走通，不能用改库、手造 token 或绕过自家 OIDC 配置。现有控制台只有本地用户名/密码 + 数据库会话（ADR-019/035）；API Key、客户端凭据与数据面模型流量认证是另一套体系。

**决策**：

1. **范围**：OIDC 只负责控制台人员登录；API Key、客户端凭据、网关模型流量的认证与授权不变。本地密码保留为兜底与 break-glass。登录成功后仍落现行 `admin_sessions` 会话（默认 7 天，重新登录使旧会话失效照旧），不另发业务 JWT。
2. **协议**：标准 OIDC Discovery，单一 Issuer；机密客户端用 Authorization Code + PKCE S256。Discovery URL 为 `issuer.rstrip("/") + "/.well-known/openid-configuration"`；校验发现文档 `issuer` 与配置一致（容忍尾斜杠），`authorization_endpoint`/`token_endpoint`/`userinfo_endpoint`/`jwks_uri` 齐全合法，支持 `code`、PKCE S256 与 `client_secret_basic/post`，ID Token 签名算法受支持。端点必须 HTTPS；仅 `localhost`/回环地址允许 HTTP 供本机联调。禁止跟随重定向，限制响应大小与超时，拒绝链路本地/组播/未指定地址。
3. **运营配置**：`/ops-settings` 新增「单点登录（OIDC）」分区（查看沿用 `settings:read`，测试与修改沿用 `settings:write`）。字段：Issuer URL、Client ID、Client Secret（只写不回显，留空沿用已保存密钥，落库为域隔离 AES-GCM 密文）、Scopes（默认 `openid profile email`，必须含 `openid`）、启用开关；页面展示由当前管理台来源推导的 `redirect_uri`（`<origin>/api/v1/auth/oidc/callback`）供复制到身份提供方。
4. **先测试后启用**：`POST /api/v1/settings/oidc/test` 用当前草稿（空白密钥沿用已存密文）拉取 Discovery 并实际获取 JWKS，成功记录端点与配置指纹；`PUT /api/v1/settings/oidc` 仅在 `enabled=true` 且当前生效配置（Issuer、Client ID、Secret、Scopes）的指纹与上一次成功测试一致时才允许启用，否则 409。配置任意变更都要重新测试；不通过不能启用。前端在草稿测试通过前禁用启用开关并写明原因，后端为最终强制点。
5. **浏览器流程**：`GET /api/v1/auth/oidc/login` 生成一次性 `state`、`nonce`、PKCE verifier（S256），服务端只存 state 哈希，10 分钟过期；以 httpOnly、SameSite=Lax、路径限 `/api/v1/auth/oidc` 的事务 cookie 绑定发起浏览器，再 302 到授权端点。回调必须同时匹配 query state 与 cookie、未消费且未过期；state 原子标记消费后才换取令牌。换令牌用 `client_secret_basic`（发现文档仅支持 post 时改用表单凭据），提交授权码与 verifier。ID Token 用 JWKS 验签（仅允许 RS/PS/ES 家族，拒绝 `none`/HMAC），校验 `iss`、`aud`、多受众时的 `azp`、`exp`/`nbf`/`iat`（60 秒时钟偏差）、`nonce` 与 `sub`。失败只向登录/资料页回传白名单错误码，不把令牌、授权码或提供方原始错误放进 URL。
6. **外部身份**：新增 `oidc_identities`，`(issuer, subject)` 唯一指向既有 `users.id`；不按用户名/邮箱自动认领，不把 IdP 的权限键直接映射为驭流 RBAC 权限；角色仍由驭流本地账号及其当前角色决定。默认不自动建号（JIT 关闭）：未绑定的外部账号登录被拒绝并提示先本地登录后绑定或联系管理员；停用/删除/不存在的本地用户同样拒绝。
7. **本人自助绑定**：已用本地账号登录的用户在「个人设置」看到自己的绑定状态并发起 `POST /api/v1/auth/oidc/bind/start`；状态行记录发起人，回调除 state/cookie 外还必须与当前驭流登录会话为同一用户。绑定只写当前登录者自己的身份；同一外部身份已绑他人则拒绝；管理员没有代替他人写绑定的接口。绑定成功不改变本地角色/会话，之后退出即可用该身份登录。
8. **接口与存储**：`oidc_config` 单行保存配置、测试指纹/时间/结果与精简后的元数据；`oidc_flow_states` 为一次性流程状态；`oidc_identities` 为绑定。迁移 `0014` 建三表并可降级。公开登录页只可访问 `GET /api/v1/auth/oidc/status`（仅 `enabled` 布尔）及登录起点/回调；运营配置与绑定接口仍受全局会话与权限校验。前端登录页仅在启用时显示「使用单点登录」。

**理由**：用标准协议与显式绑定把外部身份和本地 RBAC/计费归属解耦；先测试后启用与 state/nonce/PKCE/验签缺一不可，否则配置错误或登录 CSRF/令牌注入会把控制台暴露给错误身份。

**后果**：

- 运营商在身份提供方正常创建应用、登记驭流页面给出的回调地址，把 Client ID/Secret 填进驭流运营设置，拉取信息并测试成功后启用即可；本地管理员密码仍是逃生通道。
- 回调地址由管理台请求的对外来源（scheme + Host + 端口）推导：反向代理部署必须保留外部 Host 与 `X-Forwarded-Proto`，否则页面展示的回调地址会与浏览器实际访问来源不一致；如经多个来源（例如回环与 Tailscale 域名）访问，需在身份提供方登记对应回调地址，并在同一来源下完成运营设置与登录。
- 本轮交付：配置读写/测试门禁/密钥不回显、Discovery+JWKS 探测、真实授权码 + PKCE + ID Token 验签、一次性 state/nonce、绑定/登录/会话、前端运营设置分区、登录页 SSO 与个人资料绑定入口。
- **暂缓（尚未实现，不应当作已具备）**：管理员配置 IdP 组/claim → 内置角色的映射、可选 JIT 新用户供给、无本地密码账号的创建入口。当前版本所有驭流用户仍由既有建号流程产生（带本地密码作兜底）；外部登录只映射到已绑定既有用户，不改其角色。后续实现时仍须遵守本节决策 6：JIT 默认关闭、`admin` 不可由映射自动授予、只映射到内置 `reseller`/`customer`，不得把任意权限键交给 IdP。
- 验收以隔离测试身份提供方实例与真实浏览器为准，不触碰 pre 现有 sso 栈；本次验收需按身份提供方管理界面的正常配置流程登记应用与回调。

## ADR-074 空模型路由显式下发与操作者版本默认 manual（审计第 2 波 R15/N03）

- 状态：已实施（2026-12-28，后端渲染/发布路径与相关测试；不涉及真实网关联调或前端改动）

**背景**：旧实现把“没有可渲染的公开模型”抛成 `NothingToRender`，由 `save_and_apply` 当作保存成功直接提交业务行、返回 `confirmed=True` 且不调用 `adapter.apply`；禁用/删除最后一个公开模型、停用唯一上游或全部目标冷却后，用户平台显示已生效而网关仍拿旧模型、旧路由和旧客户端 `keyHash` 继续转发。同时 `save_and_apply` 默认 `trigger=auto`，所有操作者保存与后台自动调整混记为自动版本；正常 A→B 保存没有 `manual` 回滚目标，`auto` 又按 ADR-037 第 5 条不可回滚。本 ADR 是 ADR-037 的修订注记，不改其历史正文。

**决策**：

1. **空模型路由是显式可下发的期望态（R15）**：没有任何可渲染公开模型时，`build_render_plan` 返回 `upstreams/models/public_models/api_keys` 全空、凭据文件清单为空的 IR（保留 policies/MCP/limits），不再抛 `NothingToRender`；`Rollout.save_and_apply` 删除该异常旁路，首次 apply、已有生效版本、禁用/删除最后模型、上游停用、冷却/周期规则命中全部走同一条 `validate → materialize → render → adapter.apply → 确认/归档` 路径。AG 驱动对空路由态渲染空的 `llm.providers/models/virtualModels`，`apiKey` 开启时输出 `mode: strict` + `keys: []` 拒绝全部请求（避免匿名调用 MCP 或残留路由），旧上游 `*.key` 按既有白名单清理；仍有公开模型的旧零密钥渲染形状不变。恢复可渲染模型、解除冷却/规则或重新启用上游后，正常渲染并重新物化 key 文件。该空配置的合法性以钉住的二进制 `--validate-only` 为准（不启动真实网关）；不能表达空期望态的驱动必须在 `validate`/`apply` 显式失败，由既有失败路径归档 `failed`/返回 `APPLY_FAILED`，不得 confirmed 成功。
2. **操作者动作默认 `manual`（N03）**：`Rollout.save_and_apply` 与模块级 `save_and_apply` 默认 `trigger=manual`。全部操作者发起的路由保存与显式 `POST /api/v1/config/apply` 归档 `manual`；只有后台自动动作显式传 `trigger=auto`：`usage_pull` 计费越线触发的自动停用/恢复、`cooldown_rerender` 冷却到期重渲染、`reconcile` 对账自动调整。回滚重放继续归档 `rollback`。`auto` 版本仍不得作为回滚目标（422），`manual`/`rollback` 可作为回滚目标。
3. **内容未变时的检查点**：沿用 ADR-037 第 4 条与 ADR-062，active 已是 `manual`/`rollback` 时手动重试只重新下发并返回原 active，不新增重复版本；active 是 `auto` 时，操作者的手动保存或显式 apply 即使内容相同也归档一条 `manual` 检查点（旧 `auto` 置 `superseded`，新行 `changed=false`），保证管理员主动动作之后存在可回滚版本，不把 `auto` 原样返回给操作者当作终点。
4. **契约不变**：`TriggerKind`（`manual|auto|rollback`）、`RevisionStatus`（`active|superseded|failed`）、`ConfigRevisionOut`、`config/status` 等响应字段与枚举不变；仅默认值、归档行为与空路由期望态的渲染内容变化。

**后果**：

- 管理员正常保存 A→B 留下两条 `manual` 版本，回滚到 A 返回 200 并归档新的 `rollback` active，生效内容恢复为 A。
- 后台计费/对账/冷却任务仍写 `auto` 且不可回滚；对账与计费显式传 `trigger=auto` 有回归测试守卫。
- 回归证据：`api/tests/integration/test_rollout_integrity.py`（R15 禁用/删除最后公开模型、停用上游、冷却、周期规则、首次 apply 空路由及恢复、后台 auto 空路由；N03 公开 API A→B 保存与回滚、auto-only 后显式 apply 留 manual 检查点、对账 job 写 auto 且回滚 422）；相关旧测试已改为新语义。

## ADR-075 缓存词元分桶计价、缺价待补与单次舍入（审计第 2 波 A02/N01）

- 状态：已实施（2026-12-28，计费、补价、种子基线与契约测试；历史已定价错账不自动改写）

**背景**：旧实现一方面把 `input_tokens` 全量按输入价计，又加收 `cache_read`/`cache_write` 两个缓存桶；按仓库 folded 口径（`input_tokens` 已含缓存）这属于重复计费，旧测试与黄金样本还把错误金额钉死。另一方面，非零缓存词元遇到 `cache_read_per_1m_micro` 或 `cache_write_per_1m_micro` 为 `NULL` 时被当作免费（补 0），事件却标为 `cost_status=ok`、`charge_status=ok` 并正常扣款；之后补缓存价也不会再选中重算，与“未定价不是零、补价自动补算”的契约矛盾。

**决策**：

1. **唯一公式在定价域**：`pricing.cost_numerator`/`cost_micro` 接收缓存桶与对应单价，`pricing.event_cost_micro(event, model)` 是首次计费与待补价重算的唯一入口。`cached = cache_read_tokens + cache_write_tokens`；`input_tokens >= cached` 视为 folded（输入已含缓存），只把 `net = max(input_tokens - cached, 0)` 按输入价计；`input_tokens < cached` 视为供应商并行上报（输入不含缓存），输入保持原值计费；两种口径的读/写缓存桶均各自按缓存价计，输出照旧。不得再在调用方另加缓存金额。
2. **缺价待补，显式 0 才免费**：任一已用缓存桶（词元 > 0）的对应进价为 `NULL` 时，该事件成本未定价：`cost_status=unpriced`、成本金额 `NULL`、不扣用户余额、`charge_status=unpriced`、收费金额 `NULL`。显式单价 `0` 是已定价免费；缓存词元为 0 时缺少该缓存价不影响定价。未配置缓存价不再回退按全额输入价保守收费。
3. **一次舍入**：成本分子 = 净输入 × 输入价 + 输出词元 × 输出价 + 读缓存词元 × 缓存读价 + 写缓存词元 × 缓存写价，全部为整数 micro/1M 分子，相加后只在 micro 边界做一次 HALF_UP；收费 = 成本金额 × 整数倍率再舍入一次。种子基线脚本与运行时共用 helper，不再保留手写第二套公式。
4. **补价与触发**：`reprice_unpriced_events` 选中 `billed_at_ms` 已落且成本组或收费组仍为 `unpriced` 的事件，与首次计费共用 helper。管理员正常 PATCH 修改输入/输出/缓存读/写价格或 `markup`，以及价目导入，都会触发受影响模型的待补价重算；成功后清报表与通知缓存。首次定价写 `usage_event` 扣款流水；已有原扣费的事件只追加 `usage_event_adjust` 差额，不重写事件、不重复扣款。定价保存与重算仍在同一事务，下发失败随业务保存回滚。
5. **历史边界**：本次只修正上线后的计费与仍处 `unpriced` 的事件；旧公式已经落为 `cost_status=ok` 且多扣或标 ok 未扣的历史事件不被迁移静默改写、不自动重扣或退款。需产品确认后按差额对账与只追加补退/补收处理；已定价事件后续改价默认仍不追溯（显式重算除外）。

**后果与验证**：

- 审计样例 folded 80%（input=1,000,000、read=600,000、write=200,000，输入价 1,000,000、输出 2,000,000、读缓存 100,000、写缓存 1,500,000 micro/1M，markup 12,000bp）成本由 1,360,000 修正为 560,000 micro、收费由 1,632,000 修正为 672,000 micro；并行、仅读、仅写、全缓存、小额舍入、缺价、显式 0、补读/写价与改 markup 的矩阵由 `api/tests/unit/test_pricing_engine.py` 与 `api/tests/integration/test_cache_billing.py` 等回归。
- 更新了锁定旧双计口径的测试与种子黄金摘要；契约见 `docs/contracts/billing.md`，表字段 NULL/0 语义见 `docs/DATA-MODEL.md`，术语见 `docs/GLOSSARY.md`。
- 后续仍待做（不在本 ADR 内假称完成）：报表/看板部分文案与前端派生净输入对“并行口径（input<cached）”的展示对齐单一口径；历史错账的退补决策与执行。

## ADR-076 用户/余额生命周期驱动数据面权益：统一谓词、会话撤销与同事务重下发（审计第 2 波 A03）

- 状态：已实施（2026-12-28，渲染谓词、用户与余额路由、会话撤销、集成测试与契约文档；不涉及前端/真实网关联调）

**背景**：审计 v4.5 D-03 与 v4.4 D02/D04/D07 指出三处分叉：① `rendering.build_render_plan` 只筛 `ApiKeyORM.status == "active"` 与余额，不看 `UserORM.status`，被禁用/软删的用户仍会把其连接密钥写进 `GatewayIR.api_keys`，后续任何无关下发都会继续下发其 `keyHash`；② 禁用/软删用户的控制台会话行没有写 `revoked_at_ms`，`resolve_session` 只是因状态非 active 暂时拒绝，重新启用后旧 cookie 复活；③ `adjust_balance`/`refund_balance` 改了与停用线同一个 `balance_micro` 却不走保存即生效，负调账把余额扣到线下后网关旧配置继续放行，正退款/调账把余额拉回线上后已停用的 key 不会恢复；单条用户 PATCH/DELETE、批量启停/删除也只改库不下发。

**决策**：

1. **单一数据面权益谓词**：`l05_service.suspension.is_key_entitled(key_status, user_status, balance_micro)` 是连接密钥进入 `GatewayIR.api_keys` 的唯一判据：`key.status == "active"` 且所属 `user.status == "active"` 且该用户余额高于停用线（复用 `is_suspended`/`is_balance_usable`，含停用线即停用，10,000 micro）。用户角色 `role` 与父子关系 `parent_user_id` 不参与数据面权益。`build_render_plan` 只经该谓词筛 key；用户被禁用或软删后其 active key 即使数据库里仍为 active 也不渲染，重新启用且余额高于线时自动恢复；停用/删除用户不改写 `api_keys.status`。
2. **控制面会话撤销**：用户从 active 变为 disabled（单条 `PATCH /api/v1/users/{id}` status=disabled、批量 `action=disable`）或变为 deleted（单条 `DELETE`、批量 `batch-delete`）时，在同一数据库事务内调用 `auth.revoke_sessions_for_admin(session, user_id)` 写 `admin_sessions.revoked_at_ms`；对已是目标状态的重复请求幂等（只撤销仍未撤销的行）。重新启用不会复活旧 cookie（旧行保持 revoked，须重新登录）；正常只改 `name`/`role`/`parent_user_id` 的编辑不撤会话、不触发数据面；`set_user_password` 与自助改密的既有撤销行为不变。
3. **生效重下发与串行依赖**：`update_user`（仅当 status 在 active 与非 active 之间实际切换、数据面权益改变时）、`delete_user`（status 实际变为 deleted 时）、批量启停（仅对实际成功且 active 权益发生变化的行，整批只下发一次；根用户不可停用/不存在等失败行保持既有逐条回执且不被误处理）、`batch-delete`（整批预检通过且实际有行变为 deleted 时，整批只下发一次）、`adjust_balance`、`refund_balance` 均与 `topup` 同一条路径：路由声明 `apply_queue_turn` 依赖；在业务写入（状态/会话撤销或记账）与 `idempotency.remember` 写入之后、且不在调用前 `session.commit()`，再调用 `save_and_apply(session, adapter, principal.username, reason=...)`。操作者发起的这些动作沿用默认 `trigger=manual`（ADR-074）；后台计费越线仍由 `usage_pull` 以 `trigger=auto` 下发，两者互不改写。稳定 reason：`user-disable`、`user-enable`、`user-delete`、`user-disable-batch`、`user-enable-batch`、`user-delete-batch`、`balance-adjust`、`balance-refund`（topup 既有 `balance-topup`/`balance-topup-batch`）。已是目标状态、空变更或仅非数据面编辑时跳过 apply，只提交业务事务。
4. **失败回滚与既有语义**：`save_and_apply` 在 adapter 写盘/校验/确认失败时先 rollback 本次业务写入再按既有路径归档 failed 版本并 `raise`（`APPLY_FAILED` 502；校验拒绝 422），因此调账/退款的余额、`ledger_entries`、幂等存根、用户状态/会话撤销都不会半提交；同一 `Idempotency-Key` 在失败后重试不会命中空的半存根，而是干净重做一次。A01 的 `billing:credit` 门禁保持不变，`adjust`/`refund` 仍必须带 `Idempotency-Key`：缺失 422；同键同体重放直接返回首个结果，不重复记账、不重复 apply、不新增版本；同键异体 409。退款语义保持不变（仍只接受正金额、只追加 refund 流水、不删除退款入口、不重写原扣费；R04 去留仍待维护者确认），本次只让它触发重下发。非越线内的余额变动仍统一走 `save_and_apply`：内容与 active 一致时按 ADR-037/062/074 手动重试重新下发但复用当前版本、不新增 revision；空变更/已是目标状态的用户路由跳过 apply。

**理由**：数据面是否放行某把 key、控制台是否有有效会话、账面余额与网关生效配置是否一致，是三个必须由同一生命周期动作原子推进的事实；把权益判定集中到一个纯谓词、把撤销与重下发收进同一事务与既有 `save_and_apply` 回合，避免新增旁路或第二套渲染条件。

**后果与验证**：

- 新增 `api/tests/integration/test_entitlement_lifecycle.py`（真实临时 SQLite + 真实 `build_render_plan`/`Rollout.save_and_apply`/AG renderer，仅在传输边界使用记录型 `FakeAdapter`，不占端口、不连共享实例）：覆盖谓词矩阵（active/disabled/deleted、余额恰在停用线、role/parent 无关）、单条 PATCH/DELETE 与批量 disable/enable/delete 的会话撤销/旧 cookie 不复活/新登录、无关下发不带回已停用/已删用户的 `keyHash`、`adjust`/`refund`/`topup` 双向跨线与对照 DB 目标与 adapter 当前配置一致、A01 权限门禁、幂等重放不重复扣/加/下发、`apply_queue_turn` 路由依赖，以及 adapter 失败时余额/流水/幂等/状态/会话全部回滚且可用同一幂等键重试。
- 回归相关既有测试：余额停用线（`test_balance_suspension.py`）、授信权限（`test_billing_credit_authority.py`）、幂等写（`test_idempotency_writes.py`）、批量用户（`test_user_bulk_api.py`）、用户层级/资料/版本/认证等；未改退款语义与计费/滚动下发实现。
- 未纳入本次（明确边界）：非 active 用户仍可被签发/轮换 key，但该 key 在其重新启用前不进入数据面（签发入口额外拦截属后续产品决定）；审计 D-04 回滚历史配置复活旧 keyHash 由独立整改处理；不改 OIDC/前端/端口/数据库列（无新迁移）。
- 契约同步：`docs/api-contract.md` 用户/余额表与配置下发说明、`docs/DATA-MODEL.md` 的 users/api_keys/admin_sessions/config_revisions 说明、`docs/GLOSSARY.md` 的权益/会话/版本词条；ADR 编号范围更新为 ADR-001…076。

## ADR-077 API 密钥软删除墓碑与无归属收费待处理（审计第 2 波 A05）

- 状态：已实施（2026-12-28，密钥/计费/迁移 0015 与测试；历史旧错账不自动回写）

**背景**：旧实现物理删除 `api_keys` 行，`gateway_usage_events.api_key_id` 随外键置空。请求成功后、用量回流前删除密钥，事件失去归属；首次计费仍把正金额写成 `charge_status=ok`、却不扣款不写流水并置 `billed_at_ms`，之后不再处理；补价路径则跳过无 owner 事件，两路不一致。同时旧 `UNIQUE(user_id, name)` 会阻止删除后重签同名密钥。

**决策**：

1. **软删除保留归属墓碑**：`delete_client_key` 不物理删行，将 `status` 置 `deleted`，保留 `id/user_id/name/prefix/key_suffix` 供用量归属与历史展示；清空 `key_enc` 并把 `key_hash` 换成不可认证的 `deleted:<id>` 占位。deleted 不再出现在列表/筛选计数/配额/默认序号，单条及后续改状态、改名、轮换、揭示、再次删除均按既有不存在契约返回 404。
2. **只约束在用密钥的名称唯一**：`api_keys(user_id, name)` 改为部分唯一索引 `WHERE status <> 'deleted'`（ORM 与迁移 `0015_api_key_tombstone` 同步，SQLite 升降级实测，PostgreSQL 离线编译 SQL）；删除后可重签同名新密钥，多个墓碑不阻塞。降级前若已有同名墓碑需先清理/改名。
3. **正金额无 owner 不得终态已收费**：`bill_events`（含显式 recompute）与 `reprice_unpriced_events` 统一：可解析 owner 时正常扣原用户；`amount > 0` 且确实无 owner 时，成本事实仍按可定价记录（`cost_status` 与成本金额保留，不丢成本），但收费组保持 `charge_status=unpriced`、收费金额 `NULL`、不写收费流水、不计入已收费/营收确认；待归属恢复可由补价/显式重算再结算。不得使用密钥名称猜归属。

**后果与边界**：新删除场景因墓碑保留可继续向原用户扣款并触发越线停用；先回流后删除的已收费历史及 `api_key_id` 保持。迁移前已被旧代码物理删除的无 owner 且已标 `ok` 的历史行不自动重写，需另行盘点与产品确认。本轮不新增后台自动待归属任务；待归属事件仍可经现有补价/显式重算路径结算。回归：`test_key_deletion_billing.py`、`test_api_key_tombstone_migration.py` 与既有密钥/计费套件。

## ADR-078 余额越线自动下发失败的持久待办与重试（审计第 2 波 A15）

- 状态：已实施（2026-12-28，usage_pull/rollout force 参数与测试；未启动真实网关）

**背景**：`pull_once` 仅在 `bill_events` 当轮 crossings 非空时调用 `save_and_apply(on_failure=keep-booked)`；账先入、apply 却失败/被拒/未确认时，下一轮没有新越线（用户余额早已在停用线下）因此不再触发，数据面继续放行已该停用的用户，直到无关保存或充值。

**决策**：

1. **持久待重试集合**：`jobs.state_json[usage_pull].pending_balance_crossings` 保存已跨线但尚未成功下发确认的 `suspended`/`resumed` 用户 id；每轮 `pull_once` 先读 pending，计费后将本轮新 crossings 与 pending 去重合并。
2. **每轮先重试直至确认**：合并集非空时先提交账务，再以 `trigger=auto`、`on_failure=keep-booked` 调用 `save_and_apply`；仅当结果 `confirmed=True` 且 `unavailable` 非真才清空 pending。`ok=False`、校验拒绝、写盘/渲染异常、确认超时、管理员端点不可用（unavailable）均保留 pending，在后续即使无新事件/无新 crossings 的轮次继续重试；静默轮且 pending 已清不再 apply。
3. **强制真实重下发**：`Rollout.save_and_apply`/模块级 `save_and_apply` 增加 keyword-only `force: bool = False`（默认行为不变）；`usage_pull` 仅在已有历史 pending 时传 `force=True`，跳过 `trigger != manual` 且内容未变的跳过短路，仍走 `trigger=auto → adapter.apply → 确认/回滚/归档`；不改 auto 不可回滚、不重复扣款、账务先提交语义。

**后果与边界**：后台自动触发仍为 `auto`（不可回滚）；管理员端点永久不可用时每轮会真实重试并保留 pending/告警日志，直到确认恢复；若 pending 期间操作者另行成功保存，下一轮仍按当前 DB 最新期望态幂等强制下发确认后清 pending。沿用 jobs 单 runner 模型，不解决多副本并发。回归：`test_usage_pull_pending.py`（11 条，含 ok=False/异常/rejected、超时、confirmed-but-unavailable、resume 对称与 pull_job 跨轮提交）及既有余额停用/任务测试。

## ADR-079 回滚保留归档意图但重绑定当前客户端权益，并纳入统一下发串行门（审计第 2 波 A04/A09）

- 状态：已实施（2026-12-28，渲染/回滚/适配器重绑定端口/路由依赖/缓存与回归测试；不涉及前端、数据库迁移或真实网关联调）

**背景**：审计 v4.4 D-03 指出回滚人工版本时原样重放归档 artifact 或调用驱动历史回放，会把已删除、停用、轮换前的旧 `apiKey`/`keyHash`、已停用/删除用户或余额已低于停用线的旧密钥重新写回运行配置；归档里的旧 `llm.policies.apiKey` 还会把当前匿名开关/认证策略改回旧值。审计 v4.5 D10 指出 `Rollout.rollback` 既不经过 `_apply_queue` 也不清通知缓存，可与保存/自动下发交错覆盖磁盘配置且留下不一致的 active 记录。

**决策**：

1. **归档只提供路由与非认证策略意图，客户端认证段始终取当前 DB**：`rendering.current_client_auth(session)` 用当前 policy 文档的 `api_key`（`enabled`/`mode`，含匿名开关）与 `is_key_entitled` 筛选出的当前有效 `ClientKeySpec` 派生认证段；该派生独立于当前路由能否渲染，不写回 DB，也不修改归档目标行。`build_render_plan` 复用同一 `_entitled_client_key_specs` 查询。
2. **认证开启且无有效 key 时一律 fail-closed**：AG 渲染器 `_api_key_policy_block` 在 `policy.enabled=True` 时即使 key 表为空也输出 `mode: strict, keys: []`（不再因仍有公开模型而省略 `apiKey`），将 ADR-074 的空路由拒绝对所有零有效密钥状态统一；`policy.enabled=False` 才省略 `apiKey`。同步更新空 key 黄金夹具。
3. **适配器可选重绑定端口 `rebind_client_auth(artifact, *, policy, api_keys)`**：`AgentgatewayAdapter` 仅把归档 YAML 的 `llm.policies.apiKey` 子树替换为当前认证块（原缺失则补、当前关闭则删、旧块删除后无其它策略时连空 `policies:` 一并清理），其余 providers/models/virtualModels/MCP/路由重试与非认证策略原样保留；找不到顶层 `llm` 等无法安全定位的结构抛 `ValueError`。`FakeAdapter`/`MockAdapter` 重写各自 `apiKeys` 集合；覆盖 `render()` 为真实 AG YAML 的录制适配器由 `FakeAdapter` 的格式探测转入 AG 重绑定。缺失端口、端口异常或归档无法定位时显式失败，绝不回退到 `adapter.rollback`。
4. **回滚只 apply/hash/归档重绑定后的 artifact**：`Rollout.rollback` 先按既有规则补齐上游凭据文件（`stored_credential_files`，失败语义不变），再重绑定认证并 `make_artifact(..., revision=target.id)`；始终走 `adapter.apply(repaired)`（正常原子校验/写盘/确认路径），不再调用驱动历史回放。`unchanged` 以 repaired 内容与当前 active 比较；成功归档的新 `rollback` active 行保存 repaired 内容，hash 取 `result.file_hash` → `result.applied_hash` → repaired hash，保证与真正下发物一致；回滚失败/确认失败的新 failed 行同样保存尝试下发的 repaired 内容与对应 hash（若在重绑定前即失败则保留目标旧档仅作审计）。旧历史行可保留原归档，但其 `apiKeys` 永不直接重放；repaired active 本身可作为后续回滚目标。
5. **统一串行门与缓存清理**：`Rollout.rollback` 内部进入 `_apply_queue.turn(session)`，`POST /api/v1/config/rollback/{id}` 同时声明 `Depends(apply_queue_turn)`；同 session 重入通过 `_QUEUE_HELD_KEY` 直接放行防死锁，跨 session/线程仍真实 FIFO 串行。`_ApplyQueue.turn` 的 `finally` 在成功、失败与异常路径都释放队列，并统一清通知缓存与报表缓存（A09 起报表缓存也随下发/回滚清理）。ADR-085/R07 精化：通知缓存始终清理；报表缓存默认清理，仅当本次设置保存既不改变报表币种也不改变有效汇率时，经 session 显式保留键跳过清理，并由币种/汇率摘要缓存键防旧金额命中。

**后果**：

- 删除/禁用/轮换 key、禁用/软删所属用户或余额低于停用线后回滚人工版本，当前配置、active artifact 与后续下发都不含旧 `keyHash`；无有效 key 时为 `strict + keys: []`，当前仍有效 key 精确保留；归档的对外模型名/路由与非认证策略（如 timeout）仍按目标版本恢复。
- 当前匿名开关/认证模式不会被旧归档覆盖（旧启用档回滚保持当前关闭；旧关闭档回滚按当前启用策略补回当前有效 keys）；若驱动不支持认证重绑定或归档结构不安全，则返回 `APPLY_FAILED` 并独立归档 failed，旧配置继续服务。
- 保存/自动 apply 与回滚在阻塞 adapter 下不交错，失败/异常后锁释放且缓存清空；回滚的 artifact_hash 与盘上实际下发物一致。
- 回归证据：新增 `api/tests/integration/test_rollback_current_entitlements.py`（17 条：删除/禁用/轮换/所属用户禁用/软删/低于线回滚矩阵、当前有效 key 保留、归档路由与非认证策略恢复、认证策略匿名开关双向、Fake/Mock/录制/AG 适配器、无端口与畸形归档 fail-closed、apply 拒绝/异常缓存与锁释放、并发保存与回滚不交错）；更新 `api/tests/integration/test_config_rollback.py`（重绑定后 apply/hash/归档及失败独立留档）与 `api/tests/contract/fixtures/ag_1_8_global_response_body_raw.yaml`；既有渲染快照/策略/版本/权益生命周期回归通过。未启动真实网关。

## ADR-080 带 version 的可编辑实体用数据库原子 CAS（审计第 2 波 R20/D10）

- 状态：已实施（2026-12-28，后端并发写与定向回归；未启动真实网关或外部 PostgreSQL 实例）

**背景**：旧 `require_version` / `require_section_version` 只比较已读入内存的旧值，`bump` 只改 ORM 局部属性；随后普通 `commit()` 按主键发 `UPDATE`，不带 `WHERE version = expected`。两个并发保存读到同一版本时都能过检并写回同一新版本，后提交者静默覆盖权限、用户状态、汇率/策略或名称；部分保存路径甚至在 `bump` 前就 `session.flush()` 了业务脏字段。进程内 `apply_queue_turn` 只覆盖部分路由且不能跨进程/多副本。

**决策**：

1. **统一原子 claim**：`l05_service/concurrency.py` 的 `claim_version(session,row,version,entity=...)` 是所有带 `version` 行保存的唯一入口。带客户端版本时先做内存旧值快检，再在 `session.no_autoflush` 下执行一条 Core `UPDATE <table> SET version=expected+1, updated_at_ms=:stamp WHERE <pk>=:id AND version=:expected`。`rowcount=1` 才算获得写权；`rowcount=0` 时回滚本事务已暂存的业务改动，重新读取数据库最新 `version` / `updated_at_ms` 并抛既有 `version_conflict`（HTTP 409 `CONFLICT`、固定 message、details `{entity,id,your_version,latest_version,updated_at_ms}` 不变；成功响应形状不变）。
2. **先 claim 再改业务字段**：所有显式版本的保存都把 claim 放在任何业务赋值、查询或服务内部 `flush()` 之前；普通 ORM flush 只写本请求真正改动的业务列。claim 成功后用 `set_committed_value` 同步 identity map 的 `version` / `updated_at_ms`（已在同一事务中由条件 UPDATE 落库），避免后续 ORM flush 用旧值回写版本或用局部 +1 覆盖。SQLite 使用单写锁 + busy_timeout，PostgreSQL 依赖条件 UPDATE 的行锁与 READ COMMITTED 重新求值 WHERE 得到同样 0/1 rowcount；不依赖进程内 `apply_queue_turn`。
3. **缺省 version 兼容**：浏览器不传 `version` 的旧调用仍可保存、不做客户端前置拒绝，但不是无守卫读改写：单条 `UPDATE ... SET version=version+1 ... RETURNING version` 在数据库中原子自增并把真实新版本同步回 ORM。两个并发无版本保存都会成功且版本累加两次（字段按最后提交者生效）；无版本与带版本并发时，带版本请求若条件已被前者改变仍按 CAS 返回 409。
4. **settings 四段独立 CAS**：`claim_section_version(session,row,column=...,version=...,entity=...,entity_id=...)` 只对 `settings` 的 `ops_version` / `policy_version` / `guardrail_version` / `mcp_version` 中本 section 的列执行 `WHERE id=:id AND <section_version>=:expected` 并自增该列、更新 `updated_at_ms`。不同 section 修改不同列不会因对方版本变化被误拒（同一物理行只短暂串行）；ops/FX 手填共用 `ops_version`，策略/护栏、MCP 的保存与重置各走自己的列。`policy_store.save_*_config` / `reset_config` 接受可选 `version` 并在写 JSON 前 claim；缺省 version 同样只原子自增本 section。汇率后台同步、余额扣减、密钥测试/探测结果、job 状态等机器写入仍不改 `version`（spec §106）。
5. **覆盖范围**：角色 PATCH、用户 PATCH（含停用/启用与 A03 会话撤销同事务）、API key 改名/启停/轮换、上游 PATCH/改写 transforms/密钥增删保存/批量启停、上游模型 PATCH（含 enabled）、公开模型 PATCH、可用性规则 PATCH、settings 的 ops/FX 手填、策略/护栏/MCP 保存与重置。`auto_public` 的连带改名/启停也原子推进所属公开模型版本；显式版本路径全部改用 `claim_version` 并移除末尾 `bump`，仅剩的无版本批量/密钥轮换/连带写入使用原子 `bump`（`version=version+1`）。

**后果与边界**：同版本并发保存恰一个成功、一个既有 409；最终版本只 +1 且字段与成功方一致；顺序旧版本在先前提交后必得 409。正常单请求保存仍 200、版本递增、审计/通知缓存清理/保存即下发路径不变。边界：删除/创建、密码修改与上述机器写入不走版本 CAS；SQLite 默认 SQLAlchemy legacy 事务模式（无长读快照）与 WAL/busy_timeout 是并发测试假设，PostgreSQL 语义由标准条件 UPDATE rowcount 保证但本机未连真实 PG 实例；不做跨数据库的悲观锁或分布式锁。回归：`api/tests/integration/test_version_atomic_cas.py`（21 条真实双连接并发/顺序契约/正常下发审计；修复前首轮 16 条中 13 条红）及既有模型/用户/可用性/策略/密钥/下发/通知定向回归。

## ADR-081 预付余额只支持 USD 记账（审计第 3 波 A07）

- 状态：已实施（2026-12-28，余额领域/请求契约/生成类型与测试）

**决策**：单一 USD 预付钱包，不引入多币种或入账换汇。所有人工余额写入口（充值、调账、退款、带初始余额建号、批量充值）及直接服务/脚本入口仅接受精确字面量 `USD`（省略默认 USD）；`usd`、大小写变体、带空白或 CNY/JPY 等一律拒绝，不自动规范化。HTTP 请求 schema 用 `Literal['USD']` + 领域校验返回既有 422/ValidationError，拒绝发生在用户查询/余额更新/流水/审计/幂等/下发之前；`balances.record_topup/adjust/refund/deduct/_apply_delta` 与 `crud.create_user` 同一边界兜底。

**边界**：历史已有非 USD 流水保留原标签与原值只读展示/换算，不删除、不改写、不自动重算历史；`reconcile_balances` 旧算法未改，混币历史需产品另行决定。金额约束、退款引用与幂等语义未变；生成契约余额币种类型为 `'USD'`。回归：`test_balance_currency_usd_only.py`（27 条红绿）及余额/幂等/越线/补价/历史只读套件。

## ADR-082 成本写入与公开模型 targets 的权限对称（审计第 3 波 R05/R06）

- 状态：已实施（2026-12-28）

**R05**：会写成本进价的 HTTP 路径除既有模型/渠道写权限外同时要求 `billing:cost`：models.dev 单条/批量 adopt、PUT binding、import-models 自动兑入；权限在 handler 前检查，403 不写数据库、不写审计、不产生配置版本、不覆盖手工定价。仅解除绑定不改成本，仍只需 `upstream_models:write`；系统后台 models.dev 同步保持系统 actor。

**R06**：`POST /api/v1/public-models` 当 `payload.targets` 非空时在落库前追加要求 `model_targets:write`；不带 targets 或空数组仍只需 `public_models:write`，与 PATCH 修改成员权限对称。审计/响应形状不变，`require` details 保留所需权限。回归：`test_permission_symmetry_r05_r06.py`（11 条）与模型/权限套件。前端按钮按 `canCost`/双权限的体验对齐列前端整改轨。

## ADR-083 自动公开别名以稳定归属键绑定（审计第 3 波 A14）

- 状态：已实施（2026-12-28，含迁移 0016）

**背景**：旧自动公开别名以可变名称认领，改名不迁移旧别名，名称复用又会把新模型静默追加为旧别名第二目标，导致已启用流量改道。

**决策**：`public_models.auto_source_upstream_model_id`（可空 FK→`upstream_models.id`，删除 SET NULL，索引）是服务端受管直连别名的唯一稳定归属。只有 auto_generated、来源键指向该模型、名称等于当前规范 `<上游名>/<模型名>` 且恰好单成员指向该模型的行才受自动管理；ensure 先按来源键幂等，不按同名追加/认领；同名 auto 属别模型返回 409。上游或上游模型显式改名时同事务预检全部冲突，把受管别名迁移到新规范名并递增公开模型 version，冲突则整体回滚（409），旧 URL 不再下发；不保留双名。手工改名、改成员或多成员组合通过 `release_if_customized` 脱钩为 custom（来源键清空），此后改名/启停/删除/ensure 均不触碰；custom 与手建引用同样阻断上游/模型删除，纯受管别名仍可自动剪枝。启用连带、R20 版本递增与 A03/A04 回滚语义保持。

**迁移与边界**：迁移 `0016_public_model_auto_source` 升级/降级（SQLite 实测；PostgreSQL 按标准 op 语法离线审阅）。仅回填规范名且单成员可确定的旧 auto 行；旧 bug 已 stale、人工改名或多成员旧行保留来源 NULL 视为 custom，不猜归属、不静默改道或删除，需运营复核。归属列不新增 PublicModelOut/TS 字段。回归：`test_auto_public_stable_ownership.py`（8）与 `test_public_model_auto_source_migration.py`（1）及模型/迁移套件。

## ADR-084 成本字段显式权限投影、毛利子树范围与日志正文 fail-closed（审计第 3 波 A10/A11/A12）

- 状态：已实施（2026-12-28，后端/契约测试；前端部分仅标记后续）

1. **A10/R16 成本可见性**：响应 DTO 通过 `Field(json_schema_extra={'x-money-permission':'billing:cost'})` 显式声明成本字段，金额可见性中间件按路由 `response_model` 递归裁剪；`UpstreamModelOut` 与 `PriceExportRowOut` 的输入/输出/缓存读/写成本与倍率均标注，无 `billing:cost` 时整键缺失；动态 payload 仍作词表兜底并补齐 `cache_read/write_per_1m` 成本键。公开售价与缓存词元计数保留；有权限/管理员可读完整成本。后端运行时可能缺键，生成 TS 仍为必填的既有策略未改，前端缓存价区/按钮权限对齐列前端轨。
2. **A11 margin 子树范围**：`/api/v1/reports/margin` 需 `billing:cost`，并显式传 `user_tree.visible_ids(session, principal)`：客户仅自己、分销商自己+下级、管理员全局、范围有限的自定义成本角色仅可见子树；空范围返回零值/空币种，不泄露全平台成本/收费/毛利，与 overview 同窗口一致。`margin_report` 默认 None 仅为内部旧调用兼容，路由不再走全量。
3. **A12/R17 日志正文**：`/api/v1/logs/{event_id}/payload` 必须先存在本地控制面事件行并 `assert_event_visible`，本地缺行/已清理一律 404，且在任何 `adapter.read_log_payload` 调用之前；管理员也仅对已有本地行全局可读。未入库/无归属/跨分支正文不读取不返回；同根因 log detail/attempts/error bodies 已本地行授权后再读。真实 AG 并发清理竞态未压测，顺序清理/缺行作失败关闭回归。

回归：`test_data_boundary_reports.py`（7）、`test_payload_scope.py`（5）及更新后的日志 payload/报表/成本/权限套件。

## ADR-085 报表缓存绑定报表币种与有效汇率摘要（审计第 4 波 R07）

- 状态：已实施（2026-12-28）

**决策**：`report_cache.market_key(report_currency, usd_rates)` 规范化报表币种并对全部有效 `rate_micro` 排序取摘要（不含 as_of/source）；`routers_reports` 的 `_cache_key` 纳入报表币种与汇率摘要，overview、overview.previous、latency、timeseries、heatmap、flow 全部覆盖。`prices.put_fx_snapshot`/`set_fx_rates` 仅在实际新增或改变有效汇率时清报表缓存；手工 FX 保存与后台同步共用 service。`PUT /settings` 实际改变 `report_currency` 时提交后清缓存；不改变币种或汇率、仅改无关设置或同值重存/仅刷新 as_of/source 时通过 `keep_report_cache_on_queue_exit(session)` 保留报表缓存，通知缓存仍始终清。

**效果与边界**：改币种/任一汇率后同参数请求立即用新币种/新数，旧键不会命中；正常无变化缓存仍命中，pull/reprice/cleanup 失效路径未改。多进程/多 worker 各持本地缓存时，旧键因带旧摘要不会命中；清理仍是进程本地。测试 `test_report_cache_currency_fx.py`（旧 8 failed/2 passed → 10 passed）及报表/FX/缓存/回滚套件。

## ADR-086 价格写入令 Decimal 边界可操作且 markup 展示与结算一致（审计第 4 波 R10）

- 状态：已实施（2026-12-28）

1. **输入边界**：`pricing` 对成本与 markup 统一有限性/范围检查并捕获 `DecimalException`/溢出等，HTTP 单条创建/PATCH、批量/导入价格（聚合 `details.errors` 整批 422 零落库）以及直接服务调用均转为既有 422 `VALIDATION_ERROR` 中文原因，不抛 500。成本上限 `MAX_COST_MICRO = floor((2^63−1)/100) = 92_233_720_368_547_758`，保证最高 100 倍率后收费仍落 signed 64-bit BigInt；显式 0 成本仍免费，负数拒绝。
2. **markup 量化**：合法区间 `markup ratio ∈ [0.00005, 100]`，HALF_UP 后最小 1 bp；正数 `0.00004` 或更小等量化不足 1 bp 的一律 422，不再静默变 0 bp 免费。max ratio/bp 上限与既有 100x 语义一致。
3. **历史 0 bp 一致展示**：`unit_prices` 将 `markup_bp or 12000` 改为明确 `is None`：仅 NULL/缺失回退默认 1.2 倍；历史或显式 `markup_bp=0` 时派生单价为 0，与 `spend_micro(cost,0)=0`、`markup_text(0)='0.0000'`、公开模型报价 0 一致。不自动改写旧库 0 bp 行。

**边界**：正成本低于 0.5 micro 的既有整数舍入未改；未改前端浮点预览（`document.ts markupValue` 需补最小 0.00005，`deriveSpendMicro` 仅为预览），后端 PATCH/导入会拒绝非法值且实际/公开报价一致，列前端整改轨。测试 `test_pricing_decimal_bounds.py`（旧 50 failed/32 passed → 82 passed）与定价/补价/种子套件。

## ADR-087 登录限流增设来源/全局预算与有界桶容量（审计第 4 波 R21）

- 状态：已实施（2026-12-28）

**决策**：`_LoginThrottle` 保留用户名 5 次/60s，新增同 IP+用户名复合 5、来源 IP 20、全局 100 失败预算（同滑动窗口，可由 `login_rate_limit_ip_attempts`、`login_rate_limit_global_attempts` 配置），在查用户/任何 scrypt 前一次原子预占全部预算；超限不进 `verify_password`，返回既有 RATE_LIMITED/THROTTLED_MESSAGE 并在 HTTP 响应加整数 `Retry-After`。成功登录撤回自身并发预占的来源/全局额度、清用户名与复合桶，但不清来源/全局历史失败预算。并发请求先预占再校验，异常释放；未知/存在/禁用账号未超限均执行等价一次校验，失败统一 401 不可区分。

**容量上界**：`_LoginThrottle._events` 硬上限 `login_throttle_max_buckets=2048`，按最后失败时间清扫过期桶；容量满时先淘汰最旧辅助/未饱和桶，不淘汰受保护的单账号桶或已饱和桶；多余的新用户名共用有界 overflow 桶，单桶事件列表截断。`reset_login_limits()` 清空全部状态。

**边界**：进程内单 worker 语义，重启清空，多 worker/实例各自计数，不是分布式限流；来源只取 `request.client.host`，不读裸 `X-Forwarded-For`，反代后需正确设置受信来源并在边界另设限流。全局预算耗尽可能在本窗口暂时 429 正常用户（防匿名轮换打满 scrypt/CPU 的可用性取舍）。仅本地密码 `authenticate`；OIDC 回调不走该路径。未做真实 20k 慢请求/多进程压测，用 scrypt 计数桩与 35 线程突发验证；测试 `test_login_throttle_bounds.py` 7 passed、定向 48 passed 与 SECURITY 说明。

## ADR-088 冷却/周期可用性以持久化有效签名对账（审计第 4 波 R22）

- 状态：已实施（2026-12-28）

**背景**：冷却 job 旧逻辑只以相邻时间窗 `rules_changed_since(now−poll, now)` 判断两端状态是否变化；停机期间冷却到期或周期窗已打开但两端同态时漏触发，网关继续旧配置。

**决策**：`availability.evaluate(session, at_ms)` 产生有效封禁/排除集合（blocked_target_ids、excluded_upstream_model_ids、excluded_public_model_ids），`effective_availability_signature` 输出确定性 sha256 摘要；覆盖一次性冷却、周期窗、skip。`cooldown_rerender` 在 jobs.state_json 独立键保存 `last_applied_signature`、`pending_signature`、对账时间/revision/outcome，不再用 poll_seconds 做边界判定；每轮比较当前有效签名与已应用签名，并核对 active revision id 是否已被人工保存/回滚替换，防旧基线掩盖人工新版本。首次无水位走正常 AUTO `save_and_apply(force=False)` 对账 active artifact 与期望渲染；空控制面仅记录 noop baseline。仅真实 AUTO no-op（内容一致）或 `confirmed=True 且 unavailable=False` 才推进已应用签名；失败/未确认/unavailable 保留旧基线并记 pending，下轮强制重试（与 A15 一致）；pending 回到旧基线只清 pending。

**效果与边界**：停机前 active 冷却到期/周期窗在重启时仍开启、job 间隔超过窗口、人工保存后到期恢复旧签名等都会触发正确重渲染；正常每 poll 签名不变不重复 apply、不建新 auto 版本。渲染内部时钟与签名时刻在跨边界毫秒极端可能下轮自收敛；未做 OS 级真实进程重启，但全状态持久化 DB、用新 job 闭包验证。测试 `test_cooldown_reconciliation.py`（旧 5 failed → 6 passed）与可用性/调度/发布/重试套件。

## ADR-089 上游密钥操作审计强制注入操作者并锁定 A16 版本递增（审计第 4 波 R23/A16）

- 状态：已实施（2026-12-28）

**R23**：`upstream_ops.add_key/update_key/replace_key/delete_key/batch_delete_keys` 及同写审计的 `test_keys` 将 `actor: str` 设为必填关键字，并在任何写入、密钥/探测结果生成、审计或网络探测前拒绝空/纯空白（ValueError）。`routers_upstreams` 全部相关 HTTP 调用显式 `actor=principal.username`；`test_keys` 路由补 `upstreams:write` principal 依赖。审计 action/entity_type/entity_id/detail 保持；失败请求不写审计、不改 keys/version、不触发 fetch。非密钥上游/探测/导入等相邻路径仍有默认空 actor 的历史模式，未在本条扩大范围，列后续加固。

**A16 核查**：R20 提交已在 `auto_public.sync_upstream_model_enabled` 对连带修改公开模型 enabled 的受管别名执行 version 递增；`model_enablement.set_model_enabled` 单条/批量与删除路径共用该同步，未发现其他漏 bump。新增显式锁定回归：单条/批量禁启上游模型后公开模型状态一致且 version+1，持旧 version PATCH 应 409 且 DB 不变，最新版本可保存；手动关闭受管别名被上游往返不重开/不无变化 bump；custom 别名不连带不 bump。

测试：`test_upstream_key_audit_actor.py`（旧 8 failed/1 passed → 9 passed）、`test_auto_public_version_cascade.py`（4 passed）；定向回归 103 passed 与合同/审计分类套件。

## ADR-090 前端首批缺陷：金额轴单次换算、公开模型编辑会话与分权、审计路由守卫（前端轨 D1/F07/F31/F34）

- 状态：已实施（2026-12-28，前端/共享门禁；不含真实浏览器验收）

1. **D1 金额轴**：`compactMoney` 不再先除 1000 后套用按主单位设计的 `fmtCount`；micro 仅除 `1e6` 一次到主单位，零位小数刻度防归零（0<|x|<1 保留 2–12 位有效小数，1–999 取整，千起 K/M/B/T/P/Y/E/Z 紧凑），负号在币种前，空/NaN 为 `-`；费用与毛利趋势原调用点覆盖，DESIGN §12 登记。
2. **F07 旧草稿版本**：公开模型编辑器新增纯编辑会话 reducer；首次/换 id 建立 draft+baseline+baseVersion，同 id 轮询 hydrate 不清草稿、不推进基线；保存请求 version 只取 `baseVersion`，保存成功按响应推进；409 后不自动覆盖，显式“加载最新”才做三方合并（未改字段采纳最新，本地已改字段保留为相对新基线的脏项并提示核对），失败保留草稿/错误。
3. **F31 公开模型分权**：`publicModelPermissions` 区分 `public_models:write` 与 `model_targets:write`；PATCH 仅在成员实际变脏或新建非空 targets 时带 `targets`；仅基础权角色可编辑基础字段并保存无 targets 创建，成员区禁用并明示缺 `model_targets:write`；无 public 写整页只读；公开模型新建入口/命令面板直达不再额外绑定 `upstream_models:read`。后端权限未放宽。
4. **F34 审计路由**：`/audits` 路由自身补 `audits:read` 守卫，深链无权限不渲染页面/不发请求；页面 `auth_failures:read` 页签权限保持。

验证：相关 13 文件 194 passed、完整前端 vitest 160 文件/1342 passed（lead 复跑）、typecheck/lint/UI foundation 233/233、semantic-dirty 50/50、依赖方向/route-audit/术语门禁通过；生产构建经工作区 TEMP 成功。边界：未启动真实服务/浏览器点击或截图验收；旧共享反馈文件已与 ADR-092/093 合并保留。

## ADR-091 网关策略多分区保存改为单批原子入口与真实结果状态（前端地基 G1）

- 状态：已实施（2026-12-28，后端/共享契约/前端状态机；未浏览器实测）

**背景**：前端一次确认串行调用 policies/guardrails/MCP 三个 PUT，各独立提交/下发；第二步失败时首区已生效但界面固定“这次没有生效”，重试旧版本 409，刷新核对又清掉所有草稿。

**决策**：新增 `PUT /api/v1/policy-bundle`，请求可选 `policies`/`guardrails`/`mcp`，每项 `{version, config}`，只提交脏分区（至少一项）。后端按实际提交分区逐一校验既有 `policies:write`（仓内只有 policies:read/write，无独立 guardrails/mcp 写键），分别比较各分区 version，409 沿用既有结构并由 entity 指明分区；组合 dry-run 后在同一 Settings 事务 CAS 三列、写三份 JSON，仅调用一次 `save_and_apply`、一次渲染/下发、至多一条 manual ConfigRevision，审计 actor 来自 principal。校验/版本冲突/apply 抛错时整体回滚，三分区 JSON/version/updated_at/审计均不落；可修正后原草稿重试成功。返回三分区权威文档及 `applied{revision_id, changed, confirmed, unavailable, detail}`。

**不确定结果**：仅 `confirmed=true` 表示网关确认生效；管理口关闭按现有写入成功但 `confirmed=false, unavailable=true`，前端保留草稿并提示“已写入并下发，尚未确认同步”+刷新核对。apply 失败若驱动报告未回滚、抛异常或确认超时恢复失败，details 标 `state_inconsistent=true`，复用独立持久 failed revision 与 `last_apply_confirmed=false` 运行态 abnormal 作可恢复标记；前端进入 inconsistent 警告“线上配置状态待核对”，锁重提直到刷新核对，不谎称未生效；已恢复则如实失败并可重试。

**前端**：删除页面三 PUT 串行编排及旧 save* 方法；一次 `submitPolicyBundle`，仅脏区带各自版本。2xx 先写回三份权威缓存；只有 confirmed 才清本次已提交且提交后未被继续编辑的草稿；unavailable/校验失败/409/超时/网络或响应丢失/回滚失败均保留全部草稿。刷新核对改为重新读取三份后只清与真实服务端基线一致的草稿，其余保留并可按新版本续提；超时但服务端已成功时核对收敛不重复写。保存反馈新增 inconsistent 阶段，确认文案保持“将下发到基座网关并立即影响线上流量”。旧三 PUT 仍保留为后端接口供既有调用/测试；浏览器验收脚本 w16 mock 已同步但未执行。

**边界**：未新增 WAL/两阶段提交；若进程恰在网关已确认而数据库提交前崩溃，仍依赖既有 failed revision/人工重提核对语义；未启动真实 base gateway 二进制。验证：`test_policy_bundle_api.py` 14 passed（临时 SQLite 真 API：成功、仅提交分区、逐区校验/409、apply 失败/异常回滚重试、确认超时恢复成功/失败、403/401、队列）；前端 bundle-save 14 条状态机+接线测试；lead 合并后端 150 passed/前端全量 1342 passed。

## ADR-092 资金写统一强制幂等键与不确定结果锁（前端 D2/F01）

- 状态：已实施（2026-12-28，前端/适配器测试；批量后端沿用 A06 持久幂等）

**根因**：退款未传适配器已支持的第三参幂等键且只锁 timeout；`network_error` 或写请求 2xx 后读响应体失败被当确定失败说“没生效”并允许新键重试；快速上手单笔充值也复用弹窗但丢键。A06 后端批量 topup 已按 principal+Idempotency-Key 持久去重，本轮补前端接线与锁定及独立后端回归。

**决策**：`errors.ts` 新增 `response_lost` 与 `isUncertainWriteError`，仅 `status=0` 且错误码为 `timeout`/`network_error`/`response_lost` 判为结果不确定；`http-adapter` 对写请求 2xx 后响应体读取失败归一为 `response_lost`（GET/外部取消不改）。新增 `funds-write.ts` 复用既有 `useIdempotencyKey` 与纯 `advanceIdempotencyKey`，按操作类型+轮次+对象+金额+备注生成稳定键，`submitRefund/submitTopup/submitAdjust/submitUserBatch` 强制带键；批量对象键为排序去重后的 ids。

退款弹窗同一轮同内容复用键并传 `users.refund(id, body, key)`；不确定时确认按钮禁用、输入只读保留，给出文本原因+title+aria-describedby 与“刷新核对并关闭”失效账本/用户查询，重开递增轮次换新键；明确 4xx 原失败可修正同键重试，不误锁。充值/调账/批量均统一 pending/不确定锁与可见原因，保留已选用户金额直到核对，重开新键；SaveFeedback/announce 对三种不确定错误用警示态“结果不确定”，不出现“没生效”。

**边界**：明确 HTTP 4xx/500/502/504 且有完整响应不归为不确定；若部署在会返回 504 的反代后需另行裁定。非资金弹窗（如上游密钥）仍用旧 `isTimeoutError`，未扩大本轮范围。后端生产逻辑未改；新增 `test_batch_topup_idempotency.py` 7 条锁定重放只入账一次/换参409/失败不残留/操作者隔离/审计/流水；lead 合并后端 150 passed。前端真实新增/扩展 7 文件 99 passed（SSR 渲染真实业务组件+适配器 spy，不是 jsdom 浏览器 E2E）；全量 vitest 1342 passed。

## ADR-093 前端对齐后端可见性、精度与净输入口径（A02/A10/R05/R06/R10）

- 状态：已实施（2026-12-28，前端规则/组件；未浏览器实测）

1. **R10 精确校验与预览**：新增 `web/src/lib/pricing/rules.ts` 以十进制字符串+BigInt HALF_UP 复用后端规则：成本 `[0, 92233720368.547758]` USD/1M（micro 上限）、markup `[0.00005,100]` 且量化 bp `[1,1_000_000]`，成本与倍率先量化 micro/bp 再一次 HALF_UP 求收费预览；`document.ts`、行内上游进价、批量改价、缓存价弹窗、模型抽屉、价目文件导入全部接线，旧 Number 规则移除。非法/空值给可操作原因、`aria-invalid`/`aria-describedby`/`role=alert`，禁用按钮给原因，非法/空值不显示误导预览；必填保存路径拦截空 markup，导入/留空不改语义保留。
2. **A10 成本字段可见性**：新增 `cost-fields.ts` 将运行时缺键/null/空串/畸形安全归一为无值而非 0，接入上游进价/缓存价/上游模型页签/详情模型表/抽屉/绑定候选。缓存价区 `canEdit=canWrite && can('billing:cost')`，无成本权限不请求/不渲染成本价表与列、隐藏新建/编辑并说明“需要成本查看权限”；详情模型表无权限隐藏进价列；抽屉无成本权限显示未设置而非 0、保存禁用并说明原因。公开模型编辑器权限由 ADR-090 处理。
3. **R05/R06 按钮门禁**：上游详情 discover 仍只需 `upstreams:write`，import-models 额外需 `billing:cost`，分别控制按钮并写原因；同步 models.dev、从 models.dev 兑入、手动绑定、绑定对话框均按 `billing:cost` 禁用并说明；解除绑定仍只需原上游模型写权限，不收紧。界面文案用“成本查看权限”等中文，原始权限键仅用于 `can()` 与测试。
4. **A02 看板净输入**：新增 `dashboard/usage.ts` 单一口径：folded（input≥cached=input读取+写入）显示净输入 `max(input−cached,0)`，parallel（input<cached）保留原 input，不再把并行错显为 0；优先使用后端已归一 `totals.tokens` 与 `totals.cache_ratio`，仅缺失时回退原始合计。只改展示派生，不改已扣金额。

**验证与边界**：8 个目标文件旧规则红后 73 passed；lead 全量 vitest 160 文件/1342 passed、typecheck/lint、UI foundation 233/233、semantic-dirty 50/50、依赖方向/route-audit/terminology/spec 196、gen_ts --check、ruff、git diff --check 通过；生产构建用工作区 TEMP 成功并通过 precompress（日志汇总 raw 2197.4KB、gzip 705.4KB、brotli 600.7KB）。未做真实浏览器/截图或真实 403/422 联调；“登记模型/添加模型”入口仍可打开抽屉但对无成本权保存禁用并说明。未提交用户四份未跟踪规范文档。

## ADR-094 上游与模型管理审计统一注入非空操作者（审计 R23 相邻残留）

- 状态：已实施（2026-12-28，后端/测试/契约）

**背景**：ADR-089 只强制覆盖上游密钥操作；相邻的上游与模型管理写路径仍可能以空串或 `principal.admin_id` 落审计 actor，无法稳定归责到用户名。

**决策**：`audit.require_actor(actor)` 作为统一守卫，要求非空非纯空白字符串，否则在读取/网络探测/任何写入之前抛 ValueError。以下服务 actor 改必填关键字并在函数首部守卫：`crud.create_upstream/update_upstream/set_upstream_transforms/create_upstream_model/create_public_model/replace_public_model_targets/delete_upstream_model/delete_public_model`；`upstream_ops.probe/import_models/delete_upstream/batch_upstreams`（连同既有密钥操作）；`model_batch.apply_model_batch`；`models_dev.adopt_all`（覆盖 refresh models）。所有相关 HTTP 路由显式传 `principal.username`，不再用 admin_id 或 fallback；`routers_upstreams.discover_models` 补 `upstreams:write` 的 principal 依赖。系统脚本继续显式 `seed` 等系统 actor；审计 action/entity_type/entity_id/detail_json 形状保持，失败请求不产生新审计且业务/版本/探测副作用不变。HTTP `/upstreams/{id}/test-connection` 已在既有 W10 票54删除，本轮不新造，仅服务 `probe(kind='test')` 由显式 actor 直接回归覆盖。

**边界**：`auto_public.ensure_*` 的 actor 参数当前未用于写审计，仅透传，不改签名；`crud.create_user/create_availability_rule` 的用户/可用性域不在本条范围。部署级真实 PostgreSQL/基座网关验收另列。验证：新增 `test_upstream_admin_audit_actor.py` 19 条（旧代码 17 failed/2 passed → 19 passed）；定向批1 193+批2 73 passed；lead 合并 207 passed in 229.43s，ruff/contract gates 通过。

## ADR-095 会话失效提示只在在途时去重，取消或离开均结算（前端后续 D3）

- 状态：已实施（2026-12-28，前端/共享状态机）

**根因**：`notifySessionEnded` 的模块级 pending 永久去重，`clearSessionEnded` 无生产调用；脏页取消后后续 401 全静默。

**决策**：`notifySessionEnded` 创建唯一 token 广播，pending 只表示当前提示确在途，同窗并发 401 仍合并；`clearSessionEnded(event?)` 带 token 仅清当前事件，旧提示迟到结算不误清后继。`leave-request.ts` 的 `LeaveRequest` 返回 Promise 结算 `'left'|'cancelled'|'failed'`，扩展 beforeRun/onSettled 且 onSettled 只调一次；新增生产使用的 `createLeaveCoordinator`，统一持有 pending/leaving，取消保留编辑并清内部 pending，确认先关提示置 leaving 再执行 beforeRun→run，同步抛错或异步拒绝均 failed 并释放。`DirtyNavigationGuard` 的确认框/路由/popstate/beforeunload 仍走原 blocksLeave/pathname/脏说明与既有原语文案，React 仅存展示。`SessionExpiryGuard` 每次失效生成 settle 并传 beforeRun/onSettled，取消、确认跳转前、失败均清 pending；登录跳转 URL/next/session=expired 不变。普通非会话离开不误清其它在途 session pending。

**验证与边界**：红证 3 文件 10 failed/7 passed；最终定向 4 文件 32 passed、扩展 7 文件 84 passed；lead 全量 vitest 166 文件/1402 passed、typecheck/lint/相关门禁通过。未做真实浏览器轮询/401 DOM 验收，测试为真实事件广播+协调器状态机+守卫接线无头集成。

## ADR-096 上游价目草稿边界按真实存储差异计算（前端后续 D4）

- 状态：已实施（2026-12-28，前端规则/状态机）

**根因**：`draftsFromPriceDocument` 为 JSON 每行都写草稿，组件以 `Object.keys(drafts).length>0` 判脏，打开/只读往返即触发离页保护并允许无改动整批导入；旧 `priceDocumentHasChanges` 仅比较入/出成本与 markup、用 Number 且有精度/缓存价漏项。

**决策**：`document.ts` 新增按存储 micro/bp（BigInt）精确比较的 `priceDraftIsDirty`、`draftsFromPriceDocument`、`draftsAfterPriceDocumentEdit`；等价格式（空白、指数、尾零、量化等值）不算脏，等价行不产草稿，回到现值清曾脏草稿，未映射的既有草稿保留。`priceDocumentHasChanges` 覆盖输入/输出/缓存读/缓存写/markup；新增 `priceDocumentForImport` 只提交真实改动行和字段，其他 null=不改；`modelsAfterPriceDocument` 保存成功并回快照清脏；`carryForwardCachedPrices` 保留跨 JSON/表格视图尚未保存的缓存价改动。新增 `upstream-prices-state.ts` 纯状态，`rowsDirty/pendingClears/invalidDraftRows/priceJsonSaveBlocker` 均按首次编辑基线或真实现值差判；`upstream-prices.tsx` 删除旧分散 isDirty/全行灌入，零改动 JSON 保存禁用并显示「没有未保存的修改」，真实改动（含仅缓存价）仍标脏、离页保护、可保存且只发稀疏变更。

**验证与边界**：旧 document 红证 2 failed；新 D4 20 条 + 相关共 5 文件/61 passed；lead 全量 vitest 1402 passed/typecheck/lint/UI/语义门禁/构建通过。Node 无 jsdom，未真实浏览器点击离页，验证为纯函数/状态/SSR/源码接线。若后端未来改变导入 null=不改语义需同步 `priceDocumentForImport`。

## ADR-097 Playground 账本用量保守对账与 SSE 无结束标记判截断（前端后续 D5/SSE 线索）

- 状态：已实施（2026-12-28，前端/契约说明）

**关联调研**：`/api/v1/playground/stream` 纯 SSE 透传，不返回网关 `event_id`/`correlation_key`，也不补发 `[DONE]`；前端 requestId 是上游 completion id，与网关日志/控制面 X-Request-Id 不同；用量经后台异步回流。因此本轮不假造精确关联，不以模型+时间直接覆盖账本数字。

**D5 决策**：新增 `web/src/lib/chat/ledger.ts`：`selectLedgerRow` 只接受 `user_id` 等于当前登录用户、公开模型一致、started/completed 均落在本次请求 [start,end]±5s 容差内的唯一候选；无当前用户 id、仅他人、同用户并发多候选、无候选一律不对账。查询带 `user:<me.id>`、时间窗与 started_at desc、pageSize 25；仅在具备 me.id 与 logs:read 时限时延迟重试 `[0,2000,5000,10000]ms`（约17s），AbortSignal 可取消并清定时器，失败/超时静默保留估算不阻塞 UI。`mergeLedgerUsage` 改用 `??`，账本真实 0 token/0 TTFT 照实覆盖估算；成本/扣费仅取账本；仅当 token/TTFT/耗时等全来自账本才 `estimated:false` 标“已对账”，部分/上游 usage/字符估算保持“未对账/用量估算”。消息列表用 `usageReconciliation` 展示，旧会话缺 source 不冒充已对账；离页 abort 所有查询，错误分支保留 reasoning。

**SSE 决策**：OpenAI 兼容 SSE/mock/集成均以 `[DONE]` 结束且 P0 把 `done=false` 当截断判据，但后端/AG 无源码级保证所有上游必有 `[DONE]`；按保守契约，`sendTurn` 正常 EOF 若 `sawDone=false` 抛 `INCOMPLETE_STREAM_MESSAGE`，进入既有错误分支：status=error、sawDone=false、usage=null、error 非空，保留已收正文/思考/requestId/finishReason，不显示成功 toast、就地说明“连接提前中断：没有收到回复结束标记，内容可能不完整，请重试”并允许重试；网络异常/取消/超时保持。api-contract §4.6 记明透传、无 event_id/correlation_key 返回及截断口径。若真实上游存在合法无 `[DONE]` 正常关闭，将被保守报为不完整而非误标完成。

**边界与验证**：无请求级 id 时，同用户同模型并发且只回流一条/乱序的唯一候选仍可能被归给该次请求（已用起止时刻及用户过滤收窄）；多候选/他人/无候选绝不覆盖；后台回流超过约17s则本次保留估算，不挂起 UI。前端不改后端。红证 3 文件 6 failed/12 passed；最终相关 4 文件 51 passed；lead 全量 vitest 166 文件/1402 passed、typecheck/lint/UI233/语义/依赖/术语/契约、生产构建通过（raw 2205.6KB/gzip708.2KB/brotli603KB）。未做真实浏览器、多用户真实并发或真实上游无 `[DONE]` 场景；本轮不作真实浏览器验收声明的替代。

## ADR-098 保存核对必须等待刷新、单次失败单一反馈、退出如实与认证超时（历史前端 F03/F04/F05/F06）

- 状态：已实施（2026-12-28，前端/共享反馈/认证；无真实浏览器与真实网络验收）

- **F03 核对解锁**：`useSaveFeedback` 持有 `verifying/reloadError/verify`，真正 await 异步 `onReload`，成功才 reset 回 idle 清错误；失败保留原阶段、错误、草稿与锁并显示就地刷新失败原因，核对中禁重提。`reload.ts refreshActiveQueriesOrThrow` await invalidate 并在活跃查询失败时抛错；config_revisions、运营运行态、上游详情、OIDC 设置、公开模型、改写编辑器、网关策略接线。无 onReload 旧调用保留整页刷新语义；新建公开模型无行可核对时不假装解锁。
- **F04 重复报错**：传输层对写失败不再弹 toast，保留 GET 通知与 401 `notifySessionEnded` 广播并继续抛错；`announceSaveFailed` 对同一错误对象 WeakSet 幂等；调用方按是否已有内联反馈二选一，去掉重复通知并给原先静默的启停/删除/绑定/测试等补齐唯一反馈。`check-ui-foundation` 从旧“传输层写失败 toast”改为“传输静默、announce 幂等”的契约检查。仍有少量业务自定义 onError 未逐个浏览器 smoke。
- **F05 退出如实**：新增 `logout.ts runLogout/useLogout`；仅服务端 logout 明确成功后才清会话缓存、跳登录并提示“服务端会话已撤销”。500/超时/断网保持页面与 query 缓存，提示“退出失败，仍保持登录”及未确认撤销/可重试，提供重试且防重入；失败不再自动跳回登录后被 next 送回。登录/启动/退出三处经 `auth-http.ts authFetch` 统一默认 30s 超时、AbortController、外部 signal 透传与 finally 清 timer；fetch 返回头阶段超时，响应体 json 读取阶段单独挂起未另设独立计时。

验证：F06 红 5 failed/1 passed→6/6，F04 红 6 failed/2 passed→8/8，F03 红缺 API→6/6，定向回归 26 文件 206 passed；lead 全量 vitest 187 文件/1573 passed、typecheck/lint/UI233/语义50/依赖/术语/契约/构建通过。未真实浏览器、真实 30s 墙钟与 cookie 撤销端到端验收。

## ADR-099 兑入/行价保存保护并发草稿、价目语义比较与共享数值边界（历史前端 F08/F09/F16–F19）

- 状态：已实施（2026-12-28，前端规则/模型抽屉/价目；无真实浏览器验收）

- **F08**：新增 `models/upstream-model-adopt.ts rebaseUpstreamFormAfterAdopt` 三方合并；旧基线为祖先，models.dev/手动绑定回包只推进服务端基线，未改字段采纳补齐，等待期间的参数/成本本地编辑按键/字段保留为脏草稿并显示 info/warning 持久提示与冲突核对；能力参数按键补空，不整块覆盖；reset 清提示。
- **F09**：`draftsAfterRowPriceSaved(current, modelId, submitted, saved)` 成功仅删除三字段仍等于提交快照的行草稿；保存期间继续编辑则保留最新整行草稿并以服务端回包更新基线，仍相对新基线有差即保持脏；失败保留；不影响其他行。
- **F16/F17**：核验 D4 已按全量分页模型解析首次 JSON，补 120 行/当前页 50 行回归；新增 `transformsDocumentEqual/globalRulesEqual` 以 canonical wire 语义比较（忽略等价格式/键序/占位）替代 JSON.stringify，上游改写与网关策略全局改写统一调用，格式化/导入往返不再假脏。
- **F18**：前轮 `rules.ts` 覆盖行价/缓存/批量/JSON；本轮补 `validateRequiredMarkupField` 使空倍率必填始终阻止保存，抽屉与行价共用，保存 mutation 入口防御，不再省略 markup 却算合法；删除旧 numeric helper。
- **F19**：`parseYuanToMicroAllowZero` 接受任意长度的纯零写法（0、00、0.0、0.00000000、$0.00 等含币种/千分位零），仍拒绝负号/-0/非法/NaN/Infinity/科学计数/只符号和非零超精度；创建用户初始余额入口复用。

验证：旧基线临时副本红证 7 条中 6 failed/1 passed（F16 前轮已修故通过）；定向 11 文件 140 passed；lead 全量 vitest 1573 passed/typecheck/lint/UI233/语义50/术语/契约/构建通过。`check-semantic-dirty.mjs` 更新 DrawerSection 结束锚点到 `export function UpstreamModelDrawer`，未放宽检查内容。未真浏览器点按。

## ADR-100 汇率/改写/资金缓存/模型一致性与 E20 告警口径（历史前端 F13/F14/F32/F33/F35/F36）

- 状态：已实施（2026-12-28，前端状态/规则/契约）

- **F13**：新增 `ops-settings/fx-draft.ts` 三方合并草稿；查询刷新只更新未编辑字段/汇率行基线，脏字段保留并提示已更新/冲突；同步 pending 或保存期间跳过覆盖，成功后推进规范新值基线且保留期间新编辑；失败不清草稿，保存只带脏字段与版本，reset 清提示/草稿；无效汇率禁用保存带原因。
- **F14**：transforms document 读写保真 `request_params`（过滤空白规则），全局改写可视化只读并明示保留 N 条原值，全局 JSON 修改/导入该字段拦截并说明；上游编辑器仍可编辑。后端 GlobalRulesConfig 暂不接受该字段，历史异常值前端不丢但保存仍由后端校验拒绝，不静默丢失。
- **F32**：`funds-write.ts invalidateFundsCaches` 资金写成功后统一失效 user-ledger、用户列表/树、reports、bills 等既有键；管理员新建带初始余额、充值、调账、批量充值、退款及显式“核对并关闭”、快速开始自助充值均接线；失败不误失效。
- **F33**：日志模型不一致只豁免大小写/渠道最后路径段/有边界的日期快照或 internal 后缀；gpt-4→gpt-4o、deepseek-chat→deepseek-chat-v3、glm-4→glm-4.5 必报；GLOSSARY 词条同步。
- **F35**：E20 多密钥告警从已保存 targets 的 upstream_name 在当前 upstreams 按名解析并回退 known，不再依赖会话手工点选；忽略已关闭成员/关闭上游模型/关闭上游/已删密钥，成员移除、密钥减少、刷新正确清除。
- **F36**：统一 api-contract、operations/governance/config 注释与网关策略页注释：策略保存服务端自动一次下发并返回 applied；`config.apply` 仅用于失败重试/手动系统状态。运行行为未改；新增契约测试防漂移。

验证：定向 10 文件 140 passed；全量 vitest 1573 passed、typecheck/lint/UI233/语义50/依赖/spec196/术语/构建通过。未做真实浏览器/真实网关/FX 同步端到端；F13 为纯函数与源码接线回归，未挂载计时器组件。

## ADR-101 Playground 卸载落盘、存储降级警示、[DONE] 立即止读、思考标签与金额口径（历史前端 F10/F12/F24/F26/F29）

- 状态：已实施（2026-12-28，前端/聊天流；无真实浏览器验收）

- **F10**：新增 `session-persistence.ts` 纯控制器接管 350ms 去抖；卸载 cleanup 同步 flush 最新完整快照且不回调 setState，pagehide/visibility hidden 也 flush。在途回复落盘为停止态保留用户消息与已收正文；正常完成保最终全文与标题；写失败保持脏可重试。
- **F12**：`saveSessionState` 返回 SessionSaveResult（ok/quota/security/unavailable/unknown），区分 localStorage 获取/配额/隐私限制，不抛给页面也不吞成成功。新增 SessionSaveNotice 持续 warning Alert 说明“会话未能保存到本机，当前改动仅本页有效，刷新或关闭会丢失”，保留“重试保存”可用按钮，成功后清警示并提示恢复。
- **F24**：`send-turn.ts` 收到完整 `[DONE]` 立即 break 并关闭异步读取链，生产 transport 的 finally 执行 reader.cancel，不再等 EOF 或 idle 超时；保留正文/思考/finish_reason/上游 usage 为成功。正常 EOF 无 `[DONE]` 仍按 ADR-097 判截断错误；网络异常/取消不退化。
- **F26**：`thinking.ts` 单一标签表支持 think/thinking/reasoning（ASCII/全角、大小写不敏感），流式半标签前缀同源缓冲，闭合按已识别开标签同名匹配；多段/未闭合/普通近似文本不误吞，思考归 reasoning 不泄漏正文。
- **F29**：Playground 账本成本/花费按实际 usage.currency 用 `fmtMoneyExact`（CNY/USD/未知小写归一，最多6位去尾零，真实零与整分/大额千分位正确），不再固定 USD/两位舍入；旧 costUsd 仅作历史估算显示并明确“成本估算（按 USD 假设）”，不清“未对账/估算”徽章，不冒充真实账本，也不由花费派生成本。缺 currency 的历史账本走统一格式兜底。

验证：红证 6 测试文件失败、已执行 8 failed/31 passed；定向 13 文件 120 passed；lead 全量 vitest 187 文件/1573 passed、typecheck/lint/UI233/语义50/依赖/术语/构建通过。未做真实浏览器、真实配额注入、切页/网络保活端到端；证据为 fake timers 控制器、真实 saveSessionState 内存替身、异步 transport 取消探针、纯解析与 React SSR。

## ADR-102 封顶分页不夹深页、全局搜索翻全量、组合框竞态与日志滚动窗（历史前端 F20/F21/F22/F30）

- 状态：已实施（2026-12-28，前端分页/搜索/日志；无真实浏览器验收）

- **F20**：新增 `lib/pagination.ts` 纯函数与分页组件 `hasMore`；total_capped 时 total 仅为下界，以 next_offset=null 判末页，允许第 201+ 页、不按估算分母夹回，末页未知时禁用“末页”并给可见说明/title/aria-describedby；DataTable 与 table-server 区分精确末页/有更多；logs、audits、auth-failures、ledger 透传 totalCapped/hasMore，只有精确 total 时才回夹。api-contract §0.3 补契约。
- **F21**：新增 `lib/palette-search.ts collectPalettePages`；全局搜索六类资源使用 next_offset 循环翻页（每类 pageSize=200、上限1000），传播 AbortSignal 并支持取消；空词只取预览并标未全量，关键词可搜到后续页；触及上限/异常游标标 limited 并如实提示，不再把首屏截断当无匹配；保留权限/键盘/预览、失败重试与 queryKey 前缀失效。未改后端 q，因多资源 q 字段不支持既有全部本地过滤维度。
- **F22**：新增 `lib/async-option-search.ts` 状态机，AsyncCombobox 经 useSyncExternalStore 订阅；换词/关闭/卸载递增序号、清 debounce、abort 在途并清 loading/loadingMore/error/nextOffset；仅最新序号可改数据；旧 loadMore 晚到不污染新查询，可继续分页；loadMore 失败清 loadingMore 留选项/游标并可重试。
- **F30**：`logs/query.ts planLogRefresh` 保留相对滚动窗语义，刷新按钮/拉取成功回调/错误重试统一重算 now 锚点产生新时间窗，不新增轮询、不跳用户滚动；自定义绝对区间保持固定，当前范围标签随重算更新。

验证：目标 13 文件 121 passed；lead 全量 vitest 187 文件/1573 passed、typecheck/lint/UI233/语义50/flow-search/依赖/route/术语/spec196/构建通过。lead 修正 F20 在 api-contract 新增的破折号越界为分号后术语门禁 PASS。未真实浏览器手测键盘、滚动或后端真实封顶页。

## ADR-103 看板费用趋势分离口径与均价币种一致（历史前端 F27/F28）

- 状态：已实施（2026-12-28，看板展示；无真实浏览器图表 hover 验收）

- **F27**：抽出共用 `dashboard/series-tooltip.ts`，费用趋势不再对成本与花费两条独立口径求和或显示不存在的“合计”；固定分别列“花费（向用户计费）”与“成本（上游成本）”，沿用报表 currency 格式；真实零/缺值显示 `-`，真实负值保留。词元/请求成员堆叠合计仍保留。毛利仅在花费与成本均真实存在且有限时派生，零/缺账不伪造成本/毛利/利润率，真实负毛利保留。
- **F28**：看板费用卡均价提示不再硬编码“元/百万词元”；以 charge_micro/totalTokens×1e6 经统一 `fmtMoneyAvg(avgMicro, currency)` 使用本报表 currency，与主值符号/小数/千分位同源；CNY/USD/未知小写代码一致，不二次换汇；零均额与无词元缺值分别正确。前端不改后端换汇策略。

验证：dashboard 及 format 11 文件 109 passed（其中 tooltip 9、均价卡扩展6、报表映射1）；lead 全量 vitest 187 文件/1573 passed、typecheck/lint/UI233/语义50/依赖/术语/构建通过。未真实浏览器 ECharts hover/截图；均值为纯工具 HTML 与 React SSR 证据。


## ADR-104 用户与可用性规则创建补全必填审计操作者，关闭默认空 actor 残留

- 状态：已实施（2026-12-28，后端/契约/回归测试）。

**背景**：ADR-094 将上游、模型与公开模型的审计 actor 收紧为非空必填，并如实记录用户创建与可用性规则创建两项仍保留默认空串。全仓复查确认它们是剩余仅有的两个默认空 actor 且会写审计的服务入口，不能留给调用方静默归属空操作者。

**决策**：`crud.create_user` 与 `crud.create_availability_rule` 的 `actor` 改为必填关键字参数（无默认值），并在函数首行任何校验、密码/金额处理、数据库写入与审计之前调用 `audit.require_actor`；空串/纯空白/非字符串抛 `ValueError`，不消耗写入、不新增审计。HTTP 用户创建已显式传 `principal.username`；seed_demo 等系统入口继续显式系统 actor，现有业务与审计 action/entity 形状不变。`auto_public.ensure_*` 不调用审计，其未使用 actor 透传不纳入本条。

**验证**：扩展 `test_upstream_admin_audit_actor.py` 的必填关键字签名清单两项，新增台账前后 User/AvailabilityRule/AuditLog 行数不变与显式 actor 双审计成功用例；定向新文件 22 passed。首次执行发现测试夹具使用不存在的 model_target 被正常业务校验拒绝，改为显式创建 upstream 目标后通过，生产守卫在该次失败中已正确优先生效。相关用户、余额、seed 回归同轮 63 passed。契约与 GLOSSARY §14 同步登记；lead 可复跑 gen_ts/术语/定向测试确认门禁。

**门禁维护**：`web/tests/spec_consistency.mjs` 两条编号范围断言原先把须补零到三位的 ADR 序号写成 `ADR-0` + `padStart(2)`，在条数达三位数时错误要求 `ADR-0104`；本轮改为统一 `ADR-` + `padStart(3)`，并保留“头行范围与真实 `## ADR-` 条数一致”及 README/DELIVERY 同查，未放宽断言。


## ADR-105 A01 终局：移除专用退款能力，余额修正统一走受 billing:credit 管控的通用调账

- 状态：已实施（2026-12-28，后端/生成契约/前端/回归）。用户最终裁定：不需要专门的退款逻辑，商户或管理员自己调整余额即可，控制好调整逻辑的权限；也不用专门的日志，沿用和余额变化（增删）一样的通用日志逻辑。本条取代 ADR-070 中“退款作为独立受控动作”的路线以及 ADR-092 的专用退款弹窗/键接线；通用资金幂等、不确定锁、正负调整与缓存失效仍有效。旧 ADR 原文保留为历史，不再代表现行退款能力。

**后端**：
- 删除 `POST /api/v1/users/{user_id}/balance/refund` 与 `refund_balance` handler、`RefundCreate` schema、`balances.record_refund`；`LEDGER_KINDS=("charge","topup","adjust")` 只约束新写入，`LEGACY_LEDGER_KINDS=("refund",)` 仅用于历史行/筛选识别。`_apply_delta(kind="refund")` 也被拒绝，不再产生新的退款流水或 `balance-refund` 下发 reason。
- `record_adjust` 是唯一人工余额修正：正负 `delta_micro` 同一接口、同一权限 `billing:credit`、同一 Idempotency-Key 去重与 save_and_apply 失败回滚；账本沿用通用追加行 `kind=adjust`、`created_by`、`note` 与余额链，不新增专用退款审计动作/日志表/上限/原扣费锚定。充值、调账、批量充值、带余额建号仍全部要求 `billing:credit`；无权限 403，越权/不可见 404/403，零调整拒绝。
- 历史 `ledger_entries.kind="refund"` 与既有 `balance.refund` 幂等记录只读保留，不迁移、不改写、不删除；流水查询仍可读旧记录。未知 `/api/**` 路径不再被 SPA GET 兜底误报 405，退役接口返回 404，而已知 API 路径用错方法仍为 405。

**前端**：
- 删除 `RefundDialog`、退款轮次/入口/按钮/弹窗、`submitRefund`/`RefundWriteInput`/`refund` 操作类型、`UsersOperations.refund`、适配器退款分支及专用文案。用户列表只保留通用“调整余额”（以及原有充值/批量充值）；正负金额对称，负数沿用既有确认框，非法/零金额禁用并给可见原因。
- 通用调账入口与提交同时校验 `billing:credit`，保留稳定幂等键、三类不确定结果锁与刷新核对、成功后账本/用户/报表缓存失效；新调整一律 `adjust`。历史 `refund` 行以“历史退款（只读）”展示，无任何重建写入口。
- 金额方向仅由前端表达（用户后续确认，无需后端接口）：`lib/balance-direction.ts` 统一映射并经 `semantic-tone` 取色；账本“变动”列与调账弹窗实时预览中，`delta>0` 为成功绿 `text-success-text` + `TrendingUp` +“增加余额”，`delta<0` 为危险红 `text-danger-text` + `TrendingDown` +“扣减余额”，零为中性 `Minus`；保留金额正负号与文字标签，不只靠颜色区分。DESIGN §13 已登记；新增纯函数与 SSR 断言，前端全量 189 文件/1577 tests、UI234/234、typecheck/lint/术语/契约/构建通过。未做真实浏览器目视验收。
- 生成契约删除退款类型/操作（后端/生成：112 路径、144 操作）；现行 api-contract、billing 契约、DATA-MODEL、GLOSSARY 同步为退役与通用调账口径。

**门禁维护**：`api/tests/endpoint_inventory.py` 现识别 `authFetch` 字面量请求（登录/退出/bootstrap 是界面真实调用，不再误报未使用）；OIDC 登录入口与回调是浏览器顶层跳转/IdP redirect_uri，不是请求层 XHR，加入白名单并写明消费方与理由；自证仍通过。未放宽路径比对或 allowlist 无原因检查。

**验证**：后端新增 `test_balance_adjust_authority.py` 7条（旧代码 2 failed/5 passed → 7 passed），覆盖退役路由/类型/服务不存在且零写入、两名管理员正负调账、仅持其他权限无 billing:credit 全部 403、不可见/未知目标、幂等重放/换参 409/apply 失败全回滚、历史 refund 只读；受影响资金/幂等/契约批 72 passed/1 skipped（PostgreSQL 行锁用例既有跳过）；lead 合并后端 50 passed。Endpoint 静态闸 exit0：后端144操作/界面调用133/白名单11且每条有理由，负控通过；unit 11 passed。Lead 前端全量 vitest 188文件/1576 passed、tsc、lint 0error、UI foundation 234/234、semantic 50/50、dependency/route/list-contract/terminology/spec196/gen_ts --check/diff --check 全过；生产构建 exit0（raw 2227.1KB/gzip716.8KB/brotli609.7KB）。未做真实浏览器/真实资金账本联调；后端测试为临时 SQLite，PostgreSQL 并发与真实网关回滚仍属部署级验收。

## ADR-106 用户自定义提示词注入：任意命名、单角色追加、先改写后注入、成对宿主观测块

- 状态：已实施（2026-12-28，取代 ADR-068 的固定档位/固定标记/同槽互斥部分；仅 chat 端点与模型级挂载仍沿用 ADR-068 的已验证边界）。
- 决策者：产品维护者逐轮确认（任意命名、单角色、先请求体改写后注入、独立表格页签、启用按钮与批量勾选分离、4位小写hex ID、A 成对标记、消息尾部整体去空白后追加双换行、有 content 就加没 content 不管）。

**背景**：原 lite/full/ultra 固定档位和固定 `SLIPSTREAM-PROMPT-GUARD` 不能由用户按场景命名和增删改查，只能覆盖三段预置文本且注入与请求体改写互斥。维护者要求把提示词注入改成用户自管的多条提醒：每条自取名称、正文自编、目标角色单选，可同时启用多条；先完成用户请求体改写，再按启用顺序追加到最终 messages 中首条目标角色消息的 content 尾部（原 system/developer/user/assistant 均可被明确选中改写，其他消息绝不动）。

**决策**：

1. 配置只存既有策略文档 `prompt_injection.items`，不新增表/端点。每项字段 `id`（4位小写十六进制，创建时前端随机生成并保证当前列表不重复、不可变）、`name`（用户任意命名，改名不换 id）、`role`（system/developer/user/assistant 恰好一个）、`text`（用户正文）、`enabled`（bool，默认开启）。列表顺序即同角色追加顺序。空列表或全部关闭不注入。无任何内置档位、固定名称、默认正文或旧预设迁移。
2. 保存边界：名称/正文去首尾空白（含 Unicode 空白），去后空串拒绝；名称≤120字符；正文不得含保留标记前缀 `SLIPSTREAM-REMINDER`；id 合法且列表内唯一；角色/额外字段严格校验。旧 `gear/overrides` 存储不参与渲染，读归一为 `{"items":[]}`。前端生成 id 用加密随机数，与现有项碰撞重抽。
3. 界面：网关策略下独立“提示词注入”页签，以表格管理。首列 checkbox 只用于批量选择（批量启用、批量关闭、批量删除）；操作列每行独立“启用/关闭”按键、编辑和删除；支持上移/下移顺序。新增/编辑只允许单选一个目标角色。随页级策略 bundle 原子保存/回滚/下发，不再埋入流量策略表单。
4. 执行顺序：只对入站 `/v1/chat/completions`、所有模型/上游一致，不限 provider；不再与请求体改写（全局规则、上游模型级结构化规则、原始 CEL 直通）互斥。必须先在最终请求体上完成用户改写，再执行提示词注入；改写结果缺失/不是合法 messages 时注入原样放行。其他协议端点保持不注入/原样透传，避开 pin 住的 agentgateway 1.8 原生 Gemini 路径对 request.body 求值的 503 边界。
5. 注入算法：角色各自独立。每条启用注入只作用于最终 messages 中索引最小的该角色消息；目标角色不存在，或该首条消息没有可用 content，则该角色所有启用注入跳过；绝不新建消息，也绝不退而改后面同角色消息。不改 tool_calls/tool_call_id 等其他字段。字符串 content：先整体清除尾部空白（空格、Tab、CR、LF、Unicode 空白），再追加固定两换行 `\n\n` 后接当前角色所有启用块（块按配置顺序，块间单换行）。数组 content（多模态 parts）：原有 parts 原样不动，在数组末尾追加一个新的文本 part 承载块；null/缺失/其他类型视为没有 content，不改。
6. 块格式采用 A（每块自包含、成对同名 ID），内部 ID 直接作为标记内容：
   `<!-- SLIPSTREAM-REMINDER:a3f9 -->\n正文\n<!-- /SLIPSTREAM-REMINDER:a3f9 -->`。
   每个被处理的消息先移除本命名空间的旧托管块再按当前启用项重建（字符串清除块及其历史尾部分隔后重新 rstrip；多模态只重建纯托管文本 part），保证重试幂等、改正文不叠旧版、停用/删除/改角色后旧托管块不残留，原文非托管字节保留。块是普通消息文本，会随请求发给模型并计 token。
7. 无效数据/配置错误在 API 校验阶段拒绝并给出字段路径；运营配置的纯净由后端权威校验兜底，前端只做即时报错体验。审计、账本、日志口径不变（上游真实收到的 token 照常计量）。

**理由**：用户需要按业务场景自由组织与多选提醒，不固定在三个名称；按角色取首条并追加后置正文可在不改变消息条数/角色结构前提下精确控制作用位置；互斥改串联让已有请求体改写与提醒共存；成对块与保留命名空间让幂等更新可解析且不会因用户改名/改文案失效；保存时 trim 与追加前 rstrip 补固定两换行最简且不叠空行。

**后果与边界**：这是一次破坏性契约改造：旧 gear/overrides 请求被 schema 拒绝，旧存储不再渲染，前端旧档位 UI/互斥校验删除；相关旧测试改为新契约，新增 ADR 取代段落。未做正则、HTTP Header 条件、多角色广播、非 chat 端点注入或跨请求持久化历史。真实网关/浏览器验收证据单列，不在决策里冒充已验证。


## ADR-107 旧裸 MCP 通道退场与策略批次收缩（ticket 02）

- 状态：已实施（2026-12-29，取代 ticket 01/11 中“MCP 作为第三份策略文档、由 `mcp:manage` 管理旧入口、可进入 GatewayIR 与基座网关渲染配置”的部分；权限键 `mcp:manage`/`mcp:use` 的注册、默认授予与迁移 0018 保留给后续受管目录）。

**背景**：旧 `/api/v1/mcp-servers` 允许管理员把 stdio `cmd/args/env` 与远端 `host` 任意写入设置行，策略批次又把它和流量策略/护栏一起保存、回显和渲染成基座网关顶层 `mcp:` 配置。这条“裸定义直通基座网关”的通道与受管 MCP 目录方向冲突：它把高敏感执行配置长期留在一个策略文档里，缺少独立的高危治理、隔离与生命周期；权限切片 ticket 01 只隔离了管理权，没有消除通道本身。

**决策**：

1. **旧接口显式退场**：`GET/PUT /api/v1/mcp-servers` 与 `POST /api/v1/mcp-servers/validate` 保留路由但 `include_in_schema=False`、不声明请求体模型；任何已登录角色（含 admin、policies:write、mcp:use、仅 mcp:manage）均返回 410，稳定错误码 `ENDPOINT_RETIRED`，message 明确“退场/不再接受”，不解析或回显 body、不写库、不审计、不下发。匿名仍由认证中间件返回 401。`mcp:manage`/`mcp:use` 不再控制旧入口，前端也不再暴露旧操作；它们是为后续受管目录保留的权限键，不代表当前存在可用的 MCP 管理/调用能力。
2. **策略批次只剩两份现行文档**：`PolicyBundleIn` 删除 `mcp` 字段并加前置校验：原始请求只要含 `mcp` 键（含 `null`、`{}`、空 servers，或与合法 policies/guardrails 混合）就整批 422 `VALIDATION_ERROR`（message 含“MCP”“退场”），不进入版本检查、校验、写入、审计或下发；响应键仅 `{policies, guardrails, applied}`。普通流量策略/护栏的版本 CAS、一次原子保存/下发/确认、失败回滚、草稿与版本留档行为不变。
3. **MCP 彻底移出策略/IR/适配器/渲染**：删除 `McpServerIn/McpConfig/PolicyBundleMcpIn/McpServerOut/McpConfigOut/McpServersOut` 与 `GatewayIR.mcp`、`McpSpec/McpTargetSpec/McpPolicySpec/MCPServerTransport/MCP_TRANSPORTS`、领域校验与 `mcp_spec_from_config/mcp_capabilities`；`build_policy_blocks` 只返回 policies/guardrails；`stored_policy_blocks`/`validate_configuration` 不再读 `mcp_json`。agentgateway 适配器与 fake 不再声明 `mcp.*` 能力，不校验/不渲染 `mcp:`，渲染头注释不再出现 MCP；`GET /api/v1/settings` 的 versions 只剩 `ops/policy/guardrail`，seed_demo 不再写入旧 MCP 样例。
4. **旧存储清为不可展示墓碑（Alembic 0019）**：升级遍历 settings 行；已含 `retired:true` 的墓碑保持原样（重复 upgrade 幂等并保留 `legacy_present`），否则把旧 `mcp_json` 替换为固定 canonical `{legacy_present:<bool>, port:null, retired:true, servers:[]}`，**不保留任何 cmd/args/env/host/name/port 等旧值**，只记录是否曾有旧数据；`mcp_version`、`policy_json`、`guardrail_json` 与其它列不动。ORM 保留 `mcp_json/mcp_version` 仅作惰性兼容列，不在运行时读写/API 暴露。downgrade 无法恢复被清除的旧值，只把墓碑重置为空文档 `{servers:[], port:null}`。
5. **回滚/差异/启动对账脱敏**：新增中性文本助手 `strip_top_level_section(content,"mcp")`，只删列首顶层旧 `mcp:` 段及旧渲染头注释，不动嵌套同名键，无该段时字节原样返回（幂等）。回滚重绑定认证后先剥离再 `make_artifact`，旧 MCP 段不重新下发或写进新 active；版本差异两侧归一化后都剥离再比较/计数，current 侧 hash 按脱敏文本计算，旧管理原文不再回显给 `config:read`；启动对账发现 active 行含旧段时，即使磁盘/标记与旧行一致也加入原因并 apply 脱敏产物，成功后回写该 active 行的 `artifact`/`artifact_hash`（保持 status/hash 一致），不改其它历史行。**不宣称全部历史 `config_revisions.artifact` 已脱敏重写**：旧历史行本身仍可能保留旧文本（迁移 0019 只清 settings 墓碑列），但新归档/回滚/启动 active/差异输出不含旧 MCP 配置。
6. **前端与文档同步**：删除整个旧 `mcp-tab.tsx`、它的草稿/脏计数/校验/保存/回执/查询失效/权限显隐与页面渲染；`BUNDLE_ZONE_ORDER` 只含 policies/guardrails，control-plane 的 governance 操作/HTTP 适配器不再有 `mcpServers/validateMcp/saveMcpServers`；`routes.ts` 与生成 routes.json 及生成 TS/OpenAPI 契约同步，旧 `?tab=mcp` 回落流量策略。设计系统/术语/交付/验收/数据模型/IR 与 SPI 契约记录本次退场；不把该功能删减冒充任何未关闭的 M 项整改。

**理由**：显式 410 + 不解析/不回显请求体比静默忽略或保留旧写入路径更可审计、更不易把敏感值继续带入日志/响应；把 MCP 从 IR/渲染类型中删除比只在保存入口忽略更可靠，旧存储即使损坏或残留也不可能阻塞校验或被渲染；墓碑化一次性清掉历史高敏执行配置，同时保留迁移是否发生过旧数据的最小事实供运维排查；回滚/对账/差异三处出口脱敏确保退役通道不会经旧归档重新生效或泄露。

**后果与边界**：这是一次有意的破坏性契约收缩：依赖旧 MCP 策略文档/接口/页签的调用方会得到 410/422/404 或直接失去入口；需要受管 MCP 的场景必须等后续票的独立目录、受批来源与运行面，本 ADR 不宣称任何 MCP 运行能力。真实历史归档未全面重写，旧归档原文仍以数据库访问权限为边界；只保证本 ADR 列出的运行出口与 active 对账。验证范围、红绿证据与未做真实浏览器/真实网关二进制/PostgreSQL 的未验证项单列在 ticket 02 报告，不在本决策里冒充已验证。

## ADR-108 受控 MCP 管理面与运行时目录端口（ticket 03）

- 状态：已实施（2026-12-29）。是 ADR-107 的后续切片：保留旧裸通道退场，同时新增独立、默认关闭的受管 MCP 目录/草稿管理面；不取代或放宽 ADR-107 的任何 410/422/隔离决定。

**背景**：ADR-107 移除了直接进入策略/网关的裸 MCP 定义，但管理员仍需要一个不执行、不接触秘密的入口来查看受控运行时批准的来源并准备服务草稿。直接复用 `GatewayIR` 或 `settings.mcp_json` 会把执行配置和秘密重新带回基座网关和版本回滚路径；直接在管理接口接收 `cmd/args/env` 会重犯旧风险。

**决策**：

1. **独立管理面，权限只 `mcp:manage`**：新增 `/api/v1/mcp/admin/sources`、`GET/POST /api/v1/mcp/admin/services`、`GET/PATCH /api/v1/mcp/admin/services/{id}`；匿名 401、缺权限 403。`mcp:use`、`policies:*`、`config:*`、`settings:*` 不获得读取/写入能力；旧 `/api/v1/mcp-servers` 三接口继续对所有已登录角色 410。管理面与网关治理/配置版本/旧设置墓碑完全隔离。
2. **运行时目录端口独立于数据面适配器**：`McpRuntimePort.source_catalog()` 归 `l03_adapters.spi`，领域值对象归 `l02_domain/mcp.py`；默认 `SLIPSTREAM_MCP_RUNTIME_ADAPTER=unconfigured` 能力关闭、目录为空、不启动本机程序；仅显式 `fake` 使用纯内存 `FakeMcpRuntime`（`simulated=true`）供测试/本地模拟；未知适配器 unavailable；异常安全降级且不泄原始错误。ticket 03 不交付真实运行时适配器。
3. **目录只观察不落库**：来源种类、发布者、摘要、保护级别、可用性与原因来自每次运行时观察，GET 草稿时投影；目录观察变化不推高草稿 `version`、不产生人工版本冲突。已批准但暂时不可用（availability=unavailable）的来源可保存停用草稿；撤销/未批准或运行时不可用时不能保存同来源，错误定位 `source_id`/`source_version` 并提示重选。
4. **草稿只保存来源引用和非敏感模板参数**：`mcp_services`（人工乐观锁 `version`、名称唯一、`desired_state` 固定 `disabled`）与只追加的 `mcp_service_versions` 快照（迁移 0020，downgrade 删两表）。`params` 仅允许来源 `param_schema` 声明的 string/integer/boolean/enum 键并按类型/范围校验；422 返回 `details.errors` 与 `details.field_errors`（`params.<key>`）；重名/版本冲突 409 沿用统一形状；创建/更新分别写审计 `mcp_service`/`mcp`/`create|update`，detail 只含结果、来源坐标、变更字段，不含参数值或秘密。
5. **秘密槽位仅声明，生命周期后置**：`secret_slots` 只展示 key/label/required/format/长度声明，无秘密输入/绑定/读取，也不存在启用、停用、删除、发现工具、消费授权或调用接口。ticket 04 应用独立加密绑定表引用 `service_id` + 版本 + `slot.key`，不得把明文写入本表或快照；ticket 05/06 分别实现生命周期与 `mcp:use` 消费面；详见 `docs/contracts/mcp-runtime-port.md`。
6. **前端独立页面**：`/mcp-services`（标题 MCP 服务，系统组导航项，仅 `mcp:manage`）用原语呈现运行时状态、四态、已批准来源与停用草稿；登记/编辑表单只编辑名称/说明/来源/模板参数，字段错误内联保留输入、409 用 ConflictNotice 保留输入并可显式加载最新；不渲染秘密输入或启用/删除/受众操作。旧 `/gateway-policies` MCP 页签保持退场；导航/路由清单同步生成 19 条路由、12 个管理员导航项。

**理由**：把“能否看到/登记什么”与“能否执行/接触秘密”分层，先以默认关闭的只读目录与停用草稿建立可验证、无副作用的治理起点；运行时观察与人工草稿版本分离避免运行时抖动造成管理员保存冲突；严格来源模板与 422 field_errors 避免自由执行参数和秘密进入管理面。

**后果与边界**：管理员目前只能登记/编辑停用草稿，不能启用或调用；未配置运行时或配置未知适配器时页面明确显示禁用原因，不能登记新草稿但可列出已有停用草稿。迁移 0020 是新增两表而非改写旧墓碑；旧历史配置归档不被本 ADR 重写或恢复。已验证的是后端 49 项新测试、相邻门禁与前端单测/SSR/类型/静态门禁，真实浏览器交互、axe、真实受控运行时与生产授权链未验证；不得把本 ADR 当成 ticket 04+ 能力已存在或全站合规宣告。

**修订注记（2026-12-30）**：用户明确要求「MCP 服务应该在导航栏的配置项里面」。`/mcp-services` 的侧栏归属已由系统组移至配置组（组内位于上游渠道、模型管理之后）；仅调整导航分组，权限仍仅 `mcp:manage`，路由、页面与后端不变。现行导航清单以 `web/src/routes.ts` 与 `docs/GLOSSARY.md` §8 为准。

## ADR-109 受管 MCP 只写加密秘密绑定与内部解析边界（ticket 04）

- 状态：已实施（2026-12-29）。是 ADR-108 的后续切片：保留停用草稿与 `mcp:manage` 独立管理面，新增按模板声明槽位设置、替换、撤销只写秘密绑定的能力；不宣称启用、注入、回收或 `mcp:use` 消费已实现。

**背景**：受管 MCP 需要保存访问外部服务的凭据，但管理面、审计、日志、草稿版本和网关配置都不应读取或回滚明文。仅做可逆加密并允许管理页读取仍会把明文暴露给浏览器与运维排障；把秘密塞进草稿参数或版本快照会污染普通 PATCH、差异与降级路径。ticket 05 生命周期需要一个受控、失败关闭的解析边界，但不能提前给管理 API 开放解密。

**决策**：

1. **独立存储与权限**：新增 `mcp_secret_bindings`（迁移 `0021`，revision `0021` down `0020`），按 `(service_id, service_version, slot_key)` 唯一，复合外键指向 `mcp_service_versions(service_id, version)` 并 `ON DELETE CASCADE`，另有 `service_id` 索引。只保存认证密文、密钥算法版本、每槽位独立绑定版本、完整不可逆版本标识、来源坐标、操作者/时间与可空撤销时间；没有明文、可逆掩码、前缀提示、命令或环境变量列。唯一新写路由为 `PUT /api/v1/mcp/admin/services/{id}/secret-bindings`，仅 `mcp:manage`；不新增 GET、读取明文、解密或回显路由。草稿的所有现有管理响应新增脱敏 `secret_bindings[]`，只列当前快照有效行的 `slot_key/binding_version/version_id/updated_at_ms`。
2. **域隔离认证加密与不可逆版本标签**：明文仅以 AES-256-GCM 加密落库，密钥材料为 `settings.secret_key + ":mcp-secret-binding:v1"`，与连接密钥、OIDC（`oidc:v1`）等域分离；AAD 是规范 JSON（`ensure_ascii=False`、紧凑分隔符）的不可变上下文：用途标签、加密版本、绑定 `id`、绑定 `version`、`service_id`、`slot_key`、`source_id`、`source_version`、`version_id`。不把可变 `service_version` 指针、时间或明文放入 AAD。版本标识为 `v1_` 加 64 位十六进制 HMAC-SHA256，密钥由主密钥与独立标签 `mcp-secret-version-id:v1` 派生，消息覆盖用途、算法版本、绑定 id/版本、服务、槽位、来源坐标与明文；因此每次替换即使明文相同也产生新版本与新标签，不同槽位/服务不同。读取/内部解析先按域隔离与 AAD 解密，再用 `hmac.compare_digest` 重算并比较完整标签；任一步失败统一失败关闭为不含原值/密文/底层异常的 `CRYPTO_FAILED`。未改动现有 `AesGcmBox` 调用方语义，只新增可选 AAD 参数。
3. **显式写操作、校验先于写入、两个乐观锁**：请求为 `{version, changes:[{slot_key, action:"set"|"replace"|"revoke", value?, expected_binding_version?}]}`，顶层与变更对象 `extra=forbid`，`version` 与 `expected_binding_version` 必须严格正整数（布尔拒绝）。`set` 仅未设置槽位且不带期望版本；`replace` 必须带当前绑定版本与非空新值；`revoke` 必须带当前绑定版本且不接受值。值不进 Pydantic 约束消息，服务层校验：字符串、非空且非纯空白、模板/全局最大长度上限 4096、`token` 类格式仅可见 ASCII 非空白、其它文本拒绝 NUL 与控制字符；错误只含安全原因，不回显输入。设/替要求运行时当前批准来源仍精确匹配草稿且模板声明该槽位；纯撤销在运行时未配置/不可用或模板暂不可观测时仍可工作。所有校验在任何写库前完成；随后在事务内对草稿行做条件空更新以取得行锁，条件包含草稿 `version`，若已被其它保存推进则 409；秘密写入不推进草稿版本、不更新草稿时间。锁后重读当前快照全部绑定行（含墓碑），逐个检查状态与绑定版本，任一冲突整批不生效并 409，`details` 含 `entity:"MCP 服务秘密绑定"`、服务 id、槽位、`reason`（`already_set|not_set|version_mismatch|stale_binding`）、`your_version`、`latest_binding_version`、`updated_at_ms`。全部通过后同一时间戳应用并一次提交。未知槽位字段错误用索引定位，不把任意输入键名拼进错误字段。
4. **撤销墓碑与不复用版本**：撤销清空 `ciphertext/version_id`、写 `revoked_at_ms` 与操作者/时间，保留最后有效 `version` 作为下限。重新设置复用该行、清除撤销标记、版本变为旧下限加一，使旧版本换/撤无法命中新凭据；墓碑不保留旧密文或旧标签。删除服务经外键级联清理绑定（含墓碑）。
5. **快照携带与来源切换失败关闭**：草稿 PATCH 仅在 `source_id` 与 `source_version` 同时不变时，把全部绑定行（含墓碑）的 `service_version` 指向新快照；不改绑定版本、标签、密文、时间或首次设置者，因此改名、说明或非敏感参数编辑不丢凭据。来源或来源版本变化不携带：新当前快照没有绑定，旧行仍附着旧快照但不会被当前服务读取或解析；必要撤销应在切换前显式完成，切换后旧凭据不再用于该服务。
6. **审计、响应与日志无秘密**：成功设置/替换/撤销分别写 `entity_type="mcp_service"`、分类 `mcp`、动作 `set_secret|replace_secret|revoke_secret`（中文显示「设置服务秘密」「替换服务秘密」「撤销服务秘密」）；detail 恰为 `result/slot_key/operation/binding_version/version_id/updated_at_ms`，撤销记录被撤销的原版本与原标签。沿用审计只记成功事实的约定，校验失败/版本冲突不新增审计。响应、审计、应用日志与异常均不含明文、密文或可逆提示。
7. **仅面向 ticket 05 的内部解析边界**：`l05_service.mcp_secrets.resolve_service_secrets(session, service_id=<目标服务>, approved_source=<当前批准的 McpApprovedSource>, master_key=None)` 只按目标服务当前草稿快照与当前来源坐标校验，再只解密该批准来源 `secret_slots` 声明且有效、来源坐标匹配的绑定；未声明槽位不返回，无绑定返回 `{}`，服务不存在/来源不匹配/解密或标签验证失败关闭。没有任何路由或前端方法暴露它。ticket 05 在启用/准备前必须自行校验草稿状态与必需槽位齐全并调用此边界；它不得读取数据库密文、放宽来源匹配或把值写入回执。本票不实现启用、回收、注入、真实运行时适配器或 `mcp:use`。
8. **管理页只写交互**：`/mcp-services` 草稿卡片新增 `McpSecretPanel`（`Field`、`FieldLabel`、`FieldDescription`、`FieldError`、`PasswordInput`、`StatusBadge`、`Button`、`Alert`、`ConfirmDialog` 原语，无裸控件）。按模板声明顺序展示槽位与「未设置/已设置」、绑定版本、完整不可逆版本标识与时间；密码框始终由本地临时输入控制，初值空且从不回填旧值/标签，空白不提交设置或替换；替换与撤销都需独立显式动作与确认，分别携带当前绑定版本和草稿版本。409/422 保留管理员已输入的新值、显示安全错误与字段定位，并提供重新加载；模板暂不可观测或未声明但已存的绑定仍可撤销、不可替换，不提供任意槽位或环境变量新增。草稿编辑表单只说明槽位声明，秘密只在保存后的服务卡片单独绑定。

**理由**：用认证加密加行上下文 AAD 与完整强度不可逆标签，把数据库读泄漏、密文移植、篡改和旧版本重放的风险降到可检测、可失败关闭；独立表与写入路由让普通草稿保存、版本归档、回滚和网关渲染永远接触不到密文；显式动作、双版本与行锁避免空白误清空、静默覆盖和并发丢更新；墓碑与来源切换规则让“删除/切换后旧凭据不能复活”成为可验证不变量。

**后果与边界**：管理员可在停用草稿上准备或轮换凭据，但仍不能启用、注入或调用；丢失/轮换主密钥后旧密文不可恢复，只能显式替换，撤销仍可离线完成。旧快照上未携带的绑定行当时继续保留直至服务删除，属于有意失败关闭的休眠数据；如需清除应先撤销再换来源。验证锚点为后端迁移/秘密绑定集成测试、相邻 MCP 回归、审计与模式门禁，以及前端纯函数/真实 SSR、类型、lint 与静态门禁；未运行真实 PostgreSQL、真实受控运行时、真实浏览器点击、axe 或键盘四数据量验收，ticket 05/06+ 的启用、注入、回收与消费仍须独立实现和验证。详细报告见 `.scratch/mcp-admin-managed-access/reports/04.md`。

**后续产品决定补记（2026-12-30 / 独立最终评审 AD-02；同日后补架构复核收口）**：原“旧行保留休眠”政策已被用户明确裁定取代：来源坐标任一方变化时，在同一草稿 PATCH 事务按 `service_id` 将**该服务所有快照**中全部仍有效绑定立即墓碑撤销（不局限 `previous_version`；包括被跳过旧快照上仍有效的历史孤儿，即使当前快照为空）。逐行清空密文与 `version_id`、保留原快照/槽位/来源/版本下限元数据、写 `revoke_secret` 审计 `reason=source_changed` 并带原 `service_version/source_id/source_version`；实际撤销至少一行时整批 `binding_revision` 只加一。切回旧来源不恢复旧值，必须重新输入。对升级前已形成的存量有效孤儿，迁移 `0024`（同 revision 扩展）在加命名 CHECK 前一次性清理所有 `revoked_at_ms IS NULL AND service_version <> mcp_services.version` 的行：清空密文/标签、保留原元数据、`updated_by=system:migration:0024`、系统迁移毫秒时刻、逐行写 `reason=legacy_orphan_cleanup`/`migration=0024_mcp_integrity_checks` 系统 `revoke_secret` 审计，每受影响服务 `binding_revision` 只加一；当前快照有效行与既有墓碑不改，降级不恢复已擦除秘密或删审计。现行契约以 `docs/contracts/mcp-secret-bindings.md` 第 6–7 节与 `docs/DATA-MODEL.md` 为准；上述原决策文字保留为历史背景。

## ADR-110 受管 MCP 生命周期、观察边界与确认式清理（ticket 05）

- 状态：已实施（2026-12-29；2026-12-30 修复独立复核阻塞项）。是 ADR-108/109 的后续切片：保留 `mcp:manage` 独立管理面、默认停用草稿与只写秘密绑定，新增管理员启停、清理、删除、受控实例准备/回收/只读观察。默认仍是未配置或显式纯内存假运行时；不交付真实运行时、不提供工具调用，也不授权 `mcp:use`。

**背景**：仅在草稿上保存参数和凭据不能证明服务可运行；管理员需要显式启用与停用，但若把“已启用”当成授权、把运行时口头回执当成清理、或在界面直接声称就绪，就会在来源撤销、实例更新、观察过期、清理未确认或秘密缺失时继续暴露陈旧能力。恢复旧策略批次或把运行时细节塞入 `settings.mcp_json` 会重新污染基座网关配置与版本回滚路径，因此必须建立独立、失败关闭、可审计的生命周期状态机。

**决策**：

1. **端口扩为受控实例生命周期**：`McpRuntimePort` 增加 `ensure_instance(spec)`、`recycle_instance(service_id, *, ownership_token="", expected_instance_id="")`、`observe_service(service_id)`（代际栅栏见下方第二次修复增补），与只读 `source_catalog()` 同属独立端口，不属于 `DataPlaneAdapter`，不进入 `GatewayIR`、策略、配置修订或网关配置。默认未配置/未知适配器拒绝准备、报告不可用、带令牌回收仍不确认；仅显式 `SLIPSTREAM_MCP_RUNTIME_ADAPTER=fake` 提供纯内存、按服务/代际隔离、可注入时钟/故障且保留退役代际的 `FakeMcpRuntime`。
2. **期望、清理与观察分离**：`mcp_services` 新增 `cleanup_state`（`none|pending_recycle|pending_delete`）与 `runtime_instance_ref`（迁移 0022，down 0021）。`desired_state` 仍只表达管理员意图；`effective_state`、`usable` 与 `observation` 是读取时按持久状态、当前批准来源和新鲜运行时报告计算的投影，观察不落库、不推进版本、不构成授权。只有期望启用、清理为 `none`、来源可用、观察为有效 `ready`、配置修订等于当前 `version` 且工具与指纹通过校验时，`usable` 与工具/指纹才为真/非空；过期、离线、更新中、来源失效或无效报告一律失败关闭。
3. **每次持久生命周期变更都推进版本并携带绑定**：启用成功、停用阶段一/二、清理确认与删除请求通过 `claim_version` 原子推进 `mcp_services.version`、追加 `mcp_service_versions` 快照并调用 `carry_forward_bindings`；版本冲突不写状态或审计。内部解析器仍只读当前快照，避免生命周期变更让有效绑定失联。
4. **启用是准备加新鲜就绪核验**：版本、状态、来源批准/可用、模板参数与必需秘密槽位在调用运行时前校验；仅生命周期内部按目标服务与当前批准来源调用 `mcp_secrets.resolve_service_secrets`，失败关闭且不回显原值/异常。以目标版本准备隔离实例，等待运行时接受回执并重新观察；必须 `accepted=True`、实例标识匹配、报告新鲜 `ready` 且来源仍批准可用才提交 `enabled`，否则保持停用。失败时尝试回收；运行时未确认零活动实例则持久为 `disabled_pending_cleanup` 并阻止重新启用，不能以“应该已清理”推进。
5. **停用立即持久生效，清理只认回执**：停用先提交 `disabled` 与 `pending_recycle`（版本加一），读取与后续操作立刻视为停用，再尝试回收；确认零活动实例才再推进版本清为 `none` 并清空实例引用，否则保持待清理并记 `cleanup_complete=false`。清理端点只对 `pending_recycle` 重试回收，未确认返回 409 且不声称完成；未确认回收的失败启用同样转待清理。回收异常/伪造回执/服务不匹配均不确认。
6. **删除先停用、先撤销、后物理移除**：仍启用时 `delete_service` 返回 409 `must_disable_first`。已停用则先持久 `pending_delete`、推进版本并立即撤销全部有效绑定（清空密文与版本标识、各写 `revoke_secret` 审计），再请求回收；只有确认零活动实例才写成功审计并显式删除绑定/快照/主记录。未确认返回 `deleted=false` 并保留待删除投影（绑定列表为空、不可用、工具隐藏）；重复删除重试回收，已删除重复调用幂等返回 `already_deleted=true`。
7. **工具与指纹是不可信元数据边界**：最多 64 个工具、名称/说明/JSON 对象 schema 有长度与字符集上限；任何非法项或指纹不匹配整份报告作废为 `invalid`。指纹为规范 JSON 的 `sha256:` 完整摘要，仅作完整性标签而非授权。运行时文本清除控制/双向字符、限长、脱敏已知秘密，不回显原始异常。管理 UI 只在 `usable` 时展示工具/指纹并全部按纯文本转义，禁用陈旧/未就绪状态的旧工具展示。
8. **管理 API、锁与审计**：10 个 `/api/v1/mcp/admin/*` 端点全部仅 `mcp:manage`；新增四个生命周期端点请求体仅严格正整数 `version`。草稿编辑与秘密写路由在已启用或 `pending_delete` 时返回 409；生命周期动作记 `enable_service/disable_service/cleanup_service/delete_service` 中文审计，带安全原因码、`cleanup_complete`、版本与实例/工具数量等非敏感事实，不记录秘密、密文、参数值或原始异常。管理页新增 `McpLifecyclePanel`/纯函数 helpers 与显式 `ConfirmDialog`，展示真实有效状态、待清理重试、错误与重新加载，不提供调用/受众/终端消费方目录入口。

**理由**：将“管理员意图”“持久清理门”“实时观察”分成三个可验证事实，避免界面或运行时报告把停用/过期/来源失效的服务误当可用；先提交停用与待删除、先撤凭据再等待回收，使崩溃或运行时失联时仍保持失败关闭且可幂等重试；独立端口与表列避免生命周期重新进入网关配置或把秘密扩散到管理面。

**后果与边界**：管理员可在管理页显式启用、停用、重试清理与删除受管服务，模拟运行时下可观察真实假实例回执/工具/指纹；默认部署仍不能运行任何服务，真实运行时、真实秘密注入与工具调用不在本票。`mcp:use` 消费授权、受众/角色目录与调用仍由 ticket 06+ 独立实现；本票只提供精确的“服务侧就绪”谓词与失败关闭保证。验证锚点为端口契约、迁移 0022、生命周期集成测试、前端纯函数/真实 SSR 与静态门禁；未运行真实 PostgreSQL 并发、真实运行时/容器/代理、真实浏览器点击/键盘/axe 与四数据量验收。详细报告见 `.scratch/mcp-admin-managed-access/reports/05.md`。

**2026-12-30 修复增补（不改变上述范围）**：

1. **绑定写入栅栏**：`mcp_services.binding_revision` 每次秘密 set/replace/revoke 递增；启用解析前捕获栅栏与槽位密文摘要，最终 CAS 同时核对版本、栅栏与槽位摘要。任何先在另一 Session 提交的撤销/轮换使最终 CAS 失败，仅本次令牌持有者回收本次准备实例；启用先提交则后续绑定写条件 UPDATE 失败/锁拒绝。
2. **持久操作所有权与异常安全**：启用调用运行时前先提交 `cleanup_state=pending_recycle + lifecycle_token + lifecycle_started_at_ms` 意图；同一服务仅一个令牌持有者能准备实例，落败者不调用运行时、不回收赢家。成功、审计/快照/投影/提交前异常和确认回收由 try/except 补偿；回收未确认或状态补偿失败保持不可用 `pending_recycle`，成功回收才清除意图；失败审计 best-effort 不阻塞状态持久化。租约 `MCP_LIFECYCLE_LEASE_MS=300000` 过期后显式清理可接管崩溃遗留；未过期在途令牌拒绝清理/删除接管。
3. **实例身份与可信回执**：读取评估必须将新鲜自洽 ready 报告 `instance_id` 与已持久化 `runtime_instance_ref` 用 `hmac.compare_digest` 精确比对，不符不能 `enabled_ready/usable`，工具/指纹隐藏；准备失败优先用已接受回执实例 ID 清理。回收回执必须校验服务 ID、confirmed 与严格整数零 active 一致、新鲜/未来偏差、reclaimed ID 与目标引用一致；陈旧、未来、异实例、空或矛盾回执不清 pending、不删除、不报完成。删除与清理对未过期在途令牌拒绝接管。
4. **严格全串与审计**：实例 ID/工具名/指纹使用 `fullmatch` 严格正则，拒绝尾随换行/回车/控制字符；工具说明与 schema 仍按既有允许制表/LF/CR 的契约。停用成功与待清理审计记录实际目标 `instance_id`。

验证锚点新增 `api/tests/integration/test_mcp_lifecycle_repairs.py`（生产 `make_engine/make_sessionmaker` 文件 SQLite WAL 双 Session 回归）；修复报告见 `.scratch/mcp-admin-managed-access/reports/05-fix.md`。真实 PostgreSQL 并发实跑与真实进程 SIGKILL 后租约到期实跑仍未验证。

**2026-12-30 第二次修复增补（B7 运行时代际栅栏 / B8 可重放确认收尾）**：

1. **租约到期不等于可安全接管**：旧实现仅靠 5 分钟数据库租约与调用前检查，慢 `ensure_instance`/迟到补偿在租约过期后可创建持密孤儿、在已删除服务下复活实例或按 `service_id` 误删新赢家。现在 `runtime_generation` 保存真正的实例代际所有权：启用意图写入 256 位（`secrets.token_hex(32)`，64 个十六进制字符）随机令牌并传入 `McpInstanceSpec.ownership_token`；真实运行时适配器必须原子拒绝已退役/被取代代际的准备，不创建、不更新、不登记活动实例、不交付秘密。
2. **所有补偿/清理/删除按代际令牌与明确实例作用域**：`recycle_instance(service_id, ownership_token=T, expected_instance_id=R)` 原子退役 `T` 并只回收 `T` 拥有的实例（`R` 非空要求精确匹配），无实例时也可先退役栅栏，且绝不触碰新代际 `T2` 的活动实例。生命周期每条回收路径都传保存的真实代际；对从未启用行生成的 `fence-…` 栅栏令牌不允许伪造未知实例 ID 确认。Fake 以锁保护的退役表实现，旧代际准备返回 `action="fenced"`，已退役代际重放只返回旧事实。迟到旧补偿即使返回也已不能删除新赢家，数据库所有权 CAS 仍防止其改写新状态。
3. **确认后的本地最终化可重放收敛**：运行时回执必须回显代际令牌并带 `already_reclaimed`；已退役代际的重复回收返回新鲜 `observed_at_ms`、相同非空 `reclaimed_instance_id`、`confirmed=true, active=0, already_reclaimed=true`，不因实例已删除而退化为空 ID。停用/清理/删除在运行时确认后若快照、审计、清除或提交异常，回滚未完成事务并保留已提交的 `pending_recycle`/`pending_delete` 及代际/引用；后续 cleanup/delete 用同一代际/引用得到幂等重放回执后完成并清除秘密/行。B3 的严格回执校验不弱化：服务/代际回显、confirmed/严格零 active、新鲜窗口、预期引用、安全标识与未知 ID 允许范围全部保留。
4. **文档与验证**：迁移仍为未合并分支上的 0022 扩展，新增第六列 `runtime_generation`（与 ORM 同步），旧候选库需从 0021 重放。新增 `api/tests/contract/test_mcp_runtime_fencing_port.py` 与 `api/tests/integration/test_mcp_lifecycle_runtime_fencing.py`（生产 make_engine/make_sessionmaker 文件 SQLite WAL 双 Session 的 P-A/P-B 接管前后、P-C 迟到补偿、B8 disable/cleanup/delete 确认后收尾失败重试）；修复报告见 `.scratch/mcp-admin-managed-access/reports/05-fix2.md`。真实 PostgreSQL 并发、真实进程 SIGKILL 与未来真实运行时适配器的原子栅栏实现仍未验证，不在本票范围。

## ADR-111 受管 MCP 默认开放消费目录与受控运行时实时使用授权（ticket 06）

- 状态：已实施（2026-12-30）。是 ADR-108/109/110 的后续切片：保留 `mcp:manage` 独立管理面、只写秘密绑定、生命周期与默认关闭的运行时适配器；新增 `mcp:use` 消费侧目录与仅受控运行时服务身份可调用的实时授权查询。不实现 ticket 07 受限受众编辑/收窄、不新增普通用户前端页面、不实现真实工具调用转发或执行器。

**背景**：管理端“已启用且观察就绪”只回答服务侧能不能跑，不能回答某个最终用户此刻是否可用某个工具；若把 `enabled` 徽章或登录会话中的旧权限快照当作授权，停用账号、撤销 `mcp:use`、停用服务、来源撤销、运行时离线、观察过期或工具移除后仍可能沿用旧允许。另一方面，运行时不能自带一套授权规则或接收秘密/管理态，普通浏览器会话也不能调用内部授权查询。

**决策**：

1. **单一领域授权/目录服务**：新增 `l05_service/mcp_use.py`，HTTP 消费目录与运行时授权查询都只调用它。主体实时解析当前 `users` 行活跃状态与当前角色权限联集 `mcp:use`（`role` 空按内置 customer 规则，同 `resolve_session`），不依赖登录会话旧权限；服务侧复用 `mcp_lifecycle.evaluate_service_access`（同一 `_source_observation`/`_safe_observe`/`_evaluate` 与管理投影共享，不复制规则、不读秘密绑定）并在每次查询重新调用 `source_catalog` 与 `observe_service`。没有允许缓存；重复查询只追加审计、不修改业务状态、不调用 `ensure_instance`/`recycle_instance`。
2. **目录最小公开投影**：`GET /api/v1/mcp/catalog` 仅当前已认证活跃且当前持 `mcp:use` 的会话可读（匿名 401、缺权/仅管理 403、停用/删除 401）。只列 `desired_state=enabled`、`cleanup_state=none`、来源仍批准可用、本次新鲜 `ready` 报告匹配当前服务 `version` 与持久实例引用、定义指纹/工具通过边界校验的服务及其当前报告工具；运行时不健康/异常/过期/未配置/停用/待清理/来源失效应为空列表。响应只含 `id/name/description/source_publisher/source_version/ready/tools[{name,description,input_schema}]`，不含模板参数、命令/环境/秘密/绑定/密文/内部地址/runtime ref/代际/管理状态；工具文本是不可信纯数据。06 不新增前端页面。
3. **运行时查询只认独立服务凭据**：`POST /api/v1/mcp/runtime/use-authorizations` 加入 `auth_middleware.SERVICE_AUTH_PATHS` 绕过浏览器 cookie 门，但仅由 `deps.require_mcp_runtime_service` 认证。部署通过 `SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN` 配置至少 32 个可打印 ASCII 非空白字符的高强度密钥（`repr=False`，不入任何响应/审计/日志）；缺失/过弱时能力禁用并返回 503，缺请求头 401，提供值用 SHA-256 摘要 + `hmac.compare_digest` 常量时间比较，错误不回显。请求体 `extra=forbid`，必须显式 `final_user_id/service_id/tool_name/correlation_id`；从不信任 cookie、`X-User-Id/X-Admin-Role/X-Forwarded-User/Authorization`、自报角色/权限或运行时服务身份本身，管理员/普通用户会话不能调用运行时查询，运行时凭据不能调用管理/消费/审计接口，管理员若作为最终用户仍按普通规则检查当前账号与 `mcp:use`（仅 `mcp:manage` 自定义角色被拒）。
4. **稳定有限拒绝类别与预留 07**：领域 `McpUseReasonCode` 列出 `allowed/unauthenticated/account_inactive/use_permission_missing/service_not_found/service_disabled/not_in_audience/source_unavailable/runtime_unavailable/service_not_ready/tool_not_found/authorization_unavailable`；仅 `allowed` 对应 `allowed=true`。票据 06 全部服务默认受众 `all_active_users`（无受众列/编辑接口/迁移），`not_in_audience` 已进入枚举、响应模型与生成 TS 契约供 07 直接返回；07 只扩展 `audience_mode_for`/`audience_allows` 的持久字段与角色/用户并集查询，目录与授权共享同一谓词，不改协议字段或重命名类别。运行时确认依赖无答复、超时、异常、不可用或报告不明确时返回拒绝（`runtime_unavailable`/`service_not_ready`），绝不返回允许。
5. **决策审计与权限边界**：授权查询追加 `audit_logs`：`action=authorize_use`（中文「授权使用受管服务」）、`entity_type=mcp_use_decision` 归现有 `mcp` 分类（名词「受管服务使用授权」、目标名解析服务名）、`actor` 为最终用户当前用户名/显示名（未知回退安全用户 ID）、`entity_id=service_id`、`created_at_ms` 为时间、`detail_json` 恰含 `allowed/correlation_id/decision/final_user_id/reason_code/service_id/tool_name`；不记秘密/密文/凭据/请求头/参数值/工具入参/原始异常。读取沿用现有 `audits:read` 边界（普通 `mcp:use` 与内置 customer/reseller 不获得审计读取），保留沿用 `audit_retention_days`。审计写入失败不回显/不 500，并把允许决策失败关闭为 `authorization_unavailable`。
6. **运行时端口契约与假实现**：`McpRuntimePort` 不新增方法仍保持出站目录/准备/回收/观察职责；ticket 06 的入站授权查询是平台端口契约（未来真实运行时每次调用前必须实时询问并把非允许/任何错误当拒绝），真实 HTTP 客户端/调用转发/执行器不在本切片。`FakeMcpRuntime` 仍纯内存，仅新增 `set_observe_behavior`/`set_observe_error`/`set_catalog_behavior`/`set_catalog_error` 测试故障注入，不实现授权规则；默认 `UnconfiguredMcpRuntime` 下目录为空、授权对任何目标 `runtime_unavailable`。`authz_gate.py` 增补 `SERVICE_AUTH_PATHS` 白名单并要求匿名请求仍得 401；`endpoint_whitelist.json` 登记两个无前端页面调用的新操作。

**理由**：把“用户此刻是否有权”与“服务此刻是否就绪”组合成每次实时、失败关闭的单一决策，避免会话快照/运行时缓存导致撤权延迟；独立服务凭据与浏览器会话隔离，防止普通会话、管理员会话或伪造请求头/请求体身份冒充运行时或最终用户；最小投影与受控审计让最终用户不接触秘密/内部管理态且无权读取他人活动；先预留稳定拒绝类别与共享受众谓词，使 ticket 07 可在不改调用协议和业务规则真源的前提下加入受限受众。

**后果与边界**：默认部署仍无真实运行时，目录为空、授权拒绝；显式 fake 仅在测试/本地模拟。已验证临时 SQLite 真实角色/账号/会话与假运行时的 HTTP 集成、端口契约（失败关闭/不缓存/有限类别）、审计/权限/静态门禁与相邻 MCP 回归，详细红绿证据见 `.scratch/mcp-admin-managed-access/reports/06.md`。未实现/未验证：ticket 07 的受众字段/允许清单编辑与实际 `not_in_audience` 触发、真实受控运行时/容器/进程、真实工具调用转发/执行器、真实秘密注入、PostgreSQL 并发实跑、真实浏览器/axe/响应式与四数据量验收；不宣称全站合规。

## ADR-112 受管 MCP 受限受众、独立运行时配置修订与即时撤权（ticket 07）

- 状态：已实施（2026-12-30）。是 ADR-108/109/110/111 的后续切片：在既有独立管理面、只写秘密绑定、生命周期与默认开放消费授权之上，为每个受管 MCP 服务增加管理员可编辑的受众模式与角色/用户允许清单，并保证下一次目录/授权查询立即按新受众判断；真实受控运行时、工具调用转发与最终用户页面仍不在范围。

**背景**：ticket 06 已交付默认开放的消费侧目录与受控运行时实时授权，但所有服务等价 `all_active_users`，管理员无法把某个服务的开放范围收窄到指定角色或用户。若直接把受众写入塞进草稿 PATCH 或让管理版本推进触发运行时重新配置，会混淆「谁能用」与「运行时配置了什么」：已就绪实例会因为纯授权范围变化而被判过期、重启或重新注入秘密。受众还必须与当前账号状态/角色权限联集实时组合，不能依赖登录快照、允许缓存或前端过滤；空受限清单与未知持久模式必须失败关闭，不能意外开放。

**决策**：

1. **受众是服务级独立持久事实**：迁移 0023 在 `mcp_services` 增加 `audience_mode`（`all_active_users` 默认 / `restricted`）与 `runtime_config_revision`，快照表复制当时模式，新增 `mcp_audience_roles(service_id, role_key)` 与 `mcp_audience_users(service_id, user_id)` 两张并集关联表（复合主键、服务/角色/用户外键级联，物理删除另有 ORM `before_delete` 清理以覆盖未启用 SQLite 外键的测试连接；软删除用户保留关联行但实时按非活跃拒绝）。成员关系不冻结在快照，不新增 deny 项或角色定义字段。
2. **管理版本与运行时修订分离**：`version` 继续是唯一管理乐观锁、草稿响应版本与快照指针；受众修改通过 `claim_version` 推进它并追加新快照/携带绑定行（内容与绑定版本不变）、写审计，但不推进 `runtime_config_revision`。独立运行时修订只在启用成功提交实例时与管理版本一起设为新版本；旧夹具存储值 `<=0` 经 `runtime_config_revision_for(row)` 回退 `row.version`，迁移把存量行回填为当时 `version`。所有就绪比对（管理观察、启用已启用安全观察、消费共享判定）使用运行时修订，因此已就绪服务修改受众仍 `enabled_ready`、实例与秘密交付不变，不调用 `ensure_instance`/`recycle_instance`。
3. **唯一管理写入口与最小选项投影**：`PUT /api/v1/mcp/admin/services/{service_id}/audience` 与 `GET /api/v1/mcp/admin/audience-options` 均仅 `mcp:manage`。请求 `{version, mode, role_keys?, user_ids?}` 严格拒绝额外字段/非法模式/布尔或非正版本；服务层校验标识类型/长度（角色键≤32、用户 ID≤64）、去重排序后上限（128 角色/1000 用户）、角色必须存在、用户行必须存在、默认模式不得携带非空受限清单；未知角色/用户与默认夹带清单返回领域 422 `details.field_errors`，模式未知绝不落库。更新是单事务：校验→版本/CAS→写模式/更新者→整体替换关联行→新快照→携带绑定→安全审计→提交；任何失败回滚。`pending_delete` 锁定 409；已启用/待回收可改受众；版本过期 409 不覆盖赢家。选项接口只返回角色 `key/name/builtin/has_use_permission` 与用户 `id/name/username/role/status/has_use_permission`，使 `mcp:manage` 足以编辑受众而不授予其他角色/用户敏感读取面；草稿响应对所有端点新增 `audience_mode`（原值）、规范化 `audience_roles/audience_users`、按当前角色/权限/用户实时计算的五类 `audience_diagnostics` 与 `runtime_config_revision`。
4. **唯一实时谓词，失败关闭**：`l05_service/mcp_use.py` 的 `audience_mode_for` 用领域 `parse_audience_mode` 解析持久模式（缺失/未知为 `None`）；`audience_allows` 在共享服务门 `_service_access_reason` 中、服务启用且清理完成后、运行时目录/观察/就绪之前执行：默认模式放行已过主体门的账号；受限模式仅当用户 ID 在允许用户表或其有效角色键（空按内置 `customer`）存在且列于允许角色表（并集）；未知模式或空受限清单拒绝所有人。两条入口仍先要求当前用户存在、活跃且当前角色权限含 `mcp:use`（管理员不绕过；直接列入用户也仍须 `mcp:use`）。目录对未命中者直接省略且不触发观察；实时查询返回稳定 `not_in_audience`，不因未就绪泄露或放行。无允许缓存；角色权限/成员/账号状态或受众清单变化在下一次查询即时生效。
5. **管理端受众编辑仅在既有管理员页**：`/mcp-services` 不新增路由；每个草稿卡片新增 `McpAudiencePanel`（纯展示 `McpAudiencePanelView` 可真实 SSR），由独立 typed operations `audienceOptions`/`updateAudience` 驱动。分开显示「当前实际受众（已保存）」与未保存草稿；默认文案明确包含内置客户、分销商、管理员且仍须活跃与 `mcp:use`、匿名不可用；受限空清单与未知模式醒目标明无人获准/失败关闭；缺权角色、停用或软删用户给出「不会获准」诊断。仅显式「保存受众」发送规范化当前版本载荷；恢复默认只清草稿仍需显式保存，不改启用/来源/参数/绑定或运行时。409 保留全部未保存输入不清空并可「加载最新受众」；422/403/锁定/选项失败分别可见，不展示秘密或原始错误体。无 `mcp:manage` 不渲染面板且不发请求；无最终用户页面或工具调用控件。
6. **审计与隔离**：新增 `update_audience`（中文「修改受管服务受众」，`mcp` 分类、`mcp_service` 实体），只记结果/版本前后/受众模式与角色键/用户 ID 前后值/cleanup_complete；不记秘密、绑定、参数值、请求头或堆栈。消费侧响应形状不变，不新增受众字段；旧裸 MCP 仍 410，MCP 仍不进入 `GatewayIR`/策略/配置版本/网关渲染。

**理由**：把「谁可以用」建模为独立、实时、并集且默认失败关闭的授权事实，与「运行时配置是什么」分离，才能让管理员安全收窄开放范围并即时撤权，同时不因纯授权变化重启实例或重新交付秘密。由后端唯一谓词与共享服务门执行、管理员页只调用 typed operations，避免前后端两套规则、默认模式误伤管理员或空清单意外全开；最小选项投影与字段级审计在满足编辑需要的同时维持既有权限/秘密边界。

**后果与边界**：受限受众是白名单并集，不提供显式黑名单；删除/停用/去权通过实时主体门和清单维护达到即时拒绝。已建立的外部工具调用/会话如何断开取决于未来真实运行时与调用转发切片，当前不实现工具调用。默认仍无真实运行时，验收使用假运行时与临时 SQLite；真实 PostgreSQL 并发/迁移实跑、真实运行时/秘密再注入、真实浏览器点击/焦点/axe/四数据量未验证。验证锚点：`api/tests/integration/test_mcp_audience_migration.py`、`api/tests/contract/test_mcp_audience_contract.py`、`api/tests/integration/test_mcp_audience_authorization.py`、既有 ticket 03–06 MCP 回归与静态/生成门禁、前端 `mcp-audience-panel.test.ts`/`mcp-services.test.ts`/`mcp-operations.test.ts`。详细红绿证据与剩余风险见 `.scratch/mcp-admin-managed-access/reports/07.md` 与 `docs/contracts/mcp-audience.md`。
