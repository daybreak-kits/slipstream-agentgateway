import type { LedgerKind } from "./types";

/** 账本类型顺序 = 界面筛选顺序；kinds 与后端 balances 的 kind 词表一致。 */
export const LEDGER_KINDS: readonly LedgerKind[] = ["topup", "charge", "refund", "adjust"];

export const KIND_LABEL: Record<LedgerKind, string> = {
  topup: "充值",
  charge: "消费",
  refund: "退款",
  adjust: "调整",
};

export const KIND_TONE: Record<LedgerKind, "success" | "info" | "warning" | "neutral"> = {
  topup: "success",
  charge: "info",
  refund: "warning",
  adjust: "neutral",
};
