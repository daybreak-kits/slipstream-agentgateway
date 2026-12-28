/** 后端字段一律 snake_case，前端不做二次改名。
 *
 * 本文件只保留「界面自己的词表」与派生视图：所有线缆形状一律来自
 * @/generated/contract（api/scripts/gen_ts.py 从后端 response_model 生成）。
 * 加字段先改后端模型、重生成契约，再删这里的别名；不要在这里手写字段列表。
 */

import type {
  ApiKeyOut,
  AuditLogOut,
  AvailabilityOut,
  AvailabilityRuleOut,
  ConfigRevisionOut,
  ConnectionOut,
  ImportModelsResultOut,
  ListEnvelope,
  ModelBatchResultOut,
  ModelTargetOut,
  MyModelParameters,
  ParamExpressionOut,
  MySpendOut,
  PublicModelPatchOut,
  PublicModelPriceOut,
  RewriteConditionOut,
  TransformPreviewOut,
  TransformRuleOut,
  TransformSampleIn,
  TransformSamplePhaseIn,
  TransformSampleResultOut,
  UpstreamBatchResultOut,
  UpstreamKeyListOut,
  UpstreamKeyOut,
  UpstreamModelPatchOut,
  UpstreamOut,
  UpstreamTransformsOut,
  UpstreamTransformsResponseOut,
  UserOut,
  UserPreferencesOut,
  UserTreeOut,
} from "@/generated/contract";

// 既有页面按老名字 import，这里保留同名 re-export（字段以契约文件为准）。
export type {
  AdoptModelsDevBatchResult,
  AdoptModelsDevResult,
  ModelsDevDraftOut,
  ModelsDevSnapshotStatus,
  MyModelOut,
  MyModelParameters,
  RevisionStatus,
} from "@/generated/contract";

/** 上游行（列表与详情同形状）。 */
export type Upstream = UpstreamOut;
/** 源密钥行；last_test 是最近一次逐把测试的摘要。 */
export type UpstreamKey = UpstreamKeyOut;
export type UpstreamKeyList = UpstreamKeyListOut;
export type UpstreamBatchResult = UpstreamBatchResultOut;
export type UpstreamImportResult = ImportModelsResultOut;

/** 模型能力来源：后端是字符串列，界面按这三档分支。 */
export type ModelTypeSource = "default" | "upstream" | "manual";
/** 模型可用性（冷却窗口由可用性规则算出，不落库）。 */
export type ModelAvailability = AvailabilityOut;
/** 列表徽标的四态：未知用于「后端未给 availability」的旧行。 */
export type ModelStatusKind = "normal" | "cooling" | "closed" | "unknown";
export type ModelParameters = MyModelParameters;
export type ModelBatchResult = ModelBatchResultOut;
/** PATCH 比 GET 多 window_skip/reprice，取并集让两种响应都能赋值给同一个界面类型。 */
export type UpstreamModel = UpstreamModelPatchOut;
/** 参数来源：manual=models.dev 之外的人手录入。 */
export type ModelParamsSource = "manual" | "models.dev";
export type ModelTarget = ModelTargetOut;
export type RoutingMode = "failover" | "weighted" | "conditional";
/** PATCH 比 GET 多 window_skip，取并集同 UpstreamModel。 */
export type PublicModel = PublicModelPatchOut;
export type ApiKey = ApiKeyOut;

/** 冷却规则的重现方式；once 用 expires_at_ms，其余用 schedule_json。 */
export type CooldownRecurrence = "once" | "daily" | "weekly" | "monthly";
export type AvailabilityRule = AvailabilityRuleOut;

export type ConfigRevision = ConfigRevisionOut;
export type AuditLog = AuditLogOut;
/** 审计列表是分页信封（items/total/total_capped/next_offset）。 */
export type AuditLogList = ListEnvelope<AuditLogOut>;

/** 改写规则的 4 个作用段；键名与网关配置一致（request_params 与两个直通键都不是段，见下）。 */
export type TransformSection = Exclude<
  keyof UpstreamTransformsOut,
  "request_params" | "request_body_raw" | "response_body_raw"
>;
/** 契约 v2：头与体共用同一套动作词表（由后端 TransformOp 生成）。 */
export type TransformOp = TransformRuleOut["op"];
export type ConditionMode = RewriteConditionOut["mode"];
export type RewriteCondition = RewriteConditionOut;
/** 编辑态规则：界面只填当前动作要用的字段，conditions 恒填满（后端行里其余字段为 null）。 */
export type TransformRule = Partial<TransformRuleOut> &
  Pick<TransformRuleOut, "op"> & { conditions: RewriteCondition[] };
/** 4 段规则齐备的编辑态文档（每段是编辑态规则，未配置的段由空数组表示）。
 * 线缆形状是 TransformRuleOut[]（字段齐、可空者显式为 null），界面编辑态用的是
 * TransformRule（只填当前动作要用的字段），保存/预览由后端 parse_transforms 收口。 */
export type UpstreamTransforms = Record<TransformSection, TransformRule[]> & {
  /** 参数表达式（票 126）：本渠道每条模型条目自己的顶层字段 CEL，下发为
   * llm.models[].transformation；空/缺省表示不下发。不是改写段，不参与条件与顺序规则。 */
  request_params?: ParamExpression[];
  /** 原始改写直通（票 211，ADR-067）：整段请求体 / 响应体变换表达式，顶层独立键。
   * 不是改写段；与同段结构化行二选一（同时非空时前端与后端都拒绝）。空/缺省表示未配置。 */
  request_body_raw?: string;
  response_body_raw?: string;
};
/** 参数表达式的一行：field 是顶层请求字段（temperature、max_tokens、model），
 * expression 是按请求求值的 CEL；改别的层级请用条件改写行。 */
export type ParamExpression = ParamExpressionOut;
/** GET /api/v1/upstreams/{id}/transforms 的响应：未配置时 transforms=null */
export type UpstreamTransformsResponse = UpstreamTransformsResponseOut;
export type TransformPreviewResult = TransformPreviewOut;
/** 样例测试的一段（请求或响应）：粘贴的头与 JSON 体。 */
export type TransformSamplePhase = TransformSamplePhaseIn;
/** POST .../transforms/sample 的输入：规则文档 + 请求/响应样例；不访问上游、不落库。 */
export type TransformSampleInput = TransformSampleIn;
export type TransformSampleResult = TransformSampleResultOut;

export type ConnectionInfo = ConnectionOut;

/** 用户设置·主题（PUT /api/v1/auth/preferences 及其响应）。 */
export type UserPreferences = UserPreferencesOut;

/** 用户表行（ADR-019）：GET /api/v1/users、/users/tree 的 nodes 同一形状。 */
export type UserTreeNode = UserOut;
export type UserTreeResponse = UserTreeOut;

/** 公开模型价格是派生值：成员有效单价（成本 × 倍率）的加权平均，只读不落库 */
export type PublicModelPrice = PublicModelPriceOut;

export type MySpendResponse = MySpendOut;
