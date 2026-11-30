import { describe, expect, it } from "vitest";

import type { GatewayRuntime } from "@/lib/control-plane/operations/system";

import {
  applyConfirmationText,
  attemptPushText,
  checkedAtText,
  configStatus,
  gatewayStatus,
  jobStatusMeta,
  usageIntervalText,
} from "./runtime-status";

function runtime(overrides: Partial<GatewayRuntime> = {}): GatewayRuntime {
  return {
    admin_enabled: true,
    online: true,
    version: "1.2.3",
    synchronized: true,
    last_error: "",
    checked_at_ms: 1_760_000_000_000,
    checked_at: "2026-10-09T12:00:00+08:00",
    config_state: "ok",
    config_state_label: "已同步",
    last_apply_confirmed: true,
    last_attempt_push_at_ms: 1_760_000_000_000,
    last_attempt_push_at: "2026-10-09T12:00:00+08:00",
    ...overrides,
  };
}

describe("顶栏运行状态（票 60 乙-3）", () => {
  it("在线与配置正常是成功色，两个状态分开判定", () => {
    const gateway = gatewayStatus(runtime());
    const config = configStatus(runtime());
    expect(gateway).toMatchObject({ tone: "success", label: "网关在线" });
    expect(config).toMatchObject({ tone: "success", label: "配置正常" });
    expect(gateway.label).not.toBe(config.label);
  });

  it("网关在线但配置没生效时，配置单独显示异常色", () => {
    const config = configStatus(runtime({ config_state: "abnormal", synchronized: false }));
    expect(config.tone).toBe("danger");
    expect(config.label).toBe("配置异常");
    expect(config.detail).toContain("没有生效");
  });

  it("管理员接口没启用时用警告色，不冒充离线也不冒充正常", () => {
    for (const status of [
      gatewayStatus(runtime({ admin_enabled: false })),
      configStatus(runtime({ admin_enabled: false })),
    ]) {
      expect(status.tone).toBe("warning");
      expect(status.label).toContain("无法确认");
    }
    expect(gatewayStatus(undefined).tone).toBe("warning");
    expect(configStatus(undefined).label).toBe("配置无法确认");
  });

  it("离线保留最后报错，探测时间单独展示", () => {
    const gateway = gatewayStatus(runtime({ online: false, last_error: "connect ECONNREFUSED" }));
    expect(gateway.tone).toBe("danger");
    expect(gateway.detail).toContain("ECONNREFUSED");
    expect(checkedAtText(runtime())).toMatch(/^最近探测：/);
    expect(checkedAtText(undefined)).toBe("最近探测：-");
  });


  it("首次下发前把等待状态显示为待配置，不冒充离线故障", () => {
    const waiting = runtime({
      online: false,
      synchronized: false,
      config_state: "abnormal",
      config_state_label: "异常",
      last_apply_confirmed: null,
      last_error: "",
    });
    expect(gatewayStatus(waiting)).toMatchObject({ tone: "warning", label: "网关待配置" });
    expect(configStatus(waiting)).toMatchObject({ tone: "warning", label: "配置未下发" });
    expect(gatewayStatus(waiting).tone).not.toBe("danger");
  });

  it("尝试链从未收到时显示「还没收到过」", () => {
    expect(attemptPushText(0)).toBe("还没收到过");
    expect(attemptPushText(undefined)).toBe("还没收到过");
    expect(attemptPushText(1_760_000_000_000)).not.toBe("还没收到过");
  });

  it("下发确认三态与回流间隔文案", () => {
    expect(applyConfirmationText(true)).toContain("已确认");
    expect(applyConfirmationText(false)).toContain("未确认");
    expect(applyConfirmationText(null)).toContain("没有");
    expect(usageIntervalText(60)).toBe("约 60 秒一次");
    expect(usageIntervalText(0)).toBe("回流间隔未知");
  });

  it("后台任务状态映射覆盖成功/失败/跳过/未运行", () => {
    expect(jobStatusMeta("ok").tone).toBe("success");
    expect(jobStatusMeta("error").tone).toBe("danger");
    expect(jobStatusMeta("skipped").label).toBe("跳过");
    expect(jobStatusMeta("").label).toBe("还没运行");
  });
});
