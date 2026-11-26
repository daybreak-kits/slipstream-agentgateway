import { Button } from "@/components/ui/button";
import { ACTION_ICONS } from "@/lib/icons";
import type { ConfigRevision } from "@/types";

/**
 * 配置版本行的行内操作（票 61）：失败的下发多一个「重试」——等于按当前保存的
 * 配置手动下发一次，走和保存同一套反馈；其余行只有「详情」。
 */
export function RevisionActions({
  row,
  retryPending,
  canRetry,
  onOpen,
  onRetry,
}: {
  row: ConfigRevision;
  retryPending: boolean;
  /** 没有 config:write 时不显示重试：下发是写操作。 */
  canRetry: boolean;
  onOpen: (row: ConfigRevision) => void;
  onRetry: (row: ConfigRevision) => void;
}) {
  return (
    <div className="flex flex-nowrap items-center justify-end gap-1">
      {row.status === "failed" && canRetry ? (
        <Button
          variant="ghost"
          size="dense"
          disabled={retryPending}
          title="按当前保存的配置手动下发一次"
          onClick={() => onRetry(row)}
        >
          <ACTION_ICONS.refresh className="h-3.5 w-3.5" /> {retryPending ? "重试中" : "重试"}
        </Button>
      ) : null}
      <Button variant="ghost" size="dense" onClick={() => onOpen(row)}>
        <ACTION_ICONS.view className="h-3.5 w-3.5" /> 详情
      </Button>
    </div>
  );
}
