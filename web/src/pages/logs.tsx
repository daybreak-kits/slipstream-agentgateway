import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, ListFilter, RefreshCw, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { LatencyReportOut } from "@/generated/contract";

import { DataTable } from "@/components/data-table";
import { PageToolbar } from "@/components/governance/panel";
import { buildLogColumns, LOG_DEFAULT_HIDDEN_COLUMNS } from "@/components/logs/columns";
import { LogDetailDrawer } from "@/components/logs/log-detail-drawer";
import { AsyncCombobox, type AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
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
  makeApplied,
  planLogRefresh,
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
import { queryOptions } from "@/lib/query-options";
import type { LogRow } from "@/components/logs/types";
import {
  TIME_WINDOW_LABEL,
  TimeRangePicker,
  timeWindowEquals,
  timeWindowLabel,
  timeWindowUsable,
} from "@/components/time-range-picker";
import { Button } from "@/components/ui/button";
import { FilterTags, filterEmptyDescription, type FilterTag } from "@/components/ui/filter-tags";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import { GroupedSelectContent, Select, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { controlPlane } from "@/lib/control-plane";
import { SYSTEM_STATUS_QUERY_KEY } from "@/lib/use-runtime-status";
import { toast } from "@/lib/notify";
import { typeaheadQuery } from "@/lib/async-options";
import { createLatestAbort } from "@/lib/latest-abort";
import { ACTION_ICONS } from "@/lib/icons";
import { usePermissions } from "@/lib/permissions";
import { useTimezone } from "@/lib/time";
import { cn } from "@/lib/utils";
import { lookupFilterCounts } from "@/lib/filter-counts";
import { useListFocusId } from "@/lib/list-focus";
import { exactLastPage, hasMoreFromNextOffset, serverPaging } from "@/lib/table-server";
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
    sortableColumns: LOG_FILTER_MODEL_SORT_COLUMNS,
  });
  const { filters, sort: urlSort, offset, pageSize } = listState;
  /** 命令面板 / 告警卡的定位参数（票 153 / 157）：地址带 ?focus=<event_id> 时把那一行标出来。 */
  const focusId = useListFocusId();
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
  /** 刷新/拉取成功后推进的时间锚点：让相对滚动窗按新的 now 重算边界（F30）。 */
  const [refreshAt, setRefreshAt] = useState(0);
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const canPull = can("logs:pull");

  /** 选中过的候选名：AsyncCombobox 只回传值，已选标签靠这里回显。 */
  const [modelLabels, setModelLabels] = useState<Record<string, string>>({});
  const [upstreamLabels, setUpstreamLabels] = useState<Record<string, string>>({});
  const [userLabels, setUserLabels] = useState<Record<string, string>>({});
  /** 新请求发出时取消上一次还没回来的日志请求（票 53）。 */
  const logAbort = useRef(createLatestAbort());
  useEffect(() => () => logAbort.current.abort(), []);

  // 相对窗（今天/近 24 小时/7 天/30 天）进页、应用筛选、点刷新/拉取时按当时 now 重算；
  // 自定义绝对区间在 makeApplied 内原样保留。
  const applied = useMemo(
    () => makeApplied(appliedDraft, Math.max(refreshAt, Date.now())),
    [appliedDraft, refreshAt],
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

  // 状态下拉的命中数（票 103）：口径是「只选这一项、其余筛选不变」——后端丢掉状态/结果
  // 分类这一维度，保留已应用的时间窗与关键词；总数封顶（10000）时后端不返回计数，
  // 这里就整组不显示数字，不拿 0 冒充。计数跟着 applied（已查询条件）走，不跟草稿走。
  // 票 147：计数随列表响应一起来（默认视图下与列表总数同一次计数），不再另发一次请求；
  // 翻页时 keepPreviousData 保留上一页的计数，不会闪成没有数字。
  const statusCounts = useMemo(
    () => lookupFilterCounts(logsQuery.data?.filter_counts.groups),
    [logsQuery.data],
  );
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

  /**
   * 重新读取当前已应用窗口（F30）：
   * - 相对滚动窗重算 now 边界；边界变了由 queryKey 变化自动请求新窗口；
   * - 自定义绝对窗（或同一毫秒边界未变）仍按原参数显式 refetch，区间保持固定。
   */
  const reloadLogs = () => {
    const plan = planLogRefresh(appliedDraft, applied);
    if (plan.changed) {
      setRefreshAt(plan.now);
      return;
    }
    void logsQuery.refetch();
  };

  // 删除筛选结果变少时把超出精确末页的页码收回；封顶 total 只是下界（F20），不回夹深页。
  useEffect(() => {
    if (!logsQuery.data) return;
    const lastPage = exactLastPage(logsQuery.data, pageSize);
    if (lastPage !== null && listState.page > lastPage) listState.setPage(lastPage);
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

  /** 手动拉取的结果走全站 toast（DESIGN.md 第 7 节）；错误与警示按规范 10.2 带「重试」。 */
  const pullUsage = useMutation({
    mutationFn: () => controlPlane.system.pullUsage(),
    onSuccess: (result) => {
      if (result.skipped) {
        toast.warning("这次没有拉取：" + (result.reason || "基座网关当前不可达"), {
          action: { label: "重试", onClick: () => pullUsage.mutate() },
        });
      } else {
        toast.success("这次拉到 " + result.added + " 条");
      }
      reloadLogs();
      void queryClient.invalidateQueries({ queryKey: SYSTEM_STATUS_QUERY_KEY });
    },
    onError: (error) => {
      toast.error("拉取失败：" + error.message, {
        action: { label: "重试", onClick: () => pullUsage.mutate() },
      });
    },
  });

  const refresh = () => {
    if (pullUsage.isPending) return;
    if (canPull) pullUsage.mutate();
    else reloadLogs();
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
  const showEmpty = total === 0 && !logsQuery.isError && !logsQuery.isPending;
  const noMatch = showEmpty && activeTags.length > 0;

  return (
    // 票 80 一屏布局：页面根节点撑满 main 的可视高度（flex h-full min-h-0 flex-col），
    // 页头/筛选行/延迟提示固定在上方，日志表格吃剩余高度并在卡片内滚动，
    // 分页贴在卡片外底部常驻；main 不再整页滚动（滚动条忽有忽无的跳动也一并消失）。
    <div className="flex h-full min-h-0 flex-col gap-4">
      <PageHeader
        className="shrink-0"
        title="使用日志"
      />
      <form onSubmit={submit} className="shrink-0 rounded-lg border border-border bg-surface p-3">
        {/* 票 162：折叠改由通用工具条统一实现（PageToolbar，规范 14.2）；
            这里只交出已启用条数，与表体上的条件标签同源。右侧「刷新」放在 actions，
            折叠后仍能重读当前页，否则窄屏只有翻页一条路。 */}
        <PageToolbar
          filterCount={activeTags.length}
          // 只给宽度：别再传 block/space-y-4——block 会顶掉 PageToolbar 的 "hidden lg:flex"，
          // 窄屏折叠就失效了（票 179 实测）。
          bodyClassName="w-full"
          actions={
            <Button
              type="button"
              variant="secondary"
              className="lg:hidden"
              onClick={refresh}
              disabled={canPull ? pullUsage.isPending : logsQuery.isFetching}
            >
              {pullUsage.isPending || (logsQuery.isFetching && !canPull) ? (
                <Spinner size="sm" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              刷新
            </Button>
          }
        >
          {/* 票 179/208：两行共用同一张栅格（规范 6.4 第 4、7 条、6.7），右端对齐由列轨给。
            第一行：时间范围 + 四个下拉（auto + 四份 minmax(0,1fr)，允许收缩、不把整行拉满）。
            票 208 裁定先让时间范围参与栅格（lg:grid-cols-6，占两列→占三列），但浏览器实测
            占两列时 1024/1280 档可用文本只有 148px / 234px、占三列时 1024 档 264px，都装不下
            「yyyy-mm-dd hh:mm:ss 至 yyyy-mm-dd hh:mm:ss」（文本 287px）；占三列从 1280 档起
            装得下，但第一行只剩时间 + 3 个下拉、状态下拉换行，行结构已坏。按票面回退口径
            退回固定一档宽：lg:w-96 = 384px 可用文本 287px（完整可见），换窗不跳宽（票 179
            的取舍随之回归）；代价是 1024 档四个下拉各约 62px（见票 208 回执）。
            换窗不做过渡（规范 16.2：width 不动画）。窄屏沿用票 162 的两列换行
            （时间范围独占一行，下拉两两换行）。 */}
          <div className="grid w-full grid-cols-2 gap-3 lg:grid-cols-[auto_repeat(4,minmax(0,1fr))]">
            <TimeRangePicker
              value={draft.window}
              onChange={(window) => updateDraft({ window })}
              highlighted={!timeWindowEquals(draft.window, appliedDraft.window)}
              className="col-span-2 w-full lg:col-span-1 lg:w-96 [&>button]:w-full"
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
            />
            <Select
              value={draft.status}
              onValueChange={(value) => updateDraft({ status: value as LogStatusFilter })}
            >
              <SelectTrigger
                className={cn(
                  "w-full",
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

            {/* 第二行：吃满同一张栅格的整行轨——关键词弹性占满（≤48em，规范 4.4），操作组靠右；
            右端与第一行严格对齐由列轨给，不再手写靠右（票 179）。查询语法是帮助不是操作，
            收成关键词框旁的图标按钮（规范 7.2）。列设置挂到本行按钮组末尾（portal 占位节点），
            DataTable 工具条不再为它单独留一行。 */}
            <div className="col-span-full flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 basis-72 items-center gap-2">
                <Input
                  value={draft.keyword}
                  onChange={(event) => updateDraft({ keyword: event.target.value })}
                  placeholder="关键词，或输入 user: / key: / status: / result: / latency&gt; / cache&gt; / stream: 等语法；空格分隔多个条件"
                  className={cn(
                    "min-w-0 max-w-3xl flex-1",
                    draft.keyword !== appliedDraft.keyword && "filter-dirty border-warning",
                  )}
                  aria-label="关键词或查询语法"
                />
                <QuerySyntaxHelp />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {/* 重置只清「已启用」的筛选：没有已启用条件时不占位置（票 179）。 */}
                {activeTags.length > 0 ? (
                  <Button type="button" variant="secondary" onClick={reset}>
                    <ACTION_ICONS.restore className="h-3.5 w-3.5" />
                    重置
                  </Button>
                ) : null}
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
                <div id="logs-column-settings" className="flex items-center" />
              </div>
            </div>

            {queryError ? (
              <p className="col-span-full text-2sm text-danger-text">{queryError}</p>
            ) : null}
          </div>
        </PageToolbar>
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
            onClick={reloadLogs}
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
            description={filterEmptyDescription(
              activeTags,
              "换个时间范围，或清除筛选查看全部记录。",
            )}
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
                ? "当前时间窗内还没有使用日志。刚发出的请求可能还没到；可以点「立即拉取」马上向基座网关拉取，拉取后仍为空说明这段时间确实没有请求。"
                : "当前时间窗内还没有使用日志。刚发出的请求可能还没到；当前角色没有 logs:pull 权限，可稍后再刷新。"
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
          // 票 185 回归：这张表在并表之前就是 h-10 档，保持不变（紧凑档是迁走表格的基线）。
          density="regular"
          columns={columns}
          data={logsQuery.data?.items}
          focusRow={focusId ? (row) => row.event_id === focusId : undefined}
          rowHeight="two-line"
          loading={logsQuery.isPending}
          emptyText="当前页没有记录"
          storageKey="slipstream.cols.logs"
          columnSettingsPortal="logs-column-settings"
          defaultHidden={LOG_DEFAULT_HIDDEN_COLUMNS}
          filterTags={<FilterTags tags={activeTags} onClearAll={reset} />}
          paging={serverPaging({
            offset,
            pageSize,
            total: logsQuery.data?.total ?? 0,
            totalCapped: logsQuery.data?.total_capped ?? false,
            hasMore: hasMoreFromNextOffset(logsQuery.data),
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
            onPageChange: listState.setPage,
            onPageSizeChange: (size) => listState.setPageSize(size),
          })}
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
