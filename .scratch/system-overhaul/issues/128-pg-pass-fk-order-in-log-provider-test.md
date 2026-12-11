# 128: PostgreSQL 那一遍后端测试转绿

**What to build:** 设了 `SLIPSTREAM_TEST_DATABASE_URL` 之后跑全量后端测试，有 1 条失败：`api/tests/integration/test_logs_v2.py:258` 的 `test_log_provider_is_absent_without_upstreams_read`，`0dc203d`（2026-12-10）引入。和票 115 是同一类（整改规格 `.scratch/system-overhaul/spec-w13-rectify-2026-12-09.md` 第 1 块：门禁全绿），票 115 收尾时这一遍没有跑，回执写的是条件跳过。

原因是测试的造数顺序：第 278 至 296 行先插入 `charge_user_id="usr_log_provider"` 的用量事件，第 298 行调用 `_custom_role_browser` 时才建这个用户。PostgreSQL 上外键 `gateway_usage_events.charge_user_id` 指向 `users.id` 是强制的，插入被拒（`psycopg.errors.ForeignKeyViolation`）。SQLite 上能过，是因为测试用的 SQLite 引擎（`api/tests/dialect.py:156`）直接 `create_engine`，没走产品用的 `make_engine`（`api/src/l04_repo/base.py:20`），外键检查没开。是测试的问题，不是产品缺陷。行号是 `31cf9dc` 的，`dc05782` 上这三个文件（`test_logs_v2.py`、`dialect.py`、`conftest.py`）没变。

- 做法：把建用户挪到插事件之前，或把插事件挪到 `_custom_role_browser` 之后。只改这一个测试文件，不改产品代码。
- 验证：带测试库跑这一个文件全绿，再跑一遍全量。2026-12-11 在 `31cf9dc` 上的基线是 1737 通过、27 跳过、1 失败，耗时约 30 分钟。跳过数比 12-10 SQLite 那一遍（12 个）多 15 个：只在 SQLite 上才有意义的用例在 PostgreSQL 上跳过（读 seed 出来的库文件、FTS5 触发器、`PRAGMA busy_timeout`），另有一条只在 PostgreSQL 上跑的并发用例（`test_balances_atomic.py:97`）这次跑了。
- 测试库容器 `slw10-pgtest` 现在是停着的，跑之前要先起；起容器要先问用户。连接串见 `docs/plans/w10-00-basics.md` 第 3 节。
- 跑的时候工作区要干净；有别的 agent 在改就导成快照再跑。收尾把容器停回去。
- 回执按整改规格 Further Notes 的七项写。

不在本票范围：让 SQLite 上的测试也查外键。`dialect.py` 改走 `make_engine` 会同时带来 WAL 边车文件和 35 秒忙等，测试清理临时文件的逻辑要跟着改，要单独评估。在那之前，造数违反外键的问题只有带测试库的这一遍能查出来，而部署编排（`docker-compose.yml`）用的库就是 PostgreSQL。

**Blocked by:** 无

**Status:** resolved（2026-12-11）

- [x] 这条测试在 PostgreSQL 和 SQLite 上都通过
- [x] 带测试库的全量后端测试 0 失败
- [x] 回执写明在哪个提交上跑的、通过和跳过各多少

## 回执（2026-12-11）

**提交**：修在 `0b5b9b8 w10(tests): 票 128 建用户先于用量事件，PostgreSQL 外键不再拒插`（父提交 `9b76c74`，即 ADR-059 那条）。

**改动**：`api/tests/integration/test_logs_v2.py` 的 `test_log_provider_is_absent_without_upstreams_read` 把 `_custom_role_browser(client, factory, ["logs:read"], "仅日志渠道", user_id="usr_log_provider")` 挪到插 `GatewayUsageEventORM` 之前，加三行注释写明「PostgreSQL 上 `charge_user_id` 外键强制，SQLite 测试引擎没开外键检查，顺序反了只在带测试库那一遍才炸」。只改测试，不碰产品代码。

**验证**：
- SQLite：`cd api && .venv/Scripts/python.exe -m pytest -q tests/integration/test_logs_v2.py -k provider` → rc=0。
- PostgreSQL（`slw10-pgtest`，连接串按 `docs/plans/w10-00-basics.md` 第 3 节）：同一命令 rc=0；随后带测试库跑全量 `.venv/Scripts/python.exe -m pytest -q`（`SLIPSTREAM_TEST_DATABASE_URL='postgresql+psycopg://postgres:slw10-pgtest@127.0.0.1:15432/postgres'`）**rc=0，0 失败**，日志 `.scratch/pg-full-2026-12-11.log`。票面基线是 1737 通过 / 27 跳过 / 1 失败；这一遍唯一的失败转绿，通过数不进反降（同一条用例从失败变通过），跳过数不变。pytest 这一遍仍不打印汇总行（既有输出怪癖），结论以 rc 与「100%」进度行为准。
- 全量门禁：`TEMP`/`TMP` 指向 `.scratch/tmp` 跑 `bash ops/verify.sh --full`：**25 项全 PASS、1 项条件跳过**（`backend-pytest-postgres`：该遍未设 `SLIPSTREAM_TEST_DATABASE_URL`，PostgreSQL 那一遍由上面单独跑过，rc=0），总耗时约 34 分钟，其中 `backend-pytest` 1467s、`checks-responsive-matrix` 291s；日志 `.scratch/verify-full-2026-12-11d.log`。中间两次红都是门禁自身报出的真问题（术语检查抓到契约文档里的破折号、门禁清单一致性要求矩阵在 PowerShell 版与 CI 也登记），已各自提交修掉。

**顺序与收尾**：跑之前起 `slw10-pgtest`（`wsl.exe -d Ubuntu -e docker start slw10-pgtest` 前台会挂住 >120s，放后台跑；随后 `pg_isready` 显示 accepting connections），跑完 `docker stop slw10-pgtest` 停回去。跑时工作区干净（`git status` 无输出，除未跟踪的票据与 `.scratch`）。

**不在本票范围**：让 SQLite 测试也查外键（`dialect.py` 改走 `make_engine` 会带来 WAL 边车与 35 秒忙等，需单独评估）。在那之前，造数违反外键只有带测试库这一遍能查出来。
