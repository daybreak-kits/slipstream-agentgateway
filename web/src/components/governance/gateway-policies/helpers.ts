import { ApiError } from "@/lib/control-plane/errors";
import type { GuardrailConfig, McpServerConfig, PoliciesResponse, PolicyConfig } from "@/lib/policies";
import {
  TRANSFORM_SECTIONS,
  documentFromRules,
  documentIssues,
  globalRulesEqual,
  globalRulesMixed,
  injectionConflictIssues,
} from "@/lib/transforms/document";

/** 全局改写规则在冲突文案里的位置名（与后端 GLOBAL_BODY_LOCATION 同文案）。 */
export const GLOBAL_RULES_LOCATION = "网关策略 › 流量策略 › 全局改写规则";

/** 票 215：提示词注入四档挡位（下拉顺序固定：off 在前）；预设文本只有后三档。 */
export const PROMPT_INJECTION_GEAR_OPTIONS = ["off", "lite", "full", "ultra"] as const;
export type PromptInjectionGear = (typeof PROMPT_INJECTION_GEAR_OPTIONS)[number];
export const PROMPT_INJECTION_PRESET_GEARS = ["lite", "full", "ultra"] as const;
export type PromptInjectionPresetGear = (typeof PROMPT_INJECTION_PRESET_GEARS)[number];

/** 有效态响应里的注入一组：标记与三段预设都从后端下发，前端不另存第二份。 */
export interface PromptInjectionGuide {
  marker: string;
  presets: Partial<Record<PromptInjectionPresetGear, string>>;
}

export function promptInjectionGuide(
  effective: PoliciesResponse["effective"]["prompt_injection"],
): PromptInjectionGuide {
  const presets: Partial<Record<PromptInjectionPresetGear, string>> = {};
  for (const item of effective.gears) presets[item.gear] = item.preset;
  return { marker: effective.marker, presets };
}

function isPromptInjectionPresetGear(gear: string): gear is PromptInjectionPresetGear {
  return (PROMPT_INJECTION_PRESET_GEARS as readonly string[]).includes(gear);
}

/**
 * 单档覆盖文本的校验：只允许 lite / full / ultra；非空；首行保留固定标记（幂等判据）。
 * 返回第一条阻断说明，null = 合法；与后端 PromptInjectionConfig 的校验同源同文案。
 */
export function promptInjectionOverrideProblem(
  gear: string,
  text: string,
  guide?: PromptInjectionGuide,
): string | null {
  if (!isPromptInjectionPresetGear(gear)) {
    return (
      "提示词注入：只有 lite、full、ultra 三档有可覆盖的预设文本；" +
      gear +
      " 档没有覆盖文本（off 档表示不注入）。请删除该档覆盖后再保存。"
    );
  }
  const marker = guide?.marker ?? "";
  if (text.trim() === "") {
    return (
      "提示词注入：" +
      gear +
      " 档覆盖文本不能为空。请填写文本并在首行保留固定标记" +
      (marker !== "" ? " " + marker : "") +
      "，或点该档的「撤销覆盖」恢复预设文本。"
    );
  }
  const preset = guide?.presets[gear];
  if (preset !== undefined && text === preset) return null;
  if (marker !== "") {
    const firstLine = (text.split(/\r?\n/, 1)[0] ?? "").trim();
    if (firstLine !== marker) {
      return (
        "提示词注入：" +
        gear +
        " 档覆盖文本首行必须是固定标记 " +
        marker +
        "（幂等判定依赖它）。请把标记放回首行，或点该档的「撤销覆盖」恢复预设文本。"
      );
    }
  }
  return null;
}

/** 草稿里所有覆盖文本的校验：未知档位、空文本、首行缺标记都拦在保存前。 */
export function promptInjectionDraftProblem(
  config: PolicyConfig | null,
  guide?: PromptInjectionGuide,
): string | null {
  if (config === null) return null;
  const overrides = config.prompt_injection?.overrides ?? {};
  for (const [gear, text] of Object.entries(overrides)) {
    const problem = promptInjectionOverrideProblem(gear, text, guide);
    if (problem !== null) return problem;
  }
  return null;
}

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
  options?: { promptInjection?: PromptInjectionGuide },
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
  const injectionOn = (config.prompt_injection?.gear ?? "off") !== "off";
  if (globalRules) {
    const document = documentFromRules(globalRules);
    const injectionConflict = injectionConflictIssues(
      document,
      injectionOn,
      GLOBAL_RULES_LOCATION,
    )[0];
    if (injectionConflict) return injectionConflict.message;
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
  // 票 215：提示词注入覆盖（各档文本首行固定标记 / off 不存覆盖 / 空白覆盖）。
  return promptInjectionDraftProblem(config, options?.promptInjection);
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
