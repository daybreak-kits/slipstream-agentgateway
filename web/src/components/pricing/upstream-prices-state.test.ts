import { describe, expect, it } from "vitest";

import {
  formatPriceDocument,
  parsePriceDocumentJson,
  priceDocumentForImport,
  priceDraftIsDirty,
  type PriceDocument,
  type PriceDocumentModel,
  type PriceDraftValues,
} from "@/lib/pricing/document";

import {
  draftErrors,
  draftInvalidReasons,
  draftOf,
  draftValid,
  draftsAfterRowPriceSaved,
  hasDirtyPriceDrafts,
  invalidDraftCount,
  pendingClearCount,
  priceJsonSaveBlocker,
  type PriceTableDraft,
} from "./upstream-prices-state";

const MODELS: PriceDocumentModel[] = [
  {
    id: "m1",
    name: "gpt-a",
    model_type: "chat",
    cost_input_per_1m: "1.500000",
    cost_output_per_1m: null,
    cache_read_per_1m: "0.100000",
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
    cache_write_per_1m: "0.200000",
    markup: "1.0000",
  },
];

function equalDocument(): PriceDocument {
  const parsed = parsePriceDocumentJson(formatPriceDocument(MODELS, {}), MODELS);
  expect(parsed.issues).toEqual([]);
  if (parsed.document === null) throw new Error("等价导出应当通过校验");
  return parsed.document;
}

function parseRows(rows: unknown[]): PriceDocument {
  const parsed = parsePriceDocumentJson(
    JSON.stringify({ schema_version: 1, upstream_models: rows }),
    MODELS,
  );
  expect(parsed.issues).toEqual([]);
  if (parsed.document === null) throw new Error("fixture 应当通过校验");
  return parsed.document;
}

function values(partial: Partial<PriceDraftValues>): PriceDraftValues {
  return { input: "1.500000", output: "", markup: "1.2000", ...partial };
}

describe("D4：价目草稿真实脏判定", () => {
  it("draftOf 读取缺失/null 成本为空、倍率默认 1.0000，不伪造 0", () => {
    expect(draftOf(MODELS[1]!)).toEqual({ input: "", output: "3.000000", markup: "1.0000" });
    expect(draftOf({ id: "missing", name: "x" })).toEqual({
      input: "",
      output: "",
      markup: "1.0000",
    });
  });

  it("hasDirtyPriceDrafts：空草稿/等价格式草稿/清空回原值都不脏", () => {
    expect(hasDirtyPriceDrafts(MODELS, {})).toBe(false);
    expect(
      hasDirtyPriceDrafts(MODELS, {
        m1: values({ input: " 1.5e0 ", output: "", markup: "1.2" }),
        m2: { input: "", output: "3", markup: "1" },
      }),
    ).toBe(false);
    expect(hasDirtyPriceDrafts(MODELS, { m1: values({ input: "1.500001" }) })).toBe(true);
    expect(hasDirtyPriceDrafts(MODELS, { m1: values({ output: "0.000001" }) })).toBe(true);
    expect(hasDirtyPriceDrafts(MODELS, { m1: values({ markup: "1.2001" }) })).toBe(true);
  });

  it("清空已配成本/非法值是真脏；与模型等价但残留的草稿不算脏", () => {
    expect(hasDirtyPriceDrafts(MODELS, { m1: values({ input: "" }) })).toBe(true);
    expect(hasDirtyPriceDrafts(MODELS, { m1: values({ input: "abc" }) })).toBe(true);
    expect(hasDirtyPriceDrafts(MODELS, { m1: values({ markup: "" }) })).toBe(true);
    expect(draftValid(values({ input: "" }))).toBe(true);
    expect(draftValid(values({ input: "abc" }))).toBe(false);
    expect(draftErrors(values({ markup: "" })).markup).toContain("markup 不能为空");
    expect(draftInvalidReasons(values({ output: "-0.01" }))).toHaveLength(1);
  });

  it("翻页后只剩草稿基线也能判脏：等价格式不脏、真实改动脏、未知无基线保守算脏", () => {
    const equalBaseDraft: PriceTableDraft = {
      ...values({ input: "1.5", markup: "1.2" }),
      base: MODELS[0],
    };
    expect(hasDirtyPriceDrafts([], { m1: equalBaseDraft })).toBe(false);
    const dirtyBaseDraft: PriceTableDraft = {
      ...values({ input: "2.25" }),
      base: MODELS[0],
    };
    expect(hasDirtyPriceDrafts([], { m1: dirtyBaseDraft })).toBe(true);
    expect(hasDirtyPriceDrafts([], { ghost: values({}) })).toBe(true);
  });
});

describe("D4：JSON 保存禁用原因（priceJsonSaveBlocker）", () => {
  it("仅查看/等价格式往返：没有未保存的修改", () => {
    const document = equalDocument();
    expect(
      priceJsonSaveBlocker({
        issues: [],
        document,
        models: MODELS,
        drafts: {},
        rowsDirty: false,
      }),
    ).toBe("没有未保存的修改");
    // 表单残留的等价格式草稿（例如旧实现把所有行灌进 drafts）也不能误判。
    const equalDrafts = {
      m1: values({ input: " 1.5e0 ", output: "", markup: "1.2" }),
      m2: { input: "", output: "3", markup: "1" },
    };
    expect(hasDirtyPriceDrafts(MODELS, equalDrafts)).toBe(false);
    expect(
      priceJsonSaveBlocker({
        issues: [],
        document,
        models: MODELS,
        drafts: equalDrafts,
        rowsDirty: hasDirtyPriceDrafts(MODELS, equalDrafts),
      }),
    ).toBe("没有未保存的修改");
  });

  it("真实改动任意字段后不再报无修改：入/出/倍率/缓存读/缓存写", () => {
    const cases = [
      { id: "m1", cost_input_per_1m: "1.500001" },
      { id: "m1", cost_output_per_1m: "0.5" },
      { id: "m1", markup: "1.2001" },
      { id: "m1", cache_read_per_1m: "0.15" },
      { id: "m2", cache_write_per_1m: "0.25" },
    ];
    for (const row of cases) {
      const document = parseRows([row]);
      expect(
        priceJsonSaveBlocker({
          issues: [],
          document,
          models: MODELS,
          drafts: {},
          rowsDirty: false,
        }),
        JSON.stringify(row),
      ).toBeNull();
    }
  });

  it("校验问题优先于无改动提示；未通过校验的文档不能保存", () => {
    expect(
      priceJsonSaveBlocker({
        issues: [{ message: "markup 必须是数字" }],
        document: equalDocument(),
        models: MODELS,
        drafts: {},
        rowsDirty: false,
      }),
    ).toBe("先修正 JSON 校验未通过的问题");
    expect(
      priceJsonSaveBlocker({
        issues: [],
        document: null,
        models: MODELS,
        drafts: {},
        rowsDirty: false,
      }),
    ).toBe("JSON 尚未通过校验");
  });

  it("显式清空成本/非法草稿正例：只统计真实脏草稿并给出切回表格原因", () => {
    const clearDraft = values({ input: "" });
    expect(hasDirtyPriceDrafts(MODELS, { m1: clearDraft })).toBe(true);
    expect(pendingClearCount(MODELS, { m1: clearDraft })).toBe(1);
    expect(invalidDraftCount(MODELS, { m1: clearDraft })).toBe(0);
    expect(
      priceJsonSaveBlocker({
        issues: [],
        document: equalDocument(),
        models: MODELS,
        drafts: { m1: clearDraft },
        rowsDirty: true,
      }),
    ).toBe("表格视图有 1 行待清空价格；JSON 导入不能清空价格，请先切回表格保存");

    const invalidDraft = values({ input: "abc" });
    expect(invalidDraftCount(MODELS, { m1: invalidDraft })).toBe(1);
    expect(pendingClearCount(MODELS, { m1: invalidDraft })).toBe(0);
    expect(
      priceJsonSaveBlocker({
        issues: [],
        document: equalDocument(),
        models: MODELS,
        drafts: { m1: invalidDraft },
        rowsDirty: true,
      }),
    ).toBe("表格视图有 1 行非法草稿；请先切回表格修正或撤销");

    const invalidMarkup = values({ markup: "" });
    expect(invalidDraftCount(MODELS, { m1: invalidMarkup })).toBe(1);
    // 清空未配价字段不算改动，也不算待清空。
    expect(pendingClearCount(MODELS, { m2: { input: "", output: "3.000000", markup: "1.0000" } })).toBe(0);
    // 等价格式草稿不带任何阻塞原因。
    const equalDraft = values({ input: " 1.5e0 ", markup: "1.2" });
    expect(pendingClearCount(MODELS, { m1: { ...equalDraft, input: "" } })).toBe(1);
    expect(invalidDraftCount(MODELS, { m1: values({ input: "1.5", markup: "1.2" }) })).toBe(0);
    expect(
      priceJsonSaveBlocker({
        issues: [],
        document: equalDocument(),
        models: MODELS,
        drafts: { m1: { ...equalDraft, input: "1.500000" } },
        rowsDirty: false,
      }),
    ).toBe("没有未保存的修改");
  });
});
describe("F09：行价保存成功只收敛已提交快照", () => {
  const SUBMITTED: PriceDraftValues = { input: "2.5", output: "", markup: "1.2" };
  const SAVED: PriceDocumentModel = {
    ...MODELS[0]!,
    cost_input_per_1m: "2.500000",
    cost_output_per_1m: null,
    markup: "1.2000",
  };

  it("保存期间未再编辑：草稿等于提交快照，成功后删除；其他行草稿不受影响", () => {
    const other = values({ input: "9.9" });
    const current = { m1: { ...SUBMITTED }, m2: other };
    const next = draftsAfterRowPriceSaved(current, "m1", SUBMITTED, SAVED);
    expect(next).toEqual({ m2: other });
    expect(next.m2).toBe(other);
    expect(next).not.toBe(current);
  });

  it("保存期间继续输入：成功后保留最新草稿，并把基线推进到服务端新行", () => {
    const current = {
      m1: { ...SUBMITTED, input: "3.75", output: "4.25", markup: "1.2" },
    };
    const next = draftsAfterRowPriceSaved(current, "m1", SUBMITTED, SAVED);
    expect(next.m1?.input).toBe("3.75");
    expect(next.m1?.output).toBe("4.25");
    expect(next.m1?.base).toBe(SAVED);
    expect(priceDraftIsDirty(SAVED, next.m1!)).toBe(true);
    // 保留对象必须是新引用，不能原地改旧草稿/快照。
    expect(next.m1).not.toBe(current.m1);
    expect(current.m1.input).toBe("3.75");
    expect(next.m1?.input).not.toBe(SUBMITTED.input);
  });

  it("期间新输入改回旧现值：相对新基线仍是脏稿（旧基线会误判干净）", () => {
    const oldModel = MODELS[0]!;
    const current = { m1: { ...SUBMITTED, input: "1.500000" } };
    const next = draftsAfterRowPriceSaved(current, "m1", SUBMITTED, SAVED);
    expect(next.m1?.base).toBe(SAVED);
    expect(priceDraftIsDirty(SAVED, next.m1!)).toBe(true);
    // 对照：若仍用保存前旧基线，同一输入会被误判为无改动。
    expect(priceDraftIsDirty(oldModel, next.m1!)).toBe(false);
  });

  it("期间编辑后恰好又等于提交快照：按已落库值清除；草稿已不存在时保持原引用", () => {
    const current = { m1: { ...SUBMITTED } };
    expect(draftsAfterRowPriceSaved(current, "m1", SUBMITTED, SAVED)).toEqual({});
    const empty: Record<string, PriceTableDraft> = {};
    expect(draftsAfterRowPriceSaved(empty, "m1", SUBMITTED, SAVED)).toBe(empty);
  });
});

describe("F16：首进 JSON 的全量 source 校验（多页 >50 行）", () => {
  const many: PriceDocumentModel[] = Array.from({ length: 120 }, (_, index) => ({
    id: "m-" + String(index + 1).padStart(3, "0"),
    name: "model-" + String(index + 1).padStart(3, "0"),
    model_type: "chat",
    cost_input_per_1m: "1.000000",
    cost_output_per_1m: null,
    cache_read_per_1m: null,
    cache_write_per_1m: null,
    markup: "1.0000",
  }));
  const firstPage = many.slice(0, 50);

  it("当前页子集校验全量文本会误报未知模型；传入刚拉取的全量 source 后通过且零改动", () => {
    const text = formatPriceDocument(many, {});
    const stale = parsePriceDocumentJson(text, firstPage);
    expect(stale.document).toBeNull();
    expect(stale.issues.some((issue) => issue.message.includes("未知上游模型"))).toBe(true);
    const fresh = parsePriceDocumentJson(text, many);
    expect(fresh.issues).toEqual([]);
    expect(fresh.document?.upstream_models).toHaveLength(120);
    expect(priceDocumentForImport(fresh.document!, many).upstream_models).toEqual([]);
  });
});
