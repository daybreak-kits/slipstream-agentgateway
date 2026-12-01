import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, CircleDollarSign, Link2, Settings2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { NavLink, useParams } from "react-router-dom";
import { fmtMs } from "@/lib/format";
import { queryOptions } from "@/lib/query-options";
import { isUnconfigured } from "@/lib/runtime-status";
import { ErrorState, SectionCard } from "@/components/governance/panel";
import {
  inferField,
  isRunInfoKey,
  normalizeSettings,
  settingsVersions,
  type SettingFieldDef,
  type SettingGroupDef,
  type SettingsItem,
} from "@/components/governance/settings-schema";
import { SettingsGrid, SettingsTile } from "@/components/settings/tile";
import {
  GatewayStatusSection,
  JobsSection,
  PullAndAttemptSection,
  RecentApplySection,
  RunInfoSection,
  StartupStatusSection,
} from "@/components/ops-settings/system-status-sections";
import { Badge } from "@/components/ui/badge";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { Button } from "@/components/ui/button";
import { DirtyField, DirtyFooter, DirtySaveButton } from "@/components/ui/dirty-field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { AdminAddressTile } from "@/components/ops-settings/admin-address-tile";
import { InternalAddressTile } from "@/components/ops-settings/internal-address-tile";
import { FxSection } from "@/components/ops-settings/fx-section";
import { controlPlane } from "@/lib/control-plane";
import { BOOTSTRAP_QUERY_KEY } from "@/lib/bootstrap";
import { setReportCurrency } from "@/lib/report-currency";
import { conflictNoticeOf } from "@/lib/control-plane/errors";
import { ACTION_ICONS } from "@/lib/icons";
import { usePermissions } from "@/lib/permissions";
import {
  GATEWAY_RUNTIME_QUERY_KEY,
  SYSTEM_STATUS_QUERY_KEY,
  useSystemStatus,
} from "@/lib/use-runtime-status";
import {
  SAVE_PENDING_LABEL,
  SaveFeedback,
  SaveSlowHint,
  announceSaveApplied,
  announceSaveFailed,
  saveFailureReason,
  useSaveFeedback,
} from "@/lib/save-feedback";
import { useDirtyFields } from "@/lib/use-dirty-fields";
import { useDirtyGuard } from "@/lib/use-dirty-guard";
import {
  CONNECTION_QUERY_KEY,
  useConnection,
  validateAdminBaseUrl,
  validateBaseUrl,
  validateInternalBaseUrl,
} from "@/lib/settings-ia";
import { dataPlanePortCopy, defaultBaseUrl, effectiveBaseUrl, isDataPlaneEnabled } from "@/lib/url";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/layout/page-header";

const SETTINGS_KEY = ["settings"] as const;
const SETTINGS_SCHEMA_KEY = ["settings", "schema"] as const;
type SectionKey = "connection" | "system" | "fx" | "runtime";

const SECTIONS: Array<{ key: SectionKey; label: string; hint: string; icon: typeof Link2 }> = [
  { key: "connection", label: "连接地址", hint: "所有用户共用的统一接入地址", icon: Link2 },
  { key: "system", label: "系统参数", hint: "报表币种、时区、请求正文与留存", icon: Settings2 },
  {
    key: "fx",
    label: "汇率",
    hint: "报表折算用的汇率表与来源",
    icon: CircleDollarSign,
  },
  {
    key: "runtime",
    label: "系统状态",
    hint: "基座网关、后台任务与配置下发",
    icon: Activity,
  },
];

/** 个别设置键的 UI 说明文案（覆盖 schema 通用描述）；键 absent 时不影响其它字段。 */
const FIELD_DESCRIPTION_OVERRIDES: Record<string, string> = {
  // ADR-021：正文记录开关的说明基调——磁盘线性增长 + 敏感内容合规提示。
  payload_logging:
    "metadata 只记元数据；full 额外记录请求/响应正文（prompt 与 completion），磁盘随流量线性增长并随日志保留期清理；正文含用户敏感内容，开启前请评估合规要求。",
};

/** 运营设置·连接地址：默认浏览器 host + 当前部署提供的基座网关端口，可改公网地址，所有用户共用。 */
function ConnectionSection({
  canWrite,
  version,
  items,
}: {
  canWrite: boolean;
  version?: number;
  items: SettingsItem[];
}) {
  const queryClient = useQueryClient();
  const connection = useConnection();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  // W10 票 01：管理接口拨号地址是独立设置项；绑定地址由部署决定，页面不展示。
  const adminItem = items.find((item) => item.key === "gateway_admin_url");
  const adminBaselineValue = adminItem?.value ?? "";
  const [adminValue, setAdminValue] = useState(adminBaselineValue);
  const [adminError, setAdminError] = useState<string | null>(null);
  useEffect(() => {
    setAdminValue(adminBaselineValue);
  }, [adminBaselineValue]);
  const adminSave = useMutation({
    mutationFn: (next: string) =>
      controlPlane.settings.saveSettings({ gateway_admin_url: next }, version),
    onSuccess: () => {
      announceSaveApplied("网关管理接口地址已保存；下一次探活与下发确认使用新地址");
      setAdminError(null);
      void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
    },
    onError: (mutationError) => {
      setAdminError(
        conflictNoticeOf(mutationError) === null ? saveFailureReason(mutationError) : null,
      );
      announceSaveFailed(mutationError);
    },
  });
  // W10 票 02：平台后端拨 /v1 的内网接入地址；留空由服务端按回退链解析。
  const internalItem = items.find((item) => item.key === "gateway_internal_url");
  const internalBaselineValue = internalItem?.value ?? "";
  const [internalValue, setInternalValue] = useState(internalBaselineValue);
  const [internalError, setInternalError] = useState<string | null>(null);
  useEffect(() => {
    setInternalValue(internalBaselineValue);
  }, [internalBaselineValue]);
  const internalSave = useMutation({
    mutationFn: (next: string) =>
      controlPlane.settings.saveSettings({ gateway_internal_url: next }, version),
    onSuccess: () => {
      announceSaveApplied(
        "网关内网接入地址已保存；模型测试、模型试验与上游模型测试下次请求使用新地址",
      );
      setInternalError(null);
      void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
    },
    onError: (mutationError) => {
      setInternalError(
        conflictNoticeOf(mutationError) === null ? saveFailureReason(mutationError) : null,
      );
      announceSaveFailed(mutationError);
    },
  });
  const save = useMutation({
    mutationFn: (next: string) =>
      controlPlane.settings.saveSettings({ gateway_base_url: next }, version),
    onSuccess: () => {
      announceSaveApplied("连接地址已保存，基座网关已确认；所有用户读同一地址");
      setError(null);
      void queryClient.invalidateQueries({ queryKey: CONNECTION_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
    },
    onError: (mutationError) => {
      setError(conflictNoticeOf(mutationError) === null ? saveFailureReason(mutationError) : null);
      announceSaveFailed(mutationError);
    },
  });

  useEffect(() => {
    if (connection.data) setValue(connection.data.base_url);
  }, [connection.data]);

  const address = effectiveBaseUrl(connection.data);
  // baseline = 服务端当前值；保存成功 invalidate 后 fetch 回填，脏标记自然清零。
  const baseline = connection.data !== undefined ? { baseUrl: connection.data.base_url } : null;
  const { dirtyCount, isDirty, isDirtyField } = useDirtyFields(baseline, { baseUrl: value });
  const clientError = validateBaseUrl(value);
  const adminBaseline = adminItem ? { adminUrl: adminBaselineValue } : null;
  const { isDirty: adminIsDirty } = useDirtyFields(adminBaseline, { adminUrl: adminValue });
  const adminClientError = validateAdminBaseUrl(adminValue);
  const internalBaseline = internalItem ? { internalUrl: internalBaselineValue } : null;
  const { isDirty: internalIsDirty } = useDirtyFields(internalBaseline, {
    internalUrl: internalValue,
  });
  const internalClientError = validateInternalBaseUrl(internalValue);
  // W4-G：连接地址改了没保存就点左侧子导航/侧栏离开 → 出确认框。
  const leaveGuard = useDirtyGuard(isDirty || adminIsDirty || internalIsDirty);

  const resetField = () => {
    if (!baseline) return;
    setValue(baseline.baseUrl);
    setError(null);
  };

  const resetAdmin = () => {
    setAdminValue(adminBaselineValue);
    setAdminError(null);
  };

  const resetInternal = () => {
    setInternalValue(internalBaselineValue);
    setInternalError(null);
  };

  return (
    <>
      <SettingsGrid>
        <SettingsTile
          title="当前生效地址"
          hint="客户只能读，不能改。"
          className="md:col-span-3 xl:col-span-2"
        >
          <p className="break-all font-mono text-2sm text-title">
            {connection.isPending ? "读取中…" : address}
          </p>
          <p className="text-2xs text-faint">
            {connection.isPending
              ? "读取连接设置…"
              : connection.data?.configured
                ? "来源：运营设置显式配置"
                : isDataPlaneEnabled(connection.data)
                  ? dataPlanePortCopy("source-default", connection.data?.default_port)
                  : dataPlanePortCopy("source-disabled")}
          </p>
          {connection.data?.updated_at && (
            <p className="text-2xs text-faint">
              更新于 {fmtMs(Date.parse(connection.data.updated_at))}
            </p>
          )}
        </SettingsTile>
        <SettingsTile
          title="公网连接地址"
          hint={dataPlanePortCopy("base-url-hint")}
          action={
            <Badge tone={connection.data?.configured ? "success" : "neutral"}>
              {connection.data?.configured ? "已配置" : "自动"}
            </Badge>
          }
          className="md:col-span-3 xl:col-span-3"
        >
          {connection.isPending ? (
            <Skeleton className="h-8 w-full" />
          ) : connection.isError ? (
            <p className="text-2xs text-danger-text">
              连接设置加载失败：{connection.error.message}
            </p>
          ) : (
            <>
              <DirtyField
                dirty={isDirtyField("baseUrl")}
                onReset={resetField}
                resetLabel="恢复连接地址"
              >
                <div className="space-y-1.5">
                  <Input
                    className="h-8 font-mono"
                    placeholder={
                      isDataPlaneEnabled(connection.data)
                        ? defaultBaseUrl(connection.data?.default_port)
                        : "https://gateway.example.com"
                    }
                    value={value}
                    disabled={!canWrite}
                    onChange={(event) => {
                      setValue(event.target.value);
                      setError(null);
                    }}
                  />
                  {clientError !== null && (
                    <p className="text-2xs text-danger-text">{clientError}</p>
                  )}
                  <ConflictNotice
                    error={save.error}
                    onReload={() => {
                      save.reset();
                      setError(null);
                      void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
                      void queryClient.invalidateQueries({ queryKey: CONNECTION_QUERY_KEY });
                    }}
                    reloading={save.isPending}
                  />
                  {error !== null && (
                    <p className="text-2xs text-danger-text">这次没有生效：{error}</p>
                  )}
                  <SaveSlowHint pending={save.isPending} />
                </div>
              </DirtyField>
              {canWrite ? (
                <DirtyFooter count={dirtyCount} onResetAll={resetField} saving={save.isPending}>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={save.isPending}
                    onClick={() => save.mutate("")}
                  >
                    <ACTION_ICONS.restore className="h-3.5 w-3.5" /> 恢复默认
                  </Button>
                  <DirtySaveButton
                    dirty={isDirty}
                    pending={save.isPending}
                    savingLabel={SAVE_PENDING_LABEL}
                    onClick={() => save.mutate(value.trim())}
                    disabled={clientError !== null}
                  >
                    保存
                  </DirtySaveButton>
                </DirtyFooter>
              ) : (
                <p className="text-2xs text-faint">只读（缺少 settings:write）</p>
              )}
            </>
          )}
        </SettingsTile>
        <InternalAddressTile
          value={internalValue}
          configured={internalBaselineValue.length > 0}
          canWrite={canWrite}
          dirty={internalIsDirty}
          saving={internalSave.isPending}
          clientError={internalClientError}
          formError={internalError}
          conflictError={internalSave.error}
          onChange={(next) => {
            setInternalValue(next);
            setInternalError(null);
          }}
          onReset={resetInternal}
          onSave={() => internalSave.mutate(internalValue.trim())}
          onReload={() => {
            internalSave.reset();
            setInternalError(null);
            void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
          }}
        />
        <AdminAddressTile
          value={adminValue}
          configured={adminBaselineValue.length > 0}
          canWrite={canWrite}
          dirty={adminIsDirty}
          saving={adminSave.isPending}
          clientError={adminClientError}
          formError={adminError}
          conflictError={adminSave.error}
          onChange={(next) => {
            setAdminValue(next);
            setAdminError(null);
          }}
          onReset={resetAdmin}
          onSave={() => adminSave.mutate(adminValue.trim())}
          onReload={() => {
            adminSave.reset();
            setAdminError(null);
            void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
          }}
        />
        <SettingsTile
          title="端口约定"
          hint={dataPlanePortCopy("port-hint")}
          className="md:col-span-3 xl:col-span-6"
        >
          <p className="text-2xs text-faint">
            默认值不落库：用户平台只在显式配置公网地址时写入 gateway_base_url。
            {dataPlanePortCopy("reset-note")}
            端口为 0 或缺失表示基座网关未启用（外部基座网关），页面不会生成 host:0。
            同一份设置被连接密钥页、概览页与客户端配置示例统一读取。
          </p>
        </SettingsTile>
      </SettingsGrid>
      {leaveGuard}
    </>
  );
}

/** 「系统参数」表单的首屏三项（W10 票 68：报表币种、时区、请求正文记录）。 */
const SYSTEM_PRIMARY_KEYS = ["report_currency", "timezone", "payload_logging"] as const;

/** 单个字段的编辑控件：schema 决定是下拉还是输入框。 */
function SystemField({
  field,
  value,
  dirty,
  disabled,
  onChange,
  onReset,
}: {
  field: SettingFieldDef;
  value: string;
  dirty: boolean;
  disabled: boolean;
  onChange: (next: string) => void;
  onReset: () => void;
}) {
  return (
    <SettingsTile
      title={field.label}
      hint={
        <>
          {FIELD_DESCRIPTION_OVERRIDES[field.key] ?? field.description}
          <span className="ml-1 break-all font-mono text-2xs text-faint">{field.key}</span>
        </>
      }
      action={dirty ? <Badge tone="warning">已修改</Badge> : undefined}
    >
      <DirtyField dirty={dirty} onReset={onReset} resetLabel={"恢复" + field.label}>
        {field.kind === "select" ? (
          <Select
            value={value || (field.options[0]?.value ?? "")}
            onValueChange={onChange}
            disabled={disabled}
          >
            <SelectTrigger className="h-8">
              <SelectValue placeholder="选择值" />
            </SelectTrigger>
            <SelectContent>
              {field.options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <div className="flex items-center gap-1.5">
            <Input
              className={cn("h-8 tnum", field.kind === "text" && "font-mono")}
              aria-label={field.label}
              value={value}
              inputMode={field.kind === "number" ? "numeric" : "text"}
              disabled={disabled}
              onChange={(event) => onChange(event.target.value)}
            />
            {field.unit !== "" && (
              <span className="whitespace-nowrap text-2xs text-faint">{field.unit}</span>
            )}
          </div>
        )}
      </DirtyField>
    </SettingsTile>
  );
}

/**
 * 运营设置·系统参数：整个分区一个表单、一次保存（W10 票 68 丁-1）。
 *
 * 以前每个字段各点「编辑/保存」，改三项要八次点击。现在值先落在本地草稿里，
 * 底部一次 PUT /api/v1/settings（只带改动的键 + ops 段版本）；报表币种变了还会
 * 立刻把全站符号切过去，并让启动接口重取。
 */
function SystemSection({
  canWrite,
  items,
  groups,
  version,
}: {
  canWrite: boolean;
  items: SettingsItem[];
  groups: SettingGroupDef[];
  version?: number;
}) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const fields = useMemo(() => {
    const all = groups.flatMap((group) => group.fields);
    const known = new Set(all.map((field) => field.key));
    const unknown = items
      .filter((item) => !known.has(item.key) && !isRunInfoKey(item.key))
      .map(inferField);
    const merged = [...all, ...unknown];
    const rank = (key: string) => {
      const index = SYSTEM_PRIMARY_KEYS.indexOf(key as (typeof SYSTEM_PRIMARY_KEYS)[number]);
      return index === -1 ? SYSTEM_PRIMARY_KEYS.length : index;
    };
    return merged.sort((left, right) => rank(left.key) - rank(right.key));
  }, [groups, items]);
  const baseline = useMemo(() => {
    const server = new Map(items.map((item) => [item.key, item.value]));
    const values: Record<string, string> = {};
    for (const field of fields) values[field.key] = server.get(field.key) ?? field.default;
    return values;
  }, [fields, items]);
  const [draft, setDraft] = useState<Record<string, string>>(baseline);
  useEffect(() => {
    setDraft(baseline);
  }, [baseline]);
  const { dirtyCount, isDirty, isDirtyField } = useDirtyFields(baseline, draft);
  const leaveGuard = useDirtyGuard(isDirty);

  const save = useMutation({
    mutationFn: async () => {
      const values: Record<string, string> = {};
      for (const field of fields) {
        const next = (draft[field.key] ?? "").trim();
        if (next !== baseline[field.key]) values[field.key] = next;
      }
      // 把本次真正提交的键带回来：成功回调据此决定要不要立刻切换全站符号。
      const result = await controlPlane.settings.saveSettings(values, version);
      return { changed: values, result };
    },
    onSuccess: ({ changed }) => {
      setError(null);
      // 只有影响基座网关的项（请求正文是否记录）才会触发下发，其余只改用户平台。
      announceSaveApplied(
        changed.payload_logging !== undefined ? "系统参数已保存，基座网关已确认" : "系统参数已保存",
      );
      if (changed.report_currency !== undefined) {
        // 报表金额是服务端按币种算好的：符号换的同时要让在看的页面全部重取，
        // 否则会把旧币种的数字套上新符号（票 68 丁-1）。
        setReportCurrency(changed.report_currency);
        void queryClient.invalidateQueries();
        return;
      }
      void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
      void queryClient.invalidateQueries({ queryKey: BOOTSTRAP_QUERY_KEY });
    },
    onError: (mutationError) => {
      setError(conflictNoticeOf(mutationError) === null ? saveFailureReason(mutationError) : null);
      announceSaveFailed(mutationError);
    },
  });

  const resetAll = () => {
    setDraft(baseline);
    setError(null);
  };

  return (
    <div className="space-y-3">
      <SettingsGrid className="xl:grid-cols-4">
        {fields.map((field) => (
          <SystemField
            key={field.key}
            field={field}
            value={draft[field.key] ?? field.default}
            dirty={isDirtyField(field.key)}
            disabled={!canWrite}
            onChange={(next) => {
              setDraft((current) => ({ ...current, [field.key]: next }));
              setError(null);
            }}
            onReset={() =>
              setDraft((current) => ({ ...current, [field.key]: baseline[field.key] ?? "" }))
            }
          />
        ))}
      </SettingsGrid>
      <ConflictNotice
        error={save.error}
        onReload={() => {
          save.reset();
          setError(null);
          void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
        }}
        reloading={save.isPending}
      />
      {error !== null && <p className="text-2xs text-danger-text">这次没有生效：{error}</p>}
      {canWrite && (
        <DirtyFooter count={dirtyCount} onResetAll={resetAll} saving={save.isPending}>
          <DirtySaveButton
            dirty={isDirty}
            pending={save.isPending}
            savingLabel={SAVE_PENDING_LABEL}
            onClick={() => save.mutate()}
          >
            保存系统参数
          </DirtySaveButton>
        </DirtyFooter>
      )}
      <p className="text-2xs text-faint">
        设置项以用户平台为唯一权威：读取 GET /api/v1/settings，保存 PUT /api/v1/settings（values
        只带改动的键，一次提交）。保存失败保留页面原值并显示后端错误，不做静默本地覆盖。
      </p>
      {leaveGuard}
    </div>
  );
}

/** 运营设置·系统状态：网关、启动检查、后台任务、下发与回流全部并入这一套说法。 */
function RuntimeSection({
  items,
  canWrite,
  settingsLoading,
  settingsError,
}: {
  items: SettingsItem[];
  canWrite: boolean;
  settingsLoading: boolean;
  settingsError: string | null;
}) {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const status = useSystemStatus();
  const canReadConfig = can("config:read");
  const latest = useQuery({
    queryKey: ["config-revisions", "latest"],
    queryFn: async () => {
      const page = await controlPlane.config.revisions({ pageSize: 25 });
      return page.items[0] ?? null;
    },
    enabled: canReadConfig,
  });
  const apply = useMutation({
    mutationFn: () => controlPlane.config.apply("运营设置·失败后重试手动下发"),
    onSuccess: () => {
      // 下发后立即重读运行态与最近一条修订，不等下一轮 15 秒轮询。
      void queryClient.invalidateQueries({ queryKey: SYSTEM_STATUS_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: GATEWAY_RUNTIME_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ["config-revisions", "latest"] });
    },
  });
  const applyFeedback = useSaveFeedback(apply, {
    idleButtonLabel: "手动下发",
    describeApplied: (revision) => "已下发，配置修订 " + revision.id + "；新配置对经网关的请求生效",
  });
  return (
    <SectionCard
      title="系统状态"
      description="基座网关、启动检查、后台任务与配置下发的当前状态；运行态每 15 秒刷新。常规保存会自动下发，这里的「手动下发」只用于失败后重试。"
      actions={
        canWrite ? (
          <Button
            variant="outline"
            size="sm"
            disabled={apply.isPending}
            title="失败后重试用；成功保存会自动下发，不需要手动点"
            onClick={() => {
              if (!apply.isPending) apply.mutate();
            }}
          >
            <ACTION_ICONS.deploy className="h-3.5 w-3.5" /> {applyFeedback.buttonLabel}
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-4">
        <SaveFeedback feedback={applyFeedback} />
        {status.isPending ? (
          <div className="space-y-2">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : status.isError ? (
          <ErrorState
            title="系统状态加载失败"
            description={status.error.message}
            onRetry={() => void status.refetch()}
            retrying={status.isFetching}
          />
        ) : (
          <>
            <GatewayStatusSection runtime={status.data.runtime} />
            <StartupStatusSection
              startup={status.data.startup}
              unconfigured={isUnconfigured(status.data.runtime)}
            />
            <JobsSection jobs={status.data.jobs} />
            <RecentApplySection
              revision={latest.data}
              canRead={canReadConfig}
              loading={latest.isPending}
              lastApplyConfirmed={status.data.runtime.last_apply_confirmed}
            />
            <PullAndAttemptSection
              usagePull={status.data.usage_pull}
              lastAttemptPushAtMs={status.data.runtime.last_attempt_push_at_ms}
            />
          </>
        )}
        {settingsLoading ? (
          <Skeleton className="h-20 w-full" />
        ) : settingsError ? (
          <p className="text-2xs text-warning-text">部署运行参数读取失败：{settingsError}</p>
        ) : (
          <RunInfoSection items={items} />
        )}
      </div>
    </SectionCard>
  );
}

/** 运营设置：左侧子导航 + 连接地址 / 系统参数 / 系统状态（ticket 16）。 */
export function OpsSettingsPage() {
  const { section } = useParams<{ section?: string }>();
  const active = SECTIONS.find((item) => item.key === section) ?? SECTIONS[0]!;
  const { can } = usePermissions();
  const canWrite = can("settings:write");
  const settings = useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: () => controlPlane.settings.getSettings(),
  });
  // 票 51：四段版本都从 GET /settings 读取；本页只写 ops 段。
  const versions = settingsVersions(settings.data);
  const schema = useQuery({
    queryKey: SETTINGS_SCHEMA_KEY,
    queryFn: () => controlPlane.settings.getSettingsSchema(),
    ...queryOptions.dictionary(),
  });
  const items = normalizeSettings(settings.data);
  // 连接地址有独立的读写交互（/api/v1/connection），汇率有自己的读写接口
  // （/api/v1/settings/fx）；系统参数只渲染其余分组。
  const allSchemaGroups = schema.data?.groups ?? [];
  const schemaGroups = allSchemaGroups.filter(
    (group) => group.key !== "connection" && group.key !== "fx",
  );
  // 连接地址与汇率各自有专属分区，它们的键不再出现在系统参数表单里。
  const ownedKeys = new Set(
    allSchemaGroups
      .filter((group) => group.key === "connection" || group.key === "fx")
      .flatMap((group) => group.fields.map((field) => field.key)),
  );
  const systemItems = items.filter((item) => !ownedKeys.has(item.key));
  const reportCurrency = items.find((item) => item.key === "report_currency")?.value || "USD";

  return (
    <div className="space-y-3">
      <PageHeader
        title="运营设置"
        description="用户平台级配置：顶部为页面内子导航；这里的改动影响所有控制台用户。"
      />
      {!canWrite && (
        <p className="rounded-lg border border-border bg-surface px-3 py-2.5 text-2sm text-faint">
          只读账号：修改运营设置需要 settings:write
          权限，下方输入框与保存按钮保持禁用；需要改动请联系管理员开通。
        </p>
      )}
      <div className="space-y-4">
        <nav
          aria-label="运营设置子导航"
          className="flex gap-1 overflow-x-auto border-b border-border"
        >
          {SECTIONS.map((item) => (
            <NavLink
              key={item.key}
              to={"/ops-settings/" + item.key}
              title={item.hint}
              className={({ isActive }) =>
                cn(
                  "-mb-px flex shrink-0 items-center gap-2 border-b-2 px-3 py-2 text-2sm transition-colors",
                  isActive || active.key === item.key
                    ? "border-primary text-primary"
                    : "border-transparent text-body hover:border-border hover:text-title",
                )
              }
            >
              <item.icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
              <span className="font-medium">{item.label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="min-w-0">
          {active.key === "connection" && (
            <ConnectionSection
              canWrite={canWrite && settings.isSuccess}
              version={versions.ops}
              items={items}
            />
          )}
          {active.key === "system" &&
            (settings.isPending || schema.isPending ? (
              <SettingsGrid>
                {Array.from({ length: 6 }, (_, index) => (
                  <Skeleton key={index} className="h-28 w-full" />
                ))}
              </SettingsGrid>
            ) : settings.isError || schema.isError ? (
              <ErrorState
                title="系统参数加载失败"
                description={(settings.error ?? schema.error)?.message ?? "未知错误"}
                onRetry={() => {
                  void settings.refetch();
                  void schema.refetch();
                }}
                retrying={settings.isFetching || schema.isFetching}
              />
            ) : (
              <SystemSection
                canWrite={canWrite}
                items={systemItems}
                groups={schemaGroups}
                version={versions.ops}
              />
            ))}
          {active.key === "fx" && (
            <FxSection canWrite={canWrite && settings.isSuccess} reportCurrency={reportCurrency} />
          )}
          {active.key === "runtime" && (
            <RuntimeSection
              items={items}
              canWrite={canWrite}
              settingsLoading={settings.isPending}
              settingsError={settings.isError ? settings.error.message : null}
            />
          )}
        </div>
      </div>
    </div>
  );
}