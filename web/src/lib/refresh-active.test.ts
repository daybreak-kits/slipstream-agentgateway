import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { refreshActiveQueries } from "./refresh-active";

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
});
