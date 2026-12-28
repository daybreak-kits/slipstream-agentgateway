import { afterEach, describe, expect, it, vi } from "vitest";

import {
  blocksLeave,
  dirtyDescription,
  isDirty,
  registerDirtySource,
  unregisterDirtySource,
} from "./dirty-state";
import {
  createLeaveCoordinator,
  type LeaveOutcome,
  type LeavePrompt,
  type LeaveRequestOptions,
} from "./leave-request";

const registered: symbol[] = [];

function makeDirty(description = "价目草稿未保存"): void {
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
  return { coordinator, current: () => current, nonNullPrompts };
}

afterEach(() => {
  for (const id of registered.splice(0)) unregisterDirtySource(id);
});

describe("共享离页请求的结算契约（D3）", () => {
  it("脏页普通离开保留既有确认：取消不执行可再问，确认执行一次并结算 left", async () => {
    makeDirty();
    const { coordinator, current, nonNullPrompts } = harness();
    const run = vi.fn();
    const settled: LeaveOutcome[] = [];
    const cancelled = coordinator.request(run, {
      onSettled: (outcome) => settled.push(outcome),
    });
    expect(current()?.description).toContain("价目草稿未保存");
    expect(run).not.toHaveBeenCalled();
    coordinator.cancel();
    await expect(cancelled).resolves.toBe("cancelled");
    expect(run).not.toHaveBeenCalled();
    expect(settled).toEqual(["cancelled"]);
    expect(current()).toBeNull();

    const confirmedRun = vi.fn();
    const confirmed = coordinator.request(confirmedRun, {
      title: "确认离开？",
      onSettled: (outcome) => settled.push(outcome),
    });
    expect(current()?.title).toBe("确认离开？");
    expect(nonNullPrompts).toHaveLength(2);
    await expect(coordinator.confirm()).resolves.toBe("left");
    await expect(confirmed).resolves.toBe("left");
    expect(confirmedRun).toHaveBeenCalledTimes(1);
    expect(settled).toEqual(["cancelled", "left"]);
    expect(current()).toBeNull();
    expect(coordinator.isLeaving()).toBe(true);
    coordinator.resetLeaving();
    expect(coordinator.isLeaving()).toBe(false);
  });

  it("无脏标记直接放行：beforeRun → run → onSettled 各一次", async () => {
    const { coordinator, current } = harness();
    expect(isDirty()).toBe(false);
    const events: string[] = [];
    const outcome = await coordinator.request(
      () => {
        events.push("run");
      },
      {
        beforeRun: () => events.push("beforeRun"),
        onSettled: (result) => events.push("onSettled:" + result),
      },
    );
    expect(outcome).toBe("left");
    expect(events).toEqual(["beforeRun", "run", "onSettled:left"]);
    expect(current()).toBeNull();
  });

  it("确认后执行抛错：结算 failed、清提示并释放 leaving，下一次仍可确认离开", async () => {
    makeDirty();
    const { coordinator, current, nonNullPrompts } = harness();
    const error = new Error("navigation blocked");
    const onSettled = vi.fn();
    const failed = coordinator.request(
      () => {
        throw error;
      },
      { onSettled },
    );
    await expect(coordinator.confirm()).resolves.toBe("failed");
    await expect(failed).resolves.toBe("failed");
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith("failed", error);
    expect(current()).toBeNull();
    expect(coordinator.isLeaving()).toBe(false);

    const nextRun = vi.fn();
    const retried = coordinator.request(nextRun);
    expect(nonNullPrompts).toHaveLength(2);
    await expect(coordinator.confirm()).resolves.toBe("left");
    await expect(retried).resolves.toBe("left");
    expect(nextRun).toHaveBeenCalledTimes(1);
  });

  it("确认后异步拒绝同样结算 failed，不永久停在 leaving", async () => {
    makeDirty();
    const { coordinator, current } = harness();
    const error = new Error("async navigation failed");
    const onSettled: NonNullable<LeaveRequestOptions["onSettled"]> = vi.fn();
    const rejected = coordinator.request(() => Promise.reject(error), { onSettled });
    await expect(coordinator.confirm()).resolves.toBe("failed");
    await expect(rejected).resolves.toBe("failed");
    expect(onSettled).toHaveBeenCalledWith("failed", error);
    expect(current()).toBeNull();
    expect(coordinator.isLeaving()).toBe(false);
  });
});
