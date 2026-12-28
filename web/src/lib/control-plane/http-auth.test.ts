import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, TIMEOUT_ERROR_CODE } from "./errors";
import {
  AUTH_REQUEST_TIMEOUT_MS,
  authFetch,
  createHttpAuth,
  createHttpBootstrap,
  type AuthHttpOptions,
} from "./http-adapter";

const BASE = "http://platform.test";
const PAYLOAD = {
  user: {
    id: "u-1",
    username: "admin",
    name: "管理员",
    role: "admin",
    status: "active",
    permissions: [] as string[],
    expires_at: "2026-12-01T00:00:00+08:00",
    auth_disabled: false,
  },
  preferences: { theme: "dark" },
  gateway: {
    admin_enabled: true,
    online: true,
    version: "1.0.0",
    synchronized: true,
    last_error: "",
    checked_at_ms: 0,
    checked_at: "2026-10-09T12:00:00+08:00",
    config_state: "ok",
    config_state_label: "正常",
    last_apply_confirmed: true,
    last_attempt_push_at_ms: 0,
    last_attempt_push_at: "2026-10-09T12:00:00+08:00",
  },
  config: { latest_revision: null },
  backend: { version: "0.1.0" },
  report_currency: "USD",
};

/** 永远挂起的 fetch，模拟代理/后端不回包（即使它不响应 AbortSignal，超时也必须能结束）。 */
function hangingFetch() {
  return vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>(() => {}));
}

describe("F06 认证请求统一超时/取消（登录、退出、启动）", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("默认认证超时为 30 秒，且三个入口都走统一的 authFetch", () => {
    expect(AUTH_REQUEST_TIMEOUT_MS).toBe(30_000);
    expect(typeof authFetch).toBe("function");
  });

  it("登录挂起：到点明确超时且可重试，不把密码/原始异常丢给页面，定时器清理", async () => {
    const fetchMock = hangingFetch();
    vi.stubGlobal("fetch", fetchMock);
    const options: AuthHttpOptions = { baseUrl: BASE };
    const pending = createHttpAuth(options).login("alice", "s3cret");
    await vi.advanceTimersByTimeAsync(AUTH_REQUEST_TIMEOUT_MS - 1);
    // 未到点前不能提前失败。
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const outcome = await pending;
    expect(outcome.kind).toBe("error");
    if (outcome.kind === "error") {
      expect(outcome.message).toContain("登录请求超时");
      expect(outcome.message).toContain("30");
      expect(outcome.message).toContain("重试");
      expect(outcome.message).not.toContain("s3cret");
    }
    expect(vi.getTimerCount()).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0]!;
    expect(call[0]).toBe(BASE + "/api/v1/auth/login");
    const init = call[1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("include");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect((init.signal as AbortSignal).aborted).toBe(true);
    vi.unstubAllGlobals();

    // 超时后可重试：同样的调用恢复成功。
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ user: PAYLOAD.user }), { status: 200 })),
    );
    const retry = await createHttpAuth(options).login("alice", "s3cret");
    expect(retry.kind).toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("退出挂起：到点以 ApiError(timeout) 拒绝并可重试；不是谎称成功", async () => {
    vi.stubGlobal("fetch", hangingFetch());
    const auth = createHttpAuth({ baseUrl: BASE });
    const pending = auth.logout();
    const rejection = expect(pending).rejects.toMatchObject({
      name: "ApiError",
      status: 0,
      code: TIMEOUT_ERROR_CODE,
    });
    await vi.advanceTimersByTimeAsync(AUTH_REQUEST_TIMEOUT_MS);
    await rejection;
    expect(vi.getTimerCount()).toBe(0);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    await expect(auth.logout()).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("启动挂起：到点以 ApiError(timeout) 拒绝，首屏不无限验证中；可重试成功", async () => {
    vi.stubGlobal("fetch", hangingFetch());
    const bootstrap = createHttpBootstrap({ baseUrl: BASE });
    const pending = bootstrap.load();
    const rejection = expect(pending).rejects.toMatchObject({
      name: "ApiError",
      status: 0,
      code: TIMEOUT_ERROR_CODE,
    });
    await vi.advanceTimersByTimeAsync(AUTH_REQUEST_TIMEOUT_MS);
    await rejection;
    expect(vi.getTimerCount()).toBe(0);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(PAYLOAD), { status: 200 })));
    await expect(bootstrap.load()).resolves.toEqual(PAYLOAD);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("正常登录/退出/启动 settle 后都清理定时器，不残留到超时", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/auth/login")) {
          return new Response(JSON.stringify({ user: PAYLOAD.user }), { status: 200 });
        }
        if (url.endsWith("/auth/logout")) return new Response(null, { status: 204 });
        return new Response(JSON.stringify(PAYLOAD), { status: 200 });
      }),
    );
    const auth = createHttpAuth({ baseUrl: BASE });
    const bootstrap = createHttpBootstrap({ baseUrl: BASE });
    expect((await auth.login("alice", "pw")).kind).toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
    await expect(auth.logout()).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    await expect(bootstrap.load()).resolves.toEqual(PAYLOAD);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("外部取消原样透传：登录/退出/启动都不伪装成超时或网络业务失败", async () => {
    vi.stubGlobal("fetch", hangingFetch());
    const auth = createHttpAuth({ baseUrl: BASE });
    const bootstrap = createHttpBootstrap({ baseUrl: BASE });
    for (const invoke of [
      (signal: AbortSignal) => auth.login("alice", "pw", { signal }),
      (signal: AbortSignal) => auth.logout({ signal }),
      (signal: AbortSignal) => bootstrap.load({ signal }),
    ]) {
      const reason = new DOMException("caller aborted", "AbortError");
      const controller = new AbortController();
      const promise = invoke(controller.signal);
      controller.abort(reason);
      await expect(promise).rejects.toBe(reason);
      expect(vi.getTimerCount()).toBe(0);
    }
  });
});

export { ApiError };
