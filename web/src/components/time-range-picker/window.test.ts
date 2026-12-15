import { describe, expect, it } from "vitest";

import { formatDateTime } from "@/lib/time";

import {
  readTimeWindow,
  timeWindowBounds,
  timeWindowEquals,
  timeWindowLabel,
  timeWindowQuery,
  withTimeWindow,
  type TimeWindow,
} from "./window";

/** 本地时区构造（格式化/比较都按浏览器本地时区，与构造方式无关）。 */
function at(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second = 0,
): number {
  return new Date(year, month - 1, day, hour, minute, second).getTime();
}

describe("timeWindowEquals：时间窗按值比较", () => {
  it("预设区间同名相等、异名不等", () => {
    expect(
      timeWindowEquals({ kind: "range", value: "today" }, { kind: "range", value: "today" }),
    ).toBe(true);
    expect(
      timeWindowEquals({ kind: "range", value: "today" }, { kind: "range", value: "7d" }),
    ).toBe(false);
  });

  it("自定义窗同起止毫秒即相等（新对象不影响）", () => {
    const fromMs = at(2026, 11, 22, 0, 0, 0);
    const toMs = at(2026, 11, 22, 23, 59, 59);
    expect(
      timeWindowEquals({ kind: "custom", fromMs, toMs }, { kind: "custom", fromMs, toMs }),
    ).toBe(true);
  });

  it("自定义窗起或止不同即不等", () => {
    const fromMs = at(2026, 11, 22, 0, 0, 0);
    const toMs = at(2026, 11, 22, 23, 59, 59);
    expect(
      timeWindowEquals(
        { kind: "custom", fromMs, toMs },
        { kind: "custom", fromMs, toMs: toMs + 1 },
      ),
    ).toBe(false);
    expect(
      timeWindowEquals(
        { kind: "custom", fromMs, toMs },
        { kind: "custom", fromMs: fromMs + 1, toMs },
      ),
    ).toBe(false);
  });

  it("预设与自定义窗永不相等", () => {
    expect(
      timeWindowEquals(
        { kind: "range", value: "24h" },
        { kind: "custom", fromMs: at(2026, 11, 21, 19, 0, 0), toMs: at(2026, 11, 22, 19, 0, 0) },
      ),
    ).toBe(false);
  });

  it("起止相等的自定义窗按值相等", () => {
    const same = at(2026, 11, 22, 12, 30, 0);
    const window: TimeWindow = { kind: "custom", fromMs: same, toMs: same };
    expect(timeWindowEquals(window, { kind: "custom", fromMs: same, toMs: same })).toBe(true);
    expect(timeWindowEquals(window, { kind: "custom", fromMs: same, toMs: same + 1 })).toBe(false);
  });
});
describe("timeWindowBounds：本地起止毫秒", () => {
  it("自定义窗原样返回", () => {
    const fromMs = at(2026, 11, 22, 0, 0, 0);
    const toMs = at(2026, 11, 22, 23, 59, 59);
    expect(timeWindowBounds({ kind: "custom", fromMs, toMs })).toEqual({ fromMs, toMs });
  });

  it("今天从本地 00:00 起；24 小时对齐整点回退 23 小时；7/30 天覆盖含今天的 N 个本地日", () => {
    const now = at(2026, 11, 22, 20, 1, 5);
    expect(timeWindowBounds({ kind: "range", value: "today" }, now)).toEqual({
      fromMs: at(2026, 11, 22, 0, 0, 0),
      toMs: now,
    });
    const day = 86_400_000;
    const hour = 3_600_000;
    // 与后端 resolve_range 同口径：整点对齐 - 23h，而不是「当前时刻 - 24h」。
    expect(timeWindowBounds({ kind: "range", value: "24h" }, now).fromMs).toBe(
      at(2026, 11, 22, 20, 0, 0) - 23 * hour,
    );
    expect(timeWindowBounds({ kind: "range", value: "7d" }, now).fromMs).toBe(
      at(2026, 11, 22, 0, 0, 0) - 6 * day,
    );
    expect(timeWindowBounds({ kind: "range", value: "30d" }, now).fromMs).toBe(
      at(2026, 11, 22, 0, 0, 0) - 29 * day,
    );
  });
});

describe("timeWindowLabel：完整区间（预设与自定义同口径、W16 票 158 收口到连字符）", () => {
  /** 唯一展示形状：YYYY-MM-DD HH:mm:ss 至 YYYY-MM-DD HH:mm:ss，两端都到秒（规范 9.2）。 */
  const FULL_RANGE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} 至 \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

  it("自定义窗显示 YYYY-MM-DD HH:mm:ss 至 YYYY-MM-DD HH:mm:ss", () => {
    const label = timeWindowLabel({
      kind: "custom",
      fromMs: at(2026, 11, 22, 19, 51, 50),
      toMs: at(2026, 11, 22, 20, 1, 5),
    });
    expect(label).toBe("2026-11-22 19:51:50 至 2026-11-22 20:01:05");
    expect(label).toMatch(FULL_RANGE);
  });

  it("跨年时两端都带完整年份与秒", () => {
    const label = timeWindowLabel({
      kind: "custom",
      fromMs: at(2025, 12, 31, 23, 59, 59),
      toMs: at(2026, 1, 1, 0, 0, 0),
    });
    expect(label).toBe("2025-12-31 23:59:59 至 2026-01-01 00:00:00");
    expect(label).toMatch(FULL_RANGE);
  });

  it("起止相等时两端各自完整显示（不做折叠）", () => {
    const same = at(2026, 11, 22, 12, 30, 0);
    expect(timeWindowLabel({ kind: "custom", fromMs: same, toMs: same })).toBe(
      "2026-11-22 12:30:00 至 2026-11-22 12:30:00",
    );
  });

  it("预设区间也展开成完整本地区间，不再只显示预设名", () => {
    const now = at(2026, 11, 22, 20, 1, 5);
    expect(timeWindowLabel({ kind: "range", value: "today" }, now)).toBe(
      "2026-11-22 00:00:00 至 2026-11-22 20:01:05",
    );
    // 24h 从整点回退 23 小时开始；7/30 天从今天 00:00 回推 N−1 天。
    expect(timeWindowLabel({ kind: "range", value: "24h" }, now)).toBe(
      "2026-11-21 21:00:00 至 2026-11-22 20:01:05",
    );
    expect(timeWindowLabel({ kind: "range", value: "7d" }, now)).toBe(
      "2026-11-16 00:00:00 至 2026-11-22 20:01:05",
    );
    expect(timeWindowLabel({ kind: "range", value: "30d" }, now)).toBe(
      "2026-10-24 00:00:00 至 2026-11-22 20:01:05",
    );
    for (const value of ["today", "24h", "7d", "30d"] as const) {
      expect(timeWindowLabel({ kind: "range", value }, now)).toMatch(FULL_RANGE);
    }
  });

  it("分隔符固定为「空格 至 空格」，不用连字符或其他破折号", () => {
    const label = timeWindowLabel({
      kind: "custom",
      fromMs: at(2026, 11, 22, 0, 0, 0),
      toMs: at(2026, 11, 22, 1, 2, 3),
    });
    expect(label.split(" 至 ")).toHaveLength(2);
    expect(label).not.toContain(" - ");
    expect(label).toMatch(FULL_RANGE);
  });

  it("两端时间直接取 lib/time 的单一出口，不另写一套日期拼接", () => {
    const fromMs = at(2026, 11, 22, 19, 51, 50);
    const toMs = at(2026, 11, 22, 20, 1, 5);
    expect(timeWindowLabel({ kind: "custom", fromMs, toMs })).toBe(
      `${formatDateTime(fromMs, "local")} 至 ${formatDateTime(toMs, "local")}`,
    );
  });
});

describe("时间窗进 URL（票 152，规范 13 URL 即状态）", () => {
  it("预设窗只写 window=<值>，不写 from/to", () => {
    expect(timeWindowQuery({ kind: "range", value: "7d" })).toEqual([["window", "7d"]]);
  });

  it("自定义窗写 window=custom 与毫秒 from/to（与日志页同形）", () => {
    expect(timeWindowQuery({ kind: "custom", fromMs: 1, toMs: 2 })).toEqual([
      ["window", "custom"],
      ["from", "1"],
      ["to", "2"],
    ]);
  });

  it("读回：预设与自定义窗都能还原（刷新后还在）", () => {
    const preset = new URLSearchParams("window=30d");
    expect(readTimeWindow(preset, { kind: "range", value: "24h" })).toEqual({
      kind: "range",
      value: "30d",
    });

    const written = new URLSearchParams(
      timeWindowQuery({ kind: "custom", fromMs: 1_700_000_000_000, toMs: 1_700_003_600_000 }),
    );
    expect(readTimeWindow(written, { kind: "range", value: "24h" })).toEqual({
      kind: "custom",
      fromMs: 1_700_000_000_000,
      toMs: 1_700_003_600_000,
    });
  });

  it("非法或缺失时回落默认窗：不认的预设名、自定义窗毫秒不成对、from ≥ to", () => {
    const fallback: TimeWindow = { kind: "range", value: "24h" };
    expect(readTimeWindow(new URLSearchParams(""), fallback)).toEqual(fallback);
    expect(readTimeWindow(new URLSearchParams("window=nope"), fallback)).toEqual(fallback);
    expect(readTimeWindow(new URLSearchParams("window=custom&from=10"), fallback)).toEqual(
      fallback,
    );
    expect(readTimeWindow(new URLSearchParams("window=custom&from=10&to=5"), fallback)).toEqual(
      fallback,
    );
  });

  it("改窗时保留其它参数、并清掉上一窗留下的 from/to", () => {
    const start = new URLSearchParams("tab=flow&window=custom&from=10&to=20&other=1");
    const preset = withTimeWindow(start, { kind: "range", value: "today" });
    expect(preset.toString()).toBe("tab=flow&other=1&window=today");

    const custom = withTimeWindow(preset, { kind: "custom", fromMs: 30, toMs: 40 });
    expect(custom.toString()).toBe("tab=flow&other=1&window=custom&from=30&to=40");
    // 原参数对象不被就地改写
    expect(start.get("window")).toBe("custom");
  });
});
