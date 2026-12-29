import { useState } from "react";

import type {
  McpApprovedSource,
  McpParamSpec,
  McpServiceDraft,
} from "@/lib/control-plane/operations/mcp";
import { ApiError, conflictNoticeOf } from "@/lib/control-plane/errors";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

import { defaultParamValues, sourceKeyOf, type McpDraftFormValues } from "./draft-form-values";
import { PARAM_KIND_LABELS, paramHint } from "./labels";

export interface McpDraftFormProps {
  mode: "create" | "edit";
  sources: McpApprovedSource[];
  initialValues: McpDraftFormValues;
  editingDraft?: McpServiceDraft | null;
  saving: boolean;
  error: unknown;
  reloading?: boolean;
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
        <h3 className="text-sm font-semibold text-title">所需秘密槽位</h3>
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
                  ? " · 长度 " +
                    (slot.min_length ?? "不限") +
                    " 至 " +
                    (slot.max_length ?? "不限")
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
  reloading = false,
  onReload,
  onSubmit,
  onCancel,
}: McpDraftFormProps) {
  const [values, setValues] = useState<McpDraftFormValues>(initialValues);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const selectedSource = sources.find((source) => sourceKeyOf(source) === values.sourceKey) ?? null;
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
  const staleDraftSource =
    editingDraft !== undefined &&
    editingDraft !== null &&
    !sources.some(
      (source) =>
        source.source_id === editingDraft.source_id &&
        source.version === editingDraft.source_version,
    );

  function updateParam(key: string, value: string | boolean) {
    setValues((previous) => ({ ...previous, params: { ...previous.params, [key]: value } }));
  }

  function handleSourceChange(nextKey: string) {
    const next = sources.find((source) => sourceKeyOf(source) === nextKey) ?? null;
    setValues((previous) => ({
      ...previous,
      sourceKey: nextKey,
      params: next ? defaultParamValues(next) : {},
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
        if (!saving) onSubmit(values);
      }}
    >
      <Card className="overflow-visible">
      <CardHeader>
        <CardTitle>{mode === "edit" ? "编辑服务草稿" : "登记服务草稿"}</CardTitle>
        <CardDescription>
          只能从受控运行时当前批准的来源目录选择版本，并填写该来源模板声明的非敏感参数。保存后仍是默认停用的草稿，不会启用或调用服务。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {conflict ? (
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
        {staleDraftSource ? (
          <Alert variant="warning">
            <AlertTitle>当前草稿的来源版本已不在批准目录中</AlertTitle>
            <AlertDescription>
              请重新选择运行时当前批准的来源版本后再保存；名称与说明已保留，来源模板外的参数不会被沿用。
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
              disabled={saving}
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
              disabled={saving}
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
          hint="只可选择当前已批准的来源版本。来源暂时不可用不会阻止保存停用草稿，但本页不会因此提供启用或调用。"
        >
          <FieldLabel htmlFor="mcp-source">来源版本</FieldLabel>
          <Select
            value={values.sourceKey === "" ? undefined : values.sourceKey}
            onValueChange={handleSourceChange}
            disabled={saving || sources.length === 0}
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
                <legend className="text-sm font-semibold text-title">来源模板允许的非敏感参数</legend>
                <div className="grid gap-4 md:grid-cols-2">
                  {selectedSource.param_schema.map((spec) => (
                    <ParamControl
                      key={spec.key}
                      spec={spec}
                      value={values.params[spec.key]}
                      error={fieldErrors["params." + spec.key]}
                      disabled={saving}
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
        ) : null}
      </CardContent>
      <CardFooter className={cn("flex flex-wrap items-center justify-end gap-2 border-t border-border")}>
        <Button variant="secondary" onClick={requestCancel} disabled={saving}>
          取消
        </Button>
        <Button type="submit" loading={saving} loadingLabel="保存中…">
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
