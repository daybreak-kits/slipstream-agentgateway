import { describe, expect, it } from "vitest";

import { ROUTES } from "../routes";

/**
 * W10 票44：权限收窄后客户仍要能进模型管理页，但只看到已启用的公开模型与售价；
 * W10 票62：价目并入模型管理页签（?tab=pricing），页面仍是同一张 /models 路由。
 */
describe("模型管理页权限（W10 票44 / 票62）", () => {
  it("模型管理路由与侧栏都改用公开模型读，客户可进、退役键不出现", () => {
    const models = ROUTES.find((route) => route.path === "/models");
    expect(models?.permission).toBe("public_models:read");
    expect(models?.nav?.permission).toBe("public_models:read");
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
});
