import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { RevisionsToolbar } from "./revisions-toolbar";

function render(showAll: boolean): string {
  return renderToStaticMarkup(
    createElement(RevisionsToolbar, { showAll, onShowAllChange: vi.fn() }),
  );
}

describe("配置版本的列表开关（票 61）", () => {
  it("默认关：开关未选中，说明默认只列人工下发", () => {
    const html = render(false);
    expect(html).toContain("显示自动调整与回滚记录");
    expect(html).toContain(`aria-checked="false"`);
    expect(html).toContain("默认只列人工下发的版本");
  });

  it("打开后：开关选中，说明全部记录都在", () => {
    const html = render(true);
    expect(html).toContain(`aria-checked="true"`);
    expect(html).toContain("已显示全部记录");
  });
});
