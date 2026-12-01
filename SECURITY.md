# 安全说明

## 报告安全问题

- 不要开公开 issue，也不要在 PR、讨论区或截图里贴密钥、会话 cookie、真实上游凭据与完整请求正文。
- 通过仓库托管平台的私有漏洞渠道报告（GitHub 仓库的 Security 页签 → Report a vulnerability / Security Advisories），或直接联系维护者。报告里请包含：
  - 受影响的提交或版本（`git rev-parse --short HEAD`）；
  - 部署形态（本机单进程、Docker compose、反向代理与 TLS 终结位置）；
  - 复现步骤与最小请求，影响范围（能否读他人数据、能否改配置、能否拿到明文密钥）；
  - 是否已经公开、希望如何处理署名。
- 我们会尽快确认收到并给出评估结论；修复后在 `docs/DECISIONS.md` 或 `docs/DELIVERY.md` 记录，不隐瞒已修问题。
- 支持范围：`main` 上的当前代码与最近一次交付。W10 Alembic 基线（`0001`）之后的库由启动时的 `alembic upgrade head` 升级；2026-12-02 已验证 `0006`、`0007` 库升到 `0008` 时原公开地址保留、新地址列为空。十期前没有 Alembic 标记的旧库不提供表结构升级（ADR-032），升级方式是按 README 删库重建。

## 上线前必须改的默认值

下面这些默认值只为本地演示与首次启动可用。对外提供服务前逐项确认，任何一项没改都可能被直接利用。

| 项 | 默认值 | 风险 | 上线前怎么做 |
|---|---|---|---|
| `SLIPSTREAM_SECRET_KEY` | `dev-only-change-me` | 这是落库加密与签名的主密钥（当前按 `sha256(secret_key)` 派生密钥材料），默认值等于公开 | 换成随机值：`openssl rand -hex 32`；空库首次启动前设好，加过密之后再换会解不开已有上游密钥 |
| `SLIPSTREAM_ADMIN_PASSWORD` | `admin` | 空库首次启动会用它建唯一的全权限管理用户 | 改成强口令；账号建好后环境变量不再被读取，之后改密走界面或重置接口 |
| 演示 seed 的 `SLIPSTREAM_DEMO_ADMIN_PASSWORD` | `admin12345`（Docker 样例显式覆盖为 `admin`） | 演示账号是公开口令 | 生产不要跑 demo seed（`SLIPSTREAM_SEED_DEMO=0`）；确需演示数据则改成随机口令，并以实际 `.env` 为准 |
| `SLIPSTREAM_DOCS_ENABLED` | `false` | 打开会暴露 `/docs`、`/redoc` 与 `/openapi.json`，后者列出全部内部路由 | 保持关闭；确需交互文档时只对受信来源开放，用完关掉 |
| 监听地址 `SLIPSTREAM_HOST` / `SLIPSTREAM_AG_TRACE_BIND` / `SLIPSTREAM_AG_ADMIN_ADDR` / `SLIPSTREAM_AG_STATS_ADDR` / `SLIPSTREAM_AG_READINESS_ADDR`；compose 发布地址 `SLIPSTREAM_BIND_ADDR` | 原生默认全部只绑回环；Docker 样例把遥测绑 `0.0.0.0`、网关管理绑 `0.0.0.0:15000`（均只在容器网络，compose 不发布）；app 的 3700 默认只发布到宿主 `127.0.0.1` | 绑到 `0.0.0.0` 会把用户平台或基座网关管理面暴露到局域网；把 `SLIPSTREAM_BIND_ADDR` 设为 `0.0.0.0` 同样会让 3700 出现在宿主所有网卡 | 原生保持回环；Docker 不要给 15000/4318 加 `ports`；对外只暴露反向代理的 443，由代理转发到 3700；只有反向代理在另一 Docker 网络/WSL 发行版时才设 `SLIPSTREAM_BIND_ADDR=0.0.0.0`，并用防火墙限制来源 |
| `SLIPSTREAM_COOKIE_SECURE` | `false` | HTTPS 下会话 cookie 仍可被明文链路带走 | 反向代理终结 TLS 时设为 `1`（Docker 里是 `SLIPSTREAM_COOKIE_SECURE=1`） |
| `SLIPSTREAM_AG_TRACE_TOKEN` | 空（Docker 样例是占位值） | 非回环绑定时必须同时设置令牌，否则拒绝启动；占位值等同公开 | 换成随机值，并同步改基座网关侧的导出配置 |
| `SLIPSTREAM_CORS_ORIGINS` | 只允许 `http://localhost:5173` 与 `http://127.0.0.1:5173` | 写成 `*` 会允许任意站点带用户 cookie 调管理接口（凭据模式关闭，但仍应避免） | 只列真实前端源；不要把 `*` 带上生产 |
| `POSTGRES_PASSWORD`（Docker） | `slipstream_demo_change_me` | 数据库口令写在 compose 默认值里，且会被拼进数据库 URL | 换成随机口令（建议 `openssl rand -hex 24`，避免 URL 特殊字符），并确认 5432 不对外发布 |
| `AGENTGATEWAY_DOWNLOAD_URL`（构建参数） | 官方 GitHub 发布地址或镜像 | 从非官方地址下载二进制等于执行陌生代码 | 只从官方发布页或自建可信镜像下载，记录版本与校验值 |

补充：

- 反向代理只转发到 `127.0.0.1:3700`（代理在另一 Docker 网络时用 `host.docker.internal:3700`，并限制宿主 3700 的来源），并自行加 TLS、请求体上限与速率限制；用户平台自带的登录限流（默认 60 秒 5 次）不能替代边界防护。
- 上游密钥以密文落库，明文只在签发或揭示时返回一次；不要把 `.data_store/`、数据库备份与 `state_dir` 提交或共享。
- 日志正文（prompt 与响应）是否落盘由运营设置 `payload_logging` 与保留天数决定；对外部署前按合规要求确认开关与保留期。

## 网关地址与暴露面

W10 起网关地址分成三类，只有第一类是给客户端看的：

- **公开接入地址**（`gateway_base_url`）：客户端打 `/v1`。只有它应出现在连接信息、连接密钥与快速上手中；它不参与平台内部请求。
- **内网接入地址**（`gateway_internal_url`）：平台后端做模型测试、模型试验、上游模型测试时拨的 `/v1`。属于服务端内部地址，不要写进客户文档或前端可见配置。
- **管理接口地址**（`gateway_admin_url`）：平台探活、下发确认拨的 `/api`。**永不回退公开接入地址**；公开地址被误填成管理面时，平台也不会把管理请求发过去。

边界：

- `SLIPSTREAM_AG_ADMIN_ADDR` 是管理接口的**绑定地址**，属于部署事实，不是运营设置；设置页、客户接口与地址快照都不返回它。Docker 里绑 `0.0.0.0:15000` 仅限容器网络，**不要给 15000 加 `ports`**：管理接口没有鉴权。
- 地址保存只校验 URL 语法（绝对 `http(s)`、带主机名、端口 1–65535、拒绝账号密码/查询/锚点、末尾不能是 `/v1`/`/api`/完整端点），不做 DNS、TLS 或连通性预检。能把地址改到任意主机端口的人已经持有 `settings:write`；仍应按最小权限授予该键，并用网络边界限制平台可访问的地址范围。
- 地址变更不渲染配置、不产生配置版本、不触发下发；它只影响平台下一次探活/模型测试/下发确认拨哪里。
- 公开地址留空时由浏览器按当前 host + 3600 推导，服务端不猜 host；把管理台放在反向代理后时，公开地址应按客户端实际可达的地址显式填写。

## 已知边界与明确不做的事

- **旧口令哈希与旧密文兼容不做**：十期已裁定不升级密钥派生、不设旧格式兼容期（ADR-035 修订注记，W7 票 74）。这是决定，不是缺口；将来要升级按新 ADR 设计迁移与兼容窗口。
- 余额停用有一个用量回流周期的滞后（默认 10 秒，可在运营设置按 5 至 300 秒调整）、停用后客户端只看到 401（与密钥写错不可区分）、图片类调用不记词元等运行边界，完整清单见 [docs/DELIVERY.md](docs/DELIVERY.md) 的十期已知边界。
- 跨进程限流、基座网关监听鉴权、二进制哈希校验、首次登录强制改密、主密钥自动生成都不在范围内（总纲第 7 节）。
