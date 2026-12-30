import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { McpDraftForm, type McpDraftVerificationNotice } from "@/components/mcp/mcp-draft-form";
import { McpAudiencePanel } from "@/components/mcp/mcp-audience-panel";
import { McpLifecyclePanel } from "@/components/mcp/mcp-lifecycle-panel";
import { McpSecretPanel } from "@/components/mcp/mcp-secret-panel";
import {
  observationDeadline,
  runtimeObservationDeadline,
  runtimeObservationIsFreshAt,
  useObservationTick,
  withObservationExpiry,
} from "@/components/mcp/observation-clock";
import { registrationGuardReason } from "@/components/mcp/registration-evidence";
import {
  EFFECTIVE_STATE_META,
  lifecycleCapabilityBlock,
  type McpEffectiveState,
} from "@/components/mcp/lifecycle-values";
import {
  buildDraftPayload,
  initialDraftFormValues,
  uncertainDraftVerifyOutcome,
  type McpDraftFormValues,
} from "@/components/mcp/draft-form-values";
import {
  DRAFT_SOURCE_STATE_LABELS,
  PARAM_KIND_LABELS,
  SOURCE_KIND_LABELS,
  paramHint,
  protectionLabel,
  sourceKeyOf,
} from "@/components/mcp/labels";
import { PageHeader } from "@/components/layout/page-header";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty } from "@/components/ui/empty";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { controlPlane } from "@/lib/control-plane";
import { ApiError, isUncertainWriteError } from "@/lib/control-plane/errors";
import type {
  McpAudienceOptions,
  McpApprovedSource,
  McpRuntimeState,
  McpServiceDraft,
  McpSourceCatalog,
} from "@/lib/control-plane/operations/mcp";
import { fmtMs } from "@/lib/format";
import { queryOptions } from "@/lib/query-options";
import { toast } from "@/lib/notify";
import { usePermissions } from "@/lib/permissions";
import { isDirty } from "@/lib/dirty-state";
import { useSaveFeedback } from "@/lib/save-feedback";
import {
  MCP_AUDIENCE_OPTIONS_KEY,
  MCP_SERVICES_KEY as SERVICES_KEY,
  MCP_SOURCES_KEY as SOURCES_KEY,
} from "@/components/mcp/query-keys";

interface EditorState {
  mode: "create" | "edit";
  draftId?: string;
  version?: number;
  initialValues: McpDraftFormValues;
  editingDraft?: McpServiceDraft | null;
}

type PendingEditorSwitch =
  { kind: "create"; source?: McpApprovedSource } | { kind: "edit"; draft: McpServiceDraft };

type SourceStatusFilter = "all" | "available" | "unavailable";
type DraftStatusFilter = "all" | McpEffectiveState;

const SOURCE_STATUS_OPTIONS: { value: SourceStatusFilter; label: string }[] = [
  { value: "all", label: "全部来源状态" },
  { value: "available", label: "来源可用" },
  { value: "unavailable", label: "来源不可用" },
];

const DRAFT_STATUS_OPTIONS: { value: DraftStatusFilter; label: string }[] = [
  { value: "all", label: "全部服务状态" },
  ...(Object.entries(EFFECTIVE_STATE_META) as [McpEffectiveState, { label: string }][]).map(
    ([value, meta]) => ({ value, label: meta.label }),
  ),
];

function draftSourceFilterValue(draft: McpServiceDraft): string {
  return draft.source_id + "@" + draft.source_version;
}

function matchesText(haystack: string[], query: string): boolean {
  // Text filters are literal substring queries. Only an absent URL parameter means
  // "all"; explicit "all", empty and whitespace-only values must not be normalized.
  const needle = query.toLocaleLowerCase();
  if (needle === "") return true;
  return haystack.some((value) => value.toLocaleLowerCase().includes(needle));
}

function sourceMatchesFilter(
  source: McpApprovedSource,
  query: string,
  status: SourceStatusFilter,
): boolean {
  if (status !== "all" && source.availability !== status) return false;
  return matchesText(
    [
      source.source_id,
      source.version,
      source.publisher,
      SOURCE_KIND_LABELS[source.kind],
      source.digest,
      ...source.secret_slots.flatMap((slot) => [slot.label, slot.key]),
      ...source.param_schema.flatMap((spec) => [spec.label, spec.key]),
    ],
    query,
  );
}

function draftMatchesFilter(
  draft: McpServiceDraft,
  query: string,
  status: DraftStatusFilter,
  sourceFilter: string,
): boolean {
  if (status !== "all" && draft.effective_state !== status) return false;
  if (sourceFilter !== "all" && draftSourceFilterValue(draft) !== sourceFilter) return false;
  return matchesText(
    [
      draft.name,
      draft.id,
      draft.description,
      draft.source_id,
      draft.source_version,
      draft.source_publisher,
      DRAFT_SOURCE_STATE_LABELS[draft.source_state],
      EFFECTIVE_STATE_META[draft.effective_state].label,
      ...Object.entries(draft.params).map(([key, value]) => key + " " + String(value)),
    ],
    query,
  );
}

function runtimeBadge(catalog: McpSourceCatalog): {
  label: string;
  tone: "success" | "warning" | "info";
} {
  if (!catalog.runtime.capability_enabled) return { label: "能力未启用", tone: "warning" };
  if (!catalog.runtime.available) return { label: "受控运行时暂不可用", tone: "warning" };
  if (catalog.runtime.simulated) return { label: "本地模拟（不执行程序）", tone: "info" };
  return { label: "来源目录可读", tone: "success" };
}

function SourceCard({
  source,
  onRegister,
  disabled = false,
  disabledReason,
}: {
  source: McpApprovedSource;
  onRegister: (source: McpApprovedSource) => void;
  disabled?: boolean;
  disabledReason?: string;
}) {
  return (
    <article className="flex min-w-0 flex-col gap-3 rounded-card border border-border bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h3 className="text-sm font-semibold text-title">{source.publisher}</h3>
          <p className="break-all font-mono text-2xs text-faint">
            {source.source_id} · 版本 {source.version}
          </p>
        </div>
        <StatusBadge tone={source.availability === "available" ? "success" : "warning"}>
          {source.availability === "available" ? "来源可用" : "来源不可用"}
        </StatusBadge>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge>{SOURCE_KIND_LABELS[source.kind]}</Badge>
        <Badge>保护级别：{protectionLabel(source.protection_level)}</Badge>
      </div>
      <p className="break-all text-2xs text-faint">
        <span className="text-body">摘要 </span>
        <span className="font-mono">{source.digest}</span>
      </p>
      {source.availability === "unavailable" ? (
        <p className="text-xs text-warning-text">
          不可用原因：{source.unavailable_reason || "运行时未说明原因"}
        </p>
      ) : null}
      <div className="space-y-1.5">
        <h4 className="text-2xs font-semibold text-title">非敏感参数模式</h4>
        {source.param_schema.length === 0 ? (
          <p className="text-xs text-faint">该来源模板不需要非敏感参数。</p>
        ) : (
          <ul className="space-y-1.5">
            {source.param_schema.map((spec) => (
              <li key={spec.key} className="text-xs leading-relaxed text-body">
                <span className="font-medium text-title">{spec.label}</span>{" "}
                <span className="break-all font-mono text-2xs text-faint">{spec.key}</span>
                <span className="block text-2xs text-faint">
                  {PARAM_KIND_LABELS[spec.kind]} · {paramHint(spec)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="space-y-1.5">
        <h4 className="text-2xs font-semibold text-title">所需秘密槽位（仅声明）</h4>
        {source.secret_slots.length === 0 ? (
          <p className="text-xs text-faint">未声明秘密槽位。</p>
        ) : (
          <ul className="space-y-1.5">
            {source.secret_slots.map((slot) => (
              <li key={slot.key} className="text-xs leading-relaxed text-body">
                <span className="font-medium text-title">{slot.label}</span>{" "}
                <span className="break-all font-mono text-2xs text-faint">{slot.key}</span>
                <span className="block text-2xs text-faint">
                  {slot.required ? "必填" : "可选"} · 格式 {slot.format}
                  {slot.min_length !== null || slot.max_length !== null
                    ? " · 长度 " +
                      (slot.min_length ?? "不限") +
                      " 至 " +
                      (slot.max_length ?? "不限")
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="mt-auto space-y-1.5 pt-1">
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          title={disabled ? disabledReason : undefined}
          onClick={() => onRegister(source)}
        >
          用此来源登记草稿
        </Button>
        {disabled && disabledReason ? (
          <p className="max-w-[40em] text-2xs text-warning-text" data-mcp-register-reason="source">
            {disabledReason}
          </p>
        ) : null}
      </div>
    </article>
  );
}

function DraftCard({
  draft,
  source,
  runtime,
  hidden = false,
  audienceOptions,
  audienceOptionsPending,
  audienceOptionsError,
  onReloadAudienceOptions,
  onEdit,
  onReload,
  editorLocked = false,
}: {
  draft: McpServiceDraft;
  source: McpApprovedSource | null;
  runtime: McpRuntimeState | null;
  hidden?: boolean;
  audienceOptions: McpAudienceOptions | null;
  audienceOptionsPending: boolean;
  audienceOptionsError: unknown;
  onReloadAudienceOptions: () => void;
  onEdit: (draft: McpServiceDraft) => void;
  onReload: () => void;
  editorLocked?: boolean;
}) {
  const params = Object.entries(draft.params);
  const lifecycleMeta = EFFECTIVE_STATE_META[draft.effective_state];
  const capability = lifecycleCapabilityBlock(draft, source, runtime);
  return (
    <article
      hidden={hidden}
      data-mcp-draft-card={draft.id}
      className="flex min-w-0 flex-col gap-3 rounded-card border border-border bg-surface p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <h3 className="break-words text-sm font-semibold text-title">{draft.name}</h3>
          <p className="break-all font-mono text-2xs text-faint">
            {draft.id} · 版本 v{draft.version}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge tone={lifecycleMeta.tone}>{lifecycleMeta.label}</StatusBadge>
          <StatusBadge tone={draft.source_state === "available" ? "success" : "warning"}>
            {DRAFT_SOURCE_STATE_LABELS[draft.source_state]}
          </StatusBadge>
        </div>
      </div>
      {draft.description ? <p className="text-sm text-body">{draft.description}</p> : null}
      <div className="space-y-1 text-2xs text-faint">
        <p className="break-all">
          <span className="text-body">来源引用 </span>
          <span className="font-mono">
            {draft.source_id} · 版本 {draft.source_version}
          </span>
        </p>
        {draft.source_kind !== null ? (
          <p className="break-all">
            <span className="text-body">来源信息 </span>
            {draft.source_publisher} · {SOURCE_KIND_LABELS[draft.source_kind]} · 保护级别{" "}
            {protectionLabel(draft.source_protection_level)} · 摘要{" "}
            <span className="font-mono">{draft.source_digest}</span>
          </p>
        ) : null}
        {draft.source_state_reason ? (
          <p className="text-warning-text">{draft.source_state_reason}</p>
        ) : null}
      </div>
      {params.length > 0 ? (
        <dl className="grid gap-1.5 text-xs sm:grid-cols-2">
          {params.map(([key, value]) => (
            <div
              key={key}
              className="min-w-0 rounded-md border border-border bg-surface-muted px-2 py-1.5"
            >
              <dt className="break-all font-mono text-2xs text-faint">{key}</dt>
              <dd className="break-all text-body">{String(value)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <McpLifecyclePanel draft={draft} source={source} runtime={runtime} onReload={onReload} />
      <McpAudiencePanel
        draft={draft}
        options={audienceOptions}
        optionsPending={audienceOptionsPending}
        optionsError={audienceOptionsError}
        onReloadOptions={onReloadAudienceOptions}
      />
      <McpSecretPanel draft={draft} source={source} onReload={onReload} />
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-1">
        <span className="text-2xs text-faint">
          最近由 {draft.updated_by || "未知"} 保存于 {fmtMs(draft.updated_at_ms)}
        </span>
        <div className="flex flex-col items-end gap-1">
          {!capability.canEdit && capability.editDisabledReason ? (
            <span className="max-w-[40em] text-2xs text-warning-text">
              {capability.editDisabledReason}
            </span>
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            disabled={!capability.canEdit || editorLocked}
            title={
              editorLocked
                ? "请先核对或完成当前草稿操作，再切换编辑对象。"
                : capability.editDisabledReason || undefined
            }
            onClick={() => onEdit(draft)}
          >
            编辑草稿
          </Button>
        </div>
      </div>
    </article>
  );
}

/** MCP 服务管理页：独立 mcp:manage 入口，覆盖来源目录、草稿、秘密绑定、生命周期与受限受众。 */
export function McpServicesPage() {
  const { can } = usePermissions();
  const allowed = can("mcp:manage");
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [verificationNotice, setVerificationNotice] = useState<McpDraftVerificationNotice | null>(
    null,
  );
  const [stagedLatestDraft, setStagedLatestDraft] = useState<McpServiceDraft | null>(null);
  const [reloading, setReloading] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<PendingEditorSwitch | null>(null);
  const draftWriteLockRef = useRef(false);
  /** 每次编辑会话开始/结束或发起新核对都递增；迟到响应 token 不符只能丢弃。 */
  const reloadGenerationRef = useRef(0);
  const reloadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      reloadGenerationRef.current += 1;
      reloadAbortRef.current?.abort();
    };
  }, []);

  const rawSourceStatus = searchParams.get("source_status");
  const sourceStatus: SourceStatusFilter =
    rawSourceStatus === "available" || rawSourceStatus === "unavailable" ? rawSourceStatus : "all";
  const sourceQuery = searchParams.get("source_q") ?? "";
  const rawDraftStatus = searchParams.get("draft_status");
  const draftStatus: DraftStatusFilter =
    rawDraftStatus && rawDraftStatus in EFFECTIVE_STATE_META
      ? (rawDraftStatus as McpEffectiveState)
      : "all";
  const draftQuery = searchParams.get("draft_q") ?? "";
  const draftSourceFilter = searchParams.get("draft_source") ?? "all";

  const catalogQuery = useQuery({
    queryKey: SOURCES_KEY,
    queryFn: ({ signal }) => controlPlane.mcp.sourceCatalog({ signal }),
    enabled: allowed,
    ...queryOptions.pollOnFocus("fast"),
  });
  const draftsQuery = useQuery({
    queryKey: SERVICES_KEY,
    queryFn: ({ signal }) => controlPlane.mcp.listDrafts({ signal }),
    enabled: allowed,
    ...queryOptions.pollOnFocus("fast"),
  });
  const audienceOptionsQuery = useQuery({
    queryKey: MCP_AUDIENCE_OPTIONS_KEY,
    queryFn: ({ signal }) => controlPlane.mcp.audienceOptions({ signal }),
    enabled: allowed,
  });

  const createMutation = useMutation({
    mutationFn: (body: Parameters<typeof controlPlane.mcp.createDraft>[0]) =>
      controlPlane.mcp.createDraft(body),
  });
  const updateMutation = useMutation({
    mutationFn: (input: { id: string; body: Parameters<typeof controlPlane.mcp.updateDraft>[1] }) =>
      controlPlane.mcp.updateDraft(input.id, input.body),
  });
  const createFeedback = useSaveFeedback(createMutation, { idleButtonLabel: "保存草稿" });
  const updateFeedback = useSaveFeedback(updateMutation, { idleButtonLabel: "保存草稿" });
  const saving = createMutation.isPending || updateMutation.isPending;
  const editorFeedback = editor?.mode === "edit" ? updateFeedback : createFeedback;

  const rawCatalog = catalogQuery.data ?? null;
  const rawDrafts = draftsQuery.data?.items ?? [];
  const rawRuntime = rawCatalog?.runtime ?? null;
  const nowForDeadline = Date.now();
  let nearestDeadline: number | null = null;
  const considerDeadline = (deadline: number | null) => {
    if (deadline === null || deadline <= nowForDeadline) return;
    if (nearestDeadline === null || deadline < nearestDeadline) nearestDeadline = deadline;
  };
  if (rawRuntime) considerDeadline(runtimeObservationDeadline(rawRuntime));
  for (const draft of rawDrafts) {
    if (draft.usable) considerDeadline(observationDeadline(draft.observation));
  }
  const now = useObservationTick(allowed ? nearestDeadline : null);

  if (!allowed) {
    return (
      <div className="space-y-4">
        <PageHeader title="MCP 服务" />
        <div className="grid min-h-40 place-items-center rounded-md border border-border bg-surface px-6 py-10 text-center">
          <div className="space-y-1">
            <p className="text-sm font-medium text-title">没有访问权限</p>
            <p className="text-2xs text-faint">
              当前账号缺少 <span className="font-mono">mcp:manage</span>，不能查看或维护受管 MCP
              来源与服务草稿。
            </p>
          </div>
        </div>
      </div>
    );
  }

  const catalog = rawCatalog;
  const drafts = rawDrafts.map((draft) => withObservationExpiry(draft, now));
  const sources = catalog?.sources ?? [];
  const runtimeExpired = Boolean(
    rawRuntime &&
    rawRuntime.capability_enabled &&
    rawRuntime.available &&
    !runtimeObservationIsFreshAt(rawRuntime, now),
  );
  const runtime: McpRuntimeState | null = rawRuntime
    ? runtimeExpired
      ? {
          ...rawRuntime,
          available: false,
          reason:
            "运行时最近观察已超过新鲜度窗口，暂不能视为可用；请重新加载来源目录核对最新状态。",
        }
      : rawRuntime
    : null;
  const runtimeReady = Boolean(runtime?.capability_enabled && runtime.available);
  const canRegister = runtimeReady && sources.length > 0;
  const runtimeBadgeInfo =
    catalog && runtime
      ? runtimeExpired
        ? { label: "运行时观察已过期", tone: "warning" as const }
        : runtimeBadge({ ...catalog, runtime })
      : null;
  const registerDisabled = !catalog || !canRegister;

  const filteredSources = sources.filter((source) =>
    sourceMatchesFilter(source, sourceQuery, sourceStatus),
  );
  const filteredDrafts = drafts.filter((draft) =>
    draftMatchesFilter(draft, draftQuery, draftStatus, draftSourceFilter),
  );
  const visibleDraftIds = new Set(filteredDrafts.map((draft) => draft.id));
  const draftSourceFilterOptions = Array.from(
    new Map(
      rawDrafts.map((draft) => [
        draftSourceFilterValue(draft),
        draft.source_id + " · 版本 " + draft.source_version,
      ]),
    ).entries(),
  ).sort((left, right) => left[1].localeCompare(right[1]));
  const sourceFilterActive = searchParams.has("source_q") || sourceStatus !== "all";
  const draftFilterActive =
    searchParams.has("draft_q") || draftStatus !== "all" || draftSourceFilter !== "all";

  function updateFilters(changes: Record<string, string | null>) {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(changes)) {
      // Select controls and explicit clear actions use null/"all"; text inputs use
      // updateTextFilter so values such as "all" and an explicitly emptied field stay.
      if (value === null || value === "all") next.delete(key);
      else next.set(key, value);
    }
    setSearchParams(next, { replace: true });
  }

  function updateTextFilter(key: "source_q" | "draft_q", value: string) {
    const next = new URLSearchParams(searchParams);
    // Presence is meaningful: missing = no text constraint, present "" = literal
    // empty substring, present "all" is just the three-character query.
    next.set(key, value);
    setSearchParams(next, { replace: true });
  }

  function newRegistrationBlockReasonNow(atMs: number): string | undefined {
    return registrationGuardReason(rawCatalog, atMs, {
      editorLocked: editorChangeLocked(),
      catalogFailed: catalogQuery.isError,
    });
  }

  /** 放弃/关闭/切换编辑对象时让所有在途核对失效；即使传输层忽略 abort，迟到结果也不能回写。 */
  function invalidatePendingReload() {
    reloadGenerationRef.current += 1;
    reloadAbortRef.current?.abort();
    reloadAbortRef.current = null;
    setReloading(false);
  }

  function clearVerification() {
    setVerificationNotice(null);
    setStagedLatestDraft(null);
  }

  function applyOpenCreate(source?: McpApprovedSource): boolean {
    // This is the single commit point for opening a new-registration form. Both
    // direct clicks and a confirmation queued earlier re-check the same lock and
    // freshness against the actual execution time, not only the render snapshot.
    if (newRegistrationBlockReasonNow(Date.now())) return false;
    invalidatePendingReload();
    const chosen =
      source ?? sources.find((item) => item.availability === "available") ?? sources[0] ?? null;
    createMutation.reset();
    updateMutation.reset();
    setEditor({
      mode: "create",
      initialValues: initialDraftFormValues(chosen),
      editingDraft: null,
    });
    setEditorKey((value) => value + 1);
    setSaveError(null);
    clearVerification();
    return true;
  }

  function applyOpenEdit(draft: McpServiceDraft) {
    invalidatePendingReload();
    const matching =
      sources.find(
        (source) => source.source_id === draft.source_id && source.version === draft.source_version,
      ) ?? null;
    createMutation.reset();
    updateMutation.reset();
    setEditor({
      mode: "edit",
      draftId: draft.id,
      version: draft.version,
      initialValues: initialDraftFormValues(matching, draft),
      editingDraft: draft,
    });
    setEditorKey((value) => value + 1);
    setSaveError(null);
    clearVerification();
  }

  function editorChangeLocked(): boolean {
    return saving || editorFeedback.locked || draftWriteLockRef.current;
  }

  function requestEditorSwitch(next: PendingEditorSwitch) {
    if (editorChangeLocked()) return;
    // Every new-registration path shares the header's fresh runtime eligibility.
    if (next.kind === "create" && newRegistrationBlockReasonNow(Date.now())) return;
    if (isDirty()) {
      setPendingSwitch(next);
      return;
    }
    if (next.kind === "create") applyOpenCreate(next.source);
    else applyOpenEdit(next.draft);
  }

  function openCreate(source?: McpApprovedSource) {
    if (registerDisabled) return;
    requestEditorSwitch({ kind: "create", source });
  }

  function openEdit(draft: McpServiceDraft) {
    requestEditorSwitch({ kind: "edit", draft });
  }

  function confirmEditorSwitch() {
    const pending = pendingSwitch;
    setPendingSwitch(null);
    if (!pending) return;
    if (pending.kind === "create") {
      // The dialog may have stayed open across TTL expiry, a runtime change or
      // a write lock. applyOpenCreate revalidates before touching the dirty editor.
      applyOpenCreate(pending.source);
    } else applyOpenEdit(pending.draft);
  }

  function closeEditor() {
    // 明确放弃/取消是编辑器会话的终点：中止旧核对并递增 generation，迟到响应只能被丢弃。
    invalidatePendingReload();
    setEditor(null);
    setSaveError(null);
    clearVerification();
  }

  /** 只在用户显式点击后采用核对时暂存的服务器版本，重挂表单并把基线推进到该版本。 */
  function adoptStagedLatest() {
    const latest = stagedLatestDraft;
    if (!editor || editor.mode !== "edit" || !latest || editor.draftId !== latest.id) return;
    const matching =
      sources.find(
        (source) =>
          source.source_id === latest.source_id && source.version === latest.source_version,
      ) ?? null;
    createMutation.reset();
    updateMutation.reset();
    setEditor({
      mode: "edit",
      draftId: latest.id,
      version: latest.version,
      initialValues: initialDraftFormValues(matching, latest),
      editingDraft: latest,
    });
    setEditorKey((value) => value + 1);
    setSaveError(null);
    clearVerification();
  }

  async function reloadServiceLists(): Promise<void> {
    await Promise.all([
      queryClient.refetchQueries({ queryKey: SOURCES_KEY }, { throwOnError: true }),
      queryClient.refetchQueries({ queryKey: SERVICES_KEY }, { throwOnError: true }),
    ]);
  }

  async function reloadAfterConflict() {
    if (!editor || reloading) return;
    const requestedEditor = editor;
    const wasUncertain = isUncertainWriteError(editorFeedback.error);
    reloadAbortRef.current?.abort();
    const requestGeneration = reloadGenerationRef.current + 1;
    reloadGenerationRef.current = requestGeneration;
    const controller = new AbortController();
    reloadAbortRef.current = controller;
    const requestIsCurrent = () =>
      reloadGenerationRef.current === requestGeneration && !controller.signal.aborted;
    setReloading(true);
    clearVerification();
    try {
      const latestCatalog = await controlPlane.mcp.sourceCatalog({ signal: controller.signal });
      // 取消/关闭/切换后即使传输层忽略 signal 才返回，也必须在任何缓存/编辑器写入前丢弃。
      if (!requestIsCurrent()) return;
      queryClient.setQueryData(SOURCES_KEY, latestCatalog);
      const latestDrafts = await controlPlane.mcp.listDrafts({ signal: controller.signal });
      if (!requestIsCurrent()) return;
      queryClient.setQueryData(SERVICES_KEY, latestDrafts);
      if (requestedEditor.mode === "edit") {
        const latest = latestDrafts.items.find((item) => item.id === requestedEditor.draftId);
        const outcome = uncertainDraftVerifyOutcome(
          wasUncertain,
          requestedEditor.version,
          latest?.version ?? null,
        );
        if (outcome === "preserve-server-missing") {
          setVerificationNotice({
            title: "核对完成：服务器上未找到该草稿，本地草稿仍保留",
            detail:
              "服务器草稿列表已没有这个草稿（可能已被删除）。页面仍保留你的本地草稿，没有自动关闭、覆盖或重放请求；可复制内容后取消并放弃本地编辑，再次保存可能被服务器拒绝。",
          });
          setSaveError(null);
          return;
        }
        if (!latest) {
          // 只有明确冲突后的普通刷新才会走这里；不确定写已在上方保留。
          closeEditor();
          return;
        }
        if (outcome === "preserve-server-current") {
          // 服务器仍是打开编辑时的版本：本次写入未落库。保留同一表单实例与
          // 本地 dirty 基线，让 verify 成功后只解锁，不重挂、不丢掉用户输入。
          setEditor((prev) =>
            prev?.mode === "edit" && prev.draftId === latest.id
              ? { ...prev, editingDraft: latest }
              : prev,
          );
          setStagedLatestDraft(null);
          setVerificationNotice({
            title: "核对完成：服务器仍是旧版本",
            detail: `服务器草稿仍为版本 v${latest.version}，未写入本次保存。你的未保存草稿已保留，锁定已解除且不会自动重放请求；可继续修改后再次保存，或取消并显式放弃修改。`,
          });
          setSaveError(null);
          return;
        }
        if (outcome === "preserve-server-advanced") {
          // 版本前进不等于本次保存生效（可能只是另一位管理员/另一标签页先保存）。
          // 保留同一表单、本地输入与旧基线，暂存服务器最新快照供人工对照；绝不重挂替换。
          const matching =
            latestCatalog.sources.find(
              (source) =>
                source.source_id === latest.source_id && source.version === latest.source_version,
            ) ?? null;
          const serverValues = initialDraftFormValues(matching, latest);
          setEditor((prev) =>
            prev?.mode === "edit" && prev.draftId === latest.id
              ? { ...prev, editingDraft: latest }
              : prev,
          );
          setStagedLatestDraft(latest);
          setVerificationNotice({
            title: "核对完成：服务器已有较新版本，本地草稿仍保留",
            detail: `服务器草稿已从打开编辑时的 v${requestedEditor.version ?? "?"} 变为 v${latest.version}，但这不能证明本次写入已落库，也不代表 v${latest.version} 包含你的修改。页面仍保留你的未保存草稿、未重挂表单、不会自动重放请求。请对照下方服务器最新只读快照，显式选择保留本地继续编辑，或放弃本地并采用服务器最新。`,
            server: { version: latest.version, values: serverValues },
          });
          setSaveError(null);
          return;
        }
        // 普通版本冲突/明确点击「加载最新内容」：才允许替换编辑器基线。
        const matching =
          latestCatalog.sources.find(
            (source) =>
              source.source_id === latest.source_id && source.version === latest.source_version,
          ) ?? null;
        setEditor({
          mode: "edit",
          draftId: latest.id,
          version: latest.version,
          initialValues: initialDraftFormValues(matching, latest),
          editingDraft: latest,
        });
        setEditorKey((value) => value + 1);
      } else if (wasUncertain) {
        setVerificationNotice({
          title: "核对完成：新建结果仍需确认",
          detail:
            "已重新读取服务器草稿列表；页面不会自动把列表中的记录当作本次写入，也不会重放请求。你的填写仍保留，请先核对上方是否已生成目标草稿，再决定保存或取消。",
        });
      }
      setSaveError(null);
    } catch (error) {
      const aborted =
        error instanceof DOMException
          ? error.name === "AbortError"
          : error instanceof Error && error.name === "AbortError";
      if (!requestIsCurrent() || aborted) return;
      throw error;
    } finally {
      if (reloadGenerationRef.current === requestGeneration) {
        reloadAbortRef.current = null;
        setReloading(false);
      }
    }
  }

  function submit(values: McpDraftFormValues) {
    if (!editor || editorChangeLocked()) return;
    // Latch synchronously before validation/mutation: a second submit event in
    // the same tick must not reach the network before pending UI is rendered.
    draftWriteLockRef.current = true;
    try {
      submitDraftWithLock(values);
    } catch (error) {
      draftWriteLockRef.current = false;
      throw error;
    }
  }

  function submitDraftWithLock(values: McpDraftFormValues) {
    if (!editor) return;
    setSaveError(null);
    clearVerification();
    const source = sources.find((item) => sourceKeyOf(item) === values.sourceKey) ?? null;
    let payload: ReturnType<typeof buildDraftPayload> | null = null;
    if (values.preservedDraft) {
      // Offline edit: the form never resolves a template in this mode, so submit
      // the exact stored source/version/params rather than re-derived defaults.
      try {
        payload = buildDraftPayload(values, null);
      } catch {
        payload = null;
      }
    } else if (source) {
      payload = buildDraftPayload(values, source);
    } else if (
      editor.mode === "edit" &&
      editor.editingDraft &&
      values.sourceKey === editor.initialValues.sourceKey &&
      JSON.stringify(values.params) === JSON.stringify(editor.initialValues.params)
    ) {
      // The editor opened while the template was available, then the catalog
      // became unavailable/revoked before submit. Metadata-only rows may keep
      // their already validated source coordinates and stored params verbatim.
      payload = {
        name: values.name.trim(),
        description: values.description.trim(),
        source_id: editor.editingDraft.source_id,
        source_version: editor.editingDraft.source_version,
        params: { ...editor.editingDraft.params },
      };
    }
    if (!payload) {
      setSaveError(
        new ApiError(
          422,
          "VALIDATION_ERROR",
          "当前没有已验证的批准来源；请重新选择当前运行时批准目录中的来源版本，或仅修改已有草稿的名称与说明",
          "",
          {
            errors: [
              "source_id：当前没有已验证的批准来源；请重新选择当前运行时批准目录中的来源版本",
            ],
            field_errors: {
              source_id: "请重新选择当前运行时批准目录中的来源版本，或仅修改已有草稿的名称与说明",
            },
          },
        ),
      );
      draftWriteLockRef.current = false;
      return;
    }
    if (editor.mode === "create") {
      createMutation.mutate(payload, {
        onSuccess: (saved) => {
          queryClient.setQueryData<{ items: McpServiceDraft[]; total: number }>(
            SERVICES_KEY,
            (previous) => {
              const existing = previous?.items.filter((item) => item.id !== saved.id) ?? [];
              const items = [...existing, saved];
              return { items, total: items.length };
            },
          );
          void queryClient.invalidateQueries({ queryKey: SERVICES_KEY });
          toast.success("已登记服务草稿（默认停用）");
          closeEditor();
        },
        onSettled: () => {
          draftWriteLockRef.current = false;
        },
      });
      return;
    }
    updateMutation.mutate(
      {
        id: editor.draftId ?? "",
        body: { version: editor.version ?? 1, ...payload },
      },
      {
        onSuccess: (saved) => {
          queryClient.setQueryData<{ items: McpServiceDraft[]; total: number }>(
            SERVICES_KEY,
            (previous) => {
              const existing = previous?.items ?? [];
              const items = existing.some((item) => item.id === saved.id)
                ? existing.map((item) => (item.id === saved.id ? saved : item))
                : [...existing, saved];
              return { items, total: items.length };
            },
          );
          void queryClient.invalidateQueries({ queryKey: SERVICES_KEY });
          toast.success(
            saved.source_state === "available"
              ? "服务草稿已保存（仍为停用）"
              : "服务草稿名称/说明已保存（来源暂不可验证，仍为停用且不可用）",
          );
          closeEditor();
        },
        onSettled: () => {
          draftWriteLockRef.current = false;
        },
      },
    );
  }

  const switchingLocked = editorChangeLocked();
  const registrationBlockedReason = registrationGuardReason(rawCatalog, now, {
    editorLocked: switchingLocked,
    catalogFailed: catalogQuery.isError,
  });
  return (
    <div className="space-y-4">
      <PageHeader
        title="MCP 服务"
        primaryAction={
          <Button
            variant="primary"
            onClick={() => openCreate()}
            disabled={registrationBlockedReason !== undefined}
            title={registrationBlockedReason}
            aria-describedby={registrationBlockedReason ? "mcp-register-blocked-reason" : undefined}
          >
            登记服务草稿
          </Button>
        }
      />
      {registrationBlockedReason ? (
        <p
          id="mcp-register-blocked-reason"
          role="status"
          data-mcp-register-reason="page"
          className="max-w-[40em] text-xs text-warning-text"
        >
          {registrationBlockedReason}
        </p>
      ) : null}
      <p className="max-w-[40em] text-sm text-body">
        从受控运行时已批准的来源登记 MCP
        服务草稿，并为模板声明的秘密槽位设置、替换或撤销只写不读的凭据。新登记默认停用；已有草稿在来源暂不可验证时仍可修改名称与说明，保存时原样保留已校验的来源、版本与参数，但继续停用、不可用，且在模板重新校验前不能启用。只有来源仍获批、模板必填参数与秘密绑定齐全且运行时对当前版本报告新鲜就绪后才能启用。停用立即生效，清理未完成时显示“已停用，待清理”。管理员可为每个服务查看实际受众并修改开放范围：默认所有活跃登录账号（含内置客户、分销商、管理员），也可收窄为指定角色和/或用户（并集，空清单无人获准）；“恢复默认”仅修改受众草稿，仍需点击“保存受众”才生效。本页仍不提供最终用户目录或工具调用入口；秘密值不会进入网关策略、配置版本或审计详情。
      </p>

      {!catalog && catalogQuery.isPending && !catalogQuery.isError ? (
        <Card size="compact">
          <CardContent className="space-y-2 pt-4">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-full max-w-xl" />
          </CardContent>
        </Card>
      ) : !catalog ? (
        <Alert variant="danger" data-mcp-initial-error="sources">
          <AlertTitle>暂时无法读取受控运行时来源目录</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>
              {catalogQuery.error instanceof Error ? catalogQuery.error.message : "请稍后重试。"}
            </p>
            <Button variant="secondary" size="sm" onClick={() => void catalogQuery.refetch()}>
              重新加载来源
            </Button>
          </AlertDescription>
        </Alert>
      ) : runtime && runtimeBadgeInfo ? (
        <Card size="compact">
          <CardHeader className="gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>受控运行时</CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone={runtimeBadgeInfo.tone}>{runtimeBadgeInfo.label}</StatusBadge>
                <Badge>{runtime.runtime_id}</Badge>
              </div>
            </div>
            <CardDescription className="max-w-[40em] break-words text-body">
              {runtime.reason}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {catalogQuery.isError ? (
              <Alert variant="warning" data-mcp-stale-notice="runtime">
                <AlertTitle>刷新失败，以下运行时与来源可能已过期</AlertTitle>
                <AlertDescription className="space-y-2">
                  <p>
                    {catalogQuery.error instanceof Error
                      ? catalogQuery.error.message
                      : "最新来源目录读取失败。"}
                    ；已保留上一次成功结果，但不会把过期观察当作当前可用，所有写入仍由后端实时校验。
                  </p>
                  <Button variant="secondary" size="sm" onClick={() => void catalogQuery.refetch()}>
                    重试刷新来源目录
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}
            {runtimeExpired ? (
              <Alert variant="warning">
                <AlertTitle>运行时观察已过期</AlertTitle>
                <AlertDescription>
                  最近一次运行时观察已超过有效期，到点即不再视为可用；在重新取得可信报告前不能登记新草稿，也不会把旧报告展示为当前就绪。已有草稿仍可打开并仅修改名称与说明。
                </AlertDescription>
              </Alert>
            ) : !runtime.capability_enabled || !runtime.available ? (
              <Alert variant="warning">
                <AlertTitle>
                  {runtime.capability_enabled ? "受控运行时暂不可用" : "受控运行时未启用"}
                </AlertTitle>
                <AlertDescription>
                  在受控运行时提供当前已批准来源目录之前，不能登记引用来源的新草稿；已有草稿仍可打开编辑名称与说明（来源暂不可验证时原来源、版本与参数保持不变），不会因此获得启用资格，也不会被当作可调用服务。
                </AlertDescription>
              </Alert>
            ) : runtime.simulated ? (
              <Alert variant="info">
                <AlertTitle>当前为本地模拟假运行时</AlertTitle>
                <AlertDescription>
                  仅用于测试与本地演示来源目录和草稿流程，不会启动本机程序或连接远端 MCP 服务。
                </AlertDescription>
              </Alert>
            ) : null}
            <p className="text-2xs text-faint">
              最近观察：
              {rawRuntime && rawRuntime.observed_at_ms > 0
                ? fmtMs(rawRuntime.observed_at_ms)
                : "尚未观察"}
              ；运行时就绪观察仅在有效期内视为当前可用。目录观察变化不会记为管理员草稿版本冲突。
            </p>
          </CardContent>
        </Card>
      ) : null}

      {editor ? (
        <McpDraftForm
          key={editorKey}
          mode={editor.mode}
          sources={sources}
          initialValues={editor.initialValues}
          editingDraft={editor.editingDraft}
          saving={saving}
          error={saveError ?? editorFeedback.error}
          writeLocked={editorFeedback.locked}
          verifying={editorFeedback.verifying}
          reloadError={editorFeedback.reloadError}
          reloading={reloading || editorFeedback.verifying}
          verificationNotice={verificationNotice}
          onAdoptLatest={stagedLatestDraft ? adoptStagedLatest : undefined}
          onKeepLocal={clearVerification}
          onReload={() => {
            void editorFeedback.verify(reloadAfterConflict);
          }}
          onSubmit={submit}
          onCancel={closeEditor}
        />
      ) : null}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>已批准来源</CardTitle>
            {catalog && runtimeReady ? (
              <Badge>
                {sourceFilterActive
                  ? filteredSources.length + " / " + sources.length
                  : sources.length}{" "}
                个
              </Badge>
            ) : null}
          </div>
          <CardDescription className="max-w-[40em]">
            受控运行时当前发布的来源目录。只能引用这里的批准版本；已撤销或未批准的版本不会被接受。筛选只影响下方列表，不会丢弃正在编辑的草稿或隐藏的已有草稿。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!catalog && catalogQuery.isPending && !catalogQuery.isError ? (
            <div className="grid gap-3 md:grid-cols-2">
              <Skeleton className="h-48 w-full" />
              <Skeleton className="h-48 w-full" />
            </div>
          ) : !catalog ? (
            <Empty
              data-mcp-initial-error="sources-empty"
              title="来源目录暂时不可读"
              description="请重新加载受控运行时来源目录；已有草稿仍在下方向管理员列出，仍可打开已有草稿编辑名称与说明。"
              action={
                <Button variant="secondary" size="sm" onClick={() => void catalogQuery.refetch()}>
                  重试读取来源
                </Button>
              }
            />
          ) : (
            <>
              {catalogQuery.isError ? (
                <Alert variant="warning" data-mcp-stale-notice="sources">
                  <AlertTitle>来源列表刷新失败，以下内容可能已过期</AlertTitle>
                  <AlertDescription className="space-y-2">
                    <p>
                      {catalogQuery.error instanceof Error
                        ? catalogQuery.error.message
                        : "最新来源目录读取失败。"}
                      ；旧列表继续展示，登记时后端仍按实时批准目录校验。
                    </p>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void catalogQuery.refetch()}
                    >
                      重试刷新来源列表
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : null}
              {sources.length === 0 ? (
                <Empty
                  title={runtimeReady ? "还没有已批准来源" : "暂无已批准来源"}
                  description={
                    runtimeReady
                      ? "受控运行时还没有发布任何已批准来源；请先在运行时管理侧批准来源版本。"
                      : runtime?.reason || "受控运行时未启用或暂不可用，无法读取已批准来源目录。"
                  }
                />
              ) : (
                <>
                  <div
                    className="grid grid-cols-2 gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]"
                    data-mcp-filters="sources"
                  >
                    <Field className="col-span-2 sm:col-span-1">
                      <FieldLabel htmlFor="mcp-source-filter-text">文本筛选已批准来源</FieldLabel>
                      <Input
                        id="mcp-source-filter-text"
                        value={sourceQuery}
                        onChange={(event) => updateTextFilter("source_q", event.target.value)}
                        placeholder="按来源 ID、发布者、版本或摘要筛选"
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="mcp-source-filter-status">来源状态筛选</FieldLabel>
                      <Select
                        value={sourceStatus}
                        onValueChange={(value) => updateFilters({ source_status: value })}
                      >
                        <SelectTrigger id="mcp-source-filter-status" aria-label="按来源状态筛选">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {SOURCE_STATUS_OPTIONS.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                  </div>
                  {sourceFilterActive ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-faint">
                      <span>
                        显示 {filteredSources.length} / 共 {sources.length}{" "}
                        个来源；筛选只改变可见列表。
                      </span>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => updateFilters({ source_q: null, source_status: null })}
                      >
                        清除来源筛选
                      </Button>
                    </div>
                  ) : null}
                  {filteredSources.length === 0 ? (
                    <Empty
                      data-mcp-empty="sources-no-match"
                      title="没有匹配的来源"
                      description="当前来源筛选条件没有匹配项；已批准来源仍然存在，请调整文本或状态筛选。"
                      action={
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => updateFilters({ source_q: null, source_status: null })}
                        >
                          清除来源筛选
                        </Button>
                      }
                    />
                  ) : (
                    <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
                      {filteredSources.map((source) => (
                        <SourceCard
                          key={sourceKeyOf(source)}
                          source={source}
                          onRegister={openCreate}
                          disabled={registrationBlockedReason !== undefined}
                          disabledReason={registrationBlockedReason}
                        />
                      ))}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>服务草稿</CardTitle>
            {draftsQuery.data ? (
              <Badge>
                {draftFilterActive ? filteredDrafts.length + " / " + drafts.length : drafts.length}{" "}
                个
              </Badge>
            ) : null}
          </div>
          <CardDescription className="max-w-[40em]">
            新登记默认停用；本页维护来源引用、模板允许的非敏感参数、只写不读的秘密绑定、服务生命周期与受众开放范围。启用、停用、清理、删除与受众修改均由后端校验版本并写审计；受众修改不会重启运行时、重新注入秘密或改变其他服务，不提供最终用户目录或工具调用入口。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {!draftsQuery.data && draftsQuery.isPending && !draftsQuery.isError ? (
            <div className="grid gap-3 md:grid-cols-2">
              <Skeleton className="h-36 w-full" />
              <Skeleton className="h-36 w-full" />
            </div>
          ) : !draftsQuery.data ? (
            <Alert variant="danger" data-mcp-initial-error="drafts">
              <AlertTitle>暂时无法读取服务草稿</AlertTitle>
              <AlertDescription className="space-y-2">
                <p>
                  {draftsQuery.error instanceof Error ? draftsQuery.error.message : "请稍后重试。"}
                </p>
                <Button variant="secondary" size="sm" onClick={() => void draftsQuery.refetch()}>
                  重新加载草稿
                </Button>
              </AlertDescription>
            </Alert>
          ) : (
            <>
              {draftsQuery.isError ? (
                <Alert variant="warning" data-mcp-stale-notice="drafts">
                  <AlertTitle>刷新失败，以下服务草稿可能已过期</AlertTitle>
                  <AlertDescription className="space-y-2">
                    <p>
                      {draftsQuery.error instanceof Error
                        ? draftsQuery.error.message
                        : "最新服务草稿读取失败。"}
                      ；旧列表与编辑中的输入仍保留。列表可能未反映其他管理员的改动，写入仍以后端版本校验为准。
                    </p>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void draftsQuery.refetch()}
                    >
                      重试刷新草稿列表
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : null}
              {rawDrafts.length === 0 ? (
                <Empty
                  title="还没有服务草稿"
                  description={
                    canRegister
                      ? "从上方已批准来源选择版本，填写模板允许的非敏感参数后保存默认停用草稿。"
                      : "受控运行时未启用、观察已过期或暂不可用，暂时不能登记引用来源的新草稿；已有草稿仍可打开查看或仅修改名称与说明。"
                  }
                />
              ) : (
                <>
                  <div
                    className="grid grid-cols-2 gap-3 sm:grid-cols-[minmax(15rem,1fr)_10rem_10rem]"
                    data-mcp-filters="drafts"
                  >
                    <Field className="col-span-2 sm:col-span-1">
                      <FieldLabel htmlFor="mcp-draft-filter-text">文本筛选服务草稿</FieldLabel>
                      <Input
                        id="mcp-draft-filter-text"
                        value={draftQuery}
                        onChange={(event) => updateTextFilter("draft_q", event.target.value)}
                        placeholder="按名称、ID、说明、来源或参数筛选"
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="mcp-draft-filter-status">服务状态筛选</FieldLabel>
                      <Select
                        value={draftStatus}
                        onValueChange={(value) => updateFilters({ draft_status: value })}
                      >
                        <SelectTrigger
                          id="mcp-draft-filter-status"
                          aria-label="按服务生命周期状态筛选"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {DRAFT_STATUS_OPTIONS.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="mcp-draft-filter-source">来源筛选</FieldLabel>
                      <Select
                        value={draftSourceFilter}
                        onValueChange={(value) => updateFilters({ draft_source: value })}
                      >
                        <SelectTrigger id="mcp-draft-filter-source" aria-label="按草稿来源引用筛选">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">全部来源引用</SelectItem>
                          {draftSourceFilterOptions.map(([value, label]) => (
                            <SelectItem key={value} value={value}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                  </div>
                  {draftFilterActive ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-2xs text-faint">
                      <span>
                        显示 {filteredDrafts.length} / 共 {drafts.length}{" "}
                        个草稿；筛选只隐藏不匹配卡片、不卸载卡片，不关闭编辑器，也不丢弃秘密/受众草稿或清除待核对状态，不改变服务状态。
                      </span>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() =>
                          updateFilters({ draft_q: null, draft_status: null, draft_source: null })
                        }
                      >
                        清除服务筛选
                      </Button>
                    </div>
                  ) : null}
                  {filteredDrafts.length === 0 ? (
                    <Empty
                      data-mcp-empty="drafts-no-match"
                      title="没有匹配的服务草稿"
                      description="当前文本、状态或来源筛选没有匹配项；已有服务草稿并未被删除，请调整筛选条件。"
                      action={
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            updateFilters({ draft_q: null, draft_status: null, draft_source: null })
                          }
                        >
                          清除服务筛选
                        </Button>
                      }
                    />
                  ) : null}
                  <div className="grid gap-3 md:grid-cols-2">
                    {drafts.map((draft) => (
                      <DraftCard
                        key={draft.id}
                        hidden={!visibleDraftIds.has(draft.id)}
                        draft={draft}
                        runtime={runtime}
                        source={
                          sources.find(
                            (source) =>
                              source.source_id === draft.source_id &&
                              source.version === draft.source_version,
                          ) ?? null
                        }
                        audienceOptions={audienceOptionsQuery.data ?? null}
                        audienceOptionsPending={audienceOptionsQuery.isPending}
                        audienceOptionsError={
                          audienceOptionsQuery.isError ? audienceOptionsQuery.error : null
                        }
                        onReloadAudienceOptions={() => {
                          void audienceOptionsQuery.refetch();
                        }}
                        onEdit={openEdit}
                        onReload={reloadServiceLists}
                        editorLocked={switchingLocked}
                      />
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {pendingSwitch ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setPendingSwitch(null);
          }}
          title="切换上方草稿编辑对象？"
          description="页面仍有未保存或待核对的修改。切换只会替换上方草稿表单并丢弃其中的未保存内容；下方各草稿卡片的秘密输入、受众草稿及待核对状态会继续保留，已保存的服务不会改变。"
          confirmLabel="切换编辑对象"
          destructive
          onConfirm={confirmEditorSwitch}
        />
      ) : null}
    </div>
  );
}
