/** 后端字段一律 snake_case，前端不做二次改名。
 *
 * 本文件只保留「界面自己的词表」与派生视图：所有线缆形状一律来自
 * @/generated/contract（ops/contract/gen_ts.py 从后端 response_model 生成）。
 * 加字段先改后端模型、重生成契约，再删这里的别名；不要在这里手写字段列表。
 */

import type {
  ApiKeyOut,
  AuditLogOut,
  AvailabilityOut,
  AvailabilityRuleOut,
  ConfigRevisionOut,
  ConnectionOut,
  DiscoverModelsOut,
  ImportModelsResultOut,
  ListEnvelope_AuditLogOut_,
  ModelBatchResultOut,
  ModelTargetOut,
  MyModelParameters,
  MySpendOut,
  PublicModelPatchOut,
  PublicModelPriceOut,
  RewriteConditionOut,
  SettingItemOut,
  SpendDimensionOut,
  SpendPointOut,
  SpendSummaryOut,
  TransformFieldDiffOut,
  TransformPreviewOut,
  TransformRuleOut,
  TransformSampleIn,
  TransformSamplePhaseIn,
  TransformSampleResultOut,
  TransformSampleSnapshotOut,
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
/** 探测/发现模型结果（POST .../discover-models）；列表摘要用 Upstream["last_probe"]。 */
export type UpstreamProbe = DiscoverModelsOut;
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

/** 价目页的价目主题（C 端价目：input/output/cache_read/cache_write/request）。 */
export type PriceItem = "input" | "output" | "cache_read" | "cache_write" | "request";

/** 下游价目（营收账）：markup 用万分数避免浮点（12000 = 1.2 倍）；fixed 单价同上游单位 */
export interface ChargePrice {
  id: string;
  public_model: string;
  item: PriceItem;
  mode: "markup" | "fixed";
  value: number;
  currency: string;
  effective_from: string;
  version: number;
}

/** 成本流水（运营侧）：/api/v1/cost/entries */
export interface CostEntry {
  id: string;
  gateway_event_id: string;
  upstream_model_id: string;
  input_tokens: number;
  output_tokens: number;
  amount_micro: number;
  currency: string;
  price_version_id: string | null;
  status: "ok" | "unpriced" | "free";
}

/** 花费流水（用户侧）：/api/v1/charge/entries */
export interface ChargeEntry {
  id: string;
  gateway_event_id: string;
  user_id: string;
  public_model_id: string;
  input_tokens: number;
  output_tokens: number;
  amount_micro: number;
  currency: string;
  price_version_id: string | null;
  status: "ok" | "unpriced" | "free";
  /** ticket 17：同一事件的成本，用于「花费 + 成本」合并列；无 billing:cost 时后端不返回该键 */
  cost_micro?: number | null;
}

/** 待补价：/api/v1/unpriced → {cost, charge} */
export interface UnpricedList {
  cost: CostEntry[];
  charge: ChargeEntry[];
}

export type ConfigRevision = ConfigRevisionOut;
export type AuditLog = AuditLogOut;
/** 审计列表是分页信封（items/total/total_capped/next_offset）。 */
export type AuditLogList = ListEnvelope_AuditLogOut_;

/** 改写规则的 4 个作用段；键名与网关配置一致。 */
export type TransformSection = keyof UpstreamTransformsOut;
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
export type UpstreamTransforms = Record<TransformSection, TransformRule[]>;
/** GET /api/v1/upstreams/{id}/transforms 的响应：未配置时 transforms=null */
export type UpstreamTransformsResponse = UpstreamTransformsResponseOut;
export type TransformPreviewResult = TransformPreviewOut;
/** 样例测试的一段（请求或响应）：粘贴的头与 JSON 体。 */
export type TransformSamplePhase = TransformSamplePhaseIn;
/** POST .../transforms/sample 的输入：规则文档 + 请求/响应样例；不访问上游、不落库。 */
export type TransformSampleInput = TransformSampleIn;
export type TransformFieldDiff = TransformFieldDiffOut;
export type TransformSampleSnapshot = TransformSampleSnapshotOut;
export type TransformSampleResult = TransformSampleResultOut;

export type SettingItem = SettingItemOut;
/** 运营设置页的旧账号视图（mock 域仍在用，走批次 4 清除）。 */
export interface AdminAccount {
  id: string;
  username: string;
  role: "admin" | "customer" | "reseller";
  enabled: boolean;
  created_at: string;
  last_login_at: string | null;
}

export type ConnectionInfo = ConnectionOut;

/** 用户设置·主题（PUT /api/v1/auth/preferences 及其响应）。 */
export type UserPreferences = UserPreferencesOut;

/** 用户表行（ADR-019）：GET /api/v1/users、/users/tree 的 nodes 同一形状。 */
export type UserTreeNode = UserOut;
export type UserTreeResponse = UserTreeOut;

/** 公开模型价格是派生值：成员有效单价（成本 × 倍率）的加权平均，只读不落库 */
export type PublicModelPrice = PublicModelPriceOut;

/** 金额四件套；无 billing:cost 时 cost/margin 键在后端就被裁掉（不是 null）。 */
export type BillMoney = Pick<
  SpendSummaryOut,
  "currency" | "charge_micro" | "cost_micro" | "margin_micro" | "by_currency" | "fx_missing"
>;
export type SpendCounters = Pick<
  SpendSummaryOut,
  "requests" | "input_tokens" | "output_tokens" | "unpriced"
>;
export type SpendSummary = SpendSummaryOut;
/** 时间序列桶：bucket=hour|day；label 由后端按账本时区生成。 */
export type SpendPoint = SpendPointOut;
/** by_user / by_model 的一行；name 已由后端 join，查不到时回落到 id。 */
export type SpendDimension = SpendDimensionOut;
export type MySpendResponse = MySpendOut;
