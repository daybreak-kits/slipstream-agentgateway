import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/** RED-01 / A11Y-02 的源码回归：动效时长、字号、字距不得在业务源码里写裸值。 */
const SRC = fileURLToPath(new URL("..", import.meta.url));

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(path);
  }
  return out;
}

function hits(pattern: RegExp): string[] {
  const found: string[] = [];
  for (const file of sourceFiles(SRC)) {
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
      pattern.lastIndex = 0;
      const match = pattern.exec(line);
      if (match) found.push(relative(SRC, file).replace(/\\/g, "/") + ":" + (index + 1) + " " + match[0]);
    });
  }
  return found;
}

describe("视觉 token 源码契约（RED-01 / A11Y-02）", () => {
  it("动效时长只引用 --motion-*，不写 duration-150/200/300 等裸值", () => {
    expect(hits(/\bduration-\d+\b/)).toEqual([]);
  });

  it("字号只走阶梯 token，不写 text-[10px] / text-[0.8rem] 等任意值", () => {
    expect(hits(/\btext-\[[^\]]*(?:px|rem|em)[^\]]*\]/)).toEqual([]);
  });

  it("字距走主题 token，不写 tracking-[…] 裸值", () => {
    expect(hits(/\btracking-\[[^\]]+\]/)).toEqual([]);
  });
});
