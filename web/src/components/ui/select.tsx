"use client";

import * as React from "react";
import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown, ChevronUp } from "lucide-react";

import { CONTROL_BOX, CONTROL_HEIGHTS, CONTROL_PADDING } from "@/components/ui/control-box";
import { cn } from "@/lib/utils";

const Select = SelectPrimitive.Root;

const SelectGroup = SelectPrimitive.Group;

const SelectValue = SelectPrimitive.Value;

export type SelectTriggerProps = React.ComponentPropsWithoutRef<typeof SelectPrimitive.Trigger> & {
  /** 高度档（规范 4.2）：md 36（默认）/ sm 32（表格行内、分页等紧凑处）。 */
  size?: "sm" | "md";
};

const SelectTrigger = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Trigger>,
  SelectTriggerProps
>(({ className, children, size = "md", ...props }, ref) => (
  <SelectPrimitive.Trigger
    ref={ref}
    data-slot="select-trigger"
    className={cn(
      // 控件尺寸与边框（规范 7.4 / 4.2 / 2.2）：36 高、强边框、圆角走 control 档、无阴影；
      // 聚焦描边由 index.css 的全局 :focus-visible 给（2px 外描边，偏移 2px）。
      "flex w-full items-center justify-between whitespace-nowrap py-2 data-[placeholder]:text-faint [&>span]:line-clamp-1",
      CONTROL_BOX,
      CONTROL_HEIGHTS[size],
      CONTROL_PADDING,
      className,
    )}
    {...props}
  >
    {children}
    <SelectPrimitive.Icon asChild>
      <ChevronDown className="h-4 w-4 opacity-50" />
    </SelectPrimitive.Icon>
  </SelectPrimitive.Trigger>
));
SelectTrigger.displayName = SelectPrimitive.Trigger.displayName;

const SelectScrollUpButton = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.ScrollUpButton>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollUpButton>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollUpButton
    ref={ref}
    className={cn("flex cursor-default items-center justify-center py-1", className)}
    {...props}
  >
    <ChevronUp className="h-4 w-4" />
  </SelectPrimitive.ScrollUpButton>
));
SelectScrollUpButton.displayName = SelectPrimitive.ScrollUpButton.displayName;

const SelectScrollDownButton = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.ScrollDownButton>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.ScrollDownButton>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.ScrollDownButton
    ref={ref}
    className={cn("flex cursor-default items-center justify-center py-1", className)}
    {...props}
  >
    <ChevronDown className="h-4 w-4" />
  </SelectPrimitive.ScrollDownButton>
));
SelectScrollDownButton.displayName = SelectPrimitive.ScrollDownButton.displayName;

const SelectContent = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Content>
>(({ className, children, position = "popper", ...props }, ref) => (
  <SelectPrimitive.Portal>
    <SelectPrimitive.Content
      ref={ref}
      data-slot="floating-layer"
      className={cn(
        // 下拉属于轻浮层：dropdown 档层级 + 中档阴影（规范 5.3 / 5.4），圆角走 control 档（规范 5.1）。
        "relative z-[var(--z-dropdown)] max-h-[var(--radix-select-content-available-height)] min-w-32 overflow-y-auto overflow-x-hidden rounded-control border bg-surface text-popover-foreground shadow-md data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 origin-[var(--radix-select-content-transform-origin)]",
        position === "popper" &&
          "data-[side=bottom]:translate-y-1 data-[side=left]:-translate-x-1 data-[side=right]:translate-x-1 data-[side=top]:-translate-y-1",
        className,
      )}
      position={position}
      {...props}
      data-floating-layer="true"
    >
      <SelectScrollUpButton />
      <SelectPrimitive.Viewport
        className={cn(
          "p-1",
          position === "popper" &&
            "h-[var(--radix-select-trigger-height)] w-full min-w-[var(--radix-select-trigger-width)]",
        )}
      >
        {children}
      </SelectPrimitive.Viewport>
      <SelectScrollDownButton />
    </SelectPrimitive.Content>
  </SelectPrimitive.Portal>
));
SelectContent.displayName = SelectPrimitive.Content.displayName;

const SelectLabel = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Label>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Label
    ref={ref}
    className={cn("px-2 py-1.5 text-sm font-semibold", className)}
    {...props}
  />
));
SelectLabel.displayName = SelectPrimitive.Label.displayName;

/** 选项命中条数的标记（票 103）：独立节点，不进入触发器文案。 */
const SELECT_OPTION_COUNT_SLOT = "select-option-count";

/** 0 条命中时禁用项的读屏原因（红线 6：禁用必须写明原因；票 103 / 规范 6.7）。 */
export const SELECT_OPTION_EMPTY_REASON = "当前条件下没有匹配";

/**
 * 选项的无障碍名（W13 票 103 / 红线 6）：视觉上的命中条数在 ItemText 之外，
 * 默认读不到；名字里带上「名称（N）」，读屏听到的数量才与视觉一致。
 * 不传 count 时返回名称本身（拿不到计数就不编数字）。
 */
export function selectOptionAccessibleName(label: string, count?: number): string {
  return count === undefined ? label : label + "（" + count + "）";
}

interface SelectItemProps extends React.ComponentPropsWithoutRef<typeof SelectPrimitive.Item> {
  /**
   * 该选项在当前筛选下的命中条数（W13 票 103 / 规范 6.7）。
   * 不传 = 拿不到计数，不显示数字；传 0 由调用方决定是否禁用（见 SelectOptionItem）。
   */
  count?: number;
  /** 选项的纯文本名；与 count 一起并进无障碍名，读屏才听得到命中数。 */
  label?: string;
  /** 不可选原因：渲染成引用目标，经 aria-describedby 挂到选项上（红线 6）。 */
  disabledReason?: string;
}

const SelectItem = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Item>,
  SelectItemProps
>(({ className, children, count, label, disabledReason, ...props }, ref) => {
  const reasonId = React.useId();
  // 无障碍名要在 ItemText 之外补：ItemText 里放计数会被 portal 进触发器。
  const accessibleName = label === undefined ? undefined : selectOptionAccessibleName(label, count);
  // aria-labelledby 优先于 aria-label，必须显式清掉 Radix 默认指向 ItemText 的引用。
  const nameProps: React.AriaAttributes =
    accessibleName === undefined ? {} : { "aria-label": accessibleName, "aria-labelledby": undefined };
  const reasonProps: React.AriaAttributes =
    disabledReason === undefined ? {} : { "aria-describedby": reasonId };
  return (
    <SelectPrimitive.Item
      ref={ref}
      className={cn(
        "relative flex w-full cursor-default select-none items-center rounded-sm py-1.5 pl-2 pr-8 text-sm outline-hidden focus:bg-accent focus:text-accent-foreground focus:shadow-[inset_0_0_0_2px_var(--focus-ring)] data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        className,
      )}
      {...props}
      {...nameProps}
      {...reasonProps}
    >
      <span className="absolute right-2 flex h-3.5 w-3.5 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Check className="h-4 w-4" />
        </SelectPrimitive.ItemIndicator>
      </span>
      {/*
        计数必须留在 ItemText 之外：Radix 会把选中项 ItemText 的子节点 portal 进触发器
        的 SelectValue，放进去会让触发器显示「全部状态 3」。
      */}
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      {count === undefined ? null : (
        <span
          data-slot={SELECT_OPTION_COUNT_SLOT}
          className="ml-auto pl-3 text-2xs tabular-nums text-faint"
        >
          {count}
        </span>
      )}
      {/* hidden 不占 innerText，但 aria-describedby 仍能解析到它的文本。 */}
      {disabledReason === undefined ? null : (
        <span id={reasonId} hidden>
          {disabledReason}
        </span>
      )}
    </SelectPrimitive.Item>
  );
});
SelectItem.displayName = SelectPrimitive.Item.displayName;

const SelectSeparator = React.forwardRef<
  React.ElementRef<typeof SelectPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof SelectPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <SelectPrimitive.Separator
    ref={ref}
    className={cn("-mx-1 my-1 h-px bg-surface-2", className)}
    {...props}
  />
));
SelectSeparator.displayName = SelectPrimitive.Separator.displayName;

/** 下拉选项（分组组合件用，和 SelectItem 同值域）。 */
export interface SelectOptionItem {
  value: string;
  label: string;
  disabled?: boolean;
  /** 命中条数（票 103）：undefined 表示拿不到计数，不显示数字。 */
  count?: number;
  /** 命中 0 条时仍可选：「全部」项要能在 0 条时清掉筛选。 */
  alwaysEnabled?: boolean;
}

/** 一组下拉选项；组名渲染成不可选的分组标题。 */
export interface SelectOptionGroup {
  label: string;
  options: readonly SelectOptionItem[];
}

/**
 * 选项列表（有限集合下拉用）：带计数时 0 条的选项禁用并显示「0」。
 * 无障碍名带「名称（N）」，0 条的禁用项挂上可读原因（红线 6 / 票 103）。
 */
export function SelectOptions({ options }: { options: readonly SelectOptionItem[] }) {
  return options.map((option) => {
    const empty = option.count === 0 && option.alwaysEnabled !== true;
    return (
      <SelectItem
        key={option.value}
        value={option.value}
        label={option.label}
        count={option.count}
        disabled={option.disabled === true || empty}
        disabledReason={empty ? SELECT_OPTION_EMPTY_REASON : undefined}
      >
        {option.label}
      </SelectItem>
    );
  });
}

/**
 * 分组下拉内容（W13 票 102，规范 7.9：分组下拉由 Select 原语实现，页面不手写）：
 * 先渲染不分组的引导项（如「全部状态」），其后每组一个 SelectGroup + SelectLabel。
 * 下拉的打开/关闭/键盘/浮层职责仍在 SelectContent，组名只是视觉分组，不进入选项值域。
 */
export function GroupedSelectContent({
  leading,
  groups,
  className,
}: {
  leading?: readonly SelectOptionItem[];
  groups: readonly SelectOptionGroup[];
  className?: string;
}) {
  return (
    <SelectContent className={className}>
      {leading && leading.length > 0 ? <SelectOptions options={leading} /> : null}
      {groups.map((group, index) => (
        <React.Fragment key={group.label}>
          {index > 0 || (leading !== undefined && leading.length > 0) ? <SelectSeparator /> : null}
          <SelectGroup>
            <SelectLabel
              data-slot="select-group-label"
              className="px-2 py-1.5 text-2xs font-medium text-faint"
            >
              {group.label}
            </SelectLabel>
            <SelectOptions options={group.options} />
          </SelectGroup>
        </React.Fragment>
      ))}
    </SelectContent>
  );
}

export {
  Select,
  SelectGroup,
  SelectValue,
  SelectTrigger,
  SelectContent,
  SelectLabel,
  SelectItem,
  SelectSeparator,
  SelectScrollUpButton,
  SelectScrollDownButton,
};
