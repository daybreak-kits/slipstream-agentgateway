import { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "@/lib/notify";

import { DataTable } from "@/components/data-table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ActionButton } from "@/components/ui/action-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ResultCell } from "@/components/ui/table";
import { controlPlane } from "@/lib/control-plane";
import { ACTION_ICONS } from "@/lib/icons";
import { formatDateTime, useTimezone } from "@/lib/time";
import { usePermissions } from "@/lib/permissions";
import { serverSortParam, type ServerSortState } from "@/lib/table-server";
import type { TableRowTone } from "@/lib/table-columns";
import {
  API_STYLE_LABELS,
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

/** 批量删除红色确认；超过 10 条需手动输入「删除」二字（DESIGN-AUDIT §4 三档确认）。 */
function BatchDeleteDialog({
  count,
  pending,
  onConfirm,
  onClose,
}: {
  count: number;
  pending: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState("");
  const needTyping = count > 10;
  const ready = !needTyping || typed.trim() === "删除";
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>批量删除 {count} 个上游渠道？</AlertDialogTitle>
          <AlertDialogDescription>
            此操作不可逆：逐项处理，被公开模型目标引用的上游会单独拒绝并保留，其余照常删除；密钥、上游模型与探测记录连带删除，历史计费流水保留。
            {needTyping ? "数量超过 10 条，请输入「删除」二字确认。" : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {needTyping ? (
          <Input
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            placeholder="输入「删除」以确认"
            aria-label="输入删除以确认"
            autoFocus
          />
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            className="bg-danger text-white hover:bg-danger/90"
            disabled={!ready || pending}
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
          >
            {pending ? "删除中…" : "确认删除"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function UpstreamsPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { can } = usePermissions();
  const canWrite = can("upstreams:write");
  const { mode: timezone } = useTimezone();

  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZE_OPTIONS[0]);
  const [sort, setSort] = useState<ServerSortState | null>({
    columnId: "created_at_ms",
    direction: "asc",
  });
  const [deleting, setDeleting] = useState<UpstreamRow | null>(null);
  const [batchDelete, setBatchDelete] = useState(false);
  const sortParam = serverSortParam(sort);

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
  const clearFilters = () => {
    setSearch("");
    setStatus("all");
    setOffset(0);
  };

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
      toast.success(upstream.enabled ? "上游已启用" : "上游已关闭");
      refresh();
    },
    onError: () => {
      /* control-plane 已统一提示 */
    },
  });

  const del = useMutation({
    mutationFn: (upstream: UpstreamRow) => controlPlane.upstreams.remove(upstream.id),
    onSuccess: () => {
      toast.success("上游渠道已删除");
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
      if (result.failed.length > 0) {
        parts.push(
          result.failed.length +
            " 个被拒绝：" +
            result.failed.map((item) => nameOf(item.id) + "（" + item.message + "）").join("；"),
        );
      }
      const description = parts.join("；");
      if (result.failed.length > 0)
        toast.warning(BATCH_LABEL[vars.action] + "部分完成", { description });
      else toast.success(BATCH_LABEL[vars.action] + "完成", { description });
      setSelected(new Set());
      setBatchDelete(false);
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
      cell: ({ row }) => {
        const item = row.original;
        return (
          <div>
            <div className="flex items-center gap-2">
              <Link
                to={"/upstreams/" + item.id}
                className="font-medium text-primary-text hover:underline"
                onClick={(event) => event.stopPropagation()}
              >
                {item.name}
              </Link>
              {!item.enabled ? <Badge tone="warning">已关闭</Badge> : null}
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
      meta: { width: "8rem" },
      cell: ({ row }) => (
        <Badge tone="info">
          {API_STYLE_LABELS[row.original.api_style] ?? row.original.api_style}
        </Badge>
      ),
    },
    {
      id: "keyCount",
      accessorKey: "key_count",
      header: "密钥数",
      enableSorting: false,
      meta: { numeric: true, width: "11rem" },
      cell: ({ row }) => {
        const keyCount = row.original.key_count ?? 0;
        if (keyCount > 0) return <span className="tnum text-2sm">{keyCount}</span>;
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
      cell: ({ row }) => <span className="tnum text-2sm">{row.original.model_count ?? 0}</span>,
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
                <Badge tone={probeStatus.tone}>{probeStatus.label}</Badge>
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
        // 操作列 = 最后一列 + 尾部冻结（DESIGN-AUDIT 四期 §2 / W5 D1）：align/sticky 由 lib/table-columns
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
              size="dense"
              disabled={toggle.isPending || !canWrite}
              onClick={() => toggle.mutate(item)}
            >
              {item.enabled ? "关闭" : "启用"}
            </ActionButton>
            {/* W5 ticket 07：列表行内「测试」只做快速跳转——串行测试搬进详情「路由与模型」，
                不再点一行就全局 pending 灰掉所有行。 */}
            <ActionButton
              action="testConnection"
              size="dense"
              title="打开该上游的「路由与模型」页签执行模型探测"
              onClick={() => navigate(upstreamRoutingHref(item.id))}
            >
              测试
            </ActionButton>
            <ActionButton action="edit" size="dense" onClick={() => openEditor(item)}>
              编辑
            </ActionButton>
            <ActionButton
              action="delete"
              size="dense"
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
    <div className="space-y-4">
      <PageHeader
        title="上游渠道"
        description="管理供应商连接、密钥与连通性；关闭或冷却会直接影响路由可用性。"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={status}
          onValueChange={(value) => {
            setStatus(value);
            setOffset(0);
          }}
        >
          <SelectTrigger className="w-28" aria-label="按状态筛选">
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
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {selected.size > 0 ? (
            <>
              <span className="text-2xs text-faint">
                已选 <span className="tnum font-medium text-title">{selected.size}</span>
              </span>
              <ActionButton
                action="enable"
                variant="outline"
                disabled={batch.isPending || !canWrite}
                onClick={() => batch.mutate({ ids: Array.from(selected), action: "enable" })}
              >
                批量启用
              </ActionButton>
              <ActionButton
                action="disable"
                variant="outline"
                disabled={batch.isPending || !canWrite}
                onClick={() => batch.mutate({ ids: Array.from(selected), action: "disable" })}
              >
                批量关闭
              </ActionButton>
              <ActionButton
                action="delete"
                disabled={batch.isPending || !canWrite}
                onClick={() => setBatchDelete(true)}
              >
                批量删除
              </ActionButton>
              <Button
                variant="ghost"
                size="sm"
                disabled={batch.isPending}
                onClick={() => setSelected(new Set())}
              >
                <ACTION_ICONS.clear className="h-3.5 w-3.5" /> 清除选择
              </Button>
            </>
          ) : null}
          <Button size="sm" disabled={!canWrite} onClick={() => navigate("/upstreams/new")}>
            <ACTION_ICONS.add className="h-3.5 w-3.5" /> 新建上游渠道
          </Button>
        </div>
      </div>

      {/* 裸表迁移到 DataTable（W4-A1）：列设置 + 持久化 + 内部滚动；分页/筛选行为保持不变 ——
          页面自持 search/status 筛选与 page/pageSize 状态，经 server 分页模式只下发当前页。 */}
      <DataTable
        columns={columns}
        data={rows}
        rowHeight="two-line"
        loading={q.isPending}
        error={q.isError ? (q.error as Error).message : null}
        onRetry={() => void q.refetch()}
        emptyText={noMatch ? "没有匹配的上游渠道" : "暂无上游渠道"}
        emptyDescription={
          noMatch
            ? "换个关键词，或清除筛选条件重试。"
            : "先建一个上游渠道：填连接地址、选协议风格（推荐自动探测）、登记第一把密钥。"
        }
        emptyAction={
          noMatch ? (
            <Button variant="outline" size="sm" onClick={clearFilters}>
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
        rowTone={upstreamRowTone}
        paging={{
          mode: "server",
          offset,
          pageSize,
          total,
          totalCapped,
          sort,
          sortableColumns: ["name", "created_at_ms", "updated_at_ms"],
          onSortChange: (next) => {
            setSort(next);
            setOffset(0);
          },
          search,
          onSearchChange: (value) => {
            setSearch(value);
            setOffset(0);
          },
          searchPlaceholder: "搜索上游标志、别名或接口地址",
          onOffsetChange: setOffset,
          onPageSizeChange: (size) => {
            setPageSize(size);
            setOffset(0);
          },
        }}
      />

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={"删除上游渠道 " + (deleting?.name ?? "") + "？"}
        description="连带删除该上游的全部密钥、上游模型与探测记录；被公开模型目标引用的上游会被拒绝删除。此操作不可逆。"
        confirmLabel="确认删除"
        destructive
        onConfirm={() => {
          if (deleting !== null) del.mutate(deleting);
        }}
      />

      {batchDelete ? (
        <BatchDeleteDialog
          count={selected.size}
          pending={batch.isPending}
          onConfirm={() => batch.mutate({ ids: Array.from(selected), action: "delete" })}
          onClose={() => setBatchDelete(false)}
        />
      ) : null}
    </div>
  );
}
