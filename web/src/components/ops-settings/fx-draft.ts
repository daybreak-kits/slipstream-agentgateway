import type { FxSettingsOut } from "@/generated/contract";
import { fmtFxRateInput } from "@/lib/format";

/** 汇率分区编辑态：四项来源设置 + 手动汇率表草稿（F13）。 */
export interface FxForm {
  mode: string;
  apiUrl: string;
  extractMode: string;
  rules: string;
}

export interface FxRateDraft {
  currency: string;
  rate: string;
}

export interface FxRateBaseline {
  currency: string;
  rateMicro: number;
}

/** 服务端基线快照：只有查询/同步/保存响应里的值，不含最近同步记录等展示字段。 */
export interface FxServerSnapshot {
  form: FxForm;
  rates: FxRateBaseline[];
}

export interface FxSubmittedDraft {
  form: FxForm;
  rates: FxRateDraft[];
}

/** 最近一次服务端刷新/同步合并的结果；用字段/币种的可读名提示已更新与冲突。 */
export interface FxMergeNotice {
  updated: string[];
  conflicts: string[];
  /** 保存成功后仍保留的保存期间新编辑（不是与服务端冲突，而是尚未提交的新草稿）。 */
  keptAfterSave?: string[];
}

export interface FxDraftState {
  server: FxServerSnapshot | null;
  form: FxForm;
  rates: FxRateDraft[];
  notice: FxMergeNotice | null;
}

export const EMPTY_FX_FORM: FxForm = {
  mode: "manual",
  apiUrl: "",
  extractMode: "field",
  rules: "{}",
};

const FX_FIELDS = ["mode", "apiUrl", "extractMode", "rules"] as const;
type FxField = (typeof FX_FIELDS)[number];

const FIELD_LABELS: Record<FxField, string> = {
  mode: "汇率来源",
  apiUrl: "接口地址",
  extractMode: "取值方式",
  rules: "取值规则",
};

/** 输入文本折成 micro-USD；空/非正/非有限值按无效处理。 */
export function parseFxRate(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) return null;
  const micro = Math.round(value * 1_000_000);
  return micro > 0 ? micro : null;
}

export function fxFormOf(payload: { values: Record<string, string> }): FxForm {
  return {
    mode: payload.values.fx_mode ?? "manual",
    apiUrl: payload.values.fx_api_url ?? "",
    extractMode: payload.values.fx_extract_mode ?? "field",
    rules: payload.values.fx_rules_json ?? "{}",
  };
}

export function fxServerSnapshotOf(
  payload: Pick<FxSettingsOut, "values" | "rates">,
): FxServerSnapshot {
  return {
    form: fxFormOf(payload),
    rates: payload.rates.map((row) => ({ currency: row.currency, rateMicro: row.rate_micro })),
  };
}

export function fxRateDraftsOf(server: FxServerSnapshot | null): FxRateDraft[] {
  return (server?.rates ?? []).map((row) => ({
    currency: row.currency,
    rate: fmtFxRateInput(row.rateMicro),
  }));
}

export function initialFxDraftState(): FxDraftState {
  return { server: null, form: EMPTY_FX_FORM, rates: [], notice: null };
}

function noticeOf(updated: string[], conflicts: string[]): FxMergeNotice | null {
  if (updated.length === 0 && conflicts.length === 0) return null;
  return { updated, conflicts };
}

function sameFxSnapshot(left: FxServerSnapshot, right: FxServerSnapshot): boolean {
  if (FX_FIELDS.some((field) => left.form[field] !== right.form[field])) return false;
  if (left.rates.length !== right.rates.length) return false;
  const rates = new Map(left.rates.map((row) => [row.currency, row.rateMicro]));
  return right.rates.every((row) => rates.get(row.currency) === row.rateMicro);
}

/**
 * 把新的服务端快照三方合并进本地草稿（F13）：
 * - 本地未编辑（草稿值 === 旧基线）的字段/汇率采用新服务端的值；
 * - 本地已编辑的字段/汇率原样保留；若服务端也改了同一个字段，记入 conflicts；
 * - 本地新增的草稿币种行始终保留；服务端新增的币种行在未冲突时补入。
 * 服务端元数据（最近同步时间、运行记录）变化不触发草稿重置，只有值真的不同才提示。
 */
export function mergeFxServer(prev: FxDraftState, next: FxServerSnapshot): FxDraftState {
  if (prev.server === null) {
    return {
      server: next,
      form: { ...next.form },
      rates: fxRateDraftsOf(next),
      notice: null,
    };
  }
  // 同一份基线再次到达（setQueryData 后 refetch、轮询同值）是 no-op：
  // 不改草稿，也不清掉上一次真正变化时留下的已更新/冲突提示。
  if (sameFxSnapshot(prev.server, next)) return prev;
  const old = prev.server;
  const updated: string[] = [];
  const conflicts: string[] = [];
  const form = { ...prev.form };
  for (const field of FX_FIELDS) {
    const oldBase = old.form[field];
    const draftValue = prev.form[field];
    const nextBase = next.form[field];
    const localDirty = draftValue !== oldBase;
    const serverChanged = nextBase !== oldBase;
    if (!localDirty) {
      if (serverChanged) updated.push(FIELD_LABELS[field]);
      form[field] = nextBase;
    } else if (serverChanged && draftValue !== nextBase) {
      conflicts.push(FIELD_LABELS[field]);
    }
  }

  const oldRates = new Map(old.rates.map((row) => [row.currency, row.rateMicro]));
  const nextRates = new Map(next.rates.map((row) => [row.currency, row.rateMicro]));
  const rates: FxRateDraft[] = [];
  const handled = new Set<string>();
  for (const row of prev.rates) {
    const currency = row.currency;
    const label = currency + " 汇率";
    handled.add(currency);
    const oldMicro = oldRates.get(currency);
    const nextMicro = nextRates.get(currency);
    const parsedDraft = parseFxRate(row.rate);
    if (oldMicro !== undefined) {
      const localDirty = parsedDraft !== oldMicro;
      if (!localDirty) {
        if (nextMicro === undefined) {
          if (oldMicro !== undefined) updated.push(label);
        } else {
          if (nextMicro !== oldMicro) updated.push(label);
          rates.push({ currency, rate: fmtFxRateInput(nextMicro) });
        }
      } else if (nextMicro === undefined) {
        conflicts.push(label);
        rates.push(row);
      } else if (parsedDraft === nextMicro) {
        rates.push({ currency, rate: fmtFxRateInput(nextMicro) });
      } else if (nextMicro !== oldMicro) {
        conflicts.push(label);
        rates.push(row);
      } else {
        rates.push(row);
      }
    } else if (nextMicro !== undefined && parsedDraft !== nextMicro) {
      conflicts.push(label);
      rates.push(row);
    } else if (nextMicro !== undefined) {
      rates.push({ currency, rate: fmtFxRateInput(nextMicro) });
    } else {
      rates.push(row);
    }
  }
  for (const row of next.rates) {
    if (handled.has(row.currency)) continue;
    rates.push({ currency: row.currency, rate: fmtFxRateInput(row.rateMicro) });
    updated.push(row.currency + " 汇率");
  }
  return { server: next, form, rates, notice: noticeOf(updated, conflicts) };
}

/**
 * 保存成功后的基线推进（F13）：提交后未再改动的字段采用服务端规范化结果并清脏；
 * 保存请求在途时用户继续输入/新增的内容保留为新的未保存草稿，不被成功响应清掉。
 */
export function acceptFxSave(
  prev: FxDraftState,
  next: FxServerSnapshot,
  submitted: FxSubmittedDraft,
): FxDraftState {
  const form = { ...prev.form };
  const keptAfterSave: string[] = [];
  for (const field of FX_FIELDS) {
    if (prev.form[field] === submitted.form[field]) {
      form[field] = next.form[field];
    } else if (prev.form[field] !== next.form[field]) {
      keptAfterSave.push(FIELD_LABELS[field]);
    }
  }
  const submittedRates = new Map(submitted.rates.map((row) => [row.currency, row.rate]));
  const nextRates = new Map(next.rates.map((row) => [row.currency, row.rateMicro]));
  const rates: FxRateDraft[] = [];
  const handled = new Set<string>();
  for (const row of prev.rates) {
    const currency = row.currency;
    handled.add(currency);
    const submittedRate = submittedRates.get(currency);
    const nextMicro = nextRates.get(currency);
    const unchangedSinceSubmit = submittedRate !== undefined && row.rate === submittedRate;
    if (unchangedSinceSubmit) {
      if (nextMicro !== undefined) rates.push({ currency, rate: fmtFxRateInput(nextMicro) });
    } else if (nextMicro !== undefined && parseFxRate(row.rate) === nextMicro) {
      rates.push({ currency, rate: fmtFxRateInput(nextMicro) });
    } else {
      rates.push(row);
      if (nextMicro === undefined || parseFxRate(row.rate) !== nextMicro) {
        keptAfterSave.push(currency + " 汇率");
      }
    }
  }
  for (const row of next.rates) {
    if (handled.has(row.currency)) continue;
    rates.push({ currency: row.currency, rate: fmtFxRateInput(row.rateMicro) });
  }
  return {
    server: next,
    form,
    rates,
    notice:
      keptAfterSave.length > 0
        ? { updated: [], conflicts: [], keptAfterSave }
        : null,
  };
}

/** 撤销全部本地草稿：回到当前服务端基线并清掉合并提示。 */
export function resetFxDraft(prev: FxDraftState): FxDraftState {
  return {
    server: prev.server,
    form: prev.server === null ? EMPTY_FX_FORM : { ...prev.server.form },
    rates: fxRateDraftsOf(prev.server),
    notice: null,
  };
}

/** 表单里可读的合并提示；错误/冲突都给出原因与下一步动作。 */
export function fxMergeNoticeText(notice: FxMergeNotice | null): string {
  if (notice === null) return "";
  if (notice.keptAfterSave !== undefined && notice.keptAfterSave.length > 0) {
    return (
      "保存已生效，但你在保存期间继续修改了：" +
      notice.keptAfterSave.join("、") +
      "；这些新内容仍保留为未保存草稿，请核对后再保存。"
    );
  }
  if (notice.conflicts.length > 0) {
    const updatedPart =
      notice.updated.length > 0
        ? "未编辑的 " + String(notice.updated.length) + " 项已更新为服务端最新值（" + notice.updated.join("、") + "）；"
        : "未编辑的字段已更新为服务端最新值；";
    return (
      "冲突：服务端也更新了你正在编辑的字段（" +
      notice.conflicts.join("、") +
      "）。已保留你的未保存草稿，" +
      updatedPart +
      "请核对后再保存或撤销。"
    );
  }
  return (
    "服务端数据已更新：" +
    String(notice.updated.length) +
    " 项未编辑字段已更新（" +
    notice.updated.join("、") +
    "）；你的未保存草稿已保留，请核对后再保存。"
  );
}

export interface FxSavePayload {
  values: Record<string, string>;
  rates: Record<string, number>;
  version?: number;
}

/** 只提交相对基线改动的字段/汇率（F13：与合并同一份基线定义）。 */
export function buildFxSavePayload(
  baseline: FxServerSnapshot | null,
  draft: FxSubmittedDraft,
  version?: number,
): FxSavePayload {
  const values: Record<string, string> = {};
  if (baseline !== null) {
    if (draft.form.mode !== baseline.form.mode) values.fx_mode = draft.form.mode;
    if (draft.form.apiUrl !== baseline.form.apiUrl) values.fx_api_url = draft.form.apiUrl;
    if (draft.form.extractMode !== baseline.form.extractMode) {
      values.fx_extract_mode = draft.form.extractMode;
    }
    if (draft.form.rules !== baseline.form.rules) values.fx_rules_json = draft.form.rules;
  }
  const baselineRates = new Map(
    (baseline?.rates ?? []).map((row) => [row.currency, row.rateMicro]),
  );
  const rates: Record<string, number> = {};
  for (const row of draft.rates) {
    const micro = parseFxRate(row.rate);
    if (micro !== null && baselineRates.get(row.currency) !== micro) {
      rates[row.currency] = micro;
    }
  }
  return {
    values,
    rates,
    ...(version === undefined ? {} : { version }),
  };
}

/** 核对读回：成功响应里的服务端快照是否已经等于用户当前草稿（数值按 micro 规范化比较）。 */
export function fxDraftMatchesServer(server: FxServerSnapshot, draft: FxSubmittedDraft): boolean {
  if (FX_FIELDS.some((field) => draft.form[field] !== server.form[field])) return false;
  if (draft.rates.length !== server.rates.length) return false;
  return server.rates.every((row) => {
    const local = draft.rates.find((item) => item.currency === row.currency);
    return local !== undefined && parseFxRate(local.rate) === row.rateMicro;
  });
}

/** 当前草稿里相对服务端基线有差异的汇率行（新增行或数值改动，含无效输入）。 */
export function fxDirtyRates(
  server: FxServerSnapshot | null,
  rates: readonly FxRateDraft[],
): FxRateDraft[] {
  const baselineRates = new Map((server?.rates ?? []).map((row) => [row.currency, row.rateMicro]));
  return rates.filter((row) => parseFxRate(row.rate) !== baselineRates.get(row.currency));
}
