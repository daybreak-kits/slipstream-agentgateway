# W10 · W0 清场 交底

- 前置读物：[`w10-00-basics.md`](w10-00-basics.md)。依据：ADR-045。
- 并行：1 个工位。它是实施的第一步，做完才开 W1。
- 与实施票的对应（2026-11-25 核对时补）：工作包 A 是票 28，工作包 B 到 D 是票 29。
- 规模：小。目的是让后面每一波的差异里只有真正的改动，没有格式噪音。

## 要达成的结果

1. 全仓格式化一次，单独一个提交，只含格式变化。
2. `.gitignore` 从 384 行收到 60 行左右，忽略效果不变。
3. 零引用的文件、依赖、重复的手写类型清掉。
4. 交工时所有检查的结果与开工基线一致：原来绿的还是绿的，原来红的那几处（见通用约定第 5 节）保持原样，留给 W1。

## 工作包 A · 一次性格式化

这一步必须单独成提交，不混任何别的东西。

后端，在 `api/` 目录下：

```
.venv/Scripts/python.exe -m ruff format src tests scripts
```

前端，在 `web/` 目录下：

```
npm run format
```

参考量级：后端 135 个文件、前端 228 个文件会被改写（2026-11-25 用格式检查当场数过；研究当天数的后端是 129 个，之后测试文件多了几个）。数量差得远时先停下来查原因，写进回执。

格式化之后跑通用约定第 4 节的全部检查，结果要与开工基线一致。然后确认两件事都干净：

```
cd api && .venv/Scripts/python.exe -m ruff format --check src tests scripts
cd web && npx prettier --check "src/**/*.{ts,tsx,css}"
```

提交信息建议：`w10(W0-a): 全仓一次性格式化，只含格式变化`。

注意：`web/dist/` 不要动（通用约定红线第 6 条）。格式化只碰 `web/src`。

## 工作包 B · 重写 `.gitignore`

现状：`.gitignore` 有 384 行，前 336 行左右是从官方模板抄来的样板（Python、Node 的各种框架），从 `# === slipstream runtime (migration 2026-11-16) ===` 开始才是本项目自己的规则。

做法：

1. 动手前先留一份基线：`git status --ignored --porcelain > /tmp/w10-gitignore-before.txt`（Windows 上放到仓库外的临时目录，不要放进仓库）。
2. 重写文件。保留两样东西：一份精简的通用样板（Python 编译产物、虚拟环境、Node 依赖、构建产物、编辑器目录、系统文件，大约 40 行）；本项目自己的规则原样照搬，从 `# === slipstream runtime` 到文件末尾一行不少，包括 `.scratch/**` 的三条（之后按第 5 步再加一行）、`api/.data_store/`、`ops/checks/.logs/`、`ops/experiments/ag-lab/` 下的四个临时目录、`/AGENTS.md`。
3. 重写后再跑一遍第 1 步的命令，两份输出应该完全一样，唯一允许的差别是证据目录那一行从「未跟踪」变成「已忽略」（第 5 步）。有差别就查清是哪条规则造成的，要么补回来，要么在回执里说明为什么可以不要。
4. 另外逐个确认下面这些路径仍然被忽略：`api/.data_store/`、`.env`、`.env.local`、`web/node_modules/`、`web/dist/`、`api/.venv/`。并确认 `.scratch/system-overhaul/map.md` 这类 `.md` 文件仍然不被忽略（它们是要提交的）。
5. 证据目录整个忽略（2026-11-25 复核时补）。`.scratch/system-overhaul/evidence/` 现在只有非 `.md` 的文件被忽略：`.gitignore` 第 350 行的 `!.scratch/**/*.md` 把它下面的 `.md` 反选了，`git status` 里一直挂着一行未跟踪的记录。在那一行之后加一行 `.scratch/system-overhaul/evidence/`，让它整个被忽略，实施时的 `git add -A` 才不会把研究过程的草稿带进提交。

注意：`.env.example` 必须继续不被忽略（现有规则是 `!.env.example`）。

## 工作包 C · 清掉零引用的东西

**原则：每删一样之前先自己查一遍引用。** 用法是在 `web/src` 下搜文件名被 import 的地方，再跑 `npm run typecheck` 确认。研究报告给出的清单是 2026-11-23 的快照，以你查到的为准。查出来还有引用的，不删，写进回执。

确定要删的：

| 东西 | 位置 | 说明 |
|---|---|---|
| 零引用的时间选择器原语 | `web/src/components/ui/time-range-picker.tsx` | 全仓没有引用。页面用的是另一套 `web/src/components/time-range-picker/` |
| 零引用的指标卡兼容壳 | `web/src/components/stat-card.tsx` | 全仓没有引用 |
| 手写的配置版本状态词表 | `web/src/lib/revision-status.ts` | 改成从 `web/src/generated/contract.ts` 导出 `RevisionStatus`，调用方跟着改 |
| 跑不起来的一次性脚本 | `ops/checks/edge_fx_scope.py` | 首行自述是一次性调查，import 了已经不存在的类。直接删除 |
| 四个没人用的依赖 | `web/package.json` | `react-hook-form`、`@radix-ui/react-avatar`、`@radix-ui/react-progress`、`@radix-ui/react-scroll-area`。用 `npm uninstall <名字>` 移除，让它同步更新锁文件。这是移除，不是安装 |

要查过再定的：

- `web/src/lib/time-range.ts`：删掉原语之后，看哪些导出没人用了，只删没人用的。`web/src/components/logs/log-detail-drawer.tsx` 和 `web/src/pages/quick-start.tsx` 在用这个文件，不能整个删。
- `web/src/components/ui/calendar.tsx` 与 `react-day-picker`：页面用的那套时间选择器（`web/src/components/time-range-picker/time-range-picker.tsx`）引用了它们。先查清楚再决定，多半要留。
- 删完之后如果出现新的零引用文件，按同样的办法查、同样的标准删。

## 工作包 D · 重复的手写类型改成导出

`web/src/types.ts` 里有几处手写类型与生成契约重复，字段完全一样。改成从 `@/generated/contract` 重新导出，调用方不用改：

| `web/src/types.ts` 里 | 改成导出 |
|---|---|
| `ConfigRevision` | `ConfigRevisionOut` |
| `ModelParameters` | `MyModelParameters` |
| `UserPreferences` | `PreferencesIn` |
| `TransformSamplePhase`、`TransformSampleInput` | 契约里对应的 `…In` 类型 |

`OverviewStats` 是没人用的死类型（缺字段），连同演示数据里对它的引用一起删。

改完跑 `npm run typecheck` 与 `npm test`。

顺手改两处过期的注释：`web/scripts/check-ui-foundation.mjs` 的文件头和末尾附近还写着「本仓前端没有测试运行器」，现在已经有 vitest 了。

## 不要做的事

- 不改任何逻辑。发现 bug 写进回执，不在这一波修。
- 不修那几处红门禁，它们是 W1 的活。
- 不动 `api/src` 里除了格式以外的任何东西。
- 不删 `.scratch/`、`api/.data_store/`、`ops/experiments/ag-lab/` 下的任何文件。

## 验收

通用约定第 4 节的全部检查都跑过，结果与开工基线一致；另外：

```
cd api && .venv/Scripts/python.exe -m ruff format --check src tests scripts
cd web && npx prettier --check "src/**/*.{ts,tsx,css}"
```

两条都是干净的。`git log` 里格式化是单独一个提交。`git status --ignored` 的输出与重写 `.gitignore` 之前完全一样，唯一允许的差别是证据目录那一行从未跟踪变成已忽略。

## 回执里要写的

- 格式化改了多少个文件，后端与前端各多少。
- `.gitignore` 重写前后各多少行，忽略集合有没有差别。
- 实际删掉的文件与依赖清单；查过但有引用、所以没删的清单。
- 类型改成导出的那几处，改完后 `web/src/types.ts` 少了多少行。
