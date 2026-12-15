export type PasswordChangeMode = "self" | "descendant";

export interface PasswordChangeInput {
  mode: PasswordChangeMode;
  oldPassword: string;
  newPassword: string;
  confirmPassword: string;
}

/** 与后端 UserPasswordSet/SelfPasswordChange 的下限保持一致。 */
export const PASSWORD_MIN_LENGTH = 8;

/**
 * 行内按钮名（规范 9.4「一个动作一个名字」，票 157）：改自己的密码走旧密码验证、
 * 叫「改密」；重置他人密码会立即作废旧密码并注销会话、叫「重置密码」。
 * 两者动作与确认档位都不同，不能共用一个名字。
 */
export const PASSWORD_ACTION_LABELS: Record<PasswordChangeMode, string> = {
  self: "改密",
  descendant: "重置密码",
};

/**
 * 当前行该显示哪种改密入口：自己永远走旧密码验证；他人的密码只有
 * canUpdate + 严格后代才给入口；祖先、兄弟与非可见目标都返回 null。
 */
export function resolvePasswordChangeMode(input: {
  isSelf: boolean;
  canUpdate: boolean;
  isDescendant: boolean;
}): PasswordChangeMode | null {
  if (input.isSelf) return "self";
  if (!input.canUpdate || !input.isDescendant) return null;
  return "descendant";
}

/**
 * 设置密码的前端校验：self 必须带旧密码并拒绝“新旧相同”，
 * 后代模式由后端按严格后代校验权限，不需要旧密码。
 * 返回第一条错误文案，全部通过返回 null。
 */
export function validatePasswordChange(input: PasswordChangeInput): string | null {
  if (input.mode === "self" && input.oldPassword === "") return "请输入旧密码";
  if (input.newPassword.length < PASSWORD_MIN_LENGTH) {
    return "新密码至少 " + PASSWORD_MIN_LENGTH + " 位";
  }
  if (input.newPassword !== input.confirmPassword) return "两次输入的新密码不一致";
  if (input.mode === "self" && input.newPassword === input.oldPassword) {
    return "新密码不能与旧密码相同";
  }
  return null;
}
