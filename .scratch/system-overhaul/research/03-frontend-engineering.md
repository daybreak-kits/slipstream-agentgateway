# 03 · 前端工程质量、包体与运行性能审计

> 研究票 R03；只读审计 + Lead 预起的 3893 站点实测。术语按 `docs/GLOSSARY.md`；设计规范对照 `docs/DESIGN-AUDIT.md`。
> 测量脚本、原始 JSON、截图均在 `.scratch/system-overhaul/evidence/03-frontend-engineering/`。

## 结论

1. **P1** 首屏 4 个基础 chunk 原始 604 KB / gzip 204 KB，但用户平台对 `/assets/*` 与所有 API 响应均不发 `Content-Encoding`（单端口没有压缩中间件），实测每条路由线路传输 713 KB（404 页）至 1,692 KB（看板），gzip 门禁用不上；建议派 P1：在 ASGI 层加 GZip/Brotli。
2. **P1** 数据看板默认视图同时下载 echarts（437.9 KB）与 recharts（388.1 KB）两套图表库共 826 KB 原始，其中默认视图 `?tab=bar` 只渲染 recharts，echarts 仅在切到「分流」tab 才用；看板首屏线路合计 1,692 KB，是第二轻页面的 2.3 倍。
3. **P1** 首屏存在约 300 ms 的固定空窗：4 个壳层 API（`auth/me`/`auth/preferences`/`config/revisions?limit=1`/`system-status`）在 45–75 ms 并发发出并约 130 ms 完成，页面数据直到 370–400 ms 才发出，CDP trace 显示主线程 207–384 ms 空闲 176 ms；推断是 Vite 路由级动态 import 的模块解析/加载序列化，非数据串行等待，需进一步验证。
4. **P2** 全局 `QueryClient` 只设 `staleTime: 15s`、未设 `gcTime`，19 处调用点另写 15/30/60/300 s/Infinity 五档，`refetchOnWindowFocus: false` 虽关掉聚焦风暴但缓存口径散乱；实测同页并发 API 4–9 个，未见重取风暴。
5. **P2** 类型表面很干净：AST 统计 254 个生产文件 `any` 0 个、`@ts-ignore` / `@ts-expect-error` 0 个、非空断言 29 个（13 处在 mock fixtures）、类型断言 186 个；但 `types.ts` 59 个手写 wire 类型与 `generated/contract.ts` 96 个生成类型并存，已至少 5 处字段级重复。
6. **P2** 只有一个 `ErrorBoundary` 且包在 AppShell 整页外层，`app.tsx` 27 条路由没有逐页边界；渲染异常时全站 `main` 区一起被替换成「页面渲染失败」，与「只倒这一页」的注释不符。
7. **P2** 会话 TTL 为 12 h（`api/src/l01_core/settings.py:105`），前端 `useDirtyGuard` 只在 beforeunload 与捕获 `<a>` 点击时拦截；请求层收到 401 直接 `window.location.assign("/login?next=…")`，不触发 beforeunload 守卫也不发确认，未保存编辑会静默丢失。
8. **P2** 零引用/死代码：`components/ui/time-range-picker.tsx`（302 行，含 `react-day-picker`/`Calendar`/`lib/time-range.ts` 一条链）从 `main.tsx` 静态不可达；`react-hook-form` 在依赖里但 254 个生产文件零 import；`StatCard` 兼容薄壳无任何调用者。
9. **P2** 225 个 vitest 用例全部通过，但测试集中在 lib/chat、control-plane、纯函数；19 个 `pages/*.tsx` 页面组件 0 个单测；浏览器验收脚本只在手动/本地命令里，不在 `verify_web.sh` 的门禁链上。
10. **P3** 静态隐患：`main.tsx` 对 `#root` 用 `!` 非空断言；模型试验 SSE 有手动 stop / Esc abort，但组件卸载时没有 abort 当前流；`hover-info`、`combobox` 的定时器与监听有配对清理，未发现明显泄漏点。

## 发现清单

| ID | 严重度 | 目标标签 | 现象 | 证据 | 根因 | 建议方向 | 置信度 |
|---|---|---|---|---|---|---|---|
| R03-001 | P1 | 性能 | 生产构建静态资源与 API 响应未压缩：10 条路由线路合计 713–1,692 KB/冷加载，`/dashboard` 1,692 KB 为最重 | `curl -D - http://127.0.0.1:3893/assets/index-BqR1MD4x.js` 响应头无 `Content-Encoding`/`content-length: 172163`；`api/src/l06_api/spa.py:54` 仅 `StaticFiles`，`app.py:73-75` 无 GZip 中间件；`chunk-table.txt` | 单端口部署只做缓存头（`spa.py:62-67` immutable），没挂压缩中间件；`check-bundle.mjs` 用 gzip 测算（204 KB）与线上真实传输脱节 | 在 FastAPI 加 `GZipMiddleware(minimum_size=1024)` 或前置反向代理 `gzip on`；加一条实测响应头门禁并校准包体预算 | 高（一手响应头 + 源码） |
| R03-002 | P1 | 性能 | `/dashboard` 冷加载同时下载 echarts 437.9 KB + recharts 388.1 KB（原始 826 KB），默认 `?tab=bar` 视图不渲染 echarts | `perf-routes-v2.json` `/dashboard` rep1 timeline；`web/src/components/dashboard/trend-panel.tsx:1-12` import recharts，`:23` import FlowChart，`flow-chart.tsx:3-6` import echarts；`pages/dashboard.tsx:30` 与 `report-types.ts:24-25` 默认 view=`bar`；`perf-routes-v2.json` 默认视图 canvas=0 / recharts svg=1 | `TrendPanel` 静态 import `FlowChart`，vite 把 echarts 提进同一路由 chunk 图，默认 tab 也要下载 | 把 FlowChart 改成 `lazy()` + 条件挂载（只 `isFlow` 时加载），或统一到一套图表库；保留 `echarts` 独立 chunk 门禁 | 高（实测 + 源码） |
| R03-003 | P1 | 性能 / 可诊断 | 首屏壳层 API 结束后有 300 ms 空窗才发页面数据：auth/me 45 ms 起、壳层 API 130 ms 结束、页面数据 370–400 ms 起；主线程 207–384 ms 空闲 176 ms | `perf-routes-v2.json` 各路由 `authMe`/`firstPageDataAtMs`；`fetch-trace.mjs` 页面内 fetch 包装输出；`trace-logs.json`+`trace-gap.mjs` 主线程间隙；`dom-milestones.mjs` 显示 main-box 70 ms、页面标题/表格 390 ms 同时出现 | **推断**：React `lazy()` 的 27 条路由 chunk 在壳层 API 等待期间才开始加载/解析（chunk 加载结束与首个页面请求间相差约 230 ms），Vite 动态 import 解析序列化造成空窗；未做成因实证，需进一步用 `ResourceTiming` 与 module graph 验证 | 将当前路由 chunk 用 `modulepreload` 提前发起（或入口静态 import 当前路由）、减少 chunk 扇出（20–40 个/路由）；复测空窗是否消失 | 中（现象确定，根因为推断，已给验证办法） |
| R03-004 | P2 | 性能 / 整齐 | React Query 缓存口径散乱：全局 `staleTime: 15s` 未设 `gcTime`，19 处手写 15/30/60/300 s/Infinity；无轮询，`refetchOnWindowFocus:false` 生效 | `web/src/main.tsx:12-17`；`grep -rn staleTime web/src` 输出（`ts-stats.txt` 之外的 `staleTime` 清单）；`perf-routes-v2.json` 各路由 API 4–9 个无重复 | 缺少 `queryKeys.ts` 与默认缓存策略分层；每个页面各写一份 | 建立 query-options 工厂（list/detail/静态字典三档 staleTime+gcTime），逐页迁移；补一条“禁止裸写 staleTime”的 lint | 高（源码） |
| R03-005 | P2 | 整齐 / 上手 | `any` 0 但类型断言 186 个、非空断言 29 个；`types.ts` 59 个手写 wire 类型与 `generated/contract.ts` 96 个生成类型并存，至少 5 处字段级重复 | `ts-stats.json`（AST 精确统计）及 `ts-stats.txt`；`types.ts:300` `ConfigRevision` ≡ `contract:ConfigRevisionOut`（10 字段一致）、`types.ts:110 ModelParameters` ≡ `contract:MyModelParameters` 等；R04 票 R04-07 已独立得出同一结论 | 后端多数路由未声明 `response_model`，`gen_ts.py` 只能生成 components.schemas；前端保留手写兜底 | 给核心列表/详情补 `response_model` 后删手写类型、留 re-export；断言可按文件分批收紧 | 高（AST 统计 + 交叉引用 R04-07） |
| R03-006 | P2 | 稳定 | 只有一个 ErrorBoundary 包在 AppShell 外层，不是逐路由；渲染异常会把整页 shell 一起替换 | `web/src/components/error-boundary.tsx:13-35` 注释「路由级兜底：只倒这一页」；`web/src/components/layout/app-shell.tsx:84-90` 是唯一使用处，包住整个 `<Outlet/>`；`app.tsx:20-46` 27 条路由无边界 | 注释与实现不符：实际边界在 Outlet 外层，`key={location.pathname}` 的页面容器也在边界内 | 把 `<ErrorBoundary>` 下沉到 `renderRoute()` 包住每个 `<Page/>`，保留 AppShell 外层再兜底；补一条渲染抛错验收 | 高（源码） |
| R03-007 | P2 | 稳定 | 会话 12 h 到期后 401 直接跳登录，未保存编辑静默丢失；`useDirtyGuard` 拦不到 `location.assign` | `api/src/l01_core/settings.py:105` `session_ttl_seconds: int = 43_200 # 12h`；`http-adapter.ts:157-163,214-218` 401 分支 `window.location.assign("/login?next=…")`；`use-dirty-guard.tsx:20-49` 仅 beforeunload/`<a>` click；5 个页面接线（public-model-editor/upstream-prices/gateway-policies/ops_settings/upstream_detail） | 401 跳转在请求层，不知页面脏状态；脏守卫只在用户主动离开时触发 | 401 前由请求层发 `r03:session-expiring` 事件，脏页注册后弹「会话已过期，未保存修改将丢失」确认再跳；或定期续期/延长 TTL（需与后端票裁决） | 高（源码路径） |
| R03-008 | P2 | 整齐 | 死代码与零引用依赖：`ui/time-range-picker.tsx` 302 行从入口不可达（连带 `lib/time-range.ts` 多数导出、`react-day-picker`/`Calendar`），`react-hook-form` 生产文件零 import，`StatCard` 兼容壳零调用 | `dead-modules.mjs`/`dead-modules.txt`：254 个生产模块，2 个不可达；`unused-deps.txt`：`react-hook-form` 0 files；`stat-card.tsx:140-163` 仅自身使用 | 旧版时间选择器/表单库随重构退役但文件与声明未清 | 删除死文件与依赖声明；把 `lib/time-range.ts` 仍被 `quick-start.tsx:24` 使用的 `formatIntervalDateTime` 单独保留 | 高（可达性分析 + 依赖扫描） |
| R03-009 | P2 | 可诊断 / 上手 | 225 个 vitest 用例全绿但页面组件 0 覆盖；浏览器验收脚本不在自动门禁链 | `npm test` 输出 23 files/225 tests passed；`find pages -name '*.test.*'` 0；`ops/checks/verify_web.sh` 只跑 tsc/eslint/route-audit，`npm test` 只在 `package.json:13` 脚本里；README 的验收命令是手工步骤 | 测试基建偏 lib 层，UI 回归靠人工脚本 | 把 `npm test` 与 2–3 条关键浏览器路径（登录→看板→日志）接进 CI；先给错误边界、401 脏守卫、SSE 卸载三个补丁补用例 | 高（一手测试输出 + 脚本） |
| R03-010 | P2 | 性能 | 日志筛选竞态无法在真实网络上复现：节流 60 KB/s 下两次查询间隔 60 ms 仍都返回 200 且无 abort；当前表格显示最后一次结果（`glm`），未见旧响应覆盖，但无主动防竞态机制 | `race-throttle.mjs` 输出：两次请求 2643/2768 ms 起、均 200、aborts=[]，最终 21 行含 `glm` 不含 `llama`；`pages/logs.tsx:115-142` 只有 `keepPreviousData`，未传 signal 给 `queryFn` 以外取消；`http-adapter.ts:177-183` 有 AbortController 透传 | React Query 对同 key 旧请求有去重/忽略机制，风险被掩盖而非消除；一旦换成手写 fetch 或跨 key 会暴露 | 在 `queryFn` 中把 `signal` 传给 `controlPlane.logs.list`（代码已有该参数），补一条“最后一次筛选生效”的浏览器用例 | 中（实测未复现，推断为潜在竞态） |
| R03-011 | P3 | 稳定 | 模型试验 SSE 有 stop/Esc abort，但组件卸载未 abort 当前流；`main.tsx:19` 对 `#root` 非空断言 | `pages/playground.tsx:114,274,414,444-447`（abort 仅在 stop/Esc），无卸载时 `abortRef.current?.abort()` 的 effect；`main.tsx:19` `getElementById("root")!` | 流生命周期与组件生命周期未绑定，卸载后 async finally 仍 setState | 加 `useEffect(() => () => abortRef.current?.abort(), [])`；`#root` 用显式空检查 | 高（源码） |

## 专项测量

### 1. 首屏 chunk 表（`web/dist/.vite/manifest.json` + `check-bundle.mjs`）

- `node web/scripts/check-bundle.mjs --json` → **PASS**，首包 gzip **204 KB**、chunk **80** 个、echarts 独立按需 148.2 KB。
- 首包 4 JS + 1 CSS：`index-BqR1MD4x.js` 168.1 KB raw / 52 KB gzip；`react-vendor` 256 KB / 81.3 KB；`radix` 150.1 KB / 45.8 KB；`ui-vendor` 27.9 KB / 8.8 KB；`index.css` 85.7 KB。原始合计 688 KB → gzip 204 KB（压缩比 29.7%）。
- 演示数据**未进生产包**：dist 全部 JS 中 `MOCK_ALL_PERMISSIONS` / `adm_mock` / `open.bigmodel.cn` / `VITE_MOCK` / `report-fixtures` 均 0 命中；`index.ts:17-20` 的 `import.meta.env.VITE_MOCK` 构建期常量折叠生效，`memory/fixtures.ts`（1,146 行）只在测试/VITE_MOCK 构建出现。
- 构建版本信息：`vite.config.ts:14-22` 注入 `<meta name="app-version" content="0.1.0">`，`dist/index.html` 已含。
- 静态资源：`logo-v10-contrast.svg` 8.3 KB、`favicon.svg` 226 B，`index.html` 内联反闪烁脚本（localStorage `slipstream.theme` + `prefers-color-scheme`）；`spa.py:62-67` 对 `assets/*` 给 `max-age=31536000, immutable`，`index.html` 给 `no-store`。

**逐路由 chunk 组成（rep1，原始 KB，CDP `Network.loadingFinished.encodedDataLength`）**：

| 路由 | 请求数 | API 请求 | 基础 chunk 数 | 基础 JS (KB) | 路由 chunk 数 | 路由 JS (KB) | JS 合计 (KB) | CSS (KB) | API 响应 (KB) | 线路合计 (KB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `/` | 31 | 8 | 4 | 603.6 | 15 | 29.2 | 632.8 | 86.1 | 5.0 | 743 |
| `/dashboard` | 36 | 7 | 4 | 603.6 | 21 | 974.6 | 1,578.2 | 86.1 | 8.5 | 1,692 |
| `/logs` | 45 | 9 | 4 | 603.6 | 28 | 220.4 | 824 | 86.1 | 51.4 | 980 |
| `/models` | 53 | 9 | 4 | 603.6 | 36 | 160.9 | 764.5 | 86.1 | 22.8 | 893 |
| `/upstreams` | 36 | 5 | 4 | 603.6 | 23 | 109.5 | 713.1 | 86.1 | 3.9 | 822 |
| `/pricing` | 43 | 8 | 4 | 603.6 | 27 | 91.6 | 695.2 | 86.1 | 45.0 | 845 |
| `/playground` | 32 | 7 | 4 | 603.6 | 17 | 80.4 | 684 | 86.1 | 36.9 | 826 |
| `/users` | 45 | 7 | 4 | 603.6 | 30 | 135.7 | 739.3 | 86.1 | 8.6 | 853 |
| `/settings/profile` | 23 | 4 | 4 | 603.6 | 11 | 29.3 | 632.9 | 86.1 | 2.4 | 741 |
| `/r03-no-such-page`（404） | 13 | 4 | 4 | 603.6 | 1 | 1.3 | 604.9 | 86.1 | 2.4 | 713 |

源数据：`chunk-table.txt`、`perf-routes-v2.json`。**每个页面都要重下 604 KB 基础 chunk**：测量脚本每次重复用新 context 且 CDP `Network.setCacheDisabled(true)`，即模拟「清缓存的冷加载」；生产环境 `assets/*` 带 immutable 缓存头，二次访问不会重下。

### 2. 逐路由性能表（22 条路由 × 3 次重复取中位数，冷缓存）

浏览器：Edge `msedge` channel headless，视口 1440×900；每次重复新 BrowserContext + `Network.setCacheDisabled(true)`；传输体积用 CDP `encodedDataLength`；长任务用 PerformanceObserver `long-animation-frame`（LoAF，本机 Edge 的 `longtask` 条目不投递，v1 的「长任务 0」为假阴性）。完整表见 `perf-routes-v2-summary.md`，摘要：

| 路由 | main 有内容 (ms) | FCP (ms) | LCP (ms) | 请求数 | API 请求 | 线路合计 (KB) | LoAF 数 / 阻塞 (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `/` | 445 | 124 | 532 | 31 | 8 | 743 | 0 / 0 |
| `/dashboard` | 384 | 116 | 564 | 36 | 7 | 1,692 | 2 / 4 |
| `/logs` | 419 | 128 | 596 | 45 | 9 | 980 | 1 / 0 |
| `/models` | 393 | 100 | 484 | 53 | 9 | 893 | 0 / 0 |
| `/upstreams` | 407 | 136 | 136 | 36 | 5 | 822 | 0 / 0 |
| `/pricing` | 403 | 104 | 504 | 43 | 8 | 845 | 0 / 0 |
| `/playground` | 424 | 132 | 500 | 32 | 7 | 826 | 0 / 0 |
| `/users` | 382 | 120 | 452 | 45 | 7 | 853 | 0 / 0 |
| `/settings/profile` | 379 | 76 | 104 | 23 | 4 | 741 | 0 / 0 |
| `/r03-no-such-page` | 383 | 441 | 23 | 13 | 4 | 713 | 0 / 0 |

> LCP 出现 `NaN` 的路由已从表中剔除（浏览器该帧未产出 LCP 条目）；LoAF 只有看板 2 次、累计阻塞 4 ms，主线程负担轻。

**首屏请求瀑布（4 条典型路由，rep1，ms 相对导航开始）**：

| 路由 | auth/me | auth/preferences | config/revisions?limit=1 | system-status | 首个页面数据请求 |
| --- | --- | --- | --- | --- | --- |
| `/` | 45→56 | 69→129 | 70→134 | 71→129 | 370 `/admin/health` |
| `/dashboard` | 62→68 | 76→136 | 77→138 | 77→134 | 379 `/admin/reports/heatmap` |
| `/logs` | 65→72 | 84→163 | 84→166 | 84→171 | 401 `/admin/logs` |
| `/users` | 54→61 | 74→184 | 74→186 | 75→185 | 377 `/admin/users/tree` |

**没有**「先取当前用户 → 再取权限 → 再取页面数据」的串行等待：4 个壳层请求在 45–85 ms 同时发出、壳层 API 在 130–186 ms 全部结束；权限查询复用同一 `auth/me`（`PermissionsProvider` 与 `ProtectedRoute` 同 key）。空窗在「壳层 API 结束 → 页面模块加载完成」之间（R03-003）。
**请求数膨胀**：`/models` 53 请求、`/logs` 45、`/users` 45，其中 `/models` 40 个 JS chunk（含 `status-icon` 33.9 KB、`models` 56.6 KB）——Vite 扇出过细（`-1` 等小 chunk 仅几百 B），但没有串行请求链。

### 3. 交互与竞态实测

- **SPA 客户端导航**：12 条侧栏导航每次点击到首个页面数据请求发出 70–179 ms（首次访问含 chunk 加载），稳定后多数 70–95 ms；完整见 `interaction-trace.json` 的 `spaNav`。
- **日志翻页**：默认 7 天窗口只有 29 条 → 分页按钮禁用（**实测缺陷候选**：用户看不到第 2 页是因为数据不足，非代码错误）；切「近 30 天」后 226 条 / 5 页，点「下一页」正常，每页 50 行。
- **大页尺寸**：从 50 切到 200，`/admin/logs?page_size=200` 返回 200 行，页面渲染 200 行；无卡顿报错（`interaction-v2.json`）。
- **快速切换筛选竞态**：分别在无节流与 CDP 节流 60 KB/s 下连点两次查询（间隔 20–60 ms），两次请求均返回 200、无 AbortError，表格最终显示**最后一次**筛选（含 `glm`、不含 `llama`，21 行）。React Query 当前行为正确，但没有显式取消旧请求（`queryFn` 未把 `signal` 传给 `logs.list`），属于防御缺口而非已复现 bug（R03-010）。
- **图表实例**：默认看板 canvas=0 / recharts SVG=1；`?tab=flow` canvas=1 / recharts SVG=0 / 阶段轴=1；3 次「看板→上游→看板」整页往返后 canvas 仍为 1（无累积）；窗口从 1440 改 1000 后 canvas 从 1,332 px 收缩到 902 px，`ResizeObserver` 生效（`flow-chart.tsx:236-237`）。**echarts 的 dispose 路径在卸载 effect 里（`flow-chart.tsx:255-260`），未见泄漏**。
- **console**：仅登录页探测 `auth/me` 产生的 1 条 401（浏览器通用资源错误，属预期），无 pageerror。

### 4. `any` 与断言分布表（AST 精确统计，`ts-stats.mjs`，排除测试）

| 类别 | 数量 | Top 文件 |
| --- | ---: | --- |
| `any` 类型标注 | **0** | — |
| `@ts-ignore` / `@ts-expect-error` | **0 / 0** | — |
| `eslint-disable` | 1 | `lib/control-plane/memory/fixtures.ts:2`（`prefer-const`，演示状态） |
| 非空断言 `x!` | 29 | `memory/fixtures.ts` 11、`dashboard/heatmap.tsx` 5、`pricing/table.tsx` 2、`keys-panel.tsx` 2、`memory/report-fixtures.ts` 2、`main.tsx` 1 等 |
| 类型断言 `as T` | 186 | `memory-adapter.ts` 12、`data-table.tsx` 10、`pages/models.tsx` 10、`lib/chat/params.ts` 9、`http-adapter.ts` 8 等 |

### 5. 大文件表（>500 行，非测试）

| 行数 | 文件 | 职责 |
| ---: | --- | --- |
| 1,146 | `lib/control-plane/memory/fixtures.ts` | 全站演示数据（生产包已摇掉） |
| 1,074 | `pages/models.tsx` | 上游模型 + 公开模型两个 Tab、成员编排、批量操作 → 明显过载 |
| 1,032 | `components/transforms/transforms-editor.tsx` | 改写规则编辑器（7 种 op / 8 种条件） |
| 845 | `components/pricing/upstream-prices.tsx` | 上游价目表 + 批量改价 + 导入导出 |
| 811 | `lib/control-plane/memory-adapter.ts` | 内存适配器（生产包已摇掉） |
| 753 | `generated/contract.ts` | 生成契约（不应人工拆） |
| 739 | `components/upstreams/keys-panel.tsx` | 上游密钥面板 |
| 714 | `lib/control-plane/http-adapter.ts` | HTTP 请求层 + 15 个域的实现（可拆） |
| 714 | `pages/logs.tsx` | 日志筛选 + 表格 + 详情抽屉 |
| 709 | `pages/playground.tsx` | 模型试验全屏工具 + SSE + 会话持久化 |
| 677 | `components/governance/gateway-policies/policies-tab.tsx` | 网关策略编辑 |
| 657 | `lib/control-plane/memory/report-fixtures.ts` | 演示报表（已摇掉） |

> 完整 23 个文件见 `ts-stats.txt`「超过 500 行的文件」段。

### 6. localStorage 键清单

`slipstream.theme`、`slipstream.sidebar_collapsed`、`slipstream.notifications.v1`、`slipstream.status_notice.pushed`、`slipstream.playground.sessions.v1`、`slipstream.playground.recentModels.v1`、`slipstream.cols.<page>`（logs/models/upstreams/audits/roles/users/client-keys/config-revisions/pricing/upstream-models 等）。用途：主题、侧栏折叠、通知历史（≤50 条）、状态提醒去重、会话（≤200 条）、最近模型、列显隐。`index.html` 反闪烁脚本直接读 `slipstream.theme`；`lib/theme.ts:55-66` 有 `matchMedia` 与自定义事件监听的配对清理；未发现无界增长的键。

### 7. 健壮性/结构核对

- **请求层**：`http-adapter.ts:103` 默认 30 s 超时；`:177-185` AbortController 透传；`:214-218` 401 跳登录；`:27-31` `queryRetry` 4xx 不重试、5xx/网络错误最多 1 次；`:131-155` 查询失败进通知中心去重、写操作 toast。
- **表单**：全站用 react-hook-form 之外的自管 state（该依赖零使用）；提交防重复靠 `isPending` disabled（`ui/dialog.tsx` 统一提交中防重复 + 焦点陷阱，DESIGN-AUDIT §1.2），未见幂等 token/请求指纹。
- **SSE**：`lib/chat/sse.ts` 解析健壮（半帧缓冲、坏 JSON 忽略），页面有 stop/Esc abort，卸载未 abort（R03-011）；站点无基座网关，模型试验返回 503（预期），未做功能审计。
- **ESLint/TS/Prettier**：`tsconfig.json:16-22` 开 `strict`/`noUnusedLocals`/`noUnusedParameters`/`noUncheckedIndexedAccess`/`verbatimModuleSyntax`；`eslint.config.js` 用 typescript-eslint recommended + react-hooks，仅 `react-refresh/only-export-components` 为 warn；prettier 只在 `package.json:15` 的手动脚本里，`verify_web.sh` 不含格式检查。
- **测试覆盖**：vitest 23 文件 / 225 用例 2.39 s 全绿；集中在 `lib/chat`、`lib/control-plane`、`lib/transforms`、`lib/pricing` 与纯函数；页面组件 0 测试。

## 可立即执行的小修

1. **加压缩中间件**（R03-001）：`api/src/l06_api/app.py` 加 `app.add_middleware(GZipMiddleware, minimum_size=1024)`，一条改动把每条路由线路体积从 700–1,700 KB 压到与 gzip 预算（首包 204 KB）接近；不必改前端。
2. **把 FlowChart 改条件 lazy**（R03-002）：`trend-panel.tsx` 的 `import { FlowChart }` 改 `lazy(() => import("./flow-chart"))` 并只在 `isFlow` 时挂载；默认看板不再下载 437.9 KB echarts。
3. **删死文件与无用依赖**（R03-008）：删 `components/ui/time-range-picker.tsx`（302 行）与 `react-hook-form` 声明，保留 `lib/time-range.ts` 中 `quick-start.tsx:24` 用的 `formatIntervalDateTime`。
4. **ErrorBoundary 下沉**（R03-006）：`app.tsx:49-53` 的 `renderRoute` 里用 `<ErrorBoundary>` 包 `<Page/>`，使注释与行为一致，改动小、无契约变化。
5. **卸载时 abort SSE**（R03-011）：`pages/playground.tsx` 加 `useEffect(() => () => abortRef.current?.abort(), [])`。
6. **401 前提示脏页**（R03-007）：请求层 401 分支在跳转前 `window.dispatchEvent(new Event("r03:session-expiring"))`，5 个使用 `useDirtyGuard` 的页面注册监听弹确认；不改 API。
7. **统一 staleTime**（R03-004）：在 `main.tsx` 设 `gcTime: 5 * 60_000` 并新增 `queryOptions` 工厂，逐页迁移手写值。

## 待用户裁决

1. **压缩方式**：GZipMiddleware（改动最小、全站生效）vs 前置 nginx/Envoy 压缩（可缓存预压缩、需部署改动）。推荐前者先落地，再用实测响应头确认。
2. **`auth/preferences` + `config/revisions?limit=1` + `system-status` 三个壳层 API**：是否在 `auth/me` 返回后串行发起（现在 4 个同时发，但 `config/revisions` 在 3893 站点 60–110 ms 才返回，拖慢壳层稳定时间）？推荐合并为一个 `GET /admin/bootstrap` 返回三项，或让非关键项延后到页面数据之后。
3. **图表库收敛**：echarts 只用于分流桑基图、recharts 用于趋势，是否统一到 echarts（可借 `sankey` + `line/bar`）以省掉 388 KB recharts？推荐收敛到 echarts（已引入、功能覆盖），但需评估趋势面板 500 行重构成本。
4. **会话到期策略**：12 h 到期前弹续期提示（需后端 token 刷新支持）vs 到期时脏页确认后跳登录（前端可独立做）。推荐先做后者；前者若要，联动后端票。
5. **测试门禁强度**：是否把 `npm test` 与浏览器 smoke 接进 `verify_web.sh` / CI？推荐先接 vitest（2.4 s，成本低），浏览器 smoke 等有稳定隔离站点后再接。

## 局限与未覆盖

- **性能测量站点无基座网关**：模型试验/模型测试返回 503 属预期，未做 SSE 真实流性能、中断/错误路径实测；结论来自源码。
- **根因 R03-003 为推断**：已用 fetch trace + CDP trace 定位到空窗，但未逐 chunk 证明是 Vite 动态 import 解析还是 React Suspense commit 阶段；给出验证办法（预加载当前路由 chunk 复测）。
- **冷缓存口径**：所有逐路由表用「新 context + 禁用缓存」，与真实二次访问（assets immutable）不同；已说明。
- **长任务口径**：本机 Edge headless 不投递 `longtask` 条目，改用 LoAF；数字不能直接与其他浏览器的 Long Task 口径比较。
- **未跑全量 pytest**（R08 统一跑），也未跑 `npm run build`（会覆盖其他票使用的 `web/dist`）；`check-bundle.mjs` 只读现有产物。
- **未做视觉/设计规范审计**（`docs/DESIGN-AUDIT.md` 的 token、布局、术语门禁由其他票覆盖）；本票只在包体与加载层面对照它。
- **静态统计覆盖范围**：`any`/断言/大文件只统计 `web/src` 非测试文件；`grep` 和 AST 两种口径的 `any` 结果均为 0，非空计数不含 `!==` 等运算符（AST 精确）。

## 证据索引

### 主要脚本与输出（均在 `evidence/03-frontend-engineering/`）

| 文件 | 用途 |
| --- | --- |
| `check-bundle.json` | `node web/scripts/check-bundle.mjs --json` 结果：PASS / 首包 204 KB / 80 chunk / echarts 148.2 KB |
| `perf-routes-v2.mjs` / `perf-routes-v2.json` / `perf-routes-v2-summary.md` | 22 路由 × 3 次冷加载，CDP 真实传输字节 + LoAF |
| `perf-routes.mjs` / `perf-routes.json` | v1 测量（resourceTiming 口径，因 crossorigin 少算体积，保留作对照） |
| `fetch-trace.mjs` / `dom-milestones.mjs` / `trace-gap.mjs` / `trace-logs.json` | 首屏空窗定位：fetch 调用时刻、DOM 里程碑、CDP 主线程 trace |
| `profile-gap.mjs` / `profile-logs.cpuprofile` | CPU profile（空窗期主线程 93.6% idle，排除 CPU 计算瓶颈） |
| `interact-trace.mjs` / `interaction-v2.json` | SPA 导航、翻页、每页行数、筛选竞态、图表 resize/泄漏 |
| `shots.mjs` / `shot-*.png`（5 张） | 看板默认/分流、日志、模型管理、模型试验截图 |
| `ts-stats.mjs` / `ts-stats.json` / `ts-stats.txt` | AST 精确 any/断言/大文件统计 |
| `dead-modules.mjs` / `dead-modules.txt` | 从 main.tsx 出发的 import 可达性分析 |
| `unused-deps.mjs` / `unused-deps.txt` | web/package.json 依赖在 src 的 import 扫描 |
| `chunk-table.txt` | 逐路由 chunk 组成表 |
| `cookies.txt` | 3893 站点登录 cookie（仅 curl 用，本地文件） |

### 起过的进程与端口

- **浏览器**：`playwright-core` + Edge channel `msedge` headless，均由脚本 `browser.close()` 关闭；未起常驻浏览器进程。
- **端口**：仅请求 Lead 预起的 **127.0.0.1:3893**（管理台 + API），未请求 3700/3600/8000，未起新端口，未跑 docker。
- **会话**：脚本内登录 admin/admin12345，cookie 仅存于证据目录 `cookies.txt`；未改数据库/仓库文件。
- 收尾核验：`git status --short --untracked-files=no` 无输出（无已跟踪文件改动）；证据目录以外无写入。

### 运行过的命令（可复跑）

```bash
ROOT=C:/Users/microsoft/worksapce/webdev/slipstream-agentgateway
node $ROOT/web/scripts/check-bundle.mjs --json
node $ROOT/.scratch/system-overhaul/evidence/03-frontend-engineering/perf-routes-v2.mjs
node $ROOT/.scratch/system-overhaul/evidence/03-frontend-engineering/ts-stats.mjs
node $ROOT/.scratch/system-overhaul/evidence/03-frontend-engineering/dead-modules.mjs
node $ROOT/.scratch/system-overhaul/evidence/03-frontend-engineering/unused-deps.mjs
cd $ROOT/web && npm test
curl -D - -o /dev/null -H "Accept-Encoding: gzip" http://127.0.0.1:3893/assets/index-BqR1MD4x.js
curl -s -D - -o /dev/null -b evidence/03-frontend-engineering/cookies.txt "http://127.0.0.1:3893/admin/logs?query=&page_size=50&offset=0&sort=started_at&order=desc"
```

---

## Lead 复核补记（2026-11-23）

- **已复核属实**：主 chunk 无 `Content-Encoding`（带 `Accept-Encoding: gzip, br` 请求仍回 172163 字节，gzip 后 53067 字节）；接口响应同样不压缩；应用内无任何压缩中间件；看板 chunk 静态同时引入 `echarts-*.js` 与 `recharts-*.js`；主 chunk 也引入了 echarts chunk。
- **更正一处**：专项测量第 1 节「`spa.py:62-67` 对 `assets/*` 给 `max-age=31536000, immutable`」不成立。`mount_web_console` 先用 `app.mount("/assets", StaticFiles(...))` 挂载了资源目录，`/assets/*` 请求由挂载点处理，不会进入 `@app.get("/{full_path:path}")` 的兜底路由；兜底里那段按 `assets/` 前缀设置 immutable 缓存头的代码是走不到的死路径。实测 `GET /assets/index-*.js` 的响应没有 `Cache-Control` 头，只有 `last-modified` 与 `etag`。带哈希的静态资源因此拿不到长缓存，回访要逐个重新验证。建议方向不变（加压缩中间件），另加一条：把缓存头补到静态资源挂载点，或删掉兜底里的死分支。

## 勘误（2026-11-25 核对全部材料时）

- 「localStorage 键名」一段引的 `web/src/lib/theme.ts:55-66` 不对：`slipstream.theme` 这个键在第 3 行（`THEME_STORAGE_KEY`），55 至 66 行是监听系统主题与主题变更事件的两段 `useEffect`。
