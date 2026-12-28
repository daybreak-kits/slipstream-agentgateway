import { LIST_TOTAL_CAP, type ListEnvelope as ContractListEnvelope } from "@/generated/contract";

/** 用户平台 typed operations 的公共类型。 */

/** 单次操作的调用选项：signal 透传（react-query 换 key 自动取消旧请求）；timeoutMs=0 表示不设超时（流式用）。 */
export interface OperationOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * 列表总数封顶（票 52 / W3）：使用日志、账本这类大表数到上限就停，total 的含义变为「不少于」。
 * 数字真源在 api/src/l04_repo/paging.py（TOTAL_CAP），经 api/scripts/gen_ts.py 下发（票 189）。
 */
export { LIST_TOTAL_CAP };

/**
 * 列表信封（W3 甲-2 的统一响应）：每个列表接口都回这个形状。
 *
 * total 是总数（封顶时是 1 万）；total_capped 为真表示「不少于 total」；
 * next_offset 是下一页起点，没有下一页时是 null（输入即搜索的下拉靠它翻页）。
 * 封顶时 total 只是下界，不能拿来算精确末页：是否还有下一页/末页只认 next_offset
 * （前端统一口径见 lib/pagination.ts 与 lib/table-server.ts 的 exactLastPage/hasMoreFromNextOffset）。
 */
// The envelope shape is contract-owned: gen_ts folds the backend's generic list envelope
// into `ListEnvelope<T>` (see api/src/l06_api/list_support.py). This alias is what the
// operations layer imports so call sites do not depend on the generated module directly.
export type ListEnvelope<T> = ContractListEnvelope<T>;

/**
 * 列表请求参数（W3 甲-2 的统一口径）：page_size / offset / q / sort / 各资源自己的筛选。
 * filters 的键原样进 query，由各资源的接口说明定义。
 */
export interface ListQuery {
  pageSize?: number;
  offset?: number;
  q?: string;
  sort?: string;
  filters?: Record<string, string | number | boolean | null | undefined>;
}

/** 裸数组 → 信封；已是信封则补齐缺省字段（旧接口只回 {items,total}）。 */
export function unwrapList<T>(payload: T[] | Partial<ListEnvelope<T>>): ListEnvelope<T> {
  if (Array.isArray(payload)) {
    return {
      items: payload,
      total: payload.length,
      total_capped: false,
      next_offset: null,
    };
  }
  const items = Array.isArray(payload.items) ? payload.items : [];
  return {
    items,
    total: typeof payload.total === "number" ? payload.total : items.length,
    total_capped: payload.total_capped === true,
    next_offset: typeof payload.next_offset === "number" ? payload.next_offset : null,
  };
}

/** 计数请求参数 → query 串：只有关键词 + 目标维度认得的 snake_case 过滤。 */
export interface FilterCountsQueryArgs {
  q?: string;
  filters?: ListQuery["filters"];
}

export function filterCountsQueryString(query?: FilterCountsQueryArgs): string {
  const params = new URLSearchParams();
  const keyword = query?.q?.trim();
  if (keyword) params.set("q", keyword);
  for (const [key, value] of Object.entries(query?.filters ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text === "" ? "" : "?" + text;
}

/** 列表请求参数 → query 串（空参数返回空串）；筛选值 false 也保留。 */
export function listQueryString(query?: ListQuery): string {
  const params = new URLSearchParams();
  if (query?.pageSize) params.set("page_size", String(query.pageSize));
  if (query?.offset) params.set("offset", String(query.offset));
  const keyword = query?.q?.trim();
  if (keyword) params.set("q", keyword);
  if (query?.sort) params.set("sort", query.sort);
  for (const [key, value] of Object.entries(query?.filters ?? {})) {
    if (value === undefined || value === null) continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text === "" ? "" : "?" + text;
}
