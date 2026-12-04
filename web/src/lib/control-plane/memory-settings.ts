import type { MySpendResponse, SpendDimension, SpendPoint, SpendSummary } from "@/types";

import type { SettingsSchemaPayload } from "@/components/governance/settings-schema";

import { ADAPTER_DEFAULT_PORT, ADMIN_LOCAL_FALLBACK } from "@/lib/gateway-ports";
import { defaultBaseUrl } from "@/lib/url";

import { ApiError } from "./errors";
import { clone } from "./memory-adapter";
import {
  mockPreferences,
  mockSession,
  mockUsers,
  overview,
  publicModels,
  settings,
  settingsSchema,
  setMockPreferences,
} from "./memory/fixtures";
import type {
  FxRateRow,
  FxSettingsPayload,
  JobPayload,
  SettingsAddressItem,
  SettingsAddressSnapshot,
  SettingsOperations,
} from "./operations/settings";

const SPEND_RANGE_DAYS = 30;

//: 演示用的汇率分区状态（W10 票 68）：内存模式不联网，「立即同步」只回放一份固定结果。
const fxState: {
  report_currency: string;
  base_currency: string;
  rates: FxRateRow[];
  values: Record<string, string>;
  updated_at_ms: number;
} = {
  report_currency: "USD",
  base_currency: "USD",
  rates: [{ currency: "CNY", rate_micro: 138_889, as_of_ms: 0, source: "manual" }],
  values: {
    fx_mode: "manual",
    fx_api_url: "",
    fx_extract_mode: "field",
    fx_rules_json: "{}",
  },
  updated_at_ms: 0,
};

const EMPTY_JOB: JobPayload = {
  job: "fx_sync",
  label: "汇率同步",
  last_run_at_ms: 0,
  last_run_at: "",
  last_status: "",
  consecutive_failures: 0,
  next_run_at_ms: 0,
  next_run_at: "",
  recent_runs: [],
};

function fxPayload(): FxSettingsPayload {
  return clone({
    report_currency: fxState.report_currency,
    base_currency: fxState.base_currency,
    rates: fxState.rates,
    values: fxState.values,
    versions: { ops: 1 },
    updated_at_ms: fxState.updated_at_ms,
    last_sync: null,
    job: EMPTY_JOB,
  });
}

function spendSummary(
  requests: number,
  input: number,
  output: number,
  charge: number,
  cost: number,
): SpendSummary {
  return {
    requests,
    input_tokens: input,
    output_tokens: output,
    unpriced: 3,
    currency: "USD",
    charge_micro: charge,
    cost_micro: cost,
    margin_micro: charge - cost,
    by_currency: { USD: { charge_micro: charge, cost_micro: cost } },
    fx_missing: [],
  };
}

function settingValue(key: string): string {
  return settings.find((item) => item.key === key)?.value ?? "";
}

/**
 * 演示模式的地址快照（非生产实现）。
 *
 * 生产值由服务端 GET /settings/addresses 按完整回退矩阵计算；mock 没有部署环境，
 * 这里只是演示夹具：配置过的地址按设置值展示，没配置的直接落到本机默认。
 * 「公开 → 部署内部地址 → 适配器端口」的回退链属于服务端契约，不在这里复刻。
 */
function memoryAddresses(): SettingsAddressSnapshot {
  const publicValue = settingValue("gateway_base_url");
  const internalValue = settingValue("gateway_internal_url");
  const adminValue = settingValue("gateway_admin_url");
  const items: SettingsAddressItem[] = [
    {
      key: "gateway_base_url",
      label: "网关公开接入地址",
      value: publicValue,
      effective: publicValue,
      source: publicValue ? "setting" : "browser",
    },
    {
      key: "gateway_internal_url",
      label: "网关内网接入地址",
      value: internalValue,
      effective: internalValue || defaultBaseUrl(ADAPTER_DEFAULT_PORT),
      source: internalValue ? "setting" : "local",
    },
    {
      key: "gateway_admin_url",
      label: "网关管理接口地址",
      value: adminValue,
      effective: adminValue || "http://" + ADMIN_LOCAL_FALLBACK,
      source: adminValue ? "setting" : "local",
    },
  ];
  return { items, versions: { ops: 1 }, updated_at_ms: 0 };
}

/** 内存设置域：偏好/系统参数/改密/我的花费都从 fixtures 派生，写入落回内存。 */
export function createMemorySettings(): SettingsOperations {
  return {
    connection: async () => {
      const row = settings.find((item) => item.key === "gateway_base_url");
      const base = row?.value ?? "";
      return {
        base_url: base,
        configured: base.trim().length > 0,
        default_port: ADAPTER_DEFAULT_PORT,
        endpoints: ["/v1/chat/completions", "/v1/models", "/v1/embeddings"],
        updated_at: base.trim().length > 0 ? (row?.updated_at ?? "") : "",
        editable: mockSession.permissions.includes("settings:write"),
      };
    },
    savePreferences: async (next) => {
      setMockPreferences({ ...mockPreferences, ...next });
      return clone(mockPreferences);
    },
    saveProfile: async (body) => {
      mockSession.name = body.name;
    },
    getSettings: async () => ({
      items: clone(settings),
      versions: { ops: 1, policy: 1, guardrail: 1, mcp: 1 },
      updated_at_ms: 0,
    }),
    getSettingsAddresses: async () => clone(memoryAddresses()),
    testAddress: async (key, baseUrl) => {
      // 演示模式没有真实网关：只回放一次「JSON 正常」的结果，不联网。
      const path = key === "gateway_admin_url" ? "/api/runtime" : "/v1/models";
      return {
        probe_url: baseUrl.trim().replace(/\/+$/, "") + path,
        http_status: 200,
        content_type: "application/json",
        is_json: true,
        ok: true,
        message: "演示模式：模拟返回 JSON（未发起真实请求）",
        elapsed_ms: 1,
      };
    },
    saveSettings: async (values, _version) => {
      for (const [key, value] of Object.entries(values)) {
        const row = settings.find((item) => item.key === key);
        if (row) row.value = value;
      }
      return {
        items: clone(settings),
        versions: { ops: 1, policy: 1, guardrail: 1, mcp: 1 },
        updated_at_ms: Date.now(),
        values: { ...values },
      };
    },
    getSettingsSchema: async () => clone(settingsSchema) as unknown as SettingsSchemaPayload,
    getFxSettings: async () => fxPayload(),
    saveFxSettings: async (body) => {
      for (const [key, value] of Object.entries(body.values ?? {})) {
        fxState.values[key] = value;
      }
      for (const [code, rate] of Object.entries(body.rates ?? {})) {
        const row = fxState.rates.find((item) => item.currency === code);
        if (row) row.rate_micro = rate;
        else
          fxState.rates.push({ currency: code, rate_micro: rate, as_of_ms: 0, source: "manual" });
      }
      fxState.updated_at_ms = Date.now();
      return {
        ...fxPayload(),
        values_saved: clone(body.values ?? {}),
        rates_saved: Object.keys(body.rates ?? {}),
        operator: mockSession.username,
      };
    },
    syncFxNow: async () => {
      const checkedAt = Date.now();
      const result = {
        mode: fxState.values.fx_mode ?? "manual",
        ok: true,
        skipped: true,
        updated: [],
        missing: [],
        failed: [],
        detail:
          fxState.values.fx_mode === "api" ? "演示模式不联网，未拉取汇率" : "汇率来源是手动填写",
        error: "",
        checked_at_ms: checkedAt,
      };
      return {
        ...fxPayload(),
        ok: true,
        error: "",
        result,
        run: {
          started_at_ms: checkedAt,
          finished_at_ms: checkedAt,
          duration_ms: 0,
          ok: true,
          skipped: true,
          summary: result.detail,
          error: "",
          manual: true,
        },
        operator: mockSession.username,
      };
    },
    changePassword: async (body) => {
      if (body.old_password !== "admin" && body.old_password !== "admin123") {
        throw new ApiError(400, "invalid_password", "旧密码不正确");
      }
      if (body.new_password.length < 8) {
        throw new ApiError(422, "weak_password", "新密码至少 8 位");
      }
      return { ok: true, revoked_sessions: mockSession.role === "admin" ? 2 : 0 };
    },
    mySpend: async (query): Promise<MySpendResponse> => {
      const cost = overview.cost_micro;
      const charge = overview.charge_micro;
      const summary = spendSummary(
        overview.requests,
        overview.input_tokens,
        overview.output_tokens,
        charge,
        cost,
      );
      const dayMs = 24 * 60 * 60 * 1000;
      const toMs = Date.parse("2026-11-18T00:00:00");
      const fromMs = toMs - SPEND_RANGE_DAYS * dayMs;
      const series: SpendPoint[] = Array.from({ length: SPEND_RANGE_DAYS }, (_, index) => {
        const weight = 0.6 + ((index * 7) % 9) / 10;
        const dayRequests = Math.round((summary.requests / SPEND_RANGE_DAYS) * weight);
        const dayCharge = Math.round((charge / SPEND_RANGE_DAYS) * weight);
        const dayCost = Math.round((cost / SPEND_RANGE_DAYS) * weight);
        const dayInput = Math.round((summary.input_tokens / SPEND_RANGE_DAYS) * weight);
        const dayOutput = Math.round((summary.output_tokens / SPEND_RANGE_DAYS) * weight);
        return {
          start_ms: fromMs + index * dayMs,
          label: new Date(fromMs + index * dayMs).toISOString().slice(0, 10),
          ...spendSummary(dayRequests, dayInput, dayOutput, dayCharge, dayCost),
        };
      });
      const byUser: SpendDimension[] = mockUsers.slice(0, 3).map((user, index) => ({
        id: user.id,
        name: user.name,
        ...spendSummary(
          Math.round(summary.requests / (index + 2)),
          Math.round(summary.input_tokens / (index + 2)),
          Math.round(summary.output_tokens / (index + 2)),
          Math.round(charge / (index + 2)),
          Math.round(cost / (index + 2)),
        ),
      }));
      const byModel: SpendDimension[] = publicModels.map((model, index) => ({
        id: model.id,
        name: model.name,
        ...spendSummary(
          Math.round(summary.requests / (index + 2)),
          Math.round(summary.input_tokens / (index + 2)),
          Math.round(summary.output_tokens / (index + 2)),
          Math.round(charge / (index + 2)),
          Math.round(cost / (index + 2)),
        ),
      }));
      return {
        range: query.range,
        bucket: "day",
        timezone: "Asia/Shanghai",
        from_ms: fromMs,
        to_ms: toMs,
        scope: query.scope,
        all_users: false,
        user: { id: mockSession.id, name: mockSession.name, role: mockSession.role },
        summary,
        series,
        by_user: byUser,
        by_model: byModel,
      };
    },
  };
}
