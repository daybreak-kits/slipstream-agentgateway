import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/** 启动接口由测试直接喂（票 145）：登录页要把「后端不可用」与「未登录」分开。 */
const bootstrap = vi.hoisted(() => ({
  state: { data: undefined, isError: false, isPending: false, refetch: () => {} } as Record<
    string,
    unknown
  >,
}));

vi.mock("@/lib/bootstrap", () => ({
  BOOTSTRAP_QUERY_KEY: ["bootstrap"],
  useBootstrap: () => bootstrap.state,
}));

import { LoginPage } from "./login";

function render(): string {
  const client = new QueryClient();
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        MemoryRouter,
        { initialEntries: ["/login"] },
        createElement(LoginPage),
      ),
    ),
  );
}

describe("登录页区分后端故障与未登录（票 145）", () => {
  it("启动接口失败时说明后端暂时不可用并给重试，不画成「请登录」", () => {
    bootstrap.state = { data: undefined, isError: true, isPending: false, refetch: () => {} };
    const html = render();
    expect(html).toContain("后端暂时不可用");
    expect(html).toContain("重试");
    expect(html).not.toContain("用户名");
  });

  it("启动接口正常（未登录）时仍然是登录表单", () => {
    bootstrap.state = { data: null, isError: false, isPending: false, refetch: () => {} };
    const html = render();
    expect(html).toContain("用户名");
    expect(html).not.toContain("后端暂时不可用");
  });
});
