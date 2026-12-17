/**
 * 语义色单一来源（spec §7）：成功绿 / 警示琥珀 / 信息蓝 / 危险红 / 中性灰。
 *
 * 所有「状态」相关颜色只能从这里取 tone 再映射到 token 类，禁止页面自拼
 * text-red-500 之类的裸色值。文字色 + 浅底 + 描边三件套在 index.css 的
 * @theme inline 里映射到 --color-*-text / --color-*-soft / --color-*。
 */
export const SEMANTIC_TONES = ["success", "warning", "info", "danger", "neutral"] as const;

export type SemanticTone = (typeof SEMANTIC_TONES)[number];

/** 主文字色（图标 + 文字共用）：状态语义靠它，不只靠底色。 */
export const TONE_TEXT: Record<SemanticTone, string> = {
  success: "text-success-text",
  warning: "text-warning-text",
  info: "text-info-text",
  danger: "text-danger-text",
  neutral: "text-neutral-text",
};

/** 浅底（alert/badge/脏标记的浅色背景）。 */
export const TONE_SOFT_BG: Record<SemanticTone, string> = {
  success: "bg-success-soft",
  warning: "bg-warning-soft",
  info: "bg-info-soft",
  danger: "bg-danger-soft",
  neutral: "bg-neutral-soft",
};

/** 描边（需要边界的提示块/色条）。 */
export const TONE_BORDER: Record<SemanticTone, string> = {
  success: "border-success",
  warning: "border-warning",
  info: "border-info",
  danger: "border-danger",
  neutral: "border-neutral",
};

/** 状态圆点的实色档（与文字同色系，--success 等图标用色）。 */
export const TONE_DOT: Record<SemanticTone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  info: "bg-info",
  neutral: "bg-neutral",
};

/**
 * 徽章可用的语气：语义五档 + 品牌 primary（分类标签，如路由策略）。
 * 徽章底色与文字只能从这里取，Badge / StatusBadge 共用一张表。
 */
export const BADGE_TONES = [...SEMANTIC_TONES, "primary"] as const;

export type BadgeTone = (typeof BADGE_TONES)[number];

export const TONE_BADGE: Record<BadgeTone, string> = {
  success: "bg-success-soft text-success-text",
  warning: "bg-warning-soft text-warning-text",
  danger: "bg-danger-soft text-danger-text",
  info: "bg-info-soft text-info-text",
  neutral: "bg-neutral-soft text-neutral-text",
  primary: "bg-primary-soft text-primary",
};

/** 提示条（Alert）：边框 + 浅底 + 文字三件套，同样只在这一张表里映射。 */
export const TONE_ALERT: Record<SemanticTone, string> = {
  success: "border-success bg-success-soft text-success-text",
  warning: "border-warning bg-warning-soft text-warning-text",
  danger: "border-danger bg-danger-soft text-danger-text",
  info: "border-info bg-info-soft text-info-text",
  neutral: "border-border bg-surface-2 text-body",
};

export function toneText(tone: SemanticTone): string {
  return TONE_TEXT[tone];
}

export function toneSoftBg(tone: SemanticTone): string {
  return TONE_SOFT_BG[tone];
}
