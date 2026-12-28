import { describe, expect, it, vi } from "vitest";

import { sendTurn, type ChatStreamTransport, type ChatTurnRequest } from "./send-turn";
import type { PlaygroundChatRequest } from "@/lib/control-plane/operations/playground";

function frame(payload: unknown): string {
  return "data: " + JSON.stringify(payload) + "\n\n";
}

interface Captured {
  request: PlaygroundChatRequest;
  options: { signal?: AbortSignal; timeoutMs?: number } | undefined;
}

/** 假 transport：把预设 SSE 文本分片按块交给解析器，并记录实际请求体。 */
function fakeTransport(frames: string[], captured: Captured[]): ChatStreamTransport {
  return async (request, options) => {
    captured.push({ request, options });
    async function* source() {
      for (const chunk of frames) yield chunk;
    }
    return source();
  };
}

/** 假 transport：先吐一段文本（null 表示一帧都不吐），然后一直挂着，直到 signal 被取消才 reject。 */
function stallingTransport(prefix: string | null): ChatStreamTransport {
  return async (_request, options) => {
    async function* source() {
      if (prefix !== null) yield prefix;
      await new Promise<never>((_resolve, reject) => {
        const signal = options?.signal;
        if (!signal) return;
        const fail = () => reject(signal.reason);
        if (signal.aborted) fail();
        else signal.addEventListener("abort", fail, { once: true });
      });
    }
    return source();
  };
}

const DONE_FRAMES = [
  frame({
    id: "req_1",
    model: "glm-5.3-flash",
    choices: [{ delta: { reasoning_content: "先想" } }],
  }),
  frame({ id: "req_1", choices: [{ delta: { content: "你" } }] }),
  frame({ id: "req_1", choices: [{ delta: { content: "好" } }] }),
  frame({
    id: "req_1",
    choices: [{ delta: {}, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
  }),
  "data: [DONE]\n\n",
];

function baseRequest(overrides: Partial<ChatTurnRequest> = {}): ChatTurnRequest {
  return {
    model: "flagship",
    messages: [
      { role: "user", content: "你好" },
      { role: "assistant", content: "" },
    ],
    systemPrompt: "你是助手",
    params: { temperature: "0.7", thinkingMode: "high", stop: "END,DONE" },
    maxOutputTokens: 128000,
    stream: true,
    ...overrides,
  };
}

describe("sendTurn：唯一发送命令（transport 可注入）", () => {
  it("done：累积正文/思考、TTFT、结束原因与上游 usage，并记录请求体", async () => {
    const captured: Captured[] = [];
    const deltas: string[] = [];
    const reasonings: string[] = [];
    const outcome = await sendTurn(
      baseRequest({
        onDelta: (text) => deltas.push(text),
        onReasoning: (text) => reasonings.push(text),
      }),
      fakeTransport(DONE_FRAMES, captured),
    );

    expect(outcome.status).toBe("done");
    expect(outcome.content).toBe("你好");
    expect(outcome.reasoning).toBe("先想");
    expect(outcome.thinkingLabel).toBe("reasoning_effort=high");
    expect(outcome.requestId).toBe("req_1");
    // 请求的是公开模型 flagship，上游实际响应 glm-5.3-flash（多上游路由）。
    expect(outcome.model).toBe("flagship");
    expect(outcome.responseModel).toBe("glm-5.3-flash");
    expect(outcome.ttftMs).not.toBeNull();
    expect(outcome.elapsedMs).toBeGreaterThanOrEqual(0);
    expect(outcome.finishReason).toBe("stop");
    expect(outcome.sawDone).toBe(true);
    expect(outcome.error).toBeNull();
    expect(outcome.usage).toMatchObject({
      promptTokens: 10,
      completionTokens: 2,
      totalTokens: 12,
      estimated: true,
      source: "upstream",
    });
    expect(outcome.usage?.throughput).not.toBeNull();
    expect(deltas).toEqual(["你", "你好"]);
    expect(reasonings).toEqual(["先想"]);

    const capturedRequest = captured[0];
    expect(capturedRequest).toBeDefined();
    expect(capturedRequest?.request).toEqual({
      model: "flagship",
      messages: [
        { role: "system", content: "你是助手" },
        { role: "user", content: "你好" },
      ],
      stream: true,
      temperature: 0.7,
      stop: ["END", "DONE"],
      reasoning_effort: "high",
    });
    expect(capturedRequest?.options).not.toHaveProperty("apiKey");
    expect(capturedRequest?.options?.timeoutMs).toBe(0);
  });

  it("上游没回 usage 时按字符估算并标记 estimated", async () => {
    const frames = [
      frame({ id: "req_2", choices: [{ delta: { content: "abcd" } }] }),
      "data: [DONE]\n\n",
    ];
    const outcome = await sendTurn(
      baseRequest({ messages: [{ role: "user", content: "hi" }] }),
      fakeTransport(frames, []),
    );
    expect(outcome.status).toBe("done");
    expect(outcome.responseModel).toBeNull();
    expect(outcome.usage?.estimated).toBe(true);
    expect(outcome.usage?.source).toBe("estimated");
    expect(outcome.usage?.promptTokens).toBeGreaterThan(0);
    expect(outcome.usage?.completionTokens).toBe(1);
    expect(outcome.usage?.totalTokens).toBe(
      (outcome.usage?.promptTokens ?? 0) + (outcome.usage?.completionTokens ?? 0),
    );
  });

  it("上游 error 帧：status=error，错误文案带 code 与请求编号", async () => {
    const frames = [
      frame({ id: "req_3", choices: [{ delta: { content: "半" } }] }),
      frame({ error: { message: "上游炸了", code: "UPSTREAM_500", request_id: "r9" } }),
    ];
    const outcome = await sendTurn(baseRequest(), fakeTransport(frames, []));
    expect(outcome.status).toBe("error");
    expect(outcome.content).toBe("半");
    expect(outcome.usage).toBeNull();
    expect(outcome.error).toBe("上游炸了 · (UPSTREAM_500) · 请求编号 r9");
  });

  it("取消：保留已收到的正文/思考，status=aborted，不弹错误", async () => {
    const controller = new AbortController();
    const transport: ChatStreamTransport = async () => {
      async function* source() {
        yield frame({ id: "req_4", choices: [{ delta: { reasoning_content: "想" } }] });
        yield frame({ id: "req_4", choices: [{ delta: { content: "部分" } }] });
        controller.abort();
        throw new DOMException("已停止生成", "AbortError");
      }
      return source();
    };
    const outcome = await sendTurn(baseRequest({ signal: controller.signal }), transport);
    expect(outcome.status).toBe("aborted");
    expect(outcome.content).toBe("部分");
    expect(outcome.reasoning).toBe("想");
    expect(outcome.error).toBeNull();
    expect(outcome.usage).toBeNull();
  });

  it("非流式渲染仍走同一条 SSE 路径（stream=false 原样带给用户平台）", async () => {
    const captured: Captured[] = [];
    const outcome = await sendTurn(
      baseRequest({ stream: false }),
      fakeTransport(DONE_FRAMES, captured),
    );
    expect(outcome.status).toBe("done");
    expect(captured[0]?.request.stream).toBe(false);
  });

  it("内联思考标签：正文剥离标签、思考进入 reasoning 并标记 think 标签", async () => {
    const frames = [
      frame({ id: "req_5", choices: [{ delta: { content: "<thi" } }] }),
      frame({ id: "req_5", choices: [{ delta: { content: "nk>秘密</think>正文" } }] }),
      "data: [DONE]\n\n",
    ];
    const seen: string[] = [];
    const outcome = await sendTurn(
      baseRequest({ params: {}, onDelta: (text) => seen.push(text) }),
      fakeTransport(frames, []),
    );
    expect(outcome.content).toBe("正文");
    expect(outcome.reasoning).toBe("秘密");
    expect(outcome.thinkingLabel).toBe("think 标签");
    expect(seen[seen.length - 1]).toBe("正文");
  });

  it("空闲超时：已出内容后长时间没有新帧就中断，保留已收内容并给可重试的原因", async () => {
    vi.useFakeTimers();
    try {
      const pending = sendTurn(
        baseRequest({ idleTimeoutMs: 1000, firstByteTimeoutMs: 10_000 }),
        stallingTransport(frame({ id: "req_6", choices: [{ delta: { content: "你" } }] })),
      );
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(1100);
      const outcome = await pending;
      expect(outcome.status).toBe("error");
      expect(outcome.content).toBe("你");
      expect(outcome.sawDone).toBe(false);
      expect(outcome.usage).toBeNull();
      expect(outcome.error).toContain("1 秒没有收到新内容");
      expect(outcome.error).toContain("重试");
    } finally {
      vi.useRealTimers();
    }
  });

  it("用户先停：等首帧期间手动停止按已停止算，不报超时", async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const pending = sendTurn(
        baseRequest({ signal: controller.signal, idleTimeoutMs: 1000, firstByteTimeoutMs: 60_000 }),
        stallingTransport(null),
      );
      await vi.advanceTimersByTimeAsync(0);
      controller.abort();
      await vi.advanceTimersByTimeAsync(2000);
      const outcome = await pending;
      expect(outcome.status).toBe("aborted");
      expect(outcome.error).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("首字节超时：迟迟没有首帧也中断，不会无限等", async () => {
    vi.useFakeTimers();
    try {
      const pending = sendTurn(
        baseRequest({ firstByteTimeoutMs: 5000, idleTimeoutMs: 1000 }),
        stallingTransport(null),
      );
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(5100);
      const outcome = await pending;
      expect(outcome.status).toBe("error");
      expect(outcome.content).toBe("");
      expect(outcome.error).toContain("没有收到任何内容");
    } finally {
      vi.useRealTimers();
    }
  });

  it("正常 EOF 但没收到 [DONE]：判为截断错误，不返回 done，保留已收正文与结束原因", async () => {
    const frames = [
      frame({ id: "req_eof", choices: [{ delta: { content: "半截回复" } }] }),
      frame({
        id: "req_eof",
        choices: [{ delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    ];
    const outcome = await sendTurn(baseRequest(), fakeTransport(frames, []));
    expect(outcome.status).toBe("error");
    expect(outcome.sawDone).toBe(false);
    expect(outcome.content).toBe("半截回复");
    expect(outcome.finishReason).toBe("stop");
    expect(outcome.requestId).toBe("req_eof");
    expect(outcome.usage).toBeNull();
    expect(outcome.error).toContain("没有收到");
    expect(outcome.error).toContain("重试");
  });

  it("空流正常 EOF 无 [DONE]：同样是截断错误，不冒充空回复完成", async () => {
    const outcome = await sendTurn(baseRequest(), fakeTransport([], []));
    expect(outcome.status).toBe("error");
    expect(outcome.sawDone).toBe(false);
    expect(outcome.content).toBe("");
    expect(outcome.usage).toBeNull();
    expect(outcome.error).toContain("重试");
  });

  it("流中途抛出网络异常：仍按 error 返回已收内容，不会被当成 done", async () => {
    const transport: ChatStreamTransport = async () => {
      async function* source() {
        yield frame({ id: "req_net", choices: [{ delta: { content: "部分" } }] });
        throw new TypeError("network error");
      }
      return source();
    };
    const outcome = await sendTurn(baseRequest(), transport);
    expect(outcome.status).toBe("error");
    expect(outcome.content).toBe("部分");
    expect(outcome.usage).toBeNull();
    expect(outcome.error).toContain("network error");
  });

  it("F24 完整 [DONE] 立即完成并关闭读取：对端保持连接也不等 EOF、不触发空闲超时", async () => {
    vi.useFakeTimers();
    try {
      let nextRequested = 0;
      let readerClosed = false;
      const transport: ChatStreamTransport = async (_request, options) => {
        async function* source() {
          try {
            nextRequested += 1;
            // 一轮完整内容在同一分片里到达并以 [DONE] 结束；对端随后保持连接不关闭。
            yield DONE_FRAMES.join("");
            nextRequested += 1;
            await new Promise<never>((_resolve, reject) => {
              const signal = options?.signal;
              if (!signal) return;
              const fail = () => reject(signal.reason);
              if (signal.aborted) fail();
              else signal.addEventListener("abort", fail, { once: true });
            });
          } finally {
            readerClosed = true;
          }
        }
        return source();
      };

      let settled = false;
      const pending = sendTurn(
        baseRequest({ firstByteTimeoutMs: 1_000, idleTimeoutMs: 30 }),
        transport,
      );
      void pending.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      // 若实现还在等 EOF，这里会 false；推进到空闲超时让旧实现可收尾后再断言。
      if (!settled) await vi.advanceTimersByTimeAsync(30);
      const outcome = await pending;

      expect(settled).toBe(true);
      expect(outcome.status).toBe("done");
      expect(outcome.sawDone).toBe(true);
      expect(outcome.error).toBeNull();
      expect(outcome.content).toBe("你好");
      expect(outcome.reasoning).toBe("先想");
      expect(outcome.finishReason).toBe("stop");
      expect(outcome.usage).toMatchObject({
        promptTokens: 10,
        completionTokens: 2,
        totalTokens: 12,
        source: "upstream",
      });
      expect(readerClosed).toBe(true);
      expect(nextRequested).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
      // 后续时间推进不会把已成功结果改判超时，也不会再向 reader 要下一块。
      await vi.advanceTimersByTimeAsync(1_000);
      expect(nextRequested).toBe(1);
      expect(outcome.status).toBe("done");
    } finally {
      vi.useRealTimers();
    }
  });
});
