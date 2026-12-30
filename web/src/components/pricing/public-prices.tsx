import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HoverInfo } from "@/components/ui/hover-info";
import { DEFAULT_PAGE_SIZE } from "@/lib/page-size";
import { ResultCell } from "@/components/ui/table";
import { DataTable } from "@/components/data-table";
import { QueryStaleNotice } from "@/components/models/query-stale-notice";
import { MODEL_SORTABLE_COLUMNS } from "@/lib/table-columns";
import type { TableColumn } from "@/lib/table-columns";
import { UNIT_HINT } from "@/components/pricing/money";
import { usePublicPrices } from "@/components/pricing/queries";
import { controlPlane } from "@/lib/control-plane";
import { serverPaging, serverSortParam, type ServerSortState } from "@/lib/table-server";
import { fmtPriceAmount } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import type { PublicModel, PublicModelPrice } from "@/types";

const ROUTING_LABEL: Record<string, string> = {
  failover: "故障转移",
  weighted: "加权",
  conditional: "条件",
};

function reasonText(reason: string): string {
  if (reason === "weights_zero") return "权重为 0";
  if (reason === "no_priced_members") return "成员未定价";
  return "不可计算";
}

/** 只读派生段：公开模型售价 = 成员有效单价（成本 × 倍率）按权重加权平均（ADR-017）。 */
export function PublicPricesSection() {
  const { can, isPending: permissionsPending } = usePermissions();
  const canReadPublicModels = can("public_models:read");
  const canReadUpstreamModels = can("upstream_models:read");
  const canWritePublicModels = can("public_models:write");

  const [searchText, setSearchText] = useState("");
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [sort, setSort] = useState<ServerSortState | null>({
    columnId: "name",
    direction: "asc",
  });
  const sortParam = serverSortParam(sort);
  // 公开模型列表服务端分页（票 53）；售价表没有独立分页端点，用同一页模型的 id 查价。
  const modelsQuery = useQuery({
    queryKey: ["public-models", "pricing", searchText, offset, pageSize, sortParam],
    enabled: !permissionsPending && canReadPublicModels,
    placeholderData: keepPreviousData,
    queryFn: async () =>
      controlPlane.models.listPublicModels({
        pageSize,
        offset,
        ...(searchText.trim() === "" ? {} : { q: searchText.trim() }),
        ...(sortParam === undefined ? {} : { sort: sortParam }),
      }),
  });
  const pageModels = modelsQuery.data?.items ?? [];
  const pageModelIds = useMemo(() => pageModels.map((model) => model.id), [pageModels]);
  // W10 票44：公开模型售价属于公开模型读，不再要求 prices:read（成本缓存价才要）。
  // 票 53 后端补口：ids= 只取当前页模型的价格（信封 items），不再整包拉全量。
  const pricesQuery = usePublicPrices(!permissionsPending && canReadPublicModels, pageModelIds);
  const prices = useMemo(() => pricesQuery.data ?? [], [pricesQuery.data]);
  const priceByPublic = useMemo(() => {
    const map = new Map<string, PublicModelPrice>();
    for (const price of prices) map.set(price.public_model_id, price);
    return map;
  }, [prices]);
  const memberSummary = useMemo(() => {
    const map = new Map<string, PublicModel>();
    for (const model of pageModels) map.set(model.id, model);
    return map;
  }, [pageModels]);
  const rows = useMemo(
    () =>
      pageModels
        .map((model) => priceByPublic.get(model.id))
        .filter((price): price is PublicModelPrice => price !== undefined),
    [pageModels, priceByPublic],
  );
  const total = modelsQuery.data?.total ?? 0;
  const totalCapped = modelsQuery.data?.total_capped ?? false;

  const priceError =
    (modelsQuery.error instanceof Error
      ? modelsQuery.error.message
      : modelsQuery.error
        ? "公开模型加载失败"
        : null) ??
    (pricesQuery.error instanceof Error
      ? pricesQuery.error.message
      : pricesQuery.error
        ? "公开模型售价加载失败"
        : null);
  // RED-03：售价是第二段请求；模型占位数据切换后售价仍在途时必须保持加载态，不能渲染成「还没有公开模型」。
  const pricePendingForPage = pageModelIds.length > 0 && pricesQuery.isPending;
  const tableLoading = modelsQuery.isLoading || pricePendingForPage;
  // FB-13：刷新失败但仍有上一次成功行时保留旧行，改为表格上方「可能已过期」提示；无行时才显示错误态。
  const stalePriceError = priceError && rows.length > 0 ? priceError : null;
  const tableError = stalePriceError ? null : priceError;
  const missingPriceCount = pricesQuery.data ? pageModels.length - rows.length : 0;

  const columns: TableColumn<PublicModelPrice>[] = [
    {
      key: "name",
      label: "公开模型",
      sortable: true,
      sortValue: (price) => price.name,
      cell: (price) => (
        <div className="flex items-center gap-2">
          <span className="font-medium text-title">{price.name}</span>
          <Badge tone="info">{ROUTING_LABEL[price.routing_mode] ?? price.routing_mode}</Badge>
        </div>
      ),
    },
    {
      key: "price",
      label: "加权售价（入·出）",
      width: "9rem",
      header: (
        <span className="flex flex-col leading-tight">
          <span>加权售价（入·出）</span>
          <span className="font-normal text-faint">{UNIT_HINT}</span>
        </span>
      ),
      sortValue: (price) =>
        price.price_input_per_1m === null ? null : Number(price.price_input_per_1m),
      numeric: true,
      cell: (price) => (
        <div className="space-y-0.5">
          <div>
            <span className="mr-1.5 text-2xs text-faint">入</span>
            <span className={price.available ? "text-title" : "text-faint"}>
              {fmtPriceAmount(price.price_input_per_1m, price.currency)}
            </span>
          </div>
          <div>
            <span className="mr-1.5 text-2xs text-faint">出</span>
            <span className={price.available ? "text-title" : "text-faint"}>
              {fmtPriceAmount(price.price_output_per_1m, price.currency)}
            </span>
          </div>
        </div>
      ),
    },
    ...(canReadUpstreamModels
      ? [
          {
            key: "members",
            label: "成员构成",
            width: "16rem",
            cell: (price) => {
              const model = memberSummary.get(price.public_model_id);
              const summary = (model?.targets ?? [])
                .map(
                  (target) =>
                    target.upstream_model_name +
                    (target.weight != null && price.weight_basis === "weight"
                      ? " ×" + target.weight
                      : ""),
                )
                .join("、");
              return (
                <ResultCell
                  primary={
                    <HoverInfo
                      side="top"
                      align="start"
                      label="成员构成"
                      content={summary || "-"}
                    >
                      <span className="min-w-0 truncate text-body">{summary || "-"}</span>
                    </HoverInfo>
                  }
                  secondary={
                    price.priced_members +
                    "/" +
                    price.total_members +
                    " 已定价 · " +
                    (price.weight_basis === "weight" ? "按成员权重" : "等权")
                  }
                />
              );
            },
          } as TableColumn<PublicModelPrice>,
        ]
      : []),
    {
      key: "status",
      label: "状态",
      width: "7rem",
      cell: (price) =>
        price.available ? (
          <Badge tone="success">可计算</Badge>
        ) : (
          <Badge tone="warning">{reasonText(price.reason)}</Badge>
        ),
    },
  ];

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-title">公开模型售价</h2>
          <p className="mt-1 text-2xs text-faint">
            按成员加权平均派生，只读；结算以实际命中成员单价为准（ADR-017），公开模型不单独定价。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="neutral">公开模型 {total}</Badge>
          <span className="text-2xs text-faint">单位：{UNIT_HINT}</span>
        </div>
      </div>

      {stalePriceError ? (
        <QueryStaleNotice
          error={stalePriceError}
          what="公开模型售价"
          onRetry={() => {
            void modelsQuery.refetch();
            void pricesQuery.refetch();
          }}
        />
      ) : null}
      {missingPriceCount > 0 && !stalePriceError ? (
        <Alert variant="warning" data-slot="public-price-missing">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span>
              有 {missingPriceCount} 个公开模型未返回售价，已保留在列表外；这不是「还没有公开模型」。
            </span>
            <Button variant="secondary" size="sm" onClick={() => void pricesQuery.refetch()}>
              重新获取售价
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      <DataTable<PublicModelPrice>
        filterCount={searchText.trim() === "" ? 0 : 1}
        columns={columns}
        data={rows}
        rowHeight="two-line"
        loading={tableLoading}
        error={tableError}
        onRetry={() => {
          void modelsQuery.refetch();
          void pricesQuery.refetch();
        }}
        // 票 185：页面键保持 slipstream.cols.pricing.<段>，旧三段共用 map 走迁移（票 182）。
        storageKey="slipstream.cols.pricing.public"
        // 票 174：纵向滚动归页面容器（pricing-tab），表体不自滚。
        scroll="page"
        emptyText="还没有公开模型"
        emptyDescription="公开模型售价由成员上游价加权得出；先新建公开模型并选择成员，这里会自动出现。"
        emptyAction={
          canWritePublicModels ? (
            <Button variant="secondary" size="sm" asChild>
              <Link to="/models/public/new">新建公开模型</Link>
            </Button>
          ) : undefined
        }
        noMatch={{ title: "没有匹配的行" }}
        onClearFilters={() => {
          setSearchText("");
          setOffset(0);
        }}
        paging={serverPaging({
          offset,
          pageSize,
          total,
          totalCapped,
          sort,
          sortableColumns: [...MODEL_SORTABLE_COLUMNS],
          onSortChange: (next) => {
            setSort(next);
            setOffset(0);
          },
          search: searchText,
          onSearchChange: (value) => {
            setSearchText(value);
            setOffset(0);
          },
          searchPlaceholder: "搜索公开名",
          hasActiveFilters: searchText.trim() !== "",
          onOffsetChange: setOffset,
          onPageSizeChange: (size) => {
            setPageSize(size);
            setOffset(0);
          },
        })}
      />

    </section>
  );
}
