#!/usr/bin/env node
/**
 * G-10 依赖方向门禁（规范 18.4）。
 *
 * 分层按 DESIGN.md 第 16 节登记的目录映射：原语 `src/components/ui`、业务组件
 * `src/components` 的其它子目录、页面 `src/pages`、数据与工具 `src/lib`。规则照
 * 规范 18.4：原语层不得引用业务组件与页面；`lib` 不得引用 `components` 与 `pages`。
 * `import type` 也算依赖——类型反向引用一样会把上层的耦合拽进下层。
 *
 * 存量反向引用维护者已定「只登记、不修」，写在下面的 ALLOWED 里：命中清单只提示，
 * 清单外新增即失败；清单里有已经消失的行也失败（避免清单腐烂）。条数同步登记在
 * DESIGN.md 第 20 节（G-10 存量基线）：
 *   - 13 行是 `lib` 反过来引用 `components`（9 个文件，其中 7 行是纯类型导入），
 *     交底 §3.4 已登记；
 *   - 15 行是 `src/lib/page-modules.ts` 懒加载路由表引用 `@/pages/*`（W10 票 66 的
 *     组合根）。这一波只登记，是否把该文件移出 `lib` 由维护者定，见回执「待裁定」。
 *
 * 用法：node scripts/check-dependency-direction.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = join(webRoot, "src");
const rel = (p) => relative(webRoot, p).replaceAll("\\", "/");

const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};

/** 允许清单：`引用方|被引用的模块标识`，只登记不修（见文件头与 DESIGN.md 第 20 节）。 */
const ALLOWED = new Set([
  // lib 反向引用 components：13 行 / 9 个文件，其中 7 行是纯类型导入（交底 §3.4 已登记）。
  "src/lib/chat/models.ts|@/components/ui/async-combobox",
  "src/lib/control-plane/http-adapter.ts|@/components/logs/types",
  "src/lib/control-plane/http-adapter.ts|@/components/governance/types",
  "src/lib/control-plane/http-adapter.ts|@/components/governance/settings-schema",
  "src/lib/control-plane/operations/logs.ts|@/components/logs/types",
  "src/lib/control-plane/operations/users.ts|@/components/governance/types",
  "src/lib/metric-icons.ts|@/components/ui/icon-badge",
  "src/lib/save-feedback/save-feedback.tsx|@/components/ui/alert",
  "src/lib/save-feedback/save-feedback.tsx|@/components/ui/conflict-notice",
  "src/lib/save-feedback/save-feedback.tsx|@/components/ui/spinner",
  "src/lib/save-feedback/slow-hint.tsx|@/components/ui/spinner",
  "src/lib/use-dialog-draft-guard.tsx|@/components/ui/confirm-dialog",
  "src/lib/use-dirty-guard.tsx|@/components/ui/confirm-dialog",
  // lib 引用 pages：页面懒加载表（组合根），15 行 / 1 个文件，待维护者裁定。
  "src/lib/page-modules.ts|@/pages/login",
  "src/lib/page-modules.ts|@/pages/not-found",
  "src/lib/page-modules.ts|@/pages/quick-start",
  "src/lib/page-modules.ts|@/pages/dashboard",
  "src/lib/page-modules.ts|@/pages/logs",
  "src/lib/page-modules.ts|@/pages/playground",
  "src/lib/page-modules.ts|@/pages/models",
  "src/lib/page-modules.ts|@/pages/upstreams",
  "src/lib/page-modules.ts|@/pages/upstream_detail",
  "src/lib/page-modules.ts|@/pages/client_keys",
  "src/lib/page-modules.ts|@/pages/audits",
  "src/lib/page-modules.ts|@/pages/gateway-policies",
  "src/lib/page-modules.ts|@/pages/users",
  "src/lib/page-modules.ts|@/pages/settings",
  "src/lib/page-modules.ts|@/pages/ops_settings",
]);

/** 递归列出 src 下的源码文件；测试文件不算生产代码。 */
const sourceFiles = (dir = srcRoot) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.(?:ts|tsx)$/.test(entry.name) && !/\.test\.(?:ts|tsx)$/.test(entry.name)
      ? [full]
      : [];
  });

/** 目录到分层的映射（DESIGN.md 第 16 节）。src 根下的入口文件算 app，不参与本规则。 */
function layerOf(path) {
  if (path.startsWith("src/components/ui/")) return "ui";
  if (path.startsWith("src/components/")) return "business";
  if (path.startsWith("src/pages/")) return "page";
  if (path.startsWith("src/lib/")) return "lib";
  return "app";
}

/** 把 import 标识解析成 src 内路径；第三方包返回 null。 */
function resolveSpecifier(fromPath, specifier) {
  if (specifier.startsWith("@/")) return "src/" + specifier.slice(2);
  if (specifier.startsWith(".")) return rel(resolve(dirname(join(webRoot, fromPath)), specifier));
  return null;
}

const IMPORT_PATTERN =
  /(?:^|\n)\s*(?:import|export)\s[^;]*?from\s*["']([^"']+)["']|(?:^|\n)\s*import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

/** 收集 src 内所有 import 边（含 import type 与动态 import）。 */
function collectEdges() {
  const files = sourceFiles();
  const edges = [];
  for (const file of files) {
    const fromPath = rel(file);
    const fromLayer = layerOf(fromPath);
    if (fromLayer !== "ui" && fromLayer !== "lib") continue;
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(IMPORT_PATTERN)) {
      const specifier = match[1] ?? match[2] ?? match[3] ?? "";
      const target = resolveSpecifier(fromPath, specifier);
      if (target === null) continue;
      edges.push({ fromPath, fromLayer, specifier, toLayer: layerOf(target) });
    }
  }
  return { files, edges };
}

/** ui 不得引用业务组件与页面；lib 不得引用 components 与 pages。 */
const isViolation = (edge) =>
  (edge.fromLayer === "ui" && (edge.toLayer === "business" || edge.toLayer === "page")) ||
  (edge.fromLayer === "lib" &&
    (edge.toLayer === "ui" || edge.toLayer === "business" || edge.toLayer === "page"));

// ---------- G-10 依赖方向（规范 18.4） ----------
const failures = [];
try {
  const { files, edges } = collectEdges();
  const violations = edges.filter(isViolation);
  const allowed = violations.filter((edge) => ALLOWED.has(edge.fromPath + "|" + edge.specifier));
  const unexpected = violations.filter((edge) => !ALLOWED.has(edge.fromPath + "|" + edge.specifier));

  const perFile = new Map();
  for (const edge of allowed) perFile.set(edge.fromPath, (perFile.get(edge.fromPath) ?? 0) + 1);
  for (const [file, count] of perFile) {
    console.log("     · 允许清单（只登记不修）：" + file + " 反向引用 " + count + " 行");
  }

  expect(
    unexpected.length === 0,
    "越界的依赖方向（规范 18.4：ui 不得引用业务组件与页面，lib 不得引用 components 与 pages）：\n" +
      unexpected.map((edge) => "  " + edge.fromPath + " → " + edge.specifier).join("\n") +
      "\n要么改代码，要么写进脚本的 ALLOWED 并同步 DESIGN.md 第 20 节。",
  );
  const stale = [...ALLOWED].filter(
    (key) => !violations.some((edge) => edge.fromPath + "|" + edge.specifier === key),
  );
  expect(
    stale.length === 0,
    "允许清单里有已经不再出现的反向 import，删掉它并同步 DESIGN.md 第 20 节：" + stale.join("、"),
  );
  expect(files.length > 0, "没扫到任何源文件，扫描路径写错了");
  console.log(
    "ok   - G-10 依赖方向：ui 不引用业务组件与页面、lib 不引用 components 与 pages（import type 也算；扫 " +
      files.length +
      " 个文件，" +
      violations.length +
      " 行已登记）",
  );
} catch (error) {
  failures.push({ name: "G-10 依赖方向", message: error?.message ?? String(error) });
  console.log("FAIL - G-10 依赖方向\n       " + (error?.message ?? error));
}

console.log("\n" + (failures.length === 0 ? "1/1 checks passed" : "0/1 checks passed"));
if (failures.length > 0) {
  console.error("\n未通过的契约：");
  for (const failure of failures) console.error("- " + failure.name + "：" + failure.message);
  process.exitCode = 1;
}
