/**
 * Admin-configured MCP upstream registry (native HTTP MCP and local stdio).
 * Wire shapes follow /api/v1/mcp/upstreams; secrets are write-only and never
 * appear in a response projection.
 */
import type { OperationOptions } from "../types";

export type McpUpstreamTransport = "http" | "stdio";
export type McpUpstreamAuthType = "none" | "bearer" | "header";
export type McpUpstreamAudienceMode = "all_active_users" | "restricted_roles";

export interface McpUpstreamTool {
  name: string;
  description: string;
}

/** Safe server projection of one configured upstream. */
export interface McpUpstream {
  id: string;
  service_name: string;
  display_name: string;
  description: string;
  transport: McpUpstreamTransport;
  enabled: boolean;
  endpoint_path: string;
  version: number;
  audience_mode: McpUpstreamAudienceMode;
  audience_roles: string[];
  /** True when a bearer token or custom header value is stored. Never the value itself. */
  configured_secret: boolean;
  /** Names of stored stdio environment variables; values are never returned. */
  env_names: string[];
  auth_type: McpUpstreamAuthType;
  header_name: string;
  url: string;
  command: string;
  args: string[];
  tools: McpUpstreamTool[];
  last_tested_at_ms: number;
  last_error: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface McpUpstreamList {
  items: McpUpstream[];
}

export interface McpUpstreamRoleOption {
  key: string;
  name: string;
}

export interface McpUpstreamOptions {
  roles: McpUpstreamRoleOption[];
}

export interface McpUpstreamTestResult {
  ok: boolean;
  server_name: string;
  protocol_version: string;
  tool_count: number;
  tools: McpUpstreamTool[];
  latency_ms: number;
}

/** Write-only HTTP authentication payload. Omitted secret fields keep the stored value. */
export interface McpUpstreamAuthInput {
  type: McpUpstreamAuthType;
  token?: string;
  header_name?: string;
  header_value?: string;
}

export interface McpUpstreamCreateInput {
  service_name: string;
  display_name: string;
  description: string;
  transport: McpUpstreamTransport;
  url?: string;
  auth?: McpUpstreamAuthInput;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  audience_mode: McpUpstreamAudienceMode;
  audience_roles: string[];
}

export interface McpUpstreamUpdateInput {
  version: number;
  enabled?: boolean;
  display_name?: string;
  description?: string;
  url?: string;
  auth?: McpUpstreamAuthInput;
  command?: string;
  args?: string[];
  /** New or replacement environment values only; existing stored values are omitted. */
  env?: Record<string, string>;
  /** Explicitly remove these stored environment variables. */
  clear_env?: string[];
  /** Explicitly remove the stored bearer token or custom-header value. */
  clear_token?: boolean;
  audience_mode?: McpUpstreamAudienceMode;
  audience_roles?: string[];
}

/** One original upstream tool exposed by a public MCP. */
export interface McpPublicTool {
  upstream_id: string;
  upstream_name: string;
  tool_name: string;
  /** Final name AG exposes; prefixed when the endpoint has multiple upstreams. */
  exposed_name: string;
}

export interface McpPublic {
  id: string;
  name: string;
  display_name: string;
  description: string;
  enabled: boolean;
  version: number;
  endpoint_path: string;
  tools: McpPublicTool[];
}

export interface McpPublicList {
  items: McpPublic[];
}

export interface McpPublicToolInput {
  upstream_id: string;
  tool_name: string;
}
export interface McpPublicInput {
  name?: string;
  display_name: string;
  description: string;
  enabled: boolean;
  tools: McpPublicToolInput[];
}

export interface McpUpstreamOperations {
  /** GET /api/v1/mcp/upstreams */
  list(options?: OperationOptions): Promise<McpUpstreamList>;
  /** GET /api/v1/mcp/upstreams/options */
  options(options?: OperationOptions): Promise<McpUpstreamOptions>;
  /** GET /api/v1/mcp/upstreams/{id} */
  get(id: string, options?: OperationOptions): Promise<McpUpstream>;
  /** POST /api/v1/mcp/upstreams */
  create(input: McpUpstreamCreateInput): Promise<McpUpstream>;
  /** PATCH /api/v1/mcp/upstreams/{id} */
  update(id: string, input: McpUpstreamUpdateInput): Promise<McpUpstream>;
  /** POST /api/v1/mcp/upstreams/{id}/test */
  test(id: string): Promise<McpUpstreamTestResult>;
  /** DELETE /api/v1/mcp/upstreams/{id}?version=N */
  remove(id: string, version: number): Promise<void>;
  /** GET /api/v1/mcp/publics */
  listPublics(options?: OperationOptions): Promise<McpPublicList>;
  /** POST /api/v1/mcp/publics */
  createPublic(input: McpPublicInput): Promise<McpPublic>;
  /** PATCH /api/v1/mcp/publics/{id} */
  updatePublic(id: string, input: McpPublicInput & { version: number }): Promise<McpPublic>;
  /** DELETE /api/v1/mcp/publics/{id}?version=N */
  removePublic(id: string, version: number): Promise<void>;
}

function recordOf(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

function textOf(raw: Record<string, unknown>, key: string): string {
  const value = raw[key];
  return typeof value === "string" ? value : "";
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeTools(raw: unknown): McpUpstreamTool[] {
  if (!Array.isArray(raw)) return [];
  const tools: McpUpstreamTool[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      if (item !== "") tools.push({ name: item, description: "" });
      continue;
    }
    const entry = recordOf(item);
    const name = textOf(entry, "name");
    if (name !== "") tools.push({ name, description: textOf(entry, "description") });
  }
  return tools;
}

/** Boundary normalizer for the safe upstream projection returned by the API. */
export function normalizeUpstream(raw: unknown): McpUpstream {
  const row = recordOf(raw);
  const transport: McpUpstreamTransport = row.transport === "stdio" ? "stdio" : "http";
  const authType: McpUpstreamAuthType =
    row.auth_type === "bearer" || row.auth_type === "header" ? row.auth_type : "none";
  const audienceMode: McpUpstreamAudienceMode =
    row.audience_mode === "restricted_roles" ? "restricted_roles" : "all_active_users";
  const serviceName = textOf(row, "service_name");
  const endpointPath = textOf(row, "endpoint_path");
  return {
    id: textOf(row, "id"),
    service_name: serviceName,
    display_name: textOf(row, "display_name") || serviceName,
    description: textOf(row, "description"),
    transport,
    enabled: row.enabled === true,
    endpoint_path: endpointPath,
    version: numberOr(row.version, 1),
    audience_mode: audienceMode,
    audience_roles: Array.isArray(row.audience_roles)
      ? Array.from(
          new Set(row.audience_roles.filter((key): key is string => typeof key === "string")),
        )
      : [],
    configured_secret: row.configured_secret === true,
    env_names: Array.isArray(row.env_names)
      ? Array.from(new Set(row.env_names.filter((key): key is string => typeof key === "string")))
      : [],
    auth_type: authType,
    header_name: textOf(row, "header_name"),
    url: textOf(row, "url"),
    command: textOf(row, "command"),
    args: Array.isArray(row.args)
      ? row.args.filter((arg): arg is string => typeof arg === "string")
      : [],
    tools: normalizeTools(row.tools),
    last_tested_at_ms: numberOr(row.last_tested_at_ms, numberOr(row.last_tested, 0)),
    last_error: textOf(row, "last_error"),
    created_at_ms: numberOr(row.created_at_ms, 0),
    updated_at_ms: numberOr(row.updated_at_ms, 0),
  };
}

export function normalizeUpstreamList(raw: unknown): McpUpstreamList {
  const items = Array.isArray(raw) ? raw : recordOf(raw).items;
  return {
    items: Array.isArray(items) ? items.map(normalizeUpstream).filter((row) => row.id !== "") : [],
  };
}

export function normalizeUpstreamOptions(raw: unknown): McpUpstreamOptions {
  const entries = recordOf(raw).roles;
  const roles: McpUpstreamRoleOption[] = [];
  if (!Array.isArray(entries)) return { roles };
  for (const item of entries) {
    const entry = recordOf(item);
    const key = textOf(entry, "key");
    if (key === "") continue;
    roles.push({ key, name: textOf(entry, "name") || textOf(entry, "label") || key });
  }
  return { roles };
}

export function normalizeUpstreamTestResult(raw: unknown): McpUpstreamTestResult {
  const row = recordOf(raw);
  const tools = normalizeTools(row.tools);
  const count = numberOr(row.tool_count, tools.length);
  return {
    ok: row.ok === true,
    server_name: textOf(row, "server_name"),
    protocol_version: textOf(row, "protocol_version"),
    tool_count: count,
    tools,
    latency_ms: numberOr(row.latency_ms, 0),
  };
}
