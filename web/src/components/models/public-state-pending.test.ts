import { QueryClient, MutationObserver } from "@tanstack/query-core";
import { afterEach, describe, expect, it } from "vitest";

import {
  publicStateBatchButtonPending,
  publicStateRowPending,
  type PublicStateMutationVariables,
  type PublicStateRow,
} from "./public-state";

type Pending = {
  promise: Promise<unknown>;
  /** MutationObserver.mutate 的完成信号：onSuccess/onError 与终态通知处理完才 settle。 */
  done: Promise<void>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
};
const clients: QueryClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
});

function rowOf(publicState: PublicStateRow["public_state"], id: string): PublicStateRow {
  return {
    public_state: publicState,
    direct_public_model_id: id,
    enabled: true,
    upstream_id: "up_01",
  };
}

/** 用真实的 @tanstack/query-core MutationObserver 产生 pending/success/error 状态，不用手写假 isPending。 */
function observePendingMutation() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  clients.push(client);
  const queued: Pending[] = [];
  const observer = new MutationObserver<unknown, Error, PublicStateMutationVariables>(client, {
    // mutationFn 在 mutate 触发的实际执行阶段才被调用：从队列取出测试预先创建、可手动结算的 Promise。
    mutationFn: () => {
      const pending = queued.shift();
      if (!pending) throw new Error("测试没有预先排队待结算请求");
      return pending.promise;
    },
  });
  let latest = observer.getCurrentResult();
  const unsubscribe = observer.subscribe((result) => {
    latest = result;
  });
  const state = () => ({ isPending: latest.isPending, variables: latest.variables });
  const start = (variables: PublicStateMutationVariables): Pending => {
    let resolve!: Pending["resolve"];
    let reject!: Pending["reject"];
    const promise = new Promise<unknown>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const pending = { promise, done: Promise.resolve(), resolve, reject };
    queued.push(pending);
    // 失败由测试主动触发；两臂都归一为 done，避免未处理拒绝干扰断言。
    pending.done = observer.mutate(variables).then(
      () => undefined,
      () => undefined,
    );
    return pending;
  };
  return { observer, state, start, unsubscribe };
}

describe("M1 公开状态 mutation pending 精确归因（真实 MutationObserver 状态）", () => {
  const publicA = rowOf("public", "pmdl_a");
  const publicB = rowOf("public", "pmdl_b");
  const internalC = rowOf("internal", "pmdl_c");

  it("单行隐藏：只有目标公开行显示隐藏中；其它同行/内部行/两条批量按钮都不假 loading", async () => {
    const { state, start, unsubscribe } = observePendingMutation();
    const request = { ids: ["pmdl_a"], action: "disable" as const, scope: "row" as const };
    const pending = start(request);
    expect(state().isPending).toBe(true);
    expect(state().variables).toEqual(request);
    expect(publicStateRowPending(publicA, state())).toBe(true);
    expect(publicStateRowPending(publicB, state())).toBe(false);
    expect(publicStateRowPending(internalC, state())).toBe(false);
    expect(publicStateBatchButtonPending("disable", state())).toBe(false);
    expect(publicStateBatchButtonPending("enable", state())).toBe(false);
    // 方向必须匹配：同一 id 的 enable 在途不能把公开行的「隐藏中」点亮。
    expect(
      publicStateRowPending(publicA, {
        isPending: true,
        variables: { ids: ["pmdl_a"], action: "enable", scope: "row" },
      }),
    ).toBe(false);
    pending.resolve({ ok: true });
    await pending.done;
    expect(state().isPending).toBe(false);
    expect(publicStateRowPending(publicA, state())).toBe(false);
    unsubscribe();
  });

  it("单行公开：只有目标仅内部行显示公开中；提交明确失败后释放所有 pending", async () => {
    const { state, start, unsubscribe } = observePendingMutation();
    const pending = start({ ids: ["pmdl_c"], action: "enable", scope: "row" });
    expect(publicStateRowPending(internalC, state())).toBe(true);
    expect(publicStateRowPending(publicA, state())).toBe(false);
    expect(publicStateBatchButtonPending("enable", state())).toBe(false);
    expect(publicStateBatchButtonPending("disable", state())).toBe(false);
    pending.reject(new Error("网络中断"));
    await pending.done;
    expect(state().isPending).toBe(false);
    expect(publicStateRowPending(internalC, state())).toBe(false);
    expect(publicStateBatchButtonPending("enable", state())).toBe(false);
    unsubscribe();
  });

  it("批量隐藏：只让批量「隐藏」按钮与 ids 命中的公开行显示对应动作；非目标行、公开按钮不假 loading", async () => {
    const { state, start, unsubscribe } = observePendingMutation();
    const pending = start({
      ids: ["pmdl_a", "pmdl_b"],
      action: "disable",
      scope: "batch",
    });
    expect(publicStateBatchButtonPending("disable", state())).toBe(true);
    expect(publicStateBatchButtonPending("enable", state())).toBe(false);
    expect(publicStateRowPending(publicA, state())).toBe(true);
    expect(publicStateRowPending(publicB, state())).toBe(true);
    expect(publicStateRowPending(internalC, state())).toBe(false);
    pending.resolve({ changed: ["pmdl_a", "pmdl_b"], missing: [], failed: [] });
    await pending.done;
    expect(state().isPending).toBe(false);
    expect(publicStateRowPending(publicA, state())).toBe(false);
    expect(publicStateRowPending(publicB, state())).toBe(false);
    expect(publicStateBatchButtonPending("disable", state())).toBe(false);
    unsubscribe();
  });

  it("批量只选中一条也按 scope 区分：批量按钮归批量来源，单行来源只点亮该行", async () => {
    const batch = observePendingMutation();
    const one = batch.start({ ids: ["pmdl_a"], action: "disable", scope: "batch" });
    expect(publicStateBatchButtonPending("disable", batch.state())).toBe(true);
    expect(publicStateBatchButtonPending("enable", batch.state())).toBe(false);
    expect(publicStateRowPending(publicA, batch.state())).toBe(true);
    expect(publicStateRowPending(publicB, batch.state())).toBe(false);
    one.reject(new Error("timeout"));
    await one.done;
    batch.unsubscribe();

    const single = observePendingMutation();
    const row = single.start({ ids: ["pmdl_a"], action: "disable", scope: "row" });
    expect(publicStateRowPending(publicA, single.state())).toBe(true);
    expect(publicStateBatchButtonPending("disable", single.state())).toBe(false);
    expect(publicStateBatchButtonPending("enable", single.state())).toBe(false);
    row.resolve({ ok: true });
    await row.done;
    single.unsubscribe();
  });
});
