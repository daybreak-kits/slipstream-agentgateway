import type { OnboardingOut } from "@/generated/contract";

import type { OperationOptions } from "../types";

/**
 * 首装清单状态（W10 票 64 乙-1）：GET /api/v1/onboarding 的只读回执。
 *
 * 字段与后端响应模型同源（generated/contract），只回答「每一步做完没有」：
 * 布尔与计数，没有金额、没有密钥材料、没有别人的账号。
 */
export type OnboardingStatus = OnboardingOut;

/** 清单查询键：签发密钥、充值、试一次成功后失效，页面数字立刻跟上。 */
export const ONBOARDING_QUERY_KEY = ["onboarding"] as const;

export interface OnboardingOperations {
  /** GET /api/v1/onboarding：当前登录人的清单事实（登录即可读）。 */
  status(options?: OperationOptions): Promise<OnboardingStatus>;
}
