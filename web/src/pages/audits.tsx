import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useEffect, useMemo, useState } from "react";

import { AuthFailuresPanel } from "@/components/audits/auth-failures-panel";
import { DataTable } from "@/components/data-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { controlPlane } from "@/lib/control-plane";
import { usePermissions } from "@/lib/permissions";
import { auditFilterValues, runAuditFilterInteraction } from "@/pages/audits-filters";
import { isoMs } from "@/lib/format";
import { formatDateTime, useTimezone } from "@/lib/time";
import { cn } from "@/lib/utils";
import { ACTION_ICONS } from "@/lib/icons";
import type { AuditLog } from "@/types";
import { PageHeader } from "@/components/layout/page-header";

/**
 * 审计（统一列表规范）：操作者 / 动作按子串筛选 + 统一表列 + 行详情抽屉（detail JSON
 * 美化懒序列化）+ 服务端分页。候选项不再抽样最新 200 条：后端没有 distinct 候选人接口，
 * 子串筛选（actor/action 参数）本身走数据库，直接输入关键词即可。
 */

/** detail JSON 美化：只在抽屉目标变化时算一次；非 JSON 原样展示。 */
function prettyDetail(raw: string): string {
  if (!raw || raw.trim().length === 0) return "（无详情）";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function AuditDetailDrawer({
  row,
  open,
  onOpenChange,
}: {
  row: AuditLog | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { mode: timezone } = useTimezone();
  const pretty = useMemo(() => prettyDetail(row?.detail ?? ""), [row?.detail]);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" size="lg" className="flex w-full flex-col gap-0 overflow-hidden">
        <SheetHeader className="border-b border-border px-4 py-3">
          <SheetTitle className="flex flex-wrap items-center gap-1.5 text-sm">
            <span className="font-mono">{row?.action ?? "-"}</span>
            <Badge tone="neutral">{row?.actor ?? "-"}</Badge>
          </SheetTitle>
          <SheetDescription className="text-2xs">
            对象 {row?.target || "-"} · {formatDateTime(isoMs(row?.created_at), timezone)}
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          <p className="mb-1 text-2xs text-faint">详情（JSON）</p>
          <pre className="overflow-x-auto rounded-md border border-border bg-surface-2 p-2 font-mono text-2xs leading-5 text-body">
            {pretty}
          </pre>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function AuditLogsPage() {
  const { mode: timezone } = useTimezone();
  const { can } = usePermissions();
  const canAuthFailures = can("auth_failures:read");
  const [view, setView] = useState<"audit" | "auth">("audit");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [actor, setActor] = useState("");
  const [action, setAction] = useState("");
  const [actorDraft, setActorDraft] = useState("");
  const [actionDraft, setActionDraft] = useState("");
  const [detailRow, setDetailRow] = useState<AuditLog | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const filtered = actor !== "" || action !== "";
  const applyFilters = () => {
    const next = auditFilterValues({ actor: actorDraft, action: actionDraft });
    setActor(next.actor);
    setAction(next.action);
    setPage(0);
  };

  const { data, isPending, isError, error, refetch } = useQuery({
    enabled: view === "audit" || !canAuthFailures,
    placeholderData: keepPreviousData,
    queryKey: ["audit-logs", page, pageSize, actor, action],
    queryFn: () =>
      controlPlane.audits.list({
        pageSize,
        offset: page * pageSize,
        ...(actor !== "" ? { actor } : {}),
        ...(action !== "" ? { action } : {}),
      }),
  });

  useEffect(() => {
    if (!data) return;
    const maxPage = Math.max(0, Math.ceil(data.total / pageSize) - 1);
    if (page > maxPage) setPage(maxPage);
  }, [data, page, pageSize]);

  const openDetail = (row: AuditLog) => {
    setDetailRow(row);
    setDrawerOpen(true);
  };

  const columns: ColumnDef<AuditLog, unknown>[] = [
    {
      accessorKey: "created_at",
      header: "时间",
      // 时间列保持左对齐，数字部分用等宽字体（W10 票67）。
      meta: { className: "tnum" },
      cell: (c) => <span>{formatDateTime(isoMs(c.row.original.created_at), timezone)}</span>,
    },
    { accessorKey: "actor", header: "操作者" },
    {
      accessorKey: "action",
      header: "动作",
      cell: (c) => <span className="font-mono text-2xs text-title">{c.row.original.action}</span>,
    },
    {
      accessorKey: "target",
      header: "对象",
      cell: (c) => (
        <span className="font-mono text-2xs text-body">{c.row.original.target || "-"}</span>
      ),
    },
    {
      accessorKey: "detail",
      header: "详情摘要",
      cell: (c) => (
        <span className="block max-w-64 truncate text-2xs text-faint">
          {c.row.original.detail || "-"}
        </span>
      ),
    },
    {
      id: "actions",
      header: "操作",
      enableSorting: false,
      meta: { sticky: "right" },
      cell: (c) => (
        <Button variant="ghost" size="sm" onClick={() => openDetail(c.row.original)}>
          <ACTION_ICONS.view className="h-3.5 w-3.5" /> 详情
        </Button>
      ),
    },
  ];

  const tabs = (
    <div role="tablist" aria-label="审计视图" className="flex shrink-0 gap-1 border-b border-border">
      <Button
        type="button"
        role="tab"
        aria-selected={view === "audit"}
        variant="ghost"
        size="sm"
        className={cn(
          "rounded-none border-b-2 px-3",
          view === "audit"
            ? "border-primary text-title"
            : "border-transparent text-faint hover:text-title",
        )}
        onClick={() => setView("audit")}
      >
        审计日志
      </Button>
      {canAuthFailures ? (
        <Button
          type="button"
          role="tab"
          aria-selected={view === "auth"}
          variant="ghost"
          size="sm"
          className={cn(
            "rounded-none border-b-2 px-3",
            view === "auth"
              ? "border-primary text-title"
              : "border-transparent text-faint hover:text-title",
          )}
          onClick={() => setView("auth")}
        >
          认证失败
        </Button>
      ) : null}
    </div>
  );

  const clearFilters = () => {
    setActor("");
    setAction("");
    setActorDraft("");
    setActionDraft("");
    setPage(0);
  };

  return (
    // 票 81 一屏布局：页头、视图页签与筛选行固定在上方；两个视图各占一个填满的面板，
    // 面板里的表格（DataTable fill）内部滚动、分页贴底，页面整体不滚。
    <div className="flex h-full min-h-0 flex-col gap-4">
      <PageHeader
        className="shrink-0"
        title="审计日志"
        description={
          view === "auth" && canAuthFailures
            ? "记录用户平台的写操作与治理动作；客户端认证失败单列审计，不计费、不算使用日志。"
            : "记录用户平台的写操作与治理动作；按操作者、动作筛选后查看详情。"
        }
      />
      {tabs}
      {view === "auth" && canAuthFailures ? (
        <AuthFailuresPanel />
      ) : (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Input
              className="w-44"
              aria-label="按操作者筛选"
              placeholder="操作者（子串）"
              value={actorDraft}
              onChange={(event) => setActorDraft(event.target.value)}
              onKeyDown={(event) => runAuditFilterInteraction("keydown", event.key, applyFilters)}
              onBlur={() => runAuditFilterInteraction("blur", "", applyFilters)}
            />
            <Input
              className="w-56"
              aria-label="按动作筛选"
              placeholder="动作（子串）"
              value={actionDraft}
              onChange={(event) => setActionDraft(event.target.value)}
              onKeyDown={(event) => runAuditFilterInteraction("keydown", event.key, applyFilters)}
              onBlur={() => runAuditFilterInteraction("blur", "", applyFilters)}
            />
            <Button variant="secondary" size="md" onClick={applyFilters}>
              筛选
            </Button>
            {filtered && (
              <Button variant="ghost" size="md" onClick={clearFilters}>
                清除筛选
              </Button>
            )}
            <span className="ml-auto text-2xs text-faint">操作者 / 动作按子串匹配，回车或失焦应用</span>
          </div>

          <DataTable
            fill
            columns={columns}
            data={data?.items}
            loading={isPending}
            error={isError ? (error as Error).message : null}
            onRetry={() => void refetch()}
            emptyText={filtered ? "没有匹配的审计记录" : "没有审计记录"}
            emptyDescription={
              filtered
                ? "换个操作者或动作关键词，或者清除筛选看全部记录。"
                : "管理员改配置、用户和密钥时会在这里留档；读取类操作不记录。"
            }
            emptyAction={
              filtered ? (
                <Button variant="secondary" size="sm" onClick={clearFilters}>
                  清除筛选
                </Button>
              ) : undefined
            }
            storageKey="slipstream.cols.audits"
            paging={{
              mode: "server",
              offset: page * pageSize,
              pageSize,
              total: data?.total ?? 0,
              onOffsetChange: (offset) => setPage(Math.floor(offset / pageSize)),
              onPageSizeChange: (size) => {
                setPage(0);
                setPageSize(size);
              },
            }}
          />
        </>
      )}

      <AuditDetailDrawer row={detailRow} open={drawerOpen} onOpenChange={setDrawerOpen} />
    </div>
  );
}
