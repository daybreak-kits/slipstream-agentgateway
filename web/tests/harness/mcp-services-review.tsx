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
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import { ApiError } from "@/lib/control-plane/errors";
import { dirtyDescription, isDirty } from "@/lib/dirty-state";
import { McpServicesPage } from "@/pages/mcp-services";
import { RolesTab } from "@/pages/roles";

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

const SCENARIO = new URLSearchParams(window.location.search).get("scenario") ?? "";
const VERSION_ID = "v1_" + "ab".repeat(32);
const ROLE_FIXTURES = [
  {
    id: "role_admin",
    key: "admin",
    name: "管理员",
    description: "内置管理员",
    builtin: true,
    all_permissions: true,
    permissions: [],
    member_count: 1,
    created_at_ms: NOW,
    updated_at_ms: NOW,
    version: 1,
  },
  {
    id: "role_custom_ops",
    key: "custom_ops",
    name: "运营自定义角色",
    description: "既有说明",
    builtin: false,
    all_permissions: false,
    permissions: ["mcp:use"],
    member_count: 0,
    created_at_ms: NOW,
    updated_at_ms: NOW,
    version: 4,
  },
];
const PERMISSION_FIXTURES = [
  {
    group: "受管 MCP",
    permissions: [
      {
        key: "mcp:use",
        label: "使用受管 MCP 服务",
        description: "新角色默认授予",
        high_risk: false,
        default_for_new_role: true,
      },
      {
        key: "mcp:manage",
        label: "管理受管 MCP 服务",
        description: "管理来源与草稿",
        high_risk: false,
        default_for_new_role: false,
      },
    ],
  },
  {
    group: "角色与权限",
    permissions: [
      {
        key: "roles:read",
        label: "查看角色",
        description: "",
        high_risk: false,
        default_for_new_role: false,
      },
      {
        key: "roles:write",
        label: "管理角色",
        description: "等同超级管理员，可授予任意权限",
        high_risk: true,
        default_for_new_role: false,
      },
    ],
  },
];
function initialDrafts() {
  const drafts = structuredClone([BASE_DRAFT, OTHER_DRAFT]);
  if (SCENARIO === "audience-reseller") drafts[0].audience_roles = ["reseller"];
  if (SCENARIO === "audience-ghost") {
    drafts[0].audience_roles = ["ghost_role"];
    drafts[0].audience_users = ["ghost_user"];
  }
  if (SCENARIO === "secret-bound" || SCENARIO === "lifecycle-enabled") {
    drafts[0].secret_bindings = [
      {
        slot_key: "api_key",
        binding_version: 1,
        version_id: VERSION_ID,
        updated_at_ms: NOW,
      },
    ];
  }
  if (SCENARIO === "lifecycle-enabled") {
    drafts[0].desired_state = "enabled";
    drafts[0].effective_state = "enabled_not_ready";
  }
  if (SCENARIO === "lifecycle-recycle") {
    drafts[0].cleanup_state = "pending_recycle";
    drafts[0].cleanup_complete = false;
    drafts[0].effective_state = "disabled_pending_cleanup";
  }
  return drafts;
}
const WRITE_METHODS = new Set([
  "applySecretBindings",
  "updateAudience",
  "enableService",
  "disableService",
  "cleanupService",
  "deleteService",
  "createDraft",
  "updateDraft",
]);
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
  updateDraftFailureMode: "none",
  readGate: false,
  pendingReads: [] as Array<() => void>,
  releasePendingReads() {
    for (const release of this.pendingReads.splice(0)) release();
  },
  writeDelayMs: 0,
  failWrites: {},
  requests: [],
  drafts: initialDrafts(),
  audienceOptionsFailuresRemaining: SCENARIO === "audience-ghost" ? 1 : 0,
  roles: structuredClone(ROLE_FIXTURES),
  permissionGroups: structuredClone(PERMISSION_FIXTURES),
  rolesPermissionsFailuresRemaining: SCENARIO === "roles-permissions-fail" ? 1 : 0,
  roleRequests: [],
  async call(method, args) {
    this.counts[method] = (this.counts[method] || 0) + 1;
    // 回归专用：模拟传输层在编辑器已取消后仍返回的迟到读响应（故意不响应 abort）。
    if (this.readGate && (method === "sourceCatalog" || method === "listDrafts")) {
      await new Promise<void>((resolve) => this.pendingReads.push(resolve));
    }
    if (method === "sourceCatalog") {
      return {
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
      };
    }
    if (method === "listDrafts")
      return { items: structuredClone(this.drafts), total: this.drafts.length };
    if (method === "audienceOptions") {
      if (this.audienceOptionsFailuresRemaining > 0) {
        this.audienceOptionsFailuresRemaining -= 1;
        throw new ApiError(
          500,
          "INTERNAL_ERROR",
          "可选角色和用户加载失败（回归注入）",
          "req-options",
        );
      }
      return structuredClone(OPTIONS);
    }
    if (method === "getDraft") {
      const found = this.drafts.find((draft) => draft.id === args[0]);
      if (!found) throw new ApiError(404, "NOT_FOUND", "草稿不存在");
      return structuredClone(found);
    }
    if (WRITE_METHODS.has(method)) {
      this.requests.push({ method, args: structuredClone(args) });
      if (this.writeDelayMs > 0)
        await new Promise((resolve) => setTimeout(resolve, this.writeDelayMs));
      if (method === "applySecretBindings" && this.secretFailureMode === "timeout") {
        throw new ApiError(0, "timeout", "请求超时");
      }
      // 只注入传输层超时，不改服务端草稿：用于回归「结果不确定后刷新核对」的保留分支。
      if (method === "updateDraft" && this.updateDraftFailureMode === "timeout") {
        throw new ApiError(0, "timeout", "请求超时");
      }
      if ((this.failWrites[method] || 0) > 0) {
        this.failWrites[method] -= 1;
        throw new ApiError(500, "INTERNAL_ERROR", "模拟暂时失败，请重试。", "req-fail");
      }
      if (method === "createDraft") {
        const body = args[0];
        const created = {
          ...structuredClone(BASE_DRAFT),
          id: "mcp_created_" + this.drafts.length,
          name: body.name,
          description: body.description ?? "",
          source_id: body.source_id,
          source_version: body.source_version,
          params: structuredClone(body.params ?? {}),
          version: 1,
          secret_bindings: [],
          audience_mode: "all_active_users",
          audience_roles: [],
          audience_users: [],
        };
        this.drafts.push(created);
        return structuredClone(created);
      }
      const current = this.drafts.find((draft) => draft.id === args[0]);
      if (!current) throw new ApiError(404, "NOT_FOUND", "草稿不存在");
      const body = args[1];
      if (body.version !== current.version) {
        throw new ApiError(409, "CONFLICT", "服务已被其他管理员更新，这次没有生效。", "req-cas", {
          latest_version: current.version,
          entity: "MCP 服务草稿",
        });
      }
      if (method === "updateDraft") {
        if (body.name !== undefined && body.name !== null) current.name = body.name;
        if (body.description !== undefined && body.description !== null)
          current.description = body.description;
        current.version += 1;
        return structuredClone(current);
      }
      if (method === "updateAudience") {
        current.audience_mode = body.mode;
        current.audience_roles = structuredClone(body.role_keys);
        current.audience_users = structuredClone(body.user_ids);
        current.version += 1;
        return structuredClone(current);
      }
      if (method === "applySecretBindings") {
        const change = body.changes[0];
        const bindings = structuredClone(current.secret_bindings);
        const index = bindings.findIndex((binding) => binding.slot_key === change.slot_key);
        const existing = index >= 0 ? bindings[index] : null;
        const bindingConflict = () =>
          new ApiError(409, "CONFLICT", "秘密绑定版本已变化，这次没有生效。", "req-binding-cas", {
            latest_version: current.version,
            entity: "MCP 服务草稿",
          });
        if (change.action === "set") {
          if (existing) throw bindingConflict();
          bindings.push({
            slot_key: change.slot_key,
            binding_version: 1,
            version_id: VERSION_ID,
            updated_at_ms: Date.now(),
          });
        } else {
          if (!existing || existing.binding_version !== change.expected_binding_version)
            throw bindingConflict();
          if (change.action === "replace") {
            bindings[index] = {
              ...existing,
              binding_version: existing.binding_version + 1,
              updated_at_ms: Date.now(),
            };
          } else {
            bindings.splice(index, 1);
          }
        }
        current.secret_bindings = bindings;
        return structuredClone(current);
      }
      if (method === "enableService") {
        current.desired_state = "enabled";
        current.effective_state = "enabled_not_ready";
        return structuredClone(current);
      }
      if (method === "disableService") {
        current.desired_state = "disabled";
        current.cleanup_state = "pending_recycle";
        current.cleanup_complete = false;
        current.effective_state = "disabled_pending_cleanup";
        return structuredClone(current);
      }
      if (method === "cleanupService") {
        current.cleanup_state = "none";
        current.cleanup_complete = true;
        current.effective_state = "disabled";
        return structuredClone(current);
      }
      if (method === "deleteService") {
        const pending = {
          ...structuredClone(current),
          cleanup_state: "pending_delete",
          effective_state: "pending_delete",
          secret_bindings: [],
        };
        Object.assign(current, pending);
        return { id: current.id, deleted: false, service: structuredClone(current) };
      }
    }
    if (method === "permissions") {
      if (this.rolesPermissionsFailuresRemaining > 0) {
        this.rolesPermissionsFailuresRemaining -= 1;
        throw new ApiError(
          500,
          "INTERNAL_ERROR",
          "权限注册表加载失败（回归注入）",
          "req-permissions",
        );
      }
      return structuredClone(this.permissionGroups);
    }
    if (method === "list") return { items: structuredClone(this.roles), total: this.roles.length };
    if (method === "create" || method === "update" || method === "remove") {
      this.roleRequests.push({ method, args: structuredClone(args) });
      if (method === "create") {
        if (this.failWrites.createRole) {
          this.failWrites.createRole -= 1;
          throw new ApiError(500, "INTERNAL_ERROR", "模拟角色创建暂时失败", "req-role-fail");
        }
        const input = args[0];
        const created = {
          id: "role_created_" + this.roles.length,
          key: input.key || "custom_new",
          name: input.name,
          description: input.description ?? "",
          builtin: false,
          all_permissions: false,
          permissions:
            input.permissions === undefined ? ["mcp:use"] : structuredClone(input.permissions),
          member_count: 0,
          created_at_ms: Date.now(),
          updated_at_ms: Date.now(),
          version: 1,
        };
        this.roles.push(created);
        return structuredClone(created);
      }
      if (method === "update") {
        const found = this.roles.find((role) => role.id === args[0]);
        if (!found) throw new ApiError(404, "NOT_FOUND", "角色不存在");
        const input = args[1];
        if (input.name !== undefined && input.name !== null) found.name = input.name;
        if (input.description !== undefined && input.description !== null)
          found.description = input.description;
        if (input.permissions !== undefined && input.permissions !== null)
          found.permissions = structuredClone(input.permissions);
        found.version += 1;
        return structuredClone(found);
      }
      this.roles = this.roles.filter((role) => role.id !== args[0]);
      return undefined;
    }
    throw new Error("MCP review harness does not implement " + method);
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
const params = new URLSearchParams(window.location.search);
function RolesReview({ initialOpen }: { initialOpen: boolean }) {
  const [createOpen, setCreateOpen] = useState(initialOpen);
  return <RolesTab createOpen={createOpen} onCreateOpenChange={setCreateOpen} />;
}
createRoot(root).render(
  <QueryClientProvider client={client}>
    <BrowserRouter>
      {params.get("view") === "roles" ? (
        <RolesReview initialOpen={params.get("open") === "new"} />
      ) : (
        <McpServicesPage />
      )}
    </BrowserRouter>
  </QueryClientProvider>,
);
