import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Button, type ButtonProps } from "./button";

/**
 * 按钮原语行为（规范 4.2 / 7.2 / 7.3，票 91）。
 *
 * node 环境没有 jsdom，用 SSR 渲染后的结构验证外部行为：可达名称、禁用状态、
 * 加载态的宽度占位与不可重复提交。尺寸/变体是封闭集合，集合外的取值由类型层拒绝
 * （本文件的 @ts-expect-error 由 npm run typecheck 兜底）。
 */
function render(props: Record<string, unknown>, children = "保存"): string {
  return renderToStaticMarkup(createElement(Button, props as never, children));
}

describe("Button：加载态（规范 7.3）", () => {
  it("loading 时进入 aria-busy + 禁用，转圈与进行时文案同时出现", () => {
    const html = render({ loading: true, loadingLabel: "保存中…" });
    expect(html).toContain('aria-busy="true"');
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain('data-slot="spinner"');
    expect(html).toContain("保存中…");
  });

  it("loading 时原标签仍占位（不可见），宽度不因换文案而跳动", () => {
    const html = render({ loading: true, loadingLabel: "保存中…" });
    expect(html).toContain("保存");
    expect(html).toMatch(/class="[^"]*invisible[^"]*"[^>]*>保存</);
  });

  it("非加载态不带 aria-busy / data-loading，也不渲染转圈", () => {
    const html = render({});
    expect(html).not.toContain("aria-busy");
    expect(html).not.toContain("data-loading");
    expect(html).not.toContain('data-slot="spinner"');
  });
});

describe("Button：尺寸阶梯（规范 4.2）", () => {
  it("默认 md = 36px（h-9）", () => {
    expect(render({})).toContain("h-9");
  });

  it("sm = 32px（h-8）、lg = 40px（h-10）", () => {
    expect(render({ size: "sm" })).toContain("h-8");
    expect(render({ size: "lg" })).toContain("h-10");
  });

  it("尺寸封闭集合：dense/default 不再存在（类型层拒绝）", () => {
    // @ts-expect-error 票 91 删除 dense 档（规范 4.2 只有 sm/md/lg）
    const dense: ButtonProps["size"] = "dense";
    // @ts-expect-error 票 91 删除 default 别名（md 就是默认）
    const fallback: ButtonProps["size"] = "default";
    // 运行时也不该抛错（未知取值退回默认档），但类型层已经挡住新写法。
    expect(dense).toBe("dense");
    expect(fallback).toBe("default");
    expect(() => render({ size: dense })).not.toThrow();
  });
});

describe("Button：变体封闭集合（规范 7.2）", () => {
  it("默认主按钮：主色实心、无阴影", () => {
    const html = render({});
    expect(html).toContain("bg-primary");
    expect(html).not.toContain("shadow-xs");
  });

  it("secondary 是描边按钮：A11Y-02 控件边界 + surface 底", () => {
    const html = render({ variant: "secondary" });
    expect(html).toContain("border-control-border");
    expect(html).not.toContain("border-border-strong");
    expect(html).toContain("bg-surface");
  });

  it("交互时长绑定 motion token，不写裸毫秒值（RED-01）", () => {
    const html = render({});
    expect(html).toContain("duration-[var(--motion-micro)]");
    expect(html).not.toMatch(/\bduration-\d+\b/);
  });

  it("danger 无阴影", () => {
    expect(render({ variant: "danger" })).not.toContain("shadow-xs");
  });

  it("outline 不再是变体（secondary 就是描边，类型层拒绝）", () => {
    // @ts-expect-error 票 91 把 outline 改名为 secondary（规范 7.2 变体封闭集合）
    const outline: ButtonProps["variant"] = "outline";
    expect(outline).toBe("outline");
    expect(() => render({ variant: outline })).not.toThrow();
  });

  it("焦点环走全局外描边，原语不再自己画 inset ring", () => {
    expect(render({})).not.toContain("ring-inset");
  });
});
