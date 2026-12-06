/**
 * 有限集合筛选项的命中数量（W13 票 103 / 规范 6.7 / ADR-053）。
 *
 * 数字只来自后端的计数接口：后端按目标维度分组、一次查询算出「只选这一项、
 * 其余筛选不变」的条数。这里只做查表，不在前端统计（规范 6.7：拿不到时不显示，
 * 不显示估出来的数）。未知维度、未知选项一律返回 undefined，页面据此不显示数字，
 * 0 与「不知道」必须区分开。
 */

import type { FilterCountsGroup } from "./control-plane/operations/filter-counts";
import { SELECT_ALL_VALUE } from "./select-sentinels";

/**
 * 「全部」桶的键：后端 list_support.FILTER_COUNT_ALL_KEY 用同一个哨兵值，
 * 因此这个键不会与真实选项值（如自定义角色 key）冲突。
 */
export const FILTER_COUNT_ALL_KEY = SELECT_ALL_VALUE;

/** 一个列表的计数查询结果在外层的查表接口。 */
export interface FilterCountLookup {
  /** 该维度是否拿到了计数（false = 数据未到/出错/后端不返回，页面不显示数字）。 */
  known(group: string): boolean;
  /** 选项命中条数；value 等于 allValue（「全部」项）时查「全部」桶。 */
  countOf(group: string, value: string, allValue?: string): number | undefined;
}

/** 空查表：所有维度都未知（数据未到或出错时使用）。 */
export const UNKNOWN_FILTER_COUNTS: FilterCountLookup = {
  known: () => false,
  countOf: () => undefined,
};

export function lookupFilterCounts(
  groups: readonly FilterCountsGroup[] | undefined,
): FilterCountLookup {
  if (groups === undefined || groups.length === 0) return UNKNOWN_FILTER_COUNTS;
  const byGroup = new Map<string, Record<string, number>>();
  for (const group of groups) byGroup.set(group.key, group.counts);
  return {
    known: (group) => byGroup.has(group),
    countOf: (group, value, allValue = SELECT_ALL_VALUE) => {
      const counts = byGroup.get(group);
      if (counts === undefined) return undefined;
      const key = value === allValue ? FILTER_COUNT_ALL_KEY : value;
      const count = counts[key];
      return typeof count === "number" ? count : undefined;
    },
  };
}
