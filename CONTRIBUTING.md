# 贡献指南

本文写给要改这个仓库的人：怎么准备环境、提交前跑什么、分支与提交怎么写。项目结构与行为约定见 [README](README.md)，门禁逐项说明见 [ops/README](ops/README.md)。

## 开始之前

- 仓库分四块：`api`（FastAPI 后端，分层 l01 至 l07）、`web`（React + Vite 前端）、`ops`（开发期门禁与证据，不是运行时模块）、`docs`（现行文档与决策记录）。
- 红线：不要读写 `api/.data_store/` 里的真实库；不要占 `3700`/`3600`/`8000` 端口跑常驻服务；不要覆盖 `web/dist`（构建输出到仓库内 `.scratch/tmp` 临时目录）；不要把 `.env`、日志、截图、证据文件提交进来；不要改 agentgateway 源码。
- 文档口径：术语按 [docs/GLOSSARY.md](docs/GLOSSARY.md)，架构裁定按 [docs/DECISIONS.md](docs/DECISIONS.md)，系统与基座网关的边界按 [docs/SYSTEM-BOUNDARY.md](docs/SYSTEM-BOUNDARY.md)。

## 准备环境

- Python 3.11 及以上（CI 用 3.12），Node 22。
- 可选：agentgateway 1.8.0 二进制，跑真实网关相关测试时需要，路径用 `AG_BINARY` 指定。

后端：

```bash
cd api
python -m venv .venv
.venv/Scripts/python.exe -m pip install -e . pytest pytest-asyncio ruff mypy   # Windows
# .venv/bin/python -m pip install -e . pytest pytest-asyncio ruff mypy        # Linux/macOS
```

前端与本地配置：

```bash
cd web && npm ci
cp .env.example .env    # Windows PowerShell: Copy-Item .env.example .env
```

## 提交前必跑的门禁

本地一条命令：类 Unix 用 `bash ops/verify.sh`，Windows 用 `powershell -File ops/verify.ps1`，两者行为一致。

```bash
bash ops/verify.sh --fast    # 提交前快速档（约 30 秒）
bash ops/verify.sh           # 默认全量（约 5.5 分钟；非 --fast 后台并行）
bash ops/verify.sh --full    # 追加 PostgreSQL、二进制测试、响应式矩阵与 UI 布局回归（有条件才跑）
bash ops/verify.sh --perf    # 追加性能基准；加 --report-only 只出报告
```

- 首错即停（并行调度）：默认模式后台并行跑后端 pytest 串与构建后的响应式矩阵、其余前台串行；哪道门禁红就立刻停并中止后台任务，修好重跑；不要用 `# noqa`、放宽阈值或删断言糊过去。
- 单跑某道门禁的命令、耗时与常见修法见 [ops/README](ops/README.md) 的「门禁清单」。
- 只改文档也要跑 `node ops/checks/terminology_audit.mjs --strict`；改路由要重跑 `cd web && npm run routes:json`（重新生成 `web/scripts/routes.json`）。

### Windows 与 Linux 的差异

| 事项 | Windows | Linux / macOS |
|---|---|---|
| 解释器 | `api/.venv/Scripts/python.exe` | `api/.venv/bin/python` |
| 门禁入口 | `powershell -File ops/verify.ps1` | `bash ops/verify.sh` |
| 脚本编码 | `verify.ps1` 必须保存为 UTF-8 with BOM + CRLF（PowerShell 5.1 依赖），编辑器改完确认 BOM 还在 | 无此要求 |
| 基座网关二进制 | `AG_BINARY` 指向 `.exe` | 指向无后缀的二进制 |
| 路径写法 | 文档命令里的路径用正斜杠也能跑；`sqlite:///C:/tmp/x.db` 这类 URL 注意盘符 | 常规 POSIX 路径 |
| 与 CI 的差别 | CI 在 Linux 上跑，行为以 `ops/verify.sh` 为准 | 与 CI 一致 |

## 分支与提交

- 长期分支只有 `main`。工作分支从 `main` 切出，命名沿用 `w10-impl-t<票号>`；完成后合并回 `main`。
- 仓库不设分支保护；合入前的关口是本地 `ops/verify`，CI 在 `main` 有新提交时和每晚运行（ADR-043）。
- 提交信息用中文，格式 `w10(Wx-yy): 说明`：`x` 是波次，`yy` 是工作包或票号。例如：

```text
w10(W7-jia): 补齐贡献指南与安全说明
w10(W7-jia): 接口契约正文对齐 /api/v1
```

- 一个工作包至少一个提交，按可独立审阅的粒度拆小；提交前 `git status` 看一眼，别把临时文件、构建产物、证据文件带进去。
- 不 force push 共享分支；不自行启用提交钩子（要用的人按 [ops/README](ops/README.md) 里的说明自己开）。

## 改动约定

- 后端分层：依赖只能指向编号更小的层，系统层只经适配器 SPI 接触基座网关（`ops/checks/import_lint.py` 强制）。
- 接口：管理接口一律在 `/api/v1/` 下；改接口后跑 `python ops/contract/gen_ts.py`，同步 `web/src/generated/contract.ts` 与 [docs/api-contract.md](docs/api-contract.md) 的生成段，`--check` 会拦手改。
- 路由与页面：改 `web/src/routes.ts` 后跑 `cd web && npm run routes:json` 重新生成 `web/scripts/routes.json`。
- 界面：改界面之前先读根目录 `DESIGN.md` 与 `docs/UI-DESIGN-SPEC.md`；红线在根目录 `AGENTS.md`；修了界面缺陷要归到条款，并留下一条会失败的检查。
- 决策：影响架构、协议、数据模型的选择写一条 ADR 追加到 [docs/DECISIONS.md](docs/DECISIONS.md)，不改历史原文，只加状态或注记。
- 测试：修 bug 先写能复现的失败用例，再让它转绿。测试与门禁落点按类型固定：
  - 后端测试放 `api/tests/`。
  - 前端单测与源码契约跟实现同目录 `web/src/**/*.test.ts`（Vitest node 环境即按此收集；现有 133 个文件，不集中到 `web/tests`）。
  - 前端构建/生成脚本、纯前端静态契约门禁与脚本自测放 `web/scripts/`（`check-*.mjs` 是门禁脚本，`*.test.mjs` 是脚本自测；如 `check-ui-foundation.mjs`、`route-audit.mjs`、`list_contract_gate.mjs`）。
  - 跨端/仓库级门禁、隔离站点库与浏览器验收放 `ops/checks/`（需要 Python/`api/.venv`、构建产物、浏览器或真实 AG）；`ops` 不是测试目录；`web/tests` 不设为门禁脚本目录（`gate_list_consistency.mjs` 会把 `tests/` 路径当测试跳过）。

## PR 与评审

- PR 描述写三件事：做了什么与为什么、跑了哪些验证命令及结果、偏离与未做的部分。没验证的不要写「应该没问题」。
- 一个 PR 只做一件事，不夹带无关文件；大改动拆成几个可独立回滚的提交。
- 评审看 diff 与门禁结果；合入前把目标分支合并进来并重跑 `--fast`，CI 红先修再合。
- 安全问题不要开公开 issue，按 [SECURITY.md](SECURITY.md) 的渠道报告。

## 文档

- 现行文档清单在 [README](README.md)「文档」一节；新增或删除文档时同步那一张表。
- 现行文档里不要用 `控制面` / `数据面` 这两个旧称（术语门禁会拦），统一用「用户平台」「基座网关」。
- 改完文档跑一遍 `node ops/checks/terminology_audit.mjs --strict`，表格与链接别断。
