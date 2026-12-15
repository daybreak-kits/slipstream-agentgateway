import { describe, expect, it } from "vitest";

import { LIST_FOCUS_PARAM, listFocusPath, readListFocus } from "@/lib/list-focus";

/**
 * 票 153：列表页定位参数（规范 13「URL 即状态」）。
 * 命令面板的对象命中没有详情路由时落到列表页 + ?focus=<id>，落地页把参数变成行判据；
 * 日志页的深链与列表页共用同一参数名，所以参数名只在这里定义一次。
 */
describe("列表页定位参数（票 153）", () => {
  it("参数名是 focus，列表页与日志页同源", () => {
    expect(LIST_FOCUS_PARAM).toBe("focus");
  });

  it("只加定位参数，原有页签/视图参数原样保留", () => {
    expect(listFocusPath("/client-keys", "k1")).toBe("/client-keys?focus=k1");
    // ?tab= / ?view= 是落地页的页签分派，不能被定位参数挤掉。
    expect(listFocusPath("/models?tab=upstream", "m1")).toBe("/models?tab=upstream&focus=m1");
    expect(listFocusPath("/users?view=list", "u1")).toBe("/users?view=list&focus=u1");
  });

  it("同一地址再定位一次只换 id，不叠加同名参数", () => {
    expect(listFocusPath("/users?tab=roles&focus=old", "new")).toBe("/users?tab=roles&focus=new");
  });

  it("读参数：给了就是它，空值/纯空白/缺省都当没给", () => {
    const read = (query: string) => readListFocus(new URLSearchParams(query));
    expect(read("focus=abc")).toBe("abc");
    expect(read("tab=roles&focus=abc")).toBe("abc");
    expect(read("focus=")).toBeNull();
    expect(read("focus=%20%20")).toBeNull();
    expect(read("")).toBeNull();
  });
});
