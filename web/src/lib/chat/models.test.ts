import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notify", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/lib/notification-store", () => ({ pushErrorNotificationOnce: vi.fn() }));

import type { ListEnvelope } from "@/lib/control-plane/types";
import type { PublicModel } from "@/types";
import {
  CHAT_MODEL_MAX_PAGES,
  CHAT_MODEL_PAGE_SIZE,
  filterChatModels,
  loadChatModels,
  locateCurrentChatModel,
} from "./models";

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

describe("模型试验的模型候选加载：一次拉全部启用公开模型（无分页）", () => {
  it("按 200 一页向服务端要排序，只取启用行；页数不足一页时只发一次请求", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify(page([model("m-1", "glm-5.3", 2)], null, 1)), {
        status: 200,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await loadChatModels({ signal: new AbortController().signal });

    expect(CHAT_MODEL_PAGE_SIZE).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "/api/v1/public-models?page_size=200&sort=name.asc&enabled=true",
    );
    expect(result.map((item) => item.name)).toEqual(["glm-5.3"]);
  });

  it("沿 next_offset 循环取全，直到 next_offset 为空", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes("offset=200")) {
        return new Response(JSON.stringify(page([model("m-3", "glm-5.3-pro", 3)], null, 3)), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify(
          page(
            [model("m-1", "glm-5.3", 1), model("m-2", "glm-5.3-flash", 2)],
            200,
            3,
          ),
        ),
        { status: 200 },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await loadChatModels({ signal: new AbortController().signal });

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      "/api/v1/public-models?page_size=200&sort=name.asc&enabled=true",
      "/api/v1/public-models?page_size=200&offset=200&sort=name.asc&enabled=true",
    ]);
    expect(result.map((item) => item.name)).toEqual(["glm-5.3", "glm-5.3-flash", "glm-5.3-pro"]);
  });

  it("next_offset 异常不前进时提前停止，不陷入死循环", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify(page([model("m-1", "glm-5.3", 1)], 200, 1)), {
        status: 200,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await loadChatModels({ signal: new AbortController().signal });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.map((item) => item.name)).toEqual(["glm-5.3", "glm-5.3"]);
  });

  it("最多拉 20 页（4000 条）防止异常死循环", async () => {
    let call = 0;
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => {
      const offset = call * CHAT_MODEL_PAGE_SIZE;
      call += 1;
      const item = model("m-" + offset, "glm-" + offset, 1);
      return new Response(JSON.stringify(page([item], offset + CHAT_MODEL_PAGE_SIZE, 100_000)), {
        status: 200,
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await loadChatModels({ signal: new AbortController().signal });

    expect(CHAT_MODEL_MAX_PAGES).toBe(20);
    expect(fetchMock).toHaveBeenCalledTimes(CHAT_MODEL_MAX_PAGES);
    expect(result).toHaveLength(CHAT_MODEL_MAX_PAGES);
    expect(String(fetchMock.mock.calls[CHAT_MODEL_MAX_PAGES - 1]?.[0])).toContain("offset=3800");
  });
});

describe("模型候选的本地即时过滤与当前模型精确查找", () => {
  it("按模型名包含匹配，去首尾空白并忽略大小写", () => {
    const items = [
      model("m-1", "GLM-5.3", 1),
      model("m-2", "glm-5.3-flash", 2),
      model("m-3", "qwen-max", 3),
    ];

    expect(filterChatModels(items, "  glm ").map((item) => item.name)).toEqual([
      "GLM-5.3",
      "glm-5.3-flash",
    ]);
    expect(filterChatModels(items, "zz-no-such")).toEqual([]);
    expect(filterChatModels(items, "   ").map((item) => item.name)).toEqual([
      "GLM-5.3",
      "glm-5.3-flash",
      "qwen-max",
    ]);
  });

  it("按模型名精确等值取当前模型，不取关键词命中的第一条", () => {
    const result = locateCurrentChatModel(
      [model("m-flash", "glm-5.3-flash", 1), model("m-exact", "glm-5.3", 3)],
      "glm-5.3",
    );

    expect(result.item?.name).toBe("glm-5.3");
    expect(result.item?.target_count).toBe(3);
    expect(result.matches).toBe(1);
  });

  it("已加载候选里没有精确等值时为未命中（不拿关键词命中的别的模型充数）", () => {
    const result = locateCurrentChatModel(
      [model("m-flash", "glm-5.3-flash", 1), model("m-other", "other", 2)],
      "glm-5.3",
    );

    expect(result.item).toBeNull();
    expect(result.matches).toBe(0);
  });

  it("同名多条时取第一条并报告条数", () => {
    const result = locateCurrentChatModel(
      [model("m-1", "glm-5.3", 4), model("m-2", "glm-5.3", 5)],
      "glm-5.3",
    );

    expect(result.item?.id).toBe("m-1");
    expect(result.item?.target_count).toBe(4);
    expect(result.matches).toBe(2);
  });

  it("当前模型名为空时直接返回未命中", () => {
    expect(locateCurrentChatModel([model("m-1", "glm-5.3", 1)], "   ")).toEqual({
      item: null,
      matches: 0,
    });
  });
});
