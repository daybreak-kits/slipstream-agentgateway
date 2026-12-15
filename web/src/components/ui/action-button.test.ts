import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ActionButton } from "./action-button";

/**
 * 行内动作按钮的窄屏收纳（规范 7.11 / 14.2，票 163）。
 *
 * 行内动作（size=sm，规范 4.2 的表格行内操作档）在窄屏只留图标：文字仍留在 DOM
 * （sm 档的文案不参与布局），可访问名走 aria-label。收图标的边界是 lg（1024）：
 * 640 至 1023 那一档表格仍是横向滚动、操作列冻结在尾部，留着文字会把操作列撑到约 80% 表宽。
 * 桌面端（>= 1024）保持「图标 + 文字」双编码不变。
 */
function render(props: Record<string, unknown>, children = "详情"): string {
  return renderToStaticMarkup(createElement(ActionButton, props as never, children));
}

describe("ActionButton：窄屏收图标（票 163）", () => {
  it("sm 档（行内动作）从 1024 起才显示文字，之前只手图标", () => {
    const html = render({ action: "view" });
    const label = html.match(/<span class="([^"]*)">详情<\/span>/);
    expect(label, "文字仍在 DOM 里（可访问名与读屏不受影响）").not.toBeNull();
    expect(label?.[1]).toContain("hidden");
    expect(label?.[1]).toContain("lg:inline");
    // 640 至 1023 也要收：不能用 sm 档的字面量，否则 768 的操作列又被文字撑满。
    expect(label?.[1]).not.toContain("sm:inline");
  });

  it("图标单独可读：收成图标后 aria-label 与 title 仍在", () => {
    const html = render({ action: "view", "aria-label": "查看 evt_1 详情" });
    expect(html).toContain('aria-label="查看 evt_1 详情"');
    expect(html).toContain('title="详情"');
  });

  it("桌面端的 md 档不参与收纳，仍显示图标加文字", () => {
    const html = render({ action: "view", size: "md" });
    expect(html).toContain(">详情</span>");
    expect(html).not.toContain("lg:inline");
  });
});
