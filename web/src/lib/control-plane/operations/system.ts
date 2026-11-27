/**
 * 系统状态域的 typed operations（W4 票04、票60）：运行态、每日自检、后台任务、
 * 日志回流与手动拉取。
 *
 * 字段形状来自已合并的后端 GET /api/v1/system-status 与
 * GET /api/v1/gateway/runtime（routers_meta / runtime_status）。
 */

import type { OperationOptions } from "../types";

/** GET /api/v1/system-status 的单条提醒。 */
export interface SystemStatusNotice {
  check: string;
  title: string;
  detail: string;
  notified_at_ms: number;
  notified_at: string;
}

/** 基座网关管理接口的探测结果（GET /api/v1/gateway/runtime 与 system-status 共用的基础块）。 */
export interface GatewayRuntime {
  admin_enabled: boolean;
  online: boolean;
  version: string;
  synchronized: boolean;
  last_error: string;
  checked_at_ms: number | null;
  checked_at: string | null;
  config_state: "ok" | "abnormal" | "unknown";
  config_state_label: string;
  last_apply_confirmed: boolean | null;
  last_attempt_push_at_ms: number | null;
  last_attempt_push_at: string | null;
}

/**
 * GET /api/v1/gateway/runtime 的完整响应：在基础探测结果上多出部署细节。
 *
 * 适配器名、IR 版本与基座网关端口原本随免登录的 /api/v1/health 出去，W7 乙-1（票 74）
 * 挪到这里（字段名不变）；system-status 里内嵌的 runtime 块不含这三项。
 */
export interface GatewayRuntimeDetail extends GatewayRuntime {
  adapter: string;
  ir_version: string;
  data_plane_port: number;
}

/** 启动自检的单条结果。 */
export interface StartupCheck {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

/** 进程启动时的检查报告；非启动流程为 null。 */
export interface StartupStatus {
  refused: boolean;
  necessary: StartupCheck[];
  degraded: StartupCheck[];
  necessary_ok: boolean;
}

/** 后台任务最近一次运行记录（runner 最多保留 50 条）。 */
export interface JobRun {
  started_at_ms: number;
  finished_at_ms: number;
  duration_ms: number;
  ok: boolean;
  skipped: boolean;
  summary: string;
  error?: string | null;
}

/** 后台任务状态。 */
export interface JobStatus {
  job: string;
  label: string;
  last_run_at_ms: number | null;
  last_run_at: string | null;
  last_status: "ok" | "error" | "skipped" | "";
  consecutive_failures: number;
  next_run_at_ms: number | null;
  next_run_at: string | null;
  recent_runs: JobRun[];
}

/** 使用日志回流状态。 */
export interface UsagePullStatus {
  last_success_at_ms: number | null;
  last_success_at: string | null;
  last_status: string;
  last_run_at_ms: number | null;
  last_run_at: string | null;
  interval_seconds: number;
  next_run_at_ms: number | null;
  next_run_at: string | null;
}

/** GET /api/v1/system-status 的载荷（后端 routers_meta，纯 dict 无契约模型）。 */
export interface SystemStatus {
  checked_at: string;
  backend_version: string;
  checks: Record<string, { status: string; detail?: string }>;
  notices: SystemStatusNotice[];
  runtime: GatewayRuntime;
  startup: StartupStatus | null;
  jobs: JobStatus[];
  usage_pull: UsagePullStatus;
}

/** POST /api/v1/usage/pull：手动立即拉取一次使用日志。 */
export interface UsagePullResult {
  added: number;
  skipped: boolean;
  reason: string;
  pulled_at_ms: number;
  pulled_at: string;
  last_success_at_ms: number | null;
  last_success_at: string | null;
}

export interface SystemOperations {
  /** GET /api/v1/system-status */
  status(options?: OperationOptions): Promise<SystemStatus>;
  /** GET /api/v1/gateway/runtime：顶栏两个状态只读这一份探测结果。 */
  runtime(options?: OperationOptions): Promise<GatewayRuntimeDetail>;
  /** POST /api/v1/usage/pull（权限 logs:pull）：离线时 skipped=true 且 reason 非空。 */
  pullUsage(options?: OperationOptions): Promise<UsagePullResult>;
}
