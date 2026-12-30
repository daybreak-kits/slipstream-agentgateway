/** Test-only bootstrap permission for the real MCP page component. */
const admin = {
  me: null,
  permissions: ["mcp:manage"],
  can: (permission: string) => permission === "mcp:manage",
  canAny: (...permissions: string[]) => permissions.includes("mcp:manage"),
  isPending: false,
  isError: false,
  isRetrying: false,
  retry: () => {},
};
export function usePermissions() {
  return admin;
}
