import type { SemanticTone } from "@/lib/semantic-tone";

import { ApiError } from "@/lib/control-plane/errors";
import type {
  McpApprovedSource,
  McpRuntimeState,
  McpServiceDraft,
  McpServiceObservation,
} from "@/lib/control-plane/operations/mcp";

export type McpEffectiveState = McpServiceDraft["effective_state"];
export type LifecycleActionKind = "enable" | "disable" | "cleanup" | "delete";

export interface EffectiveStateMeta {
  label: string;
  tone: SemanticTone;
  summary: string;
}

/** Effective states derive from persisted intent + fresh runtime/source observations. */
export const EFFECTIVE_STATE_META: Record<McpEffectiveState, EffectiveStateMeta> = {
  disabled: {
    label: "已停用",
    tone: "neutral",
    summary: "期望状态为停用；不会进入未来消费目录，可满足条件后显式启用。",
  },
  disabled_pending_cleanup: {
    label: "已停用，待清理",
    tone: "warning",
    summary: "停用已立即生效并拒绝后续启用；运行时尚未确认目标实例回收，请重试清理。",
  },
  pending_delete: {
    label: "已停用，待清理（待确认删除）",
    tone: "warning",
    summary: "服务已停用且秘密绑定已撤销；只有运行时确认没有活动实例后才会从管理目录移除。",
  },
  enabled_ready: {
    label: "已启用 · 就绪",
    tone: "success",
    summary: "来源仍获批、模板参数与绑定齐全，且运行时对当前版本报告新鲜就绪。",
  },
  enabled_not_ready: {
    label: "已启用 · 未就绪",
    tone: "warning",
    summary: "期望启用但运行时没有可用的当前版本就绪报告；不会被当作可调用服务。",
  },
  enabled_updating: {
    label: "已启用 · 正在更新",
    tone: "warning",
    summary: "运行时仍在准备或更新目标实例；就绪前不可用，工具与指纹不展示。",
  },
  enabled_stale: {
    label: "已启用 · 观察已过期",
    tone: "warning",
    summary: "运行时就绪报告已超出新鲜度窗口；不显示为就绪，工具与指纹不展示。",
  },
  enabled_unavailable: {
    label: "已启用 · 暂不可用",
    tone: "warning",
    summary: "运行时离线、报告失败或无效；不能视为就绪或可调用。",
  },
  enabled_source_invalid: {
    label: "已启用 · 来源失效",
    tone: "danger",
    summary: "来源版本已撤销、未批准或当前不可用；即使旧实例曾报告就绪也不再视为可用。",
  },
};

export const OBSERVATION_PHASE_LABELS: Record<McpServiceObservation["phase"], string> = {
  not_provisioned: "尚未准备实例",
  provisioning: "准备中",
  updating: "更新中",
  ready: "就绪",
  failed: "准备失败",
  offline: "离线",
  unavailable: "不可用",
  invalid: "报告无效（已拒绝）",
};

export interface LifecycleCapabilityBlock {
  canEnable: boolean;
  enableDisabledReason: string;
  canEdit: boolean;
  editDisabledReason: string;
  canBindSecrets: boolean;
  secretsDisabledReason: string;
  canDelete: boolean;
  deleteDisabledReason: string;
  pendingRetry: "cleanup" | "delete" | null;
}

/** Advisory UI gating only; every lifecycle route re-checks all conditions server-side. */
export function lifecycleCapabilityBlock(
  draft: McpServiceDraft,
  source: McpApprovedSource | null,
  runtime: McpRuntimeState | null,
): LifecycleCapabilityBlock {
  const enabled = draft.desired_state === "enabled";
  const pendingDelete = draft.cleanup_state === "pending_delete";
  const pendingRecycle = draft.cleanup_state === "pending_recycle";
  const pendingRetry: "cleanup" | "delete" | null = pendingDelete
    ? "delete"
    : pendingRecycle
      ? "cleanup"
      : null;

  const canEdit = !enabled && !pendingDelete;
  const editDisabledReason = enabled
    ? "服务已启用，请先停用并等待运行时确认清理后再编辑草稿。"
    : pendingDelete
      ? "服务正在等待删除清理，不能编辑草稿。"
      : "";
  const canBindSecrets = !enabled && !pendingDelete;
  const secretsDisabledReason = enabled
    ? "服务已启用，请先停用并等待运行时确认清理后再修改秘密绑定。"
    : pendingDelete
      ? "服务正在等待删除清理，不能再修改秘密绑定。"
      : "";
  const canDelete = !enabled;
  const deleteDisabledReason = enabled
    ? "服务已启用，请先停用并确认清理后再删除。"
    : "";

  const boundKeys = new Set(draft.secret_bindings.map((binding) => binding.slot_key));
  const missingRequired = (source?.secret_slots ?? []).filter(
    (slot) => slot.required && !boundKeys.has(slot.key),
  );
  let enableDisabledReason = "";
  if (pendingDelete) {
    enableDisabledReason = "服务正在等待删除清理，不能启用。";
  } else if (pendingRecycle) {
    enableDisabledReason = "已停用，待清理：请先重试清理并等待运行时确认零活动实例。";
  } else if (enabled) {
    enableDisabledReason = "服务已启用；如需重新准备，请先停用并确认清理。";
  } else if (!runtime || !runtime.capability_enabled) {
    enableDisabledReason = runtime?.reason || "受控运行时未启用，不能启用服务。";
  } else if (!runtime.available) {
    enableDisabledReason = runtime.reason || "受控运行时暂不可用，不能启用服务。";
  } else if (draft.source_state === "unapproved") {
    enableDisabledReason =
      draft.source_state_reason || "当前来源版本已不在批准目录中；请重新选择来源版本。";
  } else if (draft.source_state === "unavailable") {
    enableDisabledReason = draft.source_state_reason || "来源当前不可用，不能启用服务。";
  } else if (missingRequired.length > 0) {
    enableDisabledReason =
      "缺少必需秘密绑定：" +
      missingRequired.map((slot) => slot.label || slot.key).join("、") +
      "；请先设置绑定后再启用。";
  }
  return {
    canEnable: enableDisabledReason === "",
    enableDisabledReason,
    canEdit,
    editDisabledReason,
    canBindSecrets,
    secretsDisabledReason,
    canDelete,
    deleteDisabledReason,
    pendingRetry,
  };
}

export interface LifecycleConfirmCopy {
  title: string;
  description: string;
  confirmLabel: string;
  destructive: boolean;
}

/** Explicit confirmation copy for every lifecycle action (destructive ones are danger-styled). */
export function lifecycleConfirmCopy(
  action: Exclude<LifecycleActionKind, "cleanup">,
  name: string,
  version: number,
): LifecycleConfirmCopy {
  if (action === "enable") {
    return {
      title: "启用「" + name + "」？",
      description:
        "将按当前草稿版本 v" +
        version +
        "为目标服务创建或更新隔离实例，只向该实例交付本服务声明的秘密绑定，并等待运行时报告就绪。未就绪时不会启用。",
      confirmLabel: "启用",
      destructive: false,
    };
  }
  if (action === "disable") {
    return {
      title: "停用「" + name + "」？",
      description:
        "停用立即生效，后续启用与消费路径都会被拒绝。运行时将回收目标实例；若回收未被确认，服务会显示“已停用，待清理”且不能重新启用，直到清理确认完成。",
      confirmLabel: "停用",
      destructive: true,
    };
  }
  return {
    title: "删除「" + name + "」？",
    description:
      "仅已停用服务可删除：立即撤销该服务全部秘密绑定并请求运行时回收实例。只有运行时确认没有活动实例后才会从管理目录移除；清理未完成时保留为“已停用，待清理”，不会声称已删除。",
    confirmLabel: "删除",
    destructive: true,
  };
}

export interface LifecycleErrorInfo {
  title: string;
  message: string;
  reason: string;
  cleanupState: string;
  latestVersion: number | null;
  reloadSuggested: boolean;
}

const ERROR_TITLES: Record<string, string> = {
  runtime_unconfigured: "受控运行时未启用",
  runtime_unavailable: "受控运行时暂不可用",
  runtime_not_ready: "服务未就绪，未启用",
  runtime_prepare_failed: "服务未就绪，未启用",
  runtime_report_invalid: "运行时报告不合规，未启用",
  runtime_unsupported: "受控运行时不支持实例准备",
  source_revoked_during_prepare: "来源已失效，未启用",
  source_unapproved: "来源版本未获批准，未启用",
  source_unavailable: "来源当前不可用，未启用",
  params_incomplete: "启用条件未满足",
  secrets_missing: "缺少必需秘密绑定",
  crypto_failed: "秘密绑定无法解密",
  secret_resolution_failed: "秘密绑定无法解析",
  cleanup_pending: "尚待清理，不能启用",
  runtime_cleanup_unconfirmed: "清理尚未确认",
  runtime_cleanup_error: "清理请求失败",
  cleanup_incomplete: "清理尚未确认",
  service_pending_delete: "删除清理尚未完成",
  must_disable_first: "请先停用服务",
  service_enabled: "服务已启用，需先停用",
  pending_delete: "服务等待删除清理",
  already_enabled_not_ready: "服务已启用但未就绪",
  version_conflict: "服务状态已变化，这次没有生效",
};

export function lifecycleErrorInfo(error: unknown): LifecycleErrorInfo {
  let reason = "";
  let cleanupState = "";
  let latestVersion: number | null = null;
  let message = "";
  if (error instanceof ApiError) {
    message = error.message;
    const rawReason = error.details.reason;
    if (typeof rawReason === "string") reason = rawReason;
    const rawCleanup = error.details.cleanup_state;
    if (typeof rawCleanup === "string") cleanupState = rawCleanup;
    const rawLatest = error.details.latest_version;
    if (typeof rawLatest === "number" && Number.isFinite(rawLatest)) latestVersion = rawLatest;
  } else if (error instanceof Error) {
    message = error.message;
  } else {
    message = String(error);
  }
  const title = ERROR_TITLES[reason] ?? "生命周期操作失败";
  return {
    title,
    message: message || "请稍后重试，或重新加载最新服务状态。",
    reason,
    cleanupState,
    latestVersion,
    reloadSuggested: true,
  };
}
