import { describe, expect, it } from "vitest";

import { validateAdminBaseUrl } from "./settings-ia";

/**
 * W10 票 01：运营设置页的管理接口地址只收基址。
 *
 * 这个校验必须和服务端一样拒绝 /v1、/api 与完整端点，否则用户能在前端
 * 保存出 /v1/v1 或 /api/api 的路径；空值合法，表示按部署默认回退。
 */
describe("validateAdminBaseUrl", () => {
  it("accepts an empty value as the deployment fallback", () => {
    expect(validateAdminBaseUrl("")).toBeNull();
    expect(validateAdminBaseUrl("   ")).toBeNull();
  });

  it("accepts a base URL with an optional path prefix", () => {
    expect(validateAdminBaseUrl("http://gateway:15000")).toBeNull();
    expect(validateAdminBaseUrl("https://ops.example/slipstream/gateway")).toBeNull();
  });

  it("keeps the shared base URL syntax checks", () => {
    expect(validateAdminBaseUrl("ftp://gateway:15000")).not.toBeNull();
    expect(validateAdminBaseUrl("gateway:15000")).not.toBeNull();
    expect(validateAdminBaseUrl("http://user:pw@gateway:15000")).not.toBeNull();
    expect(validateAdminBaseUrl("http://gateway:15000?x=1")).not.toBeNull();
    expect(validateAdminBaseUrl("http://gateway:15000#top")).not.toBeNull();
  });

  it("refuses a version segment at the end of the path", () => {
    expect(validateAdminBaseUrl("http://gateway:15000/v1")).toContain("基址");
    expect(validateAdminBaseUrl("http://gateway:15000/v1/")).toContain("基址");
    expect(validateAdminBaseUrl("http://gateway:15000/API")).toContain("基址");
    expect(validateAdminBaseUrl("http://gateway:15000/slipstream/api")).toContain("基址");
  });

  it("refuses known complete endpoints, including behind a path prefix", () => {
    for (const bad of [
      "http://gateway:15000/v1/chat/completions",
      "http://gateway:15000/v1/models",
      "http://gateway:15000/v1/embeddings",
      "http://gateway:15000/api/runtime",
      "http://gateway:15000/api/config/effective",
      "http://gateway:15000/slipstream/api/runtime",
    ]) {
      expect(validateAdminBaseUrl(bad), bad).toContain("基址");
    }
  });
});
