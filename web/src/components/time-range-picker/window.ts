/**
 * 报表时间窗状态（F1 看板定案，F2b 日志复用）：
 *   { kind: "range", value }  走后端 range 枚举（桶边界按报表时区切，前端不自算毫秒）；
 *   { kind: "custom", fromMs, toMs }  显式毫秒窗（本周/本月/自定义），成对传 from_ms/to_ms，
 *     后端 F 契约：成对生效，payload range 回显 "custom"。
 */
import { MAX_CUSTOM_SPAN_DAYS, MAX_CUSTOM_SPAN_MS } from "@/generated/contract";
import { formatDateTime } from "@/lib/time";

export type TimeWindowRange = "today" | "24h" | "7d" | "30d";

export type TimeWindow =
  { kind: "range"; value: TimeWindowRange } | { kind: "custom"; fromMs: number; toMs: number };

/**
 * 自定义窗上限（W6 票 16）：唯一实义定义在后端 l06_api/deps.py，gen_ts.py 同步进
 * generated/contract.ts，这里只消费契约值并再导出——前端不各写一份，选择器与后端不会漂移。
 */
export const TIME_WINDOW_MAX_SPAN_MS = MAX_CUSTOM_SPAN_MS;
export const TIME_WINDOW_MAX_SPAN_DAYS = MAX_CUSTOM_SPAN_DAYS;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export const TIME_WINDOW_RANGES: Array<{ value: TimeWindowRange; label: string }> = [
  { value: "24h", label: "近 24 小时" },
  { value: "7d", label: "近 7 天" },
  { value: "30d", label: "近 30 天" },
  { value: "today", label: "今天" },
];

export const TIME_WINDOW_LABEL: Record<TimeWindowRange, string> = {
  today: "今天",
  "24h": "近 24 小时",
  "7d": "近 7 天",
  "30d": "近 30 天",
};

/**
 * 时间窗进 URL（W16 票 152，规范 13 URL 即状态）：键名与日志页同一套
 * （components/logs/query.ts 的 LogFilterValues），看板与日志页分享出来的地址是一个形态。
 * 预设窗只写 window=<值>；自定义窗写 window=custom 与毫秒 from/to。
 */
export const TIME_WINDOW_PARAM = "window";
export const TIME_WINDOW_FROM_PARAM = "from";
export const TIME_WINDOW_TO_PARAM = "to";

/** 时间窗 → URL 查询键值对（预设窗不写 from/to）。 */
export function timeWindowQuery(window: TimeWindow): Array<[string, string]> {
  if (window.kind === "range") return [[TIME_WINDOW_PARAM, window.value]];
  return [
    [TIME_WINDOW_PARAM, "custom"],
    [TIME_WINDOW_FROM_PARAM, String(window.fromMs)],
    [TIME_WINDOW_TO_PARAM, String(window.toMs)],
  ];
}

/** URL 查询参数 → 时间窗；缺失或非法（不认的预设名、自定义窗毫秒不成对）回落 fallback。 */
export function readTimeWindow(params: URLSearchParams, fallback: TimeWindow): TimeWindow {
  const name = params.get(TIME_WINDOW_PARAM);
  if (name === "custom") {
    const fromMs = Number(params.get(TIME_WINDOW_FROM_PARAM));
    const toMs = Number(params.get(TIME_WINDOW_TO_PARAM));
    if (Number.isFinite(fromMs) && Number.isFinite(toMs) && fromMs > 0 && toMs > fromMs) {
      return { kind: "custom", fromMs, toMs };
    }
    return fallback;
  }
  const known = TIME_WINDOW_RANGES.find((item) => item.value === name);
  return known ? { kind: "range", value: known.value } : fallback;
}

/** 把时间窗写回查询参数副本：保留其它参数，先清掉上一窗留下的 from/to。 */
export function withTimeWindow(params: URLSearchParams, window: TimeWindow): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete(TIME_WINDOW_PARAM);
  next.delete(TIME_WINDOW_FROM_PARAM);
  next.delete(TIME_WINDOW_TO_PARAM);
  for (const [key, value] of timeWindowQuery(window)) next.append(key, value);
  return next;
}

/** 本周一 00:00（浏览器本地时区；周从周一开始）。 */
export function startOfWeekMs(now = Date.now()): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - ((day.getDay() + 6) % 7));
  return day.getTime();
}

/** 本月 1 日 00:00（浏览器本地时区）。 */
export function startOfMonthMs(now = Date.now()): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  day.setDate(1);
  return day.getTime();
}

/** 某小时 00 分；hourMs 可以是任意时刻（后端 24h 口径的结束对齐点）。 */
export function hourStartMs(at: number | Date): number {
  const hour = new Date(at);
  hour.setMinutes(0, 0, 0);
  return hour.getTime();
}

/** 某天 00:00；dayMs 可以是任意时刻。 */
export function dayStartMs(at: number | Date): number {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  return day.getTime();
}

/** 某天次日 00:00（「零点」按钮的结束边界）。 */
export function nextDayStartMs(at: number | Date): number {
  const day = new Date(at);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() + 1);
  return day.getTime();
}

/**
 * 日历可回看的天数下界（W6 票 16）：最早可选日 = 今天 00:00 −（上限−1）天。
 * 上限来自契约（366 天），因此最宽可选窗（最早日 00:00 → 今天次日 00:00 的「零点」）
 * 恰好等于上限，后端放行；日历不用再各算一份回看天数。
 */
export function earliestCustomDayMs(now: number | Date = Date.now()): number {
  return dayStartMs(now) - (MAX_CUSTOM_SPAN_DAYS - 1) * DAY_MS;
}

/**
 * 显式毫秒窗的跨度校验：超出上限时返回给行内提示的文案（带上限与当前天数），
 * null 表示未超界。发布路径（publish/此刻/零点）先过这里，失败不 onChange、不发请求。
 */
export function customWindowSpanError(fromMs: number, toMs: number): string | null {
  const span = toMs - fromMs;
  if (span > MAX_CUSTOM_SPAN_MS) {
    return `时间范围最多 ${MAX_CUSTOM_SPAN_DAYS} 天（当前 ${Math.ceil(span / DAY_MS)} 天），请缩短区间后再查询。`;
  }
  return null;
}

/** 该时间窗是否允许发聚合请求：预设恒可用；自定义窗必须成对有序且不超上限（W6 票 16）。 */
export function timeWindowUsable(window: TimeWindow): boolean {
  if (window.kind === "range") return true;
  return window.toMs > window.fromMs && customWindowSpanError(window.fromMs, window.toMs) === null;
}

/** 两个时间窗是否同值：dirty 判定的唯一口径（不得用数组/对象引用比较）。 */
export function timeWindowEquals(a: TimeWindow, b: TimeWindow): boolean {
  if (a.kind === "range" || b.kind === "range") {
    return a.kind === "range" && b.kind === "range" && a.value === b.value;
  }
  return a.fromMs === b.fromMs && a.toMs === b.toMs;
}

/** 进 react-query queryKey 的稳定片段：预设与毫秒窗互不混淆。 */
export function timeWindowKey(window: TimeWindow): Array<string | number> {
  return window.kind === "range" ? ["range", window.value] : ["custom", window.fromMs, window.toMs];
}

/**
 * 时间窗的本地起止毫秒：自定义窗原样返回；预设与后端 resolve_range 同口径
 * （api/src/l05_service/aggregates.py:178）——今天从本地 00:00 起；近 24 小时对齐整点后
 * 往前 23 小时（滚动 24 个整点桶）；7/30 天覆盖含今天在内的 N 个本地日。
 *
 * 看板八卡与环比走 overview，只认显式毫秒窗；若这里按「当前时刻往前推」换算，
 * 卡片数字会与趋势图（后端按本地整日分桶）对不上，差额随当天已过时长变化。
 * 与报表时区的差别只发生在浏览器时区 ≠ 报表时区时，仍属已知的展示层近似。
 */
export function timeWindowBounds(
  window: TimeWindow,
  now = Date.now(),
): { fromMs: number; toMs: number } {
  switch (window.kind) {
    case "custom":
      return { fromMs: window.fromMs, toMs: window.toMs };
    case "range":
      switch (window.value) {
        case "today":
          return { fromMs: dayStartMs(now), toMs: now };
        case "24h":
          // 后端把结束对齐到整点、再回退 23 小时；对齐后卡片与趋势的整点桶一致。
          return { fromMs: hourStartMs(now) - 23 * HOUR_MS, toMs: now };
        case "7d":
          return { fromMs: dayStartMs(now) - 6 * DAY_MS, toMs: now };
        case "30d":
          return { fromMs: dayStartMs(now) - 29 * DAY_MS, toMs: now };
      }
  }
}

/**
 * 触发按钮/副标题用的区间文本：预设也展开成完整到「年 + 秒」的本地区间，
 * 分隔符固定为「至」，两端时间走 lib/time 的单一出口（W16 票 158：全站只剩
 * 规范 9.2 的 yyyy-mm-dd hh:mm:ss 一种写法；预设与自定义同一展示口径）。
 */
export function timeWindowLabel(window: TimeWindow, now = Date.now()): string {
  const { fromMs, toMs } = timeWindowBounds(window, now);
  return `${formatDateTime(fromMs, "local")} 至 ${formatDateTime(toMs, "local")}`;
}
