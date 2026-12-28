import { controlPlane } from "./control-plane";

/**
 * 控制台会话的页面级门面：实现归 control-plane 的 auth 域（W4 票04）。
 *
 * 票 66 丙-3：当前身份不再走 GET /api/v1/auth/me，而是随启动接口
 * GET /api/v1/bootstrap 一次带回（见 lib/bootstrap.ts 与 lib/permissions.ts），
 * 所以这里只剩登录与退出两个动作。票 198：登录提示的前端调用层（查询、
 * 请求函数与查询键）已删除；后端接口 GET /api/v1/auth/login-notice 保留，
 * 供运维与自动化脚本直连。
 */
export type { AdminIdentity, LoginOutcome } from "./control-plane/operations/auth";

import type { LoginOutcome } from "./control-plane/operations/auth";

/** 账号密码登录：成功后后端设置 httpOnly 会话 cookie，前端不再持有 token。 */
export function loginAdmin(
  username: string,
  password: string,
  options?: import("./control-plane/types").OperationOptions,
): Promise<LoginOutcome> {
  return controlPlane.auth.login(username, password, options);
}

/** 退出登录：撤销服务端会话并清除 cookie；只有服务端明确成功才 resolve，失败由调用方保持登录并提示重试。 */
export function logoutAdmin(
  options?: import("./control-plane/types").OperationOptions,
): Promise<void> {
  return controlPlane.auth.logout(options);
}
