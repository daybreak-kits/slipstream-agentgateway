import { describe, expect, it } from "vitest";

import type { OverviewPeriodOut } from "@/generated/contract";
import {
  COMPARISON_POLARITY,
  buildComparisons,
  comparisonPeriodText,
  comparisonText,
  comparisonToneClass,
  makeComparison,
  previousFigures,
  type ComparisonFigures,
} from "./comparison";

/**
 * 看板环比（W13 票 99）：
 * 1. 对比值只跟同一时间窗的上一个等长时段比（overview 的 previous），不改 timeseries 口径；
 * 2. 上期为 0 或该指标上期不可得 → 「上期无数据」，不硬算百分比；
 * 3. 涨跌颜色按指标含义：费用/P50 涨是警示、缓存命中率/毛利率涨是成功、量类中性；
 * 4. 映射集中在本模块，页面与卡片不各写一份。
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
  },
  estimate_note: "",
};

const CURRENT: ComparisonFigures = {
  requests: 1100,
  tokens: 1650,
  cacheHitRate: 0.44,
  charge: 1200,
  marginRate: 0.3,
  p50: 150,
  rpm: 12,
  tpm: 16.5,
};

describe("涨跌极性表（集中一处，按指标含义定）", () => {
  it("量类指标中性，缓存/毛利率越高越好，费用/P50 越低越好", () => {
    expect(COMPARISON_POLARITY.requests).toBe("neutral");
    expect(COMPARISON_POLARITY.tokens).toBe("neutral");
    expect(COMPARISON_POLARITY.rpm).toBe("neutral");
    expect(COMPARISON_POLARITY.tpm).toBe("neutral");
    expect(COMPARISON_POLARITY.cacheHitRate).toBe("higher-is-better");
    expect(COMPARISON_POLARITY.marginRate).toBe("higher-is-better");
    expect(COMPARISON_POLARITY.charge).toBe("lower-is-better");
    expect(COMPARISON_POLARITY.p50).toBe("lower-is-better");
  });
});

describe("单指标对比（变化率 + 语义色）", () => {
  it("中性指标涨跌都用中性色，不做价值判断", () => {
    expect(makeComparison(110, 100, "neutral")).toEqual({
      kind: "change",
      deltaPct: 10,
      tone: "neutral",
    });
    expect(makeComparison(90, 100, "neutral")).toEqual({
      kind: "change",
      deltaPct: -10,
      tone: "neutral",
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
    });
    expect(makeComparison(150, 200, "lower-is-better")).toEqual({
      kind: "change",
      deltaPct: -25,
      tone: "success",
    });
  });

  it("变化率保留一位小数（判断符号按四舍五入后的值）", () => {
    expect(makeComparison(103.2, 100, "neutral")).toMatchObject({ deltaPct: 3.2 });
    expect(makeComparison(100.04, 100, "neutral")).toEqual({
      kind: "change",
      deltaPct: 0,
      tone: "neutral",
    });
  });

  it("上期为 0 或缺失算不出百分比 → 上期无数据", () => {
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
  it("词元=入+出、缓存率=缓÷入、毛利率=(花费−成本)÷花费、速率=量÷活跃分钟、P50 走配对样本", () => {
    expect(previousFigures(PREVIOUS)).toEqual({
      requests: 1000,
      tokens: 1500,
      cacheHitRate: 0.4,
      charge: 1000,
      marginRate: 0.2,
      p50: 200,
      rpm: 10,
      tpm: 15,
    });
  });

  it("上期没有活跃分钟/缓存/花费样本时对应指标为 null（后续显示上期无数据）", () => {
    const empty: OverviewPeriodOut = {
      ...PREVIOUS,
      active_minutes: 0,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      charge_micro: 0,
      cost_micro: 0,
      latency: { ...PREVIOUS.latency, total: { ...PREVIOUS.latency.total, p50_ms: null } },
    };
    const figures = previousFigures(empty);
    expect(figures.rpm).toBeNull();
    expect(figures.tpm).toBeNull();
    expect(figures.cacheHitRate).toBeNull();
    expect(figures.marginRate).toBeNull();
    expect(figures.p50).toBeNull();
  });

  it("金额键被权限整键删除时毛利率不硬算", () => {
    const withoutCost = { ...PREVIOUS, cost_micro: undefined as unknown as number };
    expect(previousFigures(withoutCost).marginRate).toBeNull();
  });
});

describe("八卡对比表（一次算全，页面不再各写一份）", () => {
  it("有上期时八项都给出变化率与语义色", () => {
    const comparisons = buildComparisons({ current: CURRENT, previous: PREVIOUS });
    expect(comparisons.requests).toMatchObject({ deltaPct: 10, tone: "neutral" });
    expect(comparisons.tokens).toMatchObject({ deltaPct: 10, tone: "neutral" });
    expect(comparisons.cacheHitRate).toMatchObject({ deltaPct: 10, tone: "success" });
    expect(comparisons.charge).toMatchObject({ deltaPct: 20, tone: "warning" });
    expect(comparisons.marginRate).toMatchObject({ deltaPct: 50, tone: "success" });
    expect(comparisons.p50).toMatchObject({ deltaPct: -25, tone: "success" });
    expect(comparisons.rpm).toMatchObject({ deltaPct: 20, tone: "neutral" });
    expect(comparisons.tpm).toMatchObject({ deltaPct: 10, tone: "neutral" });
  });

  it("previous 为空 → 不返回任何对比（整行不显示）", () => {
    expect(buildComparisons({ current: CURRENT, previous: null })).toEqual({});
    expect(buildComparisons({ current: CURRENT, previous: undefined })).toEqual({});
  });

  it("上期该指标不可得 → 该卡显示上期无数据，其它卡照常", () => {
    const partial: OverviewPeriodOut = {
      ...PREVIOUS,
      active_minutes: 0,
      latency: { ...PREVIOUS.latency, total: { ...PREVIOUS.latency.total, p50_ms: null } },
    };
    const comparisons = buildComparisons({ current: CURRENT, previous: partial });
    expect(comparisons.p50).toEqual({ kind: "unavailable" });
    expect(comparisons.rpm).toEqual({ kind: "unavailable" });
    expect(comparisons.tpm).toEqual({ kind: "unavailable" });
    expect(comparisons.requests).toMatchObject({ kind: "change" });
  });

  it("当期该指标不可得（隐藏卡）时不给对比，卡片自然不渲染", () => {
    const comparisons = buildComparisons({
      current: { ...CURRENT, charge: null, marginRate: null },
      previous: PREVIOUS,
    });
    expect(comparisons.charge).toBeUndefined();
    expect(comparisons.marginRate).toBeUndefined();
    expect(comparisons.requests).toMatchObject({ kind: "change" });
  });
});

describe("对比文案与颜色类", () => {
  it("变化行写「较上期 +3.2%」，负值带负号，零写 0.0%", () => {
    expect(comparisonText({ kind: "change", deltaPct: 3.2, tone: "success" })).toBe(
      "较上期 +3.2%",
    );
    expect(comparisonText({ kind: "change", deltaPct: -3.2, tone: "warning" })).toBe(
      "较上期 -3.2%",
    );
    expect(comparisonText({ kind: "change", deltaPct: 0, tone: "neutral" })).toBe("较上期 0.0%");
    expect(comparisonText({ kind: "unavailable" })).toBe("上期无数据");
  });

  it("语义色只走 semantic-tone 的文本色，中性用弱化文字", () => {
    expect(comparisonToneClass("success")).toBe("text-success-text");
    expect(comparisonToneClass("warning")).toBe("text-warning-text");
    expect(comparisonToneClass("neutral")).toBe("text-faint");
  });

  it("对比时段文案写明区间（月-日 时:分 至 月-日 时:分）", () => {
    const from = new Date(2026, 10, 29, 17, 45).getTime();
    const to = new Date(2026, 11, 6, 17, 45).getTime();
    expect(comparisonPeriodText(from, to)).toBe("11-29 17:45 至 12-06 17:45");
    expect(comparisonPeriodText(null, null)).toBe("");
    expect(comparisonPeriodText(from, null)).toBe("");
  });
});
