import { useCallback, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "@/lib/notify";

import { DataTable } from "@/components/data-table";
import { ActionButton } from "@/components/ui/action-button";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/ui/status-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FilterSelect } from "@/components/ui/filter-select";
import { FilterTags, filterEmptyDescription, type FilterTag } from "@/components/ui/filter-tags";
import { HoverInfo } from "@/components/ui/hover-info";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import { ResultCell } from "@/components/ui/table";
import { controlPlane } from "@/lib/control-plane";
import { fmtInt } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import { formatDateTime, useTimezone } from "@/lib/time";
import { useOpenNewFromQuery } from "@/lib/use-open-new-from-query";
import { usePermissions } from "@/lib/permissions";
import { serverSortParam } from "@/lib/table-server";
import { ACTION_COLUMN_SIZING_CLASS, type TableRowTone } from "@/lib/table-columns";
import { useFilterCounts } from "@/lib/use-filter-counts";
import { useListUrlState } from "@/lib/use-list-url-state";
import {
  API_STYLE_LABELS,
  API_STYLE_SHORT,
  probeStatusView,
  upstreamRoutingHref,
  type UpstreamRow,
} from "@/components/upstreams/shared";
import { PageHeader } from "@/components/layout/page-header";

type BatchAction = "enable" | "disable" | "delete";

const BATCH_LABEL: Record<BatchAction, string> = {
  enable: "批量启用",
  disable: "批量关闭",
  delete: "批量删除",
};

/** W6 ticket 11（user story 43）：关闭上游行微灰。模块作用域：组件内新建函数会让
 * DataTable 的数据 memo 失效（autoReset 循环）。 */
function upstreamRowTone(row: UpstreamRow): TableRowTone | undefined {
  return row.enabled ? undefined : "neutral";
}

const STATUS_OPTIONS = [
  { value: "all", label: "全部" },
  { value: "enabled", label: "启用" },
  { value: "disabled", label: "关闭" },
];

/** URL 状态里 status 的合法取值（非法值回落默认「全部」，见 lib/list-url-state）。 */
const STATUS_FILTER_VALUES: readonly string[] = STATUS_OPTIONS.map((option) => option.value);
/** 可排序列：只有后端接受的列（不在清单里的排序会 422）。 */
const SORTABLE_COLUMNS = ["name", "created_at_ms", "updated_at_ms"] as const;

export function UpstreamsPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { can } = usePermissions();
  const canWrite = can("upstreams:write");
  const { mode: timezone } = useTimezone();

  // 列表状态（筛选/排序/页码/每页条数）全部写进 URL（票 92，规范 13）：刷新、分享链接与
  // 浏览器前进后退都还原同一视图；与 ?tab= 等其它参数并存（写回时只动自己的键）。
  const listState = useListUrlState({
    filterDefaults: { q: "", status: "all" },
    filterValues: { status: STATUS_FILTER_VALUES },
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    sortableColumns: SORTABLE_COLUMNS,
  });
  const { filters, sort, offset, pageSize } = listState;
  const search = filters.q;
  const status = filters.status;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState<UpstreamRow | null>(null);
  // 批量删除是整批不可逆（ADR-053 / 规范 10.3）：先确认并写明影响条数。
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const sortParam = serverSortParam(sort);

  // ?new=1（规范 8.2 / 交底 §4.1 ①）：命令面板或外部链接一次进入新建，读完就从地址里去掉，
  // 刷新或返回不会再弹；无新建权限时只清理参数、不跳转。等启动接口回来再判权限，
  // 否则权限未加载时 canWrite 恒为 false，会把合法用户挡掉。
  const openNew = useCallback(() => {
    if (canWrite) navigate("/upstreams/new");
  }, [canWrite, navigate]);
  useOpenNewFromQuery(openNew);

  // 状态下拉的命中数（票 103）：后端按状态分组、保留其它筛选（这里是关键词）；
  // 和列表分开请求，计数没回来时下拉只是不显示数字，列表照常出。
  const statusCounts = useFilterCounts({
    queryKey: ["upstreams", "filter-counts", search],
    load: () =>
      controlPlane.upstreams.filterCounts({
        ...(search.trim() === "" ? {} : { q: search.trim() }),
      }),
  });

  // 服务端列表（票 53）：搜索、状态筛选、排序与翻页都在请求里，页面只拿当前页。
  const q = useQuery({
    queryKey: ["upstreams", search, status, offset, pageSize, sortParam],
    placeholderData: keepPreviousData,
    queryFn: async () =>
      controlPlane.upstreams.list({
        pageSize,
        offset,
        ...(search.trim() === "" ? {} : { q: search.trim() }),
        ...(sortParam === undefined ? {} : { sort: sortParam }),
        filters: status === "all" ? {} : { enabled: status === "enabled" },
      }),
  });

  const rows = q.data?.items ?? [];
  const total = q.data?.total ?? 0;
  const totalCapped = q.data?.total_capped ?? false;
  const filtered = search.trim() !== "" || status !== "all";

  // 已选条件标签（规范 6.7）：每条可单独移除，行末「清除全部」；空状态按同一组条件原样列出（11.3）。
  const statusLabel = STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status;
  const activeTags: FilterTag[] = [];
  if (search.trim() !== "") {
    activeTags.push({
      key: "q",
      label: "搜索：" + search.trim(),
      onRemove: () => listState.setFilter("q", ""),
    });
  }
  if (status !== "all") {
    activeTags.push({
      key: "status",
      label: "状态：" + statusLabel,
      onRemove: () => listState.setFilter("status", "all"),
    });
  }

  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const someSelected = selected.size > 0 && !allSelected;
  const toggleRow = (rowId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  };
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(rows.map((row) => row.id)));
  const clearFilters = listState.clearFilters;

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["upstreams"] });
  };

  const toggle = useMutation({
    mutationFn: (upstream: UpstreamRow) =>
      controlPlane.upstreams.update(upstream.id, {
        enabled: !upstream.enabled,
        ...(upstream.version !== undefined ? { version: upstream.version } : {}),
      }),
    onSuccess: (upstream) => {
      toast.success(
        upstream.enabled ? "上游已启用，已回到可用状态" : "上游已关闭，移到了列表末尾",
        { description: "路由会立即按新状态选择上游" },
      );
      refresh();
    },
    onError: () => {
      /* control-plane 已统一提示 */
    },
  });

  const del = useMutation({
    mutationFn: (upstream: UpstreamRow) => controlPlane.upstreams.remove(upstream.id),
    onSuccess: () => {
      toast.success("上游渠道已删除", { description: "已从列表移除，相关模型不再可选" });
      setDeleting(null);
      refresh();
    },
  });

  const batch = useMutation({
    mutationFn: (vars: { ids: string[]; action: BatchAction }) =>
      controlPlane.upstreams.batch({ ids: vars.ids, action: vars.action }),
    onSuccess: (result, vars) => {
      const nameOf = (rowId: string) => rows.find((row) => row.id === rowId)?.name ?? rowId;
      const parts = ["成功 " + result.changed.length + " 个"];
      if (result.missing.length > 0) parts.push(result.missing.length + " 个不存在");
      // W10 乙-8：批量删除是整批成败，删不掉时后端直接返 409（走 onError），不会再走到这里；
      // 批量启停仍逐条，所以 failed 只剩启停这一条路径。
      if (result.failed.length > 0) {
        parts.push(
          result.failed.length +
            " 个被拒绝：" +
            result.failed.map((item) => nameOf(item.id) + "（" + item.message + "）").join("；"),
        );
      }
      toast.success(BATCH_LABEL[vars.action] + "完成", { description: parts.join("；") });
      setSelected(new Set());
      refresh();
    },
    onError: () => {
      /* control-plane 已统一提示 */
    },
  });

  const openEditor = (row: UpstreamRow) => navigate("/upstreams/" + row.id);

  // 「无数据 / 无匹配」双空态：服务端总数为 0 时由是否带筛选决定文案与 CTA。
  const noMatch = total === 0 && filtered;

  /** DataTable 列定义：对齐镜像走 meta.className（头身同用）；操作列冻结走 sticky right-0（四期 §2）。 */
  const columns: ColumnDef<UpstreamRow, unknown>[] = [
    {
      id: "select",
      enableSorting: false,
      // W8 t03：固定布局下各列宽度写进列定义（body 宽 0 不参与分配），名称列吸收剩余宽度。
      meta: { hideable: false, width: "2.5rem" },
      header: () => (
        <Checkbox
          checked={allSelected ? true : someSelected ? "indeterminate" : false}
          onCheckedChange={() => toggleAll()}
          aria-label="全选当前页"
        />
      ),
      cell: ({ row }) => (
        // 阻止冒泡到行点击（整行进入编辑），勾选框只管选择。
        <span className="block" onClick={(event) => event.stopPropagation()}>
          <Checkbox
            checked={selected.has(row.original.id)}
            onCheckedChange={() => toggleRow(row.original.id)}
            aria-label={"选择 " + row.original.name}
          />
        </span>
      ),
    },
    {
      id: "name",
      accessorKey: "name",
      header: "上游标志",
      enableSorting: false,
      // 上游标志是标识列（唯一 + 详情链接），在最左但不冻结（维护者 2026-12-15 裁定）；
      // 13rem + 不换行——open-bigmodel-cn 这类长标志必须整行显示，不能折成两行
      //（维护者 2026-12-06 批注）。13rem 现在是窄屏上限（§3.3 取消列宽声明下限）：
      // 宽屏随内容变宽，窄屏超出上限才省略，全文走 hover-info 看全。
      meta: { identifier: true, width: "13rem", className: "whitespace-nowrap" },
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div>
            <div className="flex items-center gap-2">
              <HoverInfo
                side="top"
                align="start"
                label={"上游标志 " + item.name}
                content={item.name}
              >
                <Link
                  to={"/upstreams/" + item.id}
                  className="font-medium text-primary-text hover:underline"
                  onClick={(event) => event.stopPropagation()}
                >
                  {item.name}
                </Link>
              </HoverInfo>
              {!item.enabled ? <StatusBadge tone="warning">已关闭</StatusBadge> : null}
            </div>
          </div>
        );
      },
    },
    {
      // W7 t04（US 11/50）：上游别名仅展示、可为空；与标志（name）在列表/详情/搜索口径一致。
      id: "alias",
      accessorKey: "alias",
      header: "上游别名",
      enableSorting: false,
      meta: { width: "5rem" },
      cell: ({ row }) => {
        const alias = (row.original.alias ?? "").trim();
        return alias === "" ? (
          <span className="text-faint">-</span>
        ) : (
          <span className="text-2sm text-body">{alias}</span>
        );
      },
    },
    {
      id: "type",
      accessorKey: "api_style",
      header: "类型",
      enableSorting: false,
      // 维护者 2026-12-06 批注：类型只是分类标签，不需要固定 8rem，也不要被全称标签撑宽——
      // 列表里用短标签（shared.API_STYLE_SHORT，表单/详情仍用全称），列宽复用操作列的
      // max-content 口径（w-[1%] + 不换行），剩余宽度让给标识列。
      meta: { className: ACTION_COLUMN_SIZING_CLASS },
      cell: ({ row }) => {
        const label =
          API_STYLE_SHORT[row.original.api_style] ??
          API_STYLE_LABELS[row.original.api_style] ??
          row.original.api_style;
        return <Badge tone="info">{label}</Badge>;
      },
    },
    {
      id: "keyCount",
      accessorKey: "key_count",
      header: "密钥数",
      enableSorting: false,
      meta: { numeric: true, width: "11rem" },
      cell: ({ row }) => {
        const keyCount = row.original.key_count ?? 0;
        if (keyCount > 0) return <span className="tnum text-2sm">{fmtInt(keyCount)}</span>;
        // 旧库未迁移：密钥仍在退役列 api_key_enc，读取路径不再回退伪造「默认密钥」行（item 7）。
        // 警告收进同一行 + title：两行式表格行高必须保持 52（W10 票67），不能把说明撑成第三行。
        return (
          <span className="inline-flex items-center gap-1">
            <span className="tnum text-2sm">0</span>
            <span
              className="text-2xs text-warning-text"
              title="旧库未迁移密钥行：运行 api/scripts/migrate_multikey_v2.py 后可在此管理密钥"
            >
              需迁移
            </span>
          </span>
        );
      },
    },
    {
      id: "modelCount",
      accessorKey: "model_count",
      header: "模型数",
      enableSorting: false,
      meta: { numeric: true, width: "4.5rem" },
      // 缺值显示「-」，不把未返回的模型数渲染成 0（规范 9.3）。
      cell: ({ row }) => <span className="tnum text-2sm">{fmtInt(row.original.model_count)}</span>,
    },
    {
      id: "probe",
      header: "最近探测",
      enableSorting: false,
      meta: { width: "10rem" },
      // W8 t03：无探测/有探测共用固定两行槽位——最近探测出现时行高与列宽不变。
      cell: ({ row }) => {
        const probe = row.original.last_probe;
        if (!probe) return <ResultCell primary={<span className="text-faint">-</span>} />;
        const probeStatus = probeStatusView(probe.status);
        return (
          <ResultCell
            primary={
              <>
                <StatusBadge tone={probeStatus.tone}>{probeStatus.label}</StatusBadge>
                <span className="tnum text-2xs text-body">{probe.latency_ms} ms</span>
              </>
            }
            secondary={formatDateTime(probe.tested_at_ms, timezone)}
            secondaryClassName="tnum text-faint"
          />
        );
      },
    },
    {
      id: "actions",
      header: "操作",
      enableSorting: false,
      meta: {
        // 操作列 = 最后一列 + 尾部冻结（规范 7.7 与 DESIGN.md 第 10 节 / W5 D1）：align/sticky 由 lib/table-columns
        // 统一给 th 与 td 上类（不透明底 + 左分割阴影 + 行悬浮同步），窄屏横向滚动时仍可见。
        hideable: false,
        sticky: "right",
        // W9：不估算固定列宽——auto 布局按真实按钮组内容 max-content 收缩。
      },
      cell: ({ row }) => {
        const item = row.original;
        // 阻止冒泡到行点击：按钮动作不触发整行进入编辑。
        return (
          <div className="flex gap-1" onClick={(event) => event.stopPropagation()}>
            <ActionButton
              action={item.enabled ? "disable" : "enable"}
              size="sm"
              disabled={toggle.isPending || !canWrite}
              onClick={() => toggle.mutate(item)}
            >
              {item.enabled ? "关闭" : "启用"}
            </ActionButton>
            {/* W5 ticket 07：列表行内「测试」只做快速跳转——串行测试搬进详情「路由与模型」，
                不再点一行就全局 pending 灰掉所有行。 */}
            <ActionButton
              action="testConnection"
              size="sm"
              title="打开该上游的「路由与模型」页签执行模型探测"
              onClick={() => navigate(upstreamRoutingHref(item.id))}
            >
              测试
            </ActionButton>
            <ActionButton action="edit" size="sm" onClick={() => openEditor(item)}>
              编辑
            </ActionButton>
            <ActionButton
              action="delete"
              size="sm"
              disabled={!canWrite}
              onClick={() => setDeleting(item)}
            >
              删除
            </ActionButton>
          </div>
        );
      },
    },
  ];

  return (
    // 票 81 一屏布局：页头与只读提示固定在上方，筛选/批量工具条随 DataTable 一起固定，
    // 表格（DataTable fill）吃满剩余高度、内部滚动、分页贴底；页面整体不滚。
    <div className="flex h-full min-h-0 flex-col gap-4">
      <PageHeader
        className="shrink-0"
        title="上游渠道"
        description="管理供应商连接、密钥与连通性；关闭或冷却会直接影响路由可用性。"
        actions={
          <Button size="sm" disabled={!canWrite} onClick={() => navigate("/upstreams/new")}>
            <ACTION_ICONS.add className="h-3.5 w-3.5" /> 新建上游渠道
          </Button>
        }
      />
      {!canWrite && (
        <p className="shrink-0 rounded-lg border border-border bg-surface px-3 py-2.5 text-2sm text-faint">
          只读账号：新建、编辑、删除、启停和批量操作需要 upstreams:write
          权限，按钮保持禁用；需要改动请联系管理员开通。
        </p>
      )}
      {/* 裸表迁移到 DataTable（W4-A1）：列设置 + 持久化 + 内部滚动；分页/筛选行为保持不变。
          票 92：筛选、排序、页码与每页条数不再自持 state，统一由 useListUrlState 读写 URL；
          server 分页模式只下发当前页；筛选标签紧贴结果上方，空结果原样列出当前条件。 */}
      <DataTable
        filterCount={activeTags.length}
        fill
        // 票 185 回归：这张表在并表之前就是 h-10 档，保持不变（紧凑档是迁走表格的基线）。
        density="regular"
        columns={columns}
        data={rows}
        rowHeight="two-line"
        loading={q.isPending}
        error={q.isError ? (q.error as Error).message : null}
        onRetry={() => void q.refetch()}
        emptyText={noMatch ? "没有匹配的上游渠道" : "暂无上游渠道"}
        emptyDescription={
          noMatch
            ? filterEmptyDescription(activeTags, "换个关键词，或清除筛选条件重试。")
            : "先建一个上游渠道：填连接地址、选协议风格（推荐自动探测）、登记第一把密钥。"
        }
        emptyAction={
          noMatch ? (
            <Button variant="secondary" size="sm" onClick={clearFilters}>
              清除筛选
            </Button>
          ) : canWrite ? (
            <Button size="sm" onClick={() => navigate("/upstreams/new")}>
              <ACTION_ICONS.add className="h-3.5 w-3.5" /> 新建上游渠道
            </Button>
          ) : undefined
        }
        onRowClick={openEditor}
        storageKey="slipstream.cols.upstreams"
        // 规范 6.7：含操作列默认最多 7 列——密钥数默认收进列设置（仍在菜单里可勾回来），
        // 存储键由 DataTable 统一升版（旧设置不读）。
        defaultHidden={["keyCount"]}
        filterTags={<FilterTags tags={activeTags} onClearAll={clearFilters} />}
        rowTone={upstreamRowTone}
        paging={{
          mode: "server",
          offset,
          pageSize,
          total,
          totalCapped,
          sort,
          sortableColumns: [...SORTABLE_COLUMNS],
          onSortChange: (next) => listState.setSort(next),
          search,
          onSearchChange: (value) => listState.setFilter("q", value),
          searchPlaceholder: "搜索上游标志、别名或接口地址",
          searchGrow: true,
          // 筛选留在上方工具条（ADR-053 项目取值，规范 6.7）：状态筛选与搜索同处一个工具条；
          // 选项后带命中条数（票 103），0 条的选项禁用。
          toolbar: (
            <FilterSelect
              value={status}
              onValueChange={(value) => listState.setFilter("status", value)}
              options={STATUS_OPTIONS}
              counts={statusCounts}
              countGroup="enabled"
              allValue="all"
              label="按状态筛选"
              className="w-28"
            />
          ),
          // 批量动作只在有选中行时出现，避免工具条右端留空档（R02-010）。
          toolbarEnd:
            selected.size > 0 ? (
              <>
                <span className="text-2xs text-faint">
                  已选 <span className="tnum font-medium text-title">{selected.size}</span>
                </span>
                <ActionButton
                  action="enable"
                  variant="secondary"
                  size="md"
                  disabled={batch.isPending || !canWrite}
                  onClick={() => batch.mutate({ ids: Array.from(selected), action: "enable" })}
                >
                  批量启用
                </ActionButton>
                <ActionButton
                  action="disable"
                  variant="secondary"
                  size="md"
                  disabled={batch.isPending || !canWrite}
                  onClick={() => batch.mutate({ ids: Array.from(selected), action: "disable" })}
                >
                  批量关闭
                </ActionButton>
                <ActionButton
                  action="delete"
                  size="md"
                  disabled={batch.isPending || !canWrite}
                  onClick={() => setBatchDeleteOpen(true)}
                >
                  批量删除
                </ActionButton>
                <Button
                  variant="ghost"
                  disabled={batch.isPending}
                  onClick={() => setSelected(new Set())}
                >
                  <ACTION_ICONS.clear className="h-3.5 w-3.5" /> 清除选择
                </Button>
              </>
            ) : undefined,
          // 分页组件只回传 offset / 档位：页码与档位写回 URL（规范 13）。
          onOffsetChange: (nextOffset) => listState.setPage(Math.floor(nextOffset / pageSize) + 1),
          onPageSizeChange: (size) => listState.setPageSize(size),
        }}
      />

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={"删除上游渠道 " + (deleting?.name ?? "") + "？"}
        description="连带删除该上游的全部密钥、上游模型与探测记录；被公开模型目标引用的上游会被拒绝删除。此操作不可逆。"
        confirmLabel="删除"
        destructive
        onConfirm={() => {
          if (deleting !== null) del.mutate(deleting);
        }}
      />

      <ConfirmDialog
        open={batchDeleteOpen}
        onOpenChange={setBatchDeleteOpen}
        title={"删除选中的 " + selected.size + " 个上游渠道？"}
        description={
          "将连带删除这 " +
          selected.size +
          " 个上游渠道的全部密钥、上游模型与探测记录；被公开模型目标引用的上游会被拒绝删除，整批不会删除。此操作不可逆。"
        }
        confirmLabel="删除"
        destructive
        onConfirm={() => {
          batch.mutate({ ids: Array.from(selected), action: "delete" });
        }}
      />
    </div>
  );
}
