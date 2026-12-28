import { describe, expect, it } from "vitest";

import { parseSseEvents, interpretSseData, type ChatEvent } from "./sse";
import {
  deltaReasoning,
  deltaText,
  describeThinking,
  extractThinkingFromMessage,
  splitContentParts,
  splitInlineThinking,
} from "./thinking";
import { buildUsage, estimateTokens, normalizeUsage } from "./usage";

function frame(payload: unknown): string {
  return "data: " + JSON.stringify(payload) + "\n\n";
}

async function collect(chunks: string[]): Promise<ChatEvent[]> {
  async function* source() {
    for (const chunk of chunks) yield chunk;
  }
  const events: ChatEvent[] = [];
  for await (const event of parseSseEvents(source())) events.push(event);
  return events;
}

describe("SSE 解析：事件集覆盖 content/reasoning/usage/finish/done/error", () => {
  it("完整帧序列 → 事件序列（request-id/content/usage/finish/done）", async () => {
    const events = await collect([
      frame({ id: "req_1", choices: [{ index: 0, delta: { content: "你" } }] }),
      frame({ id: "req_1", choices: [{ index: 0, delta: { content: "好" } }] }),
      frame({
        id: "req_1",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      }),
      "data: [DONE]\n\n",
    ]);
    expect(events).toEqual([
      { type: "request-id", requestId: "req_1" },
      { type: "content", delta: "你" },
      { type: "request-id", requestId: "req_1" },
      { type: "content", delta: "好" },
      { type: "request-id", requestId: "req_1" },
      { type: "finish", finishReason: "stop" },
      { type: "usage", usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } },
      { type: "done" },
    ]);
  });

  it("思考载体：reasoning_content → reasoning 事件；正文与思考同帧并存", async () => {
    const events = await collect([
      frame({
        id: "req_2",
        choices: [{ delta: { reasoning_content: "先想", content: "答" } }],
      }),
    ]);
    expect(events).toEqual([
      { type: "request-id", requestId: "req_2" },
      { type: "content", delta: "答" },
      { type: "reasoning", delta: "先想", carrier: "reasoning_content" },
    ]);
  });

  it("跨分片的半帧与 CRLF、多行 data 都按 SSE 规范拼回", async () => {
    const first = 'data: {"id":"req_3","choices":[{"delta":{"content":"跨"';
    const second = "}}]}\n\ndata: [DONE]\n\n";
    const events = await collect([first, second]);
    expect(events).toEqual([
      { type: "request-id", requestId: "req_3" },
      { type: "content", delta: "跨" },
      { type: "done" },
    ]);
    const crlf = await collect([
      'data: {"id":"r","choices":[{"delta":{"content":"x"}}]}\r\n\r\n',
      "data: [DONE]\r\n\r\n",
    ]);
    expect(crlf.map((event) => event.type)).toEqual(["request-id", "content", "done"]);
  });

  it("模型帧 → response-model 事件：请求的公开模型与上游响应模型可区分", async () => {
    const events = await collect([
      frame({ id: "req_4", model: "glm-5.3-flash", choices: [{ delta: { content: "答" } }] }),
    ]);
    expect(events).toEqual([
      { type: "request-id", requestId: "req_4" },
      { type: "response-model", model: "glm-5.3-flash" },
      { type: "content", delta: "答" },
    ]);
    // 没有 model 字段的旧端点不产生该事件。
    expect(interpretSseData(JSON.stringify({ id: "r", choices: [] }))).toEqual([
      { type: "request-id", requestId: "r" },
    ]);
  });

  it("坏 JSON 静默忽略；上游 error 帧转成 error 事件", async () => {
    expect(await collect(["data: {oops}\n\n"])).toEqual([]);
    expect(
      interpretSseData(
        JSON.stringify({ error: { message: "上游炸了", code: "UPSTREAM_500", request_id: "r9" } }),
      ),
    ).toEqual([{ type: "error", message: "上游炸了", code: "UPSTREAM_500", requestId: "r9" }]);
  });
});

describe("thinking：内联标签、载体优先级与标记", () => {
  it("内联 <think> / 全角标签：流式未闭合时内容算思考，半截标签先扣住", () => {
    expect(splitInlineThinking("a<think>b</think>c")).toEqual({
      visible: "ac",
      thinking: "b",
      hasTag: true,
    });
    expect(splitInlineThinking("前＜think＞中")).toEqual({
      visible: "前",
      thinking: "中",
      hasTag: true,
    });
    expect(splitInlineThinking("可见<thi", false)).toEqual({
      visible: "可见",
      thinking: "",
      hasTag: false,
    });
    expect(splitInlineThinking("可见<thi", true).visible).toBe("可见<thi");
  });

  it("F26 成对识别 think / thinking / reasoning（ASCII、全角、混合大小写），多段各自归入思考", () => {
    const cases: Array<[string, string, string]> = [
      ["前<reasoning>理由</reasoning>答", "前答", "理由"],
      ["前<thinking>思路</thinking>答", "前答", "思路"],
      ["前<think>短想</think>答", "前答", "短想"],
      ["前＜reasoning＞全角理由＜/reasoning＞答", "前答", "全角理由"],
      ["A<ReAsOnInG>混合大小写</rEaSoNiNg>B", "AB", "混合大小写"],
      ["A＜THINKING＞全角大写＜/THINKING＞B", "AB", "全角大写"],
      [
        "开头<think>一</think>中<reasoning>二</reasoning>间<thinking>三</thinking>结尾",
        "开头中间结尾",
        "一二三",
      ],
    ];
    for (const [raw, visible, thinking] of cases) {
      expect(splitInlineThinking(raw), raw).toEqual({ visible, thinking, hasTag: true });
    }
    expect(extractThinkingFromMessage({ content: "前<reasoning>想法</reasoning>答案" })).toEqual({
      content: "前答案",
      reasoning: "想法",
      carrier: "inline_tag",
    });
  });

  it("F26 流式 reasoning 逐字到达：半开标签先扣住，思考/闭合标签绝不漏进可见正文", () => {
    const stream = "前<reasoning>先推理再回答</reasoning>后记";
    for (let length = 1; length <= stream.length; length += 1) {
      const partial = splitInlineThinking(stream.slice(0, length), false);
      expect(partial.visible).not.toMatch(/[<>＜＞]|reason|先推|再回|后记</i);
      // 可见部分只能落在思考块前的前缀或闭合后的后缀，不能越过尚未闭合的思考块。
      expect("前".startsWith(partial.visible) || "前后记".startsWith(partial.visible)).toBe(true);
    }
    expect(splitInlineThinking(stream, false)).toEqual({
      visible: "前后记",
      thinking: "先推理再回答",
      hasTag: true,
    });
    // 典型半标签片段：未成完整标签前一律不显示；最终仍不完整才按普通文本放回。
    for (const partialTag of ["<rea", "<reason", "＜rea", "＜REASONING", "<think", "＜thinking"]) {
      expect(splitInlineThinking("可见" + partialTag, false)).toEqual({
        visible: "可见",
        thinking: "",
        hasTag: false,
      });
    }
    expect(splitInlineThinking("可见<reasoning", true).visible).toBe("可见<reasoning");
    expect(splitInlineThinking("前<reasoning>只想一半", false)).toEqual({
      visible: "前",
      thinking: "只想一半",
      hasTag: true,
    });
  });

  it("F26 普通文本不误吞：比较符、近似标签名、未完成近似标签都不进思考", () => {
    for (const plain of [
      "普通文本 < 和 ＞ 都保留",
      "比较 a<b 且 c>d",
      "<thinker>不是标签</thinker>",
      "<reason>不是声明中的标签</reason>",
      "可见<read>",
    ]) {
      expect(splitInlineThinking(plain, false), plain).toEqual({
        visible: plain,
        thinking: "",
        hasTag: false,
      });
    }
  });

  it("content parts 数组：thinking/reasoning part 单收", () => {
    expect(
      splitContentParts([
        { type: "text", text: "正文" },
        { type: "thinking", thinking: "思考" },
        { type: "reasoning", text: "推理" },
        { type: "text", text: "结尾" },
      ]),
    ).toEqual({ text: "正文结尾", thinking: "思考推理" });
    expect(splitContentParts("纯文本")).toEqual({ text: "纯文本", thinking: "" });
    expect(deltaText([{ text: "a" }, { text: "b" }])).toBe("ab");
  });

  it("完整消息归一化优先级：reasoning_content > reasoning > thinking > parts > 标签", () => {
    expect(
      extractThinkingFromMessage({
        reasoning_content: "A",
        reasoning: "B",
        thinking: "C",
        content: "正文",
      }),
    ).toEqual({ content: "正文", reasoning: "A", carrier: "reasoning_content" });
    expect(
      extractThinkingFromMessage({
        reasoning: "B",
        content: [{ type: "thinking", text: "parts" }],
      }),
    ).toEqual({ content: "", reasoning: "B", carrier: "reasoning" });
    expect(extractThinkingFromMessage({ content: [{ type: "thinking", text: "P" }] })).toEqual({
      content: "",
      reasoning: "P",
      carrier: "parts",
    });
    expect(extractThinkingFromMessage({ content: "<think>标签</think>正文" })).toEqual({
      content: "正文",
      reasoning: "标签",
      carrier: "inline_tag",
    });
    expect(extractThinkingFromMessage({ content: "正文" })).toEqual({
      content: "正文",
      reasoning: "",
      carrier: "none",
    });
  });

  it("delta 思考字段按顺序拼接并记录首个载体", () => {
    expect(deltaReasoning({ reasoning_content: "A", reasoning: "B" })).toEqual({
      text: "AB",
      carrier: "reasoning_content",
    });
    expect(deltaReasoning({ thinking: "C" })).toEqual({ text: "C", carrier: "thinking" });
    expect(deltaReasoning({ content: "正文" })).toEqual({ text: "", carrier: null });
  });

  it("思考标记：内联标签优先、按请求参数/实际思考兜底", () => {
    expect(describeThinking({ reasoning_effort: "high" }, "r", "inline_tag")?.label).toBe(
      "think 标签",
    );
    expect(describeThinking({ reasoning_effort: "high" }, "r", "reasoning_content")?.label).toBe(
      "reasoning_effort=high",
    );
    expect(describeThinking({}, "r", "reasoning")).toEqual({ label: "think", source: "think" });
    expect(describeThinking({}, "  ", "none")).toBeNull();
  });
});

describe("usage 归一化", () => {
  it("有 prompt/completion 时补齐 total；只有 total 时不冒充 usage", () => {
    expect(normalizeUsage({ prompt_tokens: 3, completion_tokens: 2 })).toEqual({
      prompt_tokens: 3,
      completion_tokens: 2,
      total_tokens: 5,
    });
    expect(normalizeUsage({ prompt_tokens: 1, completion_tokens: 2, total_tokens: 9 })).toEqual({
      prompt_tokens: 1,
      completion_tokens: 2,
      total_tokens: 9,
    });
    expect(normalizeUsage({ total_tokens: 9 })).toBeNull();
    expect(normalizeUsage(null)).toBeNull();
    expect(normalizeUsage("x")).toBeNull();
  });

  it("估算与展示用量：estimated 标记、total 由分项求和", () => {
    expect(estimateTokens("")).toBe(1);
    expect(estimateTokens("abcd")).toBe(1);
    const usage = buildUsage({
      promptTokens: 3,
      completionTokens: 2,
      ttftMs: 12,
      elapsedMs: 100,
      estimated: true,
    });
    expect(usage).toMatchObject({
      promptTokens: 3,
      completionTokens: 2,
      totalTokens: 5,
      ttftMs: 12,
      elapsedMs: 100,
      throughput: null,
      costUsd: null,
      estimated: true,
    });
  });
});
