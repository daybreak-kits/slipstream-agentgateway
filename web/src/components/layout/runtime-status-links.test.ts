import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { GatewayRuntime } from "@/lib/control-plane/operations/system";

import { RuntimeStatusLinks } from "./runtime-status-links";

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
    last_attempt_push_at_ms: 1_759_999_970_000,
    last_attempt_push_at: "2026-10-09T11:59:30+08:00",
    ...overrides,
  };
}

function render(value: GatewayRuntime): string {
  return renderToStaticMarkup(
    createElement(RuntimeStatusLinks, { runtime: value, onOpen: () => undefined }),
  );
}

describe("顶栏两个运行状态（票 60 乙-3）", () => {
  it("在线与配置异常分开显示，各自可点击并带悬浮说明", () => {
    const html = render(runtime({ config_state: "abnormal", synchronized: false }));
    expect(html).toContain("网关在线");
    expect(html).toContain("配置异常");
    expect(html).toContain('data-slot="topbar-gateway-status"');
    expect(html).toContain('data-slot="topbar-config-status"');
    expect(html).toContain("data-hover-info");
    expect(html).toContain("最近探测");
    expect(html.indexOf("网关在线")).toBeLessThan(html.indexOf("配置异常"));
  });

  it("无法确认时显示警告色文案，不显示成离线故障", () => {
    const html = render(runtime({ admin_enabled: false }));
    expect(html).toContain("网关无法确认");
    expect(html).toContain("配置无法确认");
    expect(html).not.toContain("网关离线");
  });

  it("离线用错误色", () => {
    const html = render(runtime({ online: false, last_error: "ECONNREFUSED" }));
    expect(html).toContain("网关离线");
    expect(html).toContain("text-danger-text");
  });
});
