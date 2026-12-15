/**
 * 破坏性动作的提交中口径（票 138）。
 *
 * 提交中禁用只是防重复提交；按规范 7.3 / 7.5，等待中的按钮用进行时文案表达，
 * 并在 title 写明不能重复点击的原因（10.1 第 1 条：按钮不静默禁用）。
 * 删除按钮当前没有确认框（规范 10.3 的「单条删除」口径），双击会发出两次写请求，
 * 所以每个删除入口都要走这两个函数。
 */
export const SUBMIT_PENDING_TITLE = "正在提交，请勿重复点击";

/** 等待态文案：原动词后加「中…」（如「删除」→「删除中…」）；非等待态原样返回。 */
export function pendingLabel(pending: boolean, verb: string): string {
  return pending ? verb + "中…" : verb;
}

/** 禁用原因：等待态写死原因；其余状态用调用方自己的原因（校验、权限、上限等）。 */
export function pendingTitle(pending: boolean, idleTitle?: string): string | undefined {
  return pending ? SUBMIT_PENDING_TITLE : idleTitle;
}
