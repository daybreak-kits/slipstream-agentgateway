import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Alert, AlertDescription, AlertTitle } from "./alert";

/** A11Y-02：告警正文继承语义前景 token，不能再叠 opacity 把浅色 warning/success 压到 4.5 以下。 */
describe("AlertDescription：正文保持不透明可读前景", () => {
  it.each(["warning", "success", "danger", "info"] as const)(
    "%s 告警的描述不加整体透明度",
    (variant) => {
      const html = renderToStaticMarkup(
        createElement(
          Alert,
          { variant },
          createElement(AlertTitle, null, "标题"),
          createElement(AlertDescription, null, "保存结果不确定，请刷新核对后再试。"),
        ),
      );
      const root = html.match(/<div[^>]*data-slot="alert"[^>]*>/)?.[0] ?? "";
      const description = html.match(/<div[^>]*data-slot="alert-description"[^>]*>/)?.[0] ?? "";
      expect(root).toContain(`text-${variant}-text`);
      expect(description).not.toBe("");
      expect(description).not.toMatch(/\bopacity-\d+/);
      expect(html).toContain("保存结果不确定，请刷新核对后再试。");
    },
  );
});
