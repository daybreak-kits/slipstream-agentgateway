import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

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
import { TYPEAHEAD_PAGE_SIZE } from "@/lib/async-options";
import {
  createOptionSearchController,
  type OptionSearchLoadArgs,
} from "@/lib/async-option-search";
import type { ListEnvelope } from "@/lib/control-plane/types";
import { cn } from "@/lib/utils";
import { CONTROL_BOX, CONTROL_HEIGHT, CONTROL_PADDING } from "@/components/ui/control-box";

/** 取页参数复用状态机的类型（pageSize 由组件默认值补齐）。 */
export type AsyncComboboxLoadArgs = OptionSearchLoadArgs;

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
  const loadRef = useRef(load);
  loadRef.current = load;
  const getValueRef = useRef(getValue);
  getValueRef.current = getValue;
  const pageSizeRef = useRef(pageSize);
  pageSizeRef.current = pageSize;
  /** 防抖/取消/序号/loadingMore 的竞态状态归状态机（F22），组件只订阅快照。 */
  const controllerRef = useRef<ReturnType<typeof createOptionSearchController<T>> | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = createOptionSearchController<T>({
      load: (args) => loadRef.current(args),
      getValue: (item) => getValueRef.current(item),
      getPageSize: () => pageSizeRef.current,
    });
  }
  const controller = controllerRef.current;
  const { items, nextOffset, loading, loadingMore, error } = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );

  // 打开或关键词变化：立即淘汰旧请求并清理 loadingMore，防抖 250ms 后取第一页；卸载时取消。
  useEffect(() => {
    controller.search(open, query);
  }, [controller, open, query]);
  useEffect(() => () => controller.dispose(), [controller]);

  const selected = items.find((item) => getValue(item) === value);
  const label = selected
    ? getLabel(selected)
    : value === ""
      ? placeholder
      : (selectedLabel ?? value);
  const { ref: labelRef, overflowing } = useOverflow<HTMLSpanElement>(label);
  const [tooltipOpen, setTooltipOpen] = useState(false);

  const loadMore = () => controller.loadMore();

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
                  <CommandEmpty>
                    {loading ? "正在搜索…" : error ? "加载失败：" + error : emptyText}
                  </CommandEmpty>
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
                {error !== null && items.length > 0 ? (
                  <p role="alert" className="border-t border-border px-3 py-2 text-xs text-danger-text">
                    加载下一页失败：{error}。可再点「加载下一页」重试。
                  </p>
                ) : null}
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
