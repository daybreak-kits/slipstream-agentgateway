import { TrendingDown, TrendingUp, Minus } from "lucide-react";
import { describe, expect, it } from "vitest";

import { balanceDeltaPresentation } from "./balance-direction";

describe("余额增减方向的前端语义表达", () => {
  it("增加用成功绿+上行图标，扣减用危险红+下行图标，零为中性且不只靠颜色", () => {
    const increased = balanceDeltaPresentation(50_000_000);
    expect(increased).toMatchObject({
      direction: "increase",
      tone: "success",
      colorClass: "text-success-text",
      label: "增加余额",
      Icon: TrendingUp,
    });
    const decreased = balanceDeltaPresentation(-50_000_000);
    expect(decreased).toMatchObject({
      direction: "decrease",
      tone: "danger",
      colorClass: "text-danger-text",
      label: "扣减余额",
      Icon: TrendingDown,
    });
    const unchanged = balanceDeltaPresentation(0);
    expect(unchanged).toMatchObject({
      direction: "neutral",
      tone: "neutral",
      colorClass: "text-neutral-text",
      label: "余额不变",
      Icon: Minus,
    });
    expect(increased.label).not.toBe(decreased.label);
  });
});
