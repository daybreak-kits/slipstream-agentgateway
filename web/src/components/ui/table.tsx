import type { HTMLAttributes, ReactNode, TdHTMLAttributes, ThHTMLAttributes } from "react";

import {
  RESULT_CELL_PRIMARY_CLASS,
  RESULT_CELL_SECONDARY_CLASS,
  RESULT_CELL_SLOT_CLASS,
  TABLE_FIXED_LAYOUT_CLASS,
} from "@/lib/table-columns";
import { cn } from "@/lib/utils";

/**
 * 表体滚动区（规范 6.2 第 4 条 + 票 176）：一个容器只滚一个轴。
 * 外层接调用方的 className（table-responsive 的限高，或 fill 的 flex-1 + overflow-y-auto），只负责纵向；
 * 内层是唯一的横向滚动容器，纵向用 clip——clip 不建立滚动容器，所以吸顶表头（sticky top-0）
 * 仍然贴在外层上，而冻结列贴的是内层（横向滚动容器），两者可以同时成立。
 * 票 176 前两层都滚纵轴，内层滚动条永远不出（表头也就不吸顶）。
 */
export function TableWrap({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("w-full", className)} {...rest}>
      <div data-slot="table-wrap" className="w-full overflow-x-auto overflow-y-clip">
        {children}
      </div>
    </div>
  );
}

export interface TableProps extends HTMLAttributes<HTMLTableElement> {
  /** 固定布局（W8 t03）：列宽只由列定义的 width 决定，内容/状态变化不再改变列宽。 */
  fixed?: boolean;
}

export function Table({ className, fixed = false, ...rest }: TableProps) {
  return (
    <table
      className={cn("w-full caption-bottom text-2sm", fixed && TABLE_FIXED_LAYOUT_CLASS, className)}
      {...rest}
    />
  );
}

export function THead({ className, ...rest }: HTMLAttributes<HTMLTableSectionElement>) {
  return <thead className={cn("bg-surface-2/60", className)} {...rest} />;
}

export function TH({ className, ...rest }: ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      // 表头行节奏（规范 6.4 与 DESIGN.md 第 10 节 / W5 D1）：与 TD 同档 h-10（行高 40）、显式 align-middle 垂直居中；
      // 字号仍是 12px，但行盒用 leading-5 与正文 20px 行高对齐，不再让表头单独撑高。
      // 旧实现 h-9 + 12/18 行盒 vs 紧凑正文 32px，造成「头高身矮」与表头/按钮不居中。
      // 默认 text-left；列定义传 text-right / text-center（列元数据 align）时经 cn 覆盖默认值，
      // 保证表头与表体同侧对齐。
      className={cn(
        "h-10 select-none px-3 text-left align-middle text-2xs font-medium leading-5 text-faint",
        className,
      )}
      {...rest}
    />
  );
}

export function TR({ className, ...rest }: HTMLAttributes<HTMLTableRowElement>) {
  return (
    <tr
      // group + --row-hover（W5 D1）：冻结列（sticky right-0）必须有与行悬浮一致的不透明底色，
      // 否则 hover 时冻结单元格与相邻单元格出现色块断层；--row-hover 在 index.css 浅/深各一套。
      className={cn("group border-t border-border hover:bg-[var(--row-hover)]", className)}
      {...rest}
    />
  );
}

export function TD({ className, ...rest }: TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td
      // 行高节奏固定为 h-10（40px，与表头同档，规范 4.3 控制台默认行高）：正文行盒 22px 垂直居中，
      // 行内按钮（sm 32）也装得下；py-1 只是内容超高时的兜底内边距。
      className={cn("h-10 px-3 py-1 align-middle text-body", className)}
      {...rest}
    />
  );
}

export interface ResultCellProps extends HTMLAttributes<HTMLSpanElement> {
  /** 第一行：结果徽章 / 摘要。 */
  primary: ReactNode;
  /** 第二行：时间 / 补充信息；不传也保留空行占位。 */
  secondary?: ReactNode;
  primaryClassName?: string;
  secondaryClassName?: string;
}

/**
 * 结果列固定两行槽位（W8 t03）：第一行 22px、第二行 18px 写死，空槽也占位。
 * 测试结果从无到有时只填充槽位内容，行高与列宽不变（密钥表 / 最近探测 / 模型测试结果共用）。
 */
export function ResultCell({
  primary,
  secondary,
  primaryClassName,
  secondaryClassName,
  className,
  ...rest
}: ResultCellProps) {
  // W9：「未测试」这类只有第一行的结果，如果仍固定占两行槽位（22px + 18px），
  // 徽章会贴在槽位顶部、看起来不垂直居中。无第二行时让第一行跨满两行，
  // 由 items-center 在整块槽位里居中；槽位 class 本身不变（W8 契约保留）。
  const hasSecondary = secondary !== undefined && secondary !== null && secondary !== "";
  return (
    <span data-slot="result-cell" className={cn(RESULT_CELL_SLOT_CLASS, className)} {...rest}>
      <span
        className={cn(RESULT_CELL_PRIMARY_CLASS, !hasSecondary && "row-span-2", primaryClassName)}
      >
        {primary}
      </span>
      <span className={cn(RESULT_CELL_SECONDARY_CLASS, secondaryClassName)}>{secondary}</span>
    </span>
  );
}
