import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { PlaygroundUsage } from "@/lib/chat";
import type { PlaygroundMessage } from "@/lib/playground";
import { MessageList } from "./message-list";

function usage(overrides: Partial<PlaygroundUsage> = {}): PlaygroundUsage {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    ttftMs: 0,
    elapsedMs: 0,
    throughput: null,
    costUsd: null,
    estimated: false,
    source: "ledger",
    costMicro: 0,
    chargeMicro: 0,
    currency: "USD",
    ...overrides,
  };
}

function message(overrides: Partial<PlaygroundMessage> = {}): PlaygroundMessage {
  return {
    id: "assistant-1",
    role: "assistant",
    content: "半截回复",
    model: "flagship",
    createdAt: 1,
    ...overrides,
  };
}

function render(messages: PlaygroundMessage[]): string {
  return renderToStaticMarkup(
    createElement(MessageList, {
      messages,
      streamingId: null,
      canSeeCost: true,
      onRetryMessage: () => {},
      onDeleteMessage: () => {},
    }),
  );
}

describe("Playground 用量行：估算 / 未对账 / 已对账三态与账本 0 值", () => {
  it("账本对账成功显示已对账与真实 0 值，不显示估算", () => {
    const html = render([message({ usage: usage() })]);
    expect(html).toContain("输入 0");
    expect(html).toContain("输出 0");
    expect(html).toContain("总计 0");
    expect(html).toContain("TTFT 0ms");
    expect(html).toContain("已对账");
    expect(html).not.toContain("用量估算");
    expect(html).not.toContain("未对账");
  });

  it("字符估算显示用量估算，不冒充已对账", () => {
    const html = render([
      message({
        usage: usage({
          promptTokens: 9,
          completionTokens: 4,
          totalTokens: 13,
          estimated: true,
          source: "estimated",
          ttftMs: 88,
          elapsedMs: 900,
          costMicro: undefined,
          chargeMicro: undefined,
        }),
      }),
    ]);
    expect(html).toContain("用量估算");
    expect(html).not.toContain("已对账");
  });

  it("只有上游 usage、尚未匹配账本时显示未对账，不显示已对账", () => {
    const html = render([
      message({
        usage: usage({
          promptTokens: 10,
          completionTokens: 5,
          totalTokens: 15,
          ttftMs: 50,
          elapsedMs: 600,
          estimated: true,
          source: "upstream",
          costMicro: undefined,
          chargeMicro: undefined,
        }),
      }),
    ]);
    expect(html).toContain("未对账");
    expect(html).not.toContain("已对账");
    expect(html).not.toContain("用量估算");
  });

  it("旧会话缺 source 且 estimated:false 时不冒充已对账", () => {
    const legacy = usage({ estimated: false, source: undefined });
    const html = render([message({ usage: legacy })]);
    expect(html).not.toContain("已对账");
  });
});

describe("Playground 流式/错误消息行：截断不显示完成态，保留内容与重试", () => {
  it("EOF 无 [DONE] 的截断错误保留已收正文、错误原因是可操作文案、带重试按钮且不显示用量成功行", () => {
    const reason = "连接提前中断：没有收到回复结束标记，内容可能不完整，请重试";
    const html = render([message({ content: "半截回复", error: reason, usage: undefined })]);
    expect(html).toContain("半截回复");
    expect(html).toContain(reason);
    expect(html).toContain("重试");
    expect(html).not.toContain("已对账");
    expect(html).not.toContain("生成中");
  });

  it("用户停止保持已停止状态，不显示已对账/生成中", () => {
    const html = render([message({ content: "已收部分", stopped: true, usage: undefined })]);
    expect(html).toContain("已收部分");
    expect(html).toContain("已停止");
    expect(html).not.toContain("生成中");
    expect(html).not.toContain("已对账");
  });
});
