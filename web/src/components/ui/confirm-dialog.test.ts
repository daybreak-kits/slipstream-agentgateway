import { describe, expect, it } from "vitest";

import { resolveConfirmInitialFocus } from "./confirm-dialog";

describe("ConfirmDialog 初始焦点（ERR-01、A11Y-03）", () => {
  it("L3 强确认默认把焦点移到输入框，而不是尚未启用的主操作", () => {
    expect(resolveConfirmInitialFocus({ requireInput: "下发" })).toBe("input");
    expect(resolveConfirmInitialFocus({ destructive: true, requireInput: "回滚" })).toBe("input");
  });

  it("普通确认默认落在取消，不因未标 destructive 就默认到主操作", () => {
    expect(resolveConfirmInitialFocus({})).toBe("cancel");
    expect(resolveConfirmInitialFocus({ destructive: false })).toBe("cancel");
    expect(resolveConfirmInitialFocus({ destructive: true })).toBe("cancel");
  });

  it("调用方显式指定仍优先；只有 action 显式请求才落主操作", () => {
    expect(resolveConfirmInitialFocus({ initialFocus: "action" })).toBe("action");
    expect(resolveConfirmInitialFocus({ initialFocus: "cancel", requireInput: "下发" })).toBe("cancel");
  });
});
