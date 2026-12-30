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
import { ApiError } from "@/lib/control-plane/errors";
import { ROUTES } from "@/routes";
import { McpServicesPage } from "./mcp-services";

// Fresh at module load; observation-expiry tests pin fake timers to this instant.
const OBSERVED_AT = Date.now();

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
    observed_at_ms: OBSERVED_AT,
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
    observed_at_ms: OBSERVED_AT,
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
    observed_at_ms: OBSERVED_AT,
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

type PageErrorKey = "sources" | "drafts" | "audience";

interface PageRenderOptions {
  catalog?: McpSourceCatalogOut | null;
  drafts?: McpServiceDraftOut[] | null;
  audienceOptions?: McpAudienceOptionsOut | null;
  initialEntry?: string;
  /** Seed the named caches in a failed state: with data it is a refetch failure, without data an initial failure. */
  errorKeys?: PageErrorKey[];
}

const PAGE_QUERY_KEYS: Record<PageErrorKey, string[]> = {
  sources: ["mcp", "sources"],
  drafts: ["mcp", "services"],
  audience: ["mcp", "audience-options"],
};

function markQueryError(client: QueryClient, key: PageErrorKey, error: ApiError): void {
  const queryKey = PAGE_QUERY_KEYS[key];
  const existing = client.getQueryCache().find({ queryKey, exact: true });
  const query = existing ?? client.getQueryCache().build(client, { queryKey, retry: false });
  query.setState({
    ...query.state,
    status: "error",
    error,
    fetchStatus: "idle",
    fetchFailureCount: 1,
    fetchFailureReason: error,
    errorUpdateCount: query.state.errorUpdateCount + 1,
    errorUpdatedAt: Date.now(),
    isInvalidated: true,
  });
}

function createPageClient(options: PageRenderOptions = {}): QueryClient {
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
  for (const key of options.errorKeys ?? []) {
    markQueryError(client, key, new ApiError(500, "INTERNAL", key + " 刷新失败，请稍后重试"));
  }
  return client;
}

function renderPageWithClient(client: QueryClient, initialEntry = "/mcp-services"): string {
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        MemoryRouter,
        { initialEntries: [initialEntry] },
        createElement(McpServicesPage),
      ),
    ),
  );
}

function renderPage(granted: string[], options: PageRenderOptions = {}): string {
  permissions.api = api(granted);
  return renderPageWithClient(createPageClient(options), options.initialEntry);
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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ticket 03/04：MCP 服务管理页（真实 SSR 组件）", () => {
  it("新增独立路由仅由 mcp:manage 进入与显示，旧 /mcp 仍不存在", () => {
    const route = ROUTES.find((item) => item.path === "/mcp-services");
    expect(route).toBeDefined();
    expect(route?.permission).toBe("mcp:manage");
    expect(route?.title).toBe("MCP 服务");
    expect(route?.nav?.section).toBe("配置");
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
        observed_at_ms: OBSERVED_AT,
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
    expect(html).toMatch(
      /<input(?=[^>]*data-mcp-secret-input="access_token")(?=[^>]*\sdisabled="")[^>]*>/,
    );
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

const REVIEW_FINGERPRINT = "sha256:" + "cd".repeat(32);

function readyReviewDraft(
  observedAt = OBSERVED_AT,
  overrides: Partial<McpServiceDraftOut> = {},
): McpServiceDraftOut {
  return {
    ...DRAFT,
    id: "mcp_ready",
    name: "就绪文档检索",
    description: "搜索知识库就绪实例",
    desired_state: "enabled",
    effective_state: "enabled_ready",
    usable: true,
    runtime_config_revision: 2,
    version: 2,
    updated_at_ms: observedAt,
    secret_bindings: [
      {
        slot_key: "access_token",
        binding_version: 1,
        version_id: "v1_" + "ef".repeat(32),
        updated_at_ms: observedAt,
      },
    ],
    observation: {
      phase: "ready",
      instance_id: "fake-instance:mcp_ready",
      config_revision: 2,
      fresh: true,
      ready: true,
      tools: [
        {
          name: "search_docs",
          description: "检索已批准的文档集合。",
          input_schema: '{"type":"object"}',
        },
      ],
      definition_fingerprint: REVIEW_FINGERPRINT,
      observed_at_ms: observedAt,
      reason: "",
    },
    ...overrides,
  };
}

const PARTNER_DRAFT: McpServiceDraftOut = {
  ...DRAFT,
  id: "mcp_partner",
  name: "伙伴检索",
  description: "伙伴合作资料搜索",
  source_id: "partner-search",
  source_version: "2026.12.1",
  source_kind: "managed_https",
  source_publisher: "Partner Search",
  source_digest: UNAVAILABLE_SOURCE.digest,
  source_protection_level: "managed_remote",
  source_state: "unavailable",
  source_state_reason: "执行节点尚未同步该版本",
  params: { region: "cn" },
};

function filteredEntry(params: Record<string, string>): string {
  return "/mcp-services?" + new URLSearchParams(params).toString();
}

function draftArticleTag(html: string, id: string): string {
  const match = html.match(new RegExp('<article[^>]*data-mcp-draft-card="' + id + '"[^>]*>'));
  if (!match) throw new Error("missing draft card " + id);
  return match[0];
}

function expectDraftVisibility(html: string, id: string, visible: boolean): void {
  const tag = draftArticleTag(html, id);
  if (visible) expect(tag).not.toContain(" hidden=");
  else expect(tag).toContain(' hidden=""');
}

function registerButtonTags(html: string): string[] {
  return Array.from(
    html.matchAll(/<button[^>]*>(?:登记服务草稿|用此来源登记草稿)<\/button>/g),
    (m) => m[0],
  );
}

describe("final review F02/F03/F04/F05：管理页重取失败、观察到期、筛选与文案", () => {
  it("F02 已有成功缓存时来源/运行时/草稿 refetch 失败仍显示旧卡，明确可能过期并提供各区重试", () => {
    const html = renderPage(ADMIN, {
      drafts: [DRAFT, PARTNER_DRAFT],
      errorKeys: ["sources", "drafts", "audience"],
    });
    expect(html).toContain('data-mcp-stale-notice="runtime"');
    expect(html).toContain('data-mcp-stale-notice="sources"');
    expect(html).toContain('data-mcp-stale-notice="drafts"');
    expect(html).toContain("刷新失败，以下运行时与来源可能已过期");
    expect(html).toContain("来源列表刷新失败，以下内容可能已过期");
    expect(html).toContain("刷新失败，以下服务草稿可能已过期");
    expect(html).toContain("已保留上一次成功结果");
    expect(html).toContain("重试刷新来源目录");
    expect(html).toContain("重试刷新来源列表");
    expect(html).toContain("重试刷新草稿列表");
    // Old cards and the existing editable draft remain visible.
    expect(html).toContain("Slipstream 官方");
    expect(html).toContain("Partner Search");
    expect(html).toContain("检索 API 密钥");
    expect(html).toContain('data-mcp-lifecycle-panel="mcp_abc"');
    expect(html).toContain('data-mcp-audience-panel="mcp_partner"');
    expect(html).toContain("伙伴检索");
    // A stale refetch failure is not an initial empty error and must not disable registration when the cached observation is still fresh.
    expect(html).not.toContain('data-mcp-initial-error="sources"');
    expect(html).not.toContain('data-mcp-initial-error="drafts"');
    expect(html).toMatch(/<button(?![^>]*\sdisabled="")[^>]*>登记服务草稿<\/button>/);
  });

  it("F02 仅首次无 data 错误使用整块错误空态并保留重试，不假装已有卡片", async () => {
    permissions.api = api(ADMIN);
    // A known-failed first load that should not auto-retry on mount lets SSR
    // observe the same settled error result a mounted browser observer renders.
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    for (const key of ["sources", "drafts", "audience"] as const) {
      await client
        .fetchQuery({
          queryKey: PAGE_QUERY_KEYS[key],
          queryFn: () => Promise.reject(new ApiError(500, "INTERNAL", key + " 首次读取失败")),
          retry: false,
        })
        .catch(() => undefined);
    }
    const html = renderPageWithClient(client);
    expect(html).toContain('data-mcp-initial-error="sources"');
    expect(html).toContain('data-mcp-initial-error="sources-empty"');
    expect(html).toContain('data-mcp-initial-error="drafts"');
    expect(html).toContain("暂时无法读取受控运行时来源目录");
    expect(html).toContain("重新加载来源");
    expect(html).toContain("来源目录暂时不可读");
    expect(html).toContain("暂时无法读取服务草稿");
    expect(html).toContain("重新加载草稿");
    expect(html).not.toContain("Slipstream 官方");
    expect(html).not.toContain('data-mcp-lifecycle-panel="mcp_abc"');
    expect(html).not.toContain("还没有服务草稿");
    expect(html).not.toContain("还没有已批准来源");
    expect(html).toContain('disabled="" title="来源目录读取失败，暂时不能登记草稿"');
  });

  it("F3 真实 SSR 同 QueryClient：就绪帧可见成功色与工具，fake timers 推进超过 30 秒立即过期隐藏工具/指纹，新离线或更新报告保持 usable=false", () => {
    vi.useFakeTimers();
    vi.setSystemTime(OBSERVED_AT);
    permissions.api = api(ADMIN);
    const ready = readyReviewDraft(OBSERVED_AT);
    const client = createPageClient({ drafts: [ready] });

    const lifecycleSegment = (source: string) =>
      (source.split('data-mcp-lifecycle-panel="mcp_ready"')[1] ?? "").split("</section>")[0] ?? "";
    const freshHtml = renderPageWithClient(client);
    expect(freshHtml).toContain('data-effective-state="enabled_ready"');
    expect(freshHtml).toContain('data-usable="true"');
    expect(freshHtml).toContain("已启用 · 就绪");
    expect(lifecycleSegment(freshHtml)).toContain('data-tone="success"');
    expect(freshHtml).toContain('data-mcp-tool="search_docs"');
    expect(freshHtml).toContain(REVIEW_FINGERPRINT);
    expect(freshHtml).toContain("本地模拟（不执行程序）");

    vi.advanceTimersByTime(30_001);
    const expiredHtml = renderPageWithClient(client);
    expect(expiredHtml).toContain('data-effective-state="enabled_stale"');
    expect(expiredHtml).toContain('data-usable="false"');
    expect(expiredHtml).toContain("已启用 · 观察已过期");
    expect(expiredHtml).toContain("运行时观察已过期");
    expect(expiredHtml).not.toContain("已启用 · 就绪");
    expect(expiredHtml).not.toContain("本地模拟（不执行程序）");
    expect(lifecycleSegment(expiredHtml)).not.toContain('data-tone="success"');
    expect(expiredHtml).not.toContain("data-mcp-tool=");
    expect(expiredHtml).not.toContain(REVIEW_FINGERPRINT);
    expect(expiredHtml).toMatch(/<button[^>]*\sdisabled=""[^>]*>登记服务草稿<\/button>/);

    const observedAt = OBSERVED_AT + 31_000;
    client.setQueryData(["mcp", "sources"], {
      ...FAKE_CATALOG,
      runtime: { ...FAKE_CATALOG.runtime, observed_at_ms: observedAt },
    });
    const offlineDraft = readyReviewDraft(observedAt, {
      effective_state: "enabled_unavailable",
      usable: false,
      observation: {
        ...ready.observation,
        phase: "offline",
        fresh: true,
        ready: false,
        tools: [],
        definition_fingerprint: "",
        observed_at_ms: observedAt,
        reason: "运行时离线",
      },
    });
    client.setQueryData(["mcp", "services"], { items: [offlineDraft], total: 1 });
    const offlineHtml = renderPageWithClient(client);
    expect(offlineHtml).toContain('data-effective-state="enabled_unavailable"');
    expect(offlineHtml).toContain('data-usable="false"');
    expect(offlineHtml).toContain("已启用 · 暂不可用");
    expect(offlineHtml).not.toContain("已启用 · 就绪");
    expect(lifecycleSegment(offlineHtml)).not.toContain('data-tone="success"');
    expect(offlineHtml).not.toContain("data-mcp-tool=");
    expect(offlineHtml).not.toContain(REVIEW_FINGERPRINT);

    const updatingDraft = readyReviewDraft(observedAt, {
      effective_state: "enabled_updating",
      usable: false,
      observation: {
        ...ready.observation,
        phase: "updating",
        fresh: true,
        ready: false,
        tools: [],
        definition_fingerprint: "",
        observed_at_ms: observedAt,
        reason: "实例正在更新",
      },
    });
    client.setQueryData(["mcp", "services"], { items: [updatingDraft], total: 1 });
    const updatingHtml = renderPageWithClient(client);
    expect(updatingHtml).toContain('data-effective-state="enabled_updating"');
    expect(updatingHtml).toContain('data-usable="false"');
    expect(updatingHtml).toContain("已启用 · 正在更新");
    expect(updatingHtml).not.toContain("已启用 · 就绪");
    expect(lifecycleSegment(updatingHtml)).not.toContain('data-tone="success"');
    expect(updatingHtml).not.toContain("data-mcp-tool=");
    expect(updatingHtml).not.toContain(REVIEW_FINGERPRINT);
  });

  it("F3 目录轮询用集中式短轮询策略：窗口重取且间隔小于 30 秒观察 TTL", async () => {
    const { queryOptions } = await import("@/lib/query-options");
    const { MCP_OBSERVATION_TTL_MS } = await import("@/generated/contract");
    const policy = queryOptions.pollOnFocus("fast");
    expect(policy.refetchOnWindowFocus).toBe(true);
    expect(policy.refetchInterval).toBeLessThan(MCP_OBSERVATION_TTL_MS);
    expect(MCP_OBSERVATION_TTL_MS).toBe(30_000);
  });

  it("F05 来源文本与状态筛选作用于真实页面，保留可访问标签、匹配计数与其他来源", () => {
    const partnerOnly = renderPage(ADMIN, {
      drafts: null,
      initialEntry: filteredEntry({ source_q: "partner" }),
    });
    expect(partnerOnly).toContain('data-mcp-filters="sources"');
    expect(partnerOnly).toContain('for="mcp-source-filter-text"');
    expect(partnerOnly).toContain('for="mcp-source-filter-status"');
    expect(partnerOnly).toContain('aria-label="按来源状态筛选"');
    expect(partnerOnly).toContain("Partner Search");
    expect(partnerOnly).toContain("检索 API 密钥");
    expect(partnerOnly).toContain("显示 1 / 共 2 个来源");
    expect(partnerOnly).toContain("清除来源筛选");
    expect(partnerOnly).not.toContain("Slipstream 官方");
    expect(partnerOnly).not.toContain("sha256:" + "a".repeat(64));

    const unavailableOnly = renderPage(ADMIN, {
      drafts: null,
      initialEntry: filteredEntry({ source_status: "unavailable" }),
    });
    expect(unavailableOnly).toContain("Partner Search");
    expect(unavailableOnly).not.toContain("Slipstream 官方");
    expect(unavailableOnly).toContain("显示 1 / 共 2 个来源");

    const noMatch = renderPage(ADMIN, {
      drafts: null,
      initialEntry: filteredEntry({ source_q: "no-such-source" }),
    });
    expect(noMatch).toContain('data-mcp-empty="sources-no-match"');
    expect(noMatch).toContain("没有匹配的来源");
    expect(noMatch).toContain("当前来源筛选条件没有匹配项");
    expect(noMatch).toContain("已批准来源仍然存在");
    expect(noMatch).not.toContain("还没有已批准来源");
    expect(noMatch).not.toContain("暂无已批准来源");
    const emptyCatalog = renderPage(ADMIN, {
      drafts: null,
      catalog: { ...FAKE_CATALOG, sources: [], total: 0 },
    });
    expect(emptyCatalog).toContain("还没有已批准来源");
    expect(emptyCatalog).not.toContain('data-mcp-empty="sources-no-match"');
  });

  it("F05 服务文本/生命周期状态/来源引用筛选真实 SSR，空结果区分没有匹配项与尚无草稿且不改写 Query 数据", () => {
    permissions.api = api(ADMIN);
    const drafts = [readyReviewDraft(), DRAFT, PARTNER_DRAFT];
    const client = createPageClient({ drafts });
    const byText = renderPageWithClient(client, filteredEntry({ draft_q: "伙伴" }));
    expect(byText).toContain("伙伴检索");
    expect(byText).toContain("显示 1 / 共 3 个草稿");
    // Non-matching cards stay mounted with their inputs/locks and are hidden natively.
    expectDraftVisibility(byText, "mcp_partner", true);
    expectDraftVisibility(byText, "mcp_ready", false);
    expectDraftVisibility(byText, "mcp_abc", false);
    expect(byText).toContain(">就绪文档检索</h3>");
    expect(byText).toContain(">文档检索</h3>");
    // All cards keep every existing action panel; only visibility changes.
    expect(byText).toContain('data-mcp-lifecycle-panel="mcp_partner"');
    expect(byText).toContain('data-mcp-audience-panel="mcp_partner"');
    expect(byText).toContain('data-mcp-secret-panel="mcp_partner"');
    expect(byText).toContain('data-mcp-secret-panel="mcp_abc"');
    expect(byText).toContain('data-mcp-audience-panel="mcp_ready"');
    expect(byText).toContain('for="mcp-draft-filter-text"');
    expect(byText).toContain('for="mcp-draft-filter-status"');
    expect(byText).toContain('for="mcp-draft-filter-source"');
    expect(byText).toContain('aria-label="按服务生命周期状态筛选"');
    expect(byText).toContain('aria-label="按草稿来源引用筛选"');

    const byStatus = renderPageWithClient(client, filteredEntry({ draft_status: "enabled_ready" }));
    expect(byStatus).toContain(">就绪文档检索</h3>");
    expect(byStatus).toContain('data-mcp-tool="search_docs"');
    expectDraftVisibility(byStatus, "mcp_ready", true);
    expectDraftVisibility(byStatus, "mcp_partner", false);
    expectDraftVisibility(byStatus, "mcp_abc", false);
    expect(byStatus).toContain("显示 1 / 共 3 个草稿");

    const bySource = renderPageWithClient(
      client,
      filteredEntry({ draft_source: "partner-search@2026.12.1" }),
    );
    expect(bySource).toContain(">伙伴检索</h3>");
    expectDraftVisibility(bySource, "mcp_partner", true);
    expectDraftVisibility(bySource, "mcp_ready", false);
    expectDraftVisibility(bySource, "mcp_abc", false);
    expect(bySource).toContain("显示 1 / 共 3 个草稿");

    const noMatch = renderPageWithClient(
      client,
      filteredEntry({ draft_q: "伙伴", draft_status: "enabled_ready" }),
    );
    expect(noMatch).toContain('data-mcp-empty="drafts-no-match"');
    expect(noMatch).toContain("没有匹配的服务草稿");
    expect(noMatch).toContain("当前文本、状态或来源筛选没有匹配项");
    expect(noMatch).toContain("已有服务草稿并未被删除");
    expect(noMatch).toContain("显示 0 / 共 3 个草稿");
    expect(noMatch).toContain('data-mcp-filters="drafts"');
    // Even a zero-match result keeps every stateful card mounted but hidden.
    expect(noMatch).toContain('data-mcp-lifecycle-panel="mcp_ready"');
    expect(noMatch).toContain('data-mcp-audience-panel="mcp_abc"');
    expect(noMatch).toContain('data-mcp-secret-panel="mcp_abc"');
    for (const id of ["mcp_ready", "mcp_abc", "mcp_partner"]) {
      expectDraftVisibility(noMatch, id, false);
    }
    expect(noMatch).not.toContain("还没有服务草稿");
    // Presentation filters never delete or replace the successful query cache.
    expect(
      client
        .getQueryData<{ items: McpServiceDraftOut[]; total: number }>(["mcp", "services"])
        ?.items.map((item) => item.id),
    ).toEqual(["mcp_ready", "mcp_abc", "mcp_partner"]);

    const empty = renderPage(ADMIN, { drafts: [] });
    expect(empty).toContain("还没有服务草稿");
    expect(empty).not.toContain('data-mcp-empty="drafts-no-match"');
    expect(empty).not.toContain('data-mcp-filters="drafts"');
  });

  it("F-B 所有新登记入口共用新鲜运行时证据：就绪启用，TTL 到期或离线/未启用同禁且有可见原因，恢复后一致", () => {
    vi.useFakeTimers();
    vi.setSystemTime(OBSERVED_AT);
    try {
      permissions.api = api(ADMIN);
      const client = createPageClient({ drafts: [DRAFT] });
      const ready = renderPageWithClient(client);
      const readyButtons = registerButtonTags(ready);
      // Two responsive PageHeader action nodes plus two real approved-source cards.
      expect(readyButtons).toHaveLength(4);
      for (const tag of readyButtons) expect(tag).not.toContain(' disabled=""');
      expect(ready).not.toContain("data-mcp-register-reason=");

      vi.advanceTimersByTime(30_001);
      const expired = renderPageWithClient(client);
      const expiredButtons = registerButtonTags(expired);
      expect(expiredButtons).toHaveLength(4);
      for (const tag of expiredButtons) {
        expect(tag).toContain(' disabled=""');
        expect(tag).toContain('title="运行时观察已过期，请重新加载来源目录后再登记新草稿"');
      }
      expect(expired).toContain('data-mcp-register-reason="page"');
      expect(expired.match(/data-mcp-register-reason="source"/g)).toHaveLength(2);

      client.setQueryData(["mcp", "sources"], {
        ...FAKE_CATALOG,
        runtime: {
          ...FAKE_CATALOG.runtime,
          available: false,
          reason: "受控运行时离线，等待恢复",
        },
      });
      const offline = renderPageWithClient(client);
      const offlineButtons = registerButtonTags(offline);
      expect(offlineButtons).toHaveLength(4);
      for (const tag of offlineButtons) {
        expect(tag).toContain(' disabled=""');
        expect(tag).toContain("受控运行时暂不可用，暂时不能登记来源草稿");
      }

      client.setQueryData(["mcp", "sources"], {
        ...FAKE_CATALOG,
        runtime: {
          ...FAKE_CATALOG.runtime,
          capability_enabled: false,
          available: false,
          reason: "受控运行时能力未启用",
        },
      });
      const unconfigured = renderPageWithClient(client);
      const unconfiguredButtons = registerButtonTags(unconfigured);
      expect(unconfiguredButtons).toHaveLength(4);
      for (const tag of unconfiguredButtons) {
        expect(tag).toContain(' disabled=""');
        expect(tag).toContain("受控运行时未启用，暂时不能登记来源草稿");
      }

      // A fresh observation after the clock has advanced restores both entrances together.
      client.setQueryData(["mcp", "sources"], {
        ...FAKE_CATALOG,
        runtime: {
          ...FAKE_CATALOG.runtime,
          available: true,
          observed_at_ms: Date.now(),
        },
      });
      const recovered = renderPageWithClient(client);
      const recoveredButtons = registerButtonTags(recovered);
      expect(recoveredButtons).toHaveLength(4);
      for (const tag of recoveredButtons) expect(tag).not.toContain(' disabled=""');
      expect(recovered).not.toContain("data-mcp-register-reason=");
    } finally {
      vi.useRealTimers();
    }
  });

  it("F-C 文本筛选按字面匹配：all/空格/显式空值不当哨兵，缺省才全部；清空后恢复且不丢失隐藏卡", () => {
    permissions.api = api(ADMIN);
    const install: McpServiceDraftOut = {
      ...DRAFT,
      id: "mcp_install",
      name: "Install Helper",
      description: "Maintains small handbook",
      params: { collection: "handbook", max_results: 5 },
    };
    const zebra: McpServiceDraftOut = {
      ...DRAFT,
      id: "mcp_zebra",
      name: "Zebra Helper",
      description: "Quiet notes",
      params: { collection: "zebra" },
    };
    const client = createPageClient({ drafts: [install, zebra] });

    const literalAll = renderPageWithClient(client, filteredEntry({ draft_q: "all" }));
    expectDraftVisibility(literalAll, "mcp_install", true);
    expectDraftVisibility(literalAll, "mcp_zebra", false);
    expect(literalAll).toContain('value="all"');
    expect(literalAll).toContain("显示 1 / 共 2 个草稿");
    expect(literalAll).toContain("清除服务筛选");

    const spacesOnly = renderPageWithClient(client, filteredEntry({ draft_q: "   " }));
    expect(spacesOnly).toContain('data-mcp-empty="drafts-no-match"');
    expect(spacesOnly).toContain("显示 0 / 共 2 个草稿");
    expect(spacesOnly).toContain('value="   "');
    expectDraftVisibility(spacesOnly, "mcp_install", false);
    expectDraftVisibility(spacesOnly, "mcp_zebra", false);
    expect(spacesOnly).toContain('data-mcp-secret-panel="mcp_install"');
    expect(spacesOnly).toContain('data-mcp-audience-panel="mcp_zebra"');

    const explicitEmpty = renderPageWithClient(client, filteredEntry({ draft_q: "" }));
    expectDraftVisibility(explicitEmpty, "mcp_install", true);
    expectDraftVisibility(explicitEmpty, "mcp_zebra", true);
    expect(explicitEmpty).toContain("显示 2 / 共 2 个草稿");
    expect(explicitEmpty).toContain("清除服务筛选");

    const absentDefault = renderPageWithClient(client);
    expectDraftVisibility(absentDefault, "mcp_install", true);
    expectDraftVisibility(absentDefault, "mcp_zebra", true);
    expect(absentDefault).not.toContain("清除服务筛选");

    const sourceAll = renderPageWithClient(client, filteredEntry({ source_q: "all" }));
    expect(sourceAll).toContain('data-mcp-empty="sources-no-match"');
    expect(sourceAll).toContain('value="all"');
    expect(sourceAll).not.toContain("用此来源登记草稿");
    expect(sourceAll).toContain("清除来源筛选");

    const sourceSpaces = renderPageWithClient(client, filteredEntry({ source_q: "   " }));
    expect(sourceSpaces).toContain('data-mcp-empty="sources-no-match"');
    expect(sourceSpaces).toContain("显示 0 / 共 2 个来源");
  });

  it("F04 页面口径明确恢复默认只改受众草稿，显式保存后才生效，不再写立即生效", () => {
    const html = renderPage(ADMIN);
    expect(html).toContain("“恢复默认”仅修改受众草稿，仍需点击“保存受众”才生效");
    expect(html).not.toContain("恢复默认立即生效");
    expect(html).toContain(
      "“恢复默认”只把表单切换为默认开放并清空受限清单草稿，仍需点击“保存受众”才提交",
    );
  });
});
