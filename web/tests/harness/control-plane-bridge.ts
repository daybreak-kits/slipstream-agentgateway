/** Test-only control-plane bridge. All network-shaped methods delegate to the browser fixture. */
export const API_BASE = "";
export const API_BASE_LABEL = "MCP review fixture";

type ReviewApi = { call(method: string, args: unknown[]): Promise<unknown> };
const getApi = () => (globalThis as unknown as { __mcpReviewApi: ReviewApi }).__mcpReviewApi;
function bridge<T extends object>(): T {
  return new Proxy({} as T, {
    get(_target, property) {
      return (...args: unknown[]) => getApi().call(String(property), args);
    },
  });
}
export const controlPlane = {
  mcp: bridge<Record<string, (...args: unknown[]) => Promise<unknown>>>(),
  roles: bridge<Record<string, (...args: unknown[]) => Promise<unknown>>>(),
};
