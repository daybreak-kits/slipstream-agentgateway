import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { StatusBadge, type StatusBadgeProps } from "./status-badge";

/**
 * 状态徽章（规范 7.6 / 19.2，票 91）：tone 走 semantic-tone 的单一来源，
 * 必须有文字，状态靠「圆点 + 文字」双编码，不能只靠颜色。
 */
function render(props: Record<string, unknown>): string {
  return renderToStaticMarkup(createElement(StatusBadge, props as never, "已关闭"));
}

describe("StatusBadge：语义色三件套与双编码", () => {
  it("tone 映射到语义色的浅底与文字色（不拼裸色）", () => {
    const html = render({ tone: "warning" });
    expect(html).toContain("bg-warning-soft");
    expect(html).toContain("text-warning-text");
  });

  it("带状态圆点，且圆点对读屏隐藏（信息由文字承载）", () => {
    const html = render({ tone: "success" });
    expect(html).toContain("bg-success");
    expect(html).toContain("aria-hidden");
    expect(html).toContain("已关闭");
  });

  it("圆角用徽章档（4px）", () => {
    expect(render({ tone: "info" })).toContain("rounded-badge");
  });

  it("tone 是封闭集合：只接受 success/warning/danger/info/neutral", () => {
    // @ts-expect-error 状态徽章的 tone 只允许语义五档（规范 2.3）
    const brandTone: StatusBadgeProps["tone"] = "primary";
    expect(brandTone).toBe("primary");
    expect(() => render({ tone: brandTone })).not.toThrow();
  });

  it("缺 tone 不通过类型检查", () => {
    // @ts-expect-error tone 必填：状态色不许由调用方随手选
    const missingTone: StatusBadgeProps = { children: "已关闭" };
    expect(missingTone.className).toBeUndefined();
  });
});
