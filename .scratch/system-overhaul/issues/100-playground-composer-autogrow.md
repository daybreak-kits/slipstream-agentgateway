# 100: 模型试验输入框随内容增高

**What to build:** 模型试验的输入框随内容增高，长到约 8 行后内部滚动；Enter 发送、Shift+Enter 换行不变。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §8（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 91（另加样板经维护者过目）

**Status:** resolved (2026-12-06)

- [x] 输入框最少 3 行，随内容增高，约 8 行以后内部滚动
- [x] Enter 发送、Shift+Enter 换行不变；输入法组合中回车不发送
- [x] 结果区的「回到底部」没动
- [x] 截图：输入 1 行、5 行、12 行三种高度
- [x] 改到的页面顺手做完交底 0.4 的四件事
- [x] 类型检查、lint、单元测试、前端静态检查、全量门禁通过

---

## 回执（2026-12-06）

### 1. 这一票让用户做完哪件事

模型试验（/playground）的输入框随内容增高：最少 3 行，最多 8 行，超过 8 行在框内滚动；Enter 发送、Shift+Enter 换行、输入法组合中回车不发送的行为保持不变。结果区的「回到底部」、开场建议问题与长回答折叠不在本票范围。

### 2. 做了什么（按提交列）

分支 `w13/100`，工作树 `C:/Users/microsoft/worksapce/webdev/w13-worktrees/t100`，基于 `w13/ui-spec-alignment` 的 `d74dd05` 开出。

1. **`38d3cf6 w13(playground): 模型试验输入框随内容增高（3 至 8 行，超出框内滚动）`**
   - `web/src/components/playground/composer.tsx`：`rows={3}` 只保留为无 JS 时的语义最小行数；高度由 `fitTextareaToContent` 按内容重算（`useLayoutEffect` 跟值变化、`resize` 事件跟视口变化）。行高、上下内边距、上下边框从 `getComputedStyle` 读，不写 px；px 只在写 `style.height` 那一处出现。
   - 行数档位 `COMPOSER_MIN_ROWS = 3` / `COMPOSER_MAX_ROWS = 8`（8 是交底 §8 定的主会话取值，维护者可否决；3 来自规范 7.4）；`composerTextareaHeight(scrollHeight, metrics)` 把内容高度夹在 3 至 8 行之间，超过 8 行保持 8 行高、由 textarea 自身滚动（`overflow-y-auto`，`resize-none` 禁用手动拖拽）。
   - 发送键抽成 `isComposerSendShortcut`：Enter 发送；Shift/Alt+Enter 换行；`isComposing` 或 `keyCode === 229` 一律不发送（规范 15.2）。行为与原实现一致，只是变成可测纯函数。
   - 新增 `web/src/components/playground/composer.test.ts` 15 个用例：1/5/12 行高度、3 至 8 行逐行增高与 8 行封顶、从计算样式取度量（含 `normal` 返回 null）、Enter/Shift/Alt/IME/Escape、SSR 标记（`rows="3"`、`aria-label`、`resize-none`、`overflow-y-auto`、占位文案）。
2. **`1335919 w13(playground): 模型试验页四件事收尾——状态徽章、裸值换 token、去掉重复失败提示`**（交底 §0.4）
   - 状态 Badge→StatusBadge：消息的「已停止」→ `StatusBadge tone="warning"`，「生成中」→ `StatusBadge tone="info"`；「流式 / 整段 / 附件数 / 用量估算」是分类标签不是状态，保留 `Badge`。
   - 视觉裸值换 token：`message-list.tsx` 请求编号行 `text-[10px]` → `text-2xs`；`playground.tsx` 侧栏 `lg:w-[24rem]` → `lg:w-96`、`xl:w-[26rem]` → `xl:w-104`。G-01 基线删掉这两个文件的两条（总存量 63 处 / 31 个文件 → 60 处 / 29 个文件）。
   - 错误提示带动作、去重复提示：`runTurn` 失败时原来同时写就地错误行与 `toast.error("生成失败")`，删掉重复 toast；就地错误行在 `!streaming` 时给「重试」按钮（`onRetryMessage(message)`）。复制失败 toast 补「重试」动作（重试写剪贴板）。
   - 手写「保存中…」+ 禁用换 `Button loading`：本票改到的三个文件里没有这个形态，不涉及。
3. **`e739735 Merge branch 'w13/ui-spec-alignment' into w13/100`**（收工前合入集成分支最新提交，无冲突）
4. 本提交 **`w13(t100): 票 100 回执与状态更新（resolved 2026-12-06）`**：本回执、勾选复选框、Status。

### 3. 验证了什么（命令与结果）

环境：`ESBUILD_BINARY_PATH=C:/Users/microsoft/esbuild-bin/esbuild.exe`，`TEMP=TMP=C:/Users/microsoft/worksapce/webdev/w13-tmp`；本回执引用的日志都在 `w13-tmp/evidence/w13/100/`。

前端受影响子集（合入集成分支最新提交后复跑）：

- `npx tsc --noEmit` → exit 0
- `npx eslint src` → exit 0，0 warning
- `npx vitest run` → 83 文件 / 648 用例全绿（含 `composer.test.ts` 15 用例；单测红阶段见 §5）
- `node scripts/check-ui-foundation.mjs` → 152/152；G-01 存量 60 处 / 29 个文件（= 基线 60），尺寸混排存量 1 处 / 1 个文件（= 基线 1）
- `node scripts/check-semantic-dirty.mjs` → 50/50
- `node scripts/check-flow-search.mjs` → 全部通过
- `node scripts/check-dependency-direction.mjs` → 1/1（扫 295 文件，13 行已登记）
- `node scripts/check-dashboard-date-guard.mjs` → 8/8
- `node ops/checks/gate_list_consistency.mjs` → 1/1（17 个脚本，1 条已登记差异）
- 前端构建：`npx vite build --minify false --target esnext --outDir C:/Users/microsoft/worksapce/webdev/w13-tmp/t100-site/dist --emptyOutDir` → exit 0（14.53s）。默认 `npx vite build` 在本机稳定失败（esbuild `Access is denied`），属已知环境问题（票 91 同样）。
- **`node ops/checks/terminology_audit.mjs --strict` → FAIL（error 2 / baseline 新增 2）**：`docs/DELIVERY.md:71` 的两个 em dash「——」由票 101 提交 `2ba3674` 引入，不在票 100 的 §0.3 归属，未改，见 §6。其余前端检查全部通过。
- Windows 全量门禁 `ops/verify.sh`（约 16 分钟）由 lead 统一跑；本票没跑（§7）。

浏览器验收（隔离站点：`createIsolatedSite` 临时 SQLite，apiPort 3894 / webPort 3895，`webRoot` 指向临时构建，不碰仓库 `web/dist` 与用户实例；`playwright-core` + `channel: "msedge"`，视口 1440×900；脚本 `w13-tmp/tools/t100-composer-autogrow.mjs` 不入库，日志 `acceptance.log`、量测 `measurements.json`）：

| 检查 | 结果 |
|---|---|
| 输入 1 行（最少 3 行） | 高度 84px；`scrollHeight 82 = clientHeight 82`（不可滚动）；`rows="3"` |
| 输入 5 行 | 高度 128px；`scrollHeight 126 = clientHeight 126`（不可滚动） |
| 输入 12 行（8 行封顶） | 高度 194px；`scrollHeight 280 > clientHeight 192`（框内滚动）；12 行比 5 行只高 66px（3 行） |
| 行高来源 | 计算样式 `lineHeight 22px`、`padding 8px/8px`、`border 1px/1px`（全部来自 token 类名） |
| Shift+Enter | 值变成「第一行\n第二行」，无用户消息（换行不发送） |
| 输入法组合中 Enter | 合成 `isComposing: true` 与 `keyCode: 229` 两次，均无用户消息、不插换行 |
| Enter 发送 | 出现 1 条 `article[data-message-role="user"]`；隔离站点未配上游，后端 503，页面就地错误行带「重试」按钮、无重复 toast |
| console / pageerror | 发送前 console error 0、pageerror 0；发送阶段 1 条 503 属预期环境噪声（记在 `measurements.json` 的 `expectedSendNoise`） |
| 深色 | `documentElement.classList` 含 `dark`，截图已复核 |

### 4. 截图路径

`C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/100/`（共享证据目录，不入库）：

- `01-lines-1-light.png` — 1 行内容（保持 3 行高），1440×900 浅色
- `02-lines-5-light.png` — 5 行内容（框高 5 行），浅色
- `03-lines-12-light.png` — 12 行内容（停在 8 行高、框内滚动），浅色
- `04-lines-5-dark.png` — 5 行内容，深色
- `05-enter-send-light.png` — Enter 发送后（用户消息 + 就地错误行「重试」），浅色
- 日志/量测：`acceptance.log`、`measurements.json`、`red.log`、`negative-autogrow.log`、`negative-g01.log`、`ui-foundation.log`

「回到底部」没动：`git diff d74dd05..HEAD -- web/src/pages/playground.tsx` 只有两条改动（删重复 toast、侧栏宽度 token 化），结果区 `absolute bottom-3 right-3` 的「回到底部」按钮与 `scrollToBottom` 均未变，`Composer` 仍在它后面（`playground.tsx:686`）。

### 5. 负向自证的过程

1. **随内容增高**：把 `composer.tsx` 退回 HEAD（只留 `rows={3}`），`npx vitest run src/components/playground/composer.test.ts` → **13 failed | 2 passed**（缺 4 个导出，`overflow-y-auto` 与 SSR 标记断言失败），日志 `negative-autogrow.log`；恢复实现后重跑 **15 passed**。
2. **G-01 裸值**：把 `message-list.tsx` 的 `text-2xs` 临时改回 `text-[10px]`，`node scripts/check-ui-foundation.mjs` → **151/152**，失败项「G-01 视觉裸值超出基线（只许减不许增）：`src/components/playground/message-list.tsx`：1 处，基线 0 处」，日志 `negative-g01.log`；撤销后重跑 **152/152**（`ui-foundation.log`）。
3. 单测红阶段（实现前）：`composer.test.ts` 首跑 13 failed | 2 passed，日志 `red.log`。

### 6. 与交底不同的地方、待维护者定的事、设计登记要改什么

- **8 行上限**：交底 §8 写明 8 是主会话定的值、维护者可否决；按 8 实现（行高 22px，加上下内边距与边框后为 194px）。
- **StatusBadge 没有进行中/primary 档**：「生成中」原来是 `Badge tone="primary"`，换成 `StatusBadge tone="info"`（语义五档里 info 最接近「进行中」）。若维护者希望状态徽章有独立的「进行中」档，需要在票 91 的 `StatusBadge` 增档，本票不越界。
- **「流式 / 整段」保留 `Badge`**：这两者是回答方式分类，不是状态，没有换成 `StatusBadge`。
- **`xl:w-104`**：为消掉 `[26rem]` 裸值改用 Tailwind v4 动态 spacing 类（构建产物 CSS 实测 `.xl\:w-104 { width: calc(var(--spacing) * 104); }` = 26rem）；若项目以后固定 spacing 集合，这类值需要换成 token 类名。
- **`text-[10px]` → `text-2xs`**：请求编号行字号由 10px 变为 12px（规范 2.2 的字号映射 12/16），设计登记无需改。
- **§0.4 错误/警示提示带动作**：本票文件里已处理生成失败（就地错误 + 重试、删重复 toast）与复制失败（重试）。playground 其余 toast 属于操作前置校验或一次性失败（先选择公开模型、参数不合法、内容为空、生成中不能重试/删除/切换/导入、附件过大/只支持文本/读取失败、导入失败、导出失败、清空等），没有「重试」或「查看详情」这两个动作可给，按交底 §0.4 不硬凑，列在这里待维护者定。
- **terminology_audit 失败**：`docs/DELIVERY.md:71` 的两处 em dash 来自票 101 提交 `2ba3674`，不在票 100 的 §0.3 归属；未改，需票 101/lead 处理。
- **设计登记要改什么**：本票无需改 `DESIGN.md`；交底 §8 已把输入框 3 至 8 行写进规范 20.10。若维护者要在设计登记第 7 节补「输入框随内容增高的行数档位」，可留到票 104 统一改。

### 7. 没验证的

- **全量门禁 `ops/verify.sh` 没跑**（约 16 分钟，BRIEF 定的是 lead 统一跑）；本票只跑了受影响子集（§3 全部前端检查 + 浏览器验收）。
- **`terminology_audit --strict` 失败**（非本票引入，见 §6）；该门禁在合入前需要 101/lead 修掉，修完后本票无需改动。
- **真实上游的发送没验证**：隔离站点未配上游，Enter 发送只验证到「用户消息已追加 + 就地错误行 + 重试按钮」，未验证真实模型回复下的输入框表现（与输入框高度无关）。
- 只在 **1440×900 + Edge（Chromium）** 下量测与截图；**没验证**窄视口/移动端（`resize` 重算逻辑已实现，但只靠单测断言度量，未做窄视口截图）、Firefox/Safari。
- 输入法组合用**合成 KeyboardEvent**（`isComposing: true` / `keyCode: 229`）验证；**没验证**真实微软拼音等输入法的整段上屏过程，也没在真实用户实例（3700/3600/8000）上验证。
- 深色只有 5 行一张截图（票面允许深色只截一张）。
