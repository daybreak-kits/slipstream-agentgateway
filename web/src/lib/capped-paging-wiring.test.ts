import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

function source(relative: string): string {
  return readFileSync(new URL(relative, import.meta.url), "utf8");
}

/**
 * F20 接线回归：四个会拿到 total_capped/next_offset 的大表页面必须走共享 helper，
 * 不能退回「用封顶 total 当精确末页回夹页面」或漏传 hasMore（漏传时末页按钮会按估算值误禁用）。
 */
describe("封顶分页接线（F20 页面回归检查）", () => {
  it("日志页：越界只按精确末页回夹；透传 totalCapped 与 next_offset 的 hasMore", () => {
    const logs = source("../pages/logs.tsx");
    expect(logs).toContain("exactLastPage(logsQuery.data, pageSize)");
    expect(logs).not.toContain("Math.ceil(logsQuery.data.total / pageSize)");
    expect(logs).toContain("totalCapped: logsQuery.data?.total_capped ?? false");
    expect(logs).toContain("hasMore: hasMoreFromNextOffset(logsQuery.data)");
  });

  it("审计日志页：透传 totalCapped 与 hasMore，封顶 total 不再回夹深页", () => {
    const audits = source("../pages/audits.tsx");
    expect(audits).toContain("exactLastPage(data, pageSize)");
    expect(audits).not.toContain("Math.ceil(data.total / pageSize)");
    expect(audits).toContain("totalCapped: data?.total_capped ?? false");
    expect(audits).toContain("hasMore: hasMoreFromNextOffset(data)");
  });

  it("认证失败面板：透传 hasMore，封顶 total 不再回夹深页", () => {
    const panel = source("../components/audits/auth-failures-panel.tsx");
    expect(panel).toContain("exactLastPage(query.data, pageSize)");
    expect(panel).not.toContain("Math.ceil(query.data.total / pageSize)");
    expect(panel).toContain("totalCapped: query.data?.total_capped ?? false");
    expect(panel).toContain("hasMore: hasMoreFromNextOffset(query.data)");
  });

  it("余额账本抽屉：分页器透传 next_offset 的 hasMore", () => {
    const ledger = source("../components/users/ledger-drawer.tsx");
    expect(ledger).toContain("hasMore={hasMoreFromNextOffset(ledger.data)}");
    expect(ledger).toContain("totalCapped={totalCapped}");
  });
});
