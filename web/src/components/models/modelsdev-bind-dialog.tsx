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
import type { AdoptModelsDevResult, ModelsDevCandidateOut } from "@/generated/contract";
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
    // 红线 2 例外（DESIGN.md 第 19 节已登记）：整块候选卡可点（多行内容 + 描边选中态），
    // Button 的固定高度与内边距会把卡片压成按钮盒并改变行高；语义是可选中的列表项。
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "w-full rounded-md border px-2 py-1.5 text-left transition-colors",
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
    </button>
  );
}

/**
 * W11：手动指定 models.dev 条目。
 *
 * 厂商常把标准模型名改掉（如 nvidia/nemotron-3.5-embed-8b），按名称匹配必然未命中。
 * 这里只读本地快照（不发网络请求）做关键词搜索，选中后把 (provider, model) 绑定到
 * 当前上游模型并立即兑入空键；之后的兑入（含每日同步）都优先用这条绑定。
 */
export function ModelsDevBindDialog({
  open,
  onOpenChange,
  modelId,
  initialQuery,
  currentProvider,
  currentModel,
  onBound,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  modelId: string;
  /** 打开时预填的搜索词（通常是模型名的短名部分）。 */
  initialQuery: string;
  currentProvider?: string;
  currentModel?: string;
  onBound: (result: AdoptModelsDevResult) => void;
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
    queryFn: () => controlPlane.models.searchModelsDevCandidates(debounced),
    enabled: open && searching,
    retry: false,
    ...queryOptions.list(),
  });

  const bind = useMutation({
    mutationFn: (pick: { provider: string; model: string }) =>
      controlPlane.models.bindModelsDev(modelId, pick),
    onSuccess: (result) => {
      onBound(result);
      onOpenChange(false);
    },
    onError: (error: Error) => toast.error("绑定失败", { description: error.message }),
  });

  const items = candidates.data?.items ?? [];
  const snapshotMissing = candidates.data !== undefined && candidates.data.fetched_at_ms === 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>手动指定 models.dev 条目</DialogTitle>
          <DialogDescription>
            厂商常把标准模型名改掉，按名称匹配会未命中。搜索本地快照后选中正确条目：绑定会保存到该模型，兑入（含每日同步）之后都用这条绑定，且只填空键、不覆盖手改值。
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
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索 models.dev 快照，如 nemotron-3.5 或 glm-4.6"
            aria-label="搜索 models.dev 条目"
            autoComplete="off"
          />
          <p className="text-2xs text-faint">
            只读本地快照、不联网；要刷新快照回模型页工具条点「同步 models.dev」。
          </p>
          {!canCost ? (
            <p id="modelsdev-bind-cost-reason" role="alert" className="text-2xs text-faint">
              绑定 models.dev 条目会写入进价，需要成本查看权限；当前账号只能查看候选，不能绑定。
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
            disabled={!canCost || selected === null || bind.isPending}
            title={!canCost ? "绑定 models.dev 条目会兑入进价，需要成本查看权限。" : undefined}
            aria-describedby={!canCost ? "modelsdev-bind-cost-reason" : undefined}
            onClick={() => {
              if (canCost && selected !== null) bind.mutate(selected);
            }}
          >
            {bind.isPending ? "绑定中…" : "绑定并兑入"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
