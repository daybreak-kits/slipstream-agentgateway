/**
 * 系统设置的前端契约：字段表不再由前端维护。
 *
 * 唯一来源：GET /api/v1/settings/schema（l05_service/settings_schema.py）。
 * 字段/分组类型直接别名到生成契约；这里只保留值归一化与“后端多下发的未知键”兜底，
 * 以及兼容旧裸数组（normalizeSettings 的输入）的宽松 UI 形状。
 */

import type {
  SettingFieldOut,
  SettingGroupOut,
  SettingItemOut,
  SettingOptionOut,
  SettingsSchemaOut,
  SettingsVersionsOut,
} from "@/generated/contract";

/**
 * 设置了 label/updated_at 的响应行直接来自契约；description 是 schema 侧补充说明，
 * 旧裸数组夹具可能缺 label/updated_at，故在这里放宽为可选。
 */
export type SettingsItem = Pick<SettingItemOut, "key" | "value"> &
  Partial<Pick<SettingItemOut, "label" | "updated_at">> & { description?: string };

/** 设置行四段的版本号；旧裸数组没有版本，统一按 Partial 处理。 */
export type SettingsVersions = Partial<SettingsVersionsOut>;

export interface SettingsPayload {
  items: SettingsItem[];
  versions?: SettingsVersions;
  updated_at_ms?: number;
}

export type SettingFieldKind = SettingFieldOut["kind"];

export type SettingOptionDef = SettingOptionOut;

export type SettingFieldDef = SettingFieldOut;

export type SettingGroupDef = SettingGroupOut;

export type SettingsSchemaPayload = SettingsSchemaOut;

/** 运行信息：环境变量型配置，界面只读，不参与 PUT。 */
export const RUN_INFO_KEYS: ReadonlyArray<{ key: string; label: string }> = [
  { key: "gateway_artifact_path", label: "下发配置落盘路径" },
  { key: "usage_poll_interval_s", label: "用量拉取周期（秒）" },
  { key: "client_key_length", label: "连接密钥长度" },
  { key: "price_version", label: "当前计价快照" },
];

export function isRunInfoKey(key: string): boolean {
  return RUN_INFO_KEYS.some((item) => item.key === key);
}

/** 兼容两种响应：新契约 {items:[...]} 与旧 mock 的裸数组 [{key,value,description}]。 */
/** 从 GET /settings 的两种形状里取版本段；旧裸数组没有版本。 */
export function settingsVersions(
  payload: SettingsPayload | SettingsItem[] | null | undefined,
): SettingsVersions {
  if (!payload || Array.isArray(payload)) return {};
  return payload.versions ?? {};
}

export function normalizeSettings(
  payload: SettingsPayload | SettingsItem[] | null | undefined,
): SettingsItem[] {
  if (!payload) return [];
  const raw = Array.isArray(payload) ? payload : payload.items;
  return raw.filter((item) => typeof item.key === "string" && item.key.length > 0);
}

/** 后端多下发的键（尚未进入 schema）用推断字段展示，仍然可编辑。 */
export function inferField(item: SettingsItem): SettingFieldDef {
  const looksNumeric = /^-?\d+(\.\d+)?$/.test(item.value.trim());
  return {
    key: item.key,
    label: item.label ?? item.key,
    description: item.description ?? "用户平台下发的自定义设置键（未在前端登记说明）。",
    kind: looksNumeric ? "number" : "text",
    default: item.value,
    unit: "",
    min: null,
    max: null,
    options: [],
  };
}
