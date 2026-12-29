import { QueryClient } from "@tanstack/react-query";

import { QUERY_DEFAULTS } from "./query-options";
import { queryRetry } from "./query-retry";

/** 全应用唯一的 QueryClient；服务端事实只存在这一个缓存里（ARC-05）。 */
export const queryClient = new QueryClient({
  defaultOptions: { queries: { ...QUERY_DEFAULTS, retry: queryRetry } },
});
