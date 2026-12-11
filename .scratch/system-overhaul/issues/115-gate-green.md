# 115: 门禁修回全过

**What to build:** 审计时全量门禁有三处红，都修掉，并且全量门禁以全量模式从头跑到尾全部通过。三处是：两个测试文件没格式化；通用规范 1711 行两处数字区间用了 en dash，改成「至」；基座网关契约测试里过期的那个词改成实现实际使用的词（其余测试和所有读取方都按这个词判断，是测试过期，不是实现有问题）。三处都是最小改动，不牵连别的文件。

需求口径见 `.scratch/system-overhaul/spec-w13-rectify-2026-12-09.md` 第 1 块，背景见同目录 `w13-implementation-audit-2026-12-09.md` 第四节「阻塞」，决策见 `docs/DECISIONS.md` 的 ADR-053（含 2026-12-09 的三条裁定）。回执按规格 Further Notes 的七项写。

**Blocked by:** 无

**Status:** resolved

- [x] `backend-ruff-format` 通过
- [x] `repo-terminology` 通过
- [x] 真实基座网关契约测试通过
- [x] 全量门禁以全量模式从头跑到尾并全部通过，结果记在下面的回执里

## 回执（2026-12-09，主会话代记）

开发 agent 没有走票，直接在提交 `2663819` 里做了这三处；主会话逐处核对后记在这里。

2. 做了什么（按提交列）：`2663819`（w13(chore): 审计机械修项）里属于本票的三处。两个报表测试文件按格式化工具的输出改好；`docs/UI-DESIGN-SPEC.md` 第 1711 行两处区间改成「至」；`api/tests/real_gateway/test_gateway_contract.py` 第 629 行的期望值从 `ok` 改成 `success`。
3. 验证了什么（命令与结果）：
   - 12:54 起在 `2663819` 上跑 `ops/verify.ps1 --full`：前 20 项全部通过，其中格式化与术语两项是审计时红着的。日志在 `evidence/w13r/verify-full-2663819.log`。
   - 真实基座网关契约测试单独跑一遍（`tests/real_gateway`），退出码 0。日志在 `evidence/w13r/real-gateway-contract.txt`。
   - 后端测试那一项没有干净的结果：7 项失败、8 项报错，报的都是临时目录与目录锁（`unable to open database file`、锁文件不存在），是主会话的门禁和开发 agent 的测试同时跑撞出来的。单独重跑其中三个文件（`test_contract_gen`、`test_render_v2`、`test_usage_ingest_queries`），把临时目录指到别处和用默认的各跑一遍，退出码都是 0。
7. 没验证的：全量门禁整轮跑通。开发 agent 正在同一个工作区里做 116 至 121，等它做完、工作区干净以后在最后的提交上跑一遍全量模式，结果补记在这里，再把第四项勾上。

补记（13:30）：开发 agent 的提交 `749f900` 又带进来一处红。`DESIGN.md` 第 153 行（看板那一行）多了两个 em dash，`node ops/checks/terminology_audit.mjs --strict` 报 2 处违规，`2663819` 时这份文件里一个都没有。改成冒号即可；修掉以前，全量门禁在这一项上过不去。

## 回执二（2026-12-10 03:47，主会话）

一、这一票让维护者做完哪件事：全量模式（`ops/verify.sh --full`）从头跑到尾全部通过，不在跑中途或收尾翻红。

二、做了什么（按提交列）：
- `2663819`（2026-12-09）：票面点名的三处红（两个测试文件格式化、规范 en dash 改「至」、契约测试过期断言 `ok`→`success`），回执一已记。
- `0dc203d`（2026-12-10）：两轴评审在准备最终全量跑时复核出的两处真红——黄金样本 `api/tests/contract/fixtures/ag_1_7_full_config.yaml:154` 仍是 `predicate`（重生成，diff 仅 1 行）、`api/tests/integration/test_api.py:84` 仍断言 `["predicate"]`（改 `condition`）；同一提交修掉 `backend-real-gateway-contract` 的环境红：`ops/verify.sh` 把自动找到的钉住二进制以 `/c/...` 传给 Windows 的 python，`Path.is_file()` 永远为假，现在交出去前用 `cygpath -w` 转成 `C:/...`（新函数 `to_win_path`，`AG_BINARY` 显式设置时同样转换）。

三、验证了什么（命令与结果，全量模式）：
- `TEMP/TMP=`.scratch/tmp` bash ops/verify.sh --full`，树 = `0dc203d`：**24 项 PASS，0 FAIL，1 项条件跳过**（`backend-pytest-postgres`：`SLIPSTREAM_TEST_DATABASE_URL` 未设置），总耗时约 17 分钟；单项耗时见门禁结果表（backend-pytest 938s、backend-real-gateway-contract 26s、frontend-test 11s）。
- `backend-pytest`：1746 passed / 12 skipped；`backend-real-gateway-contract`：19 passed（`tests/real_gateway` 单独跑同样 19 passed）。
- 过程里的两次失败与定性：02:0x 在 `678b517`（评审修复前）跑 `--full`，backend-pytest 9 failed / 6 errors——其中 7 项是主会话与两个只读评审子代理同时跑 pytest 撞同一临时目录（单独重跑全过），真失败只有上述两处 `predicate`；03:04 在修复后树上跑，backend-pytest 已绿，但 real-gateway 19 errors（`AG_BINARY` 指向 `/c/...` 找不到文件），即上面第三条的路径根因，修后 26s PASS。

四、截图路径：无（命令级门禁，结果在上面与 `ops/verify.sh` 的门禁结果表）。

五、负向自证：同一棵树、修复前 real-gateway 19 errors（日志留档 `.scratch/tmp/slipstream-verify.a4bfk8/logs/backend-real-gateway-contract.log`），加 `cygpath` 转换后 19 passed——一红一绿对应同一处改动；黄金样本改动是单行 diff，`git diff -U0` 只含 `predicate`→`condition`。

六、与规格不同/待定：规格第 1 块写「26 项」，当前脚本的 PLAN 是 24 项 + 1 条件跳过，差额是 W13–W14 门禁清单调整（`verify.ps1` 并入 `verify.sh`、新增 authz/endpoint-inventory 等），不是漏跑；`backend-real-gateway-contract` 依赖磁盘上被换过的 1.8.0 二进制（sha256 `77a6d6e8…`，与登记文件不符），ADR-058 已记。

七、没验证的：`backend-pytest-postgres`（需要 `SLIPSTREAM_TEST_DATABASE_URL`，本机未配置，一直是条件跳过）。

## 补记（2026-12-11，票 127/128 之后）

- `TEMP`/`TMP` 指向 `.scratch/tmp` 跑 `bash ops/verify.sh --full`，树 = `055a80e`：**25 项全 PASS、1 项条件跳过**（`backend-pytest-postgres`，该遍未设 `SLIPSTREAM_TEST_DATABASE_URL`），总耗时约 34 分钟；日志 `.scratch/verify-full-2026-12-11d.log`。新增项 `checks-responsive-matrix`（291s，八档视口 96 条全 PASS）。
- 上一轮「没验证的」第 7 条（`backend-pytest-postgres` 一直条件跳过）已补：在 `slw10-pgtest` 上带测试库跑全量后端测试 **rc=0、0 失败**（日志 `.scratch/pg-full-2026-12-11.log`），唯一失败的 `test_log_provider_is_absent_without_upstreams_read` 已按票 128 修掉。
- 期间两处门禁红都是门禁自身报出的真问题（契约文档破折号、矩阵只在 shell 版登记），已修，不是产品回归。
