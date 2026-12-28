import { describe, expect, it } from "vitest";

import { createUserBody, initialBalanceMicroInput } from "./create-user-payload";

const values = {
  name: "数据分析组",
  username: "",
  role: "customer",
  parentUserId: null,
  initialBalanceMicro: 0,
};

describe("票 156：新建用户的初始余额", () => {
  it("留空表示 0，零与非零都能提交（不再固定写 0 元）", () => {
    expect(initialBalanceMicroInput("")).toBe(0);
    expect(initialBalanceMicroInput("0")).toBe(0);
    for (const zero of ["0.0", "0.00", "$0.00", "CNY 0.00", "00", "0.00000000"]) {
      expect(initialBalanceMicroInput(zero), zero).toBe(0);
    }
    expect(initialBalanceMicroInput("100")).toBe(100_000_000);
    expect(initialBalanceMicroInput("¥1.5")).toBe(1_500_000);
  });

  it("非法金额返回 null：弹窗据此挡住提交并说明原因", () => {
    expect(initialBalanceMicroInput("abc")).toBeNull();
    expect(initialBalanceMicroInput("-1")).toBeNull();
    expect(initialBalanceMicroInput("0.0000001")).toBeNull();
    expect(initialBalanceMicroInput("-0.00")).toBeNull();
    expect(initialBalanceMicroInput("00.0000001")).toBeNull();
    expect(initialBalanceMicroInput("$")).toBeNull();
  });

  it("初始余额随创建请求提交到 balance_micro", () => {
    expect(createUserBody(values).balance_micro).toBe(0);
    expect(createUserBody({ ...values, initialBalanceMicro: 100_000_000 }).balance_micro).toBe(
      100_000_000,
    );
  });

  it("登录帐户留空时不传 username（后端按名称派生），其余字段照旧", () => {
    const body = createUserBody(values);
    expect("username" in body).toBe(false);
    expect(body.role).toBe("customer");
    expect(body.parent_user_id).toBeNull();
    expect(body.status).toBe("active");
    expect(createUserBody({ ...values, username: "analytics" }).username).toBe("analytics");
  });
});
