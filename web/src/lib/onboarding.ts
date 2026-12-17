/**
 * 快速上手清单（W10 票 64 乙-2）：按真实状态算步骤，不做第二套表单。
 *
 * 后端 GET /api/v1/onboarding 给事实（启用上游、导入模型、余额线、有效密钥、
 * 用量事件），这里只做两件事：按权限决定「这个人该看到哪几步」，把事实翻成
 * 完成/未完成。纯函数，页面与单测共用同一套判定。
 */

import { SUSPEND_THRESHOLD_MICRO } from "@/generated/contract";

import type { OnboardingStatus } from "./control-plane/operations/onboarding";

/** 步骤标识：与交底的四步一一对应。 */
export type OnboardingStepKey = "upstream" | "topup" | "key" | "request";

export interface OnboardingStep {
  key: OnboardingStepKey;
  title: string;
  /** 一句说明：这一步做什么、为什么。 */
  description: string;
  /** 完成判据小字，与后端字段同义。 */
  criteria: string;
  done: boolean;
}

/** 当前登录人能做的动作；清单只显示他真能点的那几步。 */
export interface OnboardingAbilities {
  /** upstreams:write：接入/维护上游渠道。 */
  canManageUpstreams: boolean;
  /** users:update：给自己充值（客户没有这个权限，写「请联系管理员充值」）。 */
  canTopupSelf: boolean;
  /** apikeys:write：创建连接密钥（客户可以自助）。 */
  canIssueKeys: boolean;
  /** playground:use：在本页跑一次最小请求。 */
  canPlayground: boolean;
}

/**
 * 余额线的产品口径：0.01 USD（与后端 suspension 同一行）。
 * 金额由停用线 micro 折算（票 189）：改阈值，文案跟着变。
 */
export const BALANCE_LINE_COPY = `余额高于 ${SUSPEND_THRESHOLD_MICRO / 1_000_000} USD`;

/** 「余额不足」时给客户的那句话（交底原文）。 */
export const CUSTOMER_TOPUP_HINT = "余额不足时调用会返回 401，请联系管理员充值。";

/** 清单步骤，固定顺序：接入上游 → 充值 → 创建密钥 → 发第一条请求。 */
export function onboardingSteps(
  status: OnboardingStatus,
  abilities: OnboardingAbilities,
): OnboardingStep[] {
  const steps: OnboardingStep[] = [];
  if (abilities.canManageUpstreams) {
    steps.push({
      key: "upstream",
      title: "接入一个上游",
      description: "新建上游渠道并导入至少一个模型；保存后自动测一遍密钥连通性，模型用保存栏的「拉取模型」导入。",
      criteria: "至少一个启用的上游，且导入了模型",
      done: status.upstreams_enabled > 0 && status.imported_models_total > 0,
    });
  }
  if (abilities.canTopupSelf) {
    steps.push({
      key: "topup",
      title: "给自己充值",
      description: "余额决定连接密钥能否调用；充值写入账本并立即生效。",
      criteria: BALANCE_LINE_COPY,
      done: status.balance_ok,
    });
  }
  if (abilities.canIssueKeys) {
    steps.push({
      key: "key",
      title: "创建连接密钥",
      description: "sk-ss- 开头的连接密钥是调用凭据；明文只在签发时展示一次。",
      criteria: "至少一把有效连接密钥",
      done: status.active_keys > 0,
    });
  }
  if (abilities.canPlayground) {
    steps.push({
      key: "request",
      title: "发第一条请求",
      description: "用当前账号的有效密钥跑一条最小对话，model 填公开模型名。",
      criteria: "有至少一条用量事件",
      done: status.has_requests,
    });
  }
  return steps;
}

/**
 * 当前该做的那一步：清单里第一个还没完成的步骤（规范 7.2 每个视图最多一个主色按钮）。
 * 返回 null 表示全部完成，此时所有操作都用次要按钮。
 */
export function currentStepKey(steps: readonly OnboardingStep[]): OnboardingStepKey | null {
  return steps.find((step) => !step.done)?.key ?? null;
}

/** 「3 / 4 已完成」；逐步文案给页头与进度条共用。 */
export function onboardingProgress(steps: readonly OnboardingStep[]): string {
  const done = steps.filter((step) => step.done).length;
  return done + " / " + steps.length + " 已完成";
}
