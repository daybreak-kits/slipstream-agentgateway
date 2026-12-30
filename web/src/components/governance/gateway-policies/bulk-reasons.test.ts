import { describe, expect, it } from "vitest";
import { promptInjectionBulkReasons } from "./reminders";

describe("提示词批量禁用的可见原因（v4.3 审计 G-15）", () => {
  const base = { canWrite: true, anySelected: true, allEnabled: false, allDisabled: false, readOnlyReason: "只读" };
  it("全部已启用/全部已关闭都给可见原因，不只 title", () => {
    expect(promptInjectionBulkReasons({ ...base, allEnabled: true })).toMatchObject({
      enableDisabledReason: "选中的条目都已启用，无需重复启用",
      disableDisabledReason: "",
      visibleReason: "选中的条目都已启用，无需重复启用",
    });
    expect(promptInjectionBulkReasons({ ...base, allDisabled: true }).visibleReason).toBe("选中的条目都已关闭，无需重复关闭");
  });
  it("混合选中时两个都可操作且不需要可见禁用说明；未选中给下一步", () => {
    expect(promptInjectionBulkReasons(base)).toEqual({ enableDisabledReason: "", disableDisabledReason: "", visibleReason: "" });
    expect(promptInjectionBulkReasons({ ...base, anySelected: false }).visibleReason).toContain("先勾选");
  });
});
