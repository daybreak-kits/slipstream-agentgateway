/**
 * F03：结果不确定后的「刷新核对」协议（node 环境无 jsdom；确定性 hook 单元格驱动真实
 * useSaveFeedback/SaveFeedback，onReload 用可控 Promise 模拟挂起的真实网络刷新）。
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const state = {
    cursor: 0,
    refCursor: 0,
    effectCursor: 0,
    cells: [] as unknown[],
    refs: [] as Array<{ current: unknown }>,
    effects: [] as Array<{ deps?: unknown[]; cleanup?: (() => void) | void }>,
    pending: [] as Array<{ index: number; effect: () => void | (() => void); deps?: unknown[] }>,
    reset() {
      for (const item of this.effects) item.cleanup?.();
      this.cursor = 0;
      this.refCursor = 0;
      this.effectCursor = 0;
      this.cells = [];
      this.refs = [];
      this.effects = [];
      this.pending = [];
    },
    beginRender() {
      this.cursor = 0;
      this.refCursor = 0;
      this.effectCursor = 0;
    },
  };
  return state;
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState<T>(initial: T | (() => T)) {
      const index = h.cursor++;
      if (!(index in h.cells)) {
        h.cells[index] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      return [
        h.cells[index] as T,
        (next: T | ((previous: T) => T)) => {
          h.cells[index] =
            typeof next === "function" ? (next as (previous: T) => T)(h.cells[index] as T) : next;
        },
      ];
    },
    useRef<T>(initial: T) {
      const index = h.refCursor++;
      if (!(index in h.refs)) h.refs[index] = { current: initial };
      return h.refs[index] as { current: T };
    },
    useEffect(effect: () => void | (() => void), deps?: unknown[]) {
      const index = h.effectCursor++;
      const previous = h.effects[index];
      const changed =
        previous === undefined ||
        deps === undefined ||
        previous.deps === undefined ||
        deps.length !== previous.deps.length ||
        deps.some((value, at) => !Object.is(value, previous.deps?.[at]));
      if (changed) h.pending.push({ index, effect, deps });
    },
  };
});

import { timeoutError } from "@/lib/control-plane/errors";
import {
  SaveFeedback,
  useSaveFeedback,
  type SaveFeedbackController,
  type SaveMutationLike,
  type SaveReload,
} from "./index";
import { refreshActiveQueriesOrThrow } from "./reload";

const captured = vi.hoisted(() => ({ current: null as SaveFeedbackController | null }));

function Probe({ mutation }: { mutation: SaveMutationLike<unknown, unknown> }) {
  const feedback = useSaveFeedback(mutation);
  captured.current = feedback;
  return createElement("span", null, feedback.phase);
}

interface FakeMutation extends SaveMutationLike<unknown, unknown> {
  status: "idle" | "pending" | "success" | "error";
  error: Error | null;
}

function writeErrorMutation(): FakeMutation {
  return {
    status: "error",
    submittedAt: 1000,
    error: timeoutError("/api/v1/policy-bundle", 180_000),
    data: undefined,
    variables: undefined,
    reset: vi.fn(),
  };
}

function renderHook(mutation: FakeMutation): SaveFeedbackController {
  h.beginRender();
  renderToStaticMarkup(createElement(Probe, { mutation }));
  if (captured.current === null) throw new Error("hook 未捕获 controller");
  return captured.current;
}

describe("F03 SaveFeedback.verify 等待 onReload 完成才解锁", () => {
  beforeEach(() => {
    h.reset();
    captured.current = null;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("核对中独立 verifying=true 且 locked 保持；onReload Promise 完成前不 reset/不解锁，重复核对不重复发", async () => {
    const mutation = writeErrorMutation();
    let c = renderHook(mutation);
    expect(c.phase).toBe("uncertain");
    expect(c.locked).toBe(true);
    expect(c.verifying).toBe(false);
    expect(c.reloadError).toBeNull();

    let release!: () => void;
    const onReload = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const pending = c.verify(onReload);
    expect(onReload).toHaveBeenCalledTimes(1);
    c = renderHook(mutation);
    expect(c.verifying).toBe(true);
    expect(c.locked).toBe(true);
    expect(c.phase).toBe("uncertain");
    expect(mutation.reset).not.toHaveBeenCalled();

    // 核对按钮此时渲染不可重复点的加载态（原「刷新核对」仍在但不透明占位；加载文案可见）。
    const html = renderToStaticMarkup(createElement(SaveFeedback, { feedback: c, onReload }));
    expect(html).toContain("核对中…");
    expect(html).toMatch(/disabled=""|disabled/);
    expect(html).toContain('aria-busy="true"');
    await expect(c.verify(onReload)).resolves.toBe(false);
    expect(onReload).toHaveBeenCalledTimes(1);

    release();
    await expect(pending).resolves.toBe(true);
    expect(mutation.reset).toHaveBeenCalledTimes(1);
    const idle: FakeMutation = { ...mutation, status: "idle", error: null };
    c = renderHook(idle);
    expect(c.phase).toBe("idle");
    expect(c.locked).toBe(false);
    expect(c.verifying).toBe(false);
    expect(c.reloadError).toBeNull();
  });

  it("核对失败：保持结果不确定与锁定、就地显示刷新失败并可重试；不清草稿/不 reset，成功后才 idle", async () => {
    const mutation = writeErrorMutation();
    let c = renderHook(mutation);
    let fail = true;
    const onReload = vi.fn(async () => {
      if (fail) throw new Error("读取最新配置失败：网关不可达");
    });
    await expect(c.verify(onReload)).resolves.toBe(false);
    c = renderHook(mutation);
    expect(c.phase).toBe("uncertain");
    expect(c.locked).toBe(true);
    expect(c.verifying).toBe(false);
    expect(c.reloadError).toContain("读取最新配置失败：网关不可达");
    expect(mutation.reset).not.toHaveBeenCalled();

    const html = renderToStaticMarkup(createElement(SaveFeedback, { feedback: c, onReload }));
    expect(html).toContain("刷新核对失败：读取最新配置失败：网关不可达");
    expect(html).toContain("请先刷新核对");
    expect(html).toContain("刷新核对");
    expect(html).not.toContain("这次没有生效");

    fail = false;
    await expect(c.verify(onReload)).resolves.toBe(true);
    expect(onReload).toHaveBeenCalledTimes(2);
    expect(mutation.reset).toHaveBeenCalledTimes(1);
    c = renderHook({ ...mutation, status: "idle", error: null });
    expect(c.phase).toBe("idle");
    expect(c.locked).toBe(false);
    expect(c.reloadError).toBeNull();
  });

  it("没有 onReload 时只退回整页刷新：不提前 reset/解锁", async () => {
    const reload = vi.fn();
    vi.stubGlobal("window", { location: { reload } });
    const mutation = writeErrorMutation();
    const c = renderHook(mutation);
    await expect(c.verify()).resolves.toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(mutation.reset).not.toHaveBeenCalled();
    const after = renderHook(mutation);
    expect(after.phase).toBe("uncertain");
    expect(after.locked).toBe(true);
  });

  it("P0 回归：旧实现（同步 onReload 立即 resolve）会让 verifying 永不出现；现必须真正 await Promise", async () => {
    // 用 microtask 延迟拒绝/成功验证不是只做同步 try 包裹。
    const mutation = writeErrorMutation();
    let c = renderHook(mutation);
    let finish!: () => void;
    const onReload: SaveReload = () => new Promise<void>((resolve) => (finish = resolve));
    const pending = c.verify(onReload);
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    c = renderHook(mutation);
    expect(c.verifying).toBe(true);
    expect(mutation.reset).not.toHaveBeenCalled();
    finish();
    await expect(pending).resolves.toBe(true);
  });
});

describe("F03 通用异步刷新核对：await invalidate 完成且读取失败向上抛", () => {
  it("等待所有 invalidate Promise settle；活跃查询读取失败时 reject 原错误供 SaveFeedback 保留锁定", async () => {
    const releases: Array<() => void> = [];
    const invalidateQueries = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releases.push(resolve);
        }),
    );
    const failedQuery = {
      isActive: () => true,
      state: { status: "error", error: new Error("刷新配置状态失败") },
    };
    const inactiveError = {
      isActive: () => false,
      state: { status: "error", error: new Error("无关后台查询错误") },
    };
    const qc = {
      invalidateQueries,
      getQueryCache: () => ({ findAll: () => [failedQuery, inactiveError] }),
    } as unknown as QueryClient;
    let settled = false;
    let outcome: unknown;
    const pending = refreshActiveQueriesOrThrow(qc, [["config-revisions"], ["config-status"]]).then(
      () => {
        settled = true;
      },
      (error: unknown) => {
        settled = true;
        outcome = error;
      },
    );
    await Promise.resolve();
    expect(invalidateQueries).toHaveBeenCalledTimes(2);
    expect(settled).toBe(false);
    releases.forEach((resolve) => resolve());
    await pending;
    expect(settled).toBe(true);
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toBe("刷新配置状态失败");
  });

  it("所有活跃查询重新读取成功后 resolve；仅未激活的旧错误不影响本次核对", async () => {
    const qc = {
      invalidateQueries: vi.fn(async () => undefined),
      getQueryCache: () => ({
        findAll: () => [
          { isActive: () => true, state: { status: "success", error: null } },
          { isActive: () => false, state: { status: "error", error: new Error("旧错误") } },
        ],
      }),
    } as unknown as QueryClient;
    await expect(refreshActiveQueriesOrThrow(qc, [["config-status"]])).resolves.toBeUndefined();
  });
});
