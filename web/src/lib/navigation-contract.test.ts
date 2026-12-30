import { describe, expect, it } from "vitest";

import { NAV_SECTIONS, visibleNavSections } from "../components/layout/nav-items";
import { ROUTES } from "../routes";

/**
 * W10 票62（甲-1）：路由从 27 条收到 18 条，侧栏四组 11 项。
 * ticket 03 新增独立 /mcp-services（mcp:manage）：现为 19 条路由、侧栏四组 12 项。
 *
 * 权限清单与 api/src/l05_service/rbac.py 逐字对齐：客户 6 项、分销商 7 项、
 * 管理员（all_permissions，展开成注册表全量）12 项。这里是自己算一遍的
 * 契约测试，不依赖后端启动，防止导航项/权限键再次漂移。
 */
const CUSTOMER_PERMISSIONS = [
  "public_models:read",
  "ledger:read",
  "logs:read",
  "reports:read",
  "billing:spend",
  "playground:use",
  "apikeys:read",
  "apikeys:write",
  "mcp:use",
];

const RESELLER_PERMISSIONS = [
  ...CUSTOMER_PERMISSIONS,
  "users:read",
  "users:create",
  "users:update",
  "billing:subtree",
];

/** PERMISSIONS 注册表全量（37 个键）：admin 的 all_permissions 在 /auth/me 里展开成这份清单。 */
const ALL_PERMISSIONS = [
  "upstreams:read",
  "upstreams:write",
  "upstream_models:read",
  "upstream_models:write",
  "public_models:read",
  "public_models:write",
  "model_targets:read",
  "model_targets:write",
  "availability:read",
  "availability:write",
  "transforms:read",
  "transforms:write",
  "config:read",
  "config:write",
  "settings:read",
  "settings:write",
  "audits:read",
  "policies:read",
  "policies:write",
  "mcp:manage",
  "mcp:use",
  "prices:read",
  "prices:write",
  "billing:cost",
  "billing:spend",
  "billing:subtree",
  "ledger:read",
  "logs:read",
  "logs:pull",
  "reports:read",
  "users:read",
  "users:create",
  "users:update",
  "users:delete",
  "apikeys:read",
  "apikeys:write",
  "roles:read",
  "roles:write",
  "playground:use",
];

const canOf = (permissions: readonly string[]) => (permission: string) =>
  permissions.includes(permission);

const visibleLabels = (permissions: readonly string[]) =>
  visibleNavSections(canOf(permissions)).flatMap((section) =>
    section.items.map((item) => item.label),
  );

const routePaths = ROUTES.map((route) => route.path);

describe("W10 票62：路由收敛到 18 条，ticket 03 新增 MCP 服务到 19 条", () => {
  it("只剩 19 条路由（含独立 MCP 服务管理页）", () => {
    expect(routePaths).toHaveLength(19);
    expect(routePaths).toContain("/mcp-services");
  });

  it("六个旧入口的重定向已删除（现在是 404）", () => {
    for (const path of [
      "/upstream-prices",
      "/downstream-prices",
      "/admins",
      "/policies",
      "/guardrails",
      "/mcp",
    ]) {
      expect(routePaths).not.toContain(path);
    }
  });

  it("价目/角色/配置版本不再是独立路由", () => {
    for (const path of ["/pricing", "/roles", "/config-revisions"]) {
      expect(routePaths).not.toContain(path);
    }
  });

  it("保留两个跳到默认分区的重定向入口", () => {
    expect(routePaths).toContain("/settings");
    expect(routePaths).toContain("/ops-settings");
  });

  it("三个页签写进地址：/models、/users、/gateway-policies 各自声明页签", () => {
    const tabsOf = (path: string) =>
      (ROUTES.find((route) => route.path === path)?.tabs ?? []).map((tab) => tab.key);
    // W11 票82：公开模型第一（默认页签），旧书签 ?tab=upstream / ?tab=pricing 的 key 不变。
    expect(tabsOf("/models")).toEqual(["public", "upstream", "pricing"]);
    expect(tabsOf("/users")).toEqual(["users", "roles"]);
    expect(tabsOf("/gateway-policies")).toEqual([
      "policies",
      "guardrails",
      "reminders",
      "revisions",
    ]);
  });
});

describe("W10 票62：侧栏四组 12 项（ticket 03 新增 MCP 服务；2026-12-30 归入配置组）", () => {
  it("四组顺序不变，组内项数是 3 / 3 / 1 / 5", () => {
    expect(NAV_SECTIONS.map((section) => section.title)).toEqual(["常规", "配置", "工具", "系统"]);
    expect(NAV_SECTIONS.map((section) => section.items.length)).toEqual([3, 3, 1, 5]);
    expect(NAV_SECTIONS.flatMap((section) => section.items)).toHaveLength(12);
  });

  it("MCP 服务位于配置组（上游渠道/模型管理之后），系统组仅保留其余五项", () => {
    expect(
      NAV_SECTIONS.find((section) => section.title === "配置")?.items.map((item) => item.label),
    ).toEqual(["上游渠道", "模型管理", "MCP 服务"]);
    expect(
      NAV_SECTIONS.find((section) => section.title === "系统")?.items.map((item) => item.label),
    ).toEqual(["密钥管理", "用户管理", "网关策略", "运营设置", "审计日志"]);
  });

  it("每一项都是管理员的真实任务，且都能落到路由", () => {
    expect(NAV_SECTIONS.flatMap((section) => section.items).map((item) => item.label)).toEqual([
      "快速上手",
      "数据看板",
      "使用日志",
      "上游渠道",
      "模型管理",
      "MCP 服务",
      "模型试验",
      "密钥管理",
      "用户管理",
      "网关策略",
      "运营设置",
      "审计日志",
    ]);
    for (const item of NAV_SECTIONS.flatMap((section) => section.items)) {
      const matched =
        routePaths.includes(item.path) ||
        routePaths.some((path) => {
          if (!path.includes(":")) return false;
          const pattern = new RegExp("^" + path.replace(/:[^/]+/g, "[^/]+") + "$");
          return pattern.test(item.path);
        });
      expect(matched, item.path + " 没有对应路由").toBe(true);
    }
  });

  it("客户 6 项、分销商 7 项、管理员 12 项", () => {
    expect(visibleLabels(CUSTOMER_PERMISSIONS)).toEqual([
      "快速上手",
      "数据看板",
      "使用日志",
      "模型管理",
      "模型试验",
      "密钥管理",
    ]);
    expect(visibleLabels(RESELLER_PERMISSIONS)).toEqual([
      "快速上手",
      "数据看板",
      "使用日志",
      "模型管理",
      "模型试验",
      "密钥管理",
      "用户管理",
    ]);
    expect(visibleLabels(ALL_PERMISSIONS)).toHaveLength(12);
    expect(visibleLabels(ALL_PERMISSIONS)).toContain("MCP 服务");
    expect(visibleLabels(CUSTOMER_PERMISSIONS)).not.toContain("MCP 服务");
    expect(visibleLabels(RESELLER_PERMISSIONS)).not.toContain("MCP 服务");
  });

  it("客户不显示内容为空的组（工具栏与侧栏都不留空档）", () => {
    const sections = visibleNavSections(canOf(CUSTOMER_PERMISSIONS));
    expect(sections.map((section) => section.title)).toEqual(["常规", "配置", "工具", "系统"]);
    expect(sections.every((section) => section.items.length > 0)).toBe(true);
    // 系统组只剩密钥管理一项：用户管理/网关策略/运营设置/审计日志按权限隐藏；MCP 服务归配置组且按 mcp:manage 隐藏。
    expect(
      sections.find((section) => section.title === "系统")?.items.map((item) => item.label),
    ).toEqual(["密钥管理"]);
  });
});
