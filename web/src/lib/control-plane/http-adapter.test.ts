import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notify", () => ({
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/lib/notification-store", () => ({ pushErrorNotificationOnce: vi.fn() }));

import { toast } from "@/lib/notify";
import { pushErrorNotificationOnce } from "@/lib/notification-store";

import { clearSessionEnded, sessionEndedPending } from "@/lib/session-expired";

import { ApiError } from "./errors";
import {
  createHttpClientKeys,
  createHttpConfig,
  createHttpGovernance,
  createHttpModels,
  createHttpPrices,
  createHttpReports,
  createHttpRequester,
  createHttpSettings,
  createHttpUpstreams,
  createHttpUsers,
  type HttpRequest,
  type HttpRequester,
} from "./http-adapter";

/** 捕获 requester：记录操作层拼出的 method/path/body/options，并返回给定载荷。 */
function capture(payload: unknown = {}): { calls: HttpRequest[]; request: HttpRequester } {
  const calls: HttpRequest[] = [];
  const request: HttpRequester = async <T>(req: HttpRequest) => {
    calls.push(req);
    return payload as T;
  };
  return { calls, request };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("上游域 HTTP adapter 的路径与载荷", () => {
  it("list 把裸数组/旧信封都归一成带 total_capped/next_offset 的信封", async () => {
    const bare = capture([{ id: "up_01" }]);
    await expect(createHttpUpstreams(bare.request).list()).resolves.toEqual({
      items: [{ id: "up_01" }],
      total: 1,
      total_capped: false,
      next_offset: null,
    });
    expect(bare.calls[0]).toMatchObject({ method: "GET", path: "/api/v1/upstreams" });

    const enveloped = capture({ items: [{ id: "up_02" }], total: 1 });
    await expect(createHttpUpstreams(enveloped.request).list()).resolves.toEqual({
      items: [{ id: "up_02" }],
      total: 1,
      total_capped: false,
      next_offset: null,
    });
  });

  it("list 的查询参数按统一口径拼 page_size/offset/q/sort 与筛选", async () => {
    const { calls, request } = capture({
      items: [],
      total: 0,
      total_capped: true,
      next_offset: null,
    });
    const page = await createHttpUpstreams(request).list({
      pageSize: 25,
      offset: 50,
      q: " 主站 ",
      sort: "name.asc",
      filters: { enabled: true, unused: undefined },
    });
    expect(page.total_capped).toBe(true);
    expect(calls[0]?.path).toBe(
      "/api/v1/upstreams?page_size=25&offset=50&q=%E4%B8%BB%E7%AB%99&sort=name.asc&enabled=true",
    );
  });

  it("单条 CRUD 用 encodeURIComponent 后的 id", async () => {
    const { calls, request } = capture({ id: "up_01" });
    const ops = createHttpUpstreams(request);
    await ops.get("up 01/x");
    await ops.remove("up 01/x");
    expect(calls[0]).toMatchObject({ method: "GET", path: "/api/v1/upstreams/up%2001%2Fx" });
    expect(calls[1]).toMatchObject({ method: "DELETE", path: "/api/v1/upstreams/up%2001%2Fx" });
  });

  it("create/update/batch 把请求体原样交给 transport", async () => {
    const { calls, request } = capture({});
    const ops = createHttpUpstreams(request);
    const create = {
      name: "",
      alias: "主站",
      base_url: "https://api.example.com",
      api_style: "auto",
      api_key: "sk-123456",
    };
    await ops.create(create);
    await ops.update("up_01", { enabled: false, name: "" });
    await ops.batch({ ids: ["up_01"], action: "enable" } as never);
    expect(calls[0]).toMatchObject({ method: "POST", path: "/api/v1/upstreams", body: create });
    expect(calls[1]).toMatchObject({
      method: "PATCH",
      path: "/api/v1/upstreams/up_01",
      body: { enabled: false, name: "" },
    });
    expect(calls[2]).toMatchObject({
      method: "PATCH",
      path: "/api/v1/upstreams/batch",
      body: { ids: ["up_01"], action: "enable" },
    });
  });

  it("discover/import/probe 走各自子路径并保留 options", async () => {
    const { calls, request } = capture({ items: [] });
    const ops = createHttpUpstreams(request);
    const signal = new AbortController().signal;
    await ops.discoverModels("up_01", { api_style: "openai_responses" });
    await ops.importModels("up_01", { names: ["glm-5.3"], model_type: "chat" });
    await ops.probeModels("up_01", { model_ids: ["um_01"] }, { signal, timeoutMs: 25_000 });
    await ops.listModelTestResults("up_01");
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/upstreams/up_01/discover-models",
      body: { api_style: "openai_responses" },
    });
    expect(calls[1]).toMatchObject({
      method: "POST",
      path: "/api/v1/upstreams/up_01/import-models",
    });
    expect(calls[2]).toMatchObject({
      method: "POST",
      path: "/api/v1/upstreams/up_01/models/probe",
      body: { model_ids: ["um_01"] },
      options: { signal, timeoutMs: 25_000 },
    });
    expect(calls[3]).toMatchObject({
      method: "GET",
      path: "/api/v1/upstreams/up_01/models/test-results",
    });
  });

  it("密钥组操作路径", async () => {
    const { calls, request } = capture({ items: [], limit: 20 });
    const ops = createHttpUpstreams(request);
    await ops.listKeys("up_01");
    await ops.createKey("up_01", { label: "主", api_key: "sk-abc" });
    await ops.updateKey("up_01", "uk_01", { label: "备" });
    await ops.removeKey("up_01", "uk_01");
    await ops.batchDeleteKeys("up_01", { ids: ["uk_01", "uk_02"] });
    await ops.testKeys("up_01", { api_style: "auto" });
    expect(calls.map((call) => call.method + " " + call.path)).toEqual([
      "GET /api/v1/upstreams/up_01/keys",
      "POST /api/v1/upstreams/up_01/keys",
      "PATCH /api/v1/upstreams/up_01/keys/uk_01",
      "DELETE /api/v1/upstreams/up_01/keys/uk_01",
      "POST /api/v1/upstreams/up_01/keys/batch-delete",
      "POST /api/v1/upstreams/up_01/keys/test",
    ]);
  });

  it("testKeys 单把/批量/全部各自带对 body（行内与批量共用一个入口）", async () => {
    const { calls, request } = capture({
      upstream_id: "up_01",
      api_style: "openai_chat",
      items: [],
    });
    const ops = createHttpUpstreams(request);
    await ops.testKeys("up_01", { key_id: "uk_02" });
    await ops.testKeys("up_01", { keys: ["uk_01", "uk_03"] });
    await ops.testKeys("up_01");
    expect(calls.map((call) => call.body)).toEqual([
      { key_id: "uk_02" },
      { keys: ["uk_01", "uk_03"] },
      undefined,
    ]);
    expect(calls.map((call) => call.method + " " + call.path)).toEqual([
      "POST /api/v1/upstreams/up_01/keys/test",
      "POST /api/v1/upstreams/up_01/keys/test",
      "POST /api/v1/upstreams/up_01/keys/test",
    ]);
  });

  it("改写规则 GET/PUT/preview", async () => {
    const { calls, request } = capture({ upstream_id: "up_01", transforms: {} });
    const ops = createHttpUpstreams(request);
    await ops.getTransforms("up_01");
    const empty = {
      request_headers: [],
      request_body: [],
      response_headers: [],
      response_body: [],
    };
    await ops.saveTransforms("up_01", empty);
    await ops.previewTransforms("up_01", empty);
    expect(calls.map((call) => call.method + " " + call.path)).toEqual([
      "GET /api/v1/upstreams/up_01/transforms",
      "PUT /api/v1/upstreams/up_01/transforms",
      "POST /api/v1/upstreams/up_01/transforms/preview",
    ]);
  });

  it("改写规则样例测试走独立 sample 端点，body 原样提交", async () => {
    const { calls, request } = capture({ upstream_id: "up_01", before: {}, after: {}, diff: [] });
    const ops = createHttpUpstreams(request);
    const input = {
      transforms: {
        request_headers: [],
        request_body: [],
        response_headers: [],
        response_body: [],
      },
      request: { headers: { "x-trace": "old" }, body: { model: "glm-5.3" } },
      response: { headers: {}, body: null },
    };
    await ops.sampleTransforms("up 01", input);
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/upstreams/up%2001/transforms/sample",
      body: input,
    });
  });
});

describe("createHttpRequester", () => {
  it("2xx 返回 JSON，并带上同源 cookie 与 JSON 头", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const request = createHttpRequester({ baseUrl: "" });
    await expect(request({ method: "GET", path: "/api/v1/auth/me" })).resolves.toEqual({ ok: 1 });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/me",
      expect.objectContaining({
        method: "GET",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
      }),
    );
  });

  it("204 返回 undefined", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    await expect(
      createHttpRequester()({ method: "DELETE", path: "/api/v1/x" }),
    ).resolves.toBeUndefined();
  });

  it("401 抛 ApiError、不上报，也不整页跳登录，只广播会话失效（票 145）", async () => {
    const assign = vi.fn();
    vi.stubGlobal("window", {
      location: { pathname: "/logs", search: "?page=2", hash: "", assign },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: "UNAUTHORIZED", message: "会话失效" }), {
            status: 401,
          }),
      ),
    );
    const error = await createHttpRequester()({ method: "GET", path: "/api/v1/logs" }).catch(
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(401);
    // 不整页跳转：正在填的表单不能被清掉；由壳层决定先确认还是直接回登录页。
    expect(assign).not.toHaveBeenCalled();
    expect(sessionEndedPending()).toEqual({ code: "UNAUTHORIZED" });
    expect(toast.error).not.toHaveBeenCalled();
    expect(pushErrorNotificationOnce).not.toHaveBeenCalled();
    clearSessionEnded();
  });

  it("GET 失败按同因去重记录（不弹 toast），写操作失败由调用层唯一反馈（传输层静默）", async () => {
    const body = JSON.stringify({ code: "INTERNAL", message: "服务器异常", request_id: "req_1" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status: 500 })),
    );
    await expect(
      createHttpRequester()({ method: "GET", path: "/api/v1/logs" }),
    ).rejects.toBeInstanceOf(ApiError);
    expect(pushErrorNotificationOnce).toHaveBeenCalledWith({
      title: "查询失败",
      description: "INTERNAL：服务器异常（request_id req_1）",
      dedupeKey: "INTERNAL|服务器异常",
    });
    expect(toast.error).not.toHaveBeenCalled();

    const writeError = await createHttpRequester()({
      method: "POST",
      path: "/api/v1/x",
      body: {},
    }).catch((err: unknown) => err);
    expect(writeError).toBeInstanceOf(ApiError);
    expect(writeError).toMatchObject({
      status: 500,
      code: "INTERNAL",
      message: "服务器异常",
      requestId: "req_1",
    });
    // F04：传输层不再为写失败抢弹 toast；发起动作的页面/调用层负责唯一反馈。
    expect(toast.error).not.toHaveBeenCalled();
    expect(pushErrorNotificationOnce).toHaveBeenCalledTimes(1);
  });

  it("写操作失败：传输层静默抛出，英文/笼统说明也保留给调用层统一措辞", async () => {
    const body = JSON.stringify({ code: "INTERNAL", message: "internal error" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(body, { status: 500 })),
    );
    const error = await createHttpRequester()({
      method: "POST",
      path: "/api/v1/x",
      body: {},
    }).catch((err: unknown) => err);
    expect(error).toMatchObject({ status: 500, code: "INTERNAL", message: "internal error" });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("网络不可达归一为 network_error 并上报", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))),
    );
    const error = await createHttpRequester()({ method: "GET", path: "/api/v1/logs" }).catch(
      (err: unknown) => err,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("network_error");
    expect(pushErrorNotificationOnce).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "无法连接用户平台 API",
        dedupeKey: "network|无法连接用户平台 API",
      }),
    );
  });

  it("超时归一为 timeout 并上报", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          }),
      ),
    );
    const error = await createHttpRequester()({
      method: "GET",
      path: "/api/v1/logs",
      options: { timeoutMs: 10 },
    }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("timeout");
    expect(pushErrorNotificationOnce).toHaveBeenCalledWith(
      expect.objectContaining({ title: "请求超时" }),
    );
  });

  it("写操作默认等待 180 秒（票56：30 秒确认 + 排队余量）", async () => {
    vi.useFakeTimers();
    try {
      let aborted = false;
      vi.stubGlobal(
        "fetch",
        vi.fn(
          (_url: string, init?: RequestInit) =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () => {
                aborted = true;
                reject(new DOMException("aborted", "AbortError"));
              });
            }),
        ),
      );
      const pending = createHttpRequester()({
        method: "POST",
        path: "/api/v1/upstreams",
        body: {},
      }).catch((err: unknown) => err);
      await vi.advanceTimersByTimeAsync(179_999);
      expect(aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(aborted).toBe(true);
      const error = await pending;
      expect((error as ApiError).code).toBe("timeout");
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("外部取消原样抛出、不归为网络错误", async () => {
    const controller = new AbortController();
    controller.abort();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        throw init?.signal?.reason ?? new DOMException("aborted", "AbortError");
      }),
    );
    const error = await createHttpRequester()({
      method: "GET",
      path: "/api/v1/logs",
      options: { signal: controller.signal },
    }).catch((err: unknown) => err);
    expect((error as Error).name).toBe("AbortError");
    expect(pushErrorNotificationOnce).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  // 注：redirectToLogin 在 node 环境（无 window）直接 return，401 跳转由页面冒烟覆盖。
});

describe("票 51：按 id 详情与版本接线", () => {
  it("四个详情接口都走 GET /{资源}/{id}", async () => {
    const { calls, request } = capture({});
    const models = createHttpModels(request);
    await models.getUpstreamModel("um 01");
    await models.getPublicModel("pm 01");
    await models.getRule("rule 01");
    await createHttpClientKeys(request).get("ak 01");
    expect(calls.map((call) => call.path)).toEqual([
      "/api/v1/upstream-models/um%2001",
      "/api/v1/public-models/pm%2001",
      "/api/v1/availability-rules/rule%2001",
      "/api/v1/api-keys/ak%2001",
    ]);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("地址测试走 POST /settings/addresses/test 且只提交 key/base_url", async () => {
    const { calls, request } = capture({ ok: true });
    await createHttpSettings(request).testAddress("gateway_admin_url", "http://gateway.lan:15000");
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/settings/addresses/test",
      body: { key: "gateway_admin_url", base_url: "http://gateway.lan:15000" },
    });
  });

  it("设置保存把 ops 版本放进 body.version", async () => {
    const { calls, request } = capture({ values: {} });
    await createHttpSettings(request).saveSettings({ report_currency: "CNY" }, 4);
    expect(calls[0]).toMatchObject({
      method: "PUT",
      path: "/api/v1/settings",
      body: { values: { report_currency: "CNY" }, version: 4 },
    });
  });

  it("三份策略文档只走一次 PUT /api/v1/policy-bundle，body 原样携带各分区版本", async () => {
    const { calls, request } = capture({});
    const governance = createHttpGovernance(request);
    const body = {
      policies: { version: 3, config: { timeout: { request_timeout: "15s" } } },
      guardrails: { version: 5, config: { streaming: "Enabled", request: [], response: [] } },
      mcp: { version: 6, config: { servers: [], port: null } },
    };
    await governance.savePolicyBundle(body as never);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "PUT",
      path: "/api/v1/policy-bundle",
      body,
    });
  });
});

it("公开模型价目按当前页 ids 批量取，并带 page_size=200", async () => {
  const { calls, request } = capture({
    items: [],
    total: 0,
    total_capped: false,
    next_offset: null,
  });
  await createHttpPrices(request).publicModelPrices({
    pageSize: 200,
    filters: { ids: "pm_b,pm_a" },
  });
  expect(calls[0]?.path).toBe("/api/v1/prices/public-models?page_size=200&ids=pm_b%2Cpm_a");
});

describe("用户域 HTTP adapter 的余额动作（通用调账）", () => {
  it("只暴露通用 adjust：正负 delta 都走 /balance/adjust，不再有 refund 方法或请求", async () => {
    const { calls, request } = capture({ balance_after_micro: 123 });
    const users = createHttpUsers(request);
    expect("refund" in users).toBe(false);
    const increased = await users.adjust("u 01", {
      delta_micro: 5_000_000,
      currency: "USD",
      note: "线下对账调增",
    });
    const decreased = await users.adjust("u 01", {
      delta_micro: -2_000_000,
      currency: "USD",
      note: "线下对账扣减",
    });
    expect(increased.balance_after_micro).toBe(123);
    expect(decreased.balance_after_micro).toBe(123);
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/users/u%2001/balance/adjust",
      body: {
        delta_micro: 5_000_000,
        currency: "USD",
        note: "线下对账调增",
      },
    });
    expect(calls[1]).toMatchObject({
      method: "POST",
      path: "/api/v1/users/u%2001/balance/adjust",
      body: {
        delta_micro: -2_000_000,
        currency: "USD",
        note: "线下对账扣减",
      },
    });
    expect(calls.some((call) => String(call.path).includes("refund"))).toBe(false);
  });
});

describe("重要写的幂等键（票 172）", () => {
  it("给了幂等键就随请求头发出，没给就不带这个头", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: 1 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const request = createHttpRequester({ baseUrl: "" });

    await request({ method: "POST", path: "/api/v1/x", body: {}, idempotencyKey: "key-1" });
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/x",
      expect.objectContaining({
        headers: { "Content-Type": "application/json", "Idempotency-Key": "key-1" },
      }),
    );

    await request({ method: "POST", path: "/api/v1/x", body: {} });
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/x",
      expect.objectContaining({ headers: { "Content-Type": "application/json" } }),
    );
  });

  it("充值、通用调整（正负均可）、带余额建号、批量充值与重置密钥把键透传给传输层", async () => {
    const { calls, request } = capture({ balance_after_micro: 1, id: "k", key: "sk-x", note: "" });
    const users = createHttpUsers(request);
    await users.topup("u1", { amount_micro: 1 }, "topup-key");
    await users.adjust("u1", { delta_micro: -1 }, "adjust-key");
    await users.adjust("u1", { delta_micro: 1 }, "adjust-key-increase");
    await users.create({ name: "带余额" } as never, "create-key");
    await users.batch({ ids: ["u1"], action: "topup", amount_micro: 1 } as never, "batch-key");
    const keys = createHttpClientKeys(request);
    await keys.rotate("k1", "rotate-key");

    expect(calls.map((call) => call.idempotencyKey)).toEqual([
      "topup-key",
      "adjust-key",
      "adjust-key-increase",
      "create-key",
      "batch-key",
      "rotate-key",
    ]);
    expect(calls.every((call) => !String(call.path).includes("refund"))).toBe(true);
  });

  it("通用调账同时接受正负 delta 且不发明退款方法", async () => {
    const { calls, request } = capture({ balance_after_micro: 1 });
    const users = createHttpUsers(request);
    await users.adjust("u1", { delta_micro: 500, note: "调增" }, "adjust-up");
    await users.adjust("u1", { delta_micro: -500, note: "调减" }, "adjust-down");
    expect(calls[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/users/u1/balance/adjust",
      body: { delta_micro: 500, note: "调增" },
      idempotencyKey: "adjust-up",
    });
    expect(calls[1]).toMatchObject({
      method: "POST",
      path: "/api/v1/users/u1/balance/adjust",
      body: { delta_micro: -500, note: "调减" },
      idempotencyKey: "adjust-down",
    });
    expect(Object.keys(users)).not.toContain("refund");
  });

  it("写请求收到 2xx 后响应体读取失败归一为 response_lost，不误报成已成功或校验失败", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new TypeError("Failed to fetch: body terminated");
        },
      })),
    );
    const error = await createHttpRequester({ baseUrl: "" })({
      method: "POST",
      path: "/api/v1/users/u1/balance/adjust",
      body: { delta_micro: 500 },
      idempotencyKey: "adjust-key-1",
    }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(0);
    expect((error as ApiError).code).toBe("response_lost");
    // F04：传输层只归一化抛给写路径；由调用层（如 announceSaveFailed）弹一次警示。
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("配置版本 HTTP adapter 的路径与载荷（票 61）", () => {
  it("列表的触发原因筛选走后端查询串", async () => {
    const { calls, request } = capture({
      items: [],
      total: 0,
      total_capped: false,
      next_offset: null,
    });
    await createHttpConfig(request).revisions({ pageSize: 50, filters: { trigger: "manual" } });
    expect(calls[0]?.path).toBe("/api/v1/config/revisions?page_size=50&trigger=manual");
  });

  it("文字对比把两侧的版本编号放进 left/right", async () => {
    const { calls, request } = capture({
      left: {},
      right: {},
      lines: [],
      summary: { same: 0, added: 0, removed: 0 },
    });
    await createHttpConfig(request).diff("current", "rev_03");
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.path).toBe("/api/v1/config/revisions/diff?left=current&right=rev_03");
  });

  it("失败后重试调用手动下发接口并带原因", async () => {
    const { calls, request } = capture({ id: "rev_09", status: "active", artifact_hash: "h" });
    await createHttpConfig(request).apply("配置版本：重试失败的下发（rev_08）");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.path).toBe("/api/v1/config/apply");
    expect(calls[0]?.body).toEqual({ reason: "配置版本：重试失败的下发（rev_08）" });
  });
});

describe("报表域 HTTP adapter（票 65 毛利并进看板）", () => {
  it("毛利报表把页面所选区间换算成 from_ms/to_ms，并透传 signal", async () => {
    const payload = {
      from_ms: 1000,
      to_ms: 2000,
      report_currency: "USD",
      by_currency: {},
      report_currency_margin_micro: 0,
      report_currency_charge_micro: 0,
      report_currency_cost_micro: 0,
      fx_missing: [],
      estimate_note: "",
    };
    const { calls, request } = capture(payload);
    const signal = new AbortController().signal;
    await expect(
      createHttpReports(request).margin({ fromMs: 1000, toMs: 2000 }, { signal }),
    ).resolves.toBe(payload);
    expect(calls[0]).toMatchObject({
      method: "GET",
      path: "/api/v1/reports/margin?from_ms=1000&to_ms=2000",
      options: { signal },
    });
  });
});
