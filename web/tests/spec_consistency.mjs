#!/usr/bin/env node
/**
 * v4.3 规范治理与项目采用一致性门禁。
 *
 * 真源是用户提供的 docs/FRONTEND-SPEC-V4.3.md 与项目登记 DESIGN.md；旧 v4.2.2 文件已被替代，不恢复。
 * 本脚本只检查结构与已声明事实，不替代浏览器验收，也不声称业务代码已全部合规：
 *   1. 通用规范的版本、GOV 定义、红线集合、条款 ID 唯一性与 M/D/R 级别；
 *   2. ERR/FB/ARC/PERF/QA 的关键分级在定稿中保持不变；
 *   3. DESIGN 明确采用 v4.3、声明任务型控制台，保留 21 条旧例逐条处置并给出旧新版本对照；
 *   4. DESIGN 的有效例外不自动续期，执行台账覆盖全部 39 条 M，并如实列出未关闭/未验证项；
 *   5. AGENTS、README、CONTRIBUTING 与相关门禁/验收脚本指向 v4.3 正式副本，不再引用被替代的旧规范。
 *
 * 用法：node web/tests/spec_consistency.mjs
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SPEC_REL = "docs/FRONTEND-SPEC-V4.3.md";
const specPath = join(repoRoot, SPEC_REL);
const oldSpecPath = join(repoRoot, "docs/UI-DESIGN-SPEC.md");
const designPath = join(repoRoot, "DESIGN.md");

const M_IDS = [
  "GOV-01", "GOV-02", "GOV-03", "GOV-04",
  "IA-01", "IA-06",
  "DES-01", "DES-05", "DES-07",
  "VIZ-05",
  "LAY-10", "LAY-11", "LAY-12", "LAY-20", "LAY-21", "LAY-22", "LAY-23", "LAY-27",
  "INT-01", "INT-02", "INT-03", "INT-07", "INT-10",
  "FB-04", "FB-05", "FB-07", "FB-13",
  "ERR-01", "ERR-03", "ERR-04", "ERR-05",
  "RWD-01",
  "ARC-01", "ARC-04", "ARC-05", "ARC-09",
  "QA-01", "QA-03", "QA-04",
];
const D_IDS = [
  "GOV-05", "CLR-01", "TYP-01", "TYP-02",
  "IA-02", "IA-03", "IA-04", "IA-05", "IA-07", "IA-08",
  "DES-02", "DES-03", "DES-04", "DES-06", "DES-08",
  "VIZ-01", "VIZ-02", "VIZ-03", "VIZ-04",
  "LAY-01", "LAY-02", "LAY-03", "LAY-04", "LAY-05", "LAY-06", "LAY-07", "LAY-08", "LAY-09",
  "LAY-13", "LAY-14", "LAY-15", "LAY-16", "LAY-17", "LAY-18", "LAY-24", "LAY-25", "LAY-26", "LAY-28", "LAY-29", "LAY-30",
  "HDR-01", "HDR-02", "HDR-03",
  "INT-04", "INT-05", "INT-06", "INT-08", "INT-09", "INT-11", "INT-12",
  "FB-01", "FB-02", "FB-03", "FB-06", "FB-10", "FB-11", "FB-12",
  "ERR-02", "ERR-06", "ERR-07",
  "RWD-02", "RWD-03", "RWD-04",
  "ARC-02", "ARC-03", "ARC-06", "ARC-07", "ARC-08", "ARC-10", "ARC-11",
  "PERF-01", "PERF-02", "PERF-03", "PERF-04", "PERF-05", "PERF-06", "PERF-07", "PERF-08",
  "QA-02", "QA-05", "QA-06", "QA-07", "QA-08",
];
const R_IDS = ["IA-09", "PERF-09"];
const RED_IDS = ["RED-01", "RED-02", "RED-03", "RED-04", "RED-05", "RED-06", "RED-07"];
const LEGACY_E_IDS = Array.from({ length: 21 }, (_, index) => "E-" + String(index + 1).padStart(2, "0"));
const ALLOWED_DISPOSITIONS = new Set(["未关闭（红线冲突）", "已关闭（迁移原语）", "退役", "转 D 项目取值"]);

function fail(message) {
  throw new Error(message);
}

function section(text, heading, nextHeading) {
  const start = text.indexOf(heading);
  if (start < 0) fail("找不到小节标题：" + heading);
  const end = nextHeading === null ? text.length : text.indexOf(nextHeading, start + heading.length);
  if (end < 0) fail("找不到小节结束标记：" + nextHeading);
  return text.slice(start, end);
}

function tableCells(line) {
  return line.split("|").slice(1, -1).map((cell) => cell.trim());
}

function read(rel) {
  const full = join(repoRoot, rel);
  if (!existsSync(full)) fail("缺少文件：" + rel);
  return readFileSync(full, "utf8");
}

const checks = [];
const check = (name, ok) => checks.push([name, Boolean(ok)]);

if (!existsSync(specPath)) fail("缺少现行规范：" + SPEC_REL);
if (!existsSync(designPath)) fail("缺少项目登记：DESIGN.md");
const spec = readFileSync(specPath, "utf8");
const design = readFileSync(designPath, "utf8");

/* ---------- 1. 通用规范：版本、治理与条款注册表 ---------- */
check("规范标题是《前端通用规范》v4.3 定稿", /^# 前端通用规范（v4\.3 定稿）$/m.test(spec));
check("旧版 docs/UI-DESIGN-SPEC.md 保持删除，不再作为真源", !existsSync(oldSpecPath));
const levels = section(spec, "### 0.1 ", "### 0.2 ");
check("0.1 定义 M/D/R 三档及偏离方式", ["**M 必须**", "**D 默认**", "**R 建议**", "登记例外", "不说明就照此做", "项目 `DESIGN.md` 写明取值与原因"].every((part) => levels.includes(part)));
check("0.1 声明第 2 章取值表与 11.1 技术表按 D 级", levels.includes("第 2 章取值表与第 11.1 技术表一律按 D 级"));
const governance = section(spec, "## 0. ", "## 1. ");
check("GOV-01 优先级链保持完整", governance.includes("| GOV-01 | M | 优先级：红线 > 项目例外 > 项目 `DESIGN.md` > 本规范 > 组件库默认 > 页面自定义 |"));
check("GOV-02 五要素与代码旁编号保持完整", ["条款 ID、位置、原因、负责人、日期、复查期限", "代码旁标注例外编号"].every((part) => governance.includes(part)));
check("GOV-03 一规则一出处、引用 ID 不复制正文", governance.includes("一条规则只在一处定义") && governance.includes("不复制正文"));
check("GOV-04 条款 ID 不复用，废止须留编号与替代项", governance.includes("条款 ID 不复用；废止条款保留编号并注明替代项"));
check("GOV-05 项目声明版本且升级给旧新对照", governance.includes("| GOV-05 | D |") && governance.includes("项目声明所用版本，升级时给出旧新对照"));
check("红线章节明确不接受例外", spec.includes("### 0.3 红线（不接受例外）"));
const redSection = section(spec, "### 0.3 红线（不接受例外）", "### 0.4 ");
const redRows = redSection.split(/\r?\n/).filter((line) => /^\| RED-\d+ \|/.test(line));
check("红线恰为 RED-01 至 RED-07 且无重复", redRows.length === RED_IDS.length && redRows.every((line, index) => tableCells(line)[0] === RED_IDS[index]));

const clauseRows = [...spec.matchAll(/^\| ([A-Z]+-\d+) \| (M|D|R) \| ([^\n]+) \|$/gm)].map((match) => ({
  id: match[1],
  level: match[2],
  rule: match[3].trim(),
}));
const clauseMap = new Map(clauseRows.map((row) => [row.id, row]));
const actualIds = clauseRows.map((row) => row.id);
const actualM = actualIds.filter((id) => clauseMap.get(id).level === "M");
const actualD = actualIds.filter((id) => clauseMap.get(id).level === "D");
const actualR = actualIds.filter((id) => clauseMap.get(id).level === "R");
check("条款 ID 全文唯一", clauseMap.size === clauseRows.length && new Set(actualIds).size === clauseRows.length);
check("条款注册表共 124 条（39 M、83 D、2 R），加 7 条红线共 131 个唯一 ID", clauseRows.length === 124 && actualM.length === M_IDS.length && actualD.length === D_IDS.length && actualR.length === R_IDS.length && new Set([...actualIds, ...redRows.map((line) => tableCells(line)[0])]).size === 131);
check("全部 M 条款集合与 v4.3 登记一致", M_IDS.length === actualM.length && M_IDS.every((id) => actualM.includes(id)));
check("全部 D 条款集合与 v4.3 登记一致", D_IDS.length === actualD.length && D_IDS.every((id) => actualD.includes(id)));
check("全部 R 条款集合与 v4.3 登记一致", R_IDS.length === actualR.length && R_IDS.every((id) => actualR.includes(id)));
check("每条条款正文非空且没有重复 ID 复用为多级", clauseRows.every((row) => row.rule.length > 0) && !RED_IDS.some((id) => clauseMap.has(id)));
check("GOV 五条分级保持 4 M + 1 D", ["GOV-01", "GOV-02", "GOV-03", "GOV-04"].every((id) => clauseMap.get(id)?.level === "M") && clauseMap.get("GOV-05")?.level === "D");

/* ---------- 2. 关键治理/风险/质量分级不能被误改 ---------- */
for (const [ids, level, label] of [
  [["ARC-01", "ARC-04", "ARC-05", "ARC-09"], "M", "ARC 架构红线"],
  [["ARC-02", "ARC-03", "ARC-06", "ARC-07", "ARC-08", "ARC-10", "ARC-11"], "D", "ARC 默认项"],
  [["ERR-01", "ERR-03", "ERR-04", "ERR-05"], "M", "ERR 容错硬约束"],
  [["FB-04", "FB-05", "FB-07", "FB-13"], "M", "反馈硬约束"],
  [["QA-01", "QA-03", "QA-04"], "M", "验收硬约束"],
  [["QA-02", "QA-05", "QA-06", "QA-07", "QA-08"], "D", "验收默认项"],
  [["PERF-01", "PERF-02", "PERF-03", "PERF-04", "PERF-05", "PERF-06", "PERF-07", "PERF-08"], "D", "性能默认项"],
  [["PERF-09"], "R", "性能建议项"],
]) {
  check(`${label}分级保持 ${level}`, ids.every((id) => clauseMap.get(id)?.level === level));
}
check("ERR-01 L2 默认焦点在取消，L3 管理操作影响线上流量等须输入指定词", spec.includes("L2 不可撤销或批量") && spec.includes("默认焦点在“取消”") && spec.includes("L3 管理操作影响线上流量、资金、权限或大范围数据") && spec.includes("输入指定词确认"));
check("ERR-01 定性仍覆盖技术上可回退但影响大的 L3", clauseMap.get("ERR-01")?.rule.includes("技术上可回退但影响大的仍按 L3"));
check("FB-13 刷新失败要求保留旧数据并标明可能过期", clauseMap.get("FB-13")?.rule.includes("保留旧数据，标明可能过期"));
check("QA-01/QA-04 要求实际渲染截图与键盘主任务", clauseMap.get("QA-01")?.rule.includes("实际渲染检查，附截图") && clauseMap.get("QA-04")?.rule.includes("用键盘走完主任务"));
check("ARC-11 要求至少页头、筛选工具条、数据表、四态容器", clauseMap.get("ARC-11")?.rule.includes("页头、筛选工具条、数据表、四态容器"));

/* ---------- 3. DESIGN 采用声明、必需登记与旧例迁移 ---------- */
check("DESIGN 明确采用 v4.3 且指向 docs/FRONTEND-SPEC-V4.3.md", design.includes("采用《前端通用规范》v4.3") && design.includes("`docs/FRONTEND-SPEC-V4.3.md`"));
check("DESIGN 保留 v4.2.2 至 v4.3 的升级旧新对照", design.includes("## 23. v4.3 升级登记与旧新对照") && design.includes("v4.2.2 至 v4.3"));
check("DESIGN 不再声明采用旧版规范或以被删文件为准", !design.includes("采用《Web 界面设计与开发规范》通用版 v2.1") && !design.includes("以本仓库的 `docs/UI-DESIGN-SPEC.md` 为准"));
check("DESIGN 声明任务型（管理控制台）", design.includes("页面类型：任务型（管理控制台）"));
check("DESIGN 明确不是全合规宣告", design.includes("不是全合规宣告"));
check("DESIGN 写明 GOV-01 完整优先级", design.includes("红线 > 项目例外 > 项目 `DESIGN.md` > 通用规范 > 组件库默认 > 页面自定义"));
const designS1 = section(design, "## 1. ", "## 2. ");
check("IA-01 页面表含 19 条路由且列齐页面、任务、主操作、权限", designS1.includes("| 页面 | 路径 | 主要任务 | 主操作 | 所需权限或入口条件 |") && designS1.split(/\r?\n/).filter((line) => /^\| .* \| \`[\/*]/.test(line)).length === 19);
check("高频任务首轮清单明确未实测", designS1.includes("前 5 个高频任务") && designS1.includes("尚无真实使用频率埋点"));
const designS2 = section(design, "## 2. ", "## 3. ");
check("Token 登记包含 A11Y-02 专用控件边界、取值与真实现状", designS2.includes("--color-control-border") && designS2.includes("A11Y-02") && designS2.includes("#7c8798") && /M (?:未关闭|已整改|已验证)/.test(designS2));
check("DESIGN 登记 D 级技术偏离而非宣称旧栈一致", design.includes("存量项目不为对齐而迁移") && design.includes("已记录的 D 级技术偏离"));
const designS8 = section(design, "## 8. ", "## 9. ");
check("确认清单按 ERR-01 写 L2 与 L3 两类", designS8.includes("普通确认（L2") && designS8.includes("强确认（L3") && designS8.includes("ERR-01"));
check("L3 明确包含保存网关策略输入下发与回滚输入回滚", designS8.includes("保存网关策略") && designS8.includes("输入「下发」") && designS8.includes("输入「回滚」"));
check("L3 规则覆盖资金调整与角色权限变更", designS8.includes("资金调整") && designS8.includes("角色权限变更") && designS8.includes("L3"));
check("旧单条删除直接执行政策未在确认清单复活", !designS8.includes("误点即生效的风险保留") && !designS8.includes("这四类不升级普通确认") && designS8.includes("旧版“单条删除直接执行”的项目政策已废止"));

const designS19 = section(design, "## 19. ", "## 20. ");
const migrationRows = designS19.split(/\r?\n/).filter((line) => /^\| E-\d{2} \|/.test(line)).map(tableCells);
const migrationIds = migrationRows.map((row) => row[0]);
check("旧例迁移表保留 E-01 至 E-21 共 21 条且不重复", migrationRows.length === 21 && new Set(migrationIds).size === 21 && LEGACY_E_IDS.every((id) => migrationIds.includes(id)));
check("每条例外迁移行四列齐全且处置属于允许集合", migrationRows.every((row) => row.length === 4 && row.every((cell) => cell.length > 0) && ALLOWED_DISPOSITIONS.has(row[2])));
const disposition = new Map(migrationRows.map((row) => [row[0], row[2]]));
check("E-01、E-05、E-06、E-07 只能保持未关闭或随迁移原语关闭，不得续期或降为 D", ["E-01", "E-05", "E-06", "E-07"].every((id) => ["未关闭（红线冲突）", "已关闭（迁移原语）"].includes(disposition.get(id))));
check("本版有效例外明确为 0，旧例外不自动续期", designS19.includes("本版重新登记的有效例外：0 条") && designS19.includes("全部退出有效例外集合"));
check("不再称旧常量或旧项目做法为现行例外", !design.includes("可直接执行（可逆，或影响面小到不值得打断）") && !design.includes("维护者已定：下表的差异只登记，不对齐"));

/* ---------- 4. 执行台账真实、完整、可追踪 ---------- */
const designS22 = section(design, "## 22. ", "## 23. ");
check("执行台账覆盖全部 39 条 M", M_IDS.every((id) => designS22.includes(id)));
const ledgerRows = designS22.split(/\r?\n/).filter((line) => /^\| [A-Z]+-\d+/.test(line)).map(tableCells);
check("执行台账每行三列齐全且状态与证据非空", ledgerRows.length >= 15 && ledgerRows.every((row) => row.length === 3 && row.every((cell) => cell.length > 0)));
check("执行台账不是全绿清单，至少真实标出未关闭、违反或未验证", /未关闭|违反|未验证/.test(designS22));
check("交接要求对关闭项给证据，对未关闭项不得美化", design.includes("关闭上表任何 M 项必须给实现位置、可失败检查与验证证据") && design.includes("未验证就继续标未验证"));
check("治理自检不把所有旧阻断检查误报为合规", design.includes("只证明存量行为，不证明 v4.3 全合规"));
check("交接要求未验证项继续标未验证", design.includes("未验证就继续标未验证"));
check("DESIGN 的当前条款引用包含来源、性能、验收三类新 ID", ["GOV-", "RED-", "ARC-", "PERF-", "QA-"].every((prefix) => design.includes(prefix + "0")));

/* ---------- 5. 活跃入口与配套门禁已切到新规范 ---------- */
for (const rel of ["AGENTS.md", "README.md", "CONTRIBUTING.md", "web/tests/terminology_audit.mjs", "web/tests/acceptance/ui_layout_regression.mjs"]) {
  const text = read(rel);
  check(`${rel} 指向现行规范且不再引用被替代的旧路径`, text.includes("FRONTEND-SPEC-V4.3.md") && !text.includes("docs/FRONTEND-SPEC.md") && !text.includes("UI-DESIGN-SPEC.md"));
}
const terminology = read("web/tests/terminology_audit.mjs");
check("术语门禁只扫描 v4.3 现行规范，不列已删除旧规范", terminology.includes('"docs/FRONTEND-SPEC-V4.3.md"') && !terminology.includes('"docs/FRONTEND-SPEC.md"') && !terminology.includes('"docs/UI-DESIGN-SPEC.md"'));
check("术语门禁对用户定稿仅窄豁免破折号并拒绝缺失现行正文", terminology.includes('["docs/FRONTEND-SPEC-V4.3.md", new Set(["docs-em-dash"])]') && terminology.includes('if (exemptRules?.has(rule.id)) continue;') && terminology.includes('throw new Error("缺少现行规范正文：" + rel') );

const failed = checks.filter(([, ok]) => !ok);
for (const [name, ok] of checks) console.log((ok ? "PASS " : "FAIL ") + name);
if (failed.length > 0) fail("v4.3 规范治理一致性失败：" + failed.map(([name]) => name).join("；"));
console.log("v4.3 规范治理一致：" + checks.length + " 项断言通过");
