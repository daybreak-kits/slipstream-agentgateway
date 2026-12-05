# 遗留事项（2026-11-26 记录）

实施过程中暂停处理、等用户整体审核后再一起办的事。每条都写明为什么留着、恢复条件是什么。

## 1. 票 36：依赖锁文件（W1）

- **状态**：未实施，票仍是 `ready-for-agent`。
- **原因**：票 36 要求 `api/requirements.lock` 由 GitHub Actions 的 `freeze-deps` 任务产出（Linux Python 3.12 环境冻结，避免在 Windows 上冻出不兼容的锁文件），再取回提交。当前分支不 push、不能触发 Actions，本机也跑不了该 workflow。
- **用户裁定（2026-11-26）**：先不处理 GitHub Actions，记录下来，等整体审核后再一起处理。
- **恢复时要做的**：
  1. 票 39 已经把 `alembic` 加进 `api/pyproject.toml`，所以冻结必须在票 39 之后跑（现在正是），否则镜像里没有 alembic、启动迁移会失败。
  2. 触发 `.github/workflows/ci.yml` 的 `freeze-deps`（workflow_dispatch），取 artifact `requirements-lock-t36`。
  3. 把产物提交为 `api/requirements.lock`；改 Dockerfile 按锁文件安装（票 36 清单）。
  4. 顺带核对 CI 全绿（本机无法执行 GitHub Actions，W1 票 32 只做了结构校验）。

## 2. GitHub Actions 的真实运行

- 票 32 的 workflow 只做了 YAML 结构校验，没有在 GitHub 上真跑过（不能 push）。
- 同上，等审核后一起处理。

## 3. 环境相关的临时物（收尾时清理，不要现在动）

- worktree 都在 `C:/Users/microsoft/worksapce/webdev/w10-worktrees/`（t28…t47 等），全部票做完后按 skill 第 9 步清理。
- `C:/Users/microsoft/worksapce/webdev/w10-venv`（复制版 venv，worktree 的 api/.venv junction 指向它）与 `w10-eb/esbuild.exe`、`w10-build-test/` 都是本机绕开权限问题的临时件，收尾时一并确认。
- PostgreSQL 测试容器 `slw10-pgtest`（PostgreSQL 16.15，127.0.0.1:15432，postgres/slw10-pgtest）仍在运行，属于用户已授权的 W2 测试库；W7 的清理清单里要包含「删不删它」。
- 票 38 的 Docker 实测证据在 `.scratch/system-overhaul/evidence/t38-probe/`（已被 .gitignore 忽略），W7 清理时决定去留。

## 4. 已知偏离与加项（已在各票回执记录，收尾统一过目）

- 票 34：`--no-server-header` 只加在 Dockerfile/README/docs 的运行命令里；`api/src/l06_api/cors.py` 还有一份无引用的旧通配符实现未删。
- 票 35：`index.html` 压缩响应的 `Vary` 头出现两次 `Accept-Encoding`（FileResponse + GZipMiddleware 各一次，RFC 允许）。
- 票 39：`alembic/versions/0001_baseline.py` 与 `api/src/l06_api/field_filter.py` 的格式由 lead 补提交 `dcb923b`。
- 票 67（未做）：视觉第五问的「数值列等宽右对齐」是 spec 之外的加项，实施时要在回执明确。
## 5. 票 43 与票 49 的偏离（2026-11-26 记录）

- **票 43（真实网关归因修复）的三条边界**：
  1. 只在 ingest 时关联尝试链：OTLP 的 attempt 晚于 usage 抓取、且该事件已被计价时，它保持 unpriced（不猜、不兜底）；若要在迟到场景补价，需要在计价/重定价路径再关联一次。
  2. 协议名在适配层（api/src/l03_adapters/agentgateway/usage.py 的 _provider_fact）置空，真实 wire 值只留在 raw_json；任何按 provider 列读数据的旧代码都会看到空串。
  3. 没有 correlation_key 的历史行/演示行按票 40 口径保留 wire 里的 display provider，不再尝试解析接入点。
- **票 43 的环境限制**：从 junction 启动 agentgateway.exe 时子进程写不了 config.yaml 与 SQLite，必须用普通路径的二进制副本（本机 C:/Users/microsoft/worksapce/webdev/w10-ag/agentgateway.exe）并设 AG_BINARY。
- **票 49 的 PG 文档密码偏差**：README 与 docs 里 PG 测试库示例密码写成 slw10_test，实际容器口令是 slw10-pgtest（连错会 FATAL: password authentication failed for user "postgres"）。W8 文档对齐时已改成实际口令，了结。
- **票 49 的 CI 局限**：本地 venv 没有 PyYAML，.github/workflows/ci.yml 只做了结构人工核对；真实解析以 GitHub 侧为准（与第 2 条一起等审核后处理）。

## 6. 票 51 的偏离（2026-11-26 记录）

票 51（W3 甲-3/甲-4：四详情接口、版本号与 409、错误唯一形状）交工回执里的偏离，按 lead 要求收在这里；票 53 服务端化后其中第 1 条可收紧。

1. **version 字段可选**：所有 PATCH/PUT 的 version 声明为 int | None，None 表示无前置条件，带上就必须匹配。未强制必填的原因是当时约 30 处既有测试与票 53 前的整页前端都不带；票 53 页面改成按行保存后可以改为必填。
2. **设置四段版本号放查询参数**：策略/护栏/MCP 的写接口用 ?version=N；设置页 PUT /api/v1/settings 例外，用 body 顶层 version（body 本身是 {values:...} 信封）。
3. **ApiKeyIssue.user_id 忽略而非拒绝**：契约已不再声明，旧客户端多传不会 422，归属只看路径上的用户编号。
4. **自服务写不加版本**：PATCH /api/v1/auth/me、PUT /api/v1/auth/preferences、change-password 写 users 行但不做 409（加前置条件会打断登录/改密流程）；管理员 PATCH /api/v1/users/{id} 有版本校验。
5. **追加表无版本**：ledger_entries、audit_logs、gateway_usage_events、config_revisions 没有 version 列，列表行不带版本；「每行带 version」按可编辑行解释。
6. **没有 Alembic 0003**：本票没有表结构改动，0001 baseline 已建全部 version/updated_at_ms 列与唯一约束；加空迁移只会制造噪音。
7. **ListEnvelope 双轨**：生成的 ListEnvelope_<Model>_ 具体类型与手写泛型 ListEnvelope<T> 并存（字段一致，生成别名目前无人引用）；收敛需要改 ops/contract/gen_ts.py 模板。
8. **未加版本前置条件的端点**：上游密钥行的 PATCH/DELETE、/model-targets/batch、成员 DELETE（它们会递增上游/公开模型版本，但不校验前端持有的版本）。
9. **mask 的口径**：交底说删「前端声明了、后端不返回的 mask」，代码事实是 ApiKeyOut.mask 后端确实返回、予以保留；真正不返回的是签发结果里的 mask，已从 IssuedApiKey 删除（只留 id/key）。
10. **范围外顺手**：admin_roles PATCH、成员 PATCH、上游 transforms PUT 也加了版本校验；顺手修了票 50 遗留的 mypy 新增（api/src/l06_api/routers_my_models.py:52）。GET /api/v1/reports/trend、POST /api/v1/upstreams/{id}/test-connection、GET /api/v1/users/{id}/balance/precheck 属票 54（甲-5）删除，本票未动。

## 7. 票 55/56/57/59 的偏离（2026-11-27 记录）

- **票 55**：运行态探测做成独立 RuntimeProbe Protocol + 模块级默认实现（没有往 DataPlaneAdapter 加强制方法，契约测试要求 FakeAdapter 仍合法）；工厂按次解析适配器；conftest 默认 SLIPSTREAM_AG_ADMIN_ADDR=off 并还原；Windows 关闭端口 connect 拒绝约 2 秒，离线检测实际约 17 秒。
- **票 56**：真实 AG 1.7 在 file store 下 /api/runtime 的 configReload.synchronized 恒 true（20ms×400 次不变），确认改为 GET /api/config/effective 连续 2 次与渲染结果比对（不可用回退 runtime）；渲染新增由部署 secret_key 确定性派生的 config.session.key，避免网关重写监视文件造成假 404；充值从 keep-booked 改为严格事务（网关确认失败会回滚充值并 502），产品需知悉；reconcile/usage_pull 保留 booked-then-apply（ADR-038 例外）；既有 tests/real_gateway/test_gateway_contract.py 仍用旧 /admin 路径，留给 W7 清；W8 丙-1 已清掉。
- **票 57**：
  1. 上限清理排除当前 active 版本（保证启动对账/失败恢复可重放），完整内容条数可能等于上限+1。
  2. 未按 ADR-037 #5 在服务端禁止回滚「自动调整」版本（票面只要求摘要行不能回滚），票 61 只在前端展开；是否服务端限制待用户审核。→ 2026-11-28 用户裁定：服务端拦（修订注记已记入 ADR-037），交 W8 整改，见 `docs/plans/w10-w8-review-fixes.md` 甲-2；W8 甲-2 已实施（自动版本回滚 422）。
  3. trigger 只有枚举值（manual/auto/rollback），中文「自动调整」留给票 61 前端渲染。
  4. 回滚确认在 file store 只能依赖 synchronized（项目无 YAML 解析器，config_matches 只收 GatewayIR），管理接口 off 视同成功；「已生效」由 real_gateway 数据面请求证明。
  5. 上游「展示名/备注」在 W2 schema 无对应列，用 upstream.alias/upstream.name、cost_*、markup_bp、public.note 作等价验证；上游模型 name 是调用名，改它算内容变化。
  6. AG 适配器 marker/applied_hash 语义改为归一化内容哈希：票 56 之前产生的含 config.session 的旧行会触发一次启动重下发（每次启动重复，直到被新版本取代）；生产/主仓行无 config.session，不受影响。
  7. 手动同内容下发仍重新下发但不新增版本（ADR-037 #4）。
- **票 59**：写操作前端超时放宽到 180 秒（5 个以上保存同时排队仍可能被前端先判超时）；价格页等少量入口沿用原通知文案；无 DOM 测试栈，反馈类组件靠静态渲染与 mock 验证。

## 9. 票 71 的冷首开与测量口径（2026-11-27 记录，用户已裁定）

- **看板四个报表请求**：热路径（同一回流周期内命中报表缓存）约 26ms，达标；**冷首开**（缓存为空，例如用量回流后的第一次进入看板）约 2.6s，其中 timeseries grouped 约 2.3s 是唯一超 1s 的部分。
- 原因：timeseries grouped 需要公开模型名与金额列，覆盖索引要 11 列（1M 库 +255MB），SQLite/PG planner 实测仍不走该索引，因此未采用；未引入按天预聚合表（属口径变更，票面写「必要时」）。
- perf_baseline 的看板数字现在是缓存命中后的稳态值；票 70 改造前 29.8s 是无缓存的冷值，两者口径不同。
- **用户裁定（2026-11-27）**：接受「冷首开约 2.6s、之后 26ms」，记入已知边界（已补 docs/DELIVERY.md §4.1 第 9 条）；不另开按天预聚合表票。
- 另：票 74 把迁移头指针测试改成读 head_revision，票 71 跟到 0004；以后加迁移不必再改该测试。

## 10. W8 整体审核后的整改（2026-11-28 记录）

- 已实施：甲-1 启动对账补密钥文件；甲-2 服务端拒绝回滚 auto 版本；甲-3 五列表服务端关闭置尾；甲-5 标题去 AG 1.7；甲-6 批量改价整批成败 + 逐行 version；甲-7 价目导入补 billing:cost；甲-8 四类批量删除整批成败；甲-4 跳过。
- 已实施：乙-1 两道契约检查 21 项（146/146、48/48）；乙-2 check-ui-foundation 主动退出（>120s → 约 8s）；乙-3 日志模型不一致 HoverInfo；乙-4 未读数口径；乙-5 失败标题（可选）；乙-6 批量改价共用弹窗走 importPrices；乙-7 导入按钮权限；乙-8 批量删除前端。
- 已实施：丙-1~丙-6（real_gateway 12/12、归一化哈希、CA bundle、seed 临时目录、.tmp 忽略、删 cors.py、回滚用例目标改 manual）；丁-1/2/2b/3/4/5 文档与 ADR 状态。
- 仍然开着：票 36 依赖锁文件与真实 GitHub Actions 等用户整体审核后处理；乙-6 跨页勾选无 version 是用户 2026-11-28 明确接受的缺口；乙-6/乙-8 浏览器三场景未做，留给集成后验收；bin-e14 带 Low 完整性标签，需复制到普通路径并设 AG_BINARY（或调整 verify）才能跑真实网关门禁；`ops/verify.ps1 --full` 尚未最终跑完。

## 11. W11 之后的遗留清理（2026-12-05 记录）

用户 2026-12-05 说「可以开，推进吧」（m09949），本轮清理死代码、核对文档、盘点仓库外临时物；范围不含已在本轮之前完成的「批次 4」（结构项 14–18、删离线 mock 域、分支清理，见 aab69dd 及之前的提交）。

### 已关闭

- **死代码（后端 9 处）**：`l02_domain/ir.py` 的 `HEADER_SEGMENTS`/`BODY_SEGMENTS`/`TRANSFORM_SEGMENTS`、`l02_domain/models.py` 的 `ClientApiKey`、`l03_adapters/agentgateway/render.py` 的 `with_default_actions`、`l05_service/aggregates.py` 的 `_MONEY_METRICS`、`l05_service/rendering.py` 的 `apply_configuration`/`rollback_to_revision`、`l06_api/routers_reports.py` 的 `_METRICS`。
- **死代码（前端 53 个导出 + 1 个整文件）**：清单见 `.scratch/deadcode/ts_todo.md`（不被跟踪）；`web/src/lib/gateway-ports.ts` 整文件删除（三个导出连锁零引用）。
- **ListEnvelope 双轨（原第 6 节第 7 条）**：`ops/contract/gen_ts.py` 现在把 `ListEnvelope_<Model>_` 具体 schema 折叠成一个泛型 `ListEnvelope<T>`（OpenAPI 表达不了 Pydantic 泛型），不再生成 14 个具体别名与 `HTTPValidationError`；前端 4 处具体别名用法改 `ListEnvelope<Xxx>`，`web/src/lib/control-plane/types.ts` 的泛型改为契约泛型的别名。
- **文档陈旧点**：README（适配器描述、AG 1.7 风险注记、图片词元注记、ADR 编号到 050）、DELIVERY（AG 1.8 门禁、权限键 38 个、已知边界加版本限定）、DESIGN-AUDIT（mock 域已删的落点与现行检查方法）、GLOSSARY（AG 1.8、mock 投影注记）、DECISIONS（ADR-010 实现引用、ADR-028 下发入口改 Rollout）、contracts/transforms-compiler.md（default_response_header_deletes）、plans/w11（scrollable 已删）、SECURITY（图片词元版本限定）、`api/scripts/seed_demo.py` 注释。

### 仍然开着

- 票 36 依赖锁文件与真实 GitHub Actions（与第 1、2 节相同：不 push 就做不了，等整体审核）。
- `ops/verify.ps1 --full` 尚未最终跑完；钉住的 AG 二进制在 `ops/experiments/ag-lab/bin-e14/agentgateway.exe`（含 .sha256），`--full` 时用 `AG_BINARY` 显式指向即可跑真实网关项。
- 票 43 的 junction 限制（第 5 节）仍然成立：从 junction 启动的 AG 子进程写不了文件，真实网关测试要用普通路径副本。
- 乙-6 跨页勾选无 version、乙-6/乙-8 浏览器三场景（第 10 节）仍按原口径保留。
- PostgreSQL 测试容器 `slw10-pgtest`（127.0.0.1:15432，postgres/slw10-pgtest）仍在运行，去留待用户定。
- 仓库外临时物（等待用户点头后再删，均无 git worktree 注册）：`C:/Users/microsoft/worksapce/webdev/` 下 `w10-layout-*.mjs` 13 个（60K）、`w10-layout-dist` 28K、`w10-layout-run` 1.6M、`w10-layout-shots` 8.1M、`w10-layout-tmp` 0、`w10-venv` 157M、`w10-worktrees` 20K、`w6-worktrees` 4K、`w7-worktrees` 0、`w8-worktrees` 0。
- `.scratch` 内的大件（本轮未删，等用户确认；保留 `*.md` 追踪文档、`.scratch/shots/` 验收截图、`.scratch/deploy_*.sh`）：`s2f99584c.jsonl` 105M、`agentgateway-1.7.exe` 102M、`ag18-windows.exe` 107M、`ag18-mirror.exe` 17M、`ag18parts/` 107M、`system-overhaul/` 160M、`tmp/` 54M、`aglive.db` 7.2M、`ag.db` 1.7M、`logs2.jsonl` 1.6M、`modelsdev.json` 6.5M、`ag18/` 3.6M。
