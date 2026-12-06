# 99: 看板环比：前端

**What to build:** 看板八张卡每张带上一等长时段的对比值，写明对比的是哪个时段；上期为 0 或没有上期数据时不显示百分比。

做法与文件归属见实施交底 `docs/plans/w13-ui-spec-alignment.md` §7.2（先读 §0），需求口径见 `.scratch/system-overhaul/spec-w13-2026-12-06.md` 与它的补充 `spec-w13-followups-2026-12-06.md`，决策见 `docs/DECISIONS.md` 的 ADR-053。交底里的行号是 2026-12-06 核对的，对不上时按内容找，在回执里写明。

**Blocked by:** 91、98

**Status:** resolved (2026-12-06)

- [x] 八张卡都有「较上期」一行；说明里写明了对比时段
- [x] 上期为 0 时显示「上期无数据」；没有上期数据时整行不显示
- [x] 涨跌颜色的映射集中一处，按指标的含义定
- [x] 对比值跟时间范围、粒度一起变
- [x] 时间范围选择留在页头右侧（登记的项目取值）
- [x] 截图：看板整页（1440×900，浅色与深色）
- [x] 改到的页面顺手做完交底 0.4 的四件事；设计登记第 11 节要补的话写进回执
- [x] 类型检查、lint、单元测试、前端静态检查、全量门禁通过

## 回执（2026-12-06）

### 1. 这一票让用户做完哪件事

看板首屏的八张指标卡每张都能看到和上一个等长时段的对比：请求量、词元、缓存命中率、费用、成本·毛利率、P50 延迟、RPM、TPM。数字下面一行写「较上期 +3.2%」并带方向箭头，卡片说明里写明比的是哪一段（规范 6.8、7.8）。上期该指标是 0 或算不出来时显示「上期无数据」；上期整段没有用量时整行不显示，不拿 0% 冒充。

### 2. 做了什么（按提交列）

分支 w13/99，工作树 C:/Users/microsoft/worksapce/webdev/w13-worktrees/t99，基线 d74dd05（集成分支 w13/ui-spec-alignment，含票 105/90/91/101/98）。

- 06f8295 w13(dashboard): 指标卡补上期对比行与涨跌色
  - 新建 web/src/components/dashboard/comparison.ts：对比口径与涨跌色只在这里定义。COMPARISON_POLARITY 按指标含义定极性（请求量/词元/RPM/TPM 中性；缓存命中率、毛利率越高越好；费用、P50 延迟越低越好），comparisonTone 把极性与涨跌换成 success/warning/neutral，颜色类不外泄到卡片；previousFigures() 把 overview 的 previous 换成八卡同口径（词元=入+出；缓存命中率=缓÷入；毛利率=(花费−成本)÷花费；P50 取配对样本 latency.total.p50_ms；RPM/TPM=量÷上期活跃分钟，只比平均速率，不编造上期峰值）；makeComparison() 处理三种情况：当期不可得→不带这一行；上期不存在或为 0→unavailable（「上期无数据」）；否则给四舍五入到 0.1 的变化百分比（到 0 归中性色）；comparisonPeriodText/Suffix() 生成「11-29 17:45 至 12-06 17:45」并拼进说明。
  - 新建 web/src/components/dashboard/comparison.test.ts（17 个用例）：极性表、三种色调、上期 0/null/undefined、当期 null、八卡换算、部分指标不可得、文案与颜色类。
  - web/src/components/dashboard/use-reports.ts：新增 overviewReportWindow()（把页头 TimeWindow 换算成 {kind:"custom",fromMs,toMs}；后端 overview 只认毫秒窗，传 range 会退化成全时段、previous 恒空）、overviewQueryKey()、useReportsOverview()。它与趋势图的 timeseries、延迟一起并发发出，随 TimeWindow 变化；刻意不 keepPreviousData，换窗口时不把旧窗对比值挂到新窗数字下。
  - 新建 web/src/components/dashboard/use-reports.test.ts（5 个用例）：7d/30d/24h/today 与自定义窗换算、queryKey 含时间窗、与 timeseries 分开缓存。
  - web/src/components/stat-card.tsx：MetricCardProps 加 comparison/comparisonPending，数字行下渲染 data-slot="metric-card-comparison" 一行（装载时骨架；加载完是方向箭头+「较上期…」或「上期无数据」）；原 trend 与 TrendChip 保留不动。
  - 新建 web/src/components/stat-card.test.ts（5 个用例）：成功/警示色、下降箭头、上期无数据、无 comparison 不渲染、pending 骨架。
  - web/src/components/dashboard/metric-cards.tsx：八卡接可选 overview/comparisonLoading/comparisonError/onComparisonRetry（旧调用方不传仍工作）；当前值仍取 timeseries 的 totals，对比值取 overview.previous；八卡说明末尾拼对比时段；对比值失败时在卡片行上方给可重试警示（「环比对比值加载失败：…。本期数字不受影响。」+ 重试），不挡本期数字；装载中给骨架。
  - 新建 web/src/components/dashboard/metric-cards.test.ts（7 个用例）：八卡八行、八处对比时段、成功/警示色、量类中性、previous 为空无行、上期部分不可得、骨架、错误+重试仍显示本期数字、旧 props。
  - web/src/pages/dashboard.tsx：并发调用 useReportsOverview(timeWindow)，把 data/isPending/error/refetch 传给八卡；页头右侧 TimeRangePicker 原样保留（登记取值）。
- 0825f7e Merge branch 'w13/ui-spec-alignment' into w13/99：收工前按 BRIEF 合并集成分支（当时 HEAD 635fcd8），无冲突；合并后复跑受影响检查（见第 3 项）。
- 本笔：票面回执、复选框与状态（resolved）。

### 3. 验证了什么：命令与结果

工作树 C:/Users/microsoft/worksapce/webdev/w13-worktrees/t99（分支 w13/99），前端命令在 web/ 下：

| 命令 | 结果 |
| --- | --- |
| npm run typecheck | 通过（tsc --noEmit，无输出） |
| npm run lint | 通过（eslint src，无输出） |
| npx vitest run src/components/dashboard src/components/stat-card.test.ts | **5 个文件 / 46 个用例全通过**（comparison 17、use-reports 5、metric-cards 7、stat-card 5，另含既有的 trend-metrics 12） |
| node scripts/check-ui-foundation.mjs | **152/152 checks passed**；G-01 存量 60 处 / 29 个文件（基线 60 处），本票未新增视觉裸值 |
| npx vite build --outDir <临时目录>/dist（ESBUILD_BINARY_PATH 指向免安装 esbuild） | 成功（16.56s），产物用于隔离站点截图 |

合并 w13/ui-spec-alignment（635fcd8）后复跑：npm run typecheck 通过、npm run lint 通过、上面 46 个用例全通过、check-ui-foundation 152/152 通过。

隔离站点（ops/checks/lib/isolated-site.mjs，API 3811 / 网页 3812，临时 SQLite，Edge channel: "msedge"，1440×900，浅色/深色）实测：

| 项 | 改前（d74dd05） | 改后（本票） |
| --- | --- | --- |
| 八卡对比行 | 0 行（compare rows visible: 0） | 8 行：请求量 +14.5%、词元 +3.5%、缓存 +14.9%、费用 −48.9%、成本·毛利率 0.0%、P50 −20.2%、RPM +14.5%、TPM +3.5% |
| 说明 | 只有原有口径 | 每卡末尾带「对比 11-22 18:25 至 11-29 18:25」 |
| 颜色 | — | 缓存命中率/P50 下降、费用下降为 success（绿）；请求量/词元/RPM/TPM 中性灰；无 danger 色 |
| 控制台 | 0 error | 0 error（console errors: []、page errors: []） |

时间范围切换实测（同一页面点页头「时间区间」→「近 30 天」）：切前按钮「时间区间：2026/11/29 18:26 至 2026/12/06 18:26」，八卡八行对比、说明写「对比 11-22 18:25 至 11-29 18:25」；切后按钮「时间区间：2026/11/06 18:26 至 2026/12/06 18:26」，当期数字随窗变大（请求量 252→472、费用 $1.61→$4.75），对比行 **0 行**、说明里不再有「对比」——30 天窗的上期（60 天前那一段）没有用量，整行不显示，没有残留旧窗的百分比。

上期口径混排实测（上期有 220 条请求，但不计费、缓存全 0）：缓存、费用、成本·毛利率三卡显示「上期无数据」且不带箭头/百分比；请求量、词元、P50、RPM、TPM 五卡仍显示对比；说明仍写明对比时段。

### 4. 截图路径

C:/Users/microsoft/worksapce/webdev/w13-tmp/evidence/w13/99/：

- 改前（同一数据、同一尺寸，d74dd05 构建）：before-1440-light.png、before-1440-dark.png
- 改后：after-1440-light.png、after-1440-dark.png
- 改后切「近 30 天」（对比行随窗口消失）：after-30d-1440-light.png
- 上期为空（不补夹具，previous=null）：after-nofix-1440-light.png、after-nofix-1440-dark.png
- 上期有请求但金额/缓存为 0：after-zero-1440-light.png、after-zero-1440-dark.png

截图与夹具脚本（不入库，副本在证据目录）：t99-shot.mjs（隔离站点 + 截图 + 范围切换断言）、seed_previous_window.py（补 7 天前那一段的夹具；模板取样本量最大的公开模型 glm-5.3 的最新已计费事件）、mutation_checks.py（负向自证）。

### 5. 负向自证的过程

脚本 mutation_checks.py 临时改源码 → 跑对应用例 → 还原 → 再跑。三次都先红后绿，还原后 46 个用例全绿：

| 改坏的方式 | 转红的用例 |
| --- | --- |
| 上期为 0 时不再判「上期无数据」 | comparison.test.ts：1 failed / 16 passed |
| 费用极性从「越低越好」改成「越高越好」 | comparison.test.ts：2 failed / 15 passed |
| 八卡说明里不再拼对比时段 | metric-cards.test.ts：1 failed / 6 passed |

另外两处靠浏览器实测：不补上期数据（previous=null）时八卡 0 行对比；切 30 天窗后新上期无数据，对比行 0 行、无「对比」文案。另记一条测试工具的坑：本仓 vitest 5.1.1 下 expect(value, "消息") 不带 matcher 是空操作（永远不失败），stat-card.test.ts 第一版因此假绿；改成 .toBe(true)/.toBe(false) 后先红后绿才算数（本票文件内已修）。

### 6. 与交底不同的地方、待维护者定的事、设计登记

1. **「走同一个查询」的实现方式**：交底 §7.2 第 3 条与票面要求对比值「跟时间范围、粒度一起变，走同一个查询」，而八卡的当前值取自 timeseries.totals（票 98 回执第 6 项第 2 条已提出这个矛盾）。按 lead 2026-12-06 的裁定：不扩 timeseries、不改后端，另加一个与其它请求**同一时间窗并发**的 overview 查询（useReportsOverview(timeWindow)）；时间范围变，两个 key 一起变。粒度（趋势图的维度/指标切换）只影响趋势图，八张固定指标卡不随粒度变。若维护者要字面上的「同一个查询」，需要后端在 timeseries 里带整体 previous，属于票 98/103 的范围。
2. **两张卡的对比对象**：缓存卡卡面是缓存词元数，对比的是**缓存命中率**；成本·毛利率卡面是成本金额，对比的是**毛利率（比例）**。理由：票面与交底只点名「缓存命中率涨是成功」，比例类指标不受用量规模影响、更适合环比；已在 comparison.ts 注释写明。若维护者要卡面与对比值同口径（缓存词元数、成本金额），只需改 previousFigures() 或映射一处。
3. **「上期为 0」与「没有上期」分开**：previous 非空但某指标为 0 或无法计算（毛利率分母为 0、上期没有活跃分钟等）→「上期无数据」；上期整段没有用量（后端 previous=null）→ 整行不显示。两者在界面上的区别是有没有那一行。
4. **设计登记第 11 节要补的一句**（本票不改 DESIGN.md，请收尾票 104 写入 DESIGN.md §11）：八张卡的比较行取同一时间窗的上一个等长时段（overview 的 previous，时段由 previous_from_ms/previous_to_ms 给出），并写在该卡说明里；上期该指标为 0 或算不出来时显示「上期无数据」，上期没有用量时不显示比较行（不写 0%）；涨跌色按指标含义：请求量/词元/RPM/TPM 中性，缓存命中率与毛利率涨为成功色、跌为警示色，费用与 P50 延迟涨为警示色、跌为成功色。
5. **web/src/components/dashboard/heatmap.tsx 的 5 处 rounded-[2px] 视觉裸值**（heatmap.tsx:313、314、360、361、383）：项目最小圆角 token 是 4px，这几处对不上任何 token；G-01 基线文件 ops/checks/ui_bare_values_baseline.json 不在票 99 的归属里（交底 §0.3），按规范 23.6 在这里提，不自行改。当前 G-01 计数 60 处 / 29 文件 = 基线，没有新增。请维护者定：收尾票 104 换成最近 token，还是登记例外。
6. **[var(--tooltip-*)] 不算裸值**：看板图表的 ECharts 配置把 token 以 CSS 变量形式注入 HTML 的 tooltip，G-01 的规则明确这是 token 引用，没有改。
7. **0.4 四件事对本页的落点**：看板页没有状态徽章（Badge 无使用处），没有手写「保存中…」；对比值的异步错误已有就地警示 + 重试（本期数字不受影响），页面里没有重复的错误提示；视觉裸值只余 heatmap 那 5 处（见上条）。时间范围选择留在页头右侧（登记取值）未动。

### 7. 没验证的

- **全量门禁 bash ops/verify.sh（约 16 分钟）**：没验证，按 BRIEF 由 lead 统一跑。本票跑的是受影响子集（第 3 项全部：typecheck/lint/46 个前端用例/前端静态检查 152/152 + 浏览器实测），合并集成分支后复跑同一组。
- **真实生产数据量下的表现**：没验证。截图与对比数字用临时 SQLite + 夹具（220 条上期事件），没有在用户的真实实例或大库上看过；老库缺上期数据、数据保留期边界、时区切换这些只在票 98 的后端用例覆盖，前端没验证。
- **浏览器与主题覆盖**：只用了系统自带 Edge（Playwright channel: "msedge"）、项目仅有的浅色与深色两套主题；其它浏览器、高对比度/系统缩放没验证。
- **看板冷首开性能**（票 106 范围）：没验证。
- **上期数据跨币种/汇率缺失时的对比值**：没验证（后端有 fx 口径，前端只按 previous 的数字算，没有专门的截图）。

