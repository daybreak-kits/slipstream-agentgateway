/**
 * 模型域的 typed operations（W4 票04）：上游模型、公开模型、模型可用性规则。
 *
 * 页面只调语义方法；上游模型/公开模型列表的响应仍是手写领域类型（后端这些路由
 * 返回 dict 未声明 response_model），请求体与 models.dev 兑入结果用生成契约类型。
 */

import type {
  AdoptModelsDevBatchResult,
  AdoptModelsDevResult,
  ModelBulk,
  ModelsDevSnapshotStatus,
  PublicModelCreate,
  PublicModelPatch,
  RuleCreate,
  RulePatch,
  UpstreamModelCreate,
  UpstreamModelPatch,
} from "@/generated/contract";
import type {
  AvailabilityRule,
  ModelBatchResult,
  ModelTarget,
  PublicModel,
  UpstreamModel,
} from "@/types";

import type { ListEnvelope, ListQuery, OperationOptions } from "../types";

/** 行级可用性写接口的响应：窗口期启用时后端带 window_skip 提示。 */
export interface AvailabilityPatchResult {
  window_skip?: { message: string } | null;
}

export interface ModelsOperations {
  /** GET /api/v1/upstream-models：服务端分页/搜索/排序（page_size 档位由后端校验）。 */
  listUpstreamModels(
    query?: ListQuery,
    options?: OperationOptions,
  ): Promise<ListEnvelope<UpstreamModel>>;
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

  /** GET /api/v1/model-targets：公开模型成员行（路由成员选择/实验模型清单）。 */
  listModelTargets(
    query?: ListQuery,
    options?: OperationOptions,
  ): Promise<ListEnvelope<ModelTarget>>;
  listPublicModels(
    query?: ListQuery,
    options?: OperationOptions,
  ): Promise<ListEnvelope<PublicModel>>;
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
    input: { enabled?: boolean; cooldown_until_ms?: number; version?: number },
  ): Promise<AvailabilityPatchResult>;
}
