import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { StatusBadge } from "@/components/ui/status-badge";
import { controlPlane } from "@/lib/control-plane";
import type {
  McpApprovedSource,
  McpRuntimeState,
  McpServiceDeleteResult,
  McpServiceDraft,
} from "@/lib/control-plane/operations/mcp";
import { fmtMs } from "@/lib/format";
import { toast } from "@/lib/notify";
import { isUncertainWriteError } from "@/lib/control-plane/errors";
import { SAVE_UNCERTAIN_TEXT, uncertainWriteTitle, useSaveFeedback } from "@/lib/save-feedback";

import {
  EFFECTIVE_STATE_META,
  OBSERVATION_PHASE_LABELS,
  lifecycleCapabilityBlock,
  lifecycleConfirmCopy,
  lifecycleErrorInfo,
  type LifecycleActionKind,
} from "./lifecycle-values";
import { MCP_SERVICES_KEY } from "./query-keys";
import {
  observationDeadline,
  useObservationTick,
  withObservationExpiry,
} from "./observation-clock";

export interface McpLifecyclePanelViewProps {
  draft: McpServiceDraft;
  source: McpApprovedSource | null;
  runtime: McpRuntimeState | null;
  savingAction?: LifecycleActionKind | null;
  error?: unknown;
  writeLocked?: boolean;
  verifying?: boolean;
  reloadError?: string | null;
  onEnable?: () => void;
  onDisable?: () => void;
  onCleanup?: () => void;
  onDelete?: () => void;
  onReload?: () => void | Promise<void>;
}

/**
 * Presentational lifecycle panel: real status from persisted intent + live observation,
 * explicit confirmation entry points, and untrusted runtime tool text rendered as plain text.
 */
export function McpLifecyclePanelView({
  draft: inputDraft,
  source,
  runtime,
  savingAction = null,
  error = null,
  writeLocked,
  verifying = false,
  reloadError = null,
  onEnable,
  onDisable,
  onCleanup,
  onDelete,
  onReload,
}: McpLifecyclePanelViewProps) {
  const now = useObservationTick(observationDeadline(inputDraft.observation));
  const draft = withObservationExpiry(inputDraft, now);
  const headingId = useId();
  const meta = EFFECTIVE_STATE_META[draft.effective_state];
  const block = lifecycleCapabilityBlock(draft, source, runtime);
  const saving = savingAction !== null;
  const uncertain = isUncertainWriteError(error);
  const lockedByWrite = writeLocked ?? uncertain;
  const controlsLocked = saving || lockedByWrite;
  const hasError = error !== null && error !== undefined;
  const errorInfo = hasError ? lifecycleErrorInfo(error) : null;
  const observation = draft.observation;
  const readyForDisplay = Boolean(draft.usable && observation.ready);
  const pendingDelete = draft.cleanup_state === "pending_delete";
  const pendingRecycle = draft.cleanup_state === "pending_recycle";
  const enabled = draft.desired_state === "enabled";
  const observedLabel =
    observation.observed_at_ms > 0 ? fmtMs(observation.observed_at_ms) : "尚未观察";
  const phaseLabel = OBSERVATION_PHASE_LABELS[observation.phase];
  const observationExpired = observation.phase === "ready" && !observation.fresh;
  const observationBadgeLabel = readyForDisplay
    ? "就绪"
    : observationExpired
      ? "观察已过期"
      : phaseLabel;

  return (
    <section
      aria-labelledby={headingId}
      className="space-y-3 rounded-md border border-border bg-surface-muted p-3"
      data-mcp-lifecycle-panel={draft.id}
      data-effective-state={draft.effective_state}
      data-usable={draft.usable ? "true" : "false"}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h4 id={headingId} className="text-sm font-semibold text-title">
            生命周期与运行时观察
          </h4>
          <p className="max-w-[40em] text-2xs text-faint">
            停用立即生效；只有来源仍获批、模板必填参数与秘密绑定齐全，且运行时对当前版本报告新鲜就绪时，服务才可用。运行时工具定义与说明均为不可信文本，只作纯文本展示，不解释为管理指令或可执行标记。
          </p>
        </div>
        <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
      </div>
      <p className="max-w-[40em] text-xs text-body">{meta.summary}</p>

      {uncertain ? (
        <Alert variant="warning" data-lifecycle-uncertain="">
          <AlertTitle>{uncertainWriteTitle(error)}</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>{SAVE_UNCERTAIN_TEXT}</p>
            <p>
              已锁定重复提交及启停、清理、删除等相互冲突操作；核对完成前不会自动重试。请先刷新核对取得最新服务状态。
            </p>
            {reloadError ? (
              <p className="text-2xs">核对失败：{reloadError}。操作仍保持锁定，请再次重试。</p>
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
      ) : errorInfo ? (
        <Alert variant="danger">
          <AlertTitle>{errorInfo.title}</AlertTitle>
          <AlertDescription className="space-y-2">
            <p className="break-words">{errorInfo.message}</p>
            {errorInfo.latestVersion !== null ? (
              <p className="text-2xs">
                最新服务版本 v{errorInfo.latestVersion}
                {errorInfo.cleanupState !== "" && errorInfo.cleanupState !== "none"
                  ? "，清理尚未确认"
                  : ""}
                。
              </p>
            ) : null}
            {reloadError ? (
              <p className="text-2xs">
                加载最新内容失败：{reloadError}。当前输入与状态仍保留，可重试。
              </p>
            ) : null}
            {errorInfo.reloadSuggested && onReload ? (
              <Button
                variant="secondary"
                size="sm"
                loading={verifying}
                loadingLabel="加载中…"
                disabled={saving}
                onClick={() => void onReload()}
              >
                重新加载
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {pendingDelete || pendingRecycle ? (
        <Alert variant="warning">
          <AlertTitle>
            {pendingDelete ? "已停用，待清理：删除尚未完成" : "已停用，待清理"}
          </AlertTitle>
          <AlertDescription className="space-y-1">
            <p>
              {pendingDelete
                ? "秘密绑定已撤销，服务仍保留在管理目录中；请重试删除，直到运行时确认没有活动实例。"
                : "停用已持久生效并拒绝重新启用；请重试清理，直到运行时确认目标实例已回收。"}
            </p>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-2 rounded-md border border-border bg-surface p-3">
        <div className="flex flex-wrap items-center gap-2">
          <h5 className="text-2xs font-semibold text-title">运行时观察</h5>
          <StatusBadge tone={readyForDisplay ? "success" : "warning"}>
            {observationBadgeLabel}
          </StatusBadge>
          {!observation.fresh && observation.phase === "ready" ? (
            <span className="text-2xs text-warning-text">观察已过期，不视为就绪</span>
          ) : null}
        </div>
        <p className="text-2xs text-faint">
          观察时间：{observedLabel}
          {observation.config_revision !== null
            ? " · 报告配置版本 v" + observation.config_revision
            : ""}
          {observation.instance_id && readyForDisplay ? (
            <>
              {" · 实例 "}
              <span className="break-all font-mono">{observation.instance_id}</span>
            </>
          ) : null}
        </p>
        {readyForDisplay ? (
          <div className="space-y-2">
            <p className="break-all text-2xs text-faint">
              <span className="text-body">定义指纹 </span>
              <span className="font-mono">{observation.definition_fingerprint}</span>
            </p>
            {observation.reason ? (
              <p className="whitespace-pre-wrap break-words text-2xs text-faint">
                运行时报说明：{observation.reason}
              </p>
            ) : null}
            <div className="space-y-1.5">
              <h6 className="text-2xs font-semibold text-title">
                已观察工具（{observation.tools.length} 个，仅作不可信文本展示）
              </h6>
              {observation.tools.length === 0 ? (
                <p className="text-xs text-faint">运行时未报告任何工具。</p>
              ) : (
                <ul className="space-y-2">
                  {observation.tools.map((tool) => (
                    <li
                      key={tool.name}
                      data-mcp-tool={tool.name}
                      className="min-w-0 space-y-1 rounded-control border border-border bg-surface-muted p-2"
                    >
                      <code className="break-all font-mono text-xs font-medium text-title">
                        {tool.name}
                      </code>
                      <p className="whitespace-pre-wrap break-words text-xs text-body">
                        {tool.description || "（无说明）"}
                      </p>
                      {tool.input_schema ? (
                        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-control border border-border bg-surface p-2 font-mono text-2xs text-faint">
                          {tool.input_schema}
                        </pre>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-1">
            <p className="text-xs text-body">当前没有有效就绪观察，工具列表与定义指纹不展示。</p>
            {observation.reason ? (
              <p className="whitespace-pre-wrap break-words text-2xs text-faint">
                运行时报说明：{observation.reason}
              </p>
            ) : null}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {pendingDelete ? (
          <Button
            variant="danger"
            size="sm"
            disabled={controlsLocked}
            loading={savingAction === "delete"}
            loadingLabel="删除中…"
            onClick={() => onDelete?.()}
          >
            重试删除
          </Button>
        ) : pendingRecycle ? (
          <>
            <Button
              variant="primary"
              size="sm"
              disabled={controlsLocked}
              loading={savingAction === "cleanup"}
              loadingLabel="清理中…"
              onClick={() => onCleanup?.()}
            >
              重试清理
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={controlsLocked}
              loading={savingAction === "delete"}
              loadingLabel="删除中…"
              onClick={() => onDelete?.()}
            >
              删除服务
            </Button>
          </>
        ) : enabled ? (
          <Button
            variant="danger"
            size="sm"
            disabled={controlsLocked}
            loading={savingAction === "disable"}
            loadingLabel="停用中…"
            onClick={() => onDisable?.()}
          >
            停用服务
          </Button>
        ) : (
          <>
            <Button
              variant="primary"
              size="sm"
              disabled={controlsLocked || !block.canEnable}
              title={block.enableDisabledReason || undefined}
              loading={savingAction === "enable"}
              loadingLabel="启用中…"
              onClick={() => onEnable?.()}
            >
              启用服务
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={controlsLocked}
              loading={savingAction === "delete"}
              loadingLabel="删除中…"
              onClick={() => onDelete?.()}
            >
              删除服务
            </Button>
          </>
        )}
      </div>
      {!pendingDelete && !pendingRecycle && !enabled && !block.canEnable ? (
        <p className="max-w-[40em] text-2xs text-warning-text">
          不能启用：{block.enableDisabledReason}
        </p>
      ) : null}
    </section>
  );
}

type LifecycleMutationResult =
  | { action: "enable" | "disable" | "cleanup"; result: McpServiceDraft }
  | { action: "delete"; result: McpServiceDeleteResult };

export interface McpLifecyclePanelProps {
  draft: McpServiceDraft;
  source: McpApprovedSource | null;
  runtime: McpRuntimeState | null;
  onReload?: () => void | Promise<void>;
}

interface LifecycleMutationVariables {
  action: LifecycleActionKind;
  serviceId: string;
  expectedVersion: number;
}

interface PendingLifecycleConfirm {
  action: "enable" | "disable" | "delete";
  serviceId: string;
  draftName: string;
  draftVersion: number;
}

/** Connected lifecycle panel used on the admin MCP services page. */
export function McpLifecyclePanel({ draft, source, runtime, onReload }: McpLifecyclePanelProps) {
  const queryClient = useQueryClient();
  const [pendingConfirm, setPendingConfirm] = useState<PendingLifecycleConfirm | null>(null);
  const writeLockRef = useRef(false);

  function updateCachedItem(saved: McpServiceDraft) {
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

  const mutation = useMutation<LifecycleMutationResult, Error, LifecycleMutationVariables>({
    mutationFn: async ({ action, serviceId, expectedVersion }) => {
      const body = { version: expectedVersion };
      if (action === "enable") {
        return { action, result: await controlPlane.mcp.enableService(serviceId, body) };
      }
      if (action === "disable") {
        return { action, result: await controlPlane.mcp.disableService(serviceId, body) };
      }
      if (action === "cleanup") {
        return { action, result: await controlPlane.mcp.cleanupService(serviceId, body) };
      }
      return { action: "delete", result: await controlPlane.mcp.deleteService(serviceId, body) };
    },
    onSuccess: (outcome) => {
      if (outcome.action === "delete") {
        const result = outcome.result;
        queryClient.setQueryData<{ items: McpServiceDraft[]; total: number }>(
          MCP_SERVICES_KEY,
          (previous) => {
            if (!previous) return previous;
            const items = result.service
              ? previous.items.map((item) => (item.id === result.id ? result.service! : item))
              : previous.items.filter((item) => item.id !== result.id);
            return { items, total: items.length };
          },
        );
        if (result.deleted) {
          toast.success("服务已删除");
        } else {
          toast.info("已停用，待清理：运行时尚未确认实例回收，可稍后重试删除");
        }
      } else {
        const saved = outcome.result;
        updateCachedItem(saved);
        if (outcome.action === "enable") {
          toast.success("服务已启用");
        } else if (outcome.action === "disable") {
          if (saved.cleanup_state === "none") toast.success("服务已停用并确认清理");
          else toast.info("服务已停用，待清理：运行时尚未确认实例回收");
        } else {
          toast.success("实例清理已确认");
        }
      }
      void queryClient.invalidateQueries({ queryKey: MCP_SERVICES_KEY });
    },
    onError: (mutationError) => {
      // Uncertain writes wait for explicit verification; automatic invalidation
      // would change the baseline under the still-locked operator.
      if (!isUncertainWriteError(mutationError)) {
        void queryClient.invalidateQueries({ queryKey: MCP_SERVICES_KEY });
      }
    },
  });
  const feedback = useSaveFeedback(mutation, { idleButtonLabel: "执行生命周期操作" });

  function run(variables: LifecycleMutationVariables) {
    if (mutation.isPending || feedback.locked || feedback.verifying || writeLockRef.current) return;
    writeLockRef.current = true;
    try {
      mutation.mutate(variables, {
        onSettled: () => {
          writeLockRef.current = false;
        },
      });
    } catch (error) {
      writeLockRef.current = false;
      throw error;
    }
  }

  function requestConfirm(action: "enable" | "disable" | "delete") {
    if (mutation.isPending || feedback.locked || feedback.verifying || writeLockRef.current) return;
    setPendingConfirm({
      action,
      serviceId: draft.id,
      draftName: draft.name,
      draftVersion: draft.version,
    });
  }

  const confirmSpec =
    pendingConfirm !== null
      ? lifecycleConfirmCopy(
          pendingConfirm.action,
          pendingConfirm.draftName,
          pendingConfirm.draftVersion,
        )
      : null;

  return (
    <>
      <McpLifecyclePanelView
        draft={draft}
        source={source}
        runtime={runtime}
        savingAction={mutation.isPending ? (mutation.variables?.action ?? null) : null}
        error={feedback.error}
        writeLocked={feedback.locked}
        verifying={feedback.verifying}
        reloadError={feedback.reloadError}
        onEnable={() => requestConfirm("enable")}
        onDisable={() => requestConfirm("disable")}
        onCleanup={() =>
          run({ action: "cleanup", serviceId: draft.id, expectedVersion: draft.version })
        }
        onDelete={() => requestConfirm("delete")}
        onReload={() => {
          if (mutation.isPending || feedback.verifying || writeLockRef.current) return;
          void feedback.verify(onReload);
        }}
      />
      {pendingConfirm !== null && confirmSpec ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setPendingConfirm(null);
          }}
          title={confirmSpec.title}
          description={confirmSpec.description}
          confirmLabel={confirmSpec.confirmLabel}
          destructive={confirmSpec.destructive}
          onConfirm={() => {
            const confirmed = pendingConfirm;
            if (confirmed === null || writeLockRef.current) return;
            setPendingConfirm(null);
            run({
              action: confirmed.action,
              serviceId: confirmed.serviceId,
              expectedVersion: confirmed.draftVersion,
            });
          }}
        />
      ) : null}
    </>
  );
}
