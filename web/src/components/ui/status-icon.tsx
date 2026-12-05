import { Ban, CircleHelp, Snowflake, type LucideIcon } from "lucide-react";

import { HoverInfo } from "@/components/ui/hover-info";
import { toneText, type SemanticTone } from "@/lib/semantic-tone";
import { formatDateTime, useTimezone, type TimezoneMode } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { ModelStatusKind } from "@/types";

/**
 * 行状态图标（W7 ticket 10 · D8 · spec User Story 34/35）。
 *
 * 有启用/关闭/冷却行操作的表格不再保留独立状态列（与操作列的启停按钮重复），
 * 状态改由「行底色 + 操作文案 + 状态图标」三处表达。图标只出现在模型名称旁，
 * 且只在非正常状态出现：正常模型不增加视觉噪音（US 34）。
 *
 *   - closed  已关闭，人工启用后恢复
 *   - cooling 冷却中，yyyy-mm-dd hh:mm:ss 后解除
 *   - unknown 状态未知（控制台不认识的状态，不装作正常）
 *
 * 悬浮详情走统一 HoverInfo 原语：鼠标 hover、键盘 Tab 聚焦、触屏轻点三路都能读，
 * 浮层 portal 到页面顶层，不被表格裁切。normal 状态直接返回 null——连占位都不留。
 */

/** 行状态：normal 不出图标，其余三态各有图标与悬浮详情。 */
export type StatusKind = ModelStatusKind;

/** 非 normal 的三种状态（本原语实际渲染的三态）。 */
type StatusIconKind = Exclude<StatusKind, "normal">;

const STATUS_ICONS: Record<StatusIconKind, LucideIcon> = {
  closed: Ban,
  cooling: Snowflake,
  unknown: CircleHelp,
};

/**
 * 语义色：关闭与冷却都=警示琥珀（同一行底色与协作徽章的状态色，W11 票 85 ③；
 * 两者靠图标形状与文案区分，不再用信息蓝另起一套）、未知=中性灰（不制造警报）。
 */
const STATUS_TONES: Record<StatusIconKind, SemanticTone> = {
  closed: "warning",
  cooling: "warning",
  unknown: "neutral",
};

export interface StatusIconProps {
  /** 行状态；normal 且没有周期冷却配置时不渲染任何东西。 */
  kind: StatusKind;
  /** 冷却解除时间（epoch 毫秒）；kind=cooling 时写进详情文案。 */
  cooldownUntilMs?: number;
  /** 已配置的周期冷却摘要（ruleSummary）：图标常驻，窗口外为灰色待命。 */
  schedule?: string;
  /** 附加说明（如周期规则摘要），接在状态文案之后。 */
  extra?: string;
  /** 触发元素附加类名。 */
  className?: string;
}

/**
 * 悬浮详情文案（单一事实源）：页面、门禁与验收都读这一份。
 * 冷却时间格式固定 yyyy-mm-dd hh:mm:ss（US 35），随数据刷新。
 */
export function statusDetailText(
  kind: StatusKind,
  cooldownUntilMs?: number,
  timezone: TimezoneMode = "local",
): string {
  if (kind === "closed") return "已关闭，人工启用后恢复";
  if (kind === "unknown") return "状态未知";
  if (kind === "normal") return "";
  if (!cooldownUntilMs) return "冷却中";
  return "冷却中，" + formatDateTime(cooldownUntilMs, timezone) + " 后解除";
}

export function StatusIcon({
  kind,
  cooldownUntilMs,
  schedule,
  extra,
  className,
}: StatusIconProps) {
  const { mode: timezone } = useTimezone();
  const active = kind !== "normal";
  // normal 且没有周期冷却：不出图标，也不留空占位（US 34）。
  if (!active && !schedule) return null;
  const standby = !active;
  const detail = active ? statusDetailText(kind, cooldownUntilMs, timezone) : "正常";
  const Icon = active ? STATUS_ICONS[kind] : Snowflake;
  // 待命（窗口外）用中性灰；窗口内冷却与关闭同为警示琥珀（票 85 ③）。
  const tone = active ? STATUS_TONES[kind] : "neutral";
  const label = schedule
    ? "当前状态：" + detail + "；冷却周期：" + schedule
    : extra
      ? detail + "；" + extra
      : detail;
  const content = schedule ? (
    <span className="block space-y-0.5">
      <span className="block">当前状态：{detail}</span>
      <span className="block">冷却周期：{schedule}</span>
    </span>
  ) : extra ? (
    detail + "；" + extra
  ) : (
    detail
  );
  return (
    <HoverInfo side="top" align="start" label={label} content={content}>
      <span
        data-status-icon={standby ? "cooling-standby" : kind}
        data-cooldown-standby={standby ? "true" : undefined}
        className={cn("inline-flex items-center", toneText(tone), className)}
      >
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    </HoverInfo>
  );
}
