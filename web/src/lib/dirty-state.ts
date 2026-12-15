import { useEffect, useRef } from "react";

/**
 * 共享脏状态通道（W15 票 143；票 144、145 复用同一份）。
 *
 * 各页面（或分区）用 useDirtyGuard 往这里注册一个「我脏了」的源，顶栏、离页确认框
 * 与全局导航守卫读同一份：任何一处注册都会让全站的离页动作（链接、浏览器后退/前进、
 * 程序化跳转）先问一句「放弃修改？」。弹窗草稿不注册进通道，它由 useDialogDraftGuard
 * 在自己的关窗路径（Esc、遮罩、取消）上确认。
 *
 * 注册时带上「丢了什么」的说明，确认框优先用第一条非空说明；分区级的守卫还可以
 * 带一个放行前缀，让同页其它页签照常切换（票 144：个人资料分区改显示名时不拦
 * 切到「主题」「我的花费」）。
 */
interface DirtySource {
  description?: string;
  /** 这个源不拦的地址前缀（同页分区用）；不填表示整个页面都拦。 */
  allowWithin?: string;
}

const sources = new Map<symbol, DirtySource>();

/** 确认框文案（DESIGN.md 第 8 节登记的「放弃修改？」口径；ADR-044 要求写明关闭后将丢失）。 */
export const DIRTY_GUARD_TITLE = "放弃修改？";
export const DIRTY_GUARD_CONFIRM_LABEL = "放弃修改";
export const DIRTY_GUARD_DESCRIPTION = "关闭后将丢失未保存的修改；保存后再离开可保留配置。";

export function registerDirtySource(description?: string, allowWithin?: string): symbol {
  const id = Symbol("dirty");
  sources.set(id, { description, allowWithin });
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
  for (const source of sources.values()) if (source.description) return source.description;
  return undefined;
}

function within(prefix: string | undefined, pathname: string): boolean {
  if (!prefix) return false;
  return pathname === prefix || pathname.startsWith(prefix + "/");
}

/**
 * 这次离页到 targetPathname 要不要拦：不传目标地址（刷新、关闭标签页、退出登录
 * 这类没有目的地的动作）一律按「拦」处理；传了地址时，只有所有脏源都放行该地址
 * 才放行，任何一个页面级脏源仍然拦。
 */
export function blocksLeave(targetPathname?: string): boolean {
  if (sources.size === 0) return false;
  if (targetPathname === undefined) return true;
  for (const source of sources.values()) {
    if (!within(source.allowWithin, targetPathname)) return true;
  }
  return false;
}

/**
 * 把一个脏标记注册进通道：dirty 为真时注册，转 false 或组件卸载时自动注销。
 * 页面级守卫与弹窗草稿守卫都用它，不再各自持有一份确认框。
 */
export function useDirtySource(dirty: boolean, description?: string, allowWithin?: string): void {
  const idRef = useRef<symbol | null>(null);
  if (idRef.current === null) idRef.current = Symbol("dirty");
  useEffect(() => {
    if (!dirty) return;
    const id = idRef.current as symbol;
    sources.set(id, { description, allowWithin });
    return () => {
      unregisterDirtySource(id);
    };
  }, [dirty, description, allowWithin]);
}
