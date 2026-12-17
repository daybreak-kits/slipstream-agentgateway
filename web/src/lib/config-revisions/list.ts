/**
 * 配置版本页的规则（票 61）。
 *
 * - 默认只列人工下发的版本；打开「显示自动调整」后不再加 trigger 条件，把自动调整与
 *   回滚记录一并取出（筛选走后端，前端不拿一页数据自己筛）。
 * - 只有摘要的记录不能回滚、不能对比；自动调整的记录按 ADR-037 不作为回滚目标。
 * - 回滚与重试都走保存反馈的封装，这里只放它们的结果文案与请求原因。
 */
import { TriggerKind } from "@/generated/contract";
import type { SemanticTone } from "@/lib/semantic-tone";
import type { ConfigRevision } from "@/types";

/** 只留了摘要的标注文案（票 61：这样的行没有回滚按钮）。 */
export const SUMMARY_ONLY_LABEL = "只留了摘要";

const TRIGGER_LABELS: Record<TriggerKind, string> = {
  manual: "人工下发",
  auto: "自动调整",
  rollback: "回滚",
};

const TRIGGER_DESCRIPTIONS: Record<TriggerKind, string> = {
  manual: "人工下发：保存配置或手动点下发后留档的版本",
  auto: "自动调整：保存后系统自动下发留档的版本，默认不在列表里显示",
  rollback: "回滚：把基座网关切回旧版本后新生成的留档版本",
};

/** 触发原因的取值集合来自生成契约（票 196）：手抄三值会在后端加枚举时静默漏识别。 */
const TRIGGER_KINDS: readonly string[] = Object.values(TriggerKind);

function isTriggerKind(value: string | null | undefined): value is TriggerKind {
  return typeof value === "string" && TRIGGER_KINDS.includes(value);
}

const TRIGGER_TONES: Record<TriggerKind, SemanticTone> = {
  manual: "neutral",
  /** 自动调整是系统行为：用信息色和人工记录区分开。 */
  auto: "info",
  rollback: "warning",
};

/** 触发原因的中文短标签；未知值原样显示，避免后端新增枚举时白屏。 */
export function revisionTriggerLabel(trigger: string | null | undefined): string {
  if (isTriggerKind(trigger)) return TRIGGER_LABELS[trigger];
  return trigger || "未知";
}

/** 触发原因的色调：人工中性、自动调整信息色、回滚警告色。 */
export function revisionTriggerTone(trigger: string | null | undefined): SemanticTone {
  if (isTriggerKind(trigger)) return TRIGGER_TONES[trigger];
  return "neutral";
}

/** 触发原因的一句话说明（详情里用）。 */
export function revisionTriggerDescription(trigger: string | null | undefined): string {
  if (isTriggerKind(trigger)) return TRIGGER_DESCRIPTIONS[trigger];
  return "未知的触发原因：" + (trigger || "空");
}

/**
 * 列表的 trigger 筛选：默认只取人工下发的版本，开关打开后不加条件。
 * 返回给 controlPlane.config.revisions 的 filters，原样进查询串。
 */
export function revisionListFilters(showAll: boolean): Record<string, string> {
  return showAll ? {} : { trigger: "manual" };
}

/** 回滚/对比的资格判断只依赖这两列，便于测试与复用。 */
export type RevisionEligibility = Pick<ConfigRevision, "has_full_content" | "trigger">;

/**
 * 不能回滚的原因；可以回滚时返回 null。
 *
 * 摘要行没有完整内容可重新下发；自动调整的版本按 ADR-037 不作为回滚目标。
 */
export function revisionRollbackBlock(row: RevisionEligibility): string | null {
  if (!row.has_full_content) {
    return SUMMARY_ONLY_LABEL + "：完整内容已按保留上限清理，不能回滚，也不能参与文字对比";
  }
  if (row.trigger === "auto") {
    return "自动调整的版本不作为回滚目标；如需回到那一刻的配置，请选择相邻的人工下发版本";
  }
  return null;
}

/** 能不能回滚（摘要行与自动调整的记录都不给按钮）。 */
export function canRollbackRevision(row: RevisionEligibility): boolean {
  return revisionRollbackBlock(row) === null;
}

/**
 * 回滚成功后的结果说明（「已生效」下面那一行）。
 *
 * 后端在目标内容与当前生效版本一致时不会新增版本，直接返回上一个生效版本；
 * 这时按返回行的 trigger/reason 认出来，不谎称生成了新版本。
 */
export function rollbackAppliedDescription(
  target: Pick<ConfigRevision, "id">,
  result: Pick<ConfigRevision, "id" | "trigger" | "reason">,
): string {
  const archived = result.trigger === "rollback" && result.reason === "rollback to " + target.id;
  if (archived && result.id !== target.id) {
    return "已回滚到版本 " + target.id + "，生成新版本 " + result.id + "；基座网关已确认生效";
  }
  return "已回滚到版本 " + target.id + "；基座网关的配置本来就是这个版本，没有新增版本";
}

/** 失败行「重试」时提交的手动下发原因（写进新版本的备注）。 */
export function retryReason(row: Pick<ConfigRevision, "id"> | null): string {
  return row === null ? "配置版本：重试失败的下发" : "配置版本：重试失败的下发（" + row.id + "）";
}
