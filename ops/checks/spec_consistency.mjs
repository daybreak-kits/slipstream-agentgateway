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
 * 票 169 的冗余收敛也在这里兜住（规范 0.6「同一件事只允许一个出处」、第 22 章）：
 *   - 第 22 章 22.1 至 22.6 的每一项只写条款号与证据类型，不复述规则原文；
 *   - 22 章引用的每个条款号在正文里都存在；
 *   - 全文没有跨章重复的整句（同一句话在两章各写一遍即违规）；
 *   - B1、B2、B4、B5、B8 的数值只在保留的那一节出现（8.1、15.3、17.4、4.4、2.4）。
 *
 * 票 168 补的五个缺口分支也在这里兜住（D1 数据少时的表格、D2 等高与空洞、
 * D3/D19 空状态图标、D4 19.2 最小集、D9 色板槽数）：分支被删、被改成
 * 「如果有」这类可选写法，或者 DESIGN.md 的取值/例外登记没跟上，都在这里变红。
 *
 * 用法：node ops/checks/spec_consistency.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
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
  const end =
    nextHeading === null ? text.length : text.indexOf(nextHeading, start);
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
  [
    "第 25 章登记第十一轮调整",
    ch25.includes("第十一轮调整（2026-12-15，票 168"),
  ],
  ["DESIGN.md 第 21 节登记 2.5 的槽数取值", design21.includes("2.5 色板槽数")],
  ["DESIGN.md 第 21 节登记 6.2 的少行口径", design21.includes("6.2 数据少时")],
  ["DESIGN.md 第 19 节登记表体空态例外", design19.includes("表体空态")],
  ["DESIGN.md 第 19 节登记填满模式表体例外", design19.includes("min-h-48")],
  [
    "DESIGN.md 第 19 节登记并排卡片空洞例外",
    design19.includes("policies-tab.tsx"),
  ],
  ["DESIGN.md 第 19 节登记面包屑内联例外", design19.includes("topbar.tsx")],
  ["DESIGN.md 第 19 节登记槽位取模例外", design19.includes("chart-theme.ts")],
];

// —— 票 171：登记缺口逐条有归属、例外表五项齐全、决策记录范围与实际一致 ——
const s10Start = design.indexOf("## 10. 表格与卡片");
const design10 =
  s10Start < 0
    ? ""
    : design.slice(s10Start, design.indexOf("## 11. 看板八卡", s10Start));
const s22Start = design.indexOf("## 22. SPEC-REVIEW 登记缺口的归属");
const s22 = s22Start < 0 ? "" : design.slice(s22Start);
const decisions = readFileSync(join(repoRoot, "docs/DECISIONS.md"), "utf8");
const adrCount = (decisions.match(/^## ADR-\d+ /gm) ?? []).length;

/** 表格行拆成单元格：按未转义的竖线拆（表格里的 \| 是正文）。 */
const isRule = (line) => cells(line).every((cell) => /^:?-{3,}:?$/.test(cell));
const cells = (line) =>
  line
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((cell) => cell.trim());

/** 第 22 节的表格：| 编号 | 落点 | */
const rows22 = s22
  .split("\n")
  .filter((line) => line.startsWith("| ") && !line.startsWith("| 编号") && !isRule(line))
  .map(cells);

/** 落点写成 §19 E-17 / §21.1 / §12（可带括号说明）。 */
function pointerExists(pointer) {
  const m = /^§(\d+(?:\.\d+)?)(?: (E-\d+))?/.exec(pointer);
  if (!m) return false;
  const head = m[1].includes(".") ? "### " + m[1] + " " : "## " + m[1] + ". ";
  if (!design.includes(head)) return false;
  if (m[2] && !design19.includes("| " + m[2] + " |")) return false;
  return true;
}

const severityRows19 = design19
  .split("\n")
  .filter((line) => line.startsWith("| E-"))
  .map(cells);

const gapOwners = [
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
  "F13",
  "F14",
  "F15",
  "F16",
  "I1",
  "I2",
  "I3",
  "I4",
];

const registryChecks = [
  [
    "第 22 节列出 F1 至 F16 与 I1 至 I4 共 20 条",
    gapOwners.every((id) => rows22.some(([key]) => key === id)),
  ],
  ["第 22 节没有多出的条目", rows22.length === gapOwners.length],
  [
    "第 22 节每条落点都指到存在的小节或例外编号",
    rows22.length > 0 &&
      rows22.every(([, to]) => {
        const pointers = (to ?? "").match(/§\d+(?:\.\d+)?(?: E-\d+)?/g) ?? [];
        return pointers.length > 0 && pointers.every(pointerExists);
      }),
  ],
  ["第 19 节例外表有编号列", design19.includes("| 编号 | 位置 |")],
  [
    "第 19 节每条例外都有 E-编号",
    severityRows19.length > 0 &&
      severityRows19.every((row) => /^E-\d+$/.test(row[0] ?? "")),
  ],
  [
    "第 19 节例外编号不重复",
    new Set(severityRows19.map((row) => row[0])).size === severityRows19.length,
  ],
  [
    "第 19 节每条例外五项齐全（位置、原因、负责人、日期、到期复查）",
    severityRows19.length > 0 &&
      severityRows19.every(
        (row) =>
          row.length === 6 && row.slice(1).every((cell) => cell.length > 0),
      ),
  ],
  [
    "决策记录首行的编号范围与实际条数一致",
    adrCount > 0 &&
      new RegExp("ADR-001(…|至)ADR-0" + String(adrCount).padStart(2, "0")).test(
        decisions.split("\n")[0],
      ),
  ],
  [
    "README 与 DELIVERY 的决策记录范围与实际条数一致",
    ["README.md", "docs/DELIVERY.md"].every((file) => {
      const line = readFileSync(join(repoRoot, file), "utf8")
        .split("\n")
        .find((l) => /ADR-001 至 ADR-\d+/.test(l));
      return (
        line !== undefined &&
        line.includes("ADR-001 至 ADR-0" + String(adrCount).padStart(2, "0"))
      );
    }),
  ],
  [
    "DESIGN.md 21.1 写明指标卡 6 列封顶后允许随视口变宽",
    design21.includes("指标卡维持 6 列封顶，允许随视口变宽"),
  ],
  [
    "DESIGN.md 10 节不再用代码注释代替例外登记",
    design10 !== "" &&
      !design10.includes("代码注释里写明") &&
      design10.includes("第 19 节"),
  ],
];

checks.push(...registryChecks);

checks.push(...gapChecks);

// —— 票 169：冗余收敛（B1–B10，规范 0.6 与第 22 章）——
const checklist = section(spec, "## 22. ", "### 22.7 ")
  .split("\n")
  .filter((line) => line.startsWith("- [ ] "));
const INDEX_LINE = /^- \[ \] [\d.、\s]+：\s*[^。]*$/;

// 章节号存在性：`## 5.` 或 `### 0.4 `
const hasClause = (n) =>
  new RegExp("^(?:## " + n.replace(/\./g, "\\.") + "\\.|### " + n.replace(/\./g, "\\.") + " )", "m").test(spec);
const cited = [
  ...new Set(
    checklist
      .flatMap((line) => line.replace(/^- \[ \] /, "").split("：")[0].match(/\d+(?:\.\d+)?/g) ?? []),
  ),
];

// 第 25 章是变更记录，会原样引用历史写法，不参与计数。
const body = spec.slice(0, spec.indexOf("## 25. "));
const s33 = section(spec, "### 3.3 ", "### 3.4 ");
const s07 = section(spec, "### 0.7 ", "### 0.8 ");

// —— 票 170：取值表（SPEC-REVIEW E 的 20 组写死取值只有一个出处）——
// 0.11 缺失时不抛错，让断言报红而不是脚本崩。
const VALUES_HEADING = "### 0.11 ";
const valuesStart = spec.indexOf(VALUES_HEADING);
const valuesEnd = valuesStart < 0 ? -1 : spec.indexOf("\n## 1. ", valuesStart);
const values =
  valuesStart < 0 ? "" : spec.slice(valuesStart, valuesEnd < 0 ? spec.length : valuesEnd);
const s01 = section(spec, "### 0.1 ", "### 0.2 ");
const s92 = section(spec, "### 9.2 ", "### 9.3 ");
const s141 = section(spec, "### 14.1 ", "### 14.2 ");
const s151 = section(spec, "### 15.1 ", "### 15.2 ");
const s201 = section(spec, "### 20.1 ", "### 20.2 ");
const s202 = section(spec, "### 20.2 ", "### 20.3 ");
const s32 = section(spec, "### 3.2 ", "### 3.3 ");

const dedupChecks = [
  ["22.1–22.6 的每一项只写条款号与证据类型", checklist.length > 0 && checklist.every((line) => INDEX_LINE.test(line))],
  ["22 章引用的条款号都在正文里存在", cited.length > 0 && cited.every(hasClause)],
  ["B1 点击预算只在 8.1", countOf(body, "4 次点击") === 1],
  ["B2 热区数值不再用无空格的 24×24 / 44×44 复述", !body.includes("24×24") && !body.includes("44×44")],
  ["B4 搜索防抖只在 17.4", countOf(body, "防抖 250 至 300ms") === 1],
  ["B5 行长像素只在取值表", countOf(body, "680") === 1 && values.includes("680 至 760")],
  ["B5 3.2 与 20.2 不写像素行长", !s32.includes("680") && !s202.includes("680")],
  ["B6/B10 0.7 只指向 23.1 与 23.3", s07.includes("23.1") && s07.includes("23.3") && !s07.includes("token 与组件")],
  ["B7 20.1 不重复通用取值", !/\d+px/.test(s201)],
  ["B8 15.1 只指向 2.4", s151.includes("2.4") && !s151.includes("4.5:1")],
];

// 跨章重复的整句：同一句话在两张不同的章里各写一遍，就是两个出处。
const duplicated = findCrossChapterDuplicates(spec);
dedupChecks.push(["全文没有跨章重复的整句", duplicated.length === 0]);

checks.push(...dedupChecks);
if (duplicated.length > 0) {
  for (const [sentence, places] of duplicated) console.log("重复：" + places.join("、") + " → " + sentence);
}

// —— 票 170：20 组取值只有一个出处（规范 0.6 与 0.11、19.4 的 G-20）——
// single：该值在正文只出现一次，且落在 0.11 的取值表里；
// gone：旧写法已从正文消失（区间改单值、按百分比现算的退场时长）；
// homeNot：原小节里的旧表头或旧行已搬走，原小节改为指向 0.11。
const VALUE_GROUPS = [
  { id: 1, clause: "2.2", home: ["### 2.2 ", "### 2.3 "], single: ["#667085"], homeNot: ["#f8fafc", "`--primary-soft`"], rows: 14 },
  { id: 2, clause: "2.3", home: ["### 2.3 ", "### 2.4 "], single: ["#dcfce7"], homeNot: ["#fee2e2", "| neutral（中性/停用/未知）"], rows: 6 },
  { id: 3, clause: "2.5", home: ["### 2.5 ", "### 2.6 "], single: ["`chart-slot-count`"], homeNot: ["6 槽"], rows: 2 },
  { id: 4, clause: "3.1", home: ["### 3.1 ", "### 3.2 "], single: ["`font-mono`"], homeNot: ["JetBrains Mono", "Noto Sans SC"], rows: 3 },
  { id: 5, clause: "3.2", home: ["### 3.2 ", "### 3.3 "], single: ["60 / 64"], homeNot: ["| `text-base` | 14 / 22 |", "48 / 52"], gone: ["12 至 24", "16 至 60"], rows: 12 },
  { id: 6, clause: "4.1", home: ["### 4.1 ", "### 4.2 "], single: ["0, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128"], homeNot: ["| 图标与文字 | 6 至 8 |", "| 卡片内边距 | 16（紧凑）/ 20 至 24（默认） |"], rows: 10 },
  { id: 7, clause: "4.2", home: ["### 4.2 ", "### 4.3 "], single: ["`control-coarse`"], homeNot: ["| `sm` | 32px |", "| `md`（默认） | 36px |"], rows: 5 },
  { id: 8, clause: "4.3", home: ["### 4.3 ", "### 4.4 "], single: ["`row-two-line`"], homeNot: ["| `dense` | 32px |", "| `default` | 40px |"], rows: 4 },
  { id: 9, clause: "4.4", home: ["### 4.4 ", "## 5. "], single: ["680 至 760"], homeNot: ["| 应用型 | 流式，不设上限，由外壳内边距约束 |", "1200 至 1280"], rows: 6 },
  { id: 10, clause: "5.1", home: ["### 5.1 ", "### 5.2 "], single: ["9999"], homeNot: ["| `radius-xs` | 4 |", "| `radius-lg` | 12 |"], rows: 7 },
  { id: 11, clause: "5.4", home: ["### 5.4 ", "## 6. "], single: ["| 80 |"], homeNot: ["| sticky | 10 |", "| modal | 60 |"], rows: 8 },
  { id: 12, clause: "6.1", home: ["### 6.1 ", "### 6.2 "], single: ["56 至 64px"], homeNot: ["240px", "< 768"], rows: 3 },
  { id: 13, clause: "6.7", home: ["### 6.7 ", "### 6.8 "], single: ["25、50、100、200"], homeNot: ["3 至 5 个", "最多 6 列"], rows: 5 },
  { id: 14, clause: "6.8", home: ["### 6.8 ", "## 7. "], single: ["5 至 9 张"], homeNot: ["首屏卡片 5 至 9 张"], rows: 2 },
  { id: 15, clause: "10.2", home: ["### 10.2 ", "### 10.3 "], single: ["3 至 4 秒"], homeNot: ["同时最多显示 **3 条**", "5 至 8 秒"], rows: 5 },
  { id: 16, clause: "15.5", home: ["### 15.5 ", "## 16. "], single: ["3 次/秒"], homeNot: ["200%", "5 秒的动画"], rows: 4 },
  { id: 17, clause: "16.1", home: ["### 16.1 ", "### 16.2 "], single: ["150ms"], homeNot: ["| `motion-standard` | 200ms |", "退场 | 进场的"], gone: ["120 至 150ms", "约 70%"], rows: 9 },
  { id: 18, clause: "17.1", home: ["### 17.1 ", "### 17.2 "], single: ["2.5s"], homeNot: ["| INP（交互到下一帧） | ≤ 200ms |", "200KB"], rows: 6 },
  { id: 19, clause: "20.2", home: ["### 20.2 ", "### 20.3 "], single: ["18px（小屏 16）"], homeNot: ["行高 1.7", "1 至 1.5em"], rows: 4 },
  { id: 20, clause: "20.5", home: ["### 20.5 ", "### 20.6 "], single: ["360 至 420px"], homeNot: ["360 至 420"], rows: 2 },
];

function groupBlock(id) {
  const start = values.indexOf("**G" + id + " ");
  if (start < 0) return "";
  const rest = values.slice(start);
  let end = rest.length;
  for (const stop of ["\n**G", "\n---"]) {
    const at = rest.indexOf(stop);
    if (at > 0) end = Math.min(end, at);
  }
  return rest.slice(0, end);
}

const valueChecks = [
  ["0.11 取值表存在", values.length > 0],
  ["0.1 按两层文件写", s01.includes("两层") && !s01.includes("三层文件")],
  ["0.1 写明通用规范加项目登记、AGENTS.md 只是入口", s01.includes("本规范") && s01.includes("`DESIGN.md`") && s01.includes("入口")],
  ["9.2 仍在正文，时间格式没有搬进取值表", s92.includes("yyyy-mm-dd hh:mm:ss") && !values.includes("yyyy-mm-dd")],
  ["14.1 仍是就地维护的断点表", s141.includes("| `sm` | 640 |") && s141.includes("| `2xl` | 1536 |") && !values.includes("| `sm` |")],
  [
    "没有新建参考主题文件",
    !spec.includes("参考主题") &&
      readdirSync(join(repoRoot, "docs"))
        .filter((name) => name.endsWith(".md") && name !== "UI-DESIGN-SPEC.md")
        .every(
          (name) => !readFileSync(join(repoRoot, "docs", name), "utf8").includes("| 名称 | 取值 | 适用处 |"),
        ),
  ],
];
{
  for (const g of VALUE_GROUPS) {
    valueChecks.push(["取值表有 G" + g.id, values.includes("**G" + g.id + " ")]);
    valueChecks.push([
      "G" + g.id + " 的表格行数没少：" + g.rows,
      (groupBlock(g.id).match(/^\| /gm) || []).length === g.rows,
    ]);
    const home = section(spec, g.home[0], g.home[1]);
    valueChecks.push([g.clause + " 指向 0.11 取值表", home.includes("0.11")]);
    for (const v of g.single) {
      valueChecks.push(["G" + g.id + " 的取值在表里：" + v, values.includes(v)]);
      valueChecks.push(["G" + g.id + " 的取值正文只出现一次：" + v, countOf(body, v) === 1]);
    }
    for (const v of g.homeNot || []) {
      valueChecks.push([g.clause + " 不再复述：" + v, !home.includes(v)]);
    }
    for (const v of g.gone || []) {
      valueChecks.push([g.clause + " 的旧写法已删除：" + v, !body.includes(v)]);
    }
  }
}
checks.push(...valueChecks);

function countOf(text, needle) {
  return text.split(needle).length - 1;
}

function findCrossChapterDuplicates(text) {
  const seen = new Map();
  let chapter = "";
  let inFence = false;
  let inLog = false;
  for (const raw of text.split("\n")) {
    if (raw.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    const heading = /^## (\d+)\./.exec(raw);
    if (heading) {
      chapter = heading[1];
      inLog = chapter === "25";
    }
    if (inFence || inLog) continue;
    const line = raw.trim();
    if (line.length === 0 || line.startsWith("|")) continue;
    for (const part of line.split(/[。；]/)) {
      const sentence = part.trim().replace(/^[-*] /, "");
      if (sentence.length < 16) continue;
      if (!seen.has(sentence)) seen.set(sentence, new Set());
      seen.get(sentence).add(chapter);
    }
  }
  return [...seen.entries()]
    .filter(([, chapters]) => chapters.size > 1)
    .map(([sentence, chapters]) => [sentence, [...chapters]]);
}

const failed = checks.filter(([, ok]) => !ok);
for (const [name, ok] of checks) console.log((ok ? "PASS " : "FAIL ") + name);
if (failed.length > 0) {
  throw new Error("规范口径不一致：" + failed.map(([name]) => name).join("；"));
}
console.log("规范口径一致：" + checks.length + " 项断言通过");
