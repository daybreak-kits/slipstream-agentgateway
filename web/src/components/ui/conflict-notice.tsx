import { conflictInfo } from "@/lib/control-plane/errors";
import { fmtMs } from "@/lib/format";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export interface ConflictNoticeProps {
  /** 保存失败的错误对象；不是 409 版本冲突时什么都不渲染。 */
  error: unknown;
  /** 「加载最新内容」：重新取服务端行并回填表单。 */
  onReload?: () => void;
  reloading?: boolean;
  title?: string;
  description?: string;
}

/**
 * 版本冲突提示（票 53 能用版，统一封装在 W4）：别人已经改过时原地提示，
 * 表单内容保留；只提供「加载最新内容」，不提供强制覆盖。
 *
 * 只在 `conflictInfo(error)` 拿到 latest_version 与 updated_at_ms 时出现；
 * 重名等其他 409 仍按普通错误展示。票 51 落地后调用方把 version 带进写请求，
 * 这里无需再改。
 */
export function ConflictNotice({
  error,
  onReload,
  reloading = false,
  title = "别人已经改过，这次没有生效",
  description,
}: ConflictNoticeProps) {
  const conflict = conflictInfo(error);
  if (conflict === null) return null;
  return (
    <Alert variant="warning">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="space-y-2">
        <p>
          {description ??
            "服务端已有更新的版本（版本 " +
              conflict.latestVersion +
              "，修改于 " +
              fmtMs(conflict.updatedAtMs) +
              "）。你填写的内容还在，可先复制保存，再加载最新内容核对后重新提交。"}
        </p>
        {onReload ? (
          <Button variant="outline" size="sm" onClick={onReload} disabled={reloading}>
            {reloading ? "加载中…" : "加载最新内容"}
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
