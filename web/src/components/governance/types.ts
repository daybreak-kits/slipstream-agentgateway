/**
 * 页面本地词表：角色 key 与账本 kind 在后端都是自由字符串，这里只定界面认识的取值。
 *
 * 行本身的字段用生成契约（如账本用 LedgerEntryOut）：手写行类型会与契约分叉（票 196）。
 */

/** 角色 key 由后端 admin_roles 决定：内置 admin/customer/reseller，可加自定义角色。 */
export type AdminRole = string;

/**
 * 账本条目类型（ADb-011：charge 为负 delta）。
 * refund 是既有历史流水的只读类型，不再产生新写入；新的余额增减统一记 adjust。
 */
export type LedgerKind = "charge" | "topup" | "refund" | "adjust";
