import { describe, expect, it } from "vitest";
import { guardrailConfigShapeProblem, policyConfigShapeProblem } from "./policies";

const POLICY = {
  cors: { enabled: false, allow_origins: [], allow_credentials: false, expose_headers: [], allow_methods: [], allow_headers: [], max_age: null },
  api_key: { enabled: true, mode: "strict" },
  local_rate_limit: { requests_per_minute: null, tokens_per_minute: null },
  timeout: { request_timeout: "", backend_request_timeout: "", response_idle_timeout: "" },
  transformations: { default_response_header_deletes: [], protected_request_headers: [], global_rules: null },
  retry: null,
  health: null,
  prompt_injection: { items: [] },
};
const GUARD = { streaming: "Disabled", request: [], response: [] };

describe("原始 JSON 结构校验（v4.3 审计 G-03）", () => {
  it("合法完整策略/护栏文档通过", () => {
    expect(policyConfigShapeProblem(POLICY)).toBeNull();
    expect(guardrailConfigShapeProblem(GUARD)).toBeNull();
  });
  it("空对象、数组、null 字段被拒绝且指出路径", () => {
    expect(policyConfigShapeProblem({})).toContain("cors");
    expect(policyConfigShapeProblem([])).toContain("顶层");
    expect(policyConfigShapeProblem({ ...POLICY, cors: null })).toContain("cors");
    expect(policyConfigShapeProblem({ ...POLICY, health: { unhealthy_expression: 1 } })).toContain("health");
    expect(guardrailConfigShapeProblem({})).toContain("streaming");
    expect(guardrailConfigShapeProblem({ streaming: "Disabled", request: null, response: [] })).toContain("request");
    expect(guardrailConfigShapeProblem({ streaming: "Disabled", request: [{ kind: "regex", action: "mask", rules: [{}] }], response: [] })).toBeNull();
  });
});
