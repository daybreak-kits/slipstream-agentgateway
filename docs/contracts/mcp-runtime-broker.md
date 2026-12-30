# 受管 MCP 真实运行时、隔离 Broker 与调用入口

本文记录 2026-12-30 落地的真实受管 MCP 路径，补充 [`mcp-runtime-port.md`](mcp-runtime-port.md) 中原先“只有端口与 fake”的阶段性说明。MCP 仍独立于模型数据面：不进入 `GatewayIR`、模型策略、`config_revisions` 或 agentgateway 渲染产物，不恢复旧 `/api/v1/mcp-servers`。

## 1. 交付边界

- **真实 stdio MCP**：每个已启用服务由独立 Docker 容器运行，经 MCP JSON-RPC 完成 `initialize → notifications/initialized → tools/list → tools/call`。观测、工具定义指纹、结果与错误来自真实进程，不使用 `FakeMcpRuntime` 冒充生产。
- **只写秘密到目标**：平台仍仅在启用时从加密绑定解密当前服务密钥；经内部 broker 的 `ensure` 请求转成**该目标容器自己的环境变量**。broker 进程不在自身环境、磁盘、日志、回执、观察或结果中保存秘密。
- **真实工具调用**：`POST /mcp/v1/services/{service_id}` 接受真实 MCP 客户端同形的 HTTP JSON-RPC，`tools/list` 来自当前新鲜报告，`tools/call` 先实时授权并对已观察实例/代际/修订/指纹做原子栅栏，再由目标容器执行。
- **当前不是**：不是任意第三方镜像的强安全沙箱，不是远程 HTTPS/SSE 上游 MCP 的代理，不是完整 MCP Streamable HTTP/SSE 会话实现，没有 MCP 计费/硬额度/最终用户专用工具工作台。现有部署是 rootful runc，broker 持有 Docker socket 等价于高价值根权限组件；只应批准部署方审核并固定 digest 的可信镜像。

## 2. 组件与权限边界

| 组件 | 文件/入口 | 权限 |
|---|---|---|
| 平台 app | `api/src/l06_api/mcp_runtime_factory.py` 在 `SLIPSTREAM_MCP_RUNTIME_ADAPTER=broker` 时构造 `BrokerMcpRuntime` | 仅内部 HTTP 客户端；无 Docker CLI/socket；不直接启动进程 |
| 受限 broker | `api/src/l06_api/mcp_runtime_broker.py`，`uvicorn l06_api.mcp_runtime_broker:create_app --factory --host 0.0.0.0 --port 3710` | 唯一挂 `/var/run/docker.sock` 的进程；只暴露 catalog/ensure/recycle/observe/invoke，不接受请求指定镜像、命令、env、挂载或网络 |
| 真实引擎 | `api/src/l03_adapters/docker_mcp_runtime.py` | Docker SDK 7.x；lazy import；stdio Docker 多路复用帧；真实容器生命周期与脱敏；持久退役墓碑 |
| 内部客户端/编解码 | `api/src/l03_adapters/broker_mcp_runtime.py` | `httpx`，Bearer，严格响应类型/长度校验；缺 URL/弱 token 明确禁用，未知/失败不回退 fake/本机 |
| 消费入口 | `api/src/l05_service/mcp_consumer.py`、`api/src/l06_api/routers_mcp_consume.py`、`app.py` | 平台 FastAPI `/mcp/v1`，只认连接 API key Bearer；不经过 `/api` cookie 中间件 |
| 内置可信目标 | `api/src/mcp_builtin_server.py` | 纯标准库真实 stdio MCP；工具 `get_current_time`、`echo_message`；用于容器端到端验证和开箱可用，不是用户业务 MCP 的替代 |

broker 与 app 共用同一个高熵 `SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN`：app→broker 的 Bearer 鉴权，与现有内部实时授权查询凭据同一部署秘密。该值至少 32 个非空白可打印 ASCII；缺失/过弱时 broker 503、app 适配器 disabled。不得发往浏览器/目标容器。Compose 让 broker 只加入 `mcp_control`（internal）；app 同时接默认栈与该内部网络（预发另保留共享 `agent_net`），db/gateway 仍在默认栈。目标 MCP 容器由 broker 创建为 `--network none`，不加入任何栈网络。

## 3. 部署配置

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `SLIPSTREAM_MCP_RUNTIME_ADAPTER` | `unconfigured` | `broker`/`docker_broker` 选真实路径；`fake` 仅测试；未知退化为 unavailable |
| `SLIPSTREAM_MCP_RUNTIME_BROKER_URL` | 空 | Compose 启用示例 `http://mcp-runtime:3710` |
| `SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN` | 空 | 部署方生成高熵随机值；不作为仓库样例默认启用 |
| `SLIPSTREAM_MCP_RUNTIME_BROKER_TIMEOUT_SECONDS`（app settings 对应项） | `345` | HTTP 读/写/池下限；高于清单允许的 300s 调用及 120s 启动预算，避免客户端先放弃而后端仍执行；显式更低值也被提升到该下限 |
| `SLIPSTREAM_MCP_RUNTIME_SOURCES_FILE`（broker） | `/data/mcp-sources.json` | 受信只读来源清单宿主路径映射到容器 `/data/mcp-sources.json:ro` |
| `SLIPSTREAM_MCP_RUNTIME_STATE_DIR`（broker） | `/data/mcp-runtime` | 独立卷上的原子墓碑文件，不含秘密 |
| `SLIPSTREAM_DOCKER_GID` | `1002` | broker 进程补充组，用于打开宿主 `root:docker 0660` socket；以宿主 `getent group docker` 为准 |
| `COMPOSE_PROFILES` | 空 | 设为 `mcp` 才启动 broker；默认三容器配置不受影响 |

Compose 新建独立 `mcp-runtime` service（profile `mcp`）：同一本地镜像、非 root UID 10001、只读根文件、仅 `/tmp` noexec/nosuid/nodev tmpfs、`cap_drop: ALL`、`no-new-privileges`、pids/memory/cpu 上限、禁用继承自 app 的健康检查。它挂独立 `mcp_runtime_state:/data`、只读来源清单、以及**仅 broker** 的 Docker socket。app 不挂 socket，也不新增 Docker 相关依赖到运行时环境变量。镜像内已含 pip 构建期安装的 `docker>=7.1,<8`。

启用前先在 `.env` 写部署方随机 token 与 adapter/broker URL，准备实际 manifest；不要把 token 或目标秘密提交进 Git。示例：

```bash
# 先在终端运行 openssl rand -hex 32，把输出写入 .env（.env 不做命令替换）
COMPOSE_PROFILES=mcp
SLIPSTREAM_MCP_RUNTIME_ADAPTER=broker
SLIPSTREAM_MCP_RUNTIME_BROKER_URL=http://mcp-runtime:3710
SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN=<把 openssl rand -hex 32 的输出粘贴到这里>
SLIPSTREAM_MCP_SOURCES_FILE=./deploy/mcp-sources.json
SLIPSTREAM_DOCKER_GID=1002
docker compose up -d --build
```

## 4. 受信来源清单（只有部署方可写）

清单示例见 `deploy/mcp-sources.example.json`。实际 `image` 必须是本机已有且固定摘要的引用，broker **从不 pull**；`image` 的 `@sha256:<64hex>` 与镜像实际本地 ID/RepoDigest 必须一致。`source.digest` 是对外展示的来源摘要（通常取同一镜像 ID）；它不是秘密。`command` 是完整 argv，覆盖镜像入口；`env` 值只能是不含花括号的字面量、精确 `{param:key}` 或 `{secret:slot}`。API 只能选择已声明来源与版本、填 schema 验证后的非敏感 params 和声明的 secret slots，绝不能注入命令/env/挂载/镜像。

目标镜像需兼容非 root `limits.user`、只读根文件、仅 `/tmp` 可写、无网络、无宿主挂载和无持久状态。Node/Python 等依赖必须在构建镜像时锁定并烘焙；不要运行时 `npx`/`pip install` 拉任意包。`availability: unavailable` 的来源可出现在目录但不能启用。清单无效、缺失、镜像不在本地或 daemon 不可用一律 fail closed。

### 4.1 内置来源

部署方可用当前本地应用镜像 ID 生成一条 `source_id: slipstream-builtin`、`command: ["python", "-m", "mcp_builtin_server"]` 的清单，作为内置真实来源；仓库只带占位示例，不会自动生成/启用部署清单或自动登记服务。它只执行镜像内固定只读脚本，目标容器不会获得 app 的数据库连接、主密钥、service token、socket 或 `/data` 卷。升级应用镜像后需更新固定 digest 并重建/重新启用，旧目标不会自动漂移。

## 5. 隔离与脱敏契约

Docker 创建固定包含并自检：`network_mode=none`、`network_disabled=true`、`read_only=true`、`cap_drop=[ALL]`、`no-new-privileges:true`、非 root 数字 uid、`pids_limit`、`memory==memory_swap`、`nano_cpus`、`/tmp` noexec/nosuid/nodev 有界 tmpfs、`stdin_open/tty=false`、有界 json-file 日志、`use_config_proxy=false`。无 privileged、宿主目录、额外 capability、端口或设备；显式禁用应用镜像继承的 HTTP 健康检查（stdio 目标就绪只由真实 MCP 握手判定）。默认上限：64 pids、256MiB、0.5 CPU、16MiB tmpfs、1MiB×2 日志，可由受信清单收紧/调整。

启动后必须完成真实 MCP `initialize`、`notifications/initialized`、`tools/list` 才能 READY；只有 container running 不够。观察每次现场 `tools/list` 并产生新鲜时间戳/指纹。工具描述、schema、reason、结果文本/结构化内容与错误在 broker 输出前按当前目标秘密清洗；短于 4 字符秘密的命中会整段隐藏；原始 stderr/stdout 超限、依赖异常和容器 env 不返回。结果只保留 `isError/content/structuredContent` 并限制条目、大小、深度、节点数。工具名同样属于输出；名称包含当前目标秘密时整次观察失败关闭，不回传改名变体。单元测试含故意回显秘密/原始异常的对抗夹具；真实联调核验了目标容器 env 收到声明值，而 app 响应/日志/审计不含秘密、参数或返回正文。

## 6. 代际栅栏与清理

- `ensure_instance` 原子退役检查：已退役或当前由其他 ownership token 持有的实例拒绝 `accepted=false, action=fenced`，不创建容器、不向目标交付秘密；同代际同配置幂等返回 `unchanged`；不同配置更新。容器标签含 service/token/generation/instance。
- 退役墓碑原子写入独立卷；`recycle_instance` 带 token（及有引用时的 expected instance ID）只杀/删匹配代际；返回前确认 Docker 已无该实例。准备阶段握手失败会尝试清理；若 Docker 未能确认清理，回执明确报“未能确认清理”并保留 FAILED 引用供同代际回收，不谎称成功。stdio 写入与读取共用请求截止时间（非阻塞写+就绪等待），目标不读 stdin 时也会超时释放锁并走清理。已退役 token 重放返回新鲜时间、同一 reclaimed id、`already_reclaimed=true`，不碰更新代际；仅栅栏无实例也持久记录，迟到 ensure 拒绝。
- 真实 `invoke_tool` 在同一服务锁内核对期望代际、instance、配置修订、工具定义指纹、工具仍在当前列表且容器 running；任一不符拒绝，绝不改投另一实例或重新连接。工具超时/协议失败会通用化并终止/清理目标，不返回原异常或秘密。
- **重启语义**：墓碑可从独立卷恢复；既有目标容器可按标签识别，但新 broker 进程没有内存中的 stdio MCP 会话，因此 `observe` 返回 `offline/ready=false`，消费拒绝（fail closed），不会假装恢复就绪或偷偷重建/重注入。运维应先通过生命周期停用/清理该服务，再重新启用（或显式同代际 ensure 重建）；不要在仍有目标容器运行时直接删卷或只关 broker。
- **回滚**：不能只把 adapter 改回 `unconfigured` 或停止 broker，持密目标容器可能继续存活。必须先在管理面停用并确认清理，或对带 `slipstream.mcp=managed` 标签的容器显式清理，再停止/回滚 broker/app；禁止裸 `docker rm` 宽泛匹配共享栈。

## 7. 受认证的 MCP 调用入口

`GET /mcp/v1/services`：仅一个 `Authorization: Bearer sk-...`。用现有 `hash_client_key` 查当前 `ApiKeyORM`，仅 active 且 owner 活跃并满足 `suspension.is_key_entitled`（现有余额准入线）；随后复用当前 `mcp:use`/角色/受众/服务/来源/新鲜 ready 报告。返回该 key owner 可使用服务与工具的最小投影。禁止 cookie、运行时 token、身份伪造头或 query 选用户。

`POST /mcp/v1/services/{service_id}`：HTTP JSON-RPC 2.0（单次 JSON 响应，非 SSE；不靠 session 缓存授权）。支持 `initialize`（协商 2025-03-26/2024-11-05）、无 id 通知（202 无体）、`ping`、`tools/list`、`tools/call`。请求体受全局 2MiB 上限保护。工具参数必须是纯 JSON 对象；客户端不能指定用户、目标地址、镜像、命令、env、秘密或实例。

`tools/call` 的关键路径：每次请求重新查 key/owner/余额 → 共享 evaluator 实时查角色 `mcp:use`、受限受众、enabled/无清理、来源与当前新鲜报告 → 从**同一次**评估取得私有 `McpInvocationFence(instance_id, config_revision, definition_fingerprint, runtime_generation)` → 检查真实 runtime 非 simulated、能力启用可用且实现调用端口 → 交给适配器原子重验/执行。API 失败、超时、异常、陈旧/未知报告、fake/unconfigured、无调用端口全部拒绝，无允许缓存。

状态语义：缺/坏/禁用/轮换/删除 key 或 owner 失效统一 HTTP 401 + `WWW-Authenticate: Bearer`；有效 key 但余额/权限/受众不允许、未知服务或工具统一通用 HTTP 403，不泄漏受限对象存在性；未就绪/无真实运行时/栅栏或适配器错误为通用 503（显式抛出的传输 `TimeoutError` 为504）；合法 JSON-RPC 协议错误按 -32700/-32600/-32601/-32602。正常工具 `isError:true` 保留为 HTTP200 JSON-RPC result，不当作授权失败。真实 Docker 适配器自行把目标超时/协议错误归一成通用 `isError` 结果。

成功后另记安全 `mcp_tool_invocation / invoke_tool` 审计：仅 `api_key_id/correlation_id/duration_ms/outcome/service_id/tool_name`；不写参数/结果/凭据/密文/实例/目标异常。若成功结果的结果审计无法提交则返回通用503，不谎报成功（外部工具副作用已发生时不能撤销，这是已知边界）。`authorize_use` 既有决策审计仍保留。

**计费边界**：MCP 当前无工具定价/计量/预占/扣费/硬额度；调用不扣余额、不伪造模型 `usage`。有效连接密钥仍需通过现有余额准入线，这只是准入，不是按次额度。模型密钥 `sk-` 同时作为 MCP Bearer，尚无独立 MCP 凭证受众字段。

## 8. 验证锚点

- 新单元/集成：`api/tests/unit/test_docker_mcp_runtime.py`、`test_mcp_consumer_unit.py`、`test_mcp_builtin_server.py`，`api/tests/integration/test_mcp_consumer.py`；既有全部 MCP 契约/权限/生命周期/撤权/审计回归。
- 独立真实 Docker 联调（不碰 pre 共享栈）：构建包含真实依赖的镜像，以只持 socket 的受限 broker 启动；真实 `ensure` 创建目标并 MCP 握手，`observe` 返回两工具与指纹，`tools/call` 得到上海当前时间和 Unicode 回显；查目标 flags/资源/network/user/env key，仅目标环境收到测试 canary；陈旧实例请求拒绝；`recycle` 删除后 Docker 无该容器，重放同 id，迟到旧 token ensure 被 fenced。
- 真实平台路径：隔离 app 容器 + 独立 SQLite + 该 broker；管理员登录看到 `runtime_id=docker-mcp-runtime, simulated=false` 和批准来源；经真实管理 API 创建草稿、只写绑定、启用得到 `enabled_ready`；真实连接 key 经 `/mcp/v1` 完成 initialize/tools/list/get_current_time/echo/isError/未知方法/未知工具403；停用后下一次请求立即403且目标容器消失；检查真实 DB 审计和应用日志不含绑定秘密、调用参数或结果正文。测试环境为验证连接密钥另直接资助了隔离账号并调用 issuance helper；真实网关未启动，管理 API 发 key 的网关下发502不作为 MCP 失败。
- 未验证/限制：未做 gVisor/Kata/rootless 隔离、恶意镜像逃逸、长期压力/并发竞态、真实外部用户 MCP 镜像、完整 Streamable HTTP SSE、付费计量与硬额度、重启后自动恢复旧会话、正式安全认证。未部署前 pre 仍是旧 release。
