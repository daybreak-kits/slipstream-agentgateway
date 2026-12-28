import type {
  CapabilityOut,
  CorsConfig as ContractCorsConfig,
  GuardIn,
  GuardrailConfig as GuardrailConfigRequest,
  GuardrailConfigOut,
  GuardrailItemOut,
  GuardrailsOut,
  HealthConfig as ContractHealthConfig,
  McpConfig,
  McpServerOut,
  McpServersOut,
  PolicyBundleIn,
  PolicyBundleOut,
  PoliciesOut,
  PolicyConfig as PolicyConfigRequest,
  PolicyConfigOut,
  PolicyCountsOut,
  PromptInjectionConfig as ContractPromptInjectionConfig,
  PromptInjectionItemConfig as ContractPromptInjectionItemConfig,
  RegexRuleIn,
  ValidationResultOut,
} from "@/generated/contract";

import type { OperationOptions } from "../types";

/** 网关策略/护栏/MCP 三文档的响应形状（ticket 11 编辑链）。 */

/** 文档级能力探测：supported/verified/since_version/note 由后端契约固定。 */
export type CapabilityInfo = CapabilityOut;

/** CORS 配置：响应里透出请求侧同一份配置，字段全部可选（后端按默认值补齐）。 */
export type CorsConfig = ContractCorsConfig;

/** 策略响应里的可编辑文档：顶层七个配置组必填，组内字段沿用请求侧的宽松形状。 */
export type PolicyConfig = PolicyConfigOut;

/** ADR-024 per-model health marks + eviction (llm.models[].health). */
export type HealthConfig = ContractHealthConfig;

/** 策略引用的主数据计数（后端可能多回几个只读字段）。 */
export type PolicyCounts = PolicyCountsOut;

export type PoliciesResponse = PoliciesOut;

/** 用户自定义提示词注入（ADR-106）：配置只存 {items:[...]}，无固定档位与预设。 */
export type PromptInjectionConfig = ContractPromptInjectionConfig;
export type PromptInjectionItemConfig = ContractPromptInjectionItemConfig;

/** 正则规则：pattern 与 builtin 二选一，响应原样回显请求。 */
export type RegexRuleConfig = RegexRuleIn;

/** 单条护栏：kind/action/rules 等字段在请求侧均可省略，响应沿用同一形状。 */
export type GuardConfig = GuardIn;

/** 护栏文档响应：streaming + request/response 两个护栏列表必填。 */
export type GuardrailConfig = GuardrailConfigOut;

export type GuardrailMatrixItem = GuardrailItemOut;

export type GuardrailsResponse = GuardrailsOut;

/** MCP server 响应行：七项目标字段后端总会序列化。 */
export type McpServerConfig = McpServerOut;

export type McpServersResponse = McpServersOut;

/** 一次整批保存的请求（只带脏分区，各自 version）与权威结果。 */
export type PolicyBundleRequest = PolicyBundleIn;
export type PolicyBundleResponse = PolicyBundleOut;

/** 试运行校验结果：ok=false 时 errors 逐条展示。 */
export type ValidateResult = ValidationResultOut;

/**
 * 网关策略三文档操作（ADR-023 第 3 条）：读文档、整批保存、基座网关试运行校验。
 * 页面保存只走 savePolicyBundle（G1 方案 A：一次事务、一次下发、一次版本留档）；
 * 成功响应已带 applied（服务端已自动下发并归档修订），调用方不再另调 config.apply。
 * 单分区 PUT 仅保留在后端供 API 调用方使用，不再是前端保存主路径。
 * 重置（DELETE）只在后端保留：MCP 没有重置接口，三个页签统一不给「恢复默认」（票 159）。
 * 手动 POST /api/v1/config/apply 归 config 域，仅用于失败后重试/运维显式重新下发，
 * 不是策略保存的下一步。
 */
export interface GovernanceOperations {
  policies(options?: OperationOptions): Promise<PoliciesResponse>;
  guardrails(options?: OperationOptions): Promise<GuardrailsResponse>;
  mcpServers(options?: OperationOptions): Promise<McpServersResponse>;
  savePolicyBundle(request: PolicyBundleRequest): Promise<PolicyBundleResponse>;
  validatePolicies(config: PolicyConfigRequest): Promise<ValidateResult>;
  validateGuardrails(config: GuardrailConfigRequest): Promise<ValidateResult>;
  validateMcp(config: McpConfig): Promise<ValidateResult>;
}
