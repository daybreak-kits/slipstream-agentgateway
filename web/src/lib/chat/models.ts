/**
 * 游乐场的模型选择候选（W5 票05 → 票53）。
 *
 * 候选改由服务端按关键词分页返回（每页 25 条），不再一次性拉公开模型 + 全部目标。
 * 目标数直接读公开模型行的 target_count（后端已内联）。
 */

import { controlPlane } from "@/lib/control-plane";
import type { AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
import { typeaheadQuery } from "@/lib/async-options";
import type { ListEnvelope } from "@/lib/control-plane/types";
import type { PublicModel } from "@/types";

/** 游乐场模型候选：只列启用的公开模型；关键词与 offset 交给服务端。 */
export async function loadChatModels({
  query,
  offset,
  signal,
}: AsyncComboboxLoadArgs): Promise<ListEnvelope<PublicModel>> {
  return controlPlane.models.listPublicModels(
    { ...typeaheadQuery(query, offset), filters: { enabled: true } },
    { signal },
  );
}
