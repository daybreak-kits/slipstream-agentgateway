import { useQuery } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";

import { controlPlane } from "@/lib/control-plane";

/**
 * 价目页共享 query key：改价/导入后统一失效。key 与模型管理、日志等页面保持同源，
 * 让价目变化直接刷掉它们的缓存（价目是派生值的单一真相源，ADR-020）。
 */
export const pricingKeys = {
  upstreamModels: ["upstream-models"] as const,
  upstreams: ["upstreams"] as const,
  publicPrices: ["public-model-prices"] as const,
  publicModels: ["public-models"] as const,
};

/** 价目写路径（行内保存 / 批量改价 / JSON 导入 / 缓存价新版本）成功后统一失效。 */
export async function invalidatePricing(queryClient: QueryClient): Promise<void> {
  await Promise.all(
    Object.values(pricingKeys).map((key) => queryClient.invalidateQueries({ queryKey: key })),
  );
}

export function useUpstreams(enabled: boolean) {
  return useQuery({
    queryKey: pricingKeys.upstreams,
    queryFn: async () => (await controlPlane.upstreams.list()).items,
    enabled,
  });
}

/**
 * 公开模型售价（票 53 后端补口）：传当前页公开模型 id 只取这一页的价格，
 * 不再整包拉全量 map；ids 上限 200，与表格页大小上限一致。
 */
export function usePublicPrices(enabled: boolean, ids?: string[]) {
  const idKey = ids && ids.length > 0 ? [...ids].sort().join(",") : "";
  return useQuery({
    queryKey: [...pricingKeys.publicPrices, idKey],
    queryFn: async () =>
      (
        await controlPlane.prices.publicModelPrices(
          idKey === ""
            ? { pageSize: 200 }
            : { pageSize: 200, filters: { ids: idKey } },
        )
      ).items,
    enabled: enabled && idKey !== "",
  });
}
