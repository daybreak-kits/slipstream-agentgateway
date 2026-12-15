import { afterEach, describe, expect, it } from "vitest";

import { columnSettingsKey, readHiddenColumns, writeHiddenColumns } from "./column-settings";

/** node 环境没有 localStorage：用内存桩观察真实读写键与迁移行为。 */
function stubStorage(init: Record<string, string> = {}): Map<string, string> {
  const store = new Map(Object.entries(init));
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    },
  });
  return store;
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "localStorage");
});

describe("列显隐存储格式（票 182：页面键 + 版本后缀 + 直存数组）", () => {
  it("页面键只拼一次版本后缀", () => {
    expect(columnSettingsKey("slipstream.cols.audits")).toBe("slipstream.cols.audits.v2");
  });

  it("读写都落在「页面键 + 版本后缀」上的隐藏列数组", () => {
    const store = stubStorage();
    writeHiddenColumns("slipstream.cols.audits", ["detail"]);
    expect(store.get("slipstream.cols.audits.v2")).toBe(JSON.stringify(["detail"]));
    expect(store.get("slipstream.cols.audits")).toBeUndefined();
    expect(readHiddenColumns("slipstream.cols.audits")).toEqual(["detail"]);
  });

  it("没有记录时回落到 defaultHidden", () => {
    stubStorage();
    expect(readHiddenColumns("slipstream.cols.logs", ["ip"])).toEqual(["ip"]);
  });

  it("模型页旧键（裸数组、无版本后缀）一次性迁移到新键，不被重置", () => {
    const store = stubStorage({ "slipstream.cols.upstream-models": JSON.stringify(["probe"]) });
    expect(readHiddenColumns("slipstream.cols.upstream-models")).toEqual(["probe"]);
    expect(store.get("slipstream.cols.upstream-models.v2")).toBe(JSON.stringify(["probe"]));
  });

  it("价目页旧的分段 map 迁移成三个页面键，互不串段", () => {
    const store = stubStorage({
      "slipstream.cols.pricing": JSON.stringify({ upstream: ["cost"], public: ["note"] }),
    });
    const legacy = (section: string) => ({ key: "slipstream.cols.pricing", section });
    expect(readHiddenColumns("slipstream.cols.pricing.upstream", [], legacy("upstream"))).toEqual([
      "cost",
    ]);
    expect(readHiddenColumns("slipstream.cols.pricing.public", [], legacy("public"))).toEqual([
      "note",
    ]);
    // 旧 map 里没有的这一段：按默认（全部露出）走，不写新键。
    expect(readHiddenColumns("slipstream.cols.pricing.cache", [], legacy("cache"))).toEqual([]);
    expect(store.get("slipstream.cols.pricing.upstream.v2")).toBe(JSON.stringify(["cost"]));
    expect(store.has("slipstream.cols.pricing.cache.v2")).toBe(false);
  });

  it("已有新键时不再读旧键（迁移只发生一次，不覆盖用户后来的选择）", () => {
    stubStorage({
      "slipstream.cols.test": JSON.stringify(["old"]),
      "slipstream.cols.test.v2": JSON.stringify([]),
    });
    expect(readHiddenColumns("slipstream.cols.test")).toEqual([]);
  });

  it("旧键里的值不是字符串数组时按没有记录处理", () => {
    stubStorage({ "slipstream.cols.test": JSON.stringify({ a: 1 }) });
    expect(readHiddenColumns("slipstream.cols.test", ["keep"])).toEqual(["keep"]);
  });

  it("存储不可用（隐私模式）时不出错，回落到 defaultHidden", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("denied");
        },
      },
    });
    expect(readHiddenColumns("slipstream.cols.test", ["keep"])).toEqual(["keep"]);
    expect(() => writeHiddenColumns("slipstream.cols.test", ["x"])).not.toThrow();
  });
});
