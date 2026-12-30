import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { queryOptions } from "@/lib/query-options";
import { isUnconfigured } from "@/lib/runtime-status";
import { ErrorState, SectionCard } from "@/components/governance/panel";
import { StaleDataNotice } from "@/components/admin/stale-data-notice";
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
import { StatusBadge } from "@/components/ui/status-badge";
import { TabBar } from "@/components/ui/tabs";
import type { AddressTestOut } from "@/generated/contract";
import { ConnectionAddressesTile } from "@/components/ops-settings/connection-addresses";
import {
  addressSaveRequest,
  connectionAddressErrors,
  type ConnectionAddressKey,
  type ConnectionAddressValues,
} from "@/components/ops-settings/connection-addresses-model";
import { FxSection } from "@/components/ops-settings/fx-section";
import {
  OpsVerificationNotice,
  opsDraftMatchesServer,
  reconcileOpsDraftAfterServer,
  SERVER_NOT_WRITTEN_NOTICE,
  type OpsStringRecord,
  type SaveVerificationNotice,
} from "@/components/ops-settings/ops-save-verification";
import { OidcSection } from "@/components/ops-settings/oidc-section";
import { controlPlane } from "@/lib/control-plane";
import { BOOTSTRAP_QUERY_KEY } from "@/lib/bootstrap";
import { commitReportCurrency, savedReportCurrency } from "@/lib/report-currency";
import { errorMessage } from "@/lib/control-plane/errors";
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
  refreshActiveQueriesOrThrow,
  useSaveFeedback,
} from "@/lib/save-feedback";
import { useDirtyFields } from "@/lib/use-dirty-fields";
import { useDirtyGuard } from "@/lib/use-dirty-guard";
import {
  ADDRESSES_QUERY_KEY,
  CONNECTION_QUERY_KEY,
  opsSettingsSectionPath,
  useAddressSnapshot,
  useConnection,
} from "@/lib/settings-ia";
import { dataPlanePortCopy } from "@/lib/url";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/layout/page-header";

const SETTINGS_KEY = ["settings"] as const;
const SETTINGS_SCHEMA_KEY = ["settings", "schema"] as const;
type SectionKey = "connection" | "system" | "fx" | "runtime" | "oidc";

const SECTIONS: Array<{ key: SectionKey; label: string }> = [
  { key: "connection", label: "连接地址" },
  { key: "system", label: "系统参数" },
  { key: "fx", label: "汇率" },
  { key: "runtime", label: "系统状态" },
  { key: "oidc", label: "单点登录" },
];

/** 个别设置键的 UI 说明文案（覆盖 schema 通用描述）；键 absent 时不影响其它字段。 */
const FIELD_DESCRIPTION_OVERRIDES: Record<string, string> = {
  // ADR-021：正文记录开关的说明基调——磁盘线性增长 + 敏感内容合规提示。
  payload_logging:
    "metadata 只记元数据；full 额外记录请求/响应正文（prompt 与 completion），磁盘随流量线性增长并随日志保留期清理；正文含用户敏感内容，开启前请评估合规要求。",
};

function connectionBaselineFromItems(items: SettingsItem[]): ConnectionAddressValues {
  return {
    gateway_base_url: items.find((item) => item.key === "gateway_base_url")?.value ?? "",
    gateway_internal_url: items.find((item) => item.key === "gateway_internal_url")?.value ?? "",
    gateway_admin_url: items.find((item) => item.key === "gateway_admin_url")?.value ?? "",
  };
}

/**
 * 运营设置·连接地址（W10 票 03）。
 *
 * 三个地址共用一次保存、一个 ops 版本号与一个脏数据守卫；任一字段校验失败
 * 或服务端拒绝时三个字段都不落库。公开地址留空时仍跟随浏览器，不在服务端
 * 伪造默认值。
 */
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
  const snapshot = useAddressSnapshot();
  // 部署提供的基座网关端口：公开地址留空时页面用它补出「浏览器实际会用的地址」。
  const connection = useConnection();

  // baseline = 服务端当前值；父级 items 已稳定，只有真实值变化才生成新对象。
  const baseline = useMemo<ConnectionAddressValues>(() => connectionBaselineFromItems(items), [items]);
  const [values, setValues] = useState<ConnectionAddressValues>(baseline);
  const baselineRef = useRef(baseline);
  const [verificationNotice, setVerificationNotice] = useState<SaveVerificationNotice | null>(null);
  useEffect(() => {
    const previousBaseline = baselineRef.current;
    baselineRef.current = baseline;
    // 引用变化但值相同（父级重渲染/轮询同一响应）不动草稿；只有服务端真实推进时才按语义收敛。
    setValues((current) => reconcileOpsDraftAfterServer(current, previousBaseline, baseline));
  }, [baseline]);

  const { dirtyFields, dirtyCount, isDirty } = useDirtyFields(baseline, values);
  // 只校验本次改过的字段：升级前保存的旧地址可能不合新规则，未修改时不阻塞
  // 其他地址保存（保存请求也只提交脏字段，服务端只校验提交的键）。
  const clientErrors = connectionAddressErrors(values, dirtyFields);

  // 连接测试（W10 票 65）只是展示：自己的状态、自己的请求，绝不写回 values 或
  // 参与 dirty/save。seq 用来丢弃用户改值后迟到的旧结果。
  const [testResults, setTestResults] = useState<
    Partial<Record<ConnectionAddressKey, AddressTestOut>>
  >({});
  const [testErrors, setTestErrors] = useState<Partial<Record<ConnectionAddressKey, string>>>({});
  const [testingField, setTestingField] = useState<ConnectionAddressKey | null>(null);
  const testSeq = useRef(0);

  const forgetTest = (key: ConnectionAddressKey) => {
    setTestResults((previous) => {
      if (!(key in previous)) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
    setTestErrors((previous) => {
      if (!(key in previous)) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  };

  const cancelPendingTest = () => {
    testSeq.current += 1;
    setTestingField(null);
  };

  const runTest = (key: ConnectionAddressKey, baseUrl: string) => {
    const seq = testSeq.current + 1;
    testSeq.current = seq;
    setTestingField(key);
    forgetTest(key);
    controlPlane.settings
      .testAddress(key, baseUrl)
      .then((result) => {
        if (testSeq.current !== seq) return;
        setTestResults((previous) => ({ ...previous, [key]: result }));
        setTestingField(null);
      })
      .catch((error: unknown) => {
        if (testSeq.current !== seq) return;
        setTestErrors((previous) => ({ ...previous, [key]: errorMessage(error) }));
        setTestingField(null);
      });
  };

  const save = useMutation({
    mutationFn: () => {
      const request = addressSaveRequest(baseline, values, version);
      return controlPlane.settings.saveSettings(request.values, request.version);
    },
    onMutate: () => setVerificationNotice(null),
    onSuccess: () => {
      setVerificationNotice(null);
      void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
      void queryClient.invalidateQueries({ queryKey: CONNECTION_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: ADDRESSES_QUERY_KEY });
    },
  });
  const saveFeedback = useSaveFeedback(save, {
    idleButtonLabel: "保存",
    describeApplied: () => "连接地址已保存；三个地址下一次请求使用新值，客户仍只看到公开地址",
  });
  // F03：真正等待最新连接地址与设置返回；读取失败抛出以保留 SaveFeedback 锁定与草稿。
  // 核对成功只解锁：读回值仍不含用户草稿时明确告知未写入/草稿保留，由用户手动再保存。
  const reloadLatest = async (): Promise<void> => {
    const wasUncertain = saveFeedback.phase === "uncertain";
    setVerificationNotice(null);
    await refreshActiveQueriesOrThrow(queryClient, [
      SETTINGS_KEY,
      CONNECTION_QUERY_KEY,
      ADDRESSES_QUERY_KEY,
    ]);
    if (!wasUncertain) return;
    const freshRaw = queryClient.getQueryData<Parameters<typeof normalizeSettings>[0]>(SETTINGS_KEY);
    const freshBaseline = connectionBaselineFromItems(normalizeSettings(freshRaw));
    setVerificationNotice(opsDraftMatchesServer(freshBaseline, values) ? null : SERVER_NOT_WRITTEN_NOTICE);
  };

  // W4-G：任一地址改了没保存就点左侧子导航/侧栏离开 → 出确认框。
  const leaveGuard = useDirtyGuard(isDirty);

  const change = (key: ConnectionAddressKey, next: string) => {
    cancelPendingTest();
    forgetTest(key);
    setValues((previous) => ({ ...previous, [key]: next }));
  };

  const resetField = (key: ConnectionAddressKey) => {
    cancelPendingTest();
    forgetTest(key);
    setValues((previous) => ({ ...previous, [key]: baseline[key] }));
  };

  const resetAll = () => {
    cancelPendingTest();
    setTestResults({});
    setTestErrors({});
    save.reset();
    setVerificationNotice(null);
    setValues(baseline);
  };

  const clearAll = () => {
    cancelPendingTest();
    setTestResults({});
    setTestErrors({});
    save.reset();
    setVerificationNotice(null);
    setValues({
      gateway_base_url: "",
      gateway_internal_url: "",
      gateway_admin_url: "",
    });
  };

  return (
    <>
      <SettingsGrid>
        <ConnectionAddressesTile
          values={values}
          defaultPort={connection.data?.default_port ?? null}
          snapshot={snapshot.data}
          snapshotLoading={snapshot.isPending}
          snapshotError={snapshot.isError ? snapshot.error.message : null}
          canWrite={canWrite}
          dirtyFields={dirtyFields}
          saving={save.isPending}
          saveLocked={saveFeedback.locked}
          saveVerifying={saveFeedback.verifying}
          saveFeedback={
            <>
              <SaveFeedback feedback={saveFeedback} onReload={reloadLatest} />
              <OpsVerificationNotice notice={verificationNotice} />
            </>
          }
          clientErrors={clientErrors}
          formError={null}
          conflictError={null}
          testResults={testResults}
          testErrors={testErrors}
          testingField={testingField}
          onTest={runTest}
          onChange={change}
          onReset={resetField}
          onResetAll={resetAll}
          onClearAll={clearAll}
          onSave={() => {
            if (dirtyCount > 0 && !save.isPending && !saveFeedback.locked) save.mutate();
          }}
          onReload={() => {
            void reloadLatest().catch(() => undefined);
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
            同一份设置被密钥管理页、快速上手页与客户端配置示例统一读取。
          </p>
        </SettingsTile>
      </SettingsGrid>
      {leaveGuard}
    </>
  );
}

/** 「系统参数」表单的首屏三项（W10 票 68：报表币种、时区、请求正文记录）。 */
const SYSTEM_PRIMARY_KEYS = ["report_currency", "timezone", "payload_logging"] as const;

function systemBaselineFromFields(fields: readonly SettingFieldDef[], items: SettingsItem[]): OpsStringRecord {
  const server = new Map(items.map((item) => [item.key, item.value]));
  const values: Record<string, string> = {};
  for (const field of fields) values[field.key] = server.get(field.key) ?? field.default;
  return values;
}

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
      action={dirty ? <StatusBadge tone="warning">已修改</StatusBadge> : undefined}
    >
      <DirtyField dirty={dirty} onReset={onReset} resetLabel={"撤销" + field.label}>
        {field.kind === "select" ? (
          <Select
            value={value || (field.options[0]?.value ?? "")}
            onValueChange={onChange}
            disabled={disabled}
          >
            <SelectTrigger aria-label={field.label}>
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
              className={cn("tnum", field.kind === "text" && "font-mono")}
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
  const baseline = useMemo(() => systemBaselineFromFields(fields, items), [fields, items]);
  const [draft, setDraft] = useState<Record<string, string>>(baseline);
  const baselineRef = useRef(baseline);
  const [verificationNotice, setVerificationNotice] = useState<SaveVerificationNotice | null>(null);
  useEffect(() => {
    const previousBaseline = baselineRef.current;
    baselineRef.current = baseline;
    // refetch 中/失败/同一响应重渲染时 previous 与 next 值相同，绝不重置草稿；
    // 只有服务端确认的新基线且本地未分叉（或草稿确已落库）才收敛。
    setDraft((current) => reconcileOpsDraftAfterServer(current, previousBaseline, baseline));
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
    onMutate: () => setVerificationNotice(null),
    onSuccess: ({ changed, result }) => {
      setVerificationNotice(null);
      const currency = savedReportCurrency(result, changed);
      if (currency !== undefined) {
        // 报表金额由服务端按币种算好：保存成功只更新唯一 bootstrap 缓存并让页面重取（ARC-05）。
        commitReportCurrency(currency);
        void queryClient.invalidateQueries();
        return;
      }
      void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
      void queryClient.invalidateQueries({ queryKey: BOOTSTRAP_QUERY_KEY });
    },
  });
  const saveFeedback = useSaveFeedback(save, {
    idleButtonLabel: "保存系统参数",
    describeApplied: ({ changed }) =>
      changed.payload_logging !== undefined
        ? "系统参数已保存，基座网关已确认"
        : "系统参数已保存",
  });
  // 核对成功只解锁，不把服务器旧值写回草稿，也不自动重发 PUT。
  // 若成功读回仍与本地草稿不一致，持续显示“服务器未写入/草稿保留/可手动再保存”。
  const reloadLatest = async (): Promise<void> => {
    const wasUncertain = saveFeedback.phase === "uncertain";
    setVerificationNotice(null);
    await refreshActiveQueriesOrThrow(queryClient, [SETTINGS_KEY, BOOTSTRAP_QUERY_KEY]);
    if (!wasUncertain) return;
    const freshRaw = queryClient.getQueryData<Parameters<typeof normalizeSettings>[0]>(SETTINGS_KEY);
    const freshBaseline = systemBaselineFromFields(fields, normalizeSettings(freshRaw));
    setVerificationNotice(opsDraftMatchesServer(freshBaseline, draft) ? null : SERVER_NOT_WRITTEN_NOTICE);
  };

  const resetAll = () => {
    setVerificationNotice(null);
    setDraft(baseline);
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
            }}
            onReset={() =>
              setDraft((current) => ({ ...current, [field.key]: baseline[field.key] ?? "" }))
            }
          />
        ))}
      </SettingsGrid>
      <SaveFeedback feedback={saveFeedback} onReload={reloadLatest} />
      <OpsVerificationNotice notice={verificationNotice} />
      {canWrite && (
        <DirtyFooter
          count={dirtyCount}
          onResetAll={resetAll}
          saving={save.isPending}
          locked={saveFeedback.locked}
          lockedLabel={
            saveFeedback.verifying
              ? "正在核对服务端结果，暂不能再次保存"
              : "保存结果待核对，请先刷新核对；暂不能再次保存"
          }
        >
          <DirtySaveButton
            dirty={isDirty}
            pending={save.isPending}
            disabled={saveFeedback.locked}
            savingLabel={SAVE_PENDING_LABEL}
            title={
              saveFeedback.locked
                ? saveFeedback.verifying
                  ? "正在刷新核对服务端最新设置，完成前不能再次保存；请等待核对结果返回。"
                  : "上次保存结果待核对：先点「刷新核对」确认服务端是否已保存，完成前不能再次保存。"
                : undefined
            }
            onClick={() => {
              if (!saveFeedback.locked) save.mutate();
            }}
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
  onRetrySettings,
}: {
  items: SettingsItem[];
  canWrite: boolean;
  settingsLoading: boolean;
  settingsError: string | null;
  onRetrySettings: () => void;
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
  // 下发后立即重读运行态与最近一条修订，不等下一轮 15 秒轮询；F03：超时的「刷新核对」
  // 等待真实回读完成并检查活跃查询是否失败，失败向上抛以保留 SaveFeedback 锁定与错误原因。
  const refreshRuntime = () =>
    refreshActiveQueriesOrThrow(queryClient, [
      SYSTEM_STATUS_QUERY_KEY,
      GATEWAY_RUNTIME_QUERY_KEY,
      ["config-revisions", "latest"],
    ]);
  const refreshRuntimeQuietly = () => {
    void refreshRuntime().catch(() => undefined);
  };
  const apply = useMutation({
    mutationFn: () => controlPlane.config.apply("运营设置·失败后重试手动下发"),
    onSuccess: refreshRuntimeQuietly,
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
            variant="secondary"
            size="sm"
            disabled={apply.isPending || applyFeedback.locked}
            title={
              applyFeedback.verifying
                ? "正在刷新核对运行态与最近修订，完成前不能再次手动下发；请等待核对结果返回"
                : applyFeedback.locked
                  ? "上次下发结果待核对：先点「刷新核对」，确认这次下发有没有生效，完成前不能再次下发"
                  : "失败后重试用；成功保存会自动下发，不需要手动点"
            }
            onClick={() => {
              if (!apply.isPending && !applyFeedback.locked) apply.mutate();
            }}
          >
            <ACTION_ICONS.deploy className="h-3.5 w-3.5" /> {applyFeedback.buttonLabel}
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-4">
        <SaveFeedback feedback={applyFeedback} onReload={refreshRuntime} />
        {status.isError && status.data !== undefined ? (
          <StaleDataNotice
            what="系统状态"
            onRetry={() => void status.refetch()}
            retrying={status.isFetching}
          />
        ) : null}
        {status.isPending ? (
          <div className="space-y-2">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : status.isError && status.data === undefined ? (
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
              error={latest.isError ? latest.error.message : null}
              errorWithData={latest.data !== undefined}
              onRetry={() => void latest.refetch()}
              retrying={latest.isFetching}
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
          <div className="flex flex-wrap items-center gap-2 text-2xs text-warning-text">
            <span>部署运行参数读取失败：{settingsError}</span>
            <Button
              variant="link"
              size="sm"
              className="h-auto px-0 text-2xs"
              onClick={onRetrySettings}
            >
              重试
            </Button>
          </div>
        ) : (
          <RunInfoSection items={items} />
        )}
      </div>
    </SectionCard>
  );
}

/**
 * 运营设置子导航（规范 8.2）：统一页签条，固定一行、不换行不横向滚动。
 */
export function OpsSettingsTabs({ activeKey }: { activeKey: SectionKey }) {
  const navigate = useNavigate();
  return (
    <TabBar
      ariaLabel="运营设置子导航"
      items={SECTIONS.map(({ key, label }) => ({ key, label }))}
      value={activeKey}
      onValueChange={(key) => navigate(opsSettingsSectionPath(key))}
    />
  );
}

/** 运营设置：连接地址 / 系统参数 / 汇率 / 系统状态 / 单点登录（ticket 16）。 */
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
  // 派生数组只在真实源数据变化时重建。isFetching/isError/父级其它重渲染
  // 必须保持 items/groups/systemItems 引用稳定，否则子表单的基线会被误判为新服务端值。
  const items = useMemo(() => normalizeSettings(settings.data), [settings.data]);
  // 连接地址读写同一份 /api/v1/settings，并单独读取地址快照；汇率有自己的读写
  // 接口（/api/v1/settings/fx）；系统参数只渲染其余分组。
  const allSchemaGroups = useMemo(() => schema.data?.groups ?? [], [schema.data]);
  const schemaGroups = useMemo(
    () => allSchemaGroups.filter((group) => group.key !== "connection" && group.key !== "fx"),
    [allSchemaGroups],
  );
  // 连接地址与汇率各自有专属分区，它们的键不再出现在系统参数表单里。
  const ownedKeys = useMemo(
    () =>
      new Set(
        allSchemaGroups
          .filter((group) => group.key === "connection" || group.key === "fx")
          .flatMap((group) => group.fields.map((field) => field.key)),
      ),
    [allSchemaGroups],
  );
  const systemItems = useMemo(() => items.filter((item) => !ownedKeys.has(item.key)), [items, ownedKeys]);
  const reportCurrency = items.find((item) => item.key === "report_currency")?.value || "USD";

  return (
    <div className="space-y-3">
      <PageHeader title="运营设置" />
      {!canWrite && (
        <p className="rounded-lg border border-border bg-surface px-3 py-2.5 text-2sm text-faint">
          只读账号：修改运营设置需要 settings:write
          权限，下方输入框与保存按钮保持禁用；需要改动请联系管理员开通。
        </p>
      )}
      <div className="space-y-4">
        <OpsSettingsTabs activeKey={active.key} />

        <div className="min-w-0">
          {active.key === "connection" &&
            (settings.isPending ? (
              <SettingsGrid>
                {Array.from({ length: 6 }, (_, index) => (
                  <Skeleton key={index} className="h-28 w-full" />
                ))}
              </SettingsGrid>
            ) : settings.data === undefined ? (
              <ErrorState
                title="连接地址加载失败"
                description={settings.error?.message ?? "未知错误"}
                onRetry={() => void settings.refetch()}
                retrying={settings.isFetching}
              />
            ) : (
              <>
                {settings.isError ? (
                  <StaleDataNotice
                    className="mb-3"
                    what="连接地址设置"
                    onRetry={() => void settings.refetch()}
                    retrying={settings.isFetching}
                  />
                ) : null}
                <ConnectionSection
                  canWrite={canWrite}
                  version={versions.ops}
                  items={items}
                />
              </>
            ))}
          {active.key === "system" &&
            (settings.isPending || schema.isPending ? (
              <SettingsGrid>
                {Array.from({ length: 6 }, (_, index) => (
                  <Skeleton key={index} className="h-28 w-full" />
                ))}
              </SettingsGrid>
            ) : (settings.isError && settings.data === undefined) ||
              (schema.isError && schema.data === undefined) ? (
              <ErrorState
                title="系统参数加载失败"
                description={
                  (settings.data === undefined ? settings.error : schema.error)?.message ??
                  "未知错误"
                }
                onRetry={() => {
                  void settings.refetch();
                  void schema.refetch();
                }}
                retrying={settings.isFetching || schema.isFetching}
              />
            ) : (
              <>
                {settings.isError || schema.isError ? (
                  <StaleDataNotice
                    className="mb-3"
                    what="系统参数"
                    onRetry={() => {
                      void settings.refetch();
                      void schema.refetch();
                    }}
                    retrying={settings.isFetching || schema.isFetching}
                  />
                ) : null}
                <SystemSection
                  canWrite={canWrite}
                  items={systemItems}
                  groups={schemaGroups}
                  version={versions.ops}
                />
              </>
            ))}
          {active.key === "fx" &&
            (settings.isPending ? (
              <SettingsGrid>
                {Array.from({ length: 6 }, (_, index) => (
                  <Skeleton key={index} className="h-28 w-full" />
                ))}
              </SettingsGrid>
            ) : settings.data === undefined ? (
              <ErrorState
                title="汇率设置加载失败"
                description={settings.error?.message ?? "未知错误"}
                onRetry={() => void settings.refetch()}
                retrying={settings.isFetching}
              />
            ) : (
              <>
                {settings.isError ? (
                  <StaleDataNotice
                    className="mb-3"
                    what="汇率设置"
                    onRetry={() => void settings.refetch()}
                    retrying={settings.isFetching}
                  />
                ) : null}
                <FxSection canWrite={canWrite} reportCurrency={reportCurrency} />
              </>
            ))}
          {active.key === "oidc" && <OidcSection canWrite={canWrite} />}
          {active.key === "runtime" && (
            <RuntimeSection
              items={items}
              canWrite={canWrite}
              settingsLoading={settings.isPending}
              settingsError={settings.isError ? settings.error.message : null}
              onRetrySettings={() => void settings.refetch()}
            />
          )}
        </div>
      </div>
    </div>
  );
}
