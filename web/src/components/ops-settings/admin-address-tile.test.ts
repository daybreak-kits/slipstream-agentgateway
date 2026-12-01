import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AdminAddressTile, type AdminAddressTileProps } from "./admin-address-tile";

/**
 * W10 票 01：运营设置页的「网关管理接口地址」字段。
 *
 * 只断言页面能表达的事实：字段名与区别说明、只读态、字段级错误；绑定地址
 * （0.0.0.0 / SLIPSTREAM_AG_ADMIN_ADDR）绝不出现。
 */
function props(overrides: Partial<AdminAddressTileProps> = {}): AdminAddressTileProps {
  return {
    value: "http://gateway:15000",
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

function render(overrides: Partial<AdminAddressTileProps> = {}): string {
  return renderToStaticMarkup(createElement(AdminAddressTile, props(overrides)));
}

describe("AdminAddressTile", () => {
  it("shows the field, the dial-vs-bind explanation, and the current value", () => {
    const html = render();

    expect(html).toContain("网关管理接口地址");
    expect(html).toContain("绑定地址");
    expect(html).toContain("公开接入地址");
    expect(html).toContain("自动拼 /api");
    expect(html).toContain("http://gateway:15000");
  });

  it("never renders the deployment bind address or its env name", () => {
    const html = render();

    expect(html).not.toContain("0.0.0.0");
    expect(html).not.toContain("SLIPSTREAM_AG_ADMIN_ADDR");
  });

  it("is read-only without settings:write", () => {
    const html = render({ canWrite: false });

    expect(html).toContain("只读（缺少 settings:write）");
    expect(html).not.toContain(">保存<");
  });

  it("shows the field-level validation error", () => {
    const html = render({ clientError: "只填基址，不能以 /v1 或 /api 结尾；系统会自动拼接 /api" });

    expect(html).toContain("只填基址");
  });
});
