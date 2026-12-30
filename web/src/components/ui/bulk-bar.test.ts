import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BulkBar } from "./bulk-bar";

describe("BulkBar 禁用原因可见（INT-03）", () => {
  it("提交中把原因渲染成可见状态文本，而不只塞进 title", () => {
    const html = renderToStaticMarkup(
      createElement(BulkBar, {
        count: 2,
        disabled: true,
        disabledReason: "批量操作提交中，完成后再改选择",
        onClear: () => {},
        children: createElement("span", null, "动作"),
      }),
    );
    expect(html).toMatch(/>批量操作提交中，完成后再改选择</);
  });
});
