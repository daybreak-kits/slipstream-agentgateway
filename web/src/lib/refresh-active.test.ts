import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { refreshActiveQueries, refreshFeedback } from "./refresh-active";

function observe(client: QueryClient, key: string, queryFn: () => Promise<unknown>) {
  const observer = new QueryObserver(client, { queryKey: [key], queryFn, retry: false });
  const unsubscribe = observer.subscribe(() => {});
  return unsubscribe;
}

describe("顶栏全量刷新结果汇总（FB-04 / FB-07）", () => {
  it("部分失败不伪装成全部成功，并等待所有活跃查询结算", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const off1 = observe(client, "ok", async () => "fresh");
    const off2 = observe(client, "bad", async () => {
      throw new Error("boom");
    });
    const off3 = observe(client, "slow", async () => {
      await new Promise((r) => setTimeout(r, 5));
      return "done";
    });
    const result = await refreshActiveQueries(client);
    expect(result).toMatchObject({ total: 3, succeeded: 2, failed: 1 });
    expect(result.failures).toEqual(["bad"]);
    off1();
    off2();
    off3();
  });
  it("全部成功才是 failed=0", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const fn = vi.fn(async () => "ok");
    const off = observe(client, "ok", fn);
    await refreshActiveQueries(client);
    const second = await refreshActiveQueries(client);
    expect(second).toMatchObject({ total: 1, succeeded: 1, failed: 0 });
    expect(fn).toHaveBeenCalledTimes(2);
    off();
  });
  it("invalidateQueries 同步抛错不伪装成功，也不调用任何查询取数", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const fn = vi.fn(async () => "ok");
    const off = observe(client, "ok", fn);
    fn.mockClear();
    vi.spyOn(client, "invalidateQueries").mockImplementation(() => {
      throw new Error("invalidate sync exploded");
    });
    const result = await refreshActiveQueries(client);
    expect(result).toMatchObject({ total: 1, succeeded: 0, failed: 1, invalidateFailed: true });
    expect(fn).not.toHaveBeenCalled();
    expect(refreshFeedback(result).tone).toBe("error");
    expect(refreshFeedback(result).title).not.toContain("已刷新");
    off();
  });
  it("invalidateQueries 返回 rejected Promise 同样记为失败", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const fn = vi.fn(async () => "ok");
    const off = observe(client, "ok", fn);
    fn.mockClear();
    vi.spyOn(client, "invalidateQueries").mockRejectedValue(new Error("invalidate async rejected"));
    const result = await refreshActiveQueries(client);
    expect(result).toMatchObject({ total: 1, succeeded: 0, failed: 1, invalidateFailed: true });
    expect(fn).not.toHaveBeenCalled();
    expect(refreshFeedback(result)).toMatchObject({ tone: "error", title: "刷新失败" });
    off();
  });
  it("没有活跃查询时是中性空回执，绝不 toast 已刷新", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const result = await refreshActiveQueries(client);
    expect(result).toMatchObject({ total: 0, succeeded: 0, failed: 0, invalidateFailed: false });
    const feedback = refreshFeedback(result);
    expect(feedback.tone).toBe("info");
    expect(feedback.title).not.toContain("已刷新");
    expect(refreshFeedback({ total: 1, succeeded: 1, failed: 0, failures: [], invalidateFailed: false })).toMatchObject({ tone: "success", title: "已刷新" });
  });
});
