/**
 * 配置版本状态的展示层词表。
 *
 * 状态值与类型唯一来源是生成的契约（web/src/generated/contract.ts 的 RevisionStatus，
 * 后端 rollout.RevisionStatus 随 OpenAPI 下发）；本文件只保留标签/色调映射。
 */
import { RevisionStatus } from "@/generated/contract";

export type RevisionStatusTone = "success" | "neutral" | "danger";

export interface RevisionStatusMeta {
  label: string;
  tone: RevisionStatusTone;
}

/** Record 让新增状态漏配时在 tsc 阶段直接失败。 */
const REVISION_STATUS_META: Record<RevisionStatus, RevisionStatusMeta> = {
  active: { label: "已生效", tone: "success" },
  superseded: { label: "已被替代", tone: "neutral" },
  failed: { label: "失败", tone: "danger" },
};

export function isRevisionStatus(value: string | null | undefined): value is RevisionStatus {
  return value != null && (Object.values(RevisionStatus) as string[]).includes(value);
}

/**
 * 已知状态走穷尽映射；后端未来新增状态时原样显示并降级为中性色，避免白屏。
 */
export function revisionStatusMeta(status: string | null | undefined): RevisionStatusMeta {
  if (isRevisionStatus(status)) return REVISION_STATUS_META[status];
  return { label: status || "未知", tone: "neutral" };
}
