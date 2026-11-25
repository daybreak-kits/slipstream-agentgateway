# 08 · 运行时稳定性与故障恢复审计

## 结论

1. **P0** 基座网关进程死活与用户平台三个可观测端点完全解耦：杀死基座网关前后 `/admin/config/status`、`/admin/health`、`/admin/system-status` 的输出逐字相同，日报状态检查还报 `config_hash: ok`（L1，已复现）。
2. **P0** 下发失败（含回滚失败）后 FAILED 版本行被请求异常的 session 回滚吞掉，运维在配置版本页看不到任何失败留档，与 GLOSSARY「配置版本 = 每次下发的留档，含失败详情」冲突。
3. **P1** 回滚路径从不调用 `materialize_credentials()`，密钥文件被清理后回滚到旧版本必然校验失败；错误提示正确但版本留档缺失。
4. **P1** 基座网关未启动时用量拉取任务每 60s 打一条 ERROR + 完整堆栈（预期状态被当异常）；任务无退避、无运行历史、无用户可见提示（L4，已复现）。
5. **P1** `async def` 的 `/admin/playground/stream` 仍在事件循环里做同步 DB 读（routers_ops.py:522/533）；实测 SQLite 锁等待期间并发 `/admin/health` 从 ~2ms 劣化到 4.2s（最近一次提交只修了 SSE 网络部分）。
6. **P1** 多 worker 启动第二个进程时遥测端口绑定失败只打一条 WARNING 就静默降级，尝试链丢数据；启动脚本/文档没有单 worker 约束（L11，已复现）。
7. **P2** seed 把 25 条未来用量事件写进今天（最多 +11.8h），占据日志默认排序顶部；根因是 `seed_demo.py:450` 用 UTC 当天 08:00–23:59 生成事件（L8，已复现，数量与 Lead 的 27 条差异来自运行时刻不同）。
8. **P2** `refresh_cost_daily` 的 SQLAlchemy Identity map 告警可复现，但实测日聚合行幂等、无重复/错误行；属告警噪声与 flush 风险，不是数据错误（L5，已复现、裁定为无计费错误）。
9. **P2** DELIVERY §6.3 写的 `SLIPSTREAM_JOBS_INTERVAL_SECONDS` 与代码实际读取的 `SLIPSTREAM_JOB_INTERVAL_SECONDS`（单数 JOB）不一致，运维设置间隔会被静默忽略。
10. **P2** 账本链按插入序完全一致（0 处断裂），但 56 组 `created_at_ms` 相同且 API 按时间倒序返回，UI 展示顺序下 `balance_after_micro` 看起来不连续。

## 发现清单

| ID | 严重度 | 目标标签 | 现象 | 证据 | 根因 | 建议方向 | 置信度 |
|---|---|---|---|---|---|---|---|
| R08-001 | P0 | 稳定 / 可诊断 | 基座网关进程在跑与已死，`/admin/config/status`、`/admin/health`、`/admin/system-status` 输出无法区分；日报检查报 ok | 杀进程前后 status 均为 `listening:false`/`process_version:unknown`/`detail:"config file matches last applied hash"`；手工 run_status_check 在进程死后返回 `config_hash: ok`（`site/control-plane.log`，实测 19:53–19:54） | `ConfigApplier.status()` 只读磁盘文件 + 内存 marker，从不探测进程/端口；`adapter.status()` 无健康/版本信息（apply.py:187-216、adapter.py:383-403）；日报检查的 `actual` 就是文件 hash（status_notice.py:76-113） | 适配层增加 `ready()` 探测（readiness 地址或基座网关端口），status() 合并进程态；日报检查分别比「活跃 revision hash vs 运行 hash」与「进程存活」，未知不报 ok | 高（实测） |
| R08-002 | P0 | 稳定 / 可诊断 | 下发/回滚失败时 FAILED 版本行没有落库，配置版本页看不到失败留档 | 密钥文件缺失触发回滚失败后 `config_revisions` 无新增行（仍 7 行）；`Rollout._archive` 会写 FAILED 行，但 `routers_config.rollback` raise APPLY_FAILED，`session_of`（deps.py:81-85）的 `with` 不 commit，异常退出回滚 | session 生命周期在异常路径丢失审计写入；`on_failure="keep-booked"` 只用于自动下发路径，手工 apply/rollback 默认 `raise` | 失败留档用独立 session 或在异常处理器内 commit；给失败下发也写审计日志 | 高（实测 + 代码路径） |
| R08-003 | P1 | 稳定 | 回滚到密钥文件已被清理的旧版本必然失败（校验拒绝、旧配置继续服务），且无失败留档 | 删除 keys/ 中一个 `.key` 后 rollback 返回 502 APPLY_FAILED，错误列出缺失文件；版本表无 FAILED 行（site/rollback.json） | `Rollout.rollback`（rollout.py:152-175）只调 `adapter.rollback/apply`，不调 `materialize_credentials()`，而 apply 路径在 rollout.py:96 有该调用 | 回滚前按目标 artifact 的 key_files 重建凭据；或在归档里存凭据快照 | 高（实测） |
| R08-004 | P1 | 稳定 / 可诊断 | 基座网关未启动时 usage_pull 每 60s 一条 ERROR + 完整堆栈，预期状态被当异常，任务无历史 | 隔离栈起来后 19:51:41 与 19:52:41 两条完全相同的 ERROR 堆栈（`site/control-plane.log`，L4-usage-pull-errors.log） | `open_readonly`（usage.py:69-74）对缺库抛 AppError；`JobRunner.run_forever`（runner.py:89-95）对所有异常 `LOGGER.exception` 后按固定间隔重试，无退避/抑制/运行历史 | 区分「依赖未就绪」与「真失败`：缺库降级为 INFO/WARN 一次；加指数退避与 `job_runs` 历史表/API | 高（实测） |
| R08-005 | P1 | 性能 / 稳定 | `async def /admin/playground/stream` 在事件循环里同步查库；并发 health 被卡 4.2s | `routers_ops.py:522` `_registered_max_output_tokens`（内含 `user_model_parameters(session)`）+ `:533` `ensure_playground_identity(session, commit=True)`；EXCLUSIVE 锁实测见 repro_async_stall.py 输出：playground 5.5s、并发 health 4.2s（正常 ~2ms） | W9/75fc3d4 只把 SSE 转发从 `httpx.Client` 改 `AsyncClient`，路由前段同步 DB 调用未改；其余端点都是 sync def 在线程池不受影响 | 把这两处 DB 调用挪到 `run_in_threadpool` 或在依赖层异步化；事件循环上禁止 session I/O | 高（实测） |
| R08-006 | P1 | 稳定 | 多 worker / 多副本第二进程遥测端口绑定失败只 WARNING 静默降级，尝试链丢数 | 在 3899 起第二个 `server:create_app`（同 4398），日志 `agentgateway 遥测接收器 127.0.0.1:4398 绑定失败…请求尝试链降级`，health 仍 200（L11-multi-worker-telemetry.log） | `TelemetryReceiver.start`（telemetry.py:251-285）用 `_port_available` 探测后失败即 WARN+return False，无启动失败升级；文档只说「多副本只一个进程开任务」，无 worker/遥测约束（DELIVERY §6.3） | 启动时把遥测不可用暴露到 system-status/health；文档钉死单 worker 或给遥测端口独立 per-worker 分配 | 高（实测） |
| R08-007 | P1 | 稳定 / 整齐 | 文档间隔环境变量名与代码不一致，设置的 job 间隔被忽略 | DELIVERY §6.3 写 `SLIPSTREAM_JOBS_INTERVAL_SECONDS`，代码 `settings.py:132` 字段 `job_interval_seconds` → `SLIPSTREAM_JOB_INTERVAL_SECONDS`；实测设 `JOBS=5` 后仍 60s 才重现第二条 ERROR | 文档拼写错误（复数） | 修正文档或兼容别名 | 高（实测 + 代码） |
| R08-008 | P2 | 整齐 / 可诊断 | seed 写未来用量事件，占据日志默认排序顶部 | `seed_demo.py:447-457` `start_day=datetime.now(UTC)` 当天 00:00 + `hours=rng.randint(8,23)`；临时库 252 条中 25 条未来（+0.01h~+11.77h），默认排序 `started_at_ms DESC`（routers_usage.py:58-59）前 5 条全是未来事件；日报 `user_daily` 把未来事件计入 `2026-11-23` | 生成逻辑没把当天事件限制在 now 以前；注释（seed_demo.py:527-530）承认「seeded day can contain future timestamps」却未修 | 把当天 `hours` 上界按当前 UTC 小时裁剪；或整体回拨一天 | 高（实测） |
| R08-009 | P2 | 稳定 / 整齐 | `refresh_cost_daily` 的 Identity map 告警可复现，但日聚合数据正确 | 手动 pull 后日志出现 `usage_ingest.py:667 SAWarning: Identity map already had an identity for CostDailyORM…`；独立会话重跑 refresh 前后 12 行完全一致（L5） | 同会话内 `session.delete(old)` 后随即 `session.add(CostDailyORM(同 PK))`，flush 前 identity map 未清（usage_ingest.py:638-667） | 删除后先 `session.flush()` 再 add，或用 `session.merge`/bulk upsert | 高（实测） |
| R08-010 | P2 | 稳定 | 下发写配置与写 `.hash` marker 是两次独立 `os.replace`，中途崩溃会让两文件不一致 | `apply.py:76-82` 写 config + `:110-115` 写 marker，中间无事务；`status()` 以文件 hash 与 marker 比对，崩溃窗口报 drift 或错误 ok | 两个原子文件操作不是一个原子组 | 单文件内嵌 hash 或写 journal/先 marker 后 config 并校验恢复 | 中（代码路径） |
| R08-011 | P2 | 可诊断 / 整齐 | 账本链按插入序无断裂，但 API 按 `created_at_ms DESC` 返回且大量时间相同，展示顺序下 balance_after 不连续 | 252 行 ledger 按 rowid 重放 0 处不符；56 组 `created_at_ms` 重复；`routers_usage.py:118` 只按 `created_at_ms DESC` 排 | 同时写入的行共享毫秒时间戳，缺少单调序号/ tiebreaker | 排序加 `id`/rowid tiebreaker；或账本行带 sequence 列 | 高（实测 + 代码） |
| R08-012 | P2 | 稳定 / 可诊断 | SQLite 未启用 WAL / busy_timeout；后台批量写与前台写无隔离保障 | `l04_repo/base.py:16-22` 仅设 `check_same_thread=False`，无 `PRAGMA journal_mode=WAL`、`busy_timeout`；PostgreSQL 事务隔离未配置（默认 READ COMMITTED） | 引擎配置缺失 | 生产 SQLite 显式开 WAL + busy_timeout；明确 PG 隔离级别与重试策略 | 中（静态） |
| R08-013 | P2 | 稳定 / 可诊断 | 并发下发两请求都 200，版本表按提交先后决定 active，无请求顺序保证 | 同时发 A/B 两次 apply：A(26ms 前) 先写、B 后写且 final active=B；内容相同无可见损坏（site/concurrent-*.json） | `Rollout.apply` 先渲染再写盘、最后 `_archive`，无跨请求锁/乐观并发 | 对配置目录 + 版本表加进程内/DB 级锁，或带 expected_revision 版本号 | 中（实测） |
| R08-014 | P2 | 可诊断 | 失败下发/计费异常要查多处：日志、config.yaml+hash marker、config_revisions、system-status、usage 日志；缺少请求标识把磁盘态与用户提示串起来 | `/admin/config/status` 只有 hash/detail，失败 apply 响应有 request_id 但版本表无行；L1/L2 实测跨 4 处定位 | 无统一事件关联 ID 贯穿磁盘写、版本行、通知、日志 | 在 config_revisions 写 request_id；通知中心带 revision id 与探测详情 | 高（实测） |
| R08-015 | P3 | 整齐 | 先查后改路径集中但无 DB 级约束：余额扣减、账本重算、日聚合刷新都是读后写 | 扫描脚本 `check-then-write-scan.txt` 列出 balances.py:182、usage_ingest.py:262/333/633/671 等；SQLite 靠单写锁、PG 下并发可能交错 | 无 `SELECT … FOR UPDATE` / 版本列 / 唯一约束保护 | PG 下给关键路径加行锁或事务隔离测试 | 中（静态） |

## 专项测量

### 全量 pytest（唯一由 R08 执行）

| 指标 | 值 |
|---|---|
| 命令 | `cd api && .venv/Scripts/python.exe -m pytest -rA --junitxml=…` |
| 结果 | **1064 passed, 8 skipped, 0 failed**, EXIT 0 |
| junit | tests=1072, failures=0, errors=0, skipped=8, time=246.245s |
| 墙钟 | 250s（含启动/收尾），pytest 自报 246.71s（0:04:06） |
| 告警 | 90 warnings；90% 为 starlette `cookies=<...>` DeprecationWarning（test_role_migration 75 条）、1 条 httpx/testclient 弃用；业务告警为「disk full 测试注入」与 E20 conditional 密钥提示 |
| 证据 | `pytest-full.log`、`pytest-junit.xml`、`pytest-summary.txt` |

8 个跳过**全部同一原因**：agentgateway 真实二进制未通过 `AG_BINARY` 环境变量提供（`test_ag_validate.py:32` ×2、`:78` ×1、`test_apply_binary_gate_real.py:34` ×1、`test_ag_binary_validate.py:81` ×4）。本审计另用隔离栈的真实二进制完成了 `--validate-only` 下发（apply 200、`validation_note: "Configuration is valid!"`），等效覆盖该类跳过的一部分。

### 阻塞调用清单（async def 路径）

| 文件:行 | 所在 async 函数 | 阻塞操作 | 性质 |
|---|---|---|---|
| `api/src/l06_api/routers_ops.py:522` | `playground_stream` | `_registered_max_output_tokens` → `user_model_parameters(session)` 同步 SQLAlchemy 查询 | 事件循环阻塞，**已实测 4.2s 连累 health** |
| `api/src/l06_api/routers_ops.py:533` | `playground_stream` | `ensure_playground_identity(session, commit=True)` 同步查+写+commit | 事件循环阻塞 |
| `api/src/l06_api/routers_ops.py:534` | `playground_stream` | `AesGcmBox(...).decrypt` CPU 密码学（短 key，低风险） | 事件循环 CPU |
| `api/src/l06_api/app.py:172-180` | `_request_id_middleware` | 仅 `request.headers.get` / JSON 响应，无阻塞 I/O | 安全 |
| `api/src/l06_api/auth_middleware.py:28-55` | `dispatch` | 仅 cookie/header 解析 + `call_next`，无 DB | 安全 |
| `api/src/l03_adapters/agentgateway/telemetry.py:170/197` | OTLP 接收 | `request.body()`/`headers.get` 为 async 友好；daemon 线程内 `time.sleep(0.01)` 不在事件循环 | 安全 |

其余后端端点均为 `def`（FastAPI 自动放线程池），同步 DB/HTTP 不阻塞事件循环；`model_test.py:91`、`models_dev.py:129`、`upstream_ops.py:477/500` 的 `httpx.Client` 虽是同步调用，但都在线程池端点或日报 job 中，**不是**同类事件循环 bug。复跑：`repro_async_stall.py`、`scan_async_blocking.py`。

### 先查后改路径清单

| 路径 | 文件:行 | 读→写 | 并发/崩溃风险 |
|---|---|---|---|
| 余额扣减 | `l05_service/balances.py:60-89`（`_apply_delta`） | `session.get(UserORM)` → 改 `balance_micro` + `flush` | SQLite 单写锁保护；PG 下无行锁，两个扣减可丢更新 |
| 账本链 | `balances.py:182-207`（`reconcile_balances`） | `select(ledger)` 求和 → 写 adjust + 改 balance | 读后写；实测时间并列导致展示序断裂（R08-011） |
| 重算账本 | `usage_ingest.py:333-379`（`_drop_entries`） | 查 cost/charge/ledger → `session.delete` → 重建 charge | 中途崩溃丢旧账且新账未写（单事务 commit 保护，SQLite OK） |
| 日聚合刷新 | `usage_ingest.py:633-667/671-705` | 删旧行 → 聚合 → add 新行 → flush | 同会话 identity-map 告警；无并发锁 |
| 配置下发 | `l05_service/rollout.py:63-135` + `l03_adapters/agentgateway/apply.py:49-122` | 渲染/校验/写盘/写 marker/写版本行 | 两次文件 replace 非原子组；并发下发按提交序（R08-010/013） |
| 配置回滚 | `rollout.py:152-175` | 查版本行 → adapter 回滚/重放 → 写新版本行 | 不重建凭据；失败留档被 session 回滚（R08-002/003） |
| 用量拉取游标 | `l05_service/usage_pull.py:20-24` | 读 setting → ingest → billing → 写 setting | 单事务，幂等 by event_id；多副本重复拉取浪费（文档已警告） |

复跑脚本：`scan_check_then_write.py` → `check-then-write-scan.txt`。

### L1 可诊断性实测表

| 观测点 | 基座网关运行 | 基座网关已杀 | 能发现「挂了」？ |
|---|---|---|---|
| `/admin/health` | `status:ok` | `status:ok` | ❌ |
| `/admin/config/status` | hash 匹配、`listening:false`、`process_version:unknown` | 逐字相同 | ❌ |
| `/admin/system-status` | checks 空（日报未跑）；手工跑后 `config_hash: ok` | 手工跑后仍 `config_hash: ok` | ❌（反而误报正常） |
| 基座网关 readiness 端口 3870 | 404（端口在） | 连接拒绝 | ✅ 但要人工知道这个地址 |
| 基座网关自己的 admin UI 3868 | 308 | 连接拒绝 | ✅ 同上 |

### 故障矩阵

| 场景 | 用户可见表现 | 日志线索 | 可自愈 |
|---|---|---|---|
| 基座网关进程不在 | 调用 `/v1` 连接拒绝；控制台三端点全报正常 | usage_pull 每 60s ERROR+堆栈（L4） | 否，需人工起进程；且无提醒 |
| 遥测端口被占 | 尝试链图标消失/无链路记录；无任何控制台提示 | `telemetry.py:253` WARNING 一次 | 否（R08-006） |
| 二进制缺失/预校验失败 | apply 返回 502 APPLY_FAILED「配置未通过 --validate-only…」，旧配置继续服务 | 响应 `details.errors`；版本表无 FAILED 行（R08-002） | 修好后重试 apply |
| 主密钥被改/失效 | 对上游 401，用量仍记；密钥行标红需手动测试 | 基座网关访问日志 | 否 |
| models.dev 不可达 | 日报 models_dev_sync 静默跳过，价目不更新 | job 异常堆栈（同 L4 机制） | 次日重试 |
| mock/真实上游超时 | 请求慢/超时；模型试验 SSE 首字节前修复后不卡事件循环 | 尝试链/错误日志 | 视上游 |
| DB 重启连接池 | SQLAlchemy Engine 重连可用；后台 job 下次周期恢复 | 可能短暂 ERROR | 是（60s 内） |
| 浏览器流式响应中途关闭 | adapter 侧 generator finally 关闭下游流（routers_ops.py:599-606） | 无 | 是 |
| 回滚到已清理密钥的旧版本 | 502 APPLY_FAILED，旧配置继续服务，版本页无留档 | 错误列出缺失 key 文件（R08-003） | 否，需补密钥 |

### 后台任务清单

| 任务 | 间隔 | 失败处理 | 可见性 |
|---|---|---|---|
| usage_pull | 60s（文档环境变量名错） | catch 全部异常，`LOGGER.exception`，固定间隔重试 | 仅日志 ERROR+堆栈；无历史、无通知 |
| cooldown_rerender | 60s | 同上 | 仅日志 |
| reconcile | 60s | 同上 | 仅日志 |
| log_cleanup | 每日本地午夜+0~5min | 同上 + app_settings 当日去重 | 仅日志 |
| models_dev_sync | 每日 | 同上 | 仅日志 |
| daily_status_check | 每日 | 同上 | `system-status` 通知中心（但只查 hash/前端版本，进程死不报） |

## 可立即执行的小修

1. `docs/DELIVERY.md` §6.3 的 `SLIPSTREAM_JOBS_INTERVAL_SECONDS` 改成 `SLIPSTREAM_JOB_INTERVAL_SECONDS`（或代码加兼容别名）。
2. `usage_pull` 在缺 `ag-data.db` 时降级为一次性 INFO/WARN（依赖未就绪，不是错误），避免每 60s 打堆栈。
3. `routers_ops.py:522/533` 用 `run_in_threadpool` 包住同步 DB 调用（或提前在依赖解析阶段完成）。
4. `Rollout.rollback()` 在重放 artifact 前按目标 key_files 调一次 `materialize_credentials(prune=False)`。
5. `refresh_cost_daily`/`refresh_user_daily` 在删旧行后先 `session.flush()` 再 add，消除 Identity map 告警。
6. `seed_demo.py:457` 把当天事件的小时上界裁到当前 UTC 小时，杜绝未来数据。
7. `/admin/usage/daily` 与账本明细接口给 `ORDER BY` 加 `id` tiebreaker，稳定展示顺序。
8. 把遥测绑定失败写入 `system-status` 的 checks（当前只有日志 WARNING）。

## 待用户裁决

**问题：决策票「基座网关运行态可见性」需要哪些输入？**

- **现在能看见**：配置文件 hash 与上次 apply marker 的差异（`config.yaml.hash`）、活跃版本行与 artifact、前端构建版本；基座网关自己的 readiness/admin 端口（地址需人工知道，且 `listening:false` 不反映它）；日志里的任务异常堆栈。
- **现在看不见**：基座网关进程是否存活、实际监听版本、遥测接收器是否在收、当前 trial 下发是否真的热加载成功（文件一致≠运行一致）、后台任务失败历史、失败 apply/rollback 的版本留档。
- **推荐最小补齐（做到「三分钟定位」）**：① 适配层给 `status()` 加 readiness 探测与 `process_version`（从基座网关 admin 接口/版本文件取），`listening` 反映真实端口；② `system-status` 增加 `data_plane_alive` 与 `telemetry_alive` 两项，缺则显式 `unknown`/`mismatch` 并推通知；③ 失败下发/回滚写独立 session 的 FAILED 版本行 + `request_id`；④ 任务运行历史表（最近 N 次状态/耗时/错误摘要）暴露到 `/admin/system-status` 或新端点。
- **选项**：A（推荐）上述四项全做；B 只做①②（先能发现）；C 仅修文档与小修项不改契约。

**与既有 ADR/文档表述冲突**：DELIVERY §6.3 说日报检查「比对活跃配置 revision hash 与基座网关运行 hash」，实测 `actual` 是配置文件 hash（status_notice.py:76-113），与「运行 hash」表述冲突，请裁决按哪一口径修订。GLOSSARY §6「配置版本 = 每次下发的留档，含失败详情」与 R08-002 的失败不留档冲突。

## 局限与未覆盖

- 未做真正的「写到一半杀进程」物理断电实验（Windows 单进程 + 原子 replace，构造确定性中断窗口困难）；R08-010 以代码路径给出结论。
- 未验证 PostgreSQL 并发隔离（隔离环境只有 SQLite），R08-012/015 为静态分析。
- 未覆盖浏览器在流式响应中途关闭的端到端 UI 行为（只确认服务端 generator finally 关闭）。
- 未逐一模拟 models.dev 不可达、主密钥轮换、磁盘满的真实进程实验（后者在 pytest 中有模拟测试且全绿）。
- L8 的未来事件数（25）与 Lead 的 27 不同：seed 是相对运行时刻生成的，差异来自运行时刻不同，非矛盾。
- 第 2 个用户平台用 3899 端口（非分配端口）做多 worker 模拟，用完已结束；未影响分配端口。

## 证据索引

**报告**：`.scratch/system-overhaul/research/08-runtime-stability.md`

**证据目录**：`.scratch/system-overhaul/evidence/08-runtime-stability/`
- `pytest-full.log`、`pytest-junit.xml`、`pytest-summary.txt`、`pytest-stats.txt`
- `async-blocking-scan.txt` / `scan_async_blocking.py`、`check-then-write-scan.txt` / `scan_check_then_write.py`
- `repro_async_stall.py`（async 事件循环卡顿复现）
- `repoint_to_3808.py`（把 seed 4 个上游改到 3808，避免真实域名）
- `L4-usage-pull-errors.log`、`L11-multi-worker-telemetry.log`
- `site/`（临时库 audit.db、配置目录 ag-config、用户平台/基座网关/模拟上游日志、cookie、apply/rollback 响应）

**起过的进程与端口**（全部已结束，见下）：
| 进程 | 端口 | 结束方式 |
|---|---|---|
| 模拟上游（初版 key） | 3808 (PID 51792) | `taskkill //PID //T //F` |
| 模拟上游（client key 版） | 3808 (PID 42088) | 同上 |
| 模拟上游（6 upstream keys 版） | 3808 (PID 14804/32804) | 同上 |
| 用户平台 uvicorn | 3898, 4398 (PID 37576) | 收尾结束 |
| 用户平台 #2（多 worker 模拟） | 3899 | `taskkill` |
| 基座网关 agentgateway #1 | 3888/3868/3869/3870 (PID 49320) | `taskkill` |
| 基座网关 agentgateway #2/#3（失败启动） | 无（配置错退出） | 自行退出 |
| 基座网关 agentgateway #4 | 3888/3868/3869/3870 (PID 41856) | 收尾结束 |

**关键命令**：
```
cd api && .venv/Scripts/python.exe -m pytest -rA --junitxml=../.scratch/system-overhaul/evidence/08-runtime-stability/pytest-junit.xml
api/.venv/Scripts/python.exe -I .scratch/system-overhaul/evidence/08-runtime-stability/repro_async_stall.py
api/.venv/Scripts/python.exe -I .scratch/system-overhaul/evidence/08-runtime-stability/scan_async_blocking.py api/src
api/.venv/Scripts/python.exe -I .scratch/system-overhaul/evidence/08-runtime-stability/scan_check_then_write.py api/src
netstat -ano | grep -E ':3898|:4398|:3888|:3868|:3869|:3870|:3808'
```

## 勘误（2026-11-25 第二轮核对）

- R08-010 引的 `apply.py:76-82` 写配置、`:110-115` 写 marker，行号偏了几行：写配置的临时文件与 `os.replace` 在 `api/src/l03_adapters/agentgateway/apply.py` 第 79 至 83 行，写 marker 在同文件第 117 至 123 行。另外该报告说 `status()` 以文件哈希与 marker 比对，不准确：`status()`（第 187 行起）算的是磁盘文件归一化后的哈希，marker 只在配置文件丢失时作兜底（见其文档字符串）。
