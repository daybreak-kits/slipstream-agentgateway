import type { QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * F03：刷新核对共用等待语义（用于只有缓存失效、没有单一 refetch Promise 的页面）。
 *
 * 1. 等待每个 key 的 invalidateQueries —— 它会等待活跃查询真正重新取数结束；
 * 2. 检查这些 key 下仍活跃的查询：如果读取失败，React Query 会把错误放进 query.state
 *    而不会让 invalidateQueries reject，因此必须显式抛出，SaveFeedback 才能保留锁定、
 *    显示「刷新核对失败」并允许重试，而不是把失败当成功解锁。
 * 未激活的旧缓存错误不属于本次核对，不阻塞。
 */
export async function refreshActiveQueriesOrThrow(
  queryClient: Pick<QueryClient, "invalidateQueries" | "getQueryCache">,
  queryKeys: readonly QueryKey[],
): Promise<void> {
  await Promise.all(queryKeys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  const cache = queryClient.getQueryCache();
  for (const queryKey of queryKeys) {
    const failed = cache
      .findAll({ queryKey })
      .find((query) => query.isActive() && query.state.status === "error");
    if (failed) {
      const reason = failed.state.error;
      throw reason instanceof Error ? reason : new Error("刷新核对失败：服务端读取未成功，请重试");
    }
  }
}
