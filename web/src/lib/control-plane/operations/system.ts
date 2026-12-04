/**
 * 系统状态域的 typed operations（W4 票04、票60）：运行态、每日自检、后台任务、
 * 日志回流与手动拉取。
 *
 * 字段形状来自已合并的后端 GET /api/v1/system-status 与
 * GET /api/v1/gateway/runtime（routers_meta / runtime_status）。
 */

import type {
  BootstrapGatewayOut,
  GatewayRuntimeOut,
  JobOut,
  JobRunOut,
  StartupCheckOut,
  StartupOut,
  SystemNoticeOut,
  SystemStatusOut,
  UsagePullOut,
  UsagePullResultOut,
} from "@/generated/contract";

import type { OperationOptions } from "../types";

/** GET /api/v1/system-status 的单条提醒。 */
export type SystemStatusNotice = SystemNoticeOut;

/** 基座网关管理接口的探测结果（GET /api/v1/gateway/runtime 与 system-status 共用的基础块）。 */
export type GatewayRuntime = BootstrapGatewayOut;

/**
 * GET /api/v1/gateway/runtime 的完整响应：在基础探测结果上多出部署细节。
 *
 * 适配器名、IR 版本与基座网关端口原本随免登录的 /api/v1/health 出去，W7 乙-1（票 74）
 * 挪到这里（字段名不变）；system-status 里内嵌的 runtime 块不含这三项。
 */
export type GatewayRuntimeDetail = GatewayRuntimeOut;

/** 启动自检的单条结果。 */
export type StartupCheck = StartupCheckOut;

/** 进程启动时的检查报告；非启动流程为 null。 */
export type StartupStatus = StartupOut;

/** 后台任务最近一次运行记录（runner 最多保留 50 条）。 */
export type JobRun = JobRunOut;

/** 后台任务状态。 */
export type JobStatus = JobOut;

/** 使用日志回流状态。 */
export type UsagePullStatus = UsagePullOut;

/** GET /api/v1/system-status 的载荷（后端 routers_meta）。 */
export type SystemStatus = SystemStatusOut;

/** POST /api/v1/usage/pull：手动立即拉取一次使用日志。 */
export type UsagePullResult = UsagePullResultOut;

export interface SystemOperations {
  /** GET /api/v1/system-status */
  status(options?: OperationOptions): Promise<SystemStatus>;
  /** GET /api/v1/gateway/runtime：顶栏两个状态只读这一份探测结果。 */
  runtime(options?: OperationOptions): Promise<GatewayRuntimeDetail>;
  /** POST /api/v1/usage/pull（权限 logs:pull）：离线时 skipped=true 且 reason 非空。 */
  pullUsage(options?: OperationOptions): Promise<UsagePullResult>;
}
