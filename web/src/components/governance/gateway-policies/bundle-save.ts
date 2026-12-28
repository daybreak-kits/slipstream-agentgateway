import type {
  GuardrailConfig,
  GuardrailsResponse,
  McpServersResponse,
  PoliciesResponse,
  PolicyBundleRequest,
  PolicyBundleResponse,
  PolicyConfig,
} from "@/lib/control-plane/operations/governance";

import {
  countDirtyGuardrails,
  countDirtyMcp,
  countDirtyPolicies,
  jsonEqual,
  type McpDraftDocument,
} from "./helpers";

/** G1 方案 A：一次确认只提交一个整批请求；页面状态机只认服务端的权威结果。 */
export const BUNDLE_ZONE_ORDER = ["policies", "guardrails", "mcp"] as const;
export type PolicyBundleZone = (typeof BUNDLE_ZONE_ORDER)[number];

export const BUNDLE_ZONE_LABELS: Record<PolicyBundleZone, string> = {
  policies: "流量策略",
  guardrails: "护栏",
  mcp: "MCP",
};

/** 三个查询各自的最新权威文档；version 是各分区自己的乐观并发令牌。 */
export interface PolicyBundleBase {
  policies: PoliciesResponse;
  guardrails: GuardrailsResponse;
  mcpServers: McpServersResponse;
}

/** 三份页级草稿：null 表示该分区没有未保存修改（或已确认保存/核对收敛）。 */
export interface PolicyBundleDrafts {
  policies: PolicyConfig | null;
  guardrails: GuardrailConfig | null;
  mcp: McpDraftDocument | null;
}

export interface BundleReconcileResult {
  cleared: PolicyBundleZone[];
  retained: PolicyBundleZone[];
}

export interface PolicyBundleDraftState {
  drafts: PolicyBundleDrafts;
  /** 最近一次「刷新核对」实际看到的结果；下一次编辑/提交或新核对会替换它。 */
  reconciled: BundleReconcileResult | null;
}

export const EMPTY_POLICY_BUNDLE_DRAFTS: PolicyBundleDrafts = {
  policies: null,
  guardrails: null,
  mcp: null,
};

export const INITIAL_POLICY_BUNDLE_DRAFT_STATE: PolicyBundleDraftState = {
  drafts: EMPTY_POLICY_BUNDLE_DRAFTS,
  reconciled: null,
};

export type PolicyBundleDraftAction =
  | { type: "set-policies"; draft: PolicyConfig | null }
  | { type: "set-guardrails"; draft: GuardrailConfig | null }
  | { type: "set-mcp"; draft: McpDraftDocument | null }
  | { type: "bundle-saved"; request: PolicyBundleRequest }
  | { type: "reconcile"; base: PolicyBundleBase };

function setDraft(
  state: PolicyBundleDraftState,
  zone: PolicyBundleZone,
  draft: PolicyBundleDrafts[PolicyBundleZone],
): PolicyBundleDraftState {
  return {
    drafts: { ...state.drafts, [zone]: draft },
    reconciled: null,
  };
}

/**
 * 只选真正脏的分区，各带当前服务端版本；返回 null 表示没有可提交内容。
 * 未改动的非空草稿不得顺带推进版本，更不得因别的分区变脏而被动重发。
 */
export function buildPolicyBundleRequest(
  base: PolicyBundleBase,
  drafts: PolicyBundleDrafts,
): PolicyBundleRequest | null {
  const request: PolicyBundleRequest = {};
  if (drafts.policies !== null && countDirtyPolicies(base.policies.config, drafts.policies) > 0) {
    request.policies = { version: base.policies.version, config: drafts.policies };
  }
  if (
    drafts.guardrails !== null &&
    countDirtyGuardrails(base.guardrails.config, drafts.guardrails) > 0
  ) {
    request.guardrails = { version: base.guardrails.version, config: drafts.guardrails };
  }
  if (drafts.mcp !== null && countDirtyMcp(mcpBase(base.mcpServers), drafts.mcp) > 0) {
    request.mcp = {
      version: base.mcpServers.version,
      config: { servers: drafts.mcp.servers, port: drafts.mcp.port },
    };
  }
  return submittedZones(request).length === 0 ? null : request;
}

function mcpBase(mcp: McpServersResponse): McpDraftDocument {
  return { servers: mcp.servers, port: mcp.port };
}

export function submittedZones(request: PolicyBundleRequest): PolicyBundleZone[] {
  return BUNDLE_ZONE_ORDER.filter((zone) => request[zone] !== undefined && request[zone] !== null);
}

export function submittedLabels(request: PolicyBundleRequest): string[] {
  return submittedZones(request).map((zone) => BUNDLE_ZONE_LABELS[zone]);
}

export interface PolicyBundleGateway {
  savePolicyBundle(request: PolicyBundleRequest): Promise<PolicyBundleResponse>;
}

export interface SubmittedPolicyBundle {
  request: PolicyBundleRequest;
  response: PolicyBundleResponse;
  submitted: string[];
}

/** 页面唯一保存调用：一次请求发出所有脏分区及各自版本；绝不拆成多次 PUT。 */
export async function submitPolicyBundle(
  base: PolicyBundleBase,
  drafts: PolicyBundleDrafts,
  gateway: PolicyBundleGateway,
): Promise<SubmittedPolicyBundle> {
  const request = buildPolicyBundleRequest(base, drafts);
  if (request === null) throw new Error("没有待保存的改动");
  const submitted = submittedLabels(request);
  const response = await gateway.savePolicyBundle(request);
  return { request, response, submitted };
}

/** 当前草稿是否已与这份服务端文档一致（现有脏计数口径）。 */
export function draftMatchesBase(
  base: PolicyBundleBase,
  drafts: PolicyBundleDrafts,
  zone: PolicyBundleZone,
): boolean {
  if (zone === "policies") {
    return (
      drafts.policies === null || countDirtyPolicies(base.policies.config, drafts.policies) === 0
    );
  }
  if (zone === "guardrails") {
    return (
      drafts.guardrails === null ||
      countDirtyGuardrails(base.guardrails.config, drafts.guardrails) === 0
    );
  }
  return drafts.mcp === null || countDirtyMcp(mcpBase(base.mcpServers), drafts.mcp) === 0;
}

/**
 * 刷新核对：只按服务端真实最新版本/文档收敛「已经和线上一致」的草稿，其余原样保留。
 * 不提交、不重置版本，也不清空其它尚未保存的分区。
 */
export function reconcileDrafts(
  base: PolicyBundleBase,
  drafts: PolicyBundleDrafts,
): { drafts: PolicyBundleDrafts; result: BundleReconcileResult } {
  const cleared: PolicyBundleZone[] = [];
  const retained: PolicyBundleZone[] = [];
  const next: PolicyBundleDrafts = { ...drafts };
  for (const zone of BUNDLE_ZONE_ORDER) {
    if (drafts[zone] === null) continue;
    if (draftMatchesBase(base, drafts, zone)) {
      // 三种草稿的可空联合类型无法通过动态键安全赋值，按分区显式收窄。
      if (zone === "policies") next.policies = null;
      else if (zone === "guardrails") next.guardrails = null;
      else next.mcp = null;
      cleared.push(zone);
    } else {
      retained.push(zone);
    }
  }
  return { drafts: next, result: { cleared, retained } };
}

/** 页面草稿状态机：保存成功只收敛本次提交且提交后未被继续编辑的分区。 */
export function policyBundleDraftReducer(
  state: PolicyBundleDraftState,
  action: PolicyBundleDraftAction,
): PolicyBundleDraftState {
  switch (action.type) {
    case "set-policies":
      return setDraft(state, "policies", action.draft);
    case "set-guardrails":
      return setDraft(state, "guardrails", action.draft);
    case "set-mcp":
      return setDraft(state, "mcp", action.draft);
    case "bundle-saved": {
      const { request } = action;
      const next: PolicyBundleDrafts = { ...state.drafts };
      if (request.policies) {
        if (next.policies === null || jsonEqual(next.policies, request.policies.config)) {
          next.policies = null;
        }
      }
      if (request.guardrails) {
        if (next.guardrails === null || jsonEqual(next.guardrails, request.guardrails.config)) {
          next.guardrails = null;
        }
      }
      if (request.mcp) {
        if (next.mcp === null || jsonEqual(next.mcp, request.mcp.config)) {
          next.mcp = null;
        }
      }
      return { drafts: next, reconciled: null };
    }
    case "reconcile": {
      const { drafts, result } = reconcileDrafts(action.base, state.drafts);
      return { drafts, reconciled: result };
    }
  }
}

/** 只有服务端明确 confirmed=true 才允许用「已生效/网关已确认」的口径。 */
export function appliedHeadingFor(response: PolicyBundleResponse): string {
  const { applied } = response;
  if (!applied.confirmed) {
    return applied.unavailable ? "已写入并下发，尚未确认同步" : "已下发，等待网关确认";
  }
  return applied.changed ? "已生效" : "已重新下发（未新增版本）";
}

export function appliedVariantFor(response: PolicyBundleResponse): "success" | "warning" {
  return response.applied.confirmed ? "success" : "warning";
}

export function describeBundleApplied(
  response: PolicyBundleResponse,
  submitted: readonly string[],
): string {
  const labels = submitted.length > 0 ? submitted.join("、") : "所选分区";
  const { applied } = response;
  if (applied.confirmed) {
    return applied.changed
      ? labels + " 已写入并下发，基座网关已确认配置同步（配置版本已留档）"
      : labels + " 已重新下发；" + applied.detail;
  }
  if (applied.unavailable) {
    return (
      labels +
      " 已写入并下发，但基座网关管理接口未启用，无法确认运行态同步；" +
      "系统按写入完成记录版本。对应草稿暂保留，待网关确认或刷新核对后收敛。"
    );
  }
  return labels + " 已写入并下发：" + applied.detail;
}

/** 核对后的说明只陈述已读取到的事实；收敛不代表本页面替用户再次下发。 */
export function describeReconcile(result: BundleReconcileResult | null): string | null {
  if (result === null) return null;
  if (result.cleared.length > 0 && result.retained.length === 0) {
    return (
      "核对完成：" +
      result.cleared.map((zone) => BUNDLE_ZONE_LABELS[zone]).join("、") +
      " 已是服务端最新配置，对应草稿已收敛；没有重复提交。"
    );
  }
  if (result.cleared.length > 0 && result.retained.length > 0) {
    return (
      "核对完成：" +
      result.cleared.map((zone) => BUNDLE_ZONE_LABELS[zone]).join("、") +
      " 已与服务端一致，草稿已收敛；" +
      result.retained.map((zone) => BUNDLE_ZONE_LABELS[zone]).join("、") +
      " 仍有未保存修改，草稿已保留。"
    );
  }
  return (
    "核对完成：服务端尚未包含" +
    result.retained.map((zone) => BUNDLE_ZONE_LABELS[zone]).join("、") +
    " 的草稿改动，草稿全部保留，可修正后重新提交。"
  );
}
