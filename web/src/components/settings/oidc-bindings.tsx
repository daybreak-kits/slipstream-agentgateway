import { useMutation, useQuery } from "@tanstack/react-query";

import { ErrorState, SectionCard } from "@/components/governance/panel";
import { StaleDataNotice } from "@/components/admin/stale-data-notice";
import { describeApiError } from "@/components/users/api-error";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { controlPlane } from "@/lib/control-plane";
import { fmtMs } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import { OIDC_BINDINGS_QUERY_KEY, oidcBindActionState } from "@/lib/oidc";
import { queryOptions } from "@/lib/query-options";
import { announceSaveFailed } from "@/lib/save-feedback";

const BINDINGS_DESCRIPTION =
  "把自己的身份提供方账号与当前驭流账号绑定；绑定后可直接用该账号登录。一个身份提供方账号只能绑定一个驭流用户。";

function BindButton({
  providerEnabled,
  hasBindings,
  pending,
  onStart,
}: {
  providerEnabled: boolean;
  hasBindings: boolean;
  pending: boolean;
  onStart: () => void;
}) {
  const state = oidcBindActionState({ providerEnabled, hasBindings, pending });
  return (
    <Button
      variant="secondary"
      loading={pending}
      loadingLabel={state.loadingLabel}
      disabled={state.disabled || pending}
      title={state.disabledReason ?? undefined}
      aria-describedby={state.disabledReason !== null ? "oidc-bind-disabled-reason" : undefined}
      onClick={() => {
        if (pending || state.disabled) return;
        onStart();
      }}
    >
      <ACTION_ICONS.add className="h-3.5 w-3.5" aria-hidden="true" />
      {state.label}
    </Button>
  );
}

/** 用户设置·个人资料里的单点登录绑定区域（当前登录者自己的绑定列表）。 */
export function OidcBindingsSection() {
  const bindings = useQuery({
    queryKey: OIDC_BINDINGS_QUERY_KEY,
    queryFn: () => controlPlane.oidc.getBindings(),
    ...queryOptions.live(),
  });
  const startBind = useMutation({
    mutationFn: () => controlPlane.oidc.startBind(),
    onSuccess: ({ authorize_url }) => {
      window.location.assign(authorize_url);
    },
    onError: (error) => announceSaveFailed(error),
  });

  if (bindings.isPending) {
    return (
      <SectionCard title="单点登录绑定" description={BINDINGS_DESCRIPTION}>
        <div
          className="space-y-2"
          data-oidc-bindings-state="loading"
          role="status"
          aria-label="正在读取单点登录绑定列表"
        >
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-9 w-40" />
        </div>
      </SectionCard>
    );
  }

  if (bindings.data === undefined) {
    return (
      <SectionCard title="单点登录绑定" description={BINDINGS_DESCRIPTION}>
        <div data-oidc-bindings-state="error">
          <ErrorState
            title="单点登录绑定加载失败"
            description={
              "无法读取当前账号的单点登录绑定列表：" +
              describeApiError(bindings.error) +
              "。请确认登录状态与网络后重试。"
            }
            onRetry={() => void bindings.refetch()}
            retrying={bindings.isFetching}
          />
        </div>
      </SectionCard>
    );
  }

  const data = bindings.data;
  const providerEnabled = data.provider_enabled;
  const hasBindings = data.bindings.length > 0;
  const start = () => {
    if (startBind.isPending) return;
    startBind.mutate();
  };

  return (
    <div data-oidc-bindings-state={hasBindings ? "ready" : "empty"}>
      <SectionCard title="单点登录绑定" description={BINDINGS_DESCRIPTION}>
        <div className="space-y-3">
          {bindings.isError ? (
            <StaleDataNotice
              what="单点登录绑定"
              onRetry={() => void bindings.refetch()}
              retrying={bindings.isFetching}
            />
          ) : null}
          {!providerEnabled && (
            <Alert id="oidc-bind-disabled-reason" variant="warning">
              <AlertTitle>单点登录未启用</AlertTitle>
              <AlertDescription>
                管理员尚未启用单点登录（OIDC），当前不能发起新的绑定；已有绑定会保留。请联系管理员在运营设置中启用。
              </AlertDescription>
            </Alert>
          )}

          {startBind.isError && (
            <Alert variant="danger">
              <AlertTitle>无法发起单点登录绑定</AlertTitle>
              <AlertDescription>
                绑定没有发起：{describeApiError(startBind.error)}。请确认单点登录已启用且登录状态有效后重试；若仍失败，请联系管理员检查 OIDC 配置。
              </AlertDescription>
            </Alert>
          )}

          {!hasBindings ? (
            <Empty
              icon={ACTION_ICONS.add}
              title="还没有绑定身份提供方账号"
              description={
                providerEnabled
                  ? "绑定后可以在这里查看状态；一个身份提供方账号只能绑定一个驭流用户。"
                  : "单点登录启用后，才能在这里发起身份提供方账号绑定；已有绑定会保留。"
              }
              action={
                <BindButton
                  providerEnabled={providerEnabled}
                  hasBindings={false}
                  pending={startBind.isPending}
                  onStart={start}
                />
              }
            />
          ) : (
            <>
              <ul className="space-y-2">
                {data.bindings.map((binding) => (
                  <li
                    key={binding.id}
                    className="flex flex-col gap-2 rounded-control border border-border bg-surface p-3"
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <StatusBadge tone="success">已绑定</StatusBadge>
                      <span className="text-2xs text-faint">
                        绑定于 {fmtMs(binding.created_at_ms)}
                      </span>
                      <span className="text-2xs text-faint">
                        {binding.last_login_at_ms === null
                          ? "尚未通过身份提供方登录"
                          : "最近通过身份提供方登录 " + fmtMs(binding.last_login_at_ms)}
                      </span>
                    </div>
                    <dl className="space-y-1">
                      <div className="flex min-w-0 items-start gap-2">
                        <dt className="w-16 shrink-0 text-2xs text-faint">Issuer</dt>
                        <dd
                          className="min-w-0 flex-1 truncate font-mono text-2xs text-body"
                          title={binding.issuer}
                        >
                          {binding.issuer}
                        </dd>
                      </div>
                      <div className="flex min-w-0 items-start gap-2">
                        <dt className="w-16 shrink-0 text-2xs text-faint">Subject</dt>
                        <dd
                          className="min-w-0 flex-1 truncate font-mono text-2xs text-body"
                          title={binding.subject}
                        >
                          {binding.subject}
                        </dd>
                      </div>
                    </dl>
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap items-center gap-2">
                <BindButton
                  providerEnabled={providerEnabled}
                  hasBindings
                  pending={startBind.isPending}
                  onStart={start}
                />
                <p className="text-2xs text-faint">
                  可以绑定多个身份提供方账号；已绑定的账号可用于登录当前驭流账号。
                </p>
              </div>
            </>
          )}
        </div>
      </SectionCard>
    </div>
  );
}
