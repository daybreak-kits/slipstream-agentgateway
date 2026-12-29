"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";

import {
  DialogOpenerProvider,
  useDialogOpener,
  useDialogOpenerRestore,
} from "@/lib/dialog-opener-focus";
import { findFirstInput, isComposingEvent, isSelfActivatingTarget } from "@/lib/dialog-keyboard";
import { ModalCloseButton } from "@/components/ui/modal-close";
import { cn } from "@/lib/utils";

const Dialog = ({ open, ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) => {
  // A 类受控行为：记录"打开那一刻"的焦点，关闭时由 DialogContent 归还（见 lib/dialog-opener-focus）。
  const openerRef = useDialogOpener(open);
  return (
    <DialogOpenerProvider value={openerRef}>
      <DialogPrimitive.Root open={open} {...props} />
    </DialogOpenerProvider>
  );
};
Dialog.displayName = "Dialog";

const DialogTrigger = DialogPrimitive.Trigger;

const DialogPortal = DialogPrimitive.Portal;

const DialogClose = DialogPrimitive.Close;

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-[var(--z-overlay)] bg-overlay  data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    /** Set false when the dialog renders its own close control. */
    showCloseButton?: boolean;
    /** Enter 触发的主操作（表单型弹框）；输入法组合中不触发。 */
    onSubmit?: () => void;
    /** 主操作当前不可用（提交中/校验未过）：Enter 不再发起。 */
    submitDisabled?: boolean;
    /** 打开后的落焦点：first-input=第一个输入框（默认），auto=第一个可聚焦元素。 */
    initialFocus?: "first-input" | "auto";
  }
>(
  (
    {
      className,
      children,
      showCloseButton = true,
      onCloseAutoFocus,
      onOpenAutoFocus,
      onKeyDown,
      onSubmit,
      submitDisabled = false,
      initialFocus = "first-input",
      ...props
    },
    ref,
  ) => {
    // A 类受控行为：受控打开（没有 DialogTrigger）时，关闭后由基元把焦点还给打开它的控件。
    const handleCloseAutoFocus = useDialogOpenerRestore(onCloseAutoFocus);
    const contentRef = React.useRef<HTMLDivElement | null>(null);
    // 输入法组合状态：组合中的 Enter 只用于选词，不能触发主操作。
    const composingRef = React.useRef(false);

    const setContentRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        contentRef.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      },
      [ref],
    );

    // 表单型弹框默认落在第一个输入框；没有输入框时沿用基元（第一个可聚焦元素）。
    const handleOpenAutoFocus = React.useCallback(
      (event: Event) => {
        onOpenAutoFocus?.(event);
        if (event.defaultPrevented) return;
        if (initialFocus !== "first-input") return;
        const target = findFirstInput(contentRef.current);
        if (!target) return;
        event.preventDefault();
        target.focus({ preventScroll: true });
      },
      [initialFocus, onOpenAutoFocus],
    );

    const handleKeyDown = React.useCallback(
      (event: React.KeyboardEvent<HTMLDivElement>) => {
        onKeyDown?.(event);
        if (event.key !== "Enter" || !onSubmit) return;
        if (composingRef.current || isComposingEvent(event)) return;
        const target = event.target as HTMLElement | null;
        if (!target) return;
        // 多行输入里 Enter 只换行；标记了 data-enter-ignore 的区域（如候选列表）不触发；
        // 按钮/链接自己被 Enter 激活，都不重复触发主操作。
        if (target.closest("textarea")) return;
        if (target.closest("[data-enter-ignore='true']")) return;
        if (isSelfActivatingTarget(target)) return;
        if (submitDisabled) return;
        event.preventDefault();
        onSubmit();
      },
      [onKeyDown, onSubmit, submitDisabled],
    );

    // 固定壳层：壳不滚动，唯一纵向滚动交给 DialogBody；标题、底栏与关闭按钮都留在壳层。
    return (
      <DialogPortal>
        <DialogOverlay />
        <DialogPrimitive.Content
          ref={setContentRef}
          aria-modal="true"
          onCloseAutoFocus={handleCloseAutoFocus}
          onOpenAutoFocus={handleOpenAutoFocus}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          className={cn(
            // 移动端左右合计留 2rem（每侧 16px）；高度/宽度受视口 token 约束并由 DialogBody 唯一滚动（规范 6.2）。
            "fixed left-[50%] top-[50%] z-[var(--z-modal)] flex flex-col max-h-[var(--modal-max-height)] w-[var(--modal-width)] max-w-lg [&>*]:min-w-0 translate-x-[-50%] translate-y-[-50%] overflow-hidden border bg-surface shadow-lg duration-[var(--motion-standard)] ease-standard data-[state=open]:duration-[var(--motion-emphasis)] data-[state=closed]:duration-[var(--motion-exit)] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] rounded-card",
            className,
          )}
          {...props}
          data-layer="modal"
        >
          {children}
          {showCloseButton && <ModalCloseButton slot="dialog-close" />}
        </DialogPrimitive.Content>
      </DialogPortal>
    );
  },
);
DialogContent.displayName = DialogPrimitive.Content.displayName;

const DialogHeader = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    data-slot="dialog-header"
    // 固定壳层里的页头：不滚动；右侧 pr-14 给壳层右上角的关闭按钮留出空间。
    className={cn(
      "flex shrink-0 flex-col gap-1.5 px-6 pt-6 pb-2 pr-14 text-center sm:text-left",
      className,
    )}
    {...props}
  />
);
DialogHeader.displayName = "DialogHeader";

/** 弹窗唯一纵向滚动容器：壳层固定，内容超长只在这里滚动（规范 6.2）。 */
const DialogBody = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    data-slot="dialog-body"
    // pb-2（8px）：给贴底控件的焦点描边留出 2px 描边 + 2px 偏移（规范 15.2），避免被 overflow-y-auto 裁掉。
    className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 pt-2 pb-2", className)}
    {...props}
  />
);
DialogBody.displayName = "DialogBody";

const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    data-slot="dialog-footer"
    // 固定壳层里的底栏：不滚动，矮视口/横屏里提交按钮常驻。
    className={cn(
      "flex shrink-0 flex-col gap-2 px-6 pt-4 pb-6 sm:flex-row sm:justify-end",
      className,
    )}
    {...props}
  />
);
DialogFooter.displayName = "DialogFooter";

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    data-slot="dialog-title"
    className={cn("text-lg font-semibold leading-none tracking-tight", className)}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    data-slot="dialog-description"
    className={cn("text-sm text-faint", className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogBody,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
