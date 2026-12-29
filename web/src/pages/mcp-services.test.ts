import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  McpApprovedSourceOut,
  McpAudienceOptionsOut,
  McpServiceDraftOut,
  McpSourceCatalogOut,
} from "@/generated/contract";
import type { PermissionApi } from "@/lib/permissions";

const permissions = vi.hoisted(() => ({ api: null as unknown as PermissionApi }));
vi.mock("@/lib/permissions", () => ({ usePermissions: () => permissions.api }));

import { visibleNavSections } from "@/components/layout/nav-items";
import { controlPlane } from "@/lib/control-plane";
import { ROUTES } from "@/routes";
import { McpServicesPage } from "./mcp-services";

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

const DOC_SOURCE: McpApprovedSourceOut = {
  source_id: "official-docs",
  version: "1.2.0",
  kind: "managed_package",
  publisher: "Slipstream 官方",
  digest: "sha256:" + "a".repeat(64),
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
      key: "access_token",
      label: "访问令牌",
      description: "只读访问令牌",
      required: true,
      format: "token",
      min_length: 16,
      max_length: 128,
    },
  ],
};

const UNAVAILABLE_SOURCE: McpApprovedSourceOut = {
  ...DOC_SOURCE,
  source_id: "partner-search",
  version: "2026.12.1",
  kind: "managed_https",
  publisher: "Partner Search",
  digest: "sha256:" + "b".repeat(64),
  protection_level: "managed_remote",
  availability: "unavailable",
  unavailable_reason: "执行节点尚未同步该版本",
  secret_slots: [
    {
      key: "api_key",
      label: "检索 API 密钥",
      description: "",
      required: true,
      format: "token",
      min_length: 16,
      max_length: 256,
    },
  ],
};

const FAKE_CATALOG: McpSourceCatalogOut = {
  runtime: {
    capability_enabled: true,
    available: true,
    runtime_id: "fake-mcp-runtime",
    simulated: true,
    reason: "当前使用假运行时：仅用于测试与本地模拟，不会启动本机程序或连接真实 MCP 服务。",
    observed_at_ms: 1_767_000_000_000,
  },
  sources: [DOC_SOURCE, UNAVAILABLE_SOURCE],
  total: 2,
};

const DRAFT: McpServiceDraftOut = {
  id: "mcp_abc",
  name: "文档检索",
  description: "搜索团队知识库",
  source_id: "official-docs",
  source_version: "1.2.0",
  source_kind: "managed_package",
  source_publisher: "Slipstream 官方",
  source_digest: DOC_SOURCE.digest,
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
    observed_at_ms: 1_767_000_000_000,
    reason: "尚未为该服务准备目标实例。",
  },
  audience_mode: "all_active_users",
  audience_roles: [],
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

const UNSET_CATALOG: McpSourceCatalogOut = {
  runtime: {
    capability_enabled: false,
    available: false,
    runtime_id: "unconfigured",
    simulated: false,
    reason: "受控运行时尚未配置：MCP 能力未启用，不会启动本机程序或使用本地模拟运行时。",
    observed_at_ms: 1_767_000_000_000,
  },
  sources: [],
  total: 0,
};

const AUDIENCE_OPTIONS: McpAudienceOptionsOut = {
  roles: [
    { key: "admin", name: "管理用户", builtin: true, has_use_permission: true },
    { key: "reseller", name: "分销商", builtin: true, has_use_permission: true },
    { key: "customer", name: "客户", builtin: true, has_use_permission: true },
    { key: "custom_support", name: "支持值班", builtin: false, has_use_permission: true },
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

function renderPage(
  granted: string[],
  options: {
    catalog?: McpSourceCatalogOut | null;
    drafts?: McpServiceDraftOut[] | null;
    audienceOptions?: McpAudienceOptionsOut | null;
  } = {},
): string {
  permissions.api = api(granted);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (options.catalog !== null) {
    client.setQueryData(["mcp", "sources"], options.catalog ?? FAKE_CATALOG);
  }
  if (options.drafts !== null) {
    const drafts = options.drafts ?? [DRAFT];
    client.setQueryData(["mcp", "services"], { items: drafts, total: drafts.length });
  }
  if (options.audienceOptions !== null) {
    client.setQueryData(["mcp", "audience-options"], options.audienceOptions ?? AUDIENCE_OPTIONS);
  }
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(MemoryRouter, { initialEntries: ["/mcp-services"] }, createElement(McpServicesPage)),
    ),
  );
}

const ADMIN = [
  "mcp:manage",
  "mcp:use",
  "policies:read",
  "policies:write",
  "config:read",
  "audits:read",
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ticket 03/04：MCP 服务管理页（真实 SSR 组件）", () => {
  it("新增独立路由仅由 mcp:manage 进入与显示，旧 /mcp 仍不存在", () => {
    const route = ROUTES.find((item) => item.path === "/mcp-services");
    expect(route).toBeDefined();
    expect(route?.permission).toBe("mcp:manage");
    expect(route?.title).toBe("MCP 服务");
    expect(ROUTES.map((item) => item.path)).not.toContain("/mcp");
    const labelsFor = (granted: string[]) =>
      visibleNavSections((permission) => granted.includes(permission)).flatMap((section) =>
        section.items.map((item) => item.label),
      );
    expect(labelsFor(ADMIN)).toContain("MCP 服务");
    expect(labelsFor(["mcp:manage"])).toContain("MCP 服务");
    expect(labelsFor(["mcp:use", "policies:read", "policies:write", "config:write"])).not.toContain(
      "MCP 服务",
    );
    expect(labelsFor(["public_models:read", "logs:read", "mcp:use"])).not.toContain("MCP 服务");
  });

  it("假运行时下展示已批准来源与已有停用草稿；缺必需绑定时启用按钮禁用并说明原因", () => {
    const html = renderPage(ADMIN);
    expect(html).toContain("MCP 服务");
    expect(html).toContain("受控运行时");
    expect(html).toContain("本地模拟");
    expect(html).toContain("当前使用假运行时");
    expect(html).toContain("已批准来源");
    expect(html).toContain("受管包");
    expect(html).toContain("受管 HTTPS");
    expect(html).toContain("Slipstream 官方");
    expect(html).toContain("Partner Search");
    expect(html).toContain("1.2.0");
    expect(html).toContain("2026.12.1");
    expect(html).toContain(DOC_SOURCE.digest);
    expect(html).toContain("知识库集合");
    expect(html).toContain("访问令牌");
    expect(html).toContain("执行节点尚未同步该版本");
    expect(html).toContain("文档检索");
    expect(html).toContain("搜索团队知识库");
    expect(html).toContain("已停用");
    expect(html).toContain("编辑草稿");
    expect(html).toContain("登记服务草稿");
    expect(html).toContain("生命周期与运行时观察");
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>启用服务<\/button>/);
    expect(html).toContain("缺少必需秘密绑定");
    expect(html).toContain("删除服务");
    expect(html).toContain('data-effective-state="disabled"');
    expect(html).toContain('data-usable="false"');
    expect(html).not.toContain("立即启用");
    expect(html).not.toContain("已启用 · 就绪");
    expect(html).not.toContain(">可用<");
    // Write-only binding controls plus lifecycle actions, still without consumption/call controls.
    expect(html).toContain("秘密绑定");
    expect(html).toContain("凭据只写不读");
    expect(html).toContain("未设置");
    expect(html).toContain("设置绑定");
    expect(html).toContain('type="password"');
    expect(html).not.toContain("调用服务");
    expect(html).not.toContain("调用工具");
  });

  it("已绑定草稿显示已设置、完整不可逆版本标识与替换/撤销入口；绑定齐全时可显式启用，但不显示任何秘密原值或调用入口", () => {
    const versionId = "v1_" + "ab".repeat(32);
    const bound: McpServiceDraftOut = {
      ...DRAFT,
      secret_bindings: [
        {
          slot_key: "access_token",
          binding_version: 2,
          version_id: versionId,
          updated_at_ms: 1_767_000_000_000,
        },
      ],
    };
    const html = renderPage(ADMIN, { drafts: [bound] });
    expect(html).toContain("文档检索");
    expect(html).toContain("已设置");
    expect(html).toContain("v2");
    expect(html).toContain(versionId);
    expect(html).toContain("替换绑定");
    expect(html).toContain("撤销绑定");
    expect(html).toContain("访问令牌");
    expect(html).toMatch(/<input[^>]*data-mcp-secret-input="access_token"[^>]*value=""/);
    expect(html).toContain("已停用");
    expect(html).toMatch(/<button(?![^>]*\sdisabled="")[^>]*>启用服务<\/button>/);
    expect(html).not.toContain("缺少必需秘密绑定");
    expect(html).not.toContain("立即启用");
    expect(html).not.toContain("调用服务");
    expect(html).not.toContain("synthetic-write-only-canary");
  });

  it("登记成功后的新草稿在真实管理页显示为已停用，缺必需绑定不能启用也不进入可用目录", () => {
    const saved = { ...DRAFT, id: "mcp_new", name: "新建成功草稿" };
    const html = renderPage(ADMIN, { drafts: [saved] });
    expect(html).toContain("新建成功草稿");
    expect(html).toContain("已停用");
    expect(html).toContain("登记服务草稿");
    expect(html).not.toContain("可启用");
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>启用服务<\/button>/);
    expect(html).toContain("缺少必需秘密绑定");
    expect(html).toContain('data-usable="false"');
  });

  it("真实运行时未配置时显示明确原因、来源为空、登记禁用，不显示可启用或可用", () => {
    const unavailableDraft: McpServiceDraftOut = {
      ...DRAFT,
      source_kind: null,
      source_publisher: "",
      source_digest: "",
      source_protection_level: "",
      source_state: "unavailable",
      source_state_reason: UNSET_CATALOG.runtime.reason,
    };
    const html = renderPage(ADMIN, { catalog: UNSET_CATALOG, drafts: [unavailableDraft] });
    expect(html).toContain("受控运行时尚未配置");
    expect(html).toContain("MCP 能力未启用");
    expect(html).toContain("不会启动本机程序");
    expect(html).toContain("能力未启用");
    expect(html).toContain("暂无已批准来源");
    expect(html).toContain("受控运行时未启用，暂时不能登记来源草稿");
    expect(html).toContain("文档检索");
    expect(html).toContain("已停用");
    expect(html).toContain("来源不可用");
    expect(html).not.toContain("可启用");
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>启用服务<\/button>/);
    expect(html).toContain("不能启用：受控运行时尚未配置");
    expect(html).toContain('data-effective-state="disabled"');
    expect(html).toContain('data-usable="false"');
    expect(html).not.toContain("立即启用");
    expect(html).not.toContain(">可用<");
  });

  it("已启用且就绪的草稿展示真实就绪徽章、完整工具/指纹与停用入口，编辑和秘密绑定被锁定且不泄露原值", () => {
    const fingerprint = "sha256:" + "cd".repeat(32);
    const ready: McpServiceDraftOut = {
      ...DRAFT,
      desired_state: "enabled",
      effective_state: "enabled_ready",
      usable: true,
      runtime_config_revision: 2,
      version: 2,
      secret_bindings: [
        {
          slot_key: "access_token",
          binding_version: 1,
          version_id: "v1_" + "ef".repeat(32),
          updated_at_ms: 1_767_000_000_000,
        },
      ],
      observation: {
        phase: "ready",
        instance_id: "fake-instance:mcp_abc",
        config_revision: 2,
        fresh: true,
        ready: true,
        tools: [
          {
            name: "search_docs",
            description: "检索知识库 <script>alert(1)</script>",
            input_schema: '{"type":"object"}',
          },
        ],
        definition_fingerprint: fingerprint,
        observed_at_ms: 1_767_000_000_000,
        reason: "",
      },
    };
    const html = renderPage(ADMIN, { drafts: [ready] });
    expect(html).toContain("已启用 · 就绪");
    expect(html).toContain('data-effective-state="enabled_ready"');
    expect(html).toContain('data-usable="true"');
    expect(html).toContain(fingerprint);
    expect(html).toContain("search_docs");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("停用服务");
    expect(html).toMatch(/<button[^>]*\sdisabled=""[^>]*>编辑草稿<\/button>/);
    expect(html).toContain("服务已启用，请先停用并等待运行时确认清理后再编辑草稿。");
    expect(html).toContain("服务已启用，请先停用并等待运行时确认清理后再修改秘密绑定。");
    expect(html).toMatch(/<input(?=[^>]*data-mcp-secret-input="access_token")(?=[^>]*\sdisabled="")[^>]*>/);
    expect(html).not.toContain("启用服务");
    expect(html).not.toContain("删除服务");
    expect(html).not.toContain("调用服务");
    expect(html).not.toContain("普通用户可用");
    expect(html).not.toContain("synthetic-write-only-canary");
  });

  it("仅 mcp:use、policies:read/write 等非管理权限直接渲染页面也看不到来源/草稿且不请求管理接口", () => {
    const sourcesSpy = vi.spyOn(controlPlane.mcp, "sourceCatalog");
    const draftsSpy = vi.spyOn(controlPlane.mcp, "listDrafts");
    const audienceSpy = vi.spyOn(controlPlane.mcp, "audienceOptions");
    const html = renderPage(["mcp:use", "policies:read", "policies:write", "config:write"], {
      catalog: FAKE_CATALOG,
      drafts: [DRAFT],
    });
    expect(html).not.toContain("已批准来源");
    expect(html).not.toContain("文档检索");
    expect(html).not.toContain("Slipstream 官方");
    expect(html).not.toContain("2026.12.1");
    expect(html).toContain("没有访问权限");
    expect(html).not.toContain("秘密绑定");
    expect(html).not.toContain("生命周期与运行时观察");
    expect(html).not.toContain("受众与开放范围");
    expect(html).not.toContain("保存受众");
    expect(html).not.toContain("data-mcp-audience-panel");
    expect(html).not.toContain("启用服务");
    expect(html).not.toContain("删除服务");
    expect(html).not.toContain('type="password"');
    expect(sourcesSpy).not.toHaveBeenCalled();
    expect(draftsSpy).not.toHaveBeenCalled();
    expect(audienceSpy).not.toHaveBeenCalled();
  });

  it("管理员页显示受众编辑：初始默认口径明确所有活跃登录账号含内置客户、分销商、管理员", () => {
    const html = renderPage(ADMIN);
    expect(html).toContain("受众与开放范围");
    expect(html).toContain("当前实际受众（已保存）");
    expect(html).toContain("默认开放 · 所有活跃登录账号");
    expect(html).toContain("明确包含内置客户、分销商和管理员");
    expect(html).toContain("保存受众");
    expect(html).toContain("恢复默认（清空受限清单）");
    expect(html).toContain('data-audience-mode="all_active_users"');
    expect(html).not.toContain("受限清单为空：保存后无人获准");
    expect(html).not.toContain("没有访问权限");
  });

  it("管理员页真实 SSR：受限混合清单显示实际受众名称与勾选，空受限清单醒目标明无人获准", () => {
    const restricted: McpServiceDraftOut = {
      ...DRAFT,
      audience_mode: "restricted",
      audience_roles: ["customer"],
      audience_users: ["user_customer_a"],
      audience_diagnostics: {
        unknown_roles: [],
        roles_without_use_permission: [],
        missing_users: [],
        inactive_users: [],
        users_without_use_permission: [],
      },
    };
    const html = renderPage(ADMIN, { drafts: [restricted] });
    expect(html).toContain('data-audience-mode="restricted"');
    expect(html).toContain('data-audience-restricted-editor=""');
    expect(html).toContain("受限 · 角色 1 个、用户 1 个（并集）");
    expect(html).toContain("客户（customer）");
    expect(html).toContain("王客户（customer-a）");
    expect(html).toContain('data-audience-role="customer"');
    expect(html).toContain('data-audience-user="user_customer_a"');
    expect(html).toContain("按角色和按用户取并集");
    expect(html).not.toContain("受限清单为空：当前没有人获准");

    const empty: McpServiceDraftOut = {
      ...restricted,
      audience_roles: [],
      audience_users: [],
    };
    const emptyHtml = renderPage(ADMIN, { drafts: [empty] });
    expect(emptyHtml).toContain("受限清单为空：当前没有人获准");
    expect(emptyHtml).toContain("受限清单为空：保存后无人获准");
    expect(emptyHtml).toContain("空清单不会解释为全部开放");
    expect(emptyHtml).toContain("包括管理员在内的所有最终用户都会被拒绝");
    expect(emptyHtml).toContain("受限 · 空清单（无人获准）");
  });
});
