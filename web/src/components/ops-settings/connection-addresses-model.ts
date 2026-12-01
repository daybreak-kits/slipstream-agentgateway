import type { SettingsAddressItem } from "@/lib/control-plane/operations/settings";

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

/** 生效值展示：空生效值按来源解释成“跟随浏览器/未启用”。 */
export function addressEffectiveLabel(item: SettingsAddressItem | undefined): string {
  if (!item) return "读取中…";
  // 管理接口的具体绑定地址是部署事实，快照不返回它，页面也不展示。
  if (item.source === "bind") return "由部署绑定决定（地址不展示）";
  if (item.effective) return item.effective;
  if (item.source === "browser") return "跟随浏览器";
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
