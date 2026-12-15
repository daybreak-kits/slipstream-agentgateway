import { ChevronDown, Circle, GitBranch, Trophy } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { StatusBadge } from "@/components/ui/status-badge";
import type { LogAttemptOut } from "@/generated/contract";
import { fmtSeconds } from "@/lib/format";

import { attemptFailureSummary, upstreamBodySummary, upstreamBodyText } from "./error-summary";
import { statusTone } from "./format";
import {
  attemptResultKind,
  resultKindLabel,
  resultKindTone,
  UNCLASSIFIED_RESULT_LABEL,
} from "./result-kind";
import { useLogAttempts } from "./use-log-attempts";

/** 无尝试记录时的统一降级文案（列表、popover、抽屉三处一致）。 */
const NO_CHAIN_RECORD_TEXT = "无链路记录";

function attemptTone(status: number | null | undefined): ReturnType<typeof statusTone> {
  return status === null || status === undefined ? "neutral" : statusTone(status);
}

function attemptFailed(attempt: LogAttemptOut): boolean {
  return attempt.outcome === "error" || (attempt.status_code ?? 0) >= 400;
}

/** 折叠行错误摘要：最后一次尝试的错误类型/文案压成一行（拼装规则见 error-summary）。 */
function attemptErrorSummary(attempt: LogAttemptOut): string {
  return attemptFailureSummary(
    attempt.status_code,
    attempt.error_type,
    attempt.error_message,
    attemptResultKind(attempt),
  );
}

/** 显示「上游标志#密钥序号」；序号由服务端归一化，组件不解析 provider ref。 */
function attemptUpstreamLabel(attempt: LogAttemptOut): string {
  const name = attempt.upstream_name || attempt.upstream_id || "-";
  const seq = attempt.upstream_key_seq;
  return seq === null || seq === undefined ? name : name + "#" + seq;
}

/**
 * 每一跳的状态徽章（W13 票 102）：状态码为 0 时显示该跳派生出的结果分类（未命中样例
 * 显示「未归类」，不再出现旧实现的「无状态」）；有状态码时状态码后跟分类徽章，
 * 这样「最终成功但过程失败」的请求也能看出是哪一轮因何失败。
 */
function AttemptStatusBadges({ attempt }: { attempt: LogAttemptOut }) {
  const kind = attemptResultKind(attempt);
  const status = attempt.status_code;
  if (status === null || status === undefined) {
    return (
      <StatusBadge tone={resultKindTone(kind)}>
        {kind ? resultKindLabel(kind) : UNCLASSIFIED_RESULT_LABEL}
      </StatusBadge>
    );
  }
  return (
    <>
      <StatusBadge tone={attemptTone(status)}>{status}</StatusBadge>
      {kind ? <StatusBadge tone={resultKindTone(kind)}>{resultKindLabel(kind)}</StatusBadge> : null}
    </>
  );
}

/** 无尝试记录：明确告诉运营者这是数据缺失，不是「没有重试」。 */
export function NoChainRecord() {
  return <p className="text-2xs text-faint">{NO_CHAIN_RECORD_TEXT}</p>;
}

/**
 * 请求尝试链展示（ticket 04 / ADR-028；W7-D6 收进模型格）：列表 popover 与日志详情
 * 抽屉共用本组件，两处数据都来自 GET /api/v1/logs/{id}/attempts，不各自拼一份。
 * 折叠行给「轮次 · 上游渠道 · 实际模型 · 状态码与结果分类 · 耗时」；失败轮行首箭头、
 * 成功轮行首奖杯，展开——分类依据、错误全文与上游 ID 收在展开区，长错误不塞折叠行。
 */
export function RequestAttemptChain({
  attempts,
  totalDurationMs,
  resultKind,
  upstreamErrorBody,
}: {
  attempts: LogAttemptOut[];
  /** 行总耗时；缺省时用各次尝试耗时之和。 */
  totalDurationMs?: number;
  /** 请求级结果分类（日志行的 result_kind）：链头显示，空串不显示。 */
  resultKind?: string | null;
  /**
   * 票 175：这次请求拿到的上游错误响应内容。给了（含空串）才显示，空串写缺失文案；
   * 不给表示调用方另有全文出口（详情抽屉自己那一块），链里不重复。
   */
  upstreamErrorBody?: string | null;
}) {
  if (attempts.length === 0) return <NoChainRecord />;
  const totalMs =
    totalDurationMs ?? attempts.reduce((sum, attempt) => sum + (attempt.duration_ms ?? 0), 0);
  const chainKindLabel = resultKindLabel(resultKind);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-2xs font-medium text-title">路由链</p>
          {chainKindLabel ? (
            <StatusBadge
              tone={resultKindTone(resultKind)}
              data-slot="chain-result-kind"
              title="请求级结果分类：按根因归类，见 ADR-053"
            >
              {chainKindLabel}
            </StatusBadge>
          ) : null}
        </div>
        <p className="text-2xs text-faint">
          总耗时 <span className="tnum text-body">{fmtSeconds(totalMs)}</span>
        </p>
      </div>
      <ol className="space-y-1">
        {attempts.map((attempt) => {
          const failed = attemptFailed(attempt);
          // 票 175：上游响应内容只在失败轮露，折叠行给一段摘要，展开区给全文。
          const bodySummary = failed ? upstreamBodySummary(upstreamErrorBody) : "";
          const upstreamLabel = attemptUpstreamLabel(attempt);
          const attemptKind = attemptResultKind(attempt);
          const row = (
            <>
              <span className="font-medium text-title">第 {attempt.attempt} 轮：</span>
              <AttemptStatusBadges attempt={attempt} />
              <span className="text-faint">·</span>
              <span className="text-body" title={attempt.upstream_id || undefined}>
                {upstreamLabel}
              </span>
              {attempt.model ? (
                <>
                  <span className="text-faint">/</span>
                  <span className="font-mono text-body">{attempt.model}</span>
                </>
              ) : (
                <>
                  <span className="text-faint">/</span>
                  <span
                    className="text-faint"
                    data-slot="attempt-model-missing"
                    title="该轮的实际模型由基座网关的访问日志回流，旧版本或日志未开启时为空"
                  >
                    网关未上报
                  </span>
                </>
              )}
              {failed ? (
                // 票 102：每一跳直接露出报错原文（折叠行给摘要，展开区给全文）。
                <span
                  className="min-w-0 max-w-48 truncate text-danger-text"
                  data-slot="attempt-error"
                  title={attempt.error_message || attemptErrorSummary(attempt)}
                >
                  {attempt.error_message || attemptErrorSummary(attempt)}
                </span>
              ) : null}
              {failed && bodySummary ? (
                // 票 175：折叠行带一段上游响应内容，长度沿用摘要上限，全文在展开区。
                <span
                  className="min-w-0 max-w-64 truncate text-body"
                  data-slot="attempt-upstream-body"
                  title={upstreamBodyText(upstreamErrorBody)}
                >
                  {"上游响应：" + bodySummary}
                </span>
              ) : null}
              <span className="ml-auto tnum text-body">{fmtSeconds(attempt.duration_ms ?? 0)}</span>
            </>
          );
          return (
            <li
              key={attempt.attempt + "-" + (attempt.started_at_ms ?? 0)}
              data-slot="attempt-row"
              data-attempt-no={attempt.attempt}
              className="relative border-l border-border pl-3"
            >
              {failed ? (
                <details
                  data-slot="attempt-detail"
                  data-attempt-no={attempt.attempt}
                  className="group"
                >
                  <summary className="flex w-full cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 rounded text-2xs marker:hidden hover:bg-surface-2/60">
                    <ChevronDown
                      className="absolute -left-1.5 top-1.5 h-3 w-3 bg-surface text-danger transition-transform group-open:rotate-180"
                      aria-hidden="true"
                    />
                    {row}
                  </summary>
                  <div
                    data-slot="attempt-detail-body"
                    className="mt-1 rounded-md border border-border bg-surface-2/60 px-2 py-1.5"
                  >
                    <p className="text-2xs text-body" data-slot="attempt-result-kind">
                      {"结果分类：" + (attemptKind ? resultKindLabel(attemptKind) : UNCLASSIFIED_RESULT_LABEL)}
                    </p>
                    <p className="mt-1 whitespace-pre-wrap break-all text-2xs text-danger-text">
                      {"错误：" +
                        (attempt.error_message || attemptErrorSummary(attempt) || "未记录错误详情")}
                    </p>
                    {upstreamErrorBody !== undefined ? (
                      <p
                        className="mt-1 whitespace-pre-wrap break-all font-mono text-2xs text-body"
                        data-slot="attempt-upstream-body-full"
                      >
                        {"上游响应：" + upstreamBodyText(upstreamErrorBody)}
                      </p>
                    ) : null}
                    <p className="mt-1 break-all font-mono text-2xs text-faint">
                      {"上游 ID：" + (attempt.upstream_id || "-")}
                    </p>
                  </div>
                </details>
              ) : (
                <div className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded text-2xs">
                  {attemptTone(attempt.status_code) === "success" ? (
                    <Trophy
                      className="absolute -left-1.5 top-1.5 h-3 w-3 bg-surface text-success"
                      aria-hidden="true"
                    />
                  ) : (
                    <Circle
                      className="absolute -left-1.5 top-1.5 h-3 w-3 bg-surface text-faint"
                      aria-hidden="true"
                    />
                  )}
                  {row}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * 日志模型格旁的分叉图标（W7-D6）：只有存在尝试的行才渲染；图标 + aria-label（纯图标
 * 按钮惯例），点开才请求路由链（懒加载），数据与详情抽屉共用同一 query key。
 */
export function RequestAttemptChainPopover({
  eventId,
  attemptsCount,
  totalDurationMs,
  resultKind,
  upstreamErrorBody,
}: {
  eventId: string;
  attemptsCount: number;
  totalDurationMs?: number;
  resultKind?: string | null;
  /** 票 175：列表行没有别的全文出口，上游响应内容随链一起给。 */
  upstreamErrorBody?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const attemptsQuery = useLogAttempts(eventId, open);
  const attempts = attemptsQuery.data?.attempts ?? [];
  const label = "查看 " + attemptsCount + " 次尝试的路由链";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 w-auto shrink-0 gap-1 px-1.5 text-info-text"
          data-slot="log-attempts-trigger"
          data-event-id={eventId}
          aria-label={label}
          title={label}
        >
          <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="text-faint" aria-hidden="true">
            ·
          </span>
          <span className="text-2xs">尝试 {attemptsCount} 次</span>
        </Button>
      </PopoverTrigger>
      {/* 展开错误全文会把内容撑高：限高在可用空间内滚动，长错误不被裁掉（W7 US 32）。 */}
      <PopoverContent
        align="start"
        className="max-h-[min(70vh,var(--radix-popover-content-available-height))] max-w-[92vw] w-120 overflow-y-auto p-3"
        data-slot="log-attempts-popover"
      >
        {attemptsQuery.isPending ? (
          <p className="flex items-center gap-2 text-2xs text-faint">
            <Spinner size="sm" />
            正在加载路由链
          </p>
        ) : attemptsQuery.isError ? (
          <p className="text-2xs text-danger-text">
            路由链加载失败：
            {attemptsQuery.error instanceof Error ? attemptsQuery.error.message : "未知错误"}
          </p>
        ) : (
          <RequestAttemptChain
            attempts={attempts}
            totalDurationMs={totalDurationMs}
            resultKind={resultKind}
            upstreamErrorBody={upstreamErrorBody}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}
