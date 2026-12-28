import { describe, expect, it } from "vitest";

import type { PoliciesResponse, PolicyConfig } from "@/lib/policies";

import {
  countDirtyPolicies,
  policyDraftProblem,
  promptInjectionDraftProblem,
  promptInjectionGuide,
  promptInjectionOverrideProblem,
} from "./helpers";

const MARKER = "SLIPSTREAM-PROMPT-GUARD";
const EFFECTIVE = {
  gear: "off",
  marker: MARKER,
  gears: [
    {
      gear: "lite",
      preset: MARKER + "\n后端 lite 预设",
      override: "",
      customized: false,
      effective_text: MARKER + "\n后端 lite 预设",
    },
    {
      gear: "full",
      preset: MARKER + "\n后端 full 预设",
      override: "",
      customized: false,
      effective_text: MARKER + "\n后端 full 预设",
    },
    {
      gear: "ultra",
      preset: MARKER + "\n后端 ultra 预设",
      override: "",
      customized: false,
      effective_text: MARKER + "\n后端 ultra 预设",
    },
  ],
  customized: [],
  active_text: null,
} satisfies PoliciesResponse["effective"]["prompt_injection"];

const guide = promptInjectionGuide(EFFECTIVE);

function draftWithPromptInjection(
  promptInjection: PolicyConfig["prompt_injection"],
): PolicyConfig {
  return { retry: null, health: null, prompt_injection: promptInjection } as unknown as PolicyConfig;
}

describe("promptInjectionGuide", () => {
  it("从同一有效态块里取标记与三段预设（前端不另存正文）", () => {
    expect(guide.marker).toBe(MARKER);
    expect(guide.presets.lite).toBe(MARKER + "\n后端 lite 预设");
    expect(guide.presets.full).toBe(MARKER + "\n后端 full 预设");
    expect(guide.presets.ultra).toBe(MARKER + "\n后端 ultra 预设");
  });
});

describe("promptInjectionOverrideProblem", () => {
  it("接受首行带固定标记的自定义覆盖", () => {
    const custom = MARKER + "\n自定义覆盖：先核对意图。";
    expect(promptInjectionOverrideProblem("lite", custom, guide)).toBeNull();
  });

  it("与预设逐字相同不算问题（存储会按未自定义归一）", () => {
    expect(
      promptInjectionOverrideProblem("lite", MARKER + "\n后端 lite 预设", guide),
    ).toBeNull();
  });

  it("拒绝 off 档或未知档的覆盖并写明原因", () => {
    expect(promptInjectionOverrideProblem("off", MARKER + "\n不该有", guide)).toContain(
      "off 档表示不注入",
    );
    expect(promptInjectionOverrideProblem("mega", MARKER + "\n不该有", guide)).toContain(
      "只有 lite、full、ultra 三档",
    );
  });

  it("拒绝空白覆盖并写明怎么办", () => {
    const problem = promptInjectionOverrideProblem("full", "   ", guide);
    expect(problem).toContain("不能为空");
    expect(problem).toContain("撤销覆盖");
  });

  it("拒绝首行不是固定标记的覆盖并写明标记与怎么改", () => {
    const missing = promptInjectionOverrideProblem("lite", "没有标记", guide);
    expect(missing).toContain("首行必须是固定标记 " + MARKER);
    expect(missing).toContain("放回首行");
    const notFirst = promptInjectionOverrideProblem("full", "抬头\n" + MARKER + "\n正文", guide);
    expect(notFirst).toContain("首行必须是固定标记 " + MARKER);
  });
});

describe("promptInjectionDraftProblem / policyDraftProblem", () => {
  it("草稿里任一份覆盖不合法都返回第一条原因", () => {
    const config = draftWithPromptInjection({
      gear: "lite",
      overrides: { lite: "缺少标记" },
    });
    expect(promptInjectionDraftProblem(config, guide)).toContain("首行必须是固定标记");
    expect(policyDraftProblem(config, { promptInjection: guide })).toContain(
      "首行必须是固定标记",
    );
  });

  it("没有覆盖时注入分组不阻断保存", () => {
    const config = draftWithPromptInjection({ gear: "full" });
    expect(policyDraftProblem(config, { promptInjection: guide })).toBeNull();
  });

  it("修改覆盖会使注入分组算作 1 处脏改动", () => {
    const base = draftWithPromptInjection({ gear: "lite" });
    const draft = draftWithPromptInjection({
      gear: "lite",
      overrides: { lite: MARKER + "\n自定义" },
    });
    expect(countDirtyPolicies(base, draft)).toBe(1);
  });
});

describe("F17：全局改写草稿的脏计数按规则语义而非 wire 形状", () => {
  it("服务端带齐 null 字段，编辑态只留 canonical 字段：原样格式化不算脏；真实改值算 1 处", () => {
    const base = {
      transformations: {
        default_response_header_deletes: ["server", "x-powered-by"],
        protected_request_headers: ["x-api-key"],
        global_rules: {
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
          request_body_raw: "",
          response_body_raw: "",
        },
      },
    } as unknown as PolicyConfig;
    const formatted = structuredClone(base);
    formatted.transformations = {
      ...base.transformations,
      global_rules: {
        request_headers: [{ op: "update", name: "x-trace", value: "1", conditions: [] }],
        request_body: [],
        response_headers: [],
        response_body: [],
      },
    };
    expect(countDirtyPolicies(base, formatted)).toBe(0);
    const edited = structuredClone(formatted);
    edited.transformations!.global_rules!.request_headers![0]!.value = "2";
    expect(countDirtyPolicies(base, edited)).toBe(1);
    const otherGroup = structuredClone(formatted);
    otherGroup.timeout = { request_timeout: "9s" };
    expect(countDirtyPolicies(base, otherGroup)).toBe(1);
  });
});
