import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { TimeWindow } from "@/components/time-range-picker";

import { BOOTSTRAP_QUERY_KEY } from "@/lib/bootstrap";
import { PermissionsProvider } from "@/lib/permissions";
import { queryClient } from "@/lib/query-client";
import type { LatencyReportOut, OverviewPeriodOut, ReportsOverviewOut } from "@/generated/contract";

import { DashboardKpis } from "./metric-cards";
import type { TimeseriesReport } from "./report-types";

/**
 * 看板八卡环比（W13 票 99）：
 * 1. 八张卡数字下面都有一行「较上期 ±x%」，说明里写明对比时段；
 * 2. 比较行对比卡面大数字（缓存比词元数、成本比金额）；算不出 → 「无上期数据对比」；
 * 3. 涨跌色按指标含义：费用与成本涨警示、输出速度涨成功、量类中性；±1% 内按中性；
 * 4. 对比值加载有骨架、失败有带重试的提示，且不影响本期数字。
 */

const NOW = new Date(2026, 11, 6, 17, 45).getTime();
const PREVIOUS_FROM = new Date(2026, 10, 29, 17, 45).getTime();
const PERIOD_TEXT = "11-29 17:45 至 12-06 17:45";

const TIMESERIES = {
  currency: "CNY",
  totals: {
    requests: 1100,
    error_count: 11,
    input_tokens: 1200,
    cache_read_tokens: 440,
    cache_write_tokens: 0,
    output_tokens: 500,
    tokens: 1700,
    active_minutes: 100,
    peak_rpm: 120,
    peak_tpm: 5000,
    charge_micro: 1200,
    cost_micro: 900,
  },
} as unknown as TimeseriesReport;

const LATENCY = {
  total: { p50_ms: 150, p95_ms: 400 },
  paired_samples: 120,
  min_samples: 5,
  output_speed: { samples: 90, tokens: 45000, generation_ms: 375000, tps: 150 },
} as unknown as LatencyReportOut;

const PREVIOUS: OverviewPeriodOut = {
  requests: 1000,
  error_count: 10,
  active_minutes: 100,
  input_tokens: 1000,
  output_tokens: 500,
  cache_read_tokens: 300,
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
    output_speed: { samples: 90, tokens: 36000, generation_ms: 300000, tps: 120 },
  },
  estimate_note: "",
};

function overviewWith(previous: OverviewPeriodOut | null): ReportsOverviewOut {
  return {
    ...PREVIOUS,
    previous,
    previous_from_ms: previous ? PREVIOUS_FROM : null,
    previous_to_ms: previous ? NOW : null,
  };
}

const BOOTSTRAP = {
  user: {
    id: "u-1",
    username: "admin",
    name: "管理员",
    role: "admin",
    status: "active",
    permissions: ["billing:spend", "billing:cost"],
  },
  preferences: { theme: "light" },
  gateway: {},
  config: { latest_revision: null },
  backend: { version: "test" },
};

type KpisProps = Parameters<typeof DashboardKpis>[0];

function renderKpis(props: KpisProps): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(BOOTSTRAP_QUERY_KEY, BOOTSTRAP);
  const tree: ReactNode = createElement(
    QueryClientProvider,
    { client },
    createElement(PermissionsProvider, null, createElement(DashboardKpis, props)),
  );
  return renderToStaticMarkup(tree);
}

const DEFAULT_WINDOW: TimeWindow = { kind: "range", value: "24h" };

const baseProps: KpisProps = {
  data: TIMESERIES,
  latency: LATENCY,
  timeWindow: DEFAULT_WINDOW,
  loading: false,
  error: null,
  onRetry: () => {},
  overview: overviewWith(PREVIOUS),
};

/** 指定权限渲染（下钻链接要 logs:read；链接需要路由上下文）。 */
function renderKpisWith(permissions: string[], props: KpisProps): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(BOOTSTRAP_QUERY_KEY, {
    ...BOOTSTRAP,
    user: { ...BOOTSTRAP.user, permissions },
  });
  const tree: ReactNode = createElement(
    QueryClientProvider,
    { client },
    createElement(
      PermissionsProvider,
      null,
      createElement(MemoryRouter, null, createElement(DashboardKpis, props)),
    ),
  );
  return renderToStaticMarkup(tree);
}

/** 卡片正文按 data-slot 切开：每张卡的对比行只跟自己的指标语义有关。 */
function cardChunk(html: string, label: string): string {
  const chunks = html.split('data-slot="metric-card-body"');
  const found = chunks.find((chunk) => chunk.includes(">" + label + "<"));
  if (!found) throw new Error("找不到指标卡：" + label);
  return found;
}

describe("八卡对比行", () => {
  it("并行上报（input < cached）时净输入保持原值，不显示 0 或负数", () => {
    const parallel = {
      ...TIMESERIES,
      totals: {
        ...TIMESERIES.totals,
        input_tokens: 100,
        cache_read_tokens: 600,
        cache_write_tokens: 200,
        output_tokens: 50,
        tokens: 150,
        cache_ratio: 88.9,
      },
    } as unknown as TimeseriesReport;
    const html = renderKpis({ ...baseProps, data: parallel });
    const tokens = cardChunk(html, "词元");
    expect(tokens.includes("入 100/出 50")).toBe(true);
    expect(tokens.includes("入 0/")).toBe(false);
    expect(cardChunk(html, "缓存").includes("命中率 88.9%")).toBe(true);
  });

  it("folded（input >= cached）仍按 input 减缓存读写的净输入展示", () => {
    const folded = {
      ...TIMESERIES,
      totals: {
        ...TIMESERIES.totals,
        input_tokens: 1000,
        cache_read_tokens: 600,
        cache_write_tokens: 200,
        output_tokens: 50,
        tokens: 1050,
        cache_ratio: 80,
      },
    } as unknown as TimeseriesReport;
    const tokens = cardChunk(renderKpis({ ...baseProps, data: folded }), "词元");
    expect(tokens.includes("入 200/出 50")).toBe(true);
  });

  it("八张卡都有「较上期」行，说明里写明对比时段", () => {
    const html = renderKpis(baseProps);
    expect((html.match(/较上期/g) ?? []).length).toBe(8);
    expect((html.match(new RegExp("对比 " + PERIOD_TEXT, "g")) ?? []).length).toBe(8);
  });

  it("涨跌色按指标含义：输出速度涨成功、费用与成本涨警示、缓存词元与量类中性", () => {
    const html = renderKpis(baseProps);

    // 缓存卡比缓存词元数（440 vs 300 → +46.7%），量类中性。
    const cache = cardChunk(html, "缓存");
    expect(cache.includes("较上期 +46.7%")).toBe(true);
    expect(cache.includes("text-success-text")).toBe(false);
    expect(cache.includes("text-warning-text")).toBe(false);

    // 成本卡比成本金额（900 vs 800 → +12.5%），涨是警示。
    const cost = cardChunk(html, "成本 · 毛利率");
    expect(cost.includes("较上期 +12.5%")).toBe(true);
    expect(cost.includes("text-warning-text")).toBe(true);

    const speed = cardChunk(html, "平均输出速度");
    expect(speed.includes("较上期 +25.0%")).toBe(true);
    expect(speed.includes("text-success-text")).toBe(true);
    expect(/lucide-arrow-up/.test(speed)).toBe(true);

    const charge = cardChunk(html, "费用");
    expect(charge.includes("较上期 +20.0%")).toBe(true);
    expect(charge.includes("text-warning-text")).toBe(true);

    const requests = cardChunk(html, "请求量");
    expect(requests.includes("较上期 +10.0%")).toBe(true);
    expect(requests.includes("text-success-text")).toBe(false);
    expect(requests.includes("text-warning-text")).toBe(false);
  });

  it("没有上期数据时八张卡都写「无上期数据对比」，说明里也不提对比时段", () => {
    const html = renderKpis({ ...baseProps, overview: overviewWith(null) });
    expect((html.match(/无上期数据对比/g) ?? []).length).toBe(8);
    expect(html.includes("较上期")).toBe(false);
    expect(html.includes("对比 " + PERIOD_TEXT)).toBe(false);
  });

  it("上期该指标不可得时该卡写「无上期数据对比」，其它卡照常", () => {
    const partial: OverviewPeriodOut = {
      ...PREVIOUS,
      active_minutes: 0,
      latency: {
        ...PREVIOUS.latency,
        output_speed: { ...PREVIOUS.latency.output_speed, tps: null },
      },
    };
    const html = renderKpis({ ...baseProps, overview: overviewWith(partial) });
    expect(cardChunk(html, "平均输出速度").includes("无上期数据对比")).toBe(true);
    expect(cardChunk(html, "RPM 请求/分").includes("无上期数据对比")).toBe(true);
    expect(cardChunk(html, "TPM 词元/分").includes("无上期数据对比")).toBe(true);
    expect(cardChunk(html, "请求量").includes("较上期 +10.0%")).toBe(true);
  });

  it("对比值加载中给骨架行，不先挂旧对比值", () => {
    const html = renderKpis({
      ...baseProps,
      overview: undefined,
      comparisonLoading: true,
    });
    expect((html.match(/data-slot="metric-card-comparison"/g) ?? []).length).toBe(8);
    expect(html.includes("animate-pulse")).toBe(true);
    expect(html.includes("较上期")).toBe(false);
  });

  it("环比失败时给出失败环节与重试入口，本期数字照常显示", () => {
    const html = renderKpis({
      ...baseProps,
      overview: undefined,
      comparisonLoading: false,
      comparisonError: new Error("网络中断"),
      onComparisonRetry: () => {},
    });
    expect(html.includes("环比对比值加载失败")).toBe(true);
    expect(html.includes("网络中断")).toBe(true);
    expect(html.includes("重试")).toBe(true);
    expect(html.includes("1.10K")).toBe(true); // requests=1,100 ≥1,000 进位（fmtCompactCount）
    expect(html.includes("较上期")).toBe(false);
  });

  it("旧调用方不传对比相关属性时行为不变（门禁脚本按旧 props 渲染）", () => {
    const html = renderKpis({
      data: TIMESERIES,
      latency: LATENCY,
      timeWindow: DEFAULT_WINDOW,
      loading: false,
      error: null,
      onRetry: () => {},
    });
    expect(html.includes("较上期")).toBe(false);
    expect(html.includes("无上期数据对比")).toBe(false);
    expect(html.includes("环比")).toBe(false);
    expect(html.includes("1.10K")).toBe(true); // requests=1,100 ≥1,000 进位（fmtCompactCount）
  });
});

/**
 * 八卡下钻（W16 票 152，规范 8.1 点击预算 / 13 URL 即状态）：
 * 卡面是整窗汇总，八卡同一目标——该时间窗的使用日志；时间窗由 URL 带过去，落地即按窗筛。
 */
describe("八卡下钻", () => {
  it("有 logs:read 时八张卡都是到该窗口日志列表的链接", () => {
    const html = renderKpisWith(["logs:read", "billing:spend", "billing:cost"], {
      ...baseProps,
      timeWindow: { kind: "range", value: "7d" },
    });
    expect((html.match(/href="\/logs\?window=7d"/g) ?? []).length).toBe(8);
  });

  it("自定义窗把毫秒 from/to 一起带过去", () => {
    const html = renderKpisWith(["logs:read"], {
      ...baseProps,
      timeWindow: { kind: "custom", fromMs: 1_700_000_000_000, toMs: 1_700_003_600_000 },
    });
    expect(
      html.includes('href="/logs?window=custom&amp;from=1700000000000&amp;to=1700003600000"'),
    ).toBe(true);
  });

  it("没有 logs:read 时不给链接（不把人送到 403）", () => {
    const html = renderKpisWith(["billing:spend", "billing:cost"], baseProps);
    expect(html.includes('href="/logs')).toBe(false);
  });
});

/**
 * F28 看板费用卡币种口径：主值与均价提示读同一份报表 currency，格式化都走 lib/format。
 * 后端已按报表币种与 FX 折算下发 charge_micro，前端只负责按该币种展示，不二次换汇。
 */
describe("F28 费用卡均价提示跟随报表币种", () => {
  // 故意把全站默认切到 CNY：主值与均价仍必须听本报表响应的 currency，而不是碰巧撞上默认值。
  beforeEach(() =>
    queryClient.setQueryData(BOOTSTRAP_QUERY_KEY, { ...BOOTSTRAP, report_currency: "CNY" }),
  );
  afterEach(() => queryClient.clear());

  function moneyKpis(currency: string, chargeMicro: number, tokens = 1_000_000): string {
    const data = {
      ...TIMESERIES,
      currency,
      totals: {
        ...TIMESERIES.totals,
        charge_micro: chargeMicro,
        cost_micro: 1_000_000,
        tokens,
      },
    } as unknown as TimeseriesReport;
    return renderKpis({ ...baseProps, data });
  }

  it("CNY：主值与均价都用 ¥，不再无条件写「元/百万词元」", () => {
    const card = cardChunk(moneyKpis("CNY", 3_000_000), "费用");
    expect(card).toContain("¥3.00");
    expect(card).toContain("平均 ¥3.00/百万词元");
    expect(card).not.toContain("元/百万词元");
  });

  it("USD：主值与均价都用 $，即使全站当前币种是 CNY 也按本报表 USD", () => {
    const card = cardChunk(moneyKpis("USD", 3_000_000), "费用");
    expect(card).toContain("$3.00");
    expect(card).toContain("平均 $3.00/百万词元");
    expect(card).not.toContain("¥");
    expect(card).not.toContain("元/百万词元");
  });

  it("未知币种 sgd：主值与均价都用同一大写代码前缀 SGD，不固定美元或元", () => {
    const card = cardChunk(moneyKpis("sgd", 3_000_000), "费用");
    expect(card).toContain("SGD 3.00");
    expect(card).toContain("平均 SGD 3.00/百万词元");
    expect(card).not.toContain("$");
    expect(card).not.toContain("¥");
    expect(card).not.toContain("元/百万词元");
  });

  it("零金额但词元非零：均价与主值同为两位币种金额 $0.00，不写成缺值", () => {
    const card = cardChunk(moneyKpis("USD", 0), "费用");
    expect(card).toContain("$0.00");
    expect(card).toContain("平均 $0.00/百万词元");
    expect(card).not.toContain("平均 -");
  });

  it("没有词元可除：均价缺值统一为 -，仍写清单位，不带错误币种符号", () => {
    const card = cardChunk(moneyKpis("USD", 3_000_000, 0), "费用");
    expect(card).toContain("$3.00");
    expect(card).toContain("平均 -/百万词元");
    expect(card).not.toContain("$0.00");
    expect(card).not.toContain("元/百万词元");
    expect(card).not.toContain("NaN");
  });

  it("均价按报表主单位/百万词元只换算一次：大额仍带千分位与两位小数", () => {
    const card = cardChunk(moneyKpis("USD", 1_764_705_882), "费用");
    expect(card).toContain("$1,764.71");
    expect(card).toContain("平均 $1,764.71/百万词元");
  });
});
