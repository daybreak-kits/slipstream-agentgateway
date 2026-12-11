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
- [ ] `ops/verify.sh --full` 全绿且总时长 ≤15 分钟（本轮待复跑）

Status: in progress
