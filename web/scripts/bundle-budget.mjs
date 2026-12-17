/**
 * 数据看板这一页的下载量预算（W10 票 65 / ADR-042）。
 *
 * 看板页的下载集合 = index.html 首包（入口 + modulepreload + 样式）
 *   ∪ 入口里 dashboard 动态 import 的 __vite__mapDeps 依赖
 *   ∪ dashboard chunk 内动态 import 的懒加载块（毛利块，仅成本权限用户会加载）
 *   ∪ 上述 chunk 的传递静态依赖。
 *
 * 体积按「实际会发给浏览器的压缩产物」计算：构建期 precompress 已生成
 * 同名 .br/.gz 时直接取文件大小；没有时用同一档参数（brotli q11 / gzip 9）
 * 现算，模拟构建期预压缩。用户平台优先发 br（spa.py 的 _PRECOMPRESSED_CODINGS），
 * 所以预算以 br 为准，同时把 gzip 数字一并报出来。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";

const GZIP_LEVEL = 9;
const BROTLI_QUALITY = 11;
/** 数据看板这一页的默认预算（KB）：全仓唯一默认值（票 189），check-bundle 与 perf_baseline 都读它。 */
export const DEFAULT_DASHBOARD_MAX_KB = 500;

const kb = (bytes) => Math.round((bytes / 1024) * 10) / 10;
const baseName = (url) => url.split("/").pop();

function readAssets(distDir) {
  const assetsDir = join(distDir, "assets");
  let names;
  try {
    names = readdirSync(assetsDir);
  } catch (error) {
    throw new Error(`找不到构建产物的 assets 目录：${assetsDir}（先跑 vite build）`, {
      cause: error,
    });
  }
  const js = new Map();
  const css = new Set();
  for (const name of names) {
    const file = join(assetsDir, name);
    if (name.endsWith(".js")) js.set(name, readFileSync(file, "utf8"));
    else if (name.endsWith(".css")) css.add(name);
  }
  return { assetsDir, js, css };
}

function staticDependencies(source) {
  const found = new Set();
  for (const match of source.matchAll(/from"\.\/([^"]+\.js)"/g)) found.add(match[1]);
  for (const match of source.matchAll(/import"\.\/([^"]+\.js)"/g)) found.add(match[1]);
  return found;
}

/** 入口里的 __vite__mapDeps 全局资产表；Vite 用它给动态 import 预加载依赖。 */
function parseMapDeps(entrySource) {
  const match = entrySource.match(/(?:m\.f\s*\|\|\s*\(m\.f\s*=\s*)(\[[^\]]*\])/);
  if (!match) return [];
  try {
    const parsed = JSON.parse(match[1]);
    return Array.isArray(parsed) ? parsed.map((item) => baseName(String(item))) : [];
  } catch {
    return [];
  }
}

function dynamicImports(source) {
  const found = new Set();
  // import("./x.js") 或 import("./x.js"),__vite__mapDeps([...])。
  // 这里只取动态目标本身：Vite 在 chunk 内还会带一份局部 __vite__mapDeps 表，
  // 那是给 modulepreload 用的静态依赖索引，跟入口的全局表不是同一份，不能混用；
  // 目标的静态依赖由后面的 import 闭包补齐。
  for (const match of source.matchAll(/import\("\.\/([^"]+\.js)"\)/g)) {
    found.add(match[1]);
  }
  return [...found];
}

/** 入口里 dashboard 路由的 lazy import：目标 chunk + Vite 预加载的静态依赖。 */
function findDashboardImport(entrySource, mapDeps) {
  const candidates = [];
  for (const match of entrySource.matchAll(
    /import\("\.\/([^"]+\.js)"\)(?:\s*,\s*__vite__mapDeps\(\[([0-9,\s]+)\]\))?/g,
  )) {
    if (!match[1].startsWith("dashboard-")) continue;
    const deps = match[2]
      ? match[2]
          .split(",")
          .map((index) => mapDeps[Number(index)])
          .filter(Boolean)
      : [];
    candidates.push({ target: match[1], deps });
  }
  if (candidates.length === 0) {
    throw new Error("构建产物里找不到 dashboard 路由的动态 import（路由级 lazy 未生效）");
  }
  return candidates[0];
}

function encodedBytes(assetsDir, name, encoding) {
  const file = join(assetsDir, name);
  const suffix = encoding === "br" ? ".br" : ".gz";
  if (existsSync(file + suffix)) {
    return { bytes: readFileSync(file + suffix).length, precompressed: true };
  }
  const raw = readFileSync(file);
  const bytes =
    encoding === "br"
      ? brotliCompressSync(raw, {
          params: { [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY },
        }).length
      : gzipSync(raw, { level: GZIP_LEVEL }).length;
  return { bytes, precompressed: false };
}

/**
 * 计算数据看板这一页的下载量。
 * @param {string} distDir 构建目录
 * @param {{maxKb?: number}} [options]
 */
export function analyzeDashboardBudget(distDir, options = {}) {
  const maxKb = Number(options.maxKb ?? DEFAULT_DASHBOARD_MAX_KB);
  if (!Number.isFinite(maxKb) || maxKb <= 0) {
    throw new Error(`数据看板预算阈值不合法：${maxKb}（BUNDLE_DASHBOARD_MAX_KB）`);
  }
  const indexPath = join(distDir, "index.html");
  if (!existsSync(indexPath)) {
    throw new Error(`${indexPath} 不存在，先跑 vite build（或给对构建目录）`);
  }
  const html = readFileSync(indexPath, "utf8");
  const { assetsDir, js, css } = readAssets(distDir);

  const entryUrl = (html.match(/<script[^>]+src="([^"]+\.js)"/) ?? [])[1];
  if (!entryUrl) throw new Error("index.html 里找不到入口 script");
  const entry = baseName(entryUrl);
  const preloads = [...html.matchAll(/<link[^>]+rel="modulepreload"[^>]*href="([^"]+\.js)"/g)].map(
    (match) => baseName(match[1]),
  );
  const styles = [
    ...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+\.(?:css|js))"/g),
  ].map((match) => baseName(match[1]));

  const mapDeps = parseMapDeps(js.get(entry) ?? "");
  const dashboard = findDashboardImport(js.get(entry) ?? "", mapDeps);
  const dynamicAssets = js.has(dashboard.target) ? dynamicImports(js.get(dashboard.target)) : [];

  const selected = new Set([entry, ...preloads, ...styles, ...dashboard.deps, ...dynamicAssets]);
  // 静态闭包：mapDeps 已经是传递依赖，但仍兜一层，防止入口表与 chunk 实际 import 漂移。
  const stack = [...selected];
  while (stack.length > 0) {
    const name = stack.pop();
    if (!js.has(name)) continue;
    for (const dependency of staticDependencies(js.get(name))) {
      if (!selected.has(dependency)) {
        selected.add(dependency);
        stack.push(dependency);
      }
    }
  }

  const files = [...selected]
    .filter((name) => js.has(name) || css.has(name))
    .sort()
    .map((name) => {
      const gzip = encodedBytes(assetsDir, name, "gzip");
      const brotli = encodedBytes(assetsDir, name, "br");
      return {
        name,
        gzipKb: kb(gzip.bytes),
        brotliKb: kb(brotli.bytes),
        gzipBytes: gzip.bytes,
        brotliBytes: brotli.bytes,
      };
    });

  const gzipBytes = files.reduce((sum, file) => sum + file.gzipBytes, 0);
  const brotliBytes = files.reduce((sum, file) => sum + file.brotliBytes, 0);
  const gzipKb = kb(gzipBytes);
  const brotliKb = kb(brotliBytes);
  const failures = [];
  if (brotliKb > maxKb) {
    failures.push(
      `数据看板这一页 br 压缩后 ${brotliKb}KB 超过预算 ${maxKb}KB（gzip ${gzipKb}KB），先别把新依赖拉进看板首屏`,
    );
  }

  return {
    dashboardChunk: dashboard.target,
    dynamicAssets,
    assets: files.map((file) => file.name),
    files,
    gzipKb,
    brotliKb,
    encoding: "br",
    maxKb,
    failures,
  };
}

/**
 * 图表库收敛后的残留检查：构建产物不能再有 recharts chunk，package.json 也不能再声明它。
 * @param {string} distDir 构建目录
 * @param {string} packageJsonPath web/package.json
 */
export function findChartLibraryLeftovers(distDir, packageJsonPath) {
  const leftovers = [];
  const assetsDir = join(distDir, "assets");
  if (existsSync(assetsDir)) {
    for (const name of readdirSync(assetsDir)) {
      if (name.startsWith("recharts-")) {
        leftovers.push(`构建产物里仍有 recharts chunk：${name}`);
      }
    }
  }
  if (existsSync(packageJsonPath)) {
    try {
      const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8"));
      for (const group of ["dependencies", "devDependencies", "peerDependencies"]) {
        if (pkg[group] && Object.hasOwn(pkg[group], "recharts")) {
          leftovers.push(`package.json 的 ${group} 仍声明 recharts`);
        }
      }
    } catch (error) {
      leftovers.push(`package.json 解析失败：${error instanceof Error ? error.message : error}`);
    }
  }
  return leftovers;
}
