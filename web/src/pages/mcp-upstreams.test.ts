import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { McpUpstream } from "@/lib/control-plane/operations/mcp-upstreams";
import { ApiError } from "@/lib/control-plane/errors";
import type { PermissionApi } from "@/lib/permissions";

const permissions = vi.hoisted(() => ({ api: null as unknown as PermissionApi }));
vi.mock("@/lib/permissions", () => ({ usePermissions: () => permissions.api }));

import { MCP_UPSTREAMS_KEY } from "@/components/mcp-upstreams/query-keys";
import { McpUpstreamForm } from "@/components/mcp-upstreams/mcp-upstream-form";
import { PAGE_LOADERS } from "@/page-modules";
import { ROUTES } from "@/routes";
import { McpUpstreamsPage } from "./mcp-upstreams";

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

function record(overrides: Partial<McpUpstream> = {}): McpUpstream {
  return {
    id: "up_internal_001",
    service_name: "dsh-web-search",
    display_name: "DSH 网页搜索",
    description: "搜索团队文档与网页资料",
    transport: "http",
    enabled: false,
    endpoint_path: "/v1/mcp/dsh-web-search",
    version: 2,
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

function renderList(items: McpUpstream[], granted: string[] = ["mcp:manage"]): string {
  permissions.api = api(granted);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(MCP_UPSTREAMS_KEY, { items });
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(McpUpstreamsPage)),
  );
}

describe("ordinary MCP services route", () => {
  it("loads the new upstreams page from the existing mcp:manage navigation entry", async () => {
    const route = ROUTES.find((item) => item.path === "/mcp-services");
    expect(route).toMatchObject({
      component: "McpUpstreamsPage",
      title: "MCP 服务",
      permission: "mcp:manage",
      nav: { section: "配置", permission: "mcp:manage" },
    });
    const loaded = await PAGE_LOADERS["mcp-services"]();
    expect(loaded.default).toBe(McpUpstreamsPage);
  });

  it("shows ordinary service cards, gateway addresses, real tool counts and no legacy draft jargon", () => {
    const html = renderList([
      record({
        enabled: true,
        auth_type: "bearer",
        configured_secret: true,
        tools: [
          { name: "search_web", description: "搜索网页" },
          { name: "fetch_page", description: "读取网页" },
        ],
        last_tested_at_ms: 1_800_000_000_000,
        last_error: "",
      }),
      record({
        id: "up_internal_002",
        service_name: "web-search-local",
        endpoint_path: "/v1/mcp/web-search-local",
        display_name: "本地网页搜索",
        description: "",
        transport: "stdio",
        command: "python",
        args: ["-m", "mcp_9rt_search"],
        env_names: ["SEARCH_KEY"],
        url: "",
      }),
    ]);
    expect(html).toContain("添加上游 MCP");
    expect(html).toContain("公开 MCP");
    expect(html).toContain("新建公开 MCP");
    expect(html).toContain('data-mcp-upstream-card="up_internal_001"');
    expect(html).toContain("DSH 网页搜索");
    expect(html).toContain("远程 HTTP");
    expect(html).toContain("本地命令（stdio）");
    expect(html).not.toContain("/v1/mcp/dsh-web-search");
    expect(html).toContain('data-mcp-upstream-tool-count="2"');
    expect(html).toContain("search_web、fetch_page");
    expect(html).toContain("已启用");
    expect(html).toContain("已停用");
    expect(html).toContain("测试连接");
    expect(html).toContain("停用后才能删除");
    expect(html).toContain("搜索团队文档与网页资料");
    expect(html).not.toContain("受控运行时");
    expect(html).not.toContain("已批准来源");
    expect(html).not.toContain("秘密绑定");
    expect(html).not.toContain("保存草稿");
    expect(html).not.toContain("生命周期");
  });

  it("distinguishes an empty registry from missing permission", () => {
    const empty = renderList([]);
    expect(empty).toContain("还没有上游 MCP");
    expect(empty).toContain("添加第一个上游 MCP");
    const denied = renderList([], []);
    expect(denied).toContain("没有访问权限");
    expect(denied).toContain("mcp:manage");
    expect(denied).not.toContain("添加上游 MCP");
  });
});

describe("ordinary MCP upstream form SSR", () => {
  it("renders the new-service HTTP form with live endpoint preview and no stdio-only fields", () => {
    permissions.api = api(["mcp:manage"]);
    const html = renderToStaticMarkup(
      createElement(McpUpstreamForm, {
        mode: "create",
        roles: [],
        rolesPending: false,
        saving: false,
        onSubmit: () => {},
        onCancel: () => {},
      }),
    );
    expect(html).toContain("添加 MCP 服务");
    expect(html).toContain("服务名称（URL 路径）");
    expect(html).toContain("/v1/mcp/your-service");
    expect(html).toContain("远程 HTTP MCP（Streamable HTTP）");
    expect(html).toContain("本地命令（stdio）");
    expect(html).toContain("上游 MCP URL");
    expect(html).toContain("认证方式");
    expect(html).toContain("保存配置");
    expect(html).toContain('data-mcp-upstream-http-fields=""');
    expect(html).not.toContain('data-mcp-upstream-stdio-fields=""');
    expect(html).toContain("设置访问权限");
  });

  it("renders write-only markers and explicit clear actions when editing configured credentials", () => {
    const bearer = record({ auth_type: "bearer", configured_secret: true, enabled: true });
    const editHttp = renderToStaticMarkup(
      createElement(McpUpstreamForm, {
        mode: "edit",
        record: bearer,
        roles: [],
        rolesPending: false,
        saving: false,
        onSubmit: () => {},
        onCancel: () => {},
      }),
    );
    expect(editHttp).toContain("已配置，留空保持不变");
    expect(editHttp).toContain("清除已保存的令牌");
    expect(editHttp).toContain("服务名称创建后不可修改");
    expect(editHttp.toLowerCase()).toContain('readonly=""');

    const local = record({
      service_name: "dsh-local-search",
      display_name: "DSH 本地搜索",
      transport: "stdio",
      url: "",
      command: "python",
      args: ["-m", "mcp_9rt_search"],
      env_names: ["SEARCH_KEY"],
      audience_mode: "restricted_roles",
      audience_roles: ["support"],
      enabled: false,
    });
    const editStdio = renderToStaticMarkup(
      createElement(McpUpstreamForm, {
        mode: "edit",
        record: local,
        roles: [{ key: "support", name: "客服" }],
        rolesPending: false,
        saving: false,
        onSubmit: () => {},
        onCancel: () => {},
      }),
    );
    expect(editStdio).toContain("启动命令");
    expect(editStdio).toContain("参数 1");
    expect(editStdio).toContain("mcp_9rt_search");
    expect(editStdio).toContain("SEARCH_KEY");
    expect(editStdio).toContain("已配置，不会显示原值");
    expect(editStdio).toContain("清除已保存的值");
    expect(editStdio).toContain("仅限指定角色");
    expect(editStdio).toContain("客服（support）");
    expect(editStdio).toContain("不会自动安装软件包");
    expect(editStdio).not.toContain('type="password" value="');
  });

  it("keeps the form and offers explicit reload when the backend reports an opaque edit conflict", () => {
    permissions.api = api(["mcp:manage"]);
    const html = renderToStaticMarkup(
      createElement(McpUpstreamForm, {
        mode: "edit",
        record: record({ enabled: true }),
        roles: [],
        rolesPending: false,
        saving: false,
        error: new ApiError(409, "internal_error", "服务已被其他操作修改，请刷新后重试"),
        onReload: () => {},
        onSubmit: () => {},
        onCancel: () => {},
      }),
    );
    expect(html).toContain("服务已被其他操作修改，填写内容已保留");
    expect(html).toContain("加载最新内容");
    expect(html).toContain("修改已启用的服务请核对影响");
    expect(html).toContain('value="DSH 网页搜索"');
  });
});
