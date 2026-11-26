import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * 设计令牌的 WCAG 契约（W10 票67 视觉五问之一）：
 * 次要文字 --text-faint 在浅色主题的三层底色上都必须达到 AA 4.5:1，
 * 令牌值改浅一点就会让全站说明文字重新掉到不达标，因此在这里用
 * 独立的相对亮度公式钉住，而不是只靠截图目视。
 */

const CSS = readFileSync(fileURLToPath(new URL("../index.css", import.meta.url)), "utf8");

function block(selector: string): string {
  const escaped = selector.replace(/[.:]/g, "\\$&");
  const match = CSS.match(new RegExp(escaped + "\\s*\\{([\\s\\S]*?)\\n\\}"));
  if (!match) throw new Error("找不到 CSS 块：" + selector);
  return match[1]!;
}

function token(selector: string, name: string): string {
  const value = block(selector).match(new RegExp(name + ":\\s*(#[0-9a-fA-F]{6})"))?.[1];
  if (!value) throw new Error(selector + " 缺少六位十六进制令牌 " + name);
  return value;
}

/** WCAG 2.1 相对亮度（sRGB 分量先做 gamma 反变换）。 */
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255);
  const linear = channels.map((value) =>
    value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4),
  );
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

function contrast(foreground: string, background: string): number {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe("设计令牌：浅色次要文字达到 WCAG AA", () => {
  const lightBackgrounds = ["--bg", "--surface", "--surface-2"] as const;

  it.each(lightBackgrounds)("浅色 --text-faint 对 %s ≥ 4.5:1", (backgroundToken) => {
    const ratio = contrast(token(":root", "--text-faint"), token(":root", backgroundToken));
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  it("深色 --text-faint 对三层底色仍 ≥ 4.5:1（不因本次改动回退）", () => {
    const faint = token(".dark", "--text-faint");
    for (const backgroundToken of lightBackgrounds) {
      expect(contrast(faint, token(".dark", backgroundToken))).toBeGreaterThanOrEqual(4.5);
    }
  });
});
