import type {
  OidcBindingsOut,
  OidcBindStartOut,
  OidcSettingsIn,
  OidcSettingsOut,
  OidcStatusOut,
  OidcTestIn,
  OidcTestOut,
} from "@/generated/contract";

import type { OperationOptions } from "../types";

/**
 * OIDC（Casdoor / 标准 OpenID Connect）操作：运营配置、公开启用状态与个人绑定。
 *
 * 登录入口 GET /api/v1/auth/oidc/login 是浏览器顶层跳转，不放进 typed operations
 * 以免被误用为 fetch；跳转 URL 由 lib/oidc 的 oidcLoginUrl(API_BASE) 统一拼接。
 */
export interface OidcOperations {
  /** GET /api/v1/auth/oidc/status：公开，仅返回登录页是否显示 Casdoor 入口。 */
  status(options?: OperationOptions): Promise<OidcStatusOut>;
  /** GET /api/v1/settings/oidc：运营配置；客户端密钥永不回显，只有 has_client_secret。 */
  getSettings(options?: OperationOptions): Promise<OidcSettingsOut>;
  /** PUT /api/v1/settings/oidc：client_secret 留空/不发表示沿用已存密钥；启用前需当前配置测试通过。 */
  saveSettings(body: OidcSettingsIn): Promise<OidcSettingsOut>;
  /** POST /api/v1/settings/oidc/test：按草稿拉取 Discovery 并验证 JWKS；业务失败通常仍是 200 + ok=false。 */
  testSettings(body: OidcTestIn): Promise<OidcTestOut>;
  /** GET /api/v1/auth/oidc/bindings：当前登录用户自己的外部身份绑定列表。 */
  getBindings(options?: OperationOptions): Promise<OidcBindingsOut>;
  /** POST /api/v1/auth/oidc/bind/start：返回 IdP 授权地址并同时种下事务 Cookie；调用方随后顶层跳转。 */
  startBind(): Promise<OidcBindStartOut>;
}
