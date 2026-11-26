/**
 * 首装清单状态的内存实现（票 64 乙-1）：离线演示也走同一套判定。
 *
 * 事实取自 fixtures 的真实数量（上游、导入的模型、有效密钥、演示日志），
 * 默认口令按演示账号口径为「不是默认口令」；客户只拿自己的密钥与请求。
 */

import * as fixtures from "./memory/fixtures";
import type { OnboardingOperations, OnboardingStatus } from "./operations/onboarding";

export function createMemoryOnboarding(): OnboardingOperations {
  return {
    status: async (): Promise<OnboardingStatus> => {
      const session = fixtures.mockSession;
      const isAdmin = session.role === "admin";
      const canReadUpstreams = session.permissions.includes("upstreams:read");
      const canReadModels = session.permissions.includes("upstream_models:read");
      return {
        is_admin: isAdmin,
        default_password: isAdmin ? false : null,
        upstreams_total: canReadUpstreams ? fixtures.upstreams.length : 0,
        upstreams_enabled: canReadUpstreams
          ? fixtures.upstreams.filter((row) => row.enabled).length
          : 0,
        imported_models_total: canReadModels ? fixtures.upstreamModels.length : 0,
        balance_ok: true,
        active_keys: fixtures.clientKeys.filter((key) => key.status === "active").length,
        has_requests: fixtures.mockLogs.length > 0,
      };
    },
  };
}
