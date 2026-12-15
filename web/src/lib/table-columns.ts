import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 表格列元数据（规范 7.7 与 DESIGN.md 第 10 节 + W5 D1 + W13 票 92）：
 * DataTable、ModelsTable、PriceTable 共用同一套「对齐 align / 冻结 sticky」口径，
 * 列定义只声明语义，具体类名由本模块统一给出，避免三套表格各自手写导致头身不一致或漏冻结。
 * sticky 两端封闭：left = 标识列冻结在数据列最左（规范 6.7），right = 操作列冻结在尾部。
 */
export type TableColumnAlign = "left" | "center" | "right";
export type TableColumnSticky = "left" | "right";

/** 列布局元数据：表格组件把它同时应用到 th 与 td（头身同用）。 */
export interface TableColumnLayoutMeta {
  /** 对齐：数值列 right、状态/操作列 center 或 right、文本列 left；表头与表体必须同侧。 */
  align?: TableColumnAlign;
  /** 数值列（金额/数量/百分比）：表头与表体同时右对齐并加 .tnum 等宽数字，页面不再手写。 */
  numeric?: boolean;
  /** 冻结列（Excel 冻结窗格语义）：left = 标识列（名称/编号）冻结在数据列最左；
   * right = 操作列（最后一列）冻结在尾部。只在 ≥lg 生效（票 176：窄屏两端冻结会吃满容器宽，
   * 数据列一列都看不到），<lg 取消冻结、按普通列随内容横向滚动。 */
  sticky?: TableColumnSticky;
  /** 追加到 th 与 td 的类（对齐/字号等逃生通道；常规对齐优先用 align）。 */
  className?: string;
  /** 仅追加到 th 的覆盖通道（多行表头等）。 */
  headerClassName?: string;
  /** 固定布局列宽（CSS 长度，如 "10rem"、"18.25%"）：table-fixed 下由 `tableColumnWidthStyle`
   * 写进表头内联样式，列宽只由列定义决定、不随单元格内容或状态变化（W8 t03）。 */
  width?: string;
}

/** 三套表格共用的列定义（票 182）：键、标题、单元格渲染、是否可隐藏、是否可排序、
 * 排序取值、对齐、冻结、宽度都在这一套字段上，别处不再各立一套接口。
 *
 * ModelsTable 与 PriceTable 直接用 `TableColumn<T>` 声明列；DataTable 的页面列仍按 TanStack
 * 的 ColumnDef 写（页面调用不动），组件内部用 `toTableColumnSpec` 把列适配成同一套字段。 */
export interface TableColumnSpec<T = unknown> extends TableColumnLayoutMeta {
  /** 列 id：列显隐、排序、单元格包装都按它找列。 */
  key: string;
  /** 列设置菜单里的名称；缺省时该列不进列设置菜单（DataTable 的表头是函数、又没给 meta.label 的情形）。 */
  label?: string;
  /** false = 勾选列/操作列等固定列，不进列设置菜单，也不能被隐藏。 */
  hideable?: boolean;
  /** 可排序列（规范 7.7）：点击表头循环 升 → 降 → 取消；服务端模式的排序列名见 sortKey。 */
  sortable?: boolean;
  /** 客户端排序取值；null（未配价等）恒排在最后。 */
  sortValue?: (row: T) => number | string | null;
  /** 服务端模式的排序列名；缺省用 key。 */
  sortKey?: string;
}

/** 页面直接声明的完整列定义：在 TableColumnSpec 之上补齐标题与单元格渲染。 */
export interface TableColumn<T> extends TableColumnSpec<T> {
  /** 列设置菜单里的名称，也是默认表头文案。 */
  label: string;
  /** 复杂表头（多行、图标等）；缺省渲染 label。 */
  header?: ReactNode;
  /** 单元格渲染。 */
  cell: (row: T) => ReactNode;
}

const ALIGN_CLASS: Record<TableColumnAlign, string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

/**
 * 冻结列单元格（≥lg 生效，票 176）：不透明底色 + 左侧分割阴影 + 列层级（高于表体、低于吸顶表头，
 * 见 index.css 的 --z-sticky-column / --z-sticky-head）；行悬浮由 TR 的 group 与
 * --row-hover 同步，避免 hover 时出现色块断层。
 * 底色走行背景变量 --row-bg（W6 ticket 10）：行有微灰/微黄底色时冻结列同步着色，
 * 不再出现白底断层；无行色时回落 --surface。pr-2 是末列收窄的右 padding（贴边）。
 */
export const FROZEN_COLUMN_CELL_CLASS =
  "lg:sticky lg:right-0 lg:z-[var(--z-sticky-column)] lg:pr-2 lg:bg-[var(--row-bg,var(--surface))] lg:shadow-[inset_1px_0_0_var(--border)] lg:group-hover:bg-[var(--row-hover)]";

/** 冻结列表头：底色跟随表头行（bg-surface-2），层级高于吸顶表头，横向滚动时压住其它表头；末列同样收窄右 padding。 */
export const FROZEN_COLUMN_HEADER_CLASS =
  "lg:sticky lg:right-0 lg:z-[var(--z-sticky-head)] lg:pr-2 lg:bg-surface-2 lg:shadow-[inset_1px_0_0_var(--border)]";

/**
 * 标识列左侧冻结（W13 票 92，规范 6.7）：名称/编号列冻结在数据列最左，横向滚动时始终可见。
 * 与右侧操作列同一套机制：不透明底色（--row-bg，无行色回落 --surface）+ 列层级 + 分割阴影；
 * 分割线画在列的右缘（inset_-1px），因为冻结列贴在左边界、右侧才是与滚动内容的分界。
 */
export const FROZEN_COLUMN_LEFT_CELL_CLASS =
  "lg:sticky lg:left-0 lg:z-[var(--z-sticky-column)] lg:bg-[var(--row-bg,var(--surface))] lg:shadow-[inset_-1px_0_0_var(--border)] lg:group-hover:bg-[var(--row-hover)]";

/** 左侧冻结列表头：底色跟随表头行（bg-surface-2），层级高于吸顶表头，横向滚动时压住其它表头。 */
export const FROZEN_COLUMN_LEFT_HEADER_CLASS =
  "lg:sticky lg:left-0 lg:z-[var(--z-sticky-head)] lg:bg-surface-2 lg:shadow-[inset_-1px_0_0_var(--border)]";

/**
 * 标识列在窄屏的硬上限（票 176，规范 6.2 第 4 条）：
 * auto 布局下 width 只是下限，长名称会把标识列撑到比容器还宽（375 实测 867px / 容器 326px），
 * 于是「左冻结 + 右冻结」中间一列数据都看不到。窄屏（<lg）取消两端冻结后，标识列还要有上限，
 * 溢出的名称省略：<sm 用 --col-narrow-min 这一档手机宽度（375 容器只有 326，声明宽度 11–13rem
 * 会让第二列直接出界），sm–lg 用列自己的声明宽度（--col-narrow-max 由 tableColumnWidthStyle
 * 写到 th/td）。宽屏不加这类，仍按票 161 随内容自适应、不截断。
 */
/** <sm（手机竖屏）标识列的硬上限：375 容器 326，11–13rem 的声明宽度放不下一列数据。 */
export const NARROW_IDENTIFIER_MIN_WIDTH = "6rem";

export const NARROW_IDENTIFIER_CAP_CLASS =
  "max-lg:overflow-hidden max-lg:text-ellipsis max-sm:[max-width:var(--col-narrow-min)] " +
  "sm:max-lg:[max-width:var(--col-narrow-max)] lg:[min-width:var(--col-ident-min)]";

/**
 * 操作列单元格内容的统一包装（W6 ticket 10 / user story 38）：表格组件对 sticky 列的
 * 单元格内容套一层 flex justify-end，让按钮组贴近表格右边缘，而不是停在列左侧留白。
 * 只对 td 内容生效（th 由 align 控制文本对齐）。
 *
 * W9：全局回到 auto 布局后，操作列不再按「按钮数 × 固定按钮宽」估算宽度（那条公式在
 * 按钮少时会留下整列空白，按钮多时又可能装不下）。改为让列宽由真实内容决定：
 * w-[1%] 把该列的期望宽度压到最小，whitespace-nowrap 让按钮组保持单行，
 * 浏览器 auto 布局下该列宽即等于内容 max-content；其余列分走剩余宽度。
 */
export const ACTION_CELL_WRAPPER_CLASS = "flex flex-nowrap justify-end";

/** 操作列（sticky 尾列）按内容 max-content 收缩：w-[1%] + 不换行，列宽随行内按钮组实际宽度。 */
export const ACTION_COLUMN_SIZING_CLASS = "w-[1%] whitespace-nowrap";

/**
 * 固定布局表格（W8 t03）：table-layout: fixed —— 列宽只由列定义 width 决定，
 * 单元格内容（测试结果出现、按钮文案变化）不再反过来改变列宽。
 */
export const TABLE_FIXED_LAYOUT_CLASS = "table-fixed";

/**
 * 固定布局表格的操作列内容包装（W8 t03）：在右贴边的基础上，把行内按钮的最小宽度固定为
 * 3.5rem——文案在「测试 / 测试中」、空态与结果态之间切换时按钮不塌缩，操作列不抖动。
 * 仅在 `layout="fixed"` 的表格（及密钥表）使用；普通表格继续用 ACTION_CELL_WRAPPER_CLASS。
 */
export const STABLE_ACTION_CELL_WRAPPER_CLASS = ACTION_CELL_WRAPPER_CLASS + " [&_button]:min-w-14";

/** 两行式表格行高（W10 票67）：52px；单行表格继续用原高度（h-9 36 / 紧凑 h-8 32）。
 * 行高只作为最小高度，内容更高时自然撑开；不要把它当固定高度。 */
export type TableRowHeight = "default" | "two-line";

/** 两行式表格行类：token 在 index.css 的 --table-row-height-two-line。 */
export const TWO_LINE_ROW_CLASS = "table-row-two-line";

/**
 * 结果列固定两行槽位（W8 t03）：第一行 22px（结果徽章/摘要）、第二行 18px（时间/补充），
 * 空槽也占位——测试结果出现/消失时行高不变。
 */
export const RESULT_CELL_SLOT_CLASS = "grid h-[2.625rem] grid-rows-[1.375rem_1.125rem] gap-0.5";
/** 结果列槽位第一行（徽章/摘要）。 */
export const RESULT_CELL_PRIMARY_CLASS = "flex min-w-0 items-center gap-1.5 overflow-hidden";
/** 结果列槽位第二行（时间/补充信息），空串也保留占位行。 */
export const RESULT_CELL_SECONDARY_CLASS = "block truncate text-2xs";
/** 结果列槽位固定行数：DOM 断言与 SSR 检查用它证明「两行槽位」不随状态变化。 */
export const RESULT_CELL_LINE_COUNT = 2;

/**
 * 列宽 → 表头内联样式。fixed 布局把 width 写成固定列宽（table-fixed 取首行表头宽度）；
 * auto 布局（W9 默认）改用 minWidth：列可以随内容变宽（自适应），但不会被压得比声明值更窄。
 * 未声明 width 时不出样式，列宽完全由内容与容器宽度决定。
 */
export function tableColumnWidthStyle(
  meta?: TableColumnLayoutMeta,
  layout: "auto" | "fixed" = "auto",
): CSSProperties | undefined {
  if (!meta?.width) return undefined;
  if (layout === "fixed") return { width: meta.width };
  // 票 176：标识列在 sm–lg 的窄屏上限取列自己的声明宽度（NARROW_IDENTIFIER_CAP_CLASS 读
  // --col-narrow-max）；<sm 统一收紧到 --col-narrow-min（见 NARROW_IDENTIFIER_MIN_WIDTH）。
  // 同一份声明因此同时给出「宽屏下限（自适应）」。其它列只有下限。
  // 标识列的下限也必须走变量：窄屏要允许它缩到上限以内，写死 minWidth 会把列顶回声明宽度。
  return meta.sticky === "left"
    ? ({
        "--col-ident-min": meta.width,
        "--col-narrow-max": meta.width,
        "--col-narrow-min": NARROW_IDENTIFIER_MIN_WIDTH,
      } as CSSProperties)
    : { minWidth: meta.width };
}

/**
 * 操作列固定宽度（W8 t03）：按行内按钮数量换算，保证结果/按钮文案变化时操作列宽度恒定。
 * - 带图标 dense ActionButton 自然宽 4rem（图标 14 + 间距 8 + 2 汉字 26 + 左右 padding 16）；
 * - 纯文字 dense 按钮传 buttonWidthRem=3.5（密钥表）；
 * - 间距 0.25rem（gap-1）、单元格左右 padding 1.5rem（px-3 + 冻结列 pr-2 的余量）。
 */
export function actionColumnWidth(buttonCount: number, buttonWidthRem = 4): string {
  const count = Math.max(1, Math.trunc(buttonCount));
  const width = count * buttonWidthRem + (count - 1) * 0.25 + 1.5;
  return String(Math.round(width * 100) / 100).replace(/\.0+$/, "") + "rem";
}

/** 列的对齐类：th 与 td 共用，保证头身同侧。 */
export function tableColumnAlignClass(align?: TableColumnAlign): string | undefined {
  return align ? ALIGN_CLASS[align] : undefined;
}

/** 冻结列默认对齐（W5 D1 + W6 ticket 10 + 票 92）：标识列左冻结默认左对齐（文本列），
 * 操作列右冻结与数值列默认右对齐；显式 align 永远优先，头身同侧。 */
function resolvedAlign(meta: TableColumnLayoutMeta): TableColumnAlign | undefined {
  if (meta.align) return meta.align;
  if (meta.sticky === "left") return "left";
  return meta.sticky === "right" || meta.numeric === true ? "right" : undefined;
}

/** 数值列的等宽数字类：表头与表体共用，避免有的列只有 td 有 tnum。 */
function numericClass(meta?: TableColumnLayoutMeta): string | undefined {
  return meta?.numeric === true ? "tnum" : undefined;
}

/** th 完整类：对齐 + 冻结表头/操作列 max-content + 逃生通道（调用方需在 cn 中最后合并本返回值以覆盖默认类）。 */
export function tableColumnHeaderClass(meta?: TableColumnLayoutMeta): string | undefined {
  if (!meta) return undefined;
  return cn(
    tableColumnAlignClass(resolvedAlign(meta)),
    numericClass(meta),
    meta.sticky === "left" && FROZEN_COLUMN_LEFT_HEADER_CLASS,
    meta.sticky === "left" && NARROW_IDENTIFIER_CAP_CLASS,
    meta.sticky === "right" && FROZEN_COLUMN_HEADER_CLASS,
    meta.sticky === "right" && ACTION_COLUMN_SIZING_CLASS,
    meta.className,
    meta.headerClassName,
  );
}

/** td 完整类：对齐 + 冻结单元格/操作列 max-content + 逃生通道。 */
export function tableColumnCellClass(meta?: TableColumnLayoutMeta): string | undefined {
  if (!meta) return undefined;
  return cn(
    tableColumnAlignClass(resolvedAlign(meta)),
    numericClass(meta),
    meta.sticky === "left" && FROZEN_COLUMN_LEFT_CELL_CLASS,
    meta.sticky === "left" && NARROW_IDENTIFIER_CAP_CLASS,
    meta.sticky === "right" && FROZEN_COLUMN_CELL_CLASS,
    meta.sticky === "right" && ACTION_COLUMN_SIZING_CLASS,
    meta.className,
  );
}

/**
 * 行状态底色（W6 ticket 10 / user story 41/43）：关闭行 neutral 微灰、冷却行 warning 微黄，
 * 用 index.css 的 --neutral-soft / --warning-soft（浅深各一套）。
 * 冷却行不置尾只变色；关闭行变色 + 默认置尾（置尾见 lib/table-order）。
 * 类名必须是字面量：Tailwind 扫描不到模板字符串拼出来的类。
 */
export type TableRowTone = "neutral" | "warning" | "danger";

const ROW_TONE_BG_CLASS: Record<TableRowTone, string> = {
  neutral: "bg-[var(--neutral-soft)]",
  warning: "bg-[var(--warning-soft)]",
  /** 失败的下发（票 61）：整行浅红，和状态列的「失败」互相印证。 */
  danger: "bg-[var(--danger-soft)]",
};

const ROW_TONE_CSS_VAR: Record<TableRowTone, string> = {
  neutral: "--neutral-soft",
  warning: "--warning-soft",
  danger: "--danger-soft",
};

/** 行色对应的 TR 追加类。 */
export function rowToneClass(tone?: TableRowTone): string | undefined {
  return tone ? ROW_TONE_BG_CLASS[tone] : undefined;
}

/**
 * 定位行的底色（票 153）：列表页带 ?focus=<id> 落地时，指出是哪一行。
 * 走 --accent（浅色 = primary-soft），与行状态色区分开：状态是事实，定位是一次性提示。
 */
export const FOCUSED_ROW_CLASS = "bg-accent";

/** 定位行的内联样式：与行状态色同一条 --row-bg 通道，冻结列同步着色。 */
export const FOCUSED_ROW_STYLE: CSSProperties = { "--row-bg": "var(--accent)" } as CSSProperties;

/** 定位行的标记属性与选择器：scrollIntoView 与浏览器验收都认它。 */
export const FOCUSED_ROW_ATTR = "data-row-focus";
export const FOCUSED_ROW_SELECTOR = "[" + FOCUSED_ROW_ATTR + "='true']";

/** 定位行的 TR 标记属性（两套表共用，避免各写一份字面量）。 */
export function focusedRowProps(focused: boolean): { "data-row-focus"?: "true" } {
  return focused ? { "data-row-focus": "true" } : {};
}

/** 行色对应的 TR 内联样式：把同一色调写进 --row-bg，冻结列（bg-[var(--row-bg,…)]）同步着色不断层。 */
export function rowToneTrStyle(tone?: TableRowTone): CSSProperties | undefined {
  if (!tone) return undefined;
  return { "--row-bg": `var(${ROW_TONE_CSS_VAR[tone]})` } as CSSProperties;
}
