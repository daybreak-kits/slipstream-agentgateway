/**
 * sendTurn：Playground 对话的唯一发送命令（W5 票05）。
 *
 * 负责：参数表 → 用户平台请求体、通过 control-plane transport 取 SSE 文本流、
 * 事件解析与累积（正文/思考/usage/TTFT/结束原因）、取消与错误归一。
 * 页面只消费 ChatTurnOutcome，不再自己拼请求、解析流或拼错误文案。
 */

import { controlPlane } from "@/lib/control-plane";
import type { PlaygroundChatRequest } from "@/lib/control-plane/operations/playground";

import { chatMessages } from "./messages";
import { toRequestParams, type ChatParamInput } from "./params";
import { parseSseEvents } from "./sse";
import { describeThinking, splitInlineThinking } from "./thinking";
import { buildUsage, estimateTokens } from "./usage";
import type { ChatUsage, PlaygroundUsage, ThinkingCarrier } from "./types";

/**
 * 首字节超时：从发出请求到收到第一段文本的上限（票 173）。
 *
 * 它不是总时长上限：模型可能思考很久，流式接口不设总超时；这里只管「多久一点
 * 回音都没有」视为死流。给得比空闲超时宽。
 */
export const STREAM_FIRST_BYTE_TIMEOUT_MS = 180_000;

/** 空闲超时：已经开始出内容后，两段内容之间允许的最长间隔（票 173）。 */
export const STREAM_IDLE_TIMEOUT_MS = 60_000;

/** EOF 但没收到 [DONE]：按截断错误提示，保留已收内容并允许重试（D5）。 */
export const INCOMPLETE_STREAM_MESSAGE =
  "连接提前中断：没有收到回复结束标记，内容可能不完整，请重试";

/** 取 SSE 文本分片的传输函数；默认走 control-plane，测试注入假实现。 */
export type ChatStreamTransport = (
  request: PlaygroundChatRequest,
  options?: { signal?: AbortSignal; timeoutMs?: number },
) => Promise<AsyncIterable<string>>;

const defaultTransport: ChatStreamTransport = (request, options) =>
  controlPlane.playground.streamChat(request, options);

export interface ChatTurnRequest {
  model: string;
  /** 会话消息（可含 system 消息；内部归一成上游 messages）。 */
  messages: readonly { role: string; content: string }[];
  /** 面板里的系统提示词；非空时置顶为 system 消息。 */
  systemPrompt?: string;
  /** 参数面板状态（PlaygroundParamsState 结构上兼容）。 */
  params: ChatParamInput;
  /** 所选模型登记的 max_output_tokens（校验口径由调用方负责）。 */
  maxOutputTokens?: number | null;
  /** false = 前端收完整段再一次性渲染（端点仍是 SSE）。 */
  stream?: boolean;
  /** 外部取消（停止按钮、离开页面）：中断在途流。 */
  signal?: AbortSignal;
  /** 首字节超时（毫秒）；默认 STREAM_FIRST_BYTE_TIMEOUT_MS。 */
  firstByteTimeoutMs?: number;
  /** 空闲超时（毫秒）；默认 STREAM_IDLE_TIMEOUT_MS。 */
  idleTimeoutMs?: number;
  /** 累积可见正文（内联思考已剥离）。 */
  onDelta?: (text: string) => void;
  /** 累积思考内容。 */
  onReasoning?: (text: string) => void;
}

export type ChatTurnStatus = "done" | "aborted" | "error";

export interface ChatTurnOutcome {
  status: ChatTurnStatus;
  /** 已完成/已收到部分的可见正文（内联思考已剥离）。 */
  content: string;
  /** 已完成/已收到部分的思考内容。 */
  reasoning: string;
  /** 思考块标记；只有 done 且确实有思考时非空。 */
  thinkingLabel: string | null;
  /** 请求的公开模型（对外别名）。 */
  model: string;
  /** 上游实际响应的模型名；没收到 model 帧（如旧端点）时为 null。 */
  responseModel: string | null;
  requestId: string;
  /** 首字耗时（毫秒）；一条正文都没收到时为 null。 */
  ttftMs: number | null;
  elapsedMs: number;
  finishReason: string | null;
  /** 流是否正常收到 [DONE]；只有它为 true 才可能返回 done。 */
  sawDone: boolean;
  /** done 时一定存在（仅上游 usage，标记未对账）；aborted/error（含 EOF 截断）时为 null。 */
  usage: PlaygroundUsage | null;
  /** error 时给用户看的失败原因；其余为 null。 */
  error: string | null;
}

/** 上游 error 帧：保留 code/request_id，错误文案与旧实现一致。 */
class ChatUpstreamError extends Error {
  readonly code: string;
  readonly requestId: string;

  constructor(message: string, code: string, requestId: string) {
    super(message);
    this.name = "ChatUpstreamError";
    this.code = code;
    this.requestId = requestId;
  }
}

/** 失败原因：上游错误带 code/请求编号；其余按 Error.message 展示。 */
export function describeChatError(error: unknown): string {
  if (error instanceof ChatUpstreamError) {
    const parts = [error.message];
    if (error.code) parts.push("(" + error.code + ")");
    if (error.requestId) parts.push("请求编号 " + error.requestId);
    return parts.join(" · ");
  }
  if (error instanceof Error) return error.message;
  return "请求失败，请稍后重试";
}

/** 流式超时（票 173）：与用户主动停止区分开，页面按失败处理并给「重试」。 */
class ChatStreamTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatStreamTimeoutError";
  }
}

function secondsText(ms: number): string {
  return Math.max(1, Math.round(ms / 1000)) + " 秒";
}

function firstByteTimeoutMessage(ms: number): string {
  return "等待模型响应超时：" + secondsText(ms) + "没有收到任何内容，请重试或换一个模型";
}

function idleTimeoutMessage(ms: number): string {
  return "生成中断：" + secondsText(ms) + "没有收到新内容，可能上游已断开，可以重试";
}

function isAbortError(reason: unknown): boolean {
  if (reason instanceof DOMException) return reason.name === "AbortError";
  return (
    typeof reason === "object" &&
    reason !== null &&
    (reason as { name?: string }).name === "AbortError"
  );
}

function elapsedMs(started: number): number {
  return Math.round(performance.now() - started);
}

/** 展示用量：有上游 usage 用它，否则按字符估算（与旧页口径一致）。 */
function turnUsage(args: {
  usage: ChatUsage | null;
  promptEstimate: number;
  content: string;
  ttftMs: number | null;
  elapsedMs: number;
}): PlaygroundUsage {
  const { usage, promptEstimate, content, ttftMs, elapsedMs } = args;
  if (usage) {
    return buildUsage({
      promptTokens: usage.prompt_tokens ?? 0,
      completionTokens: usage.completion_tokens ?? 0,
      totalTokens: usage.total_tokens ?? 0,
      ttftMs,
      elapsedMs,
      throughput: elapsedMs > 0 ? (usage.completion_tokens ?? 0) / (elapsedMs / 1000) : null,
      // 上游 usage 不是账本：对账前保持 estimated:true，source 区分「未对账」。
      estimated: true,
      source: "upstream",
    });
  }
  const completionTokens = estimateTokens(content);
  return buildUsage({
    promptTokens: promptEstimate,
    completionTokens,
    ttftMs,
    elapsedMs,
    throughput: elapsedMs > 0 ? completionTokens / (elapsedMs / 1000) : null,
    estimated: true,
    source: "estimated",
  });
}

/**
 * 发送一轮对话并收集完整结果。
 *
 * 传输层（真实 / 离线 mock）只提供与后端同形状的 SSE 文本分片；这里用同一套
 * 解析器处理，所以 mock 与真实后端的事件集不会分叉。取消与上游错误不抛出，
 * 统一折叠进 outcome.status（页面只需一个分支）。
 */
export async function sendTurn(
  request: ChatTurnRequest,
  transport: ChatStreamTransport = defaultTransport,
): Promise<ChatTurnOutcome> {
  const started = performance.now();
  const model = request.model;
  const params = toRequestParams(request.params, {
    maxOutputTokens: request.maxOutputTokens,
  });
  const messages = chatMessages.toRequestMessages(request.messages, request.systemPrompt ?? "");
  const body: PlaygroundChatRequest = {
    model,
    messages,
    stream: request.stream ?? true,
    ...params,
  };

  let rawContent = "";
  let rawReasoning = "";
  let carrier: ThinkingCarrier | null = null;
  let ttftMs: number | null = null;
  let finishReason: string | null = null;
  let usage: ChatUsage | null = null;
  let requestId = "";
  let responseModel: string | null = null;
  let sawDone = false;

  const partial = () => ({
    content: splitInlineThinking(rawContent, false).visible,
    reasoning: rawReasoning,
  });

  // 取消与超时（票 173，规范 17.4）：用户停止、离开页面（外部 signal）与首字节/
  // 空闲超时都收敛到同一个内部 controller，一起中断 fetch 与读流；总时长仍不设限。
  const firstByteMs = request.firstByteTimeoutMs ?? STREAM_FIRST_BYTE_TIMEOUT_MS;
  const idleMs = request.idleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS;
  const controller = new AbortController();
  const external = request.signal;
  const forwardAbort = () => controller.abort(external?.reason);
  if (external) {
    if (external.aborted) forwardAbort();
    else external.addEventListener("abort", forwardAbort, { once: true });
  }
  const timeout: { current: ChatStreamTimeoutError | null } = { current: null };
  let timer: ReturnType<typeof setTimeout> | null = null;
  const arm = (ms: number, reason: () => ChatStreamTimeoutError) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timeout.current = reason();
      controller.abort(timeout.current);
    }, ms);
  };
  const disarm = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    external?.removeEventListener("abort", forwardAbort);
  };

  try {
    arm(firstByteMs, () => new ChatStreamTimeoutError(firstByteTimeoutMessage(firstByteMs)));
    const stream = await transport(body, {
      signal: controller.signal,
      timeoutMs: 0,
    });
    // 收到任何一段文本（含保活帧）都算上游还活着：计时器从首字节口径换成空闲口径。
    const watched = (async function* () {
      for await (const chunk of stream) {
        arm(idleMs, () => new ChatStreamTimeoutError(idleTimeoutMessage(idleMs)));
        yield chunk;
      }
    })();
    read: for await (const event of parseSseEvents(watched)) {
      switch (event.type) {
        case "request-id":
          requestId = event.requestId;
          break;
        case "response-model":
          responseModel = event.model;
          break;
        case "content":
          if (ttftMs === null) ttftMs = elapsedMs(started);
          rawContent += event.delta;
          // 内联思考标签在流未结束时可能只有半截，交给 splitInlineThinking 保留原文。
          request.onDelta?.(splitInlineThinking(rawContent, false).visible);
          break;
        case "reasoning":
          rawReasoning += event.delta;
          carrier = carrier ?? event.carrier;
          request.onReasoning?.(rawReasoning);
          break;
        case "usage":
          usage = event.usage;
          break;
        case "finish":
          finishReason = event.finishReason;
          break;
        case "done":
          sawDone = true;
          // [DONE] 是协议终止事件：立刻退出读取。break 会关闭异步迭代器，使 watched
          // 与底层文本流依次 return（HTTP transport 在 finally 取消 reader），
          // 不再向对端要下一块，也不让空闲计时器把完整回复误判成超时。
          break read;
        case "error":
          throw new ChatUpstreamError(event.message, event.code, event.requestId);
      }
    }
    // 正常 EOF 不等于完整结束：每轮成功必须显式收到 [DONE]。没有它按截断错误返回，
    // 进入下面的 error 分支（保留已收正文/思考/结束原因，usage 为 null，页面显示可重试错误行）。
    if (!sawDone) throw new Error(INCOMPLETE_STREAM_MESSAGE);
  } catch (error) {
    const live = partial();
    // 用户自己停的，哪怕同一刻也触发了超时，按「已停止」算。
    const stoppedByUser = external?.aborted === true;
    const timedOut = stoppedByUser ? null : timeout.current;
    const aborted = stoppedByUser || (timedOut === null && isAbortError(error));
    return {
      status: aborted ? "aborted" : "error",
      content: live.content,
      reasoning: live.reasoning,
      thinkingLabel: null,
      model,
      responseModel,
      requestId,
      ttftMs,
      elapsedMs: elapsedMs(started),
      finishReason,
      sawDone,
      usage: null,
      error: aborted ? null : (timedOut?.message ?? describeChatError(error)),
    };
  } finally {
    disarm();
  }

  const finished = splitInlineThinking(rawContent, true);
  const reasoning = rawReasoning || (finished.hasTag ? finished.thinking : "");
  let resultCarrier: ThinkingCarrier = "none";
  if (rawReasoning) resultCarrier = carrier ?? "reasoning_content";
  else if (finished.hasTag && finished.thinking) resultCarrier = "inline_tag";
  const duration = elapsedMs(started);
  const promptEstimate = messages.reduce(
    (sum, message) => sum + estimateTokens(message.content),
    0,
  );
  return {
    status: "done",
    content: finished.visible,
    reasoning,
    thinkingLabel:
      describeThinking(
        { reasoning_effort: params.reasoning_effort ?? undefined },
        reasoning,
        resultCarrier,
      )?.label ?? null,
    model,
    responseModel,
    requestId,
    ttftMs,
    elapsedMs: duration,
    finishReason,
    sawDone,
    usage: turnUsage({
      usage,
      promptEstimate,
      content: finished.visible,
      ttftMs,
      elapsedMs: duration,
    }),
    error: null,
  };
}
