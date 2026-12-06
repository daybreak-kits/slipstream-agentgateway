import { createContext, forwardRef, useContext, type HTMLAttributes } from "react";

import { cn } from "@/lib/utils";

/** 卡片内边距两档（W10 票67 视觉五问）：默认 24（p-6）、紧凑 16（p-4）。 */
export type CardSize = "default" | "compact";

const CardSizeContext = createContext<CardSize>("default");

function cardPadding(size: CardSize): string {
  return size === "compact" ? "p-4" : "p-6";
}

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** 同层卡片统一一次声明：Header/Content/Footer 都跟随这一档。 */
  size?: CardSize;
}

export const Card = forwardRef<HTMLDivElement, CardProps>(function Card(
  { className, size = "default", ...rest },
  ref,
) {
  return (
    <CardSizeContext.Provider value={size}>
      <div
        ref={ref}
        data-slot="card"
        data-size={size}
        className={cn(
          // 卡片边界（规范 7.8 / 5.3）：radius-lg + border + 无阴影；普通内容卡片不浮起来。
          "rounded-card border border-border bg-surface text-body",
          className,
        )}
        {...rest}
      />
    </CardSizeContext.Provider>
  );
});

export const CardHeader = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function CardHeader({ className, ...rest }, ref) {
    const size = useContext(CardSizeContext);
    return (
      <div
        ref={ref}
        data-slot="card-header"
        className={cn(
          "@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5 has-data-[slot=card-action]:grid-cols-[1fr_auto]",
          cardPadding(size),
          className,
        )}
        {...rest}
      />
    );
  },
);

export const CardTitle = forwardRef<HTMLHeadingElement, HTMLAttributes<HTMLHeadingElement>>(
  function CardTitle({ className, ...rest }, ref) {
    return (
      <h3
        ref={ref}
        data-slot="card-title"
        className={cn("text-base font-semibold leading-none text-title", className)}
        {...rest}
      />
    );
  },
);

export const CardDescription = forwardRef<
  HTMLParagraphElement,
  HTMLAttributes<HTMLParagraphElement>
>(function CardDescription({ className, ...rest }, ref) {
  return (
    <p
      ref={ref}
      data-slot="card-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...rest}
    />
  );
});

export const CardAction = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function CardAction({ className, ...rest }, ref) {
    return (
      <div
        ref={ref}
        data-slot="card-action"
        className={cn("col-start-2 row-span-2 row-start-1 self-start justify-self-end", className)}
        {...rest}
      />
    );
  },
);

export const CardContent = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function CardContent({ className, ...rest }, ref) {
    const size = useContext(CardSizeContext);
    return (
      <div
        ref={ref}
        data-slot="card-content"
        className={cn(cardPadding(size), "pt-0", className)}
        {...rest}
      />
    );
  },
);

export const CardFooter = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function CardFooter({ className, ...rest }, ref) {
    const size = useContext(CardSizeContext);
    return (
      <div
        ref={ref}
        data-slot="card-footer"
        className={cn("flex items-center", cardPadding(size), "pt-0", className)}
        {...rest}
      />
    );
  },
);
