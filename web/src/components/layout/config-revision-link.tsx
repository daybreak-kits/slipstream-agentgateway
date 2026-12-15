import { Link } from "react-router-dom";

import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * 配置版本入口（票 155）：顶栏徽章与运营设置「最近一次下发」共用这一个链接，
 * 都落到网关策略的配置版本页签（规范 8.2 / 13：入口可点、去处唯一）。
 */
export const CONFIG_REVISIONS_PATH = "/gateway-policies?tab=revisions";

export function ConfigRevisionLink({
  latest,
  pending = false,
  label = "配置版本",
  className,
}: {
  /** 启动接口里的最新一条配置版本；没有 config:read 时调用方不渲染。 */
  latest: { id: string } | null;
  /** 启动接口还在读：占位骨架，链接照样可点。 */
  pending?: boolean;
  label?: string;
  className?: string;
}) {
  return (
    <Link
      to={CONFIG_REVISIONS_PATH}
      title="查看配置版本历史"
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-sm text-2sm text-body hover:text-title",
        className,
      )}
    >
      {label}
      {pending ? (
        <Skeleton className="h-4 w-24" />
      ) : latest ? (
        <Badge tone="primary" className="tnum" title={latest.id}>
          {latest.id.slice(0, 8)}
        </Badge>
      ) : (
        <Badge tone="warning">未知</Badge>
      )}
    </Link>
  );
}
