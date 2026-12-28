import { describe, expect, it } from "vitest";

import type { TransformRule, UpstreamTransforms } from "@/types";

import {
  CONDITION_MODES,
  TRANSFORM_OPS,
  TRANSFORM_SECTIONS,
  documentFromRules,
  documentIssues,
  emptyParamRow,
  emptyTransformRule,
  formatTransformsExport,
  formatTransformsJson,
  globalRulesEqual,
  globalRulesMixed,
  hasRequestBodyRewrite,
  injectionConflictIssues,
  isBlankRule,
  isProtectedHeader,
  paramValidation,
  parseTransformsImport,
  parseTransformsJson,
  rawPassthroughEnabled,
  ruleValidation,
  rulesFromDocument,
  transformsDocumentEqual,
  transformsExportFileName,
  withoutBlankRules,
} from "./document";

const headerRule = (patch: Partial<TransformRule> = {}): TransformRule => ({
  op: "update",
  name: "x-trace",
  value: "1",
  conditions: [],
  ...patch,
});

const bodyRule = (patch: Partial<TransformRule> = {}): TransformRule => ({
  op: "update",
  path: "temperature",
  value: "0.2",
  conditions: [],
  ...patch,
});

describe("变换动作词表：中文展示、wire 值不变", () => {
  it("十个动作的 wire 值保持英文枚举，label 全部是中文", () => {
    expect(TRANSFORM_OPS.map((op) => op.value)).toEqual([
      "create",
      "update",
      "overwrite",
      "delete",
      "copy",
      "prepend",
      "append",
      "regex_replace",
      "to_upper",
      "to_lower",
    ]);
    for (const op of TRANSFORM_OPS) {
      expect(op.label, op.value).toMatch(/[\u4e00-\u9fa5]/);
      expect(op.label, op.value).not.toBe(op.value);
    }
  });

  it("条件模式也提供中文 label，wire 值保持枚举", () => {
    expect(CONDITION_MODES.map((mode) => mode.value)).toEqual([
      "full",
      "regex",
      "gt",
      "gte",
      "lt",
      "lte",
    ]);
    for (const mode of CONDITION_MODES) expect(mode.label).toMatch(/[\u4e00-\u9fa5]/);
  });

  it("四段配置带中文标题与头/体类型", () => {
    expect(TRANSFORM_SECTIONS.map((section) => section.section)).toEqual([
      "request_headers",
      "request_body",
      "response_headers",
      "response_body",
    ]);
    expect(TRANSFORM_SECTIONS.map((section) => section.kind)).toEqual([
      "header",
      "body",
      "header",
      "body",
    ]);
    for (const section of TRANSFORM_SECTIONS) expect(section.title).toMatch(/[\u4e00-\u9fa5]/);
  });
});

describe("空白规则行＝占位行", () => {
  it("新建的空行是占位，填写任一字段后不再是占位", () => {
    expect(isBlankRule(emptyTransformRule("header"))).toBe(true);
    expect(isBlankRule(emptyTransformRule("body"))).toBe(true);
    expect(isBlankRule({ op: "update", conditions: [] })).toBe(true);
    expect(isBlankRule({} as TransformRule)).toBe(true);
    expect(isBlankRule(headerRule())).toBe(false);
    expect(isBlankRule(bodyRule())).toBe(false);
    expect(isBlankRule(headerRule({ value: "" }))).toBe(false);
    expect(isBlankRule({ op: "delete", conditions: [] } as TransformRule)).toBe(false);
    expect(
      isBlankRule({
        op: "update",
        conditions: [{ field: "model", mode: "full", value: "glm-5.3" }],
      }),
    ).toBe(false);
  });

  it("预览/保存前按段过滤空白行，且不改动原文档", () => {
    const document: UpstreamTransforms = {
      request_headers: [emptyTransformRule("header"), headerRule(), emptyTransformRule("header")],
      request_body: [bodyRule(), emptyTransformRule("body")],
      response_headers: [],
      response_body: [emptyTransformRule("body")],
    };
    const filtered = withoutBlankRules(document);
    expect(filtered.request_headers).toHaveLength(1);
    expect(filtered.request_body).toHaveLength(1);
    expect(filtered.response_headers).toHaveLength(0);
    expect(filtered.response_body).toHaveLength(0);
    expect(document.request_headers).toHaveLength(3);
  });
});

describe("逐条校验：目标、动作字段与 conditions", () => {
  it("合法规则没有错误信息", () => {
    const result = ruleValidation(headerRule(), "request_headers");
    expect(result.message).toBe("");
    expect(result.conditionMessages).toEqual([]);
  });

  it("保护头立即拦截", () => {
    expect(isProtectedHeader("X-Api-Key")).toBe(true);
    expect(ruleValidation(headerRule({ name: "x-api-key" }), "request_headers").message).toContain(
      "保护头",
    );
  });

  it("copy 使用后端 canonical wire 字段：头 source_name、体 source_path/target_path", () => {
    const headerCopy = ruleValidation(
      { op: "copy", name: "x-new", source_name: "x-old", conditions: [] },
      "request_headers",
    );
    expect(headerCopy.message).toBe("");
    // 旧代码写 source_path，后端不认识（会 422），前端必须同样拦截。
    expect(
      ruleValidation(
        { op: "copy", name: "x-new", source_path: "x-old", conditions: [] },
        "request_headers",
      ).message,
    ).toContain("源头名");

    const bodyCopy = ruleValidation(
      { op: "copy", source_path: "temperature", target_path: "top_p", conditions: [] },
      "request_body",
    );
    expect(bodyCopy.message).toBe("");
    // 只给 path 时后端编译目标是空的，规则不生效，前端必须报错。
    expect(
      ruleValidation(
        { op: "copy", path: "top_p", source_path: "temperature", conditions: [] },
        "request_body",
      ).message,
    ).toContain("目标");
  });

  it("必填字段逐类报错：目标 / 源 / 正则 / 值", () => {
    expect(ruleValidation(headerRule({ name: "" }), "request_headers").message).toContain("头名称");
    expect(ruleValidation(bodyRule({ path: "" }), "request_body").message).toContain("目标路径");
    expect(
      ruleValidation(bodyRule({ op: "regex_replace", regex: "" }), "request_body").message,
    ).toContain("正则");
    expect(ruleValidation(headerRule({ op: "overwrite", value: "" }), "request_headers").message).toContain(
      "缺值",
    );
    expect(
      ruleValidation(headerRule({ op: "create", value: "" }), "request_headers").message,
    ).toContain("值");
    // delete / to_upper / to_lower 不需要值。
    expect(ruleValidation(headerRule({ op: "delete", value: "" }), "request_headers").message).toBe(
      "",
    );
    expect(ruleValidation(bodyRule({ op: "to_upper", value: "" }), "request_body").message).toBe(
      "",
    );
  });

  it("空 conditions 逐条报错，且不影响其他条件的判断", () => {
    const missingField = ruleValidation(
      headerRule({ conditions: [{ field: "", mode: "full", value: "x" }] }),
      "request_headers",
    );
    expect(missingField.message).toBe("");
    expect(missingField.conditionMessages).toEqual(["第 1 条条件：缺字段"]);

    const mixed = ruleValidation(
      bodyRule({
        conditions: [
          { field: "model", mode: "full", value: "glm-5.3" },
          { field: "", mode: "full", value: "" },
          { field: "stream", mode: "full", value: "false" },
        ],
      }),
      "request_body",
    );
    expect(mixed.conditionMessages).toEqual([null, "第 2 条条件：缺字段", null]);
  });

  it("整份文档校验忽略空白行，只报告非空白行的问题（保留原始行号）", () => {
    const document: UpstreamTransforms = {
      request_headers: [emptyTransformRule("header"), headerRule({ name: "" }), headerRule()],
      request_body: [],
      response_headers: [],
      response_body: [],
    };
    const issues = documentIssues(document);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ section: "request_headers", index: 1 });
    expect(issues[0]?.message).toContain("头名称");
  });
});

describe("JSON 文档：schema / 必填 / 条件 / 空字段校验", () => {
  const validJson = JSON.stringify({
    request_headers: [{ op: "update", name: "x-trace", value: "slipstream", conditions: [] }],
    request_body: [
      {
        op: "update",
        path: "temperature",
        value: "0.2",
        conditions: [{ field: "model", mode: "full", value: "glm-5.3" }],
      },
      { op: "copy", source_path: "temperature", target_path: "top_p", conditions: [] },
    ],
    response_headers: [],
    response_body: [],
  });

  it("合法 JSON 解析成与可视化共用的同一 document", () => {
    const result = parseTransformsJson(validJson);
    expect(result.issues).toEqual([]);
    expect(result.document).not.toBeNull();
    expect(result.document?.request_headers[0]).toMatchObject({ op: "update", name: "x-trace" });
    expect(result.document?.request_body[1]).toMatchObject({
      op: "copy",
      source_path: "temperature",
      target_path: "top_p",
    });
    expect(result.document?.request_body[0]?.conditions[0]).toEqual({
      field: "model",
      mode: "full",
      value: "glm-5.3",
    });
  });

  it("非法 JSON 文本不产生 document，只报解析错误", () => {
    const result = parseTransformsJson('{"request_headers": [}');
    expect(result.document).toBeNull();
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain("JSON");
  });

  it("schema：顶层必须是对象、段必须是数组、规则必须是对象", () => {
    expect(parseTransformsJson("[]").document).toBeNull();
    expect(parseTransformsJson('{"request_headers": {}}').issues[0]?.message).toContain("数组");
    expect(parseTransformsJson('{"request_headers": [1]}').issues[0]?.message).toContain("对象");
    expect(parseTransformsJson('{"headers": []}').issues[0]?.message).toContain("未知字段");
  });

  it("schema：拒绝未知字段与非 canonical copy 字段", () => {
    const unknown = parseTransformsJson(
      JSON.stringify({ request_headers: [{ op: "update", name: "x", path: "a", conditions: [] }] }),
    );
    expect(unknown.document).toBeNull();
    expect(unknown.issues[0]?.message).toContain("未知字段");

    const legacyCopy = parseTransformsJson(
      JSON.stringify({ request_headers: [{ op: "copy", name: "x", source_path: "y" }] }),
    );
    expect(legacyCopy.document).toBeNull();
    expect(legacyCopy.issues[0]?.message).toContain("未知字段");
  });

  it("必填：op 缺失/非法、value 类型错误都拒绝", () => {
    expect(
      parseTransformsJson(JSON.stringify({ request_headers: [{ name: "x", value: "1" }] }))
        .issues[0]?.message,
    ).toContain("op");
    expect(
      parseTransformsJson(JSON.stringify({ request_headers: [{ op: "explode", name: "x" }] }))
        .issues[0]?.message,
    ).toContain("动作");
    expect(
      parseTransformsJson(
        JSON.stringify({ request_headers: [{ op: "update", name: "x", value: 1 }] }),
      ).issues[0]?.message,
    ).toContain("字符串");
  });

  it("空字段与非空白占位行：空规则静默丢弃，其余规则进入 document", () => {
    const result = parseTransformsJson(
      JSON.stringify({
        request_headers: [
          {},
          { op: "update", name: "", value: "" },
          { op: "update", name: "x-ok", value: "1" },
        ],
      }),
    );
    expect(result.issues).toEqual([]);
    expect(result.document?.request_headers).toHaveLength(1);
    expect(result.document?.request_headers[0]?.name).toBe("x-ok");
  });

  it("conditions：必须是数组、字段必填、模式/值必填", () => {
    const notArray = parseTransformsJson(
      JSON.stringify({
        request_headers: [{ op: "update", name: "x", value: "1", conditions: "no" }],
      }),
    );
    expect(notArray.issues[0]?.message).toContain("conditions");

    const badMode = parseTransformsJson(
      JSON.stringify({
        request_headers: [
          {
            op: "update",
            name: "x",
            value: "1",
            conditions: [{ field: "model", mode: "eq", value: "a" }],
          },
        ],
      }),
    );
    expect(badMode.issues[0]?.message).toContain("模式");

    const emptyField = parseTransformsJson(
      JSON.stringify({
        request_headers: [
          {
            op: "update",
            name: "x",
            value: "1",
            conditions: [{ field: "", mode: "full", value: "a" }],
          },
        ],
      }),
    );
    expect(emptyField.issues[0]?.message).toContain("field");

    const emptyValue = parseTransformsJson(
      JSON.stringify({
        request_headers: [
          {
            op: "update",
            name: "x",
            value: "1",
            conditions: [{ field: "model", mode: "full", value: "" }],
          },
        ],
      }),
    );
    expect(emptyValue.issues[0]?.message).toContain("value");
  });

  it("保护头在 JSON 保存前就被拦截", () => {
    const result = parseTransformsJson(
      JSON.stringify({
        request_headers: [{ op: "update", name: "Authorization", value: "x", conditions: [] }],
      }),
    );
    expect(result.document).toBeNull();
    expect(result.issues[0]?.message).toContain("保护头");
  });
});

describe("可视化 ↔ JSON 共用同一 document", () => {
  it("format 后再 parse 得到同一份文档（空白行被丢掉）", () => {
    const document: UpstreamTransforms = {
      request_headers: [
        emptyTransformRule("header"),
        headerRule(),
        { op: "delete", name: "x-old", conditions: [] },
      ],
      request_body: [
        bodyRule({
          conditions: [{ field: "model", mode: "full", value: "glm-5.3" }],
        }),
        { op: "copy", source_path: "temperature", target_path: "top_p", conditions: [] },
        emptyTransformRule("body"),
      ],
      response_headers: [
        headerRule({ op: "regex_replace", name: "x-out", regex: "a+", replacement: "b" }),
      ],
      response_body: [],
    };
    const text = formatTransformsJson(document);
    const parsed = parseTransformsJson(text);
    expect(parsed.issues).toEqual([]);
    expect(parsed.document).toEqual(withoutBlankRules(document));
    expect(formatTransformsJson(parsed.document as UpstreamTransforms)).toBe(text);
  });

  it("format 使用 wire 字段（不做中文化）与稳定 key 顺序", () => {
    const text = formatTransformsJson({
      request_headers: [headerRule()],
      request_body: [],
      response_headers: [],
      response_body: [],
    });
    expect(text).toContain('"op": "update"');
    expect(text.indexOf('"name"')).toBeLessThan(text.indexOf('"value"'));
    expect(text).not.toContain("更新");
  });
});
describe("全局改写规则（票 124）", () => {
  it("body 动作路径含数组下标时拒绝，条件字段仍可用下标", () => {
    const rule = {
      op: "update" as const,
      path: "messages.0.role",
      value: "system",
      conditions: [{ field: "messages.0.role", mode: "full" as const, value: "developer" }],
    };
    expect(ruleValidation(rule, "request_body").message).toContain("数组下标");
    expect(ruleValidation(rule, "request_body").conditionMessages).toEqual([null]);
  });

  it("条件行与无条件行混用可判定（空白占位行不算无条件行）", () => {
    const conditional = {
      request_body: [
        {
          op: "update" as const,
          path: "max_tokens",
          value: "777",
          conditions: [{ field: "messages.0.role", mode: "full" as const, value: "developer" }],
        },
      ],
      request_headers: [],
      response_headers: [],
      response_body: [],
    };
    expect(globalRulesMixed(conditional)).toBe(false);
    expect(globalRulesMixed({ ...conditional, request_headers: [emptyTransformRule("header")] })).toBe(
      false,
    );
    expect(globalRulesMixed({ ...conditional, request_body: [...conditional.request_body, headerRule()] })).toBe(
      true,
    );
  });

  it("契约行与编辑态文档往返一致，四段全空收敛为 null", () => {
    const rows = {
      request_body: [
        {
          op: "update",
          path: "max_tokens",
          value: "777",
          conditions: [{ field: "messages.0.role", mode: "full" as const, value: "developer" }],
        },
      ],
    };
    const document = documentFromRules(rows);
    expect(document.request_body[0]?.path).toBe("max_tokens");
    expect(rulesFromDocument(document)?.request_body).toEqual(rows.request_body);
    expect(rulesFromDocument(documentFromRules(null))).toBeNull();
    expect(
      rulesFromDocument(documentFromRules({ request_body: [{ op: "update", path: "" }] })),
    ).toBeNull();
  });
});


describe("参数表达式（票 126，llm.models[].transformation）", () => {
  const withParams = (rows: { field: string; expression: string }[]): UpstreamTransforms => ({
    request_headers: [],
    request_body: [],
    response_headers: [],
    response_body: [],
    request_params: rows,
  });

  it("format 只在有表达式时写 request_params，空白行被过滤", () => {
    const empty = formatTransformsJson(withParams([emptyParamRow()]));
    expect(empty).not.toContain("request_params");
    const text = formatTransformsJson(
      withParams([
        { field: " temperature ", expression: 'llmRequest.model == "x" ? 0.1 : 0.2' },
        emptyParamRow(),
      ]),
    );
    expect(text).toContain('"request_params"');
    expect(text).toContain('"field": "temperature"');
    expect(text).toContain('llmRequest.model == \\"x\\" ? 0.1 : 0.2');
  });

  it("只有参数表达式时不塌缩成空文档，且能往返", () => {
    const document = withParams([{ field: "top_p", expression: "1.1" }]);
    const text = formatTransformsJson(document);
    const parsed = parseTransformsJson(text);
    expect(parsed.issues).toEqual([]);
    expect(parsed.document?.request_params).toEqual([{ field: "top_p", expression: "1.1" }]);
    expect(parsed.document?.request_body).toEqual([]);
    expect(withoutBlankRules(parsed.document as UpstreamTransforms)).toEqual(document);
  });

  it("字段名带点号或方括号拒绝：网关把键当字面量，不形成嵌套", () => {
    for (const field of ["messages.0.role", "messages[0].role"]) {
      expect(paramValidation({ field, expression: "1" })).toContain("顶层字段");
      const parsed = parseTransformsJson(formatTransformsJson(withParams([{ field, expression: "1" }])));
      expect(parsed.document).toBeNull();
      expect(parsed.issues[0]?.message).toContain("顶层字段");
    }
  });

  it("缺表达式与重复字段都在保存前拦住", () => {
    const missing = parseTransformsJson(
      JSON.stringify({ request_params: [{ field: "temperature", expression: "  " }] }),
    );
    expect(missing.document).toBeNull();
    expect(missing.issues[0]?.message).toContain("缺表达式");
    const duplicate = parseTransformsJson(
      JSON.stringify({
        request_params: [
          { field: "temperature", expression: "1" },
          { field: "temperature", expression: "2" },
        ],
      }),
    );
    expect(duplicate.document).toBeNull();
    expect(duplicate.issues[0]?.message).toContain("重复");
    expect(documentIssues(withParams([{ field: "messages.0.role", expression: "1" }]))).toHaveLength(
      1,
    );
  });

  it("F14：契约行读入 request_params，写回保真不丢；只有参数表达式也不塌缩成 null", () => {
    const rows = {
      request_body: [
        {
          op: "update" as const,
          path: "max_tokens",
          value: "777",
          conditions: [],
        },
      ],
      request_params: [{ field: "temperature", expression: "llmRequest.tier == 'pro' ? 0.2 : 0.7" }],
    };
    const document = documentFromRules(rows);
    expect(document.request_params).toEqual(rows.request_params);
    const payload = rulesFromDocument(document);
    expect(payload?.request_body).toEqual(rows.request_body);
    expect(payload?.request_params).toEqual(rows.request_params);

    const paramsOnly = rulesFromDocument(documentFromRules({ request_params: rows.request_params }));
    expect(paramsOnly?.request_params).toEqual(rows.request_params);
    expect(paramsOnly?.request_body).toEqual([]);

    const withBlank = documentFromRules({
      request_params: [emptyParamRow(), ...rows.request_params, { field: " ", expression: " " }],
    });
    expect(withBlank.request_params).toEqual(rows.request_params);
    expect(rulesFromDocument(withBlank)?.request_params).toEqual(rows.request_params);
  });
});

describe("原始改写直通（票 211，段级二选一）", () => {
  const rawExpression =
    'json(request.body).with(b, b.merge({"temperature": 0.0})) == null ? request.body : toJson(json(request.body).with(b, b.merge({"temperature": 0.0})))';

  it("JSON 视图能承载直通段且往返一致；空则不写键，老文档字节不变", () => {
    const withRaw = parseTransformsJson(JSON.stringify({ request_body_raw: rawExpression }));
    expect(withRaw.issues).toEqual([]);
    expect(withRaw.document?.request_body_raw).toBe(rawExpression);
    expect(withRaw.document?.response_body_raw ?? "").toBe("");
    expect(withRaw.document?.request_body).toEqual([]);

    const text = formatTransformsJson(withRaw.document as UpstreamTransforms);
    expect(text).toContain('"request_body_raw"');
    const reparsed = parseTransformsJson(text);
    expect(reparsed.issues).toEqual([]);
    expect(reparsed.document).toEqual(withRaw.document);
    expect(formatTransformsJson(reparsed.document as UpstreamTransforms)).toBe(text);

    // 空白直通等于未配置：不写该键，读写一轮后字节不变。
    const legacy: UpstreamTransforms = {
      request_headers: [headerRule()],
      request_body: [],
      response_headers: [],
      response_body: [],
    };
    const legacyText = formatTransformsJson(legacy);
    expect(legacyText).not.toContain("request_body_raw");
    expect(legacyText).not.toContain("response_body_raw");
    const blank = formatTransformsJson({ ...legacy, request_body_raw: "   " });
    expect(blank).toBe(legacyText);
    const blankParsed = parseTransformsJson(blank);
    expect(blankParsed.document?.request_body_raw ?? "").toBe("");
    // 响应体直通键同样进 JSON 视图（全局级后端接受，上游级保存期拒绝）。
    const withResponseRaw = parseTransformsJson(
      JSON.stringify({ response_body_raw: "response.body" }),
    );
    expect(withResponseRaw.document?.response_body_raw).toBe("response.body");
    expect(
      formatTransformsJson(withResponseRaw.document as UpstreamTransforms),
    ).toContain('"response_body_raw"');
  });

  it("直通键不是改写段：不会变成两个新段或未知字段", () => {
    // 派生陷阱（2026-12-20 核实）：两个直通键进了响应模型后必须排除在「改写段」之外。
    expect(TRANSFORM_SECTIONS.map((meta) => meta.section)).toEqual([
      "request_headers",
      "request_body",
      "response_headers",
      "response_body",
    ]);
    const parsed = parseTransformsJson(JSON.stringify({ request_body_raw: "request.body" }));
    expect(parsed.issues).toEqual([]);
    expect(Array.isArray(parsed.document?.request_body_raw)).toBe(false);
    expect(parsed.document?.request_body).toEqual([]);
    // 非字符串的直通值按非法处理，并带段 + 行坐标（票 218 / 27）。
    const bad = parseTransformsJson(JSON.stringify({ request_body_raw: ["x"] }));
    expect(bad.document).toBeNull();
    expect(bad.issues[0]?.message).toContain("字符串");
    expect(bad.issues[0]).toMatchObject({ section: "request_body", index: 0 });
  });

  it("JSON 视图与导入都把同段结构化行 + 直通文本按非法处理（只报错不产出草稿）", () => {
    const jsonConflict = parseTransformsJson(
      JSON.stringify({
        request_body: [{ op: "update", path: "temperature", value: "0.2", conditions: [] }],
        request_body_raw: rawExpression,
      }),
    );
    expect(jsonConflict.document).toBeNull();
    expect(
      jsonConflict.issues.some(
        (issue) =>
          issue.section === "request_body" &&
          issue.index === 0 &&
          issue.message.includes("该段只能二选一"),
      ),
    ).toBe(true);

    const responseConflict = parseTransformsJson(
      JSON.stringify({
        response_body: [{ op: "update", path: "x", value: "1", conditions: [] }],
        response_body_raw: "response.body",
      }),
    );
    expect(responseConflict.document).toBeNull();
    expect(
      responseConflict.issues.some(
        (issue) =>
          issue.section === "response_body" &&
          issue.index === 0 &&
          issue.message.includes("该段只能二选一"),
      ),
    ).toBe(true);

    const importConflict = parseTransformsImport(
      JSON.stringify({
        schema_version: 1,
        exported_at_ms: 1730000000000,
        transforms: {
          request_body: [{ op: "update", path: "x", value: "1", conditions: [] }],
          request_body_raw: "request.body",
        },
      }),
    );
    expect(importConflict.document).toBeNull();
    expect(importConflict.issues).toHaveLength(1);
    expect(importConflict.issues[0]).toMatchObject({
      section: "request_body",
      index: 0,
      coordinate: "请求体改写 第 1 行",
    });
    expect(importConflict.issues[0]?.label).toContain("该段只能二选一");
  });

  it("同一段的结构化行与直通文本同时非空：文档校验给出「该段只能二选一」并阻塞保存", () => {
    const document: UpstreamTransforms = {
      request_headers: [],
      request_body: [bodyRule()],
      response_headers: [],
      response_body: [],
      request_body_raw: rawExpression,
    };
    const issues = documentIssues(document);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.section).toBe("request_body");
    expect(issues[0]?.message).toContain("该段只能二选一");
    // 清空其一即恢复合法。
    const fixed: UpstreamTransforms = { ...document, request_body: [] };
    expect(documentIssues(fixed)).toEqual([]);
  });

  it("全局混用判定把直通文本算作无条件行", () => {
    const conditional = {
      request_body: [
        {
          op: "update" as const,
          path: "max_tokens",
          value: "777",
          conditions: [{ field: "model", mode: "full" as const, value: "glm-5.3" }],
        },
      ],
      request_headers: [],
      response_headers: [],
      response_body: [],
    };
    expect(globalRulesMixed({ ...conditional, request_body_raw: rawExpression })).toBe(true);
    expect(globalRulesMixed({ ...conditional, request_body_raw: "" })).toBe(false);
  });

  it("契约行与编辑态文档往返携带直通键", () => {
    const rows = { request_body_raw: rawExpression };
    const document = documentFromRules(rows);
    expect(document.request_body_raw).toBe(rawExpression);
    expect(rulesFromDocument(document)?.request_body_raw).toBe(rawExpression);
    // 全空收敛为 null（与结构化行同一口径）。
    expect(rulesFromDocument(documentFromRules({ request_body_raw: "  " }))).toBeNull();
  });

  it("withoutBlankRules 保留非空直通文本并裁掉空白", () => {
    const document: UpstreamTransforms = {
      request_headers: [],
      request_body: [],
      response_headers: [],
      response_body: [],
      request_body_raw: "  request.body  ",
      response_body_raw: "   ",
    };
    const filtered = withoutBlankRules(document);
    expect(filtered.request_body_raw).toBe("request.body");
    expect(filtered.response_body_raw ?? "").toBe("");
  });

  it("直通入口按段与层级开放：请求体两层级，响应体只给全局，头两段永不直通（票 211 / 217）", () => {
    for (const level of ["upstream", "global"] as const) {
      expect(rawPassthroughEnabled("request_headers", level)).toBe(false);
      expect(rawPassthroughEnabled("response_headers", level)).toBe(false);
      expect(rawPassthroughEnabled("request_body", level)).toBe(true);
    }
    expect(rawPassthroughEnabled("response_body", "upstream")).toBe(false);
    expect(rawPassthroughEnabled("response_body", "global")).toBe(true);
  });

  it("响应体直通与同段结构化行二选一，契约行与编辑态文档往返保留（票 217）", () => {
    const document: UpstreamTransforms = {
      request_headers: [],
      request_body: [],
      response_headers: [],
      response_body: [bodyRule()],
      response_body_raw: "response.body",
    };
    const issues = documentIssues(document);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.section).toBe("response_body");
    expect(issues[0]?.message).toContain("该段只能二选一");
    const fixed: UpstreamTransforms = { ...document, response_body: [] };
    expect(documentIssues(fixed)).toEqual([]);
    const roundTrip = rulesFromDocument(documentFromRules({ response_body_raw: "response.body" }));
    expect(roundTrip?.response_body_raw).toBe("response.body");
    expect(roundTrip?.response_body).toEqual([]);
  });
});

describe("注入与请求体改写互斥（票 214）", () => {
  const rawExpression = "request.body";
  const empty = (): UpstreamTransforms => ({
    request_headers: [],
    request_body: [],
    response_headers: [],
    response_body: [],
  });

  it("请求体改写判据覆盖结构化行与直通文本，空白不算", () => {
    expect(hasRequestBodyRewrite(empty())).toBe(false);
    expect(hasRequestBodyRewrite({ ...empty(), request_body: [emptyTransformRule("body")] })).toBe(
      false,
    );
    expect(hasRequestBodyRewrite({ ...empty(), request_body: [bodyRule()] })).toBe(true);
    expect(hasRequestBodyRewrite({ ...empty(), request_body_raw: rawExpression })).toBe(true);
    expect(hasRequestBodyRewrite({ ...empty(), request_body_raw: "   " })).toBe(false);
    // 只有响应头/响应体改写不算请求体改写。
    expect(
      hasRequestBodyRewrite({
        ...empty(),
        request_headers: [headerRule()],
        response_body: [bodyRule()],
      }),
    ).toBe(false);
  });

  it("注入开启且请求体有结构化改写时给出「请先移除其一」，关注入不报", () => {
    const document: UpstreamTransforms = { ...empty(), request_body: [bodyRule()] };
    const issues = injectionConflictIssues(
      document,
      true,
      "网关策略 › 流量策略 › 全局改写规则",
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.section).toBe("request_body");
    expect(issues[0]?.message).toContain("请先移除其一");
    expect(issues[0]?.message).toContain("网关策略 › 流量策略 › 全局改写规则");
    expect(injectionConflictIssues(document, false)).toEqual([]);
    // 清掉请求体改写即不再冲突。
    expect(injectionConflictIssues({ ...empty(), request_body: [] }, true)).toEqual([]);
  });

  it("直通请求体文本与注入同样互斥（不是只拦结构化行）", () => {
    const document: UpstreamTransforms = { ...empty(), request_body_raw: rawExpression };
    const issues = injectionConflictIssues(document, true, "上游详情 › 改写规则");
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toContain("请先移除其一");
    expect(issues[0]?.message).toContain("上游详情 › 改写规则");
  });

  it("documentIssues 接收注入选项：开启时并入阻断问题，默认行为不变", () => {
    const document: UpstreamTransforms = { ...empty(), request_body: [bodyRule()] };
    expect(documentIssues(document)).toEqual([]);
    const issues = documentIssues(document, {
      injectionOn: true,
      injectionLocation: "上游详情 › 改写规则",
    });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.message).toContain("请先移除其一");
    expect(issues[0]?.message).toContain("上游详情 › 改写规则");
    expect(
      documentIssues({ ...document, request_headers: [headerRule()] }, { injectionOn: true }),
    ).toHaveLength(1);
  });

  it("票 211 的段级二选一与票 214 的注入互斥是两条独立规则，同时命中时两条都在", () => {
    const document: UpstreamTransforms = {
      ...empty(),
      request_body: [bodyRule()],
      request_body_raw: rawExpression,
    };
    const issues = documentIssues(document, { injectionOn: true });
    expect(issues.some((issue) => issue.message.includes("该段只能二选一"))).toBe(true);
    expect(issues.some((issue) => issue.message.includes("请先移除其一"))).toBe(true);
    expect(issues).toHaveLength(2);
  });
});

describe("导入导出（票 218）", () => {
  const exportedAtMs = 1730000000000;
  const document = (): UpstreamTransforms => ({
    request_headers: [headerRule()],
    request_body: [bodyRule()],
    response_headers: [],
    response_body: [],
    request_params: [{ field: "temperature", expression: "0.2" }],
    response_body_raw: "response.body",
  });

  it("导出是包装式：版本号与导出时间在外层，规则文档在内层且不混入版本键", () => {
    const text = formatTransformsExport(document(), exportedAtMs);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    expect(Object.keys(parsed)).toEqual(["schema_version", "exported_at_ms", "transforms"]);
    expect(parsed.schema_version).toBe(1);
    expect(parsed.exported_at_ms).toBe(exportedAtMs);
    expect(typeof parsed.transforms).toBe("object");
    expect(parsed.transforms).not.toBeNull();
    const inner = parsed.transforms as Record<string, unknown>;
    expect(inner.schema_version).toBeUndefined();
    expect(inner.exported_at_ms).toBeUndefined();
    expect(inner.request_headers).toEqual([
      { op: "update", name: "x-trace", conditions: [], value: "1" },
    ]);
    expect(inner.response_body_raw).toBe("response.body");
    expect(inner.request_params).toEqual([{ field: "temperature", expression: "0.2" }]);
    // 规则文档本体仍与 JSON 视图同形状（不把包装字段写进文档模型）。
    expect(inner).toEqual(JSON.parse(formatTransformsJson(document())));
  });

  it("导出文件名口径：slipstream-transforms-<层级>-<UTC 日期>.json", () => {
    expect(transformsExportFileName("upstream", exportedAtMs)).toBe(
      "slipstream-transforms-upstream-2024-10-27.json",
    );
    expect(transformsExportFileName("global", exportedAtMs)).toBe(
      "slipstream-transforms-global-2024-10-27.json",
    );
  });

  it("导入读导出文件：包装式往返一致，直通键随文档带入且不校验表达式", () => {
    const exported = formatTransformsExport(document(), exportedAtMs);
    const result = parseTransformsImport(exported);
    expect(result.issues).toEqual([]);
    expect(result.schemaVersion).toBe(1);
    expect(result.exportedAtMs).toBe(exportedAtMs);
    expect(result.document).toEqual(withoutBlankRules(document()));

    const raw = parseTransformsImport(
      JSON.stringify({
        schema_version: 1,
        exported_at_ms: exportedAtMs,
        transforms: { request_body_raw: "this is not a valid CEL expression !!" },
      }),
    );
    expect(raw.issues).toEqual([]);
    expect(raw.document?.request_body_raw).toBe("this is not a valid CEL expression !!");
  });

  it("非法文件报「段名 + 行号」：第 2 行的问题坐标是「请求体改写 第 2 行」", () => {
    const result = parseTransformsImport(
      JSON.stringify({
        schema_version: 1,
        exported_at_ms: exportedAtMs,
        transforms: {
          request_headers: [{ op: "update", name: "x-trace", value: "1", conditions: [] }],
          request_body: [
            { op: "update", path: "temperature", value: "0.2", conditions: [] },
            { op: "update", path: "", value: "1", conditions: [] },
          ],
        },
      }),
    );
    expect(result.document).toBeNull();
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({
      section: "request_body",
      index: 1,
      coordinate: "请求体改写 第 2 行",
    });
    expect(result.issues[0]?.label).toBe("请求体改写 第 2 行：缺目标路径");
  });

  it("非法文件报「段名 + 行号」：保护头与参数表达式同样带坐标", () => {
    const header = parseTransformsImport(
      JSON.stringify({
        schema_version: 1,
        transforms: {
          request_headers: [{ op: "update", name: "Authorization", value: "x", conditions: [] }],
        },
      }),
    );
    expect(header.document).toBeNull();
    expect(header.issues[0]?.coordinate).toBe("请求头改写 第 1 行");
    expect(header.issues[0]?.label).toContain("保护头");

    const params = parseTransformsImport(
      JSON.stringify({
        schema_version: 1,
        transforms: { request_params: [{ field: "messages.0.role", expression: "1" }] },
      }),
    );
    expect(params.document).toBeNull();
    expect(params.issues[0]?.coordinate).toBe("参数表达式 第 1 行");
    expect(params.issues[0]?.label).toContain("顶层字段");
  });

  it("形状校验：JSON 解析失败、裸规则文档、缺版本号/内层文档、未知字段都拒绝", () => {
    const malformed = parseTransformsImport('{"schema_version": 1, ');
    expect(malformed.document).toBeNull();
    expect(malformed.issues[0]?.label).toContain("JSON 解析失败");

    const bare = parseTransformsImport(JSON.stringify({ request_headers: [] }));
    expect(bare.document).toBeNull();
    expect(bare.issues[0]?.coordinate).toBe("外层");
    expect(bare.issues[0]?.label).toContain("transforms");

    const noVersion = parseTransformsImport(JSON.stringify({ transforms: {} }));
    expect(noVersion.document).toBeNull();
    expect(noVersion.issues[0]?.label).toContain("schema_version");

    const wrongVersion = parseTransformsImport(
      JSON.stringify({ schema_version: 2, transforms: {} }),
    );
    expect(wrongVersion.document).toBeNull();
    expect(wrongVersion.issues[0]?.label).toContain("不支持的 schema_version");

    const badTime = parseTransformsImport(
      JSON.stringify({ schema_version: 1, exported_at_ms: "yesterday", transforms: {} }),
    );
    expect(badTime.document).toBeNull();
    expect(badTime.issues[0]?.label).toContain("exported_at_ms");

    const unknownOuter = parseTransformsImport(
      JSON.stringify({ schema_version: 1, transforms: {}, meta: {} }),
    );
    expect(unknownOuter.document).toBeNull();
    expect(unknownOuter.issues[0]?.label).toContain("未知字段");

    const nonObjectInner = parseTransformsImport(JSON.stringify({ schema_version: 1, transforms: [] }));
    expect(nonObjectInner.document).toBeNull();
    expect(nonObjectInner.issues[0]?.label).toContain("transforms");

    const unknownInner = parseTransformsImport(
      JSON.stringify({ schema_version: 1, transforms: { headers: [] } }),
    );
    expect(unknownInner.document).toBeNull();
    expect(unknownInner.issues[0]?.coordinate).toBe("规则文档");
    expect(unknownInner.issues[0]?.label).toContain("未知字段");

    const badRawType = parseTransformsImport(
      JSON.stringify({ schema_version: 1, transforms: { request_body_raw: ["x"] } }),
    );
    expect(badRawType.document).toBeNull();
    expect(badRawType.issues[0]).toMatchObject({
      section: "request_body",
      index: 0,
      coordinate: "请求体改写 第 1 行",
    });
    expect(badRawType.issues[0]?.label).toContain("字符串");
  });
});

describe("F17：wire 与 canonical 形状的语义相等（不把合法格式化当脏）", () => {
  // 后端 GET 的 Out 行带齐所有字段（未用为 null），JSON 解析后的编辑态省略未用字段。
  const wire = {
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
    request_params: [],
    request_body_raw: "",
    response_body_raw: "",
  } as unknown as UpstreamTransforms;
  const canonical = parseTransformsJson(formatTransformsJson(wire)).document!;

  it("旧口径字符串形态确实不同，但 canonical wire 语义相等", () => {
    expect(JSON.stringify(withoutBlankRules(canonical))).not.toBe(
      JSON.stringify(withoutBlankRules(wire)),
    );
    expect(transformsDocumentEqual(wire, canonical)).toBe(true);
    expect(transformsDocumentEqual(canonical, wire)).toBe(true);
    // 空文档默认形状与缺省空数组/空直通文本同语义。
    const empty = {
      request_headers: [],
      request_body: [],
      response_headers: [],
      response_body: [],
      request_params: [],
    };
    expect(transformsDocumentEqual(wire, { ...empty, request_headers: wire.request_headers })).toBe(
      true,
    );
  });

  it("空白占位行/纯空白直通文本不算改动；真实规则内容或直通表达式改动才算脏", () => {
    const withBlankPlaceholder: UpstreamTransforms = {
      ...canonical,
      request_headers: [...canonical.request_headers, emptyTransformRule("header")],
      request_body: [emptyTransformRule("body")],
      request_params: [emptyParamRow()],
      request_body_raw: "   \n  ",
    };
    expect(transformsDocumentEqual(wire, withBlankPlaceholder)).toBe(true);

    const changedValue: UpstreamTransforms = {
      ...canonical,
      request_headers: canonical.request_headers.map((rule) => ({ ...rule, value: "2" })),
    };
    expect(transformsDocumentEqual(wire, changedValue)).toBe(false);

    const withCondition = parseTransformsJson(
      formatTransformsJson({
        ...canonical,
        request_headers: [
          { ...canonical.request_headers[0]!, conditions: [{ field: "model", mode: "full", value: "gpt-a" }] },
        ],
      }),
    ).document!;
    expect(transformsDocumentEqual(wire, withCondition)).toBe(false);

    const wireObject = JSON.parse(formatTransformsJson(wire)) as Record<string, unknown>;
    const withRaw = parseTransformsJson(
      JSON.stringify({ ...wireObject, request_body_raw: "request.body.temperature" }),
    ).document!;
    expect(transformsDocumentEqual(wire, withRaw)).toBe(false);
  });

  it("全局改写 wire 配置与编辑态 canonical 规则文档同语义；真实改字段或清空才有差异", () => {
    const rawGlobal = {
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
      request_body_raw: "   ",
      response_body_raw: "",
    };
    const canonicalGlobal = parseTransformsJson(
      formatTransformsJson(documentFromRules(rawGlobal as never)),
    ).document!;
    expect(globalRulesEqual(rawGlobal as never, rulesFromDocument(canonicalGlobal))).toBe(true);
    expect(globalRulesEqual(null, {})).toBe(true);
    const changed = rulesFromDocument(canonicalGlobal);
    changed!.request_headers![0]!.value = "2";
    expect(globalRulesEqual(rawGlobal as never, changed)).toBe(false);
    expect(globalRulesEqual(rawGlobal as never, null)).toBe(false);
  });
});
