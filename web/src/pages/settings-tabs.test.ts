import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { opsSettingsSectionPath, settingsSectionPath } from "@/lib/settings-ia";

import { OpsSettingsTabs } from "./ops_settings";
import { SettingsTabs } from "./settings";

/** 页签条用 useNavigate 改写地址，SSR 渲染时补路由上下文（node 环境没有 jsdom）。 */
function renderTabs(node: ReturnType<typeof createElement>): string {
  return renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ["/"] }, node));
}

const tabCount = (html: string) => (html.match(/role="tab"/g) ?? []).length;

describe("用户设置子导航改用统一页签原语（票 96，规范 8.2 / G-12）", () => {
  it("三个页签、固定一行、选中项由地址决定", () => {
    const html = renderTabs(createElement(SettingsTabs, { activeKey: "theme" }));
    expect(html).toContain('aria-label="用户设置子导航"');
    expect(html).toContain('role="tablist"');
    expect(tabCount(html)).toBe(3);
    expect(html).toContain("flex-nowrap");
    expect(html).not.toContain("flex-wrap");
    expect(html.match(/data-state="active"/g) ?? []).toHaveLength(1);
    expect(html).toContain('title="主题"');
  });

  it("页签换的地址不变：仍是 /settings/:section", () => {
    expect(settingsSectionPath("profile")).toBe("/settings/profile");
    expect(settingsSectionPath("theme")).toBe("/settings/theme");
    expect(settingsSectionPath("spend")).toBe("/settings/spend");
  });
});

describe("运营设置子导航改用统一页签原语（票 96，规范 8.2 / G-12）", () => {
  it("五个页签、固定一行、选中项由地址决定", () => {
    const html = renderTabs(createElement(OpsSettingsTabs, { activeKey: "fx" }));
    expect(html).toContain('aria-label="运营设置子导航"');
    expect(html).toContain('role="tablist"');
    expect(tabCount(html)).toBe(5);
    expect(html).toContain("flex-nowrap");
    expect(html).not.toContain("flex-wrap");
    expect(html.match(/data-state="active"/g) ?? []).toHaveLength(1);
    expect(html).toContain('title="汇率"');
    expect(html).toContain('title="单点登录"');
  });

  it("页签换的地址不变：仍是 /ops-settings/:section", () => {
    expect(opsSettingsSectionPath("connection")).toBe("/ops-settings/connection");
    expect(opsSettingsSectionPath("system")).toBe("/ops-settings/system");
    expect(opsSettingsSectionPath("fx")).toBe("/ops-settings/fx");
    expect(opsSettingsSectionPath("runtime")).toBe("/ops-settings/runtime");
    expect(opsSettingsSectionPath("oidc")).toBe("/ops-settings/oidc");
  });
});
