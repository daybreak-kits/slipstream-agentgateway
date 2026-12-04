/**
 * 模型词表的纯窄化函数（W10 票 66：契约列是字符串、界面按字面量联合分支）。
 *
 * 放在 lib 而不是 components，是因为组合根（control-plane 适配器）也要用：
 * 适配器不能反向依赖 components（会把 UI 词表与 playground chat 模块拖进首包）。
 */

import type { ModelParamsSource, ModelTypeSource, RoutingMode } from "@/types";

/** 契约里路由策略是 string 列；未知值回落到后端默认 failover。 */
export function asRoutingMode(value: string | null | undefined): RoutingMode {
  return value === "weighted" || value === "conditional" ? value : "failover";
}

/** 契约里 model_type_source 是 string 列；界面按三档词表分支。 */
export function asModelTypeSource(value: string | null | undefined): ModelTypeSource {
  return value === "upstream" || value === "manual" ? value : "default";
}

/** 契约里 params_source 是 string 列；界面只区分「models.dev 兑入」与「人手录入」。 */
export function asParamsSource(value: string | null | undefined): ModelParamsSource {
  return value === "models.dev" ? "models.dev" : "manual";
}
