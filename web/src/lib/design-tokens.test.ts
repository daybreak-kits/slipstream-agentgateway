import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * 设计令牌的 WCAG 契约（W10 票67 视觉五问之一；票 91 扩到全量取值）：
 * 正文与次要文字在浅色/深色主题的每一层底色上都必须达到 AA 4.5:1，
 * 语义五档三件套（图标用色 / 文字色 / 浅底）按规范 2.3 + 2.4 校验：
 * 文字色对浅底 ≥ 4.5:1，图标/状态点对浅底 ≥ 3:1，
 * 焦点环、控件边界、交互高亮与着色行次级文字按 A11Y-02 / RED-01 校验。
 * 令牌值改浅一点就会让全站说明文字重新掉到不达标，因此在这里用
 * 独立的相对亮度公式钉住，而不是只靠截图目视。
 */

const CSS = readFileSync(fileURLToPath(new URL("../index.css", import.meta.url)), "utf8");

type Color = { r: number; g: number; b: number; a: number };

function block(selector: string): string {
  const escaped = selector.replace(/[.:]/g, "\\$&");
  const match = CSS.match(new RegExp(escaped + "\\s*\\{([\\s\\S]*?)\\n\\}"));
  if (!match) throw new Error("找不到 CSS 块：" + selector);
  return match[1]!;
}

function token(selector: string, name: string): string {
  const value = block(selector).match(new RegExp(name.replace(/-/g, "\\-") + ":\\s*([^;]+);"))?.[1];
  if (!value) throw new Error(selector + " 缺少令牌 " + name);
  return value.trim();
}

/** 支持 #rrggbb 与 rgb()/rgba()（含半透明）。 */
function parse(value: string): Color {
  const text = value.trim();
  if (text.startsWith("#")) {
    const hex = text.slice(1);
    const full = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex;
    return {
      r: Number.parseInt(full.slice(0, 2), 16),
      g: Number.parseInt(full.slice(2, 4), 16),
      b: Number.parseInt(full.slice(4, 6), 16),
      a: 1,
    };
  }
  const match = text.match(
    /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)\s*(?:[,/]\s*([\d.]+)\s*)?\)/,
  );
  if (!match) throw new Error("无法解析颜色：" + value);
  return {
    r: Number(match[1]),
    g: Number(match[2]),
    b: Number(match[3]),
    a: match[4] === undefined ? 1 : Number(match[4]),
  };
}

/** 半透明前景叠到容器底色上（规范 2.4：半透明按叠在容器面上算）。 */
function composite(foreground: Color, background: Color): Color {
  const alpha = foreground.a;
  return {
    r: foreground.r * alpha + background.r * (1 - alpha),
    g: foreground.g * alpha + background.g * (1 - alpha),
    b: foreground.b * alpha + background.b * (1 - alpha),
    a: 1,
  };
}

/** WCAG 2.1 相对亮度（sRGB 分量先做 gamma 反变换）。 */
function luminance(color: Color): number {
  const channels = [color.r, color.g, color.b].map((value) => {
    const srgb = value / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrast(foreground: Color, background: Color): number {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** 取某主题块里的令牌颜色（可带底色做半透明合成）。 */
function color(theme: string, name: string, over?: string): Color {
  const value = parse(token(theme, name));
  if (!over) return value;
  return composite(value, parse(token(theme, over)));
}

const LIGHT = ":root";
const DARK = ".dark";
const THEMES = [
  { name: "浅色", selector: LIGHT },
  { name: "深色", selector: DARK },
] as const;

const BACKGROUNDS = ["--bg", "--surface", "--surface-2", "--row-hover"] as const;
const TEXT_TOKENS = ["--text-title", "--text-body", "--text-muted", "--text-faint"] as const;
const TONES = ["success", "warning", "danger", "info", "neutral"] as const;

describe("设计令牌：正文与次要文字达到 WCAG AA（规范 2.2 / 2.4）", () => {
  it.each(THEMES)("$name 主题的四层底色上，正文文字 ≥ 4.5:1", ({ selector }) => {
    for (const background of BACKGROUNDS) {
      for (const text of TEXT_TOKENS) {
        const ratio = contrast(color(selector, text), color(selector, background));
        expect(ratio, `${text} 对 ${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("设计令牌：语义五档三件套（规范 2.3 / 2.4）", () => {
  it.each(THEMES)("$name 主题的语义文字色对浅底 ≥ 4.5:1", ({ selector }) => {
    for (const tone of TONES) {
      const ratio = contrast(
        color(selector, `--${tone}-text`),
        color(selector, `--${tone}-soft`),
      );
      expect(ratio, tone).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(THEMES)("$name 主题的语义图标/状态点对浅底 ≥ 3:1", ({ selector }) => {
    for (const tone of TONES) {
      const ratio = contrast(color(selector, `--${tone}`), color(selector, `--${tone}-soft`));
      expect(ratio, tone).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(THEMES)("$name 主题的语义文字色对普通底面 ≥ 4.5:1", ({ selector }) => {
    for (const tone of TONES) {
      for (const background of ["--bg", "--surface", "--row-hover"] as const) {
        const ratio = contrast(color(selector, `--${tone}-text`), color(selector, background));
        expect(ratio, `${tone} 对 ${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("设计令牌：登录介绍面（规范 2.1 / 2.4；票 200）", () => {
  /**
   * 介绍面实际渲染的底色是「线性承托底 + 两层径向柔光 + 蓝图网格 + 信号盒半透明底」的叠加。
   * 渐变 / 半透明底会把底色往文字对比不利的方向推（浅色压深、深色提亮），只测纯
   * --login-aside-bg 会得到假绿，所以这里按最坏叠加算：两层径向都取全强度，网格与信号盒
   * 按两层交叉叠加（网格横竖各一道、信号盒嵌套两层），颜色与强度都从 token / 工具类读取。
   */
  function asideWorstBackground(selector: string): Color {
    const base = color(selector, "--login-aside-bg");
    const primaryPct = Number.parseFloat(token(selector, "--login-aside-primary-strength")) / 100;
    const glowPct = Number.parseFloat(token(selector, "--login-aside-glow-strength")) / 100;
    let bg = composite({ ...color(selector, "--primary"), a: primaryPct }, base);
    bg = composite({ ...color(selector, "--login-aside-glow"), a: glowPct }, bg);
    const grid = color(selector, "--login-aside-grid");
    bg = composite({ ...grid, a: 1 - (1 - grid.a) ** 2 }, bg);
    const chip = color(selector, "--login-aside-chip");
    bg = composite({ ...chip, a: 1 - (1 - chip.a) ** 2 }, bg);
    return bg;
  }

  it("介绍面工具类必须读取主题强度 token，不得在工具类里写死百分比", () => {
    const face = CSS.match(/@utility login-aside-face\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
    expect(face).toContain("var(--login-aside-glow) var(--login-aside-glow-strength)");
    expect(face).toContain("var(--primary) var(--login-aside-primary-strength)");
  });

  it.each(THEMES)("$name 主题：介绍面三档文字对最坏叠加底色 ≥ 4.5:1", ({ selector }) => {
    const background = asideWorstBackground(selector);
    for (const text of ["--login-aside-title", "--login-aside-muted", "--login-aside-faint"]) {
      const ratio = contrast(color(selector, text), background);
      expect(ratio, `${text} 对介绍面最坏叠加底色`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(THEMES)("$name 主题：介绍面上的状态点对最坏叠加底色 ≥ 3:1", ({ selector }) => {
    const background = asideWorstBackground(selector);
    for (const accent of ["--primary", "--login-aside-accent-2"]) {
      const ratio = contrast(color(selector, accent), background);
      expect(ratio, `${accent} 对介绍面最坏叠加底色`).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("设计令牌：控件边界、交互高亮与着色行（A11Y-02 / RED-01）", () => {
  it.each(THEMES)("$name 主题的主按钮默认、hover、active 文字均 ≥ 4.5:1", ({ selector }) => {
    for (const background of ["--primary", "--primary-hover", "--primary-active"] as const) {
      expect(
        contrast(color(selector, "--primary-on"), color(selector, background)),
        background,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(THEMES)("$name 主题的焦点环对底面 ≥ 3:1", ({ selector }) => {
    for (const background of ["--bg", "--surface"] as const) {
      expect(
        contrast(color(selector, "--focus-ring"), color(selector, background)),
        background,
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(THEMES)("$name 主题的控件边界 --control-border 对控件底面 ≥ 3:1", ({ selector }) => {
    expect(token(selector, "--control-border")).toBe(selector === LIGHT ? "#7c8798" : "#6b7689");
    for (const background of ["--surface", "--bg", "--surface-2"] as const) {
      const ratio = contrast(color(selector, "--control-border"), color(selector, background));
      expect(ratio, `--control-border 对 ${background}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("控件边界、交互前景与 shadcn 别名层走同一 token", () => {
    expect(CSS).toContain("--color-control-border: var(--control-border)");
    expect(CSS).toContain("--input: var(--control-border)");
    expect(CSS).toContain("--accent-foreground: var(--accent-fg)");
    expect(CSS).toMatch(/::selection\s*\{[^}]*color:\s*var\(--accent-fg\)/);
  });

  it.each(THEMES)("$name 主题的 accent 选中前景叠在 primary-soft 上 ≥ 4.5:1", ({ selector }) => {
    const selected = composite(color(selector, "--primary-soft"), color(selector, "--surface"));
    expect(contrast(color(selector, "--accent-fg"), selected)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(THEMES)("$name 主题的着色行次级文字 --text-muted 对五档 soft 底色 ≥ 4.5:1", ({ selector }) => {
    for (const tone of TONES) {
      const ratio = contrast(color(selector, "--text-muted"), color(selector, `--${tone}-soft`));
      expect(ratio, `--text-muted 对 --${tone}-soft`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
