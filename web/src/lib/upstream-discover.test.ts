import { describe, expect, it } from "vitest";

import { ApiError } from "./control-plane/errors";
import { discoverFailureCopy } from "./upstream-discover";

describe("获取上游模型的失败文案（票 64：写清原因与下一步）", () => {
  it("无权限说清缺哪个权限、找谁开通", () => {
    const copy = discoverFailureCopy(new ApiError(403, "forbidden", "缺少权限"));

    expect(copy.reason).toContain("没有拉取上游模型的权限");
    expect(copy.reason).toContain("缺少权限");
    expect(copy.next).toContain("upstream_models:write");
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

  it("未知错误保留原文，并给出可执行的下一步", () => {
    const copy = discoverFailureCopy(new Error("boom"));

    expect(copy.reason).toBe("boom");
    expect(copy.next.length).toBeGreaterThan(0);
  });
});
