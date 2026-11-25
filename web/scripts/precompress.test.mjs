import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

import { afterEach, describe, expect, it } from "vitest";

import { precompress } from "./precompress.mjs";

const created = [];

function makeDist() {
  const dist = mkdtempSync(join(tmpdir(), "slipstream-precompress-"));
  created.push(dist);
  mkdirSync(join(dist, "assets"), { recursive: true });
  writeFileSync(join(dist, "index.html"), "<!doctype html><div id=root></div>");
  writeFileSync(join(dist, "assets", "app-abc.js"), "console.log('hello');".repeat(50));
  writeFileSync(join(dist, "assets", "app-abc.js.map"), "{}");
  writeFileSync(join(dist, "assets", "theme.css"), ".a{color:red}".repeat(20));
  writeFileSync(join(dist, "assets", "icon.svg"), "<svg>" + "<path d='M0 0'/>".repeat(10) + "</svg>");
  return dist;
}

afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("precompress", () => {
  it("writes .gz and .br next to every js/css/svg asset and keeps the originals", () => {
    const dist = makeDist();
    const report = precompress(dist);

    expect(report.files.map((file) => file.name).sort()).toEqual([
      "app-abc.js",
      "icon.svg",
      "theme.css",
    ]);
    for (const name of ["app-abc.js", "theme.css", "icon.svg"]) {
      const raw = readFileSync(join(dist, "assets", name));
      const gz = readFileSync(join(dist, "assets", name + ".gz"));
      const br = readFileSync(join(dist, "assets", name + ".br"));
      expect(gunzipSync(gz)).toEqual(raw);
      expect(brotliDecompressSync(br)).toEqual(raw);
      // The original file is untouched, and the build-only map is not compressed.
      expect(raw.length).toBeGreaterThan(0);
    }
    expect(readFileSync(join(dist, "assets", "app-abc.js"), "utf8")).toContain("console.log");
    expect(() => readFileSync(join(dist, "assets", "app-abc.js.map.gz"))).toThrow();
    expect(() => readFileSync(join(dist, "index.html.gz"))).toThrow();
  });

  it("is idempotent: a second run yields byte-identical compressed files", () => {
    const dist = makeDist();
    precompress(dist);
    const first = ["app-abc.js", "theme.css", "icon.svg"].map((name) => ({
      name,
      gz: readFileSync(join(dist, "assets", name + ".gz")),
      br: readFileSync(join(dist, "assets", name + ".br")),
    }));

    precompress(dist);

    for (const { name, gz, br } of first) {
      expect(readFileSync(join(dist, "assets", name + ".gz"))).toEqual(gz);
      expect(readFileSync(join(dist, "assets", name + ".br"))).toEqual(br);
    }
  });

  it("reports the raw and compressed byte totals", () => {
    const dist = makeDist();
    const report = precompress(dist);

    expect(report.count).toBe(3);
    expect(report.totals.raw).toBeGreaterThan(report.totals.gzip);
    expect(report.totals.raw).toBeGreaterThan(report.totals.brotli);
    for (const file of report.files) {
      expect(file.gzipBytes).toBe(readFileSync(join(dist, "assets", file.name + ".gz")).length);
      expect(file.brotliBytes).toBe(readFileSync(join(dist, "assets", file.name + ".br")).length);
    }
  });

  it("fails with a clear error when the build directory is missing", () => {
    expect(() => precompress(join(tmpdir(), "slipstream-does-not-exist-" + Date.now()))).toThrow(
      /assets/,
    );
  });
});
