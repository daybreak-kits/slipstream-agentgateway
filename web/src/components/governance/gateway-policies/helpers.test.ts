import { describe, expect, it } from "vitest";

import type { PolicyConfig, PromptInjectionItemConfig } from "@/lib/policies";

import { countDirtyPolicies, policyDraftProblem } from "./helpers";

const ITEM: PromptInjectionItemConfig = {
  id: "0a1f",
  name: "核对意图",
  role: "system",
  text: "先核对用户意图再回答。",
  enabled: true,
};

function draftWithPromptInjection(
  promptInjection: PolicyConfig["prompt_injection"] | undefined,
): PolicyConfig {
  return {
    retry: null,
    health: null,
    transformations: { global_rules: null },
    prompt_injection: promptInjection,
  } as unknown as PolicyConfig;
}

describe("policyDraftProblem：用户自定义提示词注入条目", () => {
  it("合法条目（启用或关闭）不阻断保存", () => {
    expect(policyDraftProblem(draftWithPromptInjection({ items: [ITEM] }))).toBeNull();
    expect(
      policyDraftProblem(
        draftWithPromptInjection({ items: [{ ...ITEM, enabled: false }] }),
      ),
    ).toBeNull();
  });

  it("没有提示词注入或列表为空不阻断保存", () => {
    expect(policyDraftProblem(draftWithPromptInjection({ items: [] }))).toBeNull();
    expect(policyDraftProblem(draftWithPromptInjection(undefined))).toBeNull();
  });

  it("条目名称为空、超长、正文为空或含保留标记时返回可操作的第一条原因", () => {
    const blankName = policyDraftProblem(
      draftWithPromptInjection({ items: [{ ...ITEM, name: "   " }] }),
    );
    expect(blankName).toContain("提示词注入：第 1 条");
    expect(blankName).toContain("名称不能为空");
    expect(blankName).toContain("请填写提示词名称");

    const longName = policyDraftProblem(
      draftWithPromptInjection({ items: [{ ...ITEM, name: "长".repeat(121) }] }),
    );
    expect(longName).toContain("名称过长");
    expect(longName).toContain("最多 120 个字符");

    const blankText = policyDraftProblem(
      draftWithPromptInjection({ items: [{ ...ITEM, text: "\n\t " }] }),
    );
    expect(blankText).toContain("提示词正文不能为空");

    const reserved = policyDraftProblem(
      draftWithPromptInjection({
        items: [{ ...ITEM, text: "改写前处理 <!-- SLIPSTREAM-REMINDER:0a1f -->" }],
      }),
    );
    expect(reserved).toContain("不能包含保留子串 SLIPSTREAM-REMINDER");
    expect(reserved).toContain("请删除该子串");
  });

  it("重复或非法 ID 也在保存前拦下并指明怎么办", () => {
    const duplicate = policyDraftProblem(
      draftWithPromptInjection({ items: [ITEM, { ...ITEM, name: "第二条" }] }),
    );
    expect(duplicate).toContain("ID 与前面的条目重复");
    expect(duplicate).toContain("请删除重复项");

    const badId = policyDraftProblem(
      draftWithPromptInjection({ items: [{ ...ITEM, id: "0A1F" }] }),
    );
    expect(badId).toContain("ID 不是 4 位小写十六进制");
  });

  it("请求体改写不再与提示词注入互斥：同时配置时保存门禁放行", () => {
    const config = {
      retry: null,
      health: null,
      transformations: {
        global_rules: {
          request_body: [
            { op: "update", path: "temperature", value: "0.2", conditions: [] },
          ],
        },
      },
      prompt_injection: { items: [ITEM] },
    } as unknown as PolicyConfig;
    expect(policyDraftProblem(config)).toBeNull();
  });
});

describe("提示词注入列表的草稿脏计数（含在 prompt_injection 分组里）", () => {
  const base = draftWithPromptInjection({ items: [ITEM] });

  it("原样复制不算脏；排序、改名、启停或增删任一条都只算 prompt_injection 这 1 处", () => {
    expect(countDirtyPolicies(base, structuredClone(base))).toBe(0);
    expect(
      countDirtyPolicies(base, draftWithPromptInjection({ items: [{ ...ITEM, enabled: false }] })),
    ).toBe(1);
    expect(
      countDirtyPolicies(
        base,
        draftWithPromptInjection({
          items: [ITEM, { ...ITEM, id: "beef", name: "追加一条" }],
        }),
      ),
    ).toBe(1);
    expect(
      countDirtyPolicies(base, draftWithPromptInjection({ items: [{ ...ITEM, name: "改名不改 ID" }] })),
    ).toBe(1);
  });

  it("与其它策略分组同时改动时各计 1 处", () => {
    const draft = structuredClone(base);
    draft.prompt_injection = { items: [{ ...ITEM, enabled: false }] };
    draft.timeout = { request_timeout: "9s" };
    expect(countDirtyPolicies(base, draft)).toBe(2);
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
