#!/usr/bin/env node
/**
 * 引用完整性（票 195）：门禁脚本与单测不许钉住 web/src 里已经删掉的实现。
 *
 * 2026-12-17 连续踩了两次：`getNotificationsSnapshot`（一个被删的导出）与
 * `slipstream.notifications.v1`（一个被删的 localStorage 键）都还留在检查脚本里。检查全绿，
 * 但它守的是空气——更糟的是有人照着断言把旧实现加回来。
 *
 * 判定两类引用，都能静态解析：
 *   1. 模块导出：`const store = await load("/src/lib/x.ts")`（或解构 `const { a } = …`）之后
 *      对 `store.a` 的引用，必须仍是该模块的导出；
 *   2. localStorage 键：脚本里出现的 `slipstream.*` 字面量，必须能在 web/src 里落地——
 *      整键存在，或键的命名空间（前两段 + 点）在应用里用到过（如 `slipstream.cols.`）。
 *
 * 不算引用的：注释里的提及、「不得再出现」的负向断言（`typeof x.foo === "undefined"`、
 * `!src.includes(...)`）——那些是故意钉住「名字不许回来」，删掉实现时它们本来就该留着。
 * 测试夹具里传给组件的 `storageKey: "slipstream.test"` 也不算（它不是应用的键）。
 *
 * 本文件与它的单测（web/scripts/reference-integrity.test.mjs）含负向 fixture，扫描时跳过自己。
 *
 * 用法：node ops/checks/reference_integrity.mjs [--json]
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { maskStrings, stripComments } from "../../web/scripts/text-literals.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const toPosix = (path) => path.replaceAll("\\", "/");

/** 含负向 fixture，扫描时跳过（否则守卫会举报自己）。 */
const SELF_FILES = ["ops/checks/reference_integrity.mjs", "web/scripts/reference-integrity.test.mjs"];

/** 注释与字符串的区分只有一份实现（web/scripts/text-literals.mjs，outline 扫描也用它）。 */
const EXPORT_PATTERN =
  /export\s+(?:default\s+)?(?:async\s+)?(?:function|const|let|var|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/g;
const EXPORT_LIST_PATTERN = /export\s+(?:type\s+)?\{([^}]*)\}/g;

/** 一个模块导出的名字集合（含 `export { a, b }` 与 `export { a as b }`）。 */
export function exportsOf(text) {
  const names = new Set();
  for (const match of text.matchAll(EXPORT_PATTERN)) names.add(match[1]);
  for (const match of text.matchAll(EXPORT_LIST_PATTERN)) {
    for (const part of match[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/u).pop()?.trim();
      if (name) names.add(name);
    }
  }
  return names;
}

/** 内置成员不算「模块导出引用」：绑定对象上也会调字符串/数组方法（params.includes 等）。 */
const BUILTIN_MEMBERS = new Set([
  "length", "includes", "indexOf", "lastIndexOf", "slice", "split", "join", "concat", "trim",
  "toLowerCase", "toUpperCase", "startsWith", "endsWith", "replace", "replaceAll", "match", "matchAll",
  "map", "filter", "forEach", "reduce", "find", "findIndex", "some", "every", "sort", "reverse",
  "push", "pop", "shift", "unshift", "splice", "padStart", "padEnd", "at", "flat", "flatMap",
  "get", "set", "has", "keys", "values", "entries", "toString", "valueOf", "test", "exec",
  "then", "catch", "finally", "call", "apply", "bind", "hasOwnProperty",
]);

const BINDING_PATTERN =
  /const\s+(\{[^}]*\}|[A-Za-z_$][\w$]*)\s*=\s*await\s+load\(\s*["'`]([^"'`]+)["'`]\s*\)/u;
const NEGATIVE_PATTERN = /typeof|undefined|not\.|toBeUndefined|!s*[\w.$]+\.includes\(/u;

/**
 * 抽出「模块成员引用」：`const m = await load("/src/x.ts")` 之后 `m.foo`，
 * 以及 `const { foo } = await load(...)` 解构出来的名字。
 */
export function extractModuleReferences(text) {
  const cleaned = stripComments(text);
  const lines = cleaned.split("\n");
  const bindings = [];
  const refs = [];
  lines.forEach((line, offset) => {
    BINDING_PATTERN.lastIndex = 0;
    const match = BINDING_PATTERN.exec(line);
    if (match === null) return;
    const [, binding, modulePath] = match;
    const negative = NEGATIVE_PATTERN.test(line);
    if (binding.startsWith("{")) {
      for (const part of binding.slice(1, -1).split(",")) {
        const name = part.trim().split(":").pop()?.trim();
        if (name) refs.push({ module: modulePath, member: name, line: offset + 1, negative });
      }
      return;
    }
    bindings.push({ name: binding, module: modulePath });
  });
  // 成员访问只在「字符串已被抹掉」的文本上找：`"probe.run("` 这类断言文案不是引用。
  const maskedLines = maskStrings(cleaned).split("\n");
  for (const binding of bindings) {
    const pattern = new RegExp("(?<![\\w$.])" + binding.name.replaceAll("$", "\\$") + "\\.([A-Za-z_$][\\w$]*)", "gu");
    maskedLines.forEach((line, offset) => {
      for (const match of line.matchAll(pattern)) {
        refs.push({
          module: binding.module,
          member: match[1],
          line: offset + 1,
          negative: NEGATIVE_PATTERN.test(line),
        });
      }
    });
  }
  return refs;
}

const STORAGE_KEY_PATTERN = /["'`](slipstream\.[\w.-]+)["'`]/gu;

/** 抽出脚本里出现的 `slipstream.*` 存储键字面量（不含注释里的）。 */
export function extractStorageKeys(text) {
  const cleaned = stripComments(text);
  const keys = [];
  cleaned.split("\n").forEach((line, offset) => {
    for (const match of line.matchAll(STORAGE_KEY_PATTERN)) {
      keys.push({
        key: match[1],
        line: offset + 1,
        negative: NEGATIVE_PATTERN.test(line),
        // 测试夹具：把键传给组件的 storageKey 属性，不是应用持久化的那个键。
        fixture: /storageKey\s*[:=]\s*$/u.test(line.slice(0, match.index ?? 0)),
      });
    }
  });
  return keys;
}

/** 键落在 web/src 的两种方式：整键存在，或命名空间（前两段 + 点）在应用里用到过。 */
export function storageKeyResolves(key, srcText) {
  if (srcText.includes(key)) return true;
  const segments = key.split(".");
  if (segments.length < 3) return false;
  return srcText.includes(segments.slice(0, 2).join(".") + ".");
}

/** 检查一批脚本对 web/src 的引用，返回问题列表（空 = 通过）。 */
export function checkReferences({ scripts, srcFiles }) {
  const problems = [];
  const srcByPath = new Map(srcFiles.map((file) => [file.path, file]));
  const exportsByPath = new Map(srcFiles.map((file) => [file.path, exportsOf(file.text)]));
  const srcText = srcFiles.map((file) => file.text).join("\n");
  for (const script of scripts) {
    if (SELF_FILES.includes(script.path)) continue;
    for (const reference of extractModuleReferences(script.text)) {
      if (reference.negative) continue;
      if (BUILTIN_MEMBERS.has(reference.member)) continue;
      // load("/src/lib/x.ts") 是 Vite 的 web 根路径；web/src 下按仓库相对路径索引。
      const srcPath = "web/" + reference.module.replace(/^\//u, "");
      const srcFile = srcByPath.get(srcPath);
      if (srcFile === undefined) {
        problems.push(
          `${script.path}:${reference.line} 引用 ${reference.module}（web/src 里没有这个模块）：${reference.member}`,
        );
        continue;
      }
      if (!exportsByPath.get(srcPath)?.has(reference.member)) {
        problems.push(
          `${script.path}:${reference.line} 引用 ${reference.module} 已不存在的导出 ${reference.member}` +
            "（删除实现时同步删/改这条检查）",
        );
      }
    }
    for (const entry of extractStorageKeys(script.text)) {
      if (entry.negative || entry.fixture) continue;
      if (storageKeyResolves(entry.key, srcText)) continue;
      problems.push(
        `${script.path}:${entry.line} 引用 localStorage 键 ${entry.key}` +
            "（web/src 里既没有这个键，也没有它的命名空间；键随实现删除后检查要同步改）",
      );
    }
  }
  return { problems };
}

const walk = (dir, predicate) => {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".logs" || entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walk(full, predicate));
      continue;
    }
    if (predicate(entry.name)) files.push(full);
  }
  return files;
};

/** 读整仓：脚本侧（ops/checks、web/scripts、*.test.*）与源码侧（web/src）。 */
export function loadRepository(root = repoRoot) {
  const toEntry = (path) => ({ path: toPosix(relative(root, path)), text: readFileSync(path, "utf8") });
  const scripts = [
    ...walk(join(root, "ops", "checks"), (name) => name.endsWith(".mjs")),
    ...walk(join(root, "web", "scripts"), (name) => name.endsWith(".mjs")),
    ...walk(join(root, "web", "src"), (name) => /\.test\.(?:ts|tsx)$/u.test(name)),
  ]
    .map(toEntry)
    .map((entry) => ({ path: entry.path, text: entry.text }));
  const srcFiles = walk(join(root, "web", "src"), (name) => /\.(?:ts|tsx)$/u.test(name)).map(toEntry);
  return { scripts, srcFiles };
}

function main() {
  const { problems } = checkReferences(loadRepository());
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ problems }, null, 2));
  } else {
    for (const problem of problems) console.log("  - " + problem);
    console.log(
      (problems.length === 0 ? "ok   - " : "FAIL - ") +
        "引用完整性：门禁脚本与单测对 web/src 的导出引用、localStorage 键引用都能解析（" +
        problems.length +
        " 处问题）",
    );
  }
  process.exitCode = problems.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
