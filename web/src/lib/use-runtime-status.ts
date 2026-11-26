/** 运行态轮询（W4 票60 乙-3/乙-4/乙-6）：顶栏 15 秒、系统状态 15 秒、日志页 60 秒。 */

import { useQuery } from "@tanstack/react-query";

import { controlPlane } from "@/lib/control-plane";

export const GATEWAY_RUNTIME_QUERY_KEY = ["gateway-runtime"] as const;
export const SYSTEM_STATUS_QUERY_KEY = ["system-status"] as const;

export function useGatewayRuntime() {
  return useQuery({
    queryKey: GATEWAY_RUNTIME_QUERY_KEY,
    queryFn: ({ signal }) => controlPlane.system.runtime({ signal }),
    // 票面要求 15 秒刷新：不用全局 staleTime 的 15 秒兜底，显式写死轮询间隔。
    refetchInterval: 15_000,
    staleTime: 10_000,
  });
}

/** GET /api/v1/system-status；系统状态分区 15 秒刷新，日志页只读回流状态可放宽到 60 秒。 */
export function useSystemStatus(refetchInterval = 15_000) {
  return useQuery({
    queryKey: SYSTEM_STATUS_QUERY_KEY,
    queryFn: ({ signal }) => controlPlane.system.status({ signal }),
    refetchInterval,
    staleTime: 10_000,
  });
}
