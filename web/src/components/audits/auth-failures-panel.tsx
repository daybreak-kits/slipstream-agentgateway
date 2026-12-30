import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";

import type { AuthFailureOut } from "@/generated/contract";
import { DataTable } from "@/components/data-table";
import { StaleDataNotice } from "@/components/admin/stale-data-notice";
import { Button } from "@/components/ui/button";
import { HoverInfo } from "@/components/ui/hover-info";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import { controlPlane } from "@/lib/control-plane";
import { ACTION_ICONS } from "@/lib/icons";
import { queryOptions } from "@/lib/query-options";
import type { TableColumn } from "@/lib/table-columns";
import { exactLastPage, hasMoreFromNextOffset, serverPaging } from "@/lib/table-server";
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

  // 页码越界（切视图、旧链接、记录变少）回落到精确末页；封顶 total 只是下界（F20），不回夹深页。
  useEffect(() => {
    if (!query.data) return;
    const lastPage = exactLastPage(query.data, pageSize);
    if (lastPage !== null && page > lastPage) listState.setPage(lastPage);
  }, [page, pageSize, query.data, listState]);

  const columns = useMemo<TableColumn<AuthFailureOut>[]>(
    () => [
      {
        key: "started_at",
        label: "时间",
        // 时间列是这行审计的锚点：冻结在数据列最左（规范 6.7），横向滚动时仍能看到。
        identifier: true,
        width: "12rem",
        cell: (row) => {
          const time = formatDateTime(row.started_at_ms, mode);
          // 窄屏这一列会被上限截断（<sm 收到手机档），全文走 hover-info 看全。
          return (
            <HoverInfo side="top" align="start" label={"发生时间 " + time} content={time}>
              <span className="font-mono text-2xs text-faint">{time}</span>
            </HoverInfo>
          );
        },
      },
      {
        key: "source",
        label: "来源",
        cell: (row) => (
          <span className="font-mono text-2xs">{row.source_addr || "-"}</span>
        ),
      },
      {
        key: "request",
        label: "请求",
        cell: (row) => (
          <span className="font-mono text-2xs">
            {row.http_method || "-"} {row.http_path || "-"}
          </span>
        ),
      },
      {
        key: "user_agent",
        label: "User-Agent",
        cell: (row) => (
          <span className="block max-w-88 truncate" title={row.user_agent_name}>
            {row.user_agent_name || "-"}
          </span>
        ),
      },
      {
        key: "error",
        label: "失败原因",
        cell: (row) => (
          <span
            className="block max-w-96 truncate text-danger-text"
            title={row.error}
          >
            {row.error || "-"}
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
      {query.isError && query.data !== undefined ? (
        <StaleDataNotice
          what="认证失败记录"
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : null}
      <DataTable
        fill
        // 票 185 回归：这张表在并表之前就是 h-10 档，保持不变（紧凑档是迁走表格的基线）。
        density="regular"
        columns={columns}
        data={query.data?.items}
        loading={query.isPending}
        error={
          query.isError && query.data === undefined && query.error instanceof Error
            ? query.error.message
            : null
        }
        onRetry={() => void query.refetch()}
        rowHeight="two-line"
        emptyText="暂无认证失败记录"
        emptyDescription="网关在连接密钥认证阶段拒绝的请求会出现在这里；没有记录说明当前时间段没有认证失败。"
        storageKey="slipstream.cols.auth-failures"
        paging={serverPaging({
          offset: listState.offset,
          pageSize,
          total: query.data?.total ?? 0,
          totalCapped: query.data?.total_capped ?? false,
          hasMore: hasMoreFromNextOffset(query.data),
          onPageChange: listState.setPage,
          onPageSizeChange: (size) => listState.setPageSize(size),
        })}
      />
    </section>
  );
}
