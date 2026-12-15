/**
 * 有限集合筛选的命中数量查询（W13 票 103 / 规范 6.7）。
 *
 * 计数和列表分开请求：列表不等计数，计数失败/未到也照常显示列表，只是选项后面
 * 不出现数字。缓存口径用列表档（计数随筛选变化，和列表同一个时效）。
 * 例外：日志页的计数随列表响应一起返回（票 147，pages/logs.tsx），不走这个 hook。
 */

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import type { FilterCounts } from "./control-plane/operations/filter-counts";
import {
  lookupFilterCounts,
  UNKNOWN_FILTER_COUNTS,
  type FilterCountLookup,
} from "./filter-counts";
import { queryOptions } from "./query-options";

export interface FilterCountsSource {
  /** 计数请求的缓存键：必须包含参与计数的其余筛选（不含本维度）。 */
  queryKey: readonly unknown[];
  load: () => Promise<FilterCounts>;
  /** 计数只在该列表视图可见时请求（如用户页签切到树视图就不必查）。 */
  enabled?: boolean;
}

export function useFilterCounts(source: FilterCountsSource): FilterCountLookup {
  const { data } = useQuery({
    queryKey: [...source.queryKey],
    queryFn: source.load,
    enabled: source.enabled ?? true,
    ...queryOptions.list(),
  });
  return useMemo(
    () => (data === undefined ? UNKNOWN_FILTER_COUNTS : lookupFilterCounts(data.groups)),
    [data],
  );
}
