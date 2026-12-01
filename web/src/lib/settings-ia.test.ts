import { describe, expect, it } from "vitest";

import {
  validateAdminBaseUrl,
  validateInternalBaseUrl,
  validatePublicBaseUrl,
} from "./settings-ia";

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

/**
 * W10 票 02：内网接入地址同样只收基址，只是系统拼接的是 /v1。
 * 空值合法 —— 回退链由服务端解析，前端不替它选默认值。
 */
describe("validateInternalBaseUrl", () => {
  it("accepts an empty value as the fallback chain", () => {
    expect(validateInternalBaseUrl("")).toBeNull();
    expect(validateInternalBaseUrl("   ")).toBeNull();
  });

  it("accepts a base URL with an optional path prefix", () => {
    expect(validateInternalBaseUrl("http://gateway.lan:3600")).toBeNull();
    expect(validateInternalBaseUrl("https://gateway.lan/slipstream")).toBeNull();
  });

  it("keeps the shared base URL syntax checks", () => {
    expect(validateInternalBaseUrl("ftp://gateway.lan:3600")).not.toBeNull();
    expect(validateInternalBaseUrl("gateway.lan:3600")).not.toBeNull();
    expect(validateInternalBaseUrl("http://user:pw@gateway.lan:3600")).not.toBeNull();
    expect(validateInternalBaseUrl("http://gateway.lan:3600?x=1")).not.toBeNull();
    expect(validateInternalBaseUrl("http://gateway.lan:3600#top")).not.toBeNull();
  });

  it("refuses a version segment and names the /v1 it would append", () => {
    expect(validateInternalBaseUrl("http://gateway.lan:3600/v1")).toContain("/v1");
    expect(validateInternalBaseUrl("http://gateway.lan:3600/v1/")).toContain("/v1");
    expect(validateInternalBaseUrl("http://gateway.lan:3600/API")).toContain("/v1");
    expect(validateInternalBaseUrl("http://gateway.lan:3600/slipstream/v1")).toContain("/v1");
  });

  it("refuses known complete endpoints, including behind a path prefix", () => {
    for (const bad of [
      "http://gateway.lan:3600/v1/chat/completions",
      "http://gateway.lan:3600/v1/models",
      "http://gateway.lan:3600/v1/embeddings",
      "http://gateway.lan:3600/api/runtime",
      "http://gateway.lan:3600/api/config/effective",
      "http://gateway.lan:3600/slipstream/v1/chat/completions",
    ]) {
      expect(validateInternalBaseUrl(bad), bad).toContain("基址");
    }
  });
});

/**
 * W10 票 03：公开接入地址与内网/管理共用“只填基址”的规则。
 * 留空仍合法（跟随浏览器），但 /v1、/api 与完整端点会在保存前被拦下。
 */
describe("validatePublicBaseUrl", () => {
  it("accepts an empty value as the browser fallback", () => {
    expect(validatePublicBaseUrl("")).toBeNull();
    expect(validatePublicBaseUrl("   ")).toBeNull();
  });

  it("accepts a base URL with an optional path prefix", () => {
    expect(validatePublicBaseUrl("https://api.example.com")).toBeNull();
    expect(validatePublicBaseUrl("https://api.example.com/slipstream")).toBeNull();
  });

  it("keeps the shared base URL syntax checks", () => {
    expect(validatePublicBaseUrl("ftp://api.example.com")).not.toBeNull();
    expect(validatePublicBaseUrl("api.example.com")).not.toBeNull();
    expect(validatePublicBaseUrl("https://user:pw@api.example.com")).not.toBeNull();
    expect(validatePublicBaseUrl("https://api.example.com?x=1")).not.toBeNull();
    expect(validatePublicBaseUrl("https://api.example.com#top")).not.toBeNull();
    expect(validatePublicBaseUrl("https://api.example.com:99999")).not.toBeNull();
  });

  it("refuses a version segment at the end of the path", () => {
    expect(validatePublicBaseUrl("https://api.example.com/v1")).toContain("基址");
    expect(validatePublicBaseUrl("https://api.example.com/v1/")).toContain("基址");
    expect(validatePublicBaseUrl("https://api.example.com/API")).toContain("基址");
    expect(validatePublicBaseUrl("https://api.example.com/slipstream/api")).toContain("基址");
  });

  it("refuses known complete endpoints, including behind a path prefix", () => {
    for (const bad of [
      "https://api.example.com/v1/chat/completions",
      "https://api.example.com/v1/models",
      "https://api.example.com/v1/embeddings",
      "https://api.example.com/api/runtime",
      "https://api.example.com/api/config/effective",
      "https://api.example.com/slipstream/v1/models",
    ]) {
      expect(validatePublicBaseUrl(bad), bad).toContain("基址");
    }
  });
});
