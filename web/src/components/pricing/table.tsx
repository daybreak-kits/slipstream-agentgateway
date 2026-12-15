import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ListFilter, Settings2 } from "lucide-react";

import { PageToolbar } from "@/components/governance/panel";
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
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { SortIndicator } from "@/components/ui/sort-indicator";
import { Table, TableWrap, TD, TH, THead, TR } from "@/components/ui/table";
import { DEFAULT_LIST_PAGE_SIZE } from "@/lib/list-url-state";
import {
  ACTION_CELL_WRAPPER_CLASS,
  STABLE_ACTION_CELL_WRAPPER_CLASS,
  tableColumnCellClass,
  tableColumnHeaderClass,
  tableColumnWidthStyle,
  TWO_LINE_ROW_CLASS,
  type TableColumnLayoutMeta,
  type TableRowHeight,
} from "@/lib/table-columns";
import { nextServerSort, serverPageIndex, type ServerTablePaging } from "@/lib/table-server";
import { cn } from "@/lib/utils";

/** 列显隐持久化（DESIGN.md 第 10 节）：key=slipstream.cols.pricing，按段存隐藏列 key 数组。 */
const COLS_STORAGE_KEY = "slipstream.cols.pricing";

type ColsMap = Record<string, string[]>;

function readHiddenCols(sectionKey: string): string[] {
  try {
    const raw = localStorage.getItem(COLS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    const entry = (parsed as ColsMap | null)?.[sectionKey];
    return Array.isArray(entry) ? entry.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function writeHiddenCols(sectionKey: string, hidden: string[]): void {
  try {
    let map: ColsMap = {};
    const raw = localStorage.getItem(COLS_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") map = parsed as ColsMap;
    }
    map[sectionKey] = hidden;
    localStorage.setItem(COLS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // 存储不可用（隐私模式）时列设置只在当前会话生效
  }
}

/** 价目页列定义：align/sticky 与 DataTable/ModelsTable 共用 lib/table-columns。 */
export interface PriceColumn<T> extends TableColumnLayoutMeta {
  key: string;
  /** 列设置菜单里的名称；表头默认渲染它，需要单位副行等复杂表头时用 header 覆盖。 */
  label: string;
  header?: ReactNode;
  cell: (row: T) => ReactNode;
  /** 可排序列（规范 7.7 与 DESIGN.md 第 10 节）：点击表头循环 升 → 降 → 取消。 */
  sortable?: boolean;
  /** 排序取值；null（未配价等）恒排在最后（客户端模式）。 */
  sortValue?: (row: T) => number | string | null;
  /** 服务端模式的排序列名；缺省用 key。 */
  sortKey?: string;
  hideable?: boolean;
}

/** 服务端模式（票 53）：表格只显示当前页，翻页/搜索/排序都交给页面请求。 */
export interface PriceTableServer extends ServerTablePaging {
  search?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
  /** 当前是否有起作用的筛选（服务端总数为 0 时区分「无数据 / 无匹配」）。 */
  hasActiveFilters?: boolean;
}

interface PriceTableProps<T> {
  columns: PriceColumn<T>[];
  /** 当前筛选后的行 */
  rows: T[];
  /** 未筛选的总行数（区分「无数据 / 无匹配」双空态） */
  totalCount: number;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** 列显隐持久化的段内条目（slipstream.cols.pricing 下的 key） */
  sectionKey: string;
  searchText: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder: string;
  /** 筛选行内容（未配价开关等筛选控件） */
  toolbarStart?: ReactNode;
  /** 筛选行尾内容（批量操作区），不得插入新块挤动布局 */
  toolbarEnd?: ReactNode;
  /** 已启用筛选条数（票 162）：<lg 时工具条收成一行「筛选（N）」开关（规范 14.2）。 */
  filterCount?: number;
  emptyText: string;
  /** 空态原因与下一步（票 69）：列表为空时解释为什么空、接下来做什么。 */
  emptyDescription?: ReactNode;
  emptyAction?: ReactNode;
  onClearFilters: () => void;
  rowKey: (row: T) => string;
  /**
   * 价目页视图切换（W8 ticket 07）：json 时表体与分页换成 jsonView，筛选/批量区隐藏，
   * 但列设置按钮保留占位（禁用）以稳定视图切换控件的位置。默认 table 行为不变。
   */
  view?: "table" | "json";
  /** 视图切换控件，渲染在列设置旁（ticket 07：表格 / JSON）。 */
  viewToggle?: ReactNode;
  /** JSON 视图内容（页面提供，表格只负责放到表体位置）。 */
  jsonView?: ReactNode;
  /**
   * t03 固定表格槽位：fixed 时表头/单元格按列 width 固定、操作列按钮最小宽度稳定，
   * 避免「编辑/撤销/保存」这类常驻操作列在行内切换时挤动列宽。默认 auto 保持缓存价/
   * 公开价表既有行为。
   */
  layout?: "auto" | "fixed";
  /** 服务端模式：翻页/搜索/排序走请求，表格只渲染当前页（票 53）。 */
  server?: PriceTableServer;
  /** W10 票67：两行式列表的行高 52px；默认保持紧凑 h-8（32px）。 */
  rowHeight?: TableRowHeight;
}

type SortDir = "asc" | "desc";

/** 价目页表格（DESIGN.md 第 10 节）：筛选行 + 行尾批量区、列显隐、表头排序、sticky 表头、
 * 紧凑行高、无数据/无匹配双空态 + 清除筛选 CTA、分页。 */
export function PriceTable<T>({
  columns,
  rows,
  totalCount,
  loading = false,
  error,
  onRetry,
  sectionKey,
  searchText,
  onSearchChange,
  searchPlaceholder,
  toolbarStart,
  toolbarEnd,
  filterCount,
  emptyText,
  emptyDescription,
  emptyAction,
  onClearFilters,
  rowKey,
  view = "table",
  viewToggle,
  jsonView,
  layout = "auto",
  server,
  rowHeight = "default",
}: PriceTableProps<T>) {
  const jsonViewMode = view === "json";
  const fixedLayout = layout === "fixed";
  const twoLine = rowHeight === "two-line";
  const [hiddenCols, setHiddenCols] = useState<string[]>(() => readHiddenCols(sectionKey));
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [pageIndex, setPageIndex] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_LIST_PAGE_SIZE);

  // 服务端搜索的本地草稿：输入即改草稿，防抖 300ms 后再交给页面发请求。
  const serverSearch = server?.search;
  const [searchDraft, setSearchDraft] = useState(serverSearch ?? "");
  const searchChangeRef = useRef(server?.onSearchChange);
  searchChangeRef.current = server?.onSearchChange;
  useEffect(() => {
    setSearchDraft((current) =>
      current === (serverSearch ?? "") ? current : (serverSearch ?? ""),
    );
  }, [serverSearch]);
  useEffect(() => {
    if (server?.onSearchChange === undefined) return;
    if (searchDraft === (serverSearch ?? "")) return;
    const timer = window.setTimeout(() => searchChangeRef.current?.(searchDraft.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [searchDraft, serverSearch, server?.onSearchChange]);

  // 换段重置排序；筛选条件变化回到第一页；rows 长度变化（刷新）不重置，避免翻页中被打断。
  useEffect(() => {
    setPageIndex(1);
    setSortKey(null);
  }, [sectionKey]);
  useEffect(() => {
    setPageIndex(1);
  }, [searchText]);

  const visibleColumns = useMemo(
    () => columns.filter((col) => col.hideable === false || !hiddenCols.includes(col.key)),
    [columns, hiddenCols],
  );
  const toggleCol = (key: string) => {
    setHiddenCols((prev) => {
      const next = prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key];
      writeHiddenCols(sectionKey, next);
      return next;
    });
  };
  const resetCols = () => {
    setHiddenCols([]);
    writeHiddenCols(sectionKey, []);
  };

  const sortedRows = useMemo(() => {
    if (!sortKey) return rows;
    const col = columns.find((item) => item.key === sortKey);
    if (!col?.sortValue) return rows;
    const dir = sortDir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const va = col.sortValue!(a);
      const vb = col.sortValue!(b);
      if (va === null && vb === null) return 0;
      if (va === null) return 1;
      if (vb === null) return -1;
      if (typeof va === "number" && typeof vb === "number") return (va - vb) * dir;
      return String(va).localeCompare(String(vb), "zh") * dir;
    });
  }, [rows, columns, sortKey, sortDir]);

  const toggleSort = (col: PriceColumn<T>) => {
    if (!col.sortable || !col.sortValue) return;
    if (sortKey !== col.key) {
      setSortKey(col.key);
      setSortDir("asc");
      return;
    }
    if (sortDir === "asc") setSortDir("desc");
    else setSortKey(null); // 升 → 降 → 取消
  };

  const totalPages = server
    ? Math.max(1, Math.ceil(server.total / Math.max(1, server.pageSize)))
    : Math.max(1, Math.ceil(sortedRows.length / Math.max(1, pageSize)));
  const currentPage = server
    ? serverPageIndex(server.offset, server.pageSize) + 1
    : Math.min(pageIndex, totalPages);
  const pageRows = server
    ? rows
    : sortedRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const colCount = visibleColumns.length;
  const noMatch = server
    ? rows.length === 0 && ((serverSearch ?? "").trim() !== "" || server.hasActiveFilters === true)
    : totalCount > 0 && sortedRows.length === 0;
  const searchValue = server ? searchDraft : searchText;
  const onSearchInput = (value: string) => {
    if (server?.onSearchChange) setSearchDraft(value);
    else onSearchChange(value);
  };

  return (
    <div className="space-y-2">
      <PageToolbar filterCount={filterCount}>
        {jsonViewMode ? (
          <p className="text-2xs text-faint">
            JSON 视图：直接编辑整份价目文件，保存走整批导入（任一行有误则整批不生效）。
          </p>
        ) : (
          <>
            <Input
              value={searchValue}
              onChange={(event) => onSearchInput(event.target.value)}
              placeholder={server?.searchPlaceholder ?? searchPlaceholder}
              aria-label="搜索"
              className="w-56"
            />
            {toolbarStart}
          </>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {jsonViewMode ? null : toolbarEnd}
          {viewToggle}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="secondary"
                aria-label="列设置"
                disabled={jsonViewMode}
                title={jsonViewMode ? "JSON 视图下没有可配置的列" : undefined}
              >
                <Settings2 className="h-3.5 w-3.5" /> 列设置
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuLabel>显示列</DropdownMenuLabel>
              {columns
                .filter((col) => col.hideable !== false)
                .map((col) => (
                  <DropdownMenuCheckboxItem
                    key={col.key}
                    checked={!hiddenCols.includes(col.key)}
                    onCheckedChange={() => toggleCol(col.key)}
                    onSelect={(event) => event.preventDefault()}
                  >
                    {col.label}
                  </DropdownMenuCheckboxItem>
                ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={resetCols}>恢复默认</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </PageToolbar>
      {jsonViewMode ? (
        jsonView
      ) : (
        <>
          {/* 票 174（规范 6.2 判定第 5 步）：价目页签是一页多表，滚动收在页签内容区一处，
              表体不再自带 table-responsive 的视口上限与纵向滚动，只保底 min-h-64；
              横向滚动（TableWrap 的 overflow-x-auto）仍留在表格自身。 */}
          <TableWrap className="min-h-64 rounded-lg border border-border bg-surface">
            <Table fixed={fixedLayout}>
              <THead>
                <tr>
                  {visibleColumns.map((col) => {
                    const sortId = col.sortKey ?? col.key;
                    const serverSortable =
                      server !== undefined &&
                      server.onSortChange !== undefined &&
                      col.sortable === true &&
                      (server.sortableColumns ?? []).includes(sortId);
                    const clientSortable =
                      server === undefined && col.sortable === true && col.sortValue !== undefined;
                    const direction = serverSortable
                      ? server?.sort?.columnId === sortId
                        ? server?.sort.direction
                        : false
                      : sortKey === col.key
                        ? sortDir
                        : false;
                    return (
                      <TH
                        key={col.key}
                        onClick={
                          serverSortable
                            ? () => server?.onSortChange?.(nextServerSort(server?.sort, sortId))
                            : clientSortable
                              ? () => toggleSort(col)
                              : undefined
                        }
                        aria-sort={
                          direction === "asc"
                            ? "ascending"
                            : direction === "desc"
                              ? "descending"
                              : undefined
                        }
                        className={cn(
                          "sticky top-0 z-[var(--z-sticky)] bg-surface-2 h-8",
                          (serverSortable || clientSortable) && "cursor-pointer hover:text-body",
                          tableColumnHeaderClass(col),
                        )}
                        style={tableColumnWidthStyle(col, layout)}
                      >
                        <span className="inline-flex items-center gap-1">
                          {col.header ?? col.label}
                          {/* W6 ticket 11：三态指示复用共享 SortIndicator——未排序 ArrowUpDown 常驻（否则看不出列可排序），
                          升序 ArrowUpNarrowWide、降序 ArrowDownNarrowWide，不再各自维护两态图标。 */}
                          {serverSortable || clientSortable ? (
                            <SortIndicator direction={direction} />
                          ) : null}
                        </span>
                      </TH>
                    );
                  })}
                </tr>
              </THead>
              <tbody data-testid="data-table-body">
                {loading ? (
                  Array.from({ length: 5 }, (_, i) => (
                    <TR key={i} className={twoLine ? TWO_LINE_ROW_CLASS : undefined}>
                      {visibleColumns.map((col) => (
                        <TD
                          key={col.key}
                          style={tableColumnWidthStyle(col, layout)}
                          className={cn("h-8 py-0.5", tableColumnCellClass(col))}
                        >
                          <Skeleton className="h-4 w-full max-w-40" />
                        </TD>
                      ))}
                    </TR>
                  ))
                ) : error ? (
                  <tr>
                    <td colSpan={colCount}>
                      <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                        <p className="text-sm text-danger-text">加载失败：{error}</p>
                        {onRetry && (
                          <Button variant="secondary" size="sm" onClick={onRetry}>
                            重试
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ) : noMatch ? (
                  <tr>
                    <td colSpan={colCount}>
                      <Empty
                        icon={ListFilter}
                        title="没有匹配的行"
                        description="换个关键词，或清除筛选查看全部。"
                        action={
                          <Button variant="secondary" size="sm" onClick={onClearFilters}>
                            清除筛选
                          </Button>
                        }
                      />
                    </td>
                  </tr>
                ) : sortedRows.length === 0 ? (
                  <tr>
                    <td colSpan={colCount}>
                      <Empty text={emptyText} description={emptyDescription} action={emptyAction} />
                    </td>
                  </tr>
                ) : (
                  pageRows.map((row, index) => (
                    <TR
                      key={rowKey(row) ?? index}
                      className={twoLine ? TWO_LINE_ROW_CLASS : undefined}
                    >
                      {visibleColumns.map((col) => (
                        <TD
                          key={col.key}
                          // 票 176：标识列的窄屏上限写在 td 上（列宽由内容约束）。
                          style={tableColumnWidthStyle(col, layout)}
                          className={cn("h-8 py-0.5", tableColumnCellClass(col))}
                        >
                          {/* W6 ticket 11：操作列（sticky 尾列）内容统一 flex justify-end 贴右边缘，
                          与 DataTable/ModelsTable 同一机制，页面不再各自手写对齐。 */}
                          {col.sticky === "right" ? (
                            <div
                              className={
                                fixedLayout
                                  ? STABLE_ACTION_CELL_WRAPPER_CLASS
                                  : ACTION_CELL_WRAPPER_CLASS
                              }
                            >
                              {col.cell(row)}
                            </div>
                          ) : (
                            col.cell(row)
                          )}
                        </TD>
                      ))}
                    </TR>
                  ))
                )}
              </tbody>
            </Table>
          </TableWrap>
          <Pagination
            page={currentPage}
            pageSize={server ? server.pageSize : pageSize}
            total={server ? server.total : sortedRows.length}
            totalCapped={server?.totalCapped}
            onPageChange={
              server ? (page) => server.onOffsetChange((page - 1) * server.pageSize) : setPageIndex
            }
            onPageSizeChange={(size) => {
              if (server) {
                if (size === server.pageSize) return;
                server.onPageSizeChange(size);
                server.onOffsetChange(0);
                return;
              }
              setPageSize(size);
              setPageIndex(1);
            }}
            className="rounded-lg border border-border bg-surface"
          />
        </>
      )}
    </div>
  );
}
