/**
 * F08：models.dev 兑入/手动绑定后的抽屉会话合并。
 * 服务端回包是新的基线（已落库），但请求期间用户可能继续编辑参数或成本；
 * 以旧基线为共同祖先做三方合并：本地改过的字段保留为草稿，未改的字段采纳服务端补齐值。
 */
import { sameJson } from "@/lib/dirty-fields";
import type { ModelParameters, ModelParamsSource, ModelTypeSource } from "@/types";

export interface UpstreamFormState {
  upstream_id: string;
  name: string;
  model_type: string;
  model_type_source: ModelTypeSource;
  parameters: ModelParameters;
  cost_input_per_1m: string;
  cost_output_per_1m: string;
  markup: string;
}

export type UpstreamFormField = keyof UpstreamFormState;

const SCALAR_FIELDS = [
  "upstream_id",
  "name",
  "model_type",
  "model_type_source",
  "cost_input_per_1m",
  "cost_output_per_1m",
  "markup",
] as const satisfies readonly Exclude<UpstreamFormField, "parameters">[];

export const UPSTREAM_FORM_FIELD_LABELS: Record<UpstreamFormField, string> = {
  upstream_id: "所属上游",
  name: "模型名",
  model_type: "模型类型",
  model_type_source: "类型来源",
  parameters: "能力参数",
  cost_input_per_1m: "输入成本",
  cost_output_per_1m: "输出成本",
  markup: "倍率",
};

export interface UpstreamAdoptNotice {
  /** 面向用户的可操作提示；仅本地保留草稿时也提示核对，不只冲突才提示。 */
  message: string;
  conflict: boolean;
  keptFields: UpstreamFormField[];
  conflictFields: UpstreamFormField[];
}

export interface UpstreamAdoptRebaseInput {
  /** 请求发出前的服务端基线。 */
  baseline: UpstreamFormState;
  /** 回包到达时的最新本地表单（含请求期间继续输入的草稿）。 */
  draft: UpstreamFormState;
  /** 由回包行规范化的新服务端基线。 */
  server: UpstreamFormState;
  /** 回包到达时的本地来源徽章状态。 */
  paramsSource: ModelParamsSource;
  serverParamsSource: ModelParamsSource;
}

export interface UpstreamAdoptRebaseResult {
  form: UpstreamFormState;
  baseline: UpstreamFormState;
  paramsSource: ModelParamsSource;
  notice: UpstreamAdoptNotice | null;
  keptFields: UpstreamFormField[];
  conflictFields: UpstreamFormField[];
  updatedFields: UpstreamFormField[];
}

function sameParameterValue(left: unknown, right: unknown): boolean {
  return Object.is(left, right) || sameJson(left, right);
}

function noticeFor(keptFields: UpstreamFormField[], conflictFields: UpstreamFormField[]): UpstreamAdoptNotice | null {
  if (keptFields.length === 0) return null;
  const keptText = keptFields.map((field) => UPSTREAM_FORM_FIELD_LABELS[field]).join("、");
  if (conflictFields.length > 0) {
    const conflictText = conflictFields
      .map((field) => UPSTREAM_FORM_FIELD_LABELS[field])
      .join("、");
    return {
      conflict: true,
      keptFields,
      conflictFields,
      message:
        "已刷新服务端基线，但服务端补齐的" +
        conflictText +
        "与你在等待期间的手改冲突；已保留你的本地草稿（" +
        keptText +
        "），没有覆盖。请核对相关字段后再保存。",
    };
  }
  return {
    conflict: false,
    keptFields,
    conflictFields,
    message:
      "已刷新服务端基线；你在等待期间手改的" +
      keptText +
      "仍保留为未保存草稿，请核对后再保存。",
  };
}

export function rebaseUpstreamFormAfterAdopt(input: UpstreamAdoptRebaseInput): UpstreamAdoptRebaseResult {
  const { baseline, draft, server, paramsSource, serverParamsSource } = input;
  const merged: UpstreamFormState = { ...draft };
  const mergedRecord = merged as unknown as Record<string, unknown>;
  const keptFields: UpstreamFormField[] = [];
  const conflictFields: UpstreamFormField[] = [];
  const updatedFields: UpstreamFormField[] = [];

  for (const field of SCALAR_FIELDS) {
    const before = baseline[field];
    const local = draft[field];
    const remote = server[field];
    const localChanged = !Object.is(local, before);
    const serverChanged = !Object.is(remote, before);
    if (localChanged && !Object.is(local, remote)) {
      mergedRecord[field] = local;
      keptFields.push(field);
      if (serverChanged) conflictFields.push(field);
    } else {
      mergedRecord[field] = remote;
      if (serverChanged) updatedFields.push(field);
    }
  }

  // 能力参数按键三方合并：models.dev 只补空键，不能因为用户在等回包时改了另一个键就
  // 丢弃整块草稿，也不能把用户手改的键覆盖成服务端补齐值。
  const mergedParams: Record<string, unknown> = {
    ...(server.parameters as unknown as Record<string, unknown>),
  };
  let paramsKept = false;
  let paramsConflict = false;
  let paramsUpdated = false;
  for (const key of Object.keys(server.parameters) as Array<keyof ModelParameters>) {
    const before = baseline.parameters[key];
    const local = draft.parameters[key];
    const remote = server.parameters[key];
    const localChanged = !sameParameterValue(local, before);
    const serverChanged = !sameParameterValue(remote, before);
    if (localChanged && !sameParameterValue(local, remote)) {
      mergedParams[key] = local;
      paramsKept = true;
      if (serverChanged) paramsConflict = true;
    } else {
      mergedParams[key] = remote;
      if (serverChanged) paramsUpdated = true;
    }
  }
  merged.parameters = mergedParams as unknown as ModelParameters;
  if (paramsKept) {
    keptFields.push("parameters");
    if (paramsConflict) conflictFields.push("parameters");
  }
  if (paramsUpdated) updatedFields.push("parameters");

  const notice = noticeFor(keptFields, conflictFields);
  return {
    form: merged,
    baseline: server,
    // 本地参数草稿仍存在时继续显示手改来源，不拿服务端来源徽章掩盖未保存编辑。
    paramsSource: paramsKept ? (paramsSource === "models.dev" ? "manual" : paramsSource) : serverParamsSource,
    notice,
    keptFields,
    conflictFields,
    updatedFields,
  };
}
