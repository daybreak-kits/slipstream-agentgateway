import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/control-plane/errors";

import {
  draftsAfterPriceImport,
  draftsFromPriceDocument,
  formatPriceDocument,
  normalizePriceImportErrors,
  parsePriceDocumentJson,
  priceDocumentHasChanges,
  priceImportConfirmDescription,
  type PriceDocument,
  type PriceModelRef,
} from "./document";

const models: PriceModelRef[] = [
  { id: "m1", name: "gpt-a" },
  { id: "m2", name: "claude-b" },
];

const exported = {
  schema_version: 1,
  exported_at_ms: 1730000000000,
  meta: { cache_prices: "on_model_row" },
  upstream_models: [
    {
      id: "m1",
      name: "gpt-a",
      model_type: "chat",
      cost_input_per_1m: "1.500000",
      cost_output_per_1m: null,
      markup: "1.2000",
    },
    {
      id: "m2",
      name: "claude-b",
      model_type: "chat",
      cost_input_per_1m: "",
      cost_output_per_1m: "3",
      markup: null,
    },
  ],
};

function documentWith(rows: unknown[], extra: Record<string, unknown> = {}) {
  return JSON.stringify({ schema_version: 1, upstream_models: rows, ...extra });
}

function issuesOf(text: string, refs: PriceModelRef[] = models) {
  return parsePriceDocumentJson(text, refs).issues.map((issue) => issue.message);
}

describe("价目 JSON 文档：解析与形状校验", () => {
  it("合法导出文件解析为规范化文档（空串归一为 null）", () => {
    const result = parsePriceDocumentJson(JSON.stringify(exported), models);
    expect(result.issues).toEqual([]);
    expect(result.document).not.toBeNull();
    expect(result.document?.schema_version).toBe(1);
    expect(result.document?.exported_at_ms).toBe(1730000000000);
    expect(result.document?.meta).toEqual({ cache_prices: "on_model_row" });
    expect(result.document?.upstream_models).toHaveLength(2);
    expect(result.document?.upstream_models[0]).toEqual({
      id: "m1",
      name: "gpt-a",
      model_type: "chat",
      cost_input_per_1m: "1.500000",
      cost_output_per_1m: null,
      cache_read_per_1m: null,
      cache_write_per_1m: null,
      markup: "1.2000",
    });
    expect(result.document?.upstream_models[1]).toEqual({
      id: "m2",
      name: "claude-b",
      model_type: "chat",
      cost_input_per_1m: null,
      cost_output_per_1m: "3",
      cache_read_per_1m: null,
      cache_write_per_1m: null,
      markup: null,
    });
  });

  it("JSON 语法错误逐条报错且不产出文档", () => {
    const result = parsePriceDocumentJson("{", models);
    expect(result.document).toBeNull();
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain("JSON 解析失败");
  });

  it("顶层必须是对象，upstream_models 必填且非空", () => {
    expect(issuesOf("[]")).toEqual(["JSON 顶层必须是对象"]);
    expect(issuesOf(JSON.stringify({ schema_version: 1 }))).toEqual(["缺少 upstream_models 数组"]);
    expect(issuesOf(JSON.stringify({ schema_version: 1, upstream_models: {} }))).toEqual([
      "upstream_models 必须是数组",
    ]);
    expect(issuesOf(JSON.stringify({ schema_version: 1, upstream_models: [] }))).toEqual([
      "upstream_models 不能为空（至少一行）",
    ]);
  });

  it("未知顶层字段与未知行字段被拒绝", () => {
    const topLevel = issuesOf(JSON.stringify({ ...exported, extra: true }));
    expect(topLevel.some((message) => message.includes("extra"))).toBe(true);

    const rowLevel = issuesOf(documentWith([{ id: "m1", name: "gpt-a", enabled: true }]));
    expect(
      rowLevel.some((message) => message.includes("未知字段") && message.includes("enabled")),
    ).toBe(true);
  });

  it("schema_version / exported_at_ms / meta 类型严格校验", () => {
    expect(issuesOf(JSON.stringify({ ...exported, schema_version: 2 }))).toEqual([
      "不支持的 schema_version，当前仅支持 1",
    ]);
    expect(issuesOf(JSON.stringify({ ...exported, schema_version: "1" }))).toContain(
      "schema_version 必须是整数",
    );
    expect(issuesOf(JSON.stringify({ ...exported, exported_at_ms: 1.5 }))).toContain(
      "exported_at_ms 必须是整数毫秒时间戳",
    );
    expect(issuesOf(JSON.stringify({ ...exported, meta: [] }))).toEqual(["meta 必须是对象或 null"]);
  });

  it("缺少 schema_version 时按后端默认值 1 接受", () => {
    const result = parsePriceDocumentJson(
      JSON.stringify({ upstream_models: [{ id: "m1", cost_input_per_1m: "2" }] }),
      models,
    );
    expect(result.issues).toEqual([]);
    expect(result.document?.schema_version).toBe(1);
  });
});

describe("价目 JSON 文档：逐行定位与字段校验", () => {
  it("id/name 至少一个，且按后端规则定位（id 优先）", () => {
    expect(issuesOf(documentWith([{ cost_input_per_1m: "1" }]))).toEqual([
      "缺少 id 或 name，无法定位上游模型",
    ]);
    expect(issuesOf(documentWith([{ id: "", name: "   ", cost_input_per_1m: "1" }]))).toEqual([
      "缺少 id 或 name，无法定位上游模型",
    ]);
    const byId = parsePriceDocumentJson(
      documentWith([{ id: " m1 ", name: "claude-b", cost_input_per_1m: "2" }]),
      models,
    );
    expect(byId.issues).toEqual([]);
    expect(byId.document?.upstream_models[0]?.id).toBe("m1");
    const byName = parsePriceDocumentJson(
      documentWith([{ name: "claude-b", cost_output_per_1m: "2" }]),
      models,
    );
    expect(byName.issues).toEqual([]);
    expect(byName.document?.upstream_models[0]?.cost_output_per_1m).toBe("2");
  });

  it("未知模型、重名歧义、重复条目逐行报错", () => {
    expect(issuesOf(documentWith([{ id: "nope", cost_input_per_1m: "1" }]))).toEqual([
      "未知上游模型 id: nope",
    ]);
    expect(issuesOf(documentWith([{ name: "nope", cost_input_per_1m: "1" }]))).toEqual([
      "未知上游模型: nope",
    ]);
    const ambiguous: PriceModelRef[] = [
      { id: "a1", name: "dup" },
      { id: "a2", name: "dup" },
    ];
    expect(issuesOf(documentWith([{ name: "dup", cost_input_per_1m: "1" }]), ambiguous)).toEqual([
      "模型名重名歧义: dup（2 条同名模型，请改用 id 定位）",
    ]);
    expect(
      issuesOf(
        documentWith([
          { id: "m1", cost_input_per_1m: "1" },
          { name: "gpt-a", cost_input_per_1m: "2" },
        ]),
      ),
    ).toEqual(["重复条目：模型 m1（gpt-a）在本批中出现多次"]);
  });

  it("错误带行号与模型定位信息", () => {
    const result = parsePriceDocumentJson(
      documentWith([
        { id: "m1", cost_input_per_1m: "1" },
        { id: "m2", markup: "abc" },
      ]),
      models,
    );
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({ index: 1, id: "m2", name: null });
  });

  it("id/name/model_type 必须是字符串或 null", () => {
    expect(issuesOf(documentWith([{ id: 1, name: "gpt-a" }]))).toEqual(["id 必须是字符串或 null"]);
    expect(issuesOf(documentWith([{ name: false }]))).toEqual(["name 必须是字符串或 null"]);
    expect(issuesOf(documentWith([{ id: "m1", model_type: 3 }]))).toEqual([
      "model_type 必须是字符串或 null",
    ]);
  });

  it("行版本号：正整数原样保留，缺省表示不带（W10 乙-6）", () => {
    const withVersion = parsePriceDocumentJson(
      documentWith([{ id: "m1", version: 7, cost_input_per_1m: "2" }]),
      models,
    );
    expect(withVersion.issues).toEqual([]);
    expect(withVersion.document?.upstream_models[0]?.version).toBe(7);
    // 不带版本号的行不能凭空补一个：批量改价跨页勾选的历史行就是这样（无条件写）。
    const withoutVersion = parsePriceDocumentJson(
      documentWith([{ id: "m1", cost_input_per_1m: "2" }]),
      models,
    );
    expect(withoutVersion.issues).toEqual([]);
    expect(withoutVersion.document?.upstream_models[0]).not.toHaveProperty("version");
    for (const bad of [0, -1, 1.5, "3", true]) {
      expect(issuesOf(documentWith([{ id: "m1", version: bad }]))).toEqual([
        "version 必须是正整数",
      ]);
    }
  });

  it("行必须是对象", () => {
    expect(issuesOf(documentWith(["m1"]))).toEqual(["行必须是对象"]);
  });

  it("成本必须是有限非负数字，空白表示不改", () => {
    expect(issuesOf(documentWith([{ id: "m1", cost_input_per_1m: "abc" }]))).toEqual([
      "cost_input_per_1m 必须是数字",
    ]);
    expect(issuesOf(documentWith([{ id: "m1", cost_input_per_1m: true }]))).toEqual([
      "cost_input_per_1m 必须是数字",
    ]);
    expect(issuesOf(documentWith([{ id: "m1", cost_input_per_1m: -1 }]))).toEqual([
      "cost_input_per_1m 不能为负数",
    ]);
    expect(issuesOf(documentWith([{ id: "m1", cost_input_per_1m: "" }]))).toEqual([]);
    expect(issuesOf(documentWith([{ id: "m1", cost_input_per_1m: null }]))).toEqual([]);
  });

  it("倍率必须 > 0 且 <= 100", () => {
    expect(issuesOf(documentWith([{ id: "m1", markup: 0 }]))).toEqual([
      "markup 必须大于 0（花费 = 成本 × 倍率）",
    ]);
    expect(issuesOf(documentWith([{ id: "m1", markup: "100.01" }]))).toEqual([
      "markup 不能超过 100",
    ]);
    expect(issuesOf(documentWith([{ id: "m1", markup: "1.5" }]))).toEqual([]);
  });

  it("倍率按 R10 量化区间 [0.00005, 100]：低于 1 bp 拒绝并说明最小可填值", () => {
    const tooSmall = "markup 过小：四舍五入后不足 1 个基点（0.0001），最小为 0.00005";
    expect(issuesOf(documentWith([{ id: "m1", markup: "0.00005" }]))).toEqual([]);
    expect(issuesOf(documentWith([{ id: "m1", markup: "0.000050001" }]))).toEqual([]);
    expect(issuesOf(documentWith([{ id: "m1", markup: "0.00004" }]))).toEqual([tooSmall]);
    expect(issuesOf(documentWith([{ id: "m1", markup: "0.0000499999" }]))).toEqual([tooSmall]);
    expect(issuesOf(documentWith([{ id: "m1", markup: "1e-9" }]))).toEqual([tooSmall]);
    expect(issuesOf(documentWith([{ id: "m1", markup: 0.00004 }]))).toEqual([tooSmall]);
  });

  it("倍率上限含 100，超过 100.00001 或其他更大值拒绝", () => {
    expect(issuesOf(documentWith([{ id: "m1", markup: 100 }]))).toEqual([]);
    expect(issuesOf(documentWith([{ id: "m1", markup: "100" }]))).toEqual([]);
    expect(issuesOf(documentWith([{ id: "m1", markup: 100.00001 }]))).toEqual([
      "markup 不能超过 100",
    ]);
    expect(issuesOf(documentWith([{ id: "m1", markup: "1e1000000" }]))).toEqual([
      "markup 不能超过 100",
    ]);
  });

  it("成本按 R10 上限与精度校验：极小合法数、最大合法成本与越界/非有限值", () => {
    const maxCost = "92233720368.547758";
    const tooLarge = "cost_input_per_1m 超出支持范围（最多 92233720368.547758 USD/1M 词元）";
    expect(issuesOf(documentWith([{ id: "m1", cost_input_per_1m: maxCost }]))).toEqual([]);
    expect(issuesOf(documentWith([{ id: "m1", cost_input_per_1m: "0" }]))).toEqual([]);
    expect(issuesOf(documentWith([{ id: "m1", cost_input_per_1m: "1e-100" }]))).toEqual([]);
    expect(issuesOf(documentWith([{ id: "m1", cost_input_per_1m: "92233720368.547759" }]))).toEqual(
      [tooLarge],
    );
    expect(issuesOf(documentWith([{ id: "m1", cost_input_per_1m: "1e1000000" }]))).toEqual([
      tooLarge,
    ]);
    expect(issuesOf(documentWith([{ id: "m1", cost_input_per_1m: "Infinity" }]))).toEqual([
      "cost_input_per_1m 必须是有限数字",
    ]);
    expect(issuesOf(documentWith([{ id: "m1", cache_read_per_1m: "-0.000001" }]))).toEqual([
      "cache_read_per_1m 不能为负数",
    ]);
  });

  it("导入前只做字段/形状校验（不传 models）也拦截 R10 越界与批内重复", () => {
    const tooSmall = "markup 过小：四舍五入后不足 1 个基点（0.0001），最小为 0.00005";
    const badMarkup = JSON.stringify({
      schema_version: 1,
      upstream_models: [{ id: "m1", markup: "0.00004" }],
    });
    expect(parsePriceDocumentJson(badMarkup).issues).toEqual([
      { index: 0, id: "m1", name: null, message: tooSmall },
    ]);
    const duplicate = JSON.stringify({
      schema_version: 1,
      upstream_models: [
        { id: "m1", name: "gpt-a", markup: "1" },
        { id: "m1", name: "gpt-a", markup: "1" },
      ],
    });
    expect(parsePriceDocumentJson(duplicate).issues).toHaveLength(1);
    expect(parsePriceDocumentJson(duplicate).issues[0]?.message).toContain("重复条目");
    const legal = JSON.stringify({
      schema_version: 1,
      upstream_models: [
        { id: "m1", cost_input_per_1m: "92233720368.547758", markup: "0.00005" },
        { id: "m2", cost_input_per_1m: "1e-100", markup: "100" },
      ],
    });
    expect(parsePriceDocumentJson(legal).issues).toEqual([]);
    expect(parsePriceDocumentJson(legal).document?.upstream_models).toHaveLength(2);
  });

  it("行内多处错误合并为一条 message，且任何错误都不产出文档", () => {
    const result = parsePriceDocumentJson(
      documentWith([{ id: "m1", cost_input_per_1m: "-1", markup: 0 }]),
      models,
    );
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toBe(
      "cost_input_per_1m 不能为负数；markup 必须大于 0（花费 = 成本 × 倍率）",
    );
    expect(result.document).toBeNull();
  });
});

describe("价目 JSON 文档：格式化与草稿往返（切换保留未保存 draft）", () => {
  const priceModels = [
    {
      id: "m1",
      name: "gpt-a",
      model_type: "chat",
      cost_input_per_1m: "1.500000",
      cost_output_per_1m: null,
      cache_read_per_1m: "0.1",
      cache_write_per_1m: null,
      markup: "1.2000",
    },
    {
      id: "m2",
      name: "claude-b",
      model_type: "chat",
      cost_input_per_1m: null,
      cost_output_per_1m: "3.000000",
      cache_read_per_1m: null,
      cache_write_per_1m: "0.2",
      markup: "1.0000",
    },
  ];

  it("formatPriceDocument 输出导出文件形状，未保存草稿覆盖持久值", () => {
    const text = formatPriceDocument(priceModels, {
      m1: { input: "2.25", output: "", markup: "1.5" },
    });
    const parsed = parsePriceDocumentJson(text, priceModels);
    expect(parsed.issues).toEqual([]);
    expect(parsed.document?.schema_version).toBe(1);
    expect(parsed.document?.meta).toEqual({ cache_prices: "on_model_row" });
    expect(typeof parsed.document?.exported_at_ms).toBe("number");
    const [first, second] = parsed.document?.upstream_models ?? [];
    expect(first).toMatchObject({
      id: "m1",
      name: "gpt-a",
      model_type: "chat",
      cost_input_per_1m: "2.25",
      cost_output_per_1m: null,
      cache_read_per_1m: "0.1",
      cache_write_per_1m: null,
      markup: "1.5",
    });
    expect(second).toMatchObject({
      cost_input_per_1m: null,
      cost_output_per_1m: "3.000000",
      cache_read_per_1m: null,
      cache_write_per_1m: "0.2",
      markup: "1.0000",
    });
  });

  it("表格草稿 → JSON → 表格 往返保留未保存值", () => {
    const drafts = { m2: { input: "4.5", output: "5.5", markup: "2" } };
    const document = parsePriceDocumentJson(
      formatPriceDocument(priceModels, drafts),
      priceModels,
    ).document;
    expect(document).not.toBeNull();
    const roundTrip = draftsFromPriceDocument(document!, priceModels);
    expect(roundTrip.m2).toEqual({ input: "4.5", output: "5.5", markup: "2" });
  });

  it("JSON 中 null/空白字段不改动价格：回填持久值或保留已有草稿", () => {
    const partial = parsePriceDocumentJson(
      JSON.stringify({
        schema_version: 1,
        upstream_models: [{ id: "m1", cost_input_per_1m: "9" }],
      }),
      priceModels,
    ).document;
    expect(draftsFromPriceDocument(partial!, priceModels)).toEqual({
      m1: { input: "9", output: "", markup: "1.2000" },
    });

    const locatorOnly = parsePriceDocumentJson(
      JSON.stringify({ schema_version: 1, upstream_models: [{ id: "m1" }] }),
      priceModels,
    ).document;
    const current = { m1: { input: "", output: "7", markup: "1.0000" } };
    expect(draftsFromPriceDocument(locatorOnly!, priceModels, current)).toEqual(current);
  });

  it("formatPriceDocument 保留非法草稿原文，让 JSON 视图能暴露问题", () => {
    const text = formatPriceDocument(priceModels, {
      m1: { input: "abc", output: "", markup: "1.2000" },
    });
    expect(parsePriceDocumentJson(text, priceModels).issues[0]?.message).toBe(
      "cost_input_per_1m 必须是数字",
    );
  });
});

describe("价目导入失败：后端逐行错误归一", () => {
  it("422 details.errors 映射为行号 + id/name + 原因", () => {
    const error = new ApiError(
      422,
      "validation_error",
      "价目导入校验失败，全部未生效（2 行有误）",
      "req-1",
      {
        errors: [
          { index: 0, id: "m1", name: "gpt-a", message: "markup 必须大于 0（花费 = 成本 × 倍率）" },
          { index: 1, id: null, name: null, message: "未知上游模型: x" },
        ],
      },
    );
    expect(normalizePriceImportErrors(error)).toEqual([
      { index: 0, id: "m1", name: "gpt-a", message: "markup 必须大于 0（花费 = 成本 × 倍率）" },
      { index: 1, id: null, name: null, message: "未知上游模型: x" },
    ]);
  });

  it("details.errors 缺失或形状不符时返回空数组，缺省字段有兜底", () => {
    expect(normalizePriceImportErrors(new ApiError(422, "x", "y"))).toEqual([]);
    expect(
      normalizePriceImportErrors(new ApiError(422, "x", "y", "", { errors: [{ id: "m1" }] })),
    ).toEqual([{ index: 0, id: "m1", name: null, message: "未知错误" }]);
  });
});

describe("价目 JSON 保存/导入后的草稿保留（W8 复审 B3）", () => {
  const pricedModels = [
    {
      id: "m1",
      name: "gpt-a",
      model_type: "chat",
      cost_input_per_1m: "1.500000",
      cost_output_per_1m: null,
      markup: "1.2000",
    },
    {
      id: "m2",
      name: "claude-b",
      model_type: "chat",
      cost_input_per_1m: null,
      cost_output_per_1m: "3.000000",
      markup: "1.0000",
    },
  ];

  function parse(rows: unknown[]): PriceDocument {
    const parsed = parsePriceDocumentJson(documentWith(rows), pricedModels);
    expect(parsed.issues).toEqual([]);
    if (!parsed.document) throw new Error("fixture 应当通过价目校验");
    return parsed.document;
  }

  it("文档已覆盖的行丢弃草稿；文档为 null 的字段仍按未映射草稿保留", () => {
    const document = parse([{ id: "m1", cost_input_per_1m: "2.5" }]);
    const current = {
      m1: { input: "2.5", output: "4.25", markup: "1.0000" },
      m2: { input: "8", output: "", markup: "2.0000" },
    };
    expect(draftsAfterPriceImport(document, pricedModels, current)).toEqual({
      m1: { input: "2.5", output: "4.25", markup: "1.0000" },
      m2: { input: "8", output: "", markup: "2.0000" },
    });
  });

  it("文档三个字段都显式覆盖时丢弃该行草稿，表格回到服务端值", () => {
    const document = parse([
      { id: "m1", cost_input_per_1m: "2.5", cost_output_per_1m: "5", markup: "1.5" },
    ]);
    const current = { m1: { input: "2.5", output: "5", markup: "1.5" } };
    expect(draftsAfterPriceImport(document, pricedModels, current)).toEqual({});
  });

  it("priceDocumentHasChanges 只把非 null 且数值不同的字段算改动", () => {
    expect(priceDocumentHasChanges(parse([{ id: "m1" }]), pricedModels)).toBe(false);
    expect(
      priceDocumentHasChanges(parse([{ id: "m1", cost_input_per_1m: "1.500000" }]), pricedModels),
    ).toBe(false);
    expect(
      priceDocumentHasChanges(parse([{ id: "m1", cost_input_per_1m: "1.500001" }]), pricedModels),
    ).toBe(true);
  });

  it("priceImportConfirmDescription 显示总行数与被覆盖行数", () => {
    const document = parse([{ id: "m1", cost_input_per_1m: "2" }, { id: "m2" }]);
    expect(priceImportConfirmDescription(document)).toBe(
      "文件含 2 个上游模型条目，其中 1 行将覆盖对应模型的现行成本与倍率；历史账目不重算；任一行校验失败则整批不生效。",
    );
  });
});
