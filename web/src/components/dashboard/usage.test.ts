import { describe, expect, it } from "vitest";

import { deriveUsageTokens, netInputTokens } from "./usage";

describe("看板词元净输入口径（ADR-075 / A02）：folded 扣缓存、parallel 保持输入", () => {
  it("folded：input >= cached 时净输入 = input - (read + write)", () => {
    expect(netInputTokens(1_000_000, 600_000, 200_000)).toBe(200_000);
    expect(netInputTokens(1200, 440, 0)).toBe(760);
    expect(
      deriveUsageTokens({ input_tokens: 1200, cache_read_tokens: 440, output_tokens: 500 }),
    ).toMatchObject({
      inputTokens: 760,
      cacheTokens: 440,
      outputTokens: 500,
    });
  });

  it("folded 边界：input == cached 时净输入为 0，不出现负数", () => {
    expect(netInputTokens(800, 600, 200)).toBe(0);
    expect(netInputTokens(0, 0, 0)).toBe(0);
    expect(netInputTokens(100, 100, 0)).toBe(0);
  });

  it("parallel：input < cached 时输入保持原值，不扣成负数或 0", () => {
    expect(netInputTokens(100, 600, 200)).toBe(100);
    expect(netInputTokens(0, 10, 0)).toBe(0);
    expect(netInputTokens(50, 0, 200)).toBe(50);
    expect(
      deriveUsageTokens({
        input_tokens: 100,
        cache_read_tokens: 600,
        cache_write_tokens: 200,
        output_tokens: 50,
        tokens: 150,
      }),
    ).toEqual({
      inputTokens: 100,
      cacheTokens: 800,
      outputTokens: 50,
      totalTokens: 150,
      cacheRatio: null,
    });
  });

  it("无缓存时口径不变；缺失/异常计数降级为 0，不产生 NaN", () => {
    expect(deriveUsageTokens({ input_tokens: 300, output_tokens: 70, tokens: 370 })).toEqual({
      inputTokens: 300,
      cacheTokens: 0,
      outputTokens: 70,
      totalTokens: 370,
      cacheRatio: null,
    });
    expect(deriveUsageTokens(undefined)).toEqual({
      inputTokens: 0,
      cacheTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cacheRatio: null,
    });
    expect(netInputTokens(-5, -2, NaN)).toBe(0);
  });

  it("优先使用后端返回的总词元与命中率，不另算第二套", () => {
    const derived = deriveUsageTokens({
      input_tokens: 100,
      cache_read_tokens: 600,
      cache_write_tokens: 200,
      output_tokens: 50,
      tokens: 999,
      cache_ratio: 88.9,
    });
    expect(derived.totalTokens).toBe(999);
    expect(derived.cacheRatio).toBe(88.9);
    // 后端未下发 tokens 时才用展示口径回退合计
    expect(
      deriveUsageTokens({
        input_tokens: 100,
        cache_read_tokens: 600,
        cache_write_tokens: 200,
        output_tokens: 50,
      }).totalTokens,
    ).toBe(950);
  });
});
