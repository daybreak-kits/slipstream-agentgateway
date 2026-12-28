import type { AuthUserOut } from "@/generated/contract";

import type { OperationOptions } from "../types";

/** 登录响应里 user 的形状（permissions 由 RBAC 填充）。 */
export type AdminIdentity = AuthUserOut;

export type LoginOutcome = { kind: "ok"; user: AdminIdentity } | { kind: "error"; message: string };

/**
 * 控制台会话操作：登录/退出。
 *
 * 登录失败是业务结果（页面展示文案）而非抛错。当前身份不在这里：票 66 起随
 * 启动接口 GET /api/v1/bootstrap 一次带回（见 operations/bootstrap.ts），
 * 壳层不再单独发 auth/me。票 198：loginNotice 操作已随登录页顶部单槽位
 * 一并删除；后端接口保留，供运维与自动化脚本直连。
 */
export interface AuthOperations {
  /** 账号密码登录；options 可传外部取消 signal 或覆盖超时（默认 30 秒）。 */
  login(username: string, password: string, options?: OperationOptions): Promise<LoginOutcome>;
  /** 撤销服务端会话；只有服务端明确成功才 resolve，失败/超时/断网抛出 ApiError。 */
  logout(options?: OperationOptions): Promise<void>;
}
