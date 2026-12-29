import { describe, expect, it, vi } from "vitest";

import type { LogItemOut } from "@/generated/contract";
import type { LogListQuery } from "@/lib/control-plane/operations/logs";
import { ApiError } from "@/lib/control-plane/errors";
import type { PlaygroundUsage } from "./types";
import {
  LEDGER_MATCH_TOLERANCE_MS,
  LEDGER_POLL_DELAYS_MS,
  mergeLedgerUsage,
  reconcileLedgerUsage,
  selectLedgerRow,
  type LedgerReconcileDeps,
  type LedgerReconcileRequest,
} from "./ledger";
import { buildUsage, usageReconciliation } from "./usage";

const T0 = 1_800_000_000_000;

function row(overrides: Partial<LogItemOut> = {}): LogItemOut {
  return {
    event_id: "evt-self",
    correlation_key: "trace-1:span-1",
    started_at_ms: T0 + 100,
    completed_at_ms: T0 + 1_100,
    duration_ms: 1_000,
    time_to_first_token_ms: 120,
    http_status: 200,
    public_model: "flagship",
    requested_model: "flagship",
    request_upstream_model: "upstream-a",
    upstream_model: "upstream-a",
    upstream_model_id: "umdl_1",
    target_priority: 1,
    provider: "provider-a",
    user_id: "user-a",
    user_name: "Alice",
    api_key_id: "key-a",
    api_key_label: "sk-...aaaa",
    input_tokens: 11,
    output_tokens: 7,
    total_tokens: 18,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    cache_ratio: null,
    throughput_tps: 8.5,
    is_stream: true,
    has_error: false,
    has_payload: false,
    error: "",
    upstream_error_body: "",
    result_kind: "",
    attempts_count: 1,
    has_attempts: true,
    last_failure_status: null,
    last_failure_error_type: "",
    last_failure_error_message: "",
    cost_micro: 1234,
    margin_micro: 234,
    charge_micro: 1468,
    currency: "USD",
    estimate: false,
    ...overrides,
  };
}

function estimatedUsage(overrides: Partial<PlaygroundUsage> = {}): PlaygroundUsage {
  return {
    promptTokens: 99,
    completionTokens: 88,
    totalTokens: 187,
    ttftMs: 777,
    elapsedMs: 9_999,
    throughput: 1.5,
    costUsd: null,
    estimated: true,
    source: "estimated",
    ...overrides,
  };
}

function upstreamUsage(overrides: Partial<PlaygroundUsage> = {}): PlaygroundUsage {
  return {
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
    ttftMs: null,
    elapsedMs: 2_000,
    throughput: null,
    costUsd: null,
    estimated: true,
    source: "upstream",
    ...overrides,
  };
}

describe("D5 mergeLedgerUsage：nullish 取值与来源门禁", () => {
  it("账本真实 0 token / 0 TTFT / 0 耗时不被估算值覆盖，全部账本来源才 estimated:false", () => {
    const merged = mergeLedgerUsage(
      estimatedUsage(),
      row({
        input_tokens: 0,
        output_tokens: 0,
        total_tokens: 0,
        time_to_first_token_ms: 0,
        duration_ms: 0,
        cost_micro: 0,
        charge_micro: 0,
        throughput_tps: null,
      }),
    );
    expect(merged).toMatchObject({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      ttftMs: 0,
      elapsedMs: 0,
      costMicro: 0,
      chargeMicro: 0,
      currency: "USD",
      estimated: false,
      source: "ledger",
    });
    expect(usageReconciliation(merged)).toBe("reconciled");
  });

  it("账本非零值整体覆盖 token / TTFT / 耗时 / 成本，并标记已对账", () => {
    const merged = mergeLedgerUsage(upstreamUsage(), row());
    expect(merged).toMatchObject({
      promptTokens: 11,
      completionTokens: 7,
      totalTokens: 18,
      ttftMs: 120,
      elapsedMs: 1_000,
      throughput: 8.5,
      costMicro: 1234,
      chargeMicro: 1468,
      currency: "USD",
      estimated: false,
      source: "ledger",
    });
  });

  it("账本任一用量字段缺失时回退原值，且绝不标 estimated:false / 已对账", () => {
    const merged = mergeLedgerUsage(
      estimatedUsage(),
      row({ time_to_first_token_ms: null as unknown as number }),
    );
    expect(merged.ttftMs).toBe(777);
    expect(merged.promptTokens).toBe(11);
    expect(merged.estimated).toBe(true);
    expect(usageReconciliation(merged)).not.toBe("reconciled");
  });

  it("上游 usage 仅回显上游时仍是未对账（estimated:true，source:upstream）", () => {
    expect(usageReconciliation(upstreamUsage())).toBe("unreconciled");
    expect(usageReconciliation(estimatedUsage())).toBe("estimated");
  });

  it("buildUsage 守住来源门禁：非账本源即使传 estimated:false 也不得取消估算标记", () => {
    const upstream = buildUsage({ promptTokens: 1, completionTokens: 2, estimated: false });
    expect(upstream.estimated).toBe(true);
    expect(upstream.source).toBe("upstream");
    expect(usageReconciliation(upstream)).toBe("unreconciled");
    const ledger = buildUsage({
      promptTokens: 1,
      completionTokens: 2,
      estimated: false,
      source: "ledger",
    });
    expect(ledger.estimated).toBe(false);
    expect(usageReconciliation(ledger)).toBe("reconciled");
  });
});

describe("D5 selectLedgerRow：只认当前用户、模型与时间窗内的唯一候选", () => {
  const window = { userId: "user-a", model: "flagship", startedAtMs: T0, endedAtMs: T0 + 1_500 };

  it("其他用户同模型同秒的日志绝不命中；当前用户候选唯一时才命中", () => {
    const other = row({ event_id: "evt-other", user_id: "user-b", api_key_id: "key-b" });
    const mine = row({
      event_id: "evt-mine",
      started_at_ms: T0 + 300,
      completed_at_ms: T0 + 1_300,
    });
    const result = selectLedgerRow([other, mine], window);
    expect(result.kind).toBe("matched");
    expect(result.row?.event_id).toBe("evt-mine");
  });

  it("只有别人的日志时保持无匹配，不覆盖", () => {
    const other = row({ event_id: "evt-other", user_id: "user-b" });
    expect(selectLedgerRow([other], window)).toEqual({ kind: "none", row: null, candidates: 0 });
  });

  it("同一用户并发两条同模型请求都在窗口内时判为歧义，绝不取第一条", () => {
    const first = row({ event_id: "evt-1", started_at_ms: T0 + 100, completed_at_ms: T0 + 1_100 });
    const second = row({ event_id: "evt-2", started_at_ms: T0 + 400, completed_at_ms: T0 + 1_400 });
    expect(selectLedgerRow([first, second], window)).toEqual({
      kind: "ambiguous",
      row: null,
      candidates: 2,
    });
  });

  it("同一用户不同公开模型、或超出时间容差的日志不命中", () => {
    const otherModel = row({ event_id: "evt-model", public_model: "other-model" });
    const tooEarly = row({
      event_id: "evt-old",
      started_at_ms: T0 - LEDGER_MATCH_TOLERANCE_MS - 10,
      completed_at_ms: T0 - LEDGER_MATCH_TOLERANCE_MS + 900,
    });
    const tooLate = row({
      event_id: "evt-new",
      started_at_ms: T0 + 6_500 + LEDGER_MATCH_TOLERANCE_MS,
      completed_at_ms: T0 + 7_500 + LEDGER_MATCH_TOLERANCE_MS,
    });
    expect(selectLedgerRow([otherModel, tooEarly, tooLate], window)).toEqual({
      kind: "none",
      row: null,
      candidates: 0,
    });
  });

  it("没有当前用户 id 时一律不匹配；提供连接密钥 id 时还要同密钥", () => {
    const mine = row();
    expect(selectLedgerRow([mine], { ...window, userId: "" })).toEqual({
      kind: "none",
      row: null,
      candidates: 0,
    });
    expect(selectLedgerRow([mine], { ...window, apiKeyId: "key-other" })).toEqual({
      kind: "none",
      row: null,
      candidates: 0,
    });
    expect(selectLedgerRow([mine], { ...window, apiKeyId: "key-a" }).kind).toBe("matched");
  });
});

function request(overrides: Partial<LedgerReconcileRequest> = {}): LedgerReconcileRequest {
  return {
    userId: "user-a",
    model: "flagship",
    startedAtMs: T0,
    endedAtMs: T0 + 1_500,
    usage: estimatedUsage(),
    ...overrides,
  };
}

function deps(
  pages: (LogItemOut[] | Error)[],
  onMatched: LedgerReconcileDeps["onMatched"],
  overrides: Partial<LedgerReconcileDeps> = {},
): { deps: LedgerReconcileDeps; calls: LogListQuery[] } {
  const calls: LogListQuery[] = [];
  let index = 0;
  return {
    calls,
    deps: {
      listLogs: async (query) => {
        calls.push(query);
        const next = pages[Math.min(index, pages.length - 1)] ?? [];
        index += 1;
        if (next instanceof Error) throw next;
        return {
          items: next,
          total: next.length,
          total_capped: false,
          next_offset: null,
          filter_counts: { groups: [] },
        };
      },
      onMatched,
      retryDelaysMs: [0, 0],
      ...overrides,
    },
  };
}

describe("D5 reconcileLedgerUsage：有限重试、只应用唯一匹配、可取消", () => {
  it("日志尚未回流时有限重试，回流后只应用一次合并结果", async () => {
    const onMatched = vi.fn();
    const { deps: d, calls } = deps([[], [row()]], onMatched);
    const result = await reconcileLedgerUsage(request(), d);
    expect(result).toBe("reconciled");
    expect(calls).toHaveLength(2);
    expect(onMatched).toHaveBeenCalledTimes(1);
    expect(onMatched.mock.calls[0]?.[0]).toMatchObject({
      promptTokens: 11,
      costMicro: 1234,
      estimated: false,
      source: "ledger",
    });
  });

  it("查询带当前用户 token 与围绕本次起止时刻的时间窗", async () => {
    const { deps: d, calls } = deps([[row()]], vi.fn());
    await reconcileLedgerUsage(request(), d);
    expect(calls[0]).toMatchObject({
      query: "user:user-a",
      pageSize: 25,
      offset: 0,
      sort: "started_at",
      order: "desc",
      fromMs: T0 - LEDGER_MATCH_TOLERANCE_MS,
    });
    expect(calls[0]?.toMs).toBeGreaterThanOrEqual(T0 + 1_500 + LEDGER_MATCH_TOLERANCE_MS);
  });

  it("重试用尽仍无候选：不覆盖估算、不调用 onMatched", async () => {
    const onMatched = vi.fn();
    const { deps: d, calls } = deps([[]], onMatched);
    await expect(reconcileLedgerUsage(request(), d)).resolves.toBe("none");
    expect(calls).toHaveLength(2);
    expect(onMatched).not.toHaveBeenCalled();
  });

  it("只有他人日志时绝不串到别人账本", async () => {
    const onMatched = vi.fn();
    const other = row({ event_id: "evt-other", user_id: "user-b" });
    const { deps: d } = deps([[other]], onMatched);
    await expect(reconcileLedgerUsage(request(), d)).resolves.toBe("none");
    expect(onMatched).not.toHaveBeenCalled();
  });

  it("两名用户同一模型 1 秒内各发一条：各自只命中自己的行，互不串账", async () => {
    const mine = row({
      event_id: "evt-a",
      user_id: "user-a",
      input_tokens: 3,
      output_tokens: 2,
      total_tokens: 5,
    });
    const theirs = row({
      event_id: "evt-b",
      user_id: "user-b",
      api_key_id: "key-b",
      started_at_ms: T0 + 500,
      completed_at_ms: T0 + 1_200,
      input_tokens: 90,
      output_tokens: 80,
      total_tokens: 170,
    });
    const onA = vi.fn();
    const { deps: da } = deps([[theirs, mine]], onA);
    const onB = vi.fn();
    const { deps: db } = deps([[mine, theirs]], onB);
    await expect(reconcileLedgerUsage(request(), da)).resolves.toBe("reconciled");
    await expect(
      reconcileLedgerUsage(request({ userId: "user-b", usage: upstreamUsage() }), db),
    ).resolves.toBe("reconciled");
    expect(onA.mock.calls[0]?.[0]).toMatchObject({
      promptTokens: 3,
      completionTokens: 2,
      totalTokens: 5,
    });
    expect(onB.mock.calls[0]?.[0]).toMatchObject({
      promptTokens: 90,
      completionTokens: 80,
      totalTokens: 170,
    });
  });

  it("同一用户并发候选歧义：立即停止且不覆盖任何数字", async () => {
    const onMatched = vi.fn();
    const two = [row({ event_id: "evt-1" }), row({ event_id: "evt-2", started_at_ms: T0 + 400 })];
    const { deps: d, calls } = deps([two, two], onMatched);
    await expect(reconcileLedgerUsage(request(), d)).resolves.toBe("ambiguous");
    expect(calls).toHaveLength(1);
    expect(onMatched).not.toHaveBeenCalled();
  });

  it("日志接口失败（如无权限/网络）不会抛出，只保留估算", async () => {
    const onMatched = vi.fn();
    const { deps: d } = deps([new Error("403")], onMatched);
    await expect(reconcileLedgerUsage(request(), d)).resolves.toBe("unavailable");
    expect(onMatched).not.toHaveBeenCalled();
  });

  it.each([400, 401, 403, 404, 409, 422, 429])(
    "日志读取收到 %i：客户端错误不继续重试，立即保留估算",
    async (status) => {
      const onMatched = vi.fn();
      const { deps: d, calls } = deps(
        [new ApiError(status, "HTTP_" + status, "日志读取被拒绝")],
        onMatched,
        { retryDelaysMs: [0, 0, 0] },
      );
      await expect(reconcileLedgerUsage(request(), d)).resolves.toBe("unavailable");
      expect(calls).toHaveLength(1);
      expect(onMatched).not.toHaveBeenCalled();
    },
  );

  it("先遇 5xx 后遇 4xx：前面的有限重试不改变 4xx 立即停止", async () => {
    const onMatched = vi.fn();
    const { deps: d, calls } = deps(
      [
        new ApiError(503, "HTTP_503", "服务暂不可用"),
        new ApiError(403, "FORBIDDEN", "缺少 logs:read"),
        [row()],
      ],
      onMatched,
      { retryDelaysMs: [0, 0, 0] },
    );
    await expect(reconcileLedgerUsage(request(), d)).resolves.toBe("unavailable");
    expect(calls).toHaveLength(2);
    expect(onMatched).not.toHaveBeenCalled();
  });

  it("无状态网络失败与 5xx 仍按给定次数有限重试，后续回流的唯一账本行可对账", async () => {
    const onMatched = vi.fn();
    const { deps: d, calls } = deps(
      [new Error("network down"), new ApiError(502, "HTTP_502", "网关暂不可用"), [row()]],
      onMatched,
      { retryDelaysMs: [0, 0, 0] },
    );
    await expect(reconcileLedgerUsage(request(), d)).resolves.toBe("reconciled");
    expect(calls).toHaveLength(3);
    expect(onMatched).toHaveBeenCalledTimes(1);
    expect(onMatched.mock.calls[0]?.[0]).toMatchObject({ source: "ledger", estimated: false });
  });

  it("等待重试期间取消：立即返回 aborted，清掉定时器且不再应用", async () => {
    vi.useFakeTimers();
    try {
      const onMatched = vi.fn();
      const controller = new AbortController();
      const { deps: d } = deps([[row()]], onMatched, { retryDelaysMs: [1_000] });
      const pending = reconcileLedgerUsage(request({ signal: controller.signal }), d);
      await vi.advanceTimersByTimeAsync(100);
      controller.abort();
      await expect(pending).resolves.toBe("aborted");
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(onMatched).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("已取消的 signal 不会发起任何日志查询", async () => {
    const controller = new AbortController();
    controller.abort();
    const onMatched = vi.fn();
    const { deps: d, calls } = deps([[row()]], onMatched);
    await expect(reconcileLedgerUsage(request({ signal: controller.signal }), d)).resolves.toBe(
      "aborted",
    );
    expect(calls).toHaveLength(0);
    expect(onMatched).not.toHaveBeenCalled();
  });

  it("没有当前用户 id 时既不查日志也不应用任何账本行", async () => {
    const onMatched = vi.fn();
    const { deps: d, calls } = deps([[row()]], onMatched);
    await expect(reconcileLedgerUsage(request({ userId: "" }), d)).resolves.toBe("none");
    expect(calls).toHaveLength(0);
    expect(onMatched).not.toHaveBeenCalled();
  });

  it("默认重试是有限次（首查 + 3 次延迟重试）", () => {
    expect(LEDGER_POLL_DELAYS_MS.length).toBeGreaterThan(1);
    expect(LEDGER_POLL_DELAYS_MS.every((ms) => Number.isFinite(ms) && ms >= 0)).toBe(true);
  });
});
