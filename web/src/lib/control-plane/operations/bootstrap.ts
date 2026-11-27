import type { ConfigRevisionOut } from "@/generated/contract";
import type { UserPreferences } from "@/types";

import type { AdminIdentity } from "./auth";
import type { GatewayRuntime } from "./system";
import type { OperationOptions } from "../types";

/**
 * 启动接口（W10 票 66 丙-3）：GET /api/v1/bootstrap。
 *
 * 打开界面时壳层只发这一个请求，形状与既有四个读取一一对应（见
 * api/src/l06_api/routers_bootstrap.py）：
 *
 * - user ← GET /auth/me（身份 + 权限 + 会话到期时间）；
 * - preferences ← GET /auth/preferences（票 63 起只有主题）；
 * - gateway ← GET /gateway/runtime（运行态，配置判定在 config_state 里）；
 * - config.latest_revision ← 最新一条配置版本（没有 config:read 或从未下发时 null）；
 * - backend.version ← 系统状态页报的同一个后端版本常量。
 * - report_currency ← 设置行的报表币种（W10 票 68：全站金额符号的唯一来源）。
 *
 * 聚合只省请求，不改变任何一条事实的来源：页面要的仍是同一份数据。
 */
/** 启动接口的 user：与登录响应同一份身份，外加「后端是否关闭了登录」。 */
export type BootstrapUser = AdminIdentity & { auth_disabled: boolean };

export interface BootstrapPayload {
  user: BootstrapUser;
  preferences: UserPreferences;
  gateway: GatewayRuntime;
  config: { latest_revision: ConfigRevisionOut | null };
  backend: { version: string };
  /** 报表币种（大写代码，运营设置里可改）。全站金额符号跟随它。 */
  report_currency: string;
}

export interface BootstrapOperations {
  /** 未登录（401/403）返回 null，与 auth.me 同一语义；其余失败照常抛出。 */
  load(options?: OperationOptions): Promise<BootstrapPayload | null>;
}
