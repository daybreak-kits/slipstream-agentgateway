import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PermissionApi } from "@/lib/permissions";

const permissions = vi.hoisted(() => ({ api: null as unknown as PermissionApi }));
vi.mock("@/lib/permissions", () => ({ usePermissions: () => permissions.api }));

import { controlPlane } from "@/lib/control-plane";
import { pageTabs, resolvePageTab } from "@/lib/page-tabs";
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

const POLICY_CONFIG = {
  cors: {
    enabled: false,
    allow_origins: [],
    allow_credentials: false,
    expose_headers: ["x-request-id"],
    allow_methods: [],
    allow_headers: [],
    max_age: null,
  },
  api_key: { enabled: true, mode: "strict" },
  local_rate_limit: { requests_per_minute: null, tokens_per_minute: null },
  timeout: { request_timeout: "", backend_request_timeout: "", response_idle_timeout: "" },
  transformations: {
    default_response_header_deletes: ["server", "x-powered-by"],
    protected_request_headers: [],
    global_rules: null,
  },
  retry: null,
  health: null,
  prompt_injection: { items: [] },
};

const GUARDRAIL_CONFIG = { streaming: "Disabled", request: [], response: [] };

const CAPABILITY = { supported: true, verified: true, since_version: "1.8.0", note: "" };

function preload(client: QueryClient): void {
  client.setQueryData(["policies"], {
    version: 1,
    config: POLICY_CONFIG,
    defaults: POLICY_CONFIG,
    effective: {
      cors: { enabled: false, allow_origins: [], allow_credentials: false },
      key_auth: { enabled: true, mode: "strict", scheme: "bearer", storage: "", failure: "" },
      local_rate_limit: { key: "", type: "", requests_per_minute: null, tokens_per_minute: null, semantics: "" },
      transforms_defaults: {
        response_header_deletes: ["server", "x-powered-by"],
        protected_request_headers: [],
        body_editable_paths: [],
      },
      routing: { modes: [], note: "" },
      timeout: null,
      guardrails: { streaming: "Disabled", request: 0, response: 0 },
      retry: null,
      health: null,
      prompt_injection: { items: 0, enabled: 0 },
      key_count: 0,
      user_count: 0,
      upstream_count: 0,
    },
    counts: { upstreams: 0, upstream_models: 0, public_models: 0, api_keys: 0, users: 0 },
    capabilities: {
      cors: CAPABILITY,
      api_key: CAPABILITY,
      local_rate_limit: CAPABILITY,
      timeout: CAPABILITY,
      transformations: CAPABILITY,
      retry: CAPABILITY,
      health: CAPABILITY,
    },
    notes: {},
    updated_at_ms: 0,
  });
  client.setQueryData(["guardrails"], {
    version: 1,
    config: GUARDRAIL_CONFIG,
    defaults: GUARDRAIL_CONFIG,
    adapter: "agentgateway",
    items: [],
    capabilities: { regex: CAPABILITY, webhook: CAPABILITY },
    note: "",
    updated_at_ms: 0,
  });
}

function renderPage(granted: string[], entry = "/gateway-policies"): string {
  permissions.api = api(granted);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  preload(client);
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(MemoryRouter, { initialEntries: [entry] }, createElement(GatewayPoliciesPage)),
    ),
  );
}

const ADMIN = [
  "policies:read",
  "policies:write",
  "mcp:manage",
  "mcp:use",
  "config:read",
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ticket 02：旧裸 MCP 编辑入口与渲染配置退场", () => {
  it("管理员在真实页面与真实页签中不再看到 MCP 页签或任何旧执行配置表单", () => {
    const html = renderPage(ADMIN);
    expect(html).toContain("网关策略");
    expect(html).toContain("流量策略");
    expect(html).toContain("护栏");
    expect(html).toContain("提示词注入");
    expect(html).toContain("配置版本");
    expect(html).not.toContain(">MCP<");
    expect(html).not.toContain("MCP 服务器");
    expect(html).not.toContain("新增服务器");
    expect(html).not.toContain("整份 MCP 文档");
    expect(html).not.toContain("命令 cmd");
    expect(html).not.toContain("参数 args");
    expect(html).not.toContain("环境变量 env");
    expect(html).not.toContain("sse 使用 host");
    expect(html).not.toContain("mcp:manage");
  });

  it("旧深链 ?tab=mcp 回落流量策略，不恢复旧编辑器", () => {
    const html = renderPage(ADMIN, "/gateway-policies?tab=mcp");
    expect(html).not.toContain(">MCP<");
    expect(html).not.toContain("新增服务器");
    expect(html).not.toContain("整份 MCP 文档");
    expect(html).not.toContain("命令 cmd");
    expect(resolvePageTab("/gateway-policies", "mcp", (permission) => ADMIN.includes(permission))).toBe(
      "policies",
    );
  });

  it("策略页签只保留流量策略/护栏/提示词注入/配置版本，旧 mcp 页签定义不复存在", () => {
    const keys = pageTabs("/gateway-policies", (permission) => ADMIN.includes(permission)).map(
      (tab) => tab.key,
    );
    expect(keys).toEqual(["policies", "guardrails", "reminders", "revisions"]);
    for (const granted of [
      ADMIN,
      ["policies:read", "policies:write"],
      ["policies:read", "mcp:use"],
      ["policies:read", "mcp:manage"],
    ]) {
      expect(
        pageTabs("/gateway-policies", (permission) => granted.includes(permission)).map(
          (tab) => tab.key,
        ),
      ).not.toContain("mcp");
    }
  });

  it("前端 control-plane 不再暴露旧 MCP 管理/校验操作，策略保存仍走整批入口", () => {
    const governance = controlPlane.governance as unknown as Record<string, unknown>;
    expect(governance.mcpServers).toBeUndefined();
    expect(governance.saveMcpServers).toBeUndefined();
    expect(governance.validateMcp).toBeUndefined();
    expect(typeof governance.policies).toBe("function");
    expect(typeof governance.guardrails).toBe("function");
    expect(typeof governance.savePolicyBundle).toBe("function");
    expect(typeof governance.validatePolicies).toBe("function");
    expect(typeof governance.validateGuardrails).toBe("function");
  });
});

describe("G-01：已缓存的配置在重读失败时仍可用并明确标记可能过期", () => {
  it("policies 查询处于 error 但仍有旧 data：保留表单、非阻断警示与保存反馈，不给整页错误", () => {
    permissions.api = api(ADMIN);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    preload(client);
    const entry = client.getQueryCache().find({ queryKey: ["policies"] });
    expect(entry).toBeDefined();
    entry!.setState({
      ...entry!.state,
      status: "error",
      error: new Error("网关暂时不可达"),
      fetchStatus: "idle",
    });
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(MemoryRouter, { initialEntries: ["/gateway-policies"] }, createElement(GatewayPoliciesPage)),
      ),
    );
    expect(html).toContain('data-slot="gateway-refresh-warning"');
    expect(html).toContain("当前显示的是上次成功读取的配置，可能已过期");
    expect(html).toContain("网关暂时不可达");
    expect(html).toContain("跨域 CORS");
    expect(html).not.toContain("策略配置加载失败");
  });
});
