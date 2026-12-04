import { describe, expect, it } from "vitest";

import { logModelMismatch } from "./mismatch";

describe("模型不一致判定（票 53）", () => {
  it("请求与应答名字不同时给出两个名字", () => {
    expect(
      logModelMismatch({
        request_upstream_model: "glm-5.3",
        upstream_model: "glm-5.3-20260101",
      }),
    ).toEqual({ requested: "glm-5.3", responded: "glm-5.3-20260101" });
  });

  it("日志接口序列化 request_upstream_model 后，两个字段不同即标记", () => {
    expect(
      logModelMismatch({
        request_upstream_model: "gpt-4o-mini",
        upstream_model: "gpt-4o-mini-2026-01-01",
      }),
    ).toEqual({ requested: "gpt-4o-mini", responded: "gpt-4o-mini-2026-01-01" });
  });

  it("名字相同或任一缺失时不标记", () => {
    expect(
      logModelMismatch({ request_upstream_model: "glm-5.3", upstream_model: " glm-5.3 " }),
    ).toBeNull();
    expect(logModelMismatch({ upstream_model: "glm-5.3" })).toBeNull();
    expect(logModelMismatch({ request_upstream_model: "glm-5.3" })).toBeNull();
    expect(logModelMismatch({ request_upstream_model: "", upstream_model: "glm-5.3" })).toBeNull();
  });

  it("只比最后一段：请求带渠道前缀、应答是裸模型名时不算不一致", () => {
    expect(
      logModelMismatch({ request_upstream_model: "cbai/hy4-flash", upstream_model: "hy4-flash" }),
    ).toBeNull();
    expect(
      logModelMismatch({
        request_upstream_model: "abc/cbai/hy4-flash",
        upstream_model: "hy4-flash",
      }),
    ).toBeNull();
    expect(
      logModelMismatch({
        request_upstream_model: "9router/cbcn/hy4-flash",
        upstream_model: "hy4-flash",
      }),
    ).toBeNull();
  });

  it("不分大小写：上游回大小写不同的同名模型不算不一致", () => {
    expect(
      logModelMismatch({
        request_upstream_model: "minimax-m3.1-flash",
        upstream_model: "MiniMax-M3.1-Flash",
      }),
    ).toBeNull();
    expect(
      logModelMismatch({ request_upstream_model: "CBai/HY4-Flash", upstream_model: "hy4-flash" }),
    ).toBeNull();
  });

  it("最后一段不同仍然标记，带前缀也一样", () => {
    expect(
      logModelMismatch({
        request_upstream_model: "cbai/glm-5.3",
        upstream_model: "glm-5.4",
      }),
    ).toEqual({ requested: "cbai/glm-5.3", responded: "glm-5.4" });
  });
});
