import { describe, expect, it } from "vitest";

import { overviewQueryKey, overviewReportWindow } from "./use-reports";

/**
 * 看板环比数据源（W13 票 99）：
 * 对比值来自 `GET /api/v1/reports/overview` 的 previous，与当前指标卡同一时间窗。
 * 后端的 overview 只认显式 from_ms/to_ms（range 枚举会退化成全时段、previous 恒空），
 * 所以展示时间窗必须在这里换算成毫秒窗，且 queryKey 要随时间窗变化。
 */

const NOW = new Date(2026, 11, 6, 18, 42, 0).getTime();
const DAY = 86_400_000;

describe("overview 请求窗口（票 99：与指标卡同窗）", () => {
  it("预设时间窗换算成显式毫秒窗（与后端 resolve_range 同口径）", () => {
    // 7/30 天覆盖含今天在内的 N 个本地日：从今天 00:00 回推 N-1 天。
    const todayStart = new Date(NOW);
    todayStart.setHours(0, 0, 0, 0);
    expect(overviewReportWindow({ kind: "range", value: "7d" }, NOW)).toEqual({
      kind: "custom",
      fromMs: todayStart.getTime() - 6 * DAY,
      toMs: NOW,
    });
    expect(overviewReportWindow({ kind: "range", value: "30d" }, NOW)).toEqual({
      kind: "custom",
      fromMs: todayStart.getTime() - 29 * DAY,
      toMs: NOW,
    });
    // 24h 结束对齐整点后回退 23 小时（滚动 24 个整点桶）。
    const hourStart = new Date(NOW);
    hourStart.setMinutes(0, 0, 0);
    expect(overviewReportWindow({ kind: "range", value: "24h" }, NOW)).toEqual({
      kind: "custom",
      fromMs: hourStart.getTime() - 23 * 3_600_000,
      toMs: NOW,
    });
    expect(overviewReportWindow({ kind: "range", value: "today" }, NOW)).toEqual({
      kind: "custom",
      fromMs: todayStart.getTime(),
      toMs: NOW,
    });
  });

  it("自定义毫秒窗原样透传", () => {
    expect(overviewReportWindow({ kind: "custom", fromMs: 100, toMs: 200 }, NOW)).toEqual({
      kind: "custom",
      fromMs: 100,
      toMs: 200,
    });
  });
});

describe("overview 查询键（票 99：切时间范围就重新取对比值）", () => {
  it("键含时间窗，换范围就是另一条查询", () => {
    const sevenDays = overviewQueryKey({ kind: "range", value: "7d" });
    expect(sevenDays).toEqual(["reports", "overview", "range", "7d"]);
    expect(overviewQueryKey({ kind: "range", value: "24h" })).not.toEqual(sevenDays);
    expect(overviewQueryKey({ kind: "range", value: "7d" })).toEqual(sevenDays);
  });

  it("自定义窗的毫秒边界进键，不同区间不串缓存", () => {
    expect(overviewQueryKey({ kind: "custom", fromMs: 1, toMs: 2 })).toEqual([
      "reports",
      "overview",
      "custom",
      1,
      2,
    ]);
    expect(overviewQueryKey({ kind: "custom", fromMs: 1, toMs: 3 })).not.toEqual(
      overviewQueryKey({ kind: "custom", fromMs: 1, toMs: 2 }),
    );
  });

  it("与 timeseries 分开缓存（同名 reports 前缀但不互相顶掉）", () => {
    const overview = overviewQueryKey({ kind: "range", value: "7d" });
    expect(overview[1]).toBe("overview");
    expect(overview[1]).not.toBe("timeseries");
  });
});
