/** 运行态轮询（W4 票60 乙-3/乙-4/乙-6）：顶栏与系统状态 15 秒，日志页只读回流状态 60 秒。 */

import { useQuery } from "@tanstack/react-query";

import { useBootstrap } from "@/lib/bootstrap";
import { controlPlane } from "@/lib/control-plane";
import { queryOptions, type PollCadence } from "@/lib/query-options";

export const GATEWAY_RUNTIME_QUERY_KEY = ["gateway-runtime"] as const;
export const SYSTEM_STATUS_QUERY_KEY = ["system-status"] as const;

export function useGatewayRuntime() {
  const bootstrap = useBootstrap();
  return useQuery({
    queryKey: GATEWAY_RUNTIME_QUERY_KEY,
    queryFn: ({ signal }) => controlPlane.system.runtime({ signal }),
    // 票面要求 15 秒刷新基座网关状态；缓存与间隔都取自 query-options 的运行态档。
    ...queryOptions.poll("fast"),
    // 票 66：启动接口已经带回同一份运行态（同一份 runtime_status），首屏不再发第二次
    // 请求；这份数据算「刚取的」，之后按 15 秒轮询接手。
    initialData: bootstrap.data?.gateway,
    initialDataUpdatedAt: bootstrap.dataUpdatedAt,
  });
}

/** GET /api/v1/system-status；系统状态分区 15 秒刷新，日志页只读回流状态可放宽到 60 秒。 */
export function useSystemStatus(cadence: PollCadence = "fast") {
  return useQuery({
    queryKey: SYSTEM_STATUS_QUERY_KEY,
    queryFn: ({ signal }) => controlPlane.system.status({ signal }),
    ...queryOptions.poll(cadence),
  });
}
