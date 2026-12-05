/** 管理用户 / 用户（API 消费者）两页的本地类型：字段与后端 snake_case 一一对应，不做二次改名。 */

/** 角色 key 由后端 admin_roles 决定：内置 admin/customer/reseller，可加自定义角色。 */
export type AdminRole = string;

/** 账本条目类型（ADb-011：charge 为负 delta）。 */
export type LedgerKind = "charge" | "topup" | "refund" | "adjust";

/** GET /api/v1/ledger 的返回项（票 50 合并后的唯一账本，按 user_id 过滤）。 */
export interface LedgerEntry {
  id: string;
  kind: LedgerKind;
  delta_micro: number;
  balance_after_micro: number;
  currency: string;
  ref_type: string | null;
  ref_id: string | null;
  note: string;
  created_by: string;
  created_at_ms: number;
  /** 旧 mock 的账本行用 ts（ISO 字符串）；真实接口用 created_at_ms。 */
  ts?: string;
}
