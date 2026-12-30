# 交付说明（截至十期（W10），2026-12-02）

> 2026-12-31 增补：MCP 产品入口已改为管理员配置真实 HTTP/stdio 上游与唯一 `/v1/mcp/{service_name}` 服务名调用。实际 DSH 服务接入、凭据与运行边界、实测结果及配额限制见 [MCP 上游契约](contracts/mcp-upstreams.md)。2026-12-30 的受管 broker 记录保留为历史，不再是公开入口或新配置流程。

本仓为 Slipstream：**agentgateway 当基座网关黑盒 + 自建用户平台/管理台**（B+ 架构，见 docs/archive/PLAN.md 与 docs/DECISIONS.md）。

状态：二期 ticket 01 至 22 **全部合入** `phase2/integration`；三期（W1 至 W7）、四期（多密钥平权/路由链/看板八卡等，M1 至 M4）与五期（W5 ticket 01 至 16）已合入本地 `w5/integration`；六期（W6 ticket 01 至 21）已合入本地 `w6/integration`；七期（W7 ticket 01 至 14）已合入本地 `w7/integration`；九期（W9）与十期（W10，票 01 至 77）已合入本地 `main`（票 36 的锁文件与真实 GitHub Actions 仍遗留；均未 push）。历史逐项变更见 `docs/archive/CHANGELOG-phase2.md`、`docs/archive/CHANGELOG-phase4.md`；五期变更见 §7 与 `docs/archive/CHANGELOG-phase4.md`「五期（W5）变更记录」；六期变更见 §8；七期变更见 §9（取代关系：W7 spec 收口了 W4/W5/W6 计划中与「厂商域、用户两 Tab、成员 chip 流、状态列、登录渐变低对比」相关的旧条目，历史计划文档保留原样）。

2026-11-30 review-13 至 review-15 的界面变更：客户端认证失败移入审计日志的「认证失败」Tab；上游密钥支持同位置替换；登录表单三档宽度收窄为 360/400/420；用户管理的根用户/当前账号受保护动作保留位置但禁用置灰；表格行内动作统一文案与图标，表格外的批量按钮不变。

review-16/17 的部署变更：Docker 镜像补齐 Alembic 文件；compose 透传文档开关并支持数据库连接串覆盖；新增 `SLIPSTREAM_BIND_ADDR`，默认仍只发布到宿主回环，反向代理在另一个 Docker 网络/WSL 发行版时设为 `0.0.0.0`（或宿主网关地址）并限制防火墙。

> 阅读提示：§1 是当前交付范围，§1.1 说明门禁结果怎么查（本文不复写用例数、接口数与包体数字）；§3、§6.2、§7.4、§8.3、§9.4、§10.4 是各期当时的验收记录，保留「验了什么」、不再写死数字；**§10 为九期（W9）交付段**，十期口径见 §1、§4.1 与 README。

## 1. 交付范围

| 层 | 位置 | 内容 | 验证 |
|---|---|---|---|
| 用户平台 API | `api/`（l01~l07 分层） | 管理接口全部在 `/api/v1/` 下（ADR-039，旧 `/admin` 无兼容别名）：上游渠道（多密钥平权、唯一标志 name + 可选 alias）、上游模型、公开模型（单事务整页保存 + 成员表格）、模型目标、模型测试、连接密钥（`/api/v1/api-keys`；customer self-only、admin/reseller 子树代签）、用户与层级/代理（单表全登录、无 type）、角色（admin/customer/reseller，权限矩阵 41 键）、价目（成本+倍率；缓存价挂 `upstream_model_id`）、账单（成本/营收/待补价/我的花费）、日志（含请求尝试链；正文经适配层端口；客户端认证失败单独审计，默认不进使用日志）、审计、配置版本、策略/护栏（旧裸 MCP 管理接口与页签 ticket 02 已退场，旧接口统一 410 ENDPOINT_RETIRED；ticket 03/04 / ADR-108/109 新增独立 `/api/v1/mcp/admin/*`：仅 `mcp:manage` 读取受控运行时已批准来源目录、登记/编辑默认停用的非敏感参数草稿，并通过唯一 PUT 写路由显式设置/替换/撤销域隔离 AES-256-GCM 加密的只写秘密绑定（响应、审计、日志仅脱敏元数据，无读取明文/解密接口）；ticket 05 / ADR-110 增加独立生命周期端点与迁移 0022（`cleanup_state`、`runtime_instance_ref`），仅 `mcp:manage` 可显式启用、停用、重试清理与删除：启用校验批准来源/参数/必需绑定、内部解析目标服务秘密交付隔离假实例，并要求接受回执与当前版本新鲜就绪观察；停用立即持久生效，未确认回收保持“已停用，待清理”并阻止启用；删除仅对已停用服务，先撤销全部绑定再待确认零活动实例后物理移除。默认仍未配置，仅显式纯内存 fake 模拟，不交付真实运行时/注入或工具调用；ticket 06 / ADR-111 新增默认开放 `mcp:use` 消费侧目录 `GET /api/v1/mcp/catalog`（仅活跃且当前持 `mcp:use` 的登录账号，只列当前启用/来源有效/新鲜就绪的服务与当前工具最小公开投影，无参数/秘密/内部管理态）与仅受控运行时内部服务凭据可调用的实时授权查询 `POST /api/v1/mcp/runtime/use-authorizations`（`SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN` 至少 32 可打印 ASCII 非空白，默认缺失禁用，摘要常量时间比较，与浏览器会话隔离；显式最终用户/服务/工具/调用关联标识；每次实时读当前账号/角色权限/服务/来源/新鲜观察，稳定有限拒绝类别含预留 `not_in_audience`，失败关闭、无允许缓存、不写业务状态；决策写 `authorize_use`/`mcp_use_decision` 审计且仅 `audits:read` 可查）；06 不新增表/迁移/前端页面，真实调用转发与 ticket 07 受限受众编辑仍后续交付）、用户设置/运营设置、运维状态（`/api/v1/system-status`、`/api/v1/gateway/runtime`）、真实会话登录 | 以 CI 结果为准（怎么查见 §1.1）：`pytest`、`ruff`、`smoke_api.py`、`gen_ts.py --check` |
| 认证与权限 | `api/src/l05_service/auth.py`、`rbac.py`、`l06_api/field_filter.py` | scrypt 密码、DB 会话、httpOnly cookie、登录限流；三角色 + 自建角色、41 个权限键（含独立 `mcp:manage`/`mcp:use`）、字段级金额过滤（缺键非 null）；`X-Admin-Role` 不再信任；免登录只有登录、登出、健康检查三条 | `test_auth_api.py`、`test_rbac.py`、`test_rbac_field_filter.py` |
| 基座网关适配 | `api/src/l03_adapters/` | `DataPlaneAdapter` 八方法 SPI + 业务端口 + `fake`/`mock` 测试适配器 + `agentgateway` 驱动（渲染/下发/回滚/用量拉取/遥测）；IR 在 `l02_domain/ir.py`；AG 1.8 `--validate-only` 门禁；Alembic 基线 17 表 | 契约测试 + 渲染快照 + 真实二进制校验 + 真实网关联调 |
| 管理台 | `web/`（Vite+React+TS+Tailwind v4） | 19 条路由、16 个页面模块（ticket 03 新增独立「MCP 服务」页，仅 `mcp:manage` 可见：运行时状态/来源目录/默认停用草稿，默认不配置真实运行时）：快速上手、数据看板（柱形/面积/分流三 Tab + 分流隐藏阶段 + 热力图 + KPI 卡）、使用日志（模型列两行 + 尝试链分叉图标 popover + 费用两行 + 详情抽屉；服务端筛选与搜索）、审计日志（写操作 + 客户端认证失败独立审计 Tab）、上游渠道 + 上游详情（四 Tab：连接与密钥/路由与模型/请求与响应/其他设置；逐模型测试/拉取模型/逐把密钥测试）、模型管理（上游模型/公开模型/价目三 Tab；公开模型整页编辑 + 成员编排表格）、模型试验、密钥管理（customer self-only、代签入口、复制三级回退）、用户管理（用户/角色两 Tab；受保护动作禁用置灰、原因仅在 title）、网关策略（流量策略/护栏/提示词注入/配置版本；旧 MCP 表单页签已退场）、MCP 服务（受控运行时已批准来源目录、草稿、只写秘密绑定面板与 ticket 05 生命周期观察面板：真实有效状态/待清理重试、仅可用就绪时展示完整定义指纹与工具纯文本/转义、显式确认启停删、已启用/待删除锁定编辑与绑定、错误重载；ticket 06 不新增页面，仍无工具调用/受众编辑/真实终端消费方页面；不进入策略/配置版本/网关）、用户设置（头像菜单）、运营设置（连接地址/系统参数/系统状态三分区）；弹框键盘统一、脏字段提示、全站自适应 | 以 CI 结果为准：`npm run typecheck`、`npm run lint`、`npm test`、`vite build` 与包体检查 |
| 导航 IA | `web/src/components/layout/*`（清单唯一来源 `web/src/routes.ts` → `web/scripts/routes.json`） | 侧栏四组、12 个一级导航项（ADR-041；ticket 03 增补 MCP 服务，2026-12-30 按用户要求归入配置组）：常规（快速上手/数据看板/使用日志）、配置（上游渠道/模型管理/MCP 服务）、工具（模型试验）、系统（密钥管理/用户管理/网关策略/运营设置/审计日志）；入口按权限显隐，客户见 6 项、分销商 7 项，MCP 服务仅 `mcp:manage` | `node web/scripts/route-audit.mjs` |
| 前端包体 | `web/scripts/check-bundle.mjs` | 路由级 code-split、echarts 惰性 chunk；阈值（首包、chunk 数、单 chunk、看板页）以 `web/scripts/check-bundle.mjs` 为准 | `check:bundle`（数值不在此复写） |
| 验收自动化 | `web/tests/` | `acceptance_browser.mjs`、`acceptance/w7_*.mjs`、`acceptance/ui_layout_regression.mjs`（永久浏览器几何回归）、`responsive_matrix.mjs`（八档矩阵：375 手机底 + Tailwind 五断点，1920/2560 超宽档）、`nightly_browser_audit.mjs`（夜间逐页截图、交互与几何回归报告）、`interaction_audit.mjs`、`import_lint.py`（系统边界）、`terminology_audit.mjs`（文案与现行 docs 术语）、`authz_gate.py`、`endpoint_inventory.py`、`smoke_api.py`；纯前端静态门禁与基线（`route-audit.mjs`、`list_contract_gate.mjs`、check-* 与基线）在 `web/scripts/`；`docs/ACCEPTANCE.md` 为人工核对清单 | 以 CI 与 `verify` 结果为准 |
| 实验结论 | `docs/experiments/P0-RESULTS.md` | E1~E20：重试、热加载、健康、internal/404、failover 打平、sqlite 日志表、P2C 同层选路、transformations 头体改写、预算语义、keyHash、额度桶、retry 支持面、OTel 逐次尝试、多密钥展开/conditional 首条独占（E14 至 E20 详见 P0-RESULTS 与 CHANGELOG-phase4） | 隔离实例实测，全程未碰生产 AG |
| 文档 | `docs/` 与仓库根 | README、CONTRIBUTING、SECURITY、GLOSSARY、api-contract、DELIVERY、DECISIONS（ADR-001 至 ADR-109）、SYSTEM-BOUNDARY、DATA-MODEL、contracts/*、ACCEPTANCE、UI-DESIGN-SPEC、DESIGN、AGENTS、plans/w10-*、archive/（历史归档）、CONTRIBUTING.md | - |

### 1.1 门禁与验收结果以 CI 为准

本文不再手写门禁结果、用例数与接口数：这些数字每次提交都会变，写死必然过期。要看当前结果，用下面几条：

- 本地一条命令：`bash verify.sh`（Linux/macOS）或 `powershell -File verify.ps1`（Windows）；`--fast` 是提交前快速档，`--full` 追加 PostgreSQL 与真实网关二进制项，`--perf` 追加性能基准（`--report-only` 只出报告）。逐道门禁的含义与修法见 `CONTRIBUTING.md`。
- 用例数：`cd api && python -m pytest`（只认退出码，终端可能不打印统计行）；前端 `cd web && npm test`。
- 接口数与路径：`python api/scripts/gen_ts.py --check` 校验生成物，当前接口清单就是 `docs/api-contract.md` 末尾的自动生成段（全部 `/api/v1/`）。
- 冒烟：先 seed 并起自己的实例，再 `python api/tests/smoke_api.py --base <自己的实例地址>`（不传 `--base` 会报错退出，不默认连接任何固定端口）。
- CI：推送到 `main` 与每晚定时各跑一遍（`.github/workflows/ci.yml`，ADR-043），结果以那次运行为准；分支合入前的把关靠本地 `verify`。

### 1.2 W10 三地址改造（2026-12-02，票 04）

- **三个地址各归其位**：`gateway_base_url` 保留公开接入，只给客户端 `/v1` 与连接信息；`gateway_internal_url` 给平台模型测试、模型试验、上游模型测试；`gateway_admin_url` 给探活与下发确认。管理地址永不回退公开地址；`SLIPSTREAM_AG_ADMIN_ADDR` 绑定地址不展示、不出现在设置页/客户接口/地址快照。
- **地址不产生配置版本**：保存只写运营设置、只校验 URL 语法，不渲染配置、不触发下发；`GET /api/v1/settings/addresses` 返回三项的 value/effective/source。
- **升级兼容**：新增 `api/tests/integration/test_gateway_address_migration.py`，覆盖 `0006`→head、`0007`→head 与回退 0006；原 `gateway_base_url` 保留，`gateway_internal_url`/`gateway_admin_url` 为空串并按回退链解析。与既有迁移测试合跑：`cd api && .venv/Scripts/python -m pytest tests/integration/test_gateway_address_migration.py tests/integration/test_log_search_migration.py -q` （结果以本地/CI 退出码为准，本文不写死数量）。
- **真实网关门禁**：`api/tests/real_gateway/test_gateway_addresses.py` 共 7 个场景：来源快照、运行态探活走保存的管理地址、下发确认走管理代理并核对真实 `/api/config/effective` 与客户端 200/404、模型测试走保存的内网地址、模型试验 SSE 流走保存的内网地址（`test_playground_stream_uses_the_saved_internal_address`）、内网地址回退公开地址，以及部署层场景：设置清空时按 `SLIPSTREAM_AG_ADMIN_URL` 解析并探活（测试把该变量指向本地真实 AG 的管理接口，经记录代理转发，等价于 compose 的部署值）。命令：`cd api && AG_BINARY=<agentgateway.exe> .venv/Scripts/python -m pytest tests/real_gateway/test_gateway_addresses.py -q`；无 `AG_BINARY` 或文件不存在时直接失败，不静默跳过；compose 的管理地址仍由 `api/tests/unit/test_deploy_assets.py` 做静态断言。
- **未覆盖/剩余风险**：真实网禁用本地真实 `agentgateway` + 记录代理/诱饵，不覆盖 DNS、TLS、反向代理、NAT/防火墙；后台探活用手动 `probe_once()` 触发，未等 15 秒定时器（provider 与状态回写仍是真实路径）；**未做 Docker Compose 实机启动**，部署层行为由「真实测试注入部署变量 + compose 静态断言」覆盖，而不是 live compose。
- **部署参数需确认**：公开地址按客户端实际可达的域名/端口填写（反向代理后填 `https://域名`，系统自动拼 `/v1`）；平台与网关分离时内网地址指到平台能拨通的 `/v1` 基址；管理地址指到管理接口的可拨基址；确认 15000 不发布到宿主机，且只有受信网络能访问管理面。
- **关闭管理探测**：设置页的管理地址值不接受 `off`（按非法基址拒绝）；要彻底关闭，把部署的 `SLIPSTREAM_AG_ADMIN_URL` 设为 `off`（来源为 disabled、不发起任何请求），并让管理绑定保持 `off` 或不通。

## 2. 怎么跑（Windows 单机）

```powershell
# 1) 演示数据（幂等；已有数据时加 --keep 会主动拒绝覆盖）
cd api
$env:PYTHONPATH="src"; python scripts/seed_demo.py

# 2) 用户平台（管理台后端；启动时自动建库并迁移到最新表结构）
$env:PYTHONPATH="src"; python -m uvicorn server:create_app --factory --host 127.0.0.1 --port 3700 --no-server-header

# 3) 管理台（单端口：构建产物由用户平台 3700 同源托管）
cd web
npm run build          # 产物 web/dist；用户平台启动时自动挂载（先构建再启动）
# 打开 http://localhost:3700
```

- **结构升级范围**：Alembic 基线从 17 张表起（ADR-032），基线之前没有旧表结构的升级脚本；删掉库文件（默认 `api/.data_store/slipstream.db`）后重跑 seed。W10 基线之后的库由启动时的 `alembic upgrade head` 升级；2026-12-02 已验证 `0006`、`0007` 库升到 `0008`（原公开地址保留、新地址列为空）。
- **W13 日志结果分类回填（0012 之后跑一次）**：迁移 0012 给 `gateway_usage_events` 加 `result_kind` 列，列上带服务器默认值，历史行先读成空串（日志列表里就是「未归类」）。升级到最新表结构后跑一次回填，把历史行按 ADR-053 的规则算好分类：

  ```powershell
  cd api
  python scripts/backfill_log_result_kind.py        # 只补空值（默认）
  python scripts/backfill_log_result_kind.py --all  # 全量重算（升级基座网关后修错）
  ```

  脚本每批 5000 条按 `(started_at_ms, event_id)` 往后走，读 `request_attempts` 里该关联键的尝试链算分类。默认**只补空值**：`result_kind` 为空的行才写，已分类的行原样保留（只计数、不覆盖），所以可以重复跑：第二遍会输出「扫描 N 条，更新 0 条，保留已分类 K 条」。这条默认口径同时挡住尝试链保留期比用量事件短的问题：靠尝试链判出来的分类，重跑时不会被算回空串。结束时打印四类（不归类 / timeout / client_abort / upstream_error）各多少条，以及「对不上任何样例、靠兜底归到上游错误」的报错原文分布（只统计这一遍真正重算的行）；升级基座网关、错误措辞变了以后用 `--all` 显式全量重算（连已分类行一起覆盖，代价是尝试链已过期的行会退回不归类），再看这个分布就知道新措辞有没有被样例覆盖。数据库不在默认位置时用 `--database-url` 指定（默认取系统参数里的 `database_url`）；某批失败会以非零退出码停下，修好目标库重跑即可接着做完。
- **演示数据规模**：见 api-contract §6 与 seed 脚本输出，本文不复写行数。
- **登录**：演示数据把 `admin` 口令设为 `admin`（`SLIPSTREAM_DEMO_ADMIN_PASSWORD` 可覆盖，其余演示账号同密码）；不跑 seed 时用 `SLIPSTREAM_ADMIN_PASSWORD` 引导账号（默认 `admin`）。除登录、登出、健康检查外的 `/api/v1/*` 全部要求会话。
- **端口**：管理台与用户平台同为 **3700**（单端口：`web/dist` 由用户平台同源托管，不再单独起前端端口）；仅本地 HMR 可选 `cd web && npm run dev`（5173，vite 代理 `/api/v1`、`/api` 到 3700）；基座网关 **3600**；旧的 agentgateway（3691 / 19004-19006）**未做任何改动**。W10 起 3700 默认只绑本机：Docker 里 `docker-compose.yml` 只发布到 `127.0.0.1`，远程访问经反向代理（README「Docker 部署」有 nginx 与 Caddy 最小示例，含 HTTPS）；基座网关自带的管理、指标、就绪三个监听默认 `127.0.0.1:15000` / `127.0.0.1:15020` / `127.0.0.1:15021`（Docker 里 `0.0.0.0:15000` 只在容器网络内、不发布，另两个 `off`）；遥测接收端默认 `127.0.0.1:4318`，Docker 里绑 `0.0.0.0`、推送目标是用户平台容器 `http://app:4318`，共享令牌默认是占位值，上线前必须换。
- **主机名**：管理台与 API 必须同主机名（都用 `localhost`）；混用 `localhost` 与 `127.0.0.1` 会因 SameSite=Lax 不带 cookie。

## 3. 验收证据（二期当时，历史记录）

本节只保留「当时验了什么」，不复写数字；当前结果见 §1.1。

- 后端：`pytest`、`ruff check`、`smoke_api.py` 全过，覆盖单端口 SPA 托管、overview 与 margin 同窗口口径、has_api_key、登录/退出/限流/未认证 401、设置往返、审计筛选、账单/看板/模型管理。
- 前端：`tsc --noEmit`、`eslint src --max-warnings 0`、`npm run build`、`check:bundle` 全过；包体阈值由 `check-bundle` 把关，不在此复写。
- UI 基础层与组件原语化：`check-ui-foundation` 全过；`4826e50` 把 17 个文件里的原生控件与手写 tabs/分页/主题卡统一到 `components/ui`，规范见 `docs/UI-DESIGN-SPEC.md` 0.3 第 2 条与根目录 `DESIGN.md` 第 19 节。
- 路由审计与全站交互审计全过（逐控件操作，当时无硬失败；软问题均为审计自身操作引起，证据在 `web/tests/.logs/interaction/`，不入库）。
- 单端口部署与浏览器端到端验收全过：深链 200 HTML、静态资源 200、未知路径保持 JSON、登录与权限、策略/护栏/MCP、上游详情、模型试验、看板与价目逐页检查。
- 当时发现并修掉的真缺陷（保留原始描述）：价目管理成本输入框每敲一个字符丢焦点（DataTable 把行内函数型 cell 当组件类型渲染，React 卸载重建单元格）；表格页切时间范围/筛选时主线程卡死（data 引用不稳定触发 TanStack Table 行模型同步死循环）；`POST /admin/config/apply` 502（配置目录相对路径被 agentgateway 二次解析）。
- seed 幂等由测试覆盖（连续两次 seed 计数一致）。旧 priority 语义与多密钥迁移脚本已随十期重建库策略删除（ADR-032），旧库按 README「旧库升级」重建。

## 4. 已知限制（如实记录）

1. **请求级重试默认关闭、可按策略开启（ADR-024/M3 取代早期「AG 1.7 零重试」结论）**：网关策略页可开「请求内重试」+「健康标记与驱逐」，`retry.codes` 含 4xx 时必须成对配置 `health.unhealthyExpression` 与 `eviction.consecutiveFailures≥1`（保存前校验 + 渲染层兜底），关闭即回默认透传。边界：流式首字节后中断不切换目标；`request_logs` 仍 1 请求 1 行（尝试链另存 `request_attempts`）。
2. **同层路由**由 AG 的 P2C 决定（健康 + 延迟 EWMA），用户平台只配 failover 的 priority 分层与 weighted 权重；不支持“轮询/最小连接”的假实现（ADR-012/014）。
3. **旧裸 MCP 通道已退场（ticket 02 / ADR-107）**：MCP 不再是策略文档、GatewayIR、适配器能力或基座网关渲染配置；旧 `/api/v1/mcp-servers` 接口只返回 410 `ENDPOINT_RETIRED`，前端无 MCP 页签/表单。历史 sqlite/仓库中的旧 MCP 定义由 migration 0019 清为不可展示墓碑；受管 MCP 的启用/停用/清理/删除由 ticket 05 独立生命周期面提供，但默认仍未配置，仅显式纯内存 fake 模拟，没有真实受控运行时、真实注入/工具调用；ticket 06 / ADR-111 交付默认开放的 `mcp:use` 消费侧目录与受控运行时实时授权查询（仅独立运行时服务凭据可调、显式最终用户、每次实时权威、失败关闭、无缓存、审计可追溯、预留 `not_in_audience`），不新增前端页面、不实现真实调用转发或 ticket 07 受限受众编辑。
4. **`/api/v1/reports/trend` 是遗留日桶端点**（`metric + range` 7d/30d/90d，未知值回退 30d）；v2 看板与报表走 `/api/v1/reports/timeseries` 等端点，支持任意区间（today/24h/7d/30d/365d）与 `from_ms/to_ms` 自定义窗口、`bucket=auto` 小时/日桶；桑基 flow 与 overview 金额已跟随时间窗。
5. **前端包体**：已做路由级 code-split，阈值由 `web/scripts/check-bundle.mjs` 单独把关（首包、chunk 数、单 chunk、看板页四项），超了门禁就红；数值不在此复写。
6. **上游密钥不回显**：`GET /api/v1/upstreams/{id}/keys` 只回 masked/key_suffix，明文只在创建/轮换时返回一次；密钥组存在 `upstreams.keys_json`，列表用 `has_api_key` 与 `key_count`。连接密钥（后端 `/api/v1/api-keys`）才有 `sk-...abcd` 掩码 + 审计化 reveal。
7. **控制台会话固定 7 天绝对过期（无滑动续期、无续期提示）**；生产必须设 `SLIPSTREAM_COOKIE_SECURE=1` 并置于 TLS 之后，开发环境默认允许 http。
8. **字段级权限是“缺键”不是 null**：无 `billing:cost` 时成本/毛利键消失，无 `billing:spend` 时花费/余额键消失；前端必须按键存在性判断，不能把 null 当无权限。
9. **可用性并入模型管理**：没有独立“可用性”页；**措施只属上游模型**（ADR-025），公开模型只有启用/关闭。上游模型行内一个「冷却」按钮，弹窗内切单次/周期两种模式，冷却中显示「解除」；周期规则在抽屉内紧凑编辑，不做完整排期日历；后端 daily/weekly/monthly 周期冷却与 `/api/v1/availability-rules` 的 POST/GET/PATCH/DELETE 完整保留，seed 为 2 条可用性规则（关闭 + 一次性冷却，无排期窗口）。**单次与周期互斥**（409，ADR-027）：解除只删一次性托管规则，命中周期窗口只跳过当前窗口、周期规则保留；公开模型冷却写操作返回 422。
10. **二期裁定不做**：组合（combo）编排、审计员角色、单条日志导出、TTFA 指标、表格过度分列；公开模型价只读展示，不给成员单独改价。
11. **自带 Docker 部署里尝试链的默认断点（W10）**：基座网关默认把遥测推到 `127.0.0.1:4318`，在 Docker 里这是它自己容器的回环，用户平台收不到，使用日志的尝试链会是空的。仓库的 `docker-compose.yml` 已把 `SLIPSTREAM_AG_TRACE_HOST` 设为 `http://app:4318`、接收端绑 `0.0.0.0` 并设共享令牌，按仓库文件部署即可；独立部署、自己拼的编排或旧版 compose 没有这三项，必须显式设置。修复前后的对照实测已做（票 38，2026-11-26）：回环时 `request_attempts` 4→4，改 `http://app:4318` 后 4→5；证据在 `.scratch/system-overhaul/evidence/t38-probe/`（不入库）。

### 4.1 十期（W10）已知边界

1. **余额停用有滞后**：用量默认每 10 秒回流一次（可在运营设置调整），余额跨过停用线后会有一个回流周期的滞后。
2. **停用后客户端只收到 401**，与密钥写错无法区分：基座网关给不出「余额不足」这个原因。
3. **待补价是事后补扣**：没有价格的请求先放行，补上价格并生效后按新价格补扣，不阻止调用。
4. **基座网关原生预算不当余额用**：用户平台账本才是权威，基座网关只留 localRateLimit 做单实例实时兜底。
5. **基座网关日志不记「是否流式」**：界面按首字延迟推断，推断不出的按非流式算。
6. **图片类调用在基座网关 1.7.0 不记词元**（历史事实；1.8 未单独验证）：这类流量没有用量、账本覆盖不到，模型行需要提示。
7. **用量游标在基座网关重启清库时可能跳过事件**：按静态代码推断，回归用例补齐后再定论。
8. **基座网关上游溢出缺陷（AG 1.7 实测，1.8 未复验）**：遇到某些上游限流时间会崩溃（SystemTime overflow），生产应选备上游兜底。
9. **看板首开耗时（W13 票 106 实测修订，2026-12-06）**：隔离站点、100 万事件基准库、1440×900、7 次取中位数。冷首开（隔一个用量回流周期以上再打开）：八张指标卡出数字 6590.3ms、页面可操作 6590.9ms；热打开（缓存还在时）：八卡 740.0ms、可操作 2483.9ms。慢在两个根因：① `overview` 与 `margin` 把 `Date.now()` 的毫秒值直接当 `from_ms`/`to_ms`，缓存键每次都不同，必然重算（冷 3101.1ms / 热 1961.1ms；键稳定的 timeseries / latency / heatmap 热态约 53 至 55ms）；② `margin` 路由没接报表缓存（`api/src/l06_api/routers_billing.py:42`）。W13 票 99 给看板加了 `overview` 调用，真实管理台是 6 个报表请求（不是 4 个）。只把测量侧请求参数改成固定毫秒窗、不改产品做对照：热打开可操作 745.9ms、四请求并发 69.7ms、六请求 238.4ms。结论：把 `overview`/`margin` 的缓存键稳定下来、给 `margin` 接上缓存，就能满足「同一回流周期内重复打开 ≤1 秒」；冷首开压到 1 秒内要另做按天预聚合表，工程量大，未排期。旧文写的「冷首开约 2.6 秒」「四请求并发约 26 毫秒」与实测不符，已删。

## 5. 范围外 / 后续

1. **十期前无 Alembic 标记的旧库不提供结构升级**：按 README「旧库升级」删库重建（ADR-032）；不写基线前的旧表结构迁移脚本（W7 起也没有厂商表可迁）。W10 Alembic 基线之后的库（含 `0006`/`0007`）由 `alembic upgrade head` 升级。
2. **（可选）** 把用户平台迁到 WSL 中的项目目录运行，Windows 侧只留基座网关。

总纲第 7 节明确不做的事（不做，不是待办）：两机部署/单容器；跨进程限流、基座网关监听鉴权、二进制哈希校验、首登强制改密、主密钥自动生成；接口幂等键表、通用撤销、会话续期提示与表单保留；原生成本目录、独立日志导出界面。远期再评估项见 `docs/plans/w10-system-overhaul.md` 第 7 节。

## 6. 三期交付段（2026-11-19，重构收口）

三期 = 病根修复（W1）+ 全站页面重构（W2 至 W5）+ 清理与浏览器验收（W6），已合入本地 `main`（未 push）。路由收口为 **26 条 = 16 功能页 + 登录 + 404 + 8 旧入口重定向页**；侧栏 4 组、**15 个一级入口 + 运营设置 3 个二级分区 = 18 个导航项**（清单唯一来源 `web/src/routes.ts` → `web/scripts/routes.json`；**五期已收口为 27 条 = 17 功能页 + 登录 + 404 + 8 重定向，侧栏 15 个一级入口，见 §7**）。逐批变更见 `docs/archive/CHANGELOG-phase2.md` 后续提交与 `docs/archive/FRONTEND-PLAN.md` 各工位「已完成」标注。

### 6.1 功能摘要

| 批次 | 内容 |
|---|---|
| W1 病根修复 | 用量补延迟三字段 + 连接密钥 last_used_at 批量前推；报表六接口 SQL 化（分位/时区/fx）；timeseries 多指标；overview 增 error_count/active_minutes/缓存两列；延迟四分位；日志排序 + 词元 + user 双匹配 + status:4xx；api-contract 全面重对齐 |
| W2 看板 + 日志 | 看板六卡新口径（请求/词元/费用/成本毛利/延迟/RPM·TPM）、区间 7 预设 + 自定义、热力图行虚拟化（30d+ 行内滚动）；日志筛选/排序/列显隐/详情抽屉（正文需开关） |
| W3 上游 + 模型 + 价目 | 上游渠道列表 + 整页编辑器（连接与模型/路由与模型/请求与响应/其他设置四 Tab；三期时第二 Tab 名为「路由与映射」）；模型管理双 Tab 行内可用性 + 批量操作 + 列显隐；价目管理成本/倍率可编辑 + JSON 导出/导入（ADR-020） |
| W4 密钥 + 用户 + 角色 | 连接密钥（掩码常驻 + 审计化 reveal + 一次性明文弹窗 + 签发入口）；用户管理 API 用户/控制台账号两 Tab（ADR-019）；角色管理权限矩阵（41 权限键） |
| W5 策略 + 审计 + 配置 + 设置 | 网关策略合并页（当时为流量策略/护栏/MCP 三表单页签，validate→保存→apply→版本留档；其中旧 MCP 页签已由 ticket 02 / ADR-107 退场，现为流量策略/护栏/提示词注入/配置版本）；审计；配置版本；用户设置/运营设置；登录/404 |
| W6 清理 + 验收 | 后端：conftest 临时目录进程隔离、契约补录（缓存词元/上游改名可选/可用性窗口跳读）；前端：ENDPOINTS 归并、死代码删除、mock 补桩、术语 error 档；浏览器：26 路由/32 URL 逐页四查 + 七流程端到端（三期口径；五期为 27 路由/33 URL，见 §7） |
| W7 迁移终版（M1 至 M4） | 渲染层迁移落地 ADR-024 混合形态（gateways + llm.gateways + 顶层 policies[] 的 internal/llm:request 重试）；网关策略页「请求内重试 + 健康驱逐」配置面（M3）；日志检索与摄取管线 SQL 化（P2-7/8）；终版全量回归与文档收敛 |

### 6.2 门禁与验收（2026-11-19 三期当时，历史记录）

三期当时后端 ruff、pytest、分层检查、前端六道门禁、术语严格模式、Playwright 浏览器验收全部通过；具体数字不再复写，当前结果见 §1.1。

- 浏览器验收覆盖：26 条路由展开 32 URL 逐页四查（首屏/空态/错误态/交互），加七条流程（建上游到下发、建用户到签发密钥、日志筛选排序、看板连点、价目导出导入回环、危险三档与周期冷却、强制 500 降级）。
- 流程七（ADR-024/M3 配置面）：开「请求内重试」，4xx 未配对健康驱逐时保存被禁用并提示，配对后保存下发，渲染出现 `internal/llm:request` + `gateway-retry` + `unhealthyExpression`，真实 AG 加载后 mock 主目标 500 重试切备成功，关闭后回默认透传。
- 验收中发现并修复的真 bug：①Dialog 内 Select/Dropdown 被遮罩拦截点击（`--z-popover` 40→60，弹层浮在 modal 之上）；②启用/解除冷却前端先删周期规则导致窗口跳过失效（删除 clearPeriodicCooldowns，语义归后端）；③连接密钥签发 body 缺 `user_id` 必填字段；④test_availability 五个窗口用例在 UTC 02:00-04:00 运行时机钟依赖偶发失败（冻结服务时钟于用例窗口内）。

### 6.3 部署注意（生产必读）

- **必须覆盖 `SLIPSTREAM_ADMIN_USERNAME` / `SLIPSTREAM_ADMIN_PASSWORD`**（ADR-019 引导）：默认 `admin / admin` 仅本地演示；生产首次启动前必须设置，否则控制台入口是公开弱口令。配置可写在系统环境变量或仓库根/启动目录的 `.env`（`.env` 已随 hotfix 提交），优先级为系统环境变量 > `.env` > 默认值。`seed_demo` 的演示账号密码另由 `SLIPSTREAM_DEMO_ADMIN_PASSWORD` 控制（默认 `admin`）。
- 控制台会话固定 7 天绝对过期（604800 秒，无滑动续期、无续期提示）；生产置 `SLIPSTREAM_COOKIE_SECURE=1` 并置于 TLS 之后，管理台与 API 必须同主机名。
- 单端口：先 `cd web && npm run build` 再启动用户平台 3700（spa.py 同源托管 `web/dist`，深链回退 index.html）。
- **后台任务随 app 启动**（`l07_jobs`，进程内 `JobRunner`）：增量用量拉取 / 冷却到期重渲染 / 账本对账三项共享默认间隔 `SLIPSTREAM_JOB_INTERVAL_SECONDS=60`；请求日志留存清理（ADR-021）每日执行一次，按 `log_retention_days` 删除基座网关 `request_logs`/`request_log_payloads` 旧行（用户平台账本与用户平台数据一律不删）。每日状态检查（W6 票08）每日执行一次：比对活跃配置的配置文件哈希（活跃配置 artifact 的 sha256，ADR-038）与基座网关侧的当前配置事实（问运行态；拿不到就报「未知」，不误报）、后端版本与前端构建 `app-version` meta（vite 构建注入）；不一致经 `GET /api/v1/system-status` 推给通知中心，同一问题 24 小时内去重（去重状态与提醒持久化在 settings 单行，重启不失效），恢复后再次提醒。**启动命令用组合根入口**：`cd api && uvicorn server:create_app --factory --port 3700`（ADR-010 禁止 l06 import l07，接线在 `api/src/server.py` 组合层完成；`l06_api.app:create_app --factory` 仍可用但不带任务）。置 `SLIPSTREAM_JOBS_ENABLED=0` 可整体停用（例如任务改由独立 worker 跑：在 worker 入口里调用 `l07_jobs.wiring.build_runner(session_factory).run_forever()`）。多副本部署时只应有一个进程开启任务，否则同一游标被重复拉取（幂等，但浪费）。
- **部署边界（W10 票 37 与票 38）**：用户平台的 3700 只发布到宿主回环，对外经反向代理并配 TLS（README「Docker 部署」有 nginx 与 Caddy 最小示例）；要直接暴露时去掉 compose 里的 `127.0.0.1:` 前缀，并设 `SLIPSTREAM_COOKIE_SECURE: "1"`。基座网关自带的管理（15000）、指标（15020）、就绪（15021）三个监听由 `SLIPSTREAM_AG_ADMIN_ADDR` / `SLIPSTREAM_AG_STATS_ADDR` / `SLIPSTREAM_AG_READINESS_ADDR` 决定（原生默认 `127.0.0.1`；Docker 默认 `0.0.0.0:15000`、`off`、`off`，三者都不发布）；管理接口没有鉴权，不要发布到宿主机。遥测用 `SLIPSTREAM_AG_TRACE_HOST` / `SLIPSTREAM_AG_TRACE_BIND` / `SLIPSTREAM_AG_TRACE_TOKEN`：Docker 默认 `http://app:4318` / `0.0.0.0` / 占位令牌，上线前必须把令牌换成随机值（占位值等同公开）；非回环绑定又没配令牌时用户平台拒绝启动；改令牌或推送目标后要重新下发。用户平台只支持单进程，`--workers` 或多副本会被配置目录上的单进程锁拒绝。

### 6.4 三期已知边界

1. **请求内重试默认关闭，可按策略开启**（ADR-024/M3 取代早期「AG 1.7 零重试」结论）：网关策略页可开「请求内重试」+「健康标记与驱逐」；`retry.codes` 含 4xx 时必须成对配置 `health.unhealthyExpression` 与 `eviction.consecutiveFailures>=1`（保存前校验 + 渲染层兜底），关闭即回到默认透传。边界：**流式响应首字节后中断不切换目标**；**request_logs 仍 1 请求 1 行**（无尝试级日志，重试不产生额外行）；同一层内仍是 P2C 概率选路。
2. **image 类型上游模型不记词元**：无法计费，模型管理行内提示「AG 不记词元」。
3. **请求/响应正文日志默认不落库**：日志库引导已缺省化：未配置时渲染层仍产出 `config.logging.database.url`（AG 库默认文件名 `ag-data.db`）且 `llm=metadata`，新库开箱即有用量/请求日志数据源；运营设置开 `ag_access_log_llm=full` 才记录正文（metadata 默认，仅元数据），正文随留存周期清理。
4. **日志接口类型 join 为前端实现，upstream-models 列表 200 条分页上限**：模型列表接口本身分页上限 200 条；请求日志的名称回填由前端按页内 id 自行 join。
5. **热力图 30 天以上档位行内滚动**：行虚拟化（30d+ 行内滚），非整页展开。
6. **审计时间筛选未做**：审计其余筛选（动作/操作者/对象）可用，时间范围筛选待后续。

**ADR-024 混合形态（终版落地）**：渲染层迁移最初按 AG 1.7「完整形态」（`gateways` + AI 组）设计，但 1.7 的路由只能匹配 path/method/query/header/host，**读不到请求体里的 model**，一个 route 只对应一个 AI 后端，AI 组也没有 weight：若全部公开模型走同一路径/body，无法区分模型，会塌缩到同一后端并丢失各模型的 failover 链与健康策略，因此简化的「纯完整形态」被推翻。终版采用混合形态：模型路由与 failover/weighted/conditional 仍由 `llm.models`/`llm.virtualModels` 表达；网关面迁到 `gateways` + `llm.gateways`；请求内 retry 以顶层 `policies[]` 挂到内部路由 `internal/llm:request`。强制项：每个上游必须带自己的 `apiKey.file`（否则 AG 会把客户端 Authorization 透传到上游）、baseUrl 必须是绝对 http(s)、https 上游渲染 `models[].tls.hostname`。金样 `api/tests/contract/fixtures/ag_1_7_full_config.yaml` 由真实 1.7 二进制 `--validate-only` 校验。

## 四期交付注记（2026-11-20，详见 docs/archive/CHANGELOG-phase4.md）

1. **多密钥平权（ADR-026）**：每把上游密钥 = 一个独立 AG 上游（`{model}#k{seq}`，E18 形态）；failover/weighted 下密钥级平权分流（P2C 概率性，非均匀），**conditional 模式密钥平权不生效（E20）**：每目标仅用第一把密钥且成员编排有提示；按上游密钥分账不可得（request_logs 只记最终上游）。
2. **主密钥概念废除**：is_primary/镜像/主密钥轮换端点全部退役；空上游非法（创建 422 + 删最后一把 409）。每把密钥的“替换”是 ADR-047 的同位置换值，不引入主备概念。多密钥迁移触发路径：**旧库**当时跑 `api/scripts/migrate_multikey_v2.py`（dry-run 默认；`--apply` 把镜像转成首把密钥行、清空镜像、写 `multikey_semantics=v2`）；该脚本已在 W7 清理时删除，**新库**无需执行（`init_db` 建库即带 `upstream_keys`，seed/CRUD 只写密钥行），旧库直接用 W10 基线重建。
3. **表格与分页规范（规范 6.2、6.4、7.7、15.4 与 `DESIGN.md` 第 10 节）**：大表表体内部滚动+撑满页底+最小高度、操作列冻结右侧、头身对齐一致、凡表必有列设置；分页 nav 必须 `position:relative`（sr-only 逃逸 ICB 会顶高 html scrollHeight 酿成全站窗口滚动空白，见 §4 红线）。
4. **语义色=分位数锚定**：日志首字/耗时按当前窗口 `all` 块分位动态着色（≤P50 绿/≤P95 黄/>P95 红），非固定阈值；旧后端无 all 块时降级中性灰。
5. **模型参数来源**：models.dev 每日自动+手动兑入（只填空、手改永不覆盖、USD 进价按 fx_snapshots 折 CNY、无汇率 skip）；代理用户经 `GET /admin/my/models` 查参数（零金额键）。
6. **路由链（适配器遥测，ADR-028）**：E19 证实 AG 1.7 逐次尝试上游身份只能经 OTel Traces 获得；该采集收进 AG 适配器私有实现（loopback OTLP 接收器 + AttemptSink），系统只存归一化 `request_attempts`，不再有系统级接收器/trace_spans/tracing 策略配置。accessLog upstreamCalls 在 1.7.0 静默失效。
7. **conditional × 多密钥为受限组合**（E20/D2）：渲染不展开密钥、兜底至多 1 条且必须末位（AG 硬校验）、成员编排有提示。
8. 看板 8 卡（缓存/RPM/TPM 自六卡拆出，**只拆不加**）、峰值=窗口内单分钟最大值；热力图 30D 按周/365D 按月（13 行，跨年加年份前缀）。

9. **路由链已实现（ADR-028 重构，2026-11-20）**：AG 适配器在 `l03_adapters/agentgateway/telemetry.py` 内私有实现 OTLP/HTTP 采集（默认 loopback 127.0.0.1:4318，绑定失败降级；W10 起推送目标、接收绑定与共享令牌可配，见 §6.3）→ 解码后归一化为 `RequestAttempt` → 系统表 `request_attempts`（幂等）→ `GET /admin/logs/{event_id}/attempts` → 日志详情「路由链」时间线（每轮上游/状态码语义色/耗时/错误）。边界：AG 1.7 只 push OTLP（系统仍会多一个适配器内部 loopback 端口）；历史 trace_spans 不迁移；事件在采集端宕机期间丢失。

## 7. 五期（W5）交付段（2026-11-21 收口）

五期 ticket 01 至 16 已合入本地 `w5/integration`（未 push），本票（ticket 17）做文档/契约/术语/ADR 收口；ticket 18 负责全站浏览器验收。ADR 范围扩到 **ADR-001…028**（新增 ADR-027「冷却互斥与解除语义」；ADR-028「追踪归适配层」已取代 M5 系统级 OTLP/span 方案）。

### 7.1 能力摘要（按票）

- **01 看板分流**：分流桑基图支持图例隐藏阶段，隐藏由后端 `collapse` 按完整五段路径投影重算（守恒、至少 2 段），前端删除旧 splice。
- **02 可用性**：上游模型行内单按钮「冷却」双模式（单次/周期）；单次与周期互斥 409（ADR-027）；解除只删一次性规则、周期窗口只跳过当前窗口；公开模型无冷却（写操作 422）；写后立即下发。
- **03/04 日志**：模型列两行（公开模型 / 请求模型 → 上游模型，第二行带渠道前缀 `qianxin/deepseek-flash-internal`；模型不一致提示里的「请求：」「应答：」同），新增「N 次尝试」popover 与尝试链（ADR-028）；费用两行（计费/成本）；日志行新增 `requested_model / attempts_count / has_attempts / last_failure_status / last_failure_error_type / last_failure_error_message`（服务层只回事实字段，错误摘要由前端唯一拼装）。
- **05 模型探测**：五期口径为上游模型逐模型主动探测（串行、单模型 20s、不落库）；W9 已改为经基座网关的模型测试（见 §10）；与「模型拉取」`discover-models` 术语分工。
- **06 表格**：操作列 `sticky right-0` 冻结、头身对齐一致、行节奏统一（`lib/table-columns.ts` 单一来源）。
- **08 数字口径**：计数/词元/TPM/尝试次数千分位整数、RPM 两位、百分比一位、金额两位（`lib/format.ts` 单一来源）。
- **09 语义色/脏标记/toast**：语义色五档 token + `ACTION_TONES`；`dirty-fields` 原语与字段级脏标记；toast 统一 3s/右上 80px/最多 3 条。
- **10 看板八卡**：请求量/词元/缓存/费用/成本·毛利率/平均输出速度/RPM/TPM，八卡八形 + 图标单一来源。
- **11 上游模型抽屉**：100vh 右侧抽屉、内部滚动、固定底栏、脏标记，760 至 860px 自适应。
- **12 公开模型单事务**：公开模型保存改单 `PATCH`（基本字段 + routing_mode + enabled + targets 一次提交），旧 `PUT .../targets` 删除、无别名；双权限（`public_models:write` + 条件 `model_targets:write`）。
- **13 公开模型单页**：列表「编辑」进入 `/models/public/:id` 单页三段（页头 + 基本信息 + 成员编排 + 底部唯一保存），失败回滚并保留输入。
- **14 成员 chip**：成员编排改分层 chip（按 priority 分层、conditional 末位兜底、候选按上游分组搜索、成员脏标记）。
- **16 多密钥收口**：`is_primary` 死列幂等 DROP；apply 成功后按本次 `key_files` 白名单清理受管 `keys/*.key`（失败仅告警）；conditional×多密钥只展开首把（E20 既定裁决）。

### 7.2 破坏性变更（无兼容别名）

1. **删除 `PUT /admin/public-models/{id}/targets`**：targets 随公开模型单页 `PATCH` 一次提交（ticket 12）。契约生成物 `web/src/generated/contract.ts` 同步删除，无残留。
2. **删除 `GET /admin/traces/{trace_id}`** 与系统级 tracing 配置面/OTel 接收器/`trace_spans` 表：路由链改 `GET /admin/logs/{event_id}/attempts` + `request_attempts`（ADR-028）。
3. **删除 `upstream_keys.is_primary` 列**与「主密钥/轮换」端点：旧库启动时幂等 `ALTER TABLE ... DROP COLUMN`（ADR-026 补记）。
4. **旧入口删除而非重定向**：`/bills` 随账单页移除（ADR-023，三期已做，此处列全）；`/cost`、`/revenue`、`/unpriced` 不存在。五期时保留的八条旧入口重定向（`/settings`、`/ops-settings`、`/upstream-prices`、`/downstream-prices`、`/admins`、`/policies`、`/guardrails`、`/mcp`）在十期只留前两条，其余六条已删除（ADR-041）。

### 7.3 新端点 / 新字段

- `POST /api/v1/upstreams/{id}/models/probe`：五期模型探测（权限 `upstream_models:write`；串行 20s；不落库）；W9 语义见 §10。
- `GET /api/v1/logs/{event_id}/attempts`：请求尝试链（升序 attempt；空记录 200 空列表）。
- `GET /api/v1/reports/flow?collapse=...`：分流隐藏阶段后端投影（422 未知阶段/不足 2 段）。
- 日志列表行：`requested_model`、`attempts_count`、`has_attempts`、`last_failure_status`、`last_failure_error_type`、`last_failure_error_message`（动态 dict，不进入 `contract.ts`，由 pytest 与文档字段表约束；摘要由前端 `components/logs/error-summary.ts` 拼装）。
- 公开模型 PATCH：响应顶层 `window_skip`；批量启用：`window_skipped[]`。

### 7.4 五期门禁与验收（2026-11-21 当时，历史记录）

- 后端：pytest、ruff、`gen_ts.py --check`、`smoke_api.py` 全过。
- 前端：类型、lint、构建、包体、UI 基础层、语义脏标记、术语严格模式全过。
- 路由审计与 OpenAPI 清单一致；浏览器验收在单端口 3700 下跑矩阵，覆盖公开模型单页、日志尝试链、分流隐藏轴、sticky/数字/语义色/脏标记、模型测试、冷却互斥。
- 数字不再复写，当前结果见 §1.1。

### 7.5 五期已知边界（如实记录）

1. **路由链依赖适配器 loopback OTLP**：AG 1.7 只支持 push OTLP，AG 适配器内部监听 loopback 端口并解码为 `RequestAttempt`；系统绝对零新增端口则只能放弃逐次尝试链。历史日志无链路记录；采集端宕机期间的尝试丢失；`request_attempts` 保留期与日志一致（30 天）。
2. **conditional × 多密钥为受限组合（E20）**：每目标只展开首把密钥、成员编排有提示；密钥级平权/容错只在 failover/weighted 生效。
3. **按上游密钥分账不可得**：用量归因剥去 provider 名 `#序号` 后缀，账本按最终上游计（E18）。
4. **分流隐藏至少保留 2 段**：最多隐藏 3 段，隐藏后不足 2 段返回 422；mock 不重算投影（浏览器冒烟走真实 API）。
5. **`request_logs` 仍 1 请求 1 行**：尝试链单独存 `request_attempts`，两者按 `trace_id` join；不把尝试写进日志行。
6. **公开模型无冷却**：公开模型冷却写操作 422；上游模型冷却互斥生效期间另一形状创建/改期 409，UI 以 toast + 阻塞规则提示。
7. **五期模型探测不落库（W9 已改）**：五期结果只用于本次响应，不写 `upstream_probes`/密钥测试/审计；W9 起改为经基座网关的模型测试，结果从用量日志回读（见 §10）。

## 8. 六期（W6）交付段（2026-11-21 收口）

六期主题：**系统与基座网关边界（ADR-029）+ 轻量错误治理 + 全站自适应 + 界面与文案整改**。W6 ticket 01 至 21 已全部合入本地 `w6/integration`（未 push）；本票（ticket 22）做文档/契约收口与全量验收。ADR 范围扩到 **ADR-001…029**（新增 ADR-029「系统与基座网关边界」，可执行细则在 `docs/SYSTEM-BOUNDARY.md`）。逐票 merge hash 取自 `.scratch/w6/issues/*.md` 的 Status 行。

### 8.1 W6 变更记录（22 票逐票一行：票号 → merge hash → 一句话变更）

| 票 | merge hash | 变更 |
|---|---|---|
| 01 | 74c324d | 边界契约、fake adapter 与门禁基线：新增 ADR-029、`docs/SYSTEM-BOUNDARY.md`、`api/tests/import_lint.py`（基线 8 条）与 `l03_adapters/fake.py` |
| 02 | 89e847e | 日志读取与保留归适配层：payload 读取走 `read_log_payload` 端口、保留清理走 `prune_logs`，系统不再碰基座网关日志库 |
| 03 | 3f510ba | 配置渲染与凭据物化归适配层：transform 预览走 `preview_transforms`、密钥文件物化走 `materialize_credentials` |
| 04 | 6eb1b7a | 基座网关端点与配置归适配层：connection/health/playground 只来自 `client_contract()`，基座网关配置迁适配器命名空间（`SLIPSTREAM_DATA_PLANE_CONFIG_DIR`） |
| 05 | e17fc1e | 用量事实归一与系统表中性化：usage 事件/尝试归一化在适配器内完成，系统表与出参改中性字段（correlation_key 等） |
| 06 | 24cda90 | 边界收口与强制门禁：import 泄漏清零（含 web mock 能力矩阵）、import-lint 默认即 strict、`gateway_usage_events.trace_id` 旧列退役 |
| 07 | b826b9c | 错误形状与前端错误治理：500 返回 JSON 信封（request_id）、无基座网关 503 `DATA_PLANE_UNAVAILABLE`、4xx 不自动重试、查询失败不逐查询弹 toast |
| 08 | 2b715c9 | 每日状态通知与 24 小时去重：0 点后比对配置文件哈希与基座网关当前配置事实、前端构建与后端版本，异常经通知中心推送（`GET /api/v1/system-status`） |
| 09 | 3806246 | 自适应基础与响应式矩阵：Tailwind 默认断点、移动侧栏 off-canvas + 汉堡、弹窗/抽屉视口约束、375/640/768/1024/1536 五档矩阵（`web/tests/responsive_matrix.mjs`） |
| 10 | bd87f00 | 表格规范与模型管理落地：操作列冻结贴右、头身对齐、关闭行置尾、冷却行底色、四态排序图标 |
| 11 | 0465211 | 其余表格迁移：连接密钥/上游/用户/日志/审计/角色/价目/配置版本按同一表格规范收口（显式排序尊重排序） |
| 12 | a46bd90 | 登录页视觉与自适应：低对比浅色渐变、三态主题、密码显隐、错误区固定预留、登录框 1x/1.2x/1.5x、横屏免滚 |
| 13 | 332730a | 通知中心与密钥弹窗：通知时间入标题行、正文单行省略 hover 详情；密钥生成弹窗只留复制/关闭且同尺寸 |
| 14 | 4fb88d5 | 公开模型页紧凑布局与脏标记：桌面两栏（基本信息三列、策略三横卡）、DirtyField 绝对定位不推挤 |
| 15 | 3f97526 | 成员编排左 6 右 6 行内编辑：成员每模型一行、字段随策略收敛、候选按上游分组 chip 搜索、两栏有界滚动 |
| 16 | 052861d | 看板日期前置校验：366 天上限单一来源、超界标红走通知中心不发请求，overview/margin 同窗保护 |
| 17 | 72ee4c6 | 分流图重构与搜索：阶段轴右移、搜索高亮闭包链、删除隐藏跳动块，后端新增 `focus`/`q`/`top_n`（默认输出逐字节不变） |
| 18 | 5273b02 | 模型试验思考等级与模型能力：`reasoning_effort` 七档（default 不传）、模型可声明支持档位与默认档、仅 chat 类显示 |
| 19 | e63181e | 模型试验输出参数与转发：`stop` 单行至多 4 条、`top_k` 等参数真实转发、最大输出词元按模型配置校验 |
| 20 | 972dd48 | 产品术语与 em dash 分类替换：全站统一「模型接口网关」、缺值半角横线、区间「至」、术语门禁带 baseline 棘轮 |
| 21 | aea9da8 | 角色 customer/reseller 迁移：旧 key `user`/`agent` 不保留 alias，迁移脚本 `api/scripts/migrate_roles_w6.py`（默认 dry-run；脚本已在 W7 清理时删除，新库不需要迁移） |
| 22 | 本票 | 文档、契约与全量验收：api-contract 补 system-status/focus/q/top_n/playground 参数、GLOSSARY/DESIGN-AUDIT/DELIVERY 对齐实现，全量门禁与浏览器验收复跑 |

### 8.2 W6 新端点 / 新字段与破坏性变更

- 新端点：`GET /api/v1/system-status`（每日状态检查结果 + 通知中心提醒，登录即可读）。
- `GET /api/v1/reports/flow` 新增可选 `focus`/`q`/`top_n`（W6 ticket 17；缺省输出与 W5 五段实现逐字节一致）。
- `POST /api/v1/playground/stream` body 新增 `reasoning_effort`（七档枚举，`default` 不进上游 body）与
  `stop`（至多 4 条）/`top_k`/`extra_fields`（额外请求字段）；`max_tokens`/`max_completion_tokens` 超模型
  登记 `max_output_tokens` 时 422。
- 500 统一 JSON 信封（`INTERNAL_ERROR` + `request_id`），不再有纯文本 500；无基座网关时日志正文/用量
  拉取 503 `DATA_PLANE_UNAVAILABLE`。
- **角色 key 破坏性迁移（无 alias）**：`user`→`customer`（客户）、`agent`→`reseller`（分销商）；历史库的
  `owner`/`operator`/`viewer` 同次折叠为 `admin`/`reseller`/`customer`。当时升级必须先跑
  `cd api && ./.venv/Scripts/python.exe scripts/migrate_roles_w6.py`（默认 dry-run，确认后 `--apply`）；
  该脚本已在 W7 清理时删除，新库不需要迁移，旧库直接用 W10 基线重建，未迁移库不做兼容。
- 系统层零基座网关 import（ADR-029）：`python api/tests/import_lint.py` 默认即 strict，findings 0。

### 8.3 W6 门禁与验收（2026-11-21 票 22 当时，历史记录）

- 后端：pytest、ruff、`gen_ts.py --check`、`import_lint.py`（默认 strict）全过。
- 前端：类型、lint、构建、包体、UI 基础层、语义脏标记、flow mock、看板日期校验全过。
- 路由与术语：route-audit 一致，terminology 严格模式 error 0 / warn 0；OpenAPI 清单与生成物一致。
- 浏览器：`responsive_matrix.mjs` 五档矩阵与 `w6_acceptance.mjs`（隔离端口 3779、fresh seed 临时库）全过，覆盖登录四查、全路由逐页四查、建上游到下发、建用户到签发密钥、日志筛选、看板、价目导出导入、危险三档与周期冷却、强制 500 降级。
- fake adapter 边界回归（SPI 端口、主流程、错误形状、状态通知、角色迁移）随全量测试通过。
- 数字不再复写，当前结果见 §1.1。

### 8.4 W6 已知边界（如实记录）

1. **浏览器验收脚本的三处契约对齐**（票 22 修正，均非产品缺陷）：登录品牌锁副行 CSS `uppercase`（innerText 返回 SLIPSTREAM）改为不区分大小写断言；flow5 补 W4-G「确认导入」弹层（脚本早于该功能，M4 后未再全跑过 flow5）；登录页无 `<main>`，品牌断言以登录表单为挂载锚点 + 导出 toast 悬停暂停需先移开指针。
2. **响应式矩阵与 w6_acceptance 均要求隔离端口 + 临时 SQLite**：脚本显式拒绝 3700/3600；3777/3779 为脚本默认/常用隔离端口。
3. **每日状态检查依赖 job 进程**：验收隔离站点置 `SLIPSTREAM_JOBS_ENABLED=0`，system-status 在该模式下返回空 checks（属预期；生产按 §6.3 组合根入口启动 job）。
4. W6 未新增权限键（仍 41 个）；模型探测/公开模型 PATCH 权限复用 W5 口径。

## 9. 七期（W7）交付段（2026-11-22 收口）

七期主题：**UI 与领域收口**。W7 ticket 01 至 13 已全部合入本地 `w7/integration`（未 push）；本票（ticket 14）做文档/契约/ADR 收口与全量验收。ADR 范围扩到 **ADR-001…030**（新增 ADR-030「缓存价挂 upstream_model_id，厂商域整体退役」；修订注记落 ADR-002/019/023）。逐票 merge hash 取自 `w7/integration` 一线合并提交。

### 9.1 W7 变更记录（14 票逐票一行：票号 → merge hash → 一句话变更）

| 票 | merge hash | 变更 |
|---|---|---|
| 01 | 02c6c80 | 用户统一登录账户：seed 全员凭证（6 用户全部可登录）、创建落库 username/password_hash 强制非空、用户页删「类型」列 |
| 02 | 29ccd65 | 缓存价 upstream_model_id 归属键路径（expand 预重构，新键读写先通；旧 vendor 键由票 03 删除） |
| 03 | 1c040e1 | 移除厂商维度（contract）：vendors 表/路由/权限键退场、上游与成本流水去 vendor、缓存价只挂 upstream_model_id、新增 ADR-030 |
| 04 | 6af42c3 | 上游标志/别名收口：列改「上游标志/上游别名」、重名 422 就地呈现、md+ 标志/别名与地址/协议两两同排、测试密钥默认项去重、页签按钮不贴线 |
| 05 | c540c6f | 公开模型成员表格化：输入前置（优先级/权重/表达式中文标签）、chevron 展开更多配置、候选原位灰态 toggle、两栏列头对齐 |
| 06 | b4a7fc7 | 日志筛选安静化与尝试链 popover：删「筛选已修改」提示与独立尝试列、查询按钮白底/未应用变 primary、模型旁分叉图标 |
| 07 | 17bf34f | 连接密钥 B 方案：customer self-only、admin/reseller 子树代签、越界 403、剪贴板三级回退（Clipboard API → execCommand → 明确报错） |
| 08 | f182f03 | HoverInfo 原语：hover/focus/触屏三路触发 + Portal 碰撞处理 + 可访问名称，指标卡示范接入 |
| 09 | f3841be | 模型参数列只留输入/输出上限，完整参数进 HoverInfo |
| 10 | 53a8076 | 删除重复状态列（用户/上游/密钥/模型）+ StatusIcon 三态图标（normal 零占位、冷却带 yyyy-mm-dd hh:mm:ss 解除时间） |
| 11 | a6cb655 | 弹框键盘统一原语：Enter 主操作/IME 守卫、Esc 脏保护、焦点陷阱、危险默认取消、pending 防重复、焦点还原 + 隔离站点共享实现 |
| 12 | 28d0f4f | 脏字段去左侧 2px 警示线、保留浅黄底与「已修改」图标/文字，标记不推挤布局；页头说明行解耦修 e5ecfa2 回归（矩阵恢复 70/0） |
| 13 | 858a1fd | 登录渐变可见但克制：三层柔光 + 承托层、静态低饱和，截图取样视觉门禁（DESIGN-AUDIT §20） |
| 14 | 本票 | 文档、契约与全量验收：GLOSSARY/DESIGN-AUDIT/DELIVERY/ACCEPTANCE/api-contract/ADR-019 对齐实现，Conflict Review C1 至 C11 关闭核对，全量门禁与 10 个 W7 验收脚本复跑 |

### 9.2 W7 破坏性变更（无兼容别名）

- **厂商域整体退役（ADR-030）**：`vendors` 表、`/admin/vendors` 路由、`vendors:read/write` 权限键、`upstreams.vendor_id`、`upstream_prices.vendor_id+upstream_model` 旧键、`cost_entries.vendor_id` 全部删除；旧地址 GET 落 SPA 兜底 404、其他方法 405。不写迁移脚本，旧 mock 库由 seed 重置。
- **用户无「类型」**：用户列表/树不返回 `type`，页面无「API 用户/控制台账号两 Tab」；所有用户落库必有 username/password_hash。
- **有操作表格无状态列**：用户/上游/连接密钥/模型管理删除重复状态列，状态由行底色与操作文案表达；模型仅非 normal 显示 StatusIcon。
- **日志无独立尝试列**：`attempts_count > 0` 走模型旁分叉图标 + popover；数据契约（`GET /admin/logs/{event_id}/attempts`）不变。
- **成员编排无 chip 流**：已选成员表格化，chip 只用于右栏候选。
- **连接密钥角色化**：customer 无代签入口（self-only），admin/reseller 子树代签；权限键总数 41 → 39。

### 9.3 W7 新字段 / 口径变化

- `upstreams.alias`：可选展示名，不参与路由、不唯一；列表列「上游别名」、详情与标志同排（md+）。
- `upstream_prices`：一行只挂 `upstream_model_id` + item（cache_read/cache_write）+ 时间区间 + 单价；缺归属键 422、指向不存在模型行 404；成本/账单/报表口径同价迁移（黄金字面量钉在 `test_seed_billing_golden.py`）。
- 上游创建/更新：`name` 唯一（重名 422，就地呈现）；无 slug/code（ADR-023 决议维持）。
- 权限键 41 个：主数据 8 / 流量治理 4 / 治理 7 / MCP 2 / 计费 7 / 用量 4 / 账号 8 / 模型试验 1（审计 A01 / ADR-070 新增 `billing:credit`；2026-12-29 MCP 托管第一切片新增 `mcp:manage` / `mcp:use`）。
- seed：61 条审计（实测；较 W6 口径的 64 条少 3）、用户显示名调整（内部平台/数据分析组/试用-临时/财务对账/压测环境）、30 条缓存价挂上游模型。

### 9.4 W7 门禁与验收（2026-11-22 票 14 当时，历史记录）

- 后端：pytest、ruff、`gen_ts.py --check`、`import_lint.py`（默认 strict）全过。
- 前端：类型、lint、构建、包体、UI 基础层、语义脏标记、术语严格模式全过。
- OpenAPI 与 route-audit 一致（当时 27 路由 / 19 页面 / 15 导航，十期已收口为 18 / 15 / 11，见 §1）。
- 浏览器（全部隔离端口 + fresh seed 临时库，不碰 3700/3600）：`responsive_matrix.mjs` 五档矩阵通过；W7 十脚本（HoverInfo、模型参数、成员表格、上游标志、状态列、脏字段、日志筛选与尝试链、密钥复制、登录渐变、弹框键盘）全过；六期回归全过。
- 术语/文档门禁：现行 docs 扫描 0 新增违规。
- 数字不再复写，当前结果见 §1.1。

### 9.5 W7 已知边界（如实记录）

1. **seed 的 `alias` 默认留空**：别名是可选能力（US 11），seed 只保证标志唯一；别名端到端由 `w7_upstream_identity`（详情编辑别名 → 落库 → 列表/详情一致）覆盖。
2. **`pytest` 全量跑前需要 `web/dist` 存在**（先 `cd web && npm run build`）：`test_vendors_routes_are_gone` 断言 POST `/admin/vendors` 405，该状态码来自 SPA 兜底 catch-all 路由（spa.py：无 bundle 时 API-only 模式不挂 catch-all，POST 会变 404）。这是路由策略断言对构建产物的依赖，不是产品缺陷；全新 checkout 先构建再跑 pytest。
3. **浏览器验收脚本全部要求隔离端口**：W7 十脚本各自默认 3885 至 3907（双端口），`w6_acceptance` 3779、`responsive_matrix` 3777；脚本显式拒绝 3700/3600，数据库/ag-config 落在各脚本证据目录，跑完即弃。
4. **登录渐变以截图取样为准**（DESIGN-AUDIT §20）：浅色最大 RGB 差 28、深色 38，均在「可见且克制」区间；不以 CSS 类存在为准。
5. 弹框键盘、脏字段零位移、HoverInfo 三路触发均以浏览器脚本断言为准（w7_dialog_keyboard / w7_dirty_field / w7_hover_info），静态门禁只做接线与源码契约补充。


## 10. 九期（W9）交付段（2026-11-23）

九期主题：**模型测试走基座网关、日志为结果事实源、自动公开模型、USD 默认与表格/公开模型编辑修复**。W8 的 7 张票（端口/时间选择器/表格稳定性/key 测试/transform 编辑器/模型 dirty/价目 JSON）与 W9 本轮逻辑修复一起构成当前基线。

### 10.1 W9 变更

- **自动公开模型**：创建/导入上游模型时自动生成 `<上游名>/<模型名>` 直调公开模型（`auto_generated=true`），客户不必先手建公开模型；手建同名行不被劫持（冲突 422）；上游模型删除时只清理自动行；上游模型改名时同步自动公开名。
- **模型测试走基座网关**：`POST /api/v1/upstreams/{id}/models/probe` 不再由管理面直连上游；改用自动公开名 + 操作人自己的第一把有效连接密钥请求 agentgateway（ADR-036，十期已去掉“测试专用”内置用户），非流式 `hi`、最多 16 输出 token、单模型 60s。请求经 AG 鉴权/路由/故障转移并写用量日志，token 可在使用日志看到。
- **日志回读**：`GET /api/v1/upstreams/{id}/models/test-results` 从 `gateway_usage_events` 取操作人那把连接密钥下每个模型最近一条，返回 ok/status/latency/started_at_ms/input_tokens/output_tokens/error；无日志时省略该模型。
- **Playground 错误**：先在构造 StreamingResponse 前打开基座网关请求；上游 401/404/503 等返回用户平台 503 `DATA_PLANE_UNAVAILABLE` + `details.upstream_status`，不再伪装为 200 空 SSE。
- **USD 默认**：产品默认 `report_currency/base_currency=USD`；models.dev 价格是 USD/1M，W9 起直接写 USD 进价账本，不再经 fx 换算；`skipped-no-fx` 只保留历史契约状态。CNY 仍可由运营设置切回。
- **管理台修复**：表格默认 auto 布局 + 操作列 nowrap/sticky（不再为每表手估固定 px）；公开模型列表常显「新建公开模型」、列名「公开模型」、成员数量图标+popover；编辑页三策略卡等高且中文、成员差异 Badge 靠标题、底部保存栏；密钥「未测试」垂直居中、#N 右对齐、批量测试不跳列；时间选择器用“至”并修正弹层方向；transform 操作文案「删除字段/复制字段」。

### 10.2 契约与数据

- `public_models.auto_generated`（bool，默认 false）与 `GET /api/v1/public-models` 出参同名字段。
- `GET /api/v1/upstreams/{id}/models/test-results` 新端点；`POST .../models/probe` 出参增加 `public_model/pulled_events` 等。
- `model_test` 与模型试验都使用操作人自己的第一把有效连接密钥（ADR-036，不再有系统隐藏的“测试专用”用户/密钥）；明文不在前端/用户列表暴露。
- 测试结果以 `gateway_usage_events` 为唯一事实源，不建私有 probe 表；日志拉取延迟时结果可能暂时为空。

### 10.3 已知边界（如实记录）

1. 模型测试是非流式最小请求（16 token、60s），只回答“能不能调通”，不是吞吐/长上下文/流式能力测试。
2. 自动公开名依赖上游名与模型名；上游名当前 PATCH 接口不接受改名，模型改名会同步自动公开名；历史手建同名冲突会 422 而不是静默覆盖。
3. 测试结果从 AG 用量日志回读，AG 日志落库与 `pull_once` 之间有短暂延迟；刚点完测试立刻刷新可能少一行，再刷新即可。
4. 模型测试会真实消耗上游 token，操作入口需要让操作者知情；失败请求也计入使用日志（token 为 0）。

### 10.4 门禁（2026-11-23 复跑，历史记录）

- 后端：`cd api && python -m pytest`（以退出码为准）；`ruff check src tests`。
- 前端：`npm run typecheck`、`npm run lint`、`npm test`、`npm run build`、`check:bundle`、`check-ui-foundation`、`check-semantic-dirty`、`check-dashboard-date-guard`、`check-flow-mock`、`terminology_audit`。
- 真实 E2E（本地 mock 上游 + 真实 agentgateway 1.7）：自动公开模型、模型测试 200/401、test-results 日志回读、Playground 401 转 503 与 200 SSE 全部通过（证据不入库）。
- 以上只写怎么跑，不写当时的数字；当前结果以 CI 与 `verify` 为准（见 §1.1）。

## 11. 受管 MCP 生命周期切片交付（ticket 05，2026-12-29）

- **范围**：在 ticket 03/04 的独立 `mcp:manage` 管理面继续交付启用、停用、清理、删除与运行时观察；不交付真实运行时/进程/容器/代理、工具调用、消费授权/受众/用户目录，不进入策略、配置修订、`GatewayIR` 或基座网关配置。
- **后端**：`McpRuntimePort` 增加 `ensure_instance/recycle_instance/observe_service`；领域新增回执/观察/指纹与边界常量；默认/未知适配器失败关闭，`FakeMcpRuntime` 纯内存隔离假实例与故障注入；新增 `l05_service/mcp_lifecycle.py`、四个仅 `mcp:manage` 的路径（enable/disable/cleanup/delete）与请求/响应模型；迁移 0022 为 `mcp_services` 新增 `cleanup_state`、`runtime_instance_ref`。
- **关键不变量**：`desired_state` 只表达管理员期望；每次持久生命周期变更推进 `version`、追加快照并携带绑定；只有期望启用、清理为 `none`、来源可用、当前版本报告新鲜有效 `ready`、实例匹配且工具/指纹通过校验时 `usable=true`，否则工具与指纹为空；停用先持久提交再回收，未确认保持 `disabled_pending_cleanup`；删除先停用、推进到 `pending_delete` 并撤销全部绑定，运行时确认零活动实例后才物理删除，重复删除幂等。
- **前端**：typed operations/http adapter 增加四个生命周期调用；`lifecycle-values.ts`、`McpLifecyclePanel`/`McpLifecyclePanelView` 与 `McpSecretPanel` 锁定、`mcp-services.tsx` 集成；显式确认、错误重载、仅可用就绪时展示工具/完整指纹并纯文本转义；页面文案消除退役角色词以通过严格术语门禁。
- **文档**：新增 `docs/contracts/mcp-service-lifecycle.md`，同步运行时端口、秘密绑定、数据模型、系统边界、术语、ADR-110、README、DESIGN 与生成式 `docs/api-contract.md`/`web/src/generated/contract.ts`。
- **验证与未验证**：后端端口/迁移/生命周期集成测试、相邻 MCP 回归、前端全量 Vitest、类型、lint、SSR/纯函数与静态门禁的实际结果以 ticket 05 报告（`.scratch/mcp-admin-managed-access/reports/05.md`）为准。未运行真实 PostgreSQL 并发、真实受控运行时/容器/代理、实际秘密注入或工具调用、真实浏览器点击/键盘焦点/axe/响应式与四数据量验收；不写成全站合规。

## 12. 受管 MCP 默认开放消费目录与实时使用授权切片交付（ticket 06，2026-12-30）

- **范围**：在 ticket 03至05 的独立管理面/生命周期之上交付 `mcp:use` 消费侧目录与仅受控运行时服务身份可调用的实时授权查询；不实现 ticket 07 定向受众编辑/收窄、不新增普通用户前端页面、不实现真实工具调用转发/启动器/执行器；默认仍无真实受控运行时。
- **后端**：新增领域枚举 `McpAudienceMode`/`McpUseReasonCode` 与单一领域授权/目录服务 `api/src/l05_service/mcp_use.py`；`mcp_lifecycle.evaluate_service_access` 复用既有 `_source_observation`/`_safe_observe`/`_evaluate` 共享服务侧就绪；新增 `api/src/l06_api/routers_mcp_use.py` 的 `GET /api/v1/mcp/catalog`（当前活跃且当前持 `mcp:use`）与 `POST /api/v1/mcp/runtime/use-authorizations`（独立 `X-Slipstream-Mcp-Runtime-Token` 服务凭据、`SLIPSTREAM_MCP_RUNTIME_SERVICE_TOKEN` 至少 32 可打印 ASCII 非空白、默认缺失能力禁用、SHA-256 摘要 `hmac.compare_digest`、与 cookie 会话隔离）；`auth_middleware.SERVICE_AUTH_PATHS` 与 `authz_gate.py` 同步钉住匿名仍 401；`FakeMcpRuntime` 新增仅测试用观察/目录故障注入；授权决策写 `audit_logs` 的 `authorize_use`/`mcp_use_decision`（仅 `audits:read` 可读、沿用保留），审计写入失败失败关闭且不 500。无新增数据库表/列/迁移（仍到 0022）。
- **前端**：本票无页面/组件改动；`gen_ts.py` 自动更新生成契约类型与端点表。
- **文档**：新增 `docs/contracts/mcp-use-authorization.md`（含给 ticket 07 的受众字段/拒绝类别/目录与授权共享点）；同步运行时端口/生命周期契约、`docs/api-contract.md`、ADR-111、GLOSSARY、DATA-MODEL、SYSTEM-BOUNDARY、README 与生成式契约。
- **验证与未验证**：红→绿证据、集成/契约/相邻 MCP 回归、审计/静态/生成/类型/lint 结果以 ticket 06 报告（`.scratch/mcp-admin-managed-access/reports/06.md`）为准。未验证真实受控运行时/容器/进程、真实工具调用转发、真实秘密注入、PostgreSQL 真库并发、真实浏览器/axe/响应式与四数据量；不写成全站合规。

## 13. 受管 MCP 受限受众与即时撤权切片交付（ticket 07，2026-12-30）

- **范围**：在 ticket 03至06 的独立管理员 MCP 面/秘密绑定/生命周期/消费授权之上交付每服务受众模式与角色、用户并集允许清单、版本化管理员保存、实时失败关闭判断与既有 `/mcp-services` 页受众面板；不新增权限键、路由、最终用户页面、真实受控运行时、秘密再注入或工具调用转发。
- **后端**：迁移 `0023_mcp_restricted_audience.py` 增加 `mcp_services.audience_mode`、`runtime_config_revision`、`mcp_service_versions.audience_mode` 与 `mcp_audience_roles`/`mcp_audience_users`；领域 `parse_audience_mode`；新 `api/src/l05_service/mcp_audience.py`（实时诊断、最小选项投影、单事务 `update_audience`）；`mcp_use.audience_allows` 在共享 `_service_access_reason` 中执行默认/受限并集并在运行时观察前短路；`mcp_lifecycle.runtime_config_revision_for` 将就绪比对与启用成功推进从管理 `version` 分离；ORM `before_delete` 事件清理角色/用户物理删除的关联行；`routers_mcp.py` 新增仅 `mcp:manage` 的 `GET /api/v1/mcp/admin/audience-options` 与 `PUT /api/v1/mcp/admin/services/{service_id}/audience`；响应新增受众投影/诊断/运行时修订；审计 `update_audience`（「修改受管服务受众」）。
- **前端**：typed operations `audienceOptions`/`updateAudience` 与 query key；新 `audience-values.ts`（默认口径、受限规范化载荷、恢复默认清空、诊断、摘要、保存结果与错误模型）与 `mcp-audience-panel.tsx`（真实 SSR 可测 `McpAudiencePanelView` + 连接视图，保留未保存输入、冲突加载最新、成功更新缓存/失效查询）；`/mcp-services` 仅管理员草稿卡片内接入并加载选项，无权限仍不渲染且不请求。
- **文档**：新增 `docs/contracts/mcp-audience.md`；同步 `mcp-use-authorization.md`/`mcp-service-lifecycle.md`/`mcp-secret-bindings.md`/`mcp-runtime-port.md`、ADR-112、GLOSSARY、DATA-MODEL（26 表/配置 16）、SYSTEM-BOUNDARY、README、DESIGN §22（ticket 07 台账）与生成式 `docs/api-contract.md`/TS 契约。
- **验证与未验证**：红→绿、迁移/契约/授权集成、既有 ticket 03至06 MCP 回归、前端 Vitest/typecheck/lint/格式、生成/静态/审计门禁结果以 ticket 07 报告（`.scratch/mcp-admin-managed-access/reports/07.md`）为准；`authz_gate.py` 的 OIDC 免登录清单失败为基线既有、与本票无关，其余 schema/endpoint/生成检查通过。未验证真实受控运行时/容器/进程、真实秘密再注入/工具调用转发、真实 PostgreSQL 迁移/并发、真实浏览器交互/焦点/axe/响应式与四数据量；不写成全站合规或改写未关闭 M 项。
