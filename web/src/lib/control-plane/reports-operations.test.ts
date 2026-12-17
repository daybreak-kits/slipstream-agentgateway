import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { createHttpReports } from "./http-adapter";
import type { HttpRequest, HttpRequester } from "./http-adapter";

/**
 * 票 196：配置版本的列表只有 config.revisions 一个包装。
 *
 * 报表域曾并列一个 revisions：同一端点（/api/v1/config/revisions）的第二套宽松类型
 * （RevisionLike：ref_type 可空、缺 user_id/source_currency/fx_missing）。它没有任何消费者，
 * 却让人以为「报表也能取版本」。这里同时钉住运行时表面与适配器里的端点唯一性。
 */
const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), "utf8");

function reports() {
  const request: HttpRequester = async <T>(_req: HttpRequest) => ({}) as T;
  return createHttpReports(request);
}

describe("配置版本端点只有一个包装（票 196）", () => {
  it("报表操作里没有 revisions", () => {
    expect("revisions" in reports()).toBe(false);
  });

  it("报表 operation 定义里不再有 RevisionLike，也不再提配置版本端点", () => {
    const source = read("./operations/reports.ts");
    expect(source).not.toContain("RevisionLike");
    expect(source).not.toContain("/api/v1/config/revisions");
  });

  it("适配器里配置版本列表端点只出现一次，归 createHttpConfig", () => {
    const source = read("./http-adapter.ts");
    const occurrences = source.match(/path: "\/api\/v1\/config\/revisions"/gu) ?? [];
    expect(occurrences).toHaveLength(1);
  });
});
