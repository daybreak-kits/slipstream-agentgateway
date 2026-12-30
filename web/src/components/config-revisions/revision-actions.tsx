import { ActionButton } from "@/components/ui/action-button";
import type { ConfigRevision } from "@/types";

/**
 * 配置版本行的行内操作（票 61）：失败的下发多一个「重试」——等于按当前保存的
 * 配置手动下发一次，走和保存同一套反馈；其余行只有「详情」。
 * 票 163：行内动作走 ui/action-button 的既有收纳规则（sm 档在 lg 以下只留图标），
 * 不再自拼「图标 + 文字」的普通按钮。
 */
export function RevisionActions({
  row,
  retryPending,
  retryBusy = false,
  canRetry,
  retryLocked = false,
  retryLockedReason,
  onOpen,
  onRetry,
}: {
  row: ConfigRevision;
  retryPending: boolean;
  /** 任一重试下发在途：整表其他失败行也必须禁用，防止并发非幂等 apply。 */
  retryBusy?: boolean;
  /** 没有 config:write 时不显示重试：下发是写操作。 */
  canRetry: boolean;
  /** F03：上次下发结果不确定/正在刷新核对时禁止重提，并给出可见禁用原因。 */
  retryLocked?: boolean;
  retryLockedReason?: string;
  onOpen: (row: ConfigRevision) => void;
  onRetry: (row: ConfigRevision) => void;
}) {
  return (
    <div className="flex flex-nowrap items-center justify-end gap-1">
      {row.status === "failed" && canRetry ? (
        <ActionButton
          action="refresh"
          disabled={retryPending || retryBusy || retryLocked}
          title={
            retryLocked
              ? retryLockedReason
              : retryBusy && !retryPending
                ? "已有一次重试下发正在进行，完成前不能再次重试下发"
                : "按当前保存的配置手动下发一次"
          }
          onClick={() => onRetry(row)}
        >
          {retryPending ? "重试中" : "重试"}
        </ActionButton>
      ) : null}
      <ActionButton action="view" onClick={() => onOpen(row)}>
        详情
      </ActionButton>
    </div>
  );
}
