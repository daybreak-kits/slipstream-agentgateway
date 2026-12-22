import { describe, expect, it } from "vitest";

import {
  emptyProbeSession,
  probeReducer,
  probeSkippedCount,
  probeSkippedNames,
  splitProbeTargets,
  type ProbeCandidateRow,
} from "./model-probe";

const NOW = 1_795_000_000_000;

const rows: ProbeCandidateRow[] = [
  { id: "um_normal", name: "glm-normal", enabled: true, availability: { state: "normal" } },
  {
    id: "um_cooling",
    name: "glm-cooling",
    enabled: true,
    availability: { state: "cooling", cooldown_until_ms: NOW + 3_600_000 },
  },
  { id: "um_closed", name: "glm-closed", enabled: true, availability: { state: "closed" } },
  { id: "um_disabled", name: "glm-disabled", enabled: false, availability: { state: "closed" } },
  { id: "um_legacy", name: "glm-legacy", enabled: false },
  { id: "um_unknown", name: "glm-unknown", enabled: true, availability: { state: "maintenance" } },
];

describe("测试本页目标切分（票 205）", () => {
  it("已关闭只指状态 closed（含未启用兜底）：冷却中与未知状态仍参与探测", () => {
    const { targets, skipped } = splitProbeTargets(rows);
    expect(targets.map((row) => row.id)).toEqual(["um_normal", "um_cooling", "um_unknown"]);
    expect(skipped.map((row) => row.id)).toEqual(["um_closed", "um_disabled", "um_legacy"]);
  });

  it("跳过数量与跳过名称来自同一份跳过集合，顺序与列表一致", () => {
    const { skipped } = splitProbeTargets(rows);
    expect(probeSkippedCount(skipped)).toBe(3);
    expect(probeSkippedNames(skipped)).toEqual(["glm-closed", "glm-disabled", "glm-legacy"]);
    expect(probeSkippedCount([])).toBe(0);
    expect(probeSkippedNames([])).toEqual([]);
  });

  it("跳过清单保存在探测会话状态里，reset 清空", () => {
    expect(emptyProbeSession().skipped).toEqual([]);
    const skipped = splitProbeTargets(rows).skipped;
    const session = probeReducer(emptyProbeSession(), {
      type: "start",
      total: 3,
      skipped,
    });
    expect(session.skipped.map((row) => row.name)).toEqual([
      "glm-closed",
      "glm-disabled",
      "glm-legacy",
    ]);
    expect(probeSkippedCount(session.skipped)).toBe(3);
    expect(probeSkippedNames(session.skipped)).toEqual([
      "glm-closed",
      "glm-disabled",
      "glm-legacy",
    ]);
    expect(probeReducer(session, { type: "finish" }).skipped).toHaveLength(3);
    expect(probeReducer(session, { type: "reset" }).skipped).toEqual([]);
  });

  it("行内单模型测试不带跳过清单，不会沿用上一次本页测试的跳过信息", () => {
    const skipped = splitProbeTargets(rows).skipped;
    const pageRun = probeReducer(emptyProbeSession(), { type: "start", total: 3, skipped });
    const inlineRun = probeReducer(pageRun, { type: "start", total: 1, reset: false });
    expect(inlineRun.skipped).toEqual([]);
  });
});
