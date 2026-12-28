import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  acceptFxSave,
  buildFxSavePayload,
  fxFormOf,
  fxMergeNoticeText,
  fxRateDraftsOf,
  fxServerSnapshotOf,
  initialFxDraftState,
  mergeFxServer,
  parseFxRate,
  resetFxDraft,
  type FxServerSnapshot,
} from "./fx-draft";

const values = {
  fx_mode: "manual",
  fx_api_url: "https://old.example/rates",
  fx_extract_mode: "field",
  fx_rules_json: '{"CNY":"rates.CNY"}',
};
const rates = [
  { currency: "CNY", rate_micro: 140_000, as_of_ms: 1, source: "manual" },
  { currency: "EUR", rate_micro: 920_000, as_of_ms: 1, source: "manual" },
];
const oldServer = fxServerSnapshotOf({ values, rates });

describe("F13：汇率查询刷新/同步后的草稿合并", () => {
  it("首次加载用服务端数据初始化表单与汇率草稿", () => {
    const state = mergeFxServer(initialFxDraftState(), oldServer);
    expect(state.server).toEqual(oldServer);
    expect(state.form).toEqual(fxFormOf({ values }));
    expect(state.rates).toEqual([
      { currency: "CNY", rate: "0.14" },
      { currency: "EUR", rate: "0.92" },
    ]);
    expect(state.notice).toBeNull();
    expect(resetFxDraft(state)).toMatchObject({ form: state.form, rates: state.rates, notice: null });
  });

  it("刷新只 hydrate 未编辑的基线字段：保留脏字段与新增草稿，同时报告已更新与冲突", () => {
    const hydrated = mergeFxServer(initialFxDraftState(), oldServer);
    const dirty = {
      ...hydrated,
      form: {
        ...hydrated.form,
        apiUrl: "https://draft.example/rates",
        extractMode: "regex",
        rules: '{"CNY":"draft"}',
      },
      rates: [
        { currency: "CNY", rate: "0.15" },
        { currency: "EUR", rate: "0.92" },
        { currency: "JPY", rate: "" },
      ],
    };
    const next = fxServerSnapshotOf({
      values: {
        fx_mode: "api",
        fx_api_url: "https://server.example/rates",
        fx_extract_mode: "field",
        fx_rules_json: '{"CNY":"server"}',
      },
      rates: [
        { currency: "CNY", rate_micro: 160_000, as_of_ms: 2, source: "api" },
        { currency: "EUR", rate_micro: 930_000, as_of_ms: 2, source: "api" },
        { currency: "GBP", rate_micro: 790_000, as_of_ms: 2, source: "api" },
      ],
    });
    const merged = mergeFxServer(dirty, next);
    // 未编辑的 mode 与 EUR 跟随新基线；其余未编辑的 GBP 作为新行补入。
    expect(merged.form.mode).toBe("api");
    expect(merged.rates.find((row) => row.currency === "EUR")?.rate).toBe("0.93");
    expect(merged.rates.find((row) => row.currency === "GBP")?.rate).toBe("0.79");
    // 用户改过的字段全部保留（即使服务端也改了 = 冲突）。
    expect(merged.form.apiUrl).toBe("https://draft.example/rates");
    expect(merged.form.extractMode).toBe("regex");
    expect(merged.form.rules).toBe('{"CNY":"draft"}');
    expect(merged.rates.find((row) => row.currency === "CNY")?.rate).toBe("0.15");
    // 本地新增的草稿行不被服务端刷新清掉。
    expect(merged.rates.find((row) => row.currency === "JPY")?.rate).toBe("");
    expect(merged.server).toEqual(next);
    expect(merged.notice?.conflicts).toEqual(["接口地址", "取值规则", "CNY 汇率"]);
    expect(merged.notice?.updated).toEqual(["汇率来源", "EUR 汇率", "GBP 汇率"]);
    const text = fxMergeNoticeText(merged.notice);
    expect(text).toContain("冲突");
    expect(text).toContain("已更新");
    expect(text).toContain("请核对后再保存或撤销");
    // 同一个新快照会因 setQueryData 后再取数被 effect 再看一次：不能把刚提示的已更新/冲突清掉。
    expect(mergeFxServer(merged, next)).toBe(merged);
  });

  it("只有本地脏字段时同值刷新不弹提示也不覆盖；清空已编辑字段回基线后恢复为可 hydrate", () => {
    const hydrated = mergeFxServer(initialFxDraftState(), oldServer);
    const dirty = {
      ...hydrated,
      form: { ...hydrated.form, apiUrl: "https://draft.example/rates" },
    };
    const same = mergeFxServer(dirty, oldServer);
    expect(same.form.apiUrl).toBe("https://draft.example/rates");
    expect(same.notice).toBeNull();
    // 撤销/手改回旧基线值后，它不再是脏字段，新数据可以正常 hydrate。
    const cleanAgain = { ...same, form: { ...same.form, apiUrl: "https://old.example/rates" } };
    const next = fxServerSnapshotOf({ values: { ...values, fx_api_url: "https://new.example" }, rates });
    const merged = mergeFxServer(cleanAgain, next);
    expect(merged.form.apiUrl).toBe("https://new.example");
    expect(merged.notice?.updated).toEqual(["接口地址"]);
    expect(fxMergeNoticeText(merged.notice)).toContain("已更新");
    expect(fxMergeNoticeText(merged.notice)).toContain("已保留");
  });

  it("本地改到与服务端新值相同视为已对齐，不误报冲突；失效文本按脏字段保留", () => {
    const hydrated = mergeFxServer(initialFxDraftState(), oldServer);
    const aligned = { ...hydrated, form: { ...hydrated.form, mode: "api" } };
    const next = fxServerSnapshotOf({ values: { ...values, fx_mode: "api" }, rates });
    const merged = mergeFxServer(aligned, next);
    expect(merged.form.mode).toBe("api");
    expect(merged.notice).toBeNull();
    const invalid = {
      ...hydrated,
      rates: hydrated.rates.map((row) => (row.currency === "CNY" ? { ...row, rate: "abc" } : row)),
    };
    expect(parseFxRate(invalid.rates[0]!.rate)).toBeNull();
    expect(mergeFxServer(invalid, next).rates[0]?.rate).toBe("abc");
    expect(parseFxRate("0.138889")).toBe(138_889);
    expect(parseFxRate("0")).toBeNull();
  });

  it("reset 回到当前服务端基线并清掉合并提示/新增草稿", () => {
    const hydrated = mergeFxServer(initialFxDraftState(), oldServer);
    const dirty = {
      ...hydrated,
      form: { ...hydrated.form, rules: "draft" },
      rates: [...hydrated.rates, { currency: "JPY", rate: "0.007" }],
      notice: { updated: ["接口地址"], conflicts: ["取值规则"] },
    };
    const reset = resetFxDraft(dirty);
    expect(reset.form).toEqual(hydrated.form);
    expect(reset.rates).toEqual(hydrated.rates);
    expect(reset.notice).toBeNull();
  });
});

describe("F13：保存请求只带脏字段，保存成功后更新基线但保留保存期间的新编辑", () => {
  const baseline: FxServerSnapshot = oldServer;
  it("只提交相对基线的脏字段/汇率，并带版本号", () => {
    const payload = buildFxSavePayload(
      baseline,
      {
        form: {
          mode: "api",
          apiUrl: "https://old.example/rates",
          extractMode: "regex",
          rules: '{"CNY":"new"}',
        },
        rates: [
          { currency: "CNY", rate: "0.20" },
          { currency: "EUR", rate: "0.92" },
          { currency: "JPY", rate: "0.007" },
        ],
      },
      7,
    );
    expect(payload).toEqual({
      values: {
        fx_mode: "api",
        fx_extract_mode: "regex",
        fx_rules_json: '{"CNY":"new"}',
      },
      rates: { CNY: 200_000, JPY: 7_000 },
      version: 7,
    });
  });

  it("保存成功：已提交且期间未再改的字段采用服务端规范化新值并清脏，新基线正确更新", () => {
    let state = mergeFxServer(initialFxDraftState(), baseline);
    const submitted = {
      form: { ...state.form, mode: "api", apiUrl: "https://new.example/rates" },
      rates: state.rates.map((row) => (row.currency === "CNY" ? { ...row, rate: "0.200000" } : row)),
    };
    state = { ...state, form: submitted.form, rates: submitted.rates };
    const next = fxServerSnapshotOf({
      values: { ...values, fx_mode: "api", fx_api_url: "https://new.example/rates" },
      rates: [
        { currency: "CNY", rate_micro: 200_000, as_of_ms: 3, source: "manual" },
        { currency: "EUR", rate_micro: 920_000, as_of_ms: 3, source: "manual" },
      ],
    });
    const saved = acceptFxSave(state, next, submitted);
    expect(saved.server).toEqual(next);
    expect(saved.form).toEqual(next.form);
    expect(saved.rates).toEqual(fxRateDraftsOf(next));
    expect(saved.notice).toBeNull();
  });

  it("保存期间继续输入的内容不被成功响应覆盖：已提交字段采用新基线，新改动保留为脏草稿", () => {
    let state = mergeFxServer(initialFxDraftState(), baseline);
    const submitted = {
      form: { ...state.form, rules: '{"CNY":"submitted"}' },
      rates: state.rates.map((row) => (row.currency === "CNY" ? { ...row, rate: "0.20" } : row)),
    };
    state = {
      ...state,
      form: { ...submitted.form, apiUrl: "https://typed-again.example" },
      rates: [
        { currency: "CNY", rate: "0.25" },
        ...submitted.rates.slice(1),
        { currency: "JPY", rate: "0.007" },
      ],
    };
    const next = fxServerSnapshotOf({
      values: { ...values, fx_rules_json: '{"CNY":"submitted"}' },
      rates: [
        { currency: "CNY", rate_micro: 200_000, as_of_ms: 4, source: "manual" },
        { currency: "EUR", rate_micro: 920_000, as_of_ms: 4, source: "manual" },
      ],
    });
    const saved = acceptFxSave(state, next, submitted);
    expect(saved.server).toEqual(next);
    expect(saved.form.rules).toBe('{"CNY":"submitted"}');
    expect(saved.form.apiUrl).toBe("https://typed-again.example");
    expect(saved.rates.find((row) => row.currency === "CNY")?.rate).toBe("0.25");
    expect(saved.rates.find((row) => row.currency === "EUR")?.rate).toBe("0.92");
    expect(saved.rates.find((row) => row.currency === "JPY")?.rate).toBe("0.007");
    expect(saved.notice).not.toBeNull();
    expect(fxMergeNoticeText(saved.notice)).toContain("仍保留");
    // 保存响应写入缓存后 refetch 同快照，不重复清掉“保存期间继续编辑”的提示。
    expect(mergeFxServer(saved, next)).toBe(saved);
  });
});

describe("F13：FxSection 接线契约（源码检查）", () => {
  const source = readFileSync(new URL("./fx-section.tsx", import.meta.url), "utf8");

  it("查询刷新经 mergeFxServer 合并且同步挂起时跳过；不再整表单/整汇率表回灌", () => {
    expect(source).toContain("if (!data || sync.isPending) return;");
    expect(source).toContain("setDraft((previous) => mergeFxServer(previous, fxServerSnapshotOf(data)))");
    expect(source).toContain("setDraft((previous) => acceptFxSave(previous, nextServer, vars.submitted))");
    expect(source).toContain("fxMergeNoticeText(notice)");
    expect(source).not.toContain("setForm(");
    expect(source).not.toContain("setRates(");
    expect(source).not.toContain("transition-all");
  });
});
