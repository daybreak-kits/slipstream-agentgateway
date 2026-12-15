import type { ReactNode } from "react";

import { useDirtySource } from "@/lib/dirty-state";

/**
 * 页面级未保存守卫（W4-G 抽取，W15 票 143 接入共享脏状态通道）。
 *
 * 这里只负责「把本页的脏标记注册进通道」，不再自己渲染确认框：确认框、<a> 点击、
 * 刷新/关闭、浏览器前进后退与程序化跳转统一由路由内的 DirtyNavigationGuard
 * （main.tsx）处理，顶栏读到的也是同一个标记。返回值保留（恒为 null）只是为了
 * 不改动调用点的渲染写法。
 *
 * allowWithin：分区级守卫在本页内部的地址前缀，同页其它页签照常切换（票 144）。
 */
export function useDirtyGuard(
  dirty: boolean,
  description?: string,
  allowWithin?: string,
): ReactNode {
  useDirtySource(dirty, description, allowWithin);
  return null;
}
