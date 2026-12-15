import { describe, expect, it } from "vitest";

import { batchDescription } from "./batch";

/**
 * 票 154：批量动作的逐条回执口径。用户批量（启用/关闭/充值/删除）与模型批量共用
 * 这一句文案——「已变更 N 个；M 个已不存在；K 个没有生效：原因」，只在一处生成，
 * 避免三个域各写一份后措辞漂移。
 */
const failed = (message: string) => ({ message });

describe("batchDescription", () => {
  it("全部生效时只说条数", () => {
    expect(batchDescription({ changed: ["a", "b", "c"], missing: [], failed: [] })).toBe(
      "已变更 3 个",
    );
  });

  it("有已不存在与逐条被拒时分段写清", () => {
    expect(
      batchDescription({
        changed: ["a"],
        missing: ["usr_missing"],
        failed: [failed("根用户不可停用")],
      }),
    ).toBe("已变更 1 个；1 个已不存在；1 个没有生效：根用户不可停用");
  });

  it("多条失败原因用分号连起来，一条都不吞", () => {
    expect(
      batchDescription({
        changed: [],
        missing: [],
        failed: [failed("根用户不可删除"), failed("请先迁移或删除该用户的下级")],
      }),
    ).toBe("已变更 0 个；2 个没有生效：根用户不可删除；请先迁移或删除该用户的下级");
  });
});
