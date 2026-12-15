import { describe, expect, it } from "vitest";

import { cn } from "./utils";

/**
 * 项目字号档（DESIGN.md 第 2 节）：text-metric（20/28）与 text-h1（24/32）是本项目自定义的
 * Tailwind 类名。tailwind-merge 默认把它们归到「文字颜色」组，后写的颜色 token 会静默吃掉
 * 字号（指标卡的数值一度退回默认字号）。cn() 已用 extendTailwindMerge 把它们登记进字号组。
 */
describe("cn：项目字号档不被颜色 token 吃掉", () => {
  it("字号与颜色可以同时存在，后写的颜色不再吃掉字号", () => {
    expect(cn("text-metric text-danger-text")).toBe("text-metric text-danger-text");
    expect(cn("text-h1 text-body")).toBe("text-h1 text-body");
    expect(cn("text-metric font-semibold text-title")).toBe(
      "text-metric font-semibold text-title",
    );
  });

  it("同组内后写的仍然覆盖先写的（twMerge 的常规行为不变）", () => {
    expect(cn("text-metric text-h1")).toBe("text-h1");
    expect(cn("text-h1 text-metric")).toBe("text-metric");
  });

  it("Tailwind 自带的 T 恤码字号本来就归在字号组，不受影响", () => {
    expect(cn("text-2xs text-faint")).toBe("text-2xs text-faint");
    expect(cn("text-2sm text-faint")).toBe("text-2sm text-faint");
  });
});
