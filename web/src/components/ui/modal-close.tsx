"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";

/**
 * 弹窗与抽屉共用的关闭按钮（Dialog 与 Sheet 都基于 @radix-ui/react-dialog）。
 * 渲染在固定壳层内、位于右上角，内容区滚动时按钮不随内容滚走。
 */
const ModalCloseButton = ({ slot = "dialog-close" }: { slot?: string }) => {
  return (
    <DialogPrimitive.Close
      data-slot={slot}
      aria-label="关闭"
      title="关闭"
      className="absolute right-3 top-3 z-[var(--z-sticky-head)] inline-flex h-8 w-8 items-center justify-center rounded-sm opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100 disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-faint"
    >
      <X className="h-4 w-4" aria-hidden="true" />
      <span className="sr-only">关闭</span>
    </DialogPrimitive.Close>
  );
};
ModalCloseButton.displayName = "ModalCloseButton";

export { ModalCloseButton };
