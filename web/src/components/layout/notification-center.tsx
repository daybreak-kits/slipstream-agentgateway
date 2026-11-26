/**
 * 顶栏通知中心（W4 票60 乙-8）：数据只来自 GET /api/v1/notifications，每 60 秒拉一次。
 *
 * 后端每次按现有事实即时派生通知，没有本地存储。类型筛选直接用后端的 type 字段；
 * 未读数用信封的 unread_count（目前等于 total，已读状态票 69 再补）。
 */
import { useQuery } from "@tanstack/react-query";
import { Activity, Bell, Info, Settings2, Wallet } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { controlPlane } from "@/lib/control-plane";
import type { NotificationItem } from "@/lib/control-plane/operations/notifications";
import { filterNotifications, type NotificationFilter } from "@/lib/notification-filter";
import { queryOptions } from "@/lib/query-options";
import { cn } from "@/lib/utils";

const TYPE_META: Record<string, { icon: typeof Info; className: string; label: string }> = {
  config: { icon: Settings2, className: "text-primary", label: "配置" },
  billing: { icon: Wallet, className: "text-warning-text", label: "计费" },
  runtime: { icon: Activity, className: "text-info-text", label: "运行" },
};
const FALLBACK_META = { icon: Info, className: "text-muted-foreground", label: "通知" };

const FILTERS: Array<{ value: NotificationFilter; label: string }> = [
  { value: "all", label: "全部" },
  { value: "config", label: "配置" },
  { value: "billing", label: "计费" },
  { value: "runtime", label: "运行" },
];

const TIME_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** 行 hover 详情全文：标题在前、正文随后（单行省略后完整信息靠 title 兜底）。 */
function detailOf(item: NotificationItem): string {
  return item.summary ? item.title + "：" + item.summary : item.title;
}

/** 导出供 check-ui-foundation SSR 渲染真实行 DOM（面板容器在 Radix Portal 内，SSR 不落 DOM）。 */
export function NotificationRow({
  item,
  onOpen,
}: {
  item: NotificationItem;
  onOpen?: (item: NotificationItem) => void;
}) {
  const meta = TYPE_META[item.type] ?? FALLBACK_META;
  const at = new Date(item.at_ms);
  return (
    <li
      className="border-b border-border last:border-b-0"
      title={detailOf(item)}
      data-slot="notification-row"
    >
      <button
        type="button"
        onClick={() => onOpen?.(item)}
        className="flex w-full gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-surface-2 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
      >
        {/* 图标 16px 对标题行高 20px（text-2sm）：mt-0.5 = (20-16)/2，与标题垂直居中 */}
        <meta.icon className={cn("mt-0.5 h-4 w-4 shrink-0", meta.className)} strokeWidth={1.75} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2" data-slot="notification-head">
            <p
              className="truncate text-2sm font-medium text-title"
              title={item.title}
              data-slot="notification-title"
            >
              {item.title}
            </p>
            <time
              className="shrink-0 text-2xs text-faint"
              dateTime={at.toISOString()}
              data-slot="notification-time"
            >
              <span className="sr-only">{meta.label}，</span>
              {TIME_FORMAT.format(at)}
            </time>
          </div>
          {item.summary ? (
            <p
              className="mt-0.5 truncate text-2xs text-muted-foreground"
              data-slot="notification-desc"
            >
              {item.summary}
            </p>
          ) : null}
        </div>
      </button>
    </li>
  );
}

export function NotificationCenter() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<NotificationFilter>("all");
  const notifications = useQuery({
    queryKey: ["notifications"],
    queryFn: ({ signal }) => controlPlane.notifications.list({ pageSize: 100 }, { signal }),
    ...queryOptions.poll("slow", "notification"),
  });
  const all = notifications.data?.items ?? [];
  const shown = filterNotifications(all, filter);
  const unread = notifications.data?.unread_count ?? 0;

  const onOpenItem = (item: NotificationItem) => {
    setOpen(false);
    if (item.link) navigate(item.link);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          title={unread > 0 ? "通知（" + unread + " 条未读）" : "通知"}
          aria-label={unread > 0 ? "通知，未读 " + unread + " 条" : "通知"}
        >
          <Bell className="size-4" />
          {unread > 0 ? (
            <span className="absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-none text-white">
              {unread > 9 ? "9+" : unread}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[min(20rem,calc(100vw-2rem))] p-0"
        data-slot="notification-panel"
      >
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <span className="text-2sm font-medium text-title">通知</span>
          <span className="text-2xs text-faint">
            {unread > 0 ? unread + " 条待处理" : "没有待处理"}
          </span>
        </div>

        {all.length > 0 ? (
          <div
            role="group"
            aria-label="按类型筛选通知"
            className="flex items-center gap-1 border-b border-border px-2 py-1.5"
            data-slot="notification-filters"
          >
            {FILTERS.map((entry) => (
              <button
                key={entry.value}
                type="button"
                aria-pressed={filter === entry.value}
                onClick={() => setFilter(entry.value)}
                className={cn(
                  "rounded-control px-2 py-1 text-2xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus-ring",
                  filter === entry.value
                    ? "bg-primary-soft text-primary"
                    : "text-muted-foreground hover:bg-surface-2 hover:text-title",
                )}
              >
                {entry.label}
              </button>
            ))}
          </div>
        ) : null}

        {notifications.isPending ? (
          <p className="px-3 py-10 text-center text-2sm text-faint">正在加载通知…</p>
        ) : notifications.isError ? (
          <div className="space-y-2 px-3 py-8 text-center">
            <p className="text-2sm text-title">通知加载失败</p>
            <p className="text-2xs text-faint">{notifications.error.message}</p>
            <Button variant="outline" size="sm" onClick={() => void notifications.refetch()}>
              重试
            </Button>
          </div>
        ) : shown.length === 0 ? (
          <p className="px-3 py-10 text-center text-2sm text-faint">
            {all.length === 0 ? "暂无通知" : "这个类型下没有通知"}
          </p>
        ) : (
          <ul className="max-h-96 overflow-y-auto">
            {shown.map((item) => (
              <NotificationRow key={item.id} item={item} onOpen={onOpenItem} />
            ))}
          </ul>
        )}
        {notifications.data && notifications.data.total > all.length ? (
          <p className="border-t border-border px-3 py-2 text-center text-2xs text-faint">
            仅显示最近 {all.length} 条，共 {notifications.data.total} 条
          </p>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
