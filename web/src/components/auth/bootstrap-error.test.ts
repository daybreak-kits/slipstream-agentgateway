import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BootstrapError } from "./bootstrap-error";

describe("BootstrapError 重试中（INT-02）", () => {
  it("重试在途用 Button.loading 保留原标签槽位与 aria-busy", () => {
    const html = renderToStaticMarkup(
      createElement(BootstrapError, {
        title: "失败",
        description: "稍后再试",
        onRetry: () => {},
        retrying: true,
      }),
    );
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("重试中…");
    expect(html).toMatch(/class="[^"]*invisible[^"]*"[^>]*>重试</);
  });
});
