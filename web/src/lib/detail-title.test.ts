import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { composeDetailTitle } from "./detail-title";

const SRC = fileURLToPath(new URL("..", import.meta.url));

function source(relative: string): string {
  return readFileSync(join(SRC, relative), "utf8");
}

/**
 * 票 155：详情页顶栏标题跟随当前详情（页面名 · 对象名，规范 8.2）。
 * 顶栏标题由路由表按前缀匹配得到，详情名只能由页面在载入后递给外壳，
 * 所以这里一测拼接口径，二测两处详情页确实把它接上了（源码断言，覆盖边界：
 * 不证明渲染结果，只防接线被删）。
 */
describe("详情页顶栏标题（票 155，规范 8.2）", () => {
  it("页面名 · 对象名；没有详情名时只留页面名", () => {
    expect(composeDetailTitle("上游渠道", "openai-main")).toBe("上游渠道 · openai-main");
    expect(composeDetailTitle("模型管理", "gpt-4o")).toBe("模型管理 · gpt-4o");
    expect(composeDetailTitle("上游渠道", null)).toBe("上游渠道");
    expect(composeDetailTitle("上游渠道", "   ")).toBe("上游渠道");
  });

  it("上游详情与公开模型编辑器在载入详情后把名字递给外壳", () => {
    const upstream = source("pages/upstream_detail.tsx");
    expect(upstream).toContain("useSetDetailTitle(");
    const editor = source("components/models/public-model-editor.tsx");
    expect(editor).toContain("useSetDetailTitle(");
  });

  it("外壳按详情名改写页头标题，详情卸载后回落页面名", () => {
    const shell = source("components/layout/app-shell.tsx");
    expect(shell).toContain("useDetailTitle(");
    expect(shell).toContain("DetailTitleProvider");
  });
});
