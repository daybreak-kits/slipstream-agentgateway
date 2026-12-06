# 105: 摘掉 W12 留下的集成工作树

**What to build:** 仓库旁边的 `w12-integration` 工作树摘掉，分支 `w12/ui-spec-landing` 保留。工作树里的两个依赖目录是指向主工作区的联接，必须先摘联接再摘工作树，否则会把主工作区的依赖一起删掉。核对完直接摘，不用再给维护者看核对结果（维护者裁定）。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §14.1（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 无

**Status:** resolved (2026-12-06)

- [x] 动手前的四项核对都成立，结果写进回执；任何一项不成立就停下，不摘
- [x] 两个联接用只删链接的办法摘掉了；摘完主工作区的 `web/node_modules` 与 `api/.venv` 完好
- [x] 没有用删目录的办法去删工作树；`git worktree remove` 被拒绝时没有加 `--force`
- [x] `git worktree list` 只剩主工作区；分支 `w12/ui-spec-landing` 还在
- [x] 主工作区里 Node 与 `api/.venv` 里的 Python 都还能跑


## 回执（2026-12-06）

1. 这一票让用户做完哪件事：仓库旁边不再留着 W12 的集成工作树。`C:\Users\microsoft\worksapce\webdev\w12-integration` 已经摘掉，W12 的成果分支 `w12/ui-spec-landing` 还留着，主工作区的 `web/node_modules` 与 `api/.venv` 一个都没少、Node 与 Python 都还能跑。

2. 做了什么（按提交列）：
   - 提交 `w13(tracker): 关闭票 105 并追加回执`：本票只改票文件本身（删联接、摘工作树的动作都在仓库外面，不产生提交）。
   - 本票工作树与分支：`C:/Users/microsoft/worksapce/webdev/w13-worktrees/t105`，分支 `w13/t105`，基于 `w13/ui-spec-alignment`（d82d483）。按 BRIEF 建了两个依赖联接（`web/node_modules` → 主工作区的 `web/node_modules`；`api/.venv` → `C:/Users/microsoft/worksapce/webdev/venvs/slipstream-api`）。
   - 动手前四项核对全部成立（交底 §14.1 第 4 条：维护者 2026-12-06 裁定核对完直接摘，不用再给他看），所以没有停下。
   - 先摘两个联接：`web/node_modules` 与 `api/.venv`（实测都是 Junction，指向主工作区），只用 `cmd.exe /c rmdir` 删链接。
   - 再摘工作树：在主工作区执行 `git worktree remove C:/Users/microsoft/worksapce/webdev/w12-integration`，没有 `--force`，退出码 0、没有报错。
   - 分支 `w12/ui-spec-landing` 保留（e519d45），没有删。

3. 验证了什么（命令与结果）：

   动手前四项核对：

   | 核对项 | 命令 | 结果 |
   | --- | --- | --- |
   | 1. 工作树干净 | `git -C C:/Users/microsoft/worksapce/webdev/w12-integration status --short` | 无输出 → 成立 |
   | 2. 分支没有 main 之外的提交 | `git rev-list --count main..w12/ui-spec-landing` | `0`（反向 `w12..main` = 5）→ 成立 |
   | 3. 没有进程占着那个目录 | `Get-CimInstance Win32_Process` 匹配 `w12-integration`（CommandLine/ExecutablePath），再加 `Get-Process` 的窗口标题匹配 `w12` | 都无输出 → 成立 |
   | 4. 只剩依赖目录与构建产物 | `git -C <工作树> status --short --ignored` | 只有 `!! api/.venv/`、`!! web/node_modules/` → 成立 |

   联接确实是联接（动手前 `Get-Item` 实测）：

   ```
   FullName : C:\Users\microsoft\worksapce\webdev\w12-integration\web\node_modules
   LinkType : Junction
   Target   : {C:\Users\microsoft\worksapce\webdev\slipstream-agentgateway\web\node_modules}
   FullName : C:\Users\microsoft\worksapce\webdev\w12-integration\api\.venv
   LinkType : Junction
   Target   : {C:\Users\microsoft\worksapce\webdev\slipstream-agentgateway\api\.venv}
   ```

   摘除命令与输出：

   ```
   $ cmd.exe /c C:\Users\microsoft\worksapce\webdev\w13-tmp\t105-rmdir.bat
   exit1=0
   exit2=0
   EXIT=0

   $ cd C:/Users/microsoft/worksapce/webdev/slipstream-agentgateway
   $ git worktree remove C:/Users/microsoft/worksapce/webdev/w12-integration
   EXIT=0
   ```

   摘完核验：

   ```
   $ git worktree list
   C:/Users/microsoft/worksapce/webdev/slipstream-agentgateway a6cb58d [main]
   C:/Users/microsoft/worksapce/webdev/w13-integration         d82d483 [w13/ui-spec-alignment]
   C:/Users/microsoft/worksapce/webdev/w13-worktrees/t105      d82d483 [w13/t105]
   C:/Users/microsoft/worksapce/webdev/w13-worktrees/t90       d82d483 [w13/t90]

   $ git branch --list "w12/*" -v
     w12/ui-spec-landing e519d45 w12(tracker): 关闭票 87–89 并追加回执与实施状态

   $ ls -d C:/Users/microsoft/worksapce/webdev/w12-integration
   ls: cannot access 'C:/Users/microsoft/worksapce/webdev/w12-integration': No such file or directory

   $ ls .git/worktrees
   t105
   t90
   w13-integration

   $ (Get-ChildItem -Force <主工作区>/web/node_modules | Measure-Object).Count
   203
   $ ls -A <主工作区>/api/.venv
   .gitignore  .lock  CACHEDIR.TAG  Lib  Scripts  pyvenv.cfg
   $ node --version
   v24.21.0
   $ (cd <主工作区>/web && node -e "console.log('node-run-ok', 1+1)")
   node-run-ok 2
   $ <主工作区>/api/.venv/Scripts/python.exe --version
   Python 3.12.14
   $ (cd <主工作区>/api && ./.venv/Scripts/python.exe -c "import sys; print('python-run-ok', sys.version.split()[0])")
   python-run-ok 3.12.14
   ```

   类型检查、lint、单元测试、前端静态检查、全量门禁：本票没有改任何实现文件（只改这一份票文件），按 BRIEF 由 lead 统一跑全量门禁，本票没有另跑。

4. 截图路径：无截图。这一票不动仓库里的实现文件，没有界面变化；过程证据放在不入库的目录 `C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/105/evidence.md`（四项核对的实测输出、摘除命令与输出、摘完核验输出、金丝雀结果都在里面）。

5. 负向自证的过程：金丝雀文件。删联接之前，在主工作区的两个目标目录里各放一个金丝雀——`web/node_modules/.t105-canary` 与 `api/.venv/.t105-canary`；删完联接后用 `Test-Path` 复核，两个金丝雀都还在（`canary1=True`、`canary2=True`），证明这一步只删了链接、没有删目标目录的内容。摘完工作树后把两个金丝雀删掉，`web/node_modules` 条目数回到 203（与交底 §14.1 写的 203 一致）。反过来，如果这一步用错了命令（`rm -rf`、`rmdir /s` 或资源管理器删除），金丝雀会连同目标目录一起消失，检查会失败。

6. 与交底不同的地方、待维护者定的事、设计登记要改什么：
   - 与交底 §14.1 不同的三处（一处是环境坑，两处是表述）：
     1. 交底第 2 条写「用 Python 的 `os.rmdir(路径)`」，实际按票面与派活用的是 `cmd.exe /c rmdir "<路径>"`；两者对目录联接都只删重解析点、不动目标，等价。
     2. 环境坑：在 Git Bash 里写 `cmd //c rmdir "<路径>"` 时，MSYS 把 `//c` 吞掉了，cmd 只开了一个交互式会话、**没有执行 rmdir**（输出是 cmd 版本横幅与提示符，退出码却是 0）。事后用 `Get-Item` 复核：两个联接都还在、主工作区依赖未动，没有任何删除生效。改成用 `.bat` 承载命令（`cmd.exe /c <bat>`）才正常拿到 `exit1=0`、`exit2=0`。记在这里，下一张票别照抄这一步。
     3. 交底第 4 条说「`git worktree list` 只剩主工作区」，实际是主工作区 + 本波的工作树（`w13-integration`、`t105`、`t90`）；`t90` 是票 90 的工作树，同属本波，与票面「只剩主工作区与本波的工作树」一致，所以这一项照票面勾选。
   - 本票工作树 `t105` 按 BRIEF 建的两个依赖联接，在摘掉 w12 工作树之后也用同样的只删链接的办法摘掉了（`cmd.exe /c rmdir`，exit1=0、exit2=0）：留着它们，后面谁删 `t105` 就可能顺着联接把主工作区的依赖删掉，正是这一票要除掉的隐患。摘完复核主工作区 `web/node_modules` 仍是 203 个条目、`api/.venv` 的 Python 仍报 3.12.14、Node 仍是 v24.21.0。
   - 交底 §14 开头说「这五张票不改仓库里的文件，不用另开分支」，但派活与 BRIEF 要求开分支提交回执（票文件本身在仓库里、被 git 跟踪），照派活做，开的是 `w13/t105`。
   - 交底 §14.1 没写两个联接的目标，实测两个都指向**主工作区**的 `web/node_modules` 与 `api/.venv`（不是 BRIEF 里 venvs 的副本），所以更不能顺着联接删目录。
   - 交底的行号：§14.1 在 `docs/plans/w13-ui-spec-alignment.md` 的第 421–433 行（2026-12-06 核对），本次按内容找到，与交底一致。
   - 待维护者定的事：没有。
   - 设计登记要改什么：没有（不动 `DESIGN.md`，本票没有界面改动）。

7. 没验证的：
   - 没验证：仓库的类型检查、lint、单元测试、前端静态检查与全量门禁——本票没有改实现文件（只改这一份票文件），按 BRIEF 由 lead 统一跑全量门禁，本票没另跑。
   - 没验证：句柄级占用。手上没有 Sysinternals handle 之类的工具，只能用进程命令行与窗口标题查（都没有指向 w12-integration）；不过 `git worktree remove` 退出码 0、目录确实被删掉了，说明没有文件被锁住。
   - 没验证：编辑器索引、搜索工具等对已删目录的缓存引用（进程层面已查过，缓存层面没查）。
   - 没验证：`w12/ui-spec-landing` 分支本身的可构建性——分支内容已全部并入 main（`main..w12/ui-spec-landing` 为 0），本票只保证分支与提交都还在，没有在该分支上跑测试或构建。
