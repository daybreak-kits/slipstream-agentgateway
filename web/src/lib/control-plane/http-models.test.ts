import { describe, expect, it } from "vitest";

import { createHttpModels, type HttpRequest, type HttpRequester } from "./http-adapter";

function capture(payload: unknown = {}): { calls: HttpRequest[]; request: HttpRequester } {
  const calls: HttpRequest[] = [];
  const request: HttpRequester = async <T>(req: HttpRequest) => {
    calls.push(req);
    return payload as T;
  };
  return { calls, request };
}

describe("模型域 HTTP adapter 的路径与载荷", () => {
  it("上游模型列表默认无 query，pageSize=200 时带 page_size", async () => {
    const bare = capture([{ id: "um_01" }]);
    await expect(createHttpModels(bare.request).listUpstreamModels()).resolves.toEqual({
      items: [{ id: "um_01" }],
      total: 1,
      total_capped: false,
      next_offset: null,
    });
    expect(bare.calls[0]).toMatchObject({ method: "GET", path: "/api/v1/upstream-models" });

    const paged = capture({ items: [{ id: "um_02" }], total: 1 });
    await expect(
      createHttpModels(paged.request).listUpstreamModels({ pageSize: 100 }),
    ).resolves.toEqual({
      items: [{ id: "um_02" }],
      total: 1,
      total_capped: false,
      next_offset: null,
    });
    expect(paged.calls[0]?.path).toBe("/api/v1/upstream-models?page_size=100");
  });

  it("上游模型 CRUD/批量/只读草稿预览路径；单模型不再调用即时兑入写接口", async () => {
    const { calls, request } = capture({ items: [] });
    const ops = createHttpModels(request);
    await ops.createUpstreamModel({ upstream_id: "up_01", name: "glm-new" });
    await ops.updateUpstreamModel("um_01", { enabled: false });
    await ops.removeUpstreamModel("um_01");
    await ops.bulkUpstreamModels({ ids: ["um_01"], action: "enable" });
    await ops.previewModelsDevDraft("um_01", { provider: "", model: "" });
    await ops.adoptAllModelsDev();
    await ops.modelsDevStatus();
    expect(calls.map((call) => call.method + " " + call.path)).toEqual([
      "POST /api/v1/upstream-models",
      "PATCH /api/v1/upstream-models/um_01",
      "DELETE /api/v1/upstream-models/um_01",
      "PATCH /api/v1/upstream-models/batch",
      "POST /api/v1/upstream-models/um_01/modelsdev-draft",
      "POST /api/v1/upstream-models/adopt-modelsdev",
      "GET /api/v1/upstream-models/modelsdev-status",
    ]);
  });

  it("models.dev 手动搜索/显式选中只读预览，不发送即时绑定或解绑写请求", async () => {
    const { calls, request } = capture({ items: [] });
    const ops = createHttpModels(request);
    await ops.searchModelsDevCandidates("glm 4.6");
    await ops.previewModelsDevDraft("um_01", { provider: "zhipuai", model: "glm-4.6" });
    expect(calls.map((call) => call.method + " " + call.path)).toEqual([
      "GET /api/v1/upstream-models/modelsdev-candidates?q=glm%204.6",
      "POST /api/v1/upstream-models/um_01/modelsdev-draft",
    ]);
    expect(calls[1]?.body).toEqual({ provider: "zhipuai", model: "glm-4.6" });
    expect(calls.some((call) => call.method === "PUT" || call.method === "DELETE")).toBe(false);
    expect("adoptModelsDev" in ops).toBe(false);
    expect("bindModelsDev" in ops).toBe(false);
    expect("clearModelsDevBinding" in ops).toBe(false);
  });

  it("保存草稿绑定、参数来源与四桶成本只走一个 PATCH，不产生独立写请求", async () => {
    const { calls, request } = capture({ id: "um_01" });
    const ops = createHttpModels(request);
    await ops.updateUpstreamModel("um_01", {
      version: 4,
      parameters: { max_input_tokens: 128000 },
      params_source: "models.dev",
      cache_read_per_1m: "0.003",
      modelsdev_provider: "zhipuai",
      modelsdev_model: "glm-4.6",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "PATCH", path: "/api/v1/upstream-models/um_01" });
    expect(calls[0]?.body).toMatchObject({
      params_source: "models.dev",
      cache_read_per_1m: "0.003",
      modelsdev_provider: "zhipuai",
      modelsdev_model: "glm-4.6",
    });
  });

  it("公开模型 CRUD/批量路径", async () => {
    const { calls, request } = capture([{ id: "pm_01" }]);
    const ops = createHttpModels(request);
    await ops.listPublicModels();
    await ops.createPublicModel({ name: "glm-5.3" });
    await ops.updatePublicModel("pm_01", { enabled: false });
    await ops.removePublicModel("pm_01");
    await ops.bulkPublicModels({ ids: ["pm_01"], action: "delete" });
    expect(calls.map((call) => call.method + " " + call.path)).toEqual([
      "GET /api/v1/public-models",
      "POST /api/v1/public-models",
      "PATCH /api/v1/public-models/pm_01",
      "DELETE /api/v1/public-models/pm_01",
      "PATCH /api/v1/public-models/batch",
    ]);
  });

  it("可用性规则列表默认不带 page_size，增改删路径", async () => {
    const { calls, request } = capture([]);
    const ops = createHttpModels(request);
    await ops.listRules();
    await ops.createRule({ kind: "cooldown", scope: "upstream_model", scope_id: "um_01" });
    await ops.updateRule("rule_01", { note: "维护" });
    await ops.removeRule("rule_01");
    expect(calls.map((call) => call.method + " " + call.path)).toEqual([
      "GET /api/v1/availability-rules",
      "POST /api/v1/availability-rules",
      "PATCH /api/v1/availability-rules/rule_01",
      "DELETE /api/v1/availability-rules/rule_01",
    ]);
  });

  it("setAvailability 按 kind 命中不同单行端点", async () => {
    const { calls, request } = capture({ window_skip: { message: "仅跳过当前窗口" } });
    const ops = createHttpModels(request);
    await expect(ops.setAvailability("upstream", "um_01", { enabled: true })).resolves.toEqual({
      window_skip: { message: "仅跳过当前窗口" },
    });
    await ops.setAvailability("public", "pm_01", { cooldown_until_ms: 123 });
    expect(calls.map((call) => call.method + " " + call.path)).toEqual([
      "PATCH /api/v1/upstream-models/um_01",
      "PATCH /api/v1/public-models/pm_01",
    ]);
    expect(calls[1]?.body).toEqual({ cooldown_until_ms: 123 });
  });
});
