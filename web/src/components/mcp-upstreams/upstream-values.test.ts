import { describe, expect, it } from "vitest";

import type { McpUpstream } from "@/lib/control-plane/operations/mcp-upstreams";

import {
  buildUpstreamCreateInput,
  buildUpstreamUpdateInput,
  endpointForService,
  hasStoredBearer,
  initialUpstreamFormValues,
  sameStoredHeader,
  upstreamEndpoint,
  upstreamStatus,
  validateUpstreamForm,
  validateUpstreamUrl,
  type McpUpstreamFormValues,
} from "./upstream-values";

function record(overrides: Partial<McpUpstream> = {}): McpUpstream {
  return {
    id: "internal-id-001",
    service_name: "dsh-web-search",
    display_name: "DSH 网页搜索",
    description: "网页与资料搜索",
    transport: "http",
    enabled: false,
    endpoint_path: "/v1/mcp/dsh-web-search",
    version: 7,
    audience_mode: "all_active_users",
    audience_roles: [],
    configured_secret: false,
    env_names: [],
    auth_type: "none",
    header_name: "",
    url: "https://mcp.example.com/mcp",
    command: "",
    args: [],
    tools: [],
    last_tested_at_ms: 0,
    last_error: "",
    created_at_ms: 1,
    updated_at_ms: 1,
    ...overrides,
  };
}

function httpValues(overrides: Partial<McpUpstreamFormValues> = {}): McpUpstreamFormValues {
  return {
    ...initialUpstreamFormValues(),
    service_name: "dsh-web-search",
    url: "https://mcp.example.com/mcp",
    ...overrides,
  };
}

describe("MCP upstream form values", () => {
  it("uses the exact service-name URL pattern and defaults display name to the slug", () => {
    for (const bad of [
      "",
      "a",
      "A-search",
      "-search",
      "search_x",
      "services",
      "new",
      "a".repeat(49),
    ]) {
      const values = httpValues({ service_name: bad });
      expect(validateUpstreamForm(values, "create").service_name, bad).toBeDefined();
    }
    const values = httpValues({ service_name: "dsh-web-search" });
    expect(validateUpstreamForm(values, "create")).toEqual({});
    const numeric = httpValues({ service_name: "9rt-search" });
    expect(validateUpstreamForm(numeric, "create")).toEqual({});
    expect(buildUpstreamCreateInput(values)).toMatchObject({
      service_name: "dsh-web-search",
      display_name: "dsh-web-search",
      transport: "http",
      url: "https://mcp.example.com/mcp",
      auth: { type: "none" },
    });
    expect(endpointForService("dsh-web-search")).toBe("/v1/mcp/dsh-web-search");
  });

  it("accepts only public HTTPS upstream URLs, without credentials in the URL", () => {
    expect(validateUpstreamUrl("https://mcp.example.com/mcp")).toBeUndefined();
    expect(validateUpstreamUrl("https://fcbarcelona.example/mcp")).toBeUndefined();
    for (const bad of [
      "",
      "not-a-url",
      "http://mcp.example.com/mcp",
      "https://user:pass@mcp.example.com/mcp",
      "https://localhost/mcp",
      "https://127.0.0.1/mcp",
      "https://10.0.0.8/mcp",
      "https://172.16.1.2/mcp",
      "https://192.168.1.3/mcp",
      "https://[::1]/mcp",
      "https://[fd00::1]/mcp",
    ]) {
      expect(validateUpstreamUrl(bad), bad).toBeDefined();
    }
  });

  it("validates bearer/header requirements and preserves an existing secret when blank", () => {
    const bearer = httpValues({ auth_type: "bearer" });
    expect(validateUpstreamForm(bearer, "create").token).toBeDefined();
    const withToken = { ...bearer, token: "example-write-only-value" };
    expect(validateUpstreamForm(withToken, "create").token).toBeUndefined();
    expect(buildUpstreamCreateInput(withToken).auth).toEqual({
      type: "bearer",
      token: "example-write-only-value",
    });

    const stored = record({ auth_type: "bearer", configured_secret: true });
    expect(hasStoredBearer(stored)).toBe(true);
    const editValues = {
      ...initialUpstreamFormValues(stored),
      token: "",
    };
    expect(editValues.token).toBe("");
    expect(validateUpstreamForm(editValues, "edit", stored).token).toBeUndefined();
    expect(buildUpstreamUpdateInput(editValues, stored)).toMatchObject({
      version: 7,
      auth: { type: "bearer" },
    });
    expect(buildUpstreamUpdateInput(editValues, stored)).not.toHaveProperty("clear_token");
    expect(buildUpstreamUpdateInput({ ...editValues, clear_token: true }, stored)).toMatchObject({
      auth: { type: "bearer" },
      clear_token: true,
    });
    expect(
      buildUpstreamUpdateInput({ ...editValues, token: "example-new-value" }, stored).auth,
    ).toEqual({ type: "bearer", token: "example-new-value" });

    const headerStored = record({
      auth_type: "header",
      header_name: "X-API-Key",
      configured_secret: true,
    });
    const headerValues = initialUpstreamFormValues(headerStored);
    expect(sameStoredHeader(headerStored, "x-api-key")).toBe(true);
    expect(validateUpstreamForm(headerValues, "edit", headerStored).header_value).toBeUndefined();
    expect(buildUpstreamUpdateInput(headerValues, headerStored).auth).toEqual({
      type: "header",
      header_name: "X-API-Key",
    });
    const renamed = { ...headerValues, header_name: "X-Other-Key" };
    expect(validateUpstreamForm(renamed, "edit", headerStored).header_value).toBeDefined();
    const replaced = { ...renamed, header_value: "example-new-header" };
    expect(buildUpstreamUpdateInput(replaced, headerStored).auth).toEqual({
      type: "header",
      header_name: "X-Other-Key",
      header_value: "example-new-header",
    });
  });

  it("keeps stdio args ordered, drops blank rows, and never echoes unchanged env values", () => {
    const stored = record({
      transport: "stdio",
      url: "",
      auth_type: "none",
      command: "python",
      args: ["-m", "mcp_9rt_search"],
      env_names: ["SEARCH_KEY", "REGION"],
      configured_secret: false,
    });
    const initial = initialUpstreamFormValues(stored);
    expect(initial.env.map((row) => [row.key, row.value, row.configured])).toEqual([
      ["SEARCH_KEY", "", true],
      ["REGION", "", true],
    ]);
    expect(validateUpstreamForm(initial, "edit", stored)).toEqual({});
    const untouched = buildUpstreamUpdateInput(
      {
        ...initial,
        args: [
          { id: 4, value: "-m" },
          { id: 5, value: "mcp_9rt_search" },
          { id: 6, value: "" },
        ],
      },
      stored,
    );
    expect(untouched).toMatchObject({
      version: 7,
      command: "python",
      args: ["-m", "mcp_9rt_search"],
      env: {},
    });
    expect(untouched).not.toHaveProperty("clear_env");

    const changed = {
      ...initial,
      env: [
        { ...initial.env[0]!, value: "example-replacement" },
        { ...initial.env[1]!, cleared: true },
        { id: 99, key: "EXTRA_FLAG", value: "1", configured: false, cleared: false },
      ],
    };
    expect(buildUpstreamUpdateInput(changed, stored)).toMatchObject({
      env: { SEARCH_KEY: "example-replacement", EXTRA_FLAG: "1" },
      clear_env: ["REGION"],
    });

    const removed = { ...initial, env: [initial.env[0]!] };
    const payload = buildUpstreamUpdateInput(removed, stored);
    expect(payload.env).toEqual({});
    expect(payload.clear_env).toEqual(["REGION"]);
  });

  it("builds stdio create payload with stable arg order and rejects duplicate/invalid env names", () => {
    const base = httpValues({ transport: "stdio", url: "", auth_type: "none" });
    const values: McpUpstreamFormValues = {
      ...base,
      args: [
        { id: 1, value: "-c" },
        { id: 2, value: "from minimax_mcp.server import main; main()" },
        { id: 3, value: "" },
      ],
      env: [
        { id: 4, key: "SEARCH_KEY", value: "example-value", configured: false, cleared: false },
      ],
    };
    expect(validateUpstreamForm(values, "create")).toEqual({});
    expect(buildUpstreamCreateInput(values)).toMatchObject({
      transport: "stdio",
      command: "python",
      args: ["-c", "from minimax_mcp.server import main; main()"],
      env: { SEARCH_KEY: "example-value" },
    });
    const duplicates: McpUpstreamFormValues = {
      ...values,
      env: [
        { id: 1, key: "A", value: "1", configured: false, cleared: false },
        { id: 2, key: "A", value: "2", configured: false, cleared: false },
        { id: 3, key: "9BAD", value: "x", configured: false, cleared: false },
      ],
    };
    expect(validateUpstreamForm(duplicates, "create").env).toBeDefined();
    const blankValue: McpUpstreamFormValues = {
      ...values,
      env: [{ id: 1, key: "SEARCH_KEY", value: "", configured: false, cleared: false }],
    };
    expect(validateUpstreamForm(blankValue, "create").env).toBeDefined();
    const reserved: McpUpstreamFormValues = {
      ...values,
      env: [{ id: 1, key: "PATH", value: "example", configured: false, cleared: false }],
    };
    expect(validateUpstreamForm(reserved, "create").env).toBeDefined();
  });

  it("serializes the valid env name __proto__ as an own data property", () => {
    const base = httpValues({ transport: "stdio", url: "", auth_type: "none" });
    const values: McpUpstreamFormValues = {
      ...base,
      env: [{ id: 1, key: "__proto__", value: "plain-value", configured: false, cleared: false }],
    };
    expect(validateUpstreamForm(values, "create").env).toBeUndefined();
    const input = buildUpstreamCreateInput(values);
    expect(Object.getOwnPropertyDescriptor(input.env, "__proto__")?.value).toBe("plain-value");
    expect(JSON.stringify(input.env)).toContain('"__proto__":"plain-value"');
  });

  it("clears restricted role lists for default access and requires a role when restricted", () => {
    const values = httpValues({
      audience_mode: "restricted_roles",
      audience_roles: ["support", "ops", "support"],
    });
    expect(validateUpstreamForm(values, "create")).toEqual({});
    expect(buildUpstreamCreateInput(values)).toMatchObject({
      audience_mode: "restricted_roles",
      audience_roles: ["ops", "support"],
    });
    expect(
      validateUpstreamForm({ ...values, audience_roles: [] }, "create").audience_roles,
    ).toBeDefined();
    expect(
      buildUpstreamCreateInput({ ...values, audience_mode: "all_active_users" }).audience_roles,
    ).toEqual([]);
  });

  it("derives honest status and full endpoint only from enabled and platform origin", () => {
    expect(upstreamStatus(record()).label).toBe("已停用");
    expect(upstreamStatus(record({ enabled: true })).tone).toBe("success");
    expect(upstreamStatus(record({ enabled: true, last_error: "认证失败" }))).toMatchObject({
      label: "已启用但异常",
      tone: "danger",
      isError: true,
    });
    const row = record({ endpoint_path: "/v1/mcp/dsh-web-search" });
    expect(upstreamEndpoint(row)).toBe("/v1/mcp/dsh-web-search");
    expect(upstreamEndpoint(row, "http://pre.example:3700/")).toBe(
      "http://pre.example:3700/v1/mcp/dsh-web-search",
    );
  });
});
