import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("F17：改写编辑器脏状态接线", () => {
  it("上游改写编辑器用 canonical 语义比较，不再直接 JSON.stringify wire 与编辑态", () => {
    const source = readFileSync(new URL("./transforms-editor.tsx", import.meta.url), "utf8");
    expect(source).toContain("return !transformsDocumentEqual(value, loaded.data);");
    expect(source).not.toContain(
      "JSON.stringify(withoutBlankRules(value)) !== JSON.stringify(withoutBlankRules(loaded.data))",
    );
    const regions = readFileSync(new URL("../../lib/transforms/document.ts", import.meta.url), "utf8");
    expect(regions).toContain("export function transformsDocumentEqual(");
    expect(regions).toContain("export function globalRulesEqual(");
  });
});
