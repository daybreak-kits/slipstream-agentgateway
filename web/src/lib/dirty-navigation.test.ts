import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import {
  blocksLeave,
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
    expect(hook).toContain("useDirtySource(dirty, description, allowWithin)");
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

describe("票 144：分区级脏标记与弹窗草稿守卫", () => {
  const registered: symbol[] = [];
  afterEach(() => {
    for (const id of registered.splice(0)) unregisterDirtySource(id);
  });

  it("带放行范围的分区标记：同页页签放行，离开本页仍拦", () => {
    registered.push(registerDirtySource("显示名改动还没保存", "/settings"));
    expect(blocksLeave("/settings/theme")).toBe(false);
    expect(blocksLeave("/settings/profile")).toBe(false);
    expect(blocksLeave("/settings")).toBe(false);
    expect(blocksLeave("/users")).toBe(true);
    // 刷新/关闭没有目标地址，一律拦。
    expect(blocksLeave()).toBe(true);
  });

  it("不带放行范围的页面级标记照旧拦同页", () => {
    registered.push(registerDirtySource("网关策略未保存"));
    expect(blocksLeave("/settings/theme")).toBe(true);
  });

  it("多个源里有一个要拦就拦：页面级标记压过分区放行", () => {
    registered.push(registerDirtySource("显示名改动还没保存", "/settings"));
    registered.push(registerDirtySource("价目草稿未保存"));
    expect(blocksLeave("/settings/theme")).toBe(true);
  });

  it("全局守卫按目标地址判断，分区放行才真正生效", () => {
    const guard = read("../components/layout/dirty-navigation-guard.tsx");
    // 程序化跳转把目标地址交给 requestLeave，站内链接先算目标路径，两者都不能退回「只看脏不脏」。
    expect(guard).toContain("requestLeave(run, targetPathname)");
    expect(guard).toContain("blocksLeave(linkPathname(href))");
    expect(guard).toContain("shouldBlock: (targetPathname) => blocksLeave(targetPathname)");
  });

  it("个人资料分区接页面级脏守卫，并放行同页页签", () => {
    const settings = read("../pages/settings.tsx");
    expect(settings).toContain("useDirtyGuard(");
    expect(settings).toContain('"/settings"');
  });

  it("改密弹窗接弹窗草稿守卫：三个密码框任一有输入就算脏", () => {
    const dialog = read("../components/users/change-password-dialog.tsx");
    const guardCall = dialog.match(/useDialogDraftGuard\(\{[\s\S]*?\}\);/)?.[0] ?? "";
    expect(guardCall).toContain('oldPassword !== ""');
    expect(guardCall).toContain('newPassword !== ""');
    expect(guardCall).toContain('confirmPassword !== ""');
    expect(guardCall).toContain("关闭后将丢失");
    // Esc/遮罩（onOpenChange）与「取消」都过守卫；直连 close/onClose 会绕过确认。
    expect(dialog).toMatch(/onOpenChange=\{\(next\) => \{[\s\S]{0,60}guard\.requestClose\(\)/);
    expect(dialog).toMatch(/onClick=\{guard\.requestClose\}/);
    expect(dialog).not.toMatch(/onClick=\{close\}/);
    expect(dialog).toContain("{guard.confirmNode}");
  });

  it("价目导入的脏按「已选文件且解析成功」算：解析失败不拦", () => {
    const io = read("../components/pricing/price-io.tsx");
    const guardCall = io.match(/useDialogDraftGuard\(\{[\s\S]*?\}\);/)?.[0] ?? "";
    expect(guardCall).toContain("dirty: parsed !== null");
    expect(guardCall).toContain("关闭后将丢失");
    expect(io).toMatch(/onOpenChange=\{\(open\) => \{[\s\S]{0,60}guard\.requestClose\(\)/);
    expect(io).toMatch(/onClick=\{guard\.requestClose\}/);
    // 导入成功的 onClose 是提交完成的收尾，不算用户关窗，允许直连。
    expect(io).toContain("{guard.confirmNode}");
  });
});
