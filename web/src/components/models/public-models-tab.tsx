import { useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/notify";
import { queryOptions } from "@/lib/query-options";
import { useNavigate } from "react-router-dom";
import { announceSaveApplied, announceSaveFailed } from "@/lib/save-feedback";
import {
  coolingUntil,
  modelRowTone,
  modelStatusKind,
  useAvailabilityMutation,
  useBatchMutation,
} from "@/components/models/availability";
import { asRoutingMode, ROUTING_LABELS } from "@/components/models/model-vocab";
import { usePublicPrices } from "@/components/pricing/queries";
import { ModelsTable, type ModelColumn } from "@/components/models/table";
import { ActionButton } from "@/components/ui/action-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { HoverInfo } from "@/components/ui/hover-info";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { StatusIcon } from "@/components/ui/status-icon";
import { controlPlane } from "@/lib/control-plane";
import { serverSortParam, type ServerSortState } from "@/lib/table-server";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import { fmtInt, fmtPriceAmount } from "@/lib/format";
import { ACTION_ICONS } from "@/lib/icons";
import { usePermissions } from "@/lib/permissions";
import type { PublicModel, PublicModelPrice } from "@/types";

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("已复制");
  } catch {
    toast.error("复制失败", { description: "浏览器拒绝了剪贴板访问" });
  }
}

export function PublicModelsTab() {
  const { can } = usePermissions();
  const canWrite = can("public_models:write");
  const canReadUpstreamModels = can("upstream_models:read");
  // 新建公开模型要挑成员，必须能读上游模型清单；客户/只读角色不出现该入口。
  const canCreate = canWrite && canReadUpstreamModels;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZE_OPTIONS[0]);
  const [sort, setSort] = useState<ServerSortState | null>(null);
  const sortParam = serverSortParam(sort);
  // 服务端列表（票 53）：搜索/排序/翻页走请求，返回当前页与总数。
  const q = useQuery({
    queryKey: ["public-models", search, offset, pageSize, sortParam],
    placeholderData: keepPreviousData,
    ...queryOptions.poll("standard", "list"),
    queryFn: async () =>
      controlPlane.models.listPublicModels({
        pageSize,
        offset,
        ...(search.trim() === "" ? {} : { q: search.trim() }),
        ...(sortParam === undefined ? {} : { sort: sortParam }),
      }),
  });
  const rows = q.data?.items ?? [];
  // 公开模型售价按公开模型读权限开放（与 /api/v1/prices/public-models 同键）；
  // 票 53 后端补口：只按当前页 id 取价，不再整包拉全量。
  const qPrices = usePublicPrices(
    can("public_models:read"),
    rows.map((row) => row.id),
  );
  const priceByPublic = useMemo(() => {
    const map = new Map<string, PublicModelPrice>();
    for (const price of qPrices.data ?? []) map.set(price.public_model_id, price);
    return map;
  }, [qPrices.data]);
  const availability = useAvailabilityMutation("public");
  const batch = useBatchMutation("public");

  const [selected, setSelected] = useState<Set<string>>(new Set());

  const total = q.data?.total ?? 0;
  const totalCapped = q.data?.total_capped ?? false;

  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const someSelected = selected.size > 0 && !allSelected;
  const toggleRow = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(rows.map((row) => row.id)));

  const del = useMutation({
    mutationFn: (id: string) => controlPlane.models.removePublicModel(id),
    onSuccess: () => {
      announceSaveApplied("公开模型已删除，已从列表和基座网关移除");
      void qc.invalidateQueries({ queryKey: ["public-models"] });
    },
    onError: (error) => announceSaveFailed(error),
  });

  const openEditor = (row: PublicModel) => navigate("/models/public/" + row.id);

  const selectColumn: ModelColumn<PublicModel> = {
    key: "select",
    label: "选择",
    hideable: false,
    width: "2.5rem",
    header: (
      <Checkbox
        checked={allSelected ? true : someSelected ? "indeterminate" : false}
        onCheckedChange={() => toggleAll()}
        aria-label="全选当前列表"
      />
    ),
    cell: (row) => (
      <Checkbox
        checked={selected.has(row.id)}
        onCheckedChange={() => toggleRow(row.id)}
        aria-label={"选择 " + row.name}
      />
    ),
  };

  const columns: ModelColumn<PublicModel>[] = [
    ...(canWrite ? [selectColumn] : []),
    {
      key: "name",
      label: "公开模型",
      sortable: true,
      cell: (row) => (
        <div className="min-w-0">
          {/* W7 t10：与上游模型同一口径——关闭的公开模型在名字旁出状态图标。 */}
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className="tnum min-w-0 max-w-56 truncate font-medium text-title"
              title={row.name}
            >
              {row.name}
            </span>
            {row.auto_generated ? (
              <Badge tone="neutral" className="shrink-0">
                自动
              </Badge>
            ) : null}
            <StatusIcon kind={modelStatusKind(row)} cooldownUntilMs={coolingUntil(row)} />
          </div>
          <div className="truncate text-2xs text-faint" title={row.note || undefined}>
            {row.note || "-"}
          </div>
        </div>
      ),
    },
    {
      key: "routing",
      label: "策略",
      // W8 票06：列里只留徽章；长解释进统一悬浮详情（hover/键盘/触屏三路可读），
      // 不再用第二行说明撑高表格行。
      cell: (row) => {
        const routing = ROUTING_LABELS[asRoutingMode(row.routing_mode)];
        return (
          <HoverInfo
            side="top"
            align="start"
            label={"策略说明：" + routing.label}
            content={
              <div className="space-y-1">
                <div className="font-medium">{routing.label}</div>
                <div>{routing.desc}</div>
              </div>
            }
          >
            <Badge tone="primary">{routing.label}</Badge>
          </HoverInfo>
        );
      },
    },
    {
      key: "price",
      label: "售价（入 / 出）",
      width: "11rem",
      numeric: true,
      className: "whitespace-nowrap",
      // W10 票44：售价来自公开模型派生价（public_models:read），不暴露成本/毛利。
      cell: (row) => {
        const price = priceByPublic.get(row.id);
        if (!price || !price.available) return <span className="text-faint">-</span>;
        return (
          <div className="space-y-0.5 text-2sm">
            <div>
              <span className="mr-1.5 text-2xs text-faint">入</span>
              {fmtPriceAmount(price.price_input_per_1m, price.currency)}
            </div>
            <div>
              <span className="mr-1.5 text-2xs text-faint">出</span>
              {fmtPriceAmount(price.price_output_per_1m, price.currency)}
            </div>
          </div>
        );
      },
    },
    ...(canReadUpstreamModels
      ? [
          {
            key: "members",
            label: "成员",
            numeric: true,
            // 只显示计数；点击图标查看成员明细，避免长模型名把列撑开。
            cell: (row) => {
              const targets = row.targets ?? [];
              // 票 53：成员数用后端返回的 target_count，不用当前页 targets 的长度兜底。
              const count = row.target_count ?? 0;
              return (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 gap-1 px-1.5"
                      aria-label={"查看 " + row.name + " 的成员"}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <ACTION_ICONS.members className="h-3.5 w-3.5" aria-hidden="true" />
                      <span className="tnum">{fmtInt(count)}</span>
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="end"
                    className="w-80"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <div className="mb-2 text-2sm font-medium text-title">成员 · {count}</div>
                    {targets.length === 0 ? (
                      <p className="text-2xs text-faint">暂无成员</p>
                    ) : (
                      <ul className="space-y-1.5">
                        {targets.map((target) => (
                          <li
                            key={target.id}
                            className="flex items-baseline justify-between gap-3 text-2sm"
                          >
                            <span
                              className="min-w-0 truncate text-body"
                              title={target.upstream_model_name || target.upstream_model_id}
                            >
                              {target.upstream_model_name || target.upstream_model_id}
                            </span>
                            <span className="shrink-0 text-2xs text-faint">
                              优先级 <span className="tnum">{target.priority}</span>
                              {target.weight ? (
                                <>
                                  {" "}
                                  · 权重 <span className="tnum">{target.weight}</span>
                                </>
                              ) : null}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </PopoverContent>
                </Popover>
              );
            },
          } as ModelColumn<PublicModel>,
        ]
      : []),
    ...(canWrite
      ? [
          {
            key: "actions",
            label: "操作",
            // 操作列 = 最后一列 + 尾部冻结（W5 D1）：sticky 由 lib/table-columns 同时上 th 与 td。
            sticky: "right",
            hideable: false,
            // 复制公开名（图标+短词）+ 编辑/关闭|启用/删除，列宽按按钮数固定。
            cell: (row: PublicModel) => (
              <div className="flex gap-1">
                <ActionButton
                  action="copy"
                  size="dense"
                  aria-label={"复制公开名 " + row.name}
                  title="复制公开名"
                  onClick={() => void copyText(row.name)}
                >
                  复制
                </ActionButton>
                {/* ADR-025：编辑+成员合并为整页编辑器入口；新建打开同一个整页编辑器。 */}
                <ActionButton action="edit" size="dense" onClick={() => openEditor(row)}>
                  编辑
                </ActionButton>
                {row.enabled ? (
                  <ActionButton
                    action="disable"
                    size="dense"
                    onClick={() =>
                      availability.mutate({
                        id: row.id,
                        action: "disable",
                        ...(row.version !== undefined ? { version: row.version } : {}),
                      })
                    }
                  >
                    关闭
                  </ActionButton>
                ) : (
                  <ActionButton
                    action="enable"
                    size="dense"
                    onClick={() =>
                      availability.mutate({
                        id: row.id,
                        action: "enable",
                        ...(row.version !== undefined ? { version: row.version } : {}),
                      })
                    }
                  >
                    启用
                  </ActionButton>
                )}
                <ActionButton action="delete" size="dense" onClick={() => del.mutate(row.id)}>
                  删除
                </ActionButton>
              </div>
            ),
          } as ModelColumn<PublicModel>,
        ]
      : []),
  ];

  const runBatch = (action: "enable" | "disable" | "delete") => {
    // W10 乙-8：勾选只在成功后清。批量删除是整批成败，被拒时（409）勾选留着，
    // 操作者去掉删不掉的那几行再提交；批量启停与冷却仍逐条，失败时同样留下勾选。
    batch.mutate(
      { ids: Array.from(selected), action },
      { onSuccess: () => setSelected(new Set()) },
    );
  };

  const toolbarEnd = canWrite ? (
    <>
      {selected.size > 0 ? (
        <>
          <span className="text-2xs text-faint">
            已选 <span className="tnum font-medium text-title">{selected.size}</span>
          </span>
          <ActionButton
            action="enable"
            variant="outline"
            disabled={batch.isPending}
            onClick={() => runBatch("enable")}
          >
            批量启用
          </ActionButton>
          <ActionButton
            action="disable"
            variant="outline"
            disabled={batch.isPending}
            onClick={() => runBatch("disable")}
          >
            批量关闭
          </ActionButton>
          <ActionButton
            action="delete"
            disabled={batch.isPending}
            onClick={() => runBatch("delete")}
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
      {canCreate ? (
        <Button size="sm" onClick={() => navigate("/models/public/new")}>
          <ACTION_ICONS.add className="h-3.5 w-3.5" /> 新建公开模型
        </Button>
      ) : null}
    </>
  ) : null;

  return (
    <div className="space-y-3">
      <p className="text-2xs text-faint">
        公开模型是运营对外发放的别名：策略 + 成员（priority / weight）+
        启停。可用性措施（冷却/周期）只作用于上游模型（ADR-025），行内「编辑」进入整页编辑器合并维护成员。
      </p>
      <ModelsTable<PublicModel>
        columns={columns}
        rows={rows}
        rowHeight="two-line"
        totalCount={total}
        loading={q.isPending}
        error={q.isError ? (q.error as Error).message : null}
        onRetry={() => void q.refetch()}
        // W6 ticket 10：公开模型只有启停（ADR-025），关闭行微灰。
        rowTone={modelRowTone}
        storageKey="slipstream.cols.models"
        tabKey="public"
        searchText={search}
        onSearchChange={setSearch}
        searchPlaceholder="搜索公开名或备注"
        toolbarEnd={toolbarEnd}
        emptyText="还没有公开模型"
        emptyDescription="公开模型是对外发放的别名，由上游模型组成并配价；先在「上游模型」页登记模型，再新建公开模型。"
        emptyAction={
          canCreate ? (
            <Button variant="outline" size="sm" onClick={() => navigate("/models/public/new")}>
              新建公开模型
            </Button>
          ) : undefined
        }
        onClearFilters={() => {
          setSearch("");
          setOffset(0);
        }}
        onRowClick={canWrite ? openEditor : undefined}
        server={{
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
          searchPlaceholder: "搜索公开名或备注",
          hasActiveFilters: search.trim() !== "",
          onOffsetChange: setOffset,
          onPageSizeChange: (size) => {
            setPageSize(size);
            setOffset(0);
          },
        }}
      />
    </div>
  );
}
