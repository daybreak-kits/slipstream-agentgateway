# Wayfinder 图 · Slipstream 全系统优化总纲（W10 规划）

- 立图：2026-11-23，分支 `w10/system-review`，tracker 为本地 markdown（约定见 `docs/agents/issue-tracker.md`）。
- 前沿查询：扫描 `issues/`，取 `Status: open`、未被 `Blocked by:` 阻塞的票，编号小者优先。
- 领票：动手前把票的 `Status:` 改成 `claimed`。销票：在票里 `## Answer` 下写结论、`Status: resolved`，再往本图「Decisions so far」追加一行。
- 研究报告在 `research/`，证据（截图、日志，git 忽略）在 `evidence/`。研究子智能体开工前必读 [`research/00-conventions.md`](research/00-conventions.md)。

## Destination

走完本图时，得到一份**已决策、已排期的《全系统优化总纲（W10 规划稿）》**：覆盖界面、元素层次、交互、结构、性能、操作反馈、容错防呆、点击层次（管理员常用任务 4 次以内）、前后端对接、适配层与数据面对接、表结构。每条发现有证据与落点；每个优化项已由用户裁定 做、缓、弃；涉及架构与 ADR 的取舍已拍板；可直接拆成实施波次与交底文件。实施不在本图内。

## Notes

**域文档**（每个会话先读）：`docs/GLOSSARY.md`、`docs/DECISIONS.md`（ADR-001 至 ADR-030）、`docs/SYSTEM-BOUNDARY.md`、`docs/DESIGN-AUDIT.md`、`docs/DELIVERY.md`（§4 与 §10.3 是已知边界）、`docs/api-contract.md`、`web/src/routes.ts`。

**技能**：研究票由子智能体加载 `research`；决策票加载 `grilling` 与 `domain-modeling`；外部多源调研用 `deep-researcher`。

**用户裁定（2026-11-23 立图会话）**

1. 终点是总纲，不含实施。研究票附带「可立即执行的小修」清单，供图外第一时间派工。
2. 首要画像是单人或小团队管理员：自己部署，接 1 至 3 个上游，给自己和几位同事发密钥。分销商、客户、预付余额、倍率这套多租户能力保留，但作为第二画像。「4 次以内」按管理员高频任务衡量。
3. 取舍顺序：稳定 > 性能 > 整齐 > 便捷 > 美观。
4. 本目录下的数据可随时重置，表结构可以大胆重设计。「是否引入正式迁移工具」用户尚未表态，见「迁移机制与表结构重设计幅度」票。

**Lead 提议的附加视角（待用户确认是否正式采纳为目标）**：安全、可诊断、上手成本。资源效率并入性能，可维护并入整齐。

**Lead 立图时实测的环境事实**

- 3700、3600、8000 由 `wslrelay.exe` 转发，用户的实例在 WSL 或 Docker 内。本图一切实测只用临时库加隔离端口，做法见研究约定 §5。
- agentgateway 上游最新版仍是 1.7.0（[releases](https://github.com/agentgateway/agentgateway/releases)、[release notes](https://agentgateway.dev/docs/standalone/latest/release-notes/release-notes)），本机二进制在 `ops/experiments/ag-lab/bin-e14/agentgateway.exe`。
- 仓库没有 CI 配置（无 `.github/`），全部门禁靠手工脚本。
- 构建产物里 recharts 与 echarts 并存。

**工作约束**

- Lead 只做管理、规划、跟踪、验收，不写业务代码；子智能体最多 3 个并行。
- 子智能体的结论必须亲验：抽查落点文件，复跑关键测量，再判合格。
- 与既有 ADR 冲突的提案必须显式标注「与 ADR-0xx 冲突」，交用户裁决，不得静默推翻。
- agentgateway 不 fork、不改源码（ADR-001）。
- `ops/experiments/ag-lab/.env.e15` 是真实上游凭据，本图禁用。
- 研究产物只留本地，不 push。
- 术语按 GLOSSARY。

## Decisions so far

<!-- 索引：每张已关闭的票一行，写清标题链接与一句话结论 -->

- [04 · 管理面 HTTP 契约与前端消费的对接审计](issues/04-api-contract.md)：列表接口 50 行静默截断且没有 `total`；形状校验的 422 在前端显示成 `[object Object]`；模型试验的「调用密钥」是死控件；没有乐观锁与幂等键；生成契约只覆盖 18/133 个操作。16 条发现，P1 5 条。详见[报告](research/04-api-contract.md)。
- [09 · 工程结构、仓库卫生与文档一致性审计](issues/09-structure-docs.md)：三个门禁在 HEAD 上是红的而交付文档记成绿；类型与格式检查不在门禁内（mypy 136 个错误）；6 个后端大文件职责混杂；现行文档漂移 30 处；仓库卫生与分支未清理。28 条发现，P1 5 条。详见[报告](research/09-structure-docs.md)。
- [03 · 前端工程质量、包体与运行性能审计](issues/03-frontend-engineering.md)：控制面不压缩静态资源与接口响应，冷加载每路由 713 至 1,692 KB；看板默认视图同时下载两套图表库；全站只有一个错误边界；会话到期会丢未保存编辑；静态资源实际没有长缓存头（Lead 复核更正）。11 条发现，P1 3 条。详见[报告](research/03-frontend-engineering.md)。
- [02 · 全站视觉体系与元素层次一致性审计](issues/02-visual-consistency.md)：视觉主干整齐，问题在 token 与原语层口径不统一（浅色次要文字对比度不足、数值列不等宽、卡片内边距三套、行高四档）与看板密度；Lead 看图另补四条：币种符号错误（USD 金额显示成 ¥）、界面文案夹带 ADR 编号、健康带露出数据面专名、下发「已生效」与数据面「未启用」并存的矛盾。10 条发现，P1 4 条。详见[报告](research/02-visual-consistency.md)。
- [01 · 管理员高频任务的点击层次与交互反馈实测](issues/01-ux-task-flows.md)：16 条任务只有 5 条做到 4 次点击以内；接入新上游要 15 次、跨三页，全站只有网关策略页能触发下发；币种符号三套并存；日志回流 60 秒且界面无提示。12 条发现，P1 4 条。详见[报告](research/01-ux-task-flows.md)。
- [05 · 适配层与 agentgateway 对接审计](issues/05-adapter-agentgateway.md)：**P0** 用量与花费按公开模型归因错误（公开模型名不等于上游模型名时全部记错，花费条目挂不到公开模型）；每个请求混入伪尝试；数据面状态从不探测；数据面管理监听地址未渲染；请求内重试的默认与可配置两种行为都成立，冲突在旧 ADR 的表述。11 条发现，P0 1 条、P1 5 条。详见[报告](research/05-adapter-agentgateway.md)。
- [08 · 运行时稳定性与故障恢复审计](issues/08-runtime-stability.md)：全量后端测试 1064 通过、8 跳过；数据面死活与控制面三个可观测端点完全脱节；失败的下发与回滚不留版本记录；回滚不重建凭据；流式接口在事件循环里同步查库（实测连累并发请求到 4.2 秒）；后台任务无退避无历史，多 worker 下遥测静默降级。15 条发现，Lead 定级 P1 7 条（其中 2 条子智能体定为 P0）。详见[报告](research/08-runtime-stability.md)。
- [06 · 数据库表结构与数据层审计](issues/06-db-schema.md)：**P0** 余额先查后改，并发扣款丢更新（Lead 复现）；**P0** 用量与账本靠名称关联模型，与适配层归因错误同根；**P0** PostgreSQL 上日志关键词检索会失败（静态分析）；日聚合会把当日金额抹零，且 seed 早已用替换函数绕开（Lead 复现，降为 P1）；7 条外键、零版本列、零 schema 版本标记；用量事件无留存。29 条发现，附三档重设计选项与 Alembic 接入路径。详见[报告](research/06-db-schema.md)。
- [07 · 安全、认证与权限审计](issues/07-security-rbac.md)：**P0** 客户账号能读全平台日志、花费与审计；**P0** 默认部署不安全（默认口令与主密钥、端口全网卡、无 TLS、无启动告警）；数据面管理接口读写都没有鉴权层（Lead 用无效请求补测）；登录限流可被来源头绕过；二进制下载无校验和；分销商可揭示子树客户密钥、可升子树用户角色。31 条发现，Lead 定级 P0 2 条、其余降级并注明理由。详见[报告](research/07-security-rbac.md)。

## Not yet specified

- 信息架构与导航重排的范围：哪些页面合并或拆分，8 个旧入口重定向路由的去留，用户设置与连接密钥两个入口的关系，客户角色该看到哪些入口。两张实测已到，等「首装到第一次调通的最短路径」票定下调子再立。
- 性能专项的取舍：首包与图表库合并、后端聚合与索引、用量事件附件瘦身、摄取延迟。等表结构与运行时两份报告（前端工程已到）。
- 计费与额度是否借助数据面原生能力（模型目录与预算）；归因错误修复后历史事件与账期报表要不要回填重算。等表结构与上游能力复核。
- 后端有、前端没有消费者的 28 个操作，各自是缺口还是有意为之。已确认有价值的几条：手动拉取用量（`POST /admin/usage/pull`，可直接修「刷新不拉数据」）、余额退款、整体连通性探测。
- 操作反馈与防呆的全站规范是否升级。交互实测已到，等安全与运行时报告补齐会话过期、并发覆盖两面后再立。
- 附加视角（安全、可诊断、上手成本）是否被用户正式采纳为目标。
- Lead 实测线索表（研究约定 §6）里尚未被研究票认领定级的条目。

## Out of scope

- 实施本身：终点是总纲，实施另起波次。
- Docker 实例与其数据的同步或重置：用户另派 agent 处理，本图不操作 Docker。
- fork 或修改 agentgateway：ADR-001 红线。
- agentgateway 版本升级：立图时上游最新仍是 1.7.0，只在「数据面上游能力与修复状态复核」票里核对修复状态。
