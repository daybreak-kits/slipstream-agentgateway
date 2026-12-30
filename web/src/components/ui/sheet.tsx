"use client";

import * as React from "react";
import * as SheetPrimitive from "@radix-ui/react-dialog";
import { cva, type VariantProps } from "class-variance-authority";

import {
  DialogOpenerProvider,
  useDialogOpener,
  useDialogOpenerRestore,
} from "@/lib/dialog-opener-focus";
import { ModalCloseButton } from "@/components/ui/modal-close";
import { cn } from "@/lib/utils";

const Sheet = ({ open, ...props }: React.ComponentProps<typeof SheetPrimitive.Root>) => {
  // A 类受控行为：记录"打开那一刻"的焦点，关闭时由 SheetContent 归还（见 lib/dialog-opener-focus）。
  const openerRef = useDialogOpener(open);
  return (
    <DialogOpenerProvider value={openerRef}>
      <SheetPrimitive.Root open={open} {...props} />
    </DialogOpenerProvider>
  );
};
Sheet.displayName = "Sheet";

const SheetTrigger = SheetPrimitive.Trigger;

const SheetClose = SheetPrimitive.Close;

const SheetPortal = SheetPrimitive.Portal;

const SheetOverlay = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Overlay
    className={cn(
      "fixed inset-0 z-[var(--z-overlay)] bg-overlay  data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
      className,
    )}
    {...props}
    ref={ref}
  />
));
SheetOverlay.displayName = SheetPrimitive.Overlay.displayName;

/**
 * 抽屉宽度统一走 --drawer-w token（W6 ticket 09）：
 * - <sm：全宽；
 * - ≥sm：min(档位宽度, 100vw - 2rem)，任何档位都不允许固定 px 超出视口；
 * - 高度用 h-dvh，避免 iOS 地址栏/键盘把 footer 顶出屏幕。
 */
const sheetVariants = cva(
  // 抽屉属重浮层：modal 档层级 + 大档阴影，进场 300ms / 退场 200ms；PERF-07 只声明 transform/opacity 过渡，不带动阴影或滤镜。
  // 固定壳层不滚动：唯一纵向滚动交给 SheetBody（规范 6.2）。
  "fixed z-[var(--z-modal)] flex flex-col overflow-hidden bg-surface shadow-lg transition-[transform,opacity] ease-standard data-[state=closed]:duration-[var(--motion-exit)] data-[state=open]:duration-[var(--motion-emphasis)] data-[state=open]:animate-in data-[state=closed]:animate-out",
  {
    variants: {
      side: {
        top: "inset-x-0 top-0 max-h-dvh border-b data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top",
        bottom:
          "inset-x-0 bottom-0 max-h-dvh border-t data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom",
        left: "inset-y-0 left-0 h-dvh w-full border-r data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left sm:w-[min(var(--drawer-w,24rem),calc(100vw-2rem))]",
        right:
          "inset-y-0 right-0 h-dvh w-full border-l data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right sm:w-[min(var(--drawer-w,24rem),calc(100vw-2rem))]",
      },
      size: {
        sm: "[--drawer-w:20rem]",
        md: "[--drawer-w:24rem]",
        lg: "[--drawer-w:32rem]",
        xl: "[--drawer-w:48rem]",
        full: "[--drawer-w:100vw]",
      },
    },
    defaultVariants: {
      side: "right",
      size: "md",
    },
  },
);

interface SheetContentProps
  extends
    React.ComponentPropsWithoutRef<typeof SheetPrimitive.Content>,
    VariantProps<typeof sheetVariants> {
  /** Set false when the sheet renders its own close control. */
  showCloseButton?: boolean;
}

const SheetContent = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Content>,
  SheetContentProps
>(
  (
    {
      side = "right",
      size = "md",
      className,
      children,
      showCloseButton = true,
      onCloseAutoFocus,
      ...props
    },
    ref,
  ) => {
    // A 类受控行为：受控打开（没有 DialogTrigger）时，关闭后由基元把焦点还给打开它的控件。
    const handleCloseAutoFocus = useDialogOpenerRestore(onCloseAutoFocus);
    return (
      <SheetPortal>
        <SheetOverlay />
        <SheetPrimitive.Content
          ref={ref}
          aria-modal="true"
          onCloseAutoFocus={handleCloseAutoFocus}
          className={cn(sheetVariants({ side, size }), className)}
          {...props}
          data-layer="modal"
        >
          {showCloseButton && <ModalCloseButton slot="sheet-close" />}
          {children}
        </SheetPrimitive.Content>
      </SheetPortal>
    );
  },
);
SheetContent.displayName = SheetPrimitive.Content.displayName;

const SheetHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    data-slot="sheet-header"
    // 固定壳层里的页头：不滚动；右侧 pr-14 给壳层右上角的关闭按钮留出空间。
    className={cn(
      "flex shrink-0 flex-col gap-2 px-6 pt-6 pb-2 pr-14 text-left",
      className,
    )}
    {...props}
  />
);
SheetHeader.displayName = "SheetHeader";

/** 抽屉唯一纵向滚动容器：壳层固定，内容超长只在这里滚动（规范 6.2）。 */
const SheetBody = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    data-slot="sheet-body"
    className={cn(
      "min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-2 pb-6",
      className,
    )}
    {...props}
  />
);
SheetBody.displayName = "SheetBody";

const SheetFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    data-slot="sheet-footer"
    // 固定壳层里的底栏：不滚动；移动端 DOM 顺序与视觉顺序一致（取消在上、主操作在下）。
    className={cn(
      "flex shrink-0 flex-col gap-2 px-6 pt-4 pb-6 sm:flex-row sm:justify-end",
      className,
    )}
    {...props}
  />
);
SheetFooter.displayName = "SheetFooter";

const SheetTitle = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Title>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Title
    ref={ref}
    data-slot="sheet-title"
    className={cn("text-lg font-semibold text-body", className)}
    {...props}
  />
));
SheetTitle.displayName = SheetPrimitive.Title.displayName;

const SheetDescription = React.forwardRef<
  React.ElementRef<typeof SheetPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof SheetPrimitive.Description>
>(({ className, ...props }, ref) => (
  <SheetPrimitive.Description
    ref={ref}
    data-slot="sheet-description"
    className={cn("text-sm text-faint", className)}
    {...props}
  />
));
SheetDescription.displayName = SheetPrimitive.Description.displayName;

export {
  Sheet,
  SheetPortal,
  SheetOverlay,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetBody,
  SheetFooter,
  SheetTitle,
  SheetDescription,
};
