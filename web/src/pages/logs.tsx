import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { FileText, ListFilter, RefreshCw, Search, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { AllSamplesLatencyOut, LatencyReportOut } from "@/generated/contract";

import { DataTable } from "@/components/data-table";
import {
  cacheHitFraction,
  cacheRatioText,
  marginFraction,
  statusLabel,
  statusTone,
} from "@/components/logs/format";
import {
  LATENCY_TONE_BAR_CLASS,
  LATENCY_TONE_TEXT_CLASS,
  latencyTone,
} from "@/components/logs/latency-tone";
import { AuthFailuresPanel } from "@/components/logs/auth-failures-panel";
import { LogDetailDrawer } from "@/components/logs/log-detail-drawer";
import { LogsPullNote, type PullFeedback } from "@/components/logs/pull-status";
import { SortIndicator } from "@/components/ui/sort-indicator";
import { AsyncCombobox, type AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
import { RequestAttemptChainPopover } from "@/components/logs/request-attempt-chain";
import {
  buildLogQuery,
  createDefaultLogFilters,
  cycleLogSort,
  DEFAULT_LOG_SORT,
  filterDraftEqual,
  hasActiveLogFilters,
  logWindowBounds,
  type LogFilterDraft,
  type LogSort,
  type LogSortField,
  type LogStatusFilter,
} from "@/components/logs/query";
import { QuerySyntaxHelp } from "@/components/logs/query-syntax-help";
import { queryOptions } from "@/lib/query-options";
import { logModelMismatch, MODEL_MISMATCH_HINT } from "@/components/logs/mismatch";
import type { LogRow } from "@/components/logs/types";
import {
  TimeRangePicker,
  timeWindowEquals,
  timeWindowUsable,
} from "@/components/time-range-picker";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HoverInfo } from "@/components/ui/hover-info";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { controlPlane } from "@/lib/control-plane";
import { SYSTEM_STATUS_QUERY_KEY, useSystemStatus } from "@/lib/use-runtime-status";
import { typeaheadQuery } from "@/lib/async-options";
import { createLatestAbort } from "@/lib/latest-abort";
import { fmtInt, fmtMoney, fmtPct, fmtSeconds } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import { usePermissions } from "@/lib/permissions";
import { SELECT_ALL_VALUE } from "@/lib/select-sentinels";
import { formatDateTime, useTimezone, type TimezoneMode } from "@/lib/time";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/layout/page-header";

/** 日志筛选候选一律按关键词走服务端（票 53；每页 25 条，可翻下一页）。 */
async function loadPublicModels({ query, offset, signal }: AsyncComboboxLoadArgs) {
  return controlPlane.models.listPublicModels(typeaheadQuery(query, offset), { signal });
}
async function loadUpstreams({ query, offset, signal }: AsyncComboboxLoadArgs) {
  return controlPlane.upstreams.list(typeaheadQuery(query, offset), { signal });
}
async function loadUsers({ query, offset, signal }: AsyncComboboxLoadArgs) {
  return controlPlane.users.list(typeaheadQuery(query, offset), { signal });
}

interface AppliedLogFilters {
  draft: LogFilterDraft;
  query: string;
  hasError: boolean | undefined;
  from_ms?: number;
  to_ms?: number;
}

const STATUS_OPTIONS: Array<{ value: LogStatusFilter; label: string }> = [
  { value: SELECT_ALL_VALUE, label: "全部" },
  { value: "error", label: "全部错误" },
  { value: "ok", label: "全部成功" },
  { value: "2xx", label: "2XX 成功" },
  { value: "4xx", label: "4XX 客户端错误" },
  { value: "5xx", label: "5XX 服务端错误" },
];

/** DataTable 列设置菜单的展示名（表头是函数/自定义节点时需要显式给出）。 */
const LOG_COLUMN_LABELS: Record<string, string> = {
  datetime: "日期时间",
  model: "模型",
  user: "用户",
  key: "密钥",
  tokens: "词元",
  money: "费用",
  duration: "耗时",
};
function makeApplied(draft: LogFilterDraft): AppliedLogFilters {
  const built = buildLogQuery(draft);
  const bounds = logWindowBounds(draft.window);
  return {
    draft: { ...draft },
    query: built.query,
    hasError: built.hasError,
    from_ms: bounds.start,
    to_ms: bounds.end,
  };
}

export function LogsPage() {
  const { mode } = useTimezone();
  const [draft, setDraft] = useState<LogFilterDraft>(createDefaultLogFilters);
  const [applied, setApplied] = useState<AppliedLogFilters>(() =>
    makeApplied(createDefaultLogFilters()),
  );
  const [sort, setSort] = useState<LogSort>(DEFAULT_LOG_SORT);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<number>(50);
  const [selected, setSelected] = useState<LogRow | null>(null);
  const [view, setView] = useState<"usage" | "auth">("usage");
  const [pullFeedback, setPullFeedback] = useState<PullFeedback | null>(null);
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const canPull = can("logs:pull");
  const canAuthFailures = can("auth_failures:read");
  const systemStatus = useSystemStatus("slow");

  /** 选中过的候选名：AsyncCombobox 只回传值，已选标签靠这里回显。 */
  const [modelLabels, setModelLabels] = useState<Record<string, string>>({});
  const [upstreamLabels, setUpstreamLabels] = useState<Record<string, string>>({});
  const [userLabels, setUserLabels] = useState<Record<string, string>>({});
  /** 新请求发出时取消上一次还没回来的日志请求（票 53）。 */
  const logAbort = useRef(createLatestAbort());
  useEffect(() => () => logAbort.current.abort(), []);
  const logsQuery = useQuery({
    // 日志是“每次进页面都要最新”的数据：从模型试验/看板切回来时不能命中 15s 列表缓存。
    ...queryOptions.live(),
    queryKey: [
      "logs",
      applied.query,
      applied.hasError === undefined ? "" : String(applied.hasError),
      applied.from_ms ?? 0,
      applied.to_ms ?? 0,
      sort.field,
      sort.order,
      page,
      pageSize,
    ],
    queryFn: () =>
      controlPlane.logs.list(
        {
          query: applied.query,
          pageSize,
          offset: page * pageSize,
          sort: sort.field,
          order: sort.order,
          fromMs: applied.from_ms,
          toMs: applied.to_ms,
          hasError: applied.hasError,
        },
        { signal: logAbort.current.begin() },
      ),
    placeholderData: keepPreviousData,
  });

  // 耗时语义色的分位锚（W4-F）：与 /api/v1/logs 同窗口并发拉取。窗口缺省时不传
  // from/to（后端缺省=全时段）；取 all 块——全样本、不过滤 ttft>0 配对，非流式
  // 行的真实耗时也参与锚定（DESIGN-AUDIT §11）。
  // W6 票 16：超界自定义窗不发请求（与看板同一扇门）；失败不再静默——下方有可见错误态，
  // 查询失败由票 07 语义按同因去重记录；票69 起通知中心只读后端，不展示本机记录。
  const latencyQuery = useQuery({
    ...queryOptions.live(),
    queryKey: ["logs", "latency", applied.from_ms ?? 0, applied.to_ms ?? 0],
    enabled: timeWindowUsable(applied.draft.window),
    placeholderData: keepPreviousData,
    queryFn: ({ signal }): Promise<LatencyReportOut> => {
      const window =
        applied.from_ms !== undefined && applied.to_ms !== undefined
          ? { kind: "custom" as const, fromMs: applied.from_ms, toMs: applied.to_ms }
          : undefined;
      return controlPlane.reports.latency(window, { signal });
    },
  });

  const dirty = !filterDraftEqual(draft, applied.draft);

  useEffect(() => {
    if (!logsQuery.data) return;
    const maxPage = Math.max(0, Math.ceil(logsQuery.data.total / pageSize) - 1);
    if (page > maxPage) setPage(maxPage);
  }, [logsQuery.data, page, pageSize]);

  const updateDraft = (patch: Partial<LogFilterDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    if (queryError) setQueryError(null);
  };

  const applyDraft = (next: LogFilterDraft) => {
    const built = buildLogQuery(next);
    if (built.error) {
      setQueryError(built.error);
      return;
    }
    const bounds = logWindowBounds(next.window);
    setQueryError(null);
    setApplied({
      draft: { ...next },
      query: built.query,
      hasError: built.hasError,
      from_ms: bounds.start,
      to_ms: bounds.end,
    });
    setPage(0);
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    applyDraft(draft);
  };

  const reset = () => {
    const next = createDefaultLogFilters();
    setDraft(next);
    applyDraft(next);
  };

  const pullUsage = useMutation({
    mutationFn: () => controlPlane.system.pullUsage(),
    onSuccess: (result) => {
      setPullFeedback(
        result.skipped
          ? {
              tone: "warning",
              text: "这次没有拉取：" + (result.reason || "基座网关当前不可达"),
            }
          : { tone: "success", text: "这次拉到 " + result.added + " 条" },
      );
      void logsQuery.refetch();
      void queryClient.invalidateQueries({ queryKey: SYSTEM_STATUS_QUERY_KEY });
    },
    onError: (error) => {
      setPullFeedback({ tone: "danger", text: "拉取失败：" + error.message });
    },
  });

  const refresh = () => {
    if (pullUsage.isPending) return;
    if (canPull) pullUsage.mutate();
    else void logsQuery.refetch();
  };

  const handleSort = useCallback((field: LogSortField) => {
    setSort((current) => cycleLogSort(current, field));
    setPage(0);
  }, []);

  const openDetail = useCallback((row: LogRow) => setSelected(row), []);
  const canCost = can("billing:cost");
  const canSpend = can("billing:spend");
  const latencyAll = latencyQuery.data?.all;

  const columns = useMemo(
    () =>
      buildLogColumns({
        mode,
        sort,
        onSort: handleSort,
        onOpen: openDetail,
        canCost,
        canSpend,
        latencyAll,
      }),
    [mode, sort, handleSort, openDetail, canCost, canSpend, latencyAll],
  );

  const total = logsQuery.data?.total ?? 0;
  const pullIntervalSeconds = systemStatus.data?.usage_pull.interval_seconds ?? 10;
  const showEmpty = total === 0 && !logsQuery.isError && !logsQuery.isPending;
  const noMatch = showEmpty && hasActiveLogFilters(applied.draft);

  return (
    <div className="space-y-4">
      <PageHeader
        title="使用日志"
        description="按时间窗筛选请求；首字与耗时按当前窗口分位上色（≤P50 绿 / ≤P95 黄 / >P95 红 / 缺失灰）。"
      />
      <div
        role="tablist"
        aria-label="请求日志视图"
        className="flex gap-1 border-b border-border"
      >
        <Button
          type="button"
          role="tab"
          aria-selected={view === "usage"}
          variant="ghost"
          size="sm"
          className={cn(
            "rounded-none border-b-2 px-3",
            view === "usage"
              ? "border-primary text-title"
              : "border-transparent text-faint hover:text-title",
          )}
          onClick={() => setView("usage")}
        >
          使用日志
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
      {view === "auth" && canAuthFailures ? (
        <AuthFailuresPanel />
      ) : (
        <>
      <LogsPullNote
        lastSuccessAtMs={systemStatus.data?.usage_pull.last_success_at_ms}
        intervalSeconds={systemStatus.data?.usage_pull.interval_seconds}
        loading={systemStatus.isPending}
        error={systemStatus.isError ? systemStatus.error.message : null}
        canPull={canPull}
        pending={pullUsage.isPending}
        feedback={pullFeedback}
      />
      <form onSubmit={submit} className="space-y-2 rounded-lg border border-border bg-surface p-3">
        <div className="flex flex-wrap items-end gap-2">
          <TimeRangePicker
            value={draft.window}
            onChange={(window) => updateDraft({ window })}
            highlighted={!timeWindowEquals(draft.window, applied.draft.window)}
          />
          <AsyncCombobox
            value={draft.model}
            onChange={(value) => updateDraft({ model: value })}
            onSelectItem={(model) =>
              setModelLabels((current) => ({ ...current, [model.name]: model.name }))
            }
            load={loadPublicModels}
            getValue={(model) => model.name}
            getLabel={(model) => model.name}
            placeholder="全部公开模型"
            searchPlaceholder="搜索公开模型名"
            ariaLabel="按公开模型筛选"
            selectedLabel={modelLabels[draft.model] ?? draft.model}
            highlighted={draft.model !== applied.draft.model}
            className="w-44"
          />
          <AsyncCombobox
            value={draft.upstream}
            onChange={(value) => updateDraft({ upstream: value })}
            onSelectItem={(upstream) =>
              setUpstreamLabels((current) => ({ ...current, [upstream.id]: upstream.name }))
            }
            load={loadUpstreams}
            getValue={(upstream) => upstream.id}
            getLabel={(upstream) => upstream.name}
            getDescription={(upstream) => upstream.base_url}
            placeholder="全部上游渠道"
            searchPlaceholder="搜索上游名称/标识"
            ariaLabel="按上游渠道筛选"
            selectedLabel={upstreamLabels[draft.upstream] ?? draft.upstream}
            highlighted={draft.upstream !== applied.draft.upstream}
            className="w-44"
          />
          <AsyncCombobox
            value={draft.user}
            onChange={(value) => updateDraft({ user: value })}
            onSelectItem={(user) =>
              setUserLabels((current) => ({ ...current, [user.id]: user.name }))
            }
            load={loadUsers}
            getValue={(user) => user.id}
            getLabel={(user) => user.name}
            getDescription={(user) => user.id}
            placeholder="全部用户"
            searchPlaceholder="搜索用户编号或名称"
            ariaLabel="按用户筛选"
            selectedLabel={userLabels[draft.user] ?? draft.user}
            highlighted={draft.user !== applied.draft.user}
            className="w-44"
          />
          <Select
            value={draft.status}
            onValueChange={(value) => updateDraft({ status: value as LogStatusFilter })}
          >
            <SelectTrigger
              className={cn(
                "h-9 w-44",
                draft.status !== applied.draft.status && "filter-dirty border-warning",
              )}
              aria-label="按状态筛选"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUS_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={draft.keyword}
            onChange={(event) => updateDraft({ keyword: event.target.value })}
            placeholder="关键词，或输入 user: / key: / status: / latency&gt; / cache&gt; / stream: 等语法；空格分隔多个条件"
            className={cn(
              "h-9 min-w-56 flex-1 font-mono text-2xs",
              draft.keyword !== applied.draft.keyword && "filter-dirty border-warning",
            )}
            aria-label="关键词或查询语法"
          />
          <QuerySyntaxHelp />
          <Button type="button" variant="ghost" onClick={reset}>
            <ACTION_ICONS.restore className="h-3.5 w-3.5" />
            重置
          </Button>
          {/* W7-D6：查询按钮默认白底（与普通操作按钮同级）；只有筛选有未应用变化时才变强调色，
              查询成功后 applied 与 draft 对齐，自动恢复白底。 */}
          <Button
            type="submit"
            variant={dirty ? "primary" : "outline"}
            data-slot="logs-query-button"
          >
            <Search className="h-3.5 w-3.5" />
            查询
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={refresh}
            disabled={canPull ? pullUsage.isPending : logsQuery.isFetching}
            title={
              canPull
                ? "立即向基座网关拉取一次使用日志（POST /api/v1/usage/pull）"
                : "重读当前页日志"
            }
          >
            {pullUsage.isPending ? (
              <Spinner size="sm" />
            ) : logsQuery.isFetching && !canPull ? (
              <Spinner size="sm" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            {pullUsage.isPending ? "正在拉取…" : "刷新"}
          </Button>
        </div>

        {queryError ? <p className="text-2sm text-danger-text">{queryError}</p> : null}
      </form>

      {latencyQuery.isError && (
        <div className="flex flex-wrap items-center gap-2 text-2xs text-danger-text">
          <span className="min-w-0 truncate">
            延迟分位加载失败：
            {latencyQuery.error instanceof Error ? latencyQuery.error.message : "请稍后重试"}
          </span>
          <Button variant="outline" size="dense" onClick={() => void latencyQuery.refetch()}>
            重试
          </Button>
        </div>
      )}

      {logsQuery.isError && !logsQuery.data ? (
        <div className="rounded-lg border border-border bg-surface px-6 py-12 text-center">
          <p className="text-sm text-danger-text">日志加载失败</p>
          <p className="mt-1 text-2sm text-faint">
            {logsQuery.error instanceof Error
              ? logsQuery.error.message
              : "请检查用户平台 API 是否可达"}
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => void logsQuery.refetch()}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            重试
          </Button>
        </div>
      ) : noMatch ? (
        <div className="rounded-lg border border-border bg-surface px-6 py-12">
          <Empty
            icon={ListFilter}
            title="没有匹配的日志"
            description="换个时间范围，或清除筛选查看全部记录。"
            action={
              <Button variant="outline" size="sm" onClick={reset}>
                <ACTION_ICONS.clear className="h-3.5 w-3.5" />
                清除筛选
              </Button>
            }
          />
        </div>
      ) : showEmpty ? (
        <div className="rounded-lg border border-border bg-surface px-6 py-12">
          <Empty
            icon={FileText}
            title="暂无日志"
            description={
              canPull
                ? `当前时间窗内还没有使用日志。使用日志约 ${pullIntervalSeconds} 秒回流一次：刚发出的请求可能还没到；可以点「立即拉取」马上向基座网关拉取，拉取后仍为空说明这段时间确实没有请求。`
                : `当前时间窗内还没有使用日志。使用日志约 ${pullIntervalSeconds} 秒回流一次：刚发出的请求可能还没到；当前角色没有 logs:pull 权限，可稍后再刷新。`
            }
            action={
              canPull ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pullUsage.isPending}
                  onClick={() => pullUsage.mutate()}
                >
                  {pullUsage.isPending ? (
                    <Spinner size="sm" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  {pullUsage.isPending ? "正在拉取…" : "立即拉取"}
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <DataTable
          columns={columns}
          data={logsQuery.data?.items}
          rowHeight="two-line"
          loading={logsQuery.isPending}
          emptyText="当前页没有记录"
          storageKey="slipstream.cols.logs"
          columnLabels={LOG_COLUMN_LABELS}
          paging={{
            mode: "server",
            offset: page * pageSize,
            pageSize,
            total: logsQuery.data?.total ?? 0,
            onOffsetChange: (offset) => setPage(Math.floor(offset / pageSize)),
            onPageSizeChange: (size) => {
              setPage(0);
              setPageSize(size);
            },
          }}
        />
      )}

      <LogDetailDrawer
        open={selected !== null}
        row={selected}
        timezone={mode}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      />
        </>
      )}
    </div>
  );
}

/** 表头排序按钮：升→降→取消（取消=回默认时间倒序）。
 * W6 ticket 11：三态指示复用共享 SortIndicator——未排序 ArrowUpDown 常驻（否则看不出列可排序）、
 * 升序 ArrowUpNarrowWide、降序 ArrowDownNarrowWide；图标包 aria-hidden，
 * 按钮可访问名保持「按…排序」不被图标状态标签污染（w6 验收按 exact 匹配点按）。 */
export function SortHeader({
  label,
  field,
  sort,
  onSort,
}: {
  label: string;
  field: LogSortField;
  sort: LogSort;
  onSort: (field: LogSortField) => void;
}) {
  const active = sort.field === field;
  return (
    <Button
      variant="ghost"
      size="dense"
      className="-ml-1.5 gap-1 px-1.5 text-2xs text-faint hover:text-body"
      onClick={() => onSort(field)}
      aria-label={"按" + label + "排序"}
    >
      {label}
      <span aria-hidden="true">
        <SortIndicator direction={active ? sort.order : false} />
      </span>
    </Button>
  );
}

interface LogColumnSpec {
  mode: TimezoneMode;
  sort: LogSort;
  onSort: (field: LogSortField) => void;
  onOpen: (row: LogRow) => void;
  canCost: boolean;
  canSpend: boolean;
  /** 延迟报表 all 块（W4-F）：耗时列语义色的分位锚；加载中/旧后端缺位时中性灰。 */
  latencyAll?: AllSamplesLatencyOut;
}

/**
 * 语义色条行（DESIGN-AUDIT §5）：竖色条 3px 圆角 + 标签 + 数值。
 * 色条颜色由 latencyTone 按当前窗口分位动态判定（首字用 all.ttft、耗时用 all.total）。
 */
function LatencyLine({
  label,
  value,
  p50,
  p95,
}: {
  label: string;
  value: number;
  p50: number | null | undefined;
  p95: number | null | undefined;
}) {
  const tone = latencyTone(value, p50, p95);
  return (
    <p className="flex items-center gap-1.5 text-2xs leading-4">
      <span
        aria-hidden="true"
        className={cn("h-3.5 w-[3px] shrink-0 rounded-full", LATENCY_TONE_BAR_CLASS[tone])}
      />
      <span className="text-faint">{label}</span>
      <span className={cn("tnum font-medium", LATENCY_TONE_TEXT_CLASS[tone])}>
        {fmtSeconds(value)}
      </span>
    </p>
  );
}

/** 两行式单元格（DESIGN-AUDIT §2）：主行 primary、次行 muted；数字列右对齐 tnum。 */
function buildLogColumns(spec: LogColumnSpec): ColumnDef<LogRow, unknown>[] {
  const { mode, sort, onSort, onOpen, canCost, canSpend, latencyAll } = spec;
  const columns: ColumnDef<LogRow, unknown>[] = [
    {
      id: "datetime",
      header: () => <SortHeader label="日期时间" field="started_at" sort={sort} onSort={onSort} />,
      enableSorting: false,
      // 日期时间保持左对齐，但数字列必须等宽（W10 票67 数值列口径）。
      meta: { className: "tnum" },
      cell: ({ row }) => {
        const status = row.original.http_status;
        const badge = <Badge tone={statusTone(status)}>{statusLabel(status)}</Badge>;
        return (
          <div className="min-w-0 whitespace-nowrap">
            <p className="tnum text-2sm text-body">
              {formatDateTime(row.original.started_at_ms, mode)}
            </p>
            <p>
              {status >= 400 ? (
                <button
                  type="button"
                  className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  onClick={() => onOpen(row.original)}
                  title="查看错误详情"
                  aria-label={"查看 " + statusLabel(status) + " 错误详情"}
                >
                  {badge}
                </button>
              ) : (
                badge
              )}
            </p>
          </div>
        );
      },
    },
    {
      id: "model",
      // 两行式（D4）：第一行=客户端请求的公开模型，第二行=实际响应的上游模型，中间轻分割。
      // W7-D6：独立「尝试」列删除——attempts_count > 0 时在模型旁放分叉图标，点开路由链
      // popover（懒加载，与详情抽屉同一份数据）；无尝试的行不再渲染占位。
      // requested_model 缺失时只显示实际上游模型，不再渲染输入框样式的占位文案（W7 US 33）。
      header: "模型",
      enableSorting: false,
      cell: ({ row }) => {
        const item = row.original;
        const attemptsCount = item.attempts_count ?? 0;
        const mismatch = logModelMismatch(item);
        return (
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <p
                className="min-w-0 truncate text-2sm font-medium text-title"
                title={item.requested_model || item.upstream_model || "-"}
              >
                {item.requested_model || item.upstream_model || "-"}
              </p>
              {/* W10 乙-3（w10-w3-api-contract 第 196 行）：点开显示两个名字和一句提示。
                  原生 title 只有鼠标能读，触屏与键盘读不到，改用统一 HoverInfo。 */}
              {mismatch ? (
                <HoverInfo
                  side="top"
                  align="start"
                  label="模型说明：请求与应答的模型不一致"
                  content={
                    <div className="max-w-60 space-y-1">
                      <div>{MODEL_MISMATCH_HINT}</div>
                      <div className="break-all">请求：{mismatch.requested}</div>
                      <div className="break-all">应答：{mismatch.responded}</div>
                    </div>
                  }
                >
                  <TriangleAlert
                    aria-label="模型不一致"
                    className="h-3.5 w-3.5 shrink-0 text-warning-text"
                    strokeWidth={2}
                  />
                </HoverInfo>
              ) : null}
              {item.has_attempts && attemptsCount > 1 ? (
                <RequestAttemptChainPopover
                  eventId={item.event_id}
                  attemptsCount={attemptsCount}
                  totalDurationMs={item.duration_ms}
                />
              ) : null}
            </div>
            {item.requested_model ? (
              <p
                className="truncate border-t border-border/60 text-2xs text-faint"
                title={item.upstream_model || "-"}
              >
                {item.upstream_model || "-"}
              </p>
            ) : null}
          </div>
        );
      },
    },
    {
      id: "user",
      header: "用户",
      enableSorting: false,
      cell: ({ row }) => (
        <div className="min-w-0">
          <p className="max-w-[120px] truncate text-2sm text-body" title={row.original.user_name}>
            {row.original.user_name || "-"}
          </p>
          <p
            className="max-w-[120px] truncate font-mono text-2xs text-faint"
            title={row.original.user_id}
          >
            {row.original.user_id}
          </p>
        </div>
      ),
    },
    {
      id: "key",
      header: "密钥",
      enableSorting: false,
      cell: ({ row }) => (
        <span
          className="block max-w-[140px] truncate font-mono text-2xs text-body"
          title={row.original.api_key_label || row.original.api_key_id}
        >
          {row.original.api_key_label || "-"}
        </span>
      ),
    },
    {
      id: "tokens",
      header: () => <SortHeader label="词元" field="total_tokens" sort={sort} onSort={onSort} />,
      enableSorting: false,
      meta: { numeric: true, align: "left" },
      cell: ({ row }) => {
        const item = row.original;
        const cacheTotal = item.cache_read_tokens + item.cache_write_tokens;
        const cacheFraction = cacheHitFraction(
          item.input_tokens,
          item.cache_read_tokens,
          item.cache_write_tokens,
        );
        return (
          <div className="whitespace-nowrap tnum">
            <p className="text-2sm text-body">
              入{fmtInt(item.input_tokens)} / 出{fmtInt(item.output_tokens)}
            </p>
            <p className="mt-0.5 text-2xs text-faint">
              {cacheFraction === null
                ? "无缓存"
                : "缓 " + fmtInt(cacheTotal) + " · " + cacheRatioText(cacheFraction)}
            </p>
          </div>
        );
      },
    },
  ];

  if (canCost || canSpend) {
    columns.push({
      id: "money",
      header: canSpend
        ? () => <SortHeader label="费用" field="charge_micro" sort={sort} onSort={onSort} />
        : "费用",
      enableSorting: false,
      meta: { numeric: true, align: "left" },
      cell: ({ row }) => {
        const item = row.original;
        const marginPct = marginFraction(item.margin_micro, item.charge_micro);
        return (
          // W5-D2：费用列两行（金额 + 明细），金额表格 2 位小数；毛利百分比 1 位。
          <div className="whitespace-nowrap tnum">
            {canSpend ? (
              <p className="text-2sm text-body" title="花费（向用户计费）">
                {fmtMoney(item.charge_micro, item.currency)}
              </p>
            ) : null}
            {canCost ? (
              <p className="mt-0.5 text-2xs text-faint" title="成本（付上游进价）">
                本 {fmtMoney(item.cost_micro, item.currency)}
                {canSpend ? " · 利 " + (marginPct === null ? "-" : fmtPct(marginPct)) : null}
              </p>
            ) : null}
          </div>
        );
      },
    });
  }

  columns.push(
    {
      id: "duration",
      header: () => <SortHeader label="耗时" field="duration_ms" sort={sort} onSort={onSort} />,
      enableSorting: false,
      meta: { numeric: true, align: "left" },
      cell: ({ row }) => {
        const anchors = latencyAll;
        return (
          <div
            className="flex flex-col items-start gap-0.5 whitespace-nowrap tnum"
            title="色条按当前窗口分位动态着色：≤P50 绿、P50 至 P95 黄、>P95 红；灰色 = 样本不足或零值"
          >
            <LatencyLine
              label="首字"
              value={row.original.time_to_first_token_ms}
              p50={anchors?.ttft.p50_ms}
              p95={anchors?.ttft.p95_ms}
            />
            <LatencyLine
              label="耗时"
              value={row.original.duration_ms}
              p50={anchors?.total.p50_ms}
              p95={anchors?.total.p95_ms}
            />
          </div>
        );
      },
    },
    {
      id: "actions",
      header: "查看详情",
      enableSorting: false,
      meta: { sticky: "right" },
      cell: ({ row }) => (
        <Button
          variant="ghost"
          size="dense"
          aria-label={"查看 " + row.original.event_id + " 详情"}
          onClick={() => onOpen(row.original)}
        >
          <ACTION_ICONS.view className="h-3.5 w-3.5" />
          详情
        </Button>
      ),
    },
  );

  return columns;
}
