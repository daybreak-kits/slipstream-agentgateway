import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { OidcMetadataOut, OidcSettingsOut } from "@/generated/contract";
import { OIDC_SETTINGS_QUERY_KEY } from "@/lib/oidc";

import { OidcSection } from "./oidc-section";

const METADATA: OidcMetadataOut = {
  issuer: "https://idp.example.com",
  authorization_endpoint: "https://idp.example.com/authorize",
  token_endpoint: "https://idp.example.com/token",
  userinfo_endpoint: "https://idp.example.com/userinfo",
  jwks_uri: "https://idp.example.com/jwks",
  token_endpoint_auth_methods_supported: ["client_secret_basic"],
  id_token_signing_alg_values_supported: ["RS256"],
};

const SECTION_SOURCE = readFileSync(new URL("./oidc-section.tsx", import.meta.url), "utf8");

const SETTINGS: OidcSettingsOut = {
  enabled: false,
  issuer: "https://idp.example.com",
  client_id: "slipstream-console",
  has_client_secret: true,
  scopes: "openid profile email",
  redirect_uri: "https://console.example.com/api/v1/auth/oidc/callback",
  tested: false,
  test_ok: false,
  tested_at_ms: null,
  test_error: "",
  metadata: null,
  updated_at_ms: null,
};

function render(
  data: OidcSettingsOut | null,
  canWrite = true,
): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (data !== null) client.setQueryData(OIDC_SETTINGS_QUERY_KEY, data);
  return renderClient(client, canWrite);
}

function renderClient(client: QueryClient, canWrite = true): string {
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(OidcSection, { canWrite }),
    ),
  );
}

function buttonMarkupFor(html: string, label: string): string {
  const end = html.indexOf(label);
  const start = html.lastIndexOf("<button", end);
  return html.slice(start, end);
}

describe("OidcSection 运营设置分区", () => {
  it("加载态显示与表单同形的骨架，不误报未配置", () => {
    const html = render(null);
    expect(html).toContain('data-oidc-state="loading"');
    expect(html).toContain("正在读取单点登录配置");
    expect(html).not.toContain("尚未配置单点登录");
  });

  it("空态说明尚未配置并保留下方首次配置表单", () => {
    const html = render({
      ...SETTINGS,
      issuer: "",
      client_id: "",
      has_client_secret: false,
    });
    expect(html).toContain('data-oidc-state="empty"');
    expect(html).toContain("尚未配置单点登录");
    expect(html).toContain("拉取信息并测试");
    expect(html).toContain("Issuer URL");
    expect(html).toContain("Client ID");
    expect(html).toContain("Client Secret");
    expect(html).toContain("Scopes");
  });

  it("正常态展示回调地址、已保存密钥只写不回显，并说明测试门禁", () => {
    const html = render(SETTINGS);
    expect(html).toContain('data-oidc-state="ready"');
    expect(html).toContain("单点登录（OIDC）");
    expect(html).toContain("配置标准 OIDC 身份提供方");
    expect(html).toContain("身份提供方的 Issuer");
    expect(html).toContain('placeholder="https://idp.example.com"');
    expect(html).toContain("身份提供方应用中的 Client ID");
    expect(html).toContain("在身份提供方的应用配置中把此地址加入回调地址（Redirect URI）");
    expect(html).toContain("https://console.example.com/api/v1/auth/oidc/callback");
    expect(html).toContain("复制回调地址");
    expect(html).toContain("已保存，留空沿用");
    expect(html).toContain("尚未测试");
    expect(html).toContain("启用前必须先用当前草稿通过");
    expect(html).not.toContain("s3cret");
    const secretInput = html.match(/<input[^>]*id="oidc-client-secret"[^>]*>/)?.[0] ?? "";
    expect(secretInput).toContain('type="password"');
    expect(secretInput).toContain('value=""');
    const switchButton = html.match(/<button[^>]*id="oidc-enabled"[^>]*>/)?.[0] ?? "";
    expect(switchButton).toContain("disabled");
  });

  it("测试通过时展示返回的发现文档端点与测试时间", () => {
    const html = render({
      ...SETTINGS,
      enabled: true,
      tested: true,
      test_ok: true,
      tested_at_ms: 1_760_000_000_000,
      metadata: METADATA,
      updated_at_ms: 1_760_000_000_000,
    });
    expect(html).toContain("测试通过");
    expect(html).toContain("测试时间");
    for (const key of [
      "issuer",
      "authorization_endpoint",
      "token_endpoint",
      "userinfo_endpoint",
      "jwks_uri",
    ] as const) {
      expect(html).toContain(key);
      expect(html).toContain(METADATA[key]);
    }
    expect(html).toContain("测试返回的端点信息");
  });

  it("上次测试失败时醒目展示后端 message", () => {
    const html = render({
      ...SETTINGS,
      test_ok: false,
      tested_at_ms: 1_760_000_000_000,
      test_error: "发现文档中的 issuer 与填写值不一致",
    });
    expect(html).toContain("测试未通过");
    expect(html).toContain("发现文档中的 issuer 与填写值不一致");
  });

  it("只读账号可查看配置，但测试与保存按钮都禁用并写明原因", () => {
    const html = render(
      {
        ...SETTINGS,
        tested: true,
        test_ok: true,
        tested_at_ms: 1_760_000_000_000,
        metadata: METADATA,
      },
      false,
    );
    expect(html).toContain("只读查看（缺少 settings:write）");
    expect(html).toContain("不能修改、测试或保存");
    expect(buttonMarkupFor(html, "拉取信息并测试")).toContain("disabled");
    expect(buttonMarkupFor(html, "保存单点登录设置")).toContain("disabled");
    const enabledSwitch = html.match(/<button[^>]*id="oidc-enabled"[^>]*>/)?.[0] ?? "";
    expect(enabledSwitch).toContain("disabled");
  });

  it("接线错误态重试与保存失败错误条（含后端 409 的 message）", () => {
    expect(SECTION_SOURCE).toContain("settingsQuery.isError");
    expect(SECTION_SOURCE).toContain('data-oidc-state="error"');
    expect(SECTION_SOURCE).toContain("describeApiError(settingsQuery.error)");
    expect(SECTION_SOURCE).toContain("onRetry={() => void settingsQuery.refetch()}");
    expect(SECTION_SOURCE).toContain("const saveFeedback = useSaveFeedback(save");
    expect(SECTION_SOURCE).toContain("<SaveFeedback feedback={saveFeedback}");
  });
});
