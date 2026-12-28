import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Inbox, SearchX } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { StatusBadge } from "@/components/ui/status-badge";
import { controlPlane } from "@/lib/control-plane";
import { queryOptions } from "@/lib/query-options";
import { DISCOVER_UPSTREAM_REJECTED_NEXT, discoverFailureCopy } from "@/lib/upstream-discover";
import {
  announceSaveApplied,
  announceSaveFailed,
  announceSavePartial,
  saveFailureReason,
} from "@/lib/save-feedback";
import type { UpstreamImportResult } from "@/types";
import { API_STYLE_LABELS, MODEL_TYPE_OPTIONS } from "./shared";

/** 已登记模型核对：服务端分页每次 100 条，最多翻 20 页（防异常 total 导致死循环）。 */
const EXISTING_PAGE_SIZE = 100;
const EXISTING_MAX_PAGES = 20;
/** 导入按钮禁用原因的引用节点（红线 6 / 规范 7.5）。 */
const IMPORT_DISABLED_REASON_ID = "discover-import-disabled-reason";

/** 焦点仍停在弹窗默认落点（关闭按钮 / 弹窗容器 / body）时，视为用户尚未主动移动。 */
function isDefaultDialogFocus(el: Element | null): boolean {
  if (el === null || el === document.body) return true;
  if (!(el instanceof HTMLElement)) return false;
  if (el.getAttribute("role") === "dialog") return true;
  if (el.dataset.slot === "discover-dialog" || el.dataset.slot === "dialog-content") return true;
  return el.closest('[data-slot="dialog-close"]') !== null;
}

/** 获取上游模型弹窗：POST discover-models（协议风格用页面当前选择），勾选后 import-models。
 *  后端按已保存的上游地址探测，弹窗只在已保存上游可用（新建先保存，见编辑器页头）。
 *  每次打开都重新探测：关闭即卸载，live 档（staleTime 0 / gcTime 0 / refetchOnMount always）不留旧结果。 */
export function DiscoverModelsDialog({
  upstreamId,
  apiStyle,
  canImport,
  onClose,
}: {
  upstreamId: string;
  /** 页面当前草稿的协议风格（含 auto），随探测请求下发 */
  apiStyle: string;
  /** 导入会按已存快照自动兑入进价，需 billing:cost（upstreams:write 由页面入口保证）。 */
  canImport: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const discover = useQuery({
    queryKey: ["upstream-discover", upstreamId, apiStyle],
    queryFn: () => controlPlane.upstreams.discoverModels(upstreamId, { api_style: apiStyle }),
    ...queryOptions.live(),
    retry: false,
  });
  const existingQ = useQuery({
    queryKey: ["upstream-models", "discover-existing", upstreamId],
    queryFn: async () => {
      const names: string[] = [];
      let fetched = 0;
      for (let page = 0; page < EXISTING_MAX_PAGES; page += 1) {
        const result = await controlPlane.models.listUpstreamModels({
          pageSize: EXISTING_PAGE_SIZE,
          offset: page * EXISTING_PAGE_SIZE,
          filters: { upstream_id: upstreamId },
        });
        const items = result.items.filter((model) => model.upstream_id === upstreamId);
        names.push(...items.map((model) => model.name));
        fetched += result.items.length;
        if (result.items.length < EXISTING_PAGE_SIZE) break;
        if (fetched >= result.total) break;
      }
      return names;
    },
    ...queryOptions.live(),
  });

  const [modelType, setModelType] = useState("chat");
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [importResult, setImportResult] = useState<UpstreamImportResult | null>(null);
  const [importFailure, setImportFailure] = useState<string | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const initialFocusDoneRef = useRef(false);

  const models = useMemo(() => discover.data?.models ?? [], [discover.data]);
  const ok = discover.data?.status === "ok";
  const existingNames = useMemo(() => new Set(existingQ.data ?? []), [existingQ.data]);
  const visibleModels = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (needle === "") return models;
    return models.filter((name) => name.toLowerCase().includes(needle));
  }, [models, filter]);

  // 默认勾选尚未登记的模型；用户点过选择框后以用户选择为准（existingNames 晚到时仍会更新默认值）。
  const chosen = selected ?? new Set(models.filter((name) => !existingNames.has(name)));
  const visibleChosenCount = visibleModels.filter((name) => chosen.has(name)).length;
  const allVisibleChosen = visibleModels.length > 0 && visibleChosenCount === visibleModels.length;
  const someVisibleChosen = visibleChosenCount > 0;
  const hiddenChosenCount = chosen.size - visibleChosenCount;
  const filterActive = filter.trim() !== "";
  // 失败时一次算好「原因 + 下一步」，渲染里不再重复调用。
  const failure = discover.isError ? discoverFailureCopy(discover.error) : null;

  const latencyText =
    typeof discover.data?.latency_ms === "number" ? discover.data.latency_ms + " ms" : "- ms";
  const httpStatusText =
    typeof discover.data?.http_status === "number" && discover.data.http_status > 0
      ? String(discover.data.http_status)
      : "-";

  const importDisabled =
    !canImport || !ok || models.length === 0 || chosen.size === 0 || discover.isPending;
  const importDisabledReason = !canImport
    ? "当前账号没有成本查看权限：导入会按已存快照自动兑入进价，请联系管理员开通后再试。"
    : discover.isPending
      ? "正在请求上游，完成后再导入。"
      : discover.isError
        ? "获取上游模型失败，请先重试。"
        : !ok
          ? "上游连接失败，先按提示检查或重试。"
          : models.length === 0
            ? "上游没有返回任何模型，没有可导入的模型。"
            : chosen.size === 0
              ? "还没有勾选要导入的模型。"
              : "";

  const toggle = (name: string) => {
    const next = new Set(chosen);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setSelected(next);
  };

  const toggleAllVisible = () => {
    const next = new Set(chosen);
    if (allVisibleChosen) {
      for (const name of visibleModels) next.delete(name);
    } else {
      for (const name of visibleModels) next.add(name);
    }
    setSelected(next);
  };

  const importModels = useMutation({
    mutationFn: () =>
      controlPlane.upstreams.importModels(upstreamId, {
        names: models.filter((name) => chosen.has(name)),
        model_type: modelType,
      }),
    onSuccess: (result) => {
      const parts = ["新增 " + result.created.length + " 个"];
      if (result.skipped.length > 0) parts.push("已存在跳过 " + result.skipped.length + " 个");
      if (result.errors.length > 0) parts.push("未生效 " + result.errors.length + " 个");
      void qc.invalidateQueries({ queryKey: ["upstream-discover", upstreamId, apiStyle] });
      void qc.invalidateQueries({ queryKey: ["upstream-models"] });
      void qc.invalidateQueries({ queryKey: ["upstreams"] });
      void qc.invalidateQueries({ queryKey: ["upstream", upstreamId] });
      if (result.errors.length > 0) {
        announceSavePartial(parts.join(" · "));
        setImportResult(result);
        return;
      }
      announceSaveApplied(
        result.created.length === 0 && result.skipped.length > 0
          ? "未新增，所选模型均已存在：跳过 " + result.skipped.length + " 个"
          : parts.join(" · "),
      );
      onClose();
    },
    onError: (error) => {
      setImportFailure(saveFailureReason(error));
      announceSaveFailed(error);
    },
  });

  const submitImport = () => {
    setImportFailure(null);
    setImportResult(null);
    importModels.mutate();
  };

  // 首次焦点：列表就绪后，只有焦点还停在弹窗默认落点时才挪到过滤输入框，且只做一次。
  const focusReady = ok && models.length > 0;
  useEffect(() => {
    if (initialFocusDoneRef.current || !focusReady) return;
    initialFocusDoneRef.current = true;
    const input = filterInputRef.current;
    if (!input) return;
    if (!isDefaultDialogFocus(document.activeElement)) return;
    input.focus({ preventScroll: true });
  }, [focusReady]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="max-w-xl"
        data-slot="discover-dialog"
        onSubmit={() => {
          if (!importDisabled && !importModels.isPending) submitImport();
        }}
        submitDisabled={importDisabled || importModels.isPending}
      >
        <DialogHeader>
          <DialogTitle>获取上游模型</DialogTitle>
          <DialogDescription>
            调用上游的 models
            接口列出候选模型，勾选后统一登记；导入不自动配置价格。探测按本页当前协议风格执行。
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-3">
          {importFailure ? (
            <Alert variant="danger">
              <AlertTitle>导入失败</AlertTitle>
              <AlertDescription>
                {importFailure}。下一步：请稍后重试；若曾超时请刷新页面核对是否已写入。
              </AlertDescription>
            </Alert>
          ) : null}
          {importResult && importResult.errors.length > 0 ? (
            <Alert variant="danger">
              <AlertTitle>未生效 {importResult.errors.length} 个</AlertTitle>
              <AlertDescription>
                <ul className="space-y-1">
                  {importResult.errors.map((item, index) => (
                    <li key={item.name + "-" + index}>
                      {item.name}：{item.message}
                    </li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}

          {discover.isPending ? (
            <div
              role="status"
              aria-busy="true"
              aria-live="polite"
              className="flex min-h-64 flex-col gap-2"
            >
              <span className="flex items-center gap-1.5 text-2sm text-faint">
                <Spinner size="sm" label="正在请求上游" />
                正在请求上游…
              </span>
              {Array.from({ length: 5 }).map((_, index) => (
                <Skeleton key={index} className="h-8 w-full" />
              ))}
            </div>
          ) : discover.isError ? (
            <Alert variant="danger">
              <AlertDescription className="gap-2">
                <p>获取失败：{failure?.reason}</p>
                <p>下一步：{failure?.next}</p>
                <Button
                  variant="secondary"
                  loading={discover.isFetching}
                  loadingLabel="重试中…"
                  onClick={() => void discover.refetch()}
                >
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          ) : ok ? (
            <>
              <div className="flex flex-wrap items-center gap-3 text-2xs text-body">
                <StatusBadge tone="success">连接正常</StatusBadge>
                <span className="tnum">HTTP {httpStatusText}</span>
                <span className="tnum">{latencyText}</span>
                {discover.data?.protocol ? (
                  <span className="flex items-center gap-1">
                    已识别{" "}
                    <Badge tone="info">
                      {API_STYLE_LABELS[discover.data.protocol] ?? discover.data.protocol}
                    </Badge>
                  </span>
                ) : null}
                <span className="tnum">发现 {models.length} 个模型</span>
              </div>

              {models.length === 0 ? (
                <Empty
                  icon={Inbox}
                  title="上游连接正常，但没有返回任何模型"
                  description="上游 models 接口返回空列表；请检查上游配置（连接地址、密钥、协议风格）后重试。"
                  action={
                    <Button
                      variant="secondary"
                      loading={discover.isFetching}
                      loadingLabel="重试中…"
                      onClick={() => void discover.refetch()}
                    >
                      重试
                    </Button>
                  }
                  className="gap-2 px-4 py-6"
                />
              ) : (
                <div className="space-y-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="discover-model-type">导入类型</Label>
                      <Select value={modelType} onValueChange={setModelType}>
                        <SelectTrigger id="discover-model-type">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {MODEL_TYPE_OPTIONS.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="discover-filter">按模型名过滤</Label>
                      <Input
                        ref={filterInputRef}
                        id="discover-filter"
                        data-enter-ignore="true"
                        value={filter}
                        onChange={(event) => setFilter(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") event.stopPropagation();
                        }}
                        placeholder="输入模型名关键词"
                        autoComplete="off"
                      />
                    </div>
                  </div>

                  {existingQ.isPending ? (
                    <p role="status" className="flex items-center gap-1.5 text-2xs text-faint">
                      <Spinner size="sm" label="正在核对已登记模型" />
                      正在核对已登记模型…
                    </p>
                  ) : existingQ.isError ? (
                    <div
                      role="status"
                      className="flex flex-wrap items-center gap-2 text-2xs text-warning-text"
                    >
                      <span>已登记模型核对失败，「已添加」标记可能不完整。</span>
                      <Button
                        variant="ghost"
                        loading={existingQ.isFetching}
                        loadingLabel="重试中…"
                        onClick={() => void existingQ.refetch()}
                      >
                        重试
                      </Button>
                    </div>
                  ) : null}

                  <label
                    className="flex items-center gap-2 text-2sm text-body"
                    title={visibleModels.length === 0 ? "当前筛选没有可见模型" : undefined}
                  >
                    <Checkbox
                      checked={
                        allVisibleChosen ? true : someVisibleChosen ? "indeterminate" : false
                      }
                      disabled={visibleModels.length === 0}
                      onCheckedChange={toggleAllVisible}
                      aria-label={
                        visibleModels.length === 0
                          ? "全选可见模型（当前筛选没有可见模型）"
                          : "全选可见模型"
                      }
                      title={visibleModels.length === 0 ? "当前筛选没有可见模型" : undefined}
                    />
                    <span>
                      全选可见模型（已选 <span className="tnum">{chosen.size}</span> /{" "}
                      <span className="tnum">{models.length}</span>）
                    </span>
                  </label>

                  {filterActive && hiddenChosenCount > 0 ? (
                    <p className="text-2xs text-warning-text">
                      另有 <span className="tnum">{hiddenChosenCount}</span>{" "}
                      个已选模型被当前过滤隐藏，导入时会一并提交。
                    </p>
                  ) : null}

                  <div
                    data-slot="discover-dialog-list"
                    className="space-y-1 rounded-md border border-border p-2"
                  >
                    {visibleModels.length === 0 ? (
                      <Empty
                        icon={SearchX}
                        title={"没有匹配「" + filter.trim() + "」的模型"}
                        description="换个关键词，或清除筛选查看全部候选模型。"
                        action={
                          <Button variant="secondary" onClick={() => setFilter("")}>
                            清除筛选
                          </Button>
                        }
                        className="gap-2 px-4 py-6"
                      />
                    ) : (
                      visibleModels.map((name) => {
                        const added = existingNames.has(name);
                        return (
                          <label
                            key={name}
                            className="flex items-center gap-2 rounded px-1 py-1 text-2sm text-body transition-colors hover:bg-surface-2"
                          >
                            <Checkbox
                              checked={chosen.has(name)}
                              onCheckedChange={() => toggle(name)}
                              aria-label={"选择 " + name}
                            />
                            <span
                              className="tnum min-w-0 flex-1 truncate font-mono text-2xs"
                              title={name}
                            >
                              {name}
                            </span>
                            {added ? <Badge tone="neutral">已添加</Badge> : null}
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </>
          ) : (
            <Alert variant="danger">
              <AlertDescription className="gap-2">
                <div className="flex flex-wrap items-center gap-3 text-2xs">
                  <StatusBadge tone="danger">连接失败</StatusBadge>
                  <span className="tnum">HTTP {httpStatusText}</span>
                  <span className="tnum">{latencyText}</span>
                </div>
                {discover.data?.message ? <p>{discover.data.message}</p> : null}
                <p>下一步：{DISCOVER_UPSTREAM_REJECTED_NEXT}</p>
                <Button
                  variant="secondary"
                  loading={discover.isFetching}
                  loadingLabel="重试中…"
                  onClick={() => void discover.refetch()}
                >
                  重试
                </Button>
              </AlertDescription>
            </Alert>
          )}
        </DialogBody>

        <DialogFooter>
          {importDisabled ? (
            <span id={IMPORT_DISABLED_REASON_ID} className="text-2xs text-faint sm:mr-auto">
              {importDisabledReason}
            </span>
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
          <Button
            loading={importModels.isPending}
            loadingLabel="正在导入…"
            disabled={importDisabled}
            title={importDisabled ? importDisabledReason : undefined}
            aria-describedby={importDisabled ? IMPORT_DISABLED_REASON_ID : undefined}
            onClick={submitImport}
          >
            {"导入所选 " + chosen.size + " 个"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
