import type {
  PriceExportOut,
  PriceExportRowOut,
  PriceImportResult as PriceImportResultContract,
} from "@/generated/contract";
import type { PublicModelPrice } from "@/types";

import type { ListEnvelope, ListQuery, OperationOptions } from "../types";

/** 价目导出行：契约 PriceExportOut.upstream_models 的行（v1 只含模型行进价）。 */
export type PriceExportRow = PriceExportRowOut;

/** GET /api/v1/prices/export 的响应：价目 JSON 导出文件（含模型行上的缓存价）。 */
export type PriceExportFile = PriceExportOut;

/**
 * 价目导入行（POST /api/v1/prices/import 的请求体行）——**刻意手写**：
 * 后端 routers_pricing_io.py 用 PriceImportIn.model_validate 而不是签名参数，
 * 目的就是不让它进 components.schemas（见 api/src/l06_api/schemas.py 的注释），
 * 所以契约里没有这个形状。字段语义与后端 PriceImportRow 一致：
 * null/空串 = 不改该字段；version 带上才做行版本冲突保护（导出文件里没有）。
 */
export interface PriceImportRow {
  id?: string | null;
  name?: string | null;
  model_type?: string | null;
  /** 行版本号（W10 乙-6）：带上就按版本冲突保护，对不上整批 409；不带就无条件写。 */
  version?: number;
  cost_input_per_1m?: string | number | null;
  cost_output_per_1m?: string | number | null;
  cache_read_per_1m?: string | number | null;
  cache_write_per_1m?: string | number | null;
  markup?: string | number | null;
}

/**
 * 价目导入请求体——同样刻意手写（原因见 PriceImportRow）：与 GET /prices/export
 * 的文件形状同构，schema_version 当前只接受 1。
 */
export interface PriceImportFile {
  schema_version?: number;
  exported_at_ms?: number | null;
  meta?: Record<string, unknown> | null;
  upstream_models: PriceImportRow[];
}

/** 导入结果（含 W2 票42 的自动补价反馈）。 */
export type PriceImportResult = PriceImportResultContract;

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
  importPrices(body: PriceImportFile): Promise<PriceImportResult>;
}

/**
 * 未定价条目（ticket 17 口径）：成本/花费两侧待补价行。
 *
 * 后端 GET /api/v1/unpriced 已退役（见 api/src/l06_api/routers_billing.py 头部注释），
 * 没有对应的 response_model，故无契约类型；本导出目前全仓无引用，保留以免破坏
 * 潜在调用点（types.ts 的同名类型是账单域在用，二者不是同一形状）。
 */
export interface UnpricedList {
  cost: Array<Record<string, unknown>>;
  charge: Array<Record<string, unknown>>;
}
