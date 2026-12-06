/**
 * 模型域的 typed operations（W4 票04）：上游模型、公开模型、模型可用性规则。
 *
 * 页面只调语义方法：请求体与行级响应都来自 web/src/generated/contract.ts 的
 * 生成契约（列表/详情的行类型见 @/types 的别名）。
 */

import type {
  AdoptModelsDevBatchResult,
  AdoptModelsDevResult,
  ModelBulk,
  ModelsDevBindingIn,
  ModelsDevCandidatesOut,
  ModelsDevSnapshotStatus,
  PublicModelCreate,
  PublicModelPatch,
  PublicModelPatchOut,
  RuleCreate,
  RulePatch,
  UpstreamModelCreate,
  UpstreamModelPatch,
  UpstreamModelPatchOut,
} from "@/generated/contract";
import type {
  AvailabilityRule,
  ModelBatchResult,
  ModelTarget,
  PublicModel,
  UpstreamModel,
} from "@/types";

import type {
  FilterCounts,
  PublicModelFilterCountsQuery,
  UpstreamModelFilterCountsQuery,
} from "./filter-counts";
import type { ListEnvelope, ListQuery, OperationOptions } from "../types";

/** 行级可用性写接口的响应：上游模型/公开模型两条 PATCH 路由都回整行（含 window_skip）。 */
export type AvailabilityPatchResult = UpstreamModelPatchOut | PublicModelPatchOut;

/** 行级启停/冷却的提交字段：两条 PATCH 请求体共有的三个键（窗口期提示由响应给出）。 */
export type AvailabilityPatchIn = Pick<
  UpstreamModelPatch,
  "enabled" | "cooldown_until_ms" | "version"
>;

export interface ModelsOperations {
  /** GET /api/v1/upstream-models：服务端分页/搜索/排序（page_size 档位由后端校验）。 */
  listUpstreamModels(
    query?: ListQuery,
    options?: OperationOptions,
  ): Promise<ListEnvelope<UpstreamModel>>;
  /** GET /api/v1/upstream-models/filter-counts：状态下拉命中数（其余筛选照常生效）。 */
  upstreamModelFilterCounts(
    query?: UpstreamModelFilterCountsQuery,
    options?: OperationOptions,
  ): Promise<FilterCounts>;
  /** GET /api/v1/upstream-models/{id}：按 id 取单条（编辑器/抽屉回填，票 51 甲-3）。 */
  getUpstreamModel(id: string, options?: OperationOptions): Promise<UpstreamModel>;
  updateUpstreamModel(id: string, input: UpstreamModelPatch): Promise<UpstreamModel>;
  createUpstreamModel(input: UpstreamModelCreate): Promise<UpstreamModel>;
  removeUpstreamModel(id: string): Promise<void>;
  bulkUpstreamModels(input: ModelBulk): Promise<ModelBatchResult>;
  /** POST /api/v1/upstream-models/{id}/adopt-modelsdev：单条兑入空键 */
  adoptModelsDev(id: string): Promise<AdoptModelsDevResult>;
  /** POST /api/v1/upstream-models/adopt-modelsdev：批量兑入 */
  adoptAllModelsDev(): Promise<AdoptModelsDevBatchResult>;
  modelsDevStatus(options?: OperationOptions): Promise<ModelsDevSnapshotStatus>;
  /** GET /api/v1/upstream-models/modelsdev-candidates?q=：库内快照关键词搜索（手动绑定）。 */
  searchModelsDevCandidates(
    query: string,
    options?: OperationOptions,
  ): Promise<ModelsDevCandidatesOut>;
  /** PUT /api/v1/upstream-models/{id}/modelsdev-binding：显式绑定快照条目并兑入。 */
  bindModelsDev(id: string, input: ModelsDevBindingIn): Promise<AdoptModelsDevResult>;
  /** DELETE /api/v1/upstream-models/{id}/modelsdev-binding：解除绑定（回到按名称匹配）。 */
  clearModelsDevBinding(id: string): Promise<UpstreamModel>;

  /** GET /api/v1/model-targets：公开模型成员行（路由成员选择/实验模型清单）。 */
  listModelTargets(
    query?: ListQuery,
    options?: OperationOptions,
  ): Promise<ListEnvelope<ModelTarget>>;
  listPublicModels(
    query?: ListQuery,
    options?: OperationOptions,
  ): Promise<ListEnvelope<PublicModel>>;
  /** GET /api/v1/public-models/filter-counts：状态下拉命中数（手工+自动两组一起算）。 */
  publicModelFilterCounts(
    query?: PublicModelFilterCountsQuery,
    options?: OperationOptions,
  ): Promise<FilterCounts>;
  /** GET /api/v1/public-models/{id}：按 id 取单条（含成员与可用性）。 */
  getPublicModel(id: string, options?: OperationOptions): Promise<PublicModel>;
  createPublicModel(input: PublicModelCreate): Promise<PublicModel>;
  updatePublicModel(id: string, input: PublicModelPatch): Promise<PublicModel>;
  removePublicModel(id: string): Promise<void>;
  bulkPublicModels(input: ModelBulk): Promise<ModelBatchResult>;

  /** GET /api/v1/availability-rules */
  listRules(query?: ListQuery, options?: OperationOptions): Promise<ListEnvelope<AvailabilityRule>>;
  /** GET /api/v1/availability-rules/{id}：按 id 取单条规则。 */
  getRule(id: string, options?: OperationOptions): Promise<AvailabilityRule>;
  createRule(input: RuleCreate): Promise<AvailabilityRule>;
  updateRule(id: string, input: RulePatch): Promise<void>;
  removeRule(id: string): Promise<void>;

  /** 行级启停/冷却（上游模型或公开模型共用）：PATCH 单行，返回窗口期提示。 */
  setAvailability(
    kind: "upstream" | "public",
    id: string,
    input: AvailabilityPatchIn,
  ): Promise<AvailabilityPatchResult>;
}
