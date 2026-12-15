import { createElement } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PermissionApi } from "@/lib/permissions";

/** 权限 hook 由测试直接喂：node 环境拿不到启动接口（票 145）。 */
const permissions = vi.hoisted(() => ({
  api: null as unknown as PermissionApi,
}));

vi.mock("@/lib/permissions", () => ({ usePermissions: () => permissions.api }));

import { ProtectedRoute } from "./protected-route";

function api(patch: Partial<PermissionApi>): PermissionApi {
  return {
    me: undefined,
    permissions: [],
    can: () => false,
    canAny: () => false,
    isPending: false,
    isError: false,
    isRetrying: false,
    retry: () => {},
    ...patch,
  };
}

function render(): string {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ["/users"] },
      createElement(
        Routes,
        null,
        createElement(Route, { path: "/login", element: createElement("div", null, "登录页") }),
        createElement(
          Route,
          { element: createElement(ProtectedRoute) },
          createElement(Route, { path: "*", element: createElement("div", null, "受保护内容") }),
        ),
      ),
    ),
  );
}

afterEach(() => {
  permissions.api = api({});
});

describe("路由守卫区分未登录与后端故障（票 145）", () => {
  it("启动接口失败时渲染错误态与重试，不跳登录页", () => {
    permissions.api = api({ isError: true });
    const html = render();
    expect(html).toContain("无法确认登录状态");
    expect(html).toContain("重试");
    expect(html).not.toContain("登录页");
    expect(html).not.toContain("受保护内容");
  });

  it("未登录（启动接口返回 null）才跳登录页", () => {
    permissions.api = api({ me: null });
    const html = render();
    expect(html).not.toContain("受保护内容");
    expect(html).not.toContain("重试");
  });

  it("已登录照常渲染页面", () => {
    permissions.api = api({ me: {} as PermissionApi["me"] });
    expect(render()).toContain("受保护内容");
  });
});
