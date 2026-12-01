import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { InternalAddressTile, type InternalAddressTileProps } from "./internal-address-tile";

/**
 * W10 票 02：运营设置页的「网关内网接入地址」字段。
 *
 * 断言页面能表达的事实：字段名、/v1 用途、完整回退链、只读态与字段错误；
 * 客户连接信息仍然只有公开地址，内网字段不出现在客户接口。
 */
function props(overrides: Partial<InternalAddressTileProps> = {}): InternalAddressTileProps {
  return {
    value: "http://gateway.lan:3600",
    configured: true,
    canWrite: true,
    dirty: false,
    saving: false,
    clientError: null,
    formError: null,
    conflictError: null,
    onChange: () => undefined,
    onReset: () => undefined,
    onSave: () => undefined,
    onReload: () => undefined,
    ...overrides,
  };
}

function render(overrides: Partial<InternalAddressTileProps> = {}): string {
  return renderToStaticMarkup(createElement(InternalAddressTile, props(overrides)));
}

describe("InternalAddressTile", () => {
  it("shows the field, the /v1 purpose and the fallback chain", () => {
    const html = render();

    expect(html).toContain("网关内网接入地址");
    expect(html).toContain("模型测试");
    expect(html).toContain("模型试验");
    expect(html).toContain("公开接入地址");
    expect(html).toContain("data_plane_base_url");
    expect(html).toContain("本机");
    expect(html).toContain("自动拼 /v1");
    expect(html).toContain("http://gateway.lan:3600");
  });

  it("says customers only ever get the public access address", () => {
    expect(render()).toContain("客户拿到的连接信息仍然只有公开接入地址");
  });

  it("is read-only without settings:write", () => {
    const html = render({ canWrite: false });

    expect(html).toContain("只读（缺少 settings:write）");
    expect(html).not.toContain(">保存<");
  });

  it("shows the field-level validation error", () => {
    const html = render({ clientError: "只填基址，不能以 /v1 或 /api 结尾；系统会自动拼接 /v1" });

    expect(html).toContain("只填基址");
  });
});
