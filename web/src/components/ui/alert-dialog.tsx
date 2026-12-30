"use client";

import * as React from "react";
import * as AlertDialogPrimitive from "@radix-ui/react-alert-dialog";

import {
  DialogOpenerProvider,
  useDialogOpener,
  useDialogOpenerRestore,
} from "@/lib/dialog-opener-focus";
import { findFirstInput } from "@/lib/dialog-keyboard";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";

const AlertDialog = ({
  open,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Root>) => {
  // A 类受控行为：记录"打开那一刻"的焦点，关闭时由 AlertDialogContent 归还（见 lib/dialog-opener-focus）。
  const openerRef = useDialogOpener(open);
  return (
    <DialogOpenerProvider value={openerRef}>
      <AlertDialogPrimitive.Root open={open} {...props} />
    </DialogOpenerProvider>
  );
};
AlertDialog.displayName = "AlertDialog";

const AlertDialogTrigger = AlertDialogPrimitive.Trigger;

const AlertDialogPortal = AlertDialogPrimitive.Portal;

const AlertDialogOverlay = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.Overlay
    className={cn(
      "fixed inset-0 z-[var(--z-overlay)] bg-overlay data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
      className,
    )}
    {...props}
    ref={ref}
  />
));
AlertDialogOverlay.displayName = AlertDialogPrimitive.Overlay.displayName;

const AlertDialogContent = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Content> & {
    /** 打开后的落焦点：cancel=取消（默认），action=确认，input=首个可用输入框，auto=沿用基元。 */
    initialFocus?: "cancel" | "action" | "input" | "auto";
  }
>(({ className, onCloseAutoFocus, onOpenAutoFocus, initialFocus = "cancel", ...props }, ref) => {
  // A 类受控行为：受控打开（没有 AlertDialogTrigger）时，关闭后由基元把焦点还给打开它的控件。
  const handleCloseAutoFocus = useDialogOpenerRestore(onCloseAutoFocus);
  const contentRef = React.useRef<HTMLDivElement | null>(null);

  const setContentRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      contentRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  // 危险确认默认落在「取消」：误按 Enter 不会直接执行删除。
  const handleOpenAutoFocus = React.useCallback(
    (event: Event) => {
      onOpenAutoFocus?.(event);
      if (event.defaultPrevented) return;
      if (initialFocus === "auto") return;
      event.preventDefault();
      const root = contentRef.current;
      if (!root) return;
      const selector =
        initialFocus === "action"
          ? '[data-slot="alert-dialog-action"]'
          : '[data-slot="alert-dialog-cancel"]';
      // input 使用公共可见输入查找，跳过隐藏/不可见字段；其余按调用方偏好查找。
      const preferred =
        initialFocus === "input" ? findFirstInput(root) : root.querySelector<HTMLElement>(selector);
      const usable = (el: HTMLElement | null): el is HTMLElement => {
        if (!el) return false;
        if (el.matches(":disabled, [aria-disabled='true']")) return false;
        if (el.closest("[hidden], [aria-hidden='true'], [inert]")) return false;
        return typeof el.getClientRects !== "function" || el.getClientRects().length > 0;
      };
      if (usable(preferred)) {
        preferred.focus({ preventScroll: true });
        return;
      }
      const cancel = root.querySelector<HTMLElement>('[data-slot="alert-dialog-cancel"]');
      if (usable(cancel)) {
        // 显式 action 因强确认未输入而禁用，或指定输入不可用时，优先回到取消。
        cancel.focus({ preventScroll: true });
        return;
      }
      // 取消也不可用时，仍不能把焦点丢在弹窗外：先进可见、可用的输入区。
      const visibleInput = findFirstInput(root);
      if (usable(visibleInput)) {
        visibleInput.focus({ preventScroll: true });
        return;
      }
      // 再考虑其他可见控件，但永远不把兜底当成对危险「确认」动作的默认激活；
      // 隐藏／禁用／inert 元素也不能吞掉焦点。确实没有可用目标才落到带 tabindex=-1 的根节点。
      const fallback = Array.from(
        root.querySelectorAll<HTMLElement>(
          'textarea, button, input:not([type="hidden"]):not([type="file"]), select, [contenteditable="true"], [tabindex]:not([tabindex="-1"])',
        ),
      ).find(
        (el) => !el.closest('[data-slot="alert-dialog-action"]') && usable(el),
      );
      (fallback ?? root).focus({ preventScroll: true });
    },
    [initialFocus, onOpenAutoFocus],
  );

  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <AlertDialogPrimitive.Content
        ref={setContentRef}
        aria-modal="true"
        onCloseAutoFocus={handleCloseAutoFocus}
        onOpenAutoFocus={handleOpenAutoFocus}
        className={cn(
          // 固定壳层不滚动：唯一纵向滚动交给 AlertDialogBody（规范 6.2）。
          "fixed left-[50%] top-[50%] z-[var(--z-modal)] flex flex-col max-h-[var(--modal-max-height)] w-[var(--modal-width)] max-w-lg translate-x-[-50%] translate-y-[-50%] overflow-hidden border bg-surface shadow-lg duration-[var(--motion-standard)] ease-standard data-[state=open]:duration-[var(--motion-emphasis)] data-[state=closed]:duration-[var(--motion-exit)] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] rounded-card",
          className,
        )}
        {...props}
        tabIndex={-1}
        data-layer="modal"
      />
    </AlertDialogPortal>
  );
});
AlertDialogContent.displayName = AlertDialogPrimitive.Content.displayName;

const AlertDialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    data-slot="alert-dialog-header"
    className={cn(
      "flex shrink-0 flex-col gap-2 px-6 pt-6 pb-2 text-center sm:text-left",
      className,
    )}
    {...props}
  />
);
AlertDialogHeader.displayName = "AlertDialogHeader";

/** 确认框唯一纵向滚动容器：壳层固定，内容超长只在这里滚动（规范 6.2）。 */
const AlertDialogBody = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    data-slot="alert-dialog-body"
    // pb-2（8px）：给贴底控件的焦点描边留出 2px 描边 + 2px 偏移（规范 15.2），避免被 overflow-y-auto 裁掉。
    className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-2 pb-2", className)}
    {...props}
  />
);
AlertDialogBody.displayName = "AlertDialogBody";

const AlertDialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    data-slot="alert-dialog-footer"
    className={cn(
      "flex shrink-0 flex-col gap-2 px-6 pt-4 pb-6 sm:flex-row sm:justify-end",
      className,
    )}
    {...props}
  />
);
AlertDialogFooter.displayName = "AlertDialogFooter";

const AlertDialogTitle = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.Title
    ref={ref}
    data-slot="alert-dialog-title"
    className={cn("text-lg font-semibold", className)}
    {...props}
  />
));
AlertDialogTitle.displayName = AlertDialogPrimitive.Title.displayName;

const AlertDialogDescription = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.Description
    ref={ref}
    data-slot="alert-dialog-description"
    className={cn("text-sm text-faint", className)}
    {...props}
  />
));
AlertDialogDescription.displayName = AlertDialogPrimitive.Description.displayName;

const AlertDialogAction = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Action>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Action>
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.Action
    ref={ref}
    data-slot="alert-dialog-action"
    className={cn(buttonVariants(), className)}
    {...props}
  />
));
AlertDialogAction.displayName = AlertDialogPrimitive.Action.displayName;

const AlertDialogCancel = React.forwardRef<
  React.ElementRef<typeof AlertDialogPrimitive.Cancel>,
  React.ComponentPropsWithoutRef<typeof AlertDialogPrimitive.Cancel>
>(({ className, ...props }, ref) => (
  <AlertDialogPrimitive.Cancel
    ref={ref}
    data-slot="alert-dialog-cancel"
    className={cn(buttonVariants({ variant: "secondary" }), className)}
    {...props}
  />
));
AlertDialogCancel.displayName = AlertDialogPrimitive.Cancel.displayName;

export {
  AlertDialog,
  AlertDialogPortal,
  AlertDialogOverlay,
  AlertDialogTrigger,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogBody,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogAction,
  AlertDialogCancel,
};
