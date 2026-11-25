# W10 · W1 自动化与安全基线 交底

- 前置读物：[`w10-00-basics.md`](w10-00-basics.md)。W0 已完成。
- 依据：ADR-034、ADR-035、ADR-042（第 1 项与第 5 项里的流式接口）、ADR-043。
- 并行：三个工位。甲（CI）独立；乙（后端安全与压缩）先做；丙（部署边界）里的代码部分等乙提交后再做，因为两边都要改 `api/src/l01_core/settings.py`。
- 与实施票的对应（2026-11-25 核对时补）：甲-1 到甲-3 是票 30，甲-4 与甲-6 是票 31，甲-5 是票 32；乙-1、乙-2、乙-4 是票 33，乙-3 是票 34，乙-5 与乙-6 是票 35；丙-2 到丙-6 的代码、编排文件与环境变量示例是票 37，丙-1 与丙-6 的部署说明是票 38。
- 两处与工位划分不同：依赖锁文件单独成票（票 36），要等票 32 加的手动任务在 CI 上跑过、用户取回产物之后才做；丙-1 的 Docker 实测排在丙-2 到丙-6 的代码之后做，修复前后两种情形一次测完，只开一次 Docker。
- 开工条件（缺了就在回执里写明，不要绕过）：
  1. 丙的第 1 步要用 Docker，用户已在 2026-11-25 同意为这一步使用。只用于这一步。
  2. PostgreSQL 的测试库由 W2 的第一张票在 WSL 的 Docker 里起（通用约定第 3 节），W1 还没有它。所以 W1 里 PostgreSQL 那一部分只写配置不跑，回执里写明。

## 要达成的结果

1. 本地一条命令能跑完全部门禁；GitHub Actions 的配置写好，在 main 有新提交时跑。
2. 现在红着的门禁全部修好。
3. 安全基线落地：两处必修的洞补上。「应该做」的九项里，七项在工位乙（票 34），锁文件是票 36，第九项审计过滤下推归 W3。
4. 用户平台只支持单进程这条边界落实；部署文件按新默认值改写。
5. 压缩上线，流式接口不再卡住别的请求。

---

## 工位甲 · CI 与本地一键

只碰 `ops/`、`.github/`、`api/pyproject.toml` 的工具配置、`docs/api-contract.md` 的生成段。不碰 `api/src`。

### 甲-1 修三处红门禁

**(1) `ops/checks/dashboard_date_guard.mjs` 第 5 项**

现状：约 407 至 417 行断言触发按钮的 `aria-label` 含「近 7 天」。按钮文案早就改成了显示日期区间（`web/src/components/time-range-picker/window.ts` 的 `timeWindowLabel`），所以永远不成立。

做法：改断言，不回退产品文案。断言两件事：选中状态切换成功（单选项被勾选，或按钮文案变成日期区间），以及 `range=7d` 的 `/timeseries` 请求返回 200。跑 `node ops/checks/dashboard_date_guard.mjs`，9 项全过。这个脚本自己起隔离站点，确认它用的端口不是 3700、3600、8000。

**(2) `ops/checks/terminology_audit.mjs --strict`**

现状：一条警告来自 `web/src/lib/control-plane/memory-logs.test.ts` 第 88 行的测试名「查询语法返回契约词条（token/meaning/example）」。测试文件里的查询语法示例被当成界面文案扫描了。

做法：让扫描范围排除测试文件（`*.test.ts`、`*.test.tsx`、`__tests__`）。改完 `--strict` 通过，不带 `--strict` 仍然是 error 0。

**(3) 路由清单过期**

现状：`ops/checks/routes.json` 是从 `web/src/routes.ts` 生成的清单（`cd web && npm run routes:json`）。`ops/checks/route-audit.mjs` 第 50 至 53 行发现清单比 `routes.ts` 旧时只给警告。「旧」只按文件修改时间判断。现在的实际情况（2026-11-25 复核）：清单的内容落后两个字段（上游详情那条路由少一行权限，审计日志的标题还是旧的），但文件的修改时间更新，所以连警告都没有，退出码是 0。先把清单重新生成并提交，再把判断改成逐字比对、过期即失败。

做法：先重新生成清单。再把「清单过期」从警告改成阻断。不要按文件修改时间比较（新克隆下来的仓库里修改时间不可靠），改成在审计脚本里调用同一套生成逻辑算出清单，与仓库里的文件逐字比对，不一致就阻断。

### 甲-2 类型检查做到零新增

现状：`mypy src` 有 136 条错误，从没进过门禁。

做法：新增 `ops/checks/mypy_ratchet.py`。它跑 mypy，把每条错误规范化成「文件、错误码、错误消息的第一行」，与基线文件 `ops/checks/mypy-baseline.txt` 比对。出现了基线里没有的条目就失败，并打印新增的条目。基线里有、现在已经消失的条目不失败，但提示可以从基线删掉。首次运行生成基线。

提供 `--update-baseline` 参数，只允许在错误数变少时更新，更新后基线条数必须少于更新前。

### 甲-3 契约文档改成生成

现状：`ops/contract/gen_ts.py` 已经从接口定义生成 `web/src/generated/contract.ts`，`--check` 检查它是否最新。`docs/api-contract.md` 里的基线数字（路径数、操作数）和端点表是手写的，早就落后了。

做法：扩展生成脚本（并入 `gen_ts.py` 或新增一个脚本都可以），把「路径数、操作数」和「端点表（路径、方法、一句话说明、所需权限）」写进 `docs/api-contract.md` 的两个标记之间，标记用 `<!-- generated:start -->` 与 `<!-- generated:end -->`。标记之外的内容保留，那是给人读的说明。`--check` 同时检查两个生成物，不一致就失败。

注意：W3 会把接口路径迁到 `/api/v1/`，到时重新生成即可。本波只搭机制。

### 甲-4 本地一条命令

新增 `ops/verify.sh`（Linux、macOS）与 `ops/verify.ps1`（Windows），两者行为一致。解释器自动探测：Windows 用 `api/.venv/Scripts/python.exe`，其它系统用 `api/.venv/bin/python`，没有就用 `python3`。

- 默认模式跑这些，任何一步失败就停并报告是哪一步：
  - 后端：`ruff check`、`ruff format --check`、类型检查零新增（甲-2）、`ops/checks/import_lint.py`、`pytest`（SQLite）。
  - 生成物：`ops/contract/gen_ts.py --check`。
  - 前端：`npm run typecheck`、`npm run lint`、`npm test`、三个契约检查（`web/scripts/check-ui-foundation.mjs`、`check-semantic-dirty.mjs`、`check-flow-mock.mjs`）、构建与包体检查（见下）。
  - 仓库：`node ops/checks/route-audit.mjs`、`node ops/checks/terminology_audit.mjs --strict`。
- `--full` 在默认模式之后追加有条件才跑的：给了 `SLIPSTREAM_TEST_DATABASE_URL` 就再跑一遍 PostgreSQL；设了 `AG_BINARY` 或找得到钉住的二进制就跑依赖二进制的测试。
- `--fast` 只跑快的几项，给提交前钩子用：`ruff check`、`ruff format --check`、`npm run typecheck`、`npm run lint`、`npm test`、路由审计、术语门禁。目标 1 分钟以内。
- 结尾打印一张表：每道门禁的名字、耗时、结果。

构建的注意点：不能覆盖 `web/dist`（通用约定红线第 6 条）。构建时用 `npx vite build --outDir <仓库外的临时目录> --emptyOutDir`。`web/scripts/check-bundle.mjs` 现在固定读 `web/dist`，给它加一个指定目录的参数。

提交前钩子做成可选：新增 `ops/hooks/pre-commit`，内容是调用 `verify --fast`。启用方法是 `git config core.hooksPath ops/hooks`，写进 `ops/README.md`。不要替用户启用。

### 甲-5 GitHub Actions

新增 `.github/workflows/ci.yml`。

触发：推送到 main（`on: push: branches: [main]`）；每晚定时一次（`schedule`，用 UTC 写清楚）；保留手动触发（`workflow_dispatch`）。不在推送别的分支时跑。

任务划分：

| 任务 | 内容 | 备注 |
|---|---|---|
| `backend` | 在 SQLite 与 PostgreSQL 上各跑一遍后端：规范、格式、类型零新增、分层、全部测试 | 用矩阵（`strategy.matrix.database`）。PostgreSQL 用服务容器 `postgres:16-alpine`，健康后在库里建扩展 `CREATE EXTENSION IF NOT EXISTS pg_trgm`，再把 `SLIPSTREAM_TEST_DATABASE_URL` 指向它 |
| `frontend` | 类型检查、代码规范、单测、构建、包体检查、三个契约检查 | |
| `gates` | 生成物检查、路由审计、术语门禁严格模式 | |
| `real-gateway` | 下载钉住版本的基座网关二进制（1.7.0，GitHub release，不通时回退 `https://gh-proxy.com/` 前缀），设 `AG_BINARY`，跑依赖二进制的测试（`api/tests/integration/test_ag_validate.py`、`test_apply_binary_gate_real.py`、`api/tests/unit/test_ag_binary_validate.py`） | 下载失败就让任务失败，不跳过。不做哈希校验 |
| 手动触发的 `freeze-deps`（票 36 用） | 在 runner 上装一遍后端依赖并 `pip freeze`，结果作为产物上传 | 只手动触发；产物由用户取回后提交为 `api/requirements.lock` |
| 每晚的 `perf` 与 `browser-audit` | 性能基准、重型浏览器审计 | W6 之后才有内容，本波先留空的占位任务并注明 |

环境：Python 3.12；Node 的版本照 `web/package.json` 里的约定，没有约定就用当前的长期支持版。给 pip 与 npm 配缓存。PostgreSQL 任务里 `pip install -e api` 会把 psycopg 装上，那是 CI 的机器，不受「Windows 上不装东西」约束。

CI 的机器上没有任何用户数据，也没有 3700、3600、8000 的实例，可以放心起隔离端口的服务。

### 甲-6 门禁清单

`ops/README.md` 现在没列全门禁脚本。写一节「门禁清单」：每道门禁的命令、大约耗时、管什么、红了通常怎么修。

### 工位甲的验收

- `ops/verify.ps1`（Windows）跑通，结尾的表里除了下文「留给后面的波次」的以外全部通过。
- `node ops/checks/terminology_audit.mjs --strict` 通过；`node ops/checks/route-audit.mjs` 退出码 0；改一下 `routes.ts` 再跑会阻断。
- 故意在 `api/src` 里加一行类型错误的代码，类型检查零新增会失败并指出那一行；删掉后恢复。
- `.github/workflows/ci.yml` 能被解析（用 Python 的 `yaml` 模块或在线的语法检查工具；本机没有就目视核对缩进，并在回执里写明没有实际跑过）。第一次真实运行要等推送到 main，由用户安排。

---

## 工位乙 · 后端安全基线、压缩、流式接口

碰这些文件：`api/src/l05_service/auth.py`、`api/src/l06_api/routers_auth.py`、`api/src/l01_core/cors.py`、`api/src/l06_api/app.py`、`api/src/l06_api/spa.py`、`api/src/l01_core/settings.py`（只加安全相关的设置项，写在一段注释「安全」下面）、`api/src/l05_service/upstream_ops.py`、`api/src/l06_api/routers_ops.py`、`api/src/l03_adapters/agentgateway/usage.py`、`web/scripts/precompress.mjs`（新）、`web/package.json` 的 scripts（只加一条命令）。

### 乙-1 登录限流（必须修）

现状：`auth.py` 第 221 行 `_LoginThrottle`，限流键是「用户名加来源地址」（第 229 至 230 行）。来源地址取自 `request.client.host`（`routers_auth.py` 第 57 行附近的 `_client_ip`），而 uvicorn 默认信任来自本机的转发头，所以同一个用户名换一个伪造的 `X-Forwarded-For` 就能无限试口令。

做法：在 `authenticate()`（第 268 行）里加一个只按用户名的全局计数。现有的「用户名加来源地址」计数可以保留。两个计数任何一个到了上限就回 429。上限与窗口用现有的两个设置项（`login_rate_limit_attempts`、`login_rate_limit_window_seconds`）。

测试要写进 `api/tests`：同一个用户名，轮换 `X-Forwarded-For` 连续输错口令，第 6 次起回 429。

### 乙-2 启动告警与主密钥核对

- **告警。** 启动时如果主密钥还是默认值（`settings.py` 第 101 行 `dev-only-change-me`），或者初始管理员口令还是默认值（第 116 行 `admin`），打一条醒目的中文告警，写明风险和怎么改。不拒绝启动。
- **核对主密钥（必须修）。** 启动时用当前主密钥试解库里任意一条密文：上游密钥的 `key_enc`，或客户端密钥的 `key_enc`。库里有密文却解不开，就报错并拒绝启动，说明「主密钥与库里的数据对不上」，提示改回原来的 `SLIPSTREAM_SECRET_KEY`。库里一条密文都没有时跳过。加解密的两个类在 `api/src/l01_core/crypto.py`。

告警放在组合根 `api/src/server.py` 的 `create_app` 里，或者 `l06_api/app.py` 的 `create_app` 里，选一处集中写。注意 W2 会改表结构（上游密钥挪进上游行），到时候这里要跟着改，在代码旁边写一行注释提醒。

### 乙-3「应该做」里的七项（锁文件另票，见票 36）

| 项 | 做法 | 落点 |
|---|---|---|
| 请求体大小上限 | 纯 ASGI 中间件。先看 `Content-Length`，再按实际读到的字节数算。超限回 413，中文说明。默认上限 2 MB。先查一遍哪些接口本来就接收大请求（例如价目导入），给它们单独放宽，放宽的清单写进回执。遥测接收是另一个独立的应用，已有 8 MB 上限，不要动 | `api/src/l06_api/app.py` |
| 安全响应头 | 中间件加 `X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy`、内容安全策略（CSP）。把响应里的 `server` 头去掉。注意 `web/index.html` 里有一段内联的主题脚本，CSP 要放行它（用哈希），改完在浏览器里确认页面没有被挡 | `api/src/l06_api/app.py`，必要时 `web/index.html` |
| 关闭接口文档页 | 新设置项，默认关闭；`SLIPSTREAM_DOCS_ENABLED=1` 才打开 `/docs`、`/redoc`、`/openapi.json` | `settings.py`、`l06_api/app.py` 第 69 行 |
| 跨域 | `api/src/l01_core/cors.py` 的 `cors_origins()` 遇到 `*` 会返回通配；而 `app.py` 第 80 行固定 `allow_credentials=True`。改成：配置里出现 `*` 时启动报错并说明原因，不允许通配符携带凭据 | `cors.py`、`app.py` |
| 重新登录让旧会话失效 | 创建新会话时（`auth.py` 第 118 行 `create_session`），把同一个用户名下其它还没过期、没吊销的会话标记为吊销 | `auth.py` |
| 请求编号限长 | `app.py` 第 171 至 179 行的中间件直接采用客户端传来的 `X-Request-Id`。改成：超过 64 个字符，或含字母、数字、横线、下划线以外的字符，就换成新生成的编号 | `app.py` |
| 错误不回显路径 | 用量适配器的错误里会带上服务器上的绝对路径：`api/src/l03_adapters/agentgateway/usage.py` 第 73 行把路径放进了 `details.path`，错误说明的文字里也拼了路径。响应里只留中性文案，路径写进日志。再搜一遍还有没有别处把本地路径放进响应 | `usage.py` |
| 依赖锁文件 | 单独成票（票 36），见下面备查的一段 | `api/requirements.lock`、`Dockerfile` |

每一项都要有测试。

**依赖锁文件单独成票（票 36），不在工位乙里做（2026-11-25 核对时调整）。** 手动触发的那个 CI 任务是工位甲甲-5 任务表里的 `freeze-deps`（票 32 交付，票 36 使用）；锁文件怎么取回、`Dockerfile` 怎么改，见票 36。下面是原先的说明，留着备查。

**依赖锁文件的特殊说明（备查）。** 现状是 `api/pyproject.toml` 只有版本下限，没有锁文件，`Dockerfile` 第 36 行直接 `pip install -e /app/api`。目标是提交一份锁文件，Docker 构建按锁文件安装。锁文件应该在 Linux 上生成，Windows 上冻结出来的清单会带平台专属的包。本机不能用 Docker，所以：在 `ci.yml` 里加一个手动触发的任务，在 runner 上 `pip freeze` 并把结果作为产物上传；用户取回后提交为 `api/requirements.lock`。同时把 `Dockerfile` 改成按锁文件安装（先 `pip install -r requirements.lock`，再 `pip install --no-deps -e /app/api`）。拿不到锁文件之前，`Dockerfile` 的改动先不提交，回执里写明卡在哪。

查看连接密钥明文保持不限次（ADR-008、ADR-035 第 7 条），但审计记录里要补上是哪个用户的那把密钥（2026-11-25 核对时补，原先没有排进任何一张票）：`api/src/l06_api/routers_apikeys.py` 第 679 至 685 行的 `_audit(...)` 现在只写了密钥的编号与一句 `plaintext revealed`，把密钥所属的用户编号、用户名与密钥名也写进 `detail`。要有测试。

### 乙-4 上游地址只限制协议

`upstream_ops.py` 里创建、更新上游和自动探测（`detect_api_style`，第 570 行）的地方，校验 `base_url` 必须是绝对的 http 或 https 地址、带主机名。不禁止内网地址。非法时回 422，中文说明。

### 乙-5 流式接口不再卡住别人

现状：`routers_ops.py` 第 506 至 507 行的 `playground_stream` 是 `async def`，里面同步查库、同步调基座网关，这些调用会占住事件循环。研究实测：流式请求进行中，并发请求 `/admin/health` 被卡到 4.2 秒。

做法：把处理函数里阻塞的调用（数据库会话、同步的 HTTP）放进线程执行（Starlette 的 `run_in_threadpool`），或者把请求进入流式之前的准备工作拆到一个普通的 `def` 函数里。流式转发本身保持不变。

测试：流式请求进行中并发请求健康检查，健康检查的响应时间在 200 毫秒以内。可以写一个单元测试用假的适配器模拟慢上游。

### 乙-6 压缩

不能装新的构建插件。做法：

- **静态资源在构建时预先压好。** 新增 `web/scripts/precompress.mjs`，只用 Node 自带的 `zlib`。对构建产物里 `assets/` 下的 js、css、svg 各生成一份 `.gz` 和 `.br`。在 `web/package.json` 的 scripts 里加一条 `precompress`，接在 `build` 之后。
- **用户平台发压好的文件。** `api/src/l06_api/spa.py` 的 `mount_web_console`（第 47 行起）现在用 `FileResponse` 直接发原文件。改成：请求头 `Accept-Encoding` 支持 br 就发 `.br`，否则支持 gzip 就发 `.gz`，都没有才发原文件。带上 `Content-Encoding` 和 `Vary: Accept-Encoding`。第 62 至 67 行的长缓存头原样保留。
- **接口响应边发边压。** 加 Starlette 自带的 `GZipMiddleware`（不需要新依赖），小于 1000 字节的响应不压。
- `index.html` 是不缓存的动态响应，由上面的中间件压缩。

验证：构建到仓库外的临时目录，跑预压缩，起一个隔离端口的实例（临时数据库），用 `curl -H "Accept-Encoding: br" -sI` 看响应头与体积。把「压缩后一页多大」打印出来。500 KB 的预算门槛等 W5 图表库收敛之后再启用，本波只量不卡。

### 工位乙的验收

`ops/verify.ps1` 通过；下面每一条都有对应的测试并且通过：

1. 轮换来源地址连续输错口令，第 6 次起 429。
2. 用错误的主密钥启动一个库里有密文的实例，启动失败，错误说明是中文且指明原因。
3. 默认主密钥启动时有告警，但能启动。
4. 发一个 3 MB 的请求体，回 413。
5. 跨域配置里写 `*`，启动报错。
6. 同一个账号在两个浏览器登录，前一个的会话失效。
7. 带超长 `X-Request-Id` 的请求，响应里回的是新生成的编号。
8. 接口文档页默认打不开，设了开关才打开。
9. 响应头里有 `X-Content-Type-Options` 与内容安全策略，没有 `server`。
10. `base_url` 写成 `not-a-url` 时创建上游回 422。
11. 流式请求进行中，健康检查的响应在 200 毫秒以内。
12. 静态资源的响应带 `Content-Encoding`，压缩后体积写进回执。
13. 揭示一次连接密钥之后，审计记录里写得出这把密钥属于哪个用户、叫什么名字。
14. 用量适配器出错时，回应里只有中性文案，不带服务器上的路径；路径在日志里。

---

## 工位丙 · 部署边界

碰这些文件：`api/src/l03_adapters/agentgateway/`（`telemetry.py`、`render.py`、`deployment.py`、`usage.py` 不动）、`api/src/server.py`、`api/src/l03_adapters/registry.py`、`api/src/l01_core/settings.py`（等乙提交之后，只加部署相关的设置项，写在一段注释「部署」下面）、`docker-compose.yml`、`.env.docker.example`、`.env.example`、`README.md` 的部署说明部分。

> 顺序（2026-11-25 核对时补）：这一步排在丙-2 到丙-6 的代码、编排文件与环境变量示例都提交之后做，与丙-6 的部署说明同属票 38。这样修复前后的两种情形可以在同一次 Docker 里测完，只开一次：下面第 2 步是不设 Docker 遥测地址时的情形（默认值仍是回环，也就是修复前），第 3 步是设了之后的情形。

### 丙-1 先在 Docker 上实测（开工条件：用户同意）

要确认的事实：自带的 Docker 部署把用户平台和基座网关放在两个容器里，而基座网关把遥测推到回环地址，也就是推进了它自己所在的容器，尝试链到不了用户平台。这是按代码与部署文件推断的，没有实测过。

规则，一条都不能破：

- 用户在 WSL 的默认发行版 `Ubuntu` 里的 Docker 有二十多个正在运行的容器（`slipstream-app-1`、`slipstream-gateway-1`、`slipstream-db-1` 等）。一个都不能动。
- 只建自己带标签的网络与容器，名字统一加前缀 `slw10-`，用完按这个前缀清理。不发布任何端口。拉镜像时加 `--pull=never`，本地已有 `python:3.12-slim` 与 `postgres:16-alpine`。
- 动手前后各做一次快照（`docker ps -a`、`docker images`、`docker network ls`、`docker volume ls`），两次快照应该完全一样。把两次快照贴进回执。
- 已知的坑：在 `wsl.exe -d Ubuntu -- bash -lc "…"` 里写的 shell 变量会失效，复杂命令写成一个脚本文件拷进去再执行；不要从 `/mnt/c` 直接往容器里拷文件，先拷到 WSL 的家目录；清理时如果遇到属于 root 的残留目录删不掉，用 `wsl.exe -d Ubuntu -u root -- rm -rf <那一个路径>`，只删自己列出来的那一个。
- 不读 `ops/experiments/ag-lab/.env.e15`。

步骤：

1. 用仓库的 `docker-compose.yml` 起一套隔离的：换一个项目名（`-p slw10-probe`），去掉端口发布，数据卷用临时的命名卷，数据库用 SQLite。镜像用本地已有的构建方式构建，或者在回执里说明无法构建而改用别的方式。
2. 在用户平台里加一个测试上游（地址可以是一个不可达的地址）并下发。从基座网关容器里向它自己的 3600 端口发一个带连接密钥的请求（请求失败没关系，尝试链是请求发生时产生的）。然后查用户平台的数据库里 `request_attempts` 表有没有新行。
3. 把遥测地址指向用户平台容器（`http://app:4318`，对应下面丙-2 的新配置）后重复第 2 步，再查一次。
4. 把两次的结果写进回执：第 2 步查不到、第 3 步查得到，就证实了推断。结果相反也如实写。

用户已于 2026-11-25 同意为这一步使用 Docker（ADR-034 的修订注记），所以没有「不同意就跳过」这一支：用户不在场时不要开工，实测做完之前票 38 不销，W2 不开工。

### 丙-2 遥测地址做成部署配置，加共享令牌

现状：`api/src/l03_adapters/agentgateway/telemetry.py` 第 37 行把接收地址的主机写死成 `127.0.0.1`，只有端口可以配（环境变量 `SLIPSTREAM_AG_TRACE_PORT`，第 49 至 59 行）。`render.py` 第 536 行起的 `_render_tracing` 把这个地址渲染进基座网关的配置。接收端在 `create_telemetry_app`（第 186 行），没有任何校验。

做法，全部是适配器私有的部署参数，不进中间表示，不进界面：

| 新配置 | 含义 | 默认值 |
|---|---|---|
| `SLIPSTREAM_AG_TRACE_HOST` | 基座网关推送遥测的目标地址 | `http://127.0.0.1:4318`；Docker 里是 `http://app:4318` |
| `SLIPSTREAM_AG_TRACE_BIND` | 用户平台接收遥测时绑定的地址 | `127.0.0.1`；Docker 里是 `0.0.0.0` |
| `SLIPSTREAM_AG_TRACE_TOKEN` | 共享令牌 | 空 |

- 渲染时目标地址取自配置。接收端绑定地址取自配置。
- 接收端校验请求头 `Authorization: Bearer <令牌>`，不对就回 401，不处理。
- 令牌为空时，只接受来自回环地址的推送。绑定在非回环地址上而令牌为空，启动报错并说明原因。
- 渲染认证头：先查 `ops/experiments/ag-lab/schema-config.json` 里 `TracingConfig` 的字段，再用钉住的二进制做离线配置校验（`agentgateway.exe --validate-only -f <配置文件>`，在配置文件所在目录下执行），确认 `frontendPolicies.tracing` 接受认证头这个字段。校验通过之后，在隔离端口上实际跑一次，确认推送的请求头里真的带上了它。校验不通过就停下，把试过的写法写进回执，不要自己发明别的做法（例如把令牌拼进路径）。

环境变量的命名跟随 `deployment.py` 里现有的 `SLIPSTREAM_AG_*` 约定。

### 丙-3 基座网关的三个监听地址可配置

现状：`render.py` 不渲染管理、指标、就绪三个监听的地址，基座网关用它的默认值：管理在 `127.0.0.1:15000`，指标在所有网卡的 15020，就绪在所有网卡的 15021。

做法：在渲染配置的 `config` 段加上 `adminAddr`、`statsAddr`、`readinessAddr` 三项。三个值的格式是「地址:端口」，也可以是 `off`。来源是适配器私有的部署参数，环境变量命名跟随现有约定（例如 `SLIPSTREAM_AG_ADMIN_ADDR`）。界面上不提供入口。

默认值：

| 部署形态 | 管理 | 指标 | 就绪 |
|---|---|---|---|
| 原生（两个进程在同一台机器上） | `127.0.0.1:15000` | `127.0.0.1:15020` | `127.0.0.1:15021` |
| Docker | 容器内所有地址的 15000（用户平台要通过容器网络访问它） | `off` | `off` |

说明：管理接口有用途，用户平台靠它探测基座网关的状态、确认下发是否生效（W4 会接上），所以默认不关。Docker 里它只在容器网络内可达，不对外发布。`docker-compose.yml` 的 `gateway` 服务不要为这三个端口加端口发布。

用钉住的二进制做离线配置校验，确认三项的写法被接受。

### 丙-4 只支持单进程

现状：`api/src/server.py` 的 `create_app` 是组合根。用 `uvicorn --workers 2` 启动时，每个进程都会跑一遍后台任务并各自接收遥测。

做法：在组合根里，启动时用操作系统的文件锁锁住配置目录下的一个锁文件。Windows 用标准库 `msvcrt.locking`，Linux 用 `fcntl.flock`。锁不到说明已经有一个用户平台进程在跑，抛错并拒绝启动，中文说明「用户平台只支持单进程，请不要用 `--workers` 或多副本」。

测试：同一个配置目录先后构建两次应用，第二次失败。

### 丙-5 启动检查分成两类

把启动时的检查集中成一个函数（例如 `startup_checks`），返回两部分：必要项里没通过的，非必要项里降级的。清单：

- **必要项**，不过就拒绝启动：数据库连得上；配置目录可写。（「表结构迁移到最新」等 W2 引入 Alembic 之后加进来。）
- **非必要项**，降级但必须显眼：遥测端口能不能绑定（现有的做法是告警后继续，保持）。基座网关在不在线这一项等 W4 接入。

降级时在启动日志里打一行醒目的中文提示。返回的结构要方便 W4 拿去显示在界面上。

### 丙-6 部署文件与部署说明

- `docker-compose.yml`：
  - 第 46 行用户平台的端口发布改成只发布到本机：`"127.0.0.1:${SLIPSTREAM_PORT:-3700}:3700"`。第 71 行基座网关的 3600 照旧对外。
  - `app` 服务加上丙-2 的三个环境变量（Docker 里的取值）与丙-3 的管理地址。
  - 默认口令、数据库口令保持现状，不改。
- `.env.docker.example` 与 `.env.example`：补上本波与乙新增的全部环境变量，每个带一句中文说明。令牌那一样写明「上线前必须改成随机值」。
- `Dockerfile`：不改二进制的下载方式，不加校验。容器内的 `--host 0.0.0.0` 不改，对外的限制由端口发布来做。
- `README.md` 的部署说明按新默认值改写：怎么经反向代理访问用户平台（给一份 nginx 或 Caddy 的最小示例，含 HTTPS）；想直接暴露 3700 时怎么放开；怎么关闭或改地址基座网关自带的三个监听；遥测地址与令牌怎么配。「已知限制」一节补上尝试链那一条（丙-1 实测之后，写修复后的状态）。
- `docs/DELIVERY.md` 里涉及这些环境变量的地方同步。

### 工位丙的验收

1. 丙-1 的两次快照一致，结果写进了回执（或者写明未实测）。
2. 离线配置校验通过，贴出校验命令与输出。
3. 令牌不对的推送回 401；绑定在非回环地址且没配令牌时启动报错。
4. 渲染出的配置里，三个监听地址与配置的一致；设成 `off` 时校验也通过。
5. 用两个 worker 启动被拒绝，说明是中文。
6. 数据库连不上时拒绝启动；配置目录只读时拒绝启动；遥测端口被占时能启动但有醒目提示。
7. `docker-compose.yml` 用 `docker compose -f docker-compose.yml config` 做语法核对（这一条命令只解析文件，不启动任何东西；本机没有这个命令就目视核对并写明）。

---

## 留给后面的波次，本波不做

- 「应该做」的第九项审计过滤下推：W3。
- 「可以缓」的六项：W7。
- 修 6 个测试造数入口、让 PostgreSQL 一轮全绿：W2。本波只要求 CI 配置里把 PostgreSQL 这一轮跑起来，结果是红的也要能看见。
- 真实基座网关的契约测试本体：W2。本波只搭下载与运行的任务。
- 性能基准、重型浏览器审计的内容：W6。性能基准接进 CI 是票 70；浏览器审计在每晚任务里跑仓库里现成的脚本，也是票 70。

## 回执里要写的

- 三个工位各自做了什么、验证了什么，按通用约定第 8 节的格式。
- 请求体上限放宽的接口清单。
- 依赖锁文件进行到哪一步。
- Docker 实测的结果与两次快照，或者「未实测」。
- 遥测认证头的写法试了哪些、哪个通过了校验。
- CI 的工作流文件有没有实际跑过（多半没有，第一次真实运行要等推送）。
