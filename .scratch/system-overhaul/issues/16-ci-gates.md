# 16 · CI 与门禁自动化

Type: grilling
Status: open
Blocked by: 09

## Question

要不要引入 CI（GitHub Actions）：哪些门禁进 PR 阻断，哪些定时或手动跑，本地十几条手工门禁怎么收敛成一条命令？浏览器类门禁放不放进去？

## 背景

- 现状：仓库没有 CI 配置，所有门禁靠手工脚本；既往多轮「全绿」之后仍由评审查出真缺陷。
- 「工程结构、仓库卫生与文档一致性审计」票（[`../research/09-structure-docs.md`](../research/09-structure-docs.md)）：三个门禁在 HEAD 上是红的而交付文档记成绿；16 个门禁脚本没有清单；给出了建议的 CI 步骤顺序，前提是先修红门禁。
- 「数据库表结构与数据层审计」票（[`../research/06-db-schema.md`](../research/06-db-schema.md)）：生产部署是 PostgreSQL，而测试与演示全在 SQLite 上；日志关键词检索在 PostgreSQL 上会失败（静态分析），退役清理顺序与外键行为也不同。CI 需要同时跑两个方言。
- 「适配层与 agentgateway 对接审计」票：归因错误存在多轮而全绿门禁没有发现，因为测试用的是夹具、演示数据由 seed 直接写库。CI 需要一类「真实数据面打一遍、核对归因」的契约测试；8 个依赖真实二进制的用例现在因为拿不到二进制而跳过。
- 对应「稳定」与「整齐」。
