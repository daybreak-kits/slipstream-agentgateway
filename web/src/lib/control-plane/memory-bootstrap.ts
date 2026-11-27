/** 启动接口的内存实现：与 HTTP 适配器给同一份形状，离线演示也走一次「首屏请求」。 */

import { clone } from "./memory-adapter";
import { configRevisions, mockLoggedIn, mockPreferences, mockSession } from "./memory/fixtures";
import { createMemorySystem } from "./memory-system";
import type { AdminIdentity } from "./operations/auth";
import type { BootstrapOperations, BootstrapPayload } from "./operations/bootstrap";

export function createMemoryBootstrap(): BootstrapOperations {
  return {
    load: async (): Promise<BootstrapPayload | null> => {
      if (!mockLoggedIn) return null;
      const system = createMemorySystem();
      return {
        // 内存会话没有「后端关掉登录」这回事，auth_disabled 恒为 false。
        user: { ...(clone(mockSession) as AdminIdentity), auth_disabled: false },
        preferences: clone(mockPreferences),
        gateway: await system.runtime(),
        // 演示数据里最新一条就是数组头部（与 HTTP 适配器同样的「新→旧」约定）。
        config: { latest_revision: configRevisions[0] ? clone(configRevisions[0]) : null },
        backend: { version: "mock" },
        // 演示数据的报表币种跟内存设置行一致（美元，汇率分区可改）。
        report_currency: "USD",
      };
    },
  };
}
