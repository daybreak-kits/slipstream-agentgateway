import { describe, expect, it } from "vitest";

import type { TimeWindow } from "@/components/time-range-picker/window";

import { logsDrilldownPath, memberDrilldownPath } from "./drilldown";

/**
 * 看板下钻目标（W16 票 152，规范 8.1 点击预算 / 13 URL 即状态）。
 *
 * 下钻只拼 URL，不碰看板本身的筛选与布局：时间窗沿用日志页的参数名（window / from / to），
 * 成员按维度落到日志页（model / upstream）或模型管理页（tab=upstream&q），
 * 折叠成员（「其他」）没有单一来源，不给目标；无对应读权限也不给，避免落到 403。
 */

const ALLOW_ALL = () => true;
const allow =
  (...permissions: string[]) =>
  (permission: string) =>
    permissions.includes(permission);

const range = (value: "today" | "24h" | "7d" | "30d"): TimeWindow => ({ kind: "range", value });
const custom = (fromMs: number, toMs: number): TimeWindow => ({ kind: "custom", fromMs, toMs });

describe("看板时间窗 → 日志页参数", () => {
  it("预设窗写 window=<值>", () => {
    expect(logsDrilldownPath(range("24h"))).toBe("/logs?window=24h");
    expect(logsDrilldownPath(range("today"))).toBe("/logs?window=today");
  });

  it("自定义窗写 window=custom 与毫秒 from/to（与日志页同一形态）", () => {
    expect(logsDrilldownPath(custom(1_700_000_000_000, 1_700_003_600_000))).toBe(
      "/logs?window=custom&from=1700000000000&to=1700003600000",
    );
  });

  it("带筛选时筛选参数排在时间窗之后", () => {
    expect(logsDrilldownPath(range("7d"), { model: "gpt-4" })).toBe("/logs?window=7d&model=gpt-4");
    expect(logsDrilldownPath(range("7d"), { upstream: "openai" })).toBe(
      "/logs?window=7d&upstream=openai",
    );
  });
});

describe("趋势成员 → 下钻目标", () => {
  it("公开模型成员落到日志页的 model 筛选", () => {
    expect(
      memberDrilldownPath({ id: "model:gpt-4", label: "gpt-4" }, "combo", {
        window: range("7d"),
        can: ALLOW_ALL,
      }),
    ).toBe("/logs?window=7d&model=gpt-4");
  });

  it("上游模型成员落到模型管理页的上游模型页签并带上搜索词", () => {
    expect(
      memberDrilldownPath({ id: "upstream:gpt-4", label: "gpt-4" }, "upstream", {
        window: range("7d"),
        can: ALLOW_ALL,
      }),
    ).toBe("/models?tab=upstream&q=gpt-4");
  });

  it("上游渠道成员落到日志页的 upstream 筛选", () => {
    expect(
      memberDrilldownPath({ id: "channel:火山", label: "火山" }, "channel", {
        window: range("24h"),
        can: ALLOW_ALL,
      }),
    ).toBe(`/logs?window=24h&upstream=${encodeURIComponent("火山")}`);
  });

  it("折叠成员（其他）没有单一来源，不给目标", () => {
    expect(
      memberDrilldownPath({ id: "other:combo", label: "其他（3）" }, "combo", {
        window: range("7d"),
        can: ALLOW_ALL,
      }),
    ).toBeNull();
  });

  it("没有目标页读权限时不给目标（不落到 403）", () => {
    expect(
      memberDrilldownPath({ id: "model:gpt-4", label: "gpt-4" }, "combo", {
        window: range("7d"),
        can: allow("reports:read"),
      }),
    ).toBeNull();
    expect(
      memberDrilldownPath({ id: "upstream:gpt-4", label: "gpt-4" }, "upstream", {
        window: range("7d"),
        can: allow("reports:read"),
      }),
    ).toBeNull();
  });

  it("名称含空白时不给目标：日志页的筛选 token 以空格分隔，带空格的名字筛不准", () => {
    expect(
      memberDrilldownPath({ id: "model:gpt 4", label: "gpt 4" }, "combo", {
        window: range("7d"),
        can: ALLOW_ALL,
      }),
    ).toBeNull();
  });
});
