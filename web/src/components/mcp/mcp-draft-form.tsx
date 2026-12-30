import { useState } from "react";

import type {
  McpApprovedSource,
  McpParamSpec,
  McpServiceDraft,
} from "@/lib/control-plane/operations/mcp";
import { ApiError, conflictNoticeOf } from "@/lib/control-plane/errors";
import { isUncertainWriteError } from "@/lib/control-plane/errors";
import { SAVE_UNCERTAIN_TEXT, uncertainWriteTitle } from "@/lib/save-feedback";
import { useDirtyGuard } from "@/lib/use-dirty-guard";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  RequiredFieldsNote,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

import {
  defaultParamValues,
  draftSnapshotDiffFields,
  paramValuesFromStored,
  sourceKeyOf,
  type McpDraftFormValues,
} from "./draft-form-values";
import { PARAM_KIND_LABELS, paramHint } from "./labels";

export interface McpDraftVerificationNotice {
  title: string;
  detail: string;
  /** 核对时服务端已前进、与本地草稿同时存在的只读快照；绝不自动写回表单。 */
  server?: { version: number; values: McpDraftFormValues };
}

export interface McpDraftFormProps {
  mode: "create" | "edit";
  sources: McpApprovedSource[];
  initialValues: McpDraftFormValues;
  editingDraft?: McpServiceDraft | null;
  saving: boolean;
  error: unknown;
  writeLocked?: boolean;
  verifying?: boolean;
  reloadError?: string | null;
  reloading?: boolean;
  /** 核对后的服务器结论；保留本地并展示服务器最新快照，由用户显式决定是否替换。 */
  verificationNotice?: McpDraftVerificationNotice | null;
  /** 仅由用户点击「放弃本地草稿并采用服务器最新」触发；父级已暂存核对时的最新版本。 */
  onAdoptLatest?: () => void;
  /** 仅收起说明，保留当前同一表单、输入与旧基线。 */
  onKeepLocal?: () => void;
  onReload?: () => void;
  onSubmit: (values: McpDraftFormValues) => void;
  onCancel: () => void;
}

function fieldErrorsOf(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  const structured = error.details.field_errors;
  if (structured && typeof structured === "object" && !Array.isArray(structured)) {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(structured)) {
      if (typeof value === "string" && value !== "") result[key] = value;
    }
    return result;
  }
  const result: Record<string, string> = {};
  for (const line of error.errorLines()) {
    const index = line.indexOf("：");
    if (index > 0) {
      const field = line.slice(0, index).trim();
      const reason = line.slice(index + 1).trim();
      if (field !== "" && reason !== "") result[field] = reason;
    }
  }
  return result;
}

function SourceLabel({ source }: { source: McpApprovedSource }) {
  return (
    <span className="flex flex-col items-start gap-0.5 whitespace-normal text-left">
      <span className="font-medium text-title">{source.source_id}</span>
      <span className="text-2xs text-faint">
        {source.publisher} · 版本 {source.version}
      </span>
    </span>
  );
}

function SecretSlots({ source }: { source: McpApprovedSource }) {
  return (
    <div className="space-y-2 rounded-md border border-border bg-surface-muted p-3">
      <div>
        <h4 className="text-sm font-semibold text-title">所需秘密槽位</h4>
        <p className="text-2xs text-faint">
          这里只展示来源声明的秘密槽位名称与格式约束；秘密值请在保存草稿后通过服务卡片的秘密绑定单独设置，本表单不接收也不回填秘密值。
        </p>
      </div>
      {source.secret_slots.length === 0 ? (
        <p className="text-sm text-body">该来源未声明秘密槽位。</p>
      ) : (
        <ul className="space-y-1.5">
          {source.secret_slots.map((slot) => (
            <li key={slot.key} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
              <span className="font-medium text-title">{slot.label}</span>
              <span className="font-mono text-2xs text-faint">{slot.key}</span>
              <span className="text-2xs text-faint">
                {slot.required ? "必填" : "可选"} · 格式 {slot.format}
                {slot.min_length !== null || slot.max_length !== null
                  ? " · 长度 " + (slot.min_length ?? "不限") + " 至 " + (slot.max_length ?? "不限")
                  : ""}
              </span>
              {slot.description ? (
                <span className="w-full text-2xs text-faint">{slot.description}</span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ParamControl({
  spec,
  value,
  error,
  disabled,
  onChange,
}: {
  spec: McpParamSpec;
  value: string | boolean | undefined;
  error: string | undefined;
  disabled: boolean;
  onChange: (value: string | boolean) => void;
}) {
  const id = "mcp-param-" + spec.key;
  const errorId = id + "-error";
  const ariaDescribedBy = error ? errorId : undefined;
  const invalid = error ? true : undefined;
  return (
    <Field required={spec.required} data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>
        <span>{spec.label}</span>
        <span className="font-mono text-2xs font-normal text-faint">{spec.key}</span>
        <span className="text-2xs font-normal text-faint">· {PARAM_KIND_LABELS[spec.kind]}</span>
      </FieldLabel>
      {spec.kind === "boolean" ? (
        <div className="flex min-h-9 items-center gap-2">
          <Checkbox
            id={id}
            checked={value === true}
            onCheckedChange={(checked) => onChange(checked === true)}
            disabled={disabled}
            aria-invalid={invalid}
            aria-describedby={ariaDescribedBy}
          />
          <span className="text-sm text-body">{value === true ? "是" : "否"}</span>
        </div>
      ) : spec.kind === "enum" ? (
        <Select
          value={typeof value === "string" && value !== "" ? value : undefined}
          onValueChange={(next) => onChange(next)}
          disabled={disabled}
        >
          <SelectTrigger id={id} aria-invalid={invalid} aria-describedby={ariaDescribedBy}>
            <SelectValue placeholder={"选择" + spec.label} />
          </SelectTrigger>
          <SelectContent>
            {spec.choices.map((choice) => (
              <SelectItem key={choice} value={choice}>
                {choice}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Input
          id={id}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value)}
          inputMode={spec.kind === "integer" ? "numeric" : undefined}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          aria-invalid={invalid}
          aria-describedby={ariaDescribedBy}
          className={spec.kind === "integer" ? "font-mono tnum" : undefined}
        />
      )}
      <FieldDescription>{paramHint(spec)}</FieldDescription>
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </Field>
  );
}

export function McpDraftForm({
  mode,
  sources,
  initialValues,
  editingDraft,
  saving,
  error,
  writeLocked,
  verifying = false,
  reloadError = null,
  reloading = false,
  verificationNotice = null,
  onAdoptLatest,
  onKeepLocal,
  onReload,
  onSubmit,
  onCancel,
}: McpDraftFormProps) {
  const [values, setValues] = useState<McpDraftFormValues>(initialValues);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // An offline edit stays in read-only preserved-params mode until the operator
  // explicitly selects a currently approved source version again. A background
  // catalog recovery must not silently swap the form to defaults or drop params.
  const preservedMode = Boolean(values.preservedDraft);
  const selectedSource = preservedMode
    ? null
    : (sources.find((source) => sourceKeyOf(source) === values.sourceKey) ?? null);
  const conflict = conflictNoticeOf(error);
  const fieldErrors = fieldErrorsOf(error);
  const duplicateName =
    conflict?.kind === "duplicate" && conflict.field === "name" ? conflict.message : undefined;
  const nameError = fieldErrors.name ?? duplicateName;
  const descriptionError = fieldErrors.description;
  const sourceError = fieldErrors.source_id ?? fieldErrors.source_version;
  const errorLines = error instanceof ApiError ? error.errorLines() : [];
  const renderedFields = new Set<string>(["name", "description", "source_id", "source_version"]);
  if (selectedSource) {
    for (const spec of selectedSource.param_schema) renderedFields.add("params." + spec.key);
  }
  const unhandledLines = errorLines.filter((line) => {
    const index = line.indexOf("：");
    const field = index > 0 ? line.slice(0, index).trim() : "";
    return field === "" || !renderedFields.has(field);
  });
  const generalMessage =
    error === null || error === undefined
      ? ""
      : error instanceof ApiError
        ? error.message
        : error instanceof Error
          ? error.message
          : String(error);
  const dirty = JSON.stringify(values) !== JSON.stringify(initialValues);
  const verificationDiff = verificationNotice?.server
    ? draftSnapshotDiffFields(values, verificationNotice.server.values)
    : [];
  const verificationServerParams = verificationNotice?.server
    ? Object.entries(
        verificationNotice.server.values.preservedDraft
          ? verificationNotice.server.values.preservedDraft.params
          : verificationNotice.server.values.params,
      )
    : [];
  useDirtyGuard(dirty, "有尚未保存的 MCP 服务草稿修改；离开会丢失这些修改。");
  const uncertain = isUncertainWriteError(error);
  const lockedByWrite = writeLocked ?? uncertain;
  const controlsLocked = saving || lockedByWrite;
  const staleDraftSource =
    editingDraft !== undefined &&
    editingDraft !== null &&
    !sources.some(
      (source) =>
        source.source_id === editingDraft.source_id &&
        source.version === editingDraft.source_version,
    );
  const preservedSourceRestored = Boolean(
    values.preservedDraft &&
    sources.some(
      (source) =>
        source.source_id === values.preservedDraft?.source_id &&
        source.version === values.preservedDraft?.source_version,
    ),
  );

  function updateParam(key: string, value: string | boolean) {
    if (controlsLocked) return;
    setValues((previous) => ({ ...previous, params: { ...previous.params, [key]: value } }));
  }

  function handleSourceChange(nextKey: string) {
    if (controlsLocked) return;
    const next = sources.find((source) => sourceKeyOf(source) === nextKey) ?? null;
    setValues((previous) => ({
      ...previous,
      sourceKey: nextKey,
      params: next
        ? previous.preservedDraft &&
          next.source_id === previous.preservedDraft.source_id &&
          next.version === previous.preservedDraft.source_version
          ? paramValuesFromStored(next, previous.preservedDraft.params)
          : defaultParamValues(next)
        : {},
      preservedDraft: undefined,
    }));
  }

  function requestCancel() {
    if (dirty) setConfirmDiscard(true);
    else onCancel();
  }

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!controlsLocked) onSubmit(values);
      }}
    >
      <Card className="overflow-visible">
        <CardHeader>
          <CardTitle>{mode === "edit" ? "编辑服务草稿" : "登记服务草稿"}</CardTitle>
          <CardDescription className="max-w-[40em]">
            新登记只能从受控运行时当前批准的来源目录选择版本，并填写该来源模板声明的非敏感参数。已有草稿在来源暂不可验证时仍可修改名称与说明，原来源、版本与参数保持不变。保存后仍是默认停用的草稿，不会启用或调用服务。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {uncertain ? (
            <Alert variant="warning" data-mcp-draft-uncertain="">
              <AlertTitle>{uncertainWriteTitle(error)}</AlertTitle>
              <AlertDescription className="space-y-2">
                <p>{SAVE_UNCERTAIN_TEXT}</p>
                <p>
                  已锁定再次保存，核对完成前不会自动重试；当前填写的名称、说明与参数仍保留但暂时不可编辑，请先刷新核对取得最新草稿状态。
                </p>
                {reloadError ? (
                  <p className="text-2xs">
                    核对失败：{reloadError}。当前输入仍保留，保存保持锁定，请再次重试。
                  </p>
                ) : null}
                {onReload ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={verifying}
                    loadingLabel="核对中…"
                    onClick={() => onReload()}
                  >
                    刷新核对
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : conflict ? (
            <ConflictNotice error={error} onReload={onReload} reloading={reloading} />
          ) : generalMessage !== "" ? (
            <Alert variant="danger">
              <AlertTitle>保存失败</AlertTitle>
              <AlertDescription className="space-y-1">
                <p>{generalMessage}</p>
                {unhandledLines.length > 0 ? (
                  <ul className="list-disc space-y-0.5 pl-4">
                    {unhandledLines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
          {!uncertain && reloadError ? (
            <Alert variant="warning">
              <AlertTitle>加载最新内容失败</AlertTitle>
              <AlertDescription>
                {reloadError}；当前输入仍保留，可再次点击重新加载。
              </AlertDescription>
            </Alert>
          ) : null}
          {verificationNotice ? (
            <Alert variant="info" data-mcp-verify-notice="">
              <AlertTitle>{verificationNotice.title}</AlertTitle>
              <AlertDescription className="space-y-2">
                <p>{verificationNotice.detail}</p>
                {verificationNotice.server ? (
                  <div
                    data-mcp-server-snapshot=""
                    data-mcp-server-version={`v${verificationNotice.server.version}`}
                    className="max-w-[48rem] space-y-1.5 rounded-md border border-border bg-surface px-2.5 py-2 text-2xs text-body"
                  >
                    <p className="font-medium text-title">
                      服务器最新已保存快照 · 版本 v{verificationNotice.server.version}
                      （只读对照，尚未替换当前表单）
                    </p>
                    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                      <dt className="text-faint">服务名称</dt>
                      <dd data-mcp-server-name="" className="break-words">
                        {verificationNotice.server.values.name || "（空）"}
                      </dd>
                      <dt className="text-faint">说明</dt>
                      <dd data-mcp-server-description="" className="break-words">
                        {verificationNotice.server.values.description || "（空）"}
                      </dd>
                      <dt className="text-faint">来源版本</dt>
                      <dd data-mcp-server-source="" className="break-all">
                        {verificationNotice.server.values.sourceKey || "（未选择）"}
                      </dd>
                      {verificationServerParams.length > 0 ? (
                        verificationServerParams.map(([key, value]) => (
                          <div key={key} className="contents">
                            <dt className="break-all text-faint">{key}</dt>
                            <dd className="break-all" data-mcp-server-param={key}>
                              {typeof value === "string" ? value : JSON.stringify(value)}
                            </dd>
                          </div>
                        ))
                      ) : (
                        <>
                          <dt className="text-faint">已声明参数</dt>
                          <dd className="text-faint">（无）</dd>
                        </>
                      )}
                    </dl>
                    <p data-mcp-server-diff="" className="leading-relaxed text-title">
                      {verificationDiff.length > 0
                        ? `与本地当前草稿相比：${verificationDiff.join("、")}存在差异。`
                        : "与本地当前草稿相比：未发现可编辑字段差异；仍请确认版本与保存结果。"}
                    </p>
                  </div>
                ) : null}
                {onKeepLocal || onAdoptLatest ? (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {onKeepLocal ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        data-mcp-keep-local=""
                        onClick={() => onKeepLocal()}
                      >
                        保留本地草稿继续编辑
                      </Button>
                    ) : null}
                    {verificationNotice.server && onAdoptLatest ? (
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        data-mcp-adopt-latest=""
                        onClick={() => onAdoptLatest()}
                      >
                        放弃本地草稿并采用服务器最新
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
          {preservedMode || staleDraftSource ? (
            <Alert variant="warning">
              <AlertTitle>
                {preservedSourceRestored
                  ? "来源目录已恢复：重新选择原来源版本后可重新校验模板参数"
                  : "当前草稿的来源版本暂不可验证"}
              </AlertTitle>
              <AlertDescription>
                {preservedMode
                  ? "当前仍为只读保留：保存名称与说明时会原样保留已校验的来源、版本与参数，服务继续标记为来源不可用或未获批准、停用且不可用，也不会请求运行时准备实例。"
                  : "当前来源版本已无法从批准目录验证；若只修改名称或说明并保存，会原样保留原来源、版本与已校验参数，服务不会启用或请求运行时准备实例。"}{" "}
                若模板在运行时恢复后发生变化或来源已撤销，必须重新选择当前批准的来源版本并等待后端新鲜校验；本页不会伪造批准或缓存模板。
              </AlertDescription>
            </Alert>
          ) : null}
          <RequiredFieldsNote />
          <div className="grid gap-4 md:grid-cols-2">
            <Field required data-invalid={nameError ? true : undefined}>
              <FieldLabel htmlFor="mcp-service-name">服务名称</FieldLabel>
              <Input
                id="mcp-service-name"
                value={values.name}
                onChange={(event) => setValues((prev) => ({ ...prev, name: event.target.value }))}
                maxLength={128}
                autoComplete="off"
                disabled={controlsLocked}
                aria-invalid={nameError ? true : undefined}
                aria-describedby={nameError ? "mcp-service-name-error" : undefined}
                placeholder="例如：团队文档检索"
              />
              {nameError ? <FieldError id="mcp-service-name-error">{nameError}</FieldError> : null}
            </Field>
            <Field data-invalid={descriptionError ? true : undefined}>
              <FieldLabel htmlFor="mcp-service-description">说明（可选）</FieldLabel>
              <Textarea
                id="mcp-service-description"
                value={values.description}
                onChange={(event) =>
                  setValues((prev) => ({ ...prev, description: event.target.value }))
                }
                maxLength={1024}
                rows={3}
                disabled={controlsLocked}
                aria-invalid={descriptionError ? true : undefined}
                aria-describedby={descriptionError ? "mcp-service-description-error" : undefined}
                placeholder="这个服务用于什么任务"
              />
              {descriptionError ? (
                <FieldError id="mcp-service-description-error">{descriptionError}</FieldError>
              ) : null}
            </Field>
          </div>

          <Field
            required
            data-invalid={sourceError ? true : undefined}
            hint="新登记只可选择当前已批准的来源版本；已有草稿在目录暂不可验证时仍可保留原来源、版本与参数保存名称和说明。保存不会使服务可启用或可调用。"
          >
            <FieldLabel htmlFor="mcp-source">来源版本</FieldLabel>
            <Select
              value={preservedMode || values.sourceKey === "" ? undefined : values.sourceKey}
              onValueChange={handleSourceChange}
              disabled={controlsLocked || sources.length === 0}
            >
              <SelectTrigger
                id="mcp-source"
                aria-invalid={sourceError ? true : undefined}
                aria-describedby={sourceError ? "mcp-source-error" : undefined}
              >
                <SelectValue placeholder="选择已批准的来源版本" />
              </SelectTrigger>
              <SelectContent>
                {sources.map((source) => (
                  <SelectItem key={sourceKeyOf(source)} value={sourceKeyOf(source)}>
                    <SourceLabel source={source} />
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {sourceError ? <FieldError id="mcp-source-error">{sourceError}</FieldError> : null}
          </Field>

          {selectedSource ? (
            <>
              {selectedSource.availability === "unavailable" ? (
                <Alert variant="warning">
                  <AlertTitle>该来源当前不可用</AlertTitle>
                  <AlertDescription>
                    {selectedSource.unavailable_reason || "运行时未说明原因。"}
                    仍可保存为默认停用的草稿，但来源不可用不会因保存而改变。
                  </AlertDescription>
                </Alert>
              ) : null}
              {selectedSource.param_schema.length > 0 ? (
                <fieldset className="space-y-3">
                  <legend className="text-sm font-semibold text-title">
                    来源模板允许的非敏感参数
                  </legend>
                  <div className="grid gap-4 md:grid-cols-2">
                    {selectedSource.param_schema.map((spec) => (
                      <ParamControl
                        key={spec.key}
                        spec={spec}
                        value={values.params[spec.key]}
                        error={fieldErrors["params." + spec.key]}
                        disabled={controlsLocked}
                        onChange={(next) => updateParam(spec.key, next)}
                      />
                    ))}
                  </div>
                </fieldset>
              ) : (
                <p className="text-sm text-body">该来源模板不需要非敏感参数。</p>
              )}
              <SecretSlots source={selectedSource} />
            </>
          ) : values.preservedDraft ? (
            <div className="space-y-2 rounded-md border border-border bg-surface-muted p-3">
              <h4 className="text-sm font-semibold text-title">已保存的来源与参数（只读保留）</h4>
              <p className="break-all text-xs text-body">
                来源引用：{" "}
                <span className="font-mono">
                  {values.preservedDraft.source_id} · 版本 {values.preservedDraft.source_version}
                </span>
              </p>
              {Object.keys(values.preservedDraft.params).length > 0 ? (
                <dl className="grid gap-1.5 text-xs sm:grid-cols-2">
                  {Object.entries(values.preservedDraft.params).map(([key, value]) => (
                    <div
                      key={key}
                      className="min-w-0 rounded-md border border-border bg-surface px-2 py-1.5"
                    >
                      <dt className="break-all font-mono text-2xs text-faint">{key}</dt>
                      <dd className="break-all text-body">{String(value)}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="text-xs text-faint">该草稿没有已保存的非敏感参数。</p>
              )}
              <p className="max-w-[40em] text-2xs text-faint">
                离线核对期间仅可修改名称与说明；保存载荷会原样携带以上来源、版本与参数，不能在此更改模板参数。
              </p>
            </div>
          ) : null}
        </CardContent>
        <CardFooter
          className={cn("flex flex-wrap items-center justify-end gap-2 border-t border-border")}
        >
          <Button variant="secondary" onClick={requestCancel} disabled={saving}>
            取消
          </Button>
          <Button type="submit" loading={saving} loadingLabel="保存中…" disabled={lockedByWrite}>
            保存草稿
          </Button>
        </CardFooter>
        {confirmDiscard ? (
          <ConfirmDialog
            open
            onOpenChange={(next) => {
              if (!next) setConfirmDiscard(false);
            }}
            title="放弃未保存的草稿修改？"
            description="表单内有尚未保存的修改，关闭后将丢失。"
            confirmLabel="放弃修改"
            destructive
            onConfirm={() => {
              setConfirmDiscard(false);
              onCancel();
            }}
          />
        ) : null}
      </Card>
    </form>
  );
}
