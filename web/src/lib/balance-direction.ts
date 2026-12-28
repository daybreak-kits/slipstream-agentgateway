/**
 * 余额调整方向的前端单一表达：正增=成功绿+上行趋势图标，扣减=危险红+下行趋势图标，零=中性。
 * 颜色只从 semantic-tone 的 toneText 取 token 类；符号、图标与文字标签同时存在，不只靠颜色区分。
 * 仅用于余额变动展示/调账预览，不改变任何金额、权限或后端写入路径。
 */
import { Minus, TrendingDown, TrendingUp, type LucideIcon } from "lucide-react";

import { toneText, type SemanticTone } from "./semantic-tone";

export type BalanceDeltaDirection = "increase" | "decrease" | "neutral";

export interface BalanceDeltaPresentation {
  direction: BalanceDeltaDirection;
  tone: SemanticTone;
  colorClass: string;
  label: string;
  Icon: LucideIcon;
}

export function balanceDeltaPresentation(deltaMicro: number): BalanceDeltaPresentation {
  if (deltaMicro > 0) {
    return {
      direction: "increase",
      tone: "success",
      colorClass: toneText("success"),
      label: "增加余额",
      Icon: TrendingUp,
    };
  }
  if (deltaMicro < 0) {
    return {
      direction: "decrease",
      tone: "danger",
      colorClass: toneText("danger"),
      label: "扣减余额",
      Icon: TrendingDown,
    };
  }
  return {
    direction: "neutral",
    tone: "neutral",
    colorClass: toneText("neutral"),
    label: "余额不变",
    Icon: Minus,
  };
}
