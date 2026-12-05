# Docker 部署（用户平台 + PostgreSQL + 基座网关）

这是一套从 **git clone 后直接启动** 的部署形态。旧版默认值曾在 Ubuntu WSL2 + Docker 29.7.2 + Compose v5.5.0 上实测过；后来默认值改过（3700 只发布到宿主回环、遥测推送目标改成容器服务名、基座网关三个监听改地址或关闭）。**新默认值已于 2026-11-26 用隔离的 `slw10-probe` 项目做过对照实测**：回环目标时尝试链不新增，改 `http://app:4318` 后新增；用户已有容器未动，前后快照一致。

- 用户平台 HTTP（管理台 + 管理接口）：容器内 `0.0.0.0:3700`，宿主默认只发布到 `127.0.0.1:3700`（端口用 `SLIPSTREAM_PORT` 改，发布地址用 `SLIPSTREAM_BIND_ADDR` 改）；远程访问经反向代理，见「反向代理与 HTTPS」。
- PostgreSQL 16：用户平台主数据、账本、日志查询全部走 Postgres。
- agentgateway 1.8.0 Linux 二进制：构建进运行镜像，供 `--validate-only` 与基座网关容器使用。
- 基座网关容器默认等待 `/data/ag-config/config.yaml` 出现后启动；首次需要先在管理台保存并下发配置。
- 基座网关自带的三个监听：管理 `0.0.0.0:15000`（compose 不发布，只在容器网络内）、指标 `off`、就绪 `off`；变量见「基座网关自带的三个监听」。平台默认拨 `http://gateway:15000` 访问管理接口（`SLIPSTREAM_AG_ADMIN_URL`）。
- 遥测：基座网关把 OTLP 推到 `http://app:4318`（容器内用服务名 `app`），接收端绑 `0.0.0.0`，共享令牌占位值必须改；见「遥测地址与共享令牌」。
- 默认 `SLIPSTREAM_SEED_DEMO=0`：空库只初始化管理员账号，不写演示数据；需要演示数据时显式设为 `1`。
- 2026-11-30 用当前 Dockerfile 重建镜像，并在隔离项目 `slipstream-doc-test` 启动 `app`/`db`（宿主 3711）验证：迁移自动跑到 `0006`，`/api/v1/health`、登录均返回 200（另以 `SLIPSTREAM_DOCS_ENABLED=true` 验证 `/docs` 200）；未配置公开模型时 `gateway` 保持等待是预期。真实上游请求未在本次隔离验证中覆盖。
- 2026-11-30 另做了一次跨 Docker daemon 的反向代理验证：WSL2 的 `ubuntu-pre` 里 Caddy 用 `host.docker.internal:3700` 转发；默认回环绑定时连接失败，设 `SLIPSTREAM_BIND_ADDR=0.0.0.0` 重建 `app` 后 `/api/v1/health` 返回 200。
- 2026-12-02 W10 票 04 升级兼容：在 0006 与 0007 的旧库上验证 `alembic upgrade head`（当时为 0008）；原 `gateway_base_url` 保留，新列 `gateway_internal_url` / `gateway_admin_url` 为空串，空值按回退链解析。更早的十期前旧库仍按 ADR-032 删库重建。

## 启动

```bash
git clone <repo-url> slipstream-agentgateway
cd slipstream-agentgateway
cp .env.docker.example .env
# 本地演示可保持默认 admin/admin；上线前必须改 POSTGRES_PASSWORD、SLIPSTREAM_ADMIN_PASSWORD、
# SLIPSTREAM_AG_TRACE_TOKEN 和 SLIPSTREAM_SECRET_KEY（默认占位值等同公开）
docker compose up -d --build
curl http://127.0.0.1:3700/api/v1/health
```

打开 `http://localhost:3700`，默认登录 **admin / admin**。WSL2 下从 Windows 浏览器访问用 `localhost`，不要用 `127.0.0.1`；容器/Ubuntu 内仍可用 `127.0.0.1`。该密码来自 `.env` 的 `SLIPSTREAM_ADMIN_PASSWORD`（空库初始化）；生产环境必须改掉。若把 `SLIPSTREAM_SEED_DEMO` 设为 `1`，演示数据账号密码另取 `SLIPSTREAM_DEMO_ADMIN_PASSWORD`（默认同为 `admin`）。注意 `SLIPSTREAM_SEED_DEMO=1` 只在**空库首次启动**时由 entrypoint 执行；库里已有管理员后再改值重启不会补种，需按 README 的说明重建或手工执行 seed。

## 数据库迁移与全文检索扩展

用户平台启动时自动执行 `alembic upgrade head`，不需要手工跑迁移。第二版迁移（`0002`）为使用日志建立全文检索：

- PostgreSQL 需要内置的 `pg_trgm` 扩展，迁移会执行 `CREATE EXTENSION IF NOT EXISTS pg_trgm` 并建 GIN trigram 索引。官方 `postgres:16-alpine` 已带该扩展；用超级用户（compose 默认的 `POSTGRES_USER`）启动时通常直接成功。
- 如果应用使用的数据库账号没有创建扩展的权限，迁移会停下并给出中文提示，不会跳过索引。（跳过的话，关键词检索会在请求时才报错。）先由有权限的账号手工建一次：

  ```bash
  docker compose exec db psql -U slipstream -d slipstream -c "CREATE EXTENSION IF NOT EXISTS pg_trgm;"
  ```

  再用原来的账号重新启动 `app`（或手工执行 `alembic upgrade head`）。库名/账号按 `.env` 里的 `POSTGRES_DB`、`POSTGRES_USER` 替换；扩展只需在目标库里建一次。
- SQLite 部署使用自带的 FTS5 虚表，不需要额外扩展；`api/.venv` 与官方 Python 构建都已启用。
- 回退迁移（`alembic downgrade 0001`）只删除索引与虚表，不会删除 `pg_trgm` 扩展。

构建网络受限时，可把 agentgateway 下载指向可访问的镜像，避免构建卡在 GitHub：

```bash
# .env
AGENTGATEWAY_DOWNLOAD_URL=https://gh-proxy.com/https://github.com/agentgateway/agentgateway/releases/download/v1.8.0/agentgateway-linux-amd64
```

## 反向代理与 HTTPS

`docker-compose.yml` 默认把 3700 发布到宿主回环（`${SLIPSTREAM_BIND_ADDR:-127.0.0.1}:${SLIPSTREAM_PORT:-3700}:3700`），别的机器直连不到。

- 代理与用户平台在同一台宿主机、且代理用 host 网络：转发到 `127.0.0.1:3700`。
- 代理在另一个 Docker 网络或 WSL 发行版：宿主的 `127.0.0.1` 在代理容器里不可达。把 `.env` 的 `SLIPSTREAM_BIND_ADDR` 设为 `0.0.0.0`（或宿主网关地址，如 `172.17.0.1`），代理目标用 `host.docker.internal:3700`，并用防火墙只放行代理所在网段。

完整示例（nginx 含 80 跳 443、Caddy 三行）见仓库 README 的「Docker 部署」。

代理侧几条硬要求：

- 转发目标按上面的网络形态选择 `http://127.0.0.1:3700` 或 `http://host.docker.internal:3700`，并传 `Host`、`X-Forwarded-For`、`X-Forwarded-Proto`，否则登录跳转与审计里的来源地址会错。
- 关响应缓冲（nginx 的 `proxy_buffering off`，Caddy 默认透传）：模型试验是 SSE 流，被代理攒着就看不到增量。
- 上传上限放到 8 MB（nginx 的 `client_max_body_size 8m`）：`/api/v1/prices/import` 允许 8 MB，其余接口 2 MB。
- HTTPS 在 `.env` 设 `SLIPSTREAM_COOKIE_SECURE=1`，并把 `SLIPSTREAM_SECRET_KEY` 换成随机值（`openssl rand -hex 32`）。管理台与接口必须同主机名，否则 SameSite=Lax 的会话 cookie 不会被带上。
- 确定要直接暴露 3700（只建议受信网络）时，把 `.env` 的 `SLIPSTREAM_BIND_ADDR` 改为 `0.0.0.0`；同时自己加 TLS 并设 `SLIPSTREAM_COOKIE_SECURE=1`，否则会话 cookie 与口令明文过网。

> 来源地址：uvicorn 默认只信任来自 `127.0.0.1` 的 `X-Forwarded-For`。经 Docker 端口发布进来的请求在容器里看到的是网桥地址，所以审计记录里的来源地址可能都一样；登录限流另有按用户名的全局计数兜底。

## 首次下发配置

管理台登录后，在首次保存配置时执行下发；也可以直接调用用户平台：

```bash
curl -sS -c /tmp/slipstream.cookies -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"admin"}' \
  http://127.0.0.1:3700/api/v1/auth/login

curl -sS -b /tmp/slipstream.cookies -H 'Content-Type: application/json' \
  -d '{"reason":"first docker deploy"}' \
  http://127.0.0.1:3700/api/v1/config/apply
```

下发成功后 `gateway` 日志应出现 `loaded config from File("/data/ag-config/config.yaml")` 和 `started bind bind="bind/3600"`。在此之前 gateway 保持等待是预期行为。

## 基座网关自带的三个监听

基座网关除 3600 基座网关外还有三个监听，compose 通过环境变量给出（值写「地址:端口」或 `off`）：

| 变量 | Docker 默认 | 说明 |
|---|---|---|
| `SLIPSTREAM_AG_ADMIN_ADDR` | `0.0.0.0:15000` | 基座网关管理接口（`/api/runtime`）。compose 不发布这个端口，只在容器网络内；接口本身没有鉴权，**不要发布到宿主机**。 |
| `SLIPSTREAM_AG_STATS_ADDR` | `off` | Prometheus 指标。不需要就不开。 |
| `SLIPSTREAM_AG_READINESS_ADDR` | `off` | 就绪探针。compose 用 HTTP 健康检查，不需要。 |

原生部署（两个部件同机）默认是 `127.0.0.1:15000` / `127.0.0.1:15020` / `127.0.0.1:15021`。改地址后：`docker compose up -d` 让 `app` 重新读 `.env`，再到管理台「保存并下发」（或 `POST /api/v1/config/apply`），三项会写进渲染出的配置；换了监听没生效时重启 `gateway` 容器。管理接口默认不关：用户平台要靠它确认下发是否生效。

## 三类网关接入地址

管理台「运营设置 → 连接地址」有三项**拨号地址**，和上面的监听是两件事：

| 设置键 | 用途 | 留空时的回退 |
|---|---|---|
| `gateway_base_url` 网关公开接入地址 | 客户端打 `/v1` 的地址；只用于连接信息、连接密钥与快速上手，不参与平台内部请求 | 浏览器当前 host + 3600；服务端不猜 host，地址快照的 `effective` 保持空串（来源 `browser`） |
| `gateway_internal_url` 网关内网接入地址 | 平台模型测试、模型试验、上游模型测试打的 `/v1` | 公开接入地址 → 部署参数 `SLIPSTREAM_DATA_PLANE_BASE_URL` → 本机适配器端口 |
| `gateway_admin_url` 网关管理接口地址 | 平台探活、下发确认打的 `/api` | 部署参数 `SLIPSTREAM_AG_ADMIN_URL` → 具体可拨号的绑定地址 → 本机 `127.0.0.1:15000`；**永不回退公开接入地址** |

- **绑定 ≠ 拨号。** compose 让网关监听 `0.0.0.0:15000`，只是让容器网络里的平台能连进来；平台实际拨的是 `http://gateway:15000`。`0.0.0.0` 不能当拨号目标，15000 也不发布到宿主机。绑定地址 `SLIPSTREAM_AG_ADMIN_ADDR` 是部署事实，不出现在设置页、客户接口或地址快照。
- **默认零配置可用。** 公开地址留空时连接信息跟随浏览器；内网地址留空时回退公开地址，而 compose 已把 `SLIPSTREAM_DATA_PLANE_BASE_URL` 设为 `http://gateway:3600`；管理地址留空时回退 `SLIPSTREAM_AG_ADMIN_URL`（默认 `http://gateway:15000`）。这三条都不改变已有默认行为。
- **地址不产生配置版本。** 保存三项地址只写运营设置，不渲染配置、不触发下发；改上游/模型/策略才会产生版本。保存只校验 URL 语法（绝对 `http(s)`、带主机名、端口 1–65535、拒绝账号密码/查询/锚点；末尾不能是 `/v1`、`/api` 或完整端点），不做 DNS/TLS/连通性预检。
- **分离部署。** 平台与网关不在同一个 compose 网络时，把内网地址指到平台能拨通的网关 `/v1` 基址，管理地址指到网关管理接口的实际拨号基址；compose 内置的 `http://gateway:*` 服务名只在同一 compose 项目内有效。公开地址若走反向代理域名，填代理的 `https://域名` 基址即可，`/v1` 由系统自动拼。
- 设置页通过 `GET /api/v1/settings/addresses` 显示每项的生效值与来源；来源可能是 setting/public/browser/deployment/bind/local/disabled/unavailable，响应里没有绑定地址。

## 遥测地址与共享令牌

使用日志的尝试链靠基座网关把遥测推回用户平台，三个变量都在 `.env`：

| 变量 | Docker 默认 | 说明 |
|---|---|---|
| `SLIPSTREAM_AG_TRACE_HOST` | `http://app:4318` | 基座网关推送的目标地址。容器里的 `127.0.0.1` 是网关自己，不是用户平台，所以必须写服务名 `app`。 |
| `SLIPSTREAM_AG_TRACE_BIND` | `0.0.0.0` | 用户平台接收遥测的绑定地址。网关容器要连得进来，所以绑所有网卡；接收端口不发布到宿主。 |
| `SLIPSTREAM_AG_TRACE_TOKEN` | 占位值 `change-me-before-going-live` | 共享令牌，推送时带 `Authorization: Bearer <令牌>`；**上线前必须换**：`openssl rand -hex 32`。 |

- 空令牌只接受回环来源的推送：Docker 里绑 `0.0.0.0` 又不配令牌，用户平台会拒绝启动（否则局域网里谁都能伪造尝试记录）。
- 改令牌或 `SLIPSTREAM_AG_TRACE_HOST` 后要重新下发，把新值写进基座网关配置；否则它还在用旧值推送，接收端回 401。
- 接收端口由 `SLIPSTREAM_AG_TRACE_PORT` 决定（默认 4318），compose 没把这项列出来；改端口时 `SLIPSTREAM_AG_TRACE_HOST` 要跟着改，并重启 `app`。
- 自己拼的编排或旧版 `docker-compose.yml` 没设这三项时，基座网关会把遥测推到自己的回环，尝试链为空。

## 验证 Postgres

```bash
docker compose exec db psql -U slipstream -d slipstream -c '\dt'
docker compose exec db psql -U slipstream -d slipstream -c 'select count(*) from users;'
docker compose exec app python -c "import psycopg; print(psycopg.__version__)"
```

用户平台日志里不应出现 SQLite 路径；`/api/v1/health` 应返回 `{"status":"ok"}`（适配器名与基座网关端口在登录后的 `/api/v1/gateway/runtime`）。W8 修复后 `/api/v1/usage/pull` 在 Postgres 上可正常把 agentgateway 的 request_logs 增量写入 `gateway_usage_events`。

## 基座网关

下发配置后，`gateway` 容器读取 `appdata` 卷里的 `config.yaml` 并启动 3600 基座网关。真实客户端请求打到 `http://<host>:3600`；Windows 侧同样用 `localhost:3600`：

```bash
curl http://127.0.0.1:3600/v1/models \
  -H "Authorization: Bearer <客户端密钥>"
```

客户端密钥在管理台「连接密钥」创建；密钥明文只显示一次，复制会进审计。上游密钥在「上游渠道」配置，由用户平台物化到 `appdata/ag-config/keys/`。

## 常见操作

```bash
docker compose logs -f app
docker compose logs -f gateway
docker compose ps
docker compose down          # 保留数据卷
docker compose down -v       # 删除 Postgres 与配置数据，重新初始化
```

默认 Compose 项目名由文件内的 `name: slipstream` 决定，直接 `docker compose up -d` 即可；不要额外传 `-p`，否则会创建第二套网络与数据卷。

## 注意

- `.env` 不应提交；示例文件只包含占位值。
- 上线前必须换掉默认值：`POSTGRES_PASSWORD`、`SLIPSTREAM_ADMIN_PASSWORD`、`SLIPSTREAM_AG_TRACE_TOKEN`、`SLIPSTREAM_SECRET_KEY`；HTTPS 还要设 `SLIPSTREAM_COOKIE_SECURE=1`。
- `SLIPSTREAM_SECRET_KEY` 要在空库首次启动前设好：一旦用它加过密就不能再换，换了解不开库里已有的密钥（启动会直接报错）。
- `SLIPSTREAM_SEED_DEMO` 默认已为 `0`；只有需要演示数据时才设为 `1`，演示数据不要用于生产。该值只在空库首次启动时生效；已有库不会被补种。
- `POSTGRES_PASSWORD` 会被直接拼进 SQLAlchemy URL。请用不含 `@`、`:`、`/`、`%` 等 URL 特殊字符的随机串（例如 `openssl rand -hex 24`）；已经包含特殊字符时，在 `.env` 里设 `SLIPSTREAM_DATABASE_URL` 为百分号编码后的完整连接串（compose 会优先用它）。
- 生产环境还要给 `appdata`、Postgres 卷做备份。
- 真实上游需要可访问的公网/内网地址；基座网关容器与上游之间的 TLS 证书由管理台配置的 `tls.root` 提供。
- 若只验证用户平台，可先不配置基座网关；`gateway` 会保持等待状态，不影响管理台。
- 已知限制：`/api/v1/config/status` 的 `listening` 字段对真实 agentgateway 适配器目前恒为 false（SPI 的 status 未设置 listening）；配置是否生效应以 `config_hash` 与 `active_revision` 为准，不影响基座网关。
- 已知限制：Docker 里使用日志的尝试链依赖上面「遥测地址与共享令牌」的三项；旧版 `docker-compose.yml` 或自己拼的编排没设这三项时，基座网关会把遥测推到自己的回环，尝试链为空（2026-11-26 已用隔离容器实测：回环收不到、改 `http://app:4318` 后收得到）。
