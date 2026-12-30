import type { QueryClient } from "@tanstack/react-query";

export interface ActiveRefreshResult {
  total: number;
  succeeded: number;
  failed: number;
  /** 刷新失败的 queryKey（按段用 / 连接），只用于反馈，不展示服务端细节。 */
  failures: string[];
}

/**
 * 顶栏“刷新全部数据”：所有失效查询标脏，但只等活跃查询各自结算并逐个计账。
 * 不能用 invalidateQueries().then(...) 判成功——它默认吞掉单查询失败。
 */
export async function refreshActiveQueries(queryClient: QueryClient): Promise<ActiveRefreshResult> {
  await queryClient.invalidateQueries({ refetchType: "none" });
  const active = queryClient
    .getQueryCache()
    .findAll()
    .filter((query) => query.getObserversCount() > 0 && !query.isDisabled() && !query.isStatic());
  const settled = await Promise.allSettled(active.map((query) => query.fetch()));
  const failures: string[] = [];
  settled.forEach((result, index) => {
    if (result.status === "rejected") failures.push(active[index]!.queryKey.map(String).join("/"));
  });
  return {
    total: settled.length,
    succeeded: settled.length - failures.length,
    failed: failures.length,
    failures,
  };
}
