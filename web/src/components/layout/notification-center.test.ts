import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { NotificationItem } from "@/lib/control-plane/operations/notifications";

import { filterNotifications } from "@/lib/notification-filter";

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
});
