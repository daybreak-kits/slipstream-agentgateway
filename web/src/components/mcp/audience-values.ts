import { ApiError } from "@/lib/control-plane/errors";
import type { McpAudienceUpdateBody } from "@/lib/control-plane/operations/mcp";
import {
  McpAudienceMode,
  type McpAudienceOptionsOut,
  type McpAudienceRoleOptionOut,
  type McpAudienceUserOptionOut,
  type McpServiceDraftOut,
} from "@/generated/contract";
/** Known persisted/request audience modes, generated from the backend domain enum
 * (unknown persisted values still fail closed in the helpers below). */
export type McpAudienceModeValue = McpAudienceMode;

export interface McpAudienceDraftValue {
  mode: McpAudienceModeValue;
  roleKeys: string[];
  userIds: string[];
}

export const AUDIENCE_MODE_DEFAULT_TITLE = "默认开放：所有活跃登录账号";
export const AUDIENCE_MODE_DEFAULT_DESCRIPTION =
  "明确包含内置客户、分销商和管理员；所有活跃且当前拥有 mcp:use 的登录账号都能在消费侧目录中发现当前已开放且就绪的该服务，并进入实时使用授权判定；真实工具调用转发与执行器尚未交付。匿名账号永远不可用。";
export const AUDIENCE_MODE_RESTRICTED_TITLE = "受限：仅允许指定角色和用户";
export const AUDIENCE_MODE_RESTRICTED_DESCRIPTION =
  "按角色和按用户取并集：命中任一允许清单即可；仍须当前账号活跃且当前拥有 mcp:use。受限清单为空时无人获准，不会解释为全部开放。";

export const AUDIENCE_DEFAULT_DISPLAY = "所有活跃登录账号（含内置客户、分销商、管理员）";

export function isKnownAudienceMode(raw: string): raw is McpAudienceModeValue {
  return raw === McpAudienceMode.all_active_users || raw === McpAudienceMode.restricted;
}

/** Unknown persisted modes are displayed fail-closed as restricted rather than open. */
export function effectiveAudienceMode(raw: string): McpAudienceModeValue {
  return raw === McpAudienceMode.all_active_users
    ? McpAudienceMode.all_active_users
    : McpAudienceMode.restricted;
}

function canonicalKeys(values: readonly string[]): string[] {
  return Array.from(new Set(values)).sort();
}

export function audienceDraftFrom(
  draft: Pick<McpServiceDraftOut, "audience_mode" | "audience_roles" | "audience_users">,
): McpAudienceDraftValue {
  return {
    mode: effectiveAudienceMode(draft.audience_mode),
    roleKeys: canonicalKeys(draft.audience_roles),
    userIds: canonicalKeys(draft.audience_users),
  };
}

export function toggleAudienceKey(keys: readonly string[], key: string): string[] {
  const next = keys.includes(key) ? keys.filter((item) => item !== key) : [...keys, key];
  return canonicalKeys(next);
}

export function audienceDraftEquals(
  left: McpAudienceDraftValue,
  right: McpAudienceDraftValue,
): boolean {
  if (left.mode !== right.mode) return false;
  if (left.mode !== "restricted") return true;
  const leftRoles = canonicalKeys(left.roleKeys);
  const rightRoles = canonicalKeys(right.roleKeys);
  const leftUsers = canonicalKeys(left.userIds);
  const rightUsers = canonicalKeys(right.userIds);
  if (leftRoles.length !== rightRoles.length || leftUsers.length !== rightUsers.length) {
    return false;
  }
  return (
    leftRoles.every((value, index) => value === rightRoles[index]) &&
    leftUsers.every((value, index) => value === rightUsers[index])
  );
}

/** Explicit save payload: default mode always clears both restricted lists. */
export function buildAudiencePayload(
  value: McpAudienceDraftValue,
  version: number,
): McpAudienceUpdateBody {
  const restricted = value.mode === "restricted";
  return {
    version,
    mode: value.mode,
    role_keys: restricted ? canonicalKeys(value.roleKeys) : [],
    user_ids: restricted ? canonicalKeys(value.userIds) : [],
  };
}

function roleLabel(role: McpAudienceRoleOptionOut): string {
  if (role.name && role.name !== role.key) return role.name + "（" + role.key + "）";
  return role.key;
}

function userLabel(user: McpAudienceUserOptionOut): string {
  const name = user.name || user.username || user.id;
  const handle = user.username && user.username !== name ? "（" + user.username + "）" : "";
  return name + handle;
}

function limitedJoin(items: string[], limit = 8): string {
  if (items.length <= limit) return items.join("、");
  return items.slice(0, limit).join("、") + " 等 " + items.length + " 个";
}

export interface AudienceSummary {
  label: string;
  detail: string;
  tone: "info" | "success" | "warning" | "danger";
  emptyRestricted: boolean;
  invalidMode: boolean;
  roleCount: number;
  userCount: number;
}

/** Human summary of the persisted/actual audience, including clear empty-list wording. */
export function audienceSummary(
  draft: Pick<McpServiceDraftOut, "audience_mode" | "audience_roles" | "audience_users">,
  options?: McpAudienceOptionsOut | null,
): AudienceSummary {
  const raw = draft.audience_mode;
  const roleKeys = canonicalKeys(draft.audience_roles);
  const userIds = canonicalKeys(draft.audience_users);
  if (!isKnownAudienceMode(raw)) {
    return {
      label: "未知受众模式 · 已失败关闭（无人获准）",
      detail:
        "当前保存的受众模式不是受支持的取值；实时目录与授权都会拒绝所有人。请选择默认开放或受限清单并保存修复。",
      tone: "danger",
      emptyRestricted: false,
      invalidMode: true,
      roleCount: roleKeys.length,
      userCount: userIds.length,
    };
  }
  if (raw === "all_active_users") {
    return {
      label: "默认开放 · 所有活跃登录账号",
      detail: "当前实际受众：" + AUDIENCE_DEFAULT_DISPLAY + "；仍要求账号活跃且当前拥有 mcp:use。",
      tone: "success",
      emptyRestricted: false,
      invalidMode: false,
      roleCount: 0,
      userCount: 0,
    };
  }
  if (roleKeys.length === 0 && userIds.length === 0) {
    return {
      label: "受限 · 空清单（无人获准）",
      detail:
        "当前实际受众：受限允许清单为空，没有任何人因此获准（包括管理员在内的所有最终用户都会被拒绝），直到加入角色/用户或恢复默认。",
      tone: "warning",
      emptyRestricted: true,
      invalidMode: false,
      roleCount: 0,
      userCount: 0,
    };
  }
  const roleOptions = new Map((options?.roles ?? []).map((item) => [item.key, item]));
  const userOptions = new Map((options?.users ?? []).map((item) => [item.id, item]));
  const roleNames = roleKeys.map((key) => {
    const option = roleOptions.get(key);
    return option ? roleLabel(option) : key;
  });
  const userNames = userIds.map((id) => {
    const option = userOptions.get(id);
    return option ? userLabel(option) : id;
  });
  const parts: string[] = [];
  if (roleNames.length > 0) parts.push("角色：" + limitedJoin(roleNames));
  if (userNames.length > 0) parts.push("用户：" + limitedJoin(userNames));
  return {
    label: "受限 · 角色 " + roleKeys.length + " 个、用户 " + userIds.length + " 个（并集）",
    detail:
      "当前实际受众（并集）：" +
      parts.join("；") +
      "。仍要求账号当前活跃且拥有 mcp:use；账号停用、角色权限变化或移出清单在下一次请求立即生效。",
    tone: "info",
    emptyRestricted: false,
    invalidMode: false,
    roleCount: roleKeys.length,
    userCount: userIds.length,
  };
}

/** Live warnings for the allowlist currently being edited (from the options projection). */
export function audienceSelectionWarnings(
  value: McpAudienceDraftValue,
  options?: McpAudienceOptionsOut | null,
): string[] {
  if (value.mode !== "restricted") return [];
  const warnings: string[] = [];
  if (value.roleKeys.length === 0 && value.userIds.length === 0) {
    warnings.push("受限清单为空：保存后没有任何人获准（包括管理员），不会解释为全部开放。");
    return warnings;
  }
  const roleOptions = new Map((options?.roles ?? []).map((item) => [item.key, item]));
  for (const key of canonicalKeys(value.roleKeys)) {
    const role = roleOptions.get(key);
    if (!role) {
      if (options) warnings.push("角色 " + key + " 不在当前可选列表中，可能已被删除。");
      continue;
    }
    if (!role.has_use_permission) {
      warnings.push(
        "角色「" + roleLabel(role) + "」当前缺少 mcp:use：其成员即使列入清单也不会获准。",
      );
    }
  }
  const userOptions = new Map((options?.users ?? []).map((item) => [item.id, item]));
  for (const id of canonicalKeys(value.userIds)) {
    const user = userOptions.get(id);
    if (!user) {
      if (options) warnings.push("用户 " + id + " 不在当前可选列表中，可能已被删除。");
      continue;
    }
    if (user.status !== "active") {
      warnings.push("用户「" + userLabel(user) + "」当前不是活跃账号：列入清单也不会获准。");
    } else if (!user.has_use_permission) {
      warnings.push("用户「" + userLabel(user) + "」当前缺少 mcp:use：列入清单也不会获准。");
    }
  }
  return warnings;
}

/** Persisted server diagnostics for the saved audience (live from current authority). */
export function savedAudienceDiagnosticLines(
  draft: Pick<McpServiceDraftOut, "audience_diagnostics" | "audience_mode">,
): string[] {
  if (draft.audience_mode !== "restricted") return [];
  const lines: string[] = [];
  const diag = draft.audience_diagnostics;
  for (const key of diag.unknown_roles) lines.push("已保存角色 " + key + " 已不存在或已删除。");
  for (const key of diag.roles_without_use_permission) {
    lines.push("已保存角色 " + key + " 当前缺少 mcp:use：其成员不会获准。");
  }
  for (const id of diag.missing_users) lines.push("已保存用户 " + id + " 已不存在或已删除。");
  for (const id of diag.inactive_users) {
    lines.push("已保存用户 " + id + " 当前不是活跃账号：不会被授权。");
  }
  for (const id of diag.users_without_use_permission) {
    lines.push("已保存用户 " + id + " 当前缺少 mcp:use：不会被授权。");
  }
  return lines;
}

export interface AudienceSavedResult {
  version: number;
  label: string;
  text: string;
}

export function audienceSavedResult(
  saved: McpServiceDraftOut | null | undefined,
): AudienceSavedResult | null {
  if (!saved) return null;
  const summary = audienceSummary(saved);
  return {
    version: saved.version,
    label: summary.label,
    text:
      "已保存并立即生效：版本 v" +
      saved.version +
      "，当前实际受众为「" +
      summary.label +
      "」。下一次目录查询与实时授权按新受众判断；未重启运行时、未重新注入秘密。",
  };
}

export interface AudienceErrorInfo {
  title: string;
  message: string;
  lines: string[];
  /** 422 field_errors 的原始字段错误，供编辑器把文案关联到对应控件。 */
  fields: Partial<Record<string, string>>;
  latestVersion: number | null;
  conflict: boolean;
  forbidden: boolean;
  reloadSuggested: boolean;
}

const FIELD_LABELS: Record<string, string> = {
  mode: "受众模式",
  role_keys: "角色清单",
  user_ids: "用户清单",
  version: "版本",
  audience: "受众",
};

function errorFieldLabel(key: string): string {
  return FIELD_LABELS[key] ?? key;
}

export function audienceErrorInfo(error: unknown): AudienceErrorInfo {
  let message = "";
  let latestVersion: number | null = null;
  let reason = "";
  let conflict = false;
  let forbidden = false;
  let status = -1;
  const lines: string[] = [];
  const fields: Record<string, string> = {};
  if (error instanceof ApiError) {
    message = error.message;
    status = error.status;
    conflict = error.status === 409;
    forbidden = error.status === 403;
    lines.push(...error.errorLines());
    const fieldErrors = error.details.field_errors;
    if (fieldErrors && typeof fieldErrors === "object" && !Array.isArray(fieldErrors)) {
      for (const [key, value] of Object.entries(fieldErrors as Record<string, unknown>)) {
        if (typeof value === "string" && value !== "") {
          if (key === "mode" || key === "role_keys" || key === "user_ids") fields[key] = value;
          lines.push(errorFieldLabel(key) + "：" + value);
        }
      }
    }
    const rawLatest = error.details.latest_version;
    if (typeof rawLatest === "number" && Number.isFinite(rawLatest)) latestVersion = rawLatest;
    const rawReason = error.details.reason;
    if (typeof rawReason === "string") reason = rawReason;
  } else if (error instanceof Error) {
    message = error.message;
  } else {
    message = String(error);
  }
  let title = "受众保存失败";
  if (forbidden) {
    title = "没有权限修改受众";
  } else if (conflict && reason === "pending_delete") {
    title = "服务正在等待删除清理，不能恢复或修改受众";
  } else if (conflict) {
    title = "受众已被别人修改，这次没有生效";
  } else if (status === 422) {
    title = "受众输入未通过校验，这次没有保存";
  } else if (status === 404) {
    title = "服务不存在或已被删除";
  } else if (error instanceof ApiError && error.status === 0) {
    title = "网络异常，保存结果未知，请重新加载核对当前受众";
  }
  return {
    title,
    message: message || "请稍后重试，或加载最新受众后重新确认。",
    lines,
    fields,
    latestVersion,
    conflict,
    forbidden,
    reloadSuggested: true,
  };
}
