import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** 一条已选筛选条件：label 是给人看的完整条件（如「状态：启用」），onRemove 只移除这一条。 */
export interface FilterTag {
  /** 条件键（与 URL 参数同名），列表渲染与调用方定位用。 */
  key: string;
  /** 展示文案：条件名 + 当前值，如「搜索：abc」「状态：启用」。 */
  label: string;
  /** 单独移除这条条件。 */
  onRemove: () => void;
}

export interface FilterTagsProps {
  /** 已选条件；空数组时整行不渲染（没有条件就没有标签区）。 */
  tags: FilterTag[];
  /** 清除全部条件（行末统一按钮，规范 6.7）。 */
  onClearAll: () => void;
  className?: string;
}

/**
 * 已选筛选条件标签行（规范 6.7 / 7.6，W13 票 92）。
 *
 * 放在结果上方（DataTable 的 filterTags 槽位）：每条条件一个标签、可单独移除，
 * 行末一个「清除全部」。移除按钮是独立可聚焦的原生按钮（不是整块标签可点），
 * 桌面热区 24×24、触控 44×44 由 index.css 的 pointer: coarse 全局兜底（规范 15.3）；
 * 焦点环沿用全局 :focus-visible，不在这里另画。
 */
export function FilterTags({ tags, onClearAll, className }: FilterTagsProps) {
  if (tags.length === 0) return null;

  return (
    <div role="group" aria-label="已选筛选条件" className={cn("flex flex-wrap items-center gap-2", className)}>
      {tags.map((tag) => (
        <span
          key={tag.key}
          className="inline-flex h-6 max-w-full min-w-0 items-center rounded-sm border border-border bg-surface-2 pl-2 text-2xs text-body"
        >
          <span className="truncate">{tag.label}</span>
          <button
            type="button"
            onClick={tag.onRemove}
            aria-label={"移除筛选：" + tag.label}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-faint hover:bg-surface hover:text-body"
          >
            <X aria-hidden className="h-3 w-3" />
          </button>
        </span>
      ))}
      <Button variant="ghost" size="sm" onClick={onClearAll}>
        清除全部
      </Button>
    </div>
  );
}
