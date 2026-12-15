#!/usr/bin/env node
/**
 * 规范内部口径一致（规范 0.2 与 0.6；19.4 的 G-20）。
 *
 * 0.2 与 0.6 都在回答「谁优先、例外能不能覆盖」。两处一旦分叉，引用条款的
 * 工单就会各自引到不同的规则。本脚本只做结构核对，不复述规范正文：
 *   - 两节写出同一条优先级链：红线 > 已登记的例外 > 组件库默认 > 页面自定义；
 *   - 两节都写明 0.3 的八条红线不接受例外；
 *   - 0.6 指明规则档与默认值档的例外按 0.2 的分档处理，不另立一套。
 *
 * 票 168 补的五个缺口分支也在这里兜住（D1 数据少时的表格、D2 等高与空洞、
 * D3/D19 空状态图标、D4 19.2 最小集、D9 色板槽数）：分支被删、被改成
 * 「如果有」这类可选写法，或者 DESIGN.md 的取值/例外登记没跟上，都在这里变红。
 *
 * 用法：node ops/checks/spec_consistency.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const specPath = join(repoRoot, "docs/UI-DESIGN-SPEC.md");
const designPath = join(repoRoot, "DESIGN.md");

const CHAIN = "红线 > 已登记的例外 > 组件库默认 > 页面自定义";
const RED_LINE = "0.3 的八条红线不接受例外";
const TIER_REF = "规则档与默认值档的例外按 0.2 的分档处理";

function section(text, heading, nextHeading) {
  const start = text.indexOf(heading);
  if (start < 0) throw new Error("规范里找不到小节：" + heading);
  const end = nextHeading === null ? text.length : text.indexOf(nextHeading, start);
  if (end < 0) throw new Error("规范里找不到小节结束标记：" + nextHeading);
  return text.slice(start, end);
}

const spec = readFileSync(specPath, "utf8");
const design = readFileSync(designPath, "utf8");
const s02 = section(spec, "### 0.2 ", "### 0.3 ");
const s06 = section(spec, "### 0.6 ", "### 0.7 ");

const checks = [
  ["0.2 写出优先级链", s02.includes(CHAIN)],
  ["0.6 写出优先级链", s06.includes(CHAIN)],
  ["0.2 写明红线不接受例外", s02.includes(RED_LINE)],
  ["0.6 写明红线不接受例外", s06.includes(RED_LINE)],
  ["0.6 把规则档与默认值档的例外指向 0.2 的分档", s06.includes(TIER_REF)],
];

// —— 票 168：五个缺口分支（条款号写在断言名里，规则正文只在规范一处）——
const s25 = section(spec, "### 2.5 ", "### 2.6 ");
const s62 = section(spec, "### 6.2 ", "### 6.3 ");
const s65 = section(spec, "### 6.5 ", "### 6.6 ");
const s113 = section(spec, "### 11.3 ", "### 11.4 ");
const s192 = section(spec, "### 19.2 ", "### 19.3 ");
const ch25 = section(spec, "## 25. 变更记录", "## 附录 A：");
const design19 = section(design, "## 19. 例外登记", "## 20. 检查映射");
const design21 = section(design, "## 21. 原语差异与项目取值", null);

const gapChecks = [
  // D1：6.2 数据少时的表格高度分支，写死下限口径
  ["6.2 有「数据少时表格按内容高度」的分支", s62.includes("不足 10 行")],
  ["6.2 写明表体下限（表头 + 3 行）", s62.includes("表头 + 3 行")],
  // D2：6.5 等高与空洞的取舍顺序，且仍禁止固定高度压等高
  ["6.5 有「等高与空洞」的取舍顺序", s65.includes("等高与空洞的取舍顺序")],
  ["6.5 仍禁止固定高度压等高", s65.includes("固定 `height`")],
  // D3/D19：11.3 区分整页空态与卡片内小区域空态，豁免条件写死
  ["11.3 区分整页空态", s113.includes("整页空态")],
  ["11.3 区分卡片内小区域空态", s113.includes("卡片内小区域空态")],
  ["11.3 写死小区域豁免阈值", s113.includes("16rem")],
  // D4：19.2 最小集补齐五项
  ["19.2 最小集含分页", s192.includes("`Pagination`")],
  ["19.2 最小集含日期与范围选择", s192.includes("`DateRangePicker`")],
  ["19.2 最小集含列设置", s192.includes("`ColumnSettings`")],
  ["19.2 最小集含命令面板", s192.includes("`CommandPalette`")],
  ["19.2 最小集含面包屑", s192.includes("`Breadcrumb`")],
  // D9：2.5 色板槽数由项目定 + 超限合并规则
  ["2.5 写明槽数由项目定", s25.includes("色板槽数由项目定")],
  ["2.5 写明超限合并规则", s25.includes("「其他」")],
  // 变更记录与项目登记
  ["第 25 章登记第十一轮调整", ch25.includes("第十一轮调整（2026-12-15，票 168")],
  ["DESIGN.md 第 21 节登记 2.5 的槽数取值", design21.includes("2.5 色板槽数")],
  ["DESIGN.md 第 21 节登记 6.2 的少行口径", design21.includes("6.2 数据少时")],
  ["DESIGN.md 第 19 节登记表体空态例外", design19.includes("表体空态")],
  ["DESIGN.md 第 19 节登记填满模式表体例外", design19.includes("min-h-48")],
  ["DESIGN.md 第 19 节登记并排卡片空洞例外", design19.includes("policies-tab.tsx")],
  ["DESIGN.md 第 19 节登记面包屑内联例外", design19.includes("topbar.tsx")],
  ["DESIGN.md 第 19 节登记槽位取模例外", design19.includes("chart-theme.ts")],
];

checks.push(...gapChecks);

const failed = checks.filter(([, ok]) => !ok);
for (const [name, ok] of checks) console.log((ok ? "PASS " : "FAIL ") + name);
if (failed.length > 0) {
  throw new Error("规范口径不一致：" + failed.map(([name]) => name).join("；"));
}
console.log("规范口径一致：" + checks.length + " 项断言通过");
