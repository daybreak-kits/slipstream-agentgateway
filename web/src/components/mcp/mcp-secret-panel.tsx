import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { PasswordInput } from "@/components/ui/password-input";
import { StatusBadge } from "@/components/ui/status-badge";
import { controlPlane } from "@/lib/control-plane";
import { ApiError, isUncertainWriteError } from "@/lib/control-plane/errors";
import { SAVE_UNCERTAIN_TEXT, uncertainWriteTitle, useSaveFeedback } from "@/lib/save-feedback";
import { useDirtyGuard } from "@/lib/use-dirty-guard";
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
  writeLocked?: boolean;
  verifying?: boolean;
  reloadError?: string | null;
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
  writeLocked,
  verifying = false,
  reloadError = null,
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
  const uncertain = isUncertainWriteError(error);
  const lockedByWrite = writeLocked ?? uncertain;
  const controlsLocked = saving || lockedByWrite;
  const lock = lifecycleCapabilityBlock(draft, source, null);
  const locked = !lock.canBindSecrets;
  const secretsDirty = Object.values(inputs).some((value) => !isBlankSecretInput(value));

  return (
    <section
      aria-labelledby={headingId}
      className="space-y-3 rounded-md border border-border bg-surface-muted p-3"
      data-mcp-secret-panel={draft.id}
      data-mcp-secret-dirty={secretsDirty ? "true" : "false"}
    >
      <div className="space-y-1">
        <h4 id={headingId} className="text-sm font-semibold text-title">
          秘密绑定
        </h4>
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

      {uncertain ? (
        <Alert variant="warning" data-secret-uncertain="">
          <AlertTitle>{uncertainWriteTitle(error)}</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>{SAVE_UNCERTAIN_TEXT}</p>
            <p>
              已锁定重复提交及设置、替换、撤销等相互冲突动作；核对完成前不会自动重试。已输入的内容仍保留但暂时不可编辑或提交，请先刷新核对取得最新绑定状态。
            </p>
            {reloadError ? (
              <p className="text-2xs">
                核对失败：{reloadError}。已输入内容仍保留，操作保持锁定，请再次重试。
              </p>
            ) : null}
            {onReload ? (
              <Button
                variant="secondary"
                size="sm"
                loading={verifying}
                loadingLabel="核对中…"
                onClick={() => void onReload()}
              >
                刷新核对
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : hasError ? (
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
            {reloadError ? (
              <p className="text-2xs">
                加载最新内容失败：{reloadError}。已输入内容仍保留，可重试。
              </p>
            ) : null}
            {onReload ? (
              <Button
                variant="secondary"
                size="sm"
                loading={verifying}
                loadingLabel="加载中…"
                onClick={() => void onReload()}
                disabled={saving}
              >
                重新加载最新内容
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {lockedByWrite && !uncertain ? (
        <Alert variant="warning" data-secret-write-locked="">
          <AlertTitle>秘密绑定状态待核对，写入已锁定</AlertTitle>
          <AlertDescription>
            上一次写入的结果仍待核对；请先刷新核对取得最新绑定状态。已输入的内容仍保留。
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
                    disabled={controlsLocked || !slot.declared || locked}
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
                        disabled={controlsLocked || !slot.declared || blank || locked}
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
                            disabled={controlsLocked || blank || locked}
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
                          disabled={controlsLocked || locked}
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
  serviceId: string;
  draftVersion: number;
  bindingVersion: number;
  /** Frozen replacement value captured when the confirmation opens. */
  value?: string;
}

interface StagedSecretBaseline {
  draftVersion: number;
  bindingVersion: number | null;
}

interface SecretMutationVariables {
  serviceId: string;
  draftVersion: number;
  slotKey: string;
  action: "set" | "replace" | "revoke";
  change: McpSecretBindingChange;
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
  const [stagedBaselines, setStagedBaselines] = useState<Record<string, StagedSecretBaseline>>({});
  const [baselineError, setBaselineError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState<{
    slotKey: string;
    action: "set" | "replace" | "revoke";
  } | null>(null);
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const writeLockRef = useRef(false);
  const hasStagedSecrets = Object.values(inputs).some((value) => !isBlankSecretInput(value));
  useDirtyGuard(
    hasStagedSecrets,
    "有尚未提交的 MCP 秘密值输入；离开会丢弃这些输入，已保存的绑定不会改变。",
  );

  const mutation = useMutation<McpServiceDraft, Error, SecretMutationVariables>({
    mutationFn: ({ serviceId, draftVersion, change }) =>
      controlPlane.mcp.applySecretBindings(serviceId, singleChangeBody(draftVersion, change)),
    onSuccess: (saved, variables) => {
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
        if (!(variables.slotKey in current)) return current;
        const next = { ...current };
        delete next[variables.slotKey];
        return next;
      });
      setStagedBaselines((current) => {
        if (!(variables.slotKey in current)) return current;
        const next = { ...current };
        delete next[variables.slotKey];
        return next;
      });
      setBaselineError(null);
      toast.success(
        variables.action === "revoke"
          ? "已撤销秘密绑定"
          : variables.action === "replace"
            ? "已替换秘密绑定（只写不回显）"
            : "已设置秘密绑定（只写不回显）",
      );
    },
  });
  const feedback = useSaveFeedback(mutation, { idleButtonLabel: "保存秘密绑定" });

  function writeBlocked(): boolean {
    return mutation.isPending || feedback.locked || feedback.verifying || writeLockRef.current;
  }

  function submit(variables: SecretMutationVariables) {
    if (mutation.isPending || feedback.locked || feedback.verifying || writeLockRef.current) return;
    writeLockRef.current = true;
    setSubmitting({ slotKey: variables.slotKey, action: variables.action });
    setBaselineError(null);
    try {
      mutation.mutate(variables, {
        onSettled: () => {
          writeLockRef.current = false;
          setSubmitting(null);
        },
      });
    } catch (error) {
      writeLockRef.current = false;
      setSubmitting(null);
      throw error;
    }
  }

  function handleSet(slotKey: string) {
    if (writeBlocked()) return;
    const change = buildSetChange(slotKey, inputs[slotKey]);
    if (change === null) return;
    const baseline = stagedBaselines[slotKey];
    submit({
      serviceId: draft.id,
      draftVersion: baseline?.draftVersion ?? draft.version,
      slotKey,
      action: "set",
      change,
    });
  }

  function requestReplace(slotKey: string) {
    if (writeBlocked()) return;
    const slot = secretSlotViews(draft, source).find((item) => item.key === slotKey);
    if (!slot?.binding || !slot.declared) return;
    const baseline = stagedBaselines[slotKey] ?? {
      draftVersion: draft.version,
      bindingVersion: slot.binding.binding_version,
    };
    if (baseline.bindingVersion === null) {
      setBaselineError(
        new ApiError(
          409,
          "CONFLICT",
          "绑定在开始输入后已被创建，这次没有替换；请先加载最新内容核对。",
          "",
        ),
      );
      return;
    }
    const value = inputs[slotKey];
    if (buildReplaceChange(slotKey, value, baseline.bindingVersion) === null) return;
    setBaselineError(null);
    setPending({
      kind: "replace",
      slotKey,
      label: slot.label,
      serviceId: draft.id,
      draftVersion: baseline.draftVersion,
      bindingVersion: baseline.bindingVersion,
      value: value ?? "",
    });
  }

  function requestRevoke(slotKey: string) {
    if (writeBlocked()) return;
    const slot = secretSlotViews(draft, source).find((item) => item.key === slotKey);
    if (!slot?.binding) return;
    setBaselineError(null);
    setPending({
      kind: "revoke",
      slotKey,
      label: slot.label,
      serviceId: draft.id,
      draftVersion: draft.version,
      bindingVersion: slot.binding.binding_version,
    });
  }

  function confirmPending() {
    if (writeBlocked()) return;
    const action = pending;
    setPending(null);
    if (action === null) return;
    if (action.kind === "replace") {
      const change = buildReplaceChange(action.slotKey, action.value, action.bindingVersion);
      if (change === null) return;
      submit({
        serviceId: action.serviceId,
        draftVersion: action.draftVersion,
        slotKey: action.slotKey,
        action: "replace",
        change,
      });
    } else {
      const change = buildRevokeChange(action.slotKey, action.bindingVersion);
      if (change === null) return;
      submit({
        serviceId: action.serviceId,
        draftVersion: action.draftVersion,
        slotKey: action.slotKey,
        action: "revoke",
        change,
      });
    }
  }

  function handleInputChange(slotKey: string, value: string) {
    setInputs((current) => ({ ...current, [slotKey]: value }));
    setBaselineError(null);
    if (isBlankSecretInput(value)) {
      setStagedBaselines((current) => {
        if (!(slotKey in current)) return current;
        const next = { ...current };
        delete next[slotKey];
        return next;
      });
      return;
    }
    setStagedBaselines((current) => {
      if (current[slotKey]) return current;
      const slot = secretSlotViews(draft, source).find((item) => item.key === slotKey);
      return {
        ...current,
        [slotKey]: {
          draftVersion: draft.version,
          bindingVersion: slot?.binding?.binding_version ?? null,
        },
      };
    });
  }

  async function reloadLatestForSecret(): Promise<void> {
    if (!onReload) return;
    await onReload();
    const cached = queryClient.getQueryData<{ items: McpServiceDraft[]; total: number }>(
      MCP_SERVICES_KEY,
    );
    const latest =
      cached?.items.find((item) => item.id === draft.id) ??
      (await controlPlane.mcp.getDraft(draft.id));
    const bindingVersions = new Map(
      latest.secret_bindings.map((binding) => [binding.slot_key, binding.binding_version]),
    );
    setStagedBaselines((current) => {
      const next: Record<string, StagedSecretBaseline> = {};
      for (const key of Object.keys(current)) {
        if (isBlankSecretInput(inputs[key])) continue;
        next[key] = {
          draftVersion: latest.version,
          bindingVersion: bindingVersions.get(key) ?? null,
        };
      }
      return next;
    });
    setBaselineError(null);
  }

  return (
    <>
      <McpSecretPanelView
        draft={draft}
        source={source}
        inputs={inputs}
        savingSlot={submitting?.slotKey ?? null}
        savingAction={submitting?.action ?? null}
        error={feedback.error ?? baselineError}
        writeLocked={feedback.locked}
        verifying={feedback.verifying}
        reloadError={feedback.reloadError}
        onInputChange={handleInputChange}
        onSet={handleSet}
        onReplace={requestReplace}
        onRevoke={requestRevoke}
        onReload={() => {
          if (mutation.isPending || feedback.verifying || writeLockRef.current) return;
          void feedback.verify(onReload ? reloadLatestForSecret : undefined);
        }}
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
