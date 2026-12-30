import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";

import { ErrorState, SectionCard } from "@/components/governance/panel";
import { SettingsFieldGrid } from "@/components/settings/tile";
import { describeApiError } from "@/components/users/api-error";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DetailList, DetailRow } from "@/components/ui/detail-row";
import { DirtyFooter, DirtySaveButton } from "@/components/ui/dirty-field";
import { Field, RequiredFieldsNote } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Switch } from "@/components/ui/switch";
import type { OidcSettingsOut, OidcTestOut } from "@/generated/contract";
import { copyText } from "@/lib/clipboard";
import { controlPlane } from "@/lib/control-plane";
import { fmtMs } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import { toast } from "@/lib/notify";
import {
  OIDC_SETTINGS_QUERY_KEY,
  OIDC_STATUS_QUERY_KEY,
  oidcDraftFromSettings,
  oidcDraftSignature,
  oidcIsUnconfigured,
  oidcSaveBlockReason,
  oidcSaveBodyFromDraft,
  oidcSwitchState,
  oidcTestBodyFromDraft,
  type OidcDraft,
} from "@/lib/oidc";
import { queryOptions } from "@/lib/query-options";
import {
  SAVE_PENDING_LABEL,
  SAVE_VERIFYING_TEXT,
  SaveFeedback,
  useSaveFeedback,
} from "@/lib/save-feedback";
import { useDirtyFields } from "@/lib/use-dirty-fields";
import { useDirtyGuard } from "@/lib/use-dirty-guard";

const OIDC_SECTION_TITLE = "单点登录（OIDC）";
const OIDC_SECTION_DESCRIPTION =
  "配置标准 OIDC 身份提供方。启用后登录页会显示单点登录入口；只有当前草稿测试通过后才能保存为启用状态。";

/** 服务端只保留最近一次测试的结论；无法反推出测试时的精确草稿时用这个哨兵标记需重测。 */
const STALE_TEST_SIGNATURE = "oidc-test-before-current-draft";

const METADATA_FIELDS = [
  "issuer",
  "authorization_endpoint",
  "token_endpoint",
  "userinfo_endpoint",
  "jwks_uri",
] as const;

interface ServerFormState {
  draft: OidcDraft;
  testedSignature: string | null;
  lastSubmittedSignature: string | null;
  lastTest: OidcTestOut | null;
}

function testFromSettings(settings: OidcSettingsOut): OidcTestOut | null {
  if (settings.tested_at_ms === null) return null;
  const message = settings.tested
    ? "当前保存的配置已通过测试，可以继续启用或修改；修改后需要重新测试。"
    : settings.test_ok
      ? "上次测试通过，但已保存的配置与测试时不同，需要重新测试。"
      : settings.test_error || "上次测试未通过，请修正配置后重新测试。";
  return {
    ok: settings.tested ? true : settings.test_ok,
    message,
    tested_at_ms: settings.tested_at_ms,
    metadata: settings.metadata,
  };
}

function stateFromServer(settings: OidcSettingsOut): ServerFormState {
  const draft = oidcDraftFromSettings(settings);
  const signature = oidcDraftSignature(draft);
  let lastSubmittedSignature: string | null = null;
  if (settings.tested) lastSubmittedSignature = signature;
  else if (settings.tested_at_ms !== null) {
    lastSubmittedSignature = settings.test_ok ? STALE_TEST_SIGNATURE : signature;
  }
  return {
    draft,
    testedSignature: settings.tested ? signature : null,
    lastSubmittedSignature,
    lastTest: testFromSettings(settings),
  };
}

function OidcSettingsSkeleton() {
  return (
    <div data-oidc-state="loading">
      <SectionCard title={OIDC_SECTION_TITLE} description={OIDC_SECTION_DESCRIPTION}>
        <div className="space-y-4" role="status" aria-label="正在读取单点登录配置">
          <Skeleton className="h-16 w-full" />
          <SettingsFieldGrid>
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
          </SettingsFieldGrid>
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </SectionCard>
    </div>
  );
}

/** 运营设置·单点登录（OIDC）：配置、拉取信息并测试、保存并启用。 */
export function OidcSection({ canWrite }: { canWrite: boolean }) {
  const settingsQuery = useQuery({
    queryKey: OIDC_SETTINGS_QUERY_KEY,
    queryFn: () => controlPlane.oidc.getSettings(),
    ...queryOptions.detail(),
  });

  if (settingsQuery.isPending) return <OidcSettingsSkeleton />;

  // F03：已有数据时的后台/核对回读失败不再把整张表单替换成 ErrorState（那会丢草稿）；
  // 失败留给 SaveFeedback 就地显示，表单保持挂载可重试。只有首次加载无数据才显示整页错误。
  if (settingsQuery.isError && settingsQuery.data === undefined) {
    return (
      <div data-oidc-state="error">
        <ErrorState
          title="单点登录配置加载失败"
          description={
            "无法读取单点登录配置：" +
            describeApiError(settingsQuery.error) +
            "。请确认网络与 settings:read 权限后重试。"
          }
          onRetry={() => void settingsQuery.refetch()}
          retrying={settingsQuery.isFetching}
        />
      </div>
    );
  }

  const reloadSettings = async (): Promise<OidcSettingsOut> => {
    const result = await settingsQuery.refetch();
    if (result.isError || result.data === undefined) {
      throw (
        result.error ??
        new Error("服务端没有返回最新的单点登录配置，请检查网络后重试")
      );
    }
    return result.data;
  };

  return (
    <OidcSettingsForm
      settings={settingsQuery.data}
      canWrite={canWrite}
      refetching={settingsQuery.isFetching}
      onReload={reloadSettings}
    />
  );
}

function OidcSettingsForm({
  settings,
  canWrite,
  refetching,
  onReload,
}: {
  settings: OidcSettingsOut;
  canWrite: boolean;
  refetching: boolean;
  /** F03：真正等待最新单点登录配置返回；读取失败必须 reject，供 SaveFeedback 保留草稿/锁定。 */
  onReload: () => Promise<OidcSettingsOut>;
}) {
  const queryClient = useQueryClient();
  const initial = stateFromServer(settings);
  const [draft, setDraft] = useState<OidcDraft>(initial.draft);
  const [testedSignature, setTestedSignature] = useState<string | null>(
    initial.testedSignature,
  );
  const [lastSubmittedSignature, setLastSubmittedSignature] = useState<string | null>(
    initial.lastSubmittedSignature,
  );
  const [lastTest, setLastTest] = useState<OidcTestOut | null>(initial.lastTest);
  const [testRequestError, setTestRequestError] = useState<string | null>(null);

  const applyServerState = useCallback((server: OidcSettingsOut) => {
    const next = stateFromServer(server);
    setDraft(next.draft);
    setTestedSignature(next.testedSignature);
    setLastSubmittedSignature(next.lastSubmittedSignature);
    setLastTest(next.lastTest);
    setTestRequestError(null);
  }, []);

  useEffect(() => {
    applyServerState(settings);
  }, [settings, applyServerState]);

  const baseline = useMemo(() => oidcDraftFromSettings(settings), [settings]);
  const { dirtyCount, isDirty } = useDirtyFields(baseline, draft);
  const leaveGuard = useDirtyGuard(isDirty);

  const save = useMutation({
    mutationFn: (next: OidcDraft) => controlPlane.oidc.saveSettings(oidcSaveBodyFromDraft(next)),
    onSuccess: (saved) => {
      applyServerState(saved);
      queryClient.setQueryData(OIDC_SETTINGS_QUERY_KEY, saved);
      queryClient.setQueryData(OIDC_STATUS_QUERY_KEY, { enabled: saved.enabled });
    },
  });

  const test = useMutation({
    mutationFn: (next: OidcDraft) => controlPlane.oidc.testSettings(oidcTestBodyFromDraft(next)),
    onSuccess: (result, submitted) => {
      const signature = oidcDraftSignature(submitted);
      setLastSubmittedSignature(signature);
      setTestedSignature(result.ok ? signature : null);
      setLastTest(result);
      setTestRequestError(null);
    },
    onError: (error, submitted) => {
      const signature = oidcDraftSignature(submitted);
      setLastSubmittedSignature(signature);
      setTestedSignature(null);
      setLastTest(null);
      setTestRequestError(describeApiError(error));
    },
  });

  const saveFeedback = useSaveFeedback(save, {
    idleButtonLabel: "保存单点登录设置",
    describeApplied: (saved) =>
      saved.enabled
        ? "单点登录设置已保存并启用；登录页现在会显示单点登录入口。"
        : "单点登录设置已保存；当前为停用状态，登录页不显示单点登录入口。",
  });

  const draftSignature = oidcDraftSignature(draft);
  const testedMatches = testedSignature !== null && testedSignature === draftSignature;
  const needsRetest = lastSubmittedSignature !== null && lastSubmittedSignature !== draftSignature;
  const busy = test.isPending || save.isPending;
  const editLocked = !canWrite || save.isPending || saveFeedback.locked;
  const unconfigured = oidcIsUnconfigured(settings);
  const readonlyReason =
    "只读账号（缺少 settings:write）：不能修改、测试或保存单点登录配置；需要变更请联系管理员开通权限。";

  const switchState = oidcSwitchState({
    canWrite,
    draftEnabled: draft.enabled,
    testedMatches,
    busy: busy || saveFeedback.locked,
  });
  const saveBlockReason = oidcSaveBlockReason({
    canWrite,
    dirty: isDirty,
    draftEnabled: draft.enabled,
    testedMatches,
  });
  const canSave = canWrite && isDirty && saveBlockReason === null;
  const testTone: "success" | "warning" | "danger" | "neutral" = testedMatches
    ? "success"
    : needsRetest
      ? "warning"
      : lastTest !== null && !lastTest.ok
        ? "danger"
        : "neutral";
  const testLabel = testedMatches
    ? "测试通过"
    : needsRetest
      ? "需重新测试"
      : lastTest !== null && !lastTest.ok
        ? "测试未通过"
        : "尚未测试";

  const updateDraft = (patch: Partial<OidcDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setTestRequestError(null);
    // F03：结果待核对/正在刷新时编辑不能顺手 reset 掉保存错误与锁定，否则会绕过「先核对再重提」。
    if (!saveFeedback.locked) saveFeedback.reset();
  };

  const runTest = () => {
    if (!canWrite || busy || saveFeedback.locked) return;
    test.mutate(draft);
  };

  const runSave = () => {
    if (!canSave || busy || saveFeedback.locked) return;
    save.mutate(draft);
  };

  const resetAll = () => {
    // 待核对期间保留错误与锁定（撤销草稿文本不等于确认服务端没保存）。
    if (saveFeedback.locked) return;
    applyServerState(settings);
    saveFeedback.reset();
    test.reset();
  };

  /**
   * F03：等待父级真正 refetch 成功并返回最新配置，才更新真实基线/草稿并 reset；
   * 失败在这里抛出（不提前 save.reset、不覆盖草稿），由 SaveFeedback 显示错误并保持锁定。
   */
  const reloadLatest = async (): Promise<void> => {
    const latest = await onReload();
    applyServerState(latest);
    saveFeedback.reset();
  };

  const copyRedirectUri = async () => {
    if (await copyText(settings.redirect_uri)) {
      toast.success("已复制");
      return;
    }
    toast.error("复制失败", {
      description: "浏览器剪贴板不可用或未授权，请手动选择回调地址后复制。",
    });
  };

  const testDisabled = !canWrite || busy || saveFeedback.locked;
  const testTitle = !canWrite
    ? readonlyReason
    : save.isPending
      ? "正在保存配置，请等待完成后再测试。"
      : saveFeedback.verifying
        ? "正在刷新核对服务端最新单点登录配置，完成前不能再次测试；请稍候…"
        : saveFeedback.locked
          ? "上次保存结果待核对：先点「刷新核对」，确认服务端有没有保存，完成前不能再次测试。"
          : test.isPending
            ? undefined
            : "用当前草稿拉取 Discovery 并验证 JWKS；不改动已保存配置。";
  const saveDisabled =
    !canWrite || !isDirty || test.isPending || saveFeedback.locked || saveBlockReason !== null;
  const saveTitle = !canWrite
    ? readonlyReason
    : test.isPending
      ? "正在测试当前草稿，完成后再保存。"
      : save.isPending
        ? undefined
        : saveFeedback.verifying
          ? SAVE_VERIFYING_TEXT
          : saveFeedback.locked
            ? "上次保存结果待核对：先点「刷新核对」确认服务端是否已保存，完成前不能再次保存。"
            : !isDirty
              ? "当前没有未保存的改动，无需保存。"
              : (saveBlockReason ?? undefined);

  const testButton = (
    <Button
      variant="secondary"
      size="lg"
      loading={test.isPending}
      loadingLabel="测试中…"
      disabled={testDisabled}
      title={testTitle}
      aria-describedby={!canWrite ? "oidc-readonly-reason" : undefined}
      onClick={runTest}
    >
      <ACTION_ICONS.testConnection className="h-3.5 w-3.5" aria-hidden="true" />
      拉取信息并测试
    </Button>
  );
  const saveButton = (
    <DirtySaveButton
      dirty={canSave}
      disabled={saveDisabled}
      pending={save.isPending}
      savingLabel={SAVE_PENDING_LABEL}
      title={saveTitle}
      aria-describedby={!canWrite ? "oidc-readonly-reason" : undefined}
      onClick={runSave}
    >
      保存单点登录设置
    </DirtySaveButton>
  );

  return (
    <div data-oidc-state={unconfigured ? "empty" : "ready"}>
      <SectionCard
        title={OIDC_SECTION_TITLE}
        description={OIDC_SECTION_DESCRIPTION}
        actions={
          <>
            <StatusBadge tone={settings.enabled ? "success" : "neutral"}>
              {settings.enabled ? "已启用" : "未启用"}
            </StatusBadge>
            <StatusBadge tone={testTone}>{testLabel}</StatusBadge>
          </>
        }
      >
        <div className="space-y-4">
          {!canWrite && (
            <Alert id="oidc-readonly-reason" variant="info">
              <AlertTitle>只读查看（缺少 settings:write）</AlertTitle>
              <AlertDescription>{readonlyReason}</AlertDescription>
            </Alert>
          )}

          {unconfigured && (
            <Alert variant="info">
              <AlertTitle>尚未配置单点登录</AlertTitle>
              <AlertDescription>
                当前还没有保存 Issuer URL、Client ID 或 Client Secret。请填写下方配置并点「拉取信息并测试」，测试通过后保存并启用；未启用时登录页仍只提供本地账号登录。
              </AlertDescription>
            </Alert>
          )}

          <Field
            label="回调地址（redirect_uri）"
            htmlFor="oidc-redirect-uri"
            hint="在身份提供方的应用配置中把此地址加入回调地址（Redirect URI）；修改部署域名或反向代理前缀后需要同步更新。"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Input
                id="oidc-redirect-uri"
                readOnly
                value={settings.redirect_uri}
                className="min-w-0 flex-1 font-mono text-2xs"
                aria-label="回调地址 redirect_uri"
              />
              <Button
                variant="secondary"
                onClick={() => void copyRedirectUri()}
                title="复制回调地址 redirect_uri"
              >
                <ACTION_ICONS.copy className="h-3.5 w-3.5" aria-hidden="true" />
                复制回调地址
              </Button>
            </div>
          </Field>

          <div className="space-y-3 border-t border-border pt-4">
            <RequiredFieldsNote />
            <SettingsFieldGrid>
              <Field
                label="Issuer URL"
                htmlFor="oidc-issuer"
                required
                hint="身份提供方的 Issuer；必须是可访问的 http(s) 地址，且与 Discovery 返回的 issuer 一致。"
              >
                <Input
                  id="oidc-issuer"
                  className="font-mono"
                  placeholder="https://idp.example.com"
                  value={draft.issuer}
                  disabled={editLocked}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => updateDraft({ issuer: event.target.value })}
                />
              </Field>
              <Field
                label="Client ID"
                htmlFor="oidc-client-id"
                required
                hint="身份提供方应用中的 Client ID，不能包含空白字符。"
              >
                <Input
                  id="oidc-client-id"
                  className="font-mono"
                  placeholder="身份提供方应用中的 Client ID"
                  value={draft.clientId}
                  disabled={editLocked}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => updateDraft({ clientId: event.target.value })}
                />
              </Field>
              <Field
                label="Client Secret"
                htmlFor="oidc-client-secret"
                hint={
                  settings.has_client_secret
                    ? "已保存，留空沿用；填写新值会替换已保存的 Client Secret。"
                    : "尚未保存 Client Secret；启用前需要填写身份提供方应用中的 Client Secret。"
                }
              >
                <PasswordInput
                  id="oidc-client-secret"
                  className="font-mono"
                  placeholder={settings.has_client_secret ? "已保存，留空沿用" : "输入 Client Secret"}
                  value={draft.clientSecret}
                  disabled={editLocked}
                  autoComplete="new-password"
                  spellCheck={false}
                  onChange={(event) => updateDraft({ clientSecret: event.target.value })}
                />
              </Field>
              <Field
                label="Scopes"
                htmlFor="oidc-scopes"
                required
                hint="空格分隔，必须包含 openid；常见值：openid profile email。"
              >
                <Input
                  id="oidc-scopes"
                  className="font-mono"
                  placeholder="openid profile email"
                  value={draft.scopes}
                  disabled={editLocked}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => updateDraft({ scopes: event.target.value })}
                />
              </Field>
            </SettingsFieldGrid>
          </div>

          <div className="flex flex-col gap-2 rounded-control border border-border bg-surface-2 p-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                <Switch
                  id="oidc-enabled"
                  checked={draft.enabled}
                  disabled={switchState.disabled}
                  aria-describedby="oidc-enabled-reason"
                  onCheckedChange={(checked) => {
                    if (checked && !testedMatches) return;
                    updateDraft({ enabled: checked });
                  }}
                />
                <Label htmlFor="oidc-enabled">启用单点登录</Label>
              </div>
              <p id="oidc-enabled-reason" className="text-2xs text-faint">
                {switchState.reason}
              </p>
            </div>
            <span className="text-2xs text-faint">启用状态随保存生效</span>
          </div>

          {needsRetest && (
            <Alert variant="warning">
              <AlertTitle>配置已改动，需重新测试</AlertTitle>
              <AlertDescription>
                当前草稿与上次测试时不同；请重新点「拉取信息并测试」。测试通过前不能启用，已启用配置的改动也不能保存为启用状态。
              </AlertDescription>
            </Alert>
          )}

          {canWrite && draft.enabled && !testedMatches && !needsRetest && (
            <Alert variant="warning">
              <AlertTitle>还不能保存为启用状态</AlertTitle>
              <AlertDescription>
                {saveBlockReason ??
                  "当前草稿还没有通过测试；请先点「拉取信息并测试」，或关闭启用开关后再保存。"}
              </AlertDescription>
            </Alert>
          )}

          {testRequestError !== null && (
            <Alert variant="danger">
              <AlertTitle>测试请求失败</AlertTitle>
              <AlertDescription>
                这次没有拿到测试结果：{testRequestError}。请确认网络与登录状态后重试；若仍失败，请联系管理员检查服务端状态。
              </AlertDescription>
            </Alert>
          )}

          {lastTest !== null && !lastTest.ok && (
            <Alert variant="danger">
              <AlertTitle>测试未通过</AlertTitle>
              <AlertDescription>
                {lastTest.message}。请核对 Issuer URL、Client ID、Client Secret、Scopes 与身份提供方可达性，修正后重新测试；测试时间：
                {fmtMs(lastTest.tested_at_ms)}。
              </AlertDescription>
            </Alert>
          )}

          {lastTest !== null && lastTest.ok && testedMatches && (
            <Alert variant="success">
              <AlertTitle>测试通过</AlertTitle>
              <AlertDescription>
                {lastTest.message}；测试时间：{fmtMs(lastTest.tested_at_ms)}。
              </AlertDescription>
            </Alert>
          )}

          {lastTest !== null && lastTest.ok && lastTest.metadata !== null && (
            <div
              className="rounded-control border border-border bg-surface-2 p-3"
              data-slot="oidc-test-metadata"
            >
              <p className="text-2sm font-medium text-title">
                {testedMatches ? "测试返回的端点信息" : "上次测试返回的端点信息（需重新测试）"}
              </p>
              <p className="mt-0.5 text-2xs text-faint">
                测试时间：{fmtMs(lastTest.tested_at_ms)}
              </p>
              <DetailList className="mt-2 grid grid-cols-1 gap-2 lg:grid-cols-2">
                {METADATA_FIELDS.map((key) => (
                  <DetailRow
                    key={key}
                    layout="stack"
                    dense
                    divided={false}
                    label={<span className="font-mono">{key}</span>}
                    valueClassName="break-all font-mono text-2xs"
                  >
                    {lastTest.metadata?.[key]}
                  </DetailRow>
                ))}
              </DetailList>
            </div>
          )}

          <div className="space-y-2">
            <SaveFeedback feedback={saveFeedback} onReload={reloadLatest} reloading={refetching} />
            {canWrite ? (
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
                {testButton}
                {saveButton}
              </DirtyFooter>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border bg-surface-2 px-3 py-2">
                <p className="text-2sm text-faint">
                  只读账号（缺少 settings:write）：不能执行测试或保存单点登录配置。
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  {testButton}
                  {saveButton}
                </div>
              </div>
            )}
          </div>
        </div>
      </SectionCard>
      {leaveGuard}
    </div>
  );
}
