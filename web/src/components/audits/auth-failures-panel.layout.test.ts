import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { AuthFailuresPanel } from "@/components/audits/auth-failures-panel";

/**
 * W11 票 81 / W13 票 94：认证失败审计面板（一屏布局的 DOM 级证据）。
 * 源码契约在 src/pages/list-pages-layout.test.ts，这里确认 fill 类真的落到了 DOM：
 * 面板占满剩余高度、表体自己滚、分页不参与滚动。
 * 票 94 起页码与每页条数走 URL 状态，SSR 需要 Router 上下文（MemoryRouter）。
 */
describe("认证失败审计面板：一屏布局落到 DOM", () => {
  it("面板占满剩余高度，表体自己滚", () => {
    const client = new QueryClient();
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: ["/audits?tab=auth&page=2&pageSize=50"] },
        createElement(QueryClientProvider, { client }, createElement(AuthFailuresPanel)),
      ),
    );
    // 面板根：占满审计页剩余高度。
    expect(html).toContain('class="flex min-h-0 flex-1 flex-col gap-3"');
    // DataTable fill 根：纵向 flex + 吃满高度。
    expect(html).toContain('class="flex h-full min-h-0 flex-1 flex-col gap-2"');
    // 表体：自己滚动（不撑高页面）。
    expect(html).toContain("min-h-48 flex-1 overflow-y-auto");
    // 分页条照常渲染（票 94 起页码来自 URL 状态，SSR 无数据时夹到第 1 页）。
    expect(html).toContain('aria-label="分页"');
  });
});
