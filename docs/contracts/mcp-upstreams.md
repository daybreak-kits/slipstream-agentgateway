# 管理员配置的 MCP 上游与唯一公开调用入口

本文是 2026-12-31 起驭流 MCP 上游接入的产品契约。旧「部署方固定来源清单 → 分配托管容器」页面不再是「配置 → MCP 服务」入口；底层受管 broker 代码和旧管理路由暂留作历史实现，但**不再提供公开消费路由，也不作为新配置流程**。

## 1. 客户端看到的接口

- `GET /v1/mcp`：最小服务目录。只返回当前已启用且对调用者可见服务的 `service_name`、`display_name`、`description`、`transport`、`tools`（工具名/说明）；不返回内部 `ups_…` ID、上游 URL、命令、环境变量、认证配置或凭据。
- `POST /v1/mcp/{service_name}`：唯一公开 MCP JSON-RPC 入口。`service_name` 是管理员配置的小写 URL 安全名称（如 `web-search`、`9rt-search`），不是内部 ID，也没有 `/services` 中间段。
- 旧 `/mcp/v1…`、`/v1/mcp/services…` 均为退役前缀：所有方法的请求返回 JSON 404，不回 SPA、不重定向、不兼容映射。
- MCP 由平台控制面 FastAPI 提供（默认端口 3700，已发布到宿主机的地址就是客户端接入地址），**不是**模型数据面 agentgateway 的 3600。新面板从当前浏览器 origin 生成并复制完整接入地址。
- 调用只接受连接 API key `Authorization: Bearer sk-…`，不接受管理台 Cookie。先验证 key 所属用户/所有者/active/余额等既有条件与 `mcp:use`，再实时检查服务 enabled 与角色受众。未知服务、停用服务和无权服务不向调用者暴露内部原因。
- JSON-RPC 支持 `initialize`、`notifications/initialized`（202）、`ping`、`tools/list`、`tools/call`。工具发现来自实时上游；只允许调用发现列表内的工具。业务工具失败在上游返回 `result.isError=true` 时保留协议 200 result；连接/授权/上游不可用则用通用 JSON-RPC error，不泄露上游地址或凭据。

## 2. 管理面与凭据

所有管理操作需要 `mcp:manage`：

| 方法 | 路径 | 行为 |
|---|---|---|
| GET / POST | `/api/v1/mcp/upstreams` | 列表 / 新建（保存后默认停用） |
| GET | `/api/v1/mcp/upstreams/options` | 可选角色 |
| GET / PATCH / DELETE | `/api/v1/mcp/upstreams/{id}?version=N` | 详情 / CAS 更新、启停 / 停用后带版本删除 |
| POST | `/api/v1/mcp/upstreams/{id}/test` | 真实握手并发现工具，记录最近测试结果 |

- 两种真实传输：**HTTP** 上游（公网 HTTPS Streamable HTTP，无认证 / Bearer / 自定义请求头）与 **stdio** 上游（当前镜像实际预装的 `python`/`python3` + 有序 argv + 环境变量，最多 32 项）。名称和传输创建后不可修改。
- 凭据只写不回读：HTTP 令牌/头值、stdio 环境变量值存入 AES-GCM `credentials_enc`（关联数据绑定行 ID）；API 只返回 `auth_type`/`header_name`/`configured_secret`/`env_names`。省略表示保持，显式 `clear_token` 或 `clear_env` 可清除替换；`env` 按变量名合并。审计与错误仅记实体/动作/工具名等元数据，不记秘密。
- 受众默认 `all_active_users`（仍需实时的 `mcp:use`），也可限定为管理员选择的角色键 `restricted_roles`。角色、权限、用户状态、停用均在调用时实时判断。
- 保存配置不启用。PATCH `enabled=true` 必须先真实完成上游握手与工具发现，成功才启用并保存工具；失败保留配置但保持 `enabled=false` 并写安全 `last_error`。停用立即阻断调用。`tools/list` 与调用前均实时向上游发现，持久化工具清单用于管理展示与目录。

## 3. 运行边界

- **远程 HTTP** 原生适配器支持 JSON 与 SSE 响应、session header、分页/数值边界、超时与响应体上限，拒绝重定向/代理环境注入、私网及非公网解析结果。它从 app 发起出站连接；管理员必须信任所填写的 HTTPS 上游。DNS 在请求前验证、未做连接 IP pinning，管理员受信面下仍存在理论 DNS rebinding 窗口。
- **本地 stdio** 不在 app 进程执行。Compose profile `mcp` 的 `mcp-runner` 是独立受限服务：非 root UID 10001、只读根文件、临时 `/tmp`、`cap_drop: ALL`、`no-new-privileges`、pids/memory/cpu 上限、无 access log、无 Docker socket、无数据库/主密钥/appdata 挂载；app 只通过内部网络 + 独立高熵服务 token 调用 runner。pre 中 runner 另接 `agent_net` 以访问现有 9Router，给 stdio 子进程提供外部网络；它不是严格多租户沙箱，rootful Docker 下运行的第三方包仍应按受信管理员安装的代码对待。
- runner 每个请求新建子进程，shell=False，受控最小环境，超时杀进程组；所有环境值加密传输。runner **默认对所有环境值做输出与元数据脱敏**，不依赖变量名碰巧像密钥；只有受信 app 明确声明为普通配置的已知名单（如模型组合名、内部基地址）可豁免。app 侧独立脱敏所有环境值和 HTTP 认证值（含 Bearer/Basic 的裸凭据部分）。
- 本切面不计量/不扣模型 token、不设每用户硬配额；仍受现有连接 API key 使用授权约束。MCP 协议成功、工具可发现、工具业务成功是不同事实，不合并成一个绿色就绪状态。

## 4. 本机 DSH 实际服务与 pre 实测（2026-12-31）

从实际 DSH profile 的 `mcp.servers` 读取配置，仅经管理员加密 API 导入 pre；未修改 DSH profile，密钥没有写入 git/文档/memory/日志。

| 平台服务名 | 传输与真实上游 | 已发现工具 | pre 实际结果 |
|---|---|---|---|
| `builtin-tools` | stdio `python -m mcp_builtin_server` | get_current_time, echo_message | 两者业务成功；替代并已停用清理旧托管内置容器 |
| `exa` | HTTP `https://mcp.exa.ai/mcp` 无认证 | web_search_exa, web_fetch_exa | 抓取 example.com 与网页搜索均返回有效内容；匿名搜索曾间歇被 Exa 限流，不能保证可用额度 |
| `zai-web-reader` | HTTP 智谱 web_reader MCP，Bearer | webReader | 成功读取 example.com 标题/正文 |
| `zai-read` | HTTP 智谱 zread MCP，Bearer | search_doc, read_file, get_repo_structure | 成功返回 octocat/Hello-World 仓库结构；它是代码/文档阅读，不冒充通用网页搜索 |
| `zai-search` | HTTP 智谱 web_search_prime MCP，Bearer | web_search_prime | 真实搜索返回有效规范结果。DSH 原配置禁用该服务，但平台用同一配置凭据确实调用成功 |
| `9rt-search` | stdio `python -m mcp_9rt_search` → 现有 9Router `/v1/search` | web_search | 经独立 runner 实际联网返回 provider=exa 的 2 条结果 |
| `minimax` | stdio 官方 `minimax-coding-plan-mcp` 包的 `mcp.run()`（DSH `uvx` 的 Linux 等价） | web_search, understand_image | 真实握手/工具发现成功；web_search 上游返回 Token Plan 用量上限 API Error 2056，被上游包作为普通文本（未置 isError）。**连接已通，业务受账号配额限制，不能标为搜索可用** |

DSH 中另有 `codegraph`（仓库图）与 Windows `playwright`（浏览器自动化），不属于网页搜索/读取服务，没有伪装成 Linux 上游；DSH 自身配置未改动。

## 5. 验证与已知边界

- 后端离线/真实子进程定向：HTTP 适配器、stdio runner、隔离客户端、registry 集成、审计分类、导入分层门禁合计通过；pre 使用真实 Docker、Postgres 迁移 0025 与真实出站服务，而不是 Fake。
- pre 最终镜像 `slipstream-agentgateway:local` = `sha256:d9d7ac8ac753bfd5f42f19e38e49bf259dc94291fb6d26b127936603fa275b7c`（运行提交 `95671f71`）；上一稳定回滚镜像 tag `slipstream-agentgateway:mcp-upstream-rollback-20261231` = `sha256:6df2ef0b7d517fb8a543f738bab48f553017b5b968081ff724345b81bc6cf61f`。旧预发备份位于 `/home/ubuntu/backups/mcp-upstreams-20261231-005803/`（含实际 compose/env/DB 备份，权限受控）。
- 独立真浏览器已验证管理员登录后七个服务卡片、真实「测试连接」、添加表单的 HTTP 与 stdio 切换、桌面/375px/深色渲染；未做完整键盘全流程、axe 自动扫描或全站 v4.3 合规宣称。两路独立只读安全审计后，已修复并发 CAS（更新/删除走数据库原子版本栅栏，失败 409）、前端核对 Promise 解锁、环境变量合并上限、`__proto__` 名称、错误字段程序关联、失效命令入口、后续分页工具调用、9Router 流式限长及脱敏覆盖；回归测试通过。仍保留：DNS pinning 理论窗口、Linux 仅杀同一进程组（主动 setsid 逃逸不受控）、HTTP 单请求超时非整次操作墙钟期限、rootful runner 非强多租户沙箱。MiniMax 配额与未做完整键盘/axe 属未验证边界。
