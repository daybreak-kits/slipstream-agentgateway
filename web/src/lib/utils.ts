import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * 项目字号档要登记进 tailwind-merge（DESIGN.md 第 2 节）：text-metric（20/28）与
 * text-h1（24/32）是本项目自定义的字号类名，tailwind-merge 默认认不出来，会把它们归到
 * 「文字颜色」组——后写的颜色 token（如 text-danger-text）会把字号静默吃掉。
 * text-2xs / text-2sm 走 Tailwind 的 T 恤码命名，默认已归在字号组，不用登记。
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: ["metric", "h1"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
