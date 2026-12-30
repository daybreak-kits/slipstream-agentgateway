import type {
  McpApprovedSource,
  McpParamSpec,
  McpServiceDraft,
} from "@/lib/control-plane/operations/mcp";

import { sourceKeyOf } from "./labels";

export { sourceKeyOf } from "./labels";

export interface McpDraftFormValues {
  name: string;
  description: string;
  /** sourceKeyOf(source) currently selected; "" when no approved source is chosen. */
  sourceKey: string;
  /** Raw form text for integers is kept until submit so invalid input stays visible. */
  params: Record<string, string | boolean>;
  /**
   * Offline metadata-only edit: the already validated coordinates and params of
   * the persisted draft. Only populated when no approved source can be resolved.
   */
  preservedDraft?: {
    source_id: string;
    source_version: string;
    params: Record<string, unknown>;
  };
}

export function defaultParamValues(source: McpApprovedSource): Record<string, string | boolean> {
  const values: Record<string, string | boolean> = {};
  for (const spec of source.param_schema) {
    if (spec.kind === "boolean") {
      values[spec.key] = typeof spec.default === "boolean" ? spec.default : false;
    } else if (spec.kind === "integer") {
      values[spec.key] = typeof spec.default === "number" ? String(spec.default) : "";
    } else {
      values[spec.key] = typeof spec.default === "string" ? spec.default : "";
    }
  }
  return values;
}

function valueFromStoredParam(
  spec: McpParamSpec,
  storedParams: Record<string, unknown>,
): string | boolean {
  const stored = storedParams[spec.key];
  if (spec.kind === "boolean") {
    if (typeof stored === "boolean") return stored;
    return typeof spec.default === "boolean" ? spec.default : false;
  }
  if (spec.kind === "integer") {
    if (typeof stored === "number") return String(stored);
    if (typeof stored === "string") return stored;
    return typeof spec.default === "number" ? String(spec.default) : "";
  }
  if (typeof stored === "string") return stored;
  return typeof spec.default === "string" ? spec.default : "";
}

export function paramValuesFromStored(
  source: McpApprovedSource,
  storedParams: Record<string, unknown>,
): Record<string, string | boolean> {
  const params: Record<string, string | boolean> = {};
  for (const spec of source.param_schema) {
    params[spec.key] = valueFromStoredParam(spec, storedParams);
  }
  return params;
}

export function initialDraftFormValues(
  source?: McpApprovedSource | null,
  draft?: McpServiceDraft | null,
): McpDraftFormValues {
  if (draft) {
    const params: Record<string, string | boolean> = {};
    if (source) {
      for (const spec of source.param_schema) {
        params[spec.key] = valueFromStoredParam(spec, draft.params);
      }
    }
    if (!source) {
      return {
        name: draft.name,
        description: draft.description,
        sourceKey: sourceKeyOf({ source_id: draft.source_id, version: draft.source_version }),
        params: {},
        preservedDraft: {
          source_id: draft.source_id,
          source_version: draft.source_version,
          params: { ...draft.params },
        },
      };
    }
    return {
      name: draft.name,
      description: draft.description,
      sourceKey: sourceKeyOf(source),
      params,
    };
  }
  if (source) {
    return {
      name: "",
      description: "",
      sourceKey: sourceKeyOf(source),
      params: defaultParamValues(source),
    };
  }
  return { name: "", description: "", sourceKey: "", params: {} };
}

export interface McpDraftPayload {
  name: string;
  description: string;
  source_id: string;
  source_version: string;
  params: Record<string, unknown>;
}

export type UncertainDraftVerifyOutcome =
  | "not-uncertain"
  | "preserve-server-current"
  | "preserve-server-advanced"
  | "preserve-server-missing";

/**
 * 结果不确定的写后核对只负责分类，永远不能据版本推断本次写成功：
 * 只有确定冲突的普通刷新才允许自动载入最新；不确定写无论服务器版本前进、仍旧或草稿消失，
 * 都先保留同一本地表单，由用户对照服务器快照后显式决定。
 */
export function uncertainDraftVerifyOutcome(
  wasUncertain: boolean,
  editorVersion: number | undefined,
  latestVersion: number | null,
): UncertainDraftVerifyOutcome {
  if (!wasUncertain) return "not-uncertain";
  if (latestVersion === null) return "preserve-server-missing";
  if (editorVersion !== undefined && latestVersion === editorVersion)
    return "preserve-server-current";
  return "preserve-server-advanced";
}

function comparableParams(values: McpDraftFormValues): Record<string, unknown> {
  return values.preservedDraft ? values.preservedDraft.params : values.params;
}

/** 人工对照快照：列出本地当前表单与服务器最新已保存值的实质字段差异。 */
export function draftSnapshotDiffFields(
  local: McpDraftFormValues,
  server: McpDraftFormValues,
): string[] {
  const fields: string[] = [];
  if (local.name !== server.name) fields.push("服务名称");
  if (local.description !== server.description) fields.push("说明");
  if (local.sourceKey !== server.sourceKey) fields.push("来源版本");
  if (JSON.stringify(comparableParams(local)) !== JSON.stringify(comparableParams(server))) {
    fields.push("已声明参数");
  }
  return fields;
}

export function buildDraftPayload(
  values: McpDraftFormValues,
  source?: McpApprovedSource | null,
): McpDraftPayload {
  if (!source) {
    const preserved = values.preservedDraft;
    if (
      !preserved ||
      values.sourceKey !==
        sourceKeyOf({ source_id: preserved.source_id, version: preserved.source_version })
    ) {
      throw new Error("当前没有已验证的批准来源；只能保留原来源、版本和参数保存名称与说明。");
    }
    return {
      name: values.name.trim(),
      description: values.description.trim(),
      source_id: preserved.source_id,
      source_version: preserved.source_version,
      params: { ...preserved.params },
    };
  }
  const params: Record<string, unknown> = {};
  for (const spec of source.param_schema) {
    const raw = values.params[spec.key];
    if (spec.kind === "boolean") {
      params[spec.key] = typeof raw === "boolean" ? raw : false;
      continue;
    }
    if (spec.kind === "integer") {
      const text = typeof raw === "string" ? raw.trim() : raw === undefined ? "" : String(raw);
      if (text === "") continue;
      if (/^-?\d+$/.test(text) && Number.isSafeInteger(Number(text))) {
        params[spec.key] = Number(text);
      } else {
        // Leave mistyped input as a string so the backend template validator
        // reports params.<key> instead of the UI silently coercing it.
        params[spec.key] = text;
      }
      continue;
    }
    params[spec.key] = typeof raw === "string" ? raw : raw === undefined ? "" : String(raw);
  }
  return {
    name: values.name.trim(),
    description: values.description.trim(),
    source_id: source.source_id,
    source_version: source.version,
    params,
  };
}
