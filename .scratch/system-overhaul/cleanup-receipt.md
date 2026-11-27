# 票 77 清理回执（2026-11-27）

用户 2026-11-27 逐项点头：删 102 条本地分支、摘除 53 个 worktree、删缓存与 .logs 与 ag-lab 四个 tmp（保留 api/.data_store）、PG 容器 slw10-pgtest 留着。

## 结果

- 本地分支：104 → **2**（main、w10/system-overhaul）。删除 102 条，逐条按完整名字 `git branch -D`，无通配。
- worktree：54 → **1**（主工作区）。摘除 53 个；摘前先 `git worktree remove --force`，残留目录只含 junction/symlink 时先 `find -type l -delete` 再删空目录，未跟随链接；主仓 `web/node_modules`（204 项）与 `web/dist`、`api/.venv` 均完好。
- 杂物目录（按完整名字删）：`.playwright-mcp`、`.pytest_cache`、`.ruff_cache`、`api/.pytest_cache`、`api/.ruff_cache`、`api/.mypy_cache`、`api/.scratch`、`ops/checks/.logs`、`ops/experiments/ag-lab/.e17-tmp`、`.e18-tmp`、`.e19-tmp`、`.e20-tmp`。保留 `api/.data_store`（数据目录，红线不动）。
- PostgreSQL：`slw10-pgtest` 未删，清理前后均为 Up（43 小时），无快照动作。
- 远端分支：未动；由用户自行删除。

## 门禁

mypy ratchet 0/0、terminology --strict PASS、endpoint_inventory PASS、gen_ts --check 0。`git status` 干净。

## 已知残留

- `note.txt`（仓库根未忽略文件）未在点头清单内，保留。
- 仓库外 `C:/Users/microsoft/worksapce/webdev/w10-worktrees/` 下还有 agent 临时文件（`.scratch-t64-pytest*.log`、`t39b-*`），不在票面「仓库根与后端目录」范围，保留。
