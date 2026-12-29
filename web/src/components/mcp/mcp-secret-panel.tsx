import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { PasswordInput } from "@/components/ui/password-input";
import { StatusBadge } from "@/components/ui/status-badge";
import { controlPlane } from "@/lib/control-plane";
import type {
  McpApprovedSource,
  McpSecretBindingChange,
  McpServiceDraft,
} from "@/lib/control-plane/operations/mcp";
import { fmtMs } from "@/lib/format";
import { toast } from "@/lib/notify";

import { lifecycleCapabilityBlock } from "./lifecycle-values";
import { MCP_SERVICES_KEY } from "./query-keys";
import {
  buildReplaceChange,
  buildRevokeChange,
  buildSetChange,
  isBlankSecretInput,
  secretFieldErrors,
  secretInputId,
  secretPanelErrorMessage,
  secretPanelErrorTitle,
  secretSlotError,
  secretSlotViews,
  secretUnhandledErrorLines,
  singleChangeBody,
  type McpSecretSlotView,
} from "./secret-binding-values";

export interface McpSecretPanelViewProps {
  draft: McpServiceDraft;
  source: McpApprovedSource | null;
  inputs?: Record<string, string>;
  savingSlot?: string | null;
  savingAction?: "set" | "replace" | "revoke" | null;
  error?: unknown;
  onInputChange?: (slotKey: string, value: string) => void;
  onSet?: (slotKey: string) => void;
  onReplace?: (slotKey: string) => void;
  onRevoke?: (slotKey: string) => void;
  onReload?: () => void | Promise<void>;
}

function slotConstraintText(slot: McpSecretSlotView): string {
  if (!slot.declared || slot.format === null) return "当前来源模板未声明该槽位";
  const parts = [slot.required ? "必填" : "可选", "格式 " + slot.format];
  if (slot.minLength !== null || slot.maxLength !== null) {
    parts.push("长度 " + (slot.minLength ?? "不限") + " 至 " + (slot.maxLength ?? "不限"));
  }
  return parts.join(" · ");
}

/**
 * Presentational secret binding panel: real primitives only, never renders a stored value.
 * Inputs start empty (controlled by the container) and are only the admin's unsaved typing.
 */
export function McpSecretPanelView({
  draft,
  source,
  inputs = {},
  savingSlot = null,
  savingAction = null,
  error = null,
  onInputChange,
  onSet,
  onReplace,
  onRevoke,
  onReload,
}: McpSecretPanelViewProps) {
  const headingId = useId();
  const slots = secretSlotViews(draft, source);
  const fieldErrors = secretFieldErrors(error);
  const unhandledLines = secretUnhandledErrorLines(error, slots);
  const saving = savingSlot !== null;
  const hasError = error !== null && error !== undefined;
  const lock = lifecycleCapabilityBlock(draft, source, null);
  const locked = !lock.canBindSecrets;

  return (
    <section
      aria-labelledby={headingId}
      className="space-y-3 rounded-md border border-border bg-surface-muted p-3"
      data-mcp-secret-panel={draft.id}
    >
      <div className="space-y-1">
        <h3 id={headingId} className="text-sm font-semibold text-title">
          秘密绑定
        </h3>
        <p className="max-w-[40em] text-2xs text-faint">
          凭据只写不读：保存后只显示“已设置”、绑定版本、不可逆版本标识与时间，不回填原值。
          空白输入不会清空或覆盖已有绑定；替换与撤销是独立动作，均受草稿版本与秘密绑定版本保护。
        </p>
        {source === null ? (
          <p className="max-w-[40em] text-2xs text-warning-text">
            当前来源模板暂不可观测：不能设置或替换秘密，已保存的绑定仍可撤销。
          </p>
        ) : null}
        {locked ? (
          <p className="max-w-[40em] text-2xs text-warning-text">{lock.secretsDisabledReason}</p>
        ) : null}
      </div>

      {hasError ? (
        <Alert variant="warning">
          <AlertTitle>{secretPanelErrorTitle(error)}</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>{secretPanelErrorMessage(error)}</p>
            {unhandledLines.length > 0 ? (
              <ul className="list-disc space-y-0.5 pl-4">
                {unhandledLines.map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
            ) : null}
            {onReload ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void onReload()}
                disabled={saving}
              >
                重新加载最新内容
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {slots.length === 0 ? (
        <p className="max-w-[40em] text-sm text-body">
          {source === null
            ? "当前来源模板不可用，且没有已保存的秘密绑定。"
            : "该来源模板未声明秘密槽位，不能添加任何秘密绑定。"}
        </p>
      ) : (
        <div className="space-y-2">
          {slots.map((slot) => {
            const inputId = secretInputId(draft.id, slot.key);
            const errorId = inputId + "-error";
            const value = inputs[slot.key] ?? "";
            const blank = isBlankSecretInput(value);
            const slotError = secretSlotError(fieldErrors, slot.key);
            const binding = slot.binding;
            const isSavingSlot = savingSlot === slot.key;
            const isSet = binding !== null;
            return (
              <div
                key={slot.key}
                data-mcp-secret-slot={slot.key}
                data-mcp-secret-state={isSet ? "set" : "unset"}
                className="rounded-md border border-border bg-surface p-3"
              >
                <Field
                  required={slot.required === true}
                  data-invalid={slotError ? true : undefined}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <FieldLabel htmlFor={inputId}>
                      <span>{slot.label}</span>
                      <span className="font-mono text-2xs font-normal text-faint">{slot.key}</span>
                    </FieldLabel>
                    <StatusBadge tone={isSet ? "success" : "neutral"}>
                      {isSet ? "已设置" : "未设置"}
                    </StatusBadge>
                  </div>
                  <p className="text-2xs text-faint">{slotConstraintText(slot)}</p>
                  {slot.description ? (
                    <p className="max-w-[40em] text-2xs text-faint">{slot.description}</p>
                  ) : null}
                  {binding ? (
                    <div className="space-y-0.5 rounded-sm bg-surface-muted px-2 py-1.5 text-2xs text-body">
                      <p>
                        绑定版本 <span className="font-mono tnum">v{binding.binding_version}</span>
                        {" · "}更新时间 {fmtMs(binding.updated_at_ms)}
                      </p>
                      <p className="break-all font-mono text-faint">
                        版本标识 {binding.version_id}
                      </p>
                    </div>
                  ) : null}
                  {isSet && !slot.declared && !locked ? (
                    <p className="max-w-[40em] text-2xs text-warning-text">
                      当前来源模板未声明该槽位，不能替换；仍可显式撤销。
                    </p>
                  ) : null}
                  <PasswordInput
                    id={inputId}
                    data-mcp-secret-input={slot.key}
                    value={value}
                    onChange={(event) => onInputChange?.(slot.key, event.target.value)}
                    placeholder={
                      isSet ? "输入新秘密值（不回填已保存值）" : "输入秘密值（仅写入，不回显）"
                    }
                    autoComplete="new-password"
                    spellCheck={false}
                    disabled={saving || !slot.declared || locked}
                    aria-invalid={slotError ? true : undefined}
                    aria-describedby={slotError ? errorId : undefined}
                    className="font-mono"
                  />
                  <FieldDescription>
                    {isSet
                      ? "空白不会覆盖已有绑定；如要移除凭据请使用“撤销绑定”。"
                      : "空白不会提交；设置后任何接口都不会返回秘密原值。"}
                  </FieldDescription>
                  {slotError ? <FieldError id={errorId}>{slotError}</FieldError> : null}
                  <div className="flex flex-wrap items-center gap-2">
                    {!isSet ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={saving || !slot.declared || blank || locked}
                        loading={isSavingSlot && savingAction === "set"}
                        loadingLabel="设置中…"
                        title={
                          blank ? "输入非空秘密值后才能设置；空白不会被当作清空或提交" : undefined
                        }
                        onClick={() => onSet?.(slot.key)}
                      >
                        设置绑定
                      </Button>
                    ) : (
                      <>
                        {slot.declared ? (
                          <Button
                            variant="primary"
                            size="sm"
                            disabled={saving || blank || locked}
                            loading={isSavingSlot && savingAction === "replace"}
                            loadingLabel="替换中…"
                            title={
                              blank
                                ? "输入非空新秘密值后才能替换；空白不会清空已有绑定"
                                : "替换会立即作废旧凭据；请确认后提交"
                            }
                            onClick={() => onReplace?.(slot.key)}
                          >
                            替换绑定
                          </Button>
                        ) : null}
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={saving || locked}
                          loading={isSavingSlot && savingAction === "revoke"}
                          loadingLabel="撤销中…"
                          onClick={() => onRevoke?.(slot.key)}
                        >
                          撤销绑定
                        </Button>
                      </>
                    )}
                  </div>
                </Field>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

interface PendingConfirm {
  kind: "replace" | "revoke";
  slotKey: string;
  label: string;
}

export interface McpSecretPanelProps {
  draft: McpServiceDraft;
  source: McpApprovedSource | null;
  onReload?: () => void | Promise<void>;
}

/**
 * Connected panel used by the real /mcp-services page. It owns only transient typed input
 * and confirmation state; stored credentials never arrive from the server or enter props.
 */
export function McpSecretPanel({ draft, source, onReload }: McpSecretPanelProps) {
  const queryClient = useQueryClient();
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState<{
    slotKey: string;
    action: "set" | "replace" | "revoke";
  } | null>(null);
  const [pending, setPending] = useState<PendingConfirm | null>(null);

  const mutation = useMutation({
    mutationFn: (change: McpSecretBindingChange) =>
      controlPlane.mcp.applySecretBindings(draft.id, singleChangeBody(draft.version, change)),
  });

  function submit(
    slotKey: string,
    action: "set" | "replace" | "revoke",
    change: McpSecretBindingChange,
  ) {
    setError(null);
    setSubmitting({ slotKey, action });
    mutation.mutate(change, {
      onSuccess: (saved) => {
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
        setInputs((current) => {
          if (!(slotKey in current)) return current;
          const next = { ...current };
          delete next[slotKey];
          return next;
        });
        toast.success(
          action === "revoke"
            ? "已撤销秘密绑定"
            : action === "replace"
              ? "已替换秘密绑定（只写不回显）"
              : "已设置秘密绑定（只写不回显）",
        );
      },
      onError: (mutationError) => {
        setError(mutationError);
      },
      onSettled: () => {
        setSubmitting(null);
      },
    });
  }

  function handleSet(slotKey: string) {
    const change = buildSetChange(slotKey, inputs[slotKey]);
    if (change === null) return;
    submit(slotKey, "set", change);
  }

  function requestReplace(slotKey: string) {
    const slot = secretSlotViews(draft, source).find((item) => item.key === slotKey);
    if (!slot?.binding || !slot.declared) return;
    if (buildReplaceChange(slotKey, inputs[slotKey], slot.binding.binding_version) === null) return;
    setError(null);
    setPending({ kind: "replace", slotKey, label: slot.label });
  }

  function requestRevoke(slotKey: string) {
    const slot = secretSlotViews(draft, source).find((item) => item.key === slotKey);
    if (!slot?.binding) return;
    setError(null);
    setPending({ kind: "revoke", slotKey, label: slot.label });
  }

  function confirmPending() {
    const action = pending;
    setPending(null);
    if (action === null) return;
    const slot = secretSlotViews(draft, source).find((item) => item.key === action.slotKey);
    if (!slot?.binding) return;
    if (action.kind === "replace") {
      const change = buildReplaceChange(
        action.slotKey,
        inputs[action.slotKey],
        slot.binding.binding_version,
      );
      if (change === null) return;
      submit(action.slotKey, "replace", change);
    } else {
      const change = buildRevokeChange(action.slotKey, slot.binding.binding_version);
      if (change === null) return;
      submit(action.slotKey, "revoke", change);
    }
  }

  return (
    <>
      <McpSecretPanelView
        draft={draft}
        source={source}
        inputs={inputs}
        savingSlot={submitting?.slotKey ?? null}
        savingAction={submitting?.action ?? null}
        error={error}
        onInputChange={(slotKey, value) =>
          setInputs((current) => ({ ...current, [slotKey]: value }))
        }
        onSet={handleSet}
        onReplace={requestReplace}
        onRevoke={requestRevoke}
        onReload={onReload}
      />
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(next) => {
          if (!next) setPending(null);
        }}
        title={
          pending?.kind === "replace"
            ? "替换「" + (pending?.label ?? "") + "」的秘密绑定？"
            : "撤销「" + (pending?.label ?? "") + "」的秘密绑定？"
        }
        description={
          pending?.kind === "replace"
            ? "替换后旧凭据立即失效且无法恢复；新值只写不读，任何响应、审计或日志都不会回显。服务仍保持停用。"
            : "撤销后将清除该槽位已保存的凭据并变为未设置，依赖它的服务不再满足可运行条件，且旧凭据无法恢复。"
        }
        confirmLabel={pending?.kind === "replace" ? "替换绑定" : "撤销绑定"}
        destructive
        onConfirm={confirmPending}
      />
    </>
  );
}
