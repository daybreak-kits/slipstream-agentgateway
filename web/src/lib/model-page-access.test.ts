import { describe, expect, it } from "vitest";

import { ROUTES } from "../routes";
import { modelPageTabs } from "./model-page-tabs";

const CUSTOMER_PERMISSIONS = [
  "public_models:read",
  "ledger:read",
  "billing:spend",
  "logs:read",
  "reports:read",
  "playground:use",
  "apikeys:read",
  "apikeys:write",
];

/**
 * W10 票44：权限收窄后客户仍要能进模型管理页，但只看到已启用的公开模型与售价；
 * 上游模型 Tab、成员构成与上游编辑入口对客户不渲染，也不发上游列表请求。
 */
describe("模型管理页权限（W10 票44）", () => {
  it("客户只有公开模型页签，深层链接 upstream 也回落到公开", () => {
    const { tabs, initial } = modelPageTabs(CUSTOMER_PERMISSIONS, "upstream");
    expect(tabs.map((tab) => tab.key)).toEqual(["public"]);
    expect(initial).toBe("public");
  });

  it("管理员保留两个页签，默认上游并可深链公开", () => {
    const permissions = ["upstream_models:read", "public_models:read"];
    expect(modelPageTabs(permissions).tabs.map((tab) => tab.key)).toEqual(["upstream", "public"]);
    expect(modelPageTabs(permissions).initial).toBe("upstream");
    expect(modelPageTabs(permissions, "public").initial).toBe("public");
  });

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
});
