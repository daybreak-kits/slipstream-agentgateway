import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useEffect, useMemo } from "react";

import type { AuthFailureOut } from "@/generated/contract";
import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { HoverInfo } from "@/components/ui/hover-info";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import { controlPlane } from "@/lib/control-plane";
import { ACTION_ICONS } from "@/lib/icons";
import { queryOptions } from "@/lib/query-options";
import { formatDateTime, useTimezone } from "@/lib/time";
import { useListUrlState } from "@/lib/use-list-url-state";

/** AG 客户端认证失败：独立审计流，不参与 usage 计费/模型归因。 */
export function AuthFailuresPanel() {
  const { mode } = useTimezone();
  // 页码、每页条数写进 URL（票 94 / 规范 13）：与审计视图共用 page/pageSize 参数，
  // 切视图时各自把越界页码夹回自己的最后一页。
  const listState = useListUrlState({
    filterDefaults: {},
    pageSizeOptions: PAGE_SIZE_OPTIONS,
  });
  const { page, pageSize } = listState;
  const query = useQuery({
    ...queryOptions.live(),
    queryKey: ["auth-failures", page, pageSize],
    queryFn: () =>
      controlPlane.logs.authFailures({
        pageSize,
        offset: listState.offset,
      }),
  });

  // 页码越界（切视图、旧链接、记录变少）回落到最后一页，而不是停在空页。
  useEffect(() => {
    if (!query.data) return;
    const maxPage = Math.max(1, Math.ceil(query.data.total / pageSize));
    if (page > maxPage) listState.setPage(maxPage);
  }, [page, pageSize, query.data, listState]);

  const columns = useMemo<ColumnDef<AuthFailureOut, unknown>[]>(
    () => [
      {
        id: "started_at",
        header: "时间",
        // 时间列是这行审计的锚点：冻结在数据列最左（规范 6.7），横向滚动时仍能看到。
        meta: { identifier: true, width: "12rem" },
        cell: ({ row }) => {
          const time = formatDateTime(row.original.started_at_ms, mode);
          // 窄屏这一列会被上限截断（<sm 收到手机档），全文走 hover-info 看全。
          return (
            <HoverInfo side="top" align="start" label={"发生时间 " + time} content={time}>
              <span className="font-mono text-2xs text-faint">{time}</span>
            </HoverInfo>
          );
        },
      },
      {
        id: "source",
        header: "来源",
        cell: ({ row }) => (
          <span className="font-mono text-2xs">{row.original.source_addr || "-"}</span>
        ),
      },
      {
        id: "request",
        header: "请求",
        cell: ({ row }) => (
          <span className="font-mono text-2xs">
            {row.original.http_method || "-"} {row.original.http_path || "-"}
          </span>
        ),
      },
      {
        id: "user_agent",
        header: "User-Agent",
        cell: ({ row }) => (
          <span className="block max-w-88 truncate" title={row.original.user_agent_name}>
            {row.original.user_agent_name || "-"}
          </span>
        ),
      },
      {
        id: "error",
        header: "失败原因",
        cell: ({ row }) => (
          <span
            className="block max-w-96 truncate text-danger-text"
            title={row.original.error}
          >
            {row.original.error || "-"}
          </span>
        ),
      },
    ],
    [mode],
  );

  return (
    // 票 81 一屏布局：面板自己填满审计页剩余高度，表格内部滚动、分页贴底。
    <section className="flex min-h-0 flex-1 flex-col gap-3" aria-label="认证失败审计">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <p className="text-2sm text-faint">
          基座网关在连接密钥认证阶段拒绝的请求；没有进入模型路由，因此不计费、不算使用日志。
        </p>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          loading={query.isFetching}
          loadingLabel="刷新中…"
          onClick={() => void query.refetch()}
        >
          <ACTION_ICONS.refresh className="h-3.5 w-3.5" /> 刷新
        </Button>
      </div>
      <DataTable
        fill
        // 票 185 回归：这张表在并表之前就是 h-10 档，保持不变（紧凑档是迁走表格的基线）。
        density="regular"
        columns={columns}
        data={query.data?.items}
        loading={query.isPending}
        error={query.error instanceof Error ? query.error.message : null}
        onRetry={() => void query.refetch()}
        rowHeight="two-line"
        emptyText="暂无认证失败记录"
        emptyDescription="网关在连接密钥认证阶段拒绝的请求会出现在这里；没有记录说明当前时间段没有认证失败。"
        storageKey="slipstream.cols.auth-failures"
        columnLabels={{
          started_at: "时间",
          source: "来源",
          request: "请求",
          user_agent: "User-Agent",
          error: "失败原因",
        }}
        paging={{
          mode: "server",
          offset: listState.offset,
          pageSize,
          total: query.data?.total ?? 0,
          totalCapped: query.data?.total_capped ?? false,
          onOffsetChange: (nextOffset) => listState.setPage(Math.floor(nextOffset / pageSize) + 1),
          onPageSizeChange: (size) => listState.setPageSize(size),
        }}
      />
    </section>
  );
}
