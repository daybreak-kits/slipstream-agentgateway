import { afterEach, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
  notifySessionEnded: vi.fn(),
}));
vi.mock("@/lib/notify", () => ({ toast: spies.toast }));
vi.mock("@/lib/session-expired", () => ({ notifySessionEnded: spies.notifySessionEnded }));

import { announceSaveFailed } from "@/lib/save-feedback/announce";
import { SAVE_UNCERTAIN_TEXT } from "@/lib/save-feedback/state";
import { ApiError } from "./errors";
import { createHttpRequester } from "./http-adapter";

async function writeFailure(
  respond: () => Promise<Response> | Response,
  options: { path?: string; timeoutMs?: number } = {},
): Promise<unknown> {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => respond()),
  );
  return createHttpRequester({ baseUrl: "" })({
    method: "POST",
    path: options.path ?? "/api/v1/users/u1/balance/topup",
    body: { amount_micro: 1 },
    ...(options.timeoutMs !== undefined ? { options: { timeoutMs: options.timeoutMs } } : {}),
  }).catch((error: unknown) => error);
}

function allToastCalls(): Array<[string, string, unknown]> {
  return [
    ...spies.toast.error.mock.calls.map(
      (call) => ["error", call[0], call[1]] as [string, string, unknown],
    ),
    ...spies.toast.warning.mock.calls.map(
      (call) => ["warning", call[0], call[1]] as [string, string, unknown],
    ),
  ];
}

describe("F04 一个写失败只有一个反馈所有者", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("4xx 校验失败：传输层静默抛出，调用层 announceSaveFailed 只弹一次错误，文案用可读原因", async () => {
    const error = await writeFailure(
      () =>
        new Response(JSON.stringify({ code: "VALIDATION_ERROR", message: "金额必须大于 0" }), {
          status: 422,
        }),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(422);
    // 传输层不再抢弹 toast：页面可自行内联或由调用方统一通知。
    expect(allToastCalls()).toEqual([]);
    expect(spies.notifySessionEnded).not.toHaveBeenCalled();

    announceSaveFailed(error);
    expect(allToastCalls()).toHaveLength(1);
    expect(spies.toast.error).toHaveBeenCalledWith("这次没有生效", {
      description: "金额必须大于 0",
    });
    expect(spies.toast.warning).not.toHaveBeenCalled();
  });

  it("409 冲突：传输层静默，由发起动作的调用方只报一次；不产生双重错误/通知", async () => {
    const error = await writeFailure(
      () =>
        new Response(
          JSON.stringify({
            code: "CONFLICT",
            message: "版本号已过期",
            details: { latest_version: 7, updated_at_ms: 1710000000000 },
          }),
          { status: 409 },
        ),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(allToastCalls()).toEqual([]);
    announceSaveFailed(error);
    expect(allToastCalls()).toHaveLength(1);
    expect(spies.toast.error).toHaveBeenCalledWith("这次没有生效", { description: "版本号已过期" });
    expect(spies.notifySessionEnded).not.toHaveBeenCalled();
  });

  it("500：传输层静默，调用层只弹一次「这次没有生效」", async () => {
    const error = await writeFailure(
      () =>
        new Response(JSON.stringify({ code: "INTERNAL", message: "数据库被锁" }), { status: 500 }),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(allToastCalls()).toEqual([]);
    announceSaveFailed(error);
    expect(allToastCalls()).toHaveLength(1);
    expect(spies.toast.error).toHaveBeenCalledWith("这次没有生效", { description: "数据库被锁" });
  });

  it("timeout：传输层静默，调用层只弹一次 warning「请求超时」+ 结果不确定说明", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
          }),
      ),
    );
    const pending = createHttpRequester({ baseUrl: "" })({
      method: "POST",
      path: "/api/v1/users/u1/balance/topup",
      body: {},
      options: { timeoutMs: 500 },
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(500);
    const error = await pending;
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("timeout");
    expect(allToastCalls()).toEqual([]);
    announceSaveFailed(error);
    expect(allToastCalls()).toHaveLength(1);
    expect(spies.toast.warning).toHaveBeenCalledWith("请求超时", {
      description: SAVE_UNCERTAIN_TEXT,
    });
    expect(spies.toast.error).not.toHaveBeenCalled();
  });

  it("network_error：传输层静默，调用层只弹一次 warning「连接中断，结果不确定」", async () => {
    const error = await writeFailure(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("network_error");
    expect(allToastCalls()).toEqual([]);
    announceSaveFailed(error);
    expect(allToastCalls()).toHaveLength(1);
    expect(spies.toast.warning).toHaveBeenCalledWith("连接中断，结果不确定", {
      description: SAVE_UNCERTAIN_TEXT,
    });
    expect(spies.toast.error).not.toHaveBeenCalled();
  });

  it("2xx 响应体丢失：传输层静默，调用层只弹一次 warning「响应丢失，结果不确定」", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new TypeError("body terminated");
        },
      })),
    );
    const error = await createHttpRequester({ baseUrl: "" })({
      method: "POST",
      path: "/api/v1/users/u1/balance/adjust",
      body: {},
    }).catch((err: unknown) => err);
    expect((error as ApiError).code).toBe("response_lost");
    expect(allToastCalls()).toEqual([]);
    announceSaveFailed(error);
    expect(allToastCalls()).toHaveLength(1);
    expect(spies.toast.warning).toHaveBeenCalledWith("响应丢失，结果不确定", {
      description: SAVE_UNCERTAIN_TEXT,
    });
  });

  it("同一个错误对象被传输层与调用层重复上报也只产生一次 toast（认领幂等）", async () => {
    const error = await writeFailure(
      () =>
        new Response(JSON.stringify({ code: "INTERNAL", message: "数据库被锁" }), { status: 500 }),
    );
    announceSaveFailed(error);
    announceSaveFailed(error);
    expect(allToastCalls()).toHaveLength(1);
  });

  it("401 仍保留会话失效广播；查询失败交还带状态码与原因的 ApiError，两者都不由传输层弹 toast", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: "UNAUTHORIZED", message: "会话失效" }), {
            status: 401,
          }),
      ),
    );
    const error = await createHttpRequester({ baseUrl: "" })({
      method: "POST",
      path: "/api/v1/users/u1/balance/topup",
      body: {},
    }).catch((err: unknown) => err);
    expect((error as ApiError).status).toBe(401);
    expect(spies.notifySessionEnded).toHaveBeenCalledTimes(1);
    expect(allToastCalls()).toEqual([]);

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: "INTERNAL", message: "查询失败原因" }), {
            status: 500,
          }),
      ),
    );
    const readError = await createHttpRequester({ baseUrl: "" })({
      method: "GET",
      path: "/api/v1/logs",
    }).catch((err: unknown) => err);
    expect(readError).toBeInstanceOf(ApiError);
    expect(readError).toMatchObject({ status: 500, code: "INTERNAL", message: "查询失败原因" });
    expect(spies.notifySessionEnded).toHaveBeenCalledTimes(1);
    expect(allToastCalls()).toEqual([]);
  });
});
