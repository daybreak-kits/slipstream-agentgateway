# 79: 日志页显示收口（状态文案、重置按钮、金额精度、输出速度）

**What to build:** 日志页四处显示收口，都是用户直接看到的：

1. 状态筛选首项文案「全部」改为「全部响应状态」，让人知道它筛的是响应状态。
2. 「重置」从纯文字链变成看得出来的描边按钮。
3. 金额精度：单笔金额（表格与详情抽屉两处一致）最多 6 位小数并去掉末尾 0；均价与合计保持 2 位。现状是所有单笔都显示 2 位，导致 $0.01345 显示成 $0.01。
4. 新增「输出速度」列：形如 `42.3 t/s`，数据用契约里已有的吞吐字段（输出词元 ÷（请求耗时 − 首字耗时）），无可用值显示 `-`，默认可见、可隐藏并记住偏好，位置在耗时列之后。

做法与文件归属见实施交底 §2。

**Blocked by:** None (can start immediately)

**Status:** resolved (2026-12-05)

- [x] 状态筛选首项显示「全部响应状态」；「重置」是描边按钮
- [x] 13450 micro 的单笔显示为 $0.01345 而不是 $0.01；整分金额显示为 $0.01（无多余末尾零）
- [x] 均价 2 位、合计 2 位
- [x] 输出速度列显示 `42.3 t/s` 形，无吞吐时显示 `-`
- [x] 输出速度列可隐藏，刷新后偏好保持
- [x] 同一事件在表格与详情抽屉里的金额字符串完全一致

## 回执（2026-12-05）

已实现（提交见 w11/integration 的票 79 提交）：

- 文案：STATUS_OPTIONS 从 web/src/pages/logs.tsx 移到 web/src/components/logs/query.ts 导出，首项「全部响应状态」；页面与测试共用一处。
- 重置：variant=ghost 改 variant=outline。
- 金额：web/src/lib/format.ts 新增 fmtMoneyExact（micro/1e6 后最多 6 位小数、去尾零，负数符号在币种前，缺值 -），表格费用列两行与详情抽屉 MoneyCard 都用它；fmtMoneyAvg 由 4 位改 2 位（均价/汇总），合计仍 fmtMoney。
- 输出速度：新增 fmtThroughputRate（沿用 fmtThroughput 口径，后缀 t/s，无值 -）；表格新增 throughput 列，位于「耗时」之后、详情之前，meta 为 numeric/align:left，列设置沿用 storageKey=slipstream.cols.logs 故默认可见、隐藏后记住。
- 文档同步：docs/DESIGN-AUDIT.md 第 5 节数字口径（单笔 6 位去尾零 / 均值汇总 2 位 / 吞吐 t/s）、第 20 节工单 08 行。

证据：

- cd web && npx vitest run → 69 files / 513 tests 全绿；本票新增 16 个测试（format.test.ts +6、columns.test.ts +5、log-detail-drawer.test.ts +3、query.test.ts +2）。
- npx tsc --noEmit exit 0；改动文件 npx eslint exit 0。
- 断言覆盖：13450 micro → 0.01345 美元、整分 → 0.01、42.3 t/s、无吞吐 -、列顺序（…耗时,输出速度,详情）、抽屉与表格同字符串。
- 部署后浏览器复核（金额列/抽屉/输出速度列可见且可隐藏）留在整批 3700 验收时做。

## 补充（2026-12-05，用户在看板验收时顺带提的）

数值列顺序改为 **费用 → 词元 → 输出速度 → 耗时**（原为 …词元、费用、耗时、输出速度）。`buildLogColumns` 里 tokens 列从基础数组移到条件 money 之后统一 push（tokens、throughput、duration、actions），`LOG_COLUMN_LABELS` 同步重排；`columns.test.ts` 的列顺序断言与用例名同步更新。

部署 3700 实测表头：日期时间 / 模型 / 用户 / 密钥 / **费用 / 词元 / 输出速度 / 耗时** / 查看详情；首行金额 `$0.069733`（6 位去尾零）、输出速度 `286 t/s`；`/logs` 主容器 836/836 一屏。截图 `.scratch/shots/logs-order.png`。
