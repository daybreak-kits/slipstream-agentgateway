import { Button } from "@/components/ui/button";

export interface BootstrapErrorProps {
  title: string;
  description: string;
  onRetry: () => void;
  /** 重试请求在途：按钮写进行中并禁用，避免连点（规范 10.6）。 */
  retrying: boolean;
}

/**
 * 启动接口失败的统一说明与重试（W15 票 145）。
 *
 * 受保护路由与登录页共用：两种情况都要说清「这是后端故障，不是你的登录失效」，
 * 并给同一个重试动作，避免两处文案与行为漂移（规范 11.4 错误态）。
 */
export function BootstrapError({ title, description, onRetry, retrying }: BootstrapErrorProps) {
  return (
    <div data-slot="bootstrap-error" className="space-y-3 text-center">
      <p className="text-sm font-medium text-title">{title}</p>
      <p className="text-sm leading-6 text-faint">{description}</p>
      <Button variant="secondary" onClick={onRetry} disabled={retrying}>
        {retrying ? "重试中…" : "重试"}
      </Button>
    </div>
  );
}
