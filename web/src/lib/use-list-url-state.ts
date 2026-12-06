import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";

import {
  parseListUrlState,
  writeListUrlState,
  type ListUrlState,
  type ListUrlStateOptions,
} from "@/lib/list-url-state";
import type { ServerSortState } from "@/lib/table-server";

export type { ListUrlState, ListUrlStateOptions };

export interface UseListUrlStateResult<F extends Record<string, string>>
  extends ListUrlState<F> {
  /** 改一个筛选条件（自动回到第 1 页，避免第 3 页筛完只剩 1 页）。 */
  setFilter: <K extends keyof F & string>(key: K, value: F[K]) => void;
  /** 一次改多个筛选条件（如筛选栏整体应用）。 */
  setFilters: (values: Partial<F>) => void;
  setSort: (sort: ServerSortState | null) => void;
  setPage: (page: number) => void;
  setPageSize: (pageSize: number) => void;
  /** 清除全部筛选条件并回到第 1 页（保留排序与每页条数）。 */
  clearFilters: () => void;
}

/**
 * 列表页 URL 状态 hook（W13 票 92，规范 13）：读写都经 list-url-state 的纯函数，
 * 写 URL 用 replace（筛选/翻页不把浏览器历史塞满），并保留 use-page-tab 的 ?tab=。
 *
 * 筛选、排序、每页条数变化时页码重置为 1；offset 由页码换算，页面直接传给 DataTable。
 * 断言强度优先用渲染行为：见 use-list-url-state.test.ts。
 */
export function useListUrlState<F extends Record<string, string>>(
  options: ListUrlStateOptions<F>,
): UseListUrlStateResult<F> {
  const [searchParams, setSearchParams] = useSearchParams();
  const state = parseListUrlState(searchParams, options);

  const apply = useCallback(
    (next: Omit<ListUrlState<F>, "offset">) => {
      setSearchParams((current) => writeListUrlState(current, { ...next, offset: 0 }, options), {
        replace: true,
      });
    },
    [options, setSearchParams],
  );

  const setFilter = useCallback(
    <K extends keyof F & string>(key: K, value: F[K]) => {
      apply({ filters: { ...state.filters, [key]: value }, sort: state.sort, page: 1, pageSize: state.pageSize });
    },
    [apply, state],
  );

  const setFilters = useCallback(
    (values: Partial<F>) => {
      apply({ filters: { ...state.filters, ...values }, sort: state.sort, page: 1, pageSize: state.pageSize });
    },
    [apply, state],
  );

  const setSort = useCallback(
    (sort: ServerSortState | null) => {
      apply({ filters: state.filters, sort, page: 1, pageSize: state.pageSize });
    },
    [apply, state],
  );

  const setPage = useCallback(
    (page: number) => {
      apply({ filters: state.filters, sort: state.sort, page: Math.max(1, Math.trunc(page)), pageSize: state.pageSize });
    },
    [apply, state],
  );

  const setPageSize = useCallback(
    (pageSize: number) => {
      apply({ filters: state.filters, sort: state.sort, page: 1, pageSize });
    },
    [apply, state],
  );

  const clearFilters = useCallback(() => {
    apply({ filters: { ...options.filterDefaults }, sort: state.sort, page: 1, pageSize: state.pageSize });
  }, [apply, options.filterDefaults, state.pageSize, state.sort]);

  return {
    ...state,
    setFilter,
    setFilters,
    setSort,
    setPage,
    setPageSize,
    clearFilters,
  };
}
