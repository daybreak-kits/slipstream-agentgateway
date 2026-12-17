#!/usr/bin/env node
/**
 * 源码文本的三件套（票 195）：区分「代码 / 字符串字面量 / 注释」。
 *
 * 门禁脚本要扫源码文本，判定对象却各不相同：
 *   - outline:none 的判定要看字符串里的类名（className="outline-none" 就在字符串里）；
 *   - 「脚本引用了哪些导出/键」的判定不能看字符串（"probe.run(" 是断言文案，不是引用）。
 * 两边都要先剥注释，且注释剥离不能因为字符串里出现 `//` 而错位。
 *
 * 实现用行内正则处理字符串字面量（单/双/反引号，允许转义），不跨行维护引号状态：
 * 正则字面量里的引号不会把后面整篇文档带偏，代价是未闭合的引号只影响本行。
 */

const STRING_LITERAL = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/gu;

/** 把字符串字面量（含引号）换成等长空格，保留换行与所有偏移。 */
export function maskStrings(text) {
  return text.replace(STRING_LITERAL, (match) => match.replace(/[^\n]/gu, " "));
}

/** 把注释换成等长空格（保留换行与偏移）。字符串里的 `//`、`/*` 不算注释。 */
export function stripComments(text) {
  const masked = maskStrings(text);
  const chars = [...text];
  let index = 0;
  while (index < masked.length) {
    const pair = masked.slice(index, index + 2);
    if (pair === "/*") {
      const end = masked.indexOf("*/", index + 2);
      const stop = end < 0 ? masked.length : end + 2;
      for (let cursor = index; cursor < stop; cursor += 1) {
        if (chars[cursor] !== "\n") chars[cursor] = " ";
      }
      index = stop;
      continue;
    }
    if (pair === "//") {
      const end = masked.indexOf("\n", index);
      const stop = end < 0 ? masked.length : end;
      for (let cursor = index; cursor < stop; cursor += 1) chars[cursor] = " ";
      index = stop;
      continue;
    }
    index += 1;
  }
  return chars.join("");
}
