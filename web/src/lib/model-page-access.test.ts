import { describe, expect, it } from "vitest";

import { visibleNavSections } from "../components/layout/nav-items";
import { permissionAllows, ROUTES } from "../routes";

import { pageTabs } from "./page-tabs";

const allow =
  (...granted: string[]) =>
  (permission: string) =>
    granted.includes(permission);

/**
 * W10 票44：权限收窄后客户仍要能进模型管理页，但只看到已启用的公开模型与售价；
 * W10 票62：价目并入模型管理页签（?tab=pricing），页面仍是同一张 /models 路由。
 * 票155：路由权限与页签权限对齐成「任一模型读权限即可进页面」。
 */
describe("模型管理页权限（W10 票44 / 票62，票 155）", () => {
  it("模型管理路由与侧栏都改用公开模型读，客户可进、退役键不出现", () => {
    const models = ROUTES.find((route) => route.path === "/models");
    expect(permissionAllows(models?.permission, allow("public_models:read"))).toBe(true);
    expect(permissionAllows(models?.nav?.permission, allow("public_models:read"))).toBe(true);
    const serialized = JSON.stringify(ROUTES);
    // Built by concatenation so the repo-wide retired-key scan does not match
    // this assertion's own source line.
    expect(serialized).not.toContain(["admins", "read"].join(":"));
    expect(serialized).not.toContain(["admins", "write"].join(":"));
  });

  it("价目页签紧跟在公开模型之后，且要上游模型读权限（客户看不到）", () => {
    const pricing = ROUTES.find((route) => route.path === "/models")?.tabs?.find(
      (tab) => tab.key === "pricing",
    );
    expect(pricing?.label).toBe("价目");
    expect(pricing?.permission).toBe("upstream_models:read");
  });

  it("只有上游模型读权限的账号也能进页面：路由、侧栏与页签同一口径", () => {
    const models = ROUTES.find((route) => route.path === "/models");
    const upstreamOnly = allow("upstream_models:read");
    expect(permissionAllows(models?.permission, upstreamOnly)).toBe(true);
    expect(permissionAllows(models?.nav?.permission, upstreamOnly)).toBe(true);
    // 能进页面就必须有侧栏入口，否则只能靠深链。
    const labels = visibleNavSections(upstreamOnly).flatMap((section) =>
      section.items.map((item) => item.label),
    );
    expect(labels).toContain("模型管理");
    // 页签跟着权限走：看不到公开模型，默认落在上游模型。
    expect(pageTabs("/models", upstreamOnly).map((tab) => tab.key)).toEqual([
      "upstream",
      "pricing",
    ]);
  });

  it("两个模型读权限都没有时不放行（任一满足不等于全部放行）", () => {
    const models = ROUTES.find((route) => route.path === "/models");
    expect(permissionAllows(models?.permission, allow("logs:read", "upstreams:read"))).toBe(false);
    expect(
      visibleNavSections(allow("logs:read"))
        .flatMap((section) => section.items.map((item) => item.label))
        .includes("模型管理"),
    ).toBe(false);
  });
});
