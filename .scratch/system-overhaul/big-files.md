# W10 W7 后端大文件盘点（票 75 / 交底甲-6）

- 统计时间：2026-11-27；基线：merge 集成 c6f7124 后的 `w10-impl-t75`（提交 063c6c4）。
- 范围：`api/src` 下全部 127 个 `.py`，共 34,266 行。
- 口径：行数为物理行数；函数数为 AST 里全部 `def/async def`（含嵌套函数与方法）；类数同理。
  「前几波」来自 `git log --format=%s` 的 `w10(<wave>)` 主题前缀，w0 为 W0 骨架，不含 W7 本波。
- 结论：**本波（W7 票 75）按票面要求只盘点、不拆分任何后端文件。**
  表中 20 个文件合计 15,519 行，占 `api/src` 的 45.3%。
- 复算方式（临时脚本收工前删除，口径写死在这里）：对每个文件 `ast.parse` 统计函数/类；
  `git log --format=%s -- <path>` 取 wave 前缀；物理行数用 `text.count("\n")` 计。

## Top 20（按行数）

| # | 文件 | 行数 / 函数 / 类 | 职责（docstring 摘要） | 前几波改动 | 已按域拆？ | 拆分建议与风险 |
|---|------|------------------|------------------------|------------|------------|----------------|
| 1 | `api/src/l05_service/aggregates.py` | 1461 / 45 / 0 | 看板 v2 聚合：全部走 SQL（ADR-022），含 overview/分位/时间序列/热力图/流向/用户范围 | w0, w2-2.0, w2-yi, w3-jia, w5-ding, w5-yi, w6 | 否：单文件内按报表分节；票 71 已拆出 `report_cache.py`，聚合主体未拆 | 建议拆 `l05_service/reports/` 子包（scope / sql helpers / overview / timeseries / heatmap / flow）。风险：票 71 刚整体重写，SQL parity 与分位测试逐字段钉语义，拆文件要同步 mypy 基线路径 |
| 2 | `api/src/l05_service/upstream_ops.py` | 1175 / 51 / 2 | 上游 CRUD 之外的运维：多密钥、探测、发现、批量；ADR-023 协议自动检测 | w0, w1-yi, w2-2.0, w3-jia, w5-yi, w6 | 否：单文件 4 个关注点 | P1 建议拆 `keys.py / probes.py / discovery.py / batch.py`。风险：密钥平权（ADR-026）与探测顺序语义，集成测试面广 |
| 3 | `api/src/l06_api/routers_models.py` | 1017 / 28 / 0 | 上游模型 / models.dev 采纳 / 公开模型 / 模型目标 四组路由 | w0, w2-2.0, w2-jia, w3-jia, w4-jia, w5-yi | 否：文件内分 4 段 | P1 建议拆 4 个 router；须保持路由注册顺序与 OpenAPI 稳定，改完跑 gen_ts/endpoint_inventory |
| 4 | `api/src/l06_api/schemas.py` | 994 / 2 / 86 | 管理 API 的 Pydantic 请求/响应模型（v2 契约） | w0, w2-2.0, w2-jia, w3-jia, w4-jia, w5-bing, w5-ding | 否（已有 `report_schemas.py` 先例，W3 拆出报表域） | P2 建议拆成 `schemas/` 包按资源分文件，保留旧路径重导出；风险：全仓 import 面最大，契约生成顺序可能变 |
| 5 | `api/src/l05_service/rollout.py` | 956 / 26 / 7 | 配置下发深模块：revision/apply/rollback/status（架构评审 #1） | w2-2.0, w2-yi, w4-jia, w5-yi | 不适用：文档明确「one deep module」 | 不建议拆；拆会破坏事务与状态机边界 |
| 6 | `api/src/l05_service/availability.py` | 913 / 35 / 3 | 可用性：封禁/冷却的唯一评估器与唯一写入器（ADR-004） | w0, w2-2.0, w5-yi | 不适用：单一域 | 不建议拆；评估/写入原子性是 ADR 要求 |
| 7 | `api/src/l05_service/models_dev.py` | 902 / 37 / 2 | models.dev 快照 fetch / match / adopt（W4-H，W9 采纳修复） | w0, w2-2.0, w3-jia | 否：单文件 4 段（fetch/refresh/adopt/user exposure） | P2 建议 `fetch.py / match.py / adopt.py`。风险：重复供应商取 max/union 的不变量、4 个测试文件 |
| 8 | `api/src/l05_service/usage_ingest.py` | 777 / 24 / 3 | usage 摄入与计价入账管道（W2 事件行 schema） | w0, w2-2.0, w2-ding, w2-jia, w3-jia, w6 | 否：摄入与计价同文件 | P2 建议 `ingest.py`（拉取/归一/幂等）+ `pricing/ledger.py`（计价入账）。风险：幂等与金额口径、与 billing 区域耦合、票 71 刚改过 usage_pull/cleanup |
| 9 | `api/src/l06_api/routers_apikeys.py` | 776 / 26 / 0 | 用户 + 客户端密钥两组路由（ADR-007/008/011/019/023） | w0, w1-yi, w2-2.0, w2-yi, w3-jia, w4-jia, w5-yi | 否：文件内 users / api keys 两段 | P1 建议拆 `routers_users.py / routers_api_keys.py`。风险：删用户级联、密钥遮蔽、自助路由鉴权矩阵 |
| 10 | `api/src/l03_adapters/agentgateway/render.py` | 726 / 26 / 0 | GatewayIR → agentgateway 1.7 配置渲染（不写文件） | w0, w1-yi, w2-jia, w4-jia | 否 | 可拆按配置段，但收益一般；风险：逐字节 golden 与 AG 版本耦合（`test_ag_render_golden`） |
| 11 | `api/src/l05_service/crud.py` | 665 / 18 / 0 | 通用 CRUD：唯一分配 id / 唯一名 / 命名（ADR-033 删除语义） | w0, w1-yi, w2-2.0, w3-jia, w5-yi, w6 | 否：18 个短函数 | 可按实体拆但收益低；风险：删除保护与唯一名是横切约束 |
| 12 | `api/src/l04_repo/orm.py` | 651 / 5 / 18 | 17 张表的 SQLAlchemy 2.0 ORM 模型（单 metadata） | w0, w2-2.0, w2-bing, w4-jia, w6 | 不适用：集中注册 | 不建议拆；风险：迁移/schema 自检依赖表清单 |
| 13 | `api/src/l03_adapters/agentgateway/adapter.py` | 642 / 28 / 1 | DataPlaneAdapter 实现，组合 render/apply/usage | w0, w4-jia | 不适用：单类深模块 | 保持；风险：适配层边界（ADR 红线） |
| 14 | `api/src/l06_api/routers_ops.py` | 607 / 14 / 0 | 运维路由：日志检索 + playground SSE 代理 | w0, w1-yi, w2-2.0, w2-yi, w2-bing, w3-jia, w5-yi | 否：文件内 logs / playground 两段 | P1 建议拆 `routers_logs.py / routers_playground.py`。风险：SSE 流、日志 SQL 语法 parity、playground 动态请求模型 |
| 15 | `api/src/l06_api/routers_upstreams.py` | 579 / 24 / 0 | 上游 CRUD + 密钥/探测/模型发现/转换 | w0, w2-2.0, w2-yi, w3-jia, w4-jia, w5-yi | 否 | 建议与 `upstream_ops` 对应拆 keys/probes 子路由；风险：保存即下发/探测顺序（ADR-023） |
| 16 | `api/src/l06_api/app.py` | 569 / 25 / 2 | FastAPI 组合根（中间件/异常处理/路由注册/SPA 挂载） | w1-yi, w2-2.0, w2-yi, w3-jia, w4-jia, w5-bing, w5-yi | 不适用：组合根 | 保持；风险：注册顺序影响鉴权与 OpenAPI |
| 17 | `api/src/l06_api/routers_reports.py` | 553 / 14 / 0 | 看板 5 个报表路由（overview/latency/timeseries/heatmap/flow），票 71 加缓存 | w2-2.0, w2-yi, w3-jia, w5-yi, w6 | 否：路由层很薄 | 与 aggregates 同包演进；风险：缓存失效语义（`report_cache`） |
| 18 | `api/src/l05_service/policy_store.py` | 524 / 28 / 0 | 可编辑策略/护栏/MCP 配置：存储、IR 映射、校验 | w0, w2-2.0, w3-jia | 否 | 可按 policy 子域拆；风险：IR 契约 |
| 19 | `api/src/l06_api/routers_meta.py` | 524 / 16 / 0 | meta / 启动 / 系统状态 / 通知杂项路由 | w0, w2-2.0, w3-jia, w4-jia, w5-bing, w5-ding, w5-yi | 否 | 可按资源拆，优先级低；风险：启动接口（bootstrap）契约 |
| 20 | `api/src/l02_domain/validation.py` | 508 / 10 / 1 | 网关无关 IR 校验 | w0, w2-jia | 不适用：单一职责 | 保持；风险：与 `ir.py` 契约同步 |

## 报表/账单域附加清单（票 71 周边，未进 top 20）

| 文件 | 行数 / 函数 / 类 | 职责 | 前几波 | 说明 |
|------|------------------|------|--------|------|
| `api/src/l05_service/bills.py` | 338 / 9 / 1 | 用户级账单聚合：我的花费与子树汇总（4 个 GROUP BY） | w0, w2-2.0, w2-bing, w3-jia, w5-ding, w5-yi | 已按域独立，规模合理 |
| `api/src/l05_service/report_cache.py` | 145 / 13 / 1 | 看板结果 LRU+TTL 缓存（票 71 新拆） | w6 | **票 71 拆出的按域模块，先例** |
| `api/src/l06_api/report_schemas.py` | 263 / 0 / 18 | 报表响应模型（W3 从 schemas.py 拆出） | w3-jia | schemas 按域拆的先例 |
| `api/src/l06_api/routers_billing.py` | 121 / 5 / 0 | 账单路由 | w0, w2-2.0, w2-yi, w2-jia, w3-jia, w5-ding | 薄路由，无需拆 |
| `api/src/l05_service/usage_cleanup.py` | 236 / 10 / 0 | usage 清理任务 | w6 | 独立任务模块 |

## 拆分优先级（下一波参考，非本波任务）

- **P1（边界清晰、收益最大）**：`routers_models.py`、`routers_apikeys.py`、`routers_ops.py`、`upstream_ops.py`。
  都是「一个文件里两组以上资源/关注点」，拆完路由层变薄，测试文件已按资源分布。
- **P2（需要设计、收益中等）**：`aggregates.py`（报表子包，票 71 刚重写，建议等报表下一波稳定后再拆）、
  `schemas.py`（按 `report_schemas.py` 先例拆包并保留重导出）、`models_dev.py`、`usage_ingest.py`。
- **P3（不建议拆）**：`rollout.py`、`availability.py`、`orm.py`、`ir.py`、`spi.py`、`adapter.py`、`app.py`、`server.py`、`validation.py`——
  它们要么是 ADR 指定的深模块/唯一写入器，要么是契约或组合根，拆开只会把边界变模糊。

## 共性风险（任何拆分都要先想清楚）

1. **契约生成链**：路由/模型拆分改变注册顺序会动 `/openapi.json`，必须同批跑 `ops/contract/gen_ts.py --check` 与
   `ops/checks/endpoint_inventory.py`（119 操作 / 116 前端调用 / 3 条白名单）。
2. **mypy 棘轮按「文件 + 错误码 + 消息」多重集计**：拆文件会让基线条目路径全变，
   拆分提交必须同批 `mypy_ratchet --update-baseline`，且只能降不能升。
3. **SQL parity 与 golden**：aggregates / bills 有 SQLite+PG 双跑 parity，render 有逐字节 golden，
   拆函数名/调用顺序不影响行为但会影响快照比对，优先纯搬迁、不改 SQL。
4. **鉴权矩阵**：路由拆分不得改变依赖注入的权限键；`test_rbac.py` 与 router 级 authz 测试是护栏。
5. **并发改动**：本轮票 71 仍在报表/聚合/账单/迁移区域活动，这些文件的拆分建议排到下一波，且需重新盘点。
