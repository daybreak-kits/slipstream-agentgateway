import type { AuthUserOut, LoginNoticeOut } from "@/generated/contract";

/** 登录响应里 user 的形状（permissions 由 RBAC 填充）。 */
export type AdminIdentity = AuthUserOut;

export type LoginOutcome = { kind: "ok"; user: AdminIdentity } | { kind: "error"; message: string };

/**
 * 控制台会话操作：登录/退出。
 *
 * 登录失败是业务结果（页面展示文案）而非抛错。当前身份不在这里：票 66 起随
 * 启动接口 GET /api/v1/bootstrap 一次带回（见 operations/bootstrap.ts），
 * 壳层不再单独发 auth/me。
 */
export interface AuthOperations {
  login(username: string, password: string): Promise<LoginOutcome>;
  logout(): Promise<void>;
  /**
   * 登录页的免登录提示（票 150）：管理员是否仍在用出厂默认口令。
   * 只回一布尔，不夹带口令值或账号名。
   */
  loginNotice(): Promise<LoginNoticeOut>;
}
