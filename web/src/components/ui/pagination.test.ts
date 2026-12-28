import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DataTable } from "@/components/data-table";
import type { TableColumn } from "@/lib/table-columns";

import { Pagination } from "./pagination";

interface Row {
  id: string;
  name: string;
}

const columns: TableColumn<Row>[] = [{ key: "name", label: "名称", cell: (row) => row.name }];

/** 取某个 aria-label 按钮的开始标签，用来读 disabled/title/aria-describedby。 */
function buttonTag(html: string, ariaLabel: string): string {
  const marker = 'aria-label="' + ariaLabel + '"';
  const at = html.indexOf(marker);
  expect(at, "找不到按钮：" + ariaLabel).toBeGreaterThanOrEqual(0);
  const start = html.lastIndexOf("<button", at);
  const end = html.indexOf(">", at);
  return html.slice(start, end + 1);
}

/** 只看真正的 disabled 属性，别把 class 里的 disabled: 前缀误判成禁用。 */
function isDisabled(tag: string): boolean {
  return /\sdisabled(?:="")?(?=[\s>])/.test(tag);
}

describe("Pagination：封顶估算不得当成精确末页（F20）", () => {
  it("封顶且 hasMore：第 201 页仍可点下一页，末页禁用并可见说明原因", () => {
    const html = renderToStaticMarkup(
      createElement(Pagination, {
        page: 201,
        pageSize: 50,
        total: 10_000,
        totalCapped: true,
        hasMore: true,
        onPageChange: () => undefined,
        onPageSizeChange: () => undefined,
      }),
    );
    expect(html).toContain("总计 1 万条以上");
    expect(html).toContain("第 201 页");
    expect(html).not.toContain("第 200 / 200 页");
    expect(html).not.toContain("第 201 / 200 页");
    const next = buttonTag(html, "下一页");
    expect(isDisabled(next)).toBe(false);
    const last = buttonTag(html, "末页");
    expect(isDisabled(last)).toBe(true);
    expect(last).toContain('title="总数已封顶，末页未知；可用下一页继续浏览。"');
    expect(last).toContain("aria-describedby=");
    expect(html).toContain("末页未知，请用下一页继续浏览");
  });

  it("封顶且服务端 next_offset=null：下一页与末页都停，当前页仍是真实深页", () => {
    const html = renderToStaticMarkup(
      createElement(Pagination, {
        page: 250,
        pageSize: 50,
        total: 10_000,
        totalCapped: true,
        hasMore: false,
        onPageChange: () => undefined,
        onPageSizeChange: () => undefined,
      }),
    );
    expect(html).toContain("第 250 页");
    expect(isDisabled(buttonTag(html, "下一页"))).toBe(true);
    expect(isDisabled(buttonTag(html, "末页"))).toBe(true);
    expect(buttonTag(html, "下一页")).toContain('title="已是最后一页"');
    expect(isDisabled(buttonTag(html, "上一页"))).toBe(false);
  });

  it("精确 total：原有末页边界、页码与禁用行为保持不变", () => {
    const html = renderToStaticMarkup(
      createElement(Pagination, {
        page: 4,
        pageSize: 25,
        total: 100,
        onPageChange: () => undefined,
        onPageSizeChange: () => undefined,
      }),
    );
    expect(html).toContain("总计 100 条");
    expect(html).toContain("第 4 / 4 页");
    expect(isDisabled(buttonTag(html, "下一页"))).toBe(true);
    expect(isDisabled(buttonTag(html, "末页"))).toBe(true);
    expect(html).not.toContain("总数已封顶");
  });
});

describe("DataTable 服务端分页：封顶响应透传 hasMore（F20）", () => {
  it("offset=10000（第 201 页）不回夹到估算第 200 页，下一页仍可用", () => {
    const html = renderToStaticMarkup(
      createElement(DataTable<Row>, {
        columns,
        data: [{ id: "r1", name: "深页记录" }],
        paging: {
          mode: "server",
          offset: 10_000,
          pageSize: 50,
          total: 10_000,
          totalCapped: true,
          hasMore: true,
          onOffsetChange: () => undefined,
          onPageSizeChange: () => undefined,
        },
      }),
    );
    expect(html).toContain("深页记录");
    expect(html).toContain("总计 1 万条以上");
    expect(html).toContain("第 201 页");
    expect(html).not.toContain("第 200 / 200 页");
    expect(isDisabled(buttonTag(html, "下一页"))).toBe(false);
    expect(isDisabled(buttonTag(html, "末页"))).toBe(true);
  });

  it("封顶响应 next_offset=null：下一页停用", () => {
    const html = renderToStaticMarkup(
      createElement(DataTable<Row>, {
        columns,
        data: [{ id: "r1", name: "末页记录" }],
        paging: {
          mode: "server",
          offset: 10_000,
          pageSize: 50,
          total: 10_000,
          totalCapped: true,
          hasMore: false,
          onOffsetChange: () => undefined,
          onPageSizeChange: () => undefined,
        },
      }),
    );
    expect(isDisabled(buttonTag(html, "下一页"))).toBe(true);
    expect(html).toContain("第 201 页");
  });

  it("精确 total 时保留原边界：第 4 页不可再下一页", () => {
    const html = renderToStaticMarkup(
      createElement(DataTable<Row>, {
        columns,
        data: [{ id: "r1", name: "末页记录" }],
        paging: {
          mode: "server",
          offset: 75,
          pageSize: 25,
          total: 100,
          onOffsetChange: () => undefined,
          onPageSizeChange: () => undefined,
        },
      }),
    );
    expect(html).toContain("第 4 / 4 页");
    expect(isDisabled(buttonTag(html, "下一页"))).toBe(true);
  });
});
