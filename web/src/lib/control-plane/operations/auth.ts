/** 登录响应里 user 的形状（permissions 由 RBAC 填充）。 */
export interface AdminIdentity {
  id: string;
  username: string;
  name: string;
  role: string;
  status: string;
  permissions: string[];
  expires_at?: string;
}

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
}
