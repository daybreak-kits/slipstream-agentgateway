/** 表格服务端模式（票 52）的纯函数与分页对象拼装：排序状态、页码口径，便于 node 单测。 */
import type { ReactNode } from "react";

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

/**
 * 分页模式：client 在当前数据里切页；server 只展示当前页，翻页/换档位交给调用方。
 * 类型放在这里（与拼装函数同一处），页面拼 serverPaging 与表格读它用的是同一个契约。
 */
export type DataTablePaging =
  | { mode: "client" }
  | {
      mode: "server";
      offset: number;
      pageSize: number;
      total: number;
      /** 后端封顶（票 52）：总数数到 1 万就停，分页条显示「1 万条以上」。 */
      totalCapped?: boolean;
      /**
       * 后端是否还有下一页（信封 next_offset !== null，F20）。封顶列表的 total 只是下界，
       * 末页只能由它判断；undefined 表示响应未到/未知，不当成末页。
       */
      hasMore?: boolean;
      onOffsetChange: (offset: number) => void;
      onPageSizeChange: (pageSize: number) => void;
      /** 服务端排序：只展示当前排序方向，点表头把新状态交回页面（页面再发请求）。 */
      sort?: ServerSortState | null;
      onSortChange?: (sort: ServerSortState | null) => void;
      /** 允许点击排序的列 id（不在后端清单里的列点了会 422，所以必须显式列出）。 */
      sortableColumns?: string[];
      /** 服务端搜索：受控值 + 防抖回调；页面负责把关键词放进请求并重置 offset。 */
      search?: string;
      onSearchChange?: (query: string) => void;
      searchPlaceholder?: string;
      /**
       * 搜索框伸展填满工具条剩余宽度（默认限宽 max-w-64），上限 max-w-3xl(48rem)——
       * 规范 4.4/14.4：外壳流式后单行控件也要有上限，2560 下不许拉成 2000px 长条。
       */
      searchGrow?: boolean;
      /** 页面自己的筛选控件（下拉/时间范围等）：变化后由页面发请求，表格只负责摆位。 */
      toolbar?: ReactNode;
      /** 工具条右端的页面主操作（如「新建密钥」、批量操作条）：与列设置同排靠右。 */
      toolbarEnd?: ReactNode;
      /** 除搜索框外还有生效中的筛选：当前页为空且它为真时，空态说「没有匹配」而不是「暂无数据」。 */
      hasActiveFilters?: boolean;
    };

/** server 模式分页对象里除判别式以外的全部字段（页面拼装时只写这些）。 */
export type ServerPagingFields = Omit<Extract<DataTablePaging, { mode: "server" }>, "mode">;

/**
 * 翻页来源二选一：给页码（1 起，表格负责换算 offset），或直接给 offset 回调
 * （页面自己维护 offset 的列表用）。offset ↔ 页码的换算是全站唯一一处。
 */
type ServerPagingPageSource =
  | {
      /** 页码（1 起）变化：换算成表格需要的 offset。 */
      onPageChange: (page: number) => void;
      onOffsetChange?: never;
    }
  | {
      /** 直接接收 offset（页面自己按 offset 取数）。 */
      onOffsetChange: (offset: number) => void;
      onPageChange?: never;
    };

export type ServerPagingOptions = Omit<ServerPagingFields, "onOffsetChange"> &
  ServerPagingPageSource;

/**
 * DataTable 服务端分页对象的唯一拼装点：判别式、offset ↔ 页码换算只在这里写一次，
 * 页面只给自己的取数状态与回调（票 193）。
 */
export function serverPaging(options: ServerPagingOptions): DataTablePaging {
  const { onPageChange, onOffsetChange, ...fields } = options;
  const offsetChange =
    onOffsetChange !== undefined
      ? onOffsetChange
      : (offset: number) => onPageChange?.(serverPageIndex(offset, fields.pageSize) + 1);
  return { mode: "server", ...fields, onOffsetChange: offsetChange };
}

/** 列表信封 → 是否还有下一页：只有 next_offset=null 才是末页；无响应时为未知（undefined）。 */
export function hasMoreFromNextOffset(
  envelope: { next_offset: number | null } | null | undefined,
): boolean | undefined {
  if (!envelope) return undefined;
  return envelope.next_offset !== null;
}

/**
 * 精确 total 列表的末页页码；封顶列表（total_capped=true）或响应未到时返回 null。
 * 页面只在拿到非 null 时把越界页码夹回末页（F20：封顶 total 只是下界，不能回夹深页）。
 */
export function exactLastPage(
  envelope: { total: number; total_capped: boolean } | null | undefined,
  pageSize: number,
): number | null {
  if (!envelope || envelope.total_capped) return null;
  return Math.max(1, Math.ceil(Math.max(0, envelope.total) / Math.max(1, pageSize)));
}
