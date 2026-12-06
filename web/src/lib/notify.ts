/**
 * toast 统一入口：右上角 3 秒（错误类与警示类 8 秒）自动消失、带关闭按钮；
 * 错误类与警示类还必须带一个动作（规范 10.2）：「重试」或「查看详情」。
 *
 * 票 69 起，toast 只负责即时反馈，默认不写通知中心：通知中心只收
 * GET /api/v1/notifications 里需要处理的事（配置/计费/运行三类）。
 * 「登录成功」「已保存」这类成功提示因此不会进入通知中心。
 *
 * 页面只 import { toast } from "@/lib/notify"；不要直接 import sonner，否则时长/
 * 位置/关闭按钮不受 lib/toast-policy 统一约束。需要长期回看的异常走通知接口，
 * 不靠 toast 历史。
 */
import type { ExternalToast } from "sonner";
import { toast as sonnerToast } from "sonner";

import { withToastDefaults, type NotifyErrorOptions } from "@/lib/toast-policy";

export { NOTIFY_ACTION_LABELS, NOTIFY_DURATION_MS, NOTIFY_ERROR_DURATION_MS } from "@/lib/toast-policy";
export type { NotifyAction, NotifyActionLabel, NotifyErrorOptions } from "@/lib/toast-policy";

function plain(message: string, options?: ExternalToast): string | number {
  return sonnerToast(message, withToastDefaults(options));
}

/** 形状与 sonner 的 toast 一致（含 dismiss/promise 等少数直通方法）。 */
export const toast = Object.assign(plain, {
  success: (title: string, options?: ExternalToast) =>
    sonnerToast.success(title, withToastDefaults(options)),
  error: (title: string, options?: NotifyErrorOptions) =>
    sonnerToast.error(title, withToastDefaults(options, "error")),
  info: (title: string, options?: ExternalToast) =>
    sonnerToast.info(title, withToastDefaults(options)),
  warning: (title: string, options?: NotifyErrorOptions) =>
    sonnerToast.warning(title, withToastDefaults(options, "error")),
  message: sonnerToast.message,
  custom: sonnerToast.custom,
  loading: sonnerToast.loading,
  promise: sonnerToast.promise,
  dismiss: sonnerToast.dismiss,
  getHistory: sonnerToast.getHistory,
  getToasts: sonnerToast.getToasts,
}) as typeof sonnerToast;
