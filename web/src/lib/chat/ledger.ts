/**
 * Playground 账本用量对账（D5）：只在能确定是本次请求的账本行时覆盖展示用量。
 *
 * 现状边界：/api/v1/playground/stream 只透传上游 SSE，不返回网关 event_id /
 * correlation_key；前端看到的 requestId 是上游 completion id，日志行没有该字段；
 * 控制面 X-Request-Id 也不落网关日志。因此这里不做任何精确 id 猜测，退而求其次：
 * 只接受「当前登录用户 + 本次公开模型 + 围绕本次起止时刻的时间窗」下的唯一候选。
 * 零候选、多个候选（同用户并发）、没有用户 id、日志未回流都保持原始估算，绝不覆盖。
 */

import type { LogItemOut } from "@/generated/contract";
import type { LogListQuery } from "@/lib/control-plane/operations/logs";
import type { OperationOptions } from "@/lib/control-plane/types";
import { isClientErrorStatus } from "@/lib/query-retry";

import type { PlaygroundUsage, UsageSource } from "./types";

/** 浏览器与网关时钟允许的偏差（毫秒）；开始与完成时刻都用它兜底。 */
export const LEDGER_MATCH_TOLERANCE_MS = 5_000;
/** 首查立即执行，之后有限延迟重试（日志由后台任务异步回流），总等待约 17 秒。 */
export const LEDGER_POLL_DELAYS_MS: readonly number[] = [0, 2_000, 5_000, 10_000];

export interface LedgerMatchWindow {
  /** 当前登录用户 id；空串一律不匹配。 */
  userId: string;
  /** 本次请求的公开模型（商品/对外别名）。 */
  model: string;
  startedAtMs: number;
  endedAtMs: number;
  /** 已知时再收紧到连接密钥；当前 Playground 前端拿不到首把启用密钥的 id，故通常不传。 */
  apiKeyId?: string | null;
  toleranceMs?: number;
}

export type LedgerMatch =
  | { kind: "matched"; row: LogItemOut; candidates: 1 }
  | { kind: "none"; row: null; candidates: 0 }
  | { kind: "ambiguous"; row: null; candidates: number };

function ledgerNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function baseSource(usage: Pick<PlaygroundUsage, "estimated" | "source">): UsageSource {
  if (usage.source) return usage.source;
  return usage.estimated ? "estimated" : "upstream";
}

/**
 * 把唯一命中的账本行并进展示用量：所有可空数值用 ??（账本真实 0 不被估算覆盖）；
 * 只有 token、TTFT、耗时全部取到账本数字才 allowed estimated:false 并标 source=ledger；
 * 任一字段缺失回退原值时仍保持未对账（estimated:true），成本/花费只认账本列。
 */
export function mergeLedgerUsage(usage: PlaygroundUsage, row: LogItemOut): PlaygroundUsage {
  const promptTokens = ledgerNumber(row.input_tokens);
  const completionTokens = ledgerNumber(row.output_tokens);
  const totalTokens = ledgerNumber(row.total_tokens);
  const ttftMs = ledgerNumber(row.time_to_first_token_ms);
  const elapsedMs = ledgerNumber(row.duration_ms);
  const allLedger =
    promptTokens !== null &&
    completionTokens !== null &&
    totalTokens !== null &&
    ttftMs !== null &&
    elapsedMs !== null;
  const throughput = ledgerNumber(row.throughput_tps);
  return {
    ...usage,
    promptTokens: promptTokens ?? usage.promptTokens,
    completionTokens: completionTokens ?? usage.completionTokens,
    totalTokens: totalTokens ?? usage.totalTokens,
    ttftMs: ttftMs ?? usage.ttftMs,
    elapsedMs: elapsedMs ?? usage.elapsedMs,
    throughput: throughput ?? usage.throughput,
    costMicro: row.cost_micro,
    chargeMicro: row.charge_micro,
    currency: row.currency,
    estimated: !allLedger,
    source: allLedger ? "ledger" : baseSource(usage),
  };
}

/** 从日志页里挑出唯一确定属于本次请求的候选；只筛选，不取第一条凑数。 */
export function selectLedgerRow(
  items: readonly LogItemOut[],
  window: LedgerMatchWindow,
): LedgerMatch {
  const userId = window.userId.trim();
  if (!userId || !window.model) return { kind: "none", row: null, candidates: 0 };
  const tolerance = window.toleranceMs ?? LEDGER_MATCH_TOLERANCE_MS;
  const end = Math.max(window.startedAtMs, window.endedAtMs);
  const earliest = window.startedAtMs - tolerance;
  const latest = end + tolerance;
  const candidates = items.filter(
    (item) =>
      item.user_id === userId &&
      item.public_model === window.model &&
      (!window.apiKeyId || item.api_key_id === window.apiKeyId) &&
      item.started_at_ms >= earliest &&
      item.started_at_ms <= latest &&
      item.completed_at_ms >= earliest &&
      item.completed_at_ms <= latest,
  );
  if (candidates.length === 1) {
    const only = candidates[0];
    if (only) return { kind: "matched", row: only, candidates: 1 };
  }
  if (candidates.length === 0) return { kind: "none", row: null, candidates: 0 };
  return { kind: "ambiguous", row: null, candidates: candidates.length };
}

export interface LedgerReconcileRequest {
  userId: string;
  model: string;
  startedAtMs: number;
  endedAtMs: number;
  usage: PlaygroundUsage;
  apiKeyId?: string | null;
  signal?: AbortSignal;
}

export interface LedgerReconcileDeps {
  listLogs: (query: LogListQuery, options?: OperationOptions) => Promise<{ items: LogItemOut[] }>;
  /** 唯一匹配时调用一次；调用方据此 patch 对应消息，不影响仍在进行的流。 */
  onMatched: (usage: PlaygroundUsage) => void;
  retryDelaysMs?: readonly number[];
  toleranceMs?: number;
}

export type LedgerReconcileResult = "reconciled" | "none" | "ambiguous" | "unavailable" | "aborted";

/** 读日志失败时只从错误对象取 HTTP 状态；网络/超时没有状态码，仍按有限重试处理。 */
function responseStatusOf(error: unknown): number | null {
  if (error === null || typeof error !== "object" || !("status" in error)) return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : null;
}

/** 可取消的有限等待：取消时清掉定时器并返回 false，不留悬挂 timer。 */
function waitForRetry(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (!signal) return new Promise((resolve) => setTimeout(() => resolve(true), ms));
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onAbort = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      signal.removeEventListener("abort", onAbort);
      resolve(false);
    };
    timer = setTimeout(() => {
      timer = null;
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * 有限延迟重试查询当前用户日志，只有唯一匹配时回调一次合并结果。
 * 不抛出：日志接口失败只返回 unavailable，由调用方保留估算。4xx（含 401/403/429）
 * 明确被拒，立即停止；无状态网络错误与 5xx 才按给定次数有限重试。
 */
export async function reconcileLedgerUsage(
  request: LedgerReconcileRequest,
  deps: LedgerReconcileDeps,
): Promise<LedgerReconcileResult> {
  if (!request.userId.trim() || !request.model) return "none";
  const tolerance = deps.toleranceMs ?? LEDGER_MATCH_TOLERANCE_MS;
  const delays = deps.retryDelaysMs ?? LEDGER_POLL_DELAYS_MS;
  const startedAtMs = request.startedAtMs;
  const endedAtMs = Math.max(request.startedAtMs, request.endedAtMs);
  const query: LogListQuery = {
    query: "user:" + request.userId.trim(),
    pageSize: 25,
    offset: 0,
    sort: "started_at",
    order: "desc",
    fromMs: Math.max(0, Math.floor(startedAtMs - tolerance)),
    toMs: Math.ceil(endedAtMs + tolerance) + 1,
  };
  const window: LedgerMatchWindow = {
    userId: request.userId,
    model: request.model,
    startedAtMs,
    endedAtMs,
    apiKeyId: request.apiKeyId,
    toleranceMs: tolerance,
  };
  let last: LedgerReconcileResult = "none";
  for (const delay of delays) {
    if (request.signal?.aborted) return "aborted";
    if (delay > 0) {
      const waited = await waitForRetry(delay, request.signal);
      if (!waited || request.signal?.aborted) return "aborted";
    }
    if (request.signal?.aborted) return "aborted";
    let page: { items: LogItemOut[] };
    try {
      page = await deps.listLogs(query, request.signal ? { signal: request.signal } : undefined);
    } catch (error) {
      if (request.signal?.aborted) return "aborted";
      last = "unavailable";
      const status = responseStatusOf(error);
      if (status !== null && isClientErrorStatus(status)) return "unavailable";
      continue;
    }
    if (request.signal?.aborted) return "aborted";
    const match = selectLedgerRow(page.items, window);
    if (match.kind === "matched") {
      if (request.signal?.aborted) return "aborted";
      deps.onMatched(mergeLedgerUsage(request.usage, match.row));
      return "reconciled";
    }
    if (match.kind === "ambiguous") return "ambiguous";
    last = "none";
  }
  return last;
}
