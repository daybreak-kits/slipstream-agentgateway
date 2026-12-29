import { Slot } from "@radix-ui/react-slot";
import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/**
 * 按钮（规范 4.2 控件尺寸 / 7.2 变体 / 7.3 状态，票 91）。
 *
 * - 尺寸封闭集合：sm 32 / md 36（默认）/ lg 40；纯图标按钮改用 IconButton（36×36）。
 * - 变体封闭集合：primary / secondary（描边）/ ghost / danger / link。
 * - 焦点环交给 index.css 的全局 :focus-visible 外描边（offset 2px），原语不再画 inset ring。
 * - loading：左侧转圈 + 进行时文案，原标签以 invisible 占位，按钮宽度不跳动，且禁用不可重复提交。
 */
export const buttonVariants = cva(
  // 基类不带 relative：加载态的定位上下文只在 loading 时加，避免与调用点的 absolute 覆盖互撞
  // （Tailwind 的 position 工具类里 relative 排在 absolute 之后，两者同元素时 relative 胜出）。
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-control text-sm font-medium transition-colors duration-[var(--motion-micro)] disabled:pointer-events-none disabled:cursor-not-allowed [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary:
          "bg-primary text-primary-on hover:bg-primary-hover active:bg-primary-active disabled:bg-primary-soft disabled:text-primary",
        secondary:
          "border border-control-border bg-surface text-title hover:bg-surface-2 active:bg-surface-2 disabled:opacity-50",
        ghost: "text-body hover:bg-surface-2 hover:text-title active:bg-surface-2 disabled:opacity-50",
        danger: "bg-danger text-primary-on hover:brightness-95 active:brightness-90 disabled:opacity-50",
        link: "text-primary underline-offset-4 hover:underline disabled:opacity-50",
      },
      size: {
        sm: "h-8 px-3",
        md: "h-9 px-3.5",
        lg: "h-10 px-6",
      },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & {
    /** 渲染为子元素（Radix Slot），用于 DropdownMenuTrigger 等组合。 */
    asChild?: boolean;
    /** 加载中：左侧转圈 + 进行时文案，宽度不变，且禁用不可重复提交（规范 7.3）。 */
    loading?: boolean;
    /** 加载态文案（进行时，如「保存中…」）；缺省用「加载中」。 */
    loadingLabel?: string;
  };

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(props, ref) {
  const {
    className,
    variant,
    size,
    type = "button",
    asChild = false,
    loading = false,
    loadingLabel,
    children,
    disabled,
    ...rest
  } = props;
  const Comp = asChild ? Slot : "button";
  // 加载态的遮罩用 absolute inset-0，需要按钮自己成为定位上下文；非加载态不加 relative，
  // 好让调用点用 absolute 定位按钮（如「回到底部」悬浮按钮、代码块的复制按钮）。
  // 调用方已写 absolute / fixed 时不再追加 relative，避免 tailwind-merge 把调用方的定位类覆盖掉。
  const classes = cn(
    buttonVariants({ variant, size }),
    className,
    loading && !/\b(?:absolute|fixed)\b/.test(className ?? "") && "relative",
  );

  if (asChild) {
    return (
      <Comp ref={ref} className={classes} {...rest}>
        {children}
      </Comp>
    );
  }

  return (
    <Comp
      ref={ref}
      type={type}
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-loading={loading || undefined}
      {...rest}
    >
      {loading ? (
        <>
          {/* 原标签留在文档流里但不可见：按钮宽度与不加载时完全一致，不会因换文案而跳动。 */}
          <span className="invisible inline-flex items-center gap-2" aria-hidden>
            {children}
          </span>
          <span className="absolute inset-0 inline-flex items-center justify-center gap-2">
            <Spinner size="sm" label={loadingLabel ?? "加载中"} />
            {loadingLabel}
          </span>
        </>
      ) : (
        children
      )}
    </Comp>
  );
});
