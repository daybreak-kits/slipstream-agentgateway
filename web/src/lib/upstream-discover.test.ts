import { describe, expect, it } from "vitest";

import {
  ApiError,
  NO_HTTP_STATUS,
  TIMEOUT_ERROR_CODE,
} from "./control-plane/errors";
import { discoverFailureCopy } from "./upstream-discover";

describe("获取上游模型的失败文案（票 64：写清原因与下一步）", () => {
  it("无权限说清缺哪个权限、找谁开通", () => {
    const copy = discoverFailureCopy(new ApiError(403, "forbidden", "缺少权限"));

    expect(copy.reason).toContain("没有拉取上游模型的权限");
    expect(copy.reason).toContain("缺少权限");
    expect(copy.next).toContain("维护上游渠道");
    expect(copy.next).toContain("upstreams:write");
  });

  it("登录失效（401）提示重新登录", () => {
    const copy = discoverFailureCopy(new ApiError(401, "unauthorized", "登录状态失效"));

    expect(copy.reason).toContain("登录");
    expect(copy.reason).toContain("登录状态失效");
    expect(copy.next).toContain("重新登录");
  });

  it("上游不存在时回到列表确认，不让人重试到底", () => {
    const copy = discoverFailureCopy(new ApiError(404, "not_found", "upstream not found"));

    expect(copy.reason).toContain("不存在");
    expect(copy.next).toContain("上游列表");
  });

  it("上游不可用（409）先测试连接", () => {
    const copy = discoverFailureCopy(new ApiError(409, "conflict", "上游拒绝"));

    expect(copy.reason).toContain("上游当前不可用");
    expect(copy.next).toContain("测试连接");
  });

  it("请求参数未被接受（422）检查协议风格与输入", () => {
    const copy = discoverFailureCopy(new ApiError(422, "validation_error", "api_style 不合法"));

    expect(copy.reason).toContain("请求参数未被接受");
    expect(copy.reason).toContain("api_style");
    expect(copy.next).toContain("协议风格");
  });

  it("请求过于频繁（429）稍候重试", () => {
    const copy = discoverFailureCopy(new ApiError(429, "rate_limited", "too many requests"));

    expect(copy.reason).toContain("请求过于频繁");
    expect(copy.next).toContain("稍候重试");
  });

  it("5xx 带上 request_id 并提示报障时附上", () => {
    const copy = discoverFailureCopy(
      new ApiError(500, "internal_error", "服务端异常", "req-abc-123"),
    );

    expect(copy.reason).toContain("用户平台暂时失败");
    expect(copy.reason).toContain("（request_id req-abc-123）");
    expect(copy.next).toContain("request_id");
    expect(copy.next).toContain("报障");
  });

  it("5xx 没有 request_id 时不凭空补一个", () => {
    const copy = discoverFailureCopy(new ApiError(503, "unavailable", "服务暂不可用"));

    expect(copy.reason).toContain("用户平台暂时失败");
    expect(copy.reason).not.toContain("request_id");
  });

  it("status 0 且 code 为 timeout 时说清超时与结果不确定", () => {
    const copy = discoverFailureCopy(
      new ApiError(NO_HTTP_STATUS, TIMEOUT_ERROR_CODE, "超过 30s 未响应"),
    );

    expect(copy.reason).toContain("超时");
    expect(copy.reason).toContain("不确定");
    expect(copy.next).toContain("稍后重试");
  });

  it("status 0 非超时时检查浏览器与用户平台网络", () => {
    const copy = discoverFailureCopy(new ApiError(NO_HTTP_STATUS, "network_error", "网络不可达"));

    expect(copy.reason).toContain("无法连接用户平台");
    expect(copy.next).toContain("网络");
  });

  it("未知错误保留原文，并给出可执行的下一步", () => {
    const copy = discoverFailureCopy(new Error("boom"));

    expect(copy.reason).toBe("boom");
    expect(copy.next.length).toBeGreaterThan(0);
  });
});
