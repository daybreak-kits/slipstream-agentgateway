/** 用户平台 typed operations 的公共类型。 */

/** 单次操作的调用选项：signal 透传（react-query 换 key 自动取消旧请求）；timeoutMs=0 表示不设超时（流式用）。 */
export interface OperationOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** 列表总数封顶（票 52 / W3）：使用日志、账本这类大表数到 1 万就停，total 的含义变为「不少于」。 */
export const LIST_TOTAL_CAP = 10_000;

/** 列表默认每页条数：与后端 PAGE_SIZE_TIERS 的默认档一致。 */
export const DEFAULT_LIST_PAGE_SIZE = 50;

/**
 * 列表信封（W3 甲-2 的统一响应）：每个列表接口都回这个形状。
 *
 * total 是总数（封顶时是 1 万）；total_capped 为真表示「不少于 total」；
 * next_offset 是下一页起点，没有下一页时是 null（输入即搜索的下拉靠它翻页）。
 */
// The generated contract also emits concrete ListEnvelope_<Model>_ aliases; this
// generic stays the single type the adapters use (same four fields, so the two
// shapes are interchangeable at the call sites).
export interface ListEnvelope<T> {
  items: T[];
  total: number;
  total_capped: boolean;
  next_offset: number | null;
}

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

/** 空信封：没有数据且没有下一页。 */
export function emptyListEnvelope<T>(): ListEnvelope<T> {
  return { items: [], total: 0, total_capped: false, next_offset: null };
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

function compareValues(left: unknown, right: unknown): number {
  const leftEmpty = left === undefined || left === null;
  const rightEmpty = right === undefined || right === null;
  if (leftEmpty && rightEmpty) return 0;
  if (leftEmpty) return 1;
  if (rightEmpty) return -1;
  if (typeof left === "number" && typeof right === "number") return left - right;
  if (typeof left === "boolean" && typeof right === "boolean") return Number(left) - Number(right);
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 按「列名.方向」稳定排序：同值保持原顺序（账本同毫秒多行不跳动）。 */
function sortRows<T>(rows: T[], sort: string): T[] {
  const [rawColumn, rawDirection] = sort.split(".");
  const column = rawColumn ?? "";
  const direction = rawDirection === "desc" ? -1 : 1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      const a = (left.row as Record<string, unknown>)[column];
      const b = (right.row as Record<string, unknown>)[column];
      const compared = compareValues(a, b);
      return compared === 0 ? left.index - right.index : compared * direction;
    })
    .map((entry) => entry.row);
}

/**
 * 内存适配器按服务端语义取一页（票 52）：关键词、排序、翻页、总数封顶都在这里，
 * 与 HTTP 适配器的行为保持同一口径。searchText 指定关键词匹配的文本列，缺省用整行 JSON。
 */
export function paginateRows<T>(
  rows: T[],
  query: ListQuery = {},
  searchText?: (row: T) => string,
): ListEnvelope<T> {
  const keyword = query.q?.trim().toLowerCase() ?? "";
  const filtered = keyword
    ? rows.filter((row) => {
        const text = searchText ? searchText(row) : JSON.stringify(row);
        return text.toLowerCase().includes(keyword);
      })
    : rows;
  const sorted = query.sort ? sortRows(filtered, query.sort) : filtered;
  const total = Math.min(sorted.length, LIST_TOTAL_CAP);
  const offset = Math.max(0, query.offset ?? 0);
  const pageSize = Math.max(1, query.pageSize ?? DEFAULT_LIST_PAGE_SIZE);
  const items = sorted.slice(offset, offset + pageSize);
  const consumed = offset + items.length;
  return {
    items,
    total,
    total_capped: sorted.length > LIST_TOTAL_CAP,
    next_offset: consumed < total ? consumed : null,
  };
}
