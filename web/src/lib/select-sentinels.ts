import { FILTER_COUNT_ALL_KEY } from "@/generated/contract";

/**
 * Radix Select 不接受空字符串作为 value；允许“全部/不限”的筛选统一使用该哨兵。
 * 值来自后端 `list_support.FILTER_COUNT_ALL_KEY`（经生成契约下发，票 189），
 * web 侧不再手写「__all__」。
 */
export const SELECT_ALL_VALUE = FILTER_COUNT_ALL_KEY;

/** 仅用于禁用占位项等不可提交的 Select value。 */
export const SELECT_NONE_VALUE = "__none__";
