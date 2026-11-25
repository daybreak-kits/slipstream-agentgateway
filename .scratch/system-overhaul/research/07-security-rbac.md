# 07 · 安全、认证与权限审计

> 研究票 [`../issues/07-security-rbac.md`](../issues/07-security-rbac.md) ｜ 约定见 [`00-conventions.md`](00-conventions.md) ｜ 证据目录 `../evidence/07-security-rbac/`
>
> 方法：静态审计（源码一手证据：`路径:行号`）+ 隔离实例实测（自起用户平台 `127.0.0.1:3897`，Lead 预起基座网关只读探测 `127.0.0.1:15000 / [::]:15020`）+ 依赖审计（`npm audit` / `uvx pip-audit`，均联网）。
> 未读取任何真实上游凭据，未修改仓库任何文件，未向 3700/3600/8000 发过请求，未执行任何 docker 命令。

---

## 结论

1. **P0** — 基座网关自带的管理接口**完全没有鉴权**：不带任何凭据 `GET http://127.0.0.1:15000/api/config/raw` 即返回 43206 字节整份运行配置，内含上游地址、8 条客户端密钥的 sha256 与其归属 user_id/key_id、密钥文件路径、服务器绝对路径、以及 `mcp.targets` 的 `npx server-fs` 子进程命令（已复现）。
2. **P0** — **客户角色的读侧没有任何对象级范围**：`wangwu` 登录后读 `GET /admin/logs` 拿到全平台 252 条日志（5 个不同 user_name/user_id 混排）、`GET /admin/audit-logs` 拿到 61 条含 `reveal_key` 的审计行、`GET /admin/charge/entries` 与 `GET /admin/billing/ledger` 拿到全部用户的花费、`GET /admin/reports/overview` 拿到全平台花费总额 `charge_micro=1457415`（已复现）。
3. **P0** — **登录限流可被 `X-Forwarded-For` 伪造绕过**：限流键是 `username + request.client.host`，而 uvicorn 默认 `proxy_headers=True / forwarded_allow_ips=127.0.0.1`，同机任何客户端都能改写该头；实测轮换该头 20 次口令猜测 **0 次** 被 429 拦下（已复现）。
4. **P0** — **默认部署即高危**：默认 `SLIPSTREAM_SECRET_KEY=dev-only-change-me`、`SLIPSTREAM_ADMIN_PASSWORD=admin`，启动既不强制改密也不打告警；`docker-compose.yml` **完全没有设置 secret_key**，并把用户平台发布到宿主机 `0.0.0.0:3700`（无 TLS），基座网关会话 cookie 默认不带 `Secure`（代码路径 + 隔离实例实测）。
5. **P1** — **`Dockerfile` 下载基座网关二进制无任何校验和**，GitHub 不可达时**静默回退第三方镜像 `gh-proxy.com`**，只跑 `--version` 就当验证（代码路径已确认）。
6. **P1** — 适配层**不渲染** `config.adminAddr / statsAddr / readinessAddr / sensitiveHeaders / ui.policies`，于是基座网关管理界面固定绑 `127.0.0.1:15000`、指标与就绪绑 `[::]`（**全网卡**，实测从宿主全局 IPv6 地址 `2408:8956:...` 可达）且无鉴权；同时 AG 的 UI 鉴权只能靠 `ui.policies`（oidc/jwtAuth/basicAuth/apiKey/csrf）打开，没渲染就等于没有鉴权面。
7. **P1** — 基座网关管理接口上存在**未鉴权的写端点**（`POST /api/config`、`POST /api/config/raw`、`PUT /api/config/resources/{id}`、`POST /api/logs/get` 带 `includePayload`、`POST /api/cel`），可改写基座网关运行配置与日志视图（按工单只读约定**未发任何写请求**，结论来自 AG UI 包静态抽取 + 同一 API 面读端点免鉴权的事实）。
8. **P1** — 会话 cookie 默认无 `Secure`；`SLIPSTREAM_CORS_ORIGINS=*` 时 Starlette 会**反射任意 Origin 并带 `Access-Control-Allow-Credentials: true`**（已复现于隔离复现脚本），而 `allow_credentials` 在代码里恒为 `True`。
9. **P1** — 权限注册表里的 `admins:read` / `admins:write` **在后端没有任何强制点**；角色分配实际由 `users:update` 把关，于是分销商用 `users:update` 就能把自己子树的用户提升为 `reseller`（已复现）。
10. **P2** — `/docs`、`/openapi.json`、`/redoc` 免鉴权暴露全量 API 契约；响应缺 `X-Frame-Options / CSP / X-Content-Type-Options / HSTS` 且带 `server: uvicorn`；无请求体大小上限（60 MB body 被完整解析）；`npm audit` 与 `pip-audit` 均为 **0 漏洞**，但 Python 侧依赖**只有下限、没有上锁也没有 lock 文件**。

---

## 发现清单

| ID | 严重度 | 目标标签 | 现象 | 证据 | 根因 | 建议方向 | 置信度 |
|---|---|---|---|---|---|---|---|
| R07-001 | P0 | 安全 | 基座网关自带管理接口免鉴权，`GET /api/config/raw` 直接吐出整份运行配置（上游 baseUrl、8 条客户端密钥 sha256 及其 `key_id`/`user_id` 归属、密钥文件相对路径、`config.logging.database.url` 的服务器绝对路径、`mcp.targets` 的 `npx server-fs` 子进程命令、`frontendPolicies.tracing.host`） | `out/dp_api_config_raw.body`（43206 B）、`out/dp_api_runtime.body`、`out/dp_config_dump.body`（658 KB）、`out/dp_api_config_resources.body` | AG 的 UI/管理 API 鉴权完全由 `ui.policies`（oidc / jwtAuth / basicAuth / apiKey / csrf）驱动（`ops/experiments/ag-lab/schema-config.json` 的 `LocalUIPolicy`），适配层渲染的配置里**没有 `ui:` 段**，等于没开鉴权 | 适配层渲染 `ui.policies`（至少 `csrf` + `basicAuth`/`apiKey`），或把管理/指标/就绪三个监听改到 unix socket / 只绑 loopback 并在文档里声明基座网关管理面必须与用户平台同机同用户 | 高（读端点实测 200 + schema 一手） |
| R07-002 | P0 | 安全 | 客户（`wangwu`，18 权限）读侧全无对象级范围：`/admin/logs` 返回全平台 252 条（5 个他人 user_id）、`/admin/logs/{id}` 与 `/attempts` 对他人事件返回 200、`/admin/logs/{id}/payload` 仅凭 `logs:read` 即可读他人 prompt/响应、`/admin/audit-logs` 61 条含 `reveal_key`、`/admin/charge/entries` 与 `/admin/billing/ledger` 全量花费带 user_id、`/admin/reports/*` 全局汇总（`charge_micro=1457415`）、`/admin/reports/flow` 枚举全部 user:/key:/model:/upstream 节点、`/admin/upstreams` 暴露真实厂商与内网 base_url | `out/r07_customer_logs.json`、`out/r07_customer_audit_reveal.json`、`out/r07_money_reports_overview.json`、`out/r07_money_charge_entries.json`、`out/r07_money_billing_ledger.json`、`out/r07_scope_matrix.json`；代码：`api/src/l06_api/routers_ops.py:307`（日志无 scope）、`api/src/l06_api/routers_usage.py:49`（用量事件无 scope）、`api/src/l06_api/routers_meta.py:169`（审计无 scope）、`api/src/l06_api/routers_billing.py:131`（花费无 scope）、`api/src/l06_api/routers_log_payload.py:23`（正文无 scope） | 权限键只表达"能不能看这一类数据"，没有第二层"能看谁的"。`user_tree.visible_ids` 只被 users / api-keys / usage.ledger / usage.daily / bills 用到，日志、审计、花费、报表这四个面完全没接入 | 引入统一的"读范围"概念并接到这 5 个面（admin=全部、reseller=子树、customer=本人）；审计与配置版本另设独立可见性（见"待用户裁决"） | 高（实测 + 代码路径） |
| R07-003 | P0 | 安全 | 登录限流可被 `X-Forwarded-For` 伪造完全绕过：固定伪造 IP 仍 5 次后 429（限流生效），但轮换伪造 IP 时 20 次口令猜测 **0 次** 被拦；加 `X-Real-IP`/`Forwarded` 同样无效 | `out/r07_probe_results_round4.json` 的 `xff_same_ip_fresh` / `xff_rotating_ip_fresh`；代码：`api/src/l05_service/auth.py:229`（限流键 `username|client_ip`）、`api/src/l06_api/routers_auth.py:57`（`_client_ip` 取 `request.client.host`） | `request.client.host` 在 uvicorn 默认 `proxy_headers=True` + `forwarded_allow_ips=127.0.0.1` 下**会被请求头改写**；限流又只按 (username, IP) 分桶，没有"按 username 全局"的兜底 | 限流键改用可信代理解析后的地址，并额外加一条"按 username 的全局桶"（不依赖 IP）；或在受信代理后强制 `proxy_headers=False` 并由代理层自己限流 | 高（实测复现） |
| R07-004 | P0 | 安全 | 默认部署即高危：默认 `SLIPSTREAM_SECRET_KEY=dev-only-change-me`（落库加密主密钥）、`SLIPSTREAM_ADMIN_PASSWORD=admin`，启动**不强制改密、不告警**；`docker-compose.yml` 完全未设 secret_key，并把用户平台发布到宿主机 `0.0.0.0:3700`（无 TLS）；会话 cookie 默认无 `Secure` | `api/src/l01_core/settings.py:101`、`:115`、`:106`；`docker-compose.yml:56-72`；`Dockerfile:49`（`--host 0.0.0.0`）；`.env.example:35`、`.env.docker.example`；实测：默认口令 `admin12345` 直接登录成功、`set-cookie` 无 `Secure`（`out/r07_probe_results_round4.json` 的 `cookie_attrs`） | 默认值是"开发便利"且没有启动自检；密钥派生是 `sha256(secret_key)` 无 KDF（`api/src/l01_core/crypto.py:40`、`:19`），默认主密钥已知 = 所有落库密钥与上游密钥文件对拿到库/拿到配置目录的人等于明文 | 启动时对默认 secret_key / 默认口令 / `cookie_secure=False` 明确拒绝或强告警并写日志；secret_key 改用 scrypt/PBKDF2 派生 + 随机 salt；compose 默认 `SLIPSTREAM_PORT` 绑 127.0.0.1 | 高 |
| R07-005 | P1 | 安全 | `Dockerfile` 下载基座网关二进制**无 sha256/签名校验**，GitHub 不可达时静默回退第三方镜像 `gh-proxy.com`，仅 `--version` 就算"验证通过" | `Dockerfile:26-30` | 构建参数 `AGENTGATEWAY_DOWNLOAD_URL` 可任意换源，且 fallback 目标是把 GitHub URL 拼到 `https://gh-proxy.com/` | 钉死 sha256（`sha256sum -c`），fallback 改成"同一 sha256 校验失败即构建失败"而不是换源；镜像站只作"同校验值"的传输加速 | 高（代码路径） |
| R07-006 | P1 | 安全 | 基座网关管理接口存在**未鉴权写端点**：`POST /api/config`（结构化改配置）、`POST /api/config/raw`（改写整份 YAML）、`PUT /api/config/resources/{id}`、`POST /api/logs/get`（`includePayload:true` 取请求/响应正文）、`POST /api/cel`（CEL 求值）、`POST /api/costs/refresh-base` | `out/dp_admin_api_endpoints.md`（从 AG 自带 UI 包静态抽取）；`out/dp_api_config_raw.body`（同 API 面读端点免鉴权实测 200） | 与 R07-001 同源：AG 管理 API 的鉴权完全靠 `ui.policies`，未渲染即无鉴权；未渲染 `csrf` 段也意味着没有 Origin 校验 | 同 R07-001；若必须保留 AG 自带管理面，至少渲��� `ui.policies.csrf` + 一层本机认证，并在渲染器里把 `adminAddr` 钉到 `127.0.0.1` | 高（静态抽取 + 同面读端点免鉴权；**写端点未实测**，按只读约定） |
| R07-007 | P1 | 安全 | 基座网关**指标与就绪监听绑在全网卡**（`[::]:15020` / `[::]:15021`）且无鉴权；实测从宿主全局 IPv6 地址 `2408:8956:4c10:d0c1:d8d7:75ff:3e93:d726` 直连 `15020/metrics` 返回 200（514 KB），暴露模型名、token 计数、路由名 | `netstat` 输出（`[::]:15020 LISTENING`）、`out/dp_http115020metrics.txt`；`ops/experiments/ag-lab/schema-config.json` 的 `RawConfig.adminAddr/statsAddr/readinessAddr` | 适配层不渲染这三个地址，基座网关用默认值（管理 `127.0.0.1:15000`、指标 `[::]:15020`、就绪 `[::]:15021`） | 渲染 `config.adminAddr/statsAddr/readinessAddr`（默认全绑 `127.0.0.1`），与 L11 一起修；指标若必须对外则至少绑 loopback + 由用户平台代理 | 高（实测可达） |
| R07-008 | P1 | 稳定,安全 | 适配层不渲染钉住 schema 里的 5 个安全相关开关：`config.sensitiveHeaders`、`config.adminAddr`、`config.statsAddr`、`config.readinessAddr`、`config.ui`（+ `config.storage`、`config.modelCatalog`、`config.standardAttributes`）；结果是头脱敏没接通、管理/指标/就绪地址不可控、AG 自带鉴权面永远关着 | `api/src/l03_adapters/agentgateway/render.py`（渲染层无这 5 个键）、`ops/experiments/ag-lab/schema-config.json`；线索 L11 | 渲染层未覆盖 schema 全量安全开关 | 在 IR 与渲染层补这 5 项（`sensitiveHeaders` 至少带 `authorization`/`x-api-key`/`cookie`），并补一个 schema 覆盖度断言 | 高 |
| R07-009 | P1 | 安全 | 客户可读全量审计日志，包括**密钥揭示记录**：`admin` 执行 `POST /admin/api-keys/{id}/reveal` 后，客户 `GET /admin/audit-logs?action=reveal` 直接读到 `actor=admin, action=reveal_key, target=key13a9…, detail="plaintext revealed"` | `out/r07_customer_audit_reveal.json`；代码：`api/src/l06_api/routers_meta.py:169`（`require("audits:read")`，无 scope）、`api/src/l06_api/routers_apikeys.py:663`（写审计）、`api/src/l05_service/rbac.py:130`（客户含 `audits:read`） | `audits:read` 被塞进客户权限集，但审计是**平台治理面**，天然跨用户 | 客户默认不给 `audits:read`；或审计按 actor/对象范围过滤，只暴露与本人相关的行 | 高（实测） |
| R07-010 | P1 | 安全 | `allow_credentials=True` 恒开；一旦环境变量 `SLIPSTREAM_CORS_ORIGINS=*`，Starlette 会**反射任意 Origin** 并同时给 `Access-Control-Allow-Credentials: true` → 任意外站可带凭据读管理台接口 | `api/src/l01_core/cors.py:23`、`api/src/l06_api/app.py:75-82`；复现 `out/r07_cors_repro.json`（wildcard：简单请求 `ACAO=https://evil.example` + `ACAC=true`；默认配置：预检 400 拒绝） | `cors_origins()` 把 `*` 展开成 `["*"]`，而 Starlette 的 `allow_all_origins + allow_credentials` 分支反射 Origin | 禁止 `*` 与 credentials 同开（检测到 `*` 时强制 `allow_credentials=False` 并拒绝启动）；CORS 源列表显式化并与部署域名绑定 | 高（隔离复现脚本） |
| R07-011 | P1 | 安全 | 会话 cookie 默认无 `Secure`；12 小时绝对过期且**无滑动续期**；**重新登录不吊销旧会话**（旧 token 仍返回 200）；A 会话下 B 退出不影响 A | `out/r07_probe_results_round4.json`（`cookie_attrs` / `other_session_survives_logout`）、`out/r07_probe_results.json`（`old_token_after_relogin: 200`）；代码：`api/src/l06_api/routers_auth.py:83`（`secure=settings.cookie_secure`）、`api/src/l05_service/auth.py:118`（`create_session` 只新增不吊销旧行） | `cookie_secure` 默认 False（`settings.py:106`）；登录只 `create_session`，没有"同账号旧会话收敛"策略 | 生产强制 `SLIPSTREAM_COOKIE_SECURE=1`；登录时按账号收敛会话数（如保留最近 1 条）或提供"登出全部设备"；密钥泄露风险高时可改为"登录即吊销旧会话" | 高（实测） |
| R07-012 | P2 | 安全,稳定 | 登录限流是**进程内**内存结构（`_LoginThrottle`），重启清零、多 worker 不共享、只按 (username, IP) 分桶，没有按 username 的全局上限 | `api/src/l05_service/auth.py:221-286`；实测同一 IP 5 次后 429（`out/r07_probe_results.json` 的 `login_rate_limit`） | 限流器是模块级 dict，无持久化、无跨进程共享 | 至少加"按 username 的全局桶"（进程内即可，跨进程可后续做）；多进程部署时移到 Redis/DB | 高 |
| R07-013 | P2 | 稳定 | **无请求体大小上限**：60 MB 的 JSON body 被完整读入并解析后才因业务校验 422；`/admin/settings` 这类小端点也可被用来打内存 | `out/r07_probe_results_round4.json`（`body_size_20MB` / `body_size_60MB` 均为 422 且已解析）；Starlette/FastAPI 默认无 `max_body_size` | 未挂 body-size 中间件 | 加请求体上限中间件（如 1–2 MB），价目导入走文件/分片通道（R04 已测 2 万行错误产生 MB 级响应） | 高（实测） |
| R07-014 | P2 | 安全 | `/docs`、`/openapi.json`（152 KB）、`/redoc` **免鉴权**暴露全量 API 契约（102 条路径、字段、权限注释） | `out/r07_probe_results_round4.json`（`exposure`）；`api/src/l06_api/app.py:69`（`FastAPI(...)` 未关 docs） | FastAPI 默认开启 | 生产关闭 `docs_url=None / openapi_url=None`（或置于鉴权之后）；契约改为构建期产物 | 高 |
| R07-015 | P2 | 安全 | 响应**无任何安全头**（无 `X-Frame-Options`、无 CSP、无 `X-Content-Type-Options`、无 HSTS、无 `Referrer-Policy`），且回 `server: uvicorn`；SPA 兜底页也没有 CSP | `out/r07_probe_results_round4.json`（`admin_response_headers`） | 未挂安全头中间件 | 加一个安全头中间件；SPA 至少加 CSP + `frame-ancestors 'none'` | 高（实测） |
| R07-016 | P2 | 安全 | 权限注册表里 `admins:read` / `admins:write` **在后端零强制点**（39 键里只有这两个从不被任何路由 `require(...)`）；前端 `/roles` 导航按 `admins:read` 隐藏、后端却要求 `roles:read` → 前后端判定不一致 | `api/src/l05_service/rbac.py:87-88`；`out/routes.json` 的 "registry keys never used by any route"；`web/src/routes.ts:229-230` | 权限键是"注册了但没人用"的遗留键；角色分配实际由 `users:update` 把关 | 要么把 `admins:write` 接到"角色分配/用户角色变更"写路径上（并从 `users:update` 里摘出来），要么把两个键退役；前端 `/roles` 的导航键改成 `roles:read` | 高 |
| R07-017 | P2 | 安全 | 分销商（`lisi`，22 权限）用 `users:update` 就能把自己子树的用户提升为 `reseller`（`assert_can_grant_role` 只拦 `admin`），等于自行放大子树与权限 | 实测 `out/r07_probe_results.json` 的 `esc_reseller:create_child_reseller`（201）与 `out/r07_probe_results_round3.json` 的 `reseller_grant_custom_role_to_subtree_user`（200）；代码：`api/src/l05_service/user_tree.py:261-269` | 角色授予没有独立权限键（`admins:write` 未接线，见 R07-016） | 引入"可授予角色集合"约束（分销商只能授予 customer），或把角色分配绑定到 `admins:write` | 高（实测） |
| R07-018 | P2 | 安全 | 管理账号可触发 **SSRF**：上游 `base_url` 不做协议/主机校验，用户平台按用户给的地址直接发请求（`follow_redirects=True`），探测、拉模型、逐把密钥测试都会打过去；`models_dev_url` 也是 `settings:write` 可改的任意 URL | `api/src/l06_api/schemas.py:32`（`base_url` 只有长度限制）、`api/src/l05_service/upstream_ops.py:434-478`、`:509-533`；`api/src/l01_core/settings.py:137` | 没有任何"禁私网/限协议"的出站约束 | 出站请求加 SSRF 守卫（禁 loopback/私网段、限 http(s)、`follow_redirects=False` + 手动逐跳校验）；`models_dev_url` 限白名单 | 高（代码路径；未实测打内网） |
| R07-019 | P2 | 稳定 | `GET /admin/audit-logs` **先 `.all()` 全表载入内存**再在 Python 里做 substring 过滤，`limit` 上限 200 但过滤前已加载全量；`GET /admin/logs` 带自由关键词时同样全表流式扫描 + 逐行 JSON 匹配 | `api/src/l06_api/routers_meta.py:178-189`；`api/src/l06_api/routers_ops.py:163-185`；实测（252 行 seed 上 5 ms / 18 ms，量级尚可但随数据线性增长） | 过滤下沉到 SQL | 审计过滤下沉 SQL（`LIKE` + 索引）；日志关键词扫描加分页/超时上限 | 高 |
| R07-020 | P2 | 安全 | 基座网关日志与追踪里的**头脱敏没有保障**：适配层不渲染 `config.sensitiveHeaders`，追踪/调试输出是否遮蔽 `Authorization` 完全依赖 AG 内置默认集（schema 措辞是 "**Additional** request headers"，说明另有内置集，但仓库里没有任何断言把它钉住） | `api/src/l03_adapters/agentgateway/render.py`（无 sensitiveHeaders）、`ops/experiments/ag-lab/schema-config.json` 的 `RawConfig.sensitiveHeaders`；**正面结论**：实测基座网关 `request_logs.attributes_json` 里**没有** Authorization 值也没有客户端密钥明文（只有 `agentgateway.user`/`agw.api_key.name` 这种 id 与 `src.addr`），见 `out/` 内只读导出的 attributes 抽样 | 适配层未渲染安全头 | 渲染 `config.sensitiveHeaders: [authorization, x-api-key, api-key, cookie, proxy-authorization]` 并加断言测试；追踪接收器对 `http.request.header.*` 属性一律丢弃 | 中高（正面结论有一手证据，追踪侧未直接实测） |
| R07-021 | P2 | 稳定,安全 | 依赖只有下限、没有上锁：`api/pyproject.toml` 全是 `>=`，**仓库无 `uv.lock` / `requirements.txt`**；Docker 构建 `pip install -e /app/api` 解析到当时的最新版本，构建不可复现 | `api/pyproject.toml:8-20`；`Dockerfile:36` | 未采用锁文件 | 提交 `uv.lock`（或 `requirements.txt` + hash），Docker 用 `uv sync --frozen` / `pip install --require-hashes` | 高 |
| R07-022 | P2 | 稳定 | `docker-compose.yml` 默认值不安全：Postgres 密码 `slipstream_demo_change_me`、演示 seed 开关与演示账号口令 `admin`、用户平台端口发布到全网卡；`.env.docker.example` 直接把 `SLIPSTREAM_ADMIN_PASSWORD=admin` 抄给用户 | `docker-compose.yml:14-16`、`:56-72`；`.env.docker.example` | 示例文件没有把"必须改"的项标红 | 示例文件改成占位符 + 启动自检；compose 端口默认绑 `127.0.0.1:3700` | 高 |
| R07-023 | P3 | 可诊断 | 错误体回显**服务器绝对路径**：`GET /admin/logs/{id}/payload` 在基座网关不可用时返回 `…/site/ag-config/ag-data.db`（message 与 `details.path` 各一份） | `out/r07_probe_results_round5.json`（`error_body_path_leak`）；`api/src/l03_adapters/agentgateway/adapter.py:414-421` | 适配层把路径直接拼进错误文案 | 错误体只给中性文案 + 路径写日志 | 高（实测） |
| R07-024 | P3 | 可诊断 | `X-Request-Id` **完全由客户端控制**：请求头带任意值会原样回显（实测 400 字符全量回显），可污染日志检索与追踪关联 | `out/r07_probe_results_round5.json`（`request_id_client_controlled` / `request_id_long`）；`api/src/l06_api/app.py:173` | 直接采用客户端头 | 限制长度与字符集（`^[A-Za-z0-9._-]{1,64}$`），不合法则重新生成 | 高（实测） |
| R07-025 | P3 | 安全 | `/admin/health` 免鉴权（`EXEMPT_PATHS`），泄露 adapter 名（`agentgateway`）、基座网关端口与 IR 版本 | `out/r07_probe_results_round4.json`（`health_unauth_body`）；`api/src/l06_api/auth_middleware.py:20-22` | 健康检查为容器 HEALTHCHECK 放行 | 保留免鉴权但只返 `{"status":"ok"}`，细节移到鉴权后端点 | 高（实测） |
| R07-026 | P3 | 安全 | 未知 `/admin/*` 路径落 SPA 兜底时返回 **HTML 200**（非 `/admin` 前缀）/ JSON 404 **但没有 `request_id`**（与 R04 结论一致，本票复核确认） | `out/r07_probe_results_round4.json`（`unknown_admin_path_authed`、`unknown_spa_path`）；`api/src/l06_api/spa.py:56-70` | 兜底分支不走统一错误封装 | 兜底 404 走统一 JSON 错误形状并带 request_id | 高（实测） |
| R07-027 | P3 | 安全 | 密钥揭示（`POST /admin/api-keys/{id}/reveal`）**可无限次调用**，无频率限制、无告警、只写一条审计 | `api/src/l06_api/routers_apikeys.py:663-687`；实测连续调用返回 200 | ADR-008 明确"可反复复制" | 揭示加限速与告警（见"待用户裁决"·与 ADR-008 冲突） | 高 |
| R07-028 | P3 | 安全 | 上游密钥文件在 Linux 上是 `0600`（`tempfile.mkstemp` + `os.replace`，权限保留），但 `keys/` 目录是 `0755`（`os.makedirs` 默认模），用户平台与基座网关同 UID 时互相可读 | `api/src/l03_adapters/agentgateway/credentials.py:82-92`；实测目录 `-rw-r--r--`（Windows 侧无 POSIX 位） | 目录未收紧到 `0700` | 目录显式 `chmod 0700` | 中高（Windows 侧只读观察，POSIX 行为由代码推断） |
| R07-029 | — | 整齐 | `GET /admin/usage/daily` 用 `logs:read` 而不是 `reports:read`/`billing:*` 作权限键，与其它用量面不一致；`billing:subtree` 虽在注册表却从不作为路由依赖（实际由 `user_tree.visible_ids` 消费），造成"权限矩阵看起来能控、实际不控"的错觉 | `out/routes.json`；`api/src/l06_api/routers_usage.py:137`；`api/src/l05_service/rbac.py:74` | 权限键与路由依赖不是同一套词汇 | 权限键与实际强制点一一对齐（与 R07-016 一起做） | 高 |
| R07-030 | — | 稳定 | **没有一条 GET 端点会改状态**，CSRF 风险因此被降到最低：全部写操作是 POST/PATCH/PUT/DELETE；cookie `SameSite=lax` + 前端 `credentials: "include"` 且无 CSRF token（`web/src/lib/control-plane/http-adapter.ts:193`）；默认 CORS 源只有 `localhost:5173`，伪造 Origin 的预检返回 400 | `out/r07_probe_results.json`（`cors_preflight_evil` → 400）、`out/r07_cors_repro.json`；`api/src/l06_api/spa.py` 与 `out/routes.json`（逐条核对无 GET 写端点） | — | 保持"只有非 GET 才改状态"的不变量，并在契约测试里钉住 | 高（正面结论） |
| R07-031 | P2 | 安全 | **分销商可以揭示自己子树客户的连接密钥明文**（实测 `POST /admin/api-keys/{wangwu 的密钥}/reveal` 由 `lisi` 调用返回 200 且带明文），并留下 `actor=lisi, action=reveal_key` 审计行；ADR-008 第 3 条写的是"**仅 owner/admin 可调**"，现状已偏离该 ADR | `out/r07_probe_results_round6.json`（`reseller_reveal_subtree_customer_key`）；代码：`api/src/l06_api/routers_apikeys.py:663-687`（`_visible_key` → `user_tree.get_visible`，子树内即放行） | ADR-008 的措辞停留在 ADR-019 之前的"admin/owner"模型；W7 的"B 方案"（admin/reseller 在可见子树内代签）已经让分销商能**签发**新密钥（同样 201 返明文），但没有同步更新 ADR-008 的揭示规则 | 要么把 ADR-008 第 3 条改写成"owner / admin / 可见子树内的 reseller"（与 B 方案一致），要么把揭示收回给 owner/admin（与 B 方案不一致，需要用户裁决，见 Q3） | 高（实测） |

---

## 专项测量

### 3.1 端点权限对照表（102 条路径 / 134 个操作，逐个核对）

口径：权限键来自 `api/src/l05_service/rbac.py` 的注册表（39 键）；「对象范围校验」指该端点在权限键之外**是否还有第二层行级/子树级校验**。表格由脚本从运行中的应用对象直接导出路由表后逐条核对生成（`scripts/dump_routes.py` → `out/routes.json` → `scripts/build_endpoint_table.py` → `out/endpoint_matrix.md`）。

**汇总**：134 个操作中 **122 个**带显式权限依赖，**12 个**没有（8 个是 `/admin/auth/*` 自身的身份类端点，另有 `GET /admin/health`、`GET /admin/system-status`、`GET /admin/connection`、`GET /admin/my/models`、`GET /{full_path:path}`）。**权限注册表里 3 个键从未被任何路由 `require()`：`admins:read`、`admins:write`、`billing:subtree`**（后者实际由 `user_tree.visible_ids` 消费）。按对象范围统计：**28 个端点只有权限键、没有对象范围校验**，其中 22 个是聚合读面（见 3.3）：

| # | 方法 | 路径 | 所需权限 | 对象范围校验 | 备注 |
|---|---|---|---|---|---|
| 1 | GET | `/admin/api-keys` | `apikeys:read` | user_tree.visible_ids | 按用户范围过滤 |
| 2 | DELETE | `/admin/api-keys/{key_id}` | `apikeys:write` | _visible_key → user_tree | 行操作也过用户范围 |
| 3 | PATCH | `/admin/api-keys/{key_id}` | `apikeys:write` | _visible_key → user_tree | 行操作也过用户范围 |
| 4 | POST | `/admin/api-keys/{key_id}/reveal` | `apikeys:write` | _visible_key → user_tree | ADR-008 明文揭示，写审计 |
| 5 | POST | `/admin/api-keys/{key_id}/rotate` | `apikeys:write` | _visible_key → user_tree | 轮换后旧哈希失效 |
| 6 | PATCH | `/admin/api-keys/{key_id}/status` | `apikeys:write` | _visible_key → user_tree | 启停 |
| 7 | GET | `/admin/audit-logs` | `audits:read` | **无对象范围** | 全量审计行；含 reveal_key 记录与操作者账号 |
| 8 | POST | `/admin/auth/change-password` | （无权限键） | 本人 | 验旧密码；吊销本账号其它会话 |
| 9 | POST | `/admin/auth/login` | （无权限键） | — | 公开端点；登录限流按 username+IP，进程内 5 次/60 秒 |
| 10 | POST | `/admin/auth/logout` | （无权限键） | 本人会话 | 幂等；只吊销当前 cookie 对应的会话行 |
| 11 | GET | `/admin/auth/me` | （无权限键） | 本人 | GET 返身份与实时权限 |
| 12 | PATCH | `/admin/auth/me` | （无权限键） | 本人 | PATCH 只接受 name，role/username/id 被忽略 |
| 13 | GET | `/admin/auth/preferences` | （无权限键） | 本人 | 存 app_settings 的 user_pref:<admin_id> 键 |
| 14 | PUT | `/admin/auth/preferences` | （无权限键） | 本人 | 同上 |
| 15 | GET | `/admin/availability-rules` | `availability:read` | — | |
| 16 | POST | `/admin/availability-rules` | `availability:write` | — | |
| 17 | DELETE | `/admin/availability-rules/{rule_id}` | `availability:write` | — | |
| 18 | PATCH | `/admin/availability-rules/{rule_id}` | `availability:write` | — | |
| 19 | GET | `/admin/billing/ledger` | `ledger:read` | **无对象范围** | 全量成本/花费行；无 billing:cost 时删成本键 |
| 20 | GET | `/admin/bills/my-spend` | `billing:spend` | bills.my_spend | scope=subtree 需 billing:subtree |
| 21 | GET | `/admin/charge/entries` | `billing:spend` | **无对象范围** | 全量花费行 + user_id |
| 22 | POST | `/admin/config/apply` | `config:write` | — | config:write 专属 |
| 23 | GET | `/admin/config/revisions` | `config:read` | **无对象范围** | 返 revision 元数据（不含 artifact 正文） |
| 24 | GET | `/admin/config/revisions/latest` | `config:read` | **无对象范围** | 同上 |
| 25 | POST | `/admin/config/rollback/{revision_id}` | `config:write` | — | config:write 专属 |
| 26 | GET | `/admin/config/status` | `config:read` | **无对象范围** | 返 config_hash、process_version、active_revision |
| 27 | GET | `/admin/connection` | （无权限键） | — | 无权限键，仅会话门；返对外接入地址与端点清单 |
| 28 | GET | `/admin/cost/entries` | `billing:cost` | **无对象范围** | billing:cost 专属 |
| 29 | GET | `/admin/fx` | `prices:read` | — | |
| 30 | PUT | `/admin/fx` | `prices:write` | — | |
| 31 | DELETE | `/admin/guardrails` | `policies:write` | — | |
| 32 | GET | `/admin/guardrails` | `policies:read` | — | |
| 33 | PUT | `/admin/guardrails` | `policies:write` | — | |
| 34 | POST | `/admin/guardrails/validate` | `policies:read` | — | |
| 35 | GET | `/admin/health` | （无权限键） | — | 免鉴权（EXEMPT_PATHS）；返 adapter 名与基座网关端口 |
| 36 | GET | `/admin/logs` | `logs:read` | **无对象范围** | 客户/分销商可读全量日志（含他人 user_name、错误文本、掩码密钥） |
| 37 | GET | `/admin/logs/query-syntax` | `logs:read` | — | 静态 token 目录 |
| 38 | GET | `/admin/logs/{event_id}` | `logs:read` | **无对象范围** | 同 /admin/logs |
| 39 | GET | `/admin/logs/{event_id}/attempts` | `logs:read` | **无对象范围** | 同 /admin/logs |
| 40 | GET | `/admin/logs/{event_id}/payload` | `logs:read` | **无对象范围** | 仅 logs:read；开启正文日志后可读他人 prompt/响应 |
| 41 | GET | `/admin/mcp-servers` | `policies:read` | — | |
| 42 | POST | `/admin/mcp-servers` | `policies:write` | — | |
| 43 | PUT | `/admin/mcp-servers` | `policies:write` | — | |
| 44 | POST | `/admin/mcp-servers/validate` | `policies:read` | — | |
| 45 | DELETE | `/admin/mcp-servers/{name}` | `policies:write` | — | |
| 46 | PUT | `/admin/mcp-servers/{name}` | `policies:write` | — | |
| 47 | GET | `/admin/model-targets` | `model_targets:read` | — | |
| 48 | POST | `/admin/model-targets` | `model_targets:write` | — | |
| 49 | PATCH | `/admin/model-targets/batch` | `model_targets:write` | — | |
| 50 | DELETE | `/admin/model-targets/{target_id}` | `model_targets:write` | — | |
| 51 | PATCH | `/admin/model-targets/{target_id}` | `model_targets:write` | — | |
| 52 | GET | `/admin/my/models` | （无权限键） | — | 登录即可读全部启用公开模型参数 |
| 53 | GET | `/admin/overview` | `reports:read` | **无对象范围** | reports/overview 的别名 |
| 54 | GET | `/admin/permissions` | `roles:read` | — | 权限注册表（39 键）静态表 |
| 55 | POST | `/admin/playground/stream` | `playground:use` | — | 用服务端内置凭据转发到基座网关 |
| 56 | DELETE | `/admin/policies` | `policies:write` | — | |
| 57 | GET | `/admin/policies` | `policies:read` | — | |
| 58 | PUT | `/admin/policies` | `policies:write` | — | |
| 59 | POST | `/admin/policies/validate` | `policies:read` | — | |
| 60 | GET | `/admin/prices/export` | `upstream_models:read` | — | 导出价目 |
| 61 | POST | `/admin/prices/import` | `upstream_models:write` | — | 导入价目；大输入产生 MB 级响应（R04 已测） |
| 62 | GET | `/admin/prices/public-models` | `prices:read` | — | |
| 63 | GET | `/admin/prices/upstream` | `prices:read` | — | |
| 64 | POST | `/admin/prices/upstream` | `prices:write` | — | |
| 65 | GET | `/admin/public-models` | `public_models:read` | — | |
| 66 | POST | `/admin/public-models` | `public_models:write` | — | |
| 67 | PATCH | `/admin/public-models/batch` | `public_models:write` | — | |
| 68 | DELETE | `/admin/public-models/{public_model_id}` | `public_models:write` | — | |
| 69 | PATCH | `/admin/public-models/{public_model_id}` | `public_models:write` | — | |
| 70 | GET | `/admin/reports/flow` | `reports:read` | **无对象范围** | 枚举全部 user:/key:/model:/upstream 节点 |
| 71 | GET | `/admin/reports/heatmap` | `reports:read` | **无对象范围** | 全局热力 |
| 72 | GET | `/admin/reports/latency` | `reports:read` | **无对象范围** | 全局延迟分位 |
| 73 | GET | `/admin/reports/margin` | `billing:cost` | **无对象范围** | billing:cost 专属 |
| 74 | GET | `/admin/reports/overview` | `reports:read` | **无对象范围** | 全局汇总，客户可拿到全平台花费总额 |
| 75 | GET | `/admin/reports/timeseries` | `reports:read` | **无对象范围** | 全局按时间桶 |
| 76 | GET | `/admin/reports/trend` | `reports:read` | **无对象范围** | 全局趋势 |
| 77 | GET | `/admin/roles` | `roles:read` | — | 角色行；内置角色权限不可改 |
| 78 | POST | `/admin/roles` | `roles:write` | — | |
| 79 | DELETE | `/admin/roles/{role_id}` | `roles:write` | — | |
| 80 | PATCH | `/admin/roles/{role_id}` | `roles:write` | — | |
| 81 | GET | `/admin/settings` | `settings:read` | **无对象范围** | 运营设置全量（基准币、时区、留存、正文日志开关等） |
| 82 | PUT | `/admin/settings` | `settings:write` | **无对象范围** | 同上 |
| 83 | GET | `/admin/settings/schema` | `settings:read` | — | 字段元数据 |
| 84 | GET | `/admin/system-status` | （无权限键） | — | 无权限键，仅会话门；返通知中心内容 |
| 85 | GET | `/admin/unpriced` | `billing:cost` | **无对象范围** | billing:cost 专属 |
| 86 | POST | `/admin/unpriced/recompute` | `prices:write` | — | |
| 87 | GET | `/admin/upstream-models` | `upstream_models:read` | — | |
| 88 | POST | `/admin/upstream-models` | `billing:cost`, `upstream_models:write` | — | |
| 89 | POST | `/admin/upstream-models/adopt-modelsdev` | `upstream_models:write` | — | |
| 90 | PATCH | `/admin/upstream-models/batch` | `upstream_models:write` | — | |
| 91 | GET | `/admin/upstream-models/modelsdev-status` | `upstream_models:read` | — | |
| 92 | DELETE | `/admin/upstream-models/{upstream_model_id}` | `upstream_models:write` | — | |
| 93 | PATCH | `/admin/upstream-models/{upstream_model_id}` | `billing:cost`, `upstream_models:write` | — | |
| 94 | POST | `/admin/upstream-models/{upstream_model_id}/adopt-modelsdev` | `upstream_models:write` | — | |
| 95 | GET | `/admin/upstreams` | `upstreams:read` | **无对象范围** | 返 base_url（内网地址与真实厂商地址） |
| 96 | POST | `/admin/upstreams` | `upstreams:write` | **无对象范围** | 同列表 |
| 97 | PATCH | `/admin/upstreams/batch` | `upstreams:write` | — | |
| 98 | DELETE | `/admin/upstreams/{upstream_id}` | `upstreams:write` | — | 同列表 |
| 99 | GET | `/admin/upstreams/{upstream_id}` | `upstreams:read` | — | 同列表 |
| 100 | PATCH | `/admin/upstreams/{upstream_id}` | `upstreams:write` | — | 同列表 |
| 101 | POST | `/admin/upstreams/{upstream_id}/discover-models` | `upstreams:write` | — | SSRF 面 |
| 102 | POST | `/admin/upstreams/{upstream_id}/import-models` | `upstreams:write` | — | 同列表 |
| 103 | GET | `/admin/upstreams/{upstream_id}/keys` | `upstreams:read` | **无对象范围** | 只返掩码与后缀，不含明文 |
| 104 | POST | `/admin/upstreams/{upstream_id}/keys` | `upstreams:write` | **无对象范围** | 同列表 |
| 105 | POST | `/admin/upstreams/{upstream_id}/keys/batch-delete` | `upstreams:write` | — | 同列表 |
| 106 | POST | `/admin/upstreams/{upstream_id}/keys/test` | `upstreams:write` | — | SSRF 面：逐把密钥向上游发请求 |
| 107 | DELETE | `/admin/upstreams/{upstream_id}/keys/{key_id}` | `upstreams:write` | — | 同列表 |
| 108 | PATCH | `/admin/upstreams/{upstream_id}/keys/{key_id}` | `upstreams:write` | — | 同列表 |
| 109 | POST | `/admin/upstreams/{upstream_id}/models/probe` | `upstream_models:write` | — | 经基座网关发请求 |
| 110 | GET | `/admin/upstreams/{upstream_id}/models/test-results` | `upstream_models:read` | — | 同列表 |
| 111 | POST | `/admin/upstreams/{upstream_id}/test-connection` | `upstreams:write` | — | SSRF 面：用户平台按用户给的 base_url 发请求 |
| 112 | GET | `/admin/upstreams/{upstream_id}/transforms` | `transforms:read` | — | 同列表 |
| 113 | PUT | `/admin/upstreams/{upstream_id}/transforms` | `transforms:write` | — | 同列表 |
| 114 | POST | `/admin/upstreams/{upstream_id}/transforms/preview` | `transforms:read` | — | 只编译不落库 |
| 115 | POST | `/admin/upstreams/{upstream_id}/transforms/sample` | `transforms:read` | — | 只回放不落库、不连上游 |
| 116 | GET | `/admin/usage/daily` | `logs:read` | user_tree.visible_ids | 按用户范围过滤 |
| 117 | GET | `/admin/usage/events` | `logs:read` | **无对象范围** | 全量用量事件 |
| 118 | GET | `/admin/usage/events/{event_id}` | `logs:read` | **无对象范围** | 全量用量事件明细 |
| 119 | GET | `/admin/usage/ledger` | `ledger:read` | user_tree.visible_ids | 按用户范围过滤 |
| 120 | POST | `/admin/usage/pull` | `logs:pull` | — | admin 专属（logs:pull） |
| 121 | GET | `/admin/users` | `users:read` | user_tree.visible_ids | admin=全部；分销商=子树；其它=仅本人 |
| 122 | POST | `/admin/users` | `users:create` | user_tree.visible_ids | 同上 |
| 123 | GET | `/admin/users/tree` | `users:read` | user_tree.visible_ids | 同上 |
| 124 | DELETE | `/admin/users/{user_id}` | `users:delete` | user_tree.get_visible | 跨分支 403，未知 404 |
| 125 | GET | `/admin/users/{user_id}` | `users:read` | user_tree.get_visible | 跨分支 403，未知 404 |
| 126 | PATCH | `/admin/users/{user_id}` | `users:update` | user_tree.get_visible | 跨分支 403，未知 404 |
| 127 | POST | `/admin/users/{user_id}/api-keys` | `apikeys:write` | user_tree.get_visible | 代签连接密钥，明文仅此一次返回 |
| 128 | POST | `/admin/users/{user_id}/balance` | `users:update` | user_tree.get_visible | 充值并触发一次下发 |
| 129 | POST | `/admin/users/{user_id}/balance/adjust` | `users:update` | user_tree.get_visible | — |
| 130 | GET | `/admin/users/{user_id}/balance/precheck` | `users:read` | user_tree.get_visible | 只读余额 |
| 131 | POST | `/admin/users/{user_id}/balance/refund` | `users:update` | user_tree.get_visible | — |
| 132 | GET | `/admin/users/{user_id}/ledger` | `ledger:read` | user_tree.get_visible | 账本按 user_id 过滤 |
| 133 | PUT | `/admin/users/{user_id}/password` | `users:update` | user_tree.get_visible | 重置后吊销该账号全部会话 |
| 134 | GET | `/{full_path:path}` | （无权限键） | — | SPA 兜底 |

### 3.2 风险表

| 编号 | 严重度 | 可利用性 | 前置条件 | 证据 | 修复方向 |
|---|---|---|---|---|---|
| R07-001 | P0 | 高（无凭据即可 GET） | 基座网关进程在跑；同机任意进程/用户可访问 15000；原生部署下局域网不可达（绑 127.0.0.1） | `out/dp_api_config_raw.body` | 渲染 `ui.policies` 或关掉 AG 自带管理面；至少把 `adminAddr` 钉 loopback + 本机认证 |
| R07-002 | P0 | 高（任意客户账号即可） | 存在 customer 角色账号（seed 默认就有 3 个） | `out/r07_customer_logs.json` 等 5 份 | 读侧接 `user_tree.visible_ids`；客户只给本人 |
| R07-003 | P0 | 高（无需工具） | 用户平台端口对攻击者可达（Docker 默认 0.0.0.0:3700） | `out/r07_probe_results_round4.json` | 限流不依赖客户端可控 IP；加按 username 的全局桶 |
| R07-004 | P0 | 高 | 用默认 compose / 默认 .env 启动 | `api/src/l01_core/settings.py`、`docker-compose.yml` | 启动自检：默认密钥/口令/明文 HTTP 一律拒绝或强告警 |
| R07-005 | P1 | 中（需攻破镜像站或 MITM） | 用 Dockerfile 构建镜像 | `Dockerfile:26-30` | 钉 sha256；fallback 失败即构建失败 |
| R07-006 | P1 | 高（同 R07-001） | 同 R07-001 | `out/dp_admin_api_endpoints.md` | 同 R07-001 |
| R07-007 | P1 | 中（需能路由到宿主地址） | 原生部署；宿主有全局 IPv4/IPv6 | `out/dp_http115020metrics.txt` + netstat | 渲染 `statsAddr/readinessAddr` 绑 loopback |
| R07-008 | P1 | —（结构性缺口） | 任何部署 | 渲染层源码 | 补 5 个开关 + schema 覆盖度断言 |
| R07-009 | P1 | 高 | 客户账号存在 | `out/r07_customer_audit_reveal.json` | 客户移除 `audits:read`，或审计按对象范围过滤 |
| R07-010 | P1 | 中（需把 `*` 配进去） | `SLIPSTREAM_CORS_ORIGINS=*` | `out/r07_cors_repro.json` | 拒绝 `*` + credentials 同开 |
| R07-011 | P1 | 中 | 未开 TLS | `out/r07_probe_results_round4.json` | 生产强制 Secure；登录收敛旧会话 |
| R07-016 | P2 | 中 | 存在自建角色 | `out/routes.json`、`web/src/routes.ts:229` | 接线 `admins:write` 或退役该键 |
| R07-017 | P2 | 中 | 存在分销商账号 | `out/r07_probe_results.json` | 限制可授予角色集合 |
| R07-018 | P2 | 低（需 admin 权限） | admin 账号 | `api/src/l05_service/upstream_ops.py` | 出站 SSRF 守卫 |
| R07-013 | P2 | 中 | 用户平台可达 | `out/r07_probe_results_round4.json` | body size 上限中间件 |
| R07-014 | P2 | 高 | 用户平台可达 | `out/r07_probe_results_round4.json` | 生产关 docs/openapi |
| R07-015 | P2 | 高 | 用户平台可达 | `out/r07_probe_results_round4.json` | 安全头中间件 |
| R07-019 | P2 | 中 | 数据量大 | `api/src/l06_api/routers_meta.py:178` | 过滤下沉 SQL |
| R07-021 | P2 | 中 | 构建时 | `api/pyproject.toml` | 提交 lock 文件 |
| R07-022 | P2 | 中 | 用默认 compose | `docker-compose.yml` | 示例文件占位符 + 启动自检 |

### 3.3 客户角色的数据范围（实测）

Lead 实测客户账号 18 个权限、侧栏 12 个入口；本票在隔离实例上逐个复核，并补上"能看到什么内容"这一层。

**客户（`wangwu`）当前可见面**（`out/r07_probe_results_round5.json` → `customer_sidebar_visibility`）：

| 页面 | 端点 | 状态 | 实际能看到 |
|---|---|---|---|
| 快速上手 / 数据看板 | `/admin/overview`、`/admin/reports/overview` | 200 | **全平台**汇总：requests=252、input_tokens=429710、error_count=7、**charge_micro=1457415（全平台花费总额）**、全局延迟分位 |
| 使用日志 | `/admin/logs` | 200 | **全平台 252 条**，含 5 个不同 user_name/user_id、他人错误文本、他人掩码密钥标签 |
| 上游渠道 | `/admin/upstreams` | 200 | 4 个上游的 base_url（`https://open.bigmodel.cn/api/paas/v4`、`http://127.0.0.1:8000/v1`…）、key_count、transforms |
| 模型管理 | `/admin/public-models` | 200 | 全部公开模型与成员编排 |
| 价目管理 | `/admin/prices/upstream` | 200 | 缓存价行 |
| 模型试验 | `/admin/my/models` + `/admin/playground/stream` | 200 | 全部启用公开模型参数；用服务端内置凭据发请求（403 只因本实例无基座网关） |
| 连接密钥 | `/admin/api-keys` | 200 | 仅自己的（`user_tree` 过滤，**正确**） |
| 网关策略 | `/admin/policies` | 200 | 全部流量策略/护栏/MCP 配置（含 `mcp.targets` 的 `npx server-fs`） |
| 审计日志 | `/admin/audit-logs` | 200 | **全量 61 条**，含 `reveal_key`（谁、何时、哪把密钥）与所有操作者账号 |
| 配置版本 | `/admin/config/revisions` | 200 | 全部 revision 的 operator（张三/李四）、reason、artifact_hash、previous_revision_id（**不含 artifact 正文**） |
| 运营设置 | `/admin/settings` | 200 | 基准币、时区、日志留存天数、**正文日志开关**、默认限速等全量运营参数 |
| 可用性规则 / 上游模型 / 模型路由 / 护栏 / MCP | 多个 | 200 | 全部只读治理数据 |
| 用户管理 / 角色管理 | `/admin/users`、`/admin/roles` | 403 | 正确拒绝 |

**关键区分**：客户**不该**看到的是"别的租户的东西"，而不是"平台配置"。

**「客户应该看到什么」建议清单**（供决策票使用）：

1. **用量与日志**：只本人（含自己多把密钥）；日志详情、尝试链、正文日志一律本人。
2. **花费**：只本人的账本、余额、流水；`/admin/charge/entries`、`/admin/billing/ledger`、`/admin/reports/*` 改为按可见用户集合聚合（客户=本人、分销商=子树）。
3. **审计日志**：默认不给客户；或只暴露"与本人相关的行"（本人发起的操作 + 作用于本人的操作）。
4. **配置版本 / 运营设置**：只读可以保留，但**去掉操作者身份**（operator 姓名/账号）与 revision reason（可能含内部口径），或整体移出客户侧栏。
5. **上游渠道 / 模型管理 / 价目**：可以保留只读（这是"买什么服务"的公开目录），但**上游地址与密钥掩码属于运营信息**，建议只暴露模型名/能力/公开价，隐藏 base_url、key_count、上游密钥掩码。
6. **网关策略**：属于平台运营（限速、护栏、MCP 清单），建议从客户侧栏移除，或只读暴露对客户有影响的部分（如生效中的限速值）。
7. **模型试验**：保留，但明确"用平台额度"，并在 UI 标注。

### 3.4 基座网关管理接口定性（Lead 线索 L7 / L11）

**能读到什么**（全部免鉴权，`GET` 实测）：

| 端点 | 状态 | 大小 | 内容 |
|---|---|---|---|
| `GET /api/runtime` | 200 | 297 B | `user: null`、`build.gitRevision`、`ui.gatewayMode=standalone`、`ui.configStoreMode=file`、配置热加载状态 |
| `GET /api/config/raw` | 200 | 43206 B | **整份运行配置 YAML**：8 个上游 provider 的 baseUrl 与 `apiKey.file` 相对路径、全部公开/内部模型与路由、`policies.apiKey` 里 8 条客户端密钥的 `keyHash`（sha256）+ `key_id` + `user_id` + `name`、`localRateLimit`、`cors.allowOrigins`、`guardrails`（含 webhook target host）、`mcp.targets`（`npx server-fs`）、`config.logging.database.url`（**服务器绝对路径**）、`frontendPolicies.tracing.host` |
| `GET /api/config`、`/api/config/effective` | 200 | 33409 B | 同上（JSON 形态） |
| `GET /api/config/resources` | 200 | 42003 B | 逐资源分解（**只有密钥文件路径，无密钥内容**） |
| `GET /config_dump` | 200 | 658118 B | 整份代理配置 dump（binds / listeners / workloads / services / 路由规则） |
| `GET /api/costs/models` | 200 | 24405 B | 模型成本目录 |
| `GET /api/budgets/status` | 200 | 41 B | 预算状态 |
| `GET /api/logs/search|get|tail|analytics/summary` | **405 on GET** | — | 实为 POST（读日志，含 `includePayload:true` 取正文） |
| `GET /[::]:15020/metrics` | 200 | 514244 B | Prometheus 指标（模型名、token 桶、路由名、bind/gateway/listener 标签） |
| `GET /[::]:15021/*` | 404 | — | 就绪端口在全网卡监听，常见探测路径均 404（路径未确定） |

**能不能写**：管理界面的 JS 包里有明确的写端点（静态抽取，未发请求）：`POST /api/config`、`POST /api/config/raw`、`PUT /api/config/resources/{id}`、`DELETE /api/config/resources/{id}/{name}`、`POST /api/logs/get`（`includePayload:true`）、`POST /api/logs/search`、`POST /api/logs/tail`（`includeAttributes:true`）、`POST /api/logs/analytics/summary`、`POST /api/cel`（CEL 求值）、`POST /api/costs/refresh-base`。**AG 的 UI 鉴权只能通过 `ui.policies` 打开（oidc / jwtAuth / basicAuth / apiKey / csrf），而适配层渲染的配置里没有 `ui:` 段**；同一 API 面的读端点实测免鉴权 200。因此写端点极可能同样免鉴权——**但按工单「只做 GET 与只读」的红线，本票未对基座网关管理接口发过任何写请求，此结论为代码路径 + 同面读端点证据的推断，置信度中高，不是实测。**

**原生部署 vs Docker**：

| 维度 | 原生部署 | Docker 部署 |
|---|---|---|
| 管理界面 `127.0.0.1:15000` | **同机任何用户/进程可访问**（本机即基座网关主机） | 绑在 gateway 容器 loopback，其它容器与宿主机都访问不到（`adminAddr` 默认 `127.0.0.1`） |
| 指标 `[::]:15020` / 就绪 `[::]:15021` | **绑全网卡**：实测从宿主全局 IPv6 地址 `2408:8956:…` 直连 15020 成功返回 200 | 同样绑 `[::]`，但只在 compose 网络内可达（宿主机未发布 15020/15021） |
| 客户端口 `0.0.0.0:3881` | 全网卡（配置渲染里 `gateways.default.port`） | compose 发布 `${AG_PORT:-3600}:3600` → **宿主机全网卡可达**，即基座网关客户端口对局域网开放 |
| 基座网关配置文件目录 | 本机目录，`keys/*.key` 为 0600 | 命名卷 `appdata`，用户平台与基座网关容器共享（uid 10001） |

结论：**Docker 部署下管理界面相对隔离，但客户端口 3600 与用户平台 3700 都发布到宿主机全网卡；原生部署下三个监听地址全部由默认值决定，管理界面与指标面分别落在"同机可碰"与"局域网可碰"。**

**请求头脱敏核对（正面结论）**：直接读基座网关 `request_logs.attributes_json`（只读 sqlite）抽样 3 条，属性里有 `src.addr`、`http.method`、`http.host`、`http.path`、`http.status`、`error`、`agentgateway.user`、`agw.api_key.name`、`gen_ai.*`、`trace.id` 等，**没有 Authorization 的值，也没有客户端密钥明文**（`agentgateway.user` / `agw.api_key.name` 是密钥 id）。但适配层不渲染 `config.sensitiveHeaders`（R07-008 / R07-020），追踪（OTLP）侧是否遮蔽头值没有仓库内断言兜底。

### 3.5 认证与会话实测

| 探测 | 结果 | 判定 |
|---|---|---|
| 免登录访问 29 条 `/admin/*` 路径 | 全部 401，**只有 `GET /admin/health` 200** | 会话门有效（`/admin/health` 是 `EXEMPT_PATHS`） |
| `X-Admin-Role: admin` / `X-Admin-Id` / `X-Forwarded-For` / `X-Real-IP` 伪造 | 全部 401 | **不存在头选身份**（`auth_middleware.py` 明确不信任任何头） |
| 口令错误 vs 用户不存在 | 同一句「用户名或密码错误」，同一状态码；未知用户 98.1 ms / 已知用户 77.2 ms（scrypt 在两条分支都跑，残差来自一次 DB 查询） | **不可枚举**（正面结论） |
| 登录限流（同 IP） | 5 次 401 后 429 | 生效 |
| 登录限流（轮换 `X-Forwarded-For`） | **20 次全部 401，0 次 429** | **可绕过**（R07-003） |
| 限流（轮换 XFF + X-Real-IP + Forwarded） | 15 次全部 401，0 次 429 | 同上 |
| 登出后本会话 | `/admin/auth/me` → 401 | 生效 |
| 改密后其它会话 | `/admin/auth/me` → 401（吊销 4 条） | 生效 |
| 停用账号后登录 | 401（统一文案） | 生效 |
| 重新登录后旧 token | **200（旧会话仍有效）** | 未收敛 |
| 角色变更后旧会话 | 立刻按新角色鉴权（实测把 `wangwu` 改成自定义角色后，同一 cookie 立刻 403 `config:read`） | **生效**（正面结论） |
| `Set-Cookie` 属性 | `HttpOnly; Max-Age=43200; Path=/; SameSite=lax`，**无 `Secure`** | 默认不安全（R07-011） |
| `PATCH /admin/auth/me` 传 `role`/`username`/`id` | 200，只改 `name`；`role` 保持 customer | 多余字段被静默忽略（与 R04 结论一致） |
| 跨站 Origin 的预检 | `POST /admin/users` 带 `Origin: https://evil.example` → **400 拒绝** | 默认 CORS 安全 |
| `SLIPSTREAM_CORS_ORIGINS=*` 时的预检/简单请求 | 200 + `ACAO: https://evil.example` + `ACAC: true` | **配置触发即失守**（R07-010） |
| 安全响应头 | 只有 `date/server/content-type/content-length/vary/x-request-id` | 缺全套（R07-015） |
| `X-Request-Id` | 客户端值原样回显（400 字符也照收） | 可污染日志（R07-024） |
| 无 Token 保护的角色头 | 无任何 `X-Admin-*` 机制 | 正面结论 |

### 3.6 提权与对象级越权实测

| 探测 | 主体 | 结果 |
|---|---|---|
| `PATCH /admin/users/{自己}` `role=admin` | 客户 | 403「缺少权限 users:update」 |
| `PATCH /admin/users/{admin}` `role=customer` / `name=pwned` | 客户 | 403 |
| `DELETE /admin/users/{admin}` | 客户 | 403 |
| `PUT /admin/users/{admin}/password` | 客户 | 403 |
| `POST /admin/users/{admin}/balance` | 客户 | 403 |
| `GET /admin/users/{admin}/ledger` | 客户 | 403「无权访问其它分支的用户」 |
| `GET /admin/users/{loadtest}/balance/precheck` | 客户 | 403 |
| `POST /admin/users/{finance}/api-keys` | 客户 | 403「无权访问其它分支的用户」 |
| `POST /admin/api-keys/{别人的密钥}/reveal` | 客户 | 403 |
| `POST /admin/api-keys/{别人的密钥}/reveal` | 分销商 | 403 |
| `POST /admin/api-keys/{子树内 wangwu 的密钥}/reveal` | 分销商 | **200，返回明文**（R07-031；与 ADR-008「仅 owner/admin 可调」冲突） |
| `PATCH /admin/users/{自己}` `role=admin` | 分销商 | 403「只有管理用户可分配管理用户角色」 |
| `PATCH /admin/users/{子树客户}` `role=admin` | 分销商 | 403 |
| `POST /admin/users` `role=reseller`（自己子树） | 分销商 | **201**（可自行扩大子树与权限） |
| `PATCH /admin/users/{子树客户}` `role=<自建角色>` | 分销商 | **200**（可授予任意已存在角色） |
| `POST /admin/users/{子树外用户}/api-keys` | 分销商 | 403「无权访问其它分支的用户」 |
| `GET /admin/users/{子树外用户}` | 分销商 | 403 |
| `POST /admin/roles` | 分销商 | 403「缺少权限 roles:write」 |

**结论**：内置 `admin` 角色的自提升被有效挡住；**用户/密钥/余额这三个对象级边界是可靠的**（`user_tree` 是唯一实现，跨分支一律 403、未知 id 一律 404）。**唯一的越权面在"日志/审计/花费/报表"这四个只读聚合面**（R07-002），以及"角色授予"缺少独立权限键（R07-016 / R07-017）。

### 3.7 输入、SSRF、资源消耗与依赖

| 项 | 结论 |
|---|---|
| 日志查询解析器 | `log_query.py` 的正则全部锚定（`^…$`），无灾难性回溯；非法 token 走 422 而非 500（实测 `model:` / `latency>>` → 422）。**无 ReDoS** |
| 自由关键词查询 | 走全表流式扫描 + 逐行 JSON 匹配（`_scan_log_keywords`），252 行 seed 上 18 ms，随数据量线性增长（P2） |
| 审计过滤 | 全表 `.all()` 后 Python 过滤（P2） |
| 分页上限 | `page_size` 只接受 25/50/100/200（越界 422）；`offset` 无上限（`offset=10000000` 返回空页，无害） |
| 请求体上限 | **无**。20 MB / 60 MB body 被完整解析后才 422（P2） |
| SSRF | 上游 `base_url` 不校验协议/主机；探测与拉模型用 `follow_redirects=True`（P2，admin 可触发） |
| CEL / 正则（改写规则） | 改写规则编译在适配层内（`compile_transforms`），`/admin/upstreams/{id}/transforms/preview` 与 `/sample` 只编译/回放，不连上游、不落库。**未发现可由普通用户触发的 ReDoS 面**（客户无 `transforms:write`） |
| 价目导入 | 大输入产生 MB 级响应（R04 已测，本票复核确认该端点为 `upstream_models:write` 专属） |
| `npm audit` | `npm audit --registry=https://registry.npmjs.org/` → **0 漏洞**（124 prod / 282 dev / 82 optional / 406 total）。注意本机 npm 默认 registry 是 `registry.npmmirror.com`，该镜像**未实现 audit 接口**（404），需要显式指定官方源才能跑 |
| `pip-audit` | `uvx pip-audit --path api/.venv/Lib/site-packages` → **No known vulnerabilities found**（39 个包）。注：`psycopg[binary]` 未装进本地 venv，未被审计到 |
| 依赖锁定 | `api/pyproject.toml` 只有 `>=` 下限，**无 `uv.lock` / `requirements.txt`**；`web/package-lock.json` 存在（Docker 用 `npm ci`） |
| 基座网关二进制校验 | **无 sha256**，有第三方镜像回退（见 R07-005） |
| `docker-compose.yml` 默认值 | Postgres 密码 `slipstream_demo_change_me`；未设 `SLIPSTREAM_SECRET_KEY`；`SLIPSTREAM_ADMIN_PASSWORD` 默认 `admin`；用户平台发布 `0.0.0.0:3700`；基座网关客户端口发布 `0.0.0.0:3600` |

### 3.8 上线前安全基线清单

#### 必须做（上线前，不做就不能上线）

| # | 事项 | 理由 | 改动落点 |
|---|---|---|---|
| M1 | 给读侧接上对象级范围：日志 / 用量事件 / 审计 / 花费 / 报表 五个面按 `user_tree.visible_ids` 过滤 | 客户能读全平台日志、正文、审计、花费是**跨租户数据泄露**，直接违规 | `api/src/l06_api/routers_ops.py`、`routers_usage.py`、`routers_meta.py`、`routers_billing.py`、`routers_log_payload.py`；新增 `l05_service` 层的 scope 助手 |
| M2 | 修登录限流：不再用客户端可控的 IP 作为唯一维度，加按 username 的全局桶 | 限流是防爆破的唯一闸门，绕过等于无闸门 | `api/src/l05_service/auth.py:221-286`、`api/src/l06_api/routers_auth.py:57` |
| M3 | 启动自检：默认 `secret_key` / 默认口令 / `cookie_secure=False` / 明文 HTTP → 拒绝启动或强告警并写日志 | 默认值即漏洞；静默启动让人以为已经安全 | `api/src/l01_core/settings.py`、`api/src/l06_api/app.py`（启动段） |
| M4 | `SLIPSTREAM_SECRET_KEY` 改用 KDF 派生（scrypt/PBKDF2 + 随机 salt）+ 明确轮换流程 | `sha256(secret_key)` + 默认已知主密钥 = 落库密钥等同明文；改主密钥后旧数据全部解不开且无提示 | `api/src/l01_core/crypto.py`；`api/src/l05_service/auth.py`（`hash_password` 已是 scrypt，可复用） |
| M5 | 渲染基座网关 `config.adminAddr / statsAddr / readinessAddr`，全部绑 `127.0.0.1` | 现状指标与就绪绑全网卡且无鉴权（实测从宿主全局 IPv6 可达） | `api/src/l03_adapters/agentgateway/render.py` + `l02_domain/ir.py`（与 L11 同批） |
| M6 | 给 AG 自带管理面加鉴权（或明确关掉）：渲染 `ui.policies`（至少 `csrf` + 一层本机认证），并把 `config.sensitiveHeaders` 一起渲染 | 现状是"无凭据即可读整份配置"，且存在未鉴权写端点 | `api/src/l03_adapters/agentgateway/render.py`、`api/src/l02_domain/ir.py` |
| M7 | `Dockerfile` 钉 sha256 校验；移除 `gh-proxy.com` 静默回退（或回退后仍校验同一 sha256） | 供应链投毒直达网关容器内的全部上游密钥 | `Dockerfile:26-30` |
| M8 | 部署面收敛：用户平台与基座网关客户端口默认绑 `127.0.0.1`；对外部署必须 TLS + `COOKIE_SECURE=1` | Docker 默认把 3700/3600 发布到宿主机全网卡，无 TLS | `docker-compose.yml`、`.env.docker.example`、`.env.example` |
| M9 | 客户角色移除 `audits:read`（或审计按对象范围过滤） | 客户能读到"谁揭示了哪把密钥"的审计行 | `api/src/l05_service/rbac.py:118-143` |
| M10 | 客户角色的 `config:read` 改为"只看脱敏后的 revision 元数据"（去掉 operator 姓名与 reason） | 配置版本的操作者与变更理由属于平台治理信息 | `api/src/l06_api/routers_meta.py` + `routers_config.py` |

#### 应该做（上线后第一个迭代内）

| # | 事项 | 理由 | 改动落点 |
|---|---|---|---|
| S1 | 加请求体大小上限中间件（1–2 MB） | 60 MB body 被完整解析 | `api/src/l06_api/`（新中间件，与 `AdminSessionMiddleware` 同层） |
| S2 | 加安全响应头中间件（CSP / X-Frame-Options / X-Content-Type-Options / HSTS / Referrer-Policy），并去掉 `server` 头 | 现状零安全头 | `api/src/l06_api/app.py` |
| S3 | 生产关闭 `/docs`、`/redoc`、`/openapi.json` | 免鉴权暴露全量契约 | `api/src/l06_api/app.py:69` |
| S4 | CORS：`allow_credentials` 恒开改为"显式源列表才允许 credentials"；检测到 `*` 直接拒绝启动 | `*` + credentials = 任意外站可读管理台 | `api/src/l01_core/cors.py`、`api/src/l06_api/app.py` |
| S5 | 登录时收敛同账号旧会话（或提供"登出全部设备"）；生产强制 `COOKIE_SECURE=1` | 旧 token 在重新登录后仍有效 | `api/src/l05_service/auth.py:118`、`routers_auth.py:83` |
| S6 | 接线 `admins:write`（角色分配）或退役该键；前端 `/roles` 导航键改成 `roles:read` | 注册了但没人用的权限键 + 前后端判定不一致 | `api/src/l05_service/rbac.py`、`api/src/l05_service/user_tree.py:261`、`web/src/routes.ts:229` |
| S7 | 限制分销商可授予的角色集合（当前可把子树客户升为 reseller） | 角色授予没有独立权限键 | `api/src/l05_service/user_tree.py:261-269` |
| S8 | 出站 SSRF 守卫：禁私网/loopback、限 http(s)、`follow_redirects=False` | 管理账号可让用户平台打内网 | `api/src/l05_service/upstream_ops.py` |
| S9 | 审计过滤下沉 SQL；日志关键词扫描加分页/超时上限 | 全表载入内存 | `api/src/l06_api/routers_meta.py:178`、`routers_ops.py:163` |
| S10 | 提交 Python 锁文件（`uv.lock`），Docker 用 `--frozen` 安装 | 只有下限、构建不可复现 | `api/pyproject.toml`、`Dockerfile:36` |
| S11 | 限流器移到跨进程共享存储（多 worker / 多副本部署时必需） | 进程内 dict，重启清零 | `api/src/l05_service/auth.py:221` |
| S12 | 密钥揭示加限速与告警 | 可无限次揭示（与 ADR-008 冲突，见"待用户裁决"） | `api/src/l06_api/routers_apikeys.py:663` |
| S13 | `X-Request-Id` 限长与字符集校验 | 客户端完全可控 | `api/src/l06_api/app.py:173` |
| S14 | 错误体不再回显服务器绝对路径 | 路径泄露 | `api/src/l03_adapters/agentgateway/adapter.py:414-421` |

#### 可以缓（记录在案，不阻塞上线）

| # | 事项 | 理由 |
|---|---|---|
| D1 | `GET /admin/health` 免鉴权返回 adapter 名与端口 | 只泄露版本/端口，容器 HEALTHCHECK 需要；可降级为只返 `{"status":"ok"}`（P3） |
| D2 | SPA 兜底 404 缺 `request_id` | R04 已记录；可诊断性小问题（P3） |
| D3 | `GET /admin/usage/daily` 用 `logs:read` 而非 `reports:read` | 词汇不齐，不影响安全（P3） |
| D4 | `keys/` 目录 0755 → 0700 | Linux 上密钥文件本身已是 0600（P3） |
| D5 | `billing:subtree` 不作为路由依赖 | 实际由 `user_tree` 消费，功能正确、只是词汇误导（P3） |
| D6 | 密钥派生 salt 升级后的旧 hash 兼容期 | 需要与 M4 同批设计 |

---

## 可立即执行的小修

低风险、不改对外契约、可单独派工：

1. **`X-Request-Id` 限长 + 字符集校验**（`api/src/l06_api/app.py:173`）：不合法就重新生成 uuid，不影响任何调用方。
2. **错误体不再回显绝对路径**（`api/src/l03_adapters/agentgateway/adapter.py:414-421`）：路径改写进日志，响应只留中性文案。
3. **`/admin/health` 免鉴权端点只返 `{"status":"ok"}`**：细节挪到 `/admin/connection`（已有会话门）。
4. **SPA 兜底 404 走统一 JSON 错误形状并带 `request_id`**（`api/src/l06_api/spa.py:56-70`）。
5. **注册表里退役 `admins:read` / `admins:write` 两个零强制点的键，或先在前端 `/roles` 导航上把 `admins:read` 换成 `roles:read`**（前端一行改动，先消除前后端不一致）。
6. **`GET /admin/logs` 的 `page_size` 越界提示文案改成中文**（`api/src/l06_api/deps.py:95`，与 R04 的 L6 同一处）。
7. **`.env.docker.example` / `.env.example` 把 `SLIPSTREAM_SECRET_KEY` 与 `SLIPSTREAM_ADMIN_PASSWORD` 改成明显占位符**（`<must-change>`），并在注释里标"上线前必须改"。
8. **`docker-compose.yml` 的 `SLIPSTREAM_PORT` / `AG_PORT` 默认值改成 `127.0.0.1:3700` / `127.0.0.1:3600`**（需在 README 说明如何对外暴露）。
9. **限流加"按 username 的全局桶"**（在现有 `_LoginThrottle` 上加第二级键即可，不改对外行为）。
10. **`/admin/api-keys/{id}/reveal` 写审计时带上目标用户的 username**（现在只有 key_id，便于客户侧排查自己的揭示记录）。

---

## 待用户裁决

### Q1 · 客户角色的可见面要收到多紧？（对应 R07-002、R07-009、R07-010）

- **选项 A（推荐）**：读侧全部按 `user_tree.visible_ids` 过滤；客户只看自己的日志/用量/花费/账本；审计日志默认不给客户；配置版本去操作者身份；运营设置与网关策略从客户侧栏移除。
  - 代价：客户的"看板"退化为个人看板（这是绝大多数 API 网关客户想要的）；前端要改 4–5 个页面的数据源与文案。
- **选项 B**：保持客户能看全局用量与花费（只去掉身份信息：用户 id → 匿名化序号、去掉上游地址）。
  - 代价：客户的看板保持"平台大盘"样式，但仍然是跨租户聚合，信息泄露面收窄而非消除。
- **选项 C**：维持现状（客户可读全量日志/审计/花费）。
  - 代价：与"模型接口网关按客户隔离计费与数据"的产品前提冲突，不建议。

**我的推荐：A。** 需要用户拍板的是"客户的看板是个人看板还是平台大盘"这一个产品问题。

### Q2 · 审计日志与配置版本是否对客户开放？（对应 R07-009）

- **选项 A（推荐）**：客户默认无 `audits:read`；管理员可按需临时授予（自建角色）。
- **选项 B**：保留 `audits:read` 但按对象范围过滤（只暴露与本人相关的行）。
  - 代价：审计表的 actor/target 语义要重新设计，过滤逻辑更绕。
- **选项 C**：维持现状（全量可见）。
  - 代价：客户能完整还原平台运营者的时间线（谁在何时揭示了哪把密钥）。

**与 ADR-019 冲突**：ADR-019 把"客户"定义为"只读主数据/治理/价目/用量报表 + 自己的花费"，"治理"里含 `audits:read`。本票建议从客户角色里撤掉它 → **与 ADR-019 冲突，需用户裁决**。

### Q3 · ADR-008「密钥可反复复制、前端可查看」要不要加护栏？（对应 R07-027）

- **选项 A（推荐）**：保留"可反复复制"，但揭示接口加限速（如每密钥每小时 N 次）+ 超限告警 + 审计里带用户名。
- **选项 B**：保留"可反复复制"，但把"揭示"收回到仅 owner/admin（**现状是子树内的 reseller 也能揭示并拿到明文**，实测 `out/r07_probe_results_round6.json`；且分销商本来就能代签新密钥，所以 B 与"子树代签"决策存在张力）。
- **选项 C**：改为"首次签发后不可再揭示，只能轮换"（彻底回到"只显示一次"）。
  - 代价：与 ADR-008 明文冲突，且客服无法帮客户找回密钥。

**与 ADR-008 冲突**：ADR-008 第 3 条写"**仅 owner/admin 可调**"，但当前实现是"子树内可调"（reseller 能代客户揭示并拿明文，R07-031 实测）——这一条**已经偏离 ADR-008**，加限速同样是对 ADR-008 的补充约束 → **需用户裁决**。

### Q4 · 基座网关自带的 AG 管理面保留还是关掉？（对应 R07-001、R07-006、R07-007）

- **选项 A（推荐）**：渲染 `ui.policies`（`csrf` + `basicAuth` 或 `apiKey`）与三个监听地址（全部 loopback），把 AG 管理面降级为"只给本机运维看的受控面板"。
  - 代价：适配层要吃透 AG 的 `ui.policies` 语义（工作量在 R05/R08 那批）。
- **选项 B**：明确在文档里声明"AG 管理面必须与用户平台同机同用户"，并在部署检查项里卡住（不渲染任何东西）。
  - 代价：原生部署下同机任意进程仍可读整份配置。
- **选项 C**：彻底关闭 AG 管理面（若 AG 支持 `adminAddr: "off"`）。
  - 代价：失去 AG 自带的可观测能力。

**与 ADR-029 冲突**：ADR-029 的"系统事实白名单"只允许请求/模型/路由意图/金钱/权限/审计六类事实，AG 的管理配置属于适配层；渲染 `ui.policies` 不违反 ADR-029，但把它写进 IR 属于 ADR-029 §5「适配层吸收清单」的扩展 → **建议同 ADR-029 的 W8 复审一起定**。

### Q5 · 分销商能不能给自己子树的用户升角色？（对应 R07-017、R07-016）

- **选项 A（推荐）**：分销商只能授予 `customer`；要授 `reseller` 必须管理用户来授（并把这条绑定到 `admins:write` 这个已注册但未接线的键）。
- **选项 B**：分销商可在自己子树内自由授予任何非 `admin` 角色（现状）。
  - 代价：分销商可以不断把自己的客户变成分销商，自行扩张势力范围。

**与 ADR-019 冲突**：ADR-019 写"改密权限——管理员改所有人、代理用户改子树内用户"，没规定角色授予 → **需用户裁决并补进 ADR-019**。

---

## 局限与未覆盖

1. **未对基座网关管理接口发任何写请求**（遵守工单只读红线）。因此 R07-006 的"写端点未鉴权"是**推断**（依据：同一 API 面的读端点免鉴权实测 200 + AG `ui.policies` 是唯一鉴权开关且未渲染 + UI 包静态抽取出的写端点清单），不是实测。验证办法：在一台一次性容器里用 `POST /api/config` 带一个**空 body**（应被参数校验拒绝而不落盘）观察是否返回 401/403，或直接读 AG 上游仓库的 admin API 鉴权中间件源码。
2. **未实测基座网关 OTLP 追踪里的头脱敏**。只验证了基座网关 access-log 数据库的 `attributes_json` 里没有 Authorization 与客户端密钥明文；追踪（span attributes）侧只做了 schema 层判断（`sensitiveHeaders` 是 "Additional" 语义，仓库内无断言钉住内置集）。验证办法：起一个 loopback OTLP 接收器，抓一次真实请求的 span，看有没有 `http.request.header.authorization` 之类的属性。
3. **未做多副本/多 worker 场景的限流与会话实测**（单进程 uvicorn）。`admin_sessions` 在 DB 里所以多副本共享没问题，但 `_LoginThrottle` 是进程内的，多副本下实际限流窗口会被放大（已记为 S11）。
4. **未验证 TLS 终止后的行为**（Secure cookie、CSRF Origin 校验、HSTS）。隔离实例是明文 HTTP，`SLIPSTREAM_COOKIE_SECURE=0`。
5. **未测 SSRF 的实际可达面**：只做了代码路径确认（`base_url` 无校验、`follow_redirects=True`），没有让用户平台去打内网地址或云元数据端点（避免对任何非本机系统发请求）。
6. **`psycopg[binary]` 未被 pip-audit 覆盖**（本地 venv 是 SQLite 形态，未装 psycopg）；`npm audit` 覆盖 406 个包但用的是官方 registry（本机默认镜像源不支持 audit 接口）。
7. **未审计前端自身的供应链**（`web/package-lock.json` 存在，`npm ci` 可复现，但本票只跑了 audit，没跑 `npm ls` 深度核对）。
8. **未验证角色变更后的会话失效策略是否满足要求**：实测是"角色变更立刻生效"（正面），但"改密吊销其它会话、改角色不吊销"这个不对称是否符合预期，需产品确认。
9. **未覆盖基座网关 `/v1` 客户端口自身的鉴权与限流**（属 R05/R08 的范围），本票只确认了客户端口在 Docker 下发布到宿主机全网卡这一部署事实。

---

## 证据索引

**可写范围**：本报告 + `.scratch/system-overhaul/evidence/07-security-rbac/`（仓库里其它文件一律未改；未执行任何改变 git 状态的命令）。

### 脚本（`evidence/07-security-rbac/scripts/`）

| 文件 | 用途 | 运行命令 |
|---|---|---|
| `start-control-plane.sh` | 起隔离用户平台（API 3897 / OTLP 4397，证据目录内临时库 + seed_demo） | `bash scripts/start-control-plane.sh` |
| `dump_routes.py` | 从运行中的应用导出全部路由 + 权限依赖 → `out/routes.json` | `PYTHONPATH=api/src api/.venv/Scripts/python.exe scripts/dump_routes.py` |
| `build_endpoint_table.py` | 路由表 + 人工范围标注 → `out/endpoint_matrix.md` | 同上 |
| `probe_control_plane.py` | 第一轮：登录、免鉴权门、头伪造、CORS、响应头、暴露面、越权、限流、会话 | `… python scripts/probe_control_plane.py` |
| `probe_round2.py` | 第二轮：范围矩阵（页大小修正）、跨租户内容、提权、XFF 绕过、cookie、体积、角色变更 | 同上 |
| `probe_round3.py` | 第三轮：枚举、时序、XFF 新 IP、cookie、body、停用用户、审计揭示、配置版本、上游 | 同上 |
| `probe_round4.py` | 第四轮：恢复角色、config:read 面、上游键、cookie 原始头、20/60MB body、错误路径泄露、暴露面 | 同上 |
| `probe_round5.py` | 第五轮：金额可见性 × 角色、扫描耗时、客户侧栏可见面、request_id | 同上 |
| `probe_round6.py` | 第六轮：分销商揭示子树客户密钥的实测 + 无对象范围端点计数 | 同上 |
| `cors_repro.py` | CORS 行为隔离复现（默认源 vs `*`） | `… python scripts/cors_repro.py` |

### 输出（`evidence/07-security-rbac/out/`）

- `routes.json` — 134 个操作 × 路径/权限/依赖的导出
- `endpoint_matrix.md` — 端点权限对照表（与本报告 3.1 同源）
- `r07_probe_results.json`、`r07_probe_results_round4.json`、`r07_probe_results_round5.json`、`r07_probe_results_round6.json` — 各轮探测原始输出
- `r07_scope_matrix.json` — 41 个端点 × admin/reseller/customer 状态码
- `r07_customer_logs.json`、`r07_customer_audit.json`、`r07_customer_audit_reveal.json`、`r07_customer_charge_entries.json`、`r07_customer_reports_flow.json`、`r07_customer_settings.json` — 客户实际拿到的响应体
- `r07_money_*.json`（12 份）— 各报表端点在 admin/customer 下的金额键可见性
- `r07_cors_repro.json` — CORS 复现
- `dp_api_runtime.body`、`dp_api_config_raw.body`、`dp_api_config.body`、`dp_api_config_effective.body`、`dp_api_config_resources.body`、`dp_config_dump.body`、`dp_api_costs_models.body`、`dp_api_budgets_status.body` — 基座网关管理界面 GET 响应（只读）
- `dp_http115020metrics.txt` — 基座网关 Prometheus 指标（只读）
- `dp_admin_api_endpoints.md` — 从 AG 自带 UI 包静态抽取的 `/api` 端点与 HTTP 方法清单
- `control-plane.log` — 隔离用户平台运行日志

### 端口与进程

| 端口 | 归属 | 状态 |
|---|---|---|
| 3897 | 本票自起（隔离用户平台） | 收尾前已结束（见下） |
| 4397 | 本票预留（OTLP，未起监听） | 未起 |
| 15000 / 15020 / 15021 | **Lead 预起的基座网关**（管理 / 指标 / 就绪） | **只读探测，未重启、未关闭** |
| 3881 | Lead 预起的基座网关客户端口 | 未探测 |
| 3891 / 4391 / 3801 / 3802 | Lead 的其它站点 | **未发任何请求** |
| 3700 / 3600 / 8000 | 用户的实例 | **未发任何请求** |

### 运行过的外部命令

- `npm audit --json --registry=https://registry.npmjs.org/`（在 `web/`，只读审计）→ 0 漏洞
- `uvx pip-audit --path api/.venv/Lib/site-packages --format json`（一次性工具，未写入 venv）→ No known vulnerabilities found
- `curl` 只读 GET（基座网关 15000 / 15020 / 15021、本机用户平台 3897）、`netstat -ano`、`ipconfig`、`taskkill`（仅结束本票自起的 3897 进程）

## 勘误（2026-11-25 核对全部材料时）

- R07-023（错误体回显服务器绝对路径）引的 `api/src/l03_adapters/agentgateway/adapter.py:414-421` 是隔壁的读正文方法，那里不带路径。带路径的是 `api/src/l03_adapters/agentgateway/usage.py` 第 70 至 74 行（消息里拼了 `db_path`，`details.path` 也放了它）。实施交底 W1 用的是后者。
