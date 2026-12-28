import { afterEach, describe, expect, it, vi } from "vitest";

import type { ListEnvelope } from "@/lib/control-plane/types";

import {
  createOptionSearchController,
  type OptionSearchLoadArgs,
  type OptionSearchState,
} from "./async-option-search";

interface Option {
  id: string;
  name: string;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function page(items: Option[], nextOffset: number | null, total = items.length): ListEnvelope<Option> {
  return { items, total, total_capped: false, next_offset: nextOffset };
}

const flush = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

function setup(load: (args: OptionSearchLoadArgs) => Promise<ListEnvelope<Option>>) {
  const states: OptionSearchState<Option>[] = [];
  const controller = createOptionSearchController<Option>({
    load,
    getValue: (item) => item.id,
    getPageSize: () => 25,
    debounceMs: 250,
  });
  controller.subscribe(() => states.push(controller.getState()));
  return { controller, states };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("AsyncCombobox 异步选项状态机（F22）", () => {
  it("打开后防抖取第一页；加载下一页追加并去重，loadingMore 在成功/失败后都清零", async () => {
    vi.useFakeTimers();
    const first = deferred<ListEnvelope<Option>>();
    const second = deferred<ListEnvelope<Option>>();
    const calls: OptionSearchLoadArgs[] = [];
    const { controller } = setup((args) => {
      calls.push(args);
      return calls.length === 1 ? first.promise : second.promise;
    });

    controller.search(true, "");
    expect(controller.getState()).toMatchObject({ loading: false, loadingMore: false, items: [] });
    await vi.advanceTimersByTimeAsync(249);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls[0]).toMatchObject({ query: "", offset: 0, pageSize: 25 });
    expect(controller.getState().loading).toBe(true);

    first.resolve(page([{ id: "a", name: "甲" }, { id: "b", name: "乙" }], 25, 3));
    await flush();
    expect(controller.getState()).toMatchObject({
      items: [
        { id: "a", name: "甲" },
        { id: "b", name: "乙" },
      ],
      nextOffset: 25,
      loading: false,
      loadingMore: false,
      error: null,
    });

    controller.loadMore();
    expect(calls[1]).toMatchObject({ query: "", offset: 25, pageSize: 25 });
    expect(controller.getState().loadingMore).toBe(true);
    second.resolve(page([{ id: "b", name: "乙" }, { id: "c", name: "丙" }], null, 3));
    await flush();
    expect(controller.getState()).toMatchObject({
      items: [
        { id: "a", name: "甲" },
        { id: "b", name: "乙" },
        { id: "c", name: "丙" },
      ],
      nextOffset: null,
      loading: false,
      loadingMore: false,
      error: null,
    });
  });

  it("换词时旧 loadMore 被淘汰：立即清 loadingMore、旧响应不追加，新查询可继续加载下一页", async () => {
    vi.useFakeTimers();
    const first = deferred<ListEnvelope<Option>>();
    const oldMore = deferred<ListEnvelope<Option>>();
    const newFirst = deferred<ListEnvelope<Option>>();
    const newMore = deferred<ListEnvelope<Option>>();
    const calls: OptionSearchLoadArgs[] = [];
    const { controller } = setup((args) => {
      calls.push(args);
      if (calls.length === 1) return first.promise;
      if (calls.length === 2) return oldMore.promise;
      if (calls.length === 3) return newFirst.promise;
      return newMore.promise;
    });

    controller.search(true, "");
    await vi.advanceTimersByTimeAsync(250);
    first.resolve(page([{ id: "a", name: "甲" }, { id: "b", name: "乙" }], 25, 200));
    await flush();
    expect(controller.getState().nextOffset).toBe(25);

    controller.loadMore();
    expect(controller.getState().loadingMore).toBe(true);
    const oldSignal = calls[1]!.signal;
    expect(oldSignal.aborted).toBe(false);

    // 用户在旧 loadMore 挂起时换词：旧请求立即取消，loadingMore 不能卡在加载中。
    controller.search(true, "new");
    expect(oldSignal.aborted).toBe(true);
    expect(controller.getState()).toMatchObject({
      loading: false,
      loadingMore: false,
      nextOffset: null,
      error: null,
    });

    // 即使旧服务端忽略 abort 后返回，也不能更新新查询的 options / hasMore / loading。
    oldMore.resolve(page([{ id: "stale", name: "旧页" }], 50, 200));
    await flush();
    expect(controller.getState().items.map((item) => item.id)).toEqual(["a", "b"]);
    expect(controller.getState().nextOffset).toBeNull();
    expect(controller.getState().loadingMore).toBe(false);

    await vi.advanceTimersByTimeAsync(250);
    expect(calls[2]).toMatchObject({ query: "new", offset: 0, pageSize: 25 });
    expect(controller.getState().loading).toBe(true);
    newFirst.resolve(page([{ id: "n1", name: "新一" }, { id: "n2", name: "新二" }], 25, 4));
    await flush();
    expect(controller.getState()).toMatchObject({
      items: [
        { id: "n1", name: "新一" },
        { id: "n2", name: "新二" },
      ],
      nextOffset: 25,
      loading: false,
      loadingMore: false,
    });

    // 新查询的分页仍可继续：旧 loadMore 的淘汰没有把 loadingMore 永久卡死。
    controller.loadMore();
    expect(calls[3]).toMatchObject({ query: "new", offset: 25, pageSize: 25 });
    expect(controller.getState().loadingMore).toBe(true);
    newMore.resolve(page([{ id: "n3", name: "新三" }], null, 4));
    await flush();
    expect(controller.getState()).toMatchObject({
      items: [
        { id: "n1", name: "新一" },
        { id: "n2", name: "新二" },
        { id: "n3", name: "新三" },
      ],
      nextOffset: null,
      loading: false,
      loadingMore: false,
    });
  });

  it("防抖只发最后一次关键词；旧首屏响应或失败都不覆盖最新结果", async () => {
    vi.useFakeTimers();
    const oldFirst = deferred<ListEnvelope<Option>>();
    const fresh = deferred<ListEnvelope<Option>>();
    const calls: OptionSearchLoadArgs[] = [];
    const { controller } = setup((args) => {
      calls.push(args);
      return calls.length === 1 ? oldFirst.promise : fresh.promise;
    });

    controller.search(true, "o");
    await vi.advanceTimersByTimeAsync(250);
    expect(calls[0]).toMatchObject({ query: "o", offset: 0 });
    const oldSignal = calls[0]!.signal;
    expect(controller.getState().loading).toBe(true);

    controller.search(true, "op");
    expect(oldSignal.aborted).toBe(true);
    expect(controller.getState().loading).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    controller.search(true, "ope");
    await vi.advanceTimersByTimeAsync(249);
    expect(calls).toHaveLength(1);
    expect(controller.getState().loading).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ query: "ope", offset: 0 });
    expect(controller.getState().loading).toBe(true);

    oldFirst.resolve(page([{ id: "old", name: "旧" }], null));
    await flush();
    expect(controller.getState().items).toEqual([]);
    expect(controller.getState().loading).toBe(true);

    fresh.resolve(page([{ id: "ok", name: "新" }], null));
    await flush();
    expect(controller.getState()).toMatchObject({
      items: [{ id: "ok", name: "新" }],
      nextOffset: null,
      loading: false,
      loadingMore: false,
      error: null,
    });
  });

  it("首屏失败清 loading 并给错误；loadMore 失败清 loadingMore、保留已有选项与下一页偏移可重试", async () => {
    vi.useFakeTimers();
    const first = deferred<ListEnvelope<Option>>();
    const secondFirst = deferred<ListEnvelope<Option>>();
    const moreFail = deferred<ListEnvelope<Option>>();
    const moreOk = deferred<ListEnvelope<Option>>();
    const calls: OptionSearchLoadArgs[] = [];
    const { controller } = setup((args) => {
      calls.push(args);
      if (calls.length === 1) return first.promise;
      if (calls.length === 2) return secondFirst.promise;
      if (calls.length === 3) return moreFail.promise;
      return moreOk.promise;
    });

    controller.search(true, "x");
    await vi.advanceTimersByTimeAsync(250);
    first.reject(new Error("首屏失败"));
    await flush();
    expect(controller.getState()).toMatchObject({
      items: [],
      nextOffset: null,
      loading: false,
      loadingMore: false,
      error: "首屏失败",
    });

    controller.search(true, "y");
    await vi.advanceTimersByTimeAsync(250);
    expect(calls[1]).toMatchObject({ query: "y", offset: 0 });
    secondFirst.resolve(page([{ id: "y1", name: "Y1" }], 25, 2));
    await flush();
    expect(controller.getState()).toMatchObject({
      items: [{ id: "y1", name: "Y1" }],
      nextOffset: 25,
      loading: false,
      error: null,
    });

    // 下一页失败：loadingMore 清零、选项保留、nextOffset 仍在，错误可见且可重试。
    controller.loadMore();
    expect(controller.getState().loadingMore).toBe(true);
    moreFail.reject(new Error("下一页失败"));
    await flush();
    expect(controller.getState()).toMatchObject({
      items: [{ id: "y1", name: "Y1" }],
      nextOffset: 25,
      loading: false,
      loadingMore: false,
      error: "下一页失败",
    });

    controller.loadMore();
    expect(calls[2]).toMatchObject({ query: "y", offset: 25 });
    expect(controller.getState()).toMatchObject({ loadingMore: true, error: null });
    moreOk.resolve(page([{ id: "y2", name: "Y2" }], null, 2));
    await flush();
    expect(controller.getState()).toMatchObject({
      items: [
        { id: "y1", name: "Y1" },
        { id: "y2", name: "Y2" },
      ],
      nextOffset: null,
      loading: false,
      loadingMore: false,
      error: null,
    });
  });

  it("关闭/卸载取消在途请求并清理 loading 与 loadingMore", async () => {
    vi.useFakeTimers();
    const more = deferred<ListEnvelope<Option>>();
    const calls: OptionSearchLoadArgs[] = [];
    const { controller } = setup((args) => {
      calls.push(args);
      if (calls.length === 1) return Promise.resolve(page([{ id: "a", name: "甲" }], 25, 2));
      return more.promise;
    });

    controller.search(true, "");
    await vi.advanceTimersByTimeAsync(250);
    await flush();
    controller.loadMore();
    expect(controller.getState().loadingMore).toBe(true);
    const signal = calls[1]!.signal;
    controller.dispose();
    expect(signal.aborted).toBe(true);
    expect(controller.getState()).toMatchObject({ loading: false, loadingMore: false, nextOffset: null });
    more.resolve(page([{ id: "late", name: "迟到" }], null, 2));
    await flush();
    expect(controller.getState().items).toEqual([{ id: "a", name: "甲" }]);
    expect(controller.getState().loadingMore).toBe(false);
  });
});
