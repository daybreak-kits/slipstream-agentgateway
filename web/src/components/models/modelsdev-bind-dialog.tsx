import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ModelsDevCandidateOut, ModelsDevDraftOut } from "@/generated/contract";
import { controlPlane } from "@/lib/control-plane";
import { fmtInt } from "@/lib/format";
import { toast } from "@/lib/notify";
import { usePermissions } from "@/lib/permissions";
import { queryOptions } from "@/lib/query-options";
import { cn } from "@/lib/utils";

const SEARCH_DEBOUNCE_MS = 250;
/** 少于 2 个字符的查询会把 9k 行快照的噪声全带出来，直接不发请求。 */
const MIN_QUERY_LENGTH = 2;

function CandidateRow({
  candidate,
  selected,
  onSelect,
}: {
  candidate: ModelsDevCandidateOut;
  selected: boolean;
  onSelect: () => void;
}) {
  // A10：候选来自快照/接口，无成本权限或旧快照可能缺键或空串；缺值不冒充免费 0。
  const inputCost =
    typeof candidate.cost_input_usd === "string" && candidate.cost_input_usd.trim() !== ""
      ? candidate.cost_input_usd.trim()
      : null;
  const outputCost =
    typeof candidate.cost_output_usd === "string" && candidate.cost_output_usd.trim() !== ""
      ? candidate.cost_output_usd.trim()
      : null;
  return (
    // RED-02：整块候选卡用 Button 原语（ghost 变体）保留键盘 Enter/Space 与焦点样式，
    // 仅覆盖布局类还原多行卡片高度与左对齐。
    <Button
      type="button"
      variant="ghost"
      size="md"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "flex h-auto w-full shrink flex-col items-stretch justify-start gap-0 whitespace-normal rounded-md border px-2 py-1.5 text-left text-sm font-normal transition-colors",
        selected
          ? "border-primary bg-primary-soft"
          : "border-transparent hover:bg-surface-2",
      )}
    >
      <div className="flex items-center gap-2">
        <span
          className="min-w-0 flex-1 truncate font-mono text-2xs text-body"
          title={candidate.model}
        >
          {candidate.model}
        </span>
        <Badge tone="neutral">{candidate.provider}</Badge>
      </div>
      {candidate.name && candidate.name !== candidate.model ? (
        <div className="truncate text-2xs text-faint" title={candidate.name}>{candidate.name}</div>
      ) : null}
      <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-2xs text-faint tnum">
        <span>上下文 {fmtInt(candidate.max_input_tokens)}</span>
        <span>输出 {fmtInt(candidate.max_output_tokens)}</span>
        {inputCost !== null || outputCost !== null ? (
          <span>
            每 1M 入 {inputCost === null ? "-" : "$" + inputCost} / 出{" "}
            {outputCost === null ? "-" : "$" + outputCost}
          </span>
        ) : null}
        {candidate.tool_call ? <span>工具调用</span> : null}
        {candidate.reasoning ? <span>推理</span> : null}
      </div>
    </Button>
  );
}

/**
 * W11：手动指定 models.dev 条目。
 *
 * 厂商常把标准模型名改掉（如 nvidia/nemotron-3.5-embed-8b），按名称匹配必然未命中。
 * 这里只读本地快照做关键词搜索；选中后向只读预览接口取建议值，只填回父抽屉的本地草稿。
 * 不写绑定、不写参数/价格；只有用户在抽屉底栏点「保存」才随同一次 PATCH 提交。
 */
export function ModelsDevBindDialog({
  open,
  onOpenChange,
  modelId,
  initialQuery,
  currentProvider,
  currentModel,
  onPreview,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  modelId: string;
  /** 打开时预填的搜索词（通常是模型名的短名部分）。 */
  initialQuery: string;
  currentProvider?: string;
  currentModel?: string;
  /** 只接收预览建议；父组件合入未保存草稿，本弹窗不触发任何持久化。 */
  onPreview: (preview: ModelsDevDraftOut) => void;
}) {
  const { can } = usePermissions();
  const canCost = can("billing:cost");
  const [query, setQuery] = useState(initialQuery);
  const [debounced, setDebounced] = useState(initialQuery.trim());
  const [selected, setSelected] = useState<{ provider: string; model: string } | null>(null);

  // 每次打开都按最新预填词重置，避免沿用上次搜索/选择。
  useEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    setDebounced(initialQuery.trim());
    setSelected(null);
  }, [open, initialQuery]);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const searching = debounced.length >= MIN_QUERY_LENGTH;
  const candidates = useQuery({
    queryKey: ["modelsdev-candidates", debounced],
    queryFn: ({ signal }) =>
      controlPlane.models.searchModelsDevCandidates(debounced, { signal }),
    enabled: open && searching,
    retry: false,
    ...queryOptions.list(),
  });

  const preview = useMutation({
    mutationFn: (pick: { provider: string; model: string }) =>
      controlPlane.models.previewModelsDevDraft(modelId, pick),
    onSuccess: (result) => {
      onPreview(result);
      onOpenChange(false);
    },
    onError: (error: Error) =>
      toast.error("无法填入草稿", { description: error.message + "；服务端数据未改动。" }),
  });

  const items = candidates.data?.items ?? [];
  const snapshotMissing = candidates.data !== undefined && candidates.data.fetched_at_ms === 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>手动指定 models.dev 条目</DialogTitle>
          <DialogDescription>
            厂商常把标准模型名改掉，按名称匹配会未命中。搜索本地快照后选中正确条目：选择只会把绑定和可填参数、价格放入编辑抽屉的本地草稿，尚未生效；点抽屉底部「保存」后才写入，并供之后兑入与每日同步使用。已有值和你手改的内容不会被覆盖。
          </DialogDescription>
        </DialogHeader>

        <DialogBody>
          <div className="space-y-2">
            {currentProvider || currentModel ? (
            <p className="text-2xs text-faint">
              当前绑定：
              <span className="ml-1 font-mono text-body">
                {currentProvider || "?"} / {currentModel || "?"}
              </span>
            </p>
          ) : null}
          <div className="space-y-1">
            <Label htmlFor="modelsdev-bind-search">搜索 models.dev 快照</Label>
            <Input
              id="modelsdev-bind-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="如 nemotron-3.5 或 glm-4.6"
              autoComplete="off"
            />
          </div>
          <p className="text-2xs text-faint">
            只读本地快照、不联网；要刷新快照回模型页工具条点「同步 models.dev」。
          </p>
          {!canCost ? (
            <p id="modelsdev-bind-cost-reason" role="alert" className="text-2xs text-faint">
              读取 models.dev 的建议参数与进价需要成本查看权限；当前账号只能查看候选，不能填入草稿。
            </p>
          ) : null}

          {!searching ? (
            <p className="py-6 text-center text-2sm text-faint">
              输入至少 {MIN_QUERY_LENGTH} 个字符开始搜索
            </p>
          ) : snapshotMissing ? (
            <p className="py-6 text-center text-2sm text-faint">
              本地还没有 models.dev 快照：先回模型页工具条点「同步 models.dev」，再来搜索。
            </p>
          ) : candidates.isPending ? (
            <p className="py-6 text-center text-2sm text-faint">搜索中…</p>
          ) : candidates.isError ? (
            <div className="space-y-2 py-4 text-center text-2sm">
              <p className="text-danger-text">搜索失败：{candidates.error.message}</p>
              <Button variant="secondary" size="sm" onClick={() => void candidates.refetch()}>
                重试
              </Button>
            </div>
          ) : items.length === 0 ? (
            <p className="py-6 text-center text-2sm text-faint">
              没有匹配的条目：换个关键词，或去掉厂商前缀再搜。
            </p>
          ) : (
            <>
              <p className="text-2xs text-faint tnum">
                共 {candidates.data?.total ?? items.length} 条，显示前 {items.length} 条
              </p>
              <div className="space-y-1 rounded-md border border-border p-1.5">
                {items.map((candidate) => {
                  const key = candidate.provider + "\u0000" + candidate.model;
                  const isSelected =
                    selected?.provider === candidate.provider &&
                    selected?.model === candidate.model;
                  return (
                    <CandidateRow
                      key={key}
                      candidate={candidate}
                      selected={isSelected}
                      onSelect={() =>
                        setSelected({ provider: candidate.provider, model: candidate.model })
                      }
                    />
                  );
                })}
              </div>
            </>
          )}
          </div>
        </DialogBody>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            disabled={!canCost || selected === null || preview.isPending}
            title={!canCost ? "填入草稿会包含 models.dev 进价，需要成本查看权限。" : undefined}
            aria-describedby={!canCost ? "modelsdev-bind-cost-reason" : undefined}
            onClick={() => {
              if (canCost && selected !== null) preview.mutate(selected);
            }}
          >
            {preview.isPending ? "填入草稿中…" : "填入草稿"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
