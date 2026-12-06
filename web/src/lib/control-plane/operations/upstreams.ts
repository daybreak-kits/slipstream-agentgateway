/**
 * 上游渠道领域的 typed operations（W4 票04）。
 *
 * 页面只调用这里的语义方法：URL/query/响应信封不进页面，由 control-plane/http-adapter.ts
 * 实现；页面只通过这里的方法调用。
 * 请求体与响应类型一律来自 web/src/generated/contract.ts 的生成契约；下面这些
 * 导出名是页面沿用的语义别名，不是手写线缆形状。
 */

import type {
  DiscoverModelsOut,
  KeyBatchDeleteResultOut,
  KeyTestItemOut,
  KeyTestResultOut,
  ModelProbeItemOut,
  ModelProbeResultOut,
  ModelTestResultItemOut,
  ModelTestResultsOut,
  ProbeStepOut,
  ProbeSummaryOut,
  UpstreamBatch,
  UpstreamCreate,
  UpstreamImportModels,
  UpstreamKeyBatchDelete,
  UpstreamKeyCreate,
  UpstreamKeyPatch,
  UpstreamKeyTestIn,
  UpstreamModelProbeIn,
  UpstreamOut,
  UpstreamPatch,
  UpstreamProbeIn,
  UpstreamTransformsSavedOut,
} from "@/generated/contract";
import type {
  TransformPreviewResult,
  TransformSampleInput,
  TransformSampleResult,
  UpstreamBatchResult,
  UpstreamImportResult,
  UpstreamKey,
  UpstreamKeyList,
  UpstreamTransforms,
  UpstreamTransformsResponse,
} from "@/types";
import type { FilterCounts, UpstreamFilterCountsQuery } from "./filter-counts";
import type { ListEnvelope, ListQuery, OperationOptions } from "../types";

/** 上游列表/详情行：契约 UpstreamOut（has_api_key、api_style_source 与派生计数都在响应里）。 */
export type UpstreamRow = UpstreamOut;

/** 逐把测试（POST /{id}/keys/test）的单把结果。 */
export type KeyTestItem = KeyTestItemOut;

/** 逐把测试响应：每把密钥一条结果，同步落库到各密钥行。 */
export type KeyTestResult = KeyTestResultOut;

/** 协议探测单步（后端 detect_api_style 的 probe_steps 项）。 */
export type ProbeStep = ProbeStepOut;

/** test-connection / discover-models 响应（DiscoverModelsOut）：历史探测行 + 协议三字段。 */
export type ProbeResultView = DiscoverModelsOut;

/** 上游行里的最近探测摘要（ProbeSummaryOut）：只回摘要，不含步骤与模型清单。 */
export type ProbeSummary = ProbeSummaryOut;

/** 批量删除源密钥响应。 */
export type KeyBatchDeleteResult = KeyBatchDeleteResultOut;

/** 后端 probe 单项（ModelProbeItemOut）：逐模型探测的落库结果。 */
export type ModelProbeItem = ModelProbeItemOut;

/** 模型探测响应（ModelProbeResultOut）：pulled_events 是本次顺带拉到的用量事件数。 */
export type ModelProbeResponse = ModelProbeResultOut;

/** 日志回读的最近一次模型测试结果（GET /api/v1/upstreams/{id}/models/test-results）。 */
export type ModelTestResultItem = ModelTestResultItemOut;

export type ModelTestResultsResponse = ModelTestResultsOut;

/** 上游模型探测的调用选项：后端逐模型 20s，用户平台留余量（25s 是页面口径）。 */
export interface ProbeModelsOptions extends OperationOptions {
  timeoutMs?: number;
}

export interface UpstreamsOperations {
  /** 上游列表（含 key_count/model_count 派生列）：分页/搜索/排序都走 ListQuery。 */
  list(query?: ListQuery, options?: OperationOptions): Promise<ListEnvelope<UpstreamRow>>;
  /** GET /api/v1/upstreams/filter-counts：状态下拉的命中数（其余筛选照常生效）。 */
  filterCounts(
    query?: UpstreamFilterCountsQuery,
    options?: OperationOptions,
  ): Promise<FilterCounts>;
  /** 上游详情（编辑页整页表单）。 */
  get(id: string, options?: OperationOptions): Promise<UpstreamRow>;
  create(input: UpstreamCreate): Promise<UpstreamRow>;
  /** PATCH 语义：只提交出现的字段；name 留空保持原名由后端处理。 */
  update(id: string, input: UpstreamPatch): Promise<UpstreamRow>;
  remove(id: string): Promise<void>;
  /** 批量启用/关闭/删除。 */
  batch(input: UpstreamBatch): Promise<UpstreamBatchResult>;
  /** 拉取模型（discover-models）：按 base_url 探测 /models。 */
  discoverModels(id: string, input: UpstreamProbeIn): Promise<ProbeResultView>;
  importModels(id: string, input: UpstreamImportModels): Promise<UpstreamImportResult>;
  /** 源密钥列表。 */
  listKeys(id: string, options?: OperationOptions): Promise<UpstreamKeyList>;
  createKey(id: string, input: UpstreamKeyCreate): Promise<UpstreamKey>;
  updateKey(id: string, keyId: string, input: UpstreamKeyPatch): Promise<UpstreamKey>;
  /** Replace the secret value in place (add-new-then-delete-old; no key gap). */
  replaceKey(id: string, keyId: string, input: UpstreamKeyCreate): Promise<UpstreamKey>;
  removeKey(id: string, keyId: string): Promise<void>;
  /** 勾选批量删除；逐把成败都在返回里。 */
  batchDeleteKeys(id: string, input: UpstreamKeyBatchDelete): Promise<KeyBatchDeleteResult>;
  /** 逐把测试（同步落库）：不传=全部；key_id=行内单把；keys=选中批量（W8 票04）。 */
  testKeys(id: string, input?: UpstreamKeyTestIn): Promise<KeyTestResult>;
  /** 串行模型探测：一次一批模型 id，页面负责逐模型串行与中止。 */
  probeModels(
    id: string,
    input: UpstreamModelProbeIn,
    options?: ProbeModelsOptions,
  ): Promise<ModelProbeResponse>;
  /** 最近一次模型测试结果（来自基座网关用量日志，刷新后仍在）。 */
  listModelTestResults(id: string, options?: OperationOptions): Promise<ModelTestResultsResponse>;
  /** 请求/响应改写规则。 */
  getTransforms(id: string): Promise<UpstreamTransformsResponse>;
  /** PUT /transforms：返回规范化后的 stored/parsed 文本（上游行本身不在这里改）。 */
  saveTransforms(id: string, value: UpstreamTransforms): Promise<UpstreamTransformsSavedOut>;
  previewTransforms(id: string, value: UpstreamTransforms): Promise<TransformPreviewResult>;
  /** 用粘贴的请求/响应样例回放规则（不访问上游、不落库），返回 before/after 与字段 diff。 */
  sampleTransforms(id: string, input: TransformSampleInput): Promise<TransformSampleResult>;
}
