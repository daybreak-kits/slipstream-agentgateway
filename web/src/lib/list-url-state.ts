import { serverSortParam, type ServerSortState } from "@/lib/table-server";

/**
 * 列表页 URL 状态（W13 票 92，规范 13「URL 即状态」）：
 * 筛选、排序、页码、每页条数都写进 URL query，刷新/分享/前进后退都还原同一视图；
 * 与 use-page-tab 的 ?tab= 并存（写回时基于当前 query 复制，不动其它参数）。
 *
 * 参数口径（页面自定义筛选键照页面自己的名字，如 q、status）：
 * - 筛选：键 = 页面筛选键；等于默认值时不写进 URL。
 * - 排序：sort=列id.方向（asc / desc），与后端 serverSortParam 同一口径。
 * - 页码：page=1 起的页码；第 1 页不写进 URL。
 * - 每页条数：pageSize=档位值；默认档位不写进 URL。
 *
 * 非法值（未知枚举、未知排序列、非法方向、非正整数页码、不在档位的条数）一律回落默认，
 * 避免分享出去的链接把页面带进空列表或 422。
 */

/** 页码参数名（1 起）。 */
export const LIST_PAGE_PARAM = "page";
/** 每页条数参数名（档位值，见分页组件 PAGE_SIZE_OPTIONS）。 */
export const LIST_PAGE_SIZE_PARAM = "pageSize";
/** 排序参数名（列id.方向）。 */
export const LIST_SORT_PARAM = "sort";

/**
 * 默认每页条数（规范 6.7「默认选 50」）：档位第一项是 25，不能拿它当默认；
 * 与后端 `api/src/l06_api/deps.py` 的 DEFAULT_PAGE_SIZE 保持一致。
 */
export const DEFAULT_LIST_PAGE_SIZE = 50;

export interface ListUrlStateOptions<F extends Record<string, string>> {
  /** 筛选键与默认值：键同时是 URL 参数名，值等于默认值时 URL 省略。 */
  filterDefaults: F;
  /** 枚举型筛选的合法取值（如状态）；未列出的键接受任意字符串（如搜索词）。 */
  filterValues?: Partial<Record<keyof F, readonly string[]>>;
  /** 每页条数档位，读 URL 时不在档位里的值回落默认。 */
  pageSizeOptions: readonly number[];
  /** 默认每页条数；缺省取 DEFAULT_LIST_PAGE_SIZE（50，规范 6.7）。 */
  defaultPageSize?: number;
  /** 可排序列 id；不在清单里的排序视为非法（后端会 422），回落未排序。 */
  sortableColumns?: readonly string[];
}

export interface ListUrlState<F extends Record<string, string>> {
  filters: F;
  sort: ServerSortState | null;
  /** 1 起的页码。 */
  page: number;
  pageSize: number;
  /** 后端分页用的偏移量：(page - 1) * pageSize。 */
  offset: number;
}

function parseSortParam(
  raw: string | null,
  sortableColumns?: readonly string[],
): ServerSortState | null {
  if (!raw) return null;
  const separator = raw.lastIndexOf(".");
  if (separator <= 0) return null;
  const columnId = raw.slice(0, separator);
  const direction = raw.slice(separator + 1);
  if (direction !== "asc" && direction !== "desc") return null;
  if (sortableColumns !== undefined && !sortableColumns.includes(columnId)) return null;
  return { columnId, direction };
}

function parsePage(raw: string | null): number {
  if (!raw) return 1;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : 1;
}

function resolveDefaultPageSize(options: ListUrlStateOptions<Record<string, string>>): number {
  return options.defaultPageSize ?? DEFAULT_LIST_PAGE_SIZE;
}

/** URL → 列表状态；缺省与非法值回落默认（默认筛选值、未排序、第 1 页、默认档位）。 */
export function parseListUrlState<F extends Record<string, string>>(
  params: URLSearchParams,
  options: ListUrlStateOptions<F>,
): ListUrlState<F> {
  const filters = {} as F;
  for (const key of Object.keys(options.filterDefaults) as Array<keyof F & string>) {
    const fallback = options.filterDefaults[key] ?? "";
    const raw = params.get(key);
    const value = raw ?? fallback;
    const allowed = options.filterValues?.[key];
    filters[key] = (allowed && !allowed.includes(value) ? fallback : value) as F[keyof F & string];
  }

  const sort = parseSortParam(params.get(LIST_SORT_PARAM), options.sortableColumns);
  const page = parsePage(params.get(LIST_PAGE_PARAM));
  const defaultPageSize = resolveDefaultPageSize(options);
  const rawPageSize = params.get(LIST_PAGE_SIZE_PARAM);
  const parsedPageSize = rawPageSize === null ? defaultPageSize : Number(rawPageSize);
  const pageSize = options.pageSizeOptions.includes(parsedPageSize)
    ? parsedPageSize
    : defaultPageSize;

  return { filters, sort, page, pageSize, offset: (page - 1) * pageSize };
}

/** 列表状态 → URL：等于默认的键删除，其它参数（?tab= 等）原样保留。 */
export function writeListUrlState<F extends Record<string, string>>(
  current: URLSearchParams,
  state: ListUrlState<F>,
  options: ListUrlStateOptions<F>,
): URLSearchParams {
  const next = new URLSearchParams(current);

  for (const key of Object.keys(options.filterDefaults) as Array<keyof F & string>) {
    const fallback = options.filterDefaults[key] ?? "";
    const value = state.filters[key] ?? fallback;
    if (value === fallback) next.delete(key);
    else next.set(key, value);
  }

  const sortParam = serverSortParam(state.sort);
  if (sortParam) next.set(LIST_SORT_PARAM, sortParam);
  else next.delete(LIST_SORT_PARAM);

  if (state.page > 1) next.set(LIST_PAGE_PARAM, String(state.page));
  else next.delete(LIST_PAGE_PARAM);

  const defaultPageSize = resolveDefaultPageSize(options);
  if (state.pageSize === defaultPageSize) next.delete(LIST_PAGE_SIZE_PARAM);
  else next.set(LIST_PAGE_SIZE_PARAM, String(state.pageSize));

  return next;
}
