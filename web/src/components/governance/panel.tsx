import { useId, useState, type ReactNode } from "react";
import { AlertCircle, ChevronDown, Inbox, ListFilter } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Empty } from "@/components/ui/empty";
import { cn } from "@/lib/utils";

interface SectionCardProps {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * 分区卡片：标题 + 说明 + 右上角动作 + 内容；用于设置分组与权限矩阵。
 *
 * 票 206：标题分隔线与下方内容之间留出间距——CardContent 原语本体带 pt-0（7.8 的
 * 卡片结构），在这里覆盖回间距阶梯档位（4.1 的区块级档 16）；修在这一层，不动
 * ui/card（改原语本体会波及所有卡片）。根节点 data-slot="section-card" 供浏览器
 * 用例与 G-21 结构断言定位。
 */
export function SectionCard({
  title,
  description,
  actions,
  children,
  className,
}: SectionCardProps) {
  return (
    <Card size="compact" data-slot="section-card" className={cn("overflow-hidden", className)}>
      <div className="flex flex-wrap items-start gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-title">{title}</h3>
          {description !== undefined && (
            <div className="mt-0.5 max-w-[40em] text-2xs text-faint" data-slot="section-description">
              {description}
            </div>
          )}
        </div>
        {actions !== undefined && (
          <div className="ml-auto flex items-center gap-1.5">{actions}</div>
        )}
      </div>
      <CardContent className="pt-4">{children}</CardContent>
    </Card>
  );
}

interface PageToolbarProps {
  children?: ReactNode;
  actions?: ReactNode;
  /** 追加布局类（票 81：一屏布局里工具条要 shrink-0，不再参与收缩）。 */
  className?: string;
  /**
   * 已启用筛选条数：传了才在窄屏（<lg）把筛选区收成一行「筛选（N）」开关（规范 14.2）。
   * 不传则保持常显，非列表页不受影响。
   */
  filterCount?: number;
  /** 筛选区容器的追加类（多行筛选区传 block w-full space-y-4 之类）。 */
  bodyClassName?: string;
}

/**
 * 列表页工具条：左侧计数/筛选，右侧主操作（规范 6.3 列表页骨架）。
 *
 * 票 162：窄屏折叠只在这里实现一次，各列表页只传 filterCount（规范 14.2）。
 */
export function PageToolbar({
  children,
  actions,
  className,
  filterCount,
  bodyClassName,
}: PageToolbarProps) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const collapsible = filterCount !== undefined;
  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      {collapsible ? (
        <Button
          type="button"
          variant="secondary"
          className="lg:hidden"
          aria-expanded={open}
          aria-controls={bodyId}
          data-slot="toolbar-filters-toggle"
          onClick={() => setOpen((value) => !value)}
        >
          <ListFilter className="h-3.5 w-3.5" />
          筛选{filterCount > 0 ? `（${filterCount}）` : ""}
          <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", open && "rotate-180")} />
        </Button>
      ) : null}
      {/* 票 166/176：折叠类排在 bodyClassName 之后，且用 `max-lg:hidden` 而非裸 `hidden`。
          日志页给表单传了 `block`：裸 `hidden` 与它同层级，谁后写谁生效，收起态会照样露出筛选区。 */}
      <div
        id={bodyId}
        data-slot="toolbar-filters"
        className={cn(
          "flex flex-wrap items-center gap-2",
          bodyClassName,
          // 折叠用 max-lg:hidden 而不是裸 hidden：调用方可能自带 display 类（日志表单传 block），
          // 裸 hidden 与它同层级、谁在后谁生效，展开/收起会失灵（票 176 在矩阵用例里发现）。
          collapsible && (open ? "max-lg:w-full" : "max-lg:hidden lg:flex"),
        )}
      >
        {children}
      </div>
      {actions !== undefined && <div className="ml-auto flex items-center gap-1.5">{actions}</div>}
    </div>
  );
}

interface ErrorStateProps {
  title?: string;
  description?: ReactNode;
  onRetry?: () => void;
  retrying?: boolean;
}

/** 整页/整块的错误态：可读原因 + 重试。 */
export function ErrorState({
  title = "加载失败",
  description,
  onRetry,
  retrying = false,
}: ErrorStateProps) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-2 py-10 text-center">
        <AlertCircle aria-hidden="true" className="h-5 w-5 text-danger" />
        <div className="text-2sm font-medium text-title">{title}</div>
        {description !== undefined && <p className="max-w-xl text-2xs text-faint">{description}</p>}
        {onRetry !== undefined && (
          <Button variant="secondary" size="sm" onClick={onRetry} disabled={retrying}>
            {retrying ? "重试中…" : "重试"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

interface EmptyStateProps {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}

/** 空态：说明“为什么空”并给一个主操作（DataTable 内置空态只能放文案）。 */
export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <Card>
      <CardContent className="p-0">
        <Empty icon={Inbox} title={title} description={description} action={action} />
      </CardContent>
    </Card>
  );
}
