import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  PASSWORD_ACTION_LABELS,
  resolvePasswordChangeMode,
  validatePasswordChange,
} from "./password-change";

describe("validatePasswordChange", () => {
  it("self 需要旧密码并校验新密码", () => {
    expect(
      validatePasswordChange({
        mode: "self",
        oldPassword: "",
        newPassword: "newpass-1",
        confirmPassword: "newpass-1",
      }),
    ).toBe("请输入旧密码");
    expect(
      validatePasswordChange({
        mode: "self",
        oldPassword: "oldpass-1",
        newPassword: "newpass-1",
        confirmPassword: "newpass-1",
      }),
    ).toBeNull();
  });

  it("后代模式不需要旧密码", () => {
    expect(
      validatePasswordChange({
        mode: "descendant",
        oldPassword: "",
        newPassword: "newpass-1",
        confirmPassword: "newpass-1",
      }),
    ).toBeNull();
  });

  it("新密码至少 8 位", () => {
    expect(
      validatePasswordChange({
        mode: "descendant",
        oldPassword: "",
        newPassword: "short",
        confirmPassword: "short",
      }),
    ).toBe("新密码至少 8 位");
  });

  it("两次输入必须一致", () => {
    expect(
      validatePasswordChange({
        mode: "descendant",
        oldPassword: "",
        newPassword: "newpass-1",
        confirmPassword: "newpass-2",
      }),
    ).toBe("两次输入的新密码不一致");
  });

  it("self 的新密码不能与旧密码相同", () => {
    expect(
      validatePasswordChange({
        mode: "self",
        oldPassword: "samepass-1",
        newPassword: "samepass-1",
        confirmPassword: "samepass-1",
      }),
    ).toBe("新密码不能与旧密码相同");
  });
});

describe("PASSWORD_ACTION_LABELS", () => {
  it("自己的改密叫「改密」，重置他人密码叫「重置密码」（票 157）", () => {
    expect(PASSWORD_ACTION_LABELS.self).toBe("改密");
    expect(PASSWORD_ACTION_LABELS.descendant).toBe("重置密码");
  });

  it("两种动作不同名：同一个词不能既指自助改密又指重置他人密码", () => {
    expect(PASSWORD_ACTION_LABELS.self).not.toBe(PASSWORD_ACTION_LABELS.descendant);
  });

  it("用户表行内按钮按模式取名字，不再固定写「改密」（票 157）", () => {
    const source = readFileSync(new URL("./users-panel.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/\{PASSWORD_ACTION_LABELS\[passwordMode\]\}/);
    // 固定文案会让「重置他人密码」显示成「改密」，正是本票要修的缺陷。
    expect(source).not.toMatch(/^\s*改密$/m);
  });
});

describe("resolvePasswordChangeMode", () => {
  it("自己总是走旧密码流程", () => {
    expect(resolvePasswordChangeMode({ isSelf: true, canUpdate: false, isDescendant: false })).toBe(
      "self",
    );
  });

  it("有 users:update 且目标是严格后代时设置新密码", () => {
    expect(resolvePasswordChangeMode({ isSelf: false, canUpdate: true, isDescendant: true })).toBe(
      "descendant",
    );
  });

  it("非后代不显示改密入口", () => {
    expect(
      resolvePasswordChangeMode({ isSelf: false, canUpdate: true, isDescendant: false }),
    ).toBeNull();
  });

  it("没有 users:update 时不能改他人密码", () => {
    expect(
      resolvePasswordChangeMode({ isSelf: false, canUpdate: false, isDescendant: true }),
    ).toBeNull();
  });
});
