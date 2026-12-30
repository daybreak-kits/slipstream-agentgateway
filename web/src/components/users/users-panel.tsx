import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { DataTable } from "@/components/data-table";
import { StaleDataNotice } from "@/components/admin/stale-data-notice";
import { EmptyState } from "@/components/governance/panel";
import { ActionButton } from "@/components/ui/action-button";
import { BulkBar, BulkBarAction } from "@/components/ui/bulk-bar";
import { Button } from "@/components/ui/button";
import { ConflictNotice } from "@/components/ui/conflict-notice";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FilterSelect } from "@/components/ui/filter-select";
import { FilterTags, filterEmptyDescription, type FilterTag } from "@/components/ui/filter-tags";
import { HoverInfo } from "@/components/ui/hover-info";
import { PAGE_SIZE_OPTIONS } from "@/components/ui/pagination";
import { StatusBadge } from "@/components/ui/status-badge";
import { controlPlane } from "@/lib/control-plane";
import { fmtInt, fmtMoney } from "@/lib/format";
import {
  batchFundsTarget,
  invalidateFundsCaches,
  submitAdjust,
  submitTopup,
  submitUserBatch,
} from "@/lib/funds-write";
import { ACTION_ICONS } from "@/lib/icons";
import { announceSaveApplied, announceSaveFailed, saveFailureReason } from "@/lib/save-feedback";
import { usePermissions } from "@/lib/permissions";
import { serverPaging, serverSortParam } from "@/lib/table-server";
import type { TableColumn, TableRowTone } from "@/lib/table-columns";
import { selectionAfterToggleAll, selectionColumn } from "@/components/table-selection";
import { useFilterCounts } from "@/lib/use-filter-counts";
import { useListFocusId } from "@/lib/list-focus";
import { useListUrlState } from "@/lib/use-list-url-state";
import { SELECT_ALL_VALUE } from "@/lib/select-sentinels";
import type { UserTreeNode } from "@/types";

import { conflictNoticeOf, isUncertainWriteError } from "@/lib/control-plane/errors";
import { loadUserLatest, reloadLatestRow } from "@/lib/control-plane/latest-row";

import { describeApiError } from "./api-error";
import {
  BALANCE_ADJUST_ACTION_LABEL,
  BALANCE_SHORTAGE_LABEL,
  isBalanceInsufficient,
  recoveredFromShortage,
} from "./balance";
import { BalanceAdjustDialog } from "./balance-adjust-dialog";
import {
  BatchFailureAlert,
  BatchReceiptAlert,
  type BatchFailure,
  type BatchReceipt,
} from "./batch-receipt";
import { ChangePasswordDialog } from "./change-password-dialog";
import { CreateUserDialog, type CreateUserValues } from "./create-user-dialog";
import { createUserBody } from "./create-user-payload";
import { EditUserDialog } from "./edit-user-dialog";
import { LedgerDrawer } from "./ledger-drawer";
import { OneTimeSecretDialog } from "./one-time-secret-dialog";
import { PASSWORD_ACTION_LABELS, resolvePasswordChangeMode } from "./password-change";
import { TopupDialog } from "./topup-dialog";
import { buildTreeRows, isStrictDescendant } from "./tree";

/** 术语门禁：状态动词统一「启用/关闭」（docs/GLOSSARY.md）。 */
const STATUS_LABEL: Record<string, string> = {
  active: "启用",
  disabled: "关闭",
  deleted: "已删除",
};
const BATCH_TITLES: Record<"enable" | "disable" | "topup" | "delete", string> = {
  enable: "批量启用",
  disable: "批量关闭",
  topup: "批量充值",
  delete: "批量删除",
};

/** URL 状态里 status 的合法取值（非法值回落默认「全部」，见 lib/list-url-state）。 */
const STATUS_FILTER_VALUES = ["all", "active", "disabled", "deleted"] as const;

/** 列表视图可排序列（后端白名单，见 controlPlane.users.list）：时间倒序与余额。 */
const SORTABLE_COLUMNS = ["created_at_ms", "balance_micro"] as const;

type FinalStatus = (typeof STATUS_FILTER_VALUES)[number];

const STATUS_OPTIONS: Array<{ value: FinalStatus; label: string }> = [
  { value: "all", label: "全部状态" },
  { value: "active", label: "启用" },
  { value: "disabled", label: "关闭" },
  { value: "deleted", label: "已删除" },
];

/** 角色筛选的「全部角色」项（URL 里用空串表示不限角色，保持 ?role= 旧入口不变）。 */
const ALL_ROLE_OPTION = { value: SELECT_ALL_VALUE, label: "全部角色" };

/** W6 ticket 11（user story 43）：关闭/已删除用户行微灰（--neutral-soft）。
 * 模块作用域：组件内每次渲染新建函数会让 DataTable 的数据 memo 失效（autoReset 循环）。 */
function userRowTone(user: UserTreeNode): TableRowTone | undefined {
  return user.status === "active" ? undefined : "neutral";
}

interface UsersPanelProps {
  /** 作用域内全部用户（后端树序） */
  nodes: UserTreeNode[];
  rootIds: readonly string[];
  /** 角色下拉（roles:read 不可用时回退内置三角色；description 供新建用户弹窗写明角色含义） */
  roles: Array<{ key: string; name: string; description?: string }>;
  /** 登录账号是否具备全局层级（决定下拉里是否提供管理用户角色） */
  globalScope: boolean;
  /** 新建用户对话框的打开状态由用户管理页的页头「新建用户」持有（票 94，规范 8.2），
   * 本组件只负责把它传给对话框并回报关闭。 */
  createOpen: boolean;
  onCreateOpenChange: (open: boolean) => void;
  canCreate: boolean;
  canUpdate: boolean;
  /** 审计 A01 / ADR-070：显式授信权限 billing:credit；没有它不能充值、调账、批量充值与填初始余额。 */
  canCredit: boolean;
  canDelete: boolean;
  canReadLedger: boolean;
  /** 用户树首次加载中 */
  loading: boolean;
  /** 树查询是否正在刷新：顶部「刷新」按钮的加载态（列表视图另看 listQuery）。 */
  refreshing: boolean;
  /** 任一变更成功后失效共享查询（树/密钥/账本） */
  onChanged: () => void;
}

/**
 * 用户管理单页（ADR-019 统一用户表 + W7：每个用户都是登录账号）：
 * 一张列表承载余额/密钥/层级与登录名/角色/密码两个镜头。
 * 操作显隐一律查权限键（规范 7.10 RBAC 红线，键值逐一对应后端 require）：
 * 充值/调账/批量充值 = billing:credit（ADR-070：所有改余额入口只认授信权限）；
 * 编辑/启闭 = users:update；给下级设置密码也需 users:update；
 * 自己的密码走旧密码验证（不要求 users:update）；流水 = ledger:read，删除 = users:delete。
 */
export function UsersPanel({
  nodes,
  rootIds,
  roles,
  globalScope,
  createOpen,
  onCreateOpenChange,
  canCreate,
  canUpdate,
  canCredit,
  canDelete,
  canReadLedger,
  loading,
  refreshing,
  onChanged,
}: UsersPanelProps) {
  const queryClient = useQueryClient();
  const { me } = usePermissions();
  // 视图（树 / 列表）也进 URL：分享带筛选、排序、页码的链接时能回到列表视图（票 94 补充，
  // 否则 ?q=&page= 这类参数在默认树视图下不生效，链接看起来像坏了）。
  const [searchParams, setSearchParams] = useSearchParams();
  const view: "tree" | "list" = searchParams.get("view") === "list" ? "list" : "tree";
  const setView = (next: "tree" | "list") => {
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        if (next === "list") params.set("view", "list");
        else params.delete("view");
        return params;
      },
      { replace: true },
    );
  };
  // 列表状态（筛选/排序/页码/每页条数）全部写进 URL（票 94，规范 13）：刷新、分享链接与
  // 前进后退都还原同一视图，与用户管理页的 ?tab= 并存。?role=（角色页「成员数」入口）留用
  // 原名并入同一套筛选键，树视图与列表视图都受它约束。
  const listState = useListUrlState({
    filterDefaults: { q: "", status: "all", role: "" },
    filterValues: { status: STATUS_FILTER_VALUES },
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    sortableColumns: SORTABLE_COLUMNS,
  });
  const { filters, sort, offset, pageSize } = listState;
  /** 命令面板的定位参数（票 153）：地址带 ?focus=<id> 时把那一行标出来。 */
  const focusId = useListFocusId();
  const roleFilter = filters.role === "" ? null : filters.role;
  const sortParam = serverSortParam(sort);
  const listQuery = useQuery({
    queryKey: ["admin-users-list", roleFilter, filters.q, filters.status, offset, pageSize, sortParam],
    enabled: view === "list",
    placeholderData: keepPreviousData,
    queryFn: async () =>
      controlPlane.users.list({
        pageSize,
        offset,
        ...(filters.q.trim() === "" ? {} : { q: filters.q.trim() }),
        ...(sortParam === undefined ? {} : { sort: sortParam }),
        ...(roleFilter === null && filters.status === "all"
          ? {}
          : {
              filters: {
                ...(roleFilter === null ? {} : { role: roleFilter }),
                ...(filters.status === "all" ? {} : { status: filters.status }),
              },
            }),
      }),
  });
  // 状态与角色的命中数（票 103）：后端一次分组查询分别算「固定另一维度 + 关键词」的条数；
  // 只在列表视图显示，树视图不请求。计数没回来时下拉只是不显示数字。
  const filterCounts = useFilterCounts({
    queryKey: [
      "admin-users-list",
      "filter-counts",
      filters.q,
      roleFilter ?? "",
      filters.status,
    ],
    enabled: view === "list",
    load: () =>
      controlPlane.users.filterCounts({
        ...(filters.q.trim() === "" ? {} : { q: filters.q.trim() }),
        ...(roleFilter === null ? {} : { role: roleFilter }),
        ...(filters.status === "all" ? {} : { status: filters.status }),
      }),
  });
  const [editing, setEditing] = useState<UserTreeNode | null>(null);
  const [topupUser, setTopupUser] = useState<UserTreeNode | null>(null);
  const [adjustUser, setAdjustUser] = useState<UserTreeNode | null>(null);
  const [ledgerUser, setLedgerUser] = useState<UserTreeNode | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<UserTreeNode | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<{
    user: UserTreeNode;
    mode: "self" | "descendant";
  } | null>(null);
  /** 重置他人密码前的确认目标（ADR-053：重置密码不可逆，先写明影响再进入设置新密码）。 */
  const [passwordConfirmTarget, setPasswordConfirmTarget] = useState<{
    user: UserTreeNode;
    mode: "descendant";
  } | null>(null);
  /** 创建成功返回的一次性初始密码（ADR-019：仅此一次），关闭弹窗即不再可见 */
  const [oneTimeSecret, setOneTimeSecret] = useState<{ title: string; secret: string } | null>(
    null,
  );

  const roleOptions = useMemo(
    () => roles.filter((item) => globalScope || item.key !== "admin"),
    [roles, globalScope],
  );
  const roleName = useMemo(() => new Map(roles.map((item) => [item.key, item.name])), [roles]);
  const filteredNodes = useMemo(
    () => (roleFilter === null ? nodes : nodes.filter((node) => node.role === roleFilter)),
    [nodes, roleFilter],
  );
  const isList = view === "list";
  // 已选筛选条件标签（规范 6.7）：列表视图显示搜索/状态/角色，树视图只显示角色——
  // 树视图的搜索是 DataTable 的页内客户端筛选，不进 URL（见回执「偏离与待裁定」）。
  const activeTags: FilterTag[] = [];
  if (roleFilter !== null) {
    activeTags.push({
      key: "role",
      label: "角色：" + (roleName.get(roleFilter) ?? roleFilter),
      onRemove: () => listState.setFilter("role", ""),
    });
  }
  if (isList && filters.q.trim() !== "") {
    activeTags.push({
      key: "q",
      label: "搜索：" + filters.q.trim(),
      onRemove: () => listState.setFilter("q", ""),
    });
  }
  if (isList && filters.status !== "all") {
    activeTags.push({
      key: "status",
      label: "状态：" + (STATUS_LABEL[filters.status] ?? filters.status),
      onRemove: () => listState.setFilter("status", "all"),
    });
  }
  const tagsForView = isList ? activeTags : activeTags.filter((tag) => tag.key === "role");
  const hasFilters = activeTags.length > 0;
  const total = isList ? (listQuery.data?.total ?? 0) : filteredNodes.length;
  const reload = () => {
    onChanged();
    void queryClient.invalidateQueries({ queryKey: ["admin-users-list"] });
  };
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const treeRows = useMemo(
    () => buildTreeRows(filteredNodes, [...rootIds]),
    [filteredNodes, rootIds],
  );
  const parents = useMemo(
    () => treeRows.map((row) => ({ id: row.node.id, name: row.node.name, depth: row.level })),
    [treeRows],
  );
  const treeLevel = useMemo(
    () => new Map(treeRows.map((row) => [row.node.id, row.level] as const)),
    [treeRows],
  );

  const createUser = useMutation({
    // 请求体含初始余额（票 156）：留空由弹窗折成 0，随创建记一笔充值。
    // 审计 A06：带初始余额建号必须带幂等键；余额为 0 的普通建号不带。
    mutationFn: (values: CreateUserValues) =>
      controlPlane.users.create(
        createUserBody(values),
        values.initialBalanceMicro > 0 ? values.idempotencyKey : undefined,
      ),
    onSuccess: (user, values) => {
      announceSaveApplied("用户已创建：" + user.name + "（" + user.username + "）");
      onCreateOpenChange(false);
      reload();
      if (values.initialBalanceMicro > 0) {
        invalidateFundsCaches(queryClient, [user.id]);
      }
      if (user.initial_password) {
        setOneTimeSecret({ title: "用户已创建", secret: user.initial_password });
      }
    },
    // F04：创建失败由 CreateUserDialog 的 errorText 就地展示，不再重复弹 toast。
  });

  const editUser = useMutation({
    mutationFn: (vars: {
      id: string;
      values: { name: string; role: string; parentUserId: string | null; status: string };
      version?: number;
    }) =>
      controlPlane.users.update(vars.id, {
        name: vars.values.name,
        role: vars.values.role,
        parent_user_id: vars.values.parentUserId,
        status: vars.values.status,
        ...(vars.version !== undefined ? { version: vars.version } : {}),
      }),
    onSuccess: (user) => {
      announceSaveApplied(
        "用户已更新：" + user.name + " · " + (STATUS_LABEL[user.status] ?? user.status),
      );
      setEditing(null);
      reload();
    },
    // F04：编辑失败由 EditUserDialog 的 errorText/ConflictNotice 就地展示。
  });

  /** 行内 启用/关闭：只切状态，角色等其余字段走 EditUserDialog。 */
  const patchStatus = useMutation({
    mutationFn: (vars: { id: string; status: string; version?: number }) =>
      controlPlane.users.update(vars.id, {
        status: vars.status,
        ...(vars.version !== undefined ? { version: vars.version } : {}),
      }),
    onSuccess: (user) => {
      announceSaveApplied(
        (user.status === "active" ? "用户已启用" : "用户已关闭") +
          "：" +
          user.name +
          "（" +
          user.username +
          "）",
      );
      reload();
    },
    onError: (error) => announceSaveFailed(error, describeApiError(error)),
  });

  const topup = useMutation({
    mutationFn: (vars: {
      userId: string;
      amountMicro: number;
      note: string;
      idempotencyKey: string;
    }) => submitTopup(controlPlane.users, vars),
    onSuccess: (result, vars) => {
      const after = result.balance_after_micro ?? 0;
      const before = byId.get(vars.userId)?.balance_micro;
      // 票 59 乙-7：从「余额不足」回到线以上时明说「已恢复」（用充值返回的 balance_after_micro
      // 与列表里的当前余额比较；不依赖下一次树刷新，失败也不会误报）。
      announceSaveApplied(
        recoveredFromShortage(before, after)
          ? "已恢复，调用可以继续 · 当前余额 " + fmtMoney(after, "USD")
          : "充值已生效 · 当前余额 " + fmtMoney(after, "USD"),
      );
      setTopupUser(null);
      reload();
      invalidateFundsCaches(queryClient, [vars.userId]);
    },
    // F04：充值失败（含明确 4xx 与结果不确定）由 TopupDialog 的 Alert 错误区唯一展示并保持打开。
  });

  const adjust = useMutation({
    mutationFn: (vars: {
      userId: string;
      deltaMicro: number;
      note: string;
      idempotencyKey: string;
    }) => {
      // 入口已按 billing:credit 隐藏；提交边界再守一次，防止绕过 UI 直接触发调账请求。
      if (!canCredit) {
        return Promise.reject(
          new Error("当前账号没有授信权限（billing:credit），不能执行调账；如需改动余额，请联系管理员授予该权限。"),
        );
      }
      return submitAdjust(controlPlane.users, vars);
    },
    onSuccess: (result, vars) => {
      const after = result.balance_after_micro ?? 0;
      const before = byId.get(vars.userId)?.balance_micro;
      announceSaveApplied(
        recoveredFromShortage(before, after)
          ? "已恢复，调用可以继续 · 当前余额 " + fmtMoney(after, "USD")
          : "余额已调整 · 当前余额 " + fmtMoney(after, "USD"),
      );
      setAdjustUser(null);
      reload();
      invalidateFundsCaches(queryClient, [vars.userId]);
    },
    // F04：调账失败由 BalanceAdjustDialog 的 errorText 就地展示并保持打开。
  });

  const deleteUser = useMutation({
    mutationFn: (id: string) => controlPlane.users.remove(id),
    onSuccess: () => {
      announceSaveApplied("用户已删除 · 软删除，余额与流水保留存档");
      setDeleteTarget(null);
      reload();
    },
    onError: (error) => {
      setDeleteTarget(null);
      announceSaveFailed(error, describeApiError(error));
    },
  });

  // 票 154：data 先算出来——勾选列、全选与批量回执都要用它。
  const data = useMemo<UserTreeNode[]>(
    () => (view === "tree" ? treeRows.map((row) => row.node) : (listQuery.data?.items ?? [])),
    [view, treeRows, listQuery.data],
  );
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batchTopupOpen, setBatchTopupOpen] = useState(false);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchConfirm, setBatchConfirm] = useState<{
    action: "enable" | "disable";
    count: number;
    names: string[];
  } | null>(null);
  const [batchReceipt, setBatchReceipt] = useState<BatchReceipt | null>(null);
  const [batchFailure, setBatchFailure] = useState<BatchFailure | null>(null);
  const batchNamesRef = useRef<Record<string, string>>({});
  // 软删后的行不能再操作：勾选列对它们留空，全选也只覆盖可选的行。
  const selectableRows = useMemo(() => data.filter((row) => row.status !== "deleted"), [data]);
  // 换视图/翻页/改筛选后，勾中但已不在跟前的行自动掉出选择——批量动作只作用于眼前这些行，
  // 不会「看着第一页，删掉的是上一页」。
  useEffect(() => {
    const visible = new Set(selectableRows.map((row) => row.id));
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(Array.from(prev).filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [selectableRows]);
  const toggleRow = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () =>
    setSelected(selectionAfterToggleAll(selectableRows, selected, (row) => row.id));

  /** 提交前快照用户显示名：结果返回后即使行被刷新或软删，页内回执仍能点名对象。 */
  const rememberBatchNames = (ids: Iterable<string>) => {
    const names: Record<string, string> = {};
    for (const id of ids) names[id] = byId.get(id)?.name ?? id;
    batchNamesRef.current = names;
  };
  /** 批量操作成功：回执留在页内直到用户关闭（FB-05），不依赖短时 toast。 */
  const showBatchReceipt = (
    title: string,
    result: { changed: string[]; missing: string[]; failed: Array<{ id: string; message: string }> },
  ) => {
    setBatchFailure(null);
    setBatchReceipt({
      title,
      outcome: { changed: result.changed, missing: result.missing, failed: result.failed },
      names: batchNamesRef.current,
    });
  };
  const askBatchToggle = (action: "enable" | "disable") => {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    setBatchConfirm({
      action,
      count: ids.length,
      names: ids.map((id) => byId.get(id)?.name ?? id),
    });
  };

  /** 批量启停/充值（票 154）：一次请求一批，回执逐条写清谁生效、谁已不存在、谁被拒。 */
  const batchAction = useMutation({
    mutationFn: (vars: {
      action: "enable" | "disable" | "topup";
      amountMicro?: number;
      note?: string;
      idempotencyKey?: string;
      /** 批量充值的失效对象快照：提交时捕获，成功后逐个失效账本。 */
      userIds?: string[];
    }) => submitUserBatch(controlPlane.users, selected, vars),
    onSuccess: (result, vars) => {
      showBatchReceipt(BATCH_TITLES[vars.action], result);
      // 勾选只在成功后清：被拒时（409）留着，去掉拦路的那几行再提交。
      setSelected(new Set());
      setBatchTopupOpen(false);
      reload();
      if (vars.action === "topup") {
        invalidateFundsCaches(queryClient, vars.userIds ?? Array.from(selected));
      }
    },
    onError: (error, vars) => {
      // 批量充值的错误在 TopupDialog 内就地展示；批量启停失败留在页内回执区。
      if (vars.action !== "topup") {
        setBatchReceipt(null);
        setBatchFailure({ title: BATCH_TITLES[vars.action], message: describeApiError(error) });
      }
    },
  });

  /** 批量删除：整批预检，一行不可删或一个 id 已不存在就整批都不删（后端 409）。 */
  const batchDelete = useMutation({
    mutationFn: (ids: string[]) => controlPlane.users.batchDelete(ids),
    onSuccess: (result) => {
      showBatchReceipt(BATCH_TITLES.delete, result);
      setSelected(new Set());
      setBatchDeleteOpen(false);
      reload();
    },
    onError: (error) => {
      setBatchDeleteOpen(false);
      setBatchReceipt(null);
      setBatchFailure({ title: BATCH_TITLES.delete, message: describeApiError(error) });
    },
  });
  const batchPending = batchAction.isPending || batchDelete.isPending;
  const batchPendingReason = "上一批还在提交，先等结果回来";

  const renderName = (user: UserTreeNode, level?: number) => (
    <div
      className="flex items-center gap-1.5"
      style={level === undefined ? undefined : { paddingLeft: level * 14 }}
    >
      {level !== undefined && level > 0 && <span className="text-2xs text-faint">└</span>}
      <HoverInfo side="top" align="start" label={"用户 " + user.name} content={user.name}>
        <div className="min-w-0 truncate font-medium text-title">{user.name}</div>
      </HoverInfo>
    </div>
  );

  // 勾选列（票 154）：冻结只给标识列与操作列，勾选列不冻结、不进列设置；
  // 已删除的行留空（不可再操作），表头是全选当前视图里可选的行。
  const selectColumn = selectionColumn<UserTreeNode>({
    rows: selectableRows,
    selected,
    rowId: (row) => row.id,
    rowName: (row) => row.name,
    onToggleAll: toggleAll,
    onToggleRow: (row) => toggleRow(row.id),
    renderCell: (row, checkbox) => (row.status === "deleted" ? null : checkbox),
  });

  const columns: TableColumn<UserTreeNode>[] = [
    ...(canUpdate || canDelete ? [selectColumn] : []),
    {
      key: "user",
      label: "用户名称",
      // 标识列在最左但不冻结（维护者 2026-12-15 裁定取消左冻结）：横向滚动时随表格走。
      identifier: true,
      width: "13rem",
      sortable: true,
      sortValue: (row) => row.name,
      cell: (row) =>
        renderName(row, view === "tree" ? treeLevel.get(row.id) : undefined),
    },
    {
      key: "username",
      label: "登录帐户",
      sortable: true,
      sortValue: (row) => row.username,
      cell: (row) => (
        <span className="font-mono text-2sm text-muted-foreground">{row.username}</span>
      ),
    },
    {
      key: "role",
      label: "角色",
      sortable: true,
      sortValue: (row) => row.role,
      cell: (row) => (
        <span className="text-2sm">{roleName.get(row.role) ?? row.role}</span>
      ),
    },
    {
      key: "balance_micro",
      label: "余额",
      numeric: true,
      sortable: true,
      sortValue: (row) => row.balance_micro,
      cell: (row) => {
        const user = row;
        const shortage = user.status !== "deleted" && isBalanceInsufficient(user.balance_micro);
        return (
          <div className="flex items-center justify-end gap-1.5">
            <span className="tnum text-title">{fmtMoney(user.balance_micro, "USD")}</span>
            {shortage ? <StatusBadge tone="warning">{BALANCE_SHORTAGE_LABEL}</StatusBadge> : null}
          </div>
        );
      },
    },
    {
      key: "keys",
      label: "密钥数",
      numeric: true,
      // 缺值显示「-」而不是 0（规范 9.3）：同表的层级列同样以「-」表示缺失。
      cell: (row) => <span className="tnum text-2sm">{fmtInt(row.key_count)}</span>,
    },
    {
      key: "parent",
      label: "层级",
      cell: (row) => {
        const parentId = row.parent_user_id;
        const parent = parentId === null ? undefined : byId.get(parentId);
        return <span className="text-2sm text-muted-foreground">{parent?.name ?? "-"}</span>;
      },
    },
    {
      key: "actions",
      label: "操作",
      sticky: "right",
      cell: (row) => {
        const user = row;
        if (user.status === "deleted") return <span className="text-2xs text-faint">已删除</span>;
        const isRoot = rootIds.includes(user.id);
        const isSelf = me?.id === user.id;
        // 自己的密码走旧密码验证；他人的密码只允许严格后代（后端同样收紧，前端只做显隐）。
        const passwordMode = resolvePasswordChangeMode({
          isSelf,
          canUpdate,
          isDescendant: me !== null && me !== undefined && isStrictDescendant(user.id, me.id, byId),
        });
        const disabledNow = user.status === "disabled";
        return (
          <div className="flex items-center gap-1.5">
            {canCredit && (
              <ActionButton action="recharge" size="sm" onClick={() => setTopupUser(user)}>
                充值
              </ActionButton>
            )}
            {/* W6 ticket 11：操作列单行不换行（票 10 防回潮规则）后，多操作在基础档放不下
                （实测冻结列宽 > 375 视口，贴边失效）。调账/流水 sm 起显示；基础档保留
                充值/密码/编辑/删除，启停收进「编辑」弹窗（user story 28 的窄屏策略）。 */}
            {canCredit && (
              <span className="hidden items-center gap-1.5 sm:inline-flex">
                <ActionButton
                  action="adjustBalance"
                  size="sm"
                  onClick={() => setAdjustUser(user)}
                >
                  {BALANCE_ADJUST_ACTION_LABEL}
                </ActionButton>
              </span>
            )}
            {canReadLedger && (
              <span className="hidden items-center gap-1.5 sm:inline-flex">
                <ActionButton
                  action="transactions"
                  size="sm"
                  onClick={() => setLedgerUser(user)}
                >
                  流水
                </ActionButton>
              </span>
            )}
            {passwordMode !== null && (
              // 密码入口：自己的改密是账号自助入口（user story：用户管理里能找到自己的改密），
              // 不像调账/流水那样在基础档收起；375 仍保留，避免手机上只能去顶栏找。
              <ActionButton
                action="resetKey"
                size="sm"
                onClick={() => {
                  // 重置他人密码会立即作废旧密码并注销其会话；自己的改密需要旧密码，不加确认。
                  if (passwordMode === "descendant") {
                    setPasswordConfirmTarget({ user, mode: passwordMode });
                  } else {
                    setPasswordTarget({ user, mode: passwordMode });
                  }
                }}
              >
                {PASSWORD_ACTION_LABELS[passwordMode]}
              </ActionButton>
            )}
            {/* 基础档操作列只放 4 个图标：充值/密码/编辑/删除。启停收进「编辑」弹窗
                （编辑里本就有状态选择），给密码按钮让出位置；sm 起恢复独立启停按钮。 */}
            {canUpdate && (
              <span className="hidden items-center gap-1.5 sm:inline-flex">
                {disabledNow ? (
                  <ActionButton
                    action="enable"
                    size="sm"
                    disabled={patchStatus.isPending}
                    onClick={() =>
                      patchStatus.mutate({
                        id: user.id,
                        status: "active",
                        ...(user.version !== undefined ? { version: user.version } : {}),
                      })
                    }
                  >
                    启用
                  </ActionButton>
                ) : isRoot || isSelf ? (
                  // 不可关闭时保留动作位置，直接置灰；原因放 title，不在表格里堆文字。
                  <ActionButton
                    action="disable"
                    size="sm"
                    disabled
                    title={isSelf ? "当前账号不可关闭" : "根用户不可关闭"}
                  >
                    关闭
                  </ActionButton>
                ) : (
                  <ActionButton
                    action="disable"
                    size="sm"
                    disabled={patchStatus.isPending}
                    onClick={() =>
                      patchStatus.mutate({
                        id: user.id,
                        status: "disabled",
                        ...(user.version !== undefined ? { version: user.version } : {}),
                      })
                    }
                  >
                    关闭
                  </ActionButton>
                )}
              </span>
            )}
            {canUpdate && (
              <ActionButton action="edit" size="sm" onClick={() => setEditing(user)}>
                编辑
              </ActionButton>
            )}
            {canDelete &&
              (isRoot ? (
                <ActionButton action="delete" size="sm" disabled title="根用户不可删除">
                  删除
                </ActionButton>
              ) : (
                <ActionButton action="delete" size="sm" onClick={() => setDeleteTarget(user)}>
                  删除
                </ActionButton>
              ))}
          </div>
        );
      },
    },
  ];

  // W6 ticket 11（user story 41/43）：关闭/已删除用户行微灰；关闭行默认置尾。
  // 置尾只在列表视图生效（树视图保持层级顺序，user story 42），closedLast 在下方按 view 条件传入。

  return (
    // 票 81 一屏布局：页签内容区吃满剩余高度，工具条固定在顶部，
    // 表格（DataTable fill）在自己的滚动区里滚、分页贴底。
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <div className="flex items-center rounded-md border border-border p-0.5">
          <Button
            variant={view === "tree" ? "primary" : "ghost"}
            size="sm"
            onClick={() => setView("tree")}
          >
            树视图
          </Button>
          <Button
            variant={view === "list" ? "primary" : "ghost"}
            size="sm"
            onClick={() => setView("list")}
          >
            列表
          </Button>
        </div>
        <p className="text-2sm text-faint">
          共 <span className="tnum">{total}</span>
          {isList && listQuery.data?.total_capped ? " 以上" : ""} 位用户 ·
          {isList ? "列表查询走服务端分页/搜索/排序" : "树视图按层级展开"}
        </p>
        <Button
          variant="secondary"
          size="sm"
          className="ml-auto"
          data-slot="users-refresh"
          loading={loading || refreshing || listQuery.isFetching}
          loadingLabel="刷新中…"
          onClick={reload}
        >
          <ACTION_ICONS.refresh className="h-3.5 w-3.5" /> 刷新
        </Button>
      </div>

      {/* 票 154：勾选后出现批量条（树视图与列表通用）。动作按权限显形：
          启停/充值要 users:update，删除要 users:delete（规范 7.10）。
          树视图没有 DataTable 工具条可挂，所以这条用 standalone 变体留在表格上方。 */}
      {selected.size > 0 && (
      <BulkBar
        count={selected.size}
        unit="位用户"
        variant="standalone"
        disabled={batchPending}
        disabledReason={batchPendingReason}
        onClear={() => setSelected(new Set())}
      >
        {canUpdate && (
          <>
            <BulkBarAction
              action="enable"
              variant="secondary"
              disabled={batchPending}
              title={batchPending ? batchPendingReason : undefined}
              onClick={() => askBatchToggle("enable")}
            >
              批量启用
            </BulkBarAction>
            <BulkBarAction
              action="disable"
              variant="secondary"
              disabled={batchPending}
              title={batchPending ? batchPendingReason : undefined}
              onClick={() => askBatchToggle("disable")}
            >
              批量关闭
            </BulkBarAction>
          </>
        )}
        {canCredit && (
          <BulkBarAction
            action="recharge"
            variant="secondary"
            disabled={batchPending}
            title={batchPending ? batchPendingReason : undefined}
            onClick={() => {
              batchAction.reset();
              setBatchTopupOpen(true);
            }}
          >
            批量充值
          </BulkBarAction>
        )}
        {canDelete && (
          <BulkBarAction
            action="delete"
            disabled={batchPending}
            title={batchPending ? batchPendingReason : undefined}
            onClick={() => setBatchDeleteOpen(true)}
          >
            批量删除
          </BulkBarAction>
        )}
      </BulkBar>
      )}

      {batchReceipt !== null ? (
        <BatchReceiptAlert receipt={batchReceipt} onDismiss={() => setBatchReceipt(null)} />
      ) : null}
      {batchFailure !== null ? (
        <BatchFailureAlert failure={batchFailure} onDismiss={() => setBatchFailure(null)} />
      ) : null}

      {!canCredit && (canUpdate || canCreate) ? (
        <p className="shrink-0 rounded-lg border border-border bg-surface px-3 py-2.5 text-2sm text-faint">
          当前账号没有授信权限（billing:credit）：充值、调账、批量充值与新建用户时的初始余额不可用；如需改动余额，请联系管理员授予该权限。
        </p>
      ) : null}

      <ConflictNotice
        error={patchStatus.error}
        reloading={listQuery.isFetching}
        onReload={() => {
          patchStatus.reset();
          reload();
        }}
      />

      {isList && listQuery.isError && listQuery.data !== undefined ? (
        <StaleDataNotice
          what="用户列表"
          onRetry={() => void listQuery.refetch()}
          retrying={listQuery.isFetching}
        />
      ) : null}

      {nodes.length === 0 && !loading && !(isList && listQuery.isError) ? (
        <EmptyState
          title="还没有用户"
          description={
            canCreate
              ? "用户是登录账号，也是余额和连接密钥的归属；先建第一位用户，或检查当前账号的数据范围。"
              : "当前账号没有可见的用户。需要查看时，请让上级账号把数据范围调大。"
          }
          action={
            canCreate ? (
              <Button variant="secondary" size="sm" onClick={() => onCreateOpenChange(true)}>
                新建用户
              </Button>
            ) : undefined
          }
        />
      ) : (
        <DataTable
        filterCount={tagsForView.length}
          fill
          // 票 185 回归：这张表在并表之前就是 h-10 档，保持不变（紧凑档是迁走表格的基线）。
          density="regular"
          columns={columns}
          data={data}
          focusRow={focusId ? (row) => row.id === focusId : undefined}
          loading={isList ? listQuery.isPending : loading}
          error={
            isList && listQuery.isError && listQuery.data === undefined
              ? (listQuery.error as Error).message
              : undefined
          }
          onRetry={isList ? () => void listQuery.refetch() : undefined}
          pageSize={25}
          filterPlaceholder={isList ? undefined : "筛选用户名称 / 登录帐户"}
          emptyText={
            isList
              ? hasFilters
                ? "没有匹配的用户"
                : "没有用户"
              : roleFilter !== null && filteredNodes.length === 0
                ? "没有该角色的用户"
                : "没有用户"
          }
          emptyDescription={
            isList
              ? hasFilters
                ? filterEmptyDescription(activeTags, "换个关键词，或清除筛选条件重试。")
                : "用户列表为空：先新建用户，或检查当前账号的数据范围。"
              : roleFilter !== null && filteredNodes.length === 0
                ? "当前条件：角色：" +
                  (roleName.get(roleFilter) ?? roleFilter) +
                  "。清除角色筛选看全部用户，或先在角色页给该角色分配成员。"
                : "用户列表为空：先新建用户，或检查当前账号的数据范围。"
          }
          emptyAction={
            hasFilters ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={isList ? () => listState.clearFilters() : () => listState.setFilter("role", "")}
              >
                清除筛选
              </Button>
            ) : canCreate ? (
              <Button variant="secondary" size="sm" onClick={() => onCreateOpenChange(true)}>
                新建用户
              </Button>
            ) : undefined
          }
          filterTags={
            <FilterTags
              tags={tagsForView}
              onClearAll={isList ? () => listState.clearFilters() : () => listState.setFilter("role", "")}
            />
          }
          storageKey="slipstream.cols.users"
          rowTone={userRowTone}
          paging={
            isList
              ? serverPaging({
                  offset,
                  pageSize,
                  total: listQuery.data?.total ?? 0,
                  totalCapped: listQuery.data?.total_capped ?? false,
                  onPageChange: listState.setPage,
                  onPageSizeChange: listState.setPageSize,
                  sort,
                  onSortChange: (next) => listState.setSort(next),
                  sortableColumns: [...SORTABLE_COLUMNS],
                  search: filters.q,
                  onSearchChange: (value) => listState.setFilter("q", value),
                  searchPlaceholder: "搜索用户名 / 登录帐户",
                  searchGrow: true,
                  // 空态含视图/角色的语义（树视图「没有该角色的用户」+ 新建出口），
                  // 暂不并入 DataTable 的 noMatch 分派（票 193 的遗留，见交底）。
                  toolbar: (
                    <>
                      <FilterSelect
                        value={filters.status}
                        onValueChange={(value) => listState.setFilter("status", value)}
                        options={STATUS_OPTIONS}
                        counts={filterCounts}
                        countGroup="status"
                        allValue="all"
                        label="用户状态"
                      />
                      <FilterSelect
                        value={roleFilter ?? SELECT_ALL_VALUE}
                        onValueChange={(value) =>
                          listState.setFilter("role", value === SELECT_ALL_VALUE ? "" : value)
                        }
                        options={[
                          ALL_ROLE_OPTION,
                          ...roleOptions.map((role) => ({ value: role.key, label: role.name })),
                        ]}
                        counts={filterCounts}
                        countGroup="role"
                        allValue={SELECT_ALL_VALUE}
                        label="用户角色"
                      />
                    </>
                  ),
                })
              : undefined
          }
        />
      )}

      {canCreate && (
        <CreateUserDialog
          open={createOpen}
          pending={createUser.isPending}
          canCredit={canCredit}
          errorText={createUser.error ? saveFailureReason(createUser.error) : null}
          roles={roleOptions}
          parents={parents}
          onClose={() => onCreateOpenChange(false)}
          onSubmit={(values) => createUser.mutate(values)}
        />
      )}

      <EditUserDialog
        user={editing}
        open={editing !== null}
        pending={editUser.isPending}
        errorText={
          conflictNoticeOf(editUser.error) === null && editUser.error
            ? saveFailureReason(editUser.error)
            : null
        }
        conflictError={editUser.error}
        reloading={editUser.isPending}
        onReload={() => {
          if (editing === null) return;
          void reloadLatestRow(
            () => loadUserLatest(editing.id),
            (latest) => {
              setEditing(latest);
              editUser.reset();
            },
          );
        }}
        roles={roleOptions}
        parents={parents}
        rootIds={rootIds}
        onClose={() => setEditing(null)}
        onSubmit={(values) => {
          if (editing === null) return;
          editUser.mutate({
            id: editing.id,
            values,
            ...(editing.version !== undefined ? { version: editing.version } : {}),
          });
        }}
      />

      <TopupDialog
        userName={topupUser?.name ?? ""}
        targetKey={topupUser?.id ?? ""}
        open={topupUser !== null}
        pending={topup.isPending}
        submitLocked={isUncertainWriteError(topup.error)}
        errorText={topup.error ? saveFailureReason(topup.error) : null}
        onClose={() => {
          // 超时关窗 = 刷新核对：重读列表（余额与流水），并清掉超时锁（票 141）。
          if (topup.error) {
            topup.reset();
            reload();
          }
          setTopupUser(null);
        }}
        onSubmit={(values) => {
          if (topupUser === null) return;
          topup.mutate({ userId: topupUser.id, ...values });
        }}
      />

      {/* 票 154：批量充值复用同一个充值弹窗，金额口径是「每位选中用户各加同一金额」
          （维护者 2026-12-14 确认）。 */}
      <TopupDialog
        userName={"已选 " + selected.size + " 位用户 · 每位各加同一金额"}
        targetKey={batchFundsTarget(selected)}
        open={batchTopupOpen}
        pending={batchAction.isPending}
        submitLocked={isUncertainWriteError(batchAction.error)}
        errorText={batchAction.error ? saveFailureReason(batchAction.error) : null}
        onClose={() => {
          // 超时关窗 = 刷新核对：重读列表（余额与流水）并清掉超时锁（票 141 / 审计 A06）。
          if (batchAction.error) {
            batchAction.reset();
            reload();
          }
          setBatchTopupOpen(false);
        }}
        onSubmit={(values) => {
          const userIds = Array.from(selected);
          rememberBatchNames(userIds);
          batchAction.mutate({
            action: "topup",
            amountMicro: values.amountMicro,
            note: values.note,
            idempotencyKey: values.idempotencyKey,
            userIds,
          });
        }}
      />

      <BalanceAdjustDialog
        userName={adjustUser?.name ?? ""}
        targetKey={adjustUser?.id ?? ""}
        open={adjustUser !== null}
        pending={adjust.isPending}
        submitLocked={isUncertainWriteError(adjust.error)}
        errorText={adjust.error ? saveFailureReason(adjust.error) : null}
        onClose={() => {
          if (adjust.error) {
            adjust.reset();
            reload();
            if (adjustUser !== null) {
              void queryClient.invalidateQueries({ queryKey: ["user-ledger", adjustUser.id] });
            }
          }
          setAdjustUser(null);
        }}
        onSubmit={(values) => {
          if (!canCredit || adjustUser === null) return;
          adjust.mutate({ userId: adjustUser.id, ...values });
        }}
      />

      <LedgerDrawer
        userId={ledgerUser?.id ?? null}
        userName={ledgerUser?.name ?? ""}
        onClose={() => setLedgerUser(null)}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={"删除用户「" + (deleteTarget?.name ?? "") + "」？"}
        description="删除后该用户立即失效、不可再登录且界面不再展示（软删除：余额与流水保留存档）；有下级的用户需先迁移或删除下级，根用户不可删除。"
        confirmLabel="删除用户"
        destructive
        onConfirm={() => {
          if (deleteTarget === null) return;
          deleteUser.mutate(deleteTarget.id);
        }}
      />

      {/* 票 154：批量删除走强确认（规范 10.3）：写明条数与后果，并要求输入确认词。 */}
      <ConfirmDialog
        open={batchDeleteOpen}
        onOpenChange={setBatchDeleteOpen}
        title={"删除选中的 " + selected.size + " 位用户？"}
        description={
          "将软删除这 " +
          selected.size +
          " 位用户：立即失效、不可再登录，余额与流水保留存档。有下级的用户与根用户不能删除：选中里只要有一个删不掉，整批都不会删除。"
        }
        confirmLabel="删除用户"
        requireInput="删除"
        destructive
        onConfirm={() => {
          rememberBatchNames(selected);
          setBatchFailure(null);
          setBatchReceipt(null);
          batchDelete.mutate(Array.from(selected));
        }}
      />

      {/* A43-06：批量启停属于 L2 批量修改，先确认对象/数量/后果，默认焦点在取消。 */}
      {batchConfirm !== null ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setBatchConfirm(null);
          }}
          title={
            (batchConfirm.action === "disable" ? "关闭" : "启用") +
            "选中的 " +
            batchConfirm.count +
            " 位用户？"
          }
          description={
            "将" +
            (batchConfirm.action === "disable" ? "关闭" : "启用") +
            "选中的 " +
            batchConfirm.count +
            " 位用户：" +
            batchConfirm.names.slice(0, 5).join("、") +
            (batchConfirm.count > 5 ? " 等 " + batchConfirm.count + " 位" : "") +
            (batchConfirm.action === "disable"
              ? "。关闭后这些账号不能登录，可再次启用恢复。"
              : "。启用后这些账号恢复可登录。") +
            "确认后整批提交；个别已不存在或被拒绝的对象会逐条列在页内回执。"
          }
          confirmLabel={batchConfirm.action === "disable" ? "批量关闭" : "批量启用"}
          destructive={batchConfirm.action === "disable"}
          initialFocus="cancel"
          onConfirm={() => {
            if (batchConfirm === null) return;
            const action = batchConfirm.action;
            setBatchConfirm(null);
            setBatchFailure(null);
            setBatchReceipt(null);
            rememberBatchNames(selected);
            batchAction.mutate({ action });
          }}
        />
      ) : null}

      <OneTimeSecretDialog
        open={oneTimeSecret !== null}
        title={oneTimeSecret?.title ?? ""}
        description="初始密码仅显示一次，请立即复制保存；关闭后不再可见。"
        secret={oneTimeSecret?.secret ?? ""}
        onClose={() => setOneTimeSecret(null)}
      />

      <ConfirmDialog
        open={passwordConfirmTarget !== null}
        onOpenChange={(open) => {
          if (!open) setPasswordConfirmTarget(null);
        }}
        title={"重置用户「" + (passwordConfirmTarget?.user.name ?? "") + "」的密码？"}
        description="将重置 1 个账号的密码：旧密码立即失效，该账号已登录的会话全部注销，需要把新密码告知本人。确认后进入设置新密码。"
        confirmLabel="重置密码"
        destructive
        onConfirm={() => {
          if (passwordConfirmTarget === null) return;
          setPasswordTarget(passwordConfirmTarget);
          setPasswordConfirmTarget(null);
        }}
      />

      <ChangePasswordDialog
        open={passwordTarget !== null}
        mode={passwordTarget?.mode ?? "self"}
        {...(passwordTarget?.mode === "descendant" && passwordTarget !== null
          ? { userId: passwordTarget.user.id }
          : {})}
        userName={passwordTarget?.user.name ?? ""}
        onClose={() => setPasswordTarget(null)}
      />
    </div>
  );
}
