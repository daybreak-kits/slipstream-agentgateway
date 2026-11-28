import * as TabsPrimitive from "@radix-ui/react-tabs";
import { useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface TabItem {
  key: string;
  label: string;
  content: ReactNode;
}

/** 页签触发器：下划线高亮；键盘 ←/→、Home/End 与 roving tabindex 由 Radix Tabs 提供。 */
const TRIGGER_CLASS =
  "-mb-px h-9 border-b-2 border-transparent px-2.5 text-2sm text-body transition-colors hover:text-title data-[state=active]:border-primary data-[state=active]:font-medium data-[state=active]:text-primary sm:px-3";

/**
 * 页签头 + 内容区。缺省由组件托管选中项；传 value/onValueChange 即受控，
 * 页面据此把 ?tab= 写进地址（W10 票62：/models 的三个页签可直接深链）。
 */
export function Tabs({
  items,
  initialKey,
  value,
  onValueChange,
}: {
  items: TabItem[];
  initialKey?: string;
  /** 受控选中项（通常来自 usePageTab）。 */
  value?: string;
  /** 受控切换回调；受控时调用方负责写地址。 */
  onValueChange?: (key: string) => void;
}) {
  const [uncontrolled, setUncontrolled] = useState(initialKey ?? items[0]?.key ?? "");
  const active = value ?? uncontrolled;
  const handleChange = (key: string) => {
    setUncontrolled(key);
    onValueChange?.(key);
  };
  return (
    <TabsPrimitive.Root value={active} onValueChange={handleChange} className="space-y-3">
      <TabsPrimitive.List className="flex gap-1 overflow-x-auto border-b border-border">
        {items.map((item) => (
          <TabsPrimitive.Trigger
            key={item.key}
            value={item.key}
            className={cn(TRIGGER_CLASS, "shrink-0 whitespace-nowrap")}
          >
            {item.label}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      {items.map((item) => (
        <TabsPrimitive.Content key={item.key} value={item.key}>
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
  scrollable = true,
}: {
  /** dot=true 时在 label 旁渲染 2px 琥珀圆点（未保存状态提示，title 说明）。 */
  items: Array<{ key: string; label: string; dot?: boolean }>;
  value: string;
  onValueChange: (key: string) => void;
  ariaLabel: string;
  className?: string;
  /** 页签放不下时是否横向滚动；少量固定页签可关闭，避免无意义的滚动条。 */
  scrollable?: boolean;
}) {
  return (
    <TabsPrimitive.Root value={value} onValueChange={onValueChange} className="contents">
      <TabsPrimitive.List
        aria-label={ariaLabel}
        className={cn(
          "flex gap-1 border-b border-border",
          scrollable ? "overflow-x-auto" : "flex-wrap overflow-visible",
          className,
        )}
      >
        {items.map((item) => (
          <TabsPrimitive.Trigger
            key={item.key}
            value={item.key}
            className={cn(TRIGGER_CLASS, "shrink-0 whitespace-nowrap")}
          >
            {item.label}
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
