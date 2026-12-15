import { controlPlane } from "./control-plane";

/**
 * 控制台会话的页面级门面：实现归 control-plane 的 auth 域（W4 票04）。
 *
 * 票 66 丙-3：当前身份不再走 GET /api/v1/auth/me，而是随启动接口
 * GET /api/v1/bootstrap 一次带回（见 lib/bootstrap.ts 与 lib/permissions.ts），
 * 所以这里只剩登录与退出两个动作。
 */
export type { AdminIdentity, LoginOutcome } from "./control-plane/operations/auth";

import type { LoginOutcome } from "./control-plane/operations/auth";

/** 登录页的免登录提示（票 150）：管理员是否仍在用出厂默认口令。 */
export const LOGIN_NOTICE_QUERY_KEY = ["auth", "login-notice"] as const;

export async function fetchLoginNotice(): Promise<{ default_password: boolean }> {
  return controlPlane.auth.loginNotice();
}

/** 账号密码登录：成功后后端设置 httpOnly 会话 cookie，前端不再持有 token。 */
export function loginAdmin(username: string, password: string): Promise<LoginOutcome> {
  return controlPlane.auth.login(username, password);
}

/** 退出登录：撤销服务端会话并清除 cookie；失败也不阻塞前端退出。 */
export function logoutAdmin(): Promise<void> {
  return controlPlane.auth.logout();
}
