import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Checkbox } from "./checkbox";
import { Input } from "./input";
import { RadioGroup, RadioGroupItem } from "./radio-group";
import { Textarea } from "./textarea";
import { Toggle } from "./toggle";

function openingTag(html: string, pattern: RegExp): string {
  const tag = html.match(pattern)?.[0];
  if (!tag) throw new Error("未渲染出预期控件：" + pattern);
  return tag;
}

/** A11Y-02 / 2.1：表单与可选控件用 control-border，不能沿用低对比的装饰边框。 */
describe("表单控件与描边可选控件使用 control-border", () => {
  it.each([
    ["Input", renderToStaticMarkup(createElement(Input, { "aria-label": "测试输入" })), /<input[^>]*>/],
    ["Textarea", renderToStaticMarkup(createElement(Textarea, { "aria-label": "测试文本域" })), /<textarea[^>]*>/],
    ["Toggle secondary", renderToStaticMarkup(createElement(Toggle, { variant: "secondary" }, "粗体")), /<button[^>]*>/],
    ["Checkbox", renderToStaticMarkup(createElement(Checkbox, { "aria-label": "测试复选" })), /<button[^>]*role="checkbox"[^>]*>/],
    [
      "RadioGroupItem",
      renderToStaticMarkup(
        createElement(RadioGroup, { "aria-label": "测试单选" }, createElement(RadioGroupItem, { value: "a" })),
      ),
      /<button[^>]*role="radio"[^>]*>/,
    ],
  ] as const)("%s 边界为 border-control-border，不残留 border-border-strong/border-primary", (_name, html, pattern) => {
    const tag = openingTag(html, pattern);
    expect(tag).toContain("border-control-border");
    expect(tag).not.toContain("border-border-strong");
    if (_name !== "Toggle secondary") expect(tag).not.toMatch(/\bborder-primary\b/);
  });
});
