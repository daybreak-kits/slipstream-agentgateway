/**
 * toast 统一策略（规范 10.2、DESIGN.md 第 7 节、ADR-052）：常规 3 秒、错误类与警示类
 * 8 秒自动消失，都带常驻关闭按钮；票69 起默认只弹文字提示，不写通知中心。
 * 规范 10.2 要求的「重试/查看详情」动作由 notify 的错误/警示入口承载：标签是封闭集合，
 * 传进来就原样交给 Toaster（动作按钮由 sonner 渲染），不另设第二套弹窗。
 *
 * 位置选右上（DESIGN.md 第 7 节）：避开表格底部、分页条与 sticky 操作列；top 偏移按
 * 64px 顶栏 + 16px 间距下移，不会被顶栏压住。
 */
import type { ExternalToast } from "sonner";

/** 常规时长：成功、信息与不带类型的提示，3 秒。 */
export const NOTIFY_DURATION_MS = 3000;

/** 错误类与警示类共用：至少 8 秒，调用方不能缩短（ADR-052）。 */
export const NOTIFY_ERROR_DURATION_MS = 8000;

/** 错误与警示类提示的固定动作（规范 10.2）：只能是「重试」或「查看详情」。 */
export const NOTIFY_ACTION_LABELS = ["重试", "查看详情"] as const;

export type NotifyActionLabel = (typeof NOTIFY_ACTION_LABELS)[number];

export interface NotifyAction {
  label: NotifyActionLabel;
  onClick: () => void;
}

/**
 * 错误/警示类的 toast 选项：action 标签在类型层封闭到规范允许的两种，
 * 避免出现「关闭」「忽略」这类把异常藏起来的动作。
 */
export type NotifyErrorOptions = Omit<ExternalToast, "action"> & { action?: NotifyAction };

/** 右上，且从顶栏下方出现，不遮挡页面标题/筛选行与表格操作列。 */
export const TOAST_POSITION = "top-right" as const;

/** top 80 = 顶栏 64 + 16 间距；right 16 与页面留白一致。 */
export const TOAST_OFFSET = { top: 80, right: 16 } as const;

/** 同屏最多 3 条，避免堆叠盖住内容。 */
export const TOAST_VISIBLE_COUNT = 3;

/**
 * 先铺开调用方选项，再强制统一时长与关闭按钮（顺序是有意的）。
 * kind="error" 用于错误类与警示类：ADR-052 要求至少 8 秒，调用方给的时长同样被覆盖。
 */
export function withToastDefaults(
  options?: ExternalToast,
  kind: "standard" | "error" = "standard",
): ExternalToast {
  return {
    ...options,
    closeButton: true,
    duration: kind === "error" ? NOTIFY_ERROR_DURATION_MS : NOTIFY_DURATION_MS,
  };
}
