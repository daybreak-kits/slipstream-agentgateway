import { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/notify";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AsyncCombobox, type AsyncComboboxLoadArgs } from "@/components/ui/async-combobox";
import { useDialogDraftGuard } from "@/lib/use-dialog-draft-guard";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DEFAULT_PAGE_SIZE } from "@/lib/page-size";
import { ResultCell } from "@/components/ui/table";
import { DataTable } from "@/components/data-table";
import { QueryStaleNotice } from "@/components/models/query-stale-notice";
import { MODEL_SORTABLE_COLUMNS } from "@/lib/table-columns";
import type { TableColumn } from "@/lib/table-columns";
import { UNIT_HINT } from "@/components/pricing/money";
import { invalidatePricing, pricingKeys } from "@/components/pricing/queries";
import { repriceNote } from "@/lib/reprice";
import { controlPlane } from "@/lib/control-plane";
import { loadUpstreamModelLatest, reloadLatestRow } from "@/lib/control-plane/latest-row";
import { readCostFields } from "@/lib/pricing/cost-fields";
import { validateCostField } from "@/lib/pricing/rules";
import { pricingWriteErrorKind } from "@/lib/pricing/document";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { typeaheadQuery } from "@/lib/async-options";
import { serverPaging, serverSortParam, type ServerSortState } from "@/lib/table-server";
import { fmtPricePerM } from "@/lib/format";
import { usePermissions } from "@/lib/permissions";
import { SaveFeedback, refreshActiveQueriesOrThrow, useSaveFeedback } from "@/lib/save-feedback";
import type { ListEnvelope } from "@/lib/control-plane/types";
import type { UpstreamModel } from "@/types";

/** 缓存价候选：服务端搜索上游模型（票 53；每页 25 条，可翻下一页）。 */
async function loadModels({
  query,
  offset,
  signal,
}: AsyncComboboxLoadArgs): Promise<ListEnvelope<UpstreamModel>> {
  return controlPlane.models.listUpstreamModels(typeaheadQuery(query, offset), { signal });
}

function modelLabel(model: UpstreamModel): string {
  return model.name + (model.upstream_name ? " · " + model.upstream_name : "");
}

/**
 * 缓存价：cache_read_per_1m / cache_write_per_1m 是上游模型行上的现行成本字段，
 * 编辑走单行 PATCH；列表按服务端分页（票 53）。与上游模型抽屉「价格」区读写同一组字段。
 */
export function CachePricesSection() {
  const { can, isPending: permissionsPending } = usePermissions();
  const canReadPrices = can("prices:read");
  const canReadModels = can("upstream_models:read");
  const canWrite = can("upstream_models:write");
  const canCost = can("billing:cost");
  // 缓存读/写进价属于上游成本：无 billing:cost 时字段被后端整键裁剪，不能展示成「未配价」或开放编辑。
  const canEdit = canWrite && canCost;

  const [searchText, setSearchText] = useState("");
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [sort, setSort] = useState<ServerSortState | null>({
    columnId: "name",
    direction: "asc",
  });
  const sortParam = serverSortParam(sort);
  const modelsQuery = useQuery({
    queryKey: ["upstream-models", "cache-prices", searchText, offset, pageSize, sortParam],
    enabled: !permissionsPending && canReadModels && canReadPrices && canCost,
    placeholderData: keepPreviousData,
    queryFn: async () =>
      controlPlane.models.listUpstreamModels({
        pageSize,
        offset,
        ...(searchText.trim() === "" ? {} : { q: searchText.trim() }),
        ...(sortParam === undefined ? {} : { sort: sortParam }),
      }),
  });
  const rows = modelsQuery.data?.items ?? [];
  const total = modelsQuery.data?.total ?? 0;
  const totalCapped = modelsQuery.data?.total_capped ?? false;

  const [editing, setEditing] = useState<UpstreamModel | null>(null);
  const [creating, setCreating] = useState(false);

  const columns: TableColumn<UpstreamModel>[] = [
    {
      key: "model",
      label: "模型",
      sortable: true,
      sortKey: "name",
      cell: (model) => (
        <ResultCell
          primary={<span className="font-medium text-title">{model.name}</span>}
          secondary={model.upstream_name || "-"}
        />
      ),
    },
    {
      key: "cache_read",
      label: "缓存读取成本",
      width: "9.5rem",
      header: (
        <span className="flex flex-col leading-tight">
          <span>缓存读取成本</span>
          <span className="font-normal text-faint">{UNIT_HINT}</span>
        </span>
      ),
      numeric: true,
      cell: (model) => (
        <span className="text-body">{fmtPricePerM(readCostFields(model).cache_read_per_1m)}</span>
      ),
    },
    {
      key: "cache_write",
      label: "缓存写入成本",
      width: "9.5rem",
      header: (
        <span className="flex flex-col leading-tight">
          <span>缓存写入成本</span>
          <span className="font-normal text-faint">{UNIT_HINT}</span>
        </span>
      ),
      numeric: true,
      cell: (model) => (
        <span className="text-body">{fmtPricePerM(readCostFields(model).cache_write_per_1m)}</span>
      ),
    },
    {
      key: "actions",
      label: "操作",
      hideable: false,
      align: "right",
      sticky: "right",
      cell: (model) =>
        canEdit ? (
          <Button size="sm" variant="secondary" onClick={() => setEditing(model)}>
            编辑
          </Button>
        ) : (
          <span className="text-2xs text-faint">只读</span>
        ),
    },
  ];

  const error =
    modelsQuery.error instanceof Error
      ? modelsQuery.error.message
      : modelsQuery.error
        ? "缓存价加载失败"
        : null;

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-title">缓存价</h2>
          <p className="mt-1 text-2xs text-faint">
            缓存读 / 写单价挂在模型行（cache_read_per_1m /
            cache_write_per_1m），保存后新请求立即按新价计费；该模型尚未定价的待补价事件会按新价补算，已入账历史不重算；价目
            JSON 的导出与导入同样读写这两列。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="neutral">
            模型 {total}
            {totalCapped ? "+" : ""}
          </Badge>
          <span className="text-2xs text-faint">单位：{UNIT_HINT}</span>
          {canEdit ? (
            <Button size="sm" onClick={() => setCreating(true)}>
              设置缓存价
            </Button>
          ) : null}
        </div>
      </div>

      {!canCost ? (
        <p className="rounded-lg border border-border bg-surface px-3 py-2.5 text-2sm text-faint">
          当前账号没有成本查看权限：缓存读/写进价属于上游成本，后端不会返回这些字段；本段不展示缓存价，也不能新建或编辑。请联系管理员开通成本查看权限后再试。
        </p>
      ) : !canReadModels ? (
        <p className="rounded-lg border border-border bg-surface px-3 py-2.5 text-2sm text-faint">
          当前账号没有 <span className="font-medium text-body">upstream_models:read</span>{" "}
          权限，看不到缓存价。
        </p>
      ) : (
        <>
        {modelsQuery.isError && modelsQuery.data ? (
          <QueryStaleNotice error={modelsQuery.error} what="缓存价" onRetry={() => void modelsQuery.refetch()} />
        ) : null}
        <DataTable<UpstreamModel>
          filterCount={searchText.trim() === "" ? 0 : 1}
          columns={columns}
          data={rows}
          rowHeight="two-line"
          loading={modelsQuery.isLoading}
          error={modelsQuery.data ? null : error}
          onRetry={() => void modelsQuery.refetch()}
          // 票 185：页面键保持 slipstream.cols.pricing.<段>，旧三段共用 map 走迁移（票 182）。
          storageKey="slipstream.cols.pricing.cache"
          // 票 174：纵向滚动归页面容器（pricing-tab），表体不自滚。
          scroll="page"
          emptyText="还没有上游模型"
          emptyDescription="缓存价属于上游模型；先在「模型管理 › 上游模型」登记模型，再回来设置缓存读写价。"
          emptyAction={
            canEdit ? (
              <Button variant="secondary" size="sm" onClick={() => setCreating(true)}>
                设置缓存价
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
            searchPlaceholder: "搜索模型名或上游",
            hasActiveFilters: searchText.trim() !== "",
            onOffsetChange: setOffset,
            onPageSizeChange: (size) => {
              setPageSize(size);
              setOffset(0);
            },
          })}
        />
        </>
      )}

      {canEdit && editing ? (
        <CachePriceDialog model={editing} onClose={() => setEditing(null)} />
      ) : null}
      {canEdit && creating ? (
        <CachePriceDialog model={null} onClose={() => setCreating(false)} />
      ) : null}
    </section>
  );
}

/** 编辑/设置缓存价：写入模型行的缓存成本（USD / 1M 词元文本）。留空 = 不修改；清空请到上游模型抽屉。 */
function CachePriceDialog({
  model,
  onClose,
}: {
  model: UpstreamModel | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const canCost = can("billing:cost");
  const [picked, setPicked] = useState<UpstreamModel | null>(model);
  const [version, setVersion] = useState<number | undefined>(model?.version);
  const [latestRow, setLatestRow] = useState<UpstreamModel | null>(null);
  const [reloadingLatest, setReloadingLatest] = useState(false);
  const initialCost = readCostFields(model);
  const [read, setRead] = useState(initialCost.cache_read_per_1m ?? "");
  const [write, setWrite] = useState(initialCost.cache_write_per_1m ?? "");
  const readCheck = validateCostField(read, "缓存读取成本");
  const writeCheck = validateCostField(write, "缓存写入成本");
  const invalidReasons = [readCheck.error, writeCheck.error].filter(
    (reason): reason is string => reason !== null,
  );
  const nothingFilled = read.trim() === "" && write.trim() === "";
  const invalid = invalidReasons.length > 0;
  const target = model ?? picked;
  const shownRow = latestRow ?? model;
  const canSubmit = canCost && !invalid && !nothingFilled && target !== null;

  const guard = useDialogDraftGuard({
    dirty: !nothingFilled || (model === null && picked !== null),
    onClose,
    description: "弹窗内已填的缓存价不会写入，关闭后将丢失。",
  });

  const save = useMutation({
    mutationFn: async () => {
      if (target === null) throw new Error("先选择上游模型");
      if (invalid) throw new Error("先修正缓存价校验问题：" + invalidReasons.join("；"));
      if (nothingFilled) throw new Error("至少填写读价或写价其中一项");
      const body: Record<string, string | null | number> = {};
      if (read.trim() !== "") body.cache_read_per_1m = read.trim();
      if (write.trim() !== "") body.cache_write_per_1m = write.trim();
      const current = version ?? target.version;
      if (current !== undefined) body.version = current;
      return controlPlane.models.updateUpstreamModel(target.id, body);
    },
    onSuccess: async (row) => {
      const note = repriceNote(row.reprice);
      toast.success("缓存价已保存", {
        description:
          "已写入模型行；新请求立即按新价计费；该模型尚未定价的待补价事件会按新价补算，已入账历史不重算" +
          (note === null ? "" : "；" + note),
      });
      await invalidatePricing(queryClient);
      onClose();
    },
  });

  const feedback = useSaveFeedback(save);
  const needsRecheck = pricingWriteErrorKind(save.error) === "uncertain";

  /** 结果不确定：重新读取服务端现行价与版本；草稿原样保留，刷新失败则保持锁定。 */
  const verifyCachePrice = async () => {
    if (target === null) throw new Error("先选择要核对的模型");
    await refreshActiveQueriesOrThrow(queryClient, Object.values(pricingKeys));
    await reloadLatestRow(
      () => loadUpstreamModelLatest(target.id),
      (row) => {
        setLatestRow(row);
        setVersion(row.version);
        if (model === null) setPicked(row);
      },
    );
  };

  /** 保存失败带「重试」动作（规范 10.2）：重试即重新提交同一份草稿。 */
  const saveWithRetry = (): void => {
    if (!canSubmit || save.isPending || feedback.locked) return;
    save.mutate(undefined, {
      onError: (error: Error) => {
        // 结果不确定不能报成“保存失败”或直接给重试；由 SaveFeedback 保留提示与核对入口。
        if (pricingWriteErrorKind(error) === "uncertain") return;
        toast.error("保存失败", {
          description: error.message,
          action: { label: "重试", onClick: () => saveWithRetry() },
        });
      },
    });
  };

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) guard.requestClose();
        }}
      >
        <DialogContent
          className="max-w-md"
          onSubmit={() => saveWithRetry()}
          submitDisabled={!canSubmit || save.isPending || feedback.locked}
        >
          <DialogHeader>
            <DialogTitle>{model ? "编辑缓存价 · " + model.name : "设置缓存价"}</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-4">
            {model === null ? (
              <label className="space-y-1">
                <span className="text-2xs text-faint">上游模型</span>
                <AsyncCombobox<UpstreamModel>
                  value={picked?.id ?? ""}
                  onChange={() => {
                    // 选中项通过 onSelectItem 回填完整行；onChange 只作为受控协议占位。
                  }}
                  onSelectItem={(row) => {
                    setPicked(row);
                    setLatestRow(null);
                    setVersion(row.version);
                  }}
                  load={loadModels}
                  getValue={(row) => row.id}
                  getLabel={modelLabel}
                  disabled={feedback.locked || save.isPending}
                  placeholder="搜索并选择上游模型"
                  searchPlaceholder="搜索上游模型名或上游渠道"
                  emptyText="没有匹配的上游模型"
                />
              </label>
            ) : null}
            {shownRow !== null ? (
              <p className="text-2xs text-faint">
                {latestRow !== null ? "服务端现价（已重新读取）" : "现价"}：读{" "}
                {fmtPricePerM(readCostFields(shownRow).cache_read_per_1m)} · 写{" "}
                {fmtPricePerM(readCostFields(shownRow).cache_write_per_1m)}
              </p>
            ) : null}
            {needsRecheck ? (
              <div className="space-y-1.5" data-slot="cache-price-save-recheck">
                <p className="text-2sm text-warning-text">
                  {"这次保存可能已写入「" +
                    (target?.name ?? "该模型") +
                    "」；填写的缓存价仍保留。请先刷新核对服务端现价与版本，完成前不能再次保存。"}
                </p>
                <SaveFeedback feedback={feedback} onReload={verifyCachePrice} />
              </div>
            ) : null}
            <ConflictNotice
              error={save.error}
              reloading={reloadingLatest}
              onReload={() => {
                if (target === null) return;
                setReloadingLatest(true);
                void reloadLatestRow(
                  () => loadUpstreamModelLatest(target.id),
                  (row) => {
                    setPicked(row);
                    setLatestRow(row);
                    setVersion(row.version);
                    save.reset();
                  },
                ).finally(() => setReloadingLatest(false));
              }}
            />
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-2xs text-faint">缓存读取成本 / 1M</span>
                <Input
                  value={read}
                  onChange={(event) => setRead(event.target.value)}
                  placeholder={model ? "留空不改" : "留空不创建"}
                  inputMode="decimal"
                  aria-label="缓存读取成本 / 1M"
                  disabled={!canCost}
                  aria-invalid={readCheck.error !== null || undefined}
                  aria-describedby={readCheck.error !== null ? "cache-read-price-error" : undefined}
                  className="tabular-nums"
                />
                {readCheck.error !== null ? (
                  <span
                    id="cache-read-price-error"
                    role="alert"
                    className="text-2xs text-danger-text"
                  >
                    {readCheck.error}
                  </span>
                ) : null}
              </label>
              <label className="space-y-1">
                <span className="text-2xs text-faint">缓存写入成本 / 1M</span>
                <Input
                  value={write}
                  onChange={(event) => setWrite(event.target.value)}
                  placeholder={model ? "留空不改" : "留空不创建"}
                  inputMode="decimal"
                  aria-label="缓存写入成本 / 1M"
                  disabled={!canCost}
                  aria-invalid={writeCheck.error !== null || undefined}
                  aria-describedby={
                    writeCheck.error !== null ? "cache-write-price-error" : undefined
                  }
                  className="tabular-nums"
                />
                {writeCheck.error !== null ? (
                  <span
                    id="cache-write-price-error"
                    role="alert"
                    className="text-2xs text-danger-text"
                  >
                    {writeCheck.error}
                  </span>
                ) : null}
              </label>
            </div>
            <p className="text-2xs text-faint">
              单位：{UNIT_HINT}。留空的字段保持原值；保存后新请求立即按新价计费，该模型尚未定价的待补价事件会按新价补算，已入账历史不重算。清空某桶缓存成本请到「上游模型」抽屉的「价格」区。
            </p>
            {!canCost ? (
              <p role="alert" className="text-2xs text-faint">
                保存缓存价需要成本查看权限；当前账号只能查看，不能写入。
              </p>
            ) : nothingFilled ? (
              <p className="text-2xs text-faint">至少填写读价或写价其中一项，保存按钮才可用。</p>
            ) : invalid ? (
              <p role="alert" className="text-2xs text-danger-text">
                修正上方标红的字段后，保存按钮才可用。
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="secondary" onClick={guard.requestClose}>
              取消
            </Button>
            <Button
              onClick={() => saveWithRetry()}
              loading={save.isPending}
              loadingLabel="保存中…"
              disabled={!canSubmit || feedback.locked}
              title={invalid ? invalidReasons.join("；") : undefined}
            >
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {guard.confirmNode}
    </>
  );
}
