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

/** 登录动作与口令提示都走 control-plane；静态渲染只验接线，不真发请求。 */
vi.mock("@/lib/auth", () => ({
  LOGIN_NOTICE_QUERY_KEY: ["auth", "login-notice"],
  fetchLoginNotice: async () => ({ default_password: false }),
  loginAdmin: async () => ({ kind: "error", message: "测试里不提交表单" }),
  logoutAdmin: async () => {},
}));

import { LOGIN_NOTICE_QUERY_KEY } from "@/lib/auth";

import { LoginPage } from "./login";

interface RenderOptions {
  /** 塞进缓存的提示判定；不传表示还没有结果。 */
  notice?: boolean;
  entry?: string;
}

function render(options: RenderOptions = {}): string {
  const client = new QueryClient();
  if (options.notice !== undefined) {
    client.setQueryData(LOGIN_NOTICE_QUERY_KEY, { default_password: options.notice });
  }
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        MemoryRouter,
        { initialEntries: [options.entry ?? "/login"] },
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

describe("登录页的安全提示（票 150）", () => {
  it("仍用默认口令时在表单前给出强提示", () => {
    bootstrap.state = { data: null, isError: false, isPending: false, refetch: () => {} };
    const html = render({ notice: true });
    expect(html).toContain('data-slot="login-default-password"');
    expect(html).toContain("仍在使用默认口令");
    // 表单仍然在：提示不拦人登录。
    expect(html).toContain("用户名");
  });

  it("口令改过之后同一位置什么都不画", () => {
    bootstrap.state = { data: null, isError: false, isPending: false, refetch: () => {} };
    const html = render({ notice: false });
    expect(html).not.toContain("login-default-password");
    expect(html).not.toContain("仍在使用默认口令");
  });

  it("判定还没回来时不画提示（不先喊再收回）", () => {
    bootstrap.state = { data: null, isError: false, isPending: false, refetch: () => {} };
    expect(render()).not.toContain("仍在使用默认口令");
  });

  it("登录页说明单会话策略", () => {
    bootstrap.state = { data: null, isError: false, isPending: false, refetch: () => {} };
    const html = render();
    expect(html).toContain('data-slot="login-session-policy"');
    expect(html).toContain("同一账号只允许一处登录");
  });

  it("被送回登录页时说清是别处登录顶下来的，不只说「请重新登录」", () => {
    bootstrap.state = { data: null, isError: false, isPending: false, refetch: () => {} };
    const html = render({ entry: "/login?session=expired" });
    // 只认被踢提示自己那一块：登录页底部还有一条单会话策略，同样提到「在别处登录」，
    // 整页断言会被它顶过去（票 150 负向自证时发现，改文案不会变红）。
    const ended =
      html.match(/<div[^>]*data-slot="login-session-ended"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? "";
    expect(ended).not.toBe("");
    expect(ended).toContain("在别处登录");
    expect(ended).toContain("重新登录");
  });
});
