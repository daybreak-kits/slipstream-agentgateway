import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Card, CardContent, CardFooter, CardHeader } from "./card";

/**
 * 卡片内边距两档（W10 票67 视觉五问）：默认 24（p-6）、紧凑 16（p-4）。
 * 只允许设置网格的 SettingsTile 留在 12；此处钉住原语本身，避免页面再手写第三档。
 */
function render(cardProps: { size?: "default" | "compact" } = {}): string {
  return renderToStaticMarkup(
    createElement(
      Card,
      cardProps,
      createElement(CardHeader, null, "标题"),
      createElement(CardContent, null, "内容"),
      createElement(CardFooter, null, "底栏"),
    ),
  );
}

describe("Card：内边距只有默认 24 与紧凑 16 两档", () => {
  it("默认档 Header/Content/Footer 都是 24px（p-6），Content/Footer 不重复上内边距", () => {
    const html = render();
    expect(html.match(/p-6/g)).toHaveLength(3);
    expect(html.match(/pt-0/g)).toHaveLength(2);
    expect(html).not.toMatch(/p-4/);
  });

  it("紧凑档通过 Card size=compact 一次下降到 16px（p-4），不再出现 24px", () => {
    const html = render({ size: "compact" });
    expect(html).toContain('data-size="compact"');
    expect(html.match(/p-4/g)).toHaveLength(3);
    expect(html.match(/pt-0/g)).toHaveLength(2);
    expect(html).not.toMatch(/p-6/);
  });
});
