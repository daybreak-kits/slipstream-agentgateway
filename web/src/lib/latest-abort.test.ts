import { describe, expect, it } from "vitest";

import { createLatestAbort } from "./latest-abort";

describe("最后一次请求赢的取消闸（票 53）", () => {
  it("发起新请求时取消上一次未完成请求", () => {
    const gate = createLatestAbort();
    const first = gate.begin();
    expect(first.aborted).toBe(false);
    const second = gate.begin();
    expect(first.aborted).toBe(true);
    expect(second.aborted).toBe(false);
  });

  it("手动 abort 取消当前请求；再次 begin 仍可用", () => {
    const gate = createLatestAbort();
    const first = gate.begin();
    gate.abort();
    expect(first.aborted).toBe(true);
    const second = gate.begin();
    expect(second.aborted).toBe(false);
  });
});
