# 09 · 工程结构、仓库卫生与文档一致性审计

Type: research
Status: resolved
Blocked by: 无

## Question

代码库结构、模块边界、命名、死代码、依赖、仓库卫生与文档的一致性有哪些不整齐？目标形态应该是什么样，清理的先后顺序怎么排？

## Answer

研究报告：[`../research/09-structure-docs.md`](../research/09-structure-docs.md)，28 条发现（P0 0、P1 5、P2 18、P3 3），含 30 行文档漂移表、门禁脚本表与「目标形态」。证据在 `evidence/09-structure-docs/`。

- 三个门禁在 HEAD 上是红的，而交付文档记成绿：`dashboard_date_guard.mjs` 8/9（W9 改了时间窗文案，断言没跟）、`edge_fx_scope.py` 导入已删除的类直接报错、`terminology_audit --strict` 退出码 1。浏览器类门禁还有 11 个没复核，很可能也有腐坏。
- 16 个门禁脚本没有清单、没有 CI；`routes.json` 是「路由唯一清单来源」却落后于 `routes.ts`，门禁只警告不失败。
- 类型与格式检查在门外：mypy 136 个错误、ruff format 129 个文件待改、prettier 228 个文件不合规，两套格式化器配了从未跑过。
- 后端 6 个文件超 700 行且各混 5 至 9 种职责；前端有 1 个零引用文件、4 个零引用运行时依赖、两套图表库、两套成员编排界面。
- 文档漂移集中在现行文档：README 仍写厂商与「封禁」，DELIVERY 留着 `__PYTEST__` 占位符并复写了过期的基线数字，5 条奠基 ADR 状态仍是「建议 · 待评审」，被推翻的 ADR 没有取代标注。
- 仓库卫生：12 个杂物目录里 6 个未被忽略；`.gitignore` 约 85% 是模板样板；11.4 MB 的实验日志入了库；44 条票分支与 4 个仓库外 worktree 未清理；没有 tag。

Lead 亲验（2026-11-23）：复跑三个红门禁，退出码均为 1；mypy、ruff format、prettier 的数字与报告一致；`routes.json` 停在 0d96c84，其后 `routes.ts` 有提交；零引用文件与 4 个零引用依赖逐一核对属实；`git diff --quiet` 确认已跟踪文件无改动。

披露：子智能体取证时误跑了一次会重写 `routes.json` 的脚本，随即还原并校验了哈希，Lead 已确认工作树干净。

下游：「CI 与门禁自动化」票（先修红门禁再上 CI）；新增「整齐批次：范围、打包与顺序」票承接报告里的 9 个待裁决项。

## 范围与方法

对应「整齐」目标：代码、表结构（由 06 票覆盖，本票不重复）、界面布局（由 02 票覆盖，本票不重复）、文档四方面的秩序。只读审计，不改代码、不删文件。**不要跑全量 pytest**（由 08 票统一跑），需要测试数量时用 `pytest --collect-only -q`。

**后端结构**

- 各层规模（文件数与行数）；职责混杂的大文件（`aggregates.py`、`upstream_ops.py`、`availability.py`、`routers_models.py`、`schemas.py` 等）各自承担了几种职责。
- 重复实现（例如 `l05_service/status_notice.py` 与 `l07_jobs/status_notice.py`，`l03_adapters/mock.py` 与 `fake.py`）；历史命名残留（`admin_*`、`probe` 等）；分层铁律的遵守情况（运行 `python ops/checks/import_lint.py` 并记录）。
- 死代码：零引用的模块、函数、类、端点；TODO、FIXME、HACK 清单；被注释掉的代码；类型注解覆盖（跑 `mypy` 并记录错误数，它目前不在门禁里）。

**前端结构**

- `pages` 与 `components` 的组织方式；近似或重复的组件（两套时间选择器、指标卡、标签栏）；零引用的 `components/ui` 原语；手写 wire 类型；`lib` 下文件的归类是否清楚。
- 疑似无用的依赖（逐个核对 `package.json` 里的依赖有没有被 import）；超过 500 行的文件；`console.*` 与注释掉的代码；`index.css` 的组织。

**仓库卫生**

- 仓库根与 `api/` 下的杂物目录与文件（例如 `%SystemDrive%/`、`tmpdvbcyxyp/`、`api/ag-cfg-*`、`api/relay-cfg-*`、`api/pytest-tmp-*`、`api/.scratch/`、`api/pytest_w6main_compare.log`），哪些被 git 忽略、哪些会被误提交，各自是谁留下的。
- `.gitignore` 有 8000 字节、350 多行：过期与重复的规则；`.dockerignore` 是否够用；`git ls-files` 里有没有不该入库的日志、数据库、截图、大文件；仓库历史里的大对象（`git count-objects -vH`）。
- `.env.example` 与实际配置项的对照。

**文档一致性**

逐份核对现行文档与代码的出入，至少覆盖：

- `README.md`：「设计要点」仍写「Vendor（厂商）→ Upstream」而 W7 已删厂商域；测试基线数字；ADR 范围；文档表是否齐全。
- `docs/DELIVERY.md`：§10.4 的 `__PYTEST__` 占位符；多处「未 push」的陈述已过时；§5 范围外的陈旧条目。
- `docs/PLAN.md`、`docs/FRONTEND-PLAN.md`、`docs/AUDIT-WEB.md`、`docs/FEATURE-PARITY.md`、`docs/ACCEPTANCE.md`、`docs/api-contract.md`、`docs/CHANGELOG-*.md`：哪些是现行规范，哪些已是历史记录。
- `docs/DECISIONS.md`：多条奠基 ADR 的状态仍是「建议 · 待评审」；被后续 ADR 取代的条目有没有醒目标注。
- `docs/GLOSSARY.md` 与代码、界面用词的出入。
- `docs/plans/` 下 20 份计划与 `docs/research/phase2/` 的旧系统调研：归档还是保留。
- 缺什么文档：贡献指南、安全策略（README 里有 `TODO(human)`）、顶层变更日志、给新人的架构导览、排障手册。

**流程与工具**

- 没有 CI：把现有门禁脚本逐个列为一张表（脚本、检查什么、是否仍能跑、耗时、该进 CI 的哪一步）。能跑的静态门禁各跑一次并记录退出码：`bash ops/checks/verify_web.sh`、`node ops/checks/route-audit.mjs`、`node ops/checks/terminology_audit.mjs`、`node web/scripts/check-ui-foundation.mjs`、`node web/scripts/check-semantic-dirty.mjs`、`node web/scripts/check-bundle.mjs`、`node web/scripts/check-flow-mock.mjs`、`node ops/checks/dashboard_date_guard.mjs`、`python ops/checks/edge_fx_scope.py`、`python ops/contract/gen_ts.py --check`。浏览器类门禁只列不跑。
- ruff、ESLint、TypeScript、prettier 配置的严格度与缺口。
- git：40 多条本地 `w5` 至 `w9` 分支与仓库外的 3 个 worktree；远端只有 `main` 与 `w8/docker-deploy`；有没有 tag 与版本号策略。

## 产出

`research/09-structure-docs.md`，按研究约定 §3 的结构。「专项测量」里给层规模表、大文件表、重复与死代码表、杂物清单（路径、来源、处理建议）、文档漂移表（文件、位置、现状、应为）、门禁脚本表、分支与 worktree 清单。另给一节「目标形态」：建议的目录与文档体系，以及分三步的清理顺序。

## 2026-11-25 第三轮核对补记

- 上面写的「ruff format 129 个文件待改」是 2026-11-23 的数；2026-11-25 复核是 135 个（`ruff format --check src tests scripts`，共 230 个文件）。实施票与规格按 135 写，以实测为准。
