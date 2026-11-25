# W10 实施 · 通用约定（每一份交底的前置读物）

- 状态：规划稿，2026-11-24。实施由用户另行安排 agent；本文件与 `w10-w0` 至 `w10-w7` 各份交底是全部依据。
- 总纲：[`w10-system-overhaul.md`](w10-system-overhaul.md)。决策原文：`docs/DECISIONS.md` 的 ADR-031 至 ADR-045。术语：`docs/GLOSSARY.md`。
- 读完本文件再读你那一波的交底。交底与代码不符时，以代码为准，并在回执里写明偏差；与决策记录冲突时不要自行改口径，停下来在回执里提问。

## 1. 这个项目是什么

驭流 Slipstream 是一个模型接口网关的管理后台，分两个部件：

- **用户平台**：后端 `api/`（Python，FastAPI，SQLAlchemy）加前端 `web/`（React，TypeScript，Vite）。管登录与权限、上游与模型配置、下发、用量与账本、报表。
- **基座网关**：真正收客户端请求并转发给上游的进程，是第三方的 agentgateway 1.7.0。用户平台把配置渲染成它的配置文件并下发。

说话与写文档一律用「用户平台」「基座网关」，不叫别的名字。其它术语按 `docs/GLOSSARY.md`，例如「词元」「连接密钥」「上游密钥」「公开模型」「上游模型」「成员」。

后端分七层，目录名带编号：`l01_core`（配置、加密、错误）、`l02_domain`（领域对象）、`l03_adapters`（适配层，`agentgateway/` 是基座网关的实现）、`l04_repo`（表结构与会话）、`l05_service`（业务）、`l06_api`（HTTP 接口）、`l07_jobs`（后台任务）。分层的规矩见 `ops/checks/import_lint.py`。

## 2. 红线（任何一波都不能碰）

1. **不读写 `api/.data_store/`。** 那是用户本机正在运行的实例的数据。
2. **不向 3700、3600、8000 端口发任何请求。** 那是用户的实例。需要起服务做验证时，用隔离端口（3800 到 3999 里挑没被占用的）和临时数据库。
3. **不读、不用 `ops/experiments/ag-lab/.env.e15`。** 那是真实上游凭据。
4. **Windows 上不安装任何东西。** 例外只有两项，用户已在 2026-11-25 同意：psycopg 已经在依赖清单里；alembic 现在还不在，W2 的第一步是把它加进 `api/pyproject.toml` 的运行时依赖，然后才装进 `api/.venv`。不 `npm install` 新依赖；移除依赖可以。
5. **不用 Docker。** 唯一例外是 W1 里实测遥测回流那一步，用户已在 2026-11-25 同意为这一步使用。
6. **不覆盖 `web/dist`。** 用户的实例正在从这个目录提供页面。验证构建时输出到临时目录：`cd web && npx vite build --outDir ../.scratch-w10-dist --emptyOutDir`，用完删掉。
7. **不 push。** 每个工作包在当前分支上本地提交。不合并到 main，由用户安排。
8. **不删分支、不摘 worktree、不删杂物目录、不移走文档。** 这四件事的清单要先经用户过目，只在 W7 做。
9. **不改 agentgateway 的源码，也不 fork 它。**
10. **只做自己那一波的范围。** 发现范围外的问题写进回执，不顺手改。
11. **删除类的逻辑只认自己建的对象。** 清理临时文件、临时库、临时容器时，只按自己写下的唯一前缀或标记删，绝不按模糊匹配批删。
12. **任何偏离交底的地方都要在回执里说明**，包括换了做法、少做了、多做了。

## 3. 环境

- 后端解释器：`api/.venv/Scripts/python.exe`（Windows）。一律用这个解释器，不用系统 Python。
- 前端：`web/` 下已有 `node_modules`，直接用 `npm run …` 或 `npx …`。
- 本机钉住的基座网关二进制：`ops/experiments/ag-lab/bin-e14/agentgateway.exe`（1.7.0）。只用于 `--validate-only` 和隔离端口的实验，端口用 3800 到 3999，三个管理监听设成 `off` 或回环地址上的高位端口。
- PostgreSQL：`api/.venv` 里现在没有 psycopg（它在依赖清单里），也没有 alembic（W2 的第一步把它加进依赖清单）。这两样用户已同意装进 `api/.venv`，是红线 4 的例外，别的仍然不装。需要 PostgreSQL 的测试由用户提供测试库地址（环境变量 `SLIPSTREAM_TEST_DATABASE_URL`），拿不到就在回执里说明，不要自己装数据库服务或起容器。

## 4. 开工前与交工时都要跑的检查

开工前先跑一遍，把结果记下来当基线；交工时再跑一遍对比。

后端，在 `api/` 目录下：

```
.venv/Scripts/python.exe -m ruff check src tests scripts
.venv/Scripts/python.exe -m pytest
```

前端，在 `web/` 目录下：

```
npm run typecheck
npm run lint
npm test
```

仓库根目录下：

```
python api/.venv/Scripts/python.exe ops/contract/gen_ts.py --check
node ops/checks/route-audit.mjs
node ops/checks/terminology_audit.mjs
python api/.venv/Scripts/python.exe ops/checks/import_lint.py
```

W1 做完之后，上面这些收进一条命令：`ops/verify.sh`（Linux、macOS）或 `ops/verify.ps1`（Windows），加 `--full` 再跑有条件才跑的几样。W1 之后的波次直接用它。

关于格式的规矩：

- W0 做完之前，不要跑 `ruff format` 和 `prettier --write`，它们会把几百个文件整体重排。只跑 `ruff check`。
- W0 做完之后，自己改过的文件要跑格式化：`ruff format <改过的文件>`、`npx prettier --write <改过的文件>`。

## 5. 已知的门禁现状

开工时的基线里有几处是红的，都排在 W1 修。你那一波如果不是 W1，这几处保持原样，不算你弄坏的：

- `ops/checks/dashboard_date_guard.mjs` 有一项断言过期（8/9）。
- `ops/checks/terminology_audit.mjs --strict` 因为一个测试文件里的查询示例而失败；不带 `--strict` 是通过的（error 0、warn 1）。
- `ops/checks/routes.json` 落后于代码，`route-audit.mjs` 只给警告。
- `ops/checks/edge_fx_scope.py` 已经跑不起来，它是放错了地方的一次性脚本。
- `mypy` 有 136 条存量错误，现在不在门禁里。

## 6. 各波的顺序

W0 清场 → W1 自动化与安全基线 → W2 表结构与数据层 → W3 接口契约 → W4 保存、生效与运行态 → W5 首装、界面重排与反馈规范 → W6 性能 → W7 收尾。

后一波依赖前一波的结果，不要跳着做。每一波内部的并行度写在那一波的交底里。同一时间最多 3 个工位，不同工位不要改同一个文件。

## 7. 七处对齐（用户已同意）

下面七处是按用户的方向定下的做法，用户已于 2026-11-25 过目并同意，照此执行。

1. 表结构里有四处并入：上游密钥并入上游行、探测记录只留最近一次、汇率并入设置行、models.dev 快照改存文件（ADR-033）。
2. 待补价：补上价格后自动补算，价格设为 0 才是免费（ADR-039 第 6 条）。
3. 停用线：余额降到 0.01（含）就停用连接密钥（ADR-040 第 3 条）。
4. 报表与看板的结果缓存到下一次回流为止（ADR-042 第 5 项）。
5. CI 在 main 有新提交时才跑，合入之前靠本地 `verify` 把关，不设分支保护（ADR-043）。
6. 通知中心：冲突不进通知中心；基座网关离线同一段时间内只记一条（ADR-044 第 2 项）。
7. 日志查询里的 `stream:` 筛选移除。

## 8. 提交与回执

- 一个工作包至少一个提交，提交信息用中文，开头写明波次与工作包，例如 `w10(W1-a): 修三处红门禁`。
- 提交前 `git status` 看一眼，不要把临时文件、构建产物、证据文件提交进去。
- 交工时写一份回执，放在回执消息里，包含四部分：
  1. 做了什么：逐条对应交底里的工作项。
  2. 验证：跑过的命令与结果，贴关键输出；开工基线与交工结果的差别。
  3. 偏离：与交底不一致的地方、没做的、范围外发现的问题。
  4. 待确认：需要用户或评审决定的事。
- 回执里不要写「应该可以」「大概率没问题」。没验证的就写没验证。

## 9. 实施票（2026-11-25 起）

- 实施票在本机的 `.scratch/system-overhaul/issues/`，编号 28 至 77，每张写明做成什么、被谁挡、开工条件、对应的交底章节与验收条目。01 至 27 是已经销完的决策票，不用管。
- 开工前先读分给你的那张票，再按票里点名的交底章节去读交底。票是一张工单，做法与文件归属在交底里。
- 票与交底不一致时以交底为准，并在回执里写明；两者都与代码不符时以代码为准。
- 需求与验收口径的全文在同目录的 `spec.md`。
