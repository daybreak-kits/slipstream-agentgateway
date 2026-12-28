import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { BOOTSTRAP_QUERY_KEY } from "@/lib/bootstrap";
import { DEFAULT_PAGE_SIZE } from "@/lib/page-size";
import { PermissionsProvider } from "@/lib/permissions";
import { queryOptions } from "@/lib/query-options";
import type { UpstreamModel } from "@/types";

import { CachePricesSection } from "./cache-prices";

const BOOTSTRAP = {
  user: {
    id: "u-1",
    username: "operator",
    name: "运营",
    role: "custom",
    status: "active",
    permissions: [] as string[],
  },
  preferences: { theme: "light" },
  gateway: {},
  config: { latest_revision: null },
  backend: { version: "test" },
};

const ROW = {
  id: "um_01",
  upstream_id: "up_01",
  upstream_name: "上游一",
  name: "gpt-a",
  cache_read_per_1m: "0.1",
  cache_write_per_1m: "0.2",
  version: 1,
} as unknown as UpstreamModel;

function renderCache(permissions: string[], items: UpstreamModel[]): string {
  const client = new QueryClient({
    defaultOptions: { queries: { ...queryOptions.dictionary(), retry: false } },
  });
  client.setQueryData(BOOTSTRAP_QUERY_KEY, {
    ...BOOTSTRAP,
    user: { ...BOOTSTRAP.user, permissions },
  });
  client.setQueryData(["upstream-models", "cache-prices", "", 0, DEFAULT_PAGE_SIZE, "name.asc"], {
    items,
    total: items.length,
    total_capped: false,
    next_offset: null,
  });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(PermissionsProvider, null, createElement(CachePricesSection)),
    ),
  );
}

describe("缓存价成本字段权限（A10 / ADR-084）", () => {
  it("无 billing:cost 时不渲染价格列与编辑/新建入口，并说明需要成本查看权限", () => {
    const html = renderCache(
      ["prices:read", "upstream_models:read", "upstream_models:write"],
      [ROW],
    );
    expect(html).toContain("成本查看权限");
    expect(html).not.toContain("设置缓存价");
    expect(html).not.toMatch(/>\s*编辑\s*</);
    expect(html).not.toContain('aria-label="缓存读取成本 / 1M"');
    expect(html).not.toContain("0.10/M");
  });

  it("有 billing:cost 时正常展示缓存价并可打开编辑入口", () => {
    const html = renderCache(
      ["prices:read", "upstream_models:read", "upstream_models:write", "billing:cost"],
      [ROW],
    );
    expect(html).toContain("设置缓存价");
    expect(html).toMatch(/>\s*编辑\s*</);
    expect(html).toContain("0.10/M");
    expect(html).toContain("0.20/M");
    expect(html).toContain("该模型尚未定价的待补价事件会按新价补算，已入账历史不重算");
    expect(html).not.toContain("历史账目不重算");
  });

  it("有 billing:cost 时显式 null 仍显示未配置「-」，不冒充 0 元", () => {
    const unpriced = {
      ...ROW,
      cache_read_per_1m: null,
      cache_write_per_1m: null,
    } as unknown as UpstreamModel;
    const html = renderCache(
      ["prices:read", "upstream_models:read", "upstream_models:write", "billing:cost"],
      [unpriced],
    );
    expect(html).toMatch(/>\s*编辑\s*</);
    expect(html).toMatch(/>\s*-\s*</);
    expect(html).not.toContain("0.00/M");
  });
});
