/** Test-only bootstrap permissions for the real MCP and Roles page components. */
const granted = new Set(["mcp:manage", "roles:read", "roles:write", "users:read"]);
const admin = {
  me: null,
  permissions: [...granted],
  can: (permission: string) => granted.has(permission),
  canAny: (...permissions: string[]) => permissions.some((permission) => granted.has(permission)),
  isPending: false,
  isError: false,
  isRetrying: false,
  retry: () => {},
};
export function usePermissions() {
  return admin;
}
