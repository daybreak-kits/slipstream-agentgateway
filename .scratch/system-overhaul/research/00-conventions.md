# 研究约定（所有研究票共用，研究子智能体开工前必读）

本文件属于 wayfinder 图 [`../map.md`](../map.md)。每张 `Type: research` 票由一个全新上下文的子智能体独立完成，产出一份数据有据的研究报告。工单在 [`../issues/`](../issues/)。

## 1. 一手来源优先

结论必须落到一手证据：

- 源码：`路径:行号`（相对仓库根，行号以当前工作树为准）。
- 运行中的隔离实例：复现步骤 + 截图/日志路径 + 命令与输出。
- 官方文档或上游仓库：给出链接。

二手总结只用于定位。拿不准的写「推断」并给出验证办法，不得把推断写成事实。P0/P1 级发现必须有可复现证据或明确的代码路径，不能只凭阅读印象。

## 2. 严重度与目标标签

| 严重度 | 含义 |
|---|---|
| P0 | 数据错误或丢失、安全漏洞、核心功能不可用、会造成错误计费或错误下发 |
| P1 | 明确影响稳定、性能或高频路径，用户大概率会撞上 |
| P2 | 体验缺口、结构与一致性债务、低频路径的问题 |
| P3 | 打磨项 |

目标标签用于按用户取舍顺序排期（稳定 > 性能 > 整齐 > 便捷 > 美观）：

- 用户目标：`稳定` `性能` `整齐` `便捷` `美观`
- 附加视角：`安全` `可诊断` `上手`。2026-11-24 用户采纳为子目标：安全与可诊断归「稳定」，上手归「便捷」；另有「验证可信度」不占排序位，作为每条结论的硬要求（实测优先于静态分析，真实基座网关优先于夹具）。

一条发现可打多个标签，第一个为主。「整齐」= 代码、表结构、界面布局、文档四方面的秩序与一致性。

## 3. 报告格式

写到 `research/<NN>-<slug>.md`（与工单同名），中文，结构固定：

1. `## 结论`：5 至 10 条，每条一句话加严重度。
2. `## 发现清单`：表格，列为 ID、严重度、目标标签、现象、证据、根因、建议方向、置信度。
3. `## 专项测量`：本票要求的数据表与截图索引。
4. `## 可立即执行的小修`：低风险、不改契约、可单独派工的项。
5. `## 待用户裁决`：给决策票的输入，每个问题写清选项与你的推荐。
6. `## 局限与未覆盖`
7. `## 证据索引`：文件路径、起止端口、运行过的命令。

发现 ID 用票号前缀，如 `R06-003`。术语按 [`docs/GLOSSARY.md`](../../../docs/GLOSSARY.md)，引用决策用「ADR-0xx」。

## 4. 隔离与安全红线

- **只读审计**：不修改仓库里任何已有文件；不执行 `git add/commit/switch/branch/stash/reset/checkout`；不运行会改写仓库的命令（`npm install`、格式化、带 `--apply` 的迁移脚本、对默认库跑 `seed_demo.py`）。
- **不碰用户实例**：3700、3600、8000 端口由 `wslrelay` 转发到用户在 WSL/Docker 里的实例，任何请求都不要打过去；不执行任何 `docker` 命令（仅任务票 26 有用户开的例外，见 §7）；不读写 `api/.data_store/`。
- **不用真实凭据**：不读取、不使用 `ops/experiments/ag-lab/.env.e15`；不向任何真实上游发请求。
- **唯一可写范围**：自己的 `research/<NN>-*.md` 与 `evidence/<NN>-*/`。临时脚本、临时库、截图、日志都放证据目录（其中除 `.md` 外均被 git 忽略）。
- **自己起的进程自己收**：uvicorn、agentgateway、mock 上游在收尾前必须全部结束，并在「证据索引」里注明用过的端口。

## 5. 隔离环境手册

### 5.1 工具位置

| 用途 | 位置 |
|---|---|
| Python | `api/.venv/Scripts/python.exe`（uv 创建，无 pip；本图原则上不装新包） |
| 前端 | `web/`，`node_modules` 已就位，`web/dist` 是 HEAD 的构建产物 |
| 浏览器自动化 | `playwright-core` + Edge 通道；登录与截图原语见 `ops/checks/lib/session.mjs`（`openSession`、`loginAs`、`visit`、`shot`）与 `ops/checks/lib/cli.mjs` |
| 基座网关二进制 | `ops/experiments/ag-lab/bin-e14/agentgateway.exe`（1.7.0） |
| mock 上游 | `api/.venv/Scripts/python.exe ops/experiments/ag-lab/mock_upstream.py --port <N>` |
| 实验台（只读参考） | `ops/experiments/ag-lab/lab.py`，勿改 |
| 全量后端测试 | `cd api && .venv/Scripts/python.exe -m pytest`（数分钟；全量只由 R08 跑一次，其余票只跑子集） |

### 5.2 起一个隔离用户平台（单端口，API 同源托管管理台）

Git Bash 写法，把 `<NN>` 换成自己的票号、端口按 5.3 分配：

```bash
ROOT="C:/Users/microsoft/worksapce/webdev/slipstream-agentgateway"
S="$ROOT/.scratch/system-overhaul/evidence/<NN>/site"; mkdir -p "$S/ag-config"
PY="$ROOT/api/.venv/Scripts/python.exe"
export PYTHONPATH="$ROOT/api/src" PYTHONUTF8=1 PYTHONIOENCODING=utf-8
export SLIPSTREAM_DATABASE_URL="sqlite:///$S/audit.db"
export SLIPSTREAM_DATA_PLANE_CONFIG_DIR="$S/ag-config"
export SLIPSTREAM_AG_DB_PATH="$S/ag-config/ag-data.db"
export SLIPSTREAM_WEB_DIST_DIR="$ROOT/web/dist"
export SLIPSTREAM_JOBS_ENABLED=0
export SLIPSTREAM_ADMIN_USERNAME=admin SLIPSTREAM_ADMIN_PASSWORD=audit-admin-pass
export SLIPSTREAM_SECRET_KEY=audit-only-secret-key SLIPSTREAM_COOKIE_SECURE=0
export SLIPSTREAM_AG_BINARY="" SLIPSTREAM_AG_LLM_PORT=0 SLIPSTREAM_AG_TRACE_PORT=<OTLP 端口>
cd "$ROOT/api" && "$PY" scripts/seed_demo.py && "$PY" -m uvicorn l06_api.app:create_app --factory --host 127.0.0.1 --port <API 端口>
```

- `seed_demo.py` 只在 `SLIPSTREAM_DATABASE_URL` 指向证据目录里的临时库时才允许运行；它默认 DROP 重建。
- 演示账号（seed 默认，全部同密码 `admin12345`）：`admin`、`root`（管理员）、`lisi`（分销商）、`wangwu` / `finance` / `loadtest`（客户）。
- seed 的上游指向 `127.0.0.1:8000` 与 `127.0.0.1:8001`，其中 **8000 被 WSL 转发占用**，不要让任何请求打到 8000。
- 入口用 `l06_api.app:create_app` 时不带后台任务；要观察后台任务用组合根 `server:create_app` 并设 `SLIPSTREAM_JOBS_ENABLED=1`。

### 5.3 端口分配

| 持有者 | 用途 | 端口 |
|---|---|---|
| Lead 预起，R01 用 | 用户平台 + 管理台（含真实基座网关） | API 3891，OTLP 4391，基座网关 3881，mock 上游 3801 / 3802 |
| Lead 预起，R02 用 | 用户平台 + 管理台（无基座网关） | API 3892，OTLP 4392 |
| Lead 预起，R03 用 | 用户平台 + 管理台（无基座网关，性能测量专用） | API 3893，OTLP 4393 |
| R04 自起 | 契约实测 | API 3894，OTLP 4394 |
| R05 自起 | 用户平台 + 基座网关 + mock 上游 | API 3895，OTLP 4395，基座网关 3885，基座网关管理 3865，指标 3866，就绪 3867，mock 上游 3805 |
| R06 自起（如需） | 查询计划实测 | API 3896，OTLP 4396 |
| R07 自起 | 安全探测 | API 3897，OTLP 4397 |
| R08 自起 | 用户平台 + 基座网关 + mock 上游 | API 3898，OTLP 4398，基座网关 3888，基座网关管理 3868，指标 3869，就绪 3870，mock 上游 3808 |

### 5.4 带真实基座网关的隔离栈

Lead 于 2026-11-23 在 R01 的站点上实测跑通，步骤如下。

1. **起模拟上游**：`api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/lead-sites/audit_mock_upstream.py --port <N> --key <上游密钥，可重复>`。它兼容 OpenAI 与 Anthropic 两种请求形状，支持流式与 embeddings。模型 `mistral-large` 恒返回 500，`flaky-` 前缀隔次失败，`code-NNN` 前缀返回该状态码，其余成功。基座网关对 Anthropic 风格的上游用 `x-api-key` 头送密钥，对 OpenAI 风格用 `Authorization: Bearer`。
2. **用户平台额外设置**：`SLIPSTREAM_AG_LLM_PORT=<基座网关端口>`、`SLIPSTREAM_DATA_PLANE_BASE_URL=http://127.0.0.1:<基座网关端口>`、`SLIPSTREAM_AG_BINARY=<二进制路径>`、`SLIPSTREAM_JOBS_ENABLED=1`。入口必须用组合根 `server:create_app`，后台任务与遥测接收都挂在这里；`l06_api.app:create_app` 不带。
3. **seed 之后、启动之前改上游地址**：`api/.venv/Scripts/python.exe .scratch/system-overhaul/evidence/lead-sites/repoint_seed_upstreams.py <临时库>`。seed 的第一个上游指向真实域名 `open.bigmodel.cn`，不改就会把演示密钥发到真实服务。
4. **下发并起基座网关**：登录后 `POST /admin/config/apply`（请求体 `{"reason":"..."}`）写出配置，然后在配置目录里执行 `agentgateway.exe -f config.yaml`。基座网关启动后会在配置文件里追加 `config.session.key`，用户平台的漂移比对已对它做归一化（`api/src/l03_adapters/agentgateway/apply.py` 的 `normalized_text`）。
   **同一主机上起第二个基座网关必须改端口**：用户平台渲染的配置里没有基座网关自己的管理、指标、就绪三个监听地址，基座网关于是用默认值（管理界面 `127.0.0.1:15000`、指标 `[::]:15020`、就绪 `[::]:15021`），与 Lead 的站点 A 冲突。做法是在自己的 `config.yaml` 顶层 `config:` 段里写入 `adminAddr`、`statsAddr`、`readinessAddr` 三项（值为 `127.0.0.1:<端口>`，按 5.3 分配），再启动基座网关。每次下发都会重写配置文件，所以每次下发后要重新注入这三项。这本身就是一条发现，见线索 L11。
5. **回流**：基座网关把请求日志写进配置目录的 `ag-data.db`，用户平台每 60 秒拉取一次；尝试链经遥测端口秒级到达。

## 6. Lead 实测线索（供核对，不是结论）

以下是 Lead 搭隔离栈时在真实基座网关上看到的现象。相关研究票应独立复现并定级，报告里注明「已复现」或「未能复现」。

| 编号 | 现象 | 证据位置 | 相关票 |
|---|---|---|---|
| L1 | 基座网关进程在运行并正常服务，`GET /admin/config/status` 仍返回 `listening: false`、`process_version: "unknown"`。适配器的 `status()` 只比对配置文件哈希，从不探测进程或端口（`adapter.py:383` 至 `403`）。 | 站点 A 实测；`api/src/l03_adapters/agentgateway/adapter.py`、`apply.py:187` 至 `216` | 05、08 |
| L2 | 请求经 Anthropic 风格上游时，用量事件的 `public_model` 记成上游模型名、`provider` 记成协议名 `anthropic`；对应花费条目的 `public_model_id` 为空。原始附件里 `gen_ai_provider_name` 即为 `anthropic`。 | 站点 A 临时库 `.scratch/system-overhaul/evidence/lead-sites/site-a/audit.db`，起始时间见同目录 `controlled_t0.txt` | 05、06 |
| L3 | 每个请求的尝试链多出一条伪尝试：`upstream_ref` 为 `/response`，`outcome` 为 `unknown`，`error_type` 为 `NoHealthyBackend`。经 Anthropic 风格上游时，真正的尝试其 `upstream_ref` 是路径 `/v1/messages` 而不是上游身份。 | 同上 | 05 |
| L4 | 基座网关未启动时，用量拉取任务每个周期打一条 ERROR 级日志并附完整堆栈，而这是预期的启动前状态。 | `api/src/l07_jobs/runner.py:90`、`api/src/l05_service/usage_pull.py:23` | 08 |
| L5 | 摄取时出现 SQLAlchemy 告警：Identity map already had an identity for CostDailyORM。 | `api/src/l05_service/usage_ingest.py:667` | 06、08 |
| L6 | `GET /admin/logs?page_size=3` 返回 422，文案是英文元组 `page_size must be one of (25, 50, 100, 200)`。 | 站点 A 实测 | 04 |
| L7 | 渲染出的基座网关监听是全网卡地址；基座网关自带的管理界面监听 `127.0.0.1:15000`。监听地址是否可配、管理界面有无鉴权待核实。 | 站点 A 的 `ag-config/config.yaml` 与基座网关启动日志 | 05、07 |
| L8 | seed 写入的 252 条演示用量事件时间跨度从 147 小时前到 12.7 小时后，其中 27 条在「未来」，默认排序下真实新请求被压在后面。这是演示数据质量问题。 | 站点 A 临时库 | 06、09 |
| L9 | 一次带二进制预校验的下发约 1.1 秒（单次测量）。 | 站点 A 实测 | 05 |
| L10 | 模拟上游返回 501 期间，一条公开模型请求的尝试链显示第 1 层 500 后同请求内切到第 2 层并返回 200，与「默认不做请求内重试」的文档表述可能不一致，需受控复测。 | 站点 A 临时库 | 05 |
| L11 | 适配层不渲染基座网关自己的监听地址（钉住的 schema 里有 `config.adminAddr`、`config.statsAddr`、`config.readinessAddr`）。基座网关因此固定占用 15000、15020、15021，其中指标与就绪两个监听默认绑在全网卡地址上；同一主机跑不了第二个基座网关；用户平台想探测基座网关也没有一个自己可控的地址。同一段 schema 里还有 `config.storage`（界面管理的配置写文件还是写数据库覆盖层）、`config.sensitiveHeaders`、`config.modelCatalog`、`config.standardAttributes`，适配层均未渲染，各自意味着什么待核实。 | `ops/experiments/ag-lab/schema-config.json` 的 `RawConfig`；站点 A 基座网关启动日志 | 05、07 |

## 7. 任务票 26 的一次性 PostgreSQL（用户 2026-11-24 开的例外，仅限本票）

用户裁定：一次性 PostgreSQL 在 WSL 默认发行版 `Ubuntu`（26.04，用户称 tst）的 Docker 里搭；**Windows 上不安装任何东西**。该 Docker 同时跑着用户的在线服务（`slipstream-app-1`、`slipstream-gateway-1`、`slipstream-db-1` 及另外二十多个容器），规则从严。开工前先读 `evidence/26-postgres/00-docker-before.txt`。

- **入口**：所有 Docker 操作经由 `wsl.exe -d Ubuntu -- bash -lc '<命令>'` 执行。另一个发行版 `ubuntu-pre` 与 `docker-desktop` 不碰。
- **只允许三个对象**，全部带标签 `slipstream.w10.ticket=26`：内部网络 `slpgv26-net`（`--internal`，不通外网也不通宿主）、数据库容器 `slpgv26-db`、测试容器 `slpgv26-runner`。不构建镜像：测试容器直接从本地 `python:3.12-slim` 起出，依赖用 `pip install --no-cache-dir` 装进容器自己的可写层，删容器即清空，不留构建缓存。
- **测试容器的两段联网**：装依赖时它挂在默认的 `bridge` 网络上（不发布端口），只跑 `pip install`；装完先 `docker network disconnect bridge slpgv26-runner`，再 `docker network connect slpgv26-net slpgv26-runner`，之后才允许运行仓库里的任何代码。`docker network connect` 与 `disconnect` 的对象只能是本票的两个容器。
- **容器参数禁区**：不得带 `-p`、`-P`、`--publish`、`--network host`、`--pid=host`、`--privileged`，不得挂载 `/var/run/docker.sock`。
- **镜像**：只用本地已有的 `postgres:16-alpine` 与 `python:3.12-slim`，构建与运行一律 `--pull=never`。不拉取、不删除、不给任何已有镜像改标签。
- **禁止命令**：任何 `docker compose`；任何 `prune`；对上述三个名字以外的容器、网络、数据卷、镜像做任何写操作（`stop`、`rm`、`rmi`、`exec`、`cp`、`restart`、`update`、`rename` 等）；读写用户的数据卷。
- **数据库容器**：不建数据卷，数据放 `--tmpfs /var/lib/postgresql/data:rw,size=1g`；账号、库名、口令沿用编排文件的演示默认值（`slipstream` / `slipstream` / `slipstream_demo_change_me`），与生产同形；`--memory 1g --cpus 1`。测试容器 `--memory 3g --cpus 2`。
- **仓库只走只读拷贝**：从 `/mnt/c/Users/microsoft/worksapce/webdev/slipstream-agentgateway` 拷到 WSL 家目录下的 `~/slipstream-w10-pgverify-26/`，再把该目录挂进容器。不把 Windows 目录直接挂进容器，免得容器往仓库里写文件。拷贝时**必须排除** `api/.data_store/`、`api/.venv/`、`ops/experiments/`（内含真实凭据 `.env.e15`）、`node_modules/`、`.git/`、`.scratch/`、`api/ag-cfg-*`、`api/relay-cfg-*`、`api/pytest-tmp-*`。
- **依赖只进测试容器**：版本照抄 `evidence/26-postgres/01-win-venv-packages.txt`，另加 `psycopg[binary]`。不在 WSL 宿主上装包，不在 Windows 上装包。
- **对照**：同一个测试容器里先按默认方式（内存 SQLite）跑一遍全量，作为平台对照；再带方言开关跑 PostgreSQL。两次都失败的算平台或环境差异，只有 PostgreSQL 失败的才算方言问题。
- **收尾比对**：收尾后再存一份 `docker ps -a`、`docker images`、`docker network ls`、`docker volume ls` 到 `evidence/26-postgres/00-docker-after.txt`，与开工前逐项比对，除本票三个对象外不得有任何增减或状态变化。比对不一致时立即停手报告，不要自行处置。
- 任何一步出现规则之外的情况（命令报错涉及别人的对象、磁盘或内存异常、用户容器状态变化），立即停手并向 Lead 报告。
