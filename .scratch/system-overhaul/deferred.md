# 遗留事项（2026-11-26 记录）

实施过程中暂停处理、等用户整体审核后再一起办的事。每条都写明为什么留着、恢复条件是什么。

## 1. 票 36：依赖锁文件（W1）

- **状态**：未实施，票仍是 `ready-for-agent`。
- **原因**：票 36 要求 `api/requirements.lock` 由 GitHub Actions 的 `freeze-deps` 任务产出（Linux Python 3.12 环境冻结，避免在 Windows 上冻出不兼容的锁文件），再取回提交。当前分支不 push、不能触发 Actions，本机也跑不了该 workflow。
- **用户裁定（2026-11-26）**：先不处理 GitHub Actions，记录下来，等整体审核后再一起处理。
- **恢复时要做的**：
  1. 票 39 已经把 `alembic` 加进 `api/pyproject.toml`，所以冻结必须在票 39 之后跑（现在正是），否则镜像里没有 alembic、启动迁移会失败。
  2. 触发 `.github/workflows/ci.yml` 的 `freeze-deps`（workflow_dispatch），取 artifact `requirements-lock-t36`。
  3. 把产物提交为 `api/requirements.lock`；改 Dockerfile 按锁文件安装（票 36 清单）。
  4. 顺带核对 CI 全绿（本机无法执行 GitHub Actions，W1 票 32 只做了结构校验）。

## 2. GitHub Actions 的真实运行

- 票 32 的 workflow 只做了 YAML 结构校验，没有在 GitHub 上真跑过（不能 push）。
- 同上，等审核后一起处理。

## 3. 环境相关的临时物（收尾时清理，不要现在动）

- worktree 都在 `C:/Users/microsoft/worksapce/webdev/w10-worktrees/`（t28…t47 等），全部票做完后按 skill 第 9 步清理。
- `C:/Users/microsoft/worksapce/webdev/w10-venv`（复制版 venv，worktree 的 api/.venv junction 指向它）与 `w10-eb/esbuild.exe`、`w10-build-test/` 都是本机绕开权限问题的临时件，收尾时一并确认。
- PostgreSQL 测试容器 `slw10-pgtest`（PostgreSQL 16.15，127.0.0.1:15432，postgres/slw10-pgtest）仍在运行，属于用户已授权的 W2 测试库；W7 的清理清单里要包含「删不删它」。
- 票 38 的 Docker 实测证据在 `.scratch/system-overhaul/evidence/t38-probe/`（已被 .gitignore 忽略），W7 清理时决定去留。

## 4. 已知偏离与加项（已在各票回执记录，收尾统一过目）

- 票 34：`--no-server-header` 只加在 Dockerfile/README/docs 的运行命令里；`api/src/l06_api/cors.py` 还有一份无引用的旧通配符实现未删。
- 票 35：`index.html` 压缩响应的 `Vary` 头出现两次 `Accept-Encoding`（FileResponse + GZipMiddleware 各一次，RFC 允许）。
- 票 39：`alembic/versions/0001_baseline.py` 与 `api/src/l06_api/field_filter.py` 的格式由 lead 补提交 `dcb923b`。
- 票 67（未做）：视觉第五问的「数值列等宽右对齐」是 spec 之外的加项，实施时要在回执明确。
## 5. 票 43 与票 49 的偏离（2026-11-26 记录）

- **票 43（真实网关归因修复）的三条边界**：
  1. 只在 ingest 时关联尝试链：OTLP 的 attempt 晚于 usage 抓取、且该事件已被计价时，它保持 unpriced（不猜、不兜底）；若要在迟到场景补价，需要在计价/重定价路径再关联一次。
  2. 协议名在适配层（api/src/l03_adapters/agentgateway/usage.py 的 _provider_fact）置空，真实 wire 值只留在 raw_json；任何按 provider 列读数据的旧代码都会看到空串。
  3. 没有 correlation_key 的历史行/演示行按票 40 口径保留 wire 里的 display provider，不再尝试解析接入点。
- **票 43 的环境限制**：从 junction 启动 agentgateway.exe 时子进程写不了 config.yaml 与 SQLite，必须用普通路径的二进制副本（本机 C:/Users/microsoft/worksapce/webdev/w10-ag/agentgateway.exe）并设 AG_BINARY。
- **票 49 的 PG 文档密码偏差**：README 与 docs 里 PG 测试库示例密码写成 slw10_test，实际容器口令是 slw10-pgtest（连错会 FATAL: password authentication failed for user "postgres"）。W7 文档对齐时修。
- **票 49 的 CI 局限**：本地 venv 没有 PyYAML，.github/workflows/ci.yml 只做了结构人工核对；真实解析以 GitHub 侧为准（与第 2 条一起等审核后处理）。
