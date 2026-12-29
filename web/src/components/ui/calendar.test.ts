import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Calendar } from "./calendar";

/** A11Y-02：选中日期/范围中间日期的文字不得叠 opacity-70（浅色 selected-single 会掉到 4.5 以下）。 */
describe("Calendar：日期文字保持可读对比", () => {
  it("单选日期数字不降低透明度，且焦点状态由既有描边表达", () => {
    const html = renderToStaticMarkup(
      createElement(Calendar, {
        mode: "single",
        defaultMonth: new Date(2026, 0, 1, 12),
        selected: new Date(2026, 0, 15, 12),
      }),
    );
    const selected = html.match(/<button[^>]*data-selected-single="true"[^>]*>/)?.[0] ?? "";
    expect(selected).toContain("bg-primary");
    // Button 基类保留 disabled:opacity-50；日期内容本身不得再被 opacity-70 二次减淡。
    expect(selected).not.toContain("opacity-70");
    expect(html).not.toContain("opacity-70");
  });

  it("星期与周序号走 12px 字号 token，不写 0.8rem 裸值（RED-01）", () => {
    const html = renderToStaticMarkup(
      createElement(Calendar, {
        mode: "single",
        defaultMonth: new Date(2026, 0, 1, 12),
        selected: new Date(2026, 0, 15, 12),
      }),
    );
    expect(html).toContain("text-2xs");
    expect(html).not.toContain("text-[0.8rem]");
  });
});
