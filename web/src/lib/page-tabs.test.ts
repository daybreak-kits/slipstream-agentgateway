import { describe, expect, it } from "vitest";

import { pageTabs, resolvePageTab, withTabParam } from "./page-tabs";

const canOf = (permissions: readonly string[]) => (permission: string) =>
  permissions.includes(permission);

const ADMIN = [
  "upstream_models:read",
  "public_models:read",
  "prices:read",
  "users:read",
  "roles:read",
  "policies:read",
  "mcp:manage",
  "config:read",
];
const CUSTOMER = ["public_models:read", "logs:read", "reports:read"];
const RESELLER = [...CUSTOMER, "users:read"];

describe("W10 票62：页签写进地址（甲-2）", () => {
  it("模型管理：管理员三个页签，默认公开模型（票82 调序），旧书签仍可深链", () => {
    expect(pageTabs("/models", canOf(ADMIN)).map((tab) => tab.label)).toEqual([
      "公开模型",
      "上游模型",
      "价目",
    ]);
    expect(resolvePageTab("/models", null, canOf(ADMIN))).toBe("public");
    // W11 票82：顺序改了，但旧地址 ?tab=upstream / ?tab=pricing 必须照旧打开对应页签。
    expect(resolvePageTab("/models", "upstream", canOf(ADMIN))).toBe("upstream");
    expect(resolvePageTab("/models", "pricing", canOf(ADMIN))).toBe("pricing");
    expect(resolvePageTab("/models", "public", canOf(ADMIN))).toBe("public");
  });

  it("模型管理：客户只有公开模型，深链价目/上游都回避", () => {
    expect(pageTabs("/models", canOf(CUSTOMER)).map((tab) => tab.key)).toEqual(["public"]);
    expect(resolvePageTab("/models", "pricing", canOf(CUSTOMER))).toBe("public");
    expect(resolvePageTab("/models", "upstream", canOf(CUSTOMER))).toBe("public");
    expect(resolvePageTab("/models", "随便什么", canOf(CUSTOMER))).toBe("public");
  });

  it("用户管理：角色页签按 roles:read 显隐，深链无权限时回落到用户", () => {
    expect(pageTabs("/users", canOf(ADMIN)).map((tab) => tab.label)).toEqual(["用户", "角色"]);
    expect(resolvePageTab("/users", null, canOf(ADMIN))).toBe("users");
    expect(resolvePageTab("/users", "roles", canOf(ADMIN))).toBe("roles");
    expect(pageTabs("/users", canOf(RESELLER)).map((tab) => tab.key)).toEqual(["users"]);
    expect(resolvePageTab("/users", "roles", canOf(RESELLER))).toBe("users");
  });

  it("网关策略：配置版本页签按 config:read 显隐", () => {
    expect(pageTabs("/gateway-policies", canOf(ADMIN)).map((tab) => tab.key)).toEqual([
      "policies",
      "guardrails",
      "mcp",
      "reminders",
      "revisions",
    ]);
    expect(resolvePageTab("/gateway-policies", "revisions", canOf(ADMIN))).toBe("revisions");
    const withoutConfig = canOf(["policies:read"]);
    expect(pageTabs("/gateway-policies", withoutConfig).map((tab) => tab.key)).toEqual([
      "policies",
      "guardrails",
      "reminders",
    ]);
    expect(resolvePageTab("/gateway-policies", "revisions", withoutConfig)).toBe("policies");
  });

  it("网关策略：MCP 管理页签只按 mcp:manage 显隐，普通治理写权与 mcp:use 都不显示", () => {
    expect(pageTabs("/gateway-policies", canOf(ADMIN)).map((tab) => tab.key)).toContain("mcp");
    expect(resolvePageTab("/gateway-policies", "mcp", canOf(ADMIN))).toBe("mcp");
    for (const granted of [
      ["policies:read", "policies:write"],
      ["policies:read", "config:write"],
      ["policies:read", "settings:write"],
      ["policies:read", "mcp:use"],
    ]) {
      const can = canOf(granted);
      expect(pageTabs("/gateway-policies", can).map((tab) => tab.key)).not.toContain("mcp");
      expect(resolvePageTab("/gateway-policies", "mcp", can)).toBe("policies");
    }
  });

  it("写地址时保留其它参数，默认页签不写进地址", () => {
    const withRole = new URLSearchParams("role=customer&tab=roles");
    expect(withTabParam(withRole, "roles", "users").toString()).toBe("role=customer&tab=roles");
    expect(withTabParam(withRole, "users", "users").toString()).toBe("role=customer");
    expect(withTabParam(withRole, "roles", "roles").toString()).toBe("role=customer");
    expect(withTabParam(new URLSearchParams(""), "pricing", "upstream").toString()).toBe(
      "tab=pricing",
    );
  });
});
