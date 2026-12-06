import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LogStatusBadge } from "./log-status-badge";

function render(status: number, resultKind: string): string {
  return renderToStaticMarkup(
    createElement(LogStatusBadge, { status, resultKind }),
  );
}

describe("日志状态徽章（W13 票 102 / ADR-053）", () => {
  it("状态码为 0 时只显示分类名", () => {
    const timeout = render(0, "timeout");
    expect(timeout).toContain("超时");
    expect(timeout).not.toContain("无状态");
    expect(render(0, "client_abort")).toContain("客户端断开");
    expect(render(0, "upstream_error")).toContain("上游错误");
  });

  it("状态码为 0 且未归类时显示「未归类」", () => {
    expect(render(0, "")).toContain("未归类");
  });

  it("状态码非 0 且分类为空时只显示状态码", () => {
    const html = render(204, "");
    expect(html).toContain("204");
    expect(html).not.toContain("未归类");
  });

  it("状态码非 0 且分类非空时两个徽章同时显示（最终成功但过程失败）", () => {
    const html = render(200, "timeout");
    expect(html).toContain("200");
    expect(html).toContain("超时");
  });

  it("全仓库展示词不再出现旧文案「无状态」与旧叫法「上游失败」", () => {
    for (const status of [0, 200, 500]) {
      for (const kind of ["", "timeout", "client_abort", "upstream_error"]) {
        const html = render(status, kind);
        expect(html).not.toContain("无状态");
        expect(html).not.toContain("上游失败");
      }
    }
  });
});
