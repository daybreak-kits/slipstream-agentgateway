import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { OidcBindingsOut } from "@/generated/contract";
import { OIDC_BINDINGS_QUERY_KEY } from "@/lib/oidc";

import { OidcBindingsSection } from "./oidc-bindings";

const BINDING = {
  id: "oident_01",
  issuer: "https://casdoor.example.com",
  subject: "casdoor-user-very-long-subject-identifier",
  created_at_ms: 1_760_000_000_000,
  last_login_at_ms: null,
};

const BINDINGS_SOURCE = readFileSync(new URL("./oidc-bindings.tsx", import.meta.url), "utf8");

function render(data: OidcBindingsOut | null): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (data !== null) client.setQueryData(OIDC_BINDINGS_QUERY_KEY, data);
  return renderClient(client);
}

function renderClient(client: QueryClient): string {
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(OidcBindingsSection),
    ),
  );
}

function buttonOpeningTagFor(html: string, label: string): string {
  const end = html.lastIndexOf(label);
  const start = html.lastIndexOf("<button", end);
  const tagEnd = html.indexOf(">", start);
  return html.slice(start, tagEnd + 1);
}

describe("OidcBindingsSection 个人设置绑定区域", () => {
  it("加载态显示绑定区骨架", () => {
    const html = render(null);
    expect(html).toContain("单点登录绑定");
    expect(html).toContain('data-oidc-bindings-state="loading"');
    expect(html).toContain("正在读取 Casdoor 绑定列表");
  });

  it("未绑定时显示空态并提供绑定 Casdoor 账号入口", () => {
    const html = render({ provider_enabled: true, bindings: [] });
    expect(html).toContain('data-oidc-bindings-state="empty"');
    expect(html).toContain("还没有绑定 Casdoor 账号");
    expect(html).toContain("绑定 Casdoor 账号");
    expect(buttonOpeningTagFor(html, "绑定 Casdoor 账号")).not.toMatch(/\sdisabled(?:=|\s|>)/);
    expect(html).not.toContain("单点登录未启用");
  });

  it("已绑定时展示状态、issuer、subject 与再绑定入口", () => {
    const html = render({ provider_enabled: true, bindings: [BINDING] });
    expect(html).toContain('data-oidc-bindings-state="ready"');
    expect(html).toContain("已绑定");
    expect(html).toContain(BINDING.issuer);
    expect(html).toContain(BINDING.subject);
    expect(html).toContain('title="' + BINDING.issuer + '"');
    expect(html).toContain('title="' + BINDING.subject + '"');
    expect(html).toContain("尚未通过 Casdoor 登录");
    expect(html).toContain("绑定其他账号");
    expect(buttonOpeningTagFor(html, "绑定其他账号")).not.toMatch(/\sdisabled(?:=|\s|>)/);
  });

  it("单点登录未启用时保留已有绑定，但禁用绑定按钮并写清原因", () => {
    const html = render({ provider_enabled: false, bindings: [BINDING] });
    expect(html).toContain("单点登录未启用");
    expect(html).toContain("管理员尚未启用单点登录（Casdoor / OIDC）");
    expect(html).toContain("已有绑定会保留");
    expect(html).toContain(BINDING.subject);
    const button = buttonOpeningTagFor(html, "绑定其他账号");
    expect(button).toMatch(/\sdisabled(?:=|\s|>)/);
    expect(button).toContain("oidc-bind-disabled-reason");
  });

  it("未启用且没有绑定时仍保留空态，按钮禁用并带同一原因", () => {
    const html = render({ provider_enabled: false, bindings: [] });
    expect(html).toContain('data-oidc-bindings-state="empty"');
    expect(html).toContain("还没有绑定 Casdoor 账号");
    const button = buttonOpeningTagFor(html, "绑定 Casdoor 账号");
    expect(button).toMatch(/\sdisabled(?:=|\s|>)/);
    expect(button).toContain("oidc-bind-disabled-reason");
  });

  it("接线错误态重试、发起失败提示与 pending 后的顶层跳转", () => {
    expect(BINDINGS_SOURCE).toContain("bindings.isError");
    expect(BINDINGS_SOURCE).toContain("describeApiError(bindings.error)");
    expect(BINDINGS_SOURCE).toContain("onRetry={() => void bindings.refetch()}");
    expect(BINDINGS_SOURCE).toContain("describeApiError(startBind.error)");
    expect(BINDINGS_SOURCE).toContain("if (startBind.isPending) return;");
    expect(BINDINGS_SOURCE).toContain("window.location.assign(authorize_url)");
  });
});
