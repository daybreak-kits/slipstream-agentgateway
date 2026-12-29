# 前端通用规范 v4.2.2 审计、整改与交付记录

- 日期：2026-12-29（Asia/Shanghai）
- 范围：成员编排拖拽、策略卡布局、用量看板、价格/账本反馈、规范治理、架构、视觉与无障碍。
- 唯一现行正文：`docs/FRONTEND-SPEC.md`（用户定稿 v4.2.2，本次未改原文）；项目采用与取值见 `DESIGN.md`。
- 结论：本次四项用户需求及选定的高优整改已落地并通过本地自动化/隔离真实浏览器；不是全站合规宣告。用户于 2026-12-29 09:22 CST 明确授权常规发布后，提交已推送并部署 pre，实际发布证据见第 6 节。

## 1. 线上优先事故：pre 控制台无响应

### 取证（UTC；CST = UTC+8）

- 2026-12-28 18:00–18:03 UTC：`slipstream-app-1` 为 `unhealthy`，`/api/v1/health` 等待 6 秒无响应，健康探针连续超时；gateway 仍有真实流量，不是网关或数据库整体停摆。
- 单进程 uvicorn；数据库连接可见长时 `idle in transaction`，无 PG 锁等待。部署镜像 `47a52a6a5586…` 的 `l07_jobs/runner.py` 直接在 uvicorn 事件循环 `await factory()`；八个任务工厂内部做同步数据库、文件、子进程与确认轮询工作。
- 应用日志有迟写行回退告警及 `request_attempts_pkey` 冲突；`usage_pull` 在 17:38 UTC 后失败。重启后实测单次补拉 500 行阻塞 3.74 秒，已明显超过容器健康检查的 3 秒预算。
- 删除上游模型会排队清理用量，但重启后 `usage_cleanup` 21ms 完成 `scopes_done=5`、处理事件/尝试均为 0；它不是造成 20 分钟无响应的重活。删除同时触发配置下发，时间上重叠，但根因不在用户点错面板或删掉业务数据。
- 证据边界：未取得冻结时的 Python 线程栈，不能声称定位到某个具体锁；已证实的是单进程事件循环被后台同步工作占用这一架构缺陷，以及用量尝试导入的真实唯一键缺陷。

### 已实施处置

1. 先把无响应容器重启恢复；之后单独部署后端热修，只重建 app，不动 gateway/db，不带任何未验收前端改动。
2. `l07_jobs/runner.py`：每次完整任务放独立工作线程，runner 仍顺序等待、不重入；主事件循环只负责唤醒、取消、持久化运行记录。新增阻塞任务时事件循环仍可按时睡眠的回归。
3. `l05_service/attempts.py`：OTLP 与 access-log 补链改为原子 `INSERT … ON CONFLICT DO NOTHING` 后按既有优先级合并；消除并发插入与同批重复导出的唯一键错误，保留模型/已解析上游/终态分类不被空值覆盖。
4. pre 备份 `/home/ubuntu/backups/slipstream-pre-20261229-022211-hotfix.dump`（41M），回滚镜像标签 `pre-before-runner-hotfix-20261229-022211` → 旧 `47a52a6a5586…`；新 app 镜像 `63d74512daee…`，gateway 仍运行旧 `47a52a6a5586…`。热修仅应用到 pre clone 工作树，未提交。
5. 18:23–18:40 UTC 连续观察：health `200`/`ok`、容器 `healthy`、failing streak 0、启动以来 usage_pull/cooldown/usage_cleanup 均 `ok`、游标追到当前、无 ERROR/Traceback/UniqueViolation；迟写 warning 共 13 条且最近 30 秒为 0，不是日志风暴。

## 2. 用户需求的实现与证据

| 需求 | 实现 | 验证与边界 |
|---|---|---|
| 拖动交换成员槽位策略 | `swapMemberSlots` 按显示顺序对换身份，priority/weight/when 整组留槽；兜底 D 拖到 A 后 D 得 A 原策略、A 接任末位及原兜底策略；同优先级也保留相对槽位 | 纯函数 5 测；隔离 Edge 真实鼠标拖动、键盘 ↑/↓ 与边界播报、CDP 触控拖动全部通过。松手 PATCH=0；点击保存恰好一次 PATCH；刷新保持。物理触屏/手写笔与长列表边缘自动滚动未实机验收 |
| 相同 priority 刷新后仍保持对换顺序 | 新增 `model_targets.position`（迁移 0017）与回填；保存按提交顺序写槽位序，读取/渲染按 priority,position,id | 新集成回归覆盖保存/详情/列表；本地 SQLite 迁移和真实隔离浏览器验证。迁移 0017 尚未部署 pre、未在真实 pre PG 执行 |
| 策略三卡占满空间 | `strategy-cards` 改 `w-full grid-cols-1 md:grid-cols-3`，移除 max-w | 真实 Edge 六档：375→294/294/294 单列；767→670/670/670 单列；768→218.33 三列；1024 同；1280→303.66 三列；1920→517 三列；均同行等高且铺到分区内容宽 |
| 用量分流幽灵链路 | `aggregates.build_flow` 在 tokens 指标过滤零词元边及其孤立节点；totals 仍统计全部真实事件 | 新集成 2 测：全匿名零词元失败与真实正词元混合时，tokens 只留真实正链；requests 仍保留失败请求；历史有正词元的匿名数据继续显示。隔离浏览器实际 24h 响应 links=53 全为正词元，渲染截图正常；未伪造或隐藏真实的“未登录”正用量 |
| 成本/花费图例并到 tabs 行 | `MoneyLegend` 移入维度 `flex flex-wrap` 容器，在维度切换与右侧指标之间 | 隔离 Edge 实际请求 `metrics=cost_micro,charge_micro`，图例与维度同一父行、垂直中心差 0px、行高 28px；截图可见维度/上游渠道/上游模型/上游公开模型后紧接成本/花费，再是右侧指标 |

可重复验收：`cd web && node tests/v422_feature_acceptance.mjs --channel msedge`（自起临时 SQLite + 空闲端口，不登录共享 pre）。本次证据在 `web/tests/.logs/v422-feature/20261229-023909/`，6/6 通过。

## 3. 已整改并复核的规范发现

### 治理（GOV、QA 文档入口）

- `AGENTS.md`、`DESIGN.md`、`README.md`、`CONTRIBUTING.md` 切为 v4.2.2；旧 `UI-DESIGN-SPEC.md` 保持用户删除状态，不恢复、不改新规范。
- `DESIGN.md` 登记 18 条路由、项目 token/技术/布局取值、21 条旧例逐条迁移（有效例外 0，4 条红线冲突不续期、5 条转 D、12 条退役）与 39 条 M 台账；本轮证据回填后仍明确保留未关闭 M。
- `spec_consistency.mjs` 重写为规范真源/条款/迁移检查 63 项通过；`terminology_audit --strict` error 0/warn 0；`check-dependency-direction` 通过。用户新规范仍 untracked，须连同治理修改由有提交授权者纳入版本库。

### 架构与反馈（ARC、RED-03、FB-04/07、ERR-04）

- `report-currency` 改从唯一 QueryClient 读取，不再用模块全局镜像币种；新增测试；`main.tsx` 消费唯一 `lib/query-client.ts`。
- 删除无消费者的 `notification-store.ts` 与生产调用；清理旧 UI/日期守卫中强制该实现的空转断言，换为真实 QueryClient retry 接线、传输层不弹 toast、401 会话广播；完整 UI 静态门禁 233/233，日期守卫 9/9。
- 清理请求层 shared→features 类型边；相关依赖方向及全量测试通过。请求层与若干页面补真实错误态/取消能力在途改动中完成；不宣称所有异步区域四态齐全。
- 上游价、缓存价、批量改价、价目 JSON 导入接现有 `useSaveFeedback`：timeout/network/response_lost 或 APPLY_FAILED state_inconsistent 归不确定，不再称“保存失败/未生效”或鼓励盲目重试；保留草稿并锁重提，只提供刷新核对，核对失败继续锁定并显示原因。导入非 422 不再静默。
- Playground 账本对账对 4xx 立即停止；网络/超时/5xx 仍有限重试。价格写相关 159 测试、账本 30 测试、全量 Vitest 通过；真实浏览器故障注入/核对后重提仍待补，不把组件单测冒充实网故障验收。

### 视觉与无障碍（A11Y、RED-01）

- 新增 `--control-border` 浅 `#7c8798` / 暗 `#6b7689` 并消费到输入/选择/文本域/勾选/描边按钮等；取消 AlertDescription 90% 透明；暗色交互高亮引入 `--accent-fg`；tinted 行弱文字改 `--text-muted`/语义色，修复若干少于 4.5:1 的组合。
- 业务显式裸 duration、text-[10px]/0.8rem、裸 tracking 清零并换语义 token；日历选中日期去 opacity。
- 成员手柄在粗指针下真实边界 44×44，lg 粗指针首列同步让到 2.75rem 防侵入优先级输入；连接页名称错误与提醒角色错误补 aria-invalid/describedby/role=alert。
- 先红后绿：视觉/无障碍 8 套件修复前定向 25/54 红；修复后 54/54。全量 Vitest 202 文件/1682 测试、tsc、ESLint（各整改范围）、生产构建通过。未做全站 axe、200% 缩放、逐组件真实屏幕阅读器验收。

## 4. 仍未关闭：后续分阶段整改

### A 波：高风险交互与反馈（优先）

1. **ERR-01 破坏性操作**：单条删除公开模型、上游模型/密钥、角色等仍可能直接执行，旧静态门禁部分位置还要求“不得先确认”；资金调整与角色权限变更未全部按 L3（输入指定词）重定级。需实现确认/禁用原因/焦点归位并同步旧门禁，不能把旧绿当合规。
2. **RED-02 原生控件**：隐藏文件 input、通知中心/绑定候选/变换摘要等原生 button 仍未全收口；文件选择等需新增公共原语，不自建样式壳。
3. **FB-13 刷新失败覆盖旧数据**：DataTable/ChartCard 部分分支错误优先于旧数据；topbar 批量刷新失败可能仍报已刷新。需保留旧数据并显式标可能过期，刷新失败不清空可继续工作的视图。
4. **FB-05/FB-06 批量与失败留存**：多选批量部分失败仍主要依赖短时 toast，可能丢失败身份/原因或清选择；用户/上游/密钥/汇率等需页内持久结果与重试。错误不应只存在 8 秒 toast；同时避免 toast 遮挡模型页头操作（LAY-30）。
5. **RED-03 异步状态**：playground/status 面板等仍有只取 data 的查询，pending/error/空态可能混成“-”或误报尚未探测；需要统一四态容器与可重试入口。

### B 波：布局、密度与视觉一致性

1. 成员板已去双内部滚动、改为 xl 双栏；本次实测 1280 触控、1440 鼠标及 1100 键盘，尚未用长文本/多成员在 375/768/1024/1280/1920 全量测量删除按钮与滚动边缘自动滚动，LAY-20/23 不整项销账。
2. 公开模型基本信息字段区、上游连接页固定 340px aside、看板固定 260px rail、指标卡断点拼不满、settings 磁贴、logs 筛选第二行、表格操作列小屏冻结等既有 D 级布局问题仍在；需要组件级自适应而非全局放宽。
3. 图表几何/字号部分仍散落；系统字体 TYP-01 自托管、缺语义间距/尺寸层、部分 Dialog/Sheet 尺寸与 toast 位置等仍为已登记 D 取值或待复核。

### C 波：架构与门禁债务

1. ARC-01 仍有 `data-table.tsx → governance/panel` 等共享层反向依赖；ARC-02 域间互引、ARC-11 四态容器、域名请求操作仍混在 lib，应拆 features/shared 边界并为依赖门禁移除旧允许项。
2. GOV-03/GOV-04：存量源码/脚本仍有旧数字/G/E 注释；迁移清单须逐步改现行 ID，旧例只能追溯不能续期。
3. QA：本轮真实浏览器脚本覆盖请求功能，但全站逐路由 axe、颜色对比、键盘完整主任务、四数据量与错误恢复仍非默认阻断；RUM p75/LCP/CLS/INP 未采集，不记性能达标。

## 5. 变更与发布边界

- 用户文档 `docs/FRONTEND-SPEC.md` v4.2.2 原文未被改写，随治理整改原样入库；旧 `UI-DESIGN-SPEC.md` 删除与旧历史评估一并入库，未恢复旧规范。
- 未完成的全站整改（ERR-01、RED-02、FB-13、FB-05/B06、ARC 余债等）没有被假装完成或写成全站合规；本次上线的是已验收的四项功能、选定的整改与后端热修。
- 09:22 CST 前只做了后端事故热修；获明确授权后完成常规提交/推送/发布，过程与实测结果如下。

## 6. 授权后的正式发布记录（2026-12-29）

### 版本与推送

- 发布前远端 main 与本地一致，均为 `35a627ba`，工作树 76 项已跟踪修改/删除和 19 项新增候选；`git diff --check` 通过，候选内容密钥模式扫描无命中。未纳入验收日志/临时数据库（`web/.logs` 已清理）。
- `eaab37bb`：`fix(backend): 隔离后台任务并原子合并用量尝试`，含 runner、attempts 及两项事故回归，独立提交便于追溯线上热修。
- `0812150d`：`feat(ui): 完成 v4.2.2 成员编排、看板与审计整改`，含前端四需求、0017 迁移与回归、治理文档/门禁和本报告。发布前最终本地验证：全量 Vitest **202 文件 / 1682 测试通过**，相关后端套件 **159 测试通过**；tsc、UI/规范/术语/依赖/日期门禁通过，隔离 Edge 6/6。
- 两提交已 push 到 `origin/main`，远端与本地 HEAD 均为 `0812150d0561f4bb44a240c5e4b28946d716e752`。远端提示仓库已迁往 `daybreak-kits/slipstream-agentgateway`，旧 remote 本次仍成功推送；未擅自修改 remote 配置。

### pre 备份、同步与迁移预检

- 备份目录 `/home/ubuntu/backups/pre-release-20261229-092546/`：`slipstream-pre.dump` 42MB，sha256 `25baff81553cd09cfda5078253c7633900cbfa24576afe377cbfd7122dd2e08a`，经 `pg_restore --list` 确认含 model_targets/public_models/request_attempts/alembic_version 等表数据；另存旧 `docker-compose.yml`、仅 compose 本地 diff、事故热修补丁及哈希。
- pre clone 原 head `35a627ba`，本地两份热修文件 sha256 与已验证本地版本逐字相同。先备份，再恢复这两份已纳入 `eaab37bb` 的源文件，`git pull --ff-only origin main` 到 `0812150d`；`docker-compose.yml` 仍仅原 13 行本地差异（与备份 diff 字节比较一致），三个旧 compose 备份文件仍在，无 reset/覆盖。
- 旧运行 app 镜像 `63d74512daee…`，回滚标签 `slipstream-agentgateway:pre-before-0812150d-20261229-092546` 指向该镜像。`docker compose build app` exit 0（UTC 01:26:17–01:27:28），构建日志在备份目录 `build-app.log`；新 app 镜像 ID `sha256:c5212008bdbb5b09f4e625f607cea5e33a04e4ad1d66c8c618f4830dee8154a9`。
- 上线前对唯一的新迁移在真实 pre PostgreSQL 做事务演练并显式 ROLLBACK：0016、91 条成员行、57 个公开模型；行号回填后 91/91 个 `(public_model_id, position)` 唯一，范围 0..7，回滚后列不存在、仍 0016、业务列摘要不变。脚本日志在备份目录 `pg-migration-dryrun.txt`。

### 部署后实测

- UTC 01:28:34 `docker compose up -d --no-build app` exit 0；只重建 app，`slipstream-gateway-1` 仍原镜像 `47a52a6a5586…`、原 StartedAt 2026-12-28T15:37:41Z、restarts 0；db 容器未重建。
- app 新容器 StartedAt `2026-12-29T01:28:37.781736934Z`，restarts 0。启动日志真实执行 `Running upgrade 0016 -> 0017`（PostgresqlImpl）。数据库 `alembic_version=0017`；`model_targets.position` 为 integer NOT NULL default 0。91 行、57 个起始槽位 0、91 个唯一槽位，优先级范围 0..7。原有业务列行级摘要迁移前后均为 `6751c731bbbe05ad16083a3009bb85f0`。
- UTC 01:28:46 及 01:29:53 健康探针均 HTTP 200 / `{"status":"ok"}`，容器 `healthy`、failing streak 0、restarts 0；响应约 0.003 秒。`usage_pull/usage_cleanup/cooldown_rerender` 均 `ok`、连续失败 0，游标推进至 01:29:02Z；部署后日志扫描无 ERROR/Traceback/UniqueViolation。
- 线上 HTML 实际引用 `index-CJBtOHy0.js`、`app-shell-CXIqXEIo.css` 等新资产。容器内 `models-D9Ye65gG.js`、`dashboard-C4GIbmKP.js`、`app-shell-CXIqXEIo.css`、`index-CJBtOHy0.js` 的 sha256 与本地隔离 Edge 验收所用最终生产构建对应文件完全一致；新资产含 `member-drag-status`、`strategy-cards`、`--control-border`、`member-chip-flow` 与费用双系列标记。容器后端含 `asyncio.to_thread`、`on_conflict_do_nothing`、`ModelTargetORM.position`。无需登录共享 pre，未对共享实例做写入或浏览器登录验收。
- 回滚说明：旧 app 镜像 tag 保留；数据库备份是迁移前时点，如实际回滚须评估备份之后新增业务写入，不能把恢复备份当作无损热切。pre clone 已跟踪文件与 `0812150d` 对齐，仅保留原有 compose 本地改动与私有备份。
