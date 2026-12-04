/**
 * 内存适配器（离线演示）：持 fixtures + 少量命令状态，实现与 HTTP 适配器相同的
 * ControlPlane 接口。VITE_MOCK=1 时由组合根装配；不再是「按 URL 重写一个后端」。
 *
 * 约定：
 *  - 读操作返回 fixtures 的克隆，页面改行不会污染下次请求；
 *  - 写操作只做演示级的最小状态变更（数组增删改），不模拟后端全部业务规则；
 *  - 错误也用统一 ApiError 抛出，页面只认一种错误形状。
 */

import { asModelTypeSource, asRoutingMode } from "@/components/models/model-vocab";
import type {
  AdoptModelsDevResult,
  ModelBatchResultOut,
  TargetDraft,
  TransformRuleOut,
  UpstreamTransformsOut,
} from "@/generated/contract";
import type {
  AvailabilityRule,
  ModelParameters,
  ModelTarget,
  PublicModel,
  TransformRule,
  Upstream,
  UpstreamKey,
  UpstreamModel,
  UpstreamTransforms,
} from "@/types";

import { ApiError } from "./errors";
import { createMemoryAudits } from "./memory-audits";
import { createMemoryPlayground } from "./memory-playground";
import { createMemoryNotifications } from "./memory-notifications";
import { createMemoryOnboarding } from "./memory-onboarding";
import { createMemorySystem } from "./memory-system";
import * as fixtures from "./memory/fixtures";
import { createMemoryAuth } from "./memory-auth";
import { createMemoryBootstrap } from "./memory-bootstrap";
import { createMemoryClientKeys } from "./memory-keys";
import { createMemoryConfig } from "./memory-config";
import { createMemoryGovernance } from "./memory-governance";
import { createMemoryPrices } from "./memory-prices";
import { createMemoryLogs } from "./memory-logs";
import { createMemoryRoles } from "./memory-roles";
import { createMemorySettings } from "./memory-settings";
import { createMemoryUsers } from "./memory-users";
import { createMemoryReports } from "./memory-reports";
import type { ControlPlane } from "./operations";
import type { ModelsOperations } from "./operations/models";
import { paginateRows } from "./types";
import type {
  KeyBatchDeleteResult,
  KeyTestResult,
  ModelProbeResponse,
  ModelTestResultsResponse,
  ProbeResultView,
  UpstreamRow,
  UpstreamsOperations,
} from "./operations/upstreams";

export function clone<T>(value: T): T {
  return structuredClone(value);
}

function notFound(message: string): ApiError {
  return new ApiError(404, "not_found", message);
}

/**
 * 批量删除的 409 文案（W10 乙-8）：批量删除是整批成败，有一条删不掉就一条都不删，
 * 文案点名是哪些行、为什么，操作者据此去掉那几行再提交。
 */
function batchDeleteConflict(
  missing: readonly string[],
  failed: ReadonlyArray<{ id: string; message: string }>,
  details: Record<string, unknown>,
): ApiError {
  const parts: string[] = [];
  if (missing.length > 0) parts.push("已不存在 " + missing.length + " 个：" + missing.join("、"));
  if (failed.length > 0) {
    parts.push(
      "删不掉 " +
        failed.length +
        " 个：" +
        failed.map((item) => item.id + "（" + item.message + "）").join("；"),
    );
  }
  return new ApiError(
    409,
    "CONFLICT",
    "整批没有删除（要么都删、要么都不删）：" + parts.join("；"),
    "",
    details,
  );
}

function upstreamSeq(): number {
  return fixtures.upstreams.length + 1;
}

function modelSeq(): number {
  return fixtures.upstreamModels.length + 1;
}

/** 上游列表/详情派生列：model_count 由登记模型数计算（真实后端同样读侧派生）。 */
function upstreamView(row: Upstream): UpstreamRow {
  return {
    ...clone(row),
    model_count: fixtures.upstreamModels.filter((model) => model.upstream_id === row.id).length,
  };
}

// —— 源密钥命令状态（fixtures 只带连接；密钥是演示时新增的少量可变数据） ——
let upstreamKeySeq = 0;
const upstreamKeys = new Map<string, UpstreamKey[]>();

function keyStore(upstreamId: string): UpstreamKey[] {
  let rows = upstreamKeys.get(upstreamId);
  if (!rows) {
    rows = [];
    upstreamKeys.set(upstreamId, rows);
  }
  return rows;
}

function maskKey(plaintext: string): { masked: string; suffix: string } {
  const trimmed = plaintext.trim();
  const suffix = trimmed.length > 4 ? trimmed.slice(-4) : trimmed;
  return { masked: "…" + suffix, suffix };
}

function requireUpstream(id: string): Upstream {
  const row = fixtures.upstreams.find((item) => item.id === id);
  if (!row) throw notFound("上游不存在：" + id);
  return row;
}

const DISCOVERED_MODELS = ["glm-5.3", "glm-5.3-flash", "glm-4.6", "qwen-max", "deepseek/v5-chat"];

/** 改写规则预览的示例请求体（与旧 mock 的演示值一致）。 */
const PREVIEW_BODY = JSON.stringify({
  model: "glm-5.3",
  temperature: 0.9,
  messages: [{ role: "user", content: "hi" }],
});

// —— 改写规则命令状态：演示时保存后能回读到刚保存的规则 ——
const transformsByUpstream = new Map<string, UpstreamTransforms>();

function transformValue(id: string): UpstreamTransforms {
  return clone(transformsByUpstream.get(id) ?? fixtures.sampleTransforms);
}

/**
 * 编辑态规则（可选字段）补成落库形状：GET /transforms 的每条规则每个字段都在（缺省为 null），
 * 与真实后端一致——response_model 的 TransformRuleOut 字段都有默认 None（upstreams.py:171-181），
 * 存进去时没写的键在响应里会被补成 null。
 */
function toWireTransforms(document: UpstreamTransforms): UpstreamTransformsOut {
  const rules = (rows: TransformRule[]): TransformRuleOut[] =>
    rows.map((rule) => ({
      op: rule.op,
      name: rule.name ?? null,
      path: rule.path ?? null,
      value: rule.value ?? null,
      regex: rule.regex ?? null,
      replacement: rule.replacement ?? null,
      source_name: rule.source_name ?? null,
      target_name: rule.target_name ?? null,
      source_path: rule.source_path ?? null,
      target_path: rule.target_path ?? null,
      conditions: rule.conditions.map((condition) => ({ ...condition })),
    }));
  return {
    request_headers: rules(document.request_headers),
    request_body: rules(document.request_body),
    response_headers: rules(document.response_headers),
    response_body: rules(document.response_body),
  };
}

/** 上游渠道领域的内存实现。 */
export function createMemoryUpstreams(): UpstreamsOperations {
  return {
    list: async (query) => {
      const page = paginateRows(
        fixtures.upstreams.map(upstreamView),
        query,
        (row) => row.name + " " + row.alias + " " + row.base_url,
      );
      return { ...page, items: clone(page.items) };
    },

    get: async (id) => upstreamView(requireUpstream(id)),

    create: async (input) => {
      const baseUrl = input.base_url.trim();
      if (baseUrl === "")
        throw new ApiError(422, "validation_error", "连接地址不能为空", "", { base_url: "必填" });
      const now = Date.now();
      const created: Upstream = {
        id: "up_" + String(upstreamSeq()).padStart(2, "0"),
        name: input.name?.trim() || fixtures.upstreamNameFromBaseUrl(baseUrl, fixtures.upstreams),
        alias: input.alias?.trim() ?? "",
        base_url: baseUrl,
        api_style: input.api_style === "auto" ? "openai_chat" : input.api_style,
        api_style_source: input.api_style === "auto" ? "auto" : "manual",
        transforms: null,
        max_buffer_bytes: input.max_buffer_bytes ?? 2097152,
        has_api_key: input.api_key.trim() !== "",
        enabled: true,
        key_count: 0,
        model_count: 0,
        last_probe: null,
        created_at_ms: now,
        version: 1,
        updated_at_ms: now,
      };
      fixtures.upstreams.push(created);
      if (input.api_key.trim() !== "") {
        const masked = maskKey(input.api_key);
        keyStore(created.id).push({
          id: "uk_" + String((upstreamKeySeq += 1)).padStart(2, "0"),
          label: "",
          masked: masked.masked,
          key_suffix: masked.suffix,
          created_at_ms: Date.now(),
          last_test: null,
          last_test_at_ms: 0,
        });
      }
      created.key_count = keyStore(created.id).length;
      return upstreamView(created);
    },

    update: async (id, input) => {
      const row = requireUpstream(id);
      if (input.base_url != null) row.base_url = input.base_url;
      if (input.api_style != null) row.api_style = input.api_style;
      if (typeof input.enabled === "boolean") row.enabled = input.enabled;
      // 留空保持原名（与后端契约一致，ADR-023 #6）
      if (input.name != null && input.name.trim() !== "") row.name = input.name.trim();
      if (input.alias != null) row.alias = input.alias.trim();
      // 响应里的 transforms 就是对象（契约 Record<string, unknown>|null），不再是 JSON 文本
      if (input.transforms != null) row.transforms = input.transforms;
      if (input.max_buffer_bytes != null) row.max_buffer_bytes = input.max_buffer_bytes;
      return upstreamView(row);
    },

    remove: async (id) => {
      const index = fixtures.upstreams.findIndex((row) => row.id === id);
      if (index < 0) throw notFound("上游不存在：" + id);
      fixtures.upstreams.splice(index, 1);
      upstreamKeys.delete(id);
    },

    batch: async (input) => {
      const changed: string[] = [];
      const missing: string[] = [];
      for (const id of input.ids) {
        const row = fixtures.upstreams.find((item) => item.id === id);
        if (!row) {
          missing.push(id);
          continue;
        }
        if (input.action === "delete")
          fixtures.upstreams.splice(fixtures.upstreams.indexOf(row), 1);
        else row.enabled = input.action === "enable";
        changed.push(id);
      }
      return {
        changed,
        missing,
        failed: [],
        action: input.action,
      };
    },

    discoverModels: async (id, input): Promise<ProbeResultView> => {
      requireUpstream(id);
      void input;
      return {
        id,
        upstream_id: id,
        kind: "discover",
        status: "ok",
        http_status: 200,
        latency_ms: 186,
        message: "发现 5 个模型",
        model_count: DISCOVERED_MODELS.length,
        models: [...DISCOVERED_MODELS],
        tested_at_ms: Date.now(),
        protocol: "openai_chat",
        protocol_source: "auto",
        probe_steps: [],
      };
    },

    importModels: async (id, input) => {
      requireUpstream(id);
      const existing = new Set(
        fixtures.upstreamModels
          .filter((model) => model.upstream_id === id)
          .map((model) => model.name),
      );
      const upstreamName = fixtures.upstreams.find((item) => item.id === id)?.name ?? "";
      const created: string[] = [];
      const skipped: string[] = [];
      for (const name of input.names) {
        if (existing.has(name)) {
          skipped.push(name);
          continue;
        }
        const now = Date.now();
        const row: UpstreamModel = {
          id: "um_" + String(modelSeq()).padStart(2, "0"),
          upstream_id: id,
          upstream_name: upstreamName,
          name,
          model_type: input.model_type ?? "chat",
          model_type_source: "default",
          parameters: {},
          params_source: "manual",
          enabled: true,
          cooldown_until_ms: 0,
          availability: { state: "normal", cooldown_until_ms: 0, window_skip_until_ms: 0 },
          target_count: 0,
          created_at_ms: now,
          cost_input_per_1m: null,
          cost_output_per_1m: null,
          cache_read_per_1m: null,
          cache_write_per_1m: null,
          markup: "",
          version: 1,
          updated_at_ms: now,
          window_skip: null,
          reprice: null,
        };
        fixtures.upstreamModels.push(row);
        existing.add(name);
        created.push(name);
      }
      return { upstream_id: id, created, skipped, errors: [] };
    },

    listKeys: async (id) => {
      requireUpstream(id);
      return { items: clone(keyStore(id)), limit: 20 };
    },

    createKey: async (id, input) => {
      requireUpstream(id);
      const rows = keyStore(id);
      if (rows.length >= 20) throw new ApiError(409, "KEY_LIMIT", "单个上游最多 20 把密钥");
      const masked = maskKey(input.api_key);
      if (rows.some((row) => row.key_suffix === masked.suffix && row.masked === masked.masked)) {
        throw new ApiError(409, "DUPLICATE_KEY", "该密钥已存在");
      }
      const created: UpstreamKey = {
        id: "uk_" + String((upstreamKeySeq += 1)).padStart(2, "0"),
        label: input.label?.trim() ?? "",
        masked: masked.masked,
        key_suffix: masked.suffix,
        created_at_ms: Date.now(),
        last_test: null,
        last_test_at_ms: 0,
      };
      rows.push(created);
      return clone(created);
    },

    updateKey: async (id, keyId, input) => {
      requireUpstream(id);
      const row = keyStore(id).find((item) => item.id === keyId);
      if (!row) throw notFound("密钥不存在：" + keyId);
      if (input.label != null) row.label = input.label.trim();
      return clone(row);
    },

    replaceKey: async (id, keyId, input) => {
      requireUpstream(id);
      const rows = keyStore(id);
      const index = rows.findIndex((item) => item.id === keyId);
      if (index < 0) throw notFound("密钥不存在：" + keyId);
      const current = rows[index];
      if (!current) throw notFound("密钥不存在：" + keyId);
      const masked = maskKey(input.api_key);
      if (
        rows.some(
          (row, rowIndex) =>
            rowIndex !== index && row.key_suffix === masked.suffix && row.masked === masked.masked,
        )
      ) {
        throw new ApiError(409, "DUPLICATE_KEY", "该密钥已存在");
      }
      const replacement: UpstreamKey = {
        id: "uk_" + String((upstreamKeySeq += 1)).padStart(2, "0"),
        label: input.label?.trim() || current.label,
        masked: masked.masked,
        key_suffix: masked.suffix,
        created_at_ms: Date.now(),
        last_test: null,
        last_test_at_ms: 0,
      };
      rows[index] = replacement;
      return clone(replacement);
    },

    removeKey: async (id, keyId) => {
      requireUpstream(id);
      const rows = keyStore(id);
      const index = rows.findIndex((item) => item.id === keyId);
      if (index < 0) throw notFound("密钥不存在：" + keyId);
      rows.splice(index, 1);
    },

    batchDeleteKeys: async (id, input): Promise<KeyBatchDeleteResult> => {
      requireUpstream(id);
      const rows = keyStore(id);
      // W10 乙-8：先查后写。有不存在的、或会把密钥删光的，整批 409，一把都不删。
      const ids = [...new Set(input.ids)];
      const items: KeyBatchDeleteResult["items"] = ids.map((keyId) => ({
        key_id: keyId,
        ok: rows.some((item) => item.id === keyId),
      }));
      const missing = items.filter((item) => !item.ok).map((item) => item.key_id);
      if (missing.length > 0) {
        throw batchDeleteConflict(missing, [], { items });
      }
      if (ids.length >= rows.length) {
        throw new ApiError(
          409,
          "CONFLICT",
          "至少保留一把密钥：整批没有删除（要么都删、要么都不删）。",
          "",
          { items },
        );
      }
      for (const item of items) {
        const index = rows.findIndex((row) => row.id === item.key_id);
        if (index >= 0) rows.splice(index, 1);
      }
      return { upstream_id: id, deleted: items.length, items };
    },

    testKeys: async (id, input): Promise<KeyTestResult> => {
      const upstream = requireUpstream(id);
      if (input?.key_id != null && input?.keys != null) {
        throw new ApiError(422, "VALIDATION_ERROR", "key_id 与 keys 不能同时提供");
      }
      // 与真实后端同一 scope 口径（W8 票04）：不传=全部；key_id=单把；
      // keys=选中集合（按请求顺序、重复折叠、未知 id 整批 422，不产生部分结果）。
      const rows = keyStore(id);
      let targets = rows.map((row, index) => ({ row, index }));
      if (input?.key_id != null) {
        targets = targets.filter((item) => item.row.id === input.key_id);
        if (targets.length === 0) {
          throw new ApiError(422, "VALIDATION_ERROR", "密钥不存在：" + input.key_id);
        }
      } else if (input?.keys != null) {
        const byId = new Map(targets.map((item) => [item.row.id, item] as const));
        const seen = new Set<string>();
        const scoped: typeof targets = [];
        for (const keyId of input.keys) {
          if (seen.has(keyId)) continue;
          const target = byId.get(keyId);
          if (!target) throw new ApiError(422, "VALIDATION_ERROR", "密钥不存在：" + keyId);
          seen.add(keyId);
          scoped.push(target);
        }
        targets = scoped;
      }
      const items = targets.map(({ row, index }) => {
        const ok = index % 4 !== 3;
        const item = {
          key_id: row.id,
          ok,
          status_code: ok ? 200 : 401,
          latency_ms: ok ? 240 + index * 18 : 120,
          error: ok ? "" : "上游返回 HTTP 401：invalid api key",
        };
        row.last_test = item;
        row.last_test_at_ms = Date.now();
        return item;
      });
      return { upstream_id: id, api_style: upstream.api_style, items: clone(items) };
    },

    listModelTestResults: async (id): Promise<ModelTestResultsResponse> => {
      requireUpstream(id);
      return { upstream_id: id, items: [] };
    },

    probeModels: async (id, input): Promise<ModelProbeResponse> => {
      requireUpstream(id);
      const modelIds = input.model_ids ?? [];
      const ids = modelIds.length > 0 ? modelIds : input.model_id ? [input.model_id] : [];
      const items = ids
        .map((modelId) => fixtures.upstreamModels.find((model) => model.id === modelId))
        .filter((model): model is UpstreamModel => Boolean(model))
        .map((model, index) => {
          const failed = model.model_type === "embedding" || index % 3 === 2;
          return {
            model_id: model.id,
            model: model.name,
            // 演示数据不维护公开模型映射，直接回上游模型名（契约只要求可读标识）。
            public_model: model.name,
            ok: !failed,
            status: failed ? 400 : 200,
            latency_ms: failed ? 240 : 320 + index * 15,
            error_type: failed ? "http" : "",
            message: failed ? "上游返回 HTTP 400：model not supported" : "",
            usage: {},
          };
        });
      return { upstream_id: id, key_id: "", pulled_events: 0, items };
    },

    getTransforms: async (id) => {
      requireUpstream(id);
      return { upstream_id: id, transforms: toWireTransforms(transformValue(id)) };
    },

    saveTransforms: async (id, value) => {
      requireUpstream(id);
      transformsByUpstream.set(id, clone(value));
      // 契约回规范化后的两份文本（stored 满分号格式，parsed 回读后紧凑 JSON）。
      return { upstream_id: id, stored: JSON.stringify(value), parsed: JSON.stringify(value) };
    },

    previewTransforms: async (id, value) => {
      requireUpstream(id);
      void value;
      return {
        upstream_id: id,
        before: JSON.parse(PREVIEW_BODY) as unknown,
        after: {
          request: { set: { "x-trace": '"slipstream"' } },
          conditional: [{ predicate: "json(request.body).model == 'glm-5.3'", set: {} }],
        },
        skipped: [],
        notes: [],
      };
    },

    // 演示数据无法真正执行规则；给一个可预期的字段 diff（与预览的 x-trace 假数据同源），
    // 保证离线演示里样例测试的交互与真实后端一致。
    sampleTransforms: async (id, input) => {
      requireUpstream(id);
      const before = {
        request: {
          headers: input.request?.headers ?? {},
          body: input.request?.body,
        },
        response: {
          headers: input.response?.headers ?? {},
          body: input.response?.body,
        },
      };
      const after = clone(before);
      const previous = after.request.headers["x-trace"];
      after.request.headers["x-trace"] = "slipstream";
      return {
        upstream_id: id,
        before,
        after,
        diff: [
          {
            segment: "request_headers" as const,
            kind: "header" as const,
            path: "x-trace",
            op: "update" as const,
            before: previous ?? null,
            after: "slipstream",
          },
        ],
      };
    },
  };
}

// —— 模型域命令状态 ——
let upstreamModelSeq = fixtures.upstreamModels.length;
let publicModelSeq = fixtures.publicModels.length;
let modelTargetSeq = fixtures.modelTargets.length;
let ruleSeq = 90;

/** models.dev 演示快照：只覆盖几个常见模型；未命中的模型名不做模糊猜测。 */
const MODELS_DEV: Record<
  string,
  {
    provider: string;
    model: string;
    parameters: ModelParameters;
    cost_input_per_1m: string;
    cost_output_per_1m: string;
  }
> = {
  "glm-5.3": {
    provider: "zai",
    model: "glm-5.3",
    parameters: {
      max_input_tokens: 200_000,
      max_output_tokens: 128_000,
      reasoning_level: "high",
      reasoning_levels: ["default", "none", "low", "medium", "high", "xhigh"],
      default_reasoning_level: "medium",
      input_types: ["text", "image"],
      output_types: ["text"],
      tool_call: true,
      reasoning: true,
      attachment: false,
      structured_output: true,
    },
    cost_input_per_1m: "0.700000",
    cost_output_per_1m: "2.800000",
  },
  "glm-5.3-flash": {
    provider: "zai",
    model: "glm-5.3-flash",
    parameters: {
      max_input_tokens: 1_000_000,
      max_output_tokens: 131_072,
      reasoning_level: "",
      reasoning_levels: [],
      default_reasoning_level: "",
      input_types: ["text"],
      output_types: ["text"],
      tool_call: true,
      reasoning: false,
      attachment: false,
      structured_output: false,
    },
    cost_input_per_1m: "0.150000",
    cost_output_per_1m: "0.600000",
  },
  "deepseek/v5-chat": {
    provider: "deepseek",
    model: "deepseek-v5-chat",
    parameters: {
      max_input_tokens: 128_000,
      max_output_tokens: 64_000,
      reasoning_level: "medium",
      reasoning_levels: ["default", "low", "medium", "high"],
      default_reasoning_level: "medium",
      input_types: ["text"],
      output_types: ["text"],
      tool_call: true,
      reasoning: true,
      attachment: false,
      structured_output: false,
    },
    cost_input_per_1m: "0.270000",
    cost_output_per_1m: "1.100000",
  },
};

function requireUpstreamModel(id: string): UpstreamModel {
  const row = fixtures.upstreamModels.find((item) => item.id === id);
  if (!row) throw notFound("上游模型不存在：" + id);
  return row;
}

function requirePublicModel(id: string): PublicModel {
  const row = fixtures.publicModels.find((item) => item.id === id);
  if (!row) throw notFound("公开模型不存在：" + id);
  return row;
}

function nextUpstreamModelId(): string {
  upstreamModelSeq += 1;
  return "um_" + String(upstreamModelSeq).padStart(2, "0");
}

function nextPublicModelId(): string {
  publicModelSeq += 1;
  return "pm_" + String(publicModelSeq).padStart(2, "0");
}

/** 上游模型行视图：派生 upstream_name / target_count / availability（后端读侧同样派生）。 */
function upstreamModelView(row: UpstreamModel): UpstreamModel {
  const cooling = (row.cooldown_until_ms ?? 0) > Date.now();
  return {
    ...clone(row),
    upstream_name:
      row.upstream_name ?? fixtures.upstreams.find((item) => item.id === row.upstream_id)?.name,
    target_count: fixtures.modelTargets.filter((target) => target.upstream_model_id === row.id)
      .length,
    availability: cooling
      ? { state: "cooling", cooldown_until_ms: row.cooldown_until_ms ?? 0, window_skip_until_ms: 0 }
      : { state: row.enabled ? "normal" : "closed", cooldown_until_ms: 0, window_skip_until_ms: 0 },
  };
}

function targetDraftsToRows(publicModelId: string, drafts: TargetDraft[]): ModelTarget[] {
  return drafts.map((draft, index) => {
    const member = fixtures.upstreamModels.find((item) => item.id === draft.upstream_model_id);
    const upstream = member
      ? fixtures.upstreams.find((item) => item.id === member.upstream_id)
      : undefined;
    modelTargetSeq += 1;
    return {
      id: "mt_" + String(modelTargetSeq).padStart(2, "0"),
      public_model_id: publicModelId,
      upstream_model_id: draft.upstream_model_id,
      upstream_model_name: member?.name ?? draft.upstream_model_id,
      upstream_name: upstream?.name ?? "",
      priority: draft.priority ?? index + 1,
      // 后端缺省：weight=0、when=""（orm.py:162-164，crud.py:395-396 同样兜底）。
      weight: draft.weight ?? 0,
      when: draft.when ?? "",
      enabled: true,
      upstream_model_enabled: member?.enabled ?? true,
      version: 1,
    };
  });
}

function adoptOne(id: string): AdoptModelsDevResult {
  const row = requireUpstreamModel(id);
  const match = MODELS_DEV[row.name];
  if (!match) {
    return {
      id,
      name: row.name,
      matched: false,
      status: "no-match",
      refreshed: true,
      results: {},
      filled: [],
    };
  }
  const results: Record<string, string> = {};
  const filled: string[] = [];
  if (row.parameters == null) {
    row.parameters = { ...match.parameters };
    results["parameters"] = "filled";
    filled.push("parameters");
  } else {
    results["parameters"] = "skipped-manual";
  }
  if (row.cost_input_per_1m == null || row.cost_input_per_1m === "") {
    row.cost_input_per_1m = match.cost_input_per_1m;
    results["cost_input_per_1m"] = "filled";
    filled.push("cost_input_per_1m");
  } else {
    results["cost_input_per_1m"] = "skipped-manual";
  }
  if (row.cost_output_per_1m == null || row.cost_output_per_1m === "") {
    row.cost_output_per_1m = match.cost_output_per_1m;
    results["cost_output_per_1m"] = "filled";
    filled.push("cost_output_per_1m");
  } else {
    results["cost_output_per_1m"] = "skipped-manual";
  }
  row.params_source = "models.dev";
  row.model_type_source = row.model_type_source ?? "upstream";
  return {
    id,
    name: row.name,
    matched: true,
    status: filled.length > 0 ? "filled" : "nothing-to-fill",
    provider: match.provider,
    model: match.model,
    refreshed: true,
    results,
    filled,
    params_source: "models.dev",
  };
}

/** 模型域的内存实现。 */
export function createMemoryModels(): ModelsOperations {
  return {
    listUpstreamModels: async (query) => {
      const enabledFilter = query?.filters?.enabled;
      const rows = fixtures.upstreamModels.map(upstreamModelView);
      const page = paginateRows(
        enabledFilter === undefined || enabledFilter === null
          ? rows
          : rows.filter(
              (row) => row.enabled === (enabledFilter === true || enabledFilter === "true"),
            ),
        query,
        (row) => row.name + " " + (row.upstream_name ?? ""),
      );
      return { ...page, items: clone(page.items) };
    },

    getUpstreamModel: async (id) => clone(upstreamModelView(requireUpstreamModel(id))),

    updateUpstreamModel: async (id, input) => {
      const row = requireUpstreamModel(id);
      if (input.name != null) row.name = input.name;
      if (input.model_type != null) row.model_type = input.model_type;
      if (input.model_type_source != null)
        row.model_type_source = asModelTypeSource(input.model_type_source);
      if (input.parameters !== undefined) row.parameters = input.parameters ?? {};
      if (typeof input.enabled === "boolean") row.enabled = input.enabled;
      if (input.enabled === true) row.cooldown_until_ms = 0;
      if (typeof input.cooldown_until_ms === "number")
        row.cooldown_until_ms = input.cooldown_until_ms;
      if (input.cost_input_per_1m !== undefined)
        row.cost_input_per_1m =
          input.cost_input_per_1m === null ? null : String(input.cost_input_per_1m);
      if (input.cost_output_per_1m !== undefined)
        row.cost_output_per_1m =
          input.cost_output_per_1m === null ? null : String(input.cost_output_per_1m);
      if (input.markup !== undefined && input.markup !== null) row.markup = String(input.markup);
      row.version = (row.version ?? 1) + 1;
      row.updated_at_ms = Date.now();
      return upstreamModelView(row);
    },

    createUpstreamModel: async (input) => {
      const upstream = fixtures.upstreams.find((item) => item.id === input.upstream_id);
      if (!upstream) throw notFound("上游不存在：" + input.upstream_id);
      const now = Date.now();
      const row: UpstreamModel = {
        id: nextUpstreamModelId(),
        upstream_id: input.upstream_id,
        upstream_name: upstream.name,
        name: input.name,
        model_type: input.model_type ?? "chat",
        // 后端 create_upstream_model 的默认来源就是 default（crud.py:259）。
        model_type_source: asModelTypeSource(input.model_type_source),
        parameters: input.parameters ?? {},
        params_source: "manual",
        enabled: input.enabled ?? true,
        cooldown_until_ms: 0,
        availability: { state: "normal", cooldown_until_ms: 0, window_skip_until_ms: 0 },
        target_count: 0,
        created_at_ms: now,
        cost_input_per_1m: input.cost_input_per_1m == null ? null : String(input.cost_input_per_1m),
        cost_output_per_1m:
          input.cost_output_per_1m == null ? null : String(input.cost_output_per_1m),
        cache_read_per_1m: input.cache_read_per_1m == null ? null : String(input.cache_read_per_1m),
        cache_write_per_1m:
          input.cache_write_per_1m == null ? null : String(input.cache_write_per_1m),
        markup: input.markup == null ? "" : String(input.markup),
        version: 1,
        updated_at_ms: now,
        window_skip: null,
        reprice: null,
      };
      fixtures.upstreamModels.push(row);
      return upstreamModelView(row);
    },

    removeUpstreamModel: async (id) => {
      requireUpstreamModel(id);
      if (fixtures.modelTargets.some((target) => target.upstream_model_id === id)) {
        throw new ApiError(409, "MODEL_REFERENCED", "该上游模型仍被公开模型引用，不能删除");
      }
      fixtures.upstreamModels.splice(
        fixtures.upstreamModels.findIndex((row) => row.id === id),
        1,
      );
    },

    bulkUpstreamModels: async (input) => {
      const changed: string[] = [];
      const missing: string[] = [];
      const failed: ModelBatchResultOut["failed"] = [];
      if (input.action === "delete") {
        // W10 乙-8：批量删除要么都删、要么都不删——先找齐不存在与被引用的行，
        // 有任何一条就整批 409，一行都不删。
        for (const id of [...new Set(input.ids)]) {
          if (!fixtures.upstreamModels.some((item) => item.id === id)) {
            missing.push(id);
            continue;
          }
          if (fixtures.modelTargets.some((target) => target.upstream_model_id === id)) {
            failed.push({
              id,
              code: "MODEL_REFERENCED",
              message: "仍被公开模型引用",
              details: null,
            });
          }
        }
        if (missing.length > 0 || failed.length > 0) {
          throw batchDeleteConflict(missing, failed, { failed, missing });
        }
        for (const id of [...new Set(input.ids)]) {
          const index = fixtures.upstreamModels.findIndex((item) => item.id === id);
          if (index >= 0) fixtures.upstreamModels.splice(index, 1);
          changed.push(id);
        }
        return { action: input.action, changed, missing, failed, window_skipped: null };
      }
      for (const id of input.ids) {
        const row = fixtures.upstreamModels.find((item) => item.id === id);
        if (!row) {
          missing.push(id);
          continue;
        }
        row.enabled = input.action === "enable";
        if (input.action === "enable") row.cooldown_until_ms = 0;
        changed.push(id);
      }
      return { action: input.action, changed, missing, failed, window_skipped: null };
    },

    adoptModelsDev: async (id) => adoptOne(id),

    adoptAllModelsDev: async () => {
      const items = fixtures.upstreamModels.map((row) => adoptOne(row.id));
      return {
        refreshed: true,
        snapshot: {
          providers: 3,
          models: Object.keys(MODELS_DEV).length,
          fetched_at_ms: Date.now(),
        },
        total: items.length,
        matched: items.filter((item) => item.matched).length,
        filled_models: items.filter((item) => item.status === "filled").length,
        filled_keys: items.reduce((sum, item) => sum + (item.filled?.length ?? 0), 0),
        no_match: items.filter((item) => !item.matched).length,
        items,
      };
    },

    modelsDevStatus: async () => ({
      models: Object.keys(MODELS_DEV).length,
      providers: 3,
      fetched_at_ms: Date.parse("2026-11-18T02:00:00"),
    }),

    listModelTargets: async (query) => {
      const page = paginateRows(
        fixtures.modelTargets,
        query,
        (row) => row.upstream_model_name + " " + row.upstream_name,
      );
      return { ...page, items: clone(page.items) };
    },

    listPublicModels: async (query) => {
      const page = paginateRows(fixtures.publicModelsView(), query, (row) => row.name);
      return { ...page, items: clone(page.items) };
    },

    getPublicModel: async (id) => {
      const view = fixtures.publicModelsView().find((item) => item.id === id);
      if (!view) throw notFound("公开模型不存在：" + id);
      return clone(view);
    },

    createPublicModel: async (input) => {
      if (input.name.trim() === "") throw new ApiError(422, "validation_error", "模型名称不能为空");
      const id = nextPublicModelId();
      const now = Date.now();
      const row: PublicModel = {
        id,
        name: input.name.trim(),
        routing_mode: asRoutingMode(input.routing_mode),
        note: input.note ?? "",
        enabled: input.enabled ?? true,
        auto_generated: false,
        disabled_by_upstream: false,
        cooldown_until_ms: 0,
        availability: { state: "normal", cooldown_until_ms: 0, window_skip_until_ms: 0 },
        target_count: 0,
        targets: [],
        created_at_ms: now,
        version: 1,
        updated_at_ms: now,
        window_skip: null,
      };
      fixtures.publicModels.push(row);
      if (input.targets && input.targets.length > 0) {
        fixtures.modelTargets.push(...targetDraftsToRows(id, input.targets));
      }
      const view = fixtures.publicModelsView().find((item) => item.id === id);
      if (!view) throw notFound("公开模型不存在：" + id);
      return view;
    },

    updatePublicModel: async (id, input) => {
      const row = requirePublicModel(id);
      if (input.name != null) row.name = input.name;
      if (input.routing_mode != null) row.routing_mode = asRoutingMode(input.routing_mode);
      // 后端 PATCH：row.note = payload.note or ""（routers_models.py:887）。
      if (input.note !== undefined) row.note = input.note ?? "";
      if (typeof input.enabled === "boolean") row.enabled = input.enabled;
      if (input.enabled === true) row.cooldown_until_ms = 0;
      if (typeof input.cooldown_until_ms === "number")
        row.cooldown_until_ms = input.cooldown_until_ms;
      if (input.targets != null) {
        if (input.targets.length === 0)
          throw new ApiError(422, "at_least_one_member", "至少保留一个成员");
        for (let index = fixtures.modelTargets.length - 1; index >= 0; index -= 1) {
          if (fixtures.modelTargets[index]?.public_model_id === id)
            fixtures.modelTargets.splice(index, 1);
        }
        fixtures.modelTargets.push(...targetDraftsToRows(id, input.targets));
      }
      row.version = (row.version ?? 1) + 1;
      row.updated_at_ms = Date.now();
      const view = fixtures.publicModelsView().find((item) => item.id === id);
      if (!view) throw notFound("公开模型不存在：" + id);
      return view;
    },

    removePublicModel: async (id) => {
      requirePublicModel(id);
      fixtures.publicModels.splice(
        fixtures.publicModels.findIndex((row) => row.id === id),
        1,
      );
      for (let index = fixtures.modelTargets.length - 1; index >= 0; index -= 1) {
        if (fixtures.modelTargets[index]?.public_model_id === id)
          fixtures.modelTargets.splice(index, 1);
      }
    },

    bulkPublicModels: async (input) => {
      const changed: string[] = [];
      const missing: string[] = [];
      if (input.action === "delete") {
        // W10 乙-8：先查后写，有不存在的 id 就整批 409，一个都不删。
        for (const id of [...new Set(input.ids)]) {
          if (!fixtures.publicModels.some((item) => item.id === id)) missing.push(id);
        }
        if (missing.length > 0) throw batchDeleteConflict(missing, [], { missing });
        for (const id of [...new Set(input.ids)]) {
          const index = fixtures.publicModels.findIndex((item) => item.id === id);
          if (index >= 0) fixtures.publicModels.splice(index, 1);
          for (let i = fixtures.modelTargets.length - 1; i >= 0; i -= 1) {
            if (fixtures.modelTargets[i]?.public_model_id === id)
              fixtures.modelTargets.splice(i, 1);
          }
          changed.push(id);
        }
        return { action: input.action, changed, missing, failed: [], window_skipped: null };
      }
      for (const id of input.ids) {
        const row = fixtures.publicModels.find((item) => item.id === id);
        if (!row) {
          missing.push(id);
          continue;
        }
        row.enabled = input.action === "enable";
        if (input.action === "enable") row.cooldown_until_ms = 0;
        changed.push(id);
      }
      return { action: input.action, changed, missing, failed: [], window_skipped: null };
    },

    listRules: async (query) => {
      const page = paginateRows(
        fixtures.availabilityRules,
        query,
        (row) => row.note + " " + row.scope + " " + row.scope_id,
      );
      return { ...page, items: clone(page.items) };
    },

    getRule: async (id) => {
      const rule = fixtures.availabilityRules.find((item) => item.id === id);
      if (!rule) throw notFound("可用性规则不存在：" + id);
      return clone(rule);
    },

    createRule: async (input) => {
      ruleSeq += 1;
      const rule: AvailabilityRule = {
        id: "rule_" + String(ruleSeq).padStart(2, "0"),
        kind: input.kind === "ban" ? "ban" : "cooldown",
        scope: input.scope,
        scope_id: input.scope_id,
        recurrence: input.recurrence ?? "once",
        expires_at_ms: input.expires_at_ms ?? null,
        schedule_json: input.schedule_json ?? null,
        note: input.note ?? "",
        created_at_ms: Date.now(),
        version: 1,
        updated_at_ms: Date.now(),
      };
      fixtures.availabilityRules.push(rule);
      return clone(rule);
    },

    updateRule: async (id, input) => {
      const rule = fixtures.availabilityRules.find((item) => item.id === id);
      if (!rule) throw notFound("可用性规则不存在：" + id);
      if (input.kind != null) rule.kind = input.kind === "ban" ? "ban" : "cooldown";
      if (input.scope != null) rule.scope = input.scope;
      if (input.scope_id != null) rule.scope_id = input.scope_id;
      if (input.recurrence !== undefined && input.recurrence !== null)
        rule.recurrence = input.recurrence;
      if (input.expires_at_ms !== undefined) rule.expires_at_ms = input.expires_at_ms;
      if (input.schedule_json !== undefined) rule.schedule_json = input.schedule_json;
      if (input.note !== undefined && input.note !== null) rule.note = input.note;
      rule.version = (rule.version ?? 1) + 1;
      rule.updated_at_ms = Date.now();
    },

    removeRule: async (id) => {
      const index = fixtures.availabilityRules.findIndex((item) => item.id === id);
      if (index < 0) throw notFound("可用性规则不存在：" + id);
      fixtures.availabilityRules.splice(index, 1);
    },

    setAvailability: async (kind, id, input) => {
      const scope = kind === "upstream" ? "upstream_model" : "public_model";
      const row: {
        enabled: boolean;
        cooldown_until_ms?: number;
        version?: number;
        updated_at_ms?: number;
      } = kind === "upstream" ? requireUpstreamModel(id) : requirePublicModel(id);
      if (typeof input.enabled === "boolean") {
        row.enabled = input.enabled;
        if (input.enabled) row.cooldown_until_ms = 0;
      }
      if (typeof input.cooldown_until_ms === "number")
        row.cooldown_until_ms = input.cooldown_until_ms;
      row.version = (row.version ?? 1) + 1;
      row.updated_at_ms = Date.now();
      const periodic = fixtures.availabilityRules.some(
        (rule) =>
          rule.scope === scope &&
          rule.scope_id === id &&
          rule.kind === "cooldown" &&
          rule.recurrence !== "once",
      );
      const windowSkip =
        input.enabled === true && periodic
          ? {
              id: null,
              rule_ids: [],
              skip_until_ms: 0,
              message: "本次启用仅跳过当前窗口，后续窗口照常",
            }
          : null;
      // 契约两条 PATCH 都回整行（含 window_skip），这里同样回更新后的完整视图。
      if (kind === "upstream") {
        return { ...upstreamModelView(requireUpstreamModel(id)), window_skip: windowSkip };
      }
      const view = fixtures.publicModelsView().find((item) => item.id === id);
      if (!view) throw notFound("公开模型不存在：" + id);
      return { ...view, window_skip: windowSkip };
    },
  };
}

/** 组合出内存 fixtures 上的 ControlPlane（离线演示）。 */
export function createMemoryControlPlane(): ControlPlane {
  return {
    upstreams: createMemoryUpstreams(),
    models: createMemoryModels(),
    reports: createMemoryReports(),
    logs: createMemoryLogs(),
    users: createMemoryUsers(),
    clientKeys: createMemoryClientKeys(),
    roles: createMemoryRoles(),
    auth: createMemoryAuth(),
    bootstrap: createMemoryBootstrap(),
    settings: createMemorySettings(),
    config: createMemoryConfig(),
    governance: createMemoryGovernance(),
    prices: createMemoryPrices(),
    audits: createMemoryAudits(),
    playground: createMemoryPlayground(),
    system: createMemorySystem(),
    notifications: createMemoryNotifications(),
    onboarding: createMemoryOnboarding(),
  };
}
