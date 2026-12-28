import { fmtInt, fmtPct } from "@/lib/format";

import { escapeHtml, fmtMoney } from "./chart-format";
import type { TimeseriesReport, TrendMetric } from "./report-types";

interface AxisTooltipParam {
  seriesName?: string;
  value?: unknown;
  axisValue?: string | number;
  axisValueLabel?: string;
}

function axisTooltipParams(params: unknown): AxisTooltipParam[] {
  return (Array.isArray(params) ? params : [params]) as AxisTooltipParam[];
}

/**
 * 看板 tooltip 的金额口径（F27）：入参是 micro。真实零值、缺值、非数统一为 `-`，
 * 非零（包括真实的负毛利/冲回）仍按该报表币种与全站金额规则展示，不能静默藏掉。
 */
export function tooltipMoney(value: unknown, currency: string | undefined): string {
  if (value === null || value === undefined) return "-";
  if (typeof value === "string" && value.trim() === "") return "-";
  const micro = Number(value);
  if (!Number.isFinite(micro) || micro === 0) return "-";
  return fmtMoney(micro, currency);
}

/** 费用趋势的两条真实口径：花费是向用户计费的钱，成本是付给上游的钱，绝不相加。 */
const MONEY_ROWS: ReadonlyArray<{ seriesName: string; label: string }> = [
  { seriesName: "花费", label: "花费（向用户计费）" },
  { seriesName: "成本", label: "成本（上游成本）" },
];

function moneyTooltipHtml(
  entries: AxisTooltipParam[],
  head: string,
  currency: string | undefined,
): string {
  const rows = MONEY_ROWS.map(({ seriesName, label }) => {
    // ECharts 的 params 按可见系列给出；只读对应那一条，绝不对两组值做 reduce。
    const row = entries.find((entry) => String(entry.seriesName ?? "").trim() === seriesName);
    return { label, value: tooltipMoney(row?.value, currency) };
  });
  const items = rows
    .map(
      (row) =>
        `<li class="flex items-baseline justify-between gap-2"><span class="flex min-w-0 items-baseline gap-1.5"><span aria-hidden="true" class="h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-80"></span><span class="truncate">${escapeHtml(row.label)}</span></span><span class="shrink-0 tnum tabular-nums">${escapeHtml(row.value)}</span></li>`,
    )
    .join("");
  const empty = rows.every((row) => row.value === "-");
  return (
    `<div class="w-56 rounded-control border border-[var(--tooltip-border)] bg-[var(--tooltip-bg)] p-2 text-2xs text-[var(--tooltip-fg)] shadow-md">` +
    head +
    `<ul class="space-y-0.5">${items}</ul>` +
    (empty ? `<div class="mt-1 text-[var(--tooltip-fg-muted)]">该时段无数据</div>` : "") +
    `</div>`
  );
}

/**
 * 用量趋势 tooltip（F27）：固定深色（两主题同值）。
 * - 词元/请求：成员堆叠是同一口径，保留非零成员排序、前十截断与「合计」。
 * - 费用：成本、花费是两条独立账，固定分行展示，不出现误导性「合计」或虚构毛利。
 * echarts 的 formatter 返回 HTML，节点/成员名先转义再拼；样式沿用原有工具类与主题变量。
 */
export function seriesTooltipHtml(
  params: unknown,
  metric: TrendMetric,
  currency: string | undefined,
): string {
  const entries = axisTooltipParams(params);
  const label = String(entries[0]?.axisValueLabel ?? entries[0]?.axisValue ?? "");
  const head = `<div class="mb-1 font-medium">${escapeHtml(label)}</div>`;
  if (metric === "money") return moneyTooltipHtml(entries, head, currency);

  const rows = entries
    .map((row) => ({ key: String(row.seriesName ?? ""), value: Number(row.value ?? 0) }))
    .filter((row) => row.value > 0)
    .sort((left, right) => right.value - left.value);
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  const shown = rows.slice(0, 10);
  const rest = rows.length - shown.length;
  if (total <= 0) {
    return (
      `<div class="w-56 rounded-control border border-[var(--tooltip-border)] bg-[var(--tooltip-bg)] p-2 text-2xs text-[var(--tooltip-fg)] shadow-md">` +
      head +
      `<div class="text-[var(--tooltip-fg-muted)]">该时段无数据</div></div>`
    );
  }
  const items = shown
    .map(
      (row) =>
        `<li class="flex items-baseline justify-between gap-2"><span class="flex min-w-0 items-baseline gap-1.5"><span aria-hidden="true" class="h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-80"></span><span class="truncate">${escapeHtml(row.key)}</span></span><span class="shrink-0 tnum tabular-nums">${escapeHtml(fmtInt(row.value))}</span></li>`,
    )
    .join("");
  return (
    `<div class="w-56 rounded-control border border-[var(--tooltip-border)] bg-[var(--tooltip-bg)] p-2 text-2xs text-[var(--tooltip-fg)] shadow-md">` +
    head +
    `<ul class="space-y-0.5">${items}</ul>` +
    (rest > 0 ? `<div class="mt-1 text-[var(--tooltip-fg-muted)]">另有 ${rest} 个成员</div>` : "") +
    `<div class="mt-1 flex items-baseline justify-between gap-2 border-t border-[var(--tooltip-border)] pt-1"><span class="text-[var(--tooltip-fg-muted)]">合计</span><span class="tnum tabular-nums">${escapeHtml(fmtInt(total))}</span></div>` +
    `</div>`
  );
}

interface MarginTooltipParam {
  axisValue?: string;
  dataIndex?: number;
}

/**
 * 毛利趋势 tooltip（F27）：毛利=花费−成本，只有两项都存在时才是真实差额；
 * 缺账不再用 0 补出虚构的毛利/利润率。零值/缺值显示 `-`，不显示误导性合计。
 */
export function marginTooltipHtml(params: unknown, report: TimeseriesReport): string {
  const first = (Array.isArray(params) ? params[0] : params) as MarginTooltipParam | undefined;
  const index = Number(first?.dataIndex ?? 0);
  const point = Number.isInteger(index) && index >= 0 ? report.points[index] : undefined;
  const rawCharge = point?.charge_micro;
  const rawCost = point?.cost_micro;
  const charge = typeof rawCharge === "number" && Number.isFinite(rawCharge) ? rawCharge : null;
  const cost = typeof rawCost === "number" && Number.isFinite(rawCost) ? rawCost : null;
  const margin = charge !== null && cost !== null ? charge - cost : null;
  const rate = margin !== null && charge !== null && charge > 0 ? margin / charge : null;
  const rows: Array<[string, string]> = [
    ["毛利", tooltipMoney(margin, report.currency)],
    ["花费（向用户计费）", tooltipMoney(charge, report.currency)],
    ["成本（上游成本）", tooltipMoney(cost, report.currency)],
    ["利润率", fmtPct(rate)],
  ];
  const items = rows
    .map(
      ([label, value]) =>
        `<li class="flex items-baseline justify-between gap-2"><span class="text-[var(--tooltip-fg-muted)]">${escapeHtml(label)}</span><span class="tnum tabular-nums">${escapeHtml(value)}</span></li>`,
    )
    .join("");
  return (
    `<div class="w-56 rounded-control border border-[var(--tooltip-border)] bg-[var(--tooltip-bg)] p-2 text-2xs text-[var(--tooltip-fg)] shadow-md">` +
    `<div class="mb-1 font-medium">${escapeHtml(String(first?.axisValue ?? ""))}</div>` +
    `<ul class="space-y-0.5">${items}</ul></div>`
  );
}
