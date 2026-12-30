import type { ReactNode } from "react";

import { Checkbox } from "@/components/ui/checkbox";
import type { TableColumn } from "@/lib/table-columns";

/** 勾选列宽度全站一处（固定布局下写进列定义，W8 t03）。 */
export const SELECTION_COLUMN_WIDTH = "2.5rem";

export interface SelectionColumnOptions<T> {
  /** 当前页/当前视图的行：全选只作用于它们。 */
  rows: readonly T[];
  selected: ReadonlySet<string>;
  /** 行 id：选中集合里存的就是它。 */
  rowId: (row: T) => string;
  /** 行名：行内勾选框的无障碍名称（「选择 <名称>」）。 */
  rowName: (row: T) => string;
  onToggleAll: () => void;
  onToggleRow: (row: T, checked: boolean) => void;
  /** 表头全选的无障碍名称：口径随列表范围（当前页 / 当前列表 / 当前筛选结果）。 */
  headerLabel?: string;
  /** 仅追加到表头的覆盖通道（价目表 w-9 的窄表头）。 */
  headerClassName?: string;
  /** 只读/权限不足时禁用表头与行内勾选；原因进入可读名称与 title，页面同时须有可见说明。 */
  disabled?: boolean;
  disabledReason?: string;
  /** 行内勾选框的替换渲染（已删除行留空、勾选不冒泡成行点击等差异）。 */
  renderCell?: (row: T, checkbox: ReactNode) => ReactNode;
}

/** 当前行是否已全选：表头三态与「全选」动作共用这一个判定。 */
export function allRowsSelected<T>(
  rows: readonly T[],
  selected: ReadonlySet<string>,
  rowId: (row: T) => string,
): boolean {
  return rows.length > 0 && rows.every((row) => selected.has(rowId(row)));
}

/** 点全选后的新选中集合：已全选则清空，否则选中当前这些行（不跨页）。 */
export function selectionAfterToggleAll<T>(
  rows: readonly T[],
  selected: ReadonlySet<string>,
  rowId: (row: T) => string,
): Set<string> {
  return allRowsSelected(rows, selected, rowId)
    ? new Set()
    : new Set(rows.map((row) => rowId(row)));
}

/**
 * 选择列的唯一实现（票 193）：表头全选、行内勾选、三态与宽度只在这里写一次。
 * 各表仍各持选中集合与切换语义（有的只作用当前页、有的跳过已删除行），
 * 这里只统一列定义本身。
 */
export function selectionColumn<T>({
  rows,
  selected,
  rowId,
  rowName,
  onToggleAll,
  onToggleRow,
  headerLabel = "全选当前列表",
  headerClassName,
  disabled = false,
  disabledReason,
  renderCell,
}: SelectionColumnOptions<T>): TableColumn<T> {
  const allSelected = allRowsSelected(rows, selected, rowId);
  const someSelected = selected.size > 0 && !allSelected;
  return {
    key: "select",
    label: "选择",
    hideable: false,
    width: SELECTION_COLUMN_WIDTH,
    ...(headerClassName === undefined ? {} : { headerClassName }),
    header: (
      <Checkbox
        checked={allSelected ? true : someSelected ? "indeterminate" : false}
        onCheckedChange={() => onToggleAll()}
        aria-label={
          disabled && disabledReason ? headerLabel + "（" + disabledReason + "）" : headerLabel
        }
        disabled={disabled}
        title={disabled ? disabledReason : undefined}
      />
    ),
    cell: (row) => {
      const checkbox = (
        <Checkbox
          checked={selected.has(rowId(row))}
          onCheckedChange={(checked) => onToggleRow(row, checked === true)}
          aria-label={
            disabled && disabledReason
              ? "选择 " + rowName(row) + "（" + disabledReason + "）"
              : "选择 " + rowName(row)
          }
          disabled={disabled}
          title={disabled ? disabledReason : undefined}
        />
      );
      return renderCell === undefined ? checkbox : renderCell(row, checkbox);
    },
  };
}
