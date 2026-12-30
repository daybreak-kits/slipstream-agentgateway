import type { SemanticTone } from "@/lib/semantic-tone";
import { ApiError } from "@/lib/control-plane/errors";
import type {
  McpUpstream,
  McpUpstreamAudienceMode,
  McpUpstreamAuthInput,
  McpUpstreamAuthType,
  McpUpstreamCreateInput,
  McpUpstreamRoleOption,
  McpUpstreamTool,
  McpUpstreamTransport,
  McpUpstreamUpdateInput,
} from "@/lib/control-plane/operations/mcp-upstreams";

/** URL path name: starts with a lowercase letter, then lowercase letters, digits or hyphens. */
export const MCP_SERVICE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,47}$/;
export const MCP_SERVICE_NAME_HINT =
  "以小写字母或数字开头，仅用小写字母、数字和连字符，长度 2–48。";
export const MCP_RESERVED_SERVICE_NAMES = [
  "services",
  "upstreams",
  "health",
  "healthz",
  "admin",
  "new",
] as const;
export const MCP_STDIO_COMMANDS = ["python", "python3"] as const;
export const MCP_STUDIO_PREINSTALLED_NOTE =
  "只运行网关隔离环境中预装的组件，不执行任意 shell 命令，也不会自动安装软件包。";

export interface UpstreamArgRow {
  id: number;
  value: string;
}

export interface UpstreamEnvRow {
  id: number;
  key: string;
  value: string;
  /** Stored on the server; its original value is never returned. */
  configured: boolean;
  /** Save should explicitly remove this stored variable. */
  cleared: boolean;
}

export interface McpUpstreamFormValues {
  service_name: string;
  display_name: string;
  description: string;
  transport: McpUpstreamTransport;
  url: string;
  auth_type: McpUpstreamAuthType;
  token: string;
  header_name: string;
  header_value: string;
  clear_token: boolean;
  command: string;
  args: UpstreamArgRow[];
  env: UpstreamEnvRow[];
  audience_mode: McpUpstreamAudienceMode;
  audience_roles: string[];
}

export type UpstreamField =
  | "service_name"
  | "display_name"
  | "description"
  | "url"
  | "auth_type"
  | "token"
  | "header_name"
  | "header_value"
  | "command"
  | "args"
  | "env"
  | "audience_roles";

export type UpstreamFieldErrors = Partial<Record<UpstreamField, string>>;

export function initialUpstreamFormValues(record?: McpUpstream | null): McpUpstreamFormValues {
  if (!record) {
    return {
      service_name: "",
      display_name: "",
      description: "",
      transport: "http",
      url: "",
      auth_type: "none",
      token: "",
      header_name: "",
      header_value: "",
      clear_token: false,
      command: "python",
      args: [],
      env: [],
      audience_mode: "all_active_users",
      audience_roles: [],
    };
  }
  return {
    service_name: record.service_name,
    display_name: record.display_name,
    description: record.description,
    transport: record.transport,
    url: record.url,
    auth_type: record.auth_type,
    token: "",
    header_name: record.header_name,
    header_value: "",
    clear_token: false,
    command: record.command || "python",
    args: record.args.map((value, index) => ({ id: index + 1, value })),
    env: record.env_names.map((key, index) => ({
      id: index + 1,
      key,
      value: "",
      configured: true,
      cleared: false,
    })),
    audience_mode: record.audience_mode,
    audience_roles: [...record.audience_roles],
  };
}

export function sameStoredHeader(
  record: McpUpstream | null | undefined,
  headerName: string,
): boolean {
  return Boolean(
    record &&
    record.configured_secret &&
    record.auth_type === "header" &&
    record.header_name.trim().toLowerCase() === headerName.trim().toLowerCase(),
  );
}

export function hasStoredBearer(record: McpUpstream | null | undefined): boolean {
  return Boolean(record && record.configured_secret && record.auth_type === "bearer");
}

/** True only for the credential slot currently being edited, so the UI can say "已配置". */
export function storedCredentialApplies(
  record: McpUpstream | null | undefined,
  values: McpUpstreamFormValues,
): boolean {
  if (!record || !record.configured_secret) return false;
  if (values.auth_type === "bearer") return hasStoredBearer(record);
  if (values.auth_type === "header") return sameStoredHeader(record, values.header_name);
  return false;
}

export function formValuesEqual(
  left: McpUpstreamFormValues,
  right: McpUpstreamFormValues,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return false;
  const nums = parts.map(Number);
  if (nums.some((part) => part > 255)) return false;
  const [a, b] = nums;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b !== undefined && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/** Client-side preflight for the public HTTPS requirement; the server remains authoritative. */
export function validateUpstreamUrl(raw: string): string | undefined {
  const text = raw.trim();
  if (text === "") return "请填写上游 MCP URL。";
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return "请输入完整 URL，例如 https://mcp.example.com/mcp。";
  }
  if (parsed.protocol !== "https:") return "上游 MCP URL 必须使用 https://。";
  if (parsed.username !== "" || parsed.password !== "") {
    return "请不要把账号或令牌写在 URL 里，认证信息请使用下方的认证方式。";
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "") return "请输入上游 MCP 的主机名。";
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "::1" ||
    (host.includes(":") &&
      (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:"))) ||
    isPrivateIpv4(host)
  ) {
    return "上游 MCP URL 必须指向公网地址，不能使用本机或内网地址。";
  }
  return undefined;
}

const HEADER_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const FORBIDDEN_HEADER_NAMES = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "upgrade",
]);
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_ENV_NAMES = new Set([
  "PATH",
  "PYTHONPATH",
  "PYTHONHOME",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "HOME",
  "LANG",
  "PYTHONUNBUFFERED",
]);

export function validateUpstreamForm(
  values: McpUpstreamFormValues,
  mode: "create" | "edit",
  record?: McpUpstream | null,
): UpstreamFieldErrors {
  const errors: UpstreamFieldErrors = {};
  if (mode === "create") {
    const name = values.service_name.trim();
    if (name === "") errors.service_name = "请填写服务名称（URL 路径）。";
    else if (!MCP_SERVICE_NAME_PATTERN.test(name)) {
      errors.service_name = "格式不正确：" + MCP_SERVICE_NAME_HINT;
    } else if ((MCP_RESERVED_SERVICE_NAMES as readonly string[]).includes(name)) {
      errors.service_name = "这个名称为系统保留，请换一个服务名称。";
    }
  }
  if (values.display_name.trim().length > 128) errors.display_name = "显示名不能超过 128 个字符。";
  if (values.description.trim().length > 1024) errors.description = "说明不能超过 1024 个字符。";

  if (values.transport === "http") {
    const urlError = validateUpstreamUrl(values.url);
    if (urlError) errors.url = urlError;
    if (values.auth_type === "bearer") {
      const stored = hasStoredBearer(record);
      const clearing = stored && values.clear_token;
      if (!clearing && !stored && values.token.trim() === "") {
        errors.token = "请填写 Bearer 令牌，或把认证方式改为“无认证”。";
      } else if (!clearing && /\s/.test(values.token)) {
        errors.token = "Bearer 令牌不能包含空格或换行。";
      } else if (values.token.length > 8192) {
        errors.token = "Bearer 令牌不能超过 8192 个字符。";
      } else if (!clearing && stored && values.token.trim() === "" && mode === "create") {
        errors.token = "请填写令牌。";
      }
    } else if (values.auth_type === "header") {
      const headerName = values.header_name.trim();
      if (headerName === "") errors.header_name = "请填写请求头名称，例如 X-API-Key。";
      else if (!HEADER_NAME_PATTERN.test(headerName)) {
        errors.header_name = "请求头名称须以字母开头，只包含字母、数字和连字符，最多 64 个字符。";
      } else if (FORBIDDEN_HEADER_NAMES.has(headerName.toLowerCase())) {
        errors.header_name = "这是协议保留的请求头，不能用于自定义认证。";
      }
      const stored = sameStoredHeader(record, headerName);
      const clearing = stored && values.clear_token;
      if (!clearing && !stored && values.header_value.trim() === "") {
        errors.header_value = "请填写请求头值，或把认证方式改为“无认证”。";
      } else if (
        values.header_value !== "" &&
        (/[\r\n]/.test(values.header_value) || values.header_value.length > 8192)
      ) {
        errors.header_value = "请求头值不能包含换行，且不能超过 8192 个字符。";
      }
    }
  } else {
    if (!(MCP_STDIO_COMMANDS as readonly string[]).includes(values.command)) {
      errors.command = "请选择允许的启动命令。";
    }
    const envSeen = new Set<string>();
    const activeEnvRows = values.env.filter(
      (row) =>
        !(row.configured && row.cleared) &&
        !(!row.configured && row.key.trim() === "" && row.value === ""),
    );
    if (activeEnvRows.length > 32) {
      errors.env = "环境变量最多 32 个。";
    }
    for (const row of values.env) {
      if (!row.configured && row.key.trim() === "" && row.value === "") continue;
      const key = row.key.trim();
      if (key === "") {
        errors.env = "请填写新增环境变量的名称。";
        continue;
      }
      if (key.length > 64 || !ENV_NAME_PATTERN.test(key)) {
        errors.env = "环境变量名必须以字母或下划线开头，只包含字母、数字和下划线。";
      } else if (RESERVED_ENV_NAMES.has(key)) {
        errors.env = "环境变量 " + key + " 是运行器保留变量，不能设置。";
      } else if (envSeen.has(key)) {
        errors.env = "环境变量名不能重复：" + key;
      }
      if (!row.configured && row.value === "") {
        errors.env = "请为新增的环境变量 " + key + " 填写非空的值。";
      } else if (row.value.length > 4096) {
        errors.env = "环境变量值不能超过 4096 个字符。";
      }
      envSeen.add(key);
    }
  }

  if (values.audience_mode === "restricted_roles" && values.audience_roles.length === 0) {
    errors.audience_roles = "请至少选择一个角色，或改为默认开放。";
  }
  return errors;
}

function trimValue(value: string): string {
  return value.trim();
}

function buildAuthInput(values: McpUpstreamFormValues): McpUpstreamAuthInput {
  if (values.auth_type === "bearer") {
    const auth: McpUpstreamAuthInput = { type: "bearer" };
    if (values.token !== "") auth.token = values.token;
    return auth;
  }
  if (values.auth_type === "header") {
    const auth: McpUpstreamAuthInput = {
      type: "header",
      header_name: trimValue(values.header_name),
    };
    if (values.header_value !== "") auth.header_value = values.header_value;
    return auth;
  }
  return { type: "none" };
}

function activeRoleKeys(values: McpUpstreamFormValues): string[] {
  if (values.audience_mode !== "restricted_roles") return [];
  return Array.from(new Set(values.audience_roles)).sort();
}

function nonEmptyArgs(values: McpUpstreamFormValues): string[] {
  return values.args.map((row) => row.value).filter((value) => value !== "");
}

export function buildUpstreamCreateInput(values: McpUpstreamFormValues): McpUpstreamCreateInput {
  const serviceName = trimValue(values.service_name);
  const input: McpUpstreamCreateInput = {
    service_name: serviceName,
    display_name: trimValue(values.display_name) || serviceName,
    description: trimValue(values.description),
    transport: values.transport,
    audience_mode: values.audience_mode,
    audience_roles: activeRoleKeys(values),
  };
  if (values.transport === "http") {
    input.url = trimValue(values.url);
    input.auth = buildAuthInput(values);
    return input;
  }
  input.command = values.command;
  input.args = nonEmptyArgs(values);
  // Null prototype keeps legitimate names such as __proto__ as own data keys.
  const env: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const row of values.env) {
    const key = trimValue(row.key);
    if (key !== "") env[key] = row.value;
  }
  input.env = env;
  return input;
}

/**
 * PATCH payload: stored credentials stay unless a non-empty replacement is typed
 * or the explicit clear flag/list is set. Unchanged env values are never echoed.
 */
export function buildUpstreamUpdateInput(
  values: McpUpstreamFormValues,
  record: McpUpstream,
): McpUpstreamUpdateInput {
  const input: McpUpstreamUpdateInput = {
    version: record.version,
    display_name: trimValue(values.display_name) || record.service_name,
    description: trimValue(values.description),
    audience_mode: values.audience_mode,
    audience_roles: activeRoleKeys(values),
  };
  if (values.transport === "http") {
    input.url = trimValue(values.url);
    input.auth = buildAuthInput(values);
    if (record.configured_secret && (values.clear_token || values.auth_type === "none")) {
      input.clear_token = true;
    }
    return input;
  }
  input.command = values.command;
  input.args = nonEmptyArgs(values);
  const env: Record<string, string> = Object.create(null) as Record<string, string>;
  const clearEnv: string[] = [];
  const retained = new Set<string>();
  for (const row of values.env) {
    const key = trimValue(row.key);
    if (key === "") continue;
    if (row.configured) {
      if (row.cleared) {
        clearEnv.push(key);
      } else {
        retained.add(key);
        if (row.value !== "") env[key] = row.value;
      }
    } else {
      env[key] = row.value;
    }
  }
  for (const storedKey of record.env_names) {
    if (!retained.has(storedKey) && !clearEnv.includes(storedKey)) clearEnv.push(storedKey);
  }
  input.env = env;
  if (clearEnv.length > 0) input.clear_env = clearEnv;
  return input;
}

export interface UpstreamStatusView {
  tone: SemanticTone;
  label: string;
  detail: string;
  isError: boolean;
}

/** Card-level status stays honest: only backend enabled=true is shown as enabled. */
export function upstreamStatus(record: McpUpstream): UpstreamStatusView {
  if (!record.enabled) {
    return {
      tone: "neutral",
      label: "已停用",
      detail: record.last_error.trim(),
      isError: false,
    };
  }
  const error = record.last_error.trim();
  if (error !== "") {
    return { tone: "danger", label: "已启用但异常", detail: error, isError: true };
  }
  return { tone: "success", label: "已启用", detail: "", isError: false };
}

export function endpointForService(serviceName: string): string {
  return "/v1/mcp/" + serviceName;
}

/** Full URL when the platform origin is known, otherwise the stable MCP-relative path. */
export function upstreamEndpoint(record: McpUpstream, baseUrl = ""): string {
  const path = record.endpoint_path || endpointForService(record.service_name);
  const base = baseUrl.trim().replace(/\/+$/, "");
  return base === "" ? path : base + path;
}

export function audienceSummaryText(
  mode: McpUpstreamAudienceMode,
  roleKeys: readonly string[],
  roles: readonly McpUpstreamRoleOption[] = [],
): string {
  if (mode === "all_active_users") return "默认开放：所有具备 mcp:use 的活跃用户";
  if (roleKeys.length === 0) return "仅限指定角色：尚未选择角色（无人可用）";
  const names = new Map(roles.map((role) => [role.key, role.name]));
  return "仅限指定角色：" + roleKeys.map((key) => names.get(key) ?? key).join("、");
}

export function toolNames(tools: readonly McpUpstreamTool[]): string[] {
  return tools.map((tool) => tool.name);
}

/** Backend validation keys → control ids. Accepts details.field_errors or details.errors. */
export function upstreamFieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  const mapped: Record<string, string> = {};
  const structured = error.details.field_errors;
  if (structured !== null && typeof structured === "object" && !Array.isArray(structured)) {
    for (const [key, value] of Object.entries(structured)) {
      if (typeof value === "string" && value !== "") mapped[key] = value;
    }
  }
  for (const line of error.errorLines()) {
    const index = line.indexOf(":");
    const separator = index >= 0 ? index : line.indexOf("：");
    if (separator <= 0) continue;
    const field = line.slice(0, separator).trim();
    const reason = line.slice(separator + 1).trim();
    if (field !== "" && reason !== "" && mapped[field] === undefined) mapped[field] = reason;
  }
  return mapped;
}
