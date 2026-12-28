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

describe("F29 Playground 单笔账本成本/花费：实际币种、最多 6 位去尾零；估算明确 USD 假设", () => {
  it("CNY 账本成本/花费都用 ¥ 且保留不足一分的小额，不显示 $ 或两位小数归零", () => {
    const html = render([
      message({
        usage: usage({ costMicro: 3_127, chargeMicro: 3_753, currency: "CNY" }),
      }),
    ]);
    expect(html).toContain("成本 ¥0.003127");
    expect(html).toContain("花费 ¥0.003753");
    expect(html).toContain("已对账");
    expect(html).not.toContain("$0.00<");
    expect(html).not.toContain("¥0.00<");
  });

  it("USD 账本 3127 micro 显示 $0.003127；未知币种用实际大写代码前缀", () => {
    const usd = render([
      message({ usage: usage({ costMicro: 3_127, chargeMicro: 3_753, currency: "USD" }) }),
    ]);
    expect(usd).toContain("成本 $0.003127");
    expect(usd).toContain("花费 $0.003753");
    expect(usd).not.toContain("$0.00<");

    const sgd = render([
      message({ usage: usage({ costMicro: 3_127, chargeMicro: 3_753, currency: "sgd" }) }),
    ]);
    expect(sgd).toContain("成本 SGD 0.003127");
    expect(sgd).toContain("花费 SGD 0.003753");
    expect(sgd).not.toContain("USD");
  });

  it("账本真实 0、整分和大额：最多 6 位去尾零并保留千分位，不让旧估算覆盖账本 0", () => {
    const zero = render([
      message({
        usage: usage({
          costMicro: 0,
          chargeMicro: 0,
          costUsd: 0.003,
          currency: "CNY",
        }),
      }),
    ]);
    expect(zero).toContain("成本 ¥0");
    expect(zero).toContain("花费 ¥0");
    expect(zero).not.toContain("成本 ¥0.000000");
    expect(zero).not.toContain("USD 假设");

    const whole = render([
      message({ usage: usage({ costMicro: 25_000, chargeMicro: 50_000, currency: "USD" }) }),
    ]);
    expect(whole).toContain("成本 $0.025");
    expect(whole).toContain("花费 $0.05");
    expect(whole).not.toContain("$0.025000");

    const large = render([
      message({ usage: usage({ costMicro: 1_234_567_890, currency: "USD" }) }),
    ]);
    expect(large).toContain("成本 $1,234.56789");
  });

  it("旧 costUsd 估算：明确标注估算与 USD 假设，美元符号且保留 $0.003，不冒充已对账实际账本", () => {
    const html = render([
      message({
        usage: usage({
          costUsd: 0.003,
          costMicro: undefined,
          chargeMicro: undefined,
          currency: undefined,
          estimated: true,
          source: "estimated",
        }),
      }),
    ]);
    expect(html).toContain("成本估算（按 USD 假设） $0.003");
    expect(html).toContain("用量估算");
    expect(html).not.toContain("已对账");
    expect(html).not.toContain("成本 $0.00");
    expect(html).not.toContain("花费 ");
  });

  it("无任何成本数据时成本仍为 -；有账本花费但币种 CNY 时不套 USD", () => {
    const none = render([
      message({
        usage: usage({
          costMicro: undefined,
          chargeMicro: undefined,
          costUsd: null,
          estimated: true,
          source: "upstream",
        }),
      }),
    ]);
    expect(none).toContain("成本 -");
    expect(none).toContain("未对账");
    expect(none).not.toContain("USD 假设");
    expect(none).not.toContain("花费 ");

    const chargeOnly = render([
      message({
        usage: usage({ costMicro: null, chargeMicro: 3_753, currency: "CNY", source: "ledger" }),
      }),
    ]);
    expect(chargeOnly).toContain("成本 -");
    expect(chargeOnly).toContain("花费 ¥0.003753");
  });
});
