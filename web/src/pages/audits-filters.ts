/**
 * 审计筛选的交互规则（票 53）：操作者/动作是子串筛选，输入框在回车或失焦时应用。
 *
 * 抽成纯函数是为了在 vitest（当前无 DOM 环境）里验证「回车/失焦才应用、其他按键不应用」，
 * 页面只负责把事件转发进来；真正的请求仍由 applyFilters 发。
 */
export type AuditFilterSignal = "keydown" | "blur";


/** 键盘事件是否该触发筛选：只有非输入法组字中的 Enter。 */
export function auditFilterTriggers(
  signal: AuditFilterSignal,
  key = "",
  composing = false,
): boolean {
  if (signal === "keydown" && composing) return false;
  return signal === "blur" || key === "Enter";
}

/** 页面事件处理器：命中规则时执行 apply（不命中什么都不做）。 */
export function runAuditFilterInteraction(
  signal: AuditFilterSignal,
  key: string,
  apply: () => void,
  composing = false,
): void {
  if (auditFilterTriggers(signal, key, composing)) apply();
}

/** 草稿 → 实际筛选值：去首尾空白；空串表示不过滤。 */
export function auditFilterValues(draft: { actor: string; action: string }): {
  actor: string;
  action: string;
} {
  return { actor: draft.actor.trim(), action: draft.action.trim() };
}
