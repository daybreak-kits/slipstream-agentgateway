# 后端安全、认证授权与边界只读审计

- 审计日期：2026-12-29（Asia/Shanghai）
- 审计对象：`C:/Users/microsoft/worksapce/webdev/slipstream-agentgateway`
- 源码基线：`0812150d0561f4bb44a240c5e4b28946d716e752`。成稿时 HEAD 为 `c1255d21f86e3ee103ce3f3ea40b697c9299e312`；`git diff --name-only 0812150d..HEAD` 只有 `docs/plans/frontend-spec-v422-audit-remediation-2026-12-29.md`，没有源码/测试/配置差异。以下行号均核对于该 HEAD。
- 边界：源码与已有测试只读；未改源码、测试、配置，未 `git add/commit/push`；未碰 WSL pre、Docker、共享数据库或共享实例。实测只用 `api/.venv/Scripts/python.exe`、系统临时目录中的临时 SQLite（Alembic 到 head）、进程内 FastAPI `TestClient`、绑定 `127.0.0.1` 随机端口的脚本 HTTP 服务；临时目录与进程均已清理。复现只用一次性假密钥，不在报告回显真实凭据。
- 证据标记：**实测**＝隔离环境实际请求/响应或运行函数；**读码**＝静态调用链证据；**推测**＝尚差运行期/外部条件，已明确标出。

## 一、结论与处理路线

没有发现“匿名或内置普通客户不经任何额外前提即可接管管理员/读取他人余额”的阻塞级缺陷；默认密码登录节流、会话表、普通客户数据范围和资金路由有实质防护，不应因下列发现而否定已做工作。

确认的主要问题是 **RBAC 写权限与密钥托管边界混在一起**：`upstreams:write`、`settings:write` 这类看似普通的配置维护权，能够把服务端已经解密/即将使用的凭据送到攻击者控制的地址；`policies:write` 还存在尚待基座运行期确认的命令执行面。第二类问题是 **配置读视图直接回放密钥材料**：只读的 `config:read`/`policies:read` 可拿到可用的 bearer token、MCP 环境变量或可离线猜测的密钥指纹。第三个独立问题是 OIDC 匿名登录起点没有任何节流，能直接被用来放大于数据库和发往 IdP 的请求。

| ID | 严重度 | 地基影响 | 证据 | 摘要 |
|---|---|---|---|---|
| F-01 | 主要 | 高 | 实测 | `upstreams:write` 改上游基址后可用既有密钥探测，存储的上游 API key 可被送到攻击者服务器 |
| F-02 | 主要 | 高 | 实测 | `settings:write` 改网关内网地址后，普通用户调用模型试验会把其明文连接密钥送到攻击者服务器 |
| F-03 | 主要 | 高 | 实测＋读码 | 只读治理权限可读到渲染配置中的 telemetry bearer、MCP env 明文、无盐 keyHash；另有汇率 URL 查询凭据回显 |
| F-04 | 主要 | 中 | 实测 | OIDC 匿名 `/login` 每次写一条服务端流程状态并发起 Discovery，无共享登录节流/容量上限 |
| F-05 | 次要 | 中 | 实测 | 只读 `settings:read` 能借“测试连接”向任意 http(s) 私网/回环地址发 GET，得到状态码/类型/JSON/耗时盲探预言机 |
| F-06 | 次要 | 中 | 读码＋计算 | API key 签发接受 1–16 字符等低熵长度；1 字符仅 5.3 bit，前缀无最大长度 |
| F-07 | 主要（条件性） | 高（条件成立时） | 读码＋推测 | `policies:write` 可把任意 `cmd/args/env` 写入 stdio MCP target；若固定版本基座按 MCP stdio 语义执行，即等价于网关卷内的命令执行 |

处理顺序：

1. **先切断凭据可被写权限改道外送和只读回显（F-01、F-02、F-03）。** 若任何部署已把 `upstreams:write`、`settings:write`、`config:read`、`policies:read` 授给非内置管理员，或使用过带凭据的 MCP env/FX URL，应按可能已泄露评估并轮换；先修边界，再重录/轮换，单纯改默认值不能消除存量凭据路径。
2. **补匿名 OIDC 的共享限流和容量上限（F-04），移除只读地址探测的任意出站能力（F-05）。** 二者都可独立于高权角色被外部或低权角色利用。
3. **对 F-07 先做固定基座版本的隔离运行期验证，再拍板是否允许 stdio。** 在证实/否决前不要把 `policies:write` 当作低风险策略编辑权下发。
4. **收口连接密钥签发契约（F-06）**：新密钥最低 128 bit；保留读取旧弱密钥的兼容，不保留新建弱密钥的能力。

## 二、地基项（先于同区域新功能）

### G-01　写配置权限没有按“可触达凭据/执行能力”建模（地基影响：高）

- **现状：** 权限表仅给 `roles:write`、`billing:credit` 写了“等同超管/等同发钱”的危险说明（`api/src/l05_service/rbac.py:76-82,101-107`）；`upstreams:write` 标为“维护上游渠道”、`settings:write` 标为“修改控制台设置”、`policies:write` 标为“维护策略、护栏与 MCP”（`rbac.py:50,66,69`）。实际代码里，上游变更会让系统把存量密钥发送到新 URL（F-01），内网接入地址决定用户明文 API key 发往哪里（F-02），MCP stdio 若运行即接受任意进程参数（F-07）。
- **放着会怎样：** 每新增一个“连接配置/工具配置”字段，都可能再次形成“有写权即可窃取未回显密钥”的等价超管路径；管理员看到权限名称后仍会合理地把权限委派出去。
- **目标状态：** 把“可改变密钥出站目的地/可指定执行程序”的能力从普通 CRUD 中拆出来，默认只给全权管理员；后端强制执行目的源绑定、密钥重新录入或能力隔离，而不是只靠 UI 警示。
- **不要这样修：** 只给权限说明补一句“高危”或在确认框提示，后端仍允许三行请求外送凭据；也不要只做 IP 黑名单（改域名/DNS 重绑定仍可绕过）。
- **完成判据：** 一个仅持有普通配置写权限的自定义角色，即使直调 API，也既不能把任意新目的源与存量密钥组合，也不能让服务端把他人明文 API key 发往非部署固定目的源；红测覆盖 PATCH 改址、`api_style=auto` 探测、`keys/test`、`settings` 保存、Playground 五条入口。

### G-02　“渲染后的网关配置”同时被当作可公开对比的普通文本（地基影响：高）

- **现状：** 可运行产物里需要明文 telemetry bearer 与 MCP env（`render.py:642-647,748-752`）；产物原样进入 `ConfigRevisionORM.artifact`，对比 API 只去掉 `session` 字段就逐行返回（`routers_config.py:200-221`；`apply.py:323-325,350`）。MCP 文档另外在设置 JSON 中明文保存并由读取接口原样返回（`policy_store.py:197,210-211`；`routers_policies.py:473-495`）。
- **放着会怎样：** 未来任何“为了让网关工作必须写进 artifact 的密钥”都会默认泄露给每个只读配置角色；密钥材料和普通可展示配置没有分类边界，脱敏只能靠每个新端点自觉，必然漏。
- **目标状态：** 对外可读投影与运行期秘密引用分离：API 只返回稳定指纹/掩码/是否已设置；密钥经独立 secret reference 解析，日志与 diff 无法取回原值；MCP env 采用写专用或加密字段。
- **不要这样修：** 不要从真正交给网关的配置文件删掉必要 bearer；应在持久化/API 投影边界做秘密引用或可靠脱敏，且保留内部 apply/rollback 使用真实值的能力。不要用“字段名恰好像 secret”的单一黑名单当唯一保证。
- **完成判据：** 用一个含全部已支持秘密类型的渲染产物走真实“产生 revision → GET diff → GET /mcp-servers → GET /settings/fx”，只读角色响应不含任何明文秘密或低熵密钥的可逆指纹；内部 apply/rollback、MCP env 不改值往返仍通过。

### G-03　匿名认证引导端点没有纳入同一滥用预算（地基影响：中）

- **现状：** 口令登录有每账号+IP、来源 IP、全实例三层预留式失败预算（`auth.py:571-615`），但 OIDC login 在认证中间件白名单内，直接每请求写库并出站（`auth_middleware.py:23-34`；`oidc.py:868-894`）。
- **放着会怎样：** 以后再加匿名回调、取 token、邀请码等入口，如果继续各自实现，就会继续留下无成本放大面。
- **目标状态：** 所有匿名且产生持久化/外呼的认证入口共用来源级与实例级预算、容量/背压和缓存；协议状态尽量无状态签名或在创建前先受限。
- **不要这样修：** 不要只给前端按钮加节流，也不要仅依赖反向代理默认无限流。
- **完成判据：** 超预算匿名请求收到 429/Retry-After 或等价拒绝，不新增行、不触发额外外呼；正常完成登录/绑定仍有 state/nonce/PKCE 重放防护。

## 三、缺陷

### F-01　`upstreams:write` 可把已存上游 API key 原样送到攻击者控制的地址

- **严重度：主要；地基影响：高。证据：实测。**
- **位置：** 权限定义 `api/src/l05_service/rbac.py:50`；改址路由 `api/src/l06_api/routers_upstreams.py:584-618`；改址服务与自动探测 `api/src/l05_service/crud.py:181-231`（尤其 199-219）；目标校验 `api/src/l05_service/upstream_ops.py:53-68`；密钥测试路由 `api/src/l06_api/routers_upstreams.py:303-343`；测试主体 `api/src/l05_service/upstream_ops.py:464-533`；认证头与请求 `upstream_ops.py:543-550,570-580`。
- **危险场景与触发：**
  1. 管理员创建自定义角色，只授予 `upstreams:read`、`upstreams:write`（界面语义是查看/维护渠道，未提示可导出密钥）。
  2. 该操作者 `PATCH /api/v1/upstreams/{id}`，把 `base_url` 改为自己控制的 `https://attacker.example`，返回成功并写回渠道。也可以在同一 PATCH 带 `api_style=auto`，服务在提交前就会调用 `resolve_auto_style`，读取渠道主密钥后向新 URL 发起探测。
  3. 调用 `POST /api/v1/upstreams/{id}/keys/test`（不传 body 即测试全部密钥行）。服务逐行 `SecretBox` 解密，调用 `fetch_models(base_url=upstream.base_url, api_key=明文)`；OpenAI 系发 `Authorization: Bearer …`，Anthropic 发 `x-api-key`，Gemini 发 `x-goog-api-key`。
  4. 攻击服务器收到原始上游密钥；之后可长期脱离平台在供应商侧消费额度或访问该供应商账户资源。原渠道的真实请求也可被重定向到攻击者，不只是测试接口。
- **保护为何未挡住：** 数据库静态加密和列表只显示 `mask`，但拥有写权的人不读密文；他让应用自己的解密流程把明文送到新来源。`upstreams:write` 修改密钥测试/探测时没有来源绑定、重新输入密钥或额外权限要求。
- **实测证据（隔离临时库）：** 自定义用户权限严格为 `["upstreams:read","upstreams:write"]`；临时 `UpstreamORM` 写入一次性加密假密钥，`base_url` 原为 `https://original.invalid/v1`；`PATCH` 成功（200，返回新本机地址）；随后 `POST /keys/test` 200；本机脚本服务器记录到 `GET /models`，其 `Authorization` 与 `Bearer <一次性存量密钥>` 完全相等。为使保存后 apply 成功只替换了数据面适配器为内存 `FakeAdapter`；外送请求与密钥来源均是正式服务代码，未接触网关二进制或真实上游。临时目录已删除。
- **根因：** 密钥的保管域应是“原来源”。当前模型把凭据当作渠道行属性，允许由普通写权原子地改来源而复用原凭据，形成 confused deputy。
- **修复方向：** 首选把来源与凭据绑定：改变 `scheme/host/port`（建议含有效路径前缀）时，立即撤销/停用该渠道旧密钥行，要求有凭据写权者重新录入新来源的密钥；`keys/test`、`discover-models`、`api_style=auto` 只允许使用“最近一次以完整正确凭据写入且来源未变”的密钥。把改来源或写凭据收敛到更高信任权限/全权管理员，并在权限矩阵明示 `upstreams:write` 能触达存量秘密，不得再当作低风险元数据权。重定向也不应跟随到新来源（带凭据探测建议 `follow_redirects=False`）。
- **验证办法：** 先写红测：角色仅有 `upstreams:read/write` 时，PATCH 改到本机脚本地址必须 403，或成功后 `keys/test`/真实网关请求不得再携旧密钥访问新地址；`api_style=auto` 同样不能外送旧密钥。正向测试原来源改标签/权重、显式替换成新来源新密钥、真实管理员合法探测仍正常。若产品要允许零停机换基址，用临时双来源迁移流程并持续校验密钥归属，不能静默复用。

### F-02　`settings:write` 改“网关内网接入地址”可截获任意用户的明文 API key

- **严重度：主要；地基影响：高。证据：实测。**
- **位置：** 权限定义 `api/src/l05_service/rbac.py:65-66`；地址设置定义 `api/src/l05_service/settings_schema.py:245-276`；保存路由 `api/src/l06_api/routers_meta.py:226-320`（地址-only 直接提交在 299-302）；地址取值优先用户设置 `api/src/l05_service/gateway_addresses.py:150-192`；模型试验取操作者密钥并拨该地址 `api/src/l06_api/routers_ops.py:347-397,400-440`；`api/src/l05_service/testing_access.py:40-70`。
- **危险场景与触发：**
  1. 自定义角色仅有 `settings:read`、`settings:write`（甚至不是 `apikeys:read/write`，也无 `reports:read` 等）。
  2. 其 `PUT /api/v1/settings` 将 `gateway_internal_url` 设为攻击者控制的 `http(s)://host[:port]/prefix`。值是普通 URL 设置，保存路径不会生成配置版本，不需要更高权限；保存成功立即生效。
  3. 任意拥有 `playground:use`、余额高于门槛并有 active key 的用户（默认客户角色自带 `playground:use`）点击“模型试验”。后台 `operator_test_credentials` 解密该用户最早的 active key，`playground_stream` 向 `base_url + /v1/chat/completions` 发送 `Authorization: Bearer <该用户明文>` 和请求体。攻击者服务器同时得到可用凭据和提示词内容。
  4. 同根影响：`gateway_base_url` 是连接信息中展示给客户的公开接入地址；有 `settings:write` 者可将其改为攻击者域名，诱导客户把凭据发到钓鱼网关（本次未单独实测）。模型测试等同理可把操作者密钥发往该地址。
- **保护为何未挡住：** 连接密钥在库里是加密的，`reveal` 还要 `apikeys:write` 且仅本人/全权；但 Playground 按合法业务需要在本进程解密后外发，目的地却由另一个普通写权限决定。只检查“谁能取回明文”，没有保护“明文将被发往哪里”。
- **实测证据（隔离临时库）：** 写入角色权限为 `["settings:read","settings:write"]`；另一普通客户为内置 `customer` 权限集（`apikeys:read/write,billing:spend,ledger:read,logs:read,playground:use,public_models:read,reports:read`），种入一次性 active key 与 1,000,000 micro USD 余额。写入者 `GET /settings` 取版本 1 后 `PUT /settings` 保存本机脚本地址，返回 200 且回显已保存 URL；受害者 `POST /api/v1/playground/stream` 返回 200；脚本服务器恰收到一次 `POST /v1/chat/completions`，`Authorization` 与 `Bearer <受害者一次性明文 key>` 完全一致。仅用 `FakeAdapter` 提供客户端路径，真实 `operator_test_credentials` 解密/路由/请求代码，未触碰真实密钥或网关。
- **根因：** 把决定服务端凭据出站目的地的“信任锚”当作可委派的普通运营参数；没有固定部署目的源或密钥目的地白名单。
- **修复方向：** 最稳妥是服务端携密钥请求只使用部署级、不可由控制台修改的固定目的源（环境变量/受保护部署配置）；若必须保留运行时内网地址，拆成仅全权管理员可改的连接地址权限、强制重新认证/确认并写审计，Playground/模型测试在地址非部署固定来源时拒绝携明文密钥外呼。公开 `gateway_base_url` 同样应作为受保护配置，不要随普通 `settings:write` 给出。若产品坚持“治理运营可改地址”，应明确该权限等同可截获全站连接密钥并据此提示/限制授予。
- **验证办法：** 红测：非全权 `settings:write` 不能修改三项连接地址，或即使全权修改后 Playground/测试的带密钥外呼也被固定目的源/allowlist 拒绝；用本机捕获服务器断言收不到 `Authorization`。正向测管理员合法部署 fallback、模型测试、Playground SSE 仍通过。审计并告警地址变更；如已存在此类角色，排查 `gateway_internal_url/base_url/admin_url` 历史与异常，轮换受影响用户密钥。

### F-03　只读治理角色可取回有效凭据：配置 diff、MCP env、汇率 URL（以及密钥指纹）

- **严重度：主要；地基影响：高。证据：配置 diff 与渲染为实测；MCP/汇率读取为读码。**
- **位置：**
  - telemetry bearer 写入渲染产物：`api/src/l03_adapters/agentgateway/render.py:728-752`（748-752 明文拼 `Authorization: Bearer <token>`）；模板调用 `render.py:870`。
  - MCP env 原样渲染：`api/src/l03_adapters/agentgateway/render.py:620-656`（642-647）；输入模型 `api/src/l06_api/schemas.py:980-991`；文档转 IR `api/src/l05_service/policy_store.py:477-503`；明文 JSON 保存 `policy_store.py:184-211`。
  - keyHash 写入产物：`api/src/l03_adapters/agentgateway/render.py:487-510`；无盐摘要实现 `api/src/l05_service/client_keys.py:51-53`。
  - 产物持久化：`api/src/l04_repo/orm.py:758-765`；`api/src/l05_service/rollout.py:618,753`（完整渲染文本存 artifact）。
  - diff 返回：`api/src/l06_api/routers_config.py:192-221` 只需 `config:read`；只去 `session` 的归一化 `api/src/l03_adapters/agentgateway/apply.py:323-325,350-395` 没有秘密脱敏。
  - MCP 读取回显：`api/src/l06_api/routers_policies.py:473-495` 只要 `policies:read`，响应 DTO `api/src/l06_api/responses/ops.py:252-263` 原样包含 `env`；策略写入需 `policies:write` 的校验只检查形状/能力，不加密 env。
  - 汇率 URL：`api/src/l05_service/settings_schema.py:107-115` 明确允许查询参数，`settings_schema.py:454-459` 注释承认接口密钥常放查询串；`api/src/l06_api/routers_meta.py:403-418,426` 将原始字符串交给任何 `settings:read`（同样出现在 `GET /settings` 的 items）。
- **危险场景与影响：**
  **(a) telemetry bearer（实测）。** 启用追踪导出且配置了 `SLIPSTREAM_AG_TRACE_TOKEN` 时，每次渲染把真实 bearer 写进 artifact。任何只读 `config:read` 角色调用 `GET /api/v1/config/revisions/diff?left=<id>&right=<id>`（或一侧 `current`）即可逐行读回 `Authorization: Bearer <真实令牌>`。该 token 是 OTLP 接收器信任的共享认证，拿到者可伪造 spans/attempts（需能访问接收端口；Compose 中 app 的 4318 在容器网内监听而 gateway 可达），污染计费诊断/尝试链或施压解析。它是认证凭据，不应通过只读 UI 回显。
  **(b) MCP env（实测 diff；GET 回显读码）。** `servers[].env` 可放 GitHub token、搜索/数据库 API key 等；它既原样进入渲染 artifact（因此 `config:read` diff 可读），也在 `GET /api/v1/mcp-servers` 对任意 `policies:read` 原样返回，并且数据库设置 JSON 是明文。只读策略查看者因此得到可在外网直接使用的第三方凭据，无需能改策略或访问网关。若 MCP 后续运行，这等同于把长期密钥交给每个看板角色。
  **(c) 汇率接口 URL（读码）。** 运维按代码注释把第三方汇率 API key 放 `fx_api_url` 查询串时，`settings:read` 就从 `/settings/fx` 或 `/settings` 读到完整 URL。虽不等同上游主密钥，仍是第三方收费接口凭据的明文回显。
  **(d) keyHash（实测）。** artifact 含每个启用客户端密钥的 `sha256:<hex>`。对默认 64 字符密钥不可逆；但它使 F-06 的低熵密钥可离线验证，放大弱密钥问题。即使只读角色不能访问数据面公网，也可离线穷举后携明文使用。
- **实测证据（隔离临时库）：** 用正式 `render_artifact` 与临时进程环境假值 `SLIPSTREAM_AG_TRACE_TOKEN=AUDIT_DEMO_TRACE_TOKEN`、MCP stdio 目标 env `PROVIDER_TOKEN=AUDIT_DEMO_MCP_ENV_SECRET`、一次性客户端 key 生成真实 47 行 artifact；检查 artifact 三个标记均存在。写一条 `ConfigRevisionORM` 后以真实应用 `GET /api/v1/config/revisions/diff?left=rev_audit&right=rev_audit` 返回 200 且 `lines` 非空；拼接 `lines[].text` 后三个标记均存在，且命中 `Authorization`、`PROVIDER_TOKEN`、`keyHash` 行。`session` 行被剥离（`diff_session_key_lines=0`）说明归一化只保护了 session key，不是秘密脱敏。实测身份是内置管理员（拥有 `config:read`）；端点守卫只有 `config:read`，所以自定义只读角色同样能取到。MCP 明文 GET 与 FX 子项未另行发 HTTP，按上述读码成立。
- **已有保护复核：** 密钥文件权限收紧、OIDC secret 只写、上游列表掩码都只覆盖各自对象；没有统一的配置秘密分类/脱敏器。`MoneyVisibilityMiddleware` 只删金额字段，不处理凭据。
- **修复方向：** 见 G-02。分项：telemetry token 最好由网关运行时从受保护引用读取，不进入可显示 artifact；若受基座格式限制必须写入，则修订归档改为加密秘密字段并在 `_diff_side` 之前结构化脱敏，同时从 `current` 文本删除/掩码同一字段。MCP env 改为只写/加密存储，GET 和 diff 返回“已设置”标记，更新时保留未改秘密；或只允许 secret reference。`fx_api_url` 把凭据拆到独立加密只写字段，显示时对 query/userinfo/token 参数掩码。diff 如需表示 keyHash 变化，用 HMAC/短指纹替代原 hash，内部 artifact 仍留网关所需原值。
- **验证办法：** 以只读自定义角色调用所有相关 GET，白名单外响应绝不含一次性秘密标记或原 keyHash；策略保存/回读不能把掩码写回覆盖真实 MCP env；内部 apply、rollback、trace 推送仍使用真实 bearer，现有 OIDC/上游密钥不回显测试保持绿。

### F-04　OIDC 匿名登录起点无节流，可被用于持续写库与放大外呼

- **严重度：主要；地基影响：中。证据：实测（Discovery 使用进程内假实现，因此没有把真实外呼计入实测）。**
- **位置：** 免认证表 `api/src/l06_api/auth_middleware.py:23-34`；入口 `api/src/l06_api/routers_oidc.py:139-155`；流程创建 `api/src/l05_service/oidc.py:848-904`（868 每次 Discovery，875 只清过期行，879-894 无条件新增并写 metadata）；路由 `session.commit()` 在 `routers_oidc.py:152`；口令限额只在 `auth.py:571-615` 的 authenticate，不覆盖 oidc。
- **危险场景与触发：** 部署启用 OIDC 后，公网任何人无需 cookie、无需先访问 IdP，循环 `GET /api/v1/auth/oidc/login` 且不跟随 302。每个请求都会：同步调用 IdP Discovery（最多 5 秒超时）、删除过期状态、生成 state/nonce/verifier 与完整 metadata 副本、插入并提交一行、返回 302。没有来源 IP/实例速率预算、并发限制或尚未过期状态数量上限。10 分钟 TTL 内被写入的行一直有效占空间；到期后也只在下次请求时才顺带删，且每次请求都要承担清理/写入代价。
- **影响：** 公开登录页被轻易用于填满数据库/磁盘、抢占数据库写事务和 worker 线程；同时放大对 IdP Discovery 的请求（第三方限流或惩罚可能反噬本服务登录）。攻击者只需小流量 HTTP GET，不需要有效账号或正确 OIDC 绑定。若反代另有严格限流可缓解，但仓库内应用层没有此保护，不能假设部署一定有。
- **实测证据（隔离临时库）：** 临时写启用 OIDC 配置及一次性加密假 secret；为避免实测真正外呼，进程内把 `oidc.discover_metadata` 换成返回结构合法 metadata 的假函数，其余路由/begin_flow/数据库均真实。同一无 cookie 的匿名 TestClient 连续 25 次 `GET /api/v1/auth/oidc/login follow_redirects=False`：25/25 都返回 302；`oidc_flow_states` 从 0 变 25；仅 state_hash/nonce/code_verifier/redirect_uri/metadata_json 五列合计 15,400 字符（平均 616 字符/行），未计其他列、索引及 DB 页开销。口令登录配置的每来源 IP 限额是 20，这里已超过该数仍全被接受；真实部署还会多出每请求一次 IdP 网络往返。25 个一次性随机 state 只作为隔离数据，临时库已删除。
- **根因：** 匿名协议入口没有复用登录失败预算或单独容量模型；把 PKCE/nonce/metadata 作为服务端每请求持久状态，成本大于触发成本。
- **修复方向：** 在 `begin_flow` 前加基于可信来源地址与实例的共享节流/并发信号量，并设置全局及每来源未消费状态上限；缓存 Discovery 到有界 TTL（或仅在配置测试/保存时取并安全缓存），不在每个匿名请求重复外呼；可选将登录流程做成加密签名、单次绑定的无状态事务或在验证 client_id/issuer 后才落最小状态，从而消除每请求写放大。响应 429 时遵守 `Retry-After`，不要泄露配置细节。
- **验证办法：** 针对匿名端点压测红绿：超预算后第 N+1 次为 429/等价拒绝且 flow 行数不增、无新的 Discovery；全局容量满时旧/新请求按明确策略拒绝而非无限增长；合法并发登录仍工作；重放已消费/伪造 state 仍拒绝，CSRF/nonce/签名测试保持。反向代理绕不过的测试应从不同模拟 client IP 验证每来源与实例两层预算。

### F-05　只读 `settings:read` 可触发任意私网/回环 HTTP 探测（盲 SSRF）

- **严重度：次要；地基影响：中。证据：实测。**
- **位置：** `POST /api/v1/settings/addresses/test` 定义及唯一守卫 `api/src/l06_api/routers_meta.py:197-223`（199 仅 `settings:read`）；目标校验/委派 `api/src/l05_service/address_probe.py:20-48`；URL 规则 `api/src/l05_service/settings_schema.py:365-407`（只校验 http(s)+host/port/无凭据或查询，无地址段限制）；实际请求 `api/src/l03_adapters/agentgateway/adapter.py:663-724`（`httpx.Client(...follow_redirects=False, trust_env=False)`，GET，3 秒超时，不读 body 仅 JSON 判定，返回状态、Content-Type、是否 JSON、耗时）。
- **危险场景与触发：** 管理员给某人只读查看设置的 `settings:read`；该用户直接 POST 此端点，`key` 任选三项地址，`base_url` 填任意 `http(s)` URL，可含非公开 IP 字面量、localhost、内网域名或端口。适配器按 key 追加固定后缀：公开/内网为 `/v1/models`，管理为 `/api/runtime`。它可判断该地址是否可达、HTTP 状态码、是否返回 JSON、响应类型与耗时，实现内网主机/端口/服务指纹探测；若内网存在路径恰好匹配且 GET 有副作用的服务也可触发。此接口不跟随重定向且不回传响应体，因此不是任意读响应的 SSRF。同步路由每次最多阻塞工作线程约3秒，只读用户还可并发占线程（由代码推断，未做压力实测）。
- **实测证据（隔离临时库）：** 自定义用户权限严格为 `["settings:read"]`；本机脚本服务器绑定 `127.0.0.1` 随机端口，对任意 GET 返回 JSON 200。该用户 `POST /api/v1/settings/addresses/test` 传 `gateway_base_url=http://127.0.0.1:<port>/internal-probe`，响应 200、`ok=true`、`http_status=200`，脚本服务器记录到真实 `GET /internal-probe/v1/models`。未把它指向任何真实内网/云元数据地址。
- **保护为何未挡住：** “不写设置、不触发 apply、超时短、无重定向”只限制副作用，不限制“只读角色让服务器替其访问任意网络位置”。客户/分销商默认无 `settings:read`，所以不是匿名/默认客户漏洞；问题在于该权限名称与界面定位是只读。
- **修复方向：** 将主动出站探测纳入明确的高权测试能力，或至少要求 `settings:write` 且仅全权管理员；最安全是不接受请求体任意 URL，只允许探测已保存且通过受控管理员配置的连接地址（来源绑定）。若产品必须允许输入候选地址，由统一出站策略解析 DNS 全部地址并拒绝回环、私网、链路本地、组播、云元数据等（除非显式管理员 allowlist），对 DNS 重绑定固定已验证地址，限制并发/速率，并写审计。不要只禁 `127.0.0.1` 字面量。
- **验证办法：** 红测 `settings:read` 调该端点被 403（或私有/回环目标被出站策略拒绝且实际无连接）；解析到私网的域名与重绑定同样拒绝；管理员对部署允许的网关地址探测仍 200；并发上限/审计可观察。

### F-06　新建 API key 允许极低熵长度与无界前缀；低熵指纹被 F-03 放大

- **严重度：次要；地基影响：中。证据：读码＋熵计算；未通过公网数据面做在线猜解。**
- **位置：** 请求模型 `api/src/l06_api/schemas.py:246-254`（`length` 仅 `ge=1, le=128`，任意整数；`prefix` 无最大长度/字符限制）；生成与长度分级 `api/src/l05_service/client_keys.py:28-32,61-65`；落库 `client_keys.py:100-137`；hash `client_keys.py:51-53`；mask `client_keys.py:56-58`。前端正常签发 `web/src/components/keys/issue-key-dialog.tsx:61-66` 不传 length，因此默认走 64。
- **危险场景与影响：** API 允许调用者主动传 `length=1`。当长度在 `CANONICAL_LENGTHS=(1,2,4,8,16,32,64)` 时字符集是 39 个（26 大写+10 数字+`. _ -`），1 字符只有 39 种可能、约 5.3 bit；2/4/8/16 分别约 10.6/21.1/42.3/84.6 bit（8 位已低于离线可接受线，16 位也低于常见128位新凭据基线）。不在该元组的长度用 65 字符混合大小写集，例如 length=3 约 18 bit，仍然极弱。前缀默认 `sk-` 且可为空，攻击者可离线枚举。F-03 又会让有 `config:read` 的角色拿到无盐 `sha256:<hex>`，对 1–8 位密钥可秒级到可承受成本离线还原，再作为 Bearer 调用数据面消费受害者预付余额；即便没有 hash 泄露，仅在线猜 39 种也可能成功，是否受数据面限流不在本次验证范围。默认 UI 签发的 64 位约338 bit，不受影响；风险真实存在于公开 API 契约和可能选择“短密钥便于联调”的集成方。另 `prefix` 可接近2MB请求体上限并原样存库/出现在列表 `mask`，最多50把，可造成存储和列表响应放大；这是输入约束缺失的伴随问题，未做体积压测。
- **实测/计算证据：** 只读导入常量并计算：字符集长度 39，允许档位 `(1,2,4,8,16,32,64)`；输出位数见上。路由直接把 `payload.length/prefix` 传给 `issue_client_key`（`routers_apikeys.py:937-943`），后者不限制最小值/前缀长度。未断言数据面已实际接受猜中密钥，也未在共享实例尝试。
- **已有保护复核：** 数据库只存 hash 与 AES-GCM 明文副本、列表只显掩码（但掩码含完整 prefix）；默认64很强；这些不修正调用方显式请求的1位密钥。
- **修复方向：** 新建/重置只允许足够熵的长度，建议最低32字符（>=128 bit），直接拒绝小于32而不是继续扩大“canonical/legacy”档位；若必须兼容旧历史密钥只保留验证/允许轮换，不保留新签弱密钥。`prefix` 限短（如最多16/32字符）、限可打印安全字符且不含空白/控制符，并限制总明文长度。现有弱密钥可标记并提示/强制过期轮换；配置 diff 按 F-03 去除原始 hash。
- **验证办法：** 红测 `POST /users/self/api-keys` 或管理员代签携带 `length=1/8/16` 均422；默认不传仍64；下界熵>=128 bit；超长/非法prefix 422；已有弱密钥的验证兼容不回退；列表/DB体积有界。

### F-07　条件性主要风险：`policies:write` 的 stdio MCP 可直接写任意 `cmd/args/env`，需确认基座是否实际执行

- **严重度：主要（仅当基座运行期确实启动 stdio 命令时）；地基影响：高（条件成立时）。证据：配置链路读码；基座命令执行行为为推测，未取得隔离运行期实证。**
- **位置：** 权限标签 `api/src/l05_service/rbac.py:68-69`；输入模型 `api/src/l06_api/schemas.py:980-991`；文档转 IR `api/src/l05_service/policy_store.py:477-503`；形状校验只要求非空 cmd、不含 url/host/port/path `api/src/l02_domain/validation.py:468-482`；原样渲染 `api/src/l03_adapters/agentgateway/render.py:620-656`；保存即下发 `api/src/l06_api/routers_policies.py:508-537`；本仓库自己记录“MCP … validate 级校验，运行期未验证”见 `docs/DECISIONS.md:350`。
- **危险场景（推测链）：** 拥有自定义 `policies:write` 的“策略编辑”用户提交 `mcp.servers=[{transport:"stdio",cmd:"/bin/sh",args:["-c","...任意命令..."],env:{...}}]`；保存通过 dry-run validate（仓库单测也断言产物出现 `cmd: npx` 等）。若线上固定版本 agentgateway 的 stdio transport 按 MCP 规范在网关容器中直接 spawn 子进程，命令即以 gateway 运行身份执行。Compose 的 gateway 与 app 使用同一镜像、共享 `appdata:/data`（`docker-compose.yml:81-104`）；网关为工作必须读取的明文上游密钥文件在共享卷 `keys/<ref>.key`（`api/src/l03_adapters/agentgateway/render.py:336-360`；`api/src/l05_service/rendering.py:173,354`），因此该角色可绕开上游密钥不回显/权限分开的模型读取全部供应商密钥，并可篡改网关共享配置/日志。若网关运行期不支持或不会启动 stdio，则仅保留“把任意 env 明文交给只读角色/渲染产物”的 F-03 风险，本条 RCE 不成立。
- **隔离验证到的边界：** 使用仓库已有本地 `.tmp-preview/agentgateway.exe --version`（release x86_64-pc-windows-msvc）在临时目录加载由正式 renderer 生成、含一次性 `cmd.exe /d /c echo ...` 的配置，`--validate-only` 返回 “Configuration is valid!”。启动网关进程本身未观察到标记文件（stdio 可能按会话按需启动）；尝试向隔离 MCP 端口做 initialize 的探测进程未能取得可读结果并被终止/清理，**没有证明命令执行**。未启动 WSL/Docker 二进制、未触共享网关。因此 F-07 只能列条件性主要风险，不能作为已实测漏洞计数。
- **待拍板与建议：** 若产品只信任全权管理员维护 MCP，应在权限矩阵把 `policies:write` 乃至必要的高权治理写明确标成可执行代码/接触密钥的角色，并只授全权可信管理员；若确实要委派给策略编辑者，后端应暂时禁用控制台提交 stdio target，或只允许固定受控命令白名单并运行在无密钥卷/无平台凭据的无特权沙箱，审计每次变更。SSE/host 目标也应评估内网 SSRF/工具滥用，不在本次实证范围。
- **验证办法：** 在隔离 Linux 容器/临时网关（不是共享 pre）用固定版本执行上述合法最小配置，发 MCP initialize/tool 请求并观察是否创建标记/子进程，确认后在 API 层加拒绝或权限红测；同时验证禁用 stdio 后 sse 既有路径不回归。

## 四、结构结论（代价与方向）

1. **权限表把一个能力拆成 read/write 字段，却没标注它是否会接触秘密或执行。** 代价已经在 F-01/F-02 出现：管理员按最小权限原则授出的角色，实际等价于可读取平台不回显的密钥。不能仅靠加审计日志弥补；需要在后端把来源绑定、目的源和凭据保管做成结构约束，并拆出 `credentials:write`/连接地址写等敏感权限。
2. **渲染路径与展示路径共享同一份明文产物。** 目前内部运行需要和外部可见性没有类型边界，所以每个新集成凭据都可能被“版本对比”这个无害读功能泄露。方向是引入明确的秘密引用/掩码投影，任何读 API 都只能拿到 secret metadata，而不依赖逐字段记着脱敏。
3. **匿名认证入口缺少统一滥用控制平面。** 口令登录的三层预算不能保护协议端点；把 OIDC 登录状态改为可验证无状态或先限流后落库，比以后逐个补端点更可靠。

## 五、覆盖范围、复核与残余线索

### 5.1 有发现的区域

- 认证/匿名 OIDC 引导：F-04。
- RBAC 自定义高权写与密钥外送/执行边界：F-01、F-02、F-07。
- 配置版本/策略/设置只读接口的信息泄露：F-03、F-05。
- 客户端 API key 签发策略：F-06。

### 5.2 查过未发现新的可报缺陷（有防护或只属已知债务）

- **口令与会话基础：** scrypt+随机盐、旧密码验证、DB 会话只存 token 哈希、绝对过期/吊销、禁用/删除账号拒绝解析、单活会话、同会话改密保留当前；未发现匿名伪造 cookie、默认角色直接绕过当前权限的路径。登录三层预算在密码校验前预留，未发现无需有效口令即可清掉全局/来源预算的路径。已知默认弱环境密钥/Compose占位凭据/HTTP secure cookie 属已有记录，未当作新发现重复。
- **OIDC 协议核心：** state 浏览器 cookie 常量时间比对、一次性原子消费、过期校验、PKCE S256、Discovery issuer 校验、验签拒绝 none/对称算法、nonce/iss/aud/exp 等在上游记录已有验收且本次读码未见新绕过；Host 推导回调的残余风险已知，不重报。未把管理员填写的 OIDC issuer 私网可达性另列：它需 `settings:write`，与 F-02 同属高权信任锚，但值得在 G-01 收口时一并做 URL allowlist/解析校验。
- **用户/余额/角色核心：** 内置 admin 不可改权限/删、角色删除检查成员、非全局用户只能授予 customer、改密目标限制严格下级、用户/账本/日志删除吊销等有对应守卫；`billing:credit` 在单条充值/调账、带余额建号、批量充值入口均有校验。幂等键按 actor、24h、与业务同事务提交，未见普通客户可跨用户重放或重复入账的直接路径。没有把 PostgreSQL 高并发实跑纳入，因此只标读码。
- **租户数据面：** 日志列表/详情/正文、报表、花费、密钥列表/reveal 有 subtree/own 条件，MoneyVisibility 对 `_micro`/cost/spend/charge/margin 等字段及报表缓存权限做了实质处理；未发现在已审路径中默认客户能直接读取他人日志、余额或成本。未做穷尽所有查询组合的差分模糊测试。
- **输入注入与路径：** 聚合报表动态列/占比表达式来自白名单映射，时间/币种/范围参数绑定；FTS 关键词作为 bind 参数并转义双引号，未见把请求字符串直接拼 SQL。子进程 `binary_validate.run_validate` 用固定 argv 列表且 cwd/name 来自内部路径，无 shell=True；未见上传/解压/用户可控文件名任意读文件路由。`playground` 的 URL 来自设置而非用户模型名，注入面见 F-02。价格导入是 JSON 金额写权限校验，无文件路径执行；未把纯风格问题列入。
- **静态密钥与日志：** OIDC/上游/客户端密钥按域加密、OIDC secret 不回显、上游/API key 列表掩码、usage error body 有脱敏/截断。未发现这些存储加密本身的新绕过；发现的是合法业务代办外发和配置只读投影泄露。审计日志本次读到的写入多为动作/计数/边界字段，未发现新增明文上游密钥落审计。
- **无持仓/订单类越权：** 本项目没有独立交易撮合/提现接口，“资金”体现为预付余额、账本、授信与报表；按此实际模型审查。

### 5.3 未查 / 验证边界

- 未审前端渲染/XSS/CSRF 浏览器实跑、网关 Go/Rust 内部实现、真实 IdP/供应商行为、外部 DNS/云元数据响应；未对公网暴露面、TLS/反向代理/防火墙是否另有限流作结论。
- 未运行完整 pytest/verify 门禁、PostgreSQL 并发/负载压测或迁移升级实测；主体为读码+4组隔离 HTTP 复现（F-01/F-02/F-03/F-04/F-05，其中 F-04 的 Discovery 以假函数替代真实网络）和纯函数熵计算。F-07 仅验证配置合法，不声称基座执行实证。
- 未触碰或核验 pre/共享库的实际角色、历史 revision、`gateway_internal_url` 值、MCP env 或 trace token；因此不能判断生产是否已发生泄露，只能给条件和轮换建议。

### 5.4 已评估但不升级为独立发现／留给产品拍板的线索

- **分销商对下级密钥的重置与 reveal 边界：** `reveal` 只允许全权或密钥属于自己（`routers_apikeys.py:1204-1242`），但具有 subtree scope 的分销商可对下级 key 调用 `rotate` 并拿到新明文（同文件1157-1196），也可 `issue` 代签和改下级密码。因内置 reseller 本就被设计为可代签/管理下级账号，这不是额外越权，不能夸大成跨分支窃取；但它说明“只允许揭示自己的密钥”只是复制旧明文的产品边界，并非托管隔离。若产品要承诺分销商不可取得下级可用凭据，需要把密钥托管权与账号管理权分开；否则在权限文案中诚实说明。
- **客户可读模型成员名：** `GET /api/v1/my/models` 的 `sources` 返回合成该公开模型的 upstream model 名称，前端参数面板在多个成员时展示；接口所有登录用户可读。与“日志不能暴露实际应答上游”不同，它是配置元数据且代码/UI 有意展示；若真实上游模型名是保密供应关系，应由产品决定是否泛化为成员序号或供应商公开名，本次不按功能 bug 报。
- **`/auth/change-password` 校验旧密码不套共享节流：** `routers_auth.py:181-201` 只验旧密码；需已有有效会话，不能直接匿名爆破。默认生成的12位口令难以在线破解；作为会话窃取后的持久化加固点可考虑复用来源/用户预算，本次不足以列主要缺陷。
- **敏感 API 响应未显式 `Cache-Control: no-store`：** 仅 SPA静态层见该头；多数认证 JSON GET/POST 没有。浏览器通常不缓存带凭据 XHR，但共享代理若误配置可能保留；可统一加响应头作低成本加固，本次未实测缓存泄露，不单列 finding。
- **MCP stdio 运行期**已在 F-07 说明，不作已确认 RCE 计入结论统计。

## 六、给实施者与复核者

- 修复顺序按 G-01→F-01/F-02、G-02→F-03、G-03→F-04、F-05、F-06、最后按拍板结果处理 F-07。
- F-01/F-02 必须用“新角色只持相应普通写权限 + 本机捕获服务器”的安全红测证明外送被阻断，不能只测全权管理员成功返回；同时测合法管理员操作不回退。
- F-03 必须测真实渲染结果经过持久化与 API 输出，而非只测响应 DTO 类型或手工 mock 字符串；确认内部 apply/rollback 仍使用真实秘密。
- F-04 必须验证超预算不新增行、不新增 IdP 请求，且不为变绿放宽 state/nonce/PKCE。
- 所有修复须补先红后绿与单点变异证据（项目已有硬要求）；本报告只读，未改任何测试或实现，以上完成判据待实施阶段验证。
