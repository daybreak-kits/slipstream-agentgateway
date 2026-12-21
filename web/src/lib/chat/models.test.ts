import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notify", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/lib/notification-store", () => ({ pushErrorNotificationOnce: vi.fn() }));

import { loadChatModels } from "./models";

const EMPTY_PAGE = { items: [], total: 0, total_capped: false, next_offset: null };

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
});
