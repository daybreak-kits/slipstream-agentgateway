import type { SettingsAddressItem } from "@/lib/control-plane/operations/settings";
import {
  validateAdminBaseUrl,
  validateInternalBaseUrl,
  validatePublicBaseUrl,
} from "@/lib/settings-ia";
import { defaultBaseUrl, isPortEnabled } from "@/lib/url";

/** 三项连接地址的键；顺序就是运营设置页的阅读顺序。 */
export const CONNECTION_ADDRESS_KEYS = [
  "gateway_base_url",
  "gateway_internal_url",
  "gateway_admin_url",
] as const;

export type ConnectionAddressKey = (typeof CONNECTION_ADDRESS_KEYS)[number];
export type ConnectionAddressValues = Record<ConnectionAddressKey, string>;

const ADDRESS_SOURCE_LABELS: Record<string, string> = {
  setting: "设置值",
  browser: "跟随浏览器",
  public: "公开地址回退",
  deployment: "部署默认",
  bind: "部署绑定",
  local: "本机默认",
  disabled: "未启用",
  unavailable: "不可用",
};

/** 来源码 -> 页面文案；未知来源不冒充已知分类。 */
export function addressSourceLabel(source: string | null | undefined): string {
  if (!source) return "未知来源";
  return ADDRESS_SOURCE_LABELS[source] ?? "未知来源";
}

/**
 * 公开地址的浏览器默认值：当前 host + 当前部署端口，与服务端不伪造的口径一致。
 *
 * 端口 0/缺失表示当前部署没有可拨的基座网关端口，此时没有可展示的地址。
 */
export function browserDefaultAddress(port: number | null | undefined): string | null {
  return isPortEnabled(port) ? defaultBaseUrl(port) : null;
}

/**
 * 生效值展示：空生效值按来源解释成“浏览器默认/未启用”。
 *
 * 公开地址留空时服务端返回 source=browser、effective 为空（服务端不猜 host），
 * 页面用传入的浏览器默认值补上“实际会用的地址”，而不是只显示一个占位词。
 */
export function addressEffectiveLabel(
  item: SettingsAddressItem | undefined,
  browserDefault?: string | null,
): string {
  if (!item) return "读取中…";
  // 管理接口的具体绑定地址是部署事实，快照不返回它，页面也不展示。
  if (item.source === "bind") return "由部署绑定决定（地址不展示）";
  if (item.effective) return item.effective;
  if (item.source === "browser") {
    return browserDefault || "跟随浏览器 · 当前部署未提供端口";
  }
  return "未启用";
}

/**
 * 只提交相对 baseline 有变化的字段，并带上同一个 ops 版本号（W10 票 03）。
 * 三个地址共用这一份请求，服务端任一字段非法时整份拒绝。
 */
export function addressSaveRequest(
  baseline: ConnectionAddressValues,
  values: ConnectionAddressValues,
  version?: number,
): { values: Record<string, string>; version?: number } {
  const changed: Record<string, string> = {};
  for (const key of CONNECTION_ADDRESS_KEYS) {
    const next = values[key].trim();
    if (next !== baseline[key]) changed[key] = next;
  }
  return version === undefined ? { values: changed } : { values: changed, version };
}

/** 连接测试实际拨的地址来自哪里：当前输入 / 快照生效值 / 浏览器默认值。 */
export type AddressTestTargetSource = "input" | "snapshot" | "browser";

export interface AddressTestTarget {
  baseUrl: string;
  source: AddressTestTargetSource;
}

/**
 * 测试目标（W10 票 65）：优先测当前输入；输入为空时回退同字段快照生效值，
 * 公开地址再回退浏览器默认值。都没有时返回 null，按钮禁用并给出提示。
 */
export function addressTestTarget(
  key: ConnectionAddressKey,
  value: string,
  item: SettingsAddressItem | undefined,
  browserDefault?: string | null,
): AddressTestTarget | null {
  const input = value.trim();
  if (input) return { baseUrl: input, source: "input" };
  const effective = item?.effective?.trim();
  if (effective) return { baseUrl: effective, source: "snapshot" };
  if (key === "gateway_base_url") {
    const fallback = browserDefault?.trim();
    if (fallback) return { baseUrl: fallback, source: "browser" };
  }
  return null;
}

/** 测试目标来源的页面文案；结果里要能看出测的是哪一份地址。 */
export function addressTestTargetLabel(source: AddressTestTargetSource): string {
  if (source === "input") return "当前输入";
  if (source === "snapshot") return "当前生效地址";
  return "浏览器默认地址";
}

/**
 * 没有可测试目标时的提示：说清为什么不能测，避免按钮禁用却没有解释。
 * 管理接口的绑定地址是部署事实、不展示，因此不能拿它当测试目标。
 */
export function addressTestUnavailableHint(input: {
  key: ConnectionAddressKey;
  item?: SettingsAddressItem;
  snapshotLoading?: boolean;
  snapshotError?: string | null;
}): string {
  if (input.snapshotLoading) return "读取当前生效值后可测试";
  if (input.snapshotError) return "当前生效值读取失败；填写地址后可测试";
  if (input.key === "gateway_admin_url" && input.item?.source === "bind") {
    return "管理接口使用部署绑定地址、地址不展示；填写具体地址后可测试";
  }
  if (input.key === "gateway_admin_url" && input.item?.source === "disabled") {
    return "管理接口未启用；填写地址后可测试";
  }
  return "没有可测试的地址；请填写地址";
}

const ADDRESS_VALIDATORS: Record<ConnectionAddressKey, (value: string) => string | null> = {
  gateway_base_url: validatePublicBaseUrl,
  gateway_internal_url: validateInternalBaseUrl,
  gateway_admin_url: validateAdminBaseUrl,
};

/**
 * 只校验本次改动过的字段（W10 票 03 升级兼容）。
 *
 * 升级前保存的公开地址可能以 /v1、/api 结尾；基线非法但用户没改它时，不能因为
 * 未提交的旧值拦住内网/管理地址保存。保存请求也只提交脏字段，服务端只校验提交
 * 的键，因此这里与提交范围保持一致。
 */
export function connectionAddressErrors(
  values: ConnectionAddressValues,
  dirtyFields: ReadonlySet<ConnectionAddressKey>,
): Record<ConnectionAddressKey, string | null> {
  const errors = {} as Record<ConnectionAddressKey, string | null>;
  for (const key of CONNECTION_ADDRESS_KEYS) {
    errors[key] = dirtyFields.has(key) ? ADDRESS_VALIDATORS[key](values[key]) : null;
  }
  return errors;
}
