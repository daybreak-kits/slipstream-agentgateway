import { useCallback, useRef } from "react";
import { useSearchParams } from "react-router-dom";

import {
  parseListUrlState,
  writeListUrlState,
  type ListUrlState,
  type ListUrlStateOptions,
} from "@/lib/list-url-state";
import type { ServerSortState } from "@/lib/table-server";

export type { ListUrlState, ListUrlStateOptions };

export interface UseListUrlStateResult<F extends Record<string, string>> extends ListUrlState<F> {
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
 * 在某一版 URL 上应用一次状态变更：先按 options 解析出当前状态，交给 change 算新状态，
 * 再写回 URL（页码/每页条数复位到第 1 页由各 change 自己决定）。
 *
 * 单独导出是为了测「同一事件里连调」的语义（W13 审计次要 4）：setter 只传 change，
 * 这里的入参是写入基线而不是渲染时闭包里的旧状态。
 */
export function updateListUrlState<F extends Record<string, string>>(
  current: URLSearchParams,
  options: ListUrlStateOptions<F>,
  change: (state: ListUrlState<F>) => ListUrlState<F>,
): URLSearchParams {
  const state = parseListUrlState(current, options);
  return writeListUrlState(current, { ...change(state), offset: 0 }, options);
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

  // options 在上层都是内联字面量，每次渲染都是新对象；回调只在事件里执行，统一读 ref 里的
  // 最新值，六个 setter 的依赖就不会随每次渲染重建（W13 审计次要 5）。
  const optionsRef = useRef(options);
  optionsRef.current = options;

  // 写入基线：react-router 的函数式 setSearchParams 只把渲染时的 searchParams 交给回调，
  // 同一事件里连调两个 setter 时第二次仍从旧 URL 起算、盖掉第一次。所以基线单独记 ref，
  // 每次写入后推进；地址被外部改过（前进后退等）时以 URL 为准（W13 审计次要 4）。
  const paramsRef = useRef(searchParams);
  const writtenSearchRef = useRef(searchParams.toString());
  const searchString = searchParams.toString();
  if (searchString !== writtenSearchRef.current) {
    paramsRef.current = searchParams;
    writtenSearchRef.current = searchString;
  }

  const apply = useCallback(
    (change: (current: ListUrlState<F>) => ListUrlState<F>) => {
      const next = updateListUrlState(paramsRef.current, optionsRef.current, change);
      paramsRef.current = next;
      writtenSearchRef.current = next.toString();
      setSearchParams(next, { replace: true });
    },
    [setSearchParams],
  );

  const setFilter = useCallback(
    <K extends keyof F & string>(key: K, value: F[K]) => {
      apply((current) => ({ ...current, filters: { ...current.filters, [key]: value }, page: 1 }));
    },
    [apply],
  );

  const setFilters = useCallback(
    (values: Partial<F>) => {
      apply((current) => ({ ...current, filters: { ...current.filters, ...values }, page: 1 }));
    },
    [apply],
  );

  const setSort = useCallback(
    (sort: ServerSortState | null) => {
      apply((current) => ({ ...current, sort, page: 1 }));
    },
    [apply],
  );

  const setPage = useCallback(
    (page: number) => {
      apply((current) => ({ ...current, page: Math.max(1, Math.trunc(page)) }));
    },
    [apply],
  );

  const setPageSize = useCallback(
    (pageSize: number) => {
      apply((current) => ({ ...current, pageSize, page: 1 }));
    },
    [apply],
  );

  const clearFilters = useCallback(() => {
    apply((current) => ({
      ...current,
      filters: { ...optionsRef.current.filterDefaults },
      page: 1,
    }));
  }, [apply]);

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
