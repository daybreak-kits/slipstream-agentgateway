import type {
  PermissionEntryOut,
  PermissionGroupOut,
  RoleCreate,
  RoleListOut,
  RoleOut,
  RolePatch,
} from "@/generated/contract";

import type { ListQuery, OperationOptions } from "../types";

/** 权限项：key 为 resource:action；分组由所属 PermissionGroup 给出。 */
export type PermissionEntry = PermissionEntryOut;

export type PermissionGroup = PermissionGroupOut;

/** 角色（admin_roles）：builtin 角色不可删除，all_permissions 角色永远拥有全部权限。 */
export type RoleDefinition = RoleOut;

/** 角色管理（ADR-023 #4）操作；内置角色的权限/删除约束由适配器执行。 */
export interface RolesOperations {
  /** GET /api/v1/roles：内置角色在前，自定义角色在后（后端不分页，只回 items/total）。 */
  list(query?: ListQuery, options?: OperationOptions): Promise<RoleListOut>;
  /** GET /api/v1/permissions：分组权限注册表。 */
  permissions(options?: OperationOptions): Promise<PermissionGroup[]>;
  /** POST /api/v1/roles：创建自定义角色。 */
  create(body: RoleCreate): Promise<RoleDefinition>;
  /** PATCH /api/v1/roles/{id}：改名/描述/权限（内置角色权限不可改）。 */
  update(id: string, body: RolePatch): Promise<RoleDefinition>;
  /** DELETE /api/v1/roles/{id}：内置或有成员的角色不可删。 */
  remove(id: string): Promise<void>;
}
