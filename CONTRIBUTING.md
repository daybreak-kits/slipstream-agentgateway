# 贡献指南

本文写给要改这个仓库的人：怎么准备环境、提交前跑什么、分支与提交怎么写。项目结构与行为约定见 [README](README.md)，门禁逐项说明见本文的「门禁清单」。

## 开始之前

- 仓库分三块：`api`（FastAPI 后端，分层 l01 至 l07；pytest 用例与后端门禁脚本都在 `api/tests/`）、`web`（React + Vite 前端；`web/scripts/` 放纯前端静态门禁与构建脚本，`web/tests/` 放浏览器验收与跨端门禁）、`docs`（现行文档与决策记录）。开发期门禁总入口是根目录的 `verify.sh` / `verify.ps1`，可选的提交前钩子在 `.githooks/`。
- 红线：不要读写 `api/.data_store/` 里的真实库；不要占 `3700`/`3600`/`8000` 端口跑常驻服务；不要覆盖 `web/dist`（构建输出到仓库内 `.scratch/tmp` 临时目录）；不要把 `.env`、日志、截图、证据文件提交进来；不要改 agentgateway 源码。
- 文档口径：术语按 [docs/GLOSSARY.md](docs/GLOSSARY.md)，架构裁定按 [docs/DECISIONS.md](docs/DECISIONS.md)，系统与基座网关的边界按 [docs/SYSTEM-BOUNDARY.md](docs/SYSTEM-BOUNDARY.md)。

## 准备环境

- Python 3.11 及以上（CI 用 3.12），Node 22。
- 可选：agentgateway 1.8.0 二进制，跑真实网关相关测试时需要，路径用 `AG_BINARY` 指定。

后端：

```bash
cd api
python -m venv .venv
.venv/Scripts/python.exe -m pip install -e . pytest pytest-asyncio ruff mypy   # Windows
# .venv/bin/python -m pip install -e . pytest pytest-asyncio ruff mypy        # Linux/macOS
```

前端与本地配置：

```bash
cd web && npm ci
cp .env.example .env    # Windows PowerShell: Copy-Item .env.example .env
```

## 提交前必跑的门禁

本地一条命令：类 Unix 用 `bash verify.sh`，Windows 用 `powershell -File verify.ps1`，两者行为一致。

```bash
bash verify.sh --fast    # 提交前快速档（约 30 秒）
bash verify.sh           # 默认全量（约 5.5 分钟；非 --fast 后台并行）
bash verify.sh --full    # 追加 PostgreSQL、二进制测试、响应式矩阵与 UI 布局回归（有条件才跑）
bash verify.sh --perf    # 追加性能基准；加 --report-only 只出报告
```

- 首错即停（并行调度）：默认模式后台并行跑后端 pytest 串与构建后的响应式矩阵、其余前台串行；哪道门禁红就立刻停并中止后台任务，修好重跑；不要用 `# noqa`、放宽阈值或删断言糊过去。
- 单跑某道门禁的命令、耗时与常见修法见本文的「门禁清单」。
- 只改文档也要跑 `node web/tests/terminology_audit.mjs --strict`；改路由要重跑 `cd web && npm run routes:json`（重新生成 `web/scripts/routes.json`）。

### Windows 与 Linux 的差异

| 事项 | Windows | Linux / macOS |
|---|---|---|
| 解释器 | `api/.venv/Scripts/python.exe` | `api/.venv/bin/python` |
| 门禁入口 | `powershell -File verify.ps1` | `bash verify.sh` |
| 脚本编码 | `verify.ps1` 必须保存为 UTF-8 with BOM + CRLF（PowerShell 5.1 依赖），编辑器改完确认 BOM 还在 | 无此要求 |
| 基座网关二进制 | `AG_BINARY` 指向 `.exe` | 指向无后缀的二进制 |
| 路径写法 | 文档命令里的路径用正斜杠也能跑；`sqlite:///C:/tmp/x.db` 这类 URL 注意盘符 | 常规 POSIX 路径 |
| 与 CI 的差别 | CI 在 Linux 上跑，行为以 `verify.sh` 为准 | 与 CI 一致 |

## 分支与提交

- 长期分支只有 `main`。工作分支从 `main` 切出，命名沿用 `w10-impl-t<票号>`；完成后合并回 `main`。
- 仓库不设分支保护；合入前的关口是本地 `verify`，CI 在 `main` 有新提交时和每晚运行（ADR-043）。
- 提交信息用中文，格式 `w10(Wx-yy): 说明`：`x` 是波次，`yy` 是工作包或票号。例如：

```text
w10(W7-jia): 补齐贡献指南与安全说明
w10(W7-jia): 接口契约正文对齐 /api/v1
```

- 一个工作包至少一个提交，按可独立审阅的粒度拆小；提交前 `git status` 看一眼，别把临时文件、构建产物、证据文件带进去。
- 不 force push 共享分支；不自行启用提交钩子（要用的人按 [CONTRIBUTING.md](CONTRIBUTING.md) 里的说明自己开）。

## 改动约定

- 后端分层：依赖只能指向编号更小的层，系统层只经适配器 SPI 接触基座网关（`api/tests/import_lint.py` 强制）。
- 接口：管理接口一律在 `/api/v1/` 下；改接口后跑 `python api/scripts/gen_ts.py`，同步 `web/src/generated/contract.ts` 与 [docs/api-contract.md](docs/api-contract.md) 的生成段，`--check` 会拦手改。
- 路由与页面：改 `web/src/routes.ts` 后跑 `cd web && npm run routes:json` 重新生成 `web/scripts/routes.json`。
- 界面：改界面之前先读根目录 `DESIGN.md` 与 `docs/UI-DESIGN-SPEC.md`；红线在根目录 `AGENTS.md`；修了界面缺陷要归到条款，并留下一条会失败的检查。
- 决策：影响架构、协议、数据模型的选择写一条 ADR 追加到 [docs/DECISIONS.md](docs/DECISIONS.md)，不改历史原文，只加状态或注记。
- 测试：修 bug 先写能复现的失败用例，再让它转绿。测试与门禁落点按类型固定：
  - 后端测试放 `api/tests/`。
  - 前端单测与源码契约跟实现同目录 `web/src/**/*.test.ts`（Vitest node 环境即按此收集；现有 133 个文件，不集中到 `web/tests`）。
  - 前端构建/生成脚本、纯前端静态契约门禁与脚本自测放 `web/scripts/`（`check-*.mjs` 是门禁脚本，`*.test.mjs` 是脚本自测；如 `check-ui-foundation.mjs`、`route-audit.mjs`、`list_contract_gate.mjs`）。
  - 后端门禁脚本与基线/清单（非 pytest 用例：`*_gate.py`、`*_ratchet.py`、`pytest_plan.py`、`schema_gates.py`、`import_lint.py`、`perf_baseline.py`、`smoke_api.py`、`endpoint_inventory.py`，以及 `pytest-plan.json`、`mypy-baseline.txt`、`endpoint_whitelist.json`）和 pytest 用例同在 `api/tests/`；pytest 只收 `test_*.py`，门禁脚本由 `verify.sh`/`verify.ps1`/CI 直接调用。
  - 跨端/仓库级门禁、隔离站点库与浏览器验收放 `web/tests/`（需要 Python/`api/.venv`、构建产物、浏览器或真实 AG）。
  - `gate_list_consistency.mjs` 按文件名区分用例与门禁：`test_*.py`、`*.test.mjs` 是用例，其余被三入口调用的 `.py`/`.mjs` 都算门禁脚本——所以门禁脚本可以和用例同住 `tests/`。

## 门禁清单与常用命令

### 可选的提交前钩子

`.githooks/pre-commit` 只是调用 `verify.sh --fast`，**不会自动生效，也不替任何人启用**。要用的人自己执行一次：

```bash
git config core.hooksPath .githooks   # 启用
git config --unset core.hooksPath     # 关掉
```

启用后 `git commit` 会先跑快速档，红的就拦下；`git commit --no-verify` 可跳过一次（不建议）。

## 常用命令（在仓库根目录执行）

```bash
bash verify.sh                              # 全部门禁（推荐；Windows 用 verify.ps1）
bash web/tests/verify_web.sh                   # 只跑前端 tsc + eslint + 路由审计
node web/scripts/route-audit.mjs                 # 路由与动态路由审计
node web/tests/acceptance_browser.mjs --channel msedge --strict   # 单端口全站验收（默认自起隔离站点）
node web/tests/interaction_audit.mjs --channel msedge             # 逐页交互审计
node web/tests/acceptance/ui_layout_regression.mjs --web-root <含 index.html 或 dist/ 的目录>  # 永久浏览器几何回归（约 100 秒）
node web/tests/acceptance/m4_retry_flow.mjs                       # mock 主/备固定响应 + AG 重试切备验收
node web/tests/terminology_audit.mjs --strict  # 术语/品牌资产（严格模式）
python api/.venv/Scripts/python.exe api/tests/mypy_ratchet.py     # 类型检查零新增
python api/.venv/Scripts/python.exe api/tests/import_lint.py      # 分层检查（系统边界）
python api/.venv/Scripts/python.exe api/tests/schema_gates.py     # 表结构三闸门（外键/死表/表清单）
python api/.venv/Scripts/python.exe api/tests/authz_gate.py       # /api 鉴权闸（白名单三条 + 自证）
python api/.venv/Scripts/python.exe api/tests/endpoint_inventory.py  # 接口清单闸（界面没调用的操作必须写进白名单 + 自证）
python api/.venv/Scripts/python.exe api/scripts/gen_ts.py --check # 契约生成物未过期
python api/.venv/Scripts/python.exe api/tests/smoke_api.py --base <自己的实例地址>  # API 冒烟（必须显式 --base；不传报错退出）
python api/.venv/Scripts/python.exe api/scripts/seed_baseline.py --database-url sqlite:///C:/tmp/baseline.db  # 造 100 万事件基准库（只写空临时库）
python api/.venv/Scripts/python.exe api/tests/perf_baseline.py --database-url sqlite:///C:/tmp/baseline.db --runs 10  # 量五个数 + 删模型耗时
```

## 门禁清单

命令一律在仓库根目录写；`PY` 指 `api/.venv/Scripts/python.exe`（类 Unix 是 `api/.venv/bin/python`）。耗时是本机（Windows、SSD）的常见量级，只用于判断要不要等。

| 门禁 | 单独跑的命令 | 大约耗时 | 管什么 | 红了通常怎么修 |
|---|---|---|---|---|
| `backend-ruff-check` | `cd api && .venv/Scripts/python.exe -m ruff check src tests scripts` | <1s | 后端 lint（E/F/W/I/UP/B） | 能自动修的用 `... -m ruff check --fix src tests scripts`，剩下的按提示改；别 `# noqa` 糊过去 |
| `backend-ruff-format` | `cd api && .venv/Scripts/python.exe -m ruff format --check src tests scripts` | <1s | 后端格式与 `ruff format` 一致 | 跑 `... -m ruff format <改过的文件>`（W0 全仓格式化之后可以整体跑） |
| `backend-mypy-ratchet` | `python api/.venv/Scripts/python.exe api/tests/mypy_ratchet.py` | ~8s | 类型检查零新增：新增错误必须清零，存量记在基线里 | 新增条目会连文件:行号一起打印；改代码消掉。基线 `api/tests/mypy-baseline.txt` 只在错误变少时用 `--update-baseline` 收紧（行数必须更少） |
| `backend-import-lint` | `python api/.venv/Scripts/python.exe api/tests/import_lint.py` | <1s | 系统层不许直接依赖具体适配层实现（l03_adapters） | 把实现挪回 `l03_adapters`，系统层经端口/依赖注入拿；确需放行的写进脚本白名单并同步 `docs/SYSTEM-BOUNDARY.md` 第 5 节 |
| `backend-schema-gates` | `python api/.venv/Scripts/python.exe api/tests/schema_gates.py` | <1s | 四道表结构闸门：非主键 `*_id` 必须是外键（四处白名单）、只被数据层引用的表是死表、`docs/DATA-MODEL.md` 的表清单与 ORM 逐一对上、迁移测试不钉 head 编号也不在旧版本用 ORM 写行 | 按 `[foreign-keys]`/`[dead-tables]`/`[table-list]`/`[migration-pins]` 条目修：补外键或加有理由的白名单；接业务访问器或删表；同步文档表清单；迁移测试改用 `head_revision()`、旧版本写行走原生 SQL。故意违反时的失败形态在 `api/tests/unit/test_schema_gates.py` |
| `backend-pytest` | `python api/tests/pytest_plan.py run sqlite` | ~5 分钟 | SQLite 上的全部后端测试（1725 例），两阶段：8 个 worker 并行（`PYTEST_WORKERS` 可调）→ 串行补跑三条因仓库内临时目录与实时调度在并发下会假红的用例（边界词表扫描、契约生成、playground 首字节）。**参数只有一份**：`api/tests/pytest-plan.json`（票 195；并行参数、deselect 清单、串行补跑清单都在里面，两个 verify 与 CI 都从它读） | 先用 `-m pytest tests/<文件> -k <名字>` 单跑；verify 失败时会打印该步日志末尾与日志路径。改参数只改数据文件，别在各入口脚本里另写一份（`repo-gate-list-consistency` 会拦） |
| `generated-contract` | `python api/.venv/Scripts/python.exe api/scripts/gen_ts.py --check` | ~2s | 生成物未过期：`web/src/generated/contract.ts` 与 `docs/api-contract.md` 的生成段 | 跑 `... gen_ts.py`（不带 `--check`）重新生成后提交。只看退出码；脚本启动的安全告警走 stderr，不算失败 |
| `repo-authz-gate` | `python api/.venv/Scripts/python.exe api/tests/authz_gate.py` | ~2s | `/api/` 下每个操作不带登录必须 401；白名单只有登录、登出、健康检查三条，脚本还会注入一个免登录接口自证能抓到漏挂鉴权 | 按打印的 METHOD 路径找对应 router；改白名单必须同时改 `api/src/l06_api/auth_middleware.py` 的 `EXEMPT_PATHS` 与脚本里的 `WHITELIST` |
| `repo-endpoint-inventory` | `python api/.venv/Scripts/python.exe api/tests/endpoint_inventory.py` | ~2s | 接口清单闸（票 54）：后端 OpenAPI 里的每个 `/api/` 操作，要么被前端请求层 `web/src/lib/control-plane/http-adapter.ts` 调用，要么写进 `api/tests/endpoint_whitelist.json` 并写明 reason；反过来，请求层调用了后端没有的路径也失败。白名单里「界面已经调用」的条目只告警（提醒删掉），「后端已经不存在」的条目失败。脚本最后还会删一条白名单、注入一个不存在的调用自证两个方向都能抓住 | 界面要用的接口就补到请求层；暂时没人用的接口写进白名单并写清给谁用（测试/验收脚本/运维）或哪张票接界面；reason 空着、条目过期都会被拦 |
| `frontend-typecheck` | `cd web && npm run typecheck` | ~8s | 前端 TypeScript 类型 | 逐条改 `tsc` 报错；不要用 `any`/`as` 糊过去 |
| `frontend-lint` | `cd web && npm run lint` | ~5s | 前端 eslint | `npm run lint -- --fix` 先修能修的，剩下的按提示改 |
| `frontend-test` | `cd web && npm test` | ~9s | 前端单测（vitest，141 个文件 / 1196 例，以实跑为准） | `npx vitest run <文件>` 单跑 |
| `frontend-contract-ui-foundation` | `cd web && node scripts/check-ui-foundation.mjs` | ~10s | 界面基础契约：指标卡、表格、弹窗、登录页、图标库与分页定位等 233 条（2026-12-23 实跑 233/233 checks passed；SSR DOM + 源码契约；检查块数为脚本末行打印的「N/N checks passed」，票 200 起含 G-01 固定色值扫描，票 210 起含 G-21 宏观结构与主题一致性结构检查，并含主题一致性静态契约（登录页显式选择同步服务端偏好、偏好同步不落 render 副作用；规范 2.7 / 15.1）；2026-12-23 弹窗固定壳改造：t165 断言 DialogContent / SheetContent / AlertDialogContent 固定壳 + DialogBody / SheetBody / AlertDialogBody 唯一纵向滚动与 ModalCloseButton、三个 Body 基础类底部留白与 Dialog/AlertDialog 调用点不得清零、滚动容器给贴边焦点描边留出余量（async-combobox 加载下一页、通知中心列表、成员列、侧栏主导航、网关策略页签、模型页签、价目页签、改写规则页），新增 Dialog / Sheet 调用点结构扫描、截断文本必须有 title 完整值入口、页头不渲染说明行（E-21）与 PageHeader 调用点不得传 description、获取上游模型弹窗（discover）契约、文本域调用点禁止 rows={1}/rows={2}，并删除抽离后的旧 t218 局部绕过检查），另含 G-01 视觉裸值、G-02 动效属性、G-03 渐变文字与发光彩色阴影、玻璃拟态、规范 4.2 尺寸混排四条按文件基线只减不增的棘轮，以及阴影只有三档、焦点环只由全局外描边提供的残留扫描（规范 5.3、7.3、15.2；票 104） | 断言名是中文的，按名字找对应组件；改产品交互时同步改契约，别删断言了事 |
| `frontend-contract-semantic-dirty` | `cd web && node scripts/check-semantic-dirty.mjs` | ~1s | 语义化与脏标记契约（保存态、只读、未保存数量等） | 按失败断言名找页面；脏标记要走统一的表单状态，不要页面各自为政 |
| `frontend-contract-flow-search` | `cd web && node scripts/check-flow-search.mjs` | ~1s | 看板分流图搜索闭包（方向性、计数、空搜索） | 按断言名看 `web/src/lib/reports/flow-search.ts`；闭包要沿祖先与后代单向 BFS，兄弟分支不得入链 |
| `frontend-build` | `cd web && npx vite build --outDir <仓库内 .scratch/tmp 临时目录> --emptyOutDir` | ~8s | 生产构建能过 | 看 vite 报错；本机 agent 沙箱里 esbuild 可能删不掉自己的临时文件（`remove ...: Access is denied`），把 `node_modules/@esbuild/win32-x64/esbuild.exe` 复制到普通目录再设 `ESBUILD_BINARY_PATH` 指过去即可（沙箱专有，不是项目问题） |
| `frontend-bundle-check` | `cd web && node scripts/check-bundle.mjs <构建目录>` | ~1s | 包体：首包 gzip ≤512KB（2026-12-15 维护者裁定，原 220KB）、独立 echarts 按需 chunk、JS chunk ≥20、单 chunk gzip ≤400KB、数据看板这一页压缩后 ≤500KB（br，含首包+看板依赖+毛利块），且产物与 package.json 里没有 recharts | 首包超了就别把大依赖拉进首屏（echarts 走 lazy）；chunk 不够说明路由级 lazy 掉了；单 chunk 太大就拆 vendor；看板页超了先查是否又把图表库/大依赖拉进看板，毛利块必须是动态 chunk。阈值可用 `BUNDLE_MAX_FIRST_LOAD_KB` / `BUNDLE_MIN_CHUNKS` / `BUNDLE_MAX_CHUNK_KB` / `BUNDLE_DASHBOARD_MAX_KB` 覆盖，但别为了绿而调 |
| `repo-route-audit` | `node web/scripts/route-audit.mjs` | <1s | `web/src/routes.ts` 与 `web/scripts/routes.json` 逐字一致，动态路由/权限/标题对得上 | 改过路由就 `cd web && npm run routes:json` 重新生成清单再提交；权限或标题对不上按提示补齐 |
| `repo-terminology` | `node web/tests/terminology_audit.mjs --strict` | ~2s | 术语与品牌资产：词元、连接密钥、上游密钥、公开模型、上游模型、成员等；旧称「控制面/数据面」在界面文案与现行 docs 里出现即 error（W10 票 72，ADR-045 第 7 条：控制面→用户平台，数据面→基座网关）；`--strict` 时 warn 也失败 | 按提示改文案（界面文案才算，`*.test.ts`/`__tests__` 已排除）；基线 `web/tests/terminology_baseline.json` 只减不增；旧称的整份豁免与逐行豁免写在脚本里的 `OLD_TERM_DOC_EXEMPTIONS` / `OLD_TERM_LINE_EXEMPTIONS`（历史文档不回写，逐行豁免失效会以 warn 报出来）；`--self-test` 只跑负向自证（fixture 里写旧称必须报错） |
| `backend-pytest-postgres`（`--full`） | `python api/tests/pytest_plan.py run postgres`（`SLIPSTREAM_TEST_DATABASE_URL` 由入口脚本给） | ~2m | 同一套测试在 PostgreSQL 上再跑一遍（脚手架见 `api/tests/dialect.py`） | 连不上先按 `docs/plans/w10-00-basics.md` 第 3 节确认测试库还在；方言差异按 `dialect.py` 的开关处理，别改夹具绕过去 |
| `backend-binary-tests`（`--full`） | `cd api && AG_BINARY=<路径> .venv/Scripts/python.exe -m pytest tests/integration/test_ag_validate.py tests/integration/test_apply_binary_gate_real.py tests/unit/test_ag_binary_validate.py` | ~5s | 真基座网关二进制（1.8.0）的 `--validate-only` 与下发校验 | 二进制缺了就装回 `自备的 agentgateway 二进制（用 AG_BINARY 指定）` 或设 `AG_BINARY`；校验不过看渲染出的 config 与二进制版本 |
| `backend-perf-baseline`（`--perf`） | `python api/.venv/Scripts/python.exe api/tests/perf_baseline.py --json <日志目录>/perf-baseline.json --bundle-dir <构建目录> --real-gateway auto` | 现造库约 20 分钟；复用 `SLIPSTREAM_PERF_DATABASE_URL` 给库时约 3–5 分钟 | 性能基准（W6 票 70 / ADR-042）：列表翻页三项 ≤300ms、看板四个报表请求全部返回 ≤1s、保存到生效 ≤2s（真实基座网关那行才是权威，假适配器那行只作日常对照）、首页可操作 ≤1s（无头浏览器）、看板一页压缩后 ≤500KB（读 `check-bundle`）、删除挂约 10 万事件的上游模型 ≤2s；每项 10 次取中位数，默认超标即失败 | 先看打印的「项目/实测/目标/结果」表与 JSON 里每项 note：报表慢看 `api/src/l05_service/aggregates.py` 的扫描次数与索引（票 71）、保存慢看适配器的 `--validate-only` 与落盘、删模型慢看后台清理任务 `usage_cleanup` 是否在跑。目标数字不许为达标而改；本机或 runner 慢到不具代表性时用 `--report-only` 只出报告 |
| `backend-real-gateway-contract`（`--full`） | `cd api && AG_BINARY=<路径> .venv/Scripts/python.exe -m pytest tests/real_gateway` | ~1 分钟 | 票 43 的真实网关联调：起钉住二进制（端口 3800-3999，三个管理监听 off）与两个模拟上游，走建上游、导入模型、下发、签发连接密钥、10 个请求、拉取计费，断言公开模型/上游模型/上游接入点归属、成本与花费、尝试链只有真实上游调用 | 默认 pytest 不收集该目录（`api/pyproject.toml` 的 `norecursedirs`），显式传路径才跑；二进制缺失是失败不是跳过；红了先看网关日志（`gateway.log`）与 OTLP 尝试链；持续集成的真实网关任务显式跑该目录，网关版本与 Dockerfile 对齐 |
| `frontend-contract-dependency-direction` | `cd web && node scripts/check-dependency-direction.mjs` | ~1s | 依赖方向（规范 18.4）：`components/ui` 不得引用业务组件与页面，`lib` 不得引用 `components` 与 `pages`（`import type` 也算）；存量 11 行反向引用（7 个文件）按文件登记在脚本的 `ALLOWED` 里只提示不修，清单外新增即失败 | 新写的反向 import 改结构（把共用类型/组件挪到下层）；确实是存量就在脚本 `ALLOWED` 里加一行并同步 `DESIGN.md` 第 20 节的 G-10 基线 |
| `frontend-contract-dashboard-date` | `cd web && node scripts/check-dashboard-date-guard.mjs` | ~1s | 看板日期上限：报表请求与时间范围选择器都不许越过合同里的 366 天上限 | 按失败断言名找对应页面或 `web/src/lib/reports/time-range-picker/window.ts`；改日期上限要同时改合同与实现 |
| `repo-gate-list-consistency` | `node web/tests/gate_list_consistency.mjs` | <1s | 门禁清单一致性（票 195 扩到参数）：`verify.ps1` 的 Add-Gate、`verify.sh` 的 gate_*、`ci.yml` 的 run: 里真正执行的检查脚本**按名字与参数**都一致（注释与帮助文本不算，`$BUILD_DIR`/`$BuildDir` 归一成一个占位符）；后端测试不许在入口脚本里直接写 `-m pytest` suite 参数，档位必须来自 `api/tests/pytest-plan.json`，且三处引用的档位集合一致。只登记有意分处的差异：脚本级（`nightly_browser_audit.mjs` 只在 CI 夜间任务、`responsive_matrix.mjs` 与 `ui_layout_regression.mjs` 只在本地门禁）与参数级（`check-bundle.mjs`、`perf_baseline.py`） | 新增检查脚本时三处一起登记（外加这张表）；确认是有意只在一处（或参数确实不同），就写进脚本的 `KNOWN_DIFFERENCES` / `KNOWN_ARG_DIFFERENCES` 并写清理由。登记失效（差异消失或位置变了）同样失败，别留着过期登记 |
| `repo-list-contract` | `node web/scripts/list_contract_gate.mjs` | <1s | 列表契约三条（规范 6.2、7.7、10.3、13、17.6；DESIGN.md 第 20 节）：列表走服务端分页且总数取后端 total、每个 surface 未登记的竖向滚动容器为 0（取消旧「非 fill 上限 1」，新增浮层正文 surface）、大数据量列表有选择列与批量动作、批量删除走确认 | 按失败行改对应的列表组件：分页改回服务端模式、给主表加 `fill` 并去掉页面里多出来的 `overflow-y-auto`、补选择列与批量条；登记例外只加在 DESIGN.md 第 6 节，别在脚本里加白名单 |
| `repo-reference-integrity` | `node web/tests/reference_integrity.mjs` | ~1s | 引用完整性（票 195）：`web/tests`、`web/scripts` 与 `*.test.*` 里对 `web/src` 的引用必须解析得到——`await load("/src/…")` 之后的成员访问必须是该模块仍有的导出，出现的 `slipstream.*` 存储键必须在 `web/src` 里有整键或同一命名空间。2026-12-17 两次事故（`getNotificationsSnapshot`、`slipstream.notifications.v1`）都是删了实现、检查还在守空气 | 删/改实现时一并改检查：要么换成现存导出、要么改成 `typeof x.y === "undefined"` 这类负向断言（负向断言不算引用）；存储键随实现删除就删掉脚本里对它的读写。注释里的提及与「不得再出现」的断言不会误报 |
| `repo-isolated-target-guard` | `node web/tests/isolated_target_guard.mjs` | ~1s | 隔离目标守卫（票 222、225）：探针默认目标必须为空（由脚本自起隔离站点），只有显式目标才指向外部实例；扫描 `web/tests` 下 `.mjs` 与 `.py`（含 `lib/`，跳过 `.logs`、`node_modules`）；内置自检覆盖会话库空目标、`lib/` 与 `.py` 的固定端口字面量、调用方空目标、冒烟脚本不传 `--base` 停跑且不发请求 | 把固定端口写回默认目标（默认回落、`default="http://127.0.0.1:…"`、`BASE = "http://…"`）会被扫红；缺目标必须报错或停跑，不要加回落；冒烟脚本不传 `--base` 必须报错退出 |
| `repo-spec-consistency` | `node web/tests/spec_consistency.mjs` | <1s | 规范内部口径一致（规范 0.2、0.6、第 22 章与 G-20）：0.2 与 0.6 写出同一条优先级链（红线 > 已登记的例外 > 组件库默认 > 页面自定义）、同一条「0.3 的八条红线不接受例外」，0.6 的规则档与默认值档例外指向 0.2 的分档；22.1 至 22.6 每项只写条款号与证据类型、引用的条款号都存在；全文没有跨章重复的整句；点击预算、热区、搜索防抖、行长、对比度的数值各只有一个出处 | 改这几节时保持单一出处；只改一处会被拦下，按失败断言名回查对应条款（0.6 要求同一件事只允许一个出处，第 22 章只写条款号） |
| `checks-responsive-matrix`（`--full`，只在本地） | `node web/tests/responsive_matrix.mjs --dist <构建目录>` | ~6 分钟 | 八档视口（375/640/768/1024/1280/1536/1920/2560）逐页断言布局：壳层限宽与满宽、表格列宽、弹窗与抽屉视口约束、窄屏列表高度（筛选收起、分页精简、表体至少两行完整可见）、命令面板与搜索，每条失败带视口与页面 | 本机要有 Edge 或 Chrome，没有就进跳过表；矩阵自带隔离站点（端口 3777，不碰 3700/3600），造数靠 `SLIPSTREAM_AG_ADMIN_ADDR=off` 让保存立即生效；`--only <id 前缀>` 只跑指定用例，改前端后要先重建 dist 再跑；报告在 `web/tests/.logs/responsive/` 下 |
| `checks-ui-layout`（`--full`，只在本地） | `node web/tests/acceptance/ui_layout_regression.mjs --web-root <构建目录>` | ~100 秒 | 永久浏览器几何回归（规范 6.2、6.4、7.4、12、14.2、14.3、15.2、15.4、19.4）：弹窗滚动归属与标题/底栏固定、关闭按钮命中、文本域最小行数、获取上游模型弹窗（discover 30 模型列表在 DialogBody 内单一滚动、固定底栏不遮列表、Enter 不误导入）、新建用户弹窗、日志表格吸顶与操作列、抽屉/移动导航关闭、模型试验窄屏发送按钮与 Tooltip 越界、短视口浮层可达、页面无横向溢出；断言只用渲染后的几何与命中（`getBoundingClientRect` / `elementsFromPoint` / `scrollHeight`），不锁 class 名（2026-12-23 起覆盖 discover / create-user 等新用例，具体以脚本头注释为准） | 本机要有 Edge/Chrome，没有就进跳过表；默认自起隔离站点（临时 SQLite + seed_demo，不碰 3700/3600），吃本轮构建产物；按失败断言的视口/页面与实测几何定位组件，改完重建临时构建目录再跑；`--channel` 指定浏览器通道、`--out` 指定证据目录；证据在 `web/tests/.logs/acceptance/ui-layout-regression-<stamp>/`；不要放宽阈值或删断言 |

整轮耗时（2026-12-23 口径）：`--fast` 约 30 秒；默认模式非 `--fast` 后台并行，整轮约 5.5 分钟（后台后端测试串与前台小门禁重叠）；`--full` 约 6.5-7.5 分钟（后台后端测试串与构建后的响应式矩阵并行，都在约 6 分半收尾；新增的 `checks-ui-layout` 是约 100 秒的前景门禁，与后台任务并行，收尾约多 1 分钟；串行执行时约 12-13 分钟），若设了 `SLIPSTREAM_TEST_DATABASE_URL` 再加一遍 PostgreSQL（约 2 分钟，接在 SQLite 之后串行）；响应式矩阵只在本地跑，约 6 分钟；`checks-ui-layout` 实测约 100 秒（2026-12-23 场景：Windows + 本机 Edge/Chrome 无头，隔离站点 + 本地构建产物），只在本地 `--full` 跑。

## CI 与夜间任务

`.github/workflows/ci.yml`（ADR-043）在 push 到 main、每晚 18:00 UTC 与手动 `workflow_dispatch` 时运行，任务与本地门禁一一对应：

| 任务 | 跑什么 | 拦不拦合并 |
|---|---|---|
| `backend (sqlite)` / `backend (postgres)` | ruff check、ruff format --check、完整 pytest（SQLite 与 PostgreSQL 两档矩阵） | 拦 |
| `frontend` | typecheck、lint、单测、五项前端契约（UI foundation / semantic dirty / flow search / dependency direction / dashboard date）、构建、包体检查 | 拦 |
| `contract-and-gates` | `gen_ts.py --check`、authz_gate、endpoint_inventory、mypy 棘轮、import_lint、schema_gates、route-audit（`web/scripts/route-audit.mjs`）、list-contract（`web/scripts/list_contract_gate.mjs`）、terminology --strict、门禁清单一致性、规范口径一致性 | 拦 |
| `real-gateway` | 钉住 1.8.0 二进制，跑二进制测试与 `tests/real_gateway`（票 43） | 拦 |
| `perf-baseline` | `perf_baseline.py --report-only`，报告作为 artifact 上传 | 不拦（只出报告） |
| `browser-audit` | 仅夜间（schedule）：`node web/tests/nightly_browser_audit.mjs --channel chrome --out web/tests/.logs/ci-browser`，串行跑响应式矩阵（responsive）、全站交互审计（interaction）与永久 UI 布局几何回归（ui-layout）三个审计，逐页截图与报告上传 | 不拦（report-only） |
| `freeze-deps` | 仅手动：冻结 `requirements.lock` 并上传（票 36） | 不拦 |

本地复现夜间浏览器审计：先 `cd web && npm run build`（三个审计脚本都要求 `web/dist` 存在），再在仓库根跑上面的 `nightly_browser_audit.mjs` 命令；默认串行跑 responsive、interaction、ui-layout 三个审计，`--audits` 可只跑其中几个（如 `--audits ui-layout`）；产物在 `web/tests/.logs/ci-browser/`，与 CI artifact 同名。

## 证据与清理约定

- `.logs/` 只保留被文档引用的最新批次（当前：`acceptance/20261118-202505`、`interaction/20261118-183422`），其余运行记录可随时删除；它们本来就不入库。
- `verify` 的构建产物与逐步日志都在仓库内 `.scratch/tmp` 的临时目录：成功即删，失败保留并在结尾打印路径。
- 临时探针脚本不要提交到仓库：放 `web/tests/.logs/` 用完即删；新增稳定脚本按本文「改动约定」的落点放 `api/tests/`、`web/tests/` 或 `web/scripts/`。
- 历史实验（原 `ops/experiments/ag-lab/`，E1 至 E20）的脚本与原始证据已于 2026-12-25 随 `ops/` 一并删除，结论与索引留在 `docs/experiments/P0-RESULTS.md`；新增架构改造不需要再补实验目录。

## PR 与评审

- PR 描述写三件事：做了什么与为什么、跑了哪些验证命令及结果、偏离与未做的部分。没验证的不要写「应该没问题」。
- 一个 PR 只做一件事，不夹带无关文件；大改动拆成几个可独立回滚的提交。
- 评审看 diff 与门禁结果；合入前把目标分支合并进来并重跑 `--fast`，CI 红先修再合。
- 安全问题不要开公开 issue，按 [SECURITY.md](SECURITY.md) 的渠道报告。

## 文档

- 现行文档清单在 [README](README.md)「文档」一节；新增或删除文档时同步那一张表。
- 现行文档里不要用 `控制面` / `数据面` 这两个旧称（术语门禁会拦），统一用「用户平台」「基座网关」。
- 改完文档跑一遍 `node web/tests/terminology_audit.mjs --strict`，表格与链接别断。
