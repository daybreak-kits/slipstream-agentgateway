import { describe, expect, it } from "vitest";

import { logModelMismatch } from "./mismatch";

describe("模型不一致判定（票 53）", () => {
  it("应答追加已登记且有边界的日期快照后缀不算不一致", () => {
    expect(
      logModelMismatch({
        request_upstream_model: "glm-5.3",
        upstream_model: "glm-5.3-20260101",
      }),
    ).toBeNull();
    expect(
      logModelMismatch({
        request_upstream_model: "gpt-4o-mini",
        upstream_model: "gpt-4o-mini-2026-01-01",
      }),
    ).toBeNull();
  });

  it("同渠道应答追加 internal 后缀不算不一致，含大小写不同的前缀", () => {
    expect(
      logModelMismatch({
        request_upstream_model: "qianxin/deepseek-flash",
        upstream_model: "qianxin/deepseek-flash-internal",
      }),
    ).toBeNull();
    expect(
      logModelMismatch({
        request_upstream_model: "QianXin/DeepSeek-Flash",
        upstream_model: "qianxin/deepseek-flash-internal",
      }),
    ).toBeNull();
    expect(
      logModelMismatch({
        request_upstream_model: "qianxin/deepseek-flash",
        upstream_model: "QianXin/DeepSeek-Flash-Internal",
      }),
    ).toBeNull();
  });

  it("反向（请求带后缀、应答更短）仍按不一致标记", () => {
    expect(
      logModelMismatch({
        request_upstream_model: "qianxin/deepseek-flash-internal",
        upstream_model: "qianxin/deepseek-flash",
      }),
    ).toEqual({
      requested: "qianxin/deepseek-flash-internal",
      responded: "qianxin/deepseek-flash",
    });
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
    expect(
      logModelMismatch({
        request_upstream_model: "glm-5.3",
        upstream_model: "glm-4.5",
      }),
    ).toEqual({ requested: "glm-5.3", responded: "glm-4.5" });
    expect(
      logModelMismatch({
        request_upstream_model: "qianxin/deepseek-flash",
        upstream_model: "qianxin/deepseek-chat",
      }),
    ).toEqual({
      requested: "qianxin/deepseek-flash",
      responded: "qianxin/deepseek-chat",
    });
  });
});

describe("F33：只豁免有边界、可证明等价的别名后缀", () => {
  it.each([
    ["gpt-4", "gpt-4o"],
    ["gpt-4o", "gpt-4o-mini"],
    ["glm-4", "glm-4.5"],
    ["deepseek-chat", "deepseek-chat-v3"],
    ["qwen2.5", "qwen2.5-coder"],
    ["qianxin/deepseek-flash", "qianxin/deepseek-flash-v2"],
    ["glm-5.3", "glm-5.3-internal2"],
    ["glm-5.3", "glm-5.3-202601019"],
    ["glm-5.3", "glm-5.3-26-01-01"],
  ])("不同版本或未登记后缀必须报不一致：%s → %s", (requested, responded) => {
    expect(
      logModelMismatch({ request_upstream_model: requested, upstream_model: responded }),
    ).toEqual({ requested, responded });
  });

  it.each([
    ["glm-5.3", "glm-5.3-20260101"],
    ["gpt-4o-mini", "gpt-4o-mini-2026-01-01"],
    ["qianxin/deepseek-flash", "qianxin/deepseek-flash-internal"],
    ["QianXin/DeepSeek-Flash", "qianxin/deepseek-flash-INTERNAL"],
    ["zai/GLM-5.3", "GLM-5.3-20260101"],
    ["qianxin/deepseek-flash", "qianxin/deepseek-flash_internal"],
    ["glm-5.3", "glm-5.3_20260101"],
  ])("只放行大小写/渠道前缀与已登记的日期快照或 internal 边界后缀：%s → %s", (requested, responded) => {
    expect(
      logModelMismatch({ request_upstream_model: requested, upstream_model: responded }),
    ).toBeNull();
  });
});
