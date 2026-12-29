/**
 * 报表币种（ARC-05）：全站金额符号只认启动查询里的 report_currency。
 *
 * 格式化点有几十处（表格单元格、图表 tooltip、提示文案），不把函数改成 hooks；
 * 默认币种直接读取唯一的 QueryClient 中 GET /api/v1/bootstrap 的缓存，不另存模块副本。
 * 保存成功后只更新同一个缓存，再让报表查询重取；保存失败不写缓存。
 */

import type { BootstrapOut, SettingsSavedOut } from "@/generated/contract";

import { BOOTSTRAP_QUERY_KEY } from "./bootstrap";
import { queryClient } from "./query-client";

/** 后端设置行的默认报表币种。 */
export const DEFAULT_REPORT_CURRENCY = "USD";

export function normalizeReportCurrency(code: string | null | undefined): string {
  return (code ?? "").trim().toUpperCase() || DEFAULT_REPORT_CURRENCY;
}

/** 当前报表币种（大写代码）：直接读 bootstrap 缓存，不保留模块级镜像。 */
export function reportCurrency(): string {
  const bootstrap = queryClient.getQueryData<BootstrapOut | null>(BOOTSTRAP_QUERY_KEY);
  return normalizeReportCurrency(bootstrap?.report_currency);
}

/** 保存成功响应里的币种；未提交该键时返回 undefined。 */
export function savedReportCurrency(
  saved: Pick<SettingsSavedOut, "items" | "values">,
  submitted: Record<string, string>,
): string | undefined {
  if (submitted.report_currency === undefined) return undefined;
  return (
    saved.values.report_currency ??
    saved.items.find((item) => item.key === "report_currency")?.value ??
    submitted.report_currency
  );
}

/** 保存成功后原地更新 bootstrap 缓存；没有已加载的启动数据时不伪造服务端事实。 */
export function commitReportCurrency(code: string): void {
  const next = normalizeReportCurrency(code);
  queryClient.setQueryData<BootstrapOut | null>(BOOTSTRAP_QUERY_KEY, (current) =>
    current ? { ...current, report_currency: next } : current,
  );
}
