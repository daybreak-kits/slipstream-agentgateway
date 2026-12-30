import { isConditionMode, isTransformOp } from "./transforms/document";

/**
 * 网关流量策略/护栏两文档的页面级门面：类型与读写归 control-plane 的 governance 域（W4 票04），
 * 这里保留既有导出名，另提供 JSON/行列表编辑原语。保存即生效（票 56）由 control-plane 的
 * 保存接口负责，前端不再组合 apply。
 */
export type {
  CapabilityInfo,
  CorsConfig,
  GuardConfig,
  GuardrailConfig,
  GuardrailMatrixItem,
  GuardrailsResponse,
  HealthConfig,
  PoliciesResponse,
  PolicyConfig,
  PolicyCounts,
  PromptInjectionConfig,
  PromptInjectionItemConfig,
  RegexRuleConfig,
} from "./control-plane/operations/governance";
export type { ApplyRevision } from "./control-plane/operations/config";

/** Parse the advanced JSON editor text; throws a human-readable error on failure. */
export function parseJsonDocument<T>(text: string): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error("JSON 语法错误：" + (error as Error).message);
  }
  if (parsed === null || typeof parsed !== "object") {
    throw new Error("JSON 顶层必须是对象");
  }
  return parsed as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isNumberOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function shapeProblem(path: string, problem: string): string {
  return "结构校验失败：" + path + " " + problem + "。请按后端文档结构修正后再应用；当前草稿未被修改。";
}

const GLOBAL_RULE_SECTIONS = ["request_headers", "request_body", "response_headers", "response_body"] as const;
const RULE_TEXT_FIELDS = [
  "name",
  "path",
  "value",
  "source_name",
  "target_name",
  "source_path",
  "target_path",
  "regex",
  "replacement",
] as const;
const RULE_CONDITION_FIELDS = ["field", "mode", "value"] as const;
const RULE_PARAM_FIELDS = ["field", "expression"] as const;

function isNullableText(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "string";
}

/**
 * 全局改写的递归结构校验：必须覆盖 GlobalRulesField/documentFromRules 与后续编辑器实际读取的每一层。
 * 服务端 wire 的规则文本字段可能是 null（nullable），空段/缺省/空对象/空数组是合法的；
 * 但段必须是数组、行/条件/参数行必须是普通对象且类型正确，否则在写入草稿前拒绝。
 */
export function globalRulesShapeProblem(value: unknown): string | null {
  if (!isRecord(value)) return shapeProblem("transformations.global_rules", "必须是对象或 null");
  const base = "transformations.global_rules";
  for (const section of GLOBAL_RULE_SECTIONS) {
    const rawRules = value[section];
    if (rawRules === undefined) continue;
    if (!Array.isArray(rawRules)) return shapeProblem(base + "." + section, "必须是规则数组或省略");
    for (let index = 0; index < rawRules.length; index += 1) {
      const rulePath = base + "." + section + "[" + String(index) + "]";
      const rule = rawRules[index];
      if (!isRecord(rule)) return shapeProblem(rulePath, "必须是规则对象，不能是 null、数组或其他类型");
      if (rule.op !== undefined && (typeof rule.op !== "string" || !isTransformOp(rule.op))) {
        return shapeProblem(rulePath + ".op", "必须是受支持的改写动作字符串（可省略）");
      }
      for (const field of RULE_TEXT_FIELDS) {
        if (!isNullableText(rule[field])) return shapeProblem(rulePath + "." + field, "必须是字符串、null 或省略");
      }
      if (rule.conditions !== undefined) {
        if (!Array.isArray(rule.conditions)) return shapeProblem(rulePath + ".conditions", "必须是条件数组或省略");
        for (let conditionIndex = 0; conditionIndex < rule.conditions.length; conditionIndex += 1) {
          const conditionPath = rulePath + ".conditions[" + String(conditionIndex) + "]";
          const condition = rule.conditions[conditionIndex];
          if (!isRecord(condition)) return shapeProblem(conditionPath, "必须是条件对象，不能是 null、数组或其他类型");
          for (const field of RULE_CONDITION_FIELDS) {
            const fieldValue = condition[field];
            if (fieldValue === undefined) continue;
            if (typeof fieldValue !== "string") return shapeProblem(conditionPath + "." + field, "必须是字符串或省略");
            if (field === "mode" && !isConditionMode(fieldValue)) {
              return shapeProblem(conditionPath + ".mode", "不是受支持的条件比较模式");
            }
          }
        }
      }
    }
  }
  if (value.request_params !== undefined) {
    if (!Array.isArray(value.request_params)) {
      return shapeProblem(base + ".request_params", "必须是参数表达式数组或省略");
    }
    for (let index = 0; index < value.request_params.length; index += 1) {
      const rowPath = base + ".request_params[" + String(index) + "]";
      const row = value.request_params[index];
      if (!isRecord(row)) return shapeProblem(rowPath, "必须是参数表达式对象，不能是 null、数组或其他类型");
      for (const field of RULE_PARAM_FIELDS) {
        if (row[field] !== undefined && typeof row[field] !== "string") {
          return shapeProblem(rowPath + "." + field, "必须是字符串或省略");
        }
      }
    }
  }
  for (const key of ["request_body_raw", "response_body_raw"] as const) {
    const raw = value[key];
    if (raw !== undefined && raw !== null && typeof raw !== "string") {
      return shapeProblem(base + "." + key, "必须是字符串或省略");
    }
  }
  return null;
}

/** 原始 JSON 应用前的结构校验：只放行页面可安全渲染/提交的 PolicyConfig 形状。 */
export function policyConfigShapeProblem(value: unknown): string | null {
  if (!isRecord(value)) return shapeProblem("顶层", "必须是对象");
  const cors = value.cors;
  if (!isRecord(cors)) return shapeProblem("cors", "必须是对象");
  if (typeof cors.enabled !== "boolean") return shapeProblem("cors.enabled", "必须是布尔值");
  if (!isStringArray(cors.allow_origins)) return shapeProblem("cors.allow_origins", "必须是字符串数组");
  if (typeof cors.allow_credentials !== "boolean") return shapeProblem("cors.allow_credentials", "必须是布尔值");
  if (!isStringArray(cors.expose_headers)) return shapeProblem("cors.expose_headers", "必须是字符串数组");
  if (!isStringArray(cors.allow_methods)) return shapeProblem("cors.allow_methods", "必须是字符串数组");
  if (!isStringArray(cors.allow_headers)) return shapeProblem("cors.allow_headers", "必须是字符串数组");
  if (!isNumberOrNull(cors.max_age)) return shapeProblem("cors.max_age", "必须是数字或 null");
  const apiKey = value.api_key;
  if (!isRecord(apiKey) || typeof apiKey.enabled !== "boolean" || typeof apiKey.mode !== "string") {
    return shapeProblem("api_key", "必须包含布尔 enabled 与字符串 mode");
  }
  const rate = value.local_rate_limit;
  if (!isRecord(rate) || !isNumberOrNull(rate.requests_per_minute) || !isNumberOrNull(rate.tokens_per_minute)) {
    return shapeProblem("local_rate_limit", "必须包含数字或 null 的 requests_per_minute / tokens_per_minute");
  }
  const timeout = value.timeout;
  if (
    !isRecord(timeout) ||
    typeof timeout.request_timeout !== "string" ||
    typeof timeout.backend_request_timeout !== "string" ||
    typeof timeout.response_idle_timeout !== "string"
  ) {
    return shapeProblem("timeout", "必须包含三个字符串超时字段");
  }
  const transforms = value.transformations;
  if (
    !isRecord(transforms) ||
    !isStringArray(transforms.default_response_header_deletes) ||
    !isStringArray(transforms.protected_request_headers) ||
    !(transforms.global_rules === null || isRecord(transforms.global_rules))
  ) {
    return shapeProblem("transformations", "必须包含字符串数组默认项且 global_rules 为对象或 null");
  }
  if (transforms.global_rules !== null) {
    const nestedProblem = globalRulesShapeProblem(transforms.global_rules);
    if (nestedProblem !== null) return nestedProblem;
  }
  if (value.retry !== null) {
    const retry = value.retry;
    if (
      !isRecord(retry) ||
      typeof retry.attempts !== "number" ||
      typeof retry.backoff !== "string" ||
      !isStringArray(retry.codes) ||
      typeof retry.precondition !== "string" ||
      typeof retry.condition !== "string"
    ) {
      return shapeProblem("retry", "必须为 null 或包含 attempts/backoff/codes/precondition/condition 的对象");
    }
  }
  if (value.health !== null) {
    const health = value.health;
    if (
      !isRecord(health) ||
      typeof health.unhealthy_expression !== "string" ||
      typeof health.consecutive_failures !== "number" ||
      typeof health.duration !== "string" ||
      typeof health.restore_health !== "number"
    ) {
      return shapeProblem("health", "必须为 null 或包含完整健康表达式/失败次数/时长/恢复阈值");
    }
  }
  const prompt = value.prompt_injection;
  if (!isRecord(prompt) || !Array.isArray(prompt.items)) {
    return shapeProblem("prompt_injection.items", "必须是数组");
  }
  for (let index = 0; index < prompt.items.length; index += 1) {
    const item = prompt.items[index];
    if (
      !isRecord(item) ||
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.role !== "string" ||
      typeof item.text !== "string" ||
      typeof item.enabled !== "boolean"
    ) {
      return shapeProblem("prompt_injection.items[" + String(index) + "]", "必须包含字符串 id/name/role/text 与布尔 enabled");
    }
  }
  return null;
}

/** 原始 JSON 应用前的结构校验：只放行 GuardrailConfig 形状，防缺字段渲染崩溃。 */
export function guardrailConfigShapeProblem(value: unknown): string | null {
  if (!isRecord(value)) return shapeProblem("顶层", "必须是对象");
  if (typeof value.streaming !== "string") return shapeProblem("streaming", "必须是字符串");
  for (const phase of ["request", "response"] as const) {
    const list = value[phase];
    if (!Array.isArray(list)) return shapeProblem(phase, "必须是数组");
    for (let index = 0; index < list.length; index += 1) {
      const guard = list[index];
      const path = phase + "[" + String(index) + "]";
      if (!isRecord(guard)) return shapeProblem(path, "必须是对象");
      if (guard.kind !== "regex" && guard.kind !== "webhook") {
        return shapeProblem(path + ".kind", "只能是 regex 或 webhook");
      }
      if (typeof guard.action !== "string") return shapeProblem(path + ".action", "必须是字符串");
      if (guard.rejection_status !== undefined && typeof guard.rejection_status !== "number") {
        return shapeProblem(path + ".rejection_status", "必须是数字");
      }
      if (guard.rejection_body !== undefined && typeof guard.rejection_body !== "string") {
        return shapeProblem(path + ".rejection_body", "必须是字符串");
      }
      if (guard.webhook_target !== undefined && typeof guard.webhook_target !== "string") {
        return shapeProblem(path + ".webhook_target", "必须是字符串");
      }
      if (guard.failure_mode !== undefined && typeof guard.failure_mode !== "string") {
        return shapeProblem(path + ".failure_mode", "必须是字符串");
      }
      if (guard.scope !== undefined && !isStringArray(guard.scope)) {
        return shapeProblem(path + ".scope", "必须是字符串数组");
      }
      if (guard.rules !== undefined) {
        if (!Array.isArray(guard.rules)) return shapeProblem(path + ".rules", "必须是数组");
        for (let ruleIndex = 0; ruleIndex < guard.rules.length; ruleIndex += 1) {
          const rule = guard.rules[ruleIndex];
          if (
            !isRecord(rule) ||
            (rule.pattern !== undefined && typeof rule.pattern !== "string") ||
            (rule.builtin !== undefined && typeof rule.builtin !== "string")
          ) {
            return shapeProblem(path + ".rules[" + String(ruleIndex) + "]", "必须包含字符串 pattern/builtin");
          }
        }
      }
    }
  }
  return null;
}

export function linesToList(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function listToLines(items: readonly string[] | undefined): string {
  return (items ?? []).join("\n");
}
