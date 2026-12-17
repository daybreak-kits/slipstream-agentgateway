/**
 * 表单控件共享盒模型（规范 7.4 / 4.2 / 5.1 / 5.2）。
 *
 * Input、SelectTrigger、Textarea、AsyncCombobox 的边框、圆角、底色、字号、禁用态
 * 与内边距都在这里定义一次；控件高度只用 CONTROL_HEIGHTS（默认 md 36），
 * 需要紧凑档时由原语的 size 变体决定，调用点不再手写 h-*。
 */
export const CONTROL_BOX =
  "rounded-control border border-border-strong bg-surface text-sm text-title transition-colors disabled:cursor-not-allowed disabled:opacity-50";

/** 控件高度档：sm 32（表格行内、分页、紧凑筛选）/ md 36（默认）。 */
export const CONTROL_HEIGHTS = {
  sm: "h-8",
  md: "h-9",
} as const;

export const CONTROL_HEIGHT = CONTROL_HEIGHTS.md;

export const CONTROL_PADDING = "px-3";
