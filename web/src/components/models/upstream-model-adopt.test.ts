import { describe, expect, it } from "vitest";

import {
  adoptOutcomeNote,
  adoptSummary,
  rebaseUpstreamFormAfterAdopt,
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

describe("F08：models.dev 回包的三方合并", () => {
  it("没有手改：服务端补齐的能力参数与成本全部采纳，基线同步前移且无保留提示", () => {
    const baseline = form();
    const server = form({
      parameters: params({ max_input_tokens: 128000, max_output_tokens: 8192, tool_call: true }),
      cost_input_per_1m: "1.000000",
      cost_output_per_1m: "2.000000",
    });
    const result = rebaseUpstreamFormAfterAdopt({
      baseline,
      draft: baseline,
      server,
      paramsSource: "manual",
      serverParamsSource: "models.dev",
    });
    expect(result.baseline).toEqual(server);
    expect(result.form).toEqual(server);
    expect(result.notice).toBeNull();
    expect(result.keptFields).toEqual([]);
    expect(result.updatedFields).toContain("parameters");
    expect(result.paramsSource).toBe("models.dev");
  });

  it("请求期间改的参数与成本不被服务端补齐覆盖；未改参数键采纳补齐值，并提示冲突核对", () => {
    const baseline = form();
    const draft = form({
      parameters: params({ max_input_tokens: 999999 }),
      cost_input_per_1m: "2.5",
    });
    const server = form({
      parameters: params({ max_input_tokens: 128000, max_output_tokens: 8192, tool_call: true }),
      cost_input_per_1m: "1.000000",
      cost_output_per_1m: "2.000000",
      markup: "1.0000",
    });
    const result = rebaseUpstreamFormAfterAdopt({
      baseline,
      draft,
      server,
      paramsSource: "manual",
      serverParamsSource: "models.dev",
    });
    expect(result.baseline).toEqual(server);
    expect(result.form.parameters.max_input_tokens).toBe(999999);
    expect(result.form.parameters.max_output_tokens).toBe(8192);
    expect(result.form.parameters.tool_call).toBe(true);
    expect(result.form.cost_input_per_1m).toBe("2.5");
    expect(result.form.cost_output_per_1m).toBe("2.000000");
    expect(result.keptFields).toEqual(expect.arrayContaining(["parameters", "cost_input_per_1m"]));
    expect(result.conflictFields).toEqual(expect.arrayContaining(["parameters", "cost_input_per_1m"]));
    expect(result.notice?.conflict).toBe(true);
    expect(result.notice?.message).toContain("能力参数");
    expect(result.notice?.message).toContain("输入成本");
    expect(result.notice?.message).toContain("没有覆盖");
    expect(result.notice?.message).toContain("核对");
    expect(result.paramsSource).toBe("manual");
  });

  it("本地只改倍率/未补齐字段：保留手改为相对新基线的脏稿，提示核对但不是冲突", () => {
    const baseline = form({ cost_input_per_1m: "1.000000" });
    const draft = form({ cost_input_per_1m: "1.000000", markup: "1.5000" });
    const server = form({
      cost_input_per_1m: "1.000000",
      cost_output_per_1m: "3.000000",
      parameters: params({ max_input_tokens: 128000 }),
    });
    const result = rebaseUpstreamFormAfterAdopt({
      baseline,
      draft,
      server,
      paramsSource: "manual",
      serverParamsSource: "models.dev",
    });
    expect(result.form.markup).toBe("1.5000");
    expect(result.baseline.markup).toBe("1.0000");
    expect(result.form.cost_output_per_1m).toBe("3.000000");
    expect(result.keptFields).toEqual(["markup"]);
    expect(result.conflictFields).toEqual([]);
    expect(result.notice).not.toBeNull();
    expect(result.notice?.conflict).toBe(false);
    expect(result.notice?.message).toContain("倍率");
    expect(result.notice?.message).toContain("未保存草稿");
    expect(result.paramsSource).toBe("models.dev");
  });

  it("兑入没有补齐任何字段：此前已有的未保存参数/成本草稿也保留为相对旧基线的脏稿", () => {
    const baseline = form();
    const draft = form({
      parameters: params({ input_types: ["text", "image"] }),
      cost_input_per_1m: "4.2",
      cost_output_per_1m: "abc",
    });
    const result = rebaseUpstreamFormAfterAdopt({
      baseline,
      draft,
      server: baseline,
      paramsSource: "manual",
      serverParamsSource: "manual",
    });
    expect(result.form.parameters.input_types).toEqual(["text", "image"]);
    expect(result.form.cost_input_per_1m).toBe("4.2");
    expect(result.form.cost_output_per_1m).toBe("abc");
    expect(result.baseline).toEqual(baseline);
    expect(result.keptFields).toEqual(
      expect.arrayContaining(["parameters", "cost_input_per_1m", "cost_output_per_1m"]),
    );
    expect(result.conflictFields).toEqual([]);
    expect(result.notice?.conflict).toBe(false);
  });

  it("本地清空已配成本 vs 服务端仍为空：保留清空意图；本地非法输入不被合法补齐替换", () => {
    const baseline = form({ cost_input_per_1m: "1.000000" });
    const cleared = form({ cost_input_per_1m: "" });
    const server = form({ cost_input_per_1m: "1.000000" });
    const clearResult = rebaseUpstreamFormAfterAdopt({
      baseline,
      draft: cleared,
      server,
      paramsSource: "manual",
      serverParamsSource: "manual",
    });
    expect(clearResult.form.cost_input_per_1m).toBe("");
    expect(clearResult.baseline.cost_input_per_1m).toBe("1.000000");
    expect(clearResult.keptFields).toEqual(["cost_input_per_1m"]);
    expect(clearResult.conflictFields).toEqual([]);

    const unpriced = form();
    const invalidDraft = form({ cost_input_per_1m: "abc" });
    const filled = form({ cost_input_per_1m: "1.000000" });
    const invalidResult = rebaseUpstreamFormAfterAdopt({
      baseline: unpriced,
      draft: invalidDraft,
      server: filled,
      paramsSource: "manual",
      serverParamsSource: "models.dev",
    });
    expect(invalidResult.form.cost_input_per_1m).toBe("abc");
    expect(invalidResult.baseline.cost_input_per_1m).toBe("1.000000");
    expect(invalidResult.conflictFields).toContain("cost_input_per_1m");
    expect(invalidResult.notice?.conflict).toBe(true);
  });

  it("同一参数键本地改成的值恰与服务端补齐一致：无冲突、无残留脏草稿提示", () => {
    const baseline = form();
    const draft = form({ parameters: params({ max_output_tokens: 8192 }) });
    const server = form({ parameters: params({ max_output_tokens: 8192 }) });
    const result = rebaseUpstreamFormAfterAdopt({
      baseline,
      draft,
      server,
      paramsSource: "manual",
      serverParamsSource: "models.dev",
    });
    expect(result.form.parameters).toEqual(server.parameters);
    expect(result.keptFields).toEqual([]);
    expect(result.notice).toBeNull();
  });

  it("其余表单字段同样按旧基线三方合并；名称冲突保留本地并提示", () => {
    const baseline = form();
    const draft = form({ name: "本地改名" });
    const server = form({ name: "服务端改名", cost_input_per_1m: "0.500000" });
    const result = rebaseUpstreamFormAfterAdopt({
      baseline,
      draft,
      server,
      paramsSource: "manual",
      serverParamsSource: "manual",
    });
    expect(result.form.name).toBe("本地改名");
    expect(result.baseline.name).toBe("服务端改名");
    expect(result.form.cost_input_per_1m).toBe("0.500000");
    expect(result.conflictFields).toEqual(["name"]);
    expect(result.notice?.message).toContain("模型名");
  });

  it("缓存读取/写入成本按同一套三方合并：等待期间的手改保留，未改的空桶采纳服务端补齐", () => {
    const baseline = form();
    const draft = form({ cache_read_per_1m: "0.05" });
    const server = form({
      cache_read_per_1m: "0.100000",
      cache_write_per_1m: "0.200000",
    });
    const result = rebaseUpstreamFormAfterAdopt({
      baseline,
      draft,
      server,
      paramsSource: "manual",
      serverParamsSource: "models.dev",
    });
    expect(result.form.cache_read_per_1m).toBe("0.05");
    expect(result.form.cache_write_per_1m).toBe("0.200000");
    expect(result.baseline.cache_read_per_1m).toBe("0.100000");
    expect(result.keptFields).toEqual(["cache_read_per_1m"]);
    expect(result.conflictFields).toEqual(["cache_read_per_1m"]);
    expect(result.notice?.message).toContain("缓存读取成本");
  });
});

describe("models.dev 兑入摘要（四桶成本 + 歧义状态）", () => {
  it("实际后端 `_micro` 成本键也显示为中文标签，缓存两桶不露原始键名", () => {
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
    expect(summary.title).toBe("已兑入并保存 3 项");
    expect(summary.description).toContain("输入成本 / 1M");
    expect(summary.description).toContain("缓存读取成本 / 1M");
    expect(summary.description).toContain("缓存写入成本 / 1M");
    expect(summary.description).toContain("未自动填入（已有值或暂无可用正报价）：输出成本 / 1M");
    expect(summary.description).not.toContain("保留手改");
    expect(summary.description).not.toContain("_micro");
  });

  it("skipped-ambiguous 不归入未自动填入：明确提示价格来源有歧义、需人工确认且空值未补齐", () => {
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
    expect(mixed.title).toBe("已兑入并保存 1 项，另有 1 项需人工确认");
    expect(mixed.description).toContain("价格来源有歧义，需人工确认：缓存读取成本 / 1M");
  });

  it("已有值与无可用正报价的桶不冒充手改：写入已完成，只有合并保留的草稿才需要再保存", () => {
    const summary = adoptSummary({
      id: "um_01",
      name: "deepseek-flash",
      matched: true,
      status: "filled",
      filled: ["parameters.output_types"],
      results: {
        "parameters.output_types": "filled",
        cache_read_per_1m_micro: "skipped-manual",
        cache_write_per_1m_micro: "skipped-manual",
      },
    });
    expect(summary.title).toBe("已兑入并保存 1 项");
    expect(summary.description).toContain("未自动填入（已有值或暂无可用正报价）：缓存读取成本 / 1M、缓存写入成本 / 1M");
    expect(summary.description).not.toContain("保留手改");

    const savedOnly = adoptOutcomeNote(null);
    expect(savedOnly).toContain("兑入结果已即时保存");
    expect(savedOnly).toContain("无需再点「保存」");

    const rebased = rebaseUpstreamFormAfterAdopt({
      baseline: form(),
      draft: form({ cache_write_per_1m: "0" }),
      server: form({ cache_read_per_1m: "0.003" }),
      paramsSource: "manual",
      serverParamsSource: "models.dev",
    });
    const pendingDraft = adoptOutcomeNote(rebased.notice);
    expect(pendingDraft).toContain("自动填入的结果已即时保存");
    expect(pendingDraft).toContain("你在等待期间的手改仍为未保存草稿");
    expect(pendingDraft).toContain("核对后点「保存」");
  });
});
