import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useMemo,
  type ReactNode,
} from "react";

import type { BootstrapUser } from "./control-plane/operations/bootstrap";
import { useBootstrap } from "./bootstrap";

export interface PermissionApi {
  me: BootstrapUser | null | undefined;
  permissions: readonly string[];
  can: (permission: string) => boolean;
  canAny: (...permissions: string[]) => boolean;
  isPending: boolean;
  /** 启动接口本身失败（网络/5xx）：与「未登录」分开处理，不跳登录页（票 145）。 */
  isError: boolean;
  /** 错误态里点过重试、请求还在途中（按钮显示进行中）。 */
  isRetrying: boolean;
  retry: () => void;
}

const NO_PERMISSIONS: PermissionApi = {
  me: undefined,
  permissions: [],
  can: () => false,
  canAny: () => false,
  isPending: true,
  isError: false,
  isRetrying: false,
  retry: () => {},
};

const PermissionsContext = createContext<PermissionApi>(NO_PERMISSIONS);

/**
 * 全站唯一的身份/权限订阅点（W10 票 66 丙-3）：数据来自启动接口
 * GET /api/v1/bootstrap，挂一次 Provider，27+ 个消费方走 context——
 * 权限只算一次、回调引用稳定，不会各自 useQuery 造成全树重渲染。
 */
export function PermissionsProvider({ children }: { children: ReactNode }) {
  const bootstrap = useBootstrap();
  const me = bootstrap.data?.user ?? null;
  const permissions = me?.permissions ?? EMPTY_PERMISSIONS;
  const can = useCallback((permission: string) => permissions.includes(permission), [permissions]);
  const canAny = useCallback(
    (...items: string[]) => items.some((permission) => permissions.includes(permission)),
    [permissions],
  );
  const retry = useCallback(() => {
    void bootstrap.refetch();
  }, [bootstrap.refetch]);
  const value = useMemo<PermissionApi>(
    () => ({
      me,
      permissions,
      can,
      canAny,
      isPending: bootstrap.isPending,
      isError: bootstrap.isError,
      // 失败后重试时 status 仍是 error，只有 isFetching 会变：用它表达「重试中」。
      isRetrying: bootstrap.isFetching && !bootstrap.isPending,
      retry,
    }),
    [me, permissions, can, canAny, bootstrap.isPending, bootstrap.isError, bootstrap.isFetching, retry],
  );
  // 本文件是 .ts（无 JSX 运行时），Provider 用 createElement 等价表达
  return createElement(PermissionsContext.Provider, { value }, children);
}

const EMPTY_PERMISSIONS: readonly string[] = [];

/** 启动接口的 user.permissions 是唯一真源；后端已按角色展开为 resource:action 列表。 */
export function usePermissions(): PermissionApi {
  return useContext(PermissionsContext);
}
