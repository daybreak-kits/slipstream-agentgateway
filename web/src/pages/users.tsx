import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import { useSearchParams } from "react-router-dom";

import { ErrorState } from "@/components/governance/panel";
import { UsersPanel } from "@/components/users/users-panel";
import { controlPlane } from "@/lib/control-plane";
import { usePermissions } from "@/lib/permissions";
import { fetchRoles } from "@/lib/roles";

import { PageHeader } from "@/components/layout/page-header";

const TREE_KEY = ["admin-user-tree"] as const;
const KEYS_KEY = ["admin-api-keys"] as const;
const ROLES_KEY = ["admin-roles"] as const;

/** roles:read 不可用（或列表为空）时的兜底：内置三角色仍是合法的 role 值。 */
const BUILTIN_ROLE_OPTIONS = [
  { key: "admin", name: "管理用户" },
  { key: "customer", name: "客户" },
  { key: "reseller", name: "分销商" },
];

/**
 * 用户管理单页（ADR-019 统一用户表）：原「API 用户 / 控制台账号」双页签合并为
 * 一张列表（树视图/列表切换），数据源维持 GET /api/v1/users/tree；
 * 角色编辑统一走 EditUserDialog；?role=<key> 支持角色预筛选
 * （角色管理页成员数入口跳入；旧 ?tab=console&role= 链接的 tab 参数忽略）。
 */
export function UsersPage() {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const [params, setParams] = useSearchParams();
  const roleFilter = params.get("role");

  const canCreate = can("users:create");
  const canUpdate = can("users:update");
  const canDelete = can("users:delete");
  const canReadLedger = can("ledger:read");
  const canReadKeys = can("apikeys:read");
  // 与旧页一致的启发式：能删用户 ≈ 全局层级（分销商只能看自己的子树）
  const globalScope = canDelete;

  const tree = useQuery({
    queryKey: TREE_KEY,
    queryFn: () => controlPlane.users.tree(),
  });
  // 密钥数后端未在 UserOut 里返回（票 53 回执已记缺口）：按服务端分页取全量再聚合，
  // 不再假设「一页 50 条 = 全部」。
  const apiKeys = useQuery({
    queryKey: [...KEYS_KEY, "all-pages"],
    queryFn: async () => {
      const counts = new Map<string, number>();
      let offset = 0;
      for (;;) {
        const page = await controlPlane.clientKeys.list({
          pageSize: PAGE_SIZE_OPTIONS[PAGE_SIZE_OPTIONS.length - 1],
          offset,
        });
        for (const key of page.items) counts.set(key.user_id, (counts.get(key.user_id) ?? 0) + 1);
        if (page.next_offset === null || page.items.length === 0) break;
        offset = page.next_offset;
      }
      return counts;
    },
    enabled: tree.isSuccess && canReadKeys,
  });
  const roles = useQuery({
    queryKey: ROLES_KEY,
    queryFn: async () => {
      const fetched = await fetchRoles();
      return fetched.map((item) => ({ key: item.key, name: item.name }));
    },
    staleTime: 60_000,
    retry: false,
  });

  const nodes = useMemo(() => tree.data?.nodes ?? [], [tree.data]);
  const rootIds = useMemo(() => tree.data?.root_ids ?? [], [tree.data]);

  const roleOptions = useMemo(() => {
    const fetched = roles.data ?? [];
    return fetched.length > 0
      ? fetched
      : BUILTIN_ROLE_OPTIONS.filter((item) => globalScope || item.key !== "admin");
  }, [roles.data, globalScope]);

  const keyCounts = apiKeys.data ?? new Map<string, number>();
  const keyCountsState: "pending" | "error" | "ok" = apiKeys.isPending
    ? "pending"
    : apiKeys.isError || !canReadKeys
      ? "error"
      : "ok";

  const invalidateShared = () => {
    void queryClient.invalidateQueries({ queryKey: TREE_KEY });
    void queryClient.invalidateQueries({ queryKey: KEYS_KEY });
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title="用户管理"
        description="按树或列表维护账号、余额与状态；根用户不可关闭或删除。"
      />
      {tree.isError ? (
        <ErrorState
          title="用户列表加载失败"
          description={(tree.error as Error).message}
          onRetry={() => void tree.refetch()}
          retrying={tree.isFetching}
        />
      ) : (
        <UsersPanel
          nodes={nodes}
          rootIds={rootIds}
          roles={roleOptions}
          globalScope={globalScope}
          keyCounts={keyCounts}
          keyCountsState={keyCountsState}
          roleFilter={roleFilter}
          onRoleFilterChange={(role) => setParams(role === null ? {} : { role }, { replace: true })}
          canCreate={canCreate}
          canUpdate={canUpdate}
          canDelete={canDelete}
          canReadLedger={canReadLedger}
          loading={tree.isPending}
          onChanged={invalidateShared}
        />
      )}
    </div>
  );
}
