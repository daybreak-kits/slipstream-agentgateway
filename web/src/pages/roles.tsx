import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "@/lib/notify";

import { DataTable } from "@/components/data-table";
import { StaleDataNotice } from "@/components/admin/stale-data-notice";
import { ErrorState } from "@/components/governance/panel";
import { RoleDrawer, type RoleFormValues } from "@/components/roles/role-drawer";
import { ActionButton } from "@/components/ui/action-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FilterTags, filterEmptyDescription, type FilterTag } from "@/components/ui/filter-tags";
import { HoverInfo } from "@/components/ui/hover-info";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import { describeApiError } from "@/components/users/api-error";
import { conflictNoticeOf } from "@/lib/control-plane/errors";
import { ACTION_ICONS } from "@/lib/icons";
import { BOOTSTRAP_QUERY_KEY } from "@/lib/bootstrap";
import { usePermissions } from "@/lib/permissions";
import { serverPaging } from "@/lib/table-server";
import { controlPlane } from "@/lib/control-plane";
import { ROLES_QUERY_KEY, deleteRole, fetchPermissionGroups, fetchRoles, updateRole } from "@/lib/roles";
import { fmtInt } from "@/lib/format";
import { pendingLabel, pendingTitle } from "@/lib/pending-action";
import type { RoleDefinition } from "@/lib/roles";
import { type TableColumn } from "@/lib/table-columns";
import { useListFocusId } from "@/lib/list-focus";
import { useListUrlState } from "@/lib/use-list-url-state";

const ROLES_KEY = ROLES_QUERY_KEY;
const PERMISSIONS_KEY = ["permission-groups"] as const;

/** 页内手动分页的可排序列（角色是客户端全量数据，排序在本页完成）。 */
const ROLE_SORTABLE_COLUMNS = ["key", "name", "builtin", "member_count", "permissions"] as const;

/** 「全部权限」排到权限数最大，与单元格文案「全部」一致。 */
function rolePermissionCount(role: RoleDefinition): number {
  return role.all_permissions ? Number.MAX_SAFE_INTEGER : role.permissions.length;
}

/**
 * 角色管理（ADR-023 #4）：角色列表 + 分节权限编辑；
 * 控制台账号并入用户管理（ADR-019），这里只管角色与权限键。
 *
 * W10 票62：原 /roles 独立页并进用户管理的「角色」页签（/users?tab=roles），
 * 页级标题由用户管理页的 PageHeader 提供，本组件不再重复 h1。
 */
export function RolesTab({
  createOpen,
  onCreateOpenChange,
}: {
  /** 页头「新建角色」按钮的打开状态（票 94：新建动作上移到用户管理页页头）。 */
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { can } = usePermissions();
  const canManageRoles = can("roles:write");
  const canBrowseUsers = can("users:read");

  const rolesQ = useQuery({ queryKey: ROLES_KEY, queryFn: fetchRoles });
  const permsQ = useQuery({ queryKey: PERMISSIONS_KEY, queryFn: fetchPermissionGroups });

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingRole, setEditingRole] = useState<RoleDefinition | null>(null);
  const roleWriteLockRef = useRef(false);

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ROLES_KEY });
  };

  const createRole = useMutation({
    mutationFn: (values: RoleFormValues) =>
      controlPlane.roles.create({
        name: values.name,
        description: values.description,
        permissions: values.permissions,
        ...(values.key !== "" ? { key: values.key } : {}),
      }),
    onSuccess: (role) => {
      toast.success("角色已创建", { description: role.name + "（" + role.key + "）" });
      setDrawerOpen(false);
      onCreateOpenChange(false);
      invalidate();
    },
    // F04：创建失败由 RoleDrawer 的 errorText/ConflictNotice 就地展示，不再另弹 toast。
  });

  const patchRole = useMutation({
    mutationFn: (vars: { id: string; values: RoleFormValues; version?: number }) =>
      updateRole(vars.id, {
        name: vars.values.name,
        description: vars.values.description,
        permissions: vars.values.permissions,
        ...(vars.version !== undefined ? { version: vars.version } : {}),
      }),
    onSuccess: (role) => {
      toast.success("角色已保存", { description: role.name });
      setDrawerOpen(false);
      onCreateOpenChange(false);
      invalidate();
      // 权限变化影响当前登录人自己的可用操作，重新取启动数据（含 user.permissions）
      void queryClient.invalidateQueries({ queryKey: BOOTSTRAP_QUERY_KEY });
    },
    // F04：保存失败由 RoleDrawer 就地展示；删除失败没有就地结果区，仍由下方 toast 唯一反馈。
  });

  const removeRole = useMutation({
    mutationFn: (id: string) => deleteRole(id),
    onSuccess: () => {
      toast.success("角色已删除，已从列表移除");
      invalidate();
    },
    onError: (error) => {
      toast.error("删除角色失败", { description: describeApiError(error) });
    },
  });

  const columns: TableColumn<RoleDefinition>[] = [
    {
      key: "key",
      label: "标识",
      // 标识列在最左但不冻结（维护者 2026-12-15 裁定取消左冻结）：横向滚动时随表格走。
      identifier: true,
      width: "9rem",
      sortable: true,
      sortValue: (row) => row.key,
      cell: (row) => {
        const key = row.key;
        // 窄屏这一列会被上限截断，全文走 hover-info 看全。
        return (
          <HoverInfo side="top" align="start" label={"角色标识 " + key} content={key}>
            <span className="font-mono text-2xs text-body">{key}</span>
          </HoverInfo>
        );
      },
    },
    {
      key: "name",
      label: "名称",
      sortable: true,
      sortValue: (row) => row.name,
      cell: (row) => (
        <div className="min-w-0">
          <div className="truncate font-medium text-title">{row.name}</div>
          {row.description !== "" && (
            <div className="truncate text-2xs text-faint">{row.description}</div>
          )}
        </div>
      ),
    },
    {
      key: "builtin",
      label: "类型",
      sortable: true,
      // 原 accessor 取的是布尔值：排序取值转成 1/0（布尔不可比较）。
      sortValue: (row) => Number(row.builtin),
      cell: (row) =>
        row.builtin ? (
          <Badge tone="primary">内置</Badge>
        ) : (
          <Badge tone="neutral">自定义</Badge>
        ),
    },
    {
      key: "member_count",
      label: "成员数",
      numeric: true,
      sortable: true,
      sortValue: (row) => row.member_count,
      cell: (row) => {
        const role = row;
        if (!canBrowseUsers) return <span className="tnum">{fmtInt(role.member_count)}</span>;
        return (
          <Button
            variant="ghost"
            size="sm"
            className="tnum"
            title="查看使用该角色的控制台账号"
            onClick={() => navigate("/users?role=" + encodeURIComponent(role.key))}
          >
            {fmtInt(role.member_count)}
          </Button>
        );
      },
    },
    {
      key: "permissions",
      label: "权限数",
      numeric: true,
      cell: (row) => {
        const role = row;
        return (
          <span className="tnum">
            {role.all_permissions ? "全部" : fmtInt(role.permissions.length)}
          </span>
        );
      },
    },
    {
      key: "actions",
      label: "操作",
      sticky: "right",
      cell: (row) => {
        const role = row;
        // 票 138：删除没有确认框，提交中禁用并写明原因，避免连点发出两次写请求。
        const removing = removeRole.isPending && removeRole.variables === role.id;
        return (
          <div className="flex items-center gap-1.5">
            {role.builtin ? (
              // 内置角色只读入口：不要求 roles:write（查看权限摘要不是写操作）
              <ActionButton
                action="view"
                size="sm"
                onClick={() => {
                  setEditingRole(role);
                  setDrawerOpen(true);
                }}
              >
                查看权限
              </ActionButton>
            ) : (
              canManageRoles && (
                <ActionButton
                  action="edit"
                  size="sm"
                  onClick={() => {
                    setEditingRole(role);
                    setDrawerOpen(true);
                  }}
                >
                  编辑
                </ActionButton>
              )
            )}
            {!role.builtin && canManageRoles && (
              <ActionButton
                action="delete"
                size="sm"
                disabled={removing}
                title={pendingTitle(removing)}
                onClick={() => removeRole.mutate(role.id)}
              >
                {pendingLabel(removing, "删除")}
              </ActionButton>
            )}
          </div>
        );
      },
    },
  ];

  const roleList = rolesQ.data ?? [];
  // 角色是客户端全量数据：筛选/排序/页码仍然全部写进 URL（票 94 / 规范 13），
  // 数据在本页过滤、排序、切片后交给 DataTable 的 server 分页渲染。
  const listState = useListUrlState({
    filterDefaults: { q: "" },
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    sortableColumns: ROLE_SORTABLE_COLUMNS,
  });
  const { filters, sort, offset, pageSize } = listState;
  /** 命令面板的定位参数（票 153）：地址带 ?focus=<id> 时把那一行标出来。 */
  const focusId = useListFocusId();
  const activeTags: FilterTag[] = [];
  if (filters.q.trim() !== "") {
    activeTags.push({
      key: "q",
      label: "搜索：" + filters.q.trim(),
      onRemove: () => listState.setFilter("q", ""),
    });
  }
  const filteredRoles = useMemo(() => {
    const needle = filters.q.trim().toLowerCase();
    if (needle === "") return roleList;
    return roleList.filter(
      (role) =>
        role.key.toLowerCase().includes(needle) ||
        role.name.toLowerCase().includes(needle) ||
        role.description.toLowerCase().includes(needle),
    );
  }, [roleList, filters.q]);
  const sortedRoles = useMemo(() => {
    if (sort === null) return filteredRoles;
    const sorted = [...filteredRoles].sort((left, right) => {
      if (sort.columnId === "member_count") return left.member_count - right.member_count;
      if (sort.columnId === "permissions") return rolePermissionCount(left) - rolePermissionCount(right);
      if (sort.columnId === "builtin") return Number(left.builtin) - Number(right.builtin);
      const leftText = sort.columnId === "key" ? left.key : left.name;
      const rightText = sort.columnId === "key" ? right.key : right.name;
      return leftText.localeCompare(rightText, "zh-Hans-CN");
    });
    return sort.direction === "desc" ? sorted.reverse() : sorted;
  }, [filteredRoles, sort]);
  const pagedRoles = useMemo(
    () => sortedRoles.slice(offset, offset + pageSize),
    [sortedRoles, offset, pageSize],
  );

  return (
    // 票 81 一屏布局：角色页签内容吃满剩余高度，计数条固定，
    // 表格（DataTable fill）内部滚动、分页贴底；权限注册表报错行贴底不参与滚动。
    // 票 94：刷新并入表格工具条、新建动作上移到用户管理页页头（规范 6.7 / 8.2）；
    // 筛选/排序/页码写进 URL（规范 13），DataTable 的搜索框与可排序表头直接驱动地址栏。
    <div className="flex h-full min-h-0 flex-col gap-4">
      <p className="shrink-0 text-2sm text-faint">
        共 <span className="tnum">{roleList.length}</span> 个角色 · 权限键由后端注册表（GET
        /api/v1/permissions）提供
      </p>

      {rolesQ.isError && rolesQ.data !== undefined ? (
        <StaleDataNotice
          what="角色列表"
          onRetry={() => void rolesQ.refetch()}
          retrying={rolesQ.isFetching}
        />
      ) : null}

      {rolesQ.isError && rolesQ.data === undefined ? (
        <ErrorState
          title="角色列表加载失败"
          description={(rolesQ.error as Error).message}
          onRetry={() => void rolesQ.refetch()}
          retrying={rolesQ.isFetching}
        />
      ) : (
        <DataTable
        filterCount={activeTags.length}
          fill
          // 票 185 回归：这张表在并表之前就是 h-10 档，保持不变（紧凑档是迁走表格的基线）。
          density="regular"
          columns={columns}
          data={pagedRoles}
          focusRow={focusId ? (role) => role.id === focusId : undefined}
          rowHeight="two-line"
          loading={rolesQ.isPending}
          emptyText="还没有角色"
          emptyDescription="角色决定登录账号能看哪些页面、点哪些按钮；内置三角色之外，按岗位新建一个。"
          emptyAction={
            canManageRoles ? (
              <Button variant="secondary" size="sm" onClick={() => onCreateOpenChange(true)}>
                新建角色
              </Button>
            ) : undefined
          }
          noMatch={{
            title: "没有匹配的角色",
            description: filterEmptyDescription(activeTags, "换个关键词，或清除筛选条件重试。"),
          }}
          onClearFilters={() => listState.clearFilters()}
          filterTags={<FilterTags tags={activeTags} onClearAll={() => listState.clearFilters()} />}
          storageKey="slipstream.cols.roles"
          paging={serverPaging({
            offset,
            pageSize,
            total: sortedRoles.length,
            onPageChange: listState.setPage,
            onPageSizeChange: (size) => listState.setPageSize(size),
            sort,
            onSortChange: (next) => listState.setSort(next),
            sortableColumns: [...ROLE_SORTABLE_COLUMNS],
            search: filters.q,
            onSearchChange: (value) => listState.setFilter("q", value),
            searchPlaceholder: "筛选名称 / 标识",
            searchGrow: true,
            hasActiveFilters: activeTags.length > 0,
            toolbarEnd: (
              <Button
                variant="secondary"
                loading={rolesQ.isFetching}
                loadingLabel="刷新中…"
                onClick={() => void rolesQ.refetch()}
              >
                <ACTION_ICONS.refresh className="h-3.5 w-3.5" /> 刷新
              </Button>
            ),
          })}
        />
      )}

      {permsQ.isError ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <p className="text-2xs text-danger-text">
            权限注册表加载失败，编辑/新建角色时看不到权限分组：{(permsQ.error as Error).message}
          </p>
          <Button
            variant="secondary"
            size="sm"
            loading={permsQ.isFetching}
            loadingLabel="重试中…"
            onClick={() => void permsQ.refetch()}
          >
            重试
          </Button>
        </div>
      ) : null}

      <RoleDrawer
        open={drawerOpen || createOpen}
        role={createOpen ? null : editingRole}
        groups={permsQ.data ?? []}
        groupsPending={permsQ.isPending}
        groupsError={permsQ.isError}
        groupsErrorMessage={permsQ.error instanceof Error ? permsQ.error.message : null}
        groupsRetrying={permsQ.isFetching}
        onRetryGroups={() => {
          void permsQ.refetch();
        }}
        pending={createRole.isPending || patchRole.isPending}
        errorText={
          conflictNoticeOf(createRole.error ?? patchRole.error) === null
            ? (createRole.error?.message ?? patchRole.error?.message ?? null)
            : null
        }
        conflictError={createRole.error ?? patchRole.error}
        reloading={rolesQ.isFetching}
        onReload={() => {
          if (editingRole === null) return;
          void rolesQ.refetch().then((result) => {
            const latest = (result.data ?? []).find((role) => role.id === editingRole.id);
            if (latest) setEditingRole(latest);
            createRole.reset();
            patchRole.reset();
          });
        }}
        onClose={() => {
          setDrawerOpen(false);
          onCreateOpenChange(false);
        }}
        onSubmit={(values) => {
          if (roleWriteLockRef.current || createRole.isPending || patchRole.isPending) return;
          roleWriteLockRef.current = true;
          const release = () => {
            roleWriteLockRef.current = false;
          };
          try {
            if (createOpen || editingRole === null)
              createRole.mutate(values, { onSettled: release });
            else
              patchRole.mutate(
                {
                  id: editingRole.id,
                  values,
                  ...(editingRole.version !== undefined ? { version: editingRole.version } : {}),
                },
                { onSettled: release },
              );
          } catch (error) {
            roleWriteLockRef.current = false;
            throw error;
          }
        }}
      />
    </div>
  );
}
