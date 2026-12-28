import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { timeWindowLabel } from "@/components/time-range-picker";

import { createDefaultLogFilters, makeApplied, planLogRefresh } from "./query";

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

afterEach(() => {
  vi.useRealTimers();
});

describe("日志页相对时间窗刷新（F30）", () => {
  it("近 24 小时滚动窗：fake timers 推进后刷新重算 from/to，不再沿用进页时固化的旧边界", () => {
    vi.useFakeTimers();
    const t0 = new Date(2026, 11, 28, 10, 0, 0, 0).getTime();
    vi.setSystemTime(t0);
    const draft = {
      ...createDefaultLogFilters(),
      window: { kind: "range" as const, value: "24h" as const },
    };
    const initial = makeApplied(draft);
    expect(initial.from_ms).toBe(t0 - 24 * HOUR_MS);
    expect(initial.to_ms).toBe(t0);

    vi.advanceTimersByTime(5 * MINUTE_MS);
    const plan = planLogRefresh(draft, initial);
    expect(plan.changed).toBe(true);
    expect(plan.now).toBe(t0 + 5 * MINUTE_MS);
    expect(plan.applied.from_ms).toBe(t0 + 5 * MINUTE_MS - 24 * HOUR_MS);
    expect(plan.applied.to_ms).toBe(t0 + 5 * MINUTE_MS);
    expect(plan.applied.query).toBe(initial.query);
    expect(plan.applied.draft).toEqual(draft);
    // 当前范围显示随新边界推进。
    expect(timeWindowLabel(draft.window, plan.now)).not.toBe(timeWindowLabel(draft.window, t0));
  });

  it("近 7 天 / 近 30 天 / 今天：推进后刷新的终点都前移，起点按各自口径重算", () => {
    vi.useFakeTimers();
    const t0 = new Date(2026, 11, 28, 10, 0, 0, 0).getTime();
    vi.setSystemTime(t0);
    for (const value of ["7d", "30d", "today"] as const) {
      const draft = { ...createDefaultLogFilters(), window: { kind: "range" as const, value } };
      const initial = makeApplied(draft, t0);
      const t1 = t0 + 10 * MINUTE_MS;
      const plan = planLogRefresh(draft, initial, t1);
      expect(plan.changed).toBe(true);
      expect(plan.applied.to_ms).toBeGreaterThan(initial.to_ms!);
      if (value === "today") {
        // 「今天」起点固定为本地 00:00，不随 now 滑动；终点（含 1h 余量）前移。
        expect(plan.applied.from_ms).toBe(initial.from_ms);
        expect(plan.applied.to_ms).toBe(t1 + HOUR_MS);
      } else {
        expect(plan.applied.from_ms).toBeGreaterThan(initial.from_ms!);
      }
    }
  });

  it("自定义绝对时间窗刷新时保持固定 from_ms/to_ms，不重算", () => {
    vi.useFakeTimers();
    const t0 = new Date(2026, 11, 28, 10, 0, 0, 0).getTime();
    vi.setSystemTime(t0);
    const fromMs = t0 - 3 * HOUR_MS;
    const toMs = t0 - HOUR_MS;
    const draft = {
      ...createDefaultLogFilters(),
      window: { kind: "custom" as const, fromMs, toMs },
    };
    const initial = makeApplied(draft);
    expect(initial.from_ms).toBe(fromMs);
    expect(initial.to_ms).toBe(toMs);

    vi.advanceTimersByTime(90 * MINUTE_MS);
    const plan = planLogRefresh(draft, initial);
    expect(plan.changed).toBe(false);
    expect(plan.applied.from_ms).toBe(fromMs);
    expect(plan.applied.to_ms).toBe(toMs);
    expect(plan.applied.draft.window).toEqual({ kind: "custom", fromMs, toMs });
  });

  it("同一毫秒内刷新：边界未变时 changed=false，由调用方按同一查询参数显式 refetch", () => {
    vi.useFakeTimers();
    const t0 = new Date(2026, 11, 28, 10, 0, 0, 0).getTime();
    vi.setSystemTime(t0);
    const draft = {
      ...createDefaultLogFilters(),
      window: { kind: "range" as const, value: "24h" as const },
    };
    const initial = makeApplied(draft, t0);
    const plan = planLogRefresh(draft, initial, t0);
    expect(plan.changed).toBe(false);
    expect(plan.applied.from_ms).toBe(initial.from_ms);
    expect(plan.applied.to_ms).toBe(initial.to_ms);
  });

  it("页面接线：刷新/拉取成功/列表重试都走 reloadLogs，只有自定义窗或边界未变才显式 refetch", () => {
    const page = readFileSync(new URL("../../pages/logs.tsx", import.meta.url), "utf8");
    expect(page).toContain("planLogRefresh(appliedDraft, applied)");
    expect(page).toContain("if (plan.changed) {");
    expect(page).toContain("setRefreshAt(plan.now)");
    // logsQuery.refetch 只保留在 reloadLogs 的未变分支里；刷新按钮、拉取成功与错误重试不再绕过。
    expect((page.match(/logsQuery\.refetch\(\)/g) ?? []).length).toBe(1);
    expect(page).toContain("else reloadLogs();");
    expect(page).toContain("onClick={reloadLogs}");
    expect(page).toContain("reloadLogs();\n      void queryClient.invalidateQueries");
  });
});
