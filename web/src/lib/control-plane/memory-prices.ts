import { clone } from "./memory-adapter";
import { derivePublicModelPrices, upstreamModels } from "./memory/fixtures";
import type { PriceExportFile, PriceImportFile, PricesOperations } from "./operations/prices";
import { paginateRows } from "./types";

/** 内存价目域：公开模型派生价与导出/导入（写价走 models 行的整页保存）。 */
export function createMemoryPrices(): PricesOperations {
  return {
    publicModelPrices: async (query) => {
      const page = paginateRows(
        derivePublicModelPrices(),
        query,
        (row) => row.name + " " + row.public_model_id,
      );
      return { ...page, items: clone(page.items) };
    },
    exportPrices: async (): Promise<PriceExportFile> => ({
      schema_version: 1,
      exported_at_ms: Date.now(),
      meta: { cache_prices: "out-of-scope-v1" },
      upstream_models: upstreamModels.map((model) => ({
        id: model.id,
        name: model.name,
        model_type: model.model_type,
        cost_input_per_1m: model.cost_input_per_1m ?? null,
        cost_output_per_1m: model.cost_output_per_1m ?? null,
        cache_read_per_1m: model.cache_read_per_1m ?? null,
        cache_write_per_1m: model.cache_write_per_1m ?? null,
        markup: model.markup ?? "",
      })),
    }),
    importPrices: async (body: PriceImportFile) => {
      let changed = 0;
      let skipped = 0;
      for (const item of body.upstream_models) {
        const row = upstreamModels.find((model) =>
          item.id ? model.id === item.id : model.name === item.name,
        );
        if (!row) continue;
        const patch: Partial<typeof row> = {};
        if (typeof item.cost_input_per_1m === "string")
          patch.cost_input_per_1m = item.cost_input_per_1m;
        if (typeof item.cost_output_per_1m === "string")
          patch.cost_output_per_1m = item.cost_output_per_1m;
        if (typeof item.markup === "string") patch.markup = item.markup;
        if (Object.keys(patch).length === 0) {
          skipped += 1;
          continue;
        }
        Object.assign(row, patch);
        changed += 1;
      }
      return {
        changed,
        skipped,
        // 内存适配器不做补价：契约要求 reprice 必填，用零事件表达「没有可补的」。
        reprice: { events: 0, charge_micro: null, free_events: 0, suspended_user_ids: [] },
      };
    },
  };
}
