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

/** 页签条统一换行、不再横向滚动（W11 票 80）：标题/页签条上那条约 10px 的横向滚动条
 * 就是 overflow-x-auto 在内容比容器宽 1px 时出现的；换行后窄屏高度增加属可接受。 */
const LIST_CLASS = "flex flex-wrap gap-1 border-b border-border";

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
}: {
  items: TabItem[];
  initialKey?: string;
  /** 受控选中项（通常来自 usePageTab）。 */
  value?: string;
  /** 受控切换回调；受控时调用方负责写地址。 */
  onValueChange?: (key: string) => void;
  /** 填满剩余高度模式：根节点纵向 flex、内容区 flex-1 min-h-0 overflow-hidden。 */
  fill?: boolean;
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
      className={fill ? "flex h-full min-h-0 flex-1 flex-col gap-3" : "space-y-3"}
    >
      <TabsPrimitive.List className={LIST_CLASS}>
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
}: {
  /** dot=true 时在 label 旁渲染 2px 琥珀圆点（未保存状态提示，title 说明）。 */
  items: Array<{ key: string; label: string; dot?: boolean }>;
  value: string;
  onValueChange: (key: string) => void;
  ariaLabel: string;
  className?: string;
  /**
   * 保留兼容（W11 票 80）：页签条现在任何宽度都换行、不再产生横向滚动，
   * 这个开关已不影响渲染，仅为既有调用点保留参数类型。
   * @deprecated 不再生效；页签条统一换行。
   */
  scrollable?: boolean;
}) {
  return (
    <TabsPrimitive.Root value={value} onValueChange={onValueChange} className="contents">
      <TabsPrimitive.List aria-label={ariaLabel} className={cn(LIST_CLASS, className)}>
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
