import type { MemberDraft } from "@/components/models/member-drafts";
import type { PublicModelCreate, PublicModelPatch } from "@/generated/contract";
import type { PublicModel } from "@/types";

import {
  EMPTY_PUBLIC_MODEL_FORM,
  formOf,
  normalizeForm,
  patchPayloadOf,
  sameMemberDrafts,
  type PublicModelForm,
} from "./public-model-form";

const FORM_FIELDS: readonly (keyof PublicModelForm)[] = [
  "name",
  "routing_mode",
  "note",
  "enabled",
  "members",
];

const FIELD_LABELS: Record<keyof PublicModelForm, string> = {
  name: "名称",
  routing_mode: "路由策略",
  note: "备注",
  enabled: "启用状态",
  members: "成员编排",
};

/** 显式加载最新内容后的三方合并摘要：用了谁的值、哪些字段需要用户核对。 */
export interface PublicModelRecovery {
  latestVersion: number;
  updatedAtMs: number;
  /** 本地改过、合并后仍相对最新版本不同的字段（本地值原样保留）。 */
  keptFields: (keyof PublicModelForm)[];
  /** 本地没改、采纳了服务器最新值的字段。 */
  updatedFields: (keyof PublicModelForm)[];
  /** 本地和服务器都改了且值不同的字段：保留本地，必须提示核对。 */
  overlappingFields: (keyof PublicModelForm)[];
}

/**
 * 公开模型编辑会话（F07）：草稿、脏标记基线与请求版本三者绑定在同一会话。
 *
 * baseVersion 只在首次 hydrate、保存成功（服务器回新版本）或用户显式「加载最新内容」
 * 核对合并后推进；同 id 的轮询/refetch 不会改绑版本或回灌草稿，保存永远发送草稿所基于的版本。
 */
export interface PublicModelEditSession {
  draft: PublicModelForm;
  baseline: PublicModelForm | null;
  baseVersion: number | null;
  hydratedKey: string;
  recovery: PublicModelRecovery | null;
}

export type PublicModelSessionAction =
  | { type: "hydrate"; key: string; model: PublicModel | null }
  | { type: "patch"; patch: Partial<PublicModelForm> }
  | { type: "set-members"; members: MemberDraft[] }
  | { type: "reset-field"; field: keyof PublicModelForm }
  | { type: "reset-all" }
  | { type: "saved"; saved: PublicModel }
  | { type: "rebased"; latest: PublicModel };

export type PublicModelSaveRequest =
  { kind: "create"; body: PublicModelCreate } | { kind: "update"; body: PublicModelPatch };

export function initialPublicModelSession(): PublicModelEditSession {
  return {
    draft: EMPTY_PUBLIC_MODEL_FORM,
    baseline: null,
    baseVersion: null,
    hydratedKey: "",
    recovery: null,
  };
}

function sameFieldValue(
  field: keyof PublicModelForm,
  left: PublicModelForm,
  right: PublicModelForm,
): boolean {
  if (field === "members") return sameMemberDrafts(left.members, right.members);
  return Object.is(left[field], right[field]);
}

function changedFields(
  before: PublicModelForm | null,
  after: PublicModelForm,
): Set<keyof PublicModelForm> {
  const changed = new Set<keyof PublicModelForm>();
  if (!before) return changed;
  for (const field of FORM_FIELDS) {
    if (!sameFieldValue(field, before, after)) changed.add(field);
  }
  return changed;
}

export function publicModelSessionReducer(
  state: PublicModelEditSession,
  action: PublicModelSessionAction,
): PublicModelEditSession {
  switch (action.type) {
    case "hydrate": {
      // 同一 id 的轮询/refetch 不是新编辑会话：绝不回灌草稿，也不改 baseVersion。
      if (state.hydratedKey === action.key) return state;
      if (action.model === null) {
        return {
          draft: EMPTY_PUBLIC_MODEL_FORM,
          baseline: EMPTY_PUBLIC_MODEL_FORM,
          baseVersion: null,
          hydratedKey: action.key,
          recovery: null,
        };
      }
      const initial = formOf(action.model);
      return {
        draft: initial,
        baseline: initial,
        baseVersion: action.model.version,
        hydratedKey: action.key,
        recovery: null,
      };
    }
    case "patch":
      return { ...state, draft: { ...state.draft, ...action.patch }, recovery: null };
    case "set-members":
      return { ...state, draft: { ...state.draft, members: action.members }, recovery: null };
    case "reset-field": {
      if (!state.baseline) return state;
      return {
        ...state,
        draft: { ...state.draft, [action.field]: state.baseline[action.field] },
        recovery: null,
      };
    }
    case "reset-all":
      return state.baseline ? { ...state, draft: state.baseline, recovery: null } : state;
    case "saved": {
      const saved = normalizeForm(state.draft);
      return {
        ...state,
        draft: saved,
        baseline: saved,
        baseVersion: action.saved.version,
        hydratedKey: action.saved.id,
        recovery: null,
      };
    }
    case "rebased": {
      const latestForm = formOf(action.latest);
      const localDirty = changedFields(state.baseline, state.draft);
      const serverDirty = changedFields(state.baseline, latestForm);
      const keptFields: (keyof PublicModelForm)[] = [];
      const updatedFields: (keyof PublicModelForm)[] = [];
      const overlappingFields: (keyof PublicModelForm)[] = [];
      for (const field of FORM_FIELDS) {
        const localChanged = localDirty.has(field);
        const serverChanged = serverDirty.has(field);
        if (localChanged && !sameFieldValue(field, state.draft, latestForm)) {
          keptFields.push(field);
          if (serverChanged) overlappingFields.push(field);
        } else if (serverChanged && !localChanged) {
          updatedFields.push(field);
        }
      }
      // 三方合并：未在本地改过的字段采纳最新；本地改过的字段保留本地值。
      // 两边都改的字段不自动覆盖本地，进入 overlappingFields 提示用户核对。
      const merged: PublicModelForm = {
        ...latestForm,
        ...(localDirty.has("name") ? { name: state.draft.name } : {}),
        ...(localDirty.has("routing_mode") ? { routing_mode: state.draft.routing_mode } : {}),
        ...(localDirty.has("note") ? { note: state.draft.note } : {}),
        ...(localDirty.has("enabled") ? { enabled: state.draft.enabled } : {}),
        ...(localDirty.has("members") ? { members: state.draft.members } : {}),
      };
      return {
        ...state,
        draft: merged,
        baseline: latestForm,
        baseVersion: action.latest.version,
        recovery: {
          latestVersion: action.latest.version,
          updatedAtMs: action.latest.updated_at_ms,
          keptFields,
          updatedFields,
          overlappingFields,
        },
      };
    }
  }
}

/** 用编辑会话的草稿与基线版本构造保存请求；v2 轮询不会进入这里的 version。 */
export function publicModelSaveRequest(
  session: PublicModelEditSession,
  isNew: boolean,
): PublicModelSaveRequest {
  if (isNew) {
    return { kind: "create", body: patchPayloadOf(session.draft, null) };
  }
  if (session.baseVersion === null) {
    throw new Error("公开模型草稿缺少基线版本，无法保存");
  }
  return {
    kind: "update",
    body: {
      ...patchPayloadOf(session.draft, session.baseline),
      version: session.baseVersion,
    },
  };
}

function fieldList(fields: readonly (keyof PublicModelForm)[]): string {
  return fields.map((field) => FIELD_LABELS[field]).join("、");
}

/** 加载最新内容后的页内核对提示；没有合并就不渲染。 */
export function publicModelRebaseNotice(recovery: PublicModelRecovery | null): string | null {
  if (!recovery) return null;
  const loaded = "已加载最新版本（版本 " + recovery.latestVersion + "）";
  if (recovery.overlappingFields.length > 0) {
    return (
      loaded +
      "，你的本地修改已保留为新版本上的未保存草稿。以下字段两边都改过：" +
      fieldList(recovery.overlappingFields) +
      "；已保留你的填写，请核对后再保存。其余未改动的字段已同步为最新。"
    );
  }
  if (recovery.keptFields.length > 0) {
    return (
      loaded +
      "，本地修改已保留为新版本上的未保存草稿（" +
      fieldList(recovery.keptFields) +
      "）。未改动的字段已同步为最新，请核对后再保存。"
    );
  }
  return loaded + "，你的草稿与最新内容一致；可继续编辑或返回其他页面。";
}
