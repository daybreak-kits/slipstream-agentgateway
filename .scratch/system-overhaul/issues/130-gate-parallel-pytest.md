# 130: 全量门禁收到 15 分钟以内（后端测试并行）

**What to build:** `ops/verify.sh --full` 约 34 分钟，其中 `backend-pytest` 串行 24.5 分钟是绝对大头。目标 ≤15 分钟，不减少覆盖。

## 做法

- 后端测试默认 `-n 8`（pytest-xdist，机器 16 核；`PYTEST_WORKERS` 可调），全套约 7 分钟。xdist 写进 `api/pyproject.toml` 的 dev 依赖。
- 三条依赖独占仓库或实时调度的用例在并行档 deselect、由新门禁 `backend-pytest-serial` 串行补跑：契约生成物扫描、边界词表扫描（两者扫全仓，测试临时目录建在仓库内）、playground 首字节不阻塞事件循环（调度时序）。
- PostgreSQL 那一遍同样 `-n 8`。
- 响应式矩阵撤出 CI，只留本地 `--full`（CI 夜间任务另有 `nightly_browser_audit.mjs`）；差异登记进 `ops/checks/gate_list_consistency.mjs` 的 `KNOWN_DIFFERENCES`。
- `ops/README.md` 门禁表同步（命令、耗时、串行补跑说明）。ADR-061 记录决策。

## 验收

- [x] `cd api && .venv/Scripts/python.exe -m pytest -q -n 8 -p no:randomly` 约 6.7 分钟，除上述三条外零失败
- [x] 三条单独跑全过
- [x] `ops/verify.sh --full` 全绿且总时长 ≤15 分钟（本轮待复跑）

Status: resolved（2026-12-11）

## 回执（2026-12-11）

- 提交：`c24bc87 w14(gates): 后端测试并行跑，全量门禁收到 10 分钟（票 130）`。
- `ops/verify.sh --full` 实测 14:30:06 → 14:40:43 = **10 分 37 秒**，25 项 PASS，`backend-pytest-postgres` SKIP（本机无 `SLIPSTREAM_TEST_DATABASE_URL`，PG 全量另跑 rc=0）。分项：backend-pytest 306s、checks-responsive-matrix 258s、backend-real-gateway-contract 23s、frontend-build 9s，其余个位数。
- 并发假红两个根因已修：`api/tests/conftest.py` 的 `_hold_dir_lock` 重试建锁（兄弟 worker 的 sweep 会把「尚无锁文件的目录」当陈旧删掉，回归用例 `tests/unit/test_conftest_dir_lock.py::test_hold_dir_lock_recreates_a_dir_swept_before_locking`）；`test_contract_gen.py` 子进程 gen_ts 会读到别的 worker 的库，整模块串行补跑。
- 响应式矩阵撤出 CI：删 `ci.yml` 矩阵步骤，`ops/checks/gate_list_consistency.mjs` 登记差异（`responsive_matrix.mjs` 只在 `ops/verify.ps1`/`ops/verify.sh` 出现），门禁 1/1 passed。
