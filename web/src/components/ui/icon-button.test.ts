import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { IconButton, type IconButtonProps } from "./icon-button";

/**
 * 纯图标按钮（规范 7.2 / 19.2，票 91）：必须带 aria-label 与 title，尺寸 36×36。
 * 可读名称缺失由类型层拒绝（下方 @ts-expect-error 由 npm run typecheck 兜底）。
 */
const icon: ReactNode = createElement("svg", { "aria-hidden": true });

function render(props: Record<string, unknown>): string {
  return renderToStaticMarkup(createElement(IconButton, props as never, icon));
}

describe("IconButton：可读名称与尺寸（规范 7.2）", () => {
  it("aria-label 是可达名称，title 默认跟随它做悬停提示", () => {
    const html = render({ "aria-label": "刷新" });
    expect(html).toContain('aria-label="刷新"');
    expect(html).toContain('title="刷新"');
  });

  it("显式 title 覆盖默认值（完整说明可以比名称更长）", () => {
    const html = render({ "aria-label": "复制", title: "复制密钥明文" });
    expect(html).toContain('aria-label="复制"');
    expect(html).toContain('title="复制密钥明文"');
  });

  it("就是 36×36 的方形按钮（规范 4.2 md 档）", () => {
    const html = render({ "aria-label": "关闭" });
    expect(html).toContain("h-9");
    expect(html).toContain("w-9");
    expect(html).toContain('type="button"');
  });

  it("缺 aria-label 不通过类型检查（编译期强制）", () => {
    // @ts-expect-error 纯图标按钮必须有 aria-label（规范 7.2 / 19.2）
    const missingLabel: IconButtonProps = { children: icon };
    expect(missingLabel.title).toBeUndefined();
    // 运行时空名称不渲染额外属性；可读名称缺失必须在编码期就被挡住。
    expect(() => render({ "aria-label": undefined })).not.toThrow();
  });
});
