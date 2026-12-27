/** 审计 A01 / ADR-070：余额写入口按显式授信权限 billing:credit 显隐，不再跟随 users:update/users:create。 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
const panel = read("./users-panel.tsx");
const dialog = read("./create-user-dialog.tsx");
const ledger = read("./ledger-drawer.tsx");
const page = read("../../pages/users.tsx");

describe("ADR-070 billing:credit 前端门禁（源码契约）", () => {
  it("用户页查 billing:credit 并传入面板；充值/调账/批量充值只在有授信权限时出现", () => {
    expect(page).toContain('const canCredit = can("billing:credit")');
    expect(page).toContain("canCredit={canCredit}");
    expect(panel).toMatch(/canCredit: boolean;/);
    expect(panel).toMatch(/\{canCredit && \(\s*<ActionButton action="recharge"/);
    expect(panel).toMatch(
      /\{canCredit && \(\s*<span className="hidden items-center gap-1\.5 sm:inline-flex">\s*<ActionButton\s+action="adjustBalance"/,
    );
    expect(panel).toMatch(/\{canCredit && \(\s*<BulkBarAction\s+action="recharge"/);
    expect(panel).toContain("当前账号没有授信权限（billing:credit）");
    expect(panel).toContain("canCredit={canCredit}");
  });

  it("账本抽屉的退款入口只认 billing:credit", () => {
    expect(ledger).toContain('const canRefund = can("billing:credit")');
    expect(ledger).not.toContain('const canRefund = can("users:update")');
  });

  it("无授信权限时初始余额输入框禁用、固定提交 0 并写明原因", () => {
    expect(dialog).toMatch(/canCredit: boolean;/);
    expect(dialog).toContain("const balanceMicro = canCredit ? initialBalanceMicroInput(balance) : 0;");
    expect(dialog).toContain("disabled={pending || !canCredit}");
    expect(dialog).toContain('id="create-user-balance-hint"');
    expect(dialog).toMatch(/需要授信权限（billing:credit）才能填写初始余额/);
  });
});
