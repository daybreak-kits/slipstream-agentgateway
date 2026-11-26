/** 后端字段一律 snake_case，前端不做二次改名。 */

import type {
  ConfigRevisionOut,
  MyModelParameters,
  PreferencesIn,
  RepriceSummary,
  TransformSampleIn,
  TransformSamplePhaseIn,
} from "@/generated/contract";

export type { RevisionStatus } from "@/generated/contract";
/** 实测 /api/v1/upstreams：名称由 base_url 生成（ADR-023 #6）；alias 为 t04 展示名 */
export interface Upstream {
  id: string;
  name: string;
  alias: string;
  base_url: string;
  api_style: string;
  transforms: string | null;
  max_buffer_bytes: number;
  enabled: boolean;
  created_at_ms: number;
  /** 服务端统计的密钥行数（含迁移前的内联密钥） */
  key_count?: number;
  /** 服务端统计的本上游模型数 */
  model_count?: number;
  /** 最近一次 test-connection / discover-models 的结果 */
  last_probe?: UpstreamProbe | null;
  /** 票 51：行版本号（写请求必须带回，409 表示别人已经改过） */
  version?: number;
  updated_at_ms?: number;
}

/** GET /api/v1/upstreams/{id}/keys 的一项；明文只在新增时提交，永不回读。
 *  ADR-026：密钥平权无主备，每把密钥在适配层展开为一个独立 AG 上游。 */
export interface UpstreamKey {
  id: string;
  label: string;
  /** 形如 …a1b2，仅尾 4 位 */
  masked: string;
  key_suffix: string;
  created_at_ms: number;
  /** 最近一次逐把测试（POST keys/test 落库）；null = 从未测试 */
  last_test: {
    key_id: string;
    ok: boolean;
    status_code: number;
    latency_ms: number;
    error: string;
  } | null;
  last_test_at_ms: number;
}

export interface UpstreamKeyList {
  items: UpstreamKey[];
  limit: number;
}

export type UpstreamProbeStatus = "ok" | "error" | "timeout";

export interface UpstreamProbe {
  id: string;
  kind: "test" | "discover";
  status: UpstreamProbeStatus;
  /** 0 表示没拿到 HTTP 响应（超时/连接失败） */
  http_status: number;
  latency_ms: number;
  message: string;
  model_count: number;
  /** 历史探测记录可能没有该字段（旧数据/旧版本写库），读取方必须兜底 */
  models?: string[];
  tested_at_ms: number;
}

export interface UpstreamBatchResult {
  changed: string[];
  missing: string[];
  failed: { id: string; code: string; message: string }[];
  action: "enable" | "disable" | "delete";
}

export interface UpstreamImportResult {
  upstream_id: string;
  created: string[];
  skipped: string[];
  errors: { name: string; message: string }[];
}

/** 类型来源：旧系统 channel_models.model_type_source（default/upstream/manual）。 */
export type ModelTypeSource = "default" | "upstream" | "manual";

/** 行级可用性：关闭（人工长期）/ 冷却（到期自愈）/ 正常，没有排期语义。 */
export type ModelAvailabilityState = "normal" | "cooling" | "closed";

export interface ModelAvailability {
  state: ModelAvailabilityState;
  /** 冷却截止的 epoch 毫秒；state=cooling 时必然在将来 */
  cooldown_until_ms?: number;
}

/** 状态图标的渲染态（W7 ticket 10）：normal 不出图标；unknown = 控制台不认识的状态（不装作正常）。 */
export type ModelStatusKind = "normal" | "cooling" | "closed" | "unknown";

/** 旧系统 channel_models.parameters：0 表示未声明，输入/输出类型各至少 1 个。 */
export type ModelParameters = MyModelParameters;

/** PATCH /api/v1/{upstream,public}-models/batch：部分成功逐条报告。 */
export interface ModelBatchResult {
  action: string;
  changed: string[];
  missing: string[];
  failed: { id: string; code: string; message: string }[];
}

export interface UpstreamModel {
  id: string;
  upstream_id: string;
  /** 后端字段名即 name（旧前端叫 model_name） */
  name: string;
  model_type: string;
  enabled: boolean;
  created_at_ms: number;
  /** 实测 GET /api/v1/upstream-models 附带的服务端 join 字段（可缺省） */
  upstream_name?: string;
  /** ticket 10：类型来源（旧系统 default/upstream/manual） */
  model_type_source?: ModelTypeSource;
  /** ticket 10：能力参数块（旧系统 scalar） */
  parameters?: ModelParameters;
  /** ticket 10：行级冷却截止；0 = 无冷却 */
  cooldown_until_ms?: number;
  availability?: ModelAvailability;
  /** 被公开模型成员引用的次数；> 0 时后端拒绝删除 */
  target_count?: number;
  /** ticket 05 成本账与倍率（旧接口未返回时缺省） */
  cost_input_per_1m?: string | null;
  cost_output_per_1m?: string | null;
  /** W2 起缓存价并入模型行（ADR-033）；旧载荷没有这两个键。 */
  cache_read_per_1m?: string | null;
  cache_write_per_1m?: string | null;
  markup?: string;
  /** W4-H：参数块来源（manual=人工录入 / models.dev=最近一次兑入填过空键） */
  params_source?: ModelParamsSource;
  /** W2 票42：价格保存后的自动补算反馈（仅带价格字段的 PATCH 返回） */
  reprice?: RepriceSummary;
  /** 票 51：行版本号（写请求必须带回） */
  version?: number;
  updated_at_ms?: number;
}

/** W4-H：参数块来源徽章。 */
export type ModelParamsSource = "manual" | "models.dev";

// W4-H 的 models.dev 兑入结果与 my/models 行已进生成契约（W4 票04）：删除手写 wire 类型，
// 保留同名 re-export，页面 import 路径不变；字段以 web/src/generated/contract.ts 为准。
export type {
  AdoptModelsDevBatchResult,
  AdoptModelsDevResult,
  ModelsDevSnapshotStatus,
  MyModelOut,
  MyModelParameters,
} from "@/generated/contract";

export interface ModelTarget {
  id: string;
  public_model_id: string;
  /** ticket 10：成员按上游模型 id 关联（旧前端按名称填报） */
  upstream_model_id?: string;
  upstream_model_name: string;
  upstream_name: string;
  /** failover 层级，数值小优先；weighted/conditional 下可空 */
  priority: number | null;
  /** weighted 模式的整数相对权重（1 与 3 = 1:3） */
  weight: number | null;
  /** conditional 模式的条件表达式，如 request.user_id == "u1" */
  when: string | null;
  enabled: boolean;
}

export type RoutingMode = "failover" | "weighted" | "conditional";

export interface PublicModel {
  id: string;
  name: string;
  routing_mode: RoutingMode;
  note: string | null;
  enabled: boolean;
  /** W9：由上游模型自动注册的直接调用名（<上游>/<模型>） */
  auto_generated?: boolean;
  created_at_ms: number;
  /** ticket 10：行级可用性，与上游模型同一套语义 */
  cooldown_until_ms?: number;
  availability?: ModelAvailability;
  target_count?: number;
  /** GET /api/v1/public-models 直接内联成员列表（服务端已按 priority 升序） */
  targets?: ModelTarget[];
  /** 票 51：行版本号（成员变更与公开模型共享同一版本） */
  version?: number;
  updated_at_ms?: number;
}

export interface ApiKey {
  id: string;
  user_id: string;
  /** 掩码展示，如 sk-…G7H8 */
  mask: string;
  key_suffix: string;
  status: "active" | "disabled";
  created_at_ms: number;
  /** ADR-023：连接密钥名称（可改）；旧 mock 行没有该字段 */
  name?: string;
  /** 最近一次使用时间；缺省/null = 从未使用 */
  last_used_at_ms?: number | null;
  /** 票 51：行版本号（改名/启停必须带回） */
  version?: number;
  updated_at_ms?: number;
}

export type CooldownRecurrence = "once" | "daily" | "weekly" | "monthly";

/** ADR-004 availability rule: rules table is the only authoritative measure. */
export interface AvailabilityRule {
  id: string;
  kind: "ban" | "cooldown";
  /** model_target | upstream | upstream_model | public_model */
  scope: string;
  scope_id: string;
  recurrence: CooldownRecurrence;
  /** 仅 recurrence=once 的冷却有具体截止；周期规则用 schedule_json 描述窗口 */
  expires_at_ms: number | null;
  schedule_json: string | null;
  note: string;
  created_at_ms: number;
  /** 票 51：行版本号（规则写请求必须带回） */
  version?: number;
  updated_at_ms?: number;
}

export type PriceItem = "input" | "output" | "cache_read" | "cache_write" | "request";

/** 上游价目（成本账，ADR-030 挂 upstream_model_id）：每 1M tokens 的整数微单位 */
export interface UpstreamPrice {
  id: string;
  upstream_model_id: string;
  item: PriceItem;
  unit_price_micro: number;
  currency: string;
  effective_from_ms: number;
  version: number;
}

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

/** 请求明细：成本与花费两列并存，null = 待补价（未定价不写 0） */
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

export interface AuditLog {
  id: string;
  actor: string;
  action: string;
  target: string;
  created_at: string;
  detail: string;
}

export interface AuditLogList {
  items: AuditLog[];
  total: number;
  /** 总数封顶（W3 票52）：为真表示「不少于 total」。 */
  total_capped: boolean;
  /** 下一页起点；没有下一页为 null。 */
  next_offset: number | null;
}

export type TransformSection =
  "request_headers" | "request_body" | "response_headers" | "response_body";
/** 契约 v2：头与体共用同一套动作词表 */
export type TransformOp =
  | "create"
  | "update"
  | "delete"
  | "copy"
  | "prepend"
  | "append"
  | "regex_replace"
  | "to_upper"
  | "to_lower";
export type ConditionMode = "full" | "regex" | "gt" | "gte" | "lt" | "lte";

export interface RewriteCondition {
  field: string;
  mode: ConditionMode;
  value: string;
}

export interface TransformRule {
  op: TransformOp;
  /** 头规则的目标头名（大小写不敏感）；体规则的目标路径 a.b.0.c */
  name?: string;
  /** 体规则的目标路径（copy 用 target_path，不用该字段） */
  path?: string;
  /** 目标值（regex_replace 不使用该字段） */
  value?: string;
  /** regex_replace 的正则源串（编译为 regexReplaceAll(ref, regex, replacement)） */
  regex?: string;
  /** regex_replace 的替换文本；空串表示删除匹配 */
  replacement?: string;
  /** 头 copy 的源头名（wire 字段 source_name） */
  source_name?: string;
  /** 头 copy 的目标头名（可省略；省略时用 name） */
  target_name?: string;
  /** 体 copy 的源路径（wire 字段 source_path） */
  source_path?: string;
  /** 体 copy 的目标路径（wire 字段 target_path） */
  target_path?: string;
  conditions: RewriteCondition[];
}

export interface UpstreamTransforms {
  request_headers: TransformRule[];
  request_body: TransformRule[];
  response_headers: TransformRule[];
  response_body: TransformRule[];
}

/** GET /api/v1/upstreams/{id}/transforms 的响应：未配置时 transforms=null */
export interface UpstreamTransformsResponse {
  upstream_id: string;
  transforms: UpstreamTransforms | null;
}

/** POST .../transforms/preview：body 是 4 段完整规则，返回编译后的 transformations 与提示 */
export interface TransformPreviewResult {
  upstream_id: string;
  before: unknown;
  after: unknown;
  skipped: string[];
  notes: string[];
}

/** 样例测试的一段（请求或响应）：粘贴的头与 JSON 体。 */
export type TransformSamplePhase = TransformSamplePhaseIn;

/** POST .../transforms/sample 的输入：规则文档 + 请求/响应样例；不访问上游、不落库。 */
export type TransformSampleInput = TransformSampleIn;

/** 一条字段级 before/after 差异；头值恒为字符串，体值保留 JSON 类型。 */
export interface TransformFieldDiff {
  segment: TransformSection;
  kind: "header" | "body";
  path: string;
  op: TransformOp;
  before: unknown;
  after: unknown;
}

/** 样例测试的前/后快照（未改动的段保持原样；响应里两段的头与体必然齐全）。 */
export interface TransformSampleSnapshot {
  request: Required<TransformSamplePhase>;
  response: Required<TransformSamplePhase>;
}

/** POST .../transforms/sample 的结果：样例前后快照与字段 diff。 */
export interface TransformSampleResult {
  upstream_id: string;
  before: TransformSampleSnapshot;
  after: TransformSampleSnapshot;
  diff: TransformFieldDiff[];
}

export interface SettingItem {
  key: string;
  value: string;
  label: string;
  updated_at: string;
}

export interface AdminAccount {
  id: string;
  username: string;
  role: "admin" | "customer" | "reseller";
  enabled: boolean;
  created_at: string;
  last_login_at: string | null;
}

export interface ConnectionInfo {
  base_url: string;
  configured: boolean;
  default_port: number;
  updated_at: string;
  editable: boolean;
}

/** 用户设置·主题与通知偏好（GET/PUT /api/v1/auth/preferences）。
 *  生成契约的 PreferencesIn 是 PUT 入参（字段可省略）；界面读的是后端合并默认值后的响应，
 *  所以从它派生出必填视图，主题仍是界面词表里的三档。 */
export type UserPreferences = Required<PreferencesIn> & {
  theme: "light" | "dark" | "system";
};

/** GET /api/v1/users 与 /api/v1/users/tree 的行（ADR-019 统一用户表：与后端 snake_case 一致）。 */
export interface UserTreeNode {
  id: string;
  name: string;
  /** 登录名：唯一且不可修改（ADR-019），PATCH 传 username 会被后端 422 拒绝 */
  username: string;
  balance_micro: number;
  role: string;
  parent_user_id: string | null;
  status: string;
  depth: number;
  direct_children: number;
  subtree_size: number;
  created_at_ms: number;
  updated_at_ms: number;
  /** 票 51：行版本号（用户编辑/启停必须带回） */
  version?: number;
  /** 票 53 后端补口：该用户当前连接密钥数（UserOut 直接下发）。 */
  key_count?: number;
}

/** GET /api/v1/users/tree：按作用域过滤后的扁平树 + 可见森林根。 */
export interface UserTreeResponse {
  root_id: string | null;
  root_ids: string[];
  total: number;
  nodes: UserTreeNode[];
}

/** 公开模型价格是派生值：成员有效单价（成本 × 倍率）的加权平均，只读不落库 */
export interface PublicModelPrice {
  public_model_id: string;
  name: string;
  routing_mode: RoutingMode;
  currency: string;
  price_input_per_1m: string | null;
  price_output_per_1m: string | null;
  priced_members: number;
  total_members: number;
  /** weighted 用成员权重，failover/conditional 等权 */
  weight_basis: "weight" | "equal";
  available: boolean;
  /** weights_zero | no_priced_members | 空字符串 */
  reason: string;
  read_only: boolean;
}

/** 请求级金额账本：成本/花费/毛利；无 billing:cost 时后端直接不返回 cost/margin 键 */
/** ── 用户层级账单（ticket 17）：GET /api/v1/bills/my-spend ── */

/** 金额四件套；无 billing:cost 时 cost/margin 键在后端就被裁掉（不是 null）。 */
export interface BillMoney {
  currency: string;
  charge_micro: number | null;
  cost_micro?: number | null;
  margin_micro?: number | null;
  by_currency: Record<string, { charge_micro: number; cost_micro?: number }>;
  fx_missing: string[];
}

export interface SpendCounters {
  requests: number;
  input_tokens: number;
  output_tokens: number;
  unpriced: number;
}

export interface SpendSummary extends SpendCounters, BillMoney {}

/** 时间序列桶：bucket=hour|day；label 由后端按账本时区生成。 */
export interface SpendPoint extends SpendSummary {
  start_ms: number;
  label: string;
}

/** by_user / by_model 的一行；name 已由后端 join，查不到时回落到 id。 */
export interface SpendDimension extends SpendSummary {
  id: string;
  name: string;
}

export interface MySpendResponse {
  range: string;
  bucket: "hour" | "day";
  timezone: string;
  from_ms: number;
  to_ms: number;
  scope: "self" | "subtree";
  /** scope=subtree 且调用者不受层级限制时为 true，此时 user=null */
  all_users: boolean;
  user: { id: string; name: string; role: string } | null;
  summary: SpendSummary;
  series: SpendPoint[];
  by_user: SpendDimension[];
  by_model: SpendDimension[];
}
