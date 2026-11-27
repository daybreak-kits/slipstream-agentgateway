/**
 * 启动查询（W10 票 66 丙-3）：打开界面时壳层唯一的一次首屏读取。
 *
 * 以前壳层要发四个请求（auth/me、auth/preferences、config/revisions?limit=1、
 * gateway/runtime），每个都各读一遍同一批事实。现在一次 GET /api/v1/bootstrap
 * 拿全：当前用户与权限、主题、网关运行态（含配置判定）、最新配置版本、后端版本。
 *
 * 页面不各自再取一遍：身份与权限走 PermissionsProvider（lib/permissions.ts），
 * 主题走 lib/settings-ia 的 usePreferencesSync，运行态走 lib/use-runtime-status
 * （用这份数据做 initialData，首屏不发第二次请求）。
 */

import { useQuery } from "@tanstack/react-query";

import { controlPlane } from "@/lib/control-plane";
import { queryOptions } from "@/lib/query-options";

/** 启动数据的 React Query key；登录/退出/改资料后要让它重取。 */
export const BOOTSTRAP_QUERY_KEY = ["bootstrap"] as const;

/**
 * 启动查询的唯一选项。
 *
 * 未登录（401/403）返回 null 是业务结果，不重试也不进错误区（登录页靠它判断
 * 「已经登录了就直接进主页」）；网络/5xx 按全站重试策略处理。
 */
export function bootstrapQueryOptions() {
  return {
    queryKey: BOOTSTRAP_QUERY_KEY,
    queryFn: () => controlPlane.bootstrap.load(),
    ...queryOptions.detail(),
    retry: false,
  };
}

export function useBootstrap() {
  return useQuery(bootstrapQueryOptions());
}
