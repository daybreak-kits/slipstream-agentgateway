import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notify", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/lib/notification-store", () => ({ pushErrorNotificationOnce: vi.fn() }));

import type { ListEnvelope } from "@/lib/control-plane/types";
import type { PublicModel } from "@/types";
import { loadChatModels, locateCurrentChatModel } from "./models";

const EMPTY_PAGE = { items: [], total: 0, total_capped: false, next_offset: null };

const model = (id: string, name: string, targetCount: number): PublicModel =>
  ({ id, name, target_count: targetCount }) as unknown as PublicModel;

const page = (
  items: PublicModel[],
  nextOffset: number | null,
  total = items.length,
): ListEnvelope<PublicModel> => ({
  items,
  total,
  total_capped: false,
  next_offset: nextOffset,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("模型试验的模型候选加载（票 216）", () => {
  it("候选按模型名向服务端要排序，只取启用行；可用性置尾由服务端随排序一起做", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(EMPTY_PAGE), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await loadChatModels({ query: "", offset: 0, signal: new AbortController().signal });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/api/v1/public-models?page_size=25&sort=name.asc&enabled=true",
    );
  });

  it("带关键词与翻页偏移时排序参数仍在", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(EMPTY_PAGE), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await loadChatModels({ query: " glm ", offset: 25, signal: new AbortController().signal });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/api/v1/public-models?page_size=25&offset=25&q=glm&sort=name.asc&enabled=true",
    );
  });

  it("分页条改每页条数时把 page_size 交给同一个加载函数（票 207）", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(EMPTY_PAGE), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await loadChatModels({
      query: "glm",
      offset: 0,
      pageSize: 50,
      signal: new AbortController().signal,
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/api/v1/public-models?page_size=50&q=glm&sort=name.asc&enabled=true",
    );
  });
});

describe("当前模型的精确查找（票 207）", () => {
  it("按模型名精确等值取当前模型，不取关键词命中的第一条；第一页落空继续翻页", async () => {
    const calls: { query: string; offset: number }[] = [];
    const load = vi.fn(async ({ query, offset }: { query: string; offset: number }) => {
      calls.push({ query, offset });
      if (offset === 0) {
        return page(
          [model("m-flash", "glm-5.3-flash", 1), model("m-air", "glm-5.3-air", 2)],
          25,
          30,
        );
      }
      return page([model("m-exact", "glm-5.3", 3)], null, 30);
    });

    const result = await locateCurrentChatModel(
      load as never,
      "glm-5.3",
      new AbortController().signal,
    );

    expect(result.item?.name).toBe("glm-5.3");
    expect(result.item?.target_count).toBe(3);
    expect(result.matches).toBe(1);
    expect(calls).toEqual([
      { query: "glm-5.3", offset: 0 },
      { query: "glm-5.3", offset: 25 },
    ]);
  });

  it("候选耗尽仍没有精确等值时返回未命中（不拿关键词命中的别的模型充数）", async () => {
    const offsets: number[] = [];
    const load = vi.fn(async ({ offset }: { offset: number }) => {
      offsets.push(offset);
      if (offset === 0) return page([model("m-flash", "glm-5.3-flash", 1)], 25, 26);
      return page([model("m-other", "other", 2)], null, 26);
    });

    const result = await locateCurrentChatModel(
      load as never,
      "glm-5.3",
      new AbortController().signal,
    );

    expect(result.item).toBeNull();
    expect(result.matches).toBe(0);
    expect(offsets).toEqual([0, 25]);
  });

  it("同名多条时取第一条并报告条数", async () => {
    const load = vi.fn(async () =>
      page([model("m-1", "glm-5.3", 4), model("m-2", "glm-5.3", 5)], null, 2),
    );

    const result = await locateCurrentChatModel(
      load as never,
      "glm-5.3",
      new AbortController().signal,
    );

    expect(result.item?.id).toBe("m-1");
    expect(result.item?.target_count).toBe(4);
    expect(result.matches).toBe(2);
  });

  it("当前模型名为空时不发请求", async () => {
    const load = vi.fn();
    const result = await locateCurrentChatModel(
      load as never,
      "   ",
      new AbortController().signal,
    );
    expect(load).not.toHaveBeenCalled();
    expect(result.item).toBeNull();
    expect(result.matches).toBe(0);
  });
});
