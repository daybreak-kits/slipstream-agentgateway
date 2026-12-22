/**
 * 游乐场的模型选择候选（W5 票05 → 票53 → 票216 → 票207）。
 *
 * 候选改由服务端按关键词分页返回（每页 25 条），不再一次性拉公开模型 + 全部目标。
 * 目标数直接读公开模型行的 target_count（后端已内联）。
 * 板块内联后，弹窗的搜索、翻页与当前模型精确查找都复用这里的同一个加载函数
 * （关键词归一化与排序参数只在 typeaheadQuery / loadChatModels 一处）。
 */

import { controlPlane } from "@/lib/control-plane";
import type { AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
import { typeaheadQuery } from "@/lib/async-options";
import type { ListEnvelope } from "@/lib/control-plane/types";
import type { PublicModel } from "@/types";

export type ChatModelLoader = (args: AsyncComboboxLoadArgs) => Promise<ListEnvelope<PublicModel>>;

/**
 * 模型试验的模型候选：只列启用的公开模型，按模型名向服务端要排序；关键词、每页条数与
 * offset 交给服务端。可用性状态非 normal 的行由服务端随排序一起置尾（票 216），
 * 客户端只排当前页、跨页会乱。
 */
export async function loadChatModels({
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

export interface CurrentChatModelLookup {
  /** 按模型名精确等值命中的第一条；没有任何精确命中时为 null。 */
  item: PublicModel | null;
  /** 精确等值命中的条数（名称唯一，正常不会多条；多条时取第一条）。 */
  matches: number;
}

/**
 * 按模型名精确查找当前模型（票 207）：用当前模型名作为关键词请求公开模型候选，
 * 在返回结果里按模型名精确等值筛选。关键词是包含匹配，不能取命中的第一条；
 * 第一页没有精确命中就按 next_offset 继续翻页，直到命中或候选耗尽（有界）。
 */
export async function locateCurrentChatModel(
  load: ChatModelLoader,
  name: string,
  signal: AbortSignal,
): Promise<CurrentChatModelLookup> {
  if (name.trim() === "") return { item: null, matches: 0 };

  let offset = 0;
  const visited = new Set<number>();
  while (!visited.has(offset)) {
    visited.add(offset);
    const page = await load({ query: name, offset, signal });
    const exact = page.items.filter((item) => item.name === name);
    if (exact.length > 0) {
      const first = exact[0];
      if (first !== undefined) return { item: first, matches: exact.length };
      return { item: null, matches: 0 };
    }
    const nextOffset = page.next_offset;
    if (nextOffset === null || nextOffset === undefined || nextOffset <= offset) break;
    offset = nextOffset;
  }
  return { item: null, matches: 0 };
}
