import { useEffect, useRef } from "react";

/**
 * 共享脏状态通道（W15 票 143；票 144、145 复用同一份）。
 *
 * 页面级守卫（useDirtyGuard）与弹窗草稿守卫各自往这里注册一个「我脏了」的源，
 * 顶栏、离页确认框与全局导航守卫读同一份：任何一处注册都会让全站的离页动作
 * （链接、浏览器后退/前进、程序化跳转）先问一句「放弃修改？」。
 *
 * 注册时带上「丢了什么」的说明，确认框优先用第一条非空说明。
 */
const sources = new Map<symbol, string | undefined>();

/** 确认框文案（DESIGN.md 第 8 节登记的「放弃修改？」口径；ADR-044 要求写明关闭后将丢失）。 */
export const DIRTY_GUARD_TITLE = "放弃修改？";
export const DIRTY_GUARD_CONFIRM_LABEL = "放弃修改";
export const DIRTY_GUARD_DESCRIPTION = "关闭后将丢失未保存的修改；保存后再离开可保留配置。";

export function registerDirtySource(description?: string): symbol {
  const id = Symbol("dirty");
  sources.set(id, description);
  return id;
}

export function unregisterDirtySource(id: symbol): void {
  sources.delete(id);
}

/** 当前页有没有未保存改动。 */
export function isDirty(): boolean {
  return sources.size > 0;
}

/** 第一条带说明的丢失提示（各页面自己写丢了什么）。 */
export function dirtyDescription(): string | undefined {
  for (const description of sources.values()) if (description) return description;
  return undefined;
}

/**
 * 把一个脏标记注册进通道：dirty 为真时注册，转 false 或组件卸载时自动注销。
 * 页面级守卫与弹窗草稿守卫都用它，不再各自持有一份确认框。
 */
export function useDirtySource(dirty: boolean, description?: string): void {
  const idRef = useRef<symbol | null>(null);
  if (idRef.current === null) idRef.current = Symbol("dirty");
  useEffect(() => {
    if (!dirty) return;
    const id = idRef.current as symbol;
    sources.set(id, description);
    return () => {
      unregisterDirtySource(id);
    };
  }, [dirty, description]);
}
