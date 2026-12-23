import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { SELECT_ALL_VALUE } from "@/lib/select-sentinels";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useOverflow } from "@/components/ui/use-overflow";
import { appendOptionPage, TYPEAHEAD_PAGE_SIZE } from "@/lib/async-options";
import type { ListEnvelope } from "@/lib/control-plane/types";
import { cn } from "@/lib/utils";
import { CONTROL_BOX, CONTROL_HEIGHT, CONTROL_PADDING } from "@/components/ui/control-box";

export interface AsyncComboboxLoadArgs {
  /** 关键词（已去首尾空白）；空串表示不过滤。 */
  query: string;
  /** 0 表示第一页；翻下一页时用上一页的 next_offset。 */
  offset: number;
  /** 本次要取多少条；候选全量加载时传 200，默认沿用 25。 */
  pageSize?: number;
  signal: AbortSignal;
}

export interface AsyncComboboxProps<T> {
  /** 当前选中值；空串表示未选。 */
  value: string;
  onChange: (value: string) => void;
  /**
   * 取一页选项：组件负责防抖、取消过期请求、合并下一页；页面只把关键词与 offset
   * 传给列表接口（每页 25 条）。
   */
  load: (args: AsyncComboboxLoadArgs) => Promise<ListEnvelope<T>>;
  getValue: (item: T) => string;
  getLabel: (item: T) => string;
  getDescription?: (item: T) => string | undefined;
  /** 未选中时按钮上的占位文案，同时作为「清除选择」那一行的文案。 */
  placeholder: string;
  searchPlaceholder?: string;
  emptyText?: string;
  /** 已选项的展示文案：选项还没加载到时也能显示（例如编辑页回填）。 */
  selectedLabel?: string;
  /** 每页条数，默认 25（票 52 口径）。 */
  pageSize?: number;
  className?: string;
  ariaLabel?: string;
  /**
   * 选中某一项时把整行交给调用方（票 53）：成员编辑器等需要同时拿到 id 与
   * 上游名做本地标签缓存，不只是字符串值。选「清除」不会触发。
   */
  onSelectItem?: (item: T) => void;
  /** 草稿与已生效条件不同：给控件描边，提示还有未提交的修改。 */
  highlighted?: boolean;
  disabled?: boolean;
}

/**
 * 输入即搜索的单选下拉（票 52）：防抖 250ms 后向列表接口要关键词结果，显示前 25 条；
 * 还有下一页时底部给「加载下一页」，按 next_offset 继续取并去重追加。
 *
 * 与 Combobox 的区别：选项不预先加载、搜索交给服务端，适合成员/模型/用户这类
 * 「一次取不完」的清单；只有几行的固定选项仍用 Combobox。
 */
export function AsyncCombobox<T>({
  value,
  onChange,
  load,
  getValue,
  getLabel,
  getDescription,
  placeholder,
  searchPlaceholder = "输入关键词搜索",
  emptyText = "没有匹配项",
  selectedLabel,
  pageSize = TYPEAHEAD_PAGE_SIZE,
  className,
  ariaLabel,
  onSelectItem,
  highlighted = false,
  disabled = false,
}: AsyncComboboxProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<T[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 只认最后一次请求的结果：连续输入时旧响应晚到不会覆盖新结果。 */
  const requestSeq = useRef(0);
  const loadRef = useRef(load);
  loadRef.current = load;
  const getValueRef = useRef(getValue);
  getValueRef.current = getValue;
  const pageSizeRef = useRef(pageSize);
  pageSizeRef.current = pageSize;

  const selected = items.find((item) => getValue(item) === value);
  const label = selected
    ? getLabel(selected)
    : value === ""
      ? placeholder
      : (selectedLabel ?? value);
  const { ref: labelRef, overflowing } = useOverflow<HTMLSpanElement>(label);
  const [tooltipOpen, setTooltipOpen] = useState(false);

  // 打开或关键词变化：防抖 250ms 后取第一页；关闭/换词时取消上一次请求。
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const seq = requestSeq.current + 1;
      requestSeq.current = seq;
      setLoading(true);
      setError(null);
      loadRef
        .current({ query: query.trim(), offset: 0, pageSize: pageSizeRef.current, signal: controller.signal })
        .then((page) => {
          if (seq !== requestSeq.current) return;
          setItems(page.items);
          setNextOffset(page.next_offset ?? null);
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted || seq !== requestSeq.current) return;
          setItems([]);
          setNextOffset(null);
          setError(cause instanceof Error ? cause.message : "加载失败");
        })
        .finally(() => {
          if (seq === requestSeq.current) setLoading(false);
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query]);

  const loadMore = () => {
    if (nextOffset === null || loadingMore) return;
    const seq = requestSeq.current + 1;
    requestSeq.current = seq;
    setLoadingMore(true);
    loadRef
      .current({
        query: query.trim(),
        offset: nextOffset,
        pageSize: pageSizeRef.current,
        signal: new AbortController().signal,
      })
      .then((page) => {
        if (seq !== requestSeq.current) return;
        setItems((previous) => appendOptionPage(previous, page.items, getValueRef.current));
        setNextOffset(page.next_offset ?? null);
      })
      .catch((cause: unknown) => {
        if (seq !== requestSeq.current) return;
        setError(cause instanceof Error ? cause.message : "加载失败");
      })
      .finally(() => {
        if (seq === requestSeq.current) setLoadingMore(false);
      });
  };

  const choose = (next: string) => {
    if (next !== "") {
      const item = items.find((candidate) => getValue(candidate) === next);
      if (item !== undefined) onSelectItem?.(item);
    }
    onChange(next);
    setOpen(false);
    setQuery("");
  };

  return (
    <div className={cn("min-w-0", className)}>
      <TooltipProvider delayDuration={150}>
        <Tooltip open={tooltipOpen} onOpenChange={(next) => setTooltipOpen(next && overflowing)}>
          <Popover
            open={open}
            onOpenChange={(next) => {
              if (!next) setQuery("");
              setOpen(next);
            }}
          >
            <TooltipTrigger asChild>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  role="combobox"
                  aria-expanded={open}
                  aria-label={ariaLabel ?? placeholder}
                  disabled={disabled}
                  className={cn(
                    "flex w-full items-center gap-2 text-left hover:bg-surface-2 focus-visible:border-primary",
                    CONTROL_BOX,
                    CONTROL_HEIGHT,
                    CONTROL_PADDING,
                    highlighted && "filter-dirty border-warning",
                  )}
                >
                  <span
                    ref={labelRef}
                    className={cn(
                      "min-w-0 flex-1 truncate",
                      value === "" ? "text-faint" : "text-title",
                    )}
                  >
                    {label}
                  </span>
                  <ChevronDown
                    className={cn(
                      "h-3.5 w-3.5 shrink-0 text-faint transition-transform",
                      open && "rotate-180",
                    )}
                    aria-hidden="true"
                  />
                </button>
              </PopoverTrigger>
            </TooltipTrigger>

            <PopoverContent
              align="start"
              sideOffset={6}
              className="w-[var(--radix-popover-trigger-width)] min-w-[16rem] max-w-[calc(100vw-2rem)] p-0 motion-reduce:animate-none"
            >
              <Command shouldFilter={false}>
                <CommandInput
                  value={query}
                  onValueChange={setQuery}
                  placeholder={searchPlaceholder}
                  className="h-9 text-sm"
                />
                <CommandList>
                  <CommandEmpty>{loading ? "正在搜索…" : (error ?? emptyText)}</CommandEmpty>
                  <CommandGroup>
                    <CommandItem
                      value={SELECT_ALL_VALUE}
                      forceMount
                      onSelect={() => choose("")}
                      className="text-faint"
                    >
                      <span className="min-w-0 flex-1 truncate">{placeholder}</span>
                      {value === "" ? (
                        <Check
                          className="h-3.5 w-3.5 shrink-0 text-primary"
                          aria-hidden="true"
                        />
                      ) : null}
                    </CommandItem>
                    {items.map((item) => {
                      const itemValue = getValue(item);
                      const checked = itemValue === value;
                      const description = getDescription?.(item);
                      return (
                        <CommandItem
                          key={itemValue}
                          value={itemValue}
                          onSelect={() => choose(itemValue)}
                          className="items-start"
                        >
                          <span className="min-w-0 flex-1">
                            <span
                              className={cn(
                                "block break-all",
                                checked ? "text-primary" : "text-title",
                              )}
                            >
                              {getLabel(item)}
                            </span>
                            {description ? (
                              <span className="mt-0.5 block break-all text-xs text-faint">
                                {description}
                              </span>
                            ) : null}
                          </span>
                          {checked ? (
                            <Check
                              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary"
                              aria-hidden="true"
                            />
                          ) : null}
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                </CommandList>
                {nextOffset !== null ? (
                  // p-1.5 pt-0：给底部整行按钮留出外圈 6px，全局焦点描边（2px + 2px 偏移）
                  // 才不会被 Command 的 overflow-hidden 裁掉（规范 15.2、6.2）。
                  <div className="border-t border-border p-1.5 pt-0">
                    <button
                      type="button"
                      className="flex w-full items-center justify-center gap-1 px-3 py-2 text-xs text-faint hover:bg-surface-2 disabled:opacity-50"
                      onClick={loadMore}
                      disabled={loadingMore}
                    >
                      {loadingMore ? <Spinner size="sm" aria-hidden="true" /> : null}
                      加载下一页
                    </button>
                  </div>
                ) : null}
              </Command>
            </PopoverContent>
          </Popover>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </div>
  );
}
