import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { TOUCH_OPEN_SWALLOW_MS, swallowsTouchOpenClick } from "./hover-info";

/**
 * 触屏轻点先看详情（票 177 观察 / 票 152 下钻回归）。
 *
 * 指标卡整卡是 <a>、日志行是跳转行：触屏轻点触发元素时 pointerdown 先打开浮层，
 * 浏览器紧接着补一个 click，祖先链接把人带走，浮层等于永远看不到。
 * 口径：打开浮层的那一下 click 吞掉（只留详情），第二下才执行底层动作。
 */
describe("HoverInfo：触屏轻点先看详情", () => {
  it("打开浮层的那一次 click 被吞掉", () => {
    const deadline = 1_000 + TOUCH_OPEN_SWALLOW_MS;
    expect(swallowsTouchOpenClick(deadline, 1_050)).toBe(true);
  });

  it("第二下轻点（关闭浮层）不吞，底层链接照常导航", () => {
    expect(swallowsTouchOpenClick(0, 2_000)).toBe(false);
  });

  it("窗口过期后放行，避免慢速点击被永久吞掉", () => {
    const deadline = 1_000 + TOUCH_OPEN_SWALLOW_MS;
    expect(swallowsTouchOpenClick(deadline, deadline + 1)).toBe(false);
  });

  it("触发元素确实挂上了 click 拦截（不是只加了个没人用的纯函数）", () => {
    const source = readFileSync(fileURLToPath(new URL("./hover-info.tsx", import.meta.url)), "utf8");
    expect(source).toContain('addEventListener("click", swallowOpeningClick, true)');
    expect(source).toContain("event.stopImmediatePropagation();");
    expect(source).toContain("Date.now() + TOUCH_OPEN_SWALLOW_MS");
  });

  it("监听跟着触发元素走：元素被替换时先摘旧监听再挂新监听", () => {
    const source = readFileSync(fileURLToPath(new URL("./hover-info.tsx", import.meta.url)), "utf8");
    // 只在挂载时挂一次的话，触发元素被替换后新元素不再吞那次 click，
    // 轻点打开浮层的同时又执行了底层跳转，浮层等于永远看不到。
    expect(source).toContain("attachTrigger(node)");
    expect(source).toContain(
      'triggerElementRef.current?.removeEventListener("click", swallowOpeningClick, true)',
    );
  });
});
