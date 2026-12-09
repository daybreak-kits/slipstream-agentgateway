import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { newQueryAction, stripNewParam } from "./use-open-new-from-query";

const source = readFileSync(new URL("./use-open-new-from-query.ts", import.meta.url), "utf8");
const read = (relative: string): string => readFileSync(new URL(relative, import.meta.url), "utf8");
const PAGES = [
  "../pages/models.tsx",
  "../pages/client_keys.tsx",
  "../pages/upstreams.tsx",
  "../pages/users.tsx",
];

describe("useOpenNewFromQuery（规范 8.2 / 13：?new=1 只消费一次）", () => {
  it("地址里没有 new=1 时不处理", () => {
    expect(newQueryAction(false, false, false)).toBe("idle");
  });

  it("权限未定时先等，不提前消费参数（否则深链会被吃掉）", () => {
    expect(newQueryAction(true, false, true)).toBe("wait");
  });

  it("权限就绪后打开一次，同一参数不重复触发", () => {
    expect(newQueryAction(true, false, false)).toBe("consume");
    expect(newQueryAction(true, true, false)).toBe("idle");
  });

  it("清参数只删 new，其余查询参数原样保留", () => {
    const next = stripNewParam(new URLSearchParams("new=1&tab=roles&q=a%20b"));
    expect(next.get("new")).toBeNull();
    expect(next.get("tab")).toBe("roles");
    expect(next.get("q")).toBe("a b");
  });

  it("一次性与清参数只有一份实现：hook 里用 ref 守重复、replace 写回地址", () => {
    expect(source).toContain("useRef(false)");
    expect(source).toContain("{ replace: true }");
  });

  it("四个页面都用这个 hook，不再各自解析 new 参数", () => {
    for (const page of PAGES) {
      const text = read(page);
      expect(text).toContain('from "@/lib/use-open-new-from-query"');
      expect(text).toContain("useOpenNewFromQuery(");
      expect(text).not.toContain('searchParams.get("new")');
    }
  });
});
