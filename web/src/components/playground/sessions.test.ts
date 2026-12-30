import { afterEach, describe, expect, it, vi } from "vitest";

import type { PlaygroundMessage } from "@/lib/playground";

import { createSessionPersistence, PLAYGROUND_SAVE_DEBOUNCE_MS } from "./session-persistence";
import {
  clearSessionDescription,
  PLAYGROUND_SESSIONS_KEY,
  saveSessionState,
  type PlaygroundSession,
  type SessionState,
} from "./sessions";

const message: PlaygroundMessage = {
  id: "u1",
  role: "user",
  content: "本地保存测试",
  createdAt: 1,
};

const session: PlaygroundSession = {
  id: "s1",
  title: "新会话",
  createdAt: 1,
  updatedAt: 2,
  messages: [message],
};

const state: SessionState = { sessions: [session], activeId: session.id };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("F12 saveSessionState 不再吞掉本地存储失败", () => {
  it("写入成功返回 {ok:true} 且内容可读", () => {
    let raw: string | null = null;
    const localStorage = {
      getItem: vi.fn(() => raw),
      setItem: vi.fn((_key: string, value: string) => {
        raw = value;
      }),
    };
    vi.stubGlobal("window", { localStorage });

    expect(saveSessionState(state)).toEqual({ ok: true });
    expect(localStorage.setItem).toHaveBeenCalledWith(
      PLAYGROUND_SESSIONS_KEY,
      expect.stringContaining("本地保存测试"),
    );
  });

  it("QuotaExceededError：返回可判定 quota 失败，不抛异常", () => {
    const localStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(() => {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }),
    };
    vi.stubGlobal("window", { localStorage });
    expect(saveSessionState(state)).toEqual({ ok: false, reason: "quota" });
    expect(localStorage.setItem).toHaveBeenCalledTimes(1);
  });

  it("SecurityError：setItem 拒绝或 localStorage getter 被禁用都返回 security", () => {
    const rejecting = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(() => {
        throw new DOMException("The operation is insecure.", "SecurityError");
      }),
    };
    vi.stubGlobal("window", { localStorage: rejecting });
    expect(saveSessionState(state)).toEqual({ ok: false, reason: "security" });

    const deniedWindow: { localStorage?: unknown } = {};
    Object.defineProperty(deniedWindow, "localStorage", {
      get() {
        throw new DOMException("Storage is disabled.", "SecurityError");
      },
    });
    vi.stubGlobal("window", deniedWindow);
    expect(saveSessionState(state)).toEqual({ ok: false, reason: "security" });
  });

  it("未知写入错误如实归类 unknown，不冒充成功", () => {
    vi.stubGlobal("window", {
      localStorage: {
        getItem: vi.fn(() => null),
        setItem: vi.fn(() => {
          throw new Error("storage backend unavailable");
        }),
      },
    });
    expect(saveSessionState(state)).toEqual({ ok: false, reason: "unknown" });
  });
});

describe("F12 持久化控制器：失败可重试，恢复后清除告警；卸载失败不 setState", () => {
  it("先配额失败→状态回调 quota→空间恢复重试成功→回调清空并真正落盘", async () => {
    vi.useFakeTimers();
    let failed = true;
    let raw: string | null = null;
    const localStorage = {
      getItem: vi.fn(() => raw),
      setItem: vi.fn((_key: string, value: string) => {
        if (failed) throw new DOMException("quota full", "QuotaExceededError");
        raw = value;
      }),
    };
    vi.stubGlobal("window", { localStorage });
    const onStatusChange = vi.fn();
    const persistence = createSessionPersistence({ onStatusChange });
    persistence.update(state);
    await vi.advanceTimersByTimeAsync(PLAYGROUND_SAVE_DEBOUNCE_MS);

    expect(localStorage.setItem).toHaveBeenCalledTimes(1);
    expect(onStatusChange).toHaveBeenLastCalledWith("quota");
    expect(raw).toBeNull();

    failed = false;
    expect(persistence.retry()).toEqual({ ok: true });
    expect(localStorage.setItem).toHaveBeenCalledTimes(2);
    expect(onStatusChange).toHaveBeenLastCalledWith(null);
    expect(raw).toContain("本地保存测试");
    // 已恢复后卸载不再重复写，也不回调 setState。
    onStatusChange.mockClear();
    persistence.dispose();
    expect(localStorage.setItem).toHaveBeenCalledTimes(2);
    expect(onStatusChange).not.toHaveBeenCalled();
  });

  it("卸载 flush 仍失败：不回调 onStatusChange/不触发 React 状态更新，也不抛错", async () => {
    vi.useFakeTimers();
    const localStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(() => {
        throw new DOMException("Storage is disabled.", "SecurityError");
      }),
    };
    vi.stubGlobal("window", { localStorage });
    const onStatusChange = vi.fn();
    const persistence = createSessionPersistence({ onStatusChange });
    persistence.update(state);
    await vi.advanceTimersByTimeAsync(100);
    expect(() => persistence.dispose()).not.toThrow();
    expect(localStorage.setItem).toHaveBeenCalledTimes(1);
    expect(onStatusChange).not.toHaveBeenCalled();
  });
});

describe("P-03 清空会话确认必须如实列出同时丢弃的未发送内容", () => {
  it("没有未发送正文与附件时保留原说明", () => {
    expect(clearSessionDescription(3, 0, 0)).toBe(
      "将永久删除该会话中的 3 条消息，并把标题恢复为「新会话」；本浏览器中已保存的聊天记录无法恢复。",
    );
  });

  it("有未发送正文和待发附件时精准给出字符数与附件数量，并声明不可恢复", () => {
    const text = clearSessionDescription(2, 5, 2);
    expect(text).toContain("永久删除该会话中的 2 条消息");
    expect(text).toContain("标题恢复为「新会话」");
    expect(text).toContain("同时丢弃输入框中的尚未发送的正文（5 个字符）和 2 个待发送附件");
    expect(text).toContain("聊天记录与未发送内容均无法恢复");
  });

  it("只有待发附件时明确附件数量，不虚报正文", () => {
    const text = clearSessionDescription(1, 0, 3);
    expect(text).toContain("同时丢弃输入框中的 3 个待发送附件");
    expect(text).not.toContain("正文（");
    expect(text).toContain("聊天记录与未发送内容均无法恢复");
  });
});
