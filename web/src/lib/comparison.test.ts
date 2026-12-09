import { describe, expect, it } from "vitest";

import { comparisonDirection, comparisonText, comparisonToneClass } from "./comparison";

/**
 * 对比行展示层（W13 票 99 / 117）：文案、语义色与方向。
 * 指标极性、变化率数学与时段文案在看板（components/dashboard/comparison.ts）。
 */

describe("对比文案与颜色类", () => {
  it("变化行写「较上期 +3.2%」，负值带负号，零写 0.0%", () => {
    expect(
      comparisonText({ kind: "change", deltaPct: 3.2, tone: "success", approximate: false }),
    ).toBe("较上期 +3.2%");
    expect(
      comparisonText({ kind: "change", deltaPct: -3.2, tone: "warning", approximate: false }),
    ).toBe("较上期 -3.2%");
    expect(
      comparisonText({ kind: "change", deltaPct: 0, tone: "neutral", approximate: true }),
    ).toBe("较上期 0.0%");
    expect(comparisonText({ kind: "unavailable" })).toBe("无上期数据对比");
  });

  it("语义色只走 semantic-tone 的文本色，中性用弱化文字", () => {
    expect(comparisonToneClass("success")).toBe("text-success-text");
    expect(comparisonToneClass("warning")).toBe("text-warning-text");
    expect(comparisonToneClass("neutral")).toBe("text-faint");
  });

  it("方向决定箭头与读屏文案：无上期数据或 ±1% 噪声带内没有方向", () => {
    expect(
      comparisonDirection({ kind: "change", deltaPct: 3.2, tone: "success", approximate: false }),
    ).toBe("up");
    expect(
      comparisonDirection({ kind: "change", deltaPct: -3.2, tone: "warning", approximate: false }),
    ).toBe("down");
    // 0 与 ±1% 都落在噪声带（approximate），没有方向。
    expect(
      comparisonDirection({ kind: "change", deltaPct: 0, tone: "neutral", approximate: true }),
    ).toBeNull();
    expect(
      comparisonDirection({ kind: "change", deltaPct: 0.6, tone: "neutral", approximate: true }),
    ).toBeNull();
    expect(comparisonDirection({ kind: "unavailable" })).toBeNull();
  });
});
