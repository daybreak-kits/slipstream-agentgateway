import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/** FB-13：后台刷新失败时保留上一份成功数据，明确标注可能已过期并提供重试。 */
export function QueryStaleNotice({
  error,
  onRetry,
  what = "数据",
}: {
  error: unknown;
  onRetry?: () => void;
  what?: string;
}) {
  const message =
    error instanceof Error ? error.message : typeof error === "string" ? error : "请求失败";
  return (
    <Alert variant="warning" role="status" data-slot="stale-data-notice" className="mb-2">
      <AlertTitle className="line-clamp-none">
        刷新失败，当前显示上次成功的{what}，可能已过期
      </AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-2">
        <span>{message}</span>
        {onRetry ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            重试
          </Button>
        ) : null}
      </AlertDescription>
    </Alert>
  );
}
