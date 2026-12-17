#!/usr/bin/env node
/**
 * 前端包体门禁：验证「路由级 code-split + echarts 独立 chunk」真实生效。
 *
 * 断言（只看 dist/ 产物，不依赖 vite 的控制台输出）：
 *   1. 首包（index.html 的 entry + modulepreload + stylesheet）gzip 不超过阈值；
 *   2. 存在独立的 echarts chunk，且不在首包里（按需加载，不预加载）；
 *   3. 至少 N 个 JS chunk，证明路由级 lazy 生效（不是单文件打包）；
 *   4. 任何单个 chunk gzip 不超过 400KB（避免拆完还有巨无霸）；首包默认 512KB（2026-12-15 维护者裁定，原 220KB）；
 *   5. 数据看板这一页（首包 + 看板路由依赖 + 看板内动态加载的毛利块）压缩后不超过看板预算
 *      （默认值见 bundle-budget.mjs）；
 *   6. 构建产物与 package.json 里都没有 recharts（图表库只剩 echarts）。
 *
 * 用法：
 *   npm run build && npm run check:bundle
 *   node scripts/check-bundle.mjs --json
 *   node scripts/check-bundle.mjs <构建目录>        # 检查显式给的产物目录（ops/verify 用仓库内 .scratch/tmp 临时目录）
 *   node scripts/check-bundle.mjs --dir <构建目录>  # 同上，显式写法
 * 不给目录时仍读 web/dist，行为不变。目录参数可以是相对当前工作目录的路径。
 * 阈值可用环境变量覆盖：BUNDLE_MAX_FIRST_LOAD_KB / BUNDLE_MIN_CHUNKS /
 * BUNDLE_MAX_CHUNK_KB / BUNDLE_DASHBOARD_MAX_KB（看板默认值见 bundle-budget.mjs）。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import {
  DEFAULT_DASHBOARD_MAX_KB,
  analyzeDashboardBudget,
  findChartLibraryLeftovers,
} from "./bundle-budget.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const asJson = args.includes("--json");
/** 显式构建目录：位置参数，或 --dir <dir> / --dir=<dir>；缺省仍读 web/dist。 */
const dirFlagIndex = args.findIndex((arg) => arg === "--dir" || arg.startsWith("--dir="));
let explicitDir = null;
if (dirFlagIndex >= 0) {
  const flag = args[dirFlagIndex];
  explicitDir = flag.startsWith("--dir=") ? flag.slice("--dir=".length) : args[dirFlagIndex + 1];
  if (dirFlagIndex + 1 >= args.length && !flag.startsWith("--dir=")) {
    console.error("[check-bundle] --dir 后面要跟构建目录");
    process.exit(2);
  }
} else {
  explicitDir = args.find((arg) => !arg.startsWith("--")) ?? null;
}
const distDir = explicitDir ? resolve(explicitDir) : join(here, "..", "dist");
// 2026-12-15 维护者裁定：首包阈值由 220KB 调到 512KB。W15/W16 整批加的外壳能力
// （脏守卫、会话失效、登录警示、批量条、详情页标题）累积到 222.6KB，按 220 卡着会把
// 所有后续票都堵在门禁上；512 保留「一个大依赖被拉进首屏」这类量级回归的拦截力，
// 但不再约束逐 KB 的渐进。charts 走 lazy、单 chunk ≤400KB、看板页 ≤ 预算三条仍然生效。
const maxFirstLoadKb = Number(process.env.BUNDLE_MAX_FIRST_LOAD_KB ?? 512);
const minChunks = Number(process.env.BUNDLE_MIN_CHUNKS ?? 20);
const maxChunkKb = Number(process.env.BUNDLE_MAX_CHUNK_KB ?? 400);
// 看板预算不在这里写默认值：唯一默认值在 bundle-budget.mjs（票 189）。
const maxDashboardKb = Number(process.env.BUNDLE_DASHBOARD_MAX_KB ?? DEFAULT_DASHBOARD_MAX_KB);

const kb = (bytes) => Math.round((bytes / 1024) * 10) / 10;
const gz = (file) => kb(gzipSync(readFileSync(file), { level: 9 }).length);

if (!existsSync(join(distDir, "index.html"))) {
  console.error(
    `[check-bundle] ${join(distDir, "index.html")} 不存在，先跑 npm run build（或给对构建目录）`,
  );
  process.exit(2);
}

const html = readFileSync(join(distDir, "index.html"), "utf8");
const assetUrl = (url) => join(distDir, url.replace(/^\//, "").split("?")[0]);
const entry = (html.match(/<script[^>]+src="([^"]+\.js)"/) ?? [])[1];
const preloads = [...html.matchAll(/<link[^>]+rel="modulepreload"[^>]*href="([^"]+\.js)"/g)].map(
  (m) => m[1],
);
const styles = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+\.(?:css|js))"/g)].map(
  (m) => m[1],
);

if (!entry) {
  console.error("[check-bundle] index.html 里找不到入口 script");
  process.exit(2);
}

const assets = readdirSync(join(distDir, "assets")).filter((name) => name.endsWith(".js"));
const chunks = assets
  .map((name) => ({
    name,
    gzipKb: gz(join(distDir, "assets", name)),
    rawKb: kb(readFileSync(join(distDir, "assets", name)).length),
  }))
  .sort((a, b) => b.gzipKb - a.gzipKb);

const entryName = entry.split("/").pop();
const firstLoad = [entry, ...preloads, ...styles].filter((url, i, all) => all.indexOf(url) === i);
const firstLoadKb = firstLoad.reduce((sum, url) => sum + gz(assetUrl(url)), 0);

const echartsChunk = chunks.find((c) => c.name.startsWith("echarts-"));
const firstLoadNames = new Set(firstLoad.map((url) => url.split("/").pop()));
const entrySource = readFileSync(assetUrl(entry), "utf8");
/** 入口是否有一条静态 ESM 边指向该 chunk（只排除静态 import；入口里的动态 import 依赖表是正常的）。 */
const staticallyImportedByEntry = (name) => entrySource.includes('from"./' + name + '"');

const failures = [];
if (firstLoadKb > maxFirstLoadKb) {
  failures.push(`首包 gzip ${firstLoadKb}KB 超过阈值 ${maxFirstLoadKb}KB（产物未拆分或拆分不足）`);
}
if (!echartsChunk) {
  failures.push("没有找到独立 echarts chunk（manualChunks 未生效或 echarts 未被用到）");
} else if (firstLoadNames.has(echartsChunk.name) || staticallyImportedByEntry(echartsChunk.name)) {
  failures.push(`echarts chunk (${echartsChunk.name}) 进入首包/被入口静态依赖，未做到按需加载`);
}
if (chunks.length < minChunks) {
  failures.push(`JS chunk 只有 ${chunks.length} 个，少于 ${minChunks}：路由级 lazy 未生效`);
}
for (const chunk of chunks) {
  if (chunk.gzipKb > maxChunkKb)
    failures.push(`chunk ${chunk.name} gzip ${chunk.gzipKb}KB 超过上限 ${maxChunkKb}KB`);
}

/** 数据看板这一页的下载量预算 + 图表库残留（W10 票65）。 */
let dashboardBudget = null;
try {
  dashboardBudget = analyzeDashboardBudget(distDir, { maxKb: maxDashboardKb });
  failures.push(...dashboardBudget.failures);
  // 毛利块必须是从看板 chunk 里动态 import 的独立 chunk：静态 import 会让无权限用户也下载它。
  if (!dashboardBudget.dynamicAssets.some((name) => name.startsWith("margin-panel-"))) {
    failures.push("毛利块不是看板内动态 import 的独立 chunk（无成本权限的用户也会下载）");
  }
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
}
failures.push(...findChartLibraryLeftovers(distDir, join(here, "..", "package.json")));

const report = {
  package: "slipstream-web",
  buildDir: distDir,
  entry: entryName,
  firstLoad: {
    chunks: firstLoad.map((url) => url.split("/").pop()),
    gzipKb: Math.round(firstLoadKb * 10) / 10,
  },
  chunks,
  dashboard: dashboardBudget,
  thresholds: { maxFirstLoadKb, minChunks, maxChunkKb, maxDashboardKb },
  failures,
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log("[check-bundle] 产物 chunk（按 gzip 降序）");
  for (const chunk of chunks) {
    console.log(
      `  ${chunk.name.padEnd(34)} raw ${String(chunk.rawKb).padStart(8)}KB  gzip ${String(chunk.gzipKb).padStart(7)}KB`,
    );
  }
  console.log(
    `  ${"首包合计".padEnd(34)} raw ${String("-").padStart(8)}      gzip ${String(report.firstLoad.gzipKb).padStart(7)}KB`,
  );
  if (dashboardBudget) {
    console.log(
      `  ${"看板页（含毛利块）".padEnd(34)} raw ${String("-").padStart(8)}  gzip ${String(dashboardBudget.gzipKb).padStart(7)}KB   br ${String(dashboardBudget.brotliKb).padStart(7)}KB`,
    );
  }
  if (failures.length) {
    console.error("[check-bundle] FAIL");
    for (const failure of failures) console.error("  - " + failure);
  } else {
    console.log(
      "[check-bundle] PASS：首包 gzip " +
        report.firstLoad.gzipKb +
        "KB，看板页 br " +
        (dashboardBudget?.brotliKb ?? 0) +
        "KB，chunk " +
        chunks.length +
        " 个，echarts 独立按需 " +
        (echartsChunk?.gzipKb ?? 0) +
        "KB",
    );
  }
}

process.exit(failures.length ? 1 : 0);
