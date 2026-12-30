import type { QueryClient } from "@tanstack/react-query";

export interface ActiveRefreshResult {
  total: number;
  succeeded: number;
  failed: number;
  /** 刷新失败的 queryKey（按段用 / 连接），只用于反馈，不展示服务端细节。 */
  failures: string[];
  /** invalidateQueries 自身同步/异步失败：尚未开始逐查询重取，不能报成功。 */
  invalidateFailed: boolean;
}

export interface RefreshFeedback {
  tone: "success" | "info" | "error";
  title: string;
  description: string;
}

/** 顶栏 toast 的唯一决策：只有至少一条活跃查询全部成功才报已刷新。 */
export function refreshFeedback(result: ActiveRefreshResult): RefreshFeedback {
  if (result.failed > 0) {
    if (result.invalidateFailed) {
      return {
        tone: "error",
        title: "刷新失败",
        description: "未能标记需要重新拉取的数据，当前页未刷新，请重试。",
      };
    }
    return {
      tone: "error",
      title: result.succeeded > 0 ? "部分数据刷新失败" : "刷新失败",
      description:
        result.succeeded > 0
          ? result.failed + " 项数据未能更新，当前页可能仍是旧数据，请重试。"
          : "当前页数据未能重新拉取，请检查连接后重试。",
    };
  }
  if (result.total === 0) {
    return {
      tone: "info",
      title: "没有可刷新的数据",
      description: "当前页没有活跃的数据查询，无需刷新。",
    };
  }
  return { tone: "success", title: "已刷新", description: "当前页数据已重新拉取" };
}

/**
 * 顶栏“刷新全部数据”：所有失效查询标脏，但只等活跃查询各自结算并逐个计账。
 * 不能用 invalidateQueries().then(...) 判成功——它默认吞掉单查询失败；
 * 它自身同步/异步抛错时也没有发出任何取数，必须计失败而不是“0 项失败”。
 */
export async function refreshActiveQueries(queryClient: QueryClient): Promise<ActiveRefreshResult> {
  let active: ReturnType<ReturnType<QueryClient["getQueryCache"]>["findAll"]> = [];
  const failedBeforeRefetch = (): ActiveRefreshResult => ({
    total: active.length,
    succeeded: 0,
    failed: Math.max(active.length, 1),
    failures: ["invalidate"],
    invalidateFailed: true,
  });
  try {
    active = queryClient
      .getQueryCache()
      .findAll()
      .filter((query) => query.getObserversCount() > 0 && !query.isDisabled() && !query.isStatic());
  } catch {
    return failedBeforeRefetch();
  }
  try {
    await queryClient.invalidateQueries({ refetchType: "none" });
  } catch {
    return failedBeforeRefetch();
  }
  if (active.length === 0) {
    return { total: 0, succeeded: 0, failed: 0, failures: [], invalidateFailed: false };
  }
  let settled: PromiseSettledResult<unknown>[];
  try {
    settled = await Promise.allSettled(
      active.map((query) => {
        try {
          return query.fetch();
        } catch (error) {
          return Promise.reject(error);
        }
      }),
    );
  } catch {
    return failedBeforeRefetch();
  }
  const failures: string[] = [];
  settled.forEach((result, index) => {
    if (result.status === "rejected") failures.push(active[index]!.queryKey.map(String).join("/"));
  });
  return {
    total: settled.length,
    succeeded: settled.length - failures.length,
    failed: failures.length,
    failures,
    invalidateFailed: false,
  };
}
