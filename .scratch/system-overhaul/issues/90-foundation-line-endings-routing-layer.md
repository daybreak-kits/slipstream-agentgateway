# 90: 地基：行尾、BOM、路由层移出 lib、三条扫类名的检查

**What to build:** 后面的票能在干净的行尾与正确的依赖方向上开工：仓库用 `.gitattributes` 管行尾；Windows 版门禁脚本补回 BOM 能直接跑；懒加载路由表与路由预取移出 `lib`；规范的 G-01 至 G-03 在本项目有了检查；看板日期上限检查补进 CI 与 Windows 版门禁；词表里运营设置的分区数改成四个；另加一条尺寸混排的棘轮检查（小尺寸按钮挨着输入类控件，只减不增）。没有看得见的界面变化。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §1（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 无

**Status:** resolved (2026-12-06)

- [x] `.gitattributes` 两行；全仓规范化后入库内容变了的只有四个入库时本身就带 CRLF 的文本文件；`ops/experiments/ag-lab/evidence/mock.jsonl` 没变（变了要停下来报告）
- [x] `ops/verify.ps1` 开头有 UTF-8 BOM，Windows PowerShell 5.1 直接跑不再出解析错误
- [x] 模拟一次全新检出（行尾是 LF）跑前端单测全过
- [x] `page-modules.ts`、`route-preload.ts` 与它的测试在 `web/src/` 根目录；依赖方向检查的允许清单回到 13 行，`lib` 下新增一条反向引用时检查会失败
- [x] G-01 视觉裸值检查带按文件的基线（只减不增），G-02、G-03 类名检查；三条各做了负向自证
- [x] 尺寸混排的棘轮检查加了（小尺寸按钮挨着输入类控件），基线是加检查当天跑出来的数，只减不增，做了负向自证
- [x] 看板日期上限检查在 `ops/verify.ps1`、CI、`ops/README.md` 里都有；门禁清单一致性检查通过，已知差异里不再有它
- [x] 词表「运营设置」改成四个分区；术语门禁严格模式通过
- [x] 设计登记第 16 节加了路由层；第 20 节 G-01 至 G-03、G-10 四行按实际落点改
- [x] Windows 版全量门禁全过
- [x] 不改任何页面与原语的实现（那是后面票的事）

## 回执（2026-12-06）

### 1. 这一票让用户做完哪件事

后面的票（91 起）能在**干净的行尾**与**正确的依赖方向**上开工：仓库的行尾由 `.gitattributes` 统一（入库一律 LF，只有 `.ps1` 在工作区是 CRLF），Windows 版门禁脚本 `ops/verify.ps1` 补回 UTF-8 BOM、PowerShell 5.1 能直接跑；懒加载路由表与路由预取从 `lib` 移到 `web/src/` 根目录（路由层），`lib` 不再反向引用 `pages`；规范 19.4 的 G-01～G-03 在本项目有了全站检查与按文件基线，另加一条规范 4.2 的尺寸混排棘轮；看板日期上限检查进了 PowerShell 版门禁、CI 与门禁清单；词表里运营设置的分区数改成四个。**没有看得见的界面变化。**

### 2. 做了什么（按提交列）

分支 `w13/t90`，工作树 `C:/Users/microsoft/worksapce/webdev/w13-worktrees/t90`，基线是集成分支 `w13/ui-spec-alignment` 的 `d82d483`。

- `a391311` **w13(t90): 地基——行尾与 BOM、路由层移出 lib、G-01 至 G-03 与尺寸混排棘轮、看板日期门禁**（20 个文件）
  - 新建 `.gitattributes`：两行 `* text=auto eol=lf`、`*.ps1 text eol=crlf`；全仓 `git add --renormalize .` 规范化。
  - `ops/verify.ps1`：补 UTF-8 BOM（`EF BB BF`，保持 CRLF）；新增门禁 `frontend-contract-dashboard-date`（`Add-Gate` + `$Plan`）。
  - 路由层移出 `lib`：`page-modules.ts`、`route-preload.ts`、`route-preload.test.ts` 用 `git mv` 移到 `web/src/` 根目录；改 `web/src/app.tsx`、`web/src/main.tsx`、`web/vite.config.ts` 的引用。
  - `web/scripts/check-dependency-direction.mjs`：`ALLOWED` 删掉 15 行 `src/lib/page-modules.ts|@/pages/*`，回到 13 行；文件头两处「这一波只登记，是否移出 lib 由维护者定」改成「已按 ADR-053 移出」。
  - `web/scripts/check-ui-foundation.mjs`：新增第 14～17 节——G-01 视觉裸值（按文件基线，只减不增）、G-02 动效属性（只允许登记的存量）、G-03 渐变文字与发光彩色阴影、玻璃拟态（登录页按文件豁免）、规范 4.2 控件尺寸混排棘轮；新增 `--update-baseline` 重写基线。
  - 新增两份基线：`ops/checks/ui_bare_values_baseline.json`（G-01）、`ops/checks/ui_size_mixing_baseline.json`（尺寸混排）。
  - `.github/workflows/ci.yml`：前端 job 的契约检查步骤加 `node scripts/check-dashboard-date-guard.mjs`。
  - `ops/checks/gate_list_consistency.mjs`：已知差异去掉 `check-dashboard-date-guard.mjs` 那条，回到一条。
  - `ops/README.md`：门禁清单加 `frontend-contract-dashboard-date` 行；UI foundation 行 147→151 条；依赖方向行 28→13 行；门禁清单一致性行「两条差异」→「一条差异」；CI 任务表「四项前端契约」→「五项」。
  - `docs/GLOSSARY.md`：运营设置的分区数改成四个（连接地址、系统参数、汇率、系统状态）。
  - `DESIGN.md`：第 16 节加「路由层」一行；第 20 节 G-01、G-02、G-03、G-10 四行按实际落点改；第 20 节末补尺寸混排棘轮段落与「只允许一条登记差异」。
- `5e6d494` **Merge branch 'w13/ui-spec-alignment' into w13/t90**：收工前把集成分支最新提交（`c7bf733`「w13(tracker): 关闭票 105 并追加回执」）合进本分支，只动票 105 的文件，**无冲突**。

### 3. 验证了什么（命令与结果）

**行尾与 BOM**

```
git add -A && git add --renormalize .
git diff --cached --numstat
  102   102  api/alembic/versions/0004_report_window_indexes.py
  1544  1544 api/src/l05_service/aggregates.py
  209   209  api/tests/contract/fixtures/ag_1_7_full_config.yaml
  420   418  ops/verify.ps1
  （其余是本票自己的改动）
git diff --cached --numstat -- ops/experiments/ag-lab/evidence/mock.jsonl
  （无输出：11 MB 的证据文件没变）
git ls-files --eol | grep w/crlf
  i/lf    w/crlf  attr/text eol=crlf    	ops/start-data-plane.ps1
  i/lf    w/crlf  attr/text eol=crlf    	ops/verify.ps1
  （w/crlf 只剩 .ps1）
head -c 3 ops/verify.ps1 → EF BB BF（补 BOM 前是 "# "）
```

**全新检出（行尾是 LF）跑前端单测**

```
git clone --branch w13/t90 --single-branch <主工作区> .scratch/system-overhaul/evidence/t90-fresh-checkout
git -C <克隆> ls-files --eol | grep w/crlf   → 只有 ops/start-data-plane.ps1、ops/verify.ps1
<克隆>/web/src/app.tsx 含 CRLF：false
cmd /c mklink /J <克隆>\web\node_modules → 主工作区 web/node_modules
cmd /c mklink /J <克隆>\api\.venv      → 主工作区 api/.venv
TEMP=TMP=<克隆>/.scratch/tmp
cd <克隆>/web && npx vitest run src/pages/list-pages-layout.test.ts
  ✓ src/pages/list-pages-layout.test.ts (26 tests) —— Test Files 1 passed (1) / Tests 26 passed (26)
cd <克隆>/web && npm test
  Test Files 79 passed (79) / Tests 598 passed (598)
删克隆目录前先对两个联接各做一次 os.rmdir，再删目录
```

**路由层与依赖方向**

```
git show --stat a391311
  rename web/src/{lib => }/page-modules.ts (97%)
  rename web/src/{lib => }/route-preload.ts (100%)
  rename web/src/{lib => }/route-preload.test.ts (100%)
cd web && node scripts/check-dependency-direction.mjs
  ok - G-10 依赖方向：…（扫 293 个文件，13 行已登记）  1/1 checks passed
```

**三条新检查与尺寸混排棘轮**

```
cd web && node scripts/check-ui-foundation.mjs
  ok - G-01 视觉裸值按文件基线只减不增（规范 0.4、19.4 的 G-01）
  ok - G-02 动效属性只允许登记的存量（规范 16.2、16.3、19.4 的 G-02）
  ok - G-03 渐变文字、发光彩色阴影与卡片玻璃拟态（规范 2.6、19.4 的 G-03）
  ok - 控件尺寸混排按文件基线只减不增（规范 4.2）
  151/151 checks passed
  （G-01 存量 66 处 / 32 个文件；尺寸混排存量 6 处 / 6 个文件）
```

**看板日期门禁与门禁清单一致性**

```
cd web && node scripts/check-dashboard-date-guard.mjs            → 8/8 checks passed
node ops/checks/gate_list_consistency.mjs
  ok - 门禁清单一致性：…（共 17 个，已登记差异 1 条）  1/1 checks passed
  （已登记差异：nightly_browser_audit.mjs 只在 .github/workflows/ci.yml）
```

**词表与术语门禁**

```
node ops/checks/terminology_audit.mjs --strict
  RESULT PASS（error 0 · warn 0 · 边界 0 · baseline 残留 0 · 资产 10/10 · 负向自证 5/5）
```

**类型检查、lint、单测**

```
cd web && npm run typecheck   → exit 0（tsc --noEmit，无输出）
cd web && npm run lint        → exit 0（eslint src，无输出）
```

**Windows 版全量门禁**

```
powershell -NoProfile -Command '$PSVersionTable.PSVersion.ToString()'   → 5.1.26100.9818
ESBUILD_BINARY_PATH=C:/Users/microsoft/esbuild-bin/esbuild.exe TEMP=TMP=C:/Users/microsoft/worksapce/webdev/w13-tmp \
  powershell -ExecutionPolicy Bypass -File ops/verify.ps1
    ==> backend-ruff-check                PASS  <1s
  ==> backend-ruff-format               PASS  <1s
  ==> backend-mypy-ratchet              PASS  11s
  ==> backend-import-lint               PASS  1s
  ==> backend-schema-gates              PASS  3s
  ==> generated-contract                PASS  4s
  ==> repo-authz-gate                   PASS  5s
  ==> repo-endpoint-inventory           PASS  5s
  ==> frontend-typecheck                PASS  10s
  ==> frontend-lint                     PASS  7s
  ==> frontend-test                     PASS  11s
  ==> frontend-contract-ui-foundation   PASS  4s
  ==> frontend-contract-semantic-dirty  PASS  2s
  ==> frontend-contract-flow-search     PASS  <1s
  ==> frontend-contract-dependency-direction       PASS  <1s
  ==> frontend-contract-dashboard-date  PASS  <1s
  ==> frontend-build                    PASS  11s
  ==> frontend-bundle-check             PASS  3s
  ==> repo-route-audit                  PASS  <1s
  ==> repo-terminology                  PASS  <1s
  ==> repo-gate-list-consistency        PASS  <1s
  ==> backend-pytest                    PASS  974s
  全部通过（22 项，模式：default）。      退出码 0
```

### 4. 截图路径

没有截图：这一票没有界面变化（票面就是「没有看得见的界面变化」），也没有改任何页面与原语实现。

### 5. 负向自证的过程

临时脚本 `w13-tmp/t90-negative.sh`（不入库），每次引入违规后跑检查，看它失败，再撤销看它通过。

**A. G-01 / G-02 / G-03 各引入一处违规**（临时文件 `web/src/components/__t90_probe.tsx`，类名 `"mt-[13px] transition-all bg-clip-text"`）

```
cd web && node scripts/check-ui-foundation.mjs        退出码=1
FAIL - G-01 视觉裸值按文件基线只减不增（规范 0.4、19.4 的 G-01）
       G-01 视觉裸值超出基线（只许减不许增）：src/components/__t90_probe.tsx：1 处，基线 0 处
FAIL - G-02 动效属性只允许登记的存量（规范 16.2、16.3、19.4 的 G-02）
       G-02 出现未登记的违规动效：src/components/__t90_probe.tsx:1 transition-all
FAIL - G-03 渐变文字、发光彩色阴影与卡片玻璃拟态（规范 2.6、19.4 的 G-03）
       G-03 出现违规写法：src/components/__t90_probe.tsx:1 bg-clip-text
```

**B. 尺寸混排**（临时文件里放一个 `size="sm"` 的 `Button` 与相邻的 `TextInput`）

```
cd web && node scripts/check-ui-foundation.mjs        退出码=1
FAIL - 控件尺寸混排按文件基线只减不增（规范 4.2）
       尺寸混排超出基线（只许减不许增）：src/components/__t90_probe.tsx：1 处，基线 0 处
```

**C. G-02 登记失效**（模拟票 96 清掉 `sidebar.tsx` 的 `transition-[width]` 但没删登记）

```
cd web && node scripts/check-ui-foundation.mjs        退出码=1
FAIL - G-02 动效属性只允许登记的存量（规范 16.2、16.3、19.4 的 G-02）
       G-02 登记已失效（实现已改掉），请同步删登记：src/components/layout/sidebar.tsx transition-[width]
```

**D. 依赖方向**（临时文件 `web/src/lib/__t90_probe.ts` 里 `import { Button } from "@/components/ui/button";`）

```
cd web && node scripts/check-dependency-direction.mjs   退出码=1
FAIL - G-10 依赖方向
       越界的依赖方向（规范 18.4：…）：src/lib/__t90_probe.ts → @/components/ui/button
```

全部撤销后复跑：`151/151 checks passed`、`1/1 checks passed`，`git status --porcelain` 为空。

### 6. 与交底不同的地方、待维护者定的事、设计登记要改什么

1. **改了 `web/vite.config.ts`（交底 §0.3 的归属表里没有这个文件）**：第 42–43 行的注释与第 79–80 行的 `sourcePath === "lib/page-modules.ts" || sourcePath === "lib/route-preload.ts"` 都写着这两个模块要留在入口 chunk；文件搬走不改，会让页面懒加载表被 vite 的 chunk 策略归到 app-shell，与它自己声明的意图相反，所以一并改成 `"page-modules.ts" || "route-preload.ts"`。除路径字符串外没有改构建逻辑。
2. **多了一份基线文件**：交底只写了「G-01 的基线文件」，尺寸混排的棘轮也要基线，所以另建了 `ops/checks/ui_size_mixing_baseline.json`（命名与 `terminology_baseline.json` 一致）。
3. **尺寸混排的存量是 6 处，交底写 5 处**：多出来的是 `web/src/components/governance/gateway-policies/guardrails-tab.tsx:218`（`SelectTrigger` 显式 `h-8` 与同区的 `size="sm"` 按钮挨着，是启发式口径的命中）。按交底「以加检查当天实际跑出来的数为准」记 6 处 / 6 个文件。
4. **本机 `core.autocrlf` 实际是空的**（global/local/system 三处都没配），工作区文件与索引一致，所以 `git status` 没有出现交底 §0.4 说的「报一批其实没改的文件」。规范化是按 `.gitattributes` 做的，结论不受影响。
5. **G-01 的口径比规范 0.4 窄**：只扫 `#色值`、`[Npx]`、`[Nrem]`、`[Nms]`、`duration-[…]`、不带 token 的 `z-[…]` 与 `shadow-[…]`；`.em`、`%`、`.vh` 与不带单位的任意值（`tracking-[0.12em]`）不拦，已在 DESIGN 第 20 节的「未覆盖部分」如实登记。它与 DESIGN 第 21 节「0.4 任意值」的 112 处不是同一口径（那边是票 89 的全量探针）。
6. **待维护者裁定**：
   - 票 91 会改 `web/src/index.css` 与原语，改完要把 G-01 基线与尺寸混排基线**下调**（只减不增）。这两份基线文件不在交底 §0.3 里票 91 的归属表内，需要维护者把 `ops/checks/ui_bare_values_baseline.json` 与 `ops/checks/ui_size_mixing_baseline.json` 加进票 91 的归属，或指定谁下调。
   - G-02 登记的两处存量由票 96（侧栏）与票 95（模型探针）清掉，**清实现时必须同步删 `web/scripts/check-ui-foundation.mjs` 里 `G02_STOCK` 的登记**，否则检查会以「登记已失效」失败（本票已用负向自证 C 证明这一点）。
   - 规范 2.4 的半透明对比度口径落在规范文件里（第 192 行实施要求），对比度测试属票 91，本票没有实现。
7. **设计登记**：第 16 节已加「路由层」一行；第 20 节 G-01、G-02、G-03、G-10 四行已按实际落点改写，并补了尺寸混排棘轮段落。票 91 之后需要下调两处基线数字（见第 6 条第 1 小条）。

### 7. 没验证的

- **没验证**：GitHub Actions 上的实际运行（只在本地验证了 `ci.yml` 的登记与门禁清单一致性检查，CI 真正跑起来的效果没验证）。
- **没验证**：Linux/macOS 上 `ops/verify.sh` 的实际运行（本机是 Windows；只验证了三处登记一致）。
- **没验证**：规范 2.4 的半透明对比度测试（属票 91）。
- **没验证**：G-01 对 `.em`/`%`/`.vh` 与不带单位的任意值的拦截（不在本次口径内，已在 DESIGN 第 20 节登记为未覆盖）。
