#!/usr/bin/env node
/**
 * 门禁清单一致性（工程卫生，票 89 工作包丙；对应规范 19.4 的登记要求，不占 G 编号）。
 *
 * 同一批检查脚本要在三处登记，四处缺一就会出现「本地绿、CI 红」或者
 * 「CI 跑了、本机 verify 没跑」。本脚本只比对命令行里真正执行到的检查脚本
 * 文件名，不比对门禁名、不比对耗时、不比对顺序：
 *   - ops/verify.ps1：Add-Gate 与 GateMap 里 `Args` 引用的脚本；
 *   - ops/verify.sh：gate_* 函数体里 node/python 执行到的脚本；
 *   - .github/workflows/ci.yml：每个 step 的 `run:` 命令（含 `|` 多行块）。
 * 注释里的路径一律不算（YAML 顶层注释、shell/PS 整行注释、run 块里的行内注释）。
 *
 * 允许的差异只有登记在 KNOWN_DIFFERENCES 里的那一条，并且登记本身也要对得上：
 * 脚本哪天补进了另外两处，这里会要求删掉登记，不会让清单悄悄腐烂。
 *
 * 用法：node ops/checks/gate_list_consistency.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};
const read = (path) => readFileSync(join(repoRoot, path), "utf8");

/** 只认仓库里真会跑的检查脚本：ops/ 下的脚本、前端 web/scripts/ 下的脚本（命令里写作 scripts/…）。 */
const SCRIPT_TOKEN = /[\w./@$-]+\.(?:py|mjs)/g;
const isTestPath = (path) =>
  /(^|\/)tests?\//.test(path) || /(^|\/)test_[^/]*\.py$/.test(path) || /\.test\.(?:ts|tsx|mjs)$/.test(path);

/** 把命令里的路径规整成「repo 相对路径 + basename」；不是检查脚本的返回 null。 */
function toScript(path) {
  const normalized = path.replaceAll("\\", "/");
  if (isTestPath(normalized)) return null;
  const opsAt = normalized.indexOf("ops/");
  const scriptsAt = normalized.indexOf("scripts/");
  const start = opsAt >= 0 ? opsAt : scriptsAt >= 0 ? scriptsAt : -1;
  if (start < 0) return null;
  const relative = normalized.slice(start);
  return { relative, name: relative.split("/").pop() };
}

/** 每行去掉 shell / PowerShell 的行内注释（# 前必须是行首或空白）。 */
const stripInlineComment = (line) => line.replace(/(^|\s)#.*$/, "$1");

// ---------- 三处解析 ----------

/** ops/verify.ps1：只留非注释行；脚本路径出现在 Add-Gate 的参数与 GateMap 的 Args 里。 */
function parseVerifyPs1() {
  const text = read("ops/verify.ps1");
  const lines = text.split(/\r?\n/).map((line) => {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("#")) return "";
    // 帮助文本里的示例命令不算（以 -- 开头的说明行）。
    if (trimmed.startsWith("--")) return "";
    return line;
  });
  return lines.join("\n");
}

/** ops/verify.sh：只留非注释行。 */
function parseVerifySh() {
  const text = read("ops/verify.sh");
  return text
    .split(/\r?\n/)
    .map((line) => (line.trimStart().startsWith("#") ? "" : stripInlineComment(line)))
    .join("\n");
}

/** ci.yml：只取 run: 的值（行内或 | / > 多行块）。 */
function parseCiWorkflow() {
  const text = read(".github/workflows/ci.yml");
  const lines = text.split(/\r?\n/);
  const commands = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^(\s*)run:\s*(.*)$/);
    if (match === null) continue;
    const indent = match[1].length;
    const value = match[2].replace(/(^|\s)#.*$/, "").trim();
    if (!/^[|>][+-]?$/.test(value)) {
      commands.push(value);
      continue;
    }
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const line = lines[cursor];
      if (line.trim() !== "" && line.match(/^\s*/)[0].length <= indent) break;
      commands.push(stripInlineComment(line));
      index = cursor;
    }
  }
  return commands.join("\n");
}

/** 从命令文本里收集检查脚本（basename 集合）。 */
function scriptsOf(text) {
  const found = new Set();
  for (const match of text.matchAll(SCRIPT_TOKEN)) {
    const script = toScript(match[0]);
    if (script !== null) found.add(script.name);
  }
  return found;
}

/**
 * 允许的差异：只登记维护者已定「这一处只跑在这里」的脚本。
 * 登记失效（脚本补进了另一处或彻底消失）也会失败，见下面的校验。
 */
const KNOWN_DIFFERENCES = [
  {
    name: "responsive_matrix.mjs",
    only: ["ops/verify.ps1", "ops/verify.sh"],
    reason: "响应式矩阵要本机 Edge/Chrome 与约 5 分钟，只在本地 --full 门禁跑；CI 的夜间任务另跑 nightly_browser_audit.mjs 做逐页截图与交互审计",
  },
  {
    name: "nightly_browser_audit.mjs",
    only: [".github/workflows/ci.yml"],
    reason: "每晚重型浏览器审计只在 CI 的 browser-audit 任务（schedule 触发、report-only），本地 verify 不跑",
  },
];

// ---------- 比对 ----------
const failures = [];
try {
  const sources = [
    { id: "ops/verify.ps1", label: "ops/verify.ps1", scripts: scriptsOf(parseVerifyPs1()) },
    { id: "ops/verify.sh", label: "ops/verify.sh", scripts: scriptsOf(parseVerifySh()) },
    { id: ".github/workflows/ci.yml", label: ".github/workflows/ci.yml", scripts: scriptsOf(parseCiWorkflow()) },
  ];

  expect(
    sources.every((source) => source.scripts.size > 0),
    "有一处没解析出任何检查脚本，解析规则写错了：" +
      sources.map((source) => source.label + "=" + source.scripts.size).join("、"),
  );

  const all = [...new Set(sources.flatMap((source) => [...source.scripts]))].sort();
  const differences = [];
  for (const name of all) {
    const present = sources.filter((source) => source.scripts.has(name)).map((source) => source.id);
    if (present.length === sources.length) continue;
    differences.push({ name, present });
  }

  const unexpected = differences.filter(
    (difference) => !KNOWN_DIFFERENCES.some((known) => known.name === difference.name),
  );
  expect(
    unexpected.length === 0,
    "这三处登记的检查脚本不一致（缺的一处补上，或确认是有意的差异后登记进 KNOWN_DIFFERENCES）：\n" +
      unexpected.map((difference) => "  " + difference.name + " 只在 " + difference.present.join("、")).join("\n"),
  );

  const stale = KNOWN_DIFFERENCES.filter(
    (known) => !differences.some((difference) => difference.name === known.name),
  );
  expect(
    stale.length === 0,
    "已登记的差异已经不存在了，删掉登记（三处都跑就说明它该进默认门禁）：" +
      stale.map((known) => known.name).join("、"),
  );
  for (const known of KNOWN_DIFFERENCES) {
    const difference = differences.find((item) => item.name === known.name);
    expect(
      difference.present.join(",") === known.only.join(","),
      "已登记的差异和现状对不上：" + known.name + " 现在只在 " + difference.present.join("、"),
    );
  }

  console.log("     · " + sources.map((source) => source.label + "：" + source.scripts.size + " 个").join("；"));
  for (const known of KNOWN_DIFFERENCES) {
    console.log("     · 已登记差异：" + known.name + " 只在 " + known.only.join("、") + "（" + known.reason + "）");
  }
  console.log(
    "ok   - 门禁清单一致性：ops/verify.ps1、ops/verify.sh、.github/workflows/ci.yml 引用的检查脚本一致（共 " +
      all.length +
      " 个，已登记差异 " +
      KNOWN_DIFFERENCES.length +
      " 条）",
  );
} catch (error) {
  failures.push({ name: "门禁清单一致性", message: error?.message ?? String(error) });
  console.log("FAIL - 门禁清单一致性\n       " + (error?.message ?? error));
}

console.log("\n" + (failures.length === 0 ? "1/1 checks passed" : "0/1 checks passed"));
if (failures.length > 0) {
  console.error("\n未通过的检查：");
  for (const failure of failures) console.error("- " + failure.name + "：" + failure.message);
  process.exitCode = 1;
}
