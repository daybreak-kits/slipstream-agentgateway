/**
 * 日志页回流说明（W4 票60 乙-6）。
 *
 * 使用日志由后台任务约 60 秒回流一次；这里的「刷新」不是重新查询页面缓存，
 * 而是 POST /api/v1/usage/pull 立刻向基座网关拉一次。等待与结果都在这条说明里
 * 就地反馈，不弹 toast、不遮表格。
 */

import { Spinner } from "@/components/ui/spinner";
import { fmtMs } from "@/lib/format";
import { cn } from "@/lib/utils";

export type PullFeedbackTone = "success" | "warning" | "danger";

export interface PullFeedback {
  tone: PullFeedbackTone;
  text: string;
}

const FEEDBACK_CLASS: Record<PullFeedbackTone, string> = {
  success: "text-success-text",
  warning: "text-warning-text",
  danger: "text-danger-text",
};

export function LogsPullNote({
  lastSuccessAtMs,
  intervalSeconds = 60,
  loading = false,
  error = null,
  canPull,
  pending,
  feedback,
}: {
  lastSuccessAtMs: number | null | undefined;
  intervalSeconds?: number;
  loading?: boolean;
  error?: string | null;
  canPull: boolean;
  pending: boolean;
  feedback: PullFeedback | null;
}) {
  return (
    <div
      data-slot="logs-pull-note"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-surface-2/60 px-3 py-2 text-2xs"
    >
      <p className="text-body">
        <span className="font-medium text-title">
          使用日志约 {intervalSeconds} 秒回流一次
        </span>
        <span className="mx-1.5 text-faint">·</span>
        上次回流：
        <span className="tnum">
          {loading ? "正在读取…" : lastSuccessAtMs ? fmtMs(lastSuccessAtMs) : "还没回流过"}
        </span>
      </p>
      <p className="text-faint">
        {canPull
          ? "「刷新」会立即向基座网关拉取一次。"
          : "当前角色没有 logs:pull 权限，刷新只重读已有数据。"}
      </p>
      {error ? <p className="text-warning-text">回流状态读取失败：{error}</p> : null}
      <span
        role="status"
        aria-live="polite"
        data-slot="logs-pull-feedback"
        className={cn(
          "min-w-0",
          pending ? "text-body" : feedback ? FEEDBACK_CLASS[feedback.tone] : "",
        )}
      >
        {pending ? (
          <span className="inline-flex items-center gap-1.5">
            <Spinner size="sm" />
            正在拉取…
          </span>
        ) : (
          feedback?.text ?? ""
        )}
      </span>
    </div>
  );
}
