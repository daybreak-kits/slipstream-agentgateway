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

/** 登录动作走 control-plane；静态渲染只验接线，不真发请求。 */
vi.mock("@/lib/auth", () => ({
  loginAdmin: async () => ({ kind: "error", message: "测试里不提交表单" }),
  logoutAdmin: async () => {},
}));

import { OIDC_STATUS_QUERY_KEY } from "@/lib/oidc";

import { LoginPage } from "./login";

interface RenderOptions {
  entry?: string;
  oidcEnabled?: boolean;
}

function render(options: RenderOptions = {}): string {
  const client = new QueryClient();
  if (options.oidcEnabled !== undefined) {
    client.setQueryData(OIDC_STATUS_QUERY_KEY, { enabled: options.oidcEnabled });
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

describe("登录页的安全提示（票 198）", () => {
  it("登录页不再渲染默认口令提示（提示收敛为顶部单槽位）", () => {
    bootstrap.state = { data: null, isError: false, isPending: false, refetch: () => {} };
    const html = render();
    expect(html).not.toContain("login-default-password");
    expect(html).not.toContain("仍在使用默认口令");
  });

  it("无提示时顶部槽位不渲染（零占位），表单照常在", () => {
    bootstrap.state = { data: null, isError: false, isPending: false, refetch: () => {} };
    const html = render();
    expect(html).not.toContain('data-slot="login-notice"');
    expect(html).toContain("用户名");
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

  it("会话失效走顶部单槽位，槽位带 aria-live=polite", () => {
    bootstrap.state = { data: null, isError: false, isPending: false, refetch: () => {} };
    const html = render({ entry: "/login?session=expired" });
    expect(html).toContain('data-slot="login-notice"');
    expect(html).toContain('aria-live="polite"');
  });
});

describe("登录页的 Casdoor 单点登录入口", () => {
  it("启用时显示次级入口并顶层跳转到 OIDC 登录端点", () => {
    bootstrap.state = { data: null, isError: false, isPending: false, refetch: () => {} };
    const html = render({ oidcEnabled: true });
    expect(html).toContain("使用 Casdoor 登录");
    expect(html).toContain('href="/api/v1/auth/oidc/login"');
    expect(html).toContain("用户名");
    expect(html).toContain("密码");
  });

  it("未启用时不显示 Casdoor 入口，本地账号密码表单保持原样", () => {
    bootstrap.state = { data: null, isError: false, isPending: false, refetch: () => {} };
    const html = render({ oidcEnabled: false });
    expect(html).not.toContain("使用 Casdoor 登录");
    expect(html).toContain('data-slot="login-card"');
    expect(html).toContain("登录");
  });

  it("回调带 oidc_error 时用中文说明原因与下一步，不暴露原始错误码", () => {
    bootstrap.state = { data: null, isError: false, isPending: false, refetch: () => {} };
    const html = render({ entry: "/login?oidc_error=not_bound" });
    expect(html).toContain('data-slot="login-notice"');
    expect(html).toContain("这个 Casdoor 账号还没有绑定驭流用户");
    expect(html).toContain("个人资料");
    expect(html).not.toContain("not_bound");
    expect(html).toContain("用户名");
  });
});
