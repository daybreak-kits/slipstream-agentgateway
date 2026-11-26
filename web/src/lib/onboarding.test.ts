import { describe, expect, it } from "vitest";

import type { OnboardingStatus } from "./control-plane/operations/onboarding";
import { onboardingProgress, onboardingSteps } from "./onboarding";

const ADMIN = {
  canManageUpstreams: true,
  canTopupSelf: true,
  canIssueKeys: true,
  canPlayground: true,
};
const CUSTOMER = {
  canManageUpstreams: false,
  canTopupSelf: false,
  canIssueKeys: true,
  canPlayground: true,
};

/** 全新安装：什么都没做，管理员还用着默认口令。 */
const FRESH_ADMIN: OnboardingStatus = {
  is_admin: true,
  default_password: true,
  upstreams_total: 0,
  upstreams_enabled: 0,
  imported_models_total: 0,
  balance_ok: false,
  active_keys: 0,
  has_requests: false,
};

describe("快速上手清单（票 64 乙-2）", () => {
  it("管理用户是四步，顺序固定，全新安装全部未完成", () => {
    const steps = onboardingSteps(FRESH_ADMIN, ADMIN);

    expect(steps.map((step) => step.key)).toEqual(["upstream", "topup", "key", "request"]);
    expect(steps.map((step) => step.done)).toEqual([false, false, false, false]);
    expect(onboardingProgress(steps)).toBe("0 / 4 已完成");
  });

  it("接入上游要有启用的上游，也要导入了模型", () => {
    const withUpstreamOnly = onboardingSteps(
      { ...FRESH_ADMIN, upstreams_total: 1, upstreams_enabled: 1 },
      ADMIN,
    );
    expect(withUpstreamOnly[0]?.done).toBe(false);

    const done = onboardingSteps(
      {
        ...FRESH_ADMIN,
        upstreams_total: 1,
        upstreams_enabled: 1,
        imported_models_total: 3,
      },
      ADMIN,
    );
    expect(done[0]?.done).toBe(true);

    // 停用的上游不算完成，模型数量本身也不算「接入了上游」。
    const disabled = onboardingSteps(
      {
        ...FRESH_ADMIN,
        upstreams_total: 1,
        upstreams_enabled: 0,
        imported_models_total: 3,
      },
      ADMIN,
    );
    expect(disabled[0]?.done).toBe(false);
  });

  it("充值、密钥与请求分别读余额、有效密钥数、用量事件", () => {
    const steps = onboardingSteps(
      { ...FRESH_ADMIN, balance_ok: true, active_keys: 2, has_requests: true },
      ADMIN,
    );

    expect(steps.map((step) => step.done)).toEqual([false, true, true, true]);
    expect(onboardingProgress(steps)).toBe("3 / 4 已完成");
  });

  it("客户只看到自己的两步：创建连接密钥、调用", () => {
    const steps = onboardingSteps(
      { ...FRESH_ADMIN, is_admin: false, default_password: null, active_keys: 1 },
      CUSTOMER,
    );

    expect(steps.map((step) => step.key)).toEqual(["key", "request"]);
    expect(steps.map((step) => step.done)).toEqual([true, false]);
    expect(onboardingProgress(steps)).toBe("1 / 2 已完成");
  });

  it("没有权限的步骤不出现，不会显示一个点不动的按钮", () => {
    const steps = onboardingSteps(FRESH_ADMIN, { ...ADMIN, canPlayground: false });

    expect(steps.map((step) => step.key)).toEqual(["upstream", "topup", "key"]);
  });

  it("每一步都带完成判据小字，写清「做到什么算完成」", () => {
    for (const step of onboardingSteps(FRESH_ADMIN, ADMIN)) {
      expect(step.title.length).toBeGreaterThan(0);
      expect(step.criteria.length).toBeGreaterThan(0);
      expect(step.description.length).toBeGreaterThan(0);
    }
  });
});
