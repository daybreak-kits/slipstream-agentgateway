import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SUSPEND_THRESHOLD_MICRO } from "@/generated/contract";

import {
  BALANCE_ADJUST_ACTION_LABEL,
  BALANCE_SHORTAGE_HINT,
  BALANCE_SHORTAGE_LABEL,
  isBalanceInsufficient,
  recoveredFromShortage,
} from "./balance";

describe("余额不足阈值", () => {
  it("阈值就是后端的停用线（生成的契约常量，前端不另写数字）", () => {
    expect(SUSPEND_THRESHOLD_MICRO).toBeGreaterThan(0);
    expect(isBalanceInsufficient(SUSPEND_THRESHOLD_MICRO)).toBe(true);
  });

  it("0、负数与恰好线上算不足；线上一 micro 不算", () => {
    expect(isBalanceInsufficient(0)).toBe(true);
    expect(isBalanceInsufficient(-1)).toBe(true);
    expect(isBalanceInsufficient(SUSPEND_THRESHOLD_MICRO)).toBe(true);
    expect(isBalanceInsufficient(SUSPEND_THRESHOLD_MICRO + 1)).toBe(false);
  });

  it("缺省余额按 0 处理", () => {
    expect(isBalanceInsufficient(undefined)).toBe(true);
    expect(isBalanceInsufficient(null)).toBe(true);
  });

  it("从不足回到线以上才算恢复；一直充足或仍不足都不算", () => {
    expect(recoveredFromShortage(0, SUSPEND_THRESHOLD_MICRO)).toBe(false);
    expect(recoveredFromShortage(0, SUSPEND_THRESHOLD_MICRO + 1)).toBe(true);
    expect(recoveredFromShortage(5_000, 100_000)).toBe(true);
    expect(recoveredFromShortage(100_000, 200_000)).toBe(false);
    expect(recoveredFromShortage(SUSPEND_THRESHOLD_MICRO + 1, 20_000)).toBe(false);
  });

  it("行内动作名是「调账」，与「充值」分开（票 157）", () => {
    expect(BALANCE_ADJUST_ACTION_LABEL).toBe("调账");
  });

  it("文案包含票面要求的字样", () => {
    expect(BALANCE_SHORTAGE_LABEL).toContain("余额不足，调用已停");
    expect(BALANCE_SHORTAGE_HINT).toContain("充值");
  });
});

/**
 * 用户表行内按钮（票 157）：动作名必须从常量来，页面不许再写死旧名。
 * 只测常量值挡不住「页面改回去」——这里按源码接线钉住。
 */
describe("用户表行内调账按钮的文案来源", () => {
  const source = readFileSync(new URL("./users-panel.tsx", import.meta.url), "utf8");

  it("按钮渲染调账常量，名字只有一处定义", () => {
    expect(source).toMatch(/\{BALANCE_ADJUST_ACTION_LABEL\}/);
    expect(source).not.toContain("调整余额");
    expect(source).not.toMatch(/^\s*余额$/m);
  });
});
