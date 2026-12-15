# 181: 仓库残留清理与防回流

**What to build:** 仓库根目录躺着 27 个 slipstream-contract-*.sqlite（契约测试在当前目录建库留下的，已被忽略规则覆盖但仍是工作区垃圾）；wtest/ 里只有一个 2 字节的占位文件；.dsh/ 与 .codegraph/ 既没被跟踪也没被忽略，但它们不是垃圾——前者是本项目的命令审查规则文件，后者是约 69MB 的代码索引。本票清掉真正的垃圾，并把不该跟踪的目录登记进忽略规则。

- 删除根目录的 slipstream-contract-*.sqlite 与同名的 journal 文件
- 删除 wtest/（里面只有一个 2 字节的占位文件）
- .dsh/ 与 .codegraph/ 只进忽略规则、**不删内容**：一个是命令审查规则文件，一个是代码索引，删掉会改变审查行为或丢掉索引
- 防回流：契约测试改用临时目录建库，或在收尾清理；留一条检查断言根目录不出现这类文件
- 不动已跟踪文件与 .scratch 目录

需求口径见 `.scratch/system-overhaul/spec-w16-field-issues-2026-12-14.md` 第 7 块与用户故事 11。
规范条款见 18.2、23.4（只写编号，不复述原文）。
证据（文件与行号快照）见实施交底 `docs/plans/w15-audit-remediation.md` 第 8 节附录的票 181 条。

**裁定（2026-12-15）**：.dsh/ 与 .codegraph/ 不得删除，只登记进忽略规则；wtest/ 与根目录的 sqlite 残留可以删。

**Blocked by:** 无（可立即开工）

**Status:** resolved（w16/t181，提交 d477c8f、90bba23）

- [x] 根目录没有 sqlite 残留
- [x] wtest/ 已删除
- [x] .dsh/ 与 .codegraph/ 的内容未被删除，只进了忽略规则
- [x] 契约测试不再往根目录建库
- [x] 留一条检查：`api/tests/unit/test_contract_gen.py::test_generator_keeps_its_throwaway_database_out_of_the_repo_root`
- [x] 门禁：`ops/verify.sh` **--fast（提交前快速档）** 中 backend-ruff-check / backend-ruff-format / frontend-typecheck / frontend-lint 通过，repo-route-audit 与 repo-terminology 单独补跑通过；frontend-test（vitest）在本会话起不来，见回执三、七
- [x] 截图：不需要截图

## 回执

**一、这一票让维护者做完哪件事**
仓库根不再是测试垃圾堆放处：契约生成器的临时库落到仓库内被忽略的 `api/.tmp-contract/` 并在进程退出时删除，根目录 27 个 `slipstream-contract-*.sqlite` 与 `wtest/` 已清掉；`.dsh/`（命令审查规则）与 `.codegraph/`（约 69MB 代码索引）按 2026-12-15 裁定只登记进忽略规则，内容一个字节没动。

**二、做了什么，按提交列**
- `d477c8f` fix(contract): 契约生成器的临时库不再落在仓库根（票 181）
  - `ops/contract/gen_ts.py`：新增 `SCRATCH_DIR = REPO_ROOT / "api" / ".tmp-contract"`，`mkstemp(..., dir=SCRATCH_DIR)`；`atexit` 先注册库文件（含 `-journal`）的 unlink，再注册 `engine.dispose`（后进先出，先关连接池再删文件）
  - `api/tests/unit/test_contract_gen.py`：`_run` 增加 `env` 参数；新增 `test_generator_keeps_its_throwaway_database_out_of_the_repo_root`，断言落点在仓库内、名字以 `.tmp-` 开头、`_build_app` 确实传了 `dir=SCRATCH_DIR`，再用 TMPDIR/TEMP/TMP 全指向不存在目录的子进程跑一遍生成器，断言根目录没有新增这类库文件
- `90bba23` chore(repo): 忽略本机 `.dsh/` 与 `.codegraph/`（票 181）
  - `.gitignore` 新增 `/.dsh/`、`/.codegraph/`；原「契约测试在 cwd 建库」的注释改成现在的落点说明，`*.sqlite`、`*.sqlite-journal`、`/slipstream-contract-*.sqlite` 兜底保留
- 工作区清理（未跟踪垃圾，无提交）：删 R 根 27 个 `slipstream-contract-*.sqlite`（无 journal 文件）、删 `R/wtest/`（仅 2 字节 `x.txt`）；`R/.dsh`、`R/.codegraph` 未触碰。清理后 R 的 `git status` 只剩 `?? .codegraph/`、`?? .dsh/`（都已进忽略规则，故实际不再出现）与审计侧自己的文档改动。

**三、验证了什么**
- `cd <W>/api && .venv/Scripts/python.exe -m pytest tests/unit/test_contract_gen.py -p no:cacheprovider -q`：**10 passed**，rc=0
- `cd <W> && python ops/contract/gen_ts.py --check`（generated-contract 门禁本体）：rc=0，3.2s；跑完仓库根残留 0、`api/.tmp-contract` 退出后为空
- `cd <W>/api && python -m ruff format --check tests/unit/test_contract_gen.py`、`ruff check`：通过（`ops/contract/gen_ts.py` 不在门禁扫描范围，见七）
- `cd <W> && bash ops/verify.sh --fast`（**提交前快速档**）：backend-ruff-check PASS、backend-ruff-format PASS、frontend-typecheck PASS、frontend-lint PASS、frontend-test **FAIL**（vitest 启动即 `esbuild: spawn EPERM`），repo-route-audit 与 repo-terminology 因前面失败未运行。失败与本票改动无关，见七
- `node ops/checks/terminology_audit.mjs --strict`：在本工作树里会因 `api/` 下 8 个不可读目录 `scandir EPERM` 崩（见六）；改在干净检出（`git worktree add --detach <tmp>/termcheck 90bba23`）上跑得 **RESULT PASS**（error 0 · warn 0 · 边界 0 · baseline 残留 0 · 资产 10/10 · 负向自证 5/5）
- `node ops/checks/route-audit.mjs`：rc=0
- `git merge w16/integration`：Already up to date

**四、截图路径**
不需要截图（票面已写明）。

**五、负向自证**
- 先红：新用例在修复前失败，失败日志里直接给出新残留 `WindowsPath('.../t181/slipstream-contract-l3wxcg76.sqlite')`；修复后该用例转绿。
- 修好后再破坏一次：把 `mkstemp` 的参数 `dir=SCRATCH_DIR` 删掉，`test_generator_keeps_its_throwaway_database_out_of_the_repo_root` 在 `assert "dir=SCRATCH_DIR" in inspect.getsource(gen_ts._build_app)` 处失败；恢复后 10 passed。说明这条检查真的会咬，不是空断言。

**六、与规格不同的地方、待维护者定的事、设计登记**
- **不用系统临时目录，改用仓库内 `api/.tmp-contract/`，且用 `mkdir` 而非 `tempfile.mkdtemp`**：本机沙箱下 `mkdtemp` 建出的目录 ACL 不可访问（`chmod`/`rmdir`/`rename` 全部 `PermissionError 13`），会在仓库里留下删不掉的目录，并让所有整仓扫描门禁崩。落点仍满足票面要求：不在仓库根，崩溃残留的库文件被 `*.sqlite` 覆盖，正常退出时自清理。
- **待维护者处理**：`<W>/api/` 下还留着 8 个这样不可删的目录（`api/.tmp-contract-6fp22_af`、`api/.tmp-contract-_z1duxu4`、`api/.tmp-contract-d7bc86wk`、`api/.tmp-contract-lhinjat5`、`api/.tmp-contract-npeohkp3`、`api/.tmp-contract-om184ads`、`api/.tmp-contract-plae8g6n`、`api/.tmp-dt-lej8_x2y`），它们只存在于工作树、不进任何提交，但会让在本工作树里跑的门禁崩，建议删工作树时一并清掉。
- 设计登记：不需要改 `DESIGN.md`（本票不涉及界面与文案规范）。
- **`.dsh/` 从未被跟踪，规则文件改名不是违规删除（2026-12-16 复核更正，对应评审 A-票181 归因）**：实测忽略规则已登记 `.dsh/`，`git ls-files` 对该目录为空，全历史没有任何 `.dsh` 的提交，该目录从未被跟踪，现在也不跟踪。目录里 `smart-reviewer-rules.yaml` 变成 `allinone.yaml` 是 dsh 插件升级改配置所致，由维护者本人操作，**不是本票或任何人违规删除文件**；本票与回执都不再把它记成「文件缺失」。
- 术语门禁：改动里的中文注释与提交信息都过了 `--strict`。

**七、没验证的**
- **全量档门禁**（`ops/verify.sh --full`、PostgreSQL 检查、AG 二进制测试）：按分工由 lead 统一跑，子代理禁止并发跑全量 pytest。本票只跑了 --fast 档并按票面要求写明档位。
- **frontend-test（vitest）**：本会话从一开始就起不来，`node -e "require('child_process').spawnSync(process.execPath, ['-e','0'])"` 直接返回 `EPERM`，即本会话无法 spawn 任何子进程（`./web/node_modules/@esbuild/win32-x64/esbuild.exe --version` 从 bash 直接跑是 0.28.2，正常）。本票未改任何前端文件，frontend-typecheck 与 frontend-lint 均 PASS，故判为环境限制而非回归。
- **跨平台**：落点用 `pathlib` 构造，只在 Windows 实测。
