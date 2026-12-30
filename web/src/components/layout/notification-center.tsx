/**
 * 顶栏通知中心（W4 票60 乙-8）：数据只来自 GET /api/v1/notifications。
 *
 * 后端每次按现有事实即时派生通知，没有本地存储。类型筛选直接用后端的 type 字段；
 * 已读状态只存在当前浏览器（lib/notification-read）。成功提示只弹 toast，不写这里。
 *
 * W16 票146 的两条读：面板关着只请求 /notifications/count（只为徽章上的数字，每 60 秒
 * 一次），列表 GET /notifications 加 `enabled: open`，点开才拉、且只要 50 条。徽章与
 * 面板用同一份 id 列表算未读，所以点开那一刻数字不会跳变。
 */
import { useQuery } from "@tanstack/react-query";
import { Activity, Bell, Info, Settings2, Wallet } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";

import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { controlPlane } from "@/lib/control-plane";
import type { NotificationItem } from "@/lib/control-plane/operations/notifications";
import { filterNotifications, type NotificationFilter } from "@/lib/notification-filter";
import {
  freshNotificationListIds,
  markAllNotificationsRead,
  markNotificationRead,
  notificationUnreadSummary,
  useReadNotificationIds,
} from "@/lib/notification-read";
import { DEFAULT_PAGE_SIZE } from "@/lib/page-size";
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
  unread = false,
  onOpen,
}: {
  item: NotificationItem;
  /** 本地没标过已读：标题前加一个圆点，和未读数同口径。 */
  unread?: boolean;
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
      {/* RED-02：整行可点也必须使用项目 Button 原语；保留核心的固定高/居中/字号覆盖与
          平台行的悬停、按下语义，列表行仍满宽左对齐、自然高度，键盘焦点由原语/全局 token 提供。 */}
      <Button
        type="button"
        variant="ghost"
        data-slot="notification-row-action"
        onClick={() => onOpen?.(item)}
        className="h-auto w-full justify-start gap-2.5 whitespace-normal rounded-none px-3 py-2.5 text-left text-2sm font-normal text-title hover:bg-surface-2 hover:text-title active:bg-surface-2 active:text-title"
      >
        {/* 图标 16px 对标题行高 20px（text-2sm）：mt-0.5 = (20-16)/2，与标题垂直居中 */}
        <meta.icon className={cn("mt-0.5 h-4 w-4 shrink-0", meta.className)} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2" data-slot="notification-head">
            <span className="flex min-w-0 items-center gap-1.5">
              {unread ? (
                <span
                  aria-label="未读"
                  className="size-1.5 shrink-0 rounded-full bg-primary"
                  data-slot="notification-unread-dot"
                />
              ) : null}
              <p
                className="truncate text-2sm font-medium text-title"
                title={item.title}
                data-slot="notification-title"
              >
                {item.title}
              </p>
            </span>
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
      </Button>
    </li>
  );
}

export function NotificationCenter() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  // 每次打开记录时刻：关闭后 enabled:false 不清 data，旧成功结果仍会留在 observer。
  const [openedAt, setOpenedAt] = useState(0);
  const [filter, setFilter] = useState<NotificationFilter>("all");
  // W16 票146：关闭时只跑这一条计数查询，铃铛徽章的数字靠它维持。
  const count = useQuery({
    queryKey: ["notifications", "count"],
    queryFn: ({ signal }) => controlPlane.notifications.count({ signal }),
    ...queryOptions.poll("slow", "notification"),
  });
  const notifications = useQuery({
    queryKey: ["notifications"],
    queryFn: ({ signal }) => controlPlane.notifications.list({ pageSize: DEFAULT_PAGE_SIZE }, { signal }),
    // 打开才拉：查询带轮询间隔，关着的时候一次请求都不该发出去。
    enabled: open,
    // 用 live 档（每次挂载都取、不缓存）：notification 档的 30 秒 staleTime 会让
    // 刚关再开复用到旧列表，而票面要求每次打开都看到最新一条。live 的 gcTime 为 0，
    // 面板关掉后列表也不留在内存里。
    ...queryOptions.poll("slow", "live"),
  });
  const all = notifications.data?.items ?? [];
  const shown = filterNotifications(all, filter);
  const readIds = useReadNotificationIds();
  // W10 乙-4：只算「接口返回、且本地没标过」的条目。后端 unread_count 是全库未读数，
  // 减本页已读会算出负数或虚高，不再参与。W16 票146 起数据源改为 count 返回的 id
  // 列表：与打开后的列表同口径，关闭→打开时徽章数字不跳变。
  const unreadSummary = notificationUnreadSummary({
    countIds: count.data?.unread_ids,
    countFailed: count.isError,
    countPending: count.isPending,
    countStale: count.isError && count.data !== undefined,
    listIds: freshNotificationListIds({
      open,
      openedAt,
      status: notifications.status,
      isFetching: notifications.isFetching,
      dataUpdatedAt: notifications.dataUpdatedAt,
      items: notifications.data?.items,
    }),
    readIds,
  });
  const unread = unreadSummary.unread;
  const bellLabel =
    unread > 0
      ? "通知（" + unread + " 条未读" + (unreadSummary.stale ? "，可能已过期" : "") + "）"
      : unreadSummary.kind === "unavailable"
        ? "通知（未读数量读取失败，打开查看）"
        : unreadSummary.kind === "loading"
          ? "通知（正在读取未读数）"
          : "通知";
  const listStale = notifications.isError && notifications.data !== undefined;

  const onOpenItem = (item: NotificationItem) => {
    markNotificationRead(item.id);
    setOpen(false);
    if (item.link) navigate(item.link);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setOpenedAt(Date.now());
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <IconButton
          variant="ghost"
          className="relative"
          title={bellLabel}
          aria-label={bellLabel}
        >
          <Bell />
          {unread > 0 ? (
            <span className="absolute right-1 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-danger px-1 text-2xs font-semibold leading-none text-primary-on">
              {unread > 9 ? "9+" : unread}
            </span>
          ) : null}
        </IconButton>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[min(20rem,calc(100vw-2rem))] p-0"
        data-slot="notification-panel"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
          <span className="text-2sm font-medium text-title">通知</span>
          <span className="flex items-center gap-2">
            <span className="text-2xs text-faint">{unreadSummary.header}</span>
            {unread > 0 ? (
              <Button
                variant="link"
                size="sm"
                onClick={() => markAllNotificationsRead(unreadSummary.unreadIds)}
                className="h-auto px-0 text-2xs"
              >
                全部已读
              </Button>
            ) : null}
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
              <Button
                key={entry.value}
                variant="ghost"
                size="sm"
                aria-pressed={filter === entry.value}
                onClick={() => setFilter(entry.value)}
                className={cn(
                  "h-auto px-2 py-1 text-2xs",
                  filter === entry.value
                    ? "bg-primary-soft text-primary hover:bg-primary-soft hover:text-primary active:bg-primary-soft"
                    : "text-muted-foreground hover:bg-surface-2 hover:text-title",
                )}
              >
                {entry.label}
              </Button>
            ))}
          </div>
        ) : null}

        {listStale ? (
          <div
            role="status"
            data-slot="notification-stale"
            className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-warning bg-warning-soft px-3 py-2 text-2xs text-warning-text"
          >
            <span>刷新失败，以下为上次读取结果，可能已过期。</span>
            <Button
              variant="secondary"
              size="sm"
              loading={notifications.isFetching}
              loadingLabel="重试中…"
              onClick={() => void notifications.refetch()}
              className="h-auto px-2 py-1 text-2xs"
            >
              重试
            </Button>
          </div>
        ) : null}

        {notifications.isPending && notifications.data === undefined ? (
          <p className="px-3 py-10 text-center text-2sm text-faint">正在加载通知…</p>
        ) : notifications.isError && notifications.data === undefined ? (
          <div className="space-y-2 px-3 py-8 text-center">
            <p className="text-2sm text-title">通知加载失败</p>
            <p className="text-2xs text-faint">请检查网络或稍后重试；你的已读记录不会丢失。</p>
            <Button
              variant="secondary"
              size="sm"
              loading={notifications.isFetching}
              loadingLabel="重试中…"
              onClick={() => void notifications.refetch()}
            >
              重试
            </Button>
          </div>
        ) : shown.length === 0 ? (
          <div className="space-y-2 px-3 py-8 text-center">
            <p className="text-2sm font-medium text-title">
              {all.length === 0 ? "没有要处理的事" : "这个分类下没有要处理的事"}
            </p>
            <p className="text-2xs text-faint">
              {all.length === 0
                ? "配置下发失败、余额不足、网关离线这类需要你处理的事才会出现在这里；操作成功只弹提示。"
                : "切回「全部」看看其他分类，或者刷新一次。"}
            </p>
            <Button
              variant="secondary"
              size="sm"
              loading={notifications.isFetching}
              loadingLabel={all.length === 0 ? "刷新中…" : undefined}
              onClick={() => (all.length === 0 ? void notifications.refetch() : setFilter("all"))}
            >
              {all.length === 0 ? "刷新" : "看全部"}
            </Button>
          </div>
        ) : (
          // p-1.5：行按钮整行贴边，给焦点描边（2px + 2px 偏移）留出四边余量（规范 15.2、6.2）。
          <ul className="max-h-96 overflow-y-auto p-1.5">
            {shown.map((item) => (
              <NotificationRow
                key={item.id}
                item={item}
                unread={!readIds.includes(item.id)}
                onOpen={onOpenItem}
              />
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
