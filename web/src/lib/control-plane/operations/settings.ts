import type { AddressTestOut, ProfileIn, SelfPasswordChange } from "@/generated/contract";
import type {
  SettingsItem,
  SettingsPayload,
  SettingsSchemaPayload,
} from "@/components/governance/settings-schema";
import type { ConnectionInfo, MySpendResponse, UserPreferences } from "@/types";

import type { OperationOptions } from "../types";

/** GET /api/v1/settings：新契约 {items} 与旧裸数组都可能在演示数据里出现。 */
export type SettingsResponse = SettingsPayload | SettingsItem[];

export interface SettingsSaveResult {
  values: Record<string, string>;
}

/** 地址快照的来源码；后端新增来源时前端按未知来源兜底显示。 */
export type SettingsAddressSource =
  "setting" | "browser" | "public" | "deployment" | "bind" | "local" | "disabled" | "unavailable";

/** GET /api/v1/settings/addresses 的一项：原始值、生效值与来源。 */
export interface SettingsAddressItem {
  key: string;
  label: string;
  value: string;
  effective: string;
  source: SettingsAddressSource | string;
}

/** 三地址只读快照（W10 票 03）；管理绑定地址永不出现在这里。 */
export interface SettingsAddressSnapshot {
  items: SettingsAddressItem[];
  versions: { ops?: number } & Record<string, number>;
  updated_at_ms: number;
}

/** 连接测试只接受这三个设置键（W10 票 65）。 */
export type SettingsAddressKey = "gateway_base_url" | "gateway_internal_url" | "gateway_admin_url";

export interface PasswordChangeResult {
  ok: boolean;
  revoked_sessions: number;
}

export interface SpendQuery {
  /** 契约里 range 是固定枚举（MySpendOut.range），前后端同一份词表。 */
  range: MySpendResponse["range"];
  scope: "self" | "subtree";
}

/** 汇率表一行（W10 票 68）：1 单位该币种折合多少 micro-USD。 */
export interface FxRateRow {
  currency: string;
  rate_micro: number;
  as_of_ms: number;
  source: string;
}

/** 一次汇率同步的结论（后台任务与「立即同步」共用同一份形状）。 */
export interface FxSyncResult {
  mode?: string;
  ok?: boolean;
  skipped?: boolean;
  updated?: string[];
  missing?: string[];
  failed?: string[];
  detail?: string;
  error?: string;
  checked_at_ms?: number;
}

/** 后台任务的运行记录（GET /api/v1/system-status 的 jobs 同形状）。 */
export interface JobRunRecord {
  started_at_ms: number;
  finished_at_ms: number;
  duration_ms: number;
  ok: boolean;
  skipped: boolean;
  summary: string;
  error?: string;
  manual?: boolean;
}

export interface JobPayload {
  job: string;
  label: string;
  last_run_at_ms: number;
  last_run_at: string;
  last_status: string;
  consecutive_failures: number;
  next_run_at_ms: number;
  next_run_at: string;
  recent_runs: JobRunRecord[];
}

/** GET/PUT /api/v1/settings/fx 的完整形状：汇率表 + 四项来源设置 + 最近一次同步。 */
export interface FxSettingsPayload {
  report_currency: string;
  base_currency: string;
  rates: FxRateRow[];
  values: Record<string, string>;
  versions: { ops?: number };
  updated_at_ms: number;
  last_sync: FxSyncResult | null;
  job: JobPayload;
  values_saved?: Record<string, string>;
  rates_saved?: string[];
  operator?: string;
  result?: FxSyncResult;
  run?: JobRunRecord;
  ok?: boolean;
  error?: string;
}

/** PUT /api/v1/settings/fx 的请求体：来源设置与手动汇率表可分开提交。 */
export interface FxSaveBody {
  values?: Record<string, string>;
  rates?: Record<string, number>;
  version?: number;
}

/**
 * 用户设置 / 运营设置操作：连接地址、偏好、资料、系统参数与 schema、自助改密、我的花费。
 * （设置分组/字段说明由后端 schema 驱动，前端不维护字段表。）
 */
export interface SettingsOperations {
  /** GET /api/v1/connection：统一连接地址（所有用户共用）。 */
  connection(options?: OperationOptions): Promise<ConnectionInfo>;
  /** PUT /api/v1/auth/preferences：整份偏好覆盖写（读随启动接口带回，见 operations/bootstrap.ts）。 */
  savePreferences(next: UserPreferences): Promise<UserPreferences>;
  /** PATCH /api/v1/auth/me：改展示名。 */
  saveProfile(body: ProfileIn): Promise<void>;
  /** GET /api/v1/settings：系统参数当前值。 */
  getSettings(options?: OperationOptions): Promise<SettingsResponse>;
  /** GET /api/v1/settings/addresses：三地址生效值与来源（管理绑定地址不返回）。 */
  getSettingsAddresses(options?: OperationOptions): Promise<SettingsAddressSnapshot>;
  /**
   * POST /api/v1/settings/addresses/test：对当前输入做一次只读探测。
   * HTTP 非 2xx 但返回 JSON 也算连接正常；不写设置、不产生版本、不触发下发。
   */
  testAddress(key: SettingsAddressKey, baseUrl: string): Promise<AddressTestOut>;
  /** PUT /api/v1/settings：只提交本轮改动的键值；version 是 ops 段的前置条件。 */
  saveSettings(values: Record<string, string>, version?: number): Promise<SettingsSaveResult>;
  /** GET /api/v1/settings/schema：字段表（分组/标签/范围/选项）。 */
  getSettingsSchema(options?: OperationOptions): Promise<SettingsSchemaPayload>;
  /** GET /api/v1/settings/fx：汇率分区（汇率表、来源设置、最近一次同步与运行记录）。 */
  getFxSettings(options?: OperationOptions): Promise<FxSettingsPayload>;
  /** PUT /api/v1/settings/fx：来源设置与手动汇率表一次保存；version 是 ops 段的前置条件。 */
  saveFxSettings(body: FxSaveBody): Promise<FxSettingsPayload>;
  /** POST /api/v1/settings/fx/sync：「立即同步」，跑一次后台任务并返回运行结果。 */
  syncFxNow(): Promise<FxSettingsPayload>;
  /** POST /api/v1/auth/change-password：验证旧密码后改密，吊销其它会话。 */
  changePassword(body: SelfPasswordChange): Promise<PasswordChangeResult>;
  /** GET /api/v1/bills/my-spend：用户层级账单汇总。 */
  mySpend(query: SpendQuery, options?: OperationOptions): Promise<MySpendResponse>;
}
