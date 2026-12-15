import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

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
import { SortIndicator } from "@/components/ui/sort-indicator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableWrap, TD, TH, THead, TR } from "@/components/ui/table";
import { DEFAULT_LIST_PAGE_SIZE } from "@/lib/list-url-state";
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
  type TableColumnLayoutMeta,
  type TableRowHeight,
  type TableRowTone,
} from "@/lib/table-columns";
import { partitionClosedLast } from "@/lib/table-order";
import { nextServerSort, serverPageIndex, type ServerTablePaging } from "@/lib/table-server";
import { SELECT_ALL_VALUE } from "@/lib/select-sentinels";
import { PageToolbar } from "@/components/governance/panel";
import { cn } from "@/lib/utils";
import { ListFilter, Settings2 } from "lucide-react";

/** 列定义：align/sticky 与 DataTable/PriceTable 共用 lib/table-columns；hideable 默认 true。 */
export interface ModelColumn<T> extends TableColumnLayoutMeta {
  key: string;
  /** 列设置菜单里的名称；表头默认渲染它，需要更复杂表头时用 header 覆盖。 */
  label: string;
  header?: ReactNode;
  cell: (row: T) => ReactNode;
  /** false = 勾选列/操作列等固定列，不进列设置菜单。 */
  hideable?: boolean;
  /** 服务端模式：这一列可排序（后端排序列见 sortKey）。 */
  sortable?: boolean;
  /** 后端的排序列名；缺省用 key。 */
  sortKey?: string;
}

/** 服务端模式（票 53）：表格只显示当前页，翻页/搜索/排序都交给页面请求。 */
export interface ModelTableServer extends ServerTablePaging {
  search?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
  /** 当前是否有起作用的筛选（服务端总数为 0 时区分「无数据 / 无匹配」）。 */
  hasActiveFilters?: boolean;
}

interface ModelsTableProps<T> {
  columns: ModelColumn<T>[];
  /** 当前筛选后的行 */
  rows: T[];
  /** 未筛选的总行数（区分「无数据 / 无匹配」空态） */
  totalCount: number;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** 列显隐持久化键：localStorage 里直接存隐藏列 key 数组（票 93 起与 DataTable 同口径，一表一键）。 */
  storageKey: string;
  /** 未写过列设置时的默认隐藏列；「恢复默认」回到这一组（票 93，上限见规范 6.7）。 */
  defaultHidden?: string[];
  searchText: string;
  onSearchChange: (value: string) => void;
  searchPlaceholder: string;
  /** 类型下拉筛选；不传则不渲染（公开模型没有类型维度） */
  typeFilter?: {
    value: string;
    onChange: (value: string) => void;
    options: Array<{ value: string; label: string }>;
  };
  /** 类型下拉之后的其它有限集合筛选（票 103：状态等，选项带命中条数） */
  filters?: ReactNode;
  /** 筛选行尾内容（批量操作按钮组），不得插入新块挤动布局 */
  toolbarEnd?: ReactNode;
  /** 已选筛选条件标签（票 92 公共件 FilterTags）：渲染在工具条与表体之间（规范 6.7）。 */
  filterTags?: ReactNode;
  /** 已启用筛选条数（票 162）：<lg 时工具条收成一行「筛选（N）」开关（规范 14.2）。 */
  filterCount?: number;
  emptyText: string;
  /** 空态原因与下一步（票 69）：列表为空时解释为什么空、接下来做什么。 */
  emptyDescription?: ReactNode;
  emptyAction?: ReactNode;
  /**
   * W11 票82 遗留：服务端搜索下「当前页为空」的空态文案覆盖。
   * 缺省逐字保持「没有匹配的模型 / 换个关键词，或清除筛选查看全部。」；
   * 页面在「命中不在本表」时传自己的说法，避免绝对化文案与别处命中并存。
   */
  noMatch?: { title?: string; description?: string };
  onClearFilters: () => void;
  /** 行点击回调（W4-C：公开模型整行进入整页编辑器）；传入后行加 cursor-pointer。行内按钮/复选框的点击不触发。 */
  onRowClick?: (row: T) => void;
  /** W6 ticket 10（user story 41）：返回 true 的行默认置尾（本表无列排序，「默认」恒成立）。
   * 稳定分区在分页切片前做，跨页顺序一致。 */
  closedLast?: (row: T) => boolean;
  /** W6 ticket 10（user story 41/43）：行状态底色（neutral=关闭微灰 / warning=冷却微黄），
   * 冻结列经 --row-bg 同步着色。冷却行只变色不置尾。 */
  rowTone?: (row: T) => TableRowTone | undefined;
  /** 票 153：定位行判据（与 DataTable 同名同义）。页面把地址里的 ?focus=<id> 变成行判据，
   * 命中的行标色并滚进可视区；当前页没有命中时在筛选行下方说明「不在当前页」。 */
  focusRow?: (row: T) => boolean;
  /** W8 t03：固定列宽布局（table-fixed）。列定义用 width 声明宽度，操作列按钮固定最小宽度；
   * 不传保持原 auto 布局（页面行为不变）。 */
  layout?: "auto" | "fixed";
  /** 服务端模式：翻页/搜索/排序走请求，表格只渲染当前页（票 53）。 */
  server?: ModelTableServer;
  /** W10 票67：两行式列表的行高 52px；默认保持紧凑 h-8（32px）。 */
  rowHeight?: TableRowHeight;
  /**
   * W11 票86：填满剩余高度模式。根节点变纵向 flex，表体在 min-h-0 flex-1 区域内
   * 自己滚动（表头吸顶），筛选行与分页 shrink-0 固定在滚动区上下；不传时保持既有
   * 自适应高度（table-responsive 的 max-height），其他模型的调用不受影响。
   */
  fill?: boolean;
}

const EMPTY_HIDDEN: string[] = [];

function readHiddenCols(storageKey: string, defaultHidden: string[]): string[] {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return defaultHidden;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return defaultHidden;
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return defaultHidden;
  }
}

function writeHiddenCols(storageKey: string, hidden: string[]): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify(hidden));
  } catch {
    // 存储不可用（隐私模式）时列设置只在当前会话生效
  }
}

/** 模型管理页专用表格（DESIGN.md 第 10 节）：筛选行 + 行尾批量区、列显隐、sticky 表头、
 * 紧凑行高、无数据/无匹配双空态 + 清除筛选 CTA、分页。 */
export function ModelsTable<T>({
  columns,
  rows,
  totalCount,
  loading = false,
  error,
  onRetry,
  storageKey,
  defaultHidden = EMPTY_HIDDEN,
  searchText,
  onSearchChange,
  searchPlaceholder,
  typeFilter,
  filters,
  toolbarEnd,
  filterTags,
  filterCount,
  emptyText,
  emptyDescription,
  emptyAction,
  noMatch: noMatchOverride,
  onClearFilters,
  onRowClick,
  closedLast,
  rowTone,
  focusRow,
  layout = "auto",
  server,
  rowHeight = "default",
  fill = false,
}: ModelsTableProps<T>) {
  const fixedLayout = layout === "fixed";
  const twoLine = rowHeight === "two-line";
  /** 表体滚动区：定位行按地址滚进它里面。 */
  const rootRef = useRef<HTMLDivElement>(null);
  const [hiddenCols, setHiddenCols] = useState<string[]>(() =>
    readHiddenCols(storageKey, defaultHidden),
  );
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

  // 筛选条件变化回到第一页；rows 长度变化（刷新）不重置，避免翻页中被打断。
  useEffect(() => {
    setPageIndex(1);
  }, [searchText, typeFilter?.value]);

  const visibleColumns = useMemo(
    () => columns.filter((col) => col.hideable === false || !hiddenCols.includes(col.key)),
    [columns, hiddenCols],
  );
  const toggleCol = (key: string) => {
    setHiddenCols((prev) => {
      const next = prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key];
      writeHiddenCols(storageKey, next);
      return next;
    });
  };
  const resetCols = () => {
    setHiddenCols(defaultHidden);
    writeHiddenCols(storageKey, defaultHidden);
  };

  const totalPages = server
    ? Math.max(1, Math.ceil(server.total / Math.max(1, server.pageSize)))
    : Math.max(1, Math.ceil(rows.length / Math.max(1, pageSize)));
  const currentPage = server
    ? serverPageIndex(server.offset, server.pageSize) + 1
    : Math.min(pageIndex, totalPages);
  // W6 ticket 10：关闭行置尾在分页切片前分区（稳定，启用行保持原序），跨页顺序一致。
  // 服务端模式只见到当前页，跨页置尾必须由后端的排序参数决定，这里不再本地分区。
  const orderedRows = useMemo(
    () => (closedLast && server === undefined ? partitionClosedLast(rows, closedLast) : rows),
    [closedLast, rows, server],
  );
  const pageRows = server
    ? rows
    : orderedRows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  // 票 153：定位行只看当前页的渲染行（翻页/筛选把定位行挡在外面时，「不在当前页」才准确）。
  const focusedRowPresent = pageRows.some((row) => focusRow?.(row) === true);
  useEffect(() => {
    if (!focusedRowPresent) return;
    rootRef.current?.querySelector<HTMLElement>(FOCUSED_ROW_SELECTOR)?.scrollIntoView({
      block: "nearest",
    });
  }, [focusedRowPresent, pageRows]);

  const colCount = visibleColumns.length;
  const noMatch = server
    ? rows.length === 0 && ((serverSearch ?? "").trim() !== "" || server.hasActiveFilters === true)
    : totalCount > 0 && rows.length === 0;
  const searchValue = server ? searchDraft : searchText;
  const onSearchInput = (value: string) => {
    if (server?.onSearchChange) setSearchDraft(value);
    else onSearchChange(value);
  };

  return (
    <div ref={rootRef} className={fill ? "flex h-full min-h-0 flex-1 flex-col gap-2" : "space-y-2"}>
      <PageToolbar filterCount={filterCount} className={cn(fill && "shrink-0")}>
        <Input
          value={searchValue}
          onChange={(event) => onSearchInput(event.target.value)}
          placeholder={server?.searchPlaceholder ?? searchPlaceholder}
          aria-label="搜索"
          className="h-8 w-56"
        />
        {typeFilter ? (
          <Select value={typeFilter.value} onValueChange={typeFilter.onChange}>
            <SelectTrigger aria-label="按类型筛选" className="h-8 w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={SELECT_ALL_VALUE}>全部类型</SelectItem>
              {typeFilter.options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
        {filters}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {toolbarEnd}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="secondary" size="sm" aria-label="列设置">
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
      {/* 表体内部滚动（规范 6.2 与 DESIGN.md 第 10 节）：高度公式与 DataTable 一致（17rem 起步，不设最小高度）。
          fill 模式（票 86）不再用 table-responsive 的 max-height，改由 flex-1 min-h-0 吃掉剩余高度。 */}
      {filterTags ?? null}
      {/* 票 153：带了定位参数但当前页没有那条记录，说清为什么，而不是让深链看起来失效。 */}
      {focusRow !== undefined && pageRows.length > 0 && !focusedRowPresent ? (
        <p className="text-2xs text-faint">
          定位的记录不在当前页：可能被筛选、翻页或时间窗挡住，调整筛选后再试。
        </p>
      ) : null}
      <TableWrap
        className={cn(
          "rounded-lg border border-border bg-surface",
          fill ? "min-h-0 flex-1 overflow-y-auto" : "table-responsive overflow-y-auto",
        )}
      >
        <Table fixed={fixedLayout}>
          <THead>
            <tr>
              {visibleColumns.map((col) => {
                const sortId = col.sortKey ?? col.key;
                const sortControl =
                  server !== undefined &&
                  server.onSortChange !== undefined &&
                  col.sortable === true &&
                  (server.sortableColumns ?? []).includes(sortId);
                const direction = server?.sort?.columnId === sortId ? server.sort.direction : false;
                return (
                  <TH
                    key={col.key}
                    style={tableColumnWidthStyle(col, layout)}
                    onClick={
                      sortControl
                        ? () => server?.onSortChange?.(nextServerSort(server?.sort, sortId))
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
                      sortControl && "cursor-pointer hover:text-body",
                      tableColumnHeaderClass(col),
                    )}
                  >
                    <span className="inline-flex items-center gap-1">
                      {col.header ?? col.label}
                      {sortControl ? <SortIndicator direction={direction} /> : null}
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
                    title={noMatchOverride?.title ?? "没有匹配的模型"}
                    description={noMatchOverride?.description ?? "换个关键词，或清除筛选查看全部。"}
                    action={
                      <Button variant="secondary" size="sm" onClick={onClearFilters}>
                        清除筛选
                      </Button>
                    }
                  />
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={colCount}>
                  <Empty text={emptyText} description={emptyDescription} action={emptyAction} />
                </td>
              </tr>
            ) : (
              pageRows.map((row, index) => {
                const tone = rowTone?.(row);
                // 票 153：定位行盖过行状态色——定位是这一次的意图，状态还在状态列里。
                const focused = focusRow?.(row) === true;
                return (
                  <TR
                    key={(row as { id?: string }).id ?? index}
                    {...focusedRowProps(focused)}
                    className={cn(
                      onRowClick ? "cursor-pointer" : undefined,
                      focused ? FOCUSED_ROW_CLASS : rowToneClass(tone),
                      twoLine && TWO_LINE_ROW_CLASS,
                    )}
                    style={focused ? FOCUSED_ROW_STYLE : rowToneTrStyle(tone)}
                    onClick={
                      onRowClick
                        ? (event) => {
                            // 行内按钮/复选框/链接有自己的动作，不再触发行点击
                            const target = event.target as HTMLElement;
                            if (
                              target.closest(
                                "button, a, input, label, [role='checkbox'], [role='menuitem']",
                              )
                            )
                              return;
                            onRowClick(row);
                          }
                        : undefined
                    }
                  >
                    {visibleColumns.map((col) => (
                      <TD
                        key={col.key}
                        // 票 176：标识列的窄屏上限写在 td 上（列宽由内容约束）。
                        style={tableColumnWidthStyle(col, layout)}
                        className={cn("h-8 py-0.5", tableColumnCellClass(col))}
                      >
                        {/* W6 ticket 10：操作列（sticky 尾列）内容统一 flex justify-end 贴右边缘。 */}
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
                );
              })
            )}
          </tbody>
        </Table>
      </TableWrap>
      <Pagination
        page={currentPage}
        pageSize={server ? server.pageSize : pageSize}
        total={server ? server.total : rows.length}
        totalCapped={server?.totalCapped}
        onPageChange={
          server ? (page) => server.onOffsetChange((page - 1) * server.pageSize) : setPageIndex
        }
        // 每页条数变化只交给页面的 onPageSizeChange：现有 server 分页页面都在里面把页码回第 1 页
        // （票 93 的 URL 状态一次写完）。这里不再补 onOffsetChange(0)——补调用会用旧档位覆盖刚选的
        // 新 pageSize（与 DataTable 票 92 的同一处修正保持一致）。
        onPageSizeChange={(size) => {
          if (server) {
            if (size === server.pageSize) return;
            server.onPageSizeChange(size);
            return;
          }
          setPageSize(size);
          setPageIndex(1);
        }}
        className={cn("rounded-lg border border-border bg-surface", fill && "shrink-0")}
      />
    </div>
  );
}
