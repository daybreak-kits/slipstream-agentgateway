# 88: 归档巡检记录并改掉所有指向它的引用

**What to build:** 旧的巡检记录整份移进归档目录、停止追加。README、验收文档、交付文档、归档索引、代码注释、路由说明里指向它的地方全部处理完：当作现行依据的改指规范或设计登记，历史性引用只改路径。读文档的几道门禁照常通过。从此界面的现行规则只在规范和设计登记两处，不再有一本前后矛盾的流水账。

做法与文件归属见实施交底 `docs/plans/w12-ui-spec-landing.md` §2（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w12-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-052。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 87（改指的目标是票 87 建立的设计登记；路由说明里快速上手归哪个页面族也以它为准）

**Status:** resolved (2026-12-06)

- [x] 巡检记录用 `git mv` 移到归档目录，用 `git log --follow` 能追到归档前的提交
- [x] 归档索引登记这一份（为什么归档、现行依据是什么），统计改成 31 份，末尾那句过时的话改成与现状一致
- [x] 当作现行依据的五处引用（README 一处、验收文档一处、交付文档三处）改指新位置；历史性引用只改路径，叙述不动
- [x] 代码注释里的指向按主题改指：前端 18 个文件 34 行，后端三行；抽五处，指向的节或条款确实存在
- [x] 路由说明里的「页面类型」改成页面族的说法，路由清单重新生成，路由审计通过
- [x] 术语门禁的现行文档清单加入设计登记、`AGENTS.md` 与规范，去掉巡检记录；严格模式通过
- [x] 贡献指南的「改动约定」加了界面那一条
- [x] 全仓库没有一行把旧路径当成现行文件（票 89 负责改的那条检查除外，在回执里写明）
- [x] 不改 `docs/DECISIONS.md`、词表和任何代码

## 回执（2026-12-06）

实现（分支 w12/t88，提交 b1926ac，33 文件 +79/−73，快进合并）：

- git mv docs/DESIGN-AUDIT.md docs/archive/DESIGN-AUDIT.md（R100，git log --follow 可追）。
- docs/archive/README.md：加一行（归档原因与现行依据），统计 30→31 份，「6 份 docs/ 根历史快照」→7 份，末尾过时句改成现含 w11-*/w12-*。
- 现行依据 5 处改指（README 1、ACCEPTANCE 1、DELIVERY 3）；历史性引用只改路径（w10 三份计划 7 行）。
- 代码注释按主题改指：web/src 18 文件 34 行、api 3 行（延迟分位色→DESIGN.md §13；图标映射→§4；权限显隐→规范 7.10；看板→§11；数字格式→§12；分页→规范 15.4；表格→规范 6.2/6.4/7.7 + §10 等）。
- web/src/routes.ts 注释「页面类型『上手指引』」→「页面族『内容页』」，npm run routes:json 重新生成 ops/checks/routes.json。
- ops/checks/terminology_audit.mjs 的 CURRENT_DOCS：去 docs/DESIGN-AUDIT.md，加 AGENTS.md、DESIGN.md、docs/UI-DESIGN-SPEC.md。
- CONTRIBUTING.md 增界面一条。

证据（88 分支 + 合并后）：

- terminology --strict PASS；route-audit PASS；check-ui-foundation 在票 89 合并后 147/147；typecheck / lint / prettier PASS；ruff --no-cache PASS。
- 全仓搜 DESIGN-AUDIT 只剩四类：docs/archive/（归档件）、docs/plans/（历史交底）、.scratch/（tracker 与历史研究）、web/src 里票 89 改掉那一处（已由票 89 处理，现读 DESIGN.md），没有一行把旧路径当现行文件。

待裁定：

- docs/archive/README.md 里 7 行历史指向保留归档路径（按归档索引口径）。
- 交底 docs/plans/w12-ui-spec-landing.md 自身 13 行旧路径未改（历史文档，不再作为现行依据）。
