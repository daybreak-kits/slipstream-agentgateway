import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PermissionApi } from "@/lib/permissions";

const permissions = vi.hoisted(() => ({ api: null as unknown as PermissionApi }));
vi.mock("@/lib/permissions", () => ({ usePermissions: () => permissions.api }));

// 只把重内容页签换成占位，页头、权限过滤和页签条仍是真实组件。
vi.mock("@/components/governance/gateway-policies/policies-tab", () => ({
  PoliciesTab: () => null,
}));
vi.mock("@/components/governance/gateway-policies/guardrails-tab", () => ({
  GuardrailsTab: () => null,
}));
vi.mock("@/components/governance/gateway-policies/mcp-tab", () => ({
  McpTab: () => null,
}));
vi.mock("@/components/governance/gateway-policies/reminders-tab", () => ({
  RemindersTab: () => null,
}));
vi.mock("@/pages/config_revisions", () => ({ ConfigRevisionsTab: () => null }));

import { controlPlane } from "@/lib/control-plane";
import { GatewayPoliciesPage } from "./gateway-policies";

function api(granted: string[]): PermissionApi {
  return {
    me: undefined,
    permissions: granted,
    can: (permission) => granted.includes(permission),
    canAny: (...list) => list.some((permission) => granted.includes(permission)),
    isPending: false,
    isError: false,
    isRetrying: false,
    retry: () => {},
  };
}

function renderPage(granted: string[]): string {
  permissions.api = api(granted);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["policies"], {
    version: 1,
    config: {},
    defaults: {},
    effective: {},
    counts: {},
    capabilities: {},
    notes: {},
    updated_at_ms: 0,
  });
  client.setQueryData(["guardrails"], {
    version: 1,
    config: {},
    defaults: {},
    adapter: "fake",
    items: [],
    capabilities: {},
    note: "",
    updated_at_ms: 0,
  });
  if (granted.includes("mcp:manage")) {
    client.setQueryData(["mcp-servers"], {
      version: 1,
      servers: [],
      port: null,
      defaults: {},
      supported: true,
      transports: {},
      note: "",
      updated_at_ms: 0,
    });
  }
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        MemoryRouter,
        { initialEntries: ["/gateway-policies"] },
        createElement(GatewayPoliciesPage),
      ),
    ),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ticket 01：旧 MCP 管理入口按 mcp:manage 显隐", () => {
  it("只有 policies:write 等治理写权限时看不到 MCP 页签，也不请求 MCP 管理接口", () => {
    const mcpServers = vi.spyOn(controlPlane.governance, "mcpServers");
    const html = renderPage(["policies:read", "policies:write", "config:write", "settings:write"]);
    expect(html).toContain("网关策略");
    expect(html).not.toContain(">MCP</span>");
    expect(mcpServers).not.toHaveBeenCalled();
  });

  it("只有 mcp:use 时同样看不到 MCP 管理页签", () => {
    const html = renderPage(["policies:read", "mcp:use"]);
    expect(html).not.toContain(">MCP</span>");
  });

  it("持有 mcp:manage 的内置管理员仍能看到并进入旧 MCP 编辑页签", () => {
    const html = renderPage([
      "policies:read",
      "policies:write",
      "mcp:manage",
      "mcp:use",
      "config:read",
    ]);
    expect(html).toContain(">MCP</span>");
    expect(html).toContain(">配置版本</span>");
  });
});
