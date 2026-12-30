/**
 * Real-browser fixture for web/tests/mcp_services_final_review.mjs.
 *
 * It mounts the actual McpServicesPage and all real MCP panels/providers. Only
 * network I/O and bootstrap permissions are replaced: the Vite plugin in the
 * runner resolves @/lib/control-plane and @/lib/permissions to the virtual
 * bridge objects below. No production module imports this harness.
 */
import "@/index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import { ApiError } from "@/lib/control-plane/errors";
import { dirtyDescription, isDirty } from "@/lib/dirty-state";
import { McpServicesPage } from "@/pages/mcp-services";

const NOW = Date.now();
const DIGEST = "sha256:" + "a".repeat(64);

const SOURCE = {
  source_id: "official-docs",
  version: "1.2.0",
  kind: "managed_package",
  publisher: "Slipstream 官方",
  digest: DIGEST,
  protection_level: "container",
  availability: "available",
  unavailable_reason: "",
  param_schema: [
    {
      key: "collection",
      label: "知识库集合",
      kind: "string",
      required: true,
      description: "要检索的集合名称",
      default: null,
      choices: [],
      min_length: 2,
      max_length: 64,
      minimum: null,
      maximum: null,
    },
    {
      key: "max_results",
      label: "最大结果数",
      kind: "integer",
      required: false,
      description: "",
      default: 5,
      choices: [],
      min_length: null,
      max_length: null,
      minimum: 1,
      maximum: 50,
    },
  ],
  secret_slots: [
    {
      key: "api_key",
      label: "检索 API 密钥",
      description: "只写不读的测试槽位",
      required: true,
      format: "token",
      min_length: 16,
      max_length: 256,
    },
  ],
};

const BASE_DRAFT = {
  id: "mcp_install",
  name: "Install Helper",
  description: "Maintains small handbook",
  source_id: "official-docs",
  source_version: "1.2.0",
  source_kind: "managed_package",
  source_publisher: "Slipstream 官方",
  source_digest: DIGEST,
  source_protection_level: "container",
  source_state: "available",
  source_state_reason: "",
  params: { collection: "handbook", max_results: 5 },
  desired_state: "disabled",
  cleanup_state: "none",
  cleanup_complete: true,
  effective_state: "disabled",
  usable: false,
  observation: {
    phase: "not_provisioned",
    instance_id: "",
    config_revision: null,
    fresh: true,
    ready: false,
    tools: [],
    definition_fingerprint: "",
    observed_at_ms: NOW,
    reason: "尚未为该服务准备目标实例。",
  },
  audience_mode: "restricted",
  audience_roles: ["customer"],
  audience_users: [],
  audience_diagnostics: {
    unknown_roles: [],
    roles_without_use_permission: [],
    missing_users: [],
    inactive_users: [],
    users_without_use_permission: [],
  },
  runtime_config_revision: 1,
  version: 1,
  created_by: "admin",
  updated_by: "admin",
  created_at_ms: 1_767_000_000_000,
  updated_at_ms: 1_767_000_000_000,
  secret_bindings: [],
};

const OTHER_DRAFT = {
  ...BASE_DRAFT,
  id: "mcp_zebra",
  name: "Zebra Helper",
  description: "Quiet notes",
  params: { collection: "zebra" },
  audience_mode: "all_active_users",
  audience_roles: [],
};

const OPTIONS = {
  roles: [
    { key: "admin", name: "管理用户", builtin: true, has_use_permission: true },
    { key: "reseller", name: "分销商", builtin: true, has_use_permission: true },
    { key: "customer", name: "客户", builtin: true, has_use_permission: true },
  ],
  users: [
    {
      id: "user_customer_a",
      name: "王客户",
      username: "customer-a",
      role: "customer",
      status: "active",
      has_use_permission: true,
    },
  ],
};

const apiState = {
  counts: {
    sourceCatalog: 0,
    listDrafts: 0,
    audienceOptions: 0,
    getDraft: 0,
    applySecretBindings: 0,
    updateAudience: 0,
  },
  runtimeStamp: NOW,
  runtimeCapability: true,
  runtimeAvailable: true,
  runtimeReason: "当前使用假运行时：仅用于测试与本地模拟，不会启动本机程序或连接真实 MCP 服务。",
  secretFailureMode: "none",
  call(method, args) {
    this.counts[method] = (this.counts[method] || 0) + 1;
    if (method === "sourceCatalog") {
      return Promise.resolve({
        runtime: {
          capability_enabled: this.runtimeCapability,
          available: this.runtimeAvailable,
          runtime_id: "fake-mcp-runtime",
          simulated: true,
          reason: this.runtimeReason,
          observed_at_ms: this.runtimeStamp,
        },
        sources: structuredClone([SOURCE]),
        total: 1,
      });
    }
    if (method === "listDrafts") {
      return Promise.resolve({
        items: structuredClone([BASE_DRAFT, OTHER_DRAFT]),
        total: 2,
      });
    }
    if (method === "audienceOptions") return Promise.resolve(structuredClone(OPTIONS));
    if (method === "getDraft") {
      const found = [BASE_DRAFT, OTHER_DRAFT].find((draft) => draft.id === args[0]);
      return found
        ? Promise.resolve(structuredClone(found))
        : Promise.reject(new ApiError(404, "NOT_FOUND", "草稿不存在"));
    }
    if (method === "applySecretBindings") {
      if (this.secretFailureMode === "timeout") {
        return Promise.reject(new ApiError(0, "timeout", "请求超时"));
      }
      return Promise.resolve(structuredClone(BASE_DRAFT));
    }
    if (method === "updateAudience") return Promise.resolve(structuredClone(BASE_DRAFT));
    return Promise.reject(new Error("MCP review harness does not implement " + method));
  },
};

Object.assign(window, {
  __mcpReviewApi: apiState,
  __mcpReviewDirty: () => isDirty(),
  __mcpReviewDirtyDescription: () => dirtyDescription(),
});

const client = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const root = document.getElementById("root");
if (!root) throw new Error("MCP review harness root is missing");
createRoot(root).render(
  <QueryClientProvider client={client}>
    <BrowserRouter>
      <McpServicesPage />
    </BrowserRouter>
  </QueryClientProvider>,
);
