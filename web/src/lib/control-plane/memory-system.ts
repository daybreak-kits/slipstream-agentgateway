/** 系统状态域的内存实现：离线演示也呈现同一套字段，方便走通顶栏与系统状态分区。 */

import * as fixtures from "./memory/fixtures";
import { clone } from "./memory-adapter";
import type {
  GatewayRuntimeDetail,
  JobStatus,
  StartupStatus,
  SystemOperations,
  SystemStatus,
  UsagePullResult,
  UsagePullStatus,
} from "./operations/system";

let lastPullAtMs = Date.now() - 90_000;

function runtime(): GatewayRuntimeDetail {
  const now = Date.now();
  return {
    admin_enabled: true,
    online: true,
    version: String(fixtures.MOCK_VERSION),
    synchronized: true,
    last_error: "",
    checked_at_ms: now,
    checked_at: new Date(now).toISOString(),
    config_state: "ok",
    config_state_label: "已同步",
    last_apply_confirmed: true,
    last_attempt_push_at_ms: now - 30_000,
    last_attempt_push_at: new Date(now - 30_000).toISOString(),
    // 原免登录 health 的部署细节（票 74），与真实适配器同一套键名。
    adapter: "agentgateway",
    ir_version: "v2",
    data_plane_port: 3600,
  };
}

function usagePull(): UsagePullStatus {
  return {
    last_success_at_ms: lastPullAtMs,
    last_success_at: new Date(lastPullAtMs).toISOString(),
    last_status: "ok",
    last_run_at_ms: lastPullAtMs,
    last_run_at: new Date(lastPullAtMs).toISOString(),
    interval_seconds: 10,
    next_run_at_ms: lastPullAtMs + 60_000,
    next_run_at: new Date(lastPullAtMs + 60_000).toISOString(),
  };
}

function jobs(): JobStatus[] {
  const now = Date.now();
  return [
    {
      job: "usage_pull",
      label: "使用日志回流",
      last_run_at_ms: lastPullAtMs,
      last_run_at: new Date(lastPullAtMs).toISOString(),
      last_status: "ok",
      consecutive_failures: 0,
      next_run_at_ms: lastPullAtMs + 60_000,
      next_run_at: new Date(lastPullAtMs + 60_000).toISOString(),
      recent_runs: [
        {
          started_at_ms: lastPullAtMs - 120,
          finished_at_ms: lastPullAtMs,
          duration_ms: 120,
          ok: true,
          skipped: false,
          summary: "演示模式：拉到 0 条",
          error: "",
          manual: false,
        },
      ],
    },
    {
      job: "daily_status",
      label: "每日状态检查",
      last_run_at_ms: now - 3_600_000,
      last_run_at: new Date(now - 3_600_000).toISOString(),
      last_status: "skipped",
      consecutive_failures: 0,
      next_run_at_ms: now + 23_000_000,
      next_run_at: new Date(now + 23_000_000).toISOString(),
      recent_runs: [
        {
          started_at_ms: now - 3_600_120,
          finished_at_ms: now - 3_600_000,
          duration_ms: 120,
          ok: false,
          skipped: true,
          summary: "演示模式：未到检查时间",
          error: "",
          manual: false,
        },
      ],
    },
  ];
}

function startup(): StartupStatus {
  return {
    refused: false,
    necessary: [
      { key: "database", label: "数据库连接", ok: true, detail: "演示模式使用内存数据" },
      { key: "version", label: "前端构建版本", ok: true, detail: "与演示后端同源" },
    ],
    degraded: [
      { key: "gateway_admin", label: "基座网关管理接口", ok: true, detail: "已配置演示地址" },
    ],
    necessary_ok: true,
  };
}

export function createMemorySystem(): SystemOperations {
  return {
    status: async () => {
      const payload: SystemStatus = {
        checked_at: new Date().toISOString(),
        backend_version: String(fixtures.MOCK_VERSION),
        checks: {
          config_hash: {
            status: "ok",
            expected: "agentgateway-ir/v2",
            actual: "agentgateway-ir/v2",
            detail: "演示模式：无基座网关配置下发",
          },
          version: {
            status: "ok",
            expected: String(fixtures.MOCK_VERSION),
            actual: String(fixtures.MOCK_VERSION),
            detail: "前端与演示后端同源",
          },
        },
        notices: [],
        runtime: runtime(),
        startup: startup(),
        jobs: jobs(),
        usage_pull: usagePull(),
      };
      return clone(payload);
    },
    runtime: async () => clone(runtime()),
    pullUsage: async () => {
      lastPullAtMs = Date.now();
      const payload: UsagePullResult = {
        added: 0,
        skipped: false,
        reason: "",
        pulled_at_ms: lastPullAtMs,
        pulled_at: new Date(lastPullAtMs).toISOString(),
        last_success_at_ms: lastPullAtMs,
        last_success_at: new Date(lastPullAtMs).toISOString(),
      };
      return clone(payload);
    },
  };
}
