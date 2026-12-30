import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";

import { ErrorState } from "@/components/governance/panel";
import { StaleDataNotice } from "@/components/admin/stale-data-notice";
import { PageHeader } from "@/components/layout/page-header";
import { UsersPanel } from "@/components/users/users-panel";
import { Button } from "@/components/ui/button";
import { TabBar } from "@/components/ui/tabs";
import { controlPlane } from "@/lib/control-plane";
import { ACTION_ICONS } from "@/lib/icons";
import { useOpenNewFromQuery } from "@/lib/use-open-new-from-query";
import { usePermissions } from "@/lib/permissions";
import { queryOptions } from "@/lib/query-options";
import { ROLES_QUERY_KEY, fetchRoles } from "@/lib/roles";
import { usePageTab } from "@/lib/use-page-tab";

import { RolesTab } from "@/pages/roles";

const TREE_KEY = ["admin-user-tree"] as const;
const ROLES_KEY = ROLES_QUERY_KEY;

/**
 * roles:read 不可用（或列表为空）时的兜底：内置三角色仍是合法的 role 值。
 * 说明与后端 BUILTIN_ROLES 的 description 同文案（新建用户弹窗用它写明选中角色的含义）。
 */
const BUILTIN_ROLE_OPTIONS = [
  { key: "admin", name: "管理用户", description: "拥有全部权限，可维护角色、管理员与所有配置" },
  {
    key: "customer",
    name: "客户",
    description: "只看自己的日志、账本、报表与花费，可试用模型",
  },
  {
    key: "reseller",
    name: "分销商",
    description: "在客户基础上可创建下级客户并查看子树花费",
  },
];

/**
 * 用户管理单页（ADR-019 统一用户表）：原「API 用户 / 控制台账号」双页签合并为
 * 一张列表（树视图/列表切换），数据源维持 GET /api/v1/users/tree；
 * 角色编辑统一走 EditUserDialog；?role=<key> 支持角色预筛选。
 *
 * W10 票62：角色管理并进本页「角色」页签（?tab=roles，按 roles:read 显隐），
 * 不再有独立的 /roles 路由；用户/角色页签都写进地址，可直接深链。
 *
 * W13 票94（规范 8.2 / 13）：新建动作上移到页头，按当前页签切换「新建用户 / 新建角色」；
 * ?new=1 深链由本页读走并打开对应对话框（对话框本体归票 95，打开状态提到页头这一层）。
 */
export function UsersPage() {
  const { tabs, active, setTab } = usePageTab("/users");
  const queryClient = useQueryClient();
  const { can } = usePermissions();

  const canCreate = can("users:create");
  const canUpdate = can("users:update");
  /** 审计 A01 / ADR-070：余额写入只认显式授信权限，不再跟随 users:update/users:create。 */
  const canCredit = can("billing:credit");
  const canDelete = can("users:delete");
  const canReadLedger = can("ledger:read");
  const canManageRoles = can("roles:write");
  // 与旧页一致的启发式：能删用户 ≈ 全局层级（分销商只能看自己的子树）
  const globalScope = canDelete;

  // 页头的两个「新建」按钮各自打开所在页签的对话框（对话框本体仍归各自面板/页签）。
  const [userCreateOpen, setUserCreateOpen] = useState(false);
  const [roleCreateOpen, setRoleCreateOpen] = useState(false);
  // 切页签（含浏览器前进后退改 ?tab=）时收起另一个页签的对话框，避免在错误的页签上弹窗。
  useEffect(() => {
    setUserCreateOpen(false);
    setRoleCreateOpen(false);
  }, [active]);

  // ?new=1：兼容旧书签/外部入口——读完就删参数，再按当前页签打开对应新建对话框；
  // 没有新建权限时只清理参数、不弹窗（与 upstreams 的 ?new=1 处理一致）。
  const openNew = useCallback(() => {
    if (active === "roles") {
      if (canManageRoles) setRoleCreateOpen(true);
    } else if (canCreate) {
      setUserCreateOpen(true);
    }
  }, [active, canCreate, canManageRoles]);
  useOpenNewFromQuery(openNew);

  const tree = useQuery({
    queryKey: TREE_KEY,
    queryFn: () => controlPlane.users.tree(),
  });
  const roles = useQuery({
    queryKey: ROLES_KEY,
    queryFn: async () => {
      const fetched = await fetchRoles();
      return fetched.map((item) => ({
        key: item.key,
        name: item.name,
        description: item.description,
      }));
    },
    // 没有 roles:read 的账号（分销商/客户）用内置角色兜底，不去请求会 403 的列表，
    // 否则用户管理页一进来就在控制台留一条权限错误（票 69 整波验收）。
    enabled: can("roles:read"),
    ...queryOptions.dictionary(),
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

  const invalidateShared = () => {
    void queryClient.invalidateQueries({ queryKey: TREE_KEY });
  };

  const createDisabledReason =
    active === "roles"
      ? canManageRoles
        ? undefined
        : "只读账号：需要 roles:write 权限才能新建角色，请联系管理员开通。"
      : canCreate
        ? undefined
        : "只读账号：需要 users:create 权限才能新建用户，请联系管理员开通。";

  return (
    // 票 81 一屏布局：页头与页签条固定在上方，页签内容区吃满剩余高度。
    // 两个面板都保持挂载、只切换显示类（不用 Tabs：Radix 会卸载未选中的 Content，
    // 用户列表的筛选/翻页与角色编辑态就丢了）；内容区高度恒为一行，切页签不跳动。
    <div className="flex h-full min-h-0 flex-col gap-4">
      <PageHeader
        className="shrink-0"
        title="用户管理"
        actions={
          active === "roles" ? (
            <Button
              size="sm"
              disabled={!canManageRoles}
              title={createDisabledReason}
              onClick={() => setRoleCreateOpen(true)}
            >
              <ACTION_ICONS.add className="h-3.5 w-3.5" /> 新建角色
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={!canCreate}
              title={createDisabledReason}
              onClick={() => setUserCreateOpen(true)}
            >
              <ACTION_ICONS.addUser className="h-3.5 w-3.5" /> 新建用户
            </Button>
          )
        }
      />
      <TabBar
        className="shrink-0"
        ariaLabel="用户管理分区"
        items={tabs}
        value={active}
        onValueChange={setTab}
      />
      {createDisabledReason ? (
        <p className="shrink-0 rounded-lg border border-border bg-surface px-3 py-2.5 text-2sm text-faint">
          {createDisabledReason}
        </p>
      ) : null}
      {/* 用户列表保持挂载（仅隐藏）：切到角色页签再回来，筛选与翻页都还在。 */}
      <div className={active === "users" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        {tree.isError && tree.data !== undefined ? (
          <StaleDataNotice
            what="用户列表"
            onRetry={() => void tree.refetch()}
            retrying={tree.isFetching}
          />
        ) : null}
        {tree.isError && tree.data === undefined ? (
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
            createOpen={userCreateOpen}
            onCreateOpenChange={setUserCreateOpen}
            canCreate={canCreate}
            canUpdate={canUpdate}
            canCredit={canCredit}
            canDelete={canDelete}
            canReadLedger={canReadLedger}
            loading={tree.isPending}
            refreshing={tree.isFetching}
            onChanged={invalidateShared}
          />
        )}
      </div>
      {active === "roles" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <RolesTab createOpen={roleCreateOpen} onCreateOpenChange={setRoleCreateOpen} />
        </div>
      ) : null}
    </div>
  );
}
