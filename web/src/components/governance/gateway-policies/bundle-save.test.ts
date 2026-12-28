import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import type {
  GuardrailConfig,
  GuardrailsResponse,
  McpServersResponse,
  PoliciesResponse,
  PolicyBundleRequest,
  PolicyBundleResponse,
  PolicyConfig,
} from "@/lib/control-plane/operations/governance";
import { ApiError, timeoutError } from "@/lib/control-plane/errors";
import {
  SAVE_INCONSISTENT_TEXT,
  SAVE_INCONSISTENT_TITLE,
  saveFeedbackSnapshot,
} from "@/lib/save-feedback/state";

import {
  INITIAL_POLICY_BUNDLE_DRAFT_STATE,
  appliedHeadingFor,
  appliedVariantFor,
  buildPolicyBundleRequest,
  describeBundleApplied,
  describeReconcile,
  policyBundleDraftReducer,
  submittedLabels,
  submitPolicyBundle,
  type PolicyBundleBase,
  type PolicyBundleDraftState,
  type PolicyBundleDrafts,
  type PolicyBundleGateway,
  type PolicyBundleZone,
} from "./bundle-save";

function makeBase(): PolicyBundleBase {
  const policyConfig = {
    timeout: { request_timeout: "5s" },
    api_key: { enabled: true },
  } as unknown as PolicyConfig;
  const guardrailConfig = {
    streaming: "Disabled",
    request: [],
    response: [],
  } as unknown as GuardrailConfig;
  return {
    policies: { version: 3, config: policyConfig } as unknown as PoliciesResponse,
    guardrails: { version: 4, config: guardrailConfig } as unknown as GuardrailsResponse,
    mcpServers: {
      version: 5,
      servers: [{ name: "search", transport: "sse", host: "https://base.example/sse" }],
      port: null,
    } as unknown as McpServersResponse,
  };
}

function editAll(base: PolicyBundleBase): PolicyBundleDrafts {
  const policies = structuredClone(base.policies.config);
  policies.timeout = { ...(policies.timeout ?? {}), request_timeout: "15s" };
  const guardrails = structuredClone(base.guardrails.config);
  guardrails.streaming = "Enabled";
  guardrails.request = [
    {
      kind: "regex",
      action: "mask",
      rules: [{ pattern: "secret-[0-9]+" }],
      scope: ["messages"],
    },
  ] as unknown as GuardrailConfig["request"];
  const mcp = structuredClone({ servers: base.mcpServers.servers, port: base.mcpServers.port });
  mcp.servers = mcp.servers.map((server) => ({ ...server, host: "https://mcp.example/sse" }));
  return { policies, guardrails, mcp };
}

function newerDraft(zone: PolicyBundleZone, draft: PolicyBundleDrafts): PolicyBundleDrafts {
  const next = structuredClone(draft);
  if (zone === "policies" && next.policies !== null) {
    next.policies.timeout = { ...(next.policies.timeout ?? {}), request_timeout: "20s" };
  } else if (zone === "guardrails" && next.guardrails !== null) {
    next.guardrails.request = [
      {
        kind: "regex",
        action: "mask",
        rules: [{ pattern: "fixed-[0-9]+" }],
        scope: ["messages"],
      },
    ] as unknown as GuardrailConfig["request"];
  } else if (zone === "mcp" && next.mcp !== null) {
    next.mcp.servers = next.mcp.servers.map((server) => ({
      ...server,
      host: "https://mcp-fixed.example/sse",
    }));
  }
  return next;
}

function responseFor(base: PolicyBundleBase, request: PolicyBundleRequest): PolicyBundleResponse {
  const policies = request.policies
    ? { ...base.policies, version: request.policies.version + 1, config: request.policies.config }
    : base.policies;
  const guardrails = request.guardrails
    ? {
        ...base.guardrails,
        version: request.guardrails.version + 1,
        config: request.guardrails.config,
      }
    : base.guardrails;
  const mcp = request.mcp
    ? {
        ...base.mcpServers,
        version: request.mcp.version + 1,
        servers: request.mcp.config.servers ?? [],
        port: request.mcp.config.port ?? null,
      }
    : base.mcpServers;
  return {
    policies,
    guardrails,
    mcp,
    applied: {
      revision_id: "rev-next",
      changed: true,
      confirmed: true,
      unavailable: false,
      detail: "基座网关已确认配置同步",
    },
  } as PolicyBundleResponse;
}

function baseFromResponse(response: PolicyBundleResponse): PolicyBundleBase {
  return {
    policies: response.policies,
    guardrails: response.guardrails,
    mcpServers: response.mcp,
  };
}

/** 与页面相同的状态迁移：一次提交 → 成功只清已提交且未再改的草稿；失败不清；核对按真实 base 收敛。 */
class PageHarness {
  base: PolicyBundleBase;
  state: PolicyBundleDraftState = INITIAL_POLICY_BUNDLE_DRAFT_STATE;
  feedback = saveFeedbackSnapshot({ status: "idle", slow: false });
  readonly gateway: PolicyBundleGateway;

  constructor(base: PolicyBundleBase, gateway: PolicyBundleGateway) {
    this.base = structuredClone(base);
    this.gateway = gateway;
  }

  edit(zone: PolicyBundleZone, draft: PolicyBundleDrafts): void {
    const type =
      zone === "policies" ? "set-policies" : zone === "guardrails" ? "set-guardrails" : "set-mcp";
    this.state = policyBundleDraftReducer(this.state, { type, draft: draft[zone] } as never);
  }

  editAll(drafts = editAll(this.base)): PolicyBundleDrafts {
    for (const zone of ["policies", "guardrails", "mcp"] as const) this.edit(zone, drafts);
    return drafts;
  }

  async save() {
    try {
      const result = await submitPolicyBundle(this.base, this.state.drafts, this.gateway);
      // 与页面 onSuccess 相同：先以权威响应更新三份查询缓存，再迁移草稿。
      this.base = baseFromResponse(result.response);
      if (result.response.applied.confirmed) {
        this.state = policyBundleDraftReducer(this.state, {
          type: "bundle-saved",
          request: result.request,
        });
      }
      this.feedback = saveFeedbackSnapshot({
        status: "success",
        slow: false,
        appliedDescription: describeBundleApplied(result.response, result.submitted),
      });
      return { ok: true as const, ...result };
    } catch (error) {
      this.feedback = saveFeedbackSnapshot({
        status: "error",
        slow: false,
        error,
        appliedDescription: null,
      });
      return { ok: false as const, error };
    }
  }

  async reload(serverBase: PolicyBundleBase): Promise<void> {
    // 与页面 onReload 相同：只回读三份最新数据，再按真实版本/内容收敛草稿，不做写请求。
    this.base = structuredClone(serverBase);
    this.state = policyBundleDraftReducer(this.state, { type: "reconcile", base: this.base });
    this.feedback = saveFeedbackSnapshot({ status: "idle", slow: false });
  }
}

const ZONES: { zone: PolicyBundleZone; label: string; id: string }[] = [
  { zone: "policies", label: "流量策略", id: "settings/policy" },
  { zone: "guardrails", label: "护栏", id: "settings/guardrail" },
  { zone: "mcp", label: "MCP", id: "settings/mcp" },
];

function conflictError(zone: (typeof ZONES)[number]): ApiError {
  return new ApiError(409, "CONFLICT", "别人已经改过，这次没有生效", "req-conflict", {
    entity: zone.label,
    id: zone.id,
    latest_version: 8,
    updated_at_ms: Date.UTC(2026, 11, 28, 1, 0, 0),
  });
}

function serverAdvanced(base: PolicyBundleBase, zone: PolicyBundleZone): PolicyBundleBase {
  const next = structuredClone(base);
  if (zone === "policies") {
    next.policies = {
      ...next.policies,
      version: next.policies.version + 1,
      config: { ...next.policies.config, timeout: { request_timeout: "30s" } } as PolicyConfig,
    };
  } else if (zone === "guardrails") {
    next.guardrails = {
      ...next.guardrails,
      version: next.guardrails.version + 1,
      config: {
        ...next.guardrails.config,
        request: [
          {
            kind: "regex",
            action: "audit",
            rules: [{ pattern: "remote-[0-9]+" }],
            scope: ["messages"],
          },
        ],
      } as unknown as GuardrailConfig,
    };
  } else {
    next.mcpServers = {
      ...next.mcpServers,
      version: next.mcpServers.version + 1,
      servers: next.mcpServers.servers.map((server) => ({
        ...server,
        host: "https://remote.example/sse",
      })),
    };
  }
  return next;
}

describe("G1 整批保存：一次确认的唯一真实结果", () => {
  it("正常全成功：一次请求带三分区各自版本，confirmed 后才清三份草稿", async () => {
    const initial = makeBase();
    let server = structuredClone(initial);
    const gateway: PolicyBundleGateway = {
      savePolicyBundle: vi.fn(async (request: PolicyBundleRequest) => {
        const response = responseFor(server, request);
        server = baseFromResponse(response);
        return response;
      }),
    };
    const page = new PageHarness(initial, gateway);
    const drafts = page.editAll();

    const result = await page.save();

    expect(result.ok).toBe(true);
    expect(gateway.savePolicyBundle).toHaveBeenCalledTimes(1);
    expect(gateway.savePolicyBundle).toHaveBeenCalledWith({
      policies: { version: 3, config: drafts.policies },
      guardrails: { version: 4, config: drafts.guardrails },
      mcp: { version: 5, config: drafts.mcp },
    });
    expect(page.state.drafts).toEqual({ policies: null, guardrails: null, mcp: null });
    expect(page.base.policies.version).toBe(4);
    expect(page.base.guardrails.version).toBe(5);
    expect(page.base.mcpServers.version).toBe(6);
    expect(page.feedback.phase).toBe("applied");
    expect(page.feedback.appliedDescription).toContain("流量策略、护栏、MCP");
    expect(page.feedback.appliedDescription).toContain("基座网关已确认配置同步");
    if (!result.ok) throw new Error("expected success");
    expect(appliedHeadingFor(result.response)).toBe("已生效");
    expect(appliedVariantFor(result.response)).toBe("success");
  });

  it("只提交真正脏的分区；未改动的非空草稿不推动其版本", async () => {
    const base = makeBase();
    const drafts = editAll(base);
    drafts.guardrails = structuredClone(base.guardrails.config);
    drafts.mcp = null;
    const request = buildPolicyBundleRequest(base, drafts);
    expect(request).not.toBeNull();
    expect(Object.keys(request ?? {})).toEqual(["policies"]);
    expect(submittedLabels(request as PolicyBundleRequest)).toEqual(["流量策略"]);
  });

  it("网关未启用管理口：写入成功但未确认，不用已生效口径且草稿保留到核对收敛", async () => {
    const base = makeBase();
    const request = editAll(base);
    const gateway: PolicyBundleGateway = {
      savePolicyBundle: vi.fn(async (req: PolicyBundleRequest) => ({
        ...responseFor(base, req),
        applied: {
          revision_id: "rev-written",
          changed: true,
          confirmed: false,
          unavailable: true,
          detail: "管理接口未启用，无法向基座网关确认，按写成功算生效",
        },
      })),
    };
    const page = new PageHarness(base, gateway);
    page.editAll(request);
    const result = await page.save();
    if (!result.ok) throw new Error("expected written success");
    expect(appliedHeadingFor(result.response)).toBe("已写入并下发，尚未确认同步");
    expect(appliedVariantFor(result.response)).toBe("warning");
    const description = describeBundleApplied(result.response, result.submitted);
    expect(description).toContain("无法确认运行态同步");
    expect(description).not.toContain("已确认");
    expect(description).toContain("草稿暂保留");
    expect(page.feedback.phase).toBe("applied");
    expect(page.feedback.appliedDescription).not.toContain("已生效");
    // lead 不变量：仅 confirmed=true 才清对应草稿。管理口 off 时服务端已写入并推进版本，
    // 但草稿保留；它们此时已等于新基线的服务端文档，不会脏化为重复提交。
    expect(page.state.drafts).toEqual(request);
    expect(buildPolicyBundleRequest(page.base, page.state.drafts)).toBeNull();
    expect(page.base.policies.version).toBe(4);

    // 用户点「刷新核对」只回读并按真实新版本收敛，不重发写请求。
    await page.reload(page.base);
    expect(gateway.savePolicyBundle).toHaveBeenCalledTimes(1);
    expect(page.state.drafts).toEqual({ policies: null, guardrails: null, mcp: null });
    expect(page.state.reconciled).toEqual({
      cleared: ["policies", "guardrails", "mcp"],
      retained: [],
    });
  });
});

describe("G1 分别注入第 1/2/3 分区校验失败：整批不生效、全草稿保留、修正后续提 payload 准确", () => {
  it.each(ZONES)("$label 校验失败", async (target) => {
    const initial = makeBase();
    let fail = true;
    const gateway: PolicyBundleGateway = {
      savePolicyBundle: vi.fn(async (request: PolicyBundleRequest) => {
        if (fail) {
          throw new ApiError(
            422,
            "VALIDATION_ERROR",
            "整批配置未通过基座网关校验，本次保存没有写入任何分区",
            "req-invalid",
            { errors: [target.label + "：字段 " + target.zone + " 未通过校验"] },
          );
        }
        return responseFor(initial, request);
      }),
    };
    const page = new PageHarness(initial, gateway);
    const original = page.editAll();

    const failed = await page.save();

    expect(failed.ok).toBe(false);
    expect(gateway.savePolicyBundle).toHaveBeenCalledTimes(1);
    expect(page.state.drafts).toEqual(original);
    expect(page.base).toEqual(initial);
    expect(page.feedback.phase).toBe("failed");
    expect(page.feedback.locked).toBe(false);
    expect(page.feedback.failureReason).toContain("没有写入任何分区");
    expect(page.feedback.failureReason).toContain(target.label);

    // 用户只修正出错分区的取值，另外两份草稿没重编辑：续提仍带三分区、各自原版本。
    fail = false;
    const fixed = newerDraft(target.zone, original);
    page.edit(target.zone, fixed);
    const retried = await page.save();
    expect(retried.ok).toBe(true);
    expect(gateway.savePolicyBundle).toHaveBeenCalledTimes(2);
    expect((gateway.savePolicyBundle as ReturnType<typeof vi.fn>).mock.calls[1]?.[0]).toEqual({
      policies: { version: 3, config: fixed.policies },
      guardrails: { version: 4, config: fixed.guardrails },
      mcp: { version: 5, config: fixed.mcp },
    });
    expect(page.state.drafts).toEqual({ policies: null, guardrails: null, mcp: null });
  });
});

describe("G1 分别注入第 1/2/3 分区版本冲突：全保留、核对不丢草稿、按新版本续提", () => {
  it.each(ZONES)("$label 冲突", async (target) => {
    const initial = makeBase();
    let fail = true;
    const gateway: PolicyBundleGateway = {
      savePolicyBundle: vi.fn(async (request: PolicyBundleRequest) => {
        if (fail) throw conflictError(target);
        return responseFor(page.base, request);
      }),
    };
    const page = new PageHarness(initial, gateway);
    const original = page.editAll();

    const failed = await page.save();

    expect(failed.ok).toBe(false);
    expect(gateway.savePolicyBundle).toHaveBeenCalledTimes(1);
    expect(page.state.drafts).toEqual(original);
    expect(page.feedback.phase).toBe("failed");
    expect(page.feedback.conflict).toBe(true);
    expect(page.feedback.locked).toBe(false);

    const server = serverAdvanced(initial, target.zone);
    await page.reload(server);
    // 刷新核对只回读；其它两份与冲突份的用户草稿全部还在，版本以真实回读为准。
    expect(gateway.savePolicyBundle).toHaveBeenCalledTimes(1);
    expect(page.state.drafts).toEqual(original);
    expect(page.feedback.phase).toBe("idle");
    expect(page.base).toEqual(server);
    expect(page.state.reconciled).toEqual({
      cleared: [],
      retained: ["policies", "guardrails", "mcp"],
    });
    expect(describeReconcile(page.state.reconciled)).toContain("草稿全部保留");

    // 在最新服务端内容上重新表达该分区的改动（已纳入远端新值），续提带新版本且只带脏项。
    const resolved = structuredClone(page.state.drafts);
    if (target.zone === "policies") {
      resolved.policies = structuredClone(server.policies.config);
      resolved.policies.timeout = { ...(resolved.policies.timeout ?? {}), request_timeout: "20s" };
    } else if (target.zone === "guardrails") {
      resolved.guardrails = structuredClone(server.guardrails.config);
      resolved.guardrails.request = [
        {
          kind: "regex",
          action: "mask",
          rules: [{ pattern: "resolved-[0-9]+" }],
          scope: ["messages"],
        },
      ] as unknown as GuardrailConfig["request"];
    } else {
      resolved.mcp = structuredClone({
        servers: server.mcpServers.servers,
        port: server.mcpServers.port,
      });
      resolved.mcp.servers = resolved.mcp.servers.map((row) => ({
        ...row,
        host: "https://mcp-resolved.example/sse",
      }));
    }
    page.edit(target.zone, resolved);
    fail = false;
    const retried = await page.save();
    expect(retried.ok).toBe(true);
    expect(gateway.savePolicyBundle).toHaveBeenCalledTimes(2);
    expect((gateway.savePolicyBundle as ReturnType<typeof vi.fn>).mock.calls[1]?.[0]).toEqual({
      policies: { version: server.policies.version, config: resolved.policies },
      guardrails: { version: server.guardrails.version, config: resolved.guardrails },
      mcp: { version: server.mcpServers.version, config: resolved.mcp },
    });
    expect(page.state.drafts).toEqual({ policies: null, guardrails: null, mcp: null });
  });
});

describe("G1 下发失败与不确定态：只有真正确认才说已生效", () => {
  it("网关明确回滚上一版：失败态保留全部草稿，可原版本重试", async () => {
    const initial = makeBase();
    let fail = true;
    const gateway: PolicyBundleGateway = {
      savePolicyBundle: vi.fn(async (request: PolicyBundleRequest) => {
        if (fail) {
          throw new ApiError(
            502,
            "APPLY_FAILED",
            "基座网关未确认新配置生效（测试注入）；已恢复上一版",
            "req-failed",
            { revision: "rev-failed", restored: true, state_inconsistent: false },
          );
        }
        return responseFor(initial, request);
      }),
    };
    const page = new PageHarness(initial, gateway);
    const original = page.editAll();
    const failed = await page.save();
    expect(failed.ok).toBe(false);
    expect(page.feedback.phase).toBe("failed");
    expect(page.feedback.locked).toBe(false);
    expect(page.state.drafts).toEqual(original);
    expect(page.base).toEqual(initial);

    fail = false;
    const retried = await page.save();
    expect(retried.ok).toBe(true);
    expect((gateway.savePolicyBundle as ReturnType<typeof vi.fn>).mock.calls[1]?.[0]).toEqual({
      policies: { version: 3, config: original.policies },
      guardrails: { version: 4, config: original.guardrails },
      mcp: { version: 5, config: original.mcp },
    });
    expect(page.state.drafts).toEqual({ policies: null, guardrails: null, mcp: null });
  });

  it("网关既未确认也未恢复上一版：进入状态待核对、锁重提，不能显示没有生效", async () => {
    const initial = makeBase();
    let fail = true;
    const gateway: PolicyBundleGateway = {
      savePolicyBundle: vi.fn(async (request: PolicyBundleRequest) => {
        if (fail) {
          throw new ApiError(
            502,
            "APPLY_FAILED",
            "基座网关未确认新配置生效（测试注入）；恢复上一版失败（rollback rejected）：基座网关当前运行的配置与系统记录不一致",
            "req-inconsistent",
            { revision: "rev-inconsistent", restored: false, state_inconsistent: true },
          );
        }
        return responseFor(initial, request);
      }),
    };
    const page = new PageHarness(initial, gateway);
    const original = page.editAll();
    const failed = await page.save();
    expect(failed.ok).toBe(false);
    expect(page.feedback.phase).toBe("inconsistent");
    expect(page.feedback.locked).toBe(true);
    expect(page.feedback.conflict).toBe(false);
    expect(page.feedback.failureReason).toContain("基座网关当前运行的配置与系统记录不一致");
    expect(SAVE_INCONSISTENT_TITLE).toBe("线上配置状态待核对");
    expect(SAVE_INCONSISTENT_TEXT).toContain("草稿全部保留");
    expect(page.state.drafts).toEqual(original);

    // 锁住期间核对：服务端仍是旧基线与旧版本，草稿全部保留；解锁后原版本可恢复性重提。
    await page.reload(initial);
    expect(page.state.drafts).toEqual(original);
    expect(page.feedback.locked).toBe(false);
    expect(page.state.reconciled?.retained).toEqual(["policies", "guardrails", "mcp"]);
    fail = false;
    const recovered = await page.save();
    expect(recovered.ok).toBe(true);
    expect((gateway.savePolicyBundle as ReturnType<typeof vi.fn>).mock.calls[1]?.[0]).toEqual({
      policies: { version: 3, config: original.policies },
      guardrails: { version: 4, config: original.guardrails },
      mcp: { version: 5, config: original.mcp },
    });
    expect(page.state.drafts).toEqual({ policies: null, guardrails: null, mcp: null });
  });

  it("超时但服务端实际成功：锁定+保留全部草稿；刷新核对读取新版本后收敛，不重复写", async () => {
    const initial = makeBase();
    let server = structuredClone(initial);
    const gateway: PolicyBundleGateway = {
      savePolicyBundle: vi.fn(async (request: PolicyBundleRequest) => {
        // 服务端已提交整批，只是响应在返回前端前超时。
        server = baseFromResponse(responseFor(server, request));
        throw timeoutError("/api/v1/policy-bundle", 180000);
      }),
    };
    const page = new PageHarness(initial, gateway);
    const original = page.editAll();

    const timedOut = await page.save();
    expect(timedOut.ok).toBe(false);
    expect(page.feedback.phase).toBe("uncertain");
    expect(page.feedback.locked).toBe(true);
    expect(page.feedback.failureReason).toContain("服务端可能已生效");
    expect(page.state.drafts).toEqual(original);
    // 前端手里仍是旧版本，绝不能在未核对前自己清草稿或把旧版本当已保存。
    expect(page.base).toEqual(initial);
    expect(gateway.savePolicyBundle).toHaveBeenCalledTimes(1);

    await page.reload(server);
    expect(gateway.savePolicyBundle).toHaveBeenCalledTimes(1);
    expect(page.base.policies.version).toBe(4);
    expect(page.base.guardrails.version).toBe(5);
    expect(page.base.mcpServers.version).toBe(6);
    expect(page.state.drafts).toEqual({ policies: null, guardrails: null, mcp: null });
    expect(page.state.reconciled).toEqual({
      cleared: ["policies", "guardrails", "mcp"],
      retained: [],
    });
    const note = describeReconcile(page.state.reconciled);
    expect(note).toContain("已是服务端最新配置");
    expect(note).toContain("没有重复提交");
    expect(page.feedback.phase).toBe("idle");
  });

  it("超时但服务端未提交：核对后全部草稿保留、按原版本续提成功", async () => {
    const initial = makeBase();
    let fail = true;
    const gateway: PolicyBundleGateway = {
      savePolicyBundle: vi.fn(async (request: PolicyBundleRequest) => {
        if (fail) throw timeoutError("/api/v1/policy-bundle", 180000);
        return responseFor(initial, request);
      }),
    };
    const page = new PageHarness(initial, gateway);
    const original = page.editAll();
    expect((await page.save()).ok).toBe(false);
    expect(page.feedback.locked).toBe(true);

    await page.reload(structuredClone(initial));
    expect(page.state.drafts).toEqual(original);
    expect(page.state.reconciled?.retained).toEqual(["policies", "guardrails", "mcp"]);
    expect(page.feedback.locked).toBe(false);
    fail = false;
    const retried = await page.save();
    expect(retried.ok).toBe(true);
    expect((gateway.savePolicyBundle as ReturnType<typeof vi.fn>).mock.calls[1]?.[0]).toEqual({
      policies: { version: 3, config: original.policies },
      guardrails: { version: 4, config: original.guardrails },
      mcp: { version: 5, config: original.mcp },
    });
  });

  it("超时且服务端已成功后，核对前又改了护栏：只收敛已一致的两份，保留护栏新草稿并以新版本续提", async () => {
    const initial = makeBase();
    let server = structuredClone(initial);
    const savePolicyBundle = vi.fn(async (request: PolicyBundleRequest) => {
      if (savePolicyBundle.mock.calls.length === 1) {
        server = baseFromResponse(responseFor(server, request));
        throw timeoutError("/api/v1/policy-bundle", 180000);
      }
      return responseFor(server, request);
    });
    const gateway: PolicyBundleGateway = { savePolicyBundle };
    const page = new PageHarness(initial, gateway);
    const original = page.editAll();
    expect((await page.save()).ok).toBe(false);

    const edited = structuredClone(original);
    const newerGuard = structuredClone(original.guardrails);
    if (newerGuard === null) throw new Error("test setup: guardrail draft missing");
    newerGuard.streaming = "Enabled";
    newerGuard.request[0] = {
      ...newerGuard.request[0],
      rules: [{ pattern: "after-timeout-[0-9]+" }],
    } as (typeof newerGuard.request)[number];
    edited.guardrails = newerGuard;
    page.edit("guardrails", edited);

    await page.reload(server);
    expect(page.state.reconciled).toEqual({
      cleared: ["policies", "mcp"],
      retained: ["guardrails"],
    });
    expect(page.state.drafts.policies).toBeNull();
    expect(page.state.drafts.mcp).toBeNull();
    expect(page.state.drafts.guardrails).toEqual(newerGuard);
    expect(page.state.drafts.guardrails).not.toEqual(original.guardrails);
    expect(describeReconcile(page.state.reconciled)).toContain("护栏 仍有未保存修改，草稿已保留");

    const retried = await page.save();
    expect(retried.ok).toBe(true);
    const secondCall = savePolicyBundle.mock.calls[1]?.[0];
    expect(secondCall).toEqual({
      guardrails: { version: server.guardrails.version, config: newerGuard },
    });
    expect(secondCall).not.toHaveProperty("policies");
    expect(secondCall).not.toHaveProperty("mcp");
    expect(page.state.drafts).toEqual({ policies: null, guardrails: null, mcp: null });
  });

  it("提交等待期间继续编辑的分区：成功响应不能清掉比提交更新鲜的草稿", async () => {
    const initial = makeBase();
    const gateway: PolicyBundleGateway = {
      savePolicyBundle: vi.fn(async (request: PolicyBundleRequest) =>
        responseFor(initial, request),
      ),
    };
    const page = new PageHarness(initial, gateway);
    const original = page.editAll();
    const newer = newerDraft("guardrails", original);
    const pending = page.save();
    // page.save 已同步捕获提交时的草稿快照；模拟响应回来前用户继续改护栏。
    page.edit("guardrails", newer);
    const result = await pending;
    expect(result.ok).toBe(true);
    expect(page.state.drafts.policies).toBeNull();
    expect(page.state.drafts.mcp).toBeNull();
    expect(page.state.drafts.guardrails).toEqual(newer.guardrails);
    expect(page.base.guardrails.version).toBe(5);
  });
});

describe("GatewayPoliciesPage 接线（删除旧三次 PUT 编排）", () => {
  const source = readFileSync(
    new URL("../../../pages/gateway-policies.tsx", import.meta.url),
    "utf8",
  );

  it("保存只调用整批入口，草稿迁移与核对收敛走同一个 reducer", () => {
    expect(source).toContain("submitPolicyBundle");
    expect(source).toContain("policyBundleDraftReducer");
    expect(source).toContain('type: "bundle-saved"');
    expect(source).toContain('type: "reconcile"');
    expect(source).toContain('setQueryData(["policies"], result.response.policies)');
    expect(source).toContain('setQueryData(["guardrails"], result.response.guardrails)');
    expect(source).toContain('setQueryData(["mcp-servers"], result.response.mcp)');
    expect(source).toContain("if (result.response.applied.confirmed)");
    expect(source).not.toContain("savePolicies(");
    expect(source).not.toContain("saveGuardrails(");
    expect(source).not.toContain("saveMcpServers(");
    expect(source).not.toContain("clearDrafts");
  });
});
