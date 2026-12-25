#!/usr/bin/env node
/**
 * 门禁清单一致性（工程卫生，票 89 工作包丙；票 195 扩到「参数」；对应规范 19.4 的登记要求，不占 G 编号）。
 *
 * 同一批检查要在三处登记，四处缺一就会出现「本地绿、CI 红」或者「CI 跑了、本机 verify 没跑」。
 * 本脚本比对两件事：
 *   1. 三处（verify.ps1 的 Add-Gate、verify.sh 的 gate_*、.github/workflows/ci.yml 的
 *      run: 块）引用的检查脚本名一致；
 *   2. 同一脚本在三处的**参数**一致——只比文件名时，verify.sh 写 `terminology_audit.mjs --strict`、
 *      CI 少个 `--strict`，两边都「一致」但跑的其实不是一回事（票 195）。变量路径（`"$BUILD_DIR"`、
 *      `$BuildDir`）按同一个占位符归一，避免大小写与引号造成假差异。
 *
 * pytest 另外有一条硬规矩：suite 级调用（不带具体测试文件）必须经 api/tests/pytest_plan.py
 * 读 api/tests/pytest-plan.json。入口脚本里直接写 `-m pytest`（不管是并行档还是 deselect）
 * 就是参数又抄了一份，这里会红。带测试文件路径的定向调用（二进制测试、real_gateway）不算 suite。
 *
 * 注释里的路径一律不算（YAML 顶层注释、shell/PS 整行注释、run 块里的行内注释）。
 * 允许的差异只有登记在下面的表里的那几条，并且登记本身也要对得上：脚本哪天补齐或消失，
 * 这里会要求删掉登记，不会让清单悄悄腐烂。
 *
 * 用法：node web/tests/gate_list_consistency.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};
const read = (path) => readFileSync(join(repoRoot, path), "utf8");

/**
 * 只认仓库里真会跑的检查脚本：api/tests 与 api/scripts 下的 .py/.mjs、web/tests 与 web/scripts 下的 .mjs。
 * tests/ 现在同时住着 pytest 用例和门禁脚本：测试文件靠命名识别（test_*.py、*.test.ts/tsx/mjs），
 * 不再按「路径里有 tests/」一刀切跳过，否则三入口少登记一道门禁也看不出来。
 */
export const SCRIPT_TOKEN = /[\w./@$\-{}]+?\.(?:py|mjs)/g;
export const isTestPath = (path) =>
  /(^|\/)test_[^/]*\.py$/.test(path) || /\.test\.(?:ts|tsx|mjs)$/.test(path);

/** 把命令里的路径规整成「repo 相对路径 + basename」；不是检查脚本的返回 null。 */
export function toScript(path) {
  const normalized = path.replaceAll("\\", "/");
  if (isTestPath(normalized)) return null;
  // 门禁脚本的新住址（repo 相对）；`scripts/…` 是 web/scripts 在 cd web 后的写法，走下面的兜底。
  const gateDirs = ["api/tests/", "api/scripts/", "web/tests/"];
  let start = -1;
  for (const dir of gateDirs) {
    const at = normalized.indexOf(dir);
    if (at >= 0) { start = at; break; }
  }
  if (start < 0) start = normalized.indexOf("scripts/");
  if (start < 0) return null;
  const relative = normalized.slice(start);
  return { relative, name: relative.split("/").pop() };
}

/** 每行去掉 shell / PowerShell 的行内注释（# 前必须是行首或空白）。 */
export const stripInlineComment = (line) => line.replace(/(^|\s)#.*$/, "$1");

/**
 * 把一个命令行切成 token：空白分隔，引号内的空白不切；逗号（PowerShell 数组）与
 * `;`、`)`、`}` 作为分隔符，方便「脚本之后的参数」直接切片。
 */
export function splitTokens(line) {
  const tokens = [];
  let current = "";
  let quote = "";
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = "";
      else current += char;
      continue;
    }
    if (char === String.fromCharCode(34) || char === "'") {
      quote = char;
      continue;
    }
    if (/[\s,;(){}|]/u.test(char)) {
      if (current) tokens.push(current);
      current = "";
      if (char === ";" || char === "|" || char === ")" || char === "}") tokens.push(char);
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}

/** 参数归一：变量路径（$BUILD_DIR / $BuildDir / $env:X / ${{ }}）统一成 $var。 */
export function normalizeArg(token) {
  const trimmed = token.replace(/^['"]|['"]$/g, "");
  if (/^\$[\w{}.():$]+$/u.test(trimmed)) return "$var";
  return trimmed;
}

/**
 * 把跨行写的命令接回一行：shell 的行尾 `\\`、PowerShell 数组元素的行尾逗号、
 * 数组/参数列表的行尾 `(` 都表示「下一行还是同一条命令」。不接的话，
 * `-m pytest` 与其测试文件会被拆到两行，被误判成 suite 级调用。
 */
export function joinContinuedLines(rawLines) {
  const lines = [];
  for (let index = 0; index < rawLines.length; index += 1) {
    let line = rawLines[index];
    while (/[\\,(]\s*$/.test(line) && index + 1 < rawLines.length) {
      line = line.replace(/\\\s*$/, "") + " " + rawLines[index + 1].trim();
      index += 1;
    }
    lines.push(line);
  }
  return lines;
}

/** 从一段命令文本里抽出 {脚本名 -> 归一后的参数列表}，以及 pytest 的 suite / 定向调用。 */
export function analyzeText(text) {
  const argvByScript = new Map();
  const suites = [];
  const targeted = [];
  const lines = joinContinuedLines(text.split(/\r?\n/));
  const stop = (token) => [";", ")", "}", "|", "||", "&&"].includes(token);
  for (const line of lines) {
    const tokens = splitTokens(line);
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      // 只取路径形态的那一段：中文说明、全角标点都跟着 token 走到这里，不能算进文件名。
      const matched = token.match(/[\w./@$\-{}]+?\.(?:py|mjs)/u);
      if (matched === null) continue;
      const script = toScript(matched[0]);
      if (script === null) continue;
      const args = [];
      for (let cursor = index + 1; cursor < tokens.length && !stop(tokens[cursor]); cursor += 1) {
        args.push(normalizeArg(tokens[cursor]));
      }
      const list = argvByScript.get(script.name) ?? [];
      list.push(args.join(" "));
      argvByScript.set(script.name, list);
    }
    // pytest：-m pytest 之后的参数里有没有具体测试文件，决定它是 suite 还是定向调用。
    for (let index = 0; index + 1 < tokens.length; index += 1) {
      if (tokens[index] !== "-m" || tokens[index + 1] !== "pytest") continue;
      const args = [];
      for (let cursor = index + 2; cursor < tokens.length && !stop(tokens[cursor]); cursor += 1) {
        args.push(normalizeArg(tokens[cursor]));
      }
      const hasTestPath = args.some(
        (arg) => /(?:^|\/)tests?\//.test(arg) || arg.endsWith(".py") || arg.includes("::"),
      );
      (hasTestPath ? targeted : suites).push(args.join(" "));
    }
  }
  for (const [name, list] of argvByScript) argvByScript.set(name, list.sort());
  return { scripts: new Set(argvByScript.keys()), argvByScript, suites: suites.sort(), targeted: targeted.sort() };
}

/** 去掉帮助文本块：heredoc（<<USAGE … USAGE）与 PowerShell here-string（@" … "@）。 */
export function stripUsageBlocks(text) {
  const kept = [];
  let marker = null;
  for (const line of text.split(/\r?\n/)) {
    if (marker !== null) {
      if (line.trim() === marker) marker = null;
      continue;
    }
    const heredoc = line.match(/<<-?'?([A-Za-z_]+)'?/);
    if (heredoc) {
      marker = heredoc[1];
      continue;
    }
    if (/@["']\s*$/.test(line) || /=\s*@["']\s*$/.test(line)) {
      marker = String.fromCharCode(34) + "@";
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n");
}

/** verify.ps1：去掉整行注释与帮助文本块（帮助文本不是执行到的命令）。 */
export function parseVerifyPs1(text) {
  return stripUsageBlocks(text)
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trimStart();
      if (trimmed.startsWith("#")) return "";
      if (trimmed.startsWith("--")) return "";
      return line;
    })
    .join("\n");
}

/** verify.sh：去掉整行注释、帮助文本块与行内注释。 */
export function parseVerifySh(text) {
  return stripUsageBlocks(text)
    .split(/\r?\n/)
    .map((line) => (line.trimStart().startsWith("#") ? "" : stripInlineComment(line)))
    .join("\n");
}

/** ci.yml：只取 run: 的值（行内或 | / > 多行块）。 */
export function parseCiWorkflow(text) {
  const lines = text.split(/\r?\n/);
  const commands = [];
  for (let index = 0; index < lines.length; index += 1) {
    // 行内写法（`- run: …`）与块写法（`run: |` 下面另起行）都认。
    const match = lines[index].match(/^(\s*)(?:-\s+)?run:\s*(.*)$/);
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

/** 三处入口的解析结果（纯函数：测试直接喂 fixture 文本）。 */
export function analyzeGateSources({ sh, ps1, ci }) {
  // verify.ps1 必带 UTF-8 BOM（PowerShell 5.1 依赖它）；BOM 不是命令的一部分，解析前摘掉。
  const stripBom = (text) => text.replace(/^\uFEFF/u, "");
  const sources = [
    { id: "verify.ps1", label: "verify.ps1", ...analyzeText(parseVerifyPs1(stripBom(ps1))) },
    { id: "verify.sh", label: "verify.sh", ...analyzeText(parseVerifySh(stripBom(sh))) },
    {
      id: ".github/workflows/ci.yml",
      label: ".github/workflows/ci.yml",
      ...analyzeText(parseCiWorkflow(stripBom(ci))),
    },
  ];
  const scriptNames = [...new Set(sources.flatMap((source) => [...source.scripts]))].sort();
  const argDifferences = [];
  for (const name of scriptNames) {
    const perSource = {};
    for (const source of sources) {
      const argv = source.argvByScript.get(name);
      if (argv !== undefined) perSource[source.label] = argv.join(" | ");
    }
    const distinct = new Set(Object.values(perSource));
    if (distinct.size > 1) argDifferences.push({ name, perSource });
  }
  const pytestSuites = sources.flatMap((source) => source.suites.map((argv) => ({ label: source.label, argv })));
  const pytestTargeted = sources.flatMap((source) =>
    source.targeted.map((argv) => ({ label: source.label, argv })),
  );
  const planReferences = sources.map((source) => ({
    label: source.label,
    profiles: [
      ...new Set((source.argvByScript.get("pytest_plan.py") ?? []).map((argv) => argv.split(" ").at(-1))),
    ],
  }));
  return { sources, scriptNames, argDifferences, pytestSuites, pytestTargeted, planReferences };
}

/** 数据文件自身的不变量 + 三处入口对档位的引用是否成立。 */
export function planProblems(plan, analysis) {
  const problems = [];
  const profiles = plan?.profiles ?? {};
  const deselect = plan?.deselect ?? [];
  if (!Number.isInteger(plan?.workers?.default) || plan.workers.default < 1)
    problems.push("数据文件的 workers.default 必须是正整数");
  if (!plan?.workers?.env) problems.push("数据文件的 workers.env 必须写明环境变量名");
  if (!plan?.cwd) problems.push("数据文件必须写明 cwd（pytest 从哪个目录跑）");
  if (deselect.length === 0)
    problems.push("数据文件的 deselect 不能为空（并行档靠它挑出并发下不成立的用例）");
  for (const [name, profile] of Object.entries(profiles)) {
    const phases = profile.phases ?? [];
    if (phases.length === 0) problems.push(`档位 ${name} 没有阶段`);
    const parallel = phases.find((phase) => phase.name === "parallel");
    const serial = phases.find((phase) => phase.name === "serial");
    if (!parallel || !serial) problems.push(`档位 ${name} 必须同时有 parallel 与 serial 阶段`);
    if (parallel && parallel.deselect !== true)
      problems.push(`档位 ${name} 的 parallel 阶段必须 deselect`);
    if (serial && serial.tests !== "deselect")
      problems.push(`档位 ${name} 的 serial 阶段必须补跑 deselect 的同一份清单（tests: "deselect"）`);
    if (parallel && !(parallel.args ?? []).includes("-n"))
      problems.push(`档位 ${name} 的 parallel 阶段必须带 -n`);
    if (parallel && !(parallel.args ?? []).some((arg) => String(arg).includes("{workers}")))
      problems.push(`档位 ${name} 的 parallel 阶段必须把 worker 数写成 {workers}（由数据文件解析）`);
  }
  for (const suite of analysis.pytestSuites) {
    problems.push(
      `${suite.label} 里直接调用 -m pytest（${suite.argv || "无参数"}）：suite 参数必须经 api/tests/pytest_plan.py 读 api/tests/pytest-plan.json`,
    );
  }
  const references = analysis.planReferences.filter((reference) => reference.profiles.length > 0);
  const missing = analysis.planReferences.filter((reference) => reference.profiles.length === 0);
  if (missing.length > 0) {
    problems.push("这些入口没有引用 api/tests/pytest_plan.py：" + missing.map((item) => item.label).join("、"));
  }
  const declaredSets = references.map((reference) => [...reference.profiles].sort().join(","));
  if (new Set(declaredSets).size > 1)
    problems.push("三处入口引用的档位不一致（档位：" + declaredSets.join(" / ") + "）");
  for (const reference of references) {
    for (const profile of reference.profiles) {
      if (!(profile in profiles)) problems.push(`${reference.label} 引用了数据文件里没有的档位 ${profile}`);
    }
  }
  return problems;
}
/**
 * 允许的差异：只登记维护者已定「这一处只跑在这里」的脚本。
 * 登记失效（脚本补进了另一处或彻底消失）也会失败，见下面的校验。
 */
export const KNOWN_DIFFERENCES = [
  {
    name: "responsive_matrix.mjs",
    only: ["verify.ps1", "verify.sh"],
    reason:
      "响应式矩阵要本机 Edge/Chrome 与约 5 分钟，只在本地 --full 门禁跑；CI 的夜间任务另跑 nightly_browser_audit.mjs 做逐页截图与交互审计",
  },
  {
    name: "nightly_browser_audit.mjs",
    only: [".github/workflows/ci.yml"],
    reason: "每晚重型浏览器审计只在 CI 的 browser-audit 任务（schedule 触发、report-only），本地 verify 不跑",
  },
  {
    name: "ui_layout_regression.mjs",
    only: ["verify.ps1", "verify.sh"],
    reason:
      "永久浏览器几何回归需要本机 Edge/Chrome、用本地构建产物跑，约 1 分钟；只在本地 --full 门禁跑，CI 由夜间 browser-audit 经 nightly_browser_audit.mjs 跑",
  },
];

/** 允许的参数差异：同一脚本在不同入口的调用参数确实不同，登记理由。 */
export const KNOWN_ARG_DIFFERENCES = [
  {
    name: "check-bundle.mjs",
    sources: ["verify.ps1", "verify.sh"],
    reason:
      "CI 的 frontend 任务先 npm run build 产出 web/dist，包体检查用默认目录；本地门禁构建到仓库内 .scratch/tmp 的临时目录，必须显式传目录",
  },
  {
    name: "perf_baseline.py",
    sources: ["verify.ps1", "verify.sh"],
    reason:
      "CI 用 --target-factor 2.0 --browser on --runs 10 --report-only（共享 runner 放宽阈值、只出报告，依据见 ci.yml 的 perf-baseline 注释）；本地门禁按本机口径量",
  },
];

/** 主校验：返回三处入口的解析结果，失败时抛错（错误信息里带差异明细）。 */
export function checkAll({ sh, ps1, ci, plan }) {
  const analysis = analyzeGateSources({ sh, ps1, ci });
  const sources = analysis.sources;
  expect(
    sources.every((source) => source.scripts.size > 0),
    "有一处没解析出任何检查脚本，解析规则写错了：" +
      sources.map((source) => source.label + "=" + source.scripts.size).join("、"),
  );
  const differences = [];
  for (const name of analysis.scriptNames) {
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
      unexpected
        .map((difference) => "  " + difference.name + " 只在 " + difference.present.join("、"))
        .join("\n"),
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
  const argDifferences = analysis.argDifferences.filter(
    (difference) => !KNOWN_ARG_DIFFERENCES.some((known) => known.name === difference.name),
  );
  expect(
    argDifferences.length === 0,
    "同一个检查脚本在不同入口的参数不一致（只比文件名会漏掉这种分叉）：\n" +
      argDifferences
        .map((difference) =>
          [
            "  " + difference.name,
            ...Object.entries(difference.perSource).map(
              ([source, argv]) => "    " + source + "：" + (argv || "（无参数）"),
            ),
          ].join("\n"),
        )
        .join("\n"),
  );
  const staleArgs = KNOWN_ARG_DIFFERENCES.filter(
    (known) => !analysis.argDifferences.some((difference) => difference.name === known.name),
  );
  expect(
    staleArgs.length === 0,
    "已登记的参数差异已经不存在了，删掉登记（参数一致就该按一致校验）：" +
      staleArgs.map((known) => known.name).join("、"),
  );
  const problems = planProblems(plan, analysis);
  expect(
    problems.length === 0,
    "后端测试参数（api/tests/pytest-plan.json）与入口脚本对不上：\n  " + problems.join("\n  "),
  );
  return { analysis, differences };
}

function main() {
  const failures = [];
  try {
    const plan = JSON.parse(read("api/tests/pytest-plan.json"));
    const ps1Raw = read("verify.ps1");
    // verify.ps1 必带 UTF-8 BOM：PowerShell 5.1 没有 BOM 就按 ANSI 读整份脚本，中文注释
    // 会让解析器报几十个语法错误、入口根本起不来。2026-12-17（票 189）与 12-18（共享端口守卫）
    // 各丢过一次，都是「整文件重写」的工具把 BOM 吃掉，所以钉在这里。
    if (!ps1Raw.startsWith("\uFEFF")) {
      throw new Error(
        "verify.ps1 丢了 UTF-8 BOM：PowerShell 5.1 会按 ANSI 读整份脚本并解析失败。" +
          "修法：写回时保留 BOM（Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), body])），不要用会重写编码的编辑器整篇覆盖。",
      );
    }
    const { analysis, differences } = checkAll({
      sh: read("verify.sh"),
      ps1: ps1Raw,
      ci: read(".github/workflows/ci.yml"),
      plan,
    });
    console.log(
      "     · " + analysis.sources.map((source) => source.label + "：" + source.scripts.size + " 个").join("；"),
    );
    for (const known of KNOWN_DIFFERENCES) {
      console.log("     · 已登记差异：" + known.name + " 只在 " + known.only.join("、") + "（" + known.reason + "）");
    }
    for (const known of KNOWN_ARG_DIFFERENCES) {
      console.log("     · 已登记参数差异：" + known.name + "（" + known.reason + "）");
    }
    console.log(
      "     · pytest 档位：" +
        analysis.planReferences.map((item) => item.label + "=" + item.profiles.join("/")).join("；"),
    );
    console.log(
      "ok   - 门禁清单一致性：verify.ps1、verify.sh、.github/workflows/ci.yml 引用的检查脚本与参数一致（共 " +
        analysis.scriptNames.length +
        " 个脚本，已登记差异 " +
        (differences.length + KNOWN_ARG_DIFFERENCES.length) +
        " 条；pytest 参数只来自 api/tests/pytest-plan.json）",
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
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
