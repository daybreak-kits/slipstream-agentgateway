import type {
  BalanceAdjust,
  BalanceChangeOut,
  BalanceTopup,
  LedgerEntryOut,
  RefundCreate,
  UserBatchResultOut,
  UserBulk,
  UserCreate,
  UserCreatedOut,
  UserDeletedOut,
  UserPasswordOut,
  UserPasswordSet,
  UserUpdate,
} from "@/generated/contract";
import type { UserTreeResponse, UserTreeNode } from "@/types";

import type { FilterCounts, UserFilterCountsQuery } from "./filter-counts";
import type { ListEnvelope, ListQuery, OperationOptions } from "../types";

/** 创建用户的响应：一次性初始密码只在这一条路径出现（ADR-019）。 */
export type CreatedUser = UserCreatedOut;

/** 余额变动结果：变动后的余额与对应的账本行 id。 */
export type BalanceResult = BalanceChangeOut;

/** 退款请求体：user_id 由路径给出，调用层不需要重复填写。 */
export type RefundInput = Omit<RefundCreate, "user_id">;

/** 设置后代密码的结果：回显登录名，提示目标已有会话注销。 */
export type PasswordSetResult = UserPasswordOut;

/** 删除（软删）结果。 */
export type DeleteUserResult = UserDeletedOut;

/** 批量动作的回执：changed=生效的 id、missing=已不存在、failed=逐条被拒的原因（票 154）。 */
export type UserBatchResult = UserBatchResultOut;

/**
 * 统一用户表（ADR-019）操作：列表/树/CRUD/余额/密码/流水。
 * 分页、树展开与权限键判定留在适配器与页面；这里只给域语义。
 */
export interface UsersOperations {
  /** GET /api/v1/users：按调用者作用域可见的用户列表（扁平，服务端分页）。 */
  list(query?: ListQuery, options?: OperationOptions): Promise<ListEnvelope<UserTreeNode>>;
  /** GET /api/v1/users/filter-counts：状态与角色的命中数（另一维度与关键词照常生效）。 */
  filterCounts(
    query?: UserFilterCountsQuery,
    options?: OperationOptions,
  ): Promise<FilterCounts>;
  /** GET /api/v1/users/tree：扁平树 + 可见森林根，供用户面板渲染层级。 */
  tree(options?: OperationOptions): Promise<UserTreeResponse>;
  /** GET /api/v1/users/{id}：按 id 取单条（冲突后加载最新内容）。 */
  get(id: string, options?: OperationOptions): Promise<UserTreeNode>;
  /** POST /api/v1/users：创建账号；带初始余额时必须带幂等键（审计 A06）。 */
  create(body: UserCreate, idempotencyKey?: string): Promise<CreatedUser>;
  /** PATCH /api/v1/users/{id}：局部编辑（名字/角色/父级/状态）。 */
  update(id: string, body: UserUpdate): Promise<UserTreeNode>;
  /** DELETE /api/v1/users/{id}：软删除，余额与流水留档。 */
  remove(id: string): Promise<DeleteUserResult>;
  /** PATCH /api/v1/users/batch：批量启用/关闭/充值（一位同额）；充值时必须带幂等键（审计 A06）。 */
  batch(body: UserBulk, idempotencyKey?: string): Promise<UserBatchResult>;
  /** POST /api/v1/users/batch-delete：整批软删除；一行不可删或一个 id 已不存在就整批都不删（409）。 */
  batchDelete(ids: string[]): Promise<UserBatchResult>;
  /** PUT /api/v1/users/{id}/password：设置严格后代的新密码；目标已有会话注销。 */
  setPassword(id: string, body: UserPasswordSet): Promise<PasswordSetResult>;
  /** POST /api/v1/users/{id}/balance：充值（幂等键见票 172）。 */
  topup(id: string, body: BalanceTopup, idempotencyKey?: string): Promise<BalanceResult>;
  /** POST /api/v1/users/{id}/balance/adjust：手工调整（正负均可）。 */
  adjust(id: string, body: BalanceAdjust, idempotencyKey?: string): Promise<BalanceResult>;
  /** POST /api/v1/users/{id}/balance/refund：按正金额退回一笔花费（kind=refund）。 */
  refund(id: string, body: RefundInput, idempotencyKey?: string): Promise<BalanceResult>;
  /** GET /api/v1/ledger?user_id={id}：流水（合并后的唯一账本，服务端分页）。 */
  ledger(
    id: string,
    query?: ListQuery,
    options?: OperationOptions,
  ): Promise<ListEnvelope<LedgerEntryOut>>;
}
