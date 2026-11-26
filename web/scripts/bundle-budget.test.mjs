import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { analyzeDashboardBudget, findChartLibraryLeftovers } from "./bundle-budget.mjs";

const created = [];

function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), "slipstream-bundle-"));
  created.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const INDEX_HTML = `<!doctype html><html><head>
<script type="module" crossorigin src="/assets/index-aaaa.js"></script>
<link rel="modulepreload" crossorigin href="/assets/react-bbbb.js">
<link rel="stylesheet" crossorigin href="/assets/index-cccc.css">
</head><body></body></html>`;

const MAP = `const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/index-aaaa.js","assets/react-bbbb.js","assets/dashboard-dddd.js","assets/echarts-jjjj.js","assets/other-oooo.js","assets/margin-mmmm.js"])))`;
const ENTRY = `${MAP};const routes={dashboard:lazy(()=>G(()=>import("./dashboard-dddd.js"),__vite__mapDeps([2,3]))),other:lazy(()=>import("./other-oooo.js"))};`;
const DASHBOARD = `import"./echarts-jjjj.js";import("./margin-mmmm.js"),__vite__mapDeps([5]);export const d=1;`;

function standardBuild(overrides = {}) {
  return fixture({
    "index.html": INDEX_HTML,
    "assets/index-aaaa.js": ENTRY,
    "assets/react-bbbb.js": "export const r=1;",
    "assets/index-cccc.css": "body{color:#111}",
    "assets/dashboard-dddd.js": DASHBOARD,
    "assets/echarts-jjjj.js": "export const e=1;",
    "assets/other-oooo.js": "export const o=1;",
    "assets/margin-mmmm.js": String.raw`import"./react-bbbb.js";export const m="坐在利润率上";`,
    ...overrides,
  });
}

describe("数据看板这一页的下载量预算", () => {
  it("只算首包 + 看板路由依赖 + 看板内动态加载的毛利块，不含别的页面", () => {
    const dir = standardBuild();
    const report = analyzeDashboardBudget(dir, { maxKb: 500 });
    expect(report.assets).toEqual(
      expect.arrayContaining([
        "index-aaaa.js",
        "react-bbbb.js",
        "index-cccc.css",
        "dashboard-dddd.js",
        "echarts-jjjj.js",
        "margin-mmmm.js",
      ]),
    );
    expect(report.assets).not.toContain("other-oooo.js");
    expect(report.dashboardChunk).toBe("dashboard-dddd.js");
    expect(report.dynamicAssets).toEqual(["margin-mmmm.js"]);
    expect(report.brotliKb).toBeGreaterThan(0);
    expect(report.gzipKb).toBeGreaterThan(0);
    expect(report.encoding).toBe("br");
    expect(report.failures).toEqual([]);
  });

  it("超出阈值时给出失败项", () => {
    const dir = standardBuild();
    const report = analyzeDashboardBudget(dir, { maxKb: 0.0001 });
    expect(report.failures.join("\n")).toContain("数据看板");
    expect(report.failures.join("\n")).toContain("500KB".replace("500", "0.0001"));
  });

  it("构建目录没有看板路由时直接报错，不静默通过", () => {
    const dir = fixture({
      "index.html": INDEX_HTML,
      "assets/index-aaaa.js": `${MAP};const routes={};`,
      "assets/react-bbbb.js": "export const r=1;",
      "assets/index-cccc.css": "body{color:#111}",
    });
    expect(() => analyzeDashboardBudget(dir, { maxKb: 500 })).toThrow(/dashboard/);
  });
});

describe("图表库残留检查", () => {
  it("发现构建产物里的 recharts chunk 与 package.json 依赖都算失败", () => {
    const dir = standardBuild({ "assets/recharts-rrrr.js": "export const r=1;" });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ dependencies: { echarts: "^6.1.0", recharts: "^3.10.1" } }),
    );
    const leftovers = findChartLibraryLeftovers(dir, join(dir, "package.json"));
    expect(leftovers).toEqual(
      expect.arrayContaining([
        expect.stringContaining("recharts-rrrr.js"),
        expect.stringContaining("package.json"),
      ]),
    );
  });

  it("只剩 echarts 时没有残留", () => {
    const dir = standardBuild();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ dependencies: { echarts: "^6.1.0" } }),
    );
    expect(findChartLibraryLeftovers(dir, join(dir, "package.json"))).toEqual([]);
  });
});
