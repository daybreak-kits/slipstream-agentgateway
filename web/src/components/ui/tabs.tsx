import * as TabsPrimitive from "@radix-ui/react-tabs";
import { useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface TabItem {
  key: string;
  label: string;
  content: ReactNode;
}

/** 页签触发器：下划线高亮，文字单行截断（完整页签名走 title）；键盘 ←/→、Home/End 与
 * roving tabindex 由 Radix Tabs 提供。 */
const TRIGGER_CLASS =
  "-mb-px inline-flex h-9 min-w-0 max-w-full shrink items-center justify-center gap-1 border-b-2 border-transparent px-2.5 text-2sm text-body transition-colors hover:text-title data-[state=active]:border-primary data-[state=active]:font-medium data-[state=active]:text-primary sm:px-3";

/** 页签条固定一行（规范 8.2 / G-12）：不换行、不横向滚动；放不下时页签文字截断，
 * 悬停或聚焦由 title 给出完整页签名。
 * 旧实现 flex-wrap 会在窄屏把页签折成两行、页签条高度随宽度变；
 * overflow-x-auto 则会在内容比容器宽 1px 时冒出一条横向滚动条。
 * 这里两样都不用：子项 min-w-0 + truncate 自己收窄即可，也因此不会裁掉聚焦外描边。 */
const LIST_CLASS = "flex flex-nowrap gap-1 border-b border-border";

/**
 * 页签头 + 内容区。缺省由组件托管选中项；传 value/onValueChange 即受控，
 * 页面据此把 ?tab= 写进地址（W10 票62：/models 的三个页签可直接深链）。
 *
 * fill=true 时整块页签变成「填满剩余高度」的纵向 flex：页签条固定、内容区
 * min-h-0 flex-1 吃掉剩余高度并交给子内容（一屏布局的表格页用）。
 * 不传时内容区不加任何布局类，渲染与旧版一致。
 */
export function Tabs({
  items,
  initialKey,
  value,
  onValueChange,
  fill = false,
  activationMode = "automatic",
}: {
  items: TabItem[];
  initialKey?: string;
  /** 受控选中项（通常来自 usePageTab）。 */
  value?: string;
  /** 受控切换回调；受控时调用方负责写地址。 */
  onValueChange?: (key: string) => void;
  /** 填满剩余高度模式：根节点纵向 flex、内容区 flex-1 min-h-0 overflow-hidden。 */
  fill?: boolean;
  /**
   * 键盘焦点是否直接切换页签（Radix 默认 automatic）。
   * 切换有副作用（如丢弃未保存草稿要先确认）时传 manual：焦点落在页签上不切换，
   * 需要 Enter/空格确认。否则确认框取消后焦点回到页签会再次触发切换，取消等于无效。
   */
  activationMode?: "automatic" | "manual";
}) {
  const [uncontrolled, setUncontrolled] = useState(initialKey ?? items[0]?.key ?? "");
  const active = value ?? uncontrolled;
  const handleChange = (key: string) => {
    setUncontrolled(key);
    onValueChange?.(key);
  };
  return (
    <TabsPrimitive.Root
      value={active}
      onValueChange={handleChange}
      activationMode={activationMode}
      className={fill ? "flex h-full min-h-0 flex-1 flex-col gap-3" : "space-y-3"}
    >
      <TabsPrimitive.List className={LIST_CLASS}>
        {items.map((item) => (
          <TabsPrimitive.Trigger
            key={item.key}
            value={item.key}
            title={item.label}
            className={TRIGGER_CLASS}
          >
            <span className="truncate">{item.label}</span>
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      {items.map((item) => (
        <TabsPrimitive.Content
          key={item.key}
          value={item.key}
          className={fill ? "flex min-h-0 flex-1 flex-col overflow-hidden" : undefined}
        >
          {item.content}
        </TabsPrimitive.Content>
      ))}
    </TabsPrimitive.Root>
  );
}

/**
 * 受控页签头（不含内容区）：看板三种图型要在卡片头部切换并把 ?tab= 写进 URL，
 * 内部状态版的 <Tabs> 做不到，所以单独给一个可受控的 tablist。
 */
export function TabBar({
  items,
  value,
  onValueChange,
  ariaLabel,
  className,
  activationMode = "automatic",
}: {
  /** dot=true 时在 label 旁渲染 2px 琥珀圆点（未保存状态提示，title 说明）。 */
  items: Array<{ key: string; label: string; dot?: boolean }>;
  value: string;
  onValueChange: (key: string) => void;
  ariaLabel: string;
  className?: string;
  /** 同 Tabs：切换有副作用（丢弃未保存草稿要先确认）时传 manual。 */
  activationMode?: "automatic" | "manual";
}) {
  return (
    <TabsPrimitive.Root
      value={value}
      onValueChange={onValueChange}
      activationMode={activationMode}
      className="contents"
    >
      <TabsPrimitive.List aria-label={ariaLabel} className={cn(LIST_CLASS, className)}>
        {items.map((item) => (
          <TabsPrimitive.Trigger
            key={item.key}
            value={item.key}
            title={item.label}
            className={TRIGGER_CLASS}
          >
            <span className="truncate">{item.label}</span>
            {item.dot ? (
              <span
                aria-hidden
                title="该页签有未保存修改"
                className="ml-1 inline-block h-0.5 w-0.5 rounded-full bg-warning"
              />
            ) : null}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
    </TabsPrimitive.Root>
  );
}
