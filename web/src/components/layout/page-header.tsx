import { Children, isValidElement, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * 全站统一页头（unslop pass 4）：一个 h1 + 可选动作。
 * 所有一级页面共用，保证标题层级、间距与文案位置一致。
 * 按 DESIGN.md 第 19 节 E-21，页头不渲染说明行。
 * W6 ticket 14：标题区 flex-1 + h1 truncate——超长标题省略而不是把动作区挤到
 * 换行（动作区内容随状态增减时，页头高度必须稳定，否则整页内容会被推挤）。
 * W16 票 165（规范 14.2）：动作多于一个时用 primaryAction
 * 指定常驻主操作，其余动作 <md 收进「更多」菜单。不传 primaryAction 的页头
 * 渲染结果与改造前逐字一致（check-ui-foundation 4.7 有断言锁住）。
 */
export function PageHeader({
  title,
  actions,
  primaryAction,
  back,
  titleExtra,
  children,
  className,
}: {
  title: string;
  actions?: ReactNode;
  primaryAction?: ReactNode;
  /** 返回槽：放在标题行最前（跨页返回、回到列表）。 */
  back?: ReactNode;
  /** 标题旁槽：与标题同一行、紧跟标题的状态/差异徽章。 */
  titleExtra?: ReactNode;
  /** 页头下方的附加内容（如保存反馈）。 */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <header data-slot="page-head" className={cn("space-y-1", className)}>
      <div
        className="flex flex-wrap items-start justify-between gap-x-3 md:items-end"
        data-slot="page-head-row"
      >
        {back ? (
          <div data-slot="page-header-back" className="flex shrink-0 items-center">
            {back}
          </div>
        ) : null}
        {titleExtra ? (
          <div
            data-slot="page-header-title-extra"
            className="flex min-w-40 flex-1 flex-wrap items-center gap-x-2 gap-y-1"
          >
            <h1
              className="min-w-40 max-w-full truncate text-h1 font-semibold tracking-tight text-title"
              title={title}
            >
              {title}
            </h1>
            {titleExtra}
          </div>
        ) : (
          <h1
            className="min-w-40 flex-1 truncate text-h1 font-semibold tracking-tight text-title"
            title={title}
          >
            {title}
          </h1>
        )}
        {primaryAction ? (
          <>
            {/* 规范 14.2：<md 只留主操作，其余动作收进「更多」；两档用同一份节点渲染，保持顺序。
                票 177（规范 14.2/14.3）：动作簇要能被挤窄——min-w-0 允许收缩、max-w-full 把宽度
                夹在页头行内，否则主操作按内容宽度撑出 411px，<375 时「更多」整颗掉到视口外。 */}
            <div
              className="flex min-w-0 max-w-full items-center gap-2 md:hidden"
              data-slot="page-header-narrow-actions"
            >
              {primaryAction}
              {actions ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="secondary"
                      size="md"
                      aria-label="更多操作"
                      title="更多操作"
                      data-slot="page-header-overflow"
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-44">
                    <DropdownMenuLabel>更多操作</DropdownMenuLabel>
                    {/* 收进菜单的动作必须由 DropdownMenuItem 接管：直接渲染裸按钮时 Radix
                        不认为「选中了一项」，菜单不关、整页留在 aria-hidden 里，
                        窄屏下阶段芯片等按无障碍名字取不到（票 165 补，矩阵 flow-search.375）。 */}
                    {Children.toArray(actions).map((action, index) =>
                      isValidElement(action) ? (
                        <DropdownMenuItem key={index} asChild>
                          {action}
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem key={index}>{action}</DropdownMenuItem>
                      ),
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>
            <div className="hidden items-center gap-2 md:flex">
              {actions}
              {primaryAction}
            </div>
          </>
        ) : actions ? (
          <div className="flex flex-wrap items-center gap-2">{actions}</div>
        ) : null}
      </div>
      {children}
    </header>
  );
}
