import { lazy, Suspense } from "react";

import { usePermissions } from "@/lib/permissions";

import type { TimeWindow } from "@/components/time-range-picker";

/**
 * 毛利块的权限门（票65）：无 billing:cost 时直接不渲染，也不触发 import，
 * 因此看板不会为无权限用户下载 margin-panel chunk，更不会发出毛利请求。
 * 有权限时才动态 import；权限从空到有（登录态刷新）后也能自然加载。
 */
const MarginPanel = lazy(() =>
  import("./margin-panel").then((module) => ({ default: module.MarginPanel })),
);

function MarginFallback() {
  return (
    <div
      className="grid gap-3 lg:grid-cols-[minmax(0,280px)_minmax(0,1fr)]"
      aria-busy="true"
      aria-label="毛利加载中"
    >
      <div className="h-40 animate-pulse rounded-card border border-border bg-surface" />
      <div className="h-64 animate-pulse rounded-card border border-border bg-surface" />
    </div>
  );
}

export function MarginSection({ window }: { window: TimeWindow }) {
  const { can } = usePermissions();
  if (!can("billing:cost")) return null;
  return (
    <Suspense fallback={<MarginFallback />}>
      <MarginPanel window={window} />
    </Suspense>
  );
}
