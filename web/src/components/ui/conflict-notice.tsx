import { conflictNoticeOf } from "@/lib/control-plane/errors";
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
 * 覆盖两种 409：版本号对不上（显示最新版本与修改时间）与字段重名
 * （显示 details.field/value）。其他 409 仍按普通错误展示。
 */
export function ConflictNotice({
  error,
  onReload,
  reloading = false,
  title = "别人已经改过，这次没有生效",
  description,
}: ConflictNoticeProps) {
  const conflict = conflictNoticeOf(error);
  if (conflict === null) return null;
  const heading = conflict.kind === "version" ? title : "名称已被占用，这次没有生效";
  const body =
    conflict.kind === "version"
      ? "服务端已有更新的版本（版本 " +
        conflict.latestVersion +
        "，修改于 " +
        fmtMs(conflict.updatedAtMs) +
        "）。你填写的内容还在，可先复制保存，再加载最新内容核对后重新提交。"
      : "字段「" +
        conflict.field +
        "」" +
        (conflict.value !== "" ? "的值「" + conflict.value + "」" : "") +
        "已被其他记录使用。你填写的内容还在，可换一个值后重新提交，或加载最新内容查看。" +
        (conflict.message !== "" ? "（" + conflict.message + "）" : "");
  return (
    <Alert variant="warning">
      <AlertTitle>{heading}</AlertTitle>
      <AlertDescription className="space-y-2">
        <p>{description ?? body}</p>
        {onReload ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={onReload}
            loading={reloading}
            loadingLabel="加载中…"
          >
            加载最新内容
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
