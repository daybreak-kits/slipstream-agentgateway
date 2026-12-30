import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FieldDescription, FieldGroup, FieldLegend, FieldSet } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { StatusBadge } from "@/components/ui/status-badge";
import { controlPlane } from "@/lib/control-plane";
import { isUncertainWriteError } from "@/lib/control-plane/errors";
import { useDirtyGuard } from "@/lib/use-dirty-guard";
import { SAVE_UNCERTAIN_TEXT, uncertainWriteTitle, useSaveFeedback } from "@/lib/save-feedback";
import type {
  McpAudienceOptions,
  McpAudienceRoleOption,
  McpAudienceUserOption,
  McpServiceDraft,
} from "@/lib/control-plane/operations/mcp";
import { toast } from "@/lib/notify";

import {
  AUDIENCE_MODE_DEFAULT_DESCRIPTION,
  AUDIENCE_MODE_DEFAULT_TITLE,
  AUDIENCE_MODE_RESTRICTED_DESCRIPTION,
  AUDIENCE_MODE_RESTRICTED_TITLE,
  audienceDraftEquals,
  audienceDraftFrom,
  audienceErrorInfo,
  audienceSavedResult,
  audienceSelectionWarnings,
  audienceSummary,
  buildAudiencePayload,
  savedAudienceDiagnosticLines,
  toggleAudienceKey,
  type AudienceSavedResult,
  type McpAudienceDraftValue,
  type McpAudienceModeValue,
} from "./audience-values";
import { MCP_AUDIENCE_OPTIONS_KEY, MCP_SERVICES_KEY } from "./query-keys";

export interface McpAudiencePanelViewProps {
  draft: McpServiceDraft;
  roles?: McpAudienceRoleOption[];
  users?: McpAudienceUserOption[];
  optionsPending?: boolean;
  optionsError?: unknown;
  value: McpAudienceDraftValue;
  saving?: boolean;
  error?: unknown;
  writeLocked?: boolean;
  verifying?: boolean;
  reloadError?: string | null;
  savedResult?: AudienceSavedResult | null;
  /** Connected editor passes its edit-start dirty flag; omitted in pure presentational tests. */
  dirtyOverride?: boolean;
  onModeChange?: (mode: McpAudienceModeValue) => void;
  onToggleRole?: (key: string) => void;
  onToggleUser?: (id: string) => void;
  onResetDefault?: () => void;
  onSave?: () => void;
  onReload?: () => void | Promise<void>;
  onReloadOptions?: () => void | Promise<void>;
}

function roleOptionLabel(role: McpAudienceRoleOption): string {
  return role.name && role.name !== role.key ? role.name + "（" + role.key + "）" : role.key;
}

function userOptionLabel(user: McpAudienceUserOption): string {
  const name = user.name || user.username || user.id;
  return user.username && user.username !== name ? name + "（" + user.username + "）" : name;
}

/**
 * Presentational audience panel: real primitives only, controlled draft value.
 * Nothing is submitted until the explicit save button; a failed save leaves the
 * controlled value untouched so the administrator's selection is preserved.
 */
export function McpAudiencePanelView({
  draft,
  roles = [],
  users = [],
  optionsPending = false,
  optionsError = null,
  value,
  saving = false,
  error = null,
  writeLocked,
  verifying = false,
  reloadError = null,
  savedResult = null,
  dirtyOverride,
  onModeChange,
  onToggleRole,
  onToggleUser,
  onResetDefault,
  onSave,
  onReload,
  onReloadOptions,
}: McpAudiencePanelViewProps) {
  const headingId = useId();
  const locked = draft.cleanup_state === "pending_delete";
  const savedDraftValue = audienceDraftFrom(draft);
  const dirty = dirtyOverride ?? !audienceDraftEquals(value, savedDraftValue);
  useDirtyGuard(dirty, "有尚未保存的 MCP 受众修改；离开会丢失。");
  const uncertain = isUncertainWriteError(error);
  const writeLockedEffective = writeLocked ?? uncertain;
  const disabled = locked || saving || writeLockedEffective;
  // Saved IDs may only be called missing after the options request succeeded.
  // While loading or after a failure without a trustworthy list they remain
  // unconfirmed, never "possibly deleted" guesses derived from an empty array.
  const optionsKnown = !optionsPending && !optionsError;
  const loadedOptions = optionsKnown ? { roles, users } : null;
  const savedSummary = audienceSummary(draft, loadedOptions);
  const savedDiagnostics = savedAudienceDiagnosticLines(draft);
  const selectionWarnings = audienceSelectionWarnings(value, loadedOptions);
  const knownRoleKeys = new Set(roles.map((role) => role.key));
  const knownUserIds = new Set(users.map((user) => user.id));
  const extraRoleKeys =
    value.mode === "restricted" ? value.roleKeys.filter((key) => !knownRoleKeys.has(key)) : [];
  const extraUserIds =
    value.mode === "restricted" ? value.userIds.filter((id) => !knownUserIds.has(id)) : [];
  const hasError = error !== null && error !== undefined;
  const errorInfo = hasError ? audienceErrorInfo(error) : null;
  const optionsErrorInfo = optionsError ? audienceErrorInfo(optionsError) : null;
  const optionsEmpty = roles.length === 0 && users.length === 0;
  const fieldErrors = errorInfo?.fields ?? {};
  const modeError = fieldErrors.mode;
  const roleError = fieldErrors.role_keys;
  const userError = fieldErrors.user_ids;
  const modeErrorId = `${headingId}-mode-error`;
  const roleErrorId = `${headingId}-roles-error`;
  const userErrorId = `${headingId}-users-error`;

  return (
    <section
      aria-labelledby={headingId}
      className="space-y-3 rounded-md border border-border bg-surface-muted p-3"
      data-mcp-audience-panel={draft.id}
      data-audience-mode={value.mode}
      data-saved-audience-mode={draft.audience_mode}
      data-audience-dirty={dirty ? "true" : "false"}
    >
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h4 id={headingId} className="text-sm font-semibold text-title">
            受众与开放范围
          </h4>
          <Badge tone={value.mode === "restricted" ? "warning" : "primary"}>
            {value.mode === "restricted" ? "受限允许清单" : "默认开放"}
          </Badge>
          {dirty ? <Badge tone="warning">有未保存修改</Badge> : <Badge>已与保存值一致</Badge>}
        </div>
        <p className="max-w-[40em] text-2xs text-faint">
          受众决定哪些最终用户能在消费侧目录中发现当前已开放且就绪的服务，以及实时使用授权是否获准；真实工具调用转发与执行器尚未交付。无论默认还是受限，都仍要求账号当前活跃且当前拥有
          mcp:use；停用、未就绪或来源失效时依旧不可用。修改受众是单个服务的版本化保存，只影响开放范围，不改变启用、来源、参数或秘密绑定，也不会重启运行时或重新注入秘密。
        </p>
      </div>

      <div
        className="space-y-2 rounded-md border border-border bg-surface p-3"
        data-audience-actual
      >
        <div className="flex flex-wrap items-center gap-2">
          <h5 className="text-xs font-semibold text-title">当前实际受众（已保存）</h5>
          <StatusBadge tone={savedSummary.tone}>{savedSummary.label}</StatusBadge>
          <Badge>服务版本 v{draft.version}</Badge>
        </div>
        <p className="max-w-[40em] text-xs text-body" data-audience-summary>
          {savedSummary.detail}
        </p>
        {savedSummary.emptyRestricted ? (
          <Alert variant="warning" data-audience-empty-saved="">
            <AlertTitle>受限清单为空：当前没有人获准</AlertTitle>
            <AlertDescription>
              受限清单不会解释为全部开放；包括管理员在内的所有最终用户都会在目录和实时授权中被拒绝，直到加入角色或用户，或恢复默认开放。
            </AlertDescription>
          </Alert>
        ) : null}
        {savedSummary.invalidMode ? (
          <Alert variant="danger" data-audience-invalid-mode="">
            <AlertTitle>未知受众模式：已失败关闭</AlertTitle>
            <AlertDescription>{savedSummary.detail}</AlertDescription>
          </Alert>
        ) : null}
        {savedDiagnostics.length > 0 ? (
          <Alert variant="warning" data-audience-saved-diagnostics="">
            <AlertTitle>已保存清单中的对象当前不会获准</AlertTitle>
            <AlertDescription>
              <ul className="list-disc space-y-0.5 pl-4 text-xs">
                {savedDiagnostics.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}
      </div>

      {locked ? (
        <Alert variant="warning" data-audience-locked="">
          <AlertTitle>服务正在等待删除清理，不能修改受众</AlertTitle>
          <AlertDescription>待删除状态不可恢复或编辑受众；请先完成删除清理。</AlertDescription>
        </Alert>
      ) : null}

      {savedResult ? (
        <Alert variant="success" data-audience-saved-result="">
          <AlertTitle>受众已保存</AlertTitle>
          <AlertDescription>
            <p className="break-words">{savedResult.text}</p>
          </AlertDescription>
        </Alert>
      ) : null}

      {uncertain ? (
        <Alert variant="warning" data-audience-error="" data-audience-uncertain="">
          <AlertTitle>{uncertainWriteTitle(error)}</AlertTitle>
          <AlertDescription className="space-y-2">
            <p className="break-words">{SAVE_UNCERTAIN_TEXT}</p>
            <p>
              已锁定再次保存及切换受众模式、角色、用户或恢复默认等相互冲突操作；核对完成前不会自动重试。当前未保存的受众选择仍保留在下方，请先刷新核对取得最新已保存状态。
            </p>
            {reloadError ? (
              <p className="text-2xs">
                核对失败：{reloadError}。当前选择仍保留，操作保持锁定，请再次重试。
              </p>
            ) : null}
            {onReload ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={verifying}
                loadingLabel="核对中…"
                onClick={() => void onReload()}
                data-audience-reload=""
              >
                刷新核对
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : errorInfo ? (
        <Alert variant="danger" data-audience-error="">
          <AlertTitle>{errorInfo.title}</AlertTitle>
          <AlertDescription className="space-y-2">
            <p className="break-words">{errorInfo.message}</p>
            {errorInfo.lines.length > 0 ? (
              <ul className="list-disc space-y-0.5 pl-4 text-xs">
                {errorInfo.lines.map((line, index) => (
                  <li key={index} className="break-words">
                    {line}
                  </li>
                ))}
              </ul>
            ) : null}
            {errorInfo.conflict ? (
              <p className="text-2xs">
                {errorInfo.latestVersion !== null
                  ? "服务已被更新到 v" + errorInfo.latestVersion + "；"
                  : ""}
                你尚未提交的输入仍保留在下方，不会被自动覆盖。请加载最新受众后重新确认再保存。
              </p>
            ) : null}
            {reloadError ? (
              <p className="text-2xs">加载最新内容失败：{reloadError}。当前选择仍保留，可重试。</p>
            ) : null}
            {onReload ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={verifying}
                loadingLabel="核对中…"
                disabled={saving}
                onClick={() => void onReload()}
                data-audience-reload=""
              >
                {errorInfo.conflict ? "加载最新受众" : "重新加载最新受众"}
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {!errorInfo && reloadError ? (
        <Alert variant="warning" data-audience-reload-error="">
          <AlertTitle>加载最新受众失败</AlertTitle>
          <AlertDescription className="space-y-2">
            <p className="break-words">{reloadError}；当前未保存的受众选择仍保留。</p>
            {onReload ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={verifying}
                loadingLabel="核对中…"
                onClick={() => void onReload()}
              >
                重试加载最新受众
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {writeLockedEffective && !uncertain ? (
        <Alert variant="warning" data-audience-write-locked="">
          <AlertTitle>保存结果待核对，受众编辑已锁定</AlertTitle>
          <AlertDescription>
            上一次保存的结果仍待核对；请先刷新核对取得最新已保存状态。当前未保存的受众选择仍保留。
          </AlertDescription>
        </Alert>
      ) : null}

      {optionsErrorInfo ? (
        <Alert variant="warning" data-audience-options-error="">
          <AlertTitle>暂不能加载可选角色和用户</AlertTitle>
          <AlertDescription className="space-y-2">
            <p className="break-words">{optionsErrorInfo.message}</p>
            <p className="text-2xs">已选清单仍会保留并显示在下方的清单中，可重试加载。</p>
            {onReloadOptions ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={saving}
                onClick={() => void onReloadOptions()}
              >
                重试加载可选角色和用户
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!disabled && dirty) onSave?.();
        }}
      >
        <FieldSet>
          <FieldLegend variant="label">服务受众模式</FieldLegend>
          <RadioGroup
            value={value.mode}
            onValueChange={(next) => {
              if (next === "all_active_users" || next === "restricted") onModeChange?.(next);
            }}
            aria-label="服务受众模式"
            aria-invalid={modeError ? true : undefined}
            aria-describedby={modeError ? modeErrorId : undefined}
            disabled={disabled}
            className="grid gap-2"
          >
            <label className="flex items-start gap-2 rounded-md border border-border bg-surface p-2.5 text-2sm">
              <RadioGroupItem
                value="all_active_users"
                className="mt-0.5 shrink-0"
                disabled={disabled}
                data-audience-option="all_active_users"
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="block font-medium text-body">{AUDIENCE_MODE_DEFAULT_TITLE}</span>
                <span className="block text-2xs leading-4 text-faint">
                  {AUDIENCE_MODE_DEFAULT_DESCRIPTION}
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 rounded-md border border-border bg-surface p-2.5 text-2sm">
              <RadioGroupItem
                value="restricted"
                className="mt-0.5 shrink-0"
                disabled={disabled}
                data-audience-option="restricted"
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="block font-medium text-body">
                  {AUDIENCE_MODE_RESTRICTED_TITLE}
                </span>
                <span className="block text-2xs leading-4 text-faint">
                  {AUDIENCE_MODE_RESTRICTED_DESCRIPTION}
                </span>
              </span>
            </label>
          </RadioGroup>
          {modeError ? (
            <p id={modeErrorId} className="text-2xs leading-relaxed text-danger-text">
              受众模式：{modeError}
            </p>
          ) : null}
        </FieldSet>

        {value.mode === "restricted" ? (
          <div className="space-y-3" data-audience-restricted-editor="">
            {value.roleKeys.length === 0 && value.userIds.length === 0 ? (
              <Alert variant="warning" data-audience-empty-warning="">
                <AlertTitle>受限清单为空：保存后无人获准</AlertTitle>
                <AlertDescription>
                  空清单不会解释为全部开放；包括管理员在内的所有最终用户都会被拒绝。请至少选择一个角色或用户，或切换回默认开放。
                </AlertDescription>
              </Alert>
            ) : null}

            {optionsPending && optionsEmpty ? (
              <p className="max-w-[40em] text-2xs text-faint" data-audience-options-loading="">
                正在加载可选角色和用户…
              </p>
            ) : null}

            <FieldGroup>
              <FieldSet>
                <FieldLegend variant="label">按角色允许</FieldLegend>
                <FieldDescription className="max-w-[40em] text-2xs text-faint">
                  命中任一允许角色（且账号活跃、当前拥有 mcp:use）即可使用。
                </FieldDescription>
                <div
                  className="grid gap-2 rounded-md border border-border bg-surface p-2 sm:grid-cols-2"
                  data-audience-role-list=""
                >
                  {roles.map((role) => {
                    const checked = value.roleKeys.includes(role.key);
                    return (
                      <label
                        key={role.key}
                        className="flex items-start gap-2 rounded-sm p-1.5 text-2sm hover:bg-surface-muted"
                      >
                        <Checkbox
                          className="mt-0.5"
                          checked={checked}
                          disabled={disabled}
                          onCheckedChange={() => onToggleRole?.(role.key)}
                          data-audience-role={role.key}
                          aria-invalid={roleError ? true : undefined}
                          aria-describedby={roleError ? roleErrorId : undefined}
                        />
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <span className="block break-words text-body">
                            {roleOptionLabel(role)}
                          </span>
                          <span className="flex flex-wrap items-center gap-1">
                            <Badge>{role.builtin ? "内置角色" : "自定义角色"}</Badge>
                            {!role.has_use_permission ? (
                              <Badge tone="warning">缺少 mcp:use（不会获准）</Badge>
                            ) : null}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                  {extraRoleKeys.map((key) => (
                    <label key={key} className="flex items-start gap-2 rounded-sm p-1.5 text-2sm">
                      <Checkbox
                        className="mt-0.5"
                        checked
                        disabled={disabled}
                        onCheckedChange={() => onToggleRole?.(key)}
                        data-audience-role={key}
                        aria-invalid={roleError ? true : undefined}
                        aria-describedby={roleError ? roleErrorId : undefined}
                      />
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="break-all font-mono text-xs text-body">{key}</span>
                        <Badge tone="warning">
                          {optionsKnown
                            ? "未在当前可选列表中找到（可能已删除）"
                            : "暂不可核对（可选列表未加载）"}
                        </Badge>
                      </span>
                    </label>
                  ))}
                  {optionsKnown && roles.length === 0 && extraRoleKeys.length === 0 ? (
                    <p className="text-xs text-faint">当前没有可选角色。</p>
                  ) : null}
                </div>
                {roleError ? (
                  <p id={roleErrorId} className="text-2xs leading-relaxed text-danger-text">
                    角色清单：{roleError}
                  </p>
                ) : null}
              </FieldSet>
            </FieldGroup>

            <FieldGroup>
              <FieldSet>
                <FieldLegend variant="label">按用户允许</FieldLegend>
                <FieldDescription className="max-w-[40em] text-2xs text-faint">
                  直接按账号允许；与角色清单取并集，不受其角色是否在允许清单影响（仍须活跃且拥有
                  mcp:use）。
                </FieldDescription>
                <div
                  className="grid max-h-72 gap-2 overflow-y-auto rounded-md border border-border bg-surface p-2 sm:grid-cols-2"
                  data-audience-user-list=""
                >
                  {users.map((user) => {
                    const checked = value.userIds.includes(user.id);
                    return (
                      <label
                        key={user.id}
                        className="flex items-start gap-2 rounded-sm p-1.5 text-2sm hover:bg-surface-muted"
                      >
                        <Checkbox
                          className="mt-0.5"
                          checked={checked}
                          disabled={disabled}
                          onCheckedChange={() => onToggleUser?.(user.id)}
                          data-audience-user={user.id}
                          aria-invalid={userError ? true : undefined}
                          aria-describedby={userError ? userErrorId : undefined}
                        />
                        <span className="flex min-w-0 flex-col gap-0.5">
                          <span className="block break-words text-body">
                            {userOptionLabel(user)}
                          </span>
                          <span className="flex flex-wrap items-center gap-1">
                            <Badge>角色 {user.role}</Badge>
                            {user.status !== "active" ? (
                              <Badge tone="warning">账号不是活跃状态（不会获准）</Badge>
                            ) : null}
                            {!user.has_use_permission ? (
                              <Badge tone="warning">缺少 mcp:use（不会获准）</Badge>
                            ) : null}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                  {extraUserIds.map((id) => (
                    <label key={id} className="flex items-start gap-2 rounded-sm p-1.5 text-2sm">
                      <Checkbox
                        className="mt-0.5"
                        checked
                        disabled={disabled}
                        onCheckedChange={() => onToggleUser?.(id)}
                        data-audience-user={id}
                        aria-invalid={userError ? true : undefined}
                        aria-describedby={userError ? userErrorId : undefined}
                      />
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="break-all font-mono text-xs text-body">{id}</span>
                        <Badge tone="warning">
                          {optionsKnown
                            ? "未在当前可选列表中找到（可能已删除）"
                            : "暂不可核对（可选列表未加载）"}
                        </Badge>
                      </span>
                    </label>
                  ))}
                  {optionsKnown && users.length === 0 && extraUserIds.length === 0 ? (
                    <p className="text-xs text-faint">当前没有可选用户。</p>
                  ) : null}
                </div>
                {userError ? (
                  <p id={userErrorId} className="text-2xs leading-relaxed text-danger-text">
                    用户清单：{userError}
                  </p>
                ) : null}
              </FieldSet>
            </FieldGroup>

            {selectionWarnings.length > 0 ? (
              <Alert variant="warning" data-audience-selection-warnings="">
                <AlertTitle>当前选择的清单需要留意</AlertTitle>
                <AlertDescription>
                  <ul className="list-disc space-y-0.5 pl-4 text-xs">
                    {selectionWarnings.map((line, index) => (
                      <li key={index} className="break-words">
                        {line}
                      </li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            ) : null}
          </div>
        ) : (
          <p className="max-w-[40em] text-xs text-body" data-audience-default-explainer="">
            保存为默认开放会清除该服务的受限角色/用户清单。默认受众明确包含内置客户、分销商和管理员等所有活跃登录账号（仍须当前拥有
            mcp:use）；匿名账号永远不可用。
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="sm"
            loading={saving}
            loadingLabel="保存受众中…"
            disabled={disabled || !dirty}
            data-audience-save=""
          >
            保存受众
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={
              disabled ||
              (value.mode === "all_active_users" &&
                value.roleKeys.length === 0 &&
                value.userIds.length === 0)
            }
            onClick={() => onResetDefault?.()}
            data-audience-reset-default=""
          >
            恢复默认（清空受限清单）
          </Button>
          {onReload ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={verifying}
              loadingLabel="加载中…"
              disabled={locked || saving || verifying}
              onClick={() => void onReload()}
              data-audience-refresh=""
            >
              加载最新
            </Button>
          ) : null}
          <span className="text-2xs text-faint" data-audience-dirty-hint="">
            {dirty
              ? "有未保存的修改：点击“保存受众”才会提交；保存后下一次目录查询与实时授权立即按新受众判断。"
              : "没有未保存的受众修改。"}
          </span>
        </div>
        <p className="max-w-[40em] text-2xs text-faint">
          “恢复默认”只把表单切换为默认开放并清空受限清单草稿，仍需点击“保存受众”才提交。保存受众不会改变服务的启用、来源、参数或秘密绑定，也不会重启运行时。
        </p>
      </form>
    </section>
  );
}

export interface McpAudiencePanelProps {
  draft: McpServiceDraft;
  options?: McpAudienceOptions | null;
  optionsPending?: boolean;
  optionsError?: unknown;
  onReloadOptions?: () => void | Promise<void>;
}

interface AudienceEditBaseline {
  version: number;
  value: McpAudienceDraftValue;
}

function audienceBaselineFrom(draft: McpServiceDraft): AudienceEditBaseline {
  return { version: draft.version, value: audienceDraftFrom(draft) };
}

interface AudienceSaveInput {
  serviceId: string;
  version: number;
  value: McpAudienceDraftValue;
}

function updateCachedService(
  queryClient: ReturnType<typeof useQueryClient>,
  saved: McpServiceDraft,
) {
  queryClient.setQueryData<{ items: McpServiceDraft[]; total: number }>(
    MCP_SERVICES_KEY,
    (previous) =>
      previous
        ? {
            ...previous,
            items: previous.items.map((item) => (item.id === saved.id ? saved : item)),
          }
        : previous,
  );
}

/** Connected audience editor used on the admin MCP services page (mcp:manage only). */
export function McpAudiencePanel({
  draft,
  options = null,
  optionsPending = false,
  optionsError = null,
  onReloadOptions,
}: McpAudiencePanelProps) {
  const queryClient = useQueryClient();
  const [baseline, setBaseline] = useState<AudienceEditBaseline>(() => audienceBaselineFrom(draft));
  const [value, setValue] = useState<McpAudienceDraftValue>(() => audienceDraftFrom(draft));
  const [savedResult, setSavedResult] = useState<AudienceSavedResult | null>(null);
  const [confirmReload, setConfirmReload] = useState(false);
  const pendingReloadRef = useRef<{
    resolve: () => void;
    reject: (reason?: unknown) => void;
    /** 发起核对前已有的写结果锁；verify 自身的 verifying 锁不算。 */
    lockedBeforeVerify: boolean;
  } | null>(null);
  const writeLockRef = useRef(false);
  const latestBaseline = audienceBaselineFrom(draft);
  const localDirty = !audienceDraftEquals(value, baseline.value);
  const activeBaseline = localDirty ? baseline : latestBaseline;
  const activeValue = localDirty ? value : latestBaseline.value;

  const mutation = useMutation<McpServiceDraft, Error, AudienceSaveInput>({
    mutationFn: ({ serviceId, version, value: next }) =>
      controlPlane.mcp.updateAudience(serviceId, buildAudiencePayload(next, version)),
    onSuccess: (saved) => {
      const savedBaseline = audienceBaselineFrom(saved);
      setBaseline(savedBaseline);
      setValue(savedBaseline.value);
      setSavedResult(audienceSavedResult(saved));
      updateCachedService(queryClient, saved);
      toast.success("受众已保存并立即生效");
      void queryClient.invalidateQueries({ queryKey: MCP_SERVICES_KEY });
      void queryClient.invalidateQueries({ queryKey: MCP_AUDIENCE_OPTIONS_KEY });
    },
    onError: () => {
      // Keep the administrator's unsaved selection exactly as typed for retry or
      // for comparing after loading the latest saved audience.
      setSavedResult(null);
    },
  });
  const feedback = useSaveFeedback(mutation, { idleButtonLabel: "保存受众" });

  async function loadLatestFromServer(): Promise<void> {
    const latest = await controlPlane.mcp.getDraft(draft.id);
    updateCachedService(queryClient, latest);
    const latestEditBaseline = audienceBaselineFrom(latest);
    setBaseline(latestEditBaseline);
    setValue(latestEditBaseline.value);
    setSavedResult(null);
    toast.info("已加载最新受众（版本 v" + latest.version + "）");
    void queryClient.invalidateQueries({ queryKey: MCP_SERVICES_KEY });
    void queryClient.invalidateQueries({ queryKey: MCP_AUDIENCE_OPTIONS_KEY });
  }

  function guardedReload(): Promise<void> {
    if (!localDirty) return loadLatestFromServer();
    return new Promise<void>((resolve, reject) => {
      pendingReloadRef.current = { resolve, reject, lockedBeforeVerify: feedback.locked };
      setConfirmReload(true);
    });
  }

  function cancelPendingReload() {
    setConfirmReload(false);
    const pending = pendingReloadRef.current;
    pendingReloadRef.current = null;
    if (pending?.lockedBeforeVerify) {
      // 不确定写仍未核对：取消不能解锁/清除原错误，保留待核对状态。
      pending?.reject(new Error("已取消核对；保存结果仍待核对，当前输入保留，锁定未解除。"));
      return;
    }
    // 普通脏草稿取消「加载最新」是明确的用户取消，不是读取失败；让 verify 正常收尾，不写错误态。
    pending?.resolve();
  }

  async function confirmPendingReload() {
    const pending = pendingReloadRef.current;
    pendingReloadRef.current = null;
    setConfirmReload(false);
    if (!pending) return;
    try {
      await loadLatestFromServer();
      pending.resolve();
    } catch (reloadError) {
      pending.reject(reloadError);
    }
  }

  function handleReload() {
    if (mutation.isPending || feedback.verifying || writeLockRef.current) return;
    void feedback.verify(guardedReload);
  }

  function beginEdit(update: (current: McpAudienceDraftValue) => McpAudienceDraftValue) {
    // Untouched editors follow the latest polled baseline. The first local edit
    // freezes the server version and comparison value until save/reload settles.
    const base = localDirty ? baseline : latestBaseline;
    const current = localDirty ? value : base.value;
    setBaseline(base);
    setValue(update(current));
  }

  function handleSave() {
    if (mutation.isPending || feedback.locked || feedback.verifying || writeLockRef.current) return;
    if (!localDirty) return;
    writeLockRef.current = true;
    setSavedResult(null);
    try {
      mutation.mutate(
        { serviceId: draft.id, version: activeBaseline.version, value: activeValue },
        {
          onSettled: () => {
            writeLockRef.current = false;
          },
        },
      );
    } catch (error) {
      writeLockRef.current = false;
      throw error;
    }
  }

  return (
    <>
      <McpAudiencePanelView
        draft={draft}
        roles={options?.roles ?? []}
        users={options?.users ?? []}
        optionsPending={optionsPending}
        optionsError={optionsError}
        value={activeValue}
        dirtyOverride={localDirty}
        saving={mutation.isPending}
        error={feedback.error}
        writeLocked={feedback.locked}
        verifying={feedback.verifying}
        reloadError={feedback.reloadError}
        savedResult={savedResult}
        onModeChange={(mode) => {
          beginEdit((previous) => ({ ...previous, mode }));
        }}
        onToggleRole={(key) => {
          beginEdit((previous) => ({
            ...previous,
            roleKeys: toggleAudienceKey(previous.roleKeys, key),
          }));
        }}
        onToggleUser={(id) => {
          beginEdit((previous) => ({
            ...previous,
            userIds: toggleAudienceKey(previous.userIds, id),
          }));
        }}
        onResetDefault={() => {
          beginEdit(() => ({ mode: "all_active_users", roleKeys: [], userIds: [] }));
        }}
        onSave={handleSave}
        onReload={handleReload}
        onReloadOptions={onReloadOptions}
      />
      <ConfirmDialog
        open={confirmReload}
        onOpenChange={(open) => {
          if (!open) cancelPendingReload();
        }}
        title="放弃未保存的受众修改并加载最新？"
        description="加载最新会覆盖下方尚未保存的受众选择；若上一次保存结果不确定，只有重新加载成功并取得服务器最新状态后才会解除锁定。"
        confirmLabel="放弃修改并加载最新"
        destructive
        onConfirm={confirmPendingReload}
      />
    </>
  );
}
