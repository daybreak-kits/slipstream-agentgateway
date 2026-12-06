import { describe, expect, it } from "vitest";

import {
  createHttpClientKeys,
  createHttpLogs,
  createHttpModels,
  createHttpUpstreams,
  createHttpUsers,
  type HttpRequest,
  type HttpRequester,
} from "./http-adapter";

function capture() {
  const calls: HttpRequest[] = [];
  const request: HttpRequester = async <T>(req: HttpRequest) => {
    calls.push(req);
    return { groups: [{ key: "status", counts: { __all__: 2, active: 2 } }] } as T;
  };
  return { calls, request };
}

describe("filter-counts 适配器（票 103：计数接口与列表分开）", () => {
  it("上游渠道：GET /api/v1/upstreams/filter-counts，只带关键词", async () => {
    const { calls, request } = capture();
    const counts = await createHttpUpstreams(request).filterCounts({ q: " 主站 " });
    expect(calls[0]).toMatchObject({
      method: "GET",
      path: "/api/v1/upstreams/filter-counts?q=%E4%B8%BB%E7%AB%99",
    });
    expect(calls[0]?.body).toBeUndefined();
    expect(counts.groups[0]?.key).toBe("status");
    // 没有其余筛选时路径不带问号。
    const bare = capture();
    await createHttpUpstreams(bare.request).filterCounts();
    expect(bare.calls[0]?.path).toBe("/api/v1/upstreams/filter-counts");
  });

  it("连接密钥：关键词 + 归属用户（snake_case 过滤键）", async () => {
    const { calls, request } = capture();
    await createHttpClientKeys(request).filterCounts({ q: " 生产 ", userId: "usr_1" });
    expect(calls[0]?.path).toBe(
      "/api/v1/api-keys/filter-counts?q=%E7%94%9F%E4%BA%A7&user_id=usr_1",
    );
  });

  it("上游模型：关键词/渠道/是否配价/类型都作为其余筛选传给后端", async () => {
    const { calls, request } = capture();
    await createHttpModels(request).upstreamModelFilterCounts({
      q: "glm",
      upstreamId: "up_1",
      priced: false,
      modelType: "chat",
    });
    expect(calls[0]?.path).toBe(
      "/api/v1/upstream-models/filter-counts?q=glm&upstream_id=up_1&priced=false&model_type=chat",
    );
    // 公开模型每组同屏，计数只看关键词。
    await createHttpModels(request).publicModelFilterCounts();
    expect(calls[1]?.path).toBe("/api/v1/public-models/filter-counts");
  });

  it("用户：关键词 + 上级 + 另一维度（状态/角色）", async () => {
    const { calls, request } = capture();
    await createHttpUsers(request).filterCounts({
      q: "bob",
      parentUserId: "usr_root",
      role: "customer",
      status: "disabled",
    });
    expect(calls[0]?.path).toBe(
      "/api/v1/users/filter-counts?q=bob&parent_user_id=usr_root&role=customer&status=disabled",
    );
  });

  it("日志：query 串 + 可选时间窗，不用列表的 page_size/offset", async () => {
    const { calls, request } = capture();
    const logs = createHttpLogs(request);
    await logs.filterCounts({
      query: "model:glm-5 status:2xx",
      fromMs: 1_700_000_000_000,
      toMs: 1_700_000_360_000,
    });
    const req = calls[0]!;
    expect(req.method).toBe("GET");
    expect(req.path.startsWith("/api/v1/logs/filter-counts?")).toBe(true);
    const params = new URLSearchParams(req.path.split("?")[1]);
    expect(params.get("query")).toBe("model:glm-5 status:2xx");
    expect(params.get("from_ms")).toBe("1700000000000");
    expect(params.get("to_ms")).toBe("1700000360000");
    expect(params.get("page_size")).toBeNull();
    expect(params.get("offset")).toBeNull();
  });
});
