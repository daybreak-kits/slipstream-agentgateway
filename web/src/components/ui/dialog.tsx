"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";

import {
  DialogOpenerProvider,
  useDialogOpener,
  useDialogOpenerRestore,
} from "@/lib/dialog-opener-focus";
import { findFirstInput, isComposingEvent, isSelfActivatingTarget } from "@/lib/dialog-keyboard";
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

/**
 * 弹窗关闭按钮放在标题栏里（有标题栏时）：标题栏 sticky 常驻，关闭按钮跟着常驻且位于
 * 标题栏之上；无标题栏时退回内容区渲染（搜索类弹窗用 showCloseButton={false} 关闭它）。
 */
const DialogContentChrome = React.createContext<{ showCloseButton: boolean }>({
  showCloseButton: false,
});

const DialogCloseButton = () => (
  <DialogPrimitive.Close
    data-slot="dialog-close"
    className={cn(
      "absolute right-4 top-4 z-[var(--z-sticky-head)] rounded-sm opacity-70 transition-opacity hover:opacity-100 disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-faint",
    )}
  >
    <X className="h-4 w-4" />
    <span className="sr-only">关闭</span>
  </DialogPrimitive.Close>
);

/** children 里是否直接（或经 Fragment）带了 DialogHeader。 */
const dialogHasHeader = (nodes: React.ReactNode): boolean =>
  React.Children.toArray(nodes).some((child) => {
    if (!React.isValidElement(child)) return false;
    if (child.type === DialogHeader) return true;
    if (child.type === React.Fragment) {
      return dialogHasHeader((child.props as { children?: React.ReactNode }).children);
    }
    return false;
  });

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
        // 多行输入里 Enter 只换行；按钮/链接自己被 Enter 激活，都不重复触发主操作。
        if (target.closest("textarea")) return;
        if (isSelfActivatingTarget(target)) return;
        if (submitDisabled) return;
        event.preventDefault();
        onSubmit();
      },
      [onKeyDown, onSubmit, submitDisabled],
    );

    // 搜索类弹窗（p-0）要完全贴边：默认横向与首尾留白只在非 p-0 时加。
    const flushPadding = /(?:^|\s)p-0(?:\s|$)/.test(className ?? "");
    const hasHeader = dialogHasHeader(children);

    return (
      <DialogPortal>
        <DialogOverlay />
        <DialogContentChrome.Provider value={{ showCloseButton }}>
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
            // 移动端左右各留 16px；高度/宽度受视口 token 约束并由内容区唯一滚动（规范 6.2）。
            // 滚动容器不设纵向内边距：sticky 会被 Chromium 夹在 content box 内，旧实现 p-6 + 负边距
            // 因此失效；首尾 24px 留白改由首条/末条子元素承担（标题栏/底栏各自 sticky 时仍贴卡片边）。
            "fixed left-[50%] top-[50%] z-[var(--z-modal)] flex flex-col max-h-[var(--modal-max-height)] w-[var(--modal-width)] max-w-lg [&>*]:min-w-0 translate-x-[-50%] translate-y-[-50%] gap-4 overflow-y-auto overscroll-contain border bg-surface shadow-lg duration-200 ease-standard data-[state=open]:duration-300 data-[state=closed]:duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] rounded-card",
            !flushPadding && "px-6 [&>:first-child]:pt-6 [&>:last-child]:pb-6",
            className,
          )}
          {...props}
          data-layer="modal"
        >
          {children}
          {showCloseButton && !hasHeader && <DialogCloseButton />}
        </DialogPrimitive.Content>
        </DialogContentChrome.Provider>
      </DialogPortal>
    );
  },
);
DialogContent.displayName = DialogPrimitive.Content.displayName;

const DialogHeader = ({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => {
  const chrome = React.useContext(DialogContentChrome);
  return (
    <div
      data-slot="dialog-header"
      // 票 165（规范 6.2）：标题栏吸顶常驻，横向铺满卡片（-mx-6 抵内容区 px-6）；
      // 顶部 24px 留白由 DialogContent 的 [&>:first-child]:pt-6 承担，不用会被 sticky 夹断的外侧负边距；
      // -mb-4 只抵消 DialogContent 的 gap-4，让标题栏文字到正文保持 pb-4 的 16px。
      // pr-12 给关闭按钮留出右侧空间，标题文字不与关闭按钮重叠。
      className={cn(
        "sticky top-0 z-[var(--z-sticky)] -mx-6 -mb-4 flex flex-col gap-1.5 bg-surface pl-6 pr-12 pb-4 text-center sm:text-left",
        className,
      )}
      {...props}
    >
      {children}
      {chrome.showCloseButton && <DialogCloseButton />}
    </div>
  );
};
DialogHeader.displayName = "DialogHeader";

const DialogFooter = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    data-slot="dialog-footer"
    // 票 165（规范 6.2）：底栏吸底，矮视口/横屏里提交按钮常驻；
    // 底部 24px 留白由 DialogContent 的 [&>:last-child]:pb-6 承担，不用会被 sticky 夹断的外侧负边距；
    // -mt-4 只抵消 DialogContent 的 gap-4，让最后控件到按钮保持 pt-4 的 16px。
    className={cn(
      "sticky bottom-0 z-[var(--z-sticky)] -mx-6 -mt-4 flex flex-col-reverse gap-2 bg-surface px-6 pt-4 sm:flex-row sm:justify-end",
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
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
