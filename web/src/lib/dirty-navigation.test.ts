import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import {
  dirtyDescription,
  isDirty,
  registerDirtySource,
  unregisterDirtySource,
} from "./dirty-state";

/**
 * 票 143：脏守卫覆盖浏览器后退与顶栏导航。
 *
 * 这里锁两件事：① 共享脏状态通道的注册/注销语义（顶栏与守卫框读同一份）；
 * ② 各条离开路径确实接在通道上（源码契约；渲染后的拦截行为由 lead 的浏览器
 * 验收补位，node 环境没有 DOM）。
 */
const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("共享脏状态通道", () => {
  const registered: symbol[] = [];
  afterEach(() => {
    for (const id of registered.splice(0)) unregisterDirtySource(id);
  });
  const register = (description?: string): symbol => {
    const id = registerDirtySource(description);
    registered.push(id);
    return id;
  };

  it("注册后算脏，注销后恢复干净", () => {
    expect(isDirty()).toBe(false);
    const id = register();
    expect(isDirty()).toBe(true);
    unregisterDirtySource(id);
    expect(isDirty()).toBe(false);
  });

  it("多个源里任意一个脏就算脏，说明取第一条非空", () => {
    register();
    expect(dirtyDescription()).toBeUndefined();
    register("价目草稿未保存");
    expect(isDirty()).toBe(true);
    expect(dirtyDescription()).toBe("价目草稿未保存");
  });
});

describe("离开路径都过守卫", () => {
  it("页面级守卫把脏标记注册进通道，不再自己渲染确认框", () => {
    const hook = read("./use-dirty-guard.tsx");
    expect(hook).toContain("useDirtySource(dirty, description)");
    expect(hook).not.toContain("ConfirmDialog");
  });

  it("全局守卫拦浏览器后退并回填历史状态", () => {
    const guard = read("../components/layout/dirty-navigation-guard.tsx");
    expect(guard).toContain('window.addEventListener("popstate"');
    expect(guard).toContain("window.history.pushState(restored.state ?? null");
    expect(guard).toContain("blockedHandler?.(target)");
  });

  it("全局守卫拦程序化跳转：包装 NavigationContext 的 push 与 replace", () => {
    const guard = read("../components/layout/dirty-navigation-guard.tsx");
    expect(guard).toContain("UNSAFE_NavigationContext.Provider");
    expect(guard).toContain("push: (...args");
    expect(guard).toContain("replace: (...args");
  });

  it("全局守卫挂在路由内（main.tsx），覆盖全部页面与顶栏", () => {
    const main = read("../main.tsx");
    expect(main).toContain("<DirtyNavigationGuard>");
    expect(main.indexOf("<BrowserRouter>")).toBeLessThan(main.indexOf("<DirtyNavigationGuard>"));
  });

  it("顶栏的用户设置与退出登录都走 requestLeave", () => {
    const topbar = read("../components/layout/topbar.tsx");
    expect(topbar).toContain("useRequestLeave()");
    expect(topbar).toContain('requestLeave(() => navigate("/settings"))');
    expect(topbar).toContain("const onLogout = () => requestLeave(performLogout);");
  });

  it("确认文案沿用「放弃修改？」并写明关闭后将丢失", () => {
    const channel = read("./dirty-state.ts");
    expect(channel).toContain('DIRTY_GUARD_TITLE = "放弃修改？"');
    expect(channel).toContain("关闭后将丢失");
  });
});
