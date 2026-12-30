/**
 * 运营设置「系统状态」分区（W4 票60 乙-4）。
 *
 * 旧的「运行信息」只有环境变量表；这里把已合并的 GET /api/v1/system-status
 * 全部并入同一套说法：基座网关、启动检查、后台任务、最近一次下发、日志回流与
 * 尝试链。运行参数只是部署配置，不再叫「运行信息」。
 */

import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";

import { ConfigRevisionLink } from "@/components/layout/config-revision-link";
import { StaleDataNotice } from "@/components/admin/stale-data-notice";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableWrap, TD, TH, THead, TR } from "@/components/ui/table";
import { fmtMs } from "@/lib/format";
import type {
  GatewayRuntime,
  JobStatus,
  StartupStatus,
  UsagePullStatus,
} from "@/lib/control-plane/operations/system";
import { revisionStatusMeta } from "@/lib/revision-status";
import {
  applyConfirmationText,
  attemptPushText,
  configStatus,
  gatewayStatus,
  isUnconfigured,
  jobRunMeta,
  jobStatusMeta,
  usageIntervalText,
} from "@/lib/runtime-status";
import type { SettingsItem } from "@/components/governance/settings-schema";
import { RUN_INFO_KEYS, isRunInfoKey } from "@/components/governance/settings-schema";
import type { ConfigRevision } from "@/types";

function PanelSection({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="space-y-2.5 border-t border-border pt-4 first:border-t-0 first:pt-0"
    >
      <div>
        <h3 id={id} className="text-sm font-medium text-title">
          {title}
        </h3>
        {description ? <p className="mt-0.5 text-2xs text-faint">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-2xs text-faint">{label}</dt>
      <dd className="mt-0.5 break-words text-2sm text-title">{children}</dd>
    </div>
  );
}

/** 基座网关：在线与配置两个独立判定，附带离线/降级提示。 */
export function GatewayStatusSection({ runtime }: { runtime: GatewayRuntime | null | undefined }) {
  if (!runtime) {
    return (
      <PanelSection id="system-gateway" title="基座网关">
        <p className="text-2xs text-faint">正在读取网关状态…</p>
      </PanelSection>
    );
  }
  const gateway = gatewayStatus(runtime);
  const config = configStatus(runtime);
  const unconfigured = isUnconfigured(runtime);
  return (
    <PanelSection
      id="system-gateway"
      title="基座网关"
      description="每 15 秒探测一次基座网关自带的管理接口；只读，不影响经网关的请求。"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={gateway.tone}>{gateway.label}</Badge>
        <Badge tone={config.tone}>{config.label}</Badge>
        <span className="text-2xs text-faint">{gateway.detail}</span>
      </div>

      {!runtime.admin_enabled ? (
        <Alert variant="warning" data-slot="gateway-admin-disabled">
          <AlertTitle>管理接口未启用，运行状态降级</AlertTitle>
          <AlertDescription className="text-2xs">
            顶栏只用警告色显示「无法确认」。请部署人员确认基座网关管理接口地址；启用后这里会在 15
            秒内恢复。
          </AlertDescription>
        </Alert>
      ) : unconfigured ? (
        <Alert variant="info" data-slot="gateway-unconfigured">
          <AlertTitle>还没有首次下发配置</AlertTitle>
          <AlertDescription className="text-2xs">
            基座网关正在等待 config.yaml；先创建上游和公开模型并保存，系统会自动下发，这里会在 15
            秒内变为在线。当前不是故障，启动检查里的「基座网关在线」也会在首次下发后恢复。
          </AlertDescription>
        </Alert>
      ) : !runtime.online ? (
        <Alert variant="danger" data-slot="gateway-offline">
          <AlertTitle>基座网关离线，运行状态降级</AlertTitle>
          <AlertDescription className="text-2xs">
            经网关的请求会失败，配置是否生效无法确认；已生效的旧配置仍留在网关侧。恢复网关后这里会在
            15 秒内更新。
          </AlertDescription>
        </Alert>
      ) : runtime.config_state === "abnormal" ? (
        <Alert variant="danger" data-slot="gateway-config-abnormal">
          <AlertTitle>基座网关在线但配置没有生效</AlertTitle>
          <AlertDescription className="text-2xs">
            这是最需要处理的情况：请求能进网关，但新配置没有生效。请检查下方最近一次下发与最后报错，
            必要时手动下发重试。
          </AlertDescription>
        </Alert>
      ) : null}

      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        <Detail label="网关版本">{runtime.version || "未知"}</Detail>
        <Detail label="配置同步">
          {unconfigured ? "未下发" : runtime.synchronized ? "已同步" : "未同步"}
          <span className="ml-1 text-2xs text-faint">
            （{unconfigured ? "等待首次下发" : runtime.config_state_label || config.label}）
          </span>
        </Detail>
        <Detail label="最近探测">{fmtMs(runtime.checked_at_ms)}</Detail>
        <Detail label="最后一次报错">
          {runtime.last_error ? (
            <span className="font-mono text-2xs text-danger-text">{runtime.last_error}</span>
          ) : (
            "没有报错"
          )}
        </Detail>
      </dl>
    </PanelSection>
  );
}

function StartupCheckRow({
  label,
  ok,
  detail,
  degraded,
  waiting,
}: {
  label: string;
  ok: boolean;
  detail: string;
  degraded?: boolean;
  waiting?: boolean;
}) {
  return (
    <li className="flex flex-wrap items-start gap-2 rounded-md border border-border px-2.5 py-1.5">
      <Badge tone={waiting ? "neutral" : ok ? "success" : "warning"}>
        {waiting ? "待配置" : degraded && !ok ? "降级" : ok ? "通过" : "未通过"}
      </Badge>
      <span className="min-w-0 flex-1 text-2sm text-title">{label}</span>
      {waiting ? (
        <span className="text-2xs text-faint">尚无首次下发配置，网关等待启动</span>
      ) : detail ? (
        <span className="text-2xs text-faint">{detail}</span>
      ) : null}
    </li>
  );
}

/** 启动检查：必要项是否通过、非必要项哪些降级。 */
export function StartupStatusSection({
  startup,
  unconfigured = false,
}: {
  startup: StartupStatus | null | undefined;
  unconfigured?: boolean;
}) {
  const unexpectedDegraded =
    startup?.degraded.filter(
      (check) => !check.ok && !(unconfigured && check.key === "gateway_online"),
    ).length ?? 0;
  return (
    <PanelSection
      id="system-startup"
      title="启动检查"
      description="进程启动时的必要项与非必要项；必要项失败会拒绝启动，非必要项失败只降级。"
    >
      {!startup ? (
        <p className="text-2xs text-faint">没有启动检查记录（可能不是通过标准启动流程启动）。</p>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={startup.necessary_ok ? "success" : "danger"}>
              {startup.necessary_ok ? "必要项全部通过" : "必要项未通过"}
            </Badge>
            <Badge tone={unexpectedDegraded > 0 ? "warning" : "neutral"}>
              非必要项降级 {unexpectedDegraded} 项
            </Badge>
            {startup.refused ? <Badge tone="danger">启动曾被拒绝</Badge> : null}
          </div>
          <div className="space-y-1.5">
            <h4 className="text-2xs font-medium text-body">必要项</h4>
            <ul className="space-y-1">
              {startup.necessary.map((check) => (
                <StartupCheckRow
                  key={check.key}
                  label={check.label}
                  ok={check.ok}
                  detail={check.detail}
                />
              ))}
            </ul>
          </div>
          <div className="space-y-1.5">
            <h4 className="text-2xs font-medium text-body">非必要项</h4>
            {startup.degraded.length === 0 ? (
              <p className="text-2xs text-faint">没有非必要项。</p>
            ) : (
              <ul className="space-y-1">
                {startup.degraded.map((check) => (
                  <StartupCheckRow
                    key={check.key}
                    label={check.label}
                    ok={check.ok}
                    detail={check.detail}
                    degraded
                    waiting={unconfigured && check.key === "gateway_online" && !check.ok}
                  />
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </PanelSection>
  );
}

function latestRunSummary(job: JobStatus): string {
  const latest = job.recent_runs[job.recent_runs.length - 1];
  if (!latest) return "-";
  return latest.error || latest.summary || "-";
}

/** 后台任务：中文名、最近/下次运行、连续失败、可展开的最近运行记录。 */
export function JobsSection({ jobs }: { jobs: JobStatus[] }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  return (
    <PanelSection
      id="system-jobs"
      title="后台任务"
      description="用户平台后台任务的最近一次结果与下次运行时间；连续失败会在这里累计。"
    >
      {jobs.length === 0 ? (
        <p className="text-2xs text-faint">后台任务还没有上报；进程刚启动时稍等再看。</p>
      ) : (
        <TableWrap className="rounded-md border border-border">
          <Table>
            <THead>
              <tr>
                <TH>任务</TH>
                <TH>最近状态</TH>
                <TH>上次运行</TH>
                <TH>下次运行</TH>
                <TH>连续失败</TH>
                <TH className="text-right">最近运行记录</TH>
              </tr>
            </THead>
            <tbody>
              {jobs.map((job) => {
                const meta = jobStatusMeta(job.last_status);
                const open = expanded === job.job;
                const panelId = "job-runs-" + job.job;
                const recent = job.recent_runs.slice(-5).reverse();
                return (
                  <FragmentRow
                    key={job.job}
                    job={job}
                    meta={meta}
                    open={open}
                    panelId={panelId}
                    recent={recent}
                    onToggle={() => setExpanded(open ? null : job.job)}
                  />
                );
              })}
            </tbody>
          </Table>
        </TableWrap>
      )}
    </PanelSection>
  );
}

/** 任务行 + 可展开的最近运行记录（拆出来让 map 保持可读）。 */
function FragmentRow({
  job,
  meta,
  open,
  panelId,
  recent,
  onToggle,
}: {
  job: JobStatus;
  meta: ReturnType<typeof jobStatusMeta>;
  open: boolean;
  panelId: string;
  recent: JobStatus["recent_runs"];
  onToggle: () => void;
}) {
  return (
    <>
      <TR>
        <TD>
          <div className="text-title">{job.label}</div>
          <div className="font-mono text-2xs text-faint">{job.job}</div>
        </TD>
        <TD>
          <Badge tone={meta.tone}>{meta.label}</Badge>
        </TD>
        <TD>
          <div className="tnum">{fmtMs(job.last_run_at_ms)}</div>
          <div className="max-w-56 truncate text-2xs text-faint" title={latestRunSummary(job)}>{latestRunSummary(job)}</div>
        </TD>
        <TD className="tnum">{fmtMs(job.next_run_at_ms)}</TD>
        <TD>
          {job.consecutive_failures > 0 ? (
            <span className="text-danger-text">连续失败 {job.consecutive_failures} 次</span>
          ) : (
            "-"
          )}
        </TD>
        <TD className="text-right">
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={onToggle}
          >
            {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
            {open ? "收起" : "展开最近运行"}
          </Button>
        </TD>
      </TR>
      {open ? (
        <TR>
          <TD colSpan={6} className="bg-surface-2/60">
            <div id={panelId} data-slot="job-recent-runs" className="space-y-1.5">
              <p className="text-2xs text-faint">
                最近运行（最多显示 5 条，共 {job.recent_runs.length} 条）
              </p>
              {recent.length === 0 ? (
                <p className="text-2xs text-faint">还没有运行记录。</p>
              ) : (
                <ul className="space-y-1">
                  {recent.map((run, index) => {
                    const runMeta = jobRunMeta(run);
                    return (
                      <li
                        key={String(run.started_at_ms) + "-" + String(index)}
                        className="flex flex-wrap items-center gap-2 text-2xs"
                      >
                        <Badge tone={runMeta.tone}>{runMeta.label}</Badge>
                        <span className="tnum text-body">{fmtMs(run.finished_at_ms)}</span>
                        <span className="text-faint">{run.duration_ms} ms</span>
                        <span className="min-w-0 flex-1 truncate text-body">
                          {run.error || run.summary || "-"}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </TD>
        </TR>
      ) : null}
    </>
  );
}

const TRIGGER_LABEL: Record<string, string> = {
  manual: "人工",
  auto: "自动",
  rollback: "回滚",
};

/** 最近一次下发：时间、操作人、触发方式、结果与失败详情。 */
export function RecentApplySection({
  revision,
  canRead,
  loading,
  lastApplyConfirmed,
  error = null,
  errorWithData = false,
  onRetry,
  retrying = false,
}: {
  revision: ConfigRevision | null | undefined;
  canRead: boolean;
  loading?: boolean;
  lastApplyConfirmed: boolean | null;
  /** 最近修订读取失败的原因；不能把读取失败显示成「还没有下发记录」。 */
  error?: string | null;
  /** 失败时是否仍有上次成功加载的数据（含上次成功结果确实为空）。 */
  errorWithData?: boolean;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const result = revision ? revisionStatusMeta(revision.status) : null;
  const failed = error !== null && error !== "";
  return (
    <PanelSection
      id="system-recent-apply"
      title="最近一次下发"
      description="常规保存会自动下发；这里显示最近一条配置修订与基座网关确认结果。"
    >
      {!canRead ? (
        <Alert variant="info">
          <AlertTitle>缺少配置读取权限</AlertTitle>
          <AlertDescription className="text-2xs">
            当前角色没有 config:read，看不到操作人与版本；下发是否生效以上方「配置判定」为准。
          </AlertDescription>
        </Alert>
      ) : loading ? (
        <p className="text-2xs text-faint">正在读取最近一次下发…</p>
      ) : failed && !errorWithData ? (
        <Alert variant="danger">
          <AlertTitle>最近一次下发读取失败</AlertTitle>
          <AlertDescription className="text-2xs">
            <span>{error}。当前无法确认有没有下发记录，请重试刷新核对。</span>
            {onRetry ? (
              <Button
                variant="secondary"
                size="sm"
                loading={retrying}
                loadingLabel="重试中…"
                onClick={onRetry}
              >
                重试
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : (
        <>
          {failed ? (
            <StaleDataNotice
              what="最近一次下发"
              onRetry={onRetry ?? (() => undefined)}
              retrying={retrying}
            />
          ) : null}
          {!revision ? (
            failed ? null : <p className="text-2xs text-faint">还没有下发记录。</p>
          ) : (
            <div className="space-y-2">
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
            <Detail label="时间">{fmtMs(revision.created_at_ms)}</Detail>
            <Detail label="操作人">{revision.operator || "系统"}</Detail>
            <Detail label="触发方式">{TRIGGER_LABEL[revision.trigger] ?? revision.trigger}</Detail>
            <Detail label="结果">
              <Badge tone={result?.tone ?? "neutral"}>{result?.label ?? "未知"}</Badge>
            </Detail>
          </dl>
          <div className="flex flex-wrap items-center gap-2 text-2xs text-faint">
            <span className="font-mono">{revision.id}</span>
            <span>·</span>
            <span>{revision.reason || "没有填写原因"}</span>
            <span>·</span>
            <span>{applyConfirmationText(lastApplyConfirmed)}</span>
          </div>
          {revision.status === "failed" && revision.error_detail ? (
            <Alert variant="danger">
              <AlertTitle>最近一次下发失败</AlertTitle>
              <AlertDescription className="text-2xs">{revision.error_detail}</AlertDescription>
            </Alert>
          ) : null}
            </div>
          )}
        </>
      )}
      {canRead ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-faint">
          {revision ? <span>基座网关确认：{applyConfirmationText(lastApplyConfirmed)}</span> : null}
          {/* 票 155：版本历史从这里也能进，与顶栏徽章同一个去处。 */}
          <ConfigRevisionLink
            latest={revision ?? null}
            pending={loading}
            label="查看配置版本历史"
          />
        </div>
      ) : null}
    </PanelSection>
  );
}

/** 日志回流与尝试链：上次成功时间、回流间隔、上次收到尝试链。 */
export function PullAndAttemptSection({
  usagePull,
  lastAttemptPushAtMs,
}: {
  usagePull: UsagePullStatus | null | undefined;
  lastAttemptPushAtMs: number | null | undefined;
}) {
  const meta = jobStatusMeta(usagePull?.last_status);
  const interval = usagePull?.interval_seconds ?? 10;
  return (
    <PanelSection
      id="system-pull-attempt"
      title="日志回流与尝试链"
      description={`使用日志约 ${interval} 秒回流一次；日志页的「刷新」会立刻拉取一次。`}
    >
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        <Detail label="上次日志回流">
          {usagePull?.last_success_at_ms ? fmtMs(usagePull.last_success_at_ms) : "还没回流过"}
        </Detail>
        <Detail label="回流间隔">{usageIntervalText(usagePull?.interval_seconds)}</Detail>
        <Detail label="下次日志回流">{fmtMs(usagePull?.next_run_at_ms)}</Detail>
        <Detail label="最近回流状态">
          <Badge tone={meta.tone}>{meta.label}</Badge>
        </Detail>
        <Detail label="上次收到尝试链">
          <span data-slot="last-attempt-push">{attemptPushText(lastAttemptPushAtMs)}</span>
        </Detail>
      </dl>
      <p className="text-2xs text-faint">
        「上次收到尝试链」来自基座网关最后一次推送尝试链的时间；从未收到时这里会直接说明，
        发一次请求后几秒内会更新。
      </p>
    </PanelSection>
  );
}

/** 部署运行参数：环境变量只读表。不再叫「运行信息」，避免与运行状态混为一谈。 */
export function RunInfoSection({ items }: { items: SettingsItem[] }) {
  const runInfo = items.filter((item) => isRunInfoKey(item.key));
  return (
    <PanelSection
      id="system-run-info"
      title="部署运行参数"
      description="来自用户平台环境变量（SLIPSTREAM_*），界面上不可修改；变更需要改部署配置后重启。"
    >
      {runInfo.length === 0 ? (
        <p className="text-2xs text-faint">
          用户平台未下发运行参数键（gateway_artifact_path / usage_poll_interval_s /
          client_key_length / price_version）。
        </p>
      ) : (
        <TableWrap className="rounded-md border border-border">
          <Table>
            <THead>
              <tr>
                <TH>配置项</TH>
                <TH>值</TH>
                <TH className="text-right">更新时间</TH>
              </tr>
            </THead>
            <tbody>
              {runInfo.map((item) => {
                const known = RUN_INFO_KEYS.find((entry) => entry.key === item.key);
                return (
                  <TR key={item.key}>
                    <TD>
                      <div className="flex flex-wrap items-baseline gap-1.5">
                        <span className="text-title">{known?.label ?? item.label ?? item.key}</span>
                        <span className="font-mono text-2xs text-faint">{item.key}</span>
                      </div>
                    </TD>
                    <TD className="tnum">{item.value}</TD>
                    <TD className="tnum text-right text-2xs text-faint">
                      {item.updated_at ? fmtMs(Date.parse(item.updated_at)) : "-"}
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </Table>
        </TableWrap>
      )}
    </PanelSection>
  );
}
