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
 * 用法：node ops/checks/spec_consistency.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const specPath = join(repoRoot, "docs/UI-DESIGN-SPEC.md");

const CHAIN = "红线 > 已登记的例外 > 组件库默认 > 页面自定义";
const RED_LINE = "0.3 的八条红线不接受例外";
const TIER_REF = "规则档与默认值档的例外按 0.2 的分档处理";

function section(text, heading, nextHeading) {
  const start = text.indexOf(heading);
  if (start < 0) throw new Error("规范里找不到小节：" + heading);
  const end = text.indexOf(nextHeading, start);
  if (end < 0) throw new Error("规范里找不到小节结束标记：" + nextHeading);
  return text.slice(start, end);
}

const spec = readFileSync(specPath, "utf8");
const s02 = section(spec, "### 0.2 ", "### 0.3 ");
const s06 = section(spec, "### 0.6 ", "### 0.7 ");

const checks = [
  ["0.2 写出优先级链", s02.includes(CHAIN)],
  ["0.6 写出优先级链", s06.includes(CHAIN)],
  ["0.2 写明红线不接受例外", s02.includes(RED_LINE)],
  ["0.6 写明红线不接受例外", s06.includes(RED_LINE)],
  ["0.6 把规则档与默认值档的例外指向 0.2 的分档", s06.includes(TIER_REF)],
];

const failed = checks.filter(([, ok]) => !ok);
for (const [name, ok] of checks) console.log((ok ? "PASS " : "FAIL ") + name);
if (failed.length > 0) {
  throw new Error("规范 0.2 与 0.6 的口径不一致：" + failed.map(([name]) => name).join("；"));
}
console.log("规范 0.2 与 0.6 口径一致：" + checks.length + " 项断言通过");
