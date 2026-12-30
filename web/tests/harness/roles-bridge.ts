/** Test-only roles facade used by the real RolesTab/RoleDrawer browser fixture. */
import { controlPlane } from "./control-plane-bridge";

export type { PermissionGroup, RoleDefinition } from "../../src/lib/roles";

export const ROLES_QUERY_KEY = ["roles"] as const;

export function defaultNewRolePermissions(
  groups: Array<{ permissions: Array<{ key: string; default_for_new_role: boolean }> }>,
): string[] {
  const keys = new Set<string>();
  for (const group of groups) {
    for (const entry of group.permissions) {
      if (entry.default_for_new_role) keys.add(entry.key);
    }
  }
  return [...keys].sort();
}

export function fetchPermissionGroups() {
  return controlPlane.roles.permissions();
}

export async function fetchRoles() {
  const page = (await controlPlane.roles.list()) as { items: unknown[] };
  return page.items;
}

export function updateRole(id: string, input: unknown) {
  return controlPlane.roles.update(id, input);
}

export function deleteRole(id: string) {
  return controlPlane.roles.remove(id);
}
