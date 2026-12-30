import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { NotificationItem } from "@/lib/control-plane/operations/notifications";

import { filterNotifications } from "@/lib/notification-filter";
import { notificationUnreadSummary } from "@/lib/notification-read";

import { NotificationRow } from "./notification-center";

const ITEMS: NotificationItem[] = [
  {
    id: "n1",
    type: "config",
    title: "配置没有生效",
    summary: "基座网关在线，但配置仍然是旧版本",
    at_ms: 1_760_000_000_000,
    link: "/ops-settings/runtime",
  },
  {
    id: "n2",
    type: "billing",
    title: "余额不足",
    summary: "账户余额低于 10 元",
    at_ms: 1_759_999_000_000,
    link: "/users",
  },
];

describe("通知中心数据源（票 60 乙-8）", () => {
  it("类型筛选只认后端 type 字段", () => {
    expect(filterNotifications(ITEMS, "all")).toHaveLength(2);
    expect(filterNotifications(ITEMS, "config").map((item) => item.id)).toEqual(["n1"]);
    expect(filterNotifications(ITEMS, "runtime")).toHaveLength(0);
  });

  it("行保留时间/标题/正文槽位，hover 详情含完整正文", () => {
    const html = renderToStaticMarkup(createElement(NotificationRow, { item: ITEMS[0]! }));
    expect(html).toContain('data-slot="notification-title"');
    expect(html).toContain('data-slot="notification-time"');
    expect(html).toContain('data-slot="notification-desc"');
    expect(html).toContain('title="配置没有生效：基座网关在线，但配置仍然是旧版本"');
    expect(html).toContain("配置");
  });

  it("未读行有圆点，已读行没有", () => {
    const unread = renderToStaticMarkup(
      createElement(NotificationRow, { item: ITEMS[0]!, unread: true }),
    );
    expect(unread).toContain('data-slot="notification-unread-dot"');
    const read = renderToStaticMarkup(createElement(NotificationRow, { item: ITEMS[0]! }));
    expect(read).not.toContain('data-slot="notification-unread-dot"');
  });

  it("无摘要时只保留标题，不渲染空正文", () => {
    const html = renderToStaticMarkup(
      createElement(NotificationRow, { item: { ...ITEMS[0]!, summary: "" } }),
    );
    expect(html).not.toContain('data-slot="notification-desc"');
    expect(html).toContain('title="配置没有生效"');
  });

  it("整行动作使用项目 Button 原语并保持整行热区", () => {
    const html = renderToStaticMarkup(createElement(NotificationRow, { item: ITEMS[0]! }));
    expect(html).toContain('data-slot="notification-row-action"');
    expect(html).toMatch(/<button[^>]*type="button"[^>]*w-full/);
    expect(html).not.toMatch(/<button(?![^>]*data-slot="notification-row-action")/);
  });
});

describe("通知未读口径的四态（RED-03 / FB-04 / FB-13）", () => {
  const base = {
    countIds: undefined,
    countFailed: false,
    countPending: false,
    countStale: false,
    listIds: undefined,
    readIds: [] as string[],
  };
  it("count 失败且没有列表时是暂不可用，绝不显示 0 或没有待处理", () => {
    const s = notificationUnreadSummary({ ...base, countFailed: true });
    expect(s.kind).toBe("unavailable");
    expect(s.header).toBe("未读数量暂不可用");
    expect(s.unread).toBe(0);
  });
  it("count 失败但打开后的列表成功：用列表 id 补全未读，行与头部同口径", () => {
    const s = notificationUnreadSummary({ ...base, countFailed: true, listIds: ["n1", "n2"] });
    expect(s.kind).toBe("list");
    expect(s.unread).toBe(2);
    expect(s.unreadIds).toEqual(["n1", "n2"]);
    expect(s.header).toBe("2 条未读");
  });
  it("count 返回的旧数据刷新失败时保留读数并标可能过期", () => {
    const s = notificationUnreadSummary({ ...base, countIds: ["n1"], countStale: true });
    expect(s.unread).toBe(1);
    expect(s.header).toContain("可能已过期");
    const zero = notificationUnreadSummary({ ...base, countIds: [], countStale: true });
    expect(zero.header).toBe("未读数可能已过期");
  });
  it("本地已读 id 从计数中扣除；首次仅计数时不同时谎报没有待处理", () => {
    expect(
      notificationUnreadSummary({ ...base, countIds: ["n1", "n2"], readIds: ["n1"] }).header,
    ).toBe("1 条未读");
    expect(notificationUnreadSummary({ ...base, countPending: true }).kind).toBe("loading");
    expect(notificationUnreadSummary({ ...base, countIds: [] }).header).toBe("没有待处理");
  });
});
