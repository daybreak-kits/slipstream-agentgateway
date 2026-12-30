import type { ReactNode } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

interface ChartCardProps {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /** 动作区容器附加类：趋势卡用它在 lg 把页签条放进 260px 右栏轨道（W11 票 84）。 */
  actionsClassName?: string;
  loading?: boolean;
  error?: unknown;
  /** 是否已有成功加载的旧数据；为 true 时 error 表示刷新失败（FB-13），保留旧图并标明可能过期。 */
  hasData?: boolean;
  onRetry?: () => void;
  /** 空态提示；null 表示不空。 */
  emptyText?: string | null;
  emptyAction?: ReactNode;
  className?: string;
  children: ReactNode;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "请求失败，请稍后重试";
}

/** 看板卡片的四态外壳：加载骨架 / 空态（带主操作）/ 错误态（可重试）/ 内容。 */
export function ChartCard({
  title,
  subtitle,
  actions,
  actionsClassName,
  loading = false,
  error,
  hasData = false,
  onRetry,
  emptyText = null,
  emptyAction,
  className,
  children,
}: ChartCardProps) {
  const hasError = error !== undefined && error !== null && error !== false;
  const staleError = hasError && hasData;
  const fatalError = hasError && !hasData;
  return (
    <Card className={className}>
      <CardHeader className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <CardTitle>{title}</CardTitle>
          {subtitle !== undefined && <div className="mt-0.5 text-2xs text-faint">{subtitle}</div>}
        </div>
        {actions !== undefined && (
          <div className={cn("flex shrink-0 items-center gap-2", actionsClassName)}>
            {actions}
          </div>
        )}
      </CardHeader>
      <CardContent>
        {staleError ? (
          <div className="mb-2" data-testid="chart-card-stale">
            <Alert variant="warning">
              <AlertTitle>刷新失败，数据可能已过期</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>以下为上次成功加载的数据（{errorMessage(error)}）。</span>
                {onRetry !== undefined && (
                  <Button variant="link" size="sm" onClick={onRetry} className="h-auto p-0 text-2xs">
                    重试
                  </Button>
                )}
              </AlertDescription>
            </Alert>
          </div>
        ) : null}
        {fatalError ? (
          <div className="space-y-2 py-6">
            <Alert variant="danger">
              <AlertTitle>加载失败</AlertTitle>
              <AlertDescription>{errorMessage(error)}</AlertDescription>
            </Alert>
            {onRetry !== undefined && (
              <Button variant="secondary" size="sm" onClick={onRetry}>
                重试
              </Button>
            )}
          </div>
        ) : staleError ? (
          children
        ) : loading ? (
          <div className="space-y-2 py-2">
            <Skeleton className="h-3 w-1/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : emptyText !== null ? (
          <div className="space-y-2 py-4">
            <Empty text={emptyText} />
            {emptyAction}
          </div>
        ) : (
          children
        )}
      </CardContent>
    </Card>
  );
}
