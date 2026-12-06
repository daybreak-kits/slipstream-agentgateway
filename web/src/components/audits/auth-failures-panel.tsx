import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";

import type { AuthFailureOut } from "@/generated/contract";
import { DataTable } from "@/components/data-table";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { controlPlane } from "@/lib/control-plane";
import { queryOptions } from "@/lib/query-options";
import { formatDateTime, useTimezone } from "@/lib/time";

/** AG 客户端认证失败：独立审计流，不参与 usage 计费/模型归因。 */
export function AuthFailuresPanel() {
  const { mode } = useTimezone();
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const query = useQuery({
    ...queryOptions.live(),
    queryKey: ["auth-failures", page, pageSize],
    queryFn: () =>
      controlPlane.logs.authFailures({
        pageSize,
        offset: page * pageSize,
      }),
  });

  const columns = useMemo<ColumnDef<AuthFailureOut, unknown>[]>(
    () => [
      {
        id: "started_at",
        header: "时间",
        cell: ({ row }) => (
          <span className="font-mono text-2xs text-faint">
            {formatDateTime(row.original.started_at_ms, mode)}
          </span>
        ),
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
          <span className="block max-w-[22rem] truncate" title={row.original.user_agent_name}>
            {row.original.user_agent_name || "-"}
          </span>
        ),
      },
      {
        id: "error",
        header: "失败原因",
        cell: ({ row }) => (
          <span
            className="block max-w-[24rem] truncate text-danger-text"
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
          onClick={() => void query.refetch()}
          disabled={query.isFetching}
        >
          {query.isFetching ? <Spinner size="sm" /> : <RefreshCw className="h-3.5 w-3.5" />}
          {query.isFetching ? "刷新中…" : "刷新"}
        </Button>
      </div>
      <DataTable
        fill
        columns={columns}
        data={query.data?.items}
        error={query.error instanceof Error ? query.error.message : null}
        rowHeight="two-line"
        emptyText="暂无认证失败记录"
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
          offset: page * pageSize,
          pageSize,
          total: query.data?.total ?? 0,
          totalCapped: query.data?.total_capped ?? false,
          onOffsetChange: (offset) => setPage(Math.floor(offset / pageSize)),
          onPageSizeChange: (size) => {
            setPage(0);
            setPageSize(size);
          },
        }}
      />
    </section>
  );
}
