import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PermissionApi } from "@/lib/permissions";

/** 权限 hook 由测试直接喂（node 环境不请求启动接口）。 */
const permissions = vi.hoisted(() => ({ api: null as unknown as PermissionApi }));
vi.mock("@/lib/permissions", () => ({ usePermissions: () => permissions.api }));

import { RequirePermission } from "@/components/auth/require-permission";
import { visibleNavSections } from "@/components/layout/nav-items";
import { controlPlane } from "@/lib/control-plane";
import { AuditLogsPage } from "@/pages/audits";
import { permissionAllows, ROUTES } from "@/routes";

function api(granted: string[], pending = false): PermissionApi {
  return {
    me: undefined,
    permissions: granted,
    can: (permission) => granted.includes(permission),
    canAny: (...list) => list.some((permission) => granted.includes(permission)),
    isPending: pending,
    isError: false,
    isRetrying: false,
    retry: () => {},
  };
}

function renderGuarded(path: string, child: ReturnType<typeof createElement>): string {
  const route = ROUTES.find((candidate) => candidate.path === path);
  if (!route) throw new Error("缺少路由 " + path);
  const element = route.permission
    ? createElement(RequirePermission, { permission: route.permission, children: child })
    : child;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, element)),
  );
}

afterEach(() => {
  permissions.api = api([]);
  vi.restoreAllMocks();
});

describe("F34：审计路由与导航、页面使用同一权限口径", () => {
  it("审计路由显式要求 audits:read，侧栏与命令面板同口径", () => {
    const audits = ROUTES.find((route) => route.path === "/audits");
    expect(audits?.permission).toBe("audits:read");
    expect(audits?.nav?.permission).toBe("audits:read");
    const allow = (granted: string[]) => (permission: string) => granted.includes(permission);
    expect(permissionAllows(audits?.permission, allow(["auth_failures:read"]))).toBe(false);
    expect(permissionAllows(audits?.permission, allow(["audits:read"]))).toBe(true);
    expect(
      visibleNavSections(allow(["auth_failures:read"]))
        .flatMap((section) => section.items.map((item) => item.label))
        .includes("审计日志"),
    ).toBe(false);
  });

  it("只有 auth_failures:read 的深链被守卫拦下：不渲染审计页、不调用审计接口", () => {
    permissions.api = api(["auth_failures:read"]);
    const list = vi.spyOn(controlPlane.audits, "list");
    const counts = vi.spyOn(controlPlane.audits, "filterCounts");
    const html = renderGuarded("/audits", createElement(AuditLogsPage));
    expect(html).toContain("没有访问权限");
    expect(html).toContain("audits:read");
    expect(html).not.toContain("按操作者筛选");
    expect(html).not.toContain("审计视图");
    expect(list).not.toHaveBeenCalled();
    expect(counts).not.toHaveBeenCalled();
  });

  it("有 audits:read 放行；校验中只显示加载态", () => {
    permissions.api = api(["audits:read"]);
    const child = createElement("div", null, "审计页占位");
    expect(renderGuarded("/audits", child)).toContain("审计页占位");
    permissions.api = api(["audits:read"], true);
    const pending = renderGuarded("/audits", child);
    expect(pending).toContain("正在校验权限");
    expect(pending).not.toContain("审计页占位");
  });
});
