import { describe, expect, it } from "vitest";

import {
  createHttpNotifications,
  createHttpSystem,
  type HttpRequest,
  type HttpRequester,
} from "./http-adapter";

function capture(payload: unknown = {}): { calls: HttpRequest[]; request: HttpRequester } {
  const calls: HttpRequest[] = [];
  const request: HttpRequester = async <T>(req: HttpRequest) => {
    calls.push(req);
    return payload as T;
  };
  return { calls, request };
}

describe("运行态与通知 HTTP adapter（票 60）", () => {
  it("runtime 走 /gateway/runtime，usage pull 用 POST /usage/pull", async () => {
    const { calls, request } = capture({ online: true });
    const system = createHttpSystem(request);
    const signal = new AbortController().signal;
    await system.runtime({ signal });
    await system.pullUsage();
    expect(calls[0]).toMatchObject({
      method: "GET",
      path: "/api/v1/gateway/runtime",
      options: { signal },
    });
    expect(calls[1]).toMatchObject({ method: "POST", path: "/api/v1/usage/pull" });
  });

  it("通知列表按 page_size/offset 分页并保留后端信封", async () => {
    const payload = {
      items: [
        {
          id: "n1",
          type: "runtime",
          title: "网关离线",
          summary: "管理接口连不上",
          at_ms: 1_760_000_000_000,
          link: "/ops-settings/runtime",
        },
      ],
      total: 1,
      total_capped: false,
      next_offset: null,
      unread_count: 1,
    };
    const { calls, request } = capture(payload);
    const notifications = createHttpNotifications(request);
    await expect(notifications.list({ pageSize: 100, offset: 0 })).resolves.toEqual(payload);
    expect(calls[0]).toMatchObject({
      method: "GET",
      path: "/api/v1/notifications?page_size=100&offset=0",
    });
  });

  it("通知只数不拉列表：count 走 /notifications/count，list 默认 50 条（票146）", async () => {
    const payload = { unread_count: 1, unread_ids: ["n1"] };
    const { calls, request } = capture(payload);
    const notifications = createHttpNotifications(request);

    await expect(notifications.count()).resolves.toEqual(payload);
    expect(calls[0]).toMatchObject({ method: "GET", path: "/api/v1/notifications/count" });

    await notifications.list();
    expect(calls[1]).toMatchObject({
      method: "GET",
      path: "/api/v1/notifications?page_size=50&offset=0",
    });
  });
});
