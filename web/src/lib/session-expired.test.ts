import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SESSION_ENDED_MESSAGE,
  clearSessionEnded,
  notifySessionEnded,
  sessionEndedMessage,
  sessionEndedPending,
  subscribeSessionEnded,
} from "./session-expired";

const SRC = fileURLToPath(new URL("..", import.meta.url));

function read(relative: string): string {
  return readFileSync(SRC + "/" + relative, "utf8");
}

/** 401 广播通道（票 145）：传输层只登记，壳层统一处理。 */

function stubWindow(pathname: string): { assign: ReturnType<typeof vi.fn> } {
  const location = { pathname, search: "", hash: "", assign: vi.fn() };
  vi.stubGlobal("window", { location });
  return { assign: location.assign };
}

beforeEach(() => {
  clearSessionEnded();
});

afterEach(() => {
  clearSessionEnded();
  vi.unstubAllGlobals();
});

describe("会话失效广播（票 145）", () => {
  it("轮询反复拿到 401 只广播一次，不会叠出多个确认框", () => {
    stubWindow("/logs");
    const fired: string[] = [];
    subscribeSessionEnded((event) => fired.push(event.code));

    notifySessionEnded("HTTP_401");
    notifySessionEnded("HTTP_401");
    notifySessionEnded("HTTP_401");

    expect(fired).toEqual(["HTTP_401"]);
    expect(sessionEndedPending()).toEqual({ code: "HTTP_401" });
  });

  it("登录页自己拿到 401 不广播（避免自跳死循环）", () => {
    stubWindow("/login");
    notifySessionEnded("HTTP_401");
    expect(sessionEndedPending()).toBeNull();
  });

  it("失效文案说清原因与下一步，不出现英文错误码", () => {
    const message = sessionEndedMessage();
    expect(message).toBe(SESSION_ENDED_MESSAGE);
    expect(message).toContain("登录状态已失效");
    expect(message).toContain("重新登录");
    expect(message).not.toMatch(/[A-Za-z]{4,}/);
  });

  it("处理完（确认或取消）清空之后，下一次失效还能再广播", () => {
    stubWindow("/users");
    const fired: number[] = [];
    subscribeSessionEnded(() => fired.push(1));
    notifySessionEnded();
    clearSessionEnded();
    notifySessionEnded();
    expect(fired).toHaveLength(2);
  });

  it("退订后不再收到广播", () => {
    stubWindow("/users");
    const fired: number[] = [];
    const unsubscribe = subscribeSessionEnded(() => fired.push(1));
    unsubscribe();
    notifySessionEnded();
    expect(fired).toHaveLength(0);
  });
});

describe("壳层接线（票 145）", () => {
  it("传输层的 401 不再整页跳转，只广播", () => {
    const adapter = read("lib/control-plane/http-adapter.ts");
    expect(adapter).toContain("notifySessionEnded(err.code)");
    expect(adapter).not.toContain("location.assign");
  });

  it("壳层挂载失效守卫，且先过共享脏状态通道再回登录页", () => {
    const guard = read("components/layout/session-expiry-guard.tsx");
    expect(guard).toContain("useRequestLeave()");
    expect(guard).toContain("session=expired");
    expect(read("main.tsx")).toContain("<SessionExpiryGuard />");
  });
});
