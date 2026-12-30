/**
 * HTTP 适配器：把 control-plane 的 typed operations 落到真实 /api/v1 API。
 *
 * 页面不 import 本文件的传输层细节；只通过组合根（control-plane/index.ts）拿到
 * 一个 ControlPlane。本文件同时承载：
 *  - 请求管道（fetch、超时、401 广播会话失效、错误归一）；
 *  - 各领域操作的真实实现（URL/query/body 组装、响应信封归一）；
 *  - 展示用用户平台地址 API_BASE_LABEL。
 */

import type {
  AddressTestOut,
  AdoptModelsDevBatchResult,
  AuthFailureOut,
  ApiKeyRevealedOut,
  ApiKeyRotatedOut,
  ConfigRevisionDiffOut,
  FlowReportOut,
  FxSettingsSavedOut,
  FxSyncOut,
  LogAttemptsOut,
  LogQuerySyntaxOut,
  HeatmapReportOut,
  LatencyReportOut,
  LedgerEntryOut,
  LogItemOut,
  LogListEnvelope,
  LogPayloadOut,
  ModelsDevCandidatesOut,
  ModelsDevDraftOut,
  ModelsDevSnapshotStatus,
  ReportsOverviewOut,
  SettingsSchemaOut,
  SettingsSavedOut,
  TimeseriesReportOut,
} from "@/generated/contract";
import type {
  OidcBindingsOut,
  OidcBindStartOut,
  OidcSettingsIn,
  OidcSettingsOut,
  OidcStatusOut,
  OidcTestIn,
  OidcTestOut,
} from "@/generated/contract";
import type { MyModelOut, SelfPasswordChange } from "@/generated/contract";
import type {
  ApiKey,
  AuditLogList,
  AvailabilityRule,
  ConfigRevision,
  ConnectionInfo,
  ModelBatchResult,
  ModelTarget,
  MySpendResponse,
  PublicModel,
  PublicModelPrice,
  UpstreamModel,
  UserPreferences,
  UserTreeResponse,
  UserTreeNode,
} from "@/types";

import { DEFAULT_PAGE_SIZE } from "@/lib/page-size";
import { notifySessionEnded } from "@/lib/session-expired";

import {
  ApiError,
  apiErrorFromResponse,
  networkError,
  responseLostError,
  timeoutError,
  TIMEOUT_ERROR_CODE,
} from "./errors";
import { AUTH_REQUEST_TIMEOUT_MS, authFetch, type AuthHttpOptions } from "./auth-http";

export { AUTH_REQUEST_TIMEOUT_MS, authFetch, type AuthHttpOptions };
import type { ControlPlane } from "./operations";
import type { BootstrapOperations, BootstrapPayload } from "./operations/bootstrap";
import type { AvailabilityPatchResult, ModelsOperations } from "./operations/models";
import type { AuthFailureListQuery, LogListQuery, LogsOperations } from "./operations/logs";
import type {
  BalanceResult,
  CreatedUser,
  DeleteUserResult,
  PasswordSetResult,
  UserBatchResult,
  UsersOperations,
} from "./operations/users";
import type { AdminIdentity, AuthOperations, LoginOutcome } from "./operations/auth";
import type { AuditsOperations } from "./operations/audits";
import type { PlaygroundChatRequest, PlaygroundOperations } from "./operations/playground";
import type {
  GatewayRuntimeDetail,
  SystemOperations,
  SystemStatus,
  UsagePullResult,
} from "./operations/system";
import type {
  NotificationCount,
  NotificationList,
  NotificationListQuery,
  NotificationsOperations,
} from "./operations/notifications";
import type { OnboardingOperations, OnboardingStatus } from "./operations/onboarding";
import type { OidcOperations } from "./operations/oidc";
import type { ClientKeysOperations, IssuedApiKey } from "./operations/client-keys";
import type { ApplyRevision, ConfigOperations } from "./operations/config";
import type { PriceExportFile, PriceImportResult, PricesOperations } from "./operations/prices";
import type {
  GovernanceOperations,
  GuardrailsResponse,
  PolicyBundleRequest,
  PolicyBundleResponse,
  PoliciesResponse,
  ValidateResult,
} from "./operations/governance";
import type { PermissionGroup, RoleDefinition, RolesOperations } from "./operations/roles";
import type {
  McpAudienceOptions,
  McpAudienceUpdateBody,
  McpDraftCreateBody,
  McpDraftUpdateBody,
  McpLifecycleActionBody,
  McpOperations,
  McpSecretBindingsWriteBody,
  McpServiceDraft,
  McpServiceDraftList,
  McpServiceDeleteResult,
  McpSourceCatalog,
} from "./operations/mcp";
import {
  normalizeUpstream,
  normalizeUpstreamList,
  normalizeUpstreamOptions,
  normalizeUpstreamTestResult,
  type McpUpstreamCreateInput,
  type McpUpstreamOperations,
  type McpUpstreamUpdateInput,
} from "./operations/mcp-upstreams";
import type {
  FxSaveBody,
  FxSettingsPayload,
  SettingsAddressSnapshot,
  SettingsOperations,
  SettingsResponse,
} from "./operations/settings";
import type {
  FlowQuery,
  HeatmapQuery,
  MarginReport,
  ReportWindow,
  ReportsOperations,
  TimeseriesQuery,
} from "./operations/reports";
import type {
  KeyBatchDeleteResult,
  KeyTestResult,
  ModelProbeResponse,
  ModelTestResultsResponse,
  ProbeResultView,
  UpstreamRow,
  UpstreamsOperations,
} from "./operations/upstreams";
import type {
  ClientKeyFilterCountsQuery,
  FilterCounts,
  PublicModelFilterCountsQuery,
  UpstreamFilterCountsQuery,
  UpstreamModelFilterCountsQuery,
  UserFilterCountsQuery,
} from "./operations/filter-counts";
import {
  filterCountsQueryString,
  listQueryString,
  unwrapList,
  type ListEnvelope,
  type OperationOptions,
} from "./types";

/** 同源部署（单端口）时为 ""；独立前端部署或需要跨源时用 VITE_API_BASE 覆盖。 */
export const API_BASE: string = import.meta.env.VITE_API_BASE ?? "";
/** 界面展示用的「用户平台地址」：同源部署显示当前 origin，而不是空串。 */
export const API_BASE_LABEL: string =
  API_BASE || (typeof window === "undefined" ? "" : window.location.origin);

const DEFAULT_QUERY_TIMEOUT_MS = 30_000;
/**
 * 票 56：写操作会排队渲染、下发并等基座网关确认（确认本身最长 30 秒），
 * 排队时还要等前面的保存走完。30 秒会在服务端刚返回时抢跑，前端会误报超时；
 * 这里给写操作留足 3 分钟（5 个 30 秒确认 + 余量）。
 */
const DEFAULT_SAVE_TIMEOUT_MS = 180_000;

/** 一次 HTTP 调用的描述：方法 + 已拼好的后端路径 + JSON body + 调用选项。 */
export interface HttpRequest {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
  options?: OperationOptions;
  /** 票 172：重要写的幂等键，随请求头发给后端，重复提交只生效一次。 */
  idempotencyKey?: string;
}

/**
 * 传输层接口：测试注入捕获实现，验证操作拼出的 method/path/body。
 * stream 是流式通道（W5 票05）：返回原始 Response 交给调用方读 SSE；
 * 只测 JSON 操作的测试替身可以不实现它。
 */
export interface HttpRequester {
  <T>(request: HttpRequest): Promise<T>;
  stream?: (request: HttpRequest) => Promise<Response>;
}

/**
 * 真实 fetch 管道：AbortController 透传 + 超时 + 错误归一。
 * 传输层不弹 toast、不记第二份通知历史；抛出的 ApiError 交给页面/调用层呈现真实错误态。
 */
export function createHttpRequester(options: { baseUrl?: string } = {}): HttpRequester {
  const baseUrl = options.baseUrl ?? API_BASE;

  /**
   * 发请求并归一错误。feedback=false（流式调用）时 401 也由调用方处理：
   * Playground 页面自己提示「生成失败」，transport 不广播会话失效。
   */
  async function send(
    { method, path, body, options: opts, idempotencyKey }: HttpRequest,
    feedback: boolean,
  ): Promise<Response> {
    const isQuery = method === "GET";
    const {
      timeoutMs = isQuery ? DEFAULT_QUERY_TIMEOUT_MS : DEFAULT_SAVE_TIMEOUT_MS,
      signal: external,
    } = opts ?? {};
    const controller = new AbortController();
    if (external) {
      if (external.aborted) controller.abort(external.reason);
      else
        external.addEventListener("abort", () => controller.abort(external.reason), { once: true });
    }
    const timer =
      timeoutMs > 0
        ? setTimeout(() => controller.abort(new DOMException("timeout", "TimeoutError")), timeoutMs)
        : 0;
    let res: Response;
    try {
      res = await fetch(baseUrl + path, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        // httpOnly 会话 cookie 是唯一凭据；跨端口 Vite 源需要 include。
        credentials: "include",
        headers: idempotencyKey
          ? { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey }
          : { "Content-Type": "application/json" },
      });
    } catch (error) {
      if (external?.aborted) throw error; // 外部取消（切区间/换页）：静默，由调用方处理
      if (controller.signal.aborted && controller.signal.reason instanceof DOMException) {
        const timeout = timeoutError(path, timeoutMs);
        throw timeout;
      }
      throw networkError("无法连接用户平台 API：" + String(baseUrl));
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (res.status === 401) {
      const err = await apiErrorFromResponse(res);
      // 票 145：401 只广播会话失效。整页跳转会把正在填的表单清空，先交给壳层判断。
      if (feedback) notifySessionEnded(err.code);
      throw err;
    }
    if (!res.ok) {
      const err = await apiErrorFromResponse(res);
      throw err;
    }
    return res;
  }

  const requester: HttpRequester = async <T>(req: HttpRequest): Promise<T> => {
    const res = await send(req, true);
    if (res.status === 204) return undefined as T;
    try {
      return (await res.json()) as T;
    } catch (error) {
      // 写请求已拿到 2xx，但响应体在返回途中断开/被截断：服务端已经执行，客户端拿不到结果。
      // 不能当普通失败说「没有生效」，统一归为 response_lost 交给写路径按不确定处理。
      if (req.method === "GET" || req.options?.signal?.aborted) throw error;
      const lost = responseLostError(req.path);
      throw lost;
    }
  };
  requester.stream = (req) => send(req, false);
  return requester;
}

/** 上游渠道领域的 HTTP 实现。 */
export function createHttpUpstreams(request: HttpRequester): UpstreamsOperations {
  const base = "/api/v1/upstreams";
  const one = (id: string) => base + "/" + encodeURIComponent(id);
  const keys = (id: string) => one(id) + "/keys";
  return {
    list: async (query, options) => {
      const payload = await request<UpstreamRow[] | ListEnvelope<UpstreamRow>>({
        method: "GET",
        path: base + listQueryString(query),
        options,
      });
      return unwrapList(payload);
    },
    filterCounts: (query: UpstreamFilterCountsQuery | undefined, options) =>
      request<FilterCounts>({
        method: "GET",
        path: base + "/filter-counts" + filterCountsQueryString({ q: query?.q }),
        options,
      }),
    get: (id, opts) => request<UpstreamRow>({ method: "GET", path: one(id), options: opts }),
    create: (input) => request<UpstreamRow>({ method: "POST", path: base, body: input }),
    update: (id, input) => request<UpstreamRow>({ method: "PATCH", path: one(id), body: input }),
    remove: async (id) => {
      await request<unknown>({ method: "DELETE", path: one(id) });
    },
    batch: (input) => request({ method: "PATCH", path: base + "/batch", body: input }),
    discoverModels: (id, input) =>
      request<ProbeResultView>({ method: "POST", path: one(id) + "/discover-models", body: input }),
    importModels: (id, input) =>
      request({ method: "POST", path: one(id) + "/import-models", body: input }),
    listKeys: (id, opts) => request({ method: "GET", path: keys(id), options: opts }),
    createKey: (id, input) => request({ method: "POST", path: keys(id), body: input }),
    updateKey: (id, keyId, input) =>
      request({ method: "PATCH", path: keys(id) + "/" + encodeURIComponent(keyId), body: input }),
    replaceKey: (id, keyId, input) =>
      request({
        method: "POST",
        path: keys(id) + "/" + encodeURIComponent(keyId) + "/replace",
        body: input,
      }),
    removeKey: async (id, keyId) => {
      await request<unknown>({
        method: "DELETE",
        path: keys(id) + "/" + encodeURIComponent(keyId),
      });
    },
    batchDeleteKeys: (id, input) =>
      request<KeyBatchDeleteResult>({
        method: "POST",
        path: keys(id) + "/batch-delete",
        body: input,
      }),
    testKeys: (id, input) =>
      request<KeyTestResult>({ method: "POST", path: keys(id) + "/test", body: input }),
    probeModels: (id, input, opts) =>
      request<ModelProbeResponse>({
        method: "POST",
        path: one(id) + "/models/probe",
        body: input,
        options: opts,
      }),
    listModelTestResults: (id, opts) =>
      request<ModelTestResultsResponse>({
        method: "GET",
        path: one(id) + "/models/test-results",
        options: opts,
      }),
    getTransforms: (id) => request({ method: "GET", path: one(id) + "/transforms" }),
    saveTransforms: (id, value) =>
      request({ method: "PUT", path: one(id) + "/transforms", body: value }),
    previewTransforms: (id, value) =>
      request({ method: "POST", path: one(id) + "/transforms/preview", body: value }),
    sampleTransforms: (id, input) =>
      request({ method: "POST", path: one(id) + "/transforms/sample", body: input }),
  };
}

/** 模型域的 HTTP 实现。 */
export function createHttpModels(request: HttpRequester): ModelsOperations {
  const upstream = "/api/v1/upstream-models";
  const publicModels = "/api/v1/public-models";
  const rules = "/api/v1/availability-rules";
  const modelPath = (kind: "upstream" | "public", id: string) =>
    (kind === "upstream" ? upstream : publicModels) + "/" + encodeURIComponent(id);
  return {
    listUpstreamModels: async (query, options) => {
      const payload = await request<UpstreamModel[] | ListEnvelope<UpstreamModel>>({
        method: "GET",
        path: upstream + listQueryString(query),
        options,
      });
      return unwrapList(payload);
    },
    upstreamModelFilterCounts: (query: UpstreamModelFilterCountsQuery | undefined, options) =>
      request<FilterCounts>({
        method: "GET",
        path:
          upstream +
          "/filter-counts" +
          filterCountsQueryString({
            q: query?.q,
            filters: {
              upstream_id: query?.upstreamId,
              priced: query?.priced,
              model_type: query?.modelType,
            },
          }),
        options,
      }),
    getUpstreamModel: (id, options) =>
      request<UpstreamModel>({
        method: "GET",
        path: upstream + "/" + encodeURIComponent(id),
        options,
      }),
    updateUpstreamModel: (id, input) =>
      request<UpstreamModel>({
        method: "PATCH",
        path: upstream + "/" + encodeURIComponent(id),
        body: input,
      }),
    createUpstreamModel: (input) =>
      request<UpstreamModel>({ method: "POST", path: upstream, body: input }),
    removeUpstreamModel: async (id) => {
      await request<unknown>({ method: "DELETE", path: upstream + "/" + encodeURIComponent(id) });
    },
    bulkUpstreamModels: (input) =>
      request<ModelBatchResult>({ method: "PATCH", path: upstream + "/batch", body: input }),
    previewModelsDevDraft: (id, input) =>
      request<ModelsDevDraftOut>({
        method: "POST",
        path: upstream + "/" + encodeURIComponent(id) + "/modelsdev-draft",
        body: input,
      }),
    adoptAllModelsDev: () =>
      request<AdoptModelsDevBatchResult>({ method: "POST", path: upstream + "/adopt-modelsdev" }),
    modelsDevStatus: (options) =>
      request<ModelsDevSnapshotStatus>({
        method: "GET",
        path: upstream + "/modelsdev-status",
        options,
      }),
    searchModelsDevCandidates: (query, options) =>
      request<ModelsDevCandidatesOut>({
        method: "GET",
        path: upstream + "/modelsdev-candidates?q=" + encodeURIComponent(query),
        options,
      }),
    listModelTargets: async (query, options) => {
      const payload = await request<ModelTarget[] | ListEnvelope<ModelTarget>>({
        method: "GET",
        path: "/api/v1/model-targets" + listQueryString(query),
        options,
      });
      return unwrapList(payload);
    },

    listPublicModels: async (query, options) => {
      const payload = await request<PublicModel[] | ListEnvelope<PublicModel>>({
        method: "GET",
        path: publicModels + listQueryString(query),
        options,
      });
      return unwrapList(payload);
    },
    publicModelFilterCounts: (query: PublicModelFilterCountsQuery | undefined, options) =>
      request<FilterCounts>({
        method: "GET",
        path: publicModels + "/filter-counts" + filterCountsQueryString({ q: query?.q }),
        options,
      }),
    getPublicModel: (id, options) =>
      request<PublicModel>({
        method: "GET",
        path: publicModels + "/" + encodeURIComponent(id),
        options,
      }),
    createPublicModel: (input) =>
      request<PublicModel>({ method: "POST", path: publicModels, body: input }),
    updatePublicModel: (id, input) =>
      request<PublicModel>({
        method: "PATCH",
        path: publicModels + "/" + encodeURIComponent(id),
        body: input,
      }),
    removePublicModel: async (id) => {
      await request<unknown>({
        method: "DELETE",
        path: publicModels + "/" + encodeURIComponent(id),
      });
    },
    bulkPublicModels: (input) =>
      request<ModelBatchResult>({ method: "PATCH", path: publicModels + "/batch", body: input }),

    listRules: async (query, options) => {
      const payload = await request<AvailabilityRule[] | ListEnvelope<AvailabilityRule>>({
        method: "GET",
        path: rules + listQueryString(query),
        options,
      });
      return unwrapList(payload);
    },
    getRule: (id, options) =>
      request<AvailabilityRule>({
        method: "GET",
        path: rules + "/" + encodeURIComponent(id),
        options,
      }),
    createRule: (input) => request<AvailabilityRule>({ method: "POST", path: rules, body: input }),
    updateRule: async (id, input) => {
      await request<unknown>({
        method: "PATCH",
        path: rules + "/" + encodeURIComponent(id),
        body: input,
      });
    },
    removeRule: async (id) => {
      await request<unknown>({ method: "DELETE", path: rules + "/" + encodeURIComponent(id) });
    },
    setAvailability: (kind, id, input) =>
      request<AvailabilityPatchResult>({ method: "PATCH", path: modelPath(kind, id), body: input }),
  };
}

/** 时间窗 → query：预设只传 range；自定义成对传 from_ms/to_ms（后端成对生效）。 */
function windowQuery(window: ReportWindow): string {
  const params = new URLSearchParams();
  if (window.kind === "range") {
    params.set("range", window.value);
  } else {
    params.set("range", "7d");
    params.set("from_ms", String(window.fromMs));
    params.set("to_ms", String(window.toMs));
  }
  return params.toString();
}

/** 报表域的 HTTP 实现。 */
export function createHttpReports(request: HttpRequester): ReportsOperations {
  return {
    overview: (window, options) => {
      const query =
        window.kind === "custom"
          ? "?from_ms=" + String(window.fromMs) + "&to_ms=" + String(window.toMs)
          : "";
      return request<ReportsOverviewOut>({
        method: "GET",
        path: "/api/v1/reports/overview" + query,
        options,
      });
    },
    timeseries: (query: TimeseriesQuery, options) => {
      const params = new URLSearchParams(windowQuery(query.window));
      params.set("dimension", query.dimension);
      if (query.metric === "money") params.set("metrics", "cost_micro,charge_micro");
      else params.set("metric", query.metric);
      return request<TimeseriesReportOut>({
        method: "GET",
        path: "/api/v1/reports/timeseries?" + params.toString(),
        options,
      });
    },
    latency: (window, options) => {
      const query = window ? "?" + windowQuery(window) : "";
      return request<LatencyReportOut>({
        method: "GET",
        path: "/api/v1/reports/latency" + query,
        options,
      });
    },
    heatmap: (query: HeatmapQuery, options) =>
      request<HeatmapReportOut>({
        method: "GET",
        path: "/api/v1/reports/heatmap?range=" + query.range + "&metric=" + query.metric,
        options,
      }),
    margin: (query, options) => {
      const params = new URLSearchParams({
        from_ms: String(query.fromMs),
        to_ms: String(query.toMs),
      });
      return request<MarginReport>({
        method: "GET",
        path: "/api/v1/reports/margin?" + params.toString(),
        options,
      });
    },
    flow: (query: FlowQuery, options) => {
      const params = new URLSearchParams(windowQuery(query.window));
      params.set("metric", query.metric);
      const hidden = [...(query.collapse ?? [])].sort().join(",");
      if (hidden) params.set("collapse", hidden);
      if (query.focus?.trim()) params.set("focus", query.focus.trim());
      if (query.q?.trim()) params.set("q", query.q.trim());
      if (query.topN && query.topN > 0) params.set("top_n", String(query.topN));
      return request<FlowReportOut>({
        method: "GET",
        path: "/api/v1/reports/flow?" + params.toString(),
        options,
      });
    },
  };
}

/** 登录失败文案：JSON {message} 优先，纯文本取前 200 字。 */
async function loginFailureMessage(response: Response): Promise<string> {
  const raw = await response.text();
  try {
    const body = JSON.parse(raw) as { message?: string };
    if (body.message) return body.message;
  } catch {
    if (raw.trim()) return raw.trim().slice(0, 200);
  }
  return response.statusText || "登录失败";
}

/**
 * 控制台会话的 HTTP 实现（F05/F06）：登录/退出经 authFetch 统一超时与外部取消；
 * 401 是登录业务结果，不走通用请求层的查询/写反馈。logout 只在服务端明确 2xx
 * 后 resolve；500/超时/断网都抛出可重试错误，调用方据此保持登录状态、不宣称已撤销。
 * 当前身份随启动接口带回（票 66）。
 */
export function createHttpAuth(options: AuthHttpOptions = {}): AuthOperations {
  const base = options.baseUrl ?? API_BASE;
  const defaultTimeoutMs = options.timeoutMs ?? AUTH_REQUEST_TIMEOUT_MS;
  return {
    login: async (username, password, requestOptions = {}): Promise<LoginOutcome> => {
      const external = requestOptions.signal;
      const timeoutMs = requestOptions.timeoutMs ?? defaultTimeoutMs;
      try {
        const response = await authFetch("/api/v1/auth/login", {
          baseUrl: base,
          timeoutMs,
          signal: external,
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, password }),
        });
        if (!response.ok) return { kind: "error", message: await loginFailureMessage(response) };
        const payload = (await response.json()) as { user: AdminIdentity };
        return { kind: "ok", user: payload.user };
      } catch (error) {
        // 外部取消是控制流：原样透传，不包装成登录业务失败。
        if (external?.aborted) throw error;
        if (error instanceof ApiError) {
          if (error.code === TIMEOUT_ERROR_CODE) {
            return {
              kind: "error",
              message:
                "登录请求超时：用户平台在 " +
                Math.max(1, Math.round(timeoutMs / 1000)) +
                " 秒内没有响应，登录结果未确认；请检查网络后重试。",
            };
          }
          return {
            kind: "error",
            message: error.message + "。请检查网络后重试。",
          };
        }
        return {
          kind: "error",
          message:
            "无法连接用户平台 API：" +
            base +
            "（" +
            (error instanceof Error ? error.message : String(error)) +
            "）。请检查网络后重试。",
        };
      }
    },
    logout: async (requestOptions = {}): Promise<void> => {
      const response = await authFetch("/api/v1/auth/logout", {
        baseUrl: base,
        timeoutMs: requestOptions.timeoutMs ?? defaultTimeoutMs,
        signal: requestOptions.signal,
        method: "POST",
      });
      if (!response.ok) throw await apiErrorFromResponse(response);
    },
  };
}

/**
 * 启动接口的 HTTP 实现（票 66 丙-3 / F06）：打开界面时壳层唯一的一次首屏读取。
 *
 * 401/403 归一为 null（= 未登录，与 auth.me 同语义，不能触发通用请求层的「跳登录」
 * 副作用）；网络/超时/5xx 照常抛出（网络与超时归一为 ApiError），首屏不把
 * 「后端不可达」伪装成「没登录」，也不无限停在验证中。外部取消原样透传。
 */
export function createHttpBootstrap(options: AuthHttpOptions = {}): BootstrapOperations {
  const base = options.baseUrl ?? API_BASE;
  const defaultTimeoutMs = options.timeoutMs ?? AUTH_REQUEST_TIMEOUT_MS;
  return {
    load: async (requestOptions = {}): Promise<BootstrapPayload | null> => {
      let response: Response;
      try {
        response = await authFetch("/api/v1/bootstrap", {
          baseUrl: base,
          timeoutMs: requestOptions.timeoutMs ?? defaultTimeoutMs,
          signal: requestOptions.signal,
          method: "GET",
        });
      } catch (error) {
        if (requestOptions.signal?.aborted) throw error;
        if (error instanceof ApiError) throw error;
        throw networkError(
          "无法连接用户平台 API：" +
            base +
            "（" +
            (error instanceof Error ? error.message : String(error)) +
            "）",
        );
      }
      if (response.status === 401 || response.status === 403) return null;
      if (!response.ok) throw await apiErrorFromResponse(response);
      return (await response.json()) as BootstrapPayload;
    },
  };
}

/** OIDC（标准 OpenID Connect）的 HTTP 实现：运营配置、公开状态与个人绑定。 */
export function createHttpOidc(request: HttpRequester): OidcOperations {
  return {
    status: (options) =>
      request<OidcStatusOut>({
        method: "GET",
        path: "/api/v1/auth/oidc/status",
        options,
      }),
    getSettings: (options) =>
      request<OidcSettingsOut>({
        method: "GET",
        path: "/api/v1/settings/oidc",
        options,
      }),
    saveSettings: (body: OidcSettingsIn) =>
      request<OidcSettingsOut>({
        method: "PUT",
        path: "/api/v1/settings/oidc",
        body,
      }),
    testSettings: (body: OidcTestIn) =>
      request<OidcTestOut>({
        method: "POST",
        path: "/api/v1/settings/oidc/test",
        body,
      }),
    getBindings: (options) =>
      request<OidcBindingsOut>({
        method: "GET",
        path: "/api/v1/auth/oidc/bindings",
        options,
      }),
    startBind: () =>
      request<OidcBindStartOut>({
        method: "POST",
        path: "/api/v1/auth/oidc/bind/start",
      }),
  };
}

/** 用户/运营设置的 HTTP 实现。 */
export function createHttpSettings(request: HttpRequester): SettingsOperations {
  return {
    connection: (options) =>
      request<ConnectionInfo>({ method: "GET", path: "/api/v1/connection", options }),
    savePreferences: (next) =>
      request<UserPreferences>({ method: "PUT", path: "/api/v1/auth/preferences", body: next }),
    saveProfile: async (body) => {
      await request<unknown>({
        method: "PATCH",
        path: "/api/v1/auth/me",
        body: { name: body.name },
      });
    },
    getSettings: (options) =>
      request<SettingsResponse>({ method: "GET", path: "/api/v1/settings", options }),
    getSettingsAddresses: (options) =>
      request<SettingsAddressSnapshot>({
        method: "GET",
        path: "/api/v1/settings/addresses",
        options,
      }),
    testAddress: (key, baseUrl) =>
      request<AddressTestOut>({
        method: "POST",
        path: "/api/v1/settings/addresses/test",
        body: { key, base_url: baseUrl },
      }),
    saveSettings: (values, version) =>
      request<SettingsSavedOut>({
        method: "PUT",
        path: "/api/v1/settings",
        body: { values, ...(version !== undefined ? { version } : {}) },
      }),
    getSettingsSchema: (options) =>
      request<SettingsSchemaOut>({ method: "GET", path: "/api/v1/settings/schema", options }),
    getFxSettings: (options) =>
      request<FxSettingsPayload>({ method: "GET", path: "/api/v1/settings/fx", options }),
    saveFxSettings: (body: FxSaveBody) =>
      request<FxSettingsSavedOut>({ method: "PUT", path: "/api/v1/settings/fx", body }),
    syncFxNow: () => request<FxSyncOut>({ method: "POST", path: "/api/v1/settings/fx/sync" }),
    changePassword: (body: SelfPasswordChange) =>
      request<{ ok: boolean; revoked_sessions: number }>({
        method: "POST",
        path: "/api/v1/auth/change-password",
        body,
      }),
    mySpend: (query, options) => {
      const params = new URLSearchParams({ range: query.range, scope: query.scope });
      return request<MySpendResponse>({
        method: "GET",
        path: "/api/v1/bills/my-spend?" + params.toString(),
        options,
      });
    },
  };
}

/** 价目（ADR-020）的 HTTP 实现。 */
export function createHttpPrices(request: HttpRequester): PricesOperations {
  return {
    publicModelPrices: async (query, options) => {
      const payload = await request<PublicModelPrice[] | ListEnvelope<PublicModelPrice>>({
        method: "GET",
        path: "/api/v1/prices/public-models" + listQueryString(query),
        options,
      });
      return unwrapList(payload);
    },
    exportPrices: (options) =>
      request<PriceExportFile>({ method: "GET", path: "/api/v1/prices/export", options }),
    importPrices: (body) =>
      request<PriceImportResult>({
        method: "POST",
        path: "/api/v1/prices/import",
        body,
      }),
  };
}

/** 网关流量策略/护栏两文档（ADR-023 #3）的 HTTP 实现；旧 MCP 端点已退场（ticket 02）。 */
export function createHttpGovernance(request: HttpRequester): GovernanceOperations {
  return {
    policies: (options) =>
      request<PoliciesResponse>({ method: "GET", path: "/api/v1/policies", options }),
    guardrails: (options) =>
      request<GuardrailsResponse>({ method: "GET", path: "/api/v1/guardrails", options }),
    savePolicyBundle: (body: PolicyBundleRequest) =>
      request<PolicyBundleResponse>({
        method: "PUT",
        path: "/api/v1/policy-bundle",
        body,
      }),
    validatePolicies: (config) =>
      request<ValidateResult>({
        method: "POST",
        path: "/api/v1/policies/validate",
        body: { config },
      }),
    validateGuardrails: (config) =>
      request<ValidateResult>({
        method: "POST",
        path: "/api/v1/guardrails/validate",
        body: { config },
      }),
  };
}

/** 配置版本与下发（ticket 07 链路终点）的 HTTP 实现。 */
export function createHttpConfig(request: HttpRequester): ConfigOperations {
  return {
    revisions: async (query, options) => {
      const payload = await request<ConfigRevision[] | ListEnvelope<ConfigRevision>>({
        method: "GET",
        path: "/api/v1/config/revisions" + listQueryString(query),
        options,
      });
      return unwrapList(payload);
    },
    diff: (left, right, options) => {
      const query = new URLSearchParams({ left, right });
      return request<ConfigRevisionDiffOut>({
        method: "GET",
        path: "/api/v1/config/revisions/diff?" + query.toString(),
        options,
      });
    },
    rollback: (id) =>
      request<ConfigRevision>({
        method: "POST",
        path: "/api/v1/config/rollback/" + encodeURIComponent(id),
      }),
    apply: (reason) =>
      request<ApplyRevision>({
        method: "POST",
        path: "/api/v1/config/apply",
        body: reason ? { reason } : {},
      }),
  };
}

/** 角色与权限注册表（ADR-023 #4）的 HTTP 实现。 */
export function createHttpRoles(request: HttpRequester): RolesOperations {
  const base = "/api/v1/roles";
  return {
    list: async (query, options) => {
      const payload = await request<{ items: RoleDefinition[]; total: number }>({
        method: "GET",
        path: base + listQueryString(query),
        options,
      });
      return unwrapList(payload);
    },
    permissions: async (options) => {
      const payload = await request<{ groups: PermissionGroup[] }>({
        method: "GET",
        path: "/api/v1/permissions",
        options,
      });
      return payload.groups;
    },
    create: (body) => request<RoleDefinition>({ method: "POST", path: base, body }),
    update: (id, body) =>
      request<RoleDefinition>({ method: "PATCH", path: base + "/" + encodeURIComponent(id), body }),
    remove: (id) => request<void>({ method: "DELETE", path: base + "/" + encodeURIComponent(id) }),
  };
}

/** 连接密钥（ADR-023）的 HTTP 实现。 */
export function createHttpClientKeys(request: HttpRequester): ClientKeysOperations {
  const base = "/api/v1/api-keys";
  const one = (id: string) => base + "/" + encodeURIComponent(id);
  return {
    list: async (query, options) => {
      const payload = await request<ApiKey[] | ListEnvelope<ApiKey>>({
        method: "GET",
        path: base + listQueryString(query),
        options,
      });
      return unwrapList(payload);
    },
    filterCounts: (query: ClientKeyFilterCountsQuery | undefined, options) =>
      request<FilterCounts>({
        method: "GET",
        path:
          base +
          "/filter-counts" +
          filterCountsQueryString({ q: query?.q, filters: { user_id: query?.userId } }),
        options,
      }),
    get: (id, options) => request<ApiKey>({ method: "GET", path: one(id), options }),
    issue: (userId, body) =>
      request<IssuedApiKey>({
        method: "POST",
        path: "/api/v1/users/" + encodeURIComponent(userId) + "/api-keys",
        body,
      }),
    setStatus: (id, body) => request<ApiKey>({ method: "PATCH", path: one(id) + "/status", body }),
    rename: (id, body) => request<ApiKey>({ method: "PATCH", path: one(id), body }),
    rotate: (id, idempotencyKey) =>
      request<ApiKeyRotatedOut>({
        method: "POST",
        path: one(id) + "/rotate",
        body: {},
        idempotencyKey,
      }),
    remove: (id) => request<void>({ method: "DELETE", path: one(id) }),
    reveal: (id) =>
      request<ApiKeyRevealedOut>({ method: "POST", path: one(id) + "/reveal", body: {} }),
  };
}

/** 用户表（ADR-019）的 HTTP 实现；流水首页大小沿用页面既有口径 100。 */
export function createHttpUsers(request: HttpRequester): UsersOperations {
  const one = (id: string) => "/api/v1/users/" + encodeURIComponent(id);
  return {
    list: async (query, options) => {
      const payload = await request<UserTreeNode[] | ListEnvelope<UserTreeNode>>({
        method: "GET",
        path: "/api/v1/users" + listQueryString(query),
        options,
      });
      return unwrapList(payload);
    },
    filterCounts: (query: UserFilterCountsQuery | undefined, options) =>
      request<FilterCounts>({
        method: "GET",
        path:
          "/api/v1/users/filter-counts" +
          filterCountsQueryString({
            q: query?.q,
            filters: {
              parent_user_id: query?.parentUserId,
              role: query?.role,
              status: query?.status,
            },
          }),
        options,
      }),
    tree: (options) =>
      request<UserTreeResponse>({ method: "GET", path: "/api/v1/users/tree", options }),
    get: (id, options) => request<UserTreeNode>({ method: "GET", path: one(id), options }),
    create: (body, idempotencyKey) =>
      request<CreatedUser>({ method: "POST", path: "/api/v1/users", body, idempotencyKey }),
    update: (id, body) => request<UserTreeNode>({ method: "PATCH", path: one(id), body }),
    remove: (id) => request<DeleteUserResult>({ method: "DELETE", path: one(id) }),
    // 票 154：批量启停/充值一支（users:update），批量删除另一支（users:delete）——
    // 两个端点分开是因为权限不同，权限列在契约总表里要各写各的。
    batch: (body, idempotencyKey) =>
      request<UserBatchResult>({
        method: "PATCH",
        path: "/api/v1/users/batch",
        body,
        idempotencyKey,
      }),
    batchDelete: (ids) =>
      request<UserBatchResult>({
        method: "POST",
        path: "/api/v1/users/batch-delete",
        body: { ids },
      }),
    setPassword: (id, body) =>
      request<PasswordSetResult>({ method: "PUT", path: one(id) + "/password", body }),
    topup: (id, body, idempotencyKey) =>
      request<BalanceResult>({
        method: "POST",
        path: one(id) + "/balance",
        body,
        idempotencyKey,
      }),
    adjust: (id, body, idempotencyKey) =>
      request<BalanceResult>({
        method: "POST",
        path: one(id) + "/balance/adjust",
        body,
        idempotencyKey,
      }),
    ledger: async (id, query, options) => {
      // 票 54：流水只有一份账本 GET /api/v1/ledger，按 user_id 过滤（旧的
      // /users/{id}/ledger 在票 50 已并进合并后的账本接口）。
      const payload = await request<LedgerEntryOut[] | ListEnvelope<LedgerEntryOut>>({
        method: "GET",
        path:
          "/api/v1/ledger" +
          listQueryString({ ...query, filters: { ...query?.filters, user_id: id } }),
        options,
      });
      return unwrapList(payload);
    },
  };
}

/** 使用日志域的 HTTP 实现。 */
export function createHttpLogs(request: HttpRequester): LogsOperations {
  const base = "/api/v1/logs";
  const one = (eventId: string) => base + "/" + encodeURIComponent(eventId);
  return {
    list: async (query: LogListQuery, options) => {
      const params = new URLSearchParams({
        query: query.query,
        page_size: String(query.pageSize),
        offset: String(query.offset),
        sort: query.sort,
        order: query.order,
      });
      if (query.fromMs !== undefined) params.set("from_ms", String(query.fromMs));
      if (query.toMs !== undefined) params.set("to_ms", String(query.toMs));
      if (query.hasError !== undefined) params.set("has_error", String(query.hasError));
      const payload = await request<LogListEnvelope>({
        method: "GET",
        path: base + "?" + params.toString(),
        options,
      });
      // 计数随列表返回（票 147）：unwrapList 只保留列表四字段，这里把状态计数带上。
      return { ...unwrapList(payload), filter_counts: payload.filter_counts };
    },
    authFailures: async (query: AuthFailureListQuery, options) => {
      const params = new URLSearchParams({
        page_size: String(query.pageSize),
        offset: String(query.offset),
      });
      if (query.fromMs !== undefined) params.set("from_ms", String(query.fromMs));
      if (query.toMs !== undefined) params.set("to_ms", String(query.toMs));
      return request<ListEnvelope<AuthFailureOut>>({
        method: "GET",
        path: "/api/v1/auth-failures?" + params.toString(),
        options,
      });
    },
    detail: (eventId, options) =>
      request<LogItemOut>({ method: "GET", path: one(eventId), options }),
    payload: (eventId, options) =>
      request<LogPayloadOut>({ method: "GET", path: one(eventId) + "/payload", options }),
    attempts: (eventId, options) =>
      request<LogAttemptsOut>({ method: "GET", path: one(eventId) + "/attempts", options }),
    querySyntax: (options) =>
      request<LogQuerySyntaxOut>({ method: "GET", path: base + "/query-syntax", options }),
  };
}

/** 审计域的 HTTP 实现。 */
export function createHttpAudits(request: HttpRequester): AuditsOperations {
  return {
    list: async (query, options) => {
      const params = new URLSearchParams({
        page_size: String(query.pageSize),
        offset: String(query.offset),
      });
      if (query.actor) params.set("actor", query.actor);
      if (query.action) params.set("action", query.action);
      if (query.category) params.set("category", query.category);
      const payload = await request<AuditLogList>({
        method: "GET",
        path: "/api/v1/audit-logs?" + params.toString(),
        options,
      });
      return unwrapList(payload);
    },
    filterCounts: (query, options) =>
      request<FilterCounts>({
        method: "GET",
        path:
          "/api/v1/audit-logs/filter-counts" +
          filterCountsQueryString({ filters: { actor: query?.actor, action: query?.action } }),
        options,
      }),
  };
}

/** 把 fetch 响应体解成文本分片：SSE 解析器只管文本，不关心字节边界。 */
async function* responseTextChunks(response: Response): AsyncGenerator<string> {
  if (!response.body) {
    throw new ApiError(0, "stream_unsupported", "当前浏览器不支持流式读取响应", "");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) yield decoder.decode(value, { stream: true });
    }
    const tail = decoder.decode();
    if (tail) yield tail;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

/** Playground 操作的 HTTP 实现：页面级读取 + chat SSE 文本流（解析在 lib/chat）。 */
export function createHttpPlayground(request: HttpRequester): PlaygroundOperations {
  return {
    myModels: async (query, options) => {
      const payload = await request<MyModelOut[] | ListEnvelope<MyModelOut>>({
        method: "GET",
        path: "/api/v1/my/models" + listQueryString(query),
        options,
      });
      return unwrapList(payload);
    },
    streamChat: async (chatRequest: PlaygroundChatRequest, options?: OperationOptions) => {
      if (!request.stream) {
        throw new ApiError(0, "stream_unsupported", "当前传输层不支持流式响应", "");
      }
      const response = await request.stream({
        method: "POST",
        path: "/api/v1/playground/stream",
        body: chatRequest,
        // 流式请求不设总超时（模型可能思考很久）：首字节/空闲超时由调用方在
        // lib/chat/send-turn 里用 signal 控制（票 173），这里只管取消。
        options: { signal: options?.signal, timeoutMs: options?.timeoutMs ?? 0 },
      });
      return responseTextChunks(response);
    },
  };
}

/** 系统状态域的 HTTP 实现。 */
export function createHttpSystem(request: HttpRequester): SystemOperations {
  return {
    status: (options) =>
      request<SystemStatus>({ method: "GET", path: "/api/v1/system-status", options }),
    runtime: (options) =>
      request<GatewayRuntimeDetail>({ method: "GET", path: "/api/v1/gateway/runtime", options }),
    pullUsage: (options) =>
      request<UsagePullResult>({ method: "POST", path: "/api/v1/usage/pull", options }),
  };
}

/** 首装清单状态的 HTTP 实现（票 64 乙-1）：登录即可读的一次事实，不本地缓存。 */
export function createHttpOnboarding(request: HttpRequester): OnboardingOperations {
  return {
    status: (options) =>
      request<OnboardingStatus>({ method: "GET", path: "/api/v1/onboarding", options }),
  };
}

/** 通知中心的 HTTP 实现：只读后端即时派生的通知，没有本地状态。 */
export function createHttpNotifications(request: HttpRequester): NotificationsOperations {
  return {
    list: (query: NotificationListQuery = {}, options) =>
      request<NotificationList>({
        method: "GET",
        path:
          "/api/v1/notifications?page_size=" +
          (query.pageSize ?? DEFAULT_PAGE_SIZE) +
          "&offset=" +
          (query.offset ?? 0),
        options,
      }),
    count: (options) =>
      request<NotificationCount>({
        method: "GET",
        path: "/api/v1/notifications/count",
        options,
      }),
  };
}

/** Managed MCP admin surface (tickets 03/04): independent /mcp/admin operations. */
export function createHttpMcp(request: HttpRequester): McpOperations {
  const base = "/api/v1/mcp/admin";
  const one = (id: string) => base + "/services/" + encodeURIComponent(id);
  return {
    sourceCatalog: (options) =>
      request<McpSourceCatalog>({ method: "GET", path: base + "/sources", options }),
    listDrafts: (options) =>
      request<McpServiceDraftList>({ method: "GET", path: base + "/services", options }),
    getDraft: (id, options) => request<McpServiceDraft>({ method: "GET", path: one(id), options }),
    createDraft: (body: McpDraftCreateBody) =>
      request<McpServiceDraft>({ method: "POST", path: base + "/services", body }),
    updateDraft: (id, body: McpDraftUpdateBody) =>
      request<McpServiceDraft>({ method: "PATCH", path: one(id), body }),
    applySecretBindings: (id, body: McpSecretBindingsWriteBody) =>
      request<McpServiceDraft>({
        method: "PUT",
        path: one(id) + "/secret-bindings",
        body,
      }),
    enableService: (id, body: McpLifecycleActionBody) =>
      request<McpServiceDraft>({ method: "POST", path: one(id) + "/enable", body }),
    disableService: (id, body: McpLifecycleActionBody) =>
      request<McpServiceDraft>({ method: "POST", path: one(id) + "/disable", body }),
    cleanupService: (id, body: McpLifecycleActionBody) =>
      request<McpServiceDraft>({ method: "POST", path: one(id) + "/cleanup", body }),
    deleteService: (id, body: McpLifecycleActionBody) =>
      request<McpServiceDeleteResult>({ method: "DELETE", path: one(id), body }),
    audienceOptions: (options) =>
      request<McpAudienceOptions>({ method: "GET", path: base + "/audience-options", options }),
    updateAudience: (id, body: McpAudienceUpdateBody) =>
      request<McpServiceDraft>({ method: "PUT", path: one(id) + "/audience", body }),
  };
}

/** Admin-configured HTTP / stdio MCP upstream registry. */
export function createHttpMcpUpstreams(request: HttpRequester): McpUpstreamOperations {
  const base = "/api/v1/mcp/upstreams";
  const one = (id: string) => base + "/" + encodeURIComponent(id);
  return {
    list: async (options) =>
      normalizeUpstreamList(await request<unknown>({ method: "GET", path: base, options })),
    options: async (options) =>
      normalizeUpstreamOptions(
        await request<unknown>({ method: "GET", path: base + "/options", options }),
      ),
    get: async (id, options) =>
      normalizeUpstream(await request<unknown>({ method: "GET", path: one(id), options })),
    create: async (input: McpUpstreamCreateInput) =>
      normalizeUpstream(await request<unknown>({ method: "POST", path: base, body: input })),
    update: async (id, input: McpUpstreamUpdateInput) =>
      normalizeUpstream(await request<unknown>({ method: "PATCH", path: one(id), body: input })),
    test: async (id) =>
      normalizeUpstreamTestResult(
        await request<unknown>({ method: "POST", path: one(id) + "/test" }),
      ),
    remove: async (id, version) => {
      await request<unknown>({
        method: "DELETE",
        path: one(id) + "?version=" + encodeURIComponent(String(version)),
      });
    },
  };
}

/** 组合出真实 HTTP 后端上的 ControlPlane；测试可注入捕获版 request。 */
export function createHttpControlPlane(deps: { request?: HttpRequester } = {}): ControlPlane {
  const request = deps.request ?? createHttpRequester();
  return {
    upstreams: createHttpUpstreams(request),
    models: createHttpModels(request),
    reports: createHttpReports(request),
    logs: createHttpLogs(request),
    users: createHttpUsers(request),
    clientKeys: createHttpClientKeys(request),
    roles: createHttpRoles(request),
    auth: createHttpAuth(),
    bootstrap: createHttpBootstrap(),
    settings: createHttpSettings(request),
    config: createHttpConfig(request),
    governance: createHttpGovernance(request),
    mcp: createHttpMcp(request),
    mcpUpstreams: createHttpMcpUpstreams(request),
    prices: createHttpPrices(request),
    audits: createHttpAudits(request),
    playground: createHttpPlayground(request),
    system: createHttpSystem(request),
    notifications: createHttpNotifications(request),
    onboarding: createHttpOnboarding(request),
    oidc: createHttpOidc(request),
  };
}
