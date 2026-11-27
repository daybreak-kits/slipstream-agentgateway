import type { RepriceSummary } from "@/generated/contract";
import type { PublicModelPrice } from "@/types";

import type { ListEnvelope, ListQuery, OperationOptions } from "../types";

/** 价目导出/导入行（v1 只含模型行进价；null/空串 = 不改该字段）。 */
export interface PriceExportRow {
  id?: string | null;
  name?: string | null;
  model_type?: string | null;
  /**
   * 行版本号（W10 乙-6）：带上就按版本冲突保护，对不上整批 409；不带就无条件写。
   * 手写字段——gen_ts 不生成它（后端 schema 的价目行没有这个键）。
   */
  version?: number;
  cost_input_per_1m?: string | number | null;
  cost_output_per_1m?: string | number | null;
  markup?: string | number | null;
}

/** 价目 JSON 导出文件（v1 不含缓存价）。 */
export interface PriceExportFile {
  schema_version?: number;
  exported_at_ms?: number | null;
  meta?: Record<string, unknown> | null;
  upstream_models: PriceExportRow[];
}

export interface PriceImportResult {
  changed: number;
  missing?: string[];
  skipped?: number;
  /** W2 票42：导入写价后自动补算待补价事件的反馈。 */
  reprice?: RepriceSummary;
}

/**
 * 价目操作（ADR-020）：公开模型派生价、JSON 导入导出。
 * 模型行成本/倍率与缓存价的写入都归 models 域（updateUpstreamModel 整页保存），
 * 本域不再有写接口（票 54 删掉了 /api/v1/prices/upstream）。
 */
export interface PricesOperations {
  /** GET /api/v1/prices/public-models：公开模型派生价（只读，服务端分页）。 */
  publicModelPrices(
    query?: ListQuery,
    options?: OperationOptions,
  ): Promise<ListEnvelope<PublicModelPrice>>;
  /** GET /api/v1/prices/export：导出当前价目文件。 */
  exportPrices(options?: OperationOptions): Promise<PriceExportFile>;
  /** POST /api/v1/prices/import：整批导入，任一行失败全批 422。 */
  importPrices(body: PriceExportFile): Promise<PriceImportResult>;
}

/** 未定价条目（ticket 17 口径）：成本/花费两侧待补价行。 */
export interface UnpricedList {
  cost: Array<Record<string, unknown>>;
  charge: Array<Record<string, unknown>>;
}
