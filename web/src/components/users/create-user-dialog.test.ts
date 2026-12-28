import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { DEFAULT_NEW_USER_ROLE } from "./create-user-dialog";

/**
 * 票 151：新建用户默认角色是内置「客户」，不是角色列表第一项。
 *
 * 背景：角色列表的顺序是「管理用户 → 客户 → 分销商」，旧实现取 roles[0]，
 * 打开弹窗就默认落在管理员上（评审 6.2 第 1 条，维护者 2026-12-13 裁定按普通用户给权限）。
 * 本契约锁三件事：
 *   1. 默认值是与后端 BUILTIN_ROLE_CUSTOMER 同值的字面量 customer（前端拿不到后端常量）；
 *   2. 初值、打开重置与脏基线用同一个常量，不再出现「列表没到时是客户、列表到了变管理员」的跳变；
 *   3. 角色选择框下方写明当前选中角色的含义，并挂到 aria-describedby。
 * web 端没有 React Testing Library，沿用列表页布局契约的做法做源码契约。
 */
const source = readFileSync(new URL("./create-user-dialog.tsx", import.meta.url), "utf8");

describe("票 151：新建用户默认角色", () => {
  it("默认角色是内置「客户」的 key，且不再取角色列表第一项", () => {
    expect(DEFAULT_NEW_USER_ROLE).toBe("customer");
    expect(source).not.toMatch(/roles\[0\]/);
  });

  it("初值、打开重置与脏基线用同一个默认值（角色列表到达前后不跳变）", () => {
    expect(source).toMatch(/useState<string>\(\s*DEFAULT_NEW_USER_ROLE\s*\)/);
    // 打开弹窗时的重置与脏基线都引用同一常量，而不是各写各的兜底。
    expect(source.match(/DEFAULT_NEW_USER_ROLE/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(source).toMatch(/role:\s*DEFAULT_NEW_USER_ROLE/);
  });

  it("弹窗写明当前选中角色的含义，并挂到角色选择框的 aria-describedby", () => {
    expect(source).toMatch(/aria-describedby="create-user-role-hint"/);
    expect(source).toMatch(/id="create-user-role-hint"/);
    expect(source).toMatch(/selectedRole\?\.description/);
  });
});

describe("审计 A06：带初始余额建号与批量充值走幂等键（源码契约）", () => {
  it("新建用户弹窗生成幂等键并随提交带出，用户面板只在有初始余额时发送", () => {
    expect(source).toMatch(/useIdempotencyKey\(/);
    expect(source).toMatch(/idempotencyKey,\s*\}\);/);
    const panel = readFileSync(new URL("./users-panel.tsx", import.meta.url), "utf8");
    expect(panel).toMatch(/values\.initialBalanceMicro > 0 \? values\.idempotencyKey : undefined/);
  });

  it("批量充值把充值弹窗的幂等键交给 batch，并且结果不确定锁覆盖全部单笔/批量资金写", () => {
    const panel = readFileSync(new URL("./users-panel.tsx", import.meta.url), "utf8");
    expect(panel).toContain("idempotencyKey: values.idempotencyKey");
    // 键与请求体统一由 funds-write 的 submitUserBatch 组装，作为 batch 的第二参传给适配器。
    expect(panel).toMatch(
      /mutationFn:[\s\S]{0,260}submitUserBatch\(controlPlane\.users, selected, vars\)/,
    );
    expect(panel).toContain("submitLocked={isUncertainWriteError(topup.error)}");
    expect(panel).toContain("submitLocked={isUncertainWriteError(batchAction.error)}");
    expect(panel).toContain("submitLocked={isUncertainWriteError(adjust.error)}");
    expect(panel).toMatch(/if \(batchAction\.error\) \{\s*batchAction\.reset\(\);\s*reload\(\);/);
    expect(panel).not.toContain("isTimeoutError");
  });
});
