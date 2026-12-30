import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { AuthFailuresPanel } from "@/components/audits/auth-failures-panel";
import { StaleDataNotice } from "@/components/admin/stale-data-notice";
import { DataTable } from "@/components/data-table";
import { PageHeader } from "@/components/layout/page-header";
import { ActionButton } from "@/components/ui/action-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FilterTags, filterEmptyDescription, type FilterTag } from "@/components/ui/filter-tags";
import { FilterSelect } from "@/components/ui/filter-select";
import { FilterControl } from "@/components/ui/filter-control";
import { HoverInfo } from "@/components/ui/hover-info";
import { Input } from "@/components/ui/input";
import { SELECT_ALL_VALUE } from "@/lib/select-sentinels";
import { useFilterCounts } from "@/lib/use-filter-counts";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { TabBar } from "@/components/ui/tabs";
import { controlPlane } from "@/lib/control-plane";
import { isoMs } from "@/lib/format";
import { withTabParam } from "@/lib/page-tabs";
import { usePermissions } from "@/lib/permissions";
import { exactLastPage, hasMoreFromNextOffset, serverPaging } from "@/lib/table-server";
import { type TableColumn } from "@/lib/table-columns";
import { formatDateTime, useTimezone, type TimezoneMode } from "@/lib/time";
import { useListUrlState } from "@/lib/use-list-url-state";
import { auditFilterValues, runAuditFilterInteraction } from "@/pages/audits-filters";
import type { AuditLog } from "@/types";

/**
 * 审计（统一列表规范）：操作者 / 动作按子串筛选 + 统一表列 + 行详情抽屉（detail JSON
 * 美化懒序列化）+ 服务端分页。候选项不再抽样最新 200 条：后端没有 distinct 候选人接口，
 * 子串筛选（actor/action 参数）本身走数据库，直接输入关键词即可。
 *
 * W13 票94（规范 8.2 / 13 / 6.7）：视图页签改用统一 TabBar 并写进地址（?tab=auth），
 * 无 auth_failures:read 时只保留审计视图并清掉不该出现的 tab 参数；筛选、每页条数与
 * 页码全部写进 URL；筛选条回到上方工具条，已选条件用 FilterTags 汇总、可单删或清空。
 */

/** detail JSON 美化：只在抽屉目标变化时算一次；非 JSON 原样展示。 */
function prettyDetail(raw: string): string {
  const text = (raw ?? "").trim();
  // 票 160：没有详情（或写的是空对象）显示短横线，不把 {} 当内容给人看。
  if (text === "" || text === "{}" || text === "[]") return "-";
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return raw;
  }
}

/** 分类词表与文案：与后端 l05_service.audit.CATEGORIES 一一对应（票 129）。 */
const AUDIT_CATEGORIES: readonly { value: string; label: string }[] = [
  { value: "channel", label: "上游渠道" },
  { value: "model", label: "模型" },
  { value: "key", label: "密钥" },
  { value: "user", label: "用户" },
  { value: "availability", label: "可用性" },
  { value: "config", label: "配置下发" },
  { value: "mcp", label: "MCP 服务" },
  { value: "other", label: "其他" },
];
const CATEGORY_LABELS: Record<string, string> = Object.fromEntries(
  AUDIT_CATEGORIES.map((item) => [item.value, item.label]),
);
// FilterSelect 的「全部」也是一个选项（票 103 / 规范 6.7）：不放进选项，选中态
// 就没有文案可显示，下拉框会是空的。
const CATEGORY_FILTER_OPTIONS = [{ value: SELECT_ALL_VALUE, label: "全部分类" }, ...AUDIT_CATEGORIES];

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
      <SheetContent side="right" size="lg" className="w-full gap-0 p-0">
        <SheetHeader className="shrink-0 border-b border-border px-4 py-3 pr-14">
          <SheetTitle className="flex flex-wrap items-center gap-1.5 text-sm">
            {/* 票 160：标题读中文动作名，原始动作值留给 tooltip 与按动作筛选。 */}
            <span title={row?.action ?? ""}>{row?.action_label || row?.action || "-"}</span>
            <Badge tone="neutral">{row?.actor_name || row?.actor || "-"}</Badge>
          </SheetTitle>
          <SheetDescription className="text-2xs">
            对象 {row?.target_name || row?.target || "-"} ·{" "}
            {formatDateTime(isoMs(row?.created_at), timezone)}
          </SheetDescription>
        </SheetHeader>
        <SheetBody className="min-h-0 flex-1 px-4 py-3">
          <p className="mb-1 text-2xs text-faint">详情（JSON）</p>
          <pre className="overflow-x-auto rounded-md border border-border bg-surface-2 p-2 font-mono text-2xs leading-5 text-body">
            {pretty}
          </pre>
        </SheetBody>
      </SheetContent>
    </Sheet>
  );
}

/**
 * 列定义（票 160）：动作、对象、操作者都读后端给的显示名，原始值挂在 title 上。
 * 抽成导出函数是为了在 vitest 里直接断言单元格渲染结果（不需要起整页与网络）。
 * 「详情摘要」列已撤：原始 JSON 只在详情抽屉里看，列表不铺一屏截断的 JSON。
 */
export function auditColumns({
  timezone,
  openDetail,
}: {
  timezone: TimezoneMode;
  openDetail: (row: AuditLog) => void;
}): TableColumn<AuditLog>[] {
  return [
    {
      key: "created_at",
      label: "时间",
      // 时间列是审计行的锚点：冻结在数据列最左（规范 6.7），横向滚动时仍能看到。
      className: "tnum",
      identifier: true,
      width: "12rem",
      sortable: true,
      sortValue: (row) => row.created_at,
      cell: (row) => {
        const time = formatDateTime(isoMs(row.created_at), timezone);
        // 窄屏这一列会被上限截断（<sm 收到手机档），全文走 hover-info 看全。
        return (
          <HoverInfo side="top" align="start" label={"发生时间 " + time} content={time}>
            <span>{time}</span>
          </HoverInfo>
        );
      },
    },
    {
      key: "actor",
      label: "操作者",
      sortable: true,
      sortValue: (row) => row.actor,
      cell: (row) => {
        const actor = row.actor || "";
        return <span title={actor}>{row.actor_name || actor || "-"}</span>;
      },
    },
    {
      key: "category",
      label: "分类",
      sortable: true,
      sortValue: (row) => row.category,
      cell: (row) => (
        <Badge tone="neutral">{CATEGORY_LABELS[row.category] ?? row.category}</Badge>
      ),
    },
    {
      key: "action",
      label: "动作",
      sortable: true,
      sortValue: (row) => row.action,
      cell: (row) => {
        const action = row.action || "";
        return (
          <span className="text-2xs text-title" title={action}>
            {row.action_label || action}
          </span>
        );
      },
    },
    {
      key: "target",
      label: "对象",
      sortable: true,
      sortValue: (row) => row.target,
      cell: (row) => {
        const target = row.target || "";
        return (
          <span className="text-2xs text-body" title={target}>
            {row.target_name || target || "-"}
          </span>
        );
      },
    },
    {
      key: "actions",
      label: "操作",
      sticky: "right",
      cell: (row) => (
        // 票 163：行内动作走 ui/action-button 的既有收纳规则（sm 档在 lg 以下只留图标），
        // 不再自拼「图标 + 文字」的普通按钮。
        <ActionButton action="view" onClick={() => openDetail(row)}>
          详情
        </ActionButton>
      ),
    },
  ];
}

export function AuditLogsPage() {
  const { mode: timezone } = useTimezone();
  const { can, isPending: permissionsPending } = usePermissions();
  const canAuthFailures = can("auth_failures:read");
  const [searchParams, setSearchParams] = useSearchParams();
  // 视图页签写进地址（?tab=auth，默认 audit 不写）：刷新与分享都停在同一个视图。
  const requestedView = searchParams.get("tab") === "auth" ? "auth" : "audit";
  const view = requestedView === "auth" && canAuthFailures ? "auth" : "audit";
  const [detailRow, setDetailRow] = useState<AuditLog | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // 无权限深链（?tab=auth 但没有 auth_failures:read）：等权限确定后把参数清掉，
  // 回落到审计视图；不删参数会让地址栏与画面长期不一致。
  useEffect(() => {
    if (permissionsPending) return;
    if (requestedView !== "auth" || canAuthFailures) return;
    setSearchParams((current) => withTabParam(current, "audit", "audit"), { replace: true });
  }, [canAuthFailures, permissionsPending, requestedView, setSearchParams]);

  const setView = (next: "audit" | "auth") => {
    setSearchParams((current) => withTabParam(current, next, "audit"), { replace: true });
  };

  // 筛选/每页条数/页码全部写进 URL（规范 13）。操作者与动作保留票 53 的交互：
  // 输入时只改草稿，回车、点「筛选」或离开输入框才应用，避免每敲一个字就发一次请求。
  const listState = useListUrlState({
    filterDefaults: { actor: "", action: "", category: "" },
    pageSizeOptions: PAGE_SIZE_OPTIONS,
  });
  const { filters, page, pageSize } = listState;
  // 分类命中数（票 103 / 规范 6.7）：只选这一分类、其余筛选不变时会有几行；
  // 计数与列表分开请求，拿不到时选项不显示数字，不拿 0 冒充。
  const categoryCounts = useFilterCounts({
    queryKey: ["audit-logs", "filter-counts", filters.actor, filters.action],
    load: () => controlPlane.audits.filterCounts({ actor: filters.actor, action: filters.action }),
    enabled: view === "audit",
  });
  const [actorDraft, setActorDraft] = useState(filters.actor);
  const [actionDraft, setActionDraft] = useState(filters.action);
  useEffect(() => {
    setActorDraft(filters.actor);
  }, [filters.actor]);
  useEffect(() => {
    setActionDraft(filters.action);
  }, [filters.action]);

  const applyFilters = () => {
    // 应用时整组写（空值会从地址里删掉），等价于票 53 的 setActor/setAction + 回第一页。
    listState.setFilters(auditFilterValues({ actor: actorDraft, action: actionDraft }));
  };
  const activeTags: FilterTag[] = [];
  if (filters.category !== "") {
    activeTags.push({
      key: "category",
      label: "分类：" + (CATEGORY_LABELS[filters.category] ?? filters.category),
      onRemove: () => listState.setFilter("category", ""),
    });
  }
  if (filters.actor !== "") {
    activeTags.push({
      key: "actor",
      label: "操作者：" + filters.actor,
      onRemove: () => listState.setFilter("actor", ""),
    });
  }
  if (filters.action !== "") {
    activeTags.push({
      key: "action",
      label: "动作：" + filters.action,
      onRemove: () => listState.setFilter("action", ""),
    });
  }

  const { data, isPending, isError, error, refetch, isFetching } = useQuery({
    enabled: view === "audit" || !canAuthFailures,
    placeholderData: keepPreviousData,
    queryKey: ["audit-logs", page, pageSize, filters.actor, filters.action, filters.category],
    queryFn: () =>
      controlPlane.audits.list({
        pageSize,
        offset: listState.offset,
        ...(filters.actor !== "" ? { actor: filters.actor } : {}),
        ...(filters.action !== "" ? { action: filters.action } : {}),
        ...(filters.category !== "" ? { category: filters.category } : {}),
      }),
  });

  // 页码越界（删记录、筛选收窄、旧链接）回落到精确末页；封顶 total 只是下界（F20），不回夹深页。
  // 认证失败视图有自己的列表状态：此时不能拿审计数据去改共用的 page 参数。
  useEffect(() => {
    if (view !== "audit" || !data) return;
    const lastPage = exactLastPage(data, pageSize);
    if (lastPage !== null && page > lastPage) listState.setPage(lastPage);
  }, [data, page, pageSize, listState]);

  const openDetail = (row: AuditLog) => {
    setDetailRow(row);
    setDrawerOpen(true);
  };

  const columns = auditColumns({ timezone, openDetail });

  return (
    // 票 81 一屏布局：页头、视图页签与筛选行固定在上方；两个视图各占一个填满的面板，
    // 面板里的表格（DataTable fill）内部滚动、分页贴底，页面整体不滚。
    <div className="flex h-full min-h-0 flex-col gap-4">
      <PageHeader
        className="shrink-0"
        title="审计日志"
      />
      {canAuthFailures ? (
        <TabBar
          className="shrink-0"
          ariaLabel="审计视图"
          items={[
            { key: "audit", label: "审计日志" },
            { key: "auth", label: "认证失败" },
          ]}
          value={view}
          onValueChange={(next) => setView(next === "auth" ? "auth" : "audit")}
        />
      ) : null}
      {view === "auth" ? (
        <AuthFailuresPanel />
      ) : (
        <>
          {isError && data !== undefined ? (
            <StaleDataNotice
              what="审计记录"
              onRetry={() => void refetch()}
              retrying={isFetching}
            />
          ) : null}
          <DataTable
            fill
            filterCount={activeTags.length}
            // 票 185 回归：这张表在并表之前就是 h-10 档，保持不变（紧凑档是迁走表格的基线）。
            density="regular"
            columns={columns}
            data={data?.items}
            loading={isPending}
            error={isError && data === undefined ? (error as Error).message : null}
            onRetry={() => void refetch()}
            emptyText="没有审计记录"
            emptyDescription="管理员改配置、用户和密钥时会在这里留档；读取类操作不记录。"
            noMatch={{
              title: "没有匹配的审计记录",
              description: filterEmptyDescription(activeTags, "换个关键词，或清除筛选条件重试。"),
            }}
            onClearFilters={() => listState.clearFilters()}
            filterTags={
              <FilterTags tags={activeTags} onClearAll={() => listState.clearFilters()} />
            }
            storageKey="slipstream.cols.audits"
            paging={serverPaging({
              toolbar: (
                <>
                  <FilterControl width="md">
                    <Input
                      aria-label="按操作者筛选"
                      placeholder="操作者（子串）"
                      value={actorDraft}
                      onChange={(event) => setActorDraft(event.target.value)}
                      onKeyDown={(event) =>
                        runAuditFilterInteraction(
                          "keydown",
                          event.key,
                          applyFilters,
                          event.nativeEvent.isComposing || event.keyCode === 229,
                        )
                      }
                      onBlur={() => runAuditFilterInteraction("blur", "", applyFilters)}
                    />
                  </FilterControl>
                  <FilterControl width="lg">
                    <Input
                      aria-label="按动作筛选"
                      placeholder="动作（子串）"
                      value={actionDraft}
                      onChange={(event) => setActionDraft(event.target.value)}
                      onKeyDown={(event) =>
                        runAuditFilterInteraction(
                          "keydown",
                          event.key,
                          applyFilters,
                          event.nativeEvent.isComposing || event.keyCode === 229,
                        )
                      }
                      onBlur={() => runAuditFilterInteraction("blur", "", applyFilters)}
                    />
                  </FilterControl>
                  <span className="text-2xs text-faint" data-slot="audits-filter-hint">
                    操作者 / 动作按子串匹配，回车或失焦应用
                  </span>
                  <FilterSelect
                    value={filters.category === "" ? SELECT_ALL_VALUE : filters.category}
                    onValueChange={(value) =>
                      listState.setFilter("category", value === SELECT_ALL_VALUE ? "" : value)
                    }
                    options={CATEGORY_FILTER_OPTIONS}
                    counts={categoryCounts}
                    countGroup="category"
                    allValue={SELECT_ALL_VALUE}
                    label="按分类筛选"
                    width="sm"
                  />
                  <Button variant="secondary" size="md" onClick={applyFilters}>
                    筛选
                  </Button>
                </>
              ),
              offset: listState.offset,
              pageSize,
              total: data?.total ?? 0,
              totalCapped: data?.total_capped ?? false,
              hasMore: hasMoreFromNextOffset(data),
              onPageChange: listState.setPage,
              onPageSizeChange: (size) => listState.setPageSize(size),
              hasActiveFilters: activeTags.length > 0,
            })}
          />
        </>
      )}

      <AuditDetailDrawer row={detailRow} open={drawerOpen} onOpenChange={setDrawerOpen} />
    </div>
  );
}
