import type {
  GuardrailConfig as GuardrailConfigRequest,
  GuardrailConfigOut,
  McpConfig,
  McpServerIn,
  PolicyConfig as PolicyConfigRequest,
  PolicyConfigOut,
} from "@/generated/contract";

import { clone } from "./memory-adapter";
import {
  DEFAULT_GUARDRAIL_CONFIG,
  DEFAULT_POLICY_CONFIG,
  guardrailPayload,
  mcpPayload,
  policyPayload,
  setGuardrailConfig,
  setMcpConfig,
  setPolicyConfig,
} from "./memory/fixtures";
import type { GovernanceOperations, McpServerConfig } from "./operations/governance";

/**
 * 请求侧的 config 允许省略整组（PolicyConfig/GuardrailConfig 全字段可选），
 * 而内存夹具存的是响应侧完整文档（PolicyConfigOut/GuardrailConfigOut 必填）。
 * 保存时按组用当前文档补齐——省略即沿用现值，显式 null 才是清空。
 */
function fullPolicyConfig(next: PolicyConfigRequest, current: PolicyConfigOut): PolicyConfigOut {
  return {
    cors: next.cors === undefined ? current.cors : next.cors,
    api_key: next.api_key === undefined ? current.api_key : next.api_key,
    local_rate_limit:
      next.local_rate_limit === undefined ? current.local_rate_limit : next.local_rate_limit,
    timeout: next.timeout === undefined ? current.timeout : next.timeout,
    transformations:
      next.transformations === undefined ? current.transformations : next.transformations,
    retry: next.retry === undefined ? current.retry : next.retry,
    health: next.health === undefined ? current.health : next.health,
  };
}

function fullGuardrailConfig(
  next: GuardrailConfigRequest,
  current: GuardrailConfigOut,
): GuardrailConfigOut {
  return {
    streaming: next.streaming ?? current.streaming,
    request: next.request ?? current.request,
    response: next.response ?? current.response,
  };
}

/** GET /mcp-servers 返回的是 McpServerOut（九个字段全带）；PUT 请求体是 McpServerIn（可省）。 */
function fullMcpServer(server: McpServerIn): McpServerConfig {
  return {
    name: server.name,
    transport: server.transport ?? "stdio",
    host: server.host ?? "",
    url: server.url ?? "",
    port: server.port ?? null,
    path: server.path ?? "",
    cmd: server.cmd ?? "",
    args: server.args ?? [],
    env: server.env ?? {},
  };
}

/** 内存网关策略域：三份文档读写内存 fixtures；文档级校验恒通过（页面级成对校验在前端）。 */
export function createMemoryGovernance(): GovernanceOperations {
  return {
    policies: async () => policyPayload(),
    savePolicies: async (config) => {
      setPolicyConfig(fullPolicyConfig(config, policyPayload().config));
      return policyPayload();
    },
    resetPolicies: async () => {
      setPolicyConfig(clone(DEFAULT_POLICY_CONFIG));
      return policyPayload();
    },
    guardrails: async () => guardrailPayload(),
    saveGuardrails: async (config) => {
      setGuardrailConfig(fullGuardrailConfig(config, guardrailPayload().config));
      return guardrailPayload();
    },
    resetGuardrails: async () => {
      setGuardrailConfig(clone(DEFAULT_GUARDRAIL_CONFIG));
      return guardrailPayload();
    },
    mcpServers: async () => mcpPayload(),
    saveMcpServers: async (config: McpConfig) => {
      const servers = config.servers ?? [];
      const names = servers.map((server) => server.name);
      if (new Set(names).size !== names.length) throw new Error("MCP 服务器名称重复");
      setMcpConfig({
        servers: servers.map(fullMcpServer),
        port: config.port ?? null,
      });
      return mcpPayload();
    },
    validatePolicies: async () => ({ ok: true, errors: [], warnings: [] }),
    validateGuardrails: async () => ({ ok: true, errors: [], warnings: [] }),
    validateMcp: async () => ({ ok: true, errors: [], warnings: [] }),
  };
}
