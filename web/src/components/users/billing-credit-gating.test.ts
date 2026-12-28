/** 审计 A01 / ADR-070：余额写入口按显式授信权限 billing:credit 显隐，不再跟随 users:update/users:create。 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
const panel = read("./users-panel.tsx");
const dialog = read("./create-user-dialog.tsx");
const ledger = read("./ledger-drawer.tsx");
const adjustDialog = read("./balance-adjust-dialog.tsx");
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

  it("账本抽屉不再有退款入口/退款专用权限分支；流水只读（历史退款仅只读展示）", () => {
    expect(ledger).not.toMatch(
      /canRefund|RefundDialog|submitRefund|refundOpen|refundRound|确认退款|退款弹窗/,
    );
    expect(ledger).not.toMatch(/<Button[^>]*>\s*退款\s*<\/Button>/);
    expect(ledger).toContain("历史退款仅只读展示");
  });

  it("通用调账受 billing:credit 控制入口与提交；无权限时隐藏入口、提交拒发并写明缺失权限", () => {
    expect(panel).toContain("if (!canCredit || adjustUser === null) return;");
    expect(panel).toContain("if (!canCredit) {");
    expect(panel).toContain("当前账号没有授信权限（billing:credit），不能执行调账");
    expect(panel).toContain("{!canCredit && (canUpdate || canCreate) ? (");
    expect(panel).toContain("充值、调账、批量充值与新建用户时的初始余额不可用");
    // 通用调账正负对称（正数入账/负数扣减）且不出现专用退款入口或转调退款方法。
    expect(adjustDialog).toContain("输入带符号金额：正数入账、负数扣减；扣减可把余额变为负数。");
    expect(adjustDialog).toContain("if (deltaMicro === null || deltaMicro === 0 || locked) return;");
    expect(adjustDialog).toContain("if (deltaMicro < 0) {");
    expect(adjustDialog).toContain("onSubmit({ deltaMicro, note: note.trim(), idempotencyKey });");
    expect(panel).not.toMatch(/submitRefund|RefundDialog|refundRound|refundOpen/);
    expect(adjustDialog).not.toMatch(/refund|退款/);
  });

  it("无授信权限时初始余额输入框禁用、固定提交 0 并写明原因", () => {
    expect(dialog).toMatch(/canCredit: boolean;/);
    expect(dialog).toContain("const balanceMicro = canCredit ? initialBalanceMicroInput(balance) : 0;");
    expect(dialog).toContain("disabled={pending || !canCredit}");
    expect(dialog).toContain('id="create-user-balance-hint"');
    expect(dialog).toMatch(/需要授信权限（billing:credit）才能填写初始余额/);
  });
});
