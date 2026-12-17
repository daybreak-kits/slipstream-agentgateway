#!/usr/bin/env node
/**
 * 构建后预压缩（W10 票 35）：给 dist/assets 下的 .js/.css/.svg 各生成 .gz 与 .br。
 *
 * 只用 Node 自带的 zlib，不引构建插件、不装依赖。原文件保留，产物名就是
 * 「原文件名 + .gz/.br」——用户平台（api/src/l06_api/spa.py）按请求的
 * Accept-Encoding 直接发这些文件，不再每次请求现压。
 *
 * 用法：
 *   npm run build                     # build = vite build && precompress，默认 web/dist
 *   node scripts/precompress.mjs      # 同上，只跑预压缩
 *   node scripts/precompress.mjs <构建目录>        # 构建到仓库内 .scratch/tmp 临时目录时用
 *   node scripts/precompress.mjs --dir <构建目录>
 *   node scripts/precompress.mjs --json           # 机器可读的逐文件体积
 * 目录参数可以是相对当前工作目录的路径。
 *
 * 幂等：每次重压并覆盖同名 .gz/.br，内容只取决于原文件，可重复执行。
 * 不处理 index.html，也不处理 .map（源映射不上线）。
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
/** 缺省构建目录：web/dist（与 vite 默认输出一致）。 */
const DEFAULT_DIST = join(here, "..", "dist");
/** 预压缩的扩展名：交给浏览器的文本资产。 */
const TARGET_EXTENSIONS = new Set([".js", ".css", ".svg"]);
/** gzip level 9 / brotli quality 11：构建时多花一点 CPU，换最小的传输量。 */
const GZIP_LEVEL = 9;
const BROTLI_QUALITY = 11;

const kb = (bytes) => Math.round((bytes / 1024) * 10) / 10;

function collectAssets(dir, found) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectAssets(full, found);
      continue;
    }
    if (!entry.isFile()) continue;
    const dot = entry.name.lastIndexOf(".");
    const extension = dot >= 0 ? entry.name.slice(dot).toLowerCase() : "";
    if (TARGET_EXTENSIONS.has(extension)) found.push(full);
  }
  return found;
}

/**
 * 预压缩一个构建目录；返回逐文件与合计体积（字节）。
 * @param {string} [distDir] 构建目录，缺省 web/dist。
 */
export function precompress(distDir = DEFAULT_DIST) {
  const root = resolve(distDir);
  const assetsDir = join(root, "assets");
  let assets;
  try {
    assets = collectAssets(assetsDir, []);
  } catch (error) {
    throw new Error(`[precompress] 找不到构建产物的 assets 目录：${assetsDir}（先跑 vite build，或用参数指明构建目录）`, {
      cause: error,
    });
  }
  assets.sort();

  const files = [];
  const totals = { raw: 0, gzip: 0, brotli: 0 };
  for (const source of assets) {
    const raw = readFileSync(source);
    const gzipped = gzipSync(raw, { level: GZIP_LEVEL });
    const brotli = brotliCompressSync(raw, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY },
    });
    writeFileSync(source + ".gz", gzipped);
    writeFileSync(source + ".br", brotli);

    const name = source.slice(assetsDir.length + 1).replace(/\\/g, "/");
    const file = {
      name,
      rawBytes: raw.length,
      gzipBytes: gzipped.length,
      brotliBytes: brotli.length,
    };
    files.push(file);
    totals.raw += raw.length;
    totals.gzip += gzipped.length;
    totals.brotli += brotli.length;
  }

  return { dir: root, count: files.length, files, totals };
}

function main(argv) {
  const args = argv.slice(2);
  const asJson = args.includes("--json");
  const dirFlagIndex = args.findIndex((arg) => arg === "--dir" || arg.startsWith("--dir="));
  let distDir = null;
  if (dirFlagIndex >= 0) {
    const flag = args[dirFlagIndex];
    distDir = flag.startsWith("--dir=") ? flag.slice("--dir=".length) : args[dirFlagIndex + 1];
    if (!distDir) {
      console.error("[precompress] --dir 后面要跟构建目录");
      return 2;
    }
  } else {
    distDir = args.find((arg) => !arg.startsWith("--")) ?? null;
  }

  let report;
  try {
    report = precompress(distDir ?? DEFAULT_DIST);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return 2;
  }

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return 0;
  }
  if (report.count === 0) {
    console.log(`[precompress] ${report.dir} 下没有可压缩的 js/css/svg`);
    return 0;
  }
  console.log("[precompress] 预压缩产物（gzip / brotli）");
  for (const file of report.files) {
    console.log(
      `  ${file.name.padEnd(44)} raw ${String(kb(file.rawBytes)).padStart(8)}KB  gz ${String(
        kb(file.gzipBytes),
      ).padStart(7)}KB  br ${String(kb(file.brotliBytes)).padStart(7)}KB`,
    );
  }
  console.log(
    `  ${"合计".padEnd(44)} raw ${String(kb(report.totals.raw)).padStart(8)}KB  gz ${String(
      kb(report.totals.gzip),
    ).padStart(7)}KB  br ${String(kb(report.totals.brotli)).padStart(7)}KB（${report.count} 个文件）`,
  );
  return 0;
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  process.exitCode = main(process.argv);
}
