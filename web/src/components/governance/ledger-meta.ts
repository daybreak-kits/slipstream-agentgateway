import type { LedgerKind } from "./types";

/**
 * 账本类型顺序 = 界面筛选顺序；kinds 与后端 balances 的 kind 词表一致。
 * refund 仅用于查看既有历史流水：专用退款写入已移除，新的余额调整一律写入 adjust。
 */
export const LEDGER_KINDS: readonly LedgerKind[] = ["topup", "charge", "refund", "adjust"];

export const KIND_LABEL: Record<LedgerKind, string> = {
  topup: "充值",
  charge: "消费",
  refund: "历史退款（只读）",
  adjust: "调整",
};

export const KIND_TONE: Record<LedgerKind, "success" | "info" | "warning" | "neutral"> = {
  topup: "success",
  charge: "info",
  refund: "warning",
  adjust: "neutral",
};

/** 契约里 kind 是自由字符串（LedgerEntryOut.kind: string），界面只认词表四值。 */
function isLedgerKind(value: string): value is LedgerKind {
  return (LEDGER_KINDS as readonly string[]).includes(value);
}

/** 账本行的类型文案：词表外的值原样显示，后端新增枚举时不白屏（票 196）。 */
export function ledgerKindLabel(kind: string): string {
  return isLedgerKind(kind) ? KIND_LABEL[kind] : kind || "未知";
}

/** 账本行的类型色调：词表外的值落中性。 */
export function ledgerKindTone(kind: string): "success" | "info" | "warning" | "neutral" {
  return isLedgerKind(kind) ? KIND_TONE[kind] : "neutral";
}
