import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notify", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/lib/notification-store", () => ({ pushErrorNotificationOnce: vi.fn() }));

import {
  createHttpControlPlane,
  createHttpOidc,
  type HttpRequest,
  type HttpRequester,
} from "./http-adapter";

function capture() {
  const calls: HttpRequest[] = [];
  const request: HttpRequester = async <T>(req: HttpRequest) => {
    calls.push(req);
    return {} as T;
  };
  return { calls, request };
}

describe("OIDC typed operations 的 HTTP 映射", () => {
  it("公开状态、运营配置与个人绑定都落到约定端点", async () => {
    const { calls, request } = capture();
    const oidc = createHttpOidc(request);
    await oidc.status();
    await oidc.getSettings();
    await oidc.saveSettings({
      enabled: true,
      issuer: "https://casdoor.example.com",
      client_id: "console",
      client_secret: "s3cret",
      scopes: "openid profile email",
    });
    await oidc.testSettings({
      issuer: "https://casdoor.example.com",
      client_id: "console",
      scopes: "openid profile email",
    });
    await oidc.getBindings();
    await oidc.startBind();

    expect(calls).toEqual([
      { method: "GET", path: "/api/v1/auth/oidc/status", options: undefined },
      { method: "GET", path: "/api/v1/settings/oidc", options: undefined },
      {
        method: "PUT",
        path: "/api/v1/settings/oidc",
        body: {
          enabled: true,
          issuer: "https://casdoor.example.com",
          client_id: "console",
          client_secret: "s3cret",
          scopes: "openid profile email",
        },
      },
      {
        method: "POST",
        path: "/api/v1/settings/oidc/test",
        body: {
          issuer: "https://casdoor.example.com",
          client_id: "console",
          scopes: "openid profile email",
        },
      },
      { method: "GET", path: "/api/v1/auth/oidc/bindings", options: undefined },
      { method: "POST", path: "/api/v1/auth/oidc/bind/start" },
    ]);
  });

  it("ControlPlane 组装暴露 oidc 域并透传 options", async () => {
    const { calls, request } = capture();
    const plane = createHttpControlPlane({ request });
    const signal = new AbortController().signal;
    await plane.oidc.getSettings({ signal, timeoutMs: 5000 });
    expect(calls).toEqual([
      {
        method: "GET",
        path: "/api/v1/settings/oidc",
        options: { signal, timeoutMs: 5000 },
      },
    ]);
  });
});
