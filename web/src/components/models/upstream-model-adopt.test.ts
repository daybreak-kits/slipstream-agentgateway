import { describe, expect, it } from "vitest";

import {
  adoptDraftNote,
  adoptSummary,
  mergeModelsDevDraft,
  proposedFormFromPreview,
  type UpstreamFormField,
  type UpstreamFormState,
} from "./upstream-model-adopt";

function params(patch: Record<string, unknown> = {}) {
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
    ...patch,
  };
}

function form(patch: Partial<UpstreamFormState> = {}): UpstreamFormState {
  return {
    upstream_id: "up_01",
    name: "gpt-a",
    model_type: "chat",
    model_type_source: "manual",
    parameters: params(),
    cost_input_per_1m: "",
    cost_output_per_1m: "",
    cache_read_per_1m: "",
    cache_write_per_1m: "",
    markup: "1.0000",
    ...patch,
  };
}

function preview(patch: Record<string, unknown> = {}) {
  return {
    id: "um_01",
    name: "gpt-a",
    matched: true,
    status: "filled",
    provider: "zhipuai",
    model: "glm-4.6",
    refreshed: false,
    results: { cost_input_per_1m_micro: "filled" },
    filled: ["cost_input_per_1m_micro"],
    params_source: "models.dev",
    parameters: params(),
    cost_input_per_1m: null as string | null,
    cost_output_per_1m: null as string | null,
    cache_read_per_1m: null as string | null,
    cache_write_per_1m: null as string | null,
    modelsdev_provider: "",
    modelsdev_model: "",
    ...patch,
  };
}

describe("models.dev 预览只合并到未保存草稿，不推进基线", () => {
  it("没有手改：建议参数与成本写入草稿，结果没有新的已保存 baseline", () => {
    const baseline = form();
    const suggested = form({
      parameters: params({ max_input_tokens: 128000, max_output_tokens: 8192, tool_call: true }),
      cost_input_per_1m: "1.000000",
      cost_output_per_1m: "2.000000",
    });
    const result = mergeModelsDevDraft({
      baseline,
      draft: baseline,
      proposal: suggested,
      paramsSource: "manual",
      proposalParamsSource: "models.dev",
    });
    expect(result.form).toEqual(suggested);
    expect(result).not.toHaveProperty("baseline");
    expect(baseline).toEqual(form());
    expect(result.notice).toBeNull();
    expect(result.keptFields).toEqual([]);
    expect(result.updatedFields).toEqual(expect.arrayContaining(["parameters", "cost_input_per_1m"]));
    expect(result.paramsSource).toBe("models.dev");
    expect(result.draftChanged).toBe(true);
  });

  it("请求期间改的参数与成本不被建议覆盖；未改的其他键采纳建议，仍明确属于未保存草稿", () => {
    const baseline = form();
    const draft = form({
      parameters: params({ max_input_tokens: 999999 }),
      cost_input_per_1m: "2.5",
    });
    const suggested = form({
      parameters: params({ max_input_tokens: 128000, max_output_tokens: 8192, tool_call: true }),
      cost_input_per_1m: "1.000000",
      cost_output_per_1m: "2.000000",
    });
    const result = mergeModelsDevDraft({
      baseline,
      draft,
      proposal: suggested,
      paramsSource: "manual",
      proposalParamsSource: "models.dev",
    });
    expect(result.form.parameters.max_input_tokens).toBe(999999);
    expect(result.form.parameters.max_output_tokens).toBe(8192);
    expect(result.form.parameters.tool_call).toBe(true);
    expect(result.form.cost_input_per_1m).toBe("2.5");
    expect(result.form.cost_output_per_1m).toBe("2.000000");
    expect(result.keptFields).toEqual(expect.arrayContaining(["parameters", "cost_input_per_1m"]));
    expect(result.updatedFields).toContain("parameters");
    expect(result.updatedFields).not.toContain("cost_input_per_1m");
    expect(result.notice?.message).toContain("能力参数");
    expect(result.notice?.message).toContain("输入成本");
    expect(result.notice?.message).toContain("保持不变");
    expect(result.notice?.message).toContain("尚未保存");
    expect(result.notice?.message).toContain("保存");
    expect(result.paramsSource).toBe("manual");
    expect(draft.cost_input_per_1m).toBe("2.5");
  });

  it("本地改倍率或已有草稿不会被建议抹掉；它们不算被 models.dev 覆盖的手改冲突", () => {
    const baseline = form({ cost_input_per_1m: "1.000000" });
    const draft = form({ cost_input_per_1m: "1.000000", markup: "1.5000" });
    const suggested = proposedFormFromPreview(
      draft,
      preview({
        parameters: { max_input_tokens: 128000 },
        cost_input_per_1m: "1.000000",
        cost_output_per_1m: "3.000000",
      }),
    );
    const result = mergeModelsDevDraft({
      baseline,
      draft,
      proposal: suggested,
      paramsSource: "manual",
      proposalParamsSource: "models.dev",
    });
    expect(result.form.markup).toBe("1.5000");
    expect(result.form.cost_output_per_1m).toBe("3.000000");
    expect(result.keptFields).toEqual([]);
    expect(result.notice).toBeNull();
    expect(result.paramsSource).toBe("models.dev");
  });

  it("建议什么都没补：此前未保存的参数/成本草稿原样保留，不伪装成已保存", () => {
    const baseline = form();
    const draft = form({
      parameters: params({ input_types: ["text", "image"] }),
      cost_input_per_1m: "4.2",
      cost_output_per_1m: "abc",
    });
    const result = mergeModelsDevDraft({
      baseline,
      draft,
      proposal: proposedFormFromPreview(draft, preview({ params_source: "manual" })),
      paramsSource: "manual",
      proposalParamsSource: "manual",
    });
    expect(result.form).toEqual(draft);
    expect(result.updatedFields).toEqual([]);
    expect(result.keptFields).toEqual(
      expect.arrayContaining(["parameters", "cost_input_per_1m", "cost_output_per_1m"]),
    );
    expect(result.paramsSource).toBe("manual");
  });

  it("本地清空已配成本或填入非法文本时，合法建议不能覆盖用户草稿", () => {
    const baseline = form({ cost_input_per_1m: "1.000000" });
    const cleared = form({ cost_input_per_1m: "" });
    const keptClear = mergeModelsDevDraft({
      baseline,
      draft: cleared,
      proposal: form({ cost_input_per_1m: "1.000000" }),
      paramsSource: "manual",
      proposalParamsSource: "manual",
    });
    expect(keptClear.form.cost_input_per_1m).toBe("");
    expect(keptClear.keptFields).toEqual(["cost_input_per_1m"]);

    const unpriced = form();
    const invalid = mergeModelsDevDraft({
      baseline: unpriced,
      draft: form({ cost_input_per_1m: "abc" }),
      proposal: form({ cost_input_per_1m: "1.000000" }),
      paramsSource: "manual",
      proposalParamsSource: "models.dev",
    });
    expect(invalid.form.cost_input_per_1m).toBe("abc");
    expect(invalid.notice?.message).toContain("输入成本");
    expect(invalid.notice?.message).toContain("草稿未改动");
    expect(invalid.notice?.message).toContain("服务端数据也未改动");
    expect(invalid.notice?.message).not.toContain("已填入本地草稿");
    expect(invalid.draftChanged).toBe(false);
  });

  it("本地手改成与建议一致的值：草稿不重复报保留提示", () => {
    const baseline = form();
    const draft = form({ parameters: params({ max_output_tokens: 8192 }) });
    const result = mergeModelsDevDraft({
      baseline,
      draft,
      proposal: form({ parameters: params({ max_output_tokens: 8192 }) }),
      paramsSource: "manual",
      proposalParamsSource: "models.dev",
    });
    expect(result.form.parameters).toEqual(params({ max_output_tokens: 8192 }));
    expect(result.keptFields).toEqual([]);
    expect(result.notice).toBeNull();
  });

  it("缓存读取/写入成本仅补空桶：等待期间手改的读价保留，未改的写价采纳建议", () => {
    const baseline = form();
    const draft = form({ cache_read_per_1m: "0.05" });
    const result = mergeModelsDevDraft({
      baseline,
      draft,
      proposal: proposedFormFromPreview(
        draft,
        preview({ cache_read_per_1m: "0.100000", cache_write_per_1m: "0.200000" }),
      ),
      paramsSource: "manual",
      proposalParamsSource: "models.dev",
    });
    expect(result.form.cache_read_per_1m).toBe("0.05");
    expect(result.form.cache_write_per_1m).toBe("0.200000");
    expect(result.keptFields).toEqual(["cache_read_per_1m"]);
    expect(result.updatedFields).toContain("cache_write_per_1m");
    expect(result.notice?.message).toContain("缓存读取成本");
  });

  it("换候选重预览：上次预览填入且用户未手改的参数/成本可更新，真正手改的字段和参数键保持", () => {
    const baseline = form();
    const firstProposal = proposedFormFromPreview(
      baseline,
      preview({
        parameters: params({ max_input_tokens: 100, max_output_tokens: 200 }),
        cost_input_per_1m: "1.0",
        cache_read_per_1m: "0.1",
      }),
    );
    const manualFields = new Set<UpstreamFormField>();
    const manualParameterKeys = new Set<keyof typeof baseline.parameters>();
    const first = mergeModelsDevDraft({
      baseline,
      draft: baseline,
      proposal: firstProposal,
      paramsSource: "manual",
      proposalParamsSource: "models.dev",
      manualFields,
      manualParameterKeys,
    });
    expect(first.form.parameters.max_input_tokens).toBe(100);
    expect(first.form.cost_input_per_1m).toBe("1.0");

    // 用户随后亲手改一个成本、一个参数键；其余先前预览值仍未手改。
    manualFields.add("cost_input_per_1m");
    manualParameterKeys.add("max_output_tokens");
    const userEdited = {
      ...first.form,
      cost_input_per_1m: "9.99",
      parameters: { ...first.form.parameters, max_output_tokens: 999 },
    };
    const secondProposal = proposedFormFromPreview(
      baseline,
      preview({
        parameters: params({ max_input_tokens: 300, max_output_tokens: 400, tool_call: true }),
        cost_input_per_1m: "2.0",
        cost_output_per_1m: "3.0",
        cache_read_per_1m: null,
      }),
    );
    const second = mergeModelsDevDraft({
      baseline,
      draft: userEdited,
      proposal: secondProposal,
      paramsSource: "models.dev",
      proposalParamsSource: "models.dev",
      manualFields,
      manualParameterKeys,
    });
    // 上次预览写入的 max_input_tokens/cache_read 未被手改，因此按新候选更新（空值回到空）。
    expect(second.form.parameters.max_input_tokens).toBe(300);
    expect(second.form.parameters.tool_call).toBe(true);
    expect(second.form.cost_output_per_1m).toBe("3.0");
    expect(second.form.cache_read_per_1m).toBe("");
    // 用户亲手改过的成本和参数键即便与上次建议不同，也绝不被覆盖。
    expect(second.form.parameters.max_output_tokens).toBe(999);
    expect(second.form.cost_input_per_1m).toBe("9.99");
    expect(second.keptFields).toEqual(expect.arrayContaining(["parameters", "cost_input_per_1m"]));
    expect(second.paramsSource).toBe("manual");
    expect(second.notice?.message).toContain("尚未保存");
  });

  it("手改值恰好等于上次建议也不能在换候选时被误当预览值覆盖", () => {
    const baseline = form();
    const first = proposedFormFromPreview(
      baseline,
      preview({ cost_input_per_1m: "1.0", cost_output_per_1m: "2.0" }),
    );
    // 用户亲手把输入成本定为 1.0（与第一次建议相同），输出成本保持未手改的预览值。
    const secondProposal = proposedFormFromPreview(
      first,
      preview({ cost_input_per_1m: "1.5", cost_output_per_1m: "2.5" }),
    );
    const merged = mergeModelsDevDraft({
      baseline,
      draft: first,
      proposal: secondProposal,
      paramsSource: "models.dev",
      proposalParamsSource: "models.dev",
      manualFields: new Set<UpstreamFormField>(["cost_input_per_1m"]),
      manualParameterKeys: new Set(),
    });
    expect(merged.form.cost_input_per_1m).toBe("1.0");
    expect(merged.form.cost_output_per_1m).toBe("2.5");
    expect(merged.keptFields).toEqual(["cost_input_per_1m"]);
  });

  it("预览映射只取建议参数与四桶成本：null 保持空串、显式 0 保留，名称/倍率仍取当前草稿", () => {
    const draft = form({ name: "本地名字", markup: "1.5" });
    const proposed = proposedFormFromPreview(
      draft,
      preview({
        name: "快照中的名字",
        parameters: params({ max_input_tokens: 128000 }),
        cost_input_per_1m: "0.003",
        cost_output_per_1m: null,
        cache_read_per_1m: "0",
        cache_write_per_1m: null,
      }),
    );
    expect(proposed.name).toBe("本地名字");
    expect(proposed.markup).toBe("1.5");
    expect(proposed.parameters.max_input_tokens).toBe(128000);
    expect(proposed.cost_input_per_1m).toBe("0.003");
    expect(proposed.cost_output_per_1m).toBe("");
    expect(proposed.cache_read_per_1m).toBe("0");
    expect(proposed.cache_write_per_1m).toBe("");
  });
});

describe("models.dev 草稿建议摘要与保存提示", () => {
  it("实际后端 _micro 成本键显示为中文，未自动填入不再冒充手改", () => {
    const summary = adoptSummary({
      id: "um_01",
      name: "gpt-a",
      matched: true,
      status: "filled",
      filled: ["cost_input_per_1m_micro", "cache_read_per_1m_micro", "cache_write_per_1m_micro"],
      results: {
        cost_input_per_1m_micro: "filled",
        cache_read_per_1m_micro: "filled",
        cache_write_per_1m_micro: "filled",
        cost_output_per_1m_micro: "skipped-manual",
      },
    });
    expect(summary.title).toBe("models.dev 建议已合入本地草稿");
    expect(summary.description).toContain("快照可用建议：输入成本 / 1M、缓存读取成本 / 1M、缓存写入成本 / 1M");
    expect(summary.description).toContain("未自动填入（已有值或暂无可用正报价）：输出成本 / 1M");
    expect(summary.description).not.toContain("保留手改");
    expect(summary.description).not.toContain("_micro");
    expect(summary.title + summary.description).not.toMatch(/已保存|已兑入|即时保存/);

    const paramsSummary = adoptSummary({
      id: "um_01",
      name: "gpt-a",
      matched: true,
      status: "filled",
      filled: ["parameters.reasoning_levels", "parameters.default_reasoning_level"],
      results: {
        "parameters.reasoning_levels": "filled",
        "parameters.default_reasoning_level": "filled",
      },
    });
    expect(paramsSummary.description).toContain("思考档位、默认思考档位");
    expect(paramsSummary.description).not.toContain("parameters.");
  });

  it("skipped-ambiguous 不归入未自动填入；没有可填建议也不声称保存", () => {
    const onlyAmbiguous = adoptSummary({
      id: "um_01",
      name: "gpt-a",
      matched: true,
      status: "nothing-to-fill",
      filled: [],
      results: {
        cache_read_per_1m_micro: "skipped-ambiguous",
        cache_write_per_1m_micro: "skipped-ambiguous",
        cost_input_per_1m_micro: "skipped-manual",
      },
    });
    expect(onlyAmbiguous.title).toBe("有 2 项价格来源有歧义，需人工确认");
    expect(onlyAmbiguous.description).toContain("需人工确认：缓存读取成本 / 1M、缓存写入成本 / 1M");
    expect(onlyAmbiguous.description).toContain("已保留空值，未自动补齐");
    expect(onlyAmbiguous.description).toContain("未自动填入（已有值或暂无可用正报价）：输入成本 / 1M");
    expect(onlyAmbiguous.description).not.toContain("未自动填入（已有值或暂无可用正报价）：缓存读取");
    expect(onlyAmbiguous.description).not.toContain("保留手改");

    const mixed = adoptSummary({
      id: "um_01",
      name: "gpt-a",
      matched: true,
      status: "filled",
      filled: ["cost_input_per_1m_micro"],
      results: {
        cost_input_per_1m_micro: "filled",
        cache_read_per_1m_micro: "skipped-ambiguous",
      },
    });
    expect(mixed.title).toBe("models.dev 建议已合入本地草稿，另有 1 项需人工确认");
    expect(mixed.description).toContain("价格来源有歧义，需人工确认：缓存读取成本 / 1M");
  });

  it("toast 尾注始终指向手动保存；草稿无变化则明确服务端未变", () => {
    const changedWithoutKept = adoptDraftNote(null, true);
    expect(changedWithoutKept).toContain("只填入本地草稿");
    expect(changedWithoutKept).toContain("尚未保存");
    expect(changedWithoutKept).toContain("点「保存」提交");
    expect(changedWithoutKept).not.toMatch(/已保存|无需再点/);

    const unchanged = adoptDraftNote(null, false);
    expect(unchanged).toContain("草稿未被改动");
    expect(unchanged).toContain("服务端数据未变");

    const kept = adoptDraftNote(
      { message: "已填入本地草稿；你已手改的能力参数保持不变。", keptFields: ["parameters"] },
      true,
    );
    expect(kept).toContain("新建议只填入本地草稿");
    expect(kept).toContain("你已手改的字段保持不变");
    expect(kept).toContain("尚未保存");
    expect(kept).not.toContain("已保存");
  });
});
