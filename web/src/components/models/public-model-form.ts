import {
  type MemberDraft,
  memberDraftsOf,
  targetsPayload,
  validateMembers,
} from "@/components/models/member-drafts";
import { asRoutingMode, toInt } from "@/components/models/model-vocab";
import type { PublicModel, RoutingMode } from "@/types";

/**
 * 公开模型单页编辑器的整页草稿（ticket 13）。
 *
 * 基本信息与成员编排同属一份草稿：页面上只有一个「保存」，提交时也只发一个
 * PATCH /api/v1/public-models/{id}（可选 targets，服务端单事务）——不存在
 * 「基本信息已改、成员未改」的半成功，也就没有理由再拆成两个 Tab/两个保存按钮。
 */
export interface PublicModelForm {
  name: string;
  routing_mode: RoutingMode;
  note: string;
  enabled: boolean;
  /** 成员草稿（与基本信息同一份表单状态；ticket 14 会换 chip 展示，不改提交语义）。 */
  members: MemberDraft[];
}

/** 空白/新建草稿：数据未加载时占位，baseline 为 null 时不产生脏标记。 */
export const EMPTY_PUBLIC_MODEL_FORM: PublicModelForm = {
  name: "",
  routing_mode: "failover",
  note: "",
  enabled: true,
  members: [],
};

/** 公开模型写权限键目录（提示按此顺序展示）；不是每次保存都要求两个键。 */
export const SAVE_PERMISSIONS = ["public_models:write", "model_targets:write"] as const;

export interface PublicModelPermissions {
  /** 基本信息、策略、备注、启用与任意保存动作都要求 public_models:write。 */
  canWriteBasics: boolean;
  /** 只控制成员编排；缺它时基础字段仍可编辑保存。 */
  canWriteTargets: boolean;
  /** 当前身份缺少的权限键，按固定顺序展示。 */
  missing: (typeof SAVE_PERMISSIONS)[number][];
}

/** 缺失权限的影响范围说明（页面只读提示用）。 */
export const PERMISSION_SCOPE: Record<(typeof SAVE_PERMISSIONS)[number], string> = {
  "public_models:write": "名称、策略、备注与启用状态",
  "model_targets:write": "成员编排",
};

/** 按真实动作拆分权限：基础写始终必需；成员写只在改动/提交 targets 时需要。 */
export function publicModelPermissions(
  can: (permission: string) => boolean,
): PublicModelPermissions {
  const canWriteBasics = can("public_models:write");
  const canWriteTargets = can("model_targets:write");
  const missing: (typeof SAVE_PERMISSIONS)[number][] = [];
  if (!canWriteBasics) missing.push("public_models:write");
  if (!canWriteTargets) missing.push("model_targets:write");
  return { canWriteBasics, canWriteTargets, missing };
}

/** 从服务端行 hydrate 整页草稿；targets 顺序即服务端 priority 顺序。 */
export function formOf(model: PublicModel): PublicModelForm {
  return {
    name: model.name,
    routing_mode: asRoutingMode(model.routing_mode),
    note: model.note ?? "",
    enabled: model.enabled,
    members: memberDraftsOf(model),
  };
}

/**
 * 提交前规范化：名称/备注去首尾空格；成员按 priority 升序并把数字字段规整成
 * 服务端回读的字符串形态。保存成功后页面把 form 与 baseline 同时换成规范值，
 * 脏标记立即清零，也不会因为「输入 01 / 服务端回读 1」出现假脏。
 */
export function normalizeForm(form: PublicModelForm): PublicModelForm {
  return {
    name: form.name.trim(),
    routing_mode: form.routing_mode,
    note: form.note.trim(),
    enabled: form.enabled,
    members: [...form.members]
      .sort((left, right) => toInt(left.priority) - toInt(right.priority))
      .map((member) => ({
        upstream_model_id: member.upstream_model_id,
        priority: String(toInt(member.priority)),
        weight: member.weight.trim() === "" ? "" : String(toInt(member.weight)),
        when: member.when.trim(),
      })),
  };
}

/**
 * 单 PATCH 请求体：基本字段 + 策略 + 成员整批替换（ticket 12 契约）。
 *
 * enabled 只在真脏时携带（W11 票 85）：后端只要请求体里出现 enabled 就会把
 * disabled_by_upstream 清零，整页保存无条件带 enabled 会让「被上游连带关闭的
 * 自动注册公开模型」在任意一次只改备注的保存后永久恢复。新建（baseline 为空）
 * 仍显式带 enabled——新建没有「服务端既有状态」可保。
 */
export interface PublicModelPayload {
  name: string;
  routing_mode: RoutingMode;
  note: string;
  enabled?: boolean;
  targets?: ReturnType<typeof targetsPayload>;
}

/** 成员草稿相对基线是否真的改变；新建时非空 targets 才算改动。 */
export function targetsChanged(form: PublicModelForm, baseline?: PublicModelForm | null): boolean {
  const normalized = normalizeForm(form);
  if (baseline === null || baseline === undefined) return normalized.members.length > 0;
  return !sameMemberDrafts(normalizeForm(baseline).members, normalized.members);
}

export function patchPayloadOf(
  form: PublicModelForm,
  baseline?: PublicModelForm | null,
): PublicModelPayload {
  const normalized = normalizeForm(form);
  return {
    name: normalized.name,
    routing_mode: normalized.routing_mode,
    note: normalized.note,
    ...(baseline === null || baseline === undefined || normalized.enabled !== baseline.enabled
      ? { enabled: normalized.enabled }
      : {}),
    // F31：targets 缺省 = 成员不变。只有成员真脏（或新建带非空成员）才携带，
    // 否则只有 public_models:write 的角色改名称/备注也会被后端的成员权限检查拒绝。
    ...(targetsChanged(form, baseline) ? { targets: targetsPayload(normalized.members) } : {}),
  };
}

/** 点击保存前按真实改动判断的权限阻断；单权基础字段不被成员缺失权限连坐。 */
export function permissionSaveBlockers(
  permissions: PublicModelPermissions,
  dirtyFields: ReadonlySet<keyof PublicModelForm>,
): string[] {
  const blockers: string[] = [];
  if (!permissions.canWriteBasics) {
    blockers.push("缺少权限 public_models:write，无法保存");
  }
  if (!permissions.canWriteTargets && dirtyFields.has("members")) {
    blockers.push("缺少权限 model_targets:write，不能提交成员编排改动");
  }
  return blockers;
}

/** 页面校验：名称非空 + 成员规则；单权新建无 targets 时允许成员为空。 */
export function validateForm(
  form: PublicModelForm,
  options?: { allowEmptyMembers?: boolean },
): string[] {
  const errors: string[] = [];
  if (form.name.trim() === "") errors.push("名称不能为空");
  if (!(options?.allowEmptyMembers && form.members.length === 0)) {
    errors.push(...validateMembers(form.members, form.routing_mode));
  }
  return Array.from(new Set(errors));
}

/** 成员差异条数（W9：页头名称旁展示）：逐位比较草稿与 baseline，顺序变化按位计差异。 */
export function changedMemberCount(
  before: MemberDraft[] | null | undefined,
  after: MemberDraft[],
): number {
  const base = before ?? [];
  const max = Math.max(base.length, after.length);
  let changed = 0;
  for (let index = 0; index < max; index += 1) {
    const left = base[index];
    const right = after[index];
    if (!left || !right) {
      changed += 1;
      continue;
    }
    const same =
      left.upstream_model_id === right.upstream_model_id &&
      left.priority === right.priority &&
      left.weight === right.weight &&
      left.when === right.when;
    if (!same) changed += 1;
  }
  return changed;
}

/** 成员草稿列表的内容比较（useDirtyFields 的 equals.members）：顺序也算变化。 */
export function sameMemberDrafts(before: unknown, after: unknown): boolean {
  if (!Array.isArray(before) || !Array.isArray(after)) return false;
  if (before.length !== after.length) return false;
  return before.every((item: MemberDraft, index) => {
    const other = after[index] as MemberDraft;
    return (
      item.upstream_model_id === other.upstream_model_id &&
      item.priority === other.priority &&
      item.weight === other.weight &&
      item.when === other.when
    );
  });
}
