import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { SearchX } from "lucide-react";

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
import { Pagination } from "@/components/ui/pagination";
import { Skeleton } from "@/components/ui/skeleton";
import { TYPEAHEAD_PAGE_SIZE } from "@/lib/async-options";
import { chatParams, locateCurrentChatModel } from "@/lib/chat";
import type { ChatModelLoader, ReasoningLevel } from "@/lib/chat";
import { errorMessage, isAbortError } from "@/lib/control-plane/errors";
import type { MyModelOut, PublicModel } from "@/types";

export interface ModelDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 服务端搜索的公开模型候选（票 53：输入即搜索、默认每页 25 条、可翻页）。 */
  load: ChatModelLoader;
  value: string;
  onSelect: (name: string) => void;
  thinkingMode: ReasoningLevel;
  onThinkingModeChange: (mode: ReasoningLevel) => void;
  /** 票18：当前模型的参数合集；档位按声明收敛，非 chat 模型不显示档位行。 */
  modelInfo?: MyModelOut | null;
}

const SEARCH_DEBOUNCE_MS = 250;

type ListState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; items: PublicModel[]; total: number; totalCapped: boolean };

type CurrentState =
  | { status: "empty" }
  | { status: "loading" }
  | { status: "ready"; item: PublicModel; matches: number }
  | { status: "missing" }
  | { status: "error"; message: string };

/**
 * 选择公开模型（票 53 → 票 207）：列表内联回弹窗，搜索框、列表与分页都在弹窗里；
 * 列表区固定高度、内部滚动，弹窗本体不滚。当前模型行固定在列表上方，目标数按模型名
 * 精确等值查一次公开模型（服务端已内联 target_count），不再依赖旧形态的回填状态。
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
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(TYPEAHEAD_PAGE_SIZE);
  const [reloadToken, setReloadToken] = useState(0);
  const [listState, setListState] = useState<ListState>({ status: "loading" });
  const [currentState, setCurrentState] = useState<CurrentState>({ status: "empty" });
  const [currentReloadToken, setCurrentReloadToken] = useState(0);
  const queryRef = useRef("");

  const showThinking = chatParams.isChatModel(modelInfo);
  const thinkingLevels = chatParams.thinkingOptions(modelInfo?.parameters.reasoning_levels);
  const thinkingLabel = chatParams.thinkingLabel(thinkingMode);
  /** 输入框已变化但防抖窗口还没把关键词落到 query：期间按加载态呈现，不冒充旧结果。 */
  const searchPending = searchText.trim() !== query;
  const effectiveListState: ListState = searchPending ? { status: "loading" } : listState;

  // 关闭时把搜索与翻页恢复到初始状态，下次打开从头显示候选。
  useEffect(() => {
    if (open) return;
    queryRef.current = "";
    setSearchText("");
    setQuery("");
    setPage(1);
    setPageSize(TYPEAHEAD_PAGE_SIZE);
    setListState({ status: "loading" });
    setCurrentState({ status: "empty" });
  }, [open]);

  // 搜索输入防抖：输入框即时响应，候选按归一化后的关键词重新取第一页。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = searchText.trim();
      if (next === queryRef.current) return;
      queryRef.current = next;
      setQuery(next);
      setListState({ status: "loading" });
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  // 候选列表：加载、空、错误、正常四态各自呈现，不塞进同一个空态。
  useEffect(() => {
    if (!open || searchPending) return;
    const controller = new AbortController();
    setListState({ status: "loading" });
    void (async () => {
      try {
        const envelope = await load({
          query,
          offset: (page - 1) * pageSize,
          pageSize,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setListState({
          status: "ready",
          items: envelope.items,
          total: envelope.total,
          totalCapped: envelope.total_capped,
        });
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) return;
        setListState({
          status: "error",
          message: errorMessage(error) || "服务返回了未说明的错误",
        });
      }
    })();
    return () => controller.abort();
  }, [open, searchPending, load, query, page, pageSize, reloadToken]);

  // 当前模型行：用当前模型名查一次公开模型，按模型名精确等值筛选；
  // 第一页落空时由 locateCurrentChatModel 翻页直到命中或候选耗尽。
  useEffect(() => {
    if (!open) return;
    if (value.trim() === "") {
      setCurrentState({ status: "empty" });
      return;
    }
    const controller = new AbortController();
    setCurrentState({ status: "loading" });
    void (async () => {
      try {
        const found = await locateCurrentChatModel(load, value, controller.signal);
        if (controller.signal.aborted) return;
        if (found.item) {
          setCurrentState({ status: "ready", item: found.item, matches: found.matches });
        } else {
          setCurrentState({ status: "missing" });
        }
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) return;
        setCurrentState({
          status: "error",
          message: errorMessage(error) || "服务返回了未说明的错误",
        });
      }
    })();
    return () => controller.abort();
  }, [open, load, value, currentReloadToken]);

  const changeSearch = (next: string) => {
    setSearchText(next);
    setPage(1);
  };

  const clearSearch = () => {
    queryRef.current = "";
    setSearchText("");
    setQuery("");
    setPage(1);
    setListState({ status: "loading" });
  };

  const changePage = (nextPage: number) => {
    setListState({ status: "loading" });
    setPage(nextPage);
  };

  const changePageSize = (nextPageSize: number) => {
    setListState({ status: "loading" });
    setPageSize(nextPageSize);
    setPage(1);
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
            输入模型名即时搜索（服务端分页，每页行数可调）；列表固定高度，可在弹窗内翻页查找。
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
                  onClick={() => setCurrentReloadToken((token) => token + 1)}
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
            onValueChange={changeSearch}
            placeholder="搜索模型名"
            aria-label="搜索公开模型"
          />
          <div
            data-slot="model-dialog-list"
            className="h-64 overflow-y-auto overscroll-contain"
          >
            {effectiveListState.status === "loading" ? (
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
            ) : effectiveListState.status === "error" ? (
              <div
                data-slot="model-dialog-error"
                className="flex h-full items-center justify-center p-3"
              >
                <Alert variant="danger" className="border-0 bg-transparent px-0 py-0">
                  <AlertTitle>模型列表加载失败</AlertTitle>
                  <AlertDescription>
                    查询公开模型候选时失败：{effectiveListState.message}
                    。请检查网络或登录状态后重试。
                    <Button size="sm" variant="secondary" className="mt-2" onClick={retryList}>
                      重试
                    </Button>
                  </AlertDescription>
                </Alert>
              </div>
            ) : effectiveListState.items.length === 0 ? (
              <div
                data-slot="model-dialog-empty"
                className="flex h-full items-center justify-center"
              >
                <Empty
                  icon={SearchX}
                  title={query === "" ? "还没有可用的模型" : "没有匹配的模型"}
                  description={
                    query === ""
                      ? "还没有启用的公开模型（可能都已关闭或尚未创建）。"
                      : "没有名称包含「" +
                        query +
                        "」的启用公开模型。可以换个关键词，或清除搜索查看全部候选。"
                  }
                  action={
                    query !== "" ? (
                      <Button size="sm" variant="secondary" onClick={clearSearch}>
                        清除搜索
                      </Button>
                    ) : (
                      <Button asChild size="sm" variant="secondary">
                        <Link to="/models?tab=public" onClick={() => onOpenChange(false)}>
                          去创建公开模型
                        </Link>
                      </Button>
                    )
                  }
                  className="gap-2 px-4 py-2"
                />
              </div>
            ) : (
              <CommandList className="max-h-none overflow-visible p-1">
                <CommandGroup className="p-0">
                  {effectiveListState.items.map((model) => (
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

        {effectiveListState.status === "ready" ? (
          <Pagination
            page={page}
            pageSize={pageSize}
            total={effectiveListState.total}
            totalCapped={effectiveListState.totalCapped}
            onPageChange={changePage}
            onPageSizeChange={changePageSize}
          />
        ) : null}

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
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-2xs text-faint">思考等级</span>
                {thinkingLevels.map((level) => (
                  <Button
                    key={level}
                    size="sm"
                    variant={thinkingMode === level ? "primary" : "secondary"}
                    className="h-7 px-2 text-2xs"
                    onClick={() => onThinkingModeChange(level)}
                  >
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
