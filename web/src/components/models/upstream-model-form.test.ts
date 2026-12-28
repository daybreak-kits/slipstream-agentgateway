import { describe, expect, it } from "vitest";

import { diffFields, sameJson } from "@/lib/dirty-fields";
import { validateCostField } from "@/lib/pricing/rules";
import type { UpstreamModel } from "@/types";

import type { UpstreamFormState } from "./upstream-model-adopt";
import {
  buildUpstreamModelSaveBody,
  resetUpstreamFormField,
  UPSTREAM_COST_FIELDS,
  upstreamFormErrors,
  upstreamFormOfRow,
  upstreamInvalidReasons,
  upstreamPriceDirtyCount,
} from "./upstream-model-form";

function params() {
  return {
    max_input_tokens: 0,
    max_output_tokens: 0,
    reasoning_level: "",
    reasoning_levels: [] as string[],
    default_reasoning_level: "",
    input_types: ["text"],
    output_types: ["text"],
    tool_call: false,
    reasoning: false,
    attachment: false,
    structured_output: false,
  };
}

function form(patch: Partial<UpstreamFormState> = {}): UpstreamFormState {
  return {
    upstream_id: "up_01",
    name: "gpt-a",
    model_type: "chat",
    model_type_source: "manual",
    parameters: params(),
    cost_input_per_1m: "1.000000",
    cost_output_per_1m: "2.000000",
    cache_read_per_1m: "0.100000",
    cache_write_per_1m: "0.200000",
    markup: "1.2000",
    ...patch,
  };
}

function dirtyBetween(before: UpstreamFormState, after: UpstreamFormState) {
  return diffFields(before, after, { equals: { parameters: sameJson } });
}

function row(patch: Record<string, unknown> = {}): UpstreamModel {
  return {
    id: "um_01",
    upstream_id: "up_01",
    upstream_name: "上游一",
    name: "gpt-a",
    model_type: "chat",
    model_type_source: "manual",
    parameters: {},
    version: 7,
    ...patch,
  } as unknown as UpstreamModel;
}

describe("上游模型价格表单：四桶成本草稿（缓存读取 / 缓存写入）", () => {
  it("价格区字段齐全且顺序固定：输入、输出、缓存读取、缓存写入，统一 / 1M 中文标签", () => {
    expect(UPSTREAM_COST_FIELDS.map((field) => field.key)).toEqual([
      "cost_input_per_1m",
      "cost_output_per_1m",
      "cache_read_per_1m",
      "cache_write_per_1m",
    ]);
    expect(UPSTREAM_COST_FIELDS.map((field) => field.label)).toEqual([
      "输入成本 / 1M",
      "输出成本 / 1M",
      "缓存读取成本 / 1M",
      "缓存写入成本 / 1M",
    ]);
  });

  it("从服务端行回填四桶：显式 0 保留为 '0'，缺键/null/空白回落空白且不冒充 0", () => {
    const hydrated = upstreamFormOfRow(
      row({
        cost_input_per_1m: "1.500000",
        cost_output_per_1m: 0,
        cache_read_per_1m: null,
        cache_write_per_1m: " 0.250000 ",
      }),
      "up_fallback",
    );
    expect(hydrated.cost_input_per_1m).toBe("1.500000");
    expect(hydrated.cost_output_per_1m).toBe("0");
    expect(hydrated.cache_read_per_1m).toBe("");
    expect(hydrated.cache_write_per_1m).toBe("0.250000");

    const stripped = upstreamFormOfRow(row({ markup: undefined }), "up_fallback");
    expect(stripped.cost_input_per_1m).toBe("");
    expect(stripped.cost_output_per_1m).toBe("");
    expect(stripped.cache_read_per_1m).toBe("");
    expect(stripped.cache_write_per_1m).toBe("");
    expect(stripped.markup).toBe("1.0000");

    const blank = upstreamFormOfRow(null, "up_09");
    expect(blank.upstream_id).toBe("up_09");
    expect(blank.cost_input_per_1m).toBe("");
    expect(blank.cost_output_per_1m).toBe("");
    expect(blank.cache_read_per_1m).toBe("");
    expect(blank.cache_write_per_1m).toBe("");
    expect(blank.markup).toBe("1.0000");
  });

  it("四桶成本与输入输出共用 validateCostField：非法值给可操作原因，空与显式 0 均合法", () => {
    const ok = form({
      cost_input_per_1m: "0",
      cost_output_per_1m: "",
      cache_read_per_1m: "0",
      cache_write_per_1m: "",
    });
    expect(upstreamFormErrors(ok, true)).toEqual({
      cost_input_per_1m: null,
      cost_output_per_1m: null,
      cache_read_per_1m: null,
      cache_write_per_1m: null,
      markup: null,
    });
    expect(upstreamInvalidReasons({ initial: row(), form: ok, canCost: true })).toEqual([]);

    const bad = form({
      cost_input_per_1m: "92233720368.547759",
      cost_output_per_1m: "Infinity",
      cache_read_per_1m: "-0.000001",
      cache_write_per_1m: "abc",
    });
    const errors = upstreamFormErrors(bad, true);
    expect(errors.cost_input_per_1m).toBe(validateCostField(bad.cost_input_per_1m, "输入成本").error);
    expect(errors.cost_output_per_1m).toBe("输出成本 必须是有限数字");
    expect(errors.cache_read_per_1m).toBe("缓存读取成本 不能为负数");
    expect(errors.cache_write_per_1m).toBe("缓存写入成本 必须是数字");
    expect(errors.cost_input_per_1m).toContain("输入成本 超出支持范围");
    expect(upstreamInvalidReasons({ initial: row(), form: bad, canCost: true })).toEqual([
      errors.cost_input_per_1m,
      errors.cost_output_per_1m,
      errors.cache_read_per_1m,
      errors.cache_write_per_1m,
    ]);
  });

  it("缺省必填校验与倍率必填规则保持：空倍率拦截，名称/上游缺失拦截", () => {
    const invalid = form({ upstream_id: "", name: "  ", markup: "" });
    const reasons = upstreamInvalidReasons({ initial: null, form: invalid, canCost: true });
    expect(reasons[0]).toBe("请填写模型名");
    expect(reasons).toContain("请选择所属上游");
    expect(reasons).toContain(upstreamFormErrors(invalid, true).markup);
  });

  it("没有 billing:cost 时成本与倍率不参与校验、错误不外露", () => {
    const bad = form({
      cost_input_per_1m: "abc",
      cost_output_per_1m: "-1",
      cache_read_per_1m: "-1",
      cache_write_per_1m: "Infinity",
      markup: "",
    });
    expect(upstreamFormErrors(bad, false)).toEqual({
      cost_input_per_1m: null,
      cost_output_per_1m: null,
      cache_read_per_1m: null,
      cache_write_per_1m: null,
      markup: null,
    });
    expect(upstreamInvalidReasons({ initial: row(), form: bad, canCost: false })).toEqual([]);
  });

  it("dirty / dirtyCount / reset：四桶与倍率逐字段跟踪，撤销单字段与全部回到基线", () => {
    const baseline = form();
    const draft = form({
      cache_read_per_1m: "0.150000",
      cache_write_per_1m: "",
      markup: "1.5000",
    });
    const dirtyFields = dirtyBetween(baseline, draft);
    expect([...dirtyFields].sort()).toEqual([
      "cache_read_per_1m",
      "cache_write_per_1m",
      "markup",
    ]);
    expect(upstreamPriceDirtyCount(dirtyFields)).toBe(3);

    const resetRead = resetUpstreamFormField(draft, baseline, "cache_read_per_1m");
    expect(resetRead.cache_read_per_1m).toBe("0.100000");
    expect(resetRead.cache_write_per_1m).toBe("");
    expect(resetRead.markup).toBe("1.5000");
    const afterReset = dirtyBetween(baseline, resetRead);
    expect([...afterReset].sort()).toEqual(["cache_write_per_1m", "markup"]);
    expect(upstreamPriceDirtyCount(afterReset)).toBe(2);

    const resetAll = resetUpstreamFormField(resetRead, baseline, "cache_write_per_1m");
    const resetMarkup = resetUpstreamFormField(resetAll, baseline, "markup");
    expect(upstreamPriceDirtyCount(dirtyBetween(baseline, resetMarkup))).toBe(0);
    expect(dirtyBetween(baseline, resetMarkup).size).toBe(0);

    const zeroBaseline = form({ cache_write_per_1m: "0" });
    const cleared = form({ cache_write_per_1m: "" });
    expect(dirtyBetween(zeroBaseline, cleared).has("cache_write_per_1m")).toBe(true);
    expect(dirtyBetween(form({ cache_write_per_1m: "" }), form({ cache_write_per_1m: "0" })).has("cache_write_per_1m")).toBe(true);
  });

  it("编辑 PATCH 只提交真正改动的价格字段；空白清空发 null，显式 0 发 '0'，未改字段省略", () => {
    const baseline = form();
    const draft = form({
      cost_input_per_1m: "0",
      cache_read_per_1m: "0.150000",
      cache_write_per_1m: "   ",
    });
    const dirtyFields = dirtyBetween(baseline, draft);
    const saved = buildUpstreamModelSaveBody({
      initial: row(),
      form: draft,
      dirtyFields,
      canCost: true,
      version: 7,
    });
    expect(saved.method).toBe("update");
    expect(saved.body).toEqual({
      version: 7,
      cost_input_per_1m: "0",
      cache_read_per_1m: "0.150000",
      cache_write_per_1m: null,
    });
    expect(saved.body).not.toHaveProperty("cost_output_per_1m");
    expect(saved.body).not.toHaveProperty("markup");
    expect(saved.body).not.toHaveProperty("name");
  });

  it("编辑只改非价格字段时不带成本键；倍率改动只带 markup；无权限不提交成本键", () => {
    const baseline = form();
    const renamed = form({ name: "gpt-renamed" });
    const renamedBody = buildUpstreamModelSaveBody({
      initial: row(),
      form: renamed,
      dirtyFields: dirtyBetween(baseline, renamed),
      canCost: true,
      version: 3,
    });
    expect(renamedBody.body).toEqual({ version: 3, name: "gpt-renamed" });

    const markupOnly = form({ markup: "1.5000" });
    const markupBody = buildUpstreamModelSaveBody({
      initial: row(),
      form: markupOnly,
      dirtyFields: dirtyBetween(baseline, markupOnly),
      canCost: true,
      version: 3,
    });
    expect(markupBody.body).toEqual({ version: 3, markup: "1.5000" });

    const noPermission = buildUpstreamModelSaveBody({
      initial: row(),
      form: markupOnly,
      dirtyFields: dirtyBetween(baseline, markupOnly),
      canCost: false,
      version: 3,
    });
    expect(noPermission.body).toEqual({ version: 3 });
  });

  it("防御性载荷：canCost=false 时编辑名称/参数也只提交 dirty 非成本字段，不含任何成本或倍率键（UI 无权限时禁用保存）", () => {
    const baseline = form({ cache_read_per_1m: "0.1", cache_write_per_1m: "0.2", markup: "1.2" });
    const draft = form({
      name: "gpt-renamed",
      parameters: { ...params(), tool_call: true },
      cache_read_per_1m: "0.1",
      cache_write_per_1m: "0.2",
      markup: "1.2",
    });
    const saved = buildUpstreamModelSaveBody({
      initial: row(),
      form: draft,
      dirtyFields: dirtyBetween(baseline, draft),
      canCost: false,
      version: 9,
    });
    expect(saved.method).toBe("update");
    expect(saved.body).toEqual({
      version: 9,
      name: "gpt-renamed",
      parameters: draft.parameters,
    });
    for (const key of [
      "cost_input_per_1m",
      "cost_output_per_1m",
      "cache_read_per_1m",
      "cache_write_per_1m",
      "markup",
    ]) {
      expect(saved.body).not.toHaveProperty(key);
    }
  });

  it("防御性载荷：canCost=false 新建也不带四桶成本与倍率，不越权也不清空（UI 无权限时禁用保存）", () => {
    const draft = form({
      cost_input_per_1m: "",
      cost_output_per_1m: "",
      cache_read_per_1m: "",
      cache_write_per_1m: "",
      markup: "",
    });
    const saved = buildUpstreamModelSaveBody({
      initial: null,
      form: draft,
      dirtyFields: new Set(),
      canCost: false,
    });
    expect(saved.method).toBe("create");
    expect(saved.body).toEqual({
      upstream_id: "up_01",
      name: "gpt-a",
      model_type: "chat",
      model_type_source: "manual",
      parameters: draft.parameters,
    });
    for (const key of [
      "cost_input_per_1m",
      "cost_output_per_1m",
      "cache_read_per_1m",
      "cache_write_per_1m",
      "markup",
    ]) {
      expect(saved.body).not.toHaveProperty(key);
    }
  });

  it("新建 POST 一次带齐四桶成本：空白发 null，显式 0 原样保留，倍率与必填字段同时提交", () => {
    const draft = form({
      cost_input_per_1m: "1.5",
      cost_output_per_1m: "0",
      cache_read_per_1m: "",
      cache_write_per_1m: " 0.25 ",
      markup: "1.2000",
    });
    const saved = buildUpstreamModelSaveBody({
      initial: null,
      form: draft,
      dirtyFields: new Set(),
      canCost: true,
    });
    expect(saved.method).toBe("create");
    expect(saved.body).toEqual({
      upstream_id: "up_01",
      name: "gpt-a",
      model_type: "chat",
      model_type_source: "manual",
      parameters: draft.parameters,
      cost_input_per_1m: "1.5",
      cost_output_per_1m: "0",
      cache_read_per_1m: null,
      cache_write_per_1m: "0.25",
      markup: "1.2000",
    });
  });

  it("预览采纳的参数与绑定只在显式保存 PATCH 中一次提交，来源可保留 models.dev", () => {
    const baseline = form();
    const draft = form({
      parameters: { ...params(), tool_call: true },
      cache_read_per_1m: "0.003",
    });
    const saved = buildUpstreamModelSaveBody({
      initial: row(),
      form: draft,
      dirtyFields: dirtyBetween(baseline, draft),
      canCost: true,
      version: 7,
      paramsSource: "models.dev",
      binding: { provider: "zhipuai", model: "glm-4.6" },
      bindingDirty: true,
    });
    expect(saved.method).toBe("update");
    expect(saved.body).toEqual({
      version: 7,
      parameters: draft.parameters,
      params_source: "models.dev",
      cache_read_per_1m: "0.003",
      modelsdev_provider: "zhipuai",
      modelsdev_model: "glm-4.6",
    });
  });

  it("只改绑定或只解绑草稿也可保存；未变绑定与未改参数不混入 PATCH", () => {
    const baseline = form({ cache_read_per_1m: "0.003", markup: "1.2000" });
    const same = buildUpstreamModelSaveBody({
      initial: row(),
      form: baseline,
      dirtyFields: dirtyBetween(baseline, baseline),
      canCost: true,
      version: 8,
      paramsSource: "models.dev",
      binding: { provider: "zhipuai", model: "glm-4.6" },
      bindingDirty: false,
    });
    expect(same.body).toEqual({ version: 8 });

    const boundOnly = buildUpstreamModelSaveBody({
      initial: row(),
      form: baseline,
      dirtyFields: new Set(),
      canCost: true,
      version: 8,
      paramsSource: "manual",
      binding: { provider: "zhipuai", model: "glm-4.6" },
      bindingDirty: true,
    });
    expect(boundOnly.body).toEqual({
      version: 8,
      modelsdev_provider: "zhipuai",
      modelsdev_model: "glm-4.6",
    });
    expect(boundOnly.body).not.toHaveProperty("params_source");

    const unboundOnly = buildUpstreamModelSaveBody({
      initial: row(),
      form: baseline,
      dirtyFields: new Set(),
      canCost: true,
      version: 9,
      binding: { provider: " ", model: "" },
      bindingDirty: true,
    });
    expect(unboundOnly.body).toEqual({
      version: 9,
      modelsdev_provider: "",
      modelsdev_model: "",
    });
  });

  it("无成本权限的防御性载荷不夹带绑定或参数来源修改", () => {
    const baseline = form();
    const changed = form({ name: "renamed" });
    const saved = buildUpstreamModelSaveBody({
      initial: row(),
      form: changed,
      dirtyFields: dirtyBetween(baseline, changed),
      canCost: false,
      version: 10,
      paramsSource: "models.dev",
      binding: { provider: "zhipuai", model: "glm-4.6" },
      bindingDirty: true,
    });
    expect(saved.body).toEqual({ version: 10, name: "renamed" });
    for (const key of ["modelsdev_provider", "modelsdev_model", "params_source"]) {
      expect(saved.body).not.toHaveProperty(key);
    }
  });

});
