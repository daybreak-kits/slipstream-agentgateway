import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface StaleDataNoticeProps {
  /** 旧数据的对象名，例如「用户列表」「系统状态」。 */
  what: string;
  onRetry: () => void;
  retrying?: boolean;
  className?: string;
}

/**
 * v4.3 FB-13：刷新失败但已有旧数据时保留原内容，只在上方标明这份数据可能已过期并提供重试。
 * 只在确定存在缓存数据时渲染；首次加载失败仍应使用完整错误态。
 */
export function StaleDataNotice({ what, onRetry, retrying = false, className }: StaleDataNoticeProps) {
  return (
    <Alert variant="warning" data-slot="stale-data-notice" className={cn("shrink-0", className)}>
      <AlertTitle>刷新失败，当前显示的是上次加载的{what}</AlertTitle>
      <AlertDescription>
        <span>这份数据可能已过期；请重试刷新核对后再做判断。</span>
        <Button
          variant="secondary"
          size="sm"
          loading={retrying}
          loadingLabel="重试中…"
          onClick={onRetry}
        >
          重试
        </Button>
      </AlertDescription>
    </Alert>
  );
}
