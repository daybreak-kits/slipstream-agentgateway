import { describe, expect, it } from "vitest";

import { createHttpControlPlane, type HttpRequest, type HttpRequester } from "./http-adapter";
import { normalizeUpstreamTestResult } from "./operations/mcp-upstreams";

const ROW = {
  id: "up_internal_001",
  service_name: "dsh-web-search",
  display_name: "DSH 网页搜索",
  description: "网页与资料搜索",
  transport: "http",
  enabled: false,
  endpoint_path: "/v1/mcp/dsh-web-search",
  version: 3,
  audience_mode: "all_active_users",
  audience_roles: [],
  configured_secret: true,
  env_names: [],
  auth_type: "bearer",
  header_name: "",
  url: "https://mcp.example.com/mcp",
  last_tested_at_ms: 0,
  last_tested: 0,
  tools: [],
  last_error: "",
  created_at_ms: 100,
  updated_at_ms: 100,
};

describe("ordinary MCP upstream HTTP operations", () => {
  it("uses only /api/v1/mcp/upstreams and the agreed methods, envelopes and query", async () => {
    const calls: HttpRequest[] = [];
    const request: HttpRequester = async <T>(req: HttpRequest): Promise<T> => {
      calls.push(req);
      if (req.path.endsWith("/options")) {
        return { roles: [{ key: "support", name: "客服" }] } as T;
      }
      if (req.path.endsWith("/test")) {
        return {
          ok: true,
          server_name: "example-search",
          protocol_version: "2025-03-26",
          tool_count: 1,
          tools: [{ name: "search_web", description: "搜索网页" }],
          latency_ms: 42,
        } as T;
      }
      if (req.method === "GET" && req.path === "/api/v1/mcp/upstreams") {
        return { items: [ROW] } as T;
      }
      if (req.method === "DELETE") return undefined as T;
      return ROW as T;
    };
    const cp = createHttpControlPlane({ request });
    expect(Object.keys(cp.mcpUpstreams).sort()).toEqual([
      "create",
      "createPublic",
      "get",
      "list",
      "listPublics",
      "options",
      "remove",
      "removePublic",
      "test",
      "update",
      "updatePublic",
    ]);

    const list = await cp.mcpUpstreams.list();
    expect(list.items[0]).toMatchObject({
      id: "up_internal_001",
      service_name: "dsh-web-search",
      display_name: "DSH 网页搜索",
      endpoint_path: "/v1/mcp/dsh-web-search",
      configured_secret: true,
      auth_type: "bearer",
    });
    const options = await cp.mcpUpstreams.options();
    expect(options.roles).toEqual([{ key: "support", name: "客服" }]);
    await cp.mcpUpstreams.get("mcp/a b");

    const createInput = {
      service_name: "dsh-web-search",
      display_name: "DSH 网页搜索",
      description: "",
      transport: "http" as const,
      url: "https://mcp.example.com/mcp",
      auth: { type: "bearer" as const, token: "example-write-only-value" },
      audience_mode: "all_active_users" as const,
      audience_roles: [],
    };
    await cp.mcpUpstreams.create(createInput);
    const updateInput = {
      version: 3,
      display_name: "DSH 网页搜索",
      description: "更新说明",
      auth: { type: "none" as const },
      clear_token: true,
      audience_mode: "restricted_roles" as const,
      audience_roles: ["support"],
    };
    await cp.mcpUpstreams.update("mcp/a b", updateInput);
    const tested = await cp.mcpUpstreams.test("mcp/a b");
    expect(tested).toMatchObject({ ok: true, tool_count: 1, server_name: "example-search" });
    await cp.mcpUpstreams.remove("mcp/a b", 8);

    expect(calls.map((call) => [call.method, call.path])).toEqual([
      ["GET", "/api/v1/mcp/upstreams"],
      ["GET", "/api/v1/mcp/upstreams/options"],
      ["GET", "/api/v1/mcp/upstreams/mcp%2Fa%20b"],
      ["POST", "/api/v1/mcp/upstreams"],
      ["PATCH", "/api/v1/mcp/upstreams/mcp%2Fa%20b"],
      ["POST", "/api/v1/mcp/upstreams/mcp%2Fa%20b/test"],
      ["DELETE", "/api/v1/mcp/upstreams/mcp%2Fa%20b?version=8"],
    ]);
    expect(calls[3]?.body).toEqual(createInput);
    expect(calls[4]?.body).toEqual(updateInput);
    expect(calls[6]?.body).toBeUndefined();
    expect(calls.every((call) => call.path.startsWith("/api/v1/mcp/upstreams"))).toBe(true);
  });

  it("normalizes safe rows and test results without copying unknown secret fields", () => {
    const rawWithUnexpectedSecret = {
      ...ROW,
      token: "example-should-not-flow-through",
      display_name: "",
      last_tested_at_ms: undefined,
      last_tested: 1234,
      tools: [{ name: "search_web", description: "搜索" }, "extra_tool", { name: "" }],
    };
    const request: HttpRequester = async <T>() => rawWithUnexpectedSecret as T;
    const cp = createHttpControlPlane({ request });
    return cp.mcpUpstreams.get("up_internal_001").then((row) => {
      expect(row.display_name).toBe("dsh-web-search");
      expect(row.last_tested_at_ms).toBe(1234);
      expect(row.tools).toEqual([
        { name: "search_web", description: "搜索" },
        { name: "extra_tool", description: "" },
      ]);
      expect(JSON.stringify(row)).not.toContain("example-should-not-flow-through");
      expect(normalizeUpstreamTestResult({ ok: true, tools: [{ name: "a" }] })).toMatchObject({
        ok: true,
        tool_count: 1,
        tools: [{ name: "a", description: "" }],
      });
    });
  });
});

it("uses the public MCP configuration API without pretending tools are rewritten", async () => {
  const calls: HttpRequest[] = [];
  const request: HttpRequester = async <T>(req: HttpRequest): Promise<T> => {
    calls.push(req);
    if (req.method === "GET") return { items: [] } as T;
    if (req.method === "DELETE") return undefined as T;
    return {
      id: "pub_1",
      name: "search-tools",
      display_name: "搜索工具",
      description: "",
      enabled: true,
      version: 1,
      endpoint_path: "/mcp/search-tools",
      tools: [
        {
          upstream_id: "up1",
          upstream_name: "exa",
          tool_name: "web_search_exa",
          exposed_name: "web_search_exa",
        },
      ],
    } as T;
  };
  const cp = createHttpControlPlane({ request });
  const tools = [{ upstream_id: "up1", tool_name: "web_search_exa" }];
  await cp.mcpUpstreams.listPublics();
  await cp.mcpUpstreams.createPublic({
    name: "search-tools",
    display_name: "搜索工具",
    description: "",
    enabled: true,
    tools,
  });
  await cp.mcpUpstreams.updatePublic("pub/1", {
    name: "search-tools",
    display_name: "搜索工具",
    description: "",
    enabled: false,
    tools,
    version: 1,
  });
  await cp.mcpUpstreams.removePublic("pub/1", 2);
  expect(calls).toMatchObject([
    { method: "GET", path: "/api/v1/mcp/publics" },
    { method: "POST", path: "/api/v1/mcp/publics" },
    { method: "PATCH", path: "/api/v1/mcp/publics/pub%2F1" },
    { method: "DELETE", path: "/api/v1/mcp/publics/pub%2F1?version=2" },
  ]);
});
