import type { ListQuery } from "@/lib/control-plane/types";

/** 输入即搜索下拉每次取的条数（票 52：显示前 25 条，翻下一页时带上 offset）。 */
export const TYPEAHEAD_PAGE_SIZE = 25;

/**
 * 下拉取数参数：关键词去首尾空白后作为 q，空白关键词不传。
 * filters 由调用方按资源语义给（例如成员候选只要 enabled 的上游模型）。
 */
export function typeaheadQuery(
  query: string,
  offset: number,
  pageSize = TYPEAHEAD_PAGE_SIZE,
  filters?: ListQuery["filters"],
): ListQuery {
  const keyword = query.trim();
  return {
    pageSize,
    offset,
    ...(filters ? { filters } : {}),
    ...(keyword === "" ? {} : { q: keyword }),
  };
}

/** 把「下一页」的结果追加到已有选项后面，按 key 去重（翻页期间数据变动时不闪重）。 */
export function appendOptionPage<T>(
  previous: readonly T[],
  page: readonly T[],
  key: (item: T) => string,
): T[] {
  const seen = new Set(previous.map(key));
  const appended = page.filter((item) => {
    const id = key(item);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return [...previous, ...appended];
}
