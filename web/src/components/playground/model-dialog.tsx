import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Check, SearchX } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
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
import { Skeleton } from "@/components/ui/skeleton";
import { chatParams } from "@/lib/chat";
import type { ChatModelLoader, ReasoningLevel } from "@/lib/chat";
import { filterChatModels, locateCurrentChatModel } from "@/lib/chat/models";
import { errorMessage, isAbortError } from "@/lib/control-plane/errors";
import type { MyModelOut, PublicModel } from "@/types";

export interface ModelDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 打开弹窗时一次加载全部启用的公开模型候选（本地筛选，无分页）。 */
  load: ChatModelLoader;
  value: string;
  onSelect: (name: string) => void;
  thinkingMode: ReasoningLevel;
  onThinkingModeChange: (mode: ReasoningLevel) => void;
  /** 票18：当前模型的参数合集；档位按声明收敛，非 chat 模型不显示档位行。 */
  modelInfo?: MyModelOut | null;
}

type ListState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; items: PublicModel[] };

type CurrentState =
  | { status: "empty" }
  | { status: "loading" }
  | { status: "ready"; item: PublicModel; matches: number }
  | { status: "missing" }
  | { status: "error"; message: string };

/**
 * 选择公开模型（票 53 → 票 207 → 去分页）：列表内联回弹窗，打开时一次加载全部启用
 * 的公开模型，搜索框对已加载候选做本地即时筛选；列表区固定高度、内部滚动，弹窗本体
 * 不滚。当前模型行固定在列表上方，在已加载候选里按模型名精确等值查找并展示目标数
 * （服务端已内联 target_count），不再依赖旧形态的回填状态。
 */
export function ModelDialog({
  open,
  onOpenChange,
  load,
  value,
  onSelect,
  thinkingMode,
  onThinkingModeChange,
  modelInfo,
}: ModelDialogProps) {
  const [searchText, setSearchText] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const [listState, setListState] = useState<ListState>({ status: "loading" });

  const showThinking = chatParams.isChatModel(modelInfo);
  const thinkingLevels = chatParams.thinkingOptions(modelInfo?.parameters.reasoning_levels);
  const thinkingLabel = chatParams.thinkingLabel(thinkingMode);
  const keyword = searchText.trim();
  const visibleItems =
    listState.status === "ready" ? filterChatModels(listState.items, searchText) : [];

  const currentLookup =
    listState.status === "ready"
      ? locateCurrentChatModel(listState.items, value)
      : { item: null, matches: 0 };
  const currentState: CurrentState =
    value.trim() === ""
      ? { status: "empty" }
      : listState.status === "loading"
        ? { status: "loading" }
        : listState.status === "error"
          ? { status: "error", message: listState.message }
          : currentLookup.item
            ? { status: "ready", item: currentLookup.item, matches: currentLookup.matches }
            : { status: "missing" };

  // 关闭时把搜索恢复到初始状态；下次打开重新加载全部候选。
  useEffect(() => {
    if (open) return;
    setSearchText("");
    setListState({ status: "loading" });
  }, [open]);

  // 候选列表：打开时一次加载全部启用的公开模型，加载、空、错误、正常四态各自呈现。
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setListState({ status: "loading" });
    void (async () => {
      try {
        const items = await load({ signal: controller.signal });
        if (controller.signal.aborted) return;
        setListState({ status: "ready", items });
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) return;
        setListState({
          status: "error",
          message: errorMessage(error) || "服务返回了未说明的错误",
        });
      }
    })();
    return () => controller.abort();
  }, [open, load, reloadToken]);

  const clearSearch = () => {
    setSearchText("");
  };

  const retryList = () => {
    setListState({ status: "loading" });
    setReloadToken((token) => token + 1);
  };

  const choose = (name: string) => {
    if (name === "") return;
    onSelect(name);
    onOpenChange(false);
  };

  const badgeText = (() => {
    if (value.trim() === "") return "未选择";
    if (currentState.status === "loading") return "查询中…";
    if (currentState.status === "ready") {
      return (currentState.item.target_count ?? 0) + " 个目标";
    }
    if (currentState.status === "missing") return "不在候选里";
    if (currentState.status === "error") return "查询失败";
    return "查询中…";
  })();

  const badgeTone =
    currentState.status === "missing" || currentState.status === "error" ? "warning" : "neutral";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(30rem,calc(100vw-2rem))]">
        <DialogHeader>
          <DialogTitle className="text-sm">选择公开模型</DialogTitle>
          <DialogDescription className="text-2xs leading-relaxed">
            输入模型名即时筛选（已加载全部启用的公开模型，无分页）；列表固定高度，可在弹窗内滚动查找。
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="space-y-3 pb-4">
        <div
          data-slot="model-dialog-current"
          className="flex items-start justify-between gap-3 rounded-md border border-border bg-surface-2 px-3 py-2"
        >
          <div className="min-w-0 space-y-0.5">
            <p className="text-2xs text-faint">当前模型</p>
            <p className="truncate text-sm font-medium text-title">
              <span data-slot="model-dialog-current-name">{value || "未选择模型"}</span>
            </p>
            {currentState.status === "missing" ? (
              <p data-slot="model-dialog-current-missing" className="text-2xs text-warning-text">
                当前模型不在候选里（可能已关闭或已删除）
              </p>
            ) : null}
            {currentState.status === "ready" && currentState.matches > 1 ? (
              <p data-slot="model-dialog-current-multiple" className="text-2xs text-warning-text">
                同名模型有 {currentState.matches} 条，已取第一条
              </p>
            ) : null}
            {currentState.status === "error" ? (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-danger-text">
                <span>
                  当前模型信息查询失败：{currentState.message}。请检查网络后重试。
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1.5 text-2xs"
                  onClick={retryList}
                >
                  重试
                </Button>
              </div>
            ) : null}
          </div>
          <Badge data-slot="model-dialog-badge" tone={badgeTone} className="shrink-0 tnum">
            {badgeText}
          </Badge>
        </div>

        <Command
          shouldFilter={false}
          label="选择公开模型"
          className="min-h-40 gap-0 overflow-hidden rounded-md border border-border bg-surface"
        >
          <CommandInput
            value={searchText}
            onValueChange={setSearchText}
            placeholder="搜索模型名"
            aria-label="搜索公开模型"
          />
          <div
            data-slot="model-dialog-list"
            className="h-64 overflow-y-auto overscroll-contain"
          >
            {listState.status === "loading" ? (
              <div
                data-slot="model-dialog-loading"
                aria-busy="true"
                className="flex h-full flex-col justify-center gap-2 p-3"
              >
                <span className="sr-only">正在加载模型列表</span>
                {Array.from({ length: 5 }).map((_, index) => (
                  <Skeleton key={index} className="h-8 w-full" />
                ))}
              </div>
            ) : listState.status === "error" ? (
              <div
                data-slot="model-dialog-error"
                className="flex h-full items-center justify-center p-3"
              >
                <Alert variant="danger" className="border-0 bg-transparent px-0 py-0">
                  <AlertTitle>模型列表加载失败</AlertTitle>
                  <AlertDescription>
                    查询公开模型候选时失败：{listState.message}
                    。请检查网络或登录状态后重试。
                    <Button size="sm" variant="secondary" className="mt-2" onClick={retryList}>
                      重试
                    </Button>
                  </AlertDescription>
                </Alert>
              </div>
            ) : listState.items.length === 0 ? (
              <div
                data-slot="model-dialog-empty"
                className="flex h-full items-center justify-center"
              >
                <Empty
                  icon={SearchX}
                  title="还没有可用的模型"
                  description="还没有启用的公开模型（可能都已关闭或尚未创建）。"
                  action={
                    <Button asChild size="sm" variant="secondary">
                      <Link to="/models?tab=public" onClick={() => onOpenChange(false)}>
                        去创建公开模型
                      </Link>
                    </Button>
                  }
                  className="gap-2 px-4 py-2"
                />
              </div>
            ) : visibleItems.length === 0 ? (
              <div
                data-slot="model-dialog-empty"
                className="flex h-full items-center justify-center"
              >
                <Empty
                  icon={SearchX}
                  title="没有匹配的模型"
                  description={
                    "没有名称包含「" +
                    keyword +
                    "」的启用公开模型。可以换个关键词，或清除搜索查看全部候选。"
                  }
                  action={
                    <Button size="sm" variant="secondary" onClick={clearSearch}>
                      清除搜索
                    </Button>
                  }
                  className="gap-2 px-4 py-2"
                />
              </div>
            ) : (
              <CommandList className="max-h-none overflow-visible p-1">
                <CommandGroup className="p-0">
                  {visibleItems.map((model) => (
                    <CommandItem
                      key={model.id}
                      value={model.name + " " + model.id}
                      onSelect={() => choose(model.name)}
                    >
                      <span
                        data-slot="model-dialog-option-name"
                        className="min-w-0 flex-1 truncate text-sm text-title"
                      >
                        {model.name}
                      </span>
                      <span className="shrink-0 text-2xs text-faint tnum">
                        目标 {model.target_count ?? 0} 个 · {model.routing_mode}
                      </span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            )}
          </div>
        </Command>

        {value === "" ? (
          <p className="text-2xs text-faint">
            还没有可用模型？{" "}
            <Link to="/models?tab=public" onClick={() => onOpenChange(false)}>
              去创建公开模型
            </Link>
          </p>
        ) : null}
        </DialogBody>

        <DialogFooter className="flex-col items-stretch gap-2 border-t border-border">
          <div className="w-full space-y-2">
            {showThinking ? (
              <div role="group" aria-label="思考等级" className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-2xs text-faint">思考等级</span>
                {thinkingLevels.map((level) => (
                  <Button
                    key={level}
                    size="sm"
                    variant={thinkingMode === level ? "primary" : "secondary"}
                    className="h-7 px-2 text-2xs"
                    onClick={() => onThinkingModeChange(level)}
                    aria-pressed={thinkingMode === level}
                  >
                    {thinkingMode === level ? <Check aria-hidden="true" /> : null}
                    {chatParams.thinkingLabel(level)}
                  </Button>
                ))}
              </div>
            ) : null}
            <div className="flex items-center gap-2">
              <p className="min-w-0 flex-1 text-2xs leading-relaxed text-faint">
                思考 {thinkingLabel}。 默认档不发送 reasoning_effort；其余档位按值转发到上游。
              </p>
            </div>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
