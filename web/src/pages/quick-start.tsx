import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, ShieldAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { normalizeSettings } from "@/components/governance/settings-schema";
import { PageHeader } from "@/components/layout/page-header";
import { IssueKeyDialog } from "@/components/keys/issue-key-dialog";
import { IssuedKeyDialog } from "@/components/keys/issued-key-dialog";
import { TopupDialog } from "@/components/users/topup-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { controlPlane } from "@/lib/control-plane";
import { isUncertainWriteError } from "@/lib/control-plane/errors";
import { ONBOARDING_QUERY_KEY } from "@/lib/control-plane/operations/onboarding";
import { fmtMoney } from "@/lib/format";
import { invalidateFundsCaches, submitTopup } from "@/lib/funds-write";
import {
  CUSTOMER_TOPUP_HINT,
  currentStepKey,
  onboardingProgress,
  onboardingSteps,
  type OnboardingAbilities,
  type OnboardingStep,
} from "@/lib/onboarding";
import { usePermissions } from "@/lib/permissions";
import { queryOptions } from "@/lib/query-options";
import { announceSaveApplied, saveFailureReason } from "@/lib/save-feedback";
import { connectionInfoState, useConnection } from "@/lib/settings-ia";
import { dataPlanePortCopy, effectiveBaseUrl, isDataPlaneEnabled } from "@/lib/url";
import { cn } from "@/lib/utils";

/**
 * 快速上手（ADR-023 #1；W10 票 64 乙-2）：按真实状态算的清单。
 *
 * 每一步只回答「做完没有」，按钮直接去现有页面或在本页打开现有对话框（充值、
 * 签发与「试一次」），这里不另做一套表单。还在用默认口令时页顶提醒一行，改完
 * 自动消失，不强制、也不算清单里的一步。网关健康与最近下发在右上角状态里，
 * 这一页不再重复一条健康带。
 */

const ENDPOINT_ROWS: Array<{ path: string; label: string }> = [
  { path: "/v1/chat/completions", label: "对话补全" },
  { path: "/v1/models", label: "公开模型列表" },
  { path: "/v1/embeddings", label: "向量" },
];

/** 页内操作：上游与密钥去现有页面，充值/签发（含试一次）在本页开现有弹窗。 */
type StepAction =
  { kind: "link"; to: string; label: string } | { kind: "topup" } | { kind: "issue-and-try" };

function actionForStep(step: OnboardingStep): StepAction {
  switch (step.key) {
    case "upstream":
      return step.done
        ? { kind: "link", to: "/upstreams", label: "查看上游" }
        : { kind: "link", to: "/upstreams/new", label: "去接入" };
    case "topup":
      return { kind: "topup" };
    case "key":
      return { kind: "link", to: "/client-keys", label: step.done ? "查看密钥" : "去创建" };
    case "request":
      return { kind: "issue-and-try" };
  }
}

function StepLink({ to, label, primary }: { to: string; label: string; primary?: boolean }) {
  return (
    <Link
      to={to}
      className={cn(buttonVariants({ variant: primary ? "primary" : "secondary", size: "sm" }))}
    >
      {label}
      <ArrowRight className="h-3.5 w-3.5" />
    </Link>
  );
}

/**
 * 一步的主操作：上游/密钥去现有页面，充值/签发在本页开现有弹窗。
 * primary 只由 currentStepKey 决定，调用方不再按「这一步没完成」各自抢主色。
 */
export function StepAction({
  step,
  primary,
  onTopup,
  onIssue,
}: {
  step: OnboardingStep;
  primary: boolean;
  onTopup: () => void;
  onIssue: () => void;
}) {
  const action = actionForStep(step);
  switch (action.kind) {
    case "link":
      return <StepLink to={action.to} label={action.label} primary={primary} />;
    case "topup":
      return (
        <Button
          variant={primary ? "primary" : "secondary"}
          size="sm"
          onClick={onTopup}
        >
          {step.done ? "再充一点" : "充值"}
        </Button>
      );
    case "issue-and-try":
      return (
        <Button
          variant={primary ? "primary" : "secondary"}
          size="sm"
          onClick={onIssue}
        >
          {step.done ? "再试一次" : "试一次"}
        </Button>
      );
  }
}

/**
 * 清单本体：页面与单测共用这一份接线——主色只给 currentStepKey 那一步（规范 7.2），
 * 其余步骤一律次要，避免测试自己拼 primary 而漏掉接线。
 */
export function OnboardingStepList({
  steps,
  onTopup,
  onIssue,
}: {
  steps: OnboardingStep[];
  onTopup: () => void;
  onIssue: () => void;
}) {
  const primaryKey = currentStepKey(steps);
  return (
    <ul>
      {steps.map((step, index) => (
        <StepRow
          key={step.key}
          step={step}
          index={index}
          action={
            <StepAction
              step={step}
              primary={step.key === primaryKey}
              onTopup={onTopup}
              onIssue={onIssue}
            />
          }
          hint={
            step.key === "request" && !step.done ? (
              <p className="text-2xs text-faint">
                在本页签发一把密钥，成功后弹窗里就有「试一次」。
              </p>
            ) : null
          }
        />
      ))}
    </ul>
  );
}

/**
 * 一行提醒：还在用默认口令（只对管理用户出现）。不是清单里的一步，也不拦人。
 *
 * 票 150：不写口令值。这一句出现在快速上手页，写出来等于把登录方式印在
 * 任何看得到屏幕的人眼前；判定来自启动接口的 default_password。
 */
export function DefaultPasswordNotice() {
  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-md border border-warning bg-warning-soft px-3 py-2 text-2sm text-warning-text"
      role="status"
    >
      <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>
        安全提醒：管理员账号仍在使用默认口令。请到{" "}
        <Link className="underline underline-offset-2 hover:no-underline" to="/settings/profile">
          用户设置 › 个人资料 › 修改密码
        </Link>{" "}
        改掉它；改完这条提示会自动消失，不强制。
      </span>
    </div>
  );
}

/** 清单一行：编号或完成勾 + 标题 + 状态徽章 + 说明 + 完成判据 + 主操作。 */
function StepRow({
  step,
  index,
  action,
  hint,
}: {
  step: OnboardingStep;
  index: number;
  action: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-start gap-3 border-b border-border py-3 first:pt-0 last:border-b-0 last:pb-0">
      <span
        aria-hidden="true"
        className={cn(
          "mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full border font-mono text-2xs",
          step.done
            ? "border-success bg-success-soft text-success-text"
            : "border-border text-body",
        )}
      >
        {step.done ? <Check className="h-3.5 w-3.5" /> : index + 1}
      </span>
      <div className="min-w-0 max-w-[40em] flex-1 space-y-1" data-slot="onboarding-step-text">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-title">{step.title}</span>
          <StatusBadge tone={step.done ? "success" : "neutral"}>
            {step.done ? "已完成" : "未完成"}
          </StatusBadge>
        </div>
        <p className="text-2xs text-faint">{step.description}</p>
        <p className="text-2xs text-faint">完成判据：{step.criteria}</p>
        {hint}
      </div>
      <div className="flex flex-wrap items-center gap-2">{action}</div>
    </li>
  );
}

/** 两类失败可同时成立：例如连接首错无数据，但 settings 仍保留旧公网地址；提示不能互相遮蔽。 */
export function ConnectionInfoNotices({
  connectionState,
  settingsReadable,
  settingsError,
  settingsHasData,
  retrying,
  onRetry,
}: {
  connectionState: ReturnType<typeof connectionInfoState>;
  settingsReadable: boolean;
  settingsError: boolean;
  settingsHasData: boolean;
  retrying: boolean;
  onRetry: () => void;
}) {
  const connectionUnavailable = connectionState === "error";
  const settingsUnavailable = settingsReadable && settingsError && !settingsHasData;
  const stale = connectionState === "stale" || (settingsReadable && settingsError && settingsHasData);
  return (
    <>
      {connectionUnavailable || settingsUnavailable ? (
        <div role="alert" data-slot="connection-error" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-danger bg-danger-soft px-3 py-2 text-2sm text-danger-text">
          <span>
            {connectionUnavailable && settingsUnavailable
              ? "读取网关连接信息失败，无法判断网关是否启用或公网地址是否已配置；这不代表部署未启用。"
              : connectionUnavailable
                ? "读取基座网关信息失败，无法判断网关是否启用；这不代表部署未启用。"
                : "读取公网地址失败，无法判断是否已配置；这不代表未配置。"}
          </span>
          <Button variant="secondary" size="sm" loading={retrying} loadingLabel="重试中…" onClick={onRetry}>
            重试
          </Button>
        </div>
      ) : null}
      {stale ? (
        <div role="status" data-slot="connection-stale" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-warning bg-warning-soft px-3 py-2 text-2sm text-warning-text">
          <span>部分连接信息刷新失败，仍显示的公网地址等旧值为上次读取结果，可能已过期。</span>
          <Button variant="secondary" size="sm" loading={retrying} loadingLabel="重试中…" onClick={onRetry}>
            重试
          </Button>
        </div>
      ) : null}
    </>
  );
}

/** 连接信息卡：地址来自 GET /api/v1/connection 与运营设置 gateway_base_url。 */
function ConnectionInfoCard({ canSettings }: { canSettings: boolean }) {
  const connection = useConnection();
  const settings = useQuery({
    queryKey: ["settings", "quick-start"],
    queryFn: () => controlPlane.settings.getSettings(),
    enabled: canSettings,
    retry: false,
    ...queryOptions.detail(),
  });
  const connectionState = connectionInfoState(connection);
  const connectionUnavailable = connectionState === "error";
  const settingsUnavailable = canSettings && settings.isError && settings.data === undefined;
  const retryPending = connection.isFetching || (canSettings && settings.isFetching);
  const retryConnection = () => {
    void connection.refetch();
    if (canSettings) void settings.refetch();
  };
  // 运营设置显式配置的公网地址；无权限或未配置都显示「—」
  const configuredUrl = !canSettings
    ? "-"
    : settingsUnavailable
      ? "读取失败"
      : normalizeSettings(settings.data)
          .find((row) => row.key === "gateway_base_url")
          ?.value?.trim() || "-";
  const address = effectiveBaseUrl(connection.data);
  // 端口 0/缺失 = 基座网关未启用（外部基座网关）：不能再拼 /v1 或复制出 host:0。
  const dataPlaneEnabled = isDataPlaneEnabled(connection.data);
  const dataPlaneBase = dataPlaneEnabled ? address + "/v1" : address;

  return (
    <Card>
      <CardHeader>
        <CardTitle>网关连接信息</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <ConnectionInfoNotices
          connectionState={connectionState}
          settingsReadable={canSettings}
          settingsError={settings.isError}
          settingsHasData={settings.data !== undefined}
          retrying={retryPending}
          onRetry={retryConnection}
        />
        <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-2xs text-faint">基座网关地址（客户端调用的 base）</div>
              <div className="tnum break-all font-mono text-2sm text-title">
                {connectionState === "loading" ? "读取中…" : connectionUnavailable ? "读取失败" : dataPlaneBase}
              </div>
              <div className="text-2xs text-faint">
                {connectionState === "loading"
                  ? "读取中"
                  : connectionUnavailable
                    ? "请求失败，无法判断网关是否启用"
                    : connection.data?.configured
                    ? "来自运营设置"
                    : dataPlaneEnabled
                      ? dataPlanePortCopy("address-default")
                      : dataPlanePortCopy("address-disabled")}
              </div>
            </div>
          </div>
          <div>
            <div className="text-2xs text-faint">管理台地址（当前 origin）</div>
            <div className="tnum break-all font-mono text-2sm text-body">
              {typeof window === "undefined" ? "-" : window.location.origin}
            </div>
          </div>
          <div>
            <div className="text-2xs text-faint">公网地址 gateway_base_url（运营设置）</div>
            <div className="tnum break-all font-mono text-2sm text-body">
              {canSettings && settings.isPending && settings.data === undefined ? "读取中" : configuredUrl}
            </div>
          </div>
        </div>
        <div className="space-y-2">
          <div className="text-2xs text-faint">常用端点</div>
          <ul className="space-y-1.5">
            {ENDPOINT_ROWS.map((row) => (
              <li key={row.path} className="flex items-baseline justify-between gap-3">
                <span className="font-mono text-2sm text-title">{row.path}</span>
                <span className="text-2xs text-faint">{row.label}</span>
              </li>
            ))}
          </ul>
          <p className="max-w-[40em] text-2xs text-faint" data-slot="connection-card-note">
            请求需带 <span className="font-mono">Authorization: Bearer sk-ss-…</span>， model
            填公开模型名；示例在签发密钥后的弹窗里按这把密钥填好。
          </p>
        </div>
        </div>
      </CardContent>
    </Card>
  );
}

/** 路由 /：快速上手页（首装清单）。 */
export function OverviewPage() {
  const queryClient = useQueryClient();
  const { can, me } = usePermissions();
  const abilities: OnboardingAbilities = {
    canManageUpstreams: can("upstreams:write"),
    canTopupSelf: can("users:update"),
    canIssueKeys: can("apikeys:write"),
    canPlayground: can("playground:use"),
  };
  const statusQ = useQuery({
    queryKey: ONBOARDING_QUERY_KEY,
    queryFn: () => controlPlane.onboarding.status(),
    retry: false,
    // 清单是「此刻的事实」：每次回到这一页都重新算，改完口令/充完值立刻反映。
    ...queryOptions.live(),
  });
  const status = statusQ.data;
  const statusStale = statusQ.isError && status !== undefined;
  const steps = status ? onboardingSteps(status, abilities) : [];
  const allDone = steps.length > 0 && steps.every((step) => step.done);

  // 充值与「试一次」都用现有对话框：本页只负责开关与成功后刷新清单。
  const [topupOpen, setTopupOpen] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const [issuedSecret, setIssuedSecret] = useState<string | null>(null);

  const topup = useMutation({
    // 快速上手的单笔充值同样必须带幂等键（w5-d2-f01）：TopupDialog 生成，随第三参发给后端。
    mutationFn: (values: { amountMicro: number; note: string; idempotencyKey: string }) =>
      submitTopup(controlPlane.users, { userId: me?.id ?? "", ...values }),
    onSuccess: (result) => {
      announceSaveApplied(
        "充值已生效 · 当前余额 " + fmtMoney(result.balance_after_micro, "USD"),
      );
      setTopupOpen(false);
      void queryClient.invalidateQueries({ queryKey: ONBOARDING_QUERY_KEY });
      invalidateFundsCaches(queryClient, [me?.id ?? ""]);
    },
    // F04：充值失败由 TopupDialog 的 errorText 就地展示并保持打开，不再重复弹 toast。
  });

  return (
    <div className="space-y-6">
      <PageHeader title="快速上手" />

      {status?.default_password === true ? <DefaultPasswordNotice /> : null}

      <Card>
        <CardContent className="space-y-4 p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-title">首装清单</h2>
              <p className="text-2xs text-faint">
                接入上游、充值、创建密钥、发第一条请求；完成状态每次进入这一页现算。
              </p>
            </div>
            {status ? (
              <StatusBadge tone={allDone ? "success" : "neutral"}>
                <span className="tnum">{onboardingProgress(steps)}</span>
              </StatusBadge>
            ) : null}
          </div>

          {statusStale ? (
            <div role="status" data-slot="onboarding-stale" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-warning bg-warning-soft px-3 py-2 text-2sm text-warning-text">
              <span>刷新清单失败，以下为上次读取结果，可能已过期。</span>
              <Button variant="secondary" size="sm" loading={statusQ.isFetching} loadingLabel="重试中…" onClick={() => void statusQ.refetch()}>
                重试
              </Button>
            </div>
          ) : null}

          {statusQ.isPending && status === undefined ? (
            <div className="space-y-3" aria-label="正在读取清单状态">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : statusQ.isError && status === undefined ? (
            <div className="space-y-2 py-2 text-2sm text-danger-text" role="alert">
              <p>读取清单状态失败，请检查网络或稍后重试。</p>
              <Button variant="secondary" size="sm" loading={statusQ.isFetching} loadingLabel="重试中…" onClick={() => void statusQ.refetch()}>
                重试
              </Button>
            </div>
          ) : steps.length === 0 ? (
            <p className="py-2 text-2sm text-faint">
              当前角色没有可执行的上手步骤；需要签发密钥或使用公开模型请联系管理员开通权限。
            </p>
          ) : (
            <>
              <OnboardingStepList
                steps={steps}
                onTopup={() => setTopupOpen(true)}
                onIssue={() => setIssueOpen(true)}
              />
              {!abilities.canTopupSelf && status && !status.balance_ok ? (
                <p className="text-2xs text-warning-text" role="status">
                  {CUSTOMER_TOPUP_HINT}
                </p>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      <ConnectionInfoCard canSettings={can("settings:read")} />

      <TopupDialog
        userName={me?.name || me?.username || "当前用户"}
        targetKey={me?.id ?? ""}
        open={topupOpen}
        pending={topup.isPending}
        submitLocked={isUncertainWriteError(topup.error)}
        errorText={topup.error ? saveFailureReason(topup.error) : null}
        onClose={() => {
          // 结果不确定关窗 = 刷新核对：重读余额/清单并清掉锁；重新打开是新的一轮。
          if (topup.error) {
            topup.reset();
            void queryClient.invalidateQueries({ queryKey: ONBOARDING_QUERY_KEY });
          }
          setTopupOpen(false);
        }}
        onSubmit={(values) => topup.mutate(values)}
      />

      <IssueKeyDialog
        open={issueOpen}
        onClose={() => setIssueOpen(false)}
        onIssued={(secret) => {
          setIssueOpen(false);
          setIssuedSecret(secret);
        }}
      />

      <IssuedKeyDialog
        open={issuedSecret !== null}
        secret={issuedSecret ?? ""}
        onClose={() => setIssuedSecret(null)}
      />
    </div>
  );
}
