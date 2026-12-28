import { afterEach, describe, expect, it, vi } from "vitest";

import type { PlaygroundMessage } from "@/lib/playground";

import { PLAYGROUND_SESSIONS_KEY, type PlaygroundSession, type SessionState } from "./sessions";
import { PLAYGROUND_SAVE_DEBOUNCE_MS, createSessionPersistence } from "./session-persistence";

function memoryStorage() {
  let raw: string | null = null;
  const setItem = vi.fn((key: string, value: string) => {
    if (key !== PLAYGROUND_SESSIONS_KEY) throw new Error("unexpected storage key");
    raw = value;
  });
  return { storage: { getItem: vi.fn(() => raw), setItem }, raw: () => raw };
}

function stateOf(
  content: string,
  options: { streaming?: boolean; title?: string; userId?: string; assistantId?: string } = {},
): SessionState {
  const user: PlaygroundMessage = {
    id: options.userId ?? "u1",
    role: "user",
    content: "保留这条用户消息",
    createdAt: 1,
  };
  const assistant: PlaygroundMessage = {
    id: options.assistantId ?? "a1",
    role: "assistant",
    content,
    createdAt: 2,
    streaming: options.streaming,
  };
  const session: PlaygroundSession = {
    id: "s1",
    title: options.title ?? "新会话",
    createdAt: 1,
    updatedAt: 2,
    messages: [user, assistant],
  };
  return { sessions: [session], activeId: session.id };
}

function storedState(storage: { getItem(key: string): string | null }) {
  const raw = storage.getItem(PLAYGROUND_SESSIONS_KEY);
  expect(raw).toBeTruthy();
  return JSON.parse(raw ?? "{}") as {
    activeId: string;
    sessions: Array<{
      title: string;
      messages: Array<{ role: string; content: string; streaming?: boolean; stopped?: boolean }>;
    }>;
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("F10 本地会话持久化控制器：350ms 去抖 + 卸载同步 flush", () => {
  it("正常驻留仍是去抖保存：350ms 内连续更新只写一次且总是最新快照", async () => {
    vi.useFakeTimers();
    const { storage, raw } = memoryStorage();
    vi.stubGlobal("window", { localStorage: storage });
    const status = vi.fn();
    const persistence = createSessionPersistence({ onStatusChange: status });

    persistence.update(stateOf("第一段", { streaming: true }));
    await vi.advanceTimersByTimeAsync(200);
    persistence.update(stateOf("第一段+第二段", { streaming: true }));
    await vi.advanceTimersByTimeAsync(PLAYGROUND_SAVE_DEBOUNCE_MS - 1);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(raw()).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenLastCalledWith(null);
    const saved = storedState(storage);
    expect(saved.activeId).toBe("s1");
    expect(saved.sessions[0]?.messages[0]).toMatchObject({
      role: "user",
      content: "保留这条用户消息",
    });
    expect(saved.sessions[0]?.messages[1]).toMatchObject({
      content: "第一段+第二段",
      streaming: false,
      stopped: true,
    });
  });

  it("流式半截尚未满 350ms 就卸载：同步 flush 最新已收正文并标 stopped，不调用 setState 型回调", async () => {
    vi.useFakeTimers();
    const { storage } = memoryStorage();
    vi.stubGlobal("window", { localStorage: storage });
    const status = vi.fn();
    const persistence = createSessionPersistence({ onStatusChange: status });

    persistence.update(stateOf("较旧片段", { streaming: true }));
    await vi.advanceTimersByTimeAsync(100);
    persistence.update(stateOf("最终已收到的半截回复", { streaming: true }));
    await vi.advanceTimersByTimeAsync(100);
    expect(storage.setItem).not.toHaveBeenCalled();

    persistence.dispose();
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
    const saved = storedState(storage);
    expect(saved.sessions[0]?.messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
    ]);
    expect(saved.sessions[0]?.messages[1]).toMatchObject({
      content: "最终已收到的半截回复",
      streaming: false,
      stopped: true,
    });
    // 取消后的旧 timer 不可再写第二次。
    await vi.advanceTimersByTimeAsync(1_000);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
  });

  it("完整回复/仅改名在去抖窗内卸载：保存最终全文与标题，不误标 stopped", async () => {
    vi.useFakeTimers();
    const { storage } = memoryStorage();
    vi.stubGlobal("window", { localStorage: storage });
    const status = vi.fn();
    const persistence = createSessionPersistence({ onStatusChange: status });

    persistence.update(stateOf("较早内容", { streaming: false }));
    await vi.advanceTimersByTimeAsync(350);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenLastCalledWith(null);
    status.mockClear();
    persistence.update(stateOf("最终完整回复", { streaming: false, title: "刚改的标题" }));
    persistence.dispose();
    expect(storage.setItem).toHaveBeenCalledTimes(2);
    expect(status).not.toHaveBeenCalled();
    const saved = storedState(storage);
    expect(saved.sessions[0]?.title).toBe("刚改的标题");
    expect(saved.sessions[0]?.messages[1]).toMatchObject({
      content: "最终完整回复",
      streaming: false,
    });
    expect(saved.sessions[0]?.messages[1]?.stopped).not.toBe(true);
  });
});
