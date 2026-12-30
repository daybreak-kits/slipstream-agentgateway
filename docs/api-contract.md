# Slipstream 用户平台 API 契约（十期现行稿，2026-12-02）

用户平台 base URL：`http://127.0.0.1:3700`

> **错误响应与分页（全局约定，旧系统 ssot §6 口径，前端先读这段）**
> - 管理 API 的所有非 2xx 业务错误统一信封 `{code, message, details?, request_id}`（见 §0.2）；
>   未登录 401、缺权限 403、参数越界 422 `VALIDATION_ERROR`，前端按 `code` 分支处理，不解析 message 文案。
> - 分页档位固定 **25/50/100/200**（默认 50），`page_size` 超出档位一律 **422** `VALIDATION_ERROR`；
>   `offset ≥ 0`，负数 422。唯一来源 `api/src/l06_api/deps.py:ALLOWED_PAGE_SIZES`。

> 基线：`main`（2026-12-02，W10 三地址改造）。本文覆盖最终接口面（路径数、操作数与端点表见 §9，由 `api/scripts/gen_ts.py` 从 OpenAPI 自动生成，不含 `/docs`、`/openapi.json`）。W10 新增 `GET /api/v1/settings/addresses`（三地址生效值与来源快照）、`GET /api/v1/auth-failures`（客户端认证失败独立审计，`auth_failures:read`）；W6 `GET /api/v1/system-status`；W7 删除厂商域（ADR-030）。基线数字重跑命令见 §6/§7；`web/src/generated/contract.ts` 与 §9 由同一脚本生成，`--check` 同时防两者手改。

> 响应形状单一来源（ADR-049，W10）：每个返回 JSON 的路由都声明 `response_model`（定义在 `api/src/l06_api/responses/*.py`），前端形状只从 `web/src/generated/contract.ts` 取（`web/src/types.ts` 只做别名）；改响应先改响应模型再 `cd api && .venv/Scripts/python.exe ../api/scripts/gen_ts.py`。

本文是前后端契约的人类解释与语义基准（Lead 决策，2026-11-17）；组件 schema 的机器可读
副本由 `python api/scripts/gen_ts.py` 从 FastAPI OpenAPI 生成到
`web/src/generated/contract.ts`，`--check` 在 CI/本地防止手改。凡前端调用与两者不符，按前端 bug
处理（t7 改），不为旧路径加兼容层：旧的 `/admin/...` 前缀在十期（W10，ADR-039）全部迁到
`/api/v1/...`（含下面四个 task-170 补齐入口），没有兼容别名。

二期同步（历史）：真实认证、三角色 RBAC、字段级金额权限、上游多密钥、策略/护栏/MCP 可编辑（ticket 02/03/09/11）；计费/价目/看板/日志/设置/账单/用户层级（ticket 04/05/06/10/12/13/14/16/17）；seed 与 priority 迁移（ticket 19）。

五期同步（W5，2026-11-21）：模型探测 `POST /api/v1/upstreams/{id}/models/probe` 与「模型拉取」`discover-models` 术语分工（ticket 05）；请求尝试链 `GET /api/v1/logs/{event_id}/attempts` 与日志行 `requested_model/attempts_count/has_attempts/last_failure_status/last_failure_error_type/last_failure_error_message`（ADR-028、ticket 03/04）；公开模型单事务整页保存（ticket 12，旧 `PUT /api/v1/public-models/{id}/targets` 删除）；报表分流隐藏阶段后端 `collapse` 投影（ticket 01）；冷却单次/周期互斥 409（ticket 02，ADR-027）；多密钥 `keys/*.key` 白名单清理（ticket 16，ADR-026 补记）。

六期同步（W6，2026-11-21）：系统与基座网关边界（ADR-029，`docs/SYSTEM-BOUNDARY.md`）：connection/health/playground 端点来自适配器 `client_contract()`（ticket 04），日志正文走 `read_log_payload` 端口（ticket 02）；错误治理（ticket 07）：500 也返回 JSON 信封（含 `request_id`），无基座网关时日志正文/用量拉取返回 503 `DATA_PLANE_UNAVAILABLE`；每日状态检查 `GET /api/v1/system-status`（ticket 08）；报表分流生产规模收窄参数 `focus`/`q`/`top_n`（ticket 17，默认值输出逐字节不变）；模型试验 `reasoning_effort` 七档与 `stop`（至多 4 条）/`top_k` 真实转发（ticket 18/19）；角色 key 迁移为 `admin`/`customer`/`reseller`，旧 key `user`/`agent` 不保留 alias（ticket 21，迁移脚本 `api/scripts/migrate_roles_w6.py` 已在 W7 删除，旧库直接用 W10 基线重建）。

## 0. 通用约定

### 0.1 身份与权限（真实会话 + RBAC，ticket 02/03）
控制台身份来自数据库会话 + httpOnly cookie：前端不再持有 token，也不再信任
`X-Admin-Role`（带该头也会被忽略）。

- `POST /api/v1/auth/login` body `{"username","password"}` → 200
  `{"user": {...}, "expires_in": 604800}`，并
  `Set-Cookie: slipstream_admin_session=...; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`；
  HTTPS 部署加 `Secure`（`SLIPSTREAM_COOKIE_SECURE=1`）。
- `POST /api/v1/auth/logout` 撤销当前会话并清 cookie（幂等）。
- `GET /api/v1/auth/me` → `{id, username, name, role, status, permissions, expires_at,
  auth_disabled:false}`；`permissions` 是实时权限键数组，SPA 据此显隐页面/按钮/列。
- `PATCH /api/v1/auth/me` body `{"name": "显示名"}` → 修改自己的显示名（username/role 由管理员
  维护，不接受）；空白显示名 422。响应同 GET /api/v1/auth/me（登录即可，无需额外权限键）。
- `GET /api/v1/auth/preferences` → 当前账号的用户设置偏好 `{theme}`；未保存过时返回
  默认值 theme="system"。存于 `users.preferences_json`，不会混进运营设置列表（§2.1）。
- `PUT /api/v1/auth/preferences` body `{theme}`；`theme` 只接受 light/dark/system，越界 422；
  旧的通知/简介字段已删除，再提交会因 extra="forbid" 返回 422。响应回显保存后的值。
- 免登录的只有 `/api/v1/health`（存活探针，只回 `{"status":"ok"}`）、
  `/api/v1/auth/login`、`/api/v1/auth/logout`；其余接口都需要有效会话（旧 `/api/v1/*` 前缀
  已迁到 `/api/v1/*`，规则不变）；未登录 / 已过期 / 伪造 cookie → 401
  `UNAUTHORIZED`「未登录或会话已失效」。
- 登录失败（用户不存在 / 密码错 / 账号禁用）统一 401 `UNAUTHORIZED`「用户名或密码错误」，
  不存在与存在账号都各做一次等价密码校验（未知用户用固定 dummy hash），响应与耗时口径不可区分。
- **登录限流（v4.2 D11 / Round4 w4-r21）**：同一用户名忽略来源 60 秒内失败 5 次、同一
  `username+来源 IP` 失败 5 次、同一来源 IP 失败 20 次或整个部署失败 100 次后，后续登录请求在
  任何数据库密码校验/scrypt **之前**统一返回 429 `RATE_LIMITED`「登录尝试过于频繁，请稍后再试」；
  响应带 `Retry-After`（整数秒，>=1，表示最早可再试的等待时间）与 `details.retry_after_seconds`，
  并保持 JSON 信封、`X-Request-Id`。来源地址只取 `request.client.host`（不读裸 `X-Forwarded-For`；
  仅受信代理按 uvicorn 约定改写该值）。成功登录只清用户名与复合桶，不清来源/全局失败预算。
  可调环境变量：`SLIPSTREAM_LOGIN_RATE_LIMIT_ATTEMPTS`（默认 5）、
  `SLIPSTREAM_LOGIN_RATE_LIMIT_WINDOW_SECONDS`（60）、`SLIPSTREAM_LOGIN_RATE_LIMIT_IP_ATTEMPTS`（20）、
  `SLIPSTREAM_LOGIN_RATE_LIMIT_GLOBAL_ATTEMPTS`（100）、`SLIPSTREAM_LOGIN_THROTTLE_MAX_BUCKETS`（2048，
  进程内全部失败桶硬上限）。限流状态在单进程内存中（并发请求在 scrypt 前原子预占预算；过期桶按
  最旧失败时间 O(1) 均摊清扫；容量满先淘汰最旧辅助复合桶，再淘汰未饱和来源桶，账号/全局/溢出桶
  不被灌键淘汰）；多 worker/多实例各自计数、重启清空，跨进程边界限流由反向代理负责。
- 密码以 scrypt（标准库 `hashlib.scrypt`，N=2^14/r=8/p=1/dklen=32，16 字节盐）哈希，
  格式 `scrypt$N$r$p$salt$digest`；兼容旧 pbkdf2（120000 次）。改密 / 禁用会撤销该账号全部会话；
  会话绝对过期 7 天（604800 秒，固定），无滑动续期、无续期提示。
- 角色：内置 `admin`（管理用户，全部 41 个权限）、`customer`（客户）、`reseller`（分销商）；
  管理员可自建角色（`admin_roles` 行），内置角色权限不可改、不可删，仍有成员的自定义角色不可删。
  W6/21 起旧 key `user`/`agent` 不再保留 alias（owner/operator/viewer 同次折叠，权限不变）；
  十期前没有 Alembic 标记的旧库不提供表结构升级（ADR-032），按 README「旧库升级」删库重建；W10 基线之后的库（含 0006/0007）由 `alembic upgrade head` 升级。
- 权限键共 41 个（W7 t03 起 `vendors:read/write` 退场，十期退役 `admins:read`/`admins:write`；2026-12-29 MCP 托管第一切片新增 `mcp:manage`/`mcp:use`），注册表在 `l05_service/rbac.py`，`GET /api/v1/permissions` 返回分组、keys 与每键的 `high_risk`/`default_for_new_role` 标记；
  每个接口的权限列写的是权限键；缺权限统一 403 `FORBIDDEN`。五期没有新增权限键：模型探测复用
  `upstream_models:write`；公开模型创建/PATCH 携带非空 `targets` 时复用 `model_targets:write`（对照见 §3.2/§3.3）。
  R05：models.dev 单条/批量兑入、手动绑定、导入模型自动兑入可能填写成本，除既有写权限外复用 `billing:cost`；
  解除绑定不改成本，仍只需 `upstream_models:write`。没有新增权限键。
- 字段级金额权限见 §0.5：无 `billing:cost` 时成本/毛利键直接缺失；无 `billing:spend` 时
  花费/余额键直接缺失。

### 0.2 错误信封
所有非 2xx 业务错误（AppError 处理器）统一为：

```json
{
  "code": "VALIDATION_ERROR",
  "message": "page_size must be one of (25, 50, 100, 200)",
  "details": {"page_size": 30},
  "request_id": "9f2c..."
}
```

- 响应头带 `X-Request-Id`；请求可自带同名头沿用。
- 请求体/查询参数校验失败（FastAPI RequestValidationError）→ 422 `VALIDATION_ERROR`，
  `details.errors` 为原始错误列表（最多 10 条）。
- 领域校验（`l05_service/*`）也走 422 `VALIDATION_ERROR`，`message` 是中文可读原因（例：
  一次性冷却必须提供 `expires_at_ms`）。
- 常见 code：VALIDATION_ERROR / NOT_FOUND / CONFLICT / UNAUTHORIZED / SCHEMA_MISMATCH /
  APPLY_FAILED / CRYPTO_FAILED / INTERNAL_ERROR / DATA_PLANE_UNAVAILABLE /
  ENDPOINT_RETIRED（旧裸 MCP 接口退场，HTTP 410；请求未写入、未校验、未回显请求体）。
- **未捕获异常（HTTP 500）也是同一 JSON 信封**（W6 ticket 07，不再返回纯文本）：
  `{"code":"INTERNAL_ERROR","message":"internal server error","request_id":"…"}`（`details` 省略），
  同样带 `X-Request-Id` 响应头，`request_id` 是定位一次失败的唯一线索。
- **无基座网关/依赖不可达降级 503**（W6 ticket 07）：日志正文读取与用量拉取在基座网关未配置或
  不可达时返回 503 `DATA_PLANE_UNAVAILABLE`（稳定错误码，不是 500）；正文行不存在仍是
  404 `NOT_FOUND`。前端对 4xx 不自动重试、查询失败不逐查询弹 toast（错误进通知中心或页面内联）。
- `APPLY_FAILED` 一律 HTTP 502，三个来源靠 `details` 区分：
  - IR 自校验失败（`api/src/l02_domain/validation.py`）：`details.errors` 是错误字符串列表；
  - 适配器校验失败（`adapter.validate(ir)`，发生在写密钥文件与渲染之前）：`details.errors` 同上；
  - 渲染/下发/热加载失败：`details.revision` 是已归档 `status=failed` 的版本 id。

### 0.3 分页
- 页面大小档位固定 25/50/100/200，默认 50；`page_size=30` → 422 VALIDATION_ERROR。
  档位的唯一来源是 `api/src/l06_api/deps.py:ALLOWED_PAGE_SIZES`，生成器输出到
  `web/src/generated/contract.ts:PAGE_SIZE_TIERS`，前端分页器不再复制一份。
- `offset` ≥ 0，负数 → 422。
- 返回形态（W10 票50 统一）：
  - **列表接口一律使用列表信封** `{items, total, total_capped, next_offset}`：upstreams / upstream-models /
    public-models / model-targets / users / api-keys / availability-rules / config/revisions /
    logs / audit-logs / ledger / prices/public-models 等；`next_offset=null` 表示末页。
  - `total_capped=true` 只用于日志、账本、审计三类大表，`total` 封顶 10000，前端显示「总计 1 万条以上」；
    其余列表 `total` 精确。
  - 分页语义（F20）：`total_capped=false` 时 `total` 精确，末页 = `ceil(total / page_size)`，越界页回夹到末页；
    `total_capped=true` 时 `total` 只是下界（不少于该值），**不得**把 `ceil(total / page_size)` 当成末页；
    只有 `next_offset=null` 才是末页，`next_offset` 非 null 时允许继续请求更深页（`offset` 不受封顶值限制），
    URL 深页不得回夹到估算末页，界面也不显示估算分母（如「第 200 / 200 页」）。
  - **自定义对象**：reports/overview（扁平）、reports/trend、reports/flow、settings（{items}）。
- 嵌入式字段：public-models 列表项默认嵌 `targets[]`（`?with_targets=false` 可关）；
  upstream-models 列表项嵌 `upstream_name`。
- 时间字段两套并存：`created_at_ms`（毫秒 epoch，列表接口主用）与
  `created_at`（ISO8601，settings/audit-logs 用）。
- 关闭行置尾（W6 票10）：`upstreams` / `upstream-models` / `users` / `api-keys` 四个列表
  在不带 `sort`（也不带 `order`）时把关闭的行排在最后（停用、关闭生效的行、非 active 的用户/密钥）；
  请求一旦带 `sort` 或 `order`，严格按请求的列与方向排序，不再置尾。
  `public-models` 沿用同一置尾口径（W16 票216）：默认视图（不带 `sort` / `order`）与显式按模型名
  排序（`sort=name.asc|desc`）都把「可用性状态非 normal」（`cooling` 与 `closed` 都算，逐行按可用性
  视图判）排在最后，排序与置尾一起在服务端成立、跨页一致；按 `created_at_ms` / `updated_at_ms`
  显式排序时是严格排序，不置尾。

### 0.4 金额
- 一律整数 micro（1 个货币单位 = 1_000_000 micro），字段后缀 `_micro`；报表币种由运营设置决定（CNY/USD，默认 USD），历史费用与流水保留原币种标签供只读展示/按原逻辑换算。
- **预付余额只支持 USD（审计 A07）**：`users.balance_micro` 是单一 USD 记账余额；所有人工写入口（充值/调账/带初始余额建号/批量充值）只接受精确字面量 `currency="USD"`（省略默认 USD）。`usd`、`Usd`、` USD `、`USD ` 等大小写/空白变体不规范化，与 CNY/JPY 等其他币种一样返回 422 `VALIDATION_ERROR`（原因「只支持 USD 记账币种」），不落余额/流水/审计/幂等/配置；不按面值或汇率改写。历史其他币种流水不删除、不改写，账本接口仍只读展示。
- 上游成本（cost）与对外计费（charge）两套账，margin = charge - cost。
- 缺失汇率不按 0 计入：跨币种换算无汇率快照时明细金额返 `null`，响应同时带 `fx_missing:[币种]`；汇总只累加已知部分（请求/词元仍全量）。
- 舍入规则统一为 `round_micro`（half-up，负数对称）；markup 先乘后一次舍入，不在中间步骤重复舍入。
- **价格/倍率写入边界（R10）**：四个成本价经 `pricing.validate_cost` 只接受非负有限 Decimal，micro 取整后范围 `[0, 92233720368547758]`（USD/1M tokens 最大 `92233720368.547758`，同时保证按最高 100x 倍率计费仍落在 signed 64-bit BigInt 成本/收费列）；显式 0 成本仍是合法已定价免费。`markup` 经 `pricing.validate_markup` 只接受最终 `markup_bp ∈ [1, 1_000_000]`（比率区间 `[0.00005, 100]`，HALF_UP 量化到 bp）；`0.00004` 等极小正数因量化后不足 1 bp 返回 422（不允许静默免费），显式 `0`/负数仍 422。`NaN`/`±Infinity`/`1e1000000`/越界及任何 Decimal 量化异常统一变成 422 `VALIDATION_ERROR` 可操作消息，不 500；单行 PATCH、创建、价目导入批量与服务直调同界，整批失败零落库。旧库 `markup_bp=0` 只读兼容：`markup` 文本 `0.0000`、公开模型派生售价 0、实收 0，三者一致；`NULL` 才按默认 1.2x 展示。
- **报表缓存市场上下文（R07）**：`overview`/`overview.previous`/`timeseries`/`heatmap`/`flow`/`latency` 的缓存键包含 `report_currency` 与全部有效 USD 汇率 `rate_micro` 的摘要；改报表币种或任一汇率必须重新计算，不能返回旧币种/旧汇率金额。实际变更后的清缓存与未变更时命中规则见 billing 契约 §5 第 10 条。

### 0.5 字段级金额权限（ticket 03 / W3 中央过滤）
金额字段不是只控制页面：认证中间件解析 principal 后，`MoneyVisibilityMiddleware`
对每个 `/api/v1` JSON 响应递归过滤一次；路由不需要、也不应该再手写 sanitize。

| 权限 | 放行字段 | 缺权限时的表现 |
|---|---|---|
| `billing:cost` | `cost`、`cost_micro`、`margin`、`margin_micro`、`markup`、`markup_ratio`、上游进价 `cost_input_per_1m` / `cost_output_per_1m` / `cache_read_per_1m` / `cache_write_per_1m`，以及 `*_cost` / `*_cost_micro` / `*_margin` / `*_margin_micro` / `*_markup` | 键**不存在**（不是 null） |
| `billing:spend` | `charge`、`charge_micro`、`spend`、`spend_micro`、`delta_micro`、`balance_micro`、`balance_after_micro`，以及 `*_charge` / `*_charge_micro` / `*_spend` / `*_spend_micro` | 键**不存在**（不是 null） |

对 `amount_micro` 这类上下文相关字段，路由在装饰器声明
`openapi_extra={"x-money-amount-class": "cost" | "spend"}`，中间件据此决定归哪本账；
有名称的键直接按上表词表处理。不要用 null 判断“无权”，要用键是否存在。

上游模型/价目响应 DTO 的报价字段显式标注 `x-money-permission: billing:cost`（Pydantic
`Field(json_schema_extra=...)`），中间件优先按路由 `response_model` 里的声明裁剪，未声明的动态键再按
词表兜底。无 `billing:cost` 时缓存读写进价也整键不出现，不能借列表、详情、导出或写接口返回体推断；
`price_input_per_1m` / `price_output_per_1m` 是公开模型售价，不是上游成本，不因缺 `billing:cost` 被裁。
缓存词元计数 `cache_read_tokens` / `cache_write_tokens` 也不属于金额键。

报表 payload 已由 response_model 定型（ticket 03，见 §4.1）：金额字段在模型里以 0 默认值
声明，有权限时线格式带数值、无权限时中间件整键删除（不会是 null），因此生成的 TS 契约里
这些字段一律可选。前端 wire 形状来自生成契约，不再手写金额可选/可空规则。

唯一逃逸口是流式响应（NDJSON/CSV/text）：它们不经过该中间件，路由必须在投影处自行
sanitize。W6 票05 起 API 不再返回字符串化的原始 wire 行（`raw_json` 只留在系统表内作诊断
附件），金额键不会借道 raw 字段泄漏。

## 1. 健康与总览

| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | /api/v1/health | 无 | 存活探针：只回 `{"status":"ok"}`（票 74 起不再带适配器名/端口）；这些细节在登录后的 GET /api/v1/gateway/runtime |
| GET | /api/v1/overview | reports:read | 别名，与 /api/v1/reports/overview 完全同构 |

/api/v1/overview 接受可选 `from_ms`/`to_ms`，语义同 reports/overview。

## 2. 元数据与治理（task-170 新增）

### 2.1 GET /api/v1/settings
权限：settings:read。返回全部可编辑设置项（固定顺序，未落库的键回显默认值）：

```json
{
  "items": [
    {"key": "base_currency", "value": "USD"
  ]
}
```

- `updated_at` 为 ISO8601；从未写入的键为空字符串 ""。
- 受支持键（唯一来源 `l05_service/settings_schema.py:SETTING_FIELDS`，分组/标签/类型/范围由 §2.2 下发）：
  base_currency（CNY|USD，默认 USD）、timezone（默认 Asia/Shanghai）、log_retention_days（int 1..365，默认 30）、
  audit_retention_days（int 7..3650，默认 180）、default_tokens_per_minute（int 0..1_000_000，默认 60000）、
  default_concurrency（int 0..1000，默认 8）、gateway_base_url（公开接入地址：http(s) 基址，留空由浏览器当前 host + 3600 推导）、
  gateway_internal_url（内网接入地址：平台模型测试/试验/上游模型测试的 http(s) 基址；留空回退公开地址 → 部署
  `SLIPSTREAM_DATA_PLANE_BASE_URL` → 本机适配器端口）、gateway_admin_url（管理接口地址：探活/下发确认的 http(s) 基址；
  留空回退部署 `SLIPSTREAM_AG_ADMIN_URL` → 具体可拨号绑定地址 → `127.0.0.1:15000`；**永不回退公开地址**）、
  ag_access_log_llm（metadata|full，默认 metadata；ADR-021 请求正文日志全局开关：metadata 只存元数据，
  full 额外落 prompt/补全正文到 `request_log_payloads`，随 log_retention_days 一并清理）。

- 三个 `gateway_*` 地址都只填基址（可带路径前缀），系统分别自动拼 `/v1` 或 `/api`。语法要求：绝对 `http(s)`、
  带主机名、端口 1 至 65535；拒绝账号密码、查询参数与锚点；去掉尾斜杠；末尾不能是 `/v1`、`/api` 或已知完整端点
  （`/v1/chat/completions`、`/v1/models`、`/v1/embeddings`、`/v1/rerank`、`/api/runtime`、`/api/config/effective`）。空串合法。
  保存只校验语法，不做 DNS/TLS/连通性预检；地址不渲染进基座网关配置，不产生配置版本、不触发下发。
- 管理接口的**绑定地址**（`SLIPSTREAM_AG_ADMIN_ADDR`）是部署事实，不是设置键，不在本接口、客户接口或地址快照中出现。

### 2.1.1 GET /api/v1/settings/addresses
权限：`settings:read`。只读快照，返回三个地址的保存值与当前生效值及来源：

```json
{
  "items": [
    {"key": "gateway_base_url", "label": "网关公开接入地址", "value": "https://gw.example.com", "effective": "https://gw.example.com", "source": "setting"},
    {"key": "gateway_internal_url", "label": "网关内网接入地址", "value": "", "effective": "http://gateway:3600", "source": "deployment"},
    {"key": "gateway_admin_url", "label": "网关管理接口地址", "value": "", "effective": "http://gateway:15000", "source": "deployment"}
  ],
  "versions": {"ops": 7},
  "updated_at_ms": 1794000000000
}
```

- `value` 是保存的设置值（未落库或留空为空串）；`effective` 是解析后的可拨基址；`source` 取值：
  `setting`（设置值）、`browser`（公开地址留空，由前端按浏览器 host 推导；服务端 `effective` 为空串）、
  `public`（内网回退公开地址）、`deployment`（部署参数）、`bind`（回退到具体可拨号的绑定地址；
  此时 `effective` 留空，绑定地址不展示）、`local`（本机默认端口）、`disabled`（管理接口关闭）、
  `unavailable`（无法解析）。
- 响应**不包含**管理接口绑定地址；`versions.ops` 与 `updated_at_ms` 用于设置页的并发保护展示。

### 2.2 GET /api/v1/settings/schema
权限：settings:read。返回设置的分组、字段元数据与默认值；前端据此渲染表单，不再维护静态副本。

```json
{
  "groups": [
    {
      "key": "money",
      "title": "金额",
      "description": "计价与展示币种",
      "fields": [
        {
          "key": "base_currency",
          "label": "基准币",
          "description": "账单与看板的展示币种",
          "kind": "select",
          "default": "USD",
          "unit": "",
          "min": null,
          "max": null,
          "options": [{"value": "CNY", "label": "CNY"}, {"value": "USD", "label": "USD"}]
        }
      ]
    }
  ]
}
```

- `kind` 取 `text | number | select`；`min`/`max` 仅 number 有值，`options` 仅 select 有值。
- 默认值与 `GET /api/v1/settings` 对未落库键的回显一致；`PUT` 的取值校验使用同一个
  `settings_schema.coerce_setting`，前后端不会各写一套范围。
- 未知键或越界值仍返回 422 `VALIDATION_ERROR`（详见 §2.3）。

### 2.3 PUT /api/v1/settings
权限：settings:write。只更新请求里出现的键。

请求体：

```json
{"values": {"base_currency": "USD"}}
```

响应 200：GET 同构响应 + 回显本次接受的 values（兼容两种旧客户端）：

```json
{
  "items": [{"key": "base_currency", "value": "USD", "label": "基准币", "updated_at": "..."}],
  "values": {"base_currency": "USD"}
}
```

校验与错误：
- 未知键 → 422 VALIDATION_ERROR，details={unknown:[...], known:[...]}。
  决策：拒绝而非静默忽略，避免前端拼错键后误以为保存成功。
- 非 URL 键值为空、int 键非整数/负数、currency 非 CNY|USD → 422；三个 `gateway_*` 地址允许空串（表示走回退）。
- `gateway_*` 地址不是绝对 `http(s)`、无主机名、端口越界、含账号密码/查询/锚点，或末尾是 `/v1`、`/api`、
  已知完整端点 → 422 `VALIDATION_ERROR`，`details.key` 指出具体键。保存不拨测目标地址。
- 空 values 或缺 values → 422。

### 2.4 GET /api/v1/audit-logs
权限：`audits:read`（审计日志独立权限键；非 settings:read）。

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| limit | int 1..200 | 50 | 页大小 |
| offset | int ≥0 | 0 | 偏移 |
| action | string | "" | 子串匹配（大小写不敏感） |
| actor | string | "" | 子串匹配（大小写不敏感） |

```json
{
  "items": [
    {
      "id": "aud1a2b3c...",
      "actor": "李四",
      "action": "apply_config",
      "target": "config_revision",
      "detail": "{\"name\": \"zai-01\"}",
      "created_at": "2026-11-17T03:10:00+00:00"
    }
  ],
  "total": 69,
  "next_offset": 50
}
```

- 按 created_at_ms DESC, id DESC 排序；detail 是 JSON 字符串，可直接当文本展示。
- next_offset 在最后一页为 null。

### 2.5 GET /api/v1/config/revisions/latest
权限：config:read。返回最新一条配置版本，字段同 /api/v1/config/revisions 元素：

```json
{
  "id": "rev...",
  "artifact_hash": "sha256...",
  "adapter_id": "agentgateway",
  "operator": "李四",
  "reason": "新增 qwen-max 权重路由与冷却规则",
  "trigger": "manual",
  "status": "active",
  "previous_revision_id": "rev...",
  "error_detail": "",
  "validation_note": "",
  "created_at_ms": 1794000000000
}
```

`status` 唯一取值 `active | superseded | failed`（后端 `RevisionStatus` StrEnum，OpenAPI `components.schemas.RevisionStatus` 同步下发）；`trigger` 唯一取值 `manual | auto | rollback`（`TriggerKind`）：操作者发起的保存与显式 apply 记 `manual`，后台自动动作记 `auto`，回滚重放记 `rollback`；`auto` 版本不能作为回滚目标，`manual`/`rollback` 可以（ADR-074）。`operator` 来自当前登录 principal，不再硬编码为 `api`。

没有任何版本时 → 404 NOT_FOUND（前端把 404 当"尚未下发"空态，不当错误页）。

### 2.6 /api/v1/policies、/api/v1/guardrails（可编辑；旧 /api/v1/mcp-servers 已退场）

流量策略与护栏的 GET/validate 为 `policies:read`，PUT/DELETE 为 `policies:write`。**旧裸 MCP 通道（ticket 02 退场）**：`GET/PUT /api/v1/mcp-servers` 与 `POST /api/v1/mcp-servers/validate` 不再出现在公开接口表，路由只为显式拒绝而保留：任何已登录角色（含 admin、`policies:write`、`mcp:use` 或仅 `mcp:manage`）都返回 **410 ENDPOINT_RETIRED**，不解析请求体、不回显命令/参数/环境变量/地址、不写库/不审计/不下发；匿名仍 401。`mcp:manage` 不再控制旧管理入口或网关策略任何页签；ticket 03 起该权限只控制独立受管目录/草稿管理面（下节 §2.6.1），旧接口对任何角色仍一律 410。

配置落 `app_settings`（现行两个 JSON 键 `policy_config` / `guardrail_config`；legacy `mcp_json`/`mcp_version` 仅作不可展示墓碑列，不读不写不对外，迁移 0019）。每次写入先在服务端 dry-run：
文档 → `GatewayIR` → `validate_gateway_ir` → `adapter.validate` → `adapter.render`；任一步失败返回
422 `VALIDATION_ERROR`，`details.errors` 列出具体字段，**不落库、不静默丢弃**。保存成功只代表文档已存，
随后在同一个数据库事务内完成渲染/校验/下发与确认，成功后提交并归档一条 `manual` 配置修订（`save_and_apply`，ADR-037 保存即生效）；失败则回滚业务写入。前端主路径只发一次整批保存请求，不再分两次 PUT；单分区 PUT/DELETE 保留供 API 调用方与脚本使用。旧 MCP 存储即使损坏或含敏感值也不会进入校验、预览或渲染（ticket 02）。

**整批保存（G1 方案 A，前端主路径）**：`PUT /api/v1/policy-bundle`，要求 `policies:write`。body 只接受两个现行分区：
`{policies?: {version, config}, guardrails?: {version, config}}`，至少选一个分区，只带脏分区，每个所选分区必须带自己的 `version`。**任何带 `mcp` 键的请求**（包括 `null`、`{}`、只有 mcp 或与合法 policies/guardrails 混合）都在请求校验阶段整批 422 `VALIDATION_ERROR`（message 含「MCP」「退场」），不回显请求中的旧值，不进入版本检查/保存/审计/下发。

- 先逐一校验所选分区的版本（409 `CONFLICT` 沿用 `details.entity/id/latest_version/updated_at_ms` 并指明分区）并对两份候选组合做一次 dry-run/跨文档冲突校验；任一失败整批不写、两列版本都不推进、不产生修订或审计半批。
- 通过后在同一个 Settings 事务里 CAS 所选分区的版本列并写 JSON，只调用一次 `save_and_apply`（一次渲染、一次下发、一次确认、至多一条修订）；任一步失败整个事务回滚，两分区的 JSON、版本与 `updated_at_ms` 都保持原值，因此旧版本可直接重试，不会撞自己已成功分区的 409。
- 成功响应 `{policies, guardrails, applied:{revision_id, changed, confirmed, unavailable, detail}}`，两份文档是提交后的权威值，**响应不含 `mcp`**。`confirmed=true` 才表示基座网关确认同步；管理接口未启用时 `confirmed=false, unavailable=true`（ADR-038：写入成功但无法确认运行态），前端不得用「网关已确认」口径。前端只在 `confirmed=true` 时收敛本次已提交且提交后未继续编辑的草稿；`unavailable=true` 时先以响应更新两份权威版本、草稿暂保留，点「刷新核对」按服务端最新文档与版本只读收敛，不重复写。
- 下发失败 502 `APPLY_FAILED`；若驱动明确已回滚上一版则 `details.state_inconsistent=false`，否则（`ApplyResult.rolled_back=false` 或确认超时恢复失败）`details.state_inconsistent=true`、消息含「基座网关当前运行的配置与系统记录不一致」。后者保留独立事务写入的 `failed` 配置修订（记录可能运行在外部网关的整批候选）并由 `last_apply_confirmed=false` 使运行态进入异常；前端显示「线上配置状态待核对」并锁住重提，直到刷新核对。写盘前被网关拒绝仍为 422 并只写一条整批 `config_rejected` 审计（actor 来自登录 principal）。恢复成功后以未推进的旧版本原样重提即可归档新的 `active` 修订。
- 该入口沿用 `app_settings` 的现行版本列（GET `/api/v1/settings` 的 `versions` 只有 `ops/policy/guardrail`）、`config_revisions` 与 `audit_logs`；治理权限 `policies:write` 仍不包含 MCP 管理（`mcp:manage` 只控制 §2.6.1 的独立受管目录/草稿管理面，不控制策略页签，旧入口已退场），角色默认授予的一次性迁移见 §3.6 与迁移 0018。

**保存与手动 `config.apply` 的边界（F36）**：常规路由与治理配置保存（含上面的整批策略保存，以及上游、公开模型、密钥、护栏等业务写接口）按「保存即生效」在服务端自己的事务内完成渲染/下发/确认并归档修订，整批策略保存的响应已带 `applied`；调用方不得在保存成功后再调用 `POST /api/v1/config/apply` 作为第二步。该手动端点仅用于失败后的重试或运维显式重新下发（前端只有「配置版本」失败行重试与「运营设置 › 系统状态」手动重试两个入口）；其它设置保存按各自章节的契约执行（例如连接地址只落设置不触发下发，汇率保存只更新汇率并清相关报表缓存），统一不以补调 apply 收尾。

`GET /api/v1/policies` → `{config, defaults, effective, counts, capabilities, notes, updated_at_ms}`；
`PUT /api/v1/policies` body `{config}`；`DELETE /api/v1/policies` 恢复默认；
`POST /api/v1/policies/validate` body `{config}` → `{ok, errors, warnings}`。

| `config` 字段 | 说明 |
|---|---|
| `cors` | `enabled` + `allow_origins/allow_credentials/expose_headers/allow_methods/allow_headers/max_age`；enabled 后才渲染基座网关 `llm.policies.cors`。用户平台自身 CORS 仍由 `SLIPSTREAM_CORS_ORIGINS` 决定 |
| `api_key` | `{enabled, mode: "strict"}`；`enabled=false` 时整段 `llm.policies.apiKey` 不渲染（匿名放行），密钥台账不删除 |
| `local_rate_limit` | `requests_per_minute` / `tokens_per_minute`，null 不渲染；渲染到 `llm.policies.localRateLimit` |
| `timeout` | `request_timeout` / `backend_request_timeout` / `response_idle_timeout`（humantime 字符串，如 `60s`）；全空不渲染 |
| `transformations` | `default_response_header_deletes` + `protected_request_headers`；前者按 ADR-010 追加在用户规则之后 |
| `retry` | 请求内重试（ADR-024）：`{attempts: 1-10, codes: list[str], backoff: humantime}`；`codes` 元素是 400-599 的状态码或闭区间 token（`"429"` / `"500-504"`），保存与 GET 往返保留管理员原文，渲染 AG 时展开成排序去重的 u16 列表（E21：AG 只收 u16，`"500-504"` 会被 validate 拒绝）。缺省 null=不启用（现行为）。渲染为顶层 `policies[]` 的 route 级 retry（target `internal/llm:request`），不写入 `llm.policies`（1.7 在该处拒绝 retry）。`attempts` 为首次之后的尝试次数，>=2 才可能跨层 failover |
| `health` | 逐模型健康标记与驱逐（ADR-024）：`{unhealthy_expression: 非空, consecutive_failures: >=1, duration: humantime, restore_health: >=0}`；缺省 null=不启用。渲染为 `llm.models[].health`。**成对规则**：`retry.codes` 含任一 4xx（400-499）时必须同时给出 `health`（非空表达式 + consecutive_failures>=1），否则 422 `details.errors` 逐行说明（E16/E17：仅 codes 不会换组） |

`effective` 是下发前的可读预览（含 key_auth 语义、令牌桶语义、routing 说明），`capabilities` 是适配器
能力矩阵子集（`cors/api_key/local_rate_limit/timeout/transformations/retry/health/guardrails_regex/guardrails_webhook`），另有适配器遥测能力 `request_attempts`（ADR-028，不在 `config` 中配置）。

`GET /api/v1/guardrails` → `{config, defaults, adapter, items, capabilities:{regex,webhook}, note, updated_at_ms}`；
写法同上。`config` = `{streaming: "Disabled"|"Enabled", request: Guard[], response: Guard[]}`，`Guard` 是
AG 1.7 的安全子集：

| `kind` | 字段 | 约束 |
|---|---|---|
| `regex` | `action`(mask/reject/audit)、`rules`(每条形如 `{builtin: "ssn"}` 或 `{pattern: "..."}`)、`scope`(systemPrompt/messages/toolInput/toolOutput)、可选 `rejection_status/rejection_body` | rules 非空；pattern 与 builtin 二选一；内置规则 ssn/creditCard/phoneNumber/email/caSin |
| `webhook` | `action`(reject/audit)、`webhook_target`、`failure_mode`(failClosed/failOpen)、可选 rejection | target 只能是 host（带路径被 AG 1.7 拒绝）；scope 与 rules 必须为空（固定检查 systemPrompt + messages） |

`items` 是适配器完整能力矩阵（`describe().capabilities`），前端用它置灰不支持项。

**旧 MCP 接口（退场，ticket 02）**：

| 方法 | 路径 | 现行结果 |
|---|---|---|
| GET | /api/v1/mcp-servers | 任何已登录角色 410 `ENDPOINT_RETIRED`；不回显旧定义或版本 |
| PUT | /api/v1/mcp-servers | 410 `ENDPOINT_RETIRED`；不解析/不校验/不保存 body |
| POST | /api/v1/mcp-servers/validate | 410 `ENDPOINT_RETIRED`；不解析/不回显 body |

旧 `McpConfig/McpServerIn/PolicyBundleMcpIn/McpServersOut` 请求与响应模型已删除，以上路由 `include_in_schema=False`。MCP 不再属于 `GatewayIR`、策略文档或基座网关渲染配置（`mcp:` 顶层段已移除）；历史归档只在回滚重放、启动对账、版本差异输出时剥离顶层旧 `mcp:` 段，不宣称全部历史 `config_revisions.artifact` 已脱敏重写（见 ADR-107）。

### 2.6.1 受控 MCP 管理面（ticket 03/04；独立于策略、配置版本与基座网关）

以下六个接口都只要求 `mcp:manage`：匿名 401，已登录但缺该权限 403（`mcp:use`、`policies:read/write`、`config:read/write`、`settings:read/write`、`roles:write` 均不隐含它）。它们是独立管理 API，不读写策略文档或旧 `mcp_json` 墓碑，不进入 `GatewayIR`、`config_revisions` 或基座网关渲染配置，不写配置修订、不触发下发、不启动任何进程、不连接任何远端 MCP 服务。ticket 04 仅新增只写秘密绑定端点，无读取明文/解密/回显接口，服务仍固定停用。

| 方法 | 路径 | 成功 | 语义 |
|---|---|---|---|
| GET | `/api/v1/mcp/admin/sources` | 200 | 读取受控运行时当前观察状态与已批准来源目录（只读 catalog；观察结果不入库） |
| GET | `/api/v1/mcp/admin/services` | 200 | 列出已有受管服务草稿 `{items, total}`；来源状态按本次运行时观察计算 |
| GET | `/api/v1/mcp/admin/services/{service_id}` | 200 | 读取一条草稿；不存在 404 |
| POST | `/api/v1/mcp/admin/services` | 201 | 校验批准来源版本、声明参数后创建默认停用的草稿 v1 |
| PATCH | `/api/v1/mcp/admin/services/{service_id}` | 200 | 乐观锁版本保护的草稿编辑；可改 `name/description/source_id/source_version/params`，`version` 必填 |
| PUT | `/api/v1/mcp/admin/services/{service_id}/secret-bindings` | 200 | ticket 04：原子 `set/replace/revoke` 显式秘密绑定动作；请求 `{version, changes[]}`，只返回含脱敏 `secret_bindings[]` 的草稿 |

**来源目录响应**：`{runtime:{capability_enabled, available, runtime_id, simulated, reason, observed_at_ms}, sources:[...], total}`。`source` 字段为 `{source_id, version, kind, publisher, digest, protection_level, availability, unavailable_reason, param_schema, secret_slots}`；`kind` 为 `managed_package | container_image | managed_https`，`availability` 为 `available | unavailable`。`param_schema[]` 为 `{key,label,kind,required,description,default,choices,min_length,max_length,minimum,maximum}`，`kind` 为 `string | integer | boolean | enum`；`secret_slots[]` 为 `{key,label,description,required,format,min_length,max_length}`，目录只返回声明、不接收或返回秘密值。ticket 04 的秘密只能通过下方独立 PUT 按已声明槽位写入，管理面无读取明文、解密或回显接口。

**运行时配置与降级**：`SLIPSTREAM_MCP_RUNTIME_ADAPTER` 默认 `unconfigured`（空/`none` 同义）→ `capability_enabled=false, available=false, runtime_id="unconfigured"`，`reason` 明确说明能力未启用、不会启动本机程序，`sources=[]`。未知/不可用适配器 → 同样禁用并给出不可用原因。仅显式 `fake` 使用内存 `FakeMcpRuntime`：`simulated=true`、`runtime_id="fake-mcp-runtime"`，只返回内置假来源/假观察，不启动进程、不联网，不得在生产当作真实运行时。适配器抛异常时安全降级为 `available=false, sources=[]`，不把原始异常文本当作可展示原因。ticket 03 不交付真实受控运行时适配器。

**草稿响应**：`{id, name, description, source_id, source_version, source_kind, source_publisher, source_digest, source_protection_level, source_state, source_state_reason, params, desired_state:"disabled", version, created_by, updated_by, created_at_ms, updated_at_ms, secret_bindings}`。`secret_bindings[]` 只含当前快照有效绑定的 `{slot_key, binding_version, version_id, updated_at_ms}`，不含明文、密文、可逆掩码或撤销墓碑；新草稿为空数组。`version_id` 是完整强度不可逆 HMAC 版本标识，不是秘密指纹提示。`source_kind/source_publisher/source_digest/source_protection_level/source_state/source_state_reason` 是每次请求对运行时目录的观察投影，不落库，也不推高草稿 `version`；`source_state` 为 `available | unavailable | unapproved`。响应不含 `available`、`can_enable`、秘密值、启动命令/参数/环境变量等执行字段；新登记或编辑后 `desired_state` 始终是 `disabled`，不存在启用/停用/删除/调用接口。

**创建/编辑校验与错误**：
- `POST` body 仅接受 `{name, description?, source_id, source_version, params?}`；`PATCH` 另必须带整数 `version>=1`。其它字段（如 `desired_state`、`enabled`、`cmd`、`args`、`env`、`secrets`、`source_digest`）被顶层 `extra=forbid` 拒绝为 422，不写库；`name` 服务端 trim 后 1 至 128，`description` ≤1024，`params` 必须是对象。
- 来源必须精确匹配运行时当前批准目录的 `(source_id, source_version)`；仅 `availability=unavailable` 的已批准来源仍可保存为停用草稿（不可用原因保留在观察结果）；已撤销/未批准或运行时完全未配置时，保存/重存返回 422 并定位 `source_id`/`source_version`（错误文案提示重新选择已批准版本；其它已有草稿仍可列出）。
- `params` 只允许来源 `param_schema` 声明的键，缺省按模板默认值归一化；逐键按类型（严格整数、布尔、枚举选项）与长度/数值范围校验。校验失败统一 422 `VALIDATION_ERROR`，`details.errors` 为「字段：原因」字符串数组，`details.field_errors` 为 `{字段: 原因}`（顶层字段用 `name`/`description`/`source_id`/`source_version`，模板键用 `params.<key>`），不落库、不追加版本。
- 草稿名称唯一：重名 409 `details={field:"name", value, entity:"MCP 服务草稿", table:"mcp_services"}`。编辑/版本冲突 409 `CONFLICT` 沿用现行 `{entity,id,latest_version,updated_at_ms,your_version}` 形状；`version` 是管理员人工保存的乐观锁，运行时状态观察变化不会产生版本冲突。
- 成功创建追加草稿版本 v1 快照与审计（`entity_type=mcp_service`、分类 `mcp`，action `create`/`update`，`detail` 仅 `result/source_id/source_version/changed_fields`，不记参数值或秘密）；编辑成功后 `version+1` 并追加快照。草稿版本快照的 `version` 是人工保存锁，不等同于秘密绑定版本或运行时发布版本。同来源坐标（`source_id` 与 `source_version` 均不变）编辑把全部绑定行（含撤销墓碑）携带到新快照且不改绑定版本/标签/密文/时间；来源或版本任一变化不携带，并在同一 PATCH 事务按服务撤销**所有快照**的全部仍有效绑定（含跳过版本的历史孤儿），立即墓碑清空密文/`version_id`、逐行写 `revoke_secret` 审计 `reason=source_changed` 并保留原快照/来源/槽位定位，实际撤销至少一行时 `binding_revision` 整批只加一；失败整笔回滚。升级前已有旧快照有效孤儿由迁移 0024 清密文/标签、写系统撤销审计并按受影响服务加一栅栏；降级不恢复。当前新快照无绑定，切回旧来源也不恢复旧值，必须重新设置。

**秘密绑定写入与错误（ticket 04）**：`PUT .../secret-bindings` body 仅接受 `{version, changes}`；`version` 是严格正整数草稿版本，`changes` 1 至 32 项且每项仅 `{slot_key, action, value?, expected_binding_version?}`，其它字段 422。`set` 仅未设置且不带期望版本；`replace` 必须带当前绑定版本与新非空值；`revoke` 必须带当前绑定版本且不接受非空值。值必须是非空、非纯空白字符串并符合已声明模板的格式/长度，全局硬上限 4096；token 类只允许可见 ASCII 非空白，其它文本拒绝 NUL/控制字符。设/替要求当前运行时批准来源精确匹配且模板声明该槽位；纯撤销在运行时未配置/不可用时仍可用。

- 422 `VALIDATION_ERROR`：`details.field_errors` 与 `details.errors` 给出安全原因，已声明槽位用 `secret_bindings.<slot_key>.value` / `.expected_binding_version`，未知或非法槽位用下标 `secret_bindings[<索引>].slot_key`；错误不含原值或可逆提示，不改库、不写审计。
- 绑定 409 `CONFLICT`：`details={entity:"MCP 服务秘密绑定", id, slot_key, reason:"already_set"|"not_set"|"version_mismatch"|"stale_binding", your_version, latest_binding_version, updated_at_ms}`，整批不生效不写审计。草稿版本过期仍返回草稿形状 409 `{entity,id,your_version,latest_version,updated_at_ms}`。
- 成功写入不推进草稿 `version`、不追加草稿快照；每个动作写审计 `mcp_service`/`mcp`/`set_secret|replace_secret|revoke_secret`，中文标签「设置服务秘密」「替换服务秘密」「撤销服务秘密」，detail 仅 `result/slot_key/operation/binding_version/version_id/updated_at_ms`。撤销清空密文与标签、保留绑定版本下限墓碑；重新设置从旧下限加一，陈旧版本替换/撤销被拒绝。
- 完整密码学参数（域隔离标签、AAD、完整标签公式）、迁移 0021、墓碑与来源切换不变量、给 ticket 05 的内部解析边界见 `docs/contracts/mcp-secret-bindings.md`。

**边界与后续票**：ticket 03 的目录与停用草稿、ticket 04 的只写加密绑定与内部解析边界、ticket 05 的生命周期/观察/安全清理（下节 §2.6.2）与 ticket 06 的默认开放消费目录/实时使用授权均已实现；真实受控运行时适配器、真实注入/工具调用转发与 ticket 07 的受限受众编辑/收窄由后续票独立交付。不得把秘密明文加进草稿参数、快照、响应、审计或配置修订，也不得借本管理面把 MCP 重新接入策略/IR/网关配置。历史 `/api/v1/mcp-servers` 三接口仍为 410 `ENDPOINT_RETIRED`（见上表）。

### 2.6.2 受管 MCP 消费侧目录与实时使用授权（ticket 06）

完整契约（字段、拒绝类别表、失败关闭顺序、审计与给 ticket 07 的共享点）见 `docs/contracts/mcp-use-authorization.md`；两接口均不进入 `GatewayIR`、策略文档、`config_revisions` 或基座网关渲染配置，不修改业务状态，不实现真实工具调用转发/启动器；本票不新增最终用户前端页面。

| 方法 | 路径 | 认证/权限 | 成功 | 语义 |
|---|---|---|---|---|
| GET | `/api/v1/mcp/catalog` | 当前已认证且活跃的登录会话 + 当前实时 `mcp:use` | 200 `{items,total}` | 只列当前主体可用且运行时对当前持久版本新鲜就绪的服务与当前报告工具；最小公开投影只含 `id/name/description/source_publisher/source_version/ready/tools[{name,description,input_schema}]`；不返回参数、秘密绑定/密文、命令/环境、内部地址、runtime ref/代际或管理状态；运行时离线/故障/过期/未配置/停用/待清理/来源失效应为空 `{items:[],total:0}`；匿名 401、去权/仅 `mcp:manage` 403、停用/删除账号 401 |
| POST | `/api/v1/mcp/runtime/use-authorizations` | **仅受控运行时服务凭据** `X-Slipstream-Mcp-Runtime-Token`（部署配置 `SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN`，至少 32 个可打印 ASCII 非空白字符，默认缺失即能力禁用；常量时间校验；不使用 cookie/普通会话；无凭据 401、弱/缺失部署密钥 503） | 200 决策信封 | body 必须显式 `final_user_id/service_id/tool_name/correlation_id`（`extra=forbid`）；每次读当前账号活跃/当前角色权限联集 `mcp:use`/服务 enabled+cleanup none/来源有效/当前版本新鲜 ready/工具在当前可信报告；任何一步不满足、运行时超时/异常/不可用/报告不明确均拒绝；返回 `{allowed,decision,reason_code,final_user_id,service_id,tool_name,correlation_id,decided_at_ms}`；仅 `allowed is True` 允许；无允许缓存；重复查询幂等且不写业务状态 |

稳定有限类别（`McpUseReasonCode`）：`allowed`、`unauthenticated`、`account_inactive`、`use_permission_missing`、`service_not_found`、`service_disabled`、`not_in_audience`（06 预留、07 返回）、`source_unavailable`、`runtime_unavailable`、`service_not_ready`、`tool_not_found`、`authorization_unavailable`。内置 `admin/reseller/customer` 默认均有 `mcp:use` 且 06 全部服务为默认开放 `all_active_users`；`mcp:manage` 不隐含 `mcp:use`、`mcp:use` 不授予任何管理权或审计读取。运行时凭据不能调用管理/消费/审计接口，管理员/普通用户会话不能调用运行时授权查询，运行时身份或请求体伪造身份字段不能当最终用户绕过。

授权决策写 `audit_logs`：`action=authorize_use`（标签「授权使用受管服务」）、`entity_type=mcp_use_decision`（现有 `mcp` 分类、目标显示服务名称）、`actor` 为最终用户、`detail` 仅 `allowed/correlation_id/decision/final_user_id/reason_code/service_id/tool_name`；时间取审计行 `created_at_ms`，不含秘密/密文/凭据/原始异常/工具入参/参数值。只有现有 `audits:read` 可读（内置 customer/reseller 与普通 `mcp:use` 不可读）；保留沿用 `audit_retention_days`；审计写入失败时失败关闭 `authorization_unavailable` 且不 500 泄漏。

### 2.7 GET /api/v1/connection
权限：任何有效登录（不要求 settings:read，客户也能看接入信息）。返回统一网关连接地址：

```json
{"base_url": "", "configured": false, "default_port": 3600,
 "endpoints": ["/v1/chat/completions", "/v1/models", "/v1/embeddings", "/v1/rerank"],
 "updated_at": "", "editable": true}
```

- `base_url` 为运营设置 `gateway_base_url` 的显式配置值，空串=未配置（前端回退当前 host+3600）；
- `endpoints` 为服务端下发的基座网关端点清单。W6 ticket 04（ADR-029）起该清单与 `default_port`
  只来自适配器 `client_contract()`（端点声明顺序即适配器声明顺序），系统层不硬编基座网关端口与路径；
- `editable` 表示当前账号是否持有 `settings:write`（决定设置页能否改此键）。

### 2.8 GET /api/v1/system-status（W6 ticket 08）
权限：任何有效登录（不设权限键，收紧会让成员端轮询 403 并刷查询失败）。响应**按调用者子树裁剪**
（审计第 2 波 A13 / ADR-072）：内置全局管理员仍拿到每日状态检查结果与当前提醒（以及 runtime /
startup / jobs / usage_pull 全局块）：

```json
{"checked_at": "2026-11-21T09:00:00+08:00", "backend_version": "0.1.0",
 "checks": {"config_hash": {"status": "ok|unknown|mismatch", "expected": "…", "actual": "…", "detail": "…"},
            "frontend_version": {"status": "…", "expected": "…", "actual": "…", "detail": "…"}},
 "notices": [{"check": "config_hash", "title": "配置未生效：基座网关运行版本与最新配置不一致",
              "detail": "期望 …；实际 …；检查时间 …。", "notified_at_ms": 1, "notified_at": "…"}]}
```

- 检查项 `config_hash`：活跃配置 revision hash 与基座网关运行 hash 比对；拿不到运行 hash 报
  `unknown`（不误报也不清除既有问题）。
- 检查项 `frontend_version`：后端版本与前端构建 `app-version` meta 比对。
- `notices` 是当前活跃问题的提醒列表（按通知时间倒序）；同一问题 24 小时内去重，恢复后再次
  提醒；提醒持久化在 `app_settings`，用户平台重启不失效。通知中心轮询本端点，页面不阻塞。
- **成员视图（ADR-072）**：客户/分销商仍 200 且字段名不变，但 `checked_at=""`、`checks={}`、
  `notices=[]`、`startup=null`、`jobs=[]`、`usage_pull` 各计数/时间/状态/间隔为空串或 0；`runtime`
  只返回 `config_state="unknown"`、`config_state_label="无法确认"` 的中性占位（不返回探测版本、
  `last_error`、检查时间、上次下发确认或推送时间）；`backend_version` 仍为用户平台版本。部署级
  故障、跨租户运行态、全局自检/任务/配置错误与详情不向成员返回。
- 同口径：`GET /api/v1/gateway/runtime` 对成员保留字段但 `adapter=""`、`ir_version=""`、
  `data_plane_port=0`，其余字段与中性 runtime 一致；`GET /api/v1/connection` 的连接地址/端口/端点
  是客户端接入契约，不在此收缩范围（仍只要求登录）。`GET /api/v1/bootstrap` 的 `gateway` 块对
  成员使用同一中性 runtime（全局管理员的 `gateway` 仍等于去掉三个部署细节键后的 `/gateway/runtime`）。

### 2.9 GET /api/v1/notifications、GET /api/v1/notifications/count（ADR-072 子树隔离）
权限：任何有效登录（无额外权限键；响应与计数/未读 id 均按调用者可见范围生成）。字段形状与分页
信封不变：列表 `{items, total, total_capped, next_offset, unread_count}`，计数
`{unread_count, unread_ids}`；`total`/`unread_count`/`unread_ids`/分页只基于当前调用者可见的条目。

- **内置全局管理员**：保持全局视角，继续收到全部配置失败/配置未生效、基座网关离线、后台任务
  失败与日志回流异常、全站余额停用、全站待补价、对账漂移、归属缺失、汇率缺失等运维/全局通知。
- **客户 / 分销商（成员）**：只生成与自身资源相关的通知：`billing:balance_suspended` 只统计
  并列出自己（客户）或自己及下级子树（分销商）中余额低于停用线且仍有 active 密钥的用户，名称样本
  与总数都只覆盖该范围；`billing:unpriced` 只统计归属到自己/子树用户（`charge_user_id` 在可见
  范围内）的待补价用量事件，模型名样本与条数仅来自这些事件，未归属事件只有管理员可见。配置/网关/
  任务/对账/归属/汇率/回流等部署级或全局通知不向成员生成或返回（即使登录即可调用），不泄露他
  人用户名、模型名、部署路径/端口/错误摘要；成员通知链接指向其可访问页面（客户余额通知
  `/settings/spend`、待补价通知 `/logs?window=30d`；管理员保持原链接）。
- **缓存**：通知缓存按 `(principal, role, permissions, visible_ids)` 分键（全局管理员单独键），
  成员不会命中全局或其它角色/租户的缓存；失效仍是全局清空。
- **无公告新模型**：ADR-072 第 3 条所述“全员公告”当前没有对应数据模型/接口，本次不新造公告
  功能，也不把全局运维内容混进成员通知或运行态。

## 3. 资源管理

### 3.1 厂商 vendors（已移除，ADR-030）

厂商域整体退役（W7 t03）：`vendors` 表、`vendors:read/write` 权限键与 `/api/v1/vendors`
路由全部删除，上游即接入实体。旧地址按项目路由策略返回：GET 404（落 SPA 兜底）、
其他方法 405。

### 3.2 上游 upstreams
| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | /api/v1/upstreams | upstreams:read | 列表；每项含 `has_api_key`（由密钥行数量派生，`has_api_key == key_count > 0`；只统计 `upstream_keys` 行，**不再回退退役的 `upstreams.api_key_enc` 镜像**，未迁移旧库返回 false/0；该迁移脚本已在 W7 删除，旧库直接用 W10 基线重建）、`key_count`、`model_count`、`last_probe` |
| POST | /api/v1/upstreams | upstreams:write | body {name?, alias?, base_url, api_style, api_key, transforms?, max_buffer_bytes?}；命名规则见下 |
| GET | /api/v1/upstreams/{upstream_id} | upstreams:read | 详情（含密钥数、模型数、最近探测、`api_style_source`） |
| PATCH | /api/v1/upstreams/{upstream_id} | upstreams:write | 可改 name/base_url/api_style/enabled；`name` 可选（缺省或空白=不改名，显式改名重名 422）；api_style 同创建一样接受 `auto`，落库前解析为具体风格。审计 A14：显式改名在同一事务把该上游全部**仍受管的直连自动别名**迁移到新规范名 `<新上游名>/<模型名>`（保留别名 id、成员目标与归属键，递增公开模型 `version`；旧 URL 不再下发），custom/手改/手建公开模型不动；任一目标名已被占用则 409 CONFLICT（`details.name/public_model_id`）并回滚上游名与全部别名迁移 |
| DELETE | /api/v1/upstreams/{upstream_id} | upstreams:write | 被 `model_targets` 引用时 409，不级联 |
| GET | /api/v1/upstreams/{id}/keys | upstreams:read | `{items, limit: 20}`；只回 masked/key_suffix 与每把的 `last_test`/`last_test_at_ms`，不回明文；密钥平权无主备（ADR-026） |
| POST | /api/v1/upstreams/{id}/keys | upstreams:write | {label, api_key}；重复密钥 409；超过 20 把 409；每把密钥渲染为一个独立 AG 上游（`{upstream_id}#{seq}`） |
| PATCH | /api/v1/upstreams/{id}/keys/{key_id} | upstreams:write | 仅改 label；`is_primary` 已废，请求携带即 422（schema extra=forbid） |
| DELETE | /api/v1/upstreams/{id}/keys/{key_id} | upstreams:write | 最后一把 409「至少保留一把密钥；如需停止调用请直接停用上游」 |
| POST | /api/v1/upstreams/{id}/keys/{key_id}/replace | upstreams:write | {label?, api_key}；原子替换，旧值立即失效、列表位置不变、只下发一次配置；相同/重复值 409 |
| POST | /api/v1/upstreams/{id}/keys/batch-delete | upstreams:write | body {ids[]}；**整批成败（W8）**：任何一把不存在、或这批会把密钥删光（至少保留一把，如需停止调用请直接停用上游）→ 409 CONFLICT「批量删除密钥没有执行，一把都没有删：…」，`details.items` 列出失败条目，一把都不删；全部可删才逐把删除并返回 `{items:[{key_id, ok:true}], deleted}` |
| POST | /api/v1/upstreams/{id}/keys/test | upstreams:write | body {api_style?}；逐把按 base_url 发最小鉴权请求，返回 `{items:[{key_id, ok, status_code, latency_ms, error}]}`；结果落每把的 last_test_json/last_test_at_ms |
| POST | /api/v1/upstreams/{id}/test-connection | upstreams:write | **整体连通性探测**：8s 超时，写 `upstream_probes`；返回 kind/status/http_status/latency_ms/model_count/tested_at_ms + 协议探测三字段（见下）。与逐模型「模型探测」不同（见下一行） |
| POST | /api/v1/upstreams/{id}/models/probe | upstream_models:write | **模型探测（W9）**：body `{model_id?, model_ids?: string[≤200]}`（`extra=forbid`）；逐模型经基座网关以自动公开名 `<上游>/<模型>` 和操作人自己的第一把有效连接密钥发一次非流式 chat（`hi`、`max_tokens=16`、单模型 60s），请求经 AG 鉴权/路由并写用量日志；返回 `{upstream_id, key_id, pulled_events, items:[{model_id, model, public_model, ok, status, latency_ms, error_type, message, usage}]}`。不再管理面直连上游、不再写私有 probe 表。 |
| GET | /api/v1/upstreams/{id}/models/test-results | upstream_models:read | **模型测试结果（W9）**：按操作人自己的第一把有效连接密钥与公开模型名从 `gateway_usage_events` 取每模型最近一条，返回 `{upstream_id, items:[{model_id, model, public_model, ok, status, latency_ms, started_at_ms, input_tokens, output_tokens, error}]}`；无日志时该模型省略（日志尚未拉取时可能暂时为空）。 |
| POST | /api/v1/upstreams/{id}/discover-models | upstreams:write | **模型拉取**：拉取候选模型清单，不自动建记录；响应同样带协议探测三字段 |
| POST | /api/v1/upstreams/{id}/import-models | billing:cost、upstreams:write | body {names, model_type}，创建缺失的上游模型；立即按已存 models.dev 快照对新建模型只填空兑入（可能写进价），故另需 `billing:cost` |
| PATCH | /api/v1/upstreams/batch | upstreams:write | body {ids, action: enable\|disable\|delete}；逐项处理，被引用的删除单独失败 |
| GET | /api/v1/upstreams/{id}/transforms | transforms:read | 返回 `{upstream_id, transforms}`，transforms 为 4 段规则（另含参数表达式 `request_params` 与两个直通键 `request_body_raw` / `response_body_raw`，空则不出现该键）或 `null` |
| PUT | /api/v1/upstreams/{id}/transforms | transforms:write | 整体替换 4 段规则；同段结构化行与直通文本同时非空 422「该段只能二选一」，出现 `response_body_raw` 即 422（响应体改写只在网关策略 › 流量策略 › 全局改写规则里生效） |
| POST | /api/v1/upstreams/{id}/transforms/preview | transforms:read | body 为 4 段完整规则（另含直通键；本段用草稿覆盖）→ `{upstream_id, before, after, skipped, notes}`；直通段不求值但 `after` 里原样出现这段文本；不落库 |
| POST | /api/v1/upstreams/{id}/transforms/sample | transforms:read | **样例回放**：body `{transforms, request:{headers, body}, response:{headers, body}}`（`extra=forbid`，body 任意 JSON）→ `{upstream_id, before, after, diff}`；`diff` 为 `{segment, kind, path, op, before, after}` 字段级差异。用同一 codec 在内存中应用当前草稿规则，不访问上游、不落库、不写审计 |

权限对照（易写错，ticket 17 核对）：`test-connection`、`keys/test`、`discover-models`、`import-models`、上游 `batch` 都是 `upstreams:write`；逐模型 `models/probe` 是 `upstream_models:write`（权限注册表注释里的 `model_write` 即该键，ticket 05）；`transforms` 为 `transforms:read` / `transforms:write`；上游密钥 CRUD 为 `upstreams:write`。

**上游密钥审计（审计 D14 / R23）**：`POST /keys`（`add_key`）、`PATCH /keys/{key_id}`（`update_key`）、`DELETE /keys/{key_id}`（`delete_key`）、`POST /keys/batch-delete`（`batch_delete_keys`）、`POST /keys/{key_id}/replace`（`replace_key`）与 `POST /keys/test`（`test_keys`）的审计 `actor` 一律取当前操作人的 `principal.username`（不再落空串）；`entity_type=upstream`、`entity_id=上游 id`，`detail_json` 保持原有 `key_id` / 新 `key_id` / `deleted[]` / 探测计数格式。权限/业务校验失败（重复、缺失、最后一把、非法范围等）不写审计、不改密钥行；服务层 `actor` 为必填非空关键字参数，空/纯空白在首次写入前被拒绝，脚本与夹具只显式传系统 actor。

**上游与模型管理审计归责（D14 / R23 相邻残留）**：除密钥外，所有会写审计的上游/模型管理动作的 `actor` 也统一取当前操作人的 `principal.username`（不再落空串或 `principal.admin_id`）：
- 上游：创建 `create`、更新 `update`、改写规则 `set_transforms`、模型拉取 `probe_discover`、模型导入 `import_models`、批量启停/删 `enable`/`disable`/`delete`、单删 `delete`；`upstream_ops.probe(kind="test")` 的 `probe_test` 也走同一规则（旧 `POST /upstreams/{id}/test-connection` HTTP 路由已退役，不在当前接口面）。
- 模型/公开模型：上游模型创建 `create`、删除 `delete`（含 `PATCH /upstream-models/batch` 的 delete 分支），公开模型创建 `create` 与成员写入 `replace_targets`、删除 `delete`（含 `PATCH /public-models/batch` 的 delete 分支），models.dev 兑入/绑定/解绑 `adopt_modelsdev`/`unbind_modelsdev`。enable/disable/cooldown/release 等未写审计的路径保持不新增动作、不改变业务/版本语义。
- 服务层 `crud.create_upstream/update_upstream/set_upstream_transforms/create_upstream_model/create_public_model/replace_public_model_targets/delete_upstream_model/delete_public_model`、`upstream_ops.probe/import_models/delete_upstream/batch_upstreams`、`model_batch.apply_model_batch`、`models_dev.adopt_all` 的 `actor` 一律为必填非空关键字参数；空串或纯空白在任何落库、审计、网络探测或远端快照拉取之前抛 `ValueError`。内部系统任务/脚本显式传系统 actor（如 `job:models_dev_sync`、seed），HTTP 请求失败（校验/权限/冲突/404）不新增审计且不改变既有业务/版本字段。用户创建 `crud.create_user` 与可用性规则创建 `crud.create_availability_rule` 同样要求显式非空 `actor`（ADR-104）：前者先守卫再验余额币种/字段并落 `create/user` 审计，HTTP 新建用户传 `principal.username`；后者先守卫再校验规则范围/落 `create/availability_rule` 审计，seed 显式传运营/系统 actor。

命名（ADR-023 #6 + ADR-030）：

- 名称取值顺序：请求带 `name` 用请求值（重名 422，与其他实体一致）；未带时由 base_url 生成：
  取 host:port，`www.abc.com:8080` → `www-abc-com-8080`（http/https 默认端口 80/443 去掉、
  非 [a-z0-9] 字符折叠为 `-`、重名追加 `-2`/`-3`）。
- `alias` 为仅展示的显示名（≤255，可空，ADR-030 新增；UI 归 t04）：不参与命名唯一性与路由，
  永不进入基座网关。

协议自动探测（工单 C，向后兼容）：

- `api_style` 输入接受 `"auto"`（永不落库）：探测顺序 openai_chat(/v1/models) → openai_responses(/v1/responses
  最小探测) → anthropic_messages → gemini（密钥走 `x-goog-api-key` 头，不进 URL）；全部未命中 422，details 带
  `protocol_source: "auto"` 与逐协议 `probe_steps`。
- discover / test-connection 响应在既有字段之上新增 `protocol`（解析出的协议，失败为 null）、`protocol_source`
  （`auto` | `manual`）、`probe_steps`（每步协议/判定/降级说明）；
- 上游详情新增 `api_style_source`：当前 api_style 的来源（`auto`=最近一次自动探测结果与库中一致，否则 `manual`）。

改写规则的两条边界（与 §2.6 的 `transforms_defaults` 同源）：

- `body` 路径**不设白名单**，含 `model` / `stream` 在内都可改，风险由管理员承担（W2）；
- 系统默认动作只有两条响应头 `delete`（`server`、`x-powered-by`），不再注入 `response.code < 400`
  的响应体默认条件（W1）；
- 请求体段与响应体段可整体切到「原始改写直通」（票 211 / 217，ADR-067）：`request_body_raw` /
  `response_body_raw` 是整段表达式（空则不写该键），与该段结构化行二选一；平台只做 JSON 结构校验，
  语法由网关预检把关。头两段不提供直通；请求体直通在模型级与全局级都可用，响应体直通只在全局级
  提供（上游详情页改写编辑器保存即 422「响应体改写只在网关策略 › 流量策略 › 全局改写规则里生效」），
  且响应体改写只对非流式请求生效。

### 3.3 模型三层
| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET/POST | /api/v1/upstream-models | GET `upstream_models:read`；POST `billing:cost`、`upstream_models:write` | 上游模型列表/创建；创建时成本/倍率随载荷落库且立即兑入 models.dev 空键 |
| PATCH | /api/v1/upstream-models/{id} | billing:cost、upstream_models:write | 上游模型保存（乐观并发 `version` 不匹配 → 409）。在原有字段外新增：`params_source` 仅 `manual`/`models.dev`，且必须与 `parameters` 同现（携带时改 parameters 以 payload 为准，保留 models.dev 来源；未带沿用旧 manual 语义，无变化保存不翻；显式 `manual` 手改保存来源 manual）；`modelsdev_provider`/`modelsdev_model` 任一出现即按绑定对处理，`None` 归一为空串：成对非空只接受库内 stored snapshot 已存精确条目（否则 404，不联网），只一个非空 → 422 VALIDATION_ERROR，都空 = 显式解绑。参数/四桶成本/来源/绑定/版本推进同一事务原子提交，校验失败/版本冲突不部分落库；`enabled`/`cooldown_until_ms` 等原有字段即时生效语义不变 |
| GET/POST | /api/v1/public-models | GET `public_models:read`；POST `public_models:write`（body `targets` 非空时另需 `model_targets:write`） | 公开模型（PublicModel，别名层）；创建可带初始 targets（与 PATCH 对称：非空 targets 在落库/审计/下发前校验独立成员权限），保存后按同一事务规则校验成员 |
| PATCH | /api/v1/public-models/{id} | public_models:write；body 含 `targets` 时另需 model_targets:write | **单事务整页保存**（W5 票 12）：`name / routing_mode / note / enabled / targets` 一次提交。`targets` **缺省=成员不变；给定=全量替换**（`null`/`[]` 最终 0 成员 → 422，`require_members`）；`targets` 键存在才要求 `model_targets:write`；body 携带 `cooldown_until_ms` → 422「公开模型不支持冷却：冷却只属于上游模型（ADR-025）」；`enabled` 变更触发写后立即下发（reason `model-enable`/`model-disable`，`on_failure=keep-booked`）；响应 body 顶层带 `window_skip`（启用命中周期窗口时 `{rule_ids, skip_until_ms, message}`，否则 null）。按最终状态校验（至少一个成员、去重、conditional 兜底末位、priority 顺序），失败整体回滚。旧 `PUT /api/v1/public-models/{id}/targets` 已删除，不保留别名。审计 A14：自动别名改 `name` 或把成员改成非原单目标（如多成员组合/替换目标）即解除稳定归属成 custom，之后上游/模型改名、启停连带、删除同步不再触碰它；仅 `enabled`、`note` 等保存不改归属（仍为受管直连的 public/internal） |
| GET | /api/v1/model-targets | model_targets:read | 目标（priority/weight/enabled） |
| PATCH/DELETE | /api/v1/model-targets/{target_id} | model_targets:write | 改 priority / enabled，或删除（PATCH 不接受 weight，weight 只在创建时给定） |
| PATCH | /api/v1/upstream-models/batch | upstream_models:write | body `{ids:[...], action:"enable"\|"disable"\|"delete"\|"cooldown"\|"release", cooldown_until_ms?}`；`cooldown` 必须给 `cooldown_until_ms`（否则 422）；返回 `{action, changed:[id], missing:[id], failed:[{id, code, message, details}], window_skipped?}`（`enable` 时逐行给出被跳过的周期窗口 `[{id, rule_ids, skip_until_ms, message}]`）。冷却互斥命中行只进 `failed[]`，整批不失败（ADR-027）；`delete` 是整批成败：任何一行删不掉或已不存在 → 409 CONFLICT，一行都不删，`details.failed`、`details.missing` 列明（ADR-027 修订注记） |
| PATCH | /api/v1/public-models/batch | public_models:write | 同结构，但 `action` 只接受 `enable`\|`disable`\|`delete`；`cooldown`/`release` → 422「公开模型不支持冷却：冷却只属于上游模型（ADR-025）」；`delete` 是整批成败：任何一行删不掉或已不存在 → 409 CONFLICT，一行都不删，`details.failed`、`details.missing` 列明（ADR-027 修订注记） |
| POST | /api/v1/upstream-models/{id}/adopt-modelsdev | billing:cost、upstream_models:write | **从 models.dev 兑入单条**（W4-H，W11 起缓存优先）：先读库内 `model_dev_snapshots`（本地还没有快照时才单次拉取，失败按 no-match 返回 200），按模型名匹配（先统一规范化：trim/去前导 `~`/casefold/取最后 `/` 后的 v-id basename；优先规范名精确全组→否则边界感知前缀家族回退（后继须为 `- _ . : @` 或空格；反向只取最长较短基名对应精确行）；**有手动绑定时直接用绑定条目**，见下；未绑定定价取全组市场 median，见下），**只填空键**（0/False/默认单模态/NULL 进价视为空，手改永不覆盖；可写入空进价故需 `billing:cost`）→ `AdoptModelsDevResult {id, name, matched, status, provider, model, refreshed, results{键→filled\|skipped-manual\|skipped-no-fx\|no-match}, filled[], params_source}`（skipped-ambiguous 仅保留历史兼容，不再产生） |
| POST | /api/v1/upstream-models/adopt-modelsdev | billing:cost、upstream_models:write | **同步 models.dev（批量）**（W4-H）：全部上游模型一次兑入，返回 `{refreshed, snapshot{providers,models,fetched_at_ms}, total, matched, filled_models, filled_keys, no_match, items[]}`；控制台「同步 models.dev」按钮与每日 job（`models_dev_sync`，SLIPSTREAM_JOBS_ENABLED=0 可停）共用同一服务；会填空进价故需 `billing:cost` |
| GET | /api/v1/upstream-models/modelsdev-status | upstream_models:read | **库内 models.dev 快照摘要**（W4-H）：只读 `model_dev_snapshots`、不发网络请求 → `ModelsDevSnapshotStatus {models, providers, fetched_at_ms}`；`fetched_at_ms=0` 表示从未同步，控制台工具条据此显示「上次同步」|
| GET | /api/v1/upstream-models/modelsdev-candidates | upstream_models:read | **搜索 models.dev 快照条目**（W11）：只读 `model_dev_snapshots`、不发网络请求；`q` 按空白分词，所有词都要出现在 `model + provider + name` 里；排序「model 全等 > 前缀 > 子串 > 其它，短名优先」；`limit` 1..50（默认 20）→ `ModelsDevCandidatesOut {items[{provider, model, name, max_input_tokens, max_output_tokens, input_types[], output_types[], tool_call, reasoning, cost_input_usd, cost_output_usd}], total, fetched_at_ms}`；`fetched_at_ms=0` 表示本地还没有快照，需先「同步 models.dev」|
| POST | /api/v1/upstream-models/{id}/modelsdev-draft | billing:cost、upstream_models:write | **单模型抽屉只读预览**（不落库、不记审计、不推进版本/updated_at、不生成 apply/revision、不写/刷新快照、不联网）：body `ModelsDevDraftIn {provider?: string="", model?: string=""}`（extra forbid，长度 ≤64/255）；两字段都空=按模型名自动匹配并以草稿未绑定**覆盖** server row 持久绑定，都非空=按显式绑定预览且该精确条目必须存在于库内 stored snapshot 否则 404，只给其一 → 422。只对临时克隆行调用 `_adopt_item`（沿用正报价 median、仅填空、绑定整行报价、0 留 NULL/手填永不覆盖）；返回 `ModelsDevDraftOut` 继承 `AdoptModelsDevResult {id,name,matched,status,provider,model,refreshed=false,results,filled,params_source}` 并新增 `parameters`、四桶成本 API 字符串 `cost_input_per_1m/cost_output_per_1m/cache_read_per_1m/cache_write_per_1m`（`pricing.micro_text`，可为 null）、`modelsdev_provider/modelsdev_model` 为草稿拟用绑定；未匹配仍返回当前行 parameters/costs/binding 稳定形状（`no-match`/`binding-missing`）。抽屉流程只走 draft 预览 → 本地草稿 → 底部保存 PATCH，不调用旧即时保存端点 |
| PUT | /api/v1/upstream-models/{id}/modelsdev-binding | billing:cost、upstream_models:write | **手动绑定 models.dev 条目并立即兑入**（W11）：body `{provider, model}`，快照里没有该精确条目 → 404（不做模糊猜）；写入 `upstream_models.modelsdev_provider/modelsdev_model` 后按该条目兑入空键（显式绑定只取该 `(provider, model)` 精确行整行报价，仅自动写严格 >0 报价，缺桶或 0 报价保持 NULL、不写 0，不走未绑定 median；可能写空进价故需 `billing:cost`），响应同单条 adopt（`AdoptModelsDevResult`，`status` 为 `filled`/`skipped-manual`/`nothing-to-fill`）；之后单条/批量/每日兑入都优先走绑定；写后立即下发（reason `modelsdev-bind`）|
| DELETE | /api/v1/upstream-models/{id}/modelsdev-binding | upstream_models:write | **解除手动绑定**（W11）：只清两列，已写入的参数与来源不回滚；不改成本/参数，不需要 `billing:cost`；之后兑入回到按模型名匹配。返回整行 `UpstreamModelOut`；记审计 `unbind_modelsdev` |

W4-H 兑入语义：

- 参数来源徽章：upstream-models 列表/创建/PATCH 出参新增 `params_source`（`manual`=人工录入 / `models.dev`=最近一次兑入填过空键；旧 PATCH 未带 `params_source` 且真改参数块仍翻回 manual，无操作保存不翻；抽屉保存可显式带 `params_source=manual|models.dev` 且须与 `parameters` 同现，携带时以 payload 为准，保留 models.dev 来源，显式 manual 手改保存来源 manual）。
- 单模型抽屉手动保存（2026-12-28 用户裁定）：兑入/选绑定/改参/改价都只改本地草稿；预览只调 `POST /api/v1/upstream-models/{id}/modelsdev-draft`（纯读；不落库/审计/版本/apply/快照、不联网），只有点击保存的 `PATCH /api/v1/upstream-models/{id}` 才把 `parameters` + `params_source` + 四桶成本 + `modelsdev_provider/modelsdev_model` 一次性写入（同一乐观并发事务；非法/冲突不部分持久化）。显式解绑在 PATCH 传空串对或 null 对。
- 兼容保留旧 `POST /api/v1/upstream-models/{id}/adopt-modelsdev`（即时兑入并保存）、`PUT/DELETE /api/v1/upstream-models/{id}/modelsdev-binding`（立即绑定/解绑）和批量同步 job；它们不属于抽屉保存流程，仅供兼容/自动化/每日 job 使用，抽屉不得调用。
- models.dev 价格是 USD/1M；W9 起直接写入 USD 进价账本，**不再按 `fx_snapshots` 换算成 CNY**，无汇率也可写；`skipped-no-fx` 仅保留为历史契约状态，正常 flow 不产生。
- 四桶成本（输入、输出、缓存读取、缓存写入）口径（2026-12-28 用户再次明确的 models.dev 市场中间价规则，取代旧同源 provider 锚定/逐桶 max）：
  - 显式绑定仍是精确 `(provider, model)` 整行报价；绑定后的自动兑入同样只写严格大于 0 的报价，缺桶或 models.dev 仅 0 的桶保持 NULL/`skipped-manual`（不写 0、不借别家），绑定消失仍返回 `binding-missing`、不回落名称匹配。
  - 未绑定自动定价按模型名匹配全部同族 provider 行作为市场样本：规范化 trim→去前导 `~`→casefold→取最后 `/` 后的 basename；优先级为规范名精确全组（大小写/namespace 镜像都纳入）→ 否则正向边界前缀家族（`norm.startswith(query+分隔符)`，分隔符 `- _ . : @` 或空格，非空取并集）→ 否则反向最长较短规范名前缀对应的精确行（如 `muse-ember-1.1:free` 只取 `muse-ember-1.1`，不并入 `muse-ember`）。精确存在不扩张；无分隔符边界的子串不匹配。返回元数据 provider/model 取确定性首行（最丰富→provider→model），不是价格来源选择。
  - 每桶**独立**取全组正报价的 Decimal median：仅非布尔、有限、严格大于 0 的数值参与；models.dev 显式 0 不参与且不自动写入（仅 0/缺桶保持 NULL/`skipped-manual`，用户要免费桶自行手填 0）；奇数取中位，偶数取中间两值算术平均；结果经 `validate_cost` ROUND_HALF_UP 转 micro。某桶无正报价保持 NULL/`skipped-manual`，不影响其他桶；全部缺失同样 NULL。
  - 已手填/已有非空（含手填显式 0）永不覆盖，只补 NULL；用户 2026-12-28 已确认：没填才自动填、已有非空保留，不自动重算/刷新已有值。手填 0 只保留该桶，不会过滤其他空桶的样本：所有匹配行的正报价仍参与各桶 median。provider clue、已有价格锚定与旧 max 均不再影响价格；`_order_group` 仅保留给参数合并顺序。`skipped-ambiguous` 仅保留 API/web 兼容，未绑定定价不再产生。
- 每日 job：`l07_jobs/models_dev_sync.py`（24h）拉快照+自动兑入，失败保留旧快照并记 warning。
- W11 起模型兑入缓存优先：单条「从 models.dev 兑入」只读库内快照（无快照才联网一次）；新建/导入上游模型时立即用库内快照自动兑入空键（不联网）。真正拉取 models.dev 的只有工具条「同步 models.dev」（批量端点）与每日 job，快照文件在 `<state_dir>/models-dev.json`。
- W11 手动绑定：名称匹配不上的模型可在上游模型抽屉「手动指定条目」，搜索本地快照并选中目标条目（如厂商改名后的 `nvidia/...`）。绑定的 `(provider, model)` 存在 `upstream_models.modelsdev_provider/modelsdev_model`，优先于名称匹配，且单条/批量/每日兑入都继承；快照更新后绑定条目消失时，兑入返回 `status=binding-missing`，参数不动并提示重新选择（ADR-051）。

### 3.3.1 用户侧模型参数（W4-H）
| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | /api/v1/my/models | 仅登录会话 | 登录用户可查**所有启用中的公开模型**的参数合集：`[{name, model_type, parameters{9 键规范块}, sources[]}]`，成员按 priority 升序合并（首个启用成员打底，后者只填空键）。**不含任何成本/倍率/价格键**；演练场参数面板与「我的」页消费 |

批量语义：`changed` 是实际处理到的 id，`missing` 是不存在的 id（不报错、不中断），整批一次提交；`delete` 例外（W8）：整批成败：任何一行删不掉（仍被人工公开模型引用）或已不存在 → 409 CONFLICT，一行都不删，`details.failed`、`details.missing` 列明（ADR-027 修订注记）。

**上游开关与公开模型版本（审计 A16 / R20）**：上游模型单条 PATCH 或批量 `enable`/`disable` 连带修改受管直连自动公开模型的 `enabled`（同时维护 `disabled_by_upstream`）时，在同一事务内原子递增该公开模型的 `version`；持连带变更前 `version` 的公开模型 PATCH 返回 409 CONFLICT 且不覆盖 `enabled`/`note`。操作员手动关闭的受管直连（`disabled_by_upstream=false`）往返上游开关时保持关闭且不产生无变化的版本推进；已改造成 custom 的别名不受连带也不递增版本。

不变量（`api/src/l02_domain/validation.py` + 渲染器双重校验）：每个公开模型至少一个启用目标；
failover 目标 `priority` 为正整数（升序优先，同值=同层）；weighted 目标 `weight` 为正整数，
表示**相对比例**（不归一化）；权重链**按 IR 顺序**渲染、不按权重排序（W4）；关闭/冷却目标不渲染。

### 3.4 用户、余额、连接密钥（UI 名；后端 /api/v1/api-keys）
| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET/POST | /api/v1/users | users:read / users:create/update/delete | 用户列表/创建 {name, username?, password?, role?, parent_user_id?, balance_micro?, currency?}；`currency` 仅接受 `USD`（默认 USD，A07：非 USD 即使 balance_micro=0 也 422，整个建号请求不落）；**写入非零 balance_micro 还需 `billing:credit`（仅 users:create 时整个请求 403）**；**balance_micro > 0 时必须带请求头 Idempotency-Key**：缺失 422，同键同体重放返回同一用户与同一 initial_password、不重复建号或入账（同键换体 409） |
| PATCH | /api/v1/users/batch | users:update（启停）；billing:credit（action=topup） | 批量启用/关闭/充值 {ids（1 至 200 个）, action: enable\|disable\|topup, amount_micro?, currency?, note?} → {action, changed, missing, failed}：`currency` 仅接受 `USD`（默认 USD，A07；批量充值非 USD 422 不落任何用户/幂等/配置）；逐条生效并逐条回执，根用户不可停用；充值按每位用户各加同一金额，一次下发（reason=balance-topup-batch）；**action=topup 必须带请求头 Idempotency-Key**：缺失 422，同键同体重放只入账一次、不重复下发（同键换体 409），启停不需要该头；启停仅对实际成功且 active 权益改变的行撤销会话（变为 disabled 的行）并整批一次重下发（reason=user-disable-batch / user-enable-batch，manual），已是目标状态/空变更不重下发，部分失败只成功行生效（ADR-076） |
| POST | /api/v1/users/batch-delete | users:delete | 批量删除 {ids}（同上限）→ 同上响应；**整批预检**：只要有根用户或仍有直接下级的用户，整批 409 CONFLICT，一个都不删（与单条删除同语义）；通过预检后整批软删并撤销各目标会话，实际有行变为 deleted 时整批一次重下发（reason=user-delete-batch，manual），重复删除已 deleted 行幂等（ADR-076） |
| GET | /api/v1/users/tree | users:read | 用户树（按可见范围）：{root_id, root_ids, total, nodes}；nodes 与 /api/v1/users 行同形并按树深度排序，root_ids 为父节点不在可见范围内的顶层节点（分销商子树自成森林） |
| GET | /api/v1/users/{user_id} | users:read | 详情（余额、消费） |
| GET | /api/v1/users/{user_id}/balance/precheck | users:read | 余额前置检查 |
| POST | /api/v1/users/{user_id}/balance | billing:credit（授信权限，ADR-070） | 充值 {amount_micro>0, currency?=USD, note?} → {ledger_id, balance_after_micro}；`currency` 仅精确 `USD`（A07：非 USD 或大小写/空白变体 422 `VALIDATION_ERROR`，余额/流水/幂等/配置不落）；必须带请求头 Idempotency-Key；触发重下发 reason=balance-topup（manual） |
| POST | /api/v1/users/{user_id}/balance/adjust | billing:credit（授信权限，ADR-070） | 调整 {delta_micro≠0, currency?=USD, note?} → {ledger_id, balance_after_micro}；`currency` 仅精确 `USD`（A07：非 USD 或大小写/空白变体 422 `VALIDATION_ERROR`，余额/流水/幂等/配置不落）；必须带请求头 Idempotency-Key；触发重下发 reason=balance-adjust（manual，apply_queue_turn 串行）；重放直接返回首次结果不重复记账/下发；apply 失败回滚余额/流水/幂等存根（ADR-076） |
| GET | /api/v1/users/{user_id}/ledger | ledger:read | 账本流水 |
| PATCH | /api/v1/users/{user_id} | users:update | 改 name/role/status/parent_user_id（username 不可改，携带即 422）；挂到根下需管理权限；status 在 active↔disabled 实际切换时：停用同事务撤销目标全部会话并重下发（reason=user-disable），启用重下发（reason=user-enable，manual），旧 cookie 不复活；仅改 name/role/parent 或已是目标状态不撤会话、不下发（ADR-076） |
| PUT | /api/v1/users/{user_id}/password | users:update | 设置严格后代的新密码 {password}（管理员与代理都排除自己/祖先/兄弟分支）；设置即全端撤销目标会话；自助改密（验旧密码）在 POST /api/v1/auth/change-password |
| DELETE | /api/v1/users/{user_id} | users:delete | **软删除**（status=deleted，返回 `{id, status}`）；根用户与仍有直接下级的用户 409 CONFLICT，需先迁移/删除下级；同事务撤销目标全部会话，实际变为 deleted 时重下发（reason=user-delete，manual），重复删除幂等跳过 apply；失败回滚状态与会话撤销（ADR-076） |
| POST | /api/v1/users/{user_id}/api-keys | apikeys:write | 签发密钥，明文只返回一次 |
| GET | /api/v1/api-keys | apikeys:read | 路径基准（不是 /api/v1/client-keys）；行含 id/user_id/name/mask/key_suffix/status/last_used_at_ms/created_at_ms；软删墓碑不出现在列表或筛选统计中 |
| PATCH | /api/v1/api-keys/{key_id} | apikeys:write | 改名 {name}（ADR-023 展示名，默认 密钥 N；仅用户平台元数据，不触发下发） |
| DELETE | /api/v1/api-keys/{key_id} | apikeys:write | **软删除**（`status=deleted`，204，ADR-023：不要求必须保留一把 active）并触发重下发：保留 id/user_id/name 墓碑供迟到用量归属与历史日志、清空凭据材料；不再渲染/认证，列表/筛选与单条查询及后续写操作按不存在隐藏或 404；释放配额/默认序号，同名可重签 |
| PATCH | /api/v1/api-keys/{key_id}/status | apikeys:write | body {status: active\|disabled} |
| POST | /api/v1/api-keys/{key_id}/rotate | apikeys:write | 轮换，返回新明文一次 |
| POST | /api/v1/api-keys/{key_id}/reveal | apikeys:write | 解密回显（审计留痕） |

约束（ADR-019/023 + W7）：用户表已统一：username 唯一且不可改（缺省由 name 派生、冲突追加 `-2`），密码必填，
创建响应带 `initial_password`（12 位大小写+数字+符号随机，**仅此一次**，请求显式给 password 则用之）。
**每个用户都是登录账号**：落库后 `username` 与 `password_hash` 必非空（seed 也写全），用户列表/树
**不返回 `type` 字段**（W7 取消「类型/无登录帐户」表达，页面只显示「用户名称/登录帐户」）。
**连接密钥按角色收敛（W7 B 方案）**：customer 只能读/签发/维护**自己的**密钥（签发归属强制当前
用户，服务端校验越界 403，界面上无用户选择）；admin/reseller 在可见子树内可代签（`user_id`
须在可见范围）；`apikeys:read/write` 已配给 customer/reseller（键本身不新增，总键数 39）。
连接密钥一用户最多 50 把（`active`/`disabled` 合计，`deleted` 墓碑不计；第 51 把 409 CONFLICT）；
同一用户下密钥名只约束非 deleted 行，软删后可重签同名；库里只存 sha256:<hex> +
AES-GCM 密文 + sk-...abcd 掩码。

**基座网关权益与生命周期（审计第 2 波 A03，ADR-076）**：一把连接密钥只有自身 `status=active`、所属用户 `status=active` 且该用户余额高于停用线（>10,000 micro，含线即停用）才进入 `GatewayIR.api_keys`；用户 `role`/`parent_user_id` 不参与。用户被禁用或软删除后即时撤销其全部控制台会话并重下发，配置不再含其 `keyHash`，后续无关下发同样不带回；重新启用须重新登录（旧 cookie 已 revoked，不复活），且余额仍高于线时恢复其 active 密钥。调账/充值改变余额与用户启停/删除都由操作者发起，按保存即生效以 `trigger=manual` 同一事务重下发，失败按既有路由语义回滚业务写入（`raise` APPLY_FAILED/422）并归档失败版本；非越线内余额变动仍可统一走该路径，内容与 active 一致时手动重试不新增版本（ADR-037/062/074/076）。

**专用退款已移除（A01 后续裁定）**：`POST /api/v1/users/{user_id}/balance/refund`、`RefundCreate` 与 `balances.record_refund` 已删除，不再提供任何专用退款写入或 `balance-refund` 下发 reason；余额纠错统一走现有 `POST /api/v1/users/{user_id}/balance/adjust`（正负 `delta_micro` 均可，账本 `kind=adjust`，仍要求 `billing:credit` 与 `Idempotency-Key`，沿用通用余额流水、保存即生效与失败回滚逻辑，不新增专用审计或日志）。历史 `ledger_entries.kind="refund"` 流水及历史 `balance.refund` 幂等存根只读保留（`GET /api/v1/ledger` 可按 `kind=refund` 读取/展示），不迁移、不改写、不再产生新行。

### 3.5 可用性规则
| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | /api/v1/availability-rules | availability:read | 列表（`kind` 枚举 `ban` / `cooldown`，含周期 schedule）。`ban` 是内部历史名，UI 与文案统一称「关闭」 |
| POST | /api/v1/availability-rules | availability:write | 创建；body `{kind, scope, scope_id, recurrence?, expires_at_ms?, schedule_json?, note?}`；冷却两种形状互斥，冲突 409（ADR-027） |
| PATCH | /api/v1/availability-rules/{rule_id} | availability:write | 部分更新；合并后整条重新校验，未知 id 404。仅改 `note`（或重发相同值）不做互斥校验；结构字段真变化时清该规则的窗口例外并重跑互斥 |
| DELETE | /api/v1/availability-rules/{rule_id} | availability:write | 删除规则；托管规则会同步清理行投影，成功 204 |

- 规则 API 是完整 CRUD：周期规则创建后仍可编辑/删除；删除周期规则不会误删模型行内的一次性冷却（反之亦然）。
- `scope` 接受 `upstream` / `upstream_model` / `public_model` / `model_target`；`scope_id` 必须指向存在的实体，否则 422 `VALIDATION_ERROR`。冷却只归上游模型：`kind=cooldown` 且 `scope=public_model` → 422「公开模型不支持冷却：冷却只属于上游模型（ADR-025）」。
- `recurrence` ∈ once / daily / weekly / monthly；一次性冷却必须给 `expires_at_ms`，
  周期冷却必须给 `schedule_json.windows[{start,end,days?,days_of_month?}]`（HH:MM，半开区间
  `[start,end)`，允许跨零点；跨零点时 weekly 的 `days` / monthly 的 `days_of_month` 按窗口开始日计算）。
- 模型行内的 `enabled` / `cooldown_until_ms` 仍是兼容接口：写入落到确定性的 `rule_row_<hash>`
  托管一次性规则，`cooldown_until_ms` 只是规则表的投影；读取以 `availability.state` 为准（ADR-004）。
- **冷却互斥（ADR-027，取代 ADR-004 的叠加口径）**：同一 scope 的单次冷却与周期冷却互斥，规则创建/改期与模型行冷却写入都走同一校验。
  - 单次冷却生效期间创建/改期周期规则 → 409 `CONFLICT`「单次冷却生效期间不能创建或改期周期冷却；请先解除单次冷却」。
  - 周期窗口生效期间设置单次冷却 → 409 `CONFLICT`「周期冷却窗口生效期间不能设置单次冷却；请等窗口结束或先跳过本窗口」；窗口外、已 skip 当前窗口后可写。
  - 409 `details` 恒为三键 `{blocking_rule_ids, cooldown_until_ms, window_end_ms}`：挡周期规则时 `cooldown_until_ms > 0, window_end_ms = 0`；挡单次规则时 `cooldown_until_ms = 0, window_end_ms = max(当前窗口结束)`。批量冷却把冲突项放进 `failed[]`，不整体失败。
  - 关闭（行 `enabled=false` 或历史 `ban` 规则）是独立措施，不参与冷却互斥。
- **解除语义（ADR-027）**：行 PATCH `cooldown_until_ms=0` = 删除当前生效的单次托管规则；命中周期窗口时只写一次性例外 `skip_until_ms=窗口结束`，**不删除周期规则**，下一窗口照常冷却。窗口内「启用」同样只跳过当前窗口，不解除周期规则。
- 模型行可用性视图（`availability` 对象，工单 G）为 `{state, cooldown_until_ms, window_skip_until_ms}`：
  `window_skip_until_ms` > 0 表示「启用/解除」把周期规则的**当前窗口**跳过一次（一次性例外截止时刻，
  窗口期行可正常使用）；规则本身保留，下一窗口照常冷却。批量启用返回 `window_skipped:[{id, rule_ids,
  skip_until_ms, message}]`（无跳过则为空数组），单条启用 PATCH/POST 在行体顶层返回 `window_skip:
  {rule_ids, skip_until_ms, message}`（无跳过为 null）。
- 可用性状态词表与判定统一由 `availability.evaluate` 给出：`normal / cooling / closed`，`closed` 优先（ADR-004）。

渲染时关闭/冷却目标会被剔除（E3 实测：AG 健康状态不跨重启持久，所以必须用户平台持久化并剔除）。

### 3.6 角色、权限矩阵与管理员账号
| 方法 | 路径 | 权限 | 说明 |
| --- | --- | --- | --- |
| GET | /api/v1/roles | roles:read | 内置角色 + 自定义角色，含 permissions / member_count / builtin |
| POST | /api/v1/roles | roles:write | {name, description, permissions?, key?}；key 默认生成；省略 permissions 时默认授予注册表 `default_for_new_role` 键（当前为 `mcp:use`），显式传 `[]` 或任意清单则精确按清单保存 |
| PATCH | /api/v1/roles/{role_id} | roles:write | 改 name/description/permissions；内置角色权限不可改 |
| DELETE | /api/v1/roles/{role_id} | roles:write | 内置角色或仍有成员的自定义角色 409 |
| GET | /api/v1/permissions | roles:read | {groups, keys}，每组权限项含 key/label/description/high_risk/default_for_new_role；前端权限矩阵的唯一数据源 |

- **`roles:write` 等同超级管理员（ADR-071 / 审计 A08）**：持有者可创建/编辑任意角色并授出任意已注册权限，不采用“只能授出自己已有权限”的有限委派；权限登记表说明与权限矩阵在授予处写明这一代价。
- **/api/v1/admins 系列已移除（ADR-019）**：控制台账号不再是独立的 `admin_users` 表，统一落在 `users`
  行上（username 唯一不可改 + password_hash + role，见 §3.4）。创建/改角色/改密/停用管理员 =
  对 `/api/v1/users` 的常规用户操作（授予 admin 角色仅限管理用户；改密走 PUT password；禁用/软删语义同用户）。
  控制台访问 = 该 users 行有角色且有密码。
- **MCP 管理与使用是两个独立权限（ticket 01；ticket 02 旧裸入口退场；ticket 03至07 独立管理与消费面）**：`mcp:manage` 是“决定受批来源是否被运行并接触秘密”的高危能力，默认只给内置管理员；可由 `roles:write` 显式授给自定义角色，但普通角色编辑权不隐含它。`mcp:use` 是使用能力，默认授予所有目标活跃账号（内置管理员、分销商、客户、已有及新建自定义角色）；`mcp:use` 不给任何管理读取/写入/审计读取能力，`mcp:manage` 也不自动拥有 `mcp:use`。只持 `policies:write`/`config:write`/`settings:write` 不获得任何 MCP 权限。**ticket 03至05/07 起 `mcp:manage` 只开放独立管理页 `/mcp-services` 与 `/api/v1/mcp/admin/*` 的来源目录、草稿、只写秘密绑定、生命周期、受众选项读取与受众更新**；不能读取/解密秘密原值或进入网关策略页签。**ticket 06/07 的 `mcp:use` 是消费侧发现与实时授权条件**：用于 §2.6.2 的 `GET /api/v1/mcp/catalog` 与当前角色权限实时判定（受众默认 `all_active_users`，可按服务改为受限角色/用户并集或空清单；仅列启用/清理完成/来源有效/当前版本新鲜就绪且当前主体获准的服务与当前工具；不授予管理权；真实工具调用转发与执行器仍未交付）。受控运行时实时授权查询仅认独立内部服务凭据并显式传入最终用户，绝不复用普通/管理员会话。旧 `/api/v1/mcp-servers` 对包括仅持 `mcp:manage` 在内的所有已登录角色仍 410。
- **存量自定义角色迁移（Alembic 0018）**：升级时为既有自定义角色一次性补上 `mcp:use`，保留原有权限键、按集合去重、重复执行不重复追加；内置角色默认集合由代码定义和启动同步负责。管理员可在创建时显式传 `permissions`（省略该键才走默认授予）或之后 PATCH 明确去掉 `mcp:use`；内置角色仍不可编辑。
- 内置角色：`admin`（管理用户，全部 41 个权限）、`customer`（客户）、`reseller`（分销商）。
  客户可读主数据/治理/价目/用量报表 + `billing:spend` + `playground:use` + `mcp:use`；分销商在此之上
  增加 `users:read/create/update` 与 `billing:subtree`。
- `billing:subtree`（查看下级花费）的用途：把用量/花费/账本的可见范围从「本人」放大到
  「自己节点及其全部下级用户」：用户树的可见范围（`user_tree` 的 `visible_ids`）与
  `GET /api/v1/bills/my-spend?scope=subtree` 都以它为准。它**不是**看成本/毛利的权限：
  成本与毛利始终要 `billing:cost`，没有该权限时响应里直接不出现成本字段；只有
  `billing:subtree` 而没有 `billing:cost` 时，看得到下级的花费、看不到对应的成本。
  内置角色里 `admin` 与 `reseller` 有它，`customer` 没有；它只放宽范围校验，不新增接口，
  前端权限矩阵按 `GET /api/v1/permissions` 的注册表渲染。
- **成本写入与模型成员权限对称（R05/R06）**：models.dev 单条/批量兑入、手动绑定与上游导入自动兑入只填空成本键，但仍可能写入进价，因此除既有写权限外统一要求 `billing:cost`；403 时不改库、不写审计、不下发。解除绑定不写成本，保持 `upstream_models:write` 即可。公开模型创建/更新携带非空 `targets` 时都要求 `public_models:write` + `model_targets:write`；不带 targets（或空数组）只要求 `public_models:write`；拒绝发生在任何落库/审计/下发之前。未新增权限键，内置 admin 全权不受影响。
- 自定义角色 key 必须匹配 `^[a-z][a-z0-9_]{2,31}$`，权限必须是注册表里的键；授权只认权限键，
  不认角色名，所以自定义角色与内置角色等价。
- 旧角色 key 不是 alias：`user`/`agent`/`owner`/`operator`/`viewer` 不在内置定义、契约或前端常量里；
  分配一个没有对应 `admin_roles` 行的旧 key 返回 422。迁移脚本已在 W7 删除；旧库直接用 W10 基线重建，新库不需要迁移。

## 4. 报表、用量与计费

### 4.1 报表

报表六接口（ADR-022）一律 SQL GROUP BY 聚合，分位为 `ORDER BY <col> LIMIT 1 OFFSET k` 取位查询；
`gateway_usage_events.started_at_ms` 有索引。区间 = today/24h/7d/30d/365d（本地时区口径，
`tz` 参数可显式指定，缺省取运营设置）；`bucket=auto` 按 range 选 hour/day。
`error_count` 口径 = HTTP 状态不在 200 至 299 的失败请求（票 191：200 至 299 为成功，200 但流式中断不计入；看板与日志共用 `log_query.failed_request_clause` 这一处定义；billing.md §6 的计费门槛是另一件事）；`active_minutes` =
区间内出现过事件的去重分钟数（**含失败请求**；报表时区墙钟分钟）。

**响应契约（ticket 03）**：v2 五个报表端点（overview/latency/timeseries/heatmap/flow）与
`/api/v1/overview` 别名各自声明 Pydantic response_model，模型集中在
`api/src/l06_api/report_schemas.py`；`python api/scripts/gen_ts.py` 由这些模型生成前端唯一
wire 契约 `web/src/generated/contract.ts`（`gen_ts.py --check` 进 CI），前端不再手写 wire 形状、
也不保留旧别名。端点→模型：overview→`ReportsOverviewOut`、latency→`LatencyReportOut`、
timeseries→`TimeseriesReportOut`、heatmap→`HeatmapReportOut`、flow→`FlowReportOut`；
`/api/v1/overview` 与 overview 同模型。金额字段按 §0.5 缺省（无权限时整键删除，不是 null），
在生成的 TS 里是可选字段；分位 `null` 是真实语义（样本不足），与金额缺省不同。
legacy `/api/v1/reports/trend` 未声明 response_model（保留旧线格式）。

**缓存与失效（R07）**：上述已缓存的报表路由（含 overview 当期与 `previous` 两个条目）键均纳入当前 `report_currency` 与有效 USD 汇率摘要；`PUT /api/v1/settings` 实际切换币种、`PUT /api/v1/settings/fx` 手工改任一有效汇率、`POST /api/v1/settings/fx/sync` 或后台 FX 自动同步实际改任一汇率后清空报表缓存（手工/自动均落在 `prices.set_fx_rates`/`put_fx_snapshot`）。未改币种/汇率的同值保存、无关设置保存、无变化的同步保留缓存并命中原结果；成功 usage pull、补价重算、清理与配置回滚仍清理。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | /api/v1/reports/overview | requests, **error_count, active_minutes**, input_tokens, output_tokens, **cache_read_tokens, cache_write_tokens**, charge_micro, cost_micro, margin_micro, currency, fx_missing:[string], money_scope:"converted"\|"report_currency_only", latency_p50_ms, latency_p95_ms, ttft_p50_ms, latency:{paired_samples, min_samples, ttft:{samples, p50_ms, p75_ms, p95_ms, p99_ms}, total:{...}}, estimate_note。缓存两列（工单 H）为窗口内原始缓存词元合计，与 input_tokens 同过滤、不并入 input 折算口径；**金额与请求计数同窗口**（from_ms/to_ms 同时作用于事件与 cost/charge；省略=全时段）；currency 恒为报表币种；金额单位 micro；有外币缺汇率时该币种不计入总额并出现在 fx_missing；money_scope=converted 表示已按汇率折算，report_currency_only 表示存在 fx_missing、金额仅含本位币账本（margin 侧此时总额为 null）。**环比（W13 票 98）**：另带 `previous`（与当期同一组字段）+ `previous_from_ms`/`previous_to_ms`，对比时段为「当期起点减当期时长」到「当期起点」的等长窗口（快捷项与自定义区间同一规则，半开区间 `[previous_from_ms, previous_to_ms)`）；省略 from_ms/to_ms 的全时段默认窗没有等长上期，`previous` 与两个起止都为 null；对比窗口内一条用量事件都没有时 `previous` 为 null（不返回估出来的数），起止仍回显以便界面写明比的是哪一段；`previous` 内的金额键与当期同样受权限约束（无权限整键删除，不是 null）。**延迟分位口径（票 180）**：内嵌 latency 的三套分位（配对、all、扁平值 latency_p50_ms/latency_p95_ms/ttft_p50_ms）只统计 model_type 为 chat 的样本（白名单），embedding、rerank、image_generation 等其它类型以及判不出类型的事件都不进分位，被排除的样本数不统计也不展示 |
| GET | /api/v1/reports/trend?metric=&range=7d\|30d\|90d | {metric, range, points:[{day, metric, value}], estimate_note}；metric ∈ requests/input_tokens/output_tokens/cost_micro/charge_micro |
| GET | /api/v1/reports/latency?range=&tz= | {range, from_ms, to_ms, timezone, paired_samples, min_samples, ttft:{samples, p50_ms, p75_ms, p95_ms, p99_ms}, total:{...}, **all:{samples, ttft:{samples, p50_ms, p75_ms, p95_ms}, total:{samples, p50_ms, p75_ms, p95_ms}}**, estimate_note}（W4-F，2026-11-20）。**窗口规则：都缺省=全时段**（from_ms=0/to_ms=0、range 回显 "all"）；给任一则必须成对否则 422；显式 range 枚举保持原行为。`all` 块=**全样本分位**（不过滤配对，非流式请求 ttft=0 也计入，供日志页分位语义色）；`ttft`/`total` 两块仍为**配对样本**口径（ttft>0 且 duration>0）；各块独立套 MIN_PERCENTILE_SAMPLES（<5 全 null，只有 samples）。overview 端点内嵌的 latency 同样带 all 块。**分位口径（票 180）：三套分位（配对、all、扁平值）只统计 chat 类型（白名单）**：只有 join 得到上游模型行、且该行 model_type 明确为 chat 的事件才进分位；embedding、rerank、image_generation、audio_tts 等其它类型，以及判不出类型的（关联不到上游模型行），一律不进；分位算法与样本门槛不变；**被排除的样本数不统计也不展示** |
| GET | /api/v1/reports/timeseries?range=7d&bucket=auto&dimension=combo&metric=&metrics=&top_n=10&tz= | {range, bucket, dimension, metric, metrics:[...], from_ms, to_ms, timezone, currency, points:[{bucket_start_ms, label, total, values}], members:[{id, label, total, share, requests, tokens, cost_micro, charge_micro, totals?}], totals:{requests, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cache_ratio, tokens, cost_micro, charge_micro, error_count, active_minutes}, metric_total, folded_members, fx_missing, estimate_note}。dimension ∈ combo/upstream/channel（综合模型/上游模型/上游渠道）；**`metrics=cost_micro,charge_micro` 逗号多指标一次返回**：points[].values 变为 {member_id:{<metric>:value}}，members 增 `totals:{<metric>:total}`；单数 `metric` 向后兼容（values 为 {member_id:value} 平面结构）；top_n 1..50，超出排名的成员折叠为 `other:<dimension>`（label「其他（N）」） |
| GET | /api/v1/reports/heatmap?range=7d\|30d\|365d&metric=tokens\|cost\|spend&tz= | {range, mode:"weekday_hour"\|"date_hour", metric, from_ms, to_ms, timezone, currency, columns:[{key,label}×24], rows:[{key, label, values:[24]}], max, total, fx_missing, estimate_note}。7d=星期×小时，30d/365d=日期×小时 |
| GET | /api/v1/reports/flow?range=&metric=&from_ms=&to_ms=&tz=&collapse=&focus=&q=&top_n= | 五段桑基 `{metric, nodes, node_meta, links:[{source, target, requests, tokens, value, cost_micro?, charge_micro?}], stages, totals, range, from_ms, to_ms, timezone, currency, fx_missing, estimate_note}`。`collapse` 为逗号分隔的阶段 id（`user,key,model,upstream,channel`，去重、忽略空白项），服务端按完整五元组路径投影：隐藏阶段从路径中删除、其余可见阶段按原顺序连边，节点/边与金额严格守恒（charge 只记首条可见边、cost 只记末条可见边、totals 按完整路径累计一次），`stages` 只返回可见段；未知阶段 → 422 `VALIDATION_ERROR`，details `{collapse, allowed:[user,key,model,upstream,channel]}`；隐藏后少于 2 段 → 422，details `{collapse}`（即最多隐藏 3 段）。`metric` 只认 `requests`/`tokens`，其它值静默回退 `requests`（不 422）。**W6 ticket 17 生产规模收窄三参数**（全部可选，缺省=no-op，默认输出与旧五段实现逐字节一致；先 `collapse` 投影，再 `q` → `focus` → `top_n`）：`focus=<node id>` 只保留该节点及祖先+后代闭包链（未知 id 得到空子图）；`q=<文本>` 对节点 label 不区分大小写子串匹配，保留全部命中及其闭包链；`top_n=<n>` 每个可见阶段按指标值保留前 n 个节点、其余折叠为一个 `other:<stage>` 合成节点（0=关闭，负数 → 422 `VALIDATION_ERROR`；折叠只重挂边端点，路径边数与金额锚点守恒，搜索链不会被 top_n 削掉）。子图内边值仍是聚合窗口口径；`stages`/`totals` 恒为完整窗口值。显式 `from_ms/to_ms` 成对窗口优先于 `range`，回显 `range="custom"`。 |
| GET | /api/v1/reports/margin | {from_ms, to_ms（回显实际生效窗口；省略/<=0 = 全时段，to_ms 取 now+1ms）, report_currency, by_currency:{<cur>:{charge_micro, cost_micro, margin_micro, fx_rate_micro_to_report}}, report_currency_margin_micro, report_currency_charge_micro, report_currency_cost_micro, fx_missing:[string], estimate_note}。报表币种自身 fx_rate=1000000（无需快照）；外币缺汇率时总额为 null 且列出 fx_missing，补 PUT /api/v1/settings/fx 后立即折算；失败请求的空币种行不计入任何桶。**范围与 overview 同口径**：按调用者 `user_tree.visible_ids` 限定事件（客户只看本人；reseller 或自定义角色持有 `billing:subtree` 看本人及全部下级；管理员全局）；`billing:cost` 只决定能否看金额（无权限仍 403），不放大范围；空范围只返回空 `by_currency` 与 0/空合计，不出现其他分支的币种键或金额 |

### 4.2 用量
| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | /api/v1/logs | logs:read | 请求日志列表，统一列表信封 `{items,total,total_capped,next_offset}`；支持 `query`/`q`/`from_ms`/`to_ms`/`has_error`/`sort`/`order`/`page_size`/`offset`，`page_size` 只接受 25/50/100/200（默认 50） |
| GET | /api/v1/logs/query-syntax | logs:read | 日志查询词法目录（帮助弹窗与服务端解析同一份） |
| GET | /api/v1/logs/{event_id} | logs:read | 单条日志详情（金额按 §0.5 字段过滤；正文/诊断另行取） |
| GET | /api/v1/logs/{event_id}/attempts | logs:read | 尝试链：只收真实上游调用（不含 `/response` 合成尝试） |
| GET | /api/v1/ledger | ledger:read | 合并后的余额账本（新写入 charge/topup/adjust；历史 refund 只读保留、可按 `kind=refund` 读取展示），统一列表信封；支持 `user_id`/`kind`/`from_ms`/`to_ms`/`q`/`sort`/`page_size`/`offset`；跨分支 403；历史非 USD 流水（如 CNY）仍只读展示并按原币种/报表汇率原逻辑折算，不删除、不改写 |
| - | ~~/api/v1/usage/daily~~ | 已删除（W10 票 42）：按天汇总改由报表接口查询时即时计算（ADR-033 同时删除 user_daily 表） |
| POST | /api/v1/usage/pull | logs:pull | 立即触发 AG SQLite → usage_events 增量拉取，返回 `{added,skipped,reason,pulled_at_ms,last_success_at_ms}`（运维按钮）；余额越线自动停用/恢复的自动下发若失败、被校验拒绝或未确认（含管理端点 unavailable），越线/恢复集合持久化在 `usage_pull` 任务的 `jobs.state_json.pending_balance_crossings`，后续每轮回流（即使没有新事件/新 crossing）合并重试，仅在下发 confirmed 且非 unavailable 后清除，不重复扣费 |

### 4.3 价格与对账
| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | /api/v1/prices/public-models | prices:read | **公开模型售价**（只读派生，统一列表信封）：按成员上游模型成本 × 倍率实时计算，不落库、不独立维护（ADR-017/GLOSSARY §5 口径）；成员价或权重变化后立即生效；支持 `q`/`sort`/`page_size`/`offset`/`ids`（最多 200 个） |
| GET | /api/v1/prices/export | upstream_models:read | **价目 JSON 一键导出**（ADR-020，权威=上游模型行）：见下方「价目 JSON 导入/导出」 |
| POST | /api/v1/prices/import | billing:cost、upstream_models:write | **价目 JSON 整体导入**（ADR-020/023 dry-run，全部通过才落库）：见下方「价目 JSON 导入/导出」；逐行可带 `version`，对不上整批 409 `details.conflicts` |
| - | ~~/api/v1/unpriced~~ | 已删除（W10 票 42）：待补价清单改用日志列表 `?query=billing:unpriced` |
| GET/PUT | /api/v1/settings/fx | settings:read / settings:write | 报表币种与汇率（`report_currency`、`fx_mode`、`fx_rates_json`；旧 `/api/v1/fx` 已删）；R07：实际改变任一有效汇率后清空报表缓存，同值保存保留缓存 |
| POST | /api/v1/settings/fx/sync | settings:write | 立即从接口同步汇率，返回 `{ok,result{updated,missing,failed,detail},run,rates,job}`；R07：实际改变汇率时清空报表缓存，无变化保留 |

#### 价目 JSON 导入/导出（ADR-020）

数据源=**上游模型行**（`cost_input_per_1m` / `cost_output_per_1m` / `cache_read_per_1m` / `cache_write_per_1m` / `markup`，现行权威），两请求体同构。
**缓存价随模型行走**：导出文件每行带 `cache_read_per_1m` / `cache_write_per_1m`，`meta.cache_prices` 恒为
`"on_model_row"`；导入同样接受这两列（缺省/空值=不动该项）。金额为字符串（成本 6 位小数，倍率 4 位小数）；
未配价导出为 `null`。无 `billing:cost` 权限的调用方，导出响应中成本/倍率键（含缓存价）被中央过滤整体剔除（§0.5）。

**GET /api/v1/prices/export**（权限 `upstream_models:read`）：

```json
{
  "schema_version": 1,
  "exported_at_ms": 1731974400000,
  "meta": {"cache_prices": "on_model_row"},
  "upstream_models": [
    {"id": "umdl_01", "name": "glm-5.3", "model_type": "chat",
     "cost_input_per_1m": "2.000000", "cost_output_per_1m": "8.000000",
     "cache_read_per_1m": null, "cache_write_per_1m": null, "markup": "1.2000"}
  ]
}
```

**POST /api/v1/prices/import**（权限 `billing:cost`、`upstream_models:write`，与单行改价一致；只带 `upstream_models:write` 回 403 `FORBIDDEN`）：

- 请求体与导出文件同构（`schema_version` 必须=1，`exported_at_ms`/`meta` 收下忽略；`upstream_models`
  必填非空数组；未知键 → 422）。
- 定位：每行**按 id 优先**匹配既有 upstream_model；无 id 才按 name，重名歧义即错（同名模型跨上游合法，
  请用导出文件里的 id）。id 存在但查不到 → 未知模型错误，**不会回退按 name 匹配**。
- 校验（与单行编辑同界）：cost 与缓存价 ≥ 0 且 micro 取整后 ≤ `92233720368547758`（即 USD/1M ≤ `92233720368.547758`；未配价行为 `null`）；markup 有效 bp ∈ `[1, 1_000_000]`，即比率 `[0.00005, 100]`（复用 `validate_markup`；`0.00004` 等量化后为 0 的极小正数 422，显式 0 仍 422）；非有限/极端指数/越界统一 422 可操作消息，任一非法行使整批零落库。
  **空白字段（缺省 / `null` / `""`）= 不动该项**（与前端批量改价「留空」语义一致）；清除某字段定价请走
  模型行 PATCH（显式 null=清为未配价）。
- 可选并发保护（W8）：行里可带 `version`（模型行当前版本号；「批量改价」弹窗按 id 逐行带上，JSON 文件
  导入不带）。带了且与库中当前版本不一致 → 整批 409 `CONFLICT`（文案同单行「别人已经改过，这次没有
  生效」），`details.conflicts` 列出全部冲突行（`{id, name, your_version, latest_version, updated_at_ms}`），
  **零落库、不建配置版本**；批量改价因此整批要么都生效、要么都不算。
- **整体事务（dry-run 原则 ADR-023）**：未知模型 / 数值越界 / 同批重复条目 → 422
  `VALIDATION_ERROR`，`details.errors` 逐行列明（`{index, id, name, message}`），**零落库**；
  全部通过才逐条 UPDATE 模型行价格字段（`enabled`/`cooldown`/`model_type` 等非价格字段永不改动，
  行内出现未知键直接 422）。
- 成功响应：`{"changed": 1, "missing": [], "skipped": 0, "reprice": {...}}`（changed=实际更新的行数；
  skipped=只有定位无价格字段的行数；missing 恒为空数组：未知模型已在校验阶段整批拒绝）。
- `reprice` 是本次价格写入后的自动补算反馈（票 42）：`events` 补算条数、`charge_micro` 实际补扣金额
  （正数微单位，无 `billing:spend` 时被中央过滤剔除）、`free_events` 显式零价记为免费的条数、
  `suspended_user_ids` 因补扣跌破 0.01 美元停用线的用户。补算只动该模型 `cost_status="unpriced"`
  且已计费过的用量事件；`billed_at_ms` 不移动，流水只追加。单行 PATCH 的价格保存响应也带同形
  `reprice` 字段。

```json
// 请求（部分字段缺失=不动）
{"schema_version": 1, "upstream_models": [
  {"id": "umdl_01", "cost_input_per_1m": "2.500000", "markup": "1.5000"},
  {"name": "glm-5.3-flash", "cost_output_per_1m": "1.200000"}
]}
// 失败响应（422，零落库）
{"code": "VALIDATION_ERROR", "message": "价目导入校验失败，全部未生效（2 行有误）",
 "details": {"errors": [
   {"index": 1, "id": null, "name": "glm-4.6", "message": "未知上游模型: glm-4.6"},
   {"index": 2, "id": "umdl_03", "name": null, "message": "markup 不能超过 100"}
 ]}, "request_id": "9f2c..."}
```

### 4.4 日志
| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | /api/v1/logs?query=&from_ms=&to_ms=&page_size=&offset=&sort=&order=&has_error= | 请求日志检索 → {total, items, next_offset}；query 支持 `model:x` / `upstream:x` / `user:x` / `key:x` / `status:200`（三位码）/ `status:4xx\|5xx\|2xx…`（区间）/ `billing:unpriced`（成本或收费仍待补价）/ `latency>ms` / `latency<ms` / `ttft>ms` / `cache>pct` / `stream:true\|false` + 关键词；`user:` 匹配 **user_id 或用户名**（`key:` 已含 user_id），坏 token 一律 422；sort ∈ started_at（默认）/duration_ms/**total_tokens**/cost_micro/charge_micro（按钱排序需对应金额权限），order ∈ asc/desc（默认 desc），has_error=bool 过滤失败请求（谓词与行字段 has_error 一致：HTTP 状态不在 200 至 299；200 但流式中断保留错误文案、不算失败；票 191） |
| GET | /api/v1/logs/{event_id} | 单条详情（与列表行同形；正文走 `/payload` 端口，原始 wire 行不出参）；出参带 `correlation_key`（跨日志与尝试链的中性关联键，ADR-028/029） |
| GET | /api/v1/logs/{event_id}/payload | ADR-021 正文读取（权限 `logs:read`）：设置键 `payload_logging=full` 时 AG 可把 prompt/补全正文落到 `request_log_payloads`，本端点经适配器端口只读返回；`metadata` 模式无正文存档时同样 404。**先归属后读正文**：必须先在用户平台 `gateway_usage_events` 找到 `event_id` 且事件归属当前可见子树（`charge_user_id` 或客户端密钥所属用户；admin 全局可读已有行），否则不调用适配器：本地无行（尚未回流或已清理）与正文未存档统一 404、同一文案，跨分支或无法归属的本地行 403。响应过 §0.5 金额脱敏 |
| GET | /api/v1/auth-failures?from_ms=&to_ms=&page_size=&offset= | 权限 `auth_failures:read`（仅管理员）。AG 客户端认证失败审计，按 started_at_ms 倒序；item={event_id,started_at_ms,completed_at_ms,duration_ms,http_status,source_addr,http_method,http_path,user_agent_name,error,trace_id}；没有模型/用户/词元/金额，不含请求体；默认 /api/v1/logs 排除这些行。 |
| GET | /api/v1/logs/{event_id}/attempts | 权限 `logs:read`。路由链（ADR-028）：`{event_id, correlation_key, attempts:[{attempt, upstream_id, upstream_name, upstream_key_seq, model, status_code, error_type, error_message, duration_ms, outcome, started_at_ms}]}`，attempts 按 attempt 升序（1 起）；无尝试记录或日志无关联键 → 200 空列表；event 不存在 → 404 `NOT_FOUND`。数据来源：适配器遥测归一化的 `request_attempts` 表（AG 适配器内部 OTLP 采集，AttemptSink 写入），系统层不接触 OTel |

列表/详情共用的行字段（**主键名是 `event_id`，不是 `id`**）：

| 字段 | 说明 |
|---|---|
| event_id / started_at_ms / completed_at_ms | 标识与时间（completed_at_ms 由 AG 延迟字段随采集落库） |
| correlation_key | 跨请求日志与尝试链的中性关联键（ADR-028/029）；日志→`/api/v1/logs/{event_id}/attempts` 的 join 键。历史日志或适配器无遥测时为空串（票05 前的 `trace_id` 列名已由 init_db 回填为中性列） |
| requested_model | 客户端请求的公开模型名（适配器在采集时从 wire 属性归一化，系统不再解析 raw）；旧行/缺失时为空串，UI 显示「-」，**不以 `public_model` 回填**（ticket 03/05） |
| attempts_count / has_attempts | 该请求归一化后的上游尝试次数；0/false 表示无路由链（ADR-028；仅列表出参，详情不重复） |
| last_failure_status / last_failure_error_type / last_failure_error_message | 最近一次失败尝试的事实字段（HTTP 状态码 / 上游错误类型 / 上游错误文案）；无失败尝试时依次为 null / 空串 / 空串。服务层只回事实、不拼 UI 摘要：行级错误文案由前端 `web/src/components/logs/error-summary.ts` 的 `rowErrorText` 唯一拼装（列表与详情抽屉同形；ticket 04） |
| duration_ms / time_to_first_token_ms | 总耗时与首字延迟（AG 三延迟字段，ingest 时写入） |
| http_status / public_model / upstream_model / provider | 请求与路由（`public_model` 为实际命中的公开模型名，可能不等于 `requested_model`） |
| upstream_model_id / target_priority | 上游模型行 id 与成员优先级 |
| user_id / user_name / api_key_id / api_key_label | 身份（密钥为掩码 `sk-…后缀`；软删墓碑仍可由原 key id 解析出历史掩码，只有 id 无法解析时为空串） |
| input_tokens / output_tokens / total_tokens / cache_read_tokens / cache_write_tokens | 词元五列（缓存列原始值，未并入输入） |
| cache_ratio | 缓存命中率（%，`cache = cache_read + cache_write`；containment 口径：cached ≤ input 时分母=input；四舍五入 half-up 到 1 位小数；显示与 `cache>` 筛选用同一个值，票 190） |
| throughput_tps / is_stream | 输出速度与是否流式（流式=适配器判定列，无判定时回退 ttft>0；吞吐仅流式且有生成窗口时给值） |
| has_error / has_payload / error | 失败请求标记（与 `has_error` 筛选、状态计数同一谓词：HTTP 状态不在 200 至 299；200 但流式中断保留错误文案、不算失败；不是「有报错原文」）/ 正文存档标记 / 归一化错误文本（适配器采集时归一，只含日志原文，不回填尝试摘要；摘要见 `last_failure_*` 与前端拼装） |
| cost_micro / margin_micro / charge_micro / currency | 三账金额 + 币种（受 §0.5 字段级权限约束，缺权限键缺失） |
| estimate | true：token 数为估算口径（cache 折叠进 input，stage B 待核） |

`has_error` 字段、`has_error` 查询参数与列表响应 `filter_counts` 的 error/ok 计数（票 147 起随 `GET /api/v1/logs` 返回，独立计数端点已删）共用同一谓词（`api/src/l05_service/log_query.py` 的 `failed_request_clause` / `is_failed_row`；看板 `aggregates._ERROR_COUNT_SQL` 由同处的 `failed_request_sql` 生成），口径 = HTTP 状态不在 200 至 299（200 但流式中断不算失败），三者不会各算各的（W13 票 101 收尾；票 53 起筛选取的是「失败请求」而不是「有错误原文」；票 191 换掉了谓词本身）。

注意：`GET /api/v1/logs` 的列表行是**动态 dict**，`requested_model / correlation_key / attempts_count / has_attempts / last_failure_status / last_failure_error_type / last_failure_error_message` 不进入 `web/src/generated/contract.ts`（gen_ts 只覆盖 Pydantic 响应模型）；这些字段由本表 + pytest（`api/tests/integration/test_logs_requested_model.py` 等）与实际响应约束，不要声称契约生成检查覆盖了它们。

### 4.5 配置下发
| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | /api/v1/config/status | config:read | 基座网关当前 hash/listening/detail + active_revision |
| POST | /api/v1/config/apply | 手动重试/显式重新下发（不是常规保存后的第二步）；body {reason?}：拼 IR → IR 自校验 → `adapter.validate(ir)` → 写密钥文件 → 渲染 → 原子写 + AG 热加载 + 读回确认；校验阶段失败不会写出任何密钥文件或配置，版本归档 status=failed，错误码 APPLY_FAILED（见 0.2） |
| POST | /api/v1/config/rollback/{revision_id} | 回滚到指定人工/回滚版本（ADR-079/A04+A09）：归档提供路由与非认证策略意图，客户端认证段由当前 DB 的 `api_key` 策略（含匿名开关）与 `is_key_entitled` 当前有效 keys 重新派生并由驱动 `rebind_client_auth` 替换；始终 `apply` 重绑定后的 artifact（不再 `adapter.rollback` 重放旧 apiKeys/旧 keyHash），active/failed 归档内容与 hash 取 repaired 实际下发物；无有效 key 且认证开启时 `strict + keys: []` fail-closed。驱动无重绑定端口或归档无法安全定位认证段则显式 APPLY_FAILED 并独立归档 failed，旧 active 继续服务。回滚在统一 `_apply_queue` 内（路由亦有 `apply_queue_turn` 依赖，同 session 可重入），结束/异常 finally 释放并清通知/报表缓存；`trigger=auto` 仍不可回滚 → 422 VALIDATION_ERROR（ADR-037 第 5 条） |
| GET | /api/v1/config/revisions | 版本历史（点号路径，不是 /api/v1/config-revisions） |
| GET | /api/v1/config/revisions/latest | 最新一条（见 2.5） |

`POST /api/v1/config/apply` 与 `rollback` 统一走 `l05_service.rollout.Rollout`（唯一 apply/rollback/status/history 入口）；
`operator` 取当前 principal，失败策略由调用方显式选择（`raise` 或 `keep-booked`）。

**版本触发与空模型路由（审计第 2 波 R15/N03，ADR-074）**：

- 操作者发起的全部保存与显式 `POST /api/v1/config/apply` 默认并实际归档 `trigger=manual`；只有后台自动动作（余额越线自动停用/恢复的 `usage_pull`、冷却到期重渲染、账本对账自动调整）显式传 `trigger=auto`。`auto` 版本仍返回 422 拒绝作为回滚目标。
- 内容未变：active 为 `manual`/`rollback` 时手动重试重新下发并返回原 active，不新增重复版本；active 为 `auto` 时操作者的手动保存/显式 apply 即使内容相同也归档一条 `manual` 检查点（旧 `auto` 置 `superseded`），因此管理员主动动作后一定存在可回滚目标。正常 A→B 两次保存留下两条可回滚的 `manual` 版本，回滚到 A 归档新 `rollback` active 且生效内容为 A。
- 当没有任何可渲染的公开模型（禁用/删除最后一个公开模型、停用唯一上游、全部冷却或周期规则命中）时，目标是显式“清空 LLM 路由”的期望配置：`llm.providers/models/virtualModels` 为空，不下发旧模型、旧路由和旧客户端 `keyHash`，旧上游 `*.key` 文件随 apply 成功清理；`apiKey` 开启时渲染 `mode: strict` + `keys: []` 拒绝全部请求（fail-closed）。该空配置走正常 `validate → render → adapter.apply → 确认/归档` 路径，首次 apply 同样适用，不再以“没有可下发模型”为由跳过 apply 却报成功。模型/上游重新启用、冷却解除或新建公开模型后，下一次保存恢复路由并重新物化上游密钥文件。
- `config/status`、`ConfigRevisionOut`、`TriggerKind`、`RevisionStatus` 的字段与枚举不变；空期望态若被驱动校验/写入/确认拒绝，沿用既有失败路径（手动保存返回 APPLY_FAILED 并回滚业务事务，后台 `keep-booked` 归档 `failed` 版本），不会显示为已确认成功。
- 回滚认证重绑定与串行化（审计第 2 波 A04/A09，ADR-079）：归档只保留路由与非认证策略（如 timeout/rate limit）意图；旧 `apiKey`/`keyHash` 永不直接重放。**旧顶层 `mcp:` 段（ADR-107）**：回滚重绑定后先剥离该段再生成新 artifact；版本差异（`GET /api/v1/config/revisions/diff`）两侧归一化后都剥离该段再比较/计数，`current` 侧的 `artifact_hash` 也按脱敏文本计算；启动对账发现 active 行含旧 `mcp:` 时即使磁盘/标记与旧行一致也重新 apply 脱敏产物，并回写该 active 行的 `artifact`/`artifact_hash`。当前认证开启且无有效 key 时任何保存/回滚均输出 `strict + keys: []`；当前关闭时归档中的旧 `apiKey` 被删除；当前启用时归档缺省或旧策略被当前认证块替换。回滚的 `unchanged` 比较与归档 hash 均对 repaired artifact；旧历史行可保留原归档但不再作为历史回放来源，新 repaired `rollback` active 可继续作为回滚目标。
- 余额越线自动停用/恢复（审计第 2 波 A15/D11）：`usage_pull` 先提交本轮账务（扣费/流水/余额）再以 `trigger=auto`、`on_failure=keep-booked` 下发；本轮 crossings 与持久化的 `pending_balance_crossings` 合并一起去重后下发。apply 返回失败、网关校验拒绝、确认超时/失败或管理端点 unavailable 时保留 pending，下一轮 pull 即使没有新事件或新 crossing 也强制重新走 `adapter.apply → wait_for_sync`（`force=True` 只跳过 unchanged 短路，仍保留失败归档）；只有 `confirmed=true` 且 `unavailable=false` 才清空 pending。重试不重复扣费，成功清除后静默轮次不再重发；
- 冷却/周期窗口停机对账（审计第 4 波 R22/D08）：`cooldown_rerender` 不再依赖相邻 poll 的 `since/now` 跳变，而以 `l05_service.availability.effective_availability_signature` 对 `evaluate(session, at_ms)` 的有效封禁/排除集合（上游模型、公开模型、目标）取确定性摘要，并持久化在该任务自己的 `jobs.state_json.last_applied_signature`（与 `usage_pull` 独立 job 行）；同时记录上次确认/对齐的 active revision id。首次启动无水位时以 `trigger=auto` 正常走 `save_and_apply`：期望渲染与 active artifact 相同则 AUTO no-op（不清 active、不新增 auto 版本）并记基线，不一致（停机期间一次性到期、周期窗开启/关闭或渲染配置落后）则重渲染；空用户平台（无 active 且无规则）只记基线不创建空版本。之后每轮比较当前签名与已应用签名；即使签名回到旧基线，若 active revision 已被人工保存/回滚替换，也以 AUTO 对账（内容相同 no-op 并刷新 revision id，内容落后则重渲染）。签名与 active 均未变时不调用 apply；停机期间达多个边界但回到已应用状态时不重复下发。失败或 `confirmed=false`（含管理端点 unavailable）不推进 `last_applied_signature`，记 `pending_signature`，下轮无论签名是否再变都以 `force=True` 重走 `adapter.apply → wait_for_sync`；仅 `confirmed=true` 且 `unavailable=false`（含 force 重下发后确认内容一致）或真实 AUTO no-op 后推进签名并清除 pending。

受管密钥文件清理（ticket 16 / ADR-026 补记）：apply 成功后 best-effort 清理 **`<ag_config_dir>/keys` 下、直接位于该目录的普通 `*.key` 文件**，白名单 = 本次 render 的 `key_files`（路径按 `normcase(abspath)` 比较，Windows 不分大小写）。目录外、非 `.key`、子目录与符号链接永不触碰；旧版单密钥文件名 `{upstream_id}.key` 与上一版 `{id}#{seq}.key` 都会按白名单判定为陈旧。`rendering.prune_key_files(key_files, dry_run=True)` 只返回计划 `{dry_run, stale, deleted, failed}`；rollout 在 apply 成功后才删除，删除失败只记 warning、不把成功 apply 变失败（可人工按日志清理）。响应模型 `ConfigRevisionOut.status`
是 OpenAPI 枚举 `RevisionStatus`（`active | superseded | failed`），前端不再手写第三套词表。

### 4.6 Playground
| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | /api/v1/playground/stream | SSE 透传基座网关，text/event-stream；W9 起在构造响**之前**打开上游请求，非 2xx 返回用户平台错误信封（通常 503 `DATA_PLANE_UNAVAILABLE`，`details.upstream_status` 为上游真实状态），不再把 401/404/503 伪装成 200 空 SSE。转发地址与对话端点来自适配器 `client_contract()`（ADR-029 ticket 04，`endpoint_for("chat.completions")`；适配器无对话端点时 409 `CONFLICT`），系统层不硬编基座网关端口与路径 |

body（`PlaygroundRequest`，全部采样旋钮缺省即不进上游 body）：

- `model` / `messages` 必填；`stream` 恒为 true（服务端注入，客户端不能覆盖）。
- **思考等级 `reasoning_effort`（W6 ticket 18）**：七档枚举 `default|none|low|medium|high|xhigh|max`；
  `default` 表示「不传」，中继层直接丢弃，其余档位原样转发（越界值 422 `VALIDATION_ERROR`）。
- **输出参数（W6 ticket 19）**：`stop` 为非空字符串数组（至多 4 条，UI 单行逗号输入在前端折叠）；
  `top_k`（≥0）、`temperature`（0 至 2）、`top_p`、`frequency_penalty`/`presence_penalty`（-2 至 2）、
  `seed`、`n`（1 至 128）、`response_format`、`logprobs`、`top_logprobs`（0 至 20）、`user` 均真实转发，
  不再是表单摆设。
- **最大输出词元按模型配置校验（W6 ticket 19）**：`max_tokens`/`max_completion_tokens` 超过所选模型
  登记的 `max_output_tokens` 时 422 `VALIDATION_ERROR`（details 带 `registered`）；模型未登记时只受
  通用上限约束（`MAX_TOKEN_LIMIT`）。
- `extra_fields`（面板「额外请求字段」）先并入上游 body：标准参数永远获胜，`model/messages/stream`
  等中继自有键不能被覆盖。
- **SSE 结束标记（D5）**：本端点只做上游 SSE 原文透传，不注入或改写 `[DONE]`；正常一轮以
  `data: [DONE]` 结束。控制台 `sendTurn` 把正常 EOF 但未见 `[DONE]` 判为截断错误：保留已收正文/思考，
  返回非成功的错误行（说明没有收到结束标记、可重试），不计为完成、不显示账本用量。
- **账本对账关联（D5）**：当前响应头/流结束事件都不返回网关 `event_id` 或 `correlation_key`；
  `X-Request-Id` 是用户平台本次 HTTP 请求的编号，不是网关请求日志主键/关联键，上游 completion `id`
  也不在日志行里。Playground 只在 `GET /api/v1/logs` 返回行中按当前登录用户 `user_id`、本次公开模型、
  本次起止时刻的有限容差筛出**唯一候选**后，才把账本数字并入展示用量（真实 0 值同样保留，全部用量字段
  来自账本才显示「已对账」）；零候选、同用户并发歧义、日志尚未回流或日志接口失败都保留「用量估算／未对账」，
  不覆盖估算值。后台对账只在有限延迟内重试，不阻塞对话，离页/取消清理定时器。

### 4.7 用户花费与逐请求台账（ticket 16/17）
| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | /api/v1/bills/my-spend?range=30d&scope=self\|subtree&user_id=&tz= | billing:spend（subtree 另需 billing:subtree，客户 403）。返回 {range, bucket, timezone, from_ms, to_ms, scope, all_users, user:{id,name,role}\|null, summary:{charges/costs/margins per currency + report_currency 汇总}, series:[{start_ms,label,...}], by_user:[...], by_model:[...]}：登录者本人节点或可见子树的花费/成本/毛利聚合；`user_id` 用于子树页切换分支（须可见）。比值/占比由前端计算 |
| GET | /api/v1/ledger?user_id=&kind=&from_ms=&to_ms=&q=&sort=&page_size=&offset= | ledger:read。合并后的余额账本（列表信封）：新写入 charge/topup/adjust，历史 refund 只读保留并可筛选/展示；每条含金额与 `balance_after_micro`、`currency`（展示币种）、`source_currency`（原始币种标签，历史可为 CNY）与 `fx_missing`；新写入仅 USD（A07），历史非 USD 只读保留不改写；按 `created_at_ms desc, id desc` 稳定排序；跨分支 403；金额字段过 §0.5 字段级过滤 |

## 5. 前端旧路径 → 契约基准（t7 历史清单，部分目标已删除，仅保留追溯）

下表是 t7 当时的旧调用与当时的基准路径，前缀都写作 `/admin`；十期（W10，ADR-039）起前缀统一为 `/api/v1`，旧前缀没有兼容别名，表内路径按下面前缀替换后理解。

| 前端旧调用 | 契约基准 | 处理 |
| --- | --- | --- |
| GET /admin/client-keys | GET /admin/api-keys | 改路径 |
| GET /admin/billing/requests | GET /admin/usage/events（请求视角）或 GET /admin/cost/entries（成本视角） | 按页面语义选一个 |
| GET /admin/billing/revenue | GET /admin/reports/trend?metric=charge_micro + GET /admin/charge/entries | 营收页改报表接口 |
| GET /admin/config-revisions | GET /admin/config/revisions | 改点号路径 |
| GET /api/v1/audit-logs | 本文 2.4 | 已补齐 |
| GET /admin/settings | 本文 2.1 | 已补齐 |
| GET /admin/settings/schema | 本文 2.2 | 已补齐 |
| GET /admin/overview | 本文 1（= reports/overview） | 已补齐 |
| GET /admin/config/revisions/latest | 本文 2.5 | 已补齐 |

## 6. 演示数据（seed）

```bash
cd slipstream/api
PYTHONPATH=src python scripts/seed_demo.py        # 重置库 + 写入 7 天演示数据（可重复执行、幂等）
PYTHONPATH=src python scripts/seed_demo.py --keep # 仅用于空 schema；已有数据会拒绝执行
PYTHONPATH=src python -m uvicorn l06_api.app:create_app --factory --port 3700
```

seed 覆盖（连续跑两次后的真实计数，幂等；W7 t14 实测）：**无厂商域（ADR-030）**，
4 上游（`name` 由连接地址生成：open-bigmodel-cn 是**一个上游三把等权密钥**，api-nebula-example
与两个本地 127-0-0-1:800x 各一把，共 6 条上游密钥；每行带可选 `alias` 字段，seed 默认留空；ADR-026 多密钥平权）/
16 上游模型（15 个带成本 cost_input/output_per_1m + 1.2 倍率 markup，1 个故意未定价）/
24 公开模型（16 个 W9 自动直调 + 8 个手建：6 failover + 2 weighted）/ 32 目标 / 6 用户（根用户 Admin + 两层分销树，5 把 sk- 客户端密钥 + 充值流水）/
15 个模型带进价（另 30 条缓存价，挂 `upstream_model_id`：cache_read / cache_write 各 15）/
7 天 252 条用量事件（cost 与 charge 各 3 条缺价 unpriced）/ 245 条计费流水 /
2 条配置版本（operator 张三 superseded / 李四 active）/ 61 条审计 / 13 条 app_settings /
2 条可用性规则（ban + cooldown，无排期窗口）/ **6 个账号全部可登录**（W7：每个用户都有登录名与密码，
没有「无登录帐户」的行）：root（根用户 Admin，管理用户 `admin`）、admin（内部平台，管理用户 `admin`）、
lisi（数据分析组，分销商 `reseller`）、wangwu（试用-临时，客户 `customer`）、finance（财务对账，客户 `customer`）、
loadtest（压测环境，客户 `customer`）。默认密码 admin，可用 `SLIPSTREAM_DEMO_ADMIN_PASSWORD` 覆盖，
首次登录后修改。

settings 六个可编辑键均已有值：base_currency=USD、timezone=Asia/Shanghai、
log_retention_days=30、audit_retention_days=180、default_tokens_per_minute=60000、default_concurrency=8。
另有策略/护栏两份可编辑样例（policy_config / guardrail_config）；旧裸 MCP 样例不再 seed（mcp_json 仅由迁移 0019 写为不可展示墓碑）与
`priority_semantics=v2` 标记。旧库升级：`migrate_priority_v2.py`、`migrate_multikey_v2.py`、`migrate_roles_w6.py` 均已在 W7 清理时删除；读取路径（`key_count`/`list_keys`/`has_api_key`）只认 `upstream_keys` 行，旧库直接用 W10 基线重建（`init_db` 建库即带 `upstream_keys`，seed/CRUD 只写密钥行）；新库无需执行任何迁移脚本。

自检：先 seed 并起自己的实例，再 `python api/tests/smoke_api.py --base <自己的实例地址>`（不传 `--base` 会报错退出，不默认连接任何固定端口）。当前基线实测 **33/33 通过**
（含登录、未认证 401、伪造头、限流、logout；smoke 脚本共 26 个 check 调用点，其中两个循环展开后
总数为 33）。

## 7. 跨域（CORS）

默认是**单端口同源部署**：`cd web && npm run build` 的产物由用户平台在 `http://localhost:3700` 直接托管
（SPA 深链回退 index.html；`/api/v1`、`/api`、`/openapi.json`、`/docs` 仍走 JSON/文档，不会被回退成 HTML）。
前端 `API_BASE` 默认空串（相对路径），因此不触发 CORS。

仅当单独起 Vite dev（5173，HMR）或前后端分离时才需要 CORS：默认白名单 `http://localhost:5173`、
`http://127.0.0.1:5173`，可用环境变量 `SLIPSTREAM_CORS_ORIGINS`（逗号分隔）追加。

会话 cookie 是 `HttpOnly + SameSite=Lax`，浏览器只会把它随**同站点**请求发送。单端口部署天然同源；
分离部署时管理台与 API 必须使用同一主机名（端口可不同），统一用 `localhost`，不要混用
`localhost` 与 `127.0.0.1`，否则登录后下一次请求就不带 cookie，会立刻被打回登录页。跨站部署需
HTTPS + `SameSite=None; Secure`，本 ticket 不启用。

## 8. 附录：逐接口 curl + 真实响应（2026-11-17 03:2x 对 3700 实测）

> 本附录是 2026-11-17 的历史实测快照，示例里的 `/admin` 前缀是当时写法；十期起前缀为 `/api/v1`，本附录未重新实测。

> **历史实测快照**：端点、字段与错误语义以正文（§0 至 §7）与 §9 自动总表为准；此后删除的端点（`PUT /admin/public-models/{id}/targets`、`GET /admin/traces/{trace_id}`）与新增端点（`POST .../models/probe`、`GET .../attempts`、flow `collapse`）不逐一回填本附录。示例响应里的旧字段（如单密钥时代的 `channel` 措辞）按「上游/公开模型」理解。

所有示例共用：

```bash
B=http://127.0.0.1:3700/api/v1
J=.slipstream-cookies.txt
curl -s -c "$J" -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"admin"}' $B/auth/login
```

除登录/健康检查外，后续请求都带上会话 cookie（`-b "$J"`）。

### 8.1 列表信封类

```bash
curl -s -b "$J" $B/public-models | head -c 500
```
```json
{"items":[{"id":"pmdl2b8568b4cad44dcb9cfd8e269526c69a","name":"glm-5.3",
  "routing_mode":"failover","note":"旗舰对话模型，三层降级","enabled":true,
  "created_at_ms":1794875743970,"targets":[{"target_upstream_model_id":"umdlf8166bfcd98a4dcaaee3c1521170d2ac",
  "priority":1,"weight":0,"conditions":""}]}],
 "total":24,"total_capped":false,"next_offset":null}
```

```bash
curl -s -b "$J" $B/logs?page_size=25 | head -c 500
```
```json
{"items":[{"id":"evt_...","created_at_ms":1794875743970,"request_model":"glm-5.3",
  "http_status":200,"duration_ms":812,"cost_micro":3127,"charge_micro":3753}],
 "total":10000,"total_capped":true,"next_offset":25}
```

```bash
curl -s -b "$J" $B/ledger?page_size=25 | head -c 400
```
```json
{"items":[{"id":"ledg_...","kind":"charge","amount_micro":3753,
  "balance_after_micro":1240000,"created_at_ms":1794875743970}],
 "total":10000,"total_capped":true,"next_offset":25}
```

```bash
curl -s -b "$J" $B/admins   # 已移除（ADR-019）：控制台账号并入 /admin/users，见 §3.6
```

### 8.2 自定义对象类

```bash
curl -s -b "$J" "$B/logs?query=billing:unpriced" | head -c 300
```
```json
{"total":3,"items":[{"event_id":"seed_evt_6_015","cost_micro":null,"charge_micro":null}],"next_offset":null}
```

```bash
curl -s -b "$J" $B/reports/overview
```
```json
{"requests":252,"input_tokens":429710,"output_tokens":174779,"charge_micro":1667295,
 "cost_micro":1389420,"margin_micro":277875,"currency":"CNY","latency_p50_ms":3144,
 "latency_p95_ms":4912,"ttft_p50_ms":796,"estimate_note":"token amounts fold cache into input (stage B pending)"}
```

```bash
curl -s -b "$J" "$B/reports/trend?metric=requests&range=7d"
```
```json
{"metric":"requests","range":"7d","points":[{"day":"2026-11-11","metric":"requests","value":40},
 {"day":"2026-11-12","metric":"requests","value":36},{"day":"2026-11-13","metric":"requests","value":35},
 {"day":"2026-11-14","metric":"requests","value":37},{"day":"2026-11-15","metric":"requests","value":33}],
 "estimate_note":"..."}
```

```bash
curl -s -b "$J" $B/settings
```
```json
{"items":[{"key":"base_currency","value":"USD"
 {"key":"timezone","value":"Asia/Shanghai","label":"展示时区","updated_at":"2026-11-17T00:35:43.844Z"},
 {"key":"log_retention_days","value":"30","label":"请求日志保留天数","updated_at":"..."},
 {"key":"audit_retention_days","value":"180","label":"审计日志保留天数","updated_at":"..."},
 {"key":"default_tokens_per_minute","value":"60000","label":"默认 Token 限速（每密钥）","updated_at":"..."},
 {"key":"default_concurrency","value":"8","label":"默认并发上限（每密钥）","updated_at":"..."}]}
```

```bash
curl -s -b "$J" $B/audit-logs?limit=2
```
```json
{"items":[{"id":"aud...","actor":"李四","action":"apply_config","target":"config_revision","detail":"{...}","created_at":"2026-11-17T03:10:00+00:00"}],"total":69,"next_offset":2}
```

```bash
curl -s -b "$J" "$B/logs?page_size=25&has_error=false&sort=duration_ms&order=desc"
```
```json
{"total":252,"items":[{"event_id":"seed_evt_6_000","started_at_ms":1794408340000,"completed_at_ms":1794408343184,"duration_ms":3184,"time_to_first_token_ms":812,"public_model":"glm-5.3","upstream_model":"glm-5.3","http_status":200,"user_name":"user6201055…","api_key_label":"sk-…","input_tokens":3037,"output_tokens":218,"total_tokens":3255,"cache_read_tokens":0,"cache_write_tokens":0,"cache_ratio":null,"throughput_tps":null,"is_stream":true,"has_error":false,"cost_micro":3127,"charge_micro":3753,"margin_micro":626,"currency":"CNY","estimate":true}],"next_offset":2}
```

> 说明：8.2 中 unpriced.charge / logs 的条数与字段以服务端实测为准；若与本文不一致，
> 以实测为准并回写本文（契约唯一来源是本文件）。

## 9. 端点总表（自动生成，勿手改）

本节是接口面的唯一总表：路径与操作计数、每个端点的说明和所需权限都由
`api/scripts/gen_ts.py` 从 FastAPI OpenAPI 生成；手写解释见 §1 至 §4，历史实测快照见 §8。

<!-- generated:start -->
本节由 `python api/scripts/gen_ts.py` 从 FastAPI OpenAPI 自动生成（路径数、操作数与端点表），请勿手改；改动路由、权限或接口说明后重新运行生成。

**接口面基线：122 条路径 / 156 个操作**（不含 `/docs`、`/openapi.json`）。

| 方法 | 路径 | 说明 | 所需权限 |
| --- | --- | --- | --- |
| GET | `/api/v1/api-keys` | List Keys | `apikeys:read` |
| GET | `/api/v1/api-keys/filter-counts` | Key Filter Counts | `apikeys:read` |
| GET | `/api/v1/api-keys/{key_id}` | Get Key | `apikeys:read` |
| PATCH | `/api/v1/api-keys/{key_id}` | Rename Key | `apikeys:write` |
| DELETE | `/api/v1/api-keys/{key_id}` | Delete Key | `apikeys:write` |
| POST | `/api/v1/api-keys/{key_id}/reveal` | Reveal Key | `apikeys:write` |
| POST | `/api/v1/api-keys/{key_id}/rotate` | Rotate Key | `apikeys:write` |
| PATCH | `/api/v1/api-keys/{key_id}/status` | Patch Key Status | `apikeys:write` |
| GET | `/api/v1/audit-logs` | List Audit Logs | `audits:read` |
| GET | `/api/v1/audit-logs/filter-counts` | Audit Filter Counts | `audits:read` |
| GET | `/api/v1/auth-failures` | List Auth Failures | `auth_failures:read` |
| POST | `/api/v1/auth/change-password` | Change Password | 无 |
| POST | `/api/v1/auth/login` | Login | 无 |
| GET | `/api/v1/auth/login-notice` | Login Notice | 无 |
| POST | `/api/v1/auth/logout` | Logout | 无 |
| GET | `/api/v1/auth/me` | Me | 无 |
| PATCH | `/api/v1/auth/me` | Update Me | 无 |
| POST | `/api/v1/auth/oidc/bind/start` | Oidc Bind Start | 无 |
| GET | `/api/v1/auth/oidc/bindings` | List Oidc Bindings | 无 |
| GET | `/api/v1/auth/oidc/callback` | Oidc Callback | 无 |
| GET | `/api/v1/auth/oidc/login` | Oidc Login | 无 |
| GET | `/api/v1/auth/oidc/status` | Oidc Status | 无 |
| PUT | `/api/v1/auth/preferences` | Put Preferences | 无 |
| GET | `/api/v1/availability-rules` | List Rules | `availability:read` |
| POST | `/api/v1/availability-rules` | Create Rule | `availability:write` |
| GET | `/api/v1/availability-rules/{rule_id}` | Get Rule | `availability:read` |
| PATCH | `/api/v1/availability-rules/{rule_id}` | Update Rule | `availability:write` |
| DELETE | `/api/v1/availability-rules/{rule_id}` | Delete Rule | `availability:write` |
| GET | `/api/v1/bills/my-spend` | My Spend | `billing:spend` |
| GET | `/api/v1/bootstrap` | Bootstrap | 无 |
| POST | `/api/v1/config/apply` | Apply Config | `config:write` |
| GET | `/api/v1/config/revisions` | List Revisions | `config:read` |
| GET | `/api/v1/config/revisions/diff` | Diff Revisions | `config:read` |
| POST | `/api/v1/config/rollback/{revision_id}` | Rollback | `config:write` |
| GET | `/api/v1/config/status` | Config Status | `config:read` |
| GET | `/api/v1/connection` | Connection Info | 无 |
| GET | `/api/v1/gateway/runtime` | Gateway Runtime | 无 |
| GET | `/api/v1/guardrails` | Guardrails | `policies:read` |
| PUT | `/api/v1/guardrails` | Update Guardrails | `policies:write` |
| DELETE | `/api/v1/guardrails` | Reset Guardrails | `policies:write` |
| POST | `/api/v1/guardrails/validate` | Validate Guardrails | `policies:read` |
| GET | `/api/v1/health` | Health | 无 |
| GET | `/api/v1/ledger` | List Ledger | `ledger:read` |
| GET | `/api/v1/logs` | Search Logs | `logs:read` |
| GET | `/api/v1/logs/query-syntax` | Log Query Syntax | `logs:read` |
| GET | `/api/v1/logs/{event_id}` | Log Detail | `logs:read` |
| GET | `/api/v1/logs/{event_id}/attempts` | Log Attempts | `logs:read` |
| GET | `/api/v1/logs/{event_id}/payload` | Log Payload | `logs:read` |
| GET | `/api/v1/mcp/admin/audience-options` | List Audience Options | `mcp:manage` |
| GET | `/api/v1/mcp/admin/services` | List Service Drafts | `mcp:manage` |
| POST | `/api/v1/mcp/admin/services` | Create Service Draft | `mcp:manage` |
| GET | `/api/v1/mcp/admin/services/{service_id}` | Get Service Draft | `mcp:manage` |
| PATCH | `/api/v1/mcp/admin/services/{service_id}` | Update Service Draft | `mcp:manage` |
| DELETE | `/api/v1/mcp/admin/services/{service_id}` | Delete Managed Service | `mcp:manage` |
| PUT | `/api/v1/mcp/admin/services/{service_id}/audience` | Update Service Audience | `mcp:manage` |
| POST | `/api/v1/mcp/admin/services/{service_id}/cleanup` | Cleanup Managed Service | `mcp:manage` |
| POST | `/api/v1/mcp/admin/services/{service_id}/disable` | Disable Managed Service | `mcp:manage` |
| POST | `/api/v1/mcp/admin/services/{service_id}/enable` | Enable Managed Service | `mcp:manage` |
| PUT | `/api/v1/mcp/admin/services/{service_id}/secret-bindings` | Update Service Secret Bindings | `mcp:manage` |
| GET | `/api/v1/mcp/admin/sources` | List Approved Sources | `mcp:manage` |
| GET | `/api/v1/mcp/catalog` | List Available Mcp Services | `mcp:use` |
| POST | `/api/v1/mcp/runtime/use-authorizations` | Query Mcp Use Authorization | 无 |
| GET | `/api/v1/model-targets` | List Model Targets | `model_targets:read` |
| GET | `/api/v1/my/models` | My Models | 无 |
| GET | `/api/v1/notifications` | List Notifications | 无 |
| GET | `/api/v1/notifications/count` | Count Notifications | 无 |
| GET | `/api/v1/onboarding` | Onboarding | 无 |
| GET | `/api/v1/permissions` | List Permissions | `roles:read` |
| POST | `/api/v1/playground/stream` | Playground Stream | `playground:use` |
| GET | `/api/v1/policies` | Current Policies | `policies:read` |
| PUT | `/api/v1/policies` | Update Policies | `policies:write` |
| DELETE | `/api/v1/policies` | Reset Policies | `policies:write` |
| POST | `/api/v1/policies/validate` | Validate Policies | `policies:read` |
| PUT | `/api/v1/policy-bundle` | Update Policy Bundle | `policies:write` |
| GET | `/api/v1/prices/export` | Export Prices | `upstream_models:read` |
| POST | `/api/v1/prices/import` | Import Prices | `billing:cost`、`upstream_models:write` |
| GET | `/api/v1/prices/public-models` | Public Model Prices | `public_models:read` |
| GET | `/api/v1/public-models` | List Public Models | `public_models:read` |
| POST | `/api/v1/public-models` | Create Public Model | `public_models:write` |
| PATCH | `/api/v1/public-models/batch` | Batch Public Models | `public_models:write` |
| GET | `/api/v1/public-models/filter-counts` | Public Model Filter Counts | `public_models:read` |
| GET | `/api/v1/public-models/{public_model_id}` | Get Public Model | `public_models:read` |
| PATCH | `/api/v1/public-models/{public_model_id}` | Update Public Model | `public_models:write` |
| DELETE | `/api/v1/public-models/{public_model_id}` | Delete Public Model | `public_models:write` |
| GET | `/api/v1/reports/flow` | Flow | `reports:read` |
| GET | `/api/v1/reports/heatmap` | Heatmap | `reports:read` |
| GET | `/api/v1/reports/latency` | Latency | `reports:read` |
| GET | `/api/v1/reports/margin` | Margin | `billing:cost` |
| GET | `/api/v1/reports/overview` | Overview | `reports:read` |
| GET | `/api/v1/reports/timeseries` | Timeseries | `reports:read` |
| GET | `/api/v1/roles` | List Roles | `roles:read` |
| POST | `/api/v1/roles` | Create Role | `roles:write` |
| PATCH | `/api/v1/roles/{role_id}` | Patch Role | `roles:write` |
| DELETE | `/api/v1/roles/{role_id}` | Delete Role | `roles:write` |
| GET | `/api/v1/settings` | Get Settings | `settings:read` |
| PUT | `/api/v1/settings` | Put Settings | `settings:write` |
| GET | `/api/v1/settings/addresses` | Get Settings Addresses | `settings:read` |
| POST | `/api/v1/settings/addresses/test` | Post Settings Address Test | `settings:read` |
| GET | `/api/v1/settings/fx` | Get Fx Settings | `settings:read` |
| PUT | `/api/v1/settings/fx` | Put Fx Settings | `settings:write` |
| POST | `/api/v1/settings/fx/sync` | Sync Fx Now | `settings:write` |
| GET | `/api/v1/settings/oidc` | Get Oidc Settings | `settings:read` |
| PUT | `/api/v1/settings/oidc` | Put Oidc Settings | `settings:write` |
| POST | `/api/v1/settings/oidc/test` | Test Oidc Settings | `settings:write` |
| GET | `/api/v1/settings/schema` | Get Settings Schema | `settings:read` |
| GET | `/api/v1/system-status` | System Status | 无 |
| GET | `/api/v1/upstream-models` | List Upstream Models | `upstream_models:read` |
| POST | `/api/v1/upstream-models` | Create Upstream Model | `billing:cost`、`upstream_models:write` |
| POST | `/api/v1/upstream-models/adopt-modelsdev` | Adopt Modelsdev Batch | `billing:cost`、`upstream_models:write` |
| PATCH | `/api/v1/upstream-models/batch` | Batch Upstream Models | `upstream_models:write` |
| GET | `/api/v1/upstream-models/filter-counts` | Upstream Model Filter Counts | `upstream_models:read` |
| GET | `/api/v1/upstream-models/modelsdev-candidates` | Modelsdev Candidates | `upstream_models:read` |
| GET | `/api/v1/upstream-models/modelsdev-status` | Modelsdev Status | `upstream_models:read` |
| GET | `/api/v1/upstream-models/{upstream_model_id}` | Get Upstream Model | `upstream_models:read` |
| PATCH | `/api/v1/upstream-models/{upstream_model_id}` | Update Upstream Model | `billing:cost`、`upstream_models:write` |
| DELETE | `/api/v1/upstream-models/{upstream_model_id}` | Delete Upstream Model | `upstream_models:write` |
| POST | `/api/v1/upstream-models/{upstream_model_id}/adopt-modelsdev` | Adopt Modelsdev One | `billing:cost`、`upstream_models:write` |
| PUT | `/api/v1/upstream-models/{upstream_model_id}/modelsdev-binding` | Bind Modelsdev Entry | `billing:cost`、`upstream_models:write` |
| DELETE | `/api/v1/upstream-models/{upstream_model_id}/modelsdev-binding` | Clear Modelsdev Binding | `upstream_models:write` |
| POST | `/api/v1/upstream-models/{upstream_model_id}/modelsdev-draft` | Preview Modelsdev Draft | `billing:cost`、`upstream_models:write` |
| GET | `/api/v1/upstreams` | List Upstreams | `upstreams:read` |
| POST | `/api/v1/upstreams` | Create Upstream | `upstreams:write` |
| PATCH | `/api/v1/upstreams/batch` | Batch Upstreams | `upstreams:write` |
| GET | `/api/v1/upstreams/filter-counts` | Upstream Filter Counts | `upstreams:read` |
| GET | `/api/v1/upstreams/{upstream_id}` | Get Upstream | `upstreams:read` |
| PATCH | `/api/v1/upstreams/{upstream_id}` | Patch Upstream | `upstreams:write` |
| DELETE | `/api/v1/upstreams/{upstream_id}` | Delete Upstream | `upstreams:write` |
| POST | `/api/v1/upstreams/{upstream_id}/discover-models` | Discover Models | `upstreams:write` |
| POST | `/api/v1/upstreams/{upstream_id}/import-models` | Import Models | `billing:cost`、`upstreams:write` |
| GET | `/api/v1/upstreams/{upstream_id}/keys` | List Keys | `upstreams:read` |
| POST | `/api/v1/upstreams/{upstream_id}/keys` | Add Key | `upstreams:write` |
| POST | `/api/v1/upstreams/{upstream_id}/keys/batch-delete` | Batch Delete Keys | `upstreams:write` |
| POST | `/api/v1/upstreams/{upstream_id}/keys/test` | Test Keys | `upstreams:write` |
| PATCH | `/api/v1/upstreams/{upstream_id}/keys/{key_id}` | Patch Key | `upstreams:write` |
| DELETE | `/api/v1/upstreams/{upstream_id}/keys/{key_id}` | Delete Key | `upstreams:write` |
| POST | `/api/v1/upstreams/{upstream_id}/keys/{key_id}/replace` | Replace Key | `upstreams:write` |
| POST | `/api/v1/upstreams/{upstream_id}/models/probe` | Probe Models | `upstream_models:write` |
| GET | `/api/v1/upstreams/{upstream_id}/models/test-results` | Model Test Results | `upstream_models:read` |
| GET | `/api/v1/upstreams/{upstream_id}/transforms` | Get Transforms | `transforms:read` |
| PUT | `/api/v1/upstreams/{upstream_id}/transforms` | Put Transforms | `transforms:write` |
| POST | `/api/v1/upstreams/{upstream_id}/transforms/preview` | Preview Transforms | `transforms:read` |
| POST | `/api/v1/upstreams/{upstream_id}/transforms/sample` | Sample Transforms | `transforms:read` |
| POST | `/api/v1/usage/pull` | Pull Now | `logs:pull` |
| GET | `/api/v1/users` | List Users | `users:read` |
| POST | `/api/v1/users` | Create User | `users:create` |
| PATCH | `/api/v1/users/batch` | Batch Users | 无 |
| POST | `/api/v1/users/batch-delete` | Batch Delete Users | `users:delete` |
| GET | `/api/v1/users/filter-counts` | User Filter Counts | `users:read` |
| GET | `/api/v1/users/tree` | User Tree View | `users:read` |
| GET | `/api/v1/users/{user_id}` | Get User | `users:read` |
| PATCH | `/api/v1/users/{user_id}` | Update User | `users:update` |
| DELETE | `/api/v1/users/{user_id}` | Delete User | `users:delete` |
| POST | `/api/v1/users/{user_id}/api-keys` | Issue Key | `apikeys:write` |
| POST | `/api/v1/users/{user_id}/balance` | Topup Balance | `billing:credit` |
| POST | `/api/v1/users/{user_id}/balance/adjust` | Adjust Balance | `billing:credit` |
| PUT | `/api/v1/users/{user_id}/password` | Set User Password | `users:update` |

说明取自接口函数首行；长破折号与 en dash 按现行 docs 规范替换为半角横线；「无」表示接口没有声明权限键。
<!-- generated:end -->
