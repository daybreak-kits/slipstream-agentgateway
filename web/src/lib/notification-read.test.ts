import { describe, expect, it } from "vitest";

import {
  MAX_READ_IDS,
  markAllRead,
  markRead,
  parseReadIds,
  serializeReadIds,
  unreadIdsNotRead,
  unreadNotificationCount,
} from "./notification-read";

describe("通知已读状态（票 69）", () => {
  it("未读数只算当前接口返回、且本地没标过的条目", () => {
    const items = [
      { id: "config:not_applied" },
      { id: "billing:unpriced" },
      { id: "runtime:gateway_offline" },
    ];
    expect(unreadNotificationCount(items, [])).toBe(3);
    expect(unreadNotificationCount(items, ["billing:unpriced"])).toBe(2);
    expect(
      unreadNotificationCount(
        items,
        items.map((item) => item.id),
      ),
    ).toBe(0);
  });

  it("不在本次接口结果里的旧已读 id 不会把未读数算成负数", () => {
    expect(unreadNotificationCount([{ id: "a" }], ["old", "a"])).toBe(0);
  });

  it("不再接后端 unread_count：多页时也只数本页条目（W10 乙-4）", () => {
    const items = [{ id: "a" }, { id: "b" }];
    expect(unreadNotificationCount(items, ["a"])).toBe(1);
    expect(unreadNotificationCount(items, ["a", "b"])).toBe(0);
    expect(unreadNotificationCount(items, ["old"])).toBe(2);
  });

  it("徽章用 count 的 id 列表算未读，与列表同口径（票146）", () => {
    const ids = ["config:not_applied", "billing:unpriced", "runtime:gateway_offline"];
    expect(unreadIdsNotRead(ids, [])).toBe(3);
    expect(unreadIdsNotRead(ids, ["billing:unpriced"])).toBe(2);
    expect(unreadIdsNotRead(ids, ["old", ...ids])).toBe(0);
    // 与列表口径一致：同一批 id 与已读集合，两种算法得同一个数。
    const items = ids.map((id) => ({ id }));
    expect(unreadIdsNotRead(ids, ["billing:unpriced"])).toBe(
      unreadNotificationCount(items, ["billing:unpriced"]),
    );
  });

  it("标为已读把 id 放到最前并去重，超出上限丢最旧", () => {
    expect(markRead(["a", "b"], "a")).toEqual(["a", "b"]);
    expect(markRead(["a", "b"], "c")).toEqual(["c", "a", "b"]);
    const many = Array.from({ length: MAX_READ_IDS }, (_, index) => "id-" + index);
    const next = markRead(many, "newest");
    expect(next).toHaveLength(MAX_READ_IDS);
    expect(next[0]).toBe("newest");
    expect(next).not.toContain("id-" + (MAX_READ_IDS - 1));
  });

  it("全部标为已读合并去重，并把本批 id 放前", () => {
    expect(markAllRead(["old"], ["a", "b", "a"])).toEqual(["a", "b", "old"]);
  });

  it("损坏的本机存储按空已读处理", () => {
    expect(parseReadIds(null)).toEqual([]);
    expect(parseReadIds("not json")).toEqual([]);
    expect(parseReadIds(JSON.stringify({ ids: ["a"] }))).toEqual([]);
    expect(parseReadIds(JSON.stringify(["a", 2, "b"]))).toEqual(["a", "b"]);
  });

  it("序列化后能原样读回", () => {
    expect(parseReadIds(serializeReadIds(["a", "b"]))).toEqual(["a", "b"]);
  });
});
