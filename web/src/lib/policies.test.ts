import { describe, expect, it } from "vitest";
import { documentFromRules } from "./transforms/document";
import { globalRulesShapeProblem, guardrailConfigShapeProblem, policyConfigShapeProblem } from "./policies";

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

const withGlobal = (global_rules: unknown) => ({
  ...POLICY,
  transformations: { ...POLICY.transformations, global_rules },
});

describe("G-03 回归：global_rules 递归结构校验（拒绝畸形嵌套，避免 documentFromRules 渲染抛错）", () => {
  const invalid: Array<[string, unknown]> = [
    ["段为字符串", { request_headers: "oops" }],
    ["段为 null", { request_headers: null }],
    ["段为对象", { request_headers: {} }],
    ["行 null", { request_headers: [null] }],
    ["行数组", { request_body: [[]] }],
    ["行字符串", { response_headers: ["x"] }],
    ["op 非字符串", { request_headers: [{ op: 7 }] }],
    ["op 未知枚举", { request_headers: [{ op: "bogus" }] }],
    ["文本字段非字符串", { request_headers: [{ op: "update", name: {} }] }],
    ["conditions 为字符串", { request_headers: [{ op: "update", conditions: "oops" }] }],
    ["conditions 为 null", { request_headers: [{ op: "update", conditions: null }] }],
    ["conditions 为对象", { request_body: [{ op: "update", conditions: {} }] }],
    ["条件 null", { request_headers: [{ op: "update", conditions: [null] }] }],
    ["条件数组", { request_headers: [{ op: "update", conditions: [[]] }] }],
    ["条件 field 非字符串", { request_headers: [{ op: "update", conditions: [{ field: 7 }] }] }],
    ["条件 value 非字符串", { request_headers: [{ op: "update", conditions: [{ value: false }] }] }],
    ["条件 mode 非字符串", { request_headers: [{ op: "update", conditions: [{ mode: 1 }] }] }],
    ["条件 mode 未知枚举", { request_headers: [{ op: "update", conditions: [{ mode: "bogus" }] }] }],
    ["体规则 path 非字符串", { response_body: [{ op: "update", path: [] }] }],
    ["request_params 非数组", { request_params: {} }],
    ["request_params 行 null", { request_params: [null] }],
    ["request_params 行 field 非字符串", { request_params: [{ field: 1, expression: "" }] }],
    ["request_params 行 expression 非字符串", { request_params: [{ field: "temperature", expression: {} }] }],
    ["直通文本非字符串", { request_body_raw: { raw: "x" } }],
  ];
  for (const [label, global_rules] of invalid) {
    it("拒绝：" + label, () => {
      const problem = policyConfigShapeProblem(withGlobal(global_rules));
      expect(problem).not.toBeNull();
      expect(problem).toContain("transformations.global_rules");
      expect(globalRulesShapeProblem(global_rules)).toContain("结构校验失败");
    });
  }

  const valid: Array<[string, unknown]> = [
    ["空对象（未配置任何段）", {}],
    ["四段空数组", { request_headers: [], request_body: [], response_headers: [], response_body: [] }],
    ["缺省段与直通空串", { request_body_raw: "", response_body_raw: "" }],
    ["原始直通字符串", { request_body_raw: "llmRequest.model", response_body_raw: "llmResponse.choices" }],
    [
      "服务端带齐 null 字段的 wire 行",
      {
        request_headers: [
          {
            op: "update",
            name: "x-trace",
            path: null,
            value: "1",
            regex: null,
            replacement: null,
            source_name: null,
            target_name: null,
            source_path: null,
            target_path: null,
            conditions: [],
          },
        ],
        request_body: [],
        response_headers: [],
        response_body: [],
      },
    ],
    [
      "体规则与条件正常形状",
      {
        response_body: [
          { op: "regex_replace", path: "choices.0.message.content", regex: "a", replacement: "b", conditions: [{ field: "response.code", mode: "gte", value: "200" }] },
        ],
      },
    ],
    ["请求参数表达式数组", { request_params: [{ field: "temperature", expression: "llmRequest.tier == 'pro' ? 0.2 : 0.7" }] }],
    ["空的条件对象/参数行仍可安全渲染", { request_headers: [{ conditions: [{}] }], request_params: [{}, { field: "max_tokens" }] }],
  ];
  for (const [label, global_rules] of valid) {
    it("接受并可安全规范化：" + label, () => {
      expect(globalRulesShapeProblem(global_rules)).toBeNull();
      expect(policyConfigShapeProblem(withGlobal(global_rules))).toBeNull();
      expect(() => documentFromRules(global_rules as never)).not.toThrow();
    });
  }
});
