import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notify", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/lib/notification-store", () => ({ pushErrorNotificationOnce: vi.fn() }));

import { ApiError } from "./errors";
import { createHttpBootstrap } from "./http-adapter";

const PAYLOAD = {
  user: {
    id: "u-1",
    username: "admin",
    name: "管理员",
    role: "admin",
    status: "active",
    permissions: ["config:read"],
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
    checked_at_ms: 1_760_000_000_000,
    checked_at: "2026-10-09T12:00:00+08:00",
    config_state: "ok",
    config_state_label: "正常",
    last_apply_confirmed: true,
    last_attempt_push_at_ms: 1_760_000_000_000,
    last_attempt_push_at: "2026-10-09T12:00:00+08:00",
  },
  config: { latest_revision: null },
  backend: { version: "0.1.0" },
};

describe("启动接口 HTTP adapter（票 66 丙-3）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("一次 GET /api/v1/bootstrap，带同源 cookie，原样返回载荷", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(PAYLOAD), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(createHttpBootstrap().load()).resolves.toEqual(PAYLOAD);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/bootstrap",
      expect.objectContaining({ credentials: "include" }),
    );
  });

  it("未登录（401/403）是业务结果：返回 null，不抛错也不当成故障", async () => {
    for (const status of [401, 403]) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response("未登录或会话已失效", { status })));
      await expect(createHttpBootstrap().load()).resolves.toBeNull();
    }
  });

  it("5xx 照常抛 ApiError：首屏不能把「后端挂了」伪装成「没登录」", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: "INTERNAL", message: "服务器内部错误" }), {
            status: 500,
          }),
      ),
    );
    await expect(createHttpBootstrap().load()).rejects.toBeInstanceOf(ApiError);
    await expect(createHttpBootstrap().load()).rejects.toMatchObject({
      status: 500,
      message: "服务器内部错误",
    });
  });

  it("网络不可达归一为 ApiError(status=0)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(createHttpBootstrap().load()).rejects.toMatchObject({ status: 0 });
  });
});
