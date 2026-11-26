/** 表格服务端模式（票 52）的纯函数：排序状态与页码口径，便于 node 单测。 */

/** 服务端排序状态：columnId 是表格列 id，页面自行映射成后端的排序列名。 */
export interface ServerSortState {
  columnId: string;
  direction: "asc" | "desc";
}

/** 点表头：未排序 → 升序 → 降序 → 取消；换一列从升序开始。 */
export function nextServerSort(
  current: ServerSortState | null | undefined,
  columnId: string,
): ServerSortState | null {
  if (!current || current.columnId !== columnId) return { columnId, direction: "asc" };
  return current.direction === "asc" ? { columnId, direction: "desc" } : null;
}

/** 排序状态 → 后端口径的 sort 参数（「列名.方向」）；未排序返回 undefined。 */
export function serverSortParam(sort: ServerSortState | null | undefined): string | undefined {
  return sort ? sort.columnId + "." + sort.direction : undefined;
}

/** offset 换算成 0 起的页下标；页大小异常时不除零。 */
export function serverPageIndex(offset: number, pageSize: number): number {
  return Math.floor(Math.max(0, offset) / Math.max(1, pageSize));
}
