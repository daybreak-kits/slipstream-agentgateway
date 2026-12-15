import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { ListFilter, Settings2 } from "lucide-react";

import { PageToolbar } from "@/components/governance/panel";
import { ACTION_ICONS } from "@/lib/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { PAGE_SIZE_OPTIONS, Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { SortIndicator } from "@/components/ui/sort-indicator";
import { Table, TableWrap, TD, TH, THead, TR } from "@/components/ui/table";
import {
  readHiddenColumns,
  writeHiddenColumns,
  type ColumnSettingsLegacy,
} from "@/lib/column-settings";
import {
  ACTION_CELL_WRAPPER_CLASS,
  FOCUSED_ROW_CLASS,
  FOCUSED_ROW_SELECTOR,
  FOCUSED_ROW_STYLE,
  focusedRowProps,
  rowToneClass,
  rowToneTrStyle,
  STABLE_ACTION_CELL_WRAPPER_CLASS,
  tableColumnCellClass,
  tableColumnHeaderClass,
  tableColumnWidthStyle,
  TWO_LINE_ROW_CLASS,
  type TableColumn,
  type TableColumnLayoutMeta,
  type TableColumnSpec,
  type TableRowHeight,
  type TableRowTone,
} from "@/lib/table-columns";
import { partitionClosedLast } from "@/lib/table-order";
import { nextServerSort, serverPageIndex as pageIndexOf } from "@/lib/table-server";
import { cn } from "@/lib/utils";

/** 稳定的空数据引用：`data ?? []` 每次渲染都会新建数组，会让 TanStack Table
 * 的行模型 memo 每次都判定「数据变了」，进而触发 _autoResetPageIndex 排微任务
 * 重置页码 → setState → 再渲染 → 再新建数组的同步死循环（真实浏览器卡死）。 */
const EMPTY_ROWS: never[] = [];

/** 单元格/表头渲染函数。 */
type CellRenderer = (context: unknown) => ReactNode;

/** 与 TanStack 列 id 同口径解析列定义 id（table-core createColumn）：
 * 显式 id 优先，其次 accessorKey（"." 置换为 "_"），再次字符串表头；accessorFn 无 id 会被 TanStack 拒绝。 */
function columnDefId(def: unknown, index: number): string {
  const d = def as { id?: unknown; accessorKey?: unknown; header?: unknown };
  if (typeof d.id === "string" && d.id.length > 0) return d.id;
  if (typeof d.accessorKey === "string" && d.accessorKey.length > 0) {
    return typeof String.prototype.replaceAll === "function"
      ? d.accessorKey.replaceAll(".", "_")
      : d.accessorKey.replace(/\./g, "_");
  }
  if (typeof d.header === "string" && d.header.length > 0) return d.header;
  return String(index);
}

/** 列定义里的 cell/header 通常是页面里新建的行内箭头函数：每次渲染身份都变。
 * flexRender 会把函数当作组件类型渲染，函数身份一变 React 就卸载并重建整个单元格子树——
 * 单元格里的输入框会在每次输入时被替换（价目管理的成本单价输入框因此每敲一个字符就丢焦点，
 * 没法连续输入）。这里按「用途 + 列 id」缓存稳定的包装组件，内部始终调用最新的列定义，
 * 从而让 React 只更新内容、不重建 DOM。
 * 缓存键与查找都用列 id，不用可见列下标：column.getIndex() 取的是可见列下标，
 * 隐藏列后其后所有列的下标整体前移，按下标取列定义会让这些列渲染到别的列的内容
 * （W4-A1 冒烟实测：隐藏「最近探测」后操作列整列渲染成探测列）。 */
function stableColumnRenderer(
  cache: Map<string, CellRenderer>,
  latestColumns: { current: unknown[] },
  kind: "header" | "cell",
  columnId: string,
): CellRenderer {
  const cacheKey = kind + ":" + columnId;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const renderer: CellRenderer = (context) => {
    const index = latestColumns.current.findIndex((def, i) => columnDefId(def, i) === columnId);
    const column =
      index >= 0
        ? (latestColumns.current[index] as Record<string, unknown> | undefined)
        : undefined;
    const render = column ? column[kind] : undefined;
    if (typeof render === "function") return (render as CellRenderer)(context);
    if (render !== undefined && render !== null) return render as ReactNode;
    // W6 ticket 10：列没有自定义 cell 时回退 TanStack 默认行为——渲染 accessor 取到的值，
    // 不再整列空白（配置版本「操作人」就是只有 accessorKey + header 的列）。
    if (kind === "cell") {
      const value = (context as { getValue?: () => unknown }).getValue?.();
      if (value == null || typeof value === "object") return null;
      return value as ReactNode;
    }
    return null;
  };
  cache.set(cacheKey, renderer);
  return renderer;
}

/** 默认隐藏列为空时的稳定引用：不让内联数组每次渲染都变成新值。 */
const EMPTY_HIDDEN_COLUMNS: string[] = [];

/**
 * 列定义适配（票 182）：DataTable 的页面列按 TanStack 的 ColumnDef 写，这里把它折成三套表格
 * 共用的 TableColumnSpec（键 / 标题 / 是否可隐藏 / 是否可排序 / 排序取值 / 对齐 / 冻结 / 宽度）。
 * 列设置菜单与列显隐只认这一套字段，页面调用不变；列显隐存储走 lib/column-settings。
 */
function toTableColumnSpec<T>(
  def: ColumnDef<T, unknown>,
  key: string,
  columnLabels?: Record<string, string>,
): TableColumnSpec<T> {
  const meta = def.meta as DataTableMeta | undefined;
  const header = def.header;
  const label =
    meta?.label ??
    columnLabels?.[key] ??
    (typeof header === "string" && header.length > 0 ? header : undefined);
  return {
    key,
    label,
    hideable: meta?.hideable,
    // TanStack 的 enableSorting 缺省为「可排」；服务端模式的排序列清单由页面另给。
    sortable: def.enableSorting !== false,
    // 服务端排序的列名：列声明的 sortKey 优先（列 id 与后端字段不同名时用它），缺省用列 id。
    sortKey: meta?.sortKey ?? key,
    align: meta?.align,
    numeric: meta?.numeric,
    sticky: meta?.sticky,
    className: meta?.className,
    headerClassName: meta?.headerClassName,
    width: meta?.width,
  };
}
/**
 * 列定义两种形态（票 185，三套表格合并）：页面可以直接写 TableColumn（key/label/cell，模型表与
 * 价目表原来就这么写），也可以继续写 TanStack 的 ColumnDef。这里把前者折成后者，表格内部只认
 * 一种列，排序/列显隐/单元格包装都走同一条路。
 */
function isPlainColumn<T>(def: ColumnDef<T, unknown> | TableColumn<T>): def is TableColumn<T> {
  return "key" in def && "cell" in def;
}

/** TableColumn → ColumnDef：id 取 key（列显隐、服务端排序列名都按它），align/sticky/width 等进 meta。 */
function toColumnDef<T>(def: ColumnDef<T, unknown> | TableColumn<T>): ColumnDef<T, unknown> {
  if (!isPlainColumn(def)) return def;
  const plain = def;
  const sortValue = plain.sortValue;
  const meta: DataTableMeta = {
    label: plain.label,
    hideable: plain.hideable,
    align: plain.align,
    numeric: plain.numeric,
    sticky: plain.sticky,
    // 服务端排序的列名必须一起折进来：漏掉它，列 id 与后端排序字段不同名的列（价目表模型列
    // key=model / 后端字段=name）在服务端排序判定里永远命中不了，表头点不动（票 185 回归）。
    sortKey: plain.sortKey,
    // 标识列标记必须一起折进来：漏掉它，第一列就没有窄屏列宽上限（375 实测 268px，把其它列挤出屏）。
    identifier: plain.identifier,
    className: plain.className,
    headerClassName: plain.headerClassName,
    width: plain.width,
  };
  return {
    id: plain.key,
    header: () => plain.header ?? plain.label,
    cell: (context) => plain.cell(context.row.original),
    // 缺省不可排（客户端排序要显式声明 sortable）；服务端模式的排序列名由页面另给。
    enableSorting: plain.sortable === true,
    // TanStack 只给有 accessor 的列开放排序（getCanSort 末尾是 !!column.accessorFn）；
    // TableColumn 把取值交给 sortValue/cell，这里补一个整行 accessor 让排序可用。
    ...(plain.sortable === true ? { accessorFn: (row: T) => row } : {}),
    ...(sortValue
      ? {
          sortingFn: (a, b) => {
            const left = sortValue(a.original);
            const right = sortValue(b.original);
            if (left === right) return 0;
            // 缺值（未配价等）恒排最后：升序降序都不该把空行顶到最前。
            if (left === null) return 1;
            if (right === null) return -1;
            return left < right ? -1 : 1;
          },
        }
      : {}),
    meta,
  };
}

/** 行点击排除区（票 185 统一口径）：行内控件自己处理点击，不冒泡成「打开整行」。
 * 模型表的勾选框/行内按钮、公开模型表的编辑按钮都靠它，通用表的调用点同样受益。 */
export const ROW_CLICK_EXCLUDE = "button,a,input,label,[role='checkbox'],[role='menuitem']";

/**
 * 点击目标是不是落在行内控件上（勾选框/链接/按钮/菜单项）。
 * 落在上面就由控件自己处理，不冒泡成「打开整行」（上游列表的行内链接 + 整行点击同存时靠它）。
 */
export function isRowClickExcluded(target: EventTarget | null): boolean {
  const element = target as Element | null;
  if (!element || typeof element.closest !== "function") return false;
  return element.closest(ROW_CLICK_EXCLUDE) !== null;
}

/** 分页模式：client 在当前数据里切页；server 只展示当前页，翻页/换档位交给调用方。 */
export type DataTablePaging =
  | { mode: "client" }
  | {
      mode: "server";
      offset: number;
      pageSize: number;
      total: number;
      /** 后端封顶（票 52）：总数数到 1 万就停，分页条显示「1 万条以上」。 */
      totalCapped?: boolean;
      onOffsetChange: (offset: number) => void;
      onPageSizeChange: (pageSize: number) => void;
      /** 服务端排序：只展示当前排序方向，点表头把新状态交回页面（页面再发请求）。 */
      sort?: { columnId: string; direction: "asc" | "desc" } | null;
      onSortChange?: (sort: { columnId: string; direction: "asc" | "desc" } | null) => void;
      /** 允许点击排序的列 id（不在后端清单里的列点了会 422，所以必须显式列出）。 */
      sortableColumns?: string[];
      /** 服务端搜索：受控值 + 防抖回调；页面负责把关键词放进请求并重置 offset。 */
      search?: string;
      onSearchChange?: (query: string) => void;
      searchPlaceholder?: string;
      /**
       * 搜索框伸展填满工具条剩余宽度（默认限宽 max-w-64），上限 max-w-3xl(48rem)——
       * 规范 4.4/14.4：外壳流式后单行控件也要有上限，2560 下不许拉成 2000px 长条。
       * 动作少的角色（例如客户的连接密钥页只有「新建密钥 + 列设置」）没有批量条可占位，
       * 让搜索框吃掉空位，右侧就不留白（W10 票62 / R02-010）。
       */
      searchGrow?: boolean;
      /** 页面自己的筛选控件（下拉/时间范围等）：变化后由页面发请求，表格只负责摆位。 */
      toolbar?: ReactNode;
      /** 工具条右端的页面主操作（如「新建密钥」）：与列设置同排靠右，不留空档。 */
      toolbarEnd?: ReactNode;
      /** 除搜索框外还有生效中的筛选（工具条控件/地址参数）。当前页为空且它为真时，
       * 空态说「没有匹配」并给清除出口，而不是「暂无数据」（票 185 并入模型表口径）。 */
      hasActiveFilters?: boolean;
    };

/**
 * 列定义 meta 契约：align/sticky 复用 lib/table-columns（头身同用，所有表格共用一套），
 * 另带列设置菜单信息（DESIGN.md 第 10 节）。
 */
export interface DataTableMeta extends TableColumnLayoutMeta {
  /** 列设置菜单的展示名（表头为函数/自定义节点时用它补充）。 */
  label?: string;
  /** false = 不进列设置菜单（勾选列等固定列）。 */
  hideable?: boolean;
  /** 服务端排序用的列名（后端排序字段）；缺省用列 id。列 id 与后端字段不同名时必须显式给。 */
  sortKey?: string;
}

/** 页面可写的列定义：TanStack ColumnDef，或三套表格共用的 TableColumn（票 182/185）。 */
type ColumnInput<T> = ColumnDef<T, unknown> | TableColumn<T>;

interface DataTableProps<T> {
  columns: ColumnInput<T>[];
  data: T[] | undefined;
  loading?: boolean;
  /** 请求失败信息；非空时显示错误态（带重试），不再误报「暂无数据」 */
  error?: string | null;
  /** 错误态重试回调；配合 error 使用 */
  onRetry?: () => void;
  emptyText?: string;
  /** 空态补充说明；区分「无数据 / 无匹配」双空态文案时配合 emptyText 使用 */
  emptyDescription?: string;
  /** 空态主操作（CTA），如「新建上游」 */
  emptyAction?: ReactNode;
  filterPlaceholder?: string;
  /** 行点击回调（如上游列表整行进入编辑）；传入后行加 cursor-pointer */
  onRowClick?: (row: T) => void;
  /** 初始每页条数，档位来自后端（默认 50）；仅 client 模式生效 */
  pageSize?: (typeof PAGE_SIZE_OPTIONS)[number];
  /** 不传等价于 `{mode:"client"}`，保持既有页面行为不变 */
  paging?: DataTablePaging;
  /** 列显隐持久化用的页面键（DESIGN.md 第 10 节），如 slipstream.cols.audits：key 是页面键，
   * 真实存储键（加版本后缀 .v2）与格式由 lib/column-settings 统一决定（票 92 升版 / 票 182 统一）。 */
  storageKey?: string;
  /** 默认隐藏列（W13 票 92）：默认露出列有上限（规范 6.7），次要列默认收进列设置；
   * 用户没动过列设置（或存储不可用）时按它隐藏，恢复默认也回到这组列。 */
  defaultHidden?: string[];
  /** 已选筛选条件标签槽位（W13 票 92，规范 6.7）：渲染在工具条下方、结果上方；
   * 内容由页面用 FilterTags 构造，DataTable 只负责摆位。 */
  filterTags?: ReactNode;
  /** 已启用筛选条数（票 162）：交给通用工具条，<lg 时收起成一行「筛选（N）」开关（规范 14.2）。
   * 不传则工具条常显，未接入折叠的页面行为不变。 */
  filterCount?: number;
  /** 列设置菜单的展示名：表头为函数/自定义节点时用它补充（键为列 id） */
  columnLabels?: Record<string, string>;
  /** 列设置菜单挂到页面指定节点（DOM id），如日志页筛选行的操作组（列设置与筛选同处一块按钮区）。
   * 传了之后 DataTable 工具条不再渲染列设置，也不为它留空行；不传保持原行为（其它页面不变）。
   * 按钮档位随挂载点从 sm 升到 md，与筛选行里的输入/按钮同档（规范 4.2）。 */
  columnSettingsPortal?: string;
  /** W6 ticket 10（user story 41）：返回 true 的行在默认（未排序）视图置尾；显式列排序激活时
   * 尊重排序不强制置尾。仅 client 模式生效——server 模式只见到当前页，须由页面在全量数据上先分区。 */
  closedLast?: (row: T) => boolean;
  /** W6 ticket 10（user story 41/43）：行状态底色（neutral=关闭微灰 / warning=冷却微黄 /
   * danger=失败浅红，票 61），冻结列经 --row-bg 同步着色。 */
  rowTone?: (row: T) => TableRowTone | undefined;
  /** 票 153：定位行判据。页面把地址里的 ?focus=<id> 变成行判据，命中的行标色并滚进可视区；
   * 当前页没有命中时在表头上方说明「不在当前页」（只有传了本参数才出现，其它页面不变）。 */
  focusRow?: (row: T) => boolean;
  /** W8 t03：固定列宽布局（table-fixed）。列定义用 meta.width 声明宽度，操作列按钮固定最小宽度，
   * 单元格内容/状态变化不再改变列宽；不传保持原 auto 布局（页面行为不变）。 */
  layout?: "auto" | "fixed";
  /** W10 票67：两行式列表的行高 52px；默认保持单行 h-9（36px）。 */
  rowHeight?: TableRowHeight;
  /**
   * 行距档位（票 185 回归）：表头与表体同档，compact = h-8（32px）、regular = h-10（40px）。
   * 票 185 把模型表与价目表并进 DataTable 时，两张表的表头从紧凑档 h-8 漂到 h-10 且没有
   * 登记口径变化；维护者 2026-12-15 裁定恢复紧凑档。默认走紧凑档（h-8）；
   * 票 185 之前就是 h-10 的表（日志、上游渠道、角色、审计、连接密钥、用户、配置版本等）
   * 显式声明 density="regular"，视觉与合并前一致。
   */
  density?: "compact" | "regular";
  /**
   * W11 票 80：填满剩余高度模式。根节点变纵向 flex，表格容器 min-h-0 flex-1
   * 在自己的区域内滚动（表头吸顶），分页固定在滚动区外侧底部。
   * 不传时保持既有自适应高度（table-responsive 上限），几十处调用不受影响。
   */
  fill?: boolean;
  /** 填满模式下的表体下限（票 125 起的 3 行保底，默认开）。模型页签的容器自己留了 min-h-64，
   * 表体再加下限会在矮窗口里顶出两层滚动条，所以它们传 false（票 185 并入的「填满两档」）。 */
  fillFloor?: boolean;
  /**
   * 纵向滚动归属（票 174 / 185）：
   * - "self"（默认）：表体在自己的容器里滚，表头吸顶；
   * - "page"：表体不自滚（min-h-64 占位），由页面容器统一滚（价目页三个分段的唯一滚动容器）。
   */
  scroll?: "self" | "page";
  /** 无匹配空态（票 185 并入模型表）：有筛选条件而当前为空时的说法与出口；
   * 缺省「没有匹配的数据 / 换个关键词，或清除筛选查看全部。」。普通空态仍用 emptyText。 */
  noMatch?: { title?: string; description?: string };
  /** 「清除筛选」回调：无匹配空态里的出口；不传则客户端模式下只清空表内搜索。 */
  onClearFilters?: () => void;
  /** 旧版列显隐存储键（票 182 迁移）：价目页三段原来共用一张按段存的 map。 */
  storageLegacy?: ColumnSettingsLegacy;
  /** 表体替换槽位（票 185，价目页 JSON 视图走它）：非空时表体与分页换成它，
   * 搜索框与行尾动作让位（那时的工具条只剩页面自己的提示），列设置禁用
   * （这个视图没有列可配）。工具条左侧仍渲染 paging.toolbar。 */
  bodyView?: ReactNode;
  /** 视图切换控件（如价目页「表格 / JSON」）：排在列设置左边。 */
  viewToggle?: ReactNode;
}

/** 全站统一的表格封装：排序 / 全局筛选 / 分页 / 空态 / 加载骨架。 */
export function DataTable<T>({
  columns,
  data,
  loading = false,
  error,
  onRetry,
  emptyText = "暂无数据",
  emptyDescription,
  emptyAction,
  filterPlaceholder,
  onRowClick,
  pageSize = 50,
  paging,
  storageKey,
  defaultHidden = EMPTY_HIDDEN_COLUMNS,
  filterTags,
  filterCount,
  columnLabels,
  columnSettingsPortal,
  closedLast,
  rowTone,
  focusRow,
  layout = "auto",
  rowHeight = "default",
  density = "compact",
  fill = false,
  fillFloor = true,
  scroll = "self",
  noMatch,
  onClearFilters,
  storageLegacy,
  bodyView,
  viewToggle,
}: DataTableProps<T>) {
  const fixedLayout = layout === "fixed";
  const twoLine = rowHeight === "two-line";
  /** 紧凑档：表头与表体同档 h-8（32px），与票 185 合并前的旧组件基线一致。 */
  const compact = density === "compact";
  /** 列定义折成一种形态：页面写 TableColumn 或 ColumnDef 都行（票 185）。 */
  const columnDefs = useMemo(() => columns.map(toColumnDef), [columns]);
  /** 表体被页面视图顶替（价目 JSON 视图）：搜索、行尾动作、列设置都让位给它。 */
  const bodyReplaced = bodyView !== undefined;
  /** 表体滚动区：定位行按地址滚进它里面（不按 document 找，避免多表页面串行）。 */
  const rootRef = useRef<HTMLDivElement>(null);
  const [sorting, setSorting] = useState<SortingState>([]);
  const [globalFilter, setGlobalFilter] = useState("");
  const [hiddenCols, setHiddenCols] = useState<string[]>(() =>
    readHiddenColumns(storageKey, defaultHidden, storageLegacy),
  );
  const serverPaging = paging?.mode === "server" ? paging : undefined;
  /** 服务端搜索的本地草稿：输入即改草稿，防抖 300ms 后再交给页面发请求。 */
  const [searchDraft, setSearchDraft] = useState(serverPaging?.search ?? "");
  const serverSearch = serverPaging?.search;
  const serverOnSearchChange = serverPaging?.onSearchChange;
  const hasServerSearch = serverOnSearchChange !== undefined;
  /** 回调用 ref 取最新值：页面传内联函数，不能让它进 effect 依赖反复重置防抖计时。 */
  const searchChangeRef = useRef(serverOnSearchChange);
  searchChangeRef.current = serverOnSearchChange;
  const columnVisibility = useMemo(
    () => Object.fromEntries(hiddenCols.map((id) => [id, false])),
    [hiddenCols],
  );

  // 稳定的单元格/表头包装器：列定义可以每次渲染都新建，但 React 看到的组件类型不变，
  // 单元格里的输入框因此不会被卸载重建（详见 stableColumnRenderer 注释）。
  const latestColumnsRef = useRef<ColumnDef<T, unknown>[]>(columnDefs);
  latestColumnsRef.current = columnDefs;
  const renderersRef = useRef(new Map<string, CellRenderer>());
  const renderHeader = (columnId: string) =>
    stableColumnRenderer(renderersRef.current, latestColumnsRef, "header", columnId);
  const renderCell = (columnId: string) =>
    stableColumnRenderer(renderersRef.current, latestColumnsRef, "cell", columnId);

  const serverPageIndex = serverPaging
    ? pageIndexOf(serverPaging.offset, serverPaging.pageSize)
    : 0;

  // 外部改关键词（页面清空筛选、切 tab）时回填草稿；自己敲的字不覆盖。
  useEffect(() => {
    setSearchDraft((current) =>
      current === (serverSearch ?? "") ? current : (serverSearch ?? ""),
    );
  }, [serverSearch]);

  // 输入停下 300ms 才回调，避免每敲一个字打一次接口。
  useEffect(() => {
    if (!hasServerSearch) return;
    if (searchDraft === (serverSearch ?? "")) return;
    const timer = window.setTimeout(() => searchChangeRef.current?.(searchDraft.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [searchDraft, serverSearch, hasServerSearch]);

  // W6 ticket 10：默认（未排序）视图关闭行置尾（稳定分区，见 lib/table-order）；
  // 显式列排序激活时尊重排序不强制置尾（user story 42）。server 模式分区交给页面（只见当前页）。
  const orderedData = useMemo(() => {
    if (!closedLast || serverPaging || sorting.length > 0) return data;
    return partitionClosedLast(data ?? EMPTY_ROWS, closedLast);
  }, [closedLast, serverPaging, sorting, data]);

  const table = useReactTable({
    data: orderedData ?? EMPTY_ROWS,
    columns: columnDefs,
    state: {
      sorting,
      globalFilter,
      columnVisibility,
      ...(serverPaging
        ? { pagination: { pageIndex: serverPageIndex, pageSize: serverPaging.pageSize } }
        : {}),
    },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    // 服务端分页时排序/筛选只能作用于当前页；排序由表头点击直接回调页面，
    // 不交给 TanStack 的本地排序（否则只会排当前页，看起来像数据错乱）。
    enableSorting: serverPaging === undefined,
    manualPagination: serverPaging !== undefined,
    pageCount: serverPaging
      ? Math.max(1, Math.ceil(serverPaging.total / Math.max(1, serverPaging.pageSize)))
      : undefined,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: serverPaging ? undefined : getSortedRowModel(),
    getFilteredRowModel: serverPaging ? undefined : getFilteredRowModel(),
    getPaginationRowModel: serverPaging ? undefined : getPaginationRowModel(),
    initialState: serverPaging ? undefined : { pagination: { pageSize } },
  });

  // 列定义适配后取可隐藏列（票 182）：叶子列全取（含已隐藏的，否则隐藏列会从菜单消失、勾不回来），
  // 排除操作列（id=actions）与 meta.hideable=false 的列；
  // 表头为函数时用 meta.label / columnLabels 补展示名，都没有则不进菜单。
  // 注意与 storageKey 解耦：可隐列是否存在只看列定义本身，菜单是否渲染、是否告警才看 storageKey。
  const columnSpecs = useMemo(
    () =>
      table
        .getAllLeafColumns()
        .map((column) => toTableColumnSpec(column.columnDef, column.id, columnLabels)),
    [columnLabels, table],
  );

  const hideableColumns = useMemo(
    () =>
      columnSpecs
        .filter(
          (spec) => spec.key !== "actions" && spec.hideable !== false && spec.label !== undefined,
        )
        .map((spec) => ({ id: spec.key, label: spec.label as string })),
    [columnSpecs],
  );

  /** 列 id → 列规格：服务端排序的列名（sortKey）从这一份取，列定义只写一次。 */
  const columnSpecByKey = useMemo(
    () => new Map(columnSpecs.map((spec) => [spec.key, spec])),
    [columnSpecs],
  );

  // 列设置强制（DESIGN.md 第 10 节）：有可隐藏列却不给 storageKey，勾选状态会静默不持久化。
  // 不直接禁用，只在本实例首个命中时 console.warn 一次，提醒接入页补 key（A2 扫尾票清零）。
  const warnedNoStorageKey = useRef(false);
  useEffect(() => {
    if (storageKey === undefined && hideableColumns.length > 0 && !warnedNoStorageKey.current) {
      warnedNoStorageKey.current = true;
      console.warn(
        '[DataTable] 该表格存在可隐藏列但未传 storageKey：列设置不会持久化（刷新即丢）。请传 storageKey="slipstream.cols.<page>"。',
      );
    }
  }, [storageKey, hideableColumns]);

  const toggleColumn = (id: string) => {
    setHiddenCols((prev) => {
      const nextHidden = prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
      writeHiddenColumns(storageKey, nextHidden);
      return nextHidden;
    });
  };
  const resetColumns = () => {
    setHiddenCols(defaultHidden);
    writeHiddenColumns(storageKey, defaultHidden);
  };

  // 无匹配空态（票 185）：当前页为空且有筛选条件时，说「没有匹配」并给清除出口，
  // 别让「暂无数据」把「筛得太狠」说成「没有数据」。
  // 服务端模式的筛选在页面侧：表格里的 setGlobalFilter 清不掉它。页面没给 onClearFilters 时
  // 不渲染这个分支（那个按钮点了没反应，是死按钮），退回页面自己的 emptyText 与出口——
  // 上游渠道、连接密钥、角色、配置版本、用户五页的定制空态就是这样保住的（票 185 回归）。
  const filtering = serverPaging
    ? serverPaging.hasActiveFilters === true || (serverPaging.search ?? "").trim() !== ""
    : globalFilter.trim() !== "";
  const showNoMatch =
    !loading &&
    !error &&
    table.getRowModel().rows.length === 0 &&
    filtering &&
    (serverPaging === undefined || onClearFilters !== undefined);
  const clearFilters = onClearFilters ?? (() => setGlobalFilter(""));

  const showServerSearch = serverPaging !== undefined && serverPaging.onSearchChange !== undefined;
  const serverToolbar = serverPaging?.toolbar;
  const serverToolbarEnd = serverPaging?.toolbarEnd;

  // 列设置搬到页面指定节点（日志页筛选行的按钮组）：目标节点在同一棵树里、且先于表格挂载，
  // 但函数组件渲染时它还没提交到 DOM，所以在挂载后的 effect 里取一次。
  const [columnSettingsHost, setColumnSettingsHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!columnSettingsPortal) {
      setColumnSettingsHost(null);
      return;
    }
    setColumnSettingsHost(document.getElementById(columnSettingsPortal));
  }, [columnSettingsPortal]);
  // 票 153：地址带着 ?focus=<id> 时，把命中的行滚进表体可视区（表体自己就是滚动容器）。
  // 只看当前页的渲染行：翻页/筛选把定位行挡在外面时，「不在当前页」才是准确说法。
  const focusedRowPresent = table
    .getRowModel()
    .rows.some((row) => focusRow?.(row.original) === true);
  useEffect(() => {
    if (!focusedRowPresent) return;
    rootRef.current?.querySelector<HTMLElement>(FOCUSED_ROW_SELECTOR)?.scrollIntoView({
      block: "nearest",
    });
  }, [focusedRowPresent, data]);

  const hasColumnSettings = storageKey !== undefined && hideableColumns.length > 0;
  /** 列设置菜单：就地渲染与 portal 挂载用同一份，行为（持久化键、菜单项、恢复默认）只有一套。 */
  const columnSettingsMenu = hasColumnSettings ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={bodyReplaced}>
        {/* 表体被页面视图顶替时没有列可配（如价目 JSON 视图）：禁用并写明原因（规范 6.6）。 */}
        <Button
          variant="secondary"
          aria-label="列设置"
          disabled={bodyReplaced}
          title={bodyReplaced ? "JSON 视图下没有可配置的列" : undefined}
        >
          <Settings2 className="h-3.5 w-3.5" /> 列设置
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuLabel>显示列</DropdownMenuLabel>
        {hideableColumns.map((column) => (
          <DropdownMenuCheckboxItem
            key={column.id}
            checked={!hiddenCols.includes(column.id)}
            onCheckedChange={() => toggleColumn(column.id)}
            onSelect={(event) => event.preventDefault()}
          >
            {column.label}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={resetColumns}>恢复默认</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : null;

  return (
    <div ref={rootRef} className={fill ? "flex h-full min-h-0 flex-1 flex-col gap-2" : "space-y-2"}>
      {(showServerSearch && !bodyReplaced) ||
      serverToolbar !== undefined ||
      (!bodyReplaced && serverToolbarEnd !== undefined) ||
      viewToggle !== undefined ||
      (filterPlaceholder !== undefined && serverPaging === undefined) ||
      (hasColumnSettings && columnSettingsPortal === undefined) ? (
        <PageToolbar
          // 填满模式下工具条是 flex 列里的固定行，不跟着内容压扁（票 86 起的老口径）。
          className={fill ? "shrink-0" : undefined}
          filterCount={filterCount}
          actions={
            (!bodyReplaced && serverToolbarEnd !== undefined) ||
            viewToggle !== undefined ||
            (hasColumnSettings && columnSettingsPortal === undefined) ? (
              // 行尾动作区可能有好几组（批量条 + 视图切换 + 列设置）：窄屏换行，别挤出工具条。
              <div className="flex flex-wrap items-center justify-end gap-2">
                {bodyReplaced ? null : serverToolbarEnd}
                {viewToggle}
                {columnSettingsPortal === undefined ? columnSettingsMenu : null}
              </div>
            ) : undefined
          }
        >
          {showServerSearch && !bodyReplaced ? (
            <Input
              aria-label={serverPaging?.searchPlaceholder ?? "搜索"}
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              placeholder={serverPaging?.searchPlaceholder ?? "搜索"}
              // 票 185：同时给 w-64 与 max-w-64。Input 基础类自带 w-full（百分比宽度），
              // 在 flex-wrap 工具条里和右侧一两百像素的动作区挤在一起时，百分比宽度会让
              // 整组收缩、筛选控件被挤到第二行（票 185 在 1920 截图上发现）。w-64 是确定的
              // 16rem；max-w-64 保留为既有契约（单测与设计登记都按它写）。
              className={serverPaging?.searchGrow ? "min-w-40 max-w-3xl flex-1" : "w-64 max-w-64"}
            />
          ) : null}
          {serverToolbar}
          {filterPlaceholder !== undefined && serverPaging === undefined ? (
            <Input
              value={globalFilter}
              onChange={(e) => setGlobalFilter(e.target.value)}
              placeholder={filterPlaceholder}
              className="max-w-64"
            />
          ) : null}
        </PageToolbar>
      ) : null}
      {columnSettingsPortal !== undefined && columnSettingsHost !== null
        ? createPortal(columnSettingsMenu, columnSettingsHost)
        : null}
      {/* 已选条件标签（规范 6.7）：紧贴结果上方，移除单个条件或全部清除都在标签行内完成。 */}
      {filterTags ?? null}
      {/* 票 153：带了定位参数但当前页没有那条记录，说清为什么而不是让用户以为深链失效。 */}
      {focusRow !== undefined &&
      !loading &&
      !error &&
      table.getRowModel().rows.length > 0 &&
      !focusedRowPresent ? (
        <p className="text-2xs text-faint">
          定位的记录不在当前页：可能被筛选、翻页或时间窗挡住，调整筛选后再试。
        </p>
      ) : null}
      {/* 表体内部滚动（规范 6.2 与 DESIGN.md 第 10 节）：滚动区高度自适应视口（起步公式 17rem），
          不设最小高度——数据少时表格随内容收缩，不整块留白；表头在该容器内吸顶。
          票 80 填满模式：不再用 table-responsive 的 max-height，改由 flex-1 min-h-0
          吃掉剩余高度，表格在容器内滚（横向滚动仍在容器内），分页贴在容器外底部。 */}
      {bodyView ?? (
        <>
      <TableWrap
        className={cn(
          "rounded-lg border border-border bg-surface",
          // 票 125：填满模式再给表体一个 3 行下限（表头 40 + 3×52）；矮窗口（手机横屏 412 高）
          // 里 flex-1 会把表体压到几十像素，加了下限后由 main 整页滚动，至少露出表头与三行。
          // 票 185：容器自己留了保底（模型页签 min-h-64）时传 fillFloor=false，避免两层滚动。
          fill
            ? fillFloor
              ? "min-h-48 flex-1 overflow-y-auto"
              : "min-h-0 flex-1 overflow-y-auto"
            : // 票 174 / 185：价目页由页面容器统一滚（唯一纵向滚动容器），表体不自滚。
              scroll === "page"
              ? "min-h-64"
              : "table-responsive overflow-y-auto",
        )}
      >
        <Table fixed={fixedLayout}>
          <THead>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((header) => {
                  const meta = header.column.columnDef.meta as DataTableMeta | undefined;
                  // 服务端排序按「后端排序字段名」判定：列 id 与后端字段不同名时用列声明的
                  // sortKey（价目表模型列 key=model / 后端字段=name）。漏掉它，表头点不动。
                  const sortColumnId =
                    columnSpecByKey.get(header.column.id)?.sortKey ?? header.column.id;
                  // 服务端排序只允许后端清单里的列（点了不支持的列后端会 422）。
                  const serverSortable =
                    serverPaging !== undefined &&
                    serverPaging.onSortChange !== undefined &&
                    (serverPaging.sortableColumns ?? []).includes(sortColumnId);
                  const canSort = serverPaging ? serverSortable : header.column.getCanSort();
                  const dir = serverPaging
                    ? serverPaging.sort?.columnId === sortColumnId
                      ? serverPaging.sort.direction
                      : false
                    : header.column.getIsSorted();
                  const toggleSort = serverPaging
                    ? canSort
                      ? () =>
                          serverPaging.onSortChange?.(
                            nextServerSort(serverPaging.sort, sortColumnId),
                          )
                      : undefined
                    : header.column.getToggleSortingHandler();
                  return (
                    <TH
                      key={header.id}
                      onClick={toggleSort}
                      aria-sort={
                        dir === "asc" ? "ascending" : dir === "desc" ? "descending" : undefined
                      }
                      style={tableColumnWidthStyle(meta, layout)}
                      className={cn(
                        "sticky top-0 z-[var(--z-sticky)] bg-surface-2",
                        compact && "h-8",
                        canSort && "cursor-pointer hover:text-body",
                        tableColumnHeaderClass(meta),
                      )}
                    >
                      <span className="inline-flex items-center gap-1">
                        {flexRender(renderHeader(header.column.id), header.getContext())}
                        {canSort && <SortIndicator direction={dir} />}
                      </span>
                    </TH>
                  );
                })}
              </tr>
            ))}
          </THead>
          <tbody data-testid="data-table-body">
            {loading ? (
              Array.from({ length: 5 }, (_, i) => (
                <TR key={i} className={twoLine ? TWO_LINE_ROW_CLASS : undefined}>
                  {table.getVisibleLeafColumns().map((col) => (
                    <TD
                      key={col.id}
                      style={tableColumnWidthStyle(
                        col.columnDef.meta as DataTableMeta | undefined,
                        layout,
                      )}
                      className={cn(
                        tableColumnCellClass(col.columnDef.meta as DataTableMeta | undefined),
                        compact && "h-8",
                      )}
                    >
                      <Skeleton className="h-4 w-full max-w-40" />
                    </TD>
                  ))}
                </TR>
              ))
            ) : error ? (
              <tr>
                <td colSpan={table.getVisibleLeafColumns().length}>
                  <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                    <p className="text-sm text-danger-text">加载失败：{error}</p>
                    {onRetry && (
                      <Button variant="secondary" size="sm" onClick={onRetry}>
                        <ACTION_ICONS.refresh className="h-3.5 w-3.5" /> 重试
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ) : showNoMatch ? (
              <tr>
                <td colSpan={table.getVisibleLeafColumns().length}>
                  <Empty
                    icon={ListFilter}
                    title={noMatch?.title ?? "没有匹配的数据"}
                    description={noMatch?.description ?? "换个关键词，或清除筛选查看全部。"}
                    action={
                      <Button variant="secondary" size="sm" onClick={clearFilters}>
                        清除筛选
                      </Button>
                    }
                  />
                </td>
              </tr>
            ) : table.getRowModel().rows.length === 0 ? (
              <tr>
                <td colSpan={table.getVisibleLeafColumns().length}>
                  <Empty text={emptyText} description={emptyDescription} action={emptyAction} />
                </td>
              </tr>
            ) : (
              table.getRowModel().rows.map((row) => {
                const tone = rowTone?.(row.original);
                // 票 153：定位行盖过行状态色——定位是这一次的意图，状态还在状态列里。
                const focused = focusRow?.(row.original) === true;
                return (
                  <TR
                    key={row.id}
                    {...focusedRowProps(focused)}
                    className={cn(
                      onRowClick ? "cursor-pointer" : undefined,
                      focused ? FOCUSED_ROW_CLASS : rowToneClass(tone),
                      twoLine && TWO_LINE_ROW_CLASS,
                    )}
                    style={focused ? FOCUSED_ROW_STYLE : rowToneTrStyle(tone)}
                    onClick={
                      onRowClick
                        ? (event: MouseEvent<HTMLTableRowElement>) => {
                            // 票 185：行内控件（勾选框/链接/按钮/菜单项）自己处理点击，不冒泡成行点击。
                            if (isRowClickExcluded(event.target)) return;
                            onRowClick(row.original);
                          }
                        : undefined
                    }
                  >
                    {row.getVisibleCells().map((cell) => {
                      const cellMeta = cell.column.columnDef.meta as DataTableMeta | undefined;
                      const content = flexRender(renderCell(cell.column.id), cell.getContext());
                      return (
                        <TD
                          key={cell.id}
                          // 票 176：标识列的窄屏上限写在 td 上（列宽由内容约束，th 的 max-width 管不到表体）。
                          style={tableColumnWidthStyle(cellMeta, layout)}
                          className={cn(tableColumnCellClass(cellMeta), compact && "h-8")}
                        >
                          {/* W6 ticket 10：操作列（sticky 尾列）内容统一 flex justify-end 贴右边缘。
                            W8 t03：固定布局下按钮再固定最小宽度，文案在「测试 / 测试中」间切换不改变列宽。 */}
                          {cellMeta?.sticky === "right" ? (
                            <div
                              className={
                                fixedLayout
                                  ? STABLE_ACTION_CELL_WRAPPER_CLASS
                                  : ACTION_CELL_WRAPPER_CLASS
                              }
                            >
                              {content}
                            </div>
                          ) : (
                            content
                          )}
                        </TD>
                      );
                    })}
                  </TR>
                );
              })
            )}
          </tbody>
        </Table>
      </TableWrap>
      {serverPaging ? (
        <Pagination
          page={serverPageIndex + 1}
          pageSize={serverPaging.pageSize}
          total={serverPaging.total}
          totalCapped={serverPaging.totalCapped}
          pageSizeOptions={PAGE_SIZE_OPTIONS}
          onPageChange={(page) => serverPaging.onOffsetChange((page - 1) * serverPaging.pageSize)}
          // 每页条数变化只交给页面的 onPageSizeChange：现有 server 分页页面都在里面把页码/偏移
          // 回第 1 页，这里再补一次 onOffsetChange(0) 只是重复写同一个地址状态。
          onPageSizeChange={(size) => {
            if (size === serverPaging.pageSize) return;
            serverPaging.onPageSizeChange(size);
          }}
          className={cn("rounded-lg border border-border bg-surface", fill && "shrink-0")}
        />
      ) : (
        <Pagination
          page={table.getState().pagination.pageIndex + 1}
          pageSize={table.getState().pagination.pageSize}
          total={table.getFilteredRowModel().rows.length}
          pageSizeOptions={PAGE_SIZE_OPTIONS}
          onPageChange={(page) => table.setPageIndex(page - 1)}
          onPageSizeChange={(size) => table.setPageSize(size)}
          className={cn("rounded-lg border border-border bg-surface", fill && "shrink-0")}
        />
      )}
        </>
      )}
    </div>
  );
}
