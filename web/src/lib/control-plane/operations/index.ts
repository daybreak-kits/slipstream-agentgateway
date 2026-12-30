/** ControlPlane：按领域组合 typed operations 的聚合接口（页面只依赖这个形状）。 */

import type { AuditsOperations } from "./audits";
import type { AuthOperations } from "./auth";
import type { BootstrapOperations } from "./bootstrap";
import type { ClientKeysOperations } from "./client-keys";
import type { ConfigOperations } from "./config";
import type { GovernanceOperations } from "./governance";
import type { PlaygroundOperations } from "./playground";
import type { PricesOperations } from "./prices";
import type { LogsOperations } from "./logs";
import type { McpOperations } from "./mcp";
import type { McpUpstreamOperations } from "./mcp-upstreams";
import type { ModelsOperations } from "./models";
import type { NotificationsOperations } from "./notifications";
import type { OidcOperations } from "./oidc";
import type { OnboardingOperations } from "./onboarding";
import type { RolesOperations } from "./roles";
import type { SettingsOperations } from "./settings";
import type { SystemOperations } from "./system";
import type { ReportsOperations } from "./reports";
import type { UpstreamsOperations } from "./upstreams";
import type { UsersOperations } from "./users";

export interface ControlPlane {
  upstreams: UpstreamsOperations;
  models: ModelsOperations;
  reports: ReportsOperations;
  logs: LogsOperations;
  users: UsersOperations;
  clientKeys: ClientKeysOperations;
  roles: RolesOperations;
  auth: AuthOperations;
  /** 首屏一次性事实（票 66）：壳层、顶栏、全局状态都从这里取。 */
  bootstrap: BootstrapOperations;
  settings: SettingsOperations;
  config: ConfigOperations;
  governance: GovernanceOperations;
  /** Managed MCP admin catalog and disabled drafts (ticket 03); independent of policies. */
  mcp: McpOperations;
  /** Admin-configured HTTP / stdio MCP upstreams (the ordinary /mcp-services surface). */
  mcpUpstreams: McpUpstreamOperations;
  prices: PricesOperations;
  audits: AuditsOperations;
  playground: PlaygroundOperations;
  system: SystemOperations;
  notifications: NotificationsOperations;
  onboarding: OnboardingOperations;
  oidc: OidcOperations;
}
