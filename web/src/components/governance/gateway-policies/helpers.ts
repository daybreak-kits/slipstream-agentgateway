import { ApiError } from "@/lib/control-plane/errors";
import type { GuardrailConfig, McpServerConfig, PolicyConfig } from "@/lib/policies";
import {
  TRANSFORM_SECTIONS,
  documentFromRules,
  documentIssues,
  globalRulesEqual,
  globalRulesMixed,
} from "@/lib/transforms/document";
import { promptInjectionItemsProblem } from "./reminders";

/** 网关策略三 Tab 的共用纯函数：错误描述与草稿脏计数（无 JSX，供页级动作条与各 Tab 共用）。 */

/** 请求内重试与健康驱逐（ADR-024）：UI 与页级保存门禁共用的纯函数。 */
/** codes 存管理员原文 token（"429" / "500-504"）；渲染时才展开成 AG 的 u16 列表（E21）。 */
export const DEFAULT_RETRY_CODES = ["429", "500-504"] as const;
export const DEFAULT_HEALTH_EXPRESSION = "response.code == 429 || response.code >= 500";
export const BACKOFF_OPTIONS = ["50ms", "100ms", "200ms", "500ms", "1s", "2s"] as const;
export const HEALTH_EXPRESSION_PRESETS = [
  DEFAULT_HEALTH_EXPRESSION,
  "response.code >= 500",
  "response.code >= 400",
] as const;

const DURATION_RE = /^[1-9][0-9]*(ms|s|m|h)$/;
const RETRY_CODE_TOKEN_RE = /^(\d{3})(?:-(\d{3}))?$/;

export interface RetryCodeRange {
  start: number;
  end: number;
}

/** 单个 token → 闭区间；非法（非 400-599、start>end）返回 null。 */
export function parseRetryCodeToken(token: string): RetryCodeRange | null {
  const match = RETRY_CODE_TOKEN_RE.exec(token.trim());
  if (match === null) return null;
  const start = Number(match[1]);
  const end = match[2] === undefined ? start : Number(match[2]);
  if (start < 400 || end > 599 || end < start) return null;
  return { start, end };
}

/** 整组 token 的校验文案；null = 全部合法。后端仍是权威。 */
export function retryCodesProblem(codes: readonly string[]): string | null {
  if (codes.length === 0) {
    return "请求内重试：codes 至少填写一个 400-599 状态码或区间（如 429、500-504）。";
  }
  for (const token of codes) {
    if (parseRetryCodeToken(token) === null) {
      return (
        "请求内重试：codes 含非法项「" +
        token +
        "」：只允许 400-599 的状态码或区间（如 429、500-504）。"
      );
    }
  }
  return null;
}

/** codes 是否触及 4xx（400-499）：触及就必须成对启用健康驱逐。 */
export function retryCodesHit4xx(codes: readonly string[]): boolean {
  return codes.some((token) => {
    const range = parseRetryCodeToken(token);
    return range !== null && range.start <= 499 && range.end >= 400;
  });
}

/**
 * 前端成对校验（ADR-024）：返回第一条阻断说明，null = 可以保存。
 * 后端仍是权威（422 details.errors），这里只拦明显违规以免多跑一次往返。
 */
export function policyDraftProblem(
  config: PolicyConfig | null,
): string | null {
  if (config === null) return null;
  const retry = config.retry;
  // 响应文档里 retry/health 的组内字段是可选形状（后端按默认值补齐）；这里按缺省值校验，
  // 缺字段等价于「没填」，保存前仍会被下面的必填检查拦下。
  const attempts = retry?.attempts ?? 0;
  const codes = retry?.codes ?? [];
  const backoff = retry?.backoff ?? "";
  if (retry !== null) {
    if (!Number.isInteger(attempts) || attempts < 1 || attempts > 10) {
      return "请求内重试：attempts 必须是 1-10 的整数。";
    }
    const codesProblem = retryCodesProblem(codes);
    if (codesProblem !== null) return codesProblem;
    if (backoff.trim() !== "" && !DURATION_RE.test(backoff.trim())) {
      return "请求内重试：backoff 必须是 50ms/1s/1m 这类时长。";
    }
  }
  const health = config.health;
  const fourXx = retry !== null && retryCodesHit4xx(codes);
  if (fourXx && health === null) {
    return "retry.codes 含 4xx（400-499）时必须配置健康驱逐：E16/E17 证实仅靠 codes 不会换组。请打开健康组并填写表达式与连续失败次数。";
  }
  if (health !== null) {
    if (health.unhealthy_expression.trim() === "")
      return "健康驱逐：unhealthy_expression 不能为空。";
    const failures = health.consecutive_failures ?? 0;
    if (!Number.isInteger(failures) || failures < 1) {
      return "健康驱逐：consecutive_failures 必须是 >= 1 的整数（表达式单独配置不会驱逐主层）。";
    }
    const duration = health.duration ?? "";
    if (duration.trim() !== "" && !DURATION_RE.test(duration.trim())) {
      return "健康驱逐：duration 必须是 60s/5m 这类时长。";
    }
    const restore = health.restore_health ?? 0;
    if (!Number.isInteger(restore) || restore < 0) {
      return "健康驱逐：restore_health 必须是 >= 0 的整数。";
    }
  }
  // 全局改写规则：AG 1.8 的 llm.policies.transformations 是 untagged enum，条件行与
  // 无条件行只能二选一；行内问题也在这里拦下，错误指明段名与行号（与后端 422 同规则）。
  const globalRules = config.transformations?.global_rules ?? null;
  if (globalRules) {
    const document = documentFromRules(globalRules);
    if (globalRulesMixed(document)) {
      return (
        "全局改写规则：条件规则与非条件规则不能同时保存。" +
        "把无条件行改到模型级改写动作（上游渠道 › 改写规则），这里只保留条件行。"
      );
    }
    const issue = documentIssues(document)[0];
    if (issue) {
      const title =
        TRANSFORM_SECTIONS.find((meta) => meta.section === issue.section)?.title ?? "全局改写规则";
      const at = issue.section ? title + "第 " + String((issue.index ?? 0) + 1) + " 行：" : "";
      return "全局改写规则：" + at + issue.message;
    }
  }
  // 用户自定义提示词注入（ADR-106）：逐条校验 ID、目标角色、名称与正文（trim 后非空、无保留标记）。
  return promptInjectionItemsProblem(config.prompt_injection?.items);
}

export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    const lines = error.errorLines();
    return lines.length > 0 ? error.message + "：" + lines.join("；") : error.message;
  }
  return (error as Error).message;
}

/** 草稿脏判定：结构化克隆保持键序，直接比 JSON 串即可。 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 流量策略的「修改 N 处」：按顶层配置组计数（cors/鉴权/限流/超时/改写/重试/健康/注入）。 */
const POLICY_GROUP_KEYS = [
  "cors",
  "api_key",
  "local_rate_limit",
  "timeout",
  "transformations",
  "retry",
  "health",
  "prompt_injection",
] as const;

/** F17：全局改写按规则文档语义比较（wire 的 null/空数组与编辑态 canonical 形状不产生假脏）。 */
function sameTransformations(
  base: PolicyConfig["transformations"],
  draft: PolicyConfig["transformations"],
): boolean {
  if (base === draft) return true;
  if (!base || !draft) return false;
  if (
    !jsonEqual(base.default_response_header_deletes, draft.default_response_header_deletes) ||
    !jsonEqual(base.protected_request_headers, draft.protected_request_headers)
  ) {
    return false;
  }
  return globalRulesEqual(base.global_rules, draft.global_rules);
}

export function countDirtyPolicies(base: PolicyConfig, draft: PolicyConfig | null): number {
  if (draft === null) return 0;
  return POLICY_GROUP_KEYS.filter((key) =>
    key === "transformations"
      ? !sameTransformations(base.transformations, draft.transformations)
      : !jsonEqual(base[key], draft[key]),
  ).length;
}

/** 护栏的「修改 N 处」：streaming 开关 + request/response 两个护栏列表。 */
const GUARDRAIL_PART_KEYS = ["streaming", "request", "response"] as const;

export function countDirtyGuardrails(base: GuardrailConfig, draft: GuardrailConfig | null): number {
  if (draft === null) return 0;
  return GUARDRAIL_PART_KEYS.filter((key) => !jsonEqual(base[key], draft[key])).length;
}

/** MCP 的「修改 N 处」：port + 每个新增/删除/变更的 server 行。 */
export interface McpDraftDocument {
  servers: McpServerConfig[];
  port: number | null;
}

export function countDirtyMcp(base: McpDraftDocument, draft: McpDraftDocument | null): number {
  if (draft === null) return 0;
  let count = base.port !== draft.port ? 1 : 0;
  const baseByName = new Map(base.servers.map((server) => [server.name, server]));
  const draftNames = new Set<string>();
  for (const server of draft.servers) {
    draftNames.add(server.name);
    const origin = baseByName.get(server.name);
    if (origin === undefined || !jsonEqual(origin, server)) count += 1;
  }
  for (const name of baseByName.keys()) {
    if (!draftNames.has(name)) count += 1;
  }
  return count;
}
