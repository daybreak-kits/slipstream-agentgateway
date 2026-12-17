import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * W13 票 93：连接密钥列表对齐（规范 6.7 / 8.2 / 13 / 18）。
 *
 * 锁住四件事的接线方式，避免后续改动把列表退回「工具条新建 + 本地筛选」：
 *   1. 唯一主操作「新建密钥」在页头右侧，页面认识 ?new=1（读一次后从地址去掉）；
 *   2. 筛选 / 排序 / 页码 / 每页条数进 URL；
 *   3. 已选筛选以标签展示、可单个移除并清除全部；
 *   4. 标识列（名称）在最左，用 identifier 标记（不再左冻结）。
 */
const source = readFileSync(new URL("./client_keys.tsx", import.meta.url), "utf8");

describe("连接密钥列表对齐（票 93）", () => {
  it("新建密钥在页头右侧，表格工具条不再有第二个新建入口", () => {
    expect(source).toMatch(/<PageHeader[\s\S]*?actions=\{/);
    expect(source).toContain("新建密钥");
    expect(source).toContain("setIssueOpen(true)");
    expect(source).not.toContain("toolbarEnd:");
  });

  it("页面认识 ?new=1：走统一 hook，读一次后从地址去掉，刷新 / 返回不再弹", () => {
    expect(source).toContain('import { useOpenNewFromQuery } from "@/lib/use-open-new-from-query"');
    expect(source).toContain("useOpenNewFromQuery(openIssue)");
    expect(source).not.toContain('searchParams.get("new")');
    expect(source).not.toContain('next.delete("new")');
  });

  it("筛选、排序、页码与每页条数走 URL 状态（刷新 / 分享能还原）", () => {
    expect(source).toContain("useListUrlState(");
    expect(source).toContain('filterDefaults: { q: "", status: "all" }');
    expect(source).toContain('sortableColumns: ["name", "last_used_at_ms", "created_at_ms"]');
    expect(source).toContain("listState.setSort");
    expect(source).toContain('listState.setFilter("status", value)');
    expect(source).toContain("listState.setPage");
    expect(source).toContain("listState.setPageSize");
  });

  it("已选筛选以标签展示，可单独移除也能清除全部；筛选后为空列当前条件", () => {
    expect(source).toContain("filterTags={<FilterTags");
    expect(source).toContain("onClearAll={listState.clearFilters}");
    expect(source).toContain("onRemove:");
    expect(source).toContain("filterEmptyDescription(");
    expect(source).toContain("listState.clearFilters");
  });

  it("标识列在最左并用 identifier 标记（不冻结）；服务端搜索不再用无效的 filterPlaceholder", () => {
    // 列布局元数据摊平到列定义上（TableColumn），不再有 meta 包装；两处都必须落在名称列里。
    const columnsStart = source.indexOf("TableColumn<");
    const nameStart = source.indexOf('key: "name"', columnsStart);
    const nameColumn = source.slice(nameStart, source.indexOf('key: "', nameStart + 1));
    expect(nameStart).toBeGreaterThan(-1);
    expect(nameColumn).toContain('width: "9rem"');
    expect(nameColumn).toContain("identifier: true");
    expect(source).not.toContain("filterPlaceholder");
  });
});
