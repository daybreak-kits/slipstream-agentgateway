# Slipstream 驭流

模型接口网关的用户平台与管理台：统一管理上游模型、公开模型、路由与重试、价目与额度、审计，把配置渲染/下发给 `agentgateway`（pinned 1.8.0，基座网关）并同源托管管理台。

> 基座网关是 pinned 的 agentgateway 二进制，不可 fork（ADR-001）；本仓库只做用户平台：主数据、价目、路由与健康策略、配置渲染与下发、用量与账本、审计。

**状态**：v1 内部交付，持续迭代中。**许可**：Apache-2.0（见 `LICENSE`）。

## 界面预览

| 数据看板 | 使用日志与请求尝试链 |
|---|---|
| ![数据看板：请求量、词元、费用与延迟分位](docs/images/readme-dashboard.png) | ![使用日志：请求尝试链可展开查看每一轮状态与耗时](docs/images/readme-logs.png) |

| 上游渠道详情 | 模型管理 |
|---|---|
| ![上游渠道详情：连接地址、协议、密钥与模型](docs/images/readme-upstream.png) | ![模型管理：上游模型与公开模型的统一入口](docs/images/readme-models.png) |

| 价目管理 | 网关策略 |
|---|---|
| ![价目管理：成本价与售价的表格/JSON 双向编辑](docs/images/readme-pricing.png) | ![网关策略：全局开关、IP 规则与路由策略](docs/images/readme-policies.png) |


## 目录

- [核心能力](#核心能力)
- [界面预览](#界面预览)
- [快速开始](#快速开始)
- [Docker 部署](#docker-部署)
- [端口](#端口)
- [仓库结构](#仓库结构)
- [常用配置](#常用配置)
- [验证](#验证)
- [设计要点](#设计要点)
- [P0 实验结论](#p0-实验结论)
- [文档](#文档)
- [贡献](#贡献)
- [已知限制](#已知限制)

## 核心能力

- **三层寻址与直调名**：Upstream（上游，最多 20 把平权密钥；每把密钥展开为独立基座网关上游，ADR-026）→ UpstreamModel → PublicModel（公开模型）→ 有序 ModelTarget；每个上游模型还会自动生成 `<上游名>/<模型名>` 的直调公开模型，客户不必先手建公开模型即可调用。路由支持 `failover`（priority 低值先试）/ `weighted` / `conditional`（CEL）。
- **模型测试走基座网关（W9）**：在「模型管理」点测试时，用户平台用自动公开名和操作人自己的第一把有效连接密钥请求 agentgateway，由基座网关鉴权、路由并写用量日志；结果从日志回读，token 消耗可在使用日志看到，不再由管理面直连上游。
- **请求内重试与健康驱逐**（ADR-024，默认关，未配置 = 现行为）：route 级 retry 渲染为顶层 `policies[]`，挂到基座网关内部路由；`codes` 含 4xx 时必须成对配置健康表达式与 `consecutive_failures`，否则保存被 422 拒绝（E16/E17 的「4xx 三件套」）。
- **下发安全链**：文档 → GatewayIR → `validate_gateway_ir` → `adapter.validate` → `adapter.render` 的 dry-run，再用 pinned AG `--validate-only` 预校验候选配置，全部通过才原子替换；任一步失败返回 422，不落盘、不静默丢弃。
- **计费与额度**：上游成本 / 下游收费双账本、两条价目与汇率快照；预付余额由用户平台账本权威，基座网关 localRateLimit 只做单实例快速拦截（ADR-007/011）。
- **密钥与权限**：控制台 `sk-` 密钥加密落库、仅以 sha256 keyHash 下发基座网关；DB 会话 cookie + RBAC（41 个权限键、三角色 + 自建角色、字段级金额裁剪；MCP 管理 `mcp:manage` 与默认使用 `mcp:use` 分离；旧裸 MCP 入口已退场，ticket 03/04 起管理员可在独立「MCP 服务」页查看受控运行时已批准来源并登记默认停用的服务草稿，还可为模板声明的槽位设置、替换或撤销只写加密秘密绑定（仅回传脱敏版本标识，无明文回显/解密接口）；ticket 05 起可在同一页显式启用、停用、重试清理与删除，就绪徽章、工具、指纹与观察时间只来自当前新鲜运行时报告，清理未确认保持“已停用，待清理”。ticket 06 起默认开放 `mcp:use` 消费侧目录 `GET /api/v1/mcp/catalog`（仅活跃且当前持 `mcp:use` 的账号可见已启用、来源有效、实时新鲜就绪的服务与当前工具纯文本，不返回参数/秘密/内部管理态）与仅受控运行时服务凭据可调用的实时授权查询 `POST /api/v1/mcp/runtime/use-authorizations`（每次读当前账号/角色权限/服务/来源/新鲜观察，失败关闭、无允许缓存、决策写审计）；ticket 07 起管理员可在同一 `/mcp-services` 页为每个服务查看当前实际受众并保存默认开放或受限角色/用户并集允许清单（默认明确含内置客户/分销商/管理员且仍须活跃与 `mcp:use`；受限空清单无人获准、未知模式失败关闭），受众保存只推进管理版本并立即对下一次目录/实时授权生效，不重启运行时或不重新注入秘密；默认运行时仍未配置或显式纯内存假运行时，不交付真实运行时、工具调用转发或最终用户调用页面，不新增普通用户页面。
- **管理台**：Vite + React 19 + TypeScript strict；生产构建 `web/dist` 由用户平台 3700 同源托管，开发期用 5173。管理台能力（W5 至 W9）：日志请求尝试链（模型列两行 +「N 次尝试」popover）、分流图隐藏阶段（后端投影）、公开模型单页（单 PATCH 整页保存 + 成员 chip）、上游模型 100vh 抽屉与模型测试（走基座网关、日志回读）/逐把密钥测试、冷却单次/周期互斥（409，ADR-027）、表格操作列 sticky/头身对齐、语义色五档 + 字段级脏标记 + 统一 toast、看板 8 KPI 卡。

## 快速开始

**前提**：Python 3.11+（验证环境 3.13）、Node.js 20.19+ / 22+、Git。仓库不签入任何密钥；演示用 `sk-` 密钥由 seed 生成，只在 seed 输出里出现一次。

建议使用独立虚拟环境，避免「依赖装在系统 Python、终端里却是另一个解释器」。

### 1）装后端依赖

**方式一（推荐，仓库自带 `.venv` 即 uv 创建）：**

```bash
cd api
uv pip install -e . --python .venv/Scripts/python.exe   # macOS/Linux: --python .venv/bin/python
```

> ⚠️ uv 创建的 venv **不含 pip**：在里面跑 `python -m pip` 会报 `No module named pip`，系统全局 `pip install` 也**不会**装进 venv。venv 内装依赖一律用 `uv pip install ... --python .venv 里的 python`。

**方式二（标准 venv，无 uv 时）：**

```bash
cd api
python -m venv .venv

# Windows PowerShell
.venv\Scripts\Activate.ps1

# macOS / Linux
source .venv/bin/activate

python -m pip install -e .
```

`pip install -e .` 会以 editable 方式把 `l06_api` 等包装进当前解释器，后续命令不再需要 `PYTHONPATH`。若同一终端里出现 `No module named uvicorn`，先确认 `python -c "import sys; print(sys.executable)"` 与安装依赖时的解释器是同一个。Windows 下时区数据（`tzdata` 包）已随依赖自动安装，缺它启动会报 `ZoneInfoNotFoundError: Asia/Shanghai`。

### 2）造演示数据

```bash
python scripts/seed_demo.py
```

默认 **DROP 重建**（会清空当前数据库，先停掉占用数据库的 API 进程）；成功输出包含：

```text
写入: 上游 4（上游密钥 6，其中 open-bigmodel-cn 一个上游 3 把等权密钥）/ 上游模型 16 / 公开模型 24（16 个自动直调 + 8 个手建）/ 目标 32 / 用户 6 / 用量事件 252（其中未定价 3）/ 计费流水 245 / 审计 64
登录账号: admin / admin（可用 SLIPSTREAM_DEMO_ADMIN_PASSWORD 覆盖）← 首次登录后请立即修改
演示账号另有 lisi（代理用户）/ wangwu（普通用户）；管理员引导账号可用 SLIPSTREAM_ADMIN_USERNAME / SLIPSTREAM_ADMIN_PASSWORD 覆盖（系统环境 > .env > 默认，ADR-019）
```

重建库：数据层现由 Alembic 接管（基线 17 张表，见 [docs/DATA-MODEL.md](docs/DATA-MODEL.md)）。本项目不提供从旧表结构升级的脚本；旧库请直接删除数据库文件（默认 `api/.data_store/slipstream.db`）后重新运行 `python scripts/seed_demo.py`。服务启动会自动执行 `alembic upgrade head`，备份/迁移数据请自行导出重建。

### 3）起用户平台（3700）

```bash
python -m uvicorn server:create_app --factory --host 127.0.0.1 --port 3700 --no-server-header
```

> 用组合根 `server:create_app`，不要用 `l06_api.app:create_app`：后者只建 API，不启动用量回流/对账等后台任务、遥测接收端和配置目录单进程锁。

成功判据：另开终端访问 `http://127.0.0.1:3700/api/v1/health`，返回 `{"status":"ok"}`（存活探针只回这一个状态；适配器名、IR 版本与基座网关端口在登录后的 `GET /api/v1/gateway/runtime` 里）。

### 4）起管理台

开发模式（5173，热更新）：

```bash
cd ../web
npm install
npm run dev
```

浏览器打开 `http://localhost:5173`。管理台与 API 都用 `localhost`（不要与 `127.0.0.1` 混用，否则 SameSite=Lax cookie 不随请求发送）。

生产模式：`npm run build` 后由用户平台 3700 同源托管，无需再起 5173。

### 5）登录并改密码

用 seed 演示账号 `admin / admin`（未跑 seed、由引导创建时默认为 `admin / admin`，可用 `SLIPSTREAM_ADMIN_USERNAME` / `SLIPSTREAM_ADMIN_PASSWORD` 覆盖）登录。改密统一在「用户管理」：点自己那一行的「改密」，输入旧密码 + 新密码 + 确认；只有 `users:update` 权限的用户才能设置严格下级的新密码（不需要旧密码）。顶部用户菜单的「修改密码」会直接打开自己的改密弹窗。

### 6）首装清单：从空库到第一条请求

空库第一次登录，左侧「快速上手」按真实状态列一张清单：每一步显示「未完成 / 已完成」与完成判据，按钮直接去对应页面；充值与「试一次」在这一页用现有对话框打开，不另做表单。管理员看到四步（接入一个上游、给自己充值、创建连接密钥、发第一条请求），客户按自己的状态算，余额不足时提示联系管理员充值。全新安装走完是 **8 次点击、3 个页面**：

1. **接入一个上游**（3 次点击）：清单「去接入」进上游渠道新建页，填基础地址、协议与上游密钥后保存。保存成功会自动拉取模型并弹出导入框，默认勾选还没导入的模型，确认导入即完成；拉取失败或没有权限时，框里写明原因与下一步。
2. **给自己充值**（2 次点击）：清单「去充值」在本页打开充值框，填金额确认；余额高于 0.01 USD 即完成。
3. **创建连接密钥**（2 次点击）：清单「去创建」进密钥管理页签发。签发成功的弹窗用这把密钥与第一个可用的公开模型名填好 curl 与 Python 示例，各带复制按钮，旁边有「试一次」。没有可用的公开模型时，弹窗说明原因并给出去处（模型管理 · 公开模型）。
4. **发第一条请求**（1 次点击）：在签发成功弹窗点「试一次」，或用任意 HTTP 客户端跑复制出的示例；基座网关回写用量后清单这一步自动完成。

还在用默认口令（引导创建的 `admin / admin`）时，快速上手页顶部会有一行安全提醒，改完口令自动消失。它不属于清单的一步，也不强制。

### 基座网关（可选）

用户平台只渲染配置，不启动 agentgateway。只有需要真实客户端流量（默认端口 3600）时才单独运行 pinned AG。

生成配置时，https 上游会带上 `tls.root: ca/certifi-ca.pem`；apply 会把 certifi 根证书写到配置目录的 `ca/` 下。这是 AG 自己的 TLS 配置，不依赖 `SSL_CERT_FILE` 或进程环境。用仓库脚本启动：

```powershell
powershell -ExecutionPolicy Bypass -File api/scripts/start-data-plane.ps1
```

```bash
api/scripts/start-data-plane.sh
```

配置由管理台「保存并下发」写出；脚本会以配置目录为 cwd 启动（配置里的相对路径按配置文件所在目录解析）。只调用户平台/管理台时可跳过。

### 环境排错

- `No module named uvicorn`：当前终端激活的解释器没装本项目依赖。用独立 venv 重装（见步骤 1），或统一改用装过依赖的那个 Python。
- venv 里 `python -m pip` 报 `No module named pip`：这个 venv 是 uv 创建的（天然无 pip），改用 `uv pip install -e . --python .venv 里的 python`，不要用全局 pip（会装进系统 Python）。
- 启动报 `ZoneInfoNotFoundError: Asia/Shanghai`：Windows 精简环境缺时区数据包，`uv pip install tzdata`（或重跑依赖安装，pyproject 已声明）。
- PowerShell 里 `PYTHONPATH=src python ...` 报「无法识别」：这是 bash 写法，PowerShell 应为 `$env:PYTHONPATH="src"`；editable 安装后一般不需要 PYTHONPATH。
- 端口被占用：换 `--port`，并注意别与其它 agentgateway/用户平台实例共用数据目录。

## Docker 部署

仓库自带 `Dockerfile` 和 `docker-compose.yml`，一条命令起三个容器：`app`（用户平台）、`db`（PostgreSQL 16）、`gateway`（基座网关 agentgateway 1.8.0）。

```bash
cp .env.docker.example .env
# 本地体验可保持默认 admin/admin；上线前必须改 POSTGRES_PASSWORD、SLIPSTREAM_ADMIN_PASSWORD、
# SLIPSTREAM_AG_TRACE_TOKEN 和 SLIPSTREAM_SECRET_KEY（默认占位值等同公开）
docker compose up -d --build
```

Python 依赖构建默认使用腾讯 PyPI 镜像。需要换成其他源时，在运行 Compose 的环境或 `.env` 中设置 `PIP_INDEX_URL` 即可整体覆盖；Dockerfile 不再探测官方源或自行回退。

受管 MCP 真实运行时是可选项，默认仍保持 `unconfigured`：Compose 提供独立受限 `mcp-runtime` broker（profile `mcp`），app 只经内部网络调用它，只有 broker 挂 Docker socket。部署方需提供固定镜像摘要的受信来源清单和高熵服务 token；启用后可在「配置 → MCP 服务」登记/绑定/启用来源工具，并用连接 API key 调用 `GET /mcp/v1/services` 与 `POST /mcp/v1/services/{service_id}`（HTTP JSON-RPC 2.0）。部署方可在实际受信清单中用当前本地镜像声明内置真实来源 `slipstream-builtin`（当前时间/文本回显），仓库示例只是占位；自己的 stdio MCP 需先构建/固定为非 root、只读、无网可运行的镜像。完整配置、隔离与未计量边界见 [docs/contracts/mcp-runtime-broker.md](docs/contracts/mcp-runtime-broker.md)。

打开 `http://localhost:3700`，默认登录 **admin / admin**。默认 `SLIPSTREAM_SEED_DEMO=0`：空库只初始化管理员账号，不写演示数据。需要演示数据时，应在**首次启动前**把 `.env` 中的值改为 `1`；已经在运行且库里已有管理员后，再改成 `1` 重启不会补种（entrypoint 只在空库时执行）。已有库要重建演示数据可执行 `docker compose exec app python scripts/seed_demo.py`（会 DROP 重建，先备份），或 `docker compose down -v` 后重新启动。WSL2 下从 Windows 浏览器访问用 `localhost`，不要用 `127.0.0.1`。

空库首次登录后没有上游和公开模型：按「快速上手」的清单创建上游渠道（保存后自动拉取模型并弹出导入框）、再建公开模型并保存下发，基座网关才开始监听 3600。完整说明见 [docs/DEPLOY-DOCKER.md](docs/DEPLOY-DOCKER.md)。

### 只从本机访问，对外走反向代理

`docker-compose.yml` 默认只把用户平台的 3700 发布到宿主回环（`${SLIPSTREAM_BIND_ADDR:-127.0.0.1}:${SLIPSTREAM_PORT:-3700}:3700`），其它机器直接访问不到。`gateway` 的 3600 照旧发布到所有网卡，因为客户端要打它。

远程访问管理台时，让反向代理终结 TLS，再转发到 3700。代理在宿主机上（host 网络）时用 `127.0.0.1:3700`；代理在**另一个 Docker 网络或 WSL 发行版**里时，宿主的回环地址在代理容器里不可达，需要把 `.env` 的 `SLIPSTREAM_BIND_ADDR` 设为 `0.0.0.0`（或宿主网关地址，如 `172.17.0.1`），并限制宿主防火墙，只允许代理所在网段访问 3700。nginx 最小示例（证书路径换成自己的）：

```nginx
server {
    listen 80;
    server_name slipstream.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    server_name slipstream.example.com;

    ssl_certificate     /etc/letsencrypt/live/slipstream.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/slipstream.example.com/privkey.pem;

    client_max_body_size 8m;      # 价目导入上限 8 MB，其余接口 2 MB

    location / {
        proxy_pass http://127.0.0.1:3700;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;      # 模型试验是 SSE 流，不能被代理攒着
        proxy_read_timeout 3600s;
    }
}
```

Caddy 只要三行（自动申请证书，流式响应默认透传）：

```caddyfile
slipstream.example.com {
    # 代理在另一 Docker 网络时改成 host.docker.internal:3700
    reverse_proxy 127.0.0.1:3700
}
```

HTTPS 下在 `.env` 里设两项，compose 已把这两项传进容器，不用改 `docker-compose.yml`：

```bash
# .env
SLIPSTREAM_COOKIE_SECURE=1
```

再生成随机主密钥写进 `.env`（不要手填弱口令）：

```bash
echo "SLIPSTREAM_SECRET_KEY=$(openssl rand -hex 32)" >> .env
```

`SLIPSTREAM_SECRET_KEY` 是落库加密主密钥，默认值 `dev-only-change-me` 只适合本地演示。它要在空库首次启动前设好：一旦用它加过密就不能再换，换了解不开库里已有的密钥（启动会直接报错）。浏览器一律用代理的域名访问（管理台与接口必须同主机名，否则 SameSite=Lax 的会话 cookie 不会被带上）。

> 来源地址：uvicorn 只信任来自 `127.0.0.1` 的 `X-Forwarded-For`，经 Docker 端口发布进来的请求在容器里看到的是网桥地址，所以审计记录里的来源地址可能都一样；登录限流另有按用户名的全局计数兜底。

### 想直接暴露 3700

把 `.env` 的 `SLIPSTREAM_BIND_ADDR` 从 `127.0.0.1` 改成 `0.0.0.0`（默认已由 compose 读取，不需要改 YAML）：

```bash
# .env
SLIPSTREAM_BIND_ADDR=0.0.0.0
```

只建议在受信网络里这么做。跨网段访问要自己加 TLS（见上）并设 `SLIPSTREAM_COOKIE_SECURE=1`；否则会话 cookie 和登录口令都明文过网。

### 基座网关自带的三个监听

基座网关自己还会开三个监听，地址由环境变量给出；值是「地址:端口」或 `off`（关闭）：

| 变量 | 监听 | 原生默认 | Docker 默认（compose 已设） | 用途 |
|---|---|---|---|---|
| `SLIPSTREAM_AG_ADMIN_ADDR` | 管理接口 | `127.0.0.1:15000` | `0.0.0.0:15000`，不发布，只在容器网络内 | 基座网关自己的 `/api/runtime`；留给用户平台探测网关状态、确认下发是否生效 |
| `SLIPSTREAM_AG_STATS_ADDR` | 指标 | `127.0.0.1:15020` | `off` | Prometheus 指标 |
| `SLIPSTREAM_AG_READINESS_ADDR` | 就绪探针 | `127.0.0.1:15021` | `off` | 就绪探针 |

`docker-compose.yml` 不为这三个端口做发布，容器外连不到；容器之间用服务名互访（`app`、`gateway`）。管理接口本身没有鉴权，不要把它发布到宿主机。

要关掉或改地址：改 `.env` 里对应的三项，`docker compose up -d` 让 `app` 重新读环境变量，再在管理台保存并下发一次（或 `POST /api/v1/config/apply`）。三项会写进渲染出的配置（`adminAddr` / `statsAddr` / `readinessAddr`），基座网关加载新配置后生效；没换监听就 `docker compose restart gateway`。管理接口默认不关：用户平台要靠它确认下发是否生效，确定不需要时再设 `off`。

### 三类网关接入地址

管理台「运营设置 → 连接地址」里另有三项地址。它们是**拨号地址**，不是上面三个监听：

| 设置键 | 用途 | 留空时的回退 |
|---|---|---|
| `gateway_base_url` 网关公开接入地址 | 客户端打 `/v1` 的地址；只用于连接信息、连接密钥与快速上手，不参与平台内部请求 | 浏览器当前 host + 3600；服务端不猜 host，接口快照里的 `effective` 保持空串（来源 `browser`） |
| `gateway_internal_url` 网关内网接入地址 | 用户平台后端做模型测试、模型试验、上游模型测试时打的 `/v1` | 公开接入地址 → 部署参数 `SLIPSTREAM_DATA_PLANE_BASE_URL` → 本机适配器端口 |
| `gateway_admin_url` 网关管理接口地址 | 用户平台探活、下发确认时打的 `/api` | 部署参数 `SLIPSTREAM_AG_ADMIN_URL` → 具体可拨号的绑定地址 → 本机 `127.0.0.1:15000`；**永不回退公开接入地址** |

- **绑定地址不是设置项。** `SLIPSTREAM_AG_ADMIN_ADDR` 是部署事实：Docker 里网关监听 `0.0.0.0:15000`（只在容器网络内，不发布），平台拨的是 `http://gateway:15000`。`0.0.0.0` 只能监听，不能当拨号目标；绑定地址不会出现在设置页、客户接口或地址快照里。
- **地址不产生配置版本。** 保存三项地址只更新运营设置，不渲染配置、不触发下发；只有改上游/模型/策略等配置才会产生版本。地址保存只校验语法，不做 DNS/TLS/连通性预检。
- **URL 写法。** 必须是绝对 `http(s)` 地址、带主机名、端口 1 至 65535；拒绝账号密码、查询参数与锚点。只填基址（可带路径前缀），系统分别自动拼 `/v1` 或 `/api`，所以末尾不能是 `/v1`、`/api`，也不能是完整端点（如 `/v1/chat/completions`、`/api/runtime`）。
- 设置页会用 `GET /api/v1/settings/addresses` 显示每一项的当前值与来源（setting/public/browser/deployment/bind/local/disabled/unavailable）；该接口不返回绑定地址。
- 分离部署时，平台与网关不在同一容器/主机：把内网地址指到平台能拨通的网关地址，管理地址指到网关管理接口的实际拨号地址；Docker 默认的 `http://gateway:*` 只适用于 compose 内的服务名。

### 遥测地址与共享令牌

日志里的尝试链靠基座网关把 OTLP 推回用户平台，涉及三个变量：

| 变量 | 作用 | 原生默认 | Docker 默认 |
|---|---|---|---|
| `SLIPSTREAM_AG_TRACE_HOST` | 基座网关推送的目标地址（写网址或 `主机:端口` 都行） | `http://127.0.0.1:4318` | `http://app:4318` |
| `SLIPSTREAM_AG_TRACE_BIND` | 用户平台接收遥测的绑定地址 | `127.0.0.1` | `0.0.0.0` |
| `SLIPSTREAM_AG_TRACE_TOKEN` | 共享令牌，推送时带 `Authorization: Bearer <令牌>` | 空 | 占位值 `change-me-before-going-live`，必须改 |

- 两个部件在同一台机器上（原生部署）时回环地址就够了，令牌可以留空：空令牌只接受来自回环地址的推送。
- 分在两个容器里（自带 Docker 部署）时，`127.0.0.1` 是基座网关自己的容器，不是用户平台；所以 compose 把目标改成 `http://app:4318`，接收端绑 `0.0.0.0` 让别的容器连得进来。
- 接收端绑在非回环地址又没配令牌时，用户平台拒绝启动（否则局域网里谁都能伪造尝试记录）。
- 令牌必须换随机值：`openssl rand -hex 32`。默认占位值等同公开，能连到 4318 的人都能伪造推送。
- 改完令牌或 `SLIPSTREAM_AG_TRACE_HOST` 要重新下发：这两项渲染进基座网关的配置，不下发它还会用旧值推送（旧令牌会被接收端回 401）。`SLIPSTREAM_AG_TRACE_BIND` 与接收端口只影响接收端，重启 `app` 生效。
- 接收端口由适配器内部的 `SLIPSTREAM_AG_TRACE_PORT` 决定（默认 4318）；改端口时 `SLIPSTREAM_AG_TRACE_HOST` 要跟着改。接收端是用户平台进程里的独立监听，不经过 3700，compose 不发布它。

**单进程边界**：用户平台只支持单进程。`app` 就是单进程 uvicorn，不要加 `--workers`，也不要 `docker compose up --scale app=2`；第二个进程会被配置目录上的单进程锁拒绝启动（后台任务与遥测接收都不能重复跑）。

## 端口

| 端口 | 用途 | 说明 |
|---|---|---|
| 3600 | 基座网关客户端入口 | agentgateway，客户端只打这里；Docker 里发布到所有网卡（`AG_PORT`） |
| 3700 | 用户平台 HTTP（管理台 + 管理接口） | `/api/v1/*`；生产单端口部署，Docker 只发布到 `127.0.0.1` |
| 5173 | 管理台开发服务器 | 仅开发用，proxy 到 3700 |
| 15000 | 基座网关管理接口 | 原生默认 `127.0.0.1`；Docker 里 `0.0.0.0` 但只在容器网络内，不发布 |
| 15020 | 基座网关指标 | 原生默认 `127.0.0.1`；Docker 默认关闭（`off`） |
| 15021 | 基座网关就绪探针 | 原生默认 `127.0.0.1`；Docker 默认关闭（`off`） |
| 4318 | 遥测接收（OTLP/HTTP） | 用户平台进程内；原生默认 `127.0.0.1`；Docker 绑 `0.0.0.0`、不发布 |

> 若本机已有其它 agentgateway/用户平台实例，请勿复用其端口与数据目录（本仓库默认数据目录 `api/.data_store`，已 gitignore）。

## 仓库结构

```text
slipstream-agentgateway/
├── api/                         # 用户平台（Python 3.11+ / FastAPI / SQLAlchemy / SQLite）
│   ├── src/
│   │   ├── l01_core/            # 配置、错误、日志、时间
│   │   ├── l02_domain/          # 领域模型、GatewayIR、校验、改写规则编译
│   │   ├── l03_adapters/        # 基座网关适配层（SPI + agentgateway 驱动 + fake/mock 测试适配器）
│   │   ├── l04_repo/            # SQLite 仓储（ORM + repository）
│   │   ├── l05_service/         # 业务服务（价目、账本、下发、用量回流、策略）
│   │   ├── l06_api/             # FastAPI 路由与请求/响应模型
│   │   └── l07_jobs/            # 进程内定时任务（用量拉取、对账）
│   ├── scripts/                 # seed_demo / seed_baseline / start-data-plane / 契约生成 gen_ts.py
│   └── tests/                   # unit / contract / integration / real_gateway，以及后端门禁脚本（*_gate.py 等）
├── web/                         # 管理台（Vite + React 19 + TS strict + Tailwind + radix）
│   ├── scripts/                 # check-bundle / check-ui-foundation / routes-json、纯前端静态契约门禁
│   └── tests/                   # 浏览器验收、响应式矩阵、术语审计等跨端门禁（需 .venv / 浏览器）
├── docs/                        # 计划、ADR、术语、API 契约、实验与验收
├── verify.sh / verify.ps1       # 本地门禁一条命令（--fast / --full / --perf）
└── README.md
```

分层铁律：底层不 import 高层；服务层只依赖适配层 SPI，不 import 具体驱动。

## 常用配置

全部为 `SLIPSTREAM_*` 环境变量（pydantic-settings，默认值见 `api/src/l01_core/settings.py` 与 `docs/archive/PLAN.md` §3）。也可以写进仓库根目录或启动目录的 `.env`（模板见 `.env.example`）；优先级：系统环境变量 > `.env` > 默认值。

| 变量 | 默认 | 说明 |
|---|---|---|
| `SLIPSTREAM_DATABASE_URL` | `sqlite:///./.data_store/slipstream.db` | 用户平台 SQLite；相对路径按 API 进程 cwd 解析 |
| `SLIPSTREAM_CORS_ORIGINS` | 仅 `http://localhost:5173`、`http://127.0.0.1:5173` | 逗号分隔追加允许的前端来源；不能写 `*`（管理接口带 Cookie，启动会拒绝） |
| `SLIPSTREAM_DATA_PLANE_CONFIG_DIR` | `./.data_store/ag-config` | 渲染配置与 key 文件的落盘/白名单目录（中性部署目录）；`SLIPSTREAM_AG_CONFIG_DIR` 仍是弃用别名、继续生效，两者同设时中性名优先（迁移而非拒绝） |
| `SLIPSTREAM_AG_LLM_PORT` | `3600` | 基座网关客户端端口（适配器命名空间；渲染进配置并出现在健康/连接信息） |
| `SLIPSTREAM_DATA_PLANE_BASE_URL` | 空 | 内网接入地址的部署兜底；内网地址留空时，平台模型测试/试验用它。Docker 为 `http://gateway:3600` |
| `SLIPSTREAM_AG_ADMIN_URL` | 空 | 管理接口的**拨号**基址；空则回退具体绑定地址 → `127.0.0.1:15000`。Docker 为 `http://gateway:15000`；不是监听地址，不能填 `0.0.0.0` |
| `SLIPSTREAM_AG_DB_PATH` | 未设 | 基座网关日志 SQLite 路径覆盖；未设时用适配器默认（配置目录内 `ag-data.db`） |
| `SLIPSTREAM_AG_BINARY` | 自动探测 | pinned AG `--validate-only` 闸门；设空字符串禁用闸门（会在 apply 记录） |
| `SLIPSTREAM_SECRET_KEY` | `dev-only-change-me` | 落库加密主密钥，生产必须覆盖 |
| `SLIPSTREAM_COOKIE_SECURE` | `false` | 生产 HTTPS 下设为 `1` |
| `SLIPSTREAM_BIND_ADDR` | `127.0.0.1` | 仅 compose：app 的 3700 在宿主上的发布地址；反向代理在另一 Docker 网络/WSL 发行版时设 `0.0.0.0` 或宿主网关地址，并限制防火墙 |
| `SLIPSTREAM_DOCS_ENABLED` | `false` | 打开后暴露 `/docs`、`/redoc` 与 `/openapi.json`；只对受信来源开放，用完关掉 |
| `SLIPSTREAM_JOBS_ENABLED` | `true` | `0` 关闭进程内定时任务（测试/独立 worker） |
| `SLIPSTREAM_MCP_RUNTIME_ADAPTER` | `unconfigured` | 受控 MCP 运行时适配器（ticket 03/05）：默认/空/`none` 能力关闭、目录为空、准备拒绝、观察不可用且回收不确认；仅测试或本地演示可显式设 `fake`（纯内存假运行时，`simulated=true`，不启动进程/不联网，只模拟隔离实例准备/回收/观察）；未知值安全降级为不可用。仓库不提供真实运行时适配器，详见 `docs/contracts/mcp-runtime-port.md` 与 `docs/contracts/mcp-service-lifecycle.md` |
| `SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN` | 空（能力禁用） | ticket 06 受控运行时调用实时授权查询的内部服务凭据请求头 `X-Slipstream-Mcp-Runtime-Token` 的部署方配置值：至少 32 个可打印 ASCII 非空白字符的高强度随机密钥；不得写入版本库/配置样例/日志/响应，`repr=False`；默认缺失或过弱时授权查询能力禁用（带凭据也 503 拒绝），与浏览器会话完全隔离。详见 `docs/contracts/mcp-use-authorization.md` |
| `SLIPSTREAM_ADMIN_USERNAME` / `SLIPSTREAM_ADMIN_PASSWORD` | `admin` / `admin` | 仅首次无管理员时用于 bootstrap（ADR-019），之后只认 DB |
| `SLIPSTREAM_AG_TRACE_HOST` | `http://127.0.0.1:4318` | 基座网关推送遥测（OTLP/HTTP）的目标；Docker 用 `http://app:4318`，写成 `127.0.0.1` 会推到网关自己的容器 |
| `SLIPSTREAM_AG_TRACE_BIND` | `127.0.0.1` | 用户平台接收遥测的绑定地址；Docker 用 `0.0.0.0`；非回环绑定又没配令牌时拒绝启动 |
| `SLIPSTREAM_AG_TRACE_TOKEN` | 空 | 遥测共享令牌；空表示只接受回环来源，Docker 里必须设随机值 |
| `SLIPSTREAM_AG_ADMIN_ADDR` | `127.0.0.1:15000` | 基座网关管理接口监听；`地址:端口` 或 `off`；Docker 用 `0.0.0.0:15000`（不发布） |
| `SLIPSTREAM_AG_STATS_ADDR` | `127.0.0.1:15020` | 基座网关指标监听；Docker 用 `off` |
| `SLIPSTREAM_AG_READINESS_ADDR` | `127.0.0.1:15021` | 基座网关就绪探针监听；Docker 用 `off` |

> ADR-029 命名空间策略（W6 票 04）：核心 settings 只保留中性运行配置；基座网关专有旋钮（`SLIPSTREAM_AG_CONFIG_FILENAME`、`SLIPSTREAM_AG_LLM_PORT`、`SLIPSTREAM_AG_DB_PATH`、`SLIPSTREAM_AG_BINARY`）由适配器命名空间 `api/src/l03_adapters/agentgateway/deployment.py` 读取，变量名不变，行为不变。遥测地址与令牌、基座网关的三个监听地址同属适配器私有的部署参数（由 `api/src/l01_core/settings.py` 的「部署」段读取）：界面不提供入口，随「保存并下发」写进基座网关配置。管理接口的绑定地址同样只在部署侧配置；管理接口拨号地址与内网接入地址属于运营设置里的「连接地址」，可在界面修改。

## 验证

后端测试（unit + contract + integration）：

```bash
cd api
python -m pytest          # 全绿即通过（用例数以 CI 结果为准；Windows 终端可能不打印统计行，以 EXIT 码为准）
```

> 提示：`pyproject.toml` 已设 `addopts = "-q"`，再传 `-q` 会变成 `-qq`，统计行不再打印。集成测试中「下发前二进制校验」需要 pinned AG：设 `SLIPSTREAM_AG_BINARY` 指向 1.8.0 二进制；找不到时自动跳过并记录，不阻塞其余测试。`api/tests/real_gateway/` 的真实网关门禁不同：必须设 `AG_BINARY` 指向真实 `agentgateway` 二进制，缺失或文件不存在时直接失败，不会静默跳过。

渲染/前后端契约：

```bash
python api/scripts/gen_ts.py --check
```

前端闸门：

```bash
cd web
npx tsc --noEmit
npx eslint src
npm run build
node scripts/check-bundle.mjs
node scripts/check-ui-foundation.mjs
node scripts/check-semantic-dirty.mjs
```

仓库级闸门：

```bash
bash web/tests/verify_web.sh                # tsc + eslint + 路由审计
node web/scripts/route-audit.mjs
node web/tests/terminology_audit.mjs       # UI 术语（error 级；扫描范围 web/src，不含 docs）
node web/tests/interaction_audit.mjs --channel msedge   # 全站逐控件交互审计（可选，耗时）
python api/tests/smoke_api.py --base <自己的实例地址>  # API 冒烟（必须显式 --base；不传报错退出）
node web/tests/acceptance_browser.mjs --strict   # Playwright 全站验收
```

## 设计要点

- **寻址**：上游渠道（Upstream，连接地址 + 协议风格 + 密钥组 + 改写规则）→ 上游模型（UpstreamModel）→ 公开模型（PublicModel）→ 目标（ModelTarget，带 priority/weight/when）。客户端只写公开模型名；每把上游密钥在基座网关展开为独立上游（`{model}#k{seq}`，ADR-026）。厂商维度已整体退役（ADR-030）。
- **路由与 failover**：`failover` 按 priority 低值先试；同层由基座网关按 P2C + 延迟 EWMA 选路，用户平台不做轮询。跨层切换发生在主层被逐出后的下一次尝试，`attempts >= 2` 才可能生效（E16/E17）。
- **请求内重试（ADR-024）**：渲染为顶层 `policies[]` 的 route 级 retry（target `internal/llm:request`）；`llm.policies` 仍拒绝 retry。4xx 必须与 `health`（`unhealthyExpression` + `eviction.consecutiveFailures`）成对，否则保存时 422。
- **改写**：请求/响应头体统一动作词表 `create/update/delete/copy/prepend/append/regex_replace/to_upper/to_lower`，条件为 CEL 谓词（ADR-009）。
- **计费**：上游成本与下游收费两本账、两条价目，金额为整数微单位；用量按公开模型、上游模型与上游接入点归因，汇率快照决定报表货币（ADR-011）。下游默认倍率 1.0。
- **额度**：预付余额（管理员分配/用户充值），用户平台账本权威；基座网关 localRateLimit 仅单实例快速拦截（ADR-007/012）。余额降到停用线时该用户的连接密钥停止下发，调用返回 401（ADR-040）。
- **密钥**：`sk-` + 大写字母数字，加密落库、可反复复制（reveal 走审计）；下发基座网关只放 sha256 keyHash（ADR-008）。
- **可用性**：措施只属上游模型，两种：关闭（永久，直到人工启用）与冷却（临时，到期自动恢复；单次与周期互斥，ADR-025/027）。基座网关运行时健康不落用户平台库，只在看板只读展示。
- **渲染形态**：混合形态（gateway 面 `gateways.default` + llm 模型路由 + 顶层 route policies）。纯完整形态 `routes/backends[].ai` 无法按请求体 model 路由，刻意未采用（ADR-024）。

## P0 实验结论

完整记录见 `docs/experiments/P0-RESULTS.md`（E1 至 E17，含原始证据与配置）。与产品行为直接相关的要点：

- 简化 llm 模式不接受请求内 retry（E13）→ 用顶层 `policies[]` 的 route 级 retry 实现（E14/E16）。
- 完整形态下组间 failover 需要 **retry codes + health 表达式 + eviction** 三件套（E16/E17）；只配 codes 不会换组，4xx 尤甚。
- 流式响应**首字节之后无法切换**目标（E14/E17），客户端会收到截断流；每次请求仍只记一条日志。
- 真实上游鉴权：`backendAuth` 的 key file → `Authorization: Bearer`；错误 key 时上游 401/403 原样回传（E17）。
- 历史上游风险（AG 1.7）：真实 429 场景曾出现 `outlierdetection.rs` SystemTime overflow panic（E17 记录）；W10 于 2026-12-04 升级到 pinned 1.8，但 1.8 上未单独复验、上游是否修复未确认，接会返回 429 的上游前仍应选备上游兜底。

## 文档

| 文件 | 内容 |
|---|---|
| [CONTRIBUTING.md](CONTRIBUTING.md) | 本地怎么跑门禁、提交信息与分支约定、评审流程 |
| [SECURITY.md](SECURITY.md) | 怎么报告安全问题；上线前必须改的默认值清单 |
| [docs/DECISIONS.md](docs/DECISIONS.md) | ADR-001 至 ADR-107 决策记录（含状态与取代关系） |
| [docs/GLOSSARY.md](docs/GLOSSARY.md) | 术语表（现行口径与页面清单） |
| [docs/api-contract.md](docs/api-contract.md) | 管理接口 HTTP 契约（现行路径全在 `/api/v1/`） |
| [docs/SYSTEM-BOUNDARY.md](docs/SYSTEM-BOUNDARY.md) | 系统层与基座网关的边界契约、import/词表规则 |
| [docs/DATA-MODEL.md](docs/DATA-MODEL.md) | 17 张表的列、外键与保留策略 |
| [docs/contracts/](docs/contracts/) | SPI / IR 与渲染 / 计费 / 改写编译器契约 |
| `docs/ACCEPTANCE.md` | 验收清单与逐页验收口径 |
| [docs/DELIVERY.md](docs/DELIVERY.md) | 交付说明、各期交付段与已知边界 |
| [docs/DEPLOY-DOCKER.md](docs/DEPLOY-DOCKER.md) | Docker / PostgreSQL / agentgateway 部署 |
| [docs/FRONTEND-SPEC-V4.3.md](docs/FRONTEND-SPEC-V4.3.md) | 前端通用规范 v4.3 定稿（用户提供，现行唯一正文，不改写原文） |
| [DESIGN.md](DESIGN.md) | 本项目设计登记：任务型控制台、取值、旧例迁移、未关闭项与执行台账 |
| [AGENTS.md](AGENTS.md) | 界面规范入口：按 RED、GOV、QA 等当前条款 ID 指引阅读与交付 |
| [docs/experiments/P0-RESULTS.md](docs/experiments/P0-RESULTS.md) | E1 至 E20 实验结论与原始证据索引 |
| [docs/plans/w10-system-overhaul.md](docs/plans/w10-system-overhaul.md) | 十期（W10）总纲、范围与已知边界 |
| [docs/plans/w10-00-basics.md](docs/plans/w10-00-basics.md) | 十期红线、开工与交工约定、门禁入口 |
| [docs/plans/](docs/plans/) | 各期实施计划与工票记录（历史交底） |
| `docs/archive/CHANGELOG-phase2.md`、`docs/archive/CHANGELOG-phase4.md` | 二至五期变更记录（历史） |
| `docs/archive/PLAN.md`、`docs/archive/FRONTEND-PLAN.md`、`docs/archive/AUDIT-WEB.md`、`docs/archive/FEATURE-PARITY.md`、`docs/archive/DESIGN-AUDIT.md` | 早期方案、审计与设计巡检快照（历史，不再维护） |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 质量门禁、性能基准与 CI 任务说明 |

## 贡献

完整流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，要点：

- 欢迎 issue / PR；提交前在仓库根跑 `verify.sh`（Windows 用 `verify.ps1`），全绿再提交。
- 改动管理接口的请求/响应模型时，先改后端，再跑 `python api/scripts/gen_ts.py`，把生成的 `web/src/generated/contract.ts` 与 `docs/api-contract.md` 自动生成段一起提交；生成段不要手改。
- 提交信息用 `w10(Wx-yy): 说明`（阶段/票号 + 一句话），一次提交只做一件事。
- 不提交密钥、真实连接串或生产数据；实验证据脱敏后放 `docs/experiments/`。
- 安全与密钥相关问题不要开公开 issue，按 [SECURITY.md](SECURITY.md) 私下报告。

## 已知限制

- 渲染为混合形态而非纯完整形态（ADR-024）：pinned 1.8 的路由匹配只看 path/method/query/header/host，无法按请求体 model 路由；多公开模型仍需 llm 模型路由层。
- 请求内重试 / 健康驱逐默认关；同层组内切换是 P2C 概率性、不保证切到指定目标；流式首字节后不切换；`codes` 含 4xx 必须配对 health，否则 422。
- 健康运行时状态不落用户平台库（仅人工「关闭/冷却」措施）；基座网关重启后健康状态清零（E3）。
- 旧裸 MCP 通道已退场（ticket 02 / ADR-107）：MCP 不再是策略文档、GatewayIR、适配器能力或基座网关配置；旧 `/api/v1/mcp-servers` 接口统一 410 `ENDPOINT_RETIRED`，`/gateway-policies` 的旧 MCP 页签/表单保持删除。历史设置行的旧 MCP 定义由迁移 0019 清为不可展示墓碑。ticket 03 / ADR-108 新增独立 `/mcp-services` 管理页（仅 `mcp:manage`）：只读受控运行时已批准来源并保存默认停用的服务草稿；受控运行时默认 `unconfigured`。ticket 04 / ADR-109 允许管理员为草稿模板声明的槽位显式设置、替换或撤销只写秘密绑定：密文独立存于 `mcp_secret_bindings`，以域隔离 AES-256-GCM 与上下文 AAD 保护，版本标识是完整强度不可逆 HMAC；管理响应、审计与日志只含脱敏元数据，没有读取明文或解密接口，运行时未配置时仍可撤销但不能设/替。ticket 05 / ADR-110 在同一管理页与独立生命周期端点提供启用、停用、清理、删除：启用校验来源/模板参数/必需绑定，仅内部解析目标服务秘密交付隔离假实例，必须收到接受回执和当前版本新鲜就绪观察才启用；停用立即持久生效，回收未确认保持“已停用，待清理”并阻止重新启用；删除仅对已停用服务，先撤销全部绑定再待运行时确认零活动实例后才物理移除。迁移 0022 仅增加清理状态与实例引用两列；观察不落库、不进入网关或消费侧目录。ticket 06 / ADR-111 起新增默认开放消费目录与受控运行时实时使用授权查询：仅当前活跃且持 `mcp:use` 的登录账号可读就绪服务/当前工具最小投影；授权查询仅认部署配置的独立运行时服务凭据并要求显式最终用户，每次读当前账号/角色权限/服务/来源/新鲜观察，失败关闭、无允许缓存、决策写 `audit_logs` 且仅 `audits:read` 可查；`not_in_audience` 已由 ticket 07 用于实际受众拒绝；本切片不新增数据库表/迁移、不新增前端页面，该切片本身不含受众编辑；真实受控运行时、真实注入与工具调用转发仍未交付。带路径 webhook 仍被钉住版本拒绝。
- ticket 07 / ADR-112 的 MCP 受限受众与即时撤权：迁移 0023 为每个受管服务增加 `audience_mode`（默认 `all_active_users` / `restricted`）、角色/用户并集允许清单两表与独立 `runtime_config_revision`；仅 `mcp:manage` 可读最小选项投影并在 `/mcp-services` 保存单服务版本化受众（已启用可改、待删除锁定、校验失败/版本冲突不落库、审计脱敏、携带绑定但密文/绑定版本不变）。默认开放明确包含内置客户/分销商/管理员且仍要求账号活跃与当前 `mcp:use`，匿名永不可用；受限空清单或未知模式失败关闭无人获准；角色/用户并入、删除、停用、去权或移出清单后下一次目录/实时授权立即生效，受限未命中从目录省略且授权返回 `not_in_audience`。受众保存不推进运行时配置修订、不调用运行时/不重启实例/不重新注入秘密；无新路由、无最终用户受众页面、无真实工具调用转发。真实 PostgreSQL 并发/迁移实跑、真实浏览器交互与真实运行时未验证。契约见 `docs/contracts/mcp-audience.md`。
- 可用性并入模型管理：**措施只属上游模型**（ADR-025），公开模型仅启用/关闭；上游模型行内单按钮「冷却」双模式（单次/周期），不含完整排期日历。单次与周期**互斥**（409；解除只删一次性规则、周期窗口只跳过当前窗口，ADR-027）；公开模型冷却写操作 422。
- 五期新增边界：路由链依赖 AG 适配器私有的 OTLP 接收端（默认回环、地址可配，见上文「Docker 部署」；历史日志无链路记录，采集端宕机期间尝试丢失）；conditional × 多密钥只展开首把（E20）；按上游密钥分账不可得（账本按最终上游计）；分流隐藏阶段至少保留 2 段；`request_logs` 仍 1 请求 1 行，尝试链单独存 `request_attempts`（30 天）；模型探测不落库、串行单模型 20s、`api_style=auto` 未解析时 422。
- **自带 Docker 部署的尝试链回流**：基座网关默认把遥测推到 `127.0.0.1:4318`，在 Docker 里那是它自己容器的回环，没有进程接收，用户平台收不到，使用日志的尝试链会是空的。仓库里的 `docker-compose.yml` 已把目标改成 `http://app:4318`、接收端绑 `0.0.0.0` 并设了共享令牌，按仓库文件部署即可；自己拼的编排或旧版 `docker-compose.yml` 没有这三项，必须显式设置。修复前后的对照实测已做（票 38，2026-11-26）：同一套隔离容器里，遥测指回环时 `request_attempts` 不新增、网关日志报 OTLP 导出网络错误；把 `SLIPSTREAM_AG_TRACE_HOST` 改成 `http://app:4318` 后同一请求新增一行（上游 401 也记录）。证据见交付回执；旧 compose 仍要按上面三项显式设置。
- **只支持单进程**：用 `--workers` 或多副本启动会被配置目录上的单进程锁拒绝（中文报错）。后台任务与遥测接收端都按单进程设计，不要用多进程或多副本分摊负载。
- 控制台登录为 DB 会话（httpOnly + SameSite=Lax cookie，固定 7 天绝对过期、不随操作续期）；生产必须设 `SLIPSTREAM_COOKIE_SECURE=1` 并使用 HTTPS。
- 演示账号与默认密钥仅用于本地开发；生产覆盖 `SLIPSTREAM_SECRET_KEY`、`SLIPSTREAM_ADMIN_PASSWORD` 并轮换所有密钥。上线前必须改的完整清单见 [SECURITY.md](SECURITY.md)。
- 十期（W10）边界：余额停用有滞后（用量回流默认 10 秒，可在运营设置按 5 至 300 秒调整，最多多放行一个周期）；停用后客户端只看到 401，与密钥写错无法区分；这类客户端认证失败单独进入「认证失败」审计，不占使用日志、不计费。待补价是事后补扣，补价前的请求按新价格补扣；图片类调用在基座网关 1.7.0 不记词元（历史事实；1.8 未单独验证），账本覆盖不到；用量游标在基座网关重启清库时可能跳过事件。

## License

Apache License 2.0，见 `LICENSE`。
