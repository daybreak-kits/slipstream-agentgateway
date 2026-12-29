# 后端计费、用量与后台任务可靠性只读审计

- 审计基线：`main` 已提交 `0812150d0561f4bb44a240c5e4b28946d716e752`（审计开始时工作树干净；本报告是唯一写入文件）。
- 范围：usage 拉取 → 请求尝试 → 定价/缓存价/倍率/模型归属 → 余额/账本/越线停服 → 报表聚合；`JobRunner` 线程隔离热修 `eaab37bb` 后的取消/关闭/异常/顺序/超时/重叠；MCP 之外的 models.dev 同步、保留与清理；Alembic 0001–0017 与 SQLite/PostgreSQL 差异。
- 方法：源码只读；用本地 Python 3.15 虚拟环境在标准输入执行一次性脚本，SQLite 使用 `:memory:`（以及具名共享内存库做迁移），未写仓库临时文件、未改源码/测试/配置、未执行 git 写操作、未接触 WSL pre、Docker、共享数据库或登录共享实例。**证据分级：实测 / 读码 / 推测** 均逐条标注；没有 PG 运行实例，因此 PG 专属并发与 DDL 只做读码推断。

## 0. 结论摘要

| ID | 严重度 | 地基影响 | 证据 | 标题 |
|---|---|---|---|---|
| F-01 | 主要 | 高 | 实测 | 用量游标只看最后插入行，迟到完成行被永久跳过 |
| F-02 | 主要 | 高 | 实测+读码 | 首次计费即封存归因与 billed 水位，迟到尝试/后补绑定永远不能重算 |
| F-03 | 主要 | 高 | 实测 | 清理删除事件后回放失去幂等墓碑，重放撞账本唯一键导致整批拉取永久回滚 |
| F-04 | 主要 | 中 | 实测 | 先提交扣费、后持久化 pending/cursor：崩溃窗口丢失越线停服且不会自愈 |
| F-05 | 主要 | 高 | 实测+读码 | 线程隔离后取消/关闭不能停止任务、丢失运行记录，且关闭先释放实例锁 |
| F-06 | 主要 | 中 | 读码/推测 | 手动/模型测试拉取与后台拉取无进程内互斥：唯一键冲突与状态覆盖 |
| F-07 | 主要 | 中 | 读码（与既有记忆一致） | models.dev 自动/批量/绑定兑入填成本价但不触发待补价重算 |
| F-08 | 次要 | 中 | 实测 | 报表币种折算舍入点不统一：概览/我的花费与趋势金额不守恒 |
| F-09 | 次要 | 低-中 | 读码（有 pre 事故背景） | 每日未定价模型检查漏掉缓存读/写价为 NULL 的真实场景 |
| F-10 | 次要 | 中 | 实测 | models.dev 拉取失败被 Runner 记成 ok/最近成功，24h 内不再重试且失败被隐藏 |
| F-11 | 次要 | 中 | 读码/推测 | 每日余额对账是读后覆盖，PostgreSQL 并发下可能抹掉刚提交的充值/扣费 |

**结论与路线**：最重的是账务事实链不能闭合——F-01、F-02、F-03 都会让真实用量静默漏计或让拉取永久失败；F-04、F-05 让“已扣款但未停服”“任务已取消但仍在写库”成为可能。建议先修拉取与事件状态机（F-01/F-02/F-03/F-04），再补后台任务生命周期与拉取互斥（F-05/F-06），随后统一改价补算与报表口径（F-07/F-08）；F-09/F-10/F-11 可与相应模块整改同批处理。本轮无“阻塞”级结论（未发现全站不可用或确定性必现资损），但前五条应在下一发布前处理。

## 1. 地基项

### G-1 “用量事件生命周期 + 可恢复游标 + 幂等墓碑”必须成为一个统一状态机

- **现状**：游标用 `request_logs.(started_at,id)` 作为唯一进度（`api/src/l03_adapters/agentgateway/usage.py:181-243`）；事件首次出现时一次性写死归属、费率、`billed_at_ms`（`api/src/l05_service/usage_ingest.py:585-662`）；回放幂等完全依赖 `gateway_usage_events.event_id` 仍存在（`usage_ingest.py:299-307,338-341`），而清理会删除事件但保留账本（`usage_cleanup.py:135-173`）。
- **放着会怎样**：每新增一种“迟到/后补/删除后重放”来源，都要在多个模块各补一次一致性逻辑；当前已经出现三条不同的账实分叉（F-01/F-02/F-03）。下一个需求（更晚到的 OTLP、批量导入历史用量、删除上游后重建、保留期清理）会继续踩同一根因。
- **目标状态**：游标以数据面插入顺序（如 `rowid` 高水位）或可证明完备的重叠扫描推进；事件显式区分 arrived/attributed/priced/billed/settled，缺模型、缺归属、缺价格不是终态；已结算事实以不可删除的账本/墓碑（或等价 ledger 幂等键）判定，而非事件行是否存在。
- **不要这样修**：只给游标加“往回多看 N 秒”（长流式请求可超过任意固定窗口）；只把 `added` 改成每次无条件 `bill_events`（`billed_at_ms` 仍把未归属事件排除）；只在清理时跳过有账本的事件（旧事件照样重放污染，新事件仍可能再扣/再失败，且 100k 行查询退化）。
- **完成判据**：同一组乱序/迟到/晚到 OTLP/删除公开模型清理后再重建网关日志的测试矩阵下，账本对每个成功请求恰好一条净额、无未处理 `unpriced`（除真正无价且提示可见）、拉取不因历史已结事件失败；迁移后旧数据无需手工修表也能按同一状态机继续推进。

### G-2 后台任务需要可取消、可等待、单飞的执行契约

- **现状**：`eaab37bb` 把完整任务塞进 `asyncio.to_thread(lambda: asyncio.run(factory()))`（`api/src/l07_jobs/runner.py:255-292`），但任务句柄未保存、取消即脱离、无每任务超时、关闭只 `stop()` 置位且与 `InstanceLock` 释放解耦（`wiring.py:135-151`、`server.py:507-515`）；拉取可被后台、手动接口、模型测试三个线程入口同时调用（`routers_usage.py:25-39`、`model_test.py:258-263`）。
- **放着会怎样**：事件循环不卡了，但故障从“明显卡死”变成“健康检查绿、任务线程仍悬挂/已取消还在写库/两轮同名任务重叠”，更难发现；长任务仍会阻塞同一 Runner 的其余任务，发布/回滚时进程停机语义与锁所有权不再一致。
- **目标状态**：任务有明确状态 running/cancelling/finished；取消经协作信号或可中断 I/O 生效并等待退出；每任务超时；同一任务的定时/手动触发走同一单飞锁；shutdown 在 worker 真正结束后才释放实例锁并写入 cancelled/abandoned 记录。
- **不要这样修**：把 `to_thread` 改回直接 await（恢复冻结）；或仅加 `wait_for(to_thread(...))`（超时/取消后线程继续跑，等于把重叠变成常态）；也不要用固定 `sleep` 猜测线程结束。
- **完成判据**：阻塞任务取消/关闭后，await 返回时后台线程不再产生任何数据库、文件、网关副作用；job 行留下 cancelled/失败记录；并发触发同一任务只实际执行一轮；/health 与其它任务不被长任务拖死。

### G-3 改价/补价/报表币种折算必须各只有一个写入口与舍入点

- **现状**：手工 PATCH/价目导入调用 `reprice_unpriced_events`，models.dev 的日同步/批量/单条/绑定只改 `upstream_model` 成本列（`models_dev.py:864-888,1167-1198`、`routers_models.py:633-679,727`）；报表里 `margin_report` 和 `bills.my_spend` 先汇总原币再折算，`aggregates._money_case` 逐事件折算再 SUM（`prices.py:162-206`、`bills.py:52-82,258-311`、`aggregates.py:352-372,921-934`）。
- **放着会怎样**：每增加一个改价入口都容易忘记补算、清缓存或处理越线；每增加一个报表维度都要重新决定舍入层级，概览、趋势、账单不可能长期对平。F-07/F-08 都是它的现形。
- **目标状态**：唯一“价格变更命令”负责写价、决定受影响未结事件、写补价结果并触发重算/通知缓存清理；models.dev 适配层只产出变更草案并调用它。报表定义唯一“事件折算表达式/汇总折算”并在所有读模型复用，另以不整除汇率做跨端点守恒断言。
- **不要这样修**：在每个路由/任务里各复制一段“保存价后顺手 reprice”；也不要让各报表各保留一套看起来相等的 CASE/round。
- **完成判据**：经任一价格入口把某模型从缺价改为有价，同一组待补价事件的结果、越线停服、响应摘要一致；CNY/JPY 等非整除汇率下，同一窗口的 overview、timeseries、my-spend、flow 金额满足明确定义的舍入守恒（或差异显式解释并有测试钉死）。

## 2. 缺陷详情

### F-01 用量游标只看最后插入行，迟到完成行被永久跳过

- **严重度 / 地基**：主要 / 高。**证据**：实测 + 读码。
- **位置**：`api/src/l03_adapters/agentgateway/usage.py:157-212`（`_latest_row` / `_effective_position`），`:227-232`（严格大于复合游标的过滤）。
- **现象 / 触发**：游标以 `(started_at,id)` 推进；`_effective_position` 仅在“锚点行消失”或“按 rowid 的最后插入行也早于游标”时才回退。若一个长流式请求 A 在 `10:00:00.5` 开始、10:00:02 才完成并写入日志，此前另一请求已把游标推进到 `10:00:01|2`；在下次拉取（默认 10s）前又有更新的短请求 C（`10:00:05`）写入，则最后一行不早于游标，过滤条件只取出 C，A 永远落在游标之后不再被读取。也适用于任何按完成时间落库、但 `started_at` 较早的行及跨行时钟回拨。
- **影响**：该请求没有任何 `gateway_usage_events` 行，不进成本/收费/余额/账本/报表，也不出现在“待补价”或归属缺失检查里，静默漏收。
- **实测**：用 `EXPECTED_REQUEST_LOG_COLUMNS` 建临时内存表插入 id1/2（10:00:00、10:00:01），首次 `fetch_events` 返回 `['1','2']`、游标 `...10:00:01Z|2`；再插入迟到 id3（10:00:00.500）与更新 id4（10:00:05）；下一次仅返回 `['4']`，下一次仍为空且 id3 永不再出现。
- **修复方向**：以插入顺序（SQLite `rowid` 高水位，或数据面暴露的单调 ingest seq）为主游标，`event_id` 幂等去重；若只能按 started_at，需按 `completed_at`/rowid 建可证明覆盖全部晚到行的重叠窗口，并把“锚点丢失重建”与“普通增量”明确分开。
- **验证办法**：新增“长请求先开始、短请求后完成并先被拉取、下轮前再写一条新行”的游标测试；再测同一秒内 id 边界、时钟回拨；结合账本断言每行恰好结算一次。
- **反证/边界**：现有测试只覆盖“重建后整个日志都倒回去（最新行早于游标）”和单行场景，无法保护“新行把晚到行包在中间”；该缺陷与是否启用热修无关，是游标语义本身的假设失效。

### F-02 首次计费即封存归因与 billed 水位，迟到尝试/后补绑定永远不能重算

- **严重度 / 地基**：主要 / 高。**证据**：实测 + 读码。
- **位置**：`api/src/l05_service/usage_ingest.py:299-307,338-370`（只有未见 event 才插入，已有事件只补 attempts，不再更新事件归因与 `result_kind`）；`:585-604,630-634,662`（首次解析模型/用户失败即记 `unpriced` 并写 `billed_at_ms`）；`:513-534`（只选 `billed_at_ms IS NULL`）；`:696-709`（重算只按 `upstream_model_id IN (已保存模型)` 选）；`api/src/l05_service/usage_pull.py:79-84`（仅 `added` 非零才跑计费）。
- **现象 / 触发**：首次计费时 OTLP 尝试事实尚未到、access-log 行没有可解析的尝试链（或上游模型/密钥绑定当时缺失、后来补建/改名修正），事件被写成 `upstream_model_id=NULL / upstream_name="" / cost_status=charge_status=unpriced`，但 `billed_at_ms` 已落。之后 `record_attempts` 补全同一 correlation 的尝试、模型后来补上，`bill_events` 不再选它；`reprice_unpriced_events` 按模型 id 选也匹配不到 NULL；后续新事件触发拉取时因旧事件已有 `billed_at` 仍跳过。`result_kind` 同样永久保持首次判定。
- **影响**：本来可结算的请求永久不扣费、不记成本，只在日志里留一行 unpriced；归属缺失/待补价无法自动收敛，漏收随迟到率线性累积。
- **实测**：内存 SQLite 建用户/密钥/已定价上游模型；导入一条带 `provider="openai"`、`correlation_key="trace:late"` 的 200 用量事件并计费，结果 `upstream_name='', upstream_model_id=None, cost=unpriced, charge=unpriced, billed=True`；随后 `record_attempts` 写入解析后的 `upstream_ref="ups1#1", model="glm-5.3"`；再调用 `reprice_unpriced_events([m1])` 返回 `0 events / 0 charge`；再导入第二条正常事件触发 `bill_events`，仅第二条计费（ledger 仅 `e2:-27000`），`e1` 仍 unpriced/NULL id。
- **修复方向**：把“首次计费水位”和“归因/定价完成状态”拆开：缺归属、缺模型、缺用户是显式可重试的阻塞原因，不写入终态 `billed_at`；当 attempts 补全、密钥/模型变更时可重新归因该批事件（可用 correlation_key + 事件原始事实定位）。重算选择条件应覆盖 `upstream_model_id IS NULL` 且用过该上游/模型名的 unpriced 事件，或维护待归因索引队列。若产品要求 `result_kind` 历史不可变需显式登记，但计费必须可收敛。
- **验证办法**：集成测试覆盖“先 access-log/无链事件并计费 → 后 OTLP 到达 → 补价/保存模型 → 该事件归属、成本、收费、账本恰好一次”；以及“先有流量后补建上游模型”“先缺价后通过 PATCH/导入补价”。重放相同输入两次确认无重复 ledger。
- **反证/边界**：`test_usage_attribution.py` 明确把无链事件保持 unpriced 当作即时正确行为，但没有任何后续恢复路径；ADR-075 声明“补价自动补算”针对有模型 id 的事件，本缺陷指出的是缺归属分支永远进不了该流程。暖路径 AG1.8 自带 access-log 尝试数组会降低 OTLP 迟到触发率，但后补绑定/缺链/其它来源仍可触发。

### F-03 清理删除事件后回放失去幂等墓碑，重放撞账本唯一键导致整批拉取永久回滚

- **严重度 / 地基**：主要 / 高。**证据**：实测 + 读码。
- **位置**：`api/src/l03_adapters/agentgateway/usage.py:192-205`（锚点丢失“从头重放”，注释断言“ingest idempotent by event_id, replay never duplicates money”）；`api/src/l05_service/usage_ingest.py:299-307,338-341`（幂等只靠事件行存在）；`api/src/l05_service/usage_ingest.py:652-660` 与 `api/src/l04_repo/orm.py:604-606`（扣费写 `ledger_entries`，`uq_ledger_entries_ref(ref_type,ref_id)` 唯一）；`api/src/l05_service/usage_cleanup.py:135-173`（删除事件/附件/尝试，但账本保留）；`api/src/l05_service/crud.py:547-564`（仅删除公开模型也按 `public_model_id` 排队清理）。
- **现象 / 触发**：删除公开模型（上游模型与价格仍在）→ 清理任务删除该模型的历史事件，账本流水按 ADR-033 保留并带 `usage_event/e1` 引用 → 之后网关重建日志/锚点被保留期清理/时钟大幅回退导致全量回放 → 旧事件重新被插入（因为事件行已删）→ `bill_events` 重新计算为 ok 并再次 `deduct_for_charge` → 触碰账本唯一键，`IntegrityError` 使整个拉取事务（含新事件、cursor）回滚；下一轮仍从同处重放，永久失败并进入退避，直到网关日志保留期把这些旧行删掉或人工介入。
- **影响**：新用量停止入账（漏收持续扩大）；日志/任务页表现为 usage_pull 反复失败；即使用上游模型删除（模型已无价）避开了账本冲突，旧事件也会被重新灌回并永久 unpriced 污染列表/统计。
- **实测**：内存 SQLite 写入用户/密钥/上游/模型/公开模型与绑定，导入并计费 `e1`：`charge ok 27000`，余额 `49,973,000`，ledger `('usage_event','e1',-27000)`；`crud.delete_public_model('p1')` 后 `cleanup_pending` 删除事件 1 条；重放同一 `UsageEvent`：`ingest_usage_events=1`，`bill_events` 抛 `IntegrityError: UNIQUE constraint failed: ledger_entries.ref_type, ledger_entries.ref_id`，rollback 后事件表仍 0 行、余额未重复扣。
- **修复方向**：将“已结算/已处理”的幂等事实从可清理的事件行中独立出来：清理时写入轻量 event_id 墓碑（带保留期或与账本同寿命），或拉取/计费在插入前查账本已有 `usage_event` 引用则直接恢复该事件的已结标记而不重新扣款；回放时对已删除配置的历史事件按策略跳过/只读，不应重新进入新账。若必须允许“事件行可物理删除”，则禁止把“事件存在”当幂等依据。
- **验证办法**：新增端到端测试：计费→删除公开模型→清理→模拟网关重建回放同一日志（并混入新事件）→断言无异常、cursor 推进、旧事件不重新扣费/不复活为 unpriced、账本仍一条、新事件正常入账。另测保留期剪枝把锚点删掉后的全量回放。
- **反证/边界**：现有测试只验证清理后账本保留和“重建后新事件入库”，没有把两者组合；删除上游模型时旧事件重灌为 unpriced 不撞账本但同样违反“历史已清理”语义。这是架构契约冲突，不是小概率数据库偶发。

### F-04 先提交扣费、后持久化 pending/cursor：崩溃窗口丢失越线停服且不会自愈

- **严重度 / 地基**：主要 / 中。**证据**：实测 + 读码。
- **位置**：`api/src/l05_service/usage_pull.py:79-91`（先 `bill_events`，合并 crossings 后立即 `session.commit()` 只提交事件/扣费/余额，`pending` 尚未落库）；`:97-128`（之后才做网关 `save_and_apply`，可能等待确认）；`:131-146`（最后才重读 job 并写 cursor/pending/成功时间并等调用方 commit）。任一硬退出/崩溃/BaseException 落在 `:91` 与最终 commit 之间都会丢失 `pending` 与 cursor 更新；`except Exception` 接不住 `SystemExit`/`CancelledError`/SIGKILL。
- **现象 / 触发**：本轮首次产生余额越线，提交扣费后进程被 kill/容器升级/断电（或最终提交 DB 失败）。余额已低于 10,000 micro 停用线，但网关尚未下发停用；重启后 cursor 仍是旧值，重放同一页时事件已存在导致 `added=0`，`pull_once` 跳过 `bill_events`，`crossings` 为空；`pending` 也从未保存，因此以后每轮都不会再要求下发，用户密钥继续可用。
- **影响**：用户已扣费进入欠费/越线状态但仍能调用网关（赊账暴露），直到另一个不相关账单恰好产生 crossings 或人工重放；A15 的持久重试只覆盖“异常被捕获”的失败，不覆盖提交后崩溃。
- **实测**：内存 SQLite 用户余额 120,000 micro，模型进价 1,000,000/1M、markup 10,000（1x），事件 115,000 input tokens，收费 115,000；monkeypatch `usage_pull.save_and_apply` 抛 `SystemExit` 模拟应用阶段进程死。结果：余额已提交为 5,000（≤10,000），ledger `usage_event -115000` 已提交，`cursor=""`、`pending=None`；换新 session 下一轮 `pull_once` 返回 `added=0`，`save_and_apply` 调用次数未增加，cursor 前进但 pending 仍 None。
- **修复方向**：把“事件+扣费+余额+cursor+pending crossings”放在**同一个首次提交**里，然后再做网关下发；确认成功后用第二事务清 pending/记成功。或把 crossings 做成可从余额/账本持久派生的 outbox（如每次拉取即使 `added=0` 也扫描 `status=active 且 balance<=阈值 且未确认` 的用户），使崩溃重放可自愈。注意与 `save_and_apply` 自带事务协调，失败时保留已记账与待下发。
- **验证办法**：故障注入测试在首次 commit 后、apply 前、确认后、最终 commit 前分别模拟 BaseException/进程重启；断言任何时点重启后要么未扣款可重做，要么已扣款且 pending 持久、下轮自动重试下发；并确认恢复后不重复扣款。
- **反证/边界**：正常返回失败/未确认的路径确实持久化了 pending（读码成立），所以不是所有失败都丢；缺口仅在硬崩溃/不可捕获异常/最终 commit 失败。热修 Runner 使进程关闭后 worker 仍可能运行，但 SIGKILL/容器强停仍会命中此窗口。

### F-05 线程隔离后取消/关闭不能停止任务、丢失运行记录，且关闭先释放实例锁

- **严重度 / 地基**：主要 / 高。**证据**：实测 + 读码。
- **位置**：`api/src/l07_jobs/runner.py:255-292`（`:268` `await asyncio.to_thread(lambda: asyncio.run(factory()))`；`:269-270` `CancelledError: raise` 不调用 `_finish`；`:291` 仅正常返回才记录）；`api/src/l07_jobs/runner.py:148-150,294-316`（`stop()` 只置位，`run_forever` 仅在任务之间检查，无每任务超时）；`api/src/l07_jobs/wiring.py:147-150`（`asyncio.create_task(runner.run_forever())` 不保存任务引用，shutdown 仅同步 `runner.stop`）；`api/src/server.py:492-515`（shutdown 先注册的 `runner.stop` 不等待，随后 `:515` 立即 `lock.release`）。
- **现象 / 触发**：① 上层任务被取消/服务器关闭触发 `CancelledError`：`await to_thread` 立刻抛出，但工作线程及其 `asyncio.run` 事件循环继续执行整个任务，仍会提交 DB、写 snapshot、调用网关；取消不是取消，且 `_finish` 不执行，job 行保留旧的 `last_run_at_ms/next_run_at_ms/last_status/recent_runs`。② shutdown 钩子只置 stop 标志，不等待 in-flight job；实例锁马上释放，若同机/共享数据目录新进程启动（或任务线程在旧进程中尚未退出），新旧 worker 可并发操作同一配置目录/数据库。③ 任一同步阻塞任务（如 models.dev HTTP 最长 60s、慢查询、挂死外部调用）无超时，虽 /health 不再被拖死，但 Runner 顺序 await，后续所有任务无限期停摆且界面仍可能显示健康。
- **影响**：停机/滚动发布出现重叠执行与重复同步；job 状态/退避失真，运维以为任务已结束；部署强退时可能在事务/文件写入中途被 kill；单任务悬挂导致全后台功能静默停更。
- **实测**：`JobRunner` 注册 async `slow` 任务，线程内 `entered` 置位后等待 release；外层 `task.cancel()` 后 `await task` 立即捕获 CancelledError，`runner._next_run`/`runner._recent` 中无该任务记录；release 前 worker 仍存活，release 后副作用 `done["side_effect"]` 变为 True，runner 始终未记录该 run。
- **修复方向**：为任务引入协作取消/超时上下文和可中断的外部调用超时；Runner 保存并管理 task 引用；shutdown 钩子应 await 当前 `run_job` 在超时内收尾/记录 cancelled，确认 worker 退出后再释放实例锁；某些 I/O 密集任务应使用原生 async 客户端或进程隔离而非不可取消线程。
- **验证办法**：测试 `run_job` 取消/超时后不再出现任何 DB/文件副作用且 job 行有 cancelled/error 记录；测试 app shutdown 期间实例锁保持到 worker 结束；测试一个挂死任务会按配置超时并让出后续任务；同时保留原有“阻塞任务不占事件循环”回归。
- **反证/边界**：正常完成路径不受影响；`stop()` 后 `run_forever` 在任务返回后会正常退出。问题在取消、超时、硬关闭和长阻塞；`asyncio.create_task` 未保存引用也是已知任务被 GC 风险之一。

### F-06 手动/模型测试拉取与后台拉取无进程内互斥：唯一键冲突与状态覆盖

- **严重度 / 地基**：主要 / 中（并发结果未实测，按读码推断）。**证据**：读码 / 推测。
- **位置**：`api/src/l05_service/usage_pull.py:63-146`（无锁读取 cursor/pending → 拉取 → 写回）；`api/src/l06_api/routers_usage.py:25-39`（同步 handler 在线程池执行 `pull_quietly`）；`api/src/l05_service/model_test.py:258-263`（每次模型测试末尾也调用 `pull_once`，异常仅吞掉不回滚）；`api/src/l05_service/usage_ingest.py:299-341`（事件是 SELECT 后逐条 add，不像 attempts 已改为原子 upsert）；`api/src/l07_jobs/runner.py:268`（后台任务在独立工作线程）。
- **现象 / 触发**：后台 `usage_pull` 每 10s 与操作员点“刷新”或“测试模型”同时进入 `pull_once`：两者读到相同 cursor/pending，同一页面事件都判定为不存在并 `add`，其中一个 flush/commit 时撞 `gateway_usage_events` 主键使整个事务回滚（手动接口 500，或后台 job error 进入退避）；更隐蔽的是两者在 `save_and_apply` 前后各自读旧 pending/cursor，后写者覆盖先写者的 `pending_balance_crossings`：一方的未确认越线可能被另一方的空集清除，或 cursor 回退/重放。model_test 捕获异常后未 rollback，会把失败状态的 session 留到路由后续/关闭。`InstanceLock` 只阻止多进程，不阻止同进程 API 线程池。
- **影响**：手动刷新/模型测试在后台拉取窗口偶发 500；后台同步不必要的失败退避；最坏丢失待下发停用/恢复。账本唯一键通常能防住重复扣费，但同一事件插入冲突会放大失败。
- **修复方向**：进程级单飞锁覆盖整个“读取状态→拉取→入账→apply→写状态”临界区（或独立 worker 队列，API 只请求/等待同一任务）；事件插入也改原子 `ON CONFLICT DO NOTHING` 并仅对真正新增行计费；job state 用版本/CAS 更新防旧状态覆盖。model_test 的 bare except 应 rollback 并只吞拉取失败，不影响已经返回的测试结果。
- **验证办法**：用两个线程/会话（共享 SQLite 文件或 PG）同时调用 `pull_once`，断言仅一轮执行、无 IntegrityError、cursor/pending 单调正确、账本仅一份；并测后台 job 与手动接口并发。
- **反证/边界**：SQLite 写锁可能让冲突表现为 database locked 而非主键冲突，但失败结果相同；PG READ COMMITTED 下更易出现先读空后插入冲突。该条没有构造确定性并发实测，修复前建议按上述测试先复现再定级。

### F-07 models.dev 自动/批量/绑定兑入填成本价但不触发待补价重算

- **严重度 / 地基**：主要 / 中（是否允许后台自动补扣需产品确认，见“待拍板”）。**证据**：读码；行为与既有项目记忆 `slipstream-modelsdev-median-and-prefix-matching` 所述 pre 现状一致。
- **位置**：`api/src/l05_service/models_dev.py:864-888`（只填空写 `cost_*` 列）；`:1167-1198` `adopt_all` 遍历模型只调 `_adopt_item`，未调用 `reprice_unpriced_events`；`api/src/l07_jobs/models_dev_sync.py:54` 日同步调用 `adopt_all`；`api/src/l06_api/routers_models.py:633-649`（批量兑入）、`:668-679`（单条兑入）、`:727`（绑定并兑入）仅保存配置，无补价；对比 `api/src/l06_api/routers_pricing_io.py:84-96` 与 `routers_models.py:562-595` 手工改价会 reprice。
- **现象 / 触发**：某模型缓存读/写价原本 NULL，已有缓存命中事件被正确记 `unpriced`；每日 models.dev 同步或操作员批量/单条/绑定兑入把该列填成正数并提交，但从未把该模型的 pending 事件交给 `reprice_unpriced_events`。这些事件保持 `unpriced` 永久不扣，直到未来某次手工 PATCH/导入恰好再次保存同一模型；日报/日志仍显示待补价，但价格明明已补齐。
- **影响**：自动补价最受益的场景（大量模型缺缓存价）反而无法回收历史应收；ADR-075“补上价格并生效后自动补算”只对手工路径成立，形成同一业务事实两套写规则。
- **修复方向**：models.dev 层只返回实际填充了成本列的模型集合；调用方在保存前用同一事务调用 `reprice_unpriced_events(session, rows_with_filled_cost)`，把 `reprice`/crossings 纳入响应和 job 摘要并按需要触发 auto/keep-booked 下发；日同步背景路径的“自动补扣”若决策为不追溯，则至少必须把受影响模型/事件保留在持久待办并通知，而不能表现为已定价完成。
- **验证办法**：先制造缺缓存价模型的缓存命中 `unpriced` 事件，再经 `adopt_all`/单条/绑定入口用本地快照填价，断言事件转为已定价且余额/账本恰好一次（若拍板不自动补扣，则断言有可见待办且后续手工补算能结算）；同时断言已有非 NULL 价不被覆盖。
- **反证/边界**：手工 PATCH/导入路径确实有补价与测试，问题不是“所有补价都不工作”；自动兑入不调用 reprice 是当前代码与记忆共同确认的事实，不是推测。若产品明确日同步仅作定价建议、不应自动追扣，则改为文档契约修订+持久提示，严重度可降为次要，但不能继续宣称补价后自动补算已完成。

### F-08 报表币种折算舍入点不统一：概览/我的花费与趋势金额不守恒

- **严重度 / 地基**：次要 / 中。**证据**：实测 + 读码。
- **位置**：`api/src/l05_service/prices.py:162-206`（`margin_report` 按币种先 SUM 原币，再对总额 `round_micro(total * rate, MICRO)`）；`api/src/l06_api/routers_reports.py:198-205`（概览金额来自 margin_report）；`api/src/l05_service/bills.py:52-82,258-311`（summary/by_user/by_model/series 各自先分组汇总再折算，组间也各自舍入）；`api/src/l05_service/aggregates.py:352-372,921-934`（`_money_case` 每条事件先折算取整，再 SUM）。
- **现象 / 触发**：报表币种非 USD（或存在非 USD 原币账单）且换算系数不是精确整数时，两种舍入顺序结果不同。实测设置 `report_currency="CNY"`、`fx_rates_json={"CNY":{"rate_micro":139000}}`（USD→CNY factor=7,194,245），写入 100 条各 `charge_amount_micro=34` USD 的已收费事件：`prices.margin_report` 返回 `report_currency_charge_micro=24460`，`aggregates.build_timeseries(metric="charge_micro")` 的 totals/members 均为 `24500`，差 40 micro CNY。
- **影响**：同一窗口概览卡片、趋势图、我的花费汇总/按人按模型/分时序列可能互相差若干 micro，审计对账看起来不平；事件数越大累计差异最多约每事件 0.5 报币种 micro。账本本身不受影响，默认 USD 且全 USD 账单时差异为零。
- **修复方向**：确定唯一舍入层级（建议与账本口径一致：单事件先折算取整，所有聚合在取整后求和；或统一汇总后折算），让 margin_report、bills、aggregates 共用同一 SQL/Python 表达式；若保留 `report_factors` 的近似汇率，记录其定义并在 parity 测试钉死。
- **验证办法**：用不整除汇率（CNY/JPY）构造小额多事件，断言 overview、timeseries、flow、my-spend summary/series/by_user/by_model 满足明确定义的守恒等式；在 USD 报告币种下同样通过。
- **反证/边界**：不是浮点显示误差，而是数据库整数存储层的真实差异；原始 USD by_currency 数值两者一致，问题只在折算后报表口径，故定为次要。

### F-09 每日未定价模型检查漏掉缓存读/写价为 NULL 的真实场景

- **严重度 / 地基**：次要 / 低-中。**证据**：读码（与该项目 2026-12-28 pre 的缓存价 NULL 未定价事故条件一致）。
- **位置**：`api/src/l07_jobs/status_check.py:249-278`（仅筛选 `cost_input_per_1m_micro.is_(None)` 或 `cost_output_per_1m_micro.is_(None)`）；对比 `api/src/l05_service/pricing.py:217-220`（缓存读/写词元 >0 且对应价格为 NULL 时返回 unpriced）；`usage_ingest.py:606-610`（成本记 unpriced）。
- **现象 / 触发**：模型的输入/输出价均非空，但 `cache_read_per_1m_micro` 或 `cache_write_per_1m_micro` 为 NULL；只要请求用了缓存桶，事件即 unpriced 不扣款。然而 `_check_unpriced_models` 的 WHERE 看不到这两个列，检查结果返回 ok，不在每日检查里列出该模型。
- **影响**：运维漏掉最隐蔽的缺价根因（正是 pre 曾发生的事故形态）；尽管日志筛选/通知可能另有 unpriced 数量，但“没有价格但已有请求的模型”清单不完整，无法定位到缺失缓存桶。
- **修复方向**：把检查改为从实际 `cost_status='unpriced'` 或 `charge_status='unpriced'` 的已归因事件按模型计数/取样，或至少按事件是否使用缓存桶条件补上两个缓存价列；同时展示缺失的是哪个桶，避免模型只有输入价没缓存价时给出模糊结果。
- **验证办法**：为“输入/输出有价、缓存读价 NULL、有缓存词元事件”和“只有写价 NULL/仅读价 NULL/未使用缓存”分别建测试，断言前者被列出、后者不被误报；检查通知中心同步更新。
- **反证/边界**：该检查并非唯一 unpriced 告警来源（待补价列表可能在别处汇总），所以影响主要落在每日运维清单不完整而非完全没有提示；定为次要。

### F-10 models.dev 拉取失败被 Runner 记成 ok/最近成功，24h 内不再重试且失败被隐藏

- **严重度 / 地基**：次要 / 中。**证据**：实测 + 读码。
- **位置**：`api/src/l07_jobs/models_dev_sync.py:41-59`（docstring 称“Freshness is recorded only after a successful refresh”；`:51-53` 用 `job.last_run_at_ms` 当最近成功；`:55-57` 仅 refreshed 才自行写入 last_run/status；失败时返回普通 dict，无 `skipped` 标志）；`api/src/l07_jobs/runner.py:73-90`（`describe_result` 对 dict 无 skipped 视作 ok）、`:169-170` 成功后清零失败、`:231-233` 无条件写 `last_run_at_ms=finished_at`、`last_status=ok`；`api/src/l05_service/models_dev.py:898-915`（只有 `ModelsDevError` 转 degraded，其他异常会抛出进 Runner）。
- **现象 / 触发**：外部 models.dev 不可达/返回非法，`adopt_all` 返回 `refreshed=False` 并从旧快照继续填空白。`models_dev_sync_job` 注释上不更新成功时间，但 Runner 随后无条件把 `last_run_at_ms` 写成本次结束时间、`last_status="ok"`、`consecutive_failures=0`，并把本次记录标 `ok:true, skipped:false`。之后 24h 内任何再触发（手动/重启/补跑）都会因 freshness gate 判断“最近成功”而直接跳过，不再请求外部接口；通知中心看到的也是任务成功。
- **影响**：外部同步故障没有错误状态/退避/告警，而实际上只是继续用可能很旧的快照；若运营通过刷新/重启期望补拉，会被静默 skip 最多 24h。不是立即资损，但掩盖降级并延迟价格更新。
- **实测**：内存共享连接 SQLite + 假 `models_dev.fetch_snapshot` 抛 `ModelsDevError("offline")`，经 `JobRunner` 注册并运行日任务：record `ok=True, skipped=False, summary ... "refreshed": false`；job 行 `last_status=ok, consecutive_failures=0, last_run_at_ms>0`；紧接着再次调用 `models_dev_sync_job` 返回 `{'refreshed': False, 'skipped': True}`，fetch 调用计数仍为 1。
- **修复方向**：把“最近一次成功刷新时间”独立存入 `job_state_json`（例如 `last_fetch_success_at_ms`），不以 Runner 的 `last_run_at_ms` 代替；降级结果显式返回可识别状态（如 `{"degraded": True}` 或 Runner 支持 `ok/error`），保留失败计数/通知，并明确降级后多久重试。快照刷新的文件写入与 DB adopt 提交的一致性也应一并审视（文件先替换，DB 后提交）。
- **验证办法**：经真实 Runner（不只直调 job 函数）测试 fetch 失败→job 状态非 ok/有降级摘要→下一次到期能重试；fetch 成功后 24h 内才 skip；测试磁盘写失败等非 ModelsDevError 分支。
- **反证/边界**：降级使用旧快照本身是产品预期，且日任务下一次自然到期间距约 24h 本来也超过新鲜窗口，所以主要伤害是状态失真+窗口内不重试，定为次要；但“Freshness recorded only after successful refresh”的注释与实现明确不符。

### F-11 每日余额对账是读后覆盖，PostgreSQL 并发下可能抹掉刚提交的充值/扣费

- **严重度 / 地基**：次要 / 中（PG 并发行为按读码推断，未实测）。**证据**：读码 / 推测。
- **位置**：`api/src/l05_service/balances.py:201-232`（先 `SELECT user_id,SUM(delta) FROM ledger GROUP BY`，再逐行 `SELECT users`，发现不等即 `UPDATE users SET balance_micro=expected` 覆盖，无锁、无版本条件）；`api/src/l07_jobs/reconcile.py:28-60`（日任务在后台线程执行）；对比正常动账路径 `balances.py:81-90` 用原子 `balance_micro = balance_micro + :delta RETURNING`。
- **现象 / 触发**：PG 默认 READ COMMITTED 每条语句取新快照。若用户在“账本汇总 SELECT”之后、对应用户 `SELECT/UPDATE` 之前完成充值或扣费：汇总结果不含这笔新流水，但读取到的用户余额含这笔变更，于是 current != expected，对账把余额 UPDATE 回旧 expected，覆盖并发写入。SQLite 单写事务可能以 BUSY/BUSY_SNAPSHOT 失败而非静默覆盖，结果不同但同样需处理。
- **影响**：定时对账窗口内刚充值的余额被回退（网关按旧余额可能继续停用），或刚扣费被抹掉（账本有扣费、余额仍高，用户可继续花费），直到下一次对账/人工发现；概率低但属于账实不一致。
- **修复方向**：用单条原子语句按账本实时聚合修正，例如 `UPDATE users SET balance_micro=(SELECT COALESCE(SUM(delta_micro),0) FROM ledger_entries WHERE user_id=users.id) WHERE balance_micro != (...)`，或对账事务使用可串行化/锁与 CAS 版本；不要用旧快照值覆盖并发写入。
- **验证办法**：在可用 PG 隔离库上用两个会话在汇总与更新之间插入 topup/charge commit，断言充值/扣费不被覆盖；SQLite 同样验证并发下对账不误改余额。若无法部署 PG，可将对账改为单语句后由代码审查与 SQLite 并发测试辅助证明。
- **反证/边界**：每日只跑一次且窗口毫秒级，故定次要；但一旦命中就是真实余额错误。该条未在 PG 实测，实施前应浅验。

## 3. 结构结论

1. **用量事件同时扮演四种角色**：原始请求事实、待归属/待定价队列、计费幂等墓碑、历史报表事实。四者生命周期不同（事实长期保留、待办需可重试、墓碑比清理长命、报表按窗口），却被压在同一行和单个 `billed_at_ms` 上，直接长出 F-01/F-02/F-03/F-04。代价：任何“迟到/删除/重放/后补配置”需求都要跨 adapter、ingest、billing、cleanup、reprice 五个模块改；目标应是拆分“不可变事件事实”“结算状态/outbox”“账本引用/墓碑”。
2. **后台任务的热修解决了阻塞事件循环，但把风险转移为生命周期不可见**：`to_thread` 的取消语义与 `stop()`/锁释放/运行记录没有重新设计，导致 F-05；拉取函数同时暴露给三个线程入口而没有并发所有权，导致 F-06。代价：后续加任何新同步任务都会继承同一组取消/重叠/悬挂问题；应先把 Runner 的执行契约收口，再迁更多任务。
3. **“保存价格”与“补算未结事件”不是原子业务命令**：手工路径在路由里手工拼 reprice，models.dev 路径没有，报表折算又在两个模块各自实现。代价：每加价格来源或报表指标都要追同步一致性，F-07/F-08 会复制；需要唯一价格变更服务与唯一报表金额表达式。

## 4. 覆盖范围（版图逐块）

| 模块/链路 | 状态 | 说明 |
|---|---|---|
| AgentGateway request_logs 读取与游标 | **有发现** | F-01；另核对重建/时钟回退现有防护，仍遗漏中间迟到行。 |
| 用量入库、attempts 热修与归因 | **有发现** | F-02；`_insert_attempts_if_absent` 原子插入 + `populate_existing` + 显式 flush 读码未见新错，单批重复键由现有集成测试覆盖；未在 PG 真并发下实测。 |
| 首次计费、缓存分桶、倍率与舍入 | **查过未发现（公式本身）** | `pricing.cost_numerator/cost_micro/spend_micro` 单次分子求和后 HALF_UP、folded/parallel 口径与 validate 上限一致；非 200 不计费、显式 0 成本/免费语义与 ADR-075 一致。低置信线索：`cost_numerator` 输入/输出价同时 NULL 时即使只用了有价缓存桶也返回 None（罕见边界，未列发现）。 |
| 待补价 reprice 与手工改价 | **有发现（邻接）** | F-02（缺模型 id 排除）、F-07（models.dev 入口不调用）；手工 PATCH/导入路径的 ledger 差额、事务回滚、crossing 计算读码未见重复扣费；`_reprice_ledger` 单 adjustment 槽仅显式 recompute(seed/tests) 可达，暂列低风险债务。 |
| 余额原子扣费/充值/调账、幂等 | **查过未发现（正常路径）** | `_apply_delta` 用单条 UPDATE+RETURNING 原子增减，无旧读覆盖；topup/adjust 与幂等存根同事务、失败随 save_and_apply 回滚。对账任务有 F-11。 |
| 越线停用/恢复与冻结 pending | **有发现** | F-04（崩溃窗口）；正常失败/未确认路径 pending.merge/reason 逻辑与既有测试口径一致。 |
| 用量清理队列、公开/上游模型删除 | **有发现** | F-03（清理与回放契约冲突）；分批删除/队列持久化/bounded pass 本身按当前表逻辑可继续，attempts 按 correlation_key 全删对旧版共享 trace 行的旁伤列低风险线索。 |
| JobRunner 线程隔离、调度、失败记录 | **有发现** | F-05（取消/关闭/无超时/锁释放）、F-10（Runner 把降级 dict 记 ok/fresh）；调度日锚点、退避、跳过语义本身读码未见异常。 |
| models.dev 同步、快照与报价规则 | **有发现** | F-07、F-10；正数中位数、绑定 exact、0 保持 NULL、只填 NULL 的口径读码与既有测试一致，未重复报定价算法偏好。 |
| 每日状态检查/未定价清单 | **有发现** | F-09；其余归属缺失检查读码未见新问题。 |
| 报表聚合、缓存与 FX | **有发现（次要）** | F-08 舍入不守恒；report_cache 随成功 pull/reprice/清理/FX 变更清理读码未见旧数据命中；trend/flow 的 top-N/权限范围不是本次重点，未做穷尽。 |
| Alembic 0001–0017 | **查过未发现（SQLite 实测；PG 未运行）** | 具名共享内存 SQLite 从空库升级到 0016 后插入跨 priority/随机 id 的 model_targets，再升级 0017：位置按 `(public_model_id, priority, id)` 回填为 0/1/2；downgrade 到 0016 成功移除 position 且行保留；再 upgrade head=0017 成功。0001–0016 全链升级无报错。PG 仅读码（0016 已有离线 DDL 测试；0017 `server_default="0"`/batch drop 未在真实 PG 跑）。 |
| 未查/不可用 | **未查** | 未连真实 PostgreSQL、Docker、WSL pre 或共享栈；未跑整库 pytest/前端/browser（避免写仓库/触碰共享）；未做真实网关二进制与大规模性能测试；未实测 FX 正则超时线程、HTTP 外呼真实行为；未审本次专属范围之外的前端/认证/RBAC。 |

## 5. 待拍板与低风险线索

- **待拍板 1（F-07）**：每日 models.dev 自动同步填出成本价后，是否应自动回溯补扣历史 `unpriced` 事件？ADR-075/术语说补价自动补算，既有记忆确认目前自动同步不重算；需产品明确。若不自动补扣，必须保留持久待办/通知且不能宣称自动补算已实现。
- **待拍板 2（F-03）**：删除模型时“历史事件物理清理、账本保留”与“网关回放永久幂等”的取舍：选择保留 event_id 墓碑（推荐）、或清理后同步清理/标记账本快照、或把回放锚定与清理联动；不能继续让两者互斥。
- **待拍板 3（F-05）**：每任务超时上限与优雅停机预算（需大于网关确认/网络超时还是允许取消外部调用）；是否引入独立 worker 进程。
- **低风险/未升级线索**：
  1. `usage_cleanup._delete_batch` 按 `correlation_key` 删除全部 attempts（`usage_cleanup.py:149-164`），旧版裸 trace_id 可能跨多个独立请求（DECISIONS 修订注记已有说明），清理一个模型事件时可能误删其它模型事件的尝试展示/result_kind 来源；仅为展示/排障影响，未升级 Finding。
  2. `usage_cleanup` 删除事件后只清 report_cache，不清 notification_cache（`usage_cleanup.py:169-173`）；待补价通知最坏受 TTL/pull 清缓存延迟，影响小。
  3. `prices.report_factors:106` 使用 float 除法再做银行家舍入，极大汇率/边界可能有 1 micro 偏差；F-08 统一折算实现时可改成整数 HALF_UP。
  4. `pricing.cost_numerator:211-212` 输入/输出价同时 NULL 时，即使只使用且配了缓存价也返回 None；极端配置可考虑按“实际使用的桶都有价”判定。
  5. `reprice_unpriced_events` 对已有 `usage_event_adjust` 的事件只跳过不改（`usage_ingest.py:476-479`）；当前正常公开路径首次补价不会产生 adjust（只有 recompute/seed 才可达），属未来重复改价需设计的债务。

## 6. 给实施者

- 本次为只读审计，未修改源码、测试、配置或任何数据；`git status --short` 审计结束时保持干净，报告中所有复现实验均为内存 SQLite/一次性 stdin 脚本，未留磁盘 fixture。
- 建议实施顺序：① F-01 游标改插入序/单调水位并补重叠晚到测试；② F-03 清理与回放的幂等墓碑统一（先补会红的端到端测试）；③ F-02 可恢复归因状态，并与 F-07 统一“价格生效→重算”命令；④ F-04 把 pending 持久化并入扣费提交或从余额派生自愈；⑤ F-05/F-06 为 Runner 与 pull 建立取消/超时/单飞/停机等待契约；⑥ F-08/F-09/F-10/F-11 与相关模块同批修复。
- 每条缺陷上线前按 `slipstream-agentgateway-evidence-discipline`：先写当前实现必红的回归（尤其 F-01/F-02/F-03/F-04/F-05 可按本报告 stdin 复现脚本改造），修后单点变异自证，再跑同基线门禁；PostgreSQL 专属的 F-06/F-11/0017 DDL 需在隔离 PG 补一次实测，不能以 SQLite 通过代替。
- 没有需要回应的“已修/延后”条目；F-06/F-11 已按证据降级并明确待 PG 实测，F-07 保留产品口径待拍板，其余均为当前 HEAD 可定位缺陷。
