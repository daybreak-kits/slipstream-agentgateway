import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (relative: string): string =>
  readFileSync(new URL(relative, import.meta.url), "utf8");

/** 只比较契约正文与说明注释，避免把换行/缩进差异误判为语义冲突。 */
const squash = (text: string): string => text.replace(/\s+/g, " ").trim();

const API_CONTRACT = read("../../../docs/api-contract.md");
const GOVERNANCE_OPS = read("./control-plane/operations/governance.ts");
const GATEWAY_PAGE = read("../pages/gateway-policies.tsx");
const OPS_SETTINGS_PAGE = read("../pages/ops_settings.tsx");
const CONFIG_REVISIONS_PAGE = read("../pages/config_revisions.tsx");

describe("F36：保存即下发与手动 config.apply 的契约口径一致", () => {
  it("API 契约：整批保存一次事务内自动下发并返回 applied，不再把 config.apply 当保存第二步", () => {
    const doc = squash(API_CONTRACT);
    expect(doc.includes("只调用一次 `save_and_apply`")).toBe(true);
    expect(
      doc.includes(
        "成功响应 `{policies, guardrails, mcp, applied:{revision_id, changed, confirmed, unavailable, detail}}`",
      ),
    ).toBe(true);
    expect(doc.includes("调用方不得在保存成功后再调用 `POST /api/v1/config/apply`")).toBe(true);
    expect(doc.includes("仅用于失败后的重试或运维显式重新下发")).toBe(true);
    // 旧口径：把保存说成只落库、需要前端随后 apply，或要求保存后补一次 apply。
    expect(doc.includes("保存成功只代表文档已存，前端随后调用")).toBe(false);
    expect(doc.includes("前端随后调用 `POST /api/v1/config/apply`")).toBe(false);
  });

  it("operations 注释与网关策略页：保存链只走 savePolicyBundle，不再调用 config.apply", () => {
    const ops = squash(GOVERNANCE_OPS);
    expect(ops.includes("成功响应已带 applied")).toBe(true);
    expect(ops.includes("不是策略保存的下一步")).toBe(true);
    expect(ops.includes("保存链终点另有 POST /api/v1/config/apply")).toBe(false);
    const page = squash(GATEWAY_PAGE);
    expect(page.includes("只发一个 `PUT /api/v1/policy-bundle`")).toBe(true);
    expect(page.includes("不再调用 config.apply")).toBe(true);
  });

  it("config.apply 只保留在失败重试/手动下发入口，网关策略保存不调用它", () => {
    expect(GATEWAY_PAGE).not.toContain("controlPlane.config.apply");
    expect(GOVERNANCE_OPS).not.toContain("controlPlane.config.apply");
    expect(OPS_SETTINGS_PAGE).toContain('controlPlane.config.apply("运营设置·失败后重试手动下发")');
    expect(CONFIG_REVISIONS_PAGE).toContain("controlPlane.config.apply(retryReason(row))");
  });

  it("后端契约仍是保存即自动 apply：policy-bundle 路由只调用一次 save_and_apply", () => {
    const router = squash(read("../../../api/src/l06_api/routers_policies.py"));
    expect(router).toContain("save_and_apply(");
    expect(router).toContain('reason="policy-bundle-save"');
  });
});
