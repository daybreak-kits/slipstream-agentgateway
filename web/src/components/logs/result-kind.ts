import type { LogAttemptOut } from "@/generated/contract";

/**
 * 日志结果分类（ADR-053）：一次请求为什么失败，只有三种互斥的根因。
 * 分类由后端入库时算好（gateway_usage_events.result_kind）并随日志列表返回；
 * 本模块只负责展示文案、色调，以及尝试链每一跳的展示用派生。
 *
 * 尝试表没有分类列，所以尝试链每一跳按「该跳的状态码 / 错误类型 / 报错原文 / outcome」
 * 现场派生一个展示用分类。规则镜像 api/src/l05_service/log_result.py：
 * 样例表（TIMEOUT_ERROR_TYPES / TIMEOUT_TEXT_MARKERS / CLIENT_ABORT_TEXT_MARKERS）
 * 与判定顺序必须与后端一致，check-ui-foundation 会读后端源码比对，改措辞要两边一起改。
 */

export const RESULT_KINDS = ["timeout", "client_abort", "upstream_error"] as const;

export type LogResultKind = (typeof RESULT_KINDS)[number];

/** 三类分类的展示名（GLOSSARY：客户端断开不是「客户断联」，也不叫「上游失败」）。 */
export const RESULT_KIND_LABELS: Record<LogResultKind, string> = {
  timeout: "超时",
  client_abort: "客户端断开",
  upstream_error: "上游错误",
};

/** 没有命中任何分类时的展示名：界面显示「未归类」，不再出现旧实现的「无状态」。 */
export const UNCLASSIFIED_RESULT_LABEL = "未归类";

/** 超时样例（错误类型）：基座网关与遥测 span 的取值。 */
export const TIMEOUT_ERROR_TYPES: readonly string[] = ["upstream_timeout", "timeout"];

/** 超时样例（报错原文里的关键字，大小写不敏感的子串）。 */
export const TIMEOUT_TEXT_MARKERS: readonly string[] = [
  "deadline has elapsed",
  "deadline exceeded",
  "timed out",
  "timeout",
];

/** 客户端断开的报错原文：基座网关 1.8 写前一句，1.7 写后一句。 */
export const CLIENT_ABORT_TEXT_MARKERS: readonly string[] = [
  "client disconnected before response",
  "request did not complete",
];

export function isLogResultKind(value: string): value is LogResultKind {
  return (RESULT_KINDS as readonly string[]).includes(value);
}

/** 已知分类 → 展示名；空串/未知值回空串（调用方自己决定「未归类」怎么显示）。 */
export function resultKindLabel(kind: string | null | undefined): string {
  return kind && isLogResultKind(kind) ? RESULT_KIND_LABELS[kind] : "";
}

/** 分类的展示文本：未归类（空串或未知值）显示「未归类」。 */
export function resultKindText(kind: string | null | undefined): string {
  return resultKindLabel(kind) || UNCLASSIFIED_RESULT_LABEL;
}

/** 分类的语义色调：超时与上游错误是服务侧失败，客户端断开是调用方中途离开（警示）。 */
export function resultKindTone(kind: string | null | undefined): "danger" | "warning" | "neutral" {
  if (kind === "timeout" || kind === "upstream_error") return "danger";
  if (kind === "client_abort") return "warning";
  return "neutral";
}

/** 报错原文里有没有命中样例（大小写不敏感的子串）。 */
function textHits(text: string | null | undefined, markers: readonly string[]): boolean {
  const lowered = (text ?? "").toLowerCase();
  return lowered !== "" && markers.some((marker) => lowered.includes(marker));
}

/** 客户端断开原文（基座网关在调用方提前断开时写这两句）。 */
function isClientAbortText(text: string | null | undefined): boolean {
  return textHits(text, CLIENT_ABORT_TEXT_MARKERS);
}

/** 这次尝试是不是超时（状态码 504 / 超时错误类型 / 原文命中超时样例）。 */
export function attemptIsTimeout(
  attempt: Pick<LogAttemptOut, "status_code" | "error_type" | "error_message">,
): boolean {
  if (attempt.status_code === 504) return true;
  const errorType = (attempt.error_type ?? "").toLowerCase();
  if (TIMEOUT_ERROR_TYPES.includes(errorType)) return true;
  return textHits(attempt.error_message, TIMEOUT_TEXT_MARKERS);
}

/**
 * 这次尝试被上游拒绝或报错了吗（镜像后端的 _attempt_failed）：
 * 状态码 >=400；没有报错原文时看 outcome；有原文时只有客户端断开原文不算上游失败。
 */
export function attemptFailed(
  attempt: Pick<LogAttemptOut, "status_code" | "error_message" | "outcome">,
): boolean {
  if (attempt.status_code !== null && attempt.status_code >= 400) return true;
  const message = (attempt.error_message ?? "").trim();
  if (!message) return (attempt.outcome ?? "").toLowerCase() === "error";
  return !isClientAbortText(message);
}

/**
 * 尝试链每一跳的展示用分类（尝试表没有分类列）：与后端同序——
 * 超时 → 上游错误 → 客户端断开 → 空（不归类）。
 */
export function attemptResultKind(
  attempt: Pick<LogAttemptOut, "status_code" | "error_type" | "error_message" | "outcome">,
): LogResultKind | "" {
  if (attemptIsTimeout(attempt)) return "timeout";
  if (attemptFailed(attempt)) return "upstream_error";
  if (isClientAbortText(attempt.error_message)) return "client_abort";
  return "";
}
