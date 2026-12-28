/**
 * 分页口径的纯函数（F20）：精确 total 与封顶估算（total_capped）是两种语义。
 *
 * - total_capped=false：total 是精确总数，末页 = ceil(total / pageSize)，越界页回夹到末页。
 * - total_capped=true：total 只是下界（后端数到 10000 就停，显示「1 万条以上」），
 *   不能把 ceil(total / pageSize) 当成末页；是否有下一页只看后端信封的 next_offset
 *   （页面转成 hasMore：next_offset=null → false，还有下一页 → true）。
 *   封顶时分页器不回夹当前深页，下一页按当前页 +1 继续；末页数字未知，不提供「末页」跳转。
 */

export type PaginationRangeItem = number | "ellipsis";

/**
 * 计算分页条上要显示的页码序列（纯函数，便于单测）。
 *
 * 规则：
 * 1. totalPages <= 7：全部页码直出，不做省略；
 * 2. 否则显示「首页 + 当前页附近 5 个连续页码 + 末页」，窗口尽量以当前页为中心：
 *    当前页靠左时窗口贴住左侧（1..5），靠右时贴住右侧，其余情况当前页居中（current-2 .. current+2）；
 * 3. 只有窗口与首页 / 末页之间「还隔着至少一页」时才插入 "ellipsis"，
 *    所以省略号永远不会和相邻页码重复（例如 totalPages=9、current=2 时不会出现 1 … 2）；
 * 4. 入参越界会被夹取：current 夹到 [1, totalPages]，totalPages < 1 视作 1。
 *
 * 例：totalPages=737，current=1   -> [1, 2, 3, 4, 5, "ellipsis", 737]
 *     totalPages=737，current=368 -> [1, "ellipsis", 366, 367, 368, 369, 370, "ellipsis", 737]
 *     totalPages=737，current=737 -> [1, "ellipsis", 733, 734, 735, 736, 737]
 */
export function paginationRange(current: number, totalPages: number): PaginationRangeItem[] {
  const lastPage = Math.max(1, Math.floor(totalPages) || 1);
  const currentPage = Math.min(Math.max(1, Math.floor(current) || 1), lastPage);

  if (lastPage <= 7) {
    return Array.from({ length: lastPage }, (_, index) => index + 1);
  }

  const start = Math.max(1, Math.min(currentPage - 2, lastPage - 4));
  const end = start + 4;
  const items: PaginationRangeItem[] = [];

  if (start > 1) {
    items.push(1);
    if (start > 2) items.push("ellipsis");
  }

  for (let item = start; item <= end; item += 1) items.push(item);

  if (end < lastPage) {
    if (end < lastPage - 1) items.push("ellipsis");
    items.push(lastPage);
  }

  return items;
}

export interface PaginationInput {
  /** 当前页，从 1 开始。 */
  page: number;
  /** 每页行数。 */
  pageSize: number;
  /** 后端返回的 total；封顶时只是下界。 */
  total: number;
  /** 后端总数封顶（total_capped）：total 表示「不少于」。 */
  totalCapped?: boolean;
  /**
   * 后端是否还有下一页（next_offset !== null）。
   * 封顶时这是判断末页的唯一依据；undefined 表示响应未到/未知，不能当成末页。
   */
  hasMore?: boolean;
}

export interface PaginationView {
  /** total 是否是精确总数。 */
  exact: boolean;
  /** 当前页；精确模式越界时回夹到末页，封顶模式保持真实深页。 */
  currentPage: number;
  /** 由 total 算出的页数；封顶时只是页数下界，不是精确末页。 */
  estimatedTotalPages: number;
  /** 页码序列覆盖到的上界：精确模式是总页数，封顶模式取估算页数与当前页的较大值。 */
  rangeTotalPages: number;
  atFirst: boolean;
  atLast: boolean;
  canGoNext: boolean;
  canGoLast: boolean;
  /** 「第 x / y 页」或封顶时的「第 x 页」（不把下界页数写成精确分母）。 */
  pageStatus: string;
}

function safePageSize(pageSize: number): number {
  const value = Math.floor(pageSize);
  return Number.isFinite(value) && value >= 1 ? value : 1;
}

function safeRequestedPage(page: number): number {
  const value = Math.floor(page);
  return Number.isFinite(value) && value >= 1 ? value : 1;
}

/** 把页码、每页条数、total 与封顶标记解析成分页器状态。 */
export function resolvePagination(input: PaginationInput): PaginationView {
  const pageSize = safePageSize(input.pageSize);
  const total = Number.isFinite(input.total) ? Math.max(0, input.total) : 0;
  const estimatedTotalPages = Math.max(1, Math.ceil(total / pageSize));
  const requestedPage = safeRequestedPage(input.page);
  const exact = input.totalCapped !== true;

  if (exact) {
    const currentPage = Math.min(requestedPage, estimatedTotalPages);
    const atFirst = currentPage <= 1;
    const atLast = currentPage >= estimatedTotalPages;
    return {
      exact: true,
      currentPage,
      estimatedTotalPages,
      rangeTotalPages: estimatedTotalPages,
      atFirst,
      atLast,
      canGoNext: !atLast,
      canGoLast: !atLast,
      pageStatus: "第 " + currentPage + " / " + estimatedTotalPages + " 页",
    };
  }

  const currentPage = requestedPage;
  const atFirst = currentPage <= 1;
  // 封顶时 total 不可当末页：只有后端明确 next_offset=null（hasMore=false）才是末页。
  const atLast = input.hasMore === false;
  return {
    exact: false,
    currentPage,
    estimatedTotalPages,
    rangeTotalPages: Math.max(estimatedTotalPages, currentPage),
    atFirst,
    atLast,
    canGoNext: !atLast,
    canGoLast: false,
    pageStatus: "第 " + currentPage + " 页",
  };
}

/**
 * 请求目标页 → 实际可去的页码。
 * 精确模式仍夹在 [1, 总页数]；封顶模式只保底到 1，不越过已知末页（hasMore=false 时当前页即末页），
 * 未知末页时允许继续输入更深页码。
 */
export function paginationTarget(input: PaginationInput, requestedPage: number): number {
  const view = resolvePagination(input);
  if (Number.isNaN(requestedPage)) return view.currentPage;
  const pageSize = safePageSize(input.pageSize);
  if (!view.exact) {
    if (view.atLast) return Math.min(Math.max(1, Math.trunc(requestedPage)), view.currentPage);
    const upper = Math.floor(Number.MAX_SAFE_INTEGER / pageSize);
    const target = Number.isFinite(requestedPage)
      ? Math.trunc(requestedPage)
      : Number.MAX_SAFE_INTEGER;
    return Math.min(Math.max(1, target), Math.max(view.currentPage, upper));
  }
  const target = Number.isFinite(requestedPage) ? Math.trunc(requestedPage) : Number.MAX_SAFE_INTEGER;
  return Math.min(Math.max(1, target), view.rangeTotalPages);
}
