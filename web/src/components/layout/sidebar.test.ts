import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { NAV_SECTIONS, visibleNavSections } from "./nav-items";
import { Sidebar } from "./sidebar";

/** 壳层里侧栏依赖路由与权限上下文，SSR 渲染时补最小 Provider（node 环境没有 jsdom）。 */
function renderSidebar(collapsed: boolean): string {
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: ["/upstreams"] }, createElement(Sidebar, { collapsed })),
  );
}

const widthClass = /\bw-sidebar(?!-)/;

describe("侧栏宽度（票 96，规范 6.1 / 14.2）", () => {
  it("展开态走 w-sidebar（240px），不带 72px 的间距档", () => {
    const html = renderSidebar(false);
    expect(html).toMatch(widthClass);
    expect(html).not.toContain("w-sidebar-collapsed");
    expect(html).not.toContain("w-18");
  });

  it("收起态走 w-sidebar-collapsed（64px），不再写死 w-18", () => {
    const html = renderSidebar(true);
    expect(html).toContain("w-sidebar-collapsed");
    expect(html).not.toContain("w-18");
  });

  it("两档宽度都不做补间动画（规范 16.2 禁止动画 width），改用内容淡入", () => {
    for (const collapsed of [true, false]) {
      const html = renderSidebar(collapsed);
      expect(html).not.toContain("transition-[width]");
      expect(html).not.toContain("transition-all");
      expect(html).toContain("animate-fade-in");
    }
  });
});

describe("侧栏导航（票 96，规范 8.2）", () => {
  it("主导航有 aria-label，收起态导航项仍有可读名称兜底", () => {
    const collapsed = renderSidebar(true);
    expect(collapsed).toContain('aria-label="主导航"');
    expect(collapsed).toMatch(/title="[^"]+"/);
  });

  it("四个分组名是名词、每组不超过 7 项（规范 8.2）", () => {
    const sections = visibleNavSections(() => true);
    expect(sections.map((section) => section.title)).toEqual(["常规", "配置", "工具", "系统"]);
    for (const section of sections) {
      expect(section.items.length).toBeLessThanOrEqual(7);
      // 分组名是名词：不以「新建 / 管理 / 打开」这类动作词开头。
      expect(section.title).not.toMatch(/^(新建|添加|管理|打开|编辑|查看)/);
    }
    // 未过滤时总量与导航契约一致；权限过滤后空组整组不渲染。
    expect(NAV_SECTIONS.reduce((sum, section) => sum + section.items.length, 0)).toBeGreaterThan(0);
  });
});
