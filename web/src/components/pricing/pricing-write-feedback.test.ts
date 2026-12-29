import { describe, expect, it } from "vitest";

import {
  ApiError,
  networkError,
  responseLostError,
  timeoutError,
} from "@/lib/control-plane/errors";
import { pricingWriteErrorKind } from "@/lib/pricing/document";

/**
 * 价目写反馈分流（FB-04）：只有传输层确认「没拿到完整响应」才是不确定；
 * 收到明确 HTTP 错误仍然是可确定失败，不能把两种状态混成一个“保存失败”。
 */
describe("价目写结果分类（FB-04）", () => {
  it.each([
    ["请求超时", timeoutError("/api/v1/prices/import", 30_000)],
    ["网络断开", networkError("无法连接用户平台 API")],
    ["写响应丢失", responseLostError("/api/v1/prices/import")],
  ])("%s：没有完整响应，归为结果不确定", (_label, error) => {
    expect(pricingWriteErrorKind(error)).toBe("uncertain");
  });

  it("后端明确报告下发状态不一致：同样必须核对，不得归成普通失败", () => {
    const error = new ApiError(502, "APPLY_FAILED", "线上状态待核对", "req-1", {
      state_inconsistent: true,
    });
    expect(pricingWriteErrorKind(error)).toBe("uncertain");
  });

  it.each([
    [422, "validation"],
    [409, "conflict"],
    [500, "failed"],
    [503, "failed"],
    [403, "failed"],
  ] as const)("HTTP %i：收到明确响应，按该状态确定处理", (status, expected) => {
    expect(pricingWriteErrorKind(new ApiError(status, "HTTP_" + status, "服务端明确拒绝"))).toBe(
      expected,
    );
  });

  it("本地 Error 与空错误不误判为不确定", () => {
    expect(pricingWriteErrorKind(new Error("没有可保存的价目改动"))).toBe("failed");
    expect(pricingWriteErrorKind(null)).toBe("none");
    expect(pricingWriteErrorKind(undefined)).toBe("none");
  });
});
