import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { PageErrorFallback } from "./error-boundary";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const source = (relative: string): string => readFileSync(SRC + relative, "utf8");

function renderFallback(error: unknown, page?: string): string {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ["/dashboard"] },
      createElement(PageErrorFallback, { error, page }),
    ),
  );
}

describe("页面级错误边界（票 66 丙-4）", () => {
  it("兜底界面说清是哪一页坏了，并给「重新加载」与「回到首页」两个出口", () => {
    const html = renderFallback(new Error("Cannot read properties of undefined"), "数据看板");
    expect(html).toContain('data-slot="page-error-boundary"');
    expect(html).toContain("「数据看板」渲染失败");
    expect(html).toContain("这一页出错了，侧栏与其它页面还能用");
    expect(html).toContain("重新加载");
    expect(html).toContain("回到首页");
    expect(html).toContain("Cannot read properties of undefined");
  });

  it("不知道页名时退回通用文案（不出现「undefined 渲染失败」）", () => {
    const html = renderFallback(new Error("boom"));
    expect(html).toContain("页面渲染失败");
    expect(html).not.toContain("undefined");
  });

  it("边界挂在每条路由上：页面坏了只坏这一页，壳层不在边界内", () => {
    const app = source("app.tsx");
    expect(app).toContain("<ErrorBoundary key={route.path}");
    // 路由按 layout 分组渲染：public 与 app 两组都过 renderRoute，边界因此是每路由一个
    expect((app.match(/renderRoute\(route\)/g) ?? []).length).toBe(2);

    const shell = source("components/layout/app-shell.tsx");
    expect(shell).not.toContain("<ErrorBoundary");
    expect(shell).toContain("<Outlet />");
  });

  it("启动时先预取页面模块，再挂载（与启动请求并发）", () => {
    const main = source("main.tsx");
    const preloadAt = main.indexOf("preloadInitialRoute(window.location.pathname)");
    const renderAt = main.indexOf("createRoot(");
    expect(preloadAt).toBeGreaterThan(-1);
    expect(renderAt).toBeGreaterThan(preloadAt);
  });
});
