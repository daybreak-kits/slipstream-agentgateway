import { Toaster as Sonner, type ToasterProps } from "sonner";

import {
  NOTIFY_DURATION_MS,
  TOAST_OFFSET,
  TOAST_POSITION,
  TOAST_VISIBLE_COUNT,
} from "@/lib/toast-policy";
import { useTheme } from "@/lib/theme";

/**
 * 全局唯一 Toaster：右上角常规 3 秒（错误与警示 8 秒，由 lib/toast-policy 按类型给定）
 * 自动消失 + 常驻手动关闭；票69 起只做即时反馈，不写通知中心。
 * 右上并下移 80px（顶栏 64 + 16）是为了不压住表格底部、分页条与 sticky 操作列。
 */
export function Toaster(props: ToasterProps) {
  const { resolved } = useTheme();
  return (
    <Sonner
      theme={resolved}
      className="toaster group"
      position={TOAST_POSITION}
      offset={TOAST_OFFSET}
      visibleToasts={TOAST_VISIBLE_COUNT}
      closeButton
      toastOptions={{
        duration: NOTIFY_DURATION_MS,
        closeButton: true,
        classNames: {
          toast:
            // Toast 是最高一档浮层：大档阴影（规范 5.3），层级在 index.css 里给 --z-toast。
            "group toast group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg",
          description: "group-[.toast]:text-muted-foreground",
          actionButton: "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton: "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
          closeButton:
            "group-[.toast]:bg-surface-2 group-[.toast]:text-body group-[.toast]:border-border",
        },
      }}
      {...props}
    />
  );
}
