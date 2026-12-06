import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { FilterTags } from "./filter-tags";

const noop = () => undefined;

function render(props: Parameters<typeof FilterTags>[0]): string {
  return renderToStaticMarkup(createElement(FilterTags, props));
}

describe("筛选条件标签（票 92，规范 6.7 / 7.6 / 15.3）", () => {
  it("没有已选条件时整行不渲染（不占位、不留空行）", () => {
    expect(render({ tags: [], onClearAll: noop })).toBe("");
  });

  it("每个已选条件渲染成一个标签，移除按钮独立可聚焦、有 24×24 热区与无障碍名称", () => {
    const html = render({
      tags: [{ key: "q", label: "搜索：abc", onRemove: noop }],
      onClearAll: noop,
    });
    expect(html).toContain("搜索：abc");
    const removeButton =
      html.match(/<button[^>]*aria-label="移除筛选：搜索：abc"[^>]*>/)?.[0] ?? "";
    expect(removeButton).not.toBe("");
    // 独立可聚焦的原生按钮（键盘可达），不是把整个标签做成可点区域。
    expect(removeButton).toContain('type="button"');
    // 桌面热区 24×24；触控 44×44 由 index.css 的 pointer:coarse 全局兜底（规范 15.3）。
    expect(removeButton).toContain("h-6");
    expect(removeButton).toContain("w-6");
  });

  it("标签保持传入顺序，末尾是「清除全部」按钮", () => {
    const html = render({
      tags: [
        { key: "q", label: "搜索：abc", onRemove: noop },
        { key: "status", label: "状态：启用", onRemove: noop },
      ],
      onClearAll: noop,
    });
    expect(html.indexOf("搜索：abc")).toBeLessThan(html.indexOf("状态：启用"));
    expect(html.indexOf("状态：启用")).toBeLessThan(html.indexOf("清除全部"));
    expect(html).toContain("<button");
  });

  it("标签行允许换行、标签之间 8px 间距（规范 6.7 最多两行 / 15.3 相邻可点元素间距）", () => {
    const html = render({
      tags: [{ key: "q", label: "搜索：abc", onRemove: noop }],
      onClearAll: noop,
    });
    expect(html).toContain("flex-wrap");
    expect(html).toContain("gap-2");
  });
});
