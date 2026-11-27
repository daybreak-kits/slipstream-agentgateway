import { describe, expect, it } from "vitest";

import { repriceNote } from "./reprice";

describe("改价后的补价反馈（W2 甲-5 / W10 票62）", () => {
  it("没有反馈或没有补到条数时不打扰", () => {
    expect(repriceNote(undefined)).toBeNull();
    expect(repriceNote({})).toBeNull();
    expect(repriceNote({ events: 0, charge_micro: 0 })).toBeNull();
  });

  it("写清补了多少条、补扣了多少", () => {
    expect(repriceNote({ events: 3, charge_micro: 12_000 })).toBe(
      // 补扣动的是用户余额（记账货币美元），不随报表币种变（spec §56）。
      "补算 3 条待补价，补扣 $0.0120",
    );
  });

  it("免费的补价条目单独说，不混进补扣金额", () => {
    expect(repriceNote({ events: 2, free_events: 2 })).toBe(
      "补算 2 条待补价，其中 2 条免费",
    );
    expect(repriceNote({ events: 4, free_events: 1, charge_micro: 500_000 })).toBe(
      "补算 4 条待补价，补扣 $0.5000，其中 1 条免费",
    );
  });

  it("补扣把用户余额扣成负数、已停用时也要说", () => {
    expect(repriceNote({ events: 1, charge_micro: 9_000_000, suspended_user_ids: ["u1", "u2"] })).toBe(
      "补算 1 条待补价，补扣 $9.0000，2 个用户余额不足已停用",
    );
  });
});
