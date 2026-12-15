import { describe, expect, it, vi } from "vitest";

import { ApiError, timeoutError } from "@/lib/control-plane/errors";

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}));
vi.mock("@/lib/notify", () => ({ toast: toastMock }));

import { announceSaveFailed } from "./announce";

describe("保存失败通知（票 141）", () => {
  it("写超时用警示文案，不写「这次没有生效」", () => {
    announceSaveFailed(
      timeoutError("/api/v1/users/u1/balance/adjust", 180_000),
      "超过 180s 未响应",
    );
    expect(toastMock.error).not.toHaveBeenCalled();
    expect(toastMock.warning).toHaveBeenCalledTimes(1);
    const [title, options] = toastMock.warning.mock.calls[0] as [string, { description?: string }];
    expect(title).toBe("请求超时");
    expect(options.description).toBe("服务端可能已生效；请先刷新核对再决定是否重试。");
  });

  it("其余失败仍是「这次没有生效」（回归护栏）", () => {
    announceSaveFailed(new ApiError(500, "internal_error", "数据库被锁"));
    expect(toastMock.error).toHaveBeenCalledWith("这次没有生效", { description: "数据库被锁" });
  });
});
