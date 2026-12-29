import { describe, expect, it } from "vitest";

import { ApiError } from "./errors";
import { createHttpControlPlane, type HttpRequest, type HttpRequester } from "./http-adapter";

function capture(payload: unknown = {}) {
  const calls: HttpRequest[] = [];
  const request: HttpRequester = async <T>(req: HttpRequest) => {
    calls.push(req);
    return payload as T;
  };
  return { calls, request };
}

describe("ticket 03/04：MCP 管理面 HTTP operations", () => {
  it("只打独立 /api/v1/mcp/admin 路径，不复活旧 mcp-servers 通道", async () => {
    const { calls, request } = capture({ runtime: { reason: "" }, sources: [], total: 0 });
    const mcp = createHttpControlPlane({ request }).mcp;
    await mcp.sourceCatalog();
    await mcp.listDrafts();
    await mcp.getDraft("mcp/a b");
    const createBody = {
      name: "文档检索",
      description: "说明",
      source_id: "official-docs",
      source_version: "1.2.0",
      params: { collection: "handbook" },
    };
    await mcp.createDraft(createBody);
    const updateBody = { version: 2, name: "改名", params: { collection: "other" } };
    await mcp.updateDraft("mcp/a b", updateBody);
    const secretsBody = {
      version: 2,
      changes: [
        {
          slot_key: "access_token",
          action: "replace" as const,
          value: "synthetic-write-only-canary",
          expected_binding_version: 1,
        },
      ],
    };
    await mcp.applySecretBindings("mcp/a b", secretsBody);
    await mcp.enableService("mcp/a b", { version: 2 });
    await mcp.disableService("mcp/a b", { version: 2 });
    await mcp.cleanupService("mcp/a b", { version: 3 });
    await mcp.deleteService("mcp/a b", { version: 4 });
    expect(calls.map((call) => [call.method, call.path])).toEqual([
      ["GET", "/api/v1/mcp/admin/sources"],
      ["GET", "/api/v1/mcp/admin/services"],
      ["GET", "/api/v1/mcp/admin/services/mcp%2Fa%20b"],
      ["POST", "/api/v1/mcp/admin/services"],
      ["PATCH", "/api/v1/mcp/admin/services/mcp%2Fa%20b"],
      ["PUT", "/api/v1/mcp/admin/services/mcp%2Fa%20b/secret-bindings"],
      ["POST", "/api/v1/mcp/admin/services/mcp%2Fa%20b/enable"],
      ["POST", "/api/v1/mcp/admin/services/mcp%2Fa%20b/disable"],
      ["POST", "/api/v1/mcp/admin/services/mcp%2Fa%20b/cleanup"],
      ["DELETE", "/api/v1/mcp/admin/services/mcp%2Fa%20b"],
    ]);
    expect(calls[3]?.body).toEqual(createBody);
    expect(calls[4]?.body).toEqual(updateBody);
    expect(calls[5]?.body).toEqual(secretsBody);
    expect(calls[6]?.body).toEqual({ version: 2 });
    expect(calls[7]?.body).toEqual({ version: 2 });
    expect(calls[8]?.body).toEqual({ version: 3 });
    expect(calls[9]?.body).toEqual({ version: 4 });
    expect(calls.every((call) => !call.path.includes("mcp-servers"))).toBe(true);
  });

  it("控制面暴露 mcp 域的生命周期与写秘密绑定，没有读取/解密/回显、普通用户目录或调用方法", () => {
    const { request } = capture({});
    const cp = createHttpControlPlane({ request });
    expect(typeof cp.mcp.sourceCatalog).toBe("function");
    expect(typeof cp.mcp.listDrafts).toBe("function");
    expect(typeof cp.mcp.getDraft).toBe("function");
    expect(typeof cp.mcp.createDraft).toBe("function");
    expect(typeof cp.mcp.updateDraft).toBe("function");
    expect(typeof cp.mcp.applySecretBindings).toBe("function");
    expect(typeof cp.mcp.enableService).toBe("function");
    expect(typeof cp.mcp.disableService).toBe("function");
    expect(typeof cp.mcp.cleanupService).toBe("function");
    expect(typeof cp.mcp.deleteService).toBe("function");
    expect(Object.keys(cp.mcp).sort()).toEqual([
      "applySecretBindings",
      "cleanupService",
      "createDraft",
      "deleteService",
      "disableService",
      "enableService",
      "getDraft",
      "listDrafts",
      "sourceCatalog",
      "updateDraft",
    ]);
    for (const forbidden of [
      "revealSecret",
      "decryptSecret",
      "listAvailable",
      "listToolsForUser",
      "callTool",
      "invokeTool",
      "updateAudience",
      "setAudience",
    ]) {
      expect((cp.mcp as unknown as Record<string, unknown>)[forbidden]).toBeUndefined();
    }
    const governance = cp.governance as unknown as Record<string, unknown>;
    expect(governance.mcpServers).toBeUndefined();
    expect(governance.saveMcpServers).toBeUndefined();
    expect(new ApiError(422, "VALIDATION_ERROR", "x").status).toBe(422);
  });
});
