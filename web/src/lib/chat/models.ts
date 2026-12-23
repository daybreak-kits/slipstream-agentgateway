/**
 * 游乐场的模型选择候选（W5 票05 → 票53 → 票216 → 票207 → 输入区/弹窗去分页）。
 *
 * 候选由服务端按关键词分页的接口承载，但弹窗打开时按 200 一页沿 next_offset 一次拉全
 * 所有启用的公开模型，搜索在弹窗内对已加载候选本地即时过滤（模型量级撑死一千多条）。
 * 目标数直接读公开模型行的 target_count（后端已内联）。
 * 关键词归一化与排序参数只在 typeaheadQuery / loadChatModels 一处。
 */

import { controlPlane } from "@/lib/control-plane";
import type { AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
import { typeaheadQuery } from "@/lib/async-options";
import type { ListEnvelope } from "@/lib/control-plane/types";
import type { PublicModel } from "@/types";

/**
 * 单页取启用的公开模型：只列启用行，按模型名向服务端排序；可用性状态非 normal 的行
 * 由服务端随排序一起置尾（票 216），客户端只排当前页、跨页会乱。
 */
async function loadChatModelPage({
  query,
  offset,
  pageSize,
  signal,
}: AsyncComboboxLoadArgs): Promise<ListEnvelope<PublicModel>> {
  return controlPlane.models.listPublicModels(
    {
      ...typeaheadQuery(query, offset, pageSize),
      sort: "name.asc",
      filters: { enabled: true },
    },
    { signal },
  );
}

/** 后端只接受 25/50/100/200 四档 page_size；一次拉全按 200 一页。 */
export const CHAT_MODEL_PAGE_SIZE = 200;
/** 防止 next_offset 异常（不前进或重复）时死循环：最多 20 页 = 4000 条。 */
export const CHAT_MODEL_MAX_PAGES = 20;

export interface ChatModelLoadArgs {
  signal: AbortSignal;
}

/** 弹窗一次加载全部启用的公开模型（本地筛选，无分页）。 */
export type ChatModelLoader = (args: ChatModelLoadArgs) => Promise<PublicModel[]>;

/**
 * 模型试验的模型候选：按 200 一页沿 next_offset 拉全所有启用的公开模型。
 * 页数有上限防异常死循环；不再接受关键词与翻页参数，搜索由弹窗对已加载候选本地过滤。
 */
export async function loadChatModels({ signal }: ChatModelLoadArgs): Promise<PublicModel[]> {
  const items: PublicModel[] = [];
  const visited = new Set<number>();
  let offset = 0;
  for (let pageIndex = 0; pageIndex < CHAT_MODEL_MAX_PAGES; pageIndex += 1) {
    if (visited.has(offset)) break;
    visited.add(offset);
    const page = await loadChatModelPage({
      query: "",
      offset,
      pageSize: CHAT_MODEL_PAGE_SIZE,
      signal,
    });
    items.push(...page.items);
    const nextOffset = page.next_offset;
    if (nextOffset === null || nextOffset === undefined || nextOffset <= offset) break;
    offset = nextOffset;
  }
  return items;
}

/**
 * 对已加载的全部候选取模型名做本地即时过滤：去首尾空白、忽略大小写，
 * 空关键词返回全部候选。
 */
export function filterChatModels(items: readonly PublicModel[], query: string): PublicModel[] {
  const keyword = query.trim().toLowerCase();
  if (keyword === "") return [...items];
  return items.filter((item) => item.name.toLowerCase().includes(keyword));
}

export interface CurrentChatModelLookup {
  /** 按模型名精确等值命中的第一条；没有任何精确命中时为 null。 */
  item: PublicModel | null;
  /** 精确等值命中的条数（名称唯一，正常不会多条；多条时取第一条）。 */
  matches: number;
}

/**
 * 按模型名精确查找当前模型（票 207 → 本地查找）：在已加载的全部启用候选里按模型名
 * 精确等值筛选。找不到即当前模型不在启用候选里；多条时取第一条并报告条数。
 */
export function locateCurrentChatModel(
  items: readonly PublicModel[],
  name: string,
): CurrentChatModelLookup {
  if (name.trim() === "") return { item: null, matches: 0 };
  const exact = items.filter((item) => item.name === name);
  const first = exact[0];
  if (!first) return { item: null, matches: 0 };
  return { item: first, matches: exact.length };
}
