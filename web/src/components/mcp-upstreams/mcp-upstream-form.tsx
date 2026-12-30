import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, Plus, Trash2 } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
  RequiredFieldsNote,
} from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type {
  McpUpstream,
  McpUpstreamRoleOption,
} from "@/lib/control-plane/operations/mcp-upstreams";
import { ApiError, conflictNoticeOf, isUncertainWriteError } from "@/lib/control-plane/errors";
import { SAVE_UNCERTAIN_TEXT, uncertainWriteTitle } from "@/lib/save-feedback";
import { useDirtyGuard } from "@/lib/use-dirty-guard";

import { PageHeader } from "@/components/layout/page-header";

import {
  MCP_STDIO_COMMANDS,
  MCP_STUDIO_PREINSTALLED_NOTE,
  audienceSummaryText,
  endpointForService,
  formValuesEqual,
  hasStoredBearer,
  initialUpstreamFormValues,
  sameStoredHeader,
  storedCredentialApplies,
  upstreamFieldErrors,
  validateUpstreamForm,
  type McpUpstreamFormValues,
  type UpstreamField,
  type UpstreamFieldErrors,
} from "./upstream-values";

export interface UpstreamFormNotice {
  title: string;
  detail: string;
}

export interface McpUpstreamFormProps {
  mode: "create" | "edit";
  record?: McpUpstream | null;
  roles: readonly McpUpstreamRoleOption[];
  rolesPending: boolean;
  rolesError?: unknown;
  onReloadRoles?: () => void;
  saving: boolean;
  verifying?: boolean;
  writeLocked?: boolean;
  error?: unknown;
  reloadError?: string | null;
  notice?: UpstreamFormNotice | null;
  onReload?: () => void | Promise<void>;
  onSubmit: (values: McpUpstreamFormValues) => void;
  onCancel: () => void;
}

function safeErrorText(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  return "请稍后重试。";
}

/**
 * Ordinary MCP configuration form: name, connection target/credentials and
 * optional access audience. It never receives or renders stored secret values.
 */
export function McpUpstreamForm({
  mode,
  record = null,
  roles,
  rolesPending,
  rolesError = null,
  onReloadRoles,
  saving,
  verifying = false,
  writeLocked = false,
  error = null,
  reloadError = null,
  notice = null,
  onReload,
  onSubmit,
  onCancel,
}: McpUpstreamFormProps) {
  const rawId = useId();
  const idBase = "mcp-upstream-" + rawId.replace(/[^a-zA-Z0-9_-]/g, "");
  const formRef = useRef<HTMLFormElement>(null);
  const nextRowId = useRef(1000);
  const [initial] = useState<McpUpstreamFormValues>(() => initialUpstreamFormValues(record));
  const [values, setValues] = useState<McpUpstreamFormValues>(initial);
  const [localErrors, setLocalErrors] = useState<UpstreamFieldErrors>({});
  const [audienceOpen, setAudienceOpen] = useState(record?.audience_mode === "restricted_roles");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const editing = mode === "edit";
  const dirty = !formValuesEqual(initial, values);
  useDirtyGuard(dirty, "有尚未保存的 MCP 服务配置；离开会丢失这些修改。");

  const uncertain = isUncertainWriteError(error);
  const conflict = conflictNoticeOf(error);
  const versionConflict =
    editing && conflict === null && error instanceof ApiError && error.status === 409;
  const serverErrors = upstreamFieldErrors(error);
  const lockedByWrite = writeLocked || uncertain;
  const controlsLocked = saving || lockedByWrite || verifying;
  const serverError = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const message = serverErrors[key];
      if (message) return message;
    }
    return undefined;
  };
  const errorFor = (field: UpstreamField, ...aliases: string[]): string | undefined =>
    localErrors[field] ?? serverError(field, ...aliases);
  const generalError =
    error !== null && error !== undefined && !uncertain && conflict === null && !versionConflict
      ? safeErrorText(error)
      : "";
  const storedBearer = hasStoredBearer(record);
  const storedHeaderMatches = sameStoredHeader(record, values.header_name);
  const storedApplies = storedCredentialApplies(record, values);

  useEffect(() => {
    if (errorFor("audience_roles", "audience_mode", "audience")) setAudienceOpen(true);
  }, [error]);

  function update(patch: Partial<McpUpstreamFormValues>) {
    setValues((previous) => ({ ...previous, ...patch }));
    setLocalErrors({});
  }

  function requestCancel() {
    if (dirty) setConfirmDiscard(true);
    else onCancel();
  }

  function validateAndFocus(): UpstreamFieldErrors {
    const found = validateUpstreamForm(values, mode, record);
    if (found.audience_roles) setAudienceOpen(true);
    setLocalErrors(found);
    if (Object.keys(found).length > 0) {
      if (typeof window !== "undefined") {
        window.requestAnimationFrame(() => {
          formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
        });
      }
    }
    return found;
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (controlsLocked) return;
    const found = validateAndFocus();
    if (Object.keys(found).length > 0) return;
    onSubmit(values);
  }

  function setAuthType(next: McpUpstreamFormValues["auth_type"]) {
    update({ auth_type: next, clear_token: false });
  }

  function addArg() {
    const id = nextRowId.current++;
    update({ args: [...values.args, { id, value: "" }] });
  }

  function updateArg(id: number, value: string) {
    update({ args: values.args.map((row) => (row.id === id ? { ...row, value } : row)) });
  }

  function moveArg(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= values.args.length) return;
    const next = [...values.args];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    update({ args: next });
  }

  function removeArg(id: number) {
    update({ args: values.args.filter((row) => row.id !== id) });
  }

  function addEnv() {
    const id = nextRowId.current++;
    update({
      env: [...values.env, { id, key: "", value: "", configured: false, cleared: false }],
    });
  }

  function updateEnv(id: number, patch: Partial<McpUpstreamFormValues["env"][number]>) {
    update({ env: values.env.map((row) => (row.id === id ? { ...row, ...patch } : row)) });
  }

  function removeEnv(id: number) {
    update({ env: values.env.filter((row) => row.id !== id) });
  }

  function toggleRole(key: string) {
    const selected = values.audience_roles.includes(key);
    update({
      audience_roles: selected
        ? values.audience_roles.filter((item) => item !== key)
        : [...values.audience_roles, key],
    });
  }

  const extraSelectedRoles = values.audience_roles.filter(
    (key) => !roles.some((role) => role.key === key),
  );
  const audienceError = errorFor("audience_roles", "audience_mode", "audience_roles.0");
  const endpointPreview = endpointForService(values.service_name.trim() || "your-service");
  const fieldAria = (field: UpstreamField, ...aliases: string[]) => ({
    "aria-invalid": errorFor(field, ...aliases) ? (true as const) : undefined,
    "aria-describedby": errorFor(field, ...aliases) ? idBase + "-" + field + "-error" : undefined,
  });
  const showError = (field: UpstreamField, ...aliases: string[]) => {
    const message = errorFor(field, ...aliases);
    return message ? <FieldError id={idBase + "-" + field + "-error"}>{message}</FieldError> : null;
  };

  return (
    <div className="space-y-4" data-mcp-upstream-editor={mode}>
      <PageHeader
        title={editing ? "编辑 MCP 服务" : "添加 MCP 服务"}
        back={
          <Button variant="ghost" size="sm" onClick={requestCancel} disabled={saving || verifying}>
            <ArrowLeft aria-hidden="true" />
            返回 MCP 服务
          </Button>
        }
      />
      <p className="max-w-[40em] text-sm text-body">
        {editing
          ? "修改网关连接上游的方式或访问权限。服务名称和连接方式创建后不可修改；已保存的令牌与环境变量不会显示原值。"
          : "填写要连接的 MCP 服务。保存后服务默认停用，可在列表中测试连接，再手动启用。"}
      </p>

      <form ref={formRef} noValidate onSubmit={handleSubmit} className="space-y-4">
        {uncertain ? (
          <Alert variant="warning" data-mcp-upstream-uncertain="">
            <AlertTitle>{uncertainWriteTitle(error)}</AlertTitle>
            <AlertDescription className="space-y-2">
              <p>{SAVE_UNCERTAIN_TEXT}</p>
              <p>当前填写内容仍保留但暂时不可编辑，核对完成前不会自动重试保存。</p>
              {reloadError ? (
                <p className="text-2xs">核对失败：{reloadError}。输入仍保留，请再次重试。</p>
              ) : null}
              {onReload ? (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={verifying}
                  loadingLabel="核对中…"
                  onClick={onReload}
                >
                  刷新核对
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : conflict !== null ? (
          <ConflictNotice
            error={error}
            onReload={onReload}
            reloading={verifying}
            description="另一位管理员已更新该服务。你填写的内容还在；加载最新内容会替换当前表单，再请重新填写修改。"
          />
        ) : versionConflict ? (
          <Alert variant="warning" data-mcp-upstream-version-conflict="">
            <AlertTitle>服务已被其他操作修改，填写内容已保留</AlertTitle>
            <AlertDescription className="space-y-2">
              <p>
                {safeErrorText(error)}
                。加载最新内容会替换当前表单；也可以先复制记下修改，再加载最新内容重新填写。
              </p>
              {onReload ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={onReload}
                  loading={verifying}
                  loadingLabel="加载中…"
                >
                  加载最新内容
                </Button>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : generalError !== "" ? (
          <Alert variant="danger">
            <AlertTitle>保存失败，填写内容已保留</AlertTitle>
            <AlertDescription>
              <p>{generalError}</p>
              {reloadError ? <p className="text-2xs">刷新失败：{reloadError}</p> : null}
            </AlertDescription>
          </Alert>
        ) : reloadError ? (
          <Alert variant="warning">
            <AlertTitle>刷新失败，当前填写内容仍保留</AlertTitle>
            <AlertDescription>{reloadError}</AlertDescription>
          </Alert>
        ) : null}

        {notice ? (
          <Alert variant="info" data-mcp-upstream-verify-notice="">
            <AlertTitle>{notice.title}</AlertTitle>
            <AlertDescription>{notice.detail}</AlertDescription>
          </Alert>
        ) : null}

        {editing && record?.enabled ? (
          <Alert variant="warning">
            <AlertTitle>修改已启用的服务请核对影响</AlertTitle>
            <AlertDescription>
              修改连接地址、命令、参数、环境变量或凭据后，保存会自动停用服务，需要重新测试并点击“启用”；仅修改显示名、说明或访问角色不会停用。保存后页面会测试连接，如服务已被停用，测试通过后请再点击“启用”。
            </AlertDescription>
          </Alert>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle>基本信息</CardTitle>
            <CardDescription>
              服务名称决定客户端调用地址；显示名与说明只用于列表识别。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <RequiredFieldsNote />
            <div className="grid gap-4 md:grid-cols-2">
              <Field required data-invalid={errorFor("service_name") ? true : undefined}>
                <FieldLabel htmlFor={idBase + "-service-name"}>服务名称（URL 路径）</FieldLabel>
                <Input
                  id={idBase + "-service-name"}
                  value={values.service_name}
                  onChange={(event) => update({ service_name: event.target.value })}
                  readOnly={editing}
                  aria-readonly={editing || undefined}
                  maxLength={48}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={controlsLocked}
                  placeholder="例如：dsh-web-search"
                  {...fieldAria("service_name")}
                />
                <FieldDescription>
                  {editing
                    ? "服务名称创建后不可修改；如需更换接入地址，请新建一个服务。"
                    : "以小写字母或数字开头，只使用小写字母、数字和连字符（2–48 个字符），创建后不可修改。"}
                </FieldDescription>
                {showError("service_name")}
              </Field>
              <Field
                data-invalid={errorFor("display_name") ? true : undefined}
                hint="展示在服务列表中；留空时默认使用服务名称。"
              >
                <FieldLabel htmlFor={idBase + "-display-name"}>显示名（选填）</FieldLabel>
                <Input
                  id={idBase + "-display-name"}
                  value={values.display_name}
                  onChange={(event) => update({ display_name: event.target.value })}
                  maxLength={128}
                  autoComplete="off"
                  disabled={controlsLocked}
                  placeholder="例如：DSH 网页搜索"
                  {...fieldAria("display_name")}
                />
                {showError("display_name")}
              </Field>
            </div>
            <div
              className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
              data-mcp-upstream-endpoint-preview=""
            >
              <span className="text-faint">客户端接入地址</span>
              <code className="break-all font-mono text-title">{endpointPreview}</code>
              <span className="text-2xs text-faint">经网关调用，不是上游连接地址</span>
            </div>
            <Field
              data-invalid={errorFor("description") ? true : undefined}
              hint="可以写这个服务能做什么、由谁维护，方便其他管理员识别。"
            >
              <FieldLabel htmlFor={idBase + "-description"}>说明（选填）</FieldLabel>
              <Textarea
                id={idBase + "-description"}
                value={values.description}
                onChange={(event) => update({ description: event.target.value })}
                maxLength={1024}
                rows={3}
                disabled={controlsLocked}
                placeholder="例如：搜索团队文档与网页资料"
                {...fieldAria("description")}
              />
              {showError("description")}
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>连接方式</CardTitle>
            <CardDescription>
              选择网关如何连接上游 MCP。保存配置不会自动启用服务；启用时网关会先测试连接。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <FieldSet>
              <FieldLegend variant="label">网关连接上游的方式</FieldLegend>
              <RadioGroup
                value={values.transport}
                onValueChange={(next) => {
                  if (next === "http" || next === "stdio") update({ transport: next });
                }}
                disabled={controlsLocked || editing}
                aria-label="连接方式"
                className="grid gap-3 md:grid-cols-2"
              >
                <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border bg-surface p-3 text-2sm">
                  <RadioGroupItem
                    value="http"
                    className="mt-0.5 shrink-0"
                    disabled={controlsLocked || editing}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-medium text-title">远程 HTTP MCP（Streamable HTTP）</span>
                    <span className="text-2xs leading-4 text-faint">
                      连接已部署的公网 HTTPS MCP 服务，可按需配置 Bearer 令牌或自定义请求头。
                    </span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border bg-surface p-3 text-2sm">
                  <RadioGroupItem
                    value="stdio"
                    className="mt-0.5 shrink-0"
                    disabled={controlsLocked || editing}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-medium text-title">本地命令（stdio）</span>
                    <span className="text-2xs leading-4 text-faint">
                      在独立隔离运行器中启动预装的本地 MCP 组件，通过标准输入输出通信。
                    </span>
                  </span>
                </label>
              </RadioGroup>
              {editing ? (
                <p className="max-w-[40em] text-2xs text-faint">
                  连接方式创建后不可修改；如需改用另一种方式，请新建一个 MCP 服务。
                </p>
              ) : null}
            </FieldSet>

            {values.transport === "http" ? (
              <div
                className="space-y-4 rounded-md border border-border bg-surface-muted p-4"
                data-mcp-upstream-http-fields=""
              >
                <Field required data-invalid={errorFor("url") ? true : undefined}>
                  <FieldLabel htmlFor={idBase + "-url"}>上游 MCP URL</FieldLabel>
                  <Input
                    id={idBase + "-url"}
                    value={values.url}
                    onChange={(event) => update({ url: event.target.value })}
                    type="url"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={controlsLocked}
                    placeholder="https://mcp.example.com/mcp"
                    {...fieldAria("url")}
                  />
                  <FieldDescription>
                    这是网关要连接的上游 MCP 服务地址，不是客户端接入地址。必须使用公网可访问的
                    HTTPS 地址。
                  </FieldDescription>
                  {showError("url")}
                </Field>

                <Field
                  data-invalid={errorFor("auth_type", "auth.type") ? true : undefined}
                  htmlFor={idBase + "-auth-type"}
                >
                  <FieldLabel htmlFor={idBase + "-auth-type"}>认证方式</FieldLabel>
                  <Select
                    value={values.auth_type}
                    onValueChange={(next) =>
                      setAuthType(next as McpUpstreamFormValues["auth_type"])
                    }
                  >
                    <SelectTrigger
                      id={idBase + "-auth-type"}
                      disabled={controlsLocked}
                      {...fieldAria("auth_type", "auth.type")}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">无需认证</SelectItem>
                      <SelectItem value="bearer">Bearer 令牌</SelectItem>
                      <SelectItem value="header">自定义请求头</SelectItem>
                    </SelectContent>
                  </Select>
                  <FieldDescription>
                    选择网关访问上游时携带的认证信息；凭据只写入，不会回显。
                  </FieldDescription>
                  {showError("auth_type", "auth.type")}
                </Field>

                {values.auth_type === "bearer" ? (
                  <Field
                    required={!storedApplies || values.clear_token || values.token === ""}
                    data-invalid={errorFor("token", "auth.token") ? true : undefined}
                  >
                    <FieldLabel htmlFor={idBase + "-token"}>令牌</FieldLabel>
                    <PasswordInput
                      id={idBase + "-token"}
                      value={values.token}
                      onChange={(event) =>
                        update({ token: event.target.value, clear_token: false })
                      }
                      placeholder={
                        storedBearer && !values.clear_token
                          ? "已配置，留空保持不变"
                          : "输入 Bearer 令牌"
                      }
                      autoComplete="new-password"
                      spellCheck={false}
                      maxLength={8192}
                      disabled={controlsLocked || values.clear_token}
                      {...fieldAria("token", "auth.token")}
                    />
                    <FieldDescription>
                      {storedBearer && values.clear_token
                        ? "保存后将清除已保存的令牌，Bearer 认证可能因此失败。"
                        : storedBearer && values.token === ""
                          ? "已配置令牌，不会显示原值。输入新令牌可替换；留空保持不变。"
                          : "只用于网关连接上游，保存后不再显示。"}
                    </FieldDescription>
                    {showError("token", "auth.token")}
                    {storedBearer ? (
                      values.clear_token ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => update({ clear_token: false })}
                            disabled={controlsLocked}
                          >
                            撤销清除
                          </Button>
                          <span className="text-2xs text-warning-text">
                            保存后将清除已保存的令牌。
                          </span>
                        </div>
                      ) : (
                        <div>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => update({ token: "", clear_token: true })}
                            disabled={controlsLocked}
                          >
                            清除已保存的令牌
                          </Button>
                        </div>
                      )
                    ) : null}
                  </Field>
                ) : null}

                {values.auth_type === "header" ? (
                  <div className="grid gap-4 md:grid-cols-2" data-mcp-upstream-header-auth="">
                    <Field
                      required
                      data-invalid={errorFor("header_name", "auth.header_name") ? true : undefined}
                    >
                      <FieldLabel htmlFor={idBase + "-header-name"}>请求头名称</FieldLabel>
                      <Input
                        id={idBase + "-header-name"}
                        value={values.header_name}
                        onChange={(event) =>
                          update({ header_name: event.target.value, clear_token: false })
                        }
                        autoComplete="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        maxLength={64}
                        disabled={controlsLocked}
                        placeholder="例如 X-API-Key"
                        {...fieldAria("header_name", "auth.header_name")}
                      />
                      <FieldDescription>上游服务要求的认证请求头名称。</FieldDescription>
                      {showError("header_name", "auth.header_name")}
                    </Field>
                    <Field
                      required={
                        !storedHeaderMatches || values.clear_token || values.header_value === ""
                      }
                      data-invalid={
                        errorFor("header_value", "auth.header_value") ? true : undefined
                      }
                    >
                      <FieldLabel htmlFor={idBase + "-header-value"}>请求头值</FieldLabel>
                      <PasswordInput
                        id={idBase + "-header-value"}
                        value={values.header_value}
                        onChange={(event) =>
                          update({ header_value: event.target.value, clear_token: false })
                        }
                        placeholder={
                          storedHeaderMatches && !values.clear_token
                            ? "已配置，留空保持不变"
                            : "输入请求头的值"
                        }
                        autoComplete="new-password"
                        spellCheck={false}
                        maxLength={8192}
                        disabled={controlsLocked || values.clear_token}
                        {...fieldAria("header_value", "auth.header_value")}
                      />
                      <FieldDescription>
                        {storedHeaderMatches && values.clear_token
                          ? "保存后将清除该请求头已保存的值，认证可能因此失败。"
                          : storedHeaderMatches && values.header_value === ""
                            ? "已配置请求头值，不会显示原值。输入新值可替换；留空保持不变。"
                            : storedHeaderMatches
                              ? "保存后将用新值替换已配置的请求头值。"
                              : "只用于网关连接上游，保存后不再显示。"}
                      </FieldDescription>
                      {showError("header_value", "auth.header_value")}
                      {storedHeaderMatches ? (
                        values.clear_token ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => update({ clear_token: false })}
                              disabled={controlsLocked}
                            >
                              撤销清除
                            </Button>
                            <span className="text-2xs text-warning-text">
                              保存后将清除已保存的请求头值。
                            </span>
                          </div>
                        ) : (
                          <div>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => update({ header_value: "", clear_token: true })}
                              disabled={controlsLocked}
                            >
                              清除已保存的请求头值
                            </Button>
                          </div>
                        )
                      ) : null}
                    </Field>
                  </div>
                ) : null}
              </div>
            ) : (
              <div
                className="space-y-4 rounded-md border border-border bg-surface-muted p-4"
                data-mcp-upstream-stdio-fields=""
              >
                <Field
                  required
                  htmlFor={idBase + "-command"}
                  data-invalid={errorFor("command") ? true : undefined}
                >
                  <FieldLabel htmlFor={idBase + "-command"}>启动命令</FieldLabel>
                  <Select
                    value={values.command}
                    onValueChange={(next) => update({ command: next })}
                  >
                    <SelectTrigger
                      id={idBase + "-command"}
                      disabled={controlsLocked}
                      {...fieldAria("command")}
                    >
                      <SelectValue placeholder="选择预装启动命令" />
                    </SelectTrigger>
                    <SelectContent>
                      {MCP_STDIO_COMMANDS.map((command) => (
                        <SelectItem key={command} value={command}>
                          {command}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldDescription>{MCP_STUDIO_PREINSTALLED_NOTE}</FieldDescription>
                  {showError("command")}
                </Field>

                <FieldSet>
                  <FieldLegend variant="label">启动参数</FieldLegend>
                  <FieldDescription className="max-w-[40em] text-2xs text-faint">
                    按从上到下的顺序传给启动命令；每行一个完整参数，参数内容按原样传递，不要在这里填写密码或令牌，请改用环境变量。
                  </FieldDescription>
                  {values.args.length === 0 ? (
                    <p className="text-sm text-faint">还没有启动参数。</p>
                  ) : (
                    <div className="space-y-2" data-mcp-upstream-args="">
                      {values.args.map((row, index) => (
                        <div key={row.id} className="flex flex-wrap items-end gap-2">
                          <Field className="min-w-[12rem] flex-1">
                            <FieldLabel htmlFor={idBase + "-arg-" + row.id}>
                              参数 {index + 1}
                            </FieldLabel>
                            <Input
                              id={idBase + "-arg-" + row.id}
                              value={row.value}
                              onChange={(event) => updateArg(row.id, event.target.value)}
                              autoComplete="off"
                              spellCheck={false}
                              maxLength={1024}
                              disabled={controlsLocked}
                              aria-invalid={errorFor("args") ? true : undefined}
                              aria-describedby={
                                errorFor("args") ? idBase + "-args-error" : undefined
                              }
                            />
                          </Field>
                          <div className="flex items-center gap-1">
                            <IconButton
                              variant="secondary"
                              aria-label={"上移参数 " + (index + 1)}
                              disabled={controlsLocked || index === 0}
                              onClick={() => moveArg(index, -1)}
                            >
                              <ArrowUp aria-hidden="true" />
                            </IconButton>
                            <IconButton
                              variant="secondary"
                              aria-label={"下移参数 " + (index + 1)}
                              disabled={controlsLocked || index === values.args.length - 1}
                              onClick={() => moveArg(index, 1)}
                            >
                              <ArrowDown aria-hidden="true" />
                            </IconButton>
                            <IconButton
                              variant="ghost"
                              aria-label={"删除参数 " + (index + 1)}
                              disabled={controlsLocked}
                              onClick={() => removeArg(row.id)}
                            >
                              <Trash2 aria-hidden="true" />
                            </IconButton>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {showError("args")}
                  <div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={addArg}
                      disabled={controlsLocked}
                    >
                      <Plus aria-hidden="true" />
                      添加参数
                    </Button>
                  </div>
                </FieldSet>

                <FieldSet>
                  <FieldLegend variant="label">环境变量</FieldLegend>
                  <FieldDescription className="max-w-[40em] text-2xs text-faint">
                    用于向本地进程传递配置或凭据。值只写入、不回显；已保存的变量只显示名称。
                  </FieldDescription>
                  {values.env.length === 0 ? (
                    <p className="text-sm text-faint">还没有环境变量。</p>
                  ) : (
                    <div className="space-y-3" data-mcp-upstream-env="">
                      {values.env.map((row, index) => (
                        <div
                          key={row.id}
                          className="space-y-2 rounded-md border border-border bg-surface p-3"
                        >
                          <div className="grid gap-3 md:grid-cols-2">
                            <Field>
                              <FieldLabel htmlFor={idBase + "-env-key-" + row.id}>
                                变量名 {index + 1}
                              </FieldLabel>
                              <Input
                                id={idBase + "-env-key-" + row.id}
                                value={row.key}
                                onChange={(event) => updateEnv(row.id, { key: event.target.value })}
                                readOnly={row.configured}
                                aria-readonly={row.configured || undefined}
                                autoComplete="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                maxLength={64}
                                disabled={controlsLocked || row.cleared}
                                placeholder="例如 DSH_SEARCH_API_KEY"
                                aria-invalid={errorFor("env") ? true : undefined}
                                aria-describedby={
                                  errorFor("env") ? idBase + "-env-error" : undefined
                                }
                              />
                            </Field>
                            <Field>
                              <FieldLabel htmlFor={idBase + "-env-value-" + row.id}>
                                变量值 {index + 1}
                              </FieldLabel>
                              <PasswordInput
                                id={idBase + "-env-value-" + row.id}
                                value={row.value}
                                onChange={(event) =>
                                  updateEnv(row.id, { value: event.target.value, cleared: false })
                                }
                                placeholder={
                                  row.configured && !row.cleared
                                    ? "已配置，留空保持不变"
                                    : row.cleared
                                      ? "保存后将清除此变量"
                                      : "输入变量值"
                                }
                                autoComplete="new-password"
                                spellCheck={false}
                                maxLength={4096}
                                disabled={controlsLocked || row.cleared}
                                aria-invalid={errorFor("env") ? true : undefined}
                                aria-describedby={
                                  errorFor("env") ? idBase + "-env-error" : undefined
                                }
                              />
                              {row.configured && !row.cleared ? (
                                <FieldDescription>
                                  {row.value === ""
                                    ? "已配置，不会显示原值；留空保持不变。输入新值可替换。"
                                    : "保存后将用新值替换已配置的值。"}
                                </FieldDescription>
                              ) : row.cleared ? (
                                <p className="text-2xs text-warning-text">
                                  保存后将清除此环境变量；本地组件可能因此无法连接。
                                </p>
                              ) : (
                                <FieldDescription>
                                  保存后只显示变量名，不再显示此值。
                                </FieldDescription>
                              )}
                            </Field>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {row.configured && !row.cleared ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => updateEnv(row.id, { value: "", cleared: true })}
                                disabled={controlsLocked}
                              >
                                清除已保存的值
                              </Button>
                            ) : null}
                            {row.configured && row.cleared ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => updateEnv(row.id, { cleared: false })}
                                disabled={controlsLocked}
                              >
                                撤销清除
                              </Button>
                            ) : null}
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => removeEnv(row.id)}
                              disabled={controlsLocked}
                              aria-label={"移除环境变量 " + (row.key || index + 1)}
                            >
                              <Trash2 aria-hidden="true" />
                              移除变量
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {showError("env")}
                  <div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={addEnv}
                      disabled={controlsLocked}
                    >
                      <Plus aria-hidden="true" />
                      添加环境变量
                    </Button>
                  </div>
                </FieldSet>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <Collapsible open={audienceOpen} onOpenChange={setAudienceOpen}>
            <CardHeader>
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle>
                  <CollapsibleTrigger asChild>
                    <Button variant="ghost" size="sm" className="-ml-3" disabled={controlsLocked}>
                      {audienceOpen ? "收起访问权限" : "设置访问权限"}
                    </Button>
                  </CollapsibleTrigger>
                </CardTitle>
                <Badge tone={values.audience_mode === "restricted_roles" ? "warning" : "neutral"}>
                  高级
                </Badge>
              </div>
              <CardDescription data-mcp-upstream-audience-summary="">
                {audienceSummaryText(values.audience_mode, values.audience_roles, roles)}
              </CardDescription>
            </CardHeader>
            <CollapsibleContent>
              <CardContent className="space-y-4 pt-0">
                <FieldSet>
                  <FieldLegend variant="label">谁可以通过网关调用这个服务</FieldLegend>
                  <RadioGroup
                    value={values.audience_mode}
                    onValueChange={(next) => {
                      if (next === "all_active_users" || next === "restricted_roles") {
                        update({ audience_mode: next });
                      }
                    }}
                    disabled={controlsLocked}
                    aria-label="访问权限"
                    className="grid gap-2"
                  >
                    <label className="flex items-start gap-2 rounded-md border border-border bg-surface p-2.5 text-2sm">
                      <RadioGroupItem
                        value="all_active_users"
                        className="mt-0.5 shrink-0"
                        disabled={controlsLocked}
                      />
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="font-medium text-title">默认开放</span>
                        <span className="text-2xs leading-4 text-faint">
                          所有具备 mcp:use
                          的活跃用户都可以调用，包括管理员与内置账号；匿名用户不可用。
                        </span>
                      </span>
                    </label>
                    <label className="flex items-start gap-2 rounded-md border border-border bg-surface p-2.5 text-2sm">
                      <RadioGroupItem
                        value="restricted_roles"
                        className="mt-0.5 shrink-0"
                        disabled={controlsLocked}
                      />
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span className="font-medium text-title">仅限指定角色</span>
                        <span className="text-2xs leading-4 text-faint">
                          只有命中任一允许角色的活跃用户才可调用；仍需具备 mcp:use。
                        </span>
                      </span>
                    </label>
                  </RadioGroup>
                </FieldSet>

                {values.audience_mode === "restricted_roles" ? (
                  <FieldSet data-invalid={audienceError ? true : undefined}>
                    <FieldLegend variant="label">允许的角色</FieldLegend>
                    <FieldDescription className="max-w-[40em] text-2xs text-faint">
                      可多选；用户命中任一选中角色即可调用。权限变化在下一次请求时生效。
                    </FieldDescription>
                    {rolesError ? (
                      <Alert variant="warning">
                        <AlertTitle>角色列表暂时无法读取</AlertTitle>
                        <AlertDescription className="space-y-2">
                          <p>{safeErrorText(rolesError)}</p>
                          {onReloadRoles ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={onReloadRoles}
                              loading={rolesPending}
                              loadingLabel="重新加载中…"
                              disabled={controlsLocked}
                            >
                              重试加载角色
                            </Button>
                          ) : null}
                        </AlertDescription>
                      </Alert>
                    ) : null}
                    {rolesPending && roles.length === 0 ? (
                      <p className="text-sm text-faint">正在加载可选角色…</p>
                    ) : (
                      <div className="grid gap-2 rounded-md border border-border bg-surface p-2 sm:grid-cols-2">
                        {roles.map((role) => {
                          const checked = values.audience_roles.includes(role.key);
                          return (
                            <label
                              key={role.key}
                              className="flex items-start gap-2 rounded-sm p-1.5 text-2sm hover:bg-surface-muted"
                            >
                              <Checkbox
                                className="mt-0.5"
                                checked={checked}
                                onCheckedChange={() => toggleRole(role.key)}
                                disabled={controlsLocked}
                                aria-invalid={audienceError ? true : undefined}
                                aria-describedby={
                                  audienceError ? idBase + "-audience_roles-error" : undefined
                                }
                              />
                              <span className="min-w-0 break-words text-body">
                                {role.name !== role.key
                                  ? role.name + "（" + role.key + "）"
                                  : role.key}
                              </span>
                            </label>
                          );
                        })}
                        {extraSelectedRoles.map((key) => (
                          <label
                            key={key}
                            className="flex items-start gap-2 rounded-sm p-1.5 text-2sm"
                          >
                            <Checkbox
                              className="mt-0.5"
                              checked
                              onCheckedChange={() => toggleRole(key)}
                              disabled={controlsLocked}
                              aria-invalid={audienceError ? true : undefined}
                              aria-describedby={
                                audienceError ? idBase + "-audience_roles-error" : undefined
                              }
                            />
                            <span className="min-w-0 break-all text-body">
                              {key}
                              <span className="block text-2xs text-faint">
                                {rolesError || rolesPending
                                  ? "暂不可核对是否仍存在"
                                  : "未在当前角色列表中找到"}
                              </span>
                            </span>
                          </label>
                        ))}
                        {roles.length === 0 && extraSelectedRoles.length === 0 && !rolesError ? (
                          <p className="text-sm text-faint">当前没有可选角色。</p>
                        ) : null}
                      </div>
                    )}
                    {audienceError ? (
                      <FieldError id={idBase + "-audience_roles-error"}>{audienceError}</FieldError>
                    ) : null}
                  </FieldSet>
                ) : null}
              </CardContent>
            </CollapsibleContent>
          </Collapsible>
        </Card>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
          <Button variant="secondary" onClick={requestCancel} disabled={saving || verifying}>
            取消
          </Button>
          <Button
            type="submit"
            loading={saving}
            loadingLabel="保存中…"
            disabled={lockedByWrite || verifying}
            data-mcp-upstream-save=""
          >
            保存配置
          </Button>
        </div>
      </form>

      {confirmDiscard ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirmDiscard(false);
          }}
          title="放弃未保存的修改？"
          description="关闭后将丢失当前填写的 MCP 服务配置；已保存的配置和凭据不会改变。"
          confirmLabel="放弃修改"
          destructive
          onConfirm={() => {
            setConfirmDiscard(false);
            onCancel();
          }}
        />
      ) : null}
    </div>
  );
}
