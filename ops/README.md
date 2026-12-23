# ops — 开发期质量门禁与实验证据（不是运行时模块）

> 这里没有服务、没有部署单元，用户平台/前端也不会 import 它。生产只需 `api`（3700，托管 `web/dist`）与基座网关（3600）；`ops/` 只在开发、验收、复盘时手动执行。

## 结构

| 路径 | 用途 | 是否入库 |
|---|---|---|
| `verify.sh` / `verify.ps1` | 本地门禁一条命令：默认跑全部，`--fast` 给提交前钩子，`--full` 追加有条件才跑项，`--perf` 追加性能基准（默认超标即失败，加 `--report-only` 只出报告）；结尾打印「门禁 / 耗时 / 结果」表 | 是 |
| `checks/` | 跨端/仓库级门禁、隔离站点库与浏览器验收脚本：API smoke、浏览器验收、交互审计、术语审计、mypy 棘轮、分层检查 | 脚本入库，输出不入库 |
| `../web/scripts/` | 纯前端构建/生成脚本与静态契约门禁及脚本自测（`check-*.mjs` 是门禁脚本，`*.test.mjs` 是脚本自测）；前端单测仍在 `web/src` 与实现同目录 | 是 |
| `checks/.logs/` | 每次运行的报告/截图/临时探针；`.gitignore` 忽略 | 否 |
| `contract/` | 从 FastAPI OpenAPI 生成前端契约类型与接口契约文档（`gen_ts.py`，`--check` 防手改） | 是 |
| `hooks/` | 可选的 Git 钩子：`pre-commit` 调 `verify.sh --fast`；默认不启用 | 是 |
| `experiments/ag-lab/` | P0 阶段 agentgateway v1.7 隔离实验脚本与证据（E1–E13）；结论见 `docs/experiments/P0-RESULTS.md` | 是 |
| `shots/` | 本地截图占位目录 | 否 |

### 测试/门禁落点判定表

| 类型 | 落点 | 规则 |
|---|---|---|
| 后端测试 | `api/tests/` | pytest |
| 前端单测 / 源码契约 | `web/src/**/*.test.ts` | Vitest node 环境即按此收集，与实现同目录；现有 133 个文件，不集中到 `web/tests` |
| 前端构建/生成脚本、静态契约门禁与脚本自测 | `web/scripts/` | `check-*.mjs` 是门禁脚本，`*.test.mjs` 是脚本自测（如 `route-audit.mjs`、`list_contract_gate.mjs`、`web/scripts/routes.json` 与两个基线） |
| 跨端/仓库级门禁、隔离站点库与浏览器验收 | `ops/checks/` | 需要 Python/`api/.venv`、构建产物、浏览器或真实 AG；`ops` 不是测试目录 |
| 门禁脚本目录限制 | `web/tests/` 不设为门禁脚本目录 | `gate_list_consistency.mjs` 会把 `tests/` 路径当测试跳过 |

## 本地一条命令：`ops/verify`

维护者不用再记十几个脚本，跑一条就够。类 Unix 用 `ops/verify.sh`，Windows 用 `ops/verify.ps1`，两者行为一致。

```bash
bash ops/verify.sh            # 默认：后端规范/格式/类型零新增/分层/SQLite 全部测试、生成物、前端类型/规范/单测/三项契约/构建与包体（含看板页预算）、路由审计、术语严格模式
bash ops/verify.sh --fast     # 提交前快速档（约 30 秒）：ruff check、ruff format --check、npm typecheck、npm lint、npm test、路由审计、术语严格模式
bash ops/verify.sh --full     # 默认 + 有条件才跑项：PostgreSQL 后端一遍、依赖基座网关二进制的测试、响应式矩阵与 UI 布局回归
bash ops/verify.sh --perf     # 默认 + 性能基准（约 20 分钟）：现造 100 万事件的临时基准库，量五个数 + 删模型耗时；超标即失败
bash ops/verify.sh --perf --report-only   # 同上，但超标只打印不失败（CI 与夜间任务用这一档）
```

Windows（脚本本身必须保存为 UTF-8 with BOM + CRLF，PowerShell 5.1 的 here-string 与中文输出依赖它；编辑器改完请确认 BOM 还在）：

```powershell
powershell -File ops/verify.ps1
powershell -File ops/verify.ps1 --fast
powershell -File ops/verify.ps1 --full
powershell -File ops/verify.ps1 --perf
powershell -File ops/verify.ps1 --perf --report-only
```

约定：

- **首错即停（并行调度）**：默认（非 `--fast`）下后台并行跑后端测试串与构建后的响应式矩阵，`frontend-build` 先在前台跑、其余门禁按计划顺序前台串行；任何一道门禁（前台或后台）失败立刻停，不再启动尚未启动的门禁并中止仍在跑的后台任务及其整棵进程树，打印每个失败门禁的名字、退出码、该步日志末尾与日志路径（失败时保留临时目录），退出码非零。修好再重跑。
- **非 `--fast` 的并行调度**：后端 pytest 串（`backend-pytest` → `backend-pytest-postgres` → `backend-binary-tests` → `backend-real-gateway-contract`，在计划里的才跑）放在同一个后台任务里按计划顺序串行，任何时刻最多只有一个 pytest 会话；`frontend-build` 先在前台跑以尽早放行响应式矩阵，成功后 `checks-responsive-matrix` 立即作为独立后台任务启动（构建失败则不启动）；其余小门禁按 `RunPlan` 顺序前台串行（`--full` 时 `checks-ui-layout` 约 100 秒，作为前景门禁与后台任务并行）；`backend-perf-baseline` 留在所有其他门禁成功后前台独占执行；结果表仍按 `RunPlan` 顺序列出。
- **构建不覆盖 `web/dist`**：构建输出到仓库内 `.scratch/tmp` 的临时目录（成功即删，失败保留日志），包体检查读同一个目录；`web/scripts/check-bundle.mjs` 支持显式目录参数。
- **解释器自动探测**：Windows 用 `api/.venv/Scripts/python.exe`，否则 `api/.venv/bin/python`，都没有就用 `python3`；从仓库根跑的 Python 脚本会带上 `PYTHONPATH=api/src`。
- **默认那遍是 SQLite**：即使外部设了 `SLIPSTREAM_TEST_DATABASE_URL`，默认模式的 pytest 也会把它摘掉；PostgreSQL 只在 `--full` 里另跑一遍。
- **`--full` 的三个条件在启动时判定**，跳过会写进表格并说明原因：`SLIPSTREAM_TEST_DATABASE_URL` 未设置就跳过 PostgreSQL；`AG_BINARY` 未设置且找不到 `ops/experiments/ag-lab/bin-e14/agentgateway.exe` 就跳过二进制测试与真实基座网关的联调；找不到 Edge/Chrome 浏览器就跳过响应式矩阵与 UI 布局回归。
- **`--perf` 是性能基准**（W6 票 70）：默认现造一个 100 万事件 / 10 万尝试链 / 1 万流水的临时 SQLite 库（调 `api/scripts/seed_baseline.py`，约 3 分钟），再跑 `ops/checks/perf_baseline.py` 量五个数加删模型耗时，每项 10 次取中位数；超标让命令失败，加 `--report-only` 只打印。已有基准库时用 `SLIPSTREAM_PERF_DATABASE_URL` 直接复用（省掉造数）；`AG_BINARY` 指到仓库外的基座网关副本时才量「真实基座网关」那一行，否则记跳过。现造的库与临时配置都在仓库外，跑完即删。

### 可选的提交前钩子

`ops/hooks/pre-commit` 只是调用 `ops/verify.sh --fast`，**不会自动生效，也不替任何人启用**。要用的人自己执行一次：

```bash
git config core.hooksPath ops/hooks   # 启用
git config --unset core.hooksPath     # 关掉
```

启用后 `git commit` 会先跑快速档，红的就拦下；`git commit --no-verify` 可跳过一次（不建议）。

## 常用命令（在仓库根目录执行）

```bash
bash ops/verify.sh                              # 全部门禁（推荐；Windows 用 ops/verify.ps1）
bash ops/checks/verify_web.sh                   # 只跑前端 tsc + eslint + 路由审计
node web/scripts/route-audit.mjs                 # 路由与动态路由审计
node ops/checks/acceptance_browser.mjs --channel msedge --strict   # 单端口全站验收（默认自起隔离站点）
node ops/checks/interaction_audit.mjs --channel msedge             # 逐页交互审计
node ops/checks/acceptance/ui_layout_regression.mjs --web-root <含 index.html 或 dist/ 的目录>  # 永久浏览器几何回归（约 100 秒）
node ops/checks/acceptance/m4_retry_flow.mjs                       # mock 主/备固定响应 + AG 重试切备验收
node ops/checks/terminology_audit.mjs --strict  # 术语/品牌资产（严格模式）
python api/.venv/Scripts/python.exe ops/checks/mypy_ratchet.py     # 类型检查零新增
python api/.venv/Scripts/python.exe ops/checks/import_lint.py      # 分层检查（系统边界）
python api/.venv/Scripts/python.exe ops/checks/schema_gates.py     # 表结构三闸门（外键/死表/表清单）
python api/.venv/Scripts/python.exe ops/checks/authz_gate.py       # /api 鉴权闸（白名单三条 + 自证）
python api/.venv/Scripts/python.exe ops/checks/endpoint_inventory.py  # 接口清单闸（界面没调用的操作必须写进白名单 + 自证）
python api/.venv/Scripts/python.exe ops/contract/gen_ts.py --check # 契约生成物未过期
python api/.venv/Scripts/python.exe ops/checks/smoke_api.py --base <自己的实例地址>  # API 冒烟（必须显式 --base；不传报错退出）
python api/.venv/Scripts/python.exe api/scripts/seed_baseline.py --database-url sqlite:///C:/tmp/baseline.db  # 造 100 万事件基准库（只写空临时库）
python api/.venv/Scripts/python.exe ops/checks/perf_baseline.py --database-url sqlite:///C:/tmp/baseline.db --runs 10  # 量五个数 + 删模型耗时
```

## 门禁清单

命令一律在仓库根目录写；`PY` 指 `api/.venv/Scripts/python.exe`（类 Unix 是 `api/.venv/bin/python`）。耗时是本机（Windows、SSD）的常见量级，只用于判断要不要等。

| 门禁 | 单独跑的命令 | 大约耗时 | 管什么 | 红了通常怎么修 |
|---|---|---|---|---|
| `backend-ruff-check` | `cd api && .venv/Scripts/python.exe -m ruff check src tests scripts` | <1s | 后端 lint（E/F/W/I/UP/B） | 能自动修的用 `... -m ruff check --fix src tests scripts`，剩下的按提示改；别 `# noqa` 糊过去 |
| `backend-ruff-format` | `cd api && .venv/Scripts/python.exe -m ruff format --check src tests scripts` | <1s | 后端格式与 `ruff format` 一致 | 跑 `... -m ruff format <改过的文件>`（W0 全仓格式化之后可以整体跑） |
| `backend-mypy-ratchet` | `python api/.venv/Scripts/python.exe ops/checks/mypy_ratchet.py` | ~8s | 类型检查零新增：新增错误必须清零，存量记在基线里 | 新增条目会连文件:行号一起打印；改代码消掉。基线 `ops/checks/mypy-baseline.txt` 只在错误变少时用 `--update-baseline` 收紧（行数必须更少） |
| `backend-import-lint` | `python api/.venv/Scripts/python.exe ops/checks/import_lint.py` | <1s | 系统层不许直接依赖具体适配层实现（l03_adapters） | 把实现挪回 `l03_adapters`，系统层经端口/依赖注入拿；确需放行的写进脚本白名单并同步 `docs/SYSTEM-BOUNDARY.md` 第 5 节 |
| `backend-schema-gates` | `python api/.venv/Scripts/python.exe ops/checks/schema_gates.py` | <1s | 四道表结构闸门：非主键 `*_id` 必须是外键（四处白名单）、只被数据层引用的表是死表、`docs/DATA-MODEL.md` 的表清单与 ORM 逐一对上、迁移测试不钉 head 编号也不在旧版本用 ORM 写行 | 按 `[foreign-keys]`/`[dead-tables]`/`[table-list]`/`[migration-pins]` 条目修：补外键或加有理由的白名单；接业务访问器或删表；同步文档表清单；迁移测试改用 `head_revision()`、旧版本写行走原生 SQL。故意违反时的失败形态在 `api/tests/unit/test_schema_gates.py` |
| `backend-pytest` | `python ops/checks/pytest_plan.py run sqlite` | ~5 分钟 | SQLite 上的全部后端测试（1725 例），两阶段：8 个 worker 并行（`PYTEST_WORKERS` 可调）→ 串行补跑三条因仓库内临时目录与实时调度在并发下会假红的用例（边界词表扫描、契约生成、playground 首字节）。**参数只有一份**：`ops/checks/pytest-plan.json`（票 195；并行参数、deselect 清单、串行补跑清单都在里面，两个 verify 与 CI 都从它读） | 先用 `-m pytest tests/<文件> -k <名字>` 单跑；verify 失败时会打印该步日志末尾与日志路径。改参数只改数据文件，别在各入口脚本里另写一份（`repo-gate-list-consistency` 会拦） |
| `generated-contract` | `python api/.venv/Scripts/python.exe ops/contract/gen_ts.py --check` | ~2s | 生成物未过期：`web/src/generated/contract.ts` 与 `docs/api-contract.md` 的生成段 | 跑 `... gen_ts.py`（不带 `--check`）重新生成后提交。只看退出码；脚本启动的安全告警走 stderr，不算失败 |
| `repo-authz-gate` | `python api/.venv/Scripts/python.exe ops/checks/authz_gate.py` | ~2s | `/api/` 下每个操作不带登录必须 401；白名单只有登录、登出、健康检查三条，脚本还会注入一个免登录接口自证能抓到漏挂鉴权 | 按打印的 METHOD 路径找对应 router；改白名单必须同时改 `api/src/l06_api/auth_middleware.py` 的 `EXEMPT_PATHS` 与脚本里的 `WHITELIST` |
| `repo-endpoint-inventory` | `python api/.venv/Scripts/python.exe ops/checks/endpoint_inventory.py` | ~2s | 接口清单闸（票 54）：后端 OpenAPI 里的每个 `/api/` 操作，要么被前端请求层 `web/src/lib/control-plane/http-adapter.ts` 调用，要么写进 `ops/checks/endpoint_whitelist.json` 并写明 reason；反过来，请求层调用了后端没有的路径也失败。白名单里「界面已经调用」的条目只告警（提醒删掉），「后端已经不存在」的条目失败。脚本最后还会删一条白名单、注入一个不存在的调用自证两个方向都能抓住 | 界面要用的接口就补到请求层；暂时没人用的接口写进白名单并写清给谁用（测试/验收脚本/运维）或哪张票接界面；reason 空着、条目过期都会被拦 |
| `frontend-typecheck` | `cd web && npm run typecheck` | ~8s | 前端 TypeScript 类型 | 逐条改 `tsc` 报错；不要用 `any`/`as` 糊过去 |
| `frontend-lint` | `cd web && npm run lint` | ~5s | 前端 eslint | `npm run lint -- --fix` 先修能修的，剩下的按提示改 |
| `frontend-test` | `cd web && npm test` | ~9s | 前端单测（vitest，141 个文件 / 1196 例，以实跑为准） | `npx vitest run <文件>` 单跑 |
| `frontend-contract-ui-foundation` | `cd web && node scripts/check-ui-foundation.mjs` | ~10s | 界面基础契约：指标卡、表格、弹窗、登录页、图标库与分页定位等 233 条（2026-12-23 实跑 233/233 checks passed；SSR DOM + 源码契约；检查块数为脚本末行打印的「N/N checks passed」，票 200 起含 G-01 固定色值扫描，票 210 起含 G-21 宏观结构与主题一致性结构检查，并含主题一致性静态契约（登录页显式选择同步服务端偏好、偏好同步不落 render 副作用；规范 2.7 / 15.1）；2026-12-23 弹窗固定壳改造：t165 断言 DialogContent / SheetContent / AlertDialogContent 固定壳 + DialogBody / SheetBody / AlertDialogBody 唯一纵向滚动与 ModalCloseButton、三个 Body 基础类底部留白与 Dialog/AlertDialog 调用点不得清零、滚动容器给贴边焦点描边留出余量（async-combobox 加载下一页、通知中心列表、成员列、侧栏主导航、网关策略页签、模型页签、价目页签、改写规则页），新增 Dialog / Sheet 调用点结构扫描、截断文本必须有 title 完整值入口、页头不渲染说明行（E-21）与 PageHeader 调用点不得传 description、获取上游模型弹窗（discover）契约、文本域调用点禁止 rows={1}/rows={2}，并删除抽离后的旧 t218 局部绕过检查），另含 G-01 视觉裸值、G-02 动效属性、G-03 渐变文字与发光彩色阴影、玻璃拟态、规范 4.2 尺寸混排四条按文件基线只减不增的棘轮，以及阴影只有三档、焦点环只由全局外描边提供的残留扫描（规范 5.3、7.3、15.2；票 104） | 断言名是中文的，按名字找对应组件；改产品交互时同步改契约，别删断言了事 |
| `frontend-contract-semantic-dirty` | `cd web && node scripts/check-semantic-dirty.mjs` | ~1s | 语义化与脏标记契约（保存态、只读、未保存数量等） | 按失败断言名找页面；脏标记要走统一的表单状态，不要页面各自为政 |
| `frontend-contract-flow-search` | `cd web && node scripts/check-flow-search.mjs` | ~1s | 看板分流图搜索闭包（方向性、计数、空搜索） | 按断言名看 `web/src/lib/reports/flow-search.ts`；闭包要沿祖先与后代单向 BFS，兄弟分支不得入链 |
| `frontend-build` | `cd web && npx vite build --outDir <仓库内 .scratch/tmp 临时目录> --emptyOutDir` | ~8s | 生产构建能过 | 看 vite 报错；本机 agent 沙箱里 esbuild 可能删不掉自己的临时文件（`remove ...: Access is denied`），把 `node_modules/@esbuild/win32-x64/esbuild.exe` 复制到普通目录再设 `ESBUILD_BINARY_PATH` 指过去即可（沙箱专有，不是项目问题） |
| `frontend-bundle-check` | `cd web && node scripts/check-bundle.mjs <构建目录>` | ~1s | 包体：首包 gzip ≤512KB（2026-12-15 维护者裁定，原 220KB）、独立 echarts 按需 chunk、JS chunk ≥20、单 chunk gzip ≤400KB、数据看板这一页压缩后 ≤500KB（br，含首包+看板依赖+毛利块），且产物与 package.json 里没有 recharts | 首包超了就别把大依赖拉进首屏（echarts 走 lazy）；chunk 不够说明路由级 lazy 掉了；单 chunk 太大就拆 vendor；看板页超了先查是否又把图表库/大依赖拉进看板，毛利块必须是动态 chunk。阈值可用 `BUNDLE_MAX_FIRST_LOAD_KB` / `BUNDLE_MIN_CHUNKS` / `BUNDLE_MAX_CHUNK_KB` / `BUNDLE_DASHBOARD_MAX_KB` 覆盖，但别为了绿而调 |
| `repo-route-audit` | `node web/scripts/route-audit.mjs` | <1s | `web/src/routes.ts` 与 `web/scripts/routes.json` 逐字一致，动态路由/权限/标题对得上 | 改过路由就 `cd web && npm run routes:json` 重新生成清单再提交；权限或标题对不上按提示补齐 |
| `repo-terminology` | `node ops/checks/terminology_audit.mjs --strict` | ~2s | 术语与品牌资产：词元、连接密钥、上游密钥、公开模型、上游模型、成员等；旧称「控制面/数据面」在界面文案与现行 docs 里出现即 error（W10 票 72，ADR-045 第 7 条：控制面→用户平台，数据面→基座网关）；`--strict` 时 warn 也失败 | 按提示改文案（界面文案才算，`*.test.ts`/`__tests__` 已排除）；基线 `ops/checks/terminology_baseline.json` 只减不增；旧称的整份豁免与逐行豁免写在脚本里的 `OLD_TERM_DOC_EXEMPTIONS` / `OLD_TERM_LINE_EXEMPTIONS`（历史文档不回写，逐行豁免失效会以 warn 报出来）；`--self-test` 只跑负向自证（fixture 里写旧称必须报错） |
| `backend-pytest-postgres`（`--full`） | `python ops/checks/pytest_plan.py run postgres`（`SLIPSTREAM_TEST_DATABASE_URL` 由入口脚本给） | ~2m | 同一套测试在 PostgreSQL 上再跑一遍（脚手架见 `api/tests/dialect.py`） | 连不上先按 `docs/plans/w10-00-basics.md` 第 3 节确认测试库还在；方言差异按 `dialect.py` 的开关处理，别改夹具绕过去 |
| `backend-binary-tests`（`--full`） | `cd api && AG_BINARY=<路径> .venv/Scripts/python.exe -m pytest tests/integration/test_ag_validate.py tests/integration/test_apply_binary_gate_real.py tests/unit/test_ag_binary_validate.py` | ~5s | 真基座网关二进制（1.8.0）的 `--validate-only` 与下发校验 | 二进制缺了就装回 `ops/experiments/ag-lab/bin-e14/agentgateway.exe` 或设 `AG_BINARY`；校验不过看渲染出的 config 与二进制版本 |
| `backend-perf-baseline`（`--perf`） | `python api/.venv/Scripts/python.exe ops/checks/perf_baseline.py --json <日志目录>/perf-baseline.json --bundle-dir <构建目录> --real-gateway auto` | 现造库约 20 分钟；复用 `SLIPSTREAM_PERF_DATABASE_URL` 给库时约 3–5 分钟 | 性能基准（W6 票 70 / ADR-042）：列表翻页三项 ≤300ms、看板四个报表请求全部返回 ≤1s、保存到生效 ≤2s（真实基座网关那行才是权威，假适配器那行只作日常对照）、首页可操作 ≤1s（无头浏览器）、看板一页压缩后 ≤500KB（读 `check-bundle`）、删除挂约 10 万事件的上游模型 ≤2s；每项 10 次取中位数，默认超标即失败 | 先看打印的「项目/实测/目标/结果」表与 JSON 里每项 note：报表慢看 `api/src/l05_service/aggregates.py` 的扫描次数与索引（票 71）、保存慢看适配器的 `--validate-only` 与落盘、删模型慢看后台清理任务 `usage_cleanup` 是否在跑。目标数字不许为达标而改；本机或 runner 慢到不具代表性时用 `--report-only` 只出报告 |
| `backend-real-gateway-contract`（`--full`） | `cd api && AG_BINARY=<路径> .venv/Scripts/python.exe -m pytest tests/real_gateway` | ~1 分钟 | 票 43 的真实网关联调：起钉住二进制（端口 3800-3999，三个管理监听 off）与两个模拟上游，走建上游、导入模型、下发、签发连接密钥、10 个请求、拉取计费，断言公开模型/上游模型/上游接入点归属、成本与花费、尝试链只有真实上游调用 | 默认 pytest 不收集该目录（`api/pyproject.toml` 的 `norecursedirs`），显式传路径才跑；二进制缺失是失败不是跳过；红了先看网关日志（`gateway.log`）与 OTLP 尝试链；持续集成的真实网关任务显式跑该目录，网关版本与 Dockerfile 对齐 |
| `frontend-contract-dependency-direction` | `cd web && node scripts/check-dependency-direction.mjs` | ~1s | 依赖方向（规范 18.4）：`components/ui` 不得引用业务组件与页面，`lib` 不得引用 `components` 与 `pages`（`import type` 也算）；存量 11 行反向引用（7 个文件）按文件登记在脚本的 `ALLOWED` 里只提示不修，清单外新增即失败 | 新写的反向 import 改结构（把共用类型/组件挪到下层）；确实是存量就在脚本 `ALLOWED` 里加一行并同步 `DESIGN.md` 第 20 节的 G-10 基线 |
| `frontend-contract-dashboard-date` | `cd web && node scripts/check-dashboard-date-guard.mjs` | ~1s | 看板日期上限：报表请求与时间范围选择器都不许越过合同里的 366 天上限 | 按失败断言名找对应页面或 `web/src/lib/reports/time-range-picker/window.ts`；改日期上限要同时改合同与实现 |
| `repo-gate-list-consistency` | `node ops/checks/gate_list_consistency.mjs` | <1s | 门禁清单一致性（票 195 扩到参数）：`ops/verify.ps1` 的 Add-Gate、`ops/verify.sh` 的 gate_*、`ci.yml` 的 run: 里真正执行的检查脚本**按名字与参数**都一致（注释与帮助文本不算，`$BUILD_DIR`/`$BuildDir` 归一成一个占位符）；后端测试不许在入口脚本里直接写 `-m pytest` suite 参数，档位必须来自 `ops/checks/pytest-plan.json`，且三处引用的档位集合一致。只登记有意分处的差异：脚本级（`nightly_browser_audit.mjs` 只在 CI 夜间任务、`responsive_matrix.mjs` 与 `ui_layout_regression.mjs` 只在本地门禁）与参数级（`check-bundle.mjs`、`perf_baseline.py`） | 新增检查脚本时三处一起登记（外加这张表）；确认是有意只在一处（或参数确实不同），就写进脚本的 `KNOWN_DIFFERENCES` / `KNOWN_ARG_DIFFERENCES` 并写清理由。登记失效（差异消失或位置变了）同样失败，别留着过期登记 |
| `repo-list-contract` | `node web/scripts/list_contract_gate.mjs` | <1s | 列表契约三条（规范 6.2、7.7、10.3、13、17.6；DESIGN.md 第 20 节）：列表走服务端分页且总数取后端 total、每个 surface 未登记的竖向滚动容器为 0（取消旧「非 fill 上限 1」，新增浮层正文 surface）、大数据量列表有选择列与批量动作、批量删除走确认 | 按失败行改对应的列表组件：分页改回服务端模式、给主表加 `fill` 并去掉页面里多出来的 `overflow-y-auto`、补选择列与批量条；登记例外只加在 DESIGN.md 第 6 节，别在脚本里加白名单 |
| `repo-reference-integrity` | `node ops/checks/reference_integrity.mjs` | ~1s | 引用完整性（票 195）：`ops/checks`、`web/scripts` 与 `*.test.*` 里对 `web/src` 的引用必须解析得到——`await load("/src/…")` 之后的成员访问必须是该模块仍有的导出，出现的 `slipstream.*` 存储键必须在 `web/src` 里有整键或同一命名空间。2026-12-17 两次事故（`getNotificationsSnapshot`、`slipstream.notifications.v1`）都是删了实现、检查还在守空气 | 删/改实现时一并改检查：要么换成现存导出、要么改成 `typeof x.y === "undefined"` 这类负向断言（负向断言不算引用）；存储键随实现删除就删掉脚本里对它的读写。注释里的提及与「不得再出现」的断言不会误报 |
| `repo-isolated-target-guard` | `node ops/checks/isolated_target_guard.mjs` | ~1s | 隔离目标守卫（票 222、225）：探针默认目标必须为空（由脚本自起隔离站点），只有显式目标才指向外部实例；扫描 `ops/checks` 下 `.mjs` 与 `.py`（含 `lib/`，跳过 `.logs`、`node_modules`）；内置自检覆盖会话库空目标、`lib/` 与 `.py` 的固定端口字面量、调用方空目标、冒烟脚本不传 `--base` 停跑且不发请求 | 把固定端口写回默认目标（默认回落、`default="http://127.0.0.1:…"`、`BASE = "http://…"`）会被扫红；缺目标必须报错或停跑，不要加回落；冒烟脚本不传 `--base` 必须报错退出 |
| `repo-spec-consistency` | `node ops/checks/spec_consistency.mjs` | <1s | 规范内部口径一致（规范 0.2、0.6、第 22 章与 G-20）：0.2 与 0.6 写出同一条优先级链（红线 > 已登记的例外 > 组件库默认 > 页面自定义）、同一条「0.3 的八条红线不接受例外」，0.6 的规则档与默认值档例外指向 0.2 的分档；22.1 至 22.6 每项只写条款号与证据类型、引用的条款号都存在；全文没有跨章重复的整句；点击预算、热区、搜索防抖、行长、对比度的数值各只有一个出处 | 改这几节时保持单一出处；只改一处会被拦下，按失败断言名回查对应条款（0.6 要求同一件事只允许一个出处，第 22 章只写条款号） |
| `checks-responsive-matrix`（`--full`，只在本地） | `node ops/checks/responsive_matrix.mjs --dist <构建目录>` | ~6 分钟 | 八档视口（375/640/768/1024/1280/1536/1920/2560）逐页断言布局：壳层限宽与满宽、表格列宽、弹窗与抽屉视口约束、窄屏列表高度（筛选收起、分页精简、表体至少两行完整可见）、命令面板与搜索，每条失败带视口与页面 | 本机要有 Edge 或 Chrome，没有就进跳过表；矩阵自带隔离站点（端口 3777，不碰 3700/3600），造数靠 `SLIPSTREAM_AG_ADMIN_ADDR=off` 让保存立即生效；`--only <id 前缀>` 只跑指定用例，改前端后要先重建 dist 再跑；报告在 `ops/checks/.logs/responsive/` 下 |
| `checks-ui-layout`（`--full`，只在本地） | `node ops/checks/acceptance/ui_layout_regression.mjs --web-root <构建目录>` | ~100 秒 | 永久浏览器几何回归（规范 6.2、6.4、7.4、12、14.2、14.3、15.2、15.4、19.4）：弹窗滚动归属与标题/底栏固定、关闭按钮命中、文本域最小行数、获取上游模型弹窗（discover 30 模型列表在 DialogBody 内单一滚动、固定底栏不遮列表、Enter 不误导入）、新建用户弹窗、日志表格吸顶与操作列、抽屉/移动导航关闭、模型试验窄屏发送按钮与 Tooltip 越界、短视口浮层可达、页面无横向溢出；断言只用渲染后的几何与命中（`getBoundingClientRect` / `elementsFromPoint` / `scrollHeight`），不锁 class 名（2026-12-23 起覆盖 discover / create-user 等新用例，具体以脚本头注释为准） | 本机要有 Edge/Chrome，没有就进跳过表；默认自起隔离站点（临时 SQLite + seed_demo，不碰 3700/3600），吃本轮构建产物；按失败断言的视口/页面与实测几何定位组件，改完重建临时构建目录再跑；`--channel` 指定浏览器通道、`--out` 指定证据目录；证据在 `ops/checks/.logs/acceptance/ui-layout-regression-<stamp>/`；不要放宽阈值或删断言 |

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
| `browser-audit` | 仅夜间（schedule）：`node ops/checks/nightly_browser_audit.mjs --channel chrome --out ops/checks/.logs/ci-browser`，串行跑响应式矩阵（responsive）、全站交互审计（interaction）与永久 UI 布局几何回归（ui-layout）三个审计，逐页截图与报告上传 | 不拦（report-only） |
| `freeze-deps` | 仅手动：冻结 `requirements.lock` 并上传（票 36） | 不拦 |

本地复现夜间浏览器审计：先 `cd web && npm run build`（三个审计脚本都要求 `web/dist` 存在），再在仓库根跑上面的 `nightly_browser_audit.mjs` 命令；默认串行跑 responsive、interaction、ui-layout 三个审计，`--audits` 可只跑其中几个（如 `--audits ui-layout`）；产物在 `ops/checks/.logs/ci-browser/`，与 CI artifact 同名。

## 证据与清理约定

- `.logs/` 只保留被文档引用的最新批次（当前：`acceptance/20261118-202505`、`interaction/20261118-183422`），其余运行记录可随时删除；它们本来就不入库。
- `ops/verify` 的构建产物与逐步日志都在仓库内 `.scratch/tmp` 的临时目录：成功即删，失败保留并在结尾打印路径。
- 临时探针脚本不要提交到仓库：放 `.logs/` 用完即删；新增稳定脚本按「测试/门禁落点判定」放 `checks/` 或 `web/scripts/`。
- `experiments/ag-lab/evidence/` 是历史实验原始证据，新增架构改造不需要往这里加。
