import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  blocksLeave,
  dirtyDescription,
  registerDirtySource,
  unregisterDirtySource,
} from "./dirty-state";
import { createLeaveCoordinator, type LeavePrompt, type LeaveRequest } from "./leave-request";
import { subscribeSessionExpiredLogin } from "./session-expiry-leave";
import { clearSessionEnded, notifySessionEnded, sessionEndedPending } from "./session-expired";

const registered: symbol[] = [];
const unsubscribers: (() => void)[] = [];

function stubWindow(pathname = "/users", search = "?page=2"): void {
  vi.stubGlobal("window", {
    location: { pathname, search, hash: "", assign: vi.fn() },
  });
}

function makeDirty(description = "成员编排还没保存"): void {
  registered.push(registerDirtySource(description));
}

function harness() {
  let current: LeavePrompt | null = null;
  const nonNullPrompts: LeavePrompt[] = [];
  const coordinator = createLeaveCoordinator({
    shouldBlock: (target) => blocksLeave(target),
    defaultDescription: () => dirtyDescription() ?? "关闭后将丢失未保存的修改",
    onPendingChange: (next) => {
      current = next;
      if (next) nonNullPrompts.push(next);
    },
  });
  // 与 DirtyNavigationGuard 提供的 useRequestLeave 同形。
  const requestLeave: LeaveRequest = (run, options) => coordinator.request(run, options);
  return { coordinator, requestLeave, current: () => current, nonNullPrompts };
}

beforeEach(() => {
  clearSessionEnded();
});

afterEach(() => {
  for (const unsubscribe of unsubscribers.splice(0)) unsubscribe();
  for (const id of registered.splice(0)) unregisterDirtySource(id);
  clearSessionEnded();
  vi.unstubAllGlobals();
});

describe("D3：脏页 401 → 取消保留编辑 → 后续 401 仍可再提示", () => {
  it("取消两次两次都弹框；同一窗并发三个 401 只弹一个；保留未保存编辑", () => {
    stubWindow();
    makeDirty();
    const h = harness();
    const assign = vi.fn();
    unsubscribers.push(subscribeSessionExpiredLogin(h.requestLeave, assign));

    notifySessionEnded("UNAUTHORIZED");
    expect(h.current()?.title).toBe("登录状态已失效");
    expect(h.current()?.description).toContain("成员编排还没保存");
    expect(h.nonNullPrompts).toHaveLength(1);
    expect(assign).not.toHaveBeenCalled();
    // 提示在途期间轮询/并发请求继续 401：只保留当前这一个提示。
    notifySessionEnded("HTTP_401");
    notifySessionEnded("HTTP_401");
    expect(h.nonNullPrompts).toHaveLength(1);
    expect(h.current()).not.toBeNull();
    expect(sessionEndedPending()).not.toBeNull();

    h.coordinator.cancel();
    expect(h.current()).toBeNull();
    expect(sessionEndedPending()).toBeNull();
    expect(assign).not.toHaveBeenCalled();

    // 第一次取消已结算；下一轮轮询的 401 必须重新提示，而不是被永久吞掉。
    notifySessionEnded("HTTP_401");
    expect(h.nonNullPrompts).toHaveLength(2);
    expect(h.current()?.description).toContain("成员编排还没保存");
    notifySessionEnded("HTTP_401");
    expect(h.nonNullPrompts).toHaveLength(2);

    h.coordinator.cancel();
    expect(h.current()).toBeNull();
    expect(sessionEndedPending()).toBeNull();
    expect(assign).not.toHaveBeenCalled();
  });

  it("确认离开：整页 assign 前已清 pending，跳转地址保留回跳与失效标记", async () => {
    stubWindow("/models/public/pm_01", "?tab=basic");
    makeDirty("公开模型备注未保存");
    const h = harness();
    const pendingDuringAssign: unknown[] = [];
    const assign = vi.fn((_href: string) => {
      pendingDuringAssign.push(sessionEndedPending());
    });
    unsubscribers.push(subscribeSessionExpiredLogin(h.requestLeave, assign));
    notifySessionEnded("UNAUTHORIZED");

    await expect(h.coordinator.confirm()).resolves.toBe("left");
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign.mock.calls[0]?.[0]).toBe(
      "/login?next=%2Fmodels%2Fpublic%2Fpm_01%3Ftab%3Dbasic&session=expired",
    );
    expect(pendingDuringAssign).toEqual([null]);
    expect(sessionEndedPending()).toBeNull();
    expect(h.current()).toBeNull();
  });

  it("无未保存内容：401 直接整页跳登录，不在确认框停留且每次都能处理", () => {
    stubWindow("/dashboard", "");
    const h = harness();
    const pendingDuringAssign: unknown[] = [];
    const assign = vi.fn((_href: string) => {
      pendingDuringAssign.push(sessionEndedPending());
    });
    unsubscribers.push(subscribeSessionExpiredLogin(h.requestLeave, assign));

    notifySessionEnded("UNAUTHORIZED");
    expect(h.nonNullPrompts).toHaveLength(0);
    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign.mock.calls[0]?.[0]).toBe("/login?next=%2Fdashboard&session=expired");
    expect(pendingDuringAssign).toEqual([null]);
    expect(sessionEndedPending()).toBeNull();

    notifySessionEnded("HTTP_401");
    expect(assign).toHaveBeenCalledTimes(2);
    expect(pendingDuringAssign).toEqual([null, null]);
    expect(sessionEndedPending()).toBeNull();
  });

  it("确认后的整页跳转抛错：仍已结算且解除 leaving，后续 401 能再次提示", async () => {
    stubWindow();
    makeDirty();
    const h = harness();
    const assign = vi.fn((_href: string): void => {
      throw new Error("navigation blocked");
    });
    unsubscribers.push(subscribeSessionExpiredLogin(h.requestLeave, assign));
    notifySessionEnded("UNAUTHORIZED");

    await expect(h.coordinator.confirm()).resolves.toBe("failed");
    expect(sessionEndedPending()).toBeNull();
    expect(h.current()).toBeNull();
    expect(h.coordinator.isLeaving()).toBe(false);

    assign.mockImplementation(() => {});
    notifySessionEnded("HTTP_401");
    expect(h.nonNullPrompts).toHaveLength(2);
    expect(h.current()).not.toBeNull();
    expect(sessionEndedPending()).not.toBeNull();
  });

  it("非会话的普通离开（取消或确认）不误清正在途的会话 pending", async () => {
    stubWindow();
    makeDirty();
    const h = harness();
    // 没有注册会话监听器：pending 代表另一条仍在途的会话失效提示。
    notifySessionEnded("UNAUTHORIZED");
    const inFlight = sessionEndedPending();
    expect(inFlight).toEqual({ code: "UNAUTHORIZED" });

    const ordinaryRun = vi.fn();
    const cancelled = h.coordinator.request(ordinaryRun, {
      title: "放弃修改？",
      description: "关闭后将丢失未保存的修改",
    });
    expect(h.current()?.title).toBe("放弃修改？");
    h.coordinator.cancel();
    await expect(cancelled).resolves.toBe("cancelled");
    expect(ordinaryRun).not.toHaveBeenCalled();
    expect(sessionEndedPending()).toBe(inFlight);

    const confirmed = h.coordinator.request(ordinaryRun, { title: "放弃修改？" });
    await expect(h.coordinator.confirm()).resolves.toBe("left");
    await expect(confirmed).resolves.toBe("left");
    expect(ordinaryRun).toHaveBeenCalledTimes(1);
    expect(sessionEndedPending()).toBe(inFlight);
  });
});
