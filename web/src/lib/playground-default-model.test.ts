import { describe, expect, it } from "vitest";

import { pickDefaultPlaygroundModel } from "./playground-default-model";

describe("模型试验默认模型（票 226 裁定 1B）", () => {
  const embeddingThenChat = [
    { name: "127-0-0-1-8000/bge-m3", model_type: "embedding" },
    { name: "127-0-0-1-8000/deepseek-v3", model_type: "chat" },
    { name: "claude-3-7-sonnet", model_type: "chat" },
  ];

  it("有 chat 时取第一条 chat，跳过排在前面的 embedding", () => {
    expect(pickDefaultPlaygroundModel(embeddingThenChat)).toBe("127-0-0-1-8000/deepseek-v3");
  });

  it("只有 embedding 时退回第一条", () => {
    expect(pickDefaultPlaygroundModel(embeddingThenChat.slice(0, 1))).toBe(
      "127-0-0-1-8000/bge-m3",
    );
  });

  it("空列表不选", () => {
    expect(pickDefaultPlaygroundModel([])).toBe("");
  });

  it("第一条就是 chat 时直接选它", () => {
    expect(pickDefaultPlaygroundModel(embeddingThenChat.slice(2))).toBe("claude-3-7-sonnet");
  });
});
