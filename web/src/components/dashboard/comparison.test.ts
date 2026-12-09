import { describe, expect, it } from "vitest";

import type { OverviewPeriodOut } from "@/generated/contract";
import {
  COMPARISON_POLARITY,
  buildComparisons,
  comparisonPeriodText,
  makeComparison,
  previousFigures,
  type ComparisonFigures,
} from "./comparison";

/**
 * 看板环比（W13 票 99 / 117）：
 * 1. 对比值只跟同一时间窗的上一等长时段比（overview 的 previous），不改 timeseries 口径；
 * 2. 比较行对比卡面的大数字：缓存卡比缓存词元数、成本卡比成本金额；
 * 3. 上期为 0 或该指标上期不可得 → 「无上期数据对比」；没有上期数据时行照常渲染；
 * 4. 涨跌颜色按指标含义：费用与成本涨是警示、输出速度涨是成功、量类中性；
 * 5. ±1% 以内算噪声（approximate），颜色按中性、不给方向；
 * 6. 映射集中在本模块，页面与卡片不各写一份。
 */

const PREVIOUS: OverviewPeriodOut = {
  requests: 1000,
  error_count: 10,
  active_minutes: 100,
  input_tokens: 1000,
  output_tokens: 500,
  cache_read_tokens: 400,
  cache_write_tokens: 0,
  charge_micro: 1000,
  cost_micro: 800,
  margin_micro: 200,
  currency: "CNY",
  money_scope: "converted",
  fx_missing: [],
  latency_p50_ms: 200,
  latency_p95_ms: 400,
  ttft_p50_ms: 100,
  latency: {
    paired_samples: 120,
    min_samples: 5,
    ttft: { samples: 120, p50_ms: 300, p75_ms: 400, p95_ms: 500, p99_ms: 600 },
    total: { samples: 120, p50_ms: 200, p75_ms: 300, p95_ms: 400, p99_ms: 500 },
    all: {
      samples: 120,
      ttft: { samples: 120, p50_ms: 300, p75_ms: 400, p95_ms: 500 },
      total: { samples: 120, p50_ms: 200, p75_ms: 300, p95_ms: 400 },
    },
    output_speed: { samples: 90, tokens: 45000, generation_ms: 375000, tps: 120 },
  },
  estimate_note: "",
};

const CURRENT: ComparisonFigures = {
  requests: 1100,
  tokens: 1650,
  cacheTokens: 440,
  charge: 1200,
  cost: 900,
  outputSpeed: 150,
  rpm: 12,
  tpm: 16.5,
};

describe("涨跌极性表（集中一处，按指标含义定）", () => {
  it("量类（含缓存词元）中性，输出速度越高越好，费用与成本越低越好", () => {
    expect(COMPARISON_POLARITY.requests).toBe("neutral");
    expect(COMPARISON_POLARITY.tokens).toBe("neutral");
    expect(COMPARISON_POLARITY.cacheTokens).toBe("neutral");
    expect(COMPARISON_POLARITY.rpm).toBe("neutral");
    expect(COMPARISON_POLARITY.tpm).toBe("neutral");
    expect(COMPARISON_POLARITY.charge).toBe("lower-is-better");
    expect(COMPARISON_POLARITY.cost).toBe("lower-is-better");
    expect(COMPARISON_POLARITY.outputSpeed).toBe("higher-is-better");
  });
});

describe("单指标对比（变化率 + 语义色）", () => {
  it("中性指标涨跌都用中性色，不做价值判断", () => {
    expect(makeComparison(110, 100, "neutral")).toEqual({
      kind: "change",
      deltaPct: 10,
      tone: "neutral",
      approximate: false,
    });
    expect(makeComparison(90, 100, "neutral")).toEqual({
      kind: "change",
      deltaPct: -10,
      tone: "neutral",
      approximate: false,
    });
  });

  it("±1% 以内算噪声：颜色中性、标 approximate（卡片画约等号、不给箭头）", () => {
    expect(makeComparison(100.5, 100, "higher-is-better")).toEqual({
      kind: "change",
      deltaPct: 0.5,
      tone: "neutral",
      approximate: true,
    });
    expect(makeComparison(101, 100, "lower-is-better")).toMatchObject({ approximate: true });
    expect(makeComparison(99, 100, "lower-is-better")).toMatchObject({
      deltaPct: -1,
      approximate: true,
      tone: "neutral",
    });
    expect(makeComparison(102, 100, "lower-is-better")).toEqual({
      kind: "change",
      deltaPct: 2,
      tone: "warning",
      approximate: false,
    });
  });

  it("越高越好：涨成功、跌警示", () => {
    expect(makeComparison(110, 100, "higher-is-better")).toMatchObject({ tone: "success" });
    expect(makeComparison(90, 100, "higher-is-better")).toMatchObject({ tone: "warning" });
  });

  it("越低越好：费用涨是警示、跌是成功", () => {
    expect(makeComparison(1200, 1000, "lower-is-better")).toEqual({
      kind: "change",
      deltaPct: 20,
      tone: "warning",
      approximate: false,
    });
    expect(makeComparison(150, 200, "lower-is-better")).toEqual({
      kind: "change",
      deltaPct: -25,
      tone: "success",
      approximate: false,
    });
  });

  it("变化率保留一位小数（判断符号与噪声带都按四舍五入后的值）", () => {
    expect(makeComparison(103.2, 100, "neutral")).toMatchObject({ deltaPct: 3.2 });
    expect(makeComparison(100.04, 100, "neutral")).toEqual({
      kind: "change",
      deltaPct: 0,
      tone: "neutral",
      approximate: true,
    });
  });

  it("上期为 0 或缺失算不出百分比 → 无上期数据对比", () => {
    expect(makeComparison(100, 0, "neutral")).toEqual({ kind: "unavailable" });
    expect(makeComparison(100, null, "neutral")).toEqual({ kind: "unavailable" });
    expect(makeComparison(100, undefined, "neutral")).toEqual({ kind: "unavailable" });
  });

  it("当期指标不可得（无权限/无样本）时整行不渲染", () => {
    expect(makeComparison(null, 100, "neutral")).toBeUndefined();
    expect(makeComparison(undefined, 100, "neutral")).toBeUndefined();
  });
});

describe("上期口径换算（只从 overview previous 取数，不扩 timeseries）", () => {
  it("词元=入+出、缓存词元=缓读+缓写、成本=cost_micro、速率=量÷活跃分钟、输出速度走 latency.output_speed", () => {
    expect(previousFigures(PREVIOUS)).toEqual({
      requests: 1000,
      tokens: 1500,
      cacheTokens: 400,
      charge: 1000,
      cost: 800,
      outputSpeed: 120,
      rpm: 10,
      tpm: 15,
    });
  });

  it("上期没有活跃分钟/成本样本时对应指标为 null（后续显示无上期数据对比）", () => {
    const empty: OverviewPeriodOut = {
      ...PREVIOUS,
      active_minutes: 0,
      cost_micro: undefined as unknown as number,
      latency: {
        ...PREVIOUS.latency,
        output_speed: { ...PREVIOUS.latency.output_speed, tps: null },
      },
    };
    const figures = previousFigures(empty);
    expect(figures.rpm).toBeNull();
    expect(figures.tpm).toBeNull();
    expect(figures.cost).toBeNull();
    expect(figures.outputSpeed).toBeNull();
    expect(figures.cacheTokens).toBe(400);
  });
});

describe("八卡对比表（一次算全，页面不再各写一份）", () => {
  it("有上期时八项都给出变化率与语义色（缓存比词元数、成本比金额）", () => {
    const comparisons = buildComparisons({ current: CURRENT, previous: PREVIOUS });
    expect(comparisons.requests).toMatchObject({ deltaPct: 10, tone: "neutral" });
    expect(comparisons.tokens).toMatchObject({ deltaPct: 10, tone: "neutral" });
    expect(comparisons.cacheTokens).toMatchObject({ deltaPct: 10, tone: "neutral" });
    expect(comparisons.charge).toMatchObject({ deltaPct: 20, tone: "warning" });
    expect(comparisons.cost).toMatchObject({ deltaPct: 12.5, tone: "warning" });
    expect(comparisons.outputSpeed).toMatchObject({ deltaPct: 25, tone: "success" });
    expect(comparisons.rpm).toMatchObject({ deltaPct: 20, tone: "neutral" });
    expect(comparisons.tpm).toMatchObject({ deltaPct: 10, tone: "neutral" });
  });

  it("previous 为 null → 八项都是无上期数据对比（行照常渲染，不隐藏）", () => {
    const comparisons = buildComparisons({ current: CURRENT, previous: null });
    expect(Object.keys(comparisons).sort()).toEqual(
      ["cacheTokens", "charge", "cost", "outputSpeed", "requests", "rpm", "tokens", "tpm"].sort(),
    );
    for (const entry of Object.values(comparisons)) {
      expect(entry).toEqual({ kind: "unavailable" });
    }
  });

  it("previous 还没取到（undefined）→ 空表，行不渲染", () => {
    expect(buildComparisons({ current: CURRENT, previous: undefined })).toEqual({});
  });

  it("上期该指标不可得 → 该卡显示无上期数据对比，其它卡照常", () => {
    const partial: OverviewPeriodOut = {
      ...PREVIOUS,
      active_minutes: 0,
      latency: {
        ...PREVIOUS.latency,
        output_speed: { ...PREVIOUS.latency.output_speed, tps: null },
      },
    };
    const comparisons = buildComparisons({ current: CURRENT, previous: partial });
    expect(comparisons.outputSpeed).toEqual({ kind: "unavailable" });
    expect(comparisons.rpm).toEqual({ kind: "unavailable" });
    expect(comparisons.tpm).toEqual({ kind: "unavailable" });
    expect(comparisons.requests).toMatchObject({ kind: "change" });
  });

  it("当期该指标不可得（隐藏卡）时不给对比，卡片自然不渲染", () => {
    const comparisons = buildComparisons({
      current: { ...CURRENT, charge: null, cost: null },
      previous: PREVIOUS,
    });
    expect(comparisons.charge).toBeUndefined();
    expect(comparisons.cost).toBeUndefined();
    expect(comparisons.requests).toMatchObject({ kind: "change" });
  });
});

describe("对比时段文案", () => {
  it("对比时段文案写明区间（月-日 时:分 至 月-日 时:分）", () => {
    const from = new Date(2026, 10, 29, 17, 45).getTime();
    const to = new Date(2026, 11, 6, 17, 45).getTime();
    expect(comparisonPeriodText(from, to)).toBe("11-29 17:45 至 12-06 17:45");
    expect(comparisonPeriodText(null, null)).toBe("");
    expect(comparisonPeriodText(from, null)).toBe("");
  });
});
