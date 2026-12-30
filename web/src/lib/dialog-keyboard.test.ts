import { describe, expect, it } from "vitest";

import { isComposingEvent } from "./dialog-keyboard";

describe("isComposingEvent：自定义 Enter 的 A11Y-07 输入法守卫", () => {
  it("React 原生事件 isComposing=true 时识别为组字", () => {
    expect(isComposingEvent({ nativeEvent: { isComposing: true } })).toBe(true);
  });

  it("nativeEvent.keyCode、顶层 keyCode 或 isComposing 为 229/true 时均识别", () => {
    expect(isComposingEvent({ nativeEvent: { keyCode: 229 } })).toBe(true);
    expect(isComposingEvent({ keyCode: 229 })).toBe(true);
    expect(isComposingEvent({ isComposing: true })).toBe(true);
  });

  it("普通 Enter 不误判为组字", () => {
    expect(isComposingEvent({ nativeEvent: { isComposing: false, keyCode: 13 }, keyCode: 13 })).toBe(false);
    expect(isComposingEvent({ isComposing: false, keyCode: 13 })).toBe(false);
  });
});
