import { describe, expect, it, vi } from "vitest";

import { ROUTES, type PageModule } from "@/routes";

import { PAGE_LOADERS, PAGE_MODULES } from "./page-modules";
import { pageForPath, preloadInitialRoute } from "./route-preload";

describe("启动预取：路由到页面模块（票 66 丙-3）", () => {
  it("按地址认出当前页面（含参数路由与默认页）", () => {
    expect(pageForPath("/")).toBe("quick-start");
    expect(pageForPath("/dashboard")).toBe("dashboard");
    expect(pageForPath("/users")).toBe("users");
    expect(pageForPath("/settings/profile")).toBe("settings");
    expect(pageForPath("/ops-settings/runtime")).toBe("ops_settings");
    expect(pageForPath("/upstreams/up_01")).toBe("upstream_detail");
    expect(pageForPath("/models/public/pm_01")).toBe("models");
    expect(pageForPath("/not-exists-audit")).toBe("not-found");
  });

  it("预取的就是路由真正会渲染的那个模块（同一张表）", () => {
    const pages = [...new Set(ROUTES.map((route) => route.page))].sort();
    expect(Object.keys(PAGE_LOADERS).sort()).toEqual(pages);
    expect(Object.keys(PAGE_MODULES).sort()).toEqual(pages);
  });

  it("启动预取只取当前页一次；分片拉不下来也不把异常抛给调用方", () => {
    const original = PAGE_LOADERS.dashboard;
    const ok = vi.fn(async () => ({ default: () => null }));
    PAGE_LOADERS.dashboard = ok;
    try {
      preloadInitialRoute("/dashboard");
      expect(ok).toHaveBeenCalledTimes(1);

      const failing = vi.fn(async () => {
        throw new Error("chunk 拉不下来");
      });
      PAGE_LOADERS.audits = failing;
      expect(() => preloadInitialRoute("/audits")).not.toThrow();
      expect(failing).toHaveBeenCalledTimes(1);
    } finally {
      PAGE_LOADERS.dashboard = original;
    }
  });

  it("陌生地址落到 not-found 页面模块，预取照常进行", () => {
    const original = PAGE_LOADERS["not-found"];
    const spy = vi.fn(async () => ({ default: () => null }));
    PAGE_LOADERS["not-found"] = spy;
    try {
      const page: PageModule | null = pageForPath("/no/such/page");
      expect(page).toBe("not-found");
      preloadInitialRoute("/no/such/page");
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      PAGE_LOADERS["not-found"] = original;
    }
  });
});
