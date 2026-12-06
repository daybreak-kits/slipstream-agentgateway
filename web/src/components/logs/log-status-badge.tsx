import { StatusBadge } from "@/components/ui/status-badge";
import { cn } from "@/lib/utils";

import { statusTone } from "./format";
import { resultKindLabel, resultKindText, resultKindTone } from "./result-kind";

/**
 * 日志状态徽章（W13 票 102）：状态码与结果分类的组合展示，列表、抽屉共用。
 *
 * - 状态码 > 0：显示状态码；分类非空时再跟一个分类徽章（最终成功但过程失败的行
 *   同时露出 200 与「超时」，用户能看出这一行最终是成功的）。
 * - 状态码为 0（没有最终响应）：不显示数字，只显示分类；未命中已知样例的行显示
 *   「未归类」，不再出现旧实现的「无状态」。
 */
export function LogStatusBadge({
  status,
  resultKind,
  className,
}: {
  status: number;
  resultKind?: string | null;
  className?: string;
}) {
  const kindLabel = resultKindLabel(resultKind);
  return (
    <span
      data-slot="log-status"
      className={cn("inline-flex flex-wrap items-center gap-1", className)}
    >
      {status > 0 ? <StatusBadge tone={statusTone(status)}>{status}</StatusBadge> : null}
      {status > 0
        ? kindLabel
          ? <StatusBadge tone={resultKindTone(resultKind)}>{kindLabel}</StatusBadge>
          : null
        : <StatusBadge tone={resultKindTone(resultKind)}>{resultKindText(resultKind)}</StatusBadge>}
    </span>
  );
}
