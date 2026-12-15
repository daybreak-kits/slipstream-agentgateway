/**
 * 票 166（规范 14.3、14.2）：响应式矩阵的页面清单必须含设置、运营设置、快速上手、
 * 模型试验、上游详情五类页面——审计里多个窄屏问题正落在这五类页面的盲区。
 *
 * 为什么单写一条检查：矩阵本身只出报告，CI 里是 report-only、不阻塞合入
 * （交底第 3 节待裁定第 3 条），所以「矩阵漏了页面」不能只靠矩阵自己的报告。
 * 这里直接读矩阵脚本的 MATRIX_PAGES，清单少一条就红。
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const source = readFileSync(
  new URL("../../../ops/checks/responsive_matrix.mjs", import.meta.url),
  "utf8",
);

/** 需要覆盖的页面：path 与矩阵清单里的写法逐字一致（上游详情是模板路径）。 */
const REQUIRED_PAGES: Array<{ path: string; label: string }> = [
  { path: "/settings/profile", label: "设置" },
  { path: "/ops-settings", label: "运营设置" },
  { path: "/", label: "快速上手" },
  { path: "/playground", label: "模型试验" },
  { path: "/upstreams/:id", label: "上游详情" },
];

/** 抠出 MATRIX_PAGES 数组字面量；清单改名或删掉时这里直接失败。 */
function pageListBlock(): string {
  const match = /const MATRIX_PAGES = \[(.*?)\n\];/s.exec(source);
  return match?.[1] ?? "";
}

describe("响应式矩阵页面清单", () => {
  it("存在显式页面清单且由主循环驱动", () => {
    expect(pageListBlock().trim().length).toBeGreaterThan(0);
    // 清单必须是真正被遍历的，不能只是脚本里躺着的一段常量。
    expect(source).toMatch(/for \(const spec of MATRIX_PAGES\)/);
  });

  it.each(REQUIRED_PAGES)("$label 在矩阵页面清单里", ({ path }) => {
    expect(pageListBlock()).toContain('path: "' + path + '"');
  });
});
