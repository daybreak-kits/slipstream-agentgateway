import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import { freshNotificationListIds, notificationUnreadSummary } from "./notification-read";
import { queryOptions } from "./query-options";

type ListPayload = { items: Array<{ id: string }>; total: number };
type CountPayload = { unread_ids: string[] };

function observeList(client: QueryClient, queryFn: () => Promise<ListPayload>) {
  const observer = new QueryObserver<ListPayload>(client, {
    queryKey: ["notifications"],
    queryFn,
    enabled: true,
    retry: false,
    ...queryOptions.poll("slow", "live"),
  });
  const unsubscribe = observer.subscribe(() => {});
  return { observer, unsubscribe };
}

function observeCount(client: QueryClient, queryFn: () => Promise<CountPayload>) {
  const observer = new QueryObserver<CountPayload>(client, {
    queryKey: ["notifications", "count"],
    queryFn,
    retry: false,
  });
  const unsubscribe = observer.subscribe(() => {});
  return { observer, unsubscribe };
}

describe("通知未读来源：真实 QueryObserver 生命周期", () => {
  it("打开时鲜列表优先；关闭后 observer 仍留旧缓存，但铃铛必须跟随后续成功的 count", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const items = [{ id: "n1" }];
    const listFn = async () => ({ items, total: items.length });
    const openedAt = Date.now() - 1;
    const list = observeList(client, listFn);
    const first = await list.observer.refetch();
    expect(first.status).toBe("success");
    expect(first.data?.items).toEqual(items);
    const freshIds = freshNotificationListIds({
      open: true,
      openedAt,
      status: first.status,
      isFetching: first.isFetching,
      dataUpdatedAt: first.dataUpdatedAt,
      items: first.data?.items,
    });
    expect(freshIds).toEqual(["n1"]);
    // 关闭面板：enabled=false，但 observer 仍挂载，React Query 保留上次成功的 data。
    list.observer.setOptions({ queryKey: ["notifications"], queryFn: listFn, enabled: false });
    const cached = list.observer.getCurrentResult();
    expect(cached.data?.items).toEqual([{ id: "n1" }]);
    const closedIds = freshNotificationListIds({
      open: false,
      openedAt: Date.now(),
      status: cached.status,
      isFetching: cached.isFetching,
      dataUpdatedAt: cached.dataUpdatedAt,
      items: cached.data?.items,
    });
    expect(closedIds).toBeUndefined();
    let latestIds = ["n1", "n2"];
    const count = observeCount(client, async () => ({ unread_ids: latestIds }));
    const firstCount = await count.observer.refetch();
    latestIds = ["n2"];
    const updatedCount = await count.observer.refetch();
    expect(firstCount.data?.unread_ids).toEqual(["n1", "n2"]);
    expect(cached.data?.items).toEqual([{ id: "n1" }]);
    const summary = notificationUnreadSummary({
      countIds: updatedCount.data?.unread_ids,
      countFailed: updatedCount.isError,
      countPending: updatedCount.isPending,
      countStale: updatedCount.isError && updatedCount.data !== undefined,
      listIds: closedIds,
      readIds: [],
    });
    expect(summary.kind).toBe("count");
    expect(summary.unread).toBe(1);
    expect(summary.header).toBe("1 条未读");
    list.unsubscribe();
    count.unsubscribe();
  });

  it("同一份成功缓存：重新打开尚未完成取数或旧数据早于本次打开时都不算鲜列表", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const fn = async () => ({ items: [{ id: "old" }], total: 1 });
    const list = observeList(client, fn);
    const ok = await list.observer.refetch();
    expect(ok.status).toBe("success");
    const base = {
      open: true,
      status: ok.status,
      dataUpdatedAt: ok.dataUpdatedAt,
      items: ok.data?.items,
    };
    expect(freshNotificationListIds({ ...base, openedAt: ok.dataUpdatedAt + 1, isFetching: false })).toBeUndefined();
    expect(freshNotificationListIds({ ...base, openedAt: ok.dataUpdatedAt, isFetching: true })).toBeUndefined();
    expect(freshNotificationListIds({ ...base, openedAt: ok.dataUpdatedAt, isFetching: false })).toEqual(["old"]);
    list.unsubscribe();
  });

  it("真实 count observer：成功后刷新失败仍保留旧 ids，汇总必须是 count+stale 而不是最新", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let fail = false;
    const count = observeCount(client, async () => {
      if (fail) throw new Error("count refresh offline");
      return { unread_ids: ["n1", "n2"] };
    });
    const ok = await count.observer.refetch();
    expect(ok.isError).toBe(false);
    fail = true;
    const bad = await count.observer.refetch().catch(() => count.observer.getCurrentResult());
    expect(bad.isError).toBe(true);
    expect(bad.data?.unread_ids).toEqual(["n1", "n2"]);
    const summary = notificationUnreadSummary({
      countIds: bad.data?.unread_ids,
      countFailed: bad.isError,
      countPending: bad.isPending,
      countStale: bad.isError && bad.data !== undefined,
      listIds: undefined,
      readIds: [],
    });
    expect(summary.kind).toBe("count");
    expect(summary.unread).toBe(2);
    expect(summary.stale).toBe(true);
    expect(summary.header).toContain("可能已过期");
    count.unsubscribe();
  });

  it("count 失败无可用列表是 unknown；count 失败但保留旧值是 count+stale，不能被旧列表盖掉", () => {
    const unknown = notificationUnreadSummary({
      countIds: undefined,
      countFailed: true,
      countPending: false,
      countStale: false,
      listIds: undefined,
      readIds: [],
    });
    expect(unknown.kind).toBe("unavailable");
    expect(unknown.unread).toBe(0);
    expect(unknown.header).toBe("未读数量暂不可用");
    const stale = notificationUnreadSummary({
      countIds: ["n1", "n2"],
      countFailed: true,
      countPending: false,
      countStale: true,
      listIds: undefined,
      readIds: [],
    });
    expect(stale.kind).toBe("count");
    expect(stale.stale).toBe(true);
    expect(stale.unread).toBe(2);
    expect(stale.header).toContain("可能已过期");
  });

  it("面板打开：列表 fresh 成功压过 stale count；列表 error 的旧数据不覆盖恢复成功的 count", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let listFail = false;
    const listItems = [{ id: "n1" }, { id: "n2" }];
    const listFn = async () => {
      if (listFail) throw new Error("list offline");
      return { items: listItems, total: listItems.length };
    };
    let countFail = true;
    let countIds = ["n1"];
    const countFn = async () => {
      if (countFail) throw new Error("count offline");
      return { unread_ids: countIds };
    };
    const openedAt = Date.now() - 1;
    const list = observeList(client, listFn);
    const count = observeCount(client, countFn);
    const listOk = await list.observer.refetch();
    const countBad = await count.observer.refetch().catch(() => count.observer.getCurrentResult());
    expect(countBad.isError).toBe(true);
    expect(countBad.data).toBeUndefined();
    const idsWhenListOk = freshNotificationListIds({
      open: true,
      openedAt,
      status: listOk.status,
      isFetching: listOk.isFetching,
      dataUpdatedAt: listOk.dataUpdatedAt,
      items: listOk.data?.items,
    });
    const preferFreshList = notificationUnreadSummary({
      countIds: countBad.data?.unread_ids,
      countFailed: countBad.isError,
      countPending: countBad.isPending,
      countStale: countBad.isError && countBad.data !== undefined,
      listIds: idsWhenListOk,
      readIds: [],
    });
    expect(preferFreshList.kind).toBe("list");
    expect(preferFreshList.unread).toBe(2);
    expect(preferFreshList.stale).toBe(false);
    // 列表刷新失败：保留旧 data 供面板过期提示，但未读数回退到新的成功 count。
    listFail = true;
    await list.observer.refetch().catch(() => list.observer.getCurrentResult());
    const listError = list.observer.getCurrentResult();
    expect(listError.isError).toBe(true);
    expect(listError.data?.items).toEqual([{ id: "n1" }, { id: "n2" }]);
    const idsWhenListError = freshNotificationListIds({
      open: true,
      openedAt,
      status: listError.status,
      isFetching: listError.isFetching,
      dataUpdatedAt: listError.dataUpdatedAt,
      items: listError.data?.items,
    });
    expect(idsWhenListError).toBeUndefined();
    countFail = false;
    countIds = ["n9"];
    const countOk = await count.observer.refetch();
    expect(countOk.status).toBe("success");
    const fallbackToCount = notificationUnreadSummary({
      countIds: countOk.data?.unread_ids,
      countFailed: countOk.isError,
      countPending: countOk.isPending,
      countStale: countOk.isError && countOk.data !== undefined,
      listIds: idsWhenListError,
      readIds: [],
    });
    expect(fallbackToCount.kind).toBe("count");
    expect(fallbackToCount.unread).toBe(1);
    expect(fallbackToCount.header).toBe("1 条未读");
    list.unsubscribe();
    count.unsubscribe();
  });
});
