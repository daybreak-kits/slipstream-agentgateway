import { afterEach, describe, expect, it } from "vitest";

import { columnSettingsKey, readHiddenColumns, writeHiddenColumns } from "./column-settings";

/** node 环境没有 localStorage：用内存桩观察真实读写键。 */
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

  it("旧格式的键一律不读（2026-12-16 裁定：不做兼容层）", () => {
    stubStorage({
      "slipstream.cols.test": JSON.stringify(["old"]),
      "slipstream.cols.pricing": JSON.stringify({ upstream: ["cost"] }),
    });
    expect(readHiddenColumns("slipstream.cols.test", ["keep"])).toEqual(["keep"]);
    expect(readHiddenColumns("slipstream.cols.pricing.upstream", ["keep"])).toEqual(["keep"]);
  });

  it("新键里的值不是字符串数组时按没有记录处理", () => {
    stubStorage({ "slipstream.cols.test.v2": JSON.stringify({ a: 1 }) });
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
