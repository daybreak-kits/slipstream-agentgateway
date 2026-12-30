import type * as React from "react";

/**
 * 弹框统一键盘契约（spec「交互与界面-弹框」/ D11；User Story 41-44）。
 *
 * 全站弹框共用这一份判定，页面不再各写一套：
 * - Enter 触发主操作；输入法组合中（compositionstart 未结束）不触发；
 * - 焦点在按钮/链接上时 Enter 交给原生激活，不重复触发主操作；
 * - 多行输入（textarea）里 Enter 只换行，不提交；
 * - 提交中（submitDisabled）不再发起主操作。
 */

/** 自定义 Enter 处理可传入的最小事件形状；React/原生键盘事件均满足。 */
export interface ComposingKeyboardEvent {
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
  isComposing?: boolean;
  keyCode?: number;
}

/**
 * Enter 是否处于输入法组合中：组合中的 Enter 只用于选词。
 * 所有绕过 DialogContent 的自定义 Enter 处理（列表行内编辑、价格行、筛选输入等）也应先调用本函数，
 * 同时认出 React 原生事件的 isComposing 与 Chromium/Safari 老内核的 keyCode 229。
 */
export function isComposingEvent(
  event: ComposingKeyboardEvent | React.KeyboardEvent | KeyboardEvent,
): boolean {
  const candidate = event as ComposingKeyboardEvent;
  const native = candidate.nativeEvent;
  if (native?.isComposing === true || native?.keyCode === 229) return true;
  if (candidate.isComposing === true) return true;
  // 老内核用 keyCode 229 表示「组合中的按键」。
  return candidate.keyCode === 229;
}

/** 目标元素是否会用 Enter 自己激活（按钮/链接/菜单项）：这类目标不重复触发主操作。 */
export function isSelfActivatingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.closest("button, a[href], [role='button'], [role='menuitem'], [role='option']") !== null
  );
}

/**
 * 弹框里的第一个可输入元素（表单型弹框的默认落焦点）。
 * 跳过文件选择、隐藏元素（自身 hidden / aria-hidden 或被隐藏祖先包裹）以及不可见元素，
 * 避免落到 display:none 的隐藏 input 上。
 */
export function findFirstInput(root: HTMLElement | null): HTMLElement | null {
  if (!root) return null;
  const candidates = root.querySelectorAll<HTMLElement>(
    "input:not([type='hidden']):not([type='file']):not([disabled]):not([aria-disabled='true']), textarea:not([disabled]):not([aria-disabled='true']), select:not([disabled]):not([aria-disabled='true']), [contenteditable='true']:not([aria-disabled='true'])",
  );
  for (const el of candidates) {
    if (el.closest("[hidden], [aria-hidden='true'], [inert]")) continue;
    if (typeof el.getClientRects === "function" && el.getClientRects().length === 0) continue;
    return el;
  }
  return null;
}
