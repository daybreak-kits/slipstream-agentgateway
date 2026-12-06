import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { useListUrlState, type ListUrlStateOptions } from "./use-list-url-state";

const options: ListUrlStateOptions<{ q: string; status: "all" | "enabled" | "disabled" }> = {
  filterDefaults: { q: "", status: "all" },
  filterValues: { status: ["all", "enabled", "disabled"] },
  pageSizeOptions: [25, 50, 100, 200],
  defaultPageSize: 50,
  sortableColumns: ["name", "created_at_ms", "updated_at_ms"],
};

/** 观察组件：把 hook 读到的状态序列化出来（node 环境只能用 SSR 观察首屏）。 */
function Probe(props: { options: typeof options }) {
  const state = useListUrlState(props.options);
  return createElement(
    "output",
    null,
    JSON.stringify({
      filters: state.filters,
      sort: state.sort,
      page: state.page,
      pageSize: state.pageSize,
      offset: state.offset,
      actions: [state.setFilter, state.setSort, state.setPage, state.setPageSize, state.clearFilters].map(
        (action) => typeof action,
      ),
    }),
  );
}

function renderAt(path: string): string {
  // SSR 会把 JSON 里的引号转义成 &quot;，断言前还原成文本再比对。
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: [path] },
      createElement(Probe, { options }),
    ),
  ).replace(/&quot;/g, '"');
}

describe("useListUrlState：从 URL 初始化列表状态（票 92，规范 13）", () => {
  it("首屏从 URL 读回筛选、排序、页码、每页条数与 offset（刷新与分享还原同一视图）", () => {
    const html = renderAt("/upstreams?q=bigmodel&status=enabled&sort=name.desc&page=3&pageSize=100");
    expect(html).toContain('"q":"bigmodel"');
    expect(html).toContain('"status":"enabled"');
    expect(html).toContain('"columnId":"name","direction":"desc"');
    expect(html).toContain('"page":3');
    expect(html).toContain('"pageSize":100');
    expect(html).toContain('"offset":200');
  });

  it("URL 没有列表参数时全部取默认值（含 defaultPageSize）", () => {
    const html = renderAt("/upstreams");
    expect(html).toContain('"q":"","status":"all"');
    expect(html).toContain('"sort":null');
    expect(html).toContain('"page":1');
    expect(html).toContain('"pageSize":50');
    expect(html).toContain('"offset":0');
  });

  it("页签等其它 query 参数不影响列表状态的解析（use-page-tab 与 URL 状态并存）", () => {
    const html = renderAt("/audits?tab=models&q=abc&status=disabled");
    expect(html).toContain('"q":"abc"');
    expect(html).toContain('"status":"disabled"');
  });

  it("返回五个动作供页面接线（筛选/排序/页码/每页条数/清除全部）", () => {
    const html = renderAt("/upstreams");
    expect(html).toContain('"actions":["function","function","function","function","function"]');
  });
});
