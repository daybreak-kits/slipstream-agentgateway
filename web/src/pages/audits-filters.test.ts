import { describe, expect, it, vi } from "vitest";

import { auditFilterTriggers, auditFilterValues, runAuditFilterInteraction } from "./audits-filters";

describe("审计筛选交互（票 53）", () => {
  it("回车应用筛选", () => {
    const apply = vi.fn();
    runAuditFilterInteraction("keydown", "Enter", apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(auditFilterTriggers("keydown", "Enter")).toBe(true);
  });

  it("其他按键不应用", () => {
    const apply = vi.fn();
    runAuditFilterInteraction("keydown", "a", apply);
    runAuditFilterInteraction("keydown", "Escape", apply);
    expect(apply).not.toHaveBeenCalled();
    expect(auditFilterTriggers("keydown", "a")).toBe(false);
  });

  it("失焦应用筛选", () => {
    const apply = vi.fn();
    runAuditFilterInteraction("blur", "", apply);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(auditFilterTriggers("blur", "")).toBe(true);
  });

  it("A43-12：输入法组字中的回车不应用筛选，取消组字后的回车才应用", () => {
    const apply = vi.fn();
    runAuditFilterInteraction("keydown", "Enter", apply, true);
    expect(apply).not.toHaveBeenCalled();
    expect(auditFilterTriggers("keydown", "Enter", true)).toBe(false);
    runAuditFilterInteraction("keydown", "Enter", apply, false);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(auditFilterTriggers("keydown", "Enter", false)).toBe(true);
  });

  it("草稿去空白，空串表示不过滤", () => {
    expect(auditFilterValues({ actor: "  admin  ", action: "  login " })).toEqual({
      actor: "admin",
      action: "login",
    });
    expect(auditFilterValues({ actor: "   ", action: "" })).toEqual({ actor: "", action: "" });
  });
});
