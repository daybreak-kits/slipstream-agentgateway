import { describe, expect, it } from "vitest";

import {
  parsePlaygroundHistory,
  serializePlaygroundHistory,
  type PlaygroundMessage,
} from "./playground";

function assistant(overrides: Partial<PlaygroundMessage> = {}): PlaygroundMessage {
  return { id: "m1", role: "assistant", content: "半截", createdAt: 1, ...overrides };
}

describe("模型试验本地记录（票 173）：离开页面后不回放僵尸流", () => {
  it("落盘时仍在流式接收的回复记为已停止：流不续传，回来不能看着像正常完成", () => {
    const raw = serializePlaygroundHistory([assistant({ streaming: true })]);
    const [saved] = parsePlaygroundHistory(raw);
    expect(saved?.streaming).toBe(false);
    expect(saved?.stopped).toBe(true);
  });

  it("正常完成的回复不受影响：没有已停止标记", () => {
    const raw = serializePlaygroundHistory([
      assistant({ content: "整段", requestId: "req_1", usage: undefined }),
    ]);
    const [saved] = parsePlaygroundHistory(raw);
    expect(saved?.stopped).toBeUndefined();
    expect(saved?.content).toBe("整段");
  });
});
