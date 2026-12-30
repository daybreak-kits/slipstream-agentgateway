import type { ComponentProps, HTMLAttributes, ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ACTION_ICONS } from "@/lib/icons";
import { cn } from "@/lib/utils";

export interface DirtyFieldProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /** 该字段相对 baseline 是否已修改。 */
  dirty: boolean;
  /** 撤销该项：把该字段回填成 baseline 值；不传则不渲染撤销按钮。 */
  onReset?: () => void;
  /** 撤销按钮的无障碍文案，默认「撤销该项」（如「撤销角色名称」）。 */
  resetLabel?: string;
  children: ReactNode;
}

/**
 * 字段级脏标记（W6 ticket 14 重做；W7 ticket 12 收口）：变脏只换浅黄背景，
 * 不再有左侧深色警示线——2px 线视觉上像页面分隔线（spec「已拍板分歧」A 方案）。
 * 标记槽绝对定位挂在字段右上角——不加左 padding、不在文档流里插下方行，任何
 * 字段变脏都不改变自身与后续元素的位置/尺寸（布局零位移）。只标已修改字段——
 * 整表高亮是噪音；保存成功后由父级回填 baseline 自然清除。「已修改」文字/图标
 * 与撤销入口保留（W5 D8：不可仅颜色编码）。
 */
export function DirtyField({
  dirty,
  onReset,
  resetLabel = "撤销该项",
  children,
  className,
  ...rest
}: DirtyFieldProps) {
  return (
    <div
      data-slot="dirty-field"
      data-dirty={dirty ? "true" : "false"}
      className={cn(
        "relative rounded-control transition-colors",
        dirty && "bg-warning-soft/60",
        className,
      )}
      {...rest}
    >
      {children}
      {dirty ? (
        <div
          data-slot="dirty-marker"
          className="absolute right-1 top-0 z-[var(--z-sticky-column)] flex h-5 -translate-y-1/2 items-center gap-0.5 rounded-badge border border-warning/50 bg-surface px-1 text-2xs text-warning-text shadow-sm"
        >
          <span aria-hidden="true">●</span>
          <span>已修改</span>
          {onReset ? (
            <Button
              variant="ghost"
              size="sm"
              className="h-4 gap-0.5 px-0.5 text-2xs text-warning-text hover:bg-warning-soft hover:text-warning-text"
              onClick={onReset}
              title={resetLabel}
              aria-label={resetLabel}
            >
              <ACTION_ICONS.undo aria-hidden="true" className="h-3 w-3" />
              撤销
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export interface DirtyCountBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  /** 未保存变更数；<=0 时槽位保留、徽章不出现。 */
  count: number;
}

/**
 * 区块标题上的未保存数量（如权限组「3 项未保存」）。
 *
 * W8 票06：改成固定槽——徽章出现/消失不再改变标题行宽度与高度（不被 flex 换行推挤）。
 * 槽位宽度按最长计数「NN 项未保存」预留并 shrink-0，空态只占位不渲染文案；
 * 有计数时才渲染 Badge（aria-hidden 只在空槽上设置，读屏不会漏掉真实计数）。
 */
export function DirtyCountBadge({ count, className, ...rest }: DirtyCountBadgeProps) {
  const active = count > 0;
  return (
    <span
      data-slot="dirty-count-slot"
      data-count={active ? count : 0}
      aria-hidden={active ? undefined : true}
      className={cn("inline-flex h-5.5 w-24 shrink-0 items-center justify-end", className)}
      {...rest}
    >
      {active ? (
        <Badge tone="warning" data-slot="dirty-count" className="tnum">
          {count} 项未保存
        </Badge>
      ) : null}
    </span>
  );
}

export interface DirtySummaryProps extends HTMLAttributes<HTMLSpanElement> {
  count: number;
  onResetAll?: () => void;
  /** 真正的保存 mutation 在途才显示 Spinner/保存中。 */
  saving?: boolean;
  /** 保存结果待核对/核对在途：禁止重复提交，但不是保存进行中，绝不显示 Spinner/保存中。 */
  locked?: boolean;
  /** 锁定态的可见原因，默认说明需先刷新核对且暂不能再次保存。 */
  lockedLabel?: string;
}

/** 底部动作条左侧摘要：未保存 N 项 + 撤销全部；保存中显示进度。 */
export function DirtySummary({
  count,
  onResetAll,
  saving = false,
  locked = false,
  lockedLabel = "保存结果待核对，请先刷新核对；暂不能再次保存",
  className,
  ...rest
}: DirtySummaryProps) {
  if (saving) {
    return (
      <span
        data-slot="dirty-summary"
        className={cn("inline-flex items-center gap-1.5 text-2sm text-body", className)}
        aria-live="polite"
        {...rest}
      >
        <Spinner size="sm" aria-hidden="true" />
        保存中…
      </span>
    );
  }
  if (locked) {
    // 超时后并没有写请求在途：不可沿用 progress 语义。用文字明确“待核对/已锁定”，
    // 让不能再次保存的原因就在动作条里可见，而不仅藏在按钮 title 里。
    return (
      <span
        role="status"
        data-slot="dirty-summary"
        data-locked="true"
        className={cn("inline-flex items-center gap-1.5 text-2sm font-medium text-warning-text", className)}
        {...rest}
      >
        {lockedLabel}
      </span>
    );
  }
  if (count > 0) {
    return (
      <span
        data-slot="dirty-summary"
        className={cn("inline-flex items-center gap-1.5 text-2sm text-warning-text", className)}
        aria-live="polite"
        {...rest}
      >
        <span className="font-medium">未保存 {count} 项</span>
        {onResetAll ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-5 gap-0.5 px-1 text-2xs text-warning-text hover:bg-warning-soft hover:text-warning-text"
            onClick={onResetAll}
          >
            <ACTION_ICONS.undo aria-hidden="true" className="h-3 w-3" />
            撤销全部
          </Button>
        ) : null}
      </span>
    );
  }
  return (
    <span data-slot="dirty-summary" className={cn("text-2sm text-faint", className)} {...rest}>
      所有修改已保存
    </span>
  );
}

export interface DirtySaveButtonProps extends Omit<ComponentProps<typeof Button>, "variant"> {
  /** 脏时=主按钮，干净时=中性 disabled（spec §7「按钮回到中性禁用」）。 */
  dirty: boolean;
  /** 保存中：禁用并显示进度。 */
  pending?: boolean;
  savingLabel?: string;
}

/**
 * 脏表单保存按钮（规范 4.2）：表单页底部主按钮用 lg（40），与同一保存栏里的次要按钮同档；
 * 对话框/抽屉脚不是表单页底部，调用点显式传 size="md"，与「取消」同档。
 * 脏=primary；干净=secondary+disabled；保存中用 Button 的 loading 态。
 */
export function DirtySaveButton({
  dirty,
  pending = false,
  savingLabel = "保存中…",
  children = "保存",
  disabled,
  className,
  ...rest
}: DirtySaveButtonProps) {
  return (
    <Button
      variant={dirty ? "primary" : "secondary"}
      size="lg"
      loading={pending}
      loadingLabel={savingLabel}
      disabled={!dirty || disabled}
      className={cn("gap-1.5", className)}
      {...rest}
    >
      <ACTION_ICONS.save aria-hidden="true" className="h-3.5 w-3.5" />
      {children}
    </Button>
  );
}

export interface DirtyFooterProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  count: number;
  onResetAll?: () => void;
  /** 只在真实保存请求在途时为 true。 */
  saving?: boolean;
  /** 保存结果待核对/核对中：锁定再次提交，但不等同于 saving。 */
  locked?: boolean;
  lockedLabel?: string;
  children?: ReactNode;
}

/** 脏表单底部动作条：左「未保存 N 项 + 撤销全部」，右保存/取消；sticky 贴底。 */
export function DirtyFooter({
  count,
  onResetAll,
  saving = false,
  locked = false,
  lockedLabel,
  children,
  className,
  ...rest
}: DirtyFooterProps) {
  return (
    <div
      data-slot="dirty-footer"
      className={cn(
        "sticky bottom-0 z-[var(--z-sticky)] -mx-1 mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-1 pb-1 pt-2",
        className,
      )}
      {...rest}
    >
      <DirtySummary
        count={count}
        onResetAll={onResetAll}
        saving={saving && !locked}
        locked={locked}
        lockedLabel={lockedLabel}
      />
      <div className="flex items-center gap-1.5">{children}</div>
    </div>
  );
}

export interface SaveBarProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /** 左侧：未保存摘要或页面级次要动作（如「测试连接」）；空则只留右侧主操作。 */
  left?: ReactNode;
  /** 右侧：页面主操作（保存）与其配套按钮。 */
  children?: ReactNode;
}

/**
 * 整页保存栏（规范 6.3 / 12，票 95）：页面只有一份草稿、一个保存动作时，保存固定
 * 贴底常驻——页头不再放保存按钮，长表单滚到任何位置都能看见主操作。
 *
 * 与 DirtyFooter 的分工：DirtyFooter 的左侧固定是「未保存 N 项 + 撤销全部」（表单本身
 * 带动作文档）；本组件左侧由调用点决定（未保存摘要、页面级次要动作），用于上游详情 /
 * 公开模型 / 网关策略三处整页保存。sticky bottom-0 相对页面滚动容器（main）贴底。
 */
export function SaveBar({ left, children, className, ...rest }: SaveBarProps) {
  return (
    <div
      data-slot="save-bar"
      className={cn(
        "sticky bottom-0 z-[var(--z-sticky)] -mx-1 mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-1 pb-1 pt-2",
        className,
      )}
      {...rest}
    >
      <div className="min-w-0 flex-1 text-2sm text-faint">{left}</div>
      <div className="flex items-center gap-1.5">{children}</div>
    </div>
  );
}
