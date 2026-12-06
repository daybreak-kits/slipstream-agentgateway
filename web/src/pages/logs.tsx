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
} from "@/components/logs/format";
import {
  LATENCY_TONE_BAR_CLASS,
  LATENCY_TONE_TEXT_CLASS,
  latencyTone,
} from "@/components/logs/latency-tone";
import { LogDetailDrawer } from "@/components/logs/log-detail-drawer";
import { LogStatusBadge } from "@/components/logs/log-status-badge";
import { LogsPullNote, type PullFeedback } from "@/components/logs/pull-status";
import { AsyncCombobox, type AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
import { RequestAttemptChainPopover } from "@/components/logs/request-attempt-chain";
import {
  buildLogQuery,
  DEFAULT_LOG_SORT,
  draftToFilterValues,
  filterDraftEqual,
  filterValuesToDraft,
  LOG_FILTER_DEFAULTS,
  LOG_FILTER_MODEL_SORT_COLUMNS,
  LOG_FILTER_STATUS_VALUES,
  LOG_FILTER_WINDOW_VALUES,
  logWindowBounds,
  STATUS_ALL_OPTION,
  STATUS_GROUPS,
  statusOptionLabel,
  type LogFilterDraft,
  type LogFilterValues,
  type LogSort,
  type LogSortField,
  type LogStatusFilter,
} from "@/components/logs/query";
import { QuerySyntaxHelp } from "@/components/logs/query-syntax-help";
import { resultKindLabel, resultKindText } from "@/components/logs/result-kind";
import { queryOptions } from "@/lib/query-options";
import { logModelMismatch, MODEL_MISMATCH_HINT } from "@/components/logs/mismatch";
import type { LogRow } from "@/components/logs/types";
import {
  TIME_WINDOW_LABEL,
  TimeRangePicker,
  timeWindowEquals,
  timeWindowLabel,
  timeWindowUsable,
} from "@/components/time-range-picker";
import { Button } from "@/components/ui/button";
import { FilterTags, type FilterTag } from "@/components/ui/filter-tags";
import { HoverInfo } from "@/components/ui/hover-info";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import {
  GroupedSelectContent,
  Select,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { controlPlane } from "@/lib/control-plane";
import { SYSTEM_STATUS_QUERY_KEY, useSystemStatus } from "@/lib/use-runtime-status";
import { typeaheadQuery } from "@/lib/async-options";
import { createLatestAbort } from "@/lib/latest-abort";
import { fmtInt, fmtMoneyExact, fmtPct, fmtSeconds, fmtThroughputRate } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import { usePermissions } from "@/lib/permissions";
import { formatDateTime, useTimezone, type TimezoneMode } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useFilterCounts } from "@/lib/use-filter-counts";
import { useListUrlState } from "@/lib/use-list-url-state";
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

/** DataTable 列设置菜单的展示名（表头是函数/自定义节点时需要显式给出）。 */
// 列注册表要能被列测试直接断言（react-refresh 只认组件导出，这里显式豁免）。
// eslint-disable-next-line react-refresh/only-export-components
export const LOG_COLUMN_LABELS: Record<string, string> = {
  datetime: "日期时间",
  model: "模型",
  user: "用户",
  key: "密钥",
  money: "费用",
  tokens: "词元",
  throughput: "输出速度",
  duration: "耗时",
};

/** 默认收进列设置的次要列（W13 票 102 / 规范 6.7：默认露 6 列）。 */
const LOG_DEFAULT_HIDDEN_COLUMNS = ["key", "tokens", "throughput"];

/**
 * DataTable 的服务端排序按「列 id」工作，后端排序参数用事实字段名；
 * 两边各说各的，映射只在这里做一次（URL 里存的是后端字段，刷新后过滤/排序都能还原）。
 */
const LOG_SORT_FIELD_BY_COLUMN: Record<string, LogSortField> = {
  datetime: "started_at",
  duration: "duration_ms",
  tokens: "total_tokens",
  money: "charge_micro",
};
const LOG_SORTABLE_COLUMNS = Object.keys(LOG_SORT_FIELD_BY_COLUMN);
const LOG_SORT_COLUMN_BY_FIELD: Record<string, string> = Object.fromEntries(
  Object.entries(LOG_SORT_FIELD_BY_COLUMN).map(([columnId, field]) => [field, columnId]),
);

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
  /** 筛选、排序、页码、每页条数都在 URL 里（规范 13）：刷新/分享/前进后退还原同一视图。 */
  const listState = useListUrlState<LogFilterValues>({
    filterDefaults: LOG_FILTER_DEFAULTS,
    filterValues: {
      window: LOG_FILTER_WINDOW_VALUES,
      status: LOG_FILTER_STATUS_VALUES,
    },
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    // 规范 6.7：控制台分页默认 50（档位 25/50/100/200）。
    defaultPageSize: 50,
    sortableColumns: LOG_FILTER_MODEL_SORT_COLUMNS,
  });
  const { filters, sort: urlSort, offset, pageSize } = listState;
  const filtersKey = JSON.stringify(filters);
  /** 已应用的筛选（来自 URL）：请求参数、标签、空态都以它为准。 */
  // URL 状态每次解析都是新对象；依赖必须落到原始值上，否则 applied 每渲染一次就变，
  // 查询键跟着变，列表会陷入「加载中」循环（浏览器验收时点到过这个坑）。
  const appliedDraft = useMemo(
    () => filterValuesToDraft(filters),
    [
      filters.window,
      filters.from,
      filters.to,
      filters.model,
      filters.upstream,
      filters.user,
      filters.status,
      filters.keyword,
    ],
  );
  /**
   * 未提交的筛选草稿：null 表示与 URL 一致。表单改的是草稿，点「查询」才写 URL；
   * URL 被前进后退或「清除全部」改动时丢弃草稿（下方 effect）。
   */
  const [draftState, setDraftState] = useState<LogFilterDraft | null>(null);
  const draft = draftState ?? appliedDraft;
  const [queryError, setQueryError] = useState<string | null>(null);
  const [selected, setSelected] = useState<LogRow | null>(null);
  const [pullFeedback, setPullFeedback] = useState<PullFeedback | null>(null);
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const canPull = can("logs:pull");
  const systemStatus = useSystemStatus("slow");

  /** 选中过的候选名：AsyncCombobox 只回传值，已选标签靠这里回显。 */
  const [modelLabels, setModelLabels] = useState<Record<string, string>>({});
  const [upstreamLabels, setUpstreamLabels] = useState<Record<string, string>>({});
  const [userLabels, setUserLabels] = useState<Record<string, string>>({});
  /** 新请求发出时取消上一次还没回来的日志请求（票 53）。 */
  const logAbort = useRef(createLatestAbort());
  useEffect(() => () => logAbort.current.abort(), []);

  const applied = useMemo(() => makeApplied(appliedDraft), [appliedDraft]);

  // 状态下拉的命中数（票 103）：口径是「只选这一项、其余筛选不变」——后端丢掉状态/结果
  // 分类这一维度，保留已应用的时间窗与关键词；总数封顶（10000）时后端不返回计数，
  // 这里就整组不显示数字，不拿 0 冒充。计数跟着 applied（已查询条件）走，不跟草稿走。
  const statusCounts = useFilterCounts({
    queryKey: [
      "logs",
      "filter-counts",
      applied.query,
      applied.from_ms ?? 0,
      applied.to_ms ?? 0,
    ],
    load: () =>
      controlPlane.logs.filterCounts({
        query: applied.query,
        ...(applied.from_ms === undefined ? {} : { fromMs: applied.from_ms }),
        ...(applied.to_ms === undefined ? {} : { toMs: applied.to_ms }),
      }),
  });
  const countedStatus = useMemo(
    () => ({
      leading: [
        {
          ...STATUS_ALL_OPTION,
          count: statusCounts.countOf("status", STATUS_ALL_OPTION.value),
          alwaysEnabled: true,
        },
      ],
      groups: STATUS_GROUPS.map((group) => ({
        label: group.label,
        options: group.options.map((option) => ({
          ...option,
          count: statusCounts.countOf("status", option.value),
        })),
      })),
    }),
    [statusCounts],
  );
  // URL 里的筛选被外部改动（前进后退、点标签移除、清除全部）时，未提交草稿作废。
  useEffect(() => {
    setDraftState(null);
  }, [filtersKey]);

  /** 后端排序参数：URL 没有排序参数时回到默认（时间倒序）。 */
  const sort: LogSort = urlSort
    ? { field: urlSort.columnId as LogSortField, order: urlSort.direction }
    : DEFAULT_LOG_SORT;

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
      offset,
      pageSize,
    ],
    queryFn: () =>
      controlPlane.logs.list(
        {
          query: applied.query,
          pageSize,
          offset,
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
  // 行的真实耗时也参与锚定（DESIGN.md 第 13 节：延迟分位色）。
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

  const dirty = !filterDraftEqual(draft, appliedDraft);

  // 删除筛选结果变少时把超出末页的页码收回，避免 URL 停在一个空页。
  useEffect(() => {
    if (!logsQuery.data) return;
    const lastPage = Math.max(1, Math.ceil(logsQuery.data.total / pageSize));
    if (listState.page > lastPage) listState.setPage(lastPage);
  }, [logsQuery.data, listState, pageSize]);

  const updateDraft = (patch: Partial<LogFilterDraft>) => {
    setDraftState((current) => ({ ...(current ?? appliedDraft), ...patch }));
    if (queryError) setQueryError(null);
  };

  const applyDraft = (next: LogFilterDraft) => {
    const built = buildLogQuery(next);
    if (built.error) {
      setQueryError(built.error);
      return;
    }
    setQueryError(null);
    setDraftState(null);
    listState.setFilters(draftToFilterValues(next));
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    applyDraft(draft);
  };

  /** 清除全部筛选（回到默认时间窗与空条件）；草稿一并作废。 */
  const reset = () => {
    setQueryError(null);
    setDraftState(null);
    listState.clearFilters();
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

  const openDetail = useCallback((row: LogRow) => setSelected(row), []);
  const canCost = can("billing:cost");
  const canSpend = can("billing:spend");
  const latencyAll = latencyQuery.data?.all;

  const columns = useMemo(
    () =>
      buildLogColumns({
        mode,
        onOpen: openDetail,
        canCost,
        canSpend,
        latencyAll,
      }),
    [mode, openDetail, canCost, canSpend, latencyAll],
  );

  /** 已选筛选标签（规范 6.7）：时间窗、模型、上游、用户、状态、关键词各一条，可单独移除。 */
  const activeTags = useMemo<FilterTag[]>(() => {
    const tags: FilterTag[] = [];
    if (!timeWindowEquals(appliedDraft.window, { kind: "range", value: "today" })) {
      const label =
        appliedDraft.window.kind === "range"
          ? TIME_WINDOW_LABEL[appliedDraft.window.value]
          : timeWindowLabel(appliedDraft.window);
      tags.push({
        key: "window",
        label: "时间：" + label,
        onRemove: () => {
          setDraftState(null);
          listState.setFilters({
            window: LOG_FILTER_DEFAULTS.window,
            from: LOG_FILTER_DEFAULTS.from,
            to: LOG_FILTER_DEFAULTS.to,
          });
        },
      });
    }
    if (filters.model) {
      tags.push({
        key: "model",
        label: "模型：" + (modelLabels[filters.model] ?? filters.model),
        onRemove: () => listState.setFilter("model", LOG_FILTER_DEFAULTS.model),
      });
    }
    if (filters.upstream) {
      tags.push({
        key: "upstream",
        label: "上游：" + (upstreamLabels[filters.upstream] ?? filters.upstream),
        onRemove: () => listState.setFilter("upstream", LOG_FILTER_DEFAULTS.upstream),
      });
    }
    if (filters.user) {
      tags.push({
        key: "user",
        label: "用户：" + (userLabels[filters.user] ?? filters.user),
        onRemove: () => listState.setFilter("user", LOG_FILTER_DEFAULTS.user),
      });
    }
    if (filters.status !== LOG_FILTER_DEFAULTS.status) {
      tags.push({
        key: "status",
        label: "状态：" + statusOptionLabel(filters.status),
        onRemove: () => listState.setFilter("status", LOG_FILTER_DEFAULTS.status),
      });
    }
    if (filters.keyword.trim()) {
      tags.push({
        key: "keyword",
        label: "关键词：" + filters.keyword.trim(),
        onRemove: () => listState.setFilter("keyword", LOG_FILTER_DEFAULTS.keyword),
      });
    }
    return tags;
  }, [appliedDraft.window, filters, listState, modelLabels, upstreamLabels, userLabels]);

  const total = logsQuery.data?.total ?? 0;
  const pullIntervalSeconds = systemStatus.data?.usage_pull.interval_seconds ?? 10;
  const showEmpty = total === 0 && !logsQuery.isError && !logsQuery.isPending;
  const noMatch = showEmpty && activeTags.length > 0;
  const filterSummary = activeTags.map((tag) => tag.label).join("；");

  return (
    // 票 80 一屏布局：页面根节点撑满 main 的可视高度（flex h-full min-h-0 flex-col），
    // 页头/回流提示/筛选行/延迟提示固定在上方，日志表格吃剩余高度并在卡片内滚动，
    // 分页贴在卡片外底部常驻；main 不再整页滚动（滚动条忽有忽无的跳动也一并消失）。
    <div className="flex h-full min-h-0 flex-col gap-4">
      <PageHeader
        className="shrink-0"
        title="使用日志"
        description="按时间窗筛选请求；首字与耗时按当前窗口分位上色（≤P75 绿 / P75 至 P95 黄 / >P95 红 / 缺失灰）。"
      />
      <LogsPullNote
        lastSuccessAtMs={systemStatus.data?.usage_pull.last_success_at_ms}
        intervalSeconds={systemStatus.data?.usage_pull.interval_seconds}
        loading={systemStatus.isPending}
        error={systemStatus.isError ? systemStatus.error.message : null}
        canPull={canPull}
        pending={pullUsage.isPending}
        feedback={pullFeedback}
      />
      <form
        onSubmit={submit}
        className="shrink-0 space-y-2 rounded-lg border border-border bg-surface p-3"
      >
        <div className="flex flex-wrap items-end gap-2">
          <TimeRangePicker
            value={draft.window}
            onChange={(window) => updateDraft({ window })}
            highlighted={!timeWindowEquals(draft.window, appliedDraft.window)}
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
            highlighted={draft.model !== appliedDraft.model}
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
            highlighted={draft.upstream !== appliedDraft.upstream}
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
            highlighted={draft.user !== appliedDraft.user}
            className="w-44"
          />
          <Select
            value={draft.status}
            onValueChange={(value) => updateDraft({ status: value as LogStatusFilter })}
          >
            <SelectTrigger
              className={cn(
                "h-9 w-44",
                draft.status !== appliedDraft.status && "filter-dirty border-warning",
              )}
              aria-label="按状态筛选"
            >
              <SelectValue />
            </SelectTrigger>
            {/* 规范 7.9：分组下拉由 ui/select 原语实现（首项「全部状态」+ 响应状态/结果分类两组）；
                票 103：每个选项后带当前筛选下的命中条数，0 条的选项禁用。 */}
            <GroupedSelectContent leading={countedStatus.leading} groups={countedStatus.groups} />
          </Select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={draft.keyword}
            onChange={(event) => updateDraft({ keyword: event.target.value })}
            placeholder="关键词，或输入 user: / key: / status: / result: / latency&gt; / cache&gt; / stream: 等语法；空格分隔多个条件"
            className={cn(
              "h-9 min-w-56 max-w-3xl flex-1 font-mono text-2xs",
              draft.keyword !== appliedDraft.keyword && "filter-dirty border-warning",
            )}
            aria-label="关键词或查询语法"
          />
          <QuerySyntaxHelp />
          <Button type="button" variant="secondary" onClick={reset}>
            <ACTION_ICONS.restore className="h-3.5 w-3.5" />
            重置
          </Button>
          {/* W7-D6：查询按钮默认白底（与普通操作按钮同级）；只有筛选有未应用变化时才变强调色，
              查询成功后 applied 与 draft 对齐，自动恢复白底。 */}
          <Button
            type="submit"
            variant={dirty ? "primary" : "secondary"}
            data-slot="logs-query-button"
          >
            <Search className="h-3.5 w-3.5" />
            查询
          </Button>
          <Button
            type="button"
            variant="secondary"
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
          <Button variant="secondary" size="sm" onClick={() => void latencyQuery.refetch()}>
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
            variant="secondary"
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
            description={"当前条件：" + filterSummary + "。换个时间范围，或清除筛选查看全部记录。"}
            action={
              <Button variant="secondary" size="sm" onClick={reset}>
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
                  variant="secondary"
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
          fill
          columns={columns}
          data={logsQuery.data?.items}
          rowHeight="two-line"
          loading={logsQuery.isPending}
          emptyText="当前页没有记录"
          storageKey="slipstream.cols.logs"
          columnLabels={LOG_COLUMN_LABELS}
          defaultHidden={LOG_DEFAULT_HIDDEN_COLUMNS}
          filterTags={<FilterTags tags={activeTags} onClearAll={reset} />}
          paging={{
            mode: "server",
            offset,
            pageSize,
            total: logsQuery.data?.total ?? 0,
            sort: urlSort
              ? {
                  columnId: LOG_SORT_COLUMN_BY_FIELD[urlSort.columnId] ?? urlSort.columnId,
                  direction: urlSort.direction,
                }
              : null,
            sortableColumns: LOG_SORTABLE_COLUMNS,
            // URL 与接口都用后端字段名排序；DataTable 的点击事件带的是列 id。
            onSortChange: (next) => {
              if (!next) {
                listState.setSort(null);
                return;
              }
              const field = LOG_SORT_FIELD_BY_COLUMN[next.columnId];
              listState.setSort(field ? { columnId: field, direction: next.direction } : next);
            },
            onOffsetChange: (nextOffset) =>
              listState.setPage(Math.floor(nextOffset / pageSize) + 1),
            onPageSizeChange: (size) => listState.setPageSize(size),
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
    </div>
  );
}

interface LogColumnSpec {
  mode: TimezoneMode;
  onOpen: (row: LogRow) => void;
  canCost: boolean;
  canSpend: boolean;
  /** 延迟报表 all 块（W4-F）：耗时列语义色的分位锚；加载中/旧后端缺位时中性灰。 */
  latencyAll?: AllSamplesLatencyOut;
}

/**
 * 语义色条行（DESIGN.md 第 13 节）：竖色条 3px 圆角 + 标签 + 数值。
 * 色条颜色由 latencyTone 按当前窗口分位动态判定（首字用 all.ttft、耗时用 all.total）。
 */
function LatencyLine({
  label,
  value,
  p75,
  p95,
}: {
  label: string;
  value: number;
  p75: number | null | undefined;
  p95: number | null | undefined;
}) {
  const tone = latencyTone(value, p75, p95);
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

/**
 * 日志列表列定义（W13 票 102）：
 * - 排序交给 DataTable 的服务端排序（paging.sort/sortableColumns），列头只给文案；
 * - 日期时间列冻结在最左（规范 6.7：标识列在最左并冻结），默认露 6 列；
 * - 状态列与尝试链显示结果分类（超时/客户端断开/上游错误，未命中样例显示未归类）。
 */
// 列定义导出给列测试直接渲染（react-refresh 只认组件导出，这里显式豁免）。
// eslint-disable-next-line react-refresh/only-export-components
export function buildLogColumns(spec: LogColumnSpec): ColumnDef<LogRow, unknown>[] {
  const { mode, onOpen, canCost, canSpend, latencyAll } = spec;
  const columns: ColumnDef<LogRow, unknown>[] = [
    {
      id: "datetime",
      header: "日期时间",
      enableSorting: false,
      // 日期时间保持左对齐，但数字列必须等宽（W10 票67 数值列口径）；标识列冻结在最左。
      meta: { className: "tnum", sticky: "left", width: "11rem" },
      cell: ({ row }) => {
        const item = row.original;
        const status = item.http_status;
        const badge = <LogStatusBadge status={status} resultKind={item.result_kind} />;
        const openable = status >= 400 || resultKindLabel(item.result_kind) !== "";
        return (
          <div className="min-w-0 whitespace-nowrap">
            <p className="tnum text-2sm text-body">
              {formatDateTime(item.started_at_ms, mode)}
            </p>
            <p>
              {openable ? (
                <button
                  type="button"
                  className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  onClick={() => onOpen(item)}
                  title="查看这条请求的结果分类与路由链"
                  aria-label={"查看请求详情与结果分类：" + resultKindText(item.result_kind)}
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
                  />
                </HoverInfo>
              ) : null}
              {item.has_attempts && attemptsCount > 1 ? (
                <RequestAttemptChainPopover
                  eventId={item.event_id}
                  attemptsCount={attemptsCount}
                  totalDurationMs={item.duration_ms}
                  resultKind={item.result_kind}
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
          <p className="max-w-30 truncate text-2sm text-body" title={row.original.user_name}>
            {row.original.user_name || "-"}
          </p>
          <p
            className="max-w-30 truncate font-mono text-2xs text-faint"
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
          className="block max-w-35 truncate font-mono text-2xs text-body"
          title={row.original.api_key_label || row.original.api_key_id}
        >
          {row.original.api_key_label || "-"}
        </span>
      ),
    },
  ];

  columns.push(
    {
      id: "tokens",
      header: "词元",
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
    {
      // W11 票 79：输出速度 = 输出词元 ÷（请求耗时 − 首字耗时），后端已算好 throughput_tps；
      // 非流式/缺首字耗时时为 null，显示「-」而不是 0。
      id: "throughput",
      header: "输出速度",
      enableSorting: false,
      meta: { numeric: true, align: "left" },
      cell: ({ row }) => (
        <span
          className="whitespace-nowrap tnum text-2sm text-body"
          title="输出速度 = 输出词元 ÷（请求耗时 − 首字耗时）"
        >
          {fmtThroughputRate(row.original.throughput_tps)}
        </span>
      ),
    },
    {
      id: "duration",
      header: "耗时",
      enableSorting: false,
      meta: { numeric: true, align: "left" },
      cell: ({ row }) => {
        const anchors = latencyAll;
        return (
          <div
            className="flex flex-col items-start gap-0.5 whitespace-nowrap tnum"
            title="色条按当前窗口分位动态着色：≤P75 绿、P75 至 P95 黄、>P95 红；灰色 = 样本不足或零值"
          >
            <LatencyLine
              label="首字"
              value={row.original.time_to_first_token_ms}
              p75={anchors?.ttft.p75_ms}
              p95={anchors?.ttft.p95_ms}
            />
            <LatencyLine
              label="耗时"
              value={row.original.duration_ms}
              p75={anchors?.total.p75_ms}
              p95={anchors?.total.p95_ms}
            />
          </div>
        );
      },
    },
  );

  if (canCost || canSpend) {
    columns.push({
      id: "money",
      header: "费用",
      enableSorting: false,
      meta: { numeric: true, align: "left" },
      cell: ({ row }) => {
        const item = row.original;
        const marginPct = marginFraction(item.margin_micro, item.charge_micro);
        return (
          // W5-D2：费用列两行（金额 + 明细）；W11 票 79：单笔金额按 micro 的真实精度显示
          // （fmtMoneyExact，最多 6 位小数去尾零），与详情抽屉同一格式化出口；毛利百分比 1 位。
          <div className="whitespace-nowrap tnum">
            {canSpend ? (
              <p className="text-2sm text-body" title="花费（向用户计费）">
                {fmtMoneyExact(item.charge_micro, item.currency)}
              </p>
            ) : null}
            {canCost ? (
              <p className="mt-0.5 text-2xs text-faint" title="成本（付上游进价）">
                本 {fmtMoneyExact(item.cost_micro, item.currency)}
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
      id: "actions",
      header: "查看详情",
      enableSorting: false,
      meta: { sticky: "right" },
      cell: ({ row }) => (
        <Button
          variant="ghost"
          size="sm"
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
